import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMarkdownImport } from '../../shared/parser.ts';
import type {
  AtomicNote,
  ExternalDocEntry,
  ExternalFolder,
  Extract,
  ReadFontFamily,
  ReadingTelemetry,
  StreamQueuePayload,
  Topic,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import {
  clampDailyReadingBudget,
  clampReadFontSize,
  clampReadLeading,
  clampTargetRetention,
  clampUiFontScale,
  normalizeReadFontFamily,
  STATIC_CACHE_TTL_MS,
  type StoreContext,
} from '../db/context.ts';
import {
  startOfLocalDayMs,
  uid,
  type CountRow,
  type ExternalFolderRow,
  type IdRow,
  type TopicSourcePathRow,
} from '../db/rows.ts';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors.ts';
import {
  isRestrictedPath,
  scanExternalFolderDocs,
} from '../mirror.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import { buildEngineStatus } from './engineService.ts';
import { listExtracts } from './extractsService.ts';
import { buildLinkIndex } from './linksAndSearch.ts';
import { listNotes } from './notesService.ts';
import { buildStreamPayload } from './reviewsService.ts';
import {
  captureSingleTableSnapshot,
  countTrash,
  getUndoHistory,
  softDeleteEntity,
} from './safetyService.ts';
import {
  importTextbookPack,
  resetWorkspaceWithSnapshot,
  seedStarterPack,
  type TextbookImportResult,
} from './starterService.ts';
import {
  createTopic,
  getReadingQueue,
  getTopic,
  listTopics,
  summarizeTopic,
} from './topicsService.ts';
import { syncVaultPush } from '../vault/vaultSync.ts';

export { seedStarterPack };

const EXTERNAL_FOLDERS_CACHE_TTL_MS = 15_000;

interface ExternalFoldersCacheEntry {
  ts: number;
  signature: string;
  folders: ExternalFolder[];
}

const externalFoldersCache = new WeakMap<StoreContext, ExternalFoldersCacheEntry>();

function invalidateExternalFoldersCache(ctx: StoreContext): void {
  externalFoldersCache.delete(ctx);
}

function externalFoldersDbSignature(rows: readonly ExternalFolderRow[]): string {
  if (rows.length === 0) return '';
  return rows.map((r) => `${r.id}:${r.label}:${r.folder_path}:${r.indexed_at}`).join('|');
}

function getImportedPathMap(ctx: StoreContext): Map<string, string> {
  const map = new Map<string, string>();
  const rows = ctx.queryAll<TopicSourcePathRow>(
    'SELECT id, source_path FROM topics WHERE source_path IS NOT NULL',
  );
  for (const r of rows) {
    map.set(String(r.source_path), String(r.id));
  }
  return map;
}

function scanExternalFoldersFresh(
  ctx: StoreContext,
  rows: readonly ExternalFolderRow[],
): ExternalFolder[] {
  if (rows.length === 0) return [];
  const importedMap = getImportedPathMap(ctx);
  return rows.map((r) => {
    const f: ExternalFolder = {
      id: String(r.id),
      label: String(r.label),
      folder_path: String(r.folder_path),
      indexed_at: Number(r.indexed_at),
      file_count: 0,
    };
    const docs = scanExternalFolderDocs(f, importedMap);
    return { ...f, file_count: docs.length };
  });
}

function listExternalFoldersCached(ctx: StoreContext): ExternalFolder[] {
  const rows = ctx.queryAll<ExternalFolderRow>(
    'SELECT * FROM external_folders ORDER BY indexed_at DESC',
  );
  const signature = externalFoldersDbSignature(rows);
  const now = Date.now();
  const cached = externalFoldersCache.get(ctx);
  if (cached && cached.signature === signature && now - cached.ts < EXTERNAL_FOLDERS_CACHE_TTL_MS) {
    return cached.folders;
  }
  const folders = scanExternalFoldersFresh(ctx, rows);
  externalFoldersCache.set(ctx, { ts: now, signature, folders });
  return folders;
}

export function listExternalFolders(ctx: StoreContext): ExternalFolder[] {
  const rows = ctx.queryAll<ExternalFolderRow>(
    'SELECT * FROM external_folders ORDER BY indexed_at DESC',
  );
  const folders = scanExternalFoldersFresh(ctx, rows);
  externalFoldersCache.set(ctx, {
    ts: Date.now(),
    signature: externalFoldersDbSignature(rows),
    folders,
  });
  return folders;
}

export function addExternalFolder(
  ctx: StoreContext,
  input: { folder_path: string; label?: string },
): { folder: ExternalFolder; docs: ExternalDocEntry[] } {
  const expanded = path.resolve(input.folder_path.replace(/^~(?=$|\/)/, os.homedir()));
  if (isRestrictedPath(expanded)) {
    throw new ForbiddenError('该目录命中隐私保护规则，禁止索引');
  }
  if (!fs.existsSync(expanded) || !fs.statSync(expanded).isDirectory()) {
    throw new NotFoundError(`目录不存在或不可访问: ${expanded}`);
  }
  const resolved = fs.realpathSync(expanded);
  if (isRestrictedPath(resolved)) {
    throw new ForbiddenError('该目录命中隐私保护规则，禁止索引');
  }
  const label = input.label?.trim() || path.basename(resolved);
  const now = Date.now();
  const id = uid('fld');

  ctx.execRun(
    `INSERT INTO external_folders (id, label, folder_path, indexed_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(folder_path) DO UPDATE SET label = excluded.label, indexed_at = excluded.indexed_at`,
    id,
    label,
    resolved,
    now,
  );

  invalidateExternalFoldersCache(ctx);
  ctx.invalidateCache();

  const row = ctx.queryGet<ExternalFolderRow>(
    'SELECT * FROM external_folders WHERE folder_path = ?',
    resolved,
  )!;
  const baseFolder: ExternalFolder = {
    id: String(row.id),
    label: String(row.label),
    folder_path: String(row.folder_path),
    indexed_at: Number(row.indexed_at),
    file_count: 0,
  };
  const docs = scanExternalFolderDocs(baseFolder, getImportedPathMap(ctx));
  const folder: ExternalFolder = { ...baseFolder, file_count: docs.length };
  return { folder, docs };
}

export function listExternalDocs(ctx: StoreContext, query?: string): ExternalDocEntry[] {
  const rows = ctx.queryAll<ExternalFolderRow>(
    'SELECT * FROM external_folders ORDER BY indexed_at DESC',
  );
  if (rows.length === 0) return [];
  const importedMap = getImportedPathMap(ctx);
  const all: ExternalDocEntry[] = [];
  for (const r of rows) {
    const f: ExternalFolder = {
      id: String(r.id),
      label: String(r.label),
      folder_path: String(r.folder_path),
      indexed_at: Number(r.indexed_at),
      file_count: 0,
    };
    all.push(...scanExternalFolderDocs(f, importedMap));
  }
  const q = query?.trim().toLowerCase();
  if (!q) return all;
  return all.filter(
    (d) => d.title.toLowerCase().includes(q) || d.rel_path.toLowerCase().includes(q),
  );
}

const ALLOWED_EXTERNAL_DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.mdx']);

function isStrictlyInsideRoot(targetPath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, targetPath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function importExternalDoc(
  ctx: StoreContext,
  input: { abs_path: string; priority?: number; parent_id?: string | null },
): Topic {
  const expanded = path.resolve(input.abs_path.replace(/^~(?=$|\/)/, os.homedir()));
  if (isRestrictedPath(expanded)) {
    throw new ForbiddenError('该文件受隐私保护规则限制，禁止读取');
  }

  const folderRows = ctx.queryAll<Pick<ExternalFolderRow, 'folder_path'>>(
    'SELECT folder_path FROM external_folders',
  );
  const allowedRoots: string[] = [];
  for (const row of folderRows) {
    try {
      allowedRoots.push(fs.realpathSync(String(row.folder_path)));
    } catch {
      // Skip external folders that no longer exist on disk
    }
  }

  let realFilePath: string;
  try {
    realFilePath = fs.realpathSync(expanded);
  } catch {
    let parentReal = path.dirname(expanded);
    try {
      parentReal = fs.realpathSync(parentReal);
    } catch {
      // keep lexical parent if missing
    }
    const candidatePath = path.join(parentReal, path.basename(expanded));
    const insideByParent = allowedRoots.some((root) => isStrictlyInsideRoot(candidatePath, root));
    if (!insideByParent) {
      throw new ValidationError('仅允许从已登记的外部文件夹导入文本/Markdown 文件');
    }
    throw new NotFoundError(`文件不存在: ${expanded}`);
  }

  if (isRestrictedPath(realFilePath)) {
    throw new ForbiddenError('该文件受隐私保护规则限制，禁止读取');
  }

  const ext = path.extname(realFilePath).toLowerCase();
  const insideAllowedRoot = allowedRoots.some((root) => isStrictlyInsideRoot(realFilePath, root));
  if (!insideAllowedRoot || !ALLOWED_EXTERNAL_DOC_EXTS.has(ext)) {
    throw new ValidationError('仅允许从已登记的外部文件夹导入文本/Markdown 文件');
  }

  if (!fs.statSync(realFilePath).isFile()) {
    throw new NotFoundError(`文件不存在: ${realFilePath}`);
  }

  const existing = ctx.queryGet<IdRow>(
    'SELECT id FROM topics WHERE source_path = ? OR source_path = ?',
    realFilePath,
    expanded,
  );
  if (existing) {
    return getTopic(ctx, String(existing.id))!;
  }

  const raw = fs.readFileSync(realFilePath, 'utf8');
  const fallbackTitle = path.basename(realFilePath).replace(/\.(md|markdown|txt|mdx)$/i, '');
  const parsed = parseMarkdownImport(raw, fallbackTitle);

  const topic = createTopic(ctx, {
    title: parsed.title,
    body: parsed.body || raw,
    reference: parsed.reference,
    source_kind: 'folder',
    source_path: realFilePath,
    priority: input.priority ?? 76,
    parent_id: input.parent_id ?? null,
  });
  invalidateExternalFoldersCache(ctx);
  return topic;
}

export function removeExternalFolder(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<ExternalFolderRow>(
    'SELECT * FROM external_folders WHERE id = ?',
    id,
  );
  if (existing) {
    const before = captureSingleTableSnapshot(ctx, 'external_folders', [id]);
    softDeleteEntity(ctx, {
      entity_type: 'external_folder',
      entity_id: id,
      title: String(existing.label || existing.folder_path),
      summary: String(existing.folder_path),
      label: `移除外部目录「${existing.label}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM external_folders WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM external_folders WHERE id = ?', id);
  }
  invalidateExternalFoldersCache(ctx);
  ctx.invalidateCache();
  return { deleted: id };
}

export function updateSettings(
  ctx: StoreContext,
  patch: Partial<{
    target_retention: number;
    daily_reading_budget: number;
    read_font_size: number;
    read_leading: number;
    ui_font_scale: number;
    read_font_family: ReadFontFamily | string;
    read_font_custom_family: string;
    active_hook_topic_id: string | null;
  }>,
): WorkspaceSettings {
  if (typeof patch.target_retention === 'number' && Number.isFinite(patch.target_retention)) {
    ctx.setSetting('target_retention', clampTargetRetention(patch.target_retention).toFixed(2));
  }
  if (typeof patch.daily_reading_budget === 'number' && Number.isFinite(patch.daily_reading_budget)) {
    ctx.setSetting(
      'daily_reading_budget',
      String(clampDailyReadingBudget(patch.daily_reading_budget)),
    );
  }
  if (typeof patch.read_font_size === 'number' && Number.isFinite(patch.read_font_size)) {
    ctx.setSetting('read_font_size', clampReadFontSize(patch.read_font_size).toFixed(2));
  }
  if (typeof patch.read_leading === 'number' && Number.isFinite(patch.read_leading)) {
    ctx.setSetting('read_leading', clampReadLeading(patch.read_leading).toFixed(2));
  }
  if (typeof patch.ui_font_scale === 'number' && Number.isFinite(patch.ui_font_scale)) {
    ctx.setSetting('ui_font_scale', clampUiFontScale(patch.ui_font_scale).toFixed(2));
  }
  if (patch.read_font_family !== undefined) {
    ctx.setSetting('read_font_family', normalizeReadFontFamily(patch.read_font_family));
  }
  if (patch.read_font_custom_family !== undefined) {
    ctx.setSetting('read_font_custom_family', String(patch.read_font_custom_family).trim().slice(0, 200));
  }
  if (patch.active_hook_topic_id !== undefined) {
    ctx.setSetting('active_hook_topic_id', (patch.active_hook_topic_id ?? '').trim());
  }
  return ctx.getSettings();
}

export function syncMirrorNow(ctx: StoreContext): {
  mirror_dir: string;
  file_count: number;
  files_written: number;
  files: string[];
} {
  ctx.flushVaultSync();
  const pushRes = syncVaultPush(ctx);
  return {
    mirror_dir: ctx.vaultDir,
    file_count: pushRes.allRelPaths.length,
    files_written: pushRes.writtenFiles,
    files: pushRes.allRelPaths,
  };
}

export async function resetWorkspace(
  ctx: StoreContext,
  includeStarter: boolean,
): Promise<WorkspaceSnapshot> {
  invalidateExternalFoldersCache(ctx);
  return resetWorkspaceWithSnapshot(ctx, includeStarter, () => getSnapshot(ctx));
}

export async function importTextbook(ctx: StoreContext): Promise<TextbookImportResult> {
  return importTextbookPack(ctx, () => getSnapshot(ctx));
}

export function getTelemetry(ctx: StoreContext): ReadingTelemetry {
  const now = Date.now();
  const todayStart = startOfLocalDayMs(now);

  const evRow = ctx.queryGet<{ dwell_ms: number; adv_count: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN kind = 'dwell' THEN value_ms ELSE 0 END), 0) AS dwell_ms,
       COALESCE(SUM(CASE WHEN kind = 'topic_advance' THEN 1 ELSE 0 END), 0) AS adv_count
     FROM reading_events
     WHERE created_at >= ? AND kind IN ('dwell', 'topic_advance')`,
    todayStart,
  );

  const topicRow = ctx.queryGet<{ due_count: number; total_count: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'open' AND due_at <= ? THEN 1 ELSE 0 END), 0) AS due_count,
       COALESCE(SUM(CASE WHEN status != 'archived' THEN 1 ELSE 0 END), 0) AS total_count
     FROM topics
     WHERE is_folder = 0`,
    now,
  );

  const extRow = ctx.queryGet<{ today_count: number; total_count: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_count,
       COUNT(*) AS total_count
     FROM extracts
     WHERE status != 'dropped'`,
    todayStart,
  );

  const cardRow = ctx.queryGet<{ today_count: number; total_count: number; reading_count: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_count,
       COUNT(*) AS total_count,
       COALESCE(SUM(CASE WHEN topic_id IS NOT NULL OR extract_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS reading_count
     FROM cards`,
    todayStart,
  );

  const revToday = ctx.queryGet<CountRow>(
    `SELECT COUNT(*) AS c FROM review_log WHERE reviewed_at >= ?`,
    todayStart,
  );

  const totalCardsCount = Number(cardRow?.total_count || 0);
  const readingCardsCount = Number(cardRow?.reading_count || 0);
  const undoSummary = getUndoHistory(ctx, 1);

  return {
    today_dwell_ms: Number(evRow?.dwell_ms || 0),
    today_topics_advanced: Number(evRow?.adv_count || 0),
    today_extracts_created: Number(extRow?.today_count || 0),
    today_cards_created: Number(cardRow?.today_count || 0),
    today_reviews_completed: Number(revToday?.c || 0),
    due_topics_count: Number(topicRow?.due_count || 0),
    total_topics_count: Number(topicRow?.total_count || 0),
    total_extracts_count: Number(extRow?.total_count || 0),
    total_cards_count: totalCardsCount,
    cards_from_reading_ratio:
      totalCardsCount > 0 ? Number((readingCardsCount / totalCardsCount).toFixed(3)) : 1,
    daily_reading_budget: ctx.dailyReadingBudget,
    target_retention: ctx.targetRetention,
    read_font_size: ctx.readFontSize,
    read_leading: ctx.readLeading,
    ui_font_scale: ctx.uiFontScale,
    read_font_family: ctx.readFontFamily,
    read_font_custom_family: ctx.readFontCustomFamily,
    active_hook_topic_id: ctx.activeHookTopicId,
    trash_count: countTrash(ctx),
    undo_available: undoSummary.undo_count,
    redo_available: undoSummary.redo_count,
    last_undo_label: undoSummary.next_undo?.label ?? null,
    last_redo_label: undoSummary.next_redo?.label ?? null,
  };
}

function staticLists(
  ctx: StoreContext,
  includeBodies: boolean,
): {
  topics: Topic[];
  notes: AtomicNote[];
  extracts: Extract[];
  externalFolders: ExternalFolder[];
} {
  const revision = ctx.dataRevision();
  const now = Date.now();
  const fullCached = ctx.staticCache;
  if (fullCached && fullCached.revision === revision && now - fullCached.at < STATIC_CACHE_TTL_MS) {
    if (includeBodies) return fullCached;
    return {
      ...fullCached,
      topics: fullCached.topics.map(summarizeTopic),
    };
  }
  if (!includeBodies) {
    const summaryCached = ctx.summaryStaticCache;
    if (
      summaryCached &&
      summaryCached.revision === revision &&
      now - summaryCached.at < STATIC_CACHE_TTL_MS
    ) {
      return summaryCached;
    }
    const linkIndex = buildLinkIndex(ctx);
    const freshSummary = {
      revision,
      at: now,
      topics: listTopics(ctx, linkIndex, { includeBodies: false }),
      notes: listNotes(ctx, linkIndex),
      extracts: listExtracts(ctx),
      externalFolders: listExternalFoldersCached(ctx),
    };
    ctx.summaryStaticCache = freshSummary;
    return freshSummary;
  }

  const linkIndex = buildLinkIndex(ctx);
  const fresh = {
    revision,
    at: now,
    topics: listTopics(ctx, linkIndex, { includeBodies: true }),
    notes: listNotes(ctx, linkIndex),
    extracts: listExtracts(ctx),
    externalFolders: listExternalFoldersCached(ctx),
  };
  ctx.staticCache = fresh;
  return fresh;
}

export async function getSnapshot(
  ctx: StoreContext,
  opts?: {
    horizonSec?: number;
    targetRetention?: number;
    includeUnseen?: boolean;
    scopeTopicId?: string | null;
    includeBodies?: boolean;
    compactStream?: boolean;
    includeCards?: boolean;
  },
): Promise<WorkspaceSnapshot> {
  const includeBodies = opts?.includeBodies ?? true;
  const sfKey = `snapshot:${ctx.predictionEpoch}:${opts?.horizonSec ?? 0}:${opts?.targetRetention ?? ''}:${opts?.includeUnseen ?? true}:${opts?.scopeTopicId ?? ''}:${includeBodies}:${opts?.compactStream ?? false}:${opts?.includeCards ?? true}`;
  return ctx.singleflight(sfKey, async () => {
    const { topics, notes, extracts, externalFolders } = staticLists(ctx, includeBodies);
    const readingQueue = getReadingQueue(ctx, topics);
    const topicPriorityMap = new Map<string, number>();
    for (const t of topics) topicPriorityMap.set(t.id, t.priority);

    const streamT0 = performance.now();
    const queryTimestampMs = Math.round(Date.now() + (opts?.horizonSec ?? 0) * 1000);
    const cards = await listCardsWithLiveRecall(ctx, queryTimestampMs);
    const fullStream = buildStreamPayload(
      ctx,
      cards,
      queryTimestampMs,
      { ...opts, topicPriorityMap },
      streamT0,
    );
    const stream: StreamQueuePayload = opts?.compactStream
      ? {
          ...fullStream,
          urgent_cards: [],
          unseen_cards: [],
          stable_cards: [],
          stream_queue: fullStream.stream_queue.slice(0, 1),
        }
      : fullStream;

    const includeCards = opts?.includeCards ?? true;
    const engine = await buildEngineStatus(ctx, cards.length);

    return {
      engine,
      telemetry: getTelemetry(ctx),
      topics,
      reading_queue: readingQueue,
      extracts,
      cards: includeCards ? cards : [],
      cards_loaded: includeCards,
      stream,
      notes,
      external_folders: externalFolders,
    };
  });
}
