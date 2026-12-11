import type { Extract, Topic, WorkspaceSnapshot } from '../../shared/types.ts';
import { readStorageJson, writeStorageJson } from '../lib/storage.ts';
import { computeDueCardsCount } from './appRuntimeUtils.ts';

export const DEFAULT_SOFT_DAILY_QUOTA = 15;
export const MIN_SOFT_DAILY_QUOTA = 5;
export const MAX_SOFT_DAILY_QUOTA = 100;
export const SOFT_QUOTA_PRESETS = [10, 15, 25, 40] as const;
export const TODAY_FLOW_STORAGE_KEY = 'lectio.todayFlow.v1';

const DEFAULT_PANEL_EXPANDED = false;
const DEFAULT_MAX_READING_ITEMS = 4;
const DEFAULT_MAX_EXTRACTS = 6;
const CLOSED_TOPIC_STATUSES = new Set(['done', 'completed', 'archived', 'dismissed']);

export type TodayFlowPrefs = {
  softDailyQuota: number;
  panelExpanded: boolean;
};

export type TodayQuotaState = 'calm_empty' | 'in_progress' | 'quota_met' | 'overflow_gentle';

export type TodayQuotaSummary = {
  softQuota: number;
  reviewedToday: number;
  dueTotal: number;
  remainingSoft: number;
  overflowCount: number;
  progressRatio: number;
  state: TodayQuotaState;
};

export type TodayFlowSummary = {
  quota: TodayQuotaSummary;
  nextReading: Topic[];
  activeExtracts: Extract[];
  dueTopicsCount: number;
  todayExtractsCount: number;
  todayCardsCount: number;
};

function toNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }
  return 0;
}

function isReadableTopic(topic: Topic): boolean {
  return !topic.is_folder;
}

function isOpenTopic(topic: Topic): boolean {
  if (topic.is_folder) {
    return false;
  }
  const status = typeof topic.status === 'string' ? topic.status.trim().toLowerCase() : '';
  return !CLOSED_TOPIC_STATUSES.has(status);
}

function defaultTodayFlowPrefs(): TodayFlowPrefs {
  return {
    softDailyQuota: DEFAULT_SOFT_DAILY_QUOTA,
    panelExpanded: DEFAULT_PANEL_EXPANDED,
  };
}

function normalizeTodayFlowPrefs(raw: unknown): TodayFlowPrefs {
  if (!raw || typeof raw !== 'object') {
    return defaultTodayFlowPrefs();
  }
  const record = raw as Record<string, unknown>;
  return {
    softDailyQuota:
      typeof record.softDailyQuota === 'number'
        ? clampSoftDailyQuota(record.softDailyQuota)
        : DEFAULT_SOFT_DAILY_QUOTA,
    panelExpanded:
      typeof record.panelExpanded === 'boolean' ? record.panelExpanded : DEFAULT_PANEL_EXPANDED,
  };
}

export function clampSoftDailyQuota(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_SOFT_DAILY_QUOTA;
  }
  const rounded = Math.round(value);
  return Math.min(MAX_SOFT_DAILY_QUOTA, Math.max(MIN_SOFT_DAILY_QUOTA, rounded));
}

export function computeTodayQuotaSummary(opts: {
  dueTotal: number;
  reviewedToday: number;
  softQuota?: number;
}): TodayQuotaSummary {
  const softQuota = clampSoftDailyQuota(opts.softQuota ?? DEFAULT_SOFT_DAILY_QUOTA);
  const reviewedToday = toNonNegativeInt(opts.reviewedToday, 0);
  const dueTotal = toNonNegativeInt(opts.dueTotal, 0);
  const remainingBudget = Math.max(0, softQuota - reviewedToday);
  const remainingSoft = Math.min(dueTotal, remainingBudget);
  const overflowCount = Math.max(0, dueTotal - remainingSoft);
  const progressRatio =
    dueTotal === 0 && reviewedToday === 0 ? 1 : Math.min(1, reviewedToday / softQuota);

  let state: TodayQuotaState;
  if (dueTotal === 0 && reviewedToday === 0) {
    state = 'calm_empty';
  } else if (reviewedToday >= softQuota) {
    state = 'quota_met';
  } else if (overflowCount > 0) {
    state = 'overflow_gentle';
  } else {
    state = 'in_progress';
  }

  return {
    softQuota,
    reviewedToday,
    dueTotal,
    remainingSoft,
    overflowCount,
    progressRatio,
    state,
  };
}

export function computeSoftReviewBadgeCount(opts: {
  dueTotal: number;
  reviewedToday: number;
  softQuota?: number;
}): number {
  const summary = computeTodayQuotaSummary(opts);
  return summary.reviewedToday >= summary.softQuota ? 0 : summary.remainingSoft;
}

export function buildTodayFlowSummary(opts: {
  snapshot: WorkspaceSnapshot;
  activeTopicId: string | null;
  softQuota?: number;
  maxReadingItems?: number;
  maxExtracts?: number;
}): TodayFlowSummary {
  const { snapshot, activeTopicId } = opts;
  const maxReadingItems = toNonNegativeInt(opts.maxReadingItems, DEFAULT_MAX_READING_ITEMS);
  const maxExtracts = toNonNegativeInt(opts.maxExtracts, DEFAULT_MAX_EXTRACTS);
  const telemetry = snapshot.telemetry;

  const dueTotal = computeDueCardsCount(snapshot.stream);
  const reviewedToday = toNonNegativeInt(telemetry?.today_reviews_completed, 0);
  const quota = computeTodayQuotaSummary({
    dueTotal,
    reviewedToday,
    softQuota: opts.softQuota,
  });

  const queuedTopics = (snapshot.reading_queue ?? []).filter(isReadableTopic);
  const readingSource =
    queuedTopics.length > 0
      ? queuedTopics
      : [...(snapshot.topics ?? [])].filter(isOpenTopic).sort((a, b) => {
          const priorityDiff = Number(b.priority ?? 0) - Number(a.priority ?? 0);
          if (priorityDiff !== 0) {
            return priorityDiff;
          }
          return parseTimestampMs(b.updated_at) - parseTimestampMs(a.updated_at);
        });

  const nextReading: Topic[] = [];
  const seenTopicIds = new Set<string>();
  for (const topic of readingSource) {
    if (nextReading.length >= maxReadingItems) {
      break;
    }
    if (seenTopicIds.has(topic.id)) {
      continue;
    }
    seenTopicIds.add(topic.id);
    nextReading.push(topic);
  }

  const activeExtracts = [...(snapshot.extracts ?? [])]
    .sort((a, b) => {
      if (activeTopicId !== null) {
        const aMatches = a.topic_id === activeTopicId ? 1 : 0;
        const bMatches = b.topic_id === activeTopicId ? 1 : 0;
        if (aMatches !== bMatches) {
          return bMatches - aMatches;
        }
      }
      return parseTimestampMs(b.created_at) - parseTimestampMs(a.created_at);
    })
    .slice(0, maxExtracts);

  return {
    quota,
    nextReading,
    activeExtracts,
    dueTopicsCount: toNonNegativeInt(telemetry?.due_topics_count, 0),
    todayExtractsCount: toNonNegativeInt(telemetry?.today_extracts_created, 0),
    todayCardsCount: toNonNegativeInt(telemetry?.today_cards_created, 0),
  };
}

export function loadTodayFlowPrefs(
  storage?: Pick<Storage, 'getItem'> | null,
): TodayFlowPrefs {
  if (storage === null) {
    return defaultTodayFlowPrefs();
  }
  if (storage !== undefined) {
    try {
      const raw = storage.getItem(TODAY_FLOW_STORAGE_KEY);
      if (!raw) {
        return defaultTodayFlowPrefs();
      }
      return normalizeTodayFlowPrefs(JSON.parse(raw));
    } catch {
      return defaultTodayFlowPrefs();
    }
  }
  try {
    return normalizeTodayFlowPrefs(readStorageJson<unknown>(TODAY_FLOW_STORAGE_KEY));
  } catch {
    return defaultTodayFlowPrefs();
  }
}

export function saveTodayFlowPrefs(
  prefs: Partial<TodayFlowPrefs>,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const normalized = normalizeTodayFlowPrefs(prefs);
  if (storage === null) {
    return;
  }
  if (storage !== undefined) {
    try {
      storage.setItem(TODAY_FLOW_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      return;
    }
    return;
  }
  try {
    writeStorageJson(TODAY_FLOW_STORAGE_KEY, normalized);
  } catch {
    return;
  }
}
