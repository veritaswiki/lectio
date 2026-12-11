import assert from 'node:assert/strict';
import test from 'node:test';
import type { AtomicNote, Topic, VocabWord } from '../shared/types.ts';
import {
  MODULE_BY_CHORD,
  MODULE_BY_ID,
  resolveWorkspaceHash,
  WORKSPACE_MODULES,
} from '../src/app/moduleRegistry.ts';
import {
  diffRecallAnswer,
  estimateRemainingMinutes,
  exportVocabToTsv,
  extractNoteTags,
  findUnlinkedMentions,
  pushRecentItem,
  searchBlocksInDocument,
  sortNotes,
  sortVocabWords,
  wrapFirstUnlinkedMention,
} from '../src/lib/moduleEnhancements.ts';

test('moduleRegistry provides complete, collision-free module specs and hash resolution', () => {
  assert.equal(WORKSPACE_MODULES.length, 7);
  const ids = new Set(WORKSPACE_MODULES.map((m) => m.id));
  const chords = new Set(WORKSPACE_MODULES.map((m) => m.chordKey));
  assert.equal(ids.size, 7);
  assert.equal(chords.size, 7);

  assert.equal(MODULE_BY_ID.today.chordKey, 't');
  assert.equal(MODULE_BY_ID.read.label, '阅读工作台');
  assert.equal(MODULE_BY_CHORD.t?.id, 'today');
  assert.equal(MODULE_BY_CHORD.m?.id, 'memory');
  assert.equal(MODULE_BY_CHORD.d?.id, 'daily');
  assert.equal(MODULE_BY_CHORD.w?.id, 'whiteboard');
  assert.equal(resolveWorkspaceHash('#today'), 'today');
  assert.equal(resolveWorkspaceHash('#home'), 'today');
  assert.equal(resolveWorkspaceHash('#daily'), 'daily');
  assert.equal(resolveWorkspaceHash('#whiteboard'), 'whiteboard');
  assert.equal(resolveWorkspaceHash('#review'), 'memory');
  assert.equal(resolveWorkspaceHash('#vocab'), 'lexicon');
  assert.equal(resolveWorkspaceHash('#settings'), 'system');
  assert.equal(resolveWorkspaceHash('#notes'), 'read');
  assert.equal(resolveWorkspaceHash('#media'), 'read');
  assert.equal(resolveWorkspaceHash('#unknown'), 'read');
});

test('pushRecentItem deduplicates and enforces MRU order with cap', () => {
  let list = pushRecentItem([], { kind: 'topic', id: 't1', title: 'Alpha', visitedAt: 1 });
  list = pushRecentItem(list, { kind: 'note', id: 'n1', title: 'Beta', visitedAt: 2 });
  list = pushRecentItem(list, { kind: 'topic', id: 't1', title: 'Alpha Renamed', visitedAt: 3 });
  assert.equal(list.length, 2);
  assert.equal(list[0]?.id, 't1');
  assert.equal(list[0]?.title, 'Alpha Renamed');

  for (let i = 0; i < 12; i += 1) {
    list = pushRecentItem(list, { kind: 'topic', id: `x-${i}`, title: `Doc ${i}`, visitedAt: 10 + i }, 8);
  }
  assert.equal(list.length, 8);
  assert.equal(list[0]?.id, 'x-11');
});

test('searchBlocksInDocument finds multi-block hits and computes remaining reading ETA', () => {
  const blocks = [
    '# Spaced Repetition',
    'FSRS models memory stability and retrievability over time.',
    'Another paragraph without matches.',
    'Both FSRS and RWKV predict memory recall.',
  ];
  const res = searchBlocksInDocument(blocks, 'memory');
  assert.equal(res.totalMatches, 2);
  assert.deepEqual(
    res.hits.map((h) => h.blockIndex),
    [1, 3],
  );
  assert.equal(estimateRemainingMinutes(10, 0), 10);
  assert.equal(estimateRemainingMinutes(10, 0.5), 5);
  assert.equal(estimateRemainingMinutes(10, 0.98), 0);
});

test('diffRecallAnswer computes word/CJK diff tokens and accuracy', () => {
  const exact = diffRecallAnswer('Spaced repetition', 'spaced repetition');
  assert.equal(exact.exact, true);
  assert.equal(exact.accuracy, 1);

  const partial = diffRecallAnswer('渐进阅读与间隔重复', '渐进阅读间隔记忆');
  assert.equal(partial.exact, false);
  assert.ok(partial.tokens.some((t) => t.kind === 'match' && t.text === '渐'));
  assert.ok(partial.tokens.some((t) => t.kind === 'missing' && t.text === '与'));
  assert.ok(partial.tokens.some((t) => t.kind === 'extra' && t.text === '记'));
  assert.ok(partial.accuracy > 0.4 && partial.accuracy < 0.9);
});

test('findUnlinkedMentions & wrapFirstUnlinkedMention ignore already-linked mentions', () => {
  const notes = [
    {
      id: 'n1',
      title: '最小信息原则',
      body: '每张卡只测一个原子概念。',
      tags: '制卡, supermemo',
      generated_card_count: 3,
      links_in: [],
      links_out: [],
      updated_at: 200,
    },
    {
      id: 'n2',
      title: '制卡反思',
      body: '回顾今天的卡片，发现违背了最小信息原则导致难以回忆。',
      tags: '制卡 复盘',
      generated_card_count: 1,
      links_in: [],
      links_out: [],
      updated_at: 300,
    },
    {
      id: 'n3',
      title: '已链接笔记',
      body: '参见 [[最小信息原则]] 获取详细规则。',
      tags: 'supermemo',
      generated_card_count: 0,
      links_in: [],
      links_out: [],
      updated_at: 100,
    },
  ] as unknown as AtomicNote[];

  const topics = [
    { id: 't1', title: '阅读指南', body: '实践最小信息原则能极大降低遗忘率。', is_folder: false },
  ] as unknown as Topic[];

  const mentions = findUnlinkedMentions(notes[0]!, notes, topics);
  assert.equal(mentions.length, 2);
  assert.equal(mentions[0]?.sourceId, 'n2');
  assert.equal(mentions[1]?.sourceId, 't1');

  const linked = wrapFirstUnlinkedMention(notes[1]!.body, '最小信息原则');
  assert.equal(linked, '回顾今天的卡片，发现违背了[[最小信息原则]]导致难以回忆。');

  const tags = extractNoteTags(notes);
  assert.equal(tags[0]?.count, 2);
  assert.equal(tags[1]?.count, 2);
  assert.ok(tags.slice(0, 2).some((t) => t.tag === 'supermemo'));
  assert.ok(tags.slice(0, 2).some((t) => t.tag === '制卡'));
  assert.equal(sortNotes(notes, 'cards')[0]?.id, 'n1');
});

test('sortVocabWords and exportVocabToTsv format clean Anki TSV', () => {
  const words = [
    {
      id: 'w1',
      lemma: 'ephemeral',
      normalized: 'ephemeral',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '短暂的\t瞬息的',
      note: 'line1\nline2',
      last_sentence: 'Memories can be ephemeral.',
      occurrence_count: 3,
      updated_at: 100,
    },
    {
      id: 'w2',
      lemma: 'cognitive',
      normalized: 'cognitive',
      lang: 'en',
      status: 'learning',
      level: 1,
      meaning: '认知的',
      note: '',
      last_sentence: null,
      occurrence_count: 9,
      updated_at: 50,
    },
  ] as unknown as VocabWord[];

  assert.equal(sortVocabWords(words, 'freq')[0]?.id, 'w2');
  assert.equal(sortVocabWords(words, 'level_asc')[0]?.id, 'w2');
  assert.equal(sortVocabWords(words, 'alpha')[0]?.id, 'w2');

  const tsv = exportVocabToTsv(words);
  const lines = tsv.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1]!.includes('短暂的 瞬息的'));
  assert.ok(lines[1]!.includes('line1 <br> line2'));
});
