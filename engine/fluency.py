"""RT-Fluency calibration and inference parameter validators for RWKV-SRS."""

from __future__ import annotations

from collections.abc import Sequence
import math
from typing import Any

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
_MAX_HORIZON_SEC = 1e12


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
    scaled = base * multiplier
    if not math.isfinite(scaled):
        return base
    return round(max(0.01, scaled), 8)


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
        if not math.isfinite(fval) or fval < 0.0 or fval > _MAX_HORIZON_SEC:
            raise ValueError(
                f"{field_name} items must be finite and in [0, {_MAX_HORIZON_SEC:g}], got {item!r}"
            )
        validated.append(fval)
    return validated

