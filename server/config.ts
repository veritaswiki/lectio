import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAY_MS } from '../shared/constants.ts';
import {
  isLocalSingleUserMode,
  resolveRuntimeDeploymentMode,
  type RuntimeChannel,
  type RuntimeDeploymentMode,
} from '../shared/runtimeMode.ts';
import type { AuthMode, RwkvPolicy } from '../shared/types.ts';

export const MAX_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_VAULT_IMPORT_JSON_BYTES = 32 * 1024 * 1024;
export const MAX_EXTERNAL_BUNDLE_BYTES = 16 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
export const MAX_FONT_BYTES = 20 * 1024 * 1024;
export const MAX_CLIP_HTML_BYTES = 5 * 1024 * 1024;
export const STATIC_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const STATIC_CACHE_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const SQL_IN_CHUNK_SIZE = 400;

export const AUTH_RATE_LIMIT_LOGIN_MAX = 15;
export const AUTH_RATE_LIMIT_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_RATE_LIMIT_REGISTER_MAX = 10;
export const AUTH_RATE_LIMIT_REGISTER_WINDOW_MS = 60 * 60 * 1000;
export const AUTH_RATE_LIMIT_REDEEM_MAX = 20;
export const AUTH_RATE_LIMIT_REDEEM_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_RATE_LIMIT_MAX_BUCKETS = 4096;

export const RWKV_RPC_DEFAULT_TIMEOUT_MS = 20_000;
export const RWKV_RPC_CHECKPOINT_TIMEOUT_MS = 60_000;
export const RWKV_RPC_BATCH_TIMEOUT_MS = 120_000;

export const QUOTA_STORAGE_CACHE_TTL_MS = 30_000;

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

export function isTrustProxyEnabled(): boolean {
  const raw = readBrandEnv('TRUST_PROXY')?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export function getAppVersion(projectRoot: string): string {
  const envVer = readBrandEnv('APP_VERSION')?.trim();
  if (envVer) return envVer;
  const markerPath = path.join(projectRoot, '.lectio-version');
  try {
    if (fs.existsSync(markerPath)) {
      const val = fs.readFileSync(markerPath, 'utf8').trim();
      if (val) return val;
    }
  } catch {
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
  }
  return '0.0.0';
}

export function getRuntimeChannel(projectRoot: string): RuntimeChannel {
  const raw = readBrandEnv('RUNTIME_CHANNEL')?.trim().toLowerCase();
  if (raw === 'release' || raw === 'dev') return raw;
  return fs.existsSync(path.join(projectRoot, '.lectio-version')) ? 'release' : 'dev';
}

export function getRuntimeMetadata(
  authMode: AuthMode,
  projectRoot: string,
): {
  app_version: string;
  deployment_mode: RuntimeDeploymentMode;
  runtime_channel: RuntimeChannel;
} {
  return {
    app_version: getAppVersion(projectRoot),
    deployment_mode: resolveRuntimeDeploymentMode(authMode),
    runtime_channel: getRuntimeChannel(projectRoot),
  };
}
