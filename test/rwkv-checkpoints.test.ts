import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { RwkvSidecarBridge } from '../server/scheduler/rwkvAdapter.ts';
import type { RwkvPredictResult } from '../server/scheduler/types.ts';
import { SymbioteStore } from '../server/store.ts';
import { detectNativeRwkvRuntime, queryRow, withTempDir, type IdRow } from './helpers.ts';

class StubPredictBridge extends RwkvSidecarBridge {
  readonly calls: number[][] = [];

  override async rpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    assert.equal(method, 'predict_cards');
    const cardIds = params.card_ids as number[];
    const timestampMs = Number(params.timestamp_ms);
    this.calls.push(cardIds);
    const response: RwkvPredictResult = {
      timestamp_ms: timestampMs,
      predictions: Object.fromEntries(cardIds.map((id) => [String(id), id / 100000])),
      skipped_unseen_card_ids: [cardIds[0]!],
      mode_used: 'fast',
      latency_ms: 1.5,
    };
    return response as T;
  }
}

describe('RWKV 大库预测分片', () => {
  it('50k 张卡超过单片上限时拆成 13 次 RPC，并完整合并预测与跳过列表', async () => {
    const bridge = new StubPredictBridge();
    const ids = Array.from({ length: 50_000 }, (_, i) => i + 1);
    const result = await bridge.predictCards(123456, ids);

    assert.equal(bridge.calls.length, 13, '50000 张卡应按 4000×12 + 2000 分 13 片');
    assert.deepEqual(
      bridge.calls.map((c) => c.length),
      [4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 2000],
    );
    assert.equal(Object.keys(result.predictions).length, 50_000, '所有分片预测必须合并');
    assert.equal(result.predictions['1'], 1 / 100000);
    assert.equal(result.predictions['50000'], 50_000 / 100000);
    assert.equal(result.skipped_unseen_card_ids.length, 13, '每片首卡跳过列表应合并');
    assert.equal(result.skipped_unseen_card_ids[0], 1);
    assert.equal(result.skipped_unseen_card_ids[12], 48_001);
    assert.equal(result.mode_used, 'fast');
    assert.equal(result.latency_ms, 19.5);
  });
});

describe('RWKV checkpoint 启动恢复', () => {
  it('保存 checkpoint 后重启优先加载，而不是全量 rebuild', async (t) => {
    const probe = detectNativeRwkvRuntime(['rwkv-v1-5k']);
    if (!probe.available) {
      t.skip(probe.reason);
      return;
    }
    await withTempDir(async (dir) => {
      const first = new SymbioteStore(dir);
      let second: SymbioteStore | null = null;
      try {
        await first.init();
        assert.equal(first.lastEngineBootSource, 'rebuild', '首次启动没有 checkpoint，应走 rebuild');

        const snap = await first.getSnapshot();
        const target = snap.cards.find((c) => c.reps > 0) ?? snap.cards[0];
        assert.ok(target, '示例库应有卡片');
        await first.submitReview({ card_id: target.id, rating: 3, duration_ms: 1200 });
        await first.saveEngineCheckpoint();
        assert.ok(fs.existsSync(path.join(dir, 'checkpoints', 'state-rwkv-v1-5k.bin')));
        assert.ok(fs.existsSync(path.join(dir, 'checkpoints', 'state-rwkv-v1-5k.manifest.json')));
        await first.close();

        second = new SymbioteStore(dir);
        await second.init();
        assert.equal(second.lastEngineBootSource, 'checkpoint', '第二次启动应加载 checkpoint');
        const after = await second.getSnapshot();
        assert.equal(after.cards.length, snap.cards.length, '恢复后卡片数量不变');
        const reviewed = after.cards.find((c) => c.id === target.id);
        assert.ok(reviewed, '复习过的卡必须还在');
        assert.ok(reviewed.reps >= target.reps + 1, '恢复后的卡片状态必须包含 checkpoint 前的复习');
        assert.ok(reviewed.rwkv_recall !== null, '恢复后 RWKV 仍能给出 R(t)');
      } finally {
        await second?.close().catch(() => {});
        await first.close().catch(() => {});
      }
    }, 'symbiote-checkpoint-');
  });

  it('checkpoint 之后新增的复习会在启动时增量重放', async (t) => {
    const probe = detectNativeRwkvRuntime(['rwkv-v1-5k']);
    if (!probe.available) {
      t.skip(probe.reason);
      return;
    }
    await withTempDir(async (dir) => {
      const first = new SymbioteStore(dir);
      let second: SymbioteStore | null = null;
      try {
        await first.init();
        const snap = await first.getSnapshot();
        const targets = snap.cards.filter((c) => !c.suspended).slice(0, 2);
        assert.equal(targets.length, 2, '示例库至少要有两张可复习卡');
        await first.submitReview({ card_id: targets[0].id, rating: 3, duration_ms: 1000 });
        await first.saveEngineCheckpoint();
        await first.submitReview({ card_id: targets[1].id, rating: 3, duration_ms: 1000 });

        second = new SymbioteStore(dir);
        await second.init();
        assert.equal(second.lastEngineBootSource, 'checkpoint', '应加载旧 checkpoint 后重放缺失复习');
        const after = await second.getSnapshot();
        const reviewed = after.cards.find((c) => c.id === targets[1].id);
        assert.ok(reviewed && reviewed.reps > 0, '缺失的那次复习必须被重放进来');
        assert.ok(reviewed.rwkv_recall !== null, '重放后仍能给出 R(t)');
      } finally {
        await second?.close().catch(() => {});
        await first.close().catch(() => {});
      }
    }, 'symbiote-checkpoint-replay-');
  });

  it('卡片数量不变但目录已变时退回全量重建，不加载过期 checkpoint', async (t) => {
    const probe = detectNativeRwkvRuntime(['rwkv-v1-5k']);
    if (!probe.available) {
      t.skip(probe.reason);
      return;
    }
    await withTempDir(async (dir) => {
      const first = new SymbioteStore(dir);
      let second: SymbioteStore | null = null;
      try {
        await first.init();
        const snap = await first.getSnapshot();
        assert.ok(snap.cards.length > 0, '示例库应有卡片');
        await first.saveEngineCheckpoint();
        await first.close();

        const raw = new DatabaseSync(path.join(dir, 'symbiote.db'));
        try {
          const victim = queryRow<IdRow>(
            raw,
            `SELECT c.id FROM cards c
             LEFT JOIN review_log r ON r.card_id = c.id
             WHERE r.id IS NULL
             ORDER BY c.created_at DESC
             LIMIT 1`,
          );
          assert.ok(victim, '需要一张没有复习记录的卡来做替换');
          raw
            .prepare(
              `INSERT INTO cards (
                 id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
                 kind, cloze_index, sync_key, front, back, context_breadcrumb,
                 state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
                 last_review_at, suspended, created_at
               )
               SELECT ?, (SELECT MAX(numeric_id) + 1 FROM cards), topic_id, extract_id, note_id,
                      numeric_note_id, numeric_deck_id, kind, cloze_index, NULL, front, back,
                      context_breadcrumb, state, due_at, stability, difficulty, reps, lapses,
                      learning_steps, scheduled_days, last_review_at, suspended, ?
               FROM cards WHERE id = ?`,
            )
            .run('crd_checkpoint_replacement', Date.now() + 1000, victim.id);
          raw.prepare('DELETE FROM cards WHERE id = ?').run(victim.id);
        } finally {
          raw.close();
        }

        second = new SymbioteStore(dir);
        await second.init();
        assert.equal(second.lastEngineBootSource, 'rebuild', '同数量换卡必须让 checkpoint 失效');
        const after = await second.getSnapshot();
        assert.equal(after.cards.length, snap.cards.length, '重建后卡片数量保持一致');
        assert.ok(
          after.cards.some((c) => c.id === 'crd_checkpoint_replacement'),
          '替换进来的卡必须被注册进引擎',
        );
      } finally {
        await second?.close().catch(() => {});
        await first.close().catch(() => {});
      }
    }, 'symbiote-checkpoint-catalog-');
  });
});
