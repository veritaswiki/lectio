import type {
  WhiteboardBatchRequest,
  WhiteboardDetail,
  WhiteboardItemKind,
  WhiteboardRefSummary,
  WhiteboardSummary,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import {
  BOARD_SELECT_SQL,
  COORD_LIMIT,
  clampFinite,
  mapBoard,
  mapEdge,
  mapItem,
  mapRefBoard,
  mapSection,
  normalizeAnchor,
  normalizeColor,
  normalizeKind,
  normalizeParentId,
  normalizeStyle,
  normalizeTitle,
  normalizeViewport,
  parseBatch,
  resolveEntityId,
  type BoardRow,
  type EdgeRow,
  type ItemRow,
  type RefBoardRow,
  type SectionRow,
} from './whiteboardCodec.ts';

function assertBoardExists(ctx: StoreContext, boardId: string): WhiteboardSummary {
  const row = ctx.stmt(`${BOARD_SELECT_SQL} WHERE w.id = ?`).get(boardId) as unknown as BoardRow | undefined;
  if (!row) throw new NotFoundError(`白板不存在：${boardId}`);
  return mapBoard(row);
}

function assertNoParentCycle(ctx: StoreContext, boardId: string, nextParentId: string | null): void {
  if (!nextParentId) return;
  if (nextParentId === boardId) throw new ValidationError('白板不能将自身设为父白板');
  assertBoardExists(ctx, nextParentId);
  let cursor: string | null = nextParentId;
  const visited = new Set<string>([boardId]);
  while (cursor) {
    if (visited.has(cursor)) throw new ValidationError('白板嵌套层级检测到循环引用');
    visited.add(cursor);
    const parentRow = ctx.stmt('SELECT parent_id FROM whiteboards WHERE id = ?')
      .get(cursor) as unknown as { parent_id: string | null } | undefined;
    cursor = parentRow?.parent_id ? String(parentRow.parent_id) : null;
  }
}

function runTx<T>(ctx: StoreContext, fn: () => T): T {
  ctx.db.exec('BEGIN');
  try {
    const out = fn();
    ctx.db.exec('COMMIT');
    return out;
  } catch (err) {
    ctx.db.exec('ROLLBACK');
    throw err;
  }
}

export function listWhiteboards(ctx: StoreContext): { boards: WhiteboardSummary[] } {
  const rows = ctx.stmt(`${BOARD_SELECT_SQL} ORDER BY w.updated_at DESC, w.created_at DESC`)
    .all() as unknown as BoardRow[];
  return { boards: rows.map(mapBoard) };
}

export function getWhiteboard(ctx: StoreContext, boardId: string): WhiteboardDetail {
  const board = assertBoardExists(ctx, boardId);
  const items = (
    ctx.stmt('SELECT * FROM whiteboard_items WHERE board_id = ? ORDER BY z_index ASC, created_at ASC')
      .all(boardId) as unknown as ItemRow[]
  ).map(mapItem);
  const sections = (
    ctx.stmt('SELECT * FROM whiteboard_sections WHERE board_id = ? ORDER BY z_index ASC, created_at ASC')
      .all(boardId) as unknown as SectionRow[]
  ).map(mapSection);
  const edges = (
    ctx.stmt('SELECT * FROM whiteboard_edges WHERE board_id = ? ORDER BY created_at ASC')
      .all(boardId) as unknown as EdgeRow[]
  ).map(mapEdge);
  const children = (
    ctx.stmt(`${BOARD_SELECT_SQL} WHERE w.parent_id = ? ORDER BY w.updated_at DESC`)
      .all(boardId) as unknown as BoardRow[]
  ).map(mapBoard);
  return { board, items, sections, edges, children };
}

export function createWhiteboard(
  ctx: StoreContext,
  input: { title: string; parent_id?: string | null },
): WhiteboardDetail {
  const title = normalizeTitle(input.title);
  const parentId = normalizeParentId(input.parent_id);
  if (parentId) assertBoardExists(ctx, parentId);
  const id = uid('wbd');
  const now = Date.now();
  ctx.stmt(
    'INSERT INTO whiteboards (id, title, parent_id, viewport_x, viewport_y, viewport_zoom, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 1, ?, ?)',
  ).run(id, title, parentId, now, now);
  return getWhiteboard(ctx, id);
}

export function updateWhiteboard(
  ctx: StoreContext,
  boardId: string,
  patch: {
    title?: string;
    parent_id?: string | null;
    viewport_x?: number;
    viewport_y?: number;
    viewport_zoom?: number;
  },
): WhiteboardSummary {
  const existing = assertBoardExists(ctx, boardId);
  const nextTitle = patch.title !== undefined ? normalizeTitle(patch.title) : existing.title;
  const nextParentId = patch.parent_id !== undefined ? normalizeParentId(patch.parent_id) : existing.parent_id;
  assertNoParentCycle(ctx, boardId, nextParentId);
  const [vx, vy, vz] = normalizeViewport(
    { x: patch.viewport_x, y: patch.viewport_y, zoom: patch.viewport_zoom },
    { x: existing.viewport_x, y: existing.viewport_y, zoom: existing.viewport_zoom },
    '_',
  );
  ctx.stmt(
    'UPDATE whiteboards SET title = ?, parent_id = ?, viewport_x = ?, viewport_y = ?, viewport_zoom = ?, updated_at = ? WHERE id = ?',
  ).run(nextTitle, nextParentId, vx, vy, vz, Date.now(), boardId);
  return assertBoardExists(ctx, boardId);
}

export function deleteWhiteboard(ctx: StoreContext, boardId: string): { deleted: boolean; id: string } {
  const existing = assertBoardExists(ctx, boardId);
  const now = Date.now();
  runTx(ctx, () => {
    ctx.stmt('UPDATE whiteboards SET parent_id = ?, updated_at = ? WHERE parent_id = ?')
      .run(existing.parent_id, now, boardId);
    const subboardItems = ctx
      .stmt("SELECT id, board_id FROM whiteboard_items WHERE kind = 'subboard' AND ref_id = ?")
      .all(boardId) as unknown as Array<{ id: string; board_id: string }>;
    if (subboardItems.length > 0) {
      const delOrphanEdges = ctx.stmt(
        'DELETE FROM whiteboard_edges WHERE board_id = ? AND (source_item_id = ? OR target_item_id = ?)',
      );
      const delSubItem = ctx.stmt('DELETE FROM whiteboard_items WHERE id = ? AND board_id = ?');
      for (const item of subboardItems) {
        delOrphanEdges.run(item.board_id, item.id, item.id);
        delSubItem.run(item.id, item.board_id);
      }
    }
    ctx.stmt('DELETE FROM whiteboards WHERE id = ?').run(boardId);
  });
  return { deleted: true, id: boardId };
}

export function applyWhiteboardBatch(
  ctx: StoreContext,
  boardId: string,
  batch: WhiteboardBatchRequest,
): WhiteboardDetail {
  assertBoardExists(ctx, boardId);
  const parsed = parseBatch(batch);
  const now = Date.now();

  runTx(ctx, () => {
    if (parsed.upsertItems.length > 0) {
      const stmt = ctx.stmt(`
        INSERT INTO whiteboard_items (id, board_id, kind, ref_id, x, y, width, height, color, content, z_index, collapsed, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind, ref_id = excluded.ref_id, x = excluded.x, y = excluded.y,
          width = excluded.width, height = excluded.height, color = excluded.color,
          content = excluded.content, z_index = excluded.z_index, collapsed = excluded.collapsed,
          updated_at = excluded.updated_at
        WHERE whiteboard_items.board_id = excluded.board_id
      `);
      for (const raw of parsed.upsertItems) {
        stmt.run(
          resolveEntityId(raw.id, 'wbi'),
          boardId,
          normalizeKind(raw.kind),
          raw.ref_id ? String(raw.ref_id).trim().slice(0, 120) : null,
          clampFinite(raw.x, 0, -COORD_LIMIT, COORD_LIMIT, 'item.x'),
          clampFinite(raw.y, 0, -COORD_LIMIT, COORD_LIMIT, 'item.y'),
          clampFinite(raw.width, 280, 140, 1200, 'item.width'),
          clampFinite(raw.height, 180, 72, 1200, 'item.height'),
          normalizeColor(raw.color),
          String(raw.content ?? '').slice(0, 20_000),
          Math.trunc(clampFinite(raw.z_index, 0, -1000, 100_000, 'item.z_index')),
          raw.collapsed ? 1 : 0,
          now,
          now,
        );
      }
    }

    if (parsed.deleteItemIds.length > 0) {
      const delItem = ctx.stmt('DELETE FROM whiteboard_items WHERE id = ? AND board_id = ?');
      const delOrphanEdges = ctx.stmt(
        'DELETE FROM whiteboard_edges WHERE board_id = ? AND (source_item_id = ? OR target_item_id = ?)',
      );
      for (const id of parsed.deleteItemIds) {
        delItem.run(id, boardId);
        delOrphanEdges.run(boardId, id, id);
      }
    }

    if (parsed.upsertSections.length > 0) {
      const stmt = ctx.stmt(`
        INSERT INTO whiteboard_sections (id, board_id, title, x, y, width, height, color, z_index, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title, x = excluded.x, y = excluded.y, width = excluded.width,
          height = excluded.height, color = excluded.color, z_index = excluded.z_index,
          updated_at = excluded.updated_at
        WHERE whiteboard_sections.board_id = excluded.board_id
      `);
      for (const raw of parsed.upsertSections) {
        stmt.run(
          resolveEntityId(raw.id, 'wbs'),
          boardId,
          String(raw.title ?? '未命名分组').trim().slice(0, 120) || '未命名分组',
          clampFinite(raw.x, 0, -COORD_LIMIT, COORD_LIMIT, 'section.x'),
          clampFinite(raw.y, 0, -COORD_LIMIT, COORD_LIMIT, 'section.y'),
          clampFinite(raw.width, 420, 180, 16_000, 'section.width'),
          clampFinite(raw.height, 320, 140, 16_000, 'section.height'),
          normalizeColor(raw.color, 'blue'),
          Math.trunc(clampFinite(raw.z_index, 0, -1000, 100_000, 'section.z_index')),
          now,
          now,
        );
      }
    }

    if (parsed.deleteSectionIds.length > 0) {
      const delSec = ctx.stmt('DELETE FROM whiteboard_sections WHERE id = ? AND board_id = ?');
      for (const id of parsed.deleteSectionIds) delSec.run(id, boardId);
    }

    if (parsed.upsertEdges.length > 0) {
      const validItemIds = new Set(
        (ctx.stmt('SELECT id FROM whiteboard_items WHERE board_id = ?').all(boardId) as unknown as Array<{ id: string }>)
          .map((r) => String(r.id)),
      );
      const stmt = ctx.stmt(`
        INSERT INTO whiteboard_edges (id, board_id, source_item_id, target_item_id, source_anchor, target_anchor, label, color, style, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          source_item_id = excluded.source_item_id, target_item_id = excluded.target_item_id,
          source_anchor = excluded.source_anchor, target_anchor = excluded.target_anchor,
          label = excluded.label, color = excluded.color, style = excluded.style,
          updated_at = excluded.updated_at
        WHERE whiteboard_edges.board_id = excluded.board_id
      `);
      for (const raw of parsed.upsertEdges) {
        const src = String(raw.source_item_id ?? '').trim();
        const dst = String(raw.target_item_id ?? '').trim();
        if (!src || !dst || src === dst) throw new ValidationError('连线起止节点必须不同且非空');
        if (!validItemIds.has(src) || !validItemIds.has(dst)) throw new ValidationError('连线引用了不存在于当前白板的节点');
        stmt.run(
          resolveEntityId(raw.id, 'wbe'),
          boardId,
          src,
          dst,
          normalizeAnchor(raw.source_anchor),
          normalizeAnchor(raw.target_anchor),
          String(raw.label ?? '').trim().slice(0, 120),
          normalizeColor(raw.color),
          normalizeStyle(raw.style),
          now,
          now,
        );
      }
    }

    if (parsed.deleteEdgeIds.length > 0) {
      const delEdge = ctx.stmt('DELETE FROM whiteboard_edges WHERE id = ? AND board_id = ?');
      for (const id of parsed.deleteEdgeIds) delEdge.run(id, boardId);
    }

    if (parsed.viewport) {
      const [vx, vy, vz] = normalizeViewport(parsed.viewport, { x: 0, y: 0, zoom: 1 }, '.');
      ctx.stmt('UPDATE whiteboards SET viewport_x = ?, viewport_y = ?, viewport_zoom = ?, updated_at = ? WHERE id = ?')
        .run(vx, vy, vz, now, boardId);
    } else {
      ctx.stmt('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, boardId);
    }
  });

  return getWhiteboard(ctx, boardId);
}

export function listWhiteboardsForRef(
  ctx: StoreContext,
  kind: WhiteboardItemKind,
  refId: string,
): { boards: WhiteboardRefSummary[] } {
  const cleanKind = normalizeKind(kind);
  const cleanRef = typeof refId === 'string' ? refId.trim() : '';
  if (!cleanRef) return { boards: [] };
  const rows = ctx.stmt(
    `SELECT DISTINCT w.id AS board_id, w.title AS board_title, i.id AS item_id, i.kind AS kind
     FROM whiteboard_items i
     INNER JOIN whiteboards w ON w.id = i.board_id
     WHERE i.kind = ? AND i.ref_id = ?
     ORDER BY w.updated_at DESC`,
  ).all(cleanKind, cleanRef) as unknown as RefBoardRow[];
  return { boards: rows.map((r) => mapRefBoard(r, cleanKind)) };
}
