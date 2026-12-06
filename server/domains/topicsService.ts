import {
  clampPriority,
  DAY_MS,
  PRIORITY_MAX,
} from '../../shared/constants.ts';
import type {
  SourceKind,
  Topic,
  TopicStatus,
} from '../../shared/types.ts';
import { bigrams, dice, PAIR_MIN_SIMILARITY } from '../blocksDp.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapTopicRow,
  uid,
  type CountRow,
  type TopicRow,
  type TopicTreeRow,
  type TopicWithCountsRow,
} from '../db/rows.ts';
import {
  deleteWikiLinksForSource,
  getBacklinksForTitle,
  syncWikiLinksForSource,
} from '../db/wikiLinks.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { sanitizeDeterministicVaultId } from '../vault/vaultFormat.ts';
import { toLinkSourceEntries } from './linksAndSearch.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  captureTopicScopeSnapshot,
  captureWikiLinks,
  createEmptySnapshot,
  recordRevision,
  recordUndoAction,
  softDeleteEntity,
  withUndoSuppressed,
  type TableSnapshot,
} from './safetyService.ts';
import {
  advanceTopic,
  completeTopicDone,
  executeBranchAction,
  getTopicBranchStats,
  runReadingMercy,
} from './topicBranchService.ts';
import { ensureBlocks, readBlocks, syncBlocks, topicScopeIds } from './topicsBlocks.ts';
import { getReadingQueue, getTopic, listTopics, summarizeTopic } from './topicsQueryService.ts';

export {
  advanceTopic,
  completeTopicDone,
  ensureBlocks,
  executeBranchAction,
  getReadingQueue,
  getTopic,
  getTopicBranchStats,
  listTopics,
  readBlocks,
  runReadingMercy,
  summarizeTopic,
  syncBlocks,
  topicScopeIds,
};

function assertValidParentTopic(ctx: StoreContext, id: string, parentId: string | null): void {
  if (parentId === null) return;
  if (parentId === id) throw new ValidationError('不能把主题移动到自身之下');

  const stmt = ctx.stmt('SELECT parent_id FROM topics WHERE id = ?');
  const first = stmt.get(parentId) as { parent_id?: unknown } | undefined;
  if (!first) throw new NotFoundError(`父主题不存在: ${parentId}`);

  const seen = new Set<string>([parentId]);
  let cur: string | null = first.parent_id == null ? null : String(first.parent_id);
  while (cur) {
    if (cur === id) throw new ValidationError('不能移动到自己的子树里');
    if (seen.has(cur)) break;
    seen.add(cur);
    const row = stmt.get(cur) as { parent_id?: unknown } | undefined;
    if (!row) break;
    cur = row.parent_id == null ? null : String(row.parent_id);
  }
}

function countNonEmptyBlocks(text: string): number {
  let count = 0;
  let i = 0;
  while (i < text.length) {
    let end = text.indexOf('\n\n', i);
    if (end < 0) end = text.length;
    if (end > i && text.slice(i, end).trim().length > 0) count += 1;
    i = end;
    while (i < text.length && text.charCodeAt(i) === 10) i += 1;
  }
  return count;
}

/** 单段微调快路径：改动仅落于单段内部且与 reconcileBlocks 完全等价时，原地 O(log N) 更新该行。 */
function trySyncSingleEditedBlock(
  ctx: StoreContext,
  topicId: string,
  oldBody: string,
  newBody: string,
): { wikiLinksUnchanged: boolean } | null {
  const oldLen = oldBody.length;
  const newLen = newBody.length;
  if (oldLen === 0 || newLen === 0) return null;

  const minLen = Math.min(oldLen, newLen);
  let prefix = 0;
  while (prefix < minLen && oldBody.charCodeAt(prefix) === newBody.charCodeAt(prefix)) prefix += 1;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldBody.charCodeAt(oldLen - 1 - suffix) === newBody.charCodeAt(newLen - 1 - suffix)
  ) {
    suffix += 1;
  }

  const oldDiffEnd = oldLen - suffix;
  const newDiffEnd = newLen - suffix;
  if (
    (prefix > 0 && oldBody.charCodeAt(prefix - 1) === 10) ||
    oldBody.charCodeAt(prefix) === 10 ||
    newBody.charCodeAt(prefix) === 10 ||
    oldBody.charCodeAt(oldDiffEnd) === 10 ||
    newBody.charCodeAt(newDiffEnd) === 10
  ) {
    return null;
  }

  const prevBreak = prefix > 0 ? oldBody.lastIndexOf('\n\n', prefix - 1) : -1;
  let segStart = prevBreak < 0 ? 0 : prevBreak + 2;
  while (segStart < prefix && oldBody.charCodeAt(segStart) === 10) segStart += 1;
  const nextBreak = oldBody.indexOf('\n\n', oldDiffEnd);
  const oldSegEnd = nextBreak < 0 ? oldLen : nextBreak;
  const newSegEnd = newLen - (oldLen - oldSegEnd);

  const oldSegRaw = oldBody.slice(segStart, oldSegEnd);
  const newSegRaw = newBody.slice(segStart, newSegEnd);
  if (oldSegRaw.includes('\n\n') || newSegRaw.includes('\n\n')) return null;

  const oldClean = oldSegRaw.replace(/\s+$/, '');
  const newClean = newSegRaw.replace(/\s+$/, '');
  if (oldClean.trim().length === 0 || newClean.trim().length === 0) return null;

  const wikiLinksUnchanged = !oldSegRaw.includes('[[') && !newSegRaw.includes('[[');
  if (oldClean === newClean) {
    return ctx.queryGet('SELECT 1 FROM topic_blocks WHERE topic_id = ? LIMIT 1', topicId)
      ? { wikiLinksUnchanged }
      : null;
  }
  if (
    dice(bigrams(oldClean), bigrams(newClean)) < PAIR_MIN_SIMILARITY ||
    oldBody.indexOf(oldClean) !== segStart ||
    oldBody.indexOf(oldClean, oldSegEnd) >= 0 ||
    oldBody.includes(newClean)
  ) {
    return null;
  }

  const ord = countNonEmptyBlocks(oldBody.slice(0, segStart));
  const row = ctx.queryGet<{ uid: string; text: string }>(
    'SELECT uid, text FROM topic_blocks WHERE topic_id = ? AND ord = ?',
    topicId,
    ord,
  );
  if (!row || String(row.text) !== oldClean) return null;
  const expectedTotal = ord + 1 + countNonEmptyBlocks(oldBody.slice(oldSegEnd));
  const countRow = ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM topic_blocks WHERE topic_id = ?', topicId);
  if (Number(countRow?.c ?? 0) !== expectedTotal) return null;

  ctx.execRun('UPDATE topic_blocks SET text = ? WHERE uid = ?', newClean, String(row.uid));
  return { wikiLinksUnchanged };
}

export function createTopic(
  ctx: StoreContext,
  input: {
    id?: string;
    title: string;
    body: string;
    source_kind?: SourceKind;
    source_path?: string | null;
    reference?: string;
    priority?: number;
    a_factor?: number;
    parent_id?: string | null;
    is_folder?: boolean;
    is_concept?: boolean;
    tree_order?: number;
    use_hook?: boolean;
  },
): Topic {
  const now = Date.now();
  const requestedId = sanitizeDeterministicVaultId(input.id);
  const id =
    requestedId && !ctx.queryGet<{ id: string }>('SELECT id FROM topics WHERE id = ?', requestedId)
      ? requestedId
      : uid('top');
  const priority = clampPriority(input.priority ?? 75, 75);
  const aFactor = Math.min(5.0, Math.max(1.2, Number(input.a_factor ?? 1.8)));
  const treeOrder =
    typeof input.tree_order === 'number' && Number.isFinite(input.tree_order) && input.tree_order >= 0
      ? input.tree_order
      : 0;
  const isFolder = input.is_folder ? 1 : 0;
  const isConcept = input.is_concept ? 1 : 0;

  let resolvedParentId = input.parent_id ?? null;
  if (input.parent_id === undefined && input.use_hook) {
    const hookId = ctx.activeHookTopicId;
    if (hookId) {
      const exists = ctx.queryGet<{ id: string }>('SELECT id FROM topics WHERE id = ?', hookId);
      if (exists) resolvedParentId = hookId;
    }
  }
  if (resolvedParentId !== null) {
    assertValidParentTopic(ctx, id, resolvedParentId);
  }

  ctx.inTransaction(() => {
    const deckId = ctx.nextSeq('deck', 10);
    ctx.execRun(
      `INSERT INTO topics (
        id, numeric_deck_id, parent_id, title, body, source_kind, source_path,
        reference, is_folder, is_concept, tree_order, priority, a_factor, interval_days, due_at, read_offset,
        created_at, updated_at, last_edited_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1.0, ?, 0, ?, ?, 0)`,
      id,
      deckId,
      resolvedParentId,
      input.title.trim() || '未命名阅读主题',
      input.body,
      input.source_kind ?? 'manual',
      input.source_path ?? null,
      (input.reference ?? '').trim(),
      isFolder,
      isConcept,
      treeOrder,
      priority,
      aFactor,
      now,
      now,
      now,
    );
    syncBlocks(ctx, id, input.body);
    if (!isFolder) {
      syncWikiLinksForSource(ctx, 'topic', id, input.body);
    }
  });

  ctx.scheduleVaultSync();
  return getTopic(ctx, id)!;
}

export function duplicateTopic(
  ctx: StoreContext,
  id: string,
  opts?: { as_child?: boolean },
): Topic {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);

  const parentId = opts?.as_child !== false ? id : existing.parent_id;
  return createTopic(ctx, {
    title: `${existing.title} · 副本`,
    body: existing.body,
    source_kind: existing.source_kind,
    source_path: null,
    reference: existing.reference,
    priority: Math.min(PRIORITY_MAX, Number(existing.priority)),
    a_factor: Number(existing.a_factor),
    parent_id: parentId,
    is_folder: Boolean(existing.is_folder),
    is_concept: false,
  });
}

export function updateTopic(
  ctx: StoreContext,
  id: string,
  patch: Partial<{
    title: string;
    body: string;
    reference: string;
    priority: number;
    a_factor: number;
    interval_days: number;
    due_at: number;
    read_offset: number;
    read_point_text: string | null;
    add_dwell_ms: number;
    pinned: number;
    is_concept: number;
    status: TopicStatus;
    parent_id: string | null;
  }>,
): Topic {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);

  const now = Date.now();
  const addDwell = Math.max(0, Math.round(patch.add_dwell_ms ?? 0));
  const title = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const body = patch.body !== undefined ? patch.body : existing.body;
  const reference = patch.reference !== undefined ? patch.reference.trim() : String(existing.reference ?? '');
  const priority =
    patch.priority !== undefined ? clampPriority(patch.priority, Number(existing.priority)) : Number(existing.priority);
  const aFactor =
    patch.a_factor !== undefined ? Math.min(5.0, Math.max(1.2, Number(patch.a_factor))) : Number(existing.a_factor);
  const intervalDays =
    patch.interval_days !== undefined
      ? Math.min(3650, Math.max(1, Number(patch.interval_days)))
      : Number(existing.interval_days);
  const dueAt =
    patch.due_at !== undefined
      ? Math.round(Number(patch.due_at))
      : patch.interval_days !== undefined
        ? Math.round(now + intervalDays * DAY_MS)
        : Number(existing.due_at);
  const readOffset =
    patch.read_offset !== undefined ? Math.max(0, Math.round(patch.read_offset)) : Number(existing.read_offset);
  const readPointText = patch.read_point_text !== undefined ? patch.read_point_text : existing.read_point_text;
  const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(existing.pinned);
  const isConcept =
    patch.is_concept !== undefined ? (patch.is_concept ? 1 : 0) : Number(existing.is_concept ?? 0);
  const status = patch.status ?? existing.status;
  const parentId = patch.parent_id !== undefined ? patch.parent_id : existing.parent_id;

  const titleChanged = patch.title !== undefined && title !== existing.title;
  const bodyChanged = patch.body !== undefined && body !== existing.body;
  const lastEditedAt = titleChanged || bodyChanged ? now : Number(existing.last_edited_at ?? 0);

  if (parentId !== null && parentId !== existing.parent_id) {
    assertValidParentTopic(ctx, id, parentId);
  }

  const structuralOrMetaChanged =
    titleChanged ||
    reference !== String(existing.reference ?? '') ||
    priority !== Number(existing.priority) ||
    aFactor !== Number(existing.a_factor) ||
    intervalDays !== Number(existing.interval_days) ||
    dueAt !== Number(existing.due_at) ||
    pinned !== Number(existing.pinned) ||
    isConcept !== Number(existing.is_concept ?? 0) ||
    status !== existing.status ||
    parentId !== existing.parent_id;

  ctx.inTransaction(() => {
    const beforeUndoSnap: TableSnapshot | null = structuralOrMetaChanged
      ? {
          tables: {
            topics: captureRowsByColumn(ctx, 'topics', 'id', [id]),
            ...(bodyChanged
              ? {
                  topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id]),
                  wiki_links: captureWikiLinks(ctx, 'topic', [id]),
                }
              : {}),
          },
        }
      : null;

    if (addDwell > 0) ctx.logEvent('dwell', id, addDwell);
    ctx.execRun(
      `UPDATE topics SET
        title = ?, body = ?, reference = ?, priority = ?, a_factor = ?, interval_days = ?, due_at = ?, read_offset = ?,
        read_point_text = ?, dwell_ms = dwell_ms + ?, pinned = ?, is_concept = ?, status = ?,
        parent_id = ?, updated_at = ?, last_edited_at = ?
       WHERE id = ?`,
      title, body, reference, priority, aFactor, intervalDays, dueAt, readOffset,
      readPointText, addDwell, pinned, isConcept, status, parentId, now, lastEditedAt, id,
    );
    if (bodyChanged) {
      const fastSync = trySyncSingleEditedBlock(ctx, id, String(existing.body), body);
      if (!fastSync) {
        syncBlocks(ctx, id, body);
      }
      if (!Number(existing.is_folder) && !fastSync?.wikiLinksUnchanged) {
        syncWikiLinksForSource(ctx, 'topic', id, body);
      }
      // Invariant I5: invalidate stale outliner_blocks projection whenever topics.body changes
      ctx.execRun('DELETE FROM outliner_blocks WHERE doc_id = ?', id);
    } else {
      ensureBlocks(ctx, id, body);
    }

    if (titleChanged || bodyChanged) {
      recordRevision(ctx, {
        entity_type: 'topic',
        entity_id: id,
        title_before: String(existing.title),
        title_after: title,
        body_before: String(existing.body),
        body_after: body,
        extra_before: { status: existing.status, reference: existing.reference ?? '' },
        extra_after: { status, reference },
        reason: 'edit',
        created_at: now,
      });
    }

    if (beforeUndoSnap) {
      const afterUndoSnap: TableSnapshot = {
        tables: {
          topics: captureRowsByColumn(ctx, 'topics', 'id', [id]),
          ...(bodyChanged
            ? {
                topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id]),
                wiki_links: captureWikiLinks(ctx, 'topic', [id]),
              }
            : {}),
        },
      };
      const label =
        status !== existing.status
          ? `变更状态「${title}」`
          : parentId !== existing.parent_id
            ? `移动「${title}」`
            : pinned !== Number(existing.pinned)
              ? pinned
                ? `置顶「${title}」`
                : `取消置顶「${title}」`
              : isConcept !== Number(existing.is_concept ?? 0)
                ? `切换概念标记「${title}」`
                : `更新「${title}」`;
      recordUndoAction(ctx, {
        action_type: 'topic_update',
        label,
        entity_type: 'topic',
        entity_id: id,
        before: beforeUndoSnap,
        after: afterUndoSnap,
      });
    }
  });

  const onlyReadingBookmarkOrDwell =
    patch.title === undefined &&
    patch.body === undefined &&
    patch.reference === undefined &&
    patch.priority === undefined &&
    patch.a_factor === undefined &&
    patch.interval_days === undefined &&
    patch.due_at === undefined &&
    patch.pinned === undefined &&
    patch.is_concept === undefined &&
    patch.status === undefined &&
    patch.parent_id === undefined;

  if (onlyReadingBookmarkOrDwell) ctx.invalidateCache();
  else ctx.scheduleVaultSync();

  const counts = ctx.queryGet<{ extract_count: number; card_count: number }>(
    `SELECT
      (SELECT COUNT(*) FROM extracts e WHERE e.topic_id = ? AND e.status != 'dropped') AS extract_count,
      (SELECT COUNT(*) FROM cards c WHERE c.topic_id = ?) AS card_count`,
    id,
    id,
  );
  const updatedRow: TopicWithCountsRow = {
    ...existing,
    title,
    body,
    reference,
    priority,
    a_factor: aFactor,
    interval_days: intervalDays,
    due_at: dueAt,
    read_offset: readOffset,
    read_point_text: readPointText,
    dwell_ms: Number(existing.dwell_ms ?? 0) + addDwell,
    pinned,
    is_concept: isConcept,
    status,
    parent_id: parentId,
    updated_at: now,
    last_edited_at: lastEditedAt,
    extract_count: Number(counts?.extract_count ?? 0),
    card_count: Number(counts?.card_count ?? 0),
  };
  const linksIn = toLinkSourceEntries(getBacklinksForTitle(ctx, title), id);
  return mapTopicRow(updatedRow, readBlocks(ctx, id), linksIn);
}

export function moveTopic(
  ctx: StoreContext,
  id: string,
  input: { parent_id: string | null; before_id?: string | null; after_id?: string | null },
): Topic {
  const existing = ctx.queryGet<TopicTreeRow & { title: string }>(
    'SELECT id, title, parent_id, is_folder, tree_order FROM topics WHERE id = ?',
    id,
  );
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);

  const parentId = input.parent_id ?? null;
  assertValidParentTopic(ctx, id, parentId);

  const siblings = ctx
    .queryAll<Pick<TopicTreeRow, 'id' | 'tree_order'>>(
      `SELECT id, tree_order FROM topics
       WHERE parent_id IS ? AND id != ?
       ORDER BY
         CASE WHEN tree_order > 0 THEN 0 ELSE 1 END ASC,
         CASE WHEN tree_order > 0 THEN tree_order ELSE 1.0e18 END ASC,
         is_folder DESC, pinned DESC, priority DESC, created_at ASC, title COLLATE NOCASE ASC`,
      parentId,
      id,
    )
    .map((row) => String(row.id));

  let insertAt = siblings.length;
  if (input.before_id) {
    const index = siblings.indexOf(input.before_id);
    if (index < 0) throw new ValidationError('目标同级节点不存在');
    insertAt = index;
  } else if (input.after_id) {
    const index = siblings.indexOf(input.after_id);
    if (index < 0) throw new ValidationError('目标同级节点不存在');
    insertAt = index + 1;
  }

  const ordered = [...siblings];
  ordered.splice(insertAt, 0, id);
  const now = Date.now();

  ctx.inTransaction(() => {
    const beforeMove = captureSingleTableSnapshot(ctx, 'topics', ordered);
    const updateSelf = ctx.stmt('UPDATE topics SET parent_id = ?, tree_order = ?, updated_at = ? WHERE id = ?');
    const updateSibling = ctx.stmt('UPDATE topics SET tree_order = ? WHERE id = ?');
    ordered.forEach((topicId, index) => {
      if (topicId === id) updateSelf.run(parentId, index + 1, now, id);
      else updateSibling.run(index + 1, topicId);
    });
    const afterMove = captureSingleTableSnapshot(ctx, 'topics', ordered);
    recordUndoAction(ctx, {
      action_type: 'topic_move',
      label: `移动「${existing.title}」`,
      entity_type: 'topic',
      entity_id: id,
      before: beforeMove,
      after: afterMove,
    });
  });

  ctx.scheduleVaultSync();
  return getTopic(ctx, id)!;
}

export function deleteTopic(
  ctx: StoreContext,
  id: string,
  opts?: { cascade?: boolean },
): { deleted: string; deleted_count: number } {
  const cascade = Boolean(opts?.cascade);
  const rootTopic = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!rootTopic) {
    return { deleted: id, deleted_count: 0 };
  }
  const parentRow = rootTopic.parent_id
    ? ctx.queryGet<{ title: string }>('SELECT title FROM topics WHERE id = ?', rootTopic.parent_id)
    : null;

  let deletedCount = 0;
  let deletedAnyCards = false;
  const deletedIds = cascade ? Array.from(topicScopeIds(ctx, id)) : [id];
  const captured = captureTopicScopeSnapshot(ctx, deletedIds, { cascade });
  const cardCount = captured.snapshot.tables.cards?.length ?? 0;
  const extractCount = captured.snapshot.tables.extracts?.length ?? 0;
  const summaryParts: string[] = [];
  if (deletedIds.length > 1) summaryParts.push(`含 ${deletedIds.length} 个节点`);
  if (extractCount > 0) summaryParts.push(`${extractCount} 条摘录`);
  if (cardCount > 0) summaryParts.push(`${cardCount} 张卡片`);

  ctx.inTransaction(() => {
    softDeleteEntity(ctx, {
      entity_type: 'topic',
      entity_id: id,
      title: String(rootTopic.title),
      summary: summaryParts.join(' · ') || (rootTopic.is_folder ? '目录' : '主题文档'),
      parent_hint: parentRow ? String(parentRow.title) : null,
      action_type: 'topic_delete',
      label: `删除「${rootTopic.title}」`,
      before: captured.snapshot,
      executeDelete: () => {
        if (cascade) {
          deletedCount = deletedIds.length;
          for (const tid of deletedIds) {
            if (!deletedAnyCards && ctx.queryGet('SELECT 1 FROM cards WHERE topic_id = ? LIMIT 1', tid)) {
              deletedAnyCards = true;
            }
            ctx.execRun('DELETE FROM cards WHERE topic_id = ?', tid);
            ctx.execRun('DELETE FROM extracts WHERE topic_id = ?', tid);
            ctx.execRun('DELETE FROM topic_blocks WHERE topic_id = ?', tid);
            deleteWikiLinksForSource(ctx, 'topic', tid);
          }
          for (let idx = deletedIds.length - 1; idx >= 0; idx -= 1) {
            ctx.execRun('DELETE FROM topics WHERE id = ?', deletedIds[idx]!);
          }
        } else {
          ctx.execRun('UPDATE topics SET parent_id = ? WHERE parent_id = ?', rootTopic.parent_id ?? null, id);
          ctx.execRun('DELETE FROM topic_blocks WHERE topic_id = ?', id);
          deleteWikiLinksForSource(ctx, 'topic', id);
          ctx.execRun('DELETE FROM topics WHERE id = ?', id);
          deletedCount = 1;
        }
      },
      captureAfter: () => {
        const afterTables: TableSnapshot['tables'] = {};
        const survivingTopics = captureRowsByColumn(ctx, 'topics', 'id', captured.affectedTopicIds);
        const survivingCards = captureRowsByColumn(ctx, 'cards', 'id', captured.affectedCardIds);
        const survivingNotes = captureRowsByColumn(ctx, 'notes', 'id', captured.affectedNoteIds);
        const survivingMedia = captureRowsByColumn(ctx, 'media_items', 'id', captured.affectedMediaIds);
        const survivingExams = captureRowsByColumn(ctx, 'exam_plans', 'id', captured.affectedExamIds);
        const survivingTasks = captureRowsByColumn(ctx, 'incremental_tasks', 'id', captured.affectedTaskIds);
        if (survivingTopics.length > 0) afterTables.topics = survivingTopics;
        if (survivingCards.length > 0) afterTables.cards = survivingCards;
        if (survivingNotes.length > 0) afterTables.notes = survivingNotes;
        if (survivingMedia.length > 0) afterTables.media_items = survivingMedia;
        if (survivingExams.length > 0) afterTables.exam_plans = survivingExams;
        if (survivingTasks.length > 0) afterTables.incremental_tasks = survivingTasks;
        return Object.keys(afterTables).length > 0
          ? { tables: afterTables, effects: captured.snapshot.effects }
          : createEmptySnapshot(captured.snapshot.effects);
      },
    });
  });
  if (deletedAnyCards) ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  return { deleted: id, deleted_count: deletedCount };
}

export function splitTopic(
  ctx: StoreContext,
  id: string,
  input: { child_title: string; split_text: string; remove_from_parent?: boolean; priority?: number },
): { parent: Topic; child: Topic } {
  const existing = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Topic not found: ${id}`);
  const splitText = input.split_text.trim();
  if (!splitText) throw new ValidationError('Split text cannot be empty');

  const beforeSnap: TableSnapshot = {
    tables: {
      topics: captureRowsByColumn(ctx, 'topics', 'id', [id]),
      topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id]),
      wiki_links: captureWikiLinks(ctx, 'topic', [id]),
    },
  };

  const child = withUndoSuppressed(ctx, () => {
    const created = createTopic(ctx, {
      title: input.child_title.trim() || `${existing.title} · 子节`,
      body: splitText,
      source_kind: existing.source_kind,
      source_path: existing.source_path,
      priority: input.priority ?? Math.min(PRIORITY_MAX, Number(existing.priority) + 5),
      a_factor: Number(existing.a_factor),
      parent_id: id,
    });

    if (input.remove_from_parent !== false && existing.body.includes(splitText)) {
      updateTopic(ctx, id, {
        body: existing.body.replace(splitText, `> 已拆分为子主题：[[${created.title}]]`),
      });
    }
    return created;
  });

  const afterSnap: TableSnapshot = {
    tables: {
      topics: captureRowsByColumn(ctx, 'topics', 'id', [id, child.id]),
      topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [id, child.id]),
      wiki_links: captureWikiLinks(ctx, 'topic', [id, child.id]),
    },
  };
  recordUndoAction(ctx, {
    action_type: 'topic_split',
    label: `拆分章节「${existing.title}」`,
    entity_type: 'topic',
    entity_id: id,
    before: beforeSnap,
    after: afterSnap,
  });

  return { parent: getTopic(ctx, id)!, child };
}
