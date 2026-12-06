/**
 * Lossless Roam Research JSON & Markdown Bundle Export (Wave H5–H6 / R4)
 *
 * Preserves [[links]], ((uid)) block references, #tags, nested outliner hierarchy,
 * and spatial whiteboard coordinates (x, y, width, height, sections, edges).
 */

import { parseMarkdownToOutliner, serializeOutlinerToMarkdown } from '../../shared/outliner.ts';
import type { OutlinerNode } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { sanitizeVaultSegment } from './vaultSync.ts';
import { createZipArchive, type ZipWriteEntry } from './zipArchive.ts';

export interface RoamBlockNode {
  uid: string;
  string: string;
  'create-time': number;
  'edit-time': number;
  children?: RoamBlockNode[];
}

export interface RoamPageExport {
  title: string;
  uid: string;
  kind: 'topic' | 'note' | 'whiteboard';
  tags: string[];
  'create-time': number;
  'edit-time': number;
  children: RoamBlockNode[];
}

export interface WhiteboardCoordExport {
  id: string;
  title: string;
  parent_id: string | null;
  viewport: { x: number; y: number; zoom: number };
  items: Array<{
    id: string; kind: string; ref_id: string | null;
    x: number; y: number; width: number; height: number;
    color: string; content: string; z_index: number;
  }>;
  sections: Array<{
    id: string; title: string; x: number; y: number;
    width: number; height: number; color: string; z_index: number;
  }>;
  edges: Array<{
    id: string; source_item_id: string; target_item_id: string;
    label: string; color: string; style: string;
  }>;
}

export interface RoamJsonExportPayload {
  format: 'lectio-roam-json';
  version: 1;
  exported_at: string;
  pages: RoamPageExport[];
  whiteboards: WhiteboardCoordExport[];
}

interface DocRow { id: string; title: string; body: string; tags?: string; created_at: number; updated_at: number }
interface OutlinerRow {
  id: string; doc_id: string; parent_id: string | null; ord: number;
  text: string; collapsed: number; portal_target_id: string | null; aliases: string; updated_at: number;
}
interface BoardRow {
  id: string; title: string; parent_id: string | null;
  viewport_x: number; viewport_y: number; viewport_zoom: number; created_at: number; updated_at: number;
}
interface BoardItemRow {
  id: string; board_id: string; kind: string; ref_id: string | null;
  x: number; y: number; width: number; height: number; color: string; content: string; z_index: number;
}
interface BoardSecRow {
  id: string; board_id: string; title: string; x: number; y: number;
  width: number; height: number; color: string; z_index: number;
}
interface BoardEdgeRow {
  id: string; board_id: string; source_item_id: string; target_item_id: string;
  label: string; color: string; style: string;
}

function parseTagsCsv(raw?: string): string[] {
  return (raw ?? '').split(/[\s,]+/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
}

function buildRoamTree(nodes: readonly OutlinerNode[], fallbackTs: number): RoamBlockNode[] {
  const byParent = new Map<string | null, OutlinerNode[]>();
  for (const n of nodes) {
    const key = n.parent_id ?? null;
    const list = byParent.get(key);
    if (list) list.push(n);
    else byParent.set(key, [n]);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.ord - b.ord);

  const visited = new Set<string>();
  const convert = (parentId: string | null): RoamBlockNode[] => {
    const out: RoamBlockNode[] = [];
    for (const item of byParent.get(parentId) ?? []) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      const kids = convert(item.id);
      const ts = item.updated_at || fallbackTs;
      const entry: RoamBlockNode = { uid: item.id, string: item.text, 'create-time': ts, 'edit-time': ts };
      if (kids.length > 0) entry.children = kids;
      out.push(entry);
    }
    return out;
  };
  return convert(null);
}

function loadExportData(ctx: StoreContext) {
  const topics = ctx
    .stmt('SELECT id, title, body, created_at, updated_at FROM topics ORDER BY updated_at DESC')
    .all() as unknown as DocRow[];
  const notes = ctx
    .stmt('SELECT id, title, body, tags, created_at, updated_at FROM notes ORDER BY updated_at DESC')
    .all() as unknown as DocRow[];
  const rawBlocks = ctx
    .stmt('SELECT id, doc_id, parent_id, ord, text, collapsed, portal_target_id, aliases, updated_at FROM outliner_blocks ORDER BY doc_id, ord')
    .all() as unknown as OutlinerRow[];

  const blocksByDoc = new Map<string, OutlinerNode[]>();
  for (const r of rawBlocks) {
    const node: OutlinerNode = {
      id: r.id, doc_id: r.doc_id, parent_id: r.parent_id, ord: r.ord, text: r.text,
      collapsed: Boolean(r.collapsed), portal_target_id: r.portal_target_id,
      aliases: r.aliases ? r.aliases.split(',').filter(Boolean) : [], updated_at: r.updated_at,
    };
    const arr = blocksByDoc.get(r.doc_id);
    if (arr) arr.push(node);
    else blocksByDoc.set(r.doc_id, [node]);
  }

  const boards = ctx
    .stmt('SELECT id, title, parent_id, viewport_x, viewport_y, viewport_zoom, created_at, updated_at FROM whiteboards ORDER BY updated_at DESC')
    .all() as unknown as BoardRow[];
  const items = ctx
    .stmt('SELECT id, board_id, kind, ref_id, x, y, width, height, color, content, z_index FROM whiteboard_items ORDER BY z_index ASC, created_at ASC')
    .all() as unknown as BoardItemRow[];
  const sections = ctx
    .stmt('SELECT id, board_id, title, x, y, width, height, color, z_index FROM whiteboard_sections ORDER BY z_index ASC, created_at ASC')
    .all() as unknown as BoardSecRow[];
  const edges = ctx
    .stmt('SELECT id, board_id, source_item_id, target_item_id, label, color, style FROM whiteboard_edges ORDER BY created_at ASC')
    .all() as unknown as BoardEdgeRow[];

  const whiteboards: WhiteboardCoordExport[] = boards.map((b) => ({
    id: b.id, title: b.title, parent_id: b.parent_id,
    viewport: { x: b.viewport_x, y: b.viewport_y, zoom: b.viewport_zoom },
    items: items.filter((it) => it.board_id === b.id).map(({ board_id: _b, ...rest }) => rest),
    sections: sections.filter((s) => s.board_id === b.id).map(({ board_id: _b, ...rest }) => rest),
    edges: edges.filter((e) => e.board_id === b.id).map(({ board_id: _b, ...rest }) => rest),
  }));

  return { topics, notes, blocksByDoc, whiteboards, boards };
}

export function exportRoamJson(ctx: StoreContext): RoamJsonExportPayload {
  const { topics, notes, blocksByDoc, whiteboards, boards } = loadExportData(ctx);
  const pages: RoamPageExport[] = [];

  for (const t of topics) {
    const blocks = blocksByDoc.get(t.id) ?? parseMarkdownToOutliner(t.id, t.body);
    pages.push({
      title: t.title, uid: t.id, kind: 'topic', tags: [],
      'create-time': t.created_at, 'edit-time': t.updated_at,
      children: buildRoamTree(blocks, t.updated_at),
    });
  }

  for (const n of notes) {
    const blocks = blocksByDoc.get(n.id) ?? parseMarkdownToOutliner(n.id, n.body);
    pages.push({
      title: n.title, uid: n.id, kind: 'note', tags: parseTagsCsv(n.tags),
      'create-time': n.created_at, 'edit-time': n.updated_at,
      children: buildRoamTree(blocks, n.updated_at),
    });
  }

  const boardMetaById = new Map(boards.map((b) => [b.id, b]));
  for (const wb of whiteboards) {
    const meta = boardMetaById.get(wb.id);
    const ts = meta?.updated_at ?? Date.now();
    pages.push({
      title: `whiteboard/${wb.title}`, uid: wb.id, kind: 'whiteboard', tags: ['whiteboard'],
      'create-time': meta?.created_at ?? ts, 'edit-time': ts,
      children: wb.items.map((it) => ({
        uid: it.id,
        string: `[${it.kind}] (${Math.round(it.x)}, ${Math.round(it.y)}, ${Math.round(it.width)}x${Math.round(it.height)})${it.ref_id ? ` ref:: ${it.ref_id}` : ''}${it.content ? ` ${it.content}` : ''}`,
        'create-time': ts,
        'edit-time': ts,
      })),
    });
  }

  return { format: 'lectio-roam-json', version: 1, exported_at: new Date().toISOString(), pages, whiteboards };
}

export function exportMarkdownBundleZip(ctx: StoreContext): Buffer {
  const { topics, notes, blocksByDoc, whiteboards } = loadExportData(ctx);
  const entries: ZipWriteEntry[] = [
    {
      path: 'README.md',
      data: [
        '# Lectio Markdown Knowledge Bundle',
        '',
        `- Exported: ${new Date().toISOString()}`,
        `- Topics: ${topics.length}`,
        `- Notes: ${notes.length}`,
        `- Whiteboards: ${whiteboards.length}`,
        '',
        'All `[[links]]`, `((uid))` block references, `#tags`, and whiteboard spatial coordinates are preserved losslessly.',
        '',
      ].join('\n'),
    },
  ];

  for (const t of topics) {
    const slug = sanitizeVaultSegment(t.title, 'topic').slice(0, 48);
    const blocks = blocksByDoc.get(t.id);
    const body = blocks && blocks.length > 0 ? serializeOutlinerToMarkdown(blocks) : t.body;
    entries.push({
      path: `topics/${slug}--${t.id}.md`,
      data: `---\nid: ${t.id}\nkind: topic\ntitle: ${JSON.stringify(t.title)}\nupdated_at: ${t.updated_at}\n---\n\n# ${t.title}\n\n${body}\n`,
    });
  }

  for (const n of notes) {
    const slug = sanitizeVaultSegment(n.title, 'note').slice(0, 48);
    const tags = parseTagsCsv(n.tags);
    const blocks = blocksByDoc.get(n.id);
    const body = blocks && blocks.length > 0 ? serializeOutlinerToMarkdown(blocks) : n.body;
    entries.push({
      path: `notes/${slug}--${n.id}.md`,
      data: `---\nid: ${n.id}\nkind: note\ntitle: ${JSON.stringify(n.title)}\ntags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]\nupdated_at: ${n.updated_at}\n---\n\n# ${n.title}\n\n${body}\n`,
    });
  }

  for (const wb of whiteboards) {
    const slug = sanitizeVaultSegment(wb.title, 'whiteboard').slice(0, 48);
    entries.push({
      path: `whiteboards/${slug}--${wb.id}.md`,
      data: `---\nid: ${wb.id}\nkind: whiteboard\ntitle: ${JSON.stringify(wb.title)}\nviewport_x: ${wb.viewport.x}\nviewport_y: ${wb.viewport.y}\nviewport_zoom: ${wb.viewport.zoom}\n---\n\n# ${wb.title}\n\n\`\`\`json\n${JSON.stringify(wb, null, 2)}\n\`\`\`\n`,
    });
  }

  entries.push({ path: 'whiteboards/whiteboards.json', data: JSON.stringify(whiteboards, null, 2) });
  return createZipArchive(entries);
}
