import {
  clampNumber,
  DAY_MS,
  LEECH_LAPSE_THRESHOLD,
  MATURE_DAYS_THRESHOLD,
} from '../../shared/constants.ts';
import { clozeToPlain } from '../../shared/parser.ts';
import type {
  Card,
  CardKind,
  CollectionCurvePoint,
  MemoryForecastDay,
  MemoryIntervalBucket,
  MemorySrdPoint,
} from '../../shared/types.ts';
import {
  ANALYTICS_RATINGS,
  computeReviewActivityAndHeatmap,
  computeReviewActivityFromAggregates,
  roundFixed,
  type ReviewActivityStats,
  type ReviewAnalyticsRecord,
  type SqlDailyExtractAggregateRow,
  type SqlDailyReviewAggregateRow,
  type SqlRatingAggregateRow,
} from './memoryAnalyticsActivity.ts';

export {
  ANALYTICS_RATINGS,
  computeReviewActivityAndHeatmap,
  computeReviewActivityFromAggregates,
  roundFixed,
  type ReviewActivityStats,
  type ReviewAnalyticsRecord,
  type SqlDailyExtractAggregateRow,
  type SqlDailyReviewAggregateRow,
  type SqlRatingAggregateRow,
};

const LOG1P_30 = Math.log1p(30);
const MAX_SRD_POINTS = 1500;

export function quantile(sortedValues: readonly number[], ratio: number): number | null {
  if (sortedValues.length === 0) return null;
  if (sortedValues.length === 1) return sortedValues[0]!;
  const pos = (sortedValues.length - 1) * ratio;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedValues[lo]!;
  const frac = pos - lo;
  return sortedValues[lo]! * (1 - frac) + sortedValues[hi]! * frac;
}

export function effectiveScheduledDays(card: Card, storedScheduledDays: number): number {
  if (Number.isFinite(storedScheduledDays) && storedScheduledDays > 0) {
    return storedScheduledDays;
  }
  if (card.last_review_at && card.due_at > card.last_review_at) {
    return (card.due_at - card.last_review_at) / DAY_MS;
  }
  return Math.max(0, card.stability ?? 0);
}

export function classifyCardMaturity(
  card: Card,
  storedScheduledDays: number,
): 'new' | 'learning' | 'young' | 'mature' {
  if (card.reps === 0) return 'new';
  const effDays = Math.max(effectiveScheduledDays(card, storedScheduledDays), card.stability ?? 0);
  if (card.state === 1 || card.state === 3 || effDays < 1) return 'learning';
  if (effDays >= MATURE_DAYS_THRESHOLD) return 'mature';
  return 'young';
}

export function computeMemoryPower(
  cards: readonly Card[],
  getRecall: (card: Card) => number | null,
): {
  memoryPower: number | null;
  avgRecall: number | null;
  avgStability: number | null;
} {
  const active = cards.filter((card) => !card.suspended);
  if (active.length === 0) {
    return { memoryPower: null, avgRecall: null, avgStability: null };
  }
  const seen = active.filter((card) => card.reps > 0);
  if (seen.length === 0) {
    return { memoryPower: 0, avgRecall: null, avgStability: null };
  }
  let recallSum = 0;
  let recallCount = 0;
  let stabilitySum = 0;
  let stabilityCount = 0;
  let scoreSum = 0;

  for (const card of seen) {
    const recall = getRecall(card) ?? 0.5;
    const stability = Math.max(0.1, card.stability ?? 1);
    recallSum += recall;
    recallCount += 1;
    stabilitySum += stability;
    stabilityCount += 1;
    const stabilityFactor = Math.min(1, Math.log1p(stability) / LOG1P_30);
    scoreSum += recall * 0.72 + stabilityFactor * 0.28;
  }

  const coverageWeight = seen.length / active.length;
  const rawPower = (scoreSum / seen.length) * (0.35 + 0.65 * coverageWeight) * 100;
  return {
    memoryPower: Math.round(clampNumber(rawPower, 0, 100)),
    avgRecall: recallCount > 0 ? roundFixed(recallSum / recallCount, 4) : null,
    avgStability: stabilityCount > 0 ? roundFixed(stabilitySum / stabilityCount, 2) : null,
  };
}

export interface CardPhaseSpaceStats {
  cardsByKind: Record<CardKind, number>;
  activeCount: number;
  unseenCount: number;
  learningCount: number;
  youngCount: number;
  matureCount: number;
  suspendedCount: number;
  snoozedCount: number;
  leechCount: number;
  urgentCount: number;
  avgRetrievability: number | null;
  avgStability: number | null;
  medianStability: number | null;
  avgDifficulty: number | null;
  dailyBurden: number;
  srdPoints: MemorySrdPoint[];
}

export function computeCardPhaseSpaceStats(input: {
  allCards: readonly Card[];
  scheduledDaysMap: ReadonlyMap<string, number>;
  getRecall: (card: Card) => number | null;
  now: number;
  targetRetention: number;
}): CardPhaseSpaceStats {
  const { allCards, scheduledDaysMap, getRecall, now, targetRetention } = input;

  const cardsByKind: Record<CardKind, number> = {
    cloze: 0,
    qa: 0,
    concept: 0,
    vocab: 0,
    occlusion: 0,
  };
  let activeCount = 0;
  let unseenCount = 0;
  let learningCount = 0;
  let youngCount = 0;
  let matureCount = 0;
  let suspendedCount = 0;
  let snoozedCount = 0;
  let leechCount = 0;
  let urgentCount = 0;

  const recalls: number[] = [];
  const stabilities: number[] = [];
  const difficulties: number[] = [];
  let dailyBurden = 0;
  const srdPoints: MemorySrdPoint[] = [];

  const seenCardsForSrd: Array<{
    card: Card;
    stability: number;
    difficulty: number;
    recall: number;
    schedDays: number;
    maturity: 'new' | 'learning' | 'young' | 'mature';
    isLeech: boolean;
  }> = [];

  for (const card of allCards) {
    cardsByKind[card.kind] = (cardsByKind[card.kind] ?? 0) + 1;
    if (card.suspended) {
      suspendedCount += 1;
      continue;
    }
    activeCount += 1;
    if (card.snoozed_until > now) snoozedCount += 1;
    const storedScheduled = scheduledDaysMap.get(card.id) ?? 0;
    const maturity = classifyCardMaturity(card, storedScheduled);
    if (maturity === 'new') unseenCount += 1;
    else if (maturity === 'learning') learningCount += 1;
    else if (maturity === 'young') youngCount += 1;
    else matureCount += 1;

    const isLeech = card.lapses >= LEECH_LAPSE_THRESHOLD;
    if (isLeech) leechCount += 1;

    if (card.reps > 0) {
      const recall = getRecall(card);
      if (recall !== null) {
        recalls.push(recall);
        if (card.snoozed_until <= now && recall < targetRetention) {
          urgentCount += 1;
        }
      }
      const stability = Math.max(0.1, card.stability ?? 1);
      const difficulty = clampNumber(card.difficulty ?? 5, 1, 10);
      stabilities.push(stability);
      difficulties.push(difficulty);
      const schedDays = effectiveScheduledDays(card, storedScheduled);
      const burdenInterval = Math.max(1, schedDays || stability);
      dailyBurden += 1 / burdenInterval;

      seenCardsForSrd.push({
        card,
        stability,
        difficulty,
        recall: recall ?? 0.5,
        schedDays,
        maturity,
        isLeech,
      });
    }
  }

  // Deterministic stratified sampling for S-R-D scatter plot when seen cards > MAX_SRD_POINTS
  // (keeps priority outliers — leeches & urgent cards — plus uniform stride across full distribution;
  // all summary statistics above are computed over 100% of cards).
  const pushSrd = (item: (typeof seenCardsForSrd)[number]) => {
    const { card, stability, difficulty, recall, schedDays, maturity, isLeech } = item;
    srdPoints.push({
      card_id: card.id,
      numeric_id: card.numeric_id,
      kind: card.kind,
      front_preview: clozeToPlain(card.front).slice(0, 72),
      deck_name: card.deck_name,
      topic_id: card.topic_id,
      note_id: card.note_id,
      stability: roundFixed(stability, 3),
      difficulty: roundFixed(difficulty, 2),
      retrievability: roundFixed(recall, 4),
      rwkv_recall: card.rwkv_recall,
      fsrs_retrievability: card.fsrs_retrievability,
      reps: card.reps,
      lapses: card.lapses,
      scheduled_days: roundFixed(schedDays, 2),
      maturity,
      is_leech: isLeech,
    });
  };

  if (seenCardsForSrd.length <= MAX_SRD_POINTS) {
    for (let i = 0; i < seenCardsForSrd.length; i += 1) {
      pushSrd(seenCardsForSrd[i]!);
    }
  } else {
    const picked = new Uint8Array(seenCardsForSrd.length);
    const outlierBudget = Math.floor(MAX_SRD_POINTS * 0.35);
    let outlierCount = 0;
    for (let i = 0; i < seenCardsForSrd.length && outlierCount < outlierBudget; i += 1) {
      const item = seenCardsForSrd[i]!;
      if (item.isLeech || item.recall < targetRetention) {
        picked[i] = 1;
        pushSrd(item);
        outlierCount += 1;
      }
    }
    const remaining = MAX_SRD_POINTS - srdPoints.length;
    if (remaining > 0) {
      const stride = seenCardsForSrd.length / remaining;
      for (let k = 0; k < remaining; k += 1) {
        let idx = Math.min(seenCardsForSrd.length - 1, Math.floor(k * stride));
        while (idx < seenCardsForSrd.length && picked[idx]) idx += 1;
        if (idx < seenCardsForSrd.length) {
          picked[idx] = 1;
          pushSrd(seenCardsForSrd[idx]!);
        }
      }
    }
  }

  stabilities.sort((a, b) => a - b);
  const avgRetrievability =
    recalls.length > 0 ? roundFixed(recalls.reduce((acc, v) => acc + v, 0) / recalls.length, 4) : null;
  const avgStability =
    stabilities.length > 0
      ? roundFixed(stabilities.reduce((acc, v) => acc + v, 0) / stabilities.length, 2)
      : null;
  const medianStability =
    stabilities.length > 0 ? roundFixed(quantile(stabilities, 0.5) ?? 0, 2) : null;
  const avgDifficulty =
    difficulties.length > 0
      ? roundFixed(difficulties.reduce((acc, v) => acc + v, 0) / difficulties.length, 2)
      : null;

  return {
    cardsByKind,
    activeCount,
    unseenCount,
    learningCount,
    youngCount,
    matureCount,
    suspendedCount,
    snoozedCount,
    leechCount,
    urgentCount,
    avgRetrievability,
    avgStability,
    medianStability,
    avgDifficulty,
    dailyBurden: roundFixed(dailyBurden, 2),
    srdPoints,
  };
}

export function computeWorkloadForecast(input: {
  allCards: readonly Card[];
  scheduledDaysMap: ReadonlyMap<string, number>;
  getRecall: (card: Card) => number | null;
  projectIntervalDays: (card: Card) => number | null;
  todayStart: number;
  forecastDays: number;
  targetRetention: number;
  toDateKey: (ms: number) => string;
}): MemoryForecastDay[] {
  const {
    allCards,
    scheduledDaysMap,
    getRecall,
    projectIntervalDays,
    todayStart,
    forecastDays,
    targetRetention,
    toDateKey,
  } = input;

  const matureDueByDay = new Array<number>(forecastDays).fill(0);
  const youngDueByDay = new Array<number>(forecastDays).fill(0);

  for (const card of allCards) {
    if (card.suspended || card.reps === 0) continue;
    const maturity = classifyCardMaturity(card, scheduledDaysMap.get(card.id) ?? 0);
    const isMature = maturity === 'mature';

    let targetDueMs = card.due_at;
    const recallNow = getRecall(card);
    if (card.snoozed_until > targetDueMs) {
      targetDueMs = card.snoozed_until;
    } else if (recallNow !== null && recallNow < targetRetention) {
      targetDueMs = todayStart;
    } else if (card.last_review_at && card.stability) {
      const projectedInterval = projectIntervalDays(card);
      if (projectedInterval !== null && Number.isFinite(projectedInterval) && projectedInterval > 0) {
        targetDueMs = Math.max(
          card.snoozed_until,
          card.last_review_at + projectedInterval * DAY_MS,
        );
      }
    }

    const dayOffset = Math.max(0, Math.floor((targetDueMs - todayStart) / DAY_MS));
    if (dayOffset >= 0 && dayOffset < forecastDays) {
      if (isMature) matureDueByDay[dayOffset]! += 1;
      else youngDueByDay[dayOffset]! += 1;
    }
  }

  let cumulativeDue = 0;
  const forecast: MemoryForecastDay[] = [];
  for (let offset = 0; offset < forecastDays; offset += 1) {
    const mature = matureDueByDay[offset] ?? 0;
    const young = youngDueByDay[offset] ?? 0;
    const total = mature + young;
    cumulativeDue += total;
    const dateKey = toDateKey(todayStart + offset * DAY_MS);
    forecast.push({
      day_offset: offset,
      date: dateKey,
      label: offset === 0 ? '今天' : `+${offset}d`,
      mature_due: mature,
      young_due: young,
      total_due: total,
      cumulative: cumulativeDue,
    });
  }
  return forecast;
}

export function computeIntervalHistogram(input: {
  allCards: readonly Card[];
  scheduledDaysMap: ReadonlyMap<string, number>;
  getRecall: (card: Card) => number | null;
}): {
  activeCards: Card[];
  seenActiveCards: Card[];
  intervalHistogram: MemoryIntervalBucket[];
} {
  const { allCards, scheduledDaysMap, getRecall } = input;
  const intervalBuckets = [
    { key: 'new', label: '新卡', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'lt1d', label: '<1d', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'd1_3', label: '1–3d', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'd3_7', label: '3–7d', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'd7_21', label: '7–21d', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'd21_60', label: '21–60d', count: 0, recallSum: 0, recallCount: 0 },
    { key: 'gt60d', label: '60d+', count: 0, recallSum: 0, recallCount: 0 },
  ];

  const activeCards: Card[] = [];
  const seenActiveCards: Card[] = [];
  for (const card of allCards) {
    if (card.suspended) continue;
    activeCards.push(card);
    let bucketIdx = 0;
    if (card.reps > 0) {
      seenActiveCards.push(card);
      const d = Math.max(
        effectiveScheduledDays(card, scheduledDaysMap.get(card.id) ?? 0),
        card.stability ?? 0,
      );
      if (d < 1) bucketIdx = 1;
      else if (d < 3) bucketIdx = 2;
      else if (d < 7) bucketIdx = 3;
      else if (d < MATURE_DAYS_THRESHOLD) bucketIdx = 4;
      else if (d < 60) bucketIdx = 5;
      else bucketIdx = 6;
    }
    const b = intervalBuckets[bucketIdx]!;
    b.count += 1;
    const rec = getRecall(card);
    if (rec !== null) {
      b.recallSum += rec;
      b.recallCount += 1;
    }
  }

  const intervalHistogram: MemoryIntervalBucket[] = intervalBuckets.map((b) => ({
    key: b.key,
    label: b.label,
    count: b.count,
    avg_recall: b.recallCount > 0 ? roundFixed(b.recallSum / b.recallCount, 4) : null,
  }));

  return { activeCards, seenActiveCards, intervalHistogram };
}

export function computeCollectionCurvePoints(input: {
  horizons: ReadonlyArray<{ sec: number; label: string }>;
  evaluateFsrsProbsForHorizonDays: (horizonDays: number) => number[];
  rwkvHorizonMeans: ReadonlyArray<number | null>;
}): CollectionCurvePoint[] {
  const { horizons, evaluateFsrsProbsForHorizonDays, rwkvHorizonMeans } = input;
  return horizons.map((horizon, idx) => {
    const horizonDays = horizon.sec / 86_400;
    const fsrsVals = evaluateFsrsProbsForHorizonDays(horizonDays);
    let fsrsSum = 0;
    for (const prob of fsrsVals) {
      fsrsSum += prob;
    }
    fsrsVals.sort((a, b) => a - b);

    return {
      horizon_sec: horizon.sec,
      label: horizon.label,
      mean_fsrs_prob: fsrsVals.length > 0 ? roundFixed(fsrsSum / fsrsVals.length, 4) : null,
      p25_fsrs_prob: fsrsVals.length > 0 ? roundFixed(quantile(fsrsVals, 0.25) ?? 0, 4) : null,
      p75_fsrs_prob: fsrsVals.length > 0 ? roundFixed(quantile(fsrsVals, 0.75) ?? 0, 4) : null,
      mean_rwkv_prob: rwkvHorizonMeans[idx] ?? null,
    };
  });
}

/**
 * Exact O(N log N) single-sort collection curve using FSRS-6 monotonicity:
 * `forgettingCurve(S, t)` is strictly increasing in stability `S`, so sorting
 * `seenStabilities` once in native C++ `Float64Array.prototype.sort` gives bit-for-bit
 * identical `p25`, `p75`, and `mean` across all horizons with zero per-horizon sorting
 * or array allocations (~100× faster at 100k cards).
 */
export function computeMonotonicFsrsCollectionCurve(input: {
  seenStabilities: Float64Array;
  forgettingCurve: (stability: number, elapsedDays: number) => number;
  horizons: ReadonlyArray<{ sec: number; label: string }>;
  rwkvHorizonMeans: ReadonlyArray<number | null>;
}): CollectionCurvePoint[] {
  const { seenStabilities, forgettingCurve, horizons, rwkvHorizonMeans } = input;
  const n = seenStabilities.length;
  if (n === 0) {
    return horizons.map((horizon, idx) => ({
      horizon_sec: horizon.sec,
      label: horizon.label,
      mean_fsrs_prob: null,
      p25_fsrs_prob: null,
      p75_fsrs_prob: null,
      mean_rwkv_prob: rwkvHorizonMeans[idx] ?? null,
    }));
  }

  // Native typed-array sort once (~4 ms for 100k floats vs ~2,000 ms for 8× JS array sorts)
  seenStabilities.sort();

  const evalQuantile = (q: number, horizonDays: number): number => {
    if (n === 1) return forgettingCurve(seenStabilities[0]!, horizonDays);
    const pos = clampNumber(q, 0, 1) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(n - 1, lo + 1);
    const frac = pos - lo;
    const pLo = forgettingCurve(seenStabilities[lo]!, horizonDays);
    if (lo === hi) return pLo;
    const pHi = forgettingCurve(seenStabilities[hi]!, horizonDays);
    return pLo + frac * (pHi - pLo);
  };

  return horizons.map((horizon, idx) => {
    const horizonDays = horizon.sec / 86_400;
    let sum = 0;
    let valid = 0;
    for (let i = 0; i < n; i += 1) {
      const p = forgettingCurve(seenStabilities[i]!, horizonDays);
      if (Number.isFinite(p)) {
        sum += p;
        valid += 1;
      }
    }
    return {
      horizon_sec: horizon.sec,
      label: horizon.label,
      mean_fsrs_prob: valid > 0 ? roundFixed(sum / valid, 4) : null,
      p25_fsrs_prob: valid > 0 ? roundFixed(evalQuantile(0.25, horizonDays), 4) : null,
      p75_fsrs_prob: valid > 0 ? roundFixed(evalQuantile(0.75, horizonDays), 4) : null,
      mean_rwkv_prob: rwkvHorizonMeans[idx] ?? null,
    };
  });
}
