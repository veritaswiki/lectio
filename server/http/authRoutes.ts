import type { IncomingMessage, ServerResponse } from 'node:http';
import { isHostedMultiTenantMode } from '../../shared/runtimeMode.ts';
import type { AuthMode, RwkvPolicy } from '../../shared/types.ts';
import {
  buildAuthStatus,
  toPublicAuthUser,
  type AuthStore,
  type AuthUserRecord,
} from '../auth/authStore.ts';
import {
  AUTH_RATE_LIMIT_LOGIN_MAX,
  AUTH_RATE_LIMIT_LOGIN_WINDOW_MS,
  AUTH_RATE_LIMIT_MAX_BUCKETS,
  AUTH_RATE_LIMIT_REDEEM_MAX,
  AUTH_RATE_LIMIT_REDEEM_WINDOW_MS,
  AUTH_RATE_LIMIT_REGISTER_MAX,
  AUTH_RATE_LIMIT_REGISTER_WINDOW_MS,
  getCookieSecureMode,
  isTrustProxyEnabled,
} from '../config.ts';
import { ForbiddenError, TooManyRequestsError, UnauthorizedError } from '../errors.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalNullableString,
  optionalNumber,
  optionalString,
  readJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';

export const SESSION_COOKIE_NAME = 'lectio_sid';
export const LEGACY_SESSION_COOKIE_NAME = 'symbiote_sid';

export interface RequestAuthResult {
  user: AuthUserRecord | null;
  via: 'none' | 'session' | 'device_token';
  rawSessionToken?: string;
}

export interface AuthRateLimitOptions {
  loginMax?: number;
  loginWindowMs?: number;
  registerMax?: number;
  registerWindowMs?: number;
  redeemMax?: number;
  redeemWindowMs?: number;
}

/**
 * 轻量内存滑动窗口限流器，保护登录、注册与授权码兑换接口防暴力破解与恶意刷取。
 */
export class AuthRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly loginMax: number;
  private readonly loginWindowMs: number;
  private readonly registerMax: number;
  private readonly registerWindowMs: number;
  private readonly redeemMax: number;
  private readonly redeemWindowMs: number;

  constructor(opts?: AuthRateLimitOptions) {
    this.loginMax = opts?.loginMax ?? AUTH_RATE_LIMIT_LOGIN_MAX;
    this.loginWindowMs = opts?.loginWindowMs ?? AUTH_RATE_LIMIT_LOGIN_WINDOW_MS;
    this.registerMax = opts?.registerMax ?? AUTH_RATE_LIMIT_REGISTER_MAX;
    this.registerWindowMs = opts?.registerWindowMs ?? AUTH_RATE_LIMIT_REGISTER_WINDOW_MS;
    this.redeemMax = opts?.redeemMax ?? AUTH_RATE_LIMIT_REDEEM_MAX;
    this.redeemWindowMs = opts?.redeemWindowMs ?? AUTH_RATE_LIMIT_REDEEM_WINDOW_MS;
  }

  consume(action: 'login' | 'register' | 'redeem', ip: string, now = Date.now()): void {
    const limit =
      action === 'login' ? this.loginMax : action === 'register' ? this.registerMax : this.redeemMax;
    const windowMs =
      action === 'login'
        ? this.loginWindowMs
        : action === 'register'
          ? this.registerWindowMs
          : this.redeemWindowMs;
    const key = `${action}:${ip}`;
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= limit) {
      this.buckets.set(key, recent);
      throw new TooManyRequestsError(
        action === 'login'
          ? '登录尝试过于频繁，请稍后再试'
          : action === 'register'
            ? '注册请求过于频繁，请稍后再试'
            : '授权码兑换尝试过于频繁，请稍后再试',
      );
    }

    recent.push(now);
    this.buckets.delete(key);
    this.buckets.set(key, recent);

    while (this.buckets.size > AUTH_RATE_LIMIT_MAX_BUCKETS) {
      const oldest = this.buckets.keys().next().value;
      if (!oldest) break;
      this.buckets.delete(oldest);
    }
  }
}

export function extractClientIp(req: IncomingMessage, trustProxy = isTrustProxyEnabled()): string {
  if (trustProxy) {
    const cfIp = req.headers['cf-connecting-ip'];
    const cfVal = Array.isArray(cfIp) ? cfIp[0] : cfIp;
    if (cfVal && cfVal.trim()) return cfVal.trim().slice(0, 64);

    const xff = req.headers['x-forwarded-for'];
    const xffVal = Array.isArray(xff) ? xff[0] : xff;
    if (xffVal) {
      const first = xffVal.split(',')[0]?.trim();
      if (first) return first.slice(0, 64);
    }
  }

  return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export function parseCookieHeader(rawHeader: string | string[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!rawHeader) return out;
  const header = Array.isArray(rawHeader) ? rawHeader.join('; ') : rawHeader;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key && !out.has(key)) {
      out.set(key, val);
    }
  }
  return out;
}

export function extractBearerToken(req: IncomingMessage): string | null {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

export function resolveRequestAuth(req: IncomingMessage, authStore: AuthStore): RequestAuthResult {
  const bearer = extractBearerToken(req);
  if (bearer) {
    const user = authStore.resolveDeviceToken(bearer);
    return { user, via: user ? 'device_token' : 'none' };
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const rawSessionToken =
    cookies.get(SESSION_COOKIE_NAME) ?? cookies.get(LEGACY_SESSION_COOKIE_NAME);
  if (rawSessionToken) {
    const user = authStore.resolveSession(rawSessionToken);
    return {
      user,
      via: user ? 'session' : 'none',
      rawSessionToken,
    };
  }

  return { user: null, via: 'none' };
}

function shouldSetSecureCookie(req: IncomingMessage, trustProxy = isTrustProxyEnabled()): boolean {
  const mode = getCookieSecureMode();
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  if (trustProxy) {
    const xfProto = req.headers['x-forwarded-proto'];
    const protoVal = Array.isArray(xfProto) ? xfProto[0] : xfProto;
    if (protoVal && protoVal.toLowerCase().split(',')[0]?.trim() === 'https') {
      return true;
    }
  }
  const encrypted = (req.socket as { encrypted?: boolean } | undefined)?.encrypted;
  return Boolean(encrypted);
}

function buildSessionCookie(
  req: IncomingMessage,
  rawToken: string,
  maxAgeSec: number,
  cookieName = SESSION_COOKIE_NAME,
): string {
  const parts = [
    `${cookieName}=${rawToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (shouldSetSecureCookie(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export interface AuthRoutesContext {
  authStore: AuthStore;
  authMode: AuthMode;
  rwkvPolicy: RwkvPolicy;
  rateLimiter: AuthRateLimiter;
}

export async function handleAuthRoutes(
  ctx: AuthRoutesContext,
  auth: RequestAuthResult,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith('/api/auth/')) {
    return false;
  }

  const { authStore, authMode, rwkvPolicy, rateLimiter } = ctx;

  if (method === 'GET' && pathname === '/api/auth/me') {
    const publicUser = auth.user ? toPublicAuthUser(auth.user) : null;
    sendJson(res, 200, {
      ok: true,
      data: buildAuthStatus(authMode, rwkvPolicy, publicUser),
    });
    return true;
  }

  if (!isHostedMultiTenantMode(authMode)) {
    return false;
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const ip = extractClientIp(req);
    rateLimiter.consume('register', ip);
    const body = assertJsonObject(await readJsonBody(req));
    const user = authStore.registerUser(authMode, {
      username: requireString(body, 'username', '用户名'),
      password: requireString(body, 'password', '密码'),
      display_name: optionalString(body, 'display_name', '显示名称'),
      email: optionalNullableString(body, 'email', '邮箱'),
      invite_code: optionalString(body, 'invite_code', '邀请码'),
    });

    const ua = Array.isArray(req.headers['user-agent'])
      ? req.headers['user-agent'][0]
      : req.headers['user-agent'];
    const session = authStore.createSession(user.id, { userAgent: ua, ipHint: ip });
    const cookie = buildSessionCookie(req, session.rawToken, authStore.sessionTtlMs / 1000);
    sendJson(
      res,
      201,
      {
        ok: true,
        data: buildAuthStatus(authMode, rwkvPolicy, toPublicAuthUser(user)),
      },
      { 'Set-Cookie': cookie },
    );
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const ip = extractClientIp(req);
    rateLimiter.consume('login', ip);
    const body = assertJsonObject(await readJsonBody(req));
    const identifier =
      optionalString(body, 'identifier', '账号') ??
      requireString(body, 'username', '账号');
    const password = requireString(body, 'password', '密码');
    const user = authStore.authenticatePassword(identifier, password);

    const ua = Array.isArray(req.headers['user-agent'])
      ? req.headers['user-agent'][0]
      : req.headers['user-agent'];
    const session = authStore.createSession(user.id, { userAgent: ua, ipHint: ip });
    const cookie = buildSessionCookie(req, session.rawToken, authStore.sessionTtlMs / 1000);
    sendJson(
      res,
      200,
      {
        ok: true,
        data: buildAuthStatus(authMode, rwkvPolicy, toPublicAuthUser(user)),
      },
      { 'Set-Cookie': cookie },
    );
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const cookies = parseCookieHeader(req.headers.cookie);
    const seen = new Set<string>();
    for (const sid of [cookies.get(SESSION_COOKIE_NAME), cookies.get(LEGACY_SESSION_COOKIE_NAME)]) {
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        authStore.revokeSession(sid);
      }
    }
    const clearCookies = [
      buildSessionCookie(req, '', 0, SESSION_COOKIE_NAME),
      buildSessionCookie(req, '', 0, LEGACY_SESSION_COOKIE_NAME),
    ];
    sendJson(
      res,
      200,
      {
        ok: true,
        data: buildAuthStatus(authMode, rwkvPolicy, null),
      },
      { 'Set-Cookie': clearCookies },
    );
    return true;
  }

  if (method === 'PATCH' && pathname === '/api/auth/profile') {
    if (!auth.user) throw new UnauthorizedError();
    const body = assertJsonObject(await readJsonBody(req));
    const updated = authStore.updateProfile(auth.user.id, {
      display_name: optionalString(body, 'display_name', '显示名称'),
      email: optionalNullableString(body, 'email', '邮箱'),
    });
    sendJson(res, 200, {
      ok: true,
      data: buildAuthStatus(authMode, rwkvPolicy, toPublicAuthUser(updated)),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/password') {
    if (!auth.user) throw new UnauthorizedError();
    const body = assertJsonObject(await readJsonBody(req));
    const currentPassword = requireString(body, 'current_password', '当前密码');
    const newPassword = requireString(body, 'new_password', '新密码');
    authStore.changePassword(
      auth.user.id,
      currentPassword,
      newPassword,
      auth.via === 'session' ? auth.rawSessionToken : undefined,
    );
    sendJson(res, 200, { ok: true, data: { updated: true } });
    return true;
  }

  if (method === 'GET' && pathname === '/api/auth/tokens') {
    if (!auth.user) throw new UnauthorizedError();
    sendJson(res, 200, {
      ok: true,
      data: { tokens: authStore.listDeviceTokens(auth.user.id) },
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/tokens') {
    if (!auth.user) throw new UnauthorizedError();
    const body = assertJsonObject(await readJsonBody(req));
    const label = requireString(body, 'label', '设备名称');
    const created = authStore.createDeviceToken(auth.user.id, label);
    sendJson(res, 201, { ok: true, data: created });
    return true;
  }

  const tokenDeleteMatch = /^\/api\/auth\/tokens\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && tokenDeleteMatch) {
    if (!auth.user) throw new UnauthorizedError();
    const id = decodePathParam(tokenDeleteMatch[1]!, 'token_id');
    sendJson(res, 200, {
      ok: true,
      data: authStore.revokeDeviceToken(auth.user.id, id),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/redeem') {
    if (!auth.user) throw new UnauthorizedError();
    rateLimiter.consume('redeem', extractClientIp(req));
    const body = assertJsonObject(await readJsonBody(req));
    const code = requireString(body, 'code', '授权码');
    const redeemed = authStore.redeemLicenseCode(auth.user.id, code);
    sendJson(res, 200, {
      ok: true,
      data: {
        auth: buildAuthStatus(authMode, rwkvPolicy, toPublicAuthUser(redeemed.user)),
        applied: redeemed.applied,
      },
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/invites') {
    if (!auth.user) throw new UnauthorizedError();
    if (auth.user.role !== 'owner') {
      throw new ForbiddenError('仅 Owner 管理员可生成邀请码');
    }
    const body = assertJsonObject(await readJsonBody(req));
    const invite = authStore.createInviteCode(auth.user.id, {
      maxUses: optionalNumber(body, 'max_uses', 'max_uses'),
      expiresInHours: optionalNumber(body, 'expires_in_hours', 'expires_in_hours'),
    });
    sendJson(res, 201, { ok: true, data: invite });
    return true;
  }

  return false;
}
