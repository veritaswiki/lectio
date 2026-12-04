import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SymbioteStore } from '../server/store.ts';
import { SYMBIOTE_TEXTBOOK } from '../server/textbook.ts';
import {
  collectBranchTopicIds,
  computeConceptGroups,
  computeNeuralReviewGraph,
  resolveEffectiveConceptId,
} from '../shared/concepts.ts';
import type { AtomicNote, Topic } from '../shared/types.ts';
import {
  computeOrpIndex,
  formatRsvpRemaining,
  maskLearningWordsInSegment,
  segmentTextForBionic,
  splitBionicWord,
  tokenizeRsvp,
} from '../src/lib/tingyue.ts';

function makeTopic(overrides: Partial<Topic> & { id: string; title: string }): Topic {
  const now = Date.now();
  return {
    id: overrides.id,
    numeric_deck_id: overrides.numeric_deck_id ?? 1,
    parent_id: overrides.parent_id ?? null,
    title: overrides.title,
    body: overrides.body ?? '',
    source_kind: overrides.source_kind ?? 'manual',
    source_path: overrides.source_path ?? null,
    reference: overrides.reference ?? '',
    is_folder: overrides.is_folder ?? 0,
    is_concept: overrides.is_concept ?? 0,
    tree_order: overrides.tree_order ?? 0,
    priority: overrides.priority ?? 70,
    a_factor: overrides.a_factor ?? 2.0,
    interval_days: overrides.interval_days ?? 1,
    due_at: overrides.due_at ?? now,
    read_at: overrides.read_at ?? null,
    read_offset: overrides.read_offset ?? 0,
    read_point_text: overrides.read_point_text ?? null,
    review_count: overrides.review_count ?? 0,
    dwell_ms: overrides.dwell_ms ?? 0,
    pinned: overrides.pinned ?? 0,
    status: overrides.status ?? 'open',
    created_at: overrides.created_at ?? now,
    updated_at: overrides.updated_at ?? now,
    last_edited_at: overrides.last_edited_at ?? 0,
    extract_count: overrides.extract_count ?? 0,
    card_count: overrides.card_count ?? 0,
    links_in: overrides.links_in ?? [],
  };
}

describe('听阅 (TingYue) 核心阅读训练纯函数', () => {
  it('仿生阅读 splitBionicWord 与 segmentTextForBionic 保持原文无损与锚点比例', () => {
    const w = splitBionicWord('incremental');
    assert.equal(w.prefix + w.rest, 'incremental');
    assert.ok(w.prefix.length >= 4 && w.prefix.length <= 6);

    const shortW = splitBionicWord('the');
    assert.equal(shortW.prefix, 't');
    assert.equal(shortW.rest, 'he');

    const segs = segmentTextForBionic('Progressive reading 结合 FSRS-6 算法。');
    const reconstructed = segs.map((s) => s.prefix + s.rest).join('');
    assert.equal(reconstructed, 'Progressive reading 结合 FSRS-6 算法。');
    assert.ok(segs.some((s) => s.kind === 'word' && s.prefix.length > 0 && s.rest.length > 0));
  });

  it('语境完形填空 maskLearningWordsInSegment 仅遮蔽学习中词条且大小写无关', () => {
    const learning = new Set(['incremental', 'consolidation']);
    const tokens = maskLearningWordsInSegment(
      'Incremental reading accelerates memory consolidation in practice.',
      learning,
    );
    const masked = tokens.filter((t) => t.kind === 'masked');
    assert.deepEqual(
      masked.map((t) => t.normalized),
      ['incremental', 'consolidation'],
    );
    assert.equal(tokens.map((t) => t.text).join(''), 'Incremental reading accelerates memory consolidation in practice.');
  });

  it('RSVP 快速阅读支持中英文混合分块、ORP 中心定位与标点停顿加权', () => {
    assert.equal(computeOrpIndex('a'), 0);
    assert.equal(computeOrpIndex('read'), 1);
    assert.equal(computeOrpIndex('knowledge'), 2);

    const tokens = tokenizeRsvp([
      'SuperMemo 渐进阅读把材料拆成最小单元。',
      'Active recall strengthens [[Memory Consolidation|记忆巩固]] and {{c1::retrievability}}!',
    ]);
    assert.ok(tokens.length >= 8);
    assert.ok(tokens.some((t) => t.text.includes('。') && t.pauseWeight >= 1.8));
    assert.ok(tokens.some((t) => t.text.includes('retrievability!')));
    assert.equal(formatRsvpRemaining(150, 300), '30s');
    assert.equal(formatRsvpRemaining(450, 300), '1m 30s');
  });
});

describe('SuperMemo 概念组、Hook 解析与神经联想扩散激活', () => {
  it('能正确向上解析所属概念、汇总子树统计并运行 2-hop 神经扩散激活', () => {
    const root = makeTopic({ id: 'c_root', title: '渐进认知工程', is_folder: 1, is_concept: 1 });
    const ch1 = makeTopic({
      id: 't_1',
      title: '增量阅读核心',
      parent_id: 'c_root',
      priority: 90,
      card_count: 3,
      body: '深入理解 [[记忆巩固理论]] 是关键。',
    });
    const ch2 = makeTopic({
      id: 't_2',
      title: '记忆巩固理论',
      parent_id: null,
      priority: 80,
      card_count: 2,
      body: '与 [[睡眠节律与检索]] 密切相关。',
    });
    const ch3 = makeTopic({
      id: 't_3',
      title: '睡眠节律与检索',
      parent_id: null,
      priority: 75,
      body: '两跳关联到的睡眠研究。',
    });

    const topics = [root, ch1, ch2, ch3];
    const map = new Map(topics.map((t) => [t.id, t]));
    assert.equal(resolveEffectiveConceptId('t_1', map), 'c_root');
    assert.equal(resolveEffectiveConceptId('t_3', map), null);
    assert.deepEqual(collectBranchTopicIds('c_root', topics).sort(), ['c_root', 't_1']);

    const groups = computeConceptGroups(topics, 'c_root');
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.concept.id, 'c_root');
    assert.equal(groups[0]!.docCount, 1);
    assert.equal(groups[0]!.cardCount, 3);
    assert.equal(groups[0]!.isHook, true);

    const notes: AtomicNote[] = [];
    const neural = computeNeuralReviewGraph('t_1', topics, notes);
    const ids = neural.map((h) => h.topic.id);
    assert.ok(ids.includes('t_2'), '应发现 1-hop 双向链接目标');
    assert.ok(ids.includes('t_3'), '应通过 2-hop 扩散激活发现二级关联主题');
    const hop2 = neural.find((h) => h.topic.id === 't_3');
    assert.equal(hop2?.hop, 2);
  });
});

describe('SymbioteStore 教科书初始化、Concept/Hook 持久化与幂等导入', () => {
  let store: SymbioteStore;
  let dataDir: string;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-textbook-'));
    store = new SymbioteStore(dataDir);
    await store.init();
  });

  after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('首次启动写入 6 课第一性原理教科书 + 4 篇 NYU 分析哲学原著概念组并保持卡片全来源阅读', async () => {
    const snap = await store.getSnapshot();
    const rootConcept = snap.topics.find((t) => t.title.includes('Lectio 认知工程实战教科书'));
    assert.ok(rootConcept, '应包含教科书根概念组');
    assert.equal(rootConcept.is_concept, 1);
    assert.equal(store.getSettings().active_hook_topic_id, rootConcept.id);
    assert.equal(snap.telemetry.active_hook_topic_id, rootConcept.id);
    assert.equal(snap.telemetry.cards_from_reading_ratio, 1);

    const lessons = snap.topics.filter((t) => t.parent_id === rootConcept.id && !t.is_folder);
    assert.equal(lessons.length, 6, '教科书应包含 6 节 What/Why/How 实战课');

    const nyuConcept = snap.topics.find((t) => t.title.includes('NYU 分析哲学与认知科学'));
    assert.ok(nyuConcept, '应包含 NYU 分析哲学与认知科学英文原著概念组');
    assert.equal(nyuConcept.is_concept, 1);
    const nyuPapers = snap.topics.filter((t) => t.parent_id === nyuConcept.id && !t.is_folder);
    assert.equal(nyuPapers.length, 4, 'NYU 原著库应包含 4 篇真实英文分析哲学论文与指南');

    assert.ok(snap.cards.length >= SYMBIOTE_TEXTBOOK.cards.length, '教科书与 NYU 原著预置记忆卡应全部写入');
    assert.ok(snap.notes.length >= SYMBIOTE_TEXTBOOK.notes.length, '预置原子笔记应全部写入');
    assert.ok(SYMBIOTE_TEXTBOOK.vocab.length >= 14, '应预置至少 14 个分析哲学与认知科学核心词条');
  });

  it('概念标记与默认 Hook 设置持久化且 importTextbook 完全幂等', async () => {
    const beforeSnap = await store.getSnapshot();
    const beforeTopicCount = beforeSnap.topics.length;
    const beforeCardCount = beforeSnap.cards.length;
    const beforeNoteCount = beforeSnap.notes.length;

    const custom = store.createTopic({
      title: '自定义概念域',
      body: '测试概念组与默认 Hook',
      is_concept: true,
    });
    assert.equal(custom.is_concept, 1);

    store.updateSettings({ active_hook_topic_id: custom.id });
    assert.equal(store.activeHookTopicId, custom.id);

    store.updateTopic(custom.id, { is_concept: 0 });
    const reloaded = store.listTopics().find((t) => t.id === custom.id)!;
    assert.equal(reloaded.is_concept, 0);

    // Repeat textbook import must add 0 duplicate records
    const res = await store.importTextbook();
    assert.equal(res.added_topics, 0);
    assert.equal(res.added_cards, 0);
    assert.equal(res.added_notes, 0);

    // Backward-compatibility: legacy "Symbiote 认知工程实战教科书" title must not be duplicated
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-legacy-textbook-'));
    const legacyStore = new SymbioteStore(legacyDir);
    try {
      await legacyStore.init();
      await legacyStore.resetWorkspace(false);
      legacyStore.createTopic({
        title: 'Symbiote 认知工程实战教科书',
        body: 'legacy root',
        is_folder: true,
        is_concept: true,
      });
      const legacyImport = await legacyStore.importTextbook();
      const roots = legacyStore
        .listTopics()
        .filter((t) => t.title.includes('认知工程实战教科书'));
      assert.equal(roots.length, 1, '已有旧 Symbiote 教科书根主题时不应重复创建 Lectio 根主题');
      assert.ok(legacyImport.added_topics >= 1);
    } finally {
      await legacyStore.close();
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
    assert.equal(res.snapshot.topics.length, beforeTopicCount + 1);
    assert.equal(res.snapshot.cards.length, beforeCardCount);
    assert.equal(res.snapshot.notes.length, beforeNoteCount);
  });
});
