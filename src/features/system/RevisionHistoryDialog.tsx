import { History, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  EntityRevision,
  RevisionEntityType,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtAgo, formatDateTime } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface RevisionHistoryDialogProps {
  open: boolean;
  onClose: () => void;
  entityType: RevisionEntityType;
  entityId: string;
  title: string;
  onRestored: (snapshot: WorkspaceSnapshot) => void | Promise<void>;
  onUndo?: () => Promise<void> | void;
  toast: ToastFn;
}

interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

interface DiffSummary {
  lines: DiffLine[];
  added: number;
  removed: number;
}

const ENTITY_LABELS: Record<RevisionEntityType, string> = {
  topic: '文档',
  card: '卡片',
  note: '原子笔记',
};

function friendlyReason(reason: string | null | undefined): string {
  const clean = (reason ?? '').trim();
  if (!clean) return '编辑正文';
  const lower = clean.toLowerCase();
  if (lower === 'edit' || lower === 'update' || lower === 'body_edit') return '编辑正文';
  if (lower === 'done' || lower === 'complete_done') return '完成归档';
  if (lower === 'dismiss' || lower === 'dismiss_topic') return '移出队列';
  if (lower === 'restore' || lower === 'restore_revision') return '回退版本';
  if (lower === 'rename') return '重命名';
  return clean;
}

function computeLineDiff(beforeText: string, afterText: string): DiffSummary {
  const beforeLines = beforeText === '' ? [] : beforeText.replace(/\r\n/g, '\n').split('\n');
  const afterLines = afterText === '' ? [] : afterText.replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix);
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix);

  const lines: DiffLine[] = [];
  for (let idx = 0; idx < prefix; idx += 1) {
    lines.push({ kind: 'same', text: beforeLines[idx] ?? '' });
  }

  let added = 0;
  let removed = 0;

  if (midBefore.length * midAfter.length <= 40_000) {
    const rows = midBefore.length;
    const cols = midAfter.length;
    const table: Uint16Array[] = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let col = cols - 1; col >= 0; col -= 1) {
        if (midBefore[row] === midAfter[col]) {
          table[row]![col] = table[row + 1]![col + 1]! + 1;
        } else {
          table[row]![col] = Math.max(table[row + 1]![col]!, table[row]![col + 1]!);
        }
      }
    }
    let row = 0;
    let col = 0;
    while (row < rows && col < cols) {
      if (midBefore[row] === midAfter[col]) {
        lines.push({ kind: 'same', text: midBefore[row] ?? '' });
        row += 1;
        col += 1;
      } else if (table[row + 1]![col]! >= table[row]![col + 1]!) {
        lines.push({ kind: 'del', text: midBefore[row] ?? '' });
        removed += 1;
        row += 1;
      } else {
        lines.push({ kind: 'add', text: midAfter[col] ?? '' });
        added += 1;
        col += 1;
      }
    }
    while (row < rows) {
      lines.push({ kind: 'del', text: midBefore[row] ?? '' });
      removed += 1;
      row += 1;
    }
    while (col < cols) {
      lines.push({ kind: 'add', text: midAfter[col] ?? '' });
      added += 1;
      col += 1;
    }
  } else {
    for (const line of midBefore) {
      lines.push({ kind: 'del', text: line });
      removed += 1;
    }
    for (const line of midAfter) {
      lines.push({ kind: 'add', text: line });
      added += 1;
    }
  }

  for (let idx = beforeLines.length - suffix; idx < beforeLines.length; idx += 1) {
    lines.push({ kind: 'same', text: beforeLines[idx] ?? '' });
  }

  return { lines, added, removed };
}

export function RevisionHistoryDialog({
  open,
  onClose,
  entityType,
  entityId,
  title,
  onRestored,
  onUndo,
  toast,
}: RevisionHistoryDialogProps) {
  const [revisions, setRevisions] = useState<EntityRevision[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const loadRevisions = useCallback(async () => {
    if (!entityId) return;
    setLoading(true);
    try {
      const res = await api.listRevisions(entityType, entityId, 50);
      setRevisions(res.revisions);
      setSelectedId((prev) =>
        prev && res.revisions.some((rev) => rev.id === prev)
          ? prev
          : res.revisions[0]?.id ?? null,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '加载修改历史失败'), true);
    } finally {
      setLoading(false);
    }
  }, [entityId, entityType, toast]);

  useEffect(() => {
    if (!open || !entityId) return;
    void loadRevisions();
  }, [entityId, loadRevisions, open]);

  const summaries = useMemo(() => {
    const map = new Map<string, DiffSummary>();
    for (const rev of revisions) {
      map.set(rev.id, computeLineDiff(rev.body_before ?? '', rev.body_after ?? ''));
    }
    return map;
  }, [revisions]);

  const selected = useMemo(
    () => revisions.find((rev) => rev.id === selectedId) ?? revisions[0] ?? null,
    [revisions, selectedId],
  );

  const selectedDiff = selected ? summaries.get(selected.id) ?? null : null;

  const handleRestore = useCallback(
    async (revision: EntityRevision) => {
      if (restoringId) return;
      setRestoringId(revision.id);
      try {
        const res = await api.restoreRevision(revision.id);
        await onRestored(res.snapshot);
        await loadRevisions();
        toast(`已将「${title || ENTITY_LABELS[entityType]}」回退至此次变更前`, {
          action: onUndo ? { label: '撤销', onClick: onUndo } : undefined,
        });
      } catch (err: unknown) {
        toast(errorMessage(err, '回退历史版本失败'), true);
      } finally {
        setRestoringId(null);
      }
    },
    [entityType, loadRevisions, onRestored, onUndo, restoringId, title, toast],
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`修改历史 · ${title || ENTITY_LABELS[entityType]}`}
      subtitle={`${ENTITY_LABELS[entityType]}历次正文与标题快照对照，支持无损回退至任意变更前状态`}
      size="lg"
      footer={
        <div className="rev-dialog-foot">
          <span className="muted-sm num">共 {revisions.length} 条版本记录</span>
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      }
    >
      <div className="rev-dialog-body">
        {loading ? (
          <div className="rev-empty-state">正在读取历史版本快照…</div>
        ) : revisions.length === 0 ? (
          <div className="rev-empty-state">
            <History size={18} strokeWidth={1.75} />
            <span>暂无修改历史记录。每次编辑正文、重命名或完成归档后会自动记录前后快照。</span>
          </div>
        ) : (
          <div className="rev-dialog-grid">
            <div className="rev-list-pane" role="listbox" aria-label="版本时间线">
              {revisions.map((rev, index) => {
                const diff = summaries.get(rev.id);
                const active = selected?.id === rev.id;
                return (
                  <button
                    key={rev.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`rev-list-item${active ? ' is-active' : ''}`}
                    onClick={() => setSelectedId(rev.id)}
                  >
                    <div className="rev-item-top">
                      <span className="rev-item-ver mono">#{revisions.length - index}</span>
                      <span className="rev-item-reason">{friendlyReason(rev.reason)}</span>
                      {diff && (
                        <span className="rev-item-stats mono">
                          <span className="is-add">+{diff.added}</span>
                          <span className="is-del">-{diff.removed}</span>
                        </span>
                      )}
                    </div>
                    <div className="rev-item-meta mono">
                      {formatDateTime(rev.created_at)} · {fmtAgo(rev.created_at)}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="rev-diff-pane">
              {selected && (
                <>
                  <div className="rev-diff-head">
                    <div className="rev-diff-head-info">
                      <strong>{friendlyReason(selected.reason)}</strong>
                      <span className="mono">
                        {formatDateTime(selected.created_at)} · {fmtAgo(selected.created_at)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-solid"
                      disabled={restoringId !== null}
                      onClick={() => void handleRestore(selected)}
                    >
                      <RotateCcw size={13} strokeWidth={1.75} />
                      <span>{restoringId === selected.id ? '回退中…' : '回退至变更前'}</span>
                    </button>
                  </div>

                  {selected.title_before !== selected.title_after && (
                    <div className="rev-title-diff">
                      <span className="rev-section-label">标题变化</span>
                      <div className="rev-diff-line is-del">
                        <span className="rev-diff-sig mono">-</span>
                        <span>{selected.title_before || '（空标题）'}</span>
                      </div>
                      <div className="rev-diff-line is-add">
                        <span className="rev-diff-sig mono">+</span>
                        <span>{selected.title_after || '（空标题）'}</span>
                      </div>
                    </div>
                  )}

                  <div className="rev-lines-wrap">
                    <div className="rev-lines-head">
                      <span className="rev-section-label">正文逐行对照（变更前 → 变更后）</span>
                      {selectedDiff && (
                        <span className="rev-item-stats mono">
                          <span className="is-add">+{selectedDiff.added} 行</span>
                          <span className="is-del">-{selectedDiff.removed} 行</span>
                        </span>
                      )}
                    </div>
                    <div className="rev-diff-lines">
                      {selectedDiff && selectedDiff.lines.length > 0 ? (
                        selectedDiff.lines.map((line, lineIdx) => (
                          <div
                            key={`${selected.id}-${lineIdx}`}
                            className={`rev-diff-line is-${line.kind}`}
                          >
                            <span className="rev-diff-sig mono">
                              {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                            </span>
                            <span className="rev-diff-text">{line.text || ' '}</span>
                          </div>
                        ))
                      ) : (
                        <div className="rev-diff-empty">本次修订正文无变化</div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
