import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { KnowledgeGraphEdge } from '../../../shared/types.ts';
import { truncate } from '../../ui/Formatters.ts';
import {
  computeEdgeControlPoint,
  GRAPH_H,
  GRAPH_W,
  nodeTone,
  powerToUnit,
  type LayoutNode,
  type NodeTone,
} from './topologyLayout.ts';

export const CANVAS_TONE_COLORS: Record<NodeTone, string> = {
  jade: '#10b981',
  ochre: '#d97706',
  danger: '#e11d48',
  cobalt: '#6366f1',
};

export interface GraphDragState {
  active: boolean;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  moved: boolean;
}

export interface TopologyGraphSvgProps {
  svgRef: RefObject<SVGSVGElement | null>;
  dragRef: MutableRefObject<GraphDragState>;
  viewBox: string;
  pan: { x: number; y: number };
  setPan: Dispatch<SetStateAction<{ x: number; y: number }>>;
  filteredEdges: KnowledgeGraphEdge[];
  layout: Map<string, LayoutNode>;
  activeFocusId: string | null;
  hoveredId: string | null;
  setHoveredId: Dispatch<SetStateAction<string | null>>;
  selectedId: string | null;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  multiSelectedIds?: Set<string>;
  onNodeSelect?: (id: string, additive: boolean) => void;
  neighborhoodIds: Set<string>;
  searchHitIds: Set<string> | null;
  retention: number;
}

export function TopologyGraphSvg({
  svgRef,
  dragRef,
  viewBox,
  pan,
  setPan,
  filteredEdges,
  layout,
  activeFocusId,
  hoveredId,
  setHoveredId,
  selectedId,
  setSelectedId,
  multiSelectedIds,
  onNodeSelect,
  neighborhoodIds,
  searchHitIds,
  retention,
}: TopologyGraphSvgProps) {
  return (
    <svg
      ref={svgRef}
      className="rem-graph-svg"
      viewBox={viewBox}
      role="img"
      aria-label="知识图谱与记忆掌握度拓扑（支持拖拽平移与缩放）"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragRef.current = {
          active: true,
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
          moved: false,
        };
      }}
      onPointerMove={(e) => {
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.startX;
        const dy = e.clientY - dragRef.current.startY;
        if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
        const rect = svgRef.current?.getBoundingClientRect();
        const scale = GRAPH_W / (rect?.width || GRAPH_W);
        setPan({
          x: dragRef.current.origX + dx * scale,
          y: dragRef.current.origY + dy * scale,
        });
      }}
      onPointerUp={() => {
        dragRef.current.active = false;
      }}
      onPointerLeave={() => {
        dragRef.current.active = false;
        setHoveredId(null);
      }}
    >
      <ellipse cx={GRAPH_W / 2} cy={GRAPH_H / 2} rx={158} ry={96} className="rem-orbit-guide" />
      <ellipse cx={GRAPH_W / 2} cy={GRAPH_H / 2} rx={292} ry={172} className="rem-orbit-guide" />

      {filteredEdges.map((edge, idx) => {
        const src = layout.get(edge.source);
        const dst = layout.get(edge.target);
        if (!src || !dst) return null;
        const isLit =
          !activeFocusId || edge.source === activeFocusId || edge.target === activeFocusId;
        const edgeState = isLit ? ' is-lit' : hoveredId ? ' is-dim' : ' is-soft';
        const { ctrlX, ctrlY } = computeEdgeControlPoint(src, dst, edge.kind);
        return (
          <path
            key={`${edge.kind}-${edge.source}-${edge.target}-${idx}`}
            d={`M ${src.x},${src.y} Q ${ctrlX},${ctrlY} ${dst.x},${dst.y}`}
            className={`rem-edge is-${edge.kind}${edgeState}`}
          />
        );
      })}

      {Array.from(layout.values()).map(({ node, x, y, radius }) => {
        const tone = nodeTone(node, retention);
        const isSelected = selectedId === node.id;
        const isMultiSelected = Boolean(multiSelectedIds?.has(node.id));
        const isHovered = hoveredId === node.id;
        const isNeighbor = !activeFocusId || neighborhoodIds.has(node.id);
        const isSearchMatch = !searchHitIds || searchHitIds.has(node.id);
        const isHardDim = !isSearchMatch || (Boolean(hoveredId) && !isNeighbor && !isSelected);
        const isSoftDim = !isHardDim && !isNeighbor && !isSelected;
        const power = powerToUnit(node.memory_power) ?? node.avg_recall ?? 0;
        const ringR = radius + 4.5;
        const ringC = 2 * Math.PI * ringR;
        const dashLen = node.card_count > 0 ? Math.max(2, power * ringC) : 0;

        return (
          <g
            key={node.id}
            className={`rem-node tone-${tone}${isSelected ? ' is-selected' : ''}${isMultiSelected ? ' is-multi-selected' : ''}${isHovered ? ' is-hover' : ''}${isHardDim ? ' is-dim' : isSoftDim ? ' is-soft' : ''}`}
            transform={`translate(${x}, ${y})`}
            onMouseEnter={() => setHoveredId(node.id)}
            onClick={(e) => {
              if (dragRef.current.moved) return;
              const additive = e.shiftKey || e.metaKey || e.ctrlKey;
              if (onNodeSelect) onNodeSelect(node.id, additive);
              else setSelectedId(node.id);
            }}
          >
            {(isSelected || isHovered) && (
              <circle r={radius + 10} className="rem-node-halo" />
            )}
            <circle r={ringR} className="rem-node-ring-track" />
            {dashLen > 0 && (
              <circle
                r={ringR}
                className="rem-node-ring-fill"
                strokeDasharray={`${dashLen} ${ringC}`}
                transform="rotate(-90)"
              />
            )}
            {node.kind === 'folder' ? (
              <rect
                x={-radius * 0.78}
                y={-radius * 0.78}
                width={radius * 1.56}
                height={radius * 1.56}
                rx={4}
                className="rem-node-core"
              />
            ) : (
              <circle r={radius} className="rem-node-core" />
            )}
            {node.kind === 'note' && <circle r={3.2} className="rem-node-note-dot" />}
            {node.card_count > 0 && (
              <text y={3.4} textAnchor="middle" className="rem-node-count mono">
                {node.card_count}
              </text>
            )}
            <text y={radius + 17} textAnchor="middle" className="rem-node-label">
              {truncate(node.title, isSelected || isHovered ? 20 : 12)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface TopologyGraphCanvasProps {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  dragRef: MutableRefObject<GraphDragState>;
  pan: { x: number; y: number };
  setPan: Dispatch<SetStateAction<{ x: number; y: number }>>;
  hoveredId: string | null;
  setHoveredId: Dispatch<SetStateAction<string | null>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  onNodeSelect?: (id: string, additive: boolean) => void;
  hitTestCanvas: (clientX: number, clientY: number) => string | null;
}

export function TopologyGraphCanvas({
  canvasRef,
  dragRef,
  pan,
  setPan,
  hoveredId,
  setHoveredId,
  setSelectedId,
  onNodeSelect,
  hitTestCanvas,
}: TopologyGraphCanvasProps) {
  return (
    <canvas
      ref={canvasRef}
      className="rem-graph-canvas"
      aria-label="High-DPI Canvas 知识拓扑力导向图（支持拖拽平移与点击聚焦）"
      onPointerDown={(e) => {
        dragRef.current = {
          active: true,
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
          moved: false,
        };
        (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (dragRef.current.active) {
          const dx = e.clientX - dragRef.current.startX;
          const dy = e.clientY - dragRef.current.startY;
          if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
          setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
        } else {
          const hit = hitTestCanvas(e.clientX, e.clientY);
          if (hit !== hoveredId) setHoveredId(hit);
        }
      }}
      onPointerUp={(e) => {
        if (!dragRef.current.moved) {
          const hit = hitTestCanvas(e.clientX, e.clientY);
          if (hit) {
            const additive = e.shiftKey || e.metaKey || e.ctrlKey;
            if (onNodeSelect) onNodeSelect(hit, additive);
            else setSelectedId(hit);
          }
        }
        dragRef.current.active = false;
      }}
      onPointerLeave={() => {
        dragRef.current.active = false;
        setHoveredId(null);
      }}
    />
  );
}
