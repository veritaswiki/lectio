import {
  ArrowUpRight,
  Copy,
  Download,
  FileText,
  FolderPlus,
  HardDrive,
  Import,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExternalDocEntry,
  ExternalFolder,
  ExternalImportResult,
  SemanticInsightsPayload,
  VaultFileNode,
  VaultStatus,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtAgo, fmtBytes } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { VaultFileDialog } from './VaultFileDialog.tsx';

export type VaultAdvancedPanel = 'importer' | 'files' | 'folders' | 'semantic';

export interface VaultStudioProps {
  snapshot: WorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenQuickCapture: () => void;
  toast: ToastFn;
  /** When true, omits the top Vault sync & export hero (rendered in Data Basic layer). */
  hideHero?: boolean;
  /** Restricts which advanced panels render (used by Settings cross-group instant search). */
  visiblePanels?: readonly VaultAdvancedPanel[];
  /** Highlights rendered panels as active search hits when Settings search is active. */
  highlightSearchHits?: boolean;
}

type VaultFilter = 'all' | 'L0' | 'L1' | 'reading' | 'notes' | 'inbox' | 'raw';

const VAULT_FILTER_OPTIONS: ReadonlyArray<{ value: VaultFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'L0', label: '总索引' },
  { value: 'L1', label: '目录概览' },
  { value: 'reading', label: '阅读库' },
  { value: 'notes', label: '笔记' },
  { value: 'inbox', label: '收集箱' },
  { value: 'raw', label: '原始文件' },
];

const IMPORT_FORMAT_LABELS: Record<ExternalImportResult['format'], string> = {
  'anki-tsv': 'Anki 表格',
  'anki-json': 'Anki JSON',
  'kindle-clippings': 'Kindle 标注',
};

const VAULT_TIER_LABELS: Record<VaultFileNode['tier'], string> = {
  L0: '索引',
  L1: '概览',
  L2: '正文',
  SCHEMA: '结构',
  LOG: '日志',
  RAW: '原始',
  ASSET: '附件',
};

const ALL_PANELS: readonly VaultAdvancedPanel[] = ['importer', 'files', 'folders', 'semantic'];

export function VaultStudio({
  snapshot,
  onRefreshSnapshot,
  onOpenTopic,
  onOpenNote,
  toast,
  hideHero = false,
  visiblePanels = ALL_PANELS,
  highlightSearchHits = false,
}: VaultStudioProps) {
  const showImporter = visiblePanels.includes('importer');
  const showFiles = visiblePanels.includes('files');
  const showFolders = visiblePanels.includes('folders');
  const showSemantic = visiblePanels.includes('semantic');
  const searchHitCls = highlightSearchHits ? ' is-search-hit' : '';

  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [tierFilter, setTierFilter] = useState<VaultFilter>('all');
  const [fileQuery, setFileQuery] = useState('');
  const [previewFile, setPreviewFile] = useState<VaultFileNode | null>(null);

  // External read-only folders
  const [folderPath, setFolderPath] = useState('');
  const [folderLabel, setFolderLabel] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [removeFolderTarget, setRemoveFolderTarget] = useState<ExternalFolder | null>(null);

  const [extQuery, setExtQuery] = useState('');
  const [extDocs, setExtDocs] = useState<ExternalDocEntry[]>([]);
  const [extLoading, setExtLoading] = useState(false);
  const [importingPath, setImportingPath] = useState<string | null>(null);

  // Multi-source external importer (Anki TSV/JSON + Kindle Clippings)
  const [importFormat, setImportFormat] = useState<
    'auto' | 'anki_tsv' | 'anki_json' | 'kindle_clippings'
  >('auto');
  const [importDeck, setImportDeck] = useState('外部导入');
  const [importContent, setImportContent] = useState('');
  const [replayRevlog, setReplayRevlog] = useState(true);
  const [importingBundle, setImportingBundle] = useState(false);
  const [lastImportResult, setLastImportResult] = useState<ExternalImportResult | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Local semantic WikiLink recommendations
  const [semanticInsights, setSemanticInsights] = useState<SemanticInsightsPayload | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);

  const loadVaultStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const next = await api.getVaultStatus();
      setStatus(next);
    } catch (err) {
      setStatusError(errorMessage(err, '获取本地文件夹状态失败'));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadExternalDocs = useCallback(
    async (q?: string) => {
      setExtLoading(true);
      try {
        const list = await api.getExternalDocs(q?.trim() || undefined);
        setExtDocs(list);
      } catch (err) {
        toast(errorMessage(err, '读取外部目录索引失败'), true);
      } finally {
        setExtLoading(false);
      }
    },
    [toast],
  );

  const loadSemanticInsights = useCallback(async () => {
    setSemanticLoading(true);
    try {
      const data = await api.getSemanticInsights();
      setSemanticInsights(data);
    } catch (err) {
      toast(errorMessage(err, '扫描相似内容关联失败'), true);
    } finally {
      setSemanticLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!hideHero || showFiles) {
      void loadVaultStatus();
    }
  }, [hideHero, loadVaultStatus, showFiles]);

  useEffect(() => {
    if (!showFolders) return;
    const timer = window.setTimeout(() => {
      void loadExternalDocs(extQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [extQuery, loadExternalDocs, showFolders, snapshot.external_folders.length]);

  const handleRunExternalImport = async () => {
    if (!importContent.trim() || importingBundle) return;
    setImportingBundle(true);
    try {
      const res = await api.importExternalBundle({
        format: importFormat,
        content: importContent,
        deck_name: importDeck.trim() || '外部导入',
        replay_revlog: replayRevlog,
      });
      setLastImportResult(res);
      setImportContent('');
      await Promise.all([onRefreshSnapshot(), loadVaultStatus()]);
      toast(
        `导入完成（${IMPORT_FORMAT_LABELS[res.format]}）：新增 ${res.created_topics} 篇文章 · ${res.created_cards} 张卡片 · ${res.imported_revlogs} 条复习记录`,
      );
    } catch (err) {
      toast(errorMessage(err, '外部文件导入失败'), true);
    } finally {
      setImportingBundle(false);
    }
  };

  const handleSyncVault = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await api.syncVault(true);
      await Promise.all([loadVaultStatus(), onRefreshSnapshot()]);
      toast(
        `本地文件夹同步完成：写入 ${res.written_files} 篇，读回新增 ${res.pulled_created} · 更新 ${res.pulled_updates}`,
      );
    } catch (err) {
      toast(errorMessage(err, '双向同步失败'), true);
    } finally {
      setSyncing(false);
    }
  }, [loadVaultStatus, onRefreshSnapshot, syncing, toast]);

  const handleCopyVaultDir = useCallback(async () => {
    if (!status?.vault_dir) return;
    try {
      await navigator.clipboard.writeText(status.vault_dir);
      toast('已复制本地文件夹路径');
    } catch {
      toast('复制路径失败', true);
    }
  }, [status?.vault_dir, toast]);

  const filteredFiles = useMemo(() => {
    const list = status?.files ?? [];
    const q = fileQuery.trim().toLowerCase();
    return list.filter((f) => {
      if (tierFilter === 'L0') {
        if (f.tier !== 'L0' && f.tier !== 'SCHEMA' && f.tier !== 'LOG') return false;
      } else if (tierFilter === 'L1') {
        if (f.tier !== 'L1') return false;
      } else if (tierFilter === 'reading') {
        if (f.kind !== 'reading') return false;
      } else if (tierFilter === 'notes') {
        if (f.kind !== 'note') return false;
      } else if (tierFilter === 'inbox') {
        if (f.kind !== 'inbox') return false;
      } else if (tierFilter === 'raw') {
        if (f.kind !== 'raw' && f.kind !== 'asset') return false;
      }
      if (!q) return true;
      return f.rel_path.toLowerCase().includes(q) || f.title.toLowerCase().includes(q);
    });
  }, [fileQuery, status?.files, tierFilter]);

  const handleAddFolder = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const cleanPath = folderPath.trim();
      if (!cleanPath || addingFolder) return;
      setAddingFolder(true);
      try {
        const res = await api.addExternalFolder({
          folder_path: cleanPath,
          label: folderLabel.trim() || undefined,
        });
        setFolderPath('');
        setFolderLabel('');
        await onRefreshSnapshot();
        setExtDocs(res.docs);
        toast(`已关联只读文件夹「${res.folder.label}」(${res.folder.file_count} 篇)`);
      } catch (err) {
        toast(errorMessage(err, '添加外部文件夹失败'), true);
      } finally {
        setAddingFolder(false);
      }
    },
    [addingFolder, folderLabel, folderPath, onRefreshSnapshot, toast],
  );

  const handleConfirmRemoveFolder = useCallback(async () => {
    if (!removeFolderTarget) return;
    try {
      await api.deleteExternalFolder(removeFolderTarget.id);
      await Promise.all([onRefreshSnapshot(), loadExternalDocs(extQuery)]);
      toast(`已移除外部目录「${removeFolderTarget.label}」`);
    } catch (err) {
      toast(errorMessage(err, '移除目录失败'), true);
    }
  }, [extQuery, loadExternalDocs, onRefreshSnapshot, removeFolderTarget, toast]);

  const handleImportExternal = useCallback(
    async (doc: ExternalDocEntry) => {
      if (importingPath) return;
      setImportingPath(doc.abs_path);
      try {
        const topic = await api.importExternalDoc({ abs_path: doc.abs_path });
        await Promise.all([onRefreshSnapshot(), loadExternalDocs(extQuery), loadVaultStatus()]);
        toast(`已导入「${topic.title}」到阅读队列`);
        onOpenTopic(topic.id);
      } catch (err) {
        toast(errorMessage(err, '导入外部文档失败'), true);
      } finally {
        setImportingPath(null);
      }
    },
    [
      extQuery,
      importingPath,
      loadExternalDocs,
      loadVaultStatus,
      onOpenTopic,
      onRefreshSnapshot,
      toast,
    ],
  );

  return (
    <div className="settings-vault-flat">
      {!hideHero && (
        <section className="settings-subblock" aria-label="本地文件夹概览与同步">
          <div className="settings-subblock-head">
            <div>
              <strong>本地 Markdown 文件夹</strong>
              <small className="mono">
                {status
                  ? `Markdown ${status.total_md_files} · 阅读库 ${status.reading_count} · 笔记 ${status.notes_count} · 收集箱 ${status.inbox_count} · 上次同步 ${
                      status.last_synced_at ? fmtAgo(status.last_synced_at) : '尚未同步'
                    }`
                  : '正在读取本地文件夹状态…'}
              </small>
            </div>
            <button
              type="button"
              className="btn btn-solid"
              disabled={syncing}
              onClick={() => void handleSyncVault()}
            >
              <RefreshCw size={14} strokeWidth={1.75} className={syncing ? 'is-spin' : ''} />
              <span>{syncing ? '正在同步…' : '立即双向同步'}</span>
            </button>
          </div>

          {statusError && <div className="banner is-error">{statusError}</div>}

          <div className="settings-path-line mono">
            <HardDrive size={13} strokeWidth={1.75} />
            <code>{status?.vault_dir || '读取路径中…'}</code>
            {status?.vault_dir && (
              <button
                type="button"
                className="btn-link"
                title="复制本地文件夹路径"
                onClick={() => void handleCopyVaultDir()}
              >
                <Copy size={12} strokeWidth={1.75} /> 复制
              </button>
            )}
          </div>

          <div className="sys-action-bar">
            <a className="btn btn-sm" href={api.getExportVaultZipUrl()} download="lectio-vault.zip">
              <Download size={13} strokeWidth={1.75} /> 导出 Markdown (.zip)
            </a>
            <a className="btn btn-sm" href={api.getExportAnkiTsvUrl()} download="lectio-anki.tsv">
              <Download size={13} strokeWidth={1.75} /> Anki (.tsv)
            </a>
            <a className="btn btn-sm" href={api.getExportRevlogUrl()} download="lectio-revlog.csv">
              <Download size={13} strokeWidth={1.75} /> 复习记录 (.csv)
            </a>
            <a className="btn btn-sm" href={api.exportBundleUrl} download="lectio-bundle.json">
              <Download size={13} strokeWidth={1.75} /> 全量数据 (.json)
            </a>
          </div>
        </section>
      )}

      {showImporter && (
        <section className={`settings-subblock${searchHitCls}`} aria-label="导入外部笔记与卡片">
          <div className="settings-subblock-head">
            <div>
              <strong>导入外部笔记与卡片（Anki / Kindle）</strong>
              <small>
                上传或粘贴 Anki 导出的卡片文件（支持附带复习历史）或 Kindle 标注文件 My Clippings.txt，自动转换为文章与记忆卡片。
              </small>
            </div>
            <div>
              <input
                ref={importFileRef}
                type="file"
                accept=".tsv,.txt,.json,.csv"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((txt) => {
                    setImportContent(txt);
                    if (!importDeck || importDeck === '外部导入') {
                      setImportDeck(file.name.replace(/\.[^.]+$/, ''));
                    }
                    toast(`已载入文件 ${file.name} (${fmtBytes(file.size)})`);
                  });
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => importFileRef.current?.click()}
              >
                <Upload size={13} strokeWidth={1.75} /> 选择本地文件
              </button>
            </div>
          </div>

          <div className="vault-import-grid">
            <div className="vault-import-controls">
              <select
                className="adv-select"
                aria-label="导入格式"
                value={importFormat}
                onChange={(e) =>
                  setImportFormat(
                    e.target.value as 'auto' | 'anki_tsv' | 'anki_json' | 'kindle_clippings',
                  )
                }
              >
                <option value="auto">自动识别格式</option>
                <option value="anki_tsv">Anki 表格文件 (.tsv / .txt)</option>
                <option value="anki_json">Anki JSON 文件（含复习历史）</option>
                <option value="kindle_clippings">Kindle 标注文件 (My Clippings.txt)</option>
              </select>
              <input
                type="text"
                className="text-in"
                value={importDeck}
                onChange={(e) => setImportDeck(e.target.value)}
                placeholder="导入后的分类名称"
                aria-label="导入后的分类名称"
              />
              <label className="leech-checkbox">
                <input
                  type="checkbox"
                  checked={replayRevlog}
                  onChange={(e) => setReplayRevlog(e.target.checked)}
                />
                <span>包含历史复习记录时，自动还原记忆进度</span>
              </label>
            </div>

            <textarea
              className="adv-textarea mono"
              rows={4}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              placeholder="粘贴 Anki 表格内容（正面<Tab>背面<Tab>标签）、Anki JSON，或 Kindle 的 My Clippings.txt 内容…"
            />

            <div className="sys-action-bar">
              <button
                type="button"
                className="btn btn-solid"
                disabled={importingBundle || !importContent.trim()}
                onClick={() => void handleRunExternalImport()}
              >
                <Import size={14} strokeWidth={1.75} />
                <span>{importingBundle ? '正在导入…' : '开始导入'}</span>
              </button>
              {lastImportResult && (
                <span className="settings-inline-meta mono">
                  上次导入：{IMPORT_FORMAT_LABELS[lastImportResult.format]} · +
                  {lastImportResult.created_topics} 篇文章 · +{lastImportResult.created_cards} 张卡
                  {' · '}+{lastImportResult.imported_revlogs} 条复习记录
                </span>
              )}
            </div>
          </div>
        </section>
      )}

      {showFiles && (
        <section className={`settings-subblock${searchHitCls}`} aria-label="本地 Markdown 文件浏览">
          <div className="settings-subblock-head">
            <div>
              <strong>本地 Markdown 文件浏览</strong>
              <small>
                点击任意文件即可预览内容，或复制路径供其他 Markdown 编辑器打开。
                {status
                  ? ` · 共 ${status.total_md_files} 篇文档 · 概览 ${status.overview_count} · 原始文件 ${status.raw_count}`
                  : ''}
              </small>
            </div>
            <span className="settings-inline-meta mono">{filteredFiles.length} 个文件</span>
          </div>

          <div className="vault-browser-bar">
            <UiSegmentedControl<VaultFilter>
              size="sm"
              value={tierFilter}
              onValueChange={setTierFilter}
              aria-label="按分类筛选文件"
              options={VAULT_FILTER_OPTIONS}
            />
            <div className="studio-search-box vault-file-search">
              <Search size={13} strokeWidth={1.75} className="studio-search-ico" />
              <input
                type="search"
                className="text-in studio-search-in"
                value={fileQuery}
                placeholder="搜索路径或文件名…"
                aria-label="搜索本地文件"
                onChange={(e) => setFileQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="vault-file-list">
            {statusLoading && !status ? (
              <div className="vault-empty">正在扫描本地文件夹…</div>
            ) : filteredFiles.length === 0 ? (
              <div className="vault-empty">当前筛选条件下没有文件。</div>
            ) : (
              filteredFiles.map((file) => (
                <button
                  key={file.rel_path}
                  type="button"
                  className="vault-file-row"
                  onClick={() => setPreviewFile(file)}
                >
                  <span className="settings-tier-tag">{VAULT_TIER_LABELS[file.tier]}</span>
                  <span className="vault-file-main">
                    <span className="vault-file-path mono">{file.rel_path}</span>
                    {file.title && file.title !== file.rel_path && (
                      <span className="vault-file-title">{file.title}</span>
                    )}
                  </span>
                  <span className="vault-file-meta mono">
                    {fmtBytes(file.size_bytes)} · {fmtAgo(file.updated_at)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      )}

      {showFolders && (
        <section className={`settings-subblock${searchHitCls}`} aria-label="关联外部本地文件夹">
          <div className="settings-subblock-head">
            <div>
              <strong>关联外部本地文件夹（只读）</strong>
              <small>添加电脑上的 Markdown 笔记或论文文件夹（只读不改动原文件），需要时可一键导入阅读。</small>
            </div>
            <span className="settings-inline-meta mono">
              {snapshot.external_folders.length} 个文件夹
            </span>
          </div>

          <form className="vault-folder-form" onSubmit={(e) => void handleAddFolder(e)}>
            <input
              type="text"
              className="text-in vault-folder-path-in mono"
              value={folderPath}
              placeholder="输入本地文件夹完整路径，例如 /Users/name/Documents/Notes"
              aria-label="外部文件夹完整路径"
              onChange={(e) => setFolderPath(e.target.value)}
            />
            <input
              type="text"
              className="text-in vault-folder-label-in"
              value={folderLabel}
              placeholder="显示名称（选填）"
              aria-label="外部文件夹显示名称"
              onChange={(e) => setFolderLabel(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-solid"
              disabled={addingFolder || !folderPath.trim()}
            >
              <FolderPlus size={14} strokeWidth={1.75} />
              <span>{addingFolder ? '扫描中…' : '添加文件夹'}</span>
            </button>
          </form>

          {snapshot.external_folders.length > 0 && (
            <div className="settings-flat-list">
              {snapshot.external_folders.map((folder) => (
                <div key={folder.id} className="settings-flat-item">
                  <div className="settings-flat-item-main">
                    <strong>{folder.label}</strong>
                    <code className="settings-inline-meta">{folder.folder_path}</code>
                  </div>
                  <div className="settings-flat-item-actions mono">
                    <span className="settings-inline-meta">
                      {folder.file_count} 篇 · {fmtAgo(folder.indexed_at)}
                    </span>
                    <button
                      type="button"
                      className="btn-link is-danger"
                      aria-label={`移除目录 ${folder.label}`}
                      onClick={() => setRemoveFolderTarget(folder)}
                    >
                      <Trash2 size={13} strokeWidth={1.75} /> 移除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {snapshot.external_folders.length > 0 && (
            <div className="vault-ext-search-row">
              <div className="studio-search-box vault-ext-search">
                <Search size={13} strokeWidth={1.75} className="studio-search-ico" />
                <input
                  type="search"
                  className="text-in studio-search-in"
                  value={extQuery}
                  placeholder="检索已挂载外部目录中的 Markdown 文档…"
                  aria-label="搜索外部文档"
                  onChange={(e) => setExtQuery(e.target.value)}
                />
              </div>
              <span className="settings-inline-meta mono">{extDocs.length} 篇可导入</span>
            </div>
          )}

          <div className="vault-ext-list">
            {extLoading && extDocs.length === 0 ? (
              <div className="vault-empty">正在加载外部文档列表…</div>
            ) : extDocs.length === 0 ? (
              <div className="vault-empty">
                {snapshot.external_folders.length === 0
                  ? '还没有添加外部文件夹。输入本地文件夹路径即可浏览其中的 Markdown 文档。'
                  : '没有匹配的外部 Markdown 文档。'}
              </div>
            ) : (
              extDocs.map((doc) => {
                const busy = importingPath === doc.abs_path;
                return (
                  <div key={doc.abs_path} className="settings-flat-item">
                    <div className="settings-flat-item-main">
                      <div className="settings-flat-title-line">
                        <FileText size={13} strokeWidth={1.75} />
                        <strong>{doc.title}</strong>
                      </div>
                      <div className="settings-inline-meta mono">
                        {doc.folder_label} · {doc.rel_path} · {fmtBytes(doc.size_bytes)} ·{' '}
                        {fmtAgo(doc.mtime_ms)}
                      </div>
                    </div>
                    <div className="settings-flat-item-actions">
                      {doc.already_imported_topic_id ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onOpenTopic(doc.already_imported_topic_id!)}
                        >
                          已导入 · 打开 <ArrowUpRight size={12} strokeWidth={1.75} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm btn-solid"
                          disabled={Boolean(importingPath)}
                          onClick={() => void handleImportExternal(doc)}
                        >
                          <Import size={12} strokeWidth={1.75} />
                          <span>{busy ? '导入中…' : '导入阅读'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {showSemantic && (
        <section className={`settings-subblock${searchHitCls}`} aria-label="相似内容关联推荐">
          <div className="settings-subblock-head">
            <div>
              <strong>相似内容关联推荐</strong>
              <small>自动找出主题相近、但尚未互相链接的文章与笔记，方便你用 [[双链]] 把它们串起来。</small>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={semanticLoading}
              onClick={() => void loadSemanticInsights()}
            >
              <Sparkles size={13} strokeWidth={1.75} />
              <span>
                {semanticLoading ? '扫描中…' : semanticInsights ? '重新扫描' : '扫描相似内容'}
              </span>
            </button>
          </div>

          {semanticInsights &&
            (semanticInsights.concept_links.length === 0 ? (
              <div className="vault-empty">当前相关度较高的文章和笔记都已建立链接，暂无新的推荐。</div>
            ) : (
              <div className="settings-flat-list">
                {semanticInsights.concept_links.slice(0, 8).map((link) => (
                  <div
                    key={`${link.source_id}-${link.target_id}`}
                    className="settings-flat-item"
                  >
                    <div className="settings-flat-item-main">
                      <div className="settings-flat-title-line">
                        <span className="settings-inline-meta mono">
                          {Math.round(link.similarity * 100)}%
                        </span>
                        <strong>{link.source_title}</strong>
                        <Link2 size={12} strokeWidth={1.75} />
                        <strong>{link.target_title}</strong>
                      </div>
                      {link.shared_terms.length > 0 && (
                        <div className="settings-inline-meta mono">
                          共同关键词：{link.shared_terms.slice(0, 6).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="settings-flat-item-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void navigator.clipboard
                            ?.writeText(`[[${link.target_title}]]`)
                            .then(() => toast(`已复制双链 [[${link.target_title}]]`))
                        }
                      >
                        复制双链
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          link.source_kind === 'note'
                            ? onOpenNote(link.source_id)
                            : onOpenTopic(link.source_id)
                        }
                      >
                        打开文章
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
        </section>
      )}

      <VaultFileDialog
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onOpenTopic={onOpenTopic}
        onOpenNote={onOpenNote}
        toast={toast}
      />

      <ConfirmDialog
        open={Boolean(removeFolderTarget)}
        title="移除外部文件夹"
        message={
          <>
            确定移除「<strong>{removeFolderTarget?.label}</strong>」的关联吗？不会删除硬盘上的原始文件，已导入的文章也会完整保留。
          </>
        }
        confirmLabel="移除关联"
        danger
        onConfirm={() => void handleConfirmRemoveFolder()}
        onClose={() => setRemoveFolderTarget(null)}
      />
    </div>
  );
}
