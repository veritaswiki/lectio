import { useEffect } from 'react';
import type { AtomicNote, Card, Extract, Topic } from '../../../shared/types.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { appendWhiteboardCardToDailyNote } from '../outliner/outlinerWhiteboardSync.ts';
import { useWhiteboardController } from './useWhiteboardController.ts';
import { WhiteboardCanvas } from './WhiteboardCanvas.tsx';
import { WhiteboardChrome } from './WhiteboardChrome.tsx';
import { computeCursorZoomViewport } from './whiteboardTypes.ts';

export interface WhiteboardViewProps {
  initialBoardId?: string | null;
  guestPreview?: boolean;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  extracts: readonly Extract[];
  cards: readonly Card[];
  targetRetention: number;
  onOpenTopic: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
  onOpenDaily?: () => void;
  onOpenGraph?: () => void;
  onStartScopedReview: (scope: ReviewScope) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function WhiteboardView({
  initialBoardId,
  guestPreview = false,
  topics,
  notes,
  extracts,
  cards,
  targetRetention,
  onOpenTopic,
  onOpenNote,
  onOpenDaily,
  onOpenGraph,
  onStartScopedReview,
  onRefreshSnapshot,
  toast,
}: WhiteboardViewProps) {
  const wbCopy = useWorkspaceCopy().whiteboard;
  const ctrl = useWhiteboardController({
    initialBoardId,
    guestPreview,
    topics,
    notes,
    extracts,
    cards,
    targetRetention,
    onStartScopedReview,
    onRefreshSnapshot,
    toast,
  });

  const { state, dispatch, stageSizeRef, addNewCardAt, groupSelectionIntoSection, createSubboardNode, fitViewport } = ctrl;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'REDO' : 'UNDO' });
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.shiftKey && e.key === '!') { e.preventDefault(); fitViewport(false); return; }
      if (e.shiftKey && e.key === '@') { e.preventDefault(); fitViewport(true); return; }
      const k = e.key.toLowerCase();
      const centerWorld = () => {
        const { w, h } = stageSizeRef.current;
        return {
          x: (w / 2 - state.viewport.x) / state.viewport.zoom - 140,
          y: (h / 2 - state.viewport.y) / state.viewport.zoom - 90,
        };
      };
      if (k === 'v' || k === 'escape') { e.preventDefault(); dispatch({ type: 'SET_MODE', mode: 'idle' }); }
      else if (k === 'n') { e.preventDefault(); void addNewCardAt(centerWorld(), 'card'); }
      else if (k === 't') { e.preventDefault(); void addNewCardAt(centerWorld(), 'text', 'yellow'); }
      else if (k === 'c') { e.preventDefault(); dispatch({ type: 'SET_MODE', mode: state.mode === 'connecting' ? 'idle' : 'connecting' }); }
      else if (k === 'g') { e.preventDefault(); groupSelectionIntoSection(); }
      else if (k === 'w') { e.preventDefault(); void createSubboardNode(); }
      else if (k === 'delete' || k === 'backspace') { e.preventDefault(); dispatch({ type: 'DELETE_SELECTED' }); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [addNewCardAt, createSubboardNode, dispatch, fitViewport, groupSelectionIntoSection, stageSizeRef, state.mode, state.viewport]);

  const handleSendToDaily = (title: string, content: string, refId?: string | null) => {
    void appendWhiteboardCardToDailyNote({ title, content, refId })
      .then((res) => {
        void onRefreshSnapshot();
        toast(`已加入今日日记「${res.noteTitle}」`, {
          action: onOpenDaily ? { label: '打开日记', onClick: onOpenDaily } : undefined,
        });
      })
      .catch((err: unknown) => toast(errorMessage(err, '写入今日日记失败'), true));
  };

  if (!ctrl.enabled) {
    return (
      <div className="wb-workspace is-disabled">
        <div className="wb-empty-state">空间白板已通过 Feature Flag (`lectio:ff:whiteboard`) 关闭。</div>
      </div>
    );
  }

  const centerWorld = () => {
    const { w, h } = stageSizeRef.current;
    return {
      x: (w / 2 - state.viewport.x) / state.viewport.zoom - 140,
      y: (h / 2 - state.viewport.y) / state.viewport.zoom - 90,
    };
  };

  const handleStepZoom = (delta: number) => {
    const { w, h } = stageSizeRef.current;
    const nextVp = computeCursorZoomViewport(state.viewport, w / 2, h / 2, state.viewport.zoom + delta);
    dispatch({ type: 'SET_VIEWPORT', viewport: nextVp, markDirty: true });
  };

  return (
    <div className="wb-workspace" data-wb-board-id={ctrl.activeBoard?.id ?? ''}>
      <WhiteboardChrome
        boards={ctrl.boards}
        breadcrumbs={ctrl.breadcrumbs}
        activeBoard={ctrl.activeBoard}
        isVirtualPreview={ctrl.isVirtualPreview}
        saving={ctrl.saving}
        state={state}
        dispatch={dispatch}
        topics={topics}
        notes={notes}
        onSwitchBoard={(id) => void ctrl.loadBoardById(id)}
        onCreateBoard={() => void ctrl.createRootBoard()}
        onAddCard={() => void addNewCardAt(centerWorld(), 'card')}
        onAddText={() => void addNewCardAt(centerWorld(), 'text', 'yellow')}
        onGroupSection={groupSelectionIntoSection}
        onCreateSubboard={() => void createSubboardNode()}
        onPlaceExisting={ctrl.placeExistingRef}
        onReviewBoard={() => ctrl.startBoardOrSectionReview()}
        onOpenGraph={onOpenGraph}
        onFitAll={() => fitViewport(false)}
        onStepZoom={handleStepZoom}
      />

      {ctrl.loading ? (
        <div className="wb-loading">{wbCopy.loading}</div>
      ) : (
        <WhiteboardCanvas
          state={state}
          dispatch={dispatch}
          stageSizeRef={stageSizeRef}
          topics={topics}
          notes={notes}
          extracts={extracts}
          boards={ctrl.boards}
          heatByItemId={ctrl.heatByItemId}
          onAddNewCardAt={(pt) => void addNewCardAt(pt, 'card')}
          onOpenTopic={onOpenTopic}
          onOpenNote={onOpenNote}
          onSendToDaily={handleSendToDaily}
          onOpenSubboard={(id) => void ctrl.loadBoardById(id)}
          onReviewSection={(sec) => ctrl.startBoardOrSectionReview(sec)}
          onRefreshSnapshot={onRefreshSnapshot}
        />
      )}
    </div>
  );
}
