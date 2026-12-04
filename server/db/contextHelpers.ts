import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clampRetention } from '../../shared/constants.ts';
import type {
  AtomicNote,
  CardKind,
  ExternalFolder,
  Extract,
  MemoryAnalyticsPayload,
  ReadingTelemetry,
  SchedulerMode,
  Topic,
  VocabPayload,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { normalizeReadFontFamily, type JoinedCardRow } from './rows.ts';

export type SqlParam = null | number | bigint | string | Uint8Array;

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

export interface JoinedCardsCacheEntry {
  revision: string;
  rows: JoinedCardRow[];
}

export interface CompactCardMeta {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  note_id: string | null;
  kind: CardKind;
  reps: number;
  lapses: number;
  state: number;
  stability: number | null;
  difficulty: number | null;
  scheduled_days: number;
  last_review_at: number | null;
  due_at: number;
  suspended: boolean;
  snoozed_until: number;
  created_at: number;
}

export interface CompactCardsCacheEntry {
  revision: string;
  list: CompactCardMeta[];
  byId: Map<string, CompactCardMeta>;
}

export interface TelemetryCacheEntry {
  revision: string;
  dayStart: number;
  at: number;
  payload: ReadingTelemetry;
}

export interface VocabGlobalCacheEntry {
  revision: string;
  payload: VocabPayload;
}

export interface VocabTopicCacheEntry {
  revision: string;
  payload: VocabPayload;
}

export interface HttpResponseCacheEntry {
  etag: string;
  raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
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
