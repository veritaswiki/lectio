import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { FSRS } from 'ts-fsrs';
import {
  SCHEDULER_MODES,
  TARGET_RETENTION_DEFAULT,
} from '../../shared/constants.ts';
import type {
  ReadFontFamily,
  SchedulerMode,
  VocabPayload,
  WorkspaceSettings,
} from '../../shared/types.ts';
import { getDefaultDataDir, getPredictionCacheTtlMs } from '../config.ts';
import { logWarn } from '../logger.ts';
import type { MirrorFileState } from '../mirror.ts';
import { EngineManager } from '../scheduler/engineManager.ts';
import type { RwkvSidecarAdapter } from '../scheduler/rwkvAdapter.ts';
import {
  clampDailyReadingBudget,
  clampReadFontSize,
  clampReadLeading,
  clampTargetRetention,
  clampUiFontScale,
  normalizeReadFontFamily,
  writeFileAtomic,
  type AnalyticsCacheEntry,
  type CompactCardMeta,
  type CompactCardsCacheEntry,
  type ExtractsListCacheEntry,
  type HttpResponseCacheEntry,
  type JoinedCardsCacheEntry,
  type PredictionCache,
  type SnapshotCacheEntry,
  type SqlParam,
  type StaticListsCache,
  type TelemetryCacheEntry,
  type TopicPriorityCacheEntry,
  type TopicsListCacheEntry,
  type VocabGlobalCacheEntry,
  type VocabTopicCacheEntry,
} from './contextHelpers.ts';
import { runMigrations } from './migrations.ts';
import {
  type CountRow,
  type DataRevisionRow,
  type SeqRow,
  type SettingRow,
} from './rows.ts';

export {
  clampDailyReadingBudget,
  clampReadFontSize,
  clampReadLeading,
  clampTargetRetention,
  clampUiFontScale,
  normalizeReadFontFamily,
  writeFileAtomic,
  type AnalyticsCacheEntry,
  type CompactCardMeta,
  type CompactCardsCacheEntry,
  type ExtractsListCacheEntry,
  type HttpResponseCacheEntry,
  type JoinedCardsCacheEntry,
  type PredictionCache,
  type SnapshotCacheEntry,
  type SqlParam,
  type StaticListsCache,
  type TelemetryCacheEntry,
  type TopicPriorityCacheEntry,
  type TopicsListCacheEntry,
  type VocabGlobalCacheEntry,
  type VocabTopicCacheEntry,
};

export const STATIC_CACHE_TTL_MS = 2000;
export const PREDICTION_CACHE_TTL_MS = getPredictionCacheTtlMs();
export const VAULT_SYNC_DEBOUNCE_MS = 450;

export const STMT_CACHE_MAX = 256;
const HTTP_RESPONSE_CACHE_MAX = 16;
const VOCAB_TOPIC_CACHE_MAX = 16;
const VALID_SCHEDULER_MODES = new Set<string>(SCHEDULER_MODES);
const contextByDb = new WeakMap<DatabaseSync, StoreContext>();
const fallbackStmtCache = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

interface ExtendedDataRevisionRow extends DataRevisionRow {
  topic_count: number;
  extract_count: number;
  note_count: number;
}

function lruTouch<K, V>(map: Map<K, V>, key: K): V | undefined {
  const hit = map.get(key);
  if (hit === undefined) return undefined;
  map.delete(key);
  map.set(key, hit);
  return hit;
}

function lruPut<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (maxSize <= 0) return;
  if (map.has(key)) {
    map.delete(key);
  } else {
    while (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

export function getFallbackStmtCacheSize(db: DatabaseSync): number {
  const ctx = contextByDb.get(db);
  if (ctx) return ctx.stmtCacheSize;
  return fallbackStmtCache.get(db)?.size ?? 0;
}

export function getCachedStatement(
  target: StoreContext | DatabaseSync,
  sql: string,
): StatementSync {
  if (target instanceof StoreContext) return target.stmt(sql);
  const ctx = contextByDb.get(target);
  if (ctx) return ctx.stmt(sql);
  let map = fallbackStmtCache.get(target);
  if (!map) {
    map = new Map<string, StatementSync>();
    fallbackStmtCache.set(target, map);
  }
  const cached = lruTouch(map, sql);
  if (cached) return cached;
  const prepared = target.prepare(sql);
  lruPut(map, sql, prepared, STMT_CACHE_MAX);
  return prepared;
}

export class StoreContext {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly mirrorDir: string;
  readonly vaultDir: string;
  readonly assetsDir: string;
  readonly checkpointDir: string;
  readonly fontsDir: string;
  readonly db: DatabaseSync;
  readonly engine: EngineManager;

  mirrorFileCount = 0;
  staticCache: StaticListsCache | null = null;
  summaryStaticCache: StaticListsCache | null = null;
  topicsCache: TopicsListCacheEntry | null = null;
  summaryTopicsCache: TopicsListCacheEntry | null = null;
  extractsCache: ExtractsListCacheEntry | null = null;
  snapshotCache: SnapshotCacheEntry | null = null;
  joinedCardsCache: JoinedCardsCacheEntry | null = null;
  compactCardsCache: CompactCardsCacheEntry | null = null;
  topicPriorityCache: TopicPriorityCacheEntry | null = null;
  telemetryCache: TelemetryCacheEntry | null = null;
  vocabGlobalCache: VocabGlobalCacheEntry | null = null;
  readonly vocabTopicCache = new Map<string, VocabTopicCacheEntry>();
  readonly httpResponseCache = new Map<string, HttpResponseCacheEntry>();
  mutationVersion = 0;
  predictionEpoch = 0;
  dictCacheEpoch = 0;
  predictionCache: PredictionCache | null = null;
  analyticsCache: AnalyticsCacheEntry | null = null;
  ftsReady: boolean | null = null;
  ftsExternalContent: boolean | null = null;
  readonly vaultCache = new Map<string, MirrorFileState>();
  lastVaultSyncedAt: number | null = null;
  isPullingVault = false;
  onMirrorRefresh: (() => void) | null = null;
  onVaultSync: (() => void) | null = null;

  private readonly stmtCache = new Map<string, StatementSync>();
  private readonly settingsCache = new Map<string, string>();
  private readonly inflightRequests = new Map<string, Promise<unknown>>();
  private txDepth = 0;
  private savepointSeq = 0;
  private vaultSyncTimer: NodeJS.Timeout | null = null;
  private vaultSyncDirty = false;
  private closed = false;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(dataDir || getDefaultDataDir());
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.dbPath = path.join(this.dataDir, 'symbiote.db');
    this.vaultDir = path.join(this.dataDir, 'vault');
    this.mirrorDir = this.vaultDir;
    this.assetsDir = path.join(this.dataDir, 'assets');
    this.checkpointDir = path.join(this.dataDir, 'checkpoints');
    this.fontsDir = path.join(this.dataDir, 'fonts');
    fs.mkdirSync(this.vaultDir, { recursive: true });
    fs.mkdirSync(this.assetsDir, { recursive: true });
    fs.mkdirSync(this.checkpointDir, { recursive: true });
    fs.mkdirSync(this.fontsDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    contextByDb.set(this.db, this);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA cache_size = -64000;');
    try {
      this.db.exec('PRAGMA mmap_size = 268435456;');
    } catch (err) {
      logWarn('db', 'SQLite mmap_size 启用失败，回退默认 I/O 模式', {
        dbPath: this.dbPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.db.exec('PRAGMA journal_size_limit = 67108864;');
    try {
      const check = this.db.prepare('PRAGMA quick_check(1)').get() as
        | { quick_check?: unknown }
        | undefined;
      const result = String(check?.quick_check ?? 'ok');
      if (result.toLowerCase() !== 'ok') {
        logWarn('db', 'SQLite 启动完整性自检发现异常', {
          dbPath: this.dbPath,
          result,
        });
      }
    } catch (err) {
      logWarn('db', 'SQLite 启动完整性自检执行失败', {
        dbPath: this.dbPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    runMigrations(this.db);

    this.ensureSetting('scheduler_mode', 'rwkv-v1-5k');
    this.ensureSetting('target_retention', TARGET_RETENTION_DEFAULT.toFixed(2));
    this.ensureSetting('daily_reading_budget', '8');
    this.ensureSetting('read_font_size', '18');
    this.ensureSetting('read_leading', '1.72');
    this.ensureSetting('ui_font_scale', '1.00');
    this.ensureSetting('read_font_family', 'serif');
    this.ensureSetting('read_font_custom_family', '');
    this.hydrateSettingsCache();

    this.engine = new EngineManager({
      checkpointDir: this.checkpointDir,
      targetRetention: this.targetRetention,
    });
  }

  private hydrateSettingsCache(): void {
    this.settingsCache.clear();
    const rows = this.queryAll<{ key: string; value: string }>('SELECT key, value FROM settings');
    for (const row of rows) {
      this.settingsCache.set(String(row.key), String(row.value));
    }
  }

  get rwkv(): RwkvSidecarAdapter {
    return this.engine.rwkv;
  }

  get fsrsEngine(): FSRS {
    return this.engine.fsrsEngine;
  }

  set fsrsEngine(value: FSRS) {
    this.engine.fsrsEngine = value;
  }

  get stmtCacheSize(): number {
    return this.stmtCache.size;
  }

  stmt(sql: string): StatementSync {
    const cached = lruTouch(this.stmtCache, sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    lruPut(this.stmtCache, sql, prepared, STMT_CACHE_MAX);
    return prepared;
  }

  queryGet<T>(sql: string, ...params: SqlParam[]): T | undefined {
    return this.stmt(sql).get(...params) as unknown as T | undefined;
  }

  queryAll<T>(sql: string, ...params: SqlParam[]): T[] {
    return this.stmt(sql).all(...params) as unknown as T[];
  }

  execRun(sql: string, ...params: SqlParam[]): void {
    this.stmt(sql).run(...params);
    if (sql.includes('dict_cache')) {
      this.dictCacheEpoch += 1;
    }
  }

  inTransaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const sp = isOuter ? '' : `sp_${++this.savepointSeq}`;
    this.db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
      } catch {
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  nextSeq(name: string, start = 100): number {
    const row = this.queryGet<SeqRow>('SELECT val FROM seq_counters WHERE name = ?', name);
    if (!row) {
      this.execRun('INSERT INTO seq_counters (name, val) VALUES (?, ?)', name, start);
      return start;
    }
    const next = Number(row.val) + 1;
    this.execRun('UPDATE seq_counters SET val = ? WHERE name = ?', next, name);
    return next;
  }

  private ensureSetting(key: string, defaultVal: string): void {
    this.execRun('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, defaultVal);
  }

  getSetting(key: string): string {
    const cached = this.settingsCache.get(key);
    if (cached !== undefined) return cached;
    const row = this.queryGet<SettingRow>('SELECT value FROM settings WHERE key = ?', key);
    const val = row ? String(row.value) : '';
    if (row) this.settingsCache.set(key, val);
    return val;
  }

  setSetting(key: string, value: string): void {
    const normalized = key === 'read_font_family' ? normalizeReadFontFamily(value) : value;
    this.execRun(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      normalized,
    );
    this.settingsCache.set(key, normalized);
    this.mutationVersion += 1;
    this.snapshotCache = null;
    if (key === 'target_retention') {
      this.rebuildFsrsEngine();
    }
  }

  get activeHookTopicId(): string | null {
    const raw = this.getSetting('active_hook_topic_id').trim();
    return raw ? raw : null;
  }

  getSettings(): WorkspaceSettings {
    return {
      target_retention: this.targetRetention,
      daily_reading_budget: this.dailyReadingBudget,
      read_font_size: this.readFontSize,
      read_leading: this.readLeading,
      ui_font_scale: this.uiFontScale,
      read_font_family: this.readFontFamily,
      read_font_custom_family: this.readFontCustomFamily,
      active_hook_topic_id: this.activeHookTopicId,
    };
  }

  rebuildFsrsEngine(): void {
    this.engine.setTargetRetention(this.targetRetention);
  }

  get activeMode(): SchedulerMode {
    const m = this.getSetting('scheduler_mode');
    if (VALID_SCHEDULER_MODES.has(m)) {
      return m as SchedulerMode;
    }
    return 'rwkv-v1-5k';
  }

  get targetRetention(): number {
    return clampTargetRetention(Number.parseFloat(this.getSetting('target_retention')));
  }

  get dailyReadingBudget(): number {
    return clampDailyReadingBudget(Number.parseInt(this.getSetting('daily_reading_budget'), 10));
  }

  get readFontSize(): number {
    return clampReadFontSize(Number.parseFloat(this.getSetting('read_font_size')));
  }

  get readLeading(): number {
    return clampReadLeading(Number.parseFloat(this.getSetting('read_leading')));
  }

  get uiFontScale(): number {
    return clampUiFontScale(Number.parseFloat(this.getSetting('ui_font_scale')));
  }

  get readFontFamily(): ReadFontFamily {
    return normalizeReadFontFamily(this.getSetting('read_font_family'));
  }

  get readFontCustomFamily(): string {
    return this.getSetting('read_font_custom_family').trim();
  }

  logEvent(kind: string, refId: string | null, valueMs = 0): void {
    const safeValueMs = Number.isFinite(valueMs) ? Math.max(0, Math.round(valueMs)) : 0;
    this.execRun(
      'INSERT INTO reading_events (kind, ref_id, value_ms, created_at) VALUES (?, ?, ?, ?)',
      kind,
      refId,
      safeValueMs,
      Date.now(),
    );
    this.mutationVersion += 1;
    this.snapshotCache = null;
  }

  dataRevision(): string {
    const row = this.queryGet<ExtendedDataRevisionRow>(
      `SELECT
         (SELECT COALESCE(MAX(id), 0) FROM review_log) AS review_seq,
         (SELECT COUNT(*) FROM topics) AS topic_count,
         (SELECT COALESCE(MAX(updated_at), 0) FROM topics) AS topic_seq,
         (SELECT COUNT(*) FROM extracts) AS extract_count,
         (SELECT COUNT(*) FROM notes) AS note_count,
         (SELECT COALESCE(MAX(updated_at), 0) FROM notes) AS note_seq,
         (SELECT COUNT(*) FROM cards) AS card_count,
         (SELECT COALESCE(MAX(created_at), 0) FROM cards) AS card_seq`,
    );
    if (!row) return '0|0|0|0|0|0|0|0';
    return `${row.review_seq}|${row.topic_count}|${row.topic_seq}|${row.extract_count}|${row.note_count}|${row.note_seq}|${row.card_count}|${row.card_seq}`;
  }

  cacheRevision(): string {
    return `${this.mutationVersion}|${this.predictionEpoch}|${this.dataRevision()}`;
  }

  httpCacheTag(scopeKey: string): string {
    const mode = this.engine.getEffectiveMode();
    const retention = this.targetRetention.toFixed(2);
    return `${this.cacheRevision()}|${mode}|${retention}|${scopeKey}`;
  }

  singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflightRequests.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = Promise.resolve().then(fn).finally(() => {
      if (this.inflightRequests.get(key) === promise) {
        this.inflightRequests.delete(key);
      }
    });
    this.inflightRequests.set(key, promise);
    return promise;
  }

  invalidateCache(): void {
    this.mutationVersion += 1;
    this.dictCacheEpoch += 1;
    this.staticCache = null;
    this.summaryStaticCache = null;
    this.topicsCache = null;
    this.summaryTopicsCache = null;
    this.extractsCache = null;
    this.snapshotCache = null;
    this.joinedCardsCache = null;
    this.compactCardsCache = null;
    this.topicPriorityCache = null;
    this.telemetryCache = null;
    this.vocabGlobalCache = null;
    this.vocabTopicCache.clear();
    this.analyticsCache = null;
    this.httpResponseCache.clear();
    this.settingsCache.clear();
  }

  getCachedVocabTopic(topicId: string, revision: string): VocabPayload | null {
    const hit = this.vocabTopicCache.get(topicId);
    if (!hit || hit.revision !== revision) return null;
    return lruTouch(this.vocabTopicCache, topicId)!.payload;
  }

  setCachedVocabTopic(topicId: string, revision: string, payload: VocabPayload): void {
    lruPut(this.vocabTopicCache, topicId, { revision, payload }, VOCAB_TOPIC_CACHE_MAX);
  }

  invalidateReviewCaches(): void {
    this.predictionEpoch += 1;
    this.mutationVersion += 1;
    this.predictionCache = null;
    this.snapshotCache = null;
    this.joinedCardsCache = null;
    this.compactCardsCache = null;
    this.telemetryCache = null;
    this.analyticsCache = null;
    this.httpResponseCache.clear();
  }

  scheduleVaultSyncForReview(delayMs = VAULT_SYNC_DEBOUNCE_MS): void {
    if (this.closed) return;
    this.invalidateReviewCaches();
    this.armVaultSyncTimer(delayMs);
  }

  bumpPredictionEpoch(): void {
    this.predictionEpoch += 1;
    this.mutationVersion += 1;
    this.predictionCache = null;
    this.snapshotCache = null;
    this.telemetryCache = null;
    this.analyticsCache = null;
    this.httpResponseCache.clear();
  }

  getCachedHttpResponse(key: string, etag: string): HttpResponseCacheEntry | null {
    const hit = this.httpResponseCache.get(key);
    if (!hit || hit.etag !== etag) return null;
    return lruTouch(this.httpResponseCache, key) ?? null;
  }

  setCachedHttpResponse(key: string, entry: HttpResponseCacheEntry): void {
    lruPut(this.httpResponseCache, key, entry, HTTP_RESPONSE_CACHE_MAX);
  }

  hasFts(): boolean {
    if (this.ftsReady !== null) return this.ftsReady;
    try {
      const row = this.queryGet<CountRow>(
        `SELECT COUNT(*) AS c FROM sqlite_master
         WHERE type = 'table' AND name IN ('search_topics', 'search_notes', 'search_cards')`,
      );
      this.ftsReady = Number(row?.c ?? 0) === 3;
    } catch {
      this.ftsReady = false;
    }
    return this.ftsReady;
  }

  hasExternalContentFts(): boolean {
    if (this.ftsExternalContent !== null) return this.ftsExternalContent;
    if (!this.hasFts()) {
      this.ftsExternalContent = false;
      return false;
    }
    try {
      const row = this.queryGet<CountRow>(
        `SELECT COUNT(*) AS c FROM sqlite_master
         WHERE type = 'table'
           AND name IN ('search_topics', 'search_notes', 'search_cards')
           AND sql LIKE '%content=%'`,
      );
      this.ftsExternalContent = Number(row?.c ?? 0) === 3;
    } catch {
      this.ftsExternalContent = false;
    }
    return this.ftsExternalContent;
  }

  refreshMirrorQuietly(): void {
    this.invalidateCache();
    try {
      this.onMirrorRefresh?.();
    } catch {
    }
  }

  scheduleVaultSync(delayMs = VAULT_SYNC_DEBOUNCE_MS): void {
    if (this.closed) return;
    this.invalidateCache();
    this.armVaultSyncTimer(delayMs);
  }

  private armVaultSyncTimer(delayMs: number): void {
    this.vaultSyncDirty = true;
    const topicCountRow = this.queryGet<CountRow>('SELECT COUNT(*) AS c FROM topics');
    if (Number(topicCountRow?.c ?? 0) > 500) {
      return;
    }
    if (this.vaultSyncTimer) {
      clearTimeout(this.vaultSyncTimer);
    }
    const safeDelayMs = Number.isFinite(delayMs) ? Math.max(0, delayMs) : VAULT_SYNC_DEBOUNCE_MS;
    this.vaultSyncTimer = setTimeout(() => {
      this.vaultSyncTimer = null;
      this.flushVaultSync();
    }, safeDelayMs);
    this.vaultSyncTimer.unref();
  }

  cancelPendingVaultSync(): void {
    if (this.vaultSyncTimer) {
      clearTimeout(this.vaultSyncTimer);
      this.vaultSyncTimer = null;
    }
    this.vaultSyncDirty = false;
  }

  flushVaultSync(): void {
    if (this.vaultSyncTimer) {
      clearTimeout(this.vaultSyncTimer);
      this.vaultSyncTimer = null;
    }
    if (!this.vaultSyncDirty) return;
    this.vaultSyncDirty = false;
    try {
      const handler = this.onVaultSync ?? this.onMirrorRefresh;
      handler?.();
    } catch {
    }
  }

  closeDb(): void {
    this.stmtCache.clear();
    contextByDb.delete(this.db);
    try {
      this.db.close();
    } catch {
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.flushVaultSync();
    await this.engine.close().catch(() => {});
    this.closeDb();
  }
}
