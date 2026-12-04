/**
 * Symbiote Single Source of Truth — Domain Constants, Bounds & Enum Tuples
 *
 * Pure zero-dependency constants shared across `shared/`, `server/`, and `src/`.
 * TypeScript union types in `shared/types.ts` and runtime HTTP/DB validators both
 * derive from these `as const` tuples so definitions can never drift.
 */

export const DAY_MS = 86_400_000;

export const TARGET_RETENTION_MIN = 0.7;
export const TARGET_RETENTION_MAX = 0.99;
export const TARGET_RETENTION_DEFAULT = 0.9;

export const LEECH_LAPSE_THRESHOLD = 4;
export const MATURE_DAYS_THRESHOLD = 21;

export const PRIORITY_MIN = 0;
export const PRIORITY_MAX = 100;
export const PRIORITY_DEFAULT = 70;

export const READ_FONT_SIZE_MIN = 14;
export const READ_FONT_SIZE_MAX = 26;
export const READ_FONT_SIZE_DEFAULT = 18;
export const READ_LEADING_MIN = 1.4;
export const READ_LEADING_MAX = 2.2;
export const READ_LEADING_DEFAULT = 1.72;

export const SOURCE_KINDS = [
  'manual',
  'markdown',
  'folder',
  'starter',
  'web',
  'paste',
  'file',
  'vault',
] as const;

export const TOPIC_STATUSES = ['open', 'done', 'archived'] as const;
export const EXTRACT_STATUSES = ['active', 'promoted', 'dropped'] as const;
export const CARD_KINDS = ['cloze', 'qa', 'concept', 'vocab', 'occlusion'] as const;
export const SCHEDULER_MODES = ['rwkv-v1-5k', 'rwkv-v1-100', 'rwkv-v5o', 'fsrs-6'] as const;
export const THEME_MODES = ['auto', 'light', 'dark'] as const;
export const READ_FONT_FAMILIES = ['serif', 'sans', 'wenkai', 'system', 'custom'] as const;
export const VOCAB_STATUSES = ['new', 'learning', 'known', 'ignored'] as const;
export const BRANCH_ACTIONS = [
  'reprioritize',
  'postpone',
  'advance',
  'dismiss',
  'restore',
  'reset_cards',
] as const;
export const OCCLUSION_MODES = ['hide_one_guess_one', 'hide_all_guess_one'] as const;
export const MEDIA_KINDS = ['pdf', 'audio', 'video'] as const;
export const SUBSET_TARGETS = ['topics', 'cards'] as const;

export const USER_TIERS = ['free', 'pro', 'vip'] as const;
export const RWKV_POLICIES = ['disabled', 'owner-only', 'per-user', 'all'] as const;

export const USER_TIER_DEFAULTS = {
  free: {
    label: '标准版 Free',
    storage_quota_mb: 256,
    max_topics: 200 as number | null,
    max_cards: 2000 as number | null,
    default_rwkv: false,
  },
  pro: {
    label: '专业版 Pro',
    storage_quota_mb: 2048,
    max_topics: 2000 as number | null,
    max_cards: 20000 as number | null,
    default_rwkv: true,
  },
  vip: {
    label: '尊享版 VIP',
    storage_quota_mb: 10240,
    max_topics: null as number | null,
    max_cards: null as number | null,
    default_rwkv: true,
  },
} as const;

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampRetention(
  value: number,
  fallback = TARGET_RETENTION_DEFAULT,
  min = TARGET_RETENTION_MIN,
  max = TARGET_RETENTION_MAX,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function clampPriority(value: number, fallback = PRIORITY_DEFAULT): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(PRIORITY_MAX, Math.max(PRIORITY_MIN, value)));
}

/** Escape regex metacharacters in a literal string. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
