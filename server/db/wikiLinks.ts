import type { DatabaseSync } from 'node:sqlite';
import { extractWikiLinks } from '../../shared/parser.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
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

const BACKLINK_BATCH_LIMIT = Math.max(SQL_IN_CHUNK_SIZE, 1000);
const SQL_DELETE_SOURCE_LINKS = 'DELETE FROM wiki_links WHERE src_type = ? AND src_id = ?';
const SQL_SELECT_SOURCE_LINKS = 'SELECT target_norm, target_raw FROM wiki_links WHERE src_type = ? AND src_id = ?';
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
const SQL_BACKLINKS_FOR_TITLES = `SELECT wl.target_norm, wl.src_type, wl.src_id,
              CASE wl.src_type
                WHEN 'topic' THEN CASE WHEN t.is_folder = 0 THEN t.title ELSE NULL END
                WHEN 'note'  THEN n.title
              END AS src_title
       FROM wiki_links wl
       LEFT JOIN topics t ON wl.src_type = 'topic' AND t.id = wl.src_id
       LEFT JOIN notes  n ON wl.src_type = 'note'  AND n.id = wl.src_id
       WHERE wl.target_norm IN (SELECT value FROM json_each(?))`;
const SQL_ALL_BACKLINKS = `SELECT wl.target_norm, wl.src_type, wl.src_id,
              CASE wl.src_type
                WHEN 'topic' THEN CASE WHEN t.is_folder = 0 THEN t.title ELSE NULL END
                WHEN 'note'  THEN n.title
              END AS src_title
       FROM wiki_links wl
       LEFT JOIN topics t ON wl.src_type = 'topic' AND t.id = wl.src_id
       LEFT JOIN notes  n ON wl.src_type = 'note'  AND n.id = wl.src_id`;
const SQL_ALL_OUTLINKS = 'SELECT src_type, src_id, target_norm FROM wiki_links';
const SQL_PRUNE_ORPHAN_LINKS = `DELETE FROM wiki_links
       WHERE (src_type = 'topic' AND NOT EXISTS (
         SELECT 1 FROM topics t WHERE t.id = wiki_links.src_id AND t.is_folder = 0
       ))
       OR (src_type = 'note' AND NOT EXISTS (
         SELECT 1 FROM notes n WHERE n.id = wiki_links.src_id
       ))`;

function appendBacklinkRows(
  rows: ReadonlyArray<BacklinkJoinRow>,
  map: Map<string, BacklinkItem[]>,
  seenPerTarget: Map<string, Set<string>>,
): void {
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
}

export function syncWikiLinksForSource(
  db: WikiLinkDbTarget,
  srcType: WikiLinkSourceType,
  srcId: string,
  body: string,
): void {
  const rawTargets = extractWikiLinks(body);
  const nextPairs: Array<{ norm: string; raw: string }> = [];
  const seenNorm = new Set<string>();
  for (const raw of rawTargets) {
    const norm = normalizeWikiTitle(raw);
    if (!norm || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    nextPairs.push({ norm, raw });
  }

  const existingRows = getCachedStatement(db, SQL_SELECT_SOURCE_LINKS).all(
    srcType,
    srcId,
  ) as unknown as Array<{ target_norm: string; target_raw: string }>;
  if (
    existingRows.length === nextPairs.length &&
    existingRows.every((row) => {
      const next = nextPairs.find((p) => p.norm === String(row.target_norm));
      return next !== undefined && next.raw === String(row.target_raw);
    })
  ) {
    return;
  }

  getCachedStatement(db, SQL_DELETE_SOURCE_LINKS).run(srcType, srcId);
  if (nextPairs.length === 0) return;

  const insert = getCachedStatement(db, SQL_INSERT_LINK);
  for (const pair of nextPairs) {
    insert.run(srcType, srcId, pair.norm, pair.raw);
  }
}

export function deleteWikiLinksForSource(
  db: WikiLinkDbTarget,
  srcType: WikiLinkSourceType,
  srcId: string,
): void {
  getCachedStatement(db, SQL_DELETE_SOURCE_LINKS).run(srcType, srcId);
}

export function pruneOrphanWikiLinks(db: WikiLinkDbTarget): number {
  const res = getCachedStatement(db, SQL_PRUNE_ORPHAN_LINKS).run();
  return Number(res.changes ?? 0);
}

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

export function getBacklinksForTitles(
  db: WikiLinkDbTarget,
  titles: ReadonlyArray<string>,
): Map<string, BacklinkItem[]> {
  const map = new Map<string, BacklinkItem[]>();
  const uniqueNorms: string[] = [];
  const seenInput = new Set<string>();
  for (const title of titles) {
    const norm = normalizeWikiTitle(title);
    if (!norm || seenInput.has(norm)) continue;
    seenInput.add(norm);
    uniqueNorms.push(norm);
    map.set(norm, []);
  }
  if (uniqueNorms.length === 0) return map;

  const stmt = getCachedStatement(db, SQL_BACKLINKS_FOR_TITLES);
  const seenPerTarget = new Map<string, Set<string>>();
  for (let offset = 0; offset < uniqueNorms.length; offset += BACKLINK_BATCH_LIMIT) {
    const chunk = uniqueNorms.slice(offset, offset + BACKLINK_BATCH_LIMIT);
    const rows = stmt.all(JSON.stringify(chunk)) as unknown as BacklinkJoinRow[];
    appendBacklinkRows(rows, map, seenPerTarget);
  }
  return map;
}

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

export function getAllBacklinksMap(db: WikiLinkDbTarget): Map<string, BacklinkItem[]> {
  const rows = getCachedStatement(db, SQL_ALL_BACKLINKS).all() as unknown as BacklinkJoinRow[];
  const map = new Map<string, BacklinkItem[]>();
  const seenPerTarget = new Map<string, Set<string>>();
  appendBacklinkRows(rows, map, seenPerTarget);
  return map;
}
