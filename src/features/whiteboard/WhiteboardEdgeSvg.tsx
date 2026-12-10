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

function estimateLabelPillWidth(label: string): number {
  let units = 0;
  for (const ch of label) {
    units += ch.charCodeAt(0) > 255 ? 11.5 : 6.6;
  }
  return Math.max(46, Math.ceil(units + 22));
}

export function WhiteboardEdgeSvg({
  items, edges, selectedEdgeId, connectingFromId, connectingPointer, onSelectEdge,
}: WhiteboardEdgeSvgProps) {
  const byId = new Map(items.map((it) => [it.id, it]));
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

  const computedEdges = edges
    .map((edge) => {
      const src = byId.get(edge.source_item_id);
      const dst = byId.get(edge.target_item_id);
      if (!src || !dst) return null;
      const { start, end, startSide, endSide } = resolveEdgeAnchors(src, dst, edge);
      const { d, mid } = computeBezierEdgePath(start, end, startSide, endSide);
      const span = Math.hypot(end.x - start.x, end.y - start.y);
      const pillW = edge.label ? estimateLabelPillWidth(edge.label) : 0;
      const labelYOffset = edge.label && span < pillW + 20 ? -20 : 0;
      return {
        edge,
        d,
        midX: mid.x,
        midY: mid.y + labelYOffset,
        pillW,
        selected: selectedEdgeId === edge.id,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  return (
    <>
      <svg className="wb-edges-svg" aria-hidden="true">
        <defs>
          <marker id="wb-arrow-default" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1.2 L 8.5 5 L 0 8.8 z" className="wb-arrow-head" />
          </marker>
        </defs>
        {computedEdges.map(({ edge, d, selected }) => (
          <g
            key={edge.id}
            className={`wb-edge-group is-color-${edge.color}${selected ? ' is-selected' : ''}`}
            onPointerDown={(e) => { e.stopPropagation(); onSelectEdge(edge.id); }}
          >
            <path d={d} className="wb-edge-hit" />
            <path d={d} className={`wb-edge-path${edge.style === 'dashed' ? ' is-dashed' : ''}`} markerEnd="url(#wb-arrow-default)" />
          </g>
        ))}
        {draftPath && <path d={draftPath.d} className="wb-edge-path is-draft" markerEnd="url(#wb-arrow-default)" />}
      </svg>

      <svg className="wb-edge-labels-svg" aria-hidden="true">
        {computedEdges.map(({ edge, midX, midY, pillW, selected }) =>
          edge.label ? (
            <g
              key={`lbl-${edge.id}`}
              className={`wb-edge-group is-color-${edge.color}${selected ? ' is-selected' : ''}`}
              transform={`translate(${midX.toFixed(1)}, ${midY.toFixed(1)})`}
              onPointerDown={(e) => { e.stopPropagation(); onSelectEdge(edge.id); }}
            >
              <rect x={-pillW / 2} y={-11} width={pillW} height={22} rx={11} className="wb-edge-label-bg" />
              <text textAnchor="middle" dominantBaseline="central" className="wb-edge-label-text">{edge.label}</text>
            </g>
          ) : null,
        )}
      </svg>
    </>
  );
}
