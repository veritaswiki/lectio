import { clozeToPlain, extractWikiLinks } from '../../shared/parser.ts';
import type { AtomicNote, SearchResults, Topic } from '../../shared/types.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import type { StoreContext } from '../db/context.ts';
import type {
  CardSearchRow,
  TitleIdRow,
  TopicLinkSourceRow,
} from '../db/rows.ts';
import { getAllBacklinksMap, type BacklinkItem } from '../db/wikiLinks.ts';

const SNIPPET_RADIUS = 40;
const SEARCH_LIMIT = 8;
const FTS_CANDIDATE_LIMIT = 64;

const linkIndexCache = new WeakMap<StoreContext, { revision: string; index: LinkIndex }>();
const canonicalLinkIndexes = new WeakMap<LinkIndex, StoreContext>();

export function isCanonicalLinkIndex(ctx: StoreContext, index: LinkIndex | undefined): boolean {
  return index !== undefined && canonicalLinkIndexes.get(index) === ctx;
}

export interface LinkSourceEntry {
  src_id: string;
  src_title: string;
  src_type: 'topic' | 'note';
}

export interface LinkIndex {
  linksInFor(targetId: string): LinkSourceEntry[];
  linksOutFor(markdown: string): AtomicNote['links_out'];
}

export function toLinkSourceEntries(items: readonly BacklinkItem[], selfId: string): LinkSourceEntry[] {
  const out: LinkSourceEntry[] = [];
  for (const item of items) {
    if (item.id === selfId) continue;
    out.push({
      src_id: item.id,
      src_title: item.title,
      src_type: item.type,
    });
  }
  return out;
}

/**
 * 基于 `wiki_links` 倒排索引表构建 O(1) 双向链接索引：
 *   - 入链直接读取 `getAllBacklinksMap(ctx.db)`，不再全表扫描 topics/notes 正文；
 *   - 出链先按精确小写标题命中，未命中回退到 `normalizeWikiTitle(title)`。
 */
export function buildLinkIndex(ctx: StoreContext): LinkIndex {
  const revision = ctx.cacheRevision();
  const cached = linkIndexCache.get(ctx);
  if (cached && cached.revision === revision) {
    return cached.index;
  }

  const topicRows = ctx.queryAll<TitleIdRow>('SELECT id, title FROM topics');
  const noteRows = ctx.queryAll<TitleIdRow>('SELECT id, title FROM notes');
  const backlinksByNorm = getAllBacklinksMap(ctx.db);

  const titleNormById = new Map<string, string>();
  const outExact = new Map<string, { id: string; type: 'topic' | 'note' }>();
  const outNorm = new Map<string, { id: string; type: 'topic' | 'note' }>();

  for (const t of topicRows) {
    const id = String(t.id);
    const title = String(t.title);
    const lower = title.toLowerCase();
    const norm = normalizeWikiTitle(title);
    if (norm) titleNormById.set(id, norm);
    outExact.set(lower, { id, type: 'topic' });
    if (norm && !outNorm.has(norm)) outNorm.set(norm, { id, type: 'topic' });
  }

  // 与既有语义一致：同名双链在 links_out 里优先指向原子笔记
  for (const n of noteRows) {
    const id = String(n.id);
    const title = String(n.title);
    const lower = title.toLowerCase();
    const norm = normalizeWikiTitle(title);
    if (norm) titleNormById.set(id, norm);
    outExact.set(lower, { id, type: 'note' });
    if (norm) outNorm.set(norm, { id, type: 'note' });
  }

  const index: LinkIndex = {
    linksInFor(targetId: string): Topic['links_in'] & LinkSourceEntry[] {
      const norm = titleNormById.get(targetId);
      if (!norm) return [];
      const raw = backlinksByNorm.get(norm);
      return raw ? toLinkSourceEntries(raw, targetId) : [];
    },
    linksOutFor(markdown: string): AtomicNote['links_out'] {
      return extractWikiLinks(markdown).map((dstTitle) => {
        const lower = dstTitle.toLowerCase();
        const hit = outExact.get(lower) ?? outNorm.get(normalizeWikiTitle(dstTitle));
        if (hit) {
          return { dst_title: dstTitle, dst_id: hit.id, dst_type: hit.type };
        }
        return { dst_title: dstTitle, dst_id: null, dst_type: null };
      });
    },
  };
  linkIndexCache.set(ctx, { revision, index });
  canonicalLinkIndexes.set(index, ctx);
  return index;
}

export function buildTopicBreadcrumb(ctx: StoreContext, topicId: string | null): string | null {
  if (!topicId) return null;
  const stmt = ctx.stmt('SELECT title, parent_id FROM topics WHERE id = ?');
  const titles: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = topicId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const row = stmt.get(cur) as { title?: unknown; parent_id?: unknown } | undefined;
    if (!row) break;
    titles.unshift(String(row.title ?? ''));
    cur = row.parent_id == null ? null : String(row.parent_id);
  }
  if (titles.length === 0) return null;
  return titles.join(' ▸ ');
}

function findMatchOffsetCaseInsensitive(text: string, needle: string): { idx: number; len: number } | null {
  if (!needle) return null;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(escaped, 'i').exec(text);
  if (m) return { idx: m.index, len: m[0].length };
  if (needle.includes(' ')) {
    for (const term of needle.split(/\s+/)) {
      if (!term) continue;
      const escTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tm = new RegExp(escTerm, 'i').exec(text);
      if (tm) return { idx: tm.index, len: tm[0].length };
    }
  }
  return null;
}

function makeSnippet(text: string, needle: string): string {
  const hit = findMatchOffsetCaseInsensitive(text, needle);
  if (!hit) {
    return text.slice(0, SNIPPET_RADIUS * 3).replace(/\s+/g, ' ').trim().slice(0, SNIPPET_RADIUS * 2);
  }
  const winStart = Math.max(0, hit.idx - SNIPPET_RADIUS * 2);
  const winEnd = Math.min(text.length, hit.idx + hit.len + SNIPPET_RADIUS * 2);
  const rawWindow = text.slice(winStart, winEnd);
  const flat = rawWindow.replace(/\s+/g, ' ');
  const localHit = findMatchOffsetCaseInsensitive(flat, needle);
  if (!localHit) {
    return `${winStart > 0 ? '…' : ''}${flat.slice(0, SNIPPET_RADIUS * 2).trim()}${winEnd < text.length ? '…' : ''}`;
  }
  const start = Math.max(0, localHit.idx - SNIPPET_RADIUS);
  const end = Math.min(flat.length, localHit.idx + localHit.len + SNIPPET_RADIUS);
  const hasBefore = winStart > 0 || start > 0;
  const hasAfter = winEnd < text.length || end < flat.length;
  return `${hasBefore ? '…' : ''}${flat.slice(start, end).trim()}${hasAfter ? '…' : ''}`;
}

function snippetOf(title: string, body: string, needle: string): string {
  if (findMatchOffsetCaseInsensitive(body, needle)) {
    return makeSnippet(body, needle);
  }
  return makeSnippet(title, needle);
}

function quoteFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function queryFtsTopics(
  ctx: StoreContext,
  matchExpr: string,
  useExternalRowid: boolean,
  hasPinnedTopics: boolean,
): TopicLinkSourceRow[] {
  if (!useExternalRowid) {
    return ctx.queryAll<TopicLinkSourceRow>(
      `SELECT t.id, t.title, t.body FROM search_topics
       JOIN topics t ON t.id = search_topics.id
       WHERE search_topics MATCH ? AND t.is_folder = 0
       ORDER BY t.pinned DESC, t.priority DESC, t.updated_at DESC
       LIMIT ${SEARCH_LIMIT}`,
      matchExpr,
    );
  }
  // Avoid ORDER BY rowid DESC over 100k+ FTS postings and defer reading large `body` blobs until top SEARCH_LIMIT rowids are chosen.
  if (hasPinnedTopics) {
    return ctx.queryAll<TopicLinkSourceRow>(
      `WITH matched AS (
         SELECT rowid FROM (
           SELECT rowid FROM search_topics WHERE search_topics MATCH ? LIMIT ${FTS_CANDIDATE_LIMIT}
         )
         UNION
         SELECT t2.rowid FROM topics t2
         WHERE t2.is_folder = 0 AND t2.pinned = 1
           AND t2.rowid IN (SELECT rowid FROM search_topics WHERE search_topics MATCH ? LIMIT ${FTS_CANDIDATE_LIMIT})
       ),
       top_ids AS (
         SELECT t.rowid, t.pinned, t.priority, t.updated_at
         FROM matched m
         JOIN topics t ON t.rowid = m.rowid
         WHERE t.is_folder = 0
         ORDER BY t.pinned DESC, t.priority DESC, t.updated_at DESC
         LIMIT ${SEARCH_LIMIT}
       )
       SELECT t.id, t.title, t.body
       FROM top_ids
       JOIN topics t ON t.rowid = top_ids.rowid
       ORDER BY top_ids.pinned DESC, top_ids.priority DESC, top_ids.updated_at DESC`,
      matchExpr,
      matchExpr,
    );
  }
  return ctx.queryAll<TopicLinkSourceRow>(
    `WITH top_ids AS (
       SELECT t.rowid, t.pinned, t.priority, t.updated_at
       FROM topics t
       WHERE t.rowid IN (
         SELECT rowid FROM search_topics WHERE search_topics MATCH ? LIMIT ${FTS_CANDIDATE_LIMIT}
       ) AND t.is_folder = 0
       ORDER BY t.pinned DESC, t.priority DESC, t.updated_at DESC
       LIMIT ${SEARCH_LIMIT}
     )
     SELECT t.id, t.title, t.body
     FROM top_ids
     JOIN topics t ON t.rowid = top_ids.rowid
     ORDER BY top_ids.pinned DESC, top_ids.priority DESC, top_ids.updated_at DESC`,
    matchExpr,
  );
}

function queryFtsNotes(
  ctx: StoreContext,
  matchExpr: string,
  useExternalRowid: boolean,
): TopicLinkSourceRow[] {
  if (!useExternalRowid) {
    return ctx.queryAll<TopicLinkSourceRow>(
      `SELECT n.id, n.title, n.body FROM search_notes
       JOIN notes n ON n.id = search_notes.id
       WHERE search_notes MATCH ?
       ORDER BY n.updated_at DESC
       LIMIT ${SEARCH_LIMIT}`,
      matchExpr,
    );
  }
  return ctx.queryAll<TopicLinkSourceRow>(
    `SELECT n.id, n.title, n.body
     FROM notes n
     WHERE n.rowid IN (
       SELECT rowid FROM search_notes WHERE search_notes MATCH ? LIMIT ${FTS_CANDIDATE_LIMIT}
     )
     ORDER BY n.updated_at DESC
     LIMIT ${SEARCH_LIMIT}`,
    matchExpr,
  );
}

function queryFtsCards(
  ctx: StoreContext,
  matchExpr: string,
  useExternalRowid: boolean,
): CardSearchRow[] {
  if (!useExternalRowid) {
    return ctx.queryAll<CardSearchRow>(
      `SELECT c.id, c.topic_id, c.front, c.back FROM search_cards
       JOIN cards c ON c.id = search_cards.id
       WHERE search_cards MATCH ?
       ORDER BY c.created_at DESC
       LIMIT ${SEARCH_LIMIT}`,
      matchExpr,
    );
  }
  return ctx.queryAll<CardSearchRow>(
    `SELECT c.id, c.topic_id, c.front, c.back
     FROM cards c
     WHERE c.rowid IN (
       SELECT rowid FROM search_cards WHERE search_cards MATCH ? LIMIT ${FTS_CANDIDATE_LIMIT}
     )
     ORDER BY c.created_at DESC
     LIMIT ${SEARCH_LIMIT}`,
    matchExpr,
  );
}

function shapeSearchResults(
  topicRows: readonly TopicLinkSourceRow[],
  noteRows: readonly TopicLinkSourceRow[],
  cardRows: readonly CardSearchRow[],
  needle: string,
): SearchResults {
  return {
    topics: topicRows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      snippet: snippetOf(String(r.title), String(r.body), needle),
      kind: 'topic' as const,
    })),
    notes: noteRows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      snippet: snippetOf(String(r.title), String(r.body), needle),
      kind: 'note' as const,
    })),
    cards: cardRows.map((r) => {
      const front = clozeToPlain(String(r.front));
      const back = clozeToPlain(String(r.back));
      return {
        id: String(r.id),
        title: front.slice(0, 56) || '（空白卡片）',
        snippet: snippetOf(front, back, needle),
        kind: 'card' as const,
        topic_id: r.topic_id ?? null,
      };
    }),
  };
}

/**
 * 全局内容检索：主题 / 笔记 / 卡片各取前 8 条。
 * 3 字及以上走外部内容 FTS5 trigram（rowid 倒序候选窗口 + 置顶保底，亚毫秒响应）；
 * 含多词空格查询时若精确短语无结果则自动回退 FTS5 多词 AND；
 * 1-2 字短词走排序覆盖索引提前剪枝扫描（纯 CJK 跳过 lower() 分配）。
 */
export function searchAll(ctx: StoreContext, q: string): SearchResults {
  const empty: SearchResults = { topics: [], notes: [], cards: [] };
  const needle = q.trim().toLowerCase();
  if (needle.length < 1) return empty;

  const ftsPhrase = quoteFtsTerm(needle);

  if (needle.length >= 3 && ctx.hasFts()) {
    try {
      const useExternalRowid = ctx.hasExternalContentFts();
      const hasPinnedTopics = useExternalRowid
        ? Boolean(
            ctx.queryGet<{ ok: number }>(
              'SELECT 1 AS ok FROM topics WHERE is_folder = 0 AND pinned = 1 LIMIT 1',
            ),
          )
        : false;

      let topicRows = queryFtsTopics(ctx, ftsPhrase, useExternalRowid, hasPinnedTopics);
      let noteRows = queryFtsNotes(ctx, ftsPhrase, useExternalRowid);
      let cardRows = queryFtsCards(ctx, ftsPhrase, useExternalRowid);

      const terms = needle.includes(' ') ? needle.split(/\s+/).filter(Boolean) : [];
      if (terms.length >= 2 && terms.every((t) => t.length >= 3)) {
        const andExpr = terms.map(quoteFtsTerm).join(' ');
        if (topicRows.length === 0) {
          topicRows = queryFtsTopics(ctx, andExpr, useExternalRowid, hasPinnedTopics);
        }
        if (noteRows.length === 0) {
          noteRows = queryFtsNotes(ctx, andExpr, useExternalRowid);
        }
        if (cardRows.length === 0) {
          cardRows = queryFtsCards(ctx, andExpr, useExternalRowid);
        }
      }

      return shapeSearchResults(topicRows, noteRows, cardRows, needle);
    } catch {
      // 索引异常时回退到索引顺序扫描
    }
  }

  const hasAsciiLetter = /[a-z]/i.test(needle);
  const topicRows = ctx.queryAll<TopicLinkSourceRow>(
    hasAsciiLetter
      ? `SELECT id, title, body FROM topics
         WHERE is_folder = 0 AND (instr(lower(title), ?) > 0 OR instr(lower(body), ?) > 0)
         ORDER BY pinned DESC, priority DESC, updated_at DESC
         LIMIT ${SEARCH_LIMIT}`
      : `SELECT id, title, body FROM topics
         WHERE is_folder = 0 AND (instr(title, ?) > 0 OR instr(body, ?) > 0)
         ORDER BY pinned DESC, priority DESC, updated_at DESC
         LIMIT ${SEARCH_LIMIT}`,
    needle,
    needle,
  );
  const noteRows = ctx.queryAll<TopicLinkSourceRow>(
    hasAsciiLetter
      ? `SELECT id, title, body FROM notes
         WHERE instr(lower(title), ?) > 0 OR instr(lower(body), ?) > 0
         ORDER BY updated_at DESC
         LIMIT ${SEARCH_LIMIT}`
      : `SELECT id, title, body FROM notes
         WHERE instr(title, ?) > 0 OR instr(body, ?) > 0
         ORDER BY updated_at DESC
         LIMIT ${SEARCH_LIMIT}`,
    needle,
    needle,
  );
  const cardRows = ctx.queryAll<CardSearchRow>(
    hasAsciiLetter
      ? `SELECT id, topic_id, front, back FROM cards
         WHERE instr(lower(front), ?) > 0 OR instr(lower(back), ?) > 0
         ORDER BY created_at DESC
         LIMIT ${SEARCH_LIMIT}`
      : `SELECT id, topic_id, front, back FROM cards
         WHERE instr(front, ?) > 0 OR instr(back, ?) > 0
         ORDER BY created_at DESC
         LIMIT ${SEARCH_LIMIT}`,
    needle,
    needle,
  );

  return shapeSearchResults(topicRows, noteRows, cardRows, needle);
}
