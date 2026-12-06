/**
 * Lectio Editable Quick-Look Pin — Types, Bounds & Storage Sanitizer
 *
 * @experimental Wave H1 (Lectio × Heptabase Fusion)
 * Feature Flag: `lectio:ff:pinboard` (default enabled; set '0'/'false' to disable)
 * Default Kill Date: 2026-12-20
 */

import { clampFloatRect, type FloatRect } from '../../ui/dockGeometry.ts';

export const PINBOARD_MAX_ITEMS = 4;
export const PINBOARD_UNDO_LIMIT = 12;
export const PINBOARD_Z_MIN = 70;
export const PINBOARD_Z_MAX = 78;
export const PINBOARD_KILL_DATE = '2026-12-20';

export const PINBOARD_FLOAT_BOUNDS = {
  minWidth: 280,
  maxWidth: 520,
  minHeight: 240,
  maxHeight: 620,
} as const;

export type PinItemKind = 'note' | 'extract' | 'topic';
export type PinboardMode = 'docked' | 'detached' | 'collapsed_mobile';

export interface PinTarget {
  kind: PinItemKind;
  id: string;
}

export interface PinnedCardEntry {
  key: string;
  kind: PinItemKind;
  id: string;
  pinnedAt: number;
  detached: boolean;
  rect: FloatRect | null;
}

export interface PinboardUndoSnapshot {
  label: string;
  items: PinnedCardEntry[];
  focusedKey: string | null;
  infoKey: string | null;
}

export interface PinboardState {
  mode: PinboardMode;
  items: PinnedCardEntry[];
  focusedKey: string | null;
  infoKey: string | null;
  mobileSheetOpen: boolean;
  sidebarCollapsed: boolean;
  undoStack: PinboardUndoSnapshot[];
}

export type PinboardAction =
  | { type: 'PIN_ITEM'; target: PinTarget; now?: number }
  | { type: 'PIN_BATCH'; targets: readonly PinTarget[]; now?: number }
  | { type: 'UNPIN_ITEM'; key: string }
  | { type: 'CLEAR_ALL' }
  | { type: 'DETACH_ITEM'; key: string; vw: number; vh: number }
  | { type: 'DOCK_ITEM'; key: string }
  | { type: 'MOVE_DETACHED'; key: string; rect: FloatRect; vw: number; vh: number }
  | { type: 'FOCUS_ITEM'; key: string }
  | { type: 'TOGGLE_INFO'; key: string }
  | { type: 'CLOSE_INFO' }
  | { type: 'SET_VIEWPORT_MOBILE'; isMobile: boolean }
  | { type: 'SET_MOBILE_SHEET_OPEN'; open: boolean }
  | { type: 'TOGGLE_SIDEBAR_COLLAPSE' }
  | { type: 'SET_SIDEBAR_COLLAPSE'; collapsed: boolean }
  | { type: 'UNDO' };

export function pinKeyOf(target: PinTarget): string {
  return `${target.kind}:${target.id}`;
}

export function createDefaultDetachedRect(index: number, vw: number, vh: number): FloatRect {
  const useLeftGutter = vw >= 1240;
  const gutterMax = Math.max(280, Math.floor((vw - 820) / 2) - 16);
  const w = useLeftGutter ? Math.min(296, gutterMax) : Math.min(340, Math.max(280, vw - 48));
  const h = Math.min(396, Math.max(260, vh - 160));
  const offset = (index % 4) * 20;
  const raw: FloatRect = {
    x: useLeftGutter ? 12 : Math.max(12, vw - w - 324 - offset),
    y: Math.max(68, 76 + offset),
    w,
    h,
  };
  return clampFloatRect(raw, vw, vh, PINBOARD_FLOAT_BOUNDS);
}

export function computeDetachedZIndex(orderIdx: number, total: number): number {
  const span = PINBOARD_Z_MAX - PINBOARD_Z_MIN;
  if (total <= span + 1) {
    return Math.min(PINBOARD_Z_MAX, PINBOARD_Z_MIN + orderIdx);
  }
  return Math.min(
    PINBOARD_Z_MAX,
    Math.max(PINBOARD_Z_MIN, PINBOARD_Z_MIN + Math.round((orderIdx / Math.max(1, total - 1)) * span)),
  );
}

export function sanitizePersistedPinboard(raw: unknown): PinnedCardEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PinnedCardEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const kind = obj.kind;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if ((kind !== 'note' && kind !== 'extract' && kind !== 'topic') || !id) continue;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const r = obj.rect as Record<string, unknown> | null | undefined;
    const rect: FloatRect | null =
      r &&
      typeof r.x === 'number' && Number.isFinite(r.x) &&
      typeof r.y === 'number' && Number.isFinite(r.y) &&
      typeof r.w === 'number' && Number.isFinite(r.w) &&
      typeof r.h === 'number' && Number.isFinite(r.h)
        ? { x: r.x, y: r.y, w: r.w, h: r.h }
        : null;
    out.push({
      key,
      kind,
      id,
      pinnedAt: typeof obj.pinnedAt === 'number' && Number.isFinite(obj.pinnedAt) ? obj.pinnedAt : Date.now(),
      detached: Boolean(obj.detached && rect),
      rect,
    });
    if (out.length >= PINBOARD_MAX_ITEMS) break;
  }
  return out;
}
