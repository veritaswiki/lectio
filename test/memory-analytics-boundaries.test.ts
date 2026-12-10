import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NotFoundError } from '../server/errors.ts';
import {
  fetchRwkvHorizonMeans,
  hydrateSrdPointMetadata,
  resolveTargetRetentionAndEngine,
} from '../server/domains/memoryAnalyticsQueries.ts';
import { SymbioteStore } from '../server/store.ts';
import type { Card, MemorySrdPoint } from '../shared/types.ts';
import { withTempDir } from './helpers.ts';

describe('memoryAnalyticsService & memoryAnalyticsQueries adversarial boundaries', () => {
  it('getCardRatingPreview throws NotFoundError on missing card and clamps NaN/out-of-range retention', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      await store.init();
      try {
        assert.throws(() => store.getCardRatingPreview('nonexistent-card-id', 0.9), NotFoundError);

        const cards = await store.listCardsWithLiveRecall();
        assert.ok(cards.length > 0);
        const id = cards[0]!.id;

        const nanPreview = store.getCardRatingPreview(id, Number.NaN);
        assert.ok(Number.isFinite(nanPreview.target_retention));
        assert.ok(nanPreview.target_retention >= 0.7 && nanPreview.target_retention <= 0.99);

        const lowPreview = store.getCardRatingPreview(id, -10);
        const highPreview = store.getCardRatingPreview(id, 50);
        assert.ok(lowPreview.target_retention >= 0.7);
        assert.ok(highPreview.target_retention <= 0.99);
      } finally {
        await store.close();
      }
    }, 'lectio-ma-preview-');
  });

  it('getMemoryAnalytics sanitizes NaN/Infinity/negative day windows and deduplicates concurrent singleflight calls', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      await store.init();
      try {
        const res = await store.getMemoryAnalytics({
          targetRetention: Number.NaN,
          days: Number.NaN,
          forecastDays: Number.POSITIVE_INFINITY,
        });
        assert.equal(res.heatmap.length, 112);
        assert.equal(res.forecast.length, 30);
        assert.ok(Number.isFinite(res.summary.target_retention));

        const clampedLow = await store.getMemoryAnalytics({ days: -999, forecastDays: -5 });
        assert.equal(clampedLow.heatmap.length, 14);
        assert.equal(clampedLow.forecast.length, 7);

        const clampedHigh = await store.getMemoryAnalytics({ days: 99999, forecastDays: 999 });
        assert.equal(clampedHigh.heatmap.length, 365);
        assert.equal(clampedHigh.forecast.length, 90);

        const [a, b] = await Promise.all([
          store.getMemoryAnalytics({ days: 28, forecastDays: 14, targetRetention: 0.9 }),
          store.getMemoryAnalytics({ days: 28, forecastDays: 14, targetRetention: 0.9 }),
        ]);
        assert.equal(a.generated_at, b.generated_at);
      } finally {
        await store.close();
      }
    }, 'lectio-ma-window-');
  });

  it('resolveTargetRetentionAndEngine reuses ctx engine within epsilon and creates fresh engine otherwise', () => {
    const baseEngine = { tag: 'base' };
    const fakeCtx = {
      targetRetention: 0.9,
      engine: { fsrsEngine: baseEngine },
    } as never;

    const same = resolveTargetRetentionAndEngine(fakeCtx, 0.9);
    assert.equal(same.fsrsEngine, baseEngine);
    assert.equal(same.targetRetention, 0.9);

    const diff = resolveTargetRetentionAndEngine(fakeCtx, 0.85);
    assert.notEqual(diff.fsrsEngine, baseEngine);
    assert.equal(diff.targetRetention, 0.85);
  });

  it('fetchRwkvHorizonMeans isolates per-horizon rejections and filters non-finite values', async () => {
    const fakeCards = [{ numeric_id: 1 }, { numeric_id: 2 }] as unknown as Card[];
    let callCount = 0;
    const fakeCtx = {
      engine: {
        predictAll: async () => {
          callCount += 1;
          if (callCount % 2 === 1) throw new Error('rwkv offline');
          return { predictions: { a: 0.8, b: Number.NaN, c: Number.POSITIVE_INFINITY, d: 0.4 } };
        },
      },
    } as never;

    const means = await fetchRwkvHorizonMeans(fakeCtx, fakeCards, Date.now(), true);
    assert.equal(means.length, 8);
    assert.equal(means[0], null);
    assert.equal(means[1], 0.6);

    const disabled = await fetchRwkvHorizonMeans(fakeCtx, fakeCards, Date.now(), false);
    assert.deepEqual(disabled, new Array(8).fill(null));
  });

  it('hydrateSrdPointMetadata is a safe no-op on empty points and hydrates cloze previews', () => {
    let queried = false;
    const emptyCtx = {
      queryAll: () => {
        queried = true;
        return [];
      },
    } as never;
    hydrateSrdPointMetadata(emptyCtx, []);
    assert.equal(queried, false);

    const points = [{ card_id: 'c1', front_preview: '', deck_name: '' }] as unknown as MemorySrdPoint[];
    const populatedCtx = {
      queryAll: () => [{ id: 'c1', front: 'Hello {{c1::world}}', deck_name: 'Deck A' }],
    } as never;
    hydrateSrdPointMetadata(populatedCtx, points);
    assert.equal(points[0]!.deck_name, 'Deck A');
    assert.ok(points[0]!.front_preview.includes('world'));
  });
});
