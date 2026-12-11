import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  READ_FONT_FAMILIES,
  TARGET_RETENTION_MAX,
  TARGET_RETENTION_MIN,
} from '../shared/constants.ts';
import type { AuthMode, RwkvPolicy, SchedulerMode } from '../shared/types.ts';
import {
  MAX_ASSET_BYTES,
  mimeForAssetName,
  resolveAssetPath,
  saveAsset,
} from './assets.ts';
import { buildAuthStatus, toPublicAuthUser, type AuthStore } from './auth/authStore.ts';
import {
  enforceUserQuota,
  invalidateUserStorageCache,
  measureUserUsage,
  shouldInvalidateStorageCache,
} from './auth/quotaGuard.ts';
import type { StorePool } from './auth/storePool.ts';
import { getRuntimeMetadata, isTrustProxyEnabled } from './config.ts';
import { getGuestPreviewSnapshot, previewGuestContent } from './domains/guestPreviewService.ts';
import { PROJECT_ROOT } from './scheduler/types.ts';
import {
  assertSchedulerMode,
  ForbiddenError,
  UnauthorizedError,
  ValidationError,
} from './errors.ts';
import { handleAdminRoutes } from './http/adminRoutes.ts';
import { handleAdvancedRoutes } from './http/advancedRoutes.ts';
import { handleBootstrapGuest, handleBootstrapStore, sendCachedStoreJson } from './http/bootstrapRoute.ts';
import {
  AuthRateLimiter,
  handleAuthRoutes,
  resolveRequestAuth,
  type AuthRateLimitOptions,
} from './http/authRoutes.ts';
import {
  handleCardAndReviewRoutes,
  handleTopicAndExtractRoutes,
  handleVocabAndNoteRoutes,
} from './http/contentRoutes.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalEnum,
  optionalNullableString,
  optionalNumber,
  optionalQueryBool,
  optionalQueryNumber,
  optionalString,
  pipeFileSafely,
  readBinaryBody,
  readJsonBody,
  requireString,
  sendApiError,
  sendJson,
} from './http/httpUtils.ts';
import { ROUTE_PATHS } from './http/routePaths.ts';
import { handleSafetyAndFontRoutes } from './http/safetyAndFontRoutes.ts';
import { handleV2Routes } from './http/v2Routes.ts';
import { handleVaultAndExportRoutes } from './http/vaultRoutes.ts';
import { handleWhiteboardRoutes } from './http/whiteboardRoutes.ts';
import type { SymbioteStore } from './store.ts';

function parseStreamParams(url: URL) {
  return {
    horizonSec: optionalQueryNumber(url, 'horizon_sec', { min: 0, max: 365 * 86_400 }),
    targetRetention: optionalQueryNumber(url, 'target_retention', {
      min: TARGET_RETENTION_MIN,
      max: TARGET_RETENTION_MAX,
    }),
    includeUnseen: optionalQueryBool(url, 'include_unseen'),
    scopeTopicId: url.searchParams.get('topic_id'),
    streamLimit: optionalQueryNumber(url, 'stream_limit', { min: 1, max: 50_000 }),
  };
}

async function handleSystemAndAssetRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  cacheScope: string,
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      data: store.health(),
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.assets) {
    const buf = await readBinaryBody(req, MAX_ASSET_BYTES, '图片');
    const data = saveAsset(store.assetsDir, buf);
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const assetMatch = /^\/api\/assets\/([^/]+)$/.exec(pathname);
  if (method === 'GET' && assetMatch) {
    const name = decodePathParam(assetMatch[1]!, 'asset_name');
    const full = resolveAssetPath(store.assetsDir, name);
    if (!full || !fs.existsSync(full)) {
      sendJson(res, 404, { ok: false, error: 'asset not found' });
      return true;
    }
    await pipeFileSafely(full, res, {
      'Content-Type': mimeForAssetName(name),
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/search') {
    const q = url.searchParams.get('q') ?? '';
    sendJson(res, 200, { ok: true, data: store.searchAll(q) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/snapshot') {
    const base = parseStreamParams(url);
    const includeBodies = optionalQueryBool(url, 'include_bodies', true) ?? true;
    const compactStream = optionalQueryBool(url, 'compact_stream', false) ?? false;
    const includeCards = optionalQueryBool(url, 'include_cards', true) ?? true;
    const includeExtracts = optionalQueryBool(url, 'include_extracts', true) ?? true;
    const readingQueueLimit = optionalQueryNumber(url, 'reading_queue_limit', { min: 1, max: 50_000 });
    const snapshotScope = [
      cacheScope, pathname, base.horizonSec ?? 0, base.targetRetention ?? '', base.includeUnseen ?? '',
      base.scopeTopicId ?? '', includeBodies ? 1 : 0, compactStream ? 1 : 0, includeCards ? 1 : 0,
      includeExtracts ? 1 : 0, base.streamLimit ?? '', readingQueueLimit ?? '',
    ].join(':');
    await sendCachedStoreJson(store, req, res, snapshotScope, () =>
      store.getSnapshot({ ...base, includeBodies, compactStream, includeCards, includeExtracts, readingQueueLimit }),
    );
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.cards) {
    await sendCachedStoreJson(store, req, res, `${cacheScope}:${pathname}`, () => store.listCardsWithLiveRecall());
    return true;
  }

  if (method === 'GET' && pathname === '/api/stream') {
    const streamParams = parseStreamParams(url);
    const streamScope = [
      cacheScope, pathname, streamParams.horizonSec ?? 0, streamParams.targetRetention ?? '',
      streamParams.includeUnseen ?? '', streamParams.scopeTopicId ?? '', streamParams.streamLimit ?? '',
    ].join(':');
    await sendCachedStoreJson(store, req, res, streamScope, () => store.getStreamPayload(streamParams));
    return true;
  }

  if (method === 'GET' && pathname === '/api/memory/analytics') {
    const targetRetention = optionalQueryNumber(url, 'target_retention', {
      min: TARGET_RETENTION_MIN,
      max: TARGET_RETENTION_MAX,
    });
    const days = optionalQueryNumber(url, 'days', { min: 14, max: 365 });
    const forecastDays = optionalQueryNumber(url, 'forecast_days', { min: 7, max: 90 });
    const analyticsScope = `${cacheScope}:${pathname}:${targetRetention ?? ''}:${days ?? ''}:${forecastDays ?? ''}`;
    await sendCachedStoreJson(store, req, res, analyticsScope, () =>
      store.getMemoryAnalytics({ targetRetention, days, forecastDays }),
    );
    return true;
  }

  if (method === 'PATCH' && pathname === '/api/settings') {
    const body = assertJsonObject(await readJsonBody(req));
    const readFontCustomFamily = optionalString(
      body,
      'read_font_custom_family',
      'read_font_custom_family',
    );
    if (readFontCustomFamily !== undefined && readFontCustomFamily.length > 200) {
      throw new ValidationError('read_font_custom_family 长度不能超过 200 字符');
    }
    const data = store.updateSettings({
      target_retention: optionalNumber(body, 'target_retention'),
      daily_reading_budget: optionalNumber(body, 'daily_reading_budget'),
      read_font_size: optionalNumber(body, 'read_font_size'),
      read_leading: optionalNumber(body, 'read_leading'),
      ui_font_scale: optionalNumber(body, 'ui_font_scale'),
      read_font_family: optionalEnum(body, 'read_font_family', READ_FONT_FAMILIES, 'read_font_family'),
      read_font_custom_family: readFontCustomFamily,
      active_hook_topic_id: optionalNullableString(body, 'active_hook_topic_id'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/engine/switch') {
    const body = assertJsonObject(await readJsonBody(req));
    const mode: SchedulerMode = assertSchedulerMode(body.mode);
    const data = await store.switchEngine(mode);
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/engine/checkpoint') {
    const data = await store.saveEngineCheckpoint();
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/engine/rebuild') {
    const data = await store.rebuildEngine();
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  return false;
}

async function handleWorkspaceRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'POST' && pathname === ROUTE_PATHS.folders) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: store.addExternalFolder({
        folder_path: requireString(body, 'folder_path', 'folder_path'),
        label: optionalString(body, 'label'),
      }),
    });
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.foldersDocs) {
    const q = url.searchParams.get('q') ?? undefined;
    sendJson(res, 200, { ok: true, data: store.listExternalDocs(q) });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.foldersImport) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: store.importExternalDoc({
        abs_path: requireString(body, 'abs_path', 'abs_path'),
        priority: optionalNumber(body, 'priority'),
        parent_id: optionalNullableString(body, 'parent_id'),
      }),
    });
    return true;
  }

  const folderIdMatch = /^\/api\/folders\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && folderIdMatch) {
    const id = decodePathParam(folderIdMatch[1]!, 'folder_id');
    sendJson(res, 200, { ok: true, data: store.removeExternalFolder(id) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/mirror/sync') {
    sendJson(res, 200, { ok: true, data: store.syncMirrorNow() });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.workspaceReset) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, { ok: true, data: await store.resetWorkspace(Boolean(body.include_starter)) });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.workspaceImportTextbook) {
    sendJson(res, 200, { ok: true, data: await store.importTextbook() });
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.exportRevlogCsv) {
    const csv = store.exportRevlogCsv();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="lectio-revlog.csv"',
    });
    res.end(csv);
    return true;
  }

  return false;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isAllowedMutatingOrigin(req: IncomingMessage): boolean {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (!origin) return true;

  let originHost: string;
  try {
    originHost = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!originHost) return false;
  if (LOOPBACK_HOSTS.has(originHost)) return true;

  const candidateHosts: string[] = [];
  const rawHostHeaders = isTrustProxyEnabled()
    ? [req.headers.host, req.headers['x-forwarded-host']]
    : [req.headers.host];
  for (const raw of rawHostHeaders) {
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (!val) continue;
    for (const part of val.split(',')) {
      const trimmed = part.trim();
      if (trimmed) candidateHosts.push(trimmed);
    }
  }
  for (const host of candidateHosts) {
    try {
      const reqHost = new URL(`http://${host}`).hostname.toLowerCase();
      if (reqHost && originHost === reqHost) return true;
    } catch {}
  }
  return false;
}

async function dispatchStoreRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  cacheScope = 'local',
): Promise<boolean> {
  return (
    (await handleSystemAndAssetRoutes(store, req, res, method, pathname, url, cacheScope)) ||
    (await handleSafetyAndFontRoutes(store, req, res, method, pathname, url)) ||
    (await handleWhiteboardRoutes(store, req, res, method, pathname, url)) ||
    (await handleV2Routes(store, req, res, method, pathname, url)) ||
    (await handleAdvancedRoutes(store, req, res, method, pathname, url)) ||
    (await handleVocabAndNoteRoutes(store, req, res, method, pathname, url)) ||
    (await handleCardAndReviewRoutes(store, req, res, method, pathname, url)) ||
    (await handleTopicAndExtractRoutes(store, req, res, method, pathname, url)) ||
    (await handleVaultAndExportRoutes(store, req, res, method, pathname, url)) ||
    (await handleWorkspaceRoutes(store, req, res, method, pathname, url))
  );
}

export function createApiHandler(store: SymbioteStore) {
  return async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const rawUrl = req.url || '/';
    if (!rawUrl.startsWith('/api/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (MUTATING_METHODS.has(method) && !isAllowedMutatingOrigin(req)) {
      sendJson(res, 403, { ok: false, error: '拒绝来自外部源的跨域写入请求' });
      return true;
    }

    const url = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/api/auth/me') {
      sendJson(res, 200, { ok: true, data: buildAuthStatus('off', 'all', null) });
      return true;
    }

    await store.init();

    try {
      if (method === 'GET' && pathname === '/api/bootstrap') {
        await handleBootstrapStore(
          store,
          req,
          res,
          url,
          buildAuthStatus('off', 'all', null),
          'local',
        );
        return true;
      }

      if (method === 'POST' && pathname === ROUTE_PATHS.guestPreview) {
        const body = assertJsonObject(await readJsonBody(req, 131_072));
        const data = await previewGuestContent({
          markdown: optionalString(body, 'markdown'),
          url: optionalString(body, 'url'),
          title: optionalString(body, 'title'),
        });
        sendJson(res, 200, { ok: true, data });
        return true;
      }

      if (await dispatchStoreRoutes(store, req, res, method, pathname, url)) {
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
      return true;
    } catch (err: unknown) {
      sendApiError(res, err, { method, pathname });
      return true;
    }
  };
}

export interface MultiUserApiOptions {
  authStore: AuthStore;
  storePool: StorePool;
  authMode: Exclude<AuthMode, 'off'>;
  rwkvPolicy: RwkvPolicy;
  rateLimit?: AuthRateLimitOptions;
}

export function createMultiUserApiHandler(options: MultiUserApiOptions) {
  const { authStore, storePool, authMode, rwkvPolicy } = options;
  const rateLimiter = new AuthRateLimiter(options.rateLimit);
  const authCtx = { authStore, authMode, rwkvPolicy, rateLimiter };
  const adminCtx = { authStore, storePool, authMode, rwkvPolicy };

  return async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const rawUrl = req.url || '/';
    if (!rawUrl.startsWith('/api/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (MUTATING_METHODS.has(method) && !isAllowedMutatingOrigin(req)) {
      sendJson(res, 403, { ok: false, error: '拒绝来自外部源的跨域写入请求' });
      return true;
    }

    const url = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      const auth = resolveRequestAuth(req, authStore);

      if (method === 'GET' && pathname === '/api/auth/usage') {
        if (!auth.user) throw new UnauthorizedError('请先登录或注册账号');
        const store = await storePool.getForUser(auth.user);
        sendJson(res, 200, { ok: true, data: measureUserUsage(auth.user, store) });
        return true;
      }

      if (pathname.startsWith('/api/auth/')) {
        if (await handleAuthRoutes(authCtx, auth, req, res, method, pathname)) {
          return true;
        }
        sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
        return true;
      }

      if (pathname.startsWith('/api/admin/')) {
        if (await handleAdminRoutes(adminCtx, auth, req, res, method, pathname)) {
          return true;
        }
        sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
        return true;
      }

      if (method === 'GET' && pathname === '/api/health' && !auth.user) {
        sendJson(res, 200, {
          ok: true,
          data: {
            alive: true,
            ...getRuntimeMetadata(authMode, PROJECT_ROOT),
            auth_mode: authMode,
            rwkv_policy: rwkvPolicy,
            uptime_ms: Math.round(process.uptime() * 1000),
          },
        });
        return true;
      }

      if (method === 'GET' && pathname === '/api/guest/snapshot' && !auth.user) {
        sendJson(res, 200, {
          ok: true,
          data: getGuestPreviewSnapshot(),
        });
        return true;
      }

      if (method === 'POST' && pathname === ROUTE_PATHS.guestPreview) {
        const body = assertJsonObject(await readJsonBody(req, 131_072));
        const data = await previewGuestContent({
          markdown: optionalString(body, 'markdown'),
          url: optionalString(body, 'url'),
          title: optionalString(body, 'title'),
        });
        sendJson(res, 200, { ok: true, data });
        return true;
      }

      if (method === 'GET' && pathname === '/api/bootstrap') {
        if (!auth.user) {
          handleBootstrapGuest(res, authMode, rwkvPolicy);
          return true;
        }
        const store = await storePool.getForUser(auth.user);
        await handleBootstrapStore(
          store,
          req,
          res,
          url,
          buildAuthStatus(authMode, rwkvPolicy, toPublicAuthUser(auth.user)),
          auth.user.id,
        );
        return true;
      }

      if (!auth.user) {
        throw new UnauthorizedError('请先登录或注册账号');
      }

      if (
        (pathname === ROUTE_PATHS.folders || pathname.startsWith(`${ROUTE_PATHS.folders}/`)) &&
        auth.user.role !== 'owner'
      ) {
        throw new ForbiddenError('多用户模式下仅管理员可挂载服务器本地目录', 'OWNER_ONLY');
      }

      if (pathname === ROUTE_PATHS.exportProjectZip && auth.user.role !== 'owner') {
        throw new ForbiddenError('多用户模式下仅管理员可导出项目源码包', 'OWNER_ONLY');
      }

      const store = await storePool.getForUser(auth.user);
      enforceUserQuota(auth.user, store, method, pathname, req);

      try {
        if (await dispatchStoreRoutes(store, req, res, method, pathname, url, auth.user.id)) {
          return true;
        }
      } finally {
        if (shouldInvalidateStorageCache(method, pathname)) {
          invalidateUserStorageCache(store.dataDir);
        }
      }

      sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
      return true;
    } catch (err: unknown) {
      sendApiError(res, err, { method, pathname });
      return true;
    }
  };
}
