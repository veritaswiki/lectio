import { clozeBracketPreview } from '../../shared/parser.ts';
import type { Card, CardKind } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow, ExtractRow, IdRow, NoteRow, TopicRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import { fsrsMemoryStateOf, rowToFsrsCard, toFsrsGrade } from '../scheduler/fsrsAdapter.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import {
  computeFsrsLiveRetrievability, effectiveRecall, getRollingMedianRtMs, listCardsWithLiveRecall,
  patchCompactCardCacheAfterMutation, patchJoinedCardCacheAfterMutation, selectCompactCards,
  selectJoinedCards, sortDueCardsForCognitiveFlow,
} from './cardsQueryService.ts';
import { forgetCard, scheduleCardInterval, snoozeCards } from './cardsSchedulingService.ts';
import {
  expandCardSpecs, insertCardRecord, reconcileSyncedCards, resolveSyncKeys, withCardsUndo,
  type SyncedCardScope, type SyncedCardSpec,
} from './cardsSyncService.ts';
import { rebuildEngine } from './engineService.ts';
import { buildTopicBreadcrumb } from './linksAndSearch.ts';
import { captureCardFullSnapshot, recordRevision, softDeleteEntity } from './safetyService.ts';

export {
  computeFsrsLiveRetrievability, effectiveRecall, forgetCard, fsrsMemoryStateOf,
  getRollingMedianRtMs, listCardsWithLiveRecall, patchCompactCardCacheAfterMutation,
  patchJoinedCardCacheAfterMutation, reconcileSyncedCards, rowToFsrsCard, scheduleCardInterval,
  selectCompactCards, selectJoinedCards, snoozeCards, sortDueCardsForCognitiveFlow, toFsrsGrade,
  type SyncedCardScope, type SyncedCardSpec,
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
