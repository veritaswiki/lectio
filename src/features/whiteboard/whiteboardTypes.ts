import type {
  Card,
  WhiteboardAnchor,
  WhiteboardColor,
  WhiteboardEdge,
  WhiteboardItem,
  WhiteboardSection,
  WhiteboardViewport,
} from '../../../shared/types.ts';

export const WHITEBOARD_KILL_DATE = '2026-12-27';
export const WHITEBOARD_MIN_ZOOM = 0.2;
export const WHITEBOARD_MAX_ZOOM = 2.5;
export const WHITEBOARD_UNDO_LIMIT = 30;
export const WHITEBOARD_CARD_MIN_W = 200;
export const WHITEBOARD_CARD_MAX_W = 960;
export const WHITEBOARD_CARD_MIN_H = 120;
export const WHITEBOARD_CARD_MAX_H = 960;
export const WHITEBOARD_SNAP_GRID = 8;
export const WHITEBOARD_SNAP_THRESHOLD = 6;

export type WhiteboardMode =
  | 'idle'
  | 'panning'
  | 'selecting_marquee'
  | 'dragging_items'
  | 'resizing_item'
  | 'connecting'
  | 'editing_inline';

export type WhiteboardAlignOp = 'left' | 'center_x' | 'top' | 'distribute_x';

export interface WorldPoint {
  x: number;
  y: number;
}

export interface WorldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
}

export interface PaletteSwatch {
  id: WhiteboardColor;
  label: string;
}

export const WHITEBOARD_SWATCHES: readonly PaletteSwatch[] = [
  { id: 'default', label: '纯白/默墨' },
  { id: 'yellow', label: '暖黄' },
  { id: 'blue', label: '研蓝' },
  { id: 'green', label: '苔绿' },
  { id: 'orange', label: '琥珀' },
  { id: 'red', label: '朱砂' },
  { id: 'purple', label: '绛紫' },
  { id: 'grey', label: '中性灰' },
] as const;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(WHITEBOARD_MIN_ZOOM, Math.min(WHITEBOARD_MAX_ZOOM, zoom));
}

export function clampCardSize(width: number, height: number): { width: number; height: number } {
  const safeW = Number.isFinite(width) ? width : 280;
  const safeH = Number.isFinite(height) ? height : 184;
  return {
    width: Math.max(WHITEBOARD_CARD_MIN_W, Math.min(WHITEBOARD_CARD_MAX_W, Math.round(safeW))),
    height: Math.max(WHITEBOARD_CARD_MIN_H, Math.min(WHITEBOARD_CARD_MAX_H, Math.round(safeH))),
  };
}

export function snapToGrid(value: number, step = WHITEBOARD_SNAP_GRID): number {
  if (!Number.isFinite(value)) return 0;
  if (!Number.isFinite(step) || step <= 1) return Math.round(value);
  return Math.round(value / step) * step;
}

export function computeCursorZoomViewport(
  viewport: WhiteboardViewport,
  screenX: number,
  screenY: number,
  targetZoom: number,
): WhiteboardViewport {
  const curZoom = clampZoom(viewport.zoom);
  const nextZoom = clampZoom(targetZoom);
  const sx = Number.isFinite(screenX) ? screenX : 0;
  const sy = Number.isFinite(screenY) ? screenY : 0;
  const vx = Number.isFinite(viewport.x) ? viewport.x : 0;
  const vy = Number.isFinite(viewport.y) ? viewport.y : 0;
  const wx = (sx - vx) / curZoom;
  const wy = (sy - vy) / curZoom;
  return {
    x: Math.round((sx - wx * nextZoom) * 10) / 10,
    y: Math.round((sy - wy * nextZoom) * 10) / 10,
    zoom: Math.round(nextZoom * 10000) / 10000,
  };
}

export function snapCardDragPosition(
  moving: WorldRect,
  siblings: readonly WorldRect[],
  opts?: { grid?: number; threshold?: number; disableSnap?: boolean },
): { x: number; y: number; guides: SnapGuide[] } {
  const rawX = Number.isFinite(moving.x) ? moving.x : 0;
  const rawY = Number.isFinite(moving.y) ? moving.y : 0;
  const w = Number.isFinite(moving.width) && moving.width > 0 ? moving.width : 0;
  const h = Number.isFinite(moving.height) && moving.height > 0 ? moving.height : 0;
  if (opts?.disableSnap) {
    return { x: Math.round(rawX), y: Math.round(rawY), guides: [] };
  }
  const threshold = opts?.threshold ?? WHITEBOARD_SNAP_THRESHOLD;
  const grid = opts?.grid ?? WHITEBOARD_SNAP_GRID;

  let bestXDist = threshold + 0.001;
  let snappedX: number | null = null;
  let guideX: SnapGuide | null = null;

  let bestYDist = threshold + 0.001;
  let snappedY: number | null = null;
  let guideY: SnapGuide | null = null;

  for (const sib of siblings) {
    const xPairs: Array<[number, number, number]> = [
      [rawX, sib.x, sib.x],
      [rawX, sib.x + sib.width, sib.x + sib.width],
      [rawX + w, sib.x, sib.x - w],
      [rawX + w, sib.x + sib.width, sib.x + sib.width - w],
      [rawX + w / 2, sib.x + sib.width / 2, sib.x + sib.width / 2 - w / 2],
    ];
    for (const [mEdge, sEdge, candidateX] of xPairs) {
      const dist = Math.abs(mEdge - sEdge);
      if (dist < bestXDist) {
        bestXDist = dist;
        snappedX = Math.round(candidateX);
        guideX = {
          axis: 'x',
          pos: Math.round(sEdge),
          start: Math.round(Math.min(rawY, sib.y) - 16),
          end: Math.round(Math.max(rawY + h, sib.y + sib.height) + 16),
        };
      }
    }

    const yPairs: Array<[number, number, number]> = [
      [rawY, sib.y, sib.y],
      [rawY, sib.y + sib.height, sib.y + sib.height],
      [rawY + h, sib.y, sib.y - h],
      [rawY + h, sib.y + sib.height, sib.y + sib.height - h],
      [rawY + h / 2, sib.y + sib.height / 2, sib.y + sib.height / 2 - h / 2],
    ];
    for (const [mEdge, sEdge, candidateY] of yPairs) {
      const dist = Math.abs(mEdge - sEdge);
      if (dist < bestYDist) {
        bestYDist = dist;
        snappedY = Math.round(candidateY);
        guideY = {
          axis: 'y',
          pos: Math.round(sEdge),
          start: Math.round(Math.min(rawX, sib.x) - 16),
          end: Math.round(Math.max(rawX + w, sib.x + sib.width) + 16),
        };
      }
    }
  }

  const x = snappedX ?? snapToGrid(rawX, grid);
  const y = snappedY ?? snapToGrid(rawY, grid);
  const guides: SnapGuide[] = [];
  if (guideX) guides.push(guideX);
  if (guideY) guides.push(guideY);
  return { x, y, guides };
}

export function screenToWorld(
  screenX: number,
  screenY: number,
  viewport: WhiteboardViewport,
): WorldPoint {
  const z = clampZoom(viewport.zoom);
  return {
    x: (screenX - viewport.x) / z,
    y: (screenY - viewport.y) / z,
  };
}

export function rectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function normalizeMarquee(a: WorldPoint, b: WorldPoint): WorldRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function getVisibleWorldRect(
  viewport: WhiteboardViewport,
  stageW: number,
  stageH: number,
  marginPx = 320,
): WorldRect {
  const z = clampZoom(viewport.zoom);
  const padW = marginPx / z;
  const padH = marginPx / z;
  return {
    x: -viewport.x / z - padW,
    y: -viewport.y / z - padH,
    width: Math.max(320, stageW) / z + padW * 2,
    height: Math.max(240, stageH) / z + padH * 2,
  };
}

export function computeFitViewport(
  rects: readonly WorldRect[],
  stageW: number,
  stageH: number,
  padding = 72,
): WhiteboardViewport {
  if (rects.length === 0) return { x: Math.round(stageW * 0.12), y: Math.round(stageH * 0.12), zoom: 1 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(100, maxY - minY);
  const availW = Math.max(200, stageW - padding * 2);
  const availH = Math.max(180, stageH - padding * 2);
  const zoom = clampZoom(Math.min(1.15, Math.min(availW / contentW, availH / contentH)));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    x: Math.round(stageW / 2 - cx * zoom),
    y: Math.round(stageH / 2 - cy * zoom),
    zoom: Math.round(zoom * 1000) / 1000,
  };
}

function anchorPoint(item: WhiteboardItem, side: Exclude<WhiteboardAnchor, 'auto'>): WorldPoint {
  switch (side) {
    case 'top':
      return { x: item.x + item.width / 2, y: item.y };
    case 'right':
      return { x: item.x + item.width, y: item.y + item.height / 2 };
    case 'bottom':
      return { x: item.x + item.width / 2, y: item.y + item.height };
    case 'left':
      return { x: item.x, y: item.y + item.height / 2 };
  }
}

export function resolveEdgeAnchors(
  src: WhiteboardItem,
  dst: WhiteboardItem,
  edge: Pick<WhiteboardEdge, 'source_anchor' | 'target_anchor'>,
): { start: WorldPoint; end: WorldPoint; startSide: Exclude<WhiteboardAnchor, 'auto'>; endSide: Exclude<WhiteboardAnchor, 'auto'> } {
  const scx = src.x + src.width / 2;
  const scy = src.y + src.height / 2;
  const dcx = dst.x + dst.width / 2;
  const dcy = dst.y + dst.height / 2;
  const dx = dcx - scx;
  const dy = dcy - scy;
  const autoSrc: Exclude<WhiteboardAnchor, 'auto'> =
    Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top');
  const autoDst: Exclude<WhiteboardAnchor, 'auto'> =
    Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left' : 'right') : (dy >= 0 ? 'top' : 'bottom');
  const startSide = edge.source_anchor === 'auto' ? autoSrc : edge.source_anchor;
  const endSide = edge.target_anchor === 'auto' ? autoDst : edge.target_anchor;
  return {
    start: anchorPoint(src, startSide),
    end: anchorPoint(dst, endSide),
    startSide,
    endSide,
  };
}

export function computeBezierEdgePath(
  start: WorldPoint,
  end: WorldPoint,
  startSide: Exclude<WhiteboardAnchor, 'auto'> = 'right',
  endSide: Exclude<WhiteboardAnchor, 'auto'> = 'left',
): { d: string; mid: WorldPoint } {
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const c = Math.max(44, Math.min(160, dist * 0.36));
  const offset = (pt: WorldPoint, side: Exclude<WhiteboardAnchor, 'auto'>): WorldPoint => {
    if (side === 'right') return { x: pt.x + c, y: pt.y };
    if (side === 'left') return { x: pt.x - c, y: pt.y };
    if (side === 'bottom') return { x: pt.x, y: pt.y + c };
    return { x: pt.x, y: pt.y - c };
  };
  const c1 = offset(start, startSide);
  const c2 = offset(end, endSide);
  const d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  const mid = {
    x: 0.125 * start.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * end.x,
    y: 0.125 * start.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * end.y,
  };
  return { d, mid };
}

export function expandSectionsForItems(
  sections: readonly WhiteboardSection[],
  movedItems: readonly WhiteboardItem[],
  pad = 24,
): WhiteboardSection[] {
  if (sections.length === 0 || movedItems.length === 0) return [...sections];
  return sections.map((sec) => {
    let minX = sec.x;
    let minY = sec.y;
    let maxX = sec.x + sec.width;
    let maxY = sec.y + sec.height;
    let changed = false;
    for (const item of movedItems) {
      const expandedSec = {
        x: sec.x - 12,
        y: sec.y - 12,
        width: sec.width + 24,
        height: sec.height + 24,
      };
      const inside = rectsIntersect(expandedSec, item);
      if (!inside) continue;
      if (item.x - pad < minX) {
        minX = item.x - pad;
        changed = true;
      }
      if (item.y - pad < minY) {
        minY = item.y - pad;
        changed = true;
      }
      if (item.x + item.width + pad > maxX) {
        maxX = item.x + item.width + pad;
        changed = true;
      }
      if (item.y + item.height + pad > maxY) {
        maxY = item.y + item.height + pad;
        changed = true;
      }
    }
    return changed
      ? { ...sec, x: Math.round(minX), y: Math.round(minY), width: Math.round(maxX - minX), height: Math.round(maxY - minY) }
      : sec;
  });
}

export interface MemoryHeatSummary {
  cardCount: number;
  dueCount: number;
  avgRecall: number | null;
  tone: 'neutral' | 'jade' | 'ochre' | 'danger';
  cardIds: string[];
}

export function computeMemoryHeatForItem(
  item: Pick<WhiteboardItem, 'kind' | 'ref_id'>,
  cards: readonly Card[],
  targetRetention = 0.9,
): MemoryHeatSummary {
  if (!item.ref_id) {
    return { cardCount: 0, dueCount: 0, avgRecall: null, tone: 'neutral', cardIds: [] };
  }
  const matched = cards.filter((c) => {
    if (c.suspended) return false;
    if (item.kind === 'card') return c.note_id === item.ref_id;
    if (item.kind === 'topic') return c.topic_id === item.ref_id;
    if (item.kind === 'extract') return c.extract_id === item.ref_id;
    return false;
  });
  if (matched.length === 0) {
    return { cardCount: 0, dueCount: 0, avgRecall: null, tone: 'neutral', cardIds: [] };
  }
  const now = Date.now();
  let recallSum = 0;
  let recallN = 0;
  let dueCount = 0;
  for (const c of matched) {
    if (c.due_at <= now || c.reps === 0) dueCount += 1;
    const r = c.rwkv_recall ?? c.fsrs_retrievability;
    if (typeof r === 'number' && Number.isFinite(r)) {
      recallSum += r;
      recallN += 1;
    }
  }
  const avgRecall = recallN > 0 ? recallSum / recallN : dueCount > 0 ? 0.55 : 0.92;
  const tone =
    avgRecall < targetRetention - 0.12
      ? 'danger'
      : avgRecall < targetRetention
        ? 'ochre'
        : 'jade';
  return {
    cardCount: matched.length,
    dueCount,
    avgRecall,
    tone,
    cardIds: matched.map((c) => c.id),
  };
}

export function formatWhiteboardPreview(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/^```[^\n]*$/gm, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[(?:x|X| )\]\s+/gm, '• ')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\{\{c\d+::([^:}]+)(?:::[^}]*)?\}\}/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(^|[\s(（【"'「])\*([^*\n]+)\*(?=[\s).,，。！？；：】"'」]|$)/g, '$1$2')
    .replace(/(^|[\s(（【"'「])_([^_\n]+)_(?=[\s).,，。！？；：】"'」]|$)/g, '$1$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
