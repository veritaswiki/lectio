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

  return (
    <svg className="wb-edges-svg" aria-hidden="true">
      <defs>
        <marker id="wb-arrow-default" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 1.2 L 8.5 5 L 0 8.8 z" className="wb-arrow-head" />
        </marker>
      </defs>
      {edges.map((edge) => {
        const src = byId.get(edge.source_item_id);
        const dst = byId.get(edge.target_item_id);
        if (!src || !dst) return null;
        const { start, end, startSide, endSide } = resolveEdgeAnchors(src, dst, edge);
        const { d, mid } = computeBezierEdgePath(start, end, startSide, endSide);
        const selected = selectedEdgeId === edge.id;
        return (
          <g
            key={edge.id}
            className={`wb-edge-group is-color-${edge.color}${selected ? ' is-selected' : ''}`}
            onPointerDown={(e) => { e.stopPropagation(); onSelectEdge(edge.id); }}
          >
            <path d={d} className="wb-edge-hit" />
            <path d={d} className={`wb-edge-path${edge.style === 'dashed' ? ' is-dashed' : ''}`} markerEnd="url(#wb-arrow-default)" />
            {edge.label && (
              <g transform={`translate(${mid.x.toFixed(1)}, ${mid.y.toFixed(1)})`}>
                <rect x={-(edge.label.length * 6 + 10)} y={-11} width={edge.label.length * 12 + 20} height={22} rx={6} className="wb-edge-label-bg" />
                <text textAnchor="middle" dominantBaseline="central" className="wb-edge-label-text">{edge.label}</text>
              </g>
            )}
          </g>
        );
      })}
      {draftPath && <path d={draftPath.d} className="wb-edge-path is-draft" markerEnd="url(#wb-arrow-default)" />}
    </svg>
  );
}
