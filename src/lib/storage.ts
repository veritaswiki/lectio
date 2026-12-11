/**
 * Symbiote Single Source of Truth — Browser Storage Registry & Safe Helpers
 *
 * Centralizes every browser storage read/write/removal across `src/` so keys
 * never drift, SSR/restricted-storage environments never throw, and legacy
 * `symbiote:*` keys migrate transparently to canonical `symbiote.v2.*` keys.
 */

export const STORAGE_KEYS = {
  openDocs: 'symbiote.v2.openDocs',
  activeDocId: 'symbiote.v2.activeDocId',
  theme: 'symbiote.v2.theme',
  readFont: 'symbiote.v2.readFont',
  readFontCustom: 'symbiote.v2.readFontCustom',
  layout: 'symbiote.v2.layout.v1',
  legacyMarginOpen: 'symbiote.v2.marginOpen',
  legacyMarginW: 'symbiote.v2.marginW',
  readingPrefs: 'symbiote.v2.readingPrefs.v1',
  treeSort: 'symbiote.v2.treeSort',
  recentVisits: 'symbiote.v2.recentVisits',
  offlineReviewQueue: 'symbiote.v2.offlineReviewQueue',
  miniGradeMode: 'symbiote.v2.miniGradeMode',
  legacyMiniGradeMode: 'symbiote:mini-grade-mode',
  unifiedStreamMode: 'symbiote.v2.unifiedStreamMode',
  legacyUnifiedStreamMode: 'symbiote:unified-stream-mode',
  unifiedCardsPerTopic: 'symbiote.v2.unifiedCardsPerTopic',
  legacyUnifiedCardsPerTopic: 'symbiote:unified-cards-per-topic',
  dailyPlanPrefix: 'symbiote:sm18-plan:',
  pinboardState: 'symbiote.v2.pinboard.v1',
  ffPinboard: 'lectio:ff:pinboard',
  ffWhiteboard: 'lectio:ff:whiteboard',
  activeWhiteboardId: 'symbiote.v2.activeWhiteboardId',
  uiLocale: 'lectio.v1.locale',
  dailyReviewQuota: 'lectio.v1.dailyReviewQuota',
  todayFlowExtraDate: 'lectio.v1.todayFlowExtraDate',
  ffOutliner: 'lectio:ff:outliner',
  ffTagDb: 'lectio:ff:tagdb',
} as const;

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Safely read a string value from browser storage.
 * If `key` is absent and `legacyKey` is present, reads the legacy value and
 * mirrors it to `key` (transparent migration without losing existing prefs).
 */
export function readStorageString(key: string, legacyKey?: string): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const value = storage.getItem(key);
    if (value !== null) return value;
    if (legacyKey) {
      const legacyValue = storage.getItem(legacyKey);
      if (legacyValue !== null) {
        try {
          storage.setItem(key, legacyValue);
        } catch {
          /* ignore quota errors during migration */
        }
        return legacyValue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Safely write a string value to browser storage. */
export function writeStorageString(key: string, value: string): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Safely remove a key from browser storage. */
export function removeStorageKey(key: string): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Safely read and JSON-parse a value from browser storage with optional legacy fallback. */
export function readStorageJson<T>(key: string, legacyKey?: string): T | null {
  const raw = readStorageString(key, legacyKey);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Safely JSON-stringify and write a value to browser storage. */
export function writeStorageJson(key: string, value: unknown): boolean {
  try {
    return writeStorageString(key, JSON.stringify(value));
  } catch {
    return false;
  }
}

/** List all browser storage keys beginning with `prefix`. */
export function listStorageKeys(prefix: string): string[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const matched: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) {
        matched.push(key);
      }
    }
    return matched;
  } catch {
    return [];
  }
}

/**
 * Prune keys matching `prefix`:
 * - When passed a predicate `(key) => boolean`, keeps keys where the predicate returns `true` and removes the rest.
 * - When passed a number `keepCount`, sorts matching keys descending and removes everything past `keepCount`.
 * Returns the number of removed keys.
 */
export function prunePrefixedKeys(
  prefix: string,
  keepCountOrPredicate: number | ((key: string) => boolean),
): number {
  const keys = listStorageKeys(prefix);
  if (keys.length === 0) return 0;

  let toRemove: string[];
  if (typeof keepCountOrPredicate === 'function') {
    toRemove = keys.filter((key) => !keepCountOrPredicate(key));
  } else {
    const keepCount = Math.max(0, Math.floor(keepCountOrPredicate));
    const sorted = [...keys].sort((a, b) => b.localeCompare(a));
    toRemove = sorted.slice(keepCount);
  }

  let removed = 0;
  for (const key of toRemove) {
    if (removeStorageKey(key)) removed += 1;
  }
  return removed;
}
