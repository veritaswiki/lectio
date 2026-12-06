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

    await waitUntil(
      `document.querySelectorAll('.ol-query-card .ol-query-hit').length >= 1 && !document.querySelector('.ol-query-card .ol-widget-err')`,
      'structured query hits rendered without syntax error',
      8000,
    );

    const widgetMetrics = await evaluate(`(() => {
      const qCard = document.querySelector('.ol-query-card');
      const fsrsBtn = qCard ? qCard.querySelector('.ol-widget-btn.is-primary') : null;
      const tbl = document.querySelector('.ol-inline-table');
      return {
        queries: document.querySelectorAll('.ol-query-card').length,
        queryErrors: document.querySelectorAll('.ol-query-card .ol-widget-err').length,
        queryHits: document.querySelectorAll('.ol-query-card .ol-query-hit').length,
        queryExpr: qCard?.querySelector('.ol-query-expr')?.textContent?.trim() || '',
        fsrsBtnEnabled: Boolean(fsrsBtn && !fsrsBtn.disabled),
        todos: document.querySelectorAll('.ol-todo-toggle').length,
        calcs: Array.from(document.querySelectorAll('.ol-calc-pill')).map(el => el.textContent).join('|'),
        sliders: document.querySelectorAll('.ol-slider-widget').length,
        pomodoros: document.querySelectorAll('[role="timer"]').length,
        tables: document.querySelectorAll('.ol-inline-table').length,
        thCount: tbl ? tbl.querySelectorAll('th').length : 0,
        tdCount: tbl ? tbl.querySelectorAll('td').length : 0,
        sw: document.documentElement.scrollWidth
      };
    })()`);
    record(
      'Outliner renders balanced Query (hits>=1, 0 errors, clickable FSRS), Widgets & multi-col Table',
      widgetMetrics.queries > 0 &&
        widgetMetrics.queryErrors === 0 &&
        widgetMetrics.queryHits >= 1 &&
        widgetMetrics.queryExpr === '{and: #fsrs}' &&
        widgetMetrics.fsrsBtnEnabled &&
        widgetMetrics.todos > 0 &&
        widgetMetrics.calcs.includes('30') &&
        widgetMetrics.thCount >= 2 &&
        widgetMetrics.tdCount >= 2 &&
        widgetMetrics.sw <= 1440,
      JSON.stringify(widgetMetrics),
    );

    // Capture Desktop 1440 White (Outliner Query + Widgets + Multi-Col Table)
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-white.png'));
    record('Captured desktop-1440-white.png (2× DPR)', true);

    // Toggle Dark Theme & open lazy PDF reader panel
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(300);
    await evaluate(`document.querySelector('button[aria-label="打开 PDF 精读面板"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.pdf-reader-panel, .pdf-side-panel'))`, 'pdf reader panel', 8000);
    await delay(400);

    // Verify Dark PDF primary button WCAG AA contrast (>= 4.5:1)
    const darkPdfContrast = await evaluate(`(() => {
      const parseRgb = (s) => {
        const m = String(s).match(/[0-9]+/g);
        return m && m.length >= 3 ? [Number(m[0]), Number(m[1]), Number(m[2])] : [0, 0, 0];
      };
      const lum = ([r, g, b]) => {
        const f = (v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (fg, bg) => {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const btn = document.querySelector('.pdf-reader-panel .ol-widget-btn.is-primary');
      const qBtn = document.querySelector('.ol-query-card .ol-widget-btn.is-primary');
      const btnStyle = btn ? getComputedStyle(btn) : null;
      const qStyle = qBtn ? getComputedStyle(qBtn) : null;
      return {
        pdfBtnContrast: btnStyle ? Number(ratio(parseRgb(btnStyle.color), parseRgb(btnStyle.backgroundColor)).toFixed(2)) : 0,
        pdfBtnOpacity: btnStyle ? Number(btnStyle.opacity) : 0,
        queryPrimaryContrast: qStyle ? Number(ratio(parseRgb(qStyle.color), parseRgb(qStyle.backgroundColor)).toFixed(2)) : 0,
      };
    })()`);
    record(
      'Dark mode PDF & Query primary buttons satisfy WCAG AA contrast >= 4.5:1',
      darkPdfContrast.pdfBtnContrast >= 4.5 &&
        darkPdfContrast.pdfBtnOpacity === 1 &&
        darkPdfContrast.queryPrimaryContrast >= 4.5,
      JSON.stringify(darkPdfContrast),
    );

    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-dark.png'));
    record('Captured desktop-1440-dark.png (2× DPR, PDF Reader + Occlusion)', true);

    // Mobile 390×844 White (Outliner Query + Widgets + Multiline Wrap)
    await evaluate(`document.querySelector('button[aria-label="关闭 PDF 精读面板"]')?.click()`);
    await evaluate(`if (document.documentElement.dataset.theme === 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await delay(500);
    const mobileWhiteMetrics = await evaluate(`(() => {
      const inputs = Array.from(document.querySelectorAll('.ol-input'));
      const clipped = inputs.filter((el) => el.scrollHeight > el.clientHeight + 3).map((el) => ({
        val: el.value.slice(0, 32),
        sh: el.scrollHeight,
        ch: el.clientHeight,
      }));
      return {
        sw: document.documentElement.scrollWidth,
        inputCount: inputs.length,
        clipped,
      };
    })()`);
    record(
      'Mobile 390 White zero horizontal overflow & zero multiline textarea clipping',
      mobileWhiteMetrics.sw <= 390 && mobileWhiteMetrics.inputCount >= 4 && mobileWhiteMetrics.clipped.length === 0,
      JSON.stringify(mobileWhiteMetrics),
    );
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-white.png'));
    record('Captured mobile-390-white.png (2× DPR)', true);

    // Mobile 390×844 Dark (PDF Reader + Single-Line Page Badge + Occlusion)
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await evaluate(`document.querySelector('button[aria-label="打开 PDF 精读面板"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.pdf-reader-panel, .pdf-side-panel'))`, 'mobile pdf panel', 8000);
    await delay(400);
    const mobileDarkMetrics = await evaluate(`(() => {
      const pill = document.querySelector('.pdf-page-pill');
      const rect = pill ? pill.getBoundingClientRect() : null;
      return {
        sw: document.documentElement.scrollWidth,
        pillHeight: rect ? Math.round(rect.height) : 999,
        pillText: pill ? pill.textContent?.trim() : '',
      };
    })()`);
    record(
      'Mobile 390 Dark zero overflow & single-line PDF page pill',
      mobileDarkMetrics.sw <= 390 && mobileDarkMetrics.pillHeight <= 30 && mobileDarkMetrics.pillText === '1 / 2',
      JSON.stringify(mobileDarkMetrics),
    );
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
