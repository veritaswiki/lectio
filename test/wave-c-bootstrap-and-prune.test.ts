import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AuthStore } from '../server/auth/authStore.ts';
import { StorePool } from '../server/auth/storePool.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import type { BootstrapPayload } from '../shared/types.ts';
import { formatWhiteboardPreview } from '../src/features/whiteboard/whiteboardTypes.ts';
import { withTempDir } from './helpers.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const srv = http.createServer(async (req, res) => {
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

describe('Wave C GET /api/bootstrap single-roundtrip hydration', () => {
  it('hydrates local mode in one call with inline active body, extracts, fonts, and weak ETag 304', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      await store.init();
      try {
        await withServer(createApiHandler(store), async (baseUrl) => {
          const res1 = await fetch(`${baseUrl}/api/bootstrap?horizon_sec=0&include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200`);
          assert.equal(res1.status, 200);
          const etag = res1.headers.get('etag');
          assert.ok(etag && etag.startsWith('W/"'));
          const body1 = (await res1.json()) as { ok: boolean; data: BootstrapPayload };
          assert.equal(body1.ok, true);
          assert.equal(body1.data.auth.auth_mode, 'off');
          assert.equal(body1.data.auth.authenticated, true);
          assert.ok(Array.isArray(body1.data.custom_fonts));
          assert.ok(body1.data.active_topic_id);
          const activeTopic = body1.data.snapshot.topics.find((t) => t.id === body1.data.active_topic_id);
          assert.ok(activeTopic);
          assert.equal(activeTopic.body_loaded, true);
          assert.ok(activeTopic.body.length > 0);
          const otherDoc = body1.data.snapshot.topics.find((t) => !t.is_folder && t.id !== body1.data.active_topic_id);
          assert.ok(otherDoc);
          assert.equal(otherDoc.body_loaded, false);
          assert.deepEqual(
            body1.data.active_topic_extracts.map((e) => e.id),
            store.listExtracts(body1.data.active_topic_id).map((e) => e.id),
          );

          const res304 = await fetch(`${baseUrl}/api/bootstrap?horizon_sec=0&include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200`, {
            headers: { 'If-None-Match': etag },
          });
          assert.equal(res304.status, 304);
          assert.equal(await res304.text(), '');

          const woff2Stub = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
          const uploaded = store.uploadFont(woff2Stub, 'test-serif.woff2', 'Test Serif');
          const resAfterFont = await fetch(`${baseUrl}/api/bootstrap?horizon_sec=0&include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200`, {
            headers: { 'If-None-Match': etag },
          });
          assert.equal(resAfterFont.status, 200);
          assert.notEqual(resAfterFont.headers.get('etag'), etag);
          const bodyAfterFont = (await resAfterFont.json()) as { ok: boolean; data: BootstrapPayload };
          assert.ok(bodyAfterFont.data.custom_fonts.some((f) => f.id === uploaded.id));
        });
      } finally {
        await store.close();
      }
    });
  });

  it('serves hosted guest bootstrap with zero DB writes/tenant creation and keeps protected routes 401', async () => {
    // pack3-l1-allow: await-in-loop (sequential mode isolation verification)
    for (const authMode of ['open', 'invite'] as const) {
      await withTempDir(async (dir) => {
        const authStore = new AuthStore(dir);
        const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
        let poolCalls = 0;
        const origGetForUser = storePool.getForUser.bind(storePool);
        storePool.getForUser = async (user) => {
          poolCalls += 1;
          return origGetForUser(user);
        };
        try {
          await withServer(
            createMultiUserApiHandler({ authStore, storePool, authMode, rwkvPolicy: 'disabled' }),
            async (baseUrl) => {
              const guestRes = await fetch(`${baseUrl}/api/bootstrap`);
              assert.equal(guestRes.status, 200);
              const parsed = (await guestRes.json()) as { ok: boolean; data: BootstrapPayload };
              assert.equal(parsed.ok, true);
              assert.equal(parsed.data.auth.auth_mode, authMode);
              assert.equal(parsed.data.auth.authenticated, false);
              assert.equal(parsed.data.auth.user, null);
              assert.deepEqual(parsed.data.custom_fonts, []);
              assert.deepEqual(parsed.data.active_topic_extracts, []);
              assert.ok(parsed.data.active_topic_id);
              assert.ok(parsed.data.snapshot.topics.length > 0);
              assert.equal(poolCalls, 0);
              assert.equal(fs.existsSync(path.join(dir, 'users')), false);

              // pack3-l1-allow: await-in-loop (sequential fail-closed 401 assertions)
              for (const route of ['/api/snapshot', '/api/fonts', '/api/extracts', '/api/cards', '/api/auth/usage']) {
                const denied = await fetch(`${baseUrl}${route}`);
                assert.equal(denied.status, 401, `${authMode} unauthenticated ${route} must be 401`);
              }
              assert.equal(poolCalls, 0);
            },
          );
        } finally {
          await storePool.closeAll();
          authStore.close();
        }
      });
    }
  });

  it('serves hosted authenticated bootstrap with snapshot, fonts, active extracts, and ETag 304', async () => {
    await withTempDir(async (dir) => {
      const authStore = new AuthStore(dir);
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      try {
        await withServer(
          createMultiUserApiHandler({ authStore, storePool, authMode: 'open', rwkvPolicy: 'disabled' }),
          async (baseUrl) => {
            const regRes = await fetch(`${baseUrl}/api/auth/register`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username: 'wave_c_user', password: 'WaveCPass!2026' }),
            });
            assert.equal(regRes.status, 201);
            const setCookie = regRes.headers.get('set-cookie') ?? '';
            const cookie = setCookie.split(';')[0] ?? '';
            assert.ok(cookie.includes('lectio_sid='));

            const boot1 = await fetch(`${baseUrl}/api/bootstrap?horizon_sec=0&include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200`, {
              headers: { Cookie: cookie },
            });
            assert.equal(boot1.status, 200);
            const etag = boot1.headers.get('etag');
            assert.ok(etag && etag.startsWith('W/"'));
            const parsed = (await boot1.json()) as { ok: boolean; data: BootstrapPayload };
            assert.equal(parsed.data.auth.authenticated, true);
            assert.equal(parsed.data.auth.user?.username, 'wave_c_user');
            assert.ok(parsed.data.active_topic_id);
            const active = parsed.data.snapshot.topics.find((t) => t.id === parsed.data.active_topic_id);
            assert.ok(active && active.body_loaded === true && active.body.length > 0);
            assert.ok(Array.isArray(parsed.data.custom_fonts));
            assert.ok(Array.isArray(parsed.data.active_topic_extracts));

            const boot304 = await fetch(`${baseUrl}/api/bootstrap?horizon_sec=0&include_bodies=0&compact_stream=1&include_cards=0&include_extracts=0&reading_queue_limit=200`, {
              headers: { Cookie: cookie, 'If-None-Match': etag },
            });
            assert.equal(boot304.status, 304);
          },
        );
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    });
  });
});

describe('Wave C whiteboard markdown preview & safe pruning hygiene', () => {
  it('strips raw markdown and wiki tokens in read-only whiteboard previews', () => {
    const raw = [
      '## Core Principle',
      'Use **active recall** and *spaced repetition* with `FSRS-6`.',
      'Link to [[Incremental Reading|IR Method]] and [[Memory Consolidation]].',
      'Cloze {{c1::retrieval practice::hint}} beats [rereading](https://example.com).',
    ].join('\n');
    const clean = formatWhiteboardPreview(raw);
    assert.equal(clean.includes('##'), false);
    assert.equal(clean.includes('**'), false);
    assert.equal(clean.includes('`'), false);
    assert.equal(clean.includes('[['), false);
    assert.equal(clean.includes('{{c1::'), false);
    assert.ok(clean.includes('Core Principle'));
    assert.ok(clean.includes('active recall'));
    assert.ok(clean.includes('spaced repetition'));
    assert.ok(clean.includes('FSRS-6'));
    assert.ok(clean.includes('IR Method'));
    assert.ok(clean.includes('Memory Consolidation'));
    assert.ok(clean.includes('retrieval practice'));
    assert.ok(clean.includes('rereading'));
  });

  it('keeps deleted legacy benchmark scripts and dead shared barrels absent', () => {
    for (const rel of [
      'scripts/bench-100x.ts',
      'scripts/lib/x100-fixture.ts',
      'scripts/bench-browser-100x.mjs',
      'shared/index.ts',
      'shared/concepts.ts',
      'shared/stream.ts',
    ]) {
      assert.equal(fs.existsSync(path.join(ROOT_DIR, rel)), false, `${rel} must stay pruned`);
    }
  });
});
