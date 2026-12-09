import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  getCachedStatement,
  getFallbackStmtCacheSize,
  STMT_CACHE_MAX,
  StoreContext,
} from '../server/db/context.ts';
import type { CardRow, ReviewLogRow } from '../server/db/rows.ts';
import { ValidationError } from '../server/errors.ts';
import {
  appendCausalEvent,
  exportCausalDelta,
  mergeCausalDelta,
} from '../server/domains/semanticAndSyncService.ts';
import {
  buildSyncDeltaBundle,
  type CausalSyncEvent,
} from '../shared/causalSync.ts';
import { queryRow, queryRows, withTempDir, withTempStore } from './helpers.ts';

function makeReviewEvent(
  eventId: string,
  cardId: string,
  hlcTs: number,
  rating: number,
  durationMs: number,
): CausalSyncEvent {
  return {
    event_id: eventId,
    hlc_ts: hlcTs,
    device_id: 'dev-remote',
    entity_type: 'review',
    entity_id: cardId,
    op: 'append',
    payload: {
      rating,
      duration_ms: durationMs,
      reviewed_at: hlcTs,
    },
  };
}

test('mergeCausalDelta converges to identical FSRS state across out-of-order and duplicate arrival permutations', async () => {
  const baseNow = 1_750_000_000_000;
  const t1 = baseNow - 3 * 86_400_000;
  const t2 = baseNow - 2 * 86_400_000;
  const t3 = baseNow - 86_400_000;

  async function runOrder(batches: (cardId: string) => CausalSyncEvent[][]) {
    let snapshot: {
      state: number;
      due_at: number;
      stability: number | null;
      difficulty: number | null;
      reps: number;
      lapses: number;
      last_review_at: number | null;
      logCount: number;
      logTimes: number[];
    } | null = null;

    await withTempStore(
      async (store) => {
        const topic = store.createTopic({ title: 'Causal Order Test', body: 'Convergence' });
        const { cards } = await store.createCard({
          topic_id: topic.id,
          kind: 'qa',
          front: 'Order independence Q',
          back: 'Order independence A',
        });
        const card = cards[0]!;

        for (const events of batches(card.id)) {
          const bundle = buildSyncDeltaBundle('dev-remote', events, 0);
          await store.mergeCausalDelta(bundle);
        }

        const dupBundle = buildSyncDeltaBundle(
          'dev-remote',
          [
            makeReviewEvent('ev-1', card.id, t1, 3, 2100),
            makeReviewEvent('ev-2', card.id, t2, 4, 1800),
            makeReviewEvent('ev-3', card.id, t3, 2, 4200),
          ],
          0,
        );
        const dupRes = await store.mergeCausalDelta(dupBundle);
        assert.equal(dupRes.applied_count, 0);
        assert.equal(dupRes.duplicate_count, 3);

        const row = queryRow<CardRow>(store.db, 'SELECT * FROM cards WHERE id = ?', card.id)!;
        const logs = queryRows<ReviewLogRow>(
          store.db,
          'SELECT * FROM review_log WHERE card_id = ? ORDER BY reviewed_at ASC, id ASC',
          card.id,
        );
        snapshot = {
          state: Number(row.state),
          due_at: Number(row.due_at),
          stability: row.stability !== null ? Number(row.stability) : null,
          difficulty: row.difficulty !== null ? Number(row.difficulty) : null,
          reps: Number(row.reps),
          lapses: Number(row.lapses),
          last_review_at: row.last_review_at !== null ? Number(row.last_review_at) : null,
          logCount: logs.length,
          logTimes: logs.map((l) => Number(l.reviewed_at)),
        };
      },
      { init: true },
    );

    return snapshot!;
  }

  const inOrderSingle = await runOrder((cid) => [
    [
      makeReviewEvent('ev-1', cid, t1, 3, 2100),
      makeReviewEvent('ev-2', cid, t2, 4, 1800),
      makeReviewEvent('ev-3', cid, t3, 2, 4200),
    ],
  ]);

  const reverseSingle = await runOrder((cid) => [
    [
      makeReviewEvent('ev-3', cid, t3, 2, 4200),
      makeReviewEvent('ev-2', cid, t2, 4, 1800),
      makeReviewEvent('ev-1', cid, t1, 3, 2100),
    ],
  ]);

  const reverseCrossBundle = await runOrder((cid) => [
    [makeReviewEvent('ev-3', cid, t3, 2, 4200)],
    [makeReviewEvent('ev-1', cid, t1, 3, 2100)],
    [makeReviewEvent('ev-2', cid, t2, 4, 1800)],
  ]);

  assert.deepEqual(reverseSingle, inOrderSingle);
  assert.deepEqual(reverseCrossBundle, inOrderSingle);
  assert.equal(inOrderSingle.logCount, 3);
  assert.deepEqual(inOrderSingle.logTimes, [t1, t2, t3]);
});

test('review and sync endpoints reject malformed numeric inputs and survive clock skew', async () => {
  await withTempStore(
    async (store) => {
      const topic = store.createTopic({ title: 'Validation & Skew', body: 'Guards' });
      const { cards } = await store.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: 'Skew Q',
        back: 'Skew A',
      });
      const card = cards[0]!;

      for (const badDuration of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -10]) {
        await assert.rejects(
          () => store.submitReview({ card_id: card.id, rating: 3, duration_ms: badDuration }),
          ValidationError,
        );
      }

      for (const badLimit of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
        await assert.rejects(
          () =>
            store.submitReview({
              card_id: card.id,
              rating: 3,
              duration_ms: 1500,
              stream_limit: badLimit,
            }),
          ValidationError,
        );
      }

      const futureSkewTs = Date.now() + 60_000;
      store.db.prepare('UPDATE cards SET last_review_at = ? WHERE id = ?').run(futureSkewTs, card.id);
      const skewedRes = await store.submitReview({
        card_id: card.id,
        rating: 3,
        duration_ms: 1800,
      });
      assert.ok(
        skewedRes.reviewed_card.last_review_at !== null &&
          skewedRes.reviewed_card.last_review_at > futureSkewTs,
      );

      const extremeBundle = buildSyncDeltaBundle(
        'dev-skew',
        [
          {
            event_id: 'ev-extreme-ts',
            hlc_ts: Date.now(),
            device_id: 'dev-skew',
            entity_type: 'review',
            entity_id: card.id,
            op: 'append',
            payload: {
              rating: Number.POSITIVE_INFINITY,
              duration_ms: Number.NEGATIVE_INFINITY,
              reviewed_at: 1e30,
            },
          },
        ],
        0,
      );
      const extremeRes = await store.mergeCausalDelta(extremeBundle);
      assert.equal(extremeRes.applied_count, 1);
      const afterExtreme = queryRow<CardRow>(store.db, 'SELECT * FROM cards WHERE id = ?', card.id)!;
      assert.ok(Number.isFinite(Number(afterExtreme.due_at)) && Number(afterExtreme.due_at) > 0);
      assert.ok(
        afterExtreme.stability !== null &&
          Number.isFinite(Number(afterExtreme.stability)) &&
          Number(afterExtreme.stability) > 0,
      );
    },
    { init: true },
  );
});

test('appendCausalEvent and exportCausalDelta reject NaN, Infinity, and negative timestamps', async () => {
  await withTempDir(async (dir) => {
    const ctx = new StoreContext(dir);
    try {
      for (const badTs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 1e20]) {
        assert.throws(
          () =>
            appendCausalEvent(ctx, {
              entity_type: 'topic',
              entity_id: 't-1',
              op: 'upsert',
              payload: {},
              hlc_ts: badTs,
            }),
          ValidationError,
        );
      }

      for (const badSince of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
        assert.throws(() => exportCausalDelta(ctx, badSince), ValidationError);
      }

      await assert.rejects(
        () =>
          mergeCausalDelta(ctx, {
            protocol_version: 1,
            exported_at: Date.now(),
            source_device_id: 'dev-a',
            since_hlc: -1,
            latest_hlc: 0,
            event_count: 0,
            checksum: '',
            events: [],
          }),
        ValidationError,
      );
    } finally {
      await ctx.close();
    }
  });
});

test('prepared-statement LRU caches remain strictly bounded at STMT_CACHE_MAX under high query diversity', async () => {
  await withTempDir(async (dir) => {
    const ctx = new StoreContext(dir);
    const rawDb = new DatabaseSync(':memory:');
    try {
      for (let i = 0; i < STMT_CACHE_MAX + 120; i += 1) {
        ctx.stmt(`SELECT ${i} AS n`).get();
        getCachedStatement(rawDb, `SELECT ${i} AS m`).get();
      }
      assert.ok(
        ctx.stmtCacheSize <= STMT_CACHE_MAX,
        `StoreContext stmtCache exceeded bound: ${ctx.stmtCacheSize} > ${STMT_CACHE_MAX}`,
      );
      assert.equal(ctx.stmtCacheSize, STMT_CACHE_MAX);
      assert.equal(getFallbackStmtCacheSize(rawDb), STMT_CACHE_MAX);

      const beforeSyncSize = ctx.stmtCacheSize;
      for (let batchSize = 1; batchSize <= 25; batchSize += 1) {
        const events: CausalSyncEvent[] = [];
        for (let j = 0; j < batchSize; j += 1) {
          events.push({
            event_id: `ev-cache-${batchSize}-${j}`,
            hlc_ts: 1_750_000_000_000 + batchSize * 100 + j,
            device_id: 'dev-cache',
            entity_type: 'topic',
            entity_id: `topic-${batchSize}-${j}`,
            op: 'upsert',
            payload: { title: 'x' },
          });
        }
        await mergeCausalDelta(ctx, buildSyncDeltaBundle('dev-cache', events, 0));
      }
      assert.ok(ctx.stmtCacheSize <= STMT_CACHE_MAX);
      assert.ok(ctx.stmtCacheSize <= beforeSyncSize);
    } finally {
      rawDb.close();
      await ctx.close();
    }
  });
});
