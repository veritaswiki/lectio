import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ALL_POS_TAGS } from '../shared/posTagger.ts';
import type { PosTag } from '../shared/types.ts';
import {
  buildActiveReadingModes,
  computeToggledPosTags,
  computeTogglePosHighlightPatch,
  formatFindHitStatus,
  normalizeTitleDraftCommit,
  resolveSaveStateLabel,
} from '../src/features/reading/readingHeaderHelpers.ts';

const COPY = {
  editBarSaving: 'Saving',
  editBarDirty: 'Dirty',
  editBarError: 'Error',
  editBarSaved: 'Saved',
};

describe('readingHeaderHelpers boundaries', () => {
  it('resolveSaveStateLabel maps known states and falls back safely', () => {
    assert.equal(resolveSaveStateLabel('saving', COPY), 'Saving');
    assert.equal(resolveSaveStateLabel('dirty', COPY), 'Dirty');
    assert.equal(resolveSaveStateLabel('error', COPY), 'Error');
    assert.equal(resolveSaveStateLabel('saved', COPY), 'Saved');
    assert.equal(resolveSaveStateLabel('toString' as never, COPY), 'Saved');
  });

  it('buildActiveReadingModes preserves deterministic order and clear handlers', () => {
    const called: string[] = [];
    const modes = buildActiveReadingModes({
      isSpeaking: true,
      onStopTts: () => called.push('tts'),
      focusDimMode: false,
      onClearFocusDim: () => called.push('focus'),
      zenMode: true,
      onToggleZen: () => called.push('zen'),
      posHighlightEnabled: true,
      onTogglePosHighlight: () => called.push('pos'),
    });
    assert.deepEqual(modes.map((m) => m.id), ['tts', 'zen', 'pos']);
    modes.forEach((m) => m.clear());
    assert.deepEqual(called, ['tts', 'zen', 'pos']);
    assert.deepEqual(
      buildActiveReadingModes({
        isSpeaking: false,
        onStopTts: () => {},
        focusDimMode: false,
        onClearFocusDim: () => {},
        zenMode: false,
        onToggleZen: () => {},
        posHighlightEnabled: false,
        onTogglePosHighlight: () => {},
      }),
      [],
    );
  });

  it('computeToggledPosTags deduplicates malformed duplicate lists and toggles idempotently', () => {
    const dup: PosTag[] = ['noun', 'verb', 'noun'];
    assert.deepEqual(computeToggledPosTags(dup, 'noun'), ['verb']);
    assert.deepEqual(computeToggledPosTags(['verb'], 'adj'), ['verb', 'adj']);
    assert.deepEqual(computeToggledPosTags([], 'verb'), ['verb']);
  });

  it('computeTogglePosHighlightPatch restores all tags when enabling from empty', () => {
    const enabledPatch = computeTogglePosHighlightPatch(false, []);
    assert.equal(enabledPatch.posHighlightEnabled, true);
    assert.deepEqual(enabledPatch.posEnabledTags, [...ALL_POS_TAGS]);

    const keepPatch = computeTogglePosHighlightPatch(false, ['noun']);
    assert.deepEqual(keepPatch, { posHighlightEnabled: true });

    const disablePatch = computeTogglePosHighlightPatch(true, []);
    assert.deepEqual(disablePatch, { posHighlightEnabled: false });
  });

  it('formatFindHitStatus clamps NaN, negative, and out-of-bounds indices', () => {
    assert.equal(formatFindHitStatus('   ', 0, 5, 10), '输入关键词');
    assert.equal(formatFindHitStatus('abc', 0, 0, 0), '0 命中');
    assert.equal(formatFindHitStatus('abc', 0, Number.NaN, 5), '0 命中');
    assert.equal(formatFindHitStatus('abc', -5, 3, 7), '1 / 3 段 (7 处)');
    assert.equal(formatFindHitStatus('abc', Number.NaN, 3, 7), '1 / 3 段 (7 处)');
    assert.equal(formatFindHitStatus('abc', 99, 3, 7), '3 / 3 段 (7 处)');
    assert.equal(formatFindHitStatus('abc', 1, 3, Number.NaN), '2 / 3 段 (0 处)');
  });

  it('normalizeTitleDraftCommit rejects empty, whitespace-only, and unchanged titles', () => {
    assert.equal(normalizeTitleDraftCommit('', 'Old'), null);
    assert.equal(normalizeTitleDraftCommit('   \t\n ', 'Old'), null);
    assert.equal(normalizeTitleDraftCommit('  Old  ', 'Old'), null);
    assert.equal(normalizeTitleDraftCommit('  New Title  ', 'Old'), 'New Title');
  });
});
