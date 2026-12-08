import assert from 'node:assert/strict';
import test from 'node:test';
import type { CardRow, ReviewLogRow } from '../server/db/rows.ts';
import { ValidationError } from '../server/errors.ts';
import {
  buildSyncDeltaBundle,
  computeBundleChecksum,
  mergeCausalEvents,
  verifyBundleChecksum,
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
import { queryRow, queryRows, withTempStore } from './helpers.ts';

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

test('mergeCausalEvents ignores null, malformed entries, and invalid op values without throwing', () => {
  const validEvent: CausalSyncEvent = {
    event_id: 'ev-valid-1',
    hlc_ts: 2000,
    device_id: 'dev-a',
    entity_type: 'review',
    entity_id: 'crd_valid',
    op: 'append',
    payload: { rating: 3 },
  };
  const malformedLocal = [
    null,
    undefined,
    42,
    { event_id: '', hlc_ts: 100, device_id: 'd1', entity_type: 'review', entity_id: 'c1', op: 'append', payload: {} },
  ] as unknown as CausalSyncEvent[];
  const malformedIncoming = [
    null,
    undefined,
    'bad-entry',
    { event_id: 'ev-bad-op', hlc_ts: 1500, device_id: 'd1', entity_type: 'review', entity_id: 'c1', op: 'truncate', payload: {} },
    { event_id: 'ev-empty-entity', hlc_ts: 1600, device_id: 'd1', entity_type: 'review', entity_id: '', op: 'append', payload: {} },
    { event_id: 'ev-neg-hlc', hlc_ts: -10, device_id: 'd1', entity_type: 'review', entity_id: 'c1', op: 'append', payload: {} },
    validEvent,
  ] as unknown as CausalSyncEvent[];

  const merged = mergeCausalEvents(malformedLocal, malformedIncoming);
  assert.equal(merged.newly_added.length, 1);
  assert.equal(merged.merged.length, 1);
  assert.equal(merged.newly_added[0]!.event_id, 'ev-valid-1');
  assert.equal(
    verifyBundleChecksum({
      events: [null as unknown as CausalSyncEvent, validEvent],
      checksum: computeBundleChecksum([validEvent]),
    }),
    false,
  );
});

test('mergeCausalDelta replays FSRS-6 state, records true review_log snapshots, and survives undoReview', async () => {
  await withTempStore(
    async (store) => {
      const topic = store.createTopic({ title: 'Causal Sync FSRS', body: 'Remote review replay' });
      const { cards } = await store.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: 'What does FSRS-6 compute?',
        back: 'Stability, difficulty, and retrievability',
      });
      const card = cards[0]!;
      const now = Date.now();
      const t1 = now - 2 * 86_400_000;
      const t2 = now - 86_400_000;

      const bundle = buildSyncDeltaBundle(
        'remote-iphone',
        [
          {
            event_id: 'ev-fsrs-1',
            hlc_ts: t1,
            device_id: 'remote-iphone',
            entity_type: 'review',
            entity_id: card.id,
            op: 'append',
            payload: { rating: 3, duration_ms: 4200, reviewed_at: t1 },
          },
          {
            event_id: 'ev-fsrs-2',
            hlc_ts: t2,
            device_id: 'remote-iphone',
            entity_type: 'review',
            entity_id: card.id,
            op: 'append',
            payload: { rating: 4, duration_ms: 3100, reviewed_at: t2 },
          },
        ],
        0,
      );

      const res = await store.mergeCausalDelta(bundle);
      assert.equal(res.applied_count, 2);
      assert.equal(res.duplicate_count, 0);
      assert.equal(res.replayed_engine, true);

      const cardAfter = queryRow<CardRow>(store.db, 'SELECT * FROM cards WHERE id = ?', card.id);
      assert.ok(cardAfter);
      assert.equal(Number(cardAfter.reps), 2);
      assert.ok(Number(cardAfter.state) > 0);
      assert.ok(cardAfter.stability !== null && Number(cardAfter.stability) > 0);
      assert.ok(cardAfter.difficulty !== null && Number(cardAfter.difficulty) > 0);
      assert.ok(Number(cardAfter.due_at) > t2);
      assert.equal(Number(cardAfter.last_review_at), t2);

      const liveCards = await store.listCardsWithLiveRecall(now, [card.id]);
      assert.equal(liveCards.length, 1);
      assert.ok(
        liveCards[0]!.fsrs_retrievability !== null &&
          Number.isFinite(liveCards[0]!.fsrs_retrievability) &&
          liveCards[0]!.fsrs_retrievability > 0 &&
          liveCards[0]!.fsrs_retrievability <= 1,
      );

      const logs = queryRows<ReviewLogRow>(
        store.db,
        'SELECT * FROM review_log WHERE card_id = ? ORDER BY id ASC',
        card.id,
      );
      assert.equal(logs.length, 2);
      assert.equal(Number(logs[0]!.state_before), 0);
      assert.equal(Number(logs[0]!.reps_before), 0);
      assert.equal(logs[0]!.stability_before, null);
      assert.equal(logs[0]!.difficulty_before, null);
      assert.equal(logs[0]!.last_review_before, null);

      assert.equal(Number(logs[1]!.reps_before), 1);
      assert.ok(logs[1]!.stability_before !== null && Number(logs[1]!.stability_before) > 0);
      assert.ok(logs[1]!.difficulty_before !== null && Number(logs[1]!.difficulty_before) > 0);
      assert.equal(Number(logs[1]!.last_review_before), t1);

      await store.undoReview();
      const cardUndone = queryRow<CardRow>(store.db, 'SELECT * FROM cards WHERE id = ?', card.id);
      assert.ok(cardUndone);
      assert.equal(Number(cardUndone.reps), 1);
      assert.equal(Number(cardUndone.state), Number(logs[1]!.state_before));
      assert.equal(Number(cardUndone.stability), Number(logs[1]!.stability_before));
      assert.equal(Number(cardUndone.difficulty), Number(logs[1]!.difficulty_before));
      assert.equal(Number(cardUndone.last_review_at), t1);
    },
    { init: true },
  );
});

test('mergeCausalDelta rejects tampered checksums and sanitizes NaN review payloads', async () => {
  await withTempStore(
    async (store) => {
      const topic = store.createTopic({ title: 'Causal Sync Validation', body: 'Checksum & NaN guard' });
      const { cards } = await store.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: 'Sanitization target',
        back: 'Never write NaN to SQLite',
      });
      const card = cards[0]!;
      const now = Date.now();

      const validBundle = buildSyncDeltaBundle(
        'remote-ipad',
        [
          {
            event_id: 'ev-tamper-1',
            hlc_ts: now,
            device_id: 'remote-ipad',
            entity_type: 'review',
            entity_id: card.id,
            op: 'append',
            payload: { rating: 3, duration_ms: 3000, reviewed_at: now },
          },
        ],
        0,
      );
      await assert.rejects(
        () => store.mergeCausalDelta({ ...validBundle, checksum: 'deadbeef' }),
        ValidationError,
      );

      const malformedPayloadBundle = buildSyncDeltaBundle(
        'remote-ipad',
        [
          {
            event_id: 'ev-nan-1',
            hlc_ts: now,
            device_id: 'remote-ipad',
            entity_type: 'review',
            entity_id: card.id,
            op: 'append',
            payload: { rating: Number.NaN, duration_ms: 'bad', reviewed_at: 'not-a-timestamp' },
          },
        ],
        0,
      );
      const mergeRes = await store.mergeCausalDelta(malformedPayloadBundle);
      assert.equal(mergeRes.applied_count, 1);

      const logRow = queryRow<ReviewLogRow>(
        store.db,
        'SELECT * FROM review_log WHERE card_id = ? ORDER BY id DESC LIMIT 1',
        card.id,
      );
      assert.ok(logRow);
      assert.equal(Number(logRow.rating), 3);
      assert.equal(Number(logRow.duration_ms), 3500);
      assert.ok(Number.isFinite(Number(logRow.reviewed_at)) && Number(logRow.reviewed_at) > 0);

      const cardRow = queryRow<CardRow>(store.db, 'SELECT * FROM cards WHERE id = ?', card.id);
      assert.ok(cardRow);
      assert.ok(cardRow.stability !== null && Number.isFinite(Number(cardRow.stability)) && Number(cardRow.stability) > 0);
      assert.ok(cardRow.difficulty !== null && Number.isFinite(Number(cardRow.difficulty)) && Number(cardRow.difficulty) > 0);
      assert.ok(Number.isFinite(Number(cardRow.due_at)) && Number(cardRow.due_at) > 0);
    },
    { init: true },
  );
});

test('importExternalBundle sorts out-of-order Anki revlog chronologically and populates FSRS-6 state', async () => {
  await withTempStore(
    async (store) => {
      const now = Date.now();
      const t1 = now - 3 * 86_400_000;
      const t2 = now - 86_400_000;
      const ankiJson = JSON.stringify({
        deck_name: 'Anki FSRS Replay Deck',
        cards: [
          {
            front: 'What triggers long-term potentiation?',
            back: 'High-frequency synaptic stimulation and NMDA receptor activation',
            revlog: [
              { rating: 4, duration_ms: 2600, reviewed_at: t2 },
              { rating: 3, duration_ms: 4100, reviewed_at: t1 },
            ],
          },
        ],
      });

      const importRes = await store.importExternalBundle({
        content: ankiJson,
        filename: 'anki-out-of-order.json',
      });
      assert.equal(importRes.created_cards, 1);
      assert.equal(importRes.imported_revlogs, 2);

      const cardRow = queryRow<CardRow>(
        store.db,
        'SELECT * FROM cards WHERE front = ?',
        'What triggers long-term potentiation?',
      );
      assert.ok(cardRow);
      assert.equal(Number(cardRow.reps), 2);
      assert.ok(cardRow.stability !== null && Number(cardRow.stability) > 0);
      assert.ok(cardRow.difficulty !== null && Number(cardRow.difficulty) > 0);
      assert.ok(Number(cardRow.scheduled_days) > 0);
      assert.ok(Number(cardRow.due_at) > t2);
      assert.equal(Number(cardRow.last_review_at), t2);

      const logs = queryRows<ReviewLogRow>(
        store.db,
        'SELECT * FROM review_log WHERE card_id = ? ORDER BY id ASC',
        cardRow.id,
      );
      assert.equal(logs.length, 2);
      assert.equal(Number(logs[0]!.reviewed_at), t1);
      assert.equal(Number(logs[0]!.reps_before), 0);
      assert.equal(Number(logs[1]!.reviewed_at), t2);
      assert.equal(Number(logs[1]!.reps_before), 1);
      assert.ok(logs[1]!.stability_before !== null && Number(logs[1]!.stability_before) > 0);

      const liveCards = await store.listCardsWithLiveRecall(now, [cardRow.id]);
      assert.equal(liveCards.length, 1);
      assert.ok(
        liveCards[0]!.fsrs_retrievability !== null &&
          Number.isFinite(liveCards[0]!.fsrs_retrievability) &&
          liveCards[0]!.fsrs_retrievability > 0 &&
          liveCards[0]!.fsrs_retrievability <= 1,
      );
    },
    { init: true },
  );
});
