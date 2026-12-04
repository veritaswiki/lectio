import { Folder, FileText, FolderTree, Layers, Search } from 'lucide-react';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { collectBranchWithDepth, listValidMoveTargets } from '../../shared/knowledgeTree.ts';
import type { Topic } from '../../shared/types.ts';
import { Dialog } from '../ui/Dialog.tsx';

export interface MoveElementTarget {
  kind: 'topic' | 'card' | 'topic-batch';
  id: string;
  ids?: string[];
  title: string;
  currentParentId: string | null;
}

export interface MoveElementDialogProps {
  target: MoveElementTarget | null;
  topics: Topic[];
  onMove: (target: MoveElementTarget, destinationParentId: string | null) => Promise<void>;
  onClose: () => void;
}

export function MoveElementDialog({
  target,
  topics,
  onMove,
  onClose,
}: MoveElementDialogProps) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target) setQuery('');
  }, [target]);

  const lastTargetRef = useRef<MoveElementTarget | null>(null);
  if (target) lastTargetRef.current = target;
  const displayTarget = target ?? lastTargetRef.current;

  const candidates = useMemo(() => {
    if (!displayTarget) return [];
    const needle = query.trim().toLowerCase();

    if (displayTarget.kind === 'topic') {
      const ordered = listValidMoveTargets(topics, displayTarget.id);
      return ordered.filter((item) => {
        if (!needle) return true;
        return `${item.title} ${item.pathLabel}`.toLowerCase().includes(needle);
      });
    }

    // For card or topic-batch, build full tree order via listValidMoveTargets with an empty sentinel,
    // then exclude forbidden subtrees for batch topic moves (and exclude root for single cards).
    const forbidden = new Set<string>();
    if (displayTarget.kind === 'topic-batch') {
      for (const movingId of displayTarget.ids ?? []) {
        for (const entry of collectBranchWithDepth(movingId, topics)) {
          forbidden.add(entry.topic.id);
        }
      }
    }

    const ordered = listValidMoveTargets(topics, '__none__');
    return ordered.filter((item) => {
      if (displayTarget.kind === 'card' && item.id === null) return false;
      if (item.id && forbidden.has(item.id)) return false;
      if (!needle) return true;
      return `${item.title} ${item.pathLabel}`.toLowerCase().includes(needle);
    });
  }, [displayTarget, query, topics]);

  if (!displayTarget) return null;

  return (
    <Dialog
      open={Boolean(target)}
      onClose={onClose}
      title={
        displayTarget.kind === 'topic-batch'
          ? `批量移动元素 · ${displayTarget.ids?.length ?? 0} 项`
          : `移动元素 · ${displayTarget.title}`
      }
      subtitle="按知识树层级浏览并重新归属位置（自动防止循环嵌套）"
      size="md"
    >
      <div className="sm-move-body">
        <div className="sm-move-search">
          <Search size={13} strokeWidth={1.75} />
          <input
            type="search"
            className="text-in"
            autoFocus
            value={query}
            placeholder="搜索目标文件夹、概念或父主题…"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="sm-move-list">
          {candidates.map((item) => {
            const isCurrent =
              displayTarget.kind !== 'topic-batch' && item.id === displayTarget.currentParentId;
            const visualIndent = needleIndent(query, item.depth);
            return (
              <button
                key={item.id ?? '__root__'}
                type="button"
                className={`sm-move-row${isCurrent ? ' is-current' : ''}`}
                style={{ '--move-depth': visualIndent } as CSSProperties}
                disabled={busy || isCurrent}
                onClick={() => {
                  if (!target || isCurrent) return;
                  setBusy(true);
                  void onMove(target, item.id)
                    .then(() => onClose())
                    .finally(() => setBusy(false));
                }}
              >
                <span className="sm-move-icon">
                  {item.id === null ? (
                    <FolderTree size={13} strokeWidth={1.75} />
                  ) : item.isConcept ? (
                    <Layers size={13} strokeWidth={1.75} />
                  ) : item.isFolder ? (
                    <Folder size={13} strokeWidth={1.75} />
                  ) : (
                    <FileText size={12} strokeWidth={1.75} />
                  )}
                </span>
                <span className="sm-move-copy">
                  <span className="sm-move-title">{item.title}</span>
                  <span className="sm-move-path">{item.pathLabel}</span>
                </span>
                <span className="sm-move-badge mono tabular-nums">
                  {isCurrent ? '当前位置' : `第 ${item.depth + 1} 层`}
                </span>
              </button>
            );
          })}
          {candidates.length === 0 && (
            <div className="mini-formation-empty">没有匹配的目标节点</div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function needleIndent(query: string, depth: number): number {
  if (query.trim().length > 0) return 0;
  return Math.max(0, depth);
}
