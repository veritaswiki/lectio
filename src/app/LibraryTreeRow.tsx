import {
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Layers2,
  MoreHorizontal,
  Plus,
  SquareDashed,
  TextQuote,
} from 'lucide-react';
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { useScrollPreservingTransition } from '../ui/useScrollPreservingTransition.ts';
import {
  buildTreeRowClassName,
  isTopicBackedNode,
  treeNodeKindTooltip,
  treeNodeTitleTooltip,
  type LibraryNode,
} from './treeModel.ts';

export type DropTargetState = { id: string; pos: 'before' | 'inside' | 'after' } | null;

function renderNodeIcon(node: LibraryNode, isExpanded: boolean, hasChildren: boolean) {
  if (node.kind === 'folder') {
    return isExpanded && hasChildren ? (
      <FolderOpen size={14} strokeWidth={1.65} />
    ) : (
      <Folder size={14} strokeWidth={1.65} />
    );
  }
  if (node.kind === 'document') return <FileText size={14} strokeWidth={1.65} />;
  if (node.kind === 'extract') return <TextQuote size={13.5} strokeWidth={1.7} />;
  if (node.cardKind === 'cloze') return <SquareDashed size={13} strokeWidth={1.7} />;
  return <Layers2 size={13} strokeWidth={1.7} />;
}

export interface LibraryTreeRowProps {
  node: LibraryNode;
  depth: number;
  rowIdx: number;
  hoistDepthOffset: number;
  activeTopicId: string | null;
  activeCardId: string | null;
  activeTargetId: string | null;
  effectiveExpanded: ReadonlySet<string>;
  renamingId: string | null;
  renameDraft: string;
  editingExtractId?: string | null;
  extractNoteDraft?: string;
  onExtractNoteDraftChange?: (value: string) => void;
  onCommitEditExtract?: (extractId: string) => Promise<void>;
  onCancelEditExtract?: () => void;
  dragId: string | null;
  dropTarget: DropTargetState;
  onSetDragId: (id: string | null) => void;
  onSetDropTarget: (
    next: DropTargetState | ((cur: DropTargetState) => DropTargetState),
  ) => void;
  onSetDropRootHot: (hot: boolean) => void;
  onMoveTopic: (
    id: string,
    parentId: string | null,
    placement?: { beforeId?: string | null; afterId?: string | null },
  ) => Promise<void>;
  onActivateNode: (node: LibraryNode) => void;
  onRowKeyDown: (
    e: KeyboardEvent<HTMLDivElement>,
    node: LibraryNode,
    rowIdx: number,
    isExpanded: boolean,
  ) => void;
  onOpenMenuForNode: (node: LibraryNode, x: number, y: number) => void;
  onToggleExpand: (id: string) => void;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: (id: string) => Promise<void>;
  onCancelRename: () => void;
  toast: ToastFn;
}

export function LibraryTreeRow({
  node,
  depth,
  rowIdx,
  hoistDepthOffset,
  activeTopicId,
  activeCardId,
  activeTargetId,
  effectiveExpanded,
  renamingId,
  renameDraft,
  editingExtractId,
  extractNoteDraft,
  onExtractNoteDraftChange,
  onCommitEditExtract,
  onCancelEditExtract,
  dragId,
  dropTarget,
  onSetDragId,
  onSetDropTarget,
  onSetDropRootHot,
  onMoveTopic,
  onActivateNode,
  onRowKeyDown,
  onOpenMenuForNode,
  onToggleExpand,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  toast,
}: LibraryTreeRowProps) {
  const actualDepth = depth + hoistDepthOffset;
  const isFolder = node.kind === 'folder';
  const isCard = node.kind === 'card';
  const isTopicBacked = isTopicBackedNode(node);
  const hasChildren = node.children.length > 0;
  const isExpanded = hasChildren && effectiveExpanded.has(node.id);
  const isActive = isCard
    ? Boolean(activeCardId && node.id === activeCardId)
    : isTopicBacked && !isFolder && !activeCardId && node.id === activeTopicId;
  const isDismissed = isCard
    ? Boolean(node.card?.suspended)
    : isTopicBacked && !isFolder && node.topic.status !== 'open';
  const isRenaming = isTopicBacked && renamingId === node.id;
  const extractId = node.kind === 'extract' && node.extract ? node.extract.id : null;
  const isEditingExtract = extractId !== null && editingExtractId === extractId;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const inlineExtractInputRef = useRef<HTMLInputElement | null>(null);
  const skipExtractBlurRef = useRef(false);
  const { captureAnchor } = useScrollPreservingTransition(rowRef, isEditingExtract);

  useEffect(() => {
    if (!isEditingExtract) {
      skipExtractBlurRef.current = false;
      return;
    }
    captureAnchor();
    const input = inlineExtractInputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [captureAnchor, isEditingExtract]);

  return (
    <div
      ref={rowRef}
      role="treeitem"
      tabIndex={isActive || (!activeTargetId && rowIdx === 0) ? 0 : -1}
      data-tree-row={node.id}
      data-tree-kind={node.kind}
      data-card-kind={node.cardKind}
      data-tree-depth={actualDepth}
      aria-expanded={hasChildren ? isExpanded : undefined}
      aria-selected={isActive}
      className={buildTreeRowClassName(node, {
        isActive,
        isExpanded,
        isDismissed,
        dropPos: dropTarget?.id === node.id ? dropTarget.pos : null,
      })}
      style={{ '--tree-depth': depth } as CSSProperties}
      draggable={isTopicBacked && !isRenaming}
      onDragStart={(e) => {
        if (!isTopicBacked) return;
        onSetDragId(node.id);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', node.id);
      }}
      onDragOver={(e) => {
        if (!dragId || dragId === node.id || !isTopicBacked) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = (e.clientY - rect.top) / rect.height;
        onSetDropTarget({
          id: node.id,
          pos: ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside',
        });
      }}
      onDragLeave={() => onSetDropTarget((cur) => (cur?.id === node.id ? null : cur))}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const sourceId = dragId;
        const target = dropTarget;
        onSetDragId(null);
        onSetDropTarget(null);
        if (!sourceId || sourceId === node.id || !target || !isTopicBacked) return;
        const placement =
          target.pos === 'before'
            ? { beforeId: node.id }
            : target.pos === 'after'
              ? { afterId: node.id }
              : undefined;
        const nextParent = target.pos === 'inside' ? node.id : node.topic.parent_id;
        void onMoveTopic(sourceId, nextParent, placement).catch((err) =>
          toast(errorMessage(err, '移动失败'), true),
        );
      }}
      onDragEnd={() => {
        onSetDragId(null);
        onSetDropTarget(null);
        onSetDropRootHot(false);
      }}
      onClick={() => onActivateNode(node)}
      onKeyDown={(e) => onRowKeyDown(e, node, rowIdx, isExpanded)}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenuForNode(node, e.clientX, e.clientY);
      }}
    >
      {depth > 0 && (
        <span className="tree-guides" aria-hidden="true">
          {Array.from({ length: depth }).map((_, g) => (
            <span key={g} className="tree-guide-line" style={{ '--guide-col': g } as CSSProperties} />
          ))}
        </span>
      )}

      {hasChildren ? (
        <button
          type="button"
          className="tree-toggle"
          aria-label={isExpanded ? '收起' : '展开'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand(node.id);
          }}
        >
          <ChevronRight size={13} strokeWidth={1.75} className="tree-toggle-chevron" />
        </button>
      ) : (
        <span className="tree-toggle is-empty" aria-hidden="true" />
      )}

      <span className="tree-node-icon" title={treeNodeKindTooltip(node)} aria-hidden="true">
        {renderNodeIcon(node, isExpanded, hasChildren)}
      </span>

      {isRenaming ? (
        <input
          className="tree-rename-in"
          value={renameDraft}
          autoFocus
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onRenameDraftChange(e.target.value)}
          onBlur={() => void onCommitRename(node.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void onCommitRename(node.id);
            if (e.key === 'Escape') onCancelRename();
          }}
        />
      ) : isEditingExtract && extractId !== null ? (
        <input
          ref={inlineExtractInputRef}
          type="text"
          className="tree-extract-inline-edit"
          aria-label="编辑摘录批注"
          placeholder="输入摘录批注…"
          value={extractNoteDraft ?? ''}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => onExtractNoteDraftChange?.(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              skipExtractBlurRef.current = true;
              captureAnchor();
              void onCommitEditExtract?.(extractId);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              skipExtractBlurRef.current = true;
              captureAnchor();
              onCancelEditExtract?.();
            }
          }}
          onBlur={() => {
            if (skipExtractBlurRef.current) {
              skipExtractBlurRef.current = false;
              return;
            }
            captureAnchor();
            void onCommitEditExtract?.(extractId);
          }}
        />
      ) : (
        <span className="tree-label" title={treeNodeTitleTooltip(node)}>
          {node.title}
        </span>
      )}

      {!isRenaming && !isEditingExtract && hasChildren && !isExpanded && (
        <span className="tree-child-count num" aria-hidden="true">
          {node.children.length}
        </span>
      )}

      {!isRenaming && !isEditingExtract && (
        <span className="tree-row-actions">
          <button
            type="button"
            className="tree-row-act"
            title="更多操作"
            aria-label={`更多操作 ${node.title}`}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              onOpenMenuForNode(node, r.right + 4, r.top);
            }}
          >
            <MoreHorizontal size={14} strokeWidth={1.75} />
          </button>
        </span>
      )}
    </div>
  );
}

export function LibraryTreeHoistBar({
  hoistedNode,
  hoistAncestors,
  onSetHoistedId,
  onNewDocInHoist,
}: {
  hoistedNode: LibraryNode;
  hoistAncestors: LibraryNode[];
  onSetHoistedId: (id: string | null) => void;
  onNewDocInHoist: (parentId: string) => void;
}) {
  return (
    <div className="tree-hoist-bar" role="navigation" aria-label="分支聚焦路径">
      <div className="tree-hoist-crumbs">
        <button
          type="button"
          className="tree-hoist-crumb"
          title="返回资料库根目录"
          onClick={() => onSetHoistedId(null)}
        >
          根目录
        </button>
        {hoistAncestors.map((anc) => (
          <span key={anc.id} className="tree-hoist-seg">
            <ChevronRight size={10} strokeWidth={1.75} aria-hidden="true" />
            <button
              type="button"
              className="tree-hoist-crumb"
              title={`聚焦分支：${anc.title}`}
              onClick={() => onSetHoistedId(anc.id)}
            >
              {anc.title}
            </button>
          </span>
        ))}
        <span className="tree-hoist-seg is-cur">
          <ChevronRight size={10} strokeWidth={1.75} aria-hidden="true" />
          <strong title={hoistedNode.title}>{hoistedNode.title}</strong>
        </span>
      </div>
      <div className="tree-hoist-actions">
        <button
          type="button"
          className="tree-hoist-btn"
          title={`在「${hoistedNode.title}」下新建子文档`}
          onClick={() => onNewDocInHoist(hoistedNode.id)}
        >
          <Plus size={10} strokeWidth={2} />
        </button>
        <button
          type="button"
          className="tree-hoist-btn"
          title="返回完整目录"
          onClick={() => onSetHoistedId(null)}
        >
          返回根
        </button>
      </div>
    </div>
  );
}
