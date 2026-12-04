import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { USER_TIER_DEFAULTS } from '../../shared/constants.ts';
import type {
  AdminOverviewPayload, AdminUserItem, AuthDeviceTokenItem,
  AuthMode, AuthRole, LicenseCodeItem, RwkvPolicy, UserTier,
} from '../../shared/types.ts';
import { getDefaultDataDir, getSessionTtlMs } from '../config.ts';
import {
  ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError,
} from '../errors.ts';
import * as adminSvc from './adminService.ts';
import type { AdminUpdateUserPatch } from './adminService.ts';
import * as codec from './authCodec.ts';
import type {
  AuthCountRow, AuthStoreContext, AuthUserRecord, RawDeviceTokenJoinRow,
  RawDeviceTokenRow, RawSessionJoinRow, RawUserRow, TableInfoRow,
} from './authCodec.ts';
import * as licenseSvc from './licenseService.ts';
import type {
  CreatedInviteCode, CreateInviteCodeOptions, CreateLicenseCodesInput, LicenseRedemptionOutcome,
} from './licenseService.ts';

export {
  assertUserTier, buildAuthCapabilities, buildAuthStatus, hashPassword, isRwkvAllowedForUser,
  normalizeDisplayName, normalizeOptionalEmail, normalizeUsername, normalizeUserTier,
  sha256Hex, toPublicAuthUser, validatePassword, verifyPassword,
  type AuthStoreContext, type AuthUserRecord,
} from './authCodec.ts';
export type { AdminUpdateUserPatch } from './adminService.ts';
export type {
  CreatedInviteCode, CreateInviteCodeOptions, CreateLicenseCodesInput, LicenseRedemptionOutcome,
} from './licenseService.ts';

export interface RegisterUserInput {
  username: string;
  password: string;
  display_name?: string;
  email?: string | null;
  invite_code?: string;
}

export interface BootstrapOwnerInput {
  username: string;
  password: string;
  display_name?: string;
  email?: string | null;
  /** 将现有数据根目录 `.` 绑定给 Owner（避免新用户或重新迁移丢失历史库）。 */
  claimRootDataDir?: boolean;
  /** 预留个人 RWKV 能力位；实际生效仍受全局 LECTIO_RWKV_POLICY / SYMBIOTE_RWKV_POLICY 策略控制。 */
  rwkvEnabled?: boolean;
}

export interface AuthStoreOptions {
  sessionTtlMs?: number;
}

const STMT_CACHE_MAX = 128;

const AUTH_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS auth_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email               TEXT UNIQUE COLLATE NOCASE,
    email_verified_at   INTEGER,
    display_name        TEXT NOT NULL,
    password_hash       TEXT NOT NULL,
    role                TEXT NOT NULL DEFAULT 'user',
    tier                TEXT NOT NULL DEFAULT 'free',
    tier_expires_at     INTEGER,
    rwkv_enabled        INTEGER NOT NULL DEFAULT 0,
    storage_quota_mb    INTEGER NOT NULL DEFAULT 256,
    max_topics_override INTEGER,
    max_cards_override  INTEGER,
    data_dir_rel        TEXT NOT NULL UNIQUE,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    disabled_at         INTEGER
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash    TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent    TEXT NOT NULL DEFAULT '',
    ip_hint       TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    last_seen_at  INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_exp  ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS device_tokens (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label         TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,
    scopes        TEXT NOT NULL DEFAULT 'sync,api',
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER,
    revoked_at    INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);
  CREATE TABLE IF NOT EXISTS invite_codes (
    code          TEXT PRIMARY KEY,
    created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
    max_uses      INTEGER NOT NULL DEFAULT 1,
    used_count    INTEGER NOT NULL DEFAULT 0,
    expires_at    INTEGER,
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS email_verifications (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email         TEXT NOT NULL,
    purpose       TEXT NOT NULL,
    code_hash     TEXT NOT NULL,
    expires_at    INTEGER NOT NULL,
    consumed_at   INTEGER,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verifications(user_id);
  CREATE TABLE IF NOT EXISTS license_codes (
    code              TEXT PRIMARY KEY,
    note              TEXT NOT NULL DEFAULT '',
    grant_tier        TEXT,
    grant_rwkv        INTEGER NOT NULL DEFAULT 0,
    grant_quota_mb    INTEGER,
    grant_max_topics  INTEGER,
    grant_max_cards   INTEGER,
    duration_days     INTEGER,
    max_uses          INTEGER NOT NULL DEFAULT 1,
    used_count        INTEGER NOT NULL DEFAULT 0,
    expires_at        INTEGER,
    revoked_at        INTEGER,
    created_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_license_codes_created ON license_codes(created_at DESC);
  CREATE TABLE IF NOT EXISTS license_redemptions (
    id          TEXT PRIMARY KEY,
    code        TEXT NOT NULL REFERENCES license_codes(code) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redeemed_at INTEGER NOT NULL,
    UNIQUE(code, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_license_redemptions_user ON license_redemptions(user_id);
`;

const INSERT_USER_SQL = `INSERT INTO users (
  id, username, email, email_verified_at, display_name, password_hash,
  role, tier, tier_expires_at, rwkv_enabled, storage_quota_mb,
  max_topics_override, max_cards_override, data_dir_rel, created_at, updated_at, disabled_at
) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, ?, ?, ?, NULL)`;

const V2_OPTIONAL_COLUMNS = [
  'tier_expires_at',
  'max_topics_override',
  'max_cards_override',
] as const;

/**
 * 轻量多用户认证与配额注册表（单库 `<rootDir>/auth.sqlite`，零外部依赖）。
 * 负责连接/迁移/预编译语句 LRU 缓存、账号/会话/设备令牌仓库，并统一聚合邀请码、授权码与管理员能力。
 */
export class AuthStore implements AuthStoreContext {
  readonly rootDir: string;
  readonly dbPath: string;
  readonly db: DatabaseSync;
  readonly sessionTtlMs: number;

  private readonly stmtCache = new Map<string, StatementSync>();
  private txDepth = 0;
  private savepointSeq = 0;

  constructor(rootDir?: string, options?: AuthStoreOptions) {
    this.rootDir = path.resolve(rootDir || getDefaultDataDir());
    fs.mkdirSync(this.rootDir, { recursive: true });
    this.dbPath = path.join(this.rootDir, 'auth.sqlite');
    this.sessionTtlMs = options?.sessionTtlMs ?? getSessionTtlMs();
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    this.initSchema();
    this.pruneExpiredSessions();
  }

  /** 有界 LRU 预编译语句池，消除高频认证/管理查询的重复 `db.prepare()` 开销。 */
  stmt(sql: string): StatementSync {
    const cached = this.stmtCache.get(sql);
    if (cached) {
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, cached);
      return cached;
    }
    if (this.stmtCache.size >= STMT_CACHE_MAX) {
      const oldest = this.stmtCache.keys().next().value;
      if (oldest) this.stmtCache.delete(oldest);
    }
    const prepared = this.db.prepare(sql);
    this.stmtCache.set(sql, prepared);
    return prepared;
  }

  /** 可重入同步事务：顶层使用 `BEGIN IMMEDIATE`，嵌套层自动降级为 `SAVEPOINT`。 */
  inTx<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const sp = isOuter ? '' : `auth_sp_${++this.savepointSeq}`;
    this.db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore secondary rollback failure
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  private initSchema(): void {
    this.db.exec(AUTH_SCHEMA_SQL);

    // Idempotent v1 -> v2 column migration for existing auth.sqlite instances
    const existingCols = new Set(
      (this.stmt('PRAGMA table_info(users)').all() as unknown as TableInfoRow[]).map((c) =>
        String(c.name),
      ),
    );
    if (!existingCols.has('tier')) {
      this.db.exec("ALTER TABLE users ADD COLUMN tier TEXT NOT NULL DEFAULT 'free'");
      this.db.exec("UPDATE users SET tier = 'vip' WHERE role = 'owner'");
    }
    for (const col of V2_OPTIONAL_COLUMNS) {
      if (!existingCols.has(col)) {
        this.db.exec(`ALTER TABLE users ADD COLUMN ${col} INTEGER`);
      }
    }

    this.stmt(
      'INSERT INTO auth_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run('schema_version', '2');
  }

  close(): void {
    this.stmtCache.clear();
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  countUsers(): number {
    const row = this.stmt('SELECT COUNT(*) AS c FROM users').get() as unknown as AuthCountRow | undefined;
    return Number(row?.c ?? 0);
  }

  hasOwner(): boolean {
    const row = this.stmt(
      "SELECT COUNT(*) AS c FROM users WHERE role = 'owner' AND disabled_at IS NULL",
    ).get() as unknown as AuthCountRow | undefined;
    return Number(row?.c ?? 0) > 0;
  }

  getUserById(userId: string): AuthUserRecord | null {
    const row = this.stmt('SELECT * FROM users WHERE id = ?').get(userId) as unknown as
      | RawUserRow
      | undefined;
    return row ? codec.mapUserRow(row) : null;
  }

  getUserByUsername(username: string): AuthUserRecord | null {
    const row = this.stmt('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(
      username.trim().toLowerCase(),
    ) as unknown as RawUserRow | undefined;
    return row ? codec.mapUserRow(row) : null;
  }

  resolveUserDataDir(user: Pick<AuthUserRecord, 'data_dir_rel'>): string {
    const rel = user.data_dir_rel.trim();
    if (!rel) throw new ForbiddenError('无效的用户数据目录映射');
    const resolved = path.resolve(this.rootDir, rel);
    if (resolved !== this.rootDir && !resolved.startsWith(this.rootDir + path.sep)) {
      throw new ForbiddenError('用户数据目录超出允许范围');
    }
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
  }

  private assertUniqueIdentity(username: string, email: string | null, usernameTakenMsg: string): void {
    if (this.stmt('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username)) {
      throw new ConflictError(usernameTakenMsg, 'USERNAME_TAKEN');
    }
    if (email && this.stmt('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email)) {
      throw new ConflictError('该邮箱已被注册', 'EMAIL_TAKEN');
    }
  }

  private insertAndLoadUser(
    userId: string,
    username: string,
    email: string | null,
    displayName: string,
    passwordHash: string,
    role: AuthRole,
    tier: UserTier,
    rwkvFlag: number,
    storageQuotaMb: number,
    dataDirRel: string,
    now: number,
    loadErr: string,
  ): AuthUserRecord {
    this.stmt(INSERT_USER_SQL).run(
      userId, username, email, displayName, passwordHash,
      role, tier, rwkvFlag, storageQuotaMb, dataDirRel, now, now,
    );
    const created = this.getUserById(userId);
    if (!created) throw new Error(loadErr);
    this.resolveUserDataDir(created);
    return created;
  }

  /**
   * 显式引导创建 Owner 账号（仅由本机运维 CLI 调用，绝不经公网注册触发）。
   */
  bootstrapOwner(input: BootstrapOwnerInput): AuthUserRecord {
    const username = codec.normalizeUsername(input.username, { allowReserved: true });
    const passwordHash = codec.hashPassword(codec.validatePassword(input.password));
    const email = codec.normalizeOptionalEmail(input.email);
    const displayName = codec.normalizeDisplayName(input.display_name, username);
    const now = Date.now();
    const userId = `u_${crypto.randomBytes(9).toString('hex')}`;
    const claimRoot = input.claimRootDataDir !== false;
    const rwkvFlag = input.rwkvEnabled === false ? 0 : 1;

    return this.inTx(() => {
      this.assertUniqueIdentity(username, email, '该用户名已存在');
      const dataDirRel = claimRoot ? '.' : `users/${userId}`;
      if (claimRoot && this.stmt("SELECT id FROM users WHERE data_dir_rel = '.'").get()) {
        throw new ConflictError('根目录历史数据已绑定到其他 Owner 账号', 'ROOT_DIR_CLAIMED');
      }
      return this.insertAndLoadUser(
        userId, username, email, displayName, passwordHash, 'owner', 'vip',
        rwkvFlag, USER_TIER_DEFAULTS.vip.storage_quota_mb, dataDirRel, now,
        'Failed to load newly created owner account',
      );
    });
  }

  /**
   * 公开 / 邀请码注册普通用户：永远分配独立子目录 `users/<id>`、`role='user'`、`tier='free'`、`rwkv_enabled=0`。
   */
  registerUser(authMode: AuthMode, input: RegisterUserInput): AuthUserRecord {
    if (authMode === 'off' || authMode === 'single') {
      throw new ForbiddenError('当前服务未开放自主注册', 'REGISTRATION_CLOSED');
    }

    const username = codec.normalizeUsername(input.username);
    const passwordHash = codec.hashPassword(codec.validatePassword(input.password));
    const email = codec.normalizeOptionalEmail(input.email);
    const displayName = codec.normalizeDisplayName(input.display_name, username);
    const inviteCode = (input.invite_code ?? '').trim();

    if (authMode === 'invite' && !inviteCode) {
      throw new ValidationError('当前处于邀请制注册模式，请输入邀请码');
    }

    const now = Date.now();
    const userId = `u_${crypto.randomBytes(9).toString('hex')}`;

    return this.inTx(() => {
      if (authMode === 'invite') {
        licenseSvc.consumeInviteCode(this, inviteCode, now);
      }
      this.assertUniqueIdentity(username, email, '该用户名已被占用，请更换');
      return this.insertAndLoadUser(
        userId, username, email, displayName, passwordHash, 'user', 'free',
        0, USER_TIER_DEFAULTS.free.storage_quota_mb, `users/${userId}`, now,
        'Failed to load newly registered user',
      );
    });
  }

  /**
   * 支持用户名或已绑定邮箱登录；账号不存在时仍执行常数时间校验，降低用户名枚举侧信道。
   */
  authenticatePassword(identifier: string, password: string): AuthUserRecord {
    const trimmed = identifier.trim().toLowerCase();
    if (!trimmed || typeof password !== 'string' || password.length === 0) {
      throw new UnauthorizedError('用户名或密码错误', 'INVALID_CREDENTIALS');
    }

    const row = trimmed.includes('@')
      ? (this.stmt(
          'SELECT * FROM users WHERE email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE LIMIT 1',
        ).get(trimmed, trimmed) as unknown as RawUserRow | undefined)
      : (this.stmt('SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1').get(
          trimmed,
        ) as unknown as RawUserRow | undefined);

    if (!row) {
      codec.verifyPassword(password, codec.DUMMY_PASSWORD_HASH);
      throw new UnauthorizedError('用户名或密码错误', 'INVALID_CREDENTIALS');
    }
    if (!codec.verifyPassword(password, String(row.password_hash))) {
      throw new UnauthorizedError('用户名或密码错误', 'INVALID_CREDENTIALS');
    }
    if (row.disabled_at !== null) {
      throw new ForbiddenError('该账号已被停用，请联系管理员', 'ACCOUNT_DISABLED');
    }
    return codec.mapUserRow(row);
  }

  createSession(
    userId: string,
    meta?: { userAgent?: string; ipHint?: string },
  ): { rawToken: string; expiresAt: number } {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + this.sessionTtlMs;
    const ua = (meta?.userAgent ?? '').slice(0, 240);
    const ip = (meta?.ipHint ?? '').slice(0, 64);

    this.stmt(
      `INSERT INTO sessions (token_hash, user_id, user_agent, ip_hint, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(codec.sha256Hex(rawToken), userId, ua, ip, now, now, expiresAt);

    return { rawToken, expiresAt };
  }

  resolveSession(rawToken: string): AuthUserRecord | null {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;
    const tokenHash = codec.sha256Hex(trimmed);
    const now = Date.now();

    const row = this.stmt(
      `SELECT u.*,
              s.token_hash AS session_token_hash,
              s.last_seen_at AS session_last_seen_at,
              s.expires_at AS session_expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    ).get(tokenHash) as unknown as RawSessionJoinRow | undefined;

    if (!row) return null;
    if (Number(row.session_expires_at) <= now) {
      this.stmt('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    if (row.disabled_at !== null) return null;

    if (now - Number(row.session_last_seen_at) >= codec.TOUCH_THROTTLE_MS) {
      this.stmt('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(
        now, now + this.sessionTtlMs, tokenHash,
      );
    }
    return codec.mapUserRow(row);
  }

  revokeSession(rawToken: string): void {
    const trimmed = rawToken.trim();
    if (!trimmed) return;
    this.stmt('DELETE FROM sessions WHERE token_hash = ?').run(codec.sha256Hex(trimmed));
  }

  revokeAllUserSessions(userId: string, exceptRawToken?: string): void {
    if (exceptRawToken?.trim()) {
      this.stmt('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
        userId, codec.sha256Hex(exceptRawToken.trim()),
      );
      return;
    }
    this.stmt('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  pruneExpiredSessions(now = Date.now()): number {
    const res = this.stmt('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    return Number(res.changes ?? 0);
  }

  updateProfile(
    userId: string,
    patch: { display_name?: string; email?: string | null },
  ): AuthUserRecord {
    const existing = this.getUserById(userId);
    if (!existing) throw new NotFoundError('账号不存在');

    const nextDisplayName =
      patch.display_name !== undefined
        ? codec.normalizeDisplayName(patch.display_name, existing.username)
        : existing.display_name;
    const hasEmailPatch = patch.email !== undefined;
    const nextEmail = hasEmailPatch ? codec.normalizeOptionalEmail(patch.email) : existing.email;
    const emailChanged = hasEmailPatch && nextEmail !== existing.email;
    const now = Date.now();

    return this.inTx(() => {
      if (emailChanged && nextEmail) {
        const taken = this.stmt(
          'SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?',
        ).get(nextEmail, userId);
        if (taken) throw new ConflictError('该邮箱已被其他账号绑定', 'EMAIL_TAKEN');
      }

      if (emailChanged) {
        this.stmt(
          'UPDATE users SET display_name = ?, email = ?, email_verified_at = NULL, updated_at = ? WHERE id = ?',
        ).run(nextDisplayName, nextEmail, now, userId);
      } else {
        this.stmt('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(
          nextDisplayName, now, userId,
        );
      }

      const updated = this.getUserById(userId);
      if (!updated) throw new NotFoundError('账号不存在');
      return updated;
    });
  }

  changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    keepRawSessionToken?: string,
  ): void {
    const row = this.stmt('SELECT * FROM users WHERE id = ?').get(userId) as unknown as
      | RawUserRow
      | undefined;
    if (!row) throw new NotFoundError('账号不存在');
    if (!codec.verifyPassword(currentPassword, String(row.password_hash))) {
      throw new UnauthorizedError('当前密码不正确', 'INVALID_CURRENT_PASSWORD');
    }
    const nextHash = codec.hashPassword(codec.validatePassword(newPassword));
    const now = Date.now();

    this.inTx(() => {
      this.stmt('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        nextHash, now, userId,
      );
      this.revokeAllUserSessions(userId, keepRawSessionToken);
    });
  }

  listDeviceTokens(userId: string): AuthDeviceTokenItem[] {
    const rows = this.stmt(
      `SELECT id, label, created_at, last_used_at
       FROM device_tokens
       WHERE user_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`,
    ).all(userId) as unknown as RawDeviceTokenRow[];
    return rows.map((r) => ({
      id: String(r.id),
      label: String(r.label),
      created_at: Number(r.created_at),
      last_used_at: r.last_used_at !== null ? Number(r.last_used_at) : null,
    }));
  }

  createDeviceToken(
    userId: string,
    rawLabel: string,
  ): { item: AuthDeviceTokenItem; token: string } {
    const label = rawLabel.trim();
    if (!label || label.length > 64) {
      throw new ValidationError('设备名称长度须在 1–64 个字符之间');
    }
    const id = `dt_${crypto.randomBytes(8).toString('hex')}`;
    const token = `sym_${crypto.randomBytes(32).toString('hex')}`;
    const now = Date.now();

    this.stmt(
      `INSERT INTO device_tokens (id, user_id, label, token_hash, scopes, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, 'sync,api', ?, NULL, NULL)`,
    ).run(id, userId, label, codec.sha256Hex(token), now);

    return { item: { id, label, created_at: now, last_used_at: null }, token };
  }

  revokeDeviceToken(userId: string, tokenId: string): { deleted: string } {
    const res = this.stmt(
      'UPDATE device_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
    ).run(Date.now(), tokenId, userId);
    if (Number(res.changes ?? 0) === 0) {
      throw new NotFoundError('设备令牌不存在或已吊销');
    }
    return { deleted: tokenId };
  }

  resolveDeviceToken(rawToken: string): AuthUserRecord | null {
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith('sym_')) return null;
    const now = Date.now();

    const row = this.stmt(
      `SELECT u.*,
              d.id AS device_token_id,
              d.last_used_at AS device_token_last_used_at
       FROM device_tokens d
       JOIN users u ON u.id = d.user_id
       WHERE d.token_hash = ? AND d.revoked_at IS NULL`,
    ).get(codec.sha256Hex(trimmed)) as unknown as RawDeviceTokenJoinRow | undefined;

    if (!row || row.disabled_at !== null) return null;

    const lastUsed =
      row.device_token_last_used_at !== null ? Number(row.device_token_last_used_at) : 0;
    if (now - lastUsed >= codec.TOUCH_THROTTLE_MS) {
      this.stmt('UPDATE device_tokens SET last_used_at = ? WHERE id = ?').run(
        now, row.device_token_id,
      );
    }
    return codec.mapUserRow(row);
  }

  // ── Delegated Invite / License & Owner Admin Domains ──────────────────────

  createInviteCode(createdByUserId: string, opts?: CreateInviteCodeOptions): CreatedInviteCode {
    return licenseSvc.createInviteCode(this, createdByUserId, opts);
  }

  listAdminUsers(now = Date.now()): AdminUserItem[] {
    return adminSvc.listAdminUsers(this, now);
  }

  adminUpdateUser(actorUserId: string, targetUserId: string, patch: AdminUpdateUserPatch): AuthUserRecord {
    return adminSvc.adminUpdateUser(this, actorUserId, targetUserId, patch);
  }

  adminResetPassword(actorUserId: string, targetUserId: string, newPassword: string): void {
    adminSvc.adminResetPassword(this, actorUserId, targetUserId, newPassword);
  }

  createLicenseCodes(createdByUserId: string, input: CreateLicenseCodesInput): LicenseCodeItem[] {
    return licenseSvc.createLicenseCodes(this, createdByUserId, input);
  }

  listLicenseCodes(): LicenseCodeItem[] {
    return licenseSvc.listLicenseCodes(this);
  }

  revokeLicenseCode(rawCode: string): { code: string; revoked_at: number } {
    return licenseSvc.revokeLicenseCode(this, rawCode);
  }

  redeemLicenseCode(userId: string, rawCode: string): LicenseRedemptionOutcome {
    return licenseSvc.redeemLicenseCode(this, userId, rawCode);
  }

  getAdminOverview(authMode: AuthMode, rwkvPolicy: RwkvPolicy): AdminOverviewPayload {
    return adminSvc.getAdminOverview(this, authMode, rwkvPolicy);
  }
}
