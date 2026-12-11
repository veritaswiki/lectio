import { memo, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Extract, RevisionEntityType, Topic, TopicStatus } from '../../shared/types.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from '../lib/storage.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { LibraryTreeDialogs } from './LibraryTreeDialogs.tsx';
import { LibraryTreeExtractMenu, LibraryTreeToolbar } from './LibraryTreeToolbar.tsx';
import { useLibraryTreeActions } from './useLibraryTreeActions.ts';
import { LibraryTreeMenu, type LibraryTreeMenuState } from './LibraryTreeMenu.tsx';
import { LibraryTreeHoistBar, LibraryTreeRow, type DropTargetState } from './LibraryTreeRow.tsx';
import {
  allExpandableIds,
  allFolderIds,
  ancestorIdsOf,
  ancestorNodesOf,
  buildLibraryTree,
  collectBranchExpandIds,
  filterLibraryTree,
  findSiblingNeighborId,
  findTreeNode,
  isTopicBackedNode,
  resolveTreeKeyIntent,
  TREE_SORTS,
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

export const LibraryTree = memo(function LibraryTree({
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
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    topics.length > 400
      ? new Set(tree.filter((n) => n.kind === 'folder').map((n) => n.id))
      : new Set(allFolderIds(tree)),
  );
  const treeListRef = useRef<HTMLDivElement | null>(null);
  const treeScrollRafRef = useRef<number | null>(null);
  const treeResizeRafRef = useRef<number | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const rowPitchRef = useRef(31);
  const scrollBucketRef = useRef(0);
  const [treeScrollTop, setTreeScrollTop] = useState(0);
  const [treeViewportH, setTreeViewportH] = useState(640);
  const [treeRowPitch, setTreeRowPitch] = useState(31);
  const [hoistedId, setHoistedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<LibraryTreeMenuState | null>(null);
  const [extractMenu, setExtractMenu] = useState<{ node: LibraryNode; x: number; y: number } | null>(null);
  const [dragId, setDragIdState] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState>(null);
  const [dropRootHot, setDropRootHot] = useState(false);

  const setDragId = useCallback((id: string | null) => {
    dragIdRef.current = id;
    setDragIdState(id);
  }, []);

  const hoistedNode = useMemo(() => (hoistedId ? findTreeNode(tree, hoistedId) : null), [hoistedId, tree]);
  const hoistAncestors = useMemo(() => (hoistedNode ? ancestorNodesOf(tree, hoistedNode.id) : []), [hoistedNode, tree]);

  useEffect(() => {
    if (hoistedId && !hoistedNode) setHoistedId(null);
  }, [hoistedId, hoistedNode]);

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
  const rowIndexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < rows.length; i += 1) {
      map.set(rows[i]!.node.id, i);
    }
    return map;
  }, [rows]);
  const allExpandable = useMemo(() => allExpandableIds(activeRoots), [activeRoots]);
  const allExpanded = useMemo(
    () => allExpandable.length > 0 && allExpandable.every((id) => expanded.has(id)),
    [allExpandable, expanded],
  );

  const TREE_VIRTUAL_THRESHOLD = 80;
  const TREE_OVERSCAN = 10;
  const isTreeVirtualized = rows.length > TREE_VIRTUAL_THRESHOLD;

  useEffect(() => {
    const el = treeListRef.current;
    if (!el) return;
    const syncPitchOnce = () => {
      const rawRowH = parseFloat(window.getComputedStyle(el).getPropertyValue('--tree-row-h'));
      if (Number.isFinite(rawRowH) && rawRowH >= 20) {
        const nextPitch = Math.round(rawRowH) + 1;
        rowPitchRef.current = nextPitch;
        setTreeRowPitch((prev) => (prev === nextPitch ? prev : nextPitch));
      }
    };
    syncPitchOnce();
    if (el.clientHeight > 0) {
      setTreeViewportH((prev) => (Math.abs(prev - el.clientHeight) >= 1 ? el.clientHeight : prev));
    }
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const nextH = entries[0]?.contentRect.height ?? 0;
            if (nextH <= 0) return;
            if (treeResizeRafRef.current !== null) cancelAnimationFrame(treeResizeRafRef.current);
            treeResizeRafRef.current = requestAnimationFrame(() => {
              treeResizeRafRef.current = null;
              setTreeViewportH((prev) => (Math.abs(prev - nextH) >= 1 ? nextH : prev));
            });
          })
        : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      if (treeResizeRafRef.current !== null) {
        cancelAnimationFrame(treeResizeRafRef.current);
        treeResizeRafRef.current = null;
      }
      if (treeScrollRafRef.current !== null) {
        cancelAnimationFrame(treeScrollRafRef.current);
        treeScrollRafRef.current = null;
      }
    };
  }, []);

  const handleTreeScroll = useCallback(() => {
    if (treeScrollRafRef.current !== null) return;
    treeScrollRafRef.current = requestAnimationFrame(() => {
      treeScrollRafRef.current = null;
      const el = treeListRef.current;
      if (!el) return;
      const nextTop = el.scrollTop;
      const bucket = Math.floor(nextTop / Math.max(1, rowPitchRef.current));
      if (bucket !== scrollBucketRef.current || nextTop === 0) {
        scrollBucketRef.current = bucket;
        setTreeScrollTop(nextTop);
      }
    });
  }, []);

  const treeWindow = useMemo(() => {
    if (!isTreeVirtualized) {
      return { start: 0, end: rows.length, topPad: 0, bottomPad: 0 };
    }
    const start = Math.max(0, Math.floor(treeScrollTop / treeRowPitch) - TREE_OVERSCAN);
    const visibleCount = Math.ceil(treeViewportH / treeRowPitch) + TREE_OVERSCAN * 2;
    const end = Math.min(rows.length, start + visibleCount);
    return {
      start,
      end,
      topPad: start * treeRowPitch,
      bottomPad: Math.max(0, (rows.length - end) * treeRowPitch),
    };
  }, [isTreeVirtualized, rows.length, treeRowPitch, treeScrollTop, treeViewportH]);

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

  const {
    renamingId,
    setRenamingId,
    renameDraft,
    setRenameDraft,
    newDocParent,
    setNewDocParent,
    newFolderParent,
    setNewFolderParent,
    priorityNode,
    setPriorityNode,
    deleteNode,
    setDeleteNode,
    deleteCardNode,
    setDeleteCardNode,
    doneConfirmNode,
    setDoneConfirmNode,
    deleteBusy,
    statsNode,
    setStatsNode,
    moveTarget,
    setMoveTarget,
    paramsTarget,
    setParamsTarget,
    refreshTreeData,
    undoAction,
    toggleDismissNode,
    executeDoneNode,
    handleDoneNode,
    handleDuplicateNode,
    handleMoveFromDialog,
    openMoveDialogForNode,
    openParamsDialogForNode,
    promoteInlineExtract,
    deleteInlineExtract,
    commitRename,
    executeDelete,
    executeDeleteCard,
  } = useLibraryTreeActions({
    hoistedId,
    setHoistedId,
    setExpanded,
    onOpenTopic,
    onUndo,
    onRefreshSnapshot,
    onRefreshCards,
    onMoveTopic,
    onRenameTopic,
    onPatchTopic,
    onDuplicateTopic,
    onDeleteTopic,
    toast,
  });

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
        const listEl = treeListRef.current;
        const direct = listEl?.querySelector<HTMLElement>(`[data-tree-row="${targetId}"]`);
        if (direct) {
          direct.focus();
          return;
        }
        if (!listEl) return;
        const idx = rowIndexById.get(targetId) ?? -1;
        if (idx < 0) return;
        listEl.scrollTop = Math.max(0, idx * treeRowPitch - Math.floor(treeViewportH / 2));
        setTreeScrollTop(listEl.scrollTop);
        requestAnimationFrame(() => {
          listEl.querySelector<HTMLElement>(`[data-tree-row="${targetId}"]`)?.focus();
        });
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
      openParamsDialogForNode, renamingId, rowIndexById, rows, toast, toggleDismissNode, toggleExpand,
      treeRowPitch, treeViewportH,
    ],
  );

  const handleCancelRename = useCallback(() => setRenamingId(null), [setRenamingId]);
  const handleToggleShowCards = useCallback(() => setShowCards((v) => !v), []);
  const handleCloseExtractMenu = useCallback(() => setExtractMenu(null), []);
  const handleCloseMenu = useCallback(() => setMenu(null), []);

  const showTools = toolsOpen || query.length > 0;
  const deleteHasDescendants = Boolean(deleteNode && deleteNode.children.some(isTopicBackedNode));

  return (
    <div className="tree-wrap">
      {showTools && (
        <LibraryTreeToolbar
          query={query}
          onQueryChange={setQuery}
          sort={sort}
          onCycleSort={cycleSort}
          showCards={showCards}
          onToggleShowCards={handleToggleShowCards}
          hasExpandable={allExpandable.length > 0}
          allExpanded={allExpanded}
          onToggleAllFolders={toggleAllFolders}
          hoistedNode={hoistedNode}
          onNewFolder={setNewFolderParent}
          onNewDoc={setNewDocParent}
        />
      )}

      {hoistedNode && (
        <LibraryTreeHoistBar
          hoistedNode={hoistedNode}
          hoistAncestors={hoistAncestors}
          onSetHoistedId={setHoistedId}
          onNewDocInHoist={setNewDocParent}
        />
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
        ref={treeListRef}
        className="tree-list"
        role="tree"
        aria-label="资料库目录"
        onScroll={isTreeVirtualized ? handleTreeScroll : undefined}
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
          <>
            {isTreeVirtualized && treeWindow.topPad > 0 && (
              <div style={{ height: `${treeWindow.topPad}px`, pointerEvents: 'none' }} aria-hidden="true" />
            )}
            {rows.slice(treeWindow.start, treeWindow.end).map(({ node, depth }, sliceIdx) => {
              const rowIdx = treeWindow.start + sliceIdx;
              const isFolder = node.kind === 'folder';
              const isCard = node.kind === 'card';
              const isTopicBacked = isTopicBackedNode(node);
              const isExpanded = node.children.length > 0 && effectiveExpanded.has(node.id);
              const isActive = isCard
                ? Boolean(activeCardId && node.id === activeCardId)
                : isTopicBacked && !isFolder && !activeCardId && node.id === activeTopicId;
              const isRenaming = isTopicBacked && renamingId === node.id;
              return (
                <LibraryTreeRow
                  key={node.id}
                  node={node}
                  depth={depth}
                  rowIdx={rowIdx}
                  hoistDepthOffset={hoistDepthOffset}
                  isActive={isActive}
                  isTabStop={isActive || (!activeTargetId && rowIdx === 0)}
                  isExpanded={isExpanded}
                  isRenaming={isRenaming}
                  renameDraft={isRenaming ? renameDraft : ''}
                  dragIdRef={dragIdRef}
                  dropPos={dropTarget?.id === node.id ? dropTarget.pos : null}
                  onSetDragId={setDragId}
                  onSetDropTarget={setDropTarget}
                  onSetDropRootHot={setDropRootHot}
                  onMoveTopic={onMoveTopic}
                  onActivateNode={activateNode}
                  onRowKeyDown={handleRowKeyDown}
                  onOpenMenuForNode={openMenuForNode}
                  onToggleExpand={toggleExpand}
                  onRenameDraftChange={setRenameDraft}
                  onCommitRename={commitRename}
                  onCancelRename={handleCancelRename}
                  toast={toast}
                />
              );
            })}
            {isTreeVirtualized && treeWindow.bottomPad > 0 && (
              <div style={{ height: `${treeWindow.bottomPad}px`, pointerEvents: 'none' }} aria-hidden="true" />
            )}
          </>
        )}
      </div>

      <LibraryTreeExtractMenu
        extractMenu={extractMenu}
        onClose={handleCloseExtractMenu}
        onOpenParentTopic={onOpenTopic}
        onPromoteExtract={promoteInlineExtract}
        onDeleteExtract={deleteInlineExtract}
      />

      <LibraryTreeMenu
        menu={menu}
        activeHookTopicId={activeHookTopicId}
        isHoisted={Boolean(menu && hoistedId === menu.node.id)}
        onClose={handleCloseMenu}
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

      <LibraryTreeDialogs
        topics={topics}
        statsNode={statsNode}
        moveTarget={moveTarget}
        paramsTarget={paramsTarget}
        newDocParent={newDocParent}
        newFolderParent={newFolderParent}
        priorityNode={priorityNode}
        doneConfirmNode={doneConfirmNode}
        deleteCardNode={deleteCardNode}
        deleteNode={deleteNode}
        deleteHasDescendants={deleteHasDescendants}
        deleteBusy={deleteBusy}
        onCloseStats={() => setStatsNode(null)}
        onCloseMove={() => setMoveTarget(null)}
        onCloseParams={() => setParamsTarget(null)}
        onCloseNewDoc={() => setNewDocParent(undefined)}
        onCloseNewFolder={() => setNewFolderParent(undefined)}
        onClosePriority={() => setPriorityNode(null)}
        onCloseDoneConfirm={() => setDoneConfirmNode(null)}
        onCloseDeleteCard={() => setDeleteCardNode(null)}
        onCloseDeleteNode={() => setDeleteNode(null)}
        onReviewBranch={onReviewBranch}
        onRandomTestBranch={onRandomTestBranch}
        onRefreshTreeData={refreshTreeData}
        onMoveFromDialog={handleMoveFromDialog}
        onCreateTopic={onCreateTopic}
        onOpenTopic={onOpenTopic}
        onExpandParent={(parentId) => setExpanded((prev) => new Set(prev).add(parentId))}
        onPatchTopic={onPatchTopic}
        onExecuteDone={executeDoneNode}
        onExecuteDeleteCard={executeDeleteCard}
        onExecuteDeleteNode={executeDelete}
        toast={toast}
      />
    </div>
  );
});
