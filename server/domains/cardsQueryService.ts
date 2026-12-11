import { computeMedianRtMs } from '../../shared/cognitiveScheduler.ts';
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
  type TopicPriorityRow,
} from '../db/rows.ts';
import { getFsrsKernel } from '../scheduler/fsrsAdapter.ts';
import { disperseReviewQueueFast, orderForCognitiveFlowFast } from './cognitiveFlowFast.ts';

const CARD_JSON_BATCH_SIZE = Math.max(SQL_IN_CHUNK_SIZE, 1000);
const SQL_JOINED_CARDS_BY_JSON_IDS = `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
        t.reference AS topic_reference
 FROM cards c
 LEFT JOIN topics t ON t.id = c.topic_id
 LEFT JOIN notes n ON n.id = c.note_id
 WHERE c.id IN (SELECT value FROM json_each(?))
 ORDER BY c.created_at DESC`;
const SQL_JOINED_CARDS_BY_JSON_IDS_UNORDERED = `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
        t.reference AS topic_reference
 FROM cards c
 LEFT JOIN topics t ON t.id = c.topic_id
 LEFT JOIN notes n ON n.id = c.note_id
 WHERE c.id IN (SELECT value FROM json_each(?))`;
const SQL_JOINED_CARDS_ALL = `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
        t.reference AS topic_reference
 FROM cards c
 LEFT JOIN topics t ON t.id = c.topic_id
 LEFT JOIN notes n ON n.id = c.note_id
 ORDER BY c.created_at DESC`;
const SQL_JOINED_CARD_ONE = `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
        t.reference AS topic_reference
 FROM cards c
 LEFT JOIN topics t ON t.id = c.topic_id
 LEFT JOIN notes n ON n.id = c.note_id
 WHERE c.id = ?`;
const SQL_COMPACT_CARDS_ALL = `SELECT id, numeric_id, topic_id, note_id, kind, reps, lapses, state,
        stability, difficulty, scheduled_days, last_review_at, due_at,
        suspended, snoozed_until, created_at
 FROM cards`;
const SQL_COMPACT_CARD_ONE = `SELECT id, numeric_id, topic_id, note_id, kind, reps, lapses, state,
        stability, difficulty, scheduled_days, last_review_at, due_at,
        suspended, snoozed_until, created_at
 FROM cards WHERE id = ?`;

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

export function sortDueCardsForCognitiveFlow(input: {
  urgentCards: ReadonlyArray<Card>;
  unseenCards: ReadonlyArray<Card>;
  includeUnseen: boolean;
  targetRetention: number;
  topicPriorityMap?: ReadonlyMap<string, number>;
  queryTimestampMs: number;
  resultLimit?: number;
}): Card[] {
  const {
    urgentCards,
    unseenCards,
    includeUnseen,
    targetRetention,
    topicPriorityMap,
    queryTimestampMs,
    resultLimit,
  } = input;

  const MAX_FULL_DISPERSE = 600;
  const ACTIVE_HEAD_CAP = 240;
  const INTERLEAVED_WINDOW = 16;

  const hasResultLimit = resultLimit !== undefined && resultLimit > 0;
  const effectiveLimit = hasResultLimit ? Math.trunc(resultLimit) : undefined;
  const useUnseen = includeUnseen && unseenCards.length > 0;

  const optimizeSeen = (list: ReadonlyArray<Card>, maxOutput?: number): Card[] => {
    if (list.length <= 1) return [...list];
    if (list.length <= MAX_FULL_DISPERSE) {
      return orderForCognitiveFlowFast(list, {
        targetRetention,
        topicPriorityById: topicPriorityMap,
        nowMs: queryTimestampMs,
        maxOutput,
      });
    }
    const head = orderForCognitiveFlowFast(list.slice(0, ACTIVE_HEAD_CAP), {
      targetRetention,
      topicPriorityById: topicPriorityMap,
      nowMs: queryTimestampMs,
      maxOutput: maxOutput !== undefined && maxOutput <= ACTIVE_HEAD_CAP ? maxOutput : undefined,
    });
    if (maxOutput !== undefined && maxOutput <= ACTIVE_HEAD_CAP) {
      return head;
    }
    return [...head, ...list.slice(ACTIVE_HEAD_CAP)];
  };

  if (!useUnseen) {
    return optimizeSeen(urgentCards, effectiveLimit);
  }

  if (urgentCards.length === 0) {
    if (unseenCards.length <= MAX_FULL_DISPERSE) {
      return disperseReviewQueueFast(unseenCards, { maxOutput: effectiveLimit });
    }
    if (effectiveLimit !== undefined && effectiveLimit <= ACTIVE_HEAD_CAP) {
      return disperseReviewQueueFast(unseenCards.slice(0, ACTIVE_HEAD_CAP), {
        maxOutput: effectiveLimit,
      });
    }
    return [
      ...disperseReviewQueueFast(unseenCards.slice(0, ACTIVE_HEAD_CAP)),
      ...unseenCards.slice(ACTIVE_HEAD_CAP),
    ];
  }

  const totalUrgent = urgentCards.length;
  const totalUnseen = unseenCards.length;
  const totalInterleaved = totalUrgent + totalUnseen;
  const warmupCount = totalUrgent >= 4 ? Math.min(2, totalUrgent) : 0;
  const headLimit =
    totalInterleaved <= MAX_FULL_DISPERSE ? totalInterleaved : ACTIVE_HEAD_CAP;

  let urgentNeeded: number | undefined;
  let unseenNeeded: number | undefined;
  let finalDisperseLimit: number | undefined;

  if (effectiveLimit !== undefined && effectiveLimit <= headLimit) {
    if (effectiveLimit <= warmupCount) {
      const topUrgent = optimizeSeen(urgentCards, warmupCount);
      return topUrgent.slice(0, effectiveLimit);
    }
    const targetTail = Math.min(headLimit - warmupCount, effectiveLimit - warmupCount);
    finalDisperseLimit = targetTail;
    const neededInterleaved = Math.min(
      headLimit,
      warmupCount + targetTail + INTERLEAVED_WINDOW - 1,
    );
    const scheduledUnseen = Math.floor(neededInterleaved / 4);
    unseenNeeded = Math.min(totalUnseen, Math.max(scheduledUnseen, neededInterleaved - totalUrgent));
    urgentNeeded = Math.min(
      totalUrgent,
      Math.max(neededInterleaved - scheduledUnseen, neededInterleaved - totalUnseen),
    );
  }

  const orderedUrgent = optimizeSeen(urgentCards, urgentNeeded);
  const orderedUnseen =
    unseenCards.length <= MAX_FULL_DISPERSE
      ? disperseReviewQueueFast(unseenCards, { maxOutput: unseenNeeded })
      : unseenNeeded !== undefined && unseenNeeded <= ACTIVE_HEAD_CAP
        ? disperseReviewQueueFast(unseenCards.slice(0, ACTIVE_HEAD_CAP), { maxOutput: unseenNeeded })
        : [
            ...disperseReviewQueueFast(unseenCards.slice(0, ACTIVE_HEAD_CAP)),
            ...unseenCards.slice(ACTIVE_HEAD_CAP),
          ];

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

  const effectiveHeadLimit = Math.min(headLimit, interleaved.length);
  if (effectiveHeadLimit <= warmupCount + 1) {
    return effectiveLimit !== undefined ? interleaved.slice(0, effectiveLimit) : interleaved;
  }

  const warmups = interleaved.slice(0, warmupCount);
  const dispersedHead = disperseReviewQueueFast(interleaved.slice(warmupCount, effectiveHeadLimit), {
    minGap: 3,
    windowSize: INTERLEAVED_WINDOW,
    seedHistory: warmups,
    maxOutput: finalDisperseLimit,
  });

  if (finalDisperseLimit !== undefined) {
    return [...warmups, ...dispersedHead];
  }

  return effectiveHeadLimit < interleaved.length
    ? [...warmups, ...dispersedHead, ...interleaved.slice(effectiveHeadLimit)]
    : [...warmups, ...dispersedHead];
}

function buildJoinedByIdMap(rows: ReadonlyArray<JoinedCardRow>): Map<string, JoinedCardRow> {
  const byId = new Map<string, JoinedCardRow>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    byId.set(String(row.id), row);
  }
  return byId;
}

export function selectJoinedCards(ctx: StoreContext, cardIds?: string[]): JoinedCardRow[] {
  const revision = ctx.cacheRevision();
  if (cardIds !== undefined) {
    if (cardIds.length === 0) return [];
    const uniqueIds = Array.from(new Set(cardIds));

    if (ctx.joinedCardsCache && ctx.joinedCardsCache.revision === revision) {
      const byId = ctx.joinedCardsCache.byId ?? buildJoinedByIdMap(ctx.joinedCardsCache.rows);
      ctx.joinedCardsCache.byId = byId;
      const hitRows: JoinedCardRow[] = [];
      for (let i = 0; i < uniqueIds.length; i += 1) {
        const hit = byId.get(uniqueIds[i]!);
        if (hit) hitRows.push(hit);
      }
      if (hitRows.length > 1) {
        hitRows.sort((a, b) => Number(b.created_at) - Number(a.created_at));
      }
      return hitRows;
    }

    if (uniqueIds.length === 1) {
      const one = ctx.queryGet<JoinedCardRow>(SQL_JOINED_CARD_ONE, uniqueIds[0]!);
      return one ? [one] : [];
    }

    const collected: JoinedCardRow[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += CARD_JSON_BATCH_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + CARD_JSON_BATCH_SIZE);
      const chunkRows = ctx.queryAll<JoinedCardRow>(
        SQL_JOINED_CARDS_BY_JSON_IDS,
        JSON.stringify(chunk),
      );
      collected.push(...chunkRows);
    }
    if (uniqueIds.length > CARD_JSON_BATCH_SIZE) {
      collected.sort((a, b) => Number(b.created_at) - Number(a.created_at));
    }
    return collected;
  }

  if (ctx.joinedCardsCache && ctx.joinedCardsCache.revision === revision) {
    return ctx.joinedCardsCache.rows;
  }

  const rows = ctx.queryAll<JoinedCardRow>(SQL_JOINED_CARDS_ALL);
  ctx.joinedCardsCache = { revision, rows, byId: buildJoinedByIdMap(rows) };
  return rows;
}

export function patchJoinedCardCacheAfterMutation(
  ctx: StoreContext,
  prevRows: JoinedCardRow[] | null,
  cardId: string,
): JoinedCardRow[] | null {
  if (!prevRows) return null;
  const fresh = ctx.queryGet<JoinedCardRow>(SQL_JOINED_CARD_ONE, cardId);
  if (!fresh) return null;
  const idx = prevRows.findIndex((r) => String(r.id) === cardId);
  if (idx < 0) return null;
  prevRows[idx] = fresh;
  const byId = ctx.joinedCardsCache?.byId;
  if (byId) {
    byId.set(cardId, fresh);
  }
  ctx.joinedCardsCache = {
    revision: ctx.cacheRevision(),
    rows: prevRows,
    byId: byId ?? buildJoinedByIdMap(prevRows),
  };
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

export function selectTopicPriorityMap(
  ctx: StoreContext,
  revisionOverride?: string,
): ReadonlyMap<string, number> {
  const revision = revisionOverride ?? ctx.cacheRevision();
  if (ctx.topicPriorityCache && ctx.topicPriorityCache.revision === revision) {
    return ctx.topicPriorityCache.map;
  }
  const map = new Map<string, number>();
  const rows = ctx.queryAll<TopicPriorityRow>('SELECT id, priority FROM topics');
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    map.set(String(row.id), Number(row.priority));
  }
  ctx.topicPriorityCache = { revision, map };
  return map;
}

export function selectJoinedCardsByIdMap(
  ctx: StoreContext,
  cardIds: ReadonlyArray<string>,
  revisionOverride?: string,
): ReadonlyMap<string, JoinedCardRow> {
  if (cardIds.length === 0) return new Map<string, JoinedCardRow>();
  const revision = revisionOverride ?? ctx.cacheRevision();
  if (ctx.joinedCardsCache && ctx.joinedCardsCache.revision === revision) {
    const byId = ctx.joinedCardsCache.byId ?? buildJoinedByIdMap(ctx.joinedCardsCache.rows);
    ctx.joinedCardsCache.byId = byId;
    return byId;
  }
  const byId = new Map<string, JoinedCardRow>();
  if (cardIds.length === 1) {
    const one = ctx.queryGet<JoinedCardRow>(SQL_JOINED_CARD_ONE, cardIds[0]!);
    if (one) byId.set(String(one.id), one);
    return byId;
  }
  for (let offset = 0; offset < cardIds.length; offset += CARD_JSON_BATCH_SIZE) {
    const chunk = cardIds.slice(offset, offset + CARD_JSON_BATCH_SIZE);
    const chunkRows = ctx.queryAll<JoinedCardRow>(
      SQL_JOINED_CARDS_BY_JSON_IDS_UNORDERED,
      JSON.stringify(chunk),
    );
    for (let i = 0; i < chunkRows.length; i += 1) {
      const row = chunkRows[i]!;
      byId.set(String(row.id), row);
    }
  }
  return byId;
}

export function selectCompactCards(ctx: StoreContext, revisionOverride?: string): CompactCardMeta[] {
  const revision = revisionOverride ?? ctx.cacheRevision();
  if (ctx.compactCardsCache && ctx.compactCardsCache.revision === revision) {
    return ctx.compactCardsCache.list;
  }

  const rows = ctx.queryAll<RawCompactCardRow>(SQL_COMPACT_CARDS_ALL);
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

export function patchCompactCardCacheAfterMutation(
  ctx: StoreContext,
  prevEntry: CompactCardsCacheEntry | null,
  cardId: string,
): CompactCardsCacheEntry | null {
  if (!prevEntry) return null;
  const freshRaw = ctx.queryGet<RawCompactCardRow>(SQL_COMPACT_CARD_ONE, cardId);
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
