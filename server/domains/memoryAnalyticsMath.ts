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
  MemoryHeatmapDay,
  MemoryIntervalBucket,
  MemoryRatingBucket,
  MemorySrdPoint,
  ReviewRating,
} from '../../shared/types.ts';

export const ANALYTICS_RATINGS: readonly ReviewRating[] = [1, 2, 3, 4];

const LOG1P_30 = Math.log1p(30);

export interface ReviewAnalyticsRecord {
  rating: number;
  duration_ms: number;
  state_before: number;
  reviewed_at: number;
}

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

export function roundFixed(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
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
        retrievability: roundFixed(recall ?? 0.5, 4),
        rwkv_recall: card.rwkv_recall,
        fsrs_retrievability: card.fsrs_retrievability,
        reps: card.reps,
        lapses: card.lapses,
        scheduled_days: roundFixed(schedDays, 2),
        maturity,
        is_leech: isLeech,
      });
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

export interface ReviewActivityStats {
  totalReviews: number;
  reviewsLast30d: number;
  totalStudyMs: number;
  trueRetention: number | null;
  observedForgettingIndex: number | null;
  ratingBreakdown: MemoryRatingBucket[];
  currentStreak: number;
  longestStreak: number;
  activeDaysTotal: number;
  heatmap: MemoryHeatmapDay[];
}

export function computeReviewActivityAndHeatmap(input: {
  reviewRows: readonly ReviewAnalyticsRecord[];
  extractCreatedAtList: readonly number[];
  now: number;
  todayStart: number;
  heatmapDays: number;
  toDateKey: (ms: number) => string;
}): ReviewActivityStats {
  const { reviewRows, extractCreatedAtList, now, todayStart, heatmapDays, toDateKey } = input;

  const ratingAcc = new Map<
    ReviewRating,
    { count: number; learning: number; review: number; durationSum: number }
  >();
  for (const rating of ANALYTICS_RATINGS) {
    ratingAcc.set(rating, { count: 0, learning: 0, review: 0, durationSum: 0 });
  }

  let totalStudyMs = 0;
  let reviewsLast30d = 0;
  let reviewStageTotal = 0;
  let reviewStagePassed = 0;
  let allStagePassed = 0;
  const cutoff30d = now - 30 * DAY_MS;

  const dayBuckets = new Map<
    string,
    { reviews: number; again: number; passed: number; durationMs: number; extracts: number }
  >();
  const ensureDay = (dateKey: string) => {
    let entry = dayBuckets.get(dateKey);
    if (!entry) {
      entry = { reviews: 0, again: 0, passed: 0, durationMs: 0, extracts: 0 };
      dayBuckets.set(dateKey, entry);
    }
    return entry;
  };

  for (const row of reviewRows) {
    const rating = clampNumber(Math.round(Number(row.rating)), 1, 4) as ReviewRating;
    const durationMs = Math.max(0, Number(row.duration_ms ?? 0));
    const stateBefore = Number(row.state_before ?? 0);
    const reviewedAt = Number(row.reviewed_at ?? 0);

    totalStudyMs += durationMs;
    if (reviewedAt >= cutoff30d) reviewsLast30d += 1;
    if (rating >= 2) allStagePassed += 1;
    if (stateBefore >= 2) {
      reviewStageTotal += 1;
      if (rating >= 2) reviewStagePassed += 1;
    }

    const bucket = ratingAcc.get(rating)!;
    bucket.count += 1;
    bucket.durationSum += durationMs;
    if (stateBefore >= 2) bucket.review += 1;
    else bucket.learning += 1;

    const dayEntry = ensureDay(toDateKey(reviewedAt));
    dayEntry.reviews += 1;
    dayEntry.durationMs += durationMs;
    if (rating === 1) dayEntry.again += 1;
    else dayEntry.passed += 1;
  }

  for (const createdAt of extractCreatedAtList) {
    const dayEntry = ensureDay(toDateKey(Number(createdAt ?? 0)));
    dayEntry.extracts += 1;
  }

  const totalReviews = reviewRows.length;
  const trueRetention =
    reviewStageTotal > 0
      ? roundFixed(reviewStagePassed / reviewStageTotal, 4)
      : totalReviews > 0
        ? roundFixed(allStagePassed / totalReviews, 4)
        : null;
  const observedForgettingIndex =
    trueRetention !== null ? roundFixed(1 - trueRetention, 4) : null;

  const ratingBreakdown: MemoryRatingBucket[] = ANALYTICS_RATINGS.map((rating) => {
    const item = ratingAcc.get(rating)!;
    return {
      rating,
      count: item.count,
      ratio: totalReviews > 0 ? roundFixed(item.count / totalReviews, 4) : 0,
      learning_count: item.learning,
      review_count: item.review,
      avg_duration_ms: item.count > 0 ? Math.round(item.durationSum / item.count) : 0,
    };
  });

  const activeDayKeys = Array.from(dayBuckets.entries())
    .filter(([, val]) => val.reviews > 0 || val.extracts > 0)
    .map(([key]) => key)
    .sort();
  const activeDaySet = new Set(activeDayKeys);

  let currentStreak = 0;
  let cursorMs = todayStart;
  if (!activeDaySet.has(toDateKey(cursorMs))) {
    cursorMs -= DAY_MS;
  }
  while (activeDaySet.has(toDateKey(cursorMs))) {
    currentStreak += 1;
    cursorMs -= DAY_MS;
  }

  let longestStreak = 0;
  let runningStreak = 0;
  let prevDayEpoch: number | null = null;
  for (const key of activeDayKeys) {
    const parts = key.split('-').map(Number);
    const dayEpoch = new Date(parts[0]!, (parts[1] ?? 1) - 1, parts[2] ?? 1).getTime();
    if (prevDayEpoch !== null && Math.round((dayEpoch - prevDayEpoch) / DAY_MS) === 1) {
      runningStreak += 1;
    } else {
      runningStreak = 1;
    }
    if (runningStreak > longestStreak) longestStreak = runningStreak;
    prevDayEpoch = dayEpoch;
  }

  const rawHeatmap: Array<{
    date: string;
    reviews: number;
    again: number;
    passed: number;
    duration_ms: number;
    extracts: number;
    activity: number;
  }> = [];
  let maxActivity = 0;
  for (let offset = heatmapDays - 1; offset >= 0; offset -= 1) {
    const dayMs = todayStart - offset * DAY_MS;
    const dateKey = toDateKey(dayMs);
    const entry = dayBuckets.get(dateKey);
    const reviews = entry?.reviews ?? 0;
    const extracts = entry?.extracts ?? 0;
    const activity = reviews + extracts;
    if (activity > maxActivity) maxActivity = activity;
    rawHeatmap.push({
      date: dateKey,
      reviews,
      again: entry?.again ?? 0,
      passed: entry?.passed ?? 0,
      duration_ms: entry?.durationMs ?? 0,
      extracts,
      activity,
    });
  }

  const heatmap: MemoryHeatmapDay[] = rawHeatmap.map((item) => {
    let intensity: 0 | 1 | 2 | 3 | 4 = 0;
    if (item.activity > 0) {
      const norm = maxActivity > 0 ? item.activity / maxActivity : 1;
      if (norm <= 0.25) intensity = 1;
      else if (norm <= 0.5) intensity = 2;
      else if (norm <= 0.75) intensity = 3;
      else intensity = 4;
    }
    return {
      date: item.date,
      reviews: item.reviews,
      again: item.again,
      passed: item.passed,
      duration_ms: item.duration_ms,
      extracts: item.extracts,
      intensity,
    };
  });

  return {
    totalReviews,
    reviewsLast30d,
    totalStudyMs,
    trueRetention,
    observedForgettingIndex,
    ratingBreakdown,
    currentStreak,
    longestStreak,
    activeDaysTotal: activeDayKeys.length,
    heatmap,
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
