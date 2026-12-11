import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoreContext } from '../server/db/context.ts';
import {
  buildTopicTokenCounts,
  collectMatchingWordIdsForBody,
  countNormalizedInTopic,
  countSubstringTermsInBody,
  executeBatchMarkKnown,
  resolveBlockUid,
  resolveVocabSentence,
  syncStatusAndLevel,
} from '../server/domains/vocabBatchAndDict.ts';
import { ValidationError } from '../server/errors.ts';
import type { SymbioteStore } from '../server/store.ts';
import { withTempStore } from './helpers.ts';

function storeCtx(store: SymbioteStore): StoreContext {
  return (store as unknown as { ctx: StoreContext }).ctx;
}

describe('vocabBatchAndDict pure helpers', () => {
  it('syncStatusAndLevel enforces full state transition matrix', () => {
    assert.deepEqual(syncStatusAndLevel('ignored', 3), { status: 'ignored', level: 3 });
    assert.deepEqual(syncStatusAndLevel('ignored', 5, { status: 'learning', level: 2 }), { status: 'ignored', level: 2 });
    assert.deepEqual(syncStatusAndLevel('new', 5), { status: 'known', level: 5 });
    assert.deepEqual(syncStatusAndLevel('known', 2), { status: 'learning', level: 2 });
    assert.deepEqual(syncStatusAndLevel('known', undefined), { status: 'known', level: 5 });
    assert.deepEqual(syncStatusAndLevel('learning', undefined, { status: 'learning', level: 4 }), { status: 'learning', level: 4 });
    assert.deepEqual(syncStatusAndLevel('learning', undefined, { status: 'known', level: 5 }), { status: 'learning', level: 1 });
    assert.deepEqual(syncStatusAndLevel('new', undefined), { status: 'new', level: 1 });
    assert.deepEqual(syncStatusAndLevel('bogus', 99, { status: 'learning', level: 3 }), { status: 'learning', level: 3 });
    assert.deepEqual(syncStatusAndLevel('bogus', 0), { status: 'new', level: 1 });
  });

  it('buildTopicTokenCounts and countNormalizedInTopic count words, phrases, and CJK substrings', () => {
    const md = '**Alpha** alpha. Planes take off, then take off again. 日本語を学ぶ日本語。';
    const { tokenCounts, lowerBody } = buildTopicTokenCounts(md);
    assert.equal(countNormalizedInTopic('alpha', tokenCounts, lowerBody), 2);
    assert.equal(countNormalizedInTopic('take off', tokenCounts, lowerBody), 2);
    assert.equal(countNormalizedInTopic('日本語', tokenCounts, lowerBody), 2);
    assert.equal(countNormalizedInTopic('本語', tokenCounts, lowerBody), 2);
    assert.equal(countNormalizedInTopic('', tokenCounts, lowerBody), 0);
    assert.equal(countNormalizedInTopic('alpha', new Map(), ''), 0);
  });

  it('countSubstringTermsInBody handles overlapping terms and regex metacharacters on both small and large bodies', () => {
    const small = countSubstringTermsInBody('apple pie and cherry pie and apple pie', ['apple pie', 'pie', 'pie']);
    assert.equal(small.get('apple pie'), 2);
    assert.equal(small.get('pie'), 3);

    const meta = countSubstringTermsInBody('using c++ with a.b and axb plus [test] [test]', ['c++', 'a.b', '[test]']);
    assert.equal(meta.get('c++'), 1);
    assert.equal(meta.get('a.b'), 1);
    assert.equal(meta.get('[test]'), 2);

    const extraTerms = Array.from({ length: 20 }, (_, i) => `phrase item ${String(i).padStart(2, '0')}`);
    const overlapTerms = ['apple pie', 'pie', 'pie chart', '日本語', '本語', '語学', 'c++', '[test]'];
    const allTerms = [...extraTerms, ...overlapTerms];
    const unit = `apple pie chart 日本語学 c++ [test] ${extraTerms.join(' ')} ${'z'.repeat(120)}\n`;
    const repeats = 40;
    const largeBody = unit.repeat(repeats);
    assert.ok(largeBody.length > 16_384);
    assert.ok(allTerms.length > 16);

    const largeCounts = countSubstringTermsInBody(largeBody, allTerms);
    for (const term of allTerms) {
      assert.equal(largeCounts.get(term), repeats, `Mismatch for term: ${term}`);
    }
  });
});

describe('vocabBatchAndDict store-backed hardening', () => {
  it('collectMatchingWordIdsForBody matches overlapping phrases, overlapping CJK, and >400 unique tokens', async () => {
    await withTempStore((store) => {
      const ctx = storeCtx(store);
      const wTakeOff = store.upsertVocab({ word: 'take off', lang: 'en', status: 'learning', level: 2 });
      const wOff = store.upsertVocab({ word: 'off', lang: 'en', status: 'learning', level: 1 });
      const wOffRamp = store.upsertVocab({ word: 'off ramp', lang: 'en', status: 'learning', level: 1 });
      const wNihongo = store.upsertVocab({ word: '日本語', lang: 'ja', status: 'learning', level: 2 });
      const wHongo = store.upsertVocab({ word: '本語', lang: 'ja', status: 'new', level: 1 });
      const wGogaku = store.upsertVocab({ word: '語学', lang: 'ja', status: 'new', level: 1 });

      const body = 'Take off ramp quickly. 日本語学を学ぶ。';
      const matched = new Set(collectMatchingWordIdsForBody(ctx, body));
      assert.ok(matched.has(wTakeOff.id));
      assert.ok(matched.has(wOff.id));
      assert.ok(matched.has(wOffRamp.id));
      assert.ok(matched.has(wNihongo.id));
      assert.ok(matched.has(wHongo.id));
      assert.ok(matched.has(wGogaku.id));

      const manyWords = Array.from({ length: 420 }, (_, i) => `chunkword${String(i).padStart(3, '0')}`);
      const firstWord = store.upsertVocab({ word: manyWords[0]!, lang: 'en', status: 'learning', level: 1 });
      const lastWord = store.upsertVocab({ word: manyWords[419]!, lang: 'en', status: 'learning', level: 1 });
      const chunkMatched = new Set(collectMatchingWordIdsForBody(ctx, manyWords.join(' ')));
      assert.ok(chunkMatched.has(firstWord.id));
      assert.ok(chunkMatched.has(lastWord.id));
    });
  });

  it('resolveVocabSentence caps at 400 chars and resolveBlockUid rejects empty normalized strings', async () => {
    await withTempStore((store) => {
      const ctx = storeCtx(store);
      const topic = store.createTopic({
        title: 'Block Guard Test',
        body: 'First paragraph alpha.\n\nSecond paragraph targetword here.',
      });

      const longSentence = resolveVocabSentence(ctx, topic.id, null, 'alpha', `**Alpha** ${'x'.repeat(500)}`);
      assert.equal(longSentence.length, 400);
      assert.ok(longSentence.startsWith('Alpha '));

      assert.equal(resolveBlockUid(ctx, topic.id, '', ''), null);
      assert.equal(resolveBlockUid(ctx, topic.id, '   ', ''), null);
      const matchedUid = resolveBlockUid(ctx, topic.id, '', 'targetword');
      assert.ok(matchedUid);

      const fromBlock = resolveVocabSentence(ctx, topic.id, matchedUid, 'targetword', '');
      assert.ok(fromBlock.includes('targetword'));
      const fromTopic = resolveVocabSentence(ctx, topic.id, null, 'alpha', '');
      assert.ok(fromTopic.includes('alpha'));
    });
  });

  it('executeBatchMarkKnown validates, batches SQL, preserves learning/ignored, upgrades new, records undo, and is idempotent', async () => {
    await withTempStore(async (store) => {
      const ctx = storeCtx(store);
      assert.throws(() => executeBatchMarkKnown(ctx, null as never), ValidationError);
      assert.throws(() => executeBatchMarkKnown(ctx, { words: 'not-array' as never }), ValidationError);

      store.upsertVocab({ word: 'learnword', lang: 'en', status: 'learning', level: 3 });
      store.upsertVocab({ word: 'ignoreword', lang: 'en', status: 'ignored', level: 2 });
      store.upsertVocab({ word: 'newword', lang: 'en', status: 'new' });

      const overLimit = 'a'.repeat(121);
      const exactLimit = 'b'.repeat(120);
      const batch = [
        'learnword',
        'ignoreword',
        'newword',
        'NewWord',
        'unseenword',
        'UNSEENWORD',
        overLimit,
        exactLimit,
        '12345',
        '',
        'es2026',
      ];

      const firstCount = executeBatchMarkKnown(ctx, { words: batch, lang: 'en' });
      assert.equal(firstCount, 4);

      const words = store.listVocab(null).words;
      const byNorm = new Map(words.map((w) => [w.normalized, w]));
      assert.equal(byNorm.get('learnword')?.status, 'learning');
      assert.equal(byNorm.get('learnword')?.level, 3);
      assert.equal(byNorm.get('ignoreword')?.status, 'ignored');
      assert.equal(byNorm.get('ignoreword')?.level, 2);
      assert.equal(byNorm.get('newword')?.status, 'known');
      assert.equal(byNorm.get('newword')?.level, 5);
      assert.equal(byNorm.get('unseenword')?.status, 'known');
      assert.equal(byNorm.get(exactLimit)?.status, 'known');
      assert.equal(byNorm.get('es2026')?.status, 'known');
      assert.equal(byNorm.get(overLimit), undefined);
      assert.equal(byNorm.get('12345'), undefined);

      const secondCount = executeBatchMarkKnown(ctx, { words: batch, lang: 'en' });
      assert.equal(secondCount, 0);

      const { result: undoRes } = await store.undoLastAction();
      assert.equal(undoRes.ok, true);
      assert.equal(undoRes.action_type, 'vocab_batch_known');
      const afterUndo = new Map(store.listVocab(null).words.map((w) => [w.normalized, w]));
      assert.equal(afterUndo.get('newword')?.status, 'new');
      assert.equal(afterUndo.get('unseenword'), undefined);
    });
  });
});
