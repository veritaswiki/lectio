import type { WhiteboardDetail, WhiteboardItem, WhiteboardSection, WhiteboardSummary, WhiteboardViewport } from '../../../shared/types.ts';
import { type SyncedBoardIds, VIRTUAL_PREVIEW_BOARD_ID } from './whiteboardSeed.ts';
import { rectsIntersect, type WorldPoint } from './whiteboardTypes.ts';

export const GUEST_PREVIEW_BOARD_ID = 'guest_wb_preview';

export function shouldPersistActiveBoardId(boardId: string, virtual: boolean): boolean {
  const trimmed = boardId.trim();
  return !virtual && trimmed.length > 0 && trimmed !== GUEST_PREVIEW_BOARD_ID && trimmed !== VIRTUAL_PREVIEW_BOARD_ID;
}

export function createSyncedBoardIds(detail: WhiteboardDetail): SyncedBoardIds {
  return {
    boardId: detail.board.id,
    itemIds: new Set(detail.items.map((i) => i.id)),
    secIds: new Set(detail.sections.map((s) => s.id)),
    edgeIds: new Set(detail.edges.map((e) => e.id)),
  };
}

export function computeViewportCenter(
  stage: { w: number; h: number },
  viewport: WhiteboardViewport,
  offsetX: number,
  offsetY: number,
  jitter = 0,
): WorldPoint {
  const zoom = Number.isFinite(viewport.zoom) && viewport.zoom > 0.05 ? viewport.zoom : 1;
  const vx = Number.isFinite(viewport.x) ? viewport.x : 0;
  const vy = Number.isFinite(viewport.y) ? viewport.y : 0;
  return {
    x: Math.round((stage.w / 2 - vx) / zoom - offsetX + jitter),
    y: Math.round((stage.h / 2 - vy) / zoom - offsetY + jitter),
  };
}

export function computeSelectionSectionBounds(
  items: readonly WhiteboardItem[],
  selectedItemIds: readonly string[],
): { x: number; y: number; width: number; height: number } {
  const selSet = new Set(selectedItemIds);
  const chosen = items.filter((it) => selSet.has(it.id));
  if (chosen.length === 0) return { x: 120, y: 120, width: 460, height: 320 };
  const pad = 28;
  const minX = Math.min(...chosen.map((c) => c.x)) - pad;
  const minY = Math.min(...chosen.map((c) => c.y)) - pad - 12;
  const width = Math.max(...chosen.map((c) => c.x + c.width)) - minX + pad;
  const height = Math.max(...chosen.map((c) => c.y + c.height)) - minY + pad;
  return { x: Math.round(minX), y: Math.round(minY), width: Math.round(width), height: Math.round(height) };
}

export function resolveBoardBreadcrumbs(boards: readonly WhiteboardSummary[], activeBoard: WhiteboardSummary | null): WhiteboardSummary[] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const chain: WhiteboardSummary[] = [];
  let cur: WhiteboardSummary | undefined = activeBoard ?? undefined;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return chain;
}

export function collectScopedReviewTargets(
  items: readonly WhiteboardItem[],
  heatByItemId: ReadonlyMap<string, { readonly cardIds: readonly string[] }>,
  section?: WhiteboardSection,
): { cardIds: string[]; topicIds: string[] } {
  const targetItems = section ? items.filter((it) => rectsIntersect(section, it)) : items;
  const cardIds = new Set<string>();
  const topicIds = new Set<string>();
  for (const it of targetItems) {
    const heat = heatByItemId.get(it.id);
    if (heat) for (const cid of heat.cardIds) cardIds.add(cid);
    if (it.kind === 'topic' && it.ref_id) topicIds.add(it.ref_id);
  }
  return { cardIds: Array.from(cardIds), topicIds: Array.from(topicIds) };
}
