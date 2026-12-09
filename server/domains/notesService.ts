import { parseNoteInlineCards } from '../../shared/parser.ts';
import type { AtomicNote, Card, NoteRevision } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapNoteRevisionRow, mapNoteRow, uid,
  type IdRow, type NoteRevisionRow, type NoteRow, type NoteWithCountRow, type TopicDeckRow,
} from '../db/rows.ts';
import { deleteWikiLinksForSource, syncWikiLinksForSource } from '../db/wikiLinks.ts';
import { NotFoundError } from '../errors.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import { sanitizeDeterministicVaultId } from '../vault/vaultFormat.ts';
import { listCardsWithLiveRecall, reconcileSyncedCards } from './cardsService.ts';
import { rebuildEngine } from './engineService.ts';
import { buildLinkIndex, buildTopicBreadcrumb, type LinkIndex } from './linksAndSearch.ts';
import { captureNoteFullSnapshot, recordRevision, recordUndoAction, softDeleteEntity } from './safetyService.ts';

function syncNoteInlineCardsInternal(
  ctx: StoreContext,
  noteId: string,
  numericNoteId: number,
  noteTitle: string,
  body: string,
  topicId: string | null,
): RwkvCardMeta[] {
  const parsed = parseNoteInlineCards(noteId, body);
  const deckRow = topicId
    ? ctx.queryGet<TopicDeckRow>('SELECT numeric_deck_id FROM topics WHERE id = ?', topicId)
    : undefined;
  const topicTrail = buildTopicBreadcrumb(ctx, topicId);
  const breadcrumb = topicTrail ? `${topicTrail} ▸ 笔记：${noteTitle}` : `笔记：${noteTitle}`;
  return reconcileSyncedCards(ctx, {
    scope: { kind: 'note', noteId },
    topicId,
    noteId,
    numericNoteId,
    numericDeckId: deckRow ? Number(deckRow.numeric_deck_id) : null,
    specs: parsed.map((spec) => ({
      syncKey: spec.syncKey,
      kind: spec.kind,
      clozeIndex: spec.clozeIndex,
      front: spec.front,
      back: spec.back,
      breadcrumb: spec.contextBreadcrumb ? `${breadcrumb} ▸ ${spec.contextBreadcrumb}` : breadcrumb,
    })),
  });
}

async function hydrateNoteWithCards(
  ctx: StoreContext,
  noteId: string,
  activeOnly: boolean,
): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
  const note = getNote(ctx, noteId)!;
  const sql = activeOnly
    ? 'SELECT id FROM cards WHERE note_id = ? AND suspended = 0'
    : 'SELECT id FROM cards WHERE note_id = ?';
  const cardIds = ctx.queryAll<IdRow>(sql, noteId).map((r) => String(r.id));
  const cards = await listCardsWithLiveRecall(ctx, Date.now(), cardIds);
  return { note, synced_cards: cards };
}

export function createNoteSync(
  ctx: StoreContext,
  input: { id?: string; title: string; body: string; topic_id?: string | null; tags?: string },
): { noteId: string; numericId: number; newCardRegs: RwkvCardMeta[] } {
  return ctx.inTransaction(() => {
    const now = Date.now();
    const safeId = sanitizeDeterministicVaultId(input.id);
    const noteId =
      safeId && !ctx.queryGet<IdRow>('SELECT id FROM notes WHERE id = ?', safeId)
        ? safeId
        : uid('nte');
    const numericId = ctx.nextSeq('note_source', 1000);
    const title = input.title.trim() || '未命名原子笔记';
    const tags = input.tags?.trim() ?? '';

    ctx.execRun(
      `INSERT INTO notes (id, numeric_id, topic_id, title, body, tags, revision_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      noteId, numericId, input.topic_id ?? null, title, input.body, tags, now, now,
    );
    const newCardRegs = syncNoteInlineCardsInternal(ctx, noteId, numericId, title, input.body, input.topic_id ?? null);
    syncWikiLinksForSource(ctx.db, 'note', noteId, input.body);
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
  return rows.map((r) => mapNoteRow(r, index.linksOutFor(String(r.body)), index.linksInFor(String(r.id))));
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
  input: { id?: string; title: string; body: string; topic_id?: string | null; tags?: string },
): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
  const { noteId, newCardRegs } = createNoteSync(ctx, input);
  await ctx.engine.registerCards(newCardRegs);
  ctx.scheduleVaultSync();
  return hydrateNoteWithCards(ctx, noteId, false);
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
  const reason = input.reason?.trim() || '合并演进表述';
  const changed =
    title !== String(existing.title) || input.body !== String(existing.body) || tags !== String(existing.tags ?? '');

  const regs = ctx.inTransaction(() => {
    const beforeSnap = changed ? captureNoteFullSnapshot(ctx, [id]) : null;
    if (input.body !== existing.body) {
      ctx.execRun(
        `INSERT INTO note_revisions (id, note_id, body_before, body_after, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        uid('rev'), id, existing.body, input.body, reason, now,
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
      reason,
      created_at: now,
    });

    ctx.execRun(
      `UPDATE notes SET title = ?, body = ?, tags = ?, revision_count = revision_count + 1, updated_at = ?
       WHERE id = ?`,
      title, input.body, tags, now, id,
    );

    if (input.body !== existing.body) syncWikiLinksForSource(ctx.db, 'note', id, input.body);
    const syncedRegs = syncNoteInlineCardsInternal(ctx, id, Number(existing.numeric_id), title, input.body, existing.topic_id ?? null);

    if (beforeSnap) {
      recordUndoAction(ctx, {
        action_type: 'note_update',
        label: `更新笔记「${title}」`,
        entity_type: 'note',
        entity_id: id,
        before: beforeSnap,
        after: captureNoteFullSnapshot(ctx, [id]),
      });
    }
    return syncedRegs;
  });

  await ctx.engine.registerCards(regs);
  ctx.scheduleVaultSync();
  return hydrateNoteWithCards(ctx, id, true);
}

export function getNoteRevisions(ctx: StoreContext, noteId: string): NoteRevision[] {
  return ctx
    .queryAll<NoteRevisionRow>('SELECT * FROM note_revisions WHERE note_id = ? ORDER BY created_at DESC', noteId)
    .map(mapNoteRevisionRow);
}

export async function deleteNote(ctx: StoreContext, id: string): Promise<{ deleted: string }> {
  const existing = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', id);
  const runDelete = () => {
    deleteWikiLinksForSource(ctx.db, 'note', id);
    ctx.execRun('DELETE FROM notes WHERE id = ?', id);
  };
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
      executeDelete: runDelete,
    });
  } else {
    ctx.inTransaction(runDelete);
  }
  await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { deleted: id };
}
