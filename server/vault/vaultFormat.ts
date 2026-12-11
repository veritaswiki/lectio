import fs from 'node:fs';
import path from 'node:path';
import { jsonCanvasToWhiteboard, whiteboardToJsonCanvas } from '../../shared/jsonCanvas.ts';
import type { AtomicNote, Extract, Topic, WhiteboardDetail } from '../../shared/types.ts';
import { collectLocalAssetNames, isSafeAssetName, rewriteMirrorImageRefs } from '../assets.ts';

export const VAULT_SUBDIRS = ['inbox', 'reading', 'notes', 'raw/clippings', 'raw/uploads', 'assets'] as const;
export const VAULT_STATE_FILENAME = '.vault-state.json';
export const VAULT_WHITEBOARDS_DIR = 'Whiteboards';

const EXTRACTS_BLOCK_RE = /\n*<!-- symbiote:extracts:start -->[\s\S]*?<!-- symbiote:extracts:end -->\s*/g;
const REL_ASSET_BACK_RE = /\]\((?:\.\.\/|\.\/){1,16}assets\/([^)\s/\\]+)\)/g;
const FRONTMATTER_RE = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n+|$)/;
const DETERMINISTIC_VAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;
const RESERVED_YAML_ID_LITERALS = new Set(['null', 'undefined', 'true', 'false', 'nan', 'infinity']);
const FORBIDDEN_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LEGACY_OBSOLETE_FILES = ['INDEX.md', 'llms.txt'] as const;
const LEGACY_MANIFEST_PREFIXES: readonly [RegExp, string][] = [
  [/^00-Inbox\//, 'inbox/'], [/^Reading\//, 'reading/'], [/^Notes\//, 'notes/'],
];
const LEGACY_DIR_MOVES: readonly [string, readonly [string, string][]][] = [
  ['Sources', [['Sources/clippings', 'raw/clippings'], ['Sources/uploads', 'raw/uploads']]],
  ['00-Inbox', [['00-Inbox', 'inbox']]],
];
const LEGACY_CASE_DIRS: readonly [string, string][] = [['Reading', 'reading'], ['Notes', 'notes']];

function normalizeDiskText(raw: string, stripNul = false): string {
  const cleaned = stripNul ? raw.replace(/\0/g, '') : raw;
  return cleaned.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function prepareMirrorBody(body: string, relPath?: string, referencedAssets?: Set<string>): { vaultFolder: string; body: string } {
  const rawBody = body.trim();
  if (referencedAssets) {
    for (const name of collectLocalAssetNames(rawBody)) referencedAssets.add(name);
  }
  const vaultFolder = relPath ? path.posix.dirname(relPath) : 'reading';
  if (!relPath) return { vaultFolder, body: rawBody };
  return { vaultFolder, body: rewriteMirrorImageRefs(rawBody, `${path.posix.relative(vaultFolder, 'assets')}/`) };
}

function renderMarkdownDoc(frontmatter: string[], title: string, body: string): string[] {
  return ['---', ...frontmatter, '---', '', `# ${title}`, '', body, ''];
}

export function stripVaultMirrorDecorations(raw: string): string {
  return raw.replace(EXTRACTS_BLOCK_RE, '\n').replace(REL_ASSET_BACK_RE, '](assets/$1)');
}

export function isPathInsideRoot(rootReal: string, targetReal: string): boolean {
  if (!rootReal || !targetReal || rootReal.includes('\0') || targetReal.includes('\0')) return false;
  const rel = path.relative(path.resolve(rootReal), path.resolve(targetReal));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function resolveInsideRoot(rootReal: string, candidate: string): string | null {
  try {
    if (fs.lstatSync(candidate).isSymbolicLink()) return null;
    const real = fs.realpathSync(candidate);
    return isPathInsideRoot(rootReal, real) ? real : null;
  } catch {
    return null;
  }
}

function lstatExists(target: string): boolean {
  try { fs.lstatSync(target); return true; } catch { return false; }
}

function moveDirContents(vaultReal: string, srcDir: string, dstDir: string): void {
  const srcReal = resolveInsideRoot(vaultReal, srcDir);
  if (!srcReal) return;
  try { if (!fs.lstatSync(srcReal).isDirectory()) return; } catch { return; }
  if (lstatExists(dstDir) && !resolveInsideRoot(vaultReal, dstDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  const dstReal = resolveInsideRoot(vaultReal, dstDir);
  if (!dstReal) return;
  for (const item of fs.readdirSync(srcReal, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const srcPath = path.join(srcReal, item.name);
    const dstPath = path.join(dstReal, item.name);
    if (item.isDirectory()) {
      moveDirContents(vaultReal, srcPath, dstPath);
    } else if (item.isFile() && !lstatExists(dstPath)) {
      try { fs.renameSync(srcPath, dstPath); } catch {
        try { fs.copyFileSync(srcPath, dstPath); fs.unlinkSync(srcPath); } catch {}
      }
    }
  }
}

function migrateCaseDir(vaultDir: string, vaultReal: string, entries: Set<string>, oldName: string, newName: string): void {
  const oldPath = path.join(vaultDir, oldName);
  if (!resolveInsideRoot(vaultReal, oldPath)) return;
  const newPath = path.join(vaultDir, newName);
  if (entries.has(newName)) {
    moveDirContents(vaultReal, oldPath, newPath);
    fs.rmSync(oldPath, { recursive: true, force: true });
    return;
  }
  const tmpPath = path.join(vaultDir, `${oldName}.__mig`);
  fs.rmSync(tmpPath, { recursive: true, force: true });
  fs.renameSync(oldPath, tmpPath);
  fs.renameSync(tmpPath, newPath);
}

function migrateLegacyManifest(vaultDir: string, vaultReal: string, entries: Set<string>): void {
  if (entries.has(VAULT_STATE_FILENAME)) return;
  const oldManifest = path.join(vaultDir, '.symbiote', 'manifest.json');
  const manifestReal = resolveInsideRoot(vaultReal, oldManifest);
  if (!manifestReal) return;
  const statePath = path.join(vaultDir, VAULT_STATE_FILENAME);
  if (lstatExists(statePath)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(manifestReal, 'utf8')) as { entries?: Record<string, unknown> };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) return;
    const remapped = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw.entries)) {
      const nextKey = LEGACY_MANIFEST_PREFIXES.reduce((acc, [re, rep]) => acc.replace(re, rep), k);
      if (!FORBIDDEN_META_KEYS.has(nextKey) && !nextKey.includes('..') && !nextKey.includes('\0') && !nextKey.startsWith('/')) {
        remapped[nextKey] = v;
      }
    }
    fs.writeFileSync(statePath, JSON.stringify({ version: 1, entries: remapped }, null, 2), 'utf8');
  } catch {}
}

export function migrateLegacyVaultLayout(vaultDir: string): boolean {
  if (!fs.existsSync(vaultDir)) return false;
  let vaultReal: string;
  try { vaultReal = fs.realpathSync(vaultDir); } catch { return false; }
  const entries = new Set(fs.readdirSync(vaultDir));
  let migrated = false;
  const rmEntry = (name: string, recursive: boolean) => {
    fs.rmSync(path.join(vaultDir, name), { recursive, force: true });
    migrated = true;
  };
  if (entries.has('.symbiote')) {
    migrateLegacyManifest(vaultDir, vaultReal, entries);
    rmEntry('.symbiote', true);
  }
  for (const obsolete of LEGACY_OBSOLETE_FILES) {
    if (entries.has(obsolete)) rmEntry(obsolete, false);
  }
  for (const [legacyRoot, pairs] of LEGACY_DIR_MOVES) {
    if (!entries.has(legacyRoot)) continue;
    if (resolveInsideRoot(vaultReal, path.join(vaultDir, legacyRoot))) {
      for (const [src, dst] of pairs) moveDirContents(vaultReal, path.join(vaultDir, src), path.join(vaultDir, dst));
    }
    rmEntry(legacyRoot, true);
  }
  for (const [oldName, newName] of LEGACY_CASE_DIRS) {
    if (!entries.has(oldName)) continue;
    migrateCaseDir(vaultDir, vaultReal, entries, oldName, newName);
    migrated = true;
  }
  return migrated;
}

export function sanitizeVaultSegment(raw: string, fallback = 'Untitled'): string {
  let cleaned = raw.slice(0, 512).replace(/[/\\:*?"<>|\x00-\x1f\x7f]+/g, '-').replace(/\s+/g, ' ').replace(/^\.+/, '').slice(0, 96);
  let end = cleaned.length;
  while (end > 0 && (cleaned[end - 1] === '.' || cleaned[end - 1] === ' ')) end -= 1;
  cleaned = cleaned.slice(0, end).trim();
  return cleaned || fallback;
}

export function claimUniquePath(
  dirPosix: string,
  baseName: string,
  ext: string,
  usedLower: Set<string>,
  counters: Map<string, number>,
): string {
  const reserve = (key: string) => {
    if (usedLower.has(key)) return false;
    usedLower.add(key);
    counters.set(key, 2);
    return true;
  };
  if (ext.toLowerCase() === '.md') reserve((dirPosix ? `${dirPosix}/_overview.md` : '_overview.md').toLowerCase());
  const prefix = dirPosix ? `${dirPosix}/${baseName}` : baseName;
  const first = `${prefix}${ext}`;
  const key = first.toLowerCase();
  if (reserve(key)) return first;
  const rawCount = counters.get(key);
  let n = typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 2 ? Math.floor(rawCount) : 2;
  while (usedLower.has(`${prefix} (${n})${ext}`.toLowerCase())) n++;
  const chosen = `${prefix} (${n})${ext}`;
  usedLower.add(chosen.toLowerCase());
  counters.set(key, n + 1);
  return chosen;
}

export function ensureVaultDirs(vaultDir: string): boolean {
  fs.mkdirSync(vaultDir, { recursive: true });
  const migrated = migrateLegacyVaultLayout(vaultDir);
  for (const sub of VAULT_SUBDIRS) fs.mkdirSync(path.join(vaultDir, sub), { recursive: true });
  return migrated;
}

export function formatTopicMarkdownContent(t: Topic, tExtracts: Extract[], relPath?: string, referencedAssets?: Set<string>): string {
  const { vaultFolder, body } = prepareMirrorBody(t.body, relPath, referencedAssets);
  const lines = renderMarkdownDoc([
    `id: ${JSON.stringify(t.id)}`,
    'type: "topic"',
    `title: ${JSON.stringify(t.title)}`,
    `vault_folder: ${JSON.stringify(vaultFolder)}`,
    `source_kind: ${JSON.stringify(t.source_kind)}`,
    ...(t.source_path ? [`source_path: ${JSON.stringify(t.source_path)}`] : []),
    ...(t.reference ? [`reference: ${JSON.stringify(t.reference)}`] : []),
    `priority: ${t.priority}`,
    `status: ${JSON.stringify(t.status)}`,
    `extract_count: ${tExtracts.length}`,
    `card_count: ${t.card_count}`,
    `updated_at: "${new Date(t.updated_at).toISOString()}"`,
  ], t.title, body);
  if (tExtracts.length > 0) {
    lines.push('<!-- symbiote:extracts:start -->', '---', '', '## 渐进摘录与批注', '');
    for (const ex of tExtracts) {
      lines.push(`- ${ex.text.replace(/\r?\n+/g, ' ')}`);
      if (ex.note_annotation) lines.push(`  - 批注：${ex.note_annotation.replace(/\r?\n+/g, ' ')}`);
    }
    lines.push('<!-- symbiote:extracts:end -->', '');
  }
  return lines.join('\n');
}

export function formatNoteMarkdownContent(n: AtomicNote, relPath: string, referencedAssets: Set<string>): string {
  const { body } = prepareMirrorBody(n.body, relPath, referencedAssets);
  return renderMarkdownDoc([
    `id: ${JSON.stringify(n.id)}`,
    'type: "note"',
    `title: ${JSON.stringify(n.title)}`,
    `tags: ${JSON.stringify(n.tags)}`,
    `revision_count: ${n.revision_count}`,
    `updated_at: "${new Date(n.updated_at).toISOString()}"`,
  ], n.title, body).join('\n');
}

export function syncVaultAssets(vaultDir: string, assetsDir: string, referenced: Set<string>): void {
  let vaultReal: string;
  try { vaultReal = fs.realpathSync(vaultDir); } catch { return; }
  const destDir = path.join(vaultDir, 'assets');
  if (!lstatExists(destDir)) fs.mkdirSync(destDir, { recursive: true });
  const destReal = resolveInsideRoot(vaultReal, destDir);
  if (!destReal) return;
  let assetsReal: string | null = null;
  try { assetsReal = fs.realpathSync(assetsDir); } catch {}
  for (const name of referenced) {
    if (!isSafeAssetName(name) || !assetsReal) continue;
    const src = path.join(assetsReal, name);
    const dst = path.join(destReal, name);
    const srcReal = resolveInsideRoot(assetsReal, src);
    if (!srcReal || lstatExists(dst)) continue;
    try { if (fs.lstatSync(srcReal).isFile()) fs.copyFileSync(srcReal, dst); } catch {}
  }
  for (const entry of fs.readdirSync(destReal, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (isSafeAssetName(entry.name) && !referenced.has(entry.name)) {
      try { fs.unlinkSync(path.join(destReal, entry.name)); } catch {}
    }
  }
}

export function isValidDeterministicVaultId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    DETERMINISTIC_VAULT_ID_RE.test(raw) &&
    !raw.includes('..') &&
    !RESERVED_YAML_ID_LITERALS.has(raw.toLowerCase())
  );
}

export function sanitizeDeterministicVaultId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return isValidDeterministicVaultId(trimmed) ? trimmed : null;
}

export function unquoteYaml(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {}
    return t.slice(1, -1);
  }
  return t.length >= 2 && t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1) : t;
}

export function extractFrontmatterId(rawDisk: string): string | null {
  if (rawDisk.includes('\0')) return null;
  const fm = FRONTMATTER_RE.exec(normalizeDiskText(rawDisk));
  if (!fm) return null;
  for (const line of fm[1]!.split('\n')) {
    const match = /^id[ \t]*:[ \t]*(.*)$/.exec(line);
    if (match) {
      const value = unquoteYaml(match[1]!);
      if (value) return value;
    }
  }
  return null;
}

export function parseExternalVaultMarkdown(
  rawDisk: string,
  fallbackTitle: string,
  existingTitle: string | null,
): { meta: Record<string, string>; title: string; body: string } {
  let body = normalizeDiskText(rawDisk, true);
  const meta = Object.create(null) as Record<string, string>;
  const fm = FRONTMATTER_RE.exec(body);
  if (fm) {
    for (const line of fm[1]!.split('\n')) {
      if (/^[ \t]/.test(line)) continue;
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        if (key && !FORBIDDEN_META_KEYS.has(key)) meta[key] = unquoteYaml(line.slice(idx + 1));
      }
    }
    body = body.slice(fm[0].length);
  }
  body = stripVaultMirrorDecorations(body);
  const h1 = /^#\s+(.+)\n*/.exec(body);
  const h1Title = h1 ? h1[1]!.trim() : '';
  let title: string;
  if (existingTitle) {
    if (meta.title && meta.title !== existingTitle) title = meta.title;
    else if (h1Title && h1Title !== existingTitle) title = h1Title;
    else title = meta.title || h1Title || existingTitle;
    if (h1 && (h1Title === title || h1Title === existingTitle)) body = body.slice(h1[0].length);
  } else {
    title = meta.title || h1Title || fallbackTitle;
    if (h1 && h1Title === title) body = body.slice(h1[0].length);
  }
  return { meta, title: title.trim() || fallbackTitle, body: body.trim() };
}

function walkVaultSubdir(rootDir: string, subDir: string, acceptFile: (name: string) => boolean): string[] {
  const base = path.join(rootDir, subDir);
  let rootReal: string;
  let baseReal: string;
  try {
    const baseLstat = fs.lstatSync(base);
    if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) return [];
    rootReal = fs.realpathSync(rootDir);
    baseReal = fs.realpathSync(base);
  } catch {
    return [];
  }
  if (!isPathInsideRoot(rootReal, baseReal)) return [];
  const out: string[] = [];
  const visitedDirs = new Set<string>([baseReal]);
  const walk = (dir: string, depth: number) => {
    if (depth > 32) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of entries) {
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
      const abs = path.join(dir, item.name);
      const realPath = resolveInsideRoot(rootReal, abs);
      if (!realPath) continue;
      if (item.isDirectory()) {
        if (visitedDirs.has(realPath)) continue;
        visitedDirs.add(realPath);
        walk(abs, depth + 1);
      } else if (item.isFile() && acceptFile(item.name)) {
        out.push(path.relative(rootReal, realPath).split(path.sep).join('/'));
      }
    }
  };
  walk(base, 0);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function walkVaultFiles(rootDir: string, subDir: string, mdOnly: boolean): string[] {
  return walkVaultSubdir(rootDir, subDir, (name) => !mdOnly || name.toLowerCase().endsWith('.md'));
}

export function formatWhiteboardCanvasContent(detail: WhiteboardDetail): string {
  return `${JSON.stringify(whiteboardToJsonCanvas(detail), null, 2)}\n`;
}

export function parseWhiteboardCanvasContent(rawDisk: string, fallbackId?: string): WhiteboardDetail {
  return jsonCanvasToWhiteboard(JSON.parse(normalizeDiskText(rawDisk, true)) as unknown, fallbackId);
}

export function walkVaultCanvasFiles(rootDir: string): string[] {
  return walkVaultSubdir(rootDir, VAULT_WHITEBOARDS_DIR, (name) => name.toLowerCase().endsWith('.canvas'));
}
