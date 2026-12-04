import { filterCardsBySubset, filterTopicsBySubset } from '../../shared/advancedScheduling.ts';
import type {
  Card,
  SavedSubset,
  SubsetRule,
  SubsetTarget,
  Topic,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { safeParseJson, uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { createCard, forgetCard, listCardsWithLiveRecall, updateCard } from './cardsService.ts';
import {
  captureCardFullSnapshot,
  captureSingleTableSnapshot,
  createEmptySnapshot,
  recordUndoAction,
  withUndoSuppressedAsync,
} from './safetyService.ts';
import { appendCausalEvent } from './semanticAndSyncService.ts';
import { listTopics } from './topicsService.ts';

interface SavedSubsetRow {
  id: string;
  name: string;
  target: string;
  rules_json: string;
  pinned: number;
  created_at: number;
  updated_at: number;
}

// ---------------------------------------------------------------------------
// Saved Smart Subsets (Persistent Scoped Review Queues)
// ---------------------------------------------------------------------------

function evaluateSubsetRow(
  r: SavedSubsetRow,
  allTopics: Topic[] | null,
  allCards: Card[] | null,
): SavedSubset {
  const target: SubsetTarget = r.target === 'cards' ? 'cards' : 'topics';
  const rules = safeParseJson<SubsetRule[]>(r.rules_json, []);
  if (target === 'topics') {
    const matched = filterTopicsBySubset(allTopics ?? [], rules);
    return {
      id: String(r.id),
      name: String(r.name),
      target,
      rules,
      pinned: Boolean(r.pinned),
      match_count: matched.length,
      avg_recall: null,
      created_at: Number(r.created_at),
      updated_at: Number(r.updated_at),
    };
  }
  const matched = filterCardsBySubset(allCards ?? [], rules);
  let recallSum = 0;
  let recallCount = 0;
  for (const c of matched) {
    const v = c.rwkv_recall ?? c.fsrs_retrievability;
    if (typeof v === 'number' && Number.isFinite(v)) {
      recallSum += v;
      recallCount += 1;
    }
  }
  const avgRecall = recallCount > 0 ? Number((recallSum / recallCount).toFixed(4)) : null;
  return {
    id: String(r.id),
    name: String(r.name),
    target,
    rules,
    pinned: Boolean(r.pinned),
    match_count: matched.length,
    avg_recall: avgRecall,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

export async function listSavedSubsets(ctx: StoreContext): Promise<SavedSubset[]> {
  const rows = ctx.queryAll<SavedSubsetRow>(
    'SELECT * FROM saved_subsets ORDER BY pinned DESC, updated_at DESC',
  );
  if (rows.length === 0) return [];
  const needsTopics = rows.some((r) => r.target !== 'cards');
  const needsCards = rows.some((r) => r.target === 'cards');
  const allTopics = needsTopics ? listTopics(ctx) : null;
  const allCards = needsCards ? await listCardsWithLiveRecall(ctx) : null;
  return rows.map((r) => evaluateSubsetRow(r, allTopics, allCards));
}

export async function createSavedSubset(
  ctx: StoreContext,
  input: { name: string; target: SubsetTarget; rules: SubsetRule[]; pinned?: boolean },
): Promise<SavedSubset> {
  const name = input.name.trim();
  if (!name) throw new ValidationError('子集名称不能为空');
  const rules = Array.isArray(input.rules) ? input.rules : [];
  if (rules.length === 0) throw new ValidationError('请至少配置一条筛选条件');

  const id = uid('sub');
  const now = Date.now();
  const rulesJson = JSON.stringify(rules);
  ctx.execRun(
    `INSERT INTO saved_subsets (id, name, target, rules_json, pinned, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    input.target,
    rulesJson,
    input.pinned ? 1 : 0,
    now,
    now,
  );
  appendCausalEvent(ctx, {
    entity_type: 'subset',
    entity_id: id,
    op: 'upsert',
    payload: { name, target: input.target, rules },
  });

  const row: SavedSubsetRow = {
    id,
    name,
    target: input.target,
    rules_json: rulesJson,
    pinned: input.pinned ? 1 : 0,
    created_at: now,
    updated_at: now,
  };
  const allTopics = input.target === 'topics' ? listTopics(ctx) : null;
  const allCards = input.target === 'cards' ? await listCardsWithLiveRecall(ctx) : null;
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
  appendCausalEvent(ctx, {
    entity_type: 'subset',
    entity_id: id,
    op: 'delete',
    payload: {},
  });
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
    const matchedTopics = filterTopicsBySubset(allTopics ?? [], rules);
    const topicIds = new Set(matchedTopics.map((t) => t.id));
    cards = allCards.filter((c) => !c.suspended && c.topic_id && topicIds.has(c.topic_id));
  }

  cards.sort((a, b) => {
    const ra = a.reps === 0 ? 1.5 : (a.rwkv_recall ?? a.fsrs_retrievability ?? 1.2);
    const rb = b.reps === 0 ? 1.5 : (b.rwkv_recall ?? b.fsrs_retrievability ?? 1.2);
    return ra - rb;
  });

  const subset = evaluateSubsetRow(row, allTopics, allCards);
  return { subset, cards };
}

// ---------------------------------------------------------------------------
// Guided Leech Triage (Split / Rewrite + Mnemonic / Suspend)
// ---------------------------------------------------------------------------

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
  const found = await listCardsWithLiveRecall(ctx, Date.now(), [cardId]);
  const existing = found[0];
  if (!existing) throw new NotFoundError(`Card not found: ${cardId}`);

  const beforeSnap = captureCardFullSnapshot(ctx, [cardId]);

  if (input.action === 'suspend') {
    const updated = await withUndoSuppressedAsync(ctx, () =>
      updateCard(ctx, cardId, { suspended: 1 }),
    );
    const afterSnap = captureCardFullSnapshot(ctx, [cardId]);
    recordUndoAction(ctx, {
      action_type: 'leech_triage_suspend',
      label: '暂停顽固卡',
      entity_type: 'card',
      entity_id: cardId,
      before: beforeSnap,
      after: afterSnap,
    });
    return { updated_card: updated, created_cards: [] };
  }

  if (input.action === 'rewrite') {
    const front = (input.front ?? existing.front).trim();
    const back = (input.back ?? existing.back).trim();
    if (!front) throw new ValidationError('正面内容不能为空');
    await withUndoSuppressedAsync(ctx, async () => {
      await updateCard(ctx, cardId, { front, back, suspended: 0 });
      if (input.reset_progress) {
        await forgetCard(ctx, cardId);
      }
    });
    const afterSnap = captureCardFullSnapshot(ctx, [cardId]);
    recordUndoAction(ctx, {
      action_type: 'leech_triage_rewrite',
      label: input.reset_progress ? '重写并重置顽固卡' : '重写顽固卡',
      entity_type: 'card',
      entity_id: cardId,
      before: beforeSnap,
      after: afterSnap,
    });
    const refreshed = await listCardsWithLiveRecall(ctx, Date.now(), [cardId]);
    return { updated_card: refreshed[0] ?? null, created_cards: [] };
  }

  // action === 'split'
  const pairs = (input.split_cards ?? [])
    .map((p) => ({ front: p.front.trim(), back: p.back.trim() }))
    .filter((p) => p.front.length > 0);
  if (pairs.length < 2) {
    throw new ValidationError('拆分顽固卡请至少提供 2 张新的原子卡片');
  }

  const { created, suspendedOrig } = await withUndoSuppressedAsync(ctx, async () => {
    const createdCards: Card[] = [];
    for (const pair of pairs.slice(0, 6)) {
      const res = await createCard(ctx, {
        topic_id: existing.topic_id,
        extract_id: existing.extract_id,
        note_id: existing.note_id,
        kind: pair.front.includes('{{c') ? 'cloze' : 'qa',
        front: pair.front,
        back: pair.back,
      });
      createdCards.push(...res.cards);
    }
    const suspended = await updateCard(ctx, cardId, { suspended: 1 });
    return { created: createdCards, suspendedOrig: suspended };
  });
  const afterIds = [cardId, ...created.map((card) => card.id)];
  const afterSnap = captureCardFullSnapshot(ctx, afterIds);
  recordUndoAction(ctx, {
    action_type: 'leech_triage_split',
    label: `拆分顽固卡 (${created.length} 张)`,
    entity_type: 'card',
    entity_id: cardId,
    before: beforeSnap,
    after: afterSnap,
  });
  return { updated_card: suspendedOrig, created_cards: created };
}
