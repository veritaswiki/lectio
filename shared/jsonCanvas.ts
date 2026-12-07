/**
 * Lectio Layer 2 — JSON Canvas v1.0 Open Format (https://jsoncanvas.org/spec/1.0/)
 * Bidirectional serializer, deserializer, and validator for `WhiteboardDetail`.
 */
import {
  WHITEBOARD_ANCHORS,
  WHITEBOARD_COLORS,
  WHITEBOARD_EDGE_STYLES,
  WHITEBOARD_ITEM_KINDS,
  type WhiteboardAnchor,
  type WhiteboardColor,
  type WhiteboardDetail,
  type WhiteboardEdge,
  type WhiteboardEdgeStyle,
  type WhiteboardItem,
  type WhiteboardItemKind,
  type WhiteboardSection,
  type WhiteboardSummary,
} from './types/whiteboard.ts';

export type JsonCanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type JsonCanvasEnd = 'none' | 'arrow';
export type JsonCanvasBackgroundStyle = 'cover' | 'ratio' | 'repeat';

export interface LectioNodeMeta {
  kind?: WhiteboardItemKind | 'section';
  ref_id?: string | null;
  color?: WhiteboardColor;
  content?: string;
  z_index?: number;
  collapsed?: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface LectioEdgeMeta {
  source_anchor?: WhiteboardAnchor;
  target_anchor?: WhiteboardAnchor;
  color?: WhiteboardColor;
  style?: WhiteboardEdgeStyle;
  created_at?: number;
  updated_at?: number;
}

export interface LectioCanvasBoardMeta {
  version: 1;
  board: { id: string; title: string; parent_id: string | null; viewport_x: number; viewport_y: number; viewport_zoom: number; created_at: number; updated_at: number };
  children?: WhiteboardSummary[];
}

interface JsonCanvasNodeBase { id: string; x: number; y: number; width: number; height: number; color?: string; lectio?: LectioNodeMeta; }

export interface JsonCanvasTextNode extends JsonCanvasNodeBase { type: 'text'; text: string; }
export interface JsonCanvasFileNode extends JsonCanvasNodeBase { type: 'file'; file: string; subpath?: string; }
export interface JsonCanvasLinkNode extends JsonCanvasNodeBase { type: 'link'; url: string; }
export interface JsonCanvasGroupNode extends JsonCanvasNodeBase {
  type: 'group';
  label?: string;
  background?: string;
  backgroundStyle?: JsonCanvasBackgroundStyle;
}

export type JsonCanvasNode = JsonCanvasTextNode | JsonCanvasFileNode | JsonCanvasLinkNode | JsonCanvasGroupNode;

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: JsonCanvasSide;
  fromEnd?: JsonCanvasEnd;
  toSide?: JsonCanvasSide;
  toEnd?: JsonCanvasEnd;
  color?: string;
  label?: string;
  lectio?: LectioEdgeMeta;
}

export interface JsonCanvasDocument {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
  lectio?: LectioCanvasBoardMeta;
}

const VALID_SIDES = new Set<string>(['top', 'right', 'bottom', 'left']);
const VALID_ENDS = new Set<string>(['none', 'arrow']);
const VALID_BG_STYLES = new Set<string>(['cover', 'ratio', 'repeat']);
const VALID_NODE_TYPES = new Set<string>(['text', 'file', 'link', 'group']);
const VALID_COLORS = new Set<string>(WHITEBOARD_COLORS);
const VALID_KINDS = new Set<string>(WHITEBOARD_ITEM_KINDS);
const VALID_ANCHORS = new Set<string>(WHITEBOARD_ANCHORS);
const VALID_STYLES = new Set<string>(WHITEBOARD_EDGE_STYLES);
const CANVAS_COLOR_RE = /^(?:[1-6]|#[0-9a-fA-F]{6})$/;

const LECTIO_TO_CANVAS_COLOR: Record<WhiteboardColor, string | undefined> = {
  default: undefined, red: '1', orange: '2', yellow: '3', green: '4', blue: '5', purple: '6', grey: '#8b949e',
};
const CANVAS_TO_LECTIO_COLOR: Record<string, WhiteboardColor> = {
  '1': 'red', '2': 'orange', '3': 'yellow', '4': 'green', '5': 'blue', '6': 'purple', '#8b949e': 'grey',
};

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SCHEME_OR_DRIVE_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00)/i;
const CAS_SHA256_RE = /^cas:\/\/sha256\/[0-9a-f]{64}$/;

function isSafeHttpUrl(raw: string): boolean {
  if (CONTROL_CHAR_RE.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    return true;
  } catch {
    return false;
  }
}

function hasUnsafeCanvasPath(value: string): boolean {
  if (!value || value.startsWith('/') || value.includes('\\')) return true;
  if (CONTROL_CHAR_RE.test(value) || SCHEME_OR_DRIVE_RE.test(value)) return true;
  if (ENCODED_TRAVERSAL_RE.test(value)) return true;
  return value.split('/').some((seg) => seg === '' || seg === '.' || seg === '..');
}

function isSafeCanvasFilePath(raw: string): boolean {
  if (CONTROL_CHAR_RE.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('cas://sha256/')) return CAS_SHA256_RE.test(trimmed);
  if (hasUnsafeCanvasPath(trimmed)) return false;
  try {
    const decoded = decodeURIComponent(trimmed);
    if (decoded !== trimmed && hasUnsafeCanvasPath(decoded)) return false;
  } catch {
  }
  return true;
}

function isSafeMediaContent(raw: string): boolean {
  if (isSafeHttpUrl(raw)) return true;
  const hashIdx = raw.indexOf('#');
  if (hashIdx > 0) {
    const basePath = raw.slice(0, hashIdx);
    const fragment = raw.slice(hashIdx);
    return !CONTROL_CHAR_RE.test(fragment) && isSafeCanvasFilePath(basePath);
  }
  return isSafeCanvasFilePath(raw);
}

function parseChildSummaries(raw: unknown): WhiteboardSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: WhiteboardSummary[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== 'string' || entry.id.trim().length === 0) continue;
    if (typeof entry.title !== 'string') continue;
    out.push({
      id: entry.id,
      title: entry.title,
      parent_id: typeof entry.parent_id === 'string' ? entry.parent_id : null,
      viewport_x: finiteOr(entry.viewport_x, 0),
      viewport_y: finiteOr(entry.viewport_y, 0),
      viewport_zoom: finiteOr(entry.viewport_zoom, 1),
      item_count: Math.trunc(finiteOr(entry.item_count, 0)),
      section_count: Math.trunc(finiteOr(entry.section_count, 0)),
      edge_count: Math.trunc(finiteOr(entry.edge_count, 0)),
      created_at: finiteOr(entry.created_at, 0),
      updated_at: finiteOr(entry.updated_at, 0),
    });
  }
  return out;
}

function fromCanvasColor(color: string | undefined, fallback: WhiteboardColor = 'default'): WhiteboardColor {
  return color ? (CANVAS_TO_LECTIO_COLOR[color.toLowerCase()] ?? fallback) : fallback;
}

function pick<T extends string>(val: unknown, valid: Set<string>, fallback: T): T {
  return typeof val === 'string' && valid.has(val) ? (val as T) : fallback;
}

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

export function validateJsonCanvas(doc: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(doc)) return { ok: false, errors: ['JSON Canvas document must be a plain object'] };
  if (doc.nodes === undefined && doc.edges === undefined) {
    return { ok: false, errors: ['JSON Canvas document must include at least a nodes or edges array'] };
  }
  if (doc.nodes !== undefined && !Array.isArray(doc.nodes)) errors.push('nodes must be an array');
  if (doc.edges !== undefined && !Array.isArray(doc.edges)) errors.push('edges must be an array');
  if (errors.length > 0) return { ok: false, errors };

  const nodes = (doc.nodes as unknown[] | undefined) ?? [];
  const edges = (doc.edges as unknown[] | undefined) ?? [];
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    if (!isRecord(raw)) { errors.push(`nodes[${i}] must be an object`); continue; }
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) errors.push(`nodes[${i}].id must be a non-empty string`);
    else if (nodeIds.has(raw.id)) errors.push(`nodes[${i}].id duplicates "${raw.id}"`);
    else nodeIds.add(raw.id);

    if (typeof raw.type !== 'string' || !VALID_NODE_TYPES.has(raw.type)) errors.push(`nodes[${i}].type invalid`);
    if (typeof raw.x !== 'number' || !Number.isFinite(raw.x)) errors.push(`nodes[${i}].x must be finite`);
    if (typeof raw.y !== 'number' || !Number.isFinite(raw.y)) errors.push(`nodes[${i}].y must be finite`);
    if (typeof raw.width !== 'number' || !Number.isFinite(raw.width) || raw.width <= 0) errors.push(`nodes[${i}].width must be positive`);
    if (typeof raw.height !== 'number' || !Number.isFinite(raw.height) || raw.height <= 0) errors.push(`nodes[${i}].height must be positive`);
    if (raw.color !== undefined && (typeof raw.color !== 'string' || !CANVAS_COLOR_RE.test(raw.color))) errors.push(`nodes[${i}].color invalid`);

    if (raw.type === 'text' && typeof raw.text !== 'string') errors.push(`nodes[${i}].text must be a string`);
    if (raw.type === 'file') {
      if (typeof raw.file !== 'string' || !isSafeCanvasFilePath(raw.file)) errors.push(`nodes[${i}].file must be a safe path`);
      if (raw.subpath !== undefined && (typeof raw.subpath !== 'string' || !raw.subpath.startsWith('#') || CONTROL_CHAR_RE.test(raw.subpath))) errors.push(`nodes[${i}].subpath must start with "#"`);
    }
    if (raw.type === 'link' && (typeof raw.url !== 'string' || !isSafeHttpUrl(raw.url))) {
      errors.push(`nodes[${i}].url must be a valid http(s) URL`);
    }
    if (raw.type === 'group') {
      if (raw.label !== undefined && typeof raw.label !== 'string') errors.push(`nodes[${i}].label must be a string`);
      if (raw.background !== undefined && (typeof raw.background !== 'string' || !isSafeCanvasFilePath(raw.background))) errors.push(`nodes[${i}].background invalid`);
      if (raw.backgroundStyle !== undefined && (typeof raw.backgroundStyle !== 'string' || !VALID_BG_STYLES.has(raw.backgroundStyle))) errors.push(`nodes[${i}].backgroundStyle invalid`);
    }
  }

  for (let i = 0; i < edges.length; i += 1) {
    const raw = edges[i];
    if (!isRecord(raw)) { errors.push(`edges[${i}] must be an object`); continue; }
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) errors.push(`edges[${i}].id must be a non-empty string`);
    else if (edgeIds.has(raw.id)) errors.push(`edges[${i}].id duplicates "${raw.id}"`);
    else edgeIds.add(raw.id);

    if (typeof raw.fromNode !== 'string' || !nodeIds.has(raw.fromNode)) errors.push(`edges[${i}].fromNode missing node`);
    if (typeof raw.toNode !== 'string' || !nodeIds.has(raw.toNode)) errors.push(`edges[${i}].toNode missing node`);
    if (raw.fromSide !== undefined && (typeof raw.fromSide !== 'string' || !VALID_SIDES.has(raw.fromSide))) errors.push(`edges[${i}].fromSide invalid`);
    if (raw.toSide !== undefined && (typeof raw.toSide !== 'string' || !VALID_SIDES.has(raw.toSide))) errors.push(`edges[${i}].toSide invalid`);
    if (raw.fromEnd !== undefined && (typeof raw.fromEnd !== 'string' || !VALID_ENDS.has(raw.fromEnd))) errors.push(`edges[${i}].fromEnd invalid`);
    if (raw.toEnd !== undefined && (typeof raw.toEnd !== 'string' || !VALID_ENDS.has(raw.toEnd))) errors.push(`edges[${i}].toEnd invalid`);
    if (raw.label !== undefined && typeof raw.label !== 'string') errors.push(`edges[${i}].label must be a string`);
    if (raw.color !== undefined && (typeof raw.color !== 'string' || !CANVAS_COLOR_RE.test(raw.color))) errors.push(`edges[${i}].color invalid`);
  }

  return { ok: errors.length === 0, errors };
}

export function whiteboardToJsonCanvas(detail: WhiteboardDetail): JsonCanvasDocument {
  const nodes: JsonCanvasNode[] = [];

  for (const sec of detail.sections) {
    const color = LECTIO_TO_CANVAS_COLOR[sec.color];
    nodes.push({
      id: sec.id,
      type: 'group',
      x: sec.x,
      y: sec.y,
      width: Math.max(1, sec.width),
      height: Math.max(1, sec.height),
      label: sec.title,
      ...(color ? { color } : {}),
      lectio: { kind: 'section', color: sec.color, z_index: sec.z_index, created_at: sec.created_at, updated_at: sec.updated_at },
    });
  }

  for (const item of detail.items) {
    const color = LECTIO_TO_CANVAS_COLOR[item.color];
    const base = {
      id: item.id,
      x: item.x,
      y: item.y,
      width: Math.max(1, item.width),
      height: Math.max(1, item.height),
      ...(color ? { color } : {}),
      lectio: {
        kind: item.kind, ref_id: item.ref_id, color: item.color, content: item.content,
        z_index: item.z_index, collapsed: item.collapsed, created_at: item.created_at, updated_at: item.updated_at,
      },
    };
    if (item.kind === 'media' && isSafeHttpUrl(item.content.trim())) {
      nodes.push({ ...base, type: 'link', url: item.content.trim() });
    } else if (item.kind === 'media' || item.kind === 'subboard') {
      const file =
        item.kind === 'subboard'
          ? `Whiteboards/${item.ref_id ?? item.id}.canvas`
          : (item.ref_id && isSafeCanvasFilePath(item.ref_id)
              ? item.ref_id
              : isSafeCanvasFilePath(item.content) ? item.content.trim() : `assets/${item.id}`);
      nodes.push({ ...base, type: 'file', file });
    } else {
      nodes.push({ ...base, type: 'text', text: item.content });
    }
  }

  const edges: JsonCanvasEdge[] = detail.edges.map((edge) => {
    const color = LECTIO_TO_CANVAS_COLOR[edge.color];
    return {
      id: edge.id,
      fromNode: edge.source_item_id,
      toNode: edge.target_item_id,
      ...(edge.source_anchor !== 'auto' ? { fromSide: edge.source_anchor } : {}),
      ...(edge.target_anchor !== 'auto' ? { toSide: edge.target_anchor } : {}),
      ...(edge.label ? { label: edge.label } : {}),
      ...(color ? { color } : {}),
      lectio: {
        source_anchor: edge.source_anchor, target_anchor: edge.target_anchor, color: edge.color,
        style: edge.style, created_at: edge.created_at, updated_at: edge.updated_at,
      },
    };
  });

  return {
    nodes,
    edges,
    lectio: {
      version: 1,
      board: {
        id: detail.board.id, title: detail.board.title, parent_id: detail.board.parent_id,
        viewport_x: detail.board.viewport_x, viewport_y: detail.board.viewport_y, viewport_zoom: detail.board.viewport_zoom,
        created_at: detail.board.created_at, updated_at: detail.board.updated_at,
      },
      ...(detail.children.length > 0 ? { children: detail.children } : {}),
    },
  };
}

export function jsonCanvasToWhiteboard(doc: unknown, fallbackId = 'wbd_canvas'): WhiteboardDetail {
  const check = validateJsonCanvas(doc);
  if (!check.ok) throw new Error(`Invalid JSON Canvas v1.0 document: ${check.errors.join('; ')}`);

  const canvas = doc as JsonCanvasDocument;
  const metaBoard = isRecord(canvas.lectio) && isRecord(canvas.lectio.board) ? canvas.lectio.board : null;
  const boardId = metaBoard && typeof metaBoard.id === 'string' && metaBoard.id.trim() ? metaBoard.id.trim() : fallbackId;
  const boardTitle = metaBoard && typeof metaBoard.title === 'string' && metaBoard.title.trim() ? metaBoard.title.trim() : boardId;
  const sections: WhiteboardSection[] = [];
  const items: WhiteboardItem[] = [];

  for (const node of canvas.nodes ?? []) {
    const meta = isRecord(node.lectio) ? (node.lectio as LectioNodeMeta) : undefined;
    if (node.type === 'group') {
      sections.push({
        id: node.id, board_id: boardId, title: node.label ?? '', x: node.x, y: node.y,
        width: node.width, height: node.height, color: pick(meta?.color, VALID_COLORS, fromCanvasColor(node.color, 'blue')),
        z_index: Math.trunc(finiteOr(meta?.z_index, 0)), created_at: finiteOr(meta?.created_at, 0), updated_at: finiteOr(meta?.updated_at, 0),
      });
      continue;
    }
    const inferredKind: WhiteboardItemKind =
      node.type === 'text' ? 'text' : node.type === 'link' ? 'media' : node.file.toLowerCase().endsWith('.canvas') ? 'subboard' : 'media';
    const inferredContent =
      node.type === 'text' ? node.text : node.type === 'link' ? node.url : node.subpath ? `${node.file}${node.subpath}` : node.file;
    const resolvedKind = pick(meta?.kind, VALID_KINDS, inferredKind);
    const isPathBoundKind = resolvedKind === 'media' || resolvedKind === 'subboard';
    const fallbackRefId = node.type === 'file' ? node.file : null;
    const rawMetaRefId = meta?.ref_id !== undefined ? (meta.ref_id ? String(meta.ref_id) : null) : undefined;
    const resolvedRefId =
      rawMetaRefId === undefined
        ? fallbackRefId
        : rawMetaRefId === null
          ? null
          : isPathBoundKind && !isSafeCanvasFilePath(rawMetaRefId)
            ? fallbackRefId
            : rawMetaRefId;
    const safeFallbackContent = isPathBoundKind && !isSafeMediaContent(inferredContent) ? '' : inferredContent;
    const resolvedContent =
      typeof meta?.content === 'string'
        ? isPathBoundKind && !isSafeMediaContent(meta.content)
          ? safeFallbackContent
          : meta.content
        : safeFallbackContent;
    items.push({
      id: node.id, board_id: boardId, kind: resolvedKind,
      ref_id: resolvedRefId,
      x: node.x, y: node.y, width: node.width, height: node.height,
      color: pick(meta?.color, VALID_COLORS, fromCanvasColor(node.color, 'default')),
      content: resolvedContent,
      z_index: Math.trunc(finiteOr(meta?.z_index, 0)), collapsed: Boolean(meta?.collapsed),
      created_at: finiteOr(meta?.created_at, 0), updated_at: finiteOr(meta?.updated_at, 0),
    });
  }

  const edges: WhiteboardEdge[] = (canvas.edges ?? []).map((edge) => {
    const meta = isRecord(edge.lectio) ? (edge.lectio as LectioEdgeMeta) : undefined;
    return {
      id: edge.id, board_id: boardId, source_item_id: edge.fromNode, target_item_id: edge.toNode,
      source_anchor: pick(meta?.source_anchor ?? edge.fromSide, VALID_ANCHORS, 'auto'),
      target_anchor: pick(meta?.target_anchor ?? edge.toSide, VALID_ANCHORS, 'auto'),
      label: edge.label ?? '', color: pick(meta?.color, VALID_COLORS, fromCanvasColor(edge.color, 'default')),
      style: pick(meta?.style, VALID_STYLES, 'solid'),
      created_at: finiteOr(meta?.created_at, 0), updated_at: finiteOr(meta?.updated_at, 0),
    };
  });

  const children = isRecord(canvas.lectio) ? parseChildSummaries(canvas.lectio.children) : [];

  return {
    board: {
      id: boardId, title: boardTitle, parent_id: metaBoard && typeof metaBoard.parent_id === 'string' ? metaBoard.parent_id : null,
      viewport_x: finiteOr(metaBoard?.viewport_x, 0), viewport_y: finiteOr(metaBoard?.viewport_y, 0),
      viewport_zoom: finiteOr(metaBoard?.viewport_zoom, 1), item_count: items.length, section_count: sections.length,
      edge_count: edges.length, created_at: finiteOr(metaBoard?.created_at, 0), updated_at: finiteOr(metaBoard?.updated_at, 0),
    },
    items,
    sections,
    edges,
    children,
  };
}
