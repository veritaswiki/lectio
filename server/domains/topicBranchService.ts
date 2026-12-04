import { DAY_MS, MATURE_DAYS_THRESHOLD } from '../../shared/constants.ts';
import {
  collectBranchWithDepth,
  planBranchPostpone,
  planBranchReprioritize,
} from '../../shared/knowledgeTree.ts';
import type {
  BranchActionPayload,
  BranchActionResult,
  Topic,
  TopicBranchStats,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapTopicRow,
  type TopicMercyRow,
  type TopicRow,
  type TopicWithCountsRow,
} from '../db/rows.ts';
import { deleteWikiLinksForSource } from '../db/wikiLinks.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  captureWikiLinks,
  recordRevision,
  recordUndoAction,
  type TableSnapshot,
} from './safetyService.ts';
import { syncBlocks } from './topicsBlocks.ts';
import { getReadingQueue, getTopic } from './topicsQueryService.ts';

function readBranchHeaderTopics(ctx: StoreContext, rootId: string): Topic[] {
  const rows = ctx.queryAll<TopicWithCountsRow>(
    `WITH RECURSIVE branch(id) AS (
       SELECT id FROM topics WHERE id = ?
       UNION
       SELECT t.id FROM topics t JOIN branch b ON t.parent_id = b.id
     )
     SELECT t.id, t.numeric_deck_id, t.parent_id, t.title, '' AS body,
       t.source_kind, t.source_path, t.reference, t.is_folder, t.is_concept,
       t.tree_order, t.priority, t.a_factor, t.interval_days, t.due_at,
       t.read_at, t.read_offset, t.read_point_text, t.review_count,
       t.dwell_ms, t.pinned, t.status, t.created_at, t.updated_at, t.last_edited_at,
       0 AS extract_count, 0 AS card_count
     FROM topics t
     JOIN branch b ON b.id = t.id`,
    rootId,
  );
  return rows.map((row) => {
    const mapped = mapTopicRow(row, [], []);
    mapped.body_loaded = false;
    return mapped;
  });
}

export function getTopicBranchStats(ctx: StoreContext, id: string): TopicBranchStats {
  const root = ctx.queryGet<{ id: string; title: string }>(
    'SELECT id, title FROM topics WHERE id = ?',
    id,
  );
  if (!root) throw new NotFoundError(`Topic not found: ${id}`);

  const now = Date.now();
  const topicAgg = ctx.queryGet<{
    total_nodes: number;
    max_depth: number;
    doc_count: number;
    folder_count: number;
    concept_count: number;
    open_docs: number;
    done_docs: number;
    archived_docs: number;
    due_docs: number;
    avg_priority: number | null;
    total_dwell_ms: number;
  }>(
    `WITH RECURSIVE branch(id, depth) AS (
       SELECT id, 0 FROM topics WHERE id = ?
       UNION ALL
       SELECT t.id, b.depth + 1 FROM topics t JOIN branch b ON t.parent_id = b.id
     ),
     branch_dedup(id, depth) AS (
       SELECT id, MIN(depth) AS depth FROM branch GROUP BY id
     )
     SELECT
       COUNT(*) AS total_nodes,
       COALESCE(MAX(b.depth), 0) AS max_depth,
       COALESCE(SUM(CASE WHEN t.is_folder = 0 THEN 1 ELSE 0 END), 0) AS doc_count,
       COALESCE(SUM(CASE WHEN t.is_folder = 1 THEN 1 ELSE 0 END), 0) AS folder_count,
       COALESCE(SUM(CASE WHEN t.is_concept = 1 THEN 1 ELSE 0 END), 0) AS concept_count,
       COALESCE(SUM(CASE WHEN t.is_folder = 0 AND t.status = 'open' THEN 1 ELSE 0 END), 0) AS open_docs,
       COALESCE(SUM(CASE WHEN t.is_folder = 0 AND t.status = 'done' THEN 1 ELSE 0 END), 0) AS done_docs,
       COALESCE(SUM(CASE WHEN t.is_folder = 0 AND t.status = 'archived' THEN 1 ELSE 0 END), 0) AS archived_docs,
       COALESCE(SUM(CASE WHEN t.is_folder = 0 AND t.status = 'open' AND t.due_at <= ? THEN 1 ELSE 0 END), 0) AS due_docs,
       AVG(CASE WHEN t.is_folder = 0 THEN t.priority ELSE NULL END) AS avg_priority,
       COALESCE(SUM(t.dwell_ms), 0) AS total_dwell_ms
     FROM topics t
     JOIN branch_dedup b ON b.id = t.id`,
    id,
    now,
  );

  const extAgg = ctx.queryGet<{ c: number }>(
    `WITH RECURSIVE branch(id) AS (
       SELECT id FROM topics WHERE id = ?
       UNION
       SELECT t.id FROM topics t JOIN branch b ON t.parent_id = b.id
     )
     SELECT COUNT(*) AS c
     FROM extracts e
     JOIN branch b ON b.id = e.topic_id
     WHERE e.status != 'dropped'`,
    id,
  );

  const cardAgg = ctx.queryGet<{
    total_cards: number;
    unseen_cards: number;
    due_cards: number;
    mature_cards: number;
    suspended_cards: number;
    avg_stability_days: number | null;
  }>(
    `WITH RECURSIVE branch(id) AS (
       SELECT id FROM topics WHERE id = ?
       UNION
       SELECT t.id FROM topics t JOIN branch b ON t.parent_id = b.id
     )
     SELECT
       COUNT(*) AS total_cards,
       COALESCE(SUM(CASE WHEN c.suspended = 0 AND c.reps = 0 THEN 1 ELSE 0 END), 0) AS unseen_cards,
       COALESCE(SUM(CASE WHEN c.suspended = 0 AND c.snoozed_until <= ? AND c.due_at <= ? THEN 1 ELSE 0 END), 0) AS due_cards,
       COALESCE(SUM(CASE WHEN c.suspended = 0 AND c.scheduled_days >= ? THEN 1 ELSE 0 END), 0) AS mature_cards,
       COALESCE(SUM(CASE WHEN c.suspended = 1 THEN 1 ELSE 0 END), 0) AS suspended_cards,
       AVG(CASE WHEN c.suspended = 0 AND c.stability IS NOT NULL THEN c.stability ELSE NULL END) AS avg_stability_days
     FROM cards c
     JOIN branch b ON b.id = c.topic_id`,
    id,
    now,
    now,
    MATURE_DAYS_THRESHOLD,
  );

  return {
    topic_id: String(root.id),
    title: String(root.title),
    total_nodes: Number(topicAgg?.total_nodes ?? 0),
    max_depth: Number(topicAgg?.max_depth ?? 0),
    doc_count: Number(topicAgg?.doc_count ?? 0),
    folder_count: Number(topicAgg?.folder_count ?? 0),
    concept_count: Number(topicAgg?.concept_count ?? 0),
    open_docs: Number(topicAgg?.open_docs ?? 0),
    done_docs: Number(topicAgg?.done_docs ?? 0),
    archived_docs: Number(topicAgg?.archived_docs ?? 0),
    due_docs: Number(topicAgg?.due_docs ?? 0),
    extract_count: Number(extAgg?.c ?? 0),
    total_cards: Number(cardAgg?.total_cards ?? 0),
    unseen_cards: Number(cardAgg?.unseen_cards ?? 0),
    due_cards: Number(cardAgg?.due_cards ?? 0),
    mature_cards: Number(cardAgg?.mature_cards ?? 0),
    suspended_cards: Number(cardAgg?.suspended_cards ?? 0),
    avg_priority:
      topicAgg?.avg_priority != null ? Number(Number(topicAgg.avg_priority).toFixed(1)) : null,
    avg_stability_days:
      cardAgg?.avg_stability_days != null
        ? Number(Number(cardAgg.avg_stability_days).toFixed(1))
        : null,
    total_dwell_ms: Number(topicAgg?.total_dwell_ms ?? 0),
  };
}

/**
 * SuperMemo `Process Branch` (`处理分支`) atomic batch governance across an arbitrarily deep subtree:
 * - reprioritize (uniform / spread)
 * - postpone (smoothly shift open docs & optionally cards)
 * - advance (pull branch docs & cards due now)
 * - dismiss / restore (toggle branch reading queue status)
 * - reset_cards (reset branch cards to starting line, SuperMemo Process branch -> Reset)
 */
export function executeBranchAction(
  ctx: StoreContext,
  id: string,
  input: BranchActionPayload,
): BranchActionResult {
  const branchHeaderTopics = readBranchHeaderTopics(ctx, id);
  const branchEntries = collectBranchWithDepth(id, branchHeaderTopics);
  if (branchEntries.length === 0) throw new NotFoundError(`Topic not found: ${id}`);

  const branchTopics = branchEntries.map((e) => e.topic);
  const docTopics = branchTopics.filter((t) => !t.is_folder);
  const scopeIds = branchTopics.map((t) => t.id);
  const rootTitle = branchTopics[0]?.title ?? id;
  const now = Date.now();
  let affectedTopics = 0;
  let affectedCards = 0;
  let mutatedCards = false;
  const beforeTopics = captureRowsByColumn(ctx, 'topics', 'id', scopeIds);
  const beforeCards = captureRowsByColumn(ctx, 'cards', 'topic_id', scopeIds);
  const beforeCardIds = beforeCards.map((row) => String(row.id));

  ctx.inTransaction(() => {
    if (input.action === 'reprioritize') {
      const mode = input.mode === 'spread' ? 'spread' : 'uniform';
      const assignments = planBranchReprioritize(
        docTopics.map((t) => t.id),
        {
          mode,
          startPriority: input.start_priority ?? 80,
          endPriority: input.end_priority ?? (mode === 'spread' ? 40 : 80),
        },
      );
      const stmt = ctx.stmt('UPDATE topics SET priority = ?, updated_at = ? WHERE id = ?');
      for (const a of assignments) {
        stmt.run(a.priority, now, a.topicId);
        affectedTopics += 1;
      }
    } else if (input.action === 'postpone') {
      const days = Math.max(1, Math.min(365, Math.round(input.days ?? 3)));
      const spread = input.spread !== false;
      const assignments = planBranchPostpone(docTopics, days, spread, now);
      const stmt = ctx.stmt('UPDATE topics SET due_at = ?, updated_at = ? WHERE id = ?');
      for (const a of assignments) {
        stmt.run(a.newDueAt, now, a.topicId);
        affectedTopics += 1;
      }
      if (input.include_cards !== false && scopeIds.length > 0) {
        const placeholders = scopeIds.map(() => '?').join(',');
        const cardRows = ctx.queryAll<{ id: string }>(
          `SELECT id FROM cards WHERE suspended = 0 AND topic_id IN (${placeholders}) ORDER BY due_at ASC`,
          ...scopeIds,
        );
        const cardStmt = ctx.stmt('UPDATE cards SET snoozed_until = ? WHERE id = ?');
        cardRows.forEach((row, idx) => {
          const shiftDays =
            !spread || cardRows.length === 1
              ? days
              : Math.max(1, Math.round(1 + ((days - 1) * idx) / (cardRows.length - 1)));
          cardStmt.run(now + shiftDays * DAY_MS, row.id);
          affectedCards += 1;
        });
        if (affectedCards > 0) mutatedCards = true;
      }
    } else if (input.action === 'advance') {
      const stmt = ctx.stmt(
        "UPDATE topics SET due_at = ?, updated_at = ? WHERE id = ? AND is_folder = 0 AND status = 'open'",
      );
      for (const t of docTopics) {
        if (t.status === 'open') {
          stmt.run(now, now, t.id);
          affectedTopics += 1;
        }
      }
      if (input.include_cards !== false && scopeIds.length > 0) {
        const placeholders = scopeIds.map(() => '?').join(',');
        const res = ctx
          .stmt(
            `UPDATE cards SET due_at = ?, snoozed_until = 0 WHERE suspended = 0 AND topic_id IN (${placeholders})`,
          )
          .run(now, ...scopeIds);
        affectedCards = Number(res.changes ?? 0);
        if (affectedCards > 0) mutatedCards = true;
      }
    } else if (input.action === 'dismiss') {
      const stmt = ctx.stmt(
        "UPDATE topics SET status = 'done', updated_at = ? WHERE id = ? AND is_folder = 0 AND status = 'open'",
      );
      for (const t of docTopics) {
        if (t.status === 'open') {
          stmt.run(now, t.id);
          affectedTopics += 1;
        }
      }
    } else if (input.action === 'restore') {
      const stmt = ctx.stmt(
        "UPDATE topics SET status = 'open', updated_at = ? WHERE id = ? AND is_folder = 0 AND status != 'open'",
      );
      for (const t of docTopics) {
        if (t.status !== 'open') {
          stmt.run(now, t.id);
          affectedTopics += 1;
        }
      }
    } else if (input.action === 'reset_cards') {
      if (scopeIds.length > 0) {
        const placeholders = scopeIds.map(() => '?').join(',');
        const res = ctx
          .stmt(
            `UPDATE cards
             SET state = 0, reps = 0, lapses = 0, learning_steps = 0, stability = NULL, difficulty = NULL,
                 scheduled_days = 0, last_review_at = NULL,
                 due_at = ?, suspended = 0, snoozed_until = 0
             WHERE topic_id IN (${placeholders})`,
          )
          .run(now, ...scopeIds);
        affectedCards = Number(res.changes ?? 0);
        if (affectedCards > 0) mutatedCards = true;
      }
    } else {
      throw new ValidationError(`不支持的分支操作: ${String(input.action)}`);
    }

    if (affectedTopics > 0 || affectedCards > 0) {
      const afterTopics = captureRowsByColumn(ctx, 'topics', 'id', scopeIds);
      const afterCards = captureRowsByColumn(ctx, 'cards', 'id', beforeCardIds);
      recordUndoAction(ctx, {
        action_type: `branch_${input.action}`,
        label: `分支操作「${rootTitle}」`,
        entity_type: 'topic',
        entity_id: id,
        before: {
          tables: {
            ...(beforeTopics.length > 0 ? { topics: beforeTopics } : {}),
            ...(beforeCards.length > 0 ? { cards: beforeCards } : {}),
          },
          effects: {
            bumpPrediction: mutatedCards,
            rebuildEngine: input.action === 'reset_cards' && mutatedCards,
          },
        },
        after: {
          tables: {
            ...(afterTopics.length > 0 ? { topics: afterTopics } : {}),
            ...(afterCards.length > 0 ? { cards: afterCards } : {}),
          },
          effects: {
            bumpPrediction: mutatedCards,
            rebuildEngine: input.action === 'reset_cards' && mutatedCards,
          },
        },
      });
    }
  });

  if (mutatedCards) ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  return {
    topic_id: id,
    action: input.action,
    affected_topics: affectedTopics,
    affected_cards: affectedCards,
  };
}

export function runReadingMercy(ctx: StoreContext): { postponed_count: number } {
  const now = Date.now();
  const budget = ctx.dailyReadingBudget;
  const dueTopics = ctx.queryAll<TopicMercyRow>(
    `SELECT id, priority, interval_days FROM topics
     WHERE status = 'open' AND is_folder = 0 AND due_at <= ?
     ORDER BY pinned DESC, priority DESC`,
    now,
  );
  if (dueTopics.length <= budget) return { postponed_count: 0 };

  const overflow = dueTopics.slice(budget);
  const overflowIds = overflow.map((item) => String(item.id));
  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', overflowIds);
    const stmt = ctx.stmt('UPDATE topics SET due_at = ?, priority = ?, updated_at = ? WHERE id = ?');
    overflow.forEach((t, idx) => {
      const spreadDays = 1 + Math.floor(idx / Math.max(1, Math.ceil(budget / 2)));
      stmt.run(now + spreadDays * DAY_MS, Math.max(10, Number(t.priority) - 3), now, t.id);
    });
    const afterSnap = captureSingleTableSnapshot(ctx, 'topics', overflowIds);
    recordUndoAction(ctx, {
      action_type: 'reading_mercy',
      label: `执行阅读减压 (${overflow.length} 篇)`,
      entity_type: 'topic',
      entity_id: overflowIds[0] ?? null,
      before: beforeSnap,
      after: afterSnap,
    });
  });

  ctx.scheduleVaultSync();
  return { postponed_count: overflow.length };
}

/**
 * SuperMemo 官方 `Done!` (`Ctrl+Shift+Enter`)：
 * 精读与摘录提取完毕后，将主题移出复习队列并清空已消化正文（避免死文本污染全文搜索），
 * 同时完整保留下级所有子主题、摘录与挖空/问答卡片。
 */
export function completeTopicDone(
  ctx: StoreContext,
  id: string,
): { topic: Topic; preserved_children: number; preserved_cards: number } {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);
  const now = Date.now();
  const childCountRow = ctx.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM topics WHERE parent_id = ?', id);
  const cardCountRow = ctx.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM cards WHERE topic_id = ?', id);

  ctx.inTransaction(() => {
    const beforeSnap: TableSnapshot = {
      tables: {
        topics: captureRowsByColumn(ctx, 'topics', 'id', [id]),
        topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id]),
        wiki_links: captureWikiLinks(ctx, 'topic', [id]),
      },
    };

    ctx.execRun(
      `UPDATE topics SET status = 'done', body = '', read_offset = 0, read_point_text = NULL, updated_at = ?, last_edited_at = ? WHERE id = ?`,
      now,
      now,
      id,
    );
    syncBlocks(ctx, id, '');
    deleteWikiLinksForSource(ctx, 'topic', id);
    ctx.logEvent('topic_done', id, 0);

    recordRevision(ctx, {
      entity_type: 'topic',
      entity_id: id,
      title_before: String(existing.title),
      title_after: String(existing.title),
      body_before: String(existing.body),
      body_after: '',
      extra_before: {
        status: existing.status,
        reference: existing.reference ?? '',
        read_offset: Number(existing.read_offset ?? 0),
        read_point_text: existing.read_point_text ?? null,
      },
      extra_after: {
        status: 'done',
        reference: existing.reference ?? '',
        read_offset: 0,
        read_point_text: null,
      },
      reason: 'done',
      created_at: now,
    });

    const afterSnap: TableSnapshot = {
      tables: {
        topics: captureRowsByColumn(ctx, 'topics', 'id', [id]),
        topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id]),
        wiki_links: captureWikiLinks(ctx, 'topic', [id]),
      },
    };

    recordUndoAction(ctx, {
      action_type: 'topic_done',
      label: `完成归档「${existing.title}」`,
      entity_type: 'topic',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
  });

  ctx.scheduleVaultSync();
  return {
    topic: getTopic(ctx, id)!,
    preserved_children: Number(childCountRow?.c ?? 0),
    preserved_cards: Number(cardCountRow?.c ?? 0),
  };
}

export function advanceTopic(
  ctx: StoreContext,
  id: string,
  input: { dwell_ms: number; read_offset: number; read_point_text?: string | null },
): { topic: Topic; next_topic_id: string | null } {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);
  const now = Date.now();
  const dwell = Math.max(0, Math.round(input.dwell_ms || 0));
  const nextInterval = Math.min(
    365,
    Math.max(1, Number((Number(existing.interval_days) * Number(existing.a_factor)).toFixed(2))),
  );
  const nextDue = Math.round(now + nextInterval * DAY_MS);

  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'topics', [id]);
    ctx.execRun(
      `UPDATE topics SET
        interval_days = ?, due_at = ?, read_at = ?, read_offset = ?,
        read_point_text = COALESCE(?, read_point_text),
        review_count = review_count + 1, dwell_ms = dwell_ms + ?, updated_at = ?
       WHERE id = ?`,
      nextInterval,
      nextDue,
      now,
      Math.max(0, input.read_offset),
      input.read_point_text ?? null,
      dwell,
      now,
      id,
    );
    if (dwell > 0) ctx.logEvent('dwell', id, dwell);
    ctx.logEvent('topic_advance', id, dwell);
    const afterSnap = captureSingleTableSnapshot(ctx, 'topics', [id]);
    recordUndoAction(ctx, {
      action_type: 'topic_advance',
      label: `推后阅读「${existing.title}」`,
      entity_type: 'topic',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
  });

  const queue = getReadingQueue(ctx);
  const nextCandidate =
    queue.find((t) => t.id !== id && t.due_at <= now) ?? queue.find((t) => t.id !== id) ?? null;
  ctx.scheduleVaultSync();
  return { topic: getTopic(ctx, id)!, next_topic_id: nextCandidate?.id ?? null };
}
