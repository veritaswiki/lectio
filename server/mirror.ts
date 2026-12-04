import fs from 'node:fs';
import path from 'node:path';
import type { ExternalDocEntry, ExternalFolder } from '../shared/types.ts';

/**
 * Stash-compliant privacy & blackhole guard:
 * Never traverse engineering blackholes or touch sensitive/restricted filenames.
 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  '.obsidian',
  '.trash',
  'dist',
]);
const RESTRICTED_RE =
  /(secret|token|key|credential|password|\.pem|\.key|\.env|id_rsa|身份证|户口|护照|个人材料-敏感)/i;

export function isRestrictedPath(p: string): boolean {
  return RESTRICTED_RE.test(p);
}

export interface MirrorFileState {
  hash: string;
  size: number;
  mtime_ms: number;
}

/**
 * Read-only External Folder Indexer (indexes .md/.txt in place without copying/moving).
 */
export function scanExternalFolderDocs(
  folder: ExternalFolder,
  importedByPath: Map<string, string>,
  maxFiles = 400,
): ExternalDocEntry[] {
  const entries: ExternalDocEntry[] = [];
  if (!fs.existsSync(folder.folder_path) || isRestrictedPath(folder.folder_path)) {
    return entries;
  }

  function walk(currentDir: string): void {
    if (entries.length >= maxFiles) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (entries.length >= maxFiles) break;
      if (item.name.startsWith('.')) continue;
      const abs = path.join(currentDir, item.name);
      if (isRestrictedPath(abs)) continue;
      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name)) continue;
        walk(abs);
      } else if (item.isFile() && /\.(md|markdown|txt)$/i.test(item.name)) {
        try {
          const st = fs.statSync(abs);
          if (st.size > 5 * 1024 * 1024) continue;
          const relPath = path.relative(folder.folder_path, abs);
          const baseTitle = item.name.replace(/\.(md|markdown|txt)$/i, '');
          entries.push({
            folder_id: folder.id,
            folder_label: folder.label,
            rel_path: relPath,
            abs_path: abs,
            title: baseTitle,
            size_bytes: st.size,
            mtime_ms: st.mtimeMs,
            already_imported_topic_id: importedByPath.get(abs) ?? null,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  walk(folder.folder_path);
  return entries.sort((a, b) => b.mtime_ms - a.mtime_ms);
}
