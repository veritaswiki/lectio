import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSyncDeltaBundle,
  computeBundleChecksum,
  mergeCausalEvents,
  type CausalSyncEvent,
} from '../shared/causalSync.ts';
import {
  parseAnkiJson,
  parseAnkiTsv,
  parseExternalKnowledgeBundle,
  parseKindleClippings,
} from '../shared/importers.ts';
import { lemmatizeEnglishWord, vocabLookupKeys } from '../shared/lemmatizer.ts';
import {
  detectDuplicateCards,
  draftDistillationSuggestions,
  recommendConceptLinks,
} from '../shared/semantic.ts';

test('English morphological lemmatizer normalizes irregulars, plurals, and verb inflections', () => {
  assert.equal(lemmatizeEnglishWord('ran'), 'run');
  assert.equal(lemmatizeEnglishWord('running'), 'run');
  assert.equal(lemmatizeEnglishWord('studies'), 'study');
  assert.equal(lemmatizeEnglishWord('studied'), 'study');
  assert.equal(lemmatizeEnglishWord('children'), 'child');
  assert.equal(lemmatizeEnglishWord('matrices'), 'matrix');
  assert.equal(lemmatizeEnglishWord('consolidation'), 'consolidation');
  assert.equal(lemmatizeEnglishWord('making'), 'make');
  assert.equal(lemmatizeEnglishWord('stopped'), 'stop');

  const keys = vocabLookupKeys('studies');
  assert.deepEqual(keys, ['studies', 'study']);
});

test('Anki TSV, Anki JSON (with revlog), and Kindle Clippings parsers extract structured records', () => {
  const tsv = `#separator:tab\n#deck:Psychodynamics\nWhat is {{c1::transference}}?\tUnconscious redirection of feelings\tpsychology therapy`;
  const tsvRes = parseAnkiTsv(tsv);
  assert.equal(tsvRes.cards.length, 1);
  assert.equal(tsvRes.cards[0]!.kind, 'cloze');
  assert.equal(tsvRes.cards[0]!.deck_name, 'Psychodynamics');
  assert.deepEqual(tsvRes.cards[0]!.tags, ['psychology', 'therapy']);

  const json = JSON.stringify({
    deck_name: 'Neuroscience',
    cards: [
      {
        front: 'What drives hippocampal replay?',
        back: 'Sharp-wave ripples during slow-wave sleep',
        revlog: [
          { rating: 3, duration_ms: 4200, reviewed_at: 1700000000000 },
          { rating: 4, duration_ms: 2800, reviewed_at: 1700086400000 },
        ],
      },
    ],
  });
  const jsonRes = parseAnkiJson(json);
  assert.equal(jsonRes.cards.length, 1);
  assert.equal(jsonRes.cards[0]!.revlog?.length, 2);

  const kindle = `Thinking, Fast and Slow (Daniel Kahneman)\n- Your Highlight on Location 120-125 | Added on Monday\n\nSystem 1 operates automatically and quickly, with little or no effort.\n==========\nThinking, Fast and Slow (Daniel Kahneman)\n- Your Highlight on Location 120-125 | Added on Monday\n\nSystem 1 operates automatically and quickly, with little or no effort.\n==========`;
  const kindleRes = parseKindleClippings(kindle);
  assert.equal(kindleRes.books.length, 1);
  assert.equal(kindleRes.books[0]!.author, 'Daniel Kahneman');
  // Duplicate highlight should be deduplicated
  assert.equal(kindleRes.books[0]!.highlights.length, 1);

  const autoDetected = parseExternalKnowledgeBundle(kindle, 'My Clippings.txt');
  assert.equal(autoDetected.format, 'kindle-clippings');
});

test('Hybrid TF-IDF semantic engine detects duplicate cards, recommends links, and drafts atomic cards', () => {
  const dups = detectDuplicateCards(
    [
      {
        id: 'c1',
        numeric_id: 1,
        front: '间隔重复中的最小信息原则要求卡片保持原子化和单一事实',
        back: '避免一张卡片包含过多信息导致记忆干扰',
        kind: 'qa',
      },
      {
        id: 'c2',
        numeric_id: 2,
        front: '最小信息原则在间隔重复制卡时要求卡片原子化，避免单一卡片包含过多信息',
        back: '减少记忆干扰',
        kind: 'qa',
      },
      {
        id: 'c3',
        numeric_id: 3,
        front: 'TCP three-way handshake uses SYN, SYN-ACK, and ACK packets',
        back: 'Connection establishment',
        kind: 'qa',
      },
    ],
    { threshold: 0.45 },
  );
  assert.equal(dups.length, 1);
  assert.equal(dups[0]!.card_a_id, 'c1');
  assert.equal(dups[0]!.card_b_id, 'c2');

  const links = recommendConceptLinks(
    [
      {
        id: 't1',
        title: '渐进阅读与记忆调度',
        body: '渐进阅读通过提取摘录与挖空卡片，将长文逐步蒸馏进间隔重复记忆流。',
        kind: 'topic',
      },
      {
        id: 't2',
        title: 'RWKV 连续时间记忆流',
        body: '间隔重复记忆流通过预测实时回忆概率来决定每张挖空卡片的复习时机。',
        kind: 'topic',
      },
      {
        id: 't3',
        title: 'Rust 内存所有权模型',
        body: 'Borrow checker enforces aliasing XOR mutability at compile time.',
        kind: 'topic',
      },
    ],
    { threshold: 0.15 },
  );
  assert.ok(links.length >= 1);
  assert.equal(links[0]!.source_id, 't1');
  assert.equal(links[0]!.target_id, 't2');

  const drafts = draftDistillationSuggestions(
    '最小信息原则是指每张记忆卡片应当只包含一个独立可检索的原子知识点。',
  );
  assert.ok(drafts.length >= 1);
  assert.equal(drafts[0]!.kind, 'qa');
});

test('Causal event-log sync merges out-of-order device events idempotently and flags engine replay', () => {
  const local: CausalSyncEvent[] = [
    {
      event_id: 'ev-1',
      hlc_ts: 1000,
      device_id: 'mac-studio',
      entity_type: 'review',
      entity_id: 'crd_1',
      op: 'append',
      payload: { rating: 3 },
    },
  ];
  const incoming: CausalSyncEvent[] = [
    local[0]!, // duplicate
    {
      event_id: 'ev-2',
      hlc_ts: 1500,
      device_id: 'iphone-pwa',
      entity_type: 'review',
      entity_id: 'crd_1',
      op: 'append',
      payload: { rating: 4 },
    },
  ];

  const bundle = buildSyncDeltaBundle('iphone-pwa', incoming, 0);
  assert.equal(bundle.event_count, 2);
  assert.equal(bundle.checksum, computeBundleChecksum(bundle.events));

  const merged = mergeCausalEvents(local, bundle.events);
  assert.equal(merged.duplicate_count, 1);
  assert.equal(merged.newly_added.length, 1);
  assert.equal(merged.requires_engine_replay, true);
  assert.equal(merged.latest_hlc, 1500);
});
