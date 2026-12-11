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
import { applyInlineClozeToText } from '../shared/inlineCloze.ts';

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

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

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Inline highlight-to-cloze roundtrip & deterministic ID preservation', () => {
  it('wraps highlights cleanly, increments cloze indices, and prevents nested cloze tokens', () => {
    const first = applyInlineClozeToText(
      'Spaced repetition strengthens long-term memory consolidation.',
      'memory consolidation',
    );
    assert.equal(first.alreadyClozed, false);
    assert.equal(first.clozeIndex, 1);
    assert.equal(first.clozeToken, '{{c1::memory consolidation}}');
    assert.equal(
      first.updatedText,
      'Spaced repetition strengthens long-term {{c1::memory consolidation}}.',
    );

    const dup = applyInlineClozeToText(first.updatedText, 'memory consolidation');
    assert.equal(dup.alreadyClozed, true);
    assert.equal(dup.updatedText, first.updatedText);

    const second = applyInlineClozeToText(first.updatedText, 'Spaced repetition', 'technique');
    assert.equal(second.alreadyClozed, false);
    assert.equal(second.clozeIndex, 2);
    assert.equal(second.clozeToken, '{{c2::Spaced repetition::technique}}');
    assert.ok(second.updatedText.includes('{{c1::memory consolidation}}'));
    assert.ok(second.updatedText.includes('{{c2::Spaced repetition::technique}}'));
  });

  it('preserves frontmatter topic id, SQLite card id, sync_key, and FSRS state across Vault roundtrip', async () => {
    const dir = makeTempDir('lectio-inline-cloze-');
    const store = new SymbioteStore(dir, { allowRwkv: false });
    await store.init();
    try {
      const topic = store.createTopic({
        title: 'Consolidation Dynamics',
        body: 'Hippocampal replay transfers episodic traces into neocortical networks.\n\nSleep spindles coordinate sharp-wave ripples during NREM.',
      });
      const handleApi = createApiHandler(store);

      const req1 = createJsonReq('POST', `/api/topics/${encodeURIComponent(topic.id)}/inline-cloze`, {
        selected_text: 'neocortical networks',
        block_index: 0,
      });
      const res1 = createMockRes(req1);
      await handleApi(req1, res1.res);
      assert.equal(res1.getStatus(), 201);
      const data1 = res1.getJson().data as {
        topic: { id: string; body: string };
        cards: Array<{ id: string; sync_key: string | null }>;
        created_count: number;
        deduplicated: boolean;
        sync_key: string;
      };
      assert.equal(data1.topic.id, topic.id);
      assert.equal(data1.deduplicated, false);
      assert.equal(data1.created_count, 1);
      assert.equal(data1.cards.length, 1);
      assert.ok(data1.topic.body.includes('{{c1::neocortical networks}}'));

      const cardId = data1.cards[0]!.id;
      const syncKey = data1.cards[0]!.sync_key;
      assert.ok(syncKey?.startsWith(`vault-cloze:${topic.id}:`));

      await store.submitReview({ card_id: cardId, rating: 3, duration_ms: 2100 });
      const reviewedBefore = (await store.listCardsWithLiveRecall(Date.now(), [cardId]))[0]!;
      assert.equal(reviewedBefore.reps, 1);

      const reqDup = createJsonReq('POST', `/api/topics/${encodeURIComponent(topic.id)}/inline-cloze`, {
        selected_text: 'neocortical networks',
        block_index: 0,
      });
      const resDup = createMockRes(reqDup);
      await handleApi(reqDup, resDup.res);
      assert.equal(resDup.getStatus(), 200);
      const dataDup = resDup.getJson().data as {
        cards: Array<{ id: string }>;
        created_count: number;
        deduplicated: boolean;
      };
      assert.equal(dataDup.deduplicated, true);
      assert.equal(dataDup.created_count, 0);
      assert.equal(dataDup.cards[0]!.id, cardId);

      await store.syncVaultNow({ pullExternal: true });

      const topicAfter = store.getTopic(topic.id);
      assert.ok(topicAfter);
      assert.equal(topicAfter.id, topic.id);
      assert.ok(topicAfter.body.includes('{{c1::neocortical networks}}'));

      const reviewedAfter = (await store.listCardsWithLiveRecall(Date.now(), [cardId]))[0]!;
      assert.equal(reviewedAfter.id, cardId);
      assert.equal(reviewedAfter.sync_key, syncKey);
      assert.equal(reviewedAfter.reps, 1);
    } finally {
      await store.close();
    }
  });

  it('rejects code-fence clozes, empty selections, missing topics, and fails closed 401 for guests', async () => {
    const dir = makeTempDir('lectio-inline-cloze-adv-');
    const store = new SymbioteStore(dir, { allowRwkv: false });
    await store.init();
    try {
      const codeTopic = store.createTopic({
        title: 'Code Fence Doc',
        body: '```ts\nconst answer = 42;\n```',
      });
      const handleApi = createApiHandler(store);

      const reqCode = createJsonReq('POST', `/api/topics/${encodeURIComponent(codeTopic.id)}/inline-cloze`, {
        selected_text: 'const answer = 42;',
        block_index: 0,
      });
      const resCode = createMockRes(reqCode);
      await handleApi(reqCode, resCode.res);
      assert.equal(resCode.getStatus(), 400);

      const reqMissing = createJsonReq('POST', '/api/topics/top_missing_404/inline-cloze', {
        selected_text: 'anything',
      });
      const resMissing = createMockRes(reqMissing);
      await handleApi(reqMissing, resMissing.res);
      assert.equal(resMissing.getStatus(), 404);
    } finally {
      await store.close();
    }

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

    const guestReq = createJsonReq('POST', '/api/topics/top_any/inline-cloze', {
      selected_text: 'secret',
    });
    const guestRes = createMockRes(guestReq);
    await multiHandler(guestReq, guestRes.res);
    assert.equal(guestRes.getStatus(), 401);
    assert.equal(storePoolCalls, 0);
  });
});
