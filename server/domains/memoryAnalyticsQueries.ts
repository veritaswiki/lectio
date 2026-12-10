import type { FSRS } from 'ts-fsrs';
import { clampRetention, DAY_MS } from '../../shared/constants.ts';
import { clozeToPlain } from '../../shared/parser.ts';
import type { Card, MemorySrdPoint } from '../../shared/types.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import { localDateKey } from '../db/rows.ts';
import { createFsrsEngine, type FsrsFastKernel } from '../scheduler/fsrsAdapter.ts';
import { listCardsWithLiveRecall, selectCompactCards, selectJoinedCards } from './cardsService.ts';
import {
  roundFixed,
  type SqlDailyExtractAggregateRow,
  type SqlDailyReviewAggregateRow,
  type SqlRatingAggregateRow,
} from './memoryAnalyticsMath.ts';
import { CURVE_HORIZONS } from './streamAndCurve.ts';

const MAX_COLLECTION_RWKV_SAMPLE = 200;

const EMPTY_COMPACT_CARD_FIELDS = {
  numeric_note_id: null,
  numeric_deck_id: null,
  extract_id: null,
  vocab_word_id: null,
  front: '',
  back: '',
  deck_name: '',
  cloze_index: 0,
  sync_key: null,
  context_breadcrumb: null,
  block_uid: null,
  reference: null,
  rwkv_recall: null,
  fsrs_retrievability: null,
  rwkv_interval_days: null,
} as const;

const DAILY_REVIEW_COLS = `COUNT(*) AS reviews,
  COALESCE(SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END), 0) AS again,
  COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0) AS passed,
  COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_ms`;

const ALLOWED_OFFSET_COLUMNS: Record<'reviewed_at' | 'created_at', string> = {
  reviewed_at: 'reviewed_at',
  created_at: 'created_at',
};

function dayOffsetSql(column: 'reviewed_at' | 'created_at'): string {
  const col = ALLOWED_OFFSET_COLUMNS[column];
  return `CASE WHEN ${col} >= ? THEN (${col} - ?) / 86400000 ELSE -((? - ${col} + 86399999) / 86400000) END`;
}

export function resolveTargetRetentionAndEngine(
  ctx: StoreContext,
  targetRetentionInput?: number,
): { targetRetention: number; fsrsEngine: FSRS } {
  const targetRetention =
    targetRetentionInput !== undefined
      ? clampRetention(targetRetentionInput, ctx.targetRetention)
      : ctx.targetRetention;
  const fsrsEngine =
    Math.abs(targetRetention - ctx.targetRetention) < 1e-6
      ? ctx.engine.fsrsEngine
      : createFsrsEngine(targetRetention);
  return { targetRetention, fsrsEngine };
}

export async function loadAnalyticsCards(
  ctx: StoreContext,
  isFsrsOnly: boolean,
  fsrsKernel: FsrsFastKernel,
  now: number,
): Promise<{ allCards: Card[]; scheduledDaysMap: Map<string, number> }> {
  const scheduledDaysMap = new Map<string, number>();
  if (isFsrsOnly) {
    const compact = selectCompactCards(ctx);
    const invDayMs = 1 / DAY_MS;
    const allCards = new Array<Card>(compact.length);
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
        ...EMPTY_COMPACT_CARD_FIELDS,
        id: c.id,
        numeric_id: c.numeric_id,
        topic_id: c.topic_id,
        note_id: c.note_id,
        kind: c.kind,
        state: c.state,
        due_at: c.due_at,
        stability: c.stability,
        difficulty: c.difficulty,
        reps: c.reps,
        lapses: c.lapses,
        last_review_at: c.last_review_at,
        fsrs_retrievability: fsrsR,
        suspended: c.suspended ? 1 : 0,
        snoozed_until: c.snoozed_until,
        created_at: c.created_at,
      };
    }
    return { allCards, scheduledDaysMap };
  }
  const joinedRows = selectJoinedCards(ctx);
  const allCards = await listCardsWithLiveRecall(ctx, now);
  for (const row of joinedRows) {
    scheduledDaysMap.set(String(row.id), Number(row.scheduled_days ?? 0));
  }
  return { allCards, scheduledDaysMap };
}

export function queryReviewAggregates(ctx: StoreContext, now: number, todayStart: number) {
  const combinedRatingRows = ctx.queryAll<
    SqlRatingAggregateRow & {
      reviews_last_30d: number;
      review_stage_passed: number;
      all_stage_passed: number;
    }
  >(
    `SELECT rating, COUNT(*) AS count,
       COALESCE(SUM(CASE WHEN state_before < 2 THEN 1 ELSE 0 END), 0) AS learning_count,
       COALESCE(SUM(CASE WHEN state_before >= 2 THEN 1 ELSE 0 END), 0) AS review_count,
       COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_sum,
       COALESCE(SUM(CASE WHEN reviewed_at >= ? THEN 1 ELSE 0 END), 0) AS reviews_last_30d,
       COALESCE(SUM(CASE WHEN state_before >= 2 AND rating >= 2 THEN 1 ELSE 0 END), 0) AS review_stage_passed,
       COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0) AS all_stage_passed
     FROM review_log GROUP BY +rating`,
    now - 30 * DAY_MS,
  );

  const ratingRows: SqlRatingAggregateRow[] = [];
  let totalReviews = 0;
  let reviewsLast30d = 0;
  let totalStudyMs = 0;
  let reviewStageTotal = 0;
  let reviewStagePassed = 0;
  let allStagePassed = 0;
  for (const r of combinedRatingRows) {
    const count = Number(r.count ?? 0);
    const review_count = Number(r.review_count ?? 0);
    const duration_sum = Number(r.duration_sum ?? 0);
    totalReviews += count;
    reviewsLast30d += Number(r.reviews_last_30d ?? 0);
    totalStudyMs += duration_sum;
    reviewStageTotal += review_count;
    reviewStagePassed += Number(r.review_stage_passed ?? 0);
    allStagePassed += Number(r.all_stage_passed ?? 0);
    ratingRows.push({
      rating: Number(r.rating),
      count,
      learning_count: Number(r.learning_count ?? 0),
      review_count,
      duration_sum,
    });
  }

  let dailyReviewRows: SqlDailyReviewAggregateRow[] = [];
  if (totalReviews > 0) {
    const bounds = ctx.queryGet<{ mn: number | null; mx: number | null }>(
      'SELECT MIN(reviewed_at) AS mn, MAX(reviewed_at) AS mx FROM review_log',
    );
    const minTs = bounds?.mn != null ? Number(bounds.mn) : null;
    const maxTs = bounds?.mx != null ? Number(bounds.mx) : null;
    const minOff = minTs !== null ? Math.floor((minTs - todayStart) / DAY_MS) : 0;
    const maxOff = maxTs !== null ? Math.floor((maxTs - todayStart) / DAY_MS) : -1;
    const spanDays = maxOff - minOff + 1;

    if (minTs !== null && maxTs !== null && spanDays > 0 && spanDays <= 3650) {
      const dayStmt = ctx.stmt(
        `SELECT ${DAILY_REVIEW_COLS} FROM review_log WHERE reviewed_at >= ? AND reviewed_at < ?`,
      );
      for (let d = minOff; d <= maxOff; d += 1) {
        const startMs = todayStart + d * DAY_MS;
        const row = dayStmt.get(startMs, startMs + DAY_MS) as unknown as
          | { reviews: number; again: number; passed: number; duration_ms: number }
          | undefined;
        const reviews = Number(row?.reviews ?? 0);
        if (reviews > 0) {
          dailyReviewRows.push({
            date_key: localDateKey(startMs),
            reviews,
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
        `SELECT ${dayOffsetSql('reviewed_at')} AS day_offset, ${DAILY_REVIEW_COLS} FROM review_log GROUP BY day_offset`,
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
    `SELECT ${dayOffsetSql('created_at')} AS day_offset, COUNT(*) AS extracts FROM extracts GROUP BY day_offset`,
    todayStart,
    todayStart,
    todayStart,
  );
  const dailyExtractRows: SqlDailyExtractAggregateRow[] = rawDailyExtractOffsets.map((r) => ({
    date_key: localDateKey(todayStart + Number(r.day_offset) * DAY_MS),
    extracts: Number(r.extracts),
  }));

  return {
    ratingRows,
    totalReviews,
    reviewsLast30d,
    totalStudyMs,
    reviewStageTotal,
    reviewStagePassed,
    allStagePassed,
    dailyReviewRows,
    dailyExtractRows,
  };
}

export function hydrateSrdPointMetadata(ctx: StoreContext, srdPoints: MemorySrdPoint[]): void {
  if (srdPoints.length === 0) return;
  const metaById = new Map<string, { front: string; deck_name: string }>();
  const srdIds = srdPoints.map((pt) => pt.card_id);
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
    for (const r of rows) {
      metaById.set(String(r.id), { front: String(r.front ?? ''), deck_name: String(r.deck_name ?? '') });
    }
  }
  for (const pt of srdPoints) {
    const meta = metaById.get(pt.card_id);
    if (meta) {
      pt.front_preview = clozeToPlain(meta.front).slice(0, 72);
      pt.deck_name = meta.deck_name;
    }
  }
}

export async function fetchRwkvHorizonMeans(
  ctx: StoreContext,
  seenActiveCards: Card[],
  now: number,
  supportsRwkvAggregate: boolean,
): Promise<Array<number | null>> {
  if (!supportsRwkvAggregate || seenActiveCards.length === 0) {
    return CURVE_HORIZONS.map(() => null);
  }
  const rwkvSampleIds = seenActiveCards
    .slice(0, MAX_COLLECTION_RWKV_SAMPLE)
    .map((card) => card.numeric_id);
  return Promise.all(
    CURVE_HORIZONS.map(async (horizon) => {
      try {
        const pred = await ctx.engine.predictAll(now + horizon.sec * 1000, rwkvSampleIds);
        let sum = 0;
        let cnt = 0;
        for (const val of Object.values(pred.predictions ?? {})) {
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
  );
}
