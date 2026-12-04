import type { DatabaseSync } from 'node:sqlite';
import type { SqlParam, StoreContext } from '../db/context.ts';
import { ValidationError } from '../errors.ts';

export type SnapshotTableName =
  | 'external_folders'
  | 'saved_subsets'
  | 'sleep_logs'
  | 'tag_schemas'
  | 'vocab_words'
  | 'topics'
  | 'topic_blocks'
  | 'extracts'
  | 'notes'
  | 'note_revisions'
  | 'vocab_occurrences'
  | 'cards'
  | 'review_log'
  | 'wiki_links'
  | 'media_items'
  | 'outliner_blocks'
  | 'tag_rows'
  | 'exam_plans'
  | 'incremental_tasks'
  | 'trash_items';

export type RowRecord = Record<string, SqlParam>;

export interface TableSnapshot {
  tables: Partial<Record<SnapshotTableName, RowRecord[]>>;
  effects?: {
    rebuildEngine?: boolean;
    bumpPrediction?: boolean;
  };
}

const INSERT_ORDER: readonly SnapshotTableName[] = [
  'external_folders',
  'saved_subsets',
  'sleep_logs',
  'tag_schemas',
  'vocab_words',
  'topics',
  'topic_blocks',
  'extracts',
  'notes',
  'note_revisions',
  'vocab_occurrences',
  'cards',
  'review_log',
  'wiki_links',
  'media_items',
  'outliner_blocks',
  'tag_rows',
  'exam_plans',
  'incremental_tasks',
  'trash_items',
];

const DELETE_ORDER: readonly SnapshotTableName[] = [...INSERT_ORDER].reverse();

const LEAF_DELETE_FIRST_TABLES = new Set<SnapshotTableName>([
  'vocab_occurrences',
  'wiki_links',
  'review_log',
  'topic_blocks',
  'note_revisions',
  'tag_rows',
  'trash_items',
]);

const PRIMARY_KEYS: Record<SnapshotTableName, readonly string[]> = {
  external_folders: ['id'],
  saved_subsets: ['id'],
  sleep_logs: ['id'],
  tag_schemas: ['id'],
  vocab_words: ['id'],
  topics: ['id'],
  topic_blocks: ['uid'],
  extracts: ['id'],
  notes: ['id'],
  note_revisions: ['id'],
  vocab_occurrences: ['id'],
  cards: ['id'],
  review_log: ['id'],
  wiki_links: ['src_type', 'src_id', 'target_norm'],
  media_items: ['id'],
  outliner_blocks: ['id'],
  tag_rows: ['id'],
  exam_plans: ['id'],
  incremental_tasks: ['id'],
  trash_items: ['id'],
};

const tableColumnsCacheByDb = new WeakMap<DatabaseSync, Map<string, string[]>>();

function getTableColumns(ctx: StoreContext, table: SnapshotTableName): string[] {
  let cache = tableColumnsCacheByDb.get(ctx.db);
  if (!cache) {
    cache = new Map();
    tableColumnsCacheByDb.set(ctx.db, cache);
  }
  const hit = cache.get(table);
  if (hit) return hit;
  const rows = ctx.queryAll<{ name: string }>(`PRAGMA table_info(${table})`);
  const cols = rows.map((row) => String(row.name));
  cache.set(table, cols);
  return cols;
}

function rowKey(table: SnapshotTableName, row: RowRecord): string {
  const pkCols = PRIMARY_KEYS[table];
  return pkCols.map((col) => String(row[col] ?? '')).join('\0');
}

function rowExistsByPk(
  ctx: StoreContext,
  table: SnapshotTableName,
  pkColumn: string,
  pkValue: SqlParam | undefined,
): boolean {
  if (pkValue === null || pkValue === undefined) return false;
  const found = ctx.queryGet(`SELECT 1 FROM ${table} WHERE ${pkColumn} = ? LIMIT 1`, pkValue);
  return Boolean(found);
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

export function createEmptySnapshot(effects?: TableSnapshot['effects']): TableSnapshot {
  return effects ? { tables: {}, effects } : { tables: {} };
}

export function mergeSnapshots(base: TableSnapshot, extra: TableSnapshot): TableSnapshot {
  const merged: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  for (const table of INSERT_ORDER) {
    const first = base.tables[table] ?? [];
    const second = extra.tables[table] ?? [];
    if (first.length === 0 && second.length === 0) continue;
    const byKey = new Map<string, RowRecord>();
    for (const row of first) byKey.set(rowKey(table, row), cloneRow(row));
    for (const row of second) byKey.set(rowKey(table, row), cloneRow(row));
    merged[table] = Array.from(byKey.values());
  }
  const rebuild = Boolean(base.effects?.rebuildEngine || extra.effects?.rebuildEngine);
  const bump = Boolean(base.effects?.bumpPrediction || extra.effects?.bumpPrediction);
  return {
    tables: merged,
    ...(rebuild || bump ? { effects: { rebuildEngine: rebuild, bumpPrediction: bump } } : {}),
  };
}

export function captureRowsByColumn(
  ctx: StoreContext,
  table: SnapshotTableName,
  column: string,
  values: readonly SqlParam[],
): RowRecord[] {
  const unique = Array.from(new Set(values.filter((val) => val !== null && val !== undefined)));
  if (unique.length === 0) return [];
  const results: RowRecord[] = [];
  const chunkSize = 400;
  for (let idx = 0; idx < unique.length; idx += chunkSize) {
    const chunk = unique.slice(idx, idx + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = ctx.queryAll<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE ${column} IN (${placeholders})`,
      ...chunk,
    );
    for (const row of rows) {
      results.push(cloneRow(row));
    }
  }
  return results;
}

export function captureWikiLinks(
  ctx: StoreContext,
  srcType: 'topic' | 'note',
  srcIds: readonly string[],
): RowRecord[] {
  const unique = Array.from(new Set(srcIds.filter(Boolean)));
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => '?').join(',');
  return ctx
    .queryAll<Record<string, unknown>>(
      `SELECT * FROM wiki_links WHERE src_type = ? AND src_id IN (${placeholders})`,
      srcType,
      ...unique,
    )
    .map(cloneRow);
}

export function captureSingleTableSnapshot(
  ctx: StoreContext,
  table: SnapshotTableName,
  ids: readonly SqlParam[],
  effects?: TableSnapshot['effects'],
): TableSnapshot {
  const pkCol = PRIMARY_KEYS[table][0]!;
  const rows = captureRowsByColumn(ctx, table, pkCol, ids);
  const snap: TableSnapshot = { tables: {} };
  if (rows.length > 0) snap.tables[table] = rows;
  if (effects) snap.effects = effects;
  return snap;
}

export function captureTopicScopeSnapshot(
  ctx: StoreContext,
  deletedTopicIds: readonly string[],
  opts?: { cascade?: boolean },
): {
  snapshot: TableSnapshot;
  affectedTopicIds: string[];
  affectedCardIds: string[];
  affectedNoteIds: string[];
  affectedMediaIds: string[];
  affectedExamIds: string[];
  affectedTaskIds: string[];
} {
  const cascade = Boolean(opts?.cascade);
  const uniqueDeleted = Array.from(new Set(deletedTopicIds.filter(Boolean)));
  const deletedSet = new Set(uniqueDeleted);

  const directChildren = cascade
    ? []
    : captureRowsByColumn(ctx, 'topics', 'parent_id', uniqueDeleted).filter(
        (row) => !deletedSet.has(String(row.id)),
      );
  const deletedTopics = captureRowsByColumn(ctx, 'topics', 'id', uniqueDeleted);
  const allTopics = [...deletedTopics, ...directChildren];

  const blocks = captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', uniqueDeleted);
  const extracts = captureRowsByColumn(ctx, 'extracts', 'topic_id', uniqueDeleted);
  const cards = captureRowsByColumn(ctx, 'cards', 'topic_id', uniqueDeleted);
  const cardIds = cards.map((row) => String(row.id));
  const reviewLogs = cascade
    ? captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds)
    : [];
  const wikiLinks = captureWikiLinks(ctx, 'topic', uniqueDeleted);
  const vocabOcc = captureRowsByColumn(ctx, 'vocab_occurrences', 'topic_id', uniqueDeleted);
  const notes = captureRowsByColumn(ctx, 'notes', 'topic_id', uniqueDeleted);
  const mediaItems = captureRowsByColumn(ctx, 'media_items', 'topic_id', uniqueDeleted);
  const examPlans = captureRowsByColumn(ctx, 'exam_plans', 'scope_topic_id', uniqueDeleted);
  const tasks = captureRowsByColumn(ctx, 'incremental_tasks', 'topic_id', uniqueDeleted);

  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  if (allTopics.length > 0) tables.topics = allTopics;
  if (blocks.length > 0) tables.topic_blocks = blocks;
  if (extracts.length > 0) tables.extracts = extracts;
  if (cards.length > 0) tables.cards = cards;
  if (reviewLogs.length > 0) tables.review_log = reviewLogs;
  if (wikiLinks.length > 0) tables.wiki_links = wikiLinks;
  if (vocabOcc.length > 0) tables.vocab_occurrences = vocabOcc;
  if (notes.length > 0) tables.notes = notes;
  if (mediaItems.length > 0) tables.media_items = mediaItems;
  if (examPlans.length > 0) tables.exam_plans = examPlans;
  if (tasks.length > 0) tables.incremental_tasks = tasks;

  return {
    snapshot: {
      tables,
      effects: {
        rebuildEngine: cascade && cardIds.length > 0,
        bumpPrediction: cardIds.length > 0,
      },
    },
    affectedTopicIds: allTopics.map((row) => String(row.id)),
    affectedCardIds: cardIds,
    affectedNoteIds: notes.map((row) => String(row.id)),
    affectedMediaIds: mediaItems.map((row) => String(row.id)),
    affectedExamIds: examPlans.map((row) => String(row.id)),
    affectedTaskIds: tasks.map((row) => String(row.id)),
  };
}

export function captureCardFullSnapshot(
  ctx: StoreContext,
  cardIds: readonly string[],
): TableSnapshot {
  const cards = captureRowsByColumn(ctx, 'cards', 'id', cardIds);
  const reviews = captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds);
  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  if (cards.length > 0) tables.cards = cards;
  if (reviews.length > 0) tables.review_log = reviews;
  return {
    tables,
    effects: { rebuildEngine: true, bumpPrediction: true },
  };
}

export function captureNoteFullSnapshot(
  ctx: StoreContext,
  noteIds: readonly string[],
): TableSnapshot {
  const notes = captureRowsByColumn(ctx, 'notes', 'id', noteIds);
  const revisions = captureRowsByColumn(ctx, 'note_revisions', 'note_id', noteIds);
  const cards = captureRowsByColumn(ctx, 'cards', 'note_id', noteIds);
  const cardIds = cards.map((row) => String(row.id));
  const reviews = captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds);
  const wikiLinks = captureWikiLinks(ctx, 'note', noteIds);

  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  if (notes.length > 0) tables.notes = notes;
  if (revisions.length > 0) tables.note_revisions = revisions;
  if (cards.length > 0) tables.cards = cards;
  if (reviews.length > 0) tables.review_log = reviews;
  if (wikiLinks.length > 0) tables.wiki_links = wikiLinks;

  return {
    tables,
    effects: { rebuildEngine: cardIds.length > 0, bumpPrediction: cardIds.length > 0 },
  };
}

/**
 * 依据目标快照中的主键集合，抓取当前库内已存在的对应实体行（不含 `trash_items`），
 * 供回收站恢复等操作构造精确的 `before` / `after` 撤销快照。
 */
export function captureExistingMatchingRows(
  ctx: StoreContext,
  payload: TableSnapshot,
): TableSnapshot {
  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  for (const table of INSERT_ORDER) {
    if (table === 'trash_items') continue;
    const rows = payload.tables[table];
    if (!rows || rows.length === 0) continue;
    const pkCols = PRIMARY_KEYS[table];
    const existing: RowRecord[] = [];
    if (pkCols.length === 1) {
      const pkCol = pkCols[0]!;
      const ids = rows
        .map((row) => row[pkCol])
        .filter((val): val is SqlParam => val !== undefined);
      existing.push(...captureRowsByColumn(ctx, table, pkCol, ids));
    } else {
      const whereClause = pkCols.map((col) => `${col} = ?`).join(' AND ');
      for (const row of rows) {
        const vals = pkCols.map((col) => row[col] ?? null);
        const found = ctx.queryGet<Record<string, unknown>>(
          `SELECT * FROM ${table} WHERE ${whereClause}`,
          ...vals,
        );
        if (found) existing.push(cloneRow(found));
      }
    }
    if (existing.length > 0) tables[table] = existing;
  }
  return { tables, effects: payload.effects };
}

function sortByParentDependency(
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

function sanitizeRowForUpsert(
  ctx: StoreContext,
  table: SnapshotTableName,
  rawRow: RowRecord,
): { row: RowRecord | null; ignoreOnConflict?: boolean } {
  const row = cloneRow(rawRow);

  if (table === 'topics') {
    if (row.parent_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.parent_id)) {
      row.parent_id = null;
    }
  } else if (table === 'extracts') {
    if (!rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      throw new ValidationError('该摘录所属的原主题已不存在，请先恢复原主题');
    }
    if (
      row.parent_extract_id !== null &&
      !rowExistsByPk(ctx, 'extracts', 'id', row.parent_extract_id)
    ) {
      row.parent_extract_id = null;
    }
  } else if (table === 'notes') {
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      row.topic_id = null;
    }
  } else if (table === 'note_revisions') {
    if (!rowExistsByPk(ctx, 'notes', 'id', row.note_id)) {
      return { row: null };
    }
  } else if (table === 'vocab_occurrences') {
    if (!rowExistsByPk(ctx, 'vocab_words', 'id', row.word_id)) {
      return { row: null };
    }
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      return { row: null };
    }
    return { row, ignoreOnConflict: true };
  } else if (table === 'cards') {
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      row.topic_id = null;
    }
    if (row.extract_id !== null && !rowExistsByPk(ctx, 'extracts', 'id', row.extract_id)) {
      row.extract_id = null;
    }
    if (row.note_id !== null && !rowExistsByPk(ctx, 'notes', 'id', row.note_id)) {
      row.note_id = null;
    }
    if (row.sync_key !== null && row.sync_key !== undefined) {
      const conflict = ctx.queryGet<{ id: string }>(
        'SELECT id FROM cards WHERE sync_key = ? AND id != ? LIMIT 1',
        row.sync_key,
        row.id,
      );
      if (conflict) row.sync_key = null;
    }
  } else if (table === 'review_log') {
    if (!rowExistsByPk(ctx, 'cards', 'id', row.card_id)) {
      return { row: null };
    }
  } else if (table === 'media_items') {
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      row.topic_id = null;
    }
  } else if (table === 'tag_schemas') {
    if (row.tag_name !== null && row.tag_name !== undefined) {
      const conflict = ctx.queryGet<{ id: string }>(
        'SELECT id FROM tag_schemas WHERE tag_name = ? AND id != ? LIMIT 1',
        row.tag_name,
        row.id,
      );
      if (conflict) {
        row.tag_name = `${String(row.tag_name)}-restored-${Date.now().toString(36)}`;
      }
    }
  } else if (table === 'tag_rows') {
    if (!rowExistsByPk(ctx, 'tag_schemas', 'id', row.schema_id)) {
      throw new ValidationError('该数据行所属的标签模板已不存在，请先恢复原标签模板');
    }
  } else if (table === 'exam_plans') {
    if (row.scope_topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.scope_topic_id)) {
      row.scope_topic_id = null;
    }
  } else if (table === 'incremental_tasks') {
    if (row.topic_id !== null && !rowExistsByPk(ctx, 'topics', 'id', row.topic_id)) {
      row.topic_id = null;
    }
  } else if (table === 'external_folders') {
    if (row.folder_path !== null && row.folder_path !== undefined) {
      const conflict = ctx.queryGet<{ id: string }>(
        'SELECT id FROM external_folders WHERE folder_path = ? AND id != ? LIMIT 1',
        row.folder_path,
        row.id,
      );
      if (conflict) {
        ctx.execRun('DELETE FROM external_folders WHERE id = ?', conflict.id);
      }
    }
  } else if (table === 'vocab_words') {
    if (row.lang !== null && row.normalized !== null) {
      const conflict = ctx.queryGet<{ id: string }>(
        'SELECT id FROM vocab_words WHERE lang = ? AND normalized = ? AND id != ? LIMIT 1',
        row.lang,
        row.normalized,
        row.id,
      );
      if (conflict) {
        ctx.execRun(
          `UPDATE vocab_words
           SET lemma = ?, status = ?, level = ?, meaning = ?, note = ?, updated_at = ?
           WHERE id = ?`,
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
  }

  return { row };
}

function upsertRow(
  ctx: StoreContext,
  table: SnapshotTableName,
  rawRow: RowRecord,
): boolean {
  const { row, ignoreOnConflict } = sanitizeRowForUpsert(ctx, table, rawRow);
  if (!row) return false;

  const liveCols = getTableColumns(ctx, table);
  const cols = liveCols.filter((col) => Object.prototype.hasOwnProperty.call(row, col));
  if (cols.length === 0) return false;

  const pkCols = PRIMARY_KEYS[table];
  const nonPkCols = cols.filter((col) => !pkCols.includes(col));
  const values = cols.map((col) => row[col] ?? null);
  const placeholders = cols.map(() => '?').join(', ');

  if (ignoreOnConflict || nonPkCols.length === 0) {
    ctx.execRun(
      `INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
      ...values,
    );
    return true;
  }

  const updateClause = nonPkCols.map((col) => `${col} = excluded.${col}`).join(', ');
  ctx.execRun(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})
     ON CONFLICT(${pkCols.join(', ')}) DO UPDATE SET ${updateClause}`,
    ...values,
  );
  return true;
}

function deleteRowByPk(ctx: StoreContext, table: SnapshotTableName, row: RowRecord): void {
  const pkCols = PRIMARY_KEYS[table];
  const whereClause = pkCols.map((col) => `${col} = ?`).join(' AND ');
  const values = pkCols.map((col) => row[col] ?? null);
  ctx.execRun(`DELETE FROM ${table} WHERE ${whereClause}`, ...values);
}

/**
 * 原子地把受影响表的行集合从 fromSnap 切换到 toSnap：
 * 1. 先清理无外键子依赖的叶子表差异行（避免唯一索引冲突）
 * 2. 按父表->子表拓扑顺序 upsert toSnap 中所有行（不使用 INSERT OR REPLACE，避免误触级联删除）
 * 3. 按子表->父表逆拓扑顺序删除仅存在于 fromSnap 中的行
 */
export function applyTableTransition(
  ctx: StoreContext,
  fromSnap: TableSnapshot,
  toSnap: TableSnapshot,
): { touchedCardsOrReviews: boolean; restoredRowsCount: number } {
  let touchedCardsOrReviews = Boolean(
    fromSnap.effects?.rebuildEngine ||
      toSnap.effects?.rebuildEngine ||
      fromSnap.tables.cards?.length ||
      toSnap.tables.cards?.length ||
      fromSnap.tables.review_log?.length ||
      toSnap.tables.review_log?.length,
  );
  let restoredRowsCount = 0;

  ctx.inTransaction(() => {
    for (const table of DELETE_ORDER) {
      if (!LEAF_DELETE_FIRST_TABLES.has(table)) continue;
      const fromRows = fromSnap.tables[table] ?? [];
      if (fromRows.length === 0) continue;
      const toKeys = new Set((toSnap.tables[table] ?? []).map((row) => rowKey(table, row)));
      for (const row of fromRows) {
        if (!toKeys.has(rowKey(table, row))) {
          deleteRowByPk(ctx, table, row);
        }
      }
    }

    for (const table of INSERT_ORDER) {
      const rawRows = toSnap.tables[table];
      if (!rawRows || rawRows.length === 0) continue;
      let orderedRows: readonly RowRecord[] = rawRows;
      if (table === 'topics') {
        orderedRows = sortByParentDependency(rawRows, 'id', 'parent_id');
      } else if (table === 'extracts') {
        orderedRows = sortByParentDependency(rawRows, 'id', 'parent_extract_id');
      }
      for (const row of orderedRows) {
        if (upsertRow(ctx, table, row)) {
          if (table !== 'trash_items') restoredRowsCount += 1;
        }
      }
    }

    for (const table of DELETE_ORDER) {
      if (LEAF_DELETE_FIRST_TABLES.has(table)) continue;
      const fromRows = fromSnap.tables[table] ?? [];
      if (fromRows.length === 0) continue;
      const toKeys = new Set((toSnap.tables[table] ?? []).map((row) => rowKey(table, row)));
      let toDelete = fromRows.filter((row) => !toKeys.has(rowKey(table, row)));
      if (toDelete.length === 0) continue;
      if (table === 'topics') {
        toDelete = sortByParentDependency(toDelete, 'id', 'parent_id').reverse();
      } else if (table === 'extracts') {
        toDelete = sortByParentDependency(toDelete, 'id', 'parent_extract_id').reverse();
      }
      for (const row of toDelete) {
        deleteRowByPk(ctx, table, row);
      }
    }
  });

  if (toSnap.tables.cards?.length || fromSnap.tables.cards?.length) {
    touchedCardsOrReviews = true;
  }

  return { touchedCardsOrReviews, restoredRowsCount };
}
