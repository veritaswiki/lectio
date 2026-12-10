import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_POS_STYLE_GROUPS,
  ALL_POS_TAGS,
  normalizePosShort,
  POS_META,
  POS_STYLE_META,
  posShortToStyleGroup,
  posStyleGroupToCoreTag,
  segmentTextWithPos,
  segmentTextWithPosStyle,
  tagEnglishWord,
} from '../shared/posTagger.ts';
import type { PosStyleGroup, PosTag } from '../shared/types.ts';

describe('shared/posNormalize & shared/posTagger boundary invariants', () => {
  it('normalizes malformed, bracketed, compound, and idempotent POS strings', () => {
    assert.equal(normalizePosShort(null), '');
    assert.equal(normalizePosShort(undefined), '');
    assert.equal(normalizePosShort('   '), '');
    assert.equal(normalizePosShort('【名】'), '');
    assert.equal(normalizePosShort('[计] n.'), '');
    assert.equal(normalizePosShort('(俚) v.'), '');
    assert.equal(normalizePosShort('vt. & vi.'), 'v.');
    assert.equal(normalizePosShort('vi./vt.'), 'v.');
    assert.equal(normalizePosShort('v.t.&i.'), 'v.');
    assert.equal(normalizePosShort('vt. (formal)'), 'vt.');
    assert.equal(normalizePosShort('n./v.'), 'n.');
    assert.equal(normalizePosShort('transitive verb'), 'vt.');
    assert.equal(normalizePosShort('intransitive verb'), 'vi.');
    assert.equal(normalizePosShort('unknown-pos'), '');

    const samples = ['n.', 'v.', 'vt.', 'vi.', 'adj.', 'adv.', 'prep.', 'conj.', 'pron.', 'phrase', 'art.', 'modal'];
    for (const s of samples) {
      const once = normalizePosShort(s);
      assert.equal(normalizePosShort(once), once);
    }
  });

  it('maintains complete POS_META, POS_STYLE_META, and core-tag mapping bijection', () => {
    for (const tag of ALL_POS_TAGS) {
      assert.equal(POS_META[tag].tag, tag);
      assert.equal(posStyleGroupToCoreTag(tag), tag);
    }
    for (const group of ALL_POS_STYLE_GROUPS) {
      const meta = POS_STYLE_META[group];
      assert.equal(meta.group, group);
      assert.equal(posStyleGroupToCoreTag(group), meta.coreTag);
      assert.equal(posShortToStyleGroup(meta.short), group);
    }
    assert.equal(posShortToStyleGroup('phrase'), null);
    assert.equal(posShortToStyleGroup(''), null);
  });

  it('handles degenerate tokens, contractions, disambiguation, and suffixes', () => {
    assert.equal(tagEnglishWord(''), null);
    assert.equal(tagEnglishWord('12345'), null);
    assert.equal(tagEnglishWord('中文'), null);
    assert.equal(tagEnglishWord('a'), null);
    assert.equal(tagEnglishWord('I'), 'pron');
    assert.equal(tagEnglishWord("don't"), 'verb');
    assert.equal(tagEnglishWord("he's"), 'pron');
    assert.equal(tagEnglishWord("that's"), 'pron');
    assert.equal(tagEnglishWord("Alice's"), 'noun');
    assert.equal(tagEnglishWord("they're"), 'pron');
    assert.equal(tagEnglishWord("I'm"), 'pron');
    assert.equal(tagEnglishWord('that', 'know'), 'conj');
    assert.equal(tagEnglishWord('that', undefined), 'pron');
    assert.equal(tagEnglishWord('one', 'the'), 'noun');
    assert.equal(tagEnglishWord('one', undefined), 'pron');
    assert.equal(tagEnglishWord('quickly'), 'adv');
    assert.equal(tagEnglishWord('manly'), 'adj');
    assert.equal(tagEnglishWord('modernize'), 'verb');
    assert.equal(tagEnglishWord('Tokyo', 'in', undefined, false), 'noun');
  });

  it('preserves exact byte-for-byte text round-trip across mixed ASCII, CJK, emoji, and overrides', () => {
    const inputs = [
      '',
      '纯中文段落，无英文！',
      'Hello, 世界! She runs quickly & smoothly.\nNew line: 42 🚀',
      "Don't stop; it's a friendly, well-tested parser.",
    ];
    const overrides = new Map<string, PosStyleGroup>([
      ['run', 'verb_vi'],
      ['stop', 'verb_vt'],
    ]);
    const onlyVerbs = new Set<PosTag>(['verb']);

    for (const text of inputs) {
      const segs = segmentTextWithPos(text);
      assert.equal(segs.map((s) => s.text).join(''), text);
      const styled = segmentTextWithPosStyle(text, undefined, overrides);
      assert.equal(styled.map((s) => s.text).join(''), text);
      const filtered = segmentTextWithPosStyle(text, onlyVerbs, overrides);
      assert.equal(filtered.map((s) => s.text).join(''), text);
      for (const seg of filtered) {
        if (seg.kind === 'word') assert.equal(seg.pos, 'verb');
      }
    }

    const overrideSegs = segmentTextWithPosStyle('She runs fast.', undefined, overrides);
    const runsSeg = overrideSegs.find((s) => s.text === 'runs');
    assert.equal(runsSeg?.kind, 'word');
    assert.equal(runsSeg?.pos, 'verb');
    assert.equal(runsSeg?.posGroup, 'verb_vi');
  });
});
