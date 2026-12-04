import type { DatabaseSync } from 'node:sqlite';
import { extractWikiLinks } from '../../shared/parser.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import { getCachedStatement, type StoreContext } from './context.ts';

export type WikiLinkSourceType = 'topic' | 'note';
export type WikiLinkDbTarget = StoreContext | DatabaseSync;

export interface BacklinkItem {
  id: string;
  title: string;
  type: WikiLinkSourceType;
}

interface BacklinkJoinRow {
  target_norm: string;
  src_type: WikiLinkSourceType;
  src_id: string;
  src_title: string | null;
}

const SQL_DELETE_SOURCE_LINKS = 'DELETE FROM wiki_links WHERE src_type = ? AND src_id = ?';
const SQL_INSERT_LINK = `INSERT OR IGNORE INTO wiki_links (src_type, src_id, target_norm, target_raw)
     VALUES (?, ?, ?, ?)`;
const SQL_BACKLINKS_FOR_TITLE = `SELECT wl.src_type, wl.src_id,
              CASE wl.src_type
                WHEN 'topic' THEN CASE WHEN t.is_folder = 0 THEN t.title ELSE NULL END
                WHEN 'note'  THEN n.title
              END AS src_title
       FROM wiki_links wl
       LEFT JOIN topics t ON wl.src_type = 'topic' AND t.id = wl.src_id
       LEFT JOIN notes  n ON wl.src_type = 'note'  AND n.id = wl.src_id
       WHERE wl.target_norm = ?`;
const SQL_ALL_BACKLINKS = `SELECT wl.target_norm, wl.src_type, wl.src_id,
              CASE wl.src_type
                WHEN 'topic' THEN CASE WHEN t.is_folder = 0 THEN t.title ELSE NULL END
                WHEN 'note'  THEN n.title
              END AS src_title
       FROM wiki_links wl
       LEFT JOIN topics t ON wl.src_type = 'topic' AND t.id = wl.src_id
       LEFT JOIN notes  n ON wl.src_type = 'note'  AND n.id = wl.src_id`;

/**
 * 同步单篇文档/笔记的 `[[WikiLink]]` 出链到 `wiki_links` 倒排索引表。
 * 去重规则以 `(src_type, src_id, target_norm)` 为主键。
 */
export function syncWikiLinksForSource(
  db: WikiLinkDbTarget,
  srcType: WikiLinkSourceType,
  srcId: string,
  body: string,
): void {
  getCachedStatement(db, SQL_DELETE_SOURCE_LINKS).run(srcType, srcId);

  const rawTargets = extractWikiLinks(body);
  if (rawTargets.length === 0) return;

  const insert = getCachedStatement(db, SQL_INSERT_LINK);

  const seenNorm = new Set<string>();
  for (const raw of rawTargets) {
    const norm = normalizeWikiTitle(raw);
    if (!norm || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    insert.run(srcType, srcId, norm, raw);
  }
}

/** 删除源实体在 `wiki_links` 中的所有出链记录。 */
export function deleteWikiLinksForSource(
  db: WikiLinkDbTarget,
  srcType: WikiLinkSourceType,
  srcId: string,
): void {
  getCachedStatement(db, SQL_DELETE_SOURCE_LINKS).run(srcType, srcId);
}

/** 查询所有指向指定标题（按归一化键匹配）的反向链接来源，排除自身标题同名误撞交由调用方按 id 过滤。 */
export function getBacklinksForTitle(db: WikiLinkDbTarget, title: string): BacklinkItem[] {
  const norm = normalizeWikiTitle(title);
  if (!norm) return [];

  const rows = getCachedStatement(db, SQL_BACKLINKS_FOR_TITLE).all(
    norm,
  ) as unknown as Array<Omit<BacklinkJoinRow, 'target_norm'>>;

  const seen = new Set<string>();
  const result: BacklinkItem[] = [];
  for (const row of rows) {
    if (row.src_title === null || row.src_title === undefined) continue;
    const key = `${row.src_type}:${row.src_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: String(row.src_id),
      title: String(row.src_title),
      type: row.src_type,
    });
  }
  return result;
}

const SQL_ALL_OUTLINKS = `SELECT src_type, src_id, target_norm FROM wiki_links`;

/**
 * 一次性读取全库已索引的 `wiki_links` 出链映射，按 `src_type:src_id -> target_norm[]` 返回。
 * 供分析与图谱服务在不读取全文正文的前提下 O(N) 构建双向知识图谱。
 */
export function getAllOutlinksMap(db: WikiLinkDbTarget): Map<string, string[]> {
  const rows = getCachedStatement(db, SQL_ALL_OUTLINKS).all() as unknown as Array<{
    src_type: WikiLinkSourceType;
    src_id: string;
    target_norm: string;
  }>;
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${row.src_type}:${row.src_id}`;
    const list = map.get(key);
    const norm = String(row.target_norm);
    if (list) list.push(norm);
    else map.set(key, [norm]);
  }
  return map;
}

/**
 * 一次性加载全库 `target_norm -> BacklinkItem[]` 映射，供列表查询 O(1) 查找入链。
 */
export function getAllBacklinksMap(db: WikiLinkDbTarget): Map<string, BacklinkItem[]> {
  const rows = getCachedStatement(db, SQL_ALL_BACKLINKS).all() as unknown as BacklinkJoinRow[];

  const map = new Map<string, BacklinkItem[]>();
  const seenPerTarget = new Map<string, Set<string>>();

  for (const row of rows) {
    if (row.src_title === null || row.src_title === undefined) continue;
    const norm = String(row.target_norm);
    const key = `${row.src_type}:${row.src_id}`;

    let seen = seenPerTarget.get(norm);
    if (!seen) {
      seen = new Set<string>();
      seenPerTarget.set(norm, seen);
    }
    if (seen.has(key)) continue;
    seen.add(key);

    const item: BacklinkItem = {
      id: String(row.src_id),
      title: String(row.src_title),
      type: row.src_type,
    };
    const list = map.get(norm);
    if (list) list.push(item);
    else map.set(norm, [item]);
  }
  return map;
}
