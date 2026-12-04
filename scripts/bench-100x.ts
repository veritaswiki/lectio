#!/usr/bin/env node
/**
 * Lectio 100× Realistic Complex Benchmark Suite (Backend + SQLite + HTTP + Algorithmic Stress)
 *
 * Usage:
 *   node --experimental-strip-types scripts/bench-100x.ts --db /tmp/lectio-x100 --out /tmp/before.json
 *   node --experimental-strip-types scripts/bench-100x.ts --db /tmp/lectio-x100 --reuse --out /tmp/after.json
 *
 * Guarantees strict same-scenario A/B:
 * - Same exact X100 SQLite database (10k hierarchical topics + 3k-block Mega-Book + 100k cards
 *   + 200k extracts + 500k reviews + 2k notes + 20k vocab words + 100k occurrences)
 * - Measures real end-to-end HTTP routes (with Accept-Encoding: br,gzip), store ops,
 *   concurrent multi-request throughput, and SQLite EXPLAIN QUERY PLAN scan audit.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import { computeDeterministicLayout } from '../src/features/memory/topologyLayout.ts';
import { buildLibraryTree, visibleLibraryRows, allFolderIds } from '../src/app/treeModel.ts';
import type { KnowledgeGraphEdge, KnowledgeGraphNode } from '../shared/types.ts';
import { MEGA_BOOK_ID, seedComplexCorpus, X100_PROFILE, X10_PROFILE } from './lib/x100-fixture.ts';

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
    } else if (argv[i + 1] && !argv[i + 1]!.startsWith('--')) {
      args[token.slice(2)] = argv[++i]!;
    } else {
      args[token.slice(2)] = true;
    }
  }
  return args;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(3));
}

function stats(values: number[]) {
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return {
    min_ms: Number(Math.min(...values).toFixed(3)),
    p50_ms: percentile(values, 50),
    p95_ms: percentile(values, 95),
    p99_ms: percentile(values, 99),
    mean_ms: Number(mean.toFixed(3)),
    samples: values.length,
  };
}

async function benchHttp(
  baseUrl: string,
  reqPath: string,
  init?: RequestInit,
): Promise<{ status: number; ms: number; bytes: number; etag: string | null; json?: unknown }> {
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}${reqPath}`, {
    ...init,
    headers: {
      'Accept-Encoding': 'br, gzip',
      ...(init?.headers ?? {}),
    },
  });
  const buf = await res.arrayBuffer();
  const ms = performance.now() - t0;
  let json: unknown;
  if (res.status !== 304 && buf.byteLength > 0 && buf.byteLength < 2_000_000) {
    try {
      json = JSON.parse(Buffer.from(buf).toString('utf8'));
    } catch {
      /* ignore */
    }
  }
  return {
    status: res.status,
    ms: Number(ms.toFixed(3)),
    bytes: buf.byteLength,
    etag: res.headers.get('etag'),
    json,
  };
}

function auditQueryPlans(store: SymbioteStore) {
  const now = Date.now();
  const todayStart = now - 86_400_000;
  const queries: Array<{ name: string; sql: string; params: Array<string | number | null> }> = [
    {
      name: 'dataRevision:topics_max_updated',
      sql: 'SELECT COALESCE(MAX(updated_at), 0) FROM topics',
      params: [],
    },
    {
      name: 'dataRevision:notes_max_updated',
      sql: 'SELECT COALESCE(MAX(updated_at), 0) FROM notes',
      params: [],
    },
    {
      name: 'dataRevision:cards_max_created',
      sql: 'SELECT COALESCE(MAX(created_at), 0) FROM cards',
      params: [],
    },
    {
      name: 'dataRevision:review_log_max_id',
      sql: 'SELECT COALESCE(MAX(id), 0) FROM review_log',
      params: [],
    },
    {
      name: 'reviews:rolling_median_rt',
      sql: 'SELECT duration_ms FROM review_log WHERE duration_ms >= 300 AND duration_ms <= 120000 ORDER BY reviewed_at DESC, id DESC LIMIT 80',
      params: [],
    },
    {
      name: 'analytics:review_log_by_time',
      sql: 'SELECT rating, duration_ms, state_before, reviewed_at FROM review_log ORDER BY reviewed_at ASC',
      params: [],
    },
    {
      name: 'telemetry:review_log_today',
      sql: 'SELECT COUNT(*) FROM review_log WHERE reviewed_at >= ?',
      params: [todayStart],
    },
    {
      name: 'vocab:cards_by_vocab_word_id',
      sql: 'SELECT COUNT(*) FROM cards WHERE vocab_word_id = ?',
      params: ['voc_00000'],
    },
    {
      name: 'vocab:occurrences_by_topic',
      sql: 'SELECT word_id, COUNT(*) FROM vocab_occurrences WHERE topic_id = ? GROUP BY word_id',
      params: [MEGA_BOOK_ID],
    },
    {
      name: 'vocab:occurrences_by_word_latest',
      sql: 'SELECT sentence FROM vocab_occurrences WHERE word_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      params: ['voc_00000'],
    },
    {
      name: 'extracts:by_topic_active',
      sql: "SELECT * FROM extracts WHERE topic_id = ? AND status != 'dropped' ORDER BY block_index ASC, ord ASC, created_at ASC",
      params: [MEGA_BOOK_ID],
    },
    {
      name: 'cards:by_extract',
      sql: 'SELECT COUNT(*) FROM cards WHERE extract_id = ?',
      params: ['ext_0'],
    },
  ];

  const results: Array<{ name: string; fullScan: boolean; tempBtree: boolean; plan: string }> = [];
  for (const q of queries) {
    const rows = store.db
      .prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
      .all(...q.params) as Array<{ detail: string }>;
    const plan = rows.map((r) => r.detail).join(' | ');
    const fullScan = /\bSCAN\s+(?!CONSTANT|SUBQUERY)/i.test(plan) && !/COVERING INDEX/i.test(plan);
    const tempBtree = /USE TEMP B-TREE/i.test(plan);
    results.push({ name: q.name, fullScan, tempBtree, plan });
  }
  return results;
}

async function benchAlgorithmicFrontendHotspots(store: SymbioteStore) {
  // 1. LibraryTree build + flatten on 10,000 hierarchical topics
  const snap = await store.getSnapshot({ includeBodies: false, compactStream: true, includeCards: false });
  const topics = snap.topics;
  const tTree0 = performance.now();
  const tree = buildLibraryTree(topics, 'manual', undefined, { includeCards: false });
  const tTreeBuildMs = performance.now() - tTree0;

  const expandedFolders = new Set(allFolderIds(tree));
  const tFlat0 = performance.now();
  const rows = visibleLibraryRows(tree, expandedFolders);
  const tFlatMs = performance.now() - tFlat0;

  // 2. Topology force-directed layout at N = 500 & N = 1500 realistic nodes
  const makeGraph = (n: number) => {
    const nodes: KnowledgeGraphNode[] = [];
    const edges: KnowledgeGraphEdge[] = [];
    for (let i = 0; i < n; i++) {
      nodes.push({
        id: `n_${i}`,
        title: `Concept Node ${i}`,
        kind: i % 10 === 0 ? 'folder' : i % 5 === 0 ? 'note' : 'topic',
        parent_id: i > 0 ? `n_${Math.floor((i - 1) / 4)}` : null,
        card_count: i % 20,
        extract_count: i % 7,
        memory_power: 40 + (i % 60),
        avg_recall: 0.65 + (i % 35) * 0.01,
        priority: 50 + (i % 50),
        degree: 3,
      });
      if (i > 0) {
        edges.push({ source: `n_${Math.floor((i - 1) / 4)}`, target: `n_${i}`, kind: 'hierarchy' });
        if (i % 3 === 0) {
          edges.push({ source: `n_${i}`, target: `n_${(i * 17) % n}`, kind: 'wiki_link' });
        }
      }
    }
    return { nodes, edges };
  };

  const g500 = makeGraph(500);
  const tG500 = performance.now();
  computeDeterministicLayout(g500.nodes, g500.edges);
  const layout500Ms = performance.now() - tG500;

  const g1500 = makeGraph(1500);
  const tG1500 = performance.now();
  computeDeterministicLayout(g1500.nodes, g1500.edges);
  const layout1500Ms = performance.now() - tG1500;

  return {
    library_tree_topics: topics.length,
    library_tree_visible_rows: rows.length,
    library_tree_build_ms: Number(tTreeBuildMs.toFixed(2)),
    library_tree_flatten_ms: Number(tFlatMs.toFixed(2)),
    topology_layout_500_nodes_ms: Number(layout500Ms.toFixed(2)),
    topology_layout_1500_nodes_ms: Number(layout1500Ms.toFixed(2)),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const profile = args.profile === 'x10' ? X10_PROFILE : X100_PROFILE;
  const dbDir = typeof args.db === 'string'
    ? path.resolve(args.db)
    : path.join(os.tmpdir(), `lectio-bench-${profile.label.toLowerCase()}`);
  const reuse = Boolean(args.reuse);
  const outPath = typeof args.out === 'string' ? path.resolve(args.out) : null;

  const dbFile = path.join(dbDir, 'symbiote.db');
  const needsSeed = !reuse || !fs.existsSync(dbFile);
  if (needsSeed) {
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.mkdirSync(dbDir, { recursive: true });
  }

  console.log(`\n=== Lectio ${profile.label} Realistic Complex Benchmark ===`);
  console.log(`DB dir: ${dbDir} (${needsSeed ? 'seeding fresh' : 'reusing existing'})`);

  const store = new SymbioteStore(dbDir);
  let seedInfo = null;
  if (needsSeed) {
    seedInfo = seedComplexCorpus(store, profile);
    console.log(
      `Seeded ${seedInfo.profile} in ${seedInfo.seedMs}ms: ` +
        `${seedInfo.topics} topics (${seedInfo.megaBookBlocks}-block mega-book), ` +
        `${seedInfo.cards} cards, ${seedInfo.extracts} extracts, ` +
        `${seedInfo.reviews} reviews, ${seedInfo.notes} notes, ` +
        `${seedInfo.vocabWords} vocab words / ${seedInfo.vocabOccurrences} occs`,
    );
  }
  store.setSetting('scheduler_mode', 'fsrs-6');

  const dbSizeBytes = fs.existsSync(dbFile) ? fs.statSync(dbFile).size : 0;
  console.log(`SQLite DB size: ${(dbSizeBytes / (1024 * 1024)).toFixed(2)} MiB`);

  const handleApi = createApiHandler(store);
  const server = http.createServer(async (req, res) => {
    const handled = await handleApi(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Warm init
    const tInit0 = performance.now();
    await store.init();
    const initMs = Number((performance.now() - tInit0).toFixed(2));
    console.log(`  [B0] store.init()             : ${initMs} ms`);

    // B1: httpCacheTag() / dataRevision() micro-latency (called on every ETag check)
    const revSamples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      store.httpCacheTag('bench');
      revSamples.push(performance.now() - t0);
    }
    console.log(`  [B1] httpCacheTag/dataRev p50 : ${stats(revSamples).p50_ms} ms`);

    // B2: Boot snapshot (Reading mode: include_bodies=0, compact_stream=1, include_cards=0)
    const bootCold = await benchHttp(
      baseUrl,
      '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0',
    );
    const bootWarmSamples: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await benchHttp(
        baseUrl,
        '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0',
      );
      bootWarmSamples.push(r.ms);
    }
    const boot304Samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await benchHttp(
        baseUrl,
        '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0',
        { headers: { 'If-None-Match': bootCold.etag ?? '' } },
      );
      boot304Samples.push(r.ms);
    }
    console.log(
      `  [B2] Boot snapshot cold/w/304 : ${bootCold.ms} / ${stats(bootWarmSamples).p50_ms} / ${stats(boot304Samples).p50_ms} ms (${(bootCold.bytes / 1024).toFixed(1)} KiB)`,
    );

    // B2s: Real-app slim boot snapshot (exact query params used by src/app/useStore.ts)
    const bootSlimCold = await benchHttp(
      baseUrl,
      '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200',
    );
    const bootSlimWarmSamples: number[] = [];
    for (let i = 0; i < 3; i++) {
      bootSlimWarmSamples.push(
        (
          await benchHttp(
            baseUrl,
            '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200',
          )
        ).ms,
      );
    }
    const bootSlim304Samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      bootSlim304Samples.push(
        (
          await benchHttp(
            baseUrl,
            '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200',
            { headers: { 'If-None-Match': bootSlimCold.etag ?? '' } },
          )
        ).ms,
      );
    }
    console.log(
      `  [B2s] App slim boot c/w/304   : ${bootSlimCold.ms} / ${stats(bootSlimWarmSamples).p50_ms} / ${stats(bootSlim304Samples).p50_ms} ms (${(bootSlimCold.bytes / 1024).toFixed(1)} KiB)`,
    );

    // B3: Full memory snapshot (legacy un-windowed parity check)
    const memSnapCold = await benchHttp(baseUrl, '/api/snapshot?include_bodies=0');
    const memSnapWarm = await benchHttp(baseUrl, '/api/snapshot?include_bodies=0');
    const memSnap304 = await benchHttp(baseUrl, '/api/snapshot?include_bodies=0', {
      headers: { 'If-None-Match': memSnapCold.etag ?? '' },
    });
    console.log(
      `  [B3] Mem snapshot cold/w/304  : ${memSnapCold.ms} / ${memSnapWarm.ms} / ${memSnap304.ms} ms (${(memSnapCold.bytes / 1024).toFixed(1)} KiB)`,
    );

    // B3s: Real-app windowed memory snapshot (exact query params used by src/app/useStore.ts)
    const memSlimCold = await benchHttp(
      baseUrl,
      '/api/snapshot?include_bodies=0&compact_stream=0&include_cards=0&include_extracts=0&stream_limit=240&reading_queue_limit=200',
    );
    const memSlimWarm = await benchHttp(
      baseUrl,
      '/api/snapshot?include_bodies=0&compact_stream=0&include_cards=0&include_extracts=0&stream_limit=240&reading_queue_limit=200',
    );
    console.log(
      `  [B3s] App slim mem cold/warm  : ${memSlimCold.ms} / ${memSlimWarm.ms} ms (${(memSlimCold.bytes / 1024).toFixed(1)} KiB)`,
    );

    // B4: Open 3,000-block Mega-Book
    const megaOpenSamples: number[] = [];
    let megaBookBytes = 0;
    let megaBody = '';
    for (let i = 0; i < 3; i++) {
      const r = await benchHttp(baseUrl, `/api/topics/${MEGA_BOOK_ID}`);
      megaOpenSamples.push(r.ms);
      megaBookBytes = r.bytes;
      if (i === 0 && r.json && typeof r.json === 'object') {
        megaBody = String((r.json as { data?: { body?: string } }).data?.body ?? '');
      }
    }
    console.log(`  [B4] Mega-Book open p50       : ${stats(megaOpenSamples).p50_ms} ms (${(megaBookBytes / 1024).toFixed(1)} KiB)`);

    // B5: Live single-block edit in 3,000-block Mega-Book (restore after so DB stays clean for reuse)
    const editSamples: number[] = [];
    if (megaBody.includes('[42] The')) {
      const editedBody = megaBody.replace('[42] The', '[42] The refined');
      for (let i = 0; i < 2; i++) {
        const nextBody = i % 2 === 0 ? editedBody : megaBody;
        const r = await benchHttp(baseUrl, `/api/topics/${MEGA_BOOK_ID}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: nextBody }),
        });
        editSamples.push(r.ms);
      }
    }
    console.log(`  [B5] Mega-Book 1-blk edit p50 : ${stats(editSamples).p50_ms} ms`);

    // B6: Search (3-char CJK, English phrase, 2-char short query)
    const searchCjk3: number[] = [];
    const searchEng: number[] = [];
    const searchShort2: number[] = [];
    for (let i = 0; i < 5; i++) {
      searchCjk3.push((await benchHttp(baseUrl, `/api/search?q=${encodeURIComponent('稳定性')}`)).ms);
      searchEng.push((await benchHttp(baseUrl, `/api/search?q=${encodeURIComponent('forgetting')}`)).ms);
      searchShort2.push((await benchHttp(baseUrl, `/api/search?q=${encodeURIComponent('记忆')}`)).ms);
    }
    console.log(
      `  [B6] Search CJK3/Eng/Short2   : ${stats(searchCjk3).p50_ms} / ${stats(searchEng).p50_ms} / ${stats(searchShort2).p50_ms} ms`,
    );

    // B7: Get active review stream (legacy un-windowed + real-app windowed stream_limit=240)
    const streamCold = await benchHttp(baseUrl, '/api/stream');
    const streamWarm = await benchHttp(baseUrl, '/api/stream');
    const streamWinCold = await benchHttp(baseUrl, '/api/stream?stream_limit=240');
    const streamWinWarm = await benchHttp(baseUrl, '/api/stream?stream_limit=240');
    console.log(`  [B7] Stream cold/warm         : ${streamCold.ms} / ${streamWarm.ms} ms (${(streamCold.bytes / 1024).toFixed(1)} KiB)`);
    console.log(`  [B7s] App windowed stream c/w : ${streamWinCold.ms} / ${streamWinWarm.ms} ms (${(streamWinCold.bytes / 1024).toFixed(1)} KiB)`);

    // B8: Submit 1 review (real-app windowed stream_limit=240 + undo to keep DB clean)
    const reviewSlimSamples: number[] = [];
    for (let i = 0; i < 3; i++) {
      const rev = await benchHttp(baseUrl, '/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: `crd_${i + 1}`, rating: 3, duration_ms: 2800, stream_limit: 240 }),
      });
      reviewSlimSamples.push(rev.ms);
      await benchHttp(baseUrl, '/api/reviews/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream_limit: 240 }),
      });
    }
    console.log(`  [B8s] App windowed review p50 : ${stats(reviewSlimSamples).p50_ms} ms`);

    // Legacy un-windowed review parity check
    const reviewSamples: number[] = [];
    for (let i = 0; i < 2; i++) {
      const rev = await benchHttp(baseUrl, '/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: `crd_${i + 1}`, rating: 3, duration_ms: 2800 }),
      });
      reviewSamples.push(rev.ms);
      await benchHttp(baseUrl, '/api/reviews/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream_limit: 240 }),
      });
    }
    console.log(`  [B8] Legacy review p50        : ${stats(reviewSamples).p50_ms} ms`);

    // B9: Memory Observatory Analytics (100k cards + 500k reviews + 200k extracts + 10k topics)
    const analyticsCold = await benchHttp(baseUrl, '/api/memory/analytics');
    const analyticsWarm = await benchHttp(baseUrl, '/api/memory/analytics');
    console.log(`  [B9] Analytics cold/warm      : ${analyticsCold.ms} / ${analyticsWarm.ms} ms (${(analyticsCold.bytes / 1024).toFixed(1)} KiB)`);

    // B10: Vocab (Mega-Book scoped + 20k global lexicon)
    const vocabTopic = await benchHttp(baseUrl, `/api/vocab?topic_id=${MEGA_BOOK_ID}`);
    const vocabGlobal = await benchHttp(baseUrl, '/api/vocab');
    console.log(`  [B10] Vocab topic/global 20k  : ${vocabTopic.ms} / ${vocabGlobal.ms} ms`);

    // B11: Telemetry standalone
    const telemetrySamples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      store.getTelemetry();
      telemetrySamples.push(performance.now() - t0);
    }
    console.log(`  [B11] getTelemetry() p50      : ${stats(telemetrySamples).p50_ms} ms`);

    // B12: Concurrent mixed read load (20 concurrent requests)
    const tConc0 = performance.now();
    await Promise.all([
      ...Array.from({ length: 6 }, () =>
        benchHttp(baseUrl, '/api/snapshot?include_bodies=0&compact_stream=1&include_cards=0'),
      ),
      ...Array.from({ length: 6 }, () =>
        benchHttp(baseUrl, `/api/search?q=${encodeURIComponent('稳定性')}`),
      ),
      ...Array.from({ length: 4 }, () => benchHttp(baseUrl, `/api/topics/${MEGA_BOOK_ID}`)),
      ...Array.from({ length: 4 }, () => benchHttp(baseUrl, '/api/memory/analytics')),
    ]);
    const concurrent20Ms = Number((performance.now() - tConc0).toFixed(2));
    console.log(`  [B12] Concurrent 20 mixed     : ${concurrent20Ms} ms`);

    // B13: SQLite EXPLAIN QUERY PLAN scan audit
    const queryPlans = auditQueryPlans(store);
    const fullScanCount = queryPlans.filter((q) => q.fullScan).length;
    const tempBtreeCount = queryPlans.filter((q) => q.tempBtree).length;

    // B14: Frontend algorithmic hotspots (LibraryTree + Topology force layout)
    const algo = await benchAlgorithmicFrontendHotspots(store);
    console.log(`  [B14] Algo (tree/topo500/1500): ${algo.library_tree_build_ms} / ${algo.topology_layout_500_nodes_ms} / ${algo.topology_layout_1500_nodes_ms} ms`);

    const report = {
      timestamp: new Date().toISOString(),
      profile: profile.label,
      db_size_mib: Number((dbSizeBytes / (1024 * 1024)).toFixed(2)),
      seed_info: seedInfo,
      metrics: {
        store_init_ms: initMs,
        data_revision: stats(revSamples),
        boot_snapshot_cold: { ms: bootCold.ms, bytes: bootCold.bytes, status: bootCold.status },
        boot_snapshot_warm: stats(bootWarmSamples),
        boot_snapshot_304: stats(boot304Samples),
        app_slim_boot_cold: { ms: bootSlimCold.ms, bytes: bootSlimCold.bytes },
        app_slim_boot_warm: stats(bootSlimWarmSamples),
        app_slim_boot_304: stats(bootSlim304Samples),
        memory_snapshot_cold: { ms: memSnapCold.ms, bytes: memSnapCold.bytes },
        memory_snapshot_warm_ms: memSnapWarm.ms,
        memory_snapshot_304_ms: memSnap304.ms,
        app_slim_memory_cold: { ms: memSlimCold.ms, bytes: memSlimCold.bytes },
        app_slim_memory_warm_ms: memSlimWarm.ms,
        mega_book_open: { ...stats(megaOpenSamples), bytes: megaBookBytes },
        mega_book_single_block_edit: stats(editSamples),
        search_cjk3: stats(searchCjk3),
        search_eng: stats(searchEng),
        search_short2: stats(searchShort2),
        stream_cold: { ms: streamCold.ms, bytes: streamCold.bytes },
        stream_warm_ms: streamWarm.ms,
        app_windowed_stream_cold: { ms: streamWinCold.ms, bytes: streamWinCold.bytes },
        app_windowed_stream_warm_ms: streamWinWarm.ms,
        review_submit: stats(reviewSamples),
        app_windowed_review_submit: stats(reviewSlimSamples),
        analytics_cold: { ms: analyticsCold.ms, bytes: analyticsCold.bytes },
        analytics_warm_ms: analyticsWarm.ms,
        vocab_mega_topic: { ms: vocabTopic.ms, bytes: vocabTopic.bytes },
        vocab_global_20k: { ms: vocabGlobal.ms, bytes: vocabGlobal.bytes },
        telemetry: stats(telemetrySamples),
        concurrent_20_mixed_ms: concurrent20Ms,
        query_plan_full_scans: fullScanCount,
        query_plan_temp_btrees: tempBtreeCount,
        algorithmic_frontend: algo,
      },
      query_plans: queryPlans,
    };

    console.log('\n--- Benchmark Summary ---');
    console.log(`  dataRevision() p50             : ${report.metrics.data_revision.p50_ms} ms`);
    console.log(
      `  Boot snapshot (cold / warm / 304): ${report.metrics.boot_snapshot_cold.ms} ms / ${report.metrics.boot_snapshot_warm.p50_ms} ms / ${report.metrics.boot_snapshot_304.p50_ms} ms (${(report.metrics.boot_snapshot_cold.bytes / 1024).toFixed(1)} KiB wire)`,
    );
    console.log(
      `  Memory snapshot (cold / warm / 304): ${report.metrics.memory_snapshot_cold.ms} ms / ${report.metrics.memory_snapshot_warm_ms} ms / ${report.metrics.memory_snapshot_304_ms} ms (${(report.metrics.memory_snapshot_cold.bytes / 1024).toFixed(1)} KiB wire)`,
    );
    console.log(
      `  Mega-Book open (3,000 blk) p50 : ${report.metrics.mega_book_open.p50_ms} ms (${(report.metrics.mega_book_open.bytes / 1024).toFixed(1)} KiB)`,
    );
    console.log(`  Mega-Book 1-block edit p50     : ${report.metrics.mega_book_single_block_edit.p50_ms} ms`);
    console.log(
      `  Search (CJK3 / Eng / Short2)   : ${report.metrics.search_cjk3.p50_ms} ms / ${report.metrics.search_eng.p50_ms} ms / ${report.metrics.search_short2.p50_ms} ms`,
    );
    console.log(
      `  Stream (cold / warm)           : ${report.metrics.stream_cold.ms} ms / ${report.metrics.stream_warm_ms} ms (${(report.metrics.stream_cold.bytes / 1024).toFixed(1)} KiB)`,
    );
    console.log(`  Submit Review (100k cards) p50 : ${report.metrics.review_submit.p50_ms} ms`);
    console.log(
      `  Analytics (cold / warm)        : ${report.metrics.analytics_cold.ms} ms / ${report.metrics.analytics_warm_ms} ms (${(report.metrics.analytics_cold.bytes / 1024).toFixed(1)} KiB)`,
    );
    console.log(
      `  Vocab (mega topic / 20k global): ${report.metrics.vocab_mega_topic.ms} ms / ${report.metrics.vocab_global_20k.ms} ms`,
    );
    console.log(`  getTelemetry() p50             : ${report.metrics.telemetry.p50_ms} ms`);
    console.log(`  Concurrent 20 mixed reads      : ${report.metrics.concurrent_20_mixed_ms} ms`);
    console.log(
      `  Query Plans (full scans / temp B-trees): ${fullScanCount} / ${tempBtreeCount}`,
    );
    for (const qp of queryPlans) {
      if (qp.fullScan || qp.tempBtree) {
        console.log(`    [!] ${qp.name}: ${qp.plan}`);
      }
    }
    console.log(
      `  LibraryTree 10k build/flatten  : ${algo.library_tree_build_ms} ms / ${algo.library_tree_flatten_ms} ms (${algo.library_tree_visible_rows} rows)`,
    );
    console.log(
      `  Topology layout (500 / 1500)   : ${algo.topology_layout_500_nodes_ms} ms / ${algo.topology_layout_1500_nodes_ms} ms`,
    );

    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`\nSaved JSON report -> ${outPath}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await store.close();
  }
}

await main();
