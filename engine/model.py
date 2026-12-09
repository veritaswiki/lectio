"""Thread-safe stateful RWKV-SRS engine managing live Instant + Curve inference."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import math
from pathlib import Path
import threading
import time
from typing import Any, Final

from engine.fluency import (
    _is_valid_rt_ms,
    _validate_horizons_sec,
    _validate_target_retention,
    _validate_target_retentions,
    apply_rt_fluency_calibration,
    compute_rt_fluency_multiplier,
)
from engine.persistence import (
    load_engine_checkpoint,
    rebuild_engine_state,
    save_engine_checkpoint,
)
from engine.rows import (
    SECONDS_PER_DAY,
    CardMeta,
    next_card_state,
    normalize_card_meta,
    strict_int,
    to_v1_process_row,
    to_v1_query_row,
    to_v5o_answer_row,
    to_v5o_query_row,
)
from engine.runtime import (
    DEFAULT_EPOCH_MS,
    DEFAULT_ROLLOVER_PHASE_MS,
    DEFAULT_V1_MODEL,
    ReviewCurve,
    RwkvRuntime,
    RwkvSession,
    get_default_runtime,
)

__all__ = [
    "DEFAULT_CURVE_HORIZONS_SEC",
    "DEFAULT_TARGET_RETENTIONS",
    "RwkvSrsEngine",
    "_is_valid_rt_ms",
    "_validate_horizons_sec",
    "_validate_target_retention",
    "_validate_target_retentions",
    "apply_rt_fluency_calibration",
    "compute_rt_fluency_multiplier",
]

DEFAULT_CURVE_HORIZONS_SEC: list[float] = [
    60.0,
    3600.0,
    86400.0,
    604800.0,
    2592000.0,
    7776000.0,
]
DEFAULT_TARGET_RETENTIONS: list[float] = [0.95, 0.90, 0.85, 0.80]
_MAX_INTERVAL_SEC: Final[float] = 3_155_760_000.0


def _sanitize_probability(value: Any, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{field_name} must be a finite probability, got {value!r}")
    fval = float(value)
    if not math.isfinite(fval):
        raise ValueError(f"{field_name} must be finite, got {value!r}")
    return min(1.0, max(0.0, fval))


def _sanitize_optional_probability(value: Any, field_name: str) -> float | None:
    if value is None:
        return None
    return _sanitize_probability(value, field_name)


def _sanitize_interval_sec(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    fval = float(value)
    if not math.isfinite(fval) or fval < 0.0:
        return None
    return min(_MAX_INTERVAL_SEC, fval)


class RwkvSrsEngine:
    """Thread-safe stateful wrapper around RWKV_SRS for live Instant + Curve serving."""

    def __init__(
        self,
        model_path: str | Path = DEFAULT_V1_MODEL,
        *,
        cpu_mode: str = "fast",
        state_precision: str = "fp32",
        gpu_prediction_math: str = "fp16",
        prefer_gpu_batch_threshold: int = 128,
        undo_limit: int = 64,
        seed: int | None = None,
        epoch_ms: int = DEFAULT_EPOCH_MS,
        rollover_phase_ms: int = DEFAULT_ROLLOVER_PHASE_MS,
        runtime: RwkvRuntime | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self.backend: RwkvRuntime = runtime if runtime is not None else get_default_runtime()
        self.model_path = Path(model_path).resolve()
        self.cpu_mode = cpu_mode
        self.state_precision = state_precision
        self.gpu_prediction_math = gpu_prediction_math
        self.prefer_gpu_batch_threshold = int(prefer_gpu_batch_threshold)
        self.undo_limit = int(undo_limit)
        self.epoch_ms = int(epoch_ms)
        self.rollover_phase_ms = int(rollover_phase_ms)

        info = self.backend.inspect_model_artifact(self.model_path)
        if seed is None:
            seed = 12345 if info.model_version == "v5o" else 5489
        self.seed = int(seed)

        self.runtime: RwkvSession = self.backend.create_session(
            model=self.model_path,
            cpu_mode=cpu_mode,
            state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math,
            undo_limit=self.undo_limit,
            seed=self.seed,
        )
        self.has_gpu_predict = bool(self.runtime.gpu_available("predict"))

        self.cards: dict[int, CardMeta] = {}
        self.history_events: list[dict[str, Any]] = []
        self.last_review_ms: dict[int, int] = {}
        self.card_state: dict[int, int] = {}
        self.seen_cards: set[int] = set()
        self.curves: dict[int, ReviewCurve] = {}
        self._sorted_card_ids: list[int] | None = None
        self._meta_undo_stack: list[dict[str, Any]] = []

    def close(self) -> None:
        with self._lock:
            self.runtime.close()

    def ping(self) -> dict[str, Any]:
        return {"pong": True, "gpu_predict": bool(self.backend.gpu_available("predict"))}

    def gpu_info(self) -> dict[str, Any]:
        return {
            "predict": self.backend.gpu_device_info("predict"),
            "process": self.backend.gpu_device_info("process"),
        }

    def status(self) -> dict[str, Any]:
        with self._lock:
            info = self.runtime.model_info
            return {
                "model_path": str(self.model_path),
                "model_version": self.runtime.model_version,
                "artifact_sha256": info.artifact_sha256,
                "parameter_count": info.parameter_count,
                "supports_curves": info.capabilities.supports_curves,
                "output_kind": info.capabilities.output_kind,
                "cpu_mode": self.cpu_mode,
                "state_precision": self.runtime.state_precision,
                "gpu_predict_available": self.has_gpu_predict,
                "gpu_prediction_math": self.runtime.gpu_prediction_math,
                "registered_cards": len(self.cards),
                "processed_review_count": self.runtime.processed_review_count,
                "last_review_id": self.runtime.last_review_id,
                "undo_depth": self.runtime.current_undo_depth,
                "cached_curves": len(self.curves),
            }

    def register_cards(self, cards: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
        with self._lock:
            normalized = [normalize_card_meta(raw) for raw in cards]
            for meta in normalized:
                self.cards[meta["card_id"]] = meta
            self._sorted_card_ids = None
            return {"registered": len(normalized), "total_cards": len(self.cards)}

    def _sorted_card_ids_snapshot(self) -> list[int]:
        if self._sorted_card_ids is None:
            self._sorted_card_ids = sorted(self.cards)
        return self._sorted_card_ids

    def process_review(
        self,
        event: Mapping[str, Any],
        *,
        undoable: bool = True,
        return_curve_points: Sequence[float] | None = None,
        target_retention: float | None = 0.90,
    ) -> dict[str, Any]:
        with self._lock:
            t0 = time.perf_counter()
            validated_horizons = (
                _validate_horizons_sec(return_curve_points, "return_curve_points")
                if return_curve_points is not None
                else None
            )
            validated_retention = (
                _validate_target_retention(target_retention, "target_retention")
                if target_retention is not None
                else None
            )

            cid = strict_int(event["card_id"], "card_id")
            card_meta = self.cards.get(cid)
            auto_registered = card_meta is None
            if card_meta is None:
                card_meta = normalize_card_meta(event)

            prev_ms = self.last_review_ms.get(cid)
            prev_state = self.card_state.get(cid)
            was_seen = cid in self.seen_cards
            prev_curve = self.curves.get(cid)

            if self.runtime.model_version == "v1":
                v1_row = to_v1_process_row(
                    event,
                    meta=card_meta,
                    prev_ms=prev_ms,
                    prev_state=prev_state,
                    epoch_ms=self.epoch_ms,
                )
                finish_ms = strict_int(event["timestamp_ms"], "timestamp_ms")
                rating = v1_row["rating"]
                post_state = next_card_state(prev_state, rating)
                if undoable and self.undo_limit > 0:
                    pre_prob, curve = self.runtime.undoable_process(v1_row, return_curves=True)
                else:
                    pre_prob, curve = self.runtime.process(v1_row, return_curves=True)

                self.curves[cid] = curve
                curve_summary: dict[str, Any] | None = {}
                if validated_horizons:
                    raw_probs = self.backend.get_probability_many(
                        [curve] * len(validated_horizons), validated_horizons
                    )
                    probs = [
                        _sanitize_probability(p, "curve_probability") for p in raw_probs
                    ]
                    curve_summary["horizons_sec"] = validated_horizons
                    curve_summary["probabilities"] = probs
                if validated_retention is not None:
                    ivl = _sanitize_interval_sec(
                        self.backend.get_interval(curve, validated_retention)
                    )
                    curve_summary["target_retention"] = validated_retention
                    curve_summary["recommended_interval_sec"] = ivl
                    curve_summary["recommended_interval_days"] = (
                        ivl / SECONDS_PER_DAY if ivl is not None else None
                    )
            else:
                v5_row = to_v5o_answer_row(
                    event,
                    meta=card_meta,
                    is_first=not was_seen,
                    ordinal=len(self.history_events),
                    rollover_phase_ms=self.rollover_phase_ms,
                )
                finish_ms = v5_row["review_finish_ms"]
                rating = v5_row["rating"]
                post_state = next_card_state(prev_state, rating)
                if undoable and self.undo_limit > 0:
                    pre_prob = self.runtime.undoable_process(v5_row)
                else:
                    pre_prob = self.runtime.process(v5_row)
                curve_summary = None

            if auto_registered:
                self.cards[cid] = card_meta
                self._sorted_card_ids = None

            if undoable and self.undo_limit > 0:
                self._meta_undo_stack.append(
                    {
                        "card_id": cid,
                        "auto_registered": auto_registered,
                        "prev_ms": prev_ms,
                        "prev_state": prev_state,
                        "was_seen": was_seen,
                        "prev_curve": prev_curve,
                    }
                )
                if len(self._meta_undo_stack) > self.undo_limit:
                    self._meta_undo_stack.pop(0)
            else:
                self._meta_undo_stack.clear()

            self.last_review_ms[cid] = finish_ms
            self.card_state[cid] = post_state
            self.seen_cards.add(cid)
            self.history_events.append(dict(event))
            safe_pre_prob = _sanitize_optional_probability(
                pre_prob, "pre_review_recall_probability"
            )
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "card_id": cid,
                "pre_review_recall_probability": safe_pre_prob,
                "processed_review_count": self.runtime.processed_review_count,
                "undo_depth": self.runtime.current_undo_depth,
                "curve": curve_summary,
                "latency_ms": round(elapsed_ms, 4),
            }

    def process_many(
        self,
        events: Sequence[Mapping[str, Any]],
        *,
        return_curves: bool = True,
        mode: str = "fast",
    ) -> dict[str, Any]:
        with self._lock:
            if not events:
                return {
                    "ingested": 0,
                    "pre_review_probabilities": [],
                    "processed_review_count": self.runtime.processed_review_count,
                    "latency_ms": 0.0,
                }
            t0 = time.perf_counter()
            staged_cards = dict(self.cards)
            cards_added = False
            staged_last_ms = dict(self.last_review_ms)
            staged_state = dict(self.card_state)
            staged_seen = set(self.seen_cards)
            staged_events: list[dict[str, Any]] = []
            base_ordinal = len(self.history_events)

            if self.runtime.model_version == "v1":
                v1_rows: list[dict[str, Any]] = []
                row_card_ids: list[int] = []
                for ev in events:
                    cid = strict_int(ev["card_id"], "card_id")
                    if cid not in staged_cards:
                        staged_cards[cid] = normalize_card_meta(ev)
                        cards_added = True
                    prev_ms = staged_last_ms.get(cid)
                    prev_st = staged_state.get(cid)
                    row = to_v1_process_row(
                        ev,
                        meta=staged_cards[cid],
                        prev_ms=prev_ms,
                        prev_state=prev_st,
                        epoch_ms=self.epoch_ms,
                    )
                    v1_rows.append(dict(row))
                    row_card_ids.append(cid)
                    staged_last_ms[cid] = strict_int(ev["timestamp_ms"], "timestamp_ms")
                    staged_state[cid] = next_card_state(prev_st, row["rating"])
                    staged_seen.add(cid)
                    staged_events.append(dict(ev))

                batch = self.backend.make_review_batch(v1_rows)
                results = self.runtime.process_many(
                    batch,
                    mode=mode,
                    return_curves=return_curves,
                )
                if return_curves:
                    pre_probs: list[float | None] = []
                    staged_curves: dict[int, ReviewCurve] = {}
                    for cid, (prob, curve) in zip(row_card_ids, results):
                        pre_probs.append(prob)
                        staged_curves[cid] = curve
                    self.curves.update(staged_curves)
                else:
                    pre_probs = list(results)
            else:
                v5_rows: list[dict[str, Any]] = []
                for offset, ev in enumerate(events):
                    cid = strict_int(ev["card_id"], "card_id")
                    if cid not in staged_cards:
                        staged_cards[cid] = normalize_card_meta(ev)
                        cards_added = True
                    prev_st = staged_state.get(cid)
                    row_v5 = to_v5o_answer_row(
                        ev,
                        meta=staged_cards[cid],
                        is_first=cid not in staged_seen,
                        ordinal=base_ordinal + offset,
                        rollover_phase_ms=self.rollover_phase_ms,
                    )
                    v5_rows.append(dict(row_v5))
                    staged_last_ms[cid] = row_v5["review_finish_ms"]
                    staged_state[cid] = next_card_state(prev_st, row_v5["rating"])
                    staged_seen.add(cid)
                    staged_events.append(dict(ev))

                v5_batch = self.backend.make_v5o_batch(v5_rows, kind="answer")
                pre_probs = list(self.runtime.process_many(v5_batch, mode=mode))

            self._meta_undo_stack.clear()
            self.cards = staged_cards
            if cards_added:
                self._sorted_card_ids = None
            self.last_review_ms = staged_last_ms
            self.card_state = staged_state
            self.seen_cards = staged_seen
            self.history_events.extend(staged_events)

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "ingested": len(events),
                "pre_review_probabilities": pre_probs,
                "processed_review_count": self.runtime.processed_review_count,
                "latency_ms": round(elapsed_ms, 4),
            }

    def predict_cards(
        self,
        *,
        timestamp_ms: int,
        card_ids: Sequence[int] | None = None,
        mode: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            t0 = time.perf_counter()
            target_ms = strict_int(timestamp_ms, "timestamp_ms")
            cids = (
                [strict_int(c, "card_id") for c in card_ids]
                if card_ids is not None
                else self._sorted_card_ids_snapshot()
            )

            if self.runtime.model_version == "v5o":
                skipped_unseen = [c for c in cids if c not in self.seen_cards]
                eligible = [c for c in cids if c in self.seen_cards]
            else:
                skipped_unseen = []
                eligible = cids

            if not eligible:
                return {
                    "timestamp_ms": target_ms,
                    "predictions": {},
                    "skipped_unseen_card_ids": skipped_unseen,
                    "mode_used": "none",
                    "latency_ms": 0.0,
                }

            chosen_mode = mode or (
                "gpu"
                if self.has_gpu_predict and len(eligible) >= self.prefer_gpu_batch_threshold
                else "fast"
            )
            if chosen_mode not in ("fast", "gpu", "oracle"):
                raise ValueError(f"Unsupported prediction mode: {chosen_mode!r}")

            if self.runtime.model_version == "v1":
                q_rows: list[dict[str, Any]] = [
                    dict(
                        to_v1_query_row(
                            card_id=cid,
                            timestamp_ms=target_ms,
                            review_id=target_ms + idx,
                            meta=self.cards.get(cid),
                            prev_ms=self.last_review_ms.get(cid),
                            epoch_ms=self.epoch_ms,
                        )
                    )
                    for idx, cid in enumerate(eligible)
                ]
                batch = self.backend.make_prediction_batch(q_rows)
                if chosen_mode in ("fast", "gpu"):
                    probs = list(self.runtime.predict_many_f32(batch, mode=chosen_mode))
                else:
                    probs = list(self.runtime.predict_many(batch, mode="oracle"))
            else:
                q_rows_v5: list[dict[str, Any]] = [
                    dict(
                        to_v5o_query_row(
                            card_id=cid,
                            target_timestamp_ms=target_ms,
                            rollover_phase_ms=self.rollover_phase_ms,
                        )
                    )
                    for cid in eligible
                ]
                q_batch = self.backend.make_v5o_batch(q_rows_v5, kind="query")
                if chosen_mode in ("fast", "gpu"):
                    probs = list(self.runtime.predict_many_f32(q_batch, mode=chosen_mode))
                else:
                    probs = list(self.runtime.predict_many(q_batch, mode="oracle"))

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "timestamp_ms": target_ms,
                "predictions": {
                    str(cid): _sanitize_probability(p, "prediction_probability")
                    for cid, p in zip(eligible, probs)
                },
                "skipped_unseen_card_ids": skipped_unseen,
                "mode_used": chosen_mode,
                "latency_ms": round(elapsed_ms, 4),
            }

    def query_curve(
        self,
        *,
        card_id: int,
        horizons_sec: Sequence[float] | None = None,
        target_retentions: Sequence[float] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            t0 = time.perf_counter()
            if not self.runtime.capabilities.supports_curves:
                raise ValueError(
                    f"Model version {self.runtime.model_version!r} does not support RWKV-Curve."
                )
            cid = strict_int(card_id, "card_id")
            curve = self.curves.get(cid)
            if curve is None:
                raise KeyError(f"No processed RWKV-Curve cached for card_id={cid}.")

            validated_horizons = (
                _validate_horizons_sec(horizons_sec, "horizons_sec")
                if horizons_sec is not None
                else []
            )
            horizons = validated_horizons if validated_horizons else list(DEFAULT_CURVE_HORIZONS_SEC)
            raw_probs = self.backend.get_probability_many([curve] * len(horizons), horizons)
            probs = [_sanitize_probability(p, "curve_probability") for p in raw_probs]

            validated_targets = (
                _validate_target_retentions(target_retentions, "target_retentions")
                if target_retentions is not None
                else []
            )
            targets = validated_targets if validated_targets else list(DEFAULT_TARGET_RETENTIONS)
            intervals: dict[str, dict[str, float | None]] = {}
            for r in targets:
                ivl = _sanitize_interval_sec(self.backend.get_interval(curve, r))
                intervals[f"{r:.2f}"] = {
                    "seconds": ivl,
                    "days": (ivl / SECONDS_PER_DAY) if ivl is not None else None,
                }

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "card_id": cid,
                "horizons_sec": horizons,
                "probabilities": probs,
                "intervals": intervals,
                "latency_ms": round(elapsed_ms, 4),
            }

    def undo(self) -> dict[str, Any]:
        with self._lock:
            t0 = time.perf_counter()
            remaining = self.runtime.undo_last_process()
            if self._meta_undo_stack:
                snap = self._meta_undo_stack.pop()
                cid = snap["card_id"]
                if snap.get("auto_registered"):
                    self.cards.pop(cid, None)
                    self._sorted_card_ids = None
                if snap["prev_ms"] is None:
                    self.last_review_ms.pop(cid, None)
                else:
                    self.last_review_ms[cid] = snap["prev_ms"]
                if snap["prev_state"] is None:
                    self.card_state.pop(cid, None)
                else:
                    self.card_state[cid] = snap["prev_state"]
                if not snap["was_seen"]:
                    self.seen_cards.discard(cid)
                if snap["prev_curve"] is None:
                    self.curves.pop(cid, None)
                else:
                    self.curves[cid] = snap["prev_curve"]
            if self.history_events:
                self.history_events.pop()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "remaining_undo_depth": remaining,
                "processed_review_count": self.runtime.processed_review_count,
                "latency_ms": round(elapsed_ms, 4),
            }

    def save_checkpoint(self, path: str | Path) -> dict[str, Any]:
        with self._lock:
            return save_engine_checkpoint(self, path)

    def load_checkpoint(self, path: str | Path) -> dict[str, Any]:
        with self._lock:
            return load_engine_checkpoint(self, path)

    def rebuild(
        self,
        *,
        cards: Sequence[Mapping[str, Any]],
        events: Sequence[Mapping[str, Any]],
        mode: str = "fast",
    ) -> dict[str, Any]:
        with self._lock:
            return rebuild_engine_state(self, cards=cards, events=events, mode=mode)

    def dispatch(self, req: Mapping[str, Any]) -> dict[str, Any]:
        """Backwards-compatible RPC dispatcher delegating to `engine.protocol.dispatch_rpc`."""
        from engine.protocol import dispatch_rpc

        return dispatch_rpc(self, req)
