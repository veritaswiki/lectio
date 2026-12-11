import { useMemo } from 'react';
import type { WhiteboardEdge, WhiteboardItem } from '../../../shared/types.ts';
import { computeBezierEdgePath, resolveEdgeAnchors, type WorldPoint } from './whiteboardTypes.ts';

export interface WhiteboardEdgeSvgProps {
  items: readonly WhiteboardItem[];
  edges: readonly WhiteboardEdge[];
  selectedEdgeId: string | null;
  connectingFromId: string | null;
  connectingPointer: WorldPoint | null;
  onSelectEdge: (id: string) => void;
}

export function estimateEdgeLabelWidth(label: string): number {
  let units = 0;
  for (const ch of label) {
    units += ch.charCodeAt(0) > 255 ? 10.5 : 6.2;
  }
  return Math.max(32, Math.ceil(units + 12));
}

export function WhiteboardEdgeSvg({
  items, edges, selectedEdgeId, connectingFromId, connectingPointer, onSelectEdge,
}: WhiteboardEdgeSvgProps) {
  const byId = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const srcDraft = connectingFromId ? byId.get(connectingFromId) : undefined;
  const draftPath =
    srcDraft && connectingPointer
      ? computeBezierEdgePath(
          { x: srcDraft.x + srcDraft.width, y: srcDraft.y + srcDraft.height / 2 },
          connectingPointer,
          'right',
          'left',
        )
      : null;

  const computedEdges = useMemo(() => {
    const placedLabels: Array<{ x: number; y: number }> = [];
    const list: Array<{
      edge: WhiteboardEdge;
      d: string;
      midX: number;
      midY: number;
      labelW: number;
      trimmedLabel: string;
    }> = [];
    for (const edge of edges) {
      const src = byId.get(edge.source_item_id);
      const dst = byId.get(edge.target_item_id);
      if (!src || !dst) continue;
      const { start, end, startSide, endSide } = resolveEdgeAnchors(src, dst, edge);
      const { d, mid } = computeBezierEdgePath(start, end, startSide, endSide);
      const trimmedLabel = edge.label.trim();
      const span = Math.hypot(end.x - start.x, end.y - start.y);
      const labelW = trimmedLabel ? estimateEdgeLabelWidth(trimmedLabel) : 0;
      let midY = mid.y + (trimmedLabel && span < labelW + 16 ? -16 : 0);
      if (trimmedLabel) {
        let step = 0;
        while (
          step < 6 &&
          placedLabels.some((p) => Math.abs(p.x - mid.x) < 48 && Math.abs(p.y - midY) < 18)
        ) {
          step += 1;
          const dir = step % 2 === 1 ? -1 : 1;
          midY = mid.y + dir * Math.ceil(step / 2) * 18;
        }
        placedLabels.push({ x: mid.x, y: midY });
      }
      list.push({ edge, d, midX: mid.x, midY, labelW, trimmedLabel });
    }
    return list;
  }, [byId, edges]);

  return (
    <>
      <svg className="wb-edges-svg" aria-hidden="true">
        <defs>
          <marker id="wb-arrow-default" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1.2 L 8.5 5 L 0 8.8 z" className="wb-arrow-head" />
          </marker>
        </defs>
        {computedEdges.map(({ edge, d }) => {
          const selected = selectedEdgeId === edge.id;
          return (
            <g
              key={edge.id}
              className={`wb-edge-group is-color-${edge.color}${selected ? ' is-selected' : ''}`}
              onPointerDown={(e) => { e.stopPropagation(); onSelectEdge(edge.id); }}
            >
              <path d={d} className="wb-edge-hit" />
              <path d={d} className={`wb-edge-path${edge.style === 'dashed' ? ' is-dashed' : ''}`} markerEnd="url(#wb-arrow-default)" />
            </g>
          );
        })}
        {draftPath && <path d={draftPath.d} className="wb-edge-path is-draft" markerEnd="url(#wb-arrow-default)" />}
      </svg>

      <svg className="wb-edge-labels-svg" aria-hidden="true">
        {computedEdges.map(({ edge, midX, midY, labelW, trimmedLabel }) => {
          if (!trimmedLabel) return null;
          const selected = selectedEdgeId === edge.id;
          return (
            <g
              key={`lbl-${edge.id}`}
              className={`wb-edge-group is-color-${edge.color}${selected ? ' is-selected' : ''}`}
              transform={`translate(${midX.toFixed(1)}, ${midY.toFixed(1)})`}
              onPointerDown={(e) => { e.stopPropagation(); onSelectEdge(edge.id); }}
            >
              <rect x={-labelW / 2} y={-9} width={labelW} height={18} rx={4} className="wb-edge-label-bg" />
              <text textAnchor="middle" dominantBaseline="central" className="wb-edge-label-text">{trimmedLabel}</text>
            </g>
          );
        })}
      </svg>
    </>
  );
}
