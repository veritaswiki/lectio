import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isLocalSingleUserMode } from '../shared/runtimeMode.ts';
import { AuthStore } from './auth/authStore.ts';
import { StorePool } from './auth/storePool.ts';
import {
  getAuthMode,
  getDefaultDataDir,
  getParentPid,
  getReadyFilePath,
  getRwkvPolicy,
  getServerHost,
  getServerPort,
} from './config.ts';
import { sendApiError, serveCompressedStaticFile } from './http/httpUtils.ts';
import { logError } from './logger.ts';
import { createApiHandler, createMultiUserApiHandler } from './router.ts';
import { PROJECT_ROOT } from './scheduler/types.ts';
import { SymbioteStore } from './store.ts';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.webmanifest']);

/**
 * 入口 HTML 必须每次回源，否则部署后浏览器会继续用旧 HTML，继续引用旧 hash 资源。
 * /assets/ 下的文件名带内容 hash，可以永久缓存；其余静态文件也按不缓存处理。
 */
function cacheControlFor(pathname: string, ext: string): string {
  if (ext === '.html' || pathname === '/') {
    return 'no-store, no-cache, must-revalidate';
  }
  if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'no-cache';
}

function isImmutableAssetPath(pathname: string): boolean {
  return pathname.startsWith('/assets/') || pathname.startsWith('/fonts/');
}

function resolveStaticFile(distDir: string, pathname: string): string | null {
  const relReq = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = path.resolve(distDir, relReq);
  const rel = path.relative(distDir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return isImmutableAssetPath(pathname) ? null : path.join(distDir, 'index.html');
  }
  try {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) return candidate;
  } catch {
    // Missing hashed asset must 404 instead of serving index.html with JS/CSS MIME mismatch
  }
  return isImmutableAssetPath(pathname) ? null : path.join(distDir, 'index.html');
}

function writeReadyFile(file: string | null | undefined, payload: Record<string, unknown>): void {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
}

function removeReadyFile(file: string | null | undefined): void {
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    // 已被清理或从未写入，不影响退出
  }
}

/**
 * 父进程是否还活着。Linux 额外读 /proc/<pid>/stat 的 state 位，Z/X 视为已死。
 */
function parentAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closing = stat.lastIndexOf(')');
    const state = stat.slice(closing + 2, closing + 3);
    return state !== 'Z' && state !== 'X' && state !== 'x';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const host = getServerHost();
  const port = getServerPort();
  const readyFile = getReadyFilePath();
  const authMode = getAuthMode();
  const rwkvPolicy = getRwkvPolicy(authMode);

  let dataDirDisplay: string;
  let handleApi: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
  let closeResources: () => Promise<void>;

  if (isLocalSingleUserMode(authMode)) {
    const store = new SymbioteStore();
    await store.init();
    dataDirDisplay = store.dataDir;
    handleApi = createApiHandler(store);
    closeResources = async () => {
      await store.close();
    };
  } else {
    const authStore = new AuthStore(getDefaultDataDir());
    const storePool = new StorePool({ authStore, rwkvPolicy });
    dataDirDisplay = authStore.rootDir;
    handleApi = createMultiUserApiHandler({
      authStore,
      storePool,
      authMode,
      rwkvPolicy,
    });
    if (!authStore.hasOwner()) {
      console.log(
        '[lectio] Note: no owner account initialized yet. Run `npm run auth:init-owner` to bind existing root data.',
      );
    }
    closeResources = async () => {
      await storePool.closeAll();
      authStore.close();
    };
  }

  const distDir = path.resolve(PROJECT_ROOT, 'dist');
  let hasDist = fs.existsSync(distDir);

  const server = http.createServer(async (req, res) => {
    try {
      const handled = await handleApi(req, res);
      if (handled) return;

      if (!hasDist) {
        hasDist = fs.existsSync(distDir);
      }
      if (!hasDist) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(
          'Lectio API is running. Run `npm run build` for static UI or `npm run dev` for Vite workbench.',
        );
        return;
      }

      const url = new URL(req.url || '/', `http://${host}:${port}`);
      const filePath = resolveStaticFile(distDir, url.pathname);
      if (!filePath) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Asset not found');
        return;
      }
      const ext = path.extname(filePath);
      await serveCompressedStaticFile(
        req,
        res,
        filePath,
        {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': cacheControlFor(url.pathname, ext),
          'X-Content-Type-Options': 'nosniff',
          ...(ext === '.html' || url.pathname === '/' ? { Pragma: 'no-cache', Expires: '0' } : {}),
        },
        COMPRESSIBLE_EXTS.has(ext),
      );
    } catch (err: unknown) {
      sendApiError(res, err, { method: req.method, pathname: req.url });
    }
  });

  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    console.log(
      `[lectio] Workbench server ready at http://${host}:${actualPort} (auth=${authMode}, rwkv=${rwkvPolicy})`,
    );
    console.log(`[lectio] Data root: ${dataDirDisplay}`);
    writeReadyFile(readyFile, {
      host,
      port: actualPort,
      pid: process.pid,
      data_dir: dataDirDisplay,
      auth_mode: authMode,
      rwkv_policy: rwkvPolicy,
    });
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    removeReadyFile(readyFile);
    server.close();
    await closeResources();
    process.exit(0);
  };

  const parentPid = getParentPid();
  if (parentPid > 0) {
    const timer = setInterval(() => {
      if (!parentAlive(parentPid)) {
        clearInterval(timer);
        void shutdown();
      }
    }, 2000);
    timer.unref();
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => removeReadyFile(readyFile));
}

main().catch((err) => {
  logError('standalone', 'Fatal startup error', err);
  process.exit(1);
});
