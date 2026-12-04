import fs from 'node:fs';
import path from 'node:path';
import type {
  AtomicNote,
  Extract,
  Topic,
  TopicStatus,
  VaultFilePreview,
  VaultStatus,
  VaultSyncResult,
  VocabWord,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import type { JoinedCardRow } from '../db/rows.ts';
import { listExtracts } from '../domains/extractsService.ts';
import { buildLinkIndex } from '../domains/linksAndSearch.ts';
import { createNote, getNote, listNotes, updateNote } from '../domains/notesService.ts';
import { createTopic, getTopic, listTopics, updateTopic } from '../domains/topicsService.ts';
import { listVocabWords } from '../domains/vocabService.ts';
import { cleanImportedTitle } from './clipperAndConverters.ts';
import {
  claimUniquePath,
  ensureVaultDirs,
  formatNoteMarkdownContent,
  formatTopicMarkdownContent,
  parseExternalVaultMarkdown,
  sanitizeVaultSegment,
  syncVaultAssets,
  unquoteYaml,
  VAULT_STATE_FILENAME,
  walkVaultFiles,
} from './vaultFormat.ts';
import {
  appendVaultLog,
  sha1Hex,
  writeVaultContextFiles,
  writeVaultTextIfChanged,
} from './vaultIndexes.ts';
import { writeVaultOverviews } from './vaultOverviews.ts';
import {
  buildVaultFilePreview,
  buildVaultStatus,
  isOverviewRelPath,
  readVaultManifest,
  type VaultManifestEntry,
} from './vaultStatus.ts';

export { ensureVaultDirs, formatTopicMarkdownContent, sanitizeVaultSegment, walkVaultFiles };

export function syncVaultPushData(
  ctx: StoreContext,
  data: {
    topics: Topic[];
    extracts: Extract[];
    notes: AtomicNote[];
    cards: JoinedCardRow[];
    vocab: VocabWord[];
  },
  extraRemoveRelPaths: string[] = [],
): {
  writtenFiles: number;
  allRelPaths: string[];
  topicPaths: Map<string, string>;
  notePaths: Map<string, string>;
} {
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  const prevManifest = readVaultManifest(ctx.vaultDir);

  const sortedTopics = data.topics.slice().sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  const topicById = new Map(sortedTopics.map((t) => [t.id, t]));
  const folderPaths = new Map<string, string>();
  const topicPaths = new Map<string, string>();
  const notePaths = new Map<string, string>();
  const usedFolderLower = new Set<string>();
  const folderCounters = new Map<string, number>();
  const usedFileLower = new Set<string>();
  const fileCounters = new Map<string, number>();

  const resolveDir = (id: string, stack: Set<string>): string => {
    const cached = folderPaths.get(id);
    if (cached) return cached;
    const node = topicById.get(id);
    if (!node || stack.has(id)) return 'reading';
    stack.add(id);
    const parentDir = node.parent_id && topicById.has(node.parent_id) ? resolveDir(node.parent_id, stack) : 'reading';
    stack.delete(id);
    const dirRel = claimUniquePath(parentDir, sanitizeVaultSegment(node.title, 'Folder'), '', usedFolderLower, folderCounters);
    folderPaths.set(id, dirRel);
    return dirRel;
  };

  for (const t of sortedTopics) {
    if (t.is_folder) fs.mkdirSync(path.join(ctx.vaultDir, resolveDir(t.id, new Set())), { recursive: true });
  }
  for (const t of sortedTopics) {
    if (t.is_folder) continue;
    const srcPath = t.source_path ?? '';
    const isInbox =
      t.parent_id === null &&
      (t.source_kind === 'web' ||
        t.source_kind === 'paste' ||
        (t.source_kind === 'vault' && (srcPath.startsWith('inbox/') || srcPath.startsWith('00-Inbox/'))));
    const dirRel = isInbox
      ? 'inbox'
      : t.parent_id && topicById.has(t.parent_id)
        ? resolveDir(t.parent_id, new Set([t.id]))
        : 'reading';
    topicPaths.set(t.id, claimUniquePath(dirRel, sanitizeVaultSegment(t.title, 'Untitled'), '.md', usedFileLower, fileCounters));
  }

  const sortedNotes = data.notes.slice().sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  for (const n of sortedNotes) {
    notePaths.set(n.id, claimUniquePath('notes', sanitizeVaultSegment(n.title, 'Untitled'), '.md', usedFileLower, fileCounters));
  }

  const extractsByTopic = new Map<string, Extract[]>();
  for (const ex of data.extracts) {
    if (ex.status === 'dropped') continue;
    const arr = extractsByTopic.get(ex.topic_id) ?? [];
    arr.push(ex);
    extractsByTopic.set(ex.topic_id, arr);
  }

  const referencedAssets = new Set<string>();
  const nextEntries: Record<string, VaultManifestEntry> = {};
  let writtenFiles = 0;

  for (const t of data.topics) {
    if (t.is_folder) continue;
    const relPath = topicPaths.get(t.id)!;
    const content = formatTopicMarkdownContent(t, extractsByTopic.get(t.id) ?? [], relPath, referencedAssets);
    const res = writeVaultTextIfChanged(path.join(ctx.vaultDir, relPath), content, ctx.vaultCache);
    if (res.wrote) writtenFiles++;
    nextEntries[relPath] = { id: t.id, kind: 'topic', sha1: res.sha1, mtime_ms: res.mtime_ms };
  }

  for (const n of data.notes) {
    const relPath = notePaths.get(n.id)!;
    const content = formatNoteMarkdownContent(n, relPath, referencedAssets);
    const res = writeVaultTextIfChanged(path.join(ctx.vaultDir, relPath), content, ctx.vaultCache);
    if (res.wrote) writtenFiles++;
    nextEntries[relPath] = { id: n.id, kind: 'note', sha1: res.sha1, mtime_ms: res.mtime_ms };
  }

  const toDelete = new Set<string>(extraRemoveRelPaths);
  for (const prevRel of Object.keys(prevManifest.entries)) {
    if (!(prevRel in nextEntries)) toDelete.add(prevRel);
  }
  for (const rel of toDelete) {
    if (rel in nextEntries || isOverviewRelPath(rel)) continue;
    const full = path.join(ctx.vaultDir, rel);
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full);
      ctx.vaultCache.delete(full);
    } catch { /* ignore */ }
  }

  syncVaultAssets(ctx.vaultDir, ctx.assetsDir, referencedAssets);
  const indexPayload = {
    topics: data.topics,
    topicPaths,
    folderPaths,
    notes: data.notes,
    notePaths,
    extracts: data.extracts,
    cards: data.cards,
    vocab: data.vocab,
  };
  const overviewRes = writeVaultOverviews(ctx.vaultDir, indexPayload, ctx.vaultCache);
  writtenFiles += overviewRes.written;
  const contextRes = writeVaultContextFiles(ctx.vaultDir, indexPayload, overviewRes.overviewPaths, ctx.vaultCache);
  writtenFiles += contextRes.written;

  const manifestJson = JSON.stringify({ version: 1, entries: nextEntries }, null, 2);
  writeVaultTextIfChanged(path.join(ctx.vaultDir, VAULT_STATE_FILENAME), manifestJson, ctx.vaultCache);
  const allRelPaths = [
    ...contextRes.contextPaths,
    ...overviewRes.overviewPaths,
    ...Object.keys(nextEntries),
  ];
  ctx.mirrorFileCount = allRelPaths.length;
  ctx.lastVaultSyncedAt = Date.now();
  return { writtenFiles, allRelPaths, topicPaths, notePaths };
}

export function syncVaultPush(ctx: StoreContext, extraRemoveRelPaths: string[] = []) {
  const linkIndex = buildLinkIndex(ctx);
  const cards = ctx.queryAll<JoinedCardRow>(
    `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name
     FROM cards c LEFT JOIN topics t ON t.id = c.topic_id LEFT JOIN notes n ON n.id = c.note_id
     ORDER BY c.numeric_id ASC`,
  );
  return syncVaultPushData(
    ctx,
    {
      topics: listTopics(ctx, linkIndex),
      extracts: listExtracts(ctx),
      notes: listNotes(ctx, linkIndex),
      cards,
      vocab: listVocabWords(ctx, null),
    },
    extraRemoveRelPaths,
  );
}

export async function syncVaultNow(
  ctx: StoreContext,
  opts?: { pullExternal?: boolean },
): Promise<VaultSyncResult> {
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  let pulledUpdates = 0;
  let pulledCreated = 0;
  const uncanonicalPaths: string[] = [];

  ctx.isPullingVault = true;
  try {
    if (opts?.pullExternal !== false) {
      const manifest = readVaultManifest(ctx.vaultDir);
      const mdRelPaths = [
        ...walkVaultFiles(ctx.vaultDir, 'inbox', true),
        ...walkVaultFiles(ctx.vaultDir, 'reading', true),
        ...walkVaultFiles(ctx.vaultDir, 'notes', true),
      ].filter((rel) => !isOverviewRelPath(rel));

      const folderIdCache = new Map<string, string>();
      const allExistingTopics = listTopics(ctx, undefined, { includeBodies: false });
      // First index non-folder topics so topic-under-topic nesting reuses the parent topic;
      // then overwrite with folders if an explicit folder shares the same parent+name.
      for (const t of allExistingTopics) {
        if (!t.is_folder) folderIdCache.set(`${t.parent_id ?? 'root'}::${sanitizeVaultSegment(t.title).toLowerCase()}`, t.id);
      }
      for (const t of allExistingTopics) {
        if (t.is_folder) folderIdCache.set(`${t.parent_id ?? 'root'}::${sanitizeVaultSegment(t.title).toLowerCase()}`, t.id);
      }
      const ensureFolders = (segments: string[]): string | null => {
        let parentId: string | null = null;
        for (const rawSeg of segments) {
          const cleanSeg = cleanImportedTitle(rawSeg);
          const key = `${parentId ?? 'root'}::${sanitizeVaultSegment(cleanSeg).toLowerCase()}`;
          let fid = folderIdCache.get(key);
          if (!fid) {
            fid = createTopic(ctx, { title: cleanSeg, body: '', source_kind: 'vault', parent_id: parentId, is_folder: true }).id;
            folderIdCache.set(key, fid);
          }
          parentId = fid;
        }
        return parentId;
      };

      const claimedIds = new Set<string>();
      for (const relPath of mdRelPaths) {
        const rawDisk = fs.readFileSync(path.join(ctx.vaultDir, relPath), 'utf8');
        const mEntry = manifest.entries[relPath];
        if (mEntry && mEntry.sha1 === sha1Hex(rawDisk)) {
          claimedIds.add(mEntry.id);
          continue;
        }

        const fallback = cleanImportedTitle(path.posix.basename(relPath));
        const tempMetaId = /^---\n[\s\S]*?^id:\s*(.+)$/m.exec(rawDisk)?.[1];
        const candidateId = tempMetaId ? unquoteYaml(tempMetaId) : mEntry?.id ?? '';

        if (relPath.startsWith('notes/')) {
          const existing = candidateId && !claimedIds.has(candidateId) ? getNote(ctx, candidateId) : null;
          const parsed = parseExternalVaultMarkdown(rawDisk, fallback, existing?.title ?? null);
          if (existing) {
            claimedIds.add(existing.id);
            await updateNote(ctx, existing.id, { title: parsed.title, body: parsed.body, tags: parsed.meta.tags, reason: 'Vault 同步' });
            pulledUpdates++;
          } else {
            const created = await createNote(ctx, { title: parsed.title, body: parsed.body, tags: parsed.meta.tags ?? '' });
            claimedIds.add(created.note.id);
            uncanonicalPaths.push(relPath);
            pulledCreated++;
          }
        } else {
          const existing = candidateId && !claimedIds.has(candidateId) ? getTopic(ctx, candidateId) : null;
          const parsed = parseExternalVaultMarkdown(rawDisk, fallback, existing?.title ?? null);
          const prio = parsed.meta.priority ? Number.parseInt(parsed.meta.priority, 10) : undefined;
          const status = (['open', 'done', 'archived'] as const).find((s) => s === parsed.meta.status) as TopicStatus | undefined;
          if (existing) {
            claimedIds.add(existing.id);
            updateTopic(ctx, existing.id, {
              title: parsed.title,
              body: parsed.body,
              ...(parsed.meta.reference !== undefined ? { reference: parsed.meta.reference } : {}),
              ...(prio !== undefined && Number.isFinite(prio) ? { priority: prio } : {}),
              ...(status ? { status } : {}),
            });
            pulledUpdates++;
          } else {
            const parts = relPath.split('/');
            const parentId = relPath.startsWith('reading/') && parts.length > 2 ? ensureFolders(parts.slice(1, -1)) : null;
            const created = createTopic(ctx, {
              title: parsed.title,
              body: parsed.body,
              reference: parsed.meta.reference,
              source_kind: 'vault',
              source_path: relPath,
              parent_id: parentId,
              priority: prio !== undefined && Number.isFinite(prio) ? prio : 75,
            });
            claimedIds.add(created.id);
            uncanonicalPaths.push(relPath);
            pulledCreated++;
          }
        }
      }
    }
  } finally {
    ctx.isPullingVault = false;
  }

  ctx.flushVaultSync();
  const pushRes = syncVaultPush(ctx, uncanonicalPaths);
  if (pulledUpdates > 0 || pulledCreated > 0) {
    appendVaultLog(ctx.vaultDir, 'sync', `外部磁盘同步 (+${pulledCreated} 新增 / ~${pulledUpdates} 更新)`, [
      `更新已有文档 ${pulledUpdates} 篇 · 新建入库 ${pulledCreated} 篇`,
      `刷新索引与文件 ${pushRes.writtenFiles} 个`,
    ]);
  }
  return {
    vault_dir: ctx.vaultDir,
    pulled_updates: pulledUpdates,
    pulled_created: pulledCreated,
    written_files: pushRes.writtenFiles,
    synced_at: ctx.lastVaultSyncedAt ?? Date.now(),
  };
}

export function getVaultStatus(ctx: StoreContext): VaultStatus {
  return buildVaultStatus(ctx, syncVaultPush);
}

export function readVaultFilePreview(ctx: StoreContext, rawRelPath: string): VaultFilePreview {
  return buildVaultFilePreview(ctx, rawRelPath, syncVaultPush);
}
