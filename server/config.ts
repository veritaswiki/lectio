/**
 * Lectio Server Configuration — Single Source of Truth
 *
 * Centralizes EVERY `process.env.*` read and canonical byte/query limits across `server/`
 * so runtime behavior is auditable, testable, and never drifts across modules.
 *
 * Environment variables support the new `LECTIO_*` prefix first, with full backward-compatible
 * fallback to legacy `SYMBIOTE_*` variables.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAY_MS } from '../shared/constants.ts';
import { isLocalSingleUserMode } from '../shared/runtimeMode.ts';
import type { AuthMode, RwkvPolicy } from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Canonical Byte & Query Limits
// ---------------------------------------------------------------------------

/** Default maximum JSON request body size (4 MiB). */
export const MAX_JSON_BYTES = 4 * 1024 * 1024;

/** Maximum JSON payload size for vault chapter/file imports (32 MiB). */
export const MAX_VAULT_IMPORT_JSON_BYTES = 32 * 1024 * 1024;

/** Maximum payload size for external bundle import & causal sync merge (16 MiB). */
export const MAX_EXTERNAL_BUNDLE_BYTES = 16 * 1024 * 1024;

/** Maximum uploaded media asset size — PDF / audio / video (50 MiB). */
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;

/** Maximum uploaded custom font file size (20 MiB). */
export const MAX_FONT_BYTES = 20 * 1024 * 1024;

/** Maximum fetched HTML size for URL web clipper (5 MiB). */
export const MAX_CLIP_HTML_BYTES = 5 * 1024 * 1024;

/** Maximum total bytes kept in the in-memory compressed static file cache (16 MiB). */
export const STATIC_CACHE_MAX_BYTES = 16 * 1024 * 1024;

/** Maximum single-file size eligible for in-memory static caching (2 MiB). */
export const STATIC_CACHE_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** Safe batch size for SQL `IN (?, ?, ...)` clauses (well below SQLite's 999 param limit). */
export const SQL_IN_CHUNK_SIZE = 400;

/** Default sliding-window rate limits for auth endpoints. */
export const AUTH_RATE_LIMIT_LOGIN_MAX = 15;
export const AUTH_RATE_LIMIT_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_RATE_LIMIT_REGISTER_MAX = 10;
export const AUTH_RATE_LIMIT_REGISTER_WINDOW_MS = 60 * 60 * 1000;
export const AUTH_RATE_LIMIT_REDEEM_MAX = 20;
export const AUTH_RATE_LIMIT_REDEEM_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_RATE_LIMIT_MAX_BUCKETS = 4096;

/** RWKV sidecar JSON-RPC timeout budgets (milliseconds). */
export const RWKV_RPC_DEFAULT_TIMEOUT_MS = 20_000;
export const RWKV_RPC_CHECKPOINT_TIMEOUT_MS = 60_000;
export const RWKV_RPC_BATCH_TIMEOUT_MS = 120_000;

/** Short TTL for cached per-user directory storage scans (30s). */
export const QUOTA_STORAGE_CACHE_TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// Runtime Environment Readers (ALL `process.env` reads live here)
// Prefer `LECTIO_*` and fall back transparently to legacy `SYMBIOTE_*`.
// ---------------------------------------------------------------------------

function readBrandEnv(suffix: string): string | undefined {
  const next = process.env[`LECTIO_${suffix}`];
  if (next !== undefined && next.trim() !== '') return next;
  const legacy = process.env[`SYMBIOTE_${suffix}`];
  if (legacy !== undefined && legacy.trim() !== '') return legacy;
  return undefined;
}

export function getServerHost(): string {
  return readBrandEnv('HOST')?.trim() || '127.0.0.1';
}

export function getServerPort(): number {
  const parsed = Number.parseInt(readBrandEnv('PORT') || '4318', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 4318;
}

export function getReadyFilePath(): string | null {
  const raw = readBrandEnv('READY_FILE')?.trim();
  return raw ? raw : null;
}

export function getParentPid(): number {
  const parsed = Number.parseInt(readBrandEnv('PARENT_PID') || '0', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function getDefaultDataDir(): string {
  return readBrandEnv('DATA_DIR')?.trim() || path.join(os.homedir(), 'Documents', 'Symbiote');
}

export function getPredictionCacheTtlMs(): number {
  return Math.max(
    1000,
    Number.parseInt(readBrandEnv('PREDICTION_CACHE_MS') ?? '5000', 10) || 5000,
  );
}

export function getPredictChunkSize(): number {
  return Math.max(
    500,
    Number.parseInt(readBrandEnv('PREDICT_CHUNK') ?? '4000', 10) || 4000,
  );
}

export function getPythonExecutable(repoRoot: string): string {
  const candidates = [
    readBrandEnv('PYTHON')?.trim(),
    path.join(repoRoot, '.venv', 'bin', 'python'),
    'python3',
  ].filter((val): val is string => Boolean(val));
  for (const bin of candidates) {
    if (bin === 'python3' || fs.existsSync(bin)) return bin;
  }
  return 'python3';
}

export function isTestEnv(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT !== undefined;
}

export function isAllLogsSuppressed(): boolean {
  return readBrandEnv('QUIET_LOGS')?.trim() === '1';
}

export function isQuietLogs(): boolean {
  const val = readBrandEnv('QUIET_LOGS')?.trim();
  if (val === '1') return true;
  if (val === '0') return false;
  return isTestEnv();
}

export function getAuthMode(): AuthMode {
  const raw = readBrandEnv('AUTH_MODE')?.trim().toLowerCase();
  if (raw === 'single' || raw === 'invite' || raw === 'open' || raw === 'off') {
    return raw;
  }
  return 'off';
}

/**
 * RWKV 多用户开关策略（预留）：
 * - auth_mode === 'off'（本地桌面/单机测试）默认 'all'
 * - 开启多用户认证后默认 'disabled'（新用户全部走纯 TS FSRS-6，避免 Python 侧车爆内存），
 *   后续可按需切到 'owner-only'、'per-user'（按管理员或授权码授予的 rwkv_enabled 精确放行）或 'all'。
 */
export function getRwkvPolicy(authMode: AuthMode = getAuthMode()): RwkvPolicy {
  const raw = readBrandEnv('RWKV_POLICY')?.trim().toLowerCase();
  if (raw === 'disabled' || raw === 'owner-only' || raw === 'per-user' || raw === 'all') {
    return raw;
  }
  return isLocalSingleUserMode(authMode) ? 'all' : 'disabled';
}

export function getStorePoolMaxActive(): number {
  const parsed = Number.parseInt(readBrandEnv('STORE_POOL_MAX') ?? '16', 10);
  return Number.isFinite(parsed) ? Math.min(128, Math.max(2, parsed)) : 16;
}

export function getStorePoolIdleMs(): number {
  const parsed = Number.parseInt(readBrandEnv('STORE_POOL_IDLE_MS') ?? String(15 * 60 * 1000), 10);
  return Number.isFinite(parsed) && parsed >= 30_000 ? parsed : 15 * 60 * 1000;
}

export function getSessionTtlMs(): number {
  const days = Number.parseInt(readBrandEnv('SESSION_TTL_DAYS') ?? '30', 10);
  const clampedDays = Number.isFinite(days) ? Math.min(365, Math.max(1, days)) : 30;
  return clampedDays * DAY_MS;
}

export function getCookieSecureMode(): 'auto' | 'always' | 'never' {
  const raw = readBrandEnv('COOKIE_SECURE')?.trim().toLowerCase();
  if (raw === 'always' || raw === 'never') return raw;
  return 'auto';
}

/**
 * 是否信任前置反向代理注入的 `CF-Connecting-IP` / `X-Forwarded-*` 头。
 * 默认 `false`（直连部署防伪造限流/Origin/Secure Cookie），仅明确开启 `LECTIO_TRUST_PROXY=1` 时信任。
 */
export function isTrustProxyEnabled(): boolean {
  const raw = readBrandEnv('TRUST_PROXY')?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}
