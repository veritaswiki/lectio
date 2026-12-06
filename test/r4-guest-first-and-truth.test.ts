import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAuthStatus } from '../server/auth/authCodec.ts';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { createMultiUserApiHandler } from '../server/router.ts';
import {
  isGuestPreviewMode,
  isHostedMultiTenantMode,
  isLocalSingleUserMode,
  requiresHostedSignIn,
} from '../shared/runtimeMode.ts';
import type { AuthUser, WorkspaceSnapshot } from '../shared/types.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeUser(): AuthUser {
  return {
    id: 'usr_r4_demo',
    username: 'r4_reader',
    display_name: 'R4 Reader',
    email: null,
    email_verified: false,
    role: 'user',
    tier: 'free',
    effective_tier: 'free',
    tier_expires_at: null,
    rwkv_enabled: false,
    storage_quota_mb: 256,
    max_topics: 200,
    max_cards: 2000,
    created_at: 1_700_000_000_000,
  };
}

function createMockRequest(method: string, url: string): IncomingMessage {
  return {
    method,
    url,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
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

describe('R4 Guest-First runtimeMode & fail-closed /api/guest/snapshot', () => {
  it('evaluates isGuestPreviewMode accurately while preserving existing mode helpers', () => {
    const localOff = buildAuthStatus('off', 'all', null);
    const singleAnon = buildAuthStatus('single', 'disabled', null);
    const inviteAnon = buildAuthStatus('invite', 'disabled', null);
    const openAnon = buildAuthStatus('open', 'disabled', null);
    const openAuthed = buildAuthStatus('open', 'disabled', makeUser());

    assert.equal(isLocalSingleUserMode('off'), true);
    assert.equal(isHostedMultiTenantMode('open'), true);
    assert.equal(requiresHostedSignIn(openAnon), true);
    assert.equal(requiresHostedSignIn(localOff), false);

    assert.equal(isGuestPreviewMode(null), false);
    assert.equal(isGuestPreviewMode(undefined), false);
    assert.equal(isGuestPreviewMode(localOff), false);
    assert.equal(isGuestPreviewMode(singleAnon), false);
    assert.equal(isGuestPreviewMode(inviteAnon), true);
    assert.equal(isGuestPreviewMode(openAnon), true);
    assert.equal(isGuestPreviewMode(openAuthed), false);
  });

  it('serves GET /api/guest/snapshot with 200 and zero DB/tenant writes while keeping protected APIs 401', async () => {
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

    // 1. Read-only guest preview snapshot succeeds with 200 and zero tenant creation
    const guestReq = createMockRequest('GET', '/api/guest/snapshot');
    const guestRes = createMockResponse(guestReq);
    assert.equal(await handleApi(guestReq, guestRes.res), true);
    assert.equal(guestRes.getStatus(), 200);
    assert.equal(storePoolCalls, 0);

    const parsed = JSON.parse(guestRes.getBody()) as { ok: boolean; data: WorkspaceSnapshot };
    assert.equal(parsed.ok, true);
    assert.ok(parsed.data.topics.length > 0, 'guest snapshot must include starter topics');
    assert.ok(parsed.data.reading_queue.length > 0, 'guest snapshot must include reading queue');
    assert.ok(parsed.data.extracts.length > 0, 'guest snapshot must include starter extracts');
    assert.ok(parsed.data.cards.length > 0, 'guest snapshot must include starter cards');
    assert.ok(parsed.data.notes.length > 0, 'guest snapshot must include starter notes');
    assert.equal(parsed.data.cards_loaded, true);
    assert.equal(parsed.data.engine.active_mode, 'fsrs-6');
    const firstDoc = parsed.data.reading_queue[0]!;
    assert.equal(firstDoc.body_loaded, true);
    assert.ok(firstDoc.body.length > 50, 'guest preview document must carry full inline body');

    // 2. All protected reads and writes remain strictly fail-closed 401 Unauthorized
    const protectedEndpoints: Array<[string, string]> = [
      ['GET', '/api/snapshot'],
      ['GET', '/api/whiteboards'],
      ['GET', '/api/export/roam-json'],
      ['GET', '/api/subset/query'],
      ['POST', '/api/topics'],
      ['POST', '/api/cards'],
      ['PATCH', '/api/settings'],
      ['POST', '/api/guest/snapshot'],
    ];

    // pack3-l1-allow: await-in-loop (sequential HTTP route assertions against shared handler)
    for (const [method, url] of protectedEndpoints) {
      const req = createMockRequest(method, url);
      const mock = createMockResponse(req);
      assert.equal(await handleApi(req, mock.res), true, `${method} ${url} should be handled`);
      assert.equal(mock.getStatus(), 401, `${method} ${url} must remain fail-closed 401`);
    }
    assert.equal(storePoolCalls, 0, 'zero tenant stores may be instantiated for unauthenticated requests');
  });
});

describe('R4 AuthModal & App guest-first UX contracts', () => {
  it('defaults AuthModal to login, provides dismissible guest close path, and leaks zero infra jargon', () => {
    const authModalSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/features/auth/AuthModal.tsx'), 'utf8');
    assert.match(authModalSrc, /useState<AuthTab>\('login'\)/);
    assert.ok(authModalSrc.includes('暂不登录，先体验'));
    assert.ok(authModalSrc.includes('onClose'));
    assert.ok(authModalSrc.includes("e.key === 'Escape'"));

    const forbiddenJargon = [
      'Multi-User',
      '独立 SQLite',
      'Markdown Vault',
      '纯 TypeScript',
      'RWKV 神经调度与邮箱验证通道已预留',
    ];
    for (const token of forbiddenJargon) {
      assert.equal(authModalSrc.includes(token), false, `AuthModal.tsx must not leak jargon: ${token}`);
    }
  });

  it('removes blocking requiresHostedSignIn early return from App.tsx', () => {
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/app/App.tsx'), 'utf8');
    assert.equal(
      /if\s*\(\s*requiresHostedSignIn\(store\.authStatus\)\s*\)\s*\{\s*return\s*\(/.test(appSrc),
      false,
      'App.tsx must not block workbench mounting with a requiresHostedSignIn early return',
    );
    assert.ok(appSrc.includes('onClose={store.closeAuthModal}'));
    assert.ok(appSrc.includes('showGuestAuthAction={requiresHostedSignIn(store.authStatus)}'));
  });
});

describe('R4 site/public truth alignment (Anti-Rot Gate #6)', () => {
  const siteFiles = [
    'site/public/index.html',
    'site/public/docs/index.html',
    'site/public/privacy/index.html',
    'site/public/assets/app.js',
  ];

  it('eliminates dead v0.3.0 download claims and overstated 0.00px inline editing claims', () => {
    const forbiddenClaims = [
      'v0.3.0 Android APK',
      'v0.3.0 Desktop Releases',
      'Lectio v0.3.0',
      'Lectio-0.3.0-',
      '0.00px inline editing',
      '0.00px 零跳版',
      '下载 v0.3.0',
    ];

    for (const rel of siteFiles) {
      const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      for (const token of forbiddenClaims) {
        assert.equal(content.includes(token), false, `${rel} must not contain stale claim: ${token}`);
      }
    }
  });

  it('unifies v0.2.0 version and states honest FSRS-6 hosted vs RWKV-7 self-hosted/local split', () => {
    const htmlPages = [
      'site/public/index.html',
      'site/public/docs/index.html',
      'site/public/privacy/index.html',
    ];
    for (const rel of htmlPages) {
      const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.ok(html.includes('Lectio v0.2.0'), `${rel} footer must show unified Lectio v0.2.0`);
    }

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'site/public/index.html'), 'utf8');
    assert.ok(indexHtml.includes('Browse-First'));
    assert.ok(indexHtml.includes('CLS &lt; 0.06'));
    assert.ok(indexHtml.includes('JSON Canvas v1.0'));
    assert.ok(indexHtml.includes('IndexedDB/OPFS'));
    assert.ok(indexHtml.includes('deterministic FSRS-6'));
    assert.ok(indexHtml.includes('Python 3.11+'));
  });
});
