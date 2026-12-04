/**
 * Pure cognitive helper primitives, Progressive Retrieval-Induced Hint Scaffolding,
 * and Calm Cognitive Flow / Session Fatigue Detection.
 *
 * Extracted from `shared/cognitiveScheduler.ts` (re-exported there for backwards compatibility).
 */

import { clampNumber, escapeRegExp } from './constants.ts';

export const RT_FLUENCY_MIN_MS = 300;
export const RT_FLUENCY_MAX_MS = 120_000;
export const RT_FLUENCY_MIN_RATIO = 0.35;
export const RT_FLUENCY_MAX_RATIO = 3.0;
export const RT_FLUENCY_FLUENT_RATIO = 0.78;
export const RT_FLUENCY_EFFORTFUL_RATIO = 1.55;
export const RT_FLUENCY_MIN_MULTIPLIER = 0.88;
export const RT_FLUENCY_MAX_MULTIPLIER = 1.12;
export const RT_FLUENCY_HARD_MIN_MULTIPLIER = 0.92;

const CLOZE_UNWRAP_RE = /\{\{(?:c\d+::)?([^:}]+?)(?:::[^}]*)?\}\}/g;
const HAS_CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const LETTER_CHAR_RE = /\p{L}/u;

export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function isValidRtMs(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= RT_FLUENCY_MIN_MS &&
    value <= RT_FLUENCY_MAX_MS
  );
}

export function unwrapClozeText(raw: string): string {
  if (!raw) return '';
  return raw.replace(CLOZE_UNWRAP_RE, '$1').replace(/\s+/g, ' ').trim();
}

/**
 * Compute a personal median reaction time (ms) from recent valid review durations.
 * Returns `null` until at least `minSamples` valid durations are available to prevent
 * cold-start miscalibration from noisy initial cards.
 */
export function computeMedianRtMs(
  durationsMs: ReadonlyArray<number | null | undefined>,
  minSamples = 5,
): number | null {
  const valid: number[] = [];
  for (const raw of durationsMs) {
    if (isValidRtMs(raw)) valid.push(raw);
  }
  const threshold = Math.max(1, Math.trunc(minSamples));
  if (valid.length < threshold) return null;
  valid.sort((a, b) => a - b);
  const mid = valid.length >> 1;
  if ((valid.length & 1) === 1) {
    return valid[mid]!;
  }
  return Math.round((valid[mid - 1]! + valid[mid]!) / 2);
}

// ---------------------------------------------------------------------------
// Progressive Retrieval-Induced Hint Scaffolding
// ---------------------------------------------------------------------------

export interface ProgressiveHint {
  level: 1 | 2;
  text: string;
  label: string;
}

function buildLatinWordSkeleton(word: string, level: 1 | 2): string {
  const chars = Array.from(word);
  const letterIndices: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (LETTER_CHAR_RE.test(chars[i]!)) letterIndices.push(i);
  }
  const len = letterIndices.length;
  if (len === 0) return word;

  const revealPositions = new Set<number>();
  if (level === 1) {
    if (len >= 2) {
      revealPositions.add(letterIndices[0]!);
    }
    if (len >= 7) {
      revealPositions.add(letterIndices[len - 1]!);
    }
  } else {
    // Level 2: strict superset of Level 1 revealing ~45-55% while preserving active retrieval
    if (len === 2) {
      revealPositions.add(letterIndices[0]!);
    } else if (len === 3) {
      revealPositions.add(letterIndices[0]!);
      revealPositions.add(letterIndices[1]!);
    } else if (len <= 6) {
      const prefixCount = Math.ceil(len * 0.5);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(letterIndices[i]!);
    } else {
      const prefixCount = Math.max(2, Math.floor(len / 2) - 1);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(letterIndices[i]!);
      revealPositions.add(letterIndices[len - 1]!);
    }
  }

  return chars
    .map((ch, idx) => (!LETTER_CHAR_RE.test(ch) || revealPositions.has(idx) ? ch : '_'))
    .join(' ');
}

function buildCjkSkeleton(text: string, level: 1 | 2): { skeleton: string; charCount: number } {
  const chars = Array.from(text.replace(/\s+/g, ''));
  const len = chars.length;
  if (len === 0) return { skeleton: '_', charCount: 0 };

  const revealPositions = new Set<number>();
  if (level === 1) {
    if (len >= 2) revealPositions.add(0);
    if (len >= 4) revealPositions.add(len - 1);
  } else {
    if (len === 2) {
      revealPositions.add(0);
    } else if (len === 3) {
      revealPositions.add(0);
      revealPositions.add(2);
    } else if (len === 4) {
      revealPositions.add(0);
      revealPositions.add(1);
      revealPositions.add(3);
    } else {
      const prefixCount = Math.max(2, Math.floor(len / 2) - 1);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(i);
      revealPositions.add(len - 1);
    }
  }

  const skeleton = chars.map((ch, idx) => (revealPositions.has(idx) ? ch : '_')).join(' ');
  return { skeleton, charCount: len };
}

function buildMaskedContextCue(answer: string, contextSentence: string, maxLen = 88): string | null {
  const cleanedContext = unwrapClozeText(contextSentence);
  if (!cleanedContext) return null;

  const isCjk = HAS_CJK_RE.test(answer);
  const pattern = escapeRegExp(answer)
    .replace(/['’]/g, "['’]")
    .replace(/\s+/g, '\\s+');

  let masked = cleanedContext;
  if (!isCjk) {
    const boundaryRe = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
    masked = masked.replace(boundaryRe, '____');
  }
  const looseRe = new RegExp(pattern, 'giu');
  masked = masked.replace(looseRe, '____');

  if (masked === cleanedContext) {
    const parts = answer.split(/\s+/).filter((p) => p.length >= 4);
    for (const part of parts) {
      const partRe = new RegExp(escapeRegExp(part), 'giu');
      masked = masked.replace(partRe, '____');
    }
  }

  const stripped = masked.replace(/[_…\s·\-—.,;:!?。！？，、：「」"']+/g, '');
  if (!stripped) return null;

  if (masked.length <= maxLen) return masked;

  const blankIdx = masked.indexOf('____');
  if (blankIdx === -1) {
    return `${masked.slice(0, maxLen - 1).trimEnd()}…`;
  }
  const half = Math.floor((maxLen - 4) / 2);
  const start = Math.max(0, blankIdx - half);
  const end = Math.min(masked.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < masked.length ? '…' : '';
  return `${prefix}${masked.slice(start, end).trim()}${suffix}`;
}

/**
 * Progressive retrieval-induced hint scaffolding:
 * - Level 1: Smart structural skeleton (English word boundaries + length cue; CJK anchor chars + char count).
 * - Level 2: Half-character progressive reveal (strict superset of Level 1) + truncated masked contextual cue.
 */
export function buildProgressiveHint(
  answer: string,
  contextSentence?: string | null,
  level: 1 | 2 = 1,
): ProgressiveHint {
  const effectiveLevel: 1 | 2 = level === 2 ? 2 : 1;
  const cleaned = unwrapClozeText(answer);
  if (!cleaned) {
    return {
      level: effectiveLevel,
      text: '（暂无可提示内容）',
      label: effectiveLevel === 1 ? '轮廓提示' : '进阶提示',
    };
  }

  const isCjk = HAS_CJK_RE.test(cleaned);

  if (effectiveLevel === 1) {
    if (isCjk) {
      const { skeleton, charCount } = buildCjkSkeleton(cleaned, 1);
      return {
        level: 1,
        text: `${skeleton}（${charCount} 字）`,
        label: '轮廓提示',
      };
    }
    const words = cleaned.split(/\s+/).filter(Boolean);
    const skeleton = words.map((w) => buildLatinWordSkeleton(w, 1)).join('  ');
    const unitLabel = words.length > 1 ? `${words.length} 词` : `${Array.from(cleaned).length} 字母`;
    return {
      level: 1,
      text: `${skeleton} (${unitLabel})`,
      label: '轮廓提示',
    };
  }

  const halfReveal = isCjk
    ? buildCjkSkeleton(cleaned, 2).skeleton
    : cleaned
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => buildLatinWordSkeleton(w, 2))
        .join('  ');

  const cue = contextSentence ? buildMaskedContextCue(cleaned, contextSentence) : null;
  if (cue) {
    return {
      level: 2,
      text: `${halfReveal} · 语境：「${cue}」`,
      label: '进阶语境提示',
    };
  }

  return {
    level: 2,
    text: halfReveal,
    label: '半显提示',
  };
}

// ---------------------------------------------------------------------------
// Calm Cognitive Flow & Session Fatigue Detection
// ---------------------------------------------------------------------------

export interface SessionFlowSignal {
  fatigued: boolean;
  rollingAccuracy: number;
  rtRatio: number;
  reviewedCount: number;
  suggestion: string | null;
}

const FLOW_WINDOW_SIZE = 12;
const FLOW_MIN_REVIEWS_FOR_FATIGUE = 8;

/**
 * Detect cognitive fatigue calmly from rolling accuracy and response-time drift.
 * Conservative thresholds ensure zero false alarms during warm-up or normal variance.
 */
export function evaluateSessionFlow(
  recentReviews: ReadonlyArray<{ rating: number; durationMs?: number | null }>,
  baselineRtMs?: number | null,
): SessionFlowSignal {
  const reviewedCount = recentReviews.length;
  if (reviewedCount === 0) {
    return {
      fatigued: false,
      rollingAccuracy: 1,
      rtRatio: 1,
      reviewedCount: 0,
      suggestion: null,
    };
  }

  const windowSlice = recentReviews.slice(-FLOW_WINDOW_SIZE);
  let passed = 0;
  for (const item of windowSlice) {
    if (item.rating >= 3) passed += 1;
  }
  const rollingAccuracy = round6(passed / windowSlice.length);

  let effectiveBaseline: number | null = isValidRtMs(baselineRtMs) ? baselineRtMs : null;
  if (effectiveBaseline === null && reviewedCount >= FLOW_MIN_REVIEWS_FOR_FATIGUE) {
    const firstHalf = recentReviews
      .slice(0, Math.floor(reviewedCount / 2))
      .map((r) => r.durationMs);
    effectiveBaseline = computeMedianRtMs(firstHalf, 3);
  }

  const recentDurations = windowSlice.slice(-8).map((r) => r.durationMs);
  const recentRt = computeMedianRtMs(recentDurations, 3);

  const rtRatio =
    effectiveBaseline !== null && recentRt !== null
      ? round6(clampNumber(recentRt / effectiveBaseline, RT_FLUENCY_MIN_RATIO, RT_FLUENCY_MAX_RATIO))
      : 1;

  if (reviewedCount < FLOW_MIN_REVIEWS_FOR_FATIGUE) {
    return {
      fatigued: false,
      rollingAccuracy,
      rtRatio,
      reviewedCount,
      suggestion: null,
    };
  }

  const tail3 = windowSlice.slice(-3);
  const acuteLapseStreak = tail3.length === 3 && tail3.every((r) => r.rating === 1);
  const dualDegradation = rollingAccuracy < 0.72 && rtRatio >= 1.35;
  const severeAccuracyDrop = rollingAccuracy < 0.58;
  const sustainedSlowdown = reviewedCount >= 15 && rtRatio >= 1.65 && rollingAccuracy < 0.85;

  const fatigued = acuteLapseStreak || dualDegradation || severeAccuracyDrop || sustainedSlowdown;

  let suggestion: string | null = null;
  if (fatigued) {
    if (rtRatio >= 1.45 && rollingAccuracy < 0.75) {
      suggestion = '反应耗时上升且准确率回落，建议小憩 2 分钟或先切回轻松阅读';
    } else if (severeAccuracyDrop || acuteLapseStreak) {
      suggestion = '近期连续失误偏多，可暂歇片刻或按 H 使用渐进提示减轻检索负荷';
    } else {
      suggestion = '专注节奏放缓，可小憩 2 分钟或按需调整本轮节奏';
    }
  }

  return {
    fatigued,
    rollingAccuracy,
    rtRatio,
    reviewedCount,
    suggestion,
  };
}
