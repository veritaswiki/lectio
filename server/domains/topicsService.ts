import {
  clampPriority,
  DAY_MS,
  PRIORITY_MAX,
} from '../../shared/constants.ts';
import type {
  DocBlock,
  SourceKind,
  Topic,
  TopicStatus,
} from '../../shared/types.ts';
import { bigrams, dice, PAIR_MIN_SIMILARITY } from '../blocksDp.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapTopicRow,
  uid,
  type BlockRow,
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
import {
  buildLinkIndex,
  isCanonicalLinkIndex,
  toLinkSourceEntries,
  type LinkIndex,
} from './linksAndSearch.ts';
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
  executeBranchAction,
  getTopicBranchStats,
  runReadingMercy,
} from './topicBranchService.ts';
import { ensureBlocks, readBlocks, syncBlocks, topicScopeIds } from './topicsBlocks.ts';

export {
  ensureBlocks,
  executeBranchAction,
  getTopicBranchStats,
  readBlocks,
  runReadingMercy,
  syncBlocks,
  topicScopeIds,
};

export function summarizeTopic(topic: Topic): Topic {
  return {
    ...topic,
    body: '',
    body_loaded: false,
    blocks: (topic.blocks ?? []).map(({ uid: blockUid, ord }) => ({ uid: blockUid, ord, text: '' })),
  };
}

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

interface TopicCountGroupRow {
  topic_id: string;
  c: number;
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

export function listTopics(
  ctx: StoreContext,
  linkIndex?: LinkIndex,
  opts?: { includeBodies?: boolean },
): Topic[] {
  const includeBodies = opts?.includeBodies ?? true;
  const useCache = !linkIndex || isCanonicalLinkIndex(ctx, linkIndex);
  const revision = useCache ? ctx.cacheRevision() : '';

  if (useCache) {
    if (includeBodies && ctx.topicsCache && ctx.topicsCache.revision === revision) {
      return ctx.topicsCache.topics.slice();
    }
    if (!includeBodies) {
      if (ctx.summaryTopicsCache && ctx.summaryTopicsCache.revision === revision) {
        return ctx.summaryTopicsCache.topics.slice();
      }
      if (ctx.topicsCache && ctx.topicsCache.revision === revision) {
        const summarized = ctx.topicsCache.topics.map(summarizeTopic);
        ctx.summaryTopicsCache = { revision, topics: summarized };
        return summarized.slice();
      }
    }
  }

  const extractCounts = new Map<string, number>();
  for (const r of ctx.queryAll<TopicCountGroupRow>(
    `SELECT topic_id, COUNT(*) AS c FROM extracts WHERE status != 'dropped' GROUP BY topic_id`,
  )) {
    extractCounts.set(String(r.topic_id), Number(r.c));
  }

  const cardCounts = new Map<string, number>();
  for (const r of ctx.queryAll<TopicCountGroupRow>(
    'SELECT topic_id, COUNT(*) AS c FROM cards WHERE topic_id IS NOT NULL GROUP BY topic_id',
  )) {
    cardCounts.set(String(r.topic_id), Number(r.c));
  }

  const rows = ctx.queryAll<TopicRow>(
    includeBodies
      ? 'SELECT * FROM topics'
      : `SELECT id, numeric_deck_id, parent_id, title, '' AS body,
          source_kind, source_path, reference, is_folder, is_concept,
          tree_order, priority, a_factor, interval_days, due_at,
          read_at, read_offset, read_point_text, review_count,
          dwell_ms, pinned, status, created_at, updated_at, last_edited_at
         FROM topics`,
  );
  rows.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      Number(b.priority) - Number(a.priority) ||
      Number(b.created_at) - Number(a.created_at),
  );

  const index = linkIndex ?? buildLinkIndex(ctx);
  const blocksByTopic = new Map<string, DocBlock[]>();

  if (includeBodies) {
    const blockRows = ctx.queryAll<Required<Pick<BlockRow, 'uid' | 'topic_id' | 'ord' | 'text'>>>(
      'SELECT uid, topic_id, ord, text FROM topic_blocks',
    );
    const needsSort = new Set<string>();
    for (let i = 0; i < blockRows.length; i += 1) {
      const b = blockRows[i]!;
      const tId = String(b.topic_id);
      const ord = Number(b.ord);
      const block: DocBlock = { uid: String(b.uid), ord, text: String(b.text) };
      const list = blocksByTopic.get(tId);
      if (list) {
        if (list[list.length - 1]!.ord > ord) needsSort.add(tId);
        list.push(block);
      } else {
        blocksByTopic.set(tId, [block]);
      }
    }
    for (const tId of needsSort) {
      blocksByTopic.get(tId)!.sort((a, b) => a.ord - b.ord);
    }
  }

  const topics = rows.map((r) => {
    const id = String(r.id);
    const withCounts: TopicWithCountsRow = {
      ...r,
      extract_count: extractCounts.get(id) ?? 0,
      card_count: cardCounts.get(id) ?? 0,
    };
    const mapped = mapTopicRow(withCounts, blocksByTopic.get(id) ?? [], index.linksInFor(id));
    if (!includeBodies) mapped.body_loaded = false;
    return mapped;
  });

  if (useCache) {
    if (includeBodies) ctx.topicsCache = { revision, topics };
    else ctx.summaryTopicsCache = { revision, topics };
  }

  return topics.slice();
}

export function getTopic(ctx: StoreContext, id: string): Topic | null {
  const row = ctx.queryGet<TopicWithCountsRow>(
    `SELECT t.*,
      (SELECT COUNT(*) FROM extracts e WHERE e.topic_id = t.id AND e.status != 'dropped') AS extract_count,
      (SELECT COUNT(*) FROM cards c WHERE c.topic_id = t.id) AS card_count
     FROM topics t WHERE t.id = ?`,
    id,
  );
  if (!row) return null;
  const linksIn = toLinkSourceEntries(getBacklinksForTitle(ctx, String(row.title)), id);
  return mapTopicRow(row, readBlocks(ctx, id), linksIn);
}

export function getReadingQueue(ctx: StoreContext, topics?: Topic[]): Topic[] {
  const all = topics ?? listTopics(ctx);
  const now = Date.now();
  return all
    .filter((t) => t.status === 'open' && !t.is_folder)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return b.pinned - a.pinned;
      const aDue = a.due_at <= now ? 1 : 0;
      const bDue = b.due_at <= now ? 1 : 0;
      if (aDue !== bDue) return bDue - aDue;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.due_at - b.due_at;
    });
}

export function createTopic(
  ctx: StoreContext,
  input: {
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
  const id = uid('top');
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
