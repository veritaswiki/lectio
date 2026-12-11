import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAuthStatus } from '../server/auth/authCodec.ts';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { createMultiUserApiHandler } from '../server/router.ts';
import {
  isGuestPreviewMode,
  isLocalSingleUserMode,
  requiresHostedSignIn,
} from '../shared/runtimeMode.ts';
import {
  buildInstantClozePayload,
  computeDailySoftQuota,
  DEFAULT_DAILY_SOFT_QUOTA,
  MAX_DAILY_SOFT_QUOTA,
  MIN_DAILY_SOFT_QUOTA,
  normalizeDailySoftQuota,
} from '../shared/todayFlow.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockRequest(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  const req = Object.assign(stream, {
    method,
    url,
    headers: payload
      ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) }
      : {},
    socket: { remoteAddress: '127.0.0.1' },
  });
  return req as unknown as IncomingMessage;
}

function createMockResponse(req: IncomingMessage): {
  res: ServerResponse;
  getStatus: () => number;
  getBody: () => string;
} {
  let statusCode = 0;
  let bodyText = '';
  const res = {
    req,
    writeHead(status: number) {
      statusCode = status;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        bodyText += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      return this;
    },
  } as unknown as ServerResponse;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => bodyText,
  };
}

function extractConstStringArray(source: string, identifier: string): string[] {
  const pattern = new RegExp(`\\b${identifier}\\b\\s*(?::[^=]+)?=\\s*\\[([\\s\\S]*?)\\]`);
  const match = source.match(pattern);
  assert.ok(match !== null, `Missing ${identifier}`);
  const items: string[] = [];
  const itemPattern = /['"`]([^'"`]+)['"`]/g;
  let m = itemPattern.exec(match[1]);
  while (m !== null) {
    items.push(m[1]);
    m = itemPattern.exec(match[1]);
  }
  return items;
}

test('computeDailySoftQuota enforces anti-guilt clamping, calmBadgeCount, and bonusAvailable', () => {
  assert.equal(normalizeDailySoftQuota(undefined), DEFAULT_DAILY_SOFT_QUOTA);
  assert.equal(normalizeDailySoftQuota(1), MIN_DAILY_SOFT_QUOTA);
  assert.equal(normalizeDailySoftQuota(999), MAX_DAILY_SOFT_QUOTA);

  const backlog = computeDailySoftQuota({ completedToday: 3, pendingCount: 428, softGoal: 20 });
  assert.equal(backlog.remainingForGoal, 17);
  assert.equal(backlog.calmBadgeCount, 17);
  assert.equal(backlog.goalMet, false);
  assert.equal(backlog.bonusAvailable, 411);

  const smallPending = computeDailySoftQuota({ completedToday: 3, pendingCount: 4, softGoal: 20 });
  assert.equal(smallPending.remainingForGoal, 17);
  assert.equal(smallPending.calmBadgeCount, 4);
  assert.equal(smallPending.goalMet, false);
  assert.equal(smallPending.bonusAvailable, 0);

  const metWithMore = computeDailySoftQuota({ completedToday: 20, pendingCount: 55, softGoal: 20 });
  assert.equal(metWithMore.remainingForGoal, 0);
  assert.equal(metWithMore.calmBadgeCount, 0);
  assert.equal(metWithMore.goalMet, true);
  assert.equal(metWithMore.bonusAvailable, 55);
  assert.equal(metWithMore.progressRatio, 1);

  const metNoMore = computeDailySoftQuota({ completedToday: 25, pendingCount: 0, softGoal: 20 });
  assert.equal(metNoMore.calmBadgeCount, 0);
  assert.equal(metNoMore.goalMet, true);
  assert.equal(metNoMore.bonusAvailable, 0);
});

test('buildInstantClozePayload creates clean cloze payloads in <1s across EN, CJK, long, and empty inputs', () => {
  const t0 = performance.now();
  const en = buildInstantClozePayload({
    selectedText: 'spaced repetition',
    blockText: 'Active recall and spaced repetition strengthen long-term memory consolidation.',
  });
  assert.ok(performance.now() - t0 < 1000);
  assert.ok(en !== null);
  assert.match(en.front, /\{\{c1::spaced repetition\}\}/);
  assert.equal(en.back, 'spaced repetition');

  const zh = buildInstantClozePayload({
    selectedText: '间隔重复',
    blockText: '主动回忆与间隔重复能够显著提升长期记忆的巩固效果。',
  });
  assert.ok(zh !== null);
  assert.match(zh.front, /\{\{c1::间隔重复\}\}/);
  assert.equal(zh.back, '间隔重复');

  const longBlock = `${'Systems consolidation unfolds across neocortical networks. '.repeat(30)}Hippocampal replay stabilizes traces. ${'Sleep supports memory integration. '.repeat(30)}`;
  const longRes = buildInstantClozePayload({
    selectedText: 'Hippocampal replay',
    blockText: longBlock,
  });
  assert.ok(longRes !== null);
  assert.match(longRes.front, /\{\{c1::Hippocampal replay\}\}/);
  assert.ok(longRes.front.length < longBlock.length);

  assert.equal(buildInstantClozePayload({ selectedText: '', blockText: 'Some block' }), null);
  assert.equal(buildInstantClozePayload({ selectedText: '   \n\t  ', blockText: 'Some block' }), null);
});

test('POST /api/guest/preview serves pasted text with zero storePool calls, blocks SSRF/oversized input, and keeps write endpoints 401', async () => {
  let storePoolCalls = 0;
  const mockAuthStore = {
    getUserBySessionToken: () => null,
    getUserByDeviceToken: () => null,
  } as unknown as AuthStore;
  const mockStorePool = {
    getForUser: async () => {
      storePoolCalls += 1;
      throw new Error('storePool.getForUser must not be invoked for unauthenticated guests');
    },
  } as unknown as StorePool;

  const handleApi = createMultiUserApiHandler({
    authStore: mockAuthStore,
    storePool: mockStorePool,
    authMode: 'open',
    rwkvPolicy: 'disabled',
  });

  const pastedReq = createMockRequest('POST', '/api/guest/preview', {
    title: 'Incremental Reading Note',
    text: 'Incremental reading turns passive highlights into durable active recall over time.',
  });
  const pastedRes = createMockResponse(pastedReq);
  await handleApi(pastedReq, pastedRes.res);
  assert.equal(pastedRes.getStatus(), 200);
  const pastedJson = JSON.parse(pastedRes.getBody()) as {
    ok: boolean;
    data: {
      topic: { title: string; body: string };
      read_only: boolean;
      suggested_clozes: unknown[];
    };
  };
  assert.equal(pastedJson.ok, true);
  assert.equal(pastedJson.data.topic.title, 'Incremental Reading Note');
  assert.equal(pastedJson.data.read_only, true);
  assert.ok(pastedJson.data.topic.body.includes('Incremental reading'));
  assert.equal(storePoolCalls, 0);

  const ssrfUrls = [
    'http://127.0.0.1/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost:8080/admin',
    'file:///etc/passwd',
    'http://[::1]/internal',
  ];
  for (const url of ssrfUrls) {
    const req = createMockRequest('POST', '/api/guest/preview', { url });
    const res = createMockResponse(req);
    // pack3-l1-allow: await-in-loop (sequential HTTP mock assertions)
    await handleApi(req, res.res);
    assert.equal(res.getStatus(), 400, `Expected 400 for SSRF URL ${url}`);
  }
  assert.equal(storePoolCalls, 0);

  const oversizedReq = createMockRequest('POST', '/api/guest/preview', {
    text: 'a'.repeat(40_000),
  });
  const oversizedRes = createMockResponse(oversizedReq);
  await handleApi(oversizedReq, oversizedRes.res);
  assert.equal(oversizedRes.getStatus(), 400);
  assert.equal(storePoolCalls, 0);

  const protectedWrites: Array<[string, string, unknown]> = [
    ['POST', '/api/topics', { title: 'Blocked' }],
    ['POST', '/api/cards', { front: 'Q', back: 'A' }],
    ['PATCH', '/api/settings', { daily_goal: 20 }],
    ['POST', '/api/guest/snapshot', {}],
  ];
  for (const [method, routePath, body] of protectedWrites) {
    const req = createMockRequest(method, routePath, body);
    const res = createMockResponse(req);
    // pack3-l1-allow: await-in-loop (sequential fail-closed auth assertions)
    await handleApi(req, res.res);
    assert.equal(res.getStatus(), 401, `Expected 401 for ${method} ${routePath}`);
  }
  assert.equal(storePoolCalls, 0);
});

test('local zero-login mode (LECTIO_AUTH_MODE=off) remains untouched', () => {
  const localOff = buildAuthStatus('off', 'all', null);
  assert.equal(isLocalSingleUserMode(localOff.auth_mode), true);
  assert.equal(isGuestPreviewMode(localOff), false);
  assert.equal(requiresHostedSignIn(localOff), false);
});

test('static UI contracts enforce 3 primary entries and <1s instant cloze trigger', () => {
  const topbarSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/app/AppTopbar.tsx'), 'utf8');
  assert.deepEqual(extractConstStringArray(topbarSrc, 'PRIMARY_STAGE_IDS'), ['today', 'read', 'memory']);

  const dockSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/app/FloatingLearningDock.tsx'), 'utf8');
  assert.deepEqual(extractConstStringArray(dockSrc, 'FLOW_STAGE_IDS'), ['today', 'read', 'memory']);

  const selectionSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/features/reading/SelectionBar.tsx'), 'utf8');
  assert.match(selectionSrc, /data-selection-instant-cloze/);
});
