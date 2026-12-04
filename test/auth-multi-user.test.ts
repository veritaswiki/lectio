import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AuthStore,
  hashPassword,
  isRwkvAllowedForUser,
  verifyPassword,
} from '../server/auth/authStore.ts';
import {
  getCachedDirBytes,
  invalidateUserStorageCache,
} from '../server/auth/quotaGuard.ts';
import { StorePool } from '../server/auth/storePool.ts';
import {
  getAuthMode,
  getCookieSecureMode,
  getRwkvPolicy,
  getSessionTtlMs,
  getStorePoolIdleMs,
  getStorePoolMaxActive,
  isTrustProxyEnabled,
} from '../server/config.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import { withTempDir } from './helpers.ts';

interface JsonResp<T = unknown> {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: { ok?: boolean; data?: T; error?: string; code?: string };
}

async function httpJson<T = unknown>(
  baseUrl: string,
  reqPath: string,
  opts?: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  },
): Promise<JsonResp<T>> {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.cookie) headers.Cookie = opts.cookie;
  let payload: string | undefined;
  if (opts?.body !== undefined) {
    payload = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: opts?.method ?? 'GET',
    headers,
    body: payload,
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as { ok?: boolean; data?: T; error?: string }) : {};
  const headerObj: http.IncomingHttpHeaders = {};
  res.headers.forEach((value, key) => {
    headerObj[key.toLowerCase()] = value;
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) headerObj['set-cookie'] = [setCookie];
  return { status: res.status, headers: headerObj, body: parsed };
}

function extractCookiePair(headers: http.IncomingHttpHeaders): string {
  const raw = headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  assert.ok(first, 'Expected Set-Cookie header');
  return first.split(';')[0]!;
}

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Multi-user auth config, AuthStore, StorePool, and isolated HTTP API', () => {
  it('reads auth & RWKV policy env defaults safely', () => {
    const prevAuth = process.env.SYMBIOTE_AUTH_MODE;
    const prevRwkv = process.env.SYMBIOTE_RWKV_POLICY;
    const prevPoolMax = process.env.SYMBIOTE_STORE_POOL_MAX;
    const prevPoolIdle = process.env.SYMBIOTE_STORE_POOL_IDLE_MS;
    const prevTtl = process.env.SYMBIOTE_SESSION_TTL_DAYS;
    const prevSecure = process.env.SYMBIOTE_COOKIE_SECURE;
    const prevTrust = process.env.LECTIO_TRUST_PROXY;
    const prevLegacyTrust = process.env.SYMBIOTE_TRUST_PROXY;
    try {
      delete process.env.SYMBIOTE_AUTH_MODE;
      delete process.env.SYMBIOTE_RWKV_POLICY;
      delete process.env.SYMBIOTE_STORE_POOL_MAX;
      delete process.env.SYMBIOTE_STORE_POOL_IDLE_MS;
      delete process.env.SYMBIOTE_SESSION_TTL_DAYS;
      delete process.env.SYMBIOTE_COOKIE_SECURE;
      delete process.env.LECTIO_TRUST_PROXY;
      delete process.env.SYMBIOTE_TRUST_PROXY;

      assert.equal(getAuthMode(), 'off');
      assert.equal(getRwkvPolicy('off'), 'all');
      assert.equal(getRwkvPolicy('open'), 'disabled');
      assert.equal(getStorePoolMaxActive(), 16);
      assert.equal(getStorePoolIdleMs(), 15 * 60 * 1000);
      assert.equal(getSessionTtlMs(), 30 * 24 * 60 * 60 * 1000);
      assert.equal(getCookieSecureMode(), 'auto');
      assert.equal(isTrustProxyEnabled(), false);

      process.env.SYMBIOTE_AUTH_MODE = 'open';
      process.env.SYMBIOTE_RWKV_POLICY = 'owner-only';
      process.env.SYMBIOTE_COOKIE_SECURE = 'always';
      process.env.SYMBIOTE_TRUST_PROXY = '1';
      assert.equal(getAuthMode(), 'open');
      assert.equal(getRwkvPolicy(), 'owner-only');
      assert.equal(getCookieSecureMode(), 'always');
      assert.equal(isTrustProxyEnabled(), true);

      process.env.LECTIO_TRUST_PROXY = '0';
      assert.equal(isTrustProxyEnabled(), false);
      process.env.LECTIO_TRUST_PROXY = 'true';
      assert.equal(isTrustProxyEnabled(), true);
    } finally {
      if (prevAuth === undefined) delete process.env.SYMBIOTE_AUTH_MODE;
      else process.env.SYMBIOTE_AUTH_MODE = prevAuth;
      if (prevRwkv === undefined) delete process.env.SYMBIOTE_RWKV_POLICY;
      else process.env.SYMBIOTE_RWKV_POLICY = prevRwkv;
      if (prevPoolMax === undefined) delete process.env.SYMBIOTE_STORE_POOL_MAX;
      else process.env.SYMBIOTE_STORE_POOL_MAX = prevPoolMax;
      if (prevPoolIdle === undefined) delete process.env.SYMBIOTE_STORE_POOL_IDLE_MS;
      else process.env.SYMBIOTE_STORE_POOL_IDLE_MS = prevPoolIdle;
      if (prevTtl === undefined) delete process.env.SYMBIOTE_SESSION_TTL_DAYS;
      else process.env.SYMBIOTE_SESSION_TTL_DAYS = prevTtl;
      if (prevSecure === undefined) delete process.env.SYMBIOTE_COOKIE_SECURE;
      else process.env.SYMBIOTE_COOKIE_SECURE = prevSecure;
      if (prevTrust === undefined) delete process.env.LECTIO_TRUST_PROXY;
      else process.env.LECTIO_TRUST_PROXY = prevTrust;
      if (prevLegacyTrust === undefined) delete process.env.SYMBIOTE_TRUST_PROXY;
      else process.env.SYMBIOTE_TRUST_PROXY = prevLegacyTrust;
    }
  });

  it('hashes passwords with scrypt + unique random salts and evaluates RWKV policies', () => {
    const h1 = hashPassword('correct-horse-battery');
    const h2 = hashPassword('correct-horse-battery');
    assert.ok(h1.startsWith('scrypt$16384$8$1$'));
    assert.notEqual(h1, h2);
    assert.equal(verifyPassword('correct-horse-battery', h1), true);
    assert.equal(verifyPassword('wrong-password', h1), false);
    assert.equal(verifyPassword('x', 'invalid-hash'), false);

    const owner = { role: 'owner' as const, rwkv_enabled: true };
    const member = { role: 'user' as const, rwkv_enabled: false };
    assert.equal(isRwkvAllowedForUser(owner, 'disabled'), false);
    assert.equal(isRwkvAllowedForUser(member, 'disabled'), false);
    assert.equal(isRwkvAllowedForUser(owner, 'owner-only'), true);
    assert.equal(isRwkvAllowedForUser(member, 'owner-only'), false);
    assert.equal(isRwkvAllowedForUser(member, 'all'), true);
  });

  it('supports AuthStore registration modes, optional reserved email, invite codes, and owner bootstrap', async () => {
    await withTempDir(async (rootDir) => {
      const auth = new AuthStore(rootDir);
      try {
        // Verify reserved email_verifications table is provisioned from Day 1
        const tables = auth.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>;
        assert.ok(tables.some((t) => t.name === 'email_verifications'));

        // Public registration blocked in single/off modes
        assert.throws(
          () => auth.registerUser('single', { username: 'alice', password: 'password123' }),
          /未开放自主注册/,
        );

        // Bootstrap owner binding root '.'
        const owner = auth.bootstrapOwner({
          username: 'admin',
          password: 'owner-password-99',
          display_name: '站点主人',
          email: 'Owner@Example.COM',
        });
        assert.equal(owner.role, 'owner');
        assert.equal(owner.data_dir_rel, '.');
        assert.equal(owner.email, 'owner@example.com');
        assert.equal(owner.email_verified, false);
        assert.equal(auth.hasOwner(), true);

        // Cannot claim root '.' twice
        assert.throws(
          () =>
            auth.bootstrapOwner({
              username: 'owner2',
              password: 'owner-password-99',
              claimRootDataDir: true,
            }),
          /已绑定到其他 Owner/,
        );

        // Public open registration always isolates into users/<id> with role=user & rwkv_enabled=false
        const alice = auth.registerUser('open', {
          username: 'alice_01',
          password: 'alice-password-1',
        });
        assert.equal(alice.role, 'user');
        assert.equal(alice.rwkv_enabled, false);
        assert.equal(alice.data_dir_rel, `users/${alice.id}`);
        assert.equal(alice.email, null);

        // Duplicate username rejected
        assert.throws(
          () => auth.registerUser('open', { username: 'ALICE_01', password: 'another-password' }),
          /已被占用/,
        );

        // Invite mode requires valid code
        assert.throws(
          () => auth.registerUser('invite', { username: 'bob_02', password: 'bob-password-1' }),
          /邀请码/,
        );
        const invite = auth.createInviteCode(owner.id, { maxUses: 1, expiresInHours: 24 });
        const bob = auth.registerUser('invite', {
          username: 'bob_02',
          password: 'bob-password-1',
          email: 'bob@example.com',
          invite_code: invite.code,
        });
        assert.equal(bob.email, 'bob@example.com');

        // Exhausted invite code rejected
        assert.throws(
          () =>
            auth.registerUser('invite', {
              username: 'charlie_03',
              password: 'charlie-password-1',
              invite_code: invite.code,
            }),
          /上限/,
        );

        // Authenticate by username OR email
        const authByEmail = auth.authenticatePassword('BOB@EXAMPLE.COM', 'bob-password-1');
        assert.equal(authByEmail.id, bob.id);
        assert.throws(() => auth.authenticatePassword('nonexistent', 'bob-password-1'), /用户名或密码错误/);

        // Password change revokes other sessions while keeping current session alive
        const s1 = auth.createSession(bob.id);
        const s2 = auth.createSession(bob.id);
        auth.changePassword(bob.id, 'bob-password-1', 'bob-new-password-2', s1.rawToken);
        assert.equal(auth.resolveSession(s1.rawToken)?.id, bob.id);
        assert.equal(auth.resolveSession(s2.rawToken), null);
      } finally {
        auth.close();
      }
    }, 'symbiote-authstore-');
  });

  it('enforces strict physical multi-user SQLite/Vault isolation, RWKV reservation, owner legacy root preservation, device tokens, and rate limiting over HTTP', async () => {
    await withTempDir(async (rootDir) => {
      // Seed pre-existing legacy root workspace data before multi-user mode starts
      const legacyStore = new SymbioteStore(rootDir, { allowRwkv: false });
      await legacyStore.init();
      legacyStore.createTopic({ title: 'Legacy Owner Thesis', body: 'Private root corpus.' });
      await legacyStore.close();

      const authStore = new AuthStore(rootDir);
      const owner = authStore.bootstrapOwner({
        username: 'founder',
        password: 'founder-strong-pass',
        claimRootDataDir: true,
      });
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled', maxActive: 4 });
      const handler = createMultiUserApiHandler({
        authStore,
        storePool,
        authMode: 'open',
        rwkvPolicy: 'disabled',
        rateLimit: { loginMax: 5, registerMax: 10 },
      });

      try {
        await withServer(handler, async (baseUrl) => {
          // 1. Unauthenticated boot probe & protection
          const meAnon = await httpJson<{
            auth_mode: string;
            authenticated: boolean;
            capabilities: { rwkv_enabled: boolean; registration_open: boolean };
          }>(baseUrl, '/api/auth/me');
          assert.equal(meAnon.status, 200);
          assert.equal(meAnon.body.data?.auth_mode, 'open');
          assert.equal(meAnon.body.data?.authenticated, false);
          assert.equal(meAnon.body.data?.capabilities.registration_open, true);
          assert.equal(meAnon.body.data?.capabilities.rwkv_enabled, false);

          const healthAnon = await httpJson<{ alive: boolean; auth_mode: string }>(
            baseUrl,
            '/api/health',
          );
          assert.equal(healthAnon.status, 200);
          assert.equal(healthAnon.body.data?.alive, true);
          assert.equal(healthAnon.body.data?.auth_mode, 'open');

          const snapAnon = await httpJson(baseUrl, '/api/snapshot');
          assert.equal(snapAnon.status, 401);

          // 2. User A registers in open mode
          const regA = await httpJson<{ user: { id: string; username: string; role: string } }>(
            baseUrl,
            '/api/auth/register',
            {
              method: 'POST',
              body: {
                username: 'alice_reader',
                password: 'alice-secret-password',
                display_name: 'Alice',
              },
            },
          );
          assert.equal(regA.status, 201);
          assert.equal(regA.body.data?.user.role, 'user');
          const setCookieA = String(regA.headers['set-cookie']?.[0] ?? '');
          assert.match(setCookieA, /HttpOnly/i);
          assert.match(setCookieA, /SameSite=Lax/i);
          const cookieA = extractCookiePair(regA.headers);
          const aliceId = regA.body.data!.user.id;

          const createTopicA = await httpJson<{ id: string }>(baseUrl, '/api/topics', {
            method: 'POST',
            cookie: cookieA,
            body: { title: 'Alice Secret Note', body: 'Only Alice should ever read this.' },
          });
          assert.equal(createTopicA.status, 201);

          // RWKV switching blocked with 403 while FSRS-6 is active
          const switchRwkv = await httpJson(baseUrl, '/api/engine/switch', {
            method: 'POST',
            cookie: cookieA,
            body: { mode: 'rwkv-v1-5k' },
          });
          assert.equal(switchRwkv.status, 403);

          // Non-owner cannot mount arbitrary host folders
          const mountFolder = await httpJson(baseUrl, '/api/folders', {
            method: 'POST',
            cookie: cookieA,
            body: { folder_path: rootDir },
          });
          assert.equal(mountFolder.status, 403);

          // 3. User B registers in open mode
          const regB = await httpJson<{ user: { id: string } }>(baseUrl, '/api/auth/register', {
            method: 'POST',
            body: {
              username: 'bob_reader',
              password: 'bob-secret-password',
              email: 'bob@lectio.test',
            },
          });
          assert.equal(regB.status, 201);
          const cookieB = extractCookiePair(regB.headers);
          const bobId = regB.body.data!.user.id;

          const createTopicB = await httpJson<{ id: string }>(baseUrl, '/api/topics', {
            method: 'POST',
            cookie: cookieB,
            body: { title: 'Bob Private Paper', body: 'Only Bob should see this.' },
          });
          assert.equal(createTopicB.status, 201);

          // 4. Verify strict cross-user & legacy root isolation
          const snapA = await httpJson<{
            topics: Array<{ title: string }>;
            engine: { effective_mode: string };
          }>(baseUrl, '/api/snapshot', { cookie: cookieA });
          assert.equal(snapA.status, 200);
          assert.equal(snapA.body.data?.engine.effective_mode, 'fsrs-6');
          const titlesA = snapA.body.data!.topics.map((t) => t.title);
          assert.ok(titlesA.includes('Alice Secret Note'));
          assert.ok(!titlesA.includes('Bob Private Paper'));
          assert.ok(!titlesA.includes('Legacy Owner Thesis'));

          const snapB = await httpJson<{ topics: Array<{ title: string }> }>(
            baseUrl,
            '/api/snapshot',
            { cookie: cookieB },
          );
          const titlesB = snapB.body.data!.topics.map((t) => t.title);
          assert.ok(titlesB.includes('Bob Private Paper'));
          assert.ok(!titlesB.includes('Alice Secret Note'));
          assert.ok(!titlesB.includes('Legacy Owner Thesis'));

          assert.ok(fs.existsSync(path.join(rootDir, 'users', aliceId, 'symbiote.db')));
          assert.ok(fs.existsSync(path.join(rootDir, 'users', bobId, 'symbiote.db')));

          // 5. Owner logs in and sees legacy root corpus (and neither Alice nor Bob)
          const loginOwner = await httpJson<{ user: { id: string; role: string } }>(
            baseUrl,
            '/api/auth/login',
            {
              method: 'POST',
              body: { identifier: owner.username, password: 'founder-strong-pass' },
            },
          );
          assert.equal(loginOwner.status, 200);
          assert.equal(loginOwner.body.data?.user.role, 'owner');
          const cookieOwner = extractCookiePair(loginOwner.headers);

          const snapOwner = await httpJson<{ topics: Array<{ title: string }> }>(
            baseUrl,
            '/api/snapshot',
            { cookie: cookieOwner },
          );
          const titlesOwner = snapOwner.body.data!.topics.map((t) => t.title);
          assert.ok(titlesOwner.includes('Legacy Owner Thesis'));
          assert.ok(!titlesOwner.includes('Alice Secret Note'));
          assert.ok(!titlesOwner.includes('Bob Private Paper'));

          // 6. Profile reserved email update + logout + login by email
          const patchA = await httpJson<{ user: { email: string | null } }>(
            baseUrl,
            '/api/auth/profile',
            {
              method: 'PATCH',
              cookie: cookieA,
              body: { display_name: 'Alice Updated', email: 'alice@lectio.test' },
            },
          );
          assert.equal(patchA.status, 200);
          assert.equal(patchA.body.data?.user.email, 'alice@lectio.test');

          const logoutA = await httpJson(baseUrl, '/api/auth/logout', {
            method: 'POST',
            cookie: cookieA,
          });
          assert.equal(logoutA.status, 200);

          const snapAfterLogout = await httpJson(baseUrl, '/api/snapshot', { cookie: cookieA });
          assert.equal(snapAfterLogout.status, 401);

          const loginByEmail = await httpJson<{ user: { id: string } }>(
            baseUrl,
            '/api/auth/login',
            {
              method: 'POST',
              body: { identifier: 'alice@lectio.test', password: 'alice-secret-password' },
            },
          );
          assert.equal(loginByEmail.status, 200);
          assert.equal(loginByEmail.body.data?.user.id, aliceId);
          const freshCookieA = extractCookiePair(loginByEmail.headers);

          // 7. Device token auth & revocation
          const tokRes = await httpJson<{ item: { id: string }; token: string }>(
            baseUrl,
            '/api/auth/tokens',
            {
              method: 'POST',
              cookie: freshCookieA,
              body: { label: 'MacBook MyGo' },
            },
          );
          assert.equal(tokRes.status, 201);
          assert.ok(tokRes.body.data!.token.startsWith('sym_'));

          const snapByBearer = await httpJson<{ topics: Array<{ title: string }> }>(
            baseUrl,
            '/api/snapshot',
            {
              headers: { Authorization: `Bearer ${tokRes.body.data!.token}` },
            },
          );
          assert.equal(snapByBearer.status, 200);
          assert.ok(snapByBearer.body.data!.topics.some((t) => t.title === 'Alice Secret Note'));

          const revokeRes = await httpJson(
            baseUrl,
            `/api/auth/tokens/${tokRes.body.data!.item.id}`,
            { method: 'DELETE', cookie: freshCookieA },
          );
          assert.equal(revokeRes.status, 200);

          const snapAfterRevoke = await httpJson(baseUrl, '/api/snapshot', {
            headers: { Authorization: `Bearer ${tokRes.body.data!.token}` },
          });
          assert.equal(snapAfterRevoke.status, 401);

          // 8. Rate limiter returns 429 after loginMax attempts from same socket IP (even with spoofed proxy headers)
          const spoofHeaders = { 'CF-Connecting-IP': '198.51.100.42' };
          for (let i = 0; i < 3; i += 1) {
            const bad = await httpJson(baseUrl, '/api/auth/login', {
              method: 'POST',
              headers: spoofHeaders,
              body: { identifier: 'alice_reader', password: 'wrong-password' },
            });
            assert.equal(bad.status, 401);
          }
          const limited = await httpJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            headers: spoofHeaders,
            body: { identifier: 'alice_reader', password: 'wrong-password' },
          });
          assert.equal(limited.status, 429);
          assert.equal(limited.body.code, 'RATE_LIMITED');
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    }, 'symbiote-multiuser-http-');
  });

  it('evicts least-recently-used stores in StorePool and keeps single-user /api/auth/me compatible', async () => {
    await withTempDir(async (rootDir) => {
      const authStore = new AuthStore(rootDir);
      const pool = new StorePool({ authStore, rwkvPolicy: 'disabled', maxActive: 2 });
      try {
        const u1 = authStore.registerUser('open', { username: 'pool_u1', password: 'password-1111' });
        const u2 = authStore.registerUser('open', { username: 'pool_u2', password: 'password-2222' });
        const u3 = authStore.registerUser('open', { username: 'pool_u3', password: 'password-3333' });

        const s1 = await pool.getForUser(u1);
        s1.createTopic({ title: 'U1 Persisted Doc', body: 'Hello U1' });
        await pool.getForUser(u2);
        assert.equal(pool.activeCount, 2);
        assert.equal(pool.has(u1.id), true);

        // Loading u3 evicts LRU u1 cleanly
        await pool.getForUser(u3);
        assert.equal(pool.activeCount, 2);
        assert.equal(pool.has(u1.id), false);
        assert.equal(pool.has(u2.id), true);
        assert.equal(pool.has(u3.id), true);

        // Re-opening u1 reloads persisted topic seamlessly
        const s1Reloaded = await pool.getForUser(u1);
        assert.ok(s1Reloaded.listTopics().some((t) => t.title === 'U1 Persisted Doc'));
      } finally {
        await pool.closeAll();
        authStore.close();
      }

      // Single-user createApiHandler exposes auth_mode='off' on /api/auth/me
      const singleStore = new SymbioteStore(path.join(rootDir, 'single-mode'), { allowRwkv: false });
      try {
        await withServer(createApiHandler(singleStore), async (baseUrl) => {
          const res = await httpJson<{
            auth_mode: string;
            authenticated: boolean;
            capabilities: { rwkv_enabled: boolean };
          }>(baseUrl, '/api/auth/me');
          assert.equal(res.status, 200);
          assert.equal(res.body.data?.auth_mode, 'off');
          assert.equal(res.body.data?.authenticated, true);
          assert.equal(res.body.data?.capabilities.rwkv_enabled, true);
        });
      } finally {
        await singleStore.close();
      }
    }, 'symbiote-pool-');
  });

  it('preserves legacy symbiote_sid cookie auth while issuing lectio_sid and reserving both brand names', async () => {
    await withTempDir(async (rootDir) => {
      const authStore = new AuthStore(rootDir);
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      try {
        assert.throws(
          () => authStore.registerUser('open', { username: 'lectio', password: 'password-1234' }),
          /系统保留/,
        );
        assert.throws(
          () => authStore.registerUser('open', { username: 'symbiote', password: 'password-1234' }),
          /系统保留/,
        );

        const handler = createMultiUserApiHandler({
          authStore,
          storePool,
          authMode: 'open',
          rwkvPolicy: 'disabled',
        });
        await withServer(handler, async (baseUrl) => {
          const reg = await httpJson<{ authenticated: boolean; user: { username: string } }>(
            baseUrl,
            '/api/auth/register',
            {
              method: 'POST',
              body: { username: 'reader_compat', password: 'password-1234' },
            },
          );
          assert.equal(reg.status, 201);
          const cookiePair = extractCookiePair(reg.headers);
          assert.ok(cookiePair.startsWith('lectio_sid='), `expected lectio_sid cookie, got ${cookiePair}`);
          const rawToken = cookiePair.slice('lectio_sid='.length);

          // Legacy symbiote_sid cookie must remain accepted for seamless migration
          const legacyMe = await httpJson<{ authenticated: boolean; user: { username: string } | null }>(
            baseUrl,
            '/api/auth/me',
            { cookie: `symbiote_sid=${rawToken}` },
          );
          assert.equal(legacyMe.status, 200);
          assert.equal(legacyMe.body.data?.authenticated, true);
          assert.equal(legacyMe.body.data?.user?.username, 'reader_compat');

          // Logout using legacy cookie revokes session cleanly
          const logoutRes = await httpJson<{ authenticated: boolean }>(baseUrl, '/api/auth/logout', {
            method: 'POST',
            cookie: `symbiote_sid=${rawToken}`,
          });
          assert.equal(logoutRes.status, 200);
          assert.equal(logoutRes.body.data?.authenticated, false);

          const afterLogout = await httpJson<{ authenticated: boolean }>(baseUrl, '/api/auth/me', {
            cookie: `symbiote_sid=${rawToken}`,
          });
          assert.equal(afterLogout.body.data?.authenticated, false);
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    }, 'lectio-cookie-compat-');
  });

  it('gates GET/HEAD /api/export/project.zip to owner in multi-user mode while keeping single-user mode working', async () => {
    await withTempDir(async (rootDir) => {
      const authStore = new AuthStore(rootDir);
      const owner = authStore.bootstrapOwner({
        username: 'zip_owner',
        password: 'owner-password-123',
        claimRootDataDir: true,
      });
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      const handler = createMultiUserApiHandler({
        authStore,
        storePool,
        authMode: 'open',
        rwkvPolicy: 'disabled',
      });

      try {
        await withServer(handler, async (baseUrl) => {
          const anonRes = await fetch(`${baseUrl}/api/export/project.zip`);
          assert.equal(anonRes.status, 401);

          const regUser = await httpJson(baseUrl, '/api/auth/register', {
            method: 'POST',
            body: { username: 'zip_member', password: 'member-password-123' },
          });
          assert.equal(regUser.status, 201);
          const userCookie = extractCookiePair(regUser.headers);

          const userGetZip = await httpJson(baseUrl, '/api/export/project.zip', {
            cookie: userCookie,
          });
          assert.equal(userGetZip.status, 403);
          assert.equal(userGetZip.body.ok, false);
          assert.equal(userGetZip.body.code, 'OWNER_ONLY');

          const userHeadZip = await fetch(`${baseUrl}/api/export/project.zip`, {
            method: 'HEAD',
            headers: { Cookie: userCookie },
          });
          assert.equal(userHeadZip.status, 403);

          const ownerLogin = await httpJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { identifier: owner.username, password: 'owner-password-123' },
          });
          assert.equal(ownerLogin.status, 200);
          const ownerCookie = extractCookiePair(ownerLogin.headers);

          const ownerHeadZip = await fetch(`${baseUrl}/api/export/project.zip`, {
            method: 'HEAD',
            headers: { Cookie: ownerCookie },
          });
          assert.equal(ownerHeadZip.status, 200);
          assert.equal(ownerHeadZip.headers.get('content-type'), 'application/zip');

          const ownerGetZip = await fetch(`${baseUrl}/api/export/project.zip`, {
            headers: { Cookie: ownerCookie },
          });
          assert.equal(ownerGetZip.status, 200);
          const zipBytes = Buffer.from(await ownerGetZip.arrayBuffer());
          assert.ok(zipBytes.length > 4);
          assert.equal(zipBytes.subarray(0, 2).toString('ascii'), 'PK');
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }

      // Single-user local mode still serves /api/export/project.zip without owner gate
      const singleStore = new SymbioteStore(path.join(rootDir, 'single-zip'), { allowRwkv: false });
      try {
        await withServer(createApiHandler(singleStore), async (baseUrl) => {
          const singleHead = await fetch(`${baseUrl}/api/export/project.zip`, { method: 'HEAD' });
          assert.equal(singleHead.status, 200);
          assert.equal(singleHead.headers.get('content-type'), 'application/zip');
        });
      } finally {
        await singleStore.close();
      }
    }, 'lectio-project-zip-gate-');
  });

  it('enforces topic, card, and chunked storage quotas across vault/import/batch routes and caches directory size', async () => {
    await withTempDir(async (rootDir) => {
      const authStore = new AuthStore(rootDir);
      const owner = authStore.bootstrapOwner({
        username: 'quota_owner',
        password: 'owner-password-123',
        claimRootDataDir: true,
      });
      const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
      const handler = createMultiUserApiHandler({
        authStore,
        storePool,
        authMode: 'open',
        rwkvPolicy: 'disabled',
      });

      try {
        await withServer(handler, async (baseUrl) => {
          const reg = await httpJson<{ user: { id: string } }>(baseUrl, '/api/auth/register', {
            method: 'POST',
            body: { username: 'quota_user', password: 'quota-password-123' },
          });
          assert.equal(reg.status, 201);
          const userId = reg.body.data!.user.id;
          const userCookie = extractCookiePair(reg.headers);

          const usage = await httpJson<{
            topics_count: number;
            cards_count: number;
            storage_bytes: number;
          }>(baseUrl, '/api/auth/usage', { cookie: userCookie });
          assert.equal(usage.status, 200);

          // Cap user exactly at current topic & card counts, and minimum 32 MiB storage quota
          authStore.adminUpdateUser(owner.id, userId, {
            max_topics: usage.body.data!.topics_count,
            max_cards: Math.max(1, usage.body.data!.cards_count),
            storage_quota_mb: 32,
          });

          // Vault text/url/files & bundle/external imports must all be blocked when at topic quota
          const importTextRes = await httpJson(baseUrl, '/api/vault/import-text', {
            method: 'POST',
            cookie: userCookie,
            body: { title: 'Blocked Text', text: 'Should be rejected by topic quota.' },
          });
          assert.equal(importTextRes.status, 403);
          assert.equal(importTextRes.body.code, 'QUOTA_TOPICS_EXCEEDED');

          const importUrlRes = await httpJson(baseUrl, '/api/vault/import-url', {
            method: 'POST',
            cookie: userCookie,
            body: { url: 'https://example.com/article' },
          });
          assert.equal(importUrlRes.status, 403);
          assert.equal(importUrlRes.body.code, 'QUOTA_TOPICS_EXCEEDED');

          const importFilesRes = await httpJson(baseUrl, '/api/vault/import-files', {
            method: 'POST',
            cookie: userCookie,
            body: {
              items: [{ filename: 'note.md', content_base64: Buffer.from('# hi').toString('base64') }],
            },
          });
          assert.equal(importFilesRes.status, 403);
          assert.equal(importFilesRes.body.code, 'QUOTA_TOPICS_EXCEEDED');

          const importBundleRes = await httpJson(baseUrl, '/api/import/bundle', {
            method: 'POST',
            cookie: userCookie,
            body: { content: '{}' },
          });
          assert.equal(importBundleRes.status, 403);
          assert.equal(importBundleRes.body.code, 'QUOTA_TOPICS_EXCEEDED');

          const importExternalRes = await httpJson(baseUrl, '/api/import/external', {
            method: 'POST',
            cookie: userCookie,
            body: { content: '{}' },
          });
          assert.equal(importExternalRes.status, 403);
          assert.equal(importExternalRes.body.code, 'QUOTA_TOPICS_EXCEEDED');

          // Batch cards & tag-schema card generation must be blocked when at card quota
          const batchCardsRes = await httpJson(baseUrl, '/api/cards/batch', {
            method: 'POST',
            cookie: userCookie,
            body: { cards: [{ front: 'Q', back: 'A' }] },
          });
          assert.equal(batchCardsRes.status, 403);
          assert.equal(batchCardsRes.body.code, 'QUOTA_CARDS_EXCEEDED');

          const tagGenRes = await httpJson(baseUrl, '/api/tag-schemas/ts_demo/generate-cards', {
            method: 'POST',
            cookie: userCookie,
            body: {},
          });
          assert.equal(tagGenRes.status, 403);
          assert.equal(tagGenRes.body.code, 'QUOTA_CARDS_EXCEEDED');

          const tagGenAliasRes = await httpJson(baseUrl, '/api/tags/ts_demo/generate-cards', {
            method: 'POST',
            cookie: userCookie,
            body: {},
          });
          assert.equal(tagGenAliasRes.status, 403);
          assert.equal(tagGenAliasRes.body.code, 'QUOTA_CARDS_EXCEEDED');

          // Chunked upload WITHOUT Content-Length exceeding remaining storage quota must fail with 403 and write nothing new to assets/
          const parsedUrl = new URL(`${baseUrl}/api/assets`);
          const userDataDir = path.join(rootDir, 'users', userId);
          const userAssetsDir = path.join(userDataDir, 'assets');
          fs.mkdirSync(userAssetsDir, { recursive: true });
          // Pre-fill 31.8 MiB (sparse file) so ~200 KiB remains under the 32 MiB quota
          const prefillPath = path.join(userAssetsDir, 'prefill.bin');
          const fd = fs.openSync(prefillPath, 'w');
          fs.ftruncateSync(fd, Math.floor(31.8 * 1024 * 1024));
          fs.closeSync(fd);
          invalidateUserStorageCache(userDataDir);
          const filesBefore = fs.readdirSync(userAssetsDir);

          const chunkedResp = await new Promise<{ status: number; body: Record<string, unknown> }>(
            (resolve, reject) => {
              const req = http.request(
                {
                  hostname: parsedUrl.hostname,
                  port: Number(parsedUrl.port),
                  path: parsedUrl.pathname,
                  method: 'POST',
                  headers: {
                    Cookie: userCookie,
                    'Content-Type': 'image/png',
                    'Transfer-Encoding': 'chunked',
                  },
                },
                (res) => {
                  const bufs: Buffer[] = [];
                  res.on('data', (c: Buffer) => bufs.push(c));
                  res.on('end', () => {
                    const text = Buffer.concat(bufs).toString('utf8');
                    resolve({
                      status: res.statusCode ?? 0,
                      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
                    });
                  });
                },
              );
              req.on('error', reject);
              // Send 384 KiB in 64 KiB chunks with no Content-Length header (> ~200 KiB remaining)
              const chunk = Buffer.alloc(64 * 1024, 0x41);
              for (let i = 0; i < 6; i += 1) {
                req.write(chunk);
              }
              req.end();
            },
          );
          assert.equal(chunkedResp.status, 403);
          assert.equal(chunkedResp.body.code, 'QUOTA_STORAGE_EXCEEDED');
          const filesAfter = fs.readdirSync(userAssetsDir);
          assert.deepEqual(filesAfter, filesBefore);

          // Verify sumDirBytes TTL caching and explicit invalidation
          const cacheProbeDir = path.join(rootDir, 'cache-probe');
          fs.mkdirSync(cacheProbeDir, { recursive: true });
          fs.writeFileSync(path.join(cacheProbeDir, 'a.bin'), Buffer.alloc(1024, 1));
          invalidateUserStorageCache(cacheProbeDir);
          const t0 = 1_000_000;
          assert.equal(getCachedDirBytes(cacheProbeDir, 30_000, t0), 1024);
          fs.writeFileSync(path.join(cacheProbeDir, 'b.bin'), Buffer.alloc(2048, 2));
          // Still cached inside 30s TTL
          assert.equal(getCachedDirBytes(cacheProbeDir, 30_000, t0 + 10_000), 1024);
          // Invalidating refreshes immediately
          invalidateUserStorageCache(cacheProbeDir);
          assert.equal(getCachedDirBytes(cacheProbeDir, 30_000, t0 + 10_001), 3072);
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    }, 'lectio-quota-hardening-');
  });

  it('ignores spoofed X-Forwarded-For / CF-Connecting-IP / X-Forwarded-Proto when TRUST_PROXY=0 and honors them when TRUST_PROXY=1', async () => {
    const prevTrust = process.env.LECTIO_TRUST_PROXY;
    const prevLegacyTrust = process.env.SYMBIOTE_TRUST_PROXY;
    try {
      delete process.env.SYMBIOTE_TRUST_PROXY;
      process.env.LECTIO_TRUST_PROXY = '0';

      await withTempDir(async (rootDir) => {
        const authStore = new AuthStore(rootDir);
        authStore.registerUser('open', { username: 'rate_victim', password: 'real-password-123' });
        const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
        const handler = createMultiUserApiHandler({
          authStore,
          storePool,
          authMode: 'open',
          rwkvPolicy: 'disabled',
          rateLimit: { loginMax: 3, registerMax: 10 },
        });

        try {
          await withServer(handler, async (baseUrl) => {
            // Rotate spoofed IP headers on EVERY attempt; with TRUST_PROXY=0 they all share socket remoteAddress
            for (let i = 1; i <= 3; i += 1) {
              const bad = await httpJson(baseUrl, '/api/auth/login', {
                method: 'POST',
                headers: {
                  'X-Forwarded-For': `203.0.113.${i}`,
                  'CF-Connecting-IP': `198.51.100.${i}`,
                },
                body: { identifier: 'rate_victim', password: 'wrong-password' },
              });
              assert.equal(bad.status, 401);
            }
            const blocked = await httpJson(baseUrl, '/api/auth/login', {
              method: 'POST',
              headers: {
                'X-Forwarded-For': '203.0.113.99',
                'CF-Connecting-IP': '198.51.100.99',
              },
              body: { identifier: 'rate_victim', password: 'wrong-password' },
            });
            assert.equal(blocked.status, 429);
            assert.equal(blocked.body.code, 'RATE_LIMITED');

            // With TRUST_PROXY=0, spoofed X-Forwarded-Proto: https must NOT set Secure cookie
            const regNoProxy = await httpJson(baseUrl, '/api/auth/register', {
              method: 'POST',
              headers: { 'X-Forwarded-Proto': 'https' },
              body: { username: 'no_proxy_user', password: 'password-1234' },
            });
            assert.equal(regNoProxy.status, 201);
            const setCookieNoProxy = String(regNoProxy.headers['set-cookie']?.[0] ?? '');
            assert.ok(!/;\s*Secure\b/i.test(setCookieNoProxy));

            // With TRUST_PROXY=1, distinct proxy client IPs get separate buckets and X-Forwarded-Proto sets Secure
            process.env.LECTIO_TRUST_PROXY = '1';
            const okUnderProxy = await httpJson(baseUrl, '/api/auth/login', {
              method: 'POST',
              headers: {
                'CF-Connecting-IP': '192.0.2.55',
                'X-Forwarded-Proto': 'https',
              },
              body: { identifier: 'rate_victim', password: 'real-password-123' },
            });
            assert.equal(okUnderProxy.status, 200);
            const setCookieProxy = String(okUnderProxy.headers['set-cookie']?.[0] ?? '');
            assert.match(setCookieProxy, /;\s*Secure\b/i);
          });
        } finally {
          await storePool.closeAll();
          authStore.close();
        }
      }, 'lectio-trust-proxy-');
    } finally {
      if (prevTrust === undefined) delete process.env.LECTIO_TRUST_PROXY;
      else process.env.LECTIO_TRUST_PROXY = prevTrust;
      if (prevLegacyTrust === undefined) delete process.env.SYMBIOTE_TRUST_PROXY;
      else process.env.SYMBIOTE_TRUST_PROXY = prevLegacyTrust;
    }
  });
});
