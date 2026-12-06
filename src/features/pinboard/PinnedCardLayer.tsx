import { CalendarDays, ChevronDown, ChevronUp, PanelRightClose, PanelRightOpen, RotateCcw, X } from 'lucide-react';
import { useMemo } from 'react';
import type { AtomicNote, Extract, Topic } from '../../../shared/types.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { computeDetachedZIndex, PINBOARD_MAX_ITEMS } from './pinboardTypes.ts';
import { PinnedCardWindow } from './PinnedCardWindow.tsx';
import type { PinboardController } from './usePinnedCards.ts';

export interface PinnedCardLayerProps {
  pinboard: PinboardController;
  notes: readonly AtomicNote[];
  extracts: readonly Extract[];
  topics: readonly Topic[];
  suppressMobileBar?: boolean;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenWhiteboard?: (boardId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function PinnedCardLayer({
  pinboard,
  notes,
  extracts,
  topics,
  suppressMobileBar = false,
  onOpenTopic,
  onOpenNote,
  onOpenWhiteboard,
  onRefreshSnapshot,
  toast,
}: PinnedCardLayerProps) {
  const { enabled, state, dailyBusy } = pinboard;

  const noteById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const extractById = useMemo(() => new Map(extracts.map((e) => [e.id, e])), [extracts]);
  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);

  if (!enabled || state.items.length === 0) return null;

  const isMobile = state.mode === 'collapsed_mobile';
  const dockedItems = isMobile ? state.items : state.items.filter((it) => !it.detached);
  const detachedItems = isMobile ? [] : state.items.filter((it) => it.detached);

  const renderCard = (entry: (typeof state.items)[number], detachedIdx?: number) => {
    const note = entry.kind === 'note' ? noteById.get(entry.id) : undefined;
    const extract = entry.kind === 'extract' ? extractById.get(entry.id) : undefined;
    const topic = entry.kind === 'topic' ? topicById.get(entry.id) : undefined;
    const sourceTopicId = note?.topic_id ?? extract?.topic_id ?? null;
    const sourceTopic = sourceTopicId ? topicById.get(sourceTopicId) : undefined;

    return (
      <PinnedCardWindow
        key={entry.key}
        entry={entry}
        note={note}
        extract={extract}
        topic={topic}
        sourceTopic={sourceTopic}
        focused={state.focusedKey === entry.key}
        infoOpen={state.infoKey === entry.key}
        isMobile={isMobile}
        zIndex={
          detachedIdx !== undefined
            ? computeDetachedZIndex(detachedIdx, detachedItems.length)
            : undefined
        }
        dailyBusy={dailyBusy}
        onFocus={() => pinboard.focusItem(entry.key)}
        onUnpin={() => pinboard.unpinItem(entry.key)}
        onDetach={() => pinboard.detachItem(entry.key)}
        onDock={() => pinboard.dockItem(entry.key)}
        onMoveDetached={(rect) => pinboard.moveDetached(entry.key, rect)}
        onToggleInfo={() => pinboard.toggleInfo(entry.key)}
        onCloseInfo={pinboard.closeInfo}
        onOpenTopic={onOpenTopic}
        onOpenNote={onOpenNote}
        onOpenWhiteboard={onOpenWhiteboard}
        onPinDailyNote={() => void pinboard.pinDailyNote()}
        onRefreshSnapshot={onRefreshSnapshot}
        toast={toast}
      />
    );
  };

  if (isMobile) {
    if (suppressMobileBar) return null;
    return (
      <>
        <div className="pin-mobile-bar" role="region" aria-label="移动端置顶卡片入口">
          <button
            type="button"
            className="pin-mobile-toggle"
            aria-expanded={state.mobileSheetOpen}
            onClick={() => pinboard.setMobileSheetOpen(!state.mobileSheetOpen)}
          >
            <span className="pin-mobile-dot" aria-hidden="true" />
            <span className="num">Pin · {state.items.length}</span>
            {state.mobileSheetOpen ? (
              <ChevronDown size={14} strokeWidth={1.75} />
            ) : (
              <ChevronUp size={14} strokeWidth={1.75} />
            )}
          </button>
          <div className="pin-mobile-actions">
            <button
              type="button"
              className="pin-mobile-action-btn"
              disabled={dailyBusy}
              onClick={() => void pinboard.pinDailyNote()}
            >
              <CalendarDays size={14} strokeWidth={1.75} />
              <span>日记</span>
            </button>
            <button
              type="button"
              className="pin-mobile-action-btn"
              aria-label={`关闭全部 ${state.items.length} 张置顶卡`}
              onClick={pinboard.clearAll}
            >
              <X size={14} strokeWidth={1.75} />
              <span className="num">关闭 {state.items.length}</span>
            </button>
          </div>
        </div>

        {state.mobileSheetOpen && (
          <div className="pin-mobile-sheet" role="dialog" aria-label="置顶卡片抽屉">
            <div className="pin-mobile-sheet-head">
              <span className="pin-dock-title num">
                置顶卡片 · {state.items.length}/{PINBOARD_MAX_ITEMS}
              </span>
              <div className="pin-dock-actions">
                {state.undoStack.length > 0 && (
                  <button
                    type="button"
                    className="pin-quiet-btn"
                    onClick={pinboard.undo}
                  >
                    <RotateCcw size={12} strokeWidth={1.75} />
                    <span>撤销</span>
                  </button>
                )}
                <button
                  type="button"
                  className="pin-quiet-btn"
                  onClick={() => pinboard.setMobileSheetOpen(false)}
                >
                  收起
                </button>
              </div>
            </div>
            <div className="pin-mobile-sheet-list">
              {dockedItems.map((entry) => renderCard(entry))}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {dockedItems.length > 0 && state.sidebarCollapsed && (
        <button
          type="button"
          className="pin-split-collapsed-tab"
          title="展开右侧分屏对比工作栏"
          aria-label="展开右侧分屏对比工作栏"
          onClick={pinboard.toggleSidebarCollapse}
        >
          <PanelRightOpen size={14} strokeWidth={1.75} />
          <span className="num">分屏 · {dockedItems.length}</span>
        </button>
      )}

      {dockedItems.length > 0 && !state.sidebarCollapsed && (
        <aside className="pin-dock-rail" aria-label="右侧分屏对比工作栏">
          <div className="pin-dock-head">
            <span className="pin-dock-title num">
              分屏 · {state.items.length}/{PINBOARD_MAX_ITEMS}
            </span>
            <div className="pin-dock-actions">
              <button
                type="button"
                className="pin-quiet-btn"
                title="打开或创建今日日记并置顶"
                disabled={dailyBusy}
                onClick={() => void pinboard.pinDailyNote()}
              >
                <CalendarDays size={12} strokeWidth={1.75} />
                <span>日记</span>
              </button>
              {state.undoStack.length > 0 && (
                <button
                  type="button"
                  className="pin-quiet-btn"
                  title="撤销上一次 Pin 操作"
                  onClick={pinboard.undo}
                >
                  <RotateCcw size={12} strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                className="pin-quiet-btn"
                title="折叠右侧分屏对比栏"
                aria-label="折叠右侧分屏对比栏"
                onClick={pinboard.toggleSidebarCollapse}
              >
                <PanelRightClose size={12} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                className="pin-quiet-btn"
                title={`一键关闭全部 ${state.items.length} 张置顶卡`}
                onClick={pinboard.clearAll}
              >
                <span className="num">× 关闭 {state.items.length}</span>
              </button>
            </div>
          </div>
          <div className="pin-dock-stack">
            {dockedItems.map((entry) => renderCard(entry))}
          </div>
        </aside>
      )}

      {detachedItems.length > 0 && (
        <div className="pin-detached-layer" aria-label="自由拆出置顶浮窗层">
          {detachedItems.map((entry, idx) => renderCard(entry, idx))}
        </div>
      )}
    </>
  );
}
