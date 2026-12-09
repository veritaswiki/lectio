import { DAY_MS } from '../../shared/constants.ts';
import { clozeBracketPreview } from '../../shared/parser.ts';
import type {
  Card,
  ReviewRating,
  ReviewSubmissionResult,
  RippleDelta,
  StreamQueuePayload,
} from '../../shared/types.ts';
import { clampTargetRetention, type StoreContext } from '../db/context.ts';
import {
  MAX_SAFE_TIMESTAMP_MS,
  sanitizeReviewDurationMs,
  sanitizeTimestampMs,
} from '../db/contextHelpers.ts';
import type {
  CardRow,
  CountRow,
  ExportRevlogRow,
  ReviewLogRow,
} from '../db/rows.ts';
import { assertReviewRating, NotFoundError, ValidationError } from '../errors.ts';
import {
  effectiveRecall,
  getRollingMedianRtMs,
  listCardsWithLiveRecall,
  patchCompactCardCacheAfterMutation,
  patchJoinedCardCacheAfterMutation,
} from './cardsService.ts';
import {
  creationMsForCardRow,
  DEFAULT_PRESET_ID,
  rebuildEngine,
} from './engineService.ts';
import {
  buildStreamPayload,
  buildWindowedFsrsStreamFast,
  CURVE_HORIZONS,
  getCardCurve,
  getStreamPayload,
} from './streamAndCurve.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  markTopReviewUndoJournalUndone,
  recordUndoAction,
} from './safetyService.ts';
import { appendCausalEvent } from './semanticAndSyncService.ts';

export { buildStreamPayload, CURVE_HORIZONS, effectiveRecall, getCardCurve, getStreamPayload };

const reviewQueueByCtx = new WeakMap<StoreContext, Promise<unknown>>();
const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;

function enqueueReviewOp<T>(ctx: StoreContext, fn: () => Promise<T>): Promise<T> {
  const prev = reviewQueueByCtx.get(ctx) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => {
      if (reviewQueueByCtx.get(ctx) === tail) {
        reviewQueueByCtx.delete(ctx);
      }
    },
    () => {
      if (reviewQueueByCtx.get(ctx) === tail) {
        reviewQueueByCtx.delete(ctx);
      }
    },
  );
  reviewQueueByCtx.set(ctx, tail);
  return next;
}

const MAX_RWKV_INTERVAL_DAYS = 36_500;

function captureReviewCardCaches(ctx: StoreContext) {
  const prevRevision = ctx.cacheRevision();
  return {
    prevJoinedRows:
      ctx.joinedCardsCache && ctx.joinedCardsCache.revision === prevRevision
        ? ctx.joinedCardsCache.rows
        : null,
    prevCompactEntry:
      ctx.compactCardsCache && ctx.compactCardsCache.revision === prevRevision
        ? ctx.compactCardsCache
        : null,
  };
}

function finalizeReviewCacheMutation(
  ctx: StoreContext,
  prevCaches: ReturnType<typeof captureReviewCardCaches>,
  cardId: string,
): void {
  ctx.scheduleVaultSyncForReview();
  patchJoinedCardCacheAfterMutation(ctx, prevCaches.prevJoinedRows, cardId);
  patchCompactCardCacheAfterMutation(ctx, prevCaches.prevCompactEntry, cardId);
}

function escapeCsvCell(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const safe = FORMULA_TRIGGER_RE.test(normalized) ? `'${normalized}` : normalized;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function submitReview(
  ctx: StoreContext,
  input: {
    card_id: string;
    rating: ReviewRating;
    duration_ms: number;
    target_retention?: number;
    include_unseen?: boolean;
    stream_limit?: number;
  },
): Promise<ReviewSubmissionResult> {
  return enqueueReviewOp(ctx, () => submitReviewImpl(ctx, input));
}

async function submitReviewImpl(
  ctx: StoreContext,
  input: {
    card_id: string;
    rating: ReviewRating;
    duration_ms: number;
    target_retention?: number;
    include_unseen?: boolean;
    stream_limit?: number;
  },
): Promise<ReviewSubmissionResult> {
  const rating = assertReviewRating(input.rating);
  if (
    input.duration_ms !== undefined &&
    (typeof input.duration_ms !== 'number' ||
      !Number.isFinite(input.duration_ms) ||
      input.duration_ms < 0)
  ) {
    throw new ValidationError(`无效的复习耗时 (duration_ms 必须为非负有限数值): ${String(input.duration_ms)}`);
  }
  if (
    input.stream_limit !== undefined &&
    (typeof input.stream_limit !== 'number' ||
      !Number.isFinite(input.stream_limit) ||
      input.stream_limit < 0)
  ) {
    throw new ValidationError(
      `无效的复习流上限 (stream_limit 必须为非负有限数值): ${String(input.stream_limit)}`,
    );
  }
  const row = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', input.card_id);
  if (!row) throw new NotFoundError(`Card not found: ${input.card_id}`);

  const rawPrev = row.last_review_at !== null ? Number(row.last_review_at) : null;
  const prevReviewAt =
    rawPrev !== null &&
    Number.isFinite(rawPrev) &&
    rawPrev >= 0 &&
    rawPrev <= MAX_SAFE_TIMESTAMP_MS
      ? Math.round(rawPrev)
      : null;
  const now =
    prevReviewAt !== null
      ? Math.min(MAX_SAFE_TIMESTAMP_MS, Math.max(Date.now(), prevReviewAt + 1))
      : Date.now();
  const durationMs = sanitizeReviewDurationMs(input.duration_ms === 0 ? undefined : input.duration_ms);
  const targetRetention = clampTargetRetention(input.target_retention ?? ctx.targetRetention);
  const effectiveMode = ctx.engine.getEffectiveMode();
  const prevCaches = captureReviewCardCaches(ctx);

  const allBefore =
    effectiveMode === 'fsrs-6'
      ? await listCardsWithLiveRecall(ctx, now, [String(row.id)])
      : await listCardsWithLiveRecall(ctx, now);
  const beforeMap = new Map<string, Card>(allBefore.map((c) => [c.id, c]));

  const medianRtMs = getRollingMedianRtMs(ctx);
  const fsrsOutcome = ctx.engine.evaluateFsrs(row, rating, now, durationMs, medianRtMs);
  const fsrsAfter = fsrsOutcome.card;
  const reviewId = ctx.nextSeq('review', 100);
  const cardCreationMs = creationMsForCardRow(ctx, {
    numeric_id: Number(row.numeric_id),
    numeric_note_id: row.numeric_note_id !== null ? Number(row.numeric_note_id) : null,
    created_at: Number(row.created_at),
  });

  const beforeCardSelf = beforeMap.get(String(row.id));
  let preReviewRecall: number | null = beforeCardSelf
    ? effectiveRecall(ctx, beforeCardSelf)
    : null;
  let undoDepth = 0;
  let engineLatencyMs = 0;
  let rwkvIntervalDays: number | null = null;
  let rwkvProcessed = false;

  if (effectiveMode !== 'fsrs-6') {
    const rwkvRes = await ctx.engine.processReview(
      {
        review_id: reviewId,
        card_id: Number(row.numeric_id),
        note_id: row.numeric_note_id !== null ? Number(row.numeric_note_id) : null,
        deck_id: row.numeric_deck_id !== null ? Number(row.numeric_deck_id) : null,
        preset_id: DEFAULT_PRESET_ID,
        card_creation_ms: cardCreationMs,
        timestamp_ms: now,
        duration_ms: durationMs,
        rating,
        state: Number(row.state),
      },
      {
        undoable: true,
        returnCurvePoints: CURVE_HORIZONS.map((h) => h.sec),
        targetRetention,
      },
    );
    if (rwkvRes) {
      rwkvProcessed = true;
      if (
        typeof rwkvRes.pre_review_recall_probability === 'number' &&
        Number.isFinite(rwkvRes.pre_review_recall_probability)
      ) {
        preReviewRecall = Number(
          Math.max(0, Math.min(1, rwkvRes.pre_review_recall_probability)).toFixed(6),
        );
      }
      undoDepth = rwkvRes.undo_depth;
      engineLatencyMs = rwkvRes.latency_ms;
      const rawIvl = rwkvRes.curve?.recommended_interval_days;
      if (typeof rawIvl === 'number' && Number.isFinite(rawIvl) && rawIvl > 0) {
        rwkvIntervalDays = Number(Math.min(MAX_RWKV_INTERVAL_DAYS, rawIvl).toFixed(2));
      }
    }
  }

  const nextDueAt =
    rwkvIntervalDays !== null && Number.isFinite(rwkvIntervalDays) && rwkvIntervalDays > 0
      ? sanitizeTimestampMs(Math.round(now + rwkvIntervalDays * DAY_MS), now)
      : sanitizeTimestampMs(fsrsAfter.due.getTime(), now);

  try {
    ctx.inTransaction(() => {
      const beforeSnap = captureSingleTableSnapshot(ctx, 'cards', [row.id], {
        rebuildEngine: true,
        bumpPrediction: true,
      });
      ctx.execRun(
        `INSERT INTO review_log (
          id, card_id, numeric_card_id, rating, duration_ms,
          state_before, due_before, stability_before, difficulty_before,
          reps_before, lapses_before, learning_steps_before, scheduled_days_before,
          last_review_before, pre_rwkv_recall, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        reviewId,
        row.id,
        Number(row.numeric_id),
        rating,
        durationMs,
        Number(row.state),
        Number(row.due_at),
        row.stability,
        row.difficulty,
        Number(row.reps),
        Number(row.lapses),
        Number(row.learning_steps),
        Number(row.scheduled_days),
        row.last_review_at,
        preReviewRecall,
        now,
      );

      ctx.execRun(
        `UPDATE cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?,
          reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ?
         WHERE id = ?`,
        fsrsAfter.state,
        nextDueAt,
        fsrsAfter.stability,
        fsrsAfter.difficulty,
        fsrsAfter.reps,
        fsrsAfter.lapses,
        fsrsAfter.learning_steps,
        fsrsAfter.scheduled_days,
        now,
        row.id,
      );

      ctx.logEvent('review', String(row.id), durationMs);
      appendCausalEvent(ctx, {
        entity_type: 'review',
        entity_id: String(row.id),
        op: 'append',
        hlc_ts: now,
        payload: {
          review_id: reviewId,
          numeric_card_id: Number(row.numeric_id),
          rating,
          duration_ms: durationMs,
          reviewed_at: now,
        },
      });

      const afterSnap = {
        tables: {
          cards: captureRowsByColumn(ctx, 'cards', 'id', [row.id]),
          review_log: captureRowsByColumn(ctx, 'review_log', 'id', [reviewId]),
        },
        effects: { rebuildEngine: true, bumpPrediction: true },
      };
      recordUndoAction(ctx, {
        action_type: 'review_submit',
        label: '复习评分',
        entity_type: 'card',
        entity_id: String(row.id),
        before: beforeSnap,
        after: afterSnap,
      });
    });
  } catch (err) {
    if (rwkvProcessed) {
      await ctx.engine.undo().catch(() => rebuildEngine(ctx).catch(() => {}));
    }
    throw err;
  }

  finalizeReviewCacheMutation(ctx, prevCaches, String(row.id));

  const streamT0 = performance.now();
  const useFastWindowedFsrs =
    effectiveMode === 'fsrs-6' &&
    input.stream_limit !== undefined &&
    input.stream_limit > 0;

  let reviewedAfter: Card;
  let allAfter: Card[] | null = null;
  if (useFastWindowedFsrs) {
    const single = await listCardsWithLiveRecall(ctx, now, [String(row.id)]);
    reviewedAfter = single[0]!;
  } else {
    allAfter = await listCardsWithLiveRecall(ctx, now);
    reviewedAfter = allAfter.find((c) => c.id === String(row.id))!;
  }
  reviewedAfter.rwkv_interval_days = rwkvIntervalDays;

  const ripples: RippleDelta[] = [];
  if (effectiveMode !== 'fsrs-6' && allAfter) {
    for (const afterCard of allAfter) {
      const beforeCard = beforeMap.get(afterCard.id);
      if (!beforeCard || beforeCard.rwkv_recall === null || afterCard.rwkv_recall === null) continue;
      const delta = Number((afterCard.rwkv_recall - beforeCard.rwkv_recall).toFixed(6));
      if (Math.abs(delta) < 0.0001 && afterCard.id !== String(row.id)) continue;

      let relation: RippleDelta['relation'] = 'collection';
      if (afterCard.id === String(row.id)) {
        relation = 'reviewed';
      } else if (
        afterCard.numeric_note_id !== null &&
        afterCard.numeric_note_id === reviewedAfter.numeric_note_id
      ) {
        relation = 'sibling_source';
      } else if (afterCard.topic_id && afterCard.topic_id === reviewedAfter.topic_id) {
        relation = 'same_topic';
      }

      ripples.push({
        card_id: afterCard.id,
        numeric_id: afterCard.numeric_id,
        front_preview: clozeBracketPreview(afterCard.front).slice(0, 56),
        deck_name: afterCard.deck_name,
        relation,
        before_recall: beforeCard.rwkv_recall,
        after_recall: afterCard.rwkv_recall,
        delta,
      });
    }
    ripples.sort((a, b) => {
      if (a.relation === 'reviewed') return -1;
      if (b.relation === 'reviewed') return 1;
      return Math.abs(b.delta) - Math.abs(a.delta);
    });
  } else {
    const beforeRecall = beforeCardSelf?.fsrs_retrievability ?? null;
    const afterRecall = reviewedAfter.fsrs_retrievability ?? null;
    if (beforeRecall !== null && afterRecall !== null) {
      ripples.push({
        card_id: reviewedAfter.id,
        numeric_id: reviewedAfter.numeric_id,
        front_preview: clozeBracketPreview(reviewedAfter.front).slice(0, 56),
        deck_name: reviewedAfter.deck_name,
        relation: 'reviewed',
        before_recall: beforeRecall,
        after_recall: afterRecall,
        delta: Number((afterRecall - beforeRecall).toFixed(6)),
      });
    }
  }

  const curve = await getCardCurve(ctx, String(row.id));
  const stream = useFastWindowedFsrs
    ? (
        await buildWindowedFsrsStreamFast(
          ctx,
          now,
          {
            targetRetention,
            includeUnseen: input.include_unseen ?? true,
            streamLimit: input.stream_limit!,
          },
          streamT0,
        )
      ).stream
    : buildStreamPayload(
        ctx,
        allAfter!,
        now,
        {
          targetRetention,
          includeUnseen: input.include_unseen ?? true,
          streamLimit: input.stream_limit,
        },
        streamT0,
      );

  if (effectiveMode === 'fsrs-6') {
    const cnt = ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log');
    undoDepth = Number(cnt?.c || 0);
  }

  return {
    reviewed_card: reviewedAfter,
    pre_review_recall: preReviewRecall,
    post_review_recall: reviewedAfter.rwkv_recall ?? reviewedAfter.fsrs_retrievability,
    engine_latency_ms: engineLatencyMs,
    undo_depth: undoDepth,
    ripples: ripples.slice(0, 6),
    curve,
    stream,
  };
}

export function undoReview(
  ctx: StoreContext,
  opts?: { streamLimit?: number },
): Promise<{ undone_card_id: string; remaining_undo_depth: number; stream: StreamQueuePayload }> {
  return enqueueReviewOp(ctx, () => undoReviewImpl(ctx, opts));
}

async function undoReviewImpl(
  ctx: StoreContext,
  opts?: { streamLimit?: number },
): Promise<{ undone_card_id: string; remaining_undo_depth: number; stream: StreamQueuePayload }> {
  const lastLog = ctx.queryGet<ReviewLogRow>(
    'SELECT * FROM review_log ORDER BY id DESC LIMIT 1',
  );
  if (!lastLog) throw new ValidationError('当前没有可撤销的复习记录');

  const effectiveMode = ctx.engine.getEffectiveMode();
  const prevCaches = captureReviewCardCaches(ctx);
  let remainingUndo = 0;
  let needsRebuild = false;
  let rwkvUndone = false;
  if (effectiveMode !== 'fsrs-6') {
    try {
      const u = await ctx.engine.undo();
      remainingUndo = u.remaining_undo_depth;
      rwkvUndone = true;
    } catch {
      needsRebuild = true;
    }
  }

  try {
    ctx.inTransaction(() => {
      ctx.execRun(
        `UPDATE cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?,
          reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ?
         WHERE id = ?`,
        lastLog.state_before,
        lastLog.due_before,
        lastLog.stability_before,
        lastLog.difficulty_before,
        lastLog.reps_before,
        lastLog.lapses_before,
        lastLog.learning_steps_before,
        lastLog.scheduled_days_before,
        lastLog.last_review_before,
        lastLog.card_id,
      );
      ctx.execRun('DELETE FROM review_log WHERE id = ?', lastLog.id);
      markTopReviewUndoJournalUndone(ctx, String(lastLog.card_id));
    });
  } catch (err) {
    if (rwkvUndone) {
      await rebuildEngine(ctx).catch(() => {});
    }
    throw err;
  }

  if (needsRebuild) {
    await rebuildEngine(ctx);
    remainingUndo = 0;
  }

  finalizeReviewCacheMutation(ctx, prevCaches, String(lastLog.card_id));
  const stream = await getStreamPayload(ctx, { streamLimit: opts?.streamLimit });

  if (effectiveMode === 'fsrs-6') {
    const cnt = ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log');
    remainingUndo = Number(cnt?.c || 0);
  }

  return {
    undone_card_id: String(lastLog.card_id),
    remaining_undo_depth: remainingUndo,
    stream,
  };
}

export function exportRevlogCsv(ctx: StoreContext): string {
  const rows = ctx.queryAll<ExportRevlogRow>(
    `SELECT r.card_id, r.numeric_card_id, r.reviewed_at, r.rating, r.duration_ms,
            r.state_before, r.pre_rwkv_recall, COALESCE(t.title, n.title, 'Default') AS deck_name
     FROM review_log r
     JOIN cards c ON c.id = r.card_id
     LEFT JOIN topics t ON t.id = c.topic_id
     LEFT JOIN notes n ON n.id = c.note_id
     ORDER BY r.reviewed_at ASC, r.id ASC`,
  );

  const header =
    'card_id,review_time,review_rating,review_state,review_duration,pre_rwkv_recall,deck_name';
  const lines = rows.map(
    (r) =>
      `${r.numeric_card_id},${r.reviewed_at},${r.rating},${r.state_before},${r.duration_ms},${
        r.pre_rwkv_recall ?? ''
      },${escapeCsvCell(String(r.deck_name))}`,
  );
  return `${[header, ...lines].join('\n')}\n`;
}
