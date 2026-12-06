/**
 * ACT-R x Bjork RT-Fluency Stability Calibration
 */

import { clampNumber } from './constants.ts';
import {
  isValidRtMs,
  round6,
  RT_FLUENCY_EFFORTFUL_RATIO,
  RT_FLUENCY_FLUENT_RATIO,
  RT_FLUENCY_HARD_MIN_MULTIPLIER,
  RT_FLUENCY_MAX_MULTIPLIER,
  RT_FLUENCY_MAX_RATIO,
  RT_FLUENCY_MIN_MULTIPLIER,
  RT_FLUENCY_MIN_RATIO,
} from './cognitiveHintsAndFlow.ts';

const LOG_FLUENT_SPAN = Math.log(RT_FLUENCY_FLUENT_RATIO / RT_FLUENCY_MIN_RATIO);
const LOG_EFFORTFUL_SPAN = Math.log(RT_FLUENCY_MAX_RATIO / RT_FLUENCY_EFFORTFUL_RATIO);

export interface FluencyModulation {
  multiplier: number; // strictly bounded [0.88, 1.12]
  rtRatio: number;
  band: 'fluent' | 'normal' | 'effortful';
}

/**
 * Smooth log-ratio ACT-R x Bjork stability calibration factor from response fluency.
 *
 * In ACT-R, retrieval latency scales inversely with memory activation
 * (`RT = F * exp(-f * A) + t0`), so `ln(RT / medianRT)` tracks retrieval fluency.
 * - Rating 3 (Good) / 4 (Easy): fast fluent recall (`rtRatio < 0.78`) smoothly boosts
 *   stability growth up to `1.12x`; effortful struggle (`rtRatio > 1.55`) gently
 *   dampens stability down to `0.88x` to prevent premature forgetting.
 * - Rating 2 (Hard): never boosts; effortful struggle gently nudges down to `0.92x`.
 * - Rating 1 (Again): never boosts or alters lapse reset (`1.0x`).
 */
export function computeFluencyMultiplier(
  durationMs: number | null | undefined,
  medianRtMs: number | null | undefined,
  rating: 1 | 2 | 3 | 4,
): FluencyModulation {
  if (!isValidRtMs(durationMs) || !isValidRtMs(medianRtMs)) {
    return { multiplier: 1.0, rtRatio: 1.0, band: 'normal' };
  }

  const rtRatio = clampNumber(
    durationMs / medianRtMs,
    RT_FLUENCY_MIN_RATIO,
    RT_FLUENCY_MAX_RATIO,
  );
  const band: FluencyModulation['band'] =
    rtRatio < RT_FLUENCY_FLUENT_RATIO
      ? 'fluent'
      : rtRatio > RT_FLUENCY_EFFORTFUL_RATIO
        ? 'effortful'
        : 'normal';

  let multiplier = 1.0;

  if (rating === 3 || rating === 4) {
    if (rtRatio < RT_FLUENCY_FLUENT_RATIO) {
      const progress = Math.log(RT_FLUENCY_FLUENT_RATIO / rtRatio) / LOG_FLUENT_SPAN;
      multiplier = 1.0 + (RT_FLUENCY_MAX_MULTIPLIER - 1.0) * clampNumber(progress, 0, 1);
    } else if (rtRatio > RT_FLUENCY_EFFORTFUL_RATIO) {
      const progress = Math.log(rtRatio / RT_FLUENCY_EFFORTFUL_RATIO) / LOG_EFFORTFUL_SPAN;
      multiplier = 1.0 - (1.0 - RT_FLUENCY_MIN_MULTIPLIER) * clampNumber(progress, 0, 1);
    }
  } else if (rating === 2 && rtRatio > RT_FLUENCY_EFFORTFUL_RATIO) {
    const progress = Math.log(rtRatio / RT_FLUENCY_EFFORTFUL_RATIO) / LOG_EFFORTFUL_SPAN;
    multiplier = 1.0 - (1.0 - RT_FLUENCY_HARD_MIN_MULTIPLIER) * clampNumber(progress, 0, 1);
  }

  const bounded = clampNumber(multiplier, RT_FLUENCY_MIN_MULTIPLIER, RT_FLUENCY_MAX_MULTIPLIER);
  return {
    multiplier: clampNumber(round6(bounded), RT_FLUENCY_MIN_MULTIPLIER, RT_FLUENCY_MAX_MULTIPLIER),
    rtRatio: clampNumber(round6(rtRatio), RT_FLUENCY_MIN_RATIO, RT_FLUENCY_MAX_RATIO),
    band,
  };
}
