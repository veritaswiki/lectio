import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { StoreContext, writeFileAtomic } from '../server/db/context.ts';
import { SCHEMA_VERSION } from '../server/db/migrations.ts';
import { snoozeCards, updateCard } from '../server/domains/cardsService.ts';
import { getRwkvCatalog } from '../server/domains/engineService.ts';
import {
  EngineError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
} from '../server/errors.ts';
import {
  optionalFlag,
  pipeFileSafely,
  readBinaryBody,
  readOptionalJsonBody,
  sendApiError,
} from '../server/http/httpUtils.ts';
import { createApiHandler } from '../server/router.ts';
import { EngineManager } from '../server/scheduler/engineManager.ts';
import { RwkvSidecarAdapter } from '../server/scheduler/rwkvAdapter.ts';
import type {
  RwkvCardMeta,
  RwkvLoadCheckpointResult,
  RwkvPredictResult,
  RwkvRebuildResult,
  RwkvReviewEvent,
  RwkvSaveCheckpointResult,
  RwkvStatusResult,
} from '../server/scheduler/types.ts';
import { ApiHttpError } from '../src/api/client.ts';
import {
  clearHttpEtagCache,
  deleteRequest,
  patchJson,
  postJson,
  request,
} from '../src/api/http.ts';
import { CLIENT_EVENTS } from '../src/lib/clientEvents.ts';
import {
  buildFallbackWorkspaceSnapshot,
  clearLocalVault,
  loadWorkspaceSnapshot,
  persistWorkspaceSnapshotFromLive,
  type LocalWorkspaceSnapshot,
} from '../src/lib/localVaultStore.ts';
import {
  enqueueOfflineReview,
  flushOfflineReviewQueue,
  isPermanentClientError,
  readOfflineReviewQueue,
} from '../src/lib/offlineReviewQueue.ts';
import { withTempDir, withTempStore } from './helpers.ts';

function fakeRequest(chunks: Array<string | Buffer>): http.IncomingMessage {
  return Readable.from(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))) as unknown as http.IncomingMessage;
}

function captureResponse(): {
  res: http.ServerResponse;
  getStatus: () => number;
  getBody: () => Record<string, unknown>;
} {
  let statusCode = 0;
  const chunks: Buffer[] = [];
  let headersSent = false;
  let writableEnded = false;

  const res = {
    req: { headers: {} },
    get headersSent() {
      return headersSent;
    },
    get writableEnded() {
      return writableEnded;
    },
    writeHead(status: number) {
      statusCode = status;
      headersSent = true;
      return this;
    },
    once() {
      return this;
    },
    destroy() {
      writableEnded = true;
      return this;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      writableEnded = true;
      return this;
    },
  } as unknown as http.ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
  };
}

class CrashableMockRwkv extends RwkvSidecarAdapter {
  alive = false;
  hydratedCount = 0;
  customModelPath = '';
  readonly calls: string[] = [];

  override get isAlive(): boolean {
    return this.alive;
  }

  override modelPathForMode(): string {
    return this.customModelPath;
  }

  override async start(mode: 'rwkv-v1-5k' | 'rwkv-v1-100' | 'rwkv-v5o' | 'fsrs-6' = 'rwkv-v1-5k'): Promise<void> {
    if (mode === 'fsrs-6') {
      this.alive = false;
      return;
    }
    this.alive = true;
  }

  override async stop(): Promise<void> {
    this.alive = false;
  }

  simulateMidSessionCrash(): void {
    this.alive = false;
    this.hydratedCount = 0;
    this.markNeedsHydration();
  }

  override async rpcUnlocked<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    this.calls.push(method);
    if (method === 'rebuild') {
      const cards = params.cards as RwkvCardMeta[];
      this.hydratedCount = cards.length;
      const res: RwkvRebuildResult = {
        retained_review_count: (params.events as RwkvReviewEvent[]).length,
        catalog_card_count: cards.length,
        latency_ms: 0.5,
      };
      return res as T;
    }
    if (method === 'save_checkpoint') {
      const ckptPath = String(params.path);
      fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
      fs.writeFileSync(ckptPath, 'ckpt');
      const res: RwkvSaveCheckpointResult = {
        checkpoint_path: ckptPath,
        checkpoint_bytes: 4,
        curves_bytes: 0,
        latency_ms: 0.2,
      };
      return res as T;
    }
    if (method === 'load_checkpoint') {
      const ckptPath = String(params.path);
      this.hydratedCount = 2;
      const res: RwkvLoadCheckpointResult = {
        checkpoint_path: ckptPath,
        processed_review_count: 1,
        registered_cards: 2,
        cached_curves: 0,
        latency_ms: 0.2,
      };
      return res as T;
    }
    if (method === 'status') {
      const status: RwkvStatusResult = {
        model_path: this.customModelPath,
        model_version: 'v1',
        parameter_count: 1000,
        supports_curves: true,
        state_precision: 'fp32',
        gpu_predict_available: false,
        registered_cards: this.hydratedCount,
        processed_review_count: 1,
        undo_depth: 0,
        cached_curves: 0,
      };
      return status as T;
    }
    if (method === 'predict_cards') {
      const cardIds = (params.card_ids as number[] | undefined) ?? [];
      // A blank unhydrated worker would return empty predictions.
      const predictions =
        this.hydratedCount > 0
          ? Object.fromEntries(cardIds.map((id) => [String(id), 0.85]))
          : {};
      const res: RwkvPredictResult = {
        timestamp_ms: Number(params.timestamp_ms),
        predictions,
        skipped_unseen_card_ids: [],
        mode_used: this.hydratedCount > 0 ? 'fast' : 'none',
        latency_ms: 0.1,
      };
      return res as T;
    }
    return {} as T;
  }
}

describe('P0 Backend Security, Engine & Cache Hardening', () => {
  it('importExternalDoc 拒绝未登记目录、越界软链与非文本扩展名，仅放行已登记外部文件夹的文本/Markdown 文件', async () => {
    await withTempDir(async (outsideDir) => {
      await withTempDir(async (registeredDir) => {
        const outsideMd = path.join(outsideDir, 'outside.md');
        fs.writeFileSync(outsideMd, '# Outside\nShould never be imported without registration', 'utf8');

        const validMd = path.join(registeredDir, 'notes.md');
        fs.writeFileSync(validMd, '# Valid External Doc\nSafe content here.', 'utf8');

        const disallowedJson = path.join(registeredDir, 'config.json');
        fs.writeFileSync(disallowedJson, '{"a":1}', 'utf8');

        const escapingSymlink = path.join(registeredDir, 'escape.md');
        fs.symlinkSync(outsideMd, escapingSymlink);

        await withTempStore(async (store) => {
          // 1. Rejects file outside registered folders before any folder is registered
          assert.throws(
            () => store.importExternalDoc({ abs_path: outsideMd }),
            (err: unknown) =>
              err instanceof ValidationError &&
              err.message === '仅允许从已登记的外部文件夹导入文本/Markdown 文件',
          );

          // 2. Rejects system file outside registered folders
          assert.throws(
            () => store.importExternalDoc({ abs_path: '/etc/hosts' }),
            (err: unknown) =>
              err instanceof ValidationError &&
              err.message === '仅允许从已登记的外部文件夹导入文本/Markdown 文件',
          );

          // Register external folder
          store.addExternalFolder({ folder_path: registeredDir, label: 'Allowed Folder' });

          // 3. Still rejects file outside registered folder
          assert.throws(
            () => store.importExternalDoc({ abs_path: outsideMd }),
            (err: unknown) =>
              err instanceof ValidationError &&
              err.message === '仅允许从已登记的外部文件夹导入文本/Markdown 文件',
          );

          // 4. Rejects symlink inside registered folder pointing outside
          assert.throws(
            () => store.importExternalDoc({ abs_path: escapingSymlink }),
            (err: unknown) =>
              err instanceof ValidationError &&
              err.message === '仅允许从已登记的外部文件夹导入文本/Markdown 文件',
          );

          // 5. Rejects disallowed non-text extension inside registered folder
          assert.throws(
            () => store.importExternalDoc({ abs_path: disallowedJson }),
            (err: unknown) =>
              err instanceof ValidationError &&
              err.message === '仅允许从已登记的外部文件夹导入文本/Markdown 文件',
          );

          // 6. Succeeds for valid .md inside registered folder
          const topic = store.importExternalDoc({ abs_path: validMd });
          assert.equal(topic.title, 'Valid External Doc');
          assert.ok(topic.body.includes('Safe content here.'));
          assert.equal(topic.source_kind, 'folder');
        });
      }, 'symbiote-ext-reg-');
    }, 'symbiote-ext-out-');
  });

  it('sendApiError 对非 AppError 返回 500 且隐藏内部错误细节，对 AppError / SyntaxError 保持 4xx', () => {
    const prevQuiet = process.env.SYMBIOTE_QUIET_LOGS;
    process.env.SYMBIOTE_QUIET_LOGS = '1';
    try {
      // Unexpected Error -> 500 + generic safe message
      const unexpected = captureResponse();
      sendApiError(unexpected.res, new Error('SQLITE_CORRUPT: /var/private/symbiote.db'));
      assert.equal(unexpected.getStatus(), 500);
      assert.deepEqual(unexpected.getBody(), {
        ok: false,
        error: '服务器内部错误，请查看服务端日志',
      });
      assert.ok(!String(unexpected.getBody().error).includes('SQLITE_CORRUPT'));

      // Non-Error throw -> 500 + generic safe message
      const nonErr = captureResponse();
      sendApiError(nonErr.res, 'raw secret string');
      assert.equal(nonErr.getStatus(), 500);
      assert.equal(nonErr.getBody().error, '服务器内部错误，请查看服务端日志');

      // AppError subclasses keep exact status, message & code
      const notFound = captureResponse();
      sendApiError(notFound.res, new NotFoundError('Topic not found'));
      assert.equal(notFound.getStatus(), 404);
      assert.equal(notFound.getBody().error, 'Topic not found');
      assert.equal(notFound.getBody().code, 'NOT_FOUND');

      const ownerOnly = captureResponse();
      sendApiError(ownerOnly.res, new ForbiddenError('仅管理员可操作', 'OWNER_ONLY'));
      assert.equal(ownerOnly.getStatus(), 403);
      assert.equal(ownerOnly.getBody().code, 'OWNER_ONLY');

      const engineDown = captureResponse();
      sendApiError(engineDown.res, new EngineError('RWKV 离线'));
      assert.equal(engineDown.getStatus(), 503);
      assert.equal(engineDown.getBody().error, 'RWKV 离线');
      assert.equal(engineDown.getBody().code, 'ENGINE_ERROR');

      // ApiHttpError preserves optional code alongside HTTP status
      const clientErr = new ApiHttpError('Quota exceeded', 403, 'QUOTA_TOPICS_EXCEEDED');
      assert.equal(clientErr.status, 403);
      assert.equal(clientErr.code, 'QUOTA_TOPICS_EXCEEDED');

      // SyntaxError -> 400
      const syntax = captureResponse();
      sendApiError(syntax.res, new SyntaxError('Unexpected token'));
      assert.equal(syntax.getStatus(), 400);

      // Explicit statusCode 422 -> 422
      const explicit = captureResponse();
      const err422 = Object.assign(new Error('Unprocessable'), { statusCode: 422 });
      sendApiError(explicit.res, err422);
      assert.equal(explicit.getStatus(), 422);
      assert.equal(explicit.getBody().error, 'Unprocessable');
    } finally {
      if (prevQuiet === undefined) delete process.env.SYMBIOTE_QUIET_LOGS;
      else process.env.SYMBIOTE_QUIET_LOGS = prevQuiet;
    }
  });

  it('mutating /api/* 拒绝外部 Origin (403) 并放行本机 loopback Origin 与无 Origin 请求', async () => {
    await withTempStore(async (store) => {
      await store.switchEngine('fsrs-6');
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
        // Foreign Origin on POST -> 403
        const evilRes = await fetch(`${baseUrl}/api/topics`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ title: 'CSRF attempt' }),
        });
        assert.equal(evilRes.status, 403);
        const evilJson = (await evilRes.json()) as { ok: boolean; error: string };
        assert.equal(evilJson.ok, false);
        assert.equal(evilJson.error, '拒绝来自外部源的跨域写入请求');

        // Malformed Origin: null on POST -> 403
        const nullOriginRes = await fetch(`${baseUrl}/api/topics`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'null',
          },
          body: JSON.stringify({ title: 'Null origin attempt' }),
        });
        assert.equal(nullOriginRes.status, 403);

        // Loopback Origin -> 201 allowed
        const localRes = await fetch(`${baseUrl}/api/topics`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1:5173',
          },
          body: JSON.stringify({ title: 'Safe Local Topic', body: 'Hello' }),
        });
        assert.equal(localRes.status, 201);
        const created = (await localRes.json()) as { ok: boolean; data: { id: string } };

        // Without TRUST_PROXY, spoofed X-Forwarded-Host must NOT allow foreign Origin (403)
        const prevTrust = process.env.LECTIO_TRUST_PROXY;
        const prevLegacyTrust = process.env.SYMBIOTE_TRUST_PROXY;
        try {
          delete process.env.SYMBIOTE_TRUST_PROXY;
          process.env.LECTIO_TRUST_PROXY = '0';
          const spoofedTunnelRes = await fetch(`${baseUrl}/api/topics`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://symbiote.example.com',
              'X-Forwarded-Host': 'symbiote.example.com',
            },
            body: JSON.stringify({ title: 'Spoofed Forwarded Host', body: 'Should fail' }),
          });
          assert.equal(spoofedTunnelRes.status, 403);

          // With TRUST_PROXY=1, proxied Cloudflare Tunnel Origin matching X-Forwarded-Host -> 201 allowed
          process.env.LECTIO_TRUST_PROXY = '1';
          const tunnelRes = await fetch(`${baseUrl}/api/topics`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://symbiote.example.com',
              'X-Forwarded-Host': 'symbiote.example.com',
            },
            body: JSON.stringify({ title: 'Cloudflare Tunnel Topic', body: 'Via CF' }),
          });
          assert.equal(tunnelRes.status, 201);
          assert.equal(created.ok, true);
        } finally {
          if (prevTrust === undefined) delete process.env.LECTIO_TRUST_PROXY;
          else process.env.LECTIO_TRUST_PROXY = prevTrust;
          if (prevLegacyTrust === undefined) delete process.env.SYMBIOTE_TRUST_PROXY;
          else process.env.SYMBIOTE_TRUST_PROXY = prevLegacyTrust;
        }

        // GET with foreign Origin is still allowed (non-mutating)
        const getRes = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: 'https://evil.example' },
        });
        assert.equal(getRes.status, 200);

        // Empty body on optional-JSON routes succeeds, malformed JSON returns 400
        const dupEmpty = await fetch(`${baseUrl}/api/topics/${created.data.id}/duplicate`, {
          method: 'POST',
          headers: { Origin: 'http://localhost:5173' },
        });
        assert.equal(dupEmpty.status, 201);

        const dupBadJson = await fetch(`${baseUrl}/api/topics/${created.data.id}/duplicate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
          body: '{invalid-json',
        });
        assert.equal(dupBadJson.status, 400);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it('snoozeCards (延迟与取消延迟) 与 updateCard 均递增 predictionEpoch 并清空 predictionCache', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        await ctx.engine.boot(ctx.db, [], [], { requestedMode: 'fsrs-6' });
        const now = Date.now();
        ctx.db
          .prepare(
            `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at)
             VALUES ('top_snz', 10, 'Snooze Topic', 'Body', ?, ?, ?)`,
          )
          .run(now, now, now);
        ctx.db
          .prepare(
            `INSERT INTO cards (id, numeric_id, topic_id, numeric_note_id, numeric_deck_id, kind, front, back, due_at, created_at)
             VALUES ('crd_snz_1', 101, 'top_snz', 1000, 10, 'qa', 'Q', 'A', ?, ?)`,
          )
          .run(now, now);

        const seedCache = () => {
          ctx.predictionCache = {
            epoch: ctx.predictionEpoch,
            mode: 'fsrs-6',
            timestampMs: now,
            predictions: { '101': 0.5 },
          };
        };

        // 1. Snooze bumps epoch & clears cache
        seedCache();
        const epochBeforeSnooze = ctx.predictionEpoch;
        const snoozeRes = await snoozeCards(ctx, { cardIds: ['crd_snz_1'], days: 3 });
        assert.equal(snoozeRes.snoozed, 1);
        assert.ok(ctx.predictionEpoch > epochBeforeSnooze, 'snoozeCards(days>0) 应递增 predictionEpoch');
        assert.equal(ctx.predictionCache, null, 'snoozeCards(days>0) 应失效 predictionCache');

        // 2. Unsnooze (days = 0) bumps epoch & clears cache
        seedCache();
        const epochBeforeUnsnooze = ctx.predictionEpoch;
        const unsnoozeRes = await snoozeCards(ctx, { cardIds: ['crd_snz_1'], days: 0 });
        assert.equal(unsnoozeRes.cleared, 1);
        assert.ok(ctx.predictionEpoch > epochBeforeUnsnooze, 'snoozeCards(days=0) 应递增 predictionEpoch');
        assert.equal(ctx.predictionCache, null, 'snoozeCards(days=0) 应失效 predictionCache');

        // 3. updateCard bumps epoch & clears cache
        seedCache();
        const epochBeforeUpdate = ctx.predictionEpoch;
        await updateCard(ctx, 'crd_snz_1', { suspended: 1 });
        assert.ok(ctx.predictionEpoch > epochBeforeUpdate, 'updateCard 应递增 predictionEpoch');
        assert.equal(ctx.predictionCache, null, 'updateCard 应失效 predictionCache');
      } finally {
        await ctx.close();
      }
    }, 'symbiote-snooze-epoch-');
  });

  it('readOptionalJsonBody、optionalFlag 与 readBinaryBody 标签行为正确', async () => {
    // Empty & whitespace bodies -> {}
    assert.deepEqual(await readOptionalJsonBody(fakeRequest([])), {});
    assert.deepEqual(await readOptionalJsonBody(fakeRequest(['   \n\t  '])), {});

    // Valid JSON object
    assert.deepEqual(await readOptionalJsonBody(fakeRequest(['{"as_child":true}'])), {
      as_child: true,
    });

    // Malformed JSON -> ValidationError
    await assert.rejects(
      () => readOptionalJsonBody(fakeRequest(['{not valid json'])),
      ValidationError,
    );

    // Non-object JSON -> ValidationError
    await assert.rejects(() => readOptionalJsonBody(fakeRequest(['[1,2,3]'])), ValidationError);

    // Payload exceeding limit -> PayloadTooLargeError (413)
    await assert.rejects(
      () => readOptionalJsonBody(fakeRequest(['{"a":"01234567890123456789"}']), 10),
      (err: unknown) => err instanceof PayloadTooLargeError && err.status === 413,
    );

    // optionalFlag
    assert.equal(optionalFlag({}, 'pinned'), undefined);
    assert.equal(optionalFlag({ pinned: true }, 'pinned'), 1);
    assert.equal(optionalFlag({ pinned: false }, 'pinned'), 0);
    assert.equal(optionalFlag({ pinned: 1 }, 'pinned'), 1);
    assert.equal(optionalFlag({ pinned: 0 }, 'pinned'), 0);
    assert.throws(() => optionalFlag({ pinned: 'yes' }, 'pinned'), ValidationError);

    // readBinaryBody custom label
    await assert.rejects(
      () => readBinaryBody(fakeRequest([Buffer.alloc(32)]), 16, '字体文件'),
      (err: unknown) => err instanceof PayloadTooLargeError && err.message.startsWith('字体文件超过上限'),
    );
  });

  it('EngineManager 在侧车盘中崩溃后自动重新水合，且不创建未使用的 mirror 目录', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        assert.equal(
          fs.existsSync(path.join(dir, 'mirror')),
          false,
          '不应再创建未使用的 <dataDir>/mirror 目录',
        );
        assert.equal(ctx.mirrorDir, ctx.vaultDir);

        const fakeWeight = path.join(dir, 'mock.safetensors');
        fs.writeFileSync(fakeWeight, 'weights');

        const now = Date.now();
        ctx.db
          .prepare(
            `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at)
             VALUES ('top_c1', 10, 'Crash Test', 'Body', ?, ?, ?)`,
          )
          .run(now, now, now);
        ctx.db
          .prepare(
            `INSERT INTO cards (id, numeric_id, topic_id, numeric_note_id, numeric_deck_id, kind, front, back, due_at, created_at)
             VALUES ('crd_c1', 101, 'top_c1', 1000, 10, 'qa', 'Q1', 'A1', ?, 1000),
                    ('crd_c2', 102, 'top_c1', 1000, 10, 'qa', 'Q2', 'A2', ?, 1001)`,
          )
          .run(now, now);
        ctx.db
          .prepare(
            `INSERT INTO review_log (id, card_id, numeric_card_id, rating, duration_ms, state_before, due_before, reps_before, lapses_before, learning_steps_before, scheduled_days_before, reviewed_at)
             VALUES (1, 'crd_c1', 101, 3, 1200, 0, 1000, 0, 0, 0, 0, 2000)`,
          )
          .run();

        const catalog = getRwkvCatalog(ctx);
        assert.equal(catalog.length, 2);

        const events: RwkvReviewEvent[] = [
          {
            review_id: 1,
            card_id: 101,
            note_id: 1000,
            deck_id: 10,
            preset_id: 1,
            card_creation_ms: 1000,
            timestamp_ms: 2000,
            duration_ms: 1200,
            rating: 3,
            state: 0,
          },
        ];

        const adapter = new CrashableMockRwkv();
        adapter.customModelPath = fakeWeight;
        const mgr = new EngineManager({
          checkpointDir: ctx.checkpointDir,
          rwkv: adapter,
          hydrationProvider: () => ({ db: ctx.db, cards: catalog, reviewLog: events }),
        });

        await mgr.boot(ctx.db, catalog, events, { requestedMode: 'rwkv-v1-5k' });
        const beforeCrash = await mgr.predictAll(now, [101, 102]);
        assert.equal(beforeCrash.predictions['101'], 0.85);

        // Simulate mid-session crash
        adapter.simulateMidSessionCrash();
        assert.equal(adapter.isAlive, false);
        assert.equal(adapter.needsHydration, true);

        const prevQuiet = process.env.SYMBIOTE_QUIET_LOGS;
        process.env.SYMBIOTE_QUIET_LOGS = '1';
        try {
          const afterCrash = await mgr.predictAll(now, [101, 102]);
          assert.equal(adapter.isAlive, true, '崩溃后应重新拉起侧车');
          assert.equal(adapter.needsHydration, false, '重新水合后应清除 needsHydration 标记');
          assert.equal(afterCrash.predictions['101'], 0.85, '重新水合后应返回有效预测而非空对象');
          assert.ok(
            adapter.calls.includes('load_checkpoint') || adapter.calls.filter((c) => c === 'rebuild').length >= 2,
            '崩溃重启必须触发 checkpoint 加载或 rebuild 水合',
          );
        } finally {
          if (prevQuiet === undefined) delete process.env.SYMBIOTE_QUIET_LOGS;
          else process.env.SYMBIOTE_QUIET_LOGS = prevQuiet;
        }
      } finally {
        await ctx.close();
      }
    }, 'symbiote-crash-hydrate-');
  });

  it('pipeFileSafely 对非 ENOENT 文件流错误返回通用 500 文案且不泄露底层 err.message', async () => {
    const prevQuiet = process.env.SYMBIOTE_QUIET_LOGS;
    process.env.SYMBIOTE_QUIET_LOGS = '1';
    try {
      await withTempDir(async (dir) => {
        // Opening a child path under a regular file triggers ENOTDIR (non-ENOENT unexpected error) before headers are sent
        const regularFile = path.join(dir, 'not-a-dir');
        fs.writeFileSync(regularFile, 'plain file', 'utf8');
        const badPath = path.join(regularFile, 'secret.bin');
        const captured = captureResponse();
        await pipeFileSafely(badPath, captured.res, { 'Content-Type': 'application/octet-stream' });
        assert.equal(captured.getStatus(), 500);
        assert.deepEqual(captured.getBody(), {
          ok: false,
          error: '服务器内部错误，请查看服务端日志',
        });
        assert.ok(!String(captured.getBody().error).includes('ENOTDIR'));
        assert.ok(!String(captured.getBody().error).includes(dir));
      }, 'lectio-pipe-safe-');
    } finally {
      if (prevQuiet === undefined) delete process.env.SYMBIOTE_QUIET_LOGS;
      else process.env.SYMBIOTE_QUIET_LOGS = prevQuiet;
    }
  });

  it('offlineReviewQueue 丢弃 404/400 毒丸并继续同步后续有效复习，仅对网络错误/408/429/5xx 保留重试', async () => {
    const storeMap = new Map<string, string>();
    const fakeStorage = {
      get length() {
        return storeMap.size;
      },
      key(i: number) {
        return Array.from(storeMap.keys())[i] ?? null;
      },
      getItem(k: string) {
        return storeMap.has(k) ? storeMap.get(k)! : null;
      },
      setItem(k: string, v: string) {
        storeMap.set(k, v);
      },
      removeItem(k: string) {
        storeMap.delete(k);
      },
      clear() {
        storeMap.clear();
      },
    };
    const prevWindow = (globalThis as { window?: unknown }).window;
    const dispatched: Array<{ type: string; detail: number }> = [];
    (globalThis as { window?: unknown }).window = {
      localStorage: fakeStorage,
      dispatchEvent(ev: CustomEvent<number>) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };

    try {
      assert.equal(isPermanentClientError(new ApiHttpError('Bad request', 400)), true);
      assert.equal(isPermanentClientError(new ApiHttpError('Not found', 404)), true);
      assert.equal(isPermanentClientError(new ApiHttpError('Unauthorized', 401)), false);
      assert.equal(isPermanentClientError(new ApiHttpError('Forbidden', 403)), false);
      assert.equal(isPermanentClientError(new ApiHttpError('Timeout', 408)), false);
      assert.equal(isPermanentClientError(new ApiHttpError('Rate limited', 429)), false);

      enqueueOfflineReview({ card_id: 'crd_deleted_404', rating: 3, duration_ms: 1200 });
      enqueueOfflineReview({ card_id: 'crd_invalid_400', rating: 2, duration_ms: 800 });
      enqueueOfflineReview({ card_id: 'crd_valid_ok', rating: 4, duration_ms: 1500 });

      const submitted: string[] = [];
      const firstFlush = await flushOfflineReviewQueue(async (item) => {
        if (item.card_id === 'crd_deleted_404') {
          throw new ApiHttpError('Card not found', 404, 'NOT_FOUND');
        }
        if (item.card_id === 'crd_invalid_400') {
          throw new ApiHttpError('Validation failed', 400, 'VALIDATION_ERROR');
        }
        submitted.push(item.card_id);
      });

      assert.equal(firstFlush.synced, 1);
      assert.equal(firstFlush.dropped, 2);
      assert.equal(firstFlush.remaining, 0);
      assert.deepEqual(
        firstFlush.droppedItems.map((d) => ({ card: d.item.card_id, status: d.status })),
        [
          { card: 'crd_deleted_404', status: 404 },
          { card: 'crd_invalid_400', status: 400 },
        ],
      );
      assert.deepEqual(submitted, ['crd_valid_ok']);
      assert.equal(readOfflineReviewQueue().length, 0);
      assert.deepEqual(dispatched[dispatched.length - 1], {
        type: CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED,
        detail: 0,
      });

      // Auth expiry (401/403) and transient errors (408, 429, 503, network TypeError) must halt & retain all queued items
      for (const retryErr of [
        new ApiHttpError('Unauthorized', 401, 'UNAUTHORIZED'),
        new ApiHttpError('Forbidden', 403, 'FORBIDDEN'),
        new ApiHttpError('Timeout', 408),
        new ApiHttpError('Rate limited', 429, 'RATE_LIMITED'),
        new ApiHttpError('Service unavailable', 503),
        new TypeError('Failed to fetch'),
      ]) {
        fakeStorage.clear();
        enqueueOfflineReview({ card_id: 'crd_retry_1', rating: 3, duration_ms: 1000 });
        enqueueOfflineReview({ card_id: 'crd_retry_2', rating: 3, duration_ms: 1000 });
        const res = await flushOfflineReviewQueue(async () => {
          throw retryErr;
        });
        assert.equal(res.synced, 0);
        assert.equal(res.dropped, 0);
        assert.equal(res.remaining, 2);
        assert.deepEqual(
          readOfflineReviewQueue().map((q) => q.card_id),
          ['crd_retry_1', 'crd_retry_2'],
        );
      }
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('StoreContext.dataRevision() 在删除非最新主题或删除摘录时可靠变化', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        const olderTs = 1_700_000_000_000;
        const newerTs = olderTs + 60_000;
        ctx.execRun(
          `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at)
           VALUES ('top_old', 10, 'Older Topic', 'Body A', ?, ?, ?)`,
          olderTs,
          olderTs,
          olderTs,
        );
        ctx.execRun(
          `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at)
           VALUES ('top_new', 11, 'Newer Topic', 'Body B', ?, ?, ?)`,
          newerTs,
          newerTs,
          newerTs,
        );

        const revBeforeDeleteTopic = ctx.dataRevision();
        // Delete older (non-latest) topic: MAX(updated_at) stays newerTs, COUNT(*) must bump revision!
        ctx.execRun('DELETE FROM topics WHERE id = ?', 'top_old');
        const revAfterDeleteTopic = ctx.dataRevision();
        assert.notEqual(
          revAfterDeleteTopic,
          revBeforeDeleteTopic,
          '删除非最新主题后 dataRevision() 必须变化',
        );

        ctx.execRun(
          `INSERT INTO extracts (id, numeric_source_id, topic_id, text, created_at)
           VALUES ('ext_1', 1, 'top_new', 'Extract sample', ?)`,
          newerTs,
        );
        const revWithExtract = ctx.dataRevision();
        ctx.execRun('DELETE FROM extracts WHERE id = ?', 'ext_1');
        const revAfterDeleteExtract = ctx.dataRevision();
        assert.notEqual(
          revAfterDeleteExtract,
          revWithExtract,
          '删除摘录后 dataRevision() 必须变化',
        );
      } finally {
        await ctx.close();
      }
    }, 'lectio-data-rev-');
  });

  it('RwkvSidecarAdapter 在 RPC 超时后自动回收卡死子进程并标记 needsHydration', async () => {
    const prevQuiet = process.env.SYMBIOTE_QUIET_LOGS;
    process.env.SYMBIOTE_QUIET_LOGS = '1';
    const adapter = new RwkvSidecarAdapter();
    const hungChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000);'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    try {
      const internal = adapter as unknown as {
        proc: typeof hungChild | null;
        childGen: number;
      };
      internal.proc = hungChild;
      internal.childGen = 1;
      assert.equal(adapter.isAlive, true);

      await assert.rejects(
        () => adapter.rpc('ping', {}, 60, { skipHydration: true }),
        (err: unknown) => err instanceof EngineError && /超时/.test(err.message),
      );

      assert.equal(adapter.isAlive, false, '超时后应终止卡死子进程');
      assert.equal(adapter.needsHydration, true, '超时回收后应标记 needsHydration 触发后续重建');
      assert.ok(hungChild.exitCode !== null || hungChild.killed, '卡死子进程应已收到终止信号');
    } finally {
      if (hungChild.exitCode === null && !hungChild.killed) {
        hungChild.kill('SIGKILL');
      }
      await adapter.stop();
      if (prevQuiet === undefined) delete process.env.SYMBIOTE_QUIET_LOGS;
      else process.env.SYMBIOTE_QUIET_LOGS = prevQuiet;
    }
  });

  it('SQLite PRAGMAs、高杠杆覆盖索引与外部内容 FTS5 在中英文检索与增删改后均准确一致', async () => {
    await withTempStore(async (store) => {
      const journalMode = (store.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
      const syncMode = (store.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
      const tempStore = (store.db.prepare('PRAGMA temp_store').get() as { temp_store: number }).temp_store;
      const busyTimeout = (store.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
      const cacheSize = (store.db.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size;
      const userVersion = (store.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

      assert.equal(journalMode.toLowerCase(), 'wal');
      assert.equal(Number(syncMode), 1);
      assert.equal(Number(tempStore), 2);
      assert.ok(Number(busyTimeout) >= 5000);
      assert.equal(Number(cacheSize), -64000);
      assert.equal(Number(userVersion), SCHEMA_VERSION);

      const indexes = new Set(
        (
          store.db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
            .all() as Array<{ name: string }>
        ).map((r) => r.name),
      );
      for (const expectedIdx of [
        'idx_cards_topic_due_suspended',
        'idx_cards_suspended_due',
        'idx_review_log_card_reviewed',
        'idx_extracts_topic_status_created',
        'idx_extracts_active_created',
        'idx_topics_status_parent_order',
        'idx_topics_list_order',
        'idx_topics_search_rank',
      ]) {
        assert.ok(indexes.has(expectedIdx), `缺少覆盖索引 ${expectedIdx}`);
      }

      const topic = store.createTopic({
        title: '神经可塑性与 Active Externalism',
        body: '海马体通过间隔重复巩固记忆，AI 辅助工作流与 FSRS stability 协同增效。',
        priority: 85,
      });
      const note = await store.createNote({
        title: '海马体检索笔记',
        body: 'Cognitive offloading and spaced repetition boost long-term retention.',
      });
      const cardRes = await store.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: 'What is Active Externalism in 神经可塑性?',
        back: '外置认知脚手架与 spaced repetition 协作机制',
      });
      const cardId = cardRes.cards[0]!.id;

      // 3+ char CJK (FTS5 trigram)
      assert.ok(store.searchAll('神经可塑性').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('神经可塑性').cards.some((c) => c.id === cardId));
      assert.ok(store.searchAll('海马体').notes.some((n) => n.id === note.note.id));
      // 2-char CJK (index-ordered short query)
      assert.ok(store.searchAll('可塑').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('间隔').topics.some((t) => t.id === topic.id));
      // English case-insensitive & multi-word non-adjacent AND query & 2-char English
      assert.ok(store.searchAll('externalism').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('Active stability').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('spaced retention').notes.some((n) => n.id === note.note.id));
      assert.ok(store.searchAll('AI').topics.some((t) => t.id === topic.id));

      // Metadata-only update preserves FTS5 index
      store.updateTopic(topic.id, { priority: 92 });
      assert.ok(store.searchAll('神经可塑性').topics.some((t) => t.id === topic.id));

      // Content update synchronizes external-content FTS5 triggers cleanly
      store.updateTopic(topic.id, {
        title: '突触修剪 Synaptic Pruning',
        body: '全新正文：睡眠纺锤波促进记忆整合。',
      });
      assert.ok(!store.searchAll('神经可塑性').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('睡眠纺锤波').topics.some((t) => t.id === topic.id));
      assert.ok(store.searchAll('Synaptic').topics.some((t) => t.id === topic.id));

      // Delete removes from FTS5 index
      store.deleteTopic(topic.id);
      assert.ok(!store.searchAll('睡眠纺锤波').topics.some((t) => t.id === topic.id));
    });
  });

  it('writeFileAtomic 原子写入与失败回滚不残留临时文件', async () => {
    await withTempDir((dir) => {
      const nested = path.join(dir, 'nested', 'state.json');
      writeFileAtomic(nested, JSON.stringify({ v: 1 }));
      assert.equal(fs.readFileSync(nested, 'utf8'), '{"v":1}');

      // Atomic overwrite replaces cleanly without leaving .tmp.* siblings
      writeFileAtomic(nested, Buffer.from('{"v":2,"ok":true}', 'utf8'));
      assert.equal(fs.readFileSync(nested, 'utf8'), '{"v":2,"ok":true}');
      const siblingsAfterSuccess = fs.readdirSync(path.dirname(nested));
      assert.deepEqual(siblingsAfterSuccess, ['state.json']);

      // Failure when target is an existing directory cleans up temp file and leaves dir intact
      const dirTarget = path.join(dir, 'as-dir');
      fs.mkdirSync(dirTarget);
      assert.throws(() => writeFileAtomic(dirTarget, 'should fail'));
      const rootEntries = fs.readdirSync(dir);
      assert.ok(
        !rootEntries.some((name) => name.includes('.tmp.')),
        `失败后不应残留临时文件: ${rootEntries.join(', ')}`,
      );
      assert.equal(fs.statSync(dirTarget).isDirectory(), true);
    }, 'lectio-atomic-write-');
  });

  it('GET /api/snapshot 与 GET /api/cards 支持 ETag 304 Not Modified 且在写入后立即失效', async () => {
    await withTempStore(async (store) => {
      await store.switchEngine('fsrs-6');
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
        // 1. /api/snapshot 200 -> ETag -> 304 (0 bytes)
        const snap1 = await fetch(`${baseUrl}/api/snapshot`);
        assert.equal(snap1.status, 200);
        const etag1 = snap1.headers.get('etag');
        assert.ok(etag1 && etag1.startsWith('W/"'), `应返回弱 ETag: ${etag1}`);
        assert.equal(snap1.headers.get('cache-control'), 'private, no-cache');
        const snap1Json = (await snap1.json()) as { ok: boolean; data: { topics: unknown[] } };
        assert.equal(snap1Json.ok, true);

        const snap304 = await fetch(`${baseUrl}/api/snapshot`, {
          headers: { 'If-None-Match': etag1 },
        });
        assert.equal(snap304.status, 304);
        assert.equal(snap304.headers.get('etag'), etag1);
        assert.equal((await snap304.text()).length, 0);

        // 2. /api/cards 200 -> ETag -> 304 (0 bytes)
        const cards1 = await fetch(`${baseUrl}/api/cards`);
        assert.equal(cards1.status, 200);
        const cardsEtag = cards1.headers.get('etag');
        assert.ok(cardsEtag && cardsEtag.startsWith('W/"'));
        await cards1.json();

        const cards304 = await fetch(`${baseUrl}/api/cards`, {
          headers: { 'If-None-Match': cardsEtag },
        });
        assert.equal(cards304.status, 304);
        assert.equal((await cards304.text()).length, 0);

        // 3. Mutation invalidates ETag immediately
        const createRes = await fetch(`${baseUrl}/api/topics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'ETag Invalidation Probe', body: 'Fresh body' }),
        });
        assert.equal(createRes.status, 201);

        const snapAfterMut = await fetch(`${baseUrl}/api/snapshot`, {
          headers: { 'If-None-Match': etag1 },
        });
        assert.equal(snapAfterMut.status, 200);
        const etag2 = snapAfterMut.headers.get('etag');
        assert.ok(etag2 && etag2 !== etag1, '写入后 ETag 必须变更');
        const snap2Json = (await snapAfterMut.json()) as {
          ok: boolean;
          data: { topics: Array<{ title: string }> };
        };
        assert.ok(snap2Json.data.topics.some((t) => t.title === 'ETag Invalidation Probe'));

        // 4. Client request() seamlessly reuses ETag cache on 304
        clearHttpEtagCache();
        const clientSnap1 = await request<{ topics: Array<{ title: string }> }>(
          `${baseUrl}/api/snapshot?include_bodies=0`,
        );
        const clientSnap2 = await request<{ topics: Array<{ title: string }> }>(
          `${baseUrl}/api/snapshot?include_bodies=0`,
        );
        assert.equal(clientSnap2.topics.length, clientSnap1.topics.length);
      } finally {
        clearHttpEtagCache();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it('src/api/http.ts 对幂等 GET 的 503/网络错误自动退避重试，绝不重试 POST/PATCH/DELETE 或 404/400', async () => {
    const origFetch = globalThis.fetch;
    clearHttpEtagCache();

    try {
      // 1. GET retries twice on 503 and succeeds on 3rd attempt (with timeout signal attached)
      let get503Calls = 0;
      let sawSignal = false;
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        get503Calls += 1;
        if (init?.signal) sawSignal = true;
        if (get503Calls < 3) {
          return new Response(JSON.stringify({ ok: false, error: 'Service Unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true, data: { recovered: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const recovered = await request<{ recovered: boolean }>('/api/test-retry-503');
      assert.deepEqual(recovered, { recovered: true });
      assert.equal(get503Calls, 3, 'GET 遇到 503 应最多重试 2 次（共 3 次）');
      assert.equal(sawSignal, true, '应默认挂载超时 AbortSignal');

      // 2. GET retries transient network TypeError and recovers
      let netErrCalls = 0;
      globalThis.fetch = (async () => {
        netErrCalls += 1;
        if (netErrCalls === 1) throw new TypeError('fetch failed: ECONNRESET');
        return new Response(JSON.stringify({ ok: true, data: { ok: 1 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      assert.deepEqual(await request<{ ok: number }>('/api/test-retry-net'), { ok: 1 });
      assert.equal(netErrCalls, 2);

      // 3. GET NEVER retries 404 or 400
      for (const status of [400, 404]) {
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return new Response(JSON.stringify({ ok: false, error: `Status ${status}` }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          });
        }) as typeof fetch;
        await assert.rejects(
          () => request(`/api/test-no-retry-${status}`),
          (err: unknown) => err instanceof ApiHttpError && err.status === status,
        );
        assert.equal(calls, 1, `GET 遇到 ${status} 绝对不应重试`);
      }

      // 4. Mutating POST / PATCH / DELETE NEVER retry even on 503
      for (const [label, fn] of [
        ['POST', () => postJson('/api/test-post-503', { x: 1 })],
        ['PATCH', () => patchJson('/api/test-patch-503', { x: 1 })],
        ['DELETE', () => deleteRequest('/api/test-delete-503')],
      ] as const) {
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return new Response(JSON.stringify({ ok: false, error: 'Upstream 503' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }) as typeof fetch;
        await assert.rejects(
          () => fn(),
          (err: unknown) => err instanceof ApiHttpError && err.status === 503,
        );
        assert.equal(calls, 1, `${label} 变更请求遇到 503 绝对不能自动重试`);
      }

      // 5. Caller-aborted AbortSignal on GET stops immediately without retrying
      let abortedCalls = 0;
      const ac = new AbortController();
      ac.abort();
      globalThis.fetch = (async () => {
        abortedCalls += 1;
        return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
      }) as typeof fetch;
      await assert.rejects(() => request('/api/test-aborted', { signal: ac.signal }));
      assert.equal(abortedCalls, 0, '调用方已取消的请求不应发出也不应重试');
    } finally {
      clearHttpEtagCache();
      globalThis.fetch = origFetch;
    }
  });

  it('offlineReviewQueue 并发 flush 单飞防重放，且 flush 期间新入队复习不会被覆盖丢失', async () => {
    const storeMap = new Map<string, string>();
    const fakeStorage = {
      get length() {
        return storeMap.size;
      },
      key(i: number) {
        return Array.from(storeMap.keys())[i] ?? null;
      },
      getItem(k: string) {
        return storeMap.has(k) ? storeMap.get(k)! : null;
      },
      setItem(k: string, v: string) {
        storeMap.set(k, v);
      },
      removeItem(k: string) {
        storeMap.delete(k);
      },
      clear() {
        storeMap.clear();
      },
    };
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: fakeStorage,
      dispatchEvent() {
        return true;
      },
    };

    try {
      enqueueOfflineReview({ card_id: 'crd_sf_1', rating: 3, duration_ms: 900 });
      enqueueOfflineReview({ card_id: 'crd_sf_2', rating: 4, duration_ms: 1100 });

      let releaseFirst: () => void = () => {};
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let unlockFirst: () => void = () => {};
      const waitFirst = new Promise<void>((resolve) => {
        unlockFirst = resolve;
      });

      const submitted: string[] = [];
      const submitFn = async (item: { card_id: string }) => {
        submitted.push(item.card_id);
        if (item.card_id === 'crd_sf_1') {
          releaseFirst();
          await waitFirst;
        }
      };

      const p1 = flushOfflineReviewQueue(submitFn);
      await firstStarted;
      const p2 = flushOfflineReviewQueue(submitFn);
      const p3 = flushOfflineReviewQueue(submitFn);

      enqueueOfflineReview({ card_id: 'crd_midflight_3', rating: 2, duration_ms: 700 });
      unlockFirst();

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      assert.deepEqual(submitted, ['crd_sf_1', 'crd_sf_2']);
      assert.equal(r1.synced, 2);
      assert.equal(r2.synced, 2);
      assert.equal(r3.synced, 2);
      assert.equal(r1.remaining, 1);
      assert.deepEqual(
        readOfflineReviewQueue().map((q) => q.card_id),
        ['crd_midflight_3'],
      );

      const secondFlush = await flushOfflineReviewQueue(async (item) => {
        submitted.push(item.card_id);
      });
      assert.equal(secondFlush.synced, 1);
      assert.equal(secondFlush.remaining, 0);
      assert.deepEqual(submitted, ['crd_sf_1', 'crd_sf_2', 'crd_midflight_3']);
      assert.equal(readOfflineReviewQueue().length, 0);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('localVaultStore persistWorkspaceSnapshotFromLive 与 buildFallbackWorkspaceSnapshot 正确往返并拒绝畸形/空快照', async () => {
    await clearLocalVault();
    try {
      assert.equal(buildFallbackWorkspaceSnapshot(null), null);
      assert.equal(
        buildFallbackWorkspaceSnapshot({
          version: 1,
          saved_at: 1_700_000_000_000,
          topics: [],
          cards: [],
          notes: [],
          whiteboards: [],
          outliner_blocks: [],
        }),
        null,
      );
      assert.equal(
        buildFallbackWorkspaceSnapshot({
          version: 1,
          saved_at: 1_700_000_000_000,
          topics: [null, { bad: true }],
          cards: ['not-an-object'],
          notes: [{ id: '' }],
          whiteboards: [],
          outliner_blocks: [],
        } as LocalWorkspaceSnapshot),
        null,
      );
      assert.equal(
        buildFallbackWorkspaceSnapshot({
          version: 2,
          saved_at: 1_700_000_000_000,
          topics: [{ id: 'top_1' }],
          cards: [],
          notes: [],
          whiteboards: [],
          outliner_blocks: [],
        } as unknown as LocalWorkspaceSnapshot),
        null,
      );

      const liveSnap = {
        topics: [
          { id: 'top_live_1', title: 'Offline Doc', is_folder: 0, status: 'open' },
          { id: 'top_live_folder', title: 'Folder', is_folder: 1, status: 'open' },
        ],
        cards: [{ id: 'crd_live_1', front: 'Q', back: 'A' }],
        notes: [{ id: 'note_live_1', title: 'Note 1', body: 'Body' }],
      } as unknown as Parameters<typeof persistWorkspaceSnapshotFromLive>[0];

      await persistWorkspaceSnapshotFromLive(liveSnap);
      const cached = await loadWorkspaceSnapshot();
      assert.ok(cached !== null);
      const fallback = buildFallbackWorkspaceSnapshot(cached);
      assert.ok(fallback !== null);
      assert.equal(fallback.topics.length, 2);
      assert.equal(fallback.reading_queue.length, 1);
      assert.equal(fallback.reading_queue[0]!.id, 'top_live_1');
      assert.equal(fallback.cards.length, 1);
      assert.equal(fallback.cards_loaded, true);
      assert.equal(fallback.notes.length, 1);
      assert.equal(fallback.extracts.length, 0);
      assert.equal(fallback.engine.degraded, true);
      assert.equal(fallback.stream.stream_queue.length, 0);
      assert.equal(fallback.telemetry.total_topics_count, 2);
      assert.equal(fallback.telemetry.total_cards_count, 1);

      await persistWorkspaceSnapshotFromLive({
        topics: [{ id: 'top_live_1', title: 'Offline Doc Updated', is_folder: 0, status: 'open' }],
        cards: [],
        cards_loaded: false,
        notes: [{ id: 'note_live_1', title: 'Note 1', body: 'Body' }],
      } as unknown as Parameters<typeof persistWorkspaceSnapshotFromLive>[0]);
      const partialFallback = buildFallbackWorkspaceSnapshot(await loadWorkspaceSnapshot());
      assert.ok(partialFallback !== null);
      assert.equal(partialFallback.topics.length, 1);
      assert.equal(partialFallback.cards.length, 1);
      assert.equal(partialFallback.cards_loaded, true);
    } finally {
      await clearLocalVault();
    }
  });
});
