import {
  WHITEBOARD_ANCHORS,
  WHITEBOARD_COLORS,
  WHITEBOARD_EDGE_STYLES,
  WHITEBOARD_ITEM_KINDS,
  type WhiteboardAnchor,
  type WhiteboardBatchRequest,
  type WhiteboardColor,
  type WhiteboardEdge,
  type WhiteboardEdgeStyle,
  type WhiteboardItem,
  type WhiteboardItemKind,
  type WhiteboardRefSummary,
  type WhiteboardSection,
  type WhiteboardSummary,
} from '../../shared/types.ts';
import { uid } from '../db/rows.ts';
import { ValidationError } from '../errors.ts';

const COLOR_SET = new Set<string>(WHITEBOARD_COLORS);
const KIND_SET = new Set<string>(WHITEBOARD_ITEM_KINDS);
const ANCHOR_SET = new Set<string>(WHITEBOARD_ANCHORS);
const STYLE_SET = new Set<string>(WHITEBOARD_EDGE_STYLES);

export const MAX_BATCH_OPS = 500;
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;
export const COORD_LIMIT = 200_000;

export const BOARD_SELECT_SQL = `
  SELECT
    w.id, w.title, w.parent_id, w.viewport_x, w.viewport_y, w.viewport_zoom, w.created_at, w.updated_at,
    (SELECT COUNT(*) FROM whiteboard_items i WHERE i.board_id = w.id) AS item_count,
    (SELECT COUNT(*) FROM whiteboard_sections s WHERE s.board_id = w.id) AS section_count,
    (SELECT COUNT(*) FROM whiteboard_edges e WHERE e.board_id = w.id) AS edge_count
  FROM whiteboards w
`;

interface BaseRow { id: string; created_at: number; updated_at: number; }
interface GeometryRow extends BaseRow {
  board_id: string; x: number; y: number; width: number; height: number; color: string; z_index: number;
}
export interface BoardRow extends BaseRow {
  title: string; parent_id: string | null; viewport_x: number; viewport_y: number; viewport_zoom: number;
  item_count: number; section_count: number; edge_count: number;
}
export interface ItemRow extends GeometryRow { kind: string; ref_id: string | null; content: string; collapsed: number; }
export interface SectionRow extends GeometryRow { title: string; }
export interface EdgeRow extends BaseRow {
  board_id: string; source_item_id: string; target_item_id: string;
  source_anchor: string; target_anchor: string; label: string; color: string; style: string;
}
export interface RefBoardRow { board_id: string; board_title: string; item_id: string; kind: string; }

type UpsertItemInput = NonNullable<WhiteboardBatchRequest['upsert_items']>[number];
type UpsertSectionInput = NonNullable<WhiteboardBatchRequest['upsert_sections']>[number];
type UpsertEdgeInput = NonNullable<WhiteboardBatchRequest['upsert_edges']>[number];

const numOr = (val: unknown, fallback: number): number => {
  const n = Number(val);
  return Number.isFinite(n) && n !== 0 ? n : fallback;
};
const pickEnum = <T extends string>(set: ReadonlySet<string>, val: unknown, fallback: T): T =>
  typeof val === 'string' && set.has(val) ? (val as T) : fallback;
const toArray = <T>(val: unknown): T[] => (Array.isArray(val) ? (val as T[]) : []);
const cleanIds = (list: unknown[]): string[] =>
  list.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim());

export const resolveEntityId = (rawId: unknown, prefix: string): string =>
  typeof rawId === 'string' && rawId.trim() ? rawId.trim().slice(0, 80) : uid(prefix);

export const normalizeColor = (val: unknown, fallback: WhiteboardColor = 'default'): WhiteboardColor =>
  pickEnum<WhiteboardColor>(COLOR_SET, val, fallback);

export const normalizeAnchor = (val: unknown): WhiteboardAnchor =>
  pickEnum<WhiteboardAnchor>(ANCHOR_SET, val, 'auto');

export const normalizeStyle = (val: unknown): WhiteboardEdgeStyle =>
  pickEnum<WhiteboardEdgeStyle>(STYLE_SET, val, 'solid');

export function clampFinite(val: unknown, fallback: number, min: number, max: number, label: string): number {
  if (val === undefined || val === null) return fallback;
  const n = typeof val === 'boolean' || (typeof val === 'string' && !val.trim()) ? Number.NaN : Number(val);
  if (!Number.isFinite(n)) throw new ValidationError(`${label} 必须是有限数值`);
  return Math.max(min, Math.min(max, n));
}

export function normalizeKind(val: unknown): WhiteboardItemKind {
  if (typeof val === 'string' && KIND_SET.has(val)) return val as WhiteboardItemKind;
  throw new ValidationError(`无效的白板元素类型：${String(val)}`);
}

export function normalizeTitle(val: unknown): string {
  const title = typeof val === 'string' ? val.trim().slice(0, 140) : '';
  if (!title) throw new ValidationError('白板标题不能为空');
  return title;
}

export const normalizeParentId = (val: unknown): string | null =>
  typeof val === 'string' && val.trim() ? val.trim() : null;

export function normalizeViewport(
  input: { x?: unknown; y?: unknown; zoom?: unknown },
  fallback: { x: number; y: number; zoom: number },
  sep: '_' | '.',
): [number, number, number] {
  return [
    clampFinite(input.x, fallback.x, -COORD_LIMIT, COORD_LIMIT, `viewport${sep}x`),
    clampFinite(input.y, fallback.y, -COORD_LIMIT, COORD_LIMIT, `viewport${sep}y`),
    clampFinite(input.zoom, fallback.zoom, MIN_ZOOM, MAX_ZOOM, `viewport${sep}zoom`),
  ];
}

export function parseBatch(batch: WhiteboardBatchRequest) {
  const safe = batch ?? ({} as WhiteboardBatchRequest);
  const upsertItems = toArray<UpsertItemInput>(safe.upsert_items);
  const rawDelItems = toArray<unknown>(safe.delete_item_ids);
  const upsertSections = toArray<UpsertSectionInput>(safe.upsert_sections);
  const rawDelSections = toArray<unknown>(safe.delete_section_ids);
  const upsertEdges = toArray<UpsertEdgeInput>(safe.upsert_edges);
  const rawDelEdges = toArray<unknown>(safe.delete_edge_ids);
  const totalOps =
    upsertItems.length + rawDelItems.length + upsertSections.length +
    rawDelSections.length + upsertEdges.length + rawDelEdges.length;
  if (totalOps > MAX_BATCH_OPS) {
    throw new ValidationError(`单次白板批量操作上限为 ${MAX_BATCH_OPS} 项`);
  }
  return {
    upsertItems,
    deleteItemIds: cleanIds(rawDelItems),
    upsertSections,
    deleteSectionIds: cleanIds(rawDelSections),
    upsertEdges,
    deleteEdgeIds: cleanIds(rawDelEdges),
    viewport: safe.viewport && typeof safe.viewport === 'object' ? safe.viewport : null,
  };
}

function mapGeometry(row: GeometryRow, defaultW: number, defaultH: number, defaultColor: WhiteboardColor) {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    x: numOr(row.x, 0),
    y: numOr(row.y, 0),
    width: numOr(row.width, defaultW),
    height: numOr(row.height, defaultH),
    color: normalizeColor(row.color, defaultColor),
    z_index: numOr(row.z_index, 0),
    created_at: numOr(row.created_at, 0),
    updated_at: numOr(row.updated_at, 0),
  };
}

export function mapBoard(row: BoardRow): WhiteboardSummary {
  return {
    id: String(row.id),
    title: String(row.title),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    viewport_x: numOr(row.viewport_x, 0),
    viewport_y: numOr(row.viewport_y, 0),
    viewport_zoom: clampFinite(row.viewport_zoom, 1, MIN_ZOOM, MAX_ZOOM, 'viewport_zoom'),
    item_count: numOr(row.item_count, 0),
    section_count: numOr(row.section_count, 0),
    edge_count: numOr(row.edge_count, 0),
    created_at: numOr(row.created_at, 0),
    updated_at: numOr(row.updated_at, 0),
  };
}

export function mapItem(row: ItemRow): WhiteboardItem {
  return {
    ...mapGeometry(row, 280, 180, 'default'),
    kind: pickEnum<WhiteboardItemKind>(KIND_SET, row.kind, 'text'),
    ref_id: row.ref_id ? String(row.ref_id) : null,
    content: String(row.content ?? ''),
    collapsed: Boolean(row.collapsed),
  };
}

export function mapSection(row: SectionRow): WhiteboardSection {
  return { ...mapGeometry(row, 420, 320, 'blue'), title: String(row.title ?? '') };
}

export function mapEdge(row: EdgeRow): WhiteboardEdge {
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
    created_at: numOr(row.created_at, 0),
    updated_at: numOr(row.updated_at, 0),
  };
}

export function mapRefBoard(row: RefBoardRow, fallbackKind: WhiteboardItemKind): WhiteboardRefSummary {
  return {
    board_id: String(row.board_id),
    board_title: String(row.board_title),
    item_id: String(row.item_id),
    kind: pickEnum<WhiteboardItemKind>(KIND_SET, row.kind, fallbackKind),
  };
}
