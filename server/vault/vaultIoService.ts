import path from 'node:path';
import { clampPriority } from '../../shared/constants.ts';
import { parseMarkdownImport, plainText } from '../../shared/parser.ts';
import type {
  ChapterImportResult,
  ChapterPlanPayload,
  SourceKind,
  VaultImportedEntity,
  VaultImportItemInput,
  VaultImportResult,
  VaultImportTarget,
  VaultTextCaptureInput,
  VaultTextCaptureResult,
} from '../../shared/types.ts';
import { saveAsset, sniffImageType } from '../assets.ts';
import { planChapters } from '../chapters.ts';
import type { StoreContext } from '../db/context.ts';
import type { IdRow } from '../db/rows.ts';
import { createNote } from '../domains/notesService.ts';
import { createTopic, listTopics } from '../domains/topicsService.ts';
import { assertNonEmptyString, NotFoundError, ValidationError } from '../errors.ts';
import { cleanImportedTitle, csvOrTsvToMarkdown, htmlToCleanMarkdown, jsonToMarkdown } from './clipperAndConverters.ts';
import { archiveSourceFile, exportAnkiTsv, exportTopicMarkdown, exportVaultZipBuffer, importVaultUrl } from './vaultClipAndExport.ts';
import { appendVaultLog, summarizeOneLine } from './vaultIndexes.ts';
import { stripVaultMirrorDecorations } from './vaultFormat.ts';
import { ensureVaultDirs, sanitizeVaultSegment, syncVaultPush } from './vaultSync.ts';
import { extractZipArchive } from './zipArchive.ts';

export { exportAnkiTsv, exportTopicMarkdown, exportVaultZipBuffer, importVaultUrl };

const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const DOC_EXT_RE = /\.(md|markdown|txt|html|htm|csv|tsv|json)$/i;
const EXTERNAL_HREF_RE = /^(https?:|data:|assets\/|cas:\/\/|#)/i;

function decodeBase64File(raw: string, filename: string): Buffer {
  if (typeof raw !== 'string') throw new ValidationError(`文件内容缺失: ${filename}`);
  const stripped = raw.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (stripped.length === 0) return Buffer.alloc(0);
  if (stripped.length > MAX_IMPORT_BYTES * 1.4 || stripped.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) {
    throw new ValidationError(`无效或过大的 Base64 文件内容: ${filename}`);
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length > MAX_IMPORT_BYTES) throw new ValidationError(`文件超过安全上限: ${filename}`);
  return buf;
}

function safeDecodeUri(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function sanitizeImportSegments(rawPath: string): string[] {
  return rawPath.replace(/\0/g, '').replace(/\\/g, '/').split('/').map((s) => s.trim()).filter((s) => s.length > 0 && s !== '.' && s !== '..');
}

function rewriteRelativeImageLinks(markdown: string, entryDirPosix: string, assetMap: ReadonlyMap<string, string>): string {
  if (assetMap.size === 0) return markdown;
  const baseDir = sanitizeImportSegments(entryDirPosix).join('/');
  return markdown.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt: string, rawHref: string) => {
    const href = rawHref.trim().replace(/^<|>$/g, '').split(/\s+/)[0] ?? '';
    if (!href || EXTERNAL_HREF_RE.test(href)) return full;
    const cleanHref = href.split(/[?#]/)[0] ?? '';
    if (!cleanHref) return full;
    const decoded = safeDecodeUri(cleanHref).replace(/\\/g, '/').replace(/^\.\//, '');
    const joined = baseDir ? path.posix.normalize(`${baseDir}/${decoded}`) : path.posix.normalize(decoded);
    if (joined === '..' || joined.startsWith('../')) return full;
    const mapped = assetMap.get(joined) ?? assetMap.get(joined.toLowerCase()) ?? assetMap.get(`basename:${path.posix.basename(decoded).toLowerCase()}`);
    return mapped ? `![${alt}](${mapped})` : full;
  });
}

function convertImportedDocBuffer(
  vaultDir: string,
  baseFilename: string,
  buf: Buffer,
  entryDirPosix: string,
  assetMap: ReadonlyMap<string, string>,
): { title: string; body: string; reference: string; sourcePath: string | null; sourceKind: SourceKind; archived: boolean } {
  const ext = path.posix.extname(baseFilename).toLowerCase();
  const fallbackTitle = cleanImportedTitle(baseFilename);
  const utf8 = buf.toString('utf8');

  if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    const parsed = parseMarkdownImport(rewriteRelativeImageLinks(stripVaultMirrorDecorations(utf8), entryDirPosix, assetMap), fallbackTitle);
    return { title: cleanImportedTitle(parsed.title) || fallbackTitle, body: parsed.body, reference: parsed.reference, sourcePath: null, sourceKind: ext === '.txt' ? 'file' : 'markdown', archived: false };
  }
  if (ext === '.html' || ext === '.htm') {
    const sourcePath = archiveSourceFile(vaultDir, 'uploads', baseFilename, 'html', buf);
    const conv = htmlToCleanMarkdown(utf8);
    return { title: (conv.title ? cleanImportedTitle(conv.title) : '') || fallbackTitle, body: rewriteRelativeImageLinks(conv.markdown, entryDirPosix, assetMap), reference: [conv.author, conv.siteName].filter(Boolean).join(' · '), sourcePath, sourceKind: 'file', archived: true };
  }
  if (ext === '.csv' || ext === '.tsv') {
    const sourcePath = archiveSourceFile(vaultDir, 'uploads', baseFilename, ext.slice(1), buf);
    const conv = csvOrTsvToMarkdown(utf8, fallbackTitle, ext === '.tsv');
    return { title: conv.title || fallbackTitle, body: conv.body, reference: '', sourcePath, sourceKind: 'file', archived: true };
  }
  if (ext === '.json') {
    const sourcePath = archiveSourceFile(vaultDir, 'uploads', baseFilename, 'json', buf);
    const conv = jsonToMarkdown(utf8, fallbackTitle);
    return { title: conv.title || fallbackTitle, body: conv.body, reference: '', sourcePath, sourceKind: 'file', archived: true };
  }
  throw new ValidationError(`不支持导入该文件格式: ${baseFilename}`);
}

const resolveVaultPath = (pathMap: ReadonlyMap<string, string>, id: string, dir: string, title: string): string =>
  pathMap.get(id) ?? `${dir}/${sanitizeVaultSegment(title)}.md`;

function rechunkVolumeChapters(content: string, maxChars: number): Array<{ title: string; chars: number; headingLevel: number; body: string }> {
  const paras = content.split(/\r?\n\s*\r?\n+/).map((p) => p.trim()).filter(Boolean);
  const out: Array<{ title: string; chars: number; headingLevel: number; body: string }> = [];
  let buf: string[] = [];
  let bufChars = 0;
  const flush = () => {
    if (buf.length === 0) return;
    const body = buf.join('\n\n');
    const firstLine = body.split('\n').find((l) => l.trim().length > 0) ?? '';
    const cleaned = firstLine.replace(/^ {0,3}#{1,6}\s*/, '').trim();
    out.push({ title: cleaned.length > 0 && cleaned.length <= 60 ? cleaned : `片段 ${out.length + 1}`, chars: body.replace(/\s/g, '').length, headingLevel: 0, body });
    buf = [];
    bufChars = 0;
  };
  for (const p of paras) {
    const pChars = p.replace(/\s/g, '').length;
    if (buf.length > 0 && bufChars + pChars > maxChars) flush();
    buf.push(p);
    bufChars += pChars;
  }
  flush();
  return out;
}

export async function importVaultFiles(
  ctx: StoreContext,
  input: { parent_id?: string | null; target?: VaultImportTarget; priority?: number; items: VaultImportItemInput[] },
): Promise<VaultImportResult> {
  if (!Array.isArray(input.items) || input.items.length === 0) throw new ValidationError('请至少提供一个待导入文件');
  ensureVaultDirs(ctx.vaultDir);

  const createdTopicsRaw: Array<{ id: string; title: string }> = [];
  const createdNotesRaw: Array<{ id: string; title: string }> = [];
  let savedAssets = 0;
  let savedSources = 0;
  let autoCards = 0;

  const folderCache = new Map<string, string>();
  for (const t of listTopics(ctx)) {
    if (t.is_folder) folderCache.set(`${t.parent_id ?? 'root'}::${sanitizeVaultSegment(t.title).toLowerCase()}`, t.id);
  }
  const ensureSubfolders = (baseParentId: string | null, segments: string[]): string | null => {
    let cur = baseParentId;
    for (const rawSeg of segments) {
      const cleanSeg = cleanImportedTitle(rawSeg);
      const key = `${cur ?? 'root'}::${sanitizeVaultSegment(cleanSeg).toLowerCase()}`;
      let fid = folderCache.get(key);
      if (!fid) {
        fid = createTopic(ctx, { title: cleanSeg, body: '', source_kind: 'folder', parent_id: cur, is_folder: true }).id;
        folderCache.set(key, fid);
      }
      cur = fid;
    }
    return cur;
  };

  const registerImageAsset = (relKey: string, buf: Buffer, map: Map<string, string>) => {
    const saved = saveAsset(ctx.assetsDir, buf);
    savedAssets++;
    const norm = sanitizeImportSegments(relKey).join('/');
    if (!norm) return;
    map.set(norm, saved.rel_path);
    map.set(norm.toLowerCase(), saved.rel_path);
    map.set(`basename:${path.posix.basename(norm).toLowerCase()}`, saved.rel_path);
  };

  const importDocBuffer = async (baseFilename: string, buf: Buffer, folderSegments: string[], entryDirPosix: string, assetMap: ReadonlyMap<string, string>) => {
    const doc = convertImportedDocBuffer(ctx.vaultDir, baseFilename, buf, entryDirPosix, assetMap);
    if (doc.archived) savedSources++;
    if (input.target === 'note') {
      const res = await createNote(ctx, { title: doc.title, body: doc.body });
      autoCards += res.synced_cards.length;
      createdNotesRaw.push({ id: res.note.id, title: res.note.title });
      return;
    }
    const baseParent = input.target === 'inbox' ? null : (input.parent_id ?? null);
    const parentId = folderSegments.length > 0 ? ensureSubfolders(baseParent, folderSegments) : baseParent;
    const topic = createTopic(ctx, {
      title: doc.title,
      body: doc.body,
      reference: doc.reference,
      source_kind: input.target === 'inbox' && parentId === null ? 'paste' : doc.sourceKind,
      source_path: doc.sourcePath,
      parent_id: parentId,
      priority: input.priority ?? 75,
    });
    createdTopicsRaw.push({ id: topic.id, title: topic.title });
  };

  ctx.isPullingVault = true;
  try {
    const decoded = input.items.map((item) => ({
      filename: assertNonEmptyString(item.filename, '文件名').replace(/\0/g, '').replace(/\\/g, '/').split('/').pop()!,
      buf: decodeBase64File(item.content_base64, item.filename),
    }));
    const batchAssetMap = new Map<string, string>();
    const docQueue: Array<{ filename: string; buf: Buffer }> = [];

    for (const item of decoded) {
      const ext = path.posix.extname(item.filename).toLowerCase();
      if (ext === '.zip') {
        const zipAssetMap = new Map<string, string>();
        const zipDocs: Array<{ entryPath: string; data: Buffer }> = [];
        for (const entry of extractZipArchive(item.buf)) {
          if (sniffImageType(entry.data)) registerImageAsset(entry.path, entry.data, zipAssetMap);
          else if (DOC_EXT_RE.test(path.posix.extname(entry.path).toLowerCase())) zipDocs.push({ entryPath: entry.path, data: entry.data });
        }
        for (const doc of zipDocs) {
          const segments = sanitizeImportSegments(path.posix.dirname(doc.entryPath));
          await importDocBuffer(path.posix.basename(doc.entryPath), doc.data, segments, segments.length > 0 ? segments.join('/') : '.', zipAssetMap);
        }
      } else if (!DOC_EXT_RE.test(ext) && sniffImageType(item.buf)) {
        registerImageAsset(item.filename, item.buf, batchAssetMap);
      } else {
        docQueue.push(item);
      }
    }
    for (const doc of docQueue) await importDocBuffer(doc.filename, doc.buf, [], '.', batchAssetMap);
  } finally {
    ctx.isPullingVault = false;
  }

  const syncRes = syncVaultPush(ctx);
  const created_topics: VaultImportedEntity[] = createdTopicsRaw.map((t) => ({ id: t.id, title: t.title, vault_path: resolveVaultPath(syncRes.topicPaths, t.id, 'reading', t.title) }));
  const created_notes: VaultImportedEntity[] = createdNotesRaw.map((n) => ({ id: n.id, title: n.title, vault_path: resolveVaultPath(syncRes.notePaths, n.id, 'notes', n.title) }));
  const importedEntities = [...created_topics, ...created_notes];
  const logTitle = importedEntities.length === 1 ? importedEntities[0]!.title : input.items.length === 1 ? input.items[0]!.filename : `批量导入 ${input.items.length} 个文件`;
  appendVaultLog(ctx.vaultDir, 'ingest', logTitle, [
    `新增阅读主题 ${created_topics.length} 篇 · 原子笔记 ${created_notes.length} 篇 · 自动卡片 ${autoCards} 张`,
    ...(importedEntities.length > 0
      ? [`落盘路径: ${importedEntities.slice(0, 3).map((e) => `\`${e.vault_path}\``).join(', ')}`]
      : [`保存媒体资产 ${savedAssets} 个 · 原始归档 ${savedSources} 份`]),
  ]);
  return { created_topics, created_notes, saved_assets: savedAssets, saved_sources: savedSources, auto_cards: autoCards };
}

export async function importVaultText(ctx: StoreContext, input: VaultTextCaptureInput): Promise<VaultTextCaptureResult> {
  const rawText = assertNonEmptyString(input.text, '文本内容');
  const parsed = parseMarkdownImport(rawText, '');
  let title = input.title?.trim() || parsed.title.trim();
  const body = parsed.title && !input.title?.trim() ? parsed.body || rawText.trim() : rawText.trim();
  if (!title) {
    const firstLine = body.split(/\r?\n/).map((l) => plainText(l.replace(/^[-*+>#\d.\s]+/, '')).trim()).find((l) => l.length > 0) ?? '速记摘录';
    title = firstLine.slice(0, 42);
  }
  if (input.target === 'note') {
    const tags = Array.isArray(input.tags) ? input.tags.map((t) => t.trim()).filter(Boolean).join(', ') : '';
    const res = await createNote(ctx, { title, body, tags });
    const vaultPath = resolveVaultPath(syncVaultPush(ctx).notePaths, res.note.id, 'notes', res.note.title);
    appendVaultLog(ctx.vaultDir, 'capture', res.note.title, [`落盘路径: \`${vaultPath}\` (原子笔记)`, `自动生成记忆卡: ${res.synced_cards.length} 张`]);
    return { kind: 'note', id: res.note.id, title: res.note.title, vault_path: vaultPath, auto_cards: res.synced_cards.length };
  }
  const parentId = input.target === 'inbox' ? null : (input.parent_id ?? null);
  const topic = createTopic(ctx, { title, body, reference: parsed.reference, source_kind: 'paste', parent_id: parentId, priority: input.priority ?? 75 });
  const vaultPath = resolveVaultPath(syncVaultPush(ctx).topicPaths, topic.id, parentId ? 'reading' : 'inbox', topic.title);
  appendVaultLog(ctx.vaultDir, 'capture', topic.title, [`落盘路径: \`${vaultPath}\``, `文本采集 ${body.length} 字 · 优先级 P${topic.priority}`]);
  return { kind: 'topic', id: topic.id, title: topic.title, vault_path: vaultPath, auto_cards: 0 };
}

export function planVaultChapters(input: { title?: string; content: string; target_chars?: number }): ChapterPlanPayload {
  const content = assertNonEmptyString(input.content, '文档内容');
  const plan = planChapters(content);
  const bookTitle = input.title?.trim() || plan.bookTitle?.trim() || '未命名书籍';
  let rawChapters = plan.chapters.map((ch) => ({ title: ch.title, chars: ch.chars, headingLevel: ch.level, body: ch.body }));
  if (typeof input.target_chars === 'number' && Number.isFinite(input.target_chars) && input.target_chars >= 200 && plan.strategy === 'volume') {
    const rechunked = rechunkVolumeChapters(content, Math.round(input.target_chars));
    if (rechunked.length > 0) rawChapters = rechunked;
  }
  const chapters = rawChapters.map((ch, index) => ({ index, title: ch.title, chars: ch.chars, headingLevel: ch.headingLevel, preview: summarizeOneLine(ch.body, 140), body: ch.body }));
  return { book_title: bookTitle, strategy: plan.strategy, total_chars: chapters.reduce((acc, ch) => acc + ch.chars, 0), chapters };
}

export function importVaultChapters(
  ctx: StoreContext,
  input: { book_title: string; parent_id?: string | null; priority?: number; chapters: Array<{ title: string; body: string }> },
): ChapterImportResult {
  const bookTitle = assertNonEmptyString(input.book_title, '书名');
  if (!Array.isArray(input.chapters) || input.chapters.length === 0) throw new ValidationError('chapters 必须是非空数组');
  const sanitizedChapters = input.chapters.map((ch, idx) => {
    if (!ch || typeof ch !== 'object') throw new ValidationError(`第 ${idx + 1} 章格式无效`);
    return { title: typeof ch.title === 'string' && ch.title.trim() ? ch.title.trim() : `第 ${idx + 1} 章`, body: typeof ch.body === 'string' ? ch.body : '' };
  });
  const parentId = input.parent_id ?? null;
  if (parentId !== null && !ctx.queryGet<IdRow>('SELECT id FROM topics WHERE id = ?', parentId)) {
    throw new NotFoundError(`父主题不存在: ${parentId}`);
  }
  const priority = clampPriority(input.priority ?? 75, 75);
  const result = ctx.inTransaction(() => {
    const folder = createTopic(ctx, { title: bookTitle, body: '', source_kind: 'markdown', parent_id: parentId, priority, is_folder: true });
    const createdTopics = sanitizedChapters.map((ch, idx) => {
      const topic = createTopic(ctx, { title: ch.title, body: ch.body, source_kind: 'markdown', parent_id: folder.id, priority, tree_order: idx + 1 });
      return { id: topic.id, title: topic.title };
    });
    return { folder_id: folder.id, folder_title: folder.title, created_topics: createdTopics, total_chapters: createdTopics.length };
  });
  ctx.scheduleVaultSync();
  appendVaultLog(ctx.vaultDir, 'ingest', `分章导入: ${result.folder_title}`, [`创建书籍目录「${result.folder_title}」及 ${result.total_chapters} 篇有序章节`]);
  return result;
}
