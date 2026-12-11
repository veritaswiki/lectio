export const DAILY_QUOTA_PRESETS = [10, 15, 20, 30, 50] as const;

export type DailyQuotaOption = (typeof DAILY_QUOTA_PRESETS)[number];

export const DEFAULT_DAILY_QUOTA: DailyQuotaOption = 20;

export interface TodayFlowInput {
  todayCompleted: number;
  sessionReviewed: number;
  rawDueCount: number;
  dailyQuota: number;
  continueBeyondQuota: boolean;
  isCustomScope?: boolean;
  horizonSec?: number;
  drillMode?: string;
}

export interface TodayFlowState {
  effectiveTodayCompleted: number;
  dailyQuota: DailyQuotaOption;
  quotaRemaining: number;
  quotaMet: boolean;
  todayFlowActive: boolean;
  showCalmCompletion: boolean;
  continueBeyondQuota: boolean;
  calmBadgeCount: number;
  quotaMetBadge: boolean;
  backlogHiddenCount: number;
  quotaProgressPct: number;
}

function safeNonNeg(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function normalizeDailyQuota(raw: unknown): DailyQuotaOption {
  const numeric =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isFinite(numeric)) {
    return DEFAULT_DAILY_QUOTA;
  }
  for (const preset of DAILY_QUOTA_PRESETS) {
    if (preset === numeric) {
      return preset;
    }
  }
  return DEFAULT_DAILY_QUOTA;
}

export function getTodayDateKey(now: Date = new Date()): string {
  const date = Number.isNaN(now.getTime()) ? new Date() : now;
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isContinueBeyondQuotaActive(
  savedDate: string | null | undefined,
  now?: Date,
): boolean {
  if (typeof savedDate !== 'string') {
    return false;
  }
  return savedDate.trim() === getTodayDateKey(now);
}

export function computeTodayFlowState(input: TodayFlowInput): TodayFlowState {
  const dailyQuota = normalizeDailyQuota(input.dailyQuota);
  const rawDueCount = safeNonNeg(input.rawDueCount);
  const effectiveTodayCompleted = Math.max(
    safeNonNeg(input.todayCompleted),
    safeNonNeg(input.sessionReviewed),
  );
  const quotaRemaining = Math.max(0, dailyQuota - effectiveTodayCompleted);
  const quotaMet = effectiveTodayCompleted >= dailyQuota;
  const todayFlowActive =
    (input.drillMode ?? 'stream') === 'stream' &&
    !input.isCustomScope &&
    (input.horizonSec ?? 0) === 0;
  const continueBeyondQuota = Boolean(input.continueBeyondQuota);
  const showCalmCompletion =
    todayFlowActive && quotaMet && !continueBeyondQuota;

  const calmBadgeCount =
    rawDueCount <= 0
      ? 0
      : continueBeyondQuota
        ? rawDueCount
        : quotaMet
          ? 0
          : Math.min(rawDueCount, quotaRemaining);

  const quotaMetBadge = quotaMet && !continueBeyondQuota && rawDueCount > 0;
  const backlogHiddenCount = Math.max(0, rawDueCount - calmBadgeCount);
  const quotaProgressPct = Math.min(
    100,
    Math.round((effectiveTodayCompleted / dailyQuota) * 100),
  );

  return {
    effectiveTodayCompleted,
    dailyQuota,
    quotaRemaining,
    quotaMet,
    todayFlowActive,
    showCalmCompletion,
    continueBeyondQuota,
    calmBadgeCount,
    quotaMetBadge,
    backlogHiddenCount,
    quotaProgressPct,
  };
}
