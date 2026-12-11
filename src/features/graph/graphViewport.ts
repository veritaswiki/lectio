export const GRAPH_MIN_ZOOM = 0.35;
export const GRAPH_MAX_ZOOM = 2.6;
export const GRAPH_SNAP_EPSILON = 0.5;
export const GRAPH_ZOOM_EPSILON = 0.002;
export const GRAPH_SNAP_LERP = 0.24;
export const GRAPH_BOUNDARY_MARGIN_PX = 48;
export const GRAPH_ELASTIC_OVERSCROLL_PX = 96;

export interface GraphViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface GraphWorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface GraphPanLimits {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface OnDemandRafScheduler {
  schedule: () => void;
  cancel: () => void;
  flushNow: () => void;
  isPending: () => boolean;
  dispose: () => void;
}

export function nodeRadius(degree: number): number {
  const safeDegree = Number.isFinite(degree) && degree > 0 ? degree : 0;
  return Math.min(18, 7 + Math.sqrt(safeDegree + 1) * 2.4);
}

export function clampGraphZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(GRAPH_MAX_ZOOM, Math.max(GRAPH_MIN_ZOOM, zoom));
}

export function computeGraphWorldBounds(
  nodes: ReadonlyArray<{ x: number; y: number; degree?: number }>,
): GraphWorldBounds | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let found = false;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
    const r = nodeRadius(node.degree ?? 0);
    if (node.x - r < minX) minX = node.x - r;
    if (node.x + r > maxX) maxX = node.x + r;
    if (node.y - r < minY) minY = node.y - r;
    if (node.y + r > maxY) maxY = node.y + r;
    found = true;
  }

  return found ? { minX, maxX, minY, maxY } : null;
}

export function computeViewportPanLimits(
  bounds: GraphWorldBounds | null,
  size: { w: number; h: number },
  zoom: number,
  marginPx: number = GRAPH_BOUNDARY_MARGIN_PX,
): GraphPanLimits {
  if (bounds === null) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  const z = clampGraphZoom(zoom);
  const halfW = (Number.isFinite(size.w) && size.w > 0 ? size.w : 0) / 2;
  const halfH = (Number.isFinite(size.h) && size.h > 0 ? size.h : 0) / 2;
  const rawMargin = Number.isFinite(marginPx) && marginPx >= 0 ? marginPx : GRAPH_BOUNDARY_MARGIN_PX;
  const marginX = Math.min(rawMargin, halfW);
  const marginY = Math.min(rawMargin, halfH);

  let minX = marginX - halfW - bounds.maxX * z;
  let maxX = halfW - marginX - bounds.minX * z;
  if (minX > maxX) {
    minX = (minX + maxX) / 2;
    maxX = minX;
  }

  let minY = marginY - halfH - bounds.maxY * z;
  let maxY = halfH - marginY - bounds.minY * z;
  if (minY > maxY) {
    minY = (minY + maxY) / 2;
    maxY = minY;
  }

  return { minX, maxX, minY, maxY };
}

export function clampGraphViewport(
  viewport: GraphViewport,
  bounds: GraphWorldBounds | null,
  size: { w: number; h: number },
  overscrollPx: number = 0,
  marginPx: number = GRAPH_BOUNDARY_MARGIN_PX,
): GraphViewport {
  const zoom = clampGraphZoom(viewport.zoom);
  const limits = computeViewportPanLimits(bounds, size, zoom, marginPx);
  const pad = Number.isFinite(overscrollPx) && overscrollPx > 0 ? overscrollPx : 0;
  const vx = Number.isFinite(viewport.x) ? viewport.x : 0;
  const vy = Number.isFinite(viewport.y) ? viewport.y : 0;
  return {
    x: Math.min(limits.maxX + pad, Math.max(limits.minX - pad, vx)),
    y: Math.min(limits.maxY + pad, Math.max(limits.minY - pad, vy)),
    zoom,
  };
}

export function stepViewportSnap(
  current: GraphViewport,
  target: GraphViewport,
  alpha: number = GRAPH_SNAP_LERP,
): { next: GraphViewport; settled: boolean } {
  const a = Number.isFinite(alpha) ? Math.min(1, Math.max(0.01, alpha)) : GRAPH_SNAP_LERP;
  const nx = current.x + (target.x - current.x) * a;
  const ny = current.y + (target.y - current.y) * a;
  const nz = current.zoom + (target.zoom - current.zoom) * a;
  const settled =
    Math.abs(target.x - nx) <= GRAPH_SNAP_EPSILON &&
    Math.abs(target.y - ny) <= GRAPH_SNAP_EPSILON &&
    Math.abs(target.zoom - nz) <= GRAPH_ZOOM_EPSILON;
  return settled
    ? { next: { x: target.x, y: target.y, zoom: target.zoom }, settled: true }
    : { next: { x: nx, y: ny, zoom: nz }, settled: false };
}

export function zoomViewportAtPoint(
  viewport: GraphViewport,
  nextZoom: number,
  screenX: number,
  screenY: number,
  size: { w: number; h: number },
): GraphViewport {
  const z0 = clampGraphZoom(viewport.zoom);
  const z1 = clampGraphZoom(nextZoom);
  const halfW = (Number.isFinite(size.w) ? size.w : 0) / 2;
  const halfH = (Number.isFinite(size.h) ? size.h : 0) / 2;
  const sx = Number.isFinite(screenX) ? screenX : halfW;
  const sy = Number.isFinite(screenY) ? screenY : halfH;
  const vx = Number.isFinite(viewport.x) ? viewport.x : 0;
  const vy = Number.isFinite(viewport.y) ? viewport.y : 0;
  if (z1 === z0) return { x: vx, y: vy, zoom: z0 };
  const ratio = z1 / z0;
  const ox = sx - halfW;
  const oy = sy - halfH;
  return { x: ox - (ox - vx) * ratio, y: oy - (oy - vy) * ratio, zoom: z1 };
}

export function createOnDemandRafScheduler(
  draw: () => void,
  rafFn?: (cb: FrameRequestCallback) => number,
  cancelFn?: (id: number) => void,
): OnDemandRafScheduler {
  const raf =
    rafFn ??
    ((cb: FrameRequestCallback): number =>
      typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame(cb)
        : Number(globalThis.setTimeout(() => cb(Date.now()), 16)));
  const cancelRaf =
    cancelFn ??
    ((id: number): void => {
      if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(id);
      else globalThis.clearTimeout(id);
    });

  let frameId: number | null = null;
  let disposed = false;

  const cancel = (): void => {
    if (frameId === null) return;
    const id = frameId;
    frameId = null;
    cancelRaf(id);
  };

  const schedule = (): void => {
    if (disposed || frameId !== null) return;
    frameId = raf(() => {
      frameId = null;
      if (!disposed) draw();
    });
  };

  const flushNow = (): void => {
    if (disposed) return;
    cancel();
    draw();
  };

  const isPending = (): boolean => frameId !== null;
  const dispose = (): void => {
    disposed = true;
    cancel();
  };

  return { schedule, cancel, flushNow, isPending, dispose };
}

export function clampTopologyPan(
  pan: { x: number; y: number },
  zoom: number,
  graphW = 860,
  graphH = 520,
): { x: number; y: number } {
  const safeZoom = Number.isFinite(zoom) ? Math.max(1, zoom) : 1;
  const safeW = Number.isFinite(graphW) ? graphW : 860;
  const safeH = Number.isFinite(graphH) ? graphH : 520;
  const limitX = Math.max(120, safeW * 0.45 * safeZoom);
  const limitY = Math.max(100, safeH * 0.45 * safeZoom);
  const rawX = Number.isFinite(pan.x) ? pan.x : 0;
  const rawY = Number.isFinite(pan.y) ? pan.y : 0;
  return {
    x: Math.max(-limitX, Math.min(limitX, rawX)) || 0,
    y: Math.max(-limitY, Math.min(limitY, rawY)) || 0,
  };
}
