import type { DocBlock, Topic } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapTopicRow,
  type BlockRow,
  type TopicRow,
  type TopicWithCountsRow,
} from '../db/rows.ts';
import { getBacklinksForTitle } from '../db/wikiLinks.ts';
import {
  buildLinkIndex,
  isCanonicalLinkIndex,
  toLinkSourceEntries,
  type LinkIndex,
} from './linksAndSearch.ts';
import { readBlocks } from './topicsBlocks.ts';

interface TopicCountGroupRow {
  topic_id: string;
  c: number;
}

export function summarizeTopic(topic: Topic): Topic {
  return {
    ...topic,
    body: '',
    body_loaded: false,
    blocks: (topic.blocks ?? []).map(({ uid: blockUid, ord }) => ({ uid: blockUid, ord, text: '' })),
  };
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
