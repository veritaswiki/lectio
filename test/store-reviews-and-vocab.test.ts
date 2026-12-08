import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  clampDailyReadingBudget,
  clampReadFontSize,
  clampReadLeading,
  clampTargetRetention,
  clampUiFontScale,
} from '../server/db/context.ts';
import { SCHEMA_VERSION } from '../server/db/migrations.ts';
import { ValidationError } from '../server/errors.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  countRows,
  detectNativeRwkvRuntime,
  queryRow,
  queryRows,
  type IdRow,
  type SnoozedUntilRow,
} from './helpers.ts';

describe('store 复习调度、检索、快照缓存与语境习词', () => {
  let store: SymbioteStore;
  let dataDir: string;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-reviews-'));
    store = new SymbioteStore(dataDir);
    await store.init();
  });

  after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('复习一张卡会更新全库 R(t)（跨卡涟漪），并能位级撤销', async () => {
    const beforeSnap = await store.getSnapshot();
    const target = beforeSnap.cards.find((c) => c.reps > 0);
    assert.ok(target, '需要已复习过的卡');

    const result = await store.submitReview({ card_id: target.id, rating: 3, duration_ms: 4200 });
    assert.ok(result.reviewed_card.reps > target.reps);
    assert.ok(result.ripples.length >= 1, '至少包含被复习的那张卡');
    assert.equal(result.ripples[0].relation, 'reviewed');
    assert.ok(result.curve !== null && result.curve.points.length > 0);

    const undone = await store.undoReview();
    assert.equal(undone.undone_card_id, target.id);
    const afterUndo = await store.getSnapshot();
    const restored = afterUndo.cards.find((c) => c.id === target.id)!;
    assert.equal(restored.reps, target.reps, '撤销后复习次数回到原值');
  });

  it('实时流按 R(t) 升序排列衰减卡，新卡单独成列', async () => {
    const stream = await store.getStreamPayload({ targetRetention: 0.95, includeUnseen: true });
    const recalls = stream.urgent_cards.map((c) => c.rwkv_recall ?? c.fsrs_retrievability ?? 1);
    for (let i = 1; i < recalls.length; i++) {
      assert.ok(recalls[i] >= recalls[i - 1], '衰减卡必须按 R(t) 升序');
    }
    assert.ok(stream.urgent_cards.every((c) => (c.rwkv_recall ?? 0) < 0.95));
    assert.ok(stream.unseen_cards.every((c) => c.reps === 0));
  });

  it('子集复习按文档子树裁队列，compact 快照的计数与首卡也留在分支内', async () => {
    const folder = store.createTopic({ title: '子集复习资料夹', body: '', is_folder: true });
    const child = store.createTopic({ title: '分支内文档', body: '正文。', parent_id: folder.id, priority: 70 });
    const outside = store.createTopic({ title: '分支外文档', body: '正文。', priority: 70 });
    const inBranch = await store.createExtract({ topic_id: child.id, text: '分支内 {{c1::甲}}', block_index: 0 });
    const outBranch = await store.createExtract({ topic_id: outside.id, text: '分支外 {{c1::乙}}', block_index: 0 });
    assert.equal(inBranch.auto_cards.length, 1);
    assert.equal(outBranch.auto_cards.length, 1);

    const full = await store.getStreamPayload({ targetRetention: 0.99, includeUnseen: true, scopeTopicId: folder.id });
    const all = [...full.urgent_cards, ...full.unseen_cards, ...full.stable_cards];
    assert.ok(all.length >= 1 && all.every((c) => c.topic_id === child.id));

    const compact = await store.getSnapshot({
      targetRetention: 0.99,
      scopeTopicId: folder.id,
      compactStream: true,
      includeCards: false,
      includeBodies: false,
    });
    assert.equal(
      compact.stream.urgent_count! + compact.stream.unseen_count! + compact.stream.stable_count!,
      all.length,
    );
    assert.equal(compact.stream.stream_queue.length, 1);
    assert.equal(compact.stream.stream_queue[0]?.topic_id, child.id);

    const empty = await store.getStreamPayload({ scopeTopicId: 'top_missing' });
    assert.equal(empty.stream_queue.length, 0, '不存在的范围应排空');
  });

  it('遗忘一张卡：复习事件与记忆状态一起重置，重建后当新卡', async () => {
    const topic = store.createTopic({ title: '遗忘测试', body: '', priority: 50 });
    const extracted = await store.createExtract({ topic_id: topic.id, text: '测试遗忘 {{c1::甲}}', block_index: 0 });
    const card = extracted.auto_cards[0]!;
    await store.submitReview({ card_id: card.id, rating: 1, duration_ms: 1000 });
    assert.ok(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id) >= 1);

    const forgotten = await store.forgetCard(card.id);
    assert.ok(Number(forgotten.deleted_reviews) >= 1);

    const snapshot = await store.getSnapshot({ targetRetention: 0.95 });
    const afterCard = snapshot.cards.find((c) => c.id === card.id)!;
    assert.deepEqual(
      [afterCard.reps, afterCard.lapses, afterCard.state, afterCard.suspended],
      [0, 0, 0, 0],
    );
    assert.equal(afterCard.stability, null);
    assert.equal(afterCard.difficulty, null);
    assert.equal(afterCard.last_review_at, null);
    assert.ok(snapshot.stream.unseen_cards.some((c) => c.id === card.id));
    assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 0);
  });

  it('手动推迟单卡与按分支摊开：推迟期间退出实时流，取回后一次清空', async () => {
    const topic = store.createTopic({ title: '推迟与摊开测试', body: '', priority: 50 });
    for (let i = 1; i <= 4; i++) {
      await store.createExtract({ topic_id: topic.id, text: `摊开卡 ${i} {{c1::答案${i}}}`, block_index: 0 });
    }
    const cards = (await store.listCardsWithLiveRecall()).filter((c) => c.topic_id === topic.id);
    const single = cards[0]!;

    const snoozed = await store.snoozeCards({ cardIds: [single.id], days: 3, spread: false });
    assert.equal(snoozed.snoozed, 1);
    const snoozeRow = queryRow<SnoozedUntilRow>(store.db, 'SELECT snoozed_until FROM cards WHERE id = ?', single.id);
    assert.ok(Number(snoozeRow?.snoozed_until) > Date.now() + 2 * 86_400_000);
    const hidden = await store.getSnapshot({ targetRetention: 0.95 });
    assert.ok(!hidden.stream.unseen_cards.some((c) => c.id === single.id));

    const clearSingle = await store.snoozeCards({ cardIds: [single.id], days: 0 });
    assert.equal(clearSingle.cleared, 1);

    const spreadRes = await store.snoozeCards({ topicId: topic.id, days: 2, spread: true });
    assert.equal(spreadRes.snoozed, 4);
    const rows = queryRows<SnoozedUntilRow>(
      store.db,
      'SELECT snoozed_until FROM cards WHERE topic_id = ? ORDER BY snoozed_until',
      topic.id,
    );
    const distinctDays = new Set(rows.map((r) => Math.round((Number(r.snoozed_until) - Date.now()) / 86_400_000)));
    assert.equal(distinctDays.size, 2, '两天摊开应精确落到两个日期桶');

    const clearAll = await store.snoozeCards({ topicId: topic.id, days: 0 });
    assert.equal(clearAll.cleared, 4);
  });

  it('时间推演改变查询时刻，R(t) 随之下降', async () => {
    const now = await store.getStreamPayload({ targetRetention: 0.5 });
    const future = await store.getStreamPayload({ targetRetention: 0.5, horizonSec: 30 * 86_400 });
    const recallOf = (c: (typeof now.stable_cards)[number]) => c.rwkv_recall ?? c.fsrs_retrievability;
    const pick = (s: typeof now) =>
      s.stable_cards.concat(s.urgent_cards).find((c) => c.reps > 0 && recallOf(c) !== null);
    const a = pick(now);
    const b = pick(future);
    assert.ok(a && b, '应有可比较的已复习卡片');
    assert.ok((recallOf(b) ?? 1) <= (recallOf(a) ?? 0) + 1e-6);
  });

  it('原子笔记内联卡增量同步、预测缓存失效（bumpPredictionEpoch）与已复习孤儿挂起', async () => {
    await store.listCardsWithLiveRecall();
    const created = await store.createNote({
      title: '同步测试',
      body: '甲 :: 乙\n问题 >> 答案\n保留概念 :: 初始定义',
    });
    assert.equal(created.synced_cards.length, 3);
    const reviewedOrphan = created.synced_cards.find((c) => c.kind === 'concept' && c.front === '甲')!;
    await store.submitReview({ card_id: reviewedOrphan.id, rating: 3, duration_ms: 1500 });
    await store.listCardsWithLiveRecall();

    const updated = await store.updateNote(created.note.id, {
      body: '保留概念 :: 新定义\n新问答 >> 新答案',
      reason: '删旧条目并新增一条问答',
    });
    assert.equal(updated.synced_cards.length, 2, '活跃内联卡应剩 2 张');

    const allCards = await store.listCardsWithLiveRecall();
    assert.ok(allCards.some((c) => c.front === '新问答' && c.back === '新答案'));
    assert.ok(!allCards.some((c) => c.front === '问题'), '未复习的孤儿内联卡应被物理删除');
    assert.equal(allCards.find((c) => c.id === reviewedOrphan.id)!.suspended, 1);

    const revisions = store.getNoteRevisions(created.note.id);
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].reason, '删旧条目并新增一条问答');
  });

  it('revlog 导出为官方列序，可直接喂优化器', () => {
    const csv = store.exportRevlogCsv();
    const [header] = csv.split('\n');
    assert.equal(header, 'card_id,review_time,review_rating,review_state,review_duration,pre_rwkv_recall,deck_name');
    const rows = csv.trim().split('\n').slice(1);
    assert.ok(rows.length > 0);
    const cols = rows[0].split(',');
    assert.ok(Number(cols[1]) > 1_600_000_000_000);
    assert.ok([1, 2, 3, 4].includes(Number(cols[2])));
  });

  it('多挖空兄弟卡连续复习（含 FSRS-6 模式切换验证）', async () => {
    const topic = store.createTopic({ title: '兄弟卡连续复习测试', body: '', priority: 60 });
    const multi = await store.createExtract({
      topic_id: topic.id,
      text: '{{c1::Priority}} 与 {{c2::A-Factor}} 构成阅读侧双参数',
      block_index: 0,
    });
    assert.equal(multi.auto_cards.length, 2);

    const fsrsSnap = await store.switchEngine('fsrs-6');
    assert.equal(fsrsSnap.engine.effective_mode, 'fsrs-6');
    assert.equal(fsrsSnap.engine.worker_alive, true);
    assert.equal(store.rwkv.isAlive, false, '纯 FSRS-6 模式下 Python 侧车应停机');

    const rev1 = await store.submitReview({ card_id: multi.auto_cards[0]!.id, rating: 3, duration_ms: 1200 });
    const rev2 = await store.submitReview({ card_id: multi.auto_cards[1]!.id, rating: 4, duration_ms: 1100 });
    assert.equal(rev1.reviewed_card.reps, 1);
    assert.equal(rev2.reviewed_card.reps, 1, '同毫秒创建的兄弟卡必须能无冲突连续复习');
  });

  it('三套 RWKV 权重热切换（含 v5o 多挖空兄弟卡连续复习）与 FSRS-6 对照切换', async (t) => {
    const probe = detectNativeRwkvRuntime(['rwkv-v1-5k', 'rwkv-v1-100', 'rwkv-v5o']);
    if (!probe.available) {
      t.skip(probe.reason);
      return;
    }

    const topic = store.createTopic({ title: 'v5o 兄弟卡测试', body: '', priority: 60 });
    const multi = await store.createExtract({
      topic_id: topic.id,
      text: '{{c1::Priority}} 与 {{c2::A-Factor}} 构成阅读侧双参数',
      block_index: 0,
    });
    assert.equal(multi.auto_cards.length, 2);

    const v5oSnap = await store.switchEngine('rwkv-v5o');
    assert.equal(v5oSnap.engine.active_mode, 'rwkv-v5o');
    assert.equal(v5oSnap.engine.worker_alive, true);
    const rev1 = await store.submitReview({ card_id: multi.auto_cards[0]!.id, rating: 3, duration_ms: 1200 });
    const rev2 = await store.submitReview({ card_id: multi.auto_cards[1]!.id, rating: 4, duration_ms: 1100 });
    assert.equal(rev1.reviewed_card.reps, 1);
    assert.equal(rev2.reviewed_card.reps, 1, 'v5o 下同毫秒创建的兄弟卡必须能无冲突连续复习');

    for (const mode of ['rwkv-v1-100', 'fsrs-6', 'rwkv-v1-5k'] as const) {
      const snap = await store.switchEngine(mode);
      assert.equal(snap.engine.active_mode, mode);
      assert.equal(snap.engine.worker_alive, true);
      assert.equal(store.rwkv.isAlive, mode !== 'fsrs-6', '纯 FSRS-6 模式下 Python 侧车应停机');
    }
  });

  it('⌘K 搜索命中三类内容，FTS5 trigram 支持中文子串且短词平滑回退', async () => {
    const token = '量子纠缠检索词';
    const topic = store.createTopic({
      title: `主题命中 ${token}`,
      body: `正文再提一次 ${token}，纠缠态不能超光速传信。`,
      priority: 60,
    });
    const note = await store.createNote({ title: `笔记 ${token}`, body: `笔记正文 ${token}` });
    const made = await store.createCard({
      topic_id: topic.id,
      kind: 'qa',
      front: `卡片正面 ${token}？`,
      back: `卡片背面 ${token}`,
    });

    const res = store.searchAll(token);
    assert.equal(res.topics[0]?.id, topic.id);
    assert.equal(res.notes[0]?.id, note.note.id);
    assert.equal(res.cards[0]?.id, made.cards[0]!.id);
    assert.equal(res.cards[0]?.topic_id, topic.id);
    assert.deepEqual(store.searchAll(''), { topics: [], notes: [], cards: [] });
    assert.deepEqual(store.searchAll('   ').topics, []);
    assert.ok(store.searchAll('rwkv').topics.length > 0);

    const direct = queryRows<IdRow>(store.db, 'SELECT id FROM search_topics WHERE search_topics MATCH ?', '"纠缠态"');
    assert.ok(direct.some((r) => r.id === topic.id));
    assert.ok(store.searchAll('纠缠态').topics.some((r) => r.id === topic.id), '3 字子串走 FTS');
    assert.ok(store.searchAll('纠缠').topics.some((r) => r.id === topic.id), '2 字短词回退 instr');

    store.updateTopic(topic.id, { body: '改写后：局域性仍然存在。' });
    assert.ok(store.searchAll('仍然存在').topics.some((r) => r.id === topic.id));
    await store.deleteCard(made.cards[0]!.id);
    store.deleteTopic(topic.id);
    assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM search_topics WHERE id = ?', topic.id), 0);
  });

  it('静态快照缓存失效、按需省略正文（include_bodies=0）与紧凑流（compact_stream=1）', async () => {
    const first = await store.getSnapshot();
    const cached = await store.getSnapshot();
    assert.equal(cached.topics.length, first.topics.length);

    const target = first.cards.find((c) => c.reps > 0 && !c.suspended && c.topic_id)!;
    const review = await store.submitReview({ card_id: target.id, rating: 3, duration_ms: 2500 });
    const afterReview = await store.getSnapshot();
    assert.equal(afterReview.cards.find((c) => c.id === target.id)!.reps, review.reviewed_card.reps);

    const topicBefore = afterReview.topics.find((t) => t.id === target.topic_id)!;
    const probe = await store.createCard({ topic_id: topicBefore.id, kind: 'qa', front: '缓存失效探针？', back: '探针' });
    const afterCard = await store.getSnapshot();
    assert.equal(afterCard.topics.find((t) => t.id === topicBefore.id)!.card_count, topicBefore.card_count + 1);
    await store.deleteCard(probe.cards[0]!.id);

    const full = await store.getSnapshot();
    const compact = await store.getSnapshot({ includeBodies: false, includeCards: false, compactStream: true });
    assert.ok(compact.topics.every((t) => t.body === '' && t.body_loaded === false));
    assert.ok(compact.reading_queue.every((t) => t.body === '' && t.body_loaded === false));
    assert.equal(compact.cards.length, 0);
    assert.equal(compact.cards_loaded, false);
    assert.equal(compact.stream.urgent_count, full.stream.urgent_cards.length);
    assert.equal(compact.stream.unseen_count, full.stream.unseen_cards.length);
    assert.equal(compact.stream.stable_count, full.stream.stable_cards.length);
    assert.equal(compact.stream.urgent_cards.length, 0);
    assert.equal(compact.stream.stream_queue.length, Math.min(1, full.stream.stream_queue.length));

    const source = full.topics.find((t) => (t.blocks ?? []).length > 0)!;
    assert.equal(store.getTopic(source.id)?.body, source.body);
    assert.equal(store.getTopic('top_missing'), null);
  });

  it('深度健康检查、设置项边界钳制与 FSRS target_retention 实时重建', async () => {
    const h = store.health();
    assert.deepEqual([h.db_ok, h.schema_version, h.mirror_ok, h.data_dir_writable], [true, SCHEMA_VERSION, true, true]);
    assert.ok(['checkpoint', 'rebuild', 'fsrs', 'fsrs-fallback'].includes(h.engine_boot_source));

    assert.deepEqual([clampTargetRetention(0.2), clampTargetRetention(1.5)], [0.7, 0.99]);
    assert.equal(clampDailyReadingBudget(0), 8);
    assert.deepEqual([clampReadFontSize(8), clampReadFontSize(40)], [14, 26]);
    assert.deepEqual([clampReadLeading(0.8), clampUiFontScale(3)], [1.4, 1.4]);

    await store.switchEngine('fsrs-6');
    try {
      const topic = store.createTopic({ title: 'FSRS 保留率重建', body: '', priority: 50 });
      const cLow = (await store.createCard({ topic_id: topic.id, kind: 'qa', front: '低保留率？', back: '甲' })).cards[0]!;
      const cHigh = (await store.createCard({ topic_id: topic.id, kind: 'qa', front: '高保留率？', back: '乙' })).cards[0]!;

      store.setSetting('target_retention', '0.72');
      assert.equal(store.targetRetention, 0.72);
      const rLow = await store.submitReview({ card_id: cLow.id, rating: 4, duration_ms: 1000 });

      store.setSetting('target_retention', '0.97');
      assert.equal(store.targetRetention, 0.97);
      const rHigh = await store.submitReview({ card_id: cHigh.id, rating: 4, duration_ms: 1000 });

      const lowInterval = rLow.reviewed_card.due_at - (rLow.reviewed_card.last_review_at ?? 0);
      const highInterval = rHigh.reviewed_card.due_at - (rHigh.reviewed_card.last_review_at ?? 0);
      assert.ok(lowInterval > highInterval, '调高 target_retention 后 FSRS 引擎必须实时重建并缩短间隔');
    } finally {
      store.setSetting('target_retention', '0.90');
      if (detectNativeRwkvRuntime(['rwkv-v1-5k']).available) {
        await store.switchEngine('rwkv-v1-5k');
      }
    }
  });

  it('词状态全局生效，语境卡按「词 + 文档」幂等并锚定段落', async () => {
    const topic = store.createTopic({
      title: '语境习词测试 A',
      body: 'The ephemeral glow faded. Another ephemeral moment came.',
    });
    const blockUid = store.listTopics().find((t) => t.id === topic.id)!.blocks?.[0]?.uid ?? null;
    assert.ok(blockUid);

    const word = store.upsertVocab({
      word: 'ephemeral',
      meaning: '短暂的',
      status: 'learning',
      topic_id: topic.id,
      block_uid: blockUid,
      sentence: 'The ephemeral glow faded.',
    });
    assert.equal(word.status, 'learning');
    assert.equal(store.listVocab(topic.id).words.find((w) => w.normalized === 'ephemeral')?.topic_count, 2);

    const first = await store.createVocabCard(word.id, {
      topic_id: topic.id,
      block_uid: blockUid,
      sentence: 'The ephemeral glow faded.',
    });
    assert.equal(first.card.kind, 'vocab');
    assert.match(first.card.front, /\{\{c1::ephemeral\}\}/);
    assert.equal(first.card.block_uid, blockUid);
    assert.equal(first.card.vocab_word_id, word.id);

    const second = await store.createVocabCard(word.id, { topic_id: topic.id });
    assert.equal(second.card.id, first.card.id, '同词同文档不重复制卡');

    const topicB = store.createTopic({ title: '语境习词测试 B', body: 'An ephemeral thought appeared.' });
    store.updateVocab(word.id, { status: 'known' });
    assert.equal(store.lookupVocab('ephemeral', topicB.id).word?.status, 'known');
  });

  it('并发 submitReview 严格串行化，不丢失更新且时间戳单调递增', async () => {
    const topic = store.createTopic({ title: '并发复习测试', body: '', priority: 60 });
    const card = (await store.createCard({
      topic_id: topic.id,
      kind: 'qa',
      front: '并发提交问题？',
      back: '并发提交答案',
    })).cards[0]!;

    const [firstRes, secondRes] = await Promise.all([
      store.submitReview({ card_id: card.id, rating: 3, duration_ms: 1200 }),
      store.submitReview({ card_id: card.id, rating: 4, duration_ms: 1000 }),
    ]);

    assert.equal(
      countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id),
      2,
    );
    assert.equal(firstRes.reviewed_card.reps, 1);
    assert.equal(secondRes.reviewed_card.reps, 2);
    assert.ok(firstRes.reviewed_card.last_review_at !== null);
    assert.ok(secondRes.reviewed_card.last_review_at !== null);
    assert.ok(secondRes.reviewed_card.last_review_at > firstRes.reviewed_card.last_review_at);
    assert.ok(secondRes.reviewed_card.stability !== null && secondRes.reviewed_card.stability > 0);
  });

  it('并发 undoReview 严格串行化且无记录时抛出 ValidationError', async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-undo-race-'));
    const localStore = new SymbioteStore(localDir);
    try {
      await localStore.init();
      await localStore.switchEngine('fsrs-6');
      localStore.db.exec('DELETE FROM review_log');

      const topic = localStore.createTopic({ title: '并发撤销测试', body: '', priority: 50 });
      const card = (await localStore.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: '并发撤销问题？',
        back: '并发撤销答案',
      })).cards[0]!;

      await localStore.submitReview({ card_id: card.id, rating: 3, duration_ms: 1200 });
      await localStore.submitReview({ card_id: card.id, rating: 4, duration_ms: 1000 });
      assert.equal(
        countRows(localStore.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id),
        2,
      );

      const [u1, u2] = await Promise.all([localStore.undoReview(), localStore.undoReview()]);
      assert.equal(u1.undone_card_id, card.id);
      assert.equal(u2.undone_card_id, card.id);
      assert.equal(
        countRows(localStore.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id),
        0,
      );

      const afterCards = await localStore.listCardsWithLiveRecall();
      const restored = afterCards.find((c) => c.id === card.id)!;
      assert.equal(restored.reps, 0);

      await assert.rejects(() => localStore.undoReview(), ValidationError);
    } finally {
      await localStore.close();
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  it('submitReview 对非有限 target_retention 执行边界钳制', async () => {
    const topic = store.createTopic({ title: '非有限保留率测试', body: '', priority: 50 });
    const card = (await store.createCard({
      topic_id: topic.id,
      kind: 'qa',
      front: 'NaN 保留率？',
      back: '安全回退',
    })).cards[0]!;

    const res = await store.submitReview({
      card_id: card.id,
      rating: 3,
      duration_ms: 1500,
      target_retention: Number.NaN,
    });
    assert.ok(Number.isFinite(res.reviewed_card.due_at));
    assert.ok(res.curve !== null && res.curve.points.length > 0);
    assert.ok(res.curve.points.every((pt) => Number.isFinite(pt.fsrs_prob) && (pt.rwkv_prob === null || Number.isFinite(pt.rwkv_prob))));
  });

  it('exportRevlogCsv 遵循 RFC 4180 转义并中和表格公式注入', async () => {
    const topic = store.createTopic({
      title: '=SUM(1,2) "Quoted" Deck',
      body: '',
      priority: 50,
    });
    const card = (await store.createCard({
      topic_id: topic.id,
      kind: 'qa',
      front: 'CSV 安全导出？',
      back: '安全转义',
    })).cards[0]!;
    await store.submitReview({ card_id: card.id, rating: 3, duration_ms: 1300 });

    const csv = store.exportRevlogCsv();
    const lines = csv.trim().split('\n');
    const row = lines.find((line) => line.startsWith(`${card.numeric_id},`));
    assert.ok(row, '导出 CSV 应包含该卡片记录');
    assert.ok(!row.includes('\\"'), '不应出现 JSON 风格的反斜杠引号转义');
    assert.ok(row.endsWith(',"\'=SUM(1,2) ""Quoted"" Deck"'));
    const prefixCols = row.slice(0, row.indexOf(',"')).split(',');
    assert.equal(prefixCols.length, 6);
  });

  it('triageLeechCard split 原子建卡、挂起原卡并支持一键撤销', async () => {
    const topic = store.createTopic({ title: '顽固卡原子拆分测试', body: '正文。', priority: 60 });
    const extracted = await store.createExtract({
      topic_id: topic.id,
      text: '顽固原卡 {{c1::原答案}}',
      block_index: 0,
    });
    const origCard = extracted.auto_cards[0]!;

    const splitRes = await store.triageLeechCard(origCard.id, {
      action: 'split',
      split_cards: [
        { front: '拆分挖空 {{c1::原子甲}}', back: '' },
        { front: '拆分问答乙？', back: '原子乙' },
      ],
    });

    assert.ok(splitRes.updated_card !== null);
    assert.equal(splitRes.updated_card.id, origCard.id);
    assert.equal(splitRes.updated_card.suspended, 1);
    assert.equal(splitRes.created_cards.length, 2);
    assert.equal(splitRes.created_cards[0]!.kind, 'cloze');
    assert.equal(splitRes.created_cards[1]!.kind, 'qa');
    for (const created of splitRes.created_cards) {
      assert.equal(created.topic_id, origCard.topic_id);
      assert.equal(created.extract_id, origCard.extract_id);
      assert.ok(created.numeric_id > 0);
    }

    await store.undoLastAction();
    const afterUndo = await store.listCardsWithLiveRecall();
    const restoredOrig = afterUndo.find((c) => c.id === origCard.id)!;
    assert.equal(restoredOrig.suspended, 0);
    for (const created of splitRes.created_cards) {
      assert.ok(!afterUndo.some((c) => c.id === created.id));
    }
  });
});
