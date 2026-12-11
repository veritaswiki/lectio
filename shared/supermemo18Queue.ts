import { DAY_MS } from './constants.ts';
import type { Topic } from './types.ts';

export interface PriorityQueueRow {
  topic: Topic;
  rank: number;
  total: number;
  topPercent: number;
  isDue: boolean;
  tier: 'protected' | 'active' | 'buffer';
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

const clampInt = (v: number | undefined, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;

const safeMin = (v: number, min: number, fallback: number): number =>
  Number.isFinite(v) ? Math.max(min, Math.round(v)) : fallback;

const safeNow = (nowMs?: number): number =>
  typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();

const safeNum = (v: number): number => (Number.isFinite(v) ? v : 0);

export function priorityFromTopPercent(topPercent: number): number {
  const num = Number(topPercent);
  return Math.round(100 - (Number.isNaN(num) ? 0 : Math.max(0, Math.min(100, num))));
}

export function priorityFromRank(rank: number, total: number): number {
  if (!Number.isFinite(total) || total <= 1) return 100;
  const clampedRank = Number.isNaN(rank) ? 1 : Math.max(1, Math.min(total, Math.round(rank)));
  return priorityFromTopPercent(((clampedRank - 1) / (total - 1)) * 100);
}

export function rankPriorityQueue(
  topics: readonly Topic[],
  protectTopPercent = 30,
  nowMs = Date.now(),
): PriorityQueueRow[] {
  const openTopics = topics
    .filter((t) => !t.is_folder && t.status === 'open')
    .sort((a, b) =>
      safeNum(b.priority) - safeNum(a.priority) ||
      safeNum(a.due_at) - safeNum(b.due_at) ||
      safeNum(a.created_at) - safeNum(b.created_at),
    );
  const total = openTopics.length;
  const safeProtect = clampInt(protectTopPercent, 5, 95, 30);
  const now = safeNow(nowMs);

  return openTopics.map((topic, idx) => {
    const rank = idx + 1;
    const topPercent = total <= 1 ? 0 : Number((((rank - 1) / (total - 1)) * 100).toFixed(1));
    const tier: PriorityQueueRow['tier'] =
      topPercent <= safeProtect ? 'protected' : topPercent <= 70 ? 'active' : 'buffer';
    return { topic, rank, total, topPercent, isDue: topic.due_at <= now, tier };
  });
}

export function computeProtectedAutoPostpone(
  topics: readonly Topic[],
  opts: { protectTopPercent?: number; dailyBudget?: number; nowMs?: number } = {},
): ProtectedAutoPostponePlan {
  const protectTopPercent = clampInt(opts.protectTopPercent, 5, 95, 30);
  const dailyBudget =
    typeof opts.dailyBudget === 'number' && Number.isFinite(opts.dailyBudget)
      ? Math.max(1, Math.trunc(opts.dailyBudget))
      : 8;
  const nowMs = safeNow(opts.nowMs);
  const ranked = rankPriorityQueue(topics, protectTopPercent, nowMs);
  const dueRows = ranked.filter((row) => row.isDue);
  const overflow: PriorityQueueRow[] = [];
  let protectedCount = 0;

  for (let idx = 0; idx < dueRows.length; idx += 1) {
    const row = dueRows[idx]!;
    if (row.tier === 'protected' || idx < dailyBudget) protectedCount += 1;
    else overflow.push(row);
  }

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

  return { protectTopPercent, totalOpen: ranked.length, dueCount: dueRows.length, protectedCount, postponedItems };
}

export function rebalancePlanSlots(
  slots: readonly DailyPlanSlot[],
  totalBudgetMin: number,
): DailyPlanSlot[] {
  const safeBudget = safeMin(totalBudgetMin, 15, 15);
  const lockedMin = slots.reduce(
    (sum, s) => sum + (s.done ? safeMin(s.actualMin, 0, 0) : s.fixed ? safeMin(s.plannedMin, 5, 5) : 0),
    0,
  );
  const openFlex = slots.filter((s) => !s.done && !s.fixed);
  if (openFlex.length === 0) return slots.map((s) => ({ ...s }));

  const available = Math.max(openFlex.length * 5, safeBudget - lockedMin);
  const weightOf = (s: DailyPlanSlot): number => (Number.isFinite(s.plannedMin) ? Math.max(5, s.plannedMin) : 5);
  const weightSum = openFlex.reduce((sum, s) => sum + weightOf(s), 0);
  const allocations = new Map<string, number>();
  let assigned = 0;

  openFlex.forEach((slot, idx) => {
    const rem = openFlex.length - idx - 1;
    const share = Math.max(5, Math.round((weightOf(slot) / weightSum) * available));
    const finalMin = rem === 0
      ? Math.max(5, available - assigned)
      : Math.max(5, Math.min(share, available - assigned - rem * 5));
    allocations.set(slot.id, finalMin);
    assigned += finalMin;
  });

  return slots.map((s) =>
    s.done || s.fixed ? { ...s } : { ...s, plannedMin: allocations.get(s.id) ?? s.plannedMin },
  );
}
