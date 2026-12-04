import fs from 'node:fs';
import path from 'node:path';
import type {
  VaultContextTier,
  VaultEntryKind,
  VaultFileNode,
  VaultFilePreview,
  VaultStatus,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { cleanImportedTitle } from './clipperAndConverters.ts';
import {
  ensureVaultDirs,
  VAULT_STATE_FILENAME,
  walkVaultFiles,
} from './vaultFormat.ts';

const MAX_PREVIEW_BYTES = 128 * 1024;

export interface VaultManifestEntry {
  id: string;
  kind: 'topic' | 'note';
  sha1: string;
  mtime_ms: number;
}

export interface VaultManifest {
  version: 1;
  entries: Record<string, VaultManifestEntry>;
}

export function isOverviewRelPath(relPath: string): boolean {
  return path.posix.basename(relPath).toLowerCase() === '_overview.md';
}

export function readVaultManifest(vaultDir: string): VaultManifest {
  const p = path.join(vaultDir, VAULT_STATE_FILENAME);
  try {
    if (!fs.existsSync(p)) return { version: 1, entries: {} };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<VaultManifest>;
    return {
      version: 1,
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
    };
  } catch {
    return { version: 1, entries: {} };
  }
}

export function classifyVaultRelPath(relPath: string): {
  kind: VaultEntryKind;
  tier: VaultContextTier;
  title: string;
} {
  if (relPath === 'AGENTS.md') return { kind: 'guide', tier: 'SCHEMA', title: 'AGENTS.md' };
  if (relPath === 'index.md') return { kind: 'guide', tier: 'L0', title: 'index.md' };
  if (relPath === 'cards-overview.md') return { kind: 'guide', tier: 'L1', title: 'cards-overview.md' };
  if (relPath === 'vocabulary.md') return { kind: 'guide', tier: 'L1', title: 'vocabulary.md' };
  if (relPath === 'log.md') return { kind: 'guide', tier: 'LOG', title: 'log.md' };
  if (isOverviewRelPath(relPath)) return { kind: 'overview', tier: 'L1', title: relPath };
  if (relPath.startsWith('inbox/')) {
    return { kind: 'inbox', tier: 'L2', title: cleanImportedTitle(path.posix.basename(relPath)) };
  }
  if (relPath.startsWith('notes/')) {
    return { kind: 'note', tier: 'L2', title: cleanImportedTitle(path.posix.basename(relPath)) };
  }
  if (relPath.startsWith('raw/')) {
    return { kind: 'raw', tier: 'RAW', title: path.posix.basename(relPath) };
  }
  if (relPath.startsWith('assets/')) {
    return { kind: 'asset', tier: 'ASSET', title: path.posix.basename(relPath) };
  }
  return { kind: 'reading', tier: 'L2', title: cleanImportedTitle(path.posix.basename(relPath)) };
}

export function buildVaultStatus(ctx: StoreContext, onEnsureInitialPush: (ctx: StoreContext) => void): VaultStatus {
  ctx.flushVaultSync();
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  if (!fs.existsSync(path.join(ctx.vaultDir, 'index.md'))) onEnsureInitialPush(ctx);

  const manifest = readVaultManifest(ctx.vaultDir);
  const files: VaultFileNode[] = [];
  const pushNode = (relPath: string) => {
    const full = path.join(ctx.vaultDir, relPath);
    if (!fs.existsSync(full)) return;
    const st = fs.statSync(full);
    const { kind, tier, title } = classifyVaultRelPath(relPath);
    files.push({
      rel_path: relPath,
      kind,
      tier,
      title,
      entity_id:
        kind === 'inbox' || kind === 'reading' || kind === 'note'
          ? (manifest.entries[relPath]?.id ?? null)
          : null,
      size_bytes: st.size,
      updated_at: Math.round(st.mtimeMs),
    });
  };

  for (const rootDoc of ['AGENTS.md', 'index.md', 'cards-overview.md', 'vocabulary.md', 'log.md'] as const) {
    pushNode(rootDoc);
  }
  const inboxMd = walkVaultFiles(ctx.vaultDir, 'inbox', true);
  const readingMd = walkVaultFiles(ctx.vaultDir, 'reading', true);
  const notesMd = walkVaultFiles(ctx.vaultDir, 'notes', true);
  for (const r of [...readingMd, ...inboxMd, ...notesMd].filter(isOverviewRelPath)) pushNode(r);
  for (const r of inboxMd.filter((p) => !isOverviewRelPath(p))) pushNode(r);
  for (const r of readingMd.filter((p) => !isOverviewRelPath(p))) pushNode(r);
  for (const r of notesMd.filter((p) => !isOverviewRelPath(p))) pushNode(r);
  for (const r of walkVaultFiles(ctx.vaultDir, 'raw', false)) pushNode(r);
  for (const r of walkVaultFiles(ctx.vaultDir, 'assets', false)) pushNode(r);

  const countOf = (k: VaultEntryKind) => files.filter((f) => f.kind === k).length;
  return {
    vault_dir: ctx.vaultDir,
    total_md_files: files.filter((f) => f.rel_path.toLowerCase().endsWith('.md')).length,
    overview_count: countOf('overview'),
    inbox_count: countOf('inbox'),
    reading_count: countOf('reading'),
    notes_count: countOf('note'),
    raw_count: countOf('raw'),
    assets_count: countOf('asset'),
    has_agents_md: files.some((f) => f.rel_path === 'AGENTS.md'),
    has_index_md: files.some((f) => f.rel_path === 'index.md'),
    has_log_md: files.some((f) => f.rel_path === 'log.md'),
    last_synced_at: ctx.lastVaultSyncedAt,
    files,
  };
}

export function buildVaultFilePreview(
  ctx: StoreContext,
  rawRelPath: string,
  onEnsureInitialPush: (ctx: StoreContext) => void,
): VaultFilePreview {
  ctx.flushVaultSync();
  if (ensureVaultDirs(ctx.vaultDir)) ctx.vaultCache.clear();
  if (!fs.existsSync(path.join(ctx.vaultDir, 'index.md'))) onEnsureInitialPush(ctx);

  if (typeof rawRelPath !== 'string') throw new ValidationError('缺少 Vault 文件路径');
  const relPath = rawRelPath.trim().replace(/\\/g, '/');
  if (!relPath || relPath.startsWith('/') || relPath.includes('\0')) {
    throw new ValidationError('非法的 Vault 文件路径');
  }
  const segs = relPath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    throw new ValidationError('禁止路径穿越或访问隐藏状态文件');
  }

  const rootResolved = path.resolve(ctx.vaultDir);
  const fullPath = path.resolve(rootResolved, ...segs);
  if (!fullPath.startsWith(`${rootResolved}${path.sep}`)) {
    throw new ValidationError('禁止越界访问 Vault 目录外部');
  }
  if (!fs.existsSync(fullPath)) throw new NotFoundError(`Vault 文件不存在: ${relPath}`);

  const realRoot = fs.realpathSync(rootResolved);
  const realFull = fs.realpathSync(fullPath);
  if (!realFull.startsWith(`${realRoot}${path.sep}`)) {
    throw new ValidationError('禁止越界访问 Vault 目录外部');
  }
  const st = fs.statSync(realFull);
  if (!st.isFile()) throw new NotFoundError(`目标路径不是文件: ${relPath}`);

  const { kind, tier, title } = classifyVaultRelPath(relPath);
  let content: string;
  if (kind === 'asset') {
    content = `图片媒体文件：${relPath}（${st.size} bytes）`;
  } else {
    const readLen = Math.min(st.size, MAX_PREVIEW_BYTES);
    const buf = Buffer.alloc(readLen);
    const fd = fs.openSync(realFull, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }
    const slice = buf.subarray(0, bytesRead);
    if (slice.subarray(0, Math.min(slice.length, 4096)).includes(0)) {
      content = `二进制原始文件：${relPath}（${st.size} bytes）`;
    } else {
      content = slice.toString('utf8');
      if (st.size > MAX_PREVIEW_BYTES) {
        content = `${content.replace(/\uFFFD+$/, '')}\n\n…(内容过长，预览已截断)`;
      }
    }
  }
  return {
    rel_path: relPath,
    kind,
    tier,
    title,
    content,
    size_bytes: st.size,
    updated_at: Math.round(st.mtimeMs),
  };
}
