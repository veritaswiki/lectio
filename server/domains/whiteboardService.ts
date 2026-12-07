import {
  WHITEBOARD_ANCHORS,
  WHITEBOARD_COLORS,
  WHITEBOARD_EDGE_STYLES,
  WHITEBOARD_ITEM_KINDS,
  type WhiteboardAnchor,
  type WhiteboardBatchRequest,
  type WhiteboardColor,
  type WhiteboardDetail,
  type WhiteboardEdge,
  type WhiteboardEdgeStyle,
  type WhiteboardItem,
  type WhiteboardItemKind,
  type WhiteboardRefSummary,
  type WhiteboardSection,
  type WhiteboardSummary,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';

const COLOR_SET = new Set<string>(WHITEBOARD_COLORS);
const KIND_SET = new Set<string>(WHITEBOARD_ITEM_KINDS);
const ANCHOR_SET = new Set<string>(WHITEBOARD_ANCHORS);
const STYLE_SET = new Set<string>(WHITEBOARD_EDGE_STYLES);

const MAX_BATCH_OPS = 500;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;
const COORD_LIMIT = 200_000;

interface BoardRow {
  id: string;
  title: string;
  parent_id: string | null;
  viewport_x: number;
  viewport_y: number;
  viewport_zoom: number;
  item_count: number;
  section_count: number;
  edge_count: number;
  created_at: number;
  updated_at: number;
}

interface ItemRow {
  id: string;
  board_id: string;
  kind: string;
  ref_id: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  content: string;
  z_index: number;
  collapsed: number;
  created_at: number;
  updated_at: number;
}

interface SectionRow {
  id: string;
  board_id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  z_index: number;
  created_at: number;
  updated_at: number;
}

interface EdgeRow {
  id: string;
  board_id: string;
  source_item_id: string;
  target_item_id: string;
  source_anchor: string;
  target_anchor: string;
  label: string;
  color: string;
  style: string;
  created_at: number;
  updated_at: number;
}

function clampFinite(val: unknown, fallback: number, min: number, max: number, label: string): number {
  if (val === undefined || val === null) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) throw new ValidationError(`${label} 必须是有限数值`);
  return Math.max(min, Math.min(max, n));
}

function normalizeColor(val: unknown, fallback: WhiteboardColor = 'default'): WhiteboardColor {
  if (typeof val === 'string' && COLOR_SET.has(val)) return val as WhiteboardColor;
  return fallback;
}

function normalizeKind(val: unknown): WhiteboardItemKind {
  if (typeof val === 'string' && KIND_SET.has(val)) return val as WhiteboardItemKind;
  throw new ValidationError(`无效的白板元素类型：${String(val)}`);
}

function normalizeAnchor(val: unknown): WhiteboardAnchor {
  if (typeof val === 'string' && ANCHOR_SET.has(val)) return val as WhiteboardAnchor;
  return 'auto';
}

function normalizeStyle(val: unknown): WhiteboardEdgeStyle {
  if (typeof val === 'string' && STYLE_SET.has(val)) return val as WhiteboardEdgeStyle;
  return 'solid';
}

function mapBoard(row: BoardRow): WhiteboardSummary {
  return {
    id: String(row.id),
    title: String(row.title),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    viewport_x: Number(row.viewport_x) || 0,
    viewport_y: Number(row.viewport_y) || 0,
    viewport_zoom: clampFinite(row.viewport_zoom, 1, MIN_ZOOM, MAX_ZOOM, 'viewport_zoom'),
    item_count: Number(row.item_count) || 0,
    section_count: Number(row.section_count) || 0,
    edge_count: Number(row.edge_count) || 0,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

function mapItem(row: ItemRow): WhiteboardItem {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    kind: (KIND_SET.has(row.kind) ? row.kind : 'text') as WhiteboardItemKind,
    ref_id: row.ref_id ? String(row.ref_id) : null,
    x: Number(row.x) || 0,
    y: Number(row.y) || 0,
    width: Number(row.width) || 280,
    height: Number(row.height) || 180,
    color: normalizeColor(row.color),
    content: String(row.content ?? ''),
    z_index: Number(row.z_index) || 0,
    collapsed: Boolean(row.collapsed),
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

function mapSection(row: SectionRow): WhiteboardSection {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    title: String(row.title ?? ''),
    x: Number(row.x) || 0,
    y: Number(row.y) || 0,
    width: Number(row.width) || 420,
    height: Number(row.height) || 320,
    color: normalizeColor(row.color, 'blue'),
    z_index: Number(row.z_index) || 0,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

function mapEdge(row: EdgeRow): WhiteboardEdge {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    source_item_id: String(row.source_item_id),
    target_item_id: String(row.target_item_id),
    source_anchor: normalizeAnchor(row.source_anchor),
    target_anchor: normalizeAnchor(row.target_anchor),
    label: String(row.label ?? ''),
    color: normalizeColor(row.color),
    style: normalizeStyle(row.style),
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

const BOARD_SELECT_SQL = `
  SELECT
    w.id,
    w.title,
    w.parent_id,
    w.viewport_x,
    w.viewport_y,
    w.viewport_zoom,
    w.created_at,
    w.updated_at,
    (SELECT COUNT(*) FROM whiteboard_items i WHERE i.board_id = w.id) AS item_count,
    (SELECT COUNT(*) FROM whiteboard_sections s WHERE s.board_id = w.id) AS section_count,
    (SELECT COUNT(*) FROM whiteboard_edges e WHERE e.board_id = w.id) AS edge_count
  FROM whiteboards w
`;

function assertBoardExists(ctx: StoreContext, boardId: string): WhiteboardSummary {
  const row = ctx.stmt(`${BOARD_SELECT_SQL} WHERE w.id = ?`)
    .get(boardId) as unknown as BoardRow | undefined;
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
  const title = input.title.trim().slice(0, 140);
  if (!title) throw new ValidationError('白板标题不能为空');
  const parentId = input.parent_id ? input.parent_id.trim() : null;
  if (parentId) assertBoardExists(ctx, parentId);
  const id = uid('wbd');
  const now = Date.now();
  ctx.stmt(
      `INSERT INTO whiteboards (id, title, parent_id, viewport_x, viewport_y, viewport_zoom, created_at, updated_at)
       VALUES (?, ?, ?, 0, 0, 1, ?, ?)`,
    )
    .run(id, title, parentId, now, now);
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
  const nextTitle =
    patch.title !== undefined ? patch.title.trim().slice(0, 140) : existing.title;
  if (!nextTitle) throw new ValidationError('白板标题不能为空');
  const nextParentId =
    patch.parent_id !== undefined ? (patch.parent_id ? patch.parent_id.trim() : null) : existing.parent_id;
  assertNoParentCycle(ctx, boardId, nextParentId);
  const vx = clampFinite(patch.viewport_x, existing.viewport_x, -COORD_LIMIT, COORD_LIMIT, 'viewport_x');
  const vy = clampFinite(patch.viewport_y, existing.viewport_y, -COORD_LIMIT, COORD_LIMIT, 'viewport_y');
  const vz = clampFinite(patch.viewport_zoom, existing.viewport_zoom, MIN_ZOOM, MAX_ZOOM, 'viewport_zoom');
  ctx.stmt(
      `UPDATE whiteboards
       SET title = ?, parent_id = ?, viewport_x = ?, viewport_y = ?, viewport_zoom = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(nextTitle, nextParentId, vx, vy, vz, Date.now(), boardId);
  return assertBoardExists(ctx, boardId);
}

export function deleteWhiteboard(ctx: StoreContext, boardId: string): { deleted: boolean; id: string } {
  const existing = assertBoardExists(ctx, boardId);
  const now = Date.now();
  ctx.db.exec('BEGIN');
  try {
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
    ctx.db.exec('COMMIT');
  } catch (err) {
    ctx.db.exec('ROLLBACK');
    throw err;
  }
  return { deleted: true, id: boardId };
}

export function applyWhiteboardBatch(
  ctx: StoreContext,
  boardId: string,
  batch: WhiteboardBatchRequest,
): WhiteboardDetail {
  assertBoardExists(ctx, boardId);
  const upsertItems = batch.upsert_items ?? [];
  const deleteItemIds = batch.delete_item_ids ?? [];
  const upsertSections = batch.upsert_sections ?? [];
  const deleteSectionIds = batch.delete_section_ids ?? [];
  const upsertEdges = batch.upsert_edges ?? [];
  const deleteEdgeIds = batch.delete_edge_ids ?? [];
  const totalOps =
    upsertItems.length +
    deleteItemIds.length +
    upsertSections.length +
    deleteSectionIds.length +
    upsertEdges.length +
    deleteEdgeIds.length;
  if (totalOps > MAX_BATCH_OPS) {
    throw new ValidationError(`单次白板批量操作上限为 ${MAX_BATCH_OPS} 项`);
  }

  const now = Date.now();
  ctx.db.exec('BEGIN');
  try {
    const upsertItemStmt = ctx.stmt(`
      INSERT INTO whiteboard_items (id, board_id, kind, ref_id, x, y, width, height, color, content, z_index, collapsed, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        ref_id = excluded.ref_id,
        x = excluded.x,
        y = excluded.y,
        width = excluded.width,
        height = excluded.height,
        color = excluded.color,
        content = excluded.content,
        z_index = excluded.z_index,
        collapsed = excluded.collapsed,
        updated_at = excluded.updated_at
      WHERE whiteboard_items.board_id = excluded.board_id
    `);

    for (const raw of upsertItems) {
      const id = raw.id && raw.id.trim() ? raw.id.trim().slice(0, 80) : uid('wbi');
      const kind = normalizeKind(raw.kind);
      const refId = raw.ref_id ? String(raw.ref_id).trim().slice(0, 120) : null;
      const x = clampFinite(raw.x, 0, -COORD_LIMIT, COORD_LIMIT, 'item.x');
      const y = clampFinite(raw.y, 0, -COORD_LIMIT, COORD_LIMIT, 'item.y');
      const width = clampFinite(raw.width, 280, 140, 1200, 'item.width');
      const height = clampFinite(raw.height, 180, 72, 1200, 'item.height');
      const color = normalizeColor(raw.color);
      const content = String(raw.content ?? '').slice(0, 20_000);
      const zIndex = Math.trunc(clampFinite(raw.z_index, 0, -1000, 100_000, 'item.z_index'));
      const collapsed = raw.collapsed ? 1 : 0;
      upsertItemStmt.run(id, boardId, kind, refId, x, y, width, height, color, content, zIndex, collapsed, now, now);
    }

    if (deleteItemIds.length > 0) {
      const delItem = ctx.stmt('DELETE FROM whiteboard_items WHERE id = ? AND board_id = ?');
      const delOrphanEdges = ctx.stmt(
        'DELETE FROM whiteboard_edges WHERE board_id = ? AND (source_item_id = ? OR target_item_id = ?)',
      );
      for (const id of deleteItemIds) {
        if (typeof id === 'string' && id.trim()) {
          const cleanId = id.trim();
          delItem.run(cleanId, boardId);
          delOrphanEdges.run(boardId, cleanId, cleanId);
        }
      }
    }

    const upsertSecStmt = ctx.stmt(`
      INSERT INTO whiteboard_sections (id, board_id, title, x, y, width, height, color, z_index, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        x = excluded.x,
        y = excluded.y,
        width = excluded.width,
        height = excluded.height,
        color = excluded.color,
        z_index = excluded.z_index,
        updated_at = excluded.updated_at
      WHERE whiteboard_sections.board_id = excluded.board_id
    `);
    for (const raw of upsertSections) {
      const id = raw.id && raw.id.trim() ? raw.id.trim().slice(0, 80) : uid('wbs');
      const title = String(raw.title ?? '未命名分组').trim().slice(0, 120) || '未命名分组';
      const x = clampFinite(raw.x, 0, -COORD_LIMIT, COORD_LIMIT, 'section.x');
      const y = clampFinite(raw.y, 0, -COORD_LIMIT, COORD_LIMIT, 'section.y');
      const width = clampFinite(raw.width, 420, 180, 16_000, 'section.width');
      const height = clampFinite(raw.height, 320, 140, 16_000, 'section.height');
      const color = normalizeColor(raw.color, 'blue');
      const zIndex = Math.trunc(clampFinite(raw.z_index, 0, -1000, 100_000, 'section.z_index'));
      upsertSecStmt.run(id, boardId, title, x, y, width, height, color, zIndex, now, now);
    }

    if (deleteSectionIds.length > 0) {
      const delSec = ctx.stmt('DELETE FROM whiteboard_sections WHERE id = ? AND board_id = ?');
      for (const id of deleteSectionIds) {
        if (typeof id === 'string' && id.trim()) delSec.run(id.trim(), boardId);
      }
    }

    const validItemIds = new Set(
      (
        ctx.stmt('SELECT id FROM whiteboard_items WHERE board_id = ?')
          .all(boardId) as unknown as Array<{ id: string }>
      ).map((r) => String(r.id)),
    );

    const upsertEdgeStmt = ctx.stmt(`
      INSERT INTO whiteboard_edges (id, board_id, source_item_id, target_item_id, source_anchor, target_anchor, label, color, style, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        source_item_id = excluded.source_item_id,
        target_item_id = excluded.target_item_id,
        source_anchor = excluded.source_anchor,
        target_anchor = excluded.target_anchor,
        label = excluded.label,
        color = excluded.color,
        style = excluded.style,
        updated_at = excluded.updated_at
      WHERE whiteboard_edges.board_id = excluded.board_id
    `);
    for (const raw of upsertEdges) {
      const src = String(raw.source_item_id ?? '').trim();
      const dst = String(raw.target_item_id ?? '').trim();
      if (!src || !dst || src === dst) {
        throw new ValidationError('连线起止节点必须不同且非空');
      }
      if (!validItemIds.has(src) || !validItemIds.has(dst)) {
        throw new ValidationError('连线引用了不存在于当前白板的节点');
      }
      const id = raw.id && raw.id.trim() ? raw.id.trim().slice(0, 80) : uid('wbe');
      const label = String(raw.label ?? '').trim().slice(0, 120);
      upsertEdgeStmt.run(
        id,
        boardId,
        src,
        dst,
        normalizeAnchor(raw.source_anchor),
        normalizeAnchor(raw.target_anchor),
        label,
        normalizeColor(raw.color),
        normalizeStyle(raw.style),
        now,
        now,
      );
    }

    if (deleteEdgeIds.length > 0) {
      const delEdge = ctx.stmt('DELETE FROM whiteboard_edges WHERE id = ? AND board_id = ?');
      for (const id of deleteEdgeIds) {
        if (typeof id === 'string' && id.trim()) delEdge.run(id.trim(), boardId);
      }
    }

    if (batch.viewport) {
      const vx = clampFinite(batch.viewport.x, 0, -COORD_LIMIT, COORD_LIMIT, 'viewport.x');
      const vy = clampFinite(batch.viewport.y, 0, -COORD_LIMIT, COORD_LIMIT, 'viewport.y');
      const vz = clampFinite(batch.viewport.zoom, 1, MIN_ZOOM, MAX_ZOOM, 'viewport.zoom');
      ctx.stmt('UPDATE whiteboards SET viewport_x = ?, viewport_y = ?, viewport_zoom = ?, updated_at = ? WHERE id = ?')
        .run(vx, vy, vz, now, boardId);
    } else {
      ctx.stmt('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, boardId);
    }

    ctx.db.exec('COMMIT');
  } catch (err) {
    ctx.db.exec('ROLLBACK');
    throw err;
  }
  return getWhiteboard(ctx, boardId);
}

export function listWhiteboardsForRef(
  ctx: StoreContext,
  kind: WhiteboardItemKind,
  refId: string,
): { boards: WhiteboardRefSummary[] } {
  const cleanKind = normalizeKind(kind);
  const cleanRef = refId.trim();
  if (!cleanRef) return { boards: [] };
  const rows = ctx.stmt(
      `SELECT DISTINCT w.id AS board_id, w.title AS board_title, i.id AS item_id, i.kind AS kind
       FROM whiteboard_items i
       INNER JOIN whiteboards w ON w.id = i.board_id
       WHERE i.kind = ? AND i.ref_id = ?
       ORDER BY w.updated_at DESC`,
    )
    .all(cleanKind, cleanRef) as unknown as Array<{
    board_id: string;
    board_title: string;
    item_id: string;
    kind: string;
  }>;
  return {
    boards: rows.map((r) => ({
      board_id: String(r.board_id),
      board_title: String(r.board_title),
      item_id: String(r.item_id),
      kind: (KIND_SET.has(r.kind) ? r.kind : cleanKind) as WhiteboardItemKind,
    })),
  };
}
