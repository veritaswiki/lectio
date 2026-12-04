import { Library, Pin, Trash2, X } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type {
  Card,
  Extract,
  RevisionEntityType,
  Topic,
  TopicStatus,
} from '../../shared/types.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { fmtCompactCount } from '../ui/Formatters.ts';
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

export function KnowledgeDrawer({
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
        aria-label="资料库"
      >
        <div className="knowledge-drawer-head">
          <div className="knowledge-drawer-title">
            <Library size={14} strokeWidth={1.75} />
            <strong>资料库</strong>
            <span className="num">
              {fmtCompactCount(topics.filter((t) => !t.is_folder).length)} 篇
            </span>
          </div>
          <div className="knowledge-drawer-actions">
            <button
              type="button"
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
                onOpenTopic={(id) => {
                  onOpenTopic(id);
                  if (!pinned) onClose();
                }}
                onSelectCard={(cardId, initialMode) => {
                  onSelectCard(cardId, initialMode);
                  if (!pinned) onClose();
                }}
                onPracticeCard={(card) => {
                  onPracticeCard(card);
                  if (!pinned) onClose();
                }}
                onOpenHistory={onOpenHistory}
                onUndo={onUndo}
                onRefreshSnapshot={onRefreshSnapshot}
                onRefreshCards={onRefreshCards}
                onCreateTopic={onCreateTopic}
                onMoveTopic={onMoveTopic}
                onRenameTopic={async (id, title) => {
                  await onPatchTopic(id, { title });
                  toast('已重命名');
                }}
                onPatchTopic={async (id, patch) => {
                  await onPatchTopic(id, patch);
                }}
                onDuplicateTopic={onDuplicateTopic}
                onSetHookTopic={onSetHookTopic}
                onDeleteTopic={onDeleteTopic}
                onReviewBranch={(id, title) => {
                  onSetReviewScope({ id, title, kind: 'branch' });
                  onSetMode('memory');
                  if (!pinned) onClose();
                  toast(`已锁定复习分支：${title}`);
                }}
                onRandomTestBranch={(id, title) => {
                  onSetReviewScope({ id, title, kind: 'random_branch' });
                  onSetMode('memory');
                  if (!pinned) onClose();
                  toast(`已启动分支随机抽测 (F11)：${title}`);
                }}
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
              onClick={() => {
                onOpenTrash();
                if (!pinned) onClose();
              }}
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
              onDoubleClick={() => onSidebarWidthChange(SIDEBAR_WIDTH_DEFAULT)}
            />
          </Suspense>
        )}
      </aside>
    </>
  );
}
