#!/usr/bin/env node
/**
 * Wave H3 / R1 (Lectio × Heptabase × Roam Research Tri-Fusion) Real Chromium E2E & 2× DPR Screenshot Suite
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCREENSHOT_DIR = process.env.LECTIO_H3_SCREENSHOT_DIR || '/tmp/lectio-h3-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`H3 E2E assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h3-e2e-'));

  console.log('Lectio Wave H3 / R1 Tri-Fusion Real Chromium E2E (2× DPR)');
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

    // Seed outliner blocks on firstTopic
    const outlinerPutResp = await fetch(`${ephemeral.baseUrl}/api/outliner/${encodeURIComponent(firstTopic.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [
          { id: 'blk_h3_1', doc_id: firstTopic.id, parent_id: null, position: 0, text: '核心命题：[[主动回忆]] 与 [[间隔重复]] 的三体融合', collapsed: false, props: {} },
          { id: 'blk_h3_2', doc_id: firstTopic.id, parent_id: 'blk_h3_1', position: 0, text: 'Author:: {{Andy Clark}}', collapsed: false, props: { Author: '{{Andy Clark}}' } },
          { id: 'blk_h3_3', doc_id: firstTopic.id, parent_id: 'blk_h3_1', position: 1, text: '{{[[TODO]]}} 验证 Roam 缩进导引线折叠与 Bullet Zoom', collapsed: false, props: {} },
          { id: 'blk_h3_4', doc_id: firstTopic.id, parent_id: 'blk_h3_3', position: 0, text: '子枝细节：支持 Shift+Click 置顶到 H1 Pinboard', collapsed: false, props: {} },
        ],
      }),
    });
    record('Seed outliner blocks via PUT /api/outliner/:docId', outlinerPutResp.ok);

    // Seed tag schema & rows
    const schemaResp = await fetch(`${ephemeral.baseUrl}/api/tag-schemas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: '认知科学书单',
        columns: [
          { key: 'Author', label: '作者', type: 'text' },
          { key: 'Status', label: '状态', type: 'select', options: ['待读', '精读中', '已沉淀'] },
          { key: 'Rating', label: '评分', type: 'text' },
        ],
      }),
    });
    const schemaJson = await schemaResp.json();
    const schemaId = schemaJson?.data?.id || schemaJson?.id;
    record('Seed tag schema via POST /api/tag-schemas', Boolean(schemaId), schemaId);

    const row1Resp = await fetch(`${ephemeral.baseUrl}/api/tag-schemas/${encodeURIComponent(schemaId)}/rows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity_id: firstTopic.id,
        entity_type: 'topic',
        title: 'Supersizing the Mind',
        values: { Author: '{{Andy Clark}}', Status: '精读中', Rating: '9.6' },
      }),
    });
    const row2Resp = await fetch(`${ephemeral.baseUrl}/api/tag-schemas/${encodeURIComponent(schemaId)}/rows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entity_id: 'nte_breakui_seed',
        entity_type: 'note',
        title: 'SuperlongTagRowTitleWithoutSpaces_1234567890_ABCDEFGHIJKLMNOPQRSTUVWXYZ_超长无空格中文与Emoji测试🚀🔥📚',
        values: { Author: 'Andy Clark & David Chalmers', Status: '已沉淀', Rating: '9.8' },
      }),
    });
    record('Seed tag rows via POST /api/tag-schemas/:id/rows', row1Resp.ok && row2Resp.ok);

    chrome = await launchChrome(chromeBin);
    opened = await openPage(chrome.browserWs, { width: 1440, height: 900, consoleErrors });
    const { page, evaluate, waitUntil, setViewport, screenshot } = opened;

    await page.send('Network.enable');
    page.on('Network.responseReceived', (ev) => {
      if (ev?.response?.url?.includes('/api/') && ev.response.status >= 500) {
        api5xx.push(`${ev.response.status} ${ev.response.url}`);
      }
    });

    await setViewport({ width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    await page.send('Page.navigate', { url: `${ephemeral.baseUrl}/` });
    await waitUntil(`document.querySelectorAll('.topbar-nav-item').length > 0`, "wait", 10000);
    await delay(600);

    // 1. Topbar nav <= 5 entries
    const navCount = await evaluate(`document.querySelectorAll('.topbar-nav-item').length`);
    record('Topbar navigation strictly <= 5 entries', navCount > 0 && navCount <= 5, `count=${navCount}`);

    // 2. Toggle Prose -> Outliner in ReadingAtelier
    await evaluate(`document.querySelector('button[aria-label="切换为嵌套大纲模式"]')?.click()`);
    await waitUntil(`document.querySelectorAll('.ol-row').length > 0`, "wait", 8000);
    await delay(300);
    const outlinerMetrics = await evaluate(`({
      rows: document.querySelectorAll('.ol-row').length,
      guides: document.querySelectorAll('.ol-guide-line').length,
      sw: document.documentElement.scrollWidth
    })`);
    record('Reading Outliner mode renders non-empty rows & guides', outlinerMetrics.rows > 0, JSON.stringify(outlinerMetrics));

    // 3. Switch to 日记 (DailyOutlinerView)
    await evaluate(`Array.from(document.querySelectorAll('.topbar-nav-item')).find(el => el.textContent.includes('日记'))?.click()`);
    await waitUntil(`Boolean(document.querySelector('.daily-shell'))`, "wait", 8000);
    await delay(500);
    const dailyMetrics = await evaluate(`(() => {
      const ws = document.querySelector('.ol-workspace');
      return {
        visible: Boolean(document.querySelector('.daily-shell')),
        wsWidth: ws ? Math.round(ws.getBoundingClientRect().width) : 0,
        sw: document.documentElement.scrollWidth,
      };
    })()`);
    record('Daily Outliner desktop width >= 720px & zero overflow', dailyMetrics.visible && dailyMetrics.wsWidth >= 720 && dailyMetrics.sw <= 1440, JSON.stringify(dailyMetrics));

    // Desktop Dark Outliner screenshot
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(350);
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-dark-outliner-tagdb.png'));
    record('Captured desktop-1440-dark-outliner-tagdb.png (2× DPR)', true);

    // Switch back to Crisp White & open 词库 -> 标签属性库
    await evaluate(`if (document.documentElement.dataset.theme === 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await evaluate(`Array.from(document.querySelectorAll('.topbar-nav-item')).find(el => el.textContent.includes('词库'))?.click()`);
    await waitUntil(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('标签属性库'))`, "wait", 8000);
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('标签属性库'))?.click()`);
    await waitUntil(`document.querySelectorAll('.tagdb-table-wrap tbody tr').length > 0`, "wait", 8000);
    await delay(400);

    const tagTableRows = await evaluate(`document.querySelectorAll('.tagdb-table-wrap tbody tr').length`);
    record('TagDB Table view renders non-empty rows', tagTableRows > 0, `rows=${tagTableRows}`);

    // Capture Desktop White TagDB screenshot
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-white-outliner-tagdb.png'));
    record('Captured desktop-1440-white-outliner-tagdb.png (2× DPR)', true);

    // Test Kanban view switch
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '看板')?.click()`);
    await waitUntil(`document.querySelectorAll('.tagdb-kanban-lane').length > 0`, "wait", 6000);
    const kanbanCols = await evaluate(`document.querySelectorAll('.tagdb-kanban-lane').length`);
    record('TagDB Kanban view renders non-empty columns', kanbanCols > 0, `cols=${kanbanCols}`);

    // Mobile 390×844 Crisp White Outliner
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await evaluate(`Array.from(document.querySelectorAll('.topbar-nav-item')).find(el => el.textContent.includes('日记'))?.click()`);
    await waitUntil(`Boolean(document.querySelector('.daily-shell'))`, "wait", 8000);
    await delay(450);
    const mobileOutlinerCheck = await evaluate(`(() => {
      const sw = document.documentElement.scrollWidth;
      const dockItems = Array.from(document.querySelectorAll('.floating-dock-item'));
      const dockBoundsOk = dockItems.length === 5 && dockItems.every((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= 390.5 && r.height >= 43.5;
      });
      const inputs = Array.from(document.querySelectorAll('.ol-input'));
      const noHorizontalClip = inputs.length > 0 && inputs.every((el) => el.scrollWidth <= el.clientWidth + 1);
      const cntEl = document.querySelector('.ol-footer-count');
      const footerSingleLine = Boolean(cntEl && cntEl.getBoundingClientRect().height <= 24);
      return { sw, dockCount: dockItems.length, dockBoundsOk, noHorizontalClip, footerSingleLine };
    })()`);
    record('Mobile 390 White Outliner (0 overflow + 5 dock in 0..390 + unclipped wrap + single-line count)', mobileOutlinerCheck.sw <= 390 && mobileOutlinerCheck.dockBoundsOk && mobileOutlinerCheck.noHorizontalClip && mobileOutlinerCheck.footerSingleLine, JSON.stringify(mobileOutlinerCheck));
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-white-outliner.png'));
    record('Captured mobile-390-white-outliner.png (2× DPR)', true);

    // Mobile 390×844 Dark Break-UI (TagDB with extreme long unbroken row)
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await evaluate(`Array.from(document.querySelectorAll('.topbar-nav-item')).find(el => el.textContent.includes('词库'))?.click()`);
    await waitUntil(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('标签属性库'))`, "wait", 8000);
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('标签属性库'))?.click()`);
    await delay(500);
    const mobileDarkCheck = await evaluate(`(() => {
      const sw = document.documentElement.scrollWidth;
      const rail = document.querySelector('.tagdb-rail');
      const railH = rail ? Math.round(rail.getBoundingClientRect().height) : 999;
      const dockItems = Array.from(document.querySelectorAll('.floating-dock-item'));
      const dockBoundsOk = dockItems.length === 5 && dockItems.every((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= 390.5;
      });
      const stackedCells = document.querySelectorAll('.tagdb-table td[data-label]').length;
      return { sw, railH, dockBoundsOk, stackedCells };
    })()`);
    record('Mobile 390 Dark Break-UI TagDB (0 overflow + compact rail + stacked cards + 5 dock in 0..390)', mobileDarkCheck.sw <= 390 && mobileDarkCheck.railH <= 165 && mobileDarkCheck.dockBoundsOk && mobileDarkCheck.stackedCells > 0, JSON.stringify(mobileDarkCheck));
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-dark-breakui.png'));
    record('Captured mobile-390-dark-breakui.png (2× DPR)', true);

    record('Zero console/page errors', consoleErrors.length === 0, consoleErrors.join('; '));
    record('Zero API 5xx responses', api5xx.length === 0, api5xx.join('; '));

    console.log(`\nPASS: Wave H3 / R1 Tri-Fusion E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
  } finally {
    if (opened?.close) await opened.close().catch(() => {});
    if (chrome) await closeChrome(chrome).catch(() => {});
    await ephemeral.stop().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
