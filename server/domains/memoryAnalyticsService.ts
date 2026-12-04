import {
  clampNumber,
  clampRetention,
  DAY_MS,
} from '../../shared/constants.ts';
import type {
  Card,
  CardRatingPreview,
  CardRatingPreviewItem,
  MemoryAnalyticsPayload,
  ReviewRating,
} from '../../shared/types.ts';
import { clozeToPlain } from '../../shared/parser.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import { localDateKey, startOfLocalDayMs, type CardRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import {
  buildFsrsCurve,
  createFsrsEngine,
  evaluateFsrsReview,
  getFsrsKernel,
} from '../scheduler/fsrsAdapter.ts';
import {
  effectiveRecall,
  listCardsWithLiveRecall,
  selectCompactCards,
  selectJoinedCards,
} from './cardsService.ts';
import {
  ANALYTICS_RATINGS,
  computeCardPhaseSpaceStats,
  computeIntervalHistogram,
  computeMonotonicFsrsCollectionCurve,
  computeReviewActivityFromAggregates,
  computeWorkloadForecast,
  roundFixed,
  type SqlDailyExtractAggregateRow,
  type SqlDailyReviewAggregateRow,
  type SqlRatingAggregateRow,
} from './memoryAnalyticsMath.ts';
import { buildMemoryTopologyAnalytics } from './memoryAnalyticsTopology.ts';
import { CURVE_HORIZONS } from './streamAndCurve.ts';

const MAX_COLLECTION_RWKV_SAMPLE = 200;
const ANALYTICS_CACHE_TTL_MS = 5000;

export function getCardRatingPreview(
  ctx: StoreContext,
  cardId: string,
  targetRetentionInput?: number,
): CardRatingPreview {
  const row = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', cardId);
  if (!row) throw new NotFoundError(`Card not found: ${cardId}`);

  const targetRetention =
    targetRetentionInput !== undefined
      ? clampRetention(targetRetentionInput, ctx.targetRetention)
      : ctx.targetRetention;
  const now = Date.now();
  const fsrsEngine =
    Math.abs(targetRetention - ctx.targetRetention) < 1e-6
      ? ctx.engine.fsrsEngine
      : createFsrsEngine(targetRetention);

  const options = {} as Record<ReviewRating, CardRatingPreviewItem>;
  for (const rating of ANALYTICS_RATINGS) {
    const outcome = evaluateFsrsReview(fsrsEngine, row, rating, now);
    const nextCard = outcome.card;
    const dueMs = nextCard.due.getTime();
    const deltaDays = Math.max(0, (dueMs - now) / DAY_MS);
    const scheduledDays = Math.max(Number(nextCard.scheduled_days ?? 0), deltaDays);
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

  return {
    card_id: String(row.id),
    target_retention: targetRetention,
    evaluated_at: now,
    options,
  };
}

export async function getMemoryAnalytics(
  ctx: StoreContext,
  opts?: {
    targetRetention?: number;
    days?: number;
    forecastDays?: number;
  },
): Promise<MemoryAnalyticsPayload> {
  const targetRetention =
    opts?.targetRetention !== undefined
      ? clampRetention(opts.targetRetention, ctx.targetRetention)
      : ctx.targetRetention;
  const heatmapDays = Math.round(clampNumber(opts?.days ?? 112, 14, 365));
  const forecastDays = Math.round(clampNumber(opts?.forecastDays ?? 30, 7, 90));
  const revision = ctx.dataRevision();
  const effectiveMode = ctx.engine.getEffectiveMode();
  const cacheKey = `${revision}|${ctx.predictionEpoch}|${effectiveMode}|${targetRetention.toFixed(4)}|${heatmapDays}|${forecastDays}`;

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
  heatmapDays: number,
  forecastDays: number,
  effectiveMode: ReturnType<StoreContext['engine']['getEffectiveMode']>,
): Promise<MemoryAnalyticsPayload> {
  const now = Date.now();
  const todayStart = startOfLocalDayMs(now);

  const fsrsEngine =
    Math.abs(targetRetention - ctx.targetRetention) < 1e-6
      ? ctx.engine.fsrsEngine
      : createFsrsEngine(targetRetention);
  const fsrsKernel = getFsrsKernel(fsrsEngine);

  // In FSRS-6 mode, read ONLY compact numeric card columns via covering index `idx_cards_compact_cover`
  // (skips reading 100k `front`/`back` blobs and 3-way JOINs; hydrates `front`/`deck_name` ONLY for <=1500 SRD points).
  const isFsrsOnly = effectiveMode === 'fsrs-6';
  const scheduledDaysMap = new Map<string, number>();
  let allCards: Card[];
  if (isFsrsOnly) {
    const compact = selectCompactCards(ctx);
    const invDayMs = 1 / DAY_MS;
    allCards = new Array<Card>(compact.length);
    for (let i = 0; i < compact.length; i += 1) {
      const c = compact[i]!;
      scheduledDaysMap.set(c.id, c.scheduled_days);
      let fsrsR: number | null = null;
      if (c.reps > 0 && c.stability !== null && c.stability > 0 && c.last_review_at !== null) {
        const dt = (now - c.last_review_at) * invDayMs;
        const val = fsrsKernel.forgettingCurve(c.stability, dt > 0 ? dt : 0);
        if (Number.isFinite(val)) fsrsR = Math.round(val * 1e6) / 1e6;
      }
      allCards[i] = {
        id: c.id,
        numeric_id: c.numeric_id,
        numeric_note_id: null,
        numeric_deck_id: null,
        topic_id: c.topic_id,
        extract_id: null,
        note_id: c.note_id,
        vocab_word_id: null,
        kind: c.kind,
        front: '',
        back: '',
        deck_name: '',
        cloze_index: 0,
        sync_key: null,
        context_breadcrumb: null,
        block_uid: null,
        reference: null,
        state: c.state,
        due_at: c.due_at,
        stability: c.stability,
        difficulty: c.difficulty,
        reps: c.reps,
        lapses: c.lapses,
        last_review_at: c.last_review_at,
        rwkv_recall: null,
        fsrs_retrievability: fsrsR,
        rwkv_interval_days: null,
        suspended: c.suspended ? 1 : 0,
        snoozed_until: c.snoozed_until,
        created_at: c.created_at,
      };
    }
  } else {
    const joinedRows = selectJoinedCards(ctx);
    allCards = await listCardsWithLiveRecall(ctx, now);
    for (let i = 0; i < joinedRows.length; i += 1) {
      const row = joinedRows[i]!;
      scheduledDaysMap.set(String(row.id), Number(row.scheduled_days ?? 0));
    }
  }
  const getRecall = (card: Card): number | null =>
    isFsrsOnly ? card.fsrs_retrievability : effectiveRecall(ctx, card);

  // Aggregate 500k+ reviews and 200k+ extracts inside SQLite using v20 covering indexes
  // (single covering-index scan for summary+ratings, plus zero-Temp-B-Tree index range loop for daily buckets!).
  const cutoff30d = now - 30 * DAY_MS;
  const combinedRatingRows = ctx.queryAll<
    SqlRatingAggregateRow & {
      reviews_last_30d: number;
      review_stage_passed: number;
      all_stage_passed: number;
    }
  >(
    `SELECT
       rating,
       COUNT(*) AS count,
       COALESCE(SUM(CASE WHEN state_before < 2 THEN 1 ELSE 0 END), 0) AS learning_count,
       COALESCE(SUM(CASE WHEN state_before >= 2 THEN 1 ELSE 0 END), 0) AS review_count,
       COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_sum,
       COALESCE(SUM(CASE WHEN reviewed_at >= ? THEN 1 ELSE 0 END), 0) AS reviews_last_30d,
       COALESCE(SUM(CASE WHEN state_before >= 2 AND rating >= 2 THEN 1 ELSE 0 END), 0) AS review_stage_passed,
       COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0) AS all_stage_passed
     FROM review_log
     GROUP BY +rating`,
    cutoff30d,
  );

  const ratingRows: SqlRatingAggregateRow[] = [];
  let totalReviews = 0;
  let reviewsLast30d = 0;
  let totalStudyMs = 0;
  let reviewStageTotal = 0;
  let reviewStagePassed = 0;
  let allStagePassed = 0;
  for (const r of combinedRatingRows) {
    const cnt = Number(r.count ?? 0);
    const revCnt = Number(r.review_count ?? 0);
    const durSum = Number(r.duration_sum ?? 0);
    totalReviews += cnt;
    reviewsLast30d += Number(r.reviews_last_30d ?? 0);
    totalStudyMs += durSum;
    reviewStageTotal += revCnt;
    reviewStagePassed += Number(r.review_stage_passed ?? 0);
    allStagePassed += Number(r.all_stage_passed ?? 0);
    ratingRows.push({
      rating: Number(r.rating),
      count: cnt,
      learning_count: Number(r.learning_count ?? 0),
      review_count: revCnt,
      duration_sum: durSum,
    });
  }

  let dailyReviewRows: SqlDailyReviewAggregateRow[] = [];
  if (totalReviews > 0) {
    const bounds = ctx.queryGet<{ mn: number | null; mx: number | null }>(
      'SELECT MIN(reviewed_at) AS mn, MAX(reviewed_at) AS mx FROM review_log',
    );
    const minTs = bounds?.mn !== null && bounds?.mn !== undefined ? Number(bounds.mn) : null;
    const maxTs = bounds?.mx !== null && bounds?.mx !== undefined ? Number(bounds.mx) : null;
    const minOff = minTs !== null ? Math.floor((minTs - todayStart) / DAY_MS) : 0;
    const maxOff = maxTs !== null ? Math.floor((maxTs - todayStart) / DAY_MS) : -1;
    const spanDays = maxOff - minOff + 1;

    if (minTs !== null && maxTs !== null && spanDays > 0 && spanDays <= 3650) {
      // Zero-Temp-B-Tree range seeks over covering index `idx_review_log_analytics` (~16x faster than GROUP BY expr)
      const dayStmt = ctx.stmt(
        `SELECT
           COUNT(*) AS reviews,
           COALESCE(SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END), 0) AS again,
           COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0) AS passed,
           COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_ms
         FROM review_log
         WHERE reviewed_at >= ? AND reviewed_at < ?`,
      );
      for (let d = minOff; d <= maxOff; d += 1) {
        const startMs = todayStart + d * DAY_MS;
        const row = dayStmt.get(startMs, startMs + DAY_MS) as unknown as
          | { reviews: number; again: number; passed: number; duration_ms: number }
          | undefined;
        const revCount = Number(row?.reviews ?? 0);
        if (revCount > 0) {
          dailyReviewRows.push({
            date_key: localDateKey(startMs),
            reviews: revCount,
            again: Number(row?.again ?? 0),
            passed: Number(row?.passed ?? 0),
            duration_ms: Number(row?.duration_ms ?? 0),
          });
        }
      }
    } else {
      const rawDailyReviewOffsets = ctx.queryAll<{
        day_offset: number;
        reviews: number;
        again: number;
        passed: number;
        duration_ms: number;
      }>(
        `SELECT
           CASE
             WHEN reviewed_at >= ? THEN (reviewed_at - ?) / 86400000
             ELSE -((? - reviewed_at + 86399999) / 86400000)
           END AS day_offset,
           COUNT(*) AS reviews,
           COALESCE(SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END), 0) AS again,
           COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0) AS passed,
           COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_ms
         FROM review_log
         GROUP BY day_offset`,
        todayStart,
        todayStart,
        todayStart,
      );
      dailyReviewRows = rawDailyReviewOffsets.map((r) => ({
        date_key: localDateKey(todayStart + Number(r.day_offset) * DAY_MS),
        reviews: Number(r.reviews),
        again: Number(r.again),
        passed: Number(r.passed),
        duration_ms: Number(r.duration_ms),
      }));
    }
  }

  const rawDailyExtractOffsets = ctx.queryAll<{ day_offset: number; extracts: number }>(
    `SELECT
       CASE
         WHEN created_at >= ? THEN (created_at - ?) / 86400000
         ELSE -((? - created_at + 86399999) / 86400000)
       END AS day_offset,
       COUNT(*) AS extracts
     FROM extracts
     GROUP BY day_offset`,
    todayStart,
    todayStart,
    todayStart,
  );
  const dailyExtractRows: SqlDailyExtractAggregateRow[] = rawDailyExtractOffsets.map((r) => ({
    date_key: localDateKey(todayStart + Number(r.day_offset) * DAY_MS),
    extracts: Number(r.extracts),
  }));

  // 1. Card Maturity, Summary & S-R-D Phase Space
  const phaseSpace = computeCardPhaseSpaceStats({
    allCards,
    scheduledDaysMap,
    getRecall,
    now,
    targetRetention,
  });

  // Hydrate front_preview & deck_name ONLY for the <= 1,500 S-R-D points when running compact FSRS-6 mode
  if (isFsrsOnly && phaseSpace.srdPoints.length > 0) {
    const metaById = new Map<string, { front: string; deck_name: string }>();
    const srdIds = phaseSpace.srdPoints.map((pt) => pt.card_id);
    for (let offset = 0; offset < srdIds.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = srdIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = ctx.queryAll<{ id: string; front: string; deck_name: string }>(
        `SELECT c.id, c.front, COALESCE(t.title, n.title, '独立卡片') AS deck_name
         FROM cards c
         LEFT JOIN topics t ON t.id = c.topic_id
         LEFT JOIN notes n ON n.id = c.note_id
         WHERE c.id IN (${placeholders})`,
        ...chunk,
      );
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i]!;
        metaById.set(String(r.id), { front: String(r.front ?? ''), deck_name: String(r.deck_name ?? '') });
      }
    }
    for (let i = 0; i < phaseSpace.srdPoints.length; i += 1) {
      const pt = phaseSpace.srdPoints[i]!;
      const meta = metaById.get(pt.card_id);
      if (meta) {
        pt.front_preview = clozeToPlain(meta.front).slice(0, 72);
        pt.deck_name = meta.deck_name;
      }
    }
  }

  // 2 & 3. Rating Breakdown, True Retention, Study Time, Heatmap & Streaks (SQL-aggregated!)
  const activity = computeReviewActivityFromAggregates({
    totalReviews,
    reviewsLast30d,
    totalStudyMs,
    reviewStageTotal,
    reviewStagePassed,
    allStagePassed,
    ratingRows,
    dailyReviewRows,
    dailyExtractRows,
    todayStart,
    heatmapDays,
    toDateKey: localDateKey,
  });

  // 4. Future Due Workload Forecast (zero-alloc FSRS-6 kernel)
  const forecast = computeWorkloadForecast({
    allCards,
    scheduledDaysMap,
    getRecall,
    projectIntervalDays: (card) =>
      fsrsKernel.nextInterval(Number(card.stability ?? 1), targetRetention),
    todayStart,
    forecastDays,
    targetRetention,
    toDateKey: localDateKey,
  });

  // 5. Interval / Stability Histogram
  const { seenActiveCards, intervalHistogram } = computeIntervalHistogram({
    allCards,
    scheduledDaysMap,
    getRecall,
  });

  // 6. Collection Aggregate Forgetting Curve (zero-alloc FSRS-6 kernel + Parallel Live RWKV Mean)
  const supportsRwkvAggregate = effectiveMode !== 'fsrs-6' && seenActiveCards.length > 0;
  const rwkvSampleIds = supportsRwkvAggregate
    ? seenActiveCards.slice(0, MAX_COLLECTION_RWKV_SAMPLE).map((card) => card.numeric_id)
    : [];

  const seenStabilities = new Float64Array(seenActiveCards.length);
  for (let i = 0; i < seenActiveCards.length; i += 1) {
    seenStabilities[i] = Number(seenActiveCards[i]!.stability ?? 1);
  }

  const rwkvHorizonMeans: Array<number | null> =
    supportsRwkvAggregate && rwkvSampleIds.length > 0
      ? await Promise.all(
          CURVE_HORIZONS.map(async (horizon) => {
            try {
              const pred = await ctx.engine.predictAll(now + horizon.sec * 1000, rwkvSampleIds);
              let sum = 0;
              let cnt = 0;
              for (const val of Object.values(pred.predictions)) {
                if (typeof val === 'number' && Number.isFinite(val)) {
                  sum += val;
                  cnt += 1;
                }
              }
              return cnt > 0 ? roundFixed(sum / cnt, 4) : null;
            } catch {
              return null;
            }
          }),
        )
      : CURVE_HORIZONS.map(() => null);

  const collectionPoints = computeMonotonicFsrsCollectionCurve({
    seenStabilities,
    forgettingCurve: fsrsKernel.forgettingCurve,
    horizons: CURVE_HORIZONS,
    rwkvHorizonMeans,
  });

  // 7. SuperMemo 19 Priority Queue + RemNote Concept Tree + Bidirectional Knowledge Graph
  const topology = buildMemoryTopologyAnalytics({
    ctx,
    allCards,
    scheduledDaysMap,
    getRecall,
    now,
    targetRetention,
  });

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
