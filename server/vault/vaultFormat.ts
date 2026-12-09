import fs from 'node:fs';
import path from 'node:path';
import { jsonCanvasToWhiteboard, whiteboardToJsonCanvas } from '../../shared/jsonCanvas.ts';
import type { AtomicNote, Extract, Topic, WhiteboardDetail } from '../../shared/types.ts';
import {
  collectLocalAssetNames,
  isSafeAssetName,
  rewriteMirrorImageRefs,
} from '../assets.ts';

export const VAULT_SUBDIRS = [
  'inbox',
  'reading',
  'notes',
  'raw/clippings',
  'raw/uploads',
  'assets',
] as const;

export const VAULT_STATE_FILENAME = '.vault-state.json';
export const VAULT_WHITEBOARDS_DIR = 'Whiteboards';

const EXTRACTS_BLOCK_RE = /\n*<!-- symbiote:extracts:start -->[\s\S]*?<!-- symbiote:extracts:end -->\s*/g;
const REL_ASSET_BACK_RE = /\]\((?:\.\.\/|\.\/)+assets\/([^)\s]+)\)/g;

export function stripVaultMirrorDecorations(raw: string): string {
  return raw.replace(EXTRACTS_BLOCK_RE, '\n').replace(REL_ASSET_BACK_RE, '](assets/$1)');
}

export function isPathInsideRoot(rootReal: string, targetReal: string): boolean {
  if (targetReal === rootReal) return true;
  const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  return targetReal.startsWith(prefix);
}

function moveDirContents(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  let srcStat: fs.Stats;
  try {
    srcStat = fs.lstatSync(srcDir);
  } catch {
    return;
  }
  if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const item of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, item.name);
    const dstPath = path.join(dstDir, item.name);
    if (item.isDirectory()) {
      moveDirContents(srcPath, dstPath);
    } else if (item.isFile() && !fs.existsSync(dstPath)) {
      try {
        fs.renameSync(srcPath, dstPath);
      } catch {
        try {
          fs.copyFileSync(srcPath, dstPath);
          fs.unlinkSync(srcPath);
        } catch {}
      }
    }
  }
}

function migrateCaseDir(vaultDir: string, entries: Set<string>, oldName: string, newName: string): void {
  if (!entries.has(oldName)) return;
  const oldPath = path.join(vaultDir, oldName);
  const newPath = path.join(vaultDir, newName);
  if (entries.has(newName)) {
    moveDirContents(oldPath, newPath);
    fs.rmSync(oldPath, { recursive: true, force: true });
    return;
  }
  const tmpPath = path.join(vaultDir, `${oldName}.__mig`);
  fs.rmSync(tmpPath, { recursive: true, force: true });
  fs.renameSync(oldPath, tmpPath);
  fs.renameSync(tmpPath, newPath);
}

function migrateLegacyManifest(vaultDir: string, entries: Set<string>): void {
  if (entries.has(VAULT_STATE_FILENAME)) return;
  const oldManifest = path.join(vaultDir, '.symbiote', 'manifest.json');
  if (!fs.existsSync(oldManifest)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(oldManifest, 'utf8')) as {
      entries?: Record<string, unknown>;
    };
    if (!raw.entries || typeof raw.entries !== 'object') return;
    const remapped: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw.entries)) {
      const nextKey = k
        .replace(/^00-Inbox\//, 'inbox/')
        .replace(/^Reading\//, 'reading/')
        .replace(/^Notes\//, 'notes/');
      remapped[nextKey] = v;
    }
    fs.writeFileSync(
      path.join(vaultDir, VAULT_STATE_FILENAME),
      JSON.stringify({ version: 1, entries: remapped }, null, 2),
      'utf8',
    );
  } catch {}
}

export function migrateLegacyVaultLayout(vaultDir: string): boolean {
  if (!fs.existsSync(vaultDir)) return false;
  const entries = new Set(fs.readdirSync(vaultDir));
  let migrated = false;

  if (entries.has('.symbiote')) {
    migrateLegacyManifest(vaultDir, entries);
    fs.rmSync(path.join(vaultDir, '.symbiote'), { recursive: true, force: true });
    migrated = true;
  }
  for (const obsolete of ['INDEX.md', 'llms.txt'] as const) {
    if (entries.has(obsolete)) {
      fs.rmSync(path.join(vaultDir, obsolete), { force: true });
      migrated = true;
    }
  }
  if (entries.has('Sources')) {
    moveDirContents(path.join(vaultDir, 'Sources', 'clippings'), path.join(vaultDir, 'raw', 'clippings'));
    moveDirContents(path.join(vaultDir, 'Sources', 'uploads'), path.join(vaultDir, 'raw', 'uploads'));
    fs.rmSync(path.join(vaultDir, 'Sources'), { recursive: true, force: true });
    migrated = true;
  }
  if (entries.has('00-Inbox')) {
    moveDirContents(path.join(vaultDir, '00-Inbox'), path.join(vaultDir, 'inbox'));
    fs.rmSync(path.join(vaultDir, '00-Inbox'), { recursive: true, force: true });
    migrated = true;
  }
  if (entries.has('Reading')) {
    migrateCaseDir(vaultDir, entries, 'Reading', 'reading');
    migrated = true;
  }
  if (entries.has('Notes')) {
    migrateCaseDir(vaultDir, entries, 'Notes', 'notes');
    migrated = true;
  }
  return migrated;
}

export function sanitizeVaultSegment(raw: string, fallback = 'Untitled'): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 96);
  return cleaned || fallback;
}

export function claimUniquePath(
  dirPosix: string,
  baseName: string,
  ext: string,
  usedLower: Set<string>,
  counters: Map<string, number>,
): string {
  if (ext.toLowerCase() === '.md') {
    const reservedOverview = (dirPosix ? `${dirPosix}/_overview.md` : '_overview.md').toLowerCase();
    if (!usedLower.has(reservedOverview)) {
      usedLower.add(reservedOverview);
      counters.set(reservedOverview, 2);
    }
  }
  const prefix = dirPosix ? `${dirPosix}/${baseName}` : baseName;
  const first = `${prefix}${ext}`;
  const key = first.toLowerCase();
  if (!usedLower.has(key)) {
    usedLower.add(key);
    counters.set(key, 2);
    return first;
  }
  let n = counters.get(key) ?? 2;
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

export function formatTopicMarkdownContent(
  t: Topic,
  tExtracts: Extract[],
  relPath?: string,
  referencedAssets?: Set<string>,
): string {
  const rawBody = t.body.trim();
  if (referencedAssets) {
    for (const name of collectLocalAssetNames(rawBody)) referencedAssets.add(name);
  }
  const vaultFolder = relPath ? path.posix.dirname(relPath) : 'reading';
  const assetPrefix = relPath ? `${path.posix.relative(vaultFolder, 'assets')}/` : 'assets/';
  const rewrittenBody = relPath ? rewriteMirrorImageRefs(rawBody, assetPrefix) : rawBody;

  const lines = [
    '---',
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
    '---',
    '',
    `# ${t.title}`,
    '',
    rewrittenBody,
    '',
  ];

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

export function formatNoteMarkdownContent(
  n: AtomicNote,
  relPath: string,
  referencedAssets: Set<string>,
): string {
  const rawBody = n.body.trim();
  for (const name of collectLocalAssetNames(rawBody)) referencedAssets.add(name);
  const assetPrefix = `${path.posix.relative(path.posix.dirname(relPath), 'assets')}/`;
  const rewrittenBody = rewriteMirrorImageRefs(rawBody, assetPrefix);
  return [
    '---',
    `id: ${JSON.stringify(n.id)}`,
    'type: "note"',
    `title: ${JSON.stringify(n.title)}`,
    `tags: ${JSON.stringify(n.tags)}`,
    `revision_count: ${n.revision_count}`,
    `updated_at: "${new Date(n.updated_at).toISOString()}"`,
    '---',
    '',
    `# ${n.title}`,
    '',
    rewrittenBody,
    '',
  ].join('\n');
}

export function syncVaultAssets(vaultDir: string, assetsDir: string, referenced: Set<string>): void {
  const destDir = path.join(vaultDir, 'assets');
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of referenced) {
    if (!isSafeAssetName(name)) continue;
    const src = path.join(assetsDir, name);
    const dst = path.join(destDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      try { fs.copyFileSync(src, dst); } catch {}
    }
  }
  for (const f of fs.readdirSync(destDir)) {
    if (isSafeAssetName(f) && !referenced.has(f)) {
      try { fs.unlinkSync(path.join(destDir, f)); } catch {}
    }
  }
}

const DETERMINISTIC_VAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;
const RESERVED_YAML_ID_LITERALS = new Set(['null', 'undefined', 'true', 'false', 'nan', 'infinity']);

export function isValidDeterministicVaultId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (!DETERMINISTIC_VAULT_ID_RE.test(raw)) return false;
  if (raw.includes('..')) return false;
  if (RESERVED_YAML_ID_LITERALS.has(raw.toLowerCase())) return false;
  return true;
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
  const normalized = rawDisk.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fm = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!fm) return null;
  for (const line of fm[1]!.split('\n')) {
    const match = /^id[ \t]*:[ \t]*(.+?)[ \t]*$/.exec(line);
    if (match) return unquoteYaml(match[1]!);
  }
  return null;
}

export function parseExternalVaultMarkdown(
  rawDisk: string,
  fallbackTitle: string,
  existingTitle: string | null,
): { meta: Record<string, string>; title: string; body: string } {
  let body = stripVaultMirrorDecorations(
    rawDisk.replace(/\0/g, '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'),
  );
  const meta: Record<string, string> = {};
  const fm = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n+|$)/.exec(body);
  if (fm) {
    for (const line of fm[1]!.split('\n')) {
      if (/^[ \t]/.test(line)) continue;
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        if (key && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
          meta[key] = unquoteYaml(line.slice(idx + 1));
        }
      }
    }
    body = body.slice(fm[0].length);
  }
  const h1 = /^#\s+(.+)\n*/.exec(body);
  const h1Title = h1 ? h1[1]!.trim() : '';
  let title = '';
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

function walkVaultSubdir(
  rootDir: string,
  subDir: string,
  acceptFile: (name: string) => boolean,
): string[] {
  const base = path.join(rootDir, subDir);
  if (!fs.existsSync(base)) return [];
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
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of entries) {
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
      const abs = path.join(dir, item.name);
      let realPath: string;
      try {
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink()) continue;
        realPath = fs.realpathSync(abs);
      } catch {
        continue;
      }
      if (!isPathInsideRoot(rootReal, realPath)) continue;
      if (item.isDirectory()) {
        if (visitedDirs.has(realPath)) continue;
        visitedDirs.add(realPath);
        walk(abs);
      } else if (item.isFile() && acceptFile(item.name)) {
        out.push(path.relative(rootDir, abs).split(path.sep).join('/'));
      }
    }
  };
  walk(base);
  return out.sort((a, b) => a.localeCompare(b));
}

export function walkVaultFiles(rootDir: string, subDir: string, mdOnly: boolean): string[] {
  return walkVaultSubdir(
    rootDir,
    subDir,
    (name) => !mdOnly || name.toLowerCase().endsWith('.md'),
  );
}

export function formatWhiteboardCanvasContent(detail: WhiteboardDetail): string {
  const doc = whiteboardToJsonCanvas(detail);
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function parseWhiteboardCanvasContent(rawDisk: string, fallbackId?: string): WhiteboardDetail {
  const parsed: unknown = JSON.parse(rawDisk.replace(/^\uFEFF/, ''));
  return jsonCanvasToWhiteboard(parsed, fallbackId);
}

export function walkVaultCanvasFiles(rootDir: string): string[] {
  return walkVaultSubdir(rootDir, VAULT_WHITEBOARDS_DIR, (name) =>
    name.toLowerCase().endsWith('.canvas'),
  );
}
