"""Transactional checkpoint save/load and history rebuild helpers for RwkvSrsEngine."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
import time
from typing import TYPE_CHECKING, Any

from engine.checkpoint import (
    EngineSidecarState,
    companion_paths,
    load_curves_binary,
    load_sidecar_state,
    save_curves_binary,
    save_sidecar_state,
)
from engine.rows import (
    CardMeta,
    next_card_state,
    normalize_card_meta,
    strict_int,
    to_v1_process_row,
    to_v5o_answer_row,
)
from engine.runtime import ReviewCurve

if TYPE_CHECKING:
    from engine.model import RwkvSrsEngine


def save_engine_checkpoint(engine: RwkvSrsEngine, path: str | Path) -> dict[str, Any]:
    """Persist runtime checkpoint, binary curves, and JSON sidecar state."""
    t0 = time.perf_counter()
    ckpt = Path(path).resolve()
    ckpt.parent.mkdir(parents=True, exist_ok=True)
    engine.runtime.save_checkpoint(ckpt)

    sidecar_path, curves_path = companion_paths(ckpt)
    curves_bytes = save_curves_binary(curves_path, engine.curves)
    save_sidecar_state(
        sidecar_path,
        EngineSidecarState(
            epoch_ms=engine.epoch_ms,
            rollover_phase_ms=engine.rollover_phase_ms,
            cards=engine.cards,
            last_review_ms=engine.last_review_ms,
            card_state=engine.card_state,
            seen_cards=engine.seen_cards,
            history_events=engine.history_events,
        ),
    )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "checkpoint_path": str(ckpt),
        "checkpoint_bytes": ckpt.stat().st_size,
        "curves_bytes": curves_bytes,
        "latency_ms": round(elapsed_ms, 4),
    }


def load_engine_checkpoint(engine: RwkvSrsEngine, path: str | Path) -> dict[str, Any]:
    """Validate companion artifacts transactionally and swap in checkpoint runtime."""
    t0 = time.perf_counter()
    ckpt = Path(path).resolve()
    sidecar_path, curves_path = companion_paths(ckpt)

    # Validate companion artifacts before replacing live runtime state.
    sidecar_state = load_sidecar_state(sidecar_path) if sidecar_path.exists() else None
    loaded_curves = load_curves_binary(curves_path) if curves_path.exists() else {}

    new_rt = engine.backend.load_checkpoint_session(
        checkpoint=ckpt,
        checkpoint_model=engine.model_path,
        cpu_mode=engine.cpu_mode,
        state_precision=engine.state_precision,
        gpu_prediction_math=engine.gpu_prediction_math,
        undo_limit=engine.undo_limit,
    )
    engine.runtime.close()
    engine.runtime = new_rt
    engine.has_gpu_predict = bool(engine.runtime.gpu_available("predict"))
    engine._meta_undo_stack.clear()

    if sidecar_state is not None:
        engine.epoch_ms = sidecar_state.epoch_ms
        engine.rollover_phase_ms = sidecar_state.rollover_phase_ms
        engine.cards = sidecar_state.cards
        engine.last_review_ms = sidecar_state.last_review_ms
        engine.card_state = sidecar_state.card_state
        engine.seen_cards = sidecar_state.seen_cards
        engine.history_events = sidecar_state.history_events

    engine.curves = loaded_curves
    engine._sorted_card_ids = None

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "checkpoint_path": str(ckpt),
        "processed_review_count": engine.runtime.processed_review_count,
        "registered_cards": len(engine.cards),
        "cached_curves": len(engine.curves),
        "latency_ms": round(elapsed_ms, 4),
    }


def rebuild_engine_state(
    engine: RwkvSrsEngine,
    *,
    cards: Sequence[Mapping[str, Any]],
    events: Sequence[Mapping[str, Any]],
    mode: str = "fast",
) -> dict[str, Any]:
    """Rebuild live RWKV runtime state from card catalog and retained review events."""
    t0 = time.perf_counter()
    new_cards: dict[int, CardMeta] = {}
    for raw in cards:
        meta = normalize_card_meta(raw)
        new_cards[meta["card_id"]] = meta

    retained_events = [
        dict(ev) for ev in events if strict_int(ev["card_id"], "card_id") in new_cards
    ]
    new_last_ms: dict[int, int] = {}
    new_card_state: dict[int, int] = {}
    new_seen: set[int] = set()
    new_curves: dict[int, ReviewCurve] = {}

    if engine.runtime.model_version == "v5o":
        v5_rows: list[dict[str, Any]] = []
        for idx, ev in enumerate(retained_events):
            cid = strict_int(ev["card_id"], "card_id")
            prev_st = new_card_state.get(cid)
            row_v5 = to_v5o_answer_row(
                ev,
                meta=new_cards[cid],
                is_first=cid not in new_seen,
                ordinal=idx,
                rollover_phase_ms=engine.rollover_phase_ms,
            )
            v5_rows.append(dict(row_v5))
            new_last_ms[cid] = row_v5["review_finish_ms"]
            new_card_state[cid] = next_card_state(prev_st, row_v5["rating"])
            new_seen.add(cid)

        retained_count = engine.runtime.rebuild_retained_history(
            engine.backend.make_v5o_batch(v5_rows, kind="answer"),
            cards=list(new_cards.values()),
            rollover_phase_ms=engine.rollover_phase_ms,
            mode=mode,
        )
    else:
        new_rt = engine.backend.create_session(
            model=engine.model_path,
            cpu_mode=engine.cpu_mode,
            state_precision=engine.state_precision,
            gpu_prediction_math=engine.gpu_prediction_math,
            undo_limit=engine.undo_limit,
            seed=engine.seed,
        )
        try:
            v1_rows: list[dict[str, Any]] = []
            row_cids: list[int] = []
            for ev in retained_events:
                cid = strict_int(ev["card_id"], "card_id")
                prev_ms = new_last_ms.get(cid)
                prev_st = new_card_state.get(cid)
                row_v1 = to_v1_process_row(
                    ev,
                    meta=new_cards[cid],
                    prev_ms=prev_ms,
                    prev_state=prev_st,
                    epoch_ms=engine.epoch_ms,
                )
                v1_rows.append(dict(row_v1))
                row_cids.append(cid)
                new_last_ms[cid] = strict_int(ev["timestamp_ms"], "timestamp_ms")
                new_card_state[cid] = next_card_state(prev_st, row_v1["rating"])
                new_seen.add(cid)

            if v1_rows:
                res = new_rt.process_many(
                    engine.backend.make_review_batch(v1_rows),
                    mode=mode,
                    return_curves=True,
                )
                for cid, (_prob, curve) in zip(row_cids, res):
                    new_curves[cid] = curve
        except BaseException:
            new_rt.close()
            raise

        engine.runtime.close()
        engine.runtime = new_rt
        engine.has_gpu_predict = bool(engine.runtime.gpu_available("predict"))
        retained_count = len(v1_rows)

    engine.cards = new_cards
    engine._sorted_card_ids = None
    engine.last_review_ms = new_last_ms
    engine.card_state = new_card_state
    engine.seen_cards = new_seen
    engine.curves = new_curves
    engine._meta_undo_stack.clear()
    engine.history_events = retained_events

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "retained_review_count": retained_count,
        "catalog_card_count": len(engine.cards),
        "latency_ms": round(elapsed_ms, 4),
    }
