import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { FSRS } from 'ts-fsrs';
import {
  clampRetention,
  SCHEDULER_MODES,
  TARGET_RETENTION_DEFAULT,
} from '../../shared/constants.ts';
import type {
  AtomicNote,
  ExternalFolder,
  Extract,
  MemoryAnalyticsPayload,
  ReadFontFamily,
  SchedulerMode,
  Topic,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { getDefaultDataDir, getPredictionCacheTtlMs } from '../config.ts';
import { logWarn } from '../logger.ts';
import type { MirrorFileState } from '../mirror.ts';
import { EngineManager } from '../scheduler/engineManager.ts';
import type { RwkvSidecarAdapter } from '../scheduler/rwkvAdapter.ts';
import { runMigrations } from './migrations.ts';
import {
  normalizeReadFontFamily,
  type CountRow,
  type DataRevisionRow,
  type SeqRow,
  type SettingRow,
} from './rows.ts';

export type SqlParam = null | number | bigint | string | Uint8Array;

/** 静态列表缓存的兜底有效期：文件系统侧的改动（外部目录扫描结果）指纹看不见 */
export const STATIC_CACHE_TTL_MS = 2000;

/** 全库 R(t) 预测的复用窗口 */
export const PREDICTION_CACHE_TTL_MS = getPredictionCacheTtlMs();

/** Vault / Mirror 防抖落盘合并窗口（毫秒） */
export const VAULT_SYNC_DEBOUNCE_MS = 450;

const STMT_CACHE_MAX = 256;
const VALID_SCHEDULER_MODES = new Set<string>(SCHEDULER_MODES);
const contextByDb = new WeakMap<DatabaseSync, StoreContext>();
const fallbackStmtCache = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

interface ExtendedDataRevisionRow extends DataRevisionRow {
  topic_count: number;
  extract_count: number;
  note_count: number;
}

/**
 * 原子落盘写入：先写入同目录唯一临时文件并 fsync，再通过 renameSync 原子替换目标文件；
 * 任一步骤异常均会关闭句柄并清理临时文件，避免进程崩溃留下半写损坏文件。
 */
export function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options?: { mode?: number },
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', options?.mode ?? 0o666);
    if (typeof data === 'string') {
      fs.writeFileSync(fd, data, 'utf8');
    } else {
      fs.writeFileSync(fd, data);
    }
    try {
      fs.fsyncSync(fd);
    } catch {
      // 忽略部分文件系统不支持 fsync 的场景
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error during cleanup
    }
    throw err;
  }
}

/**
 * 复用 `StoreContext` 有界预编译语句池；若调用方传入裸 `DatabaseSync`（如独立迁移测试），
 * 自动查找所属 `StoreContext` 或回退到按连接隔离的语句缓存，杜绝重复 `db.prepare()`。
 */
export function getCachedStatement(
  target: StoreContext | DatabaseSync,
  sql: string,
): StatementSync {
  if (target instanceof StoreContext) {
    return target.stmt(sql);
  }
  const ctx = contextByDb.get(target);
  if (ctx) {
    return ctx.stmt(sql);
  }
  let map = fallbackStmtCache.get(target);
  if (!map) {
    map = new Map<string, StatementSync>();
    fallbackStmtCache.set(target, map);
  }
  const cached = map.get(sql);
  if (cached) {
    map.delete(sql);
    map.set(sql, cached);
    return cached;
  }
  if (map.size >= STMT_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  const prepared = target.prepare(sql);
  map.set(sql, prepared);
  return prepared;
}

export interface StaticListsCache {
  revision: string;
  at: number;
  topics: Topic[];
  notes: AtomicNote[];
  extracts: Extract[];
  externalFolders: ExternalFolder[];
}

export interface PredictionCache {
  epoch: number;
  mode: SchedulerMode;
  timestampMs: number;
  predictions: Record<string, number>;
}

export interface AnalyticsCacheEntry {
  key: string;
  at: number;
  payload: MemoryAnalyticsPayload;
}

export interface TopicsListCacheEntry {
  revision: string;
  topics: Topic[];
}

export interface ExtractsListCacheEntry {
  revision: string;
  extracts: Extract[];
}

export interface SnapshotCacheEntry {
  key: string;
  at: number;
  snapshot: WorkspaceSnapshot;
}

export function clampTargetRetention(value: number): number {
  return clampRetention(value);
}

export function clampDailyReadingBudget(value: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.max(1, Math.round(value)) : 8;
}

export function clampReadFontSize(value: number): number {
  return Number.isFinite(value) ? Math.min(26, Math.max(14, value)) : 18;
}

export function clampReadLeading(value: number): number {
  return Number.isFinite(value) ? Math.min(2.2, Math.max(1.4, value)) : 1.72;
}

export function clampUiFontScale(value: number): number {
  return Number.isFinite(value) ? Math.min(1.4, Math.max(0.85, value)) : 1;
}

export { normalizeReadFontFamily };

/**
 * 数据库连接、预编译语句池、可重入事务、引擎管理器、全局配置与内存缓存上下文。
 */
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
  mutationVersion = 0;
  predictionEpoch = 0;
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

  /** 向后兼容 Wave 1/Wave 2 迁移期直接访问 `ctx.rwkv` 的调用方 */
  get rwkv(): RwkvSidecarAdapter {
    return this.engine.rwkv;
  }

  /** 向后兼容直接访问 `ctx.fsrsEngine` 的调用方 */
  get fsrsEngine(): FSRS {
    return this.engine.fsrsEngine;
  }

  set fsrsEngine(value: FSRS) {
    this.engine.fsrsEngine = value;
  }

  /** 获取缓存的预编译语句（有界 LRU，防止动态 IN 查询无限增长） */
  stmt(sql: string): StatementSync {
    const cached = this.stmtCache.get(sql);
    if (cached) {
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, cached);
      return cached;
    }
    if (this.stmtCache.size >= STMT_CACHE_MAX) {
      const oldest = this.stmtCache.keys().next().value;
      if (oldest) this.stmtCache.delete(oldest);
    }
    const prepared = this.db.prepare(sql);
    this.stmtCache.set(sql, prepared);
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
  }

  /**
   * 可重入同步事务：顶层用 BEGIN IMMEDIATE / COMMIT / ROLLBACK，
   * 嵌套层自动降级为 SAVEPOINT，避免事务套事务报错。
   */
  inTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
      this.txDepth = 1;
      try {
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // ignore secondary rollback error
        }
        throw err;
      } finally {
        this.txDepth = 0;
      }
    }

    const sp = `sp_${++this.savepointSeq}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore secondary savepoint rollback error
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
    this.execRun(
      'INSERT INTO reading_events (kind, ref_id, value_ms, created_at) VALUES (?, ?, ?, ?)',
      kind,
      refId,
      Math.max(0, Math.round(valueMs)),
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

  /**
   * 请求合并（Singleflight）：将同一时刻针对相同 key 的并发异步重计算合并为单次执行，防止缓存击穿。
   */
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
    this.staticCache = null;
    this.summaryStaticCache = null;
    this.topicsCache = null;
    this.summaryTopicsCache = null;
    this.extractsCache = null;
    this.snapshotCache = null;
    this.analyticsCache = null;
    this.settingsCache.clear();
  }

  bumpPredictionEpoch(): void {
    this.predictionEpoch += 1;
    this.mutationVersion += 1;
    this.predictionCache = null;
    this.snapshotCache = null;
    this.analyticsCache = null;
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
      // ignore non-critical mirror write error
    }
  }

  /**
   * 合并高频写操作后的异步 Vault / Mirror 落盘（约 150ms 防抖窗口）。
   * 未挂 `onVaultSync` 时回退到 `onMirrorRefresh`。
   */
  scheduleVaultSync(delayMs = VAULT_SYNC_DEBOUNCE_MS): void {
    if (this.closed) return;
    this.invalidateCache();
    this.vaultSyncDirty = true;
    if (this.vaultSyncTimer) {
      clearTimeout(this.vaultSyncTimer);
    }
    this.vaultSyncTimer = setTimeout(() => {
      this.vaultSyncTimer = null;
      this.flushVaultSync();
    }, Math.max(0, delayMs));
    this.vaultSyncTimer.unref();
  }

  /** 立即执行挂起的 Vault / Mirror 同步（若无待同步任务则安全空操作）。 */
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
      // ignore non-critical vault/mirror flush error
    }
  }

  closeDb(): void {
    this.stmtCache.clear();
    contextByDb.delete(this.db);
    try {
      this.db.close();
    } catch {
      // ignore if database was already closed
    }
  }

  /** 冲刷挂起的磁盘同步、停止引擎并干净关闭 SQLite 连接。 */
  async close(): Promise<void> {
    this.closed = true;
    this.flushVaultSync();
    await this.engine.close().catch(() => {});
    this.closeDb();
  }
}
