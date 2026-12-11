import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatTelemetryDifficulty,
  formatTelemetryRecall,
  formatTelemetryStability,
  formatTimerPillLabel,
  getScopeKindLabel,
  getSpeakButtonTitle,
  isFocusMicrobarPinned,
  shouldShowTimerPill,
} from '../src/features/memory/reviewMicrobarHelpers.ts';

describe('reviewMicrobarHelpers boundary & adversarial tests', () => {
  it('getScopeKindLabel maps known and unknown/nullish kinds deterministically', () => {
    assert.equal(getScopeKindLabel('random_branch'), '分支抽测');
    assert.equal(getScopeKindLabel('neural'), '神经流');
    assert.equal(getScopeKindLabel('topic'), '范围');
    assert.equal(getScopeKindLabel(null), '范围');
    assert.equal(getScopeKindLabel(undefined), '范围');
  });

  it('shouldShowTimerPill and isFocusMicrobarPinned reject NaN/Infinity remaining seconds', () => {
    assert.equal(shouldShowTimerPill(null, false), false);
    assert.equal(shouldShowTimerPill(Number.NaN, false), false);
    assert.equal(shouldShowTimerPill(Number.POSITIVE_INFINITY, false), false);
    assert.equal(shouldShowTimerPill(0, false), true);
    assert.equal(shouldShowTimerPill(null, true), true);

    assert.equal(
      isFocusMicrobarPinned({ timerRemainingSec: null, timerDone: false, isSpeaking: false, showFocusTelemetry: false }),
      false,
    );
    assert.equal(
      isFocusMicrobarPinned({ timerRemainingSec: Number.NaN, timerDone: false, isSpeaking: false, showFocusTelemetry: false }),
      false,
    );
    assert.equal(
      isFocusMicrobarPinned({ timerRemainingSec: null, timerDone: false, isSpeaking: true, showFocusTelemetry: false }),
      true,
    );
    assert.equal(
      isFocusMicrobarPinned({ timerRemainingSec: null, timerDone: false, isSpeaking: false, showFocusTelemetry: true }),
      true,
    );
  });

  it('formatTimerPillLabel and getSpeakButtonTitle handle focus vs non-focus modes', () => {
    assert.equal(formatTimerPillLabel(125, false), '02:05');
    assert.equal(formatTimerPillLabel(-5, true), '00:00');
    assert.equal(formatTimerPillLabel(null, true), '完成');
    assert.equal(formatTimerPillLabel(null, false), '已完成');
    assert.equal(formatTimerPillLabel(Number.NaN, true), '完成');
    assert.equal(formatTimerPillLabel(90, false, (s) => `${s}s`), '90s');

    assert.equal(getSpeakButtonTitle(true, true, true), '停止朗读 (R)');
    assert.equal(getSpeakButtonTitle(false, true, true), '朗读当前卡 (R) · 自动朗读已开启');
    assert.equal(getSpeakButtonTitle(false, false, true), '朗读当前卡 (R)');
    assert.equal(getSpeakButtonTitle(false, true, false), '朗读当前卡 (R)');
  });

  it('telemetry formatters guard against null, undefined, zero, negative, and non-finite values', () => {
    assert.equal(formatTelemetryDifficulty(null), '-');
    assert.equal(formatTelemetryDifficulty(undefined), '-');
    assert.equal(formatTelemetryDifficulty(Number.NaN), '-');
    assert.equal(formatTelemetryDifficulty(5.26), '5.3');

    const mockPct = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);
    assert.equal(formatTelemetryRecall(0, 0.9, mockPct), '新卡');
    assert.equal(formatTelemetryRecall(Number.NaN, 0.9, mockPct), '新卡');
    assert.equal(formatTelemetryRecall(3, 0.85, mockPct), '85%');
    assert.equal(formatTelemetryRecall(3, Number.NaN, mockPct), '-');

    const mockFmtDays = (d: number) => `${d}d`;
    assert.equal(formatTelemetryStability(0, mockFmtDays), '新卡');
    assert.equal(formatTelemetryStability(-2, mockFmtDays), '新卡');
    assert.equal(formatTelemetryStability(Number.NaN, mockFmtDays), '新卡');
    assert.equal(formatTelemetryStability(14, mockFmtDays), '14d');
  });
});
