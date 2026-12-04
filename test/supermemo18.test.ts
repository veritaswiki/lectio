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

function makeCard(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    numeric_id: 1,
    topic_id: 'top_1',
    extract_id: null,
    note_id: null,
    numeric_note_id: null,
    numeric_deck_id: 1,
    deck_name: '测试主题',
    kind: 'qa',
    cloze_index: 1,
    sync_key: null,
    front: '什么是最小信息原则？',
    back: '每次回忆只提取一个原子知识点。',
    context_breadcrumb: 'SuperMemo',
    block_uid: null,
    vocab_word_id: null,
    reference: null,
    state: 2,
    due_at: Date.now(),
    stability: 12,
    difficulty: 5,
    fsrs_retrievability: 0.85,
    rwkv_recall: 0.84,
    rwkv_interval_days: 14,
    reps: 3,
    lapses: 0,
    last_review_at: Date.now() - 86_400_000 * 5,
    suspended: 0,
    snoozed_until: 0,
    created_at: Date.now() - 86_400_000 * 30,
    ...overrides,
  };
}

function makeTopic(id: string, priority: number, dueOffsetDays = -1): Topic {
  const now = 1_700_000_000_000;
  return {
    id,
    numeric_deck_id: 1,
    parent_id: null,
    title: `Topic ${id}`,
    body: 'Body text',
    source_kind: 'manual',
    source_path: null,
    reference: '',
    is_folder: 0,
    tree_order: 0,
    priority,
    a_factor: 1.8,
    interval_days: 3,
    due_at: now + dueOffsetDays * 86_400_000,
    read_at: null,
    read_offset: 0,
    read_point_text: null,
    review_count: 1,
    dwell_ms: 0,
    pinned: 0,
    status: 'open',
    created_at: now - 1000,
    updated_at: now,
    last_edited_at: 0,
    extract_count: 0,
    card_count: 0,
  };
}

describe('SuperMemo 18 Final Drill state machine', () => {
  it('collects low ratings (1/2) into Final Drill and graduates only on rating >= 3', () => {
    const c1 = makeCard('c1');
    const c2 = makeCard('c2');
    let q: FinalDrillEntry[] = [];

    q = recordSessionReviewForFinalDrill(q, c1, 1, 1000);
    q = recordSessionReviewForFinalDrill(q, c2, 2, 2000);
    assert.equal(q.length, 2);
    assert.deepEqual(q.map((e) => e.cardId), ['c1', 'c2']);

    // Failing c1 again in drill rotates it to tail and flags 20-rules check
    const failRes = gradeFinalDrillCard(q, 'c1', 1);
    assert.equal(failRes.graduated, false);
    assert.equal(failRes.attempts, 2);
    assert.equal(failRes.shouldCheck20Rules, true);
    assert.deepEqual(failRes.nextQueue.map((e) => e.cardId), ['c2', 'c1']);

    // Passing c2 graduates it
    const passRes = gradeFinalDrillCard(failRes.nextQueue, 'c2', 3);
    assert.equal(passRes.graduated, true);
    assert.deepEqual(passRes.nextQueue.map((e) => e.cardId), ['c1']);

    // Cut drills empties queue
    assert.deepEqual(cutFinalDrill(), []);
  });
});

describe('SuperMemo 17/18 Interval Choice (which_interval_do_you_want_to_use)', () => {
  it('returns RWKV, FSRS, Minimum Non-Regressive, and Minimum Incremental intervals', () => {
    const choices = computeSm18IntervalChoices({
      rwkvIntervalDays: 21.4,
      fsrsIntervalDays: 18.2,
      prevIntervalDays: 10,
      elapsedDays: 14.6,
      targetRetention: 0.9,
    });
    assert.equal(choices.length, 4);
    assert.equal(choices[0]!.id, 'rwkv');
    assert.equal(choices[0]!.days, 21);
    assert.equal(choices[0]!.recommended, true);
    assert.equal(choices[1]!.id, 'fsrs');
    assert.equal(choices[1]!.days, 18);
    assert.equal(choices[2]!.id, 'min_non_regressive');
    assert.equal(choices[2]!.days, 15); // floor(14.6) + 1
    assert.equal(choices[3]!.id, 'min_interval');
    assert.equal(choices[3]!.days, 11); // floor(10) + 1
    assert.equal(clampScheduleDays(0), 1);
    assert.equal(clampScheduleDays(99999), 3650);
  });
});

describe('SuperMemo 18 Priority Queue & Protected Auto-Postpone', () => {
  it('ranks topics with 0% = top priority and protects top X% during auto-postpone', () => {
    const now = 1_700_000_000_000;
    const topics = [
      makeTopic('t1', 98),
      makeTopic('t2', 85),
      makeTopic('t3', 60),
      makeTopic('t4', 40),
      makeTopic('t5', 15),
    ];
    const ranked = rankPriorityQueue(topics, 30, now);
    assert.equal(ranked[0]!.topic.id, 't1');
    assert.equal(ranked[0]!.rank, 1);
    assert.equal(ranked[0]!.topPercent, 0);
    assert.equal(ranked[0]!.tier, 'protected');
    assert.equal(ranked[4]!.topPercent, 100);
    assert.equal(ranked[4]!.tier, 'buffer');

    assert.equal(priorityFromTopPercent(0), 100);
    assert.equal(priorityFromTopPercent(25), 75);
    assert.equal(priorityFromRank(1, 5), 100);
    assert.equal(priorityFromRank(5, 5), 0);

    const plan = computeProtectedAutoPostpone(topics, {
      protectTopPercent: 30,
      dailyBudget: 1,
      nowMs: now,
    });
    // t1 (0%) and t2 (25%) are inside Top 30% -> both protected even when dailyBudget=1
    assert.equal(plan.protectedCount, 2);
    assert.equal(plan.postponedItems.length, 3);
    assert.deepEqual(plan.postponedItems.map((i) => i.topicId), ['t3', 't4', 't5']);
    assert.ok(plan.postponedItems.every((i) => i.newDueAt > now));
  });
});

describe('SuperMemo 20 Rules of Formulating Knowledge Linter', () => {
  it('scores crisp atomic cards highly and flags long enumeration / leech cards', () => {
    const good = lintCardAgainst20Rules({
      front: '在 FSRS-6 中，稳定度 S 的物理含义是什么？',
      back: '回忆概率从 100% 降至 90% 所需的天数。',
      kind: 'qa',
      lapses: 0,
      contextBreadcrumb: 'FSRS',
    });
    assert.equal(good.grade, '优秀');
    assert.equal(good.issues.length, 0);

    const bad = lintCardAgainst20Rules({
      front: '它的特征有哪些？',
      back: '1. 细胞水分减少导致体积变小；2. 多种酶活性降低导致代谢减慢；3. 细胞核体积增大且核膜内折、染色质收缩、染色加深、通透性改变、物质运输功能降低。',
      kind: 'qa',
      lapses: 3,
      contextBreadcrumb: null,
    });
    assert.equal(bad.grade, '建议拆分');
    const ruleNumbers = bad.issues.map((i) => i.ruleNumber);
    assert.ok(ruleNumbers.includes(4)); // Minimum info
    assert.ok(ruleNumbers.includes(10)); // Enumeration trap
    assert.ok(ruleNumbers.includes(16)); // Vague pronoun
    assert.ok(ruleNumbers.includes(19)); // Leech interference
  });
});

describe('SuperMemo Plan proportional time-block redistributor', () => {
  it('keeps fixed & done slots rigid while proportionally rebalancing open flexible slots', () => {
    const slots: DailyPlanSlot[] = [
      { id: 'mem', label: '临界记忆流', focus: 'memory', fixed: false, plannedMin: 40, actualMin: 20, done: true },
      { id: 'read', label: '渐进阅读', focus: 'reading', fixed: true, plannedMin: 40, actualMin: 0, done: false },
      { id: 'lang', label: '语境习词', focus: 'language', fixed: false, plannedMin: 30, actualMin: 0, done: false },
      { id: 'syn', label: '原子整理', focus: 'synthesis', fixed: false, plannedMin: 30, actualMin: 0, done: false },
    ];
    // Total budget = 140m. Done(20) + Fixed(40) = 60m -> 80m left split equally (40m + 40m)
    const rebalanced = rebalancePlanSlots(slots, 140);
    assert.equal(rebalanced.find((s) => s.id === 'mem')!.actualMin, 20);
    assert.equal(rebalanced.find((s) => s.id === 'read')!.plannedMin, 40);
    assert.equal(rebalanced.find((s) => s.id === 'lang')!.plannedMin, 40);
    assert.equal(rebalanced.find((s) => s.id === 'syn')!.plannedMin, 40);
  });
});

describe('SymbioteStore SuperMemo 18 integration', () => {
  it('supports non-destructive scheduleCardInterval and Top-X% protected auto-queue', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { SymbioteStore } = await import('../server/store.ts');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-sm18-'));
    const store = new SymbioteStore(tmpDir);
    try {
      await store.init();
      const tHigh = store.createTopic({ title: '核心论文', body: 'A'.repeat(400), priority: 96 });
      const tLow1 = store.createTopic({ title: '背景材料 1', body: 'B'.repeat(400), priority: 20 });
      const tLow2 = store.createTopic({ title: '背景材料 2', body: 'C'.repeat(400), priority: 10 });
      assert.ok(tHigh.id && tLow1.id && tLow2.id);

      const autoRes = store.runAutoQueueOptimization({ protect_top_percent: 30, daily_budget: 1 });
      assert.equal(autoRes.protect_top_percent, 30);
      assert.ok(autoRes.protected_count >= 1);
      assert.ok(autoRes.postponed_count >= 1);

      const { cards } = await store.createCard({
        topic_id: tHigh.id,
        kind: 'qa',
        front: 'SuperMemo 18 的 Final Drill 何时让卡片出列？',
        back: '评分达到良好或轻松（>=3）时出列，且不扭曲长期 DSR 间隔。',
      });
      const card = cards[0]!;
      const scheduled = await store.scheduleCardInterval(card.id, 12);
      assert.equal(scheduled.scheduled_days, 12);
      assert.equal(scheduled.card.reps, 0);
      assert.ok(scheduled.next_due_at > Date.now() + 11 * 86_400_000);
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

