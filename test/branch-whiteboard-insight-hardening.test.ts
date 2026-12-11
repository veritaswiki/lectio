import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  Card,
  ReviewSubmissionResult,
  RippleDelta,
  TopicBranchStats,
  WhiteboardItem,
  WhiteboardSection,
  WhiteboardSummary,
} from '../shared/types.ts';
import {
  buildBranchActionPayload,
  buildBranchStatCards,
  clampInt,
  computeBranchActionDisabled,
  formatBranchActionToast,
  getBranchConfirmSpec,
} from '../src/app/branchStatsModel.ts';
import {
  formatOutcomeMetrics,
  formatRippleRow,
  formatTelemetrySummary,
  getCurveChartWidth,
  INSIGHT_TABS,
  type ReviewSessionTelemetry,
} from '../src/features/memory/reviewInsightModel.ts';
import {
  collectScopedReviewTargets,
  computeSelectionSectionBounds,
  computeViewportCenter,
  GUEST_PREVIEW_BOARD_ID,
  resolveBoardBreadcrumbs,
  shouldPersistActiveBoardId,
} from '../src/features/whiteboard/whiteboardControllerModel.ts';
import { VIRTUAL_PREVIEW_BOARD_ID } from '../src/features/whiteboard/whiteboardSeed.ts';
import type { computeMemoryHeatForItem } from '../src/features/whiteboard/whiteboardTypes.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function stripQuotedLiterals(source: string): string {
  return source.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

function makeBranchStats(overrides: Partial<TopicBranchStats> = {}): TopicBranchStats {
  return {
    topic_id: 'topic-1',
    title: 'Distributed Systems',
    total_nodes: 18,
    max_depth: 4,
    doc_count: 12,
    folder_count: 3,
    concept_count: 3,
    open_docs: 7,
    done_docs: 3,
    archived_docs: 2,
    due_docs: 4,
    extract_count: 15,
    total_cards: 25,
    unseen_cards: 5,
    due_cards: 9,
    mature_cards: 11,
    suspended_cards: 1,
    avg_priority: 42.6,
    avg_stability_days: 14.2,
    total_dwell_ms: 180_000,
    ...overrides,
  };
}

function makeItem(overrides: Partial<WhiteboardItem> & { id: string }): WhiteboardItem {
  return {
    board_id: 'wb-1',
    kind: 'card',
    ref_id: null,
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    color: 'default',
    content: '',
    z_index: 1,
    collapsed: false,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function makeBoard(id: string, parentId: string | null): WhiteboardSummary {
  return {
    id,
    title: id,
    parent_id: parentId,
    viewport_x: 0,
    viewport_y: 0,
    viewport_zoom: 1,
    item_count: 0,
    section_count: 0,
    edge_count: 0,
    created_at: 1,
    updated_at: 1,
  };
}

function makeTelemetry(overrides: Partial<ReviewSessionTelemetry> = {}): ReviewSessionTelemetry {
  return {
    totalRemaining: 12,
    urgentCount: 4,
    unseenCount: 3,
    stableCount: 5,
    sessionReviewed: 8,
    sessionPassRatePct: 87.5,
    sessionAvgSec: '4.2s',
    todayTotalCount: 20,
    engineMode: 'rwkv',
    liveLatencyMs: 18.4,
    drillRemaining: 0,
    ...overrides,
  };
}

function makeOutcome(overrides: Partial<ReviewSubmissionResult> = {}): ReviewSubmissionResult {
  const card = {
    id: 'c-1',
    stability: 12.5,
    difficulty: 5.4,
  } as unknown as Card;
  return {
    reviewed_card: card,
    pre_review_recall: 0.62,
    post_review_recall: 0.94,
    engine_latency_ms: 11.2,
    undo_depth: 1,
    ripples: [],
    curve: null,
    stream: {} as ReviewSubmissionResult['stream'],
    ...overrides,
  };
}

function makeRipple(overrides: Partial<RippleDelta> = {}): RippleDelta {
  return {
    card_id: 'c-2',
    numeric_id: 2,
    front_preview: 'Consensus safety',
    deck_name: 'Core',
    relation: 'sibling_source',
    before_recall: 0.7,
    after_recall: 0.82,
    delta: 0.12,
    ...overrides,
  };
}

describe('branchStatsModel hardening', () => {
  it('clamps ints defensively for NaN, infinities, and out-of-range inputs', () => {
    assert.equal(clampInt(Number.NaN, 0, 100, 50), 50);
    assert.equal(clampInt(Number.POSITIVE_INFINITY, 0, 100, 50), 100);
    assert.equal(clampInt(Number.NEGATIVE_INFINITY, 0, 100, 50), 0);
    assert.equal(clampInt(-99, 1, 90, 5), 1);
    assert.equal(clampInt(250, 1, 90, 5), 90);
    assert.equal(clampInt(42.6, 0, 100, 50), 43);
  });

  it('builds stat cells cleanly for normal, null avg_priority, zero, and hostile non-finite stats', () => {
    const normal = buildBranchStatCards(makeBranchStats());
    assert.equal(normal.length, 4);
    assert.equal(normal[0]?.value, '12');
    assert.equal(normal[3]?.value, '均 P43');

    const nullPrio = buildBranchStatCards(makeBranchStats({ avg_priority: null }));
    assert.equal(nullPrio[3]?.value, '—');

    const hostile = buildBranchStatCards(
      makeBranchStats({
        doc_count: Number.NaN,
        due_docs: Number.POSITIVE_INFINITY,
        total_cards: -5,
        avg_priority: Number.NaN,
      }),
    );
    const serialized = JSON.stringify(hostile);
    assert.doesNotMatch(serialized, /\b(NaN|Infinity|undefined)\b/);
    assert.equal(hostile[0]?.value, '0');
    assert.equal(hostile[2]?.value, '0');
    assert.equal(hostile[3]?.value, '—');
  });

  it('builds clamped branch action payloads across all 6 actions', () => {
    const spread = buildBranchActionPayload('reprioritize', { prioMode: 'spread', startPrio: -10, endPrio: 150 });
    assert.deepEqual(spread, { action: 'reprioritize', mode: 'spread', start_priority: 0, end_priority: 100 });

    const uniform = buildBranchActionPayload('reprioritize', { prioMode: 'uniform', startPrio: 65, endPrio: 20 });
    assert.deepEqual(uniform, { action: 'reprioritize', mode: 'uniform', start_priority: 65, end_priority: 65 });

    const nanPrio = buildBranchActionPayload('reprioritize', { prioMode: 'uniform', startPrio: Number.NaN });
    assert.deepEqual(nanPrio, { action: 'reprioritize', mode: 'uniform', start_priority: 85, end_priority: 85 });

    const postponeLow = buildBranchActionPayload('postpone', { postponeDays: -3, includeCards: false });
    assert.deepEqual(postponeLow, { action: 'postpone', days: 1, spread: true, include_cards: false });

    const postponeHigh = buildBranchActionPayload('postpone', { postponeDays: 999, includeCards: true });
    assert.deepEqual(postponeHigh, { action: 'postpone', days: 90, spread: true, include_cards: true });

    assert.deepEqual(buildBranchActionPayload('advance', { includeCards: false }), { action: 'advance', include_cards: false });
    assert.deepEqual(buildBranchActionPayload('dismiss'), { action: 'dismiss' });
    assert.deepEqual(buildBranchActionPayload('restore'), { action: 'restore' });
    assert.deepEqual(buildBranchActionPayload('reset_cards'), { action: 'reset_cards' });
  });

  it('formats action toasts for topics only, cards only, both, and zero affected', () => {
    assert.equal(formatBranchActionToast('已推迟', { affected_topics: 4, affected_cards: 0 }), '已推迟（4 篇主题）');
    assert.equal(formatBranchActionToast('已重置', { affected_topics: 0, affected_cards: 9 }), '已重置（9 张卡片）');
    assert.equal(formatBranchActionToast('已推进', { affected_topics: 2, affected_cards: 5 }), '已推进（2 篇主题 · 5 张卡片）');
    assert.equal(formatBranchActionToast('已恢复', { affected_topics: 0, affected_cards: 0 }), '已恢复（当前分支无可变更元素）');
  });

  it('computes disabled states and confirmation specs accurately', () => {
    const busy = computeBranchActionDisabled(makeBranchStats(), true, true);
    assert.equal(Object.values(busy).every(Boolean), true);

    const noDocs = computeBranchActionDisabled(makeBranchStats({ doc_count: 0, open_docs: 0, done_docs: 0, archived_docs: 0, total_cards: 5 }), false, false);
    assert.equal(noDocs.reprioritize, true);
    assert.equal(noDocs.postpone, true);
    assert.equal(noDocs.restore, true);
    assert.equal(noDocs.reset_cards, false);

    const cardsIncluded = computeBranchActionDisabled(makeBranchStats({ open_docs: 0, total_cards: 5 }), false, true);
    assert.equal(cardsIncluded.postpone, false);

    assert.equal(getBranchConfirmSpec(null, makeBranchStats()), null);
    assert.equal(getBranchConfirmSpec('dismiss', null), null);
    const dismissSpec = getBranchConfirmSpec('dismiss', makeBranchStats());
    const resetSpec = getBranchConfirmSpec('reset_cards', makeBranchStats());
    assert.ok(dismissSpec && dismissSpec.message.includes('7'));
    assert.ok(resetSpec && resetSpec.message.includes('25'));
  });
});

describe('whiteboardControllerModel hardening', () => {
  it('computes viewport center with defensive zoom fallback and jitter', () => {
    assert.deepEqual(computeViewportCenter({ w: 1200, h: 720 }, { x: 0, y: 0, zoom: 1 }, 140, 90, 0), { x: 460, y: 270 });
    assert.deepEqual(computeViewportCenter({ w: 1200, h: 720 }, { x: 100, y: 60, zoom: 0.5 }, 100, 50, 28), { x: 928, y: 578 });
    for (const badZoom of [0, -1, 0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      const pt = computeViewportCenter({ w: 1000, h: 600 }, { x: 0, y: 0, zoom: badZoom }, 100, 50);
      assert.deepEqual(pt, { x: 400, y: 250 });
    }
  });

  it('computes selection section bounds for empty, single, negative, and unknown selections', () => {
    assert.deepEqual(computeSelectionSectionBounds([], []), { x: 120, y: 120, width: 460, height: 320 });
    const items = [
      makeItem({ id: 'a', x: -100, y: -50, width: 200, height: 100 }),
      makeItem({ id: 'b', x: 300, y: 200, width: 150, height: 80 }),
    ];
    assert.deepEqual(computeSelectionSectionBounds(items, ['ghost']), { x: 120, y: 120, width: 460, height: 320 });
    assert.deepEqual(computeSelectionSectionBounds(items, ['a', 'b']), { x: -128, y: -90, width: 606, height: 398 });
  });

  it('resolves board breadcrumbs safely across deep chains, broken parents, and cycles', () => {
    const root = makeBoard('b0', null);
    const l1 = makeBoard('b1', 'b0');
    const l2 = makeBoard('b2', 'b1');
    assert.deepEqual(resolveBoardBreadcrumbs([l2, root, l1], l2).map((b) => b.id), ['b0', 'b1', 'b2']);
    assert.deepEqual(resolveBoardBreadcrumbs([root], null), []);

    const orphan = makeBoard('orphan', 'missing-parent');
    assert.deepEqual(resolveBoardBreadcrumbs([orphan], orphan).map((b) => b.id), ['orphan']);

    const selfLoop = makeBoard('self', 'self');
    assert.deepEqual(resolveBoardBreadcrumbs([selfLoop], selfLoop).map((b) => b.id), ['self']);

    const cycA = makeBoard('a', 'b');
    const cycB = makeBoard('b', 'a');
    const cycChain = resolveBoardBreadcrumbs([cycA, cycB], cycA);
    assert.deepEqual(cycChain.map((b) => b.id), ['b', 'a']);
  });

  it('collects and deduplicates scoped review targets across board and sections', () => {
    const items = [
      makeItem({ id: 'i1', kind: 'card', ref_id: 'n1', x: 10, y: 10, width: 100, height: 80 }),
      makeItem({ id: 'i2', kind: 'topic', ref_id: 't1', x: 20, y: 20, width: 100, height: 80 }),
      makeItem({ id: 'i3', kind: 'topic', ref_id: null, x: 30, y: 30, width: 100, height: 80 }),
      makeItem({ id: 'i4', kind: 'topic', ref_id: 't2', x: 900, y: 900, width: 100, height: 80 }),
    ];
    const heat = new Map<string, ReturnType<typeof computeMemoryHeatForItem>>([
      ['i1', { cardIds: ['c1', 'c2'], dueCount: 1, cardCount: 2, avgRecall: 0.7, tone: 'warm' } as unknown as ReturnType<typeof computeMemoryHeatForItem>],
      ['i2', { cardIds: ['c2', 'c3'], dueCount: 0, cardCount: 2, avgRecall: 0.9, tone: 'jade' } as unknown as ReturnType<typeof computeMemoryHeatForItem>],
      ['i4', { cardIds: ['c4'], dueCount: 1, cardCount: 1, avgRecall: 0.4, tone: 'urgent' } as unknown as ReturnType<typeof computeMemoryHeatForItem>],
    ]);
    const whole = collectScopedReviewTargets(items, heat);
    assert.deepEqual(whole.cardIds, ['c1', 'c2', 'c3', 'c4']);
    assert.deepEqual(whole.topicIds, ['t1', 't2']);

    const section: WhiteboardSection = {
      id: 'sec-1', board_id: 'wb-1', title: 'S', x: 0, y: 0, width: 200, height: 200,
      color: 'blue', z_index: 1, created_at: 1, updated_at: 1,
    };
    const scoped = collectScopedReviewTargets(items, heat, section);
    assert.deepEqual(scoped.cardIds, ['c1', 'c2', 'c3']);
    assert.deepEqual(scoped.topicIds, ['t1']);
  });

  it('guards active board id persistence against virtual and guest preview ids', () => {
    assert.equal(shouldPersistActiveBoardId('wb-real', true), false);
    assert.equal(shouldPersistActiveBoardId(GUEST_PREVIEW_BOARD_ID, false), false);
    assert.equal(shouldPersistActiveBoardId(VIRTUAL_PREVIEW_BOARD_ID, false), false);
    assert.equal(shouldPersistActiveBoardId('   ', false), false);
    assert.equal(shouldPersistActiveBoardId('wb-real', false), true);
  });
});

describe('reviewInsightModel hardening', () => {
  it('defines INSIGHT_TABS in exact order and computes curve chart width', () => {
    assert.deepEqual(INSIGHT_TABS.map((t) => t.id), ['observatory', 'topology', 'curve']);
    assert.equal(getCurveChartWidth(false), 412);
    assert.equal(getCurveChartWidth(true), 600);
  });

  it('formats telemetry summary defensively preserving 0% pass rate and sanitizing NaN/negative values', () => {
    const zeroPass = formatTelemetrySummary(makeTelemetry({ sessionPassRatePct: 0, liveLatencyMs: -5, totalRemaining: -3 }));
    assert.equal(zeroPass.passRateText, '0%');
    assert.equal(zeroPass.latencyText, '0ms');
    assert.equal(zeroPass.totalRemaining, 0);

    const nullPass = formatTelemetrySummary(makeTelemetry({ sessionPassRatePct: null, liveLatencyMs: Number.NaN }));
    assert.equal(nullPass.passRateText, null);
    assert.equal(nullPass.latencyText, '0ms');
  });

  it('formats outcome metrics and ripple rows across positive, negative, zero, and NaN deltas', () => {
    const ok = formatOutcomeMetrics(makeOutcome());
    assert.equal(ok.latencyText, '11.2 ms');
    assert.equal(ok.difficultyText, '5.4');

    const bad = formatOutcomeMetrics(
      makeOutcome({
        engine_latency_ms: Number.NaN,
        reviewed_card: { id: 'c', stability: 1, difficulty: null } as unknown as Card,
      }),
    );
    assert.equal(bad.latencyText, '—');
    assert.equal(bad.difficultyText, '-');

    const up = formatRippleRow(makeRipple({ delta: 0.123, relation: 'reviewed' }));
    assert.equal(up.deltaClass, 'is-up');
    assert.equal(up.deltaText, '+12.3%');
    assert.equal(up.relationLabel, '本次卡片');

    const down = formatRippleRow(makeRipple({ delta: -0.054, relation: 'same_topic' }));
    assert.equal(down.deltaClass, 'is-down');
    assert.equal(down.deltaText, '-5.4%');
    assert.equal(down.relationLabel, '同主题关联');

    const zero = formatRippleRow(makeRipple({ delta: Number.NaN, relation: 'collection' }));
    assert.equal(zero.deltaClass, '');
    assert.equal(zero.deltaText, '+0.0%');
    assert.equal(zero.relationLabel, '记忆流联动');
  });
});

describe('Static Pack 3 L1, Guest-First, and zero-prose-comment guards', () => {
  const targetFiles = [
    'src/app/BranchStatsDialog.tsx',
    'src/app/branchStatsModel.ts',
    'src/features/whiteboard/useWhiteboardController.ts',
    'src/features/whiteboard/whiteboardControllerModel.ts',
    'src/features/memory/ReviewInsightDrawer.tsx',
    'src/features/memory/reviewInsightModel.ts',
  ];

  it('enforces zero prose comments and zero forwardRef across all refactored TS/TSX modules', () => {
    for (const rel of targetFiles) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8');
      const stripped = stripQuotedLiterals(src);
      assert.equal(/\/\//.test(stripped), false, `Found // comment in ${rel}`);
      assert.equal(/\/\*/.test(stripped), false, `Found /* comment in ${rel}`);
      assert.equal(/\bforwardRef\b/.test(stripped), false, `Found forwardRef in ${rel}`);
    }
  });

  it('enforces guestPreview fail-closed guards and race-condition protections in controller and dialog', () => {
    const wbSrc = readFileSync(resolve(ROOT, 'src/features/whiteboard/useWhiteboardController.ts'), 'utf8');
    assert.ok(wbSrc.includes('guardGuestWrite'));
    assert.ok(wbSrc.includes('flushInFlightRef'));
    assert.ok(wbSrc.includes('loadSeqRef'));

    const dlgSrc = readFileSync(resolve(ROOT, 'src/app/BranchStatsDialog.tsx'), 'utf8');
    assert.ok(dlgSrc.includes('loadSeqRef'));
    assert.ok(dlgSrc.includes('activeTopicRef'));
  });
});
