"""Pure, stateless row normalization and V1 / V5o schema conversion functions."""

from __future__ import annotations

from collections.abc import Mapping
import math
from typing import Any, Final, TypedDict

from engine.runtime import DEFAULT_EPOCH_MS, DEFAULT_ROLLOVER_PHASE_MS

COLD_ELAPSED_SENTINEL: Final[float] = -1.0
MS_PER_SECOND: Final[float] = 1_000.0
SECONDS_PER_DAY: Final[float] = 86_400.0
MS_PER_DAY: Final[int] = 86_400_000
MAX_TIMESTAMP_MS: Final[int] = 8_640_000_000_000_000
MAX_DURATION_MS: Final[int] = MS_PER_DAY * 365


class CardMeta(TypedDict):
    """Normalized catalog metadata for a single card."""

    card_id: int
    note_id: int | None
    deck_id: int | None
    preset_id: int | None
    card_creation_ms: int | None


class V1ProcessRow(TypedDict):
    """11-field V1 ReviewBatch process schema."""

    review_id: int
    card_id: int
    note_id: int | None
    deck_id: int | None
    preset_id: int | None
    day_offset: float
    elapsed_days: float
    elapsed_seconds: float
    rating: int
    duration: float
    state: int


class V1QueryRow(TypedDict):
    """8-field V1 PredictionBatch query schema."""

    review_id: int
    card_id: int
    note_id: int | None
    deck_id: int | None
    preset_id: int | None
    day_offset: float
    elapsed_days: float
    elapsed_seconds: float


class V5oAnswerRow(TypedDict):
    """13-field V5o-a integer-millisecond answer schema."""

    review_id: int
    card_id: int
    note_id: int | None
    deck_id: int | None
    preset_id: int | None
    card_creation_ms: int | None
    review_start_ms: int
    review_finish_ms: int
    duration_ms: int
    source_ordinal: int
    rollover_phase_ms: int
    rating: int
    is_original_first_review: bool


class V5oQueryRow(TypedDict):
    """3-field V5o-a integer-millisecond query schema."""

    card_id: int
    target_timestamp_ms: int
    rollover_phase_ms: int


def strict_int(value: Any, field_name: str) -> int:
    """Strictly parse an integer value, rejecting bool, non-integer/non-finite float, and invalid strings."""
    if isinstance(value, bool):
        raise TypeError(f"{field_name} must be int, not bool")
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            raise TypeError(f"{field_name} must be an integer value, got float {value!r}")
        return int(value)
    return int(value)


_strict_int = strict_int


def _strict_optional_int(value: Any, field_name: str) -> int | None:
    if value is None:
        return None
    return strict_int(value, field_name)


def _validate_rating(rating: Any) -> int:
    r = strict_int(rating, "rating")
    if r < 1 or r > 4:
        raise ValueError(f"rating must be in 1..4, got {r}")
    return r


def validate_card_state(state: Any, field_name: str = "state") -> int:
    """Validate Anki/FSRS card state integer in 0..3."""
    st = strict_int(state, field_name)
    if st < 0 or st > 3:
        raise ValueError(f"{field_name} must be in 0..3, got {st}")
    return st


def validate_rollover_phase_ms(phase_ms: Any) -> int:
    """Validate daily rollover phase in [0, 86_400_000)."""
    val = strict_int(phase_ms, "rollover_phase_ms")
    if val < 0 or val >= MS_PER_DAY:
        raise ValueError(f"rollover_phase_ms must be in [0, {MS_PER_DAY}), got {val}")
    return val


_validate_rollover_phase_ms = validate_rollover_phase_ms


def normalize_card_meta(raw: Mapping[str, Any]) -> CardMeta:
    """Normalize raw card registration dictionary into strict CardMeta."""
    return {
        "card_id": strict_int(raw["card_id"], "card_id"),
        "note_id": _strict_optional_int(raw.get("note_id"), "note_id"),
        "deck_id": _strict_optional_int(raw.get("deck_id"), "deck_id"),
        "preset_id": _strict_optional_int(raw.get("preset_id"), "preset_id"),
        "card_creation_ms": _strict_optional_int(raw.get("card_creation_ms"), "card_creation_ms"),
    }


def _resolve_meta(card_id: int, meta: CardMeta | Mapping[str, Any] | None) -> CardMeta:
    if meta is None:
        return {
            "card_id": card_id,
            "note_id": None,
            "deck_id": None,
            "preset_id": None,
            "card_creation_ms": None,
        }
    return normalize_card_meta({**meta, "card_id": card_id})


def _validate_timestamp_ms(value: Any, field_name: str = "timestamp_ms") -> int:
    ts = strict_int(value, field_name)
    if ts < 0 or ts > MAX_TIMESTAMP_MS:
        raise ValueError(f"{field_name} must be in [0, {MAX_TIMESTAMP_MS}], got {ts}")
    return ts


def _validate_duration_ms(value: Any, field_name: str = "duration_ms") -> int:
    dur = strict_int(value, field_name)
    if dur < 0 or dur > MAX_DURATION_MS:
        raise ValueError(f"{field_name} must be in [0, {MAX_DURATION_MS}], got {dur}")
    return dur


def compute_day_offset(timestamp_ms: int, epoch_ms: int = DEFAULT_EPOCH_MS) -> float:
    """Compute floating-point day offset relative to epoch_ms."""
    ts = _validate_timestamp_ms(timestamp_ms, "timestamp_ms")
    ep = _validate_timestamp_ms(epoch_ms, "epoch_ms")
    return (ts - ep) / float(MS_PER_DAY)


def next_card_state(prev_state: int | None, rating: int) -> int:
    """Compute post-review Anki/FSRS card state (1=Learning, 2=Review, 3=Relearning)."""
    r = _validate_rating(rating)
    if prev_state is None:
        return 1 if r < 3 else 2
    ps = strict_int(prev_state, "prev_state")
    if r == 1:
        return 3 if ps >= 2 else 1
    return 2


def to_v1_process_row(
    event: Mapping[str, Any],
    *,
    meta: CardMeta | Mapping[str, Any] | None = None,
    prev_ms: int | None,
    prev_state: int | None,
    epoch_ms: int = DEFAULT_EPOCH_MS,
) -> V1ProcessRow:
    """Convert a unified integer-ms review event into a V1 process row."""
    cid = strict_int(event["card_id"], "card_id")
    card_meta = _resolve_meta(cid, meta)
    finish_ms = _validate_timestamp_ms(event["timestamp_ms"], "timestamp_ms")
    duration_ms = _validate_duration_ms(event["duration_ms"], "duration_ms")
    rating = _validate_rating(event["rating"])
    review_id = (
        strict_int(event["review_id"], "review_id")
        if event.get("review_id") is not None
        else finish_ms
    )
    if event.get("state") is not None:
        state = validate_card_state(event["state"], "state")
    elif prev_state is None:
        state = 0
    else:
        state = validate_card_state(prev_state, "prev_state")

    if prev_ms is None:
        elapsed_s = COLD_ELAPSED_SENTINEL
        elapsed_d = COLD_ELAPSED_SENTINEL
    else:
        prev = _validate_timestamp_ms(prev_ms, "prev_ms")
        elapsed_s = max(0.0, (finish_ms - prev) / MS_PER_SECOND)
        elapsed_d = elapsed_s / SECONDS_PER_DAY

    return {
        "review_id": review_id,
        "card_id": cid,
        "note_id": card_meta["note_id"],
        "deck_id": card_meta["deck_id"],
        "preset_id": card_meta["preset_id"],
        "day_offset": compute_day_offset(finish_ms, epoch_ms),
        "elapsed_days": elapsed_d,
        "elapsed_seconds": elapsed_s,
        "rating": rating,
        "duration": duration_ms / MS_PER_SECOND,
        "state": state,
    }


def to_v1_query_row(
    *,
    card_id: int,
    timestamp_ms: int,
    review_id: int | None = None,
    meta: CardMeta | Mapping[str, Any] | None = None,
    prev_ms: int | None = None,
    epoch_ms: int = DEFAULT_EPOCH_MS,
) -> V1QueryRow:
    """Convert an observational card query at timestamp_ms into a V1 PredictionBatch row."""
    cid = strict_int(card_id, "card_id")
    target_ms = _validate_timestamp_ms(timestamp_ms, "timestamp_ms")
    rid = strict_int(review_id, "review_id") if review_id is not None else target_ms
    card_meta = _resolve_meta(cid, meta)

    if prev_ms is None:
        elapsed_s = COLD_ELAPSED_SENTINEL
        elapsed_d = COLD_ELAPSED_SENTINEL
    else:
        prev = _validate_timestamp_ms(prev_ms, "prev_ms")
        elapsed_s = max(0.0, (target_ms - prev) / MS_PER_SECOND)
        elapsed_d = elapsed_s / SECONDS_PER_DAY

    return {
        "review_id": rid,
        "card_id": cid,
        "note_id": card_meta["note_id"],
        "deck_id": card_meta["deck_id"],
        "preset_id": card_meta["preset_id"],
        "day_offset": compute_day_offset(target_ms, epoch_ms),
        "elapsed_days": elapsed_d,
        "elapsed_seconds": elapsed_s,
    }


def to_v5o_answer_row(
    event: Mapping[str, Any],
    *,
    meta: CardMeta | Mapping[str, Any] | None = None,
    is_first: bool,
    ordinal: int,
    rollover_phase_ms: int = DEFAULT_ROLLOVER_PHASE_MS,
) -> V5oAnswerRow:
    """Convert a unified integer-ms review event into a 13-field V5o answer row."""
    cid = strict_int(event["card_id"], "card_id")
    card_meta = _resolve_meta(cid, meta)
    finish_ms = _validate_timestamp_ms(event["timestamp_ms"], "timestamp_ms")
    duration_ms = _validate_duration_ms(event["duration_ms"], "duration_ms")
    start_ms = (
        _validate_timestamp_ms(event["review_start_ms"], "review_start_ms")
        if event.get("review_start_ms") is not None
        else max(0, finish_ms - duration_ms)
    )
    if start_ms > finish_ms:
        raise ValueError(
            f"review_start_ms ({start_ms}) must be <= review_finish_ms ({finish_ms})"
        )
    review_id = (
        strict_int(event["review_id"], "review_id")
        if event.get("review_id") is not None
        else finish_ms
    )
    source_ordinal = (
        strict_int(event["source_ordinal"], "source_ordinal")
        if event.get("source_ordinal") is not None
        else strict_int(ordinal, "ordinal")
    )
    if source_ordinal < 0:
        raise ValueError(f"source_ordinal must be >= 0, got {source_ordinal}")
    phase_ms = validate_rollover_phase_ms(
        event["rollover_phase_ms"]
        if event.get("rollover_phase_ms") is not None
        else rollover_phase_ms
    )
    rating = _validate_rating(event["rating"])
    if event.get("is_original_first_review") is not None:
        raw_first = event["is_original_first_review"]
        if not isinstance(raw_first, bool):
            raise TypeError(
                f"is_original_first_review must be bool, got {type(raw_first).__name__}"
            )
        first_flag = raw_first
    else:
        if not isinstance(is_first, bool):
            raise TypeError(f"is_first must be bool, got {type(is_first).__name__}")
        first_flag = is_first

    return {
        "review_id": review_id,
        "card_id": cid,
        "note_id": card_meta["note_id"],
        "deck_id": card_meta["deck_id"],
        "preset_id": card_meta["preset_id"],
        "card_creation_ms": card_meta["card_creation_ms"],
        "review_start_ms": start_ms,
        "review_finish_ms": finish_ms,
        "duration_ms": duration_ms,
        "source_ordinal": source_ordinal,
        "rollover_phase_ms": phase_ms,
        "rating": rating,
        "is_original_first_review": first_flag,
    }


def to_v5o_query_row(
    *,
    card_id: int,
    target_timestamp_ms: int,
    rollover_phase_ms: int = DEFAULT_ROLLOVER_PHASE_MS,
) -> V5oQueryRow:
    """Convert an observational card query into a 3-field V5o query row."""
    return {
        "card_id": strict_int(card_id, "card_id"),
        "target_timestamp_ms": _validate_timestamp_ms(target_timestamp_ms, "target_timestamp_ms"),
        "rollover_phase_ms": validate_rollover_phase_ms(rollover_phase_ms),
    }
