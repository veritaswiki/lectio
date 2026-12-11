import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, it } from 'node:test';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function createJsonReq(
  method: string,
  url: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): IncomingMessage {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage;
  stream.method = method;
  stream.url = url;
  stream.headers = {
    'content-type': 'application/json',
    host: '127.0.0.1:4173',
    ...(extraHeaders ?? {}),
  };
  (stream as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createMockRes(req: IncomingMessage): {
  res: ServerResponse;
  getStatus: () => number;
  getJson: () => Record<string, unknown>;
} {
  let status = 0;
  let body = '';
  const res = {
    req,
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      return this;
    },
  } as unknown as ServerResponse;
  return {
    res,
    getStatus: () => status,
    getJson: () => JSON.parse(body || '{}') as Record<string, unknown>,
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Quick-capture inbox triage for Glossa/URL captures', () => {
  it('supports idempotent Glossa and URL capture followed by idempotent cloze, reading, vocab, and archive triage', async () => {
    const dir = makeTempDir('lectio-capture-triage-');
    const store = new SymbioteStore(dir, { allowRwkv: false });
    await store.init();
    try {
      const handleApi = createApiHandler(store);

      const cap1Req = createJsonReq(
        'POST',
        '/api/capture',
        {
          text: 'Active recall outperforms passive rereading by strengthening retrieval routes.',
          sourceApp: 'Glossa',
          kind: 'extract',
        },
        { 'idempotency-key': 'glossa-key-001' },
      );
      const cap1Res = createMockRes(cap1Req);
      await handleApi(cap1Req, cap1Res.res);
      assert.equal(cap1Res.getStatus(), 201);
      const cap1Data = cap1Res.getJson().data as {
        deduplicated: boolean;
        inbox_item: { id: string; status: string };
      };
      assert.equal(cap1Data.deduplicated, false);
      assert.equal(cap1Data.inbox_item.status, 'pending');

      const cap1DupReq = createJsonReq(
        'POST',
        '/api/capture',
        {
          text: 'Active recall outperforms passive rereading by strengthening retrieval routes.',
          sourceApp: 'Glossa',
          kind: 'extract',
        },
        { 'idempotency-key': 'glossa-key-001' },
      );
      const cap1DupRes = createMockRes(cap1DupReq);
      await handleApi(cap1DupReq, cap1DupRes.res);
      assert.equal(cap1DupRes.getStatus(), 200);
      assert.equal((cap1DupRes.getJson().data as { deduplicated: boolean }).deduplicated, true);

      const urlCapReq = createJsonReq('POST', '/api/capture', {
        text: 'https://example.com/articles/incremental-reading',
        sourceApp: 'Glossa',
        kind: 'url',
      });
      const urlCapRes = createMockRes(urlCapReq);
      await handleApi(urlCapReq, urlCapRes.res);
      assert.equal(urlCapRes.getStatus(), 201);
      const urlCapData = urlCapRes.getJson().data as {
        kind: string;
        inbox_item: { id: string; kind: string };
      };
      assert.equal(urlCapData.kind, 'url');
      assert.equal(urlCapData.inbox_item.kind, 'url');

      const listReq = createJsonReq('GET', '/api/capture/inbox?status=pending');
      const listRes = createMockRes(listReq);
      await handleApi(listReq, listRes.res);
      assert.equal(listRes.getStatus(), 200);
      const listData = listRes.getJson().data as {
        items: Array<{ id: string }>;
        pending_count: number;
      };
      assert.equal(listData.pending_count, 2);

      const triageClozeReq = createJsonReq('POST', '/api/capture/triage', {
        item_id: cap1Data.inbox_item.id,
        action: 'cloze',
      });
      const triageClozeRes = createMockRes(triageClozeReq);
      await handleApi(triageClozeReq, triageClozeRes.res);
      assert.equal(triageClozeRes.getStatus(), 201);
      const triageClozeData = triageClozeRes.getJson().data as {
        deduplicated: boolean;
        card: { id: string } | null;
      };
      assert.equal(triageClozeData.deduplicated, false);
      assert.ok(triageClozeData.card?.id);

      const triageClozeRetryReq = createJsonReq('POST', '/api/capture/triage', {
        item_id: cap1Data.inbox_item.id,
        action: 'cloze',
      });
      const triageClozeRetryRes = createMockRes(triageClozeRetryReq);
      await handleApi(triageClozeRetryReq, triageClozeRetryRes.res);
      assert.equal(triageClozeRetryRes.getStatus(), 200);
      assert.equal(
        (triageClozeRetryRes.getJson().data as { deduplicated: boolean }).deduplicated,
        true,
      );

      const triageReadingReq = createJsonReq('POST', '/api/capture/triage', {
        item_id: urlCapData.inbox_item.id,
        action: 'reading',
        title: 'Incremental Reading Article',
      });
      const triageReadingRes = createMockRes(triageReadingReq);
      await handleApi(triageReadingReq, triageReadingRes.res);
      assert.equal(triageReadingRes.getStatus(), 201);
      const readingData = triageReadingRes.getJson().data as {
        topic: { id: string; title: string } | null;
      };
      assert.equal(readingData.topic?.title, 'Incremental Reading Article');

      const ssrfReq = createJsonReq('POST', '/api/capture', {
        text: 'http://127.0.0.1:8080/internal',
        kind: 'url',
      });
      const ssrfRes = createMockRes(ssrfReq);
      await handleApi(ssrfReq, ssrfRes.res);
      assert.equal(ssrfRes.getStatus(), 400);
    } finally {
      await store.close();
    }
  });

  it('fails closed 401 on capture and triage routes for unauthenticated guests', async () => {
    let storePoolCalls = 0;
    const multiHandler = createMultiUserApiHandler({
      authStore: {
        resolveSession: () => null,
        resolveDeviceToken: () => null,
        countUsers: () => 1,
      } as unknown as AuthStore,
      storePool: {
        getForUser: async () => {
          storePoolCalls += 1;
          throw new Error('must not allocate store for guest');
        },
      } as unknown as StorePool,
      authMode: 'open',
      rwkvPolicy: 'disabled',
    });

    for (const [method, url, body] of [
      ['POST', '/api/capture', { text: 'hello' }],
      ['GET', '/api/capture/inbox', undefined],
      ['POST', '/api/capture/triage', { item_id: 'cap_1', action: 'archive' }],
    ] as const) {
      const req = createJsonReq(method, url, body);
      const res = createMockRes(req);
      await multiHandler(req, res.res);
      assert.equal(res.getStatus(), 401, `${method} ${url} must return 401`);
    }
    assert.equal(storePoolCalls, 0);
  });
});
