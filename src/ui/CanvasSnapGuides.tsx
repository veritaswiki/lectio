import { memo } from 'react';
import type { CanvasSnapGuide, CanvasViewport } from './canvasErgonomics.ts';

export interface CanvasSnapGuidesProps {
  guides: readonly CanvasSnapGuide[];
  viewport: CanvasViewport;
  width: number;
  height: number;
}

export const CanvasSnapGuides = memo(function CanvasSnapGuides({
  guides,
  viewport,
  width,
  height,
}: CanvasSnapGuidesProps) {
  if (guides.length === 0 || width <= 0 || height <= 0) return null;

  return (
    <svg
      className="wb-snap-guides"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
    >
      {guides.map((guide, idx) => {
        const cls = guide.kind === 'center' ? 'wb-snap-guide is-center' : 'wb-snap-guide is-edge';
        if (guide.axis === 'x') {
          const sx = guide.position * viewport.zoom + viewport.x;
          const sy1 = guide.start * viewport.zoom + viewport.y;
          const sy2 = guide.end * viewport.zoom + viewport.y;
          return <line key={`x-${idx}`} className={cls} x1={sx} y1={sy1} x2={sx} y2={sy2} />;
        }
        const sy = guide.position * viewport.zoom + viewport.y;
        const sx1 = guide.start * viewport.zoom + viewport.x;
        const sx2 = guide.end * viewport.zoom + viewport.x;
        return <line key={`y-${idx}`} className={cls} x1={sx1} y1={sy} x2={sx2} y2={sy} />;
      })}
    </svg>
  );
});
