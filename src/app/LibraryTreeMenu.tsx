import { type CSSProperties, useEffect, useRef } from 'react';
import type { RevisionEntityType } from '../../shared/types.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import type { LibraryNode } from './treeModel.ts';

export interface LibraryTreeMenuState {
  node: LibraryNode;
  x: number;
  y: number;
}

export interface LibraryTreeMenuProps {
  menu: LibraryTreeMenuState | null;
  activeHookTopicId?: string | null;
  isHoisted?: boolean;
  onClose: () => void;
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

export function LibraryTreeMenu({
  menu,
  activeHookTopicId = null,
  isHoisted = false,
  onClose,
  onReviewBranch,
  onRandomTestBranch,
  onBranchStats,
  onHoistBranch,
  onMoveElement,
  onOpenParameters,
  onDoneTopic,
  onNewSiblingDoc,
  onNewChildDoc,
  onNewSubFolder,
  onDuplicateNode,
  onExpandBranchOnly,
  onToggleDismiss,
  onTogglePinned,
  onToggleConcept,
  onSetHook,
  onEditPriority,
  onStartRename,
  onRequestDelete,
  onInspectCardNode,
  onPracticeCardNode,
  onOpenCardParent,
  onDeleteCardNode,
  onOpenHistory,
}: LibraryTreeMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { mounted, state } = usePresence(Boolean(menu), DURATION_MS.exit);
  const lastMenuRef = useRef<{ menu: LibraryTreeMenuState; isHoisted: boolean } | null>(null);

  if (menu) {
    lastMenuRef.current = { menu, isHoisted };
  }

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, onClose]);

  if (!mounted || !lastMenuRef.current) return null;

  const activeMenu = menu ?? lastMenuRef.current.menu;
  const effectiveHoisted = menu ? isHoisted : lastMenuRef.current.isHoisted;
  const { node, x, y } = activeMenu;
  const popX = Math.max(8, Math.min(x, window.innerWidth - 244));
  const popY = Math.max(8, Math.min(y, window.innerHeight - 480));

  if (node.kind === 'card' && node.card) {
    return (
      <div
        ref={ref}
        className="ctx-menu"
        data-state={state}
        role="menu"
        style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
      >
        {onInspectCardNode && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onInspectCardNode(node);
              onClose();
            }}
          >
            在画布打开 / 编辑
          </button>
        )}
        {onPracticeCardNode && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onPracticeCardNode(node);
              onClose();
            }}
          >
            立即复习
          </button>
        )}
        {onOpenHistory && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onOpenHistory('card', node.card!.id, node.title);
              onClose();
            }}
          >
            修改历史
          </button>
        )}
        {onOpenParameters && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onOpenParameters(node);
              onClose();
            }}
          >
            元素参数 (⌃⇧P)
          </button>
        )}
        {onMoveElement && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onMoveElement(node);
              onClose();
            }}
          >
            移动卡片到其他主题 (⇧⌃V)
          </button>
        )}
        {onOpenCardParent && node.parentTopicId && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onOpenCardParent(node.parentTopicId!);
              onClose();
            }}
          >
            定位父文档
          </button>
        )}
        {onDeleteCardNode && (
          <>
            <div className="ctx-sep" />
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              onClick={() => {
                onDeleteCardNode(node);
                onClose();
              }}
            >
              删除卡片
            </button>
          </>
        )}
      </div>
    );
  }

  const isConcept = Boolean(node.topic.is_concept);
  const isHook = activeHookTopicId === node.id;
  const isDismissed = node.topic.status !== 'open';

  return (
    <div
      ref={ref}
      className="ctx-menu"
      data-state={state}
      role="menu"
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onReviewBranch(node);
          onClose();
        }}
      >
        复习此分支 (⌥L)
      </button>
      {onRandomTestBranch && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRandomTestBranch(node);
            onClose();
          }}
        >
          随机抽测分支 (F11)
        </button>
      )}
      {onHoistBranch && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onHoistBranch(node);
            onClose();
          }}
        >
          {effectiveHoisted ? '退出分支聚焦' : '聚焦此分支'}
        </button>
      )}
      {onBranchStats && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onBranchStats(node);
            onClose();
          }}
        >
          统计与处理分支 (⌥B)
        </button>
      )}
      {onExpandBranchOnly && node.children.length > 0 && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onExpandBranchOnly(node);
            onClose();
          }}
        >
          仅展开当前分支
        </button>
      )}
      <div className="ctx-sep" />
      {onNewSiblingDoc && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onNewSiblingDoc(node.topic.parent_id ?? null);
            onClose();
          }}
        >
          新建同级文档 (Insert)
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNewChildDoc(node.id);
          onClose();
        }}
      >
        新建子文档 (⇧Insert)
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNewSubFolder(node.id);
          onClose();
        }}
      >
        新建子文件夹
      </button>
      {onMoveElement && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onMoveElement(node);
            onClose();
          }}
        >
          移动元素到… (⇧⌃V)
        </button>
      )}
      {onDuplicateNode && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onDuplicateNode(node);
            onClose();
          }}
        >
          复制为子节点 (⌥D)
        </button>
      )}
      <div className="ctx-sep" />
      {onOpenParameters && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenParameters(node);
            onClose();
          }}
        >
          元素参数 (⌃⇧P)
        </button>
      )}
      {onOpenHistory && !node.topic.is_folder && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenHistory('topic', node.id, node.title);
            onClose();
          }}
        >
          修改历史
        </button>
      )}
      {onToggleDismiss && !node.topic.is_folder && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleDismiss(node);
            onClose();
          }}
        >
          {isDismissed ? '恢复到阅读队列 (⌃D)' : '移出阅读队列 (⌃D)'}
        </button>
      )}
      {onDoneTopic && !node.topic.is_folder && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onDoneTopic(node);
            onClose();
          }}
        >
          消化清空（保留子卡）
        </button>
      )}
      {onToggleConcept && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleConcept(node);
            onClose();
          }}
        >
          {isConcept ? '取消概念节点' : '设为概念节点'}
        </button>
      )}
      {onSetHook && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onSetHook(node);
            onClose();
          }}
        >
          {isHook ? '取消默认收纳点' : '设为默认收纳点'}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onTogglePinned(node);
          onClose();
        }}
      >
        {node.topic.pinned ? '取消置顶' : '置顶'}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onEditPriority(node);
          onClose();
        }}
      >
        优先级 (P{node.topic.priority} · Top {Math.max(0, 100 - node.topic.priority)}%)
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onStartRename(node);
          onClose();
        }}
      >
        重命名 (F2)
      </button>
      <div className="ctx-sep" />
      <button
        type="button"
        role="menuitem"
        className="is-danger"
        onClick={() => {
          onRequestDelete(node);
          onClose();
        }}
      >
        删除元素 / 分支…
      </button>
    </div>
  );
}
