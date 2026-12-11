import assert from 'node:assert/strict';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { previewGuestContent } from '../server/domains/guestPreviewService.ts';
import { createMultiUserApiHandler } from '../server/router.ts';

function createJsonReq(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage;
  stream.method = method;
  stream.url = url;
  stream.headers = { 'content-type': 'application/json', host: '127.0.0.1:4173' };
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

describe('Guest read-only Markdown/URL preview & strict fail-closed 401 matrix', () => {
  it('previews Markdown read-only via POST /api/guest/preview with zero storePool allocation', async () => {
    let storePoolCalls = 0;
    const handler = createMultiUserApiHandler({
      authStore: {
        resolveSession: () => null,
        resolveDeviceToken: () => null,
        countUsers: () => 1,
      } as unknown as AuthStore,
      storePool: {
        getForUser: async () => {
          storePoolCalls += 1;
          throw new Error('must not allocate store for guest preview');
        },
      } as unknown as StorePool,
      authMode: 'open',
      rwkvPolicy: 'disabled',
    });

    const req = createJsonReq('POST', '/api/guest/preview', {
      markdown: '---\ntitle: Memory Palace\n---\n\n# Ignored Heading\n\nMethod of loci pairs {{c1::spatial cues}} with {{c2::target items}}.',
    });
    const res = createMockRes(req);
    await handler(req, res.res);
    assert.equal(res.getStatus(), 200);
    assert.equal(storePoolCalls, 0);
    const data = res.getJson().data as {
      read_only: boolean;
      source_mode: string;
      cloze_count: number;
      topic: { id: string; title: string; body: string };
    };
    assert.equal(data.read_only, true);
    assert.equal(data.source_mode, 'markdown');
    assert.equal(data.cloze_count, 2);
    assert.equal(data.topic.title, 'Memory Palace');
    assert.ok(data.topic.id.startsWith('guest_prev_'));
  });

  it('previews clean Markdown from a public HTML page read-only and blocks SSRF/oversized payloads', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Preview Article</title></head><body><article><h1>Preview Article</h1><p>Spaced retrieval builds durable memory.</p></article></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    try {
      const result = await previewGuestContent(
        { url: `http://127.0.0.1:${addr.port}/article` },
        { allowLoopbackForTest: true },
      );
      assert.equal(result.read_only, true);
      assert.equal(result.source_mode, 'url');
      assert.equal(result.topic.title, 'Preview Article');
      assert.ok(result.topic.body.includes('Spaced retrieval builds durable memory.'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    for (const badUrl of [
      'http://127.0.0.1:4173/api/snapshot',
      'http://169.254.169.254/latest/meta-data/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      await assert.rejects(() => previewGuestContent({ url: badUrl }));
    }

    await assert.rejects(() => previewGuestContent({ markdown: '   ' }));
    await assert.rejects(() => previewGuestContent({ markdown: 'a'.repeat(70_000) }));
  });

  it('keeps all private read and write endpoints strictly fail-closed 401 with zero tenant access', async () => {
    let storePoolCalls = 0;
    const handler = createMultiUserApiHandler({
      authStore: {
        resolveSession: () => null,
        resolveDeviceToken: () => null,
        countUsers: () => 1,
      } as unknown as AuthStore,
      storePool: {
        getForUser: async () => {
          storePoolCalls += 1;
          throw new Error('must not allocate store for unauthenticated request');
        },
      } as unknown as StorePool,
      authMode: 'open',
      rwkvPolicy: 'disabled',
    });

    const privateMatrix: ReadonlyArray<readonly [string, string, unknown?]> = [
      ['GET', '/api/snapshot'],
      ['GET', '/api/stream'],
      ['GET', '/api/cards'],
      ['GET', '/api/auth/usage'],
      ['GET', '/api/capture/inbox'],
      ['POST', '/api/topics', { title: 'x', body: 'y' }],
      ['POST', '/api/topics/top_1/inline-cloze', { selected_text: 'x' }],
      ['POST', '/api/extracts', { topic_id: 'top_1', text: 'x' }],
      ['POST', '/api/cards', { kind: 'cloze', front: '{{c1::x}}' }],
      ['POST', '/api/notes', { title: 'x', body: 'y' }],
      ['POST', '/api/capture', { text: 'x' }],
      ['POST', '/api/capture/triage', { item_id: 'cap_1', action: 'archive' }],
      ['PATCH', '/api/settings', { daily_reading_budget: 50 }],
      ['POST', '/api/guest/snapshot', {}],
    ];

    for (const [method, url, body] of privateMatrix) {
      const req = createJsonReq(method, url, body);
      const res = createMockRes(req);
      await handler(req, res.res);
      assert.equal(res.getStatus(), 401, `${method} ${url} must fail closed with 401`);
    }
    assert.equal(storePoolCalls, 0);
  });
});
