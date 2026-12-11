import { filterCardsBySubset, filterTopicsBySubset } from '../../shared/advancedScheduling.ts';
import { normalizeClozeSyntax, parseClozeCards } from '../../shared/parser.ts';
import type { Card, CardKind, SavedSubset, SubsetRule, SubsetTarget, Topic } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { safeParseJson, uid, type CardRow, type ExtractRow, type NoteRow, type TopicRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import type { RwkvCardMeta } from '../scheduler/types.ts';
import { forgetCard, listCardsWithLiveRecall, updateCard } from './cardsService.ts';
import { creationMsForCardRow, DEFAULT_PRESET_ID } from './engineService.ts';
import { buildTopicBreadcrumb } from './linksAndSearch.ts';
import {
  captureCardFullSnapshot,
  captureSingleTableSnapshot,
  createEmptySnapshot,
  recordRevision,
  recordUndoAction,
  withUndoSuppressedAsync,
} from './safetyService.ts';
import { appendCausalEvent } from './semanticAndSyncService.ts';
import { listTopics } from './topicsService.ts';

interface SavedSubsetRow {
  id: string; name: string; target: string; rules_json: string; pinned: number; created_at: number; updated_at: number;
}

interface SplitCardPlan {
  kind: CardKind; clozeIndex: number; front: string; back: string;
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function cardLiveRecall(c: Card): number | null {
  return finiteOrNull(c.rwkv_recall) ?? finiteOrNull(c.fsrs_retrievability);
}

function evaluateSubsetRow(r: SavedSubsetRow, allTopics: Topic[] | null, allCards: Card[] | null): SavedSubset {
  const target: SubsetTarget = r.target === 'cards' ? 'cards' : 'topics';
  const rules = safeParseJson<SubsetRule[]>(r.rules_json, []);
  let matchCount = 0;
  let avgRecall: number | null = null;
  if (target === 'topics') {
    matchCount = filterTopicsBySubset(allTopics ?? [], rules).length;
  } else {
    const matched = filterCardsBySubset(allCards ?? [], rules);
    matchCount = matched.length;
    let sum = 0;
    let count = 0;
    for (const c of matched) {
      const v = cardLiveRecall(c);
      if (v !== null) {
        sum += v;
        count += 1;
      }
    }
    avgRecall = count > 0 ? Number((sum / count).toFixed(4)) : null;
  }
  return {
    id: String(r.id), name: String(r.name), target, rules, pinned: Boolean(r.pinned),
    match_count: matchCount, avg_recall: avgRecall,
    created_at: Number(r.created_at), updated_at: Number(r.updated_at),
  };
}

export async function listSavedSubsets(ctx: StoreContext): Promise<SavedSubset[]> {
  const rows = ctx.queryAll<SavedSubsetRow>(
    'SELECT * FROM saved_subsets ORDER BY pinned DESC, updated_at DESC',
  );
  if (rows.length === 0) return [];
  const allTopics = rows.some((r) => r.target !== 'cards') ? listTopics(ctx) : null;
  const allCards = rows.some((r) => r.target === 'cards') ? await listCardsWithLiveRecall(ctx) : null;
  return rows.map((r) => evaluateSubsetRow(r, allTopics, allCards));
}

export async function createSavedSubset(
  ctx: StoreContext,
  input: { name: string; target: SubsetTarget; rules: SubsetRule[]; pinned?: boolean },
): Promise<SavedSubset> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new ValidationError('子集名称不能为空');
  const rules = Array.isArray(input.rules) ? input.rules : [];
  if (rules.length === 0) throw new ValidationError('请至少配置一条筛选条件');

  const target: SubsetTarget = input.target === 'cards' ? 'cards' : 'topics';
  const id = uid('sub');
  const now = Date.now();
  const pinned = input.pinned ? 1 : 0;
  const rulesJson = JSON.stringify(rules);
  ctx.execRun(
    `INSERT INTO saved_subsets (id, name, target, rules_json, pinned, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, name, target, rulesJson, pinned, now, now,
  );
  appendCausalEvent(ctx, { entity_type: 'subset', entity_id: id, op: 'upsert', payload: { name, target, rules } });

  const row: SavedSubsetRow = { id, name, target, rules_json: rulesJson, pinned, created_at: now, updated_at: now };
  const allTopics = target === 'topics' ? listTopics(ctx) : null;
  const allCards = target === 'cards' ? await listCardsWithLiveRecall(ctx) : null;
  return evaluateSubsetRow(row, allTopics, allCards);
}

export function deleteSavedSubset(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<SavedSubsetRow>('SELECT * FROM saved_subsets WHERE id = ?', id);
  ctx.inTransaction(() => {
    const beforeSnap = existing ? captureSingleTableSnapshot(ctx, 'saved_subsets', [id]) : null;
    ctx.execRun('DELETE FROM saved_subsets WHERE id = ?', id);
    if (existing && beforeSnap) {
      recordUndoAction(ctx, {
        action_type: 'subset_delete',
        label: `删除保存子集「${existing.name}」`,
        entity_type: 'subset',
        entity_id: id,
        before: beforeSnap,
        after: createEmptySnapshot(),
      });
    }
  });
  appendCausalEvent(ctx, { entity_type: 'subset', entity_id: id, op: 'delete', payload: {} });
  return { deleted: id };
}

export async function getSavedSubsetCards(
  ctx: StoreContext,
  id: string,
): Promise<{ subset: SavedSubset; cards: Card[] }> {
  const row = ctx.queryGet<SavedSubsetRow>('SELECT * FROM saved_subsets WHERE id = ?', id);
  if (!row) throw new NotFoundError(`Saved subset not found: ${id}`);
  const target: SubsetTarget = row.target === 'cards' ? 'cards' : 'topics';
  const rules = safeParseJson<SubsetRule[]>(row.rules_json, []);
  const allCards = await listCardsWithLiveRecall(ctx);
  const allTopics = target === 'topics' ? listTopics(ctx) : null;

  let cards: Card[];
  if (target === 'cards') {
    cards = filterCardsBySubset(allCards, rules).filter((c) => !c.suspended);
  } else {
    const topicIds = new Set(filterTopicsBySubset(allTopics ?? [], rules).map((t) => t.id));
    cards = allCards.filter((c) => !c.suspended && c.topic_id && topicIds.has(c.topic_id));
  }

  cards.sort((a, b) => {
    const ra = a.reps === 0 ? 1.5 : (cardLiveRecall(a) ?? 1.2);
    const rb = b.reps === 0 ? 1.5 : (cardLiveRecall(b) ?? 1.2);
    return ra - rb;
  });

  return { subset: evaluateSubsetRow(row, allTopics, allCards), cards };
}

function buildSplitCardPlans(splitCards?: Array<{ front: string; back: string }>): SplitCardPlan[] {
  const pairs = (splitCards ?? [])
    .map((p) => ({ front: String(p.front ?? '').trim(), back: String(p.back ?? '').trim() }))
    .filter((p) => p.front.length > 0);
  if (pairs.length < 2) throw new ValidationError('拆分顽固卡请至少提供 2 张新的原子卡片');
  const plans: SplitCardPlan[] = [];
  for (const pair of pairs.slice(0, 6)) {
    if (!pair.front.includes('{{c')) {
      plans.push({ kind: 'qa', clozeIndex: 1, front: pair.front, back: pair.back });
      continue;
    }
    const parsed = parseClozeCards(pair.front);
    if (parsed.length > 0) {
      for (const p of parsed) {
        plans.push({ kind: 'cloze', clozeIndex: p.clozeIndex, front: p.normalizedTemplate, back: p.plainAnswer });
      }
    } else {
      const ans = (pair.back || pair.front).trim();
      plans.push({ kind: 'cloze', clozeIndex: 1, front: normalizeClozeSyntax(`{{c1::${ans}}}`), back: ans });
    }
  }
  return plans;
}

function resolveSplitCardContext(ctx: StoreContext, origRow: CardRow) {
  let topicId = origRow.topic_id ?? null;
  let numericDeckId = origRow.numeric_deck_id !== null ? Number(origRow.numeric_deck_id) : null;
  let numericNoteId = origRow.numeric_note_id !== null ? Number(origRow.numeric_note_id) : null;
  let breadcrumb = origRow.context_breadcrumb ?? null;

  if (breadcrumb === null || (topicId && numericDeckId === null) || numericNoteId === null) {
    const parts: string[] = [];
    if (origRow.extract_id) {
      const ex = ctx.queryGet<ExtractRow>('SELECT * FROM extracts WHERE id = ?', origRow.extract_id);
      if (ex) {
        topicId = topicId ?? ex.topic_id;
        numericNoteId = numericNoteId ?? Number(ex.numeric_source_id);
      }
    }
    if (origRow.note_id) {
      const n = ctx.queryGet<NoteRow>('SELECT * FROM notes WHERE id = ?', origRow.note_id);
      if (n) {
        topicId = topicId ?? n.topic_id;
        numericNoteId = numericNoteId ?? Number(n.numeric_id);
        parts.push(`笔记：${n.title}`);
      }
    }
    if (topicId) {
      const t = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', topicId);
      if (t) {
        numericDeckId = numericDeckId ?? Number(t.numeric_deck_id);
        const bc = buildTopicBreadcrumb(ctx, topicId);
        if (bc) parts.unshift(bc);
      }
    }
    if (origRow.extract_id) parts.push('摘录');
    if (numericNoteId === null) numericNoteId = ctx.nextSeq('note_source', 1000);
    if (breadcrumb === null && parts.length > 0) breadcrumb = parts.join(' ▸ ');
  }

  return { topicId, numericDeckId, numericNoteId, breadcrumb };
}

export async function triageLeechCard(
  ctx: StoreContext,
  cardId: string,
  input: {
    action: 'split' | 'rewrite' | 'suspend';
    front?: string;
    back?: string;
    reset_progress?: boolean;
    split_cards?: Array<{ front: string; back: string }>;
  },
): Promise<{ updated_card: Card | null; created_cards: Card[] }> {
  const existing = (await listCardsWithLiveRecall(ctx, Date.now(), [cardId]))[0];
  if (!existing) throw new NotFoundError(`Card not found: ${cardId}`);
  const beforeSnap = captureCardFullSnapshot(ctx, [cardId]);

  if (input.action === 'suspend') {
    const updated = await withUndoSuppressedAsync(ctx, () => updateCard(ctx, cardId, { suspended: 1 }));
    recordUndoAction(ctx, {
      action_type: 'leech_triage_suspend', label: '暂停顽固卡', entity_type: 'card',
      entity_id: cardId, before: beforeSnap, after: captureCardFullSnapshot(ctx, [cardId]),
    });
    return { updated_card: updated, created_cards: [] };
  }

  if (input.action === 'rewrite') {
    const front = (input.front ?? existing.front).trim();
    const back = (input.back ?? existing.back).trim();
    if (!front) throw new ValidationError('正面内容不能为空');
    await withUndoSuppressedAsync(ctx, async () => {
      await updateCard(ctx, cardId, { front, back, suspended: 0 });
      if (input.reset_progress) await forgetCard(ctx, cardId);
    });
    recordUndoAction(ctx, {
      action_type: 'leech_triage_rewrite',
      label: input.reset_progress ? '重写并重置顽固卡' : '重写顽固卡',
      entity_type: 'card', entity_id: cardId, before: beforeSnap, after: captureCardFullSnapshot(ctx, [cardId]),
    });
    const refreshed = await listCardsWithLiveRecall(ctx, Date.now(), [cardId]);
    return { updated_card: refreshed[0] ?? null, created_cards: [] };
  }

  if (input.action !== 'split') {
    throw new ValidationError(`Unsupported triage action: ${String(input.action)}`);
  }

  const cardPlans = buildSplitCardPlans(input.split_cards);
  const now = Date.now();
  const createdIds: string[] = [];
  const rwkvRegs: RwkvCardMeta[] = [];

  ctx.inTransaction(() => {
    const origRow = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', cardId);
    if (!origRow) throw new NotFoundError(`Card not found: ${cardId}`);
    const splitBeforeSnap = captureCardFullSnapshot(ctx, [cardId]);
    const { topicId, numericDeckId, numericNoteId, breadcrumb } = resolveSplitCardContext(ctx, origRow);
    const insertStmt = ctx.stmt(
      `INSERT INTO cards (
        id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
        kind, cloze_index, sync_key, front, back, context_breadcrumb,
        block_uid, vocab_word_id, state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
        last_review_at, suspended, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
    );

    for (const sp of cardPlans) {
      const id = uid('crd');
      const numericId = ctx.nextSeq('card', 101);
      insertStmt.run(
        id, numericId, topicId, origRow.extract_id ?? null, origRow.note_id ?? null,
        numericNoteId, numericDeckId, sp.kind, sp.clozeIndex, null, sp.front, sp.back,
        breadcrumb, origRow.block_uid ?? null, null, now, now,
      );
      createdIds.push(id);
      rwkvRegs.push({
        card_id: numericId, note_id: numericNoteId, deck_id: numericDeckId, preset_id: DEFAULT_PRESET_ID,
        card_creation_ms: creationMsForCardRow(ctx, { numeric_id: numericId, numeric_note_id: numericNoteId, created_at: now }),
      });
      ctx.logEvent('card_create', id, 0);
    }

    ctx.execRun('UPDATE cards SET suspended = 1 WHERE id = ?', cardId);
    if (Number(origRow.suspended) !== 1) {
      recordRevision(ctx, {
        entity_type: 'card', entity_id: cardId,
        title_before: String(origRow.front), title_after: String(origRow.front),
        body_before: String(origRow.back), body_after: String(origRow.back),
        extra_before: { suspended: Number(origRow.suspended), topic_id: origRow.topic_id ?? null },
        extra_after: { suspended: 1, topic_id: origRow.topic_id ?? null },
        reason: 'suspend',
      });
    }

    recordUndoAction(ctx, {
      action_type: 'leech_triage_split', label: `拆分顽固卡 (${createdIds.length} 张)`,
      entity_type: 'card', entity_id: cardId, before: splitBeforeSnap,
      after: captureCardFullSnapshot(ctx, [cardId, ...createdIds]),
    });
  });

  if (rwkvRegs.length > 0) await ctx.engine.registerCards(rwkvRegs);
  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();

  const refreshed = await listCardsWithLiveRecall(ctx, now, [cardId, ...createdIds]);
  const byId = new Map(refreshed.map((c) => [c.id, c]));
  return {
    updated_card: byId.get(cardId) ?? null,
    created_cards: createdIds.map((id) => byId.get(id)!).filter(Boolean),
  };
}
