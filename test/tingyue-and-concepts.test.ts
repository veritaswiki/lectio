import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SymbioteStore } from '../server/store.ts';
import { SYMBIOTE_TEXTBOOK } from '../server/textbook.ts';
import {
  computeOrpIndex,
  formatRsvpRemaining,
  maskLearningWordsInSegment,
  segmentTextForBionic,
  splitBionicWord,
  tokenizeRsvp,
} from '../src/lib/tingyue.ts';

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
