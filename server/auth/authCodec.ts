import crypto from 'node:crypto';
import type { StatementSync } from 'node:sqlite';
import { USER_TIER_DEFAULTS, USER_TIERS } from '../../shared/constants.ts';
import { isHostedMultiTenantMode, isLocalSingleUserMode } from '../../shared/runtimeMode.ts';
import type {
  AuthCapabilities,
  AuthMode,
  AuthRole,
  AuthStatusPayload,
  AuthUser,
  LicenseCodeItem,
  RwkvPolicy,
  UserTier,
} from '../../shared/types.ts';
import { ValidationError } from '../errors.ts';
import { sha256Hex } from '../lib/common.ts';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RESERVED_PUBLIC_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'lectio',
  'symbiote',
  'owner',
  'api',
  'auth',
  'users',
  'user',
  'support',
  'help',
  'null',
  'undefined',
]);

const VALID_USER_TIERS = new Set<string>(USER_TIERS);
const LICENSE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const TOUCH_THROTTLE_MS = 60_000;
export const TIER_RANK: Record<UserTier, number> = { free: 0, pro: 1, vip: 2 };

export interface AuthUserRecord extends AuthUser {
  data_dir_rel: string;
  disabled_at: number | null;
  updated_at: number;
  max_topics_override: number | null;
  max_cards_override: number | null;
}

export interface AuthStoreContext {
  stmt(sql: string): StatementSync;
  inTx<T>(fn: () => T): T;
  getUserById(userId: string): AuthUserRecord | null;
  revokeAllUserSessions(userId: string, exceptRawToken?: string): void;
}

export interface RawUserRow {
  id: string;
  username: string;
  email: string | null;
  email_verified_at: number | null;
  display_name: string;
  password_hash: string;
  role: string;
  tier?: string | null;
  tier_expires_at?: number | null;
  rwkv_enabled: number;
  storage_quota_mb: number;
  max_topics_override?: number | null;
  max_cards_override?: number | null;
  data_dir_rel: string;
  created_at: number;
  updated_at: number;
  disabled_at: number | null;
}

export interface RawAdminUserRow extends RawUserRow {
  active_sessions: number;
  last_seen_at: number | null;
}

export interface RawLicenseRow {
  code: string;
  note: string;
  grant_tier: string | null;
  grant_rwkv: number;
  grant_quota_mb: number | null;
  grant_max_topics: number | null;
  grant_max_cards: number | null;
  duration_days: number | null;
  max_uses: number;
  used_count: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
  created_by_username?: string | null;
}

export interface TableInfoRow {
  name: string;
}

export interface RawSessionJoinRow extends RawUserRow {
  session_token_hash: string;
  session_last_seen_at: number;
  session_expires_at: number;
}

export interface RawDeviceTokenJoinRow extends RawUserRow {
  device_token_id: string;
  device_token_last_used_at: number | null;
}

export interface RawDeviceTokenRow {
  id: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
}

export interface RawInviteRow {
  code: string;
  max_uses: number;
  used_count: number;
  expires_at: number | null;
}

export interface AuthCountRow {
  c: number;
}

export { sha256Hex };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

export const DUMMY_PASSWORD_HASH = hashPassword('symbiote-timing-guard-placeholder');

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number.parseInt(parts[1]!, 10);
  const r = Number.parseInt(parts[2]!, 10);
  const p = Number.parseInt(parts[3]!, 10);
  const salt = parts[4]!;
  const expectedHex = parts[5]!;
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length === 0) return false;
  try {
    const derived = crypto.scryptSync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function normalizeUsername(raw: string, opts?: { allowReserved?: boolean }): string {
  const normalized = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(normalized)) {
    throw new ValidationError('用户名须为 3–32 位小写字母、数字、下划线或短横线，且以字母或数字开头');
  }
  if (!opts?.allowReserved && RESERVED_PUBLIC_USERNAMES.has(normalized)) {
    throw new ValidationError('该用户名为系统保留名，请更换其他用户名');
  }
  return normalized;
}

export function normalizeOptionalEmail(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw new ValidationError('邮箱格式无效');
  }
  return normalized;
}

export function validatePassword(raw: string): string {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 128) {
    throw new ValidationError('密码长度须在 8–128 个字符之间');
  }
  return raw;
}

export function normalizeDisplayName(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  if (trimmed.length > 64) {
    throw new ValidationError('显示名称不能超过 64 个字符');
  }
  return trimmed;
}

export function normalizeUserTier(raw: string | null | undefined, fallback: UserTier = 'free'): UserTier {
  const val = (raw ?? '').trim().toLowerCase();
  if (VALID_USER_TIERS.has(val)) return val as UserTier;
  return fallback;
}

export function assertUserTier(raw: string): UserTier {
  const val = raw.trim().toLowerCase();
  if (!VALID_USER_TIERS.has(val)) {
    throw new ValidationError(`无效的会员等级: ${raw}（允许值: ${USER_TIERS.join(' | ')}）`);
  }
  return val as UserTier;
}

export function validateStorageQuotaMb(raw: number): number {
  const mb = Math.round(raw);
  if (!Number.isFinite(mb) || mb < 32 || mb > 1024 * 1024) {
    throw new ValidationError('存储配额须在 32–1048576 MB 之间');
  }
  return mb;
}

export function generateLicenseSegment(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += LICENSE_ALPHABET[bytes[i]! % LICENSE_ALPHABET.length];
  }
  return out;
}

export function isRwkvAllowedForUser(
  user: Pick<AuthUser, 'role' | 'rwkv_enabled'> | null,
  policy: RwkvPolicy,
): boolean {
  if (policy === 'disabled') return false;
  if (policy === 'all') return true;
  if (!user) return false;
  if (policy === 'per-user') return Boolean(user.rwkv_enabled);
  return user.role === 'owner' && Boolean(user.rwkv_enabled);
}

export function buildAuthCapabilities(
  authMode: AuthMode,
  rwkvPolicy: RwkvPolicy,
  user: AuthUser | null,
): AuthCapabilities {
  const hosted = isHostedMultiTenantMode(authMode);
  const local = isLocalSingleUserMode(authMode);
  return {
    hosted_multi_tenant: hosted,
    quota_enforced: hosted,
    rwkv_enabled: local ? true : isRwkvAllowedForUser(user, rwkvPolicy),
    rwkv_policy: local ? 'all' : rwkvPolicy,
    email_verification_enabled: false,
    registration_open: authMode === 'open' || authMode === 'invite',
    invite_required: authMode === 'invite',
  };
}

export function buildAuthStatus(
  authMode: AuthMode,
  rwkvPolicy: RwkvPolicy,
  user: AuthUser | null,
): AuthStatusPayload {
  const local = isLocalSingleUserMode(authMode);
  const authenticated = local ? true : Boolean(user);
  return {
    auth_mode: authMode,
    authenticated,
    user: local ? null : user,
    capabilities: buildAuthCapabilities(authMode, rwkvPolicy, user),
  };
}

function resolveNumericCap(override: number | null | undefined, tierDefault: number | null): number | null {
  if (override === -1) return null;
  if (override !== null && override !== undefined && Number.isFinite(Number(override)) && Number(override) > 0) {
    return Math.round(Number(override));
  }
  return tierDefault;
}

export function mapUserRow(row: RawUserRow, now = Date.now()): AuthUserRecord {
  const role: AuthRole = row.role === 'owner' ? 'owner' : 'user';
  const storedTier = normalizeUserTier(row.tier, role === 'owner' ? 'vip' : 'free');
  const tierExpiresAt =
    row.tier_expires_at !== null && row.tier_expires_at !== undefined
      ? Number(row.tier_expires_at)
      : null;
  const tierExpired = role !== 'owner' && tierExpiresAt !== null && tierExpiresAt <= now;
  const effectiveTier: UserTier = role === 'owner' ? 'vip' : tierExpired ? 'free' : storedTier;
  const tierDefaults = USER_TIER_DEFAULTS[effectiveTier];

  const maxTopicsOverride =
    row.max_topics_override !== null && row.max_topics_override !== undefined
      ? Number(row.max_topics_override)
      : null;
  const maxCardsOverride =
    row.max_cards_override !== null && row.max_cards_override !== undefined
      ? Number(row.max_cards_override)
      : null;

  const rawStorageMb = Number(row.storage_quota_mb || tierDefaults.storage_quota_mb);
  const storageQuotaMb =
    role === 'owner'
      ? Math.max(rawStorageMb, USER_TIER_DEFAULTS.vip.storage_quota_mb)
      : tierExpired
        ? USER_TIER_DEFAULTS.free.storage_quota_mb
        : rawStorageMb;

  const maxTopics =
    role === 'owner'
      ? null
      : tierExpired
        ? USER_TIER_DEFAULTS.free.max_topics
        : resolveNumericCap(maxTopicsOverride, tierDefaults.max_topics);

  const maxCards =
    role === 'owner'
      ? null
      : tierExpired
        ? USER_TIER_DEFAULTS.free.max_cards
        : resolveNumericCap(maxCardsOverride, tierDefaults.max_cards);

  return {
    id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name),
    email: row.email ? String(row.email) : null,
    email_verified: row.email_verified_at !== null && Number(row.email_verified_at) > 0,
    role,
    tier: storedTier,
    effective_tier: effectiveTier,
    tier_expires_at: tierExpiresAt,
    rwkv_enabled: Number(row.rwkv_enabled) === 1,
    storage_quota_mb: storageQuotaMb,
    max_topics: maxTopics,
    max_cards: maxCards,
    max_topics_override: maxTopicsOverride,
    max_cards_override: maxCardsOverride,
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    data_dir_rel: String(row.data_dir_rel),
    disabled_at: row.disabled_at !== null ? Number(row.disabled_at) : null,
  };
}

export function toPublicAuthUser(record: AuthUserRecord): AuthUser {
  return {
    id: record.id,
    username: record.username,
    display_name: record.display_name,
    email: record.email,
    email_verified: record.email_verified,
    role: record.role,
    tier: record.tier,
    effective_tier: record.effective_tier,
    tier_expires_at: record.tier_expires_at,
    rwkv_enabled: record.rwkv_enabled,
    storage_quota_mb: record.storage_quota_mb,
    max_topics: record.max_topics,
    max_cards: record.max_cards,
    created_at: record.created_at,
  };
}

export function mapLicenseRow(row: RawLicenseRow): LicenseCodeItem {
  return {
    code: String(row.code),
    note: String(row.note || ''),
    grant_tier: row.grant_tier ? normalizeUserTier(row.grant_tier) : null,
    grant_rwkv: Number(row.grant_rwkv) === 1,
    grant_quota_mb: row.grant_quota_mb !== null ? Number(row.grant_quota_mb) : null,
    grant_max_topics: row.grant_max_topics !== null ? Number(row.grant_max_topics) : null,
    grant_max_cards: row.grant_max_cards !== null ? Number(row.grant_max_cards) : null,
    duration_days: row.duration_days !== null ? Number(row.duration_days) : null,
    max_uses: Number(row.max_uses),
    used_count: Number(row.used_count),
    expires_at: row.expires_at !== null ? Number(row.expires_at) : null,
    revoked_at: row.revoked_at !== null ? Number(row.revoked_at) : null,
    created_at: Number(row.created_at),
    created_by_username: row.created_by_username ? String(row.created_by_username) : null,
  };
}
