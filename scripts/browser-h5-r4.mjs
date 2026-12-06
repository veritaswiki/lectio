#!/usr/bin/env node
/**
 * Wave H5-H6 / R4 (Trifusion Finale: Outliner-Whiteboard Sync + Knowledge Graph + Right Split Sidebar + Roam Export)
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
const SCREENSHOT_DIR = process.env.LECTIO_H5_SCREENSHOT_DIR || '/tmp/lectio-h5-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`H5 E2E assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h5-e2e-'));

  console.log('Lectio Wave H5–H6 / R4 Trifusion Finale Real Chromium E2E (2× DPR)');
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

    // Seed note & outliner blocks with [[link]], ((uid)), #tag
    const noteResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '间隔重复原理',
        body: '- 核心机制：[[主动回忆]] + 提取难度 #fsrs',
        tags: 'fsrs,neuro',
      }),
    });
    const seededNote = (await noteResp.json())?.data?.note;
    record('Seed linked note for Right Split Sidebar & Graph', Boolean(seededNote?.id), seededNote?.id);

    await fetch(`${ephemeral.baseUrl}/api/outliner/${encodeURIComponent(firstTopic.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [
          { id: 'blk_h5_1', doc_id: firstTopic.id, parent_id: null, position: 0, text: '核心结论：[[间隔重复原理]] 与 #fsrs 记忆曲线', collapsed: false, props: {} },
          { id: 'blk_h5_2', doc_id: firstTopic.id, parent_id: 'blk_h5_1', position: 0, text: '延伸引用 ((blk_h5_1)) 支持发送到白板与 Shift+Click 分屏对照', collapsed: false, props: {} },
        ],
      }),
    });

    const wbResp = await fetch(`${ephemeral.baseUrl}/api/whiteboards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'H5 Trifusion Map' }),
    });
    const wbJson = await wbResp.json();
    const boardId = wbJson?.data?.board?.id || wbJson?.data?.id;
    record('Seed whiteboard via POST /api/whiteboards', Boolean(boardId), boardId);

    // Verify Roam JSON & Markdown Bundle Export endpoints
    const roamRes = await fetch(`${ephemeral.baseUrl}/api/export/roam-json`);
    const roamJson = await roamRes.json();
    record(
      'GET /api/export/roam-json preserves pages & whiteboards',
      roamRes.ok && roamJson?.format === 'lectio-roam-json' && roamJson?.pages?.length > 0 && roamJson?.whiteboards?.length > 0,
      `pages=${roamJson?.pages?.length}, boards=${roamJson?.whiteboards?.length}`,
    );

    const mdRes = await fetch(`${ephemeral.baseUrl}/api/export/markdown-bundle`);
    const mdBuf = await mdRes.arrayBuffer();
    record('GET /api/export/markdown-bundle returns non-empty ZIP', mdRes.ok && mdBuf.byteLength > 100, `bytes=${mdBuf.byteLength}`);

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

    // 2. Toggle Outliner & Shift+Click [[link]] to open Right Split Sidebar (Pinboard)
    await evaluate(`document.querySelector('button[aria-label="切换为嵌套大纲模式"]')?.click()`);
    await waitUntil(`document.querySelectorAll('.ol-row').length > 0`, 'outliner rows', 8000);
    await delay(400);

    await evaluate(`(() => {
      const inputs = document.querySelectorAll('.ol-row .ol-input');
      if (inputs[1]) inputs[1].focus();
      else if (inputs[0]) inputs[0].blur();
    })()`);
    await delay(250);
    const chipFound = await evaluate(`(() => {
      const chip = document.querySelector('.ol-inline-link, .ol-inline-tag, .ol-bullet-btn');
      if (!chip) return false;
      chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
      return true;
    })()`);
    record('Found and Shift-Clicked inline link/tag chip', chipFound);
    await waitUntil(`document.querySelectorAll('.pin-card, .pin-dock').length > 0`, 'right split sidebar', 8000);
    await delay(400);
    const splitMetrics = await evaluate(`({
      pinnedCards: document.querySelectorAll('.pin-card, .pin-dock').length,
      sw: document.documentElement.scrollWidth
    })`);
    record('Shift-Click opens Right Split Sidebar with zero overflow', splitMetrics.pinnedCards > 0 && splitMetrics.sw <= 1440, JSON.stringify(splitMetrics));

    // Capture Desktop 1440 White (Outliner + Right Split Sidebar)
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-white.png'));
    record('Captured desktop-1440-white.png (2× DPR)', true);

    // 3. Open ⌘K -> 知识星图 (KnowledgeGraphModal) in Carbon Noir Dark mode
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(250);
    await evaluate(`document.querySelector('button[aria-label="全局搜索与命令面板"]')?.click()`);
    await waitUntil(`Array.from(document.querySelectorAll('[cmdk-item], .cmdk-item, [role="option"]')).some(el => el.textContent.includes('知识星图'))`, 'cmdk graph item', 8000);
    await evaluate(`Array.from(document.querySelectorAll('[cmdk-item], .cmdk-item, [role="option"]')).find(el => el.textContent.includes('知识星图'))?.click()`);
    await waitUntil(`Boolean(document.querySelector('.kg-modal canvas.kg-canvas'))`, 'knowledge graph modal', 8000);
    await delay(500);

    const graphMetrics = await evaluate(`(() => {
      const modal = document.querySelector('.kg-modal');
      const canvas = document.querySelector('.kg-canvas');
      const stat = document.querySelector('.kg-stat-pill')?.textContent || '';
      const rect = canvas ? canvas.getBoundingClientRect() : { width: 0, height: 0 };
      const tags = (modal?.getAttribute('data-tag-labels') || '').split('|').filter(Boolean);
      const badTags = tags.filter((t) => t === '#,' || t.length <= 2);
      const activeToasts = document.querySelectorAll('[data-sonner-toast]').length;
      return { width: rect.width, height: rect.height, stat, tags, badTags, activeToasts, sw: document.documentElement.scrollWidth };
    })()`);
    record(
      'Knowledge Graph Canvas2D renders intact tags (0 char/comma fragments) & 0 obscuring toast',
      graphMetrics.width > 200 &&
        graphMetrics.height > 150 &&
        graphMetrics.tags.includes('#fsrs') &&
        graphMetrics.tags.includes('#neuro') &&
        graphMetrics.badTags.length === 0 &&
        graphMetrics.activeToasts === 0 &&
        graphMetrics.sw <= 1440,
      JSON.stringify(graphMetrics),
    );

    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-dark.png'));
    record('Captured desktop-1440-dark.png (2× DPR, Knowledge Graph)', true);

    // 4. Mobile 390×844 White (Outliner + Right Split Drawer)
    await evaluate(`document.querySelector('button[aria-label="关闭知识星图"]')?.click()`);
    await evaluate(`if (document.documentElement.dataset.theme === 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await delay(450);
    const swMobileWhite = await evaluate(`document.documentElement.scrollWidth`);
    record('Mobile 390 White zero horizontal overflow', swMobileWhite <= 390, `sw=${swMobileWhite}`);
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-white.png'));
    record('Captured mobile-390-white.png (2× DPR)', true);

    // 5. Mobile 390×844 Dark (Knowledge Graph responsive)
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await evaluate(`document.querySelector('button[aria-label="全局搜索与命令面板"]')?.click()`);
    await waitUntil(`Array.from(document.querySelectorAll('[cmdk-item], .cmdk-item, [role="option"]')).some(el => el.textContent.includes('知识星图'))`, 'mobile cmdk graph', 8000);
    await evaluate(`Array.from(document.querySelectorAll('[cmdk-item], .cmdk-item, [role="option"]')).find(el => el.textContent.includes('知识星图'))?.click()`);
    await waitUntil(`Boolean(document.querySelector('.kg-modal canvas.kg-canvas'))`, 'mobile graph modal', 8000);
    await delay(450);
    const mobileGraphMetrics = await evaluate(`(() => {
      const head = document.querySelector('.kg-head');
      const title = document.querySelector('.kg-title-group h2');
      const closeBtn = document.querySelector('.kg-close-btn');
      const legend = document.querySelector('.kg-legend');
      const zoom = document.querySelector('.kg-zoom-controls');
      const hRect = head ? head.getBoundingClientRect() : { height: 999 };
      const tRect = title ? title.getBoundingClientRect() : { top: 0 };
      const cRect = closeBtn ? closeBtn.getBoundingClientRect() : { top: 999 };
      const lRect = legend ? legend.getBoundingClientRect() : { top: 0 };
      const zRect = zoom ? zoom.getBoundingClientRect() : { bottom: 999 };
      return {
        sw: document.documentElement.scrollWidth,
        headHeight: Math.round(hRect.height),
        sameRow: Math.abs(tRect.top - cRect.top) <= 10,
        zoomAboveLegend: zRect.bottom <= lRect.top + 1,
        activeToasts: document.querySelectorAll('[data-sonner-toast]').length,
      };
    })()`);
    record(
      'Mobile 390 Dark Knowledge Graph single-row header, unobscured legend & 0 overflow',
      mobileGraphMetrics.sw <= 390 &&
        mobileGraphMetrics.headHeight <= 56 &&
        mobileGraphMetrics.sameRow &&
        mobileGraphMetrics.zoomAboveLegend &&
        mobileGraphMetrics.activeToasts === 0,
      JSON.stringify(mobileGraphMetrics),
    );
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-dark.png'));
    record('Captured mobile-390-dark.png (2× DPR)', true);

    record('Zero console/page errors', consoleErrors.length === 0, consoleErrors.join('; '));
    record('Zero API 5xx responses', api5xx.length === 0, api5xx.join('; '));

    console.log(`\nPASS: Wave H5–H6 / R4 E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
  } finally {
    await closeChrome(chrome, opened?.browser).catch(() => {});
    await ephemeral.stop().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
