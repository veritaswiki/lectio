/**
 * Lectio Wave H2 — Infinite Spatial Whiteboard Contracts
 *
 * Strictly 4 orthogonal SQLite tables (`whiteboards`, `whiteboard_items`,
 * `whiteboard_sections`, `whiteboard_edges`) reusing existing `AtomicNote`,
 * `Extract`, and `Topic` entities via `kind` + `ref_id`.
 */

export const WHITEBOARD_COLORS = [
  'default',
  'yellow',
  'red',
  'blue',
  'green',
  'orange',
  'purple',
  'grey',
] as const;

export type WhiteboardColor = (typeof WHITEBOARD_COLORS)[number];

export const WHITEBOARD_ITEM_KINDS = [
  'card',
  'extract',
  'topic',
  'media',
  'text',
  'subboard',
] as const;

export type WhiteboardItemKind = (typeof WHITEBOARD_ITEM_KINDS)[number];

export const WHITEBOARD_ANCHORS = ['auto', 'top', 'right', 'bottom', 'left'] as const;
export type WhiteboardAnchor = (typeof WHITEBOARD_ANCHORS)[number];

export const WHITEBOARD_EDGE_STYLES = ['solid', 'dashed'] as const;
export type WhiteboardEdgeStyle = (typeof WHITEBOARD_EDGE_STYLES)[number];

export interface WhiteboardViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface WhiteboardSummary {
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

export interface WhiteboardItem {
  id: string;
  board_id: string;
  kind: WhiteboardItemKind;
  ref_id: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  color: WhiteboardColor;
  content: string;
  z_index: number;
  collapsed: boolean;
  created_at: number;
  updated_at: number;
}

export interface WhiteboardSection {
  id: string;
  board_id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: WhiteboardColor;
  z_index: number;
  created_at: number;
  updated_at: number;
}

export interface WhiteboardEdge {
  id: string;
  board_id: string;
  source_item_id: string;
  target_item_id: string;
  source_anchor: WhiteboardAnchor;
  target_anchor: WhiteboardAnchor;
  label: string;
  color: WhiteboardColor;
  style: WhiteboardEdgeStyle;
  created_at: number;
  updated_at: number;
}

export interface WhiteboardDetail {
  board: WhiteboardSummary;
  items: WhiteboardItem[];
  sections: WhiteboardSection[];
  edges: WhiteboardEdge[];
  children: WhiteboardSummary[];
}

export interface WhiteboardItemUpsert {
  id?: string;
  kind: WhiteboardItemKind;
  ref_id?: string | null;
  x: number;
  y: number;
  width?: number;
  height?: number;
  color?: WhiteboardColor;
  content?: string;
  z_index?: number;
  collapsed?: boolean;
}

export interface WhiteboardSectionUpsert {
  id?: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: WhiteboardColor;
  z_index?: number;
}

export interface WhiteboardEdgeUpsert {
  id?: string;
  source_item_id: string;
  target_item_id: string;
  source_anchor?: WhiteboardAnchor;
  target_anchor?: WhiteboardAnchor;
  label?: string;
  color?: WhiteboardColor;
  style?: WhiteboardEdgeStyle;
}

export interface WhiteboardBatchRequest {
  upsert_items?: WhiteboardItemUpsert[];
  delete_item_ids?: string[];
  upsert_sections?: WhiteboardSectionUpsert[];
  delete_section_ids?: string[];
  upsert_edges?: WhiteboardEdgeUpsert[];
  delete_edge_ids?: string[];
  viewport?: WhiteboardViewport;
}

export interface WhiteboardRefSummary {
  board_id: string;
  board_title: string;
  item_id: string;
  kind: WhiteboardItemKind;
}
