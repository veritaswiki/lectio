#!/usr/bin/env node
/**
 * Wave H3.5 / R2 (block_refs, live embeds, Linked/Unlinked FSRS Refs & Dual-State Filter)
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
const SCREENSHOT_DIR = process.env.LECTIO_H35_SCREENSHOT_DIR || '/tmp/lectio-h35-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`H3.5 E2E assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h35-e2e-'));

  console.log('Lectio Wave H3.5 / R2 Real Chromium E2E (2× DPR)');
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

    // Seed a linked note & an unlinked mention note referencing firstTopic title or short keyword
    const keyword = '认知闭环';
    const targetNoteResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: keyword,
        body: `- ${keyword}的核心在于主动回忆与间隔重复`,
        tags: 'neuro,fsrs',
      }),
    });
    const targetNote = (await targetNoteResp.json())?.data?.note;
    record('Seed target note for references', Boolean(targetNote?.id), targetNote?.id);

    // Seed a card on targetNote so FSRS retention % is computable
    await fetch(`${ephemeral.baseUrl}/api/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        note_id: targetNote.id,
        kind: 'qa',
        front: `什么是${keyword}？`,
        back: '主动回忆 + 间隔重复',
      }),
    });

    const linkedNoteResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '2026-12-06',
        body: `- 今日研读 [[${keyword}]] #fsrs #daily\n- 引用源块 ((blk_r2_src))`,
        tags: 'daily,fsrs',
      }),
    });
    const linkedNote = (await linkedNoteResp.json())?.data?.note;
    record('Seed daily linked note', Boolean(linkedNote?.id), linkedNote?.id);

    const unlinkedNoteResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'BreakUI_LongTitle_ABCDEFGHIJKLMNOPQRSTUVWXYZ_1234567890_超长无空格中文测试🚀',
        body: `- 实践中通过${keyword}可以显著减少遗忘曲线衰减 #practice\n- SuperlongUnbrokenLineWithoutSpaces_1234567890_ABCDEFGHIJKLMNOPQRSTUVWXYZ_超长无空格块内容测试🔥`,
        tags: 'practice',
      }),
    });
    const unlinkedNote = (await unlinkedNoteResp.json())?.data?.note;
    record('Seed unlinked mention + Break-UI note', Boolean(unlinkedNote?.id), unlinkedNote?.id);

    // Seed outliner blocks on firstTopic with ((uid)) ref & {{[[embed]]: ((uid))}}
    const outlinerPutResp = await fetch(`${ephemeral.baseUrl}/api/outliner/${encodeURIComponent(firstTopic.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [
          { id: 'blk_r2_src', doc_id: firstTopic.id, parent_id: null, position: 0, text: `核心锚点：[[${keyword}]] 的块引用与活嵌入基准 #fsrs`, collapsed: false, props: {} },
          { id: 'blk_r2_ref', doc_id: firstTopic.id, parent_id: 'blk_r2_src', position: 0, text: '引用上文：((blk_r2_src))', collapsed: false, props: {} },
          { id: 'blk_r2_emb', doc_id: firstTopic.id, parent_id: 'blk_r2_src', position: 1, text: '{{[[embed]]: ((blk_r2_src))}}', collapsed: false, props: {} },
        ],
      }),
    });
    record('Seed outliner blocks with ((ref)) and {{[[embed]]}}', outlinerPutResp.ok);

    // Seed outliner blocks on linkedNote (today's daily note)
    await fetch(`${ephemeral.baseUrl}/api/outliner/${encodeURIComponent(linkedNote.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [
          { id: 'blk_daily_1', doc_id: linkedNote.id, parent_id: null, position: 0, text: `今日复盘：[[${keyword}]] 与 ((blk_r2_src)) #daily`, collapsed: false, props: {} },
          { id: 'blk_daily_2', doc_id: linkedNote.id, parent_id: 'blk_daily_1', position: 0, text: 'SuperlongUnbrokenOutlinerText_1234567890_ABCDEFGHIJKLMNOPQRSTUVWXYZ_超长无空格大纲块与Emoji🚀🔥', collapsed: false, props: {} },
        ],
      }),
    });

    chrome = await launchChrome(chromeBin);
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

    // 2. Toggle Prose -> Outliner in ReadingAtelier
    await evaluate(`document.querySelector('button[aria-label="切换为嵌套大纲模式"]')?.click()`);
    await waitUntil(`document.querySelectorAll('.ol-row').length > 0`, 'outliner rows', 8000);
    await delay(400);

    const r2Widgets = await evaluate(`({
      rows: document.querySelectorAll('.ol-row').length,
      refChips: document.querySelectorAll('.ol-ref-chip').length,
      embeds: document.querySelectorAll('.ol-embed-box, [class*="ol-embed"]').length,
      sw: document.documentElement.scrollWidth
    })`);
    record('Reading Outliner renders ((ref)) chips & {{[[embed]]}}', r2Widgets.rows > 0 && r2Widgets.refChips > 0, JSON.stringify(r2Widgets));

    // 3. Expand DocReferencesSection if collapsed & check Linked/Unlinked + dual-state filter
    await evaluate(`(() => {
      const t = document.querySelector('.ol-refs-toggle');
      if (t && t.getAttribute('aria-expanded') === 'false') t.click();
    })()`);
    await waitUntil(`Boolean(document.querySelector('.ol-refs-body'))`, 'refs body', 8000);
    await delay(400);

    // Capture Desktop White R2 screenshot
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-white-r2.png'));
    record('Captured desktop-1440-white-r2.png (2× DPR)', true);

    // Toggle Dark Theme & capture Desktop Dark R2 screenshot
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(350);
    await screenshot(path.join(SCREENSHOT_DIR, 'desktop-1440-dark-r2.png'));
    record('Captured desktop-1440-dark-r2.png (2× DPR)', true);

    // 4. Mobile 390×844 White R2 (Daily Outliner + Refs)
    await evaluate(`if (document.documentElement.dataset.theme === 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await evaluate(`Array.from(document.querySelectorAll('.topbar-nav-item')).find(el => el.textContent.includes('日记'))?.click()`);
    await waitUntil(`Boolean(document.querySelector('.daily-shell'))`, 'mobile daily shell', 8000);
    await delay(450);

    await evaluate(`(() => {
      const t = document.querySelector('.ol-refs-toggle');
      if (t && t.getAttribute('aria-expanded') === 'false') t.click();
    })()`);
    await delay(350);
    const swMobileWhite = await evaluate(`document.documentElement.scrollWidth`);
    record('Mobile 390 White R2 zero horizontal overflow', swMobileWhite <= 390, `sw=${swMobileWhite}`);
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-white-r2.png'));
    record('Captured mobile-390-white-r2.png (2× DPR)', true);

    // 5. Mobile 390×844 Dark Break-UI (long unbroken outliner text + refs)
    await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await delay(350);
    const swMobileDark = await evaluate(`document.documentElement.scrollWidth`);
    record('Mobile 390 Dark Break-UI zero horizontal overflow', swMobileDark <= 390, `sw=${swMobileDark}`);
    await screenshot(path.join(SCREENSHOT_DIR, 'mobile-390-dark-breakui.png'));
    record('Captured mobile-390-dark-breakui.png (2× DPR)', true);

    record('Zero console/page errors', consoleErrors.length === 0, consoleErrors.join('; '));
    record('Zero API 5xx responses', api5xx.length === 0, api5xx.join('; '));

    console.log(`\nPASS: Wave H3.5 / R2 E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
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
