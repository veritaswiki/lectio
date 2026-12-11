import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildAuthStatus } from '../server/auth/authCodec.ts';
import {
  canPersistWorkspaceMutations,
  resolveTodayFlowCapability,
} from '../shared/runtimeMode.ts';
import type { AuthUser } from '../shared/types.ts';
import {
  clampSoftDailyQuota,
  computeSoftReviewBadgeCount,
  computeTodayQuotaSummary,
  DEFAULT_SOFT_DAILY_QUOTA,
  MAX_SOFT_DAILY_QUOTA,
  MIN_SOFT_DAILY_QUOTA,
} from '../src/app/todayFlowModel.ts';
import { computeRestoredScrollTop } from '../src/ui/useScrollPreservingTransition.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeUser(): AuthUser {
  return {
    id: 'usr_today_flow_test',
    username: 'reader',
    display_name: 'Reader',
    email: null,
    email_verified: false,
    role: 'user',
    tier: 'free',
    effective_tier: 'free',
    tier_expires_at: null,
    rwkv_enabled: false,
    storage_quota_mb: 256,
    max_topics: 200,
    max_cards: 2000,
    created_at: 1_700_000_000_000,
  };
}

describe('Today Flow anti-guilt soft daily quota model', () => {
  it('clamps quota bounds safely and falls back on non-finite input', () => {
    assert.equal(clampSoftDailyQuota(Number.NaN), DEFAULT_SOFT_DAILY_QUOTA);
    assert.equal(clampSoftDailyQuota(1), MIN_SOFT_DAILY_QUOTA);
    assert.equal(clampSoftDailyQuota(999), MAX_SOFT_DAILY_QUOTA);
    assert.equal(clampSoftDailyQuota(24.6), 25);
  });

  it('computes calm_empty, in_progress, overflow_gentle, and quota_met states without guilt badges', () => {
    const empty = computeTodayQuotaSummary({ dueTotal: 0, reviewedToday: 0, softQuota: 15 });
    assert.equal(empty.state, 'calm_empty');
    assert.equal(empty.remainingSoft, 0);
    assert.equal(empty.overflowCount, 0);
    assert.equal(computeSoftReviewBadgeCount(empty), 0);

    const active = computeTodayQuotaSummary({ dueTotal: 8, reviewedToday: 3, softQuota: 15 });
    assert.equal(active.state, 'in_progress');
    assert.equal(active.remainingSoft, 8);
    assert.equal(active.overflowCount, 0);
    assert.equal(computeSoftReviewBadgeCount(active), 8);

    const overflow = computeTodayQuotaSummary({ dueTotal: 140, reviewedToday: 5, softQuota: 15 });
    assert.equal(overflow.state, 'overflow_gentle');
    assert.equal(overflow.remainingSoft, 10);
    assert.equal(overflow.overflowCount, 130);
    assert.equal(computeSoftReviewBadgeCount(overflow), 10);

    const met = computeTodayQuotaSummary({ dueTotal: 125, reviewedToday: 15, softQuota: 15 });
    assert.equal(met.state, 'quota_met');
    assert.equal(met.remainingSoft, 0);
    assert.equal(met.overflowCount, 125);
    assert.equal(computeSoftReviewBadgeCount(met), 0);
  });
});

describe('Local-First zero-login and Guest-First fail-closed capability guards', () => {
  it('allows workspace mutations in local off mode and authenticated hosted mode, blocks guest preview', () => {
    const localOff = buildAuthStatus('off', 'all', null);
    assert.equal(canPersistWorkspaceMutations(localOff), true);
    assert.equal(resolveTodayFlowCapability(localOff), 'local');

    for (const mode of ['open', 'invite', 'single'] as const) {
      const guest = buildAuthStatus(mode, 'owner-only', null);
      assert.equal(canPersistWorkspaceMutations(guest), false);
      assert.equal(resolveTodayFlowCapability(guest), 'guest-preview');
    }

    const hostedAuthed = buildAuthStatus('open', 'owner-only', makeUser());
    assert.equal(canPersistWorkspaceMutations(hostedAuthed), true);
    assert.equal(resolveTodayFlowCapability(hostedAuthed), 'hosted-authed');
  });
});

describe('Scroll-preserving inline reading-to-editing transition', () => {
  it('computes exact scrollTop restoration delta when anchor shifts during layout swap', () => {
    assert.equal(computeRestoredScrollTop(420, 180, 180), 420);
    assert.equal(computeRestoredScrollTop(420, 180, 224), 464);
    assert.equal(computeRestoredScrollTop(40, 200, 100), 0);
  });
});

describe('UI copy jargon purge and architecture guardrails', () => {
  it('contains none of the purged engineering jargon strings in visible UI modules', () => {
    const files = [
      'src/app/moduleRegistry.ts',
      'src/app/appCommandsBuilder.ts',
      'src/app/shortcuts.ts',
      'src/app/ElementParametersDialog.tsx',
      'src/app/BranchStatsDialog.tsx',
      'src/app/AppTopbar.tsx',
      'src/app/FloatingLearningDock.tsx',
      'src/app/useStore.ts',
      'src/ui/PWAControls.tsx',
    ];
    const forbidden = [
      '显式 FSM',
      '视口剔除',
      'Bullet Zoom',
      'Prose↔Outliner',
      'Shift+Click Pinboard',
      'Quick-Look Pin',
      'Process Branch',
      'A-Factor 扩张乘子',
      'Element Parameters',
      'Move Element',
      'Readwise Reader 风格',
      '本地离线快照（只读降级）',
      '安装离线桌面应用 (PWA)',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const phrase of forbidden) {
        assert.equal(
          content.includes(phrase),
          false,
          `Unexpected jargon "${phrase}" found in ${rel}`,
        );
      }
    }
  });

  it('new Today Flow and Inline Excerpt modules avoid forwardRef and direct localStorage access', () => {
    const newFiles = [
      'src/app/TodayFlowBar.tsx',
      'src/app/todayFlowModel.ts',
      'src/ui/InlineExcerptEditor.tsx',
      'src/ui/useScrollPreservingTransition.ts',
    ];
    for (const rel of newFiles) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(content.includes('forwardRef'), false, `forwardRef forbidden in ${rel}`);
      assert.equal(content.includes('localStorage'), false, `direct localStorage forbidden in ${rel}`);
    }
  });
});
