import { clampNumber, DAY_MS } from '../../shared/constants.ts';
import type {
  Card,
  CardRatingPreview,
  CardRatingPreviewItem,
  MemoryAnalyticsPayload,
  ReviewRating,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { localDateKey, startOfLocalDayMs, type CardRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import { buildFsrsCurve, evaluateFsrsReview, getFsrsKernel } from '../scheduler/fsrsAdapter.ts';
import { effectiveRecall } from './cardsService.ts';
import {
  ANALYTICS_RATINGS,
  computeCardPhaseSpaceStats,
  computeIntervalHistogram,
  computeMonotonicFsrsCollectionCurve,
  computeReviewActivityFromAggregates,
  computeWorkloadForecast,
  roundFixed,
} from './memoryAnalyticsMath.ts';
import {
  fetchRwkvHorizonMeans,
  hydrateSrdPointMetadata,
  loadAnalyticsCards,
  queryReviewAggregates,
  resolveTargetRetentionAndEngine,
} from './memoryAnalyticsQueries.ts';
import { buildMemoryTopologyAnalytics } from './memoryAnalyticsTopology.ts';
import { CURVE_HORIZONS } from './streamAndCurve.ts';

const ANALYTICS_CACHE_TTL_MS = 5000;

function sanitizeDayWindow(input: number | undefined, fallback: number, min: number, max: number): number {
  const safe = typeof input === 'number' && Number.isFinite(input) ? input : fallback;
  return Math.round(clampNumber(safe, min, max));
}

export function getCardRatingPreview(
  ctx: StoreContext,
  cardId: string,
  targetRetentionInput?: number,
): CardRatingPreview {
  const row = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', cardId);
  if (!row) throw new NotFoundError(`Card not found: ${cardId}`);

  const { targetRetention, fsrsEngine } = resolveTargetRetentionAndEngine(ctx, targetRetentionInput);
  const now = Date.now();
  const options = {} as Record<ReviewRating, CardRatingPreviewItem>;

  for (const rating of ANALYTICS_RATINGS) {
    const nextCard = evaluateFsrsReview(fsrsEngine, row, rating, now).card;
    const dueMs = nextCard.due.getTime();
    const scheduledDays = Math.max(Number(nextCard.scheduled_days ?? 0), Math.max(0, (dueMs - now) / DAY_MS));
    const curve = buildFsrsCurve(
      fsrsEngine,
      {
        reps: Math.max(1, Number(nextCard.reps ?? 1)),
        stability: Number(nextCard.stability ?? 1),
        difficulty: Number(nextCard.difficulty ?? 5),
        state: Number(nextCard.state ?? 2),
      },
      CURVE_HORIZONS,
      targetRetention,
    );
    options[rating] = {
      rating,
      scheduled_days: roundFixed(scheduledDays, 4),
      next_due_at: dueMs,
      next_stability: roundFixed(Number(nextCard.stability ?? 1), 3),
      next_difficulty: roundFixed(Number(nextCard.difficulty ?? 5), 3),
      next_state: Number(nextCard.state ?? 0),
      curve_points: curve.points.map((point) => ({
        horizon_sec: point.horizon_sec,
        label: point.label,
        prob: point.fsrs_prob,
      })),
    };
  }

  return { card_id: String(row.id), target_retention: targetRetention, evaluated_at: now, options };
}

export async function getMemoryAnalytics(
  ctx: StoreContext,
  opts?: { targetRetention?: number; days?: number; forecastDays?: number },
): Promise<MemoryAnalyticsPayload> {
  const { targetRetention, fsrsEngine } = resolveTargetRetentionAndEngine(ctx, opts?.targetRetention);
  const heatmapDays = sanitizeDayWindow(opts?.days, 112, 14, 365);
  const forecastDays = sanitizeDayWindow(opts?.forecastDays, 30, 7, 90);
  const effectiveMode = ctx.engine.getEffectiveMode();
  const cacheKey = `${ctx.dataRevision()}|${ctx.predictionEpoch}|${effectiveMode}|${targetRetention.toFixed(4)}|${heatmapDays}|${forecastDays}`;

  const cached = ctx.analyticsCache;
  if (cached && cached.key === cacheKey && Date.now() - cached.at < ANALYTICS_CACHE_TTL_MS) {
    return cached.payload;
  }

  return ctx.singleflight(`analytics:${cacheKey}`, async () => {
    const recheck = ctx.analyticsCache;
    if (recheck && recheck.key === cacheKey && Date.now() - recheck.at < ANALYTICS_CACHE_TTL_MS) {
      return recheck.payload;
    }
    const payload = await computeMemoryAnalytics(
      ctx,
      targetRetention,
      fsrsEngine,
      heatmapDays,
      forecastDays,
      effectiveMode,
    );
    ctx.analyticsCache = { key: cacheKey, at: Date.now(), payload };
    return payload;
  });
}

async function computeMemoryAnalytics(
  ctx: StoreContext,
  targetRetention: number,
  fsrsEngine: ReturnType<typeof resolveTargetRetentionAndEngine>['fsrsEngine'],
  heatmapDays: number,
  forecastDays: number,
  effectiveMode: ReturnType<StoreContext['engine']['getEffectiveMode']>,
): Promise<MemoryAnalyticsPayload> {
  const now = Date.now();
  const todayStart = startOfLocalDayMs(now);
  const fsrsKernel = getFsrsKernel(fsrsEngine);
  const isFsrsOnly = effectiveMode === 'fsrs-6';

  const { allCards, scheduledDaysMap } = await loadAnalyticsCards(ctx, isFsrsOnly, fsrsKernel, now);
  const getRecall = (card: Card): number | null =>
    isFsrsOnly ? card.fsrs_retrievability : effectiveRecall(ctx, card);

  const aggregates = queryReviewAggregates(ctx, now, todayStart);
  const phaseSpace = computeCardPhaseSpaceStats({ allCards, scheduledDaysMap, getRecall, now, targetRetention });
  if (isFsrsOnly) hydrateSrdPointMetadata(ctx, phaseSpace.srdPoints);

  const activity = computeReviewActivityFromAggregates({
    ...aggregates,
    todayStart,
    heatmapDays,
    toDateKey: localDateKey,
  });

  const forecast = computeWorkloadForecast({
    allCards,
    scheduledDaysMap,
    getRecall,
    projectIntervalDays: (card) => fsrsKernel.nextInterval(Number(card.stability ?? 1), targetRetention),
    todayStart,
    forecastDays,
    targetRetention,
    toDateKey: localDateKey,
  });

  const { seenActiveCards, intervalHistogram } = computeIntervalHistogram({ allCards, scheduledDaysMap, getRecall });
  const supportsRwkvAggregate = effectiveMode !== 'fsrs-6' && seenActiveCards.length > 0;
  const seenStabilities = new Float64Array(seenActiveCards.length);
  for (let i = 0; i < seenActiveCards.length; i += 1) {
    seenStabilities[i] = Number(seenActiveCards[i]!.stability ?? 1);
  }
  const rwkvHorizonMeans = await fetchRwkvHorizonMeans(ctx, seenActiveCards, now, supportsRwkvAggregate);
  const collectionPoints = computeMonotonicFsrsCollectionCurve({
    seenStabilities,
    forgettingCurve: fsrsKernel.forgettingCurve,
    horizons: CURVE_HORIZONS,
    rwkvHorizonMeans,
  });
  const topology = buildMemoryTopologyAnalytics({ ctx, allCards, scheduledDaysMap, getRecall, now, targetRetention });

  return {
    generated_at: now,
    summary: {
      engine_mode: effectiveMode,
      engine_degraded: ctx.engine.isDegraded(),
      target_retention: targetRetention,
      forgetting_index_target: roundFixed(1 - targetRetention, 4),
      observed_forgetting_index: activity.observedForgettingIndex,
      true_retention: activity.trueRetention,
      total_cards: allCards.length,
      active_cards: phaseSpace.activeCount,
      unseen_cards: phaseSpace.unseenCount,
      learning_cards: phaseSpace.learningCount,
      young_cards: phaseSpace.youngCount,
      mature_cards: phaseSpace.matureCount,
      suspended_cards: phaseSpace.suspendedCount,
      snoozed_cards: phaseSpace.snoozedCount,
      leech_cards: phaseSpace.leechCount,
      urgent_cards: phaseSpace.urgentCount,
      due_now_cards: phaseSpace.urgentCount + phaseSpace.unseenCount,
      avg_retrievability: phaseSpace.avgRetrievability,
      avg_stability_days: phaseSpace.avgStability,
      median_stability_days: phaseSpace.medianStability,
      avg_difficulty: phaseSpace.avgDifficulty,
      daily_burden: phaseSpace.dailyBurden,
      total_reviews: activity.totalReviews,
      reviews_last_30d: activity.reviewsLast30d,
      avg_review_duration_ms:
        activity.totalReviews > 0 ? Math.round(activity.totalStudyMs / activity.totalReviews) : null,
      total_study_ms: activity.totalStudyMs,
      streak_days: activity.currentStreak,
      longest_streak_days: activity.longestStreak,
      active_days_total: activity.activeDaysTotal,
      cards_by_kind: phaseSpace.cardsByKind,
    },
    heatmap: activity.heatmap,
    forecast,
    rating_breakdown: activity.ratingBreakdown,
    interval_histogram: intervalHistogram,
    srd_points: phaseSpace.srdPoints,
    collection_curve: {
      sample_size: seenActiveCards.length,
      supports_rwkv: supportsRwkvAggregate,
      points: collectionPoints,
    },
    sm19_queue: topology.sm19Queue,
    remnote_tree: topology.remnoteTree,
    knowledge_graph: topology.knowledgeGraph,
  };
}
