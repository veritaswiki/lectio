import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Topic, TopicStatus } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import type { ElementParametersTarget } from './ElementParametersDialog.tsx';
import type { MoveElementTarget } from './MoveElementDialog.tsx';
import { isTopicBackedNode, type LibraryNode } from './treeModel.ts';

export interface UseLibraryTreeActionsOptions {
  hoistedId: string | null;
  setHoistedId: Dispatch<SetStateAction<string | null>>;
  setExpanded: Dispatch<SetStateAction<Set<string>>>;
  onOpenTopic: (topicId: string) => void;
  onUndo?: () => Promise<void> | void;
  onRefreshSnapshot?: () => Promise<unknown>;
  onRefreshCards?: () => Promise<unknown>;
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
  onDeleteTopic: (id: string, opts?: { cascade?: boolean }) => Promise<void>;
  toast: ToastFn;
}

export function useLibraryTreeActions({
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
}: UseLibraryTreeActionsOptions) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [editingExtractId, setEditingExtractId] = useState<string | null>(null);
  const [extractNoteDraft, setExtractNoteDraft] = useState('');
  const committingExtractRef = useRef(false);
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
  }, [onDuplicateTopic, onOpenTopic, setExpanded, toast]);

  const handleMoveFromDialog = useCallback(async (target: MoveElementTarget, destinationParentId: string | null) => {
    if (target.kind === 'card') {
      await api.updateCard(target.id, { topic_id: destinationParentId });
      await refreshTreeData();
    } else {
      await onMoveTopic(target.id, destinationParentId);
    }
    if (destinationParentId) setExpanded((prev) => new Set(prev).add(destinationParentId));
    toast('已移动至目标位置', { action: undoAction });
  }, [onMoveTopic, refreshTreeData, setExpanded, toast, undoAction]);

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
  }, [onOpenTopic, refreshTreeData, setExpanded, toast]);

  const startEditExtract = useCallback((node: LibraryNode) => {
    if (node.kind !== 'extract' || !node.extract) return;
    setEditingExtractId(node.extract.id);
    setExtractNoteDraft(node.extract.note_annotation ?? '');
  }, []);

  const cancelEditExtract = useCallback(() => {
    setEditingExtractId(null);
    setExtractNoteDraft('');
  }, []);

  const commitEditExtract = useCallback(async (extractId: string) => {
    if (committingExtractRef.current) return;
    committingExtractRef.current = true;
    try {
      const trimmed = extractNoteDraft.trim();
      await api.updateExtract(extractId, { note_annotation: trimmed.length > 0 ? trimmed : null });
      await refreshTreeData();
      setEditingExtractId(null);
      setExtractNoteDraft('');
      toast('已更新摘录批注');
    } catch (err: unknown) {
      toast(errorMessage(err, '更新摘录批注失败'), true);
    } finally {
      committingExtractRef.current = false;
    }
  }, [extractNoteDraft, refreshTreeData, toast]);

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
  }, [deleteBusy, deleteNode, hoistedId, onDeleteTopic, setHoistedId, toast]);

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

  return {
    renamingId,
    setRenamingId,
    renameDraft,
    setRenameDraft,
    editingExtractId,
    extractNoteDraft,
    setExtractNoteDraft,
    startEditExtract,
    commitEditExtract,
    cancelEditExtract,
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
  };
}
