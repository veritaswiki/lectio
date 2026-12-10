import type { DatabaseSync } from 'node:sqlite';
import type { SqlParam, StoreContext } from '../db/context.ts';
import { ValidationError } from '../errors.ts';

export const INSERT_ORDER = [
  'external_folders', 'saved_subsets', 'sleep_logs', 'tag_schemas', 'vocab_words',
  'topics', 'topic_blocks', 'extracts', 'notes', 'note_revisions',
  'vocab_occurrences', 'cards', 'review_log', 'wiki_links', 'media_items',
  'outliner_blocks', 'tag_rows', 'exam_plans', 'incremental_tasks', 'trash_items',
] as const;

export type SnapshotTableName = (typeof INSERT_ORDER)[number];
export type RowRecord = Record<string, SqlParam>;

export interface TableSnapshot {
  tables: Partial<Record<SnapshotTableName, RowRecord[]>>;
  effects?: { rebuildEngine?: boolean; bumpPrediction?: boolean };
}

export const DELETE_ORDER: readonly SnapshotTableName[] = [...INSERT_ORDER].reverse();

export const LEAF_DELETE_FIRST_TABLES = new Set<SnapshotTableName>([
  'vocab_occurrences', 'wiki_links', 'review_log', 'topic_blocks',
  'note_revisions', 'tag_rows', 'trash_items',
]);

const CUSTOM_PRIMARY_KEYS: Partial<Record<SnapshotTableName, readonly string[]>> = {
  topic_blocks: ['uid'],
  wiki_links: ['src_type', 'src_id', 'target_norm'],
};

export function getPrimaryKeys(table: SnapshotTableName): readonly string[] {
  return CUSTOM_PRIMARY_KEYS[table] ?? ['id'];
}

const NULLABLE_FK_RULES: Partial<
  Record<SnapshotTableName, ReadonlyArray<readonly [column: string, refTable: SnapshotTableName]>>
> = {
  topics: [['parent_id', 'topics']],
  extracts: [['parent_extract_id', 'extracts']],
  notes: [['topic_id', 'topics']],
  cards: [['topic_id', 'topics'], ['extract_id', 'extracts'], ['note_id', 'notes']],
  media_items: [['topic_id', 'topics']],
  exam_plans: [['scope_topic_id', 'topics']],
  incremental_tasks: [['topic_id', 'topics']],
};

const tableColumnsCacheByDb = new WeakMap<DatabaseSync, Map<string, string[]>>();

export function getTableColumns(ctx: StoreContext, table: SnapshotTableName): string[] {
  let cache = tableColumnsCacheByDb.get(ctx.db);
  if (!cache) {
    cache = new Map();
    tableColumnsCacheByDb.set(ctx.db, cache);
  }
  const hit = cache.get(table);
  if (hit) return hit;
  const cols = ctx.queryAll<{ name: string }>(`PRAGMA table_info(${table})`).map((r) => String(r.name));
  cache.set(table, cols);
  return cols;
}

export function rowKey(table: SnapshotTableName, row: RowRecord): string {
  return getPrimaryKeys(table).map((col) => String(row[col] ?? '')).join('\0');
}

export function rowExistsByPk(
  ctx: StoreContext,
  table: SnapshotTableName,
  pkColumn: string,
  pkValue: SqlParam | undefined,
): boolean {
  if (pkValue === null || pkValue === undefined) return false;
  return Boolean(ctx.queryGet(`SELECT 1 FROM ${table} WHERE ${pkColumn} = ? LIMIT 1`, pkValue));
}

export function cloneRow(row: Record<string, unknown>): RowRecord {
  const out: RowRecord = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined || value === null) out[key] = null;
    else if (value instanceof Uint8Array) out[key] = value;
    else if (ArrayBuffer.isView(value)) {
      out[key] = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    } else {
      out[key] = value as SqlParam;
    }
  }
  return out;
}

export function sortByParentDependency(
  rows: readonly RowRecord[],
  idCol: string,
  parentCol: string,
): RowRecord[] {
  const byId = new Map<string, RowRecord>();
  for (const row of rows) byId.set(String(row[idCol]), row);
  const visited = new Set<string>();
  const ordered: RowRecord[] = [];
  const visit = (row: RowRecord) => {
    const id = String(row[idCol]);
    if (visited.has(id)) return;
    visited.add(id);
    const parentVal = row[parentCol];
    if (parentVal !== null && parentVal !== undefined) {
      const parentRow = byId.get(String(parentVal));
      if (parentRow) visit(parentRow);
    }
    ordered.push(row);
  };
  for (const row of rows) visit(row);
  return ordered;
}

export function sanitizeRowForUpsert(
  ctx: StoreContext,
  table: SnapshotTableName,
  rawRow: RowRecord,
): { row: RowRecord | null; ignoreOnConflict?: boolean } {
  const row = cloneRow(rawRow);

  if (table === 'extracts' && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
    throw new ValidationError('该摘录所属的原主题已不存在，请先恢复原主题');
  }
  if (table === 'tag_rows' && !rowExistsByPk(ctx, 'tag_schemas', 'id', row.schema_id)) {
    throw new ValidationError('该数据行所属的标签模板已不存在，请先恢复原标签模板');
  }
  if (table === 'note_revisions' && !rowExistsByPk(ctx, 'notes', 'id', row.note_id)) {
    return { row: null };
  }
  if (table === 'review_log' && !rowExistsByPk(ctx, 'cards', 'id', row.card_id)) {
    return { row: null };
  }
  if (table === 'vocab_occurrences') {
    if (!rowExistsByPk(ctx, 'vocab_words', 'id', row.word_id)) return { row: null };
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      return { row: null };
    }
    return { row, ignoreOnConflict: true };
  }

  for (const [col, refTable] of NULLABLE_FK_RULES[table] ?? []) {
    if (row[col] !== null && !rowExistsByPk(ctx, refTable, 'id', row[col])) {
      row[col] = null;
    }
  }

  if (table === 'cards' && row.sync_key !== null && row.sync_key !== undefined) {
    const conflict = ctx.queryGet<{ id: string }>(
      'SELECT id FROM cards WHERE sync_key = ? AND id != ? LIMIT 1',
      row.sync_key,
      row.id,
    );
    if (conflict) row.sync_key = null;
  } else if (table === 'tag_schemas' && row.tag_name !== null && row.tag_name !== undefined) {
    const conflict = ctx.queryGet<{ id: string }>(
      'SELECT id FROM tag_schemas WHERE tag_name = ? AND id != ? LIMIT 1',
      row.tag_name,
      row.id,
    );
    if (conflict) row.tag_name = `${String(row.tag_name)}-restored-${Date.now().toString(36)}`;
  } else if (table === 'external_folders' && row.folder_path !== null && row.folder_path !== undefined) {
    const conflict = ctx.queryGet<{ id: string }>(
      'SELECT id FROM external_folders WHERE folder_path = ? AND id != ? LIMIT 1',
      row.folder_path,
      row.id,
    );
    if (conflict) ctx.execRun('DELETE FROM external_folders WHERE id = ?', conflict.id);
  } else if (table === 'vocab_words' && row.lang !== null && row.normalized !== null) {
    const conflict = ctx.queryGet<{ id: string }>(
      'SELECT id FROM vocab_words WHERE lang = ? AND normalized = ? AND id != ? LIMIT 1',
      row.lang,
      row.normalized,
      row.id,
    );
    if (conflict) {
      ctx.execRun(
        `UPDATE vocab_words SET lemma = ?, status = ?, level = ?, meaning = ?, note = ?, updated_at = ? WHERE id = ?`,
        row.lemma ?? '',
        row.status ?? 'new',
        row.level ?? 0,
        row.meaning ?? '',
        row.note ?? '',
        row.updated_at ?? Date.now(),
        conflict.id,
      );
      return { row: null };
    }
  }

  return { row };
}

export function upsertRow(ctx: StoreContext, table: SnapshotTableName, rawRow: RowRecord): boolean {
  const { row, ignoreOnConflict } = sanitizeRowForUpsert(ctx, table, rawRow);
  if (!row) return false;
  const cols = getTableColumns(ctx, table).filter((col) => Object.prototype.hasOwnProperty.call(row, col));
  if (cols.length === 0) return false;
  const pkCols = getPrimaryKeys(table);
  const nonPkCols = cols.filter((col) => !pkCols.includes(col));
  const values = cols.map((col) => row[col] ?? null);
  const placeholders = cols.map(() => '?').join(', ');
  if (ignoreOnConflict || nonPkCols.length === 0) {
    ctx.execRun(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`, ...values);
    return true;
  }
  const updateClause = nonPkCols.map((col) => `${col} = excluded.${col}`).join(', ');
  ctx.execRun(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(${pkCols.join(', ')}) DO UPDATE SET ${updateClause}`,
    ...values,
  );
  return true;
}

export function deleteRowByPk(ctx: StoreContext, table: SnapshotTableName, row: RowRecord): void {
  const pkCols = getPrimaryKeys(table);
  const whereClause = pkCols.map((col) => `${col} = ?`).join(' AND ');
  ctx.execRun(`DELETE FROM ${table} WHERE ${whereClause}`, ...pkCols.map((col) => row[col] ?? null));
}
