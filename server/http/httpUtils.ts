import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  MAX_JSON_BYTES,
  STATIC_CACHE_FILE_MAX_BYTES,
  STATIC_CACHE_MAX_BYTES,
} from '../config.ts';
import { AppError, PayloadTooLargeError, ValidationError } from '../errors.ts';
import { logError } from '../logger.ts';

const COMPRESS_MIN_BYTES = 1024;
const FAST_GZIP_THRESHOLD_BYTES = 512 * 1024;

interface RequestByteQuota {
  maxBytes: number;
  createError: () => AppError;
}

const requestByteQuotas = new WeakMap<IncomingMessage, RequestByteQuota>();

export function setRequestByteQuota(
  req: IncomingMessage,
  maxBytes: number,
  createError: () => AppError,
): void {
  requestByteQuotas.set(req, {
    maxBytes: Math.max(0, Math.floor(maxBytes)),
    createError,
  });
}

function negotiateEncoding(
  req?: IncomingMessage | null,
  preferFastGzip = false,
): 'br' | 'gzip' | null {
  const raw = req?.headers['accept-encoding'];
  if (!raw) return null;
  const header = Array.isArray(raw) ? raw.join(',') : raw;
  const hasBr = /\bbr\b/i.test(header);
  const hasGzip = /\bgzip\b/i.test(header);
  if (preferFastGzip) {
    if (hasGzip) return 'gzip';
    if (hasBr) return 'br';
    return null;
  }
  if (hasBr) return 'br';
  if (hasGzip) return 'gzip';
  return null;
}

function compressBuffer(buf: Buffer, encoding: 'br' | 'gzip', fast = false): Buffer {
  if (encoding === 'br') {
    return zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: fast ? 1 : 4 },
    });
  }
  return zlib.gzipSync(buf, { level: fast ? 1 : 5 });
}

function formatSizeLimit(maxBytes: number): string {
  const mib = maxBytes / (1024 * 1024);
  if (mib >= 1) return `${Math.round(mib)} MiB`;
  return `${Math.max(1, Math.round(maxBytes / 1024))} KiB`;
}

async function readBodyBuffer(
  req: IncomingMessage,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  const quota = requestByteQuotas.get(req);
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  let quotaExceeded = false;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (quota && total > quota.maxBytes) quotaExceeded = true;
    if (total > maxBytes) tooLarge = true;
    if (tooLarge || quotaExceeded) continue;
    chunks.push(buf);
  }

  if (quotaExceeded && quota && (!tooLarge || quota.maxBytes <= maxBytes)) {
    throw quota.createError();
  }
  if (tooLarge) {
    throw new PayloadTooLargeError(`${label}超过上限 ${formatSizeLimit(maxBytes)}`);
  }
  return chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks);
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BYTES,
): Promise<T> {
  const buf = await readBodyBuffer(req, maxBytes, 'JSON 请求体');
  if (buf.length === 0) return {} as T;
  const raw = buf.toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ValidationError('请求体不是合法的 JSON');
  }
}

export async function readOptionalJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BYTES,
): Promise<Record<string, unknown>> {
  const buf = await readBodyBuffer(req, maxBytes, 'JSON 请求体');
  if (buf.length === 0) return {};
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('请求体不是合法的 JSON');
  }
  return assertJsonObject(parsed);
}

export function assertJsonObject(value: unknown, label = '请求体'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`${label}必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

export function requireString(obj: Record<string, unknown>, key: string, label = key): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new ValidationError(`${label}必须是非空字符串`);
  }
  return val;
}

export function optionalString(obj: Record<string, unknown>, key: string, label = key): string | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== 'string') {
    throw new ValidationError(`${label}必须是字符串`);
  }
  return val;
}

export function optionalNullableString(
  obj: Record<string, unknown>,
  key: string,
  label = key,
): string | null | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val !== 'string') {
    throw new ValidationError(`${label}必须是字符串或 null`);
  }
  return val;
}

export function optionalNumber(obj: Record<string, unknown>, key: string, label = key): number | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new ValidationError(`${label}必须是有限数字`);
  }
  return val;
}

export function optionalNullableNumber(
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

export function optionalBoolean(obj: Record<string, unknown>, key: string, label = key): boolean | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== 'boolean') {
    throw new ValidationError(`${label}必须是布尔值`);
  }
  return val;
}

export function optionalFlag(
  obj: Record<string, unknown>,
  key: string,
  label = key,
): 0 | 1 | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val ? 1 : 0;
  throw new ValidationError(`${label}必须是布尔值或数字`);
}

export function optionalStringArray(
  obj: Record<string, unknown>,
  key: string,
  label = key,
): string[] | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
    throw new ValidationError(`${label}必须是字符串数组`);
  }
  return val;
}

export function optionalEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  label = key,
): T | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== 'string' || !allowed.includes(val as T)) {
    throw new ValidationError(`${label}无效，允许值: ${allowed.join(' | ')}`);
  }
  return val as T;
}

export function decodePathParam(raw: string, label = '路径参数'): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ValidationError(`${label}编码无效`);
  }
}

export function optionalQueryNumber(
  url: URL,
  key: string,
  bounds?: { min?: number; max?: number },
): number | undefined {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new ValidationError(`查询参数 ${key} 必须是有限数字`);
  }
  let clamped = num;
  if (bounds?.min !== undefined) clamped = Math.max(bounds.min, clamped);
  if (bounds?.max !== undefined) clamped = Math.min(bounds.max, clamped);
  return clamped;
}

export function optionalQueryBool(
  url: URL,
  key: string,
  defaultValue?: boolean,
): boolean | undefined {
  if (!url.searchParams.has(key)) return defaultValue;
  return url.searchParams.get(key) !== '0';
}

export async function readBinaryBody(
  req: IncomingMessage,
  maxBytes: number,
  label = '文件',
): Promise<Buffer> {
  return readBodyBuffer(req, maxBytes, label);
}

export function buildWeakEtag(seed: string): string {
  const digest = crypto.createHash('sha1').update(seed).digest('base64url').slice(0, 20);
  return `W/"${digest}"`;
}

function stripWeakPrefix(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
}

export function matchesIfNoneMatch(req: IncomingMessage, etag: string): boolean {
  const raw = req.headers['if-none-match'];
  if (!raw) return false;
  const header = Array.isArray(raw) ? raw.join(',') : raw;
  const target = stripWeakPrefix(etag);
  for (const part of header.split(',')) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (candidate === '*') return true;
    if (stripWeakPrefix(candidate) === target) return true;
  }
  return false;
}

export function sendNotModified(
  res: ServerResponse,
  etag: string,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  res.writeHead(304, {
    ETag: etag,
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Accept-Encoding',
    ...extraHeaders,
  });
  res.end();
}

export interface PreEncodedJsonBuffer {
  etag: string;
  raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
}

export function sendPreEncodedJson(
  res: ServerResponse,
  status: number,
  entry: PreEncodedJsonBuffer,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  const headers: OutgoingHttpHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Accept-Encoding',
    ETag: entry.etag,
    ...extraHeaders,
  };

  const isLarge = entry.raw.length >= FAST_GZIP_THRESHOLD_BYTES;
  const encoding =
    entry.raw.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(res.req, isLarge) : null;
  let body = entry.raw;
  if (encoding) {
    body = entry[encoding] ?? (entry[encoding] = compressBuffer(entry.raw, encoding, isLarge));
    headers['Content-Encoding'] = encoding;
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

export function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers: OutgoingHttpHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Accept-Encoding',
    ...extraHeaders,
  };

  const isLarge = raw.length >= FAST_GZIP_THRESHOLD_BYTES;
  const encoding = raw.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(res.req, isLarge) : null;
  if (encoding) {
    const compressed = compressBuffer(raw, encoding, isLarge);
    headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = compressed.length;
    res.writeHead(status, headers);
    res.end(compressed);
    return;
  }

  headers['Content-Length'] = raw.length;
  res.writeHead(status, headers);
  res.end(raw);
}

const INTERNAL_ERROR_MESSAGE = '服务器内部错误，请查看服务端日志';

export interface ApiErrorLogContext {
  method?: string;
  pathname?: string;
}

export function sendApiError(
  res: ServerResponse,
  err: unknown,
  context?: ApiErrorLogContext,
): void {
  let status = 500;
  let message = INTERNAL_ERROR_MESSAGE;
  let code: string | undefined;

  const logMeta: Record<string, unknown> = {};
  const reqMethod = context?.method ?? res.req?.method;
  const reqUrl = res.req?.url;
  let reqPathname = context?.pathname;
  if (!reqPathname && reqUrl) {
    try {
      reqPathname = new URL(reqUrl, 'http://127.0.0.1').pathname;
    } catch {
      reqPathname = reqUrl;
    }
  }
  if (reqMethod) logMeta.method = reqMethod;
  if (reqPathname) logMeta.pathname = reqPathname;

  if (err instanceof AppError) {
    status = err.status;
    message = err.message;
    if (err.code) code = err.code;
    if (status >= 500) {
      logError('http', 'API AppError 5xx', err, { ...logMeta, status, code });
    }
  } else if (err instanceof SyntaxError) {
    status = 400;
    message = '请求体不是合法的 JSON';
  } else if (err instanceof Error) {
    const withStatus = err as Error & { statusCode?: unknown; status?: unknown };
    const maybeStatus = withStatus.statusCode ?? withStatus.status;
    if (
      typeof maybeStatus === 'number' &&
      Number.isInteger(maybeStatus) &&
      maybeStatus >= 400 &&
      maybeStatus < 500
    ) {
      status = maybeStatus;
      message = err.message || '请求参数无效';
    } else {
      status =
        typeof maybeStatus === 'number' &&
        Number.isInteger(maybeStatus) &&
        maybeStatus >= 500 &&
        maybeStatus < 600
          ? maybeStatus
          : 500;
      logError('http', 'Unhandled API error', err, { ...logMeta, status });
      message = INTERNAL_ERROR_MESSAGE;
    }
  } else {
    status = 500;
    logError('http', 'Unhandled non-Error API exception', err, { ...logMeta, status });
    message = INTERNAL_ERROR_MESSAGE;
  }

  if (!res.headersSent) {
    sendJson(
      res,
      status,
      code ? { ok: false, error: message, code } : { ok: false, error: message },
    );
  } else if (!res.writableEnded) {
    res.end();
  }
}

interface StaticCacheEntry {
  etag: string;
  mtimeMs: number;
  size: number;
  raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
}

const staticCache = new Map<string, StaticCacheEntry>();
let staticCacheBytes = 0;

function evictStaticCacheIfNeeded(incomingBytes: number, protectKey?: string): void {
  for (const key of staticCache.keys()) {
    if (staticCacheBytes + incomingBytes <= STATIC_CACHE_MAX_BYTES) break;
    if (key === protectKey) continue;
    const entry = staticCache.get(key);
    if (entry) {
      staticCacheBytes -= entry.raw.length + (entry.br?.length ?? 0) + (entry.gzip?.length ?? 0);
    }
    staticCache.delete(key);
  }
  if (staticCacheBytes < 0) staticCacheBytes = 0;
}

export async function serveCompressedStaticFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  headers: OutgoingHttpHeaders,
  compressible: boolean,
): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      sendJson(res, 404, { ok: false, error: 'File not found' });
      return;
    }
  } catch {
    sendJson(res, 404, { ok: false, error: 'File not found' });
    return;
  }

  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch === etag) {
    res.writeHead(304, { ...headers, ETag: etag, Vary: 'Accept-Encoding' });
    res.end();
    return;
  }

  if (stat.size <= STATIC_CACHE_FILE_MAX_BYTES) {
    let cached = staticCache.get(filePath);
    if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
      if (cached) {
        staticCacheBytes -= cached.raw.length + (cached.br?.length ?? 0) + (cached.gzip?.length ?? 0);
        staticCache.delete(filePath);
      }
      const raw = fs.readFileSync(filePath);
      evictStaticCacheIfNeeded(raw.length);
      cached = { etag, mtimeMs: stat.mtimeMs, size: stat.size, raw };
      staticCache.set(filePath, cached);
      staticCacheBytes += raw.length;
    } else {
      staticCache.delete(filePath);
      staticCache.set(filePath, cached);
    }

    const encoding =
      compressible && cached.raw.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(req) : null;
    if (encoding) {
      let body = cached[encoding];
      if (!body) {
        body = compressBuffer(cached.raw, encoding);
        evictStaticCacheIfNeeded(body.length, filePath);
        cached[encoding] = body;
        if (staticCache.get(filePath) === cached) staticCacheBytes += body.length;
      }
      res.writeHead(200, {
        ...headers,
        ETag: etag,
        Vary: 'Accept-Encoding',
        'Content-Encoding': encoding,
        'Content-Length': body.length,
      });
      res.end(body);
      return;
    }

    res.writeHead(200, {
      ...headers,
      ETag: etag,
      ...(compressible ? { Vary: 'Accept-Encoding' } : {}),
      'Content-Length': cached.raw.length,
    });
    res.end(cached.raw);
    return;
  }

  await pipeFileSafely(filePath, res, { ...headers, ETag: etag });
}

export function pipeFileSafely(
  filePath: string,
  res: ServerResponse,
  headers: OutgoingHttpHeaders,
  status = 200,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const stream = fs.createReadStream(filePath);
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    stream.once('open', () => {
      if (!res.headersSent) {
        res.writeHead(status, headers);
      }
      stream.pipe(res);
    });

    stream.on('error', (err: NodeJS.ErrnoException) => {
      const isNotFound = err.code === 'ENOENT';
      if (!isNotFound) {
        logError('http', 'File stream read error', err, {
          file: path.basename(filePath),
          code: err.code,
        });
      }
      if (!res.headersSent) {
        sendJson(res, isNotFound ? 404 : 500, {
          ok: false,
          error: isNotFound ? 'File not found' : INTERNAL_ERROR_MESSAGE,
        });
      } else if (!res.writableEnded) {
        res.destroy();
      }
      done();
    });

    res.once('close', () => {
      stream.destroy();
      done();
    });
    res.once('finish', done);
  });
}
