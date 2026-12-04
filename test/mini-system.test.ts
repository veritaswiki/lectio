import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activeHistoryCard,
  buildUnifiedOutstandingQueue,
  canStepHistoryBack,
  canStepHistoryForward,
  computeDualTrackProgress,
  computeMercySpreadPlan,
  createReviewHistoryStack,
  extractCardSpeechText,
  formatCountdownSec,
  mapBinaryGradeToRating,
  orderReviewQueue,
  pushReviewHistory,
  stepReviewHistory,
} from '../shared/miniSystem.ts';
import { makeCard, makeTopic } from './helpers.ts';

describe('菜五 Mini 系统核心纯逻辑 (shared/miniSystem.ts)', () => {
  it('MN-2-4 / MN-3-9: 二档极简评分映射 Good->3, Bad->1', () => {
    assert.equal(mapBinaryGradeToRating('good'), 3);
    assert.equal(mapBinaryGradeToRating('bad'), 1);
  });

  it('MN-4-4: SM 后退 / SM 前进历史足迹栈往返无损', () => {
    const c1 = makeCard('c1', 't1', { front: '第一张' });
    const c2 = makeCard('c2', 't1', { front: '第二张' });
    const c3 = makeCard('c3', 't1', { front: '第三张' });

    let stack = createReviewHistoryStack();
    assert.equal(canStepHistoryBack(stack), false);
    assert.equal(canStepHistoryForward(stack), false);
    assert.equal(activeHistoryCard(stack), null);

    stack = pushReviewHistory(stack, c1);
    stack = pushReviewHistory(stack, c2);
    stack = pushReviewHistory(stack, c3);
    // Deduplicating consecutive push of c3
    stack = pushReviewHistory(stack, c3);
    assert.equal(stack.items.length, 3);
    assert.equal(stack.cursor, -1);
    assert.equal(canStepHistoryBack(stack), true);
    assert.equal(canStepHistoryForward(stack), false);

    // Step back once -> c3
    stack = stepReviewHistory(stack, -1);
    assert.equal(activeHistoryCard(stack)?.id, 'c3');
    assert.equal(canStepHistoryBack(stack), true);
    assert.equal(canStepHistoryForward(stack), true);

    // Step back twice -> c2 -> c1
    stack = stepReviewHistory(stack, -1);
    assert.equal(activeHistoryCard(stack)?.id, 'c2');
    stack = stepReviewHistory(stack, -1);
    assert.equal(activeHistoryCard(stack)?.id, 'c1');
    assert.equal(canStepHistoryBack(stack), false);

    // Step forward back to live queue (-1)
    stack = stepReviewHistory(stack, 1);
    assert.equal(activeHistoryCard(stack)?.id, 'c2');
    stack = stepReviewHistory(stack, 1);
    assert.equal(activeHistoryCard(stack)?.id, 'c3');
    stack = stepReviewHistory(stack, 1);
    assert.equal(stack.cursor, -1);
    assert.equal(activeHistoryCard(stack), null);
    assert.equal(canStepHistoryForward(stack), false);
  });

  it('MN-4-2: 浏览器列阵支持 5 种战场排序策略', () => {
    const newCard = makeCard('c-new', 't-b', { reps: 0, stability: null, due_at: 500, rwkv_recall: null });
    const shortCard = makeCard('c-short', 't-a', { reps: 3, stability: 1.5, due_at: 300, rwkv_recall: 0.72 });
    const overdueCard = makeCard('c-overdue', 't-a', { reps: 5, stability: 14, due_at: 100, rwkv_recall: 0.45 });
    const stableCard = makeCard('c-stable', 't-c', { reps: 8, stability: 45, due_at: 200, rwkv_recall: 0.88 });
    const cards = [stableCard, newCard, overdueCard, shortCard];
    const prios = new Map<string, number>([
      ['t-a', 20],
      ['t-b', 50],
      ['t-c', 10],
    ]);

    assert.deepEqual(
      orderReviewQueue(cards, 'default', prios).map((c) => c.id),
      ['c-stable', 'c-new', 'c-overdue', 'c-short'],
    );

    // short_interval: 新卡(0) -> short(1.5) -> overdue(14) -> stable(45)
    assert.deepEqual(
      orderReviewQueue(cards, 'short_interval', prios).map((c) => c.id),
      ['c-new', 'c-short', 'c-overdue', 'c-stable'],
    );

    // overdue_first: due_at ascending (100 -> 200 -> 300 -> 500)
    assert.deepEqual(
      orderReviewQueue(cards, 'overdue_first', prios).map((c) => c.id),
      ['c-overdue', 'c-stable', 'c-short', 'c-new'],
    );

    // new_first: reps === 0 first
    const byNew = orderReviewQueue(cards, 'new_first', prios);
    assert.equal(byNew[0]?.id, 'c-new');

    // topic_grouped: Symbiote priority 数值越高越优先 -> 50 (t-b) -> 20 (t-a, two cards grouped) -> 10 (t-c)
    assert.deepEqual(
      orderReviewQueue(cards, 'topic_grouped', prios).map((c) => c.id),
      ['c-new', 'c-overdue', 'c-short', 'c-stable'],
    );
  });

  it('MN-2-9: 前蓝后红双轨进度条与 (学习卡/主题/总复习) 读法', () => {
    const progress = computeDualTrackProgress({
      sessionReviewed: 6,
      itemRemaining: 4,
      topicRemaining: 3,
      drillRemaining: 2,
    });
    // totalRemaining = 4 + 3 + 2 = 9; totalWork = 6 + 4 + 2 = 12 -> blue 50%, red 17%
    assert.equal(progress.totalRemaining, 9);
    assert.equal(progress.itemRemaining, 4);
    assert.equal(progress.topicRemaining, 3);
    assert.equal(progress.drillRemaining, 2);
    assert.equal(progress.blueCompletedPct, 50);
    assert.equal(progress.redDrillPct, 17);

    const allClear = computeDualTrackProgress({
      sessionReviewed: 10,
      itemRemaining: 0,
      topicRemaining: 0,
      drillRemaining: 0,
    });
    assert.equal(allClear.totalRemaining, 0);
    assert.equal(allClear.blueCompletedPct, 100);
    assert.equal(allClear.redDrillPct, 0);
  });

  it('MN-2-8: 子集重订计划 Mercy（17 张卡摊平到 6 天 -> 每天约 3 张）', () => {
    const emptyPlan = computeMercySpreadPlan(0, 5);
    assert.equal(emptyPlan.dueCount, 0);
    assert.equal(emptyPlan.perDay, 0);
    assert.match(emptyPlan.summary, /没有需要摊平/);

    const plan = computeMercySpreadPlan(17, 6);
    assert.equal(plan.dueCount, 17);
    assert.equal(plan.days, 6);
    assert.equal(plan.perDay, 3);
    assert.match(plan.summary, /17 张/);
    assert.match(plan.summary, /6 天/);
    assert.match(plan.summary, /3 张/);
  });

  it('20260221 听觉日清 & MN-4-1 专注计时：朗读文本净化与倒计时格式化', () => {
    const clozeWithHint = makeCard('c-clz', 't1', {
      kind: 'cloze',
      front: 'SuperMemo 的核心是 {{c1::渐进阅读::方法名}} 与间隔重复。',
      back: '渐进阅读',
    });
    assert.equal(
      extractCardSpeechText(clozeWithHint, false),
      'SuperMemo 的核心是 ，提示 方法名， 与间隔重复。',
    );
    assert.equal(
      extractCardSpeechText(clozeWithHint, true),
      'SuperMemo 的核心是 渐进阅读 与间隔重复。',
    );

    const clozeNoHint = makeCard('c-clz2', 't1', {
      kind: 'cloze',
      front: '核心概念是 {{c1::最小信息原则}}。',
      back: '最小信息原则',
    });
    assert.equal(
      extractCardSpeechText(clozeNoHint, false),
      '核心概念是 ，空白，。',
    );

    const qaCard = makeCard('c-qa', 't1', {
      kind: 'qa',
      front: '什么是 **Mercy**？',
      back: '将积压卡片均匀摊平到未来几天。',
    });
    assert.equal(extractCardSpeechText(qaCard, false), '什么是 Mercy？');
    assert.equal(
      extractCardSpeechText(qaCard, true),
      '将积压卡片均匀摊平到未来几天。',
    );

    assert.equal(formatCountdownSec(300), '05:00');
    assert.equal(formatCountdownSec(65), '01:05');
    assert.equal(formatCountdownSec(0), '00:00');
  });

  it('SuperMemo Outstanding Queue (buildUnifiedOutstandingQueue): 混合流交织、纯阅读与过滤规则', () => {
    const now = 10_000;
    const cards = [
      makeCard('c1', 't1'),
      makeCard('c2', 't1'),
      makeCard('c3', 't2'),
      makeCard('c4', 't2'),
    ];
    const topics = [
      makeTopic('folder', '文件夹', { is_folder: 1, priority: 99, due_at: 100 }),
      makeTopic('done-doc', '已完成', { status: 'done', priority: 95, due_at: 100 }),
      makeTopic('future-doc', '未来到期', { priority: 90, due_at: now + 5_000 }),
      makeTopic('low-doc', '普通主题', { priority: 60, due_at: now - 200 }),
      makeTopic('high-doc', '高优主题', { priority: 85, due_at: now - 100 }),
      makeTopic('pinned-doc', '置顶主题', { pinned: 1, priority: 40, due_at: now - 50 }),
    ];

    const cardsOnly = buildUnifiedOutstandingQueue({ cards, topics, mode: 'cards', nowMs: now });
    assert.deepEqual(
      cardsOnly.map((x) => `${x.kind}:${x.id}`),
      ['card:c1', 'card:c2', 'card:c3', 'card:c4'],
    );

    const topicsOnly = buildUnifiedOutstandingQueue({ cards, topics, mode: 'topics', nowMs: now });
    assert.deepEqual(
      topicsOnly.map((x) => `${x.kind}:${x.id}`),
      ['topic:pinned-doc', 'topic:high-doc', 'topic:low-doc'],
    );

    const mixed = buildUnifiedOutstandingQueue({
      cards,
      topics,
      mode: 'mixed',
      cardsPerTopic: 2,
      nowMs: now,
    });
    assert.deepEqual(
      mixed.map((x) => `${x.kind}:${x.id}`),
      [
        'card:c1',
        'card:c2',
        'topic:pinned-doc',
        'card:c3',
        'card:c4',
        'topic:high-doc',
        'topic:low-doc',
      ],
    );
  });
});
