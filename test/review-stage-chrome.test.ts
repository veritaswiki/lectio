import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampProgressRatio,
  computeHasAdvancedOverrides,
  computeMicrobarPinned,
  isFollowingActiveCard,
  resolveEffectiveInspectedCardId,
  shouldFetchAnalyticsForTab,
  shouldHandleHintKey,
} from '../src/features/memory/reviewStageChromeUtils.ts';

describe('reviewStageChromeUtils boundary and adversarial invariants', () => {
  it('clampProgressRatio clamps NaN, Infinity, negative, and >100 values to [0, 1]', () => {
    assert.equal(clampProgressRatio(Number.NaN), 0);
    assert.equal(clampProgressRatio(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampProgressRatio(Number.NEGATIVE_INFINITY), 0);
    assert.equal(clampProgressRatio(-25), 0);
    assert.equal(clampProgressRatio(0), 0);
    assert.equal(clampProgressRatio(50), 0.5);
    assert.equal(clampProgressRatio(100), 1);
    assert.equal(clampProgressRatio(250), 1);
  });

  it('computeHasAdvancedOverrides ignores streamMixMode when custom card scope is active', () => {
    const base = {
      drillMode: 'stream',
      isCustomCardScope: false,
      streamMixMode: 'cards',
      formationStrategy: 'default',
      typeCheckEnabled: false,
      timerRemainingSec: null,
    };
    assert.equal(computeHasAdvancedOverrides(base), false);
    assert.equal(
      computeHasAdvancedOverrides({ ...base, isCustomCardScope: true, streamMixMode: 'interleaved' }),
      false,
    );
    assert.equal(
      computeHasAdvancedOverrides({ ...base, isCustomCardScope: false, streamMixMode: 'interleaved' }),
      true,
    );
    assert.equal(computeHasAdvancedOverrides({ ...base, drillMode: 'final_drill' }), true);
    assert.equal(computeHasAdvancedOverrides({ ...base, formationStrategy: 'hardest' }), true);
    assert.equal(computeHasAdvancedOverrides({ ...base, typeCheckEnabled: true }), true);
    assert.equal(computeHasAdvancedOverrides({ ...base, timerRemainingSec: 0 }), true);
  });

  it('computeMicrobarPinned activates on any pinning signal', () => {
    const idle = {
      horizonMenuOpen: false,
      advOpen: false,
      hasInsightTab: false,
      hasReviewScope: false,
      hasNonDefaultModePill: false,
      timerRemainingSec: null,
      timerDone: false,
      isSpeaking: false,
    };
    assert.equal(computeMicrobarPinned(idle), false);
    assert.equal(computeMicrobarPinned({ ...idle, horizonMenuOpen: true }), true);
    assert.equal(computeMicrobarPinned({ ...idle, timerRemainingSec: 12 }), true);
    assert.equal(computeMicrobarPinned({ ...idle, timerDone: true }), true);
    assert.equal(computeMicrobarPinned({ ...idle, isSpeaking: true }), true);
  });

  it('resolveEffectiveInspectedCardId and isFollowingActiveCard handle null and matching IDs', () => {
    assert.equal(resolveEffectiveInspectedCardId(null, null), null);
    assert.equal(resolveEffectiveInspectedCardId(null, 'c1'), 'c1');
    assert.equal(resolveEffectiveInspectedCardId('c2', 'c1'), 'c2');

    assert.equal(isFollowingActiveCard(null, null), true);
    assert.equal(isFollowingActiveCard(null, 'c1'), true);
    assert.equal(isFollowingActiveCard('c1', 'c1'), true);
    assert.equal(isFollowingActiveCard('c2', 'c1'), false);
    assert.equal(isFollowingActiveCard('c2', null), false);
  });

  it('shouldFetchAnalyticsForTab triggers only for observatory and topology', () => {
    assert.equal(shouldFetchAnalyticsForTab('observatory'), true);
    assert.equal(shouldFetchAnalyticsForTab('topology'), true);
    assert.equal(shouldFetchAnalyticsForTab('telemetry'), false);
    assert.equal(shouldFetchAnalyticsForTab(null), false);
  });

  it('shouldHandleHintKey blocks occlusion, revealed, modifiers, scrim, and editable targets', () => {
    const valid = {
      hasActiveCard: true,
      activeCardKind: 'cloze',
      revealed: false,
      hasActiveTopicItem: false,
      key: 'h',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      hasScrim: false,
      isEditableTarget: false,
    };
    assert.equal(shouldHandleHintKey(valid), true);
    assert.equal(shouldHandleHintKey({ ...valid, key: 'H' }), true);
    assert.equal(shouldHandleHintKey({ ...valid, activeCardKind: 'occlusion' }), false);
    assert.equal(shouldHandleHintKey({ ...valid, revealed: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, hasActiveTopicItem: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, ctrlKey: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, metaKey: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, hasScrim: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, isEditableTarget: true }), false);
    assert.equal(shouldHandleHintKey({ ...valid, key: 'j' }), false);
  });
});
