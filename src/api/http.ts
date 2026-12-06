export function assetUrl(name: string): string {
  return `/api/assets/${encodeURIComponent(name)}`;
}

interface ApiEnvelope<T> {
  ok?: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly offline: boolean;

  constructor(message: string, status: number, code?: string, offline = false) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.offline = offline;
    if (code !== undefined) {
      this.code = code;
    }
  }
}

export interface ApiRequestInit extends RequestInit {
  timeoutMs?: number;
}

export function isOfflineDegradedError(err: unknown): err is ApiHttpError {
  return (
    err instanceof ApiHttpError &&
    (err.offline || err.code === 'OFFLINE_TIMEOUT' || err.code === 'OFFLINE_NETWORK')
  );
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
const UPLOAD_REQUEST_TIMEOUT_MS = 120_000;
const MAX_IDEMPOTENT_RETRIES = 2;
const RETRY_BASE_DELAYS_MS = [200, 600] as const;
const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504]);
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);
const ETAG_CACHE_MAX_ENTRIES = 32;

const AUTH_CREDENTIAL_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/password',
]);

interface EtagCacheEntry {
  etag: string;
  data: unknown;
}

const etagResponseCache = new Map<string, EtagCacheEntry>();

export function clearHttpEtagCache(): void {
  etagResponseCache.clear();
}

function setEtagCacheEntry(key: string, etag: string, data: unknown): void {
  if (etagResponseCache.has(key)) {
    etagResponseCache.delete(key);
  } else if (etagResponseCache.size >= ETAG_CACHE_MAX_ENTRIES) {
    const oldest = etagResponseCache.keys().next().value;
    if (oldest !== undefined) etagResponseCache.delete(oldest);
  }
  etagResponseCache.set(key, { etag, data });
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  try {
    return new DOMException('The operation was aborted.', 'AbortError');
  } catch {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
  }
}

function createTimeoutError(timeoutMs: number): Error {
  try {
    return new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError');
  } catch {
    const err = new Error(`Request timed out after ${timeoutMs}ms`);
    err.name = 'TimeoutError';
    return err;
  }
}

function resolveTimeoutMs(timeoutMs: number | undefined, fallback: number): number {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.max(1, Math.floor(timeoutMs));
  }
  return fallback;
}

function normalizeOfflineError(
  err: unknown,
  path: string,
  timeoutMs: number,
  didTimeout: boolean,
): Error {
  if (didTimeout || (err instanceof Error && err.name === 'TimeoutError')) {
    return new ApiHttpError(
      `Offline degraded: request timed out after ${timeoutMs}ms (${path})`,
      408,
      'OFFLINE_TIMEOUT',
      true,
    );
  }
  if (err instanceof ApiHttpError) return err;
  const detail = err instanceof Error && err.message ? err.message : 'Network unavailable';
  return new ApiHttpError(
    `Offline degraded: network error on ${path} (${detail})`,
    0,
    'OFFLINE_NETWORK',
    true,
  );
}

function composeRequestSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): { signal: AbortSignal | undefined; didTimeout: () => boolean; cleanup: () => void } {
  if (typeof AbortController === 'undefined') {
    return { signal: callerSignal ?? undefined, didTimeout: () => false, cleanup: () => {} };
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? createAbortError());
  };

  if (callerSignal?.aborted) {
    onCallerAbort();
  } else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(createTimeoutError(timeoutMs));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function computeRetryDelayMs(attempt: number): number {
  const base = RETRY_BASE_DELAYS_MS[Math.min(attempt, RETRY_BASE_DELAYS_MS.length - 1)] ?? 600;
  return Math.max(10, Math.round(base * (0.85 + Math.random() * 0.3)));
}

function delayWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithResilience(
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const canRetry = IDEMPOTENT_METHODS.has(method);
  const callerSignal = init?.signal ?? null;

  // pack3-l1-allow: await-in-loop (sequential idempotent retry backoff state machine)
  for (let attempt = 0; ; attempt += 1) {
    if (callerSignal?.aborted) {
      throw createAbortError(callerSignal.reason);
    }

    const { signal, didTimeout, cleanup } = composeRequestSignal(callerSignal, timeoutMs);
    try {
      const res = await fetch(path, {
        ...init,
        signal,
      });
      if (canRetry && RETRYABLE_STATUSES.has(res.status) && attempt < MAX_IDEMPOTENT_RETRIES) {
        try {
          res.body?.cancel?.().catch(() => {});
        } catch {
          // ignore body cancel errors on synthetic/locked responses
        }
        await delayWithSignal(computeRetryDelayMs(attempt), callerSignal);
        continue;
      }
      return res;
    } catch (err) {
      if (callerSignal?.aborted) {
        throw createAbortError(callerSignal.reason);
      }
      if (!canRetry || didTimeout() || attempt >= MAX_IDEMPOTENT_RETRIES) {
        throw normalizeOfflineError(err, path, timeoutMs, didTimeout());
      }
      await delayWithSignal(computeRetryDelayMs(attempt), callerSignal);
    } finally {
      cleanup();
    }
  }
}

async function parseApiResponse<T>(res: Response, path: string): Promise<T> {
  const payload = (await res.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!res.ok || payload?.ok === false) {
    if (res.status === 401) {
      etagResponseCache.clear();
      if (unauthorizedHandler && !AUTH_CREDENTIAL_PATHS.has(path)) {
        unauthorizedHandler();
      }
    }
    const errorCode =
      typeof payload?.code === 'string' && payload.code.length > 0 ? payload.code : undefined;
    throw new ApiHttpError(payload?.error || `HTTP ${res.status}: ${path}`, res.status, errorCode);
  }
  return (payload?.data !== undefined ? payload.data : payload) as T;
}

export const inflightGets = new Map<string, Promise<unknown>>();

async function executeRequest<T>(path: string, init?: ApiRequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && path.startsWith('/api/auth/')) {
    etagResponseCache.clear();
  }

  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const isCacheableGet = method === 'GET' && init?.body === undefined;
  const callerSuppliedIfNoneMatch = headers.has('If-None-Match');
  let cachedEntry: EtagCacheEntry | undefined;
  if (isCacheableGet && !callerSuppliedIfNoneMatch) {
    cachedEntry = etagResponseCache.get(path);
    if (cachedEntry) {
      headers.set('If-None-Match', cachedEntry.etag);
    }
  }

  const timeoutMs = resolveTimeoutMs(init?.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  const { timeoutMs: _ignoredTimeout, ...fetchInit } = init ?? {};
  const hasHeaders = Array.from(headers.keys()).length > 0;
  const requestInit: RequestInit = {
    ...fetchInit,
    ...(hasHeaders ? { headers } : {}),
  };

  let res = await fetchWithResilience(path, requestInit, timeoutMs);

  if (res.status === 304 && isCacheableGet && !callerSuppliedIfNoneMatch) {
    const hit = etagResponseCache.get(path) ?? cachedEntry;
    if (hit !== undefined) {
      setEtagCacheEntry(path, hit.etag, hit.data);
      return hit.data as T;
    }
    etagResponseCache.delete(path);
    headers.delete('If-None-Match');
    res = await fetchWithResilience(
      path,
      { ...fetchInit, headers },
      timeoutMs,
    );
  }

  const data = await parseApiResponse<T>(res, path);
  if (isCacheableGet && !callerSuppliedIfNoneMatch) {
    const responseEtag = res.headers?.get?.('etag');
    if (responseEtag) {
      setEtagCacheEntry(path, responseEtag, data);
    } else if (etagResponseCache.has(path)) {
      etagResponseCache.delete(path);
    }
  }
  return data;
}

export async function request<T>(path: string, init?: ApiRequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const isDedupableGet =
    method === 'GET' && !init?.body && !init?.signal && !init?.headers && init?.timeoutMs === undefined;

  if (isDedupableGet) {
    const existing = inflightGets.get(path) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = executeRequest<T>(path, init).finally(() => {
      if (inflightGets.get(path) === promise) {
        inflightGets.delete(path);
      }
    });
    inflightGets.set(path, promise);
    return promise;
  }

  return executeRequest<T>(path, init);
}

export async function uploadBinary<T>(
  path: string,
  file: File,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': file.type || 'application/octet-stream',
    ...extraHeaders,
  };
  const res = await fetchWithResilience(
    path,
    {
      method: 'POST',
      headers,
      body: file,
    },
    UPLOAD_REQUEST_TIMEOUT_MS,
  );
  return parseApiResponse<T>(res, path);
}

export type QueryParamValue = string | number | boolean | null | undefined;

export function withQuery(path: string, params: Record<string, QueryParamValue>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') qs.set(key, value ? '1' : '0');
    else qs.set(key, String(value));
  }
  const query = qs.toString();
  return query ? `${path}?${query}` : path;
}

export function postJson<T>(
  path: string,
  body?: unknown,
  opts?: { keepalive?: boolean },
): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(opts?.keepalive !== undefined ? { keepalive: opts.keepalive } : {}),
  });
}

export function patchJson<T>(
  path: string,
  body: unknown,
  opts?: { keepalive?: boolean },
): Promise<T> {
  return request<T>(path, {
    method: 'PATCH',
    body: JSON.stringify(body),
    ...(opts?.keepalive !== undefined ? { keepalive: opts.keepalive } : {}),
  });
}

export function putJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export function deleteRequest<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE' });
}
