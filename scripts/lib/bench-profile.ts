/**
 * 大数据压测 `--mode=profile` 子模块：将 listTopics / listExtracts / syncMirrorNow / getSnapshot
 * 拆解到 SQL 与 JS 两层，检查相关子查询、双链扫描、JSON 序列化及外键索引命中情况。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BlockRow, CountRow, TopicWithCountsRow } from '../../server/db/rows.ts';
import { extractWikiLinks } from '../../shared/parser.ts';
import { SymbioteStore } from '../../server/store.ts';
import { TIERS, seedTier } from '../../test/large-fixture.ts';

export interface OpResult {
  ok: boolean;
  ms: number;
  extra?: Record<string, number | string>;
  error?: string;
}

interface NoteLinkRow {
  id: string;
  title: string;
  body: string;
}

interface QueryPlanRow {
  detail: string;
}

export function roundMs(ms: number): number {
  return Math.round(ms * 10) / 10;
}

export function countTableRows(
  store: SymbioteStore,
  table: 'topics' | 'topic_blocks' | 'extracts' | 'cards' | 'review_log',
): number {
  const row = store.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as CountRow | undefined;
  return Number(row?.c ?? 0);
}

export async function measureOp<T>(
  _label: string,
  fn: () => Promise<T> | T,
  extraOf?: (value: T) => Record<string, number | string>,
): Promise<{ result: OpResult; value?: T }> {
  const t0 = performance.now();
  try {
    const value = await fn();
    const ms = performance.now() - t0;
    return { result: { ok: true, ms: roundMs(ms), extra: extraOf?.(value) }, value };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      result: { ok: false, ms: roundMs(performance.now() - t0), error: message },
    };
  }
}

export async function runProfile(topicCount: number): Promise<Record<string, number | string>> {
  const tier = TIERS.find((t) => t.topics === topicCount) ?? {
    ...TIERS[2],
    label: `P${topicCount}`,
    topics: topicCount,
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `symbiote-profile-${topicCount}-`));
  const store = new SymbioteStore(dataDir);
  const out: Record<string, number | string> = {};
  console.log(
    `profile ${tier.label}: topics=${tier.topics} cards=${tier.cards} extracts=${tier.extracts} reviews=${tier.reviews}`,
  );
  out.seed_ms = roundMs(seedTier(store, tier));
  store.setSetting('scheduler_mode', 'fsrs-6');
  out.init_fsrs_ms = (await measureOp('init', () => store.init())).result.ms;

  const t0 = performance.now();
  const rows = store.db
    .prepare(
      `SELECT t.*,
        (SELECT COUNT(*) FROM extracts e WHERE e.topic_id = t.id AND e.status != 'dropped') AS extract_count,
        (SELECT COUNT(*) FROM cards c WHERE c.topic_id = t.id) AS card_count
       FROM topics t
       ORDER BY t.pinned DESC, t.priority DESC, t.created_at DESC`,
    )
    .all() as unknown as TopicWithCountsRow[];
  out.listTopics_sql_ms = roundMs(performance.now() - t0);

  const t1 = performance.now();
  const allNotes = store.db.prepare('SELECT id, title, body FROM notes').all() as unknown as NoteLinkRow[];
  const allTopics = rows.map((r) => ({ id: r.id, title: r.title, body: r.body }));
  const t2 = performance.now();
  let hits = 0;
  for (const r of rows) {
    const titleLower = String(r.title).toLowerCase();
    for (const other of allTopics) {
      if (other.id !== r.id && extractWikiLinks(other.body).some((w) => w.toLowerCase() === titleLower)) {
        hits++;
      }
    }
    for (const n of allNotes) {
      if (extractWikiLinks(n.body).some((w) => w.toLowerCase() === titleLower)) hits++;
    }
  }
  out.linksIn_loop_ms = roundMs(performance.now() - t2);
  out.linksIn_hits = hits;
  out.fetch_bodies_ms = roundMs(t2 - t1);

  const t3 = performance.now();
  const blockRows = store.db
    .prepare('SELECT uid, topic_id, ord, text FROM topic_blocks ORDER BY topic_id, ord ASC')
    .all() as unknown as BlockRow[];
  out.blocks_query_ms = roundMs(performance.now() - t3);
  out.block_rows = blockRows.length;

  const tEx0 = performance.now();
  out.extracts_count = countTableRows(store, 'extracts');
  out.listExtracts_ms = (await measureOp('listExtracts', () => store.listExtracts())).result.ms;
  const tEx1 = performance.now();
  store.db.prepare('SELECT e.id, (SELECT COUNT(*) FROM cards c WHERE c.extract_id = e.id) FROM extracts e').all();
  out.extract_cardcount_subquery_ms = roundMs(performance.now() - tEx1);
  out.extracts_query_ms = roundMs(performance.now() - tEx0);

  out.listNotes_ms = (await measureOp('listNotes', () => store.listNotes())).result.ms;
  out.listTopics_ms = (await measureOp('listTopics', () => store.listTopics())).result.ms;
  out.syncMirrorNow_ms = (await measureOp('syncMirrorNow', () => store.syncMirrorNow())).result.ms;

  const snapRun = await measureOp(
    'getSnapshot',
    () => store.getSnapshot(),
    (snap) => ({ json_bytes: JSON.stringify(snap).length }),
  );
  out.getSnapshot_ms = snapRun.result.ms;
  out.snapshot_json_bytes = Number(snapRun.result.extra?.json_bytes ?? 0);
  const tStr = performance.now();
  JSON.stringify(snapRun.value);
  out.snapshot_stringify_ms = roundMs(performance.now() - tStr);

  const explain = (sql: string, arg: string): string => {
    const plan = store.db.prepare(sql).all(arg) as unknown as QueryPlanRow[];
    return plan.map((p) => p.detail).join(' | ');
  };
  out.extract_count_plan = explain(
    'EXPLAIN QUERY PLAN SELECT COUNT(*) FROM cards c WHERE c.extract_id = ?',
    'ext_0',
  );
  out.topic_count_plan = explain(
    'EXPLAIN QUERY PLAN SELECT COUNT(*) FROM cards c WHERE c.topic_id = ?',
    'top_0',
  );

  await store.close().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
  return out;
}
