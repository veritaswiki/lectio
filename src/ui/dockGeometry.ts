import { clampNumber } from '../../shared/constants.ts';

export type DockZone = 'left' | 'right' | 'bottom' | 'sidebar' | 'float';
export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type FloatRect = PanelRect;

export interface PanelBounds {
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
  margin?: number;
}

export interface HitTestOptions {
  allowBottom?: boolean;
  allowSidebar?: boolean;
  sidebarDock?: 'left' | 'right' | 'float';
  sidebarWidth?: number;
}

export function hitTestDockZone(
  clientX: number,
  clientY: number,
  vw: number,
  vh: number,
  options: HitTestOptions = {},
): DockZone {
  const { allowBottom = false, allowSidebar = false, sidebarDock = 'left', sidebarWidth = 252 } = options;
  const edgeX = Math.min(108, Math.max(60, vw * 0.075));
  const edgeY = Math.min(96, Math.max(60, vh * 0.11));

  // Optional sidebar re-embed target zone (middle band of docked sidebar)
  if (allowSidebar && sidebarDock !== 'float') {
    const inBandY = clientY >= 96 && clientY <= vh - 72;
    if (sidebarDock === 'left' && clientX > edgeX * 0.45 && clientX <= sidebarWidth + 12 && inBandY) {
      return 'sidebar';
    }
    if (sidebarDock === 'right' && clientX < vw - edgeX * 0.45 && clientX >= vw - sidebarWidth - 12 && inBandY) {
      return 'sidebar';
    }
  }

  if (clientX <= edgeX) return 'left';
  if (clientX >= vw - edgeX) return 'right';
  if (allowBottom && clientY >= vh - edgeY) return 'bottom';
  return 'float';
}

export function clampFloatRect(
  rect: PanelRect,
  vw: number,
  vh: number,
  bounds: PanelBounds,
): PanelRect {
  const margin = bounds.margin ?? 8;
  const maxAllowedW = Math.max(160, Math.min(bounds.maxWidth, vw - margin * 2));
  const maxAllowedH = Math.max(160, Math.min(bounds.maxHeight, vh - margin * 2));
  const minAllowedW = Math.min(bounds.minWidth, maxAllowedW);
  const minAllowedH = Math.min(bounds.minHeight, maxAllowedH);

  const w = Math.round(clampNumber(rect.w, minAllowedW, maxAllowedW));
  const h = Math.round(clampNumber(rect.h, minAllowedH, maxAllowedH));
  const x = Math.round(clampNumber(rect.x, margin, Math.max(margin, vw - w - margin)));
  const y = Math.round(clampNumber(rect.y, margin, Math.max(margin, vh - h - margin)));
  return { x, y, w, h };
}

export function resizeFloatRect(
  start: PanelRect,
  dir: ResizeDirection,
  dx: number,
  dy: number,
  vw: number,
  vh: number,
  bounds: PanelBounds,
): PanelRect {
  const margin = bounds.margin ?? 8;
  const maxAllowedW = Math.max(160, Math.min(bounds.maxWidth, vw - margin * 2));
  const maxAllowedH = Math.max(160, Math.min(bounds.maxHeight, vh - margin * 2));
  const minW = Math.min(bounds.minWidth, maxAllowedW);
  const minH = Math.min(bounds.minHeight, maxAllowedH);

  let { x, y, w, h } = start;

  if (dir.includes('e')) {
    const maxRightW = Math.min(maxAllowedW, vw - start.x - margin);
    w = clampNumber(start.w + dx, minW, Math.max(minW, maxRightW));
  }
  if (dir.includes('w')) {
    const rightEdge = start.x + start.w;
    const maxLeftW = Math.min(maxAllowedW, rightEdge - margin);
    const nextW = clampNumber(start.w - dx, minW, Math.max(minW, maxLeftW));
    x = rightEdge - nextW;
    w = nextW;
  }
  if (dir.includes('s')) {
    const maxBottomH = Math.min(maxAllowedH, vh - start.y - margin);
    h = clampNumber(start.h + dy, minH, Math.max(minH, maxBottomH));
  }
  if (dir.includes('n')) {
    const bottomEdge = start.y + start.h;
    const maxTopH = Math.min(maxAllowedH, bottomEdge - margin);
    const nextH = clampNumber(start.h - dy, minH, Math.max(minH, maxTopH));
    y = bottomEdge - nextH;
    h = nextH;
  }

  return clampFloatRect({ x, y, w, h }, vw, vh, bounds);
}

export function createDetachedRect(
  clientX: number,
  clientY: number,
  preferred: PanelRect,
  vw: number,
  vh: number,
  bounds: PanelBounds,
): PanelRect {
  const nextH = Math.min(preferred.h, Math.max(bounds.minHeight, vh - 88));
  return clampFloatRect(
    {
      x: Math.round(clientX - preferred.w / 2),
      y: Math.round(clientY - 20),
      w: preferred.w,
      h: nextH,
    },
    vw,
    vh,
    bounds,
  );
}

export function computeDockPreviewRect(
  zone: Exclude<DockZone, 'float'>,
  vw: number,
  vh: number,
  opts?: { railWidth?: number; bottomHeight?: number; sidebarDock?: 'left' | 'right' | 'float'; sidebarWidth?: number },
): PanelRect {
  const topOffset = 52;
  const pad = 10;
  const railW = clampNumber(opts?.railWidth ?? 272, 220, Math.min(420, vw * 0.36));
  const bottomH = clampNumber(opts?.bottomHeight ?? 260, 180, Math.min(400, vh * 0.42));

  if (zone === 'sidebar') {
    const sbW = opts?.sidebarWidth ?? 252;
    const x = opts?.sidebarDock === 'right' ? vw - sbW + 6 : 6;
    return {
      x: Math.round(x),
      y: Math.round(vh * 0.34),
      w: Math.round(sbW - 12),
      h: Math.round(vh * 0.56),
    };
  }
  if (zone === 'left') {
    return { x: pad, y: topOffset, w: Math.round(railW), h: Math.round(vh - topOffset - pad) };
  }
  if (zone === 'right') {
    return {
      x: Math.round(vw - railW - pad),
      y: topOffset,
      w: Math.round(railW),
      h: Math.round(vh - topOffset - pad),
    };
  }
  return {
    x: Math.round(Math.min(264, vw * 0.18)),
    y: Math.round(vh - bottomH - pad),
    w: Math.round(vw - Math.min(264, vw * 0.18) - pad),
    h: Math.round(bottomH),
  };
}
