import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoreContext } from '../server/db/context.ts';
import type { CardRow } from '../server/db/rows.ts';
import { NotFoundError } from '../server/errors.ts';
import {
  buildStreamPayload,
  CURVE_HORIZONS,
  getCardCurve,
} from '../server/domains/streamAndCurve.ts';
import {
  compareRecallAsc,
  compareUnseenAsc,
  isBetterRecall,
  isBetterUnseen,
  pushTopK,
  type RecallCand,
  type UnseenCand,
} from '../server/domains/streamTopKHeap.ts';
import type { Card } from '../shared/types.ts';

function makeCard(overrides: Partial<Card> & { id: string; numeric_id: number }): Card {
  return {
    topic_id: 't1',
    extract_id: null,
    kind: 'cloze',
    front: 'front',
    back: 'back',
    reps: 1,
    lapses: 0,
    stability: 10,
    difficulty: 5,
    last_review_at: 1_700_000_000_000,
    next_review_at: 1_700_086_400_000,
    suspended: 0,
    snoozed_until: 0,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    fsrs_retrievability: 0.5,
    rwkv_recall: null,
    ...overrides,
  } as unknown as Card;
}

function makeStubCtx(overrides: Record<string, unknown> = {}): StoreContext {
  return {
    targetRetention: 0.9,
    queryGet: () => undefined,
    queryAll: () => [],
    engine: {
      getEffectiveMode: () => 'fsrs-6',
      buildFsrsCurveForCard: (_row: CardRow, horizons: typeof CURVE_HORIZONS) => ({
        fsrs_interval_days: 7.5,
        points: horizons.map((h, i) => ({
          horizon_sec: h.sec,
          label: h.label,
          fsrs_prob: Number((0.99 - i * 0.05).toFixed(4)),
        })),
      }),
      queryCurve: async () => null,
    },
    ...overrides,
  } as unknown as StoreContext;
}

describe('server/domains/streamTopKHeap & streamAndCurve boundary invariants', () => {
  it('pushTopK guards degenerate k (0, negative, NaN, Infinity) and matches full sort', () => {
    const empty: RecallCand[] = [];
    for (const badK of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      pushTopK(empty, { id: 'a', recall: 0.1, numId: 1 }, badK, isBetterRecall);
    }
    assert.equal(empty.length, 0);

    const items: RecallCand[] = [];
    for (let i = 0; i < 60; i += 1) {
      const recall = ((i * 37) % 11) / 10;
      items.push({ id: `c${i}`, recall, numId: 100 - i });
    }
    for (const k of [1, 5, 12, 80]) {
      const heap: RecallCand[] = [];
      for (const item of items) pushTopK(heap, item, k, isBetterRecall);
      heap.sort(compareRecallAsc);
      const expected = [...items].sort(compareRecallAsc).slice(0, k);
      assert.deepEqual(heap, expected);
    }

    const unseenItems: UnseenCand[] = [
      { id: 'u1', prio: 50, created: 200, numId: 3 },
      { id: 'u2', prio: 80, created: 300, numId: 2 },
      { id: 'u3', prio: 80, created: 100, numId: 5 },
      { id: 'u4', prio: 80, created: 100, numId: 1 },
    ];
    const uHeap: UnseenCand[] = [];
    for (const u of unseenItems) pushTopK(uHeap, u, 3, isBetterUnseen);
    uHeap.sort(compareUnseenAsc);
    assert.deepEqual(
      uHeap.map((u) => u.id),
      ['u4', 'u3', 'u2'],
    );
  });

  it('buildStreamPayload filters suspended/snoozed, preserves global counts, and sanitizes streamLimit', () => {
    const now = 1_700_100_000_000;
    const cards: Card[] = [
      makeCard({ id: 'susp', numeric_id: 1, suspended: 1, fsrs_retrievability: 0.1 }),
      makeCard({ id: 'snoozed', numeric_id: 2, snoozed_until: now + 60_000, fsrs_retrievability: 0.1 }),
      makeCard({ id: 'urg1', numeric_id: 3, fsrs_retrievability: 0.3 }),
      makeCard({ id: 'urg2', numeric_id: 4, fsrs_retrievability: 0.2 }),
      makeCard({ id: 'stable1', numeric_id: 5, fsrs_retrievability: 0.95 }),
      makeCard({ id: 'unseen1', numeric_id: 6, reps: 0, fsrs_retrievability: null }),
    ];
    const ctx = makeStubCtx();
    const prioMap = new Map<string, number>([['t1', 70]]);

    const limited = buildStreamPayload(
      ctx,
      cards,
      now,
      { streamLimit: 1.9, includeUnseen: false, topicPriorityMap: prioMap },
      performance.now(),
    );
    assert.equal(limited.urgent_count, 2);
    assert.equal(limited.unseen_count, 1);
    assert.equal(limited.stable_count, 1);
    assert.deepEqual(
      limited.urgent_cards.map((c) => c.id),
      ['urg2'],
    );
    assert.equal(limited.stream_queue.length, 1);
    assert.equal(limited.stream_queue[0]!.id, 'urg2');

    const nanLimit = buildStreamPayload(
      ctx,
      cards,
      now,
      { streamLimit: Number.NaN, topicPriorityMap: prioMap },
      performance.now(),
    );
    assert.equal(nanLimit.urgent_cards.length, 2);
  });

  it('getCardCurve throws NotFoundError on missing card and guards truncated/non-finite RWKV output', async () => {
    const missingCtx = makeStubCtx();
    await assert.rejects(() => getCardCurve(missingCtx, 'missing'), NotFoundError);

    const cardRow = { id: 'c1', numeric_id: 42, reps: 3 } as unknown as CardRow;
    const partialRwkvCtx = makeStubCtx({
      queryGet: () => cardRow,
      engine: {
        getEffectiveMode: () => 'rwkv-v1-5k',
        buildFsrsCurveForCard: (_row: CardRow, horizons: typeof CURVE_HORIZONS) => ({
          fsrs_interval_days: 5.25,
          points: horizons.map((h) => ({ horizon_sec: h.sec, label: h.label, fsrs_prob: 0.85 })),
        }),
        queryCurve: async () => ({
          probabilities: [0.912345, Number.NaN, Number.POSITIVE_INFINITY],
          intervals: { '0.90': { days: Number.NaN } },
        }),
      },
    });
    const curve = await getCardCurve(partialRwkvCtx, 'c1');
    assert.equal(curve.supports_rwkv_curve, true);
    assert.equal(curve.rwkv_interval_days, null);
    assert.equal(curve.points.length, CURVE_HORIZONS.length);
    assert.equal(curve.points[0]!.rwkv_prob, 0.9123);
    assert.equal(curve.points[1]!.rwkv_prob, null);
    assert.equal(curve.points[2]!.rwkv_prob, null);
    assert.equal(curve.points[7]!.rwkv_prob, null);

    const throwingRwkvCtx = makeStubCtx({
      queryGet: () => cardRow,
      engine: {
        getEffectiveMode: () => 'rwkv-v1-100',
        buildFsrsCurveForCard: (_row: CardRow, horizons: typeof CURVE_HORIZONS) => ({
          fsrs_interval_days: 4.0,
          points: horizons.map((h) => ({ horizon_sec: h.sec, label: h.label, fsrs_prob: 0.8 })),
        }),
        queryCurve: async () => {
          throw new Error('engine timeout');
        },
      },
    });
    const fallbackCurve = await getCardCurve(throwingRwkvCtx, 'c1');
    assert.equal(fallbackCurve.supports_rwkv_curve, true);
    assert.ok(fallbackCurve.points.every((p) => p.rwkv_prob === null));
  });
});
