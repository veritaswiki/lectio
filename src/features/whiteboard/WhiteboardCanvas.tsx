import {
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type PointerEvent,
  useCallback,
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
  clampCardSize,
  computeCursorZoomViewport,
  getVisibleWorldRect,
  normalizeMarquee,
  rectsIntersect,
  screenToWorld,
  snapCardDragPosition,
  snapToGrid,
  type MemoryHeatSummary,
  type SnapGuide,
  type WorldPoint,
} from './whiteboardTypes.ts';
import { WhiteboardCardNode } from './WhiteboardCardNode.tsx';
import { WhiteboardEdgeSvg } from './WhiteboardEdgeSvg.tsx';
import { WhiteboardSectionLayer } from './WhiteboardSectionLayer.tsx';
import { gpuTranslate3d } from '../../ui/frameScheduler.ts';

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
  const [isPanning, setIsPanning] = useState(false);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const dragRef = useRef<{
    kind: 'pan' | 'items' | 'section' | 'resize' | null;
    startClientX: number;
    startClientY: number;
    origVpX: number;
    origVpY: number;
    origItems: Record<string, WorldPoint>;
    primaryItemId: string | null;
    primarySize: { width: number; height: number };
    secId: string | null;
    secOrig: WorldPoint;
    resizeItemId: string | null;
    origW: number;
    origH: number;
  }>({
    kind: null, startClientX: 0, startClientY: 0, origVpX: 0, origVpY: 0, origItems: {},
    primaryItemId: null, primarySize: { width: 280, height: 184 },
    secId: null, secOrig: { x: 0, y: 0 }, resizeItemId: null, origW: 280, origH: 184,
  });

  const rafIdRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<{ clientX: number; clientY: number; altKey: boolean } | null>(null);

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

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const vp = stateRef.current.viewport;
      if (e.ctrlKey || e.metaKey) {
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0022);
        const nextVp = computeCursorZoomViewport(vp, sx, sy, vp.zoom * factor);
        dispatch({ type: 'SET_VIEWPORT', viewport: nextVp, markDirty: true });
      } else {
        dispatch({
          type: 'SET_VIEWPORT',
          viewport: { x: vp.x - e.deltaX, y: vp.y - e.deltaY, zoom: vp.zoom },
          markDirty: true,
        });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [dispatch]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const noteById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const extractById = useMemo(() => new Map(extracts.map((e) => [e.id, e])), [extracts]);
  const boardById = useMemo(() => new Map(boards.map((b) => [b.id, b])), [boards]);
  const selectedSet = useMemo(() => new Set(state.selectedItemIds), [state.selectedItemIds]);

  const visibleWorld = useMemo(
    () => getVisibleWorldRect(state.viewport, stageSize.w, stageSize.h, 360),
    [stageSize.h, stageSize.w, state.viewport],
  );

  const visibleItems = useMemo(
    () => state.items.filter((it) => selectedSet.has(it.id) || state.editingItemId === it.id || rectsIntersect(visibleWorld, it)),
    [selectedSet, state.editingItemId, state.items, visibleWorld],
  );
  const visibleSections = useMemo(
    () => state.sections.filter((s) => state.selectedSectionId === s.id || rectsIntersect(visibleWorld, s)),
    [state.sections, state.selectedSectionId, visibleWorld],
  );

  const clientToWorld = useCallback((clientX: number, clientY: number): WorldPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    return screenToWorld(clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0), stateRef.current.viewport);
  }, []);

  const flushPendingMove = useCallback(() => {
    rafIdRef.current = null;
    const evt = pendingMoveRef.current;
    if (!evt) return;
    pendingMoveRef.current = null;

    const cur = stateRef.current;
    if (cur.mode === 'selecting_marquee') {
      dispatch({ type: 'UPDATE_MARQUEE', current: clientToWorld(evt.clientX, evt.clientY) });
      return;
    }
    if (cur.mode === 'connecting' && cur.connectingFromId) {
      dispatch({ type: 'UPDATE_CONNECT', pointer: clientToWorld(evt.clientX, evt.clientY) });
      return;
    }
    const d = dragRef.current;
    if (!d.kind) return;
    const dx = evt.clientX - d.startClientX;
    const dy = evt.clientY - d.startClientY;
    if (d.kind === 'pan') {
      dispatch({ type: 'SET_VIEWPORT', viewport: { x: d.origVpX + dx, y: d.origVpY + dy, zoom: cur.viewport.zoom } });
    } else if (d.kind === 'items') {
      const z = cur.viewport.zoom;
      const worldDx = dx / z;
      const worldDy = dy / z;
      const primaryOrig = d.primaryItemId ? d.origItems[d.primaryItemId] : undefined;
      let snapDx = worldDx;
      let snapDy = worldDy;
      if (primaryOrig) {
        const draggedSet = new Set(Object.keys(d.origItems));
        const siblings = cur.items.filter((it) => !draggedSet.has(it.id));
        const snapped = snapCardDragPosition(
          {
            x: primaryOrig.x + worldDx,
            y: primaryOrig.y + worldDy,
            width: d.primarySize.width,
            height: d.primarySize.height,
          },
          siblings,
          { disableSnap: evt.altKey },
        );
        snapDx = snapped.x - primaryOrig.x;
        snapDy = snapped.y - primaryOrig.y;
        setSnapGuides(snapped.guides);
      }
      const next: Record<string, WorldPoint> = {};
      for (const [id, orig] of Object.entries(d.origItems)) {
        next[id] = { x: orig.x + snapDx, y: orig.y + snapDy };
      }
      dispatch({ type: 'MOVE_ITEMS', deltas: next });
    } else if (d.kind === 'section' && d.secId) {
      const z = cur.viewport.zoom;
      const rawX = d.secOrig.x + dx / z;
      const rawY = d.secOrig.y + dy / z;
      dispatch({
        type: 'PATCH_SECTION',
        id: d.secId,
        patch: {
          x: evt.altKey ? Math.round(rawX) : snapToGrid(rawX),
          y: evt.altKey ? Math.round(rawY) : snapToGrid(rawY),
        },
      });
    } else if (d.kind === 'resize' && d.resizeItemId) {
      const z = cur.viewport.zoom;
      const rawW = d.origW + dx / z;
      const rawH = d.origH + dy / z;
      const clamped = clampCardSize(
        evt.altKey ? rawW : snapToGrid(rawW),
        evt.altKey ? rawH : snapToGrid(rawH),
      );
      dispatch({ type: 'RESIZE_ITEM', id: d.resizeItemId, width: clamped.width, height: clamped.height });
    }
  }, [clientToWorld, dispatch]);

  const handleStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || e.altKey || state.mode === 'panning') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsPanning(true);
      dragRef.current = {
        kind: 'pan', startClientX: e.clientX, startClientY: e.clientY,
        origVpX: state.viewport.x, origVpY: state.viewport.y,
        origItems: {}, primaryItemId: null, primarySize: { width: 280, height: 184 },
        secId: null, secOrig: { x: 0, y: 0 }, resizeItemId: null, origW: 280, origH: 184,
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
    setIsPanning(true);
    dragRef.current = {
      kind: 'pan', startClientX: e.clientX, startClientY: e.clientY,
      origVpX: state.viewport.x, origVpY: state.viewport.y,
      origItems: {}, primaryItemId: null, primarySize: { width: 280, height: 184 },
      secId: null, secOrig: { x: 0, y: 0 }, resizeItemId: null, origW: 280, origH: 184,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.kind && state.mode !== 'selecting_marquee' && !(state.mode === 'connecting' && state.connectingFromId)) {
      return;
    }
    pendingMoveRef.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(flushPendingMove);
    }
  };

  const handlePointerUp = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (pendingMoveRef.current) {
      flushPendingMove();
    }
    setIsPanning(false);
    setSnapGuides([]);
    if (stateRef.current.mode === 'selecting_marquee') { dispatch({ type: 'END_MARQUEE' }); return; }
    const d = dragRef.current;
    if (d.kind === 'items') dispatch({ type: 'END_DRAG' });
    else if (d.kind === 'resize') dispatch({ type: 'END_RESIZE' });
    else if (d.kind === 'pan') dispatch({ type: 'SET_VIEWPORT', viewport: stateRef.current.viewport, markDirty: true });
    dragRef.current.kind = null;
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
    dragRef.current = {
      kind: 'items', startClientX: e.clientX, startClientY: e.clientY, origVpX: 0, origVpY: 0,
      origItems, primaryItemId: item.id, primarySize: { width: item.width, height: item.height },
      secId: null, secOrig: { x: 0, y: 0 }, resizeItemId: null, origW: item.width, origH: item.height,
    };
    stageRef.current?.setPointerCapture(e.pointerId);
    dispatch({ type: 'BEGIN_DRAG', itemIds: ids });
  };

  const handleCardResizeStart = (e: PointerEvent<HTMLButtonElement>, item: WhiteboardItem) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragRef.current = {
      kind: 'resize', startClientX: e.clientX, startClientY: e.clientY, origVpX: 0, origVpY: 0,
      origItems: {}, primaryItemId: null, primarySize: { width: item.width, height: item.height },
      secId: null, secOrig: { x: 0, y: 0 }, resizeItemId: item.id, origW: item.width, origH: item.height,
    };
    stageRef.current?.setPointerCapture(e.pointerId);
    dispatch({ type: 'BEGIN_RESIZE', itemId: item.id });
  };

  const handleCardResetSize = (item: WhiteboardItem) => {
    const defaultW = item.kind === 'subboard' ? 260 : 280;
    const defaultH = item.kind === 'text' ? 140 : item.kind === 'subboard' ? 136 : 184;
    dispatch({ type: 'PATCH_ITEM', id: item.id, patch: { width: defaultW, height: defaultH }, pushHistory: true });
  };

  const handleSectionDragStart = (e: PointerEvent<HTMLDivElement>, section: WhiteboardSection) => {
    e.stopPropagation();
    dragRef.current = {
      kind: 'section', startClientX: e.clientX, startClientY: e.clientY, origVpX: 0, origVpY: 0,
      origItems: {}, primaryItemId: null, primarySize: { width: 280, height: 184 },
      secId: section.id, secOrig: { x: section.x, y: section.y }, resizeItemId: null, origW: 280, origH: 184,
    };
    stageRef.current?.setPointerCapture(e.pointerId);
    dispatch({ type: 'SELECT_SECTION', id: section.id });
  };

  const marqueeRect = state.marqueeStart && state.marqueeCurrent ? normalizeMarquee(state.marqueeStart, state.marqueeCurrent) : null;
  const isInteracting = isPanning || state.mode === 'dragging_items' || state.mode === 'resizing_item';

  return (
    <div
      ref={stageRef}
      className={`wb-stage is-mode-${state.mode}${isPanning ? ' is-panning' : ''}${isInteracting ? ' is-interacting' : ''}`}
      data-wb-visible-count={visibleItems.length}
      data-wb-total-count={state.items.length}
      style={{ '--board-zoom': String(state.viewport.zoom) } as CSSProperties}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={(e) => {
        if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('wb-world')) return;
        onAddNewCardAt(clientToWorld(e.clientX, e.clientY));
      }}
    >
      <div
        className="wb-world"
        style={{ transform: gpuTranslate3d(state.viewport.x, state.viewport.y, state.viewport.zoom) }}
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
            resizing={state.mode === 'resizing_item' && selectedSet.has(item.id)}
            connectMode={state.mode === 'connecting'}
            connectSource={state.connectingFromId === item.id}
            onPointerDownCard={handleCardPointerDown}
            onResizeStart={handleCardResizeStart}
            onResetSize={handleCardResetSize}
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

        {snapGuides.map((g, idx) => (
          <div
            key={`${g.axis}-${g.pos}-${idx}`}
            className="wb-snap-guide"
            aria-hidden="true"
            style={
              g.axis === 'x'
                ? { left: `${g.pos}px`, top: `${g.start}px`, width: '1px', height: `${Math.max(1, g.end - g.start)}px` }
                : { left: `${g.start}px`, top: `${g.pos}px`, width: `${Math.max(1, g.end - g.start)}px`, height: '1px' }
            }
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
