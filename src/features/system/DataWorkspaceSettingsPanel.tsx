import {
  Archive,
  BookOpen,
  ChevronRight,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  FolderSync,
  RefreshCw,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { SyncDeltaBundle } from '../../../shared/causalSync.ts';
import type {
  HealthStatus,
  SyncStatusPayload,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { WorkspaceMode } from '../../app/workspaceTypes.ts';
import { downloadBlob } from '../../lib/dom.ts';
import { useBiText } from '../../lib/i18n.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { PWAInstallButton } from '../../ui/PWAControls.tsx';
import { Skeleton } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  getVisibleVaultPanels,
  type SettingsSearchContext,
} from './settingsSearchIndex.ts';

const VaultStudio = lazy(() =>
  import('../studio/VaultStudio.tsx').then((m) => ({
    default: m.VaultStudio,
  })),
);

export interface DataWorkspaceSettingsPanelProps {
  snapshot: WorkspaceSnapshot;
  health: HealthStatus | null;
  syncStatus: SyncStatusPayload | null;
  onSyncStatusChange: (next: SyncStatusPayload) => void;
  onFetchHealth: () => Promise<void>;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenQuickCapture: () => void;
  onImportTextbook?: () => Promise<unknown>;
  onOpenTrash?: () => void;
  canUndo?: boolean;
  lastUndoLabel?: string | null;
  onUndo?: () => Promise<void> | void;
  onRefreshSnapshot: () => Promise<unknown>;
  onSnapshotReplace: (snap: WorkspaceSnapshot) => void;
  onNavigate: (mode: WorkspaceMode) => void;
  expandAdvancedInitially?: boolean;
  search: SettingsSearchContext;
  groupBanner?: ReactNode;
  toast: ToastFn;
}

export function DataWorkspaceSettingsPanel({
  snapshot,
  health,
  syncStatus,
  onSyncStatusChange,
  onFetchHealth,
  onOpenTopic,
  onOpenNote,
  onOpenQuickCapture,
  onImportTextbook,
  onOpenTrash,
  canUndo,
  lastUndoLabel,
  onUndo,
  onRefreshSnapshot,
  onSnapshotReplace,
  onNavigate,
  expandAdvancedInitially = false,
  search,
  groupBanner,
  toast,
}: DataWorkspaceSettingsPanelProps) {
  const { isSearching, matchedIds, showItem, hitClass } = search;
  const L = useBiText();
  const tel = snapshot.telemetry;
  const engine = snapshot.engine;

  const [dataAdvOpen, setDataAdvOpen] = useState(expandAdvancedInitially);
  const [dangerOpen, setDangerOpen] = useState(false);
  const [mergeDraft, setMergeDraft] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [resetKind, setResetKind] = useState<'starter' | 'blank' | null>(null);
  const syncFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (expandAdvancedInitially) {
      setDataAdvOpen(true);
    }
  }, [expandAdvancedInitially]);

  const textbookLessonCount = snapshot.topics.filter(
    (t) => !t.is_folder && /^第\s*[1-6]\s*课/.test(t.title),
  ).length;
  const textbookNyuCount = snapshot.topics.filter(
    (t) => !t.is_folder && t.title.includes('(NYU)'),
  ).length;
  const textbookInstalled = textbookLessonCount >= 6 && textbookNyuCount >= 4;
  const trashCount = tel.trash_count ?? 0;
  const undoCount = tel.undo_available ?? 0;
  const effectiveCanUndo = canUndo ?? undoCount > 0;
  const effectiveUndoLabel = lastUndoLabel ?? tel.last_undo_label ?? null;

  const handleImportTextbookAction = useCallback(async () => {
    setBusyAction('textbook');
    try {
      if (onImportTextbook) {
        await onImportTextbook();
      } else {
        const res = await api.importTextbook();
        onSnapshotReplace(res.snapshot);
        toast(
          res.added_topics > 0
            ? `已导入内置教程与原著（新增 ${res.added_topics} 篇文档 · ${res.added_cards} 张卡）`
            : '内置教程与 NYU 原著均已在书库中',
        );
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '导入内置教程失败'), true);
    } finally {
      setBusyAction(null);
    }
  }, [onImportTextbook, onSnapshotReplace, toast]);

  const handleSyncVault = async () => {
    setBusyAction('vault');
    try {
      const res = await api.syncVault(true);
      await Promise.all([onRefreshSnapshot(), onFetchHealth()]);
      toast(`本地文件夹同步完成：写入 ${res.written_files} 个 · 读回 ${res.pulled_updates} 处更新`);
    } catch (err: unknown) {
      toast(errorMessage(err, '本地文件夹同步失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyVaultPath = async () => {
    if (!engine.mirror_dir) return;
    try {
      await navigator.clipboard.writeText(engine.mirror_dir);
      toast('已复制本地文件夹路径');
    } catch {
      toast('复制路径失败', true);
    }
  };

  const handleExportSyncDelta = async () => {
    setBusyAction('sync-export');
    try {
      const bundle = await api.exportSyncDelta(0);
      downloadBlob(
        JSON.stringify(bundle, null, 2),
        `lectio-sync-${bundle.source_device_id}.json`,
        'application/json',
      );
      toast(`已导出多设备同步包（共 ${bundle.events.length} 条记录）`);
    } catch (err: unknown) {
      toast(errorMessage(err, '导出多设备同步包失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleMergeSyncDelta = async (rawJson: string) => {
    if (!rawJson.trim()) return;
    setBusyAction('sync-merge');
    try {
      const bundle = JSON.parse(rawJson) as SyncDeltaBundle;
      const res = await api.mergeSyncDelta(bundle);
      onSyncStatusChange(res.status);
      setMergeDraft('');
      await Promise.all([onRefreshSnapshot(), onFetchHealth()]);
      toast(
        `同步合并完成：新增 ${res.applied} 条记录，跳过重复 ${res.duplicates} 条${
          res.replayed_engine ? '，已自动更新记忆进度' : ''
        }`,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '读取或合并同步包失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetWorkspace = async (includeStarter: boolean) => {
    setBusyAction('reset');
    try {
      const nextSnap = await api.resetWorkspace(includeStarter);
      onSnapshotReplace(nextSnap);
      await onFetchHealth();
      toast(includeStarter ? '已重置为官方示例工作区' : '已清空为空白工作区');
      onNavigate('read');
    } catch (err: unknown) {
      toast(errorMessage(err, '重置工作区失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const visibleVaultPanels = useMemo(
    () => getVisibleVaultPanels(isSearching, matchedIds),
    [isSearching, matchedIds],
  );
  const dataHasVaultAdvMatch =
    matchedIds.has('data.importer') ||
    matchedIds.has('data.vaultFiles') ||
    matchedIds.has('data.externalFolders') ||
    matchedIds.has('data.semanticLinks');
  const dataHasAdvMatch = dataHasVaultAdvMatch || matchedIds.has('data.causalSync');
  const dataHasDangerMatch = matchedIds.has('data.dangerReset');

  const showBasic =
    showItem('data.vaultSync') ||
    showItem('data.export') ||
    showItem('data.textbook') ||
    showItem('data.recovery');
  const showAdvanced = !isSearching || dataHasAdvMatch;
  const showDanger = !isSearching || dataHasDangerMatch;

  return (
    <div className="settings-stack">
      {groupBanner}

      {showBasic && (
        <section className="settings-group" aria-label={L('基础数据与同步', 'Data & Sync')}>
          {showItem('data.vaultSync') && (
            <div className={`settings-row is-stack-sm${hitClass('data.vaultSync')}`}>
              <div className="settings-row-info">
                <strong>{L('本地 Markdown 文件夹同步与桌面安装', 'Local Markdown Vault Sync & Desktop Install')}</strong>
                <small className="mono">
                  {L(`已同步 ${health?.vault_file_count ?? engine.mirror_file_count} 个文件`, `${health?.vault_file_count ?? engine.mirror_file_count} files synced`)} · {engine.mirror_dir}
                </small>
              </div>
              <div className="settings-row-ctrl">
                <button type="button" className="btn btn-solid" disabled={busyAction !== null} onClick={() => void handleSyncVault()}>
                  <FolderSync size={14} strokeWidth={1.75} />
                  <span>{busyAction === 'vault' ? L('同步中…', 'Syncing…') : L('立即双向同步', 'Sync Vault Now')}</span>
                </button>
                <button type="button" className="btn" title={L('复制本地文件夹路径', 'Copy vault path')} onClick={() => void handleCopyVaultPath()}>
                  <Copy size={13} strokeWidth={1.75} /> {L('复制路径', 'Copy Path')}
                </button>
                <PWAInstallButton />
              </div>
            </div>
          )}

          {showItem('data.export') && (
            <div className={`settings-subblock${hitClass('data.export')}`}>
              <div className="settings-subblock-head">
                <div>
                  <strong>{L('导出数据与本地备份', 'Export Data & Local Backups')}</strong>
                  <small>{L('随时导出全部文章、生词、卡片与复习记录，数据完全属于你', 'Export all topics, lexicon, cards, and review logs anytime')}</small>
                </div>
              </div>

              <div className="settings-export-list">
                <a className="settings-export-row" href={api.getExportVaultZipUrl()} download="lectio-vault.zip">
                  <Archive size={15} strokeWidth={1.75} />
                  <span className="settings-export-copy">
                    <strong>{L('Markdown 文件夹包 (.zip)', 'Markdown Vault Archive (.zip)')}</strong>
                    <small>{L('全部文章、笔记与词库，可直接用 Obsidian 等软件打开', 'All topics, notes, and lexicon ready for Obsidian or plain-text editors')}</small>
                  </span>
                  <Download size={14} strokeWidth={1.75} className="export-arrow" />
                </a>
                <a className="settings-export-row" href={api.getExportAnkiTsvUrl()} download="lectio-anki.tsv">
                  <FileSpreadsheet size={15} strokeWidth={1.75} />
                  <span className="settings-export-copy">
                    <strong>{L('Anki 卡片包 (.tsv)', 'Anki Flashcards (.tsv)')}</strong>
                    <small>{L('通用制表符表格格式，可直接导入 Anki', 'Tab-separated export ready to import into Anki')}</small>
                  </span>
                  <Download size={14} strokeWidth={1.75} className="export-arrow" />
                </a>
                <a className="settings-export-row" href={api.getExportRevlogUrl()} download="lectio-revlog.csv">
                  <FileSpreadsheet size={15} strokeWidth={1.75} />
                  <span className="settings-export-copy">
                    <strong>{L('复习记录 (.csv)', 'Review History (.csv)')}</strong>
                    <small>{L('完整的每次复习时间与评分记录，方便离线分析', 'Complete timestamped review log for offline analysis')}</small>
                  </span>
                  <Download size={14} strokeWidth={1.75} className="export-arrow" />
                </a>
                <a className="settings-export-row" href={api.getExportProjectZipUrl()} download="lectio-project.zip">
                  <Database size={15} strokeWidth={1.75} />
                  <span className="settings-export-copy">
                    <strong>{L('完整本地备份 (.zip)', 'Full Local Backup (.zip)')}</strong>
                    <small>{L('包含数据库、Markdown 文件与图片附件的整库备份', 'SQLite database, Markdown vault, and media attachments')}</small>
                  </span>
                  <Download size={14} strokeWidth={1.75} className="export-arrow" />
                </a>
                <a className="settings-export-row" href={api.exportBundleUrl} download="lectio-bundle.json">
                  <Database size={15} strokeWidth={1.75} />
                  <span className="settings-export-copy">
                    <strong>{L('全量数据文件 (.json)', 'Structured JSON Bundle (.json)')}</strong>
                    <small>{L('结构化全量备份，便于脚本处理与跨版本迁移', 'Full structured JSON export for scripting and migration')}</small>
                  </span>
                  <Download size={14} strokeWidth={1.75} className="export-arrow" />
                </a>
              </div>
            </div>
          )}

          {showItem('data.textbook') && (
            <div className={`settings-row${hitClass('data.textbook')}`}>
              <div className="settings-row-info">
                <strong>{L('内置入门教程与经典原著', 'Built-in Handbook & Classic Texts')}</strong>
                <small>
                  {L('包含 6 节使用教程与 4 篇 NYU 英文哲学原著（重复点击不会覆盖已有内容）', '6 guided lessons + 4 NYU philosophy readings (non-destructive import)')} ·{' '}
                  <span className="mono">
                    {textbookInstalled
                      ? L('已完整导入', 'Installed')
                      : textbookLessonCount > 0 || textbookNyuCount > 0
                        ? L(`已导入 ${textbookLessonCount}/6 课 · ${textbookNyuCount}/4 篇 NYU`, `${textbookLessonCount}/6 lessons · ${textbookNyuCount}/4 NYU`)
                        : L('尚未导入', 'Not imported')}
                  </span>
                </small>
              </div>
              <button type="button" className="btn" disabled={busyAction !== null} onClick={() => void handleImportTextbookAction()}>
                <BookOpen size={14} strokeWidth={1.75} />
                <span>{busyAction === 'textbook' ? L('导入中…', 'Importing…') : textbookInstalled ? L('打开第 1 课', 'Open Lesson 1') : L('导入教程与原著', 'Import Handbook')}</span>
              </button>
            </div>
          )}

          {showItem('data.recovery') && (
            <div className={`settings-row${hitClass('data.recovery')}`}>
              <div className="settings-row-info">
                <strong>{L('垃圾箱与撤销恢复', 'Trash & Undo Recovery')}</strong>
                <small>
                  <span className="mono">{L(`垃圾箱 ${trashCount} 项 · 可撤销 ${undoCount} 步`, `Trash ${trashCount} · Undo ${undoCount}`)}</span>
                  {effectiveUndoLabel ? ` · ${L('最近可撤销：', 'Latest: ')}${effectiveUndoLabel}` : L(' · 删除的内容会先移入垃圾箱', ' · Deleted items move to trash first')}
                </small>
              </div>
              <div className="settings-row-ctrl">
                {onOpenTrash && (
                  <button type="button" className="btn" onClick={onOpenTrash}>
                    <Trash2 size={13} strokeWidth={1.75} />
                    <span>{L('打开垃圾箱', 'Open Trash')}{trashCount > 0 ? ` (${trashCount})` : ''}</span>
                  </button>
                )}
                {onUndo && (
                  <button
                    type="button"
                    className="btn"
                    disabled={!effectiveCanUndo}
                    title={effectiveUndoLabel ? `${L('撤销：', 'Undo: ')}${effectiveUndoLabel} (⌘Z)` : L('当前无可撤销操作 (⌘Z)', 'Nothing to undo (⌘Z)')}
                    onClick={() => void onUndo()}
                  >
                    <Undo2 size={13} strokeWidth={1.75} />
                    <span>{L('撤销上一步', 'Undo Last')}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {showAdvanced && (
        <details
          className="settings-advanced"
          open={isSearching ? dataHasAdvMatch : dataAdvOpen}
          onToggle={(e) => {
            if (!isSearching) setDataAdvOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title">{L('高级选项', 'Advanced Options')}</span>
            <span className="settings-advanced-caption">
              {L('导入外部笔记、浏览本地文件、关联外部文件夹与多设备同步', 'External import, vault file browser, linked folders & multi-device delta sync')}
            </span>
          </summary>

          <div className="settings-advanced-body">
            {visibleVaultPanels.length > 0 && (
              <div className="settings-vault-wrap">
                <Suspense
                  fallback={
                    <div className="settings-subblock" role="status" aria-label="正在加载本地文件工具">
                      <div className="ui-skeleton-stack">
                        <Skeleton height={16} width="32%" />
                        <Skeleton height={12} width="56%" />
                        <Skeleton height={120} width="100%" rounded="md" />
                      </div>
                    </div>
                  }
                >
                  <VaultStudio
                    snapshot={snapshot}
                    onRefreshSnapshot={onRefreshSnapshot}
                    onOpenTopic={onOpenTopic}
                    onOpenNote={onOpenNote}
                    onOpenQuickCapture={onOpenQuickCapture}
                    hideHero
                    visiblePanels={visibleVaultPanels}
                    highlightSearchHits={isSearching}
                    toast={toast}
                  />
                </Suspense>
              </div>
            )}

            {showItem('data.causalSync') && (
              <section
                className={`settings-subblock${hitClass('data.causalSync')}`}
                aria-label="多设备增量同步"
              >
                <div className="settings-subblock-head">
                  <div>
                    <strong>多设备增量同步</strong>
                    <small>
                      将复习与学习变动导出为同步包，在另一台设备导入后自动合并去重并更新记忆进度
                    </small>
                  </div>
                  <span className="settings-inline-meta mono">
                    {syncStatus?.device_id ?? '本机设备'} · {syncStatus?.total_events ?? 0} 条记录
                  </span>
                </div>

                <div className="settings-stat-strip is-4col mono">
                  <div className="settings-stat-cell">
                    <small>本机设备标识</small>
                    <strong>{syncStatus?.device_id ?? '-'}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>累计变更记录</small>
                    <strong>{syncStatus?.total_events ?? 0}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>复习变更记录</small>
                    <strong>{syncStatus?.review_events ?? 0}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>上次合并时间</small>
                    <strong>
                      {syncStatus?.last_merged_at
                        ? new Date(syncStatus.last_merged_at).toLocaleTimeString('zh-CN')
                        : '尚未合并'}
                    </strong>
                  </div>
                </div>

                <div className="sys-action-bar">
                  <button
                    type="button"
                    className="btn btn-sm btn-solid"
                    disabled={busyAction !== null}
                    onClick={() => void handleExportSyncDelta()}
                  >
                    <Download size={13} strokeWidth={1.75} />
                    <span>
                      {busyAction === 'sync-export' ? '导出中…' : '导出增量同步包 (.json)'}
                    </span>
                  </button>

                  <input
                    ref={syncFileRef}
                    type="file"
                    accept=".json"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void file.text().then((txt) => void handleMergeSyncDelta(txt));
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => syncFileRef.current?.click()}
                  >
                    <RefreshCw size={13} strokeWidth={1.75} /> 导入并合并同步包
                  </button>
                </div>

                <div className="sync-merge-box">
                  <textarea
                    className="adv-textarea mono"
                    rows={3}
                    value={mergeDraft}
                    onChange={(e) => setMergeDraft(e.target.value)}
                    placeholder="也可以直接粘贴其他设备导出的同步包 JSON 内容…"
                  />
                  {mergeDraft.trim() && (
                    <button
                      type="button"
                      className="btn btn-sm btn-solid"
                      disabled={busyAction !== null}
                      onClick={() => void handleMergeSyncDelta(mergeDraft)}
                    >
                      校验并合并粘贴的内容
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
        </details>
      )}

      {showDanger && (
        <details
          className="settings-advanced settings-danger-disclosure"
          open={isSearching ? dataHasDangerMatch : dangerOpen}
          onToggle={(e) => {
            if (!isSearching) setDangerOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title is-danger">{L('危险操作', 'Danger Zone')}</span>
            <span className="settings-advanced-caption">{L('恢复初始示例数据或清空全部内容', 'Reset to starter workspace or wipe all data')}</span>
          </summary>

          <div className="settings-advanced-body">
            <p className="settings-muted-note">
              {L('以下操作无法撤销，执行前建议先在上方「导出数据与本地备份」中保存一份备份。', 'These actions cannot be undone. Export a local backup above before proceeding.')}
            </p>
            <div className="sys-danger-actions">
              <button type="button" className="btn" disabled={busyAction !== null} onClick={() => setResetKind('starter')}>
                {L('恢复为示例工作区', 'Reset to Starter')}
              </button>
              <button type="button" className="btn btn-danger-solid" disabled={busyAction !== null} onClick={() => setResetKind('blank')}>
                <Trash2 size={14} strokeWidth={1.75} /> {L('清空为空白工作区', 'Wipe to Blank')}
              </button>
            </div>
          </div>
        </details>
      )}

      <ConfirmDialog
        open={resetKind !== null}
        title={resetKind === 'starter' ? '恢复为示例工作区？' : '清空为空白工作区？'}
        message={
          resetKind === 'starter'
            ? '将清空当前所有文章、摘录、笔记、生词与复习记录，并恢复为初始示例内容。此操作无法撤销。'
            : '将永久删除当前所有文章、摘录、笔记、生词与卡片，只保留空白书库。此操作无法撤销。'
        }
        confirmLabel={resetKind === 'starter' ? '确认恢复示例' : '确认彻底清空'}
        danger
        onConfirm={() => {
          if (resetKind) void handleResetWorkspace(resetKind === 'starter');
        }}
        onClose={() => setResetKind(null)}
      />
    </div>
  );
}
