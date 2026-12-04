import {
  computeMedianRtMs,
  disperseReviewQueue,
  orderForCognitiveFlow,
} from '../../shared/cognitiveScheduler.ts';
import { DAY_MS } from '../../shared/constants.ts';
import {
  clozeBracketPreview,
  normalizeClozeSyntax,
  parseClozeCards,
} from '../../shared/parser.ts';
import { clampScheduleDays } from '../../shared/supermemo18.ts';
import type { Card, CardKind } from '../../shared/types.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import { PREDICTION_CACHE_TTL_MS, type StoreContext } from '../db/context.ts';
import {
  mapJoinedCardRow,
  uid,
  type CardRow,
  type CountRow,
  type ExtractRow,
  type IdRow,
  type JoinedCardRow,
  type NoteRow,
  type TopicRow,
} from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import {
  fsrsMemoryStateOf,
  rowToFsrsCard,
  toFsrsGrade,
} from '../scheduler/fsrsAdapter.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import {
  creationMsForCardRow,
  DEFAULT_PRESET_ID,
  rebuildEngine,
} from './engineService.ts';
import { buildTopicBreadcrumb } from './linksAndSearch.ts';
import {
  captureCardFullSnapshot,
  captureSingleTableSnapshot,
  recordRevision,
  recordUndoAction,
  softDeleteEntity,
} from './safetyService.ts';
import { topicScopeIds } from './topicsService.ts';

export { fsrsMemoryStateOf, rowToFsrsCard, toFsrsGrade };

export function computeFsrsLiveRetrievability(
  ctx: StoreContext,
  row: CardRow,
  queryTimestampMs: number,
): number | null {
  return ctx.engine.predictFsrs(row, queryTimestampMs);
}

export function effectiveRecall(ctx: StoreContext, card: Card): number | null {
  if (ctx.engine.getEffectiveMode() === 'fsrs-6') {
    return card.fsrs_retrievability;
  }
  return card.rwkv_recall ?? card.fsrs_retrievability;
}

/**
 * Compute the user's rolling personal median reaction time (ms) from recent valid
 * reviews using the LRU prepared-statement cache (`ctx.stmt`). Returns `null` during
 * cold start (< 5 valid samples) so FSRS-6 remains untouched until calibrated.
 */
export function getRollingMedianRtMs(ctx: StoreContext, sampleLimit = 80): number | null {
  const safeLimit = Math.max(5, Math.min(500, Math.trunc(sampleLimit)));
  const rows = ctx
    .stmt(
      `SELECT duration_ms
       FROM review_log
       WHERE duration_ms >= 300 AND duration_ms <= 120000
       ORDER BY reviewed_at DESC, id DESC
       LIMIT ?`,
    )
    .all(safeLimit) as Array<{ duration_ms: number }>;
  return computeMedianRtMs(
    rows.map((r) => Number(r.duration_ms)),
    5,
  );
}

/**
 * Cognitive flow + anti-interference due-queue ordering for live review streams.
 *
 * Keeps `urgentCards` & `unseenCards` cleanly separated for API inspection while
 * constructing a sibling-dispersed, warm-up-primed `stream_queue`. For very large
 * backlogs (> 600 cards), optimizes the actionable head window in O(K * W) so
 * snapshot latency stays sub-millisecond even at 10k-card scale.
 */
export function sortDueCardsForCognitiveFlow(input: {
  urgentCards: ReadonlyArray<Card>;
  unseenCards: ReadonlyArray<Card>;
  includeUnseen: boolean;
  targetRetention: number;
  topicPriorityMap?: ReadonlyMap<string, number>;
  queryTimestampMs: number;
}): Card[] {
  const {
    urgentCards,
    unseenCards,
    includeUnseen,
    targetRetention,
    topicPriorityMap,
    queryTimestampMs,
  } = input;

  const MAX_FULL_DISPERSE = 600;
  const ACTIVE_HEAD_CAP = 240;

  const optimizeSeen = (list: ReadonlyArray<Card>): Card[] => {
    if (list.length <= 1) return [...list];
    if (list.length <= MAX_FULL_DISPERSE) {
      return orderForCognitiveFlow(list, {
        targetRetention,
        topicPriorityById: topicPriorityMap,
        nowMs: queryTimestampMs,
      });
    }
    const head = orderForCognitiveFlow(list.slice(0, ACTIVE_HEAD_CAP), {
      targetRetention,
      topicPriorityById: topicPriorityMap,
      nowMs: queryTimestampMs,
    });
    return [...head, ...list.slice(ACTIVE_HEAD_CAP)];
  };

  const orderedUrgent = optimizeSeen(urgentCards);
  if (!includeUnseen || unseenCards.length === 0) {
    return orderedUrgent;
  }

  const orderedUnseen =
    unseenCards.length <= MAX_FULL_DISPERSE
      ? disperseReviewQueue(unseenCards)
      : [...disperseReviewQueue(unseenCards.slice(0, ACTIVE_HEAD_CAP)), ...unseenCards.slice(ACTIVE_HEAD_CAP)];

  if (orderedUrgent.length === 0) {
    return orderedUnseen;
  }

  // Interleave 3 due review cards : 1 unseen card, then run a final anti-interference
  // pass across the active head so urgent/unseen siblings never collide at the seam.
  const interleaved: Card[] = [];
  let uIdx = 0;
  let nIdx = 0;
  while (uIdx < orderedUrgent.length || nIdx < orderedUnseen.length) {
    for (let k = 0; k < 3 && uIdx < orderedUrgent.length; k++) {
      interleaved.push(orderedUrgent[uIdx++]!);
    }
    if (nIdx < orderedUnseen.length) {
      interleaved.push(orderedUnseen[nIdx++]!);
    }
  }

  // Preserve warm-up cards at the opening while dispersing the active tail against them.
  const warmupCount = orderedUrgent.length >= 4 ? Math.min(2, orderedUrgent.length) : 0;
  const headLimit =
    interleaved.length <= MAX_FULL_DISPERSE ? interleaved.length : ACTIVE_HEAD_CAP;
  if (headLimit <= warmupCount + 1) {
    return interleaved;
  }

  const warmups = interleaved.slice(0, warmupCount);
  const dispersedHead = disperseReviewQueue(interleaved.slice(warmupCount, headLimit), {
    minGap: 3,
    windowSize: 16,
    seedHistory: warmups,
  });

  return headLimit < interleaved.length
    ? [...warmups, ...dispersedHead, ...interleaved.slice(headLimit)]
    : [...warmups, ...dispersedHead];
}

function selectJoinedCards(ctx: StoreContext, cardIds?: string[]): JoinedCardRow[] {
  if (cardIds !== undefined) {
    if (cardIds.length === 0) return [];
    const uniqueIds = Array.from(new Set(cardIds));
    const collected: JoinedCardRow[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const chunkRows = ctx.queryAll<JoinedCardRow>(
        `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
                t.reference AS topic_reference
         FROM cards c
         LEFT JOIN topics t ON t.id = c.topic_id
         LEFT JOIN notes n ON n.id = c.note_id
         WHERE c.id IN (${placeholders})
         ORDER BY c.created_at DESC`,
        ...chunk,
      );
      collected.push(...chunkRows);
    }
    if (uniqueIds.length > SQL_IN_CHUNK_SIZE) {
      collected.sort((a, b) => Number(b.created_at) - Number(a.created_at));
    }
    return collected;
  }

  return ctx.queryAll<JoinedCardRow>(
    `SELECT c.*, COALESCE(t.title, n.title, '独立卡片') AS deck_name,
            t.reference AS topic_reference
     FROM cards c
     LEFT JOIN topics t ON t.id = c.topic_id
     LEFT JOIN notes n ON n.id = c.note_id
     ORDER BY c.created_at DESC`,
  );
}

export async function listCardsWithLiveRecall(
  ctx: StoreContext,
  queryTimestampMs = Date.now(),
  cardIds?: string[],
): Promise<Card[]> {
  const rows = selectJoinedCards(ctx, cardIds);
  if (rows.length === 0) return [];

  let preds: Record<string, number> = {};
  const effectiveMode = ctx.engine.getEffectiveMode();
  if (effectiveMode !== 'fsrs-6') {
    const cacheable = cardIds === undefined;
    const cached =
      cacheable &&
      ctx.predictionCache &&
      ctx.predictionCache.epoch === ctx.predictionEpoch &&
      ctx.predictionCache.mode === effectiveMode &&
      Math.abs(ctx.predictionCache.timestampMs - queryTimestampMs) <= PREDICTION_CACHE_TTL_MS
        ? ctx.predictionCache
        : null;
    if (cached) {
      preds = cached.predictions;
    } else {
      const predRes = await ctx.engine.predictAll(
        queryTimestampMs,
        rows.map((r) => Number(r.numeric_id)),
      );
      preds = predRes.predictions;
      if (cacheable) {
        ctx.predictionCache = {
          epoch: ctx.predictionEpoch,
          mode: effectiveMode,
          timestampMs: queryTimestampMs,
          predictions: preds,
        };
      }
    }
  }

  return rows.map((r) =>
    mapJoinedCardRow(
      r,
      computeFsrsLiveRetrievability(ctx, r, queryTimestampMs),
      preds[String(r.numeric_id)],
    ),
  );
}

export async function createCard(
  ctx: StoreContext,
  input: {
    topic_id?: string | null;
    extract_id?: string | null;
    note_id?: string | null;
    kind: CardKind;
    front: string;
    back?: string;
    sync_key?: string | null;
    block_uid?: string | null;
    vocab_word_id?: string | null;
  },
): Promise<{ cards: Card[] }> {
  if (input.sync_key) {
    const existing = ctx.queryGet<IdRow>('SELECT id FROM cards WHERE sync_key = ?', input.sync_key);
    if (existing) {
      const cards = await listCardsWithLiveRecall(ctx, Date.now(), [String(existing.id)]);
      return { cards };
    }
  }

  const specs: Array<{ clozeIndex: number; front: string; back: string }> = [];
  if (input.kind === 'cloze' || input.kind === 'vocab') {
    const parsed = parseClozeCards(input.front);
    if (parsed.length > 0) {
      for (const p of parsed) {
        specs.push({
          clozeIndex: p.clozeIndex,
          front: p.normalizedTemplate,
          back: input.kind === 'vocab' ? (input.back || p.plainAnswer) : p.plainAnswer,
        });
      }
    } else {
      const ans = (input.back || input.front).trim();
      specs.push({ clozeIndex: 1, front: normalizeClozeSyntax(`{{c1::${ans}}}`), back: ans });
    }
  } else {
    specs.push({ clozeIndex: 1, front: input.front.trim(), back: (input.back || '').trim() });
  }

  const now = Date.now();
  const createdIds: string[] = [];
  const rwkvRegs: RwkvCardMeta[] = [];

  ctx.inTransaction(() => {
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
      const n = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', input.note_id);
      if (n) {
        topicId = topicId ?? n.topic_id;
        numericNoteId = Number(n.numeric_id);
        breadcrumbParts.push(`笔记：${n.title}`);
      }
    }
    if (topicId) {
      const t = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', topicId);
      if (t) {
        numericDeckId = Number(t.numeric_deck_id);
        const bc = buildTopicBreadcrumb(ctx, topicId);
        if (bc) breadcrumbParts.unshift(bc);
      }
    }
    if (input.extract_id) breadcrumbParts.push('摘录');
    if (numericNoteId === null) numericNoteId = ctx.nextSeq('note_source', 1000);
    const breadcrumb = breadcrumbParts.length > 0 ? breadcrumbParts.join(' ▸ ') : null;

    const insertStmt = ctx.stmt(
      `INSERT INTO cards (
        id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
        kind, cloze_index, sync_key, front, back, context_breadcrumb,
        block_uid, vocab_word_id, state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
        last_review_at, suspended, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
    );

    for (const sp of specs) {
      const id = uid('crd');
      const numericId = ctx.nextSeq('card', 101);
      insertStmt.run(
        id,
        numericId,
        topicId,
        input.extract_id ?? null,
        input.note_id ?? null,
        numericNoteId,
        numericDeckId,
        input.kind,
        sp.clozeIndex,
        input.sync_key ?? null,
        sp.front,
        sp.back,
        breadcrumb,
        input.block_uid ?? null,
        input.vocab_word_id ?? null,
        now,
        now,
      );
      createdIds.push(id);
      rwkvRegs.push({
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
      ctx.logEvent('card_create', id, 0);
    }
  });

  await ctx.engine.registerCards(rwkvRegs);
  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  const created = await listCardsWithLiveRecall(ctx, Date.now(), createdIds);
  const byId = new Map(created.map((c) => [c.id, c]));
  return { cards: createdIds.map((id) => byId.get(id)!).filter(Boolean) };
}

export async function createCardsBatch(
  ctx: StoreContext,
  inputs: ReadonlyArray<{
    topic_id?: string | null;
    note_id?: string | null;
    kind: CardKind;
    front: string;
    back?: string;
    sync_key?: string | null;
    block_uid?: string | null;
    vocab_word_id?: string | null;
  }>,
): Promise<{ cards: Card[] }> {
  if (inputs.length === 0) return { cards: [] };

  const now = Date.now();
  const orderedIds: string[] = [];
  const rwkvRegs: RwkvCardMeta[] = [];

  ctx.inTransaction(() => {
    const syncLookup = ctx.stmt('SELECT id FROM cards WHERE sync_key = ?');
    const insertStmt = ctx.stmt(
      `INSERT INTO cards (
        id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
        kind, cloze_index, sync_key, front, back, context_breadcrumb,
        block_uid, vocab_word_id, state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
        last_review_at, suspended, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
    );

    const topicCache = new Map<string, { numericDeckId: number; breadcrumb: string | null }>();
    const noteCache = new Map<string, { topicId: string | null; numericId: number; title: string }>();

    for (const input of inputs) {
      if (input.sync_key) {
        const existing = syncLookup.get(input.sync_key) as IdRow | undefined;
        if (existing) {
          orderedIds.push(String(existing.id));
          continue;
        }
      }

      const specs: Array<{ clozeIndex: number; front: string; back: string }> = [];
      if (input.kind === 'cloze' || input.kind === 'vocab') {
        const parsed = parseClozeCards(input.front);
        if (parsed.length > 0) {
          for (const p of parsed) {
            specs.push({
              clozeIndex: p.clozeIndex,
              front: p.normalizedTemplate,
              back: input.kind === 'vocab' ? (input.back || p.plainAnswer) : p.plainAnswer,
            });
          }
        } else {
          const ans = (input.back || input.front).trim();
          specs.push({ clozeIndex: 1, front: normalizeClozeSyntax(`{{c1::${ans}}}`), back: ans });
        }
      } else {
        specs.push({ clozeIndex: 1, front: input.front.trim(), back: (input.back || '').trim() });
      }

      let topicId = input.topic_id ?? null;
      let numericDeckId: number | null = null;
      let numericNoteId: number | null = null;
      const breadcrumbParts: string[] = [];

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
          const t = ctx.queryGet<Pick<TopicRow, 'id' | 'numeric_deck_id'>>(
            'SELECT id, numeric_deck_id FROM topics WHERE id = ?',
            topicId,
          );
          if (t) {
            cachedTopic = {
              numericDeckId: Number(t.numeric_deck_id),
              breadcrumb: buildTopicBreadcrumb(ctx, topicId),
            };
            topicCache.set(topicId, cachedTopic);
          }
        }
        if (cachedTopic) {
          numericDeckId = cachedTopic.numericDeckId;
          if (cachedTopic.breadcrumb) breadcrumbParts.unshift(cachedTopic.breadcrumb);
        }
      }
      if (numericNoteId === null) numericNoteId = ctx.nextSeq('note_source', 1000);
      const breadcrumb = breadcrumbParts.length > 0 ? breadcrumbParts.join(' ▸ ') : null;

      for (const sp of specs) {
        const id = uid('crd');
        const numericId = ctx.nextSeq('card', 101);
        insertStmt.run(
          id,
          numericId,
          topicId,
          null,
          input.note_id ?? null,
          numericNoteId,
          numericDeckId,
          input.kind,
          sp.clozeIndex,
          input.sync_key ?? null,
          sp.front,
          sp.back,
          breadcrumb,
          input.block_uid ?? null,
          input.vocab_word_id ?? null,
          now,
          now,
        );
        orderedIds.push(id);
        rwkvRegs.push({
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
        ctx.logEvent('card_create', id, 0);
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
  const suspended =
    patch.suspended !== undefined ? (patch.suspended ? 1 : 0) : Number(existing.suspended);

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
  const topicChanged = nextTopicId !== existing.topic_id;

  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'cards', [id], { bumpPrediction: true });
  ctx.execRun(
    'UPDATE cards SET front = ?, back = ?, suspended = ?, topic_id = ?, numeric_deck_id = ?, context_breadcrumb = ? WHERE id = ?',
    front,
    back,
    suspended,
    nextTopicId,
    nextDeckId,
    nextBreadcrumb,
    id,
  );
    if (frontChanged || backChanged || suspendedChanged || topicChanged) {
      recordRevision(ctx, {
        entity_type: 'card',
        entity_id: id,
        title_before: String(existing.front),
        title_after: front,
        body_before: String(existing.back),
        body_after: back,
        extra_before: {
          suspended: Number(existing.suspended),
          topic_id: existing.topic_id ?? null,
        },
        extra_after: {
          suspended,
          topic_id: nextTopicId ?? null,
        },
        reason: suspendedChanged && !frontChanged && !backChanged ? (suspended ? 'suspend' : 'unsuspend') : 'edit',
      });
      const afterSnap = captureSingleTableSnapshot(ctx, 'cards', [id], { bumpPrediction: true });
      const label = suspendedChanged && !frontChanged && !backChanged
        ? suspended
          ? '暂停卡片'
          : '恢复卡片'
        : '更新卡片';
      recordUndoAction(ctx, {
        action_type: 'card_update',
        label,
        entity_type: 'card',
        entity_id: id,
        before: beforeSnap,
        after: afterSnap,
      });
    }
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
    const preview = clozeBracketPreview(String(existing.front))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
    softDeleteEntity(ctx, {
      entity_type: 'card',
      entity_id: id,
      title: preview || '记忆卡片',
      summary: `${existing.kind} · 复习 ${Number(existing.reps)} 次`,
      parent_hint: existing.context_breadcrumb ? String(existing.context_breadcrumb) : null,
      action_type: 'card_delete',
      label: '删除卡片',
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM cards WHERE id = ?', id);
      },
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
    const counts = ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', id);
    const count = Number(counts?.c || 0);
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
    const afterSnap = captureCardFullSnapshot(ctx, [id]);
    recordUndoAction(ctx, {
      action_type: 'card_forget',
      label: '重置卡片记忆进度',
      entity_type: 'card',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
    return count;
  });

  const reb = await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { forgotten: id, deleted_reviews: deletedReviews, rebuilt_reviews: reb.retained_review_count };
}

export async function snoozeCards(
  ctx: StoreContext,
  input: {
    cardIds?: string[];
    topicId?: string | null;
    all?: boolean;
    days: number;
    spread?: boolean;
    targetRetention?: number;
  },
): Promise<{
  snoozed: number;
  cleared: number;
  days: number;
  first_at: number | null;
  last_at: number | null;
}> {
  const days = Math.min(365, Math.max(0, Math.round(Number(input.days) || 0)));
  const now = Date.now();
  const explicit = Boolean(input.cardIds && input.cardIds.length > 0);
  if (!explicit && !input.topicId && !input.all) {
    throw new ValidationError('需要指定卡片、分支或全库');
  }

  const scopeIds = input.topicId ? topicScopeIds(ctx, input.topicId) : null;
  const targetRetention = input.targetRetention ?? ctx.targetRetention;
  const allCards = await listCardsWithLiveRecall(ctx, now, explicit ? input.cardIds : undefined);
  const wanted = explicit ? new Set(input.cardIds) : null;
  const inScope = (card: Card) =>
    !card.suspended &&
    (wanted
      ? wanted.has(card.id)
      : scopeIds
        ? card.topic_id !== null && scopeIds.has(card.topic_id)
        : true);

  if (days === 0) {
    const cleared = allCards.filter((card) => inScope(card) && card.snoozed_until > 0);
    const clearedIds = cleared.map((card) => card.id);
    ctx.inTransaction(() => {
      const beforeSnap =
        clearedIds.length > 0
          ? captureSingleTableSnapshot(ctx, 'cards', clearedIds, { bumpPrediction: true })
          : null;
      const stmt = ctx.stmt('UPDATE cards SET snoozed_until = 0 WHERE id = ?');
      for (const card of cleared) stmt.run(card.id);
      if (beforeSnap) {
        const afterSnap = captureSingleTableSnapshot(ctx, 'cards', clearedIds, { bumpPrediction: true });
        recordUndoAction(ctx, {
          action_type: 'cards_unsnooze',
          label: `取消延迟 ${cleared.length} 张卡片`,
          entity_type: 'card',
          entity_id: clearedIds[0] ?? null,
          before: beforeSnap,
          after: afterSnap,
        });
      }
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
  candidates.sort(
    (a, b) =>
      (effectiveRecall(ctx, a) ?? 2) - (effectiveRecall(ctx, b) ?? 2) ||
      a.created_at - b.created_at,
  );

  const perDay =
    input.spread === false ? candidates.length : Math.max(1, Math.ceil(candidates.length / days));
  const stamps: number[] = [];
  const candidateIds = candidates.map((card) => card.id);

  ctx.inTransaction(() => {
    const beforeSnap =
      candidateIds.length > 0
        ? captureSingleTableSnapshot(ctx, 'cards', candidateIds, { bumpPrediction: true })
        : null;
    const stmt = ctx.stmt('UPDATE cards SET snoozed_until = ? WHERE id = ?');
    candidates.forEach((card, index) => {
      const day = input.spread === false ? days : Math.min(days, Math.floor(index / perDay) + 1);
      const until = now + day * DAY_MS;
      stmt.run(until, card.id);
      stamps.push(until);
    });
    if (beforeSnap) {
      const afterSnap = captureSingleTableSnapshot(ctx, 'cards', candidateIds, { bumpPrediction: true });
      recordUndoAction(ctx, {
        action_type: 'cards_snooze',
        label: `延迟复习 ${candidates.length} 张卡片`,
        entity_type: 'card',
        entity_id: candidateIds[0] ?? null,
        before: beforeSnap,
        after: afterSnap,
      });
    }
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

/**
 * SuperMemo 17/18 non-destructive manual interval reschedule (`Ctrl+J` / `您想选哪个复习间隔？`).
 * Sets due_at / scheduled_days / snoozed_until to `now + days` while preserving DSR memory stability & review history.
 */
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
    const beforeSnap = captureSingleTableSnapshot(ctx, 'cards', [id], { bumpPrediction: true });
    ctx.execRun(
      `UPDATE cards
       SET due_at = ?, scheduled_days = ?, snoozed_until = ?, suspended = 0
       WHERE id = ?`,
      nextDueAt,
      safeDays,
      nextDueAt,
      id,
    );
    ctx.logEvent('card_reschedule', id, safeDays);
    const afterSnap = captureSingleTableSnapshot(ctx, 'cards', [id], { bumpPrediction: true });
    recordUndoAction(ctx, {
      action_type: 'card_reschedule',
      label: `调整复习间隔 (${safeDays} 天)`,
      entity_type: 'card',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  const cards = await listCardsWithLiveRecall(ctx, now, [id]);
  return {
    card: cards[0]!,
    scheduled_days: safeDays,
    next_due_at: nextDueAt,
  };
}
