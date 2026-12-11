import { Library, Pin, Trash2, X } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useMemo } from 'react';
import type {
  Card,
  Extract,
  RevisionEntityType,
  Topic,
  TopicStatus,
} from '../../shared/types.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { computeMobileDrawerGeometry } from '../ui/mobileErgonomics.ts';
import { CardLibrarySkeleton } from '../ui/Skeleton.tsx';
import type { ToastFn } from '../ui/Toast.tsx';
import { prefetchTrashDialog } from './AppModals.tsx';
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from './useLayoutConfig.ts';
import type { CardOpenMode, ReviewScope, WorkspaceMode } from './workspaceTypes.ts';

const loadLibraryPanel = () =>
  import('../features/library/LibraryPanel.tsx').then((m) => ({ default: m.LibraryPanel }));
const LibraryPanel = lazy(loadLibraryPanel);
const ResizeHandle = lazy(() =>
  import('../ui/ResizeHandle.tsx').then((m) => ({ default: m.ResizeHandle })),
);

let libraryPrefetched = false;
export function prefetchLibraryPanel(): void {
  if (libraryPrefetched) return;
  libraryPrefetched = true;
  void loadLibraryPanel().catch(() => {
    libraryPrefetched = false;
  });
}

export interface KnowledgeDrawerProps {
  mounted: boolean;
  state: 'open' | 'closing';
  pinned: boolean;
  sidebarWidth: number;
  topics: Topic[];
  extracts: Extract[];
  cards: Card[];
  queue: Topic[];
  activeTopicId: string | null;
  activeCardId: string | null;
  activeHookTopicId: string | null;
  trashCount: number;
  trashOpen: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  onOpenTrash: () => void;
  onSidebarWidthChange: (width: number) => void;
  onOpenTopic: (id: string) => void;
  onSelectCard: (cardId: string, initialMode?: CardOpenMode) => void;
  onPracticeCard: (card: Card) => void;
  onOpenHistory: (entityType: RevisionEntityType, entityId: string, title: string) => void;
  onUndo: () => Promise<void>;
  onRefreshSnapshot: (opts?: { force_full?: boolean; include_cards?: boolean }) => Promise<unknown>;
  onRefreshCards: () => Promise<unknown>;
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
  onPatchTopic: (
    id: string,
    patch: { title?: string; priority?: number; pinned?: number; is_concept?: number; status?: TopicStatus },
  ) => Promise<unknown>;
  onDuplicateTopic: (id: string, asChild?: boolean) => Promise<Topic>;
  onSetHookTopic: (topicId: string | null) => Promise<void>;
  onDeleteTopic: (id: string, opts?: { cascade?: boolean }) => Promise<void>;
  onSetReviewScope: (scope: ReviewScope) => void;
  onSetMode: (mode: WorkspaceMode) => void;
  toast: ToastFn;
}

export const KnowledgeDrawer = memo(function KnowledgeDrawer({
  mounted,
  state,
  pinned,
  sidebarWidth,
  topics,
  extracts,
  cards,
  queue,
  activeTopicId,
  activeCardId,
  activeHookTopicId,
  trashCount,
  trashOpen,
  onClose,
  onTogglePin,
  onOpenTrash,
  onSidebarWidthChange,
  onOpenTopic,
  onSelectCard,
  onPracticeCard,
  onOpenHistory,
  onUndo,
  onRefreshSnapshot,
  onRefreshCards,
  onCreateTopic,
  onMoveTopic,
  onPatchTopic,
  onDuplicateTopic,
  onSetHookTopic,
  onDeleteTopic,
  onSetReviewScope,
  onSetMode,
  toast,
}: KnowledgeDrawerProps) {
  const docCount = useMemo(() => {
    let count = 0;
    for (const topic of topics) {
      if (!topic.is_folder) count += 1;
    }
    return count;
  }, [topics]);

  const handleOpenTopic = useCallback(
    (id: string) => {
      onOpenTopic(id);
      if (!pinned) onClose();
    },
    [onOpenTopic, pinned, onClose],
  );

  const handleSelectCard = useCallback(
    (cardId: string, initialMode?: CardOpenMode) => {
      onSelectCard(cardId, initialMode);
      if (!pinned) onClose();
    },
    [onSelectCard, pinned, onClose],
  );

  const handlePracticeCard = useCallback(
    (card: Card) => {
      onPracticeCard(card);
      if (!pinned) onClose();
    },
    [onPracticeCard, pinned, onClose],
  );

  const handleRenameTopic = useCallback(
    async (id: string, title: string) => {
      await onPatchTopic(id, { title });
      toast('已重命名');
    },
    [onPatchTopic, toast],
  );

  const handlePatchTopic = useCallback(
    async (
      id: string,
      patch: { title?: string; priority?: number; pinned?: number; is_concept?: number; status?: TopicStatus },
    ) => {
      await onPatchTopic(id, patch);
    },
    [onPatchTopic],
  );

  const handleReviewBranch = useCallback(
    (id: string, title: string) => {
      onSetReviewScope({ id, title, kind: 'branch' });
      onSetMode('memory');
      if (!pinned) onClose();
      toast(`已锁定复习分支：${title}`);
    },
    [onSetReviewScope, onSetMode, pinned, onClose, toast],
  );

  const handleRandomTestBranch = useCallback(
    (id: string, title: string) => {
      onSetReviewScope({ id, title, kind: 'random_branch' });
      onSetMode('memory');
      if (!pinned) onClose();
      toast(`已启动分支随机抽测 (F11)：${title}`);
    },
    [onSetReviewScope, onSetMode, pinned, onClose, toast],
  );

  const handleOpenTrash = useCallback(() => {
    onOpenTrash();
    if (!pinned) onClose();
  }, [onOpenTrash, pinned, onClose]);

  const handleResetSidebarWidth = useCallback(() => {
    onSidebarWidthChange(SIDEBAR_WIDTH_DEFAULT);
  }, [onSidebarWidthChange]);

  const drawerGeom = useMemo(
    () =>
      computeMobileDrawerGeometry(
        typeof window !== 'undefined' ? window.innerWidth : 1280,
        sidebarWidth,
      ),
    [sidebarWidth],
  );

  if (!mounted) return null;

  return (
    <>
      {!pinned && (
        <div
          className="knowledge-drawer-scrim"
          data-state={state}
          aria-hidden="true"
          onClick={onClose}
        />
      )}
      <aside
        className={`knowledge-drawer${pinned ? ' is-pinned' : ''}`}
        data-state={state}
        data-drawer-width={drawerGeom.width}
        aria-label="资料库"
      >
        <div className="knowledge-drawer-head">
          <div className="knowledge-drawer-title">
            <Library size={14} strokeWidth={1.75} />
            <strong>资料库</strong>
            <span className="num">
              {fmtCompactCount(docCount)} 篇
            </span>
          </div>
          <div className="knowledge-drawer-actions">
            <button
              type="button"
              data-touch-target="true"
              className={`icon-btn${pinned ? ' is-on' : ''}`}
              title={
                pinned
                  ? '取消固定侧栏（打开文章后自动收起）'
                  : '固定侧栏（分栏停靠并支持拖拽调宽）'
              }
              aria-label={pinned ? '取消固定侧栏' : '固定侧栏'}
              aria-pressed={pinned}
              onClick={onTogglePin}
            >
              <Pin size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              data-touch-target="true"
              className="icon-btn"
              title="收起资料库侧栏 (⌘\ / Esc)"
              aria-label="收起资料库侧栏"
              onClick={onClose}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="knowledge-drawer-body">
          <ErrorBoundary label="资料库">
            <Suspense fallback={<CardLibrarySkeleton />}>
              <LibraryPanel
                topics={topics}
                extracts={extracts}
                cards={cards}
                queue={queue}
                activeTopicId={activeTopicId}
                activeCardId={activeCardId}
                activeHookTopicId={activeHookTopicId}
                onOpenTopic={handleOpenTopic}
                onSelectCard={handleSelectCard}
                onPracticeCard={handlePracticeCard}
                onOpenHistory={onOpenHistory}
                onUndo={onUndo}
                onRefreshSnapshot={onRefreshSnapshot}
                onRefreshCards={onRefreshCards}
                onCreateTopic={onCreateTopic}
                onMoveTopic={onMoveTopic}
                onRenameTopic={handleRenameTopic}
                onPatchTopic={handlePatchTopic}
                onDuplicateTopic={onDuplicateTopic}
                onSetHookTopic={onSetHookTopic}
                onDeleteTopic={onDeleteTopic}
                onReviewBranch={handleReviewBranch}
                onRandomTestBranch={handleRandomTestBranch}
                toast={toast}
              />
            </Suspense>
          </ErrorBoundary>
        </div>

        {trashCount > 0 && (
          <footer className="knowledge-drawer-foot" aria-label="垃圾箱">
            <button
              type="button"
              className={`drawer-foot-btn${trashOpen ? ' is-on' : ''}`}
              title={`打开垃圾箱（${fmtCompactCount(trashCount)} 项可恢复）`}
              aria-label="打开垃圾箱"
              onMouseEnter={prefetchTrashDialog}
              onClick={handleOpenTrash}
            >
              <Trash2 size={14} strokeWidth={1.75} />
              <span>垃圾箱</span>
              <span className="drawer-foot-count num">{fmtCompactCount(trashCount)}</span>
            </button>
          </footer>
        )}

        {pinned && (
          <Suspense fallback={null}>
            <ResizeHandle
              edge="right"
              label="拖拽调整资料库侧栏宽度（双击恢复默认）"
              value={sidebarWidth}
              min={SIDEBAR_WIDTH_MIN}
              max={SIDEBAR_WIDTH_MAX}
              onChange={onSidebarWidthChange}
              onDoubleClick={handleResetSidebarWidth}
            />
          </Suspense>
        )}
      </aside>
    </>
  );
});
