import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDailyReadingSeries,
  computeAutoPostponePlan,
  computeCircadianProfile,
  computeExamSchedule,
  estimateAutoAFactor,
  estimateCefrLevel,
  filterCardsBySubset,
  filterTopicsBySubset,
} from '../shared/advancedScheduling.ts';
import type { Card, ExamPlan, SleepLog, SubsetRule, Topic } from '../shared/types.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const FIXED_NOW = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();

function makeTopic(overrides: Partial<Topic> = {}): Topic {
  return {
    id: 'topic-1',
    title: 'Sample Topic',
    reference: '',
    parent_id: null,
    priority: 50,
    status: 'open',
    is_folder: 0,
    due_at: FIXED_NOW - DAY_MS,
    read_at: FIXED_NOW - 2 * DAY_MS,
    a_factor: 2.0,
    review_count: 1,
    ...overrides,
  } as Topic;
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    topic_id: 'topic-1',
    deck_name: 'Default',
    kind: 'qa',
    front: 'Q',
    back: 'A',
    reps: 2,
    lapses: 0,
    suspended: 0,
    rwkv_recall: null,
    fsrs_retrievability: null,
    ...overrides,
  } as Card;
}

function makePlan(overrides: Partial<ExamPlan> = {}): ExamPlan {
  return {
    id: 'exam-1',
    title: 'Finals',
    exam_date_ms: FIXED_NOW + 10 * DAY_MS,
    target_retention: 0.9,
    ...overrides,
  } as ExamPlan;
}

function rule(field: SubsetRule['field'], op: SubsetRule['op'], value: SubsetRule['value']): SubsetRule {
  return { field, op, value };
}

describe('advancedScheduling adversarial coverage', () => {
  it('estimateAutoAFactor bounds NaN/Infinity/negative inputs and separates all 4 length tiers', () => {
    for (const [c, p] of [
      [Number.NaN, 50],
      [1000, Number.NaN],
      [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [-500, -100],
      [100_000, 250],
    ] as const) {
      const v = estimateAutoAFactor(c, p);
      assert.equal(Number.isFinite(v), true);
      assert.ok(v >= 1.2 && v <= 4.5);
    }
    const tiers = [
      estimateAutoAFactor(100, 50),
      estimateAutoAFactor(1000, 50),
      estimateAutoAFactor(4000, 50),
      estimateAutoAFactor(10_000, 50),
    ];
    assert.equal(new Set(tiers).size, 4);
  });

  it('computeAutoPostponePlan excludes folders/non-open, clamps budget & postponeDays, and breaks ties deterministically', () => {
    const topics = [
      makeTopic({ id: 'f-1', is_folder: 1, priority: 99 }),
      makeTopic({ id: 'd-1', status: 'done', priority: 99 }),
      makeTopic({ id: 't-c', priority: 70, due_at: FIXED_NOW - 2 * DAY_MS }),
      makeTopic({ id: 't-a', priority: 70, due_at: FIXED_NOW - 2 * DAY_MS }),
      makeTopic({ id: 't-b', priority: 70, due_at: FIXED_NOW - 3 * DAY_MS }),
      makeTopic({ id: 't-hi', priority: 90, due_at: FIXED_NOW - DAY_MS }),
    ];
    const plan = computeAutoPostponePlan(topics, 0, FIXED_NOW);
    assert.deepEqual(
      plan.map((p) => p.topicId),
      ['t-b', 't-a', 't-c'],
    );
    const nanPlan = computeAutoPostponePlan(topics, Number.NaN, Number.NaN);
    assert.equal(nanPlan.length, 3);
    assert.ok(nanPlan.every((p) => p.postponeDays >= 1 && p.postponeDays <= 45 && Number.isFinite(p.newDueAt)));
  });

  it('filterTopicsBySubset and filterCardsBySubset enforce all operators, epsilon, NaN rejection, and fallbacks', () => {
    const topics = [
      makeTopic({ id: 'f', is_folder: 1, title: 'Quantum' }),
      makeTopic({ id: 't1', title: 'Quantum', priority: 0.1 + 0.2, read_at: null }),
      makeTopic({ id: 't2', title: 'Optics', priority: 80, read_at: FIXED_NOW - 5 * DAY_MS }),
    ];
    assert.deepEqual(filterTopicsBySubset(topics, [rule('priority', 'eq', 0.3)], FIXED_NOW).map((t) => t.id), ['t1']);
    assert.deepEqual(filterTopicsBySubset(topics, [rule('priority', 'neq', 0.3)], FIXED_NOW).map((t) => t.id), ['t2']);
    assert.deepEqual(filterTopicsBySubset(topics, [rule('days_since_read', 'eq', 999)], FIXED_NOW).map((t) => t.id), ['t1']);
    assert.deepEqual(filterTopicsBySubset(topics, [rule('title_contains', 'contains', 'qUaNt')], FIXED_NOW).map((t) => t.id), ['t1']);
    assert.equal(filterTopicsBySubset(topics, [rule('priority', 'eq', Number.NaN)], FIXED_NOW).length, 0);

    const cards = [
      makeCard({ id: 'c-rwkv', rwkv_recall: 0.42, fsrs_retrievability: 0.9, reps: 5, suspended: 0 }),
      makeCard({ id: 'c-fsrs', rwkv_recall: null, fsrs_retrievability: 0.7, reps: 5, suspended: 1 }),
      makeCard({ id: 'c-unseen', rwkv_recall: null, fsrs_retrievability: null, reps: 0, suspended: 0 }),
      makeCard({ id: 'c-seen', rwkv_recall: null, fsrs_retrievability: null, reps: 3, suspended: 0 }),
    ];
    assert.deepEqual(filterCardsBySubset(cards, [rule('retrievability', 'eq', 42)]).map((c) => c.id), ['c-rwkv']);
    assert.deepEqual(filterCardsBySubset(cards, [rule('retrievability', 'eq', 70)]).map((c) => c.id), ['c-fsrs']);
    assert.deepEqual(filterCardsBySubset(cards, [rule('retrievability', 'eq', 0)]).map((c) => c.id), ['c-unseen']);
    assert.deepEqual(filterCardsBySubset(cards, [rule('retrievability', 'eq', 100)]).map((c) => c.id), ['c-seen']);
    assert.deepEqual(filterCardsBySubset(cards, [rule('suspended', 'eq', true)]).map((c) => c.id), ['c-fsrs']);
    assert.equal(filterCardsBySubset(cards, [rule('retrievability', 'gt', Number.NaN)]).length, 0);
  });

  it('computeExamSchedule clamps past dates, handles NaN, excludes suspended, and distinguishes all 4 cramFactor tiers', () => {
    const cards = [
      makeCard({ id: 'a', reps: 0 }),
      makeCard({ id: 'b', reps: 5, rwkv_recall: 0.8 }),
      makeCard({ id: 's', reps: 0, suspended: 1 }),
    ];
    const past = computeExamSchedule(makePlan({ exam_date_ms: FIXED_NOW - 5 * DAY_MS }), cards, FIXED_NOW);
    assert.equal(past.days_remaining, 1);
    assert.equal(past.scoped_cards, 2);
    assert.equal(past.unseen_cards, 1);

    const nanPlan = computeExamSchedule(makePlan({ exam_date_ms: Number.NaN, target_retention: Number.NaN }), cards, Number.NaN);
    assert.ok(nanPlan.readiness_score >= 0 && nanPlan.readiness_score <= 1);

    const crams = [2, 5, 10, 20].map(
      (d) => computeExamSchedule(makePlan({ exam_date_ms: FIXED_NOW + d * DAY_MS }), cards, FIXED_NOW).cram_factor,
    );
    assert.deepEqual(crams, [2.2, 1.7, 1.35, 1.05]);
  });

  it('computeCircadianProfile filters bad sleep logs, prevents duration overflow, and blends retention at >=3 reviews', () => {
    const badLogs = [
      { id: '1', sleep_start_ms: FIXED_NOW, wake_end_ms: FIXED_NOW - HOUR_MS },
      { id: '2', sleep_start_ms: FIXED_NOW, wake_end_ms: FIXED_NOW + DAY_MS + HOUR_MS },
      { id: '3', sleep_start_ms: Number.NaN, wake_end_ms: FIXED_NOW + 8 * HOUR_MS },
    ] as SleepLog[];

    const base = computeCircadianProfile(badLogs, []);
    assert.equal(base.avg_sleep_hours, null);
    assert.equal(base.avg_wake_hour, null);
    assert.equal(base.peak_hours.length, 3);
    assert.equal(base.recommended_plan.length, 4);

    const day0 = new Date(2026, 5, 10, 0, 0, 0, 0).getTime();
    const overflowEvents = [
      { reviewed_at: day0 + 10 * HOUR_MS, rating: 3, duration_ms: Number.MAX_VALUE },
      { reviewed_at: day0 + 10 * HOUR_MS + 1000, rating: 3, duration_ms: Number.MAX_VALUE },
      { reviewed_at: day0 + 10 * HOUR_MS + 2000, rating: 1, duration_ms: -100 },
      { reviewed_at: Number.NaN, rating: 3, duration_ms: 1000 },
    ];
    const prof = computeCircadianProfile([], overflowEvents);
    const h10 = prof.hourly[10]!;
    assert.equal(h10.review_count, 3);
    assert.equal(Number.isFinite(h10.avg_duration_ms), true);
    assert.equal(h10.retention_rate, 0.667);
  });

  it('estimateCefrLevel handles non-finite/negative inputs and all exact thresholds', () => {
    assert.equal(estimateCefrLevel(-10).level, 'A1');
    assert.equal(estimateCefrLevel(Number.NaN).level, 'A1');
    assert.equal(estimateCefrLevel(Number.POSITIVE_INFINITY).level, 'A1');
    assert.equal(estimateCefrLevel(0).level, 'A1');
    assert.equal(estimateCefrLevel(500).level, 'A2');
    assert.equal(estimateCefrLevel(1200).level, 'B1');
    assert.equal(estimateCefrLevel(2500).level, 'B2');
    assert.equal(estimateCefrLevel(5000).level, 'C1');
    assert.equal(estimateCefrLevel(9000).level, 'C2');
    assert.equal(estimateCefrLevel(50000).progress, 1);
  });

  it('buildDailyReadingSeries clamps window [7, 60], filters bad values, and tallies per local day', () => {
    assert.equal(buildDailyReadingSeries([], [], 2, FIXED_NOW).length, 7);
    assert.equal(buildDailyReadingSeries([], [], 99, FIXED_NOW).length, 60);
    assert.equal(buildDailyReadingSeries([], [], Number.NaN, FIXED_NOW).length, 14);

    const series = buildDailyReadingSeries(
      [
        { kind: 'topic_advance', value_ms: 100_000, created_at: FIXED_NOW },
        { kind: 'extract_create', value_ms: -50_000, created_at: FIXED_NOW },
        { kind: 'topic_advance', value_ms: Number.NaN, created_at: FIXED_NOW },
        { kind: 'topic_advance', value_ms: 60_000, created_at: FIXED_NOW - 30 * DAY_MS },
        { kind: 'topic_advance', value_ms: 60_000, created_at: Number.NaN },
      ],
      [FIXED_NOW, FIXED_NOW + 1000, FIXED_NOW - 30 * DAY_MS, Number.NaN],
      7,
      FIXED_NOW,
    );
    const today = series[series.length - 1]!;
    assert.equal(today.dwell_minutes, 1.7);
    assert.equal(today.topics_advanced, 2);
    assert.equal(today.extracts_created, 1);
    assert.equal(today.reviews_completed, 2);
  });
});
