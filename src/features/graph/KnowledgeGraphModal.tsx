import { dismissAllToasts } from '../../ui/Toast.tsx';
import { Minus, Plus, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import {
  type PointerEvent,
  type WheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildKnowledgeGraph,
  type KnowledgeGraphNode,
  type KnowledgeGraphNodeKind,
} from '../../../shared/knowledgeGraph.ts';
import type {
  AtomicNote,
  Card,
  Topic,
  WhiteboardItem,
  WhiteboardSummary,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import {
  drawKnowledgeGraphCanvas,
  hitTestGraphNode,
  readGraphThemePalette,
  type GraphPalette,
  type GraphViewport,
} from './graphCanvasRenderer.ts';
import {
  GRAPH_ELASTIC_OVERSCROLL_PX,
  clampGraphViewport,
  clampGraphZoom,
  computeGraphWorldBounds,
  createOnDemandRafScheduler,
  stepViewportSnap,
  zoomViewportAtPoint,
  type GraphWorldBounds,
  type OnDemandRafScheduler,
} from './graphViewport.ts';

export interface KnowledgeGraphModalProps {
  open: boolean;
  onClose: () => void;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenWhiteboard: (boardId: string) => void;
  toast: ToastFn;
}

const KIND_FILTERS: ReadonlyArray<{ id: KnowledgeGraphNodeKind | 'all'; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'topic', label: '文档' },
  { id: 'note', label: '笔记' },
  { id: 'tag', label: '标签' },
  { id: 'whiteboard', label: '白板' },
];

export function KnowledgeGraphModal({
  open,
  onClose,
  topics,
  notes,
  cards,
  onOpenTopic,
  onOpenNote,
  onOpenWhiteboard,
  toast,
}: KnowledgeGraphModalProps) {
  const pinboard = usePinboard();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KnowledgeGraphNodeKind | 'all'>('all');
  const [whiteboards, setWhiteboards] = useState<WhiteboardSummary[]>([]);
  const [wbItems, setWbItems] = useState<WhiteboardItem[]>([]);
  const [viewport, setViewport] = useState<GraphViewport>({ x: 0, y: 0, zoom: 1 });
  const [hovered, setHovered] = useState<KnowledgeGraphNode | null>(null);
  const [size, setSize] = useState({ w: 860, h: 520 });
  const dragRef = useRef({ active: false, moved: false, sx: 0, sy: 0, vx: 0, vy: 0 });
  const viewportRef = useRef<GraphViewport>(viewport);
  const sizeRef = useRef(size);
  const hoveredRef = useRef<KnowledgeGraphNode | null>(hovered);
  const paletteRef = useRef<GraphPalette | null>(null);
  const snapTargetRef = useRef<GraphViewport | null>(null);
  const schedulerRef = useRef<OnDemandRafScheduler | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void api
      .listWhiteboards()
      .then(async ({ boards }) => {
        if (!active) return;
        setWhiteboards(boards);
        const details = await Promise.all(
          boards.slice(0, 12).map((b) => api.getWhiteboard(b.id).catch(() => null)),
        );
        if (!active) return;
        const collected: WhiteboardItem[] = [];
        for (const d of details) {
          if (d) collected.push(...d.items);
        }
        setWbItems(collected);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  useEffect(() => {
    if (!open) return;
    const el = wrapRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(300, Math.round(r.width)), h: Math.max(280, Math.round(r.height)) });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const graph = useMemo(
    () =>
      buildKnowledgeGraph({
        topics,
        notes,
        cards,
        whiteboards,
        whiteboardItems: wbItems,
        filterQuery: query,
        kindFilter,
      }),
    [cards, kindFilter, notes, query, topics, wbItems, whiteboards],
  );

  const worldBounds = useMemo(() => computeGraphWorldBounds(graph.nodes), [graph.nodes]);
  const graphRef = useRef(graph);
  const boundsRef = useRef<GraphWorldBounds | null>(worldBounds);

  viewportRef.current = viewport;
  sizeRef.current = size;
  hoveredRef.current = hovered;
  graphRef.current = graph;
  boundsRef.current = worldBounds;

  const requestDraw = useCallback(() => {
    schedulerRef.current?.schedule();
  }, []);

  const triggerSnapToBounds = useCallback((sourceViewport?: GraphViewport) => {
    const current = sourceViewport ?? viewportRef.current;
    const target = clampGraphViewport(current, boundsRef.current, sizeRef.current, 0);
    const { settled } = stepViewportSnap(current, target);
    if (settled) {
      snapTargetRef.current = null;
      if (current.x !== target.x || current.y !== target.y || current.zoom !== target.zoom) {
        viewportRef.current = target;
        setViewport(target);
      }
      schedulerRef.current?.schedule();
      return;
    }
    snapTargetRef.current = target;
    schedulerRef.current?.schedule();
  }, []);

  useEffect(() => {
    if (!open) return;
    paletteRef.current = readGraphThemePalette();
    const scheduler = createOnDemandRafScheduler(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (paletteRef.current === null) {
        paletteRef.current = readGraphThemePalette();
      }
      const snapTarget = snapTargetRef.current;
      if (snapTarget !== null) {
        const { next, settled } = stepViewportSnap(viewportRef.current, snapTarget);
        viewportRef.current = next;
        if (settled) {
          snapTargetRef.current = null;
          setViewport(next);
        } else {
          scheduler.schedule();
        }
      }
      drawKnowledgeGraphCanvas(
        canvas,
        graphRef.current.nodes,
        graphRef.current.edges,
        hoveredRef.current,
        sizeRef.current,
        viewportRef.current,
        paletteRef.current,
      );
    });
    schedulerRef.current = scheduler;
    scheduler.schedule();

    const observer = new MutationObserver(() => {
      paletteRef.current = readGraphThemePalette();
      scheduler.schedule();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    return () => {
      observer.disconnect();
      snapTargetRef.current = null;
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    requestDraw();
  }, [graph.edges, graph.nodes, hovered, open, requestDraw, size, viewport]);

  useEffect(() => {
    if (!open || size.w <= 0 || size.h <= 0) return;
    triggerSnapToBounds(viewportRef.current);
  }, [open, size.h, size.w, triggerSnapToBounds, worldBounds]);

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    snapTargetRef.current = null;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      sx: e.clientX,
      sy: e.clientY,
      vx: viewportRef.current.x,
      vy: viewportRef.current.y,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.sx;
      const dy = e.clientY - dragRef.current.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) dragRef.current.moved = true;
      const clamped = clampGraphViewport(
        { x: dragRef.current.vx + dx, y: dragRef.current.vy + dy, zoom: viewportRef.current.zoom },
        boundsRef.current,
        sizeRef.current,
        GRAPH_ELASTIC_OVERSCROLL_PX,
      );
      viewportRef.current = clamped;
      requestDraw();
      return;
    }
    const nextHover = hitTestGraphNode(graphRef.current.nodes, sx, sy, sizeRef.current, viewportRef.current);
    if (nextHover?.id !== hoveredRef.current?.id) {
      hoveredRef.current = nextHover;
      setHovered(nextHover);
      requestDraw();
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setViewport(viewportRef.current);
    triggerSnapToBounds(viewportRef.current);
    if (wasMoved) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = hitTestGraphNode(
      graphRef.current.nodes,
      e.clientX - rect.left,
      e.clientY - rect.top,
      sizeRef.current,
      viewportRef.current,
    );
    if (!hit) return;

    if (e.shiftKey && pinboard?.enabled && (hit.kind === 'topic' || hit.kind === 'note')) {
      pinboard.pinItem({ kind: hit.kind, id: hit.entityId }, hit.label);
      return;
    }
    if (hit.kind === 'topic') {
      onOpenTopic(hit.entityId);
      onClose();
    } else if (hit.kind === 'note') {
      onOpenNote(hit.entityId);
      onClose();
    } else if (hit.kind === 'whiteboard') {
      onOpenWhiteboard(hit.entityId);
      onClose();
    } else if (hit.kind === 'tag') {
      setQuery(hit.entityId);
      toast(`已按标签 ${hit.label} 聚焦星图`);
    }
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    snapTargetRef.current = null;
    const rect = e.currentTarget.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const anchored = zoomViewportAtPoint(
      viewportRef.current,
      clampGraphZoom(viewportRef.current.zoom * factor),
      e.clientX - rect.left,
      e.clientY - rect.top,
      sizeRef.current,
    );
    const clamped = clampGraphViewport(
      anchored,
      boundsRef.current,
      sizeRef.current,
      GRAPH_ELASTIC_OVERSCROLL_PX,
    );
    viewportRef.current = clamped;
    setViewport(clamped);
    triggerSnapToBounds(clamped);
  };

  const handleStepZoom = (delta: number) => {
    snapTargetRef.current = null;
    const anchored = zoomViewportAtPoint(
      viewportRef.current,
      clampGraphZoom(viewportRef.current.zoom + delta),
      sizeRef.current.w / 2,
      sizeRef.current.h / 2,
      sizeRef.current,
    );
    const target = clampGraphViewport(anchored, boundsRef.current, sizeRef.current, 0);
    viewportRef.current = target;
    setViewport(target);
    requestDraw();
  };

  const handleResetView = () => {
    snapTargetRef.current = null;
    const target = clampGraphViewport({ x: 0, y: 0, zoom: 1 }, boundsRef.current, sizeRef.current, 0);
    viewportRef.current = target;
    setViewport(target);
    requestDraw();
  };

  useEffect(() => {
    if (open) dismissAllToasts();
  }, [open]);

  if (!open) return null;

  return (
    <div className="kg-backdrop" role="dialog" aria-modal="true" aria-label="知识星图总览" onClick={onClose}>
      <div
        className="kg-modal"
        data-tag-labels={graph.nodes.filter((nd) => nd.kind === 'tag').map((nd) => nd.label).join('|')}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="kg-head">
          <div className="kg-title-group">
            <Sparkles size={15} strokeWidth={1.8} />
            <h2>知识星图 · Graph Overview</h2>
            <span className="kg-stat-pill mono tabular-nums">
              {graph.nodes.length} 节点 · {graph.edges.length} 关联
            </span>
          </div>
          <button type="button" className="kg-close-btn" aria-label="关闭知识星图" onClick={onClose}>
            <X size={16} strokeWidth={1.8} />
          </button>
        </header>

        <div className="kg-toolbar">
          <div className="kg-search-box">
            <Search size={13} strokeWidth={1.75} aria-hidden="true" />
            <input
              type="search"
              className="kg-search-in"
              value={query}
              placeholder="搜索文档、笔记、#标签或白板…"
              aria-label="筛选知识星图节点"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="kg-pills" role="group" aria-label="节点类型筛选">
            {KIND_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`kg-pill${kindFilter === f.id ? ' is-active' : ''}`}
                onClick={() => setKindFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div ref={wrapRef} className="kg-canvas-wrap">
          <canvas
            ref={canvasRef}
            className="kg-canvas"
            style={{ width: `${size.w}px`, height: `${size.h}px` }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onWheel={handleWheel}
          />
          {hovered !== null && (
            <div className="kg-tooltip" role="status">
              <strong>{hovered.label}</strong>
              <span className="mono tabular-nums">
                {hovered.mastery !== null
                  ? `FSRS ${Math.round(hovered.mastery * 100)}% (${hovered.cardCount}卡)`
                  : hovered.kind}
                {` · ${hovered.degree} 连线`}
              </span>
            </div>
          )}
          <div className="kg-zoom-controls">
            <button
              type="button"
              className="kg-zoom-btn"
              aria-label="放大星图"
              onClick={() => handleStepZoom(0.2)}
            >
              <Plus size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="kg-zoom-btn"
              aria-label="缩小星图"
              onClick={() => handleStepZoom(-0.2)}
            >
              <Minus size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="kg-zoom-btn"
              aria-label="重置视图"
              onClick={handleResetView}
            >
              <RotateCcw size={13} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <footer className="kg-legend mono">
          <span className="kg-leg-item"><i className="kg-dot is-high" />FSRS 高掌握</span>
          <span className="kg-leg-item"><i className="kg-dot is-mid" />稳固中</span>
          <span className="kg-leg-item"><i className="kg-dot is-low" />待复习</span>
          <span className="kg-leg-item"><i className="kg-dot is-board" />白板</span>
          <span className="kg-leg-hint">点击跳转 · Shift+Click 右侧分屏对照</span>
        </footer>
      </div>
    </div>
  );
}
