import { DAY_MS, USER_TIER_DEFAULTS } from '../../shared/constants.ts';
import type {
  AdminOverviewPayload,
  AdminUserItem,
  AuthMode,
  AuthRole,
  RwkvPolicy,
  UserTier,
} from '../../shared/types.ts';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors.ts';
import {
  assertUserTier,
  hashPassword,
  mapUserRow,
  toPublicAuthUser,
  validatePassword,
  validateStorageQuotaMb,
  type AuthStoreContext,
  type AuthUserRecord,
  type RawAdminUserRow,
} from './authCodec.ts';
import { countLicenseRedemptions, listLicenseCodes } from './licenseService.ts';

export interface AdminUpdateUserPatch {
  tier?: UserTier;
  apply_tier_defaults?: boolean;
  tier_expires_at?: number | null;
  tier_duration_days?: number | null;
  rwkv_enabled?: boolean;
  storage_quota_mb?: number;
  max_topics?: number | null | 'default';
  max_cards?: number | null | 'default';
  role?: AuthRole;
  disabled?: boolean;
}

export function listAdminUsers(ctx: AuthStoreContext, now = Date.now()): AdminUserItem[] {
  const rows = ctx
    .stmt(
      `SELECT u.*,
              COUNT(CASE WHEN s.expires_at > ? THEN 1 END) AS active_sessions,
              MAX(s.last_seen_at) AS last_seen_at
       FROM users u
       LEFT JOIN sessions s ON s.user_id = u.id
       GROUP BY u.id
       ORDER BY CASE WHEN u.role = 'owner' THEN 0 ELSE 1 END, u.created_at DESC`,
    )
    .all(now) as unknown as RawAdminUserRow[];

  return rows.map((row) => {
    const rec = mapUserRow(row, now);
    return {
      ...toPublicAuthUser(rec),
      data_dir_rel: rec.data_dir_rel,
      disabled: rec.disabled_at !== null,
      disabled_at: rec.disabled_at,
      updated_at: rec.updated_at,
      active_sessions: Number(row.active_sessions ?? 0),
      last_seen_at:
        row.last_seen_at !== null && row.last_seen_at !== undefined ? Number(row.last_seen_at) : null,
    };
  });
}

function resolveCapPatch(
  patchVal: number | null | 'default' | undefined,
  existingOverride: number | null,
  resetToTierDefault: boolean,
  maxAllowed: number,
  errMsg: string,
): number | null {
  if (patchVal === undefined) {
    return resetToTierDefault ? null : existingOverride;
  }
  if (patchVal === 'default') return null;
  if (patchVal === null) return -1;
  const cap = Math.round(patchVal);
  if (!Number.isFinite(cap) || cap < 1 || cap > maxAllowed) {
    throw new ValidationError(errMsg);
  }
  return cap;
}

export function adminUpdateUser(
  ctx: AuthStoreContext,
  actorUserId: string,
  targetUserId: string,
  patch: AdminUpdateUserPatch,
): AuthUserRecord {
  const existing = ctx.getUserById(targetUserId);
  if (!existing) {
    throw new NotFoundError('目标用户不存在');
  }

  if (actorUserId === targetUserId) {
    if (patch.disabled === true) {
      throw new ForbiddenError('不能停用当前登录的管理员账号');
    }
    if (patch.role && patch.role !== 'owner') {
      throw new ForbiddenError('不能取消当前登录账号的 Owner 管理员身份');
    }
  }

  const now = Date.now();
  const nextRole: AuthRole = patch.role ?? existing.role;
  const nextTier: UserTier = patch.tier ? assertUserTier(patch.tier) : existing.tier;
  const tierChanged = patch.tier !== undefined && nextTier !== existing.tier;
  const tierDefaults = USER_TIER_DEFAULTS[nextTier];
  const resetToTierDefaults = tierChanged && patch.apply_tier_defaults !== false;

  let nextTierExpiresAt = existing.tier_expires_at;
  if (patch.tier_duration_days !== undefined) {
    if (patch.tier_duration_days === null) {
      nextTierExpiresAt = null;
    } else {
      const days = Math.round(patch.tier_duration_days);
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        throw new ValidationError('等级有效天数须在 1–3650 之间，或留空表示永久');
      }
      nextTierExpiresAt = now + days * DAY_MS;
    }
  } else if (patch.tier_expires_at !== undefined) {
    nextTierExpiresAt = patch.tier_expires_at;
  } else if (tierChanged && nextTier === 'free') {
    nextTierExpiresAt = null;
  }

  const nextStorageMb =
    patch.storage_quota_mb !== undefined
      ? validateStorageQuotaMb(patch.storage_quota_mb)
      : resetToTierDefaults
        ? tierDefaults.storage_quota_mb
        : existing.storage_quota_mb;

  const nextMaxTopicsOverride = resolveCapPatch(
    patch.max_topics,
    existing.max_topics_override,
    resetToTierDefaults,
    1_000_000,
    '文档上限须为正整数或留空/无上限',
  );

  const nextMaxCardsOverride = resolveCapPatch(
    patch.max_cards,
    existing.max_cards_override,
    resetToTierDefaults,
    5_000_000,
    '卡片上限须为正整数或留空/无上限',
  );

  const nextRwkvFlag =
    patch.rwkv_enabled !== undefined ? (patch.rwkv_enabled ? 1 : 0) : existing.rwkv_enabled ? 1 : 0;

  const nextDisabledAt =
    patch.disabled !== undefined ? (patch.disabled ? now : null) : existing.disabled_at;

  return ctx.inTx(() => {
    ctx
      .stmt(
        `UPDATE users
         SET role = ?,
             tier = ?,
             tier_expires_at = ?,
             rwkv_enabled = ?,
             storage_quota_mb = ?,
             max_topics_override = ?,
             max_cards_override = ?,
             disabled_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextRole,
        nextTier,
        nextTierExpiresAt,
        nextRwkvFlag,
        nextStorageMb,
        nextMaxTopicsOverride,
        nextMaxCardsOverride,
        nextDisabledAt,
        now,
        targetUserId,
      );

    if (patch.disabled === true) {
      ctx.revokeAllUserSessions(targetUserId);
    }

    const updated = ctx.getUserById(targetUserId);
    if (!updated) throw new NotFoundError('目标用户不存在');
    return updated;
  });
}

export function adminResetPassword(
  ctx: AuthStoreContext,
  actorUserId: string,
  targetUserId: string,
  newPassword: string,
): void {
  const existing = ctx.getUserById(targetUserId);
  if (!existing) throw new NotFoundError('目标用户不存在');
  const validated = validatePassword(newPassword);
  const nextHash = hashPassword(validated);
  const now = Date.now();
  ctx.inTx(() => {
    ctx
      .stmt('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(nextHash, now, targetUserId);
    if (actorUserId !== targetUserId) {
      ctx.revokeAllUserSessions(targetUserId);
    }
  });
}

export function getAdminOverview(
  ctx: AuthStoreContext,
  authMode: AuthMode,
  rwkvPolicy: RwkvPolicy,
): AdminOverviewPayload {
  const now = Date.now();
  const users = listAdminUsers(ctx, now);
  const licenses = listLicenseCodes(ctx);
  const tierCounts: Record<UserTier, number> = { free: 0, pro: 0, vip: 0 };
  let activeUsers = 0;
  let disabledUsers = 0;
  let rwkvAuthorizedUsers = 0;

  for (const u of users) {
    if (u.disabled) disabledUsers += 1;
    else activeUsers += 1;
    tierCounts[u.effective_tier] += 1;
    if (u.rwkv_enabled) rwkvAuthorizedUsers += 1;
  }

  let activeLicenses = 0;
  for (const l of licenses) {
    const expired = l.expires_at !== null && l.expires_at <= now;
    if (l.revoked_at === null && !expired && l.used_count < l.max_uses) {
      activeLicenses += 1;
    }
  }

  return {
    auth_mode: authMode,
    rwkv_policy: rwkvPolicy,
    stats: {
      total_users: users.length,
      active_users: activeUsers,
      disabled_users: disabledUsers,
      tier_counts: tierCounts,
      rwkv_authorized_users: rwkvAuthorizedUsers,
      active_licenses: activeLicenses,
      total_redemptions: countLicenseRedemptions(ctx),
    },
    users,
    licenses,
  };
}
