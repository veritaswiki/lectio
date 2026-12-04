import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { AuthStore, hashPassword, isRwkvAllowedForUser } from '../server/auth/authStore.ts';
import { StorePool } from '../server/auth/storePool.ts';
import { createMultiUserApiHandler } from '../server/router.ts';
import { withTempDir } from './helpers.ts';

interface JsonResp<T = unknown> {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: { ok?: boolean; data?: T; error?: string };
}

async function httpJson<T = unknown>(
  baseUrl: string,
  reqPath: string,
  opts?: {
    method?: string;
    body?: unknown;
    cookie?: string;
  },
): Promise<JsonResp<T>> {
  const headers: Record<string, string> = {};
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

describe('Owner Admin Console, User Tiers, Quota Enforcement, and License Codes', () => {
  it('migrates legacy v1 auth.sqlite cleanly to v2 without losing existing accounts', async () => {
    await withTempDir(async (rootDir) => {
      const dbPath = path.join(rootDir, 'auth.sqlite');
      const v1 = new DatabaseSync(dbPath);
      const now = Date.now();
      v1.exec(`
        CREATE TABLE auth_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO auth_meta (key, value) VALUES ('schema_version', '1');
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          email TEXT UNIQUE COLLATE NOCASE,
          email_verified_at INTEGER,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          rwkv_enabled INTEGER NOT NULL DEFAULT 0,
          storage_quota_mb INTEGER NOT NULL DEFAULT 512,
          data_dir_rel TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          disabled_at INTEGER
        );
      `);
      v1.prepare(
        `INSERT INTO users (id, username, email, display_name, password_hash, role, rwkv_enabled, storage_quota_mb, data_dir_rel, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 'owner', 1, 4096, '.', ?, ?)`,
      ).run('u_owner_v1', 'legacy_owner', 'Legacy Owner', hashPassword('owner-pass-123'), now, now);
      v1.prepare(
        `INSERT INTO users (id, username, email, display_name, password_hash, role, rwkv_enabled, storage_quota_mb, data_dir_rel, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 'user', 0, 512, 'users/u_user_v1', ?, ?)`,
      ).run('u_user_v1', 'legacy_user', 'Legacy User', hashPassword('user-pass-123'), now, now);
      v1.close();

      const store = new AuthStore(rootDir);
      try {
        const owner = store.getUserById('u_owner_v1');
        const user = store.getUserById('u_user_v1');
        assert.equal(owner?.tier, 'vip');
        assert.equal(owner?.effective_tier, 'vip');
        assert.equal(owner?.max_topics, null);
        assert.equal(user?.tier, 'free');
        assert.equal(user?.effective_tier, 'free');
        assert.equal(user?.max_topics, 200);

        const verRow = store.db
          .prepare("SELECT value FROM auth_meta WHERE key = 'schema_version'")
          .get() as { value: string };
        assert.equal(verRow.value, '2');

        assert.equal(isRwkvAllowedForUser({ role: 'user', rwkv_enabled: true }, 'per-user'), true);
        assert.equal(isRwkvAllowedForUser({ role: 'user', rwkv_enabled: false }, 'per-user'), false);
      } finally {
        store.close();
      }
    }, 'symbiote-auth-v1v2-');
  });

  it('enforces owner-only admin routes, per-user permissions, tier quotas, license code redemption, and expiry fallback over HTTP', async () => {
    await withTempDir(async (rootDir) => {
      const authStore = new AuthStore(rootDir);
      const owner = authStore.bootstrapOwner({
        username: 'site_owner',
        password: 'owner-strong-pass',
        claimRootDataDir: true,
      });
      const storePool = new StorePool({ authStore, rwkvPolicy: 'per-user', maxActive: 4 });
      const handler = createMultiUserApiHandler({
        authStore,
        storePool,
        authMode: 'open',
        rwkvPolicy: 'per-user',
      });

      try {
        await withServer(handler, async (baseUrl) => {
          // Unauthenticated blocked on admin
          const anonAdmin = await httpJson(baseUrl, '/api/admin/overview');
          assert.equal(anonAdmin.status, 401);

          // Owner logs in
          const ownerLogin = await httpJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { identifier: owner.username, password: 'owner-strong-pass' },
          });
          assert.equal(ownerLogin.status, 200);
          const ownerCookie = extractCookiePair(ownerLogin.headers);

          // Regular user Alice registers
          const regAlice = await httpJson<{
            user: { id: string; tier: string; effective_tier: string; rwkv_enabled: boolean };
            capabilities: { rwkv_enabled: boolean };
          }>(baseUrl, '/api/auth/register', {
            method: 'POST',
            body: { username: 'alice_tier', password: 'alice-password-123' },
          });
          assert.equal(regAlice.status, 201);
          assert.equal(regAlice.body.data?.user.effective_tier, 'free');
          assert.equal(regAlice.body.data?.capabilities.rwkv_enabled, false);
          const aliceId = regAlice.body.data!.user.id;
          const aliceCookie = extractCookiePair(regAlice.headers);

          // Regular user cannot call any /api/admin/* route
          const aliceAdmin = await httpJson(baseUrl, '/api/admin/overview', { cookie: aliceCookie });
          assert.equal(aliceAdmin.status, 403);
          const aliceLicCreate = await httpJson(baseUrl, '/api/admin/licenses', {
            method: 'POST',
            cookie: aliceCookie,
            body: { grant_tier: 'vip' },
          });
          assert.equal(aliceLicCreate.status, 403);

          // Owner inspects overview
          const overviewRes = await httpJson<{
            stats: { total_users: number; active_users: number };
            users: Array<{ id: string; username: string }>;
          }>(baseUrl, '/api/admin/overview', { cookie: ownerCookie });
          assert.equal(overviewRes.status, 200);
          assert.equal(overviewRes.body.data?.stats.total_users, 2);

          // Owner self-protection: cannot disable or demote self
          const selfDisable = await httpJson(baseUrl, `/api/admin/users/${owner.id}`, {
            method: 'PATCH',
            cookie: ownerCookie,
            body: { disabled: true },
          });
          assert.equal(selfDisable.status, 403);

          // Measure initial usage (starter pack topics/cards exist after init)
          const usageBefore = await httpJson<{
            topics_count: number;
            cards_count: number;
            storage_bytes: number;
            max_topics: number | null;
          }>(baseUrl, '/api/auth/usage', { cookie: aliceCookie });
          assert.equal(usageBefore.status, 200);
          const initialTopics = usageBefore.body.data!.topics_count;
          const initialCards = usageBefore.body.data!.cards_count;

          // Owner sets strict custom cap on Alice: exactly current count + 1 topic and current count + 0 cards
          const capPatch = await httpJson(baseUrl, `/api/admin/users/${aliceId}`, {
            method: 'PATCH',
            cookie: ownerCookie,
            body: {
              max_topics: initialTopics + 1,
              max_cards: Math.max(1, initialCards),
            },
          });
          assert.equal(capPatch.status, 200);

          // Creating 1st extra topic succeeds; 2nd topic hits QUOTA_TOPICS_EXCEEDED (403)
          const t1 = await httpJson<{ id: string }>(baseUrl, '/api/topics', {
            method: 'POST',
            cookie: aliceCookie,
            body: { title: 'Quota Topic 1', body: 'Allowed within cap.' },
          });
          assert.equal(t1.status, 201);

          const t2Blocked = await httpJson(baseUrl, '/api/topics', {
            method: 'POST',
            cookie: aliceCookie,
            body: { title: 'Quota Topic 2', body: 'Should be blocked by tier cap.' },
          });
          assert.equal(t2Blocked.status, 403);

          // Existing read/snapshot still works seamlessly even at quota limit
          const snapAtCap = await httpJson(baseUrl, '/api/snapshot', { cookie: aliceCookie });
          assert.equal(snapAtCap.status, 200);

          // Card creation blocked when at max_cards
          const cardBlocked = await httpJson(baseUrl, '/api/cards', {
            method: 'POST',
            cookie: aliceCookie,
            body: {
              topic_id: t1.body.data!.id,
              kind: 'qa',
              front: 'Q?',
              back: 'A',
            },
          });
          assert.equal(cardBlocked.status, 403);

          // Owner generates 2 license codes: one VIP+RWKV code for Alice, one to test revocation
          const genRes = await httpJson<{ licenses: Array<{ code: string }> }>(
            baseUrl,
            '/api/admin/licenses',
            {
              method: 'POST',
              cookie: ownerCookie,
              body: {
                count: 2,
                grant_tier: 'vip',
                grant_rwkv: true,
                grant_max_topics: -1,
                grant_max_cards: -1,
                duration_days: 30,
                max_uses: 1,
                note: 'VIP 内测码',
              },
            },
          );
          assert.equal(genRes.status, 201);
          assert.equal(genRes.body.data!.licenses.length, 2);
          const code1 = genRes.body.data!.licenses[0]!.code;
          const code2 = genRes.body.data!.licenses[1]!.code;

          // Alice redeems code1 -> instantly upgrades to VIP, unlimited topics/cards, RWKV enabled under per-user policy
          const redeemRes = await httpJson<{
            auth: {
              user: { effective_tier: string; rwkv_enabled: boolean; max_topics: number | null };
              capabilities: { rwkv_enabled: boolean };
            };
          }>(baseUrl, '/api/auth/redeem', {
            method: 'POST',
            cookie: aliceCookie,
            body: { code: code1.toLowerCase() },
          });
          assert.equal(redeemRes.status, 200);
          assert.equal(redeemRes.body.data?.auth.user.effective_tier, 'vip');
          assert.equal(redeemRes.body.data?.auth.user.rwkv_enabled, true);
          assert.equal(redeemRes.body.data?.auth.user.max_topics, null);
          assert.equal(redeemRes.body.data?.auth.capabilities.rwkv_enabled, true);

          // Duplicate redemption of exhausted code rejected
          const dupRedeem = await httpJson(baseUrl, '/api/auth/redeem', {
            method: 'POST',
            cookie: aliceCookie,
            body: { code: code1 },
          });
          assert.equal(dupRedeem.status, 403);

          // Previously blocked topic & card creation now succeed!
          const t2NowOk = await httpJson(baseUrl, '/api/topics', {
            method: 'POST',
            cookie: aliceCookie,
            body: { title: 'VIP Unlocked Topic', body: 'Unlocked via license code.' },
          });
          assert.equal(t2NowOk.status, 201);

          const cardNowOk = await httpJson(baseUrl, '/api/cards', {
            method: 'POST',
            cookie: aliceCookie,
            body: {
              topic_id: t1.body.data!.id,
              kind: 'qa',
              front: 'VIP Q?',
              back: 'VIP A',
            },
          });
          assert.equal(cardNowOk.status, 201);

          // Owner revokes code2 -> Alice cannot redeem it
          const revokeCode2 = await httpJson(
            baseUrl,
            `/api/admin/licenses/${encodeURIComponent(code2)}`,
            { method: 'DELETE', cookie: ownerCookie },
          );
          assert.equal(revokeCode2.status, 200);
          const redeemRevoked = await httpJson(baseUrl, '/api/auth/redeem', {
            method: 'POST',
            cookie: aliceCookie,
            body: { code: code2 },
          });
          assert.equal(redeemRevoked.status, 403);

          // Timed tier expiration smoothly falls back to free without deleting user data
          const expirePatch = await httpJson(baseUrl, `/api/admin/users/${aliceId}`, {
            method: 'PATCH',
            cookie: ownerCookie,
            body: { tier_expires_at: Date.now() - 10_000 },
          });
          assert.equal(expirePatch.status, 200);
          const meExpired = await httpJson<{
            user: { tier: string; effective_tier: string; max_topics: number | null };
          }>(baseUrl, '/api/auth/me', { cookie: aliceCookie });
          assert.equal(meExpired.body.data?.user.tier, 'vip');
          assert.equal(meExpired.body.data?.user.effective_tier, 'free');
          assert.equal(meExpired.body.data?.user.max_topics, 200);

          // Owner disables Alice -> session immediately invalidated
          const disableAlice = await httpJson(baseUrl, `/api/admin/users/${aliceId}`, {
            method: 'PATCH',
            cookie: ownerCookie,
            body: { disabled: true },
          });
          assert.equal(disableAlice.status, 200);
          const aliceAfterDisable = await httpJson(baseUrl, '/api/snapshot', {
            cookie: aliceCookie,
          });
          assert.equal(aliceAfterDisable.status, 401);

          // Owner re-enables Alice & resets password
          await httpJson(baseUrl, `/api/admin/users/${aliceId}`, {
            method: 'PATCH',
            cookie: ownerCookie,
            body: { disabled: false },
          });
          const resetPass = await httpJson(
            baseUrl,
            `/api/admin/users/${aliceId}/reset-password`,
            {
              method: 'POST',
              cookie: ownerCookie,
              body: { new_password: 'alice-reset-pass-999' },
            },
          );
          assert.equal(resetPass.status, 200);

          const loginOldPass = await httpJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { identifier: 'alice_tier', password: 'alice-password-123' },
          });
          assert.equal(loginOldPass.status, 401);

          const loginNewPass = await httpJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { identifier: 'alice_tier', password: 'alice-reset-pass-999' },
          });
          assert.equal(loginNewPass.status, 200);
        });
      } finally {
        await storePool.closeAll();
        authStore.close();
      }
    }, 'symbiote-admin-http-');
  });
});
