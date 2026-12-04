import {
  ArrowUpDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers2,
  MoreHorizontal,
  Plus,
  SquareDashed,
  TextQuote,
  Trash2,
} from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Extract, RevisionEntityType, Topic, TopicStatus } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from '../lib/storage.ts';
import { ConfirmDialog, Dialog, PromptDialog } from '../ui/Dialog.tsx';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { BranchStatsDialog } from './BranchStatsDialog.tsx';
import { ElementParametersDialog, type ElementParametersTarget } from './ElementParametersDialog.tsx';
import { LibraryTreeMenu, type LibraryTreeMenuState } from './LibraryTreeMenu.tsx';
import { MoveElementDialog, type MoveElementTarget } from './MoveElementDialog.tsx';
import {
  allExpandableIds,
  allFolderIds,
  ancestorIdsOf,
  ancestorNodesOf,
  buildLibraryTree,
  buildTreeRowClassName,
  collectBranchExpandIds,
  filterLibraryTree,
  findSiblingNeighborId,
  findTreeNode,
  isTopicBackedNode,
  resolveTreeKeyIntent,
  TREE_SORTS,
  treeNodeKindTooltip,
  treeNodeTitleTooltip,
  visibleLibraryRows,
  type LibraryNode,
  type TreeSort,
} from './treeModel.ts';
import type { CardOpenMode } from './workspaceTypes.ts';

export interface LibraryTreeProps {
  topics: Topic[];
  extracts?: readonly Extract[];
  cards?: Card[];
  activeTopicId: string | null;
  activeCardId?: string | null;
  activeHookTopicId?: string | null;
  toolsOpen?: boolean;
  onOpenTopic: (topicId: string) => void;
  onSelectCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onPracticeCard?: (card: Card) => void;
  onOpenHistory?: (entityType: RevisionEntityType, entityId: string, title: string) => void;
  onUndo?: () => Promise<void> | void;
  onRefreshSnapshot?: () => Promise<unknown>;
  onRefreshCards?: () => Promise<unknown>;
  onCreateTopic: (input: {
    title: string;
    body: string;
    parent_id?: string | null;
    is_folder?: boolean;
    is_concept?: boolean;
  }) => Promise<Topic>;
  onMoveTopic: (
    id: string,
    parentId: string | null,
    placement?: { beforeId?: string | null; afterId?: string | null },
  ) => Promise<void>;
  onRenameTopic: (id: string, title: string) => Promise<void>;
  onPatchTopic: (
    id: string,
    patch: { priority?: number; pinned?: number; is_concept?: number; status?: TopicStatus },
  ) => Promise<void>;
  onDuplicateTopic?: (id: string, asChild?: boolean) => Promise<Topic>;
  onSetHookTopic?: (topicId: string | null) => Promise<void>;
  onDeleteTopic: (id: string, opts?: { cascade?: boolean }) => Promise<void>;
  onReviewBranch: (id: string, title: string) => void;
  onRandomTestBranch?: (id: string, title: string) => void;
  toast: ToastFn;
}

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

export function LibraryTree({
  topics,
  extracts,
  cards,
  activeTopicId,
  activeCardId = null,
  activeHookTopicId = null,
  toolsOpen = false,
  onOpenTopic,
  onSelectCard,
  onPracticeCard,
  onOpenHistory,
  onUndo,
  onRefreshSnapshot,
  onRefreshCards,
  onCreateTopic,
  onMoveTopic,
  onRenameTopic,
  onPatchTopic,
  onDuplicateTopic,
  onSetHookTopic,
  onDeleteTopic,
  onReviewBranch,
  onRandomTestBranch,
  toast,
}: LibraryTreeProps) {
  const [query, setQuery] = useState('');
  const [showCards, setShowCards] = useState(true);
  const [sort, setSort] = useState<TreeSort>(() => {
    const s = readStorageString(STORAGE_KEYS.treeSort);
    return s === 'manual' || s === 'priority' || s === 'due' || s === 'title' ? s : 'manual';
  });

  const tree = useMemo(
    () => buildLibraryTree(topics, sort, cards, { includeCards: showCards, extracts }),
    [cards, extracts, showCards, sort, topics],
  );
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allFolderIds(tree)));
  const [hoistedId, setHoistedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<LibraryTreeMenuState | null>(null);
  const [extractMenu, setExtractMenu] = useState<{ node: LibraryNode; x: number; y: number } | null>(null);
  const extractMenuRef = useRef<HTMLDivElement | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: 'before' | 'inside' | 'after' } | null>(null);
  const [dropRootHot, setDropRootHot] = useState(false);

  const [newDocParent, setNewDocParent] = useState<string | null | undefined>(undefined);
  const [newFolderParent, setNewFolderParent] = useState<string | null | undefined>(undefined);
  const [priorityNode, setPriorityNode] = useState<LibraryNode | null>(null);
  const [deleteNode, setDeleteNode] = useState<LibraryNode | null>(null);
  const [deleteCardNode, setDeleteCardNode] = useState<LibraryNode | null>(null);
  const [doneConfirmNode, setDoneConfirmNode] = useState<LibraryNode | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [statsNode, setStatsNode] = useState<LibraryNode | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveElementTarget | null>(null);
  const [paramsTarget, setParamsTarget] = useState<ElementParametersTarget | null>(null);

  const hoistedNode = useMemo(() => (hoistedId ? findTreeNode(tree, hoistedId) : null), [hoistedId, tree]);
  const hoistAncestors = useMemo(() => (hoistedNode ? ancestorNodesOf(tree, hoistedNode.id) : []), [hoistedNode, tree]);

  useEffect(() => {
    if (hoistedId && !hoistedNode) setHoistedId(null);
  }, [hoistedId, hoistedNode]);

  useEffect(() => {
    if (!extractMenu) return;
    const onDown = (e: MouseEvent) => {
      if (extractMenuRef.current && !extractMenuRef.current.contains(e.target as Node)) setExtractMenu(null);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setExtractMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [extractMenu]);

  // Auto-expand ONLY the ancestor chain of the active Extract / Card / Document without exploding unrelated branches
  const activeTargetId = activeCardId ?? activeTopicId;
  useEffect(() => {
    if (!activeTargetId) return;
    const ancestors = ancestorIdsOf(tree, activeTargetId);
    if (ancestors.length === 0) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const a of ancestors) {
        if (!next.has(a)) {
          next.add(a);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeTargetId, tree]);

  const activeRoots = useMemo(() => (hoistedNode ? hoistedNode.children : tree), [hoistedNode, tree]);
  const hoistDepthOffset = hoistedNode ? hoistAncestors.length + 1 : 0;
  const filteredTree = useMemo(() => filterLibraryTree(activeRoots, query), [activeRoots, query]);
  const effectiveExpanded = useMemo(
    () => (query.trim() ? new Set(allExpandableIds(filteredTree)) : expanded),
    [expanded, filteredTree, query],
  );
  const rows = useMemo(() => visibleLibraryRows(filteredTree, effectiveExpanded), [filteredTree, effectiveExpanded]);
  const allExpandable = useMemo(() => allExpandableIds(activeRoots), [activeRoots]);
  const allExpanded = allExpandable.length > 0 && allExpandable.every((id) => expanded.has(id));

  const toggleAllFolders = useCallback(() => {
    setExpanded(allExpanded ? new Set() : new Set(allExpandable));
  }, [allExpandable, allExpanded]);

  const cycleSort = useCallback(() => {
    const idx = TREE_SORTS.findIndex((s) => s.key === sort);
    const next = TREE_SORTS[(idx + 1) % TREE_SORTS.length]!;
    setSort(next.key);
    writeStorageString(STORAGE_KEYS.treeSort, next.key);
  }, [sort]);

  const toggleExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandBranchOnly = useCallback((node: LibraryNode) => {
    setExpanded(collectBranchExpandIds(tree, node));
  }, [tree]);

  const refreshTreeData = useCallback(async () => {
    if (onRefreshSnapshot) await onRefreshSnapshot();
    if (onRefreshCards) await onRefreshCards();
  }, [onRefreshCards, onRefreshSnapshot]);

  const undoAction = onUndo ? { label: '撤销', onClick: () => void onUndo() } : undefined;

  const toggleDismissNode = useCallback((node: LibraryNode) => {
    if (!isTopicBackedNode(node) || node.kind === 'folder') return;
    const nextStatus: TopicStatus = node.topic.status === 'open' ? 'done' : 'open';
    void onPatchTopic(node.id, { status: nextStatus })
      .then(() => toast(nextStatus === 'done' ? `已将「${node.title}」移出待读队列` : `已将「${node.title}」恢复到待读队列`, { action: undoAction }))
      .catch((err: unknown) => toast(errorMessage(err, '更新队列状态失败'), true));
  }, [onPatchTopic, toast, undoAction]);

  const executeDoneNode = useCallback((node: LibraryNode) => {
    if (!isTopicBackedNode(node) || node.kind === 'folder') return;
    void api.completeTopicDone(node.id)
      .then(async (res) => {
        await refreshTreeData();
        toast(`已消化清空「${node.title}」正文并移出待读（保留 ${res.preserved_children} 篇子文档 · ${res.preserved_cards} 张卡片）`, { action: undoAction });
      })
      .catch((err: unknown) => toast(errorMessage(err, '执行消化清空失败'), true));
  }, [refreshTreeData, toast, undoAction]);

  const handleDoneNode = useCallback((node: LibraryNode) => {
    if (isTopicBackedNode(node) && node.kind !== 'folder') setDoneConfirmNode(node);
  }, []);

  const handleDuplicateNode = useCallback((node: LibraryNode) => {
    if (!onDuplicateTopic || !isTopicBackedNode(node)) return;
    void onDuplicateTopic(node.id, true)
      .then((copy) => {
        setExpanded((prev) => new Set(prev).add(node.id));
        if (!copy.is_folder) onOpenTopic(copy.id);
      })
      .catch((err: unknown) => toast(errorMessage(err, '复制节点失败'), true));
  }, [onDuplicateTopic, onOpenTopic, toast]);

  const handleMoveFromDialog = useCallback(async (target: MoveElementTarget, destinationParentId: string | null) => {
    if (target.kind === 'card') {
      await api.updateCard(target.id, { topic_id: destinationParentId });
      await refreshTreeData();
    } else {
      await onMoveTopic(target.id, destinationParentId);
    }
    if (destinationParentId) setExpanded((prev) => new Set(prev).add(destinationParentId));
    toast('已移动至目标位置', { action: undoAction });
  }, [onMoveTopic, refreshTreeData, toast, undoAction]);

  const openMoveDialogForNode = useCallback((node: LibraryNode) => {
    if (node.kind === 'card' && node.card) {
      setMoveTarget({ kind: 'card', id: node.card.id, title: node.title, currentParentId: node.card.topic_id ?? null });
    } else if (isTopicBackedNode(node)) {
      setMoveTarget({ kind: 'topic', id: node.id, title: node.title, currentParentId: node.topic.parent_id ?? null });
    }
  }, []);

  const openParamsDialogForNode = useCallback((node: LibraryNode) => {
    if (node.kind === 'card' && node.card) setParamsTarget({ kind: 'card', card: node.card });
    else if (isTopicBackedNode(node)) setParamsTarget({ kind: 'topic', topic: node.topic });
  }, []);

  const openMenuForNode = useCallback((node: LibraryNode, x: number, y: number) => {
    if (node.extract) {
      setMenu(null);
      setExtractMenu({ node, x, y });
    } else {
      setExtractMenu(null);
      setMenu({ node, x, y });
    }
  }, []);

  const activateNode = useCallback((node: LibraryNode) => {
    if (node.kind === 'folder') toggleExpand(node.id);
    else if (node.kind === 'card' && node.card) onSelectCard?.(node.card.id, 'read');
    else if (node.extract) onOpenTopic(node.parentTopicId ?? node.topic.id);
    else onOpenTopic(node.id);
  }, [onOpenTopic, onSelectCard, toggleExpand]);

  const promoteInlineExtract = useCallback((node: LibraryNode) => {
    if (!node.extract) return;
    const ex = node.extract;
    void api.promoteExtractToTopic(ex.id)
      .then(async (res) => {
        await refreshTreeData();
        setExpanded((prev) => new Set(prev).add(ex.topic_id));
        onOpenTopic(res.child_topic.id);
        toast(`已升级为独立摘录文档「${res.child_topic.title}」`);
      })
      .catch((err: unknown) => toast(errorMessage(err, '升级摘录失败'), true));
  }, [onOpenTopic, refreshTreeData, toast]);

  const deleteInlineExtract = useCallback((node: LibraryNode) => {
    if (!node.extract) return;
    void api.deleteExtract(node.extract.id)
      .then(async () => {
        await refreshTreeData();
        toast('已将摘录移入垃圾箱', { action: undoAction });
      })
      .catch((err: unknown) => toast(errorMessage(err, '丢弃摘录失败'), true));
  }, [refreshTreeData, toast, undoAction]);

  const commitRename = useCallback(async (id: string) => {
    const clean = renameDraft.trim();
    setRenamingId(null);
    if (!clean) return;
    try {
      await onRenameTopic(id, clean);
    } catch (err: unknown) {
      toast(errorMessage(err, '重命名失败'), true);
    }
  }, [onRenameTopic, renameDraft, toast]);

  const executeDelete = useCallback(async (cascade: boolean) => {
    if (!deleteNode || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await onDeleteTopic(deleteNode.id, { cascade });
      if (hoistedId === deleteNode.id) setHoistedId(null);
      setDeleteNode(null);
    } catch (err: unknown) {
      toast(errorMessage(err, '删除失败'), true);
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, deleteNode, hoistedId, onDeleteTopic, toast]);

  const executeDeleteCard = useCallback(async () => {
    if (!deleteCardNode?.card || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api.deleteCard(deleteCardNode.card.id);
      setDeleteCardNode(null);
      await refreshTreeData();
      toast('已将卡片移入垃圾箱', { action: undoAction });
    } catch (err: unknown) {
      toast(errorMessage(err, '删除卡片失败'), true);
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, deleteCardNode, refreshTreeData, toast, undoAction]);

  const handleRowKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>, node: LibraryNode, rowIdx: number, isExpanded: boolean) => {
      if ((isTopicBackedNode(node) && renamingId === node.id) || (e.target as HTMLElement).closest('input, button')) {
        return;
      }
      const intent = resolveTreeKeyIntent(e, { node, rowIdx, isExpanded, rows, activeRoots });
      if (!intent) return;
      if (intent.type === 'duplicate' && !onDuplicateTopic) return;
      if (intent.type === 'random-test' && !onRandomTestBranch) return;
      e.preventDefault();
      const focusRow = (targetId: string) => {
        (e.currentTarget.parentElement?.querySelector(`[data-tree-row="${targetId}"]`) as HTMLElement | null)?.focus();
      };
      switch (intent.type) {
        case 'move-dialog': openMoveDialogForNode(node); break;
        case 'params-dialog': openParamsDialogForNode(node); break;
        case 'done-topic': handleDoneNode(node); break;
        case 'stats': setStatsNode(node); break;
        case 'duplicate': handleDuplicateNode(node); break;
        case 'review-branch': onReviewBranch(node.id, node.title); break;
        case 'reorder': {
          const neighborId = findSiblingNeighborId(rows, node, intent.dir);
          if (neighborId) {
            const placement = intent.dir < 0 ? { beforeId: neighborId } : { afterId: neighborId };
            void onMoveTopic(node.id, node.topic.parent_id, placement).catch((err) =>
              toast(errorMessage(err, '排序失败'), true),
            );
          }
          break;
        }
        case 'dismiss': toggleDismissNode(node); break;
        case 'focus': focusRow(intent.targetId); break;
        case 'random-test': onRandomTestBranch?.(node.id, node.title); break;
        case 'new-doc': setNewDocParent(intent.parentId); break;
        case 'delete':
          if (node.kind === 'card') setDeleteCardNode(node);
          else if (node.extract) deleteInlineExtract(node);
          else setDeleteNode(node);
          break;
        case 'toggle-expand': toggleExpand(node.id); break;
        case 'activate': activateNode(node); break;
        case 'rename':
          setRenamingId(node.id);
          setRenameDraft(node.title);
          break;
      }
    },
    [
      activateNode, activeRoots, deleteInlineExtract, handleDoneNode, handleDuplicateNode,
      onDuplicateTopic, onMoveTopic, onRandomTestBranch, onReviewBranch, openMoveDialogForNode,
      openParamsDialogForNode, renamingId, rows, toast, toggleDismissNode, toggleExpand,
    ],
  );

  const sortMeta = TREE_SORTS.find((s) => s.key === sort) ?? TREE_SORTS[0]!;
  const showTools = toolsOpen || query.length > 0;
  const deleteHasDescendants = Boolean(deleteNode && deleteNode.children.some(isTopicBackedNode));

  return (
    <div className="tree-wrap">
      {showTools && (
        <div className="tree-drawer">
          <input
            type="search"
            className="tree-search"
            placeholder="搜索文档、摘录或卡片…"
            value={query}
            aria-label="筛选文档树"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="tree-toolbar-actions">
            <button
              type="button"
              className="tree-tool-btn"
              title={`当前排序：${sortMeta.label}（点击切换）`}
              onClick={cycleSort}
            >
              <ArrowUpDown size={12} strokeWidth={1.75} />
              <span>{sortMeta.short}</span>
            </button>
            <button
              type="button"
              className={`tree-tool-btn tree-cards-toggle${showCards ? ' is-on' : ''}`}
              title={showCards ? '隐藏目录树中的记忆卡片' : '在目录树中显示记忆卡片'}
              aria-pressed={showCards}
              onClick={() => setShowCards((v) => !v)}
            >
              <Layers2 size={12} strokeWidth={1.7} />
              <span>显示卡片</span>
            </button>
            {allExpandable.length > 0 && (
              <button
                type="button"
                className="tree-tool-btn"
                title={allExpanded ? '全部收起' : '全部展开'}
                aria-label={allExpanded ? '全部收起' : '全部展开'}
                onClick={toggleAllFolders}
              >
                {allExpanded ? <ChevronsDownUp size={12} strokeWidth={1.75} /> : <ChevronsUpDown size={12} strokeWidth={1.75} />}
              </button>
            )}
            <button
              type="button"
              className="tree-tool-btn"
              title={hoistedNode ? `在「${hoistedNode.title}」下新建子文件夹` : '新建文件夹'}
              aria-label="新建文件夹"
              onClick={() => setNewFolderParent(hoistedNode ? hoistedNode.id : null)}
            >
              <FolderPlus size={12} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="tree-tool-btn"
              title={hoistedNode ? `在「${hoistedNode.title}」下新建子文档` : '新建文档'}
              aria-label="新建文档"
              onClick={() => setNewDocParent(hoistedNode ? hoistedNode.id : null)}
            >
              <FilePlus size={12} strokeWidth={1.75} />
            </button>
          </div>
          <div className="tree-kind-legend" aria-label="节点图例">
            <span className="tree-legend-item is-document" title="文档：原始阅读材料">
              <FileText size={11} strokeWidth={1.7} aria-hidden="true" />
              <span>文档</span>
            </span>
            <span className="tree-legend-sep" aria-hidden="true">·</span>
            <span className="tree-legend-item is-extract" title="摘录：从文档或上级摘录切出的精华">
              <TextQuote size={11} strokeWidth={1.7} aria-hidden="true" />
              <span>摘录</span>
            </span>
            <span className="tree-legend-sep" aria-hidden="true">·</span>
            <span className="tree-legend-item is-card" title="卡片：完形、问答与遮挡记忆卡">
              <SquareDashed size={11} strokeWidth={1.7} aria-hidden="true" />
              <span>卡片</span>
            </span>
          </div>
        </div>
      )}

      {hoistedNode && (
        <div className="tree-hoist-bar" role="navigation" aria-label="分支聚焦路径">
          <div className="tree-hoist-crumbs">
            <button type="button" className="tree-hoist-crumb" title="返回资料库根目录" onClick={() => setHoistedId(null)}>
              根目录
            </button>
            {hoistAncestors.map((anc) => (
              <span key={anc.id} className="tree-hoist-seg">
                <ChevronRight size={10} strokeWidth={1.75} aria-hidden="true" />
                <button type="button" className="tree-hoist-crumb" title={`聚焦分支：${anc.title}`} onClick={() => setHoistedId(anc.id)}>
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
            <button type="button" className="tree-hoist-btn" title={`在「${hoistedNode.title}」下新建子文档`} onClick={() => setNewDocParent(hoistedNode.id)}>
              <Plus size={10} strokeWidth={2} />
            </button>
            <button type="button" className="tree-hoist-btn" title="返回完整目录" onClick={() => setHoistedId(null)}>
              返回根
            </button>
          </div>
        </div>
      )}

      {dragId && (
        <div
          className={`tree-root-drop${dropRootHot ? ' is-hot' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDropRootHot(true);
          }}
          onDragLeave={() => setDropRootHot(false)}
          onDrop={(e) => {
            e.preventDefault();
            const src = dragId;
            setDragId(null);
            setDropTarget(null);
            setDropRootHot(false);
            if (!src) return;
            void onMoveTopic(src, hoistedNode ? hoistedNode.id : null).catch((err) =>
              toast(errorMessage(err, '移动失败'), true),
            );
          }}
        >
          {hoistedNode ? `拖放到此处移至「${hoistedNode.title}」` : '拖放到此处移回根目录'}
        </div>
      )}

      <div
        className="tree-list"
        role="tree"
        aria-label="资料库目录"
        onDragOver={(e) => {
          if (dragId) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!dragId || e.target !== e.currentTarget) return;
          e.preventDefault();
          void onMoveTopic(dragId, hoistedNode ? hoistedNode.id : null).catch((err) =>
            toast(errorMessage(err, '移动失败'), true),
          );
          setDragId(null);
          setDropTarget(null);
          setDropRootHot(false);
        }}
      >
        {rows.length === 0 ? (
          <div className="tree-empty">
            {query ? '无匹配节点' : hoistedNode ? '此分支下暂无内容' : '资料库为空，点击右上角 + 新建文档'}
          </div>
        ) : (
          rows.map(({ node, depth }, rowIdx) => {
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

            return (
              <div
                key={node.id}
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
                  setDragId(node.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', node.id);
                }}
                onDragOver={(e) => {
                  if (!dragId || dragId === node.id || !isTopicBacked) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = (e.clientY - rect.top) / rect.height;
                  setDropTarget({ id: node.id, pos: ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside' });
                }}
                onDragLeave={() => setDropTarget((cur) => (cur?.id === node.id ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const sourceId = dragId;
                  const target = dropTarget;
                  setDragId(null);
                  setDropTarget(null);
                  if (!sourceId || sourceId === node.id || !target || !isTopicBacked) return;
                  const placement =
                    target.pos === 'before' ? { beforeId: node.id } : target.pos === 'after' ? { afterId: node.id } : undefined;
                  const nextParent = target.pos === 'inside' ? node.id : node.topic.parent_id;
                  void onMoveTopic(sourceId, nextParent, placement).catch((err) =>
                    toast(errorMessage(err, '移动失败'), true),
                  );
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setDropTarget(null);
                  setDropRootHot(false);
                }}
                onClick={() => activateNode(node)}
                onKeyDown={(e) => handleRowKeyDown(e, node, rowIdx, isExpanded)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenuForNode(node, e.clientX, e.clientY);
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
                      toggleExpand(node.id);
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
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => void commitRename(node.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(node.id);
                      if (e.key === 'Escape') setRenamingId(null);
                    }}
                  />
                ) : (
                  <span className="tree-label" title={treeNodeTitleTooltip(node)}>
                    {node.title}
                  </span>
                )}

                {!isRenaming && hasChildren && !isExpanded && (
                  <span className="tree-child-count num" aria-hidden="true">
                    {node.children.length}
                  </span>
                )}

                {!isRenaming && (
                  <span className="tree-row-actions">
                    <button
                      type="button"
                      className="tree-row-act"
                      title="更多操作"
                      aria-label={`更多操作 ${node.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        openMenuForNode(node, r.right + 4, r.top);
                      }}
                    >
                      <MoreHorizontal size={14} strokeWidth={1.75} />
                    </button>
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {extractMenu && (
        <div
          ref={extractMenuRef}
          className="ctx-menu"
          data-state="open"
          role="menu"
          style={{
            '--pop-x': `${Math.max(8, Math.min(extractMenu.x, window.innerWidth - 224))}px`,
            '--pop-y': `${Math.max(8, Math.min(extractMenu.y, window.innerHeight - 160))}px`,
          } as CSSProperties}
        >
          <button type="button" role="menuitem" onClick={() => { onOpenTopic(extractMenu.node.parentTopicId ?? extractMenu.node.topic.id); setExtractMenu(null); }}>
            打开所属文档
          </button>
          <button type="button" role="menuitem" onClick={() => { promoteInlineExtract(extractMenu.node); setExtractMenu(null); }}>
            升级为独立摘录文档
          </button>
          <div className="ctx-sep" />
          <button type="button" role="menuitem" className="is-danger" onClick={() => { deleteInlineExtract(extractMenu.node); setExtractMenu(null); }}>
            丢弃摘录
          </button>
        </div>
      )}

      <LibraryTreeMenu
        menu={menu}
        activeHookTopicId={activeHookTopicId}
        isHoisted={Boolean(menu && hoistedId === menu.node.id)}
        onClose={() => setMenu(null)}
        onReviewBranch={(node) => onReviewBranch(node.id, node.title)}
        onRandomTestBranch={onRandomTestBranch ? (node) => onRandomTestBranch(node.id, node.title) : undefined}
        onHoistBranch={(node) => {
          setHoistedId((cur) => (cur === node.id ? null : node.id));
          setExpanded((prev) => new Set(prev).add(node.id));
        }}
        onBranchStats={(node) => setStatsNode(node)}
        onMoveElement={openMoveDialogForNode}
        onOpenParameters={openParamsDialogForNode}
        onDoneTopic={handleDoneNode}
        onNewSiblingDoc={(parentId) => setNewDocParent(parentId)}
        onNewChildDoc={(parentId) => setNewDocParent(parentId)}
        onNewSubFolder={(parentId) => setNewFolderParent(parentId)}
        onDuplicateNode={onDuplicateTopic ? handleDuplicateNode : undefined}
        onExpandBranchOnly={expandBranchOnly}
        onToggleDismiss={toggleDismissNode}
        onTogglePinned={(node) => {
          const nextPinned = node.topic.pinned ? 0 : 1;
          void onPatchTopic(node.id, { pinned: nextPinned })
            .then(() => toast(nextPinned ? `已置顶「${node.title}」` : `已取消置顶「${node.title}」`, { action: undoAction }))
            .catch((err: unknown) => toast(errorMessage(err, '更新置顶状态失败'), true));
        }}
        onToggleConcept={(node) => {
          const next = node.topic.is_concept ? 0 : 1;
          void onPatchTopic(node.id, { is_concept: next }).then(() => {
            toast(next ? `已将「${node.title}」设为概念主题` : `已取消「${node.title}」的概念标记`);
          });
        }}
        onSetHook={onSetHookTopic ? (node) => void onSetHookTopic(activeHookTopicId === node.id ? null : node.id) : undefined}
        onEditPriority={(node) => setPriorityNode(node)}
        onStartRename={(node) => {
          setRenamingId(node.id);
          setRenameDraft(node.title);
        }}
        onRequestDelete={(node) => setDeleteNode(node)}
        onInspectCardNode={onSelectCard ? (node) => node.card && onSelectCard(node.card.id, 'read') : undefined}
        onPracticeCardNode={onPracticeCard ? (node) => node.card && onPracticeCard(node.card) : undefined}
        onOpenCardParent={(topicId) => onOpenTopic(topicId)}
        onDeleteCardNode={(node) => setDeleteCardNode(node)}
        onOpenHistory={onOpenHistory}
      />

      <BranchStatsDialog
        topicId={statsNode?.id ?? null}
        topicTitle={statsNode?.title}
        onClose={() => setStatsNode(null)}
        onReviewBranch={onReviewBranch}
        onRandomTestBranch={onRandomTestBranch}
        onMutated={refreshTreeData}
        toast={toast}
      />

      <MoveElementDialog target={moveTarget} topics={topics} onMove={handleMoveFromDialog} onClose={() => setMoveTarget(null)} />

      <ElementParametersDialog target={paramsTarget} topics={topics} onClose={() => setParamsTarget(null)} onMutated={refreshTreeData} toast={toast} />

      <PromptDialog
        open={newDocParent !== undefined}
        title="新建阅读文档"
        label="文档标题"
        placeholder="输入标题"
        confirmLabel="新建并打开"
        onClose={() => setNewDocParent(undefined)}
        onSubmit={(title) => {
          const parentId = newDocParent ?? null;
          void onCreateTopic({ title, body: '', parent_id: parentId })
            .then((t) => {
              if (parentId) setExpanded((prev) => new Set(prev).add(parentId));
              onOpenTopic(t.id);
            })
            .catch((err) => toast(errorMessage(err, '创建失败'), true));
        }}
      />

      <PromptDialog
        open={newFolderParent !== undefined}
        title="新建文件夹"
        label="文件夹名称"
        placeholder="输入文件夹名"
        confirmLabel="创建"
        onClose={() => setNewFolderParent(undefined)}
        onSubmit={(title) => {
          const parentId = newFolderParent ?? null;
          void onCreateTopic({ title, body: '', parent_id: parentId, is_folder: true })
            .then(() => {
              if (parentId) setExpanded((prev) => new Set(prev).add(parentId));
            })
            .catch((err) => toast(errorMessage(err, '创建失败'), true));
        }}
      />

      <PromptDialog
        open={priorityNode !== null}
        title="调整优先级"
        subtitle="范围 0–100，数值越高越靠前"
        label="优先级"
        initial={priorityNode ? String(priorityNode.topic.priority) : '75'}
        confirmLabel="保存"
        onClose={() => setPriorityNode(null)}
        onSubmit={(val) => {
          if (!priorityNode) return;
          void onPatchTopic(priorityNode.id, { priority: Math.min(100, Math.max(0, Math.round(Number(val) || 75))) });
        }}
      />

      <ConfirmDialog
        open={doneConfirmNode !== null}
        title="消化清空这篇文档？"
        message={`将清空「${doneConfirmNode?.title ?? ''}」已消化的正文内容并移出待读队列。所有已摘录的子文档与卡片都会完整保留，事后也可通过撤销 (⌘Z) 恢复。`}
        confirmLabel="确认消化清空"
        danger
        onClose={() => setDoneConfirmNode(null)}
        onConfirm={() => {
          const target = doneConfirmNode;
          setDoneConfirmNode(null);
          if (target) executeDoneNode(target);
        }}
      />

      <ConfirmDialog
        open={deleteCardNode !== null}
        title="删除这张卡片？"
        message={`卡片「${deleteCardNode?.title ?? ''}」将移入垃圾箱，随时可通过撤销或垃圾箱恢复。`}
        confirmLabel={deleteBusy ? '删除中…' : '删除卡片'}
        danger
        onClose={() => setDeleteCardNode(null)}
        onConfirm={() => void executeDeleteCard()}
      />

      {deleteHasDescendants && deleteNode ? (
        <Dialog open onClose={() => setDeleteNode(null)} title={`删除「${deleteNode.title}」`} subtitle="该节点下包含子文档、子摘录或子文件夹" size="sm">
          <div className="sm-params-body">
            <p className="muted-sm">
              你可以仅移除此节点并把下级内容上移至父级，或者 <strong>删除整个分支</strong> 一并移入垃圾箱。
            </p>
            <div className="sm-params-foot">
              <button type="button" className="btn btn-sm" disabled={deleteBusy} onClick={() => setDeleteNode(null)}>
                取消
              </button>
              <div className="sm-params-foot-right">
                <button type="button" className="btn btn-sm" disabled={deleteBusy} onClick={() => void executeDelete(false)}>
                  仅删本节点（子级上移）
                </button>
                <button type="button" className="btn btn-sm btn-danger-solid" disabled={deleteBusy} onClick={() => void executeDelete(true)}>
                  <Trash2 size={12} strokeWidth={1.75} />
                  <span>{deleteBusy ? '删除中…' : '删除整个分支'}</span>
                </button>
              </div>
            </div>
          </div>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={deleteNode !== null}
          title={`删除「${deleteNode?.title ?? ''}」？`}
          message="该节点将移入垃圾箱，随时可通过撤销或垃圾箱恢复。"
          confirmLabel="删除"
          danger
          onClose={() => setDeleteNode(null)}
          onConfirm={() => void executeDelete(false)}
        />
      )}
    </div>
  );
}
