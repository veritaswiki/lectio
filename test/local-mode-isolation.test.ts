import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import { buildAuthCapabilities, buildAuthStatus, type AuthUserRecord } from '../server/auth/authCodec.ts';
import type { AuthStore } from '../server/auth/authStore.ts';
import type { StorePool } from '../server/auth/storePool.ts';
import { handleAdminRoutes, type AdminRoutesContext } from '../server/http/adminRoutes.ts';
import {
  AuthRateLimiter,
  handleAuthRoutes,
  type AuthRoutesContext,
  type RequestAuthResult,
} from '../server/http/authRoutes.ts';
import {
  hasHostedAccountSession,
  isHostedMultiTenantMode,
  isHostedOwnerAdmin,
  isLocalSingleUserMode,
  requiresHostedSignIn,
  resolveRuntimeDeploymentMode,
  shouldShowHostedAccountUi,
  shouldShowHostedAdminUi,
} from '../shared/runtimeMode.ts';
import type { AuthMode, AuthStatusPayload, AuthUser } from '../shared/types.ts';
import {
  getVisibleSections,
  matchSettingsSearch,
  normalizeSystemTab,
  type CoreSystemTab,
} from '../src/features/system/settingsSearchIndex.ts';

function makeAuthUser(role: 'user' | 'owner', rwkvEnabled = false): AuthUser {
  return {
    id: role === 'owner' ? 'usr_owner_demo' : 'usr_member_demo',
    username: role === 'owner' ? 'demo_owner' : 'demo_member',
    display_name: role === 'owner' ? 'Demo Owner' : 'Demo Member',
    email: null,
    email_verified: false,
    role,
    tier: role === 'owner' ? 'vip' : 'free',
    effective_tier: role === 'owner' ? 'vip' : 'free',
    tier_expires_at: null,
    rwkv_enabled: rwkvEnabled,
    storage_quota_mb: role === 'owner' ? 10240 : 256,
    max_topics: role === 'owner' ? null : 200,
    max_cards: role === 'owner' ? null : 2000,
    created_at: 1_700_000_000_000,
  };
}

function makeAuthUserRecord(role: 'user' | 'owner'): AuthUserRecord {
  const base = makeAuthUser(role, role === 'owner');
  return {
    ...base,
    data_dir_rel: `users/${base.id}`,
    disabled_at: null,
    updated_at: base.created_at,
    max_topics_override: null,
    max_cards_override: null,
  };
}

function createMockRequest(): IncomingMessage {
  return {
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

describe('shared/runtimeMode.ts local vs hosted mode isolation', () => {
  it('classifies all AuthMode values accurately', () => {
    const cases: Array<{
      mode: AuthMode;
      local: boolean;
      hosted: boolean;
      deployment: 'local' | 'hosted';
    }> = [
      { mode: 'off', local: true, hosted: false, deployment: 'local' },
      { mode: 'single', local: false, hosted: true, deployment: 'hosted' },
      { mode: 'invite', local: false, hosted: true, deployment: 'hosted' },
      { mode: 'open', local: false, hosted: true, deployment: 'hosted' },
    ];

    for (const c of cases) {
      assert.equal(isLocalSingleUserMode(c.mode), c.local);
      assert.equal(isHostedMultiTenantMode(c.mode), c.hosted);
      assert.equal(resolveRuntimeDeploymentMode(c.mode), c.deployment);
    }
  });

  it('evaluates session, sign-in, account UI, and admin UI predicates across all AuthStatusPayload states', () => {
    const localStatus = buildAuthStatus('off', 'all', null);
    const hostedAnon = buildAuthStatus('invite', 'disabled', null);
    const hostedUser = buildAuthStatus('open', 'per-user', makeAuthUser('user'));
    const hostedOwner = buildAuthStatus('single', 'owner-only', makeAuthUser('owner', true));

    // null / undefined
    for (const missing of [null, undefined] as const) {
      assert.equal(hasHostedAccountSession(missing), false);
      assert.equal(isHostedOwnerAdmin(missing), false);
      assert.equal(requiresHostedSignIn(missing), false);
      assert.equal(shouldShowHostedAccountUi(missing), false);
      assert.equal(shouldShowHostedAdminUi(missing), false);
    }

    // local single-user mode
    assert.equal(hasHostedAccountSession(localStatus), false);
    assert.equal(isHostedOwnerAdmin(localStatus), false);
    assert.equal(requiresHostedSignIn(localStatus), false);
    assert.equal(shouldShowHostedAccountUi(localStatus), false);
    assert.equal(shouldShowHostedAdminUi(localStatus), false);

    // hosted unauthenticated
    assert.equal(hasHostedAccountSession(hostedAnon), false);
    assert.equal(isHostedOwnerAdmin(hostedAnon), false);
    assert.equal(requiresHostedSignIn(hostedAnon), true);
    assert.equal(shouldShowHostedAccountUi(hostedAnon), false);
    assert.equal(shouldShowHostedAdminUi(hostedAnon), false);

    // hosted regular user
    assert.equal(hasHostedAccountSession(hostedUser), true);
    assert.equal(isHostedOwnerAdmin(hostedUser), false);
    assert.equal(requiresHostedSignIn(hostedUser), false);
    assert.equal(shouldShowHostedAccountUi(hostedUser), true);
    assert.equal(shouldShowHostedAdminUi(hostedUser), false);

    // hosted owner admin
    assert.equal(hasHostedAccountSession(hostedOwner), true);
    assert.equal(isHostedOwnerAdmin(hostedOwner), true);
    assert.equal(requiresHostedSignIn(hostedOwner), false);
    assert.equal(shouldShowHostedAccountUi(hostedOwner), true);
    assert.equal(shouldShowHostedAdminUi(hostedOwner), true);
  });
});

describe('server/auth/authCodec.ts capability flags', () => {
  it('sets hosted_multi_tenant and quota_enforced to false in local mode and true in hosted modes', () => {
    const regularUser = makeAuthUser('user', false);
    const ownerUser = makeAuthUser('owner', true);

    const localCaps = buildAuthCapabilities('off', 'disabled', ownerUser);
    assert.deepEqual(localCaps, {
      hosted_multi_tenant: false,
      quota_enforced: false,
      rwkv_enabled: true,
      rwkv_policy: 'all',
      email_verification_enabled: false,
      registration_open: false,
      invite_required: false,
    });

    const singleCaps = buildAuthCapabilities('single', 'owner-only', ownerUser);
    assert.deepEqual(singleCaps, {
      hosted_multi_tenant: true,
      quota_enforced: true,
      rwkv_enabled: true,
      rwkv_policy: 'owner-only',
      email_verification_enabled: false,
      registration_open: false,
      invite_required: false,
    });

    const inviteCaps = buildAuthCapabilities('invite', 'disabled', regularUser);
    assert.deepEqual(inviteCaps, {
      hosted_multi_tenant: true,
      quota_enforced: true,
      rwkv_enabled: false,
      rwkv_policy: 'disabled',
      email_verification_enabled: false,
      registration_open: true,
      invite_required: true,
    });

    const openCaps = buildAuthCapabilities('open', 'per-user', regularUser);
    assert.deepEqual(openCaps, {
      hosted_multi_tenant: true,
      quota_enforced: true,
      rwkv_enabled: false,
      rwkv_policy: 'per-user',
      email_verification_enabled: false,
      registration_open: true,
      invite_required: false,
    });

    const localStatus = buildAuthStatus('off', 'disabled', ownerUser);
    assert.equal(localStatus.auth_mode, 'off');
    assert.equal(localStatus.authenticated, true);
    assert.equal(localStatus.user, null);
    assert.equal(localStatus.capabilities.hosted_multi_tenant, false);
    assert.equal(localStatus.capabilities.quota_enforced, false);

    const hostedStatus = buildAuthStatus('invite', 'owner-only', ownerUser);
    assert.equal(hostedStatus.auth_mode, 'invite');
    assert.equal(hostedStatus.authenticated, true);
    assert.equal(hostedStatus.user?.id, ownerUser.id);
    assert.equal(hostedStatus.capabilities.hosted_multi_tenant, true);
    assert.equal(hostedStatus.capabilities.quota_enforced, true);
  });
});

describe('backend route gating in local single-user mode', () => {
  it('allows GET /api/auth/me and blocks hosted-only auth/admin routes when authMode is off', async () => {
    const authCtx: AuthRoutesContext = {
      authStore: {} as AuthStore,
      authMode: 'off',
      rwkvPolicy: 'all',
      rateLimiter: new AuthRateLimiter(),
    };
    const adminCtx: AdminRoutesContext = {
      authStore: {} as AuthStore,
      storePool: {} as StorePool,
      authMode: 'off',
      rwkvPolicy: 'all',
    };
    const anonAuth: RequestAuthResult = { user: null, via: 'none' };
    const ownerAuth: RequestAuthResult = { user: makeAuthUserRecord('owner'), via: 'session' };

    // GET /api/auth/me stays active in local mode
    const meReq = createMockRequest();
    const meMock = createMockResponse(meReq);
    const meHandled = await handleAuthRoutes(authCtx, anonAuth, meReq, meMock.res, 'GET', '/api/auth/me');
    assert.equal(meHandled, true);
    assert.equal(meMock.getStatus(), 200);
    const parsed = JSON.parse(meMock.getBody()) as { ok: boolean; data: AuthStatusPayload };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.auth_mode, 'off');
    assert.equal(parsed.data.authenticated, true);
    assert.equal(parsed.data.user, null);
    assert.equal(parsed.data.capabilities.hosted_multi_tenant, false);
    assert.equal(parsed.data.capabilities.quota_enforced, false);

    // Hosted-only auth endpoints return false in local mode
    const registerReq = createMockRequest();
    const registerMock = createMockResponse(registerReq);
    assert.equal(
      await handleAuthRoutes(authCtx, anonAuth, registerReq, registerMock.res, 'POST', '/api/auth/register'),
      false,
    );

    const redeemReq = createMockRequest();
    const redeemMock = createMockResponse(redeemReq);
    assert.equal(
      await handleAuthRoutes(authCtx, ownerAuth, redeemReq, redeemMock.res, 'POST', '/api/auth/redeem'),
      false,
    );

    // Hosted-only admin endpoints return false in local mode even if an owner auth object is passed
    const overviewReq = createMockRequest();
    const overviewMock = createMockResponse(overviewReq);
    assert.equal(
      await handleAdminRoutes(adminCtx, ownerAuth, overviewReq, overviewMock.res, 'GET', '/api/admin/overview'),
      false,
    );

    const licensesReq = createMockRequest();
    const licensesMock = createMockResponse(licensesReq);
    assert.equal(
      await handleAdminRoutes(adminCtx, ownerAuth, licensesReq, licensesMock.res, 'POST', '/api/admin/licenses'),
      false,
    );
  });
});

describe('src/features/system/settingsSearchIndex.ts local vs hosted UI visibility', () => {
  it('hides account and admin tabs and search hits in local mode while exposing them in hosted mode', () => {
    const localStatus = buildAuthStatus('off', 'all', null);
    const hostedUserStatus = buildAuthStatus('open', 'disabled', makeAuthUser('user'));
    const hostedOwnerStatus = buildAuthStatus('invite', 'owner-only', makeAuthUser('owner', true));

    // Local mode: only core sections
    const localSections = getVisibleSections(localStatus).map((s) => s.id);
    assert.deepEqual(localSections, ['appearance', 'reading', 'engine', 'data']);
    assert.equal(normalizeSystemTab('account', localStatus), 'appearance');
    assert.equal(normalizeSystemTab('admin', localStatus), 'appearance');
    assert.equal(normalizeSystemTab('engine', localStatus), 'engine');

    const localVisibleIds = new Set<CoreSystemTab>(localSections);
    const localAccountSearch = matchSettingsSearch('account', localVisibleIds, 'mixed');
    assert.equal(localAccountSearch.totalMatches, 0);
    const localAdminSearch = matchSettingsSearch('admin', localVisibleIds, 'mixed');
    assert.equal(localAdminSearch.totalMatches, 0);

    // Hosted regular user: account visible, admin hidden
    const userSections = getVisibleSections(hostedUserStatus).map((s) => s.id);
    assert.deepEqual(userSections, ['appearance', 'reading', 'engine', 'data', 'account']);
    assert.equal(normalizeSystemTab('account', hostedUserStatus), 'account');
    assert.equal(normalizeSystemTab('admin', hostedUserStatus), 'appearance');

    const userVisibleIds = new Set<CoreSystemTab>(userSections);
    const userAccountSearch = matchSettingsSearch('account', userVisibleIds, 'mixed');
    assert.ok(userAccountSearch.matchedIds.has('account.quota'));
    assert.equal(matchSettingsSearch('admin', userVisibleIds, 'mixed').totalMatches, 0);

    // Hosted owner: both account and admin visible
    const ownerSections = getVisibleSections(hostedOwnerStatus).map((s) => s.id);
    assert.deepEqual(ownerSections, ['appearance', 'reading', 'engine', 'data', 'account', 'admin']);
    assert.equal(normalizeSystemTab('account', hostedOwnerStatus), 'account');
    assert.equal(normalizeSystemTab('admin', hostedOwnerStatus), 'admin');

    const ownerVisibleIds = new Set<CoreSystemTab>(ownerSections);
    const ownerAdminSearch = matchSettingsSearch('admin', ownerVisibleIds, 'mixed');
    assert.ok(ownerAdminSearch.matchedIds.has('admin.all'));
  });
});
