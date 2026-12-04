import crypto from 'node:crypto';
import { DAY_MS, USER_TIER_DEFAULTS } from '../../shared/constants.ts';
import type { LicenseCodeItem, UserTier } from '../../shared/types.ts';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../errors.ts';
import {
  assertUserTier,
  generateLicenseSegment,
  mapLicenseRow,
  normalizeUserTier,
  TIER_RANK,
  validateStorageQuotaMb,
  type AuthCountRow,
  type AuthStoreContext,
  type AuthUserRecord,
  type RawInviteRow,
  type RawLicenseRow,
} from './authCodec.ts';

export interface CreateInviteCodeOptions {
  maxUses?: number;
  expiresInHours?: number;
}

export interface CreatedInviteCode {
  code: string;
  max_uses: number;
  expires_at: number | null;
  created_at: number;
}

export interface CreateLicenseCodesInput {
  count?: number;
  prefix?: string;
  note?: string;
  grant_tier?: UserTier | null;
  grant_rwkv?: boolean;
  grant_quota_mb?: number | null;
  grant_max_topics?: number | null;
  grant_max_cards?: number | null;
  duration_days?: number | null;
  max_uses?: number;
  expires_in_days?: number | null;
}

export interface LicenseRedemptionOutcome {
  user: AuthUserRecord;
  applied: {
    code: string;
    grant_tier: UserTier | null;
    grant_rwkv: boolean;
    grant_quota_mb: number | null;
    tier_expires_at: number | null;
  };
}

export function createInviteCode(
  ctx: AuthStoreContext,
  createdByUserId: string,
  opts?: CreateInviteCodeOptions,
): CreatedInviteCode {
  const maxUses = Math.max(1, Math.min(100, Math.round(opts?.maxUses ?? 1)));
  const now = Date.now();
  const expiresAt =
    opts?.expiresInHours && Number.isFinite(opts.expiresInHours) && opts.expiresInHours > 0
      ? now + Math.round(opts.expiresInHours * 3600 * 1000)
      : null;
  const code = `SYM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

  ctx
    .stmt(
      `INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, created_at)
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    .run(code, createdByUserId, maxUses, expiresAt, now);

  return {
    code,
    max_uses: maxUses,
    expires_at: expiresAt,
    created_at: now,
  };
}

/**
 * 校验并原子扣减 1 次邀请码额度；需在调用方事务内执行，确保注册失败时自动回滚。
 */
export function consumeInviteCode(ctx: AuthStoreContext, inviteCode: string, now: number): void {
  const invite = ctx
    .stmt('SELECT code, max_uses, used_count, expires_at FROM invite_codes WHERE code = ?')
    .get(inviteCode) as unknown as RawInviteRow | undefined;
  if (!invite) {
    throw new ForbiddenError('邀请码无效', 'INVITE_INVALID');
  }
  if (invite.expires_at !== null && Number(invite.expires_at) <= now) {
    throw new ForbiddenError('邀请码已过期', 'INVITE_EXPIRED');
  }
  if (Number(invite.used_count) >= Number(invite.max_uses)) {
    throw new ForbiddenError('邀请码已达到使用次数上限', 'INVITE_EXHAUSTED');
  }
  ctx.stmt('UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ?').run(inviteCode);
}

export function createLicenseCodes(
  ctx: AuthStoreContext,
  createdByUserId: string,
  input: CreateLicenseCodesInput,
): LicenseCodeItem[] {
  const count = Math.max(1, Math.min(50, Math.round(input.count ?? 1)));
  const grantTier = input.grant_tier ? assertUserTier(input.grant_tier) : null;
  const grantRwkv = Boolean(input.grant_rwkv);
  const grantQuotaMb =
    input.grant_quota_mb !== undefined && input.grant_quota_mb !== null
      ? validateStorageQuotaMb(input.grant_quota_mb)
      : null;
  const grantMaxTopics =
    input.grant_max_topics !== undefined && input.grant_max_topics !== null
      ? Math.round(input.grant_max_topics)
      : null;
  const grantMaxCards =
    input.grant_max_cards !== undefined && input.grant_max_cards !== null
      ? Math.round(input.grant_max_cards)
      : null;

  if (
    !grantTier &&
    !grantRwkv &&
    grantQuotaMb === null &&
    grantMaxTopics === null &&
    grantMaxCards === null
  ) {
    throw new ValidationError('授权码至少需要配置一项权益（目标等级、RWKV 权限或配额上限）');
  }

  if (grantMaxTopics !== null && grantMaxTopics !== -1 && (grantMaxTopics < 1 || grantMaxTopics > 1_000_000)) {
    throw new ValidationError('文档上限须为正整数或 -1（无上限）');
  }
  if (grantMaxCards !== null && grantMaxCards !== -1 && (grantMaxCards < 1 || grantMaxCards > 5_000_000)) {
    throw new ValidationError('卡片上限须为正整数或 -1（无上限）');
  }

  const durationDays =
    input.duration_days !== undefined && input.duration_days !== null
      ? Math.round(input.duration_days)
      : null;
  if (durationDays !== null && (!Number.isFinite(durationDays) || durationDays < 1 || durationDays > 3650)) {
    throw new ValidationError('权益有效天数须在 1–3650 之间，或留空表示永久');
  }

  const maxUses = Math.max(1, Math.min(10000, Math.round(input.max_uses ?? 1)));
  const note = (input.note ?? '').trim().slice(0, 120);
  const rawPrefix = (input.prefix ?? 'SYM').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  const prefix = rawPrefix || 'SYM';
  const now = Date.now();
  const expiresAt =
    input.expires_in_days !== undefined && input.expires_in_days !== null
      ? (() => {
          const d = Math.round(input.expires_in_days);
          if (!Number.isFinite(d) || d < 1 || d > 3650) {
            throw new ValidationError('授权码过期天数须在 1–3650 之间');
          }
          return now + d * DAY_MS;
        })()
      : null;

  const creator = ctx.getUserById(createdByUserId);
  const created: LicenseCodeItem[] = [];

  return ctx.inTx(() => {
    const insertStmt = ctx.stmt(
      `INSERT INTO license_codes (
        code, note, grant_tier, grant_rwkv, grant_quota_mb, grant_max_topics, grant_max_cards,
        duration_days, max_uses, used_count, expires_at, revoked_at, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
    );

    for (let i = 0; i < count; i += 1) {
      const code = `${prefix}-${generateLicenseSegment(4)}-${generateLicenseSegment(4)}-${generateLicenseSegment(4)}`;
      insertStmt.run(
        code,
        note,
        grantTier,
        grantRwkv ? 1 : 0,
        grantQuotaMb,
        grantMaxTopics,
        grantMaxCards,
        durationDays,
        maxUses,
        expiresAt,
        createdByUserId,
        now,
      );
      created.push({
        code,
        note,
        grant_tier: grantTier,
        grant_rwkv: grantRwkv,
        grant_quota_mb: grantQuotaMb,
        grant_max_topics: grantMaxTopics,
        grant_max_cards: grantMaxCards,
        duration_days: durationDays,
        max_uses: maxUses,
        used_count: 0,
        expires_at: expiresAt,
        revoked_at: null,
        created_at: now,
        created_by_username: creator?.username ?? null,
      });
    }
    return created;
  });
}

export function listLicenseCodes(ctx: AuthStoreContext): LicenseCodeItem[] {
  const rows = ctx
    .stmt(
      `SELECT l.*, u.username AS created_by_username
       FROM license_codes l
       LEFT JOIN users u ON u.id = l.created_by
       ORDER BY l.created_at DESC, l.code ASC`,
    )
    .all() as unknown as RawLicenseRow[];
  return rows.map(mapLicenseRow);
}

export function countLicenseRedemptions(ctx: AuthStoreContext): number {
  const row = ctx
    .stmt('SELECT COUNT(*) AS c FROM license_redemptions')
    .get() as unknown as AuthCountRow | undefined;
  return Number(row?.c ?? 0);
}

export function revokeLicenseCode(
  ctx: AuthStoreContext,
  rawCode: string,
): { code: string; revoked_at: number } {
  const code = rawCode.trim().toUpperCase();
  if (!code) throw new ValidationError('授权码不能为空');
  const now = Date.now();
  const res = ctx
    .stmt('UPDATE license_codes SET revoked_at = ? WHERE code = ? AND revoked_at IS NULL')
    .run(now, code);
  if (Number(res.changes ?? 0) === 0) {
    const exists = ctx
      .stmt('SELECT revoked_at FROM license_codes WHERE code = ?')
      .get(code) as { revoked_at: number | null } | undefined;
    if (!exists) throw new NotFoundError('授权码不存在');
    return { code, revoked_at: Number(exists.revoked_at ?? now) };
  }
  return { code, revoked_at: now };
}

function mergeOverrideCap(current: number | null, grant: number | null): number | null {
  if (grant === null) return current;
  if (grant === -1 || current === -1) return -1;
  return Math.max(current ?? 0, grant);
}

export function redeemLicenseCode(
  ctx: AuthStoreContext,
  userId: string,
  rawCode: string,
): LicenseRedemptionOutcome {
  const code = rawCode.trim().toUpperCase();
  if (!code || code.length > 64) {
    throw new ValidationError('请输入有效的授权码');
  }
  const now = Date.now();

  return ctx.inTx(() => {
    const user = ctx.getUserById(userId);
    if (!user) throw new NotFoundError('账号不存在');
    if (user.disabled_at !== null) {
      throw new ForbiddenError('账号已被停用，无法兑换授权码');
    }

    const lic = ctx
      .stmt('SELECT * FROM license_codes WHERE code = ?')
      .get(code) as unknown as RawLicenseRow | undefined;
    if (!lic) {
      throw new NotFoundError('授权码无效，请核对后重试', 'LICENSE_INVALID');
    }
    if (lic.revoked_at !== null) {
      throw new ForbiddenError('该授权码已被管理员作废', 'LICENSE_REVOKED');
    }
    if (lic.expires_at !== null && Number(lic.expires_at) <= now) {
      throw new ForbiddenError('该授权码已过期', 'LICENSE_EXPIRED');
    }
    if (Number(lic.used_count) >= Number(lic.max_uses)) {
      throw new ForbiddenError('该授权码已达到使用次数上限', 'LICENSE_EXHAUSTED');
    }

    const alreadyUsed = ctx
      .stmt('SELECT id FROM license_redemptions WHERE code = ? AND user_id = ?')
      .get(code, userId);
    if (alreadyUsed) {
      throw new ConflictError('你已经兑换过该授权码，无需重复兑换', 'LICENSE_ALREADY_REDEEMED');
    }

    const grantTier = lic.grant_tier ? normalizeUserTier(lic.grant_tier) : null;
    const grantRwkv = Number(lic.grant_rwkv) === 1;
    const grantQuotaMb = lic.grant_quota_mb !== null ? Number(lic.grant_quota_mb) : null;
    const grantMaxTopics = lic.grant_max_topics !== null ? Number(lic.grant_max_topics) : null;
    const grantMaxCards = lic.grant_max_cards !== null ? Number(lic.grant_max_cards) : null;
    const durationDays = lic.duration_days !== null ? Number(lic.duration_days) : null;

    let nextTier = user.effective_tier;
    let nextTierExpiresAt = user.tier_expires_at;
    if (grantTier) {
      const currentActiveRank = TIER_RANK[user.effective_tier];
      const targetRank = TIER_RANK[grantTier];
      if (targetRank >= currentActiveRank) {
        nextTier = grantTier;
        if (durationDays === null) {
          nextTierExpiresAt = null;
        } else {
          const baseMs =
            user.effective_tier === grantTier &&
            user.tier_expires_at !== null &&
            user.tier_expires_at > now
              ? user.tier_expires_at
              : now;
          // If user already held permanent grant of same tier, preserve permanence
          nextTierExpiresAt =
            user.effective_tier === grantTier && user.tier_expires_at === null && user.tier === grantTier
              ? null
              : baseMs + durationDays * DAY_MS;
        }
      }
    }

    let nextStorageMb = user.storage_quota_mb;
    if (grantTier) {
      nextStorageMb = Math.max(nextStorageMb, USER_TIER_DEFAULTS[grantTier].storage_quota_mb);
    }
    if (grantQuotaMb !== null) {
      nextStorageMb = Math.max(nextStorageMb, grantQuotaMb);
    }

    const nextRwkvFlag = user.rwkv_enabled || grantRwkv ? 1 : 0;
    const nextMaxTopicsOverride = mergeOverrideCap(user.max_topics_override, grantMaxTopics);
    const nextMaxCardsOverride = mergeOverrideCap(user.max_cards_override, grantMaxCards);

    ctx.stmt('UPDATE license_codes SET used_count = used_count + 1 WHERE code = ?').run(code);
    ctx
      .stmt('INSERT INTO license_redemptions (id, code, user_id, redeemed_at) VALUES (?, ?, ?, ?)')
      .run(`lr_${crypto.randomBytes(8).toString('hex')}`, code, userId, now);

    ctx
      .stmt(
        `UPDATE users
         SET tier = ?,
             tier_expires_at = ?,
             rwkv_enabled = ?,
             storage_quota_mb = ?,
             max_topics_override = ?,
             max_cards_override = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTier,
        nextTierExpiresAt,
        nextRwkvFlag,
        nextStorageMb,
        nextMaxTopicsOverride,
        nextMaxCardsOverride,
        now,
        userId,
      );

    const updated = ctx.getUserById(userId);
    if (!updated) throw new NotFoundError('账号不存在');
    return {
      user: updated,
      applied: {
        code,
        grant_tier: grantTier,
        grant_rwkv: grantRwkv,
        grant_quota_mb: grantQuotaMb,
        tier_expires_at: updated.tier_expires_at,
      },
    };
  });
}
