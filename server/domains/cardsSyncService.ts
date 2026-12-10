import { normalizeClozeSyntax, parseClozeCards } from '../../shared/parser.ts';
import type { CardKind } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import { creationMsForCardRow, DEFAULT_PRESET_ID } from './engineService.ts';
import { captureSingleTableSnapshot, recordUndoAction } from './safetyService.ts';

export interface SyncedCardSpec {
  syncKey: string;
  kind: CardKind;
  clozeIndex: number;
  front: string;
  back: string;
  breadcrumb: string | null;
}

export type SyncedCardScope =
  | { kind: 'note'; noteId: string }
  | { kind: 'topic'; topicId: string; syncKeyPrefix: string };

export interface ExpandedCardSpec {
  clozeIndex: number;
  front: string;
  back: string;
}

interface ExistingSyncedCardRow {
  id: string;
  topic_id: string | null;
  numeric_note_id: number | null;
  sync_key: string | null;
  front: string;
  back: string;
  context_breadcrumb: string | null;
  reps: number;
  suspended: number;
}

const INSERT_CARD_SQL = `INSERT INTO cards (
  id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
  kind, cloze_index, sync_key, front, back, context_breadcrumb,
  block_uid, vocab_word_id, state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
  last_review_at, suspended, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`;

export function insertCardRecord(
  ctx: StoreContext,
  rec: {
    topicId: string | null;
    extractId?: string | null;
    noteId?: string | null;
    numericNoteId: number;
    numericDeckId: number | null;
    kind: CardKind;
    clozeIndex: number;
    syncKey: string | null;
    front: string;
    back: string;
    breadcrumb: string | null;
    blockUid?: string | null;
    vocabWordId?: string | null;
    now: number;
  },
): { id: string; rwkvMeta: RwkvCardMeta } {
  const id = uid('crd');
  const numericId = ctx.nextSeq('card', 101);
  ctx.stmt(INSERT_CARD_SQL).run(
    id, numericId, rec.topicId, rec.extractId ?? null, rec.noteId ?? null,
    rec.numericNoteId, rec.numericDeckId, rec.kind, rec.clozeIndex, rec.syncKey,
    rec.front, rec.back, rec.breadcrumb, rec.blockUid ?? null, rec.vocabWordId ?? null,
    rec.now, rec.now,
  );
  ctx.logEvent('card_create', id, 0);
  return {
    id,
    rwkvMeta: {
      card_id: numericId,
      note_id: rec.numericNoteId,
      deck_id: rec.numericDeckId,
      preset_id: DEFAULT_PRESET_ID,
      card_creation_ms: creationMsForCardRow(ctx, {
        numeric_id: numericId,
        numeric_note_id: rec.numericNoteId,
        created_at: rec.now,
      }),
    },
  };
}

export function withCardsUndo(
  ctx: StoreContext,
  ids: string[],
  actionType: string,
  label: string,
  mutate: () => void,
  recordUndo = true,
): void {
  const beforeSnap = recordUndo && ids.length > 0
    ? captureSingleTableSnapshot(ctx, 'cards', ids, { bumpPrediction: true })
    : null;
  mutate();
  if (beforeSnap) {
    recordUndoAction(ctx, {
      action_type: actionType,
      label,
      entity_type: 'card',
      entity_id: ids[0] ?? null,
      before: beforeSnap,
      after: captureSingleTableSnapshot(ctx, 'cards', ids, { bumpPrediction: true }),
    });
  }
}

export function expandCardSpecs(input: {
  kind: CardKind;
  front: string;
  back?: string;
}): ExpandedCardSpec[] {
  if (input.kind === 'cloze' || input.kind === 'vocab') {
    const parsed = parseClozeCards(input.front);
    if (parsed.length > 0) {
      return parsed.map((p) => ({
        clozeIndex: p.clozeIndex,
        front: p.normalizedTemplate,
        back: input.kind === 'vocab' ? (input.back || p.plainAnswer) : p.plainAnswer,
      }));
    }
    const ans = (input.back || input.front).trim();
    return [{ clozeIndex: 1, front: normalizeClozeSyntax(`{{c1::${ans}}}`), back: ans }];
  }
  return [{ clozeIndex: 1, front: input.front.trim(), back: (input.back || '').trim() }];
}

export function resolveSyncKeys(
  baseKey: string | null | undefined,
  specs: ReadonlyArray<ExpandedCardSpec>,
): Array<string | null> {
  if (!baseKey) return specs.map(() => null);
  if (specs.length === 1) return [baseKey];
  const seen = new Map<number, number>();
  return specs.map((sp) => {
    const occ = seen.get(sp.clozeIndex) ?? 0;
    seen.set(sp.clozeIndex, occ + 1);
    return occ === 0 ? `${baseKey}::c${sp.clozeIndex}` : `${baseKey}::c${sp.clozeIndex}#${occ}`;
  });
}

export function reconcileSyncedCards(
  ctx: StoreContext,
  opts: {
    scope: SyncedCardScope;
    topicId: string | null;
    noteId: string | null;
    numericNoteId: number | null;
    numericDeckId: number | null;
    specs: ReadonlyArray<SyncedCardSpec>;
    reattachDetached?: boolean;
  },
): RwkvCardMeta[] {
  const now = Date.now();
  const regs: RwkvCardMeta[] = [];
  let mutated = false;

  ctx.inTransaction(() => {
    const selectCols = 'id, topic_id, numeric_note_id, sync_key, front, back, context_breadcrumb, reps, suspended';
    const { scope } = opts;
    const rawRows = scope.kind === 'note'
      ? ctx.queryAll<ExistingSyncedCardRow>(`SELECT ${selectCols} FROM cards WHERE note_id = ? AND sync_key IS NOT NULL`, scope.noteId)
      : ctx
          .queryAll<ExistingSyncedCardRow>(`SELECT ${selectCols} FROM cards WHERE topic_id = ? AND sync_key IS NOT NULL`, scope.topicId)
          .filter((row) => row.sync_key !== null && String(row.sync_key).startsWith(scope.syncKeyPrefix));

    const existingByKey = new Map<string, ExistingSyncedCardRow>();
    let resolvedNumericNoteId = opts.numericNoteId;
    for (const row of rawRows) {
      if (row.sync_key) existingByKey.set(String(row.sync_key), row);
      if (resolvedNumericNoteId === null && row.numeric_note_id !== null) resolvedNumericNoteId = Number(row.numeric_note_id);
    }

    const findGlobal = opts.reattachDetached ? ctx.stmt(`SELECT ${selectCols} FROM cards WHERE sync_key = ?`) : null;
    const updateStmt = ctx.stmt('UPDATE cards SET front = ?, back = ?, context_breadcrumb = ?, suspended = 0 WHERE id = ?');
    const reattachStmt = ctx.stmt('UPDATE cards SET topic_id = ?, numeric_deck_id = ?, front = ?, back = ?, context_breadcrumb = ?, suspended = 0 WHERE id = ?');
    const deleteStmt = ctx.stmt('DELETE FROM cards WHERE id = ?');
    const suspendStmt = ctx.stmt('UPDATE cards SET suspended = 1 WHERE id = ?');

    const activeKeys = new Set<string>();
    for (const spec of opts.specs) {
      if (activeKeys.has(spec.syncKey)) continue;
      activeKeys.add(spec.syncKey);
      const found = existingByKey.get(spec.syncKey);
      if (found) {
        const curBreadcrumb = found.context_breadcrumb == null ? null : String(found.context_breadcrumb);
        if (String(found.front) !== spec.front || String(found.back) !== spec.back || curBreadcrumb !== spec.breadcrumb || Number(found.suspended) !== 0) {
          updateStmt.run(spec.front, spec.back, spec.breadcrumb, String(found.id));
          mutated = true;
        }
        continue;
      }

      const detached = findGlobal ? (findGlobal.get(spec.syncKey) as ExistingSyncedCardRow | undefined) : undefined;
      if (detached) {
        if (detached.topic_id === null) {
          reattachStmt.run(opts.topicId, opts.numericDeckId, spec.front, spec.back, spec.breadcrumb, String(detached.id));
          mutated = true;
        }
        continue;
      }

      if (resolvedNumericNoteId === null) resolvedNumericNoteId = ctx.nextSeq('note_source', 1000);
      const inserted = insertCardRecord(ctx, {
        topicId: opts.topicId,
        noteId: opts.noteId,
        numericNoteId: resolvedNumericNoteId,
        numericDeckId: opts.numericDeckId,
        kind: spec.kind,
        clozeIndex: spec.clozeIndex,
        syncKey: spec.syncKey,
        front: spec.front,
        back: spec.back,
        breadcrumb: spec.breadcrumb,
        now,
      });
      regs.push(inserted.rwkvMeta);
      mutated = true;
    }

    for (const row of rawRows) {
      if (!row.sync_key || activeKeys.has(String(row.sync_key))) continue;
      if (Number(row.reps) === 0) {
        deleteStmt.run(row.id);
        mutated = true;
      } else if (Number(row.suspended) === 0) {
        suspendStmt.run(row.id);
        mutated = true;
      }
    }
  });

  if (mutated) ctx.bumpPredictionEpoch();
  return regs;
}
