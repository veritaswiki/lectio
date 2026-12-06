/**
 * 极简 Chrome DevTools Protocol 客户端与启动器。
 *
 * 不依赖 Playwright/Puppeteer：浏览器验收与 JEV 实验台共用同一份真实 Chrome + CDP 实现，
 * 仅使用 Node 内置 fetch / WebSocket。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** @param {number} ms */
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CANDIDATE_CHROME_PATHS = [
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const KEY_CODES = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

/** @returns {string | undefined} */
export function findChrome() {
  return process.env.CHROME_BIN || CANDIDATE_CHROME_PATHS.find((candidate) => fs.existsSync(candidate));
}

/** @param {string} key */
function virtualKeyCodeFor(key) {
  if (Object.hasOwn(KEY_CODES, key)) return KEY_CODES[key];
  return key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
}

/** @param {NodeJS.ProcessEnv} baseEnv */
function withLoopbackNoProxy(baseEnv) {
  const raw = baseEnv.NO_PROXY || baseEnv.no_proxy || '';
  const entries = new Set(raw.split(',').map((item) => item.trim()).filter(Boolean));
  entries.add('127.0.0.1');
  entries.add('localhost');
  const merged = [...entries].join(',');
  return { ...baseEnv, NO_PROXY: merged, no_proxy: merged };
}

export class CdpClient {
  /** @param {WebSocket} ws */
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    /** @type {string | null} */
    this.sessionId = null;
    ws.addEventListener('message', (event) => this.handleMessage(event.data));
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP WebSocket 已关闭'));
      this.pending.clear();
    });
  }

  /** @param {string} url */
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 CDP 超时')), 15000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(undefined);
      }, { once: true });
      ws.addEventListener('error', (event) => {
        clearTimeout(timer);
        reject(new Error(`连接 CDP 失败：${event?.message || 'WebSocket error'}`));
      }, { once: true });
    });
    return new CdpClient(ws);
  }

  /** @param {unknown} raw */
  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${message.error.message} (${message.error.code})`));
      else pending.resolve(message.result);
      return;
    }
    if (!message.method) return;
    for (const listener of this.listeners.get(message.method) || []) {
      listener(message.params || {}, message.sessionId);
    }
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  off(method, listener) {
    const list = this.listeners.get(method);
    if (list) this.listeners.set(method, list.filter((item) => item !== listener));
  }

  waitFor(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待 ${method} 超时`)), timeoutMs);
      const listener = (params) => {
        clearTimeout(timer);
        this.off(method, listener);
        resolve(params);
      };
      this.on(method, listener);
    });
  }

  async send(method, params = {}, sessionId = this.sessionId) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/** @param {{ width?: number; height?: number; chromeBin?: string }} [options] */
const activeChromes = new Set();
let signalHooksInstalled = false;

function cleanupChromeSync(entry) {
  const child = entry?.child;
  if (child && child.pid) {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* ignore */ }
  }
  if (entry?.userDataDir) {
    try { fs.rmSync(entry.userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function ensureSignalCleanupHooks() {
  if (signalHooksInstalled) return;
  signalHooksInstalled = true;
  process.once('exit', () => {
    for (const entry of activeChromes) cleanupChromeSync(entry);
    activeChromes.clear();
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      for (const entry of activeChromes) cleanupChromeSync(entry);
      activeChromes.clear();
      process.exit(sig === 'SIGINT' ? 130 : 143);
    });
  }
}

export async function launchChrome({ width = 1440, height = 1000, chromeBin } = {}) {
  const chrome = chromeBin || findChrome();
  if (!chrome) throw new Error('找不到 Chrome/Chromium；可用 CHROME_BIN 指定');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-chrome-'));
  ensureSignalCleanupHooks();
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--proxy-bypass-list=127.0.0.1;localhost;<-loopback>',
      `--window-size=${width},${height}`,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { env: withLoopbackNoProxy(process.env), stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' },
  );

  let stderr = '';
  const browserWs = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome 启动超时\n${stderr.slice(-3000)}`)), 20000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出：code=${code} signal=${signal}\n${stderr.slice(-3000)}`));
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  const entry = { child, chrome, userDataDir, browserWs, stderr: () => stderr };
  activeChromes.add(entry);
  return entry;
}

/**
 * 安全关闭 Chrome 进程、CDP 连接并清理临时配置目录。
 * @param {{ child?: import('node:child_process').ChildProcess; userDataDir?: string } | null | undefined} chrome
 * @param {CdpClient | null | undefined} [browser]
 */
export async function closeChrome(chrome, browser) {
  try {
    await browser?.send('Browser.close');
  } catch {
    /* Chrome 可能已经退出 */
  }
  browser?.close();
  const child = chrome?.child;
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      const killGroup = (sig) => {
        if (child.pid && process.platform !== 'win32') {
          try { process.kill(-child.pid, sig); return; } catch { /* fallback */ }
        }
        try { child.kill(sig); } catch { /* ignore */ }
      };
      const timer = setTimeout(() => {
        killGroup('SIGKILL');
        resolve(undefined);
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
      try {
        killGroup('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve(undefined);
      }
    });
  }
  if (chrome) activeChromes.delete(chrome);
  cleanupChromeSync(chrome);
}

/**
 * 打开新标签页并挂载常用 CDP 控制函数与 console 错误采集。
 * @param {string} browserWs
 * @param {{ width?: number; height?: number; mobile?: boolean; consoleErrors?: string[] }} [options]
 */
export async function openPage(
  browserWs,
  { width = 1440, height = 1000, mobile = false, consoleErrors = [] } = {},
) {
  const browser = await CdpClient.connect(browserWs);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const page = browser;
  page.sessionId = sessionId;

  browser.on('Runtime.exceptionThrown', (params, eventSessionId) => {
    if (eventSessionId && eventSessionId !== page.sessionId) return;
    const detail = params?.exceptionDetails;
    consoleErrors.push(
      detail?.exception?.description || detail?.text || detail?.exception?.value || 'Unknown runtime exception',
    );
  });
  browser.on('Runtime.consoleAPICalled', (params, eventSessionId) => {
    if (eventSessionId && eventSessionId !== page.sessionId || params?.type !== 'error') return;
    consoleErrors.push(
      (params.args || [])
        .map((arg) => arg?.value ?? arg?.description ?? arg?.unserializableValue ?? '')
        .filter(Boolean)
        .join(' '),
    );
  });

  await page.send('Page.enable');
  await page.send('Runtime.enable');

  const setViewport = async ({
    width: w = width,
    height: h = height,
    deviceScaleFactor = 1,
    mobile: isMobile = false,
  } = {}) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor, mobile: isMobile });
  };
  await setViewport({ width, height, mobile });

  const evaluate = async (expression) => {
    const response = await page.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (response?.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Runtime.evaluate 失败',
      );
    }
    return response?.result?.value;
  };

  const waitUntil = async (expression, label, timeoutMs = 25000) => {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) return;
      } catch (error) {
        lastError = error;
      }
      await delay(160);
    }
    throw new Error(`等待「${label}」超时${lastError ? `：${lastError.message}` : ''}`);
  };

  const mouseClick = async (x, y, clickCount = 1) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
  };

  const pressKey = async (key, code, modOrOpts = 0) => {
    const opts =
      typeof modOrOpts === 'object' && modOrOpts !== null ? modOrOpts : { modifiers: Number(modOrOpts) || 0 };
    const vk = opts.keyCode ?? virtualKeyCodeFor(key);
    const modifiers = Number(opts.modifiers) || 0;
    const base = { key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };

  const screenshot = async (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { data } = await page.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };

  return { browser, page, evaluate, waitUntil, mouseClick, pressKey, setViewport, screenshot, consoleErrors };
}
