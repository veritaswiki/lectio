/**
 * 隔离临时 Symbiote 服务启动器（供 browser-smoke 与 jev-lab 复用）。
 *
 * 支持回环端口分配、NO_PROXY 回环保底、种子库复制、健康轮询以及 SIGTERM + wait 干净收尾。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * 确保当前进程及子进程的 NO_PROXY/no_proxy 包含 127.0.0.1 与 localhost，
 * 绝不清除或绕过外部 HTTP_PROXY / HTTPS_PROXY。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function ensureLoopbackNoProxy(env = process.env) {
  const raw = env.NO_PROXY || env.no_proxy || '';
  const items = new Set(
    raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
  items.add('127.0.0.1');
  items.add('localhost');
  const merged = [...items].join(',');
  env.NO_PROXY = merged;
  env.no_proxy = merged;
  return env;
}

/**
 * 在 127.0.0.1 上申请一个空闲 TCP 端口。
 * @returns {Promise<number>}
 */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * 探测已有服务是否在线且数据库可用。
 * @param {string} baseUrl
 * @param {number} [timeoutMs]
 * @returns {Promise<Record<string, any> | null>}
 */
export async function probeHealth(baseUrl, timeoutMs = 1500) {
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    const data = payload?.data;
    return data?.alive === true && data?.db_ok === true ? data : null;
  } catch {
    return null;
  }
}

/**
 * 轮询等待服务健康就绪。
 * @param {string} baseUrl
 * @param {{ timeoutMs?: number; requireWorker?: boolean; getLogs?: () => string }} [options]
 */
export async function waitForHealth(
  baseUrl,
  { timeoutMs = 60000, requireWorker = false, requireDbOk = true, getLogs } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
      });
      const payload = await res.json();
      const data = payload?.data || {};
      if (data.alive && (!requireDbOk || data.db_ok) && (!requireWorker || data.worker_alive)) {
        return data;
      }
      last = JSON.stringify(data);
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const extra = getLogs ? `\n${getLogs().slice(-2000)}` : '';
  throw new Error(`临时服务未就绪（${baseUrl}）：${last}${extra}`);
}

/**
 * 向子进程发送 SIGTERM 并等待彻底退出（超时 SIGKILL 兜底）。
 * @param {import('node:child_process').ChildProcess | null | undefined} child
 * @param {number} [timeoutMs]
 */
export function stopChildProcess(child, timeoutMs = 6000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve(undefined);
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/**
 * 用 packaging/mygo/seed 初始化隔离的临时数据目录。
 * @param {string} seedDir
 * @param {string} [prefix]
 */
export function createSeededTempDataDir(seedDir, prefix = 'symbiote-ephemeral-data-') {
  const seedDb = path.join(seedDir, 'symbiote.db');
  if (!fs.existsSync(seedDb)) {
    throw new Error(`找不到种子数据库：${seedDb}`);
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  for (const name of ['symbiote.db', 'assets', 'mirror', 'checkpoints']) {
    const src = path.join(seedDir, name);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(dataDir, name), { recursive: true, force: true });
    }
  }
  const manifestPath = path.join(seedDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    fs.copyFileSync(manifestPath, path.join(dataDir, '.seed.json'));
  }
  return dataDir;
}

/**
 * 启动独立临时 `server/standalone.ts` 进程。
 * @param {{
 *   rootDir: string;
 *   dataDir: string;
 *   logFile?: string;
 *   requireWorker?: boolean;
 *   requireDbOk?: boolean;
 *   removeDataDirOnStop?: boolean;
 *   extraEnv?: Record<string, string>;
 * }} options
 */
export async function startEphemeralServer({
  rootDir,
  dataDir,
  logFile,
  requireWorker = false,
  requireDbOk = true,
  removeDataDirOnStop = false,
  extraEnv = {},
}) {
  ensureLoopbackNoProxy(process.env);
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = ensureLoopbackNoProxy({
    ...process.env,
    SYMBIOTE_DATA_DIR: dataDir,
    SYMBIOTE_HOST: '127.0.0.1',
    SYMBIOTE_PORT: String(port),
    SYMBIOTE_PARENT_PID: String(process.pid),
    ...extraEnv,
  });

  /** @type {number | null} */
  let logFd = null;
  let recentLogs = '';
  /** @type {import('node:child_process').StdioOptions} */
  let stdio = ['ignore', 'pipe', 'pipe'];
  if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    logFd = fs.openSync(logFile, 'a');
    stdio = ['ignore', logFd, logFd];
  }

  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', path.join(rootDir, 'server', 'standalone.ts')],
    { cwd: rootDir, env, stdio },
  );

  if (!logFile) {
    const appendLog = (chunk) => {
      recentLogs = (recentLogs + chunk.toString()).slice(-4000);
    };
    child.stdout?.on('data', appendLog);
    child.stderr?.on('data', appendLog);
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopChildProcess(child);
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
      logFd = null;
    }
    if (removeDataDirOnStop) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };

  try {
    const health = await waitForHealth(baseUrl, {
      requireWorker,
      requireDbOk,
      getLogs: () =>
        logFile && fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : recentLogs,
    });
    return { baseUrl, port, dataDir, health, child, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
