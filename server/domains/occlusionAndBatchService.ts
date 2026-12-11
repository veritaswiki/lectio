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

type BatchTopicAction = 'set_priority' | 'move_parent' | 'auto_a_factor' | 'archive' | 'delete';

const DELETE_SURVIVAL_TABLES = [
  ['topics', 'affectedTopicIds'],
  ['cards', 'affectedCardIds'],
  ['notes', 'affectedNoteIds'],
  ['media_items', 'affectedMediaIds'],
  ['exam_plans', 'affectedExamIds'],
  ['incremental_tasks', 'affectedTaskIds'],
] as const;

function clampFiniteInt(val: number | undefined, fallback: number, min: number, max: number): number {
  const base = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  return Math.max(min, Math.min(max, Math.round(base)));
}

function runTrackedTopicsBatch(
  ctx: StoreContext,
  ids: string[],
  scopeIds: string[],
  actionType: string,
  labelFor: (affected: number) => string,
  mutate: () => number,
): number {
  const before = captureSingleTableSnapshot(ctx, 'topics', scopeIds);
  const affected = mutate();
  if (affected > 0) {
    recordUndoAction(ctx, {
      action_type: actionType,
      label: labelFor(affected),
      entity_type: 'topic',
      entity_id: ids[0] ?? null,
      before,
      after: captureSingleTableSnapshot(ctx, 'topics', scopeIds),
    });
  }
  return affected;
}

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

export function batchMutateTopics(
  ctx: StoreContext,
  input: {
    topic_ids: string[];
    action: BatchTopicAction;
    priority?: number;
    parent_id?: string | null;
  },
): { affected: number } {
  const ids = Array.from(new Set((input.topic_ids ?? []).map((s) => String(s).trim()).filter(Boolean)));
  if (ids.length === 0) {
    throw new ValidationError('请先勾选至少一个材料');
  }

  let affected = 0;
  const now = Date.now();
  ctx.inTransaction(() => {
    if (input.action === 'set_priority') {
      const rawPrio = typeof input.priority === 'number' && Number.isFinite(input.priority) ? input.priority : PRIORITY_DEFAULT;
      const prio = clampPriority(rawPrio);
      const stmt = ctx.stmt('UPDATE topics SET priority = ?, updated_at = ? WHERE id = ?');
      affected = runTrackedTopicsBatch(ctx, ids, ids, 'topics_batch_priority', (n) => `批量调整优先级 (${n} 篇)`, () => {
        let count = 0;
        for (const id of ids) {
          const res = stmt.run(prio, now, id) as { changes?: number };
          if (Number(res?.changes ?? 0) > 0) count += 1;
        }
        return count;
      });
      return;
    }
    if (input.action === 'archive') {
      const stmt = ctx.stmt(`UPDATE topics SET status = 'archived', updated_at = ? WHERE id = ?`);
      affected = runTrackedTopicsBatch(ctx, ids, ids, 'topics_batch_archive', (n) => `批量归档 (${n} 篇)`, () => {
        let count = 0;
        for (const id of ids) {
          const res = stmt.run(now, id) as { changes?: number };
          if (Number(res?.changes ?? 0) > 0) count += 1;
        }
        return count;
      });
      return;
    }
    if (input.action === 'auto_a_factor') {
      const lookup = ctx.stmt('SELECT length(body) AS body_len, priority, is_folder FROM topics WHERE id = ?');
      const updateStmt = ctx.stmt('UPDATE topics SET a_factor = ?, updated_at = ? WHERE id = ?');
      affected = runTrackedTopicsBatch(ctx, ids, ids, 'topics_batch_afactor', (n) => `批量估算 A-Factor (${n} 篇)`, () => {
        let count = 0;
        for (const id of ids) {
          const row = lookup.get(id) as { body_len: number; priority: number; is_folder: number } | undefined;
          if (row && !row.is_folder) {
            const estimated = estimateAutoAFactor(Number(row.body_len ?? 0), Number(row.priority ?? PRIORITY_DEFAULT));
            updateStmt.run(estimated, now, id);
            count += 1;
          }
        }
        return count;
      });
      return;
    }
    if (input.action === 'move_parent') {
      const targetSiblings = ctx
        .queryAll<{ id: string }>('SELECT id FROM topics WHERE parent_id IS ?', input.parent_id ?? null)
        .map((row) => String(row.id));
      const scopeIds = Array.from(new Set([...ids, ...targetSiblings]));
      affected = runTrackedTopicsBatch(ctx, ids, scopeIds, 'topics_batch_move', (n) => `批量移动材料 (${n} 篇)`, () => {
        let count = 0;
        withUndoSuppressed(ctx, () => {
          for (const id of ids) {
            try {
              moveTopic(ctx, id, { parent_id: input.parent_id ?? null });
              count += 1;
            } catch {
            }
          }
        });
        return count;
      });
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
          }
        }
      });
      if (affected > 0) {
        const afterTables: TableSnapshot['tables'] = {};
        for (const [tableName, key] of DELETE_SURVIVAL_TABLES) {
          const surviving = captureRowsByColumn(ctx, tableName, 'id', captured[key]);
          if (surviving.length > 0) afterTables[tableName] = surviving;
        }
        const createdTrashIds = ctx
          .queryAll<{ id: string }>('SELECT id FROM trash_items')
          .map((row) => String(row.id))
          .filter((id) => !beforeTrashIds.has(id));
        if (createdTrashIds.length > 0) {
          afterTables.trash_items = captureRowsByColumn(ctx, 'trash_items', 'id', createdTrashIds);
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
      return;
    }
    throw new ValidationError('不支持的批量操作');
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
  const protectTopPercent = clampFiniteInt(opts?.protect_top_percent, 30, 5, 95);
  const dailyBudget = clampFiniteInt(opts?.daily_budget, ctx.dailyReadingBudget, 1, 100_000);
  const candidateIds = topics.filter((item) => !item.is_folder && item.status === 'open').map((item) => item.id);

  ctx.inTransaction(() => {
    const before = captureSingleTableSnapshot(ctx, 'topics', candidateIds);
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
      recordUndoAction(ctx, {
        action_type: 'auto_queue_opt',
        label: `自动队列优化 (${aFactorsUpdated + postponedCount} 项)`,
        entity_type: 'topic',
        entity_id: candidateIds[0] ?? null,
        before,
        after: captureSingleTableSnapshot(ctx, 'topics', candidateIds),
      });
    }
  });

  if (postponedCount > 0 || aFactorsUpdated > 0) ctx.scheduleVaultSync();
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
  const limit = clampFiniteInt(input.count, 10, 1, 100);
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
      const before = captureSingleTableSnapshot(ctx, 'cards', picked, { bumpPrediction: true });
      const stmt = ctx.stmt('UPDATE cards SET due_at = ?, snoozed_until = 0 WHERE id = ?');
      for (const id of picked) {
        stmt.run(now - 1000, id);
      }
      recordUndoAction(ctx, {
        action_type: 'cards_advance',
        label: `提前复习 ${picked.length} 张卡片`,
        entity_type: 'card',
        entity_id: picked[0] ?? null,
        before,
        after: captureSingleTableSnapshot(ctx, 'cards', picked, { bumpPrediction: true }),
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
  if (mode !== 'final_drill' && mode !== 'random_test') {
    throw new ValidationError('不支持的强化练习模式');
  }
  const limit = clampFiniteInt(opts?.limit, 25, 1, 100);
  const scopeSet = opts?.topic_id ? topicScopeIds(ctx, opts.topic_id) : null;
  const scoped = (await listCardsWithLiveRecall(ctx)).filter(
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
    drillPool.sort((a, b) => (failOrder.get(a.id) ?? 9999) - (failOrder.get(b.id) ?? 9999) || b.lapses - a.lapses);
    return drillPool.slice(0, limit);
  }

  const copy = [...scoped];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, limit);
}

export async function querySubset(
  ctx: StoreContext,
  input: { target: SubsetTarget; rules: SubsetRule[] },
): Promise<{ target: SubsetTarget; topics?: Topic[]; cards?: Card[]; count: number }> {
  const rules = Array.isArray(input.rules) ? input.rules : [];
  if (input.target === 'topics') {
    const matched = filterTopicsBySubset(listTopics(ctx), rules);
    return { target: 'topics', topics: matched, count: matched.length };
  }
  if (input.target === 'cards') {
    const matched = filterCardsBySubset(await listCardsWithLiveRecall(ctx), rules);
    return { target: 'cards', cards: matched, count: matched.length };
  }
  throw new ValidationError('不支持的子集查询目标');
}
