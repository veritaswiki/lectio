import type {
  EntityRevision,
  RevisionEntityType,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  uid,
  type CardRow,
  type NoteRevisionRow,
  type NoteRow,
  type TopicRow,
} from '../db/rows.ts';
import { syncWikiLinksForSource } from '../db/wikiLinks.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import {
  captureRowsByColumn,
  captureWikiLinks,
  type TableSnapshot,
} from './snapshotEngine.ts';
import { syncBlocks } from './topicsBlocks.ts';
import { recordUndoAction } from './undoService.ts';

interface EntityRevisionDbRow {
  id: string;
  entity_type: string;
  entity_id: string;
  title_before: string;
  title_after: string;
  body_before: string;
  body_after: string;
  extra_before_json: string | null;
  extra_after_json: string | null;
  reason: string;
  created_at: number;
}

const MAX_REVISIONS_PER_ENTITY = 120;

function mapRevisionRow(row: EntityRevisionDbRow): EntityRevision {
  return {
    id: String(row.id),
    entity_type: row.entity_type as RevisionEntityType,
    entity_id: String(row.entity_id),
    title_before: String(row.title_before ?? ''),
    title_after: String(row.title_after ?? ''),
    body_before: String(row.body_before ?? ''),
    body_after: String(row.body_after ?? ''),
    extra_before_json: row.extra_before_json ?? null,
    extra_after_json: row.extra_after_json ?? null,
    reason: String(row.reason ?? ''),
    created_at: Number(row.created_at),
  };
}

function parseExtraJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function recordRevision(
  ctx: StoreContext,
  input: {
    entity_type: RevisionEntityType;
    entity_id: string;
    title_before: string;
    title_after: string;
    body_before: string;
    body_after: string;
    extra_before?: Record<string, unknown> | null;
    extra_after?: Record<string, unknown> | null;
    reason: string;
    created_at?: number;
  },
): EntityRevision | null {
  const extraBeforeJson =
    input.extra_before !== undefined && input.extra_before !== null
      ? JSON.stringify(input.extra_before)
      : null;
  const extraAfterJson =
    input.extra_after !== undefined && input.extra_after !== null
      ? JSON.stringify(input.extra_after)
      : null;

  if (
    input.title_before === input.title_after &&
    input.body_before === input.body_after &&
    extraBeforeJson === extraAfterJson
  ) {
    return null;
  }

  const id = uid('erev');
  const createdAt = input.created_at ?? Date.now();
  ctx.inTransaction(() => {
    ctx.execRun(
      `INSERT INTO entity_revisions (
         id, entity_type, entity_id,
         title_before, title_after, body_before, body_after,
         extra_before_json, extra_after_json, reason, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.entity_type,
      input.entity_id,
      input.title_before,
      input.title_after,
      input.body_before,
      input.body_after,
      extraBeforeJson,
      extraAfterJson,
      input.reason,
      createdAt,
    );

    ctx.execRun(
      `DELETE FROM entity_revisions
       WHERE entity_type = ? AND entity_id = ?
         AND id NOT IN (
           SELECT id FROM entity_revisions
           WHERE entity_type = ? AND entity_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
         )`,
      input.entity_type,
      input.entity_id,
      input.entity_type,
      input.entity_id,
      MAX_REVISIONS_PER_ENTITY,
    );
  });

  return {
    id,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    title_before: input.title_before,
    title_after: input.title_after,
    body_before: input.body_before,
    body_after: input.body_after,
    extra_before_json: extraBeforeJson,
    extra_after_json: extraAfterJson,
    reason: input.reason,
    created_at: createdAt,
  };
}

export function listRevisions(
  ctx: StoreContext,
  entityType: RevisionEntityType,
  entityId: string,
  limit = 50,
): { revisions: EntityRevision[] } {
  if (entityType !== 'topic' && entityType !== 'card' && entityType !== 'note') {
    throw new ValidationError('entity_type 必须是 topic | card | note');
  }
  const safeLimit = Math.max(1, Math.min(200, Math.round(limit || 50)));
  const rows = ctx.queryAll<EntityRevisionDbRow>(
    `SELECT * FROM entity_revisions
     WHERE entity_type = ? AND entity_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    entityType,
    entityId,
    safeLimit,
  );
  const revisions = rows.map(mapRevisionRow);

  if (entityType === 'note') {
    const noteRow = ctx.queryGet<{ title: string }>('SELECT title FROM notes WHERE id = ?', entityId);
    const noteTitle = noteRow ? String(noteRow.title) : '';
    const legacyRows = ctx.queryAll<NoteRevisionRow>(
      `SELECT * FROM note_revisions
       WHERE note_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
      entityId,
      safeLimit,
    );
    const fingerprints = new Set(
      revisions.map((rev) => `${rev.created_at}|${rev.body_before}|${rev.body_after}`),
    );
    const seenIds = new Set(revisions.map((rev) => rev.id));
    for (const legacy of legacyRows) {
      const key = `${Number(legacy.created_at)}|${String(legacy.body_before)}|${String(legacy.body_after)}`;
      if (seenIds.has(String(legacy.id)) || fingerprints.has(key)) continue;
      revisions.push({
        id: String(legacy.id),
        entity_type: 'note',
        entity_id: String(legacy.note_id),
        title_before: noteTitle,
        title_after: noteTitle,
        body_before: String(legacy.body_before),
        body_after: String(legacy.body_after),
        extra_before_json: null,
        extra_after_json: null,
        reason: legacy.reason ? String(legacy.reason) : '历史演进',
        created_at: Number(legacy.created_at),
      });
    }
    revisions.sort((first, second) => second.created_at - first.created_at);
  }

  return { revisions: revisions.slice(0, safeLimit) };
}

function loadRevisionTarget(ctx: StoreContext, revisionId: string): EntityRevision {
  const row = ctx.queryGet<EntityRevisionDbRow>(
    'SELECT * FROM entity_revisions WHERE id = ?',
    revisionId,
  );
  if (row) return mapRevisionRow(row);

  const legacy = ctx.queryGet<NoteRevisionRow>(
    'SELECT * FROM note_revisions WHERE id = ?',
    revisionId,
  );
  if (legacy) {
    const noteRow = ctx.queryGet<{ title: string }>(
      'SELECT title FROM notes WHERE id = ?',
      legacy.note_id,
    );
    const noteTitle = noteRow ? String(noteRow.title) : '';
    return {
      id: String(legacy.id),
      entity_type: 'note',
      entity_id: String(legacy.note_id),
      title_before: noteTitle,
      title_after: noteTitle,
      body_before: String(legacy.body_before),
      body_after: String(legacy.body_after),
      extra_before_json: null,
      extra_after_json: null,
      reason: legacy.reason ? String(legacy.reason) : '',
      created_at: Number(legacy.created_at),
    };
  }

  throw new NotFoundError(`版本记录不存在: ${revisionId}`);
}

function restoreTopicRevision(
  ctx: StoreContext,
  target: EntityRevision,
  extraBefore: Record<string, unknown> | null,
  now: number,
): void {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', target.entity_id);
  if (!existing) {
    throw new NotFoundError(`目标主题已不存在: ${target.entity_id}`);
  }

  const nextTitle = target.title_before.trim() || String(existing.title);
  const nextBody = target.body_before;
  const nextStatus =
    typeof extraBefore?.status === 'string' &&
    (extraBefore.status === 'open' || extraBefore.status === 'done' || extraBefore.status === 'archived')
      ? extraBefore.status
      : existing.status;
  const nextReference =
    typeof extraBefore?.reference === 'string'
      ? extraBefore.reference
      : String(existing.reference ?? '');

  ctx.inTransaction(() => {
    const beforeSnap: TableSnapshot = {
      tables: {
        topics: captureRowsByColumn(ctx, 'topics', 'id', [target.entity_id]),
        topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [target.entity_id]),
        wiki_links: captureWikiLinks(ctx, 'topic', [target.entity_id]),
      },
    };

    ctx.execRun(
      `UPDATE topics
       SET title = ?, body = ?, reference = ?, status = ?, updated_at = ?, last_edited_at = ?
       WHERE id = ?`,
      nextTitle,
      nextBody,
      nextReference,
      nextStatus,
      now,
      now,
      target.entity_id,
    );
    syncBlocks(ctx, target.entity_id, nextBody);
    // INVARIANT: I5 invalidate stale outliner_blocks projection when topic revision is restored
    ctx.execRun('DELETE FROM outliner_blocks WHERE doc_id = ?', target.entity_id);
    if (!Number(existing.is_folder)) {
      syncWikiLinksForSource(ctx, 'topic', target.entity_id, nextBody);
    }

    recordRevision(ctx, {
      entity_type: 'topic',
      entity_id: target.entity_id,
      title_before: String(existing.title),
      title_after: nextTitle,
      body_before: String(existing.body),
      body_after: nextBody,
      extra_before: { status: existing.status, reference: existing.reference },
      extra_after: { status: nextStatus, reference: nextReference },
      reason: 'restore_revision',
      created_at: now,
    });

    const afterSnap: TableSnapshot = {
      tables: {
        topics: captureRowsByColumn(ctx, 'topics', 'id', [target.entity_id]),
        topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [target.entity_id]),
        wiki_links: captureWikiLinks(ctx, 'topic', [target.entity_id]),
      },
    };

    recordUndoAction(ctx, {
      action_type: 'restore_revision',
      label: `恢复主题版本「${nextTitle}」`,
      entity_type: 'topic',
      entity_id: target.entity_id,
      before: beforeSnap,
      after: afterSnap,
    });
  });
}

function restoreCardRevision(
  ctx: StoreContext,
  target: EntityRevision,
  extraBefore: Record<string, unknown> | null,
  now: number,
): void {
  const existing = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', target.entity_id);
  if (!existing) {
    throw new NotFoundError(`目标卡片已不存在: ${target.entity_id}`);
  }

  const nextFront = target.title_before.trim() || String(existing.front);
  const nextBack = target.body_before;
  const nextSuspended =
    typeof extraBefore?.suspended === 'number'
      ? extraBefore.suspended
        ? 1
        : 0
      : Number(existing.suspended);

  ctx.inTransaction(() => {
    const beforeSnap: TableSnapshot = {
      tables: { cards: captureRowsByColumn(ctx, 'cards', 'id', [target.entity_id]) },
      effects: { bumpPrediction: true },
    };

    ctx.execRun(
      'UPDATE cards SET front = ?, back = ?, suspended = ? WHERE id = ?',
      nextFront,
      nextBack,
      nextSuspended,
      target.entity_id,
    );

    recordRevision(ctx, {
      entity_type: 'card',
      entity_id: target.entity_id,
      title_before: String(existing.front),
      title_after: nextFront,
      body_before: String(existing.back),
      body_after: nextBack,
      extra_before: { suspended: Number(existing.suspended), topic_id: existing.topic_id },
      extra_after: { suspended: nextSuspended, topic_id: existing.topic_id },
      reason: 'restore_revision',
      created_at: now,
    });

    const afterSnap: TableSnapshot = {
      tables: { cards: captureRowsByColumn(ctx, 'cards', 'id', [target.entity_id]) },
      effects: { bumpPrediction: true },
    };

    recordUndoAction(ctx, {
      action_type: 'restore_revision',
      label: '恢复卡片版本',
      entity_type: 'card',
      entity_id: target.entity_id,
      before: beforeSnap,
      after: afterSnap,
    });
  });
}

function restoreNoteRevision(
  ctx: StoreContext,
  target: EntityRevision,
  extraBefore: Record<string, unknown> | null,
  now: number,
): void {
  const existing = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', target.entity_id);
  if (!existing) {
    throw new NotFoundError(`目标笔记已不存在: ${target.entity_id}`);
  }

  const nextTitle = target.title_before.trim() || String(existing.title);
  const nextBody = target.body_before;
  const nextTags =
    typeof extraBefore?.tags === 'string' ? extraBefore.tags : String(existing.tags ?? '');

  ctx.inTransaction(() => {
    const beforeSnap: TableSnapshot = {
      tables: {
        notes: captureRowsByColumn(ctx, 'notes', 'id', [target.entity_id]),
        wiki_links: captureWikiLinks(ctx, 'note', [target.entity_id]),
      },
    };

    if (nextBody !== existing.body) {
      ctx.execRun(
        `INSERT INTO note_revisions (id, note_id, body_before, body_after, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        uid('rev'),
        target.entity_id,
        existing.body,
        nextBody,
        'restore_revision',
        now,
      );
    }

    ctx.execRun(
      `UPDATE notes
       SET title = ?, body = ?, tags = ?, revision_count = revision_count + 1, updated_at = ?
       WHERE id = ?`,
      nextTitle,
      nextBody,
      nextTags,
      now,
      target.entity_id,
    );
    syncWikiLinksForSource(ctx, 'note', target.entity_id, nextBody);

    recordRevision(ctx, {
      entity_type: 'note',
      entity_id: target.entity_id,
      title_before: String(existing.title),
      title_after: nextTitle,
      body_before: String(existing.body),
      body_after: nextBody,
      extra_before: { tags: existing.tags ?? '' },
      extra_after: { tags: nextTags },
      reason: 'restore_revision',
      created_at: now,
    });

    const afterSnap: TableSnapshot = {
      tables: {
        notes: captureRowsByColumn(ctx, 'notes', 'id', [target.entity_id]),
        wiki_links: captureWikiLinks(ctx, 'note', [target.entity_id]),
      },
    };

    recordUndoAction(ctx, {
      action_type: 'restore_revision',
      label: `恢复笔记版本「${nextTitle}」`,
      entity_type: 'note',
      entity_id: target.entity_id,
      before: beforeSnap,
      after: afterSnap,
    });
  });
}

export async function restoreRevision(
  ctx: StoreContext,
  revisionId: string,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<{ restored: EntityRevision; snapshot: WorkspaceSnapshot }> {
  const target = loadRevisionTarget(ctx, revisionId);
  const extraBefore = parseExtraJson(target.extra_before_json);
  const now = Date.now();
  let bumpedPrediction = false;

  if (target.entity_type === 'topic') {
    restoreTopicRevision(ctx, target, extraBefore, now);
  } else if (target.entity_type === 'card') {
    restoreCardRevision(ctx, target, extraBefore, now);
    bumpedPrediction = true;
  } else if (target.entity_type === 'note') {
    restoreNoteRevision(ctx, target, extraBefore, now);
  }

  if (bumpedPrediction) ctx.bumpPredictionEpoch();
  ctx.invalidateCache();
  ctx.scheduleVaultSync();

  const snapshot = await getSnapshotFn();
  return { restored: target, snapshot };
}
