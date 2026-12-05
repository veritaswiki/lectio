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

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    if (code !== undefined) {
      this.code = code;
    }
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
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

function composeRequestSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    if (!callerSignal) {
      return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => {} };
    }
    if (typeof AbortSignal.any === 'function') {
      return {
        signal: AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]),
        cleanup: () => {},
      };
    }
  }

  if (typeof AbortController === 'undefined') {
    return { signal: callerSignal ?? undefined, cleanup: () => {} };
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? createAbortError());
  };

  if (callerSignal?.aborted) {
    onCallerAbort();
  } else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    timer = setTimeout(() => {
      controller.abort(createTimeoutError(timeoutMs));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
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

    const { signal, cleanup } = composeRequestSignal(callerSignal, timeoutMs);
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
      if (!canRetry || callerSignal?.aborted || attempt >= MAX_IDEMPOTENT_RETRIES) {
        throw err;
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

async function executeRequest<T>(path: string, init?: RequestInit): Promise<T> {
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

  const hasHeaders = Array.from(headers.keys()).length > 0;
  const requestInit: RequestInit = {
    ...init,
    ...(hasHeaders ? { headers } : {}),
  };

  let res = await fetchWithResilience(path, requestInit, DEFAULT_REQUEST_TIMEOUT_MS);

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
      { ...init, headers },
      DEFAULT_REQUEST_TIMEOUT_MS,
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

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const isDedupableGet =
    method === 'GET' && !init?.body && !init?.signal && !init?.headers;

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
