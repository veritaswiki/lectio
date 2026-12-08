import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { StoreContext } from '../server/db/context.ts';
import type { CardRow } from '../server/db/rows.ts';
import { EngineError } from '../server/errors.ts';
import { computeCardFingerprint, EngineManager } from '../server/scheduler/engineManager.ts';
import { buildFsrsCurve, createFsrsEngine, evaluateFsrsReview, predictFsrsCard } from '../server/scheduler/fsrsAdapter.ts';
import { RwkvSidecarAdapter } from '../server/scheduler/rwkvAdapter.ts';
import type {
  RwkvCardMeta,
  RwkvLoadCheckpointResult,
  RwkvPredictResult,
  RwkvProcessManyResult,
  RwkvRebuildResult,
  RwkvReviewEvent,
  RwkvSaveCheckpointResult,
  RwkvStatusResult,
} from '../server/scheduler/types.ts';
import { withTempDir } from './helpers.ts';

class MockRwkvAdapter extends RwkvSidecarAdapter {
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  alive = false;
  processedCount = 0;
  failStartError: Error | null = null;
  customModelPath: string | null = null;
  concurrentActive = 0;
  maxConcurrentObserved = 0;

  override get isAlive(): boolean {
    return this.alive;
  }

  override modelPathForMode(mode: 'rwkv-v1-5k' | 'rwkv-v1-100' | 'rwkv-v5o'): string {
    return this.customModelPath ?? super.modelPathForMode(mode);
  }

  override async start(mode: 'rwkv-v1-5k' | 'rwkv-v1-100' | 'rwkv-v5o' | 'fsrs-6' = 'rwkv-v1-5k'): Promise<void> {
    if (mode === 'fsrs-6') {
      this.alive = false;
      return;
    }
    if (this.failStartError) {
      throw this.failStartError;
    }
    if (!fs.existsSync(this.modelPathForMode(mode))) {
      throw new EngineError(`RWKV 模型权重缺失：${this.modelPathForMode(mode)}`);
    }
    this.alive = true;
  }

  override async stop(): Promise<void> {
    this.alive = false;
  }

  override async rpcUnlocked<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    this.concurrentActive += 1;
    this.maxConcurrentObserved = Math.max(this.maxConcurrentObserved, this.concurrentActive);
    this.calls.push({ method, params });
    try {
      await new Promise((r) => setTimeout(r, 5));
      if (method === 'status') {
        const status: RwkvStatusResult = {
          model_path: this.customModelPath ?? 'mock.safetensors',
          model_version: 'v1',
          parameter_count: 2760000,
          supports_curves: true,
          state_precision: 'fp32',
          gpu_predict_available: false,
          registered_cards: 2,
          processed_review_count: this.processedCount,
          undo_depth: 0,
          cached_curves: 0,
        };
        return status as T;
      }
      if (method === 'rebuild') {
        const events = params.events as RwkvReviewEvent[];
        this.processedCount = events.length;
        const res: RwkvRebuildResult = {
          retained_review_count: events.length,
          catalog_card_count: (params.cards as RwkvCardMeta[]).length,
          latency_ms: 1.2,
        };
        return res as T;
      }
      if (method === 'save_checkpoint') {
        const ckptPath = String(params.path);
        fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
        fs.writeFileSync(ckptPath, 'bin');
        fs.writeFileSync(`${ckptPath}.sidecar.json`, JSON.stringify({ processedCount: this.processedCount }));
        const res: RwkvSaveCheckpointResult = {
          checkpoint_path: ckptPath,
          checkpoint_bytes: 3,
          curves_bytes: 0,
          latency_ms: 0.5,
        };
        return res as T;
      }
      if (method === 'load_checkpoint') {
        const ckptPath = String(params.path);
        const sidecar = JSON.parse(fs.readFileSync(`${ckptPath}.sidecar.json`, 'utf8')) as {
          processedCount: number;
        };
        this.processedCount = sidecar.processedCount;
        const res: RwkvLoadCheckpointResult = {
          checkpoint_path: ckptPath,
          processed_review_count: this.processedCount,
          registered_cards: 2,
          cached_curves: 0,
          latency_ms: 0.4,
        };
        return res as T;
      }
      if (method === 'process_many') {
        const events = params.events as RwkvReviewEvent[];
        this.processedCount += events.length;
        const res: RwkvProcessManyResult = {
          ingested: events.length,
          pre_review_probabilities: events.map(() => 0.88),
          processed_review_count: this.processedCount,
          latency_ms: 0.8,
        };
        return res as T;
      }
      if (method === 'predict_cards') {
        const cardIds = (params.card_ids as number[] | undefined) ?? [101, 102];
        const res: RwkvPredictResult = {
          timestamp_ms: Number(params.timestamp_ms),
          predictions: Object.fromEntries(cardIds.map((id) => [String(id), 0.91])),
          skipped_unseen_card_ids: [],
          mode_used: 'fast',
          latency_ms: 0.6,
        };
        return res as T;
      }
      return {} as T;
    } finally {
      this.concurrentActive -= 1;
    }
  }
}

describe('EngineManager & Pluggable Scheduler (Wave 1)', () => {
  it('boot() 在缺失 RWKV 权重或 Python 模块时优雅降级为 fsrs-6，不抛异常', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      const missingWeightsDir = path.join(dir, 'missing-rwkv-weights');
      ctx.engine.rwkv.modelPathForMode = (mode) => path.join(missingWeightsDir, `${mode}.safetensors`);
      try {
        const bootRes = await ctx.engine.boot(ctx.db, [], [], {
          requestedMode: 'rwkv-v1-5k',
          targetRetention: 0.9,
        });

        assert.equal(bootRes.requested_mode, 'rwkv-v1-5k');
        assert.equal(bootRes.effective_mode, 'fsrs-6');
        assert.equal(bootRes.degraded, true);
        assert.ok(bootRes.degraded_reason && bootRes.degraded_reason.length > 0);
        assert.equal(bootRes.boot_source, 'fsrs-fallback');

        assert.equal(ctx.engine.getRequestedMode(), 'rwkv-v1-5k');
        assert.equal(ctx.engine.getEffectiveMode(), 'fsrs-6');
        assert.equal(ctx.engine.isDegraded(), true);
        assert.equal(ctx.engine.getBootSource(), 'fsrs-fallback');
        assert.equal(ctx.engine.isWorkerAlive(), true);

        const pred = await ctx.engine.predictAll(Date.now(), [101]);
        assert.equal(pred.mode_used, 'fsrs');
        assert.deepEqual(pred.predictions, {});
      } finally {
        await ctx.close();
      }
    }, 'symbiote-engine-degrade-');
  });

  it('switchMode() 显式切换到不可用 RWKV 模式时抛 EngineError(503) 并保留原可用引擎', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      const missingWeightsDir = path.join(dir, 'missing-rwkv-weights');
      ctx.engine.rwkv.modelPathForMode = (mode) => path.join(missingWeightsDir, `${mode}.safetensors`);
      try {
        const fsrsBoot = await ctx.engine.boot(ctx.db, [], [], { requestedMode: 'fsrs-6' });
        assert.equal(fsrsBoot.effective_mode, 'fsrs-6');
        assert.equal(fsrsBoot.degraded, false);
        assert.equal(fsrsBoot.boot_source, 'fsrs');

        await assert.rejects(
          () => ctx.engine.switchMode(ctx.db, 'rwkv-v1-5k', [], []),
          (err: unknown) => err instanceof EngineError && err.status === 503,
        );
        assert.equal(ctx.engine.getEffectiveMode(), 'fsrs-6');
        assert.equal(ctx.engine.isDegraded(), false);
      } finally {
        await ctx.close();
      }
    }, 'symbiote-engine-switch-');
  });

  it('checkpoint manifest 强校验 card_fingerprint 与增量 processMany 追赶', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      const fakeWeight = path.join(dir, 'mock-v1.safetensors');
      fs.writeFileSync(fakeWeight, 'weights');

      const cards: RwkvCardMeta[] = [
        { card_id: 101, note_id: 1000, deck_id: 10, preset_id: 1, card_creation_ms: 1000 },
        { card_id: 102, note_id: 1000, deck_id: 10, preset_id: 1, card_creation_ms: 1001 },
      ];
      const now = Date.now();
      ctx.db
        .prepare(
          `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at)
           VALUES ('top_1', 10, 'Test', 'Body', ?, ?, ?)`,
        )
        .run(now, now, now);
      ctx.db
        .prepare(
          `INSERT INTO cards (id, numeric_id, topic_id, numeric_note_id, numeric_deck_id, kind, front, back, due_at, created_at)
           VALUES ('crd_1', 101, 'top_1', 1000, 10, 'qa', 'Q1', 'A1', ?, 1000),
                  ('crd_2', 102, 'top_1', 1000, 10, 'qa', 'Q2', 'A2', ?, 1001)`,
        )
        .run(now, now);
      ctx.db
        .prepare(
          `INSERT INTO review_log (id, card_id, numeric_card_id, rating, duration_ms, state_before, due_before, reps_before, lapses_before, learning_steps_before, scheduled_days_before, reviewed_at)
           VALUES (1, 'crd_1', 101, 3, 1200, 0, 1000, 0, 0, 0, 0, 2000)`,
        )
        .run();

      const ev1: RwkvReviewEvent = {
        review_id: 1,
        card_id: 101,
        note_id: 1000,
        deck_id: 10,
        preset_id: 1,
        card_creation_ms: 1000,
        timestamp_ms: 2000,
        duration_ms: 1200,
        rating: 3,
        state: 0,
      };

      const adapter1 = new MockRwkvAdapter();
      adapter1.customModelPath = fakeWeight;
      const mgr1 = new EngineManager({ checkpointDir: ctx.checkpointDir, rwkv: adapter1 });

      try {
        const b1 = await mgr1.boot(ctx.db, cards, [ev1], { requestedMode: 'rwkv-v1-5k' });
        assert.equal(b1.boot_source, 'rebuild');
        assert.equal(b1.degraded, false);

        // Append a second review in DB and boot a new manager -> should load checkpoint + processMany
        ctx.db
          .prepare(
            `INSERT INTO review_log (id, card_id, numeric_card_id, rating, duration_ms, state_before, due_before, reps_before, lapses_before, learning_steps_before, scheduled_days_before, reviewed_at)
             VALUES (2, 'crd_2', 102, 4, 900, 0, 1001, 0, 0, 0, 0, 3000)`,
          )
          .run();
        const ev2: RwkvReviewEvent = { ...ev1, review_id: 2, card_id: 102, timestamp_ms: 3000, rating: 4 };

        const adapter2 = new MockRwkvAdapter();
        adapter2.customModelPath = fakeWeight;
        const mgr2 = new EngineManager({ checkpointDir: ctx.checkpointDir, rwkv: adapter2 });
        const b2 = await mgr2.boot(ctx.db, cards, [ev1, ev2], { requestedMode: 'rwkv-v1-5k' });
        assert.equal(b2.boot_source, 'checkpoint');
        assert.ok(adapter2.calls.some((c) => c.method === 'load_checkpoint'));
        assert.ok(adapter2.calls.some((c) => c.method === 'process_many'));

        // Same card count but changed card ID -> fingerprint mismatch -> rebuild
        ctx.db.prepare("UPDATE cards SET numeric_id = 199 WHERE id = 'crd_2'").run();
        const swappedCards = [cards[0]!, { ...cards[1]!, card_id: 199 }];
        assert.notEqual(computeCardFingerprint(cards), computeCardFingerprint(swappedCards));

        const adapter3 = new MockRwkvAdapter();
        adapter3.customModelPath = fakeWeight;
        const mgr3 = new EngineManager({ checkpointDir: ctx.checkpointDir, rwkv: adapter3 });
        const b3 = await mgr3.boot(ctx.db, swappedCards, [ev1], { requestedMode: 'rwkv-v1-5k' });
        assert.equal(b3.boot_source, 'rebuild');
      } finally {
        await ctx.close();
      }
    }, 'symbiote-engine-ckpt-');
  });

  it('FsrsAdapter 能独立计算复习、实时回忆率与遗忘曲线', () => {
    const engine = createFsrsEngine(0.9);
    const createdAt = 1_700_000_000_000;
    const row: CardRow = {
      id: 'crd_f1',
      numeric_id: 1,
      topic_id: null,
      extract_id: null,
      note_id: null,
      numeric_note_id: null,
      numeric_deck_id: null,
      kind: 'qa',
      cloze_index: 1,
      sync_key: null,
      front: 'Q',
      back: 'A',
      context_breadcrumb: null,
      block_uid: null,
      vocab_word_id: null,
      state: 0,
      due_at: createdAt,
      stability: null,
      difficulty: null,
      reps: 0,
      lapses: 0,
      learning_steps: 0,
      scheduled_days: 0,
      last_review_at: null,
      suspended: 0,
      snoozed_until: 0,
      created_at: createdAt,
    };
    assert.equal(predictFsrsCard(engine, row, createdAt + 1000), null);
    const revAt = createdAt + 10_000;
    const outcome = evaluateFsrsReview(engine, row, 3, revAt);
    assert.equal(outcome.card.reps, 1);

    const updatedRow: CardRow = {
      ...row,
      state: outcome.card.state,
      due_at: outcome.card.due.getTime(),
      stability: outcome.card.stability,
      difficulty: outcome.card.difficulty,
      reps: outcome.card.reps,
      lapses: outcome.card.lapses,
      learning_steps: outcome.card.learning_steps,
      scheduled_days: outcome.card.scheduled_days,
      last_review_at: revAt,
    };
    const rNow = predictFsrsCard(engine, updatedRow, revAt + 3600_000);
    const rLater = predictFsrsCard(engine, updatedRow, revAt + 30 * 86_400_000);
    assert.ok(rNow !== null && rLater !== null && rLater < rNow);

    const curve = buildFsrsCurve(
      engine,
      updatedRow,
      [
        { sec: 3600, label: '1h' },
        { sec: 86400, label: '1d' },
      ],
      0.9,
    );
    assert.equal(curve.points.length, 2);
    assert.ok(curve.fsrs_interval_days !== null && curve.fsrs_interval_days > 0);
  });

  it('RwkvSidecarAdapter 互斥锁确保并发 RPC 严格串行', async () => {
    const adapter = new MockRwkvAdapter();
    adapter.alive = true;
    await Promise.all([
      adapter.rpc('status'),
      adapter.rpc('predict_cards', { timestamp_ms: 1000, card_ids: [101] }),
      adapter.rpc('status'),
    ]);
    assert.equal(adapter.maxConcurrentObserved, 1);
  });

  it('RwkvSidecarAdapter supports Symbol.asyncDispose and idempotent stop', async () => {
    const adapter = new MockRwkvAdapter();
    adapter.alive = true;
    await adapter[Symbol.asyncDispose]();
    assert.equal(adapter.isAlive, false);
    await adapter.stop();
    assert.equal(adapter.isAlive, false);
  });

  it('StoreContext 防抖 vault sync 合并高频写入并在 flush/close 时同步落盘', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      let syncCount = 0;
      ctx.onVaultSync = () => {
        syncCount += 1;
      };

      ctx.scheduleVaultSync(30);
      ctx.scheduleVaultSync(30);
      ctx.scheduleVaultSync(30);
      assert.equal(syncCount, 0, '防抖窗口内不应立即执行');

      await new Promise((r) => setTimeout(r, 80));
      assert.equal(syncCount, 1, '高频写入应合并为一次同步');

      ctx.scheduleVaultSync(500);
      await ctx.close();
      assert.equal(syncCount, 2, 'close() 时必须同步冲刷挂起的 vault sync');
    }, 'symbiote-vault-debounce-');
  });
});
