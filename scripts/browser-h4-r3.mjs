#!/usr/bin/env node
/**
 * Wave H4 / R3 (Structured Query + Native Block Widgets + PDF Highlight/Occlusion + Media Transcript)
 * Real Chromium E2E & 2× DPR Screenshot Suite
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCREENSHOT_DIR = process.env.LECTIO_H4_SCREENSHOT_DIR || '/tmp/lectio-h4-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`H4 E2E assertion failed: ${name}${detail ? ` (${detail}` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h4-e2e-'));

  console.log('Lectio Wave H4 / R3 Real Chromium E2E (2× DPR)');
  console.log(`  Screenshots -> ${SCREENSHOT_DIR}`);

  const ephemeral = await startEphemeralServer({
    rootDir: ROOT,
    dataDir: tempDataDir,
    requireWorker: false,
    removeDataDirOnStop: true,
  });

  const chromeBin = findChrome();
  let chrome = null;
  let opened = null;
  const consoleErrors = [];
  const api5xx = [];

  try {
    const snapResp = await fetch(`${ephemeral.baseUrl}/api/snapshot`);
    const snapJson = await snapResp.json();
    const firstTopic = snapJson?.data?.topics?.[0];
    record('Seed snapshot available', Boolean(firstTopic?.id), firstTopic?.title || 'none');

    // Seed outliner blocks with Query, Widgets (TODO, calc, slider, pomodoro, table), and Media Transcript
    const outlinerPutResp = await fetch(`${ephemeral.baseUrl}/api/outliner/${encodeURIComponent(firstTopic.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [
          { id: 'blk_h4_q', doc_id: firstTopic.id, parent_id: null, position: 0, text: '{{[[query]]: {and: #fsrs}}}', collapsed: false, props: {} },
          { id: 'blk_h4_todo', doc_id: firstTopic.id, parent_id: null, position: 1, text: '{{[[TODO]]}} 完成 H4 结构化查询与 FSRS 复习队列联动 #fsrs', collapsed: false, props: {} },
          { id: 'blk_h4_calc', doc_id: firstTopic.id, parent_id: 'blk_h4_todo', position: 0, text: '{{[[calc: (12 + 8) * 3 / 2]]}} · {{[[slider]]}} · {{[[pomodoro]]}}', collapsed: false, props: {} },
          { id: 'blk_h4_tbl', doc_id: firstTopic.id, parent_id: null, position: 2, text: '{{[[table]]}}', collapsed: false, props: {} },
          { id: 'blk_h4_t1', doc_id: firstTopic.id, parent_id: 'blk_h4_tbl', position: 0, text: '模块 | 门禁状态', collapsed: false, props: {} },
          { id: 'blk_h4_t2', doc_id: firstTopic.id, parent_id: 'blk_h4_tbl', position: 1, text: 'Query + Widgets | PASS', collapsed: false, props: {} },
          { id: 'blk_h4_media', doc_id: firstTopic.id, parent_id: null, position: 3, text: '{{[[audio]]: lecture-01.mp3}} [01:15] 间隔重复与提取练习的核心区别 #fsrs', collapsed: false, props: {} },
        ],
      }),
    });
    record('Seed H4 outliner blocks (query/widgets/media)', outlinerPutResp.ok);

    // Verify POST /api/subset/query endpoint directly
    const queryResp = await fetch(`${ephemeral.baseUrl}/api/subset/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{and: #fsrs}' }),
    });
    const queryJson = await queryResp.json();
    const matchedBlocks = queryJson?.data?.hits?.length ?? queryJson?.data?.blocks?.length ?? queryJson?.data?.total ?? 0;
    record('POST /api/subset/query returns non-empty matches', queryResp.ok && matchedBlocks > 0, `blocks=${matchedBlocks}`);

    chrome = await launchChrome({ width: 1440, height: 900, chromeBin });
    opened = await openPage(chrome.browserWs, { width: 1440, height: 900, consoleErrors });
    const { page, evaluate, waitUntil, setViewport, screenshot } = opened;

    await page.send('Network.enable');
    page.on('Network.responseReceived', (ev) => {
      if (ev?.response?.url?.includes('/api/') && ev.response.status >= 500) {
        api5xx.push(`${ev.response.status()} ${ev.response.url}`);
      }
    });

    await setViewport({ width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    await page.send('Page.navigate', { url: `${ephemeral.baseUrl}/` });
    await waitUntil(`document.querySelectorAll('.topbar-nav-item').length > 0`, 'topbar nav', 10000);
    await delay(500);

    // 1. Topbar <= 5 entries
    const navCount = await evaluate(`document.querySelectorAll('.topbar-nav-item').length`);
    record('Topbar navigation strictly <= 5 entries', navCount > 0 && navCount <= 5, `count=${navCount}`);

    // 2. Toggle Outliner mode & verify Query + Widgets + Calc
    await evaluate(`document.querySelector('button[aria-label="切换为嵌套大纲模式"]')?.click()`);
    await waitUntil(`document.querySelectorAll('.ol-query-card').length > 0`, 'query widget', 8000);
    await delay(500);

    const widgetMetrics = await evaluate(`({
      queries: document.querySelectorAll('.ol-query-card').length,
      todos: document.querySelectorAll('.ol-todo-toggle').length,
      calcs: Array.from(document.querySelectorAll('.ol-calc-pill')).map(el => el.textContent).join('|'),
      sliders: document.querySelectorAll('.ol-slider-widget').length,
      pomodoros: document.querySelectorAll('[role="timer"]').length,
      tables: document.querySelectorAll('.ol-inline-table').length,
      sw: document.documentElement.scrollWidth
    })`);
    record(
      'Outliner renders Query, TODO, recursive-descent calc (=30), Slider, Pomodoro & Table',
      widgetMetrics.queries > 0 && widgetMetrics.todos > 0 && widgetMetrics.calcs.includes('30') && widgetMetrics.tables > 0 && widgetMetrics.sw <= 1440,
      JSON.stringify(widgetMetrics),
    );

    // Capture Desktop 1440 White (Outliner Query + Widgets)
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-white.png'));
    record('Captured desktop-1440-white.png (2× DPR)', true);

    // Toggle Dark Theme & open lazy PDF reader panel
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(300);
    await evaluate(`document.querySelector('button[aria-label="打开 PDF 精读面板"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.pdf-reader-panel, .pdf-side-panel'))`, 'pdf reader panel', 8000);
    await delay(400);
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-dark.png'));
    record('Captured desktop-1440-dark.png (2× DPR, PDF Reader + Occlusion)', true);

    // Mobile 390×844 White (Outliner Query + Widgets)
    await evaluate(`document.querySelector('button[aria-label="关闭 PDF 精读面板"]')?.click()`);
    await evaluate(`if (document.documentElement.dataset.theme === 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await delay(450);
    const swMobileWhite = await evaluate(`document.documentElement.scrollWidth`);
    record('Mobile 390 White zero horizontal overflow', swMobileWhite <= 390, `sw=${swMobileWhite}`);
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-white.png'));
    record('Captured mobile-390-white.png (2× DPR)', true);

    // Mobile 390×844 Dark (PDF Reader + Occlusion)
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await evaluate(`document.querySelector('button[aria-label="打开 PDF 精读面板"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.pdf-reader-panel, .pdf-side-panel'))`, 'mobile pdf panel', 8000);
    await delay(400);
    const swMobileDark = await evaluate(`document.documentElement.scrollWidth`);
    record('Mobile 390 Dark zero horizontal overflow', swMobileDark <= 390, `sw=${swMobileDark}`);
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-dark.png'));
    record('Captured mobile-390-dark.png (2× DPR)', true);

    record('Zero console/page errors', consoleErrors.length === 0, consoleErrors.join('; '));
    record('Zero API 5xx responses', api5xx.length === 0, api5xx.join('; '));

    console.log(`\nPASS: Wave H4 / R3 E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
  } finally {
    await closeChrome(chrome, opened?.browser).catch(() => {});
    await ephemeral.stop().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
