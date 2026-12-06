/**
 * Algorithmic invariants, finite-value bounds, cycle/stack-overflow safety,
 * deterministic tie-breaking, and 100x scale performance regression suite.
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import {
  buildDailyReadingSeries,
  computeAutoPostponePlan,
  computeCircadianProfile,
  computeExamSchedule,
  estimateAutoAFactor,
  estimateCefrLevel,
} from '../shared/advancedScheduling.ts';
import {
  analyzeComprehensionCoverage,
  computeCognitivePriorityScore,
  computeFluencyMultiplier,
  disperseReviewQueue,
  orderForCognitiveFlow,
  RT_FLUENCY_MAX_MULTIPLIER,
  RT_FLUENCY_MAX_RATIO,
  RT_FLUENCY_MIN_MULTIPLIER,
  RT_FLUENCY_MIN_RATIO,
  type CognitiveQueueCard,
} from '../shared/cognitiveScheduler.ts';
import { DAY_MS } from '../shared/constants.ts';
import {
  collectBranchWithDepth,
  listValidMoveTargets,
  planBranchPostpone,
} from '../shared/knowledgeTree.ts';
import { findCurrentBlock, findCurrentBlockLinear } from '../shared/scrollMath.ts';
import type { Card, ExamPlan, SleepLog, Topic } from '../shared/types.ts';

const FIXED_NOW = 1_770_000_000_000;

function makeTopic(id: string, overrides: Partial<Topic> = {}): Topic {
  return {
    id,
    numeric_deck_id: 1,
    parent_id: null,
    title: `Topic ${id}`,
    body: '',
    source_kind: 'manual',
    source_path: null,
    reference: '',
    is_folder: 0,
    is_concept: 0,
    tree_order: 0,
    priority: 50,
    a_factor: 2.0,
    interval_days: 1,
    due_at: FIXED_NOW - DAY_MS,
    read_at: null,
    read_offset: 0,
    read_point_text: null,
    review_count: 1,
    dwell_ms: 0,
    pinned: 0,
    status: 'open',
    created_at: FIXED_NOW - 10 * DAY_MS,
    updated_at: FIXED_NOW - DAY_MS,
    last_edited_at: 0,
    extract_count: 0,
    card_count: 0,
    ...overrides,
  };
}

function makeCard(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    numeric_id: 1,
    topic_id: 't1',
    extract_id: null,
    note_id: null,
    numeric_note_id: null,
    numeric_deck_id: 1,
    deck_name: 'Default',
    kind: 'qa',
    cloze_index: 1,
    sync_key: null,
    front: `Question ${id}`,
    back: `Answer ${id}`,
    context_breadcrumb: null,
    block_uid: null,
    vocab_word_id: null,
    reference: null,
    state: 2,
    due_at: FIXED_NOW - DAY_MS,
    stability: 10,
    difficulty: 5,
    fsrs_retrievability: 0.85,
    rwkv_recall: 0.85,
    rwkv_interval_days: 10,
    reps: 3,
    lapses: 0,
    last_review_at: FIXED_NOW - 2 * DAY_MS,
    suspended: 0,
    snoozed_until: 0,
    created_at: FIXED_NOW - 10 * DAY_MS,
    ...overrides,
  };
}

function makeQueueCard(id: string, idx: number, overrides: Partial<CognitiveQueueCard> = {}): CognitiveQueueCard {
  return {
    id,
    topic_id: `topic-${idx % 17}`,
    extract_id: `ext-${idx % 29}`,
    front: `Concept alpha${idx % 31} beta${idx % 53} definition`,
    back: `Term${idx % 47}`,
    reps: (idx % 5) + 1,
    lapses: idx % 3,
    stability: 2 + (idx % 30),
    due_at: FIXED_NOW - ((idx % 14) - 3) * DAY_MS,
    created_at: FIXED_NOW - idx * 1000,
    rwkv_recall: 0.45 + ((idx % 50) / 100),
    fsrs_retrievability: 0.5 + ((idx % 45) / 100),
    ...overrides,
  };
}

function assertPermutation<T extends { id: string }>(input: readonly T[], output: readonly T[]): void {
  assert.equal(output.length, input.length, 'output length must match input length');
  const inCounts = new Map<string, number>();
  const outCounts = new Map<string, number>();
  for (const item of input) inCounts.set(item.id, (inCounts.get(item.id) ?? 0) + 1);
  for (const item of output) outCounts.set(item.id, (outCounts.get(item.id) ?? 0) + 1);
  assert.deepEqual(outCounts, inCounts, 'output must be an exact permutation of input');
}

describe('cognitiveScheduler finite-value bounds & permutation invariants', () => {
  it('computeFluencyMultiplier stays strictly bounded for finite and non-finite inputs', () => {
    const weirdValues = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1000,
      0,
      1,
      299,
      300,
      5000,
      120_000,
      120_001,
      1e18,
      null,
      undefined,
    ];
    const ratings: Array<1 | 2 | 3 | 4> = [1, 2, 3, 4];

    for (const d of weirdValues) {
      for (const m of weirdValues) {
        for (const r of ratings) {
          const res = computeFluencyMultiplier(d, m, r);
          assert.ok(Number.isFinite(res.multiplier), `non-finite multiplier for d=${d} m=${m} r=${r}`);
          assert.ok(Number.isFinite(res.rtRatio), `non-finite rtRatio for d=${d} m=${m} r=${r}`);
          assert.ok(
            res.multiplier >= RT_FLUENCY_MIN_MULTIPLIER && res.multiplier <= RT_FLUENCY_MAX_MULTIPLIER,
            `multiplier ${res.multiplier} out of bounds`,
          );
          assert.ok(
            res.rtRatio >= RT_FLUENCY_MIN_RATIO && res.rtRatio <= RT_FLUENCY_MAX_RATIO,
            `rtRatio ${res.rtRatio} out of bounds`,
          );
        }
      }
    }
  });

  it('computeCognitivePriorityScore guarantees finite score under NaN/Infinity/extreme card fields', () => {
    const weirdCards: CognitiveQueueCard[] = [
      makeQueueCard('c1', 1, { reps: Number.NaN, stability: Number.NaN, due_at: Number.NaN }),
      makeQueueCard('c2', 2, {
        reps: Number.POSITIVE_INFINITY,
        stability: Number.POSITIVE_INFINITY,
        due_at: Number.NEGATIVE_INFINITY,
        rwkv_recall: Number.NaN,
        fsrs_retrievability: Number.POSITIVE_INFINITY,
      }),
      makeQueueCard('c3', 3, {
        reps: -5,
        stability: -100,
        due_at: -1e308,
        rwkv_recall: 0.85,
      }),
      makeQueueCard('c4', 4, {
        reps: 5,
        stability: 1e308,
        due_at: 1e308,
        rwkv_recall: -10,
      }),
    ];

    const weirdOpts = [
      { targetRetention: Number.NaN, topicPriority: Number.NaN, nowMs: Number.NaN },
      {
        targetRetention: Number.POSITIVE_INFINITY,
        topicPriority: Number.NEGATIVE_INFINITY,
        nowMs: Number.POSITIVE_INFINITY,
      },
      { targetRetention: -1, topicPriority: 9999, nowMs: 1e308 },
    ];

    for (const card of weirdCards) {
      for (const opts of weirdOpts) {
        const score = computeCognitivePriorityScore(card, opts);
        assert.ok(Number.isFinite(score), `non-finite score for ${card.id}`);
      }
    }
  });

  it('disperseReviewQueue & orderForCognitiveFlow preserve exact permutations under NaN/Infinity options', () => {
    const cards = Array.from({ length: 40 }, (_, i) =>
      makeQueueCard(`card-${i}`, i, {
        rwkv_recall: i % 4 === 0 ? 0.9 : 0.72 + (i % 10) * 0.02,
      }),
    );

    const weirdDisperseOpts = [
      { minGap: Number.NaN, windowSize: Number.NaN, lexicalOverlapThreshold: Number.NaN },
      {
        minGap: Number.POSITIVE_INFINITY,
        windowSize: Number.POSITIVE_INFINITY,
        lexicalOverlapThreshold: Number.POSITIVE_INFINITY,
      },
      {
        minGap: Number.NEGATIVE_INFINITY,
        windowSize: Number.NEGATIVE_INFINITY,
        lexicalOverlapThreshold: -5,
      },
      { minGap: 0, windowSize: 0, lexicalOverlapThreshold: 5 },
      { minGap: 999, windowSize: 99999, lexicalOverlapThreshold: 0.5 },
    ];

    for (const opts of weirdDisperseOpts) {
      const out = disperseReviewQueue(cards, opts);
      assertPermutation(cards, out);
    }

    const weirdFlowOpts = [
      {
        maxWarmupCards: Number.NaN,
        minGap: Number.NaN,
        windowSize: Number.NaN,
        nowMs: Number.NaN,
        targetRetention: Number.NaN,
        lexicalOverlapThreshold: Number.NaN,
      },
      {
        maxWarmupCards: Number.POSITIVE_INFINITY,
        minGap: Number.POSITIVE_INFINITY,
        windowSize: Number.POSITIVE_INFINITY,
        nowMs: Number.NEGATIVE_INFINITY,
      },
      {
        maxWarmupCards: -10,
        minGap: -3,
        windowSize: -1,
        nowMs: FIXED_NOW,
      },
    ];

    for (const opts of weirdFlowOpts) {
      const out = orderForCognitiveFlow(cards, opts);
      assertPermutation(cards, out);
    }

    // Duplicate IDs must still preserve permutation length and elements
    const dupCards = [
      makeQueueCard('dup', 0, { rwkv_recall: 0.9 }),
      makeQueueCard('dup', 1, { rwkv_recall: 0.9 }),
      makeQueueCard('c2', 2, { rwkv_recall: 0.8 }),
      makeQueueCard('c3', 3, { rwkv_recall: 0.7 }),
      makeQueueCard('c4', 4, { rwkv_recall: 0.6 }),
    ];
    assertPermutation(dupCards, orderForCognitiveFlow(dupCards, { nowMs: FIXED_NOW }));
  });

  it('analyzeComprehensionCoverage guarantees finite coveragePct in [0, 100] and non-negative integer counts', () => {
    const inputs = ['', '   ', '12345 !!!', 'Quantum entanglement demonstrates nonlocal correlations across macroscopic distances.'];
    const dicts: Array<ReadonlyMap<string, string> | Record<string, string>> = [
      new Map(),
      { quantum: 'known', entanglement: 'learning' },
      new Map([
        ['quantum', 'known'],
        ['entanglement', 'known'],
        ['demonstrates', 'known'],
        ['nonlocal', 'known'],
        ['correlations', 'known'],
        ['across', 'known'],
        ['macroscopic', 'known'],
        ['distances', 'known'],
      ]),
    ];

    for (const text of inputs) {
      for (const dict of dicts) {
        const cov = analyzeComprehensionCoverage(text, dict);
        assert.ok(Number.isFinite(cov.coveragePct) && cov.coveragePct >= 0 && cov.coveragePct <= 100);
        for (const n of [cov.totalTokens, cov.uniqueWords, cov.knownCount, cov.learningCount, cov.unseenCount]) {
          assert.ok(Number.isInteger(n) && n >= 0);
        }
        assert.equal(cov.knownCount + cov.learningCount + cov.unseenCount, cov.totalTokens);
      }
    }
  });
});

describe('advancedScheduling finite-value bounds & deterministic tie-breaking', () => {
  it('estimateAutoAFactor guards non-finite and negative inputs into [1.2, 4.5]', () => {
    const vals = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -500, 0, 50, 100, 50000];
    for (const c of vals) {
      for (const p of vals) {
        const af = estimateAutoAFactor(c, p);
        assert.ok(Number.isFinite(af) && af >= 1.2 && af <= 4.5, `invalid A-Factor ${af} for c=${c}, p=${p}`);
      }
    }
    assert.equal(estimateAutoAFactor(Number.NaN, Number.NaN), estimateAutoAFactor(0, 50));
    assert.equal(estimateAutoAFactor(-100, 50), estimateAutoAFactor(0, 50));
  });

  it('computeAutoPostponePlan guards non-finite budget/nowMs/priority/due_at and tie-breaks deterministically by id', () => {
    const topics: Topic[] = [
      makeTopic('z-id', { priority: Number.NaN, due_at: Number.NaN }),
      makeTopic('a-id', { priority: Number.NaN, due_at: Number.NaN }),
      makeTopic('m-id', { priority: 50, due_at: FIXED_NOW }),
      makeTopic('b-id', { priority: 50, due_at: FIXED_NOW }),
      makeTopic('hi-id', { priority: 90, due_at: FIXED_NOW - DAY_MS }),
    ];

    const plan1 = computeAutoPostponePlan(topics, Number.NaN, FIXED_NOW);
    const plan2 = computeAutoPostponePlan([...topics].reverse(), -5, FIXED_NOW);
    assert.equal(plan1.length, 4);
    assert.equal(plan2.length, 4);
    assert.deepEqual(
      plan1.map((p) => p.topicId),
      plan2.map((p) => p.topicId),
      'tie-breaking must be deterministic regardless of input order',
    );
    // Remaining 4 after hi-id (priority 90) all have effective priority 50 and due_at FIXED_NOW -> sorted by id
    assert.deepEqual(
      plan2.map((p) => p.topicId),
      ['a-id', 'b-id', 'm-id', 'z-id'],
    );
    for (const item of plan2) {
      assert.ok(Number.isInteger(item.postponeDays) && item.postponeDays >= 1 && item.postponeDays <= 45);
      assert.ok(Number.isFinite(item.newDueAt) && item.newDueAt >= FIXED_NOW + DAY_MS);
    }

    const beforeNow = Date.now();
    const planBadNow = computeAutoPostponePlan(topics, Number.POSITIVE_INFINITY, Number.NaN);
    assert.equal(planBadNow.length, 4);
    for (const item of planBadNow) {
      assert.ok(Number.isInteger(item.postponeDays) && item.postponeDays >= 1 && item.postponeDays <= 45);
      assert.ok(Number.isFinite(item.newDueAt) && item.newDueAt >= beforeNow + DAY_MS);
    }
  });

  it('computeExamSchedule guards non-finite exam_date_ms, nowMs, target_retention, and recall', () => {
    const badPlan: ExamPlan = {
      id: 'exam-1',
      title: 'Finals',
      exam_date_ms: Number.NaN,
      scope_topic_id: null,
      target_retention: Number.NaN,
      status: 'active',
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    };
    const cards: Card[] = [
      makeCard('c1', { reps: 3, rwkv_recall: Number.NaN, fsrs_retrievability: Number.POSITIVE_INFINITY }),
      makeCard('c2', { reps: 2, rwkv_recall: -5, fsrs_retrievability: 2 }),
      makeCard('c3', { reps: 0, rwkv_recall: null, fsrs_retrievability: null }),
      makeCard('c4', { reps: Number.NaN, rwkv_recall: 10 }),
    ];

    for (const now of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, FIXED_NOW]) {
      const proj = computeExamSchedule(badPlan, cards, now);
      assert.ok(Number.isFinite(proj.readiness_score) && proj.readiness_score >= 0 && proj.readiness_score <= 1);
      assert.ok(Number.isFinite(proj.days_remaining) && proj.days_remaining >= 1);
      assert.ok(Number.isFinite(proj.recommended_daily_new) && proj.recommended_daily_new >= 0);
      assert.ok(
        Number.isFinite(proj.recommended_daily_reviews) &&
          proj.recommended_daily_reviews >= proj.recommended_daily_new,
      );
    }
  });

  it('computeCircadianProfile filters invalid sleep logs and guards non-finite review events', () => {
    const sleepLogs: SleepLog[] = [
      { id: 'bad1', sleep_start_ms: Number.NaN, wake_end_ms: FIXED_NOW, quality: 3, note: '', created_at: FIXED_NOW },
      { id: 'bad2', sleep_start_ms: FIXED_NOW, wake_end_ms: FIXED_NOW - 1000, quality: 3, note: '', created_at: FIXED_NOW },
      { id: 'bad3', sleep_start_ms: FIXED_NOW, wake_end_ms: FIXED_NOW + 25 * 3_600_000, quality: 3, note: '', created_at: FIXED_NOW },
      { id: 'bad4', sleep_start_ms: 1e20, wake_end_ms: 1e20 + 3_600_000, quality: 3, note: '', created_at: FIXED_NOW },
      { id: 'good', sleep_start_ms: FIXED_NOW - 8 * 3_600_000, wake_end_ms: FIXED_NOW, quality: 4, note: '', created_at: FIXED_NOW },
    ];
    const reviews = [
      { reviewed_at: Number.NaN, rating: 3, duration_ms: 2000 },
      { reviewed_at: Number.POSITIVE_INFINITY, rating: 3, duration_ms: 2000 },
      { reviewed_at: 1e20, rating: 3, duration_ms: 2000 },
      { reviewed_at: FIXED_NOW, rating: 3, duration_ms: Number.NaN },
      { reviewed_at: FIXED_NOW, rating: 1, duration_ms: -5000 },
      { reviewed_at: FIXED_NOW, rating: 4, duration_ms: 3000 },
    ];

    const profile = computeCircadianProfile(sleepLogs, reviews);
    assert.equal(profile.avg_sleep_hours, 8);
    assert.ok(profile.avg_wake_hour !== null && Number.isFinite(profile.avg_wake_hour));
    assert.equal(profile.hourly.length, 24);
    for (const h of profile.hourly) {
      assert.ok(Number.isFinite(h.alertness) && h.alertness >= 0.08 && h.alertness <= 1);
      assert.ok(h.retention_rate === null || (Number.isFinite(h.retention_rate) && h.retention_rate >= 0 && h.retention_rate <= 1));
      assert.ok(h.avg_duration_ms === null || (Number.isFinite(h.avg_duration_ms) && h.avg_duration_ms >= 0));
    }

    const emptySleepProfile = computeCircadianProfile(sleepLogs.slice(0, 4), []);
    assert.equal(emptySleepProfile.avg_sleep_hours, null);
    assert.equal(emptySleepProfile.avg_wake_hour, null);
  });

  it('estimateCefrLevel guards non-finite and negative knownWords', () => {
    for (const w of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -100, 0, 250, 20000]) {
      const res = estimateCefrLevel(w);
      assert.ok(Number.isFinite(res.progress) && res.progress >= 0 && res.progress <= 1);
    }
    assert.deepEqual(estimateCefrLevel(Number.NaN), { level: 'A1', progress: 0, nextTarget: 500 });
    assert.deepEqual(estimateCefrLevel(-42), { level: 'A1', progress: 0, nextTarget: 500 });
  });

  it('buildDailyReadingSeries guards non-finite daysCount, nowMs, timestamps, and negative/NaN value_ms', () => {
    const events = [
      { kind: 'topic_advance', value_ms: Number.NaN, created_at: FIXED_NOW },
      { kind: 'extract_create', value_ms: -99999, created_at: FIXED_NOW },
      { kind: 'dwell', value_ms: Number.POSITIVE_INFINITY, created_at: FIXED_NOW },
      { kind: 'dwell', value_ms: 120_000, created_at: FIXED_NOW },
      { kind: 'dwell', value_ms: 60_000, created_at: Number.NaN },
      { kind: 'dwell', value_ms: 60_000, created_at: 1e20 },
    ];
    const reviews = [FIXED_NOW, Number.NaN, Number.POSITIVE_INFINITY, 1e20];

    const series = buildDailyReadingSeries(events, reviews, Number.NaN, FIXED_NOW);
    assert.equal(series.length, 14);
    for (const pt of series) {
      assert.ok(Number.isFinite(pt.dwell_minutes) && pt.dwell_minutes >= 0);
      assert.ok(Number.isInteger(pt.topics_advanced) && pt.topics_advanced >= 0);
      assert.ok(Number.isInteger(pt.extracts_created) && pt.extracts_created >= 0);
      assert.ok(Number.isInteger(pt.reviews_completed) && pt.reviews_completed >= 0);
    }
    const today = series[series.length - 1]!;
    assert.equal(today.dwell_minutes, 2);
    assert.equal(today.topics_advanced, 1);
    assert.equal(today.extracts_created, 1);
    assert.equal(today.reviews_completed, 1);

    const seriesBadNow = buildDailyReadingSeries(events, reviews, 5, Number.NaN);
    assert.equal(seriesBadNow.length, 7);
    const seriesHighCount = buildDailyReadingSeries(events, reviews, 999, FIXED_NOW);
    assert.equal(seriesHighCount.length, 60);
  });
});

describe('knowledgeTree cycle safety, deep-tree safety, deterministic ordering & postpone bounds', () => {
  it('handles self-loop, 2-cycle, and cycle attached to subtree without infinite recursion', () => {
    const cyclicTopics: Topic[] = [
      makeTopic('root', { parent_id: null, title: 'Root' }),
      makeTopic('self', { parent_id: 'self', title: 'Self Loop' }),
      makeTopic('cycA', { parent_id: 'cycB', title: 'Cycle A' }),
      makeTopic('cycB', { parent_id: 'cycA', title: 'Cycle B' }),
      makeTopic('childOfCyc', { parent_id: 'cycA', title: 'Child of Cycle' }),
      makeTopic('normalChild', { parent_id: 'root', title: 'Normal Child' }),
    ];

    const targetsFromRoot = listValidMoveTargets(cyclicTopics, 'normalChild');
    assert.ok(targetsFromRoot.some((o) => o.id === null));
    assert.ok(targetsFromRoot.some((o) => o.id === 'root'));
    assert.ok(!targetsFromRoot.some((o) => o.id === 'normalChild'));

    const targetsFromCycle = listValidMoveTargets(cyclicTopics, 'cycA');
    assert.ok(targetsFromCycle.some((o) => o.id === 'root'));
    assert.ok(!targetsFromCycle.some((o) => o.id === 'cycA'));
    assert.ok(!targetsFromCycle.some((o) => o.id === 'cycB'));
    assert.ok(!targetsFromCycle.some((o) => o.id === 'childOfCyc'));

    const branchSelf = collectBranchWithDepth('self', cyclicTopics);
    assert.equal(branchSelf.length, 1);
    const branchCyc = collectBranchWithDepth('cycA', cyclicTopics);
    assert.equal(branchCyc.length, 3);
  });

  it('handles 10,000-node deep linear chain without stack overflow', () => {
    const n = 10_000;
    const chain: Topic[] = [];
    for (let i = 0; i < n; i++) {
      chain.push(
        makeTopic(`n-${i}`, {
          parent_id: i === 0 ? null : `n-${i - 1}`,
          title: `Node ${i}`,
        }),
      );
    }

    const t0 = performance.now();
    const branch = collectBranchWithDepth('n-0', chain);
    const targets = listValidMoveTargets(chain, `n-${n - 1}`);
    const elapsedMs = performance.now() - t0;

    assert.equal(branch.length, n);
    assert.equal(branch[n - 1]!.depth, n - 1);
    assert.equal(targets.length, n); // Root + n-1 nodes (excluding movingId)
    assert.equal(targets[targets.length - 1]!.depth, n - 1);
    assert.ok(elapsedMs < 1500, `10k deep chain took ${elapsedMs.toFixed(1)}ms`);
  });

  it('guards non-finite priority/tree_order and tie-breaks deterministically by id', () => {
    const topics: Topic[] = [
      makeTopic('root', { parent_id: null, title: 'Root' }),
      makeTopic('id-c', { parent_id: 'root', title: 'Same', priority: Number.NaN, tree_order: Number.NaN }),
      makeTopic('id-a', { parent_id: 'root', title: 'Same', priority: Number.NaN, tree_order: Number.NaN }),
      makeTopic('id-b', { parent_id: 'root', title: 'Same', priority: Number.NaN, tree_order: Number.NaN }),
    ];

    const branch1 = collectBranchWithDepth('root', topics).map((e) => e.topic.id);
    const branch2 = collectBranchWithDepth('root', [...topics].reverse()).map((e) => e.topic.id);
    assert.deepEqual(branch1, ['root', 'id-a', 'id-b', 'id-c']);
    assert.deepEqual(branch2, branch1);

    const move1 = listValidMoveTargets(topics, 'nonexistent').map((o) => o.id);
    const move2 = listValidMoveTargets([...topics].reverse(), 'nonexistent').map((o) => o.id);
    assert.deepEqual(move1, [null, 'root', 'id-a', 'id-b', 'id-c']);
    assert.deepEqual(move2, move1);
  });

  it('planBranchPostpone guards non-finite nowMs and topic.due_at', () => {
    const topics: Topic[] = [
      makeTopic('t1', { due_at: Number.NaN }),
      makeTopic('t2', { due_at: Number.NEGATIVE_INFINITY }),
      makeTopic('t3', { due_at: Number.POSITIVE_INFINITY }),
      makeTopic('t4', { due_at: FIXED_NOW - 5 * DAY_MS }),
    ];

    const plan = planBranchPostpone(topics, Number.NaN, true, FIXED_NOW);
    assert.equal(plan.length, 4);
    for (const item of plan) {
      assert.ok(Number.isInteger(item.shiftDays) && item.shiftDays >= 1 && item.shiftDays <= 365);
      assert.ok(Number.isFinite(item.newDueAt) && item.newDueAt >= FIXED_NOW + DAY_MS);
    }

    const planBadNow = planBranchPostpone(topics, 9999, true, Number.NaN);
    for (const item of planBadNow) {
      assert.ok(Number.isInteger(item.shiftDays) && item.shiftDays >= 1 && item.shiftDays <= 365);
      assert.ok(Number.isFinite(item.newDueAt));
    }
  });
});

describe('100x scale performance regression checks', () => {
  it('10,000 cards in disperseReviewQueue and orderForCognitiveFlow finish bounded without O(N^2)', () => {
    const n = 10_000;
    const cards = Array.from({ length: n }, (_, i) => makeQueueCard(`card-${i}`, i));

    const t0 = performance.now();
    const dispersed = disperseReviewQueue(cards, { minGap: 3, windowSize: Number.POSITIVE_INFINITY });
    const tDisperse = performance.now() - t0;
    assertPermutation(cards, dispersed);
    assert.ok(tDisperse < 2000, `10k disperseReviewQueue took ${tDisperse.toFixed(1)}ms`);

    const t1 = performance.now();
    const ordered = orderForCognitiveFlow(cards, {
      nowMs: FIXED_NOW,
      minGap: 3,
      windowSize: 24,
      maxWarmupCards: 2,
    });
    const tOrder = performance.now() - t1;
    assertPermutation(cards, ordered);
    assert.ok(tOrder < 2500, `10k orderForCognitiveFlow took ${tOrder.toFixed(1)}ms`);
  });

  it('10,000 topics in computeAutoPostponePlan, collectBranchWithDepth, and listValidMoveTargets finish bounded', () => {
    const n = 10_000;
    const topics: Topic[] = [];
    for (let i = 0; i < n; i++) {
      topics.push(
        makeTopic(`t-${i}`, {
          parent_id: i === 0 ? null : `t-${Math.floor((i - 1) / 4)}`,
          priority: i % 101,
          due_at: FIXED_NOW - (i % 30) * DAY_MS,
        }),
      );
    }

    const t0 = performance.now();
    const postpone = computeAutoPostponePlan(topics, 25, FIXED_NOW);
    const branch = collectBranchWithDepth('t-0', topics);
    const targets = listValidMoveTargets(topics, 't-1');
    const elapsedMs = performance.now() - t0;

    assert.equal(postpone.length, n - 25);
    assert.equal(branch.length, n);
    assert.ok(targets.length > 0 && targets.length < n);
    assert.ok(elapsedMs < 1500, `10k topic operations took ${elapsedMs.toFixed(1)}ms`);
  });

  it('100,000 offsets in findCurrentBlock finish sub-millisecond per query and match linear', () => {
    const n = 100_000;
    const offsets = new Array<number>(n);
    let y = 0;
    for (let i = 0; i < n; i++) {
      y += 40 + ((i * 37) % 240);
      offsets[i] = y;
    }

    const probes = [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      0,
      offsets[0]!,
      offsets[50_000]!,
      offsets[50_000]! + 1,
      offsets[n - 1]! + 500,
    ];
    for (const p of probes) {
      assert.equal(findCurrentBlock(offsets, p), findCurrentBlockLinear(offsets, p));
    }

    const t0 = performance.now();
    let sink = 0;
    for (let i = 0; i < 10_000; i++) {
      sink += findCurrentBlock(offsets, offsets[(i * 7919) % n]! + 1);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(Number.isFinite(sink));
    assert.ok(elapsedMs < 500, `10k queries over 100k offsets took ${elapsedMs.toFixed(1)}ms`);
  });
});
