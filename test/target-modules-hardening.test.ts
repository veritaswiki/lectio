import assert from 'node:assert/strict';
import test from 'node:test';
import type { AtomicNote, Card, LicenseCodeItem, StreamQueuePayload, Topic, VocabWord } from '../shared/types.ts';
import {
  appendSkippedCardId,
  buildFinalDrillEntries,
  filterStreamPendingIds,
  removeSkippedCardId,
  replaceCardInStream,
} from '../src/features/memory/reviewQueueHelpers.ts';
import {
  createOncePrefetch,
  hasActiveReadingDialog,
  resolveBatchKnownTargets,
  shouldOpenReadingMargin,
  type ReadingDialogFlags,
} from '../src/features/reading/readingOverlaysHelpers.ts';
import {
  buildLicenseCreatePayload,
  describeLicenseGrants,
  INITIAL_LICENSE_FORM,
  licenseStatusInfo,
  type LicenseFormState,
} from '../src/features/system/adminLicenseHelpers.ts';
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

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const baseDialogs = (): ReadingDialogFlags => ({
  annotateTarget: null,
  splitTarget: null,
  deleteTarget: null,
  batchKnownTargets: null,
  confirmDoneOpen: false,
  branchStatsOpen: false,
  paramsOpen: false,
});

const makeCard = (id: string, front = `Q:${id}`): Card =>
  ({ id, front, back: `A:${id}` }) as unknown as Card;

const makeStream = (overrides: Partial<StreamQueuePayload> = {}): StreamQueuePayload =>
  ({
    stream_queue: [],
    urgent_cards: [],
    unseen_cards: [],
    urgent_count: 0,
    unseen_count: 0,
    ...overrides,
  }) as unknown as StreamQueuePayload;

const makeLicense = (overrides: Partial<LicenseCodeItem> = {}): LicenseCodeItem =>
  ({
    code: 'LIC-TEST-001',
    grant_tier: null,
    duration_days: null,
    grant_rwkv: false,
    grant_quota_mb: null,
    grant_max_topics: null,
    grant_max_cards: null,
    revoked_at: null,
    expires_at: null,
    used_count: 0,
    max_uses: 1,
    created_at: 1_700_000_000_000,
    note: '',
    ...overrides,
  }) as unknown as LicenseCodeItem;

const makeForm = (overrides: Partial<LicenseFormState> = {}): LicenseFormState => ({
  ...INITIAL_LICENSE_FORM,
  ...overrides,
});

test('createOncePrefetch invokes loaders once and retries cleanly after async or sync failure', async () => {
  let calls = 0;
  let shouldFail = true;
  const prefetch = createOncePrefetch(() => {
    calls += 1;
    if (shouldFail) {
      shouldFail = false;
      throw new Error('sync boom');
    }
    return Promise.resolve();
  });

  assert.doesNotThrow(() => prefetch());
  prefetch();
  await flush();
  assert.equal(calls, 1);

  prefetch();
  await flush();
  assert.equal(calls, 2);

  prefetch();
  await flush();
  assert.equal(calls, 2);
});

test('hasActiveReadingDialog, shouldOpenReadingMargin, and resolveBatchKnownTargets enforce exact gates', () => {
  assert.equal(hasActiveReadingDialog(baseDialogs()), false);
  const flagPatches: Array<Partial<ReadingDialogFlags>> = [
    { annotateTarget: {} },
    { splitTarget: {} },
    { deleteTarget: {} },
    { batchKnownTargets: [] },
    { confirmDoneOpen: true },
    { branchStatsOpen: true },
    { paramsOpen: true },
  ];
  for (const patch of flagPatches) {
    assert.equal(hasActiveReadingDialog({ ...baseDialogs(), ...patch }), true);
  }

  let trueStates = 0;
  for (const topic of [{ id: 't1' }, null]) {
    for (const marginOpen of [true, false]) {
      for (const activeCard of [null, { id: 'c1' }]) {
        for (const zenMode of [false, true]) {
          const ok = shouldOpenReadingMargin(topic, marginOpen, activeCard, zenMode);
          assert.equal(ok, Boolean(topic) && marginOpen && !activeCard && !zenMode);
          if (ok) trueStates += 1;
        }
      }
    }
  }
  assert.equal(trueStates, 1);

  assert.deepEqual(
    resolveBatchKnownTargets(['alpha'], { candidates: [{ word: 'beta' }] } as never),
    ['alpha'],
  );
  assert.deepEqual(
    resolveBatchKnownTargets([], { candidates: [{ word: 'beta' }, { word: 'gamma' }] } as never),
    ['beta', 'gamma'],
  );
  assert.deepEqual(resolveBatchKnownTargets([], null), []);
});

test('filterStreamPendingIds preserves reference on empty set, filters all lists, and clamps counts at 0', () => {
  const c1 = makeCard('c1');
  const c2 = makeCard('c2');
  const c3 = makeCard('c3');
  const source = makeStream({
    stream_queue: [c1, c2, c3],
    urgent_cards: [c1, c2],
    unseen_cards: [c2, c3],
    urgent_count: 1,
    unseen_count: undefined as unknown as number,
  });

  assert.strictEqual(filterStreamPendingIds(source, new Set()), source);

  const filtered = filterStreamPendingIds(source, new Set(['c1', 'c2']));
  assert.deepEqual(filtered.stream_queue, [c3]);
  assert.deepEqual(filtered.urgent_cards, []);
  assert.deepEqual(filtered.unseen_cards, [c3]);
  assert.equal(filtered.urgent_count, 0);
  assert.equal(filtered.unseen_count, 1);
  assert.equal(source.stream_queue.length, 3);
});

test('replaceCardInStream, buildFinalDrillEntries, and skip-id helpers are immutable and deterministic', () => {
  const c1 = makeCard('c1', 'old');
  const c2 = makeCard('c2', 'keep');
  const c1New = makeCard('c1', 'updated');
  const stream = makeStream({
    stream_queue: [c1, c2],
    urgent_cards: [c1],
    unseen_cards: [c2, c1],
  });

  const next = replaceCardInStream(stream, c1New);
  assert.strictEqual(next.stream_queue[0], c1New);
  assert.strictEqual(next.urgent_cards[0], c1New);
  assert.strictEqual(next.unseen_cards[1], c1New);
  assert.strictEqual(stream.stream_queue[0], c1);

  assert.deepEqual(buildFinalDrillEntries([c1, c2], 12345), [
    { cardId: 'c1', card: c1, attempts: 1, addedAt: 12345 },
    { cardId: 'c2', card: c2, attempts: 1, addedAt: 12345 },
  ]);

  const skipped = appendSkippedCardId(['a', 'b', 'c'], 'a');
  assert.deepEqual(skipped, ['b', 'c', 'a']);
  assert.deepEqual(removeSkippedCardId(skipped, 'a'), ['b', 'c']);
});

test('describeLicenseGrants and licenseStatusInfo handle precedence and boundary conditions', () => {
  assert.equal(describeLicenseGrants(makeLicense()), '基础权益');

  const full = describeLicenseGrants(
    makeLicense({
      grant_tier: 'vip',
      duration_days: 30,
      grant_rwkv: true,
      grant_quota_mb: 512,
      grant_max_topics: -1,
      grant_max_cards: 500,
    }),
  );
  assert.ok(full.includes('30 天'));
  assert.ok(full.includes('+RWKV 资格'));
  assert.ok(full.includes('512 MB'));
  assert.ok(full.includes('文档无上限'));
  assert.ok(full.includes('卡片 500'));

  const perm = describeLicenseGrants(makeLicense({ grant_tier: 'pro', duration_days: null }));
  assert.ok(perm.includes('永久'));

  const now = 1_700_000_000_000;
  assert.equal(
    licenseStatusInfo(makeLicense({ revoked_at: 0, expires_at: now - 1, used_count: 5, max_uses: 5 }), now).tone,
    'revoked',
  );
  assert.equal(
    licenseStatusInfo(makeLicense({ expires_at: now, used_count: 5, max_uses: 5 }), now).tone,
    'expired',
  );
  assert.equal(
    licenseStatusInfo(makeLicense({ expires_at: now + 1, used_count: 3, max_uses: 3 }), now).tone,
    'used',
  );
  assert.equal(
    licenseStatusInfo(makeLicense({ expires_at: now + 1, used_count: 2, max_uses: 3 }), now).tone,
    'active',
  );
});

test('buildLicenseCreatePayload clamps bounds and sanitizes invalid numeric inputs', () => {
  for (const bad of ['', '  ', 'NaN', 'abc', '-5', '0']) {
    const p = buildLicenseCreatePayload(
      makeForm({
        count: bad,
        maxUses: bad,
        durationDays: bad,
        quotaMb: bad,
        expiresInDays: bad,
        tier: 'none',
        note: '   ',
      }),
    );
    assert.equal(p.count, 1);
    assert.equal(p.max_uses, 1);
    assert.equal(p.duration_days, null);
    assert.equal(p.grant_quota_mb, null);
    assert.equal(p.expires_in_days, null);
    assert.equal(p.grant_tier, null);
    assert.equal(p.note, undefined);
  }

  const high = buildLicenseCreatePayload(
    makeForm({
      count: '999',
      maxUses: '99999',
      durationDays: '9999',
      quotaMb: '10',
      expiresInDays: '5000',
      tier: 'vip',
      note: '  launch  ',
    }),
  );
  assert.equal(high.count, 20);
  assert.equal(high.max_uses, 10000);
  assert.equal(high.duration_days, 3650);
  assert.equal(high.grant_quota_mb, 32);
  assert.equal(high.expires_in_days, 3650);
  assert.equal(high.grant_tier, 'vip');
  assert.equal(high.note, 'launch');
});

test('moduleEnhancements handles adversarial boundary inputs cleanly', () => {
  assert.deepEqual(pushRecentItem([], { kind: 'topic', id: 't1', title: 'Valid' }, 0), []);
  assert.deepEqual(
    pushRecentItem([{ kind: 'topic', id: 't1', title: 'Valid', visitedAt: 1 }], { kind: 'topic', id: 't2', title: '   ' }),
    [{ kind: 'topic', id: 't1', title: 'Valid', visitedAt: 1 }],
  );

  assert.equal(estimateRemainingMinutes(Number.NaN, 0.5), 0);
  assert.equal(estimateRemainingMinutes(-10, 0.2), 0);
  assert.equal(estimateRemainingMinutes(1, 0.91), 1);
  assert.equal(estimateRemainingMinutes(1, 0.92), 0);
  assert.equal(estimateRemainingMinutes(20, Number.NaN), 20);

  assert.deepEqual(searchBlocksInDocument(['alpha alpha'], '   '), { totalMatches: 0, hits: [] });
  assert.equal(searchBlocksInDocument(['alpha alpha beta alpha'], 'alpha').totalMatches, 3);

  assert.deepEqual(diffRecallAnswer('', 'anything'), { tokens: [], accuracy: 1, exact: true });
  const emptyTyped = diffRecallAnswer('Alpha Beta', '   ');
  assert.equal(emptyTyped.exact, false);
  assert.equal(emptyTyped.accuracy, 0);
  assert.equal(emptyTyped.tokens.length, 2);

  const longExpected = Array.from({ length: 180 }, (_, idx) => `w${idx}`).join(' ');
  const longRes = diffRecallAnswer(longExpected, longExpected);
  assert.equal(longRes.exact, true);
  assert.equal(longRes.accuracy, 1);

  const notes = [
    {
      id: 'n1',
      title: 'C++',
      body: 'base',
      tags: '#SuperMemo, #Recall',
      generated_card_count: 1,
      links_in: [],
      links_out: [],
      updated_at: 10,
    },
    {
      id: 'n2',
      title: 'Other',
      body: 'Learning C++ templates beats guessing.',
      tags: 'supermemo；recall',
      generated_card_count: 5,
      links_in: ['a', 'b'],
      links_out: ['c'],
      updated_at: 20,
    },
  ] as unknown as AtomicNote[];
  const topics = [
    { id: 't-folder', title: 'Folder', body: 'C++ inside folder', is_folder: true },
  ] as unknown as Topic[];

  const mentions = findUnlinkedMentions(notes[0]!, notes, topics);
  assert.equal(mentions.length, 1);
  assert.equal(mentions[0]?.sourceId, 'n2');
  assert.equal(wrapFirstUnlinkedMention('Learning c++ today', 'C++'), 'Learning [[C++|c++]] today');
  assert.equal(wrapFirstUnlinkedMention('A category of cats', 'cat'), null);

  const tags = extractNoteTags(notes);
  assert.equal(tags.length, 2);
  assert.equal(tags[0]?.count, 2);
  assert.equal(tags[1]?.count, 2);
  assert.equal(sortNotes(notes, 'links')[0]?.id, 'n2');

  const words = [
    {
      id: 'w1',
      lemma: 'zeta',
      normalized: 'zeta',
      lang: 'EN',
      status: 'learning',
      level: 3,
      meaning: 'a\tb',
      note: 'x\r\ny',
      last_sentence: null,
      occurrence_count: 1,
      updated_at: 200,
    },
    {
      id: 'w2',
      lemma: 'alpha',
      normalized: 'alpha',
      lang: '',
      status: 'known',
      level: 1,
      meaning: '',
      note: '',
      last_sentence: 'ctx',
      occurrence_count: 5,
      updated_at: 100,
    },
  ] as unknown as VocabWord[];
  assert.equal(sortVocabWords(words, 'recent')[0]?.id, 'w1');
  const tsv = exportVocabToTsv(words);
  assert.ok(tsv.includes('a b'));
  assert.ok(tsv.includes('x <br> y'));
  assert.ok(tsv.includes('\ten\tL1\tknown'));
});
