import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { StoreContext } from '../server/db/context.ts';
import type { CardRow } from '../server/db/rows.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import {
  buildFsrsCurve,
  createFsrsEngine,
  evaluateFsrsReview,
  FSRS_MAX_DIFFICULTY,
  FSRS_MAX_STABILITY,
  FSRS_MIN_DIFFICULTY,
  FSRS_MIN_STABILITY,
  getFsrsKernel,
  predictFsrsCard,
  rowToFsrsCard,
} from '../server/scheduler/fsrsAdapter.ts';
import {
  extractFrontmatterId,
  isValidDeterministicVaultId,
  parseExternalVaultMarkdown,
  sanitizeDeterministicVaultId,
  unquoteYaml,
  walkVaultCanvasFiles,
  walkVaultFiles,
} from '../server/vault/vaultFormat.ts';
import {
  resolveSafeVaultDeletePath,
  syncVaultPushData,
} from '../server/vault/vaultSync.ts';
import { DAY_MS } from '../shared/constants.ts';
import type { ReviewRating, WorkspaceSnapshot } from '../shared/types.ts';
import { withTempDir, withTempStore } from './helpers.ts';

function createMockReq(
  method: string,
  url: string,
  headers: Record<string, string> = {},
): IncomingMessage {
  return {
    method,
    url,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {},
  } as unknown as IncomingMessage;
}

function createMockRes(req: IncomingMessage): {
  res: ServerResponse;
  getStatus: () => number;
  getBody: () => string;
} {
  let statusCode = 0;
  let bodyText = '';
  const resObj = {
    req,
    headersSent: false,
    writableEnded: false,
    writeHead(status: number) {
      statusCode = status;
      resObj.headersSent = true;
      return resObj;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        bodyText += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      resObj.writableEnded = true;
      return resObj;
    },
  };
  const res = resObj as unknown as ServerResponse;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => bodyText,
  };
}

describe('Vault 3x deterministic roundtrip, malformed YAML & symlink hardening', () => {
  it('preserves deterministic topic/note IDs, cloze/inline card IDs, and FSRS state across 3x roundtrips', async () => {
    await withTempStore(async (store) => {
      const topicId = 'top_det_roundtrip_01';
      const noteId = 'nte_det_roundtrip_01';
      const readingDir = path.join(store.vaultDir, 'reading');
      const notesDir = path.join(store.vaultDir, 'notes');
      fs.mkdirSync(readingDir, { recursive: true });
      fs.mkdirSync(notesDir, { recursive: true });

      fs.writeFileSync(
        path.join(readingDir, 'deterministic-topic.md'),
        [
          '---',
          `id: "${topicId}"`,
          'type: "topic"',
          'title: "Deterministic Reading Topic"',
          'priority: 82',
          'status: "open"',
          '---',
          '',
          '# Deterministic Reading Topic',
          '',
          'Spaced repetition uses {{c1::power-law forgetting}} and {{c2::active recall}}.',
          'Inline code `{{c1::must-not-become-card}}` stays literal.',
          '',
        ].join('\n'),
        'utf8',
      );

      fs.writeFileSync(
        path.join(notesDir, 'deterministic-note.md'),
        [
          '---',
          `id: "${noteId}"`,
          'type: "note"',
          'title: "Deterministic Atomic Note"',
          'tags: "fsrs, vault"',
          '---',
          '',
          '# Deterministic Atomic Note',
          '',
          'Q: What preserves vault bindings? :: Deterministic frontmatter IDs',
          'Cloze in note: {{c1::idempotent sync}}.',
          '',
        ].join('\n'),
        'utf8',
      );

      const sync1 = await store.syncVaultNow({ pullExternal: true });
      assert.equal(sync1.pulled_created, 2);

      const topic1 = store.getTopic(topicId);
      const note1 = store.listNotes().find((n) => n.id === noteId) ?? null;
      assert.ok(topic1);
      assert.ok(note1);
      assert.equal(topic1.id, topicId);
      assert.equal(note1.id, noteId);

      const allCards1 = await store.listCardsWithLiveRecall();
      const topicCards1 = allCards1.filter((c) => c.topic_id === topicId);
      const noteCards1 = allCards1.filter((c) => c.note_id === noteId);
      assert.equal(topicCards1.length, 2);
      assert.ok(noteCards1.length >= 2);
      assert.equal(
        topicCards1.some((c) => c.back.includes('must-not-become-card')),
        false,
      );

      const targetCard = topicCards1[0]!;
      await store.submitReview({ card_id: targetCard.id, rating: 3, duration_ms: 2400 });
      const reviewed1 = (await store.listCardsWithLiveRecall()).find((c) => c.id === targetCard.id);
      assert.ok(reviewed1);
      assert.equal(reviewed1.reps, 1);
      assert.ok(reviewed1.stability !== null && reviewed1.stability > 0);

      const baselineTopicCardIds = topicCards1.map((c) => `${c.id}:${c.sync_key}`).sort();
      const baselineNoteCardIds = noteCards1.map((c) => `${c.id}:${c.sync_key}`).sort();
      const baselineStability = reviewed1.stability;
      const baselineDueAt = reviewed1.due_at;

      for (let round = 2; round <= 3; round++) {
        const res = await store.syncVaultNow({ pullExternal: true });
        assert.equal(res.pulled_created, 0, `round ${round} should not recreate entities`);
        assert.equal(res.pulled_updates, 0, `round ${round} should be idempotent`);

        const t = store.getTopic(topicId);
        const n = store.listNotes().find((item) => item.id === noteId) ?? null;
        assert.ok(t);
        assert.ok(n);
        assert.equal(t.id, topicId);
        assert.equal(n.id, noteId);

        const cardsNow = await store.listCardsWithLiveRecall();
        assert.deepEqual(
          cardsNow.filter((c) => c.topic_id === topicId).map((c) => `${c.id}:${c.sync_key}`).sort(),
          baselineTopicCardIds,
        );
        assert.deepEqual(
          cardsNow.filter((c) => c.note_id === noteId).map((c) => `${c.id}:${c.sync_key}`).sort(),
          baselineNoteCardIds,
        );
        const reviewedAfter = cardsNow.find((c) => c.id === targetCard.id);
        assert.ok(reviewedAfter);
        assert.equal(reviewedAfter.reps, 1);
        assert.equal(reviewedAfter.stability, baselineStability);
        assert.equal(reviewedAfter.due_at, baselineDueAt);
      }

      const topicDisk = fs.readFileSync(
        path.join(store.vaultDir, 'reading', 'Deterministic Reading Topic.md'),
        'utf8',
      );
      const noteDisk = fs.readFileSync(
        path.join(store.vaultDir, 'notes', 'Deterministic Atomic Note.md'),
        'utf8',
      );
      assert.equal(extractFrontmatterId(topicDisk), topicId);
      assert.equal(extractFrontmatterId(noteDisk), noteId);
    });
  });

  it('rejects malformed YAML frontmatter, reserved literals, null bytes, and prototype pollution safely', async () => {
    for (const bad of [
      '',
      'null',
      'NULL',
      'undefined',
      'true',
      'false',
      'NaN',
      'Infinity',
      '../escape',
      'bad..id',
      'a/b',
      'a\\b',
      'id\0null',
      '"',
      "'",
    ]) {
      assert.equal(isValidDeterministicVaultId(bad), false, `expected invalid id: ${bad}`);
      assert.equal(sanitizeDeterministicVaultId(bad), null);
    }

    assert.equal(unquoteYaml('"'), '"');
    assert.equal(unquoteYaml("'"), "'");
    assert.equal(unquoteYaml('"hello"'), 'hello');
    assert.equal(unquoteYaml("'world'"), 'world');
    assert.equal(extractFrontmatterId('---\nid: "ok\0bad"\n---\nbody'), null);

    const parsed = parseExternalVaultMarkdown(
      [
        '---',
        'id: null',
        '__proto__: polluted',
        'constructor: bad',
        'prototype: bad',
        'title: "Safe Title',
        '---',
        '',
        'Body with \0 null byte.',
      ].join('\n'),
      'Fallback',
      null,
    );
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.meta, '__proto__'), false);
    assert.equal(parsed.body.includes('\0'), false);

    const unclosed = parseExternalVaultMarkdown('---\nid: broken\n# Still Readable\nHello', 'Fallback', null);
    assert.ok(unclosed.body.includes('Hello'));

    await withTempStore(async (store) => {
      const readingDir = path.join(store.vaultDir, 'reading');
      fs.mkdirSync(readingDir, { recursive: true });
      fs.writeFileSync(
        path.join(readingDir, 'bad-frontmatter.md'),
        '---\nid: null\npriority: not-a-number\nstatus: invalid-status\n---\n\n# Safe Fallback Doc\nContent.',
        'utf8',
      );
      const res = await store.syncVaultNow({ pullExternal: true });
      assert.equal(res.pulled_created, 1);
      const created = store.listTopics().find((t) => t.title === 'Safe Fallback Doc');
      assert.ok(created);
      assert.notEqual(created.id.toLowerCase(), 'null');
      assert.equal(created.priority, 75);
      assert.equal(created.status, 'open');
    });
  });

  it('blocks symlink escapes across vault walk, sync pull, canvas walk, and delete resolution', async () => {
    await withTempDir(async (dir) => {
      const outsideDir = path.join(dir, 'outside-secret');
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideMd = path.join(outsideDir, 'secret.md');
      const outsideCanvas = path.join(outsideDir, 'secret.canvas');
      fs.writeFileSync(outsideMd, '---\nid: "outside_leak"\n---\n# Secret\nTOP_SECRET_PAYLOAD', 'utf8');
      fs.writeFileSync(outsideCanvas, '{"nodes":[],"edges":[]}', 'utf8');

      const dataDir = path.join(dir, 'data');
      const ctx = new StoreContext(dataDir);
      try {
        const readingDir = path.join(ctx.vaultDir, 'reading');
        const notesDir = path.join(ctx.vaultDir, 'notes');
        const boardsDir = path.join(ctx.vaultDir, 'Whiteboards');
        fs.mkdirSync(readingDir, { recursive: true });
        fs.mkdirSync(notesDir, { recursive: true });
        fs.mkdirSync(boardsDir, { recursive: true });

        fs.symlinkSync(outsideMd, path.join(readingDir, 'sym-file.md'));
        fs.symlinkSync(outsideDir, path.join(readingDir, 'sym-subdir'));
        fs.symlinkSync(outsideCanvas, path.join(boardsDir, 'sym-board.canvas'));
        fs.writeFileSync(path.join(readingDir, 'legit.md'), '# Legit Doc\nSafe content', 'utf8');

        const walkedReading = walkVaultFiles(ctx.vaultDir, 'reading', true);
        assert.deepEqual(walkedReading, ['reading/legit.md']);

        const walkedCanvases = walkVaultCanvasFiles(ctx.vaultDir);
        assert.deepEqual(walkedCanvases, []);

        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, 'reading/sym-subdir/secret.md'), null);

        syncVaultPushData(
          ctx,
          { topics: [], extracts: [], notes: [], cards: [], vocab: [] },
          ['reading/sym-subdir/secret.md', 'reading/sym-file.md'],
        );
        assert.equal(fs.existsSync(outsideMd), true);
        assert.equal(fs.readFileSync(outsideMd, 'utf8').includes('TOP_SECRET_PAYLOAD'), true);
      } finally {
        await ctx.close();
      }
    });
  });
});

describe('Hosted Guest-First zero-write & fail-closed 401 vs Local-First auth isolation', () => {
  it('serves read-only /api/guest/snapshot with zero SQLite writes and returns fail-closed 401 on all protected routes under open and invite modes', async () => {
    for (const authMode of ['open', 'invite'] as const) {
      await withTempDir(async (dir) => {
        let storePoolCalls = 0;
        let authWrites = 0;

        const mockAuthStore = {
          resolveSession: () => null,
          resolveDeviceToken: () => null,
          createUser: () => {
            authWrites++;
            throw new Error('must not write in guest mode');
          },
          createSession: () => {
            authWrites++;
            throw new Error('must not write in guest mode');
          },
        } as unknown as AuthStore;

        const mockStorePool = {
          getForUser: async () => {
            storePoolCalls++;
            throw new Error('must not allocate tenant store for unauthenticated requests');
          },
        } as unknown as StorePool;

        const handler = createMultiUserApiHandler({
          authStore: mockAuthStore,
          storePool: mockStorePool,
          authMode,
          rwkvPolicy: 'disabled',
        });

        const guestReq = createMockReq('GET', '/api/guest/snapshot');
        const guestRes = createMockRes(guestReq);
        assert.equal(await handler(guestReq, guestRes.res), true);
        assert.equal(guestRes.getStatus(), 200);
        const guestPayload = JSON.parse(guestRes.getBody()) as { ok: boolean; data: WorkspaceSnapshot };
        assert.equal(guestPayload.ok, true);
        assert.ok(guestPayload.data.topics.length > 0);
        assert.equal(storePoolCalls, 0);
        assert.equal(authWrites, 0);
        assert.deepEqual(fs.readdirSync(dir), []);

        const protectedRequests: Array<[string, string, Record<string, string>?]> = [
          ['GET', '/api/snapshot'],
          ['GET', '/api/stream'],
          ['GET', '/api/topics'],
          ['POST', '/api/topics'],
          ['GET', '/api/notes'],
          ['POST', '/api/notes'],
          ['GET', '/api/cards'],
          ['POST', '/api/cards'],
          ['GET', '/api/search?q=test'],
          ['GET', '/api/memory/analytics'],
          ['PATCH', '/api/settings'],
          ['GET', '/api/vault/status'],
          ['GET', '/api/vault/file?path=reading/a.md'],
          ['POST', '/api/vault/sync'],
          ['POST', '/api/vault/import/text'],
          ['GET', '/api/export/vault.zip'],
          ['POST', '/api/engine/switch'],
          ['POST', '/api/workspace/reset'],
          ['GET', '/api/auth/usage'],
          ['GET', '/api/admin/overview'],
          ['GET', '/api/snapshot', { authorization: 'Bearer invalid-token-123' }],
          ['GET', '/api/snapshot', { cookie: 'lectio_sid=forged-cookie-value' }],
        ];

        for (const [method, url, headers] of protectedRequests) {
          const req = createMockReq(method, url, headers);
          const mock = createMockRes(req);
          const handled = await handler(req, mock.res);
          assert.equal(handled, true, `${authMode} ${method} ${url} must be handled`);
          assert.equal(mock.getStatus(), 401, `${authMode} ${method} ${url} must fail closed with 401`);
        }

        assert.equal(storePoolCalls, 0);
        assert.equal(authWrites, 0);
      });
    }
  });

  it('preserves Local-First zero auth wall when running single-user handler', async () => {
    await withTempStore(async (store) => {
      const handler = createApiHandler(store);

      const meReq = createMockReq('GET', '/api/auth/me');
      const meRes = createMockRes(meReq);
      assert.equal(await handler(meReq, meRes.res), true);
      assert.equal(meRes.getStatus(), 200);
      const meBody = JSON.parse(meRes.getBody()) as { ok: boolean; data: { auth_mode: string } };
      assert.equal(meBody.data.auth_mode, 'off');

      const snapReq = createMockReq('GET', '/api/snapshot');
      const snapRes = createMockRes(snapReq);
      assert.equal(await handler(snapReq, snapRes.res), true);
      assert.equal(snapRes.getStatus(), 200);
    });
  });
});

describe('FSRS-6 numerical stability & boundary property invariants', () => {
  function makeCardRow(overrides: Partial<CardRow> = {}): CardRow {
    const now = 1_750_000_000_000;
    return {
      id: 'crd_prop_1',
      numeric_id: 1,
      topic_id: null,
      extract_id: null,
      note_id: null,
      numeric_note_id: null,
      numeric_deck_id: 1,
      kind: 'qa',
      cloze_index: 1,
      sync_key: null,
      front: 'Q',
      back: 'A',
      context_breadcrumb: '',
      block_uid: null,
      vocab_word_id: null,
      state: 2,
      due_at: now,
      stability: 5,
      difficulty: 5,
      scheduled_days: 5,
      learning_steps: 0,
      reps: 3,
      lapses: 0,
      last_review_at: now - DAY_MS,
      suspended: 0,
      snoozed_until: 0,
      created_at: now - 10 * DAY_MS,
      ...overrides,
    };
  }

  it('never produces NaN, Infinity, or negative intervals across extreme stability, difficulty, elapsed time, and fluency inputs', () => {
    const engine = createFsrsEngine(0.9);
    const kernel = getFsrsKernel(engine);
    const now = 1_750_000_000_000;

    const extremeStabilities = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -100, 0, 1e-12, 1e-6, 0.01, 1, 36_500, 1e9];
    const extremeDifficulties = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -10, 0, 1, 5, 10, 50];
    const extremeElapsedOffsetsMs = [0, -10 * DAY_MS, 1000, DAY_MS, 1000 * DAY_MS, Number.NaN];
    const ratings: ReviewRating[] = [1, 2, 3, 4];

    for (const s of extremeStabilities) {
      for (const e of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, 0, 1e-9, 1, 1e6]) {
        const r = kernel.forgettingCurve(s, e);
        assert.equal(Number.isFinite(r), true, `forgettingCurve(${s}, ${e}) must be finite`);
        assert.ok(r >= 0 && r <= 1, `forgettingCurve(${s}, ${e}) out of [0,1]: ${r}`);
      }
      for (const ret of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 0.01, 0.5, 0.9, 0.99, 1, 1.5]) {
        const iv = kernel.nextInterval(s, ret);
        assert.equal(Number.isFinite(iv), true, `nextInterval(${s}, ${ret}) must be finite`);
        assert.ok(iv >= 1 && iv <= kernel.maximumInterval, `nextInterval out of bounds: ${iv}`);
      }
    }

    for (const stability of extremeStabilities) {
      for (const difficulty of extremeDifficulties) {
        for (const offsetMs of extremeElapsedOffsetsMs) {
          const row = makeCardRow({
            stability,
            difficulty,
            last_review_at: Number.isFinite(offsetMs) ? now - offsetMs : Number.NaN,
            due_at: Number.isFinite(offsetMs) ? now : Number.NaN,
          });
          const cardInput = rowToFsrsCard(row, now);
          assert.equal(Number.isFinite(cardInput.stability), true);
          assert.equal(Number.isFinite(cardInput.difficulty), true);

          const pred = predictFsrsCard(engine, row, now);
          if (pred !== null) {
            assert.equal(Number.isFinite(pred), true);
            assert.ok(pred >= 0 && pred <= 1);
          }

          for (const rating of ratings) {
            const outPlain = evaluateFsrsReview(engine, row, rating, now);
            const outFluency = evaluateFsrsReview(engine, row, rating, now, 150, 2000);
            const outExtremeFluency = evaluateFsrsReview(engine, row, rating, now, Number.NaN, 0);

            for (const out of [outPlain, outFluency, outExtremeFluency]) {
              const c = out.card;
              assert.equal(Number.isFinite(c.stability), true);
              assert.ok(c.stability >= FSRS_MIN_STABILITY && c.stability <= FSRS_MAX_STABILITY);
              assert.equal(Number.isFinite(c.difficulty), true);
              assert.ok(c.difficulty >= FSRS_MIN_DIFFICULTY && c.difficulty <= FSRS_MAX_DIFFICULTY);
              assert.equal(Number.isFinite(c.scheduled_days), true);
              assert.ok(c.scheduled_days >= 0 && c.scheduled_days <= kernel.maximumInterval);
              assert.equal(Number.isFinite(c.due.getTime()), true);
              assert.ok(c.due.getTime() >= now);
            }
          }
        }
      }
    }

    const curve = buildFsrsCurve(
      engine,
      { reps: 3, stability: Number.NaN, difficulty: Number.POSITIVE_INFINITY, state: 2 },
      [
        { sec: -60, label: 'neg' },
        { sec: 0, label: 'zero' },
        { sec: 86_400, label: '1d' },
        { sec: Number.NaN, label: 'nan' },
      ],
      Number.NaN,
    );
    assert.ok(curve.fsrs_interval_days !== null && Number.isFinite(curve.fsrs_interval_days) && curve.fsrs_interval_days >= 1);
    for (const pt of curve.points) {
      assert.equal(Number.isFinite(pt.fsrs_prob), true);
      assert.ok(pt.fsrs_prob >= 0 && pt.fsrs_prob <= 1);
    }
  });
});
