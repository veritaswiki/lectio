import type { ExternalImportResult, VaultFileNode, VaultStatus } from '../../../shared/types.ts';

export type VaultAdvancedPanel = 'importer' | 'files' | 'folders' | 'semantic';
export type VaultFilter = 'all' | 'L0' | 'L1' | 'reading' | 'notes' | 'inbox' | 'raw';
export type ExternalImportFormat = 'auto' | 'anki_tsv' | 'anki_json' | 'kindle_clippings';

export const ALL_VAULT_PANELS: readonly VaultAdvancedPanel[] = ['importer', 'files', 'folders', 'semantic'];

export const VAULT_FILTER_OPTIONS: ReadonlyArray<{ value: VaultFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'L0', label: '总索引' },
  { value: 'L1', label: '目录概览' },
  { value: 'reading', label: '阅读库' },
  { value: 'notes', label: '笔记' },
  { value: 'inbox', label: '收集箱' },
  { value: 'raw', label: '原始文件' },
];

export const IMPORT_FORMAT_OPTIONS: ReadonlyArray<{ value: ExternalImportFormat; label: string }> = [
  { value: 'auto', label: '自动识别格式' },
  { value: 'anki_tsv', label: 'Anki 表格文件 (.tsv / .txt)' },
  { value: 'anki_json', label: 'Anki JSON 文件（含复习历史）' },
  { value: 'kindle_clippings', label: 'Kindle 标注文件 (My Clippings.txt)' },
];

export const IMPORT_FORMAT_LABELS: Record<ExternalImportResult['format'], string> = {
  'anki-tsv': 'Anki 表格',
  'anki-json': 'Anki JSON',
  'kindle-clippings': 'Kindle 标注',
};

export const VAULT_TIER_LABELS: Record<VaultFileNode['tier'], string> = {
  L0: '索引',
  L1: '概览',
  L2: '正文',
  SCHEMA: '结构',
  LOG: '日志',
  RAW: '原始',
  ASSET: '附件',
};

const VAULT_FILTER_PREDICATES: Record<VaultFilter, (f: VaultFileNode) => boolean> = {
  all: () => true,
  L0: (f) => f.tier === 'L0' || f.tier === 'SCHEMA' || f.tier === 'LOG',
  L1: (f) => f.tier === 'L1',
  reading: (f) => f.kind === 'reading',
  notes: (f) => f.kind === 'note',
  inbox: (f) => f.kind === 'inbox',
  raw: (f) => f.kind === 'raw' || f.kind === 'asset',
};

export function filterVaultFiles(
  files: readonly VaultFileNode[],
  tierFilter: VaultFilter,
  fileQuery: string,
): VaultFileNode[] {
  const predicate = VAULT_FILTER_PREDICATES[tierFilter];
  const q = fileQuery.trim().toLowerCase();
  return files.filter((f) => {
    if (!predicate(f)) return false;
    if (!q) return true;
    return f.rel_path.toLowerCase().includes(q) || f.title.toLowerCase().includes(q);
  });
}

export function deriveImportDeckName(fileName: string, currentDeck: string): string {
  if (!currentDeck.trim() || currentDeck === '外部导入') {
    const base = fileName.trim().replace(/\.[^.]+$/, '').trim();
    return base || '外部导入';
  }
  return currentDeck;
}

export function formatImportSummary(res: ExternalImportResult): string {
  return `${IMPORT_FORMAT_LABELS[res.format]} · +${res.created_topics} 篇文章 · +${res.created_cards} 张卡 · +${res.imported_revlogs} 条复习记录`;
}

export function formatVaultStatusSummary(
  status: VaultStatus | null,
  fmtAgoFn: (ts: number) => string,
): string {
  if (!status) return '正在读取本地文件夹状态…';
  const synced = status.last_synced_at ? fmtAgoFn(status.last_synced_at) : '尚未同步';
  return `Markdown ${status.total_md_files} · 阅读库 ${status.reading_count} · 笔记 ${status.notes_count} · 收集箱 ${status.inbox_count} · 上次同步 ${synced}`;
}
