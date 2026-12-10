/**
 * Lectio Wave H2 — Spatial Whiteboard Geometry, Palette & Memory Heat Helpers
 *
 * @experimental Wave H2 (Lectio × Heptabase Infinite Spatial Whiteboard)
 * Feature Flag: `lectio:ff:whiteboard` (default enabled; set '0'/'false' to disable)
 * Default Kill Date: 2026-12-27
 */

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

export type WhiteboardMode =
  | 'idle'
  | 'panning'
  | 'selecting_marquee'
  | 'dragging_items'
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
