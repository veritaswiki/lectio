import type {
  WhiteboardColor,
  WhiteboardDetail,
  WhiteboardEdge,
  WhiteboardItem,
  WhiteboardSection,
  WhiteboardViewport,
} from '../../../shared/types.ts';
import type { WhiteboardAlignOp, WhiteboardMode, WorldPoint } from './whiteboardTypes.ts';

export interface WhiteboardHistorySnap {
  items: WhiteboardItem[];
  sections: WhiteboardSection[];
  edges: WhiteboardEdge[];
}

export interface WhiteboardState {
  mode: WhiteboardMode;
  boardId: string | null;
  viewport: WhiteboardViewport;
  items: WhiteboardItem[];
  sections: WhiteboardSection[];
  edges: WhiteboardEdge[];
  selectedItemIds: string[];
  selectedSectionId: string | null;
  selectedEdgeId: string | null;
  editingItemId: string | null;
  marqueeStart: WorldPoint | null;
  marqueeCurrent: WorldPoint | null;
  connectingFromId: string | null;
  connectingPointer: WorldPoint | null;
  undoStack: WhiteboardHistorySnap[];
  redoStack: WhiteboardHistorySnap[];
  dirtyVersion: number;
}

export type WhiteboardAction =
  | { type: 'LOAD_BOARD'; detail: WhiteboardDetail }
  | { type: 'SET_MODE'; mode: WhiteboardMode }
  | { type: 'SET_VIEWPORT'; viewport: WhiteboardViewport; markDirty?: boolean }
  | { type: 'SELECT_ITEMS'; ids: string[]; additive?: boolean }
  | { type: 'SELECT_SECTION'; id: string | null }
  | { type: 'SELECT_EDGE'; id: string | null }
  | { type: 'CLEAR_SELECTION' }
  | { type: 'BEGIN_MARQUEE'; start: WorldPoint }
  | { type: 'UPDATE_MARQUEE'; current: WorldPoint }
  | { type: 'END_MARQUEE' }
  | { type: 'BEGIN_DRAG'; itemIds: string[] }
  | { type: 'MOVE_ITEMS'; deltas: Record<string, WorldPoint> }
  | { type: 'END_DRAG' }
  | { type: 'BEGIN_RESIZE'; itemId: string }
  | { type: 'RESIZE_ITEM'; id: string; width: number; height: number }
  | { type: 'END_RESIZE' }
  | { type: 'BEGIN_CONNECT'; fromId: string; pointer: WorldPoint }
  | { type: 'UPDATE_CONNECT'; pointer: WorldPoint }
  | { type: 'COMPLETE_CONNECT'; toId: string; edge: WhiteboardEdge }
  | { type: 'CANCEL_CONNECT' }
  | { type: 'ENTER_EDIT'; itemId: string }
  | { type: 'EXIT_EDIT' }
  | { type: 'ADD_ITEM'; item: WhiteboardItem; edit?: boolean }
  | { type: 'PATCH_ITEM'; id: string; patch: Partial<WhiteboardItem>; pushHistory?: boolean }
  | { type: 'ADD_SECTION'; section: WhiteboardSection }
  | { type: 'PATCH_SECTION'; id: string; patch: Partial<WhiteboardSection>; pushHistory?: boolean }
  | { type: 'PATCH_EDGE'; id: string; patch: Partial<WhiteboardEdge> }
  | { type: 'DELETE_SELECTED' }
  | { type: 'SET_SELECTED_COLOR'; color: WhiteboardColor }
  | { type: 'ALIGN_SELECTED'; op: WhiteboardAlignOp }
  | { type: 'UNDO' }
  | { type: 'REDO' };

export function alignItems(
  items: readonly WhiteboardItem[],
  selectedIds: readonly string[],
  op: WhiteboardAlignOp,
): WhiteboardItem[] {
  const idSet = new Set(selectedIds);
  const targets = items.filter((it) => idSet.has(it.id));
  if (targets.length < 2) return [...items];

  const posMap = new Map<string, { x: number; y: number }>();
  if (op === 'left') {
    const minX = Math.min(...targets.map((t) => t.x));
    for (const t of targets) posMap.set(t.id, { x: Math.round(minX), y: t.y });
  } else if (op === 'top') {
    const minY = Math.min(...targets.map((t) => t.y));
    for (const t of targets) posMap.set(t.id, { x: t.x, y: Math.round(minY) });
  } else if (op === 'center_x') {
    const avgCx = targets.reduce((s, t) => s + t.x + t.width / 2, 0) / targets.length;
    for (const t of targets) posMap.set(t.id, { x: Math.round(avgCx - t.width / 2), y: t.y });
  } else if (op === 'distribute_x') {
    const sorted = [...targets].sort((a, b) => a.x - b.x);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const step = sorted.length > 1 ? (last.x - first.x) / (sorted.length - 1) : 0;
    sorted.forEach((t, idx) => {
      posMap.set(t.id, { x: Math.round(first.x + step * idx), y: t.y });
    });
  }

  return items.map((it) => {
    const next = posMap.get(it.id);
    return next ? { ...it, x: next.x, y: next.y, updated_at: Date.now() } : it;
  });
}
