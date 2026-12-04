import { parseNoteInlineCards } from '../../shared/parser.ts';
import type {
  AtomicNote,
  Card,
  NoteRevision,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapNoteRevisionRow,
  mapNoteRow,
  uid,
  type IdRow,
  type InlineCardExistingRow,
  type NoteRevisionRow,
  type NoteRow,
  type NoteWithCountRow,
  type TopicDeckRow,
} from '../db/rows.ts';
import {
  deleteWikiLinksForSource,
  syncWikiLinksForSource,
} from '../db/wikiLinks.ts';
import { NotFoundError } from '../errors.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import {
  creationMsForCardRow,
  DEFAULT_PRESET_ID,
  rebuildEngine,
} from './engineService.ts';
import {
  buildLinkIndex,
  buildTopicBreadcrumb,
  type LinkIndex,
} from './linksAndSearch.ts';
import {
  captureNoteFullSnapshot,
  recordRevision,
  recordUndoAction,
  softDeleteEntity,
} from './safetyService.ts';

export function syncNoteInlineCardsInternal(
  ctx: StoreContext,
  noteId: string,
  numericNoteId: number,
  noteTitle: string,
  body: string,
  topicId: string | null,
): RwkvCardMeta[] {
  const parsed = parseNoteInlineCards(noteId, body);
  let numericDeckId: number | null = null;
  if (topicId) {
    const t = ctx.queryGet<TopicDeckRow>(
      'SELECT numeric_deck_id FROM topics WHERE id = ?',
      topicId,
    );
    numericDeckId = t ? Number(t.numeric_deck_id) : null;
  }
  const topicTrail = buildTopicBreadcrumb(ctx, topicId);
  const breadcrumb = topicTrail ? `${topicTrail} ▸ 笔记：${noteTitle}` : `笔记：${noteTitle}`;
  const now = Date.now();
  const regs: RwkvCardMeta[] = [];
  let mutated = false;

  const existingRows = ctx.queryAll<InlineCardExistingRow>(
    'SELECT id, sync_key, reps FROM cards WHERE note_id = ?',
    noteId,
  );
  const existingByKey = new Map<string, { id: string; reps: number }>();
  for (const r of existingRows) {
    if (r.sync_key) existingByKey.set(String(r.sync_key), { id: String(r.id), reps: Number(r.reps) });
  }

  const updateExisting = ctx.stmt(
    'UPDATE cards SET front = ?, back = ?, context_breadcrumb = ? WHERE id = ?',
  );
  const insertCard = ctx.stmt(
    `INSERT INTO cards (
      id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
      kind, cloze_index, sync_key, front, back, context_breadcrumb,
      state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
      last_review_at, suspended, created_at
    ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
  );

  const activeSyncKeys = new Set<string>();
  for (const spec of parsed) {
    activeSyncKeys.add(spec.syncKey);
    const fullBreadcrumb = spec.contextBreadcrumb
      ? `${breadcrumb} ▸ ${spec.contextBreadcrumb}`
      : breadcrumb;
    const found = existingByKey.get(spec.syncKey);
    if (found) {
      updateExisting.run(spec.front, spec.back, fullBreadcrumb, found.id);
    } else {
      const cardId = uid('crd');
      const numericId = ctx.nextSeq('card', 101);
      insertCard.run(
        cardId,
        numericId,
        topicId,
        noteId,
        numericNoteId,
        numericDeckId,
        spec.kind,
        spec.clozeIndex,
        spec.syncKey,
        spec.front,
        spec.back,
        fullBreadcrumb,
        now,
        now,
      );
      regs.push({
        card_id: numericId,
        note_id: numericNoteId,
        deck_id: numericDeckId,
        preset_id: DEFAULT_PRESET_ID,
        card_creation_ms: creationMsForCardRow(ctx, {
          numeric_id: numericId,
          numeric_note_id: numericNoteId,
          created_at: now,
        }),
      });
      mutated = true;
    }
  }

  const deleteOrphan = ctx.stmt('DELETE FROM cards WHERE id = ?');
  const suspendOrphan = ctx.stmt('UPDATE cards SET suspended = 1 WHERE id = ?');
  for (const r of existingRows) {
    if (r.sync_key && !activeSyncKeys.has(String(r.sync_key))) {
      if (Number(r.reps) === 0) {
        deleteOrphan.run(r.id);
      } else {
        suspendOrphan.run(r.id);
      }
      mutated = true;
    }
  }

  if (mutated) {
    ctx.bumpPredictionEpoch();
  }

  return regs;
}

export function createNoteSync(
  ctx: StoreContext,
  input: { title: string; body: string; topic_id?: string | null; tags?: string },
): { noteId: string; numericId: number; newCardRegs: RwkvCardMeta[] } {
  return ctx.inTransaction(() => {
    const now = Date.now();
    const noteId = uid('nte');
    const numericId = ctx.nextSeq('note_source', 1000);
    const title = input.title.trim() || '未命名原子笔记';
    const body = input.body;
    const tags = input.tags?.trim() ?? '';

    ctx.execRun(
      `INSERT INTO notes (id, numeric_id, topic_id, title, body, tags, revision_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      noteId,
      numericId,
      input.topic_id ?? null,
      title,
      body,
      tags,
      now,
      now,
    );

    const newCardRegs = syncNoteInlineCardsInternal(
      ctx,
      noteId,
      numericId,
      title,
      body,
      input.topic_id ?? null,
    );
    syncWikiLinksForSource(ctx.db, 'note', noteId, body);
    return { noteId, numericId, newCardRegs };
  });
}

export function listNotes(ctx: StoreContext, linkIndex?: LinkIndex): AtomicNote[] {
  const rows = ctx.queryAll<NoteWithCountRow>(
    `SELECT n.*,
      COALESCE(cc.generated_card_count, 0) AS generated_card_count
     FROM notes n
     LEFT JOIN (
       SELECT note_id, COUNT(*) AS generated_card_count
       FROM cards
       WHERE note_id IS NOT NULL AND suspended = 0
       GROUP BY note_id
     ) cc ON cc.note_id = n.id
     ORDER BY n.updated_at DESC`,
  );
  const index = linkIndex ?? buildLinkIndex(ctx);
  return rows.map((r) =>
    mapNoteRow(r, index.linksOutFor(String(r.body)), index.linksInFor(String(r.id))),
  );
}

export function getNote(ctx: StoreContext, id: string, linkIndex?: LinkIndex): AtomicNote | null {
  const row = ctx.queryGet<NoteWithCountRow>(
    `SELECT n.*,
      (SELECT COUNT(*) FROM cards c WHERE c.note_id = n.id AND c.suspended = 0) AS generated_card_count
     FROM notes n WHERE n.id = ?`,
    id,
  );
  if (!row) return null;
  const index = linkIndex ?? buildLinkIndex(ctx);
  return mapNoteRow(row, index.linksOutFor(String(row.body)), index.linksInFor(String(row.id)));
}

export async function createNote(
  ctx: StoreContext,
  input: {
    title: string;
    body: string;
    topic_id?: string | null;
    tags?: string;
  },
): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
  const { noteId, newCardRegs } = createNoteSync(ctx, input);
  await ctx.engine.registerCards(newCardRegs);
  ctx.scheduleVaultSync();

  const note = getNote(ctx, noteId)!;
  const cardIdRows = ctx.queryAll<IdRow>('SELECT id FROM cards WHERE note_id = ?', noteId);
  const cards = await listCardsWithLiveRecall(
    ctx,
    Date.now(),
    cardIdRows.map((r) => String(r.id)),
  );
  return { note, synced_cards: cards };
}

export async function updateNote(
  ctx: StoreContext,
  id: string,
  input: { title?: string; body: string; reason?: string; tags?: string },
): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
  const existing = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Note not found: ${id}`);

  const now = Date.now();
  const title = input.title !== undefined ? input.title.trim() || existing.title : existing.title;
  const tags = input.tags !== undefined ? input.tags.trim() : String(existing.tags ?? '');
  const changed =
    title !== String(existing.title) ||
    input.body !== String(existing.body) ||
    tags !== String(existing.tags ?? '');

  const regs = ctx.inTransaction(() => {
    const beforeSnap = changed ? captureNoteFullSnapshot(ctx, [id]) : null;
    if (input.body !== existing.body) {
      ctx.execRun(
        `INSERT INTO note_revisions (id, note_id, body_before, body_after, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        uid('rev'),
        id,
        existing.body,
        input.body,
        input.reason?.trim() || '合并演进表述',
        now,
      );
    }

    recordRevision(ctx, {
      entity_type: 'note',
      entity_id: id,
      title_before: String(existing.title),
      title_after: title,
      body_before: String(existing.body),
      body_after: input.body,
      extra_before: { tags: String(existing.tags ?? '') },
      extra_after: { tags },
      reason: input.reason?.trim() || '合并演进表述',
      created_at: now,
    });

    ctx.execRun(
      `UPDATE notes SET title = ?, body = ?, tags = ?, revision_count = revision_count + 1, updated_at = ?
       WHERE id = ?`,
      title,
      input.body,
      tags,
      now,
      id,
    );

    if (input.body !== existing.body) {
      syncWikiLinksForSource(ctx.db, 'note', id, input.body);
    }

    const syncedRegs = syncNoteInlineCardsInternal(
      ctx,
      id,
      Number(existing.numeric_id),
      title,
      input.body,
      existing.topic_id ?? null,
    );

    if (beforeSnap) {
      const afterSnap = captureNoteFullSnapshot(ctx, [id]);
      recordUndoAction(ctx, {
        action_type: 'note_update',
        label: `更新笔记「${title}」`,
        entity_type: 'note',
        entity_id: id,
        before: beforeSnap,
        after: afterSnap,
      });
    }

    return syncedRegs;
  });

  await ctx.engine.registerCards(regs);
  ctx.scheduleVaultSync();

  const note = getNote(ctx, id)!;
  const cardIdRows = ctx.queryAll<IdRow>(
    'SELECT id FROM cards WHERE note_id = ? AND suspended = 0',
    id,
  );
  const cards = await listCardsWithLiveRecall(
    ctx,
    Date.now(),
    cardIdRows.map((r) => String(r.id)),
  );
  return { note, synced_cards: cards };
}

export function getNoteRevisions(ctx: StoreContext, noteId: string): NoteRevision[] {
  const rows = ctx.queryAll<NoteRevisionRow>(
    'SELECT * FROM note_revisions WHERE note_id = ? ORDER BY created_at DESC',
    noteId,
  );
  return rows.map(mapNoteRevisionRow);
}

export async function deleteNote(ctx: StoreContext, id: string): Promise<{ deleted: string }> {
  const existing = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', id);
  if (existing) {
    const before = captureNoteFullSnapshot(ctx, [id]);
    const cardCount = before.tables.cards?.length ?? 0;
    softDeleteEntity(ctx, {
      entity_type: 'note',
      entity_id: id,
      title: String(existing.title),
      summary: cardCount > 0 ? `含 ${cardCount} 张内联卡片` : '原子笔记',
      action_type: 'note_delete',
      label: `删除笔记「${existing.title}」`,
      before,
      executeDelete: () => {
        deleteWikiLinksForSource(ctx.db, 'note', id);
        ctx.execRun('DELETE FROM notes WHERE id = ?', id);
      },
    });
  } else {
    ctx.inTransaction(() => {
      deleteWikiLinksForSource(ctx.db, 'note', id);
      ctx.execRun('DELETE FROM notes WHERE id = ?', id);
    });
  }
  await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { deleted: id };
}
