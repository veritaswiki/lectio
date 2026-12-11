import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { VocabWord } from '../shared/types.ts';
import {
  buildOrderedVocabWords,
  computeVocabPositionLabel,
  filterStudyWords,
  isWordInteractive,
  pickNextStudyWord,
} from '../src/features/reading/readingVocabModel.ts';

type Status = VocabWord['status'];

function tok(raw: string, normalized = raw.toLowerCase()): { normalized: string; raw: string } {
  return { normalized, raw };
}

describe('readingVocabModel', () => {
  it('buildOrderedVocabWords deduplicates preserving first-seen order and filters non-letters & untracked stopwords', () => {
    const tokens = [
      tok('123', '123'),
      tok('---', '---'),
      tok('The', 'the'),
      tok('Zephyr', 'zephyr'),
      tok('and', 'and'),
      tok('quasar', 'quasar'),
      tok('ZEPHYR', 'zephyr'),
      tok('Café', 'café'),
    ];
    const emptyMap = new Map<string, Status>();
    assert.deepEqual(buildOrderedVocabWords(tokens, emptyMap), [
      { normalized: 'zephyr', raw: 'Zephyr' },
      { normalized: 'quasar', raw: 'quasar' },
      { normalized: 'café', raw: 'Café' },
    ]);

    const tracked = new Map<string, Status>([
      ['the', 'learning'],
      ['and', 'known'],
    ]);
    assert.deepEqual(
      buildOrderedVocabWords(tokens, tracked).map((w) => w.normalized),
      ['the', 'zephyr', 'and', 'quasar', 'café'],
    );
  });

  it('filterStudyWords distinguishes unseen vs learning, excludes known/ignored, and only applies shouldSkipUnseen to untracked', () => {
    const ordered = [
      tok('Alpha', 'alpha'),
      tok('Beta', 'beta'),
      tok('Gamma', 'gamma'),
      tok('Delta', 'delta'),
      tok('Epsilon', 'epsilon'),
      tok('Zeta', 'zeta'),
    ];
    const statusMap = new Map<string, Status>([
      ['beta', 'learning'],
      ['gamma', 'new'],
      ['delta', 'known'],
      ['epsilon', 'ignored'],
    ]);

    assert.deepEqual(
      filterStudyWords(ordered, statusMap, true, () => false),
      ['Alpha', 'Gamma', 'Zeta'],
    );
    assert.deepEqual(
      filterStudyWords(ordered, statusMap, false, () => false),
      ['Alpha', 'Beta', 'Gamma', 'Zeta'],
    );
    assert.deepEqual(
      filterStudyWords(ordered, statusMap, false, () => true),
      ['Beta', 'Gamma'],
    );
    assert.deepEqual(
      filterStudyWords(ordered, statusMap, true, () => true),
      ['Gamma'],
    );
  });

  it('pickNextStudyWord wraps forward/backward, applies pendingStatus mutations, and handles multi-word/unknown fallbacks', () => {
    const orderedAll = [tok('w0'), tok('w1'), tok('w2'), tok('w3'), tok('w4'), tok('w5')];
    const study = ['w1', 'w3', 'w5'];

    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: study, fallbackStudyList: study, currentWord: 'w1', delta: 1 }),
      'w3',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: study, fallbackStudyList: study, currentWord: 'w5', delta: 1 }),
      'w1',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: study, fallbackStudyList: study, currentWord: 'w1', delta: -1 }),
      'w5',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: ['w3'], fallbackStudyList: ['w3'], currentWord: 'w3', delta: 1, pendingStatus: 'known' }),
      null,
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: ['w3'], fallbackStudyList: ['w3'], currentWord: 'w3', delta: -1, pendingStatus: 'ignored' }),
      null,
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: [], fallbackStudyList: [], currentWord: 'w2', delta: 1, pendingStatus: 'learning' }),
      'w2',
    );
    assert.equal(
      pickNextStudyWord({
        orderedAllWords: [tok('break'), tok('into'), tok('stride'), tok('again')],
        orderedStudyWords: ['stride', 'again'],
        fallbackStudyList: ['stride', 'again'],
        currentWord: 'break into',
        delta: 1,
      }),
      'stride',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: study, fallbackStudyList: ['f0', 'f1'], currentWord: 'missing', delta: 1 }),
      'f0',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: orderedAll, orderedStudyWords: study, fallbackStudyList: ['f0', 'f1'], currentWord: 'missing', delta: -1 }),
      'f1',
    );
    assert.equal(
      pickNextStudyWord({ orderedAllWords: [], orderedStudyWords: [], fallbackStudyList: [], currentWord: 'x', delta: 1 }),
      null,
    );
  });

  it('computeVocabPositionLabel and isWordInteractive handle normalization and status rules', () => {
    assert.equal(computeVocabPositionLabel('alpha', ['alpha', 'beta', 'gamma']), '1/3');
    assert.equal(computeVocabPositionLabel('BETA', ['alpha', 'beta', 'gamma']), '2/3');
    assert.equal(computeVocabPositionLabel('delta', ['alpha', 'beta']), null);
    assert.equal(computeVocabPositionLabel('', ['alpha']), null);
    assert.equal(computeVocabPositionLabel(null, ['alpha']), null);
    assert.equal(computeVocabPositionLabel('alpha', []), null);

    const statusMap = new Map<string, Status>([
      ['active', 'learning'],
      ['fresh', 'new'],
      ['mastered', 'known'],
      ['skipped', 'ignored'],
    ]);
    const unseen = new Set<string>(['ephemeral', 'mastered']);
    assert.equal(isWordInteractive('active', statusMap, new Set()), true);
    assert.equal(isWordInteractive('FRESH', statusMap, new Set()), true);
    assert.equal(isWordInteractive('mastered', statusMap, unseen), false);
    assert.equal(isWordInteractive('skipped', statusMap, unseen), false);
    assert.equal(isWordInteractive('Ephemeral', statusMap, unseen), true);
    assert.equal(isWordInteractive('unknown', statusMap, unseen), false);
    assert.equal(isWordInteractive('', statusMap, unseen), false);
    assert.equal(isWordInteractive('---', statusMap, unseen), false);
  });
});
