#!/usr/bin/env node
/**
 * Wave H2 (Lectio × Heptabase Infinite Spatial Whiteboard) Real Chromium E2E,
 * 100-Card Pan/Zoom Performance Stress Test & 4× 2× DPR Screenshot Suite
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCREENSHOT_DIR = process.env.LECTIO_H2_SCREENSHOT_DIR || '/tmp/lectio-h2-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`H2 E2E assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) throw new Error(`Missing ${distIndex}; run npm run build first.`);

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h2-e2e-'));

  console.log('Lectio Wave H2 Infinite Spatial Whiteboard Real Chromium E2E (2× DPR)');
  console.log(`  Screenshots -> ${SCREENSHOT_DIR}`);

  const ephemeral = await startEphemeralServer({
    rootDir: ROOT,
    dataDir: tempDataDir,
    requireWorker: false,
    removeDataDirOnStop: true,
  });

  const chromeBin = findChrome();
  let chrome = null;
  let browser = null;
  const consoleErrors = [];
  const api5xx = [];

  try {
    const snap = (await (await fetch(`${ephemeral.baseUrl}/api/snapshot`)).json()).data;
    const topic0 = snap.topics.find((t) => !t.is_folder) || snap.topics[0];
    const topic1 = snap.topics.find((t) => !t.is_folder && t.id !== topic0?.id) || topic0;
    record('Seed snapshot topics ready', Boolean(topic0?.id), topic0?.title || 'none');

    const noteRes = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '空间记忆宫殿 · 渐进知识图谱',
            tags: '白板, 间隔重复, 空间思维',
            body: `记忆锚点 :: 将抽象概念安放在稳定的二维空间位置，激活海马体位置细胞辅助提取。\n\n关联文献：[[${topic0.title}]]\n\n核心机制 >> 先空间聚类，再按分组一键发起 FSRS/RWKV 定向复习。`,
            source_topic_id: topic0.id,
          }),
        })
      ).json()
    ).data;
    const noteId = noteRes.note.id;

    const mainBoard = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/whiteboards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '认知工程空间白板' }),
        })
      ).json()
    ).data.board;

    const subBoard = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/whiteboards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '深度实验子白板', parent_id: mainBoard.id }),
        })
      ).json()
    ).data.board;

    await fetch(`${ephemeral.baseUrl}/api/whiteboards/${mainBoard.id}/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        upsert_items: [
          { id: 'wbi_t0', kind: 'topic', ref_id: topic0.id, x: 72, y: 120, width: 292, height: 184, color: 'blue', content: '' },
          { id: 'wbi_n0', kind: 'card', ref_id: noteId, x: 432, y: 120, width: 292, height: 184, color: 'yellow', content: '' },
          { id: 'wbi_t1', kind: 'topic', ref_id: topic1.id, x: 820, y: 112, width: 288, height: 184, color: 'green', content: '' },
          { id: 'wbi_txt', kind: 'text', x: 72, y: 424, width: 292, height: 152, color: 'orange', content: '实践假设：\n1. 一卡多板零复制\n2. 缩放不变外置分组标题\n3. 整板或单分组 FSRS/RWKV 复习' },
          { id: 'wbi_sub', kind: 'subboard', ref_id: subBoard.id, x: 432, y: 424, width: 292, height: 152, color: 'purple', content: subBoard.title },
        ],
        upsert_sections: [
          { id: 'wbs_main', title: '核心认知闭环 · 渐进阅读与提取', x: 44, y: 84, width: 712, height: 248, color: 'blue' },
          { id: 'wbs_sub', title: '空间扩展实验区', x: 44, y: 394, width: 712, height: 208, color: 'green' },
        ],
        upsert_edges: [
          { id: 'wbe_1', source_item_id: 'wbi_t0', target_item_id: 'wbi_n0', label: '提炼原子卡', color: 'blue' },
          { id: 'wbe_2', source_item_id: 'wbi_n0', target_item_id: 'wbi_t1', label: '跨域迁移', color: 'green' },
          { id: 'wbe_3', source_item_id: 'wbi_n0', target_item_id: 'wbi_sub', label: '下钻子白板', color: 'default', style: 'dashed' },
        ],
        viewport: { x: 96, y: 64, zoom: 1 },
      }),
    });

    const perfBoard = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/whiteboards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '100卡性能压测白板' }),
        })
      ).json()
    ).data.board;

    const perfItems = Array.from({ length: 100 }, (_, i) => ({
      id: `wbi_p_${i}`,
      kind: 'text',
      x: (i % 10) * 340,
      y: Math.floor(i / 10) * 240,
      width: 280,
      height: 176,
      color: ['default', 'yellow', 'blue', 'green', 'orange', 'purple'][i % 6],
      content: `性能压测卡片 #${i + 1}\n位置 (${i % 10}, ${Math.floor(i / 10)}) · 验证视口剔除与 60fps 平移缩放`,
    }));
    await fetch(`${ephemeral.baseUrl}/api/whiteboards/${perfBoard.id}/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upsert_items: perfItems, viewport: { x: 40, y: 40, zoom: 1 } }),
    });
    record('Seeded main board (5 cards, 2 sections, 3 edges) + 100-card perf board', true);

    chrome = await launchChrome({ width: 1440, height: 900, chromeBin });
    const opened = await openPage(chrome.browserWs, { width: 1440, height: 900, consoleErrors });
    browser = opened.browser;
    const { page, evaluate, waitUntil, setViewport, screenshot } = opened;

    await page.send('Network.enable');
    browser.on('Network.responseReceived', (params, eventSessionId) => {
      if (eventSessionId && eventSessionId !== page.sessionId) return;
      const resp = params?.response;
      if (resp?.url?.includes('/api/') && Number(resp.status) >= 500) {
        api5xx.push({ url: resp.url, status: Number(resp.status) });
      }
    });

    await setViewport({ width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    await page.send('Page.navigate', { url: `${ephemeral.baseUrl}/#whiteboard` });
    await waitUntil(`Boolean(document.querySelector('.wb-stage'))`, 'whiteboard stage mounted');
    await delay(250);

    await evaluate(`localStorage.setItem('symbiote.v2.activeWhiteboardId', ${JSON.stringify(mainBoard.id)})`);
    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`document.querySelectorAll('.wb-card').length === 5 && document.querySelectorAll('.wb-section').length === 2`, 'main spatial board hydrated');
    await delay(350);

    const desktopMetrics = await evaluate(`(() => {
      const cards = document.querySelectorAll('.wb-card').length;
      const sections = document.querySelectorAll('.wb-section').length;
      const edges = document.querySelectorAll('.wb-edge-group').length;
      const heatBadges = document.querySelectorAll('.wb-heat-badge').length;
      const navCount = document.querySelectorAll('.topbar-nav-item').length;
      const sw = document.documentElement.scrollWidth;
      return { cards, sections, edges, heatBadges, navCount, sw };
    })()`);
    record(
      'Desktop White Whiteboard invariants (vacuous guard + heat ring + <=5 topbar + 0 overflow)',
      desktopMetrics.cards === 5 &&
        desktopMetrics.sections === 2 &&
        desktopMetrics.edges === 3 &&
        desktopMetrics.heatBadges >= 1 &&
        desktopMetrics.navCount <= 5 &&
        desktopMetrics.sw <= 1440,
      JSON.stringify(desktopMetrics),
    );

    const s1 = path.join(SCREENSHOT_DIR, 'desktop-1440-white-whiteboard.png');
    await screenshot(s1);
    record('Captured desktop-1440-white-whiteboard.png (2× DPR)', fs.existsSync(s1));

    await evaluate(`document.querySelector('button[aria-label="切换主题"]').click()`);
    await waitUntil(`document.documentElement.dataset.theme === 'dark'`, 'dark theme active on whiteboard');
    await delay(300);
    const s2 = path.join(SCREENSHOT_DIR, 'desktop-1440-dark-whiteboard.png');
    await screenshot(s2);
    record('Captured desktop-1440-dark-whiteboard.png (2× DPR)', fs.existsSync(s2));

    await evaluate(`localStorage.setItem('symbiote.v2.activeWhiteboardId', ${JSON.stringify(perfBoard.id)})`);
    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`Number(document.querySelector('.wb-stage')?.dataset.wbTotalCount || 0) === 100`, '100-card perf board loaded');
    await delay(250);

    const perfResult = await evaluate(`(async () => {
      const stage = document.querySelector('.wb-stage');
      const total = Number(stage.dataset.wbTotalCount);
      const visibleBefore = Number(stage.dataset.wbVisibleCount);
      const zoomInBtn = document.querySelector('button[aria-label="放大白板"]');
      const zoomOutBtn = document.querySelector('button[aria-label="缩小白板"]');
      const times = [];
      for (let i = 0; i < 12; i += 1) {
        const t0 = performance.now();
        stage.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 90, bubbles: true, cancelable: true }));
        if (i % 4 === 0 && zoomInBtn) zoomInBtn.click();
        if (i % 4 === 2 && zoomOutBtn) zoomOutBtn.click();
        await new Promise((r) => requestAnimationFrame(r));
        times.push(performance.now() - t0);
      }
      const visibleAfter = Number(stage.dataset.wbVisibleCount);
      const avgFrameMs = times.reduce((a, b) => a + b, 0) / times.length;
      return { total, visibleBefore, visibleAfter, avgFrameMs: Math.round(avgFrameMs * 10) / 10 };
    })()`);
    record(
      '100-Card Pan/Zoom & Viewport Culling Benchmark (culled DOM < 100 & avgFrameMs < 50ms)',
      perfResult.total === 100 &&
        perfResult.visibleBefore > 0 &&
        perfResult.visibleBefore < 65 &&
        perfResult.avgFrameMs < 50,
      JSON.stringify(perfResult),
    );

    await evaluate(`(() => {
      localStorage.setItem('symbiote.v2.activeWhiteboardId', ${JSON.stringify(mainBoard.id)});
      localStorage.setItem('symbiote.v2.theme', 'light');
    })()`);
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`document.querySelectorAll('.wb-card').length >= 1`, 'mobile white whiteboard ready');
    await delay(250);
    await evaluate(`document.querySelector('button[aria-label="适配全图"]')?.click()`);
    await delay(300);

    const mobileWhite = await evaluate(`({ sw: document.documentElement.scrollWidth, cards: document.querySelectorAll('.wb-card').length })`);
    record('Mobile 390 White Whiteboard (non-empty & scrollWidth <= 390)', mobileWhite.cards >= 1 && mobileWhite.sw <= 390, JSON.stringify(mobileWhite));
    const s3 = path.join(SCREENSHOT_DIR, 'mobile-390-white-whiteboard.png');
    await screenshot(s3);
    record('Captured mobile-390-white-whiteboard.png (2× DPR)', fs.existsSync(s3));

    const breakBoard = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/whiteboards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: `${'UltraLongUnspacedWhiteboardTitle'.repeat(3)}极压白板🚀` }),
        })
      ).json()
    ).data.board;
    const breakNote = (
      await (
        await fetch(`${ephemeral.baseUrl}/api/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `${'SupercalifragilisticSpatialCardToken'.repeat(3)}极长无空格标题压力测试🧠🔥`,
            body: `https://lectio.wiki/whiteboard/unspaced-${'x'.repeat(110)}\n\n极压多语换行验证 🎯📚 零水平溢出。`,
          }),
        })
      ).json()
    ).data.note;
    await fetch(`${ephemeral.baseUrl}/api/whiteboards/${breakBoard.id}/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        upsert_items: [
          { id: 'wbi_brk1', kind: 'card', ref_id: breakNote.id, x: 24, y: 168, width: 320, height: 200, color: 'yellow', content: '' },
          { id: 'wbi_brk2', kind: 'text', x: 24, y: 388, width: 320, height: 164, color: 'purple', content: `极压无空格文本：${'Z'.repeat(115)} 🚀` },
        ],
        upsert_sections: [
          { id: 'wbs_brk', title: `${'UnspacedSectionHeader'.repeat(3)}极压分组`, x: 10, y: 144, width: 350, height: 428, color: 'blue' },
        ],
        viewport: { x: 10, y: 12, zoom: 0.94 },
      }),
    });

    await evaluate(`(() => {
      localStorage.setItem('symbiote.v2.activeWhiteboardId', ${JSON.stringify(breakBoard.id)});
      localStorage.setItem('symbiote.v2.theme', 'dark');
    })()`);
    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`document.querySelectorAll('.wb-card').length >= 2`, 'mobile dark break-ui whiteboard ready');
    await delay(250);
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await waitUntil(`document.documentElement.dataset.theme === 'dark'`, 'mobile dark theme active');
    await delay(300);

    const mobileDark = await evaluate(`({ sw: document.documentElement.scrollWidth, cards: document.querySelectorAll('.wb-card').length })`);
    record('Mobile 390 Dark Break-UI Whiteboard (non-empty & scrollWidth <= 390)', mobileDark.cards >= 2 && mobileDark.sw <= 390, JSON.stringify(mobileDark));
    const s4 = path.join(SCREENSHOT_DIR, 'mobile-390-dark-breakui.png');
    await screenshot(s4);
    record('Captured mobile-390-dark-breakui.png (2× DPR)', fs.existsSync(s4));

    record('Zero console/page errors', consoleErrors.length === 0, consoleErrors.join(' | '));
    record('Zero API 5xx responses', api5xx.length === 0, JSON.stringify(api5xx));

    console.log(`\nPASS: Wave H2 Whiteboard E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
  } finally {
    await closeChrome({ browser, chrome });
    await ephemeral.stop();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nFAIL:', err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
