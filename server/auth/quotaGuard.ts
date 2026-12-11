import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { USER_TIER_DEFAULTS } from '../../shared/constants.ts';
import type { UserQuotaUsage } from '../../shared/types.ts';
import { QUOTA_STORAGE_CACHE_TTL_MS } from '../config.ts';
import { getCachedStatement } from '../db/context.ts';
import { ForbiddenError } from '../errors.ts';
import { setRequestByteQuota } from '../http/httpUtils.ts';
import { ROUTE_PATHS, ROUTE_PATTERNS } from '../http/routePaths.ts';
import type { SymbioteStore } from '../store.ts';
import type { AuthUserRecord } from './authStore.ts';

interface CountRow {
  c: number;
}

const SQL_COUNT_TOPICS = 'SELECT COUNT(*) AS c FROM topics WHERE is_folder = 0';
const SQL_COUNT_CARDS = 'SELECT COUNT(*) AS c FROM cards';

const TOPIC_CREATION_EXACT = new Set<string>([
  ROUTE_PATHS.topics,
  ROUTE_PATHS.vaultImportText,
  ROUTE_PATHS.vaultImportUrl,
  ROUTE_PATHS.vaultImportFiles,
  ROUTE_PATHS.vaultImportChapters,
  ROUTE_PATHS.workspaceImportTextbook,
  ROUTE_PATHS.importExternal,
  ROUTE_PATHS.importBundle,
]);

const CARD_CREATION_EXACT = new Set<string>([
  ROUTE_PATHS.cards,
  ROUTE_PATHS.cardsBatch,
  ROUTE_PATHS.cardsOcclusion,
  ROUTE_PATHS.capture,
  ROUTE_PATHS.captureTriage,
  ROUTE_PATHS.importExternal,
  ROUTE_PATHS.importBundle,
]);

const STORAGE_UPLOAD_EXACT = new Set<string>([
  ROUTE_PATHS.assets,
  ROUTE_PATHS.fonts,
  ROUTE_PATHS.mediaUpload,
  ROUTE_PATHS.vaultImportFiles,
  ROUTE_PATHS.importExternal,
  ROUTE_PATHS.importBundle,
]);

const TOPIC_MUTATE_CREATE_PATTERNS = [
  ROUTE_PATTERNS.topicSplit,
  ROUTE_PATTERNS.topicDuplicate,
  ROUTE_PATTERNS.extractPromoteTopic,
] as const;

const CARD_MUTATE_CREATE_PATTERNS = [
  ROUTE_PATTERNS.vocabCard,
  ROUTE_PATTERNS.mediaAudioCard,
  ROUTE_PATTERNS.tagSchemaGenerateCards,
  ROUTE_PATTERNS.tagsGenerateCards,
  ROUTE_PATTERNS.topicInlineCloze,
] as const;

const MAX_DIR_CACHE_ENTRIES = 256;

interface DirBytesCacheEntry {
  bytes: number;
  measuredAt: number;
}

const dirBytesCache = new Map<string, DirBytesCacheEntry>();

function sumDirBytes(rootDir: string, depth = 0): number {
  if (depth > 8 || !fs.existsSync(rootDir)) return 0;
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    // Skip sibling users/ root when Owner owns `.`
    if (depth === 0 && (entry.name === 'users' || entry.name.startsWith('auth.sqlite'))) {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      total += sumDirBytes(full, depth + 1);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file removal
      }
    }
  }
  return total;
}

/**
 * 带短 TTL（默认 30s）的目录体积统计缓存，避免高频上传或用量轮询反复同步遍历磁盘阻塞事件循环。
 */
export function getCachedDirBytes(
  rootDir: string,
  ttlMs = QUOTA_STORAGE_CACHE_TTL_MS,
  now = Date.now(),
): number {
  const key = path.resolve(rootDir);
  const cached = dirBytesCache.get(key);
  if (cached && now - cached.measuredAt < ttlMs) {
    dirBytesCache.delete(key);
    dirBytesCache.set(key, cached);
    return cached.bytes;
  }

  const bytes = sumDirBytes(key);
  dirBytesCache.delete(key);
  dirBytesCache.set(key, { bytes, measuredAt: now });
  while (dirBytesCache.size > MAX_DIR_CACHE_ENTRIES) {
    const oldest = dirBytesCache.keys().next().value;
    if (!oldest) break;
    dirBytesCache.delete(oldest);
  }
  return bytes;
}

/** 上传、删除或重置工作区后主动失效指定用户目录的存储体积缓存。 */
export function invalidateUserStorageCache(dataDir?: string): void {
  if (dataDir === undefined) {
    dirBytesCache.clear();
    return;
  }
  dirBytesCache.delete(path.resolve(dataDir));
}

/** 判断某次请求完成后是否可能改变磁盘体积，需要失效目录字节缓存。 */
export function shouldInvalidateStorageCache(method: string, pathname: string): boolean {
  if (method === 'DELETE') return true;
  if (method !== 'POST') return false;
  return (
    STORAGE_UPLOAD_EXACT.has(pathname) ||
    TOPIC_CREATION_EXACT.has(pathname) ||
    pathname === ROUTE_PATHS.capture ||
    pathname === ROUTE_PATHS.captureTriage ||
    pathname === ROUTE_PATHS.workspaceReset ||
    pathname === ROUTE_PATHS.vaultSync
  );
}

function countUserTopics(store: SymbioteStore): number {
  const row = getCachedStatement(store.db, SQL_COUNT_TOPICS).get() as unknown as CountRow | undefined;
  return Number(row?.c ?? 0);
}

function countUserCards(store: SymbioteStore): number {
  const row = getCachedStatement(store.db, SQL_COUNT_CARDS).get() as unknown as CountRow | undefined;
  return Number(row?.c ?? 0);
}

export function measureUserUsage(user: AuthUserRecord, store: SymbioteStore): UserQuotaUsage {
  return {
    topics_count: countUserTopics(store),
    cards_count: countUserCards(store),
    storage_bytes: getCachedDirBytes(store.dataDir),
    max_topics: user.max_topics,
    max_cards: user.max_cards,
    storage_quota_mb: user.storage_quota_mb,
  };
}

/**
 * 在多用户模式下执行等级配额保护（只拦截新增超限写入，绝不阻断阅读、复习、删除、导出或兑换授权码）。
 */
export function enforceUserQuota(
  user: AuthUserRecord,
  store: SymbioteStore,
  method: string,
  pathname: string,
  req: IncomingMessage,
): void {
  if (user.role === 'owner' || method !== 'POST') return;

  const tierLabel = USER_TIER_DEFAULTS[user.effective_tier].label;

  if (
    user.max_topics !== null &&
    (TOPIC_CREATION_EXACT.has(pathname) ||
      TOPIC_MUTATE_CREATE_PATTERNS.some((pattern) => pattern.test(pathname)))
  ) {
    const count = countUserTopics(store);
    if (count >= user.max_topics) {
      throw new ForbiddenError(
        `当前等级（${tierLabel}）文档数量已达上限（${user.max_topics} 篇），请在「设置 → 账号与安全」输入授权码升级或联系管理员扩容`,
        'QUOTA_TOPICS_EXCEEDED',
      );
    }
  }

  if (
    user.max_cards !== null &&
    (CARD_CREATION_EXACT.has(pathname) ||
      CARD_MUTATE_CREATE_PATTERNS.some((pattern) => pattern.test(pathname)))
  ) {
    const count = countUserCards(store);
    if (count >= user.max_cards) {
      throw new ForbiddenError(
        `当前等级（${tierLabel}）记忆卡片已达上限（${user.max_cards} 张），请在「设置 → 账号与安全」输入授权码升级或联系管理员扩容`,
        'QUOTA_CARDS_EXCEEDED',
      );
    }
  }

  if (user.storage_quota_mb > 0 && STORAGE_UPLOAD_EXACT.has(pathname)) {
    const storageQuotaError = () =>
      new ForbiddenError(
        `当前等级（${tierLabel}）存储空间已达上限（${user.storage_quota_mb} MB），请清理附件或使用授权码升级扩容`,
        'QUOTA_STORAGE_EXCEEDED',
      );

    const rawLen = req.headers['content-length'];
    const contentLen = typeof rawLen === 'string' ? Number.parseInt(rawLen, 10) : 0;
    const incomingBytes = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0;
    const usedBytes = getCachedDirBytes(store.dataDir);
    const limitBytes = user.storage_quota_mb * 1024 * 1024;
    const remainingBytes = limitBytes - usedBytes;

    if (remainingBytes <= 0 || usedBytes + incomingBytes > limitBytes) {
      throw storageQuotaError();
    }

    // 无论请求是否携带 Content-Length（含 Transfer-Encoding: chunked），读取实际上传体时强制按剩余配额截断，防止绕过落盘
    setRequestByteQuota(req, remainingBytes, storageQuotaError);
  }
}
