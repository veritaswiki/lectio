import { dismissAllToasts } from '../../ui/Toast.tsx';
import { Minus, Plus, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import {
  type PointerEvent,
  type WheelEvent,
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
  type GraphViewport,
} from './graphCanvasRenderer.ts';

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

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    drawKnowledgeGraphCanvas(canvasRef.current, graph.nodes, graph.edges, hovered, size, viewport);
  }, [graph.edges, graph.nodes, hovered, open, size, viewport]);

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, moved: false, sx: e.clientX, sy: e.clientY, vx: viewport.x, vy: viewport.y };
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.sx;
      const dy = e.clientY - dragRef.current.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) dragRef.current.moved = true;
      setViewport((vp) => ({ ...vp, x: dragRef.current.vx + dx, y: dragRef.current.vy + dy }));
      return;
    }
    setHovered(hitTestGraphNode(graph.nodes, sx, sy, size, viewport));
  };

  const handlePointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (wasMoved) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = hitTestGraphNode(graph.nodes, e.clientX - rect.left, e.clientY - rect.top, size, viewport);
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
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setViewport((vp) => ({ ...vp, zoom: Math.max(0.35, Math.min(2.6, vp.zoom * factor)) }));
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
              onClick={() => setViewport((vp) => ({ ...vp, zoom: Math.min(2.6, vp.zoom + 0.2) }))}
            >
              <Plus size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="kg-zoom-btn"
              aria-label="缩小星图"
              onClick={() => setViewport((vp) => ({ ...vp, zoom: Math.max(0.35, vp.zoom - 0.2) }))}
            >
              <Minus size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="kg-zoom-btn"
              aria-label="重置视图"
              onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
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
