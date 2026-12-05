"""Thread-safe stateful RWKV-SRS engine managing live Instant + Curve inference."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import math
from pathlib import Path
import threading
import time
from typing import Any

from engine.checkpoint import (
    EngineSidecarState,
    companion_paths,
    load_curves_binary,
    load_sidecar_state,
    save_curves_binary,
    save_sidecar_state,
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

DEFAULT_CURVE_HORIZONS_SEC: list[float] = [
    60.0,
    3600.0,
    86400.0,
    604800.0,
    2592000.0,
    7776000.0,
]
DEFAULT_TARGET_RETENTIONS: list[float] = [0.95, 0.90, 0.85, 0.80]

_RT_MIN_MS = 300.0
_RT_MAX_MS = 120_000.0
_RT_MIN_RATIO = 0.35
_RT_MAX_RATIO = 3.0
_RT_FLUENT_RATIO = 0.78
_RT_EFFORTFUL_RATIO = 1.55
_RT_MIN_MULTIPLIER = 0.88
_RT_MAX_MULTIPLIER = 1.12
_RT_HARD_MIN_MULTIPLIER = 0.92
_LOG_FLUENT_SPAN = math.log(_RT_FLUENT_RATIO / _RT_MIN_RATIO)
_LOG_EFFORTFUL_SPAN = math.log(_RT_MAX_RATIO / _RT_EFFORTFUL_RATIO)


def _is_valid_rt_ms(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    fval = float(value)
    return math.isfinite(fval) and _RT_MIN_MS <= fval <= _RT_MAX_MS


def compute_rt_fluency_multiplier(
    duration_ms: float | int | None,
    median_rt_ms: float | int | None,
    rating: int,
) -> float:
    """Compute bounded ACT-R x Bjork RT-Fluency stability multiplier in [0.88, 1.12].

    Mirrors `shared/cognitiveScheduler.ts:computeFluencyMultiplier` bit-for-bit:
    - Rating 3 (Good) / 4 (Easy): fast recall (rt_ratio < 0.78) boosts smoothly up to 1.12x;
      slow struggle (rt_ratio > 1.55) dampens smoothly down to 0.88x.
    - Rating 2 (Hard): never boosts; slow struggle gently nudges down to 0.92x.
    - Rating 1 (Again) or invalid RTs: exact 1.0x identity.
    """
    if isinstance(rating, bool) or not _is_valid_rt_ms(duration_ms) or not _is_valid_rt_ms(median_rt_ms):
        return 1.0

    rt_ratio = min(_RT_MAX_RATIO, max(_RT_MIN_RATIO, float(duration_ms) / float(median_rt_ms)))
    mult = 1.0

    if rating in (3, 4):
        if rt_ratio < _RT_FLUENT_RATIO:
            progress = min(1.0, max(0.0, math.log(_RT_FLUENT_RATIO / rt_ratio) / _LOG_FLUENT_SPAN))
            mult = 1.0 + (_RT_MAX_MULTIPLIER - 1.0) * progress
        elif rt_ratio > _RT_EFFORTFUL_RATIO:
            progress = min(1.0, max(0.0, math.log(rt_ratio / _RT_EFFORTFUL_RATIO) / _LOG_EFFORTFUL_SPAN))
            mult = 1.0 - (1.0 - _RT_MIN_MULTIPLIER) * progress
    elif rating == 2 and rt_ratio > _RT_EFFORTFUL_RATIO:
        progress = min(1.0, max(0.0, math.log(rt_ratio / _RT_EFFORTFUL_RATIO) / _LOG_EFFORTFUL_SPAN))
        mult = 1.0 - (1.0 - _RT_HARD_MIN_MULTIPLIER) * progress

    bounded = min(_RT_MAX_MULTIPLIER, max(_RT_MIN_MULTIPLIER, mult))
    return round(bounded, 6)


def apply_rt_fluency_calibration(
    stability: float,
    duration_ms: float | int | None,
    median_rt_ms: float | int | None,
    rating: int,
) -> float:
    """Apply bounded ACT-R x Bjork RT-Fluency calibration to a card stability estimate (days).

    Guarantees output is finite, strictly >= 0.01 days, and bounded within [0.88x, 1.12x]
    of positive input stability. Returns input stability unchanged on lapses or missing RTs.
    """
    if isinstance(stability, bool) or not isinstance(stability, (int, float)):
        raise TypeError("stability must be a finite numeric value")
    base = float(stability)
    if not math.isfinite(base):
        raise ValueError("stability must be finite")
    if base <= 0.0:
        return 0.01
    multiplier = compute_rt_fluency_multiplier(duration_ms, median_rt_ms, rating)
    if multiplier == 1.0:
        return base
    return round(max(0.01, base * multiplier), 8)


def _validate_target_retention(value: Any, field_name: str = "target_retention") -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(
            f"{field_name} must be a numeric value in (0, 1), got {type(value).__name__}"
        )
    fval = float(value)
    if not math.isfinite(fval) or not (0.0 < fval < 1.0):
        raise ValueError(
            f"{field_name} must be finite and strictly in (0, 1), got {value!r}"
        )
    return fval


def _validate_target_retentions(
    values: Sequence[float],
    field_name: str = "target_retentions",
) -> list[float]:
    if isinstance(values, (str, bytes)):
        raise TypeError(f"{field_name} must be a sequence of finite numeric values in (0, 1)")
    return [_validate_target_retention(r, field_name) for r in values]


def _validate_horizons_sec(
    values: Sequence[float],
    field_name: str = "horizons_sec",
) -> list[float]:
    if isinstance(values, (str, bytes)):
        raise TypeError(f"{field_name} must be a sequence of finite numeric values >= 0")
    validated: list[float] = []
    for item in values:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise TypeError(
                f"{field_name} items must be numeric values >= 0, got {type(item).__name__}"
            )
        fval = float(item)
        if not math.isfinite(fval) or fval < 0.0:
            raise ValueError(f"{field_name} items must be finite and >= 0, got {item!r}")
        validated.append(fval)
    return validated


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

        # Catalog & causal state tracking for seamless integer-ms backend calls
        self.cards: dict[int, CardMeta] = {}
        self.history_events: list[dict[str, Any]] = []
        self.last_review_ms: dict[int, int] = {}
        self.card_state: dict[int, int] = {}
        self.seen_cards: set[int] = set()
        self.curves: dict[int, ReviewCurve] = {}
        # Sorted card catalog is stable between registrations; rebuild lazily on demand.
        self._sorted_card_ids: list[int] | None = None
        # LIFO undo stack mirroring runtime's undo_limit for Python-side metadata/curves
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
                    probs = self.backend.get_probability_many(
                        [curve] * len(validated_horizons), validated_horizons
                    )
                    curve_summary["horizons_sec"] = validated_horizons
                    curve_summary["probabilities"] = probs
                if validated_retention is not None:
                    ivl = self.backend.get_interval(curve, validated_retention)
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
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "card_id": cid,
                "pre_review_recall_probability": pre_prob,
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
                "predictions": {str(cid): float(p) for cid, p in zip(eligible, probs)},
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
            probs = self.backend.get_probability_many([curve] * len(horizons), horizons)

            validated_targets = (
                _validate_target_retentions(target_retentions, "target_retentions")
                if target_retentions is not None
                else []
            )
            targets = validated_targets if validated_targets else list(DEFAULT_TARGET_RETENTIONS)
            intervals: dict[str, dict[str, float | None]] = {}
            for r in targets:
                ivl = self.backend.get_interval(curve, r)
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
            t0 = time.perf_counter()
            ckpt = Path(path).resolve()
            ckpt.parent.mkdir(parents=True, exist_ok=True)
            self.runtime.save_checkpoint(ckpt)

            sidecar_path, curves_path = companion_paths(ckpt)
            curves_bytes = save_curves_binary(curves_path, self.curves)
            save_sidecar_state(
                sidecar_path,
                EngineSidecarState(
                    epoch_ms=self.epoch_ms,
                    rollover_phase_ms=self.rollover_phase_ms,
                    cards=self.cards,
                    last_review_ms=self.last_review_ms,
                    card_state=self.card_state,
                    seen_cards=self.seen_cards,
                    history_events=self.history_events,
                ),
            )

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "checkpoint_path": str(ckpt),
                "checkpoint_bytes": ckpt.stat().st_size,
                "curves_bytes": curves_bytes,
                "latency_ms": round(elapsed_ms, 4),
            }

    def load_checkpoint(self, path: str | Path) -> dict[str, Any]:
        with self._lock:
            t0 = time.perf_counter()
            ckpt = Path(path).resolve()
            sidecar_path, curves_path = companion_paths(ckpt)

            # Validate companion artifacts before replacing live runtime state.
            sidecar_state = load_sidecar_state(sidecar_path) if sidecar_path.exists() else None
            loaded_curves = load_curves_binary(curves_path) if curves_path.exists() else {}

            new_rt = self.backend.load_checkpoint_session(
                checkpoint=ckpt,
                checkpoint_model=self.model_path,
                cpu_mode=self.cpu_mode,
                state_precision=self.state_precision,
                gpu_prediction_math=self.gpu_prediction_math,
                undo_limit=self.undo_limit,
            )
            self.runtime.close()
            self.runtime = new_rt
            self.has_gpu_predict = bool(self.runtime.gpu_available("predict"))
            self._meta_undo_stack.clear()

            if sidecar_state is not None:
                self.epoch_ms = sidecar_state.epoch_ms
                self.rollover_phase_ms = sidecar_state.rollover_phase_ms
                self.cards = sidecar_state.cards
                self.last_review_ms = sidecar_state.last_review_ms
                self.card_state = sidecar_state.card_state
                self.seen_cards = sidecar_state.seen_cards
                self.history_events = sidecar_state.history_events

            self.curves = loaded_curves
            self._sorted_card_ids = None

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "checkpoint_path": str(ckpt),
                "processed_review_count": self.runtime.processed_review_count,
                "registered_cards": len(self.cards),
                "cached_curves": len(self.curves),
                "latency_ms": round(elapsed_ms, 4),
            }

    def rebuild(
        self,
        *,
        cards: Sequence[Mapping[str, Any]],
        events: Sequence[Mapping[str, Any]],
        mode: str = "fast",
    ) -> dict[str, Any]:
        with self._lock:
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

            if self.runtime.model_version == "v5o":
                v5_rows: list[dict[str, Any]] = []
                for idx, ev in enumerate(retained_events):
                    cid = strict_int(ev["card_id"], "card_id")
                    prev_st = new_card_state.get(cid)
                    row_v5 = to_v5o_answer_row(
                        ev,
                        meta=new_cards[cid],
                        is_first=cid not in new_seen,
                        ordinal=idx,
                        rollover_phase_ms=self.rollover_phase_ms,
                    )
                    v5_rows.append(dict(row_v5))
                    new_last_ms[cid] = row_v5["review_finish_ms"]
                    new_card_state[cid] = next_card_state(prev_st, row_v5["rating"])
                    new_seen.add(cid)

                retained_count = self.runtime.rebuild_retained_history(
                    self.backend.make_v5o_batch(v5_rows, kind="answer"),
                    cards=list(new_cards.values()),
                    rollover_phase_ms=self.rollover_phase_ms,
                    mode=mode,
                )
            else:
                new_rt = self.backend.create_session(
                    model=self.model_path,
                    cpu_mode=self.cpu_mode,
                    state_precision=self.state_precision,
                    gpu_prediction_math=self.gpu_prediction_math,
                    undo_limit=self.undo_limit,
                    seed=self.seed,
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
                            epoch_ms=self.epoch_ms,
                        )
                        v1_rows.append(dict(row_v1))
                        row_cids.append(cid)
                        new_last_ms[cid] = strict_int(ev["timestamp_ms"], "timestamp_ms")
                        new_card_state[cid] = next_card_state(prev_st, row_v1["rating"])
                        new_seen.add(cid)

                    if v1_rows:
                        res = new_rt.process_many(
                            self.backend.make_review_batch(v1_rows),
                            mode=mode,
                            return_curves=True,
                        )
                        for cid, (_prob, curve) in zip(row_cids, res):
                            new_curves[cid] = curve
                except BaseException:
                    new_rt.close()
                    raise

                self.runtime.close()
                self.runtime = new_rt
                self.has_gpu_predict = bool(self.runtime.gpu_available("predict"))
                retained_count = len(v1_rows)

            self.cards = new_cards
            self._sorted_card_ids = None
            self.last_review_ms = new_last_ms
            self.card_state = new_card_state
            self.seen_cards = new_seen
            self.curves = new_curves
            self._meta_undo_stack.clear()
            self.history_events = retained_events

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "retained_review_count": retained_count,
                "catalog_card_count": len(self.cards),
                "latency_ms": round(elapsed_ms, 4),
            }

    def dispatch(self, req: Mapping[str, Any]) -> dict[str, Any]:
        """Backwards-compatible RPC dispatcher delegating to `engine.protocol.dispatch_rpc`."""
        from engine.protocol import dispatch_rpc

        return dispatch_rpc(self, req)
