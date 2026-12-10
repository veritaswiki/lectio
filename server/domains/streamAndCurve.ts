import { DAY_MS } from '../../shared/constants.ts';
import type { Card, CurveComparison, StreamQueuePayload } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow, TopicPriorityRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import { getFsrsKernel } from '../scheduler/fsrsAdapter.ts';
import {
  effectiveRecall,
  listCardsWithLiveRecall,
  selectCompactCards,
  sortDueCardsForCognitiveFlow,
} from './cardsService.ts';
import {
  compareRecallAsc,
  compareUnseenAsc,
  isBetterRecall,
  isBetterUnseen,
  pushTopK,
} from './streamTopKHeap.ts';
import type { RecallCand, UnseenCand } from './streamTopKHeap.ts';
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

interface StreamBaseOptions {
  horizonSec?: number;
  targetRetention?: number;
  includeUnseen?: boolean;
  scopeTopicId?: string | null;
  topicPriorityMap?: ReadonlyMap<string, number>;
}

function resolveStreamContext(ctx: StoreContext, opts: StreamBaseOptions | undefined) {
  let topicPriority = opts?.topicPriorityMap;
  if (!topicPriority) {
    const map = new Map<string, number>();
    for (const row of ctx.queryAll<TopicPriorityRow>('SELECT id, priority FROM topics')) {
      map.set(String(row.id), Number(row.priority));
    }
    topicPriority = map;
  }
  return {
    horizonOffsetSec: opts?.horizonSec ?? 0,
    targetRetention: opts?.targetRetention ?? ctx.targetRetention,
    includeUnseen: opts?.includeUnseen ?? true,
    scopeIds: opts?.scopeTopicId ? topicScopeIds(ctx, opts.scopeTopicId) : null,
    topicPriority,
  };
}

function computeCompactRecall(
  kernel: { forgettingCurve(stability: number, elapsedDays: number): number },
  invDayMs: number,
  r: { stability: number | null; last_review_at: number | null },
  queryTimestampMs: number,
): number | null {
  if (r.stability === null || r.stability <= 0 || r.last_review_at === null) return null;
  const dt = (queryTimestampMs - r.last_review_at) * invDayMs;
  const val = kernel.forgettingCurve(r.stability, dt > 0 ? dt : 0);
  return Number.isFinite(val) ? Math.round(val * 1e6) / 1e6 : null;
}

function sanitizeOptionalLimit(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  const truncated = Math.trunc(value);
  return truncated > 0 ? truncated : undefined;
}

function hydrateById<T extends { id: string }>(
  items: readonly T[],
  byId: ReadonlyMap<string, Card>,
): Card[] {
  const out: Card[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const card = byId.get(items[i]!.id);
    if (card) out.push(card);
  }
  return out;
}

export async function buildCompactFsrsStreamFast(
  ctx: StoreContext,
  queryTimestampMs: number,
  opts: StreamBaseOptions | undefined,
  t0: number,
): Promise<{ stream: StreamQueuePayload; totalCards: number }> {
  const { horizonOffsetSec, targetRetention, includeUnseen, scopeIds, topicPriority } =
    resolveStreamContext(ctx, opts);
  const compactCards = selectCompactCards(ctx);
  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;

  let urgent = 0;
  let unseen = 0;
  let stable = 0;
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
      unseen += 1;
      const prio = r.topic_id ? (topicPriority.get(r.topic_id) ?? 50) : 50;
      if (prio > topUnseenPriority || (prio === topUnseenPriority && r.created_at < topUnseenCreated)) {
        topUnseenPriority = prio;
        topUnseenCreated = r.created_at;
        topUnseenId = r.id;
      }
      continue;
    }
    const recall = computeCompactRecall(kernel, invDayMs, r, queryTimestampMs);
    if (recall !== null && recall < targetRetention) {
      urgent += 1;
      if (recall < topUrgentRecall) {
        topUrgentRecall = recall;
        topUrgentId = r.id;
      }
    } else {
      stable += 1;
    }
  }

  const chosenId = topUrgentId ?? (includeUnseen ? topUnseenId : null);
  const headCards = chosenId ? await listCardsWithLiveRecall(ctx, queryTimestampMs, [chosenId]) : [];
  return {
    totalCards: compactCards.length,
    stream: {
      query_timestamp_ms: queryTimestampMs,
      horizon_offset_sec: horizonOffsetSec,
      target_retention: targetRetention,
      include_unseen: includeUnseen,
      urgent_cards: [],
      unseen_cards: [],
      stable_cards: [],
      stream_queue: headCards,
      urgent_count: urgent,
      unseen_count: unseen,
      stable_count: stable,
      engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
    },
  };
}

export async function buildWindowedFsrsStreamFast(
  ctx: StoreContext,
  queryTimestampMs: number,
  opts: StreamBaseOptions & { streamLimit: number },
  t0: number,
): Promise<{ stream: StreamQueuePayload; totalCards: number }> {
  const { horizonOffsetSec, targetRetention, includeUnseen, scopeIds, topicPriority } =
    resolveStreamContext(ctx, opts);
  const limit = sanitizeOptionalLimit(opts.streamLimit) ?? 1;
  const stableLimit = Math.min(60, limit);
  const compactCards = selectCompactCards(ctx);
  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;

  const urgentHeap: RecallCand[] = [];
  const unseenHeap: UnseenCand[] = [];
  const stableHeap: RecallCand[] = [];
  let urgent = 0;
  let unseen = 0;
  let stable = 0;

  for (let i = 0; i < compactCards.length; i += 1) {
    const r = compactCards[i]!;
    if (r.suspended || r.snoozed_until > queryTimestampMs) continue;
    if (scopeIds && (r.topic_id === null || !scopeIds.has(r.topic_id))) continue;
    if (r.reps === 0) {
      unseen += 1;
      const prio = r.topic_id ? (topicPriority.get(r.topic_id) ?? 50) : 50;
      pushTopK(unseenHeap, { id: r.id, prio, created: r.created_at, numId: r.numeric_id }, limit, isBetterUnseen);
      continue;
    }
    const recall = computeCompactRecall(kernel, invDayMs, r, queryTimestampMs);
    if (recall !== null && recall < targetRetention) {
      urgent += 1;
      pushTopK(urgentHeap, { id: r.id, recall, numId: r.numeric_id }, limit, isBetterRecall);
    } else {
      stable += 1;
      pushTopK(stableHeap, { id: r.id, recall: recall ?? 1, numId: r.numeric_id }, stableLimit, isBetterRecall);
    }
  }

  urgentHeap.sort(compareRecallAsc);
  unseenHeap.sort(compareUnseenAsc);
  stableHeap.sort(compareRecallAsc);

  const neededIds = [
    ...urgentHeap.map((c) => c.id),
    ...unseenHeap.map((c) => c.id),
    ...stableHeap.map((c) => c.id),
  ];
  const hydrated = neededIds.length > 0 ? await listCardsWithLiveRecall(ctx, queryTimestampMs, neededIds) : [];
  const byId = new Map<string, Card>(hydrated.map((c) => [c.id, c]));
  const urgentCards = hydrateById(urgentHeap, byId);
  const unseenCards = hydrateById(unseenHeap, byId);
  const stableCards = hydrateById(stableHeap, byId);
  const streamQueue = sortDueCardsForCognitiveFlow({
    urgentCards,
    unseenCards,
    includeUnseen,
    targetRetention,
    topicPriorityMap: topicPriority,
    queryTimestampMs,
  }).slice(0, limit);

  return {
    totalCards: compactCards.length,
    stream: {
      query_timestamp_ms: queryTimestampMs,
      horizon_offset_sec: horizonOffsetSec,
      target_retention: targetRetention,
      include_unseen: includeUnseen,
      urgent_cards: urgentCards,
      unseen_cards: unseenCards,
      stable_cards: stableCards,
      stream_queue: streamQueue,
      urgent_count: urgent,
      unseen_count: unseen,
      stable_count: stable,
      engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
    },
  };
}

export function buildStreamPayload(
  ctx: StoreContext,
  allCards: Card[],
  queryTimestampMs: number,
  opts: (StreamBaseOptions & { streamLimit?: number }) | undefined,
  t0: number,
): StreamQueuePayload {
  const { horizonOffsetSec, targetRetention, includeUnseen, scopeIds, topicPriority } =
    resolveStreamContext(ctx, opts);
  const streamLimit = sanitizeOptionalLimit(opts?.streamLimit);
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
    if (r !== null && r < targetRetention) urgentCards.push(c);
    else stableCards.push(c);
  }

  unseenCards.sort((a, b) => {
    const pa = a.topic_id ? (topicPriority.get(a.topic_id) ?? 50) : 50;
    const pb = b.topic_id ? (topicPriority.get(b.topic_id) ?? 50) : 50;
    if (pa !== pb) return pb - pa;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.numeric_id - b.numeric_id;
  });

  const byRecallAsc = (a: Card, b: Card) => {
    const ra = isFsrsOnly ? (a.fsrs_retrievability ?? 1) : (a.rwkv_recall ?? a.fsrs_retrievability ?? 1);
    const rb = isFsrsOnly ? (b.fsrs_retrievability ?? 1) : (b.rwkv_recall ?? b.fsrs_retrievability ?? 1);
    return ra !== rb ? ra - rb : a.numeric_id - b.numeric_id;
  };
  urgentCards.sort(byRecallAsc);
  if (!streamLimit || stableCards.length <= streamLimit * 2) stableCards.sort(byRecallAsc);

  const urgentForQueue = streamLimit ? urgentCards.slice(0, streamLimit) : urgentCards;
  const unseenForQueue = streamLimit ? unseenCards.slice(0, streamLimit) : unseenCards;
  const streamQueue = sortDueCardsForCognitiveFlow({
    urgentCards: urgentForQueue,
    unseenCards: unseenForQueue,
    includeUnseen,
    targetRetention,
    topicPriorityMap: topicPriority,
    queryTimestampMs,
  });

  return {
    query_timestamp_ms: queryTimestampMs,
    horizon_offset_sec: horizonOffsetSec,
    target_retention: targetRetention,
    include_unseen: includeUnseen,
    urgent_cards: urgentForQueue,
    unseen_cards: unseenForQueue,
    stable_cards: streamLimit ? stableCards.slice(0, Math.min(60, streamLimit)) : stableCards,
    stream_queue: streamLimit ? streamQueue.slice(0, streamLimit) : streamQueue,
    urgent_count: urgentCards.length,
    unseen_count: unseenCards.length,
    stable_count: stableCards.length,
    engine_latency_ms: Number((performance.now() - t0).toFixed(2)),
  };
}

export async function getStreamPayload(
  ctx: StoreContext,
  opts?: StreamBaseOptions & { streamLimit?: number },
): Promise<StreamQueuePayload> {
  const t0 = performance.now();
  const queryTimestampMs = Math.round(Date.now() + (opts?.horizonSec ?? 0) * 1000);
  const limit = sanitizeOptionalLimit(opts?.streamLimit);
  if (ctx.engine.getEffectiveMode() === 'fsrs-6' && limit !== undefined) {
    return (await buildWindowedFsrsStreamFast(ctx, queryTimestampMs, { ...opts, streamLimit: limit }, t0)).stream;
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
  const effectiveMode = ctx.engine.getEffectiveMode();
  const supportsCurve = effectiveMode === 'rwkv-v1-5k' || effectiveMode === 'rwkv-v1-100';

  if (supportsCurve && Number(row.reps) > 0) {
    try {
      const curveRes = await ctx.engine.queryCurve(
        Number(row.numeric_id),
        CURVE_HORIZONS.map((h) => h.sec),
        [targetRetention],
      );
      if (curveRes) {
        rwkvProbs = curveRes.probabilities;
        rwkvIntervalDays = curveRes.intervals[targetRetention.toFixed(2)]?.days ?? null;
      }
    } catch {
      rwkvProbs = null;
    }
  }

  return {
    card_id: cardId,
    supports_rwkv_curve: supportsCurve,
    target_retention: targetRetention,
    rwkv_interval_days:
      typeof rwkvIntervalDays === 'number' && Number.isFinite(rwkvIntervalDays)
        ? Number(rwkvIntervalDays.toFixed(2))
        : null,
    fsrs_interval_days: fsrsCurve.fsrs_interval_days,
    points: fsrsCurve.points.map((pt, i) => {
      const p = rwkvProbs?.[i];
      return {
        horizon_sec: pt.horizon_sec,
        label: pt.label,
        rwkv_prob: typeof p === 'number' && Number.isFinite(p) ? Number(p.toFixed(4)) : null,
        fsrs_prob: pt.fsrs_prob,
      };
    }),
  };
}
