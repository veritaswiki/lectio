import type { Card, CurveComparison, StreamQueuePayload } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow, TopicPriorityRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import {
  effectiveRecall,
  listCardsWithLiveRecall,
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
      }
    | undefined,
  t0: number,
): StreamQueuePayload {
  const horizonOffsetSec = opts?.horizonSec ?? 0;
  const targetRetention = opts?.targetRetention ?? ctx.targetRetention;
  const includeUnseen = opts?.includeUnseen ?? true;

  const scopeIds = opts?.scopeTopicId ? topicScopeIds(ctx, opts.scopeTopicId) : null;
  const active = allCards.filter(
    (c) =>
      !c.suspended &&
      c.snoozed_until <= queryTimestampMs &&
      (!scopeIds || (c.topic_id !== null && scopeIds.has(c.topic_id))),
  );

  let topicPriority: ReadonlyMap<string, number>;
  if (opts?.topicPriorityMap) {
    topicPriority = opts.topicPriorityMap;
  } else {
    const map = new Map<string, number>();
    for (const row of ctx.queryAll<TopicPriorityRow>('SELECT id, priority FROM topics')) {
      map.set(String(row.id), Number(row.priority));
    }
    topicPriority = map;
  }

  const unseenCards: Card[] = [];
  const urgentCards: Card[] = [];
  const stableCards: Card[] = [];
  const recallById = new Map<string, number | null>();

  for (const c of active) {
    if (c.reps === 0) {
      unseenCards.push(c);
      continue;
    }
    const r = effectiveRecall(ctx, c);
    recallById.set(c.id, r);
    if (r !== null && r < targetRetention) {
      urgentCards.push(c);
    } else {
      stableCards.push(c);
    }
  }

  unseenCards.sort((a, b) => {
    const pa = a.topic_id ? (topicPriority.get(a.topic_id) ?? 50) : 50;
    const pb = b.topic_id ? (topicPriority.get(b.topic_id) ?? 50) : 50;
    if (pa !== pb) return pb - pa;
    return a.created_at - b.created_at;
  });

  const byRecallAsc = (a: Card, b: Card) =>
    (recallById.get(a.id) ?? 1) - (recallById.get(b.id) ?? 1);
  urgentCards.sort(byRecallAsc);
  stableCards.sort(byRecallAsc);

  const streamQueue = sortDueCardsForCognitiveFlow({
    urgentCards,
    unseenCards,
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
    urgent_cards: urgentCards,
    unseen_cards: unseenCards,
    stable_cards: stableCards,
    stream_queue: streamQueue,
    urgent_count: urgentCards.length,
    unseen_count: unseenCards.length,
    stable_count: stableCards.length,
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
  },
): Promise<StreamQueuePayload> {
  const t0 = performance.now();
  const queryTimestampMs = Math.round(Date.now() + (opts?.horizonSec ?? 0) * 1000);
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
