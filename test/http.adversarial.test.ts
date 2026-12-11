import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiHttpError,
  assetUrl,
  clearHttpEtagCache,
  deleteRequest,
  inflightGets,
  isOfflineDegradedError,
  patchJson,
  postJson,
  putJson,
  request,
  setUnauthorizedHandler,
  uploadBinary,
  withQuery,
} from '../src/api/http.ts';

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function getHeader(headers: HeadersInit | undefined, name: string): string | null {
  return headers ? new Headers(headers).get(name) : null;
}

function runSequential<T>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  return items.reduce<Promise<void>>(
    (chain, item, index) => chain.then(() => fn(item, index)),
    Promise.resolve(),
  );
}

async function withMockFetch(impl: FetchImpl, run: () => Promise<void>): Promise<void> {
  const originalFetch = globalThis.fetch;
  clearHttpEtagCache();
  setUnauthorizedHandler(null);
  inflightGets.clear();
  globalThis.fetch = impl as typeof globalThis.fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    clearHttpEtagCache();
    setUnauthorizedHandler(null);
    inflightGets.clear();
  }
}

test('fail-closed 401 on /api/snapshot clears ETag cache and triggers unauthorizedHandler', async () => {
  const seenIfNoneMatch: Array<string | null> = [];
  let unauthorizedCalls = 0;

  await withMockFetch(
    async (input, init) => {
      const url = String(input);
      if (url === '/api/cached-probe') {
        seenIfNoneMatch.push(getHeader(init?.headers, 'if-none-match'));
        return jsonResponse({ ok: true, data: { ready: true } }, 200, { ETag: '"probe-v1"' });
      }
      if (url === '/api/snapshot') {
        return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      setUnauthorizedHandler(() => {
        unauthorizedCalls += 1;
      });
      const probe = await request<{ ready: boolean }>('/api/cached-probe');
      assert.deepStrictEqual(probe, { ready: true });
      await assert.rejects(
        () => request('/api/snapshot'),
        (err: unknown) => err instanceof ApiHttpError && err.status === 401,
      );
      assert.strictEqual(unauthorizedCalls, 1);
      await request('/api/cached-probe');
      assert.deepStrictEqual(seenIfNoneMatch, [null, null]);
    },
  );
});

test('fail-closed 401 on auth endpoints clears ETag cache without triggering unauthorizedHandler', async () => {
  const authPaths = ['/api/auth/login', '/api/auth/register', '/api/auth/password'] as const;
  await runSequential(authPaths, async (authPath) => {
    const seenIfNoneMatch: Array<string | null> = [];
    let unauthorizedCalls = 0;

    await withMockFetch(
      async (input, init) => {
        const url = String(input);
        if (url === '/api/auth-probe') {
          seenIfNoneMatch.push(getHeader(init?.headers, 'if-none-match'));
          return jsonResponse({ ok: true, data: 1 }, 200, { ETag: '"seed-etag"' });
        }
        if (url === authPath) {
          return jsonResponse({ ok: false, error: 'invalid_credentials' }, 401);
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      },
      async () => {
        setUnauthorizedHandler(() => {
          unauthorizedCalls += 1;
        });
        await request('/api/auth-probe');
        await assert.rejects(
          () => postJson(authPath, { email: 'user@example.com', password: 'wrong' }),
          (err: unknown) => err instanceof ApiHttpError && err.status === 401,
        );
        assert.strictEqual(unauthorizedCalls, 0);
        await request('/api/auth-probe');
        assert.deepStrictEqual(seenIfNoneMatch, [null, null]);
      },
    );
  });
});

test('non-GET /api/auth/logout clears ETag cache', async () => {
  const seenIfNoneMatch: Array<string | null> = [];
  await withMockFetch(
    async (input, init) => {
      const url = String(input);
      if (url === '/api/items') {
        seenIfNoneMatch.push(getHeader(init?.headers, 'if-none-match'));
        return jsonResponse({ ok: true, data: { items: [1] } }, 200, { ETag: '"items-v1"' });
      }
      if (url === '/api/auth/logout') {
        assert.strictEqual(init?.method, 'POST');
        return jsonResponse({ ok: true, data: true }, 200);
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      await request('/api/items');
      await postJson('/api/auth/logout', {});
      await request('/api/items');
      assert.deepStrictEqual(seenIfNoneMatch, [null, null]);
    },
  );
});

test('ETag 304 hit returns cached data and 304 cache miss retries without If-None-Match', async () => {
  let hitCalls = 0;
  let missCalls = 0;
  const missHeaders: Array<string | null> = [];

  await withMockFetch(
    async (input, init) => {
      const url = String(input);
      if (url === '/api/etag-hit') {
        hitCalls += 1;
        if (hitCalls === 1) return jsonResponse({ ok: true, data: { value: 'cached-hit' } }, 200, { ETag: '"hit-1"' });
        assert.strictEqual(getHeader(init?.headers, 'if-none-match'), '"hit-1"');
        return new Response(null, { status: 304 });
      }
      if (url === '/api/etag-miss') {
        missCalls += 1;
        missHeaders.push(getHeader(init?.headers, 'if-none-match'));
        if (missCalls === 1) return jsonResponse({ ok: true, data: { version: 1 } }, 200, { ETag: '"miss-1"' });
        if (missCalls === 2) {
          clearHttpEtagCache();
          return new Response(null, { status: 304 });
        }
        return jsonResponse({ ok: true, data: { version: 2 } }, 200, { ETag: '"miss-2"' });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      const firstHit = await request<{ value: string }>('/api/etag-hit');
      const secondHit = await request<{ value: string }>('/api/etag-hit');
      assert.deepStrictEqual(firstHit, { value: 'cached-hit' });
      assert.deepStrictEqual(secondHit, { value: 'cached-hit' });
      assert.strictEqual(hitCalls, 2);

      const initialMiss = await request<{ version: number }>('/api/etag-miss');
      const retriedMiss = await request<{ version: number }>('/api/etag-miss');
      assert.deepStrictEqual(initialMiss, { version: 1 });
      assert.deepStrictEqual(retriedMiss, { version: 1 });
      assert.deepStrictEqual(missHeaders, [null, '"miss-1"']);
    },
  );
});

test('200 without ETag evicts stale entry and LRU cap at 32 evicts oldest while 304 refreshes recency', async () => {
  const evictHeaders: Array<string | null> = [];
  const lruHeaders = new Map<string, Array<string | null>>();

  await withMockFetch(
    async (input, init) => {
      const url = String(input);
      if (url === '/api/evict-test') {
        evictHeaders.push(getHeader(init?.headers, 'if-none-match'));
        if (evictHeaders.length === 1) return jsonResponse({ ok: true, data: { v: 1 } }, 200, { ETag: '"stale-etag"' });
        return jsonResponse({ ok: true, data: { v: evictHeaders.length } }, 200);
      }
      if (url.startsWith('/api/lru/')) {
        const id = Number(url.slice('/api/lru/'.length));
        const ifNoneMatch = getHeader(init?.headers, 'if-none-match');
        const list = lruHeaders.get(url) ?? [];
        list.push(ifNoneMatch);
        lruHeaders.set(url, list);
        if (ifNoneMatch === `"t-${id}"`) return new Response(null, { status: 304 });
        return jsonResponse({ ok: true, data: { id } }, 200, { ETag: `"t-${id}"` });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      await request('/api/evict-test');
      const updated = await request<{ v: number }>('/api/evict-test');
      await request('/api/evict-test');
      assert.deepStrictEqual(updated, { v: 2 });
      assert.deepStrictEqual(evictHeaders, [null, '"stale-etag"', null]);

      clearHttpEtagCache();
      const initialIds = Array.from({ length: 32 }, (_, idx) => idx);
      await runSequential(initialIds, async (id) => {
        await request<{ id: number }>(`/api/lru/${id}`);
      });
      await request<{ id: number }>('/api/lru/0');
      await request<{ id: number }>('/api/lru/32');
      await request<{ id: number }>('/api/lru/1');
      await request<{ id: number }>('/api/lru/0');
      assert.deepStrictEqual(lruHeaders.get('/api/lru/1'), [null, null]);
      assert.deepStrictEqual(lruHeaders.get('/api/lru/0'), [null, '"t-0"', '"t-0"']);
    },
  );
});

test('inflightGets deduplicates plain GETs and skips dedupe with headers/signal/timeoutMs', async () => {
  let okCalls = 0;
  let errCalls = 0;
  let headerCalls = 0;
  let signalCalls = 0;
  let timeoutCalls = 0;

  const okGate = createDeferred<Response>();
  const errGate = createDeferred<Response>();
  const headerGates = [createDeferred<Response>(), createDeferred<Response>()];
  const signalGates = [createDeferred<Response>(), createDeferred<Response>()];
  const timeoutGates = [createDeferred<Response>(), createDeferred<Response>()];

  await withMockFetch(
    async (input) => {
      const url = String(input);
      if (url === '/api/dedupe-ok') { okCalls += 1; return okGate.promise; }
      if (url === '/api/dedupe-err') { errCalls += 1; return errGate.promise; }
      if (url === '/api/no-dedupe-headers') return headerGates[headerCalls++]!.promise;
      if (url === '/api/no-dedupe-signal') return signalGates[signalCalls++]!.promise;
      if (url === '/api/no-dedupe-timeout') return timeoutGates[timeoutCalls++]!.promise;
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      const p1 = request<{ ok: string }>('/api/dedupe-ok');
      const p2 = request<{ ok: string }>('/api/dedupe-ok');
      assert.strictEqual(okCalls, 1);
      assert.strictEqual(inflightGets.size, 1);
      okGate.resolve(jsonResponse({ ok: true, data: { ok: 'shared' } }, 200));
      assert.deepStrictEqual(await Promise.all([p1, p2]), [{ ok: 'shared' }, { ok: 'shared' }]);
      assert.strictEqual(inflightGets.size, 0);

      const e1 = request('/api/dedupe-err');
      const e2 = request('/api/dedupe-err');
      assert.strictEqual(errCalls, 1);
      errGate.resolve(jsonResponse({ ok: false, error: 'bad_request' }, 400));
      const settled = await Promise.allSettled([e1, e2]);
      assert.strictEqual(settled[0].status, 'rejected');
      assert.strictEqual(settled[1].status, 'rejected');
      assert.strictEqual(inflightGets.size, 0);

      const h1 = request('/api/no-dedupe-headers', { headers: { 'X-Custom': '1' } });
      const h2 = request('/api/no-dedupe-headers', { headers: { 'X-Custom': '1' } });
      assert.strictEqual(headerCalls, 2);
      headerGates[0]!.resolve(jsonResponse({ ok: true, data: 1 }, 200));
      headerGates[1]!.resolve(jsonResponse({ ok: true, data: 2 }, 200));
      await Promise.all([h1, h2]);

      const s1 = request('/api/no-dedupe-signal', { signal: new AbortController().signal });
      const s2 = request('/api/no-dedupe-signal', { signal: new AbortController().signal });
      assert.strictEqual(signalCalls, 2);
      signalGates[0]!.resolve(jsonResponse({ ok: true, data: 1 }, 200));
      signalGates[1]!.resolve(jsonResponse({ ok: true, data: 2 }, 200));
      await Promise.all([s1, s2]);

      const t1 = request('/api/no-dedupe-timeout', { timeoutMs: 5000 });
      const t2 = request('/api/no-dedupe-timeout', { timeoutMs: 5000 });
      assert.strictEqual(timeoutCalls, 2);
      timeoutGates[0]!.resolve(jsonResponse({ ok: true, data: 1 }, 200));
      timeoutGates[1]!.resolve(jsonResponse({ ok: true, data: 2 }, 200));
      await Promise.all([t1, t2]);
    },
  );
});

test('resilience: GET retries 503, POST does not retry 503, timeout/network/pre-aborted signal errors', async () => {
  let getAttempts = 0;
  let postAttempts = 0;
  let abortedCalls = 0;

  await withMockFetch(
    async (input, init) => {
      const url = String(input);
      if (url === '/api/retry-get') {
        getAttempts += 1;
        return getAttempts === 1
          ? jsonResponse({ error: 'service_unavailable' }, 503)
          : jsonResponse({ ok: true, data: { recovered: true } }, 200);
      }
      if (url === '/api/no-retry-post') {
        postAttempts += 1;
        return jsonResponse({ error: 'service_unavailable' }, 503);
      }
      if (url === '/api/slow-timeout') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        });
      }
      if (url === '/api/network-fail') throw new TypeError('Failed to fetch');
      if (url === '/api/pre-aborted') { abortedCalls += 1; return jsonResponse({ ok: true }, 200); }
      return jsonResponse({ error: 'unexpected' }, 500);
    },
    async () => {
      assert.deepStrictEqual(await request<{ recovered: boolean }>('/api/retry-get'), { recovered: true });
      assert.strictEqual(getAttempts, 2);

      await assert.rejects(
        () => postJson('/api/no-retry-post', { payload: 1 }),
        (err: unknown) => err instanceof ApiHttpError && err.status === 503,
      );
      assert.strictEqual(postAttempts, 1);

      await assert.rejects(
        () => request('/api/slow-timeout', { timeoutMs: 25 }),
        (err: unknown) =>
          err instanceof ApiHttpError &&
          err.status === 408 &&
          err.code === 'OFFLINE_TIMEOUT' &&
          err.offline === true &&
          isOfflineDegradedError(err) === true,
      );

      await assert.rejects(
        () => postJson('/api/network-fail', { ping: true }),
        (err: unknown) =>
          err instanceof ApiHttpError &&
          err.status === 0 &&
          err.code === 'OFFLINE_NETWORK' &&
          err.offline === true &&
          isOfflineDegradedError(err) === true,
      );

      const controller = new AbortController();
      controller.abort();
      await assert.rejects(
        () => request('/api/pre-aborted', { signal: controller.signal }),
        (err: unknown) => err instanceof Error && err.name === 'AbortError' && !isOfflineDegradedError(err),
      );
      assert.strictEqual(abortedCalls, 0);
    },
  );
});

test('helpers: assetUrl, withQuery, postJson, patchJson, putJson, deleteRequest, uploadBinary', async () => {
  const rawName = 'folder/my file #1?a=1&b=2%3.png';
  assert.strictEqual(assetUrl(rawName), `/api/assets/${encodeURIComponent(rawName)}`);

  const queryUrl = withQuery('/api/search', {
    active: true,
    archived: false,
    limit: 25,
    offset: 0,
    q: 'hello world',
    omittedNull: null,
    omittedUndefined: undefined,
  });
  const parsed = new URL(queryUrl, 'http://localhost');
  assert.strictEqual(parsed.searchParams.get('active'), '1');
  assert.strictEqual(parsed.searchParams.get('archived'), '0');
  assert.strictEqual(parsed.searchParams.get('limit'), '25');
  assert.strictEqual(parsed.searchParams.get('offset'), '0');
  assert.strictEqual(parsed.searchParams.get('q'), 'hello world');
  assert.strictEqual(parsed.searchParams.has('omittedNull'), false);
  assert.strictEqual(withQuery('/api/search', { a: null, b: undefined }), '/api/search');

  const captured: Array<{ url: string; method: string | undefined; contentType: string | null; body: BodyInit | null | undefined }> = [];
  await withMockFetch(
    async (input, init) => {
      captured.push({ url: String(input), method: init?.method, contentType: getHeader(init?.headers, 'content-type'), body: init?.body });
      return jsonResponse({ ok: true, data: { saved: true } }, 200);
    },
    async () => {
      await postJson('/api/res', { op: 'create' }, { keepalive: true });
      await patchJson('/api/res/1', { op: 'patch' });
      await putJson('/api/res/1', { op: 'put' });
      await deleteRequest('/api/res/1');
      const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.bin', { type: 'application/octet-stream' });
      await uploadBinary('/api/upload', file, { 'X-Extra': 'yes' });

      assert.strictEqual(captured.length, 5);
      assert.strictEqual(captured[0]!.method, 'POST');
      assert.strictEqual(captured[0]!.body, JSON.stringify({ op: 'create' }));
      assert.strictEqual(captured[1]!.method, 'PATCH');
      assert.strictEqual(captured[2]!.method, 'PUT');
      assert.strictEqual(captured[3]!.method, 'DELETE');
      assert.strictEqual(captured[4]!.method, 'POST');
      assert.strictEqual(captured[4]!.contentType, 'application/octet-stream');
      assert.strictEqual(captured[4]!.body, file);
    },
  );
});
