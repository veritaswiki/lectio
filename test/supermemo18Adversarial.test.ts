import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampScheduleDays,
  computeProtectedAutoPostpone,
  computeSm18IntervalChoices,
  cutFinalDrill,
  gradeFinalDrillCard,
  lintCardAgainst20Rules,
  priorityFromRank,
  priorityFromTopPercent,
  rankPriorityQueue,
  rebalancePlanSlots,
  recordSessionReviewForFinalDrill,
  type DailyPlanSlot,
  type FinalDrillEntry,
} from '../shared/supermemo18.ts';
import type { Card, Topic } from '../shared/types.ts';

function makeCard(id: string): Card {
  return {
    id, numeric_id: 1, topic_id: 'top_1', extract_id: null, note_id: null,
    numeric_note_id: null, numeric_deck_id: 1, deck_name: 'Deck', kind: 'qa',
    cloze_index: 1, sync_key: null, front: 'Q', back: 'A', context_breadcrumb: 'Ctx',
    block_uid: null, vocab_word_id: null, reference: null, state: 2, due_at: 0,
    stability: 10, difficulty: 5, fsrs_retrievability: 0.9, rwkv_recall: 0.9,
    rwkv_interval_days: 10, reps: 1, lapses: 0, last_review_at: 0, suspended: 0,
    snoozed_until: 0, created_at: 0,
  };
}

function makeTopic(id: string, priority: number, overrides: Partial<Topic> = {}): Topic {
  const now = 1_700_000_000_000;
  return {
    id, numeric_deck_id: 1, parent_id: null, title: `T_${id}`, body: 'body',
    source_kind: 'manual', source_path: null, reference: '', is_folder: 0,
    tree_order: 0, priority, a_factor: 1.8, interval_days: 3, due_at: now - 86_400_000,
    read_at: null, read_offset: 0, read_point_text: null, review_count: 1, dwell_ms: 0,
    pinned: 0, status: 'open', created_at: now - 1000, updated_at: now, last_edited_at: 0,
    extract_count: 0, card_count: 0, ...overrides,
  };
}

describe('supermemo18 adversarial & property regression tests', () => {
  it('preserves Final Drill immutability and handles missing cards & attempt thresholds', () => {
    const c1 = makeCard('c1');
    const initial: readonly FinalDrillEntry[] = Object.freeze([
      Object.freeze({ cardId: 'c1', card: c1, attempts: 1, addedAt: 100 }),
    ]);

    const missing = gradeFinalDrillCard(initial, 'nonexistent', 1);
    assert.equal(missing.graduated, false);
    assert.equal(missing.attempts, 0);
    assert.equal(missing.shouldCheck20Rules, false);
    assert.equal(missing.nextQueue.length, 1);

    const updated = recordSessionReviewForFinalDrill(initial, c1, 2, 200);
    assert.equal(initial[0]!.attempts, 1);
    assert.equal(updated[0]!.attempts, 2);

    const removed = recordSessionReviewForFinalDrill(updated, c1, 4, 300);
    assert.equal(removed.length, 0);
    assert.deepEqual(cutFinalDrill(), []);
  });

  it('hardens clampScheduleDays and computeSm18IntervalChoices against NaN, Infinity, and overflow', () => {
    assert.equal(clampScheduleDays(Number.NaN), 1);
    assert.equal(clampScheduleDays(Number.POSITIVE_INFINITY), 1);
    assert.equal(clampScheduleDays(-50), 1);
    assert.equal(clampScheduleDays(99_999), 3650);

    const choices = computeSm18IntervalChoices({
      rwkvIntervalDays: Number.NaN,
      fsrsIntervalDays: -10,
      elapsedDays: 5000,
      prevIntervalDays: Number.POSITIVE_INFINITY,
      targetRetention: Number.NaN,
    });
    assert.equal(choices.length, 3);
    assert.equal(choices[0]!.id, 'fsrs');
    assert.equal(choices[0]!.recommended, true);
    assert.equal(choices[0]!.days, 3);
    assert.match(choices[0]!.subtitle, /R\*=90%/);
    assert.equal(choices[1]!.days, 3650);
    assert.equal(choices[2]!.days, 1);
  });

  it('hardens priority queue & auto-postpone against NaN, folders, closed topics, and tight dailyBudget', () => {
    assert.equal(priorityFromTopPercent(Number.NaN), 100);
    assert.equal(priorityFromTopPercent(-10), 100);
    assert.equal(priorityFromTopPercent(150), 0);
    assert.equal(priorityFromRank(Number.NaN, 5), 100);
    assert.equal(priorityFromRank(1, 0), 100);

    const now = 1_700_000_000_000;
    const topics = [
      makeTopic('folder', 100, { is_folder: 1 }),
      makeTopic('closed', 99, { status: 'done' }),
      makeTopic('nan_prio', Number.NaN),
      makeTopic('t1', 95),
      makeTopic('t2', 85),
      makeTopic('t3', 50),
      makeTopic('t4', 10),
    ];
    const ranked = rankPriorityQueue(topics, Number.NaN, now);
    assert.equal(ranked.length, 5);
    assert.ok(ranked.every((r) => !r.topic.is_folder && r.topic.status === 'open'));

    const plan = computeProtectedAutoPostpone(topics, {
      protectTopPercent: 30,
      dailyBudget: 0,
      nowMs: now,
    });
    assert.equal(plan.protectTopPercent, 30);
    const protectedIds = new Set(ranked.filter((r) => r.tier === 'protected').map((r) => r.topic.id));
    assert.ok(plan.postponedItems.every((item) => !protectedIds.has(item.topicId)));
  });

  it('verifies 20-Rules linter boundaries (occlusion, cloze groups/length, vague pronouns, leech, score floor)', () => {
    assert.deepEqual(
      lintCardAgainst20Rules({ front: 'x', back: 'y'.repeat(500), kind: 'occlusion', lapses: 99 }),
      { score: 100, grade: '优秀', issues: [] },
    );

    const clozeOk = lintCardAgainst20Rules({
      front: 'Ctx: {{c1::a}} {{c2::b}} {{c3::c}} ' + 'x'.repeat(10),
      back: 'a',
      kind: 'cloze',
      lapses: Number.NaN,
      contextBreadcrumb: 'Deck',
    });
    assert.equal(clozeOk.issues.some((i) => i.ruleNumber === 5), false);

    const clozeBad = lintCardAgainst20Rules({
      front: '{{c1::a}} {{c2::b}} {{c3::c}} {{c4::' + 'z'.repeat(37) + '}}',
      back: 'a',
      kind: 'cloze',
      lapses: 2,
      contextBreadcrumb: 'Deck',
    });
    assert.equal(clozeBad.issues.filter((i) => i.ruleNumber === 5).length, 2);
    assert.ok(clozeBad.issues.some((i) => i.ruleNumber === 19));

    const saturated = lintCardAgainst20Rules({
      front: '这个是什么概念为什么这么重要',
      back: '1. 甲、乙、丙、丁、戊；2. ' + '长'.repeat(100) + '；3. 结束。',
      kind: 'qa',
      lapses: 10,
    });
    assert.ok(saturated.score >= 0 && saturated.score <= 100);
    assert.equal(saturated.grade, '建议拆分');
  });

  it('enforces rebalancePlanSlots exact integer conservation, 5m floor, immutability, and NaN resilience', () => {
    const baseSlots: readonly DailyPlanSlot[] = Object.freeze([
      Object.freeze({ id: 'done', label: 'Done', focus: 'memory', fixed: false, plannedMin: 30, actualMin: 25, done: true }),
      Object.freeze({ id: 'fixed', label: 'Fixed', focus: 'reading', fixed: true, plannedMin: 20, actualMin: 0, done: false }),
      Object.freeze({ id: 'f1', label: 'F1', focus: 'language', fixed: false, plannedMin: 13, actualMin: 0, done: false }),
      Object.freeze({ id: 'f2', label: 'F2', focus: 'synthesis', fixed: false, plannedMin: 29, actualMin: 0, done: false }),
      Object.freeze({ id: 'f3', label: 'F3', focus: 'memory', fixed: false, plannedMin: 7, actualMin: 0, done: false }),
    ]);

    for (const budget of [15, 60, 77, 100, 133, 240, Number.NaN, -50]) {
      const out = rebalancePlanSlots(baseSlots, budget);
      assert.equal(out[0]!.actualMin, 25);
      assert.equal(out[1]!.plannedMin, 20);
      const flex = out.slice(2);
      assert.ok(flex.every((s) => Number.isInteger(s.plannedMin) && s.plannedMin >= 5));
      const safeBudget = Number.isFinite(budget) ? Math.max(15, Math.round(budget)) : 15;
      const expectedAvail = Math.max(flex.length * 5, safeBudget - 45);
      const flexSum = flex.reduce((acc, s) => acc + s.plannedMin, 0);
      assert.equal(flexSum, expectedAvail);
    }

    const nanSlots: DailyPlanSlot[] = [
      { id: 'a', label: 'A', focus: 'memory', fixed: false, plannedMin: Number.NaN, actualMin: 0, done: false },
      { id: 'b', label: 'B', focus: 'reading', fixed: false, plannedMin: -10, actualMin: 0, done: false },
    ];
    const res = rebalancePlanSlots(nanSlots, 50);
    assert.equal(res[0]!.plannedMin + res[1]!.plannedMin, 50);
    assert.ok(res[0]!.plannedMin >= 5 && res[1]!.plannedMin >= 5);
  });
});
