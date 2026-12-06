import {
  detectEmbedCycle,
  parseBlockRefs,
  type EmbedCycleResult,
} from '../../shared/blockRefs.ts';
import { serializeOutlinerToMarkdown } from '../../shared/outliner.ts';
import type {
  BlockRefEntry,
  BlockRefsSummary,
  BlockRefType,
  OutlinerNode,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { NotFoundError } from '../errors.ts';
import { updateNote } from './notesService.ts';

export interface OutlinerBlockRow {
  id: string;
  doc_id: string;
  parent_id: string | null;
  ord: number;
  text: string;
  collapsed: number;
  portal_target_id: string | null;
  aliases: string;
  updated_at: number;
}

export interface IncomingRefRow {
  source_block_id: string;
  source_doc_id: string;
  source_text: string;
  target_block_id: string;
  ref_type: string;
  created_at: number;
  updated_at: number;
}

interface OutgoingRefRow {
  target_block_id: string;
  ref_type: string;
  target_text: string | null;
  target_doc_id: string | null;
}

interface DocTitleRow {
  id: string;
  title: string;
}

export function mapOutlinerBlockRow(r: OutlinerBlockRow): OutlinerNode {
  return {
    id: String(r.id),
    doc_id: String(r.doc_id),
    parent_id: r.parent_id ? String(r.parent_id) : null,
    ord: Number(r.ord ?? 0),
    text: String(r.text ?? ''),
    collapsed: Boolean(r.collapsed),
    portal_target_id: r.portal_target_id ? String(r.portal_target_id) : null,
    aliases: String(r.aliases ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    updated_at: Number(r.updated_at),
  };
}

export function buildOutlinerDocMetaMap(
  ctx: StoreContext,
): Map<string, { title: string; kind: 'note' | 'topic' }> {
  const map = new Map<string, { title: string; kind: 'note' | 'topic' }>();
  for (const t of ctx.queryAll<DocTitleRow>('SELECT id, title FROM topics')) {
    map.set(String(t.id), { title: String(t.title), kind: 'topic' });
  }
  for (const n of ctx.queryAll<DocTitleRow>('SELECT id, title FROM notes')) {
    map.set(String(n.id), { title: String(n.title), kind: 'note' });
  }
  return map;
}

/**
 * Atomically refresh `block_refs` rows for all blocks belonging to `docId`.
 * Must be invoked inside the same transaction as `outliner_blocks` persistence.
 */
export function syncBlockRefsForDoc(
  ctx: StoreContext,
  docId: string,
  nodes: readonly OutlinerNode[],
  now: number,
): void {
  ctx.stmt(
    'DELETE FROM block_refs WHERE source_block_id IN (SELECT id FROM outliner_blocks WHERE doc_id = ?)',
  ).run(docId);

  if (nodes.length === 0) return;

  const existsStmt = ctx.stmt('SELECT 1 AS ok FROM outliner_blocks WHERE id = ?');
  const insertStmt = ctx.stmt(
    `INSERT OR IGNORE INTO block_refs (source_block_id, target_block_id, ref_type, created_at)
     VALUES (?, ?, ?, ?)`,
  );

  for (const node of nodes) {
    const tokens = parseBlockRefs(node.text);
    const seen = new Set<string>();
    for (const tok of tokens) {
      const key = `${tok.targetId}:${tok.refType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (existsStmt.get(tok.targetId)) {
        insertStmt.run(node.id, tok.targetId, tok.refType, now);
      }
    }
    if (node.portal_target_id) {
      const key = `${node.portal_target_id}:ref`;
      if (!seen.has(key) && existsStmt.get(node.portal_target_id)) {
        insertStmt.run(node.id, node.portal_target_id, 'ref', now);
      }
    }
  }
}

/**
 * Fail-closed cycle check backed by `block_refs` (ref_type = 'embed').
 */
export function checkBlockEmbedCycle(
  ctx: StoreContext,
  sourceBlockId: string,
  targetBlockId: string,
): EmbedCycleResult {
  const stmt = ctx.stmt(
    "SELECT target_block_id FROM block_refs WHERE source_block_id = ? AND ref_type = 'embed'",
  );
  return detectEmbedCycle(sourceBlockId, targetBlockId, (blockId) => {
    const rows = stmt.all(blockId) as Array<{ target_block_id: string }>;
    return rows.map((r) => String(r.target_block_id));
  });
}

/**
 * Return incoming & outgoing block references for a single block (`GET /api/outliner/block/:id/refs`).
 */
export function getBlockRefs(ctx: StoreContext, blockId: string): BlockRefsSummary {
  const docMeta = buildOutlinerDocMetaMap(ctx);
  const incomingRows = ctx.queryAll<IncomingRefRow>(
    `SELECT r.source_block_id, b.doc_id AS source_doc_id, b.text AS source_text,
            r.target_block_id, r.ref_type, r.created_at, b.updated_at
     FROM block_refs r
     JOIN outliner_blocks b ON b.id = r.source_block_id
     WHERE r.target_block_id = ?
     ORDER BY r.created_at DESC`,
    blockId,
  );
  const outgoingRows = ctx.queryAll<OutgoingRefRow>(
    `SELECT r.target_block_id, r.ref_type, b.text AS target_text, b.doc_id AS target_doc_id
     FROM block_refs r
     LEFT JOIN outliner_blocks b ON b.id = r.target_block_id
     WHERE r.source_block_id = ?
     ORDER BY r.created_at ASC`,
    blockId,
  );

  let refCount = 0;
  let embedCount = 0;
  const incoming: BlockRefEntry[] = incomingRows.map((row) => {
    const refType: BlockRefType = row.ref_type === 'embed' ? 'embed' : 'ref';
    if (refType === 'embed') embedCount += 1;
    else refCount += 1;
    const meta = docMeta.get(String(row.source_doc_id));
    return {
      source_block_id: String(row.source_block_id),
      source_doc_id: String(row.source_doc_id),
      source_doc_title: meta?.title ?? String(row.source_doc_id),
      source_doc_kind: meta?.kind ?? 'note',
      source_text: String(row.source_text ?? ''),
      target_block_id: String(row.target_block_id),
      ref_type: refType,
      created_at: Number(row.created_at),
    };
  });

  return {
    block_id: blockId,
    ref_count: refCount,
    embed_count: embedCount,
    total_count: incoming.length,
    incoming,
    outgoing: outgoingRows.map((r) => ({
      target_block_id: String(r.target_block_id),
      ref_type: r.ref_type === 'embed' ? 'embed' : 'ref',
      target_text: r.target_text == null ? null : String(r.target_text),
      target_doc_id: r.target_doc_id == null ? null : String(r.target_doc_id),
    })),
  };
}

/**
 * Return `{ [blockId]: incomingRefCount }` for all referenced blocks in `docId`.
 */
export function getBlockRefCountsForDoc(ctx: StoreContext, docId: string): Record<string, number> {
  const rows = ctx.queryAll<{ target_block_id: string; cnt: number }>(
    `SELECT r.target_block_id, COUNT(*) AS cnt
     FROM block_refs r
     JOIN outliner_blocks b ON b.id = r.target_block_id
     WHERE b.doc_id = ?
     GROUP BY r.target_block_id`,
    docId,
  );
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const n = Number(row.cnt ?? 0);
    if (n > 0) counts[String(row.target_block_id)] = n;
  }
  return counts;
}

/**
 * Update a single block's text in-place (used for live embed editing & inline linked-ref editing).
 */
export async function updateOutlinerBlockText(
  ctx: StoreContext,
  blockId: string,
  text: string,
): Promise<OutlinerNode> {
  const existing = ctx.queryGet<OutlinerBlockRow>(
    'SELECT * FROM outliner_blocks WHERE id = ?',
    blockId,
  );
  if (!existing) throw new NotFoundError(`Outliner block not found: ${blockId}`);

  const now = Date.now();
  const docId = String(existing.doc_id);
  ctx.inTransaction(() => {
    ctx.stmt('UPDATE outliner_blocks SET text = ?, updated_at = ? WHERE id = ?').run(
      text,
      now,
      blockId,
    );
    const docRows = ctx
      .queryAll<OutlinerBlockRow>('SELECT * FROM outliner_blocks WHERE doc_id = ? ORDER BY ord ASC', docId)
      .map(mapOutlinerBlockRow);
    syncBlockRefsForDoc(ctx, docId, docRows, now);
  });

  const allDocNodes = ctx
    .queryAll<OutlinerBlockRow>('SELECT * FROM outliner_blocks WHERE doc_id = ? ORDER BY ord ASC', docId)
    .map(mapOutlinerBlockRow);
  const note = ctx.queryGet<{ id: string }>('SELECT id FROM notes WHERE id = ?', docId);
  if (note) {
    await updateNote(ctx, docId, {
      body: serializeOutlinerToMarkdown(allDocNodes),
      reason: '块引用活编辑同步',
    });
  }

  const updated = ctx.queryGet<OutlinerBlockRow>('SELECT * FROM outliner_blocks WHERE id = ?', blockId)!;
  return mapOutlinerBlockRow(updated);
}
