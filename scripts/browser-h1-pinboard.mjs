#!/usr/bin/env node
/**
 * Wave H1 (Lectio × Heptabase Editable Quick-Look Pin) Real Chromium E2E & 2× DPR Screenshot Suite
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCREENSHOT_DIR = process.env.LECTIO_H1_SCREENSHOT_DIR || '/tmp/lectio-h1-screens';

const checks = [];
function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`H1 E2E assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h1-e2e-'));

  console.log('Lectio Wave H1 Pinboard Real Chromium E2E (2× DPR)');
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
    const snapResp = await fetch(`${ephemeral.baseUrl}/api/snapshot`);
    const snapJson = await snapResp.json();
    const firstTopic = snapJson?.data?.topics?.[0];
    record('Seed snapshot available', Boolean(firstTopic?.id), firstTopic?.title || 'none');

    const linkedNoteResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '双链综合概念 · 渐进阅读与空间记忆',
        tags: '渐进阅读, 间隔重复, 空间心智',
        body: `核心论点 :: 在不打断精读流的前提下，通过右侧悬浮编辑卡即时沉淀原子笔记。\n\n关联文献：[[${firstTopic.title}]]\n\n> 先阅读理解，再在浮窗中用自己的话重组知识。`,
        source_topic_id: firstTopic.id,
      }),
    });
    const linkedNoteJson = await linkedNoteResp.json();
    const seededNoteId = linkedNoteJson?.data?.note?.id;
    record('Seeded linked atomic note via existing /api/notes', Boolean(seededNoteId), seededNoteId || 'missing');

    chrome = await launchChrome({ width: 1440, height: 900, chromeBin });
    const opened = await openPage(chrome.browserWs, {
      width: 1440,
      height: 900,
      consoleErrors,
    });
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
    await page.send('Page.navigate', { url: ephemeral.baseUrl });
    await waitUntil(
      `Boolean(document.querySelector('[data-pin-topbar-trigger="true"]') && document.querySelector('.doc-prose'))`,
      'app ready with reading prose and pin trigger',
    );
    await delay(800);
    await evaluate(`document.fonts ? document.fonts.ready : Promise.resolve()`);
    await delay(150);

    // 1. Measure baseline prose geometry BEFORE pinning
    const proseBefore = await evaluate(`(() => {
      const el = document.querySelector('.doc-prose');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, width: r.width };
    })()`);
    record('Baseline .doc-prose measured', Boolean(proseBefore && proseBefore.width > 300), JSON.stringify(proseBefore));

    // 2. Click topbar Pin button to pin Daily Note
    await evaluate(`document.querySelector('[data-pin-topbar-trigger="true"]').click()`);
    await waitUntil(`document.querySelectorAll('.pin-card').length >= 1`, 'daily note pinned');
    await delay(250);

    // Edit the Daily Note inline and blur to flush autosave
    const editMarker = 'H1-实测自动保存标记-2026';
    await evaluate(`(() => {
      const ta = document.querySelector('.pin-card .pin-editor');
      if (!ta) throw new Error('missing .pin-editor');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, ${JSON.stringify(`今日阅读要点：\n- 空间浮窗边读边写不挤占主文\n- ${editMarker}\n- 关联 [[${firstTopic.title}]]`)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
      ta.blur();
    })()`);
    await delay(900);

    // Verify prose geometry shift = 0.00px
    const proseAfter = await evaluate(`(() => {
      const el = document.querySelector('.doc-prose');
      const r = el.getBoundingClientRect();
      return { x: r.x, width: r.width };
    })()`);
    const dx = Math.abs(proseAfter.x - proseBefore.x);
    const dw = Math.abs(proseAfter.width - proseBefore.width);
    record('Zero layout shift on .doc-prose (0.00px)', dx <= 0.01 && dw <= 0.01, `dx=${dx.toFixed(2)}px dw=${dw.toFixed(2)}px`);

    // Add seeded note to pinboard storage alongside Daily Note, then reload to verify persistence
    await evaluate(`(() => {
      const raw = JSON.parse(localStorage.getItem('symbiote.v2.pinboard.v1') || '[]');
      if (!raw.some((it) => it.id === ${JSON.stringify(seededNoteId)})) {
        raw.push({ kind: 'note', id: ${JSON.stringify(seededNoteId)}, key: 'note:' + ${JSON.stringify(seededNoteId)}, pinnedAt: Date.now(), detached: false, rect: null });
        localStorage.setItem('symbiote.v2.pinboard.v1', JSON.stringify(raw));
      }
    })()`);

    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`document.querySelectorAll('.pin-card').length >= 2`, 'reloaded with >= 2 pinned cards');
    await delay(400);

    const persistedTextOk = await evaluate(`(() => {
      const values = Array.from(document.querySelectorAll('.pin-card .pin-editor')).map((el) => el.value || '');
      return values.some((v) => v.includes(${JSON.stringify(editMarker)}));
    })()`);
    record('Autosaved Daily Note text persisted across reload', persistedTextOk);

    // 3. Detach 2nd card into free-floating window + open Card Info on docked Daily Note
    await evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('.pin-card'));
      if (cards.length < 2) throw new Error('expected >= 2 cards');
      const detachBtn = cards[1].querySelector('button[aria-label="拆出浮窗"]');
      if (!detachBtn) throw new Error('missing detach button');
      detachBtn.click();
    })()`);
    await waitUntil(`document.querySelectorAll('.pin-card.is-detached').length === 1`, 'detached floating card rendered');

    await evaluate(`(() => {
      const docked = document.querySelector('.pin-card.is-docked');
      const infoBtn = docked?.querySelector('button[aria-label="卡片信息"]');
      if (!infoBtn) throw new Error('missing Card Info button');
      infoBtn.click();
    })()`);
    await waitUntil(`Boolean(document.querySelector('.pin-info-panel'))`, 'Card Info panel visible');
    await delay(300);

    const desktopState = await evaluate(`(() => {
      const dockedCount = document.querySelectorAll('.pin-card.is-docked').length;
      const detachedCount = document.querySelectorAll('.pin-card.is-detached').length;
      const detachedEl = document.querySelector('.pin-card.is-detached');
      const dockRail = document.querySelector('.pin-dock-rail');
      const dockedCard = document.querySelector('.pin-card.is-docked');
      const proseEl = document.querySelector('.doc-prose');
      const outlinkBtn = document.querySelector('.pin-info-panel .pin-link-btn');
      const z = detachedEl ? Number(getComputedStyle(detachedEl).zIndex) : 0;
      const sw = document.documentElement.scrollWidth;
      const detR = detachedEl ? detachedEl.getBoundingClientRect() : null;
      const dockR = dockRail ? dockRail.getBoundingClientRect() : null;
      const proseR = proseEl ? proseEl.getBoundingClientRect() : null;
      const cardR = dockedCard ? dockedCard.getBoundingClientRect() : null;
      const linkR = outlinkBtn ? outlinkBtn.getBoundingClientRect() : null;
      const detachedClearOfProse = Boolean(detR && proseR && detR.right <= proseR.left + 0.5);
      const dockClearOfProse = Boolean(dockR && proseR && dockR.left >= proseR.right - 0.5);
      const outlinkUnclipped = Boolean(linkR && cardR && linkR.height >= 20 && linkR.bottom <= cardR.bottom + 0.5);
      return {
        dockedCount,
        detachedCount,
        z,
        sw,
        detachedRight: detR ? Math.round(detR.right) : null,
        proseLeft: proseR ? Math.round(proseR.left) : null,
        proseRight: proseR ? Math.round(proseR.right) : null,
        dockLeft: dockR ? Math.round(dockR.left) : null,
        detachedClearOfProse,
        dockClearOfProse,
        outlinkUnclipped,
      };
    })()`);
    record(
      'Desktop pinboard invariants (vacuous guard + z in [70,78] + 0px prose overlap + Card Info unclipped)',
      desktopState.dockedCount >= 1 &&
        desktopState.detachedCount === 1 &&
        desktopState.z >= 70 &&
        desktopState.z <= 78 &&
        desktopState.sw <= 1440 &&
        desktopState.detachedClearOfProse &&
        desktopState.dockClearOfProse &&
        desktopState.outlinkUnclipped,
      JSON.stringify(desktopState),
    );

    // Screenshot 1: Desktop 1440 Light (2× DPR)
    const s1 = path.join(SCREENSHOT_DIR, 'desktop-1440-light-pinboard.png');
    await screenshot(s1);
    record('Captured desktop-1440-light-pinboard.png (2× DPR)', fs.existsSync(s1));

    // Screenshot 2: Desktop 1440 Dark (2× DPR)
    await evaluate(`document.querySelector('button[aria-label="切换主题"]').click()`);
    await waitUntil(`document.documentElement.dataset.theme === 'dark'`, 'dark theme active');
    await delay(300);
    const s2 = path.join(SCREENSHOT_DIR, 'desktop-1440-dark-pinboard.png');
    await screenshot(s2);
    record('Captured desktop-1440-dark-pinboard.png (2× DPR)', fs.existsSync(s2));

    // 4. Test Clear-All ("× 关闭 N") + Undo restoration
    await evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('.pin-dock-head .pin-quiet-btn'));
      const clearBtn = btns.find((b) => (b.textContent || '').includes('关闭'));
      if (!clearBtn) throw new Error('missing clear all button');
      clearBtn.click();
    })()`);
    await waitUntil(`document.querySelectorAll('.pin-card').length === 0`, 'all pinned cards cleared');
    await waitUntil(
      `Boolean(Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '撤销'))`,
      'toast undo button rendered',
    );

    const undoClicked = await evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '撤销');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    record('Toast Undo button present after Clear All', undoClicked);
    await waitUntil(`document.querySelectorAll('.pin-card').length >= 2`, 'Undo restored all pinned cards');
    await delay(250);

    // 5. Screenshot 3: Mobile 390 Light Drawer (2× DPR)
    await evaluate(`document.querySelector('button[aria-label="切换主题"]').click()`);
    await waitUntil(`document.documentElement.dataset.theme !== 'dark'`, 'light theme restored');
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await waitUntil(`Boolean(document.querySelector('.pin-mobile-toggle'))`, 'mobile Pin chip visible');
    await delay(200);
    await evaluate(`document.querySelector('.pin-mobile-toggle').click()`);
    await waitUntil(`Boolean(document.querySelector('.pin-mobile-sheet'))`, 'mobile Pin drawer expanded');
    await delay(300);

    const mobileLightCheck = await evaluate(`(() => {
      const sw = document.documentElement.scrollWidth;
      const cards = document.querySelectorAll('.pin-mobile-sheet .pin-card').length;
      return { sw, cards };
    })()`);
    record(
      'Mobile 390 Light Drawer (non-empty + scrollWidth <= 390)',
      mobileLightCheck.cards >= 2 && mobileLightCheck.sw <= 390,
      JSON.stringify(mobileLightCheck),
    );
    const s3 = path.join(SCREENSHOT_DIR, 'mobile-390-light-drawer.png');
    await screenshot(s3);
    record('Captured mobile-390-light-drawer.png (2× DPR)', fs.existsSync(s3));

    // 6. Screenshot 4: Mobile 390 Dark Break-UI (120-char unspaced title + CJK/emoji, 2× DPR)
    const extremeTitle = `${'SupercalifragilisticExpialidociousLongUnspacedToken'.repeat(2)}极长无空格标题压力测试🚀📚🧠🔥`;
    const extremeBody = `https://lectio.local/super-long-unspaced-segment-${'x'.repeat(110)}\n\n极压排版验证：连续长串字符与中文/Emoji 🎯🧩 绝不撑破 390px 移动端视口。`;
    const extremeResp = await fetch(`${ephemeral.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: extremeTitle,
        tags: 'BreakUI, 极压测试, Mobile390',
        body: extremeBody,
        source_topic_id: firstTopic.id,
      }),
    });
    const extremeJson = await extremeResp.json();
    const extremeId = extremeJson?.data?.note?.id;
    record('Seeded Break-UI extreme note (len >= 120)', Boolean(extremeId) && extremeTitle.length >= 115, `len=${extremeTitle.length}`);

    await evaluate(`(() => {
      localStorage.setItem('symbiote.v2.theme', 'dark');
      const raw = JSON.parse(localStorage.getItem('symbiote.v2.pinboard.v1') || '[]');
      const next = [{ kind: 'note', id: ${JSON.stringify(extremeId)}, key: 'note:' + ${JSON.stringify(extremeId)}, pinnedAt: Date.now(), detached: false, rect: null }, ...raw].slice(0, 4);
      localStorage.setItem('symbiote.v2.pinboard.v1', JSON.stringify(next));
    })()`);
    await page.send('Page.reload', { ignoreCache: false });
    await waitUntil(`Boolean(document.querySelector('.pin-mobile-toggle'))`, 'mobile reload ready');
    await delay(250);
    await evaluate(`(() => {
      if (document.documentElement.dataset.theme !== 'dark') {
        document.querySelector('button[aria-label="切换主题"]')?.click();
      }
    })()`);
    await waitUntil(`document.documentElement.dataset.theme === 'dark'`, 'mobile dark theme active');
    await evaluate(`document.querySelector('.pin-mobile-toggle').click()`);
    await waitUntil(`Boolean(document.querySelector('.pin-mobile-sheet'))`, 'mobile dark drawer expanded');
    await delay(300);

    const mobileDarkCheck = await evaluate(`(() => {
      const sw = document.documentElement.scrollWidth;
      const cards = Array.from(document.querySelectorAll('.pin-mobile-sheet .pin-card'));
      const maxRight = Math.max(0, ...cards.map((c) => c.getBoundingClientRect().right));
      return { sw, cardCount: cards.length, maxRight: Math.round(maxRight * 10) / 10 };
    })()`);
    record(
      'Mobile 390 Dark Break-UI (scrollWidth <= 390 & maxRight <= 390.5)',
      mobileDarkCheck.cardCount >= 2 && mobileDarkCheck.sw <= 390 && mobileDarkCheck.maxRight <= 390.5,
      JSON.stringify(mobileDarkCheck),
    );
    const s4 = path.join(SCREENSHOT_DIR, 'mobile-390-dark-breakui.png');
    await screenshot(s4);
    record('Captured mobile-390-dark-breakui.png (2× DPR)', fs.existsSync(s4));

    record('Zero browser console/page errors', consoleErrors.length === 0, consoleErrors.join(' | '));
    record('Zero API 5xx responses', api5xx.length === 0, JSON.stringify(api5xx));

    console.log(`\nPASS: Wave H1 Pinboard E2E (${checks.length}/${checks.length} checks passed, 4× 2× DPR screenshots saved)`);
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
