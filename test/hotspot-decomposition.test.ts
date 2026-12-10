import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import type { SqlParam, StoreContext } from '../server/db/context.ts';
import {
  applyTableTransition,
  captureRowsByColumn,
  cloneRow,
  createEmptySnapshot,
  mergeSnapshots,
} from '../server/domains/snapshotEngine.ts';
import {
  sanitizeRowForUpsert,
  sortByParentDependency,
} from '../server/domains/snapshotUpsert.ts';
import { ValidationError } from '../server/errors.ts';
import {
  handleCardAndReviewRoutes,
  handleTopicAndExtractRoutes,
  handleVocabAndNoteRoutes,
} from '../server/http/contentRoutes.ts';
import type { SymbioteStore } from '../server/store.ts';
import type { VocabWord } from '../shared/types.ts';
import {
  buildAppCommands,
  type AppCommandBuilderInput,
  type AppCommandsApi,
} from '../src/app/appCommandsBuilder.ts';
import {
  buildHighlightBucketDefs,
  buildTermRegex,
  isCapitalizedOrCodeIdentifier,
  isIgnoredUnseenProperNoun,
  isPredominantlyCjk,
  shouldSkipUnseenHighlight,
} from '../src/features/reading/vocabHighlightMatcher.ts';

function createSnapshotStoreContext(): { ctx: StoreContext; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE topics (
      id TEXT PRIMARY KEY,
      parent_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      title TEXT NOT NULL
    );
    CREATE TABLE extracts (
      id TEXT PRIMARY KEY,
      topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
      parent_extract_id TEXT REFERENCES extracts(id) ON DELETE SET NULL,
      text TEXT NOT NULL
    );
    CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      title TEXT NOT NULL
    );
    CREATE TABLE note_revisions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      body TEXT NOT NULL
    );
    CREATE TABLE cards (
      id TEXT PRIMARY KEY,
      topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      extract_id TEXT REFERENCES extracts(id) ON DELETE SET NULL,
      note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
      sync_key TEXT UNIQUE,
      front TEXT NOT NULL
    );
    CREATE TABLE review_log (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL
    );
    CREATE TABLE tag_schemas (
      id TEXT PRIMARY KEY,
      tag_name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE tag_rows (
      id TEXT PRIMARY KEY,
      schema_id TEXT NOT NULL REFERENCES tag_schemas(id) ON DELETE CASCADE
    );
    CREATE TABLE external_folders (
      id TEXT PRIMARY KEY,
      folder_path TEXT NOT NULL UNIQUE
    );
    CREATE TABLE vocab_words (
      id TEXT PRIMARY KEY,
      lang TEXT NOT NULL,
      normalized TEXT NOT NULL,
      lemma TEXT NOT NULL,
      status TEXT NOT NULL,
      level INTEGER NOT NULL,
      meaning TEXT NOT NULL,
      note TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(lang, normalized)
    );
    CREATE TABLE vocab_occurrences (
      id TEXT PRIMARY KEY,
      word_id TEXT NOT NULL REFERENCES vocab_words(id) ON DELETE CASCADE,
      topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE
    );
    CREATE TABLE wiki_links (
      src_type TEXT NOT NULL,
      src_id TEXT NOT NULL,
      target_norm TEXT NOT NULL,
      PRIMARY KEY (src_type, src_id, target_norm)
    );
  `);

  const ctx = {
    db,
    queryAll<T>(sql: string, ...params: SqlParam[]): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    queryGet<T>(sql: string, ...params: SqlParam[]): T | undefined {
      return db.prepare(sql).get(...params) as T | undefined;
    },
    execRun(sql: string, ...params: SqlParam[]) {
      return db.prepare(sql).run(...params);
    },
    inTransaction<T>(fn: () => T): T {
      db.exec('BEGIN');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  } as unknown as StoreContext;

  return { ctx, db };
}

function createMockReq(method: string, url: string, rawBody?: string): IncomingMessage {
  const stream = Readable.from(
    rawBody !== undefined ? [Buffer.from(rawBody, 'utf8')] : [],
  ) as unknown as IncomingMessage;
  stream.method = method;
  stream.url = url;
  stream.headers = {
    host: '127.0.0.1:4173',
    ...(rawBody !== undefined ? { 'content-type': 'application/json' } : {}),
  };
  return stream;
}

function createMockRes() {
  const state = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: '',
    ended: false,
  };
  const res = {
    get statusCode() {
      return state.statusCode;
    },
    set statusCode(code: number) {
      state.statusCode = code;
    },
    setHeader(name: string, val: string | string[]) {
      state.headers[name.toLowerCase()] = val;
      return res;
    },
    writeHead(code: number, hdrs?: Record<string, string | string[]>) {
      state.statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) state.headers[k.toLowerCase()] = v;
      }
      return res;
    },
    end(chunk?: string | Uint8Array) {
      if (chunk !== undefined) {
        state.body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      }
      state.ended = true;
      return res;
    },
  } as unknown as ServerResponse;
  return {
    res,
    state,
    json: () => JSON.parse(state.body) as Record<string, unknown>,
  };
}

describe('snapshotEngine + snapshotUpsert boundary invariants', () => {
  it('cloneRow normalizes undefined to null and converts ArrayBufferView slices to Uint8Array', () => {
    const rawU8 = new Uint8Array([10, 20, 30]);
    const buf = new ArrayBuffer(16);
    const i32 = new Int32Array(buf, 4, 2);
    i32[0] = 0x11223344;
    i32[1] = 0x55667788;
    const cloned = cloneRow({
      a: undefined,
      b: null,
      c: 'lectio',
      d: 7,
      u8: rawU8,
      view: i32,
    });
    assert.equal(cloned.a, null);
    assert.equal(cloned.b, null);
    assert.equal(cloned.c, 'lectio');
    assert.equal(cloned.d, 7);
    assert.equal(cloned.u8, rawU8);
    assert.ok(cloned.view instanceof Uint8Array);
    assert.equal(cloned.view.byteLength, 8);
    assert.equal(cloned.view.byteOffset, 4);
  });

  it('mergeSnapshots deduplicates composite PK wiki_links with extra precedence and ORs effects', () => {
    const base = {
      tables: {
        wiki_links: [
          { src_type: 'topic', src_id: 't1', target_norm: 'alpha' },
          { src_type: 'topic', src_id: 't1', target_norm: 'beta' },
        ],
      },
      effects: { rebuildEngine: true, bumpPrediction: false },
    };
    const extra = {
      tables: {
        wiki_links: [
          { src_type: 'topic', src_id: 't1', target_norm: 'alpha' },
          { src_type: 'note', src_id: 'n1', target_norm: 'gamma' },
        ],
      },
      effects: { rebuildEngine: false, bumpPrediction: true },
    };
    const merged = mergeSnapshots(base, extra);
    assert.equal(merged.tables.wiki_links?.length, 3);
    assert.deepEqual(merged.effects, { rebuildEngine: true, bumpPrediction: true });
  });

  it('sortByParentDependency handles deep chains and cyclic parent_id graphs without infinite recursion', () => {
    const chain = sortByParentDependency(
      [
        { id: 'n4', parent_id: 'n3' },
        { id: 'n3', parent_id: 'n2' },
        { id: 'n2', parent_id: 'n1' },
        { id: 'n1', parent_id: null },
      ],
      'id',
      'parent_id',
    );
    assert.deepEqual(
      chain.map((r) => r.id),
      ['n1', 'n2', 'n3', 'n4'],
    );

    const cyclic = sortByParentDependency(
      [
        { id: 'a', parent_id: 'b' },
        { id: 'b', parent_id: 'a' },
        { id: 'self', parent_id: 'self' },
      ],
      'id',
      'parent_id',
    );
    assert.equal(cyclic.length, 3);
  });

  it('sanitizeRowForUpsert enforces strict ValidationError vs silent skips and conflict resolution', () => {
    const { ctx, db } = createSnapshotStoreContext();
    try {
      assert.throws(
        () => sanitizeRowForUpsert(ctx, 'extracts', { id: 'e1', topic_id: 'missing', text: 'x' }),
        ValidationError,
      );
      assert.throws(
        () => sanitizeRowForUpsert(ctx, 'tag_rows', { id: 'tr1', schema_id: 'missing' }),
        ValidationError,
      );
      assert.equal(
        sanitizeRowForUpsert(ctx, 'note_revisions', { id: 'nr1', note_id: 'missing', body: '' })
          .row,
        null,
      );
      assert.equal(
        sanitizeRowForUpsert(ctx, 'review_log', { id: 'rl1', card_id: 'missing', rating: 3 }).row,
        null,
      );
      assert.equal(
        sanitizeRowForUpsert(ctx, 'vocab_occurrences', {
          id: 'vo1',
          word_id: 'missing',
          topic_id: null,
        }).row,
        null,
      );

      db.prepare('INSERT INTO topics (id, parent_id, title) VALUES (?, ?, ?)').run(
        't1',
        null,
        'Root',
      );
      db.prepare(
        'INSERT INTO cards (id, topic_id, extract_id, note_id, sync_key, front) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('c1', 't1', null, null, 'sk-dup', 'Q1');
      db.prepare('INSERT INTO tag_schemas (id, tag_name) VALUES (?, ?)').run('ts1', 'status');
      db.prepare('INSERT INTO external_folders (id, folder_path) VALUES (?, ?)').run(
        'ef1',
        '/vault/a',
      );
      db.prepare(
        'INSERT INTO vocab_words (id, lang, normalized, lemma, status, level, meaning, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run('vw1', 'en', 'ephemeral', 'ephemeral', 'new', 1, 'old', '', 1);

      const transition = applyTableTransition(ctx, createEmptySnapshot(), {
        tables: {
          topics: [{ id: 't-orphan', parent_id: 'no-such-parent', title: 'Orphan' }],
          cards: [
            {
              id: 'c2',
              topic_id: 'no-topic',
              extract_id: null,
              note_id: null,
              sync_key: 'sk-dup',
              front: 'Q2',
            },
          ],
          tag_schemas: [{ id: 'ts2', tag_name: 'status' }],
          external_folders: [{ id: 'ef2', folder_path: '/vault/a' }],
          vocab_words: [
            {
              id: 'vw2',
              lang: 'en',
              normalized: 'ephemeral',
              lemma: 'ephemeral',
              status: 'learning',
              level: 3,
              meaning: 'short-lived',
              note: 'updated',
              updated_at: 99,
            },
          ],
        },
      });
      assert.equal(transition.touchedCardsOrReviews, true);
      assert.equal(transition.restoredRowsCount, 4);

      const orphan = db.prepare('SELECT parent_id FROM topics WHERE id = ?').get('t-orphan') as {
        parent_id: string | null;
      };
      assert.equal(orphan.parent_id, null);

      const c2 = db.prepare('SELECT topic_id, sync_key FROM cards WHERE id = ?').get('c2') as {
        topic_id: string | null;
        sync_key: string | null;
      };
      assert.equal(c2.topic_id, null);
      assert.equal(c2.sync_key, null);

      const ts2 = db.prepare('SELECT tag_name FROM tag_schemas WHERE id = ?').get('ts2') as {
        tag_name: string;
      };
      assert.match(ts2.tag_name, /^status-restored-/);

      const efRows = db.prepare('SELECT id FROM external_folders').all() as Array<{ id: string }>;
      assert.deepEqual(
        efRows.map((r) => r.id),
        ['ef2'],
      );

      const mergedWord = db
        .prepare('SELECT id, meaning, level FROM vocab_words WHERE id = ?')
        .get('vw1') as { id: string; meaning: string; level: number };
      assert.equal(mergedWord.meaning, 'short-lived');
      assert.equal(mergedWord.level, 3);
    } finally {
      db.close();
    }
  });

  it('captureRowsByColumn chunks >400 values and ignores null/undefined', () => {
    const { ctx, db } = createSnapshotStoreContext();
    try {
      const stmt = db.prepare('INSERT INTO topics (id, parent_id, title) VALUES (?, ?, ?)');
      const ids: SqlParam[] = [];
      for (let i = 0; i < 850; i += 1) {
        const id = `t-${i}`;
        stmt.run(id, null, `T${i}`);
        ids.push(id);
        if (i % 250 === 0) ids.push(null);
      }
      const captured = captureRowsByColumn(ctx, 'topics', 'id', ids);
      assert.equal(captured.length, 850);
    } finally {
      db.close();
    }
  });
});

describe('vocabHighlightMatcher boundary & property invariants', () => {
  it('filters ignored proper nouns with version suffixes and classifies CJK/identifiers accurately', () => {
    assert.equal(isIgnoredUnseenProperNoun('Lectio'), true);
    assert.equal(isIgnoredUnseenProperNoun('fsrs-4.5'), true);
    assert.equal(isIgnoredUnseenProperNoun('rwkv-7'), true);
    assert.equal(isIgnoredUnseenProperNoun('   '), false);
    assert.equal(isIgnoredUnseenProperNoun('ephemeral'), false);

    assert.equal(isPredominantlyCjk('这是一段纯粹的中文阅读段落。'), true);
    assert.equal(isPredominantlyCjk('Pure English analytical philosophy text.'), false);
    assert.equal(isPredominantlyCjk('我们在 Lectio 中结合 FSRS 算法进行精读与复习。'), true);
    assert.equal(isPredominantlyCjk('12345 !!!'), false);

    assert.equal(isCapitalizedOrCodeIdentifier('BlockCanvas'), true);
    assert.equal(isCapitalizedOrCodeIdentifier('macOS'), true);
    assert.equal(isCapitalizedOrCodeIdentifier('sync_key'), true);
    assert.equal(isCapitalizedOrCodeIdentifier('New York'), false);
    assert.equal(isCapitalizedOrCodeIdentifier('ephemeral'), false);

    const tracked = new Set(['fsrs']);
    assert.equal(shouldSkipUnseenHighlight('FSRS', true, tracked), false);
    assert.equal(shouldSkipUnseenHighlight('Lectio', false, tracked), true);
    assert.equal(shouldSkipUnseenHighlight('Serendipity', true, tracked), true);
    assert.equal(shouldSkipUnseenHighlight('Serendipity', false, tracked), false);
  });

  it('buildTermRegex normalizes apostrophes/spaces, handles CJK+Latin, rejects empty, and caps at 500', () => {
    assert.equal(buildTermRegex([]), null);
    assert.equal(buildTermRegex(['', '   ', '---', '123']), null);

    const re = buildTermRegex(["don't", 'spaced   repetition', '渐进阅读']);
    assert.ok(re instanceof RegExp);
    assert.equal(re.test('I don’t hesitate'), true);
    re.lastIndex = 0;
    assert.equal(re.test('Use spaced  repetition now'), true);
    re.lastIndex = 0;
    assert.equal(re.test('支持渐进阅读'), true);

    const huge = Array.from({ length: 650 }, (_, i) => `vocabterm${String(i).padStart(4, '0')}`);
    const capped = buildTermRegex(huge);
    assert.ok(capped instanceof RegExp);
    assert.equal(capped.test('vocabterm0000'), true);
    capped.lastIndex = 0;
    assert.equal(capped.test('vocabterm0649'), false);
  });

  it('buildHighlightBucketDefs partitions levels, toggles posActive -bg keys, and gates overlay unseen/known', () => {
    const mkWord = (lemma: string, status: VocabWord['status'], level: VocabWord['level']) =>
      ({
        id: lemma,
        lang: 'en',
        lemma,
        normalized: lemma.toLowerCase(),
        status,
        level,
        meaning: '',
        note: '',
        pos: '',
        created_at: 0,
        updated_at: 0,
      }) as VocabWord;

    const words: VocabWord[] = [
      mkWord('alpha', 'new', 1),
      mkWord('beta', 'learning', 2),
      mkWord('gamma', 'learning', 3),
      mkWord('delta', 'learning', 4),
      mkWord('omega', 'known', 4),
    ];

    const normal = buildHighlightBucketDefs(
      words,
      ['alpha', 'Lectio', 'ephemeral'],
      'focus',
      true,
      false,
    );
    assert.equal(normal.hasAny, true);
    const byKey = new Map(normal.bucketDefs.map((b) => [b.key, b.re]));
    assert.ok(byKey.get('symbiote-vocab-new')?.test('ephemeral'));
    assert.equal(byKey.get('symbiote-vocab-new')?.test('Lectio'), false);
    assert.equal(byKey.get('symbiote-vocab-new')?.test('alpha'), false);
    assert.ok(byKey.get('symbiote-vocab-known')?.test('omega'));
    assert.ok(byKey.get('symbiote-vocab-lv1')?.test('alpha'));
    assert.ok(byKey.get('symbiote-vocab-lv4')?.test('delta'));
    assert.ok(byKey.get('symbiote-vocab-active')?.test('focus'));

    const pos = buildHighlightBucketDefs(words, ['ephemeral'], null, true, true);
    const posByKey = new Map(pos.bucketDefs.map((b) => [b.key, b.re]));
    assert.equal(posByKey.get('symbiote-vocab-known'), null);
    assert.ok(posByKey.get('symbiote-vocab-lv2-bg')?.test('beta'));
  });
});

describe('appCommandsBuilder local-first & async error invariants', () => {
  function makeInput(
    overrides: Partial<{
      hasSnapshot: boolean;
      authStatus: AppCommandBuilderInput['store']['authStatus'] | null;
      undoAvailable: number;
      redoAvailable: number;
      activeHookTopicId: string | null;
      onOpenGraph: (() => void) | undefined;
      defaultTtsRate: number;
    }> = {},
  ) {
    const toasts: Array<{ msg: string; isErr: boolean }> = [];
    const prefsPatches: Array<Record<string, unknown>> = [];
    const input: AppCommandBuilderInput = {
      store: {
        snapshot: overrides.hasSnapshot ?? true,
        authStatus: overrides.authStatus ?? null,
        undoAvailable: overrides.undoAvailable ?? 0,
        lastUndoLabel: 'Edit',
        triggerUndo: async () => {},
        redoAvailable: overrides.redoAvailable ?? 0,
        lastRedoLabel: 'Edit',
        triggerRedo: async () => {},
        trashCount: 2,
        setSystemTab: () => {},
        setMode: () => {},
        setMemorySubMode: () => {},
        setTheme: () => {},
        importTextbook: async () => null,
        refreshSnapshot: async () => null,
        activeHookTopicId: overrides.activeHookTopicId ?? null,
        setActiveHookTopicId: async () => {},
      },
      layout: { marginOpen: false },
      updateLayout: () => {},
      readingPrefs: {
        showUnseenVocab: false,
        defaultTtsRate: (overrides.defaultTtsRate ?? 1) as 1 | 1.25 | 1.5,
      },
      updateReadingPrefs: (patch) => prefsPatches.push(patch as Record<string, unknown>),
      isDarkTheme: false,
      supportsLibraryDrawer: true,
      effectiveDrawerOpen: false,
      effectiveDrawerPinned: false,
      setDrawerOpen: () => {},
      toggleDrawerPin: () => {},
      zenMode: false,
      setZenMode: () => {},
      setTrashOpen: () => {},
      setCaptureOpen: () => {},
      setCustomizerOpen: () => {},
      onOpenGraph: overrides.onOpenGraph,
      toast: (msg, isErr) => toasts.push({ msg, isErr: Boolean(isErr) }),
    };
    return { input, toasts, prefsPatches };
  }

  it('returns empty array without snapshot and enforces unique command IDs and Local-First/RBAC gating', () => {
    const { input: noSnap } = makeInput({ hasSnapshot: false });
    assert.deepEqual(buildAppCommands(noSnap), []);

    const localAuth = {
      auth_mode: 'local',
      authenticated: false,
      user: null,
      capabilities: { rwkv_enabled: true },
    } as unknown as AppCommandBuilderInput['store']['authStatus'];
    const localCmds = buildAppCommands(
      makeInput({
        authStatus: localAuth,
        undoAvailable: 1,
        redoAvailable: 1,
        activeHookTopicId: 't1',
        onOpenGraph: () => {},
      }).input,
    );
    const localIds = localCmds.map((c) => c.id);
    assert.equal(new Set(localIds).size, localIds.length);
    assert.equal(localIds.includes('undo-last-action'), true);
    assert.equal(localIds.includes('redo-last-action'), true);
    assert.equal(localIds.includes('open-knowledge-graph'), true);
    assert.equal(localIds.includes('clear-default-target'), true);
    assert.equal(localIds.includes('open-account'), false);
    assert.equal(localIds.includes('open-admin'), false);
    assert.equal(localIds.includes('checkpoint'), true);

    const hostedMember = {
      auth_mode: 'hosted',
      authenticated: true,
      user: { role: 'member' },
      capabilities: { rwkv_enabled: false },
    } as unknown as AppCommandBuilderInput['store']['authStatus'];
    const memberIds = buildAppCommands(makeInput({ authStatus: hostedMember }).input).map(
      (c) => c.id,
    );
    assert.equal(memberIds.includes('open-account'), true);
    assert.equal(memberIds.includes('open-admin'), false);
    assert.equal(memberIds.includes('checkpoint'), false);

    const hostedAdmin = {
      auth_mode: 'hosted',
      authenticated: true,
      user: { role: 'owner' },
      capabilities: { rwkv_enabled: true },
    } as unknown as AppCommandBuilderInput['store']['authStatus'];
    const adminIds = buildAppCommands(makeInput({ authStatus: hostedAdmin }).input).map(
      (c) => c.id,
    );
    assert.equal(adminIds.includes('open-account'), true);
    assert.equal(adminIds.includes('open-admin'), true);
  });

  it('cycles TTS rate cleanly and propagates async errors to error toasts', async () => {
    const { input: tts1, prefsPatches: p1 } = makeInput({ defaultTtsRate: 1.5 });
    buildAppCommands(tts1).find((c) => c.id === 'cycle-tts-rate')!.run();
    assert.equal(p1[0]?.defaultTtsRate, 1);

    const { input: ttsBad, prefsPatches: pBad } = makeInput({ defaultTtsRate: 99 });
    buildAppCommands(ttsBad).find((c) => c.id === 'cycle-tts-rate')!.run();
    assert.equal(pBad[0]?.defaultTtsRate, 1);

    const { input, toasts } = makeInput();
    const failingApi: AppCommandsApi = {
      getExportRoamJsonUrl: () => '/api/export/roam',
      getExportMarkdownBundleUrl: () => '/api/export/md',
      syncVault: async () => {
        throw new Error('disk full');
      },
      runReadingMercy: async () => {
        throw new Error('mercy boom');
      },
      saveCheckpoint: async () => {
        throw new Error('rwkv offline');
      },
    };
    const cmds = buildAppCommands(input, failingApi);
    await cmds.find((c) => c.id === 'sync-vault')!.run();
    await cmds.find((c) => c.id === 'mercy')!.run();
    await cmds.find((c) => c.id === 'checkpoint')!.run();
    assert.equal(toasts.length, 3);
    assert.ok(toasts.every((t) => t.isErr));
    assert.equal(toasts[0]?.msg, 'disk full');
    assert.equal(toasts[1]?.msg, 'mercy boom');
    assert.equal(toasts[2]?.msg, 'rwkv offline');
  });
});

describe('contentRoutes + topicExtractRoutes wire & boundary invariants', () => {
  const dummyStore = {
    getTopic: () => null,
    lookupVocabOnline: async () => {
      throw new Error('offline');
    },
    lookupVocab: (word: string) => ({ word, source: 'local-fallback' }),
  } as unknown as SymbioteStore;

  it('rejects malformed JSON, non-object JSON arrays, and invalid percent-encoded params', async () => {
    const badJsonReq = createMockReq('POST', '/api/topics', '{not-json');
    const badJsonRes = createMockRes();
    await assert.rejects(
      () =>
        handleTopicAndExtractRoutes(
          dummyStore,
          badJsonReq,
          badJsonRes.res,
          'POST',
          '/api/topics',
          new URL('http://127.0.0.1/api/topics'),
        ),
      Error,
    );

    const arrayReq = createMockReq('POST', '/api/topics', '[1,2,3]');
    const arrayRes = createMockRes();
    await assert.rejects(
      () =>
        handleTopicAndExtractRoutes(
          dummyStore,
          arrayReq,
          arrayRes.res,
          'POST',
          '/api/topics',
          new URL('http://127.0.0.1/api/topics'),
        ),
      Error,
    );

    const badParamReq = createMockReq('GET', '/api/topics/%E0%A4%A');
    const badParamRes = createMockRes();
    await assert.rejects(
      () =>
        handleTopicAndExtractRoutes(
          dummyStore,
          badParamReq,
          badParamRes.res,
          'GET',
          '/api/topics/%E0%A4%A',
          new URL('http://127.0.0.1/api/topics/%E0%A4%A'),
        ),
      Error,
    );
  });

  it('returns 400 on missing branch action, 404 on missing topic, falls back on vocab lookup, and returns false on unmatched routes', async () => {
    const branchReq = createMockReq('POST', '/api/topics/t1/branch-action', '{}');
    const branchRes = createMockRes();
    const handledBranch = await handleTopicAndExtractRoutes(
      dummyStore,
      branchReq,
      branchRes.res,
      'POST',
      '/api/topics/t1/branch-action',
      new URL('http://127.0.0.1/api/topics/t1/branch-action'),
    );
    assert.equal(handledBranch, true);
    assert.equal(branchRes.state.statusCode, 400);
    assert.deepEqual(branchRes.json(), { ok: false, error: 'Missing required branch action' });

    const missingReq = createMockReq('GET', '/api/topics/missing-id');
    const missingRes = createMockRes();
    const handledMissing = await handleTopicAndExtractRoutes(
      dummyStore,
      missingReq,
      missingRes.res,
      'GET',
      '/api/topics/missing-id',
      new URL('http://127.0.0.1/api/topics/missing-id'),
    );
    assert.equal(handledMissing, true);
    assert.equal(missingRes.state.statusCode, 404);
    assert.deepEqual(missingRes.json(), { ok: false, error: 'Topic not found: missing-id' });

    const lookupUrl = new URL('http://127.0.0.1/api/vocab/lookup?word=ephemeral');
    const lookupReq = createMockReq('GET', lookupUrl.pathname + lookupUrl.search);
    const lookupRes = createMockRes();
    const handledLookup = await handleVocabAndNoteRoutes(
      dummyStore,
      lookupReq,
      lookupRes.res,
      'GET',
      '/api/vocab/lookup',
      lookupUrl,
    );
    assert.equal(handledLookup, true);
    assert.equal(lookupRes.state.statusCode, 200);
    assert.deepEqual(lookupRes.json(), {
      ok: true,
      data: { word: 'ephemeral', source: 'local-fallback' },
    });

    const missCardRes = createMockRes();
    const handledMiss = await handleCardAndReviewRoutes(
      dummyStore,
      createMockReq('DELETE', '/api/not-a-route'),
      missCardRes.res,
      'DELETE',
      '/api/not-a-route',
      new URL('http://127.0.0.1/api/not-a-route'),
    );
    assert.equal(handledMiss, false);
    assert.equal(missCardRes.state.ended, false);
  });
});
