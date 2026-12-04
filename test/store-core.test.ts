import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SymbioteStore } from '../server/store.ts';
import { countRows, queryRow, type TextRow } from './helpers.ts';

describe('store 核心域：导览、文档树、段落锚点、镜像与双链', () => {
  let store: SymbioteStore;
  let dataDir: string;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-core-'));
    store = new SymbioteStore(dataDir);
    await store.init();
  });

  after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('首次启动自建示例导览，且卡片全部来自渐进阅读', async () => {
    const snap = await store.getSnapshot();
    assert.ok(snap.topics.length >= 3, '示例主题应已建立');
    assert.ok(snap.cards.length >= 4, '示例卡片应已建立');
    assert.equal(snap.telemetry.cards_from_reading_ratio, 1, '示例卡全部挂在主题/摘录上');
  });

  it('文件夹节点不进入阅读队列，父子移动防环，删文件夹会提升子节点', () => {
    const folder = store.createTopic({
      title: '测试资料夹',
      body: '',
      priority: 70,
      is_folder: true,
    });
    const child = store.createTopic({
      title: '资料夹里的文档',
      body: '正文',
      priority: 70,
      parent_id: folder.id,
    });
    assert.equal(folder.is_folder, 1);
    assert.equal(child.parent_id, folder.id);

    const queue = store.getReadingQueue();
    assert.ok(!queue.some((t) => t.id === folder.id), '文件夹不是可阅读文档');
    assert.ok(queue.some((t) => t.id === child.id), '子文档仍应进阅读队列');
    assert.deepEqual(store.searchAll('测试资料夹').topics, [], '文件夹不进内容搜索');

    assert.throws(
      () => store.updateTopic(folder.id, { parent_id: child.id }),
      /子树/,
      '不能把祖先拖进自己的子树',
    );

    store.deleteTopic(folder.id);
    const promoted = store.listTopics().find((t) => t.id === child.id)!;
    assert.equal(promoted.parent_id, null, '删文件夹后子文档提升到根，不能成为孤儿');
    store.deleteTopic(child.id);
  });

  it('同级拖拽用 tree_order 原子重排，并继续阻止拖进自己的子树', () => {
    const folder = store.createTopic({ title: '排序测试夹', body: '', is_folder: true });
    const a = store.createTopic({ title: 'A', body: '', priority: 90, parent_id: folder.id });
    const b = store.createTopic({ title: 'B', body: '', priority: 80, parent_id: folder.id });
    const c = store.createTopic({ title: 'C', body: '', priority: 70, parent_id: folder.id });

    const ordered = () =>
      store
        .listTopics()
        .filter((t) => t.parent_id === folder.id)
        .sort((x, y) => x.tree_order - y.tree_order)
        .map((t) => t.id);

    store.moveTopic(c.id, { parent_id: folder.id, before_id: a.id });
    assert.deepEqual(ordered(), [c.id, a.id, b.id]);
    store.moveTopic(a.id, { parent_id: folder.id, after_id: b.id });
    assert.deepEqual(ordered(), [c.id, b.id, a.id]);
    assert.throws(
      () => store.moveTopic(folder.id, { parent_id: c.id }),
      /子树/,
      '换父级也要做环检测',
    );

    store.deleteTopic(folder.id);
    for (const id of [a.id, b.id, c.id]) store.deleteTopic(id);
  });

  it('改正文：开头插一段，已有摘录仍锚在原来那段', async () => {
    const topic = store.createTopic({
      title: '锚点回归测试',
      body: '第一段：这是要被摘录的原文。\n\n第二段：这是另一段。',
      priority: 60,
    });
    const res = await store.createExtract({
      topic_id: topic.id,
      text: '这是要被摘录的原文',
      block_index: 0,
    });
    const before = res.extract;
    assert.equal(before.block_index, 0);
    assert.ok(before.block_uid, '摘录必须锚到段落 uid');

    store.updateTopic(topic.id, {
      body: '零：全新插入的开头段落，讲的是背景。\n\n第一段：这是要被摘录的原文。\n\n第二段：这是另一段，稍微改几个字。',
    });

    const after = store.listExtracts(topic.id);
    const mine = after.find((e) => e.id === before.id)!;
    assert.equal(mine.block_uid, before.block_uid, 'uid 必须不变——这才是稳定身份');
    assert.equal(mine.block_index, 1, '位置投影应变成第 2 段（下标 1）');

    const blk = queryRow<TextRow>(
      store.db,
      'SELECT text FROM topic_blocks WHERE uid = ?',
      before.block_uid!,
    );
    assert.ok(blk?.text.includes('这是要被摘录的原文'), 'uid 必须指向真正含有该文字的段落');
  });

  it('删掉摘录所在的那一段：摘录降级为未锚定，但不丢内容', async () => {
    const topic = store.createTopic({
      title: '删段测试',
      body: '甲段：会被删掉的内容。\n\n乙段：留下的内容。',
      priority: 50,
    });
    const res = await store.createExtract({
      topic_id: topic.id,
      text: '会被删掉的内容',
      block_index: 0,
    });
    store.updateTopic(topic.id, { body: '乙段：留下的内容。' });
    const mine = store.listExtracts(topic.id).find((e) => e.id === res.extract.id)!;
    assert.equal(mine.block_uid, null, '段落没了，锚点应置空');
    assert.match(mine.text, /会被删掉的内容/, '摘录正文本身不能丢');
  });

  it('统一 Vault 镜像落盘且包含 reading/、index.md、AGENTS.md 与 log.md', () => {
    const files = store.syncMirrorNow();
    assert.equal(store.mirrorDir, store.vaultDir, 'mirrorDir 与 vaultDir 已统一');
    assert.equal(files.mirror_dir, store.vaultDir);
    assert.ok(files.file_count > 0);
    const readingDir = path.join(store.vaultDir, 'reading');
    assert.ok(fs.existsSync(readingDir));
    assert.ok(fs.existsSync(path.join(store.vaultDir, 'index.md')));
    assert.ok(fs.existsSync(path.join(store.vaultDir, 'AGENTS.md')));
    const indexMd = fs.readFileSync(path.join(store.vaultDir, 'index.md'), 'utf8');
    assert.match(indexMd, /Lectio 本地知识库全局摘要索引/);
    const overview = fs.readFileSync(path.join(store.vaultDir, 'cards-overview.md'), 'utf8');
    assert.match(overview, /间隔重复卡片总览/);
  });

  it('新建主题 → 摘录 → 自动制卡 → 摘录状态提升', async () => {
    const topic = store.createTopic({
      title: '测试主题',
      body: '第一段。\n\n第二段含 {{c1::挖空词}} 用于自动成卡。',
      priority: 88,
    });
    const res = await store.createExtract({
      topic_id: topic.id,
      text: '最小信息原则要求 {{c1::一张卡只问一件事}}',
      block_index: 1,
    });
    assert.equal(res.auto_cards.length, 1, '摘录里带挖空应自动制卡');
    assert.equal(res.auto_cards[0].kind, 'cloze');
    assert.equal(res.extract.status, 'promoted');
    assert.match(res.extract.id, /^ext_/);
  });

  it('Reference 写入主题、卡片出处与 Markdown 镜像', async () => {
    const topic = store.createTopic({
      title: '参考测试',
      body: '',
      reference: '作者 A，2020，某期刊',
      priority: 50,
    });
    assert.equal(topic.reference, '作者 A，2020，某期刊');
    const updated = store.updateTopic(topic.id, { reference: '作者 B，2021，另一期刊' });
    assert.equal(updated.reference, '作者 B，2021，另一期刊');
    const extracted = await store.createExtract({
      topic_id: topic.id,
      text: '参考卡 {{c1::出处}}',
      block_index: 0,
    });
    const card = (await store.listCardsWithLiveRecall()).find(
      (c) => c.id === extracted.auto_cards[0]!.id,
    )!;
    assert.equal(card.reference, '作者 B，2021，另一期刊');

    store.syncMirror();
    const readingDir = path.join(store.vaultDir, 'reading');
    const file = fs
      .readdirSync(readingDir)
      .find((name) => name.includes('参考测试'))!;
    assert.ok(file, '统一 Vault reading/ 目录下应存在参考测试.md');
    const vaultMd = fs.readFileSync(path.join(readingDir, file), 'utf8');
    assert.match(vaultMd, /reference: "作者 B，2021，另一期刊"/);
  });

  it('MOC 编号双链 [[01-工具一-...]] 在 listTopics 与 getTopic().links_in O(1) 倒排索引中一致解析', async () => {
    const target = store.createTopic({
      title: '工具一 · 行为预判与动力学总览',
      body: '正文解说。',
      priority: 80,
    });
    const moc = store.createTopic({
      title: '动力学目录 MOC',
      body: '入口：[[01-工具一-行为预判与动力学总览]]',
      priority: 85,
    });
    const noteRes = await store.createNote({
      title: 'MOC 关联笔记',
      body: '参见 [[01-工具一-行为预判与动力学总览]] 与 [[不存在的目标]]',
    });

    const refreshedTarget = store.listTopics().find((t) => t.id === target.id)!;
    const incomingIds = (refreshedTarget.links_in ?? []).map((l) => `${l.src_type}:${l.src_id}`);
    assert.ok(incomingIds.includes(`topic:${moc.id}`), 'MOC 主题编号双链应计入目标 links_in');
    assert.ok(
      incomingIds.includes(`note:${noteRes.note.id}`),
      '原子笔记编号双链应计入目标 links_in',
    );

    const directTopic = store.getTopic(target.id)!;
    const directIds = (directTopic.links_in ?? []).map((l) => `${l.src_type}:${l.src_id}`);
    assert.deepEqual(
      directIds.sort(),
      incomingIds.sort(),
      'getTopic().links_in O(1) 倒排查询应与 listTopics() 完全一致',
    );

    const refreshedNote = store.listNotes().find((n) => n.id === noteRes.note.id)!;
    assert.deepEqual(refreshedNote.links_out, [
      {
        dst_title: '01-工具一-行为预判与动力学总览',
        dst_id: target.id,
        dst_type: 'topic',
      },
      {
        dst_title: '不存在的目标',
        dst_id: null,
        dst_type: null,
      },
    ]);
  });

  it('read_font_family 设置默认 serif，支持切至 sans 并对非法值回退 serif', () => {
    assert.equal(store.readFontFamily, 'serif');
    assert.equal(store.getSettings().read_font_family, 'serif');

    const updated = store.updateSettings({ read_font_family: 'sans' });
    assert.equal(updated.read_font_family, 'sans');
    assert.equal(store.readFontFamily, 'sans');

    const fallback = store.updateSettings({ read_font_family: 'comic-sans' });
    assert.equal(fallback.read_font_family, 'serif');
    assert.equal(store.readFontFamily, 'serif');
  });

  it('清空为空白工作区后所有核心表（含 topic_blocks）零残留', async () => {
    const snap = await store.resetWorkspace(false);
    assert.equal(snap.topics.length, 0);
    assert.equal(snap.cards.length, 0);
    assert.equal(snap.extracts.length, 0);
    assert.equal(snap.notes.length, 0);
    assert.equal(snap.telemetry.total_cards_count, 0);
    assert.equal(store.listVocab(null).words.length, 0, '清空工作区也要清掉全局词表');

    const tables = [
      'topics',
      'topic_blocks',
      'extracts',
      'cards',
      'notes',
      'note_revisions',
      'review_log',
      'vocab_words',
      'vocab_occurrences',
      'reading_events',
      'seq_counters',
    ];
    for (const table of tables) {
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM ${table}`),
        0,
        `${table} 应被彻底清空`,
      );
    }
  });
});
