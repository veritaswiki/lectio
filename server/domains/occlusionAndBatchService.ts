import {
  estimateAutoAFactor,
  filterCardsBySubset,
  filterTopicsBySubset,
} from '../../shared/advancedScheduling.ts';
import {
  clampPriority,
  PRIORITY_DEFAULT,
} from '../../shared/constants.ts';
import {
  buildOcclusionCardPayloads,
  isSafeOcclusionImageUrl,
} from '../../shared/occlusion.ts';
import { computeProtectedAutoPostpone } from '../../shared/supermemo18.ts';
import type {
  Card,
  OcclusionMask,
  OcclusionMode,
  SubsetRule,
  SubsetTarget,
  Topic,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { ValidationError } from '../errors.ts';
import { createCardsBatch, listCardsWithLiveRecall } from './cardsService.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  captureTopicScopeSnapshot,
  createEmptySnapshot,
  recordUndoAction,
  withUndoSuppressed,
  type TableSnapshot,
} from './safetyService.ts';
import { deleteTopic, listTopics, moveTopic, topicScopeIds } from './topicsService.ts';

// ---------------------------------------------------------------------------
// Image Occlusion Cards
// ---------------------------------------------------------------------------

export async function createOcclusionCards(
  ctx: StoreContext,
  input: {
    topic_id?: string | null;
    note_id?: string | null;
    image_url: string;
    image_width?: number;
    image_height?: number;
    mode: OcclusionMode;
    masks: OcclusionMask[];
    title?: string;
  },
): Promise<{ cards: Card[] }> {
  if (!isSafeOcclusionImageUrl(input.image_url)) {
    throw new ValidationError('图像地址无效或不安全，仅支持已上传资产或 http(s) 图片');
  }
  if (!Array.isArray(input.masks) || input.masks.length === 0) {
    throw new ValidationError('请至少绘制一个遮罩区域');
  }
  const compiled = buildOcclusionCardPayloads({
    imageUrl: input.image_url,
    imageWidth: input.image_width,
    imageHeight: input.image_height,
    mode: input.mode,
    masks: input.masks,
    title: input.title,
  });
  if (compiled.length === 0) {
    throw new ValidationError('未能编译有效的遮罩卡片');
  }

  return createCardsBatch(
    ctx,
    compiled.map((item) => ({
      topic_id: input.topic_id ?? null,
      note_id: input.note_id ?? null,
      kind: 'occlusion' as const,
      front: item.front,
      back: item.back,
    })),
  );
}

// ---------------------------------------------------------------------------
// SuperMemo 18 Auto-Queue, Batch Tree Ops, Drill/Advance & Subset Query
// ---------------------------------------------------------------------------

export function batchMutateTopics(
  ctx: StoreContext,
  input: {
    topic_ids: string[];
    action: 'set_priority' | 'move_parent' | 'auto_a_factor' | 'archive' | 'delete';
    priority?: number;
    parent_id?: string | null;
  },
): { affected: number } {
  const ids = Array.from(new Set(input.topic_ids.map((s) => String(s).trim()).filter(Boolean)));
  if (ids.length === 0) {
    throw new ValidationError('请先勾选至少一个材料');
  }

  let affected = 0;
  const now = Date.now();
  ctx.inTransaction(() => {
    if (input.action === 'set_priority') {
      const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
      const prio = clampPriority(input.priority ?? PRIORITY_DEFAULT);
      const stmt = ctx.stmt('UPDATE topics SET priority = ?, updated_at = ? WHERE id = ?');
      for (const id of ids) {
        const res = stmt.run(prio, now, id) as { changes?: number };
        if (Number(res?.changes ?? 0) > 0) affected += 1;
      }
      if (affected > 0) {
        const afterSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
        recordUndoAction(ctx, {
          action_type: 'topics_batch_priority',
          label: `批量调整优先级 (${affected} 篇)`,
          entity_type: 'topic',
          entity_id: ids[0] ?? null,
          before: beforeSnap,
          after: afterSnap,
        });
      }
      return;
    }
    if (input.action === 'archive') {
      const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
      const stmt = ctx.stmt(`UPDATE topics SET status = 'archived', updated_at = ? WHERE id = ?`);
      for (const id of ids) {
        const res = stmt.run(now, id) as { changes?: number };
        if (Number(res?.changes ?? 0) > 0) affected += 1;
      }
      if (affected > 0) {
        const afterSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
        recordUndoAction(ctx, {
          action_type: 'topics_batch_archive',
          label: `批量归档 (${affected} 篇)`,
          entity_type: 'topic',
          entity_id: ids[0] ?? null,
          before: beforeSnap,
          after: afterSnap,
        });
      }
      return;
    }
    if (input.action === 'auto_a_factor') {
      const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
      const lookup = ctx.stmt('SELECT length(body) AS body_len, priority, is_folder FROM topics WHERE id = ?');
      const updateStmt = ctx.stmt('UPDATE topics SET a_factor = ?, updated_at = ? WHERE id = ?');
      for (const id of ids) {
        const row = lookup.get(id) as { body_len: number; priority: number; is_folder: number } | undefined;
        if (row && !row.is_folder) {
          const estimated = estimateAutoAFactor(Number(row.body_len ?? 0), Number(row.priority ?? PRIORITY_DEFAULT));
          updateStmt.run(estimated, now, id);
          affected += 1;
        }
      }
      if (affected > 0) {
        const afterSnap = captureSingleTableSnapshot(ctx, 'topics', ids);
        recordUndoAction(ctx, {
          action_type: 'topics_batch_afactor',
          label: `批量估算 A-Factor (${affected} 篇)`,
          entity_type: 'topic',
          entity_id: ids[0] ?? null,
          before: beforeSnap,
          after: afterSnap,
        });
      }
      return;
    }
    if (input.action === 'move_parent') {
      const targetSiblings = ctx
        .queryAll<{ id: string }>('SELECT id FROM topics WHERE parent_id IS ?', input.parent_id ?? null)
        .map((row) => String(row.id));
      const scopeIds = Array.from(new Set([...ids, ...targetSiblings]));
      const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', scopeIds);
      withUndoSuppressed(ctx, () => {
        for (const id of ids) {
          try {
            moveTopic(ctx, id, { parent_id: input.parent_id ?? null });
            affected += 1;
          } catch {
            // Skip invalid target moves in batch
          }
        }
      });
      if (affected > 0) {
        const afterSnap = captureSingleTableSnapshot(ctx, 'topics', scopeIds);
        recordUndoAction(ctx, {
          action_type: 'topics_batch_move',
          label: `批量移动材料 (${affected} 篇)`,
          entity_type: 'topic',
          entity_id: ids[0] ?? null,
          before: beforeSnap,
          after: afterSnap,
        });
      }
      return;
    }
    if (input.action === 'delete') {
      const captured = captureTopicScopeSnapshot(ctx, ids, { cascade: false });
      const beforeTrashIds = new Set(
        ctx.queryAll<{ id: string }>('SELECT id FROM trash_items').map((row) => String(row.id)),
      );
      withUndoSuppressed(ctx, () => {
        for (const id of ids) {
          try {
            deleteTopic(ctx, id);
            affected += 1;
          } catch {
            // Skip already-deleted children when deleting a folder + children together
          }
        }
      });
      if (affected > 0) {
        const afterTables: TableSnapshot['tables'] = {};
        const survivingTopics = captureRowsByColumn(ctx, 'topics', 'id', captured.affectedTopicIds);
        const survivingCards = captureRowsByColumn(ctx, 'cards', 'id', captured.affectedCardIds);
        const survivingNotes = captureRowsByColumn(ctx, 'notes', 'id', captured.affectedNoteIds);
        const survivingMedia = captureRowsByColumn(ctx, 'media_items', 'id', captured.affectedMediaIds);
        const survivingExams = captureRowsByColumn(ctx, 'exam_plans', 'id', captured.affectedExamIds);
        const survivingTasks = captureRowsByColumn(ctx, 'incremental_tasks', 'id', captured.affectedTaskIds);
        const createdTrash = ctx
          .queryAll<Record<string, unknown>>('SELECT * FROM trash_items')
          .filter((row) => !beforeTrashIds.has(String(row.id)));
        if (survivingTopics.length > 0) afterTables.topics = survivingTopics;
        if (survivingCards.length > 0) afterTables.cards = survivingCards;
        if (survivingNotes.length > 0) afterTables.notes = survivingNotes;
        if (survivingMedia.length > 0) afterTables.media_items = survivingMedia;
        if (survivingExams.length > 0) afterTables.exam_plans = survivingExams;
        if (survivingTasks.length > 0) afterTables.incremental_tasks = survivingTasks;
        if (createdTrash.length > 0) {
          afterTables.trash_items = captureRowsByColumn(
            ctx,
            'trash_items',
            'id',
            createdTrash.map((row) => String(row.id)),
          );
        }
        recordUndoAction(ctx, {
          action_type: 'topics_batch_delete',
          label: `批量删除材料 (${affected} 篇)`,
          entity_type: 'topic',
          entity_id: ids[0] ?? null,
          before: captured.snapshot,
          after:
            Object.keys(afterTables).length > 0
              ? { tables: afterTables, effects: captured.snapshot.effects }
              : createEmptySnapshot(captured.snapshot.effects),
        });
      }
    }
  });
  if (affected > 0) ctx.scheduleVaultSync();
  return { affected };
}

export function runAutoQueueOptimization(
  ctx: StoreContext,
  opts?: { protect_top_percent?: number; daily_budget?: number },
): {
  a_factors_updated: number;
  postponed_count: number;
  protected_count: number;
  protect_top_percent: number;
} {
  const now = Date.now();
  const topics = listTopics(ctx);
  let aFactorsUpdated = 0;
  let postponedCount = 0;
  let protectedCount = 0;
  const protectTopPercent = Math.max(5, Math.min(95, Math.round(opts?.protect_top_percent ?? 30)));
  const dailyBudget = Math.max(1, Math.round(opts?.daily_budget ?? ctx.dailyReadingBudget));

  const candidateIds = topics.filter((item) => !item.is_folder && item.status === 'open').map((item) => item.id);
  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', candidateIds);
    const updateAf = ctx.stmt('UPDATE topics SET a_factor = ?, updated_at = ? WHERE id = ?');
    const updateDue = ctx.stmt('UPDATE topics SET due_at = ?, updated_at = ? WHERE id = ?');
    for (const t of topics) {
      if (t.is_folder || t.status !== 'open') continue;
      const targetAF = estimateAutoAFactor(t.body.length, t.priority);
      if (Math.abs(targetAF - t.a_factor) >= 0.05) {
        updateAf.run(targetAF, now, t.id);
        aFactorsUpdated += 1;
      }
    }

    const plan = computeProtectedAutoPostpone(topics, {
      protectTopPercent,
      dailyBudget,
      nowMs: now,
    });
    protectedCount = plan.protectedCount;
    postponedCount = plan.postponedItems.length;
    for (const item of plan.postponedItems) {
      updateDue.run(item.newDueAt, now, item.topicId);
    }
    if (postponedCount > 0 || aFactorsUpdated > 0) {
      ctx.logEvent('auto_queue_opt', null, 0);
      const afterSnap = captureSingleTableSnapshot(ctx, 'topics', candidateIds);
      recordUndoAction(ctx, {
        action_type: 'auto_queue_opt',
        label: `自动队列优化 (${aFactorsUpdated + postponedCount} 项)`,
        entity_type: 'topic',
        entity_id: candidateIds[0] ?? null,
        before: beforeSnap,
        after: afterSnap,
      });
    }
  });

  ctx.scheduleVaultSync();
  return {
    a_factors_updated: aFactorsUpdated,
    postponed_count: postponedCount,
    protected_count: protectedCount,
    protect_top_percent: protectTopPercent,
  };
}

export async function advanceCards(
  ctx: StoreContext,
  input: { count?: number; topic_id?: string | null },
): Promise<{ advanced_count: number; card_ids: string[] }> {
  const limit = Math.max(1, Math.min(100, Math.round(input.count ?? 10)));
  const now = Date.now();
  const scopeSet = input.topic_id ? topicScopeIds(ctx, input.topic_id) : null;

  const futureRows = ctx.queryAll<{ id: string; topic_id: string | null }>(
    `SELECT id, topic_id FROM cards
     WHERE suspended = 0 AND (due_at > ? OR snoozed_until > ?)
     ORDER BY due_at ASC`,
    now,
    now,
  );

  const picked = futureRows
    .filter((r) => !scopeSet || (r.topic_id && scopeSet.has(String(r.topic_id))))
    .slice(0, limit)
    .map((r) => String(r.id));

  if (picked.length > 0) {
    ctx.inTransaction(() => {
      const beforeSnap = captureSingleTableSnapshot(ctx, 'cards', picked, { bumpPrediction: true });
      const stmt = ctx.stmt('UPDATE cards SET due_at = ?, snoozed_until = 0 WHERE id = ?');
      for (const id of picked) {
        stmt.run(now - 1000, id);
      }
      const afterSnap = captureSingleTableSnapshot(ctx, 'cards', picked, { bumpPrediction: true });
      recordUndoAction(ctx, {
        action_type: 'cards_advance',
        label: `提前复习 ${picked.length} 张卡片`,
        entity_type: 'card',
        entity_id: picked[0] ?? null,
        before: beforeSnap,
        after: afterSnap,
      });
    });
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
  }

  return { advanced_count: picked.length, card_ids: picked };
}

export async function getDrillCards(
  ctx: StoreContext,
  mode: 'final_drill' | 'random_test',
  opts?: { topic_id?: string | null; limit?: number },
): Promise<Card[]> {
  const limit = Math.max(1, Math.min(100, Math.round(opts?.limit ?? 25)));
  const scopeSet = opts?.topic_id ? topicScopeIds(ctx, opts.topic_id) : null;
  const all = await listCardsWithLiveRecall(ctx);
  const scoped = all.filter(
    (c) => !c.suspended && (!scopeSet || (c.topic_id && scopeSet.has(c.topic_id))),
  );

  if (mode === 'final_drill') {
    const lapsedRows = ctx.queryAll<{ card_id: string; last_fail: number }>(
      `SELECT card_id, MAX(reviewed_at) AS last_fail
       FROM review_log
       WHERE rating <= 2
       GROUP BY card_id
       ORDER BY last_fail DESC
       LIMIT ?`,
      limit * 2,
    );
    const failOrder = new Map(lapsedRows.map((r, idx) => [String(r.card_id), idx]));
    const drillPool = scoped.filter((c) => failOrder.has(c.id) || c.lapses > 0);
    drillPool.sort((a, b) => {
      const oa = failOrder.get(a.id) ?? 9999;
      const ob = failOrder.get(b.id) ?? 9999;
      return oa - ob || b.lapses - a.lapses;
    });
    return drillPool.slice(0, limit);
  }

  // random_test: Fisher-Yates shuffle
  const copy = [...scoped];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy.slice(0, limit);
}

export async function querySubset(
  ctx: StoreContext,
  input: { target: SubsetTarget; rules: SubsetRule[] },
): Promise<{ target: SubsetTarget; topics?: Topic[]; cards?: Card[]; count: number }> {
  const rules = Array.isArray(input.rules) ? input.rules : [];
  if (input.target === 'topics') {
    const allTopics = listTopics(ctx);
    const matched = filterTopicsBySubset(allTopics, rules);
    return { target: 'topics', topics: matched, count: matched.length };
  }
  const allCards = await listCardsWithLiveRecall(ctx);
  const matched = filterCardsBySubset(allCards, rules);
  return { target: 'cards', cards: matched, count: matched.length };
}
