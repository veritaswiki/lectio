import { Copy, Download, HardDrive, Import, RefreshCw, Search, Upload } from 'lucide-react';
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExternalImportResult,
  VaultFileNode,
  VaultStatus,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage, fmtAgo, fmtBytes } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { VaultExternalFoldersSection } from './VaultExternalFoldersSection.tsx';
import { VaultFileDialog } from './VaultFileDialog.tsx';
import { VaultSemanticSection } from './VaultSemanticSection.tsx';
import {
  ALL_VAULT_PANELS,
  deriveImportDeckName,
  type ExternalImportFormat,
  filterVaultFiles,
  formatImportSummary,
  formatVaultStatusSummary,
  IMPORT_FORMAT_LABELS,
  IMPORT_FORMAT_OPTIONS,
  VAULT_FILTER_OPTIONS,
  VAULT_TIER_LABELS,
  type VaultAdvancedPanel,
  type VaultFilter,
} from './vaultStudioModel.ts';

export type { VaultAdvancedPanel } from './vaultStudioModel.ts';

export interface VaultStudioProps {
  snapshot: WorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenQuickCapture: () => void;
  toast: ToastFn;
  hideHero?: boolean;
  visiblePanels?: readonly VaultAdvancedPanel[];
  highlightSearchHits?: boolean;
}

export function VaultStudio({
  snapshot,
  onRefreshSnapshot,
  onOpenTopic,
  onOpenNote,
  toast,
  hideHero = false,
  visiblePanels = ALL_VAULT_PANELS,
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
  const [importFormat, setImportFormat] = useState<ExternalImportFormat>('auto');
  const [importDeck, setImportDeck] = useState('外部导入');
  const [importContent, setImportContent] = useState('');
  const [replayRevlog, setReplayRevlog] = useState(true);
  const [importingBundle, setImportingBundle] = useState(false);
  const [lastImportResult, setLastImportResult] = useState<ExternalImportResult | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const loadVaultStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      setStatus(await api.getVaultStatus());
    } catch (err) {
      setStatusError(errorMessage(err, '获取本地文件夹状态失败'));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hideHero || showFiles) void loadVaultStatus();
  }, [hideHero, loadVaultStatus, showFiles]);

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

  const handlePickImportFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void file.text().then((txt) => {
      setImportContent(txt);
      setImportDeck((prev) => deriveImportDeckName(file.name, prev));
      toast(`已载入文件 ${file.name} (${fmtBytes(file.size)})`);
    });
    e.target.value = '';
  };

  const filteredFiles = useMemo(
    () => filterVaultFiles(status?.files ?? [], tierFilter, fileQuery),
    [fileQuery, status?.files, tierFilter],
  );

  const exportLinks = [
    { href: api.getExportVaultZipUrl(), download: 'lectio-vault.zip', label: '导出 Markdown (.zip)' },
    { href: api.getExportAnkiTsvUrl(), download: 'lectio-anki.tsv', label: 'Anki (.tsv)' },
    { href: api.getExportRevlogUrl(), download: 'lectio-revlog.csv', label: '复习记录 (.csv)' },
    { href: api.exportBundleUrl, download: 'lectio-bundle.json', label: '全量数据 (.json)' },
  ];

  return (
    <div className="settings-vault-flat">
      {!hideHero && (
        <section className="settings-subblock" aria-label="本地文件夹概览与同步">
          <div className="settings-subblock-head">
            <div>
              <strong>本地 Markdown 文件夹</strong>
              <small className="mono">{formatVaultStatusSummary(status, fmtAgo)}</small>
            </div>
            <button type="button" className="btn btn-solid" disabled={syncing} onClick={() => void handleSyncVault()}>
              <RefreshCw size={14} strokeWidth={1.75} className={syncing ? 'is-spin' : ''} />
              <span>{syncing ? '正在同步…' : '立即双向同步'}</span>
            </button>
          </div>
          {statusError && <div className="banner is-error">{statusError}</div>}
          <div className="settings-path-line mono">
            <HardDrive size={13} strokeWidth={1.75} />
            <code>{status?.vault_dir || '读取路径中…'}</code>
            {status?.vault_dir && (
              <button type="button" className="btn-link" title="复制本地文件夹路径" onClick={() => void handleCopyVaultDir()}>
                <Copy size={12} strokeWidth={1.75} /> 复制
              </button>
            )}
          </div>
          <div className="sys-action-bar">
            {exportLinks.map((item) => (
              <a key={item.download} className="btn btn-sm" href={item.href} download={item.download}>
                <Download size={13} strokeWidth={1.75} /> {item.label}
              </a>
            ))}
          </div>
        </section>
      )}

      {showImporter && (
        <section className={`settings-subblock${searchHitCls}`} aria-label="导入外部笔记与卡片">
          <div className="settings-subblock-head">
            <div>
              <strong>导入外部笔记与卡片（Anki / Kindle）</strong>
              <small>上传或粘贴 Anki 导出的卡片文件（支持附带复习历史）或 Kindle 标注文件 My Clippings.txt，自动转换为文章与记忆卡片。</small>
            </div>
            <div>
              <input ref={importFileRef} type="file" accept=".tsv,.txt,.json,.csv" className="sr-only" onChange={handlePickImportFile} />
              <button type="button" className="btn btn-sm" onClick={() => importFileRef.current?.click()}>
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
                onChange={(e) => setImportFormat(e.target.value as ExternalImportFormat)}
              >
                {IMPORT_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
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
                <input type="checkbox" checked={replayRevlog} onChange={(e) => setReplayRevlog(e.target.checked)} />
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
                <span className="settings-inline-meta mono">上次导入：{formatImportSummary(lastImportResult)}</span>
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
                {status ? ` · 共 ${status.total_md_files} 篇文档 · 概览 ${status.overview_count} · 原始文件 ${status.raw_count}` : ''}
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
                <button key={file.rel_path} type="button" className="vault-file-row" onClick={() => setPreviewFile(file)}>
                  <span className="settings-tier-tag">{VAULT_TIER_LABELS[file.tier]}</span>
                  <span className="vault-file-main">
                    <span className="vault-file-path mono">{file.rel_path}</span>
                    {file.title && file.title !== file.rel_path && <span className="vault-file-title">{file.title}</span>}
                  </span>
                  <span className="vault-file-meta mono">{fmtBytes(file.size_bytes)} · {fmtAgo(file.updated_at)}</span>
                </button>
              ))
            )}
          </div>
        </section>
      )}

      {showFolders && (
        <VaultExternalFoldersSection
          externalFolders={snapshot.external_folders}
          searchHitCls={searchHitCls}
          onRefreshSnapshot={onRefreshSnapshot}
          onLoadVaultStatus={loadVaultStatus}
          onOpenTopic={onOpenTopic}
          toast={toast}
        />
      )}

      {showSemantic && (
        <VaultSemanticSection searchHitCls={searchHitCls} onOpenTopic={onOpenTopic} onOpenNote={onOpenNote} toast={toast} />
      )}

      <VaultFileDialog file={previewFile} onClose={() => setPreviewFile(null)} onOpenTopic={onOpenTopic} onOpenNote={onOpenNote} toast={toast} />
    </div>
  );
}
