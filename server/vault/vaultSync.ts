import fs from 'node:fs';
import path from 'node:path';
import { parseClozeCards } from '../../shared/parser.ts';
import type {
  AtomicNote,
  Extract,
  Topic,
  TopicStatus,
  VaultFilePreview,
  VaultStatus,
  VaultSyncResult,
  VocabWord,
  WhiteboardDetail,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid, type JoinedCardRow } from '../db/rows.ts';
import { creationMsForCardRow, DEFAULT_PRESET_ID } from '../domains/engineService.ts';
import { listExtracts } from '../domains/extractsService.ts';
import { buildLinkIndex, buildTopicBreadcrumb } from '../domains/linksAndSearch.ts';
import { createNote, getNote, listNotes, updateNote } from '../domains/notesService.ts';
import { createTopic, getTopic, listTopics, updateTopic } from '../domains/topicsService.ts';
import { listVocabWords } from '../domains/vocabService.ts';
import { getWhiteboard, listWhiteboards } from '../domains/whiteboardService.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import { cleanImportedTitle } from './clipperAndConverters.ts';
import {
  claimUniquePath,
  ensureVaultDirs,
  extractFrontmatterId,
  formatNoteMarkdownContent,
  formatTopicMarkdownContent,
  formatWhiteboardCanvasContent,
  parseWhiteboardCanvasContent,
  parseExternalVaultMarkdown,
  sanitizeDeterministicVaultId,
  sanitizeVaultSegment,
  syncVaultAssets,
  VAULT_STATE_FILENAME,
  VAULT_WHITEBOARDS_DIR,
  walkVaultCanvasFiles,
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

export { ensureVaultDirs, formatTopicMarkdownContent, formatWhiteboardCanvasContent, sanitizeVaultSegment, walkVaultCanvasFiles, walkVaultFiles };

export function resolveSafeVaultDeletePath(vaultDir: string, rel: string): string | null {
  if (!rel || rel.includes('\0') || rel.includes('\\') || path.isAbsolute(rel) || path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    return null;
  }
  if (rel.split('/').some((seg) => seg === '..')) return null;
  const resolvedVaultDir = path.resolve(vaultDir);
  const full = path.resolve(resolvedVaultDir, rel);
  const prefix = resolvedVaultDir.endsWith(path.sep) ? resolvedVaultDir : `${resolvedVaultDir}${path.sep}`;
  if (!full.startsWith(prefix)) return null;
  return full;
}

export function syncVaultPushData(
  ctx: StoreContext,
  data: {
    topics: Topic[];
    extracts: Extract[];
    notes: AtomicNote[];
    cards: JoinedCardRow[];
    vocab: VocabWord[];
    whiteboards?: WhiteboardDetail[];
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
    const full = resolveSafeVaultDeletePath(ctx.vaultDir, rel);
    if (!full) continue;
    try {
      const st = fs.lstatSync(full);
      if (!st.isSymbolicLink() && st.isFile()) {
        fs.unlinkSync(full);
      }
      ctx.vaultCache.delete(full);
    } catch {}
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
  const canvasPaths: string[] = [];
  if (data.whiteboards && data.whiteboards.length > 0) {
    fs.mkdirSync(path.join(ctx.vaultDir, VAULT_WHITEBOARDS_DIR), { recursive: true });
    const sortedBoards = data.whiteboards
      .slice()
      .sort((a, b) => a.board.created_at - b.board.created_at || a.board.id.localeCompare(b.board.id));
    for (const wb of sortedBoards) {
      const relCanvas = claimUniquePath(
        VAULT_WHITEBOARDS_DIR,
        sanitizeVaultSegment(wb.board.title, 'Whiteboard'),
        '.canvas',
        usedFileLower,
        fileCounters,
      );
      const canvasJson = formatWhiteboardCanvasContent(wb);
      const res = writeVaultTextIfChanged(path.join(ctx.vaultDir, relCanvas), canvasJson, ctx.vaultCache);
      if (res.wrote) writtenFiles++;
      canvasPaths.push(relCanvas);
    }
  }

  const allRelPaths = [
    ...contextRes.contextPaths,
    ...overviewRes.overviewPaths,
    ...Object.keys(nextEntries),
    ...canvasPaths,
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
  let whiteboards: WhiteboardDetail[] = [];
  try {
    const listed = listWhiteboards(ctx).boards;
    if (listed.length > 0) {
      whiteboards = listed.map((b) => getWhiteboard(ctx, b.id));
    }
  } catch {
    whiteboards = [];
  }
  return syncVaultPushData(
    ctx,
    {
      topics: listTopics(ctx, linkIndex),
      extracts: listExtracts(ctx),
      notes: listNotes(ctx, linkIndex),
      cards,
      vocab: listVocabWords(ctx, null),
      ...(whiteboards.length > 0 ? { whiteboards } : {}),
    },
    extraRemoveRelPaths,
  );
}

interface ParsedVaultClozeCard {
  syncKey: string;
  clozeIndex: number;
  front: string;
  back: string;
  sectionHeading: string | null;
}

interface ExistingVaultClozeRow {
  id: string;
  topic_id: string | null;
  sync_key: string | null;
  front: string;
  back: string;
  context_breadcrumb: string | null;
}

export function parseTopicVaultClozeCards(topicId: string, body: string): ParsedVaultClozeCard[] {
  const results: ParsedVaultClozeCard[] = [];
  const lines = body.split(/\r?\n/);
  const seenFeatureCounts = new Map<string, number>();
  let inCodeFence = false;
  let currentHeading: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;

    if (/^#{1,6}\s+/.test(trimmed)) {
      currentHeading = trimmed.replace(/^#{1,6}\s+/, '').trim().slice(0, 64) || null;
      continue;
    }

    const stripped = trimmed
      .replace(/^(?:>\s*)+/, '')
      .replace(/^(?:[-*+]|\d+\.)\s+/, '')
      .trim();
    if (!stripped || !stripped.includes('{{')) continue;

    const codeSpans: string[] = [];
    const masked = stripped.replace(/`[^`]*`/g, (match) => {
      const token = `\u0000CODE_${codeSpans.length}\u0000`;
      codeSpans.push(match);
      return token;
    });
    const clozes = parseClozeCards(masked);
    if (clozes.length === 0) continue;

    const restoreCode = (text: string): string =>
      codeSpans.length === 0
        ? text
        : text.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '');

    for (const c of clozes) {
      const front = restoreCode(c.normalizedTemplate).trim();
      const back = restoreCode(c.plainAnswer).trim();
      if (!front || !back) continue;

      const normAnswer = back.replace(/\s+/g, ' ').toLowerCase();
      const baseFeature = `c${c.clozeIndex}:${normAnswer}`;
      const occ = seenFeatureCounts.get(baseFeature) ?? 0;
      seenFeatureCounts.set(baseFeature, occ + 1);
      const feature = occ === 0 ? baseFeature : `${baseFeature}#${occ}`;
      const syncKey = `vault-cloze:${topicId}:${sha1Hex(feature).slice(0, 16)}`;

      results.push({
        syncKey,
        clozeIndex: c.clozeIndex,
        front,
        back,
        sectionHeading: currentHeading,
      });
    }
  }

  return results;
}

function syncTopicVaultClozeCards(ctx: StoreContext, topic: Topic): RwkvCardMeta[] {
  if (topic.is_folder) return [];
  const specs = parseTopicVaultClozeCards(topic.id, topic.body);
  if (specs.length === 0) return [];

  const topicTrail = buildTopicBreadcrumb(ctx, topic.id) ?? topic.title;
  const now = Date.now();
  const regs: RwkvCardMeta[] = [];
  let mutated = false;

  ctx.inTransaction(() => {
    const existingRows = ctx.queryAll<ExistingVaultClozeRow>(
      'SELECT id, topic_id, sync_key, front, back, context_breadcrumb FROM cards WHERE topic_id = ? AND sync_key IS NOT NULL',
      topic.id,
    );
    const existingByKey = new Map<string, ExistingVaultClozeRow>();
    for (const row of existingRows) {
      if (row.sync_key) existingByKey.set(String(row.sync_key), row);
    }

    const findByGlobalKey = ctx.stmt(
      'SELECT id, topic_id, sync_key, front, back, context_breadcrumb FROM cards WHERE sync_key = ?',
    );
    const updateExisting = ctx.stmt(
      'UPDATE cards SET front = ?, back = ?, context_breadcrumb = ? WHERE id = ?',
    );
    const reattachExisting = ctx.stmt(
      'UPDATE cards SET topic_id = ?, numeric_deck_id = ?, front = ?, back = ?, context_breadcrumb = ? WHERE id = ?',
    );
    const insertCard = ctx.stmt(
      `INSERT INTO cards (
        id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
        kind, cloze_index, sync_key, front, back, context_breadcrumb,
        state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
        last_review_at, suspended, created_at
      ) VALUES (?, ?, ?, NULL, NULL, NULL, ?, 'cloze', ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
    );

    for (const spec of specs) {
      const fullBreadcrumb = spec.sectionHeading ? `${topicTrail} ▸ ${spec.sectionHeading}` : topicTrail;
      const found = existingByKey.get(spec.syncKey);
      if (found) {
        const curBreadcrumb = found.context_breadcrumb == null ? null : String(found.context_breadcrumb);
        if (String(found.front) !== spec.front || String(found.back) !== spec.back || curBreadcrumb !== fullBreadcrumb) {
          updateExisting.run(spec.front, spec.back, fullBreadcrumb, String(found.id));
        }
        continue;
      }

      const detached = findByGlobalKey.get(spec.syncKey) as ExistingVaultClozeRow | undefined;
      if (detached) {
        if (detached.topic_id === null) {
          reattachExisting.run(topic.id, topic.numeric_deck_id, spec.front, spec.back, fullBreadcrumb, String(detached.id));
        }
        continue;
      }

      const cardId = uid('crd');
      const numericId = ctx.nextSeq('card', 101);
      insertCard.run(
        cardId,
        numericId,
        topic.id,
        topic.numeric_deck_id,
        spec.clozeIndex,
        spec.syncKey,
        spec.front,
        spec.back,
        fullBreadcrumb,
        now,
        now,
      );
      regs.push({
        card_id: numericId,
        note_id: null,
        deck_id: topic.numeric_deck_id,
        preset_id: DEFAULT_PRESET_ID,
        card_creation_ms: creationMsForCardRow(ctx, {
          numeric_id: numericId,
          numeric_note_id: null,
          created_at: now,
        }),
      });
      mutated = true;
    }
  });

  if (mutated) {
    ctx.bumpPredictionEpoch();
  }
  return regs;
}

export async function syncVaultNow(
  ctx: StoreContext,
  opts?: { pullExternal?: boolean },
): Promise<VaultSyncResult> {
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  let pulledUpdates = 0;
  let pulledCreated = 0;
  const uncanonicalPaths: string[] = [];
  const newVaultCardRegs: RwkvCardMeta[] = [];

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
        const rawFrontmatterId = extractFrontmatterId(rawDisk);
        const safeFrontmatterId = sanitizeDeterministicVaultId(rawFrontmatterId);
        const safeManifestId = sanitizeDeterministicVaultId(mEntry?.id);
        const candidateId = safeFrontmatterId ?? safeManifestId ?? '';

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
            const updated = updateTopic(ctx, existing.id, {
              title: parsed.title,
              body: parsed.body,
              ...(parsed.meta.reference !== undefined ? { reference: parsed.meta.reference } : {}),
              ...(prio !== undefined && Number.isFinite(prio) ? { priority: prio } : {}),
              ...(status ? { status } : {}),
            });
            newVaultCardRegs.push(...syncTopicVaultClozeCards(ctx, updated));
            pulledUpdates++;
          } else {
            const parts = relPath.split('/');
            const parentId = relPath.startsWith('reading/') && parts.length > 2 ? ensureFolders(parts.slice(1, -1)) : null;
            const deterministicId = safeFrontmatterId && !claimedIds.has(safeFrontmatterId) ? safeFrontmatterId : undefined;
            const created = createTopic(ctx, {
              ...(deterministicId ? { id: deterministicId } : {}),
              title: parsed.title,
              body: parsed.body,
              reference: parsed.meta.reference,
              source_kind: 'vault',
              source_path: relPath,
              parent_id: parentId,
              priority: prio !== undefined && Number.isFinite(prio) ? prio : 75,
            });
            newVaultCardRegs.push(...syncTopicVaultClozeCards(ctx, created));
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

  if (newVaultCardRegs.length > 0) {
    await ctx.engine.registerCards(newVaultCardRegs);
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

export function exportWhiteboardsToVault(
  ctx: StoreContext,
  boards?: WhiteboardDetail[],
): { writtenFiles: number; canvasPaths: string[] } {
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  const details =
    boards ??
    listWhiteboards(ctx).boards.map((summary) => getWhiteboard(ctx, summary.id));
  if (details.length === 0) return { writtenFiles: 0, canvasPaths: [] };

  fs.mkdirSync(path.join(ctx.vaultDir, VAULT_WHITEBOARDS_DIR), { recursive: true });
  const usedLower = new Set<string>();
  const counters = new Map<string, number>();
  const canvasPaths: string[] = [];
  let writtenFiles = 0;

  const sorted = details
    .slice()
    .sort((a, b) => a.board.created_at - b.board.created_at || a.board.id.localeCompare(b.board.id));
  for (const wb of sorted) {
    const rel = claimUniquePath(
      VAULT_WHITEBOARDS_DIR,
      sanitizeVaultSegment(wb.board.title, 'Whiteboard'),
      '.canvas',
      usedLower,
      counters,
    );
    const res = writeVaultTextIfChanged(
      path.join(ctx.vaultDir, rel),
      formatWhiteboardCanvasContent(wb),
      ctx.vaultCache,
    );
    if (res.wrote) writtenFiles++;
    canvasPaths.push(rel);
  }
  return { writtenFiles, canvasPaths };
}

export function readVaultWhiteboards(vaultDir: string): WhiteboardDetail[] {
  const relPaths = walkVaultCanvasFiles(vaultDir);
  const boards: WhiteboardDetail[] = [];
  for (const rel of relPaths) {
    try {
      const raw = fs.readFileSync(path.join(vaultDir, rel), 'utf8');
      const fallbackId = path.posix.basename(rel, '.canvas');
      boards.push(parseWhiteboardCanvasContent(raw, fallbackId));
    } catch {
      // Skip malformed external canvas files cleanly
    }
  }
  return boards;
}
