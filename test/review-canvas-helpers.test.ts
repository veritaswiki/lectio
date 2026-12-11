import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildOcclusionStage,
  formatCardBreadcrumb,
  formatClozeMaskText,
  formatHintDisplayText,
  getClozeRenderSegments,
  tokenizeInlineRich,
} from '../src/features/memory/reviewUtils.ts';

describe('reviewUtils canvas helpers', () => {
  it('formatHintDisplayText collapses >=8 underscores, preserves <8, trims CJK/Latin/paren spacing, and keeps middot & context', () => {
    assert.equal(formatHintDisplayText('_ _ _ _ _ _ _ _'), '_ _ _ … _ _ _');
    assert.equal(formatHintDisplayText('_ _ _ _ _ _ _ _ _ _'), '_ _ _ … _ _ _');
    assert.equal(formatHintDisplayText('_ _ _ _ _ _ _'), '_ _ _ _ _ _ _');
    assert.equal(formatHintDisplayText('苹果 apple 香蕉'), '苹果apple香蕉');
    assert.equal(formatHintDisplayText('名词 · 动词'), '名词· 动词');
    assert.equal(formatHintDisplayText('术语 （解释）'), '术语（解释）');
    assert.equal(formatHintDisplayText('term (note)'), 'term(note)');
    const multi = formatHintDisplayText('a b · 语境：第一句 · 语境：第二句');
    assert.equal(multi, 'ab · 语境：第一句 · 语境：第二句');
    assert.equal(formatHintDisplayText(''), '');
    assert.equal(formatHintDisplayText('   \t\n '), '');
  });

  it('formatCardBreadcrumb normalizes separators and falls back cleanly', () => {
    assert.equal(formatCardBreadcrumb('Root▸Child   ▸  Leaf', 'Topic', 'Deck'), 'Root › Child › Leaf');
    assert.equal(formatCardBreadcrumb('A›B  ›C', 'Topic', 'Deck'), 'A › B › C');
    assert.equal(formatCardBreadcrumb('', 'Source ▸ Topic', 'Deck'), 'Source › Topic');
    assert.equal(formatCardBreadcrumb(null, '   ', 'Deck ▸ Name'), 'Deck › Name');
    assert.equal(formatCardBreadcrumb(undefined, null, ''), '');
  });

  it('tokenizeInlineRich sanitizes audio timestamps and handles inline tokens', () => {
    const tokens = tokenizeInlineRich('`code` **bold** $x^2$ [audio:clip.mp3#t=10,4] [[Page|Alias]]');
    const audio = tokens.find((t) => t.kind === 'audio');
    assert.ok(audio && audio.kind === 'audio');
    assert.equal(audio.startSec, 10);
    assert.equal(audio.endSec, 10);
    assert.ok(tokens.some((t) => t.kind === 'code' && t.value === 'code'));
    assert.ok(tokens.some((t) => t.kind === 'bold' && t.value === 'bold'));
    assert.ok(tokens.some((t) => t.kind === 'math' && t.tex === 'x^2'));
    assert.ok(tokens.some((t) => t.kind === 'wikilink' && t.label === 'Alias'));
  });

  it('buildOcclusionStage clamps mask coordinates and returns null on invalid payloads', () => {
    assert.equal(buildOcclusionStage('not json', false), null);
    const payload = JSON.stringify({
      version: 1,
      imageUrl: 'https://example.com/a.png',
      targetMaskId: 'm1',
      mode: 'hide_all_guess_one',
      masks: [
        { id: 'm1', label: 'A', x: -0.5, y: 1.5, w: 2, h: 0.2 },
      ],
    });
    const stage = buildOcclusionStage(payload, false);
    assert.ok(stage);
    assert.equal(stage.masks[0]!.leftPct, '0%');
    assert.equal(stage.masks[0]!.topPct, '100%');
    assert.equal(stage.masks[0]!.widthPct, '100%');
    assert.equal(stage.masks[0]!.displayText, '?');
  });

  it('formatClozeMaskText and getClozeRenderSegments handle empty and malformed inputs', () => {
    assert.equal(formatClozeMaskText(null), '[…]');
    assert.equal(formatClozeMaskText(''), '[…]');
    assert.equal(formatClozeMaskText('hint'), '[… hint]');
    const segs = getClozeRenderSegments('{{c1::ans::h}} and {{c2::other}}', 1);
    assert.ok(Array.isArray(segs));
    assert.ok(segs.some((s) => s.type === 'cloze' && s.isTarget && s.answer === 'ans'));
    assert.ok(Array.isArray(getClozeRenderSegments('{{c1::unclosed', 0)));
  });
});
