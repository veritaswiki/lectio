import { DAY_MS } from './constants.ts';
import { clozeToPlain } from './parser.ts';
import type { Card, CardKind, ReviewRating, Topic } from './types.ts';

// ---------------------------------------------------------------------------
// 1. SuperMemo 18 Final Drill (巩固练习 / 最终演练)
// ---------------------------------------------------------------------------

export interface FinalDrillEntry {
  cardId: string;
  card: Card;
  attempts: number;
  addedAt: number;
}

export interface FinalDrillGradeResult {
  nextQueue: FinalDrillEntry[];
  graduated: boolean;
  attempts: number;
  shouldCheck20Rules: boolean;
}

/**
 * Per Yuque SuperMemo 18 `final_drill`:
 * Cards graded poorly during the main review session (1=Again, 2=Hard) are collected
 * into Final Drill so they can be drilled at session end until actively recalled (rating >= 3),
 * without distorting long-term spacing intervals.
 */
export function recordSessionReviewForFinalDrill(
  queue: readonly FinalDrillEntry[],
  card: Card,
  rating: ReviewRating,
  nowMs = Date.now(),
): FinalDrillEntry[] {
  if (rating >= 3) {
    return queue.filter((entry) => entry.cardId !== card.id);
  }
  const existingIdx = queue.findIndex((entry) => entry.cardId === card.id);
  if (existingIdx >= 0) {
    const prev = queue[existingIdx]!;
    const updated: FinalDrillEntry = {
      ...prev,
      card,
      attempts: prev.attempts + 1,
    };
    const next = [...queue];
    next[existingIdx] = updated;
    return next;
  }
  return [
    ...queue,
    {
      cardId: card.id,
      card,
      attempts: 1,
      addedAt: nowMs,
    },
  ];
}

/**
 * Grade a card inside Final Drill mode:
 * - rating >= 3 (Good / Easy): graduates out of Final Drill.
 * - rating <= 2 (Again / Hard): rotates to tail of queue and increments attempts.
 *   When attempts >= 2, flags `shouldCheck20Rules` per Yuque `final_drill` guidance.
 */
export function gradeFinalDrillCard(
  queue: readonly FinalDrillEntry[],
  cardId: string,
  rating: ReviewRating,
): FinalDrillGradeResult {
  const idx = queue.findIndex((e) => e.cardId === cardId);
  if (idx < 0) {
    return { nextQueue: [...queue], graduated: rating >= 3, attempts: 0, shouldCheck20Rules: false };
  }
  const current = queue[idx]!;
  const rest = [...queue.slice(0, idx), ...queue.slice(idx + 1)];
  if (rating >= 3) {
    return {
      nextQueue: rest,
      graduated: true,
      attempts: current.attempts,
      shouldCheck20Rules: false,
    };
  }
  const nextAttempts = current.attempts + 1;
  return {
    nextQueue: [...rest, { ...current, attempts: nextAttempts }],
    graduated: false,
    attempts: nextAttempts,
    shouldCheck20Rules: nextAttempts >= 2,
  };
}

/** SuperMemo `Learn >> Cut drills` */
export function cutFinalDrill(): FinalDrillEntry[] {
  return [];
}

// ---------------------------------------------------------------------------
// 2. SuperMemo 17/18 Interval Choice (`您想选哪个复习间隔？` / Ctrl+J Schedule)
// ---------------------------------------------------------------------------

export interface Sm18IntervalChoice {
  id: 'rwkv' | 'fsrs' | 'min_non_regressive' | 'min_interval';
  label: string;
  subtitle: string;
  days: number;
  recommended?: boolean;
}

export function clampScheduleDays(days: number): number {
  if (!Number.isFinite(days)) return 1;
  return Math.max(1, Math.min(3650, Math.round(days)));
}

/**
 * Computes the non-destructive SuperMemo 17/18 interval options shown when manually
 * choosing a card's next interval (`which_interval_do_you_want_to_use` / Ctrl+J):
 * 1) RWKV-7 neural optimal interval (if available)
 * 2) FSRS-6 DSR optimal interval
 * 3) Minimum Non-Regressive Interval (`elapsedDays + 1`) — never regresses behind real elapsed survival
 * 4) Minimum Incremental Interval (`prevIntervalDays + 1`)
 */
export function computeSm18IntervalChoices(input: {
  rwkvIntervalDays?: number | null;
  fsrsIntervalDays?: number | null;
  prevIntervalDays?: number | null;
  elapsedDays?: number | null;
  targetRetention?: number;
}): Sm18IntervalChoice[] {
  const choices: Sm18IntervalChoice[] = [];
  const retPct = Math.round((input.targetRetention ?? 0.9) * 100);

  if (
    typeof input.rwkvIntervalDays === 'number' &&
    Number.isFinite(input.rwkvIntervalDays) &&
    input.rwkvIntervalDays > 0
  ) {
    choices.push({
      id: 'rwkv',
      label: 'RWKV-7 神经最优',
      subtitle: `连续时间记忆流 R*=${retPct}%`,
      days: clampScheduleDays(input.rwkvIntervalDays),
      recommended: true,
    });
  }

  const fsrsDays =
    typeof input.fsrsIntervalDays === 'number' &&
    Number.isFinite(input.fsrsIntervalDays) &&
    input.fsrsIntervalDays > 0
      ? clampScheduleDays(input.fsrsIntervalDays)
      : 3;

  choices.push({
    id: 'fsrs',
    label: 'FSRS-6 DSR 间隔',
    subtitle: `三因素模型 R*=${retPct}%`,
    days: fsrsDays,
    recommended: choices.length === 0,
  });

  const elapsed =
    typeof input.elapsedDays === 'number' && Number.isFinite(input.elapsedDays) && input.elapsedDays > 0
      ? input.elapsedDays
      : 0;
  const nonRegressiveDays = clampScheduleDays(Math.floor(elapsed) + 1);
  choices.push({
    id: 'min_non_regressive',
    label: '最小非回归间隔',
    subtitle: `已隔 ${Math.floor(elapsed)} 天 + 1 天，避免拉回短周期`,
    days: nonRegressiveDays,
  });

  const prevDays =
    typeof input.prevIntervalDays === 'number' &&
    Number.isFinite(input.prevIntervalDays) &&
    input.prevIntervalDays > 0
      ? input.prevIntervalDays
      : 0;
  const minIncDays = clampScheduleDays(Math.floor(prevDays) + 1);
  choices.push({
    id: 'min_interval',
    label: '最小递增间隔',
    subtitle: `上次间隔 ${Math.floor(prevDays)} 天 + 1 天`,
    days: minIncDays,
  });

  return choices;
}

// ---------------------------------------------------------------------------
// 3. SuperMemo 18 Priority Queue (Rank / Top X%) & Protected Auto-Postpone
// ---------------------------------------------------------------------------

export interface PriorityQueueRow {
  topic: Topic;
  rank: number; // 1-based (#1 = highest priority)
  total: number;
  topPercent: number; // 0..100 (SuperMemo convention: 0% = top priority)
  isDue: boolean;
  tier: 'protected' | 'active' | 'buffer';
}

export function priorityFromTopPercent(topPercent: number): number {
  const clamped = Math.max(0, Math.min(100, Number(topPercent) || 0));
  return Math.round(100 - clamped);
}

export function priorityFromRank(rank: number, total: number): number {
  if (total <= 1) return 100;
  const clampedRank = Math.max(1, Math.min(total, Math.round(rank)));
  const topPercent = ((clampedRank - 1) / (total - 1)) * 100;
  return priorityFromTopPercent(topPercent);
}

export function rankPriorityQueue(
  topics: readonly Topic[],
  protectTopPercent = 30,
  nowMs = Date.now(),
): PriorityQueueRow[] {
  const openTopics = topics
    .filter((t) => !t.is_folder && t.status === 'open')
    .sort((a, b) => b.priority - a.priority || a.due_at - b.due_at || a.created_at - b.created_at);

  const total = openTopics.length;
  const safeProtect = Math.max(5, Math.min(95, Math.round(protectTopPercent)));

  return openTopics.map((topic, idx) => {
    const rank = idx + 1;
    const topPercent = total <= 1 ? 0 : Number((((rank - 1) / (total - 1)) * 100).toFixed(1));
    const tier: PriorityQueueRow['tier'] =
      topPercent <= safeProtect ? 'protected' : topPercent <= 70 ? 'active' : 'buffer';
    return {
      topic,
      rank,
      total,
      topPercent,
      isDue: topic.due_at <= nowMs,
      tier,
    };
  });
}

export interface ProtectedAutoPostponeItem {
  topicId: string;
  title: string;
  priority: number;
  topPercent: number;
  postponeDays: number;
  newDueAt: number;
}

export interface ProtectedAutoPostponePlan {
  protectTopPercent: number;
  totalOpen: number;
  dueCount: number;
  protectedCount: number;
  postponedItems: ProtectedAutoPostponeItem[];
}

/**
 * SuperMemo 18 Auto-Postpone (`auto_postpone`):
 * Strictly protects all topics within the Top `protectTopPercent`% of the Priority Queue
 * AND keeps at least `dailyBudget` highest-priority due topics today;
 * spreads remaining lower-priority due overflow across future days proportionally to their queue percentile.
 */
export function computeProtectedAutoPostpone(
  topics: readonly Topic[],
  opts: { protectTopPercent?: number; dailyBudget?: number; nowMs?: number } = {},
): ProtectedAutoPostponePlan {
  const protectTopPercent = Math.max(5, Math.min(95, Math.round(opts.protectTopPercent ?? 30)));
  const dailyBudget = Math.max(1, Math.trunc(opts.dailyBudget ?? 8));
  const nowMs = opts.nowMs ?? Date.now();

  const ranked = rankPriorityQueue(topics, protectTopPercent, nowMs);
  const dueRows = ranked.filter((row) => row.isDue);

  let protectedCount = 0;
  const overflow: PriorityQueueRow[] = [];

  dueRows.forEach((row, idx) => {
    if (row.tier === 'protected' || idx < dailyBudget) {
      protectedCount += 1;
    } else {
      overflow.push(row);
    }
  });

  const postponedItems: ProtectedAutoPostponeItem[] = overflow.map((row, idx) => {
    const pctWeight = row.topPercent >= 75 ? 4 : row.topPercent >= 50 ? 2 : 1;
    const postponeDays = Math.min(45, pctWeight + Math.floor(idx / dailyBudget) * 2 + 1);
    return {
      topicId: row.topic.id,
      title: row.topic.title,
      priority: row.topic.priority,
      topPercent: row.topPercent,
      postponeDays,
      newDueAt: nowMs + postponeDays * DAY_MS,
    };
  });

  return {
    protectTopPercent,
    totalOpen: ranked.length,
    dueCount: dueRows.length,
    protectedCount,
    postponedItems,
  };
}

// ---------------------------------------------------------------------------
// 4. SuperMemo 20 Rules of Formulating Knowledge Linter (`20rules`)
// ---------------------------------------------------------------------------

export interface Rule20Issue {
  ruleNumber: number;
  ruleTitle: string;
  severity: 'warn' | 'info';
  message: string;
  suggestion: string;
}

export interface Rule20LintReport {
  score: number; // 0..100
  grade: '优秀' | '可精简' | '建议拆分';
  issues: Rule20Issue[];
}

function stripClozeMarkup(text: string): string {
  return clozeToPlain(text).trim();
}

export function lintCardAgainst20Rules(input: {
  front: string;
  back: string;
  kind?: CardKind;
  lapses?: number;
  contextBreadcrumb?: string | null;
}): Rule20LintReport {
  const front = (input.front ?? '').trim();
  const back = (input.back ?? '').trim();
  const kind = input.kind ?? 'qa';
  const lapses = Number(input.lapses ?? 0);
  const issues: Rule20Issue[] = [];
  let penalty = 0;

  if (kind === 'occlusion') {
    return { score: 100, grade: '优秀', issues: [] };
  }

  const plainFront = stripClozeMarkup(front);
  const plainBack = stripClozeMarkup(back);

  // Rule 4: Minimum Information Principle — Answer length & clause density
  const backWords = plainBack.split(/\s+/).filter(Boolean).length;
  const backSentences = plainBack.split(/[。！？.!?\n;；]+/).filter((s) => s.trim().length > 2).length;
  if (plainBack.length > 90 || backWords > 24 || backSentences >= 3) {
    penalty += 30;
    issues.push({
      ruleNumber: 4,
      ruleTitle: '最小信息原则',
      severity: 'warn',
      message: `答案包含 ${plainBack.length} 字符（${backSentences} 个子句），单次回忆负荷过重。`,
      suggestion: '将答案拆分为 2–3 张单点问答或独立填空卡，每次只提取一个原子事实。',
    });
  } else if (plainBack.length > 55) {
    penalty += 12;
    issues.push({
      ruleNumber: 4,
      ruleTitle: '最小信息原则',
      severity: 'info',
      message: `答案略长（${plainBack.length} 字符），可能拖慢提取速度。`,
      suggestion: '尝试提炼为一个核心术语、因果结论或简短词组。',
    });
  }

  // Rule 5: Cloze deletion granularity
  if (kind === 'cloze') {
    const clozeMatches = Array.from(front.matchAll(/\{\{c(\d+)::([^}:]+)(?:::[^}]+)?\}\}/g));
    const distinctIds = new Set(clozeMatches.map((m) => m[1]));
    const longBlank = clozeMatches.find((m) => (m[2] ?? '').trim().length > 36);
    if (distinctIds.size >= 4) {
      penalty += 18;
      issues.push({
        ruleNumber: 5,
        ruleTitle: '填空题粒度控制',
        severity: 'warn',
        message: `单段文本包含 ${distinctIds.size} 组挖空，容易导致上下文支离破碎。`,
        suggestion: '保持每句 1–2 个高价值核心空位，长句先拆分为独立摘录再制卡。',
      });
    }
    if (longBlank) {
      penalty += 15;
      issues.push({
        ruleNumber: 5,
        ruleTitle: '填空题简单有效',
        severity: 'warn',
        message: `挖空目标「${(longBlank[2] ?? '').slice(0, 18)}…」过长，难以稳定复现。`,
        suggestion: '只挖去最关键的动词、专有名词或核心参数，保留周围语义线索。',
      });
    }
  }

  // Rule 9 & 10: Avoid sets & enumerations
  const numberedItems = (plainBack.match(/(?:^|\n|\s)[1-9][.、)）]\s*/g) ?? []).length;
  const listSeparators = (plainBack.match(/[、，,]/g) ?? []).length;
  if (numberedItems >= 3 || listSeparators >= 4) {
    penalty += 25;
    issues.push({
      ruleNumber: 10,
      ruleTitle: '避免集合与枚举陷阱',
      severity: 'warn',
      message: '检测到多点列举/集合式答案，大脑难以稳定按序提取整组列表。',
      suggestion: '改用“重叠填空（Overlapping Cloze）”或将每个要点独立成问。',
    });
  }

  // Rule 16: Context & Disambiguation
  const vaguePronoun = /^(它|这个|那个|上述|该|this|that|it)\b/i.test(plainFront);
  if (plainFront.length > 0 && plainFront.length < 10 && !input.contextBreadcrumb) {
    penalty += 16;
    issues.push({
      ruleNumber: 16,
      ruleTitle: '提供上下文线索',
      severity: 'info',
      message: '题面过短且缺少所属主题前缀，脱离原文后容易产生歧义。',
      suggestion: '在题首补充简短领域前缀（如「分析哲学：…」或「FSRS：…」）。',
    });
  } else if (vaguePronoun) {
    penalty += 15;
    issues.push({
      ruleNumber: 16,
      ruleTitle: '消除指代歧义',
      severity: 'warn',
      message: '题面以模糊代词开头，在跨主题混排复习时会丢失主语上下文。',
      suggestion: '将代词替换为明确的概念或人物名称，使卡片可独立理解。',
    });
  }

  // Rule 17 & 19: Interference & Mnemonics for repeated lapses
  if (lapses >= 2) {
    penalty += 15;
    issues.push({
      ruleNumber: 19,
      ruleTitle: '对抗记忆干扰（顽固卡预警）',
      severity: 'warn',
      message: `此卡已遗忘 ${lapses} 次，单纯重复可能正在消耗高昂的时间成本。`,
      suggestion: '使用「顽固卡诊疗」拆分概念、加入反例对比，或在挖空中补充 ::提示。',
    });
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade: Rule20LintReport['grade'] =
    score >= 82 ? '优秀' : score >= 58 ? '可精简' : '建议拆分';

  return { score, grade, issues };
}

// ---------------------------------------------------------------------------
// 5. SuperMemo `Plan` Proportional Time-Block Redistributor
// ---------------------------------------------------------------------------

export type PlanSlotFocus = 'memory' | 'reading' | 'language' | 'synthesis';

export interface DailyPlanSlot {
  id: string;
  label: string;
  focus: PlanSlotFocus;
  fixed: boolean;
  plannedMin: number;
  actualMin: number;
  done: boolean;
}

/**
 * SuperMemo 18 `Plan` proportional time-block optimizer:
 * - Completed slots stay at their `actualMin`.
 * - Fixed open slots stay rigid at their `plannedMin`.
 * - Remaining open flexible slots proportionally rebalance to fit `totalBudgetMin`
 *   (never dropping below 5 minutes each), conserving exact integer total when feasible.
 */
export function rebalancePlanSlots(
  slots: readonly DailyPlanSlot[],
  totalBudgetMin: number,
): DailyPlanSlot[] {
  const safeBudget = Math.max(15, Math.round(totalBudgetMin));
  const lockedMin = slots.reduce((sum, s) => {
    if (s.done) return sum + Math.max(0, Math.round(s.actualMin));
    if (s.fixed) return sum + Math.max(5, Math.round(s.plannedMin));
    return sum;
  }, 0);

  const openFlex = slots.filter((s) => !s.done && !s.fixed);
  if (openFlex.length === 0) {
    return slots.map((s) => ({ ...s }));
  }

  const minFloor = openFlex.length * 5;
  const available = Math.max(minFloor, safeBudget - lockedMin);
  const weightSum = openFlex.reduce((sum, s) => sum + Math.max(5, s.plannedMin), 0);

  const allocations = new Map<string, number>();
  let assigned = 0;

  openFlex.forEach((slot, idx) => {
    if (idx === openFlex.length - 1) {
      allocations.set(slot.id, Math.max(5, available - assigned));
    } else {
      const share = Math.max(5, Math.round((Math.max(5, slot.plannedMin) / weightSum) * available));
      const remainingSlots = openFlex.length - idx - 1;
      const capped = Math.min(share, available - assigned - remainingSlots * 5);
      const finalMin = Math.max(5, capped);
      allocations.set(slot.id, finalMin);
      assigned += finalMin;
    }
  });

  return slots.map((s) => {
    if (s.done || s.fixed) return { ...s };
    return {
      ...s,
      plannedMin: allocations.get(s.id) ?? s.plannedMin,
    };
  });
}
