import type { DatabaseSync } from 'node:sqlite';
import type {
  UndoHistorySummary,
  UndoJournalEntry,
  UndoRedoResult,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid, type CountRow } from '../db/rows.ts';
import { ValidationError } from '../errors.ts';
import { rebuildEngine } from './engineService.ts';
import { applyTableTransition, type TableSnapshot } from './snapshotEngine.ts';

interface UndoJournalDbRow {
  seq: number;
  action_id: string;
  action_type: string;
  label: string;
  entity_type: string | null;
  entity_id: string | null;
  before_json: string;
  after_json: string;
  undone: number;
  created_at: number;
}

const MAX_UNDO_JOURNAL_ENTRIES = 200;
const suppressDepthByDb = new WeakMap<DatabaseSync, number>();

export function isUndoSuppressed(ctx: StoreContext): boolean {
  return (suppressDepthByDb.get(ctx.db) ?? 0) > 0;
}

export function withUndoSuppressed<T>(ctx: StoreContext, fn: () => T): T {
  const prev = suppressDepthByDb.get(ctx.db) ?? 0;
  suppressDepthByDb.set(ctx.db, prev + 1);
  try {
    return fn();
  } finally {
    if (prev <= 0) suppressDepthByDb.delete(ctx.db);
    else suppressDepthByDb.set(ctx.db, prev);
  }
}

export async function withUndoSuppressedAsync<T>(
  ctx: StoreContext,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = suppressDepthByDb.get(ctx.db) ?? 0;
  suppressDepthByDb.set(ctx.db, prev + 1);
  try {
    return await fn();
  } finally {
    if (prev <= 0) suppressDepthByDb.delete(ctx.db);
    else suppressDepthByDb.set(ctx.db, prev);
  }
}

function mapUndoRow(row: UndoJournalDbRow): UndoJournalEntry {
  return {
    seq: Number(row.seq),
    action_id: String(row.action_id),
    action_type: String(row.action_type),
    label: String(row.label),
    entity_type: row.entity_type ?? null,
    entity_id: row.entity_id ?? null,
    undone: Number(row.undone),
    created_at: Number(row.created_at),
  };
}

export function recordUndoAction(
  ctx: StoreContext,
  input: {
    action_type: string;
    label: string;
    entity_type?: string | null;
    entity_id?: string | null;
    before: TableSnapshot;
    after: TableSnapshot;
  },
): string | null {
  if (isUndoSuppressed(ctx)) return null;

  const actionId = uid('act');
  const now = Date.now();
  ctx.inTransaction(() => {
    ctx.execRun('DELETE FROM undo_journal WHERE undone = 1');
    ctx.execRun(
      `INSERT INTO undo_journal (
         action_id, action_type, label, entity_type, entity_id,
         before_json, after_json, undone, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      actionId,
      input.action_type,
      input.label,
      input.entity_type ?? null,
      input.entity_id ?? null,
      JSON.stringify(input.before),
      JSON.stringify(input.after),
      now,
    );
    ctx.execRun(
      `DELETE FROM undo_journal
       WHERE seq NOT IN (
         SELECT seq FROM undo_journal ORDER BY seq DESC LIMIT ?
       )`,
      MAX_UNDO_JOURNAL_ENTRIES,
    );
  });
  return actionId;
}

export function markTopReviewUndoJournalUndone(ctx: StoreContext, cardId: string): void {
  const top = ctx.queryGet<UndoJournalDbRow>(
    'SELECT * FROM undo_journal WHERE undone = 0 ORDER BY seq DESC LIMIT 1',
  );
  if (top && top.action_type === 'review_submit' && top.entity_id === cardId) {
    ctx.execRun('UPDATE undo_journal SET undone = 1 WHERE seq = ?', top.seq);
  }
}

export function getUndoHistory(ctx: StoreContext, limit = 30): UndoHistorySummary {
  const safeLimit = Math.max(1, Math.min(200, Math.round(limit || 30)));
  const undoCount = Number(
    ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM undo_journal WHERE undone = 0')?.c ?? 0,
  );
  const redoCount = Number(
    ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM undo_journal WHERE undone = 1')?.c ?? 0,
  );
  const nextUndoRow = ctx.queryGet<UndoJournalDbRow>(
    'SELECT * FROM undo_journal WHERE undone = 0 ORDER BY seq DESC LIMIT 1',
  );
  const nextRedoRow = ctx.queryGet<UndoJournalDbRow>(
    'SELECT * FROM undo_journal WHERE undone = 1 ORDER BY seq ASC LIMIT 1',
  );
  const recentRows = ctx.queryAll<UndoJournalDbRow>(
    'SELECT * FROM undo_journal ORDER BY seq DESC LIMIT ?',
    safeLimit,
  );

  return {
    can_undo: undoCount > 0,
    can_redo: redoCount > 0,
    undo_count: undoCount,
    redo_count: redoCount,
    next_undo: nextUndoRow ? mapUndoRow(nextUndoRow) : null,
    next_redo: nextRedoRow ? mapUndoRow(nextRedoRow) : null,
    recent: recentRows.map(mapUndoRow),
  };
}

async function executeUndoRedo(
  ctx: StoreContext,
  direction: 'undo' | 'redo',
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }> {
  const isUndo = direction === 'undo';
  const row = ctx.queryGet<UndoJournalDbRow>(
    isUndo
      ? 'SELECT * FROM undo_journal WHERE undone = 0 ORDER BY seq DESC LIMIT 1'
      : 'SELECT * FROM undo_journal WHERE undone = 1 ORDER BY seq ASC LIMIT 1',
  );
  if (!row) {
    throw new ValidationError(isUndo ? '没有可撤销的操作' : '没有可重做的操作');
  }

  const before = JSON.parse(row.before_json) as TableSnapshot;
  const after = JSON.parse(row.after_json) as TableSnapshot;

  const transition = ctx.inTransaction(() => {
    const applied = isUndo
      ? applyTableTransition(ctx, after, before)
      : applyTableTransition(ctx, before, after);
    ctx.execRun(
      isUndo
        ? 'UPDATE undo_journal SET undone = 1 WHERE seq = ?'
        : 'UPDATE undo_journal SET undone = 0 WHERE seq = ?',
      row.seq,
    );
    return applied;
  });

  if (
    transition.touchedCardsOrReviews ||
    before.effects?.rebuildEngine ||
    after.effects?.rebuildEngine
  ) {
    await rebuildEngine(ctx);
  } else if (before.effects?.bumpPrediction || after.effects?.bumpPrediction) {
    ctx.bumpPredictionEpoch();
  }

  ctx.invalidateCache();
  ctx.scheduleVaultSync();

  const history = getUndoHistory(ctx);
  const snapshot = await getSnapshotFn();
  return {
    result: {
      ok: true,
      direction,
      action_id: String(row.action_id),
      action_type: String(row.action_type),
      label: String(row.label),
      entity_type: row.entity_type ?? null,
      entity_id: row.entity_id ?? null,
      history,
    },
    snapshot,
  };
}

export function undoLastAction(
  ctx: StoreContext,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }> {
  return executeUndoRedo(ctx, 'undo', getSnapshotFn);
}

export function redoLastAction(
  ctx: StoreContext,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }> {
  return executeUndoRedo(ctx, 'redo', getSnapshotFn);
}
