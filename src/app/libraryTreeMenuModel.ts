import type { RevisionEntityType } from '../../shared/types.ts';
import type { LibraryNode } from './treeModel.ts';

export interface LibraryTreeMenuState {
  node: LibraryNode;
  x: number;
  y: number;
}

export interface LibraryTreeMenuHandlers {
  activeHookTopicId?: string | null;
  isHoisted?: boolean;
  onReviewBranch: (node: LibraryNode) => void;
  onRandomTestBranch?: (node: LibraryNode) => void;
  onBranchStats?: (node: LibraryNode) => void;
  onHoistBranch?: (node: LibraryNode) => void;
  onMoveElement?: (node: LibraryNode) => void;
  onOpenParameters?: (node: LibraryNode) => void;
  onDoneTopic?: (node: LibraryNode) => void;
  onNewSiblingDoc?: (parentId: string | null) => void;
  onNewChildDoc: (parentId: string) => void;
  onNewSubFolder: (parentId: string) => void;
  onDuplicateNode?: (node: LibraryNode) => void;
  onExpandBranchOnly?: (node: LibraryNode) => void;
  onToggleDismiss?: (node: LibraryNode) => void;
  onTogglePinned: (node: LibraryNode) => void;
  onToggleConcept?: (node: LibraryNode) => void;
  onSetHook?: (node: LibraryNode) => void;
  onEditPriority: (node: LibraryNode) => void;
  onStartRename: (node: LibraryNode) => void;
  onRequestDelete: (node: LibraryNode) => void;
  onInspectCardNode?: (node: LibraryNode) => void;
  onPracticeCardNode?: (node: LibraryNode) => void;
  onOpenCardParent?: (topicId: string) => void;
  onDeleteCardNode?: (node: LibraryNode) => void;
  onOpenHistory?: (entityType: RevisionEntityType, entityId: string, title: string) => void;
}

export type MenuEntry =
  | { kind: 'sep'; id: string }
  | { kind: 'item'; id: string; label: string; danger?: boolean; action: () => void };

export function computeMenuPosition(
  x: number,
  y: number,
  viewportWidth: number,
  viewportHeight: number,
): { popX: number; popY: number } {
  const safeX = Number.isFinite(x) ? x : 8;
  const safeY = Number.isFinite(y) ? y : 8;
  const maxX = Math.max(8, Number.isFinite(viewportWidth) ? viewportWidth - 244 : 8);
  const maxY = Math.max(8, Number.isFinite(viewportHeight) ? viewportHeight - 480 : 8);
  return {
    popX: Math.min(Math.max(8, safeX), maxX),
    popY: Math.min(Math.max(8, safeY), maxY),
  };
}

export function collapseMenuSeparators(entries: readonly MenuEntry[]): MenuEntry[] {
  const result: MenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'sep' && (result.length === 0 || result[result.length - 1]?.kind === 'sep')) {
      continue;
    }
    result.push(entry);
  }
  while (result.length > 0 && result[result.length - 1]?.kind === 'sep') {
    result.pop();
  }
  return result;
}

export function buildLibraryTreeMenuEntries(
  node: LibraryNode,
  handlers: LibraryTreeMenuHandlers,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  const push = (id: string, label: string, action: () => void, danger?: boolean) => {
    entries.push(danger ? { kind: 'item', id, label, danger, action } : { kind: 'item', id, label, action });
  };
  const sep = (id: string) => entries.push({ kind: 'sep', id });

  if (node.kind === 'card' && node.card) {
    const card = node.card;
    if (handlers.onInspectCardNode) push('inspect-card', '在画布打开 / 编辑', () => handlers.onInspectCardNode?.(node));
    if (handlers.onPracticeCardNode) push('practice-card', '立即复习', () => handlers.onPracticeCardNode?.(node));
    if (handlers.onOpenHistory) push('card-history', '修改历史', () => handlers.onOpenHistory?.('card', card.id, node.title));
    if (handlers.onOpenParameters) push('card-parameters', '元素参数 (⌃⇧P)', () => handlers.onOpenParameters?.(node));
    if (handlers.onMoveElement) push('card-move', '移动卡片到其他主题 (⇧⌃V)', () => handlers.onMoveElement?.(node));
    if (handlers.onOpenCardParent && node.parentTopicId) {
      const parentTopicId = node.parentTopicId;
      push('card-parent', '定位父文档', () => handlers.onOpenCardParent?.(parentTopicId));
    }
    sep('card-sep-danger');
    if (handlers.onDeleteCardNode) push('delete-card', '删除卡片', () => handlers.onDeleteCardNode?.(node), true);
    return collapseMenuSeparators(entries);
  }

  const isHoisted = Boolean(handlers.isHoisted);
  const isDismissed = node.topic.status !== 'open';
  const isConcept = Boolean(node.topic.is_concept);
  const isHook = handlers.activeHookTopicId === node.id;

  push('review-branch', '复习此分支 (⌥L)', () => handlers.onReviewBranch(node));
  if (handlers.onRandomTestBranch) push('random-test-branch', '随机抽测分支 (F11)', () => handlers.onRandomTestBranch?.(node));
  if (handlers.onHoistBranch) push('hoist-branch', isHoisted ? '退出分支聚焦' : '聚焦此分支', () => handlers.onHoistBranch?.(node));
  if (handlers.onBranchStats) push('branch-stats', '统计与处理分支 (⌥B)', () => handlers.onBranchStats?.(node));
  if (handlers.onExpandBranchOnly && node.children.length > 0) push('expand-branch-only', '仅展开当前分支', () => handlers.onExpandBranchOnly?.(node));
  sep('sep-branch');
  if (handlers.onNewSiblingDoc) push('new-sibling-doc', '新建同级文档 (Insert)', () => handlers.onNewSiblingDoc?.(node.topic.parent_id ?? null));
  push('new-child-doc', '新建子文档 (⇧Insert)', () => handlers.onNewChildDoc(node.id));
  push('new-sub-folder', '新建子文件夹', () => handlers.onNewSubFolder(node.id));
  if (handlers.onMoveElement) push('move-element', '移动元素到… (⇧⌃V)', () => handlers.onMoveElement?.(node));
  if (handlers.onDuplicateNode) push('duplicate-node', '复制为子节点 (⌥D)', () => handlers.onDuplicateNode?.(node));
  sep('sep-create');
  if (handlers.onOpenParameters) push('open-parameters', '元素参数 (⌃⇧P)', () => handlers.onOpenParameters?.(node));
  if (handlers.onOpenHistory && !node.topic.is_folder) push('open-history', '修改历史', () => handlers.onOpenHistory?.('topic', node.id, node.title));
  if (handlers.onToggleDismiss && !node.topic.is_folder) {
    push('toggle-dismiss', isDismissed ? '恢复到阅读队列 (⌃D)' : '移出阅读队列 (⌃D)', () => handlers.onToggleDismiss?.(node));
  }
  if (handlers.onDoneTopic && !node.topic.is_folder) push('done-topic', '消化清空（保留子卡）', () => handlers.onDoneTopic?.(node));
  if (handlers.onToggleConcept) push('toggle-concept', isConcept ? '取消概念节点' : '设为概念节点', () => handlers.onToggleConcept?.(node));
  if (handlers.onSetHook) push('set-hook', isHook ? '取消默认收纳点' : '设为默认收纳点', () => handlers.onSetHook?.(node));
  push('toggle-pinned', node.topic.pinned ? '取消置顶' : '置顶', () => handlers.onTogglePinned(node));
  push('edit-priority', `优先级 (P${node.topic.priority} · Top ${Math.max(0, 100 - node.topic.priority)}%)`, () => handlers.onEditPriority(node));
  push('start-rename', '重命名 (F2)', () => handlers.onStartRename(node));
  sep('sep-danger');
  push('request-delete', '删除元素 / 分支…', () => handlers.onRequestDelete(node), true);

  return collapseMenuSeparators(entries);
}
