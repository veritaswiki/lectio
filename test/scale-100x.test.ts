import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeCollectionCurvePoints,
  computeMonotonicFsrsCollectionCurve,
} from '../server/domains/memoryAnalyticsMath.ts';
import { CURVE_HORIZONS } from '../server/domains/streamAndCurve.ts';
import {
  createFsrsEngine,
  fsrsMemoryStateOf,
  getFsrsKernel,
} from '../server/scheduler/fsrsAdapter.ts';
import { SymbioteStore } from '../server/store.ts';

function withTempStore(fn: (store: SymbioteStore) => Promise<void> | void) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-scale-100x-'));
    const store = new SymbioteStore(dir, { allowRwkv: false });
    try {
      await store.init();
      await fn(store);
    } finally {
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('FsrsFastKernel matches ts-fsrs forgettingCurve and nextInterval across 500 randomized states', () => {
  const retentions = [0.8, 0.85, 0.9, 0.94];
  let seed = 0x51a7c0de;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (const rTarget of retentions) {
    const engine = createFsrsEngine(rTarget);
    const kernel = getFsrsKernel(engine);
    for (let i = 0; i < 125; i += 1) {
      const stability = 0.2 + Math.pow(10, rand() * 3.2);
      const elapsedDays = rand() * 400;
      const state = fsrsMemoryStateOf(engine, stability, 5, 2);

      const expectedR = engine.model.forgettingCurve(state, elapsedDays);
      const fastR = kernel.forgettingCurve(stability, elapsedDays);
      assert.ok(
        Math.abs(expectedR - fastR) < 1e-6,
        `forgettingCurve mismatch for S=${stability}, t=${elapsedDays}: expected=${expectedR} got=${fastR}`,
      );

      const expectedInt = Math.min(
        Math.max(1, Math.round(engine.model.nextInterval(state, rTarget))),
        kernel.maximumInterval,
      );
      const fastInt = kernel.nextInterval(stability, rTarget);
      assert.equal(
        fastInt,
        expectedInt,
        `nextInterval mismatch for S=${stability}, R=${rTarget}: expected=${expectedInt} got=${fastInt}`,
      );
    }
  }
});

test('computeMonotonicFsrsCollectionCurve matches naive multi-sort curve identically', () => {
  const engine = createFsrsEngine(0.9);
  const kernel = getFsrsKernel(engine);
  const stabilities = new Float64Array(400);
  for (let i = 0; i < stabilities.length; i += 1) {
    stabilities[i] = 0.3 + ((i * 73) % 397) * 0.45;
  }
  const rwkvMeans = CURVE_HORIZONS.map(() => null);

  const naive = computeCollectionCurvePoints({
    horizons: CURVE_HORIZONS,
    evaluateFsrsProbsForHorizonDays: (horizonDays) =>
      Array.from(stabilities, (s) => kernel.forgettingCurve(s, horizonDays)),
    rwkvHorizonMeans: rwkvMeans,
  });

  const monotonic = computeMonotonicFsrsCollectionCurve({
    seenStabilities: Float64Array.from(stabilities),
    forgettingCurve: kernel.forgettingCurve,
    horizons: CURVE_HORIZONS,
    rwkvHorizonMeans: rwkvMeans,
  });

  assert.deepEqual(monotonic, naive);
});

test(
  'Windowed fast FSRS stream matches full stream counts, ordering, and O(1) cache patching after review + undo',
  withTempStore(async (store) => {
    const topic = store.createTopic({
      title: 'Scale Verification Topic',
      body: 'Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.',
      priority: 88,
    });
    const createdIds: string[] = [];
    for (let i = 0; i < 24; i += 1) {
      const created = await store.createCard({
        topic_id: topic.id,
        kind: 'cloze',
        front: `Question #${i}: {{c1::Answer ${i}}}`,
        back: `Detail ${i}`,
      });
      createdIds.push(created.cards[0]!.id);
    }

    // Review half of them so we have a mix of seen/urgent/stable and unseen cards
    for (let i = 0; i < 12; i += 1) {
      await store.submitReview({
        card_id: createdIds[i]!,
        rating: i % 3 === 0 ? 1 : 3,
        duration_ms: 2100,
        stream_limit: 8,
      });
    }

    const full = await store.getStreamPayload({ targetRetention: 0.9 });
    const windowed = await store.getStreamPayload({ targetRetention: 0.9, streamLimit: 8 });

    assert.equal(windowed.urgent_count, full.urgent_count);
    assert.equal(windowed.unseen_count, full.unseen_count);
    assert.equal(windowed.stable_count, full.stable_count);
    assert.ok(windowed.stream_queue.length <= 8);
    assert.deepEqual(
      windowed.urgent_cards.map((c) => c.id),
      full.urgent_cards.slice(0, 8).map((c) => c.id),
    );
    assert.deepEqual(
      windowed.unseen_cards.map((c) => c.id),
      full.unseen_cards.slice(0, 8).map((c) => c.id),
    );

    // Undo and confirm compact cache stays strictly consistent with DB
    const undoRes = await store.undoReview({ streamLimit: 8 });
    const fullAfterUndo = await store.getStreamPayload({ targetRetention: 0.9 });
    assert.equal(undoRes.stream.urgent_count, fullAfterUndo.urgent_count);
    assert.equal(undoRes.stream.unseen_count, fullAfterUndo.unseen_count);
    assert.equal(undoRes.stream.stable_count, fullAfterUndo.stable_count);
  }),
);

test(
  'Zero-Scan SQLite Query Plan Gate: all core v21 hot queries use indexes with 0 full table scans and 0 temp B-trees',
  withTempStore((store) => {
    const now = Date.now();
    const todayStart = now - 86_400_000;
    const queries: Array<{ name: string; sql: string; params: Array<string | number | null> }> = [
      {
        name: 'dataRevision:topics_max_updated',
        sql: 'SELECT COALESCE(MAX(updated_at), 0) FROM topics',
        params: [],
      },
      {
        name: 'dataRevision:notes_max_updated',
        sql: 'SELECT COALESCE(MAX(updated_at), 0) FROM notes',
        params: [],
      },
      {
        name: 'dataRevision:cards_max_created',
        sql: 'SELECT COALESCE(MAX(created_at), 0) FROM cards',
        params: [],
      },
      {
        name: 'dataRevision:review_log_max_id',
        sql: 'SELECT COALESCE(MAX(id), 0) FROM review_log',
        params: [],
      },
      {
        name: 'reviews:rolling_median_rt',
        sql: 'SELECT duration_ms FROM review_log WHERE duration_ms >= 300 AND duration_ms <= 120000 ORDER BY reviewed_at DESC, id DESC LIMIT 80',
        params: [],
      },
      {
        name: 'analytics:review_log_by_time',
        sql: 'SELECT rating, duration_ms, state_before, reviewed_at FROM review_log ORDER BY reviewed_at ASC',
        params: [],
      },
      {
        name: 'telemetry:review_log_today',
        sql: 'SELECT COUNT(*) FROM review_log WHERE reviewed_at >= ?',
        params: [todayStart],
      },
      {
        name: 'vocab:cards_by_vocab_word_id',
        sql: 'SELECT COUNT(*) FROM cards WHERE vocab_word_id = ?',
        params: ['voc_1'],
      },
      {
        name: 'vocab:occurrences_by_topic',
        sql: 'SELECT word_id, COUNT(*) FROM vocab_occurrences WHERE topic_id = ? GROUP BY word_id',
        params: ['top_1'],
      },
      {
        name: 'vocab:occurrences_by_word_latest',
        sql: 'SELECT sentence FROM vocab_occurrences WHERE word_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
        params: ['voc_1'],
      },
      {
        name: 'extracts:by_topic_active',
        sql: "SELECT * FROM extracts WHERE topic_id = ? AND status != 'dropped' ORDER BY block_index ASC, ord ASC, created_at ASC",
        params: ['top_1'],
      },
      {
        name: 'cards:by_extract',
        sql: 'SELECT COUNT(*) FROM cards WHERE extract_id = ?',
        params: ['ext_1'],
      },
      {
        name: 'cards:compact_cover_scan',
        sql: 'SELECT id, numeric_id, topic_id, note_id, kind, reps, lapses, state, stability, difficulty, scheduled_days, last_review_at, due_at, suspended, snoozed_until, created_at FROM cards',
        params: [],
      },
    ];

    for (const q of queries) {
      const rows = store.db
        .prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
        .all(...q.params) as Array<{ detail: string }>;
      const plan = rows.map((r) => r.detail).join(' | ');
      const fullScan = /\bSCAN\s+(?!CONSTANT|SUBQUERY)/i.test(plan) && !/COVERING INDEX/i.test(plan);
      const tempBtree = /USE TEMP B-TREE/i.test(plan);
      assert.equal(fullScan, false, `Unexpected full table scan in ${q.name}: ${plan}`);
      assert.equal(tempBtree, false, `Unexpected TEMP B-TREE in ${q.name}: ${plan}`);
    }
  }),
);
