/**
 * 大数据性能回归（2000 主题 / 10000 卡 / 50000 摘录 / 100000 复习）
 *
 * 使用纯 fsrs-6 模式隔离数据库与 JS 侧（子查询、双链倒排索引、镜像、快照序列化）复杂度回归。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { after, before, describe, it } from 'node:test';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  countRows,
  queryRow,
  queryRows,
  withTempStore,
  type ExplainPlanRow,
  type TopicBodyIdRow,
} from './helpers.ts';
import { TIERS, seedTier } from './large-fixture.ts';

const TIER = TIERS.find((t) => t.label === 'T3')!;
const LIMITS = {
  listTopics: 3000,
  listNotes: 1500,
  listExtracts: 3000,
  syncMirrorNow: 8000,
  getSnapshot: 12000,
  updateTopic: 8000,
  searchAll: 500,
  bigTopicEdit: 5000,
};

function timed<T>(fn: () => T): { ms: number; value: T } {
  const t0 = performance.now();
  const value = fn();
  return { ms: performance.now() - t0, value };
}

describe('大数据性能回归（2000 主题 / 10000 卡）', () => {
  let store: SymbioteStore;
  let dataDir: string;

  before(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-perf-test-'));
    store = new SymbioteStore(dataDir);
    seedTier(store, TIER);
    store.setSetting('scheduler_mode', 'fsrs-6');
  });

  after(async () => {
    await store?.close().catch(() => {});
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('初始化不触发全量扫描', async () => {
    const t0 = performance.now();
    await store.init();
    const ms = performance.now() - t0;
    assert.ok(ms < LIMITS.syncMirrorNow * 2, `init 用了 ${ms.toFixed(0)}ms`);
  });

  it('listTopics 在 2000 篇时保持近线性（双链倒排索引 + 子查询索引）', () => {
    const { ms, value: topics } = timed(() => store.listTopics());
    assert.equal(topics.length, TIER.topics);
    assert.ok(ms < LIMITS.listTopics, `listTopics 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.listTopics}ms`);

    assert.ok(topics.every((t) => (t.links_in ?? []).length >= 1), '每篇主题都应至少有一个 links_in');
    const topicSources = topics.reduce(
      (n, t) => n + (t.links_in ?? []).filter((l) => l.src_type === 'topic').length,
      0,
    );
    assert.equal(topicSources, TIER.topics, '主题来源入链总数应等于主题数');
    const noteSources = topics.reduce(
      (n, t) => n + (t.links_in ?? []).filter((l) => l.src_type === 'note').length,
      0,
    );
    assert.equal(noteSources, TIER.notes, '笔记来源入链总数应等于笔记数');
    assert.ok(topics.every((t) => (t.links_in ?? []).every((l) => l.src_id !== t.id)));
  });

  it('listExtracts 的 card_count 子查询走索引而不是全表扫描', () => {
    const { ms, value: extracts } = timed(() => store.listExtracts());
    assert.equal(extracts.length, TIER.extracts);
    assert.ok(ms < LIMITS.listExtracts, `listExtracts 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.listExtracts}ms`);

    const plan = queryRows<ExplainPlanRow>(
      store.db,
      'EXPLAIN QUERY PLAN SELECT COUNT(*) FROM cards c WHERE c.extract_id = ?',
      'ext_0',
    )
      .map((p) => p.detail)
      .join(' | ');
    assert.ok(!plan.includes('SCAN c'), `cards.extract_id 仍在全表扫描：${plan}`);
  });

  it('listNotes 的 links_in 与 links_out 都正确', () => {
    const { ms, value: notes } = timed(() => store.listNotes());
    assert.equal(notes.length, TIER.notes);
    assert.ok(ms < LIMITS.listNotes, `listNotes 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.listNotes}ms`);
    const resolved = notes.filter((n) => n.links_out.some((l) => l.dst_type === 'topic' && l.dst_id));
    assert.equal(resolved.length, TIER.notes, '笔记里的 [[主题]] 应全部解析到 topic id');
  });

  it('镜像同步不随主题数平方膨胀', () => {
    const { ms } = timed(() => store.syncMirrorNow());
    assert.ok(ms < LIMITS.syncMirrorNow, `syncMirrorNow 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.syncMirrorNow}ms`);
  });

  it('getSnapshot 在 2000 篇 / 10000 卡时可返回，且不超过上界', async () => {
    const t0 = performance.now();
    const snap = await store.getSnapshot();
    const ms = performance.now() - t0;
    assert.equal(snap.topics.length, TIER.topics);
    assert.equal(snap.cards.length, TIER.cards);
    assert.ok(ms < LIMITS.getSnapshot, `getSnapshot 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.getSnapshot}ms`);
    assert.ok(snap.topics.every((t) => typeof t.body === 'string' && t.body.length > 0));
  });

  it('updateTopic 改一个字：段落 uid 稳定、只动变化的段落', () => {
    const target = queryRow<TopicBodyIdRow>(
      store.db,
      "SELECT id, body FROM topics WHERE id LIKE 'top_%' LIMIT 1",
    )!;
    const beforeTopic = store.listTopics().find((t) => t.id === target.id)!;
    const marker = '第 0 篇第 5 段：';
    const edited = target.body.replace(marker, `${marker}（已编辑）`);
    assert.notEqual(edited, target.body);

    const t0 = performance.now();
    const updated = store.updateTopic(target.id, { body: edited });
    const ms = performance.now() - t0;

    assert.ok(ms < LIMITS.updateTopic, `updateTopic 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.updateTopic}ms`);
    assert.ok(updated.body.includes('（已编辑）'));

    const afterTopic = store.listTopics().find((t) => t.id === target.id)!;
    assert.equal((afterTopic.blocks ?? []).length, (beforeTopic.blocks ?? []).length, '改一个字不应增删段落');
    const changed = afterTopic.blocks!.filter(
      (b, i) => b.uid !== beforeTopic.blocks![i].uid || b.text !== beforeTopic.blocks![i].text,
    );
    assert.equal(changed.length, 1, '只应有一段文本变化');
    assert.equal(changed[0].uid, beforeTopic.blocks![5].uid, '被改段落的 uid 必须保持不变');
  });

  it('全库内容搜索在大库上仍是单次扫描量级', () => {
    const { ms, value: res } = timed(() => store.searchAll('稳定性'));
    assert.ok(ms < LIMITS.searchAll, `searchAll 用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.searchAll}ms`);
    assert.ok(res.topics.length > 0, '应能搜到内容');
  });

  it('HTTP /api/snapshot 与 /api/cards ETag 304 零序列化极速命中', async () => {
    const handleApi = createApiHandler(store);
    const server = http.createServer(async (req, res) => {
      const handled = await handleApi(req, res);
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const firstSnap = await fetch(`${baseUrl}/api/snapshot?include_bodies=0`);
      assert.equal(firstSnap.status, 200);
      const snapEtag = firstSnap.headers.get('etag');
      assert.ok(snapEtag, 'snapshot 必须返回 ETag');
      await firstSnap.arrayBuffer();

      const tSnap304 = performance.now();
      const hitSnap = await fetch(`${baseUrl}/api/snapshot?include_bodies=0`, {
        headers: { 'If-None-Match': snapEtag },
      });
      const hitSnapBuf = await hitSnap.arrayBuffer();
      const snap304Ms = performance.now() - tSnap304;
      assert.equal(hitSnap.status, 304);
      assert.equal(hitSnapBuf.byteLength, 0);
      assert.ok(snap304Ms < 50, `snapshot 304 用了 ${snap304Ms.toFixed(2)}ms`);

      const firstCards = await fetch(`${baseUrl}/api/cards`);
      assert.equal(firstCards.status, 200);
      const cardsEtag = firstCards.headers.get('etag');
      assert.ok(cardsEtag, 'cards 必须返回 ETag');
      await firstCards.arrayBuffer();

      const tCards304 = performance.now();
      const hitCards = await fetch(`${baseUrl}/api/cards`, {
        headers: { 'If-None-Match': cardsEtag },
      });
      const hitCardsBuf = await hitCards.arrayBuffer();
      const cards304Ms = performance.now() - tCards304;
      assert.equal(hitCards.status, 304);
      assert.equal(hitCardsBuf.byteLength, 0);
      assert.ok(cards304Ms < 50, `cards 304 用了 ${cards304Ms.toFixed(2)}ms`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('20000 段落的大主题改一个字仍在秒级（syncBlocks 增量写）', async () => {
    await withTempStore(
      (bigStore) => {
        bigStore.setSetting('scheduler_mode', 'fsrs-6');
        const now = Date.now();
        const paragraphs: string[] = [];
        for (let i = 0; i < 20000; i++) {
          paragraphs.push(`第 ${i} 段：记忆强度的衰减与复习间隔的调度需要一起考虑。`);
        }
        const body = paragraphs.join('\n\n');
        bigStore.db
          .prepare(
            `INSERT INTO topics (id, numeric_deck_id, title, body, source_kind, source_path, priority, a_factor,
               interval_days, due_at, read_offset, review_count, dwell_ms, pinned, status, created_at, updated_at, last_edited_at)
             VALUES ('top_big', 1, '大主题', ?, 'manual', NULL, 70, 1.8, 1.0, ?, 0, 0, 0, 0, 'open', ?, ?, ?)`,
          )
          .run(body, now, now, now, now);
        const ib = bigStore.db.prepare(
          'INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        bigStore.db.exec('BEGIN');
        for (let i = 0; i < 20000; i++) ib.run(`blk_big_${i}`, 'top_big', i, paragraphs[i], now);
        bigStore.db.exec('COMMIT');

        const edited = body.replace('第 3 段：', '第 3 段：改');
        const t0 = performance.now();
        bigStore.updateTopic('top_big', { body: edited });
        const ms = performance.now() - t0;
        assert.ok(ms < LIMITS.bigTopicEdit, `20000 段改字用了 ${ms.toFixed(0)}ms，上界 ${LIMITS.bigTopicEdit}ms`);

        const blockCount = countRows(
          bigStore.db,
          'SELECT COUNT(*) AS c FROM topic_blocks WHERE topic_id = ?',
          'top_big',
        );
        assert.equal(blockCount, 20000, '增量写不应留下孤儿段落');
      },
      { init: false, prefix: 'symbiote-perf-big-' },
    );
  });
});
