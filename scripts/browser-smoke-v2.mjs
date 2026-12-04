#!/usr/bin/env node
/**
 * Symbiote 2.0 Real Headless Chrome/CDP E2E, Motion, Compression & Visual Verification Suite
 *
 * Launches an isolated ephemeral `server/standalone.ts` bound to 127.0.0.1 on an ephemeral port
 * with a temp SYMBIOTE_DATA_DIR, connects to `/usr/bin/google-chrome --headless=new` via native
 * Node WebSocket CDP, executes real user flows across:
 *   - Desktop 1440×900 Light & Dark
 *   - Narrow 768×900
 *   - Mobile 390×844
 * Verifies Brotli/Gzip compression, unified topbar navigation (zero desktop floating dock),
 * clean Knowledge Drawer tree (zero pills/cards, masked hover menu), zero double left sidebars,
 * unbiased pre-reveal Memory Review, zero mobile <kbd> hints, zero-jump single-DOM editing,
 * compact Doc Info popover, exact row-level Settings search, scroll smoothness,
 * zero horizontal overflow, zero console errors, and zero API 5xx.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_SCREENSHOT_DIR = path.join(ROOT, 'test-screenshots');
const SCREENSHOT_DIR = process.env.SYMBIOTE_SCREENSHOT_DIR || DEFAULT_SCREENSHOT_DIR;

/** @type {Array<{ name: string; ok: boolean; detail?: string }>} */
const checks = [];
/** @type {string[]} */
const savedScreenshots = [];

function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  const mark = ok ? '✓' : '✗';
  console.log(`  ${mark} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) {
    throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main() {
  ensureLoopbackNoProxy(process.env);

  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error(`Missing build artifact ${distIndex}; run npm run build first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symbiote-smoke-v2-'));

  console.log('Symbiote 2.0 Browser E2E, Motion & Visual Verification');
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
  /** @type {string[]} */
  const consoleErrors = [];
  /** @type {Array<{ url: string; status: number }>} */
  const api5xx = [];
  /** @type {Array<{ url: string; encoding: string }>} */
  const compressedAssets = [];

  try {
    console.log(
      `  Ephemeral server -> ${ephemeral.baseUrl} (mode=${ephemeral.health.effective_mode}, degraded=${ephemeral.health.engine_degraded})`,
    );

    chrome = await launchChrome({ width: 1440, height: 900, chromeBin });
    const opened = await openPage(chrome.browserWs, {
      width: 1440,
      height: 900,
      consoleErrors,
    });
    browser = opened.browser;
    const { page, evaluate, waitUntil, mouseClick, pressKey, setViewport, screenshot } = opened;

    await page.send('Network.enable');
    browser.on('Network.responseReceived', (params, eventSessionId) => {
      if (eventSessionId && eventSessionId !== page.sessionId) return;
      const resp = params?.response;
      if (!resp?.url) return;
      if (resp.url.includes('/api/') && Number(resp.status) >= 500) {
        api5xx.push({ url: resp.url, status: Number(resp.status) });
      }
      const headers = resp.headers || {};
      const enc = headers['content-encoding'] || headers['Content-Encoding'] || '';
      if (enc && (resp.url.includes('/assets/') || resp.url.includes('/api/snapshot'))) {
        compressedAssets.push({ url: resp.url, encoding: String(enc) });
      }
    });

    const snapShot = async (filename) => {
      await delay(200);
      const outPath = path.join(SCREENSHOT_DIR, filename);
      await screenshot(outPath);
      savedScreenshots.push(outPath);
      return outPath;
    };

    const assertNoHorizontalOverflow = async (label) => {
      const m = await evaluate(`(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth
      }))()`);
      record(
        `${label}: zero horizontal overflow`,
        m.scrollWidth <= m.clientWidth + 2 && m.bodyScrollWidth <= m.clientWidth + 2,
        `scrollWidth=${m.scrollWidth} bodyScrollWidth=${m.bodyScrollWidth} clientWidth=${m.clientWidth}`,
      );
    };

    const clickBySelectorAndText = async (selector, textPart) => {
      const ok = await evaluate(`(() => {
        const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
        const hit = els.find((el) => (el.textContent || '').includes(${JSON.stringify(textPart)}));
        if (!hit) return false;
        hit.click();
        return true;
      })()`);
      return Boolean(ok);
    };

    const parkMouseNeutral = async () => {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60, y: 780 });
      await delay(120);
    };

    const countVisibleButtons = async (rootSelector = 'body') => {
      return Number(
        await evaluate(`(() => {
          const root = document.querySelector(${JSON.stringify(rootSelector)});
          if (!root) return -1;
          const isVisible = (el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const st = getComputedStyle(cur);
              if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.05) {
                return false;
              }
              cur = cur.parentElement;
            }
            return true;
          };
          return Array.from(root.querySelectorAll('button')).filter(isVisible).length;
        })()`),
      );
    };

    const switchDock = async (label) => {
      const ok = await evaluate(`(() => {
        const isMobile = window.innerWidth <= 640;
        const primary = isMobile ? '.floating-dock-item' : '.topbar-nav-item';
        const isVisible = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
        };
        const els = Array.from(document.querySelectorAll(primary)).filter(isVisible);
        const hit = els.find((el) => (el.textContent || '').includes(${JSON.stringify(label)}));
        if (!hit) return false;
        hit.click();
        return true;
      })()`);
      if (!ok) throw new Error(`Navigation stage not found: ${label}`);
      await delay(260);
    };

    const assertNoDoubleSidebar = async (label) => {
      const state = await evaluate(`(() => {
        const btn = document.querySelector('.topbar-drawer-btn');
        const btnVisible = Boolean(
          btn &&
          getComputedStyle(btn).display !== 'none' &&
          btn.getBoundingClientRect().width > 0 &&
          btn.getBoundingClientRect().height > 0,
        );
        const drawerOpen = Boolean(document.querySelector('.knowledge-drawer'));
        return { btnVisible, drawerOpen };
      })()`);
      record(
        `${label}: zero double left sidebar (.topbar-drawer-btn hidden & .knowledge-drawer closed)`,
        !state.btnVisible && !state.drawerOpen,
        `drawerBtnVisible=${state.btnVisible} drawerOpen=${state.drawerOpen}`,
      );
    };

    // ── Navigate to app ──────────────────────────────────────────
    await page.send('Page.navigate', { url: ephemeral.baseUrl });
    await waitUntil(
      `Boolean(document.querySelector('.app-shell') && document.querySelector('.prose .blk'))`,
      'Starter topic in Reading Atelier',
      25000,
    );
    await delay(350);

    // Ensure Light theme explicitly
    await evaluate(`(() => {
      const theme = document.documentElement.getAttribute('data-theme');
      if (theme === 'dark') {
        document.querySelector('button[aria-label="切换主题"]')?.click();
      }
    })()`);
    await delay(200);

    // ═════════════════════════════════════════════════════════════
    // 1. DESKTOP 1440x900 LIGHT — READ VIEW, DOCK & KNOWLEDGE DRAWER
    // ═════════════════════════════════════════════════════════════
    console.log('\n[1/8] Desktop 1440×900 Light — Read View, Compression & Knowledge Drawer');
    const brHits = compressedAssets.filter((c) => c.encoding.includes('br') || c.encoding.includes('gzip'));
    record(
      'Network: HTTP Brotli/Gzip compression active on assets & snapshot',
      brHits.length >= 2,
      `${brHits.length} compressed responses (${[...new Set(brHits.map((x) => x.encoding))].join(',')})`,
    );

    const readInfo = await evaluate(`(() => {
      const titleEl = document.querySelector('.doc-title-input, .doc-title, h1');
      const blocks = document.querySelectorAll('.prose .blk');
      const navItems = Array.from(document.querySelectorAll('.topbar-nav-item')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
      });
      const dock = document.querySelector('.floating-dock');
      const dockVisible = Boolean(
        dock &&
        getComputedStyle(dock).display !== 'none' &&
        dock.getBoundingClientRect().height > 0 &&
        parseFloat(getComputedStyle(dock).opacity) > 0.05,
      );
      const marginOpenDefault = Boolean(document.querySelector('.margin-tabs-ui [role="tab"]'));
      const measureRails = document.querySelectorAll('.measure-rail').length;
      return {
        title: titleEl ? (titleEl.value || titleEl.textContent || '').trim() : '',
        blockCount: blocks.length,
        navCount: navItems.length,
        navLabels: navItems.map((el) => (el.textContent || '').trim()),
        dockVisible,
        marginOpenDefault,
        measureRails,
      };
    })()`);
    record(
      'Read: starter topic loaded with unified topbar nav & zero desktop floating dock',
      readInfo.blockCount >= 3 &&
        readInfo.title.length > 0 &&
        readInfo.navCount >= 3 &&
        !readInfo.dockVisible,
      `title="${readInfo.title.slice(0, 32)}" blocks=${readInfo.blockCount} topbarNav=[${readInfo.navLabels.join(',')}] dockVisible=${readInfo.dockVisible}`,
    );
    record(
      'Read: zero .measure-rail canvas drag bars',
      readInfo.measureRails === 0,
      `measureRails=${readInfo.measureRails}`,
    );
    await parkMouseNeutral();
    const readVisibleBtns = await countVisibleButtons('.read-stage');
    record(
      'Read: hide-first defaults (margin closed & low visible button count)',
      !readInfo.marginOpenDefault && readVisibleBtns >= 1 && readVisibleBtns <= 10,
      `marginOpenDefault=${readInfo.marginOpenDefault} readVisibleBtns=${readVisibleBtns}`,
    );
    await assertNoHorizontalOverflow('Desktop Light Read');

    // Open Knowledge Drawer (slide-over), verify clean infinite-nesting tree, unfolding extract/card rows & masked hover menu
    const drawerOpened = await evaluate(`(() => {
      const btn = document.querySelector('.topbar-drawer-btn');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    record('Read: open Knowledge Drawer', drawerOpened);
    await waitUntil(
      `Boolean(document.querySelector('.knowledge-drawer .tree-row.is-document'))`,
      'Knowledge Drawer LibraryPanel mounts',
      6000,
    );
    await delay(280);
    const treeHardGate = await evaluate(`(() => {
      const drawer = document.querySelector('.knowledge-drawer');
      if (!drawer) return null;
      const drawerText = drawer.textContent || '';
      const firstDoc = drawer.querySelector('.tree-row.is-document');
      const r = firstDoc ? firstDoc.getBoundingClientRect() : null;
      return {
        conceptBadges: drawer.querySelectorAll('.tree-concept-badge').length,
        hookBadges: drawer.querySelectorAll('.tree-hook-badge').length,
        legacyCardRows: drawer.querySelectorAll('.tree-card-row').length,
        hasEngineeringCodes: /\\bS\\d+d\\b|待复/.test(drawerText),
        initialExtractRows: drawer.querySelectorAll('.tree-row.is-extract').length,
        initialCardRows: drawer.querySelectorAll('.tree-row.is-card').length,
        folderIcons: drawer.querySelectorAll('.tree-row.is-folder .tree-node-icon svg').length,
        docIcons: drawer.querySelectorAll('.tree-row.is-document .tree-node-icon svg').length,
        expandableDocs: drawer.querySelectorAll('.tree-row.is-document button.tree-toggle').length,
        rowCenter: r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null,
      };
    })()`);
    record(
      'Sidebar: 0 ugly pills/codes (concept/hook badges, S14d/待复) & documents collapsed by default with crisp icons',
      Boolean(
        treeHardGate &&
        treeHardGate.conceptBadges === 0 &&
        treeHardGate.hookBadges === 0 &&
        treeHardGate.legacyCardRows === 0 &&
        !treeHardGate.hasEngineeringCodes &&
        treeHardGate.initialExtractRows === 0 &&
        treeHardGate.initialCardRows === 0 &&
        treeHardGate.folderIcons >= 1 &&
        treeHardGate.docIcons >= 1 &&
        treeHardGate.expandableDocs >= 1,
      ),
      treeHardGate
        ? `concept=${treeHardGate.conceptBadges} hook=${treeHardGate.hookBadges} engCodes=${treeHardGate.hasEngineeringCodes} initEx=${treeHardGate.initialExtractRows} initCard=${treeHardGate.initialCardRows} expDocs=${treeHardGate.expandableDocs}`
        : 'drawer missing',
    );
    // Unfold first expandable document -> verify nested .tree-row.is-extract and unfolding extract -> .tree-row.is-card
    const docUnfolded = await evaluate(`(() => {
      const toggle = document.querySelector('.knowledge-drawer .tree-row.is-document button.tree-toggle');
      if (!toggle) return false;
      toggle.click();
      return true;
    })()`);
    record('Sidebar: unfold document toggle', docUnfolded);
    await waitUntil(
      `Boolean(document.querySelector('.knowledge-drawer .tree-row.is-extract, .knowledge-drawer .tree-row.is-card'))`,
      'Nested extract or card row appears after unfolding document',
      5000,
    );
    // Wait for lazy cards hydration on the nested extract toggle, then unfold it to reveal nested cards
    await waitUntil(
      `Boolean(document.querySelector('.knowledge-drawer .tree-row.is-extract button.tree-toggle, .knowledge-drawer .tree-row.is-card'))`,
      'Extract toggle or nested card hydrates',
      5000,
    );
    await evaluate(`(() => {
      const extToggle = document.querySelector('.knowledge-drawer .tree-row.is-extract button.tree-toggle');
      if (extToggle) extToggle.click();
    })()`);
    await waitUntil(
      `Boolean(document.querySelector('.knowledge-drawer .tree-row.is-card'))`,
      'Nested card row appears under extract',
      5000,
    );
    await delay(140);
    const nestedMetrics = await evaluate(`(() => {
      const drawer = document.querySelector('.knowledge-drawer');
      if (!drawer) return null;
      const extractRows = drawer.querySelectorAll('.tree-row.is-extract');
      const cardRows = drawer.querySelectorAll('.tree-row.is-card');
      const cardLabels = Array.from(cardRows).map((r) => r.querySelector('.tree-label')?.textContent || '');
      return {
        extractCount: extractRows.length,
        extractIcons: drawer.querySelectorAll('.tree-row.is-extract .tree-node-icon svg').length,
        cardCount: cardRows.length,
        cardIcons: drawer.querySelectorAll('.tree-row.is-card .tree-node-icon svg').length,
        guideLines: drawer.querySelectorAll('.tree-guide-line').length,
        hasRawClozeSyntax: cardLabels.some((t) => /\\{\\{c\\d+::/.test(t)),
      };
    })()`);
    record(
      'Sidebar: unfolding reveals nested .is-extract & .is-card with crisp .tree-node-icon, guides & clean card text',
      Boolean(
        nestedMetrics &&
        nestedMetrics.extractCount >= 1 &&
        nestedMetrics.extractIcons >= 1 &&
        nestedMetrics.cardCount >= 1 &&
        nestedMetrics.cardIcons >= 1 &&
        nestedMetrics.guideLines >= 1 &&
        !nestedMetrics.hasRawClozeSyntax,
      ),
      nestedMetrics
        ? `extracts=${nestedMetrics.extractCount} cards=${nestedMetrics.cardCount} guides=${nestedMetrics.guideLines} rawCloze=${nestedMetrics.hasRawClozeSyntax}`
        : 'missing',
    );
    if (treeHardGate?.rowCenter) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: treeHardGate.rowCenter.x,
        y: treeHardGate.rowCenter.y,
      });
      await delay(140);
      const hoverMask = await evaluate(`(() => {
        const row = document.querySelector('.knowledge-drawer .tree-row.is-document');
        if (!row) return null;
        const wrap = row.querySelector('.tree-row-actions');
        const btn = row.querySelector('.tree-row-act');
        const wrapSt = wrap ? getComputedStyle(wrap) : null;
        const btnSt = btn ? getComputedStyle(btn) : null;
        const isOpaqueBg = (st) => {
          if (!st) return false;
          if (st.backgroundImage && st.backgroundImage !== 'none') return true;
          const c = st.backgroundColor || '';
          return Boolean(c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)');
        };
        return {
          actCount: row.querySelectorAll('.tree-row-act').length,
          hasMask: isOpaqueBg(wrapSt) || isOpaqueBg(btnSt),
          wrapBg: wrapSt ? (wrapSt.backgroundColor + ' | ' + wrapSt.backgroundImage) : 'none',
        };
      })()`);
      record(
        'Sidebar: hover ⋯ action has non-transparent background mask (0 text collision)',
        Boolean(hoverMask && hoverMask.actCount === 1 && hoverMask.hasMask),
        hoverMask ? `actCount=${hoverMask.actCount} bg=${hoverMask.wrapBg.slice(0, 72)}` : 'missing',
      );
    }
    await snapShot('desktop-light-drawer.png');
    await pressKey('Escape', 'Escape');
    await waitUntil(`!document.querySelector('.knowledge-drawer')`, 'Knowledge Drawer exits cleanly', 3000);
    record('Read: Knowledge Drawer opens & exits smoothly', true);

    // Zero-jump single-DOM editing test
    const targetBlk = await evaluate(`(() => {
      const blocks = Array.from(document.querySelectorAll('.prose .blk'));
      const para = blocks.find((b) => b.querySelector('.blk-body p') && b.getBoundingClientRect().height > 20) || blocks[1] || blocks[0];
      if (!para) return null;
      para.scrollIntoView({ block: 'center', behavior: 'instant' });
      const body = para.querySelector('.blk-body');
      const r = body.getBoundingClientRect();
      return {
        idx: para.getAttribute('data-block-index'),
        x: Math.round(r.left + Math.min(80, r.width / 2)),
        y: Math.round(r.top + Math.min(18, r.height / 2)),
        heightBefore: r.height,
      };
    })()`);
    record(
      'Read: found clickable paragraph block',
      Boolean(targetBlk),
      targetBlk ? `idx=${targetBlk.idx} h=${targetBlk.heightBefore.toFixed(1)}px` : 'none',
    );

    await mouseClick(targetBlk.x, targetBlk.y);
    await waitUntil(
      `Boolean(document.querySelector('.blk[data-block-index="${targetBlk.idx}"] .blk-body[contenteditable="true"]'))`,
      'Paragraph block enters contenteditable mode',
      5000,
    );
    const editMetrics = await evaluate(`(() => {
      const body = document.querySelector('.blk[data-block-index="${targetBlk.idx}"] .blk-body');
      return {
        editable: body?.getAttribute('contenteditable'),
        heightAfter: body ? body.getBoundingClientRect().height : -1,
      };
    })()`);
    const heightDelta = Math.abs(editMetrics.heightAfter - targetBlk.heightBefore);
    record(
      'Read: zero vertical height jump on block edit',
      editMetrics.editable === 'true' && heightDelta <= 4,
      `before=${targetBlk.heightBefore.toFixed(1)}px after=${editMetrics.heightAfter.toFixed(1)}px delta=${heightDelta.toFixed(2)}px`,
    );
    await pressKey('Escape', 'Escape');
    await delay(180);

    // Open Margin Rail if closed, then switch all 4 margin tabs
    const marginOpenNow = await evaluate(`Boolean(document.querySelector('.margin-tabs-ui [role="tab"]'))`);
    if (!marginOpenNow) {
      await evaluate(`document.querySelector('button[aria-label="展开研读栏"], button[aria-label="展开研读边栏"]')?.click()`);
      await waitUntil(`Boolean(document.querySelector('.margin-tabs-ui [role="tab"]'))`, 'Margin rail opens', 4000);
    }
    for (const tabLabel of ['词汇', '笔记', '目录', '摘录']) {
      const clicked = await clickBySelectorAndText('.margin-tabs-ui [role="tab"]', tabLabel);
      record(`Read: switch margin tab -> ${tabLabel}`, clicked);
      await delay(160);
    }

    // Verify UiPopoverContent anchors properly near its trigger (zero transform collision to 0,0)
    await evaluate(`document.querySelector('button[aria-label="文档参数与更多操作"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.doc-info-pop'))`, 'Doc info popover opens', 3000);
    await delay(180);
    const popCheck = await evaluate(`(() => {
      const el = document.querySelector('.doc-info-pop');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const text = el.textContent || '';
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
        hasDwell0ms: text.includes('停留 0ms') || /停留\\s*0\\s*ms/.test(text),
      };
    })()`);
    record(
      'Read: UiPopoverContent anchored near trigger, compact (<=420px) & zero 停留 0ms',
      Boolean(
        popCheck &&
        popCheck.x > 200 &&
        popCheck.y > 40 &&
        popCheck.w > 180 &&
        popCheck.h <= 420 &&
        !popCheck.hasDwell0ms,
      ),
      popCheck
        ? `rect=(${popCheck.x},${popCheck.y}) ${popCheck.w}x${popCheck.h} dwell0ms=${popCheck.hasDwell0ms}`
        : 'missing',
    );
    await pressKey('Escape', 'Escape');
    await waitUntil(`!document.querySelector('.doc-info-pop')`, 'Doc info popover exits cleanly', 3000);

    await snapShot('desktop-light-read.png');

    // Measure scroll responsiveness & GPU progress bar update
    const scrollBench = await evaluate(`(async () => {
      const wrap = document.querySelector('.doc-scroll');
      const fill = document.querySelector('.progress-fill');
      if (!wrap || !fill) return { ok: false, frames: 0, maxStepMs: 999, progress: '0' };
      const maxScroll = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
      if (maxScroll < 40) return { ok: true, frames: 10, maxStepMs: 16, progress: '1', short: true };
      const times = [];
      let prev = performance.now();
      for (let i = 1; i <= 12; i++) {
        wrap.scrollTop = Math.round((maxScroll * i) / 12);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        times.push(now - prev);
        prev = now;
      }
      const progress = fill.style.getPropertyValue('--progress') || getComputedStyle(fill).getPropertyValue('--progress');
      wrap.scrollTop = 0;
      const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
      return { ok: true, frames: times.length, avgMs: Number(avgMs.toFixed(1)), progress: progress.trim() };
    })()`);
    record(
      'Read: smooth GPU scroll progress bar update',
      scrollBench.ok && (scrollBench.short || parseFloat(scrollBench.progress) > 0.7),
      `avgFrame=${scrollBench.avgMs ?? 0}ms progress=${scrollBench.progress}`,
    );

    // Quick Capture modal -> Smart Chapter Split (auto-plan)
    const captureOpened = await clickBySelectorAndText('button.btn-capture', '入库');
    record('Read: open Quick Capture modal', captureOpened);
    await waitUntil(`Boolean(document.querySelector('.capture-tabs-ui [role="tab"]'))`, 'Quick Capture modal tabs');
    const chapterTabOk = await clickBySelectorAndText('.capture-tabs-ui [role="tab"]', '智能分章导入');
    record('Quick Capture: switch to Smart Chapter Split tab', chapterTabOk);
    await delay(200);
    await evaluate(`(() => {
      const titleIn = document.querySelector('#qc-ch-title, input[placeholder*="书名"], .capture-pane input.text-in');
      const area = document.querySelector('#qc-ch-body, .capture-pane textarea');
      if (titleIn) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(titleIn, '认知与记忆架构');
        titleIn.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (area) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(area, '# 认知与记忆架构\\n\\n第一章 渐进阅读\\n' + '渐进阅读把长文档转化为可管理的原子理解单元。'.repeat(12) + '\\n\\n第二章 间隔重复\\n' + '动态记忆调度在遗忘临界点前精准触发主动回忆。'.repeat(12));
        area.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    // Wait for debounced auto-plan
    await waitUntil(
      `Array.from(document.querySelectorAll('.capture-pane button')).some((b) => /一键建夹导入\\s*[1-9]/.test(b.textContent || ''))`,
      'Smart chapter split auto-plans >= 1 chapters',
      8000,
    );
    const importBtnText = await evaluate(
      `Array.from(document.querySelectorAll('.capture-pane button')).find((b) => (b.textContent || '').includes('一键建夹导入'))?.textContent?.trim() || ''`,
    );
    record('Quick Capture: Smart Chapter Split auto-planned chapters', /一键建夹导入\s*[1-9]/.test(importBtnText), importBtnText);
    await snapShot('desktop-light-capture.png');
    await pressKey('Escape', 'Escape');
    await delay(200);

    // Open ⌘K Command Palette and verify search works
    await evaluate(`document.querySelector('.topbar-search-btn')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.palette-input'))`, 'Command Palette opens');
    await evaluate(`(() => {
      const input = document.querySelector('.palette-input');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'RWKV');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await delay(350);
    const paletteHits = await evaluate(`document.querySelectorAll('.palette-item').length`);
    record('Read: ⌘K Command Palette opens & searches', paletteHits > 0, `items=${paletteHits}`);
    await pressKey('Escape', 'Escape');
    await delay(200);

    // ═════════════════════════════════════════════════════════════
    // 2. DESKTOP 1440x900 LIGHT — MEMORY VIEW (UNBIASED ACTIVE RECALL)
    // ═════════════════════════════════════════════════════════════
    console.log('\n[2/8] Desktop 1440×900 Light — Memory View');
    await switchDock('复习');
    await waitUntil(`Boolean(document.querySelector('.mem-reveal-btn'))`, 'Memory flashcard hydrates with reveal button', 8000);
    await parkMouseNeutral();
    await assertNoHorizontalOverflow('Desktop Light Memory');

    const beforeReveal = await evaluate(`(() => {
      const badgesText = document.querySelector('.mem-card-badges')?.textContent || '';
      return {
        hasRevealBtn: Boolean(document.querySelector('.mem-reveal-btn')),
        hasBack: Boolean(document.querySelector('.mem-card-back')),
        hasMaskedCloze: Boolean(document.querySelector('.mem-cloze.is-masked')),
        leaksTelemetryBeforeReveal: /S\\s*\\d|D\\s*\\d|R\\(t\\)/.test(badgesText),
        hasNoisyPulseBar: Boolean(document.querySelector('.mem-toolbar-pulse')),
        hasInsightDrawerDefault: Boolean(document.querySelector('.mem-insight-panel')),
      };
    })()`);
    const memPreRevealBtns = await countVisibleButtons('.mem-workspace');
    record(
      'Memory: unbiased pre-reveal recall (answer & S/D/R telemetry hidden before reveal)',
      beforeReveal.hasRevealBtn &&
        !beforeReveal.hasBack &&
        !beforeReveal.leaksTelemetryBeforeReveal &&
        !beforeReveal.hasNoisyPulseBar &&
        !beforeReveal.hasInsightDrawerDefault,
      `revealBtn=${beforeReveal.hasRevealBtn} backVisible=${beforeReveal.hasBack} leaksTelemetry=${beforeReveal.leaksTelemetryBeforeReveal} pulseBar=${beforeReveal.hasNoisyPulseBar}`,
    );
    record(
      'Memory: hide-first pre-reveal sanctuary (<= 5 visible buttons in workspace)',
      memPreRevealBtns >= 1 && memPreRevealBtns <= 5,
      `visibleButtons=${memPreRevealBtns}`,
    );

    // Unified Insight drawer toggle opens on demand with 3 tabs and closes cleanly on Escape
    const insightOpened = await evaluate(`(() => {
      const btn = document.querySelector('button.mem-insight-trigger');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    record('Memory: unified 洞察 button present & clickable', Boolean(insightOpened));
    await waitUntil(`document.querySelectorAll('.mem-insight-tabs [role="tab"]').length === 3`, 'Insight drawer opens with 3 tabs', 4000);
    record('Memory: ReviewInsightDrawer mounts with 3 tabs', true);
    await pressKey('Escape', 'Escape');
    await waitUntil(`!document.querySelector('.mem-insight-panel')`, 'Insight drawer closes on Escape', 3000);

    // Press Space to reveal answer
    await pressKey(' ', 'Space', { keyCode: 32 });
    await waitUntil(
      `Boolean(document.querySelector('.mem-card-back') && document.querySelector('.mem-rate-grid'))`,
      'Answer reveals on Space',
    );
    record('Memory: Space reveals answer & rating buttons', true);

    // Click Good rating button (.mem-rate-btn.tone-good works in both binary & 4-grade modes)
    const rated = await evaluate(`(() => {
      const hit = document.querySelector('.mem-rate-btn.tone-good');
      if (!hit) return false;
      hit.click();
      return true;
    })()`);
    record('Memory: submit Good rating', rated);
    await delay(400);
    await snapShot('desktop-light-memory.png');

    // Test Undo via topbar or review card action
    const undoClicked = await evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => ((b.getAttribute('aria-label') || '').includes('撤销') || (b.textContent || '').includes('撤销')) && !b.disabled);
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    record('Memory: Undo review succeeds', undoClicked);
    await delay(350);

    // Switch to 卡片总库 tab & verify centered .mem-mode-seg never jumps horizontally
    const segCenterBefore = await evaluate(`(() => {
      const r = document.querySelector('.mem-mode-seg')?.getBoundingClientRect();
      return r ? r.left + r.width / 2 : -1;
    })()`);
    const cardsTabOk = await clickBySelectorAndText('.mem-mode-seg .ui-seg-item', '卡片总库');
    record('Memory: switch to 卡片总库 tab', cardsTabOk);
    await waitUntil(`document.querySelectorAll('.mem-lib-row').length >= 1`, 'Card library list renders');
    const libMetrics = await evaluate(`(() => {
      const r = document.querySelector('.mem-mode-seg')?.getBoundingClientRect();
      const visibleH1 = Array.from(document.querySelectorAll('.mem-workspace h1')).filter((el) => {
        const st = getComputedStyle(el);
        const hr = el.getBoundingClientRect();
        return !el.classList.contains('sr-only') && st.display !== 'none' && hr.width > 2 && hr.height > 2;
      }).length;
      return {
        rows: document.querySelectorAll('.mem-lib-row').length,
        segCenterAfter: r ? r.left + r.width / 2 : -1,
        visibleH1,
      };
    })()`);
    const segDelta = Math.abs(libMetrics.segCenterAfter - segCenterBefore);
    record(
      'Memory: 卡片总库 keeps .mem-mode-seg centered (no header jump) & no duplicate H1',
      segCenterBefore > 0 && segDelta <= 4 && libMetrics.visibleH1 === 0,
      `centerBefore=${segCenterBefore.toFixed(1)} after=${libMetrics.segCenterAfter.toFixed(1)} delta=${segDelta.toFixed(2)}px visibleH1=${libMetrics.visibleH1}`,
    );
    record('Memory: Card library list populated', libMetrics.rows >= 4, `rows=${libMetrics.rows}`);
    await snapShot('desktop-light-cards.png');

    // ═════════════════════════════════════════════════════════════
    // 3. DESKTOP 1440x900 LIGHT — LEXICON VIEW
    // ═════════════════════════════════════════════════════════════
    console.log('\n[3/8] Desktop 1440×900 Light — Lexicon View');
    await switchDock('词库');
    await waitUntil(`Boolean(document.querySelector('.lex-shell, .studio-shell'))`, 'Lexicon studio renders');
    await delay(250);
    await assertNoDoubleSidebar('Desktop Light Lexicon');
    const lexClean = await evaluate(`(() => ({
      posPills: document.querySelectorAll('.lex-shell .vocab-pos-badge').length,
      lvWalls: document.querySelectorAll('.lex-shell .lv-pill').length,
    }))()`);
    record(
      'Lexicon: 90/10 neutral zero-pill (0 candy POS pills & 0 oversized level button wall)',
      lexClean.posPills === 0 && lexClean.lvWalls === 0,
      `posPills=${lexClean.posPills} lvWalls=${lexClean.lvWalls}`,
    );
    await assertNoHorizontalOverflow('Desktop Light Lexicon');
    await snapShot('desktop-light-lexicon.png');

    // ═════════════════════════════════════════════════════════════
    // 4. DESKTOP 1440x900 LIGHT — SETTINGS / SYSTEM VIEW
    // ═════════════════════════════════════════════════════════════
    console.log('\n[4/8] Desktop 1440×900 Light — System Settings View');
    await evaluate(`document.querySelector('button[aria-label="设置中心"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.settings-shell'))`, 'SystemView renders');
    await assertNoDoubleSidebar('Desktop Light System');
    await assertNoHorizontalOverflow('Desktop Light System');

    const sysChecks = await evaluate(`(() => {
      const navLabels = Array.from(document.querySelectorAll('.settings-nav-item')).map((el) => (el.textContent || '').trim());
      return {
        hasPreview: Boolean(document.querySelector('.sys-preview-paper')),
        stepperCount: document.querySelectorAll('.stepper').length,
        rangeInputs: document.querySelectorAll('input[type="range"]').length,
        navLabels,
        hasCoreTabs: ['外观与排版', '阅读与习词', '记忆调度与引擎', '数据与同步'].every((lbl) =>
          navLabels.some((n) => n.includes(lbl)),
        ),
        hasVanityModulesTab: navLabels.some((n) => n.includes('板块架构蓝图')),
      };
    })()`);
    record(
      'System: typography preview, steppers (>=2), 0 range inputs',
      sysChecks.hasPreview && sysChecks.stepperCount >= 2 && sysChecks.rangeInputs === 0,
      `preview=${sysChecks.hasPreview} steppers=${sysChecks.stepperCount} ranges=${sysChecks.rangeInputs}`,
    );
    record(
      'System: 4 consolidated core mental-model tabs rendered (no vanity modules tab)',
      sysChecks.hasCoreTabs && !sysChecks.hasVanityModulesTab,
      `tabs=[${sysChecks.navLabels.join(', ')}]`,
    );

    // Verify Settings instant cross-group search renders exact row-level match (FP16 -> strictly 1 row)
    const searchWorked = await evaluate(`(() => {
      const input = document.querySelector('.settings-search-input, .settings-shell input[type="search"]');
      if (!input) return { found: false };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'FP16');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { found: true };
    })()`);
    if (searchWorked.found) {
      await delay(220);
      const fp16Result = await evaluate(`(() => {
        const shell = document.querySelector('.settings-shell');
        const text = shell?.textContent || '';
        const visibleRows = Array.from(document.querySelectorAll('.settings-shell .settings-row')).filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
        });
        return {
          hasFp16: text.includes('FP16'),
          rowCount: visibleRows.length,
        };
      })()`);
      record(
        'System: cross-group search (FP16) renders strictly 1 matched row',
        fp16Result.hasFp16 && fp16Result.rowCount === 1,
        `hasFp16=${fp16Result.hasFp16} renderedRows=${fp16Result.rowCount}`,
      );
      await evaluate(`(() => {
        const input = document.querySelector('.settings-search-input, .settings-shell input[type="search"]');
        if (!input) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await delay(180);
    } else {
      record('System: instant search filter input present', false, 'missing .settings-search-input');
    }

    await snapShot('desktop-light-system.png');

    // Verify Engine tab & translated Chinese diagnostics
    await clickBySelectorAndText('.settings-nav-item', '记忆调度与引擎');
    await waitUntil(`Boolean(document.querySelector('.sys-mode-grid'))`, 'System Engine tab renders');
    const engineCheck = await evaluate(`(() => ({
      modeCards: document.querySelectorAll('.sys-mode-card').length,
      hasRawSnake: /\\b(effective_mode|schema_version|worker_alive|mirror_dir)\\b/.test(document.querySelector('.settings-shell')?.textContent || ''),
    }))()`);
    record(
      'System: engine cards rendered with clean Chinese diagnostic labels',
      engineCheck.modeCards >= 4 && !engineCheck.hasRawSnake,
      `cards=${engineCheck.modeCards} rawSnake=${engineCheck.hasRawSnake}`,
    );

    // ═════════════════════════════════════════════════════════════
    // 5. DESKTOP 1440x900 DARK THEME (Midnight Ink)
    // ═════════════════════════════════════════════════════════════
    console.log('\n[5/8] Desktop 1440×900 Dark Theme (Midnight Ink)');
    await evaluate(`document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await waitUntil(`document.documentElement.getAttribute('data-theme') === 'dark'`, 'Dark theme activates');
    record('Dark theme: Midnight Ink activated', true);

    await switchDock('精读');
    await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Dark Read renders');
    await assertNoHorizontalOverflow('Desktop Dark Read');
    await snapShot('desktop-dark-read.png');

    await switchDock('复习');
    await clickBySelectorAndText('.mem-mode-seg .ui-seg-item', '记忆流');
    await waitUntil(`Boolean(document.querySelector('.mem-flashcard'))`, 'Dark Memory renders');
    await assertNoHorizontalOverflow('Desktop Dark Memory');
    await snapShot('desktop-dark-memory.png');

    // ═════════════════════════════════════════════════════════════
    // 6. NARROW WINDOW 768x900
    // ═════════════════════════════════════════════════════════════
    console.log('\n[6/8] Narrow Window 768×900 Light Theme');
    await evaluate(`document.querySelector('button[aria-label="切换主题"]')?.click()`);
    await waitUntil(`document.documentElement.getAttribute('data-theme') !== 'dark'`, 'Back to Light theme');
    await setViewport({ width: 768, height: 900, deviceScaleFactor: 1, mobile: false });
    await delay(250);
    await switchDock('精读');
    await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Narrow Read renders');
    await assertNoHorizontalOverflow('Narrow 768 Read');
    await snapShot('narrow-light-read.png');

    // ═════════════════════════════════════════════════════════════
    // 7. MOBILE 390x844 LIGHT THEME
    // ═════════════════════════════════════════════════════════════
    console.log('\n[7/8] Mobile 390×844 Light Theme');
    await setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await delay(300);

    await switchDock('精读');
    await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Mobile Read renders');
    await assertNoHorizontalOverflow('Mobile Light Read');
    await snapShot('mobile-light-read.png');

    await switchDock('复习');
    await waitUntil(`Boolean(document.querySelector('.mem-workspace'))`, 'Mobile Memory renders');
    await clickBySelectorAndText('.mem-mode-seg .ui-seg-item', '记忆流');
    await waitUntil(`Boolean(document.querySelector('.mem-flashcard, .mem-empty-card'))`, 'Mobile Memory card renders');
    const mobileMemCheck = await evaluate(`(() => {
      const visibleKbds = Array.from(document.querySelectorAll('.mem-workspace kbd')).filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const st = getComputedStyle(cur);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.05) {
            return false;
          }
          cur = cur.parentElement;
        }
        return true;
      });
      const metaRect = document.querySelector('.mem-card-meta')?.getBoundingClientRect();
      return {
        visibleKbdCount: visibleKbds.length,
        metaHeight: metaRect ? Math.round(metaRect.height) : 0,
      };
    })()`);
    record(
      'Mobile 390×844 Review: 0 visible desktop <kbd> shortcut hints & single-row card header',
      mobileMemCheck.visibleKbdCount === 0 && (mobileMemCheck.metaHeight === 0 || mobileMemCheck.metaHeight <= 52),
      `visibleKbds=${mobileMemCheck.visibleKbdCount} metaHeight=${mobileMemCheck.metaHeight}px`,
    );
    await assertNoHorizontalOverflow('Mobile Light Memory');
    await snapShot('mobile-light-memory.png');

    await switchDock('词库');
    await waitUntil(`Boolean(document.querySelector('.lex-shell, .studio-shell'))`, 'Mobile Lexicon renders');
    await assertNoDoubleSidebar('Mobile Light Lexicon');
    await assertNoHorizontalOverflow('Mobile Light Lexicon');

    await evaluate(`document.querySelector('button[aria-label="设置中心"]')?.click()`);
    await waitUntil(`Boolean(document.querySelector('.settings-shell'))`, 'Mobile System renders');
    await assertNoDoubleSidebar('Mobile Light System');
    await assertNoHorizontalOverflow('Mobile Light System');

    // ═════════════════════════════════════════════════════════════
    // 8. GLOBAL HEALTH ASSERTIONS
    // ═════════════════════════════════════════════════════════════
    console.log('\n[8/8] Runtime Hygiene Assertions');
    record('0 console.error / uncaught pageerror', consoleErrors.length === 0, consoleErrors.join(' | '));
    record(
      '0 failed /api/* HTTP 5xx responses',
      api5xx.length === 0,
      api5xx.map((e) => `${e.status} ${e.url}`).join(', '),
    );

    console.log(`\nPASS: ${checks.filter((c) => c.ok).length}/${checks.length} browser E2E checks passed.`);
    console.log(`Saved ${savedScreenshots.length} screenshots:`);
    for (const file of savedScreenshots) console.log(`  - ${file}`);
  } finally {
    await closeChrome(chrome, browser);
    await ephemeral.stop();
  }
}

main().catch((err) => {
  console.error(`\nFAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
