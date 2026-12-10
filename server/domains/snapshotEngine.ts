import type { SqlParam, StoreContext } from '../db/context.ts';
import {
  cloneRow,
  DELETE_ORDER,
  deleteRowByPk,
  getPrimaryKeys,
  INSERT_ORDER,
  LEAF_DELETE_FIRST_TABLES,
  rowKey,
  sortByParentDependency,
  upsertRow,
  type RowRecord,
  type SnapshotTableName,
  type TableSnapshot,
} from './snapshotUpsert.ts';

export { cloneRow, type RowRecord, type SnapshotTableName, type TableSnapshot };

function assignNonEmpty(
  entries: ReadonlyArray<readonly [SnapshotTableName, RowRecord[]]>,
): Partial<Record<SnapshotTableName, RowRecord[]>> {
  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  for (const [table, rows] of entries) {
    if (rows.length > 0) tables[table] = rows;
  }
  return tables;
}

function orderRowsForTable(
  table: SnapshotTableName,
  rows: readonly RowRecord[],
  reverse = false,
): readonly RowRecord[] {
  if (table !== 'topics' && table !== 'extracts') return rows;
  const sorted = sortByParentDependency(rows, 'id', table === 'topics' ? 'parent_id' : 'parent_extract_id');
  return reverse ? sorted.reverse() : sorted;
}

function deleteRemovedRows(
  ctx: StoreContext,
  fromSnap: TableSnapshot,
  toSnap: TableSnapshot,
  leafOnly: boolean,
): void {
  for (const table of DELETE_ORDER) {
    if (LEAF_DELETE_FIRST_TABLES.has(table) !== leafOnly) continue;
    const fromRows = fromSnap.tables[table] ?? [];
    if (fromRows.length === 0) continue;
    const toKeys = new Set((toSnap.tables[table] ?? []).map((row) => rowKey(table, row)));
    const toDelete = fromRows.filter((row) => !toKeys.has(rowKey(table, row)));
    if (toDelete.length === 0) continue;
    const ordered = leafOnly ? toDelete : orderRowsForTable(table, toDelete, true);
    for (const row of ordered) deleteRowByPk(ctx, table, row);
  }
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
  for (let idx = 0; idx < unique.length; idx += 400) {
    const chunk = unique.slice(idx, idx + 400);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = ctx.queryAll<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE ${column} IN (${placeholders})`,
      ...chunk,
    );
    for (const row of rows) results.push(cloneRow(row));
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
  const rows = captureRowsByColumn(ctx, table, getPrimaryKeys(table)[0]!, ids);
  const snap: TableSnapshot = { tables: assignNonEmpty([[table, rows]]) };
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
  const allTopics = [...captureRowsByColumn(ctx, 'topics', 'id', uniqueDeleted), ...directChildren];
  const blocks = captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', uniqueDeleted);
  const extracts = captureRowsByColumn(ctx, 'extracts', 'topic_id', uniqueDeleted);
  const cards = captureRowsByColumn(ctx, 'cards', 'topic_id', uniqueDeleted);
  const cardIds = cards.map((row) => String(row.id));
  const reviewLogs = cascade ? captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds) : [];
  const wikiLinks = captureWikiLinks(ctx, 'topic', uniqueDeleted);
  const vocabOcc = captureRowsByColumn(ctx, 'vocab_occurrences', 'topic_id', uniqueDeleted);
  const notes = captureRowsByColumn(ctx, 'notes', 'topic_id', uniqueDeleted);
  const mediaItems = captureRowsByColumn(ctx, 'media_items', 'topic_id', uniqueDeleted);
  const examPlans = captureRowsByColumn(ctx, 'exam_plans', 'scope_topic_id', uniqueDeleted);
  const tasks = captureRowsByColumn(ctx, 'incremental_tasks', 'topic_id', uniqueDeleted);

  return {
    snapshot: {
      tables: assignNonEmpty([
        ['topics', allTopics], ['topic_blocks', blocks], ['extracts', extracts],
        ['cards', cards], ['review_log', reviewLogs], ['wiki_links', wikiLinks],
        ['vocab_occurrences', vocabOcc], ['notes', notes], ['media_items', mediaItems],
        ['exam_plans', examPlans], ['incremental_tasks', tasks],
      ]),
      effects: { rebuildEngine: cascade && cardIds.length > 0, bumpPrediction: cardIds.length > 0 },
    },
    affectedTopicIds: allTopics.map((row) => String(row.id)),
    affectedCardIds: cardIds,
    affectedNoteIds: notes.map((row) => String(row.id)),
    affectedMediaIds: mediaItems.map((row) => String(row.id)),
    affectedExamIds: examPlans.map((row) => String(row.id)),
    affectedTaskIds: tasks.map((row) => String(row.id)),
  };
}

export function captureCardFullSnapshot(ctx: StoreContext, cardIds: readonly string[]): TableSnapshot {
  return {
    tables: assignNonEmpty([
      ['cards', captureRowsByColumn(ctx, 'cards', 'id', cardIds)],
      ['review_log', captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds)],
    ]),
    effects: { rebuildEngine: true, bumpPrediction: true },
  };
}

export function captureNoteFullSnapshot(ctx: StoreContext, noteIds: readonly string[]): TableSnapshot {
  const notes = captureRowsByColumn(ctx, 'notes', 'id', noteIds);
  const revisions = captureRowsByColumn(ctx, 'note_revisions', 'note_id', noteIds);
  const cards = captureRowsByColumn(ctx, 'cards', 'note_id', noteIds);
  const cardIds = cards.map((row) => String(row.id));
  const reviews = captureRowsByColumn(ctx, 'review_log', 'card_id', cardIds);
  const wikiLinks = captureWikiLinks(ctx, 'note', noteIds);
  return {
    tables: assignNonEmpty([
      ['notes', notes], ['note_revisions', revisions], ['cards', cards],
      ['review_log', reviews], ['wiki_links', wikiLinks],
    ]),
    effects: { rebuildEngine: cardIds.length > 0, bumpPrediction: cardIds.length > 0 },
  };
}

export function captureExistingMatchingRows(ctx: StoreContext, payload: TableSnapshot): TableSnapshot {
  const tables: Partial<Record<SnapshotTableName, RowRecord[]>> = {};
  for (const table of INSERT_ORDER) {
    if (table === 'trash_items') continue;
    const rows = payload.tables[table];
    if (!rows || rows.length === 0) continue;
    const pkCols = getPrimaryKeys(table);
    const existing: RowRecord[] = [];
    if (pkCols.length === 1) {
      const pkCol = pkCols[0]!;
      const ids = rows.map((row) => row[pkCol]).filter((val): val is SqlParam => val !== undefined);
      existing.push(...captureRowsByColumn(ctx, table, pkCol, ids));
    } else {
      const whereClause = pkCols.map((col) => `${col} = ?`).join(' AND ');
      for (const row of rows) {
        const found = ctx.queryGet<Record<string, unknown>>(
          `SELECT * FROM ${table} WHERE ${whereClause}`,
          ...pkCols.map((col) => row[col] ?? null),
        );
        if (found) existing.push(cloneRow(found));
      }
    }
    if (existing.length > 0) tables[table] = existing;
  }
  return { tables, effects: payload.effects };
}

export function applyTableTransition(
  ctx: StoreContext,
  fromSnap: TableSnapshot,
  toSnap: TableSnapshot,
): { touchedCardsOrReviews: boolean; restoredRowsCount: number } {
  const touchedCardsOrReviews = Boolean(
    fromSnap.effects?.rebuildEngine || toSnap.effects?.rebuildEngine ||
      fromSnap.tables.cards?.length || toSnap.tables.cards?.length ||
      fromSnap.tables.review_log?.length || toSnap.tables.review_log?.length,
  );
  let restoredRowsCount = 0;
  ctx.inTransaction(() => {
    deleteRemovedRows(ctx, fromSnap, toSnap, true);
    for (const table of INSERT_ORDER) {
      const rawRows = toSnap.tables[table];
      if (!rawRows || rawRows.length === 0) continue;
      for (const row of orderRowsForTable(table, rawRows)) {
        if (upsertRow(ctx, table, row) && table !== 'trash_items') restoredRowsCount += 1;
      }
    }
    deleteRemovedRows(ctx, fromSnap, toSnap, false);
  });
  return { touchedCardsOrReviews, restoredRowsCount };
}
