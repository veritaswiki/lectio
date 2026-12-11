import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeTodayFlowState,
  DAILY_QUOTA_PRESETS,
  DEFAULT_DAILY_QUOTA,
  getTodayDateKey,
  isContinueBeyondQuotaActive,
  normalizeDailyQuota,
} from '../src/app/todayFlowModel.ts';
import {
  captureScrollAnchor,
  computeLockedScrollTop,
  focusWithoutScroll,
  preserveScrollTop,
  restoreScrollAnchor,
  type ScrollAnchor,
} from '../src/ui/scrollLock.ts';

test('normalizeDailyQuota validates presets and falls back safely', () => {
  assert.deepEqual([...DAILY_QUOTA_PRESETS], [10, 15, 20, 30, 50]);
  assert.equal(DEFAULT_DAILY_QUOTA, 20);
  for (const preset of DAILY_QUOTA_PRESETS) {
    assert.equal(normalizeDailyQuota(preset), preset);
    assert.equal(normalizeDailyQuota(String(preset)), preset);
  }
  assert.equal(normalizeDailyQuota(0), 20);
  assert.equal(normalizeDailyQuota(-10), 20);
  assert.equal(normalizeDailyQuota(25), 20);
  assert.equal(normalizeDailyQuota('not-a-number'), 20);
  assert.equal(normalizeDailyQuota(null), 20);
  assert.equal(normalizeDailyQuota(undefined), 20);
  assert.equal(normalizeDailyQuota(Number.NaN), 20);
});

test('isContinueBeyondQuotaActive resets automatically across date boundary', () => {
  const today = new Date(2026, 11, 10, 14, 0, 0);
  const tomorrow = new Date(2026, 11, 11, 0, 1, 0);
  const todayKey = getTodayDateKey(today);
  assert.equal(todayKey, '2026-12-10');
  assert.equal(isContinueBeyondQuotaActive(todayKey, today), true);
  assert.equal(isContinueBeyondQuotaActive(todayKey, tomorrow), false);
  assert.equal(isContinueBeyondQuotaActive(null, today), false);
  assert.equal(isContinueBeyondQuotaActive('', today), false);
});

test('computeTodayFlowState caps calm badge and triggers anti-guilt completion at quota', () => {
  const partial = computeTodayFlowState({
    todayCompleted: 8,
    sessionReviewed: 5,
    rawDueCount: 150,
    dailyQuota: 20,
    continueBeyondQuota: false,
  });
  assert.equal(partial.effectiveTodayCompleted, 8);
  assert.equal(partial.quotaRemaining, 12);
  assert.equal(partial.quotaMet, false);
  assert.equal(partial.showCalmCompletion, false);
  assert.equal(partial.calmBadgeCount, 12);
  assert.equal(partial.quotaMetBadge, false);
  assert.equal(partial.backlogHiddenCount, 138);
  assert.equal(partial.quotaProgressPct, 40);

  const done = computeTodayFlowState({
    todayCompleted: 20,
    sessionReviewed: 20,
    rawDueCount: 95,
    dailyQuota: 20,
    continueBeyondQuota: false,
  });
  assert.equal(done.quotaMet, true);
  assert.equal(done.showCalmCompletion, true);
  assert.equal(done.calmBadgeCount, 0);
  assert.equal(done.quotaMetBadge, true);
  assert.equal(done.backlogHiddenCount, 95);
  assert.equal(done.quotaProgressPct, 100);

  const extra = computeTodayFlowState({
    todayCompleted: 20,
    sessionReviewed: 22,
    rawDueCount: 95,
    dailyQuota: 20,
    continueBeyondQuota: true,
  });
  assert.equal(extra.effectiveTodayCompleted, 22);
  assert.equal(extra.showCalmCompletion, false);
  assert.equal(extra.calmBadgeCount, 95);
  assert.equal(extra.quotaMetBadge, false);
  assert.equal(extra.backlogHiddenCount, 0);
});

test('computeTodayFlowState bypasses quota gate for custom scopes, future horizon, and drill modes', () => {
  const scoped = computeTodayFlowState({
    todayCompleted: 25,
    sessionReviewed: 25,
    rawDueCount: 12,
    dailyQuota: 20,
    continueBeyondQuota: false,
    isCustomScope: true,
  });
  assert.equal(scoped.todayFlowActive, false);
  assert.equal(scoped.showCalmCompletion, false);

  const future = computeTodayFlowState({
    todayCompleted: 25,
    sessionReviewed: 25,
    rawDueCount: 12,
    dailyQuota: 20,
    continueBeyondQuota: false,
    horizonSec: 86400,
  });
  assert.equal(future.todayFlowActive, false);
  assert.equal(future.showCalmCompletion, false);

  const drill = computeTodayFlowState({
    todayCompleted: 25,
    sessionReviewed: 25,
    rawDueCount: 5,
    dailyQuota: 20,
    continueBeyondQuota: false,
    drillMode: 'final_drill',
  });
  assert.equal(drill.todayFlowActive, false);
  assert.equal(drill.showCalmCompletion, false);
});

test('computeTodayFlowState handles adversarial NaN and negative counts cleanly', () => {
  const safe = computeTodayFlowState({
    todayCompleted: Number.NaN,
    sessionReviewed: -5,
    rawDueCount: -99,
    dailyQuota: -1,
    continueBeyondQuota: false,
  });
  assert.equal(safe.effectiveTodayCompleted, 0);
  assert.equal(safe.dailyQuota, 20);
  assert.equal(safe.calmBadgeCount, 0);
  assert.equal(safe.backlogHiddenCount, 0);
  assert.equal(safe.quotaProgressPct, 0);
});

test('scrollLock computes zero-drift scrollTop and handles null containers safely', () => {
  const anchor: ScrollAnchor = { scrollTop: 420, targetTop: 180, blockIndex: 4 };
  assert.equal(computeLockedScrollTop(anchor, 180), 420);
  assert.equal(computeLockedScrollTop(anchor, 196), 436);
  assert.equal(computeLockedScrollTop(anchor, 160), 400);
  assert.equal(computeLockedScrollTop({ scrollTop: 10, targetTop: 100, blockIndex: 0 }, 50), 0);
  assert.equal(computeLockedScrollTop(anchor, null), 420);

  let top = 210;
  const fakeScroll = { scrollTop: 420 } as HTMLElement;
  const fakeTarget = {
    getBoundingClientRect: () => ({ top } as DOMRect),
  } as HTMLElement;

  const captured = captureScrollAnchor(fakeScroll, fakeTarget, 3);
  assert.deepEqual(captured, { scrollTop: 420, targetTop: 210, blockIndex: 3 });

  top = 224;
  const restoredDelta = restoreScrollAnchor(fakeScroll, fakeTarget, captured);
  assert.equal(restoredDelta, 14);
  assert.equal(fakeScroll.scrollTop, 434);

  assert.equal(preserveScrollTop(fakeScroll, 300), -134);
  assert.equal(fakeScroll.scrollTop, 300);
  assert.equal(preserveScrollTop(null, 300), 0);

  let focusedWithPreventScroll = false;
  const focusTarget = {
    focus: (opts?: FocusOptions) => {
      focusedWithPreventScroll = Boolean(opts?.preventScroll);
      fakeScroll.scrollTop = 999;
    },
  } as unknown as HTMLElement;
  const focusDelta = focusWithoutScroll(focusTarget, fakeScroll);
  assert.equal(focusedWithPreventScroll, true);
  assert.equal(focusDelta, -699);
  assert.equal(fakeScroll.scrollTop, 300);
});

test('ReviewStage, AppTopbar, and FloatingLearningDock contain zero legacy engineering jargon', () => {
  const targets = [
    'src/app/AppTopbar.tsx',
    'src/app/FloatingLearningDock.tsx',
    'src/features/memory/ReviewStage.tsx',
    'src/features/memory/ReviewStageMicrobar.tsx',
    'src/features/memory/ReviewStageBanners.tsx',
    'src/features/memory/ReviewCardCanvas.tsx',
    'src/features/memory/ReviewCardActions.tsx',
    'src/features/memory/ReviewDialogs.tsx',
  ];
  const forbidden = [
    'Quick-Look Pin',
    'RWKV 实时回忆概率',
    'FSRS-6 实时回忆概率',
    '非破坏性重排',
    '待学习列阵',
    '顽固卡诊疗',
    '目标保留率 R*',
    'A-Factor',
    '渐进阅读队列',
    '重置履历',
  ];
  for (const rel of targets) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    for (const term of forbidden) {
      assert.equal(
        content.includes(term),
        false,
        `Forbidden jargon "${term}" still present in ${rel}`,
      );
    }
  }
});
