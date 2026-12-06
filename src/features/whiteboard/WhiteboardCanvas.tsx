import {
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type PointerEvent,
  type WheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  AtomicNote,
  Extract,
  Topic,
  WhiteboardItem,
  WhiteboardSection,
  WhiteboardSummary,
} from '../../../shared/types.ts';
import type { WhiteboardAction, WhiteboardState } from './whiteboardStateTypes.ts';
import { makeClientId } from './whiteboardSeed.ts';
import {
  clampZoom,
  getVisibleWorldRect,
  normalizeMarquee,
  rectsIntersect,
  screenToWorld,
  type MemoryHeatSummary,
  type WorldPoint,
} from './whiteboardTypes.ts';
import { WhiteboardCardNode } from './WhiteboardCardNode.tsx';
import { WhiteboardEdgeSvg } from './WhiteboardEdgeSvg.tsx';
import { WhiteboardSectionLayer } from './WhiteboardSectionLayer.tsx';

export interface WhiteboardCanvasProps {
  state: WhiteboardState;
  dispatch: Dispatch<WhiteboardAction>;
  stageSizeRef: MutableRefObject<{ w: number; h: number }>;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  extracts: readonly Extract[];
  boards: readonly WhiteboardSummary[];
  heatByItemId: Map<string, MemoryHeatSummary>;
  onAddNewCardAt: (pt: WorldPoint) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
  onSendToDaily?: (title: string, content: string, refId?: string | null) => void;
  onOpenSubboard: (boardId: string) => void;
  onReviewSection: (section: WhiteboardSection) => void;
  onRefreshSnapshot: () => Promise<unknown>;
}

export function WhiteboardCanvas({
  state, dispatch, stageSizeRef, topics, notes, extracts, boards, heatByItemId,
  onAddNewCardAt, onOpenTopic, onOpenNote, onSendToDaily, onOpenSubboard, onReviewSection, onRefreshSnapshot,
}: WhiteboardCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 1200, h: 720 });
  const dragRef = useRef<{
    kind: 'pan' | 'items' | 'section' | null;
    startClientX: number;
    startClientY: number;
    origVpX: number;
    origVpY: number;
    origItems: Record<string, WorldPoint>;
    secId: string | null;
    secOrig: WorldPoint;
  }>({ kind: null, startClientX: 0, startClientY: 0, origVpX: 0, origVpY: 0, origItems: {}, secId: null, secOrig: { x: 0, y: 0 } });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.max(320, Math.round(r.width)), h: Math.max(240, Math.round(r.height)) };
      stageSizeRef.current = next;
      setStageSize(next);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageSizeRef]);

  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const noteById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const extractById = useMemo(() => new Map(extracts.map((e) => [e.id, e])), [extracts]);
  const boardById = useMemo(() => new Map(boards.map((b) => [b.id, b])), [boards]);
  const selectedSet = useMemo(() => new Set(state.selectedItemIds), [state.selectedItemIds]);

  const visibleWorld = useMemo(
    () => getVisibleWorldRect(state.viewport, stageSize.w, stageSize.h, 360),
    [stageSize.h, stageSize.w, state.viewport],
  );

  // Viewport culling: render only cards/sections intersecting expanded world viewport
  const visibleItems = useMemo(
    () => state.items.filter((it) => selectedSet.has(it.id) || state.editingItemId === it.id || rectsIntersect(visibleWorld, it)),
    [selectedSet, state.editingItemId, state.items, visibleWorld],
  );
  const visibleSections = useMemo(
    () => state.sections.filter((s) => state.selectedSectionId === s.id || rectsIntersect(visibleWorld, s)),
    [state.sections, state.selectedSectionId, visibleWorld],
  );

  const clientToWorld = (clientX: number, clientY: number): WorldPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    return screenToWorld(clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0), state.viewport);
  };

  const handleStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || e.altKey || state.mode === 'panning') {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan', startClientX: e.clientX, startClientY: e.clientY,
        origVpX: state.viewport.x, origVpY: state.viewport.y,
        origItems: {}, secId: null, secOrig: { x: 0, y: 0 },
      };
      return;
    }
    if (e.button !== 0) return;
    if (state.mode === 'connecting') {
      dispatch({ type: 'CANCEL_CONNECT' });
      return;
    }
    if (e.shiftKey) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dispatch({ type: 'BEGIN_MARQUEE', start: clientToWorld(e.clientX, e.clientY) });
      return;
    }
    dispatch({ type: 'CLEAR_SELECTION' });
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'pan', startClientX: e.clientX, startClientY: e.clientY,
      origVpX: state.viewport.x, origVpY: state.viewport.y,
      origItems: {}, secId: null, secOrig: { x: 0, y: 0 },
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (state.mode === 'selecting_marquee') {
      dispatch({ type: 'UPDATE_MARQUEE', current: clientToWorld(e.clientX, e.clientY) });
      return;
    }
    if (state.mode === 'connecting' && state.connectingFromId) {
      dispatch({ type: 'UPDATE_CONNECT', pointer: clientToWorld(e.clientX, e.clientY) });
      return;
    }
    const d = dragRef.current;
    if (!d.kind) return;
    const dx = e.clientX - d.startClientX;
    const dy = e.clientY - d.startClientY;
    if (d.kind === 'pan') {
      dispatch({ type: 'SET_VIEWPORT', viewport: { x: d.origVpX + dx, y: d.origVpY + dy, zoom: state.viewport.zoom } });
    } else if (d.kind === 'items') {
      const z = state.viewport.zoom;
      const next: Record<string, WorldPoint> = {};
      for (const [id, orig] of Object.entries(d.origItems)) next[id] = { x: orig.x + dx / z, y: orig.y + dy / z };
      dispatch({ type: 'MOVE_ITEMS', deltas: next });
    } else if (d.kind === 'section' && d.secId) {
      const z = state.viewport.zoom;
      dispatch({ type: 'PATCH_SECTION', id: d.secId, patch: { x: Math.round(d.secOrig.x + dx / z), y: Math.round(d.secOrig.y + dy / z) } });
    }
  };

  const handlePointerUp = () => {
    if (state.mode === 'selecting_marquee') { dispatch({ type: 'END_MARQUEE' }); return; }
    const d = dragRef.current;
    if (d.kind === 'items') dispatch({ type: 'END_DRAG' });
    else if (d.kind === 'pan') dispatch({ type: 'SET_VIEWPORT', viewport: state.viewport, markDirty: true });
    dragRef.current.kind = null;
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0022);
      const nextZoom = clampZoom(state.viewport.zoom * factor);
      const wx = (sx - state.viewport.x) / state.viewport.zoom;
      const wy = (sy - state.viewport.y) / state.viewport.zoom;
      dispatch({ type: 'SET_VIEWPORT', viewport: { x: sx - wx * nextZoom, y: sy - wy * nextZoom, zoom: nextZoom }, markDirty: true });
    } else {
      dispatch({ type: 'SET_VIEWPORT', viewport: { x: state.viewport.x - e.deltaX, y: state.viewport.y - e.deltaY, zoom: state.viewport.zoom }, markDirty: true });
    }
  };

  const handleCardPointerDown = (e: PointerEvent<HTMLElement>, item: WhiteboardItem) => {
    if (e.button !== 0 || state.editingItemId === item.id) return;
    e.stopPropagation();
    const ids = e.shiftKey ? Array.from(new Set([...state.selectedItemIds, item.id])) : selectedSet.has(item.id) ? state.selectedItemIds : [item.id];
    const origItems: Record<string, WorldPoint> = {};
    for (const id of ids) {
      const target = state.items.find((it) => it.id === id);
      if (target) origItems[id] = { x: target.x, y: target.y };
    }
    dragRef.current = { kind: 'items', startClientX: e.clientX, startClientY: e.clientY, origVpX: 0, origVpY: 0, origItems, secId: null, secOrig: { x: 0, y: 0 } };
    stageRef.current?.setPointerCapture(e.pointerId);
    dispatch({ type: 'BEGIN_DRAG', itemIds: ids });
  };

  const handleSectionDragStart = (e: PointerEvent<HTMLDivElement>, section: WhiteboardSection) => {
    e.stopPropagation();
    dragRef.current = { kind: 'section', startClientX: e.clientX, startClientY: e.clientY, origVpX: 0, origVpY: 0, origItems: {}, secId: section.id, secOrig: { x: section.x, y: section.y } };
    stageRef.current?.setPointerCapture(e.pointerId);
    dispatch({ type: 'SELECT_SECTION', id: section.id });
  };

  const marqueeRect = state.marqueeStart && state.marqueeCurrent ? normalizeMarquee(state.marqueeStart, state.marqueeCurrent) : null;

  return (
    <div
      ref={stageRef}
      className={`wb-stage is-mode-${state.mode}`}
      data-wb-visible-count={visibleItems.length}
      data-wb-total-count={state.items.length}
      style={{ '--board-zoom': String(state.viewport.zoom) } as CSSProperties}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      onDoubleClick={(e) => {
        if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('wb-world')) return;
        onAddNewCardAt(clientToWorld(e.clientX, e.clientY));
      }}
    >
      <div
        className="wb-world"
        style={{ transform: `translate3d(${state.viewport.x}px, ${state.viewport.y}px, 0) scale(${state.viewport.zoom})` }}
      >
        <WhiteboardSectionLayer
          sections={visibleSections}
          selectedSectionId={state.selectedSectionId}
          zoom={state.viewport.zoom}
          onSelectSection={(id) => dispatch({ type: 'SELECT_SECTION', id })}
          onRenameSection={(id, title) => dispatch({ type: 'PATCH_SECTION', id, patch: { title }, pushHistory: true })}
          onDragSectionStart={handleSectionDragStart}
          onReviewSection={onReviewSection}
        />

        <WhiteboardEdgeSvg
          items={state.items}
          edges={state.edges}
          selectedEdgeId={state.selectedEdgeId}
          connectingFromId={state.connectingFromId}
          connectingPointer={state.connectingPointer}
          onSelectEdge={(id) => dispatch({ type: 'SELECT_EDGE', id })}
        />

        {visibleItems.map((item) => (
          <WhiteboardCardNode
            key={item.id}
            item={item}
            note={item.kind === 'card' && item.ref_id ? noteById.get(item.ref_id) : undefined}
            extract={item.kind === 'extract' && item.ref_id ? extractById.get(item.ref_id) : undefined}
            topic={item.kind === 'topic' && item.ref_id ? topicById.get(item.ref_id) : undefined}
            subboardTitle={item.kind === 'subboard' && item.ref_id ? boardById.get(item.ref_id)?.title : undefined}
            heat={heatByItemId.get(item.id)}
            selected={selectedSet.has(item.id)}
            editing={state.editingItemId === item.id}
            connectMode={state.mode === 'connecting'}
            connectSource={state.connectingFromId === item.id}
            onPointerDownCard={handleCardPointerDown}
            onStartConnect={(e, src) => {
              e.stopPropagation();
              dispatch({ type: 'BEGIN_CONNECT', fromId: src.id, pointer: clientToWorld(e.clientX, e.clientY) });
            }}
            onCompleteConnect={(dst) => {
              if (!state.boardId || !state.connectingFromId || state.connectingFromId === dst.id) {
                dispatch({ type: 'CANCEL_CONNECT' });
                return;
              }
              const now = Date.now();
              dispatch({
                type: 'COMPLETE_CONNECT',
                toId: dst.id,
                edge: {
                  id: makeClientId('wbe'), board_id: state.boardId,
                  source_item_id: state.connectingFromId, target_item_id: dst.id,
                  source_anchor: 'auto', target_anchor: 'auto', label: '', color: 'default', style: 'solid',
                  created_at: now, updated_at: now,
                },
              });
            }}
            onEnterEdit={(id) => dispatch({ type: 'ENTER_EDIT', itemId: id })}
            onExitEdit={() => dispatch({ type: 'EXIT_EDIT' })}
            onPatchContent={(id, content) => dispatch({ type: 'PATCH_ITEM', id, patch: { content }, pushHistory: true })}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onSendToDaily={onSendToDaily}
            onOpenSubboard={onOpenSubboard}
            onRefreshSnapshot={onRefreshSnapshot}
          />
        ))}

        {marqueeRect && (
          <div
            className="wb-marquee"
            style={{ left: `${marqueeRect.x}px`, top: `${marqueeRect.y}px`, width: `${marqueeRect.width}px`, height: `${marqueeRect.height}px` }}
          />
        )}
      </div>
    </div>
  );
}
