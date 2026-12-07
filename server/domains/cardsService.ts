import { DAY_MS } from '../../shared/constants.ts';
import { clozeBracketPreview, normalizeClozeSyntax, parseClozeCards } from '../../shared/parser.ts';
import { clampScheduleDays } from '../../shared/supermemo18.ts';
import type { Card, CardKind } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid, type CardRow, type CountRow, type ExtractRow, type IdRow, type NoteRow, type TopicRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { fsrsMemoryStateOf, rowToFsrsCard, toFsrsGrade } from '../scheduler/fsrsAdapter.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import {
  computeFsrsLiveRetrievability, effectiveRecall, getRollingMedianRtMs, listCardsWithLiveRecall,
  patchCompactCardCacheAfterMutation, patchJoinedCardCacheAfterMutation, selectCompactCards,
  selectJoinedCards, sortDueCardsForCognitiveFlow,
} from './cardsQueryService.ts';
import { creationMsForCardRow, DEFAULT_PRESET_ID, rebuildEngine } from './engineService.ts';
import { buildTopicBreadcrumb } from './linksAndSearch.ts';
import {
  captureCardFullSnapshot, captureSingleTableSnapshot, recordRevision, recordUndoAction, softDeleteEntity,
} from './safetyService.ts';
import { topicScopeIds } from './topicsService.ts';

export {
  computeFsrsLiveRetrievability, effectiveRecall, fsrsMemoryStateOf, getRollingMedianRtMs,
  listCardsWithLiveRecall, patchCompactCardCacheAfterMutation, patchJoinedCardCacheAfterMutation,
  rowToFsrsCard, selectCompactCards, selectJoinedCards, sortDueCardsForCognitiveFlow, toFsrsGrade,
};

export interface CreateCardInput {
  topic_id?: string | null;
  extract_id?: string | null;
  note_id?: string | null;
  kind: CardKind;
  front: string;
  back?: string;
  sync_key?: string | null;
  block_uid?: string | null;
  vocab_word_id?: string | null;
}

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

interface ExpandedCardSpec { clozeIndex: number; front: string; back: string }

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

function insertCardRecord(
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

function withCardsUndo(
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

function expandCardSpecs(input: Pick<CreateCardInput, 'kind' | 'front' | 'back'>): ExpandedCardSpec[] {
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

function resolveSyncKeys(baseKey: string | null | undefined, specs: ReadonlyArray<ExpandedCardSpec>): Array<string | null> {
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

export async function createCard(ctx: StoreContext, input: CreateCardInput): Promise<{ cards: Card[] }> {
  return createCardsBatch(ctx, [input]);
}

export async function createCardsBatch(
  ctx: StoreContext,
  inputs: ReadonlyArray<CreateCardInput>,
): Promise<{ cards: Card[] }> {
  if (inputs.length === 0) return { cards: [] };

  const now = Date.now();
  const orderedIds: string[] = [];
  const rwkvRegs: RwkvCardMeta[] = [];

  ctx.inTransaction(() => {
    const syncLookup = ctx.stmt('SELECT id FROM cards WHERE sync_key = ?');
    const topicCache = new Map<string, { numericDeckId: number; breadcrumb: string | null }>();
    const noteCache = new Map<string, { topicId: string | null; numericId: number; title: string }>();

    for (const input of inputs) {
      const specs = expandCardSpecs(input);
      const syncKeys = resolveSyncKeys(input.sync_key, specs);
      const resolved = specs.map((spec, i) => {
        const syncKey = syncKeys[i]!;
        const existing = syncKey ? (syncLookup.get(syncKey) as IdRow | undefined) : undefined;
        return { existingId: existing ? String(existing.id) : undefined, spec, syncKey };
      });
      if (resolved.every((item) => item.existingId !== undefined)) {
        for (const item of resolved) orderedIds.push(item.existingId!);
        continue;
      }

      let topicId = input.topic_id ?? null;
      let numericDeckId: number | null = null;
      let numericNoteId: number | null = null;
      const breadcrumbParts: string[] = [];

      if (input.extract_id) {
        const ex = ctx.queryGet<ExtractRow>('SELECT * FROM extracts WHERE id = ?', input.extract_id);
        if (ex) {
          topicId = topicId ?? ex.topic_id;
          numericNoteId = Number(ex.numeric_source_id);
          ctx.execRun(`UPDATE extracts SET status = 'promoted' WHERE id = ?`, ex.id);
        }
      }
      if (input.note_id) {
        let cachedNote = noteCache.get(input.note_id);
        if (!cachedNote) {
          const n = ctx.queryGet<NoteRow>('SELECT id, topic_id, numeric_id, title FROM notes WHERE id = ?', input.note_id);
          if (n) {
            cachedNote = { topicId: n.topic_id, numericId: Number(n.numeric_id), title: String(n.title) };
            noteCache.set(input.note_id, cachedNote);
          }
        }
        if (cachedNote) {
          topicId = topicId ?? cachedNote.topicId;
          numericNoteId = cachedNote.numericId;
          breadcrumbParts.push(`笔记：${cachedNote.title}`);
        }
      }
      if (topicId) {
        let cachedTopic = topicCache.get(topicId);
        if (!cachedTopic) {
          const t = ctx.queryGet<Pick<TopicRow, 'id' | 'numeric_deck_id'>>('SELECT id, numeric_deck_id FROM topics WHERE id = ?', topicId);
          if (t) {
            cachedTopic = { numericDeckId: Number(t.numeric_deck_id), breadcrumb: buildTopicBreadcrumb(ctx, topicId) };
            topicCache.set(topicId, cachedTopic);
          }
        }
        if (cachedTopic) {
          numericDeckId = cachedTopic.numericDeckId;
          if (cachedTopic.breadcrumb) breadcrumbParts.unshift(cachedTopic.breadcrumb);
        }
      }
      if (input.extract_id) breadcrumbParts.push('摘录');
      if (numericNoteId === null) numericNoteId = ctx.nextSeq('note_source', 1000);
      const breadcrumb = breadcrumbParts.length > 0 ? breadcrumbParts.join(' ▸ ') : null;

      for (const item of resolved) {
        if (item.existingId) {
          orderedIds.push(item.existingId);
          continue;
        }
        const inserted = insertCardRecord(ctx, {
          topicId,
          extractId: input.extract_id ?? null,
          noteId: input.note_id ?? null,
          numericNoteId,
          numericDeckId,
          kind: input.kind,
          clozeIndex: item.spec.clozeIndex,
          syncKey: item.syncKey,
          front: item.spec.front,
          back: item.spec.back,
          breadcrumb,
          blockUid: input.block_uid ?? null,
          vocabWordId: input.vocab_word_id ?? null,
          now,
        });
        orderedIds.push(inserted.id);
        rwkvRegs.push(inserted.rwkvMeta);
      }
    }
  });

  if (rwkvRegs.length > 0) {
    await ctx.engine.registerCards(rwkvRegs);
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
  }
  const fetched = await listCardsWithLiveRecall(ctx, Date.now(), orderedIds);
  const byId = new Map(fetched.map((c) => [c.id, c]));
  return { cards: orderedIds.map((id) => byId.get(id)!).filter(Boolean) };
}

export async function updateCard(
  ctx: StoreContext,
  id: string,
  patch: Partial<{ front: string; back: string; suspended: number; topic_id: string | null }>,
): Promise<Card> {
  const existing = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Card not found: ${id}`);
  const front = patch.front !== undefined ? patch.front.trim() || existing.front : existing.front;
  const back = patch.back !== undefined ? patch.back.trim() : existing.back;
  const suspended = patch.suspended !== undefined ? (patch.suspended ? 1 : 0) : Number(existing.suspended);

  let nextTopicId = existing.topic_id;
  let nextDeckId = existing.numeric_deck_id;
  let nextBreadcrumb = existing.context_breadcrumb;
  if (patch.topic_id !== undefined && patch.topic_id !== existing.topic_id) {
    if (patch.topic_id === null) {
      nextTopicId = null;
      nextDeckId = null;
      nextBreadcrumb = null;
    } else {
      const targetTopic = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', patch.topic_id);
      if (!targetTopic) throw new NotFoundError(`目标父主题不存在: ${patch.topic_id}`);
      nextTopicId = patch.topic_id;
      nextDeckId = Number(targetTopic.numeric_deck_id);
      nextBreadcrumb = buildTopicBreadcrumb(ctx, patch.topic_id);
    }
  }

  const frontChanged = front !== existing.front;
  const backChanged = back !== existing.back;
  const suspendedChanged = suspended !== Number(existing.suspended);
  const changed = frontChanged || backChanged || suspendedChanged || nextTopicId !== existing.topic_id;
  const onlySuspend = suspendedChanged && !frontChanged && !backChanged;

  ctx.inTransaction(() => {
    withCardsUndo(
      ctx,
      [id],
      'card_update',
      onlySuspend ? (suspended ? '暂停卡片' : '恢复卡片') : '更新卡片',
      () => {
        ctx.execRun(
          'UPDATE cards SET front = ?, back = ?, suspended = ?, topic_id = ?, numeric_deck_id = ?, context_breadcrumb = ? WHERE id = ?',
          front, back, suspended, nextTopicId, nextDeckId, nextBreadcrumb, id,
        );
        if (changed) {
          recordRevision(ctx, {
            entity_type: 'card',
            entity_id: id,
            title_before: String(existing.front),
            title_after: front,
            body_before: String(existing.back),
            body_after: back,
            extra_before: { suspended: Number(existing.suspended), topic_id: existing.topic_id ?? null },
            extra_after: { suspended, topic_id: nextTopicId ?? null },
            reason: onlySuspend ? (suspended ? 'suspend' : 'unsuspend') : 'edit',
          });
        }
      },
      changed,
    );
  });
  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  const cards = await listCardsWithLiveRecall(ctx, Date.now(), [id]);
  return cards[0]!;
}

export async function deleteCard(
  ctx: StoreContext,
  id: string,
): Promise<{ deleted: string; rebuilt_reviews: number }> {
  const existing = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', id);
  if (existing) {
    const before = captureCardFullSnapshot(ctx, [id]);
    const preview = clozeBracketPreview(String(existing.front)).replace(/\s+/g, ' ').trim().slice(0, 64);
    softDeleteEntity(ctx, {
      entity_type: 'card',
      entity_id: id,
      title: preview || '记忆卡片',
      summary: `${existing.kind} · 复习 ${Number(existing.reps)} 次`,
      parent_hint: existing.context_breadcrumb ? String(existing.context_breadcrumb) : null,
      action_type: 'card_delete',
      label: '删除卡片',
      before,
      executeDelete: () => ctx.execRun('DELETE FROM cards WHERE id = ?', id),
    });
  } else {
    ctx.execRun('DELETE FROM cards WHERE id = ?', id);
  }
  const reb = await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { deleted: id, rebuilt_reviews: reb.retained_review_count };
}

export async function forgetCard(
  ctx: StoreContext,
  id: string,
): Promise<{ forgotten: string; deleted_reviews: number; rebuilt_reviews: number }> {
  const row = ctx.queryGet<IdRow>('SELECT id FROM cards WHERE id = ?', id);
  if (!row) throw new NotFoundError(`Card not found: ${id}`);

  const deletedReviews = ctx.inTransaction(() => {
    const beforeSnap = captureCardFullSnapshot(ctx, [id]);
    const count = Number(ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', id)?.c || 0);
    ctx.execRun('DELETE FROM review_log WHERE card_id = ?', id);
    ctx.execRun(
      `UPDATE cards
       SET state = 0, due_at = ?, stability = NULL, difficulty = NULL,
           reps = 0, lapses = 0, learning_steps = 0, scheduled_days = 0,
           last_review_at = NULL, suspended = 0, snoozed_until = 0
       WHERE id = ?`,
      Date.now(),
      id,
    );
    recordUndoAction(ctx, {
      action_type: 'card_forget',
      label: '重置卡片记忆进度',
      entity_type: 'card',
      entity_id: id,
      before: beforeSnap,
      after: captureCardFullSnapshot(ctx, [id]),
    });
    return count;
  });

  const reb = await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { forgotten: id, deleted_reviews: deletedReviews, rebuilt_reviews: reb.retained_review_count };
}

export async function snoozeCards(
  ctx: StoreContext,
  input: { cardIds?: string[]; topicId?: string | null; all?: boolean; days: number; spread?: boolean; targetRetention?: number },
): Promise<{ snoozed: number; cleared: number; days: number; first_at: number | null; last_at: number | null }> {
  const days = Math.min(365, Math.max(0, Math.round(Number(input.days) || 0)));
  const now = Date.now();
  const explicit = Boolean(input.cardIds && input.cardIds.length > 0);
  if (!explicit && !input.topicId && !input.all) throw new ValidationError('需要指定卡片、分支或全库');

  const scopeIds = input.topicId ? topicScopeIds(ctx, input.topicId) : null;
  const targetRetention = input.targetRetention ?? ctx.targetRetention;
  const allCards = await listCardsWithLiveRecall(ctx, now, explicit ? input.cardIds : undefined);
  const wanted = explicit ? new Set(input.cardIds) : null;
  const inScope = (card: Card) =>
    !card.suspended &&
    (wanted ? wanted.has(card.id) : scopeIds ? card.topic_id !== null && scopeIds.has(card.topic_id) : true);

  if (days === 0) {
    const cleared = allCards.filter((card) => inScope(card) && card.snoozed_until > 0);
    ctx.inTransaction(() => {
      withCardsUndo(ctx, cleared.map((c) => c.id), 'cards_unsnooze', `取消延迟 ${cleared.length} 张卡片`, () => {
        const stmt = ctx.stmt('UPDATE cards SET snoozed_until = 0 WHERE id = ?');
        for (const card of cleared) stmt.run(card.id);
      });
    });
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
    return { snoozed: 0, cleared: cleared.length, days, first_at: null, last_at: null };
  }

  const candidates = allCards.filter((card) => {
    if (!inScope(card)) return false;
    if (explicit) return true;
    if (card.snoozed_until > now) return false;
    const recall = effectiveRecall(ctx, card);
    return card.reps === 0 || recall === null || recall < targetRetention;
  });
  candidates.sort((a, b) => (effectiveRecall(ctx, a) ?? 2) - (effectiveRecall(ctx, b) ?? 2) || a.created_at - b.created_at);

  const perDay = input.spread === false ? candidates.length : Math.max(1, Math.ceil(candidates.length / days));
  const stamps: number[] = [];
  ctx.inTransaction(() => {
    withCardsUndo(ctx, candidates.map((c) => c.id), 'cards_snooze', `延迟复习 ${candidates.length} 张卡片`, () => {
      const stmt = ctx.stmt('UPDATE cards SET snoozed_until = ? WHERE id = ?');
      candidates.forEach((card, index) => {
        const day = input.spread === false ? days : Math.min(days, Math.floor(index / perDay) + 1);
        const until = now + day * DAY_MS;
        stmt.run(until, card.id);
        stamps.push(until);
      });
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  return {
    snoozed: candidates.length,
    cleared: 0,
    days,
    first_at: stamps.length > 0 ? Math.min(...stamps) : null,
    last_at: stamps.length > 0 ? Math.max(...stamps) : null,
  };
}

export async function scheduleCardInterval(
  ctx: StoreContext,
  id: string,
  days: number,
): Promise<{ card: Card; scheduled_days: number; next_due_at: number }> {
  const existing = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Card not found: ${id}`);

  const safeDays = clampScheduleDays(days);
  const now = Date.now();
  const nextDueAt = now + safeDays * DAY_MS;

  ctx.inTransaction(() => {
    withCardsUndo(ctx, [id], 'card_reschedule', `调整复习间隔 (${safeDays} 天)`, () => {
      ctx.execRun(
        'UPDATE cards SET due_at = ?, scheduled_days = ?, snoozed_until = ?, suspended = 0 WHERE id = ?',
        nextDueAt, safeDays, nextDueAt, id,
      );
      ctx.logEvent('card_reschedule', id, safeDays);
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  const cards = await listCardsWithLiveRecall(ctx, now, [id]);
  return { card: cards[0]!, scheduled_days: safeDays, next_due_at: nextDueAt };
}
