import {
  computeMedianRtMs,
  disperseReviewQueue,
  orderForCognitiveFlow,
} from '../../shared/cognitiveScheduler.ts';
import { DAY_MS } from '../../shared/constants.ts';
import type { Card, CardKind } from '../../shared/types.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import {
  PREDICTION_CACHE_TTL_MS,
  type CompactCardMeta,
  type CompactCardsCacheEntry,
  type StoreContext,
} from '../db/context.ts';
import {
  mapJoinedCardRow,
  type CardRow,
  type JoinedCardRow,
} from '../db/rows.ts';
import { getFsrsKernel } from '../scheduler/fsrsAdapter.ts';

export function computeFsrsLiveRetrievability(
  ctx: StoreContext,
  row: CardRow,
  queryTimestampMs: number,
): number | null {
  return ctx.engine.predictFsrs(row, queryTimestampMs);
}

export function effectiveRecall(ctx: StoreContext, card: Card): number | null {
  if (ctx.engine.getEffectiveMode() === 'fsrs-6') {
    return card.fsrs_retrievability;
  }
  return card.rwkv_recall ?? card.fsrs_retrievability;
}

/**
 * Compute the user's rolling personal median reaction time (ms) from recent valid
 * reviews using the LRU prepared-statement cache (`ctx.stmt`). Returns `null` during
 * cold start (< 5 valid samples) so FSRS-6 remains untouched until calibrated.
 */
export function getRollingMedianRtMs(ctx: StoreContext, sampleLimit = 80): number | null {
  const safeLimit = Math.max(5, Math.min(500, Math.trunc(sampleLimit)));
  const rows = ctx
    .stmt(
      `SELECT duration_ms
       FROM review_log
       WHERE duration_ms >= 300 AND duration_ms <= 120000
       ORDER BY reviewed_at DESC, id DESC
       LIMIT ?`,
    )
    .all(safeLimit) as Array<{ duration_ms: number }>;
  return computeMedianRtMs(
    rows.map((r) => Number(r.duration_ms)),
    5,
  );
}

/**
 * Cognitive flow + anti-interference due-queue ordering for live review streams.
 *
 * Keeps `urgentCards` & `unseenCards` cleanly separated for API inspection while
 * constructing a sibling-dispersed, warm-up-primed `stream_queue`. For very large
 * backlogs (> 600 cards), optimizes the actionable head window in O(K * W) so
 * snapshot latency stays sub-millisecond even at 10k-card scale.
 */
export function sortDueCardsForCognitiveFlow(input: {
  urgentCards: ReadonlyArray<Card>;
  unseenCards: ReadonlyArray<Card>;
  includeUnseen: boolean;
  targetRetention: number;
  topicPriorityMap?: ReadonlyMap<string, number>;
  queryTimestampMs: number;
}): Card[] {
  const {
    urgentCards,
    unseenCards,
    includeUnseen,
    targetRetention,
    topicPriorityMap,
    queryTimestampMs,
  } = input;

  const MAX_FULL_DISPERSE = 600;
  const ACTIVE_HEAD_CAP = 240;

  const optimizeSeen = (list: ReadonlyArray<Card>): Card[] => {
    if (list.length <= 1) return [...list];
    if (list.length <= MAX_FULL_DISPERSE) {
      return orderForCognitiveFlow(list, {
        targetRetention,
        topicPriorityById: topicPriorityMap,
        nowMs: queryTimestampMs,
      });
    }
    const head = orderForCognitiveFlow(list.slice(0, ACTIVE_HEAD_CAP), {
      targetRetention,
      topicPriorityById: topicPriorityMap,
      nowMs: queryTimestampMs,
    });
    return [...head, ...list.slice(ACTIVE_HEAD_CAP)];
  };

  const orderedUrgent = optimizeSeen(urgentCards);
  if (!includeUnseen || unseenCards.length === 0) {
    return orderedUrgent;
  }

  const orderedUnseen =
    unseenCards.length <= MAX_FULL_DISPERSE
      ? disperseReviewQueue(unseenCards)
      : [...disperseReviewQueue(unseenCards.slice(0, ACTIVE_HEAD_CAP)), ...unseenCards.slice(ACTIVE_HEAD_CAP)];

  if (orderedUrgent.length === 0) {
    return orderedUnseen;
  }

  // Cognitive interleaving: inject 1 unseen card every 3 urgent cards so deep sessions
  // maintain novelty & avoid retroactive interference from long streaks of difficult reviews.
  const interleaved: Card[] = [];
  let uIdx = 0;
  let nIdx = 0;
  while (uIdx < orderedUrgent.length || nIdx < orderedUnseen.length) {
    for (let k = 0; k < 3 && uIdx < orderedUrgent.length; k += 1) {
      interleaved.push(orderedUrgent[uIdx++]!);
    }
    if (nIdx < orderedUnseen.length) {
      interleaved.push(orderedUnseen[nIdx++]!);
    }
  }

  // Preserve warm-up cards at the opening while dispersing the active tail against them.
  const warmupCount = orderedUrgent.length >= 4 ? Math.min(2, orderedUrgent.length) : 0;
  const headLimit =
    interleaved.length <= MAX_FULL_DISPERSE ? interleaved.length : ACTIVE_HEAD_CAP;
  if (headLimit <= warmupCount + 1) {
    return interleaved;
  }

  const warmups = interleaved.slice(0, warmupCount);
  const dispersedHead = disperseReviewQueue(interleaved.slice(warmupCount, headLimit), {
    minGap: 3,
    windowSize: 16,
    seedHistory: warmups,
  });

  return headLimit < interleaved.length
    ? [...warmups, ...dispersedHead, ...interleaved.slice(headLimit)]
    : [...warmups, ...dispersedHead];
}

export function selectJoinedCards(ctx: StoreContext, cardIds?: string[]): JoinedCardRow[] {
  if (cardIds !== undefined) {
    if (cardIds.length === 0) return [];
    const uniqueIds = Array.from(new Set(cardIds));
    const collected: JoinedCardRow[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const chunkRows = ctx.queryAll<JoinedCardRow>(
        `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
                t.reference AS topic_reference
         FROM cards c
         LEFT JOIN topics t ON t.id = c.topic_id
         LEFT JOIN notes n ON n.id = c.note_id
         WHERE c.id IN (${placeholders})
         ORDER BY c.created_at DESC`,
        ...chunk,
      );
      collected.push(...chunkRows);
    }
    if (uniqueIds.length > SQL_IN_CHUNK_SIZE) {
      collected.sort((a, b) => Number(b.created_at) - Number(a.created_at));
    }
    return collected;
  }

  const revision = ctx.cacheRevision();
  if (ctx.joinedCardsCache && ctx.joinedCardsCache.revision === revision) {
    return ctx.joinedCardsCache.rows;
  }

  const rows = ctx.queryAll<JoinedCardRow>(
    `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
            t.reference AS topic_reference
     FROM cards c
     LEFT JOIN topics t ON t.id = c.topic_id
     LEFT JOIN notes n ON n.id = c.note_id
     ORDER BY c.created_at DESC`,
  );
  ctx.joinedCardsCache = { revision, rows };
  return rows;
}

/**
 * In-place O(N-scan/O(1)-swap) cache update for single-card mutations (review/undo) so
 * reviewing 1 card in a 100k-card workspace never reloads 100k joined rows from SQLite.
 */
export function patchJoinedCardCacheAfterMutation(
  ctx: StoreContext,
  prevRows: JoinedCardRow[] | null,
  cardId: string,
): JoinedCardRow[] | null {
  if (!prevRows) return null;
  const fresh = selectJoinedCards(ctx, [cardId])[0];
  if (!fresh) return null;
  const idx = prevRows.findIndex((r) => String(r.id) === cardId);
  if (idx < 0) return null;
  prevRows[idx] = fresh;
  ctx.joinedCardsCache = { revision: ctx.cacheRevision(), rows: prevRows };
  return prevRows;
}

interface RawCompactCardRow {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  note_id: string | null;
  kind: string;
  reps: number;
  lapses: number;
  state: number;
  stability: number | null;
  difficulty: number | null;
  scheduled_days: number | null;
  last_review_at: number | null;
  due_at: number;
  suspended: number;
  snoozed_until: number;
  created_at: number;
}

function mapRawCompactCard(r: RawCompactCardRow): CompactCardMeta {
  return {
    id: String(r.id),
    numeric_id: Number(r.numeric_id),
    topic_id: r.topic_id !== null ? String(r.topic_id) : null,
    note_id: r.note_id !== null ? String(r.note_id) : null,
    kind: (r.kind || 'cloze') as CardKind,
    reps: Number(r.reps ?? 0),
    lapses: Number(r.lapses ?? 0),
    state: Number(r.state ?? 0),
    stability: r.stability !== null ? Number(r.stability) : null,
    difficulty: r.difficulty !== null ? Number(r.difficulty) : null,
    scheduled_days: Number(r.scheduled_days ?? 0),
    last_review_at: r.last_review_at !== null ? Number(r.last_review_at) : null,
    due_at: Number(r.due_at ?? 0),
    suspended: Boolean(r.suspended),
    snoozed_until: Number(r.snoozed_until ?? 0),
    created_at: Number(r.created_at ?? 0),
  };
}

/**
 * Index-only compact numeric card loader (`idx_cards_compact_cover`):
 * loads all scheduling & analytics metadata WITHOUT touching `cards` table heap pages
 * (zero `front`/`back` reads, zero 3-way joins) and caches in `ctx.compactCardsCache`.
 */
export function selectCompactCards(ctx: StoreContext): CompactCardMeta[] {
  const revision = ctx.cacheRevision();
  if (ctx.compactCardsCache && ctx.compactCardsCache.revision === revision) {
    return ctx.compactCardsCache.list;
  }

  const rows = ctx.queryAll<RawCompactCardRow>(
    `SELECT id, numeric_id, topic_id, note_id, kind, reps, lapses, state,
            stability, difficulty, scheduled_days, last_review_at, due_at,
            suspended, snoozed_until, created_at
     FROM cards`,
  );
  const list = new Array<CompactCardMeta>(rows.length);
  const byId = new Map<string, CompactCardMeta>();
  for (let i = 0; i < rows.length; i += 1) {
    const mapped = mapRawCompactCard(rows[i]!);
    list[i] = mapped;
    byId.set(mapped.id, mapped);
  }
  ctx.compactCardsCache = { revision, list, byId };
  return list;
}

/**
 * O(1) in-place update of a single card inside `ctx.compactCardsCache` after review/undo
 * so subsequent FSRS stream/analytics calls never reload 100k rows from SQLite.
 */
export function patchCompactCardCacheAfterMutation(
  ctx: StoreContext,
  prevEntry: CompactCardsCacheEntry | null,
  cardId: string,
): CompactCardsCacheEntry | null {
  if (!prevEntry) return null;
  const freshRaw = ctx.queryGet<RawCompactCardRow>(
    `SELECT id, numeric_id, topic_id, note_id, kind, reps, lapses, state,
            stability, difficulty, scheduled_days, last_review_at, due_at,
            suspended, snoozed_until, created_at
     FROM cards WHERE id = ?`,
    cardId,
  );
  if (!freshRaw) return null;
  const fresh = mapRawCompactCard(freshRaw);
  const target = prevEntry.byId.get(cardId);
  if (!target) return null;
  Object.assign(target, fresh);
  ctx.compactCardsCache = {
    revision: ctx.cacheRevision(),
    list: prevEntry.list,
    byId: prevEntry.byId,
  };
  return ctx.compactCardsCache;
}

export async function listCardsWithLiveRecall(
  ctx: StoreContext,
  queryTimestampMs = Date.now(),
  cardIds?: string[],
): Promise<Card[]> {
  const rows = selectJoinedCards(ctx, cardIds);
  if (rows.length === 0) return [];

  let preds: Record<string, number> = {};
  const effectiveMode = ctx.engine.getEffectiveMode();
  if (effectiveMode !== 'fsrs-6') {
    const cacheable = cardIds === undefined;
    const cached =
      cacheable &&
      ctx.predictionCache &&
      ctx.predictionCache.epoch === ctx.predictionEpoch &&
      ctx.predictionCache.mode === effectiveMode &&
      Math.abs(ctx.predictionCache.timestampMs - queryTimestampMs) <= PREDICTION_CACHE_TTL_MS
        ? ctx.predictionCache
        : null;
    if (cached) {
      preds = cached.predictions;
    } else {
      const predRes = await ctx.engine.predictAll(
        queryTimestampMs,
        rows.map((r) => Number(r.numeric_id)),
      );
      preds = predRes.predictions;
      if (cacheable) {
        ctx.predictionCache = {
          epoch: ctx.predictionEpoch,
          mode: effectiveMode,
          timestampMs: queryTimestampMs,
          predictions: preds,
        };
      }
    }
  }

  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;
  const isFsrsOnly = effectiveMode === 'fsrs-6';
  const out = new Array<Card>(rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    let fsrsR: number | null = null;
    if (r.reps && Number(r.reps) > 0 && r.stability && r.last_review_at) {
      const s = Number(r.stability);
      if (s > 0) {
        const dt = (queryTimestampMs - Number(r.last_review_at)) * invDayMs;
        const val = kernel.forgettingCurve(s, dt > 0 ? dt : 0);
        if (Number.isFinite(val)) fsrsR = Math.round(val * 1e6) / 1e6;
      }
    }
    out[i] = mapJoinedCardRow(r, fsrsR, isFsrsOnly ? undefined : preds[String(r.numeric_id)]);
  }
  return out;
}
