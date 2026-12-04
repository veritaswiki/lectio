import type {
  TrashEntityType,
  TrashItem,
  TrashRestoreResult,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid, type CountRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { rebuildEngine } from './engineService.ts';
import {
  applyTableTransition,
  captureExistingMatchingRows,
  cloneRow,
  createEmptySnapshot,
  mergeSnapshots,
  type RowRecord,
  type TableSnapshot,
} from './snapshotEngine.ts';
import { recordUndoAction } from './undoService.ts';

interface TrashItemDbRow {
  id: string;
  entity_type: string;
  entity_id: string;
  title: string;
  summary: string;
  parent_hint: string | null;
  payload_json: string;
  deleted_at: number;
  restored_at: number | null;
}

function mapTrashRow(row: TrashItemDbRow): TrashItem {
  return {
    id: String(row.id),
    entity_type: row.entity_type as TrashEntityType,
    entity_id: String(row.entity_id),
    title: String(row.title),
    summary: String(row.summary ?? ''),
    parent_hint: row.parent_hint ?? null,
    deleted_at: Number(row.deleted_at),
    restored_at:
      row.restored_at !== null && row.restored_at !== undefined ? Number(row.restored_at) : null,
  };
}

export function countTrash(ctx: StoreContext): number {
  const row = ctx.queryGet<CountRow>(
    'SELECT COUNT(*) AS c FROM trash_items WHERE restored_at IS NULL',
  );
  return Number(row?.c ?? 0);
}

export function listTrash(ctx: StoreContext): { items: TrashItem[]; count: number } {
  const rows = ctx.queryAll<TrashItemDbRow>(
    `SELECT * FROM trash_items
     WHERE restored_at IS NULL
     ORDER BY deleted_at DESC, id DESC`,
  );
  const items = rows.map(mapTrashRow);
  return { items, count: items.length };
}

export function insertTrashRecord(
  ctx: StoreContext,
  input: {
    entity_type: TrashEntityType;
    entity_id: string;
    title: string;
    summary?: string;
    parent_hint?: string | null;
    payload: TableSnapshot;
    deleted_at?: number;
  },
): RowRecord {
  const trashId = uid('trh');
  const deletedAt = input.deleted_at ?? Date.now();
  const row: RowRecord = {
    id: trashId,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    title: input.title.trim() || input.entity_id,
    summary: (input.summary ?? '').trim(),
    parent_hint: input.parent_hint ?? null,
    payload_json: JSON.stringify(input.payload),
    deleted_at: deletedAt,
    restored_at: null,
  };
  ctx.execRun(
    `INSERT INTO trash_items (
       id, entity_type, entity_id, title, summary, parent_hint,
       payload_json, deleted_at, restored_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    row.id,
    row.entity_type,
    row.entity_id,
    row.title,
    row.summary,
    row.parent_hint,
    row.payload_json,
    row.deleted_at,
  );
  return row;
}

export function softDeleteEntity<T>(
  ctx: StoreContext,
  input: {
    entity_type: TrashEntityType;
    entity_id: string;
    title: string;
    summary?: string;
    parent_hint?: string | null;
    action_type?: string;
    label: string;
    before: TableSnapshot;
    executeDelete: () => T;
    captureAfter?: () => TableSnapshot;
    recordTrash?: boolean;
  },
): { result: T; trashRow: RowRecord | null } {
  let result!: T;
  let trashRow: RowRecord | null = null;

  ctx.inTransaction(() => {
    result = input.executeDelete();
    if (input.recordTrash !== false) {
      trashRow = insertTrashRecord(ctx, {
        entity_type: input.entity_type,
        entity_id: input.entity_id,
        title: input.title,
        summary: input.summary,
        parent_hint: input.parent_hint,
        payload: input.before,
      });
    }
    const baseAfter = input.captureAfter
      ? input.captureAfter()
      : createEmptySnapshot(input.before.effects);
    const after: TableSnapshot = trashRow
      ? mergeSnapshots(baseAfter, {
          tables: { trash_items: [trashRow] },
          effects: input.before.effects,
        })
      : baseAfter;

    recordUndoAction(ctx, {
      action_type: input.action_type ?? `delete_${input.entity_type}`,
      label: input.label,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      before: input.before,
      after,
    });
  });

  return { result, trashRow };
}

export async function restoreTrashItem(
  ctx: StoreContext,
  trashId: string,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<{ restored: TrashRestoreResult; snapshot: WorkspaceSnapshot }> {
  const trashRow = ctx.queryGet<TrashItemDbRow>('SELECT * FROM trash_items WHERE id = ?', trashId);
  if (!trashRow) {
    throw new NotFoundError(`回收站条目不存在: ${trashId}`);
  }
  if (trashRow.restored_at !== null && trashRow.restored_at !== undefined) {
    throw new ValidationError('该回收站条目已恢复');
  }

  const payload = JSON.parse(trashRow.payload_json) as TableSnapshot;
  const now = Date.now();

  const { touchedCardsOrReviews, restoredRowsCount } = ctx.inTransaction(() => {
    const existingBefore = captureExistingMatchingRows(ctx, payload);
    const beforeTrashRow = cloneRow(trashRow as unknown as Record<string, unknown>);
    const beforeRestore = mergeSnapshots(existingBefore, {
      tables: { trash_items: [beforeTrashRow] },
      effects: payload.effects,
    });

    const applied = applyTableTransition(ctx, existingBefore, payload);
    ctx.execRun('UPDATE trash_items SET restored_at = ? WHERE id = ?', now, trashId);

    const actualAfterEntities = captureExistingMatchingRows(ctx, payload);
    const afterTrashRow = { ...beforeTrashRow, restored_at: now };
    const afterRestore = mergeSnapshots(actualAfterEntities, {
      tables: { trash_items: [afterTrashRow] },
      effects: payload.effects,
    });

    recordUndoAction(ctx, {
      action_type: 'trash_restore',
      label: `从回收站恢复「${trashRow.title}」`,
      entity_type: trashRow.entity_type,
      entity_id: trashRow.entity_id,
      before: beforeRestore,
      after: afterRestore,
    });

    return applied;
  });

  if (touchedCardsOrReviews || payload.effects?.rebuildEngine) {
    await rebuildEngine(ctx);
  } else if (payload.effects?.bumpPrediction) {
    ctx.bumpPredictionEpoch();
  }

  ctx.invalidateCache();
  ctx.scheduleVaultSync();

  const snapshot = await getSnapshotFn();
  return {
    restored: {
      trash_id: String(trashRow.id),
      entity_type: trashRow.entity_type as TrashEntityType,
      entity_id: String(trashRow.entity_id),
      title: String(trashRow.title),
      restored_count: Math.max(1, restoredRowsCount),
    },
    snapshot,
  };
}

export function purgeTrashItem(
  ctx: StoreContext,
  trashId: string,
): { purged: boolean; id: string } {
  const existing = ctx.queryGet<{ id: string }>('SELECT id FROM trash_items WHERE id = ?', trashId);
  if (!existing) {
    return { purged: false, id: trashId };
  }
  ctx.execRun('DELETE FROM trash_items WHERE id = ?', trashId);
  return { purged: true, id: trashId };
}

export function emptyTrash(ctx: StoreContext): { purged_count: number } {
  const countRow = ctx.queryGet<CountRow>(
    'SELECT COUNT(*) AS c FROM trash_items WHERE restored_at IS NULL',
  );
  const count = Number(countRow?.c ?? 0);
  if (count > 0) {
    ctx.execRun('DELETE FROM trash_items WHERE restored_at IS NULL');
  }
  return { purged_count: count };
}
