import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SymbioteStore } from '../server/store.ts';
import { withTempDir } from './helpers.ts';

describe('Memory Analytics & Rating Preview (Anki × SM-19 × RemNote)', () => {
  it('getCardRatingPreview() 返回 1-4 评分的递进间隔与完整遗忘曲线', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      await store.init();
      try {
        const cards = await store.listCardsWithLiveRecall();
        assert.ok(cards.length > 0, 'starter pack should seed cards');
        const target = cards[0]!;
        const preview = store.getCardRatingPreview(target.id, 0.9);

        assert.equal(preview.card_id, target.id);
        assert.equal(preview.target_retention, 0.9);
        for (const rating of [1, 2, 3, 4] as const) {
          const option = preview.options[rating];
          assert.ok(option, `option for rating ${rating} must exist`);
          assert.equal(option.rating, rating);
          assert.ok(option.next_stability > 0);
          assert.ok(option.next_difficulty >= 1 && option.next_difficulty <= 10);
          assert.equal(option.curve_points.length, 8);
        }
        assert.ok(
          preview.options[4].next_stability >= preview.options[1].next_stability,
          'Easy rating should yield stability >= Again rating',
        );
      } finally {
        await store.close();
      }
    }, 'symbiote-preview-');
  });

  it('getMemoryAnalytics() 汇总 Anki 热力图/预测/评分分布、SM-19 队列与 RemNote 知识拓扑', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      await store.init();
      try {
        const cards = await store.listCardsWithLiveRecall();
        const target = cards[0]!;
        await store.submitReview({
          card_id: target.id,
          rating: 3,
          duration_ms: 4200,
          target_retention: 0.9,
        });

        const analytics = await store.getMemoryAnalytics({
          targetRetention: 0.9,
          days: 28,
          forecastDays: 14,
        });

        assert.equal(analytics.heatmap.length, 28);
        assert.equal(analytics.forecast.length, 14);
        assert.equal(analytics.rating_breakdown.length, 4);
        assert.equal(analytics.interval_histogram.length, 7);
        assert.equal(analytics.collection_curve.points.length, 8);
        assert.ok(analytics.summary.total_cards >= cards.length);
        assert.ok(analytics.summary.total_reviews >= 1);
        assert.ok(analytics.summary.streak_days >= 1);
        assert.ok(analytics.srd_points.length >= 1);
        assert.ok(analytics.sm19_queue.length >= 1);
        assert.ok(analytics.remnote_tree.length >= 1);
        assert.ok(analytics.knowledge_graph.nodes.length >= 1);

        const todayHeatmap = analytics.heatmap[analytics.heatmap.length - 1]!;
        assert.ok(todayHeatmap.reviews >= 1, 'today heatmap bucket should record submitted review');
        assert.equal(
          analytics.forecast[analytics.forecast.length - 1]!.cumulative,
          analytics.forecast.reduce((sum, day) => sum + day.total_due, 0),
        );
      } finally {
        await store.close();
      }
    }, 'symbiote-analytics-');
  });
});
