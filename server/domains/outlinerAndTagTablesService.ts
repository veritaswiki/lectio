import {
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
} from '../../shared/outliner.ts';
import type {
  Card,
  OutlinerNode,
  TagSchema,
  TagSchemaColumn,
  TagTableRow,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { safeParseJson, uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { createCardsBatch } from './cardsService.ts';
import { syncBlocks } from './topicsBlocks.ts';
import { updateNote } from './notesService.ts';
import { syncBlockRefsForDoc } from './outlinerBlockRefsService.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  mergeSnapshots,
  softDeleteEntity,
} from './safetyService.ts';

interface OutlinerBlockRow {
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

interface TagSchemaRow {
  id: string;
  tag_name: string;
  description: string;
  columns_json: string;
  row_count: number;
  created_at: number;
  updated_at: number;
}

interface TagTableRowDb {
  id: string;
  schema_id: string;
  entity_id: string | null;
  entity_type: string;
  title: string;
  values_json: string;
  updated_at: number;
}

function mapOutlinerRow(r: OutlinerBlockRow): OutlinerNode {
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

function mapTagSchemaRow(r: TagSchemaRow): TagSchema {
  return {
    id: String(r.id),
    tag_name: String(r.tag_name),
    description: String(r.description ?? ''),
    columns: safeParseJson<TagSchemaColumn[]>(r.columns_json, []),
    row_count: Number(r.row_count ?? 0),
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

function mapTagTableRow(r: TagTableRowDb): TagTableRow {
  return {
    id: String(r.id),
    schema_id: String(r.schema_id),
    entity_id: r.entity_id ? String(r.entity_id) : null,
    entity_type: r.entity_type === 'topic' || r.entity_type === 'note' ? r.entity_type : 'custom',
    title: String(r.title),
    values: safeParseJson<Record<string, string>>(r.values_json, {}),
    updated_at: Number(r.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Infinite Nested Zoomable Outliner & Live Portals
// ---------------------------------------------------------------------------

export function getOutlinerDoc(ctx: StoreContext, docId: string): OutlinerNode[] {
  const existing = ctx.queryAll<OutlinerBlockRow>(
    'SELECT * FROM outliner_blocks WHERE doc_id = ? ORDER BY ord ASC',
    docId,
  );
  const note = ctx.queryGet<{ body: string; updated_at: number }>(
    'SELECT body, updated_at FROM notes WHERE id = ?',
    docId,
  );
  const topic = !note
    ? ctx.queryGet<{ body: string; updated_at: number }>(
        'SELECT body, updated_at FROM topics WHERE id = ?',
        docId,
      )
    : undefined;

  if (existing.length > 0) {
    const maxBlockUpdated = existing.reduce(
      (max, r) => Math.max(max, Number(r.updated_at ?? 0)),
      0,
    );
    const topicStale =
      Boolean(topic) &&
      Number(topic!.updated_at ?? 0) > maxBlockUpdated &&
      String(topic!.body ?? '').trim().length > 0;
    if (!topicStale) {
      return existing.map(mapOutlinerRow);
    }
  }

  // Invariant I5: hydrate directly from canonical Note or Topic markdown
  const sourceBody = note?.body ?? topic?.body ?? '';
  const seeded = parseMarkdownToOutliner(docId, sourceBody);
  if (seeded.length === 0) {
    return [];
  }
  return saveOutlinerDocSync(ctx, docId, seeded);
}

function saveOutlinerDocSync(
  ctx: StoreContext,
  docId: string,
  nodes: OutlinerNode[],
): OutlinerNode[] {
  const now = Date.now();
  const normalized: OutlinerNode[] = nodes.map((n, idx) => ({
    id: (n.id || uid('rem')).trim(),
    doc_id: docId,
    parent_id: n.parent_id ? String(n.parent_id) : null,
    ord: Number.isFinite(n.ord) ? n.ord : idx,
    text: String(n.text ?? ''),
    collapsed: Boolean(n.collapsed),
    portal_target_id: n.portal_target_id ? String(n.portal_target_id) : null,
    aliases: Array.isArray(n.aliases) ? n.aliases.map((a) => String(a).trim()).filter(Boolean) : [],
    updated_at: now,
  }));

  ctx.inTransaction(() => {
    const existingRows = ctx.queryAll<OutlinerBlockRow>(
      'SELECT * FROM outliner_blocks WHERE doc_id = ?',
      docId,
    );
    const existingMap = new Map(existingRows.map((r) => [String(r.id), r]));
    const keepIds = new Set<string>();

    const ins = ctx.stmt(
      `INSERT INTO outliner_blocks (id, doc_id, parent_id, ord, text, collapsed, portal_target_id, aliases, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const upd = ctx.stmt(
      `UPDATE outliner_blocks
       SET parent_id = ?, ord = ?, text = ?, collapsed = ?, portal_target_id = ?, aliases = ?, updated_at = ?
       WHERE id = ? AND doc_id = ?`,
    );

    for (const n of normalized) {
      keepIds.add(n.id);
      const aliasesStr = n.aliases.join(', ');
      const collapsedInt = n.collapsed ? 1 : 0;
      const prev = existingMap.get(n.id);
      if (!prev) {
        ins.run(n.id, docId, n.parent_id, n.ord, n.text, collapsedInt, n.portal_target_id, aliasesStr, now);
      } else if (
        (prev.parent_id ?? null) !== n.parent_id ||
        Number(prev.ord) !== n.ord ||
        String(prev.text) !== n.text ||
        Number(prev.collapsed) !== collapsedInt ||
        (prev.portal_target_id ?? null) !== n.portal_target_id ||
        String(prev.aliases ?? '') !== aliasesStr
      ) {
        upd.run(n.parent_id, n.ord, n.text, collapsedInt, n.portal_target_id, aliasesStr, now, n.id, docId);
      }
    }

    const del = ctx.stmt('DELETE FROM outliner_blocks WHERE id = ? AND doc_id = ?');
    for (const prev of existingRows) {
      if (!keepIds.has(String(prev.id))) {
        del.run(String(prev.id), docId);
      }
    }

    syncBlockRefsForDoc(ctx, docId, normalized, now);
  });
  return normalized;
}

export async function saveOutlinerDoc(
  ctx: StoreContext,
  docId: string,
  nodes: OutlinerNode[],
): Promise<{ nodes: OutlinerNode[]; synced_cards_count: number }> {
  const saved = saveOutlinerDocSync(ctx, docId, nodes);
  const markdown = serializeOutlinerToMarkdown(saved);
  let syncedCardsCount = 0;

  // Sync back to Note body + inline flashcards if docId belongs to a Note
  const note = ctx.queryGet<{ id: string }>('SELECT id FROM notes WHERE id = ?', docId);
  if (note) {
    const res = await updateNote(ctx, docId, { body: markdown, reason: '大纲同步' });
    syncedCardsCount = res.synced_cards.length;
  } else {
    // Invariant I5: keep Topic canonical body + topic_blocks synchronized with outliner edits
    const topic = ctx.queryGet<{ id: string }>('SELECT id FROM topics WHERE id = ?', docId);
    if (topic) {
      const syncNow = saved.reduce((max, n) => Math.max(max, Number(n.updated_at ?? 0)), Date.now());
      ctx.inTransaction(() => {
        ctx.execRun(
          'UPDATE topics SET body = ?, updated_at = ?, last_edited_at = ? WHERE id = ?',
          markdown,
          syncNow,
          syncNow,
          docId,
        );
        syncBlocks(ctx, docId, markdown);
      });
    }
  }
  return { nodes: saved, synced_cards_count: syncedCardsCount };
}

export function getOutlinerBlock(ctx: StoreContext, blockId: string): OutlinerNode | null {
  const row = ctx.queryGet<OutlinerBlockRow>('SELECT * FROM outliner_blocks WHERE id = ?', blockId);
  return row ? mapOutlinerRow(row) : null;
}

export function searchOutlinerBlocks(ctx: StoreContext, query = ''): OutlinerNode[] {
  const q = query.trim();
  const rows = q
    ? ctx.queryAll<OutlinerBlockRow>(
        'SELECT * FROM outliner_blocks WHERE instr(lower(text), lower(?)) > 0 ORDER BY updated_at DESC LIMIT 40',
        q,
      )
    : ctx.queryAll<OutlinerBlockRow>(
        'SELECT * FROM outliner_blocks ORDER BY updated_at DESC LIMIT 40',
      );
  return rows.map(mapOutlinerRow);
}

// ---------------------------------------------------------------------------
// RemNote Tag Property Tables / Schemas
// ---------------------------------------------------------------------------

export function listTagSchemas(ctx: StoreContext): TagSchema[] {
  const rows = ctx.queryAll<TagSchemaRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM tag_rows r WHERE r.schema_id = s.id) AS row_count
     FROM tag_schemas s
     ORDER BY s.updated_at DESC`,
  );
  return rows.map(mapTagSchemaRow);
}

export function createTagSchema(
  ctx: StoreContext,
  input: { tag_name: string; description?: string; columns: TagSchemaColumn[] },
): TagSchema {
  const tagName = input.tag_name.trim().replace(/^#+/, '');
  if (!tagName) throw new ValidationError('标签名不能为空');
  const columns = (Array.isArray(input.columns) ? input.columns : [])
    .map((c, idx) => ({
      key: (c.key || `col_${idx + 1}`).trim(),
      label: (c.label || c.key || `属性 ${idx + 1}`).trim(),
      type: (c.type === 'number' || c.type === 'select' || c.type === 'date' ? c.type : 'text') as TagSchemaColumn['type'],
      is_card_back: Boolean(c.is_card_back),
    }))
    .filter((c) => c.key && c.label);

  if (columns.length === 0) {
    throw new ValidationError('请至少添加一个属性列');
  }

  const now = Date.now();
  const existing = ctx.queryGet<TagSchemaRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM tag_rows r WHERE r.schema_id = s.id) AS row_count
     FROM tag_schemas s WHERE lower(tag_name) = lower(?)`,
    tagName,
  );
  if (existing) {
    ctx.execRun(
      'UPDATE tag_schemas SET description = ?, columns_json = ?, updated_at = ? WHERE id = ?',
      input.description?.trim() ?? existing.description,
      JSON.stringify(columns),
      now,
      existing.id,
    );
    const updated = ctx.queryGet<TagSchemaRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM tag_rows r WHERE r.schema_id = s.id) AS row_count
       FROM tag_schemas s WHERE s.id = ?`,
      existing.id,
    )!;
    return mapTagSchemaRow(updated);
  }

  const id = uid('tgs');
  ctx.execRun(
    `INSERT INTO tag_schemas (id, tag_name, description, columns_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    tagName,
    input.description?.trim() ?? '',
    JSON.stringify(columns),
    now,
    now,
  );
  const created = ctx.queryGet<TagSchemaRow>(
    `SELECT s.*, 0 AS row_count FROM tag_schemas s WHERE s.id = ?`,
    id,
  )!;
  return mapTagSchemaRow(created);
}

export function deleteTagSchema(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<TagSchemaRow>('SELECT * FROM tag_schemas WHERE id = ?', id);
  if (existing) {
    const rows = captureRowsByColumn(ctx, 'tag_rows', 'schema_id', [id]);
    const before = mergeSnapshots(captureSingleTableSnapshot(ctx, 'tag_schemas', [id]), {
      tables: rows.length > 0 ? { tag_rows: rows } : {},
    });
    softDeleteEntity(ctx, {
      entity_type: 'tag_schema',
      entity_id: id,
      title: `#${existing.tag_name}`,
      summary: rows.length > 0 ? `含 ${rows.length} 条记录` : '标签模板',
      label: `删除标签模板「#${existing.tag_name}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM tag_schemas WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM tag_schemas WHERE id = ?', id);
  }
  return { deleted: id };
}

export function listTagRows(ctx: StoreContext, schemaId: string): TagTableRow[] {
  const rows = ctx.queryAll<TagTableRowDb>(
    'SELECT * FROM tag_rows WHERE schema_id = ? ORDER BY updated_at DESC',
    schemaId,
  );
  return rows.map(mapTagTableRow);
}

export function upsertTagRow(
  ctx: StoreContext,
  schemaId: string,
  input: {
    id?: string;
    title: string;
    entity_id?: string | null;
    entity_type?: 'topic' | 'note' | 'custom';
    values: Record<string, string>;
  },
): TagTableRow {
  const schema = ctx.queryGet<{ id: string }>('SELECT id FROM tag_schemas WHERE id = ?', schemaId);
  if (!schema) throw new NotFoundError(`Tag schema not found: ${schemaId}`);
  const title = input.title.trim();
  if (!title) throw new ValidationError('条目名称不能为空');

  const now = Date.now();
  const valuesJson = JSON.stringify(input.values ?? {});

  if (input.id) {
    const existing = ctx.queryGet<{ id: string }>(
      'SELECT id FROM tag_rows WHERE id = ? AND schema_id = ?',
      input.id,
      schemaId,
    );
    if (existing) {
      ctx.execRun(
        'UPDATE tag_rows SET title = ?, values_json = ?, updated_at = ? WHERE id = ?',
        title,
        valuesJson,
        now,
        input.id,
      );
      const row = ctx.queryGet<TagTableRowDb>('SELECT * FROM tag_rows WHERE id = ?', input.id)!;
      return mapTagTableRow(row);
    }
  }

  const id = uid('tgr');
  ctx.execRun(
    `INSERT INTO tag_rows (id, schema_id, entity_id, entity_type, title, values_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    schemaId,
    input.entity_id ?? null,
    input.entity_type ?? 'custom',
    title,
    valuesJson,
    now,
  );
  const row = ctx.queryGet<TagTableRowDb>('SELECT * FROM tag_rows WHERE id = ?', id)!;
  return mapTagTableRow(row);
}

export function deleteTagRow(ctx: StoreContext, rowId: string): { deleted: string } {
  const existing = ctx.queryGet<TagTableRowDb>('SELECT * FROM tag_rows WHERE id = ?', rowId);
  if (existing) {
    const schema = ctx.queryGet<{ tag_name: string }>(
      'SELECT tag_name FROM tag_schemas WHERE id = ?',
      existing.schema_id,
    );
    const before = captureSingleTableSnapshot(ctx, 'tag_rows', [rowId]);
    softDeleteEntity(ctx, {
      entity_type: 'tag_row',
      entity_id: rowId,
      title: String(existing.title),
      summary: '标签数据行',
      parent_hint: schema ? `#${schema.tag_name}` : null,
      label: `删除标签记录「${existing.title}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM tag_rows WHERE id = ?', rowId);
      },
    });
  } else {
    ctx.execRun('DELETE FROM tag_rows WHERE id = ?', rowId);
  }
  return { deleted: rowId };
}

export async function generateCardsFromTagSchema(
  ctx: StoreContext,
  schemaId: string,
): Promise<{ created_count: number; cards: Card[] }> {
  const schemaRow = ctx.queryGet<TagSchemaRow>(
    `SELECT s.*, 0 AS row_count FROM tag_schemas s WHERE s.id = ?`,
    schemaId,
  );
  if (!schemaRow) throw new NotFoundError(`Tag schema not found: ${schemaId}`);
  const schema = mapTagSchemaRow(schemaRow);
  const rows = listTagRows(ctx, schemaId);
  const cardCols = schema.columns.filter((c) => c.is_card_back);
  const targetCols = cardCols.length > 0 ? cardCols : schema.columns.slice(0, 2);

  const batchInputs: Array<{
    kind: 'concept';
    front: string;
    back: string;
    sync_key: string;
  }> = [];
  for (const row of rows) {
    for (const col of targetCols) {
      const val = (row.values[col.key] ?? '').trim();
      if (!val) continue;
      batchInputs.push({
        kind: 'concept',
        front: `[#${schema.tag_name}] ${row.title} — ${col.label}`,
        back: val,
        sync_key: `tagrow:${schema.id}:${row.id}:${col.key}`,
      });
    }
  }
  const { cards: created } = await createCardsBatch(ctx, batchInputs);
  return { created_count: created.length, cards: created };
}

export {
  checkBlockEmbedCycle,
  getBlockRefCountsForDoc,
  getBlockRefs,
  syncBlockRefsForDoc,
  updateOutlinerBlockText,
} from './outlinerBlockRefsService.ts';
export {
  getDocReferences,
  linkUnlinkedMention,
} from './outlinerReferencesService.ts';
