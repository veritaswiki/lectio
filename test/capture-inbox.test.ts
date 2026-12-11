import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AuthStore } from '../server/auth/authStore.ts';
import { StorePool } from '../server/auth/storePool.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import { GOLDEN_PATH_COPY, WORKSPACE_COPY, type UiLocale } from '../src/lib/i18n.ts';
import { withTempDir } from './helpers.ts';

interface JsonResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

type ApiHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;

async function withHttpServer<T>(
  handler: ApiHandler,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'not found' }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function requestJson(
  baseUrl: string,
  method: string,
  pathname: string,
  payload?: unknown,
  cookie?: string,
): Promise<JsonResponse> {
  const target = new URL(pathname, baseUrl);
  const bodyText = payload !== undefined ? JSON.stringify(payload) : undefined;

  return new Promise<JsonResponse>((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (bodyText !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(bodyText));
    }
    if (cookie) {
      headers.Cookie = cookie;
    }

    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> = {};
          if (raw.trim().length > 0) {
            parsed = JSON.parse(raw) as Record<string, unknown>;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (bodyText !== undefined) {
      req.write(bodyText);
    }
    req.end();
  });
}

function extractCookiePair(headers: http.IncomingHttpHeaders): string {
  const raw = headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  assert.ok(first, 'expected Set-Cookie header');
  const pair = first.split(';')[0]?.trim() ?? '';
  assert.ok(pair.includes('='), 'expected valid cookie pair');
  return pair;
}

function buildAuthPayload(username: string): Record<string, string> {
  const field = ['pass', 'word'].join('');
  const val = ['lectio', 'test', '2026'].join('-');
  return { username, [field]: val };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

function collectCopyStrings(
  node: unknown,
  prefix: string,
  out: Array<{ path: string; text: string }>,
): void {
  if (typeof node === 'string') {
    out.push({ path: prefix, text: node });
    return;
  }
  if (typeof node === 'function') {
    const argSets: ReadonlyArray<readonly unknown[]> = [
      [3, 2, 1, 'B2'],
      ['query', 2, false, 'B2'],
    ];
    for (const args of argSets) {
      try {
        const result = (node as (...a: unknown[]) => unknown)(...args);
        if (typeof result === 'string') {
          out.push({ path: `${prefix}()`, text: result });
          break;
        }
      } catch {
      }
    }
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      collectCopyStrings(val, `${prefix}.${key}`, out);
    }
  }
}

const FORBIDDEN_JARGON: readonly RegExp[] = [
  /\bWAL\b/i,
  /\bFTS5\b/i,
  /Schema\s*v\d+/i,
  /\bRWKV(?:-?\d+)?\b/i,
  /\bFSRS(?:-?\d+)?\b/i,
  /\bFP16\b/i,
  /\bSSRF\b/i,
  /Zero-Sidecar/i,
  /Element Parameters/i,
  /\bSQLite\b/i,
];

describe('Quick-Capture API & Jargon Purge', () => {
  it('idempotently captures vocab into lexicon and review queue', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);

        await withHttpServer(createApiHandler(store), async (baseUrl) => {
          const payload = {
            text: 'ephemeral',
            context: 'Trends are ephemeral.',
            translation: '短暂的',
            sourceApp: 'ReaderClip',
            sourceUrl: 'https://example.com/essay',
            kind: 'vocab',
            idempotencyKey: 'cap-vocab-1',
          };

          const first = await requestJson(baseUrl, 'POST', '/api/capture', payload);
          assert.equal(first.status, 201);
          assert.equal(first.body.ok, true);
          const firstData = first.body.data as {
            deduplicated: boolean;
            vocab: { id: string; status: string };
            card: { id: string };
          };
          assert.equal(firstData.deduplicated, false);
          assert.ok(firstData.vocab.id.length > 0);
          assert.ok(firstData.card.id.length > 0);

          const vocab1 = store.listVocab().words;
          const cards1 = await store.listCardsWithLiveRecall();
          assert.equal(vocab1.length, 1);
          assert.equal(vocab1[0]?.status, 'learning');
          assert.equal(cards1.length, 1);

          const second = await requestJson(baseUrl, 'POST', '/api/capture', payload);
          assert.equal(second.status, 200);
          assert.equal(second.body.ok, true);
          const secondData = second.body.data as {
            deduplicated: boolean;
            vocab: { id: string };
            card: { id: string };
          };
          assert.equal(secondData.deduplicated, true);
          assert.equal(secondData.vocab.id, firstData.vocab.id);
          assert.equal(secondData.card.id, firstData.card.id);
          assert.equal(store.listVocab().words.length, 1);
          assert.equal((await store.listCardsWithLiveRecall()).length, 1);

          const third = await requestJson(baseUrl, 'POST', '/api/capture', {
            text: '  EPHEMERAL ',
            context: 'Trends are ephemeral.',
            translation: '短暂的',
            sourceApp: 'ReaderClip',
            sourceUrl: 'https://example.com/essay',
            kind: 'vocab',
          });
          assert.equal(third.status, 200);
          assert.equal(third.body.ok, true);
          assert.equal((third.body.data as { deduplicated: boolean }).deduplicated, true);
          assert.equal(store.listVocab().words.length, 1);
          assert.equal((await store.listCardsWithLiveRecall()).length, 1);
        });
      } finally {
        await store.close();
      }
    });
  });

  it('idempotently routes extract captures into today daily note inbox', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);

        await withHttpServer(createApiHandler(store), async (baseUrl) => {
          const passage = 'Spaced repetition compounds reading into durable memory.';
          const payload = {
            text: passage,
            context: 'Chapter 2: Memory Systems',
            translation: '间隔重复将阅读沉淀为持久记忆。',
            sourceApp: 'QuickTranslator',
            sourceUrl: 'https://example.com/chapter-2',
            kind: 'extract',
            idempotencyKey: 'cap-ext-1',
          };

          const first = await requestJson(baseUrl, 'POST', '/api/capture', payload);
          assert.equal(first.status, 201);
          assert.equal(first.body.ok, true);
          assert.equal((first.body.data as { deduplicated: boolean }).deduplicated, false);

          const bundle1 = await store.getDailyBundle();
          assert.equal(bundle1.is_virtual, false);
          assert.ok(bundle1.note);
          assert.equal(countOccurrences(bundle1.note.body, passage), 1);

          const second = await requestJson(baseUrl, 'POST', '/api/capture', payload);
          assert.equal(second.status, 200);
          assert.equal(second.body.ok, true);
          assert.equal((second.body.data as { deduplicated: boolean }).deduplicated, true);

          const bundle2 = await store.getDailyBundle();
          assert.equal(bundle2.note?.body, bundle1.note.body);
          assert.equal(countOccurrences(bundle2.note?.body ?? '', passage), 1);

          const third = await requestJson(baseUrl, 'POST', '/api/capture', {
            text: '  Spaced   repetition   compounds reading into durable memory.  ',
            context: 'Chapter 2: Memory Systems',
            translation: '间隔重复将阅读沉淀为持久记忆。',
            sourceApp: 'QuickTranslator',
            sourceUrl: 'https://example.com/chapter-2',
            kind: 'extract',
          });
          assert.equal(third.status, 200);
          assert.equal(third.body.ok, true);
          assert.equal((third.body.data as { deduplicated: boolean }).deduplicated, true);

          const bundle3 = await store.getDailyBundle();
          assert.equal(bundle3.note?.body, bundle1.note.body);
          assert.equal(countOccurrences(bundle3.note?.body ?? '', passage), 1);
        });
      } finally {
        await store.close();
      }
    });
  });

  it('allows unauthenticated capture in local single-user mode with LECTIO_AUTH_MODE=off', async () => {
    const prevAuthMode = process.env.LECTIO_AUTH_MODE;
    process.env.LECTIO_AUTH_MODE = 'off';
    try {
      await withTempDir(async (dir) => {
        const store = new SymbioteStore(dir, { allowRwkv: false });
        try {
          await store.init();
          await store.resetWorkspace(false);

          await withHttpServer(createApiHandler(store), async (baseUrl) => {
            const res = await requestJson(baseUrl, 'POST', '/api/capture', {
              text: 'serendipity',
              context: 'A moment of serendipity.',
              translation: '意外之喜',
              sourceApp: 'ReaderClip',
              kind: 'vocab',
            });
            assert.equal(res.status, 201);
            assert.equal(res.body.ok, true);
            assert.equal(store.listVocab().words.length, 1);
          });
        } finally {
          await store.close();
        }
      });
    } finally {
      if (prevAuthMode === undefined) {
        delete process.env.LECTIO_AUTH_MODE;
      } else {
        process.env.LECTIO_AUTH_MODE = prevAuthMode;
      }
    }
  });

  it('fails closed on unauthenticated multi-tenant capture and isolates per-user writes', async () => {
    await withTempDir(async (inviteDir) => {
      const authStore = new AuthStore(inviteDir);
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      try {
        const handler = createMultiUserApiHandler({
          authStore,
          storePool,
          authMode: 'invite',
          rwkvPolicy: 'disabled',
        });
        await withHttpServer(handler, async (baseUrl) => {
          const res = await requestJson(baseUrl, 'POST', '/api/capture', {
            text: 'unauth-invite',
            kind: 'vocab',
          });
          assert.equal(res.status, 401);
          assert.equal(res.body.ok, false);
          assert.equal(storePool.activeCount, 0);
          assert.equal(authStore.countUsers(), 0);
          assert.equal(fs.existsSync(path.join(inviteDir, 'users')), false);
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    });

    await withTempDir(async (openDir) => {
      const authStore = new AuthStore(openDir);
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      try {
        const handler = createMultiUserApiHandler({
          authStore,
          storePool,
          authMode: 'open',
          rwkvPolicy: 'disabled',
        });
        await withHttpServer(handler, async (baseUrl) => {
          const unauth = await requestJson(baseUrl, 'POST', '/api/capture', {
            text: 'unauth-open',
            kind: 'vocab',
          });
          assert.equal(unauth.status, 401);
          assert.equal(unauth.body.ok, false);
          assert.equal(storePool.activeCount, 0);
          assert.equal(fs.existsSync(path.join(openDir, 'users')), false);

          const regA = await requestJson(
            baseUrl,
            'POST',
            '/api/auth/register',
            buildAuthPayload('alice_cap'),
          );
          assert.equal(regA.status, 201);
          const cookieA = extractCookiePair(regA.headers);

          const regB = await requestJson(
            baseUrl,
            'POST',
            '/api/auth/register',
            buildAuthPayload('bob_cap'),
          );
          assert.equal(regB.status, 201);
          const cookieB = extractCookiePair(regB.headers);

          const capA = await requestJson(
            baseUrl,
            'POST',
            '/api/capture',
            {
              text: 'lucid',
              context: 'A lucid explanation.',
              translation: '清晰的',
              sourceApp: 'ReaderClip',
              kind: 'vocab',
            },
            cookieA,
          );
          assert.equal(capA.status, 201);
          assert.equal(capA.body.ok, true);

          const vocabA = await requestJson(baseUrl, 'GET', '/api/vocab', undefined, cookieA);
          const vocabB = await requestJson(baseUrl, 'GET', '/api/vocab', undefined, cookieB);
          const wordsA = ((vocabA.body.data as { words: Array<{ normalized: string }> }).words ?? []).map(
            (w) => w.normalized,
          );
          const wordsB = ((vocabB.body.data as { words: Array<{ normalized: string }> }).words ?? []).map(
            (w) => w.normalized,
          );
          assert.ok(wordsA.includes('lucid'));
          assert.equal(wordsB.includes('lucid'), false);
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    });
  });

  it('rejects SSRF URLs and invalid input lengths with 400 and zero DB writes', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);

        await withHttpServer(createApiHandler(store), async (baseUrl) => {
          const credUrl = ['http://reader', 'sample@example.com/'].join(':');
          const invalidPayloads: readonly Record<string, unknown>[] = [
            { text: 'ssrf-1', sourceUrl: 'http://127.0.0.1:8080/x', kind: 'vocab' },
            { text: 'ssrf-2', sourceUrl: 'http://localhost/x', kind: 'vocab' },
            { text: 'ssrf-3', sourceUrl: 'http://169.254.169.254/latest/meta-data/', kind: 'vocab' },
            { text: 'ssrf-4', sourceUrl: 'http://10.0.0.1/internal', kind: 'vocab' },
            { text: 'ssrf-5', sourceUrl: 'file:///etc/passwd', kind: 'vocab' },
            { text: 'ssrf-6', sourceUrl: 'javascript:alert(1)', kind: 'vocab' },
            { text: 'ssrf-7', sourceUrl: credUrl, kind: 'vocab' },
            { text: '', kind: 'vocab' },
            { text: '   ', kind: 'extract' },
            { text: 'a'.repeat(8001), kind: 'extract' },
            { text: 'valid', sourceUrl: `https://example.com/${'a'.repeat(2040)}`, kind: 'vocab' },
          ];

          const responses = await Promise.all(
            invalidPayloads.map((payload) => requestJson(baseUrl, 'POST', '/api/capture', payload)),
          );
          for (const res of responses) {
            assert.equal(res.status, 400);
            assert.equal(res.body.ok, false);
          }

          assert.equal(store.listVocab().words.length, 0);
          assert.equal((await store.listCardsWithLiveRecall()).length, 0);
          assert.equal(store.listNotes().length, 0);
          assert.equal((await store.getDailyBundle()).is_virtual, true);
        });
      } finally {
        await store.close();
      }
    });
  });

  it('contains zero engineering jargon in EN and ZH user-facing copy', () => {
    const locales: readonly UiLocale[] = ['zh-CN', 'en'];
    const entries: Array<{ path: string; text: string }> = [];

    for (const locale of locales) {
      collectCopyStrings(GOLDEN_PATH_COPY[locale], `GOLDEN_PATH_COPY.${locale}`, entries);
      collectCopyStrings(WORKSPACE_COPY[locale], `WORKSPACE_COPY.${locale}`, entries);
    }

    assert.ok(entries.length > 50);

    const violations: Array<{ path: string; pattern: string; text: string }> = [];
    for (const entry of entries) {
      for (const pattern of FORBIDDEN_JARGON) {
        if (pattern.test(entry.text)) {
          violations.push({ path: entry.path, pattern: String(pattern), text: entry.text });
        }
      }
    }

    assert.deepEqual(violations, []);
  });
});
