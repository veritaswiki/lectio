import { RotateCcw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TrashEntityType, TrashItem, WorkspaceSnapshot } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog, Dialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtAgo, safeLabel, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface TrashDialogProps {
  open: boolean;
  onClose: () => void;
  onRestored: (snapshot: WorkspaceSnapshot) => void | Promise<void>;
  onMutated?: () => Promise<unknown> | void;
  onUndo?: () => Promise<void> | void;
  toast: ToastFn;
}

type TrashFilterKey = 'all' | 'topic' | 'card' | 'note' | 'extract' | 'other';

const PRIMARY_TYPES = new Set<TrashEntityType>(['topic', 'card', 'note', 'extract']);

const ENTITY_TYPE_LABELS: Record<TrashEntityType, string> = {
  topic: '主题',
  card: '卡片',
  note: '笔记',
  extract: '摘录',
  media: '影音',
  tag_schema: '结构表',
  tag_row: '表记录',
  exam_plan: '备考计划',
  sleep_log: '节律记录',
  incremental_task: '增量任务',
  external_folder: '外链目录',
};

const FILTER_PILLS: ReadonlyArray<{ key: TrashFilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'topic', label: '主题' },
  { key: 'card', label: '卡片' },
  { key: 'note', label: '笔记' },
  { key: 'extract', label: '摘录' },
  { key: 'other', label: '其他' },
];

function matchesFilter(entityType: TrashEntityType, filter: TrashFilterKey): boolean {
  if (filter === 'all') return true;
  if (filter === 'other') return !PRIMARY_TYPES.has(entityType);
  return entityType === filter;
}

export function TrashDialog({
  open,
  onClose,
  onRestored,
  onMutated,
  onUndo,
  toast,
}: TrashDialogProps) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TrashFilterKey>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<TrashItem | null>(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTrash();
      setItems(res.items);
    } catch (err: unknown) {
      toast(errorMessage(err, '加载垃圾箱失败'), true);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) {
      setConfirmEmpty(false);
      setPurgeTarget(null);
      return;
    }
    void loadTrash();
  }, [loadTrash, open]);

  const counts = useMemo(() => {
    const map: Record<TrashFilterKey, number> = {
      all: items.length,
      topic: 0,
      card: 0,
      note: 0,
      extract: 0,
      other: 0,
    };
    for (const item of items) {
      if (item.entity_type === 'topic') map.topic += 1;
      else if (item.entity_type === 'card') map.card += 1;
      else if (item.entity_type === 'note') map.note += 1;
      else if (item.entity_type === 'extract') map.extract += 1;
      else map.other += 1;
    }
    return map;
  }, [items]);

  const visibleItems = useMemo(() => {
    const cleanQuery = query.trim().toLowerCase();
    return items.filter((item) => {
      if (!matchesFilter(item.entity_type, filter)) return false;
      if (!cleanQuery) return true;
      const hay = `${item.title} ${item.summary} ${item.parent_hint ?? ''} ${ENTITY_TYPE_LABELS[item.entity_type]}`.toLowerCase();
      return hay.includes(cleanQuery);
    });
  }, [filter, items, query]);

  const handleRestore = useCallback(
    async (item: TrashItem) => {
      if (busyId || emptying) return;
      setBusyId(item.id);
      try {
        const res = await api.restoreTrashItem(item.id);
        setItems((prev) => prev.filter((entry) => entry.id !== item.id));
        await onRestored(res.snapshot);
        const label = safeLabel(res.restored.title || item.title, '已删除项');
        const extra = res.restored.restored_count > 1 ? `（含 ${res.restored.restored_count} 项关联内容）` : '';
        toast(`已从垃圾箱恢复「${label}」${extra}`, {
          action: onUndo ? { label: '撤销', onClick: onUndo } : undefined,
        });
      } catch (err: unknown) {
        toast(errorMessage(err, '恢复条目失败'), true);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, emptying, onRestored, onUndo, toast],
  );

  const handlePurge = useCallback(
    async (item: TrashItem) => {
      if (busyId || emptying) return;
      setBusyId(item.id);
      try {
        await api.purgeTrashItem(item.id);
        setItems((prev) => prev.filter((entry) => entry.id !== item.id));
        await onMutated?.();
        toast(`已彻底删除「${safeLabel(item.title, '未命名条目')}」`);
      } catch (err: unknown) {
        toast(errorMessage(err, '彻底删除失败'), true);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, emptying, onMutated, toast],
  );

  const handleEmptyTrash = useCallback(async () => {
    if (emptying || items.length === 0) return;
    setEmptying(true);
    try {
      const res = await api.emptyTrash();
      setItems([]);
      setConfirmEmpty(false);
      await onMutated?.();
      toast(`已清空垃圾箱（彻底移除 ${res.purged_count} 项）`);
    } catch (err: unknown) {
      toast(errorMessage(err, '清空垃圾箱失败'), true);
    } finally {
      setEmptying(false);
    }
  }, [emptying, items.length, onMutated, toast]);

  return (
    <>
      <Dialog
        open={open}
        onClose={
          purgeTarget
            ? () => setPurgeTarget(null)
            : confirmEmpty
              ? () => setConfirmEmpty(false)
              : onClose
        }
        title="垃圾箱"
        subtitle={`删除的主题、卡片、笔记与摘录均会保留在此，随时可一键还原（当前 ${items.length} 项）`}
        size="lg"
        footer={
          <div className="trash-dialog-foot">
            <span className="muted-sm num">
              {items.length === 0 ? '垃圾箱为空' : `显示 ${visibleItems.length} / ${items.length} 项`}
            </span>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>
        }
      >
        <div className="trash-dialog-shell">
          {items.length > 0 && (
            <>
              <div className="trash-dialog-toolbar">
                <div className="trash-search-wrap">
                  <Search size={14} strokeWidth={1.75} className="trash-search-icon" aria-hidden="true" />
                  <input
                    type="search"
                    className="text-in trash-search-in"
                    placeholder="按标题、摘要或来源筛选垃圾箱…"
                    value={query}
                    aria-label="筛选垃圾箱内容"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>

                <div className="trash-empty-ctrl">
                  <button
                    type="button"
                    className="btn btn-sm btn-danger is-danger-ghost is-danger"
                    disabled={loading || emptying}
                    onClick={() => setConfirmEmpty(true)}
                  >
                    <Trash2 size={13} strokeWidth={1.75} />
                    <span>{emptying ? '清空中…' : '清空垃圾箱'}</span>
                  </button>
                </div>
              </div>

              <div className="trash-filter-row" role="tablist" aria-label="按类型筛选垃圾箱">
                {FILTER_PILLS.map((pill) => {
                  const active = filter === pill.key;
                  const count = counts[pill.key];
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`trash-filter-pill${active ? ' is-active' : ''}`}
                      onClick={() => setFilter(pill.key)}
                    >
                      <span>{pill.label}</span>
                      {(pill.key === 'all' || count > 0) && <span className="num">{count}</span>}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <div className="trash-list">
            {loading ? (
              <div className="trash-empty-state">正在读取垃圾箱记录…</div>
            ) : visibleItems.length === 0 ? (
              <div className="trash-empty-state">
                {items.length === 0
                  ? '垃圾箱是空的。所有删改操作均受撤销栈与垃圾箱双重保护。'
                  : '当前筛选条件下没有匹配的已删除条目。'}
              </div>
            ) : (
              visibleItems.map((item) => {
                const isBusy = busyId === item.id;
                return (
                  <article key={item.id} className="trash-row">
                    <div className="trash-row-main">
                      <div className="trash-row-head">
                        <span className={`trash-type-badge is-${item.entity_type}`}>
                          {ENTITY_TYPE_LABELS[item.entity_type] ?? item.entity_type}
                        </span>
                        <strong className="trash-row-title">
                          {safeLabel(item.title, '未命名条目')}
                        </strong>
                        <span className="trash-row-time mono" title={new Date(item.deleted_at).toLocaleString('zh-CN')}>
                          {fmtAgo(item.deleted_at)}
                        </span>
                      </div>
                      {(item.summary || item.parent_hint) && (
                        <p className="trash-row-summary">
                          {item.parent_hint ? `原位置：${item.parent_hint}` : ''}
                          {item.parent_hint && item.summary ? ' · ' : ''}
                          {item.summary ? truncate(item.summary.replace(/\s+/g, ' '), 130) : ''}
                        </p>
                      )}
                    </div>
                    <div className="trash-row-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-solid"
                        disabled={isBusy || emptying}
                        onClick={() => void handleRestore(item)}
                      >
                        <RotateCcw size={12} strokeWidth={1.75} />
                        <span>{isBusy ? '恢复中…' : '恢复'}</span>
                      </button>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 1,
                          height: 14,
                          background: 'var(--border)',
                          margin: '0 4px',
                          flexShrink: 0,
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-danger is-danger-ghost is-danger"
                        disabled={isBusy || emptying}
                        onClick={() => setPurgeTarget(item)}
                      >
                        <Trash2 size={12} strokeWidth={1.75} />
                        <span>彻底删除</span>
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        title="彻底删除条目"
        message={
          purgeTarget ? (
            <>
              确定要彻底删除「
              <strong>{safeLabel(purgeTarget.title, '未命名条目')}</strong>
              」吗？此操作不可撤销，条目将从数据库永久移除，无法再通过垃圾箱或撤销栈恢复。
            </>
          ) : null
        }
        confirmLabel="确认彻底删除"
        danger
        onConfirm={async () => {
          if (purgeTarget) await handlePurge(purgeTarget);
        }}
        onClose={() => setPurgeTarget(null)}
      />

      <ConfirmDialog
        open={confirmEmpty}
        title="清空垃圾箱"
        message={
          <>
            确定要永久清空垃圾箱中的全部 <strong>{items.length}</strong>{' '}
            项内容吗？此操作不可撤销，所有已删除条目将从数据库彻底移除，无法再通过垃圾箱或撤销栈恢复。
          </>
        }
        confirmLabel="确认清空"
        danger
        onConfirm={handleEmptyTrash}
        onClose={() => setConfirmEmpty(false)}
      />
    </>
  );
}
