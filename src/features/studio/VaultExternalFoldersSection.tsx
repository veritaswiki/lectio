import { ArrowUpRight, FileText, FolderPlus, Import, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ExternalDocEntry, ExternalFolder } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtAgo, fmtBytes } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface VaultExternalFoldersSectionProps {
  externalFolders: ExternalFolder[];
  searchHitCls: string;
  onRefreshSnapshot: () => Promise<unknown>;
  onLoadVaultStatus: () => Promise<void>;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

export function VaultExternalFoldersSection({
  externalFolders,
  searchHitCls,
  onRefreshSnapshot,
  onLoadVaultStatus,
  onOpenTopic,
  toast,
}: VaultExternalFoldersSectionProps) {
  const [folderPath, setFolderPath] = useState('');
  const [folderLabel, setFolderLabel] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [removeFolderTarget, setRemoveFolderTarget] = useState<ExternalFolder | null>(null);

  const [extQuery, setExtQuery] = useState('');
  const [extDocs, setExtDocs] = useState<ExternalDocEntry[]>([]);
  const [extLoading, setExtLoading] = useState(false);
  const [importingPath, setImportingPath] = useState<string | null>(null);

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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadExternalDocs(extQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [extQuery, loadExternalDocs, externalFolders.length]);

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
        await Promise.all([onRefreshSnapshot(), loadExternalDocs(extQuery), onLoadVaultStatus()]);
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
      onLoadVaultStatus,
      onOpenTopic,
      onRefreshSnapshot,
      toast,
    ],
  );

  return (
    <>
      <section className={`settings-subblock${searchHitCls}`} aria-label="关联外部本地文件夹">
        <div className="settings-subblock-head">
          <div>
            <strong>关联外部本地文件夹（只读）</strong>
            <small>添加电脑上的 Markdown 笔记或论文文件夹（只读不改动原文件），需要时可一键导入阅读。</small>
          </div>
          <span className="settings-inline-meta mono">
            {externalFolders.length} 个文件夹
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

        {externalFolders.length > 0 && (
          <div className="settings-flat-list">
            {externalFolders.map((folder) => (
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

        {externalFolders.length > 0 && (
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
              {externalFolders.length === 0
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
    </>
  );
}
