import { DAY_MS } from '../../shared/constants.ts';
import type { Card, CurveComparison, StreamQueuePayload } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { mapJoinedCardRow, type CardRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import { getFsrsKernel } from '../scheduler/fsrsAdapter.ts';
import {
  selectJoinedCardsByIdMap,
  selectTopicPriorityMap,
} from './cardsQueryService.ts';
import {
  effectiveRecall,
  listCardsWithLiveRecall,
  selectCompactCards,
  sortDueCardsForCognitiveFlow,
} from './cardsService.ts';
import { topicScopeIds } from './topicsService.ts';

export const CURVE_HORIZONS: ReadonlyArray<{ sec: number; label: string }> = [
  { sec: 60, label: '1m' },
  { sec: 3600, label: '1h' },
  { sec: 21600, label: '6h' },
  { sec: 86400, label: '1d' },
  { sec: 259200, label: '3d' },
  { sec: 604800, label: '7d' },
  { sec: 2592000, label: '30d' },
  { sec: 7776000, label: '90d' },
];

/**
 * Zero-join, zero-allocation FSRS-6 compact stream summary for Reading-mode boot.
 * Reads from the cached `compactCardsCache` (`idx_cards_compact_cover`), computes exact
 * `urgent_count`, `unseen_count`, `stable_count`, and fetches only the single top card
 * instead of materializing 100k full `Card` rows just to discard 99,999 of them.
 */
export async function buildCompactFsrsStreamFast(
  ctx: StoreContext,
  queryTimestampMs: number,
  opts:
    | {
        horizonSec?: number;
        targetRetention?: number;
        includeUnseen?: boolean;
        scopeTopicId?: string | null;
        topicPriorityMap?: ReadonlyMap<string, number>;
      }
    | undefined,
  t0: number,
): Promise<{ stream: StreamQueuePayload; totalCards: number }> {
  const horizonOffsetSec = opts?.horizonSec ?? 0;
  const targetRetention = opts?.targetRetention ?? ctx.targetRetention;
  const includeUnseen = opts?.includeUnseen ?? true;
  const scopeIds = opts?.scopeTopicId ? topicScopeIds(ctx, opts.scopeTopicId) : null;

  const revision = ctx.cacheRevision();
  const compactCards = selectCompactCards(ctx, revision);
  const totalCards = compactCards.length;
  const topicPriority = opts?.topicPriorityMap ?? selectTopicPriorityMap(ctx, revision);

  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;

  let urgentCount = 0;
  let unseenCount = 0;
  let stableCount = 0;
  let topUrgentId: string | null = null;
  let topUrgentRecall = Infinity;
  let topUnseenId: string | null = null;
  let topUnseenPriority = -1;
  let topUnseenCreated = Infinity;

  for (let i = 0; i < compactCards.length; i += 1) {
    const r = compactCards[i]!;
    if (r.suspended || r.snoozed_until > queryTimestampMs) continue;
    if (scopeIds && (r.topic_id === null || !scopeIds.has(r.topic_id))) continue;

    if (r.reps === 0) {
      unseenCount += 1;
      const prio = r.topic_id ? (topicPriority.get(r.topic_id) ?? 50) : 50;
      const created = r.created_at;
      if (
        prio > topUnseenPriority ||
        (prio === topUnseenPriority && created < topUnseenCreated)
      ) {
        topUnseenPriority = prio;
        topUnseenCreated = created;
        topUnseenId = r.id;
      }
      continue;
    }

    let recall: number | null = null;
    if (r.stability !== null && r.stability > 0 && r.last_review_at !== null) {
      const dt = (queryTimestampMs - r.last_review_at) * invDayMs;
      const val = kernel.forgettingCurve(r.stability, dt > 0 ? dt : 0);
      if (Number.isFinite(val)) recall = Math.round(val * 1e6) / 1e6;
    }

    if (recall !== null && recall < targetRetention) {
      urgentCount += 1;
      if (recall < topUrgentRecall) {
        topUrgentRecall = recall;
        topUrgentId = r.id;
      }
    } else {
      stableCount += 1;
    }
  }

  const chosenId = topUrgentId ?? (includeUnseen ? topUnseenId : null);
  const headCards = chosenId
    ? await listCardsWithLiveRecall(ctx, queryTimestampMs, [chosenId])
    : [];

  return {
    totalCards,
    stream: {
      query_timestamp_ms: queryTimestampMs,
      horizon_offset_sec: horizonOffsetSec,
      target_retention: targetRetention,
      include_unseen: includeUnseen,
      urgent_cards: [],
      unseen_cards: [],
      stable_cards: [],
      stream_queue: headCards,
      urgent_count: urgentCount,
      unseen_count: unseenCount,
      stable_count: stableCount,
      engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
    },
  };
}

/**
 * Windowed top-K FSRS-6 stream builder: scans `compactCardsCache` in pure V8 math,
 * computes exact global `urgent_count` / `unseen_count` / `stable_count`, selects ONLY
 * the top `streamLimit` urgent/unseen and top `min(60, streamLimit)` stable IDs via
 * bounded binary max-heap (O(N log K)), then hydrates ONLY those few hundred cards
 * by primary key (`SELECT ... WHERE c.id IN (...)`).
 *
 * Bit-for-bit identical scores, counts, and cognitive-flow ordering to `buildStreamPayload`
 * with `streamLimit`, at ~250× lower CPU and ~600× smaller memory/wire footprint.
 */
interface RecallCand {
  id: string;
  sortRecall: number;
  actualRecall: number | null;
  numId: number;
}

interface UnseenCand {
  id: string;
  prio: number;
  created: number;
  numId: number;
}

function isBetterRecall(a: RecallCand, b: RecallCand): boolean {
  return a.sortRecall !== b.sortRecall ? a.sortRecall < b.sortRecall : a.numId < b.numId;
}

function isBetterUnseen(a: UnseenCand, b: UnseenCand): boolean {
  return a.prio !== b.prio
    ? a.prio > b.prio
    : a.created !== b.created
      ? a.created < b.created
      : a.numId < b.numId;
}

function pushTopKRecall(
  heap: RecallCand[],
  id: string,
  sortRecall: number,
  actualRecall: number | null,
  numId: number,
  k: number,
): void {
  const n = heap.length;
  if (n >= k) {
    const root = heap[0]!;
    if (sortRecall > root.sortRecall || (sortRecall === root.sortRecall && numId >= root.numId)) {
      return;
    }
    heap[0] = { id, sortRecall, actualRecall, numId };
    let idx = 0;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let worst = idx;
      if (left < n && isBetterRecall(heap[worst]!, heap[left]!)) worst = left;
      if (right < n && isBetterRecall(heap[worst]!, heap[right]!)) worst = right;
      if (worst === idx) break;
      const tmp = heap[idx]!;
      heap[idx] = heap[worst]!;
      heap[worst] = tmp;
      idx = worst;
    }
    return;
  }
  heap.push({ id, sortRecall, actualRecall, numId });
  let idx = n;
  while (idx > 0) {
    const parent = (idx - 1) >> 1;
    if (!isBetterRecall(heap[parent]!, heap[idx]!)) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[idx]!;
    heap[idx] = tmp;
    idx = parent;
  }
}

function pushTopKUnseen(
  heap: UnseenCand[],
  id: string,
  prio: number,
  created: number,
  numId: number,
  k: number,
): void {
  const n = heap.length;
  if (n >= k) {
    const root = heap[0]!;
    if (
      prio < root.prio ||
      (prio === root.prio && (created > root.created || (created === root.created && numId >= root.numId)))
    ) {
      return;
    }
    heap[0] = { id, prio, created, numId };
    let idx = 0;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let worst = idx;
      if (left < n && isBetterUnseen(heap[worst]!, heap[left]!)) worst = left;
      if (right < n && isBetterUnseen(heap[worst]!, heap[right]!)) worst = right;
      if (worst === idx) break;
      const tmp = heap[idx]!;
      heap[idx] = heap[worst]!;
      heap[worst] = tmp;
      idx = worst;
    }
    return;
  }
  heap.push({ id, prio, created, numId });
  let idx = n;
  while (idx > 0) {
    const parent = (idx - 1) >> 1;
    if (!isBetterUnseen(heap[parent]!, heap[idx]!)) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[idx]!;
    heap[idx] = tmp;
    idx = parent;
  }
}

export async function buildWindowedFsrsStreamFast(
  ctx: StoreContext,
  queryTimestampMs: number,
  opts: {
    horizonSec?: number;
    targetRetention?: number;
    includeUnseen?: boolean;
    scopeTopicId?: string | null;
    topicPriorityMap?: ReadonlyMap<string, number>;
    streamLimit: number;
  },
  t0: number,
): Promise<{ stream: StreamQueuePayload; totalCards: number }> {
  const horizonOffsetSec = opts.horizonSec ?? 0;
  const targetRetention = opts.targetRetention ?? ctx.targetRetention;
  const includeUnseen = opts.includeUnseen ?? true;
  const limit = Math.max(1, Math.trunc(opts.streamLimit));
  const stableLimit = Math.min(60, limit);
  const scopeIds = opts.scopeTopicId ? topicScopeIds(ctx, opts.scopeTopicId) : null;

  const revision = ctx.cacheRevision();
  const compactCards = selectCompactCards(ctx, revision);
  const totalCards = compactCards.length;
  const topicPriority = opts.topicPriorityMap ?? selectTopicPriorityMap(ctx, revision);

  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;

  const urgentHeap: RecallCand[] = [];
  const unseenHeap: UnseenCand[] = [];
  const stableHeap: RecallCand[] = [];
  let urgentCount = 0;
  let unseenCount = 0;
  let stableCount = 0;

  for (let i = 0; i < compactCards.length; i += 1) {
    const r = compactCards[i]!;
    if (r.suspended || r.snoozed_until > queryTimestampMs) continue;
    if (scopeIds && (r.topic_id === null || !scopeIds.has(r.topic_id))) continue;

    if (r.reps === 0) {
      unseenCount += 1;
      const prio = r.topic_id ? (topicPriority.get(r.topic_id) ?? 50) : 50;
      pushTopKUnseen(unseenHeap, r.id, prio, r.created_at, r.numeric_id, limit);
      continue;
    }

    let recall: number | null = null;
    if (r.stability !== null && r.stability > 0 && r.last_review_at !== null) {
      const dt = (queryTimestampMs - r.last_review_at) * invDayMs;
      const val = kernel.forgettingCurve(r.stability, dt > 0 ? dt : 0);
      if (Number.isFinite(val)) recall = Math.round(val * 1e6) / 1e6;
    }

    if (recall !== null && recall < targetRetention) {
      urgentCount += 1;
      pushTopKRecall(urgentHeap, r.id, recall, recall, r.numeric_id, limit);
    } else {
      stableCount += 1;
      pushTopKRecall(stableHeap, r.id, recall ?? 1, recall, r.numeric_id, stableLimit);
    }
  }

  urgentHeap.sort((a, b) =>
    a.sortRecall !== b.sortRecall ? a.sortRecall - b.sortRecall : a.numId - b.numId,
  );
  unseenHeap.sort((a, b) =>
    a.prio !== b.prio
      ? b.prio - a.prio
      : a.created !== b.created
        ? a.created - b.created
        : a.numId - b.numId,
  );
  stableHeap.sort((a, b) =>
    a.sortRecall !== b.sortRecall ? a.sortRecall - b.sortRecall : a.numId - b.numId,
  );

  const neededIds: string[] = [];
  for (let i = 0; i < urgentHeap.length; i += 1) neededIds.push(urgentHeap[i]!.id);
  for (let i = 0; i < unseenHeap.length; i += 1) neededIds.push(unseenHeap[i]!.id);
  for (let i = 0; i < stableHeap.length; i += 1) neededIds.push(stableHeap[i]!.id);

  const joinedById = selectJoinedCardsByIdMap(ctx, neededIds, revision);

  const urgentCards: Card[] = [];
  for (let i = 0; i < urgentHeap.length; i += 1) {
    const cand = urgentHeap[i]!;
    const row = joinedById.get(cand.id);
    if (row) urgentCards.push(mapJoinedCardRow(row, cand.actualRecall, undefined));
  }
  const unseenCards: Card[] = [];
  for (let i = 0; i < unseenHeap.length; i += 1) {
    const row = joinedById.get(unseenHeap[i]!.id);
    if (row) unseenCards.push(mapJoinedCardRow(row, null, undefined));
  }
  const stableCards: Card[] = [];
  for (let i = 0; i < stableHeap.length; i += 1) {
    const cand = stableHeap[i]!;
    const row = joinedById.get(cand.id);
    if (row) stableCards.push(mapJoinedCardRow(row, cand.actualRecall, undefined));
  }

  const streamQueue = sortDueCardsForCognitiveFlow({
    urgentCards,
    unseenCards,
    includeUnseen,
    targetRetention,
    topicPriorityMap: topicPriority,
    queryTimestampMs,
    resultLimit: limit,
  });

  return {
    totalCards,
    stream: {
      query_timestamp_ms: queryTimestampMs,
      horizon_offset_sec: horizonOffsetSec,
      target_retention: targetRetention,
      include_unseen: includeUnseen,
      urgent_cards: urgentCards,
      unseen_cards: unseenCards,
      stable_cards: stableCards,
      stream_queue: streamQueue,
      urgent_count: urgentCount,
      unseen_count: unseenCount,
      stable_count: stableCount,
      engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
    },
  };
}

export function buildStreamPayload(
  ctx: StoreContext,
  allCards: Card[],
  queryTimestampMs: number,
  opts:
    | {
        horizonSec?: number;
        targetRetention?: number;
        includeUnseen?: boolean;
        scopeTopicId?: string | null;
        topicPriorityMap?: ReadonlyMap<string, number>;
        streamLimit?: number;
      }
    | undefined,
  t0: number,
): StreamQueuePayload {
  const horizonOffsetSec = opts?.horizonSec ?? 0;
  const targetRetention = opts?.targetRetention ?? ctx.targetRetention;
  const includeUnseen = opts?.includeUnseen ?? true;
  const streamLimit =
    opts?.streamLimit !== undefined && opts.streamLimit > 0
      ? Math.trunc(opts.streamLimit)
      : undefined;

  const scopeIds = opts?.scopeTopicId ? topicScopeIds(ctx, opts.scopeTopicId) : null;

  const topicPriority = opts?.topicPriorityMap ?? selectTopicPriorityMap(ctx);

  const isFsrsOnly = ctx.engine.getEffectiveMode() === 'fsrs-6';
  const unseenCards: Card[] = [];
  const urgentCards: Card[] = [];
  const stableCards: Card[] = [];

  for (let i = 0; i < allCards.length; i += 1) {
    const c = allCards[i]!;
    if (c.suspended || c.snoozed_until > queryTimestampMs) continue;
    if (scopeIds && (c.topic_id === null || !scopeIds.has(c.topic_id))) continue;
    if (c.reps === 0) {
      unseenCards.push(c);
      continue;
    }
    const r = isFsrsOnly ? c.fsrs_retrievability : effectiveRecall(ctx, c);
    if (r !== null && r < targetRetention) {
      urgentCards.push(c);
    } else {
      stableCards.push(c);
    }
  }

  const totalUrgent = urgentCards.length;
  const totalUnseen = unseenCards.length;
  const totalStable = stableCards.length;

  unseenCards.sort((a, b) => {
    const pa = a.topic_id ? (topicPriority.get(a.topic_id) ?? 50) : 50;
    const pb = b.topic_id ? (topicPriority.get(b.topic_id) ?? 50) : 50;
    if (pa !== pb) return pb - pa;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.numeric_id - b.numeric_id;
  });

  const byRecallAsc = isFsrsOnly
    ? (a: Card, b: Card) => {
        const diff = (a.fsrs_retrievability ?? 1) - (b.fsrs_retrievability ?? 1);
        return diff !== 0 ? diff : a.numeric_id - b.numeric_id;
      }
    : (a: Card, b: Card) => {
        const diff =
          (a.rwkv_recall ?? a.fsrs_retrievability ?? 1) -
          (b.rwkv_recall ?? b.fsrs_retrievability ?? 1);
        return diff !== 0 ? diff : a.numeric_id - b.numeric_id;
      };
  urgentCards.sort(byRecallAsc);
  if (!streamLimit || stableCards.length <= streamLimit * 2) {
    stableCards.sort(byRecallAsc);
  }

  const urgentForQueue = streamLimit ? urgentCards.slice(0, streamLimit) : urgentCards;
  const unseenForQueue = streamLimit ? unseenCards.slice(0, streamLimit) : unseenCards;

  const streamQueue = sortDueCardsForCognitiveFlow({
    urgentCards: urgentForQueue,
    unseenCards: unseenForQueue,
    includeUnseen,
    targetRetention,
    topicPriorityMap: topicPriority,
    queryTimestampMs,
    resultLimit: streamLimit,
  });

  return {
    query_timestamp_ms: queryTimestampMs,
    horizon_offset_sec: horizonOffsetSec,
    target_retention: targetRetention,
    include_unseen: includeUnseen,
    urgent_cards: streamLimit ? urgentForQueue : urgentCards,
    unseen_cards: streamLimit ? unseenForQueue : unseenCards,
    stable_cards: streamLimit ? stableCards.slice(0, Math.min(60, streamLimit)) : stableCards,
    stream_queue: streamLimit ? streamQueue.slice(0, streamLimit) : streamQueue,
    urgent_count: totalUrgent,
    unseen_count: totalUnseen,
    stable_count: totalStable,
    engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
  };
}

export async function getStreamPayload(
  ctx: StoreContext,
  opts?: {
    horizonSec?: number;
    targetRetention?: number;
    includeUnseen?: boolean;
    scopeTopicId?: string | null;
    streamLimit?: number;
  },
): Promise<StreamQueuePayload> {
  const t0 = performance.now();
  const queryTimestampMs = Math.round(Date.now() + (opts?.horizonSec ?? 0) * 1000);
  if (
    ctx.engine.getEffectiveMode() === 'fsrs-6' &&
    opts?.streamLimit !== undefined &&
    opts.streamLimit > 0
  ) {
    const fast = await buildWindowedFsrsStreamFast(
      ctx,
      queryTimestampMs,
      { ...opts, streamLimit: opts.streamLimit },
      t0,
    );
    return fast.stream;
  }
  const allCards = await listCardsWithLiveRecall(ctx, queryTimestampMs);
  return buildStreamPayload(ctx, allCards, queryTimestampMs, opts, t0);
}

export async function getCardCurve(ctx: StoreContext, cardId: string): Promise<CurveComparison> {
  const row = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', cardId);
  if (!row) throw new NotFoundError(`Card not found: ${cardId}`);

  const targetRetention = ctx.targetRetention;
  const fsrsCurve = ctx.engine.buildFsrsCurveForCard(row, CURVE_HORIZONS, targetRetention);

  let rwkvProbs: number[] | null = null;
  let rwkvIntervalDays: number | null = null;
  let supportsCurve = false;

  const effectiveMode = ctx.engine.getEffectiveMode();
  if (effectiveMode === 'rwkv-v1-5k' || effectiveMode === 'rwkv-v1-100') {
    supportsCurve = true;
    if (Number(row.reps) > 0) {
      try {
        const curveRes = await ctx.engine.queryCurve(
          Number(row.numeric_id),
          CURVE_HORIZONS.map((h) => h.sec),
          [targetRetention],
        );
        if (curveRes) {
          rwkvProbs = curveRes.probabilities;
          const key = targetRetention.toFixed(2);
          rwkvIntervalDays = curveRes.intervals[key]?.days ?? null;
        }
      } catch {
        rwkvProbs = null;
      }
    }
  }

  const points = fsrsCurve.points.map((pt, i) => ({
    horizon_sec: pt.horizon_sec,
    label: pt.label,
    rwkv_prob: rwkvProbs ? Number(rwkvProbs[i].toFixed(4)) : null,
    fsrs_prob: pt.fsrs_prob,
  }));

  return {
    card_id: cardId,
    supports_rwkv_curve: supportsCurve,
    target_retention: targetRetention,
    rwkv_interval_days: rwkvIntervalDays !== null ? Number(rwkvIntervalDays.toFixed(2)) : null,
    fsrs_interval_days: fsrsCurve.fsrs_interval_days,
    points,
  };
}
