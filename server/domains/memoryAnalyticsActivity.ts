import { clampNumber, DAY_MS } from '../../shared/constants.ts';
import type {
  MemoryHeatmapDay,
  MemoryRatingBucket,
  ReviewRating,
} from '../../shared/types.ts';

export const ANALYTICS_RATINGS: readonly ReviewRating[] = [1, 2, 3, 4];

export function roundFixed(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

export interface ReviewAnalyticsRecord {
  rating: number;
  duration_ms: number;
  state_before: number;
  reviewed_at: number;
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

export interface SqlRatingAggregateRow {
  rating: number;
  count: number;
  learning_count: number;
  review_count: number;
  duration_sum: number;
}

export interface SqlDailyReviewAggregateRow {
  date_key: string;
  reviews: number;
  again: number;
  passed: number;
  duration_ms: number;
}

export interface SqlDailyExtractAggregateRow {
  date_key: string;
  extracts: number;
}

interface RatingAccumulator {
  count: number;
  learning: number;
  review: number;
  durationSum: number;
}

interface DayBucketAccumulator {
  reviews: number;
  again: number;
  passed: number;
  durationMs: number;
  extracts: number;
}

function createRatingAccMap(): Map<ReviewRating, RatingAccumulator> {
  const map = new Map<ReviewRating, RatingAccumulator>();
  for (const rating of ANALYTICS_RATINGS) {
    map.set(rating, { count: 0, learning: 0, review: 0, durationSum: 0 });
  }
  return map;
}

function ensureDayBucket(
  dayBuckets: Map<string, DayBucketAccumulator>,
  dateKey: string,
): DayBucketAccumulator {
  let entry = dayBuckets.get(dateKey);
  if (!entry) {
    entry = { reviews: 0, again: 0, passed: 0, durationMs: 0, extracts: 0 };
    dayBuckets.set(dateKey, entry);
  }
  return entry;
}

function finalizeReviewActivityStats(input: {
  totalReviews: number;
  reviewsLast30d: number;
  totalStudyMs: number;
  reviewStageTotal: number;
  reviewStagePassed: number;
  allStagePassed: number;
  ratingAcc: ReadonlyMap<ReviewRating, RatingAccumulator>;
  dayBuckets: ReadonlyMap<string, DayBucketAccumulator>;
  todayStart: number;
  heatmapDays: number;
  toDateKey: (ms: number) => string;
}): ReviewActivityStats {
  const {
    totalReviews,
    reviewsLast30d,
    totalStudyMs,
    reviewStageTotal,
    reviewStagePassed,
    allStagePassed,
    ratingAcc,
    dayBuckets,
    todayStart,
    heatmapDays,
    toDateKey,
  } = input;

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
    activeDaysTotal: activeDaySet.size,
    heatmap,
  };
}

/**
 * Exact equivalent of `computeReviewActivityAndHeatmap` built directly from SQLite
 * covering-index aggregates (~370 rows instead of materializing 500k+ review rows in JS).
 */
export function computeReviewActivityFromAggregates(input: {
  totalReviews: number;
  reviewsLast30d: number;
  totalStudyMs: number;
  reviewStageTotal: number;
  reviewStagePassed: number;
  allStagePassed: number;
  ratingRows: readonly SqlRatingAggregateRow[];
  dailyReviewRows: readonly SqlDailyReviewAggregateRow[];
  dailyExtractRows: readonly SqlDailyExtractAggregateRow[];
  todayStart: number;
  heatmapDays: number;
  toDateKey: (ms: number) => string;
}): ReviewActivityStats {
  const ratingAcc = createRatingAccMap();
  for (const row of input.ratingRows) {
    const rating = clampNumber(Math.round(Number(row.rating)), 1, 4) as ReviewRating;
    const bucket = ratingAcc.get(rating)!;
    bucket.count += Number(row.count ?? 0);
    bucket.learning += Number(row.learning_count ?? 0);
    bucket.review += Number(row.review_count ?? 0);
    bucket.durationSum += Math.max(0, Number(row.duration_sum ?? 0));
  }

  const dayBuckets = new Map<string, DayBucketAccumulator>();
  for (const row of input.dailyReviewRows) {
    const entry = ensureDayBucket(dayBuckets, String(row.date_key));
    entry.reviews += Number(row.reviews ?? 0);
    entry.again += Number(row.again ?? 0);
    entry.passed += Number(row.passed ?? 0);
    entry.durationMs += Math.max(0, Number(row.duration_ms ?? 0));
  }
  for (const row of input.dailyExtractRows) {
    const entry = ensureDayBucket(dayBuckets, String(row.date_key));
    entry.extracts += Number(row.extracts ?? 0);
  }

  return finalizeReviewActivityStats({
    totalReviews: input.totalReviews,
    reviewsLast30d: input.reviewsLast30d,
    totalStudyMs: input.totalStudyMs,
    reviewStageTotal: input.reviewStageTotal,
    reviewStagePassed: input.reviewStagePassed,
    allStagePassed: input.allStagePassed,
    ratingAcc,
    dayBuckets,
    todayStart: input.todayStart,
    heatmapDays: input.heatmapDays,
    toDateKey: input.toDateKey,
  });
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
  const ratingAcc = createRatingAccMap();
  const dayBuckets = new Map<string, DayBucketAccumulator>();

  let totalStudyMs = 0;
  let reviewsLast30d = 0;
  let reviewStageTotal = 0;
  let reviewStagePassed = 0;
  let allStagePassed = 0;
  const cutoff30d = now - 30 * DAY_MS;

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

    const dayEntry = ensureDayBucket(dayBuckets, toDateKey(reviewedAt));
    dayEntry.reviews += 1;
    dayEntry.durationMs += durationMs;
    if (rating === 1) dayEntry.again += 1;
    else dayEntry.passed += 1;
  }

  for (const createdAt of extractCreatedAtList) {
    const dayEntry = ensureDayBucket(dayBuckets, toDateKey(Number(createdAt ?? 0)));
    dayEntry.extracts += 1;
  }

  return finalizeReviewActivityStats({
    totalReviews: reviewRows.length,
    reviewsLast30d,
    totalStudyMs,
    reviewStageTotal,
    reviewStagePassed,
    allStagePassed,
    ratingAcc,
    dayBuckets,
    todayStart,
    heatmapDays,
    toDateKey,
  });
}
