export const CANVAS_COORD_MIN = -50000;
export const CANVAS_COORD_MAX = 50000;
export const CANVAS_ZOOM_MIN = 0.2;
export const CANVAS_ZOOM_MAX = 2.5;
export const CANVAS_SNAP_THRESHOLD_PX = 8;
export const CANVAS_NUDGE_FINE_PX = 2;
export const CANVAS_NUDGE_COARSE_PX = 16;

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasRect {
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasSnapGuide {
  axis: 'x' | 'y';
  position: number;
  start: number;
  end: number;
  kind: 'edge' | 'center';
}

export interface CanvasSnapResult {
  x: number;
  y: number;
  snappedX: boolean;
  snappedY: boolean;
  guides: CanvasSnapGuide[];
}

export interface CanvasKeyInput {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isEditable: boolean;
  hasOpenModal: boolean;
  isCanvasFocused: boolean;
  selectedCount: number;
  isEditingItem: boolean;
}

export type CanvasKeyboardAction =
  | { type: 'none' }
  | { type: 'pan_hold' }
  | { type: 'nudge'; dx: number; dy: number }
  | { type: 'escape_restore_focus' }
  | { type: 'delete_selected_safe' }
  | { type: 'undo_preserve_viewport'; redo: boolean };

export interface ViewportUndoSnapshot {
  viewport: CanvasViewport;
  scrollLeft: number;
  scrollTop: number;
}

export function clampCanvasCoord(
  value: number,
  min = CANVAS_COORD_MIN,
  max = CANVAS_COORD_MAX,
): number {
  const safeMin = Number.isFinite(min) ? min : CANVAS_COORD_MIN;
  const safeMax = Number.isFinite(max) ? max : CANVAS_COORD_MAX;
  const lo = Math.min(safeMin, safeMax);
  const hi = Math.max(safeMin, safeMax);
  if (!Number.isFinite(value)) return Math.min(hi, Math.max(lo, 0));
  return Math.min(hi, Math.max(lo, value));
}

export function clampCanvasZoom(
  zoom: number,
  min = CANVAS_ZOOM_MIN,
  max = CANVAS_ZOOM_MAX,
): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(max, Math.max(min, Math.round(zoom * 1000) / 1000));
}

export function clampCanvasViewport(
  viewport: CanvasViewport,
  minCoord = CANVAS_COORD_MIN,
  maxCoord = CANVAS_COORD_MAX,
): CanvasViewport {
  const zoom = clampCanvasZoom(viewport.zoom);
  const x = Math.round(clampCanvasCoord(viewport.x, minCoord, maxCoord) * 10) / 10;
  const y = Math.round(clampCanvasCoord(viewport.y, minCoord, maxCoord) * 10) / 10;
  return { x, y, zoom };
}

export function normalizeWheelDelta(
  deltaY: number,
  deltaMode = 0,
  pageHeight = 720,
): number {
  if (!Number.isFinite(deltaY)) return 0;
  if (deltaMode === 1) return deltaY * 24;
  if (deltaMode === 2) return deltaY * Math.max(240, pageHeight);
  return deltaY;
}

export function computeWheelZoomTowardCursor(
  viewport: CanvasViewport,
  cursor: CanvasPoint,
  deltaY: number,
  options?: {
    deltaMode?: number;
    pageHeight?: number;
    sensitivity?: number;
    minZoom?: number;
    maxZoom?: number;
  },
): CanvasViewport {
  const safeVp = clampCanvasViewport(viewport);
  const normalizedDelta = normalizeWheelDelta(
    deltaY,
    options?.deltaMode ?? 0,
    options?.pageHeight ?? 720,
  );
  if (normalizedDelta === 0) return safeVp;
  const sensitivity = options?.sensitivity ?? 0.0022;
  const minZoom = options?.minZoom ?? CANVAS_ZOOM_MIN;
  const maxZoom = options?.maxZoom ?? CANVAS_ZOOM_MAX;
  const clampedDelta = Math.max(-600, Math.min(600, normalizedDelta));
  const factor = Math.exp(-clampedDelta * sensitivity);
  const nextZoom = clampCanvasZoom(safeVp.zoom * factor, minZoom, maxZoom);
  if (nextZoom === safeVp.zoom) return safeVp;

  const cursorX = Number.isFinite(cursor.x) ? cursor.x : 0;
  const cursorY = Number.isFinite(cursor.y) ? cursor.y : 0;
  const worldX = (cursorX - safeVp.x) / safeVp.zoom;
  const worldY = (cursorY - safeVp.y) / safeVp.zoom;

  return clampCanvasViewport({
    x: cursorX - worldX * nextZoom,
    y: cursorY - worldY * nextZoom,
    zoom: nextZoom,
  });
}

export function computeAlignmentSnap(
  moving: CanvasRect,
  siblings: readonly CanvasRect[],
  threshold = CANVAS_SNAP_THRESHOLD_PX,
): CanvasSnapResult {
  const safeThreshold = Number.isFinite(threshold) && threshold > 0 ? threshold : 0;
  const mx = clampCanvasCoord(moving.x);
  const my = clampCanvasCoord(moving.y);
  const mw = Math.max(1, Number.isFinite(moving.width) ? moving.width : 1);
  const mh = Math.max(1, Number.isFinite(moving.height) ? moving.height : 1);

  if (safeThreshold === 0 || siblings.length === 0) {
    return { x: mx, y: my, snappedX: false, snappedY: false, guides: [] };
  }

  const movingXAnchors: Array<{ value: number; offset: number; kind: 'edge' | 'center' }> = [
    { value: mx, offset: 0, kind: 'edge' },
    { value: mx + mw / 2, offset: mw / 2, kind: 'center' },
    { value: mx + mw, offset: mw, kind: 'edge' },
  ];
  const movingYAnchors: Array<{ value: number; offset: number; kind: 'edge' | 'center' }> = [
    { value: my, offset: 0, kind: 'edge' },
    { value: my + mh / 2, offset: mh / 2, kind: 'center' },
    { value: my + mh, offset: mh, kind: 'edge' },
  ];

  let bestX: { dist: number; snappedOrigin: number; guide: CanvasSnapGuide } | null = null;
  let bestY: { dist: number; snappedOrigin: number; guide: CanvasSnapGuide } | null = null;

  for (const sib of siblings) {
    if (moving.id && sib.id && moving.id === sib.id) continue;
    const sx = clampCanvasCoord(sib.x);
    const sy = clampCanvasCoord(sib.y);
    const sw = Math.max(1, Number.isFinite(sib.width) ? sib.width : 1);
    const sh = Math.max(1, Number.isFinite(sib.height) ? sib.height : 1);

    const sibXAnchors: Array<{ value: number; kind: 'edge' | 'center' }> = [
      { value: sx, kind: 'edge' },
      { value: sx + sw / 2, kind: 'center' },
      { value: sx + sw, kind: 'edge' },
    ];
    const sibYAnchors: Array<{ value: number; kind: 'edge' | 'center' }> = [
      { value: sy, kind: 'edge' },
      { value: sy + sh / 2, kind: 'center' },
      { value: sy + sh, kind: 'edge' },
    ];

    for (const ma of movingXAnchors) {
      for (const sa of sibXAnchors) {
        const dist = Math.abs(ma.value - sa.value);
        if (dist <= safeThreshold && (bestX === null || dist < bestX.dist)) {
          bestX = {
            dist,
            snappedOrigin: clampCanvasCoord(sa.value - ma.offset),
            guide: {
              axis: 'x',
              position: sa.value,
              start: Math.min(my, sy),
              end: Math.max(my + mh, sy + sh),
              kind: ma.kind === 'center' && sa.kind === 'center' ? 'center' : 'edge',
            },
          };
        }
      }
    }

    for (const ma of movingYAnchors) {
      for (const sa of sibYAnchors) {
        const dist = Math.abs(ma.value - sa.value);
        if (dist <= safeThreshold && (bestY === null || dist < bestY.dist)) {
          bestY = {
            dist,
            snappedOrigin: clampCanvasCoord(sa.value - ma.offset),
            guide: {
              axis: 'y',
              position: sa.value,
              start: Math.min(mx, sx),
              end: Math.max(mx + mw, sx + sw),
              kind: ma.kind === 'center' && sa.kind === 'center' ? 'center' : 'edge',
            },
          };
        }
      }
    }
  }

  const finalX = bestX ? Math.round(bestX.snappedOrigin) : mx;
  const finalY = bestY ? Math.round(bestY.snappedOrigin) : my;
  const guides: CanvasSnapGuide[] = [];
  if (bestX) {
    guides.push({
      ...bestX.guide,
      start: Math.min(finalY, bestX.guide.start),
      end: Math.max(finalY + mh, bestX.guide.end),
    });
  }
  if (bestY) {
    guides.push({
      ...bestY.guide,
      start: Math.min(finalX, bestY.guide.start),
      end: Math.max(finalX + mw, bestY.guide.end),
    });
  }

  return {
    x: finalX,
    y: finalY,
    snappedX: bestX !== null,
    snappedY: bestY !== null,
    guides,
  };
}

export function computeKeyboardNudge(
  point: CanvasPoint,
  key: string,
  shiftKey = false,
  bounds?: { min?: number; max?: number },
): CanvasPoint {
  const step = shiftKey ? CANVAS_NUDGE_COARSE_PX : CANVAS_NUDGE_FINE_PX;
  let dx = 0;
  let dy = 0;
  if (key === 'ArrowLeft') dx = -step;
  else if (key === 'ArrowRight') dx = step;
  else if (key === 'ArrowUp') dy = -step;
  else if (key === 'ArrowDown') dy = step;
  const min = bounds?.min ?? CANVAS_COORD_MIN;
  const max = bounds?.max ?? CANVAS_COORD_MAX;
  return {
    x: Math.round(clampCanvasCoord(point.x + dx, min, max)),
    y: Math.round(clampCanvasCoord(point.y + dy, min, max)),
  };
}

export function resolveCanvasKeyboardAction(input: CanvasKeyInput): CanvasKeyboardAction {
  if (input.hasOpenModal) return { type: 'none' };
  const isMod = Boolean(input.metaKey || input.ctrlKey);
  const lower = input.key.toLowerCase();

  if (isMod && !input.altKey && lower === 'z') {
    if (input.isEditable || input.isEditingItem) return { type: 'none' };
    return { type: 'undo_preserve_viewport', redo: Boolean(input.shiftKey) };
  }
  if (isMod || input.altKey) return { type: 'none' };

  if (input.key === 'Escape') {
    return { type: 'escape_restore_focus' };
  }

  if (input.isEditable || input.isEditingItem) {
    return { type: 'none' };
  }

  if (input.code === 'Space' || input.key === ' ') {
    return { type: 'pan_hold' };
  }

  if (
    input.selectedCount > 0 &&
    (input.key === 'ArrowUp' ||
      input.key === 'ArrowDown' ||
      input.key === 'ArrowLeft' ||
      input.key === 'ArrowRight')
  ) {
    const step = input.shiftKey ? CANVAS_NUDGE_COARSE_PX : CANVAS_NUDGE_FINE_PX;
    return {
      type: 'nudge',
      dx: input.key === 'ArrowLeft' ? -step : input.key === 'ArrowRight' ? step : 0,
      dy: input.key === 'ArrowUp' ? -step : input.key === 'ArrowDown' ? step : 0,
    };
  }

  if (
    (input.key === 'Delete' || input.key === 'Backspace') &&
    input.isCanvasFocused &&
    input.selectedCount > 0
  ) {
    return { type: 'delete_selected_safe' };
  }

  return { type: 'none' };
}

export function captureViewportBeforeUndo(
  viewport: CanvasViewport,
  scrollEl?: { scrollLeft: number; scrollTop: number } | null,
): ViewportUndoSnapshot {
  return {
    viewport: clampCanvasViewport(viewport),
    scrollLeft: scrollEl && Number.isFinite(scrollEl.scrollLeft) ? scrollEl.scrollLeft : 0,
    scrollTop: scrollEl && Number.isFinite(scrollEl.scrollTop) ? scrollEl.scrollTop : 0,
  };
}

export function restoreViewportAfterUndo(
  snapshot: ViewportUndoSnapshot | null,
  currentViewport: CanvasViewport,
): CanvasViewport {
  if (!snapshot) return clampCanvasViewport(currentViewport);
  return clampCanvasViewport(snapshot.viewport);
}

export function parseWorldTransform(transform: string): CanvasViewport | null {
  const m = transform.match(
    /translate3d\(\s*([+-]?\d*\.?\d+)px,\s*([+-]?\d*\.?\d+)px,\s*0(?:px)?\s*\)\s*scale\(\s*([+-]?\d*\.?\d+)\s*\)/,
  );
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  const zoom = Number(m[3]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) return null;
  return clampCanvasViewport({ x, y, zoom });
}
