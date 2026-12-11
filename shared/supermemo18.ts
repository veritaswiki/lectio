import type { Card, ReviewRating } from './types.ts';

export {
  computeProtectedAutoPostpone,
  priorityFromRank,
  priorityFromTopPercent,
  rankPriorityQueue,
  rebalancePlanSlots,
} from './supermemo18Queue.ts';
export type {
  DailyPlanSlot,
  PlanSlotFocus,
  PriorityQueueRow,
  ProtectedAutoPostponeItem,
  ProtectedAutoPostponePlan,
} from './supermemo18Queue.ts';
export { lintCardAgainst20Rules } from './supermemo18Rules.ts';
export type { Rule20Issue, Rule20LintReport } from './supermemo18Rules.ts';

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

export interface Sm18IntervalChoice {
  id: 'rwkv' | 'fsrs' | 'min_non_regressive' | 'min_interval';
  label: string;
  subtitle: string;
  days: number;
  recommended?: boolean;
}

const posFinite = (value?: number | null): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

export function recordSessionReviewForFinalDrill(
  queue: readonly FinalDrillEntry[],
  card: Card,
  rating: ReviewRating,
  nowMs = Date.now(),
): FinalDrillEntry[] {
  if (rating >= 3) return queue.filter((entry) => entry.cardId !== card.id);
  const existingIdx = queue.findIndex((entry) => entry.cardId === card.id);
  if (existingIdx >= 0) {
    const prev = queue[existingIdx]!;
    const next = [...queue];
    next[existingIdx] = { ...prev, card, attempts: prev.attempts + 1 };
    return next;
  }
  return [...queue, { cardId: card.id, card, attempts: 1, addedAt: nowMs }];
}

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
    return { nextQueue: rest, graduated: true, attempts: current.attempts, shouldCheck20Rules: false };
  }
  const nextAttempts = current.attempts + 1;
  return {
    nextQueue: [...rest, { ...current, attempts: nextAttempts }],
    graduated: false,
    attempts: nextAttempts,
    shouldCheck20Rules: nextAttempts >= 2,
  };
}

export function cutFinalDrill(): FinalDrillEntry[] {
  return [];
}

export function clampScheduleDays(days: number): number {
  if (!Number.isFinite(days)) return 1;
  return Math.max(1, Math.min(3650, Math.round(days)));
}

export function computeSm18IntervalChoices(input: {
  rwkvIntervalDays?: number | null;
  fsrsIntervalDays?: number | null;
  prevIntervalDays?: number | null;
  elapsedDays?: number | null;
  targetRetention?: number;
}): Sm18IntervalChoice[] {
  const choices: Sm18IntervalChoice[] = [];
  const rawRet = input.targetRetention;
  const retPct = Math.round((typeof rawRet === 'number' && Number.isFinite(rawRet) ? rawRet : 0.9) * 100);
  const rwkv = posFinite(input.rwkvIntervalDays);

  if (rwkv !== null) {
    choices.push({
      id: 'rwkv',
      label: 'RWKV-7 神经最优',
      subtitle: `连续时间记忆流 R*=${retPct}%`,
      days: clampScheduleDays(rwkv),
      recommended: true,
    });
  }

  const fsrs = posFinite(input.fsrsIntervalDays);
  choices.push({
    id: 'fsrs',
    label: 'FSRS-6 DSR 间隔',
    subtitle: `三因素模型 R*=${retPct}%`,
    days: fsrs !== null ? clampScheduleDays(fsrs) : 3,
    recommended: choices.length === 0,
  });

  const elapsed = posFinite(input.elapsedDays) ?? 0;
  choices.push({
    id: 'min_non_regressive',
    label: '最小非回归间隔',
    subtitle: `已隔 ${Math.floor(elapsed)} 天 + 1 天，避免拉回短周期`,
    days: clampScheduleDays(Math.floor(elapsed) + 1),
  });

  const prevDays = posFinite(input.prevIntervalDays) ?? 0;
  choices.push({
    id: 'min_interval',
    label: '最小递增间隔',
    subtitle: `上次间隔 ${Math.floor(prevDays)} 天 + 1 天`,
    days: clampScheduleDays(Math.floor(prevDays) + 1),
  });

  return choices;
}
