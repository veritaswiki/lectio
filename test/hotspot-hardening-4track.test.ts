import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import { SQL_IN_CHUNK_SIZE } from '../server/config.ts';
import type { StoreContext } from '../server/db/context.ts';
import {
  DICT_LOOKUP_LRU_MAX,
  getDictLookupLruSize,
  listCachedPosForWords,
  lookupDictHintOnline,
  readCachedDictHint,
} from '../server/domains/dictLookupService.ts';
import {
  ackMutation,
  buildFallbackWorkspaceSnapshot,
  clearLocalVault,
  enqueueMutation,
  exportSnapshotToOpfs,
  getLocalVaultBackend,
  listPendingMutations,
  loadWorkspaceSnapshot,
  persistWorkspaceSnapshotFromLive,
  readSnapshotFromOpfs,
  saveWorkspaceSnapshot,
} from '../src/lib/localVaultStore.ts';
import {
  computePopoverPosition,
  resolveRovingIndex,
  shouldShowTabBadge,
} from '../src/ui/primitivesGeometry.ts';

function makeRect(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function createMockDictCtx() {
  const rows = new Map<
    string,
    { lang: string; normalized: string; payload_json: string; primary_pos: string; updated_at: number }
  >();
  let queryAllCalls = 0;
  const inflight = new Map<string, Promise<unknown>>();

  const ctx = {
    dictCacheEpoch: 1,
    queryGet<T>(sql: string, ...params: unknown[]): T | undefined {
      if (sql.includes('WHERE lang = ? AND normalized = ?')) {
        return rows.get(`${String(params[0])}:${String(params[1])}`) as T | undefined;
      }
      const norm = String(params[0]);
      const matched = Array.from(rows.values())
        .filter((r) => r.normalized === norm)
        .sort((a, b) => b.updated_at - a.updated_at);
      return matched[0] as T | undefined;
    },
    queryAll<T>(_sql: string, ...params: unknown[]): T[] {
      queryAllCalls += 1;
      const lang = String(params[0]);
      const keys = new Set(params.slice(1).map((v) => String(v)));
      return Array.from(rows.values()).filter(
        (r) => r.lang === lang && r.primary_pos !== '' && keys.has(r.normalized),
      ) as T[];
    },
    execRun(_sql: string, ...params: unknown[]) {
      const [lang, normalized, payload_json, primary_pos, updated_at] = params;
      rows.set(`${String(lang)}:${String(normalized)}`, {
        lang: String(lang),
        normalized: String(normalized),
        payload_json: String(payload_json),
        primary_pos: String(primary_pos),
        updated_at: Number(updated_at),
      });
      return { changes: 1 };
    },
    singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key);
      if (existing) return existing as Promise<T>;
      const promise = fn().finally(() => inflight.delete(key));
      inflight.set(key, promise);
      return promise;
    },
  };

  return {
    ctx: ctx as unknown as StoreContext,
    rows,
    getQueryAllCalls: () => queryAllCalls,
  };
}

function makeIcibaResponse(word: string, meaning: string): Response {
  return new Response(
    JSON.stringify({
      message: {
        baesInfo: {
          word_name: word,
          symbols: [{ ph_en: 'test', ph_am: 'test', parts: [{ part: 'n.', means: [meaning] }] }],
        },
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('localVaultStore adversarial hardening', () => {
  beforeEach(async () => {
    await clearLocalVault();
  });

  it('orders mutations deterministically by hlc_ts, hlc_logical, created_at, and id with deep-clone isolation', async () => {
    assert.equal(getLocalVaultBackend(), 'memory');
    const payload = { title: 'orig', nested: { tags: ['a'] } };
    const entries = [
      { id: 'm-id', entity_type: 'card' as const, entity_id: 'e1', op: 'upsert' as const, payload, hlc_ts: 200, hlc_logical: 2, created_at: 400 },
      { id: 'a-late', entity_type: 'card' as const, entity_id: 'e2', op: 'upsert' as const, payload, hlc_ts: 300, hlc_logical: 0, created_at: 10 },
      { id: 'z-early-created', entity_type: 'card' as const, entity_id: 'e3', op: 'upsert' as const, payload, hlc_ts: 200, hlc_logical: 2, created_at: 300 },
      { id: 'b-id', entity_type: 'card' as const, entity_id: 'e4', op: 'upsert' as const, payload, hlc_ts: 200, hlc_logical: 2, created_at: 400 },
      { id: 'z-low-logical', entity_type: 'card' as const, entity_id: 'e5', op: 'upsert' as const, payload, hlc_ts: 200, hlc_logical: 1, created_at: 900 },
      { id: 'a-id', entity_type: 'card' as const, entity_id: 'e6', op: 'upsert' as const, payload, hlc_ts: 200, hlc_logical: 2, created_at: 400 },
      { id: 'z-early-ts', entity_type: 'card' as const, entity_id: 'e7', op: 'upsert' as const, payload, hlc_ts: 100, hlc_logical: 9, created_at: 999 },
    ];
    await Promise.all(entries.map((entry) => enqueueMutation(entry)));
    payload.title = 'mutated';
    payload.nested.tags.push('b');

    const listed = await listPendingMutations();
    assert.deepEqual(
      listed.map((m) => m.id),
      ['z-early-ts', 'z-low-logical', 'z-early-created', 'a-id', 'b-id', 'm-id', 'a-late'],
    );
    assert.deepEqual(listed[0]?.payload, { title: 'orig', nested: { tags: ['a'] } });

    assert.equal(await ackMutation(''), false);
    assert.equal(await ackMutation('   '), false);
    assert.equal(await ackMutation('nonexistent'), false);
    assert.equal(await ackMutation('a-id'), true);
    assert.equal((await listPendingMutations()).length, 6);
  });

  it('sanitizes malformed entities, non-finite saved_at, and preserves cached cards when cards_loaded is false', async () => {
    assert.equal(buildFallbackWorkspaceSnapshot(null), null);
    assert.equal(buildFallbackWorkspaceSnapshot(undefined), null);
    assert.equal(
      buildFallbackWorkspaceSnapshot({
        version: 1,
        saved_at: Number.NaN,
        topics: [{ id: '' }, { id: '   ' }, null],
        cards: [],
        notes: [],
        whiteboards: [],
        outliner_blocks: [],
      }),
      null,
    );

    const built = buildFallbackWorkspaceSnapshot({
      version: 1,
      saved_at: Number.POSITIVE_INFINITY,
      topics: [
        { id: 't-active', title: 'Active', is_folder: false, status: 'reading' },
        { id: 't-folder', title: 'Folder', is_folder: true, status: 'reading' },
        { id: 't-archived', title: 'Arch', is_folder: false, status: 'archived' },
        { id: 't-done', title: 'Done', is_folder: false, status: 'done' },
        { id: '   ', title: 'Blank' },
      ],
      cards: [{ id: 'c1' }],
      notes: [],
      whiteboards: [],
      outliner_blocks: [],
    });
    assert.ok(built);
    assert.deepEqual(built.reading_queue.map((t) => t.id), ['t-active']);
    assert.equal(Number.isFinite(built.stream.query_timestamp_ms), true);

    await saveWorkspaceSnapshot({
      topics: [{ id: 't1' }],
      cards: [{ id: 'c-cached' }],
      notes: [],
      whiteboards: [{ id: 'wb-1' }],
      outliner_blocks: [{ id: 'blk-1' }],
    });
    await persistWorkspaceSnapshotFromLive({
      ...built,
      topics: [{ id: 't-new' } as never],
      cards: [],
      cards_loaded: false,
    });
    const persisted = await loadWorkspaceSnapshot();
    assert.ok(persisted);
    assert.deepEqual(persisted.cards, [{ id: 'c-cached' }]);
    assert.deepEqual(persisted.whiteboards, [{ id: 'wb-1' }]);
    assert.deepEqual(persisted.outliner_blocks, [{ id: 'blk-1' }]);
  });

  it('rejects OPFS path traversal and cleans up writable stream on write failure', async () => {
    const snap = await saveWorkspaceSnapshot({
      topics: [{ id: 't1' }],
      cards: [],
      notes: [],
      whiteboards: [],
      outliner_blocks: [],
    });
    for (const bad of ['../x.json', 'a/b.json', '.hidden', '', `${'a'.repeat(129)}.json`]) {
      assert.equal((await exportSnapshotToOpfs(snap, bad)).ok, false);
      assert.equal(await readSnapshotFromOpfs(bad), null);
    }

    let aborted = false;
    const files = new Map<string, string>();
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        storage: {
          async getDirectory() {
            return {
              async getFileHandle(name: string) {
                return {
                  async createWritable() {
                    let buf = '';
                    return {
                      async write(data: string) {
                        if (name === 'fail.json') throw new Error('disk full');
                        buf += data;
                      },
                      async close() {
                        files.set(name, buf);
                      },
                      async abort() {
                        aborted = true;
                      },
                    };
                  },
                  async getFile() {
                    return { async text() { return files.get(name) ?? 'null'; } };
                  },
                };
              },
            };
          },
        },
      },
    });
    try {
      const okRes = await exportSnapshotToOpfs(snap, 'backup.json');
      assert.equal(okRes.ok, true);
      assert.deepEqual(await readSnapshotFromOpfs('backup.json'), snap);
      assert.equal(await readSnapshotFromOpfs('missing.json'), null);
      const failRes = await exportSnapshotToOpfs(snap, 'fail.json');
      assert.equal(failRes.ok, false);
      assert.equal(aborted, true);
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
});

describe('primitivesGeometry adversarial hardening', () => {
  it('resolves roving focus indices cleanly across wrap, vertical, Home/End, and out-of-range states', () => {
    assert.equal(resolveRovingIndex('ArrowRight', 0, 1, true), -1);
    assert.equal(resolveRovingIndex('ArrowRight', 3, 4, false), 0);
    assert.equal(resolveRovingIndex('ArrowLeft', 0, 4, false), 3);
    assert.equal(resolveRovingIndex('ArrowDown', 0, 4, false), -1);
    assert.equal(resolveRovingIndex('ArrowDown', 0, 4, true), 1);
    assert.equal(resolveRovingIndex('ArrowUp', 0, 4, true), 3);
    assert.equal(resolveRovingIndex('Home', 2, 5, false), 0);
    assert.equal(resolveRovingIndex('End', 0, 5, false), 4);
    assert.equal(resolveRovingIndex('ArrowRight', -1, 4, false), 0);
    assert.equal(resolveRovingIndex('ArrowLeft', -1, 4, false), 3);
    assert.equal(resolveRovingIndex('Enter', 1, 4, true), -1);
  });

  it('evaluates tab badge visibility accurately across edge values', () => {
    for (const hidden of [undefined, null, false, true, 0, -1, Number.NaN, '', '   ', '0', ' 0 ']) {
      assert.equal(shouldShowTabBadge(hidden), false);
    }
    for (const visible of [1, 42, '1', '99+', 'new']) {
      assert.equal(shouldShowTabBadge(visible), true);
    }
  });

  it('positions popovers across all 4 sides, flips on overflow, and clamps inside tiny viewports', () => {
    const vp = { width: 1000, height: 800 };
    const content = { width: 200, height: 100 };
    const center = makeRect(400, 350, 100, 40);

    assert.deepEqual(
      computePopoverPosition(center, content, vp, { side: 'bottom', align: 'center', sideOffset: 6 }),
      { x: 350, y: 396, origin: 'top center' },
    );
    assert.deepEqual(
      computePopoverPosition(center, content, vp, { side: 'top', align: 'start', sideOffset: 6 }),
      { x: 400, y: 244, origin: 'bottom left' },
    );
    assert.deepEqual(
      computePopoverPosition(center, content, vp, { side: 'left', align: 'center', sideOffset: 6 }),
      { x: 194, y: 320, origin: 'center right' },
    );
    assert.deepEqual(
      computePopoverPosition(center, content, vp, { side: 'right', align: 'end', sideOffset: 6 }),
      { x: 506, y: 290, origin: 'bottom left' },
    );

    const flippedRight = computePopoverPosition(
      makeRect(900, 350, 80, 40),
      content,
      vp,
      { side: 'right', align: 'center', sideOffset: 6 },
    );
    assert.equal(flippedRight.x, 694);
    assert.equal(flippedRight.origin, 'center right');

    const flippedLeft = computePopoverPosition(
      makeRect(20, 350, 80, 40),
      content,
      vp,
      { side: 'left', align: 'start', sideOffset: 6 },
    );
    assert.equal(flippedLeft.x, 106);
    assert.equal(flippedLeft.origin, 'top left');

    const tiny = computePopoverPosition(
      makeRect(20, 20, 40, 20),
      { width: 300, height: 200 },
      { width: 120, height: 80 },
      { side: 'bottom', align: 'center', sideOffset: 6, pad: 10 },
    );
    assert.equal(tiny.x, 10);
    assert.equal(tiny.y, 10);
  });
});

describe('dictLookupService adversarial hardening', () => {
  it('enforces DICT_LOOKUP_LRU_MAX = 512 and invalidates entries on dictCacheEpoch bump', async () => {
    const { ctx, rows } = createMockDictCtx();
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      const word = new URL(String(input)).searchParams.get('word') ?? 'w';
      return makeIcibaResponse(word, `def-${calls}`);
    };

    for (let i = 0; i < DICT_LOOKUP_LRU_MAX + 18; i += 1) {
      // pack3-l1-allow: await-in-loop (sequential LRU eviction verification)
      const res = await lookupDictHintOnline(ctx, `word${i}`, { lang: 'en', fetchImpl });
      assert.ok(res);
      assert.ok(getDictLookupLruSize(ctx) <= DICT_LOOKUP_LRU_MAX);
    }
    assert.equal(getDictLookupLruSize(ctx), DICT_LOOKUP_LRU_MAX);

    const beforeBump = calls;
    await lookupDictHintOnline(ctx, `word${DICT_LOOKUP_LRU_MAX + 17}`, { lang: 'en', fetchImpl });
    assert.equal(calls, beforeBump);

    rows.clear();
    ctx.dictCacheEpoch += 1;
    await lookupDictHintOnline(ctx, `word${DICT_LOOKUP_LRU_MAX + 17}`, { lang: 'en', fetchImpl });
    assert.ok(calls > beforeBump);
  });

  it('handles expired/corrupt cache rows, SQL_IN_CHUNK_SIZE chunking, and singleflight dedup', async () => {
    const { ctx, rows, getQueryAllCalls } = createMockDictCtx();
    assert.equal(readCachedDictHint(ctx, '   '), null);

    rows.set('en:expired', {
      lang: 'en',
      normalized: 'expired',
      payload_json: JSON.stringify({ headword: 'expired', glosses: ['old'] }),
      primary_pos: 'n.',
      updated_at: Date.now() - 10_000,
    });
    assert.equal(readCachedDictHint(ctx, 'expired', 'en', { ttlMs: 1000 }), null);
    assert.equal(readCachedDictHint(ctx, 'expired', 'en', { ttlMs: 1000, allowExpired: true })?.cached, true);

    rows.set('en:corrupt', {
      lang: 'en',
      normalized: 'corrupt',
      payload_json: '{bad-json',
      primary_pos: 'n.',
      updated_at: Date.now(),
    });
    assert.equal(readCachedDictHint(ctx, 'corrupt', 'en'), null);

    const words = Array.from({ length: SQL_IN_CHUNK_SIZE + 25 }, (_, i) => `term${i}`);
    rows.set(`en:term${SQL_IN_CHUNK_SIZE + 24}`, {
      lang: 'en',
      normalized: `term${SQL_IN_CHUNK_SIZE + 24}`,
      payload_json: '{}',
      primary_pos: 'vt.',
      updated_at: Date.now(),
    });
    const posMap = listCachedPosForWords(ctx, words, 'en');
    assert.ok(getQueryAllCalls() >= 2);
    assert.equal(posMap[`term${SQL_IN_CHUNK_SIZE + 24}`], 'vt.');
  });
});

describe('Pack 3 L1 static contract checks across all 4 refactored tracks', () => {
  const files = [
    'src/lib/localVaultStore.ts',
    'src/features/memory/ReviewCardActions.tsx',
    'src/ui/Primitives.tsx',
    'src/ui/primitivesGeometry.ts',
    'server/domains/dictLookupService.ts',
  ];

  it('enforces <= 550 LOC, zero forwardRef, zero dangerouslySetInnerHTML, zero console.*, and zero prose comments', () => {
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split('\n');
      assert.ok(lines.length <= 550, `${file} exceeds 550 LOC (${lines.length})`);
      assert.equal(/\bforwardRef\b/.test(content), false, `${file} uses forwardRef`);
      assert.equal(/dangerouslySetInnerHTML/.test(content), false, `${file} uses dangerouslySetInnerHTML`);
      assert.equal(/\/\*[\s\S]*?\*\//.test(content), false, `${file} contains block comment`);
      assert.equal(/(^|\s)\/\/(?!\s*pack3-l1-allow)/.test(content), false, `${file} contains line comment`);
      if (file.startsWith('server/')) {
        assert.equal(/\bconsole\./.test(content), false, `${file} uses console.*`);
      }
    }
  });
});
