import type { IncomingMessage, ServerResponse } from 'node:http';
import { USER_TIERS } from '../../shared/constants.ts';
import { isHostedMultiTenantMode } from '../../shared/runtimeMode.ts';
import type { AuthMode, AuthRole, RwkvPolicy, UserTier } from '../../shared/types.ts';
import { toPublicAuthUser, type AuthStore } from '../auth/authStore.ts';
import type { StorePool } from '../auth/storePool.ts';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../errors.ts';
import type { RequestAuthResult } from './authRoutes.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalBoolean,
  optionalEnum,
  optionalNumber,
  optionalString,
  readJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';

export interface AdminRoutesContext {
  authStore: AuthStore;
  storePool: StorePool;
  authMode: AuthMode;
  rwkvPolicy: RwkvPolicy;
}

function optionalNullableNumber(
  obj: Record<string, unknown>,
  key: string,
  label = key,
): number | null | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new ValidationError(`${label}必须是有限数字或 null`);
  }
  return val;
}

function optionalCapPatch(
  obj: Record<string, unknown>,
  key: string,
  label = key,
): number | null | 'default' | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (val === null || val === 'default') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  throw new ValidationError(`${label}必须是正整数、null（无上限）或 'default'`);
}

function optionalNullableTier(
  obj: Record<string, unknown>,
  key: string,
): UserTier | null | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  return optionalEnum(obj, key, USER_TIERS, key) ?? null;
}

export async function handleAdminRoutes(
  ctx: AdminRoutesContext,
  auth: RequestAuthResult,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith('/api/admin/')) {
    return false;
  }

  if (!isHostedMultiTenantMode(ctx.authMode)) {
    return false;
  }

  if (!auth.user) {
    throw new UnauthorizedError('请先登录管理员账号');
  }
  if (auth.user.role !== 'owner') {
    throw new ForbiddenError('仅 Owner 管理员可访问后台控制台');
  }

  const { authStore, storePool, authMode, rwkvPolicy } = ctx;

  if (method === 'GET' && pathname === '/api/admin/overview') {
    sendJson(res, 200, {
      ok: true,
      data: authStore.getAdminOverview(authMode, rwkvPolicy),
    });
    return true;
  }

  const userPatchMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && userPatchMatch) {
    const targetUserId = decodePathParam(userPatchMatch[1]!, 'user_id');
    const body = assertJsonObject(await readJsonBody(req));
    const role = optionalEnum(body, 'role', ['owner', 'user'] as const, 'role') as AuthRole | undefined;
    const tier = optionalEnum(body, 'tier', USER_TIERS, 'tier');
    const updated = authStore.adminUpdateUser(auth.user.id, targetUserId, {
      tier,
      apply_tier_defaults: optionalBoolean(body, 'apply_tier_defaults', 'apply_tier_defaults'),
      tier_expires_at: optionalNullableNumber(body, 'tier_expires_at', 'tier_expires_at'),
      tier_duration_days: optionalNullableNumber(body, 'tier_duration_days', 'tier_duration_days'),
      rwkv_enabled: optionalBoolean(body, 'rwkv_enabled', 'rwkv_enabled'),
      storage_quota_mb: optionalNumber(body, 'storage_quota_mb', 'storage_quota_mb'),
      max_topics: optionalCapPatch(body, 'max_topics', 'max_topics'),
      max_cards: optionalCapPatch(body, 'max_cards', 'max_cards'),
      role,
      disabled: optionalBoolean(body, 'disabled', 'disabled'),
    });

    if (body.disabled === true || body.rwkv_enabled !== undefined) {
      await storePool.evictUser(targetUserId);
    }

    sendJson(res, 200, {
      ok: true,
      data: {
        user: toPublicAuthUser(updated),
        overview: authStore.getAdminOverview(authMode, rwkvPolicy),
      },
    });
    return true;
  }

  const revokeSessionsMatch = /^\/api\/admin\/users\/([^/]+)\/revoke-sessions$/.exec(pathname);
  if (method === 'POST' && revokeSessionsMatch) {
    const targetUserId = decodePathParam(revokeSessionsMatch[1]!, 'user_id');
    const target = authStore.getUserById(targetUserId);
    if (!target) {
      throw new ValidationError('目标用户不存在');
    }
    if (targetUserId === auth.user.id) {
      authStore.revokeAllUserSessions(targetUserId, auth.rawSessionToken);
    } else {
      authStore.revokeAllUserSessions(targetUserId);
      await storePool.evictUser(targetUserId);
    }
    sendJson(res, 200, {
      ok: true,
      data: {
        revoked: true,
        overview: authStore.getAdminOverview(authMode, rwkvPolicy),
      },
    });
    return true;
  }

  const resetPassMatch = /^\/api\/admin\/users\/([^/]+)\/reset-password$/.exec(pathname);
  if (method === 'POST' && resetPassMatch) {
    const targetUserId = decodePathParam(resetPassMatch[1]!, 'user_id');
    const body = assertJsonObject(await readJsonBody(req));
    const newPassword = requireString(body, 'new_password', '新密码');
    authStore.adminResetPassword(auth.user.id, targetUserId, newPassword);
    sendJson(res, 200, { ok: true, data: { updated: true } });
    return true;
  }

  if (method === 'POST' && pathname === '/api/admin/licenses') {
    const body = assertJsonObject(await readJsonBody(req));
    const licenses = authStore.createLicenseCodes(auth.user.id, {
      count: optionalNumber(body, 'count', '生成数量'),
      prefix: optionalString(body, 'prefix', '前缀'),
      note: optionalString(body, 'note', '备注'),
      grant_tier: optionalNullableTier(body, 'grant_tier'),
      grant_rwkv: optionalBoolean(body, 'grant_rwkv', 'grant_rwkv'),
      grant_quota_mb: optionalNullableNumber(body, 'grant_quota_mb', 'grant_quota_mb'),
      grant_max_topics: optionalNullableNumber(body, 'grant_max_topics', 'grant_max_topics'),
      grant_max_cards: optionalNullableNumber(body, 'grant_max_cards', 'grant_max_cards'),
      duration_days: optionalNullableNumber(body, 'duration_days', 'duration_days'),
      max_uses: optionalNumber(body, 'max_uses', 'max_uses'),
      expires_in_days: optionalNullableNumber(body, 'expires_in_days', 'expires_in_days'),
    });
    sendJson(res, 201, {
      ok: true,
      data: {
        licenses,
        overview: authStore.getAdminOverview(authMode, rwkvPolicy),
      },
    });
    return true;
  }

  const revokeLicenseMatch = /^\/api\/admin\/licenses\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && revokeLicenseMatch) {
    const code = decodePathParam(revokeLicenseMatch[1]!, 'license_code');
    const revoked = authStore.revokeLicenseCode(code);
    sendJson(res, 200, {
      ok: true,
      data: {
        revoked,
        overview: authStore.getAdminOverview(authMode, rwkvPolicy),
      },
    });
    return true;
  }

  return false;
}
