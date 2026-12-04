#!/usr/bin/env node
/**
 * Lectio 100× Real Chrome CDP Frontend Fluidity & Visual Audit Harness
 *
 * Drives real built `dist/` in headless Google Chrome via CDP against a realistic
 * heavy workspace and measures:
 * - Boot TTI, total network transfer bytes, JS heap MB, active DOM node count
 * - LibraryTree DOM count & scroll FPS / P99 frame time
 * - BlockCanvas Mega-Book (2,000–3,000 blocks) DOM count, scroll FPS / P99 frame time,
 *   block edit entry latency, and zero horizontal overflow
 * - Memory mode (ReviewStage + CardLibraryPanel + Observatory) switch & scroll fluidity
 * - Lexicon Studio mount & scroll fluidity
 * - Full multi-viewport × Light/Dark screenshots + console/4xx-5xx audit
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) args[token.slice(2, eq)] = token.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[token.slice(2)] = argv[++i];
    else args[token.slice(2)] = true;
  }
  return args;
}

async function measureScrollFluidity(evaluate, selector, steps = 45, stepPx = 320) {
  return evaluate(`
    (async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { found: false };
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll <= 0) {
        return {
          found: true,
          scrollable: false,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          domNodesInTarget: el.querySelectorAll('*').length,
        };
      }
      el.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const deltas = [];
      let prev = performance.now();
      let droppedOver16 = 0;
      let droppedOver33 = 0;

      for (let i = 1; i <= ${steps}; i++) {
        const target = Math.min(maxScroll, Math.round((i / ${steps}) * Math.min(maxScroll, ${steps * stepPx})));
        el.scrollTop = target;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        const dt = now - prev;
        prev = now;
        deltas.push(dt);
        if (dt > 16.7) droppedOver16++;
        if (dt > 33.4) droppedOver33++;
      }

      const sorted = [...deltas].sort((a, b) => a - b);
      const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
      const p50 = sorted[Math.floor(sorted.length * 0.5)] || 0;
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
      const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] || 0;
      const max = sorted[sorted.length - 1] || 0;
      const fps = mean > 0 ? Math.min(120, 1000 / mean) : 0;

      return {
        found: true,
        scrollable: true,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        domNodesTotal: document.querySelectorAll('*').length,
        domNodesInTarget: el.querySelectorAll('*').length,
        frames: deltas.length,
        fps: Number(fps.toFixed(1)),
        frame_p50_ms: Number(p50.toFixed(2)),
        frame_p95_ms: Number(p95.toFixed(2)),
        frame_p99_ms: Number(p99.toFixed(2)),
        frame_max_ms: Number(max.toFixed(2)),
        jank_gt16ms: droppedOver16,
        jank_gt33ms: droppedOver33,
      };
    })()
  `);
}

async function checkLayoutIntegrity(evaluate) {
  return evaluate(`
    (() => {
      const docEl = document.documentElement;
      const horizOverflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);
      const domNodes = document.querySelectorAll('*').length;
      const heapMb = performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null;
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        horizOverflowPx,
        domNodes,
        heapMb,
        theme: docEl.dataset.theme || 'unknown',
      };
    })()
  `);
}

async function main() {
  ensureLoopbackNoProxy();
  const args = parseArgs(process.argv.slice(2));
  const dbDir = args.db ? path.resolve(args.db) : null;
  const outPath = args.out ? path.resolve(args.out) : null;
  const shotsDir = args.shots ? path.resolve(args.shots) : null;
  const mode = args.mode || 'full';

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-browser-100x-'));
  if (dbDir && fs.existsSync(path.join(dbDir, 'symbiote.db'))) {
    fs.copyFileSync(path.join(dbDir, 'symbiote.db'), path.join(tmpDataDir, 'symbiote.db'));
    for (const ext of ['-wal', '-shm']) {
      if (fs.existsSync(path.join(dbDir, `symbiote.db${ext}`))) {
        fs.copyFileSync(path.join(dbDir, `symbiote.db${ext}`), path.join(tmpDataDir, `symbiote.db${ext}`));
      }
    }
  }

  process.env.SYMBIOTE_AUTH_MODE = 'off';
  process.env.SYMBIOTE_RWKV_POLICY = 'disabled';

  const server = await startEphemeralServer({
    rootDir: ROOT,
    dataDir: tmpDataDir,
    removeDataDirOnStop: true,
  });

  let chrome;
  let browser;
  try {
    chrome = await launchChrome({ width: 1440, height: 900 });
    const consoleErrors = [];
    const failedRequests = [];
    let bootNetworkBytes = 0;

    const ctx = await openPage(chrome.browserWs, { width: 1440, height: 900, consoleErrors });
    browser = ctx.browser;
    const { page, evaluate, waitUntil, pressKey, setViewport, screenshot } = ctx;

    await page.send('Network.enable');
    page.on('Network.loadingFinished', (params) => {
      bootNetworkBytes += Number(params.encodedDataLength || 0);
    });
    page.on('Network.responseReceived', (params) => {
      const status = Number(params.response?.status || 0);
      if (status >= 400) failedRequests.push(`${status} ${params.response?.url}`);
    });

    // 1. Cold Boot TTI -> Reading Atelier
    const tBoot0 = performance.now();
    await page.send('Page.navigate', { url: `${server.baseUrl}/?theme=light` });
    await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Reading Atelier blocks', 60000);
    const bootTtiMs = Number((performance.now() - tBoot0).toFixed(1));
    await delay(500);

    const bootIntegrity = await checkLayoutIntegrity(evaluate);
    const bootWireKib = Number((bootNetworkBytes / 1024).toFixed(1));

    const activeBlocksInfo = await evaluate(`
      (() => {
        const title = document.querySelector('.doc-title, .reading-title, h1')?.textContent?.trim() || '';
        const blkCount = document.querySelectorAll('.prose .blk').length;
        const treeRowCount = document.querySelectorAll('.tree-row').length;
        return { title, blkCount, treeRowCount };
      })()
    `);

    if (shotsDir) {
      await screenshot(path.join(shotsDir, '01-reading-light-1440.png'));
    }

    let megaScroll = null;
    let treeScroll = null;
    let typingLatencyMs = null;
    let memorySwitchMs = null;
    let cardLibScroll = null;
    let lexiconSwitchMs = null;
    let lexiconScroll = null;

    if (mode === 'full') {
      // 2. Scroll Mega-Book
      megaScroll = await measureScrollFluidity(evaluate, '.doc-scroll', 45, 420);

      // 3. Measure block edit entry latency on Mega-Book
      await evaluate(`(() => { const s = document.querySelector('.doc-scroll'); if (s) s.scrollTop = 0; })()`);
      await delay(200);
      const editStart = performance.now();
      const enteredEdit = await evaluate(`
        (async () => {
          const blk = document.querySelector('.prose .blk[data-block-index="2"], .prose .blk');
          if (!blk) return false;
          blk.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 400, clientY: 220 }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return Boolean(document.querySelector('.blk.is-editing textarea, .blk.is-editing [contenteditable]'));
        })()
      `);
      typingLatencyMs = enteredEdit ? Number((performance.now() - editStart).toFixed(2)) : null;
      await pressKey('Escape', 'Escape');
      await delay(150);

      // 4. Expand LibraryTree & measure DOM + scroll fluidity
      await evaluate(`
        (() => {
          const btns = Array.from(document.querySelectorAll('.rail button, .tree-bar button, .tree-head button'));
          const expandBtn = btns.find((b) => /展开/.test((b.title || '') + (b.getAttribute('aria-label') || '')));
          if (expandBtn) expandBtn.click();
        })()
      `);
      await delay(450);
      treeScroll = await measureScrollFluidity(evaluate, '.tree-list, .tree-scroll, .rail-scroll', 40, 260);

      // 5. Switch to Memory Mode (ReviewStage)
      const tMem0 = performance.now();
      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.topbar button, nav button, [role="tab"]'))
            .find((el) => /复习|记忆|Memory/.test((el.textContent || '').trim()));
          if (btn) btn.click();
        })()
      `);
      await waitUntil(
        `Boolean(document.querySelector('.mem-workspace'))`,
        'Memory workspace',
        60000,
      );
      memorySwitchMs = Number((performance.now() - tMem0).toFixed(1));
      await delay(500);

      if (shotsDir) {
        await screenshot(path.join(shotsDir, '02-memory-light-1440.png'));
        // Reveal answer to inspect 4-grade rating dock & revealed card state
        await evaluate(`(() => { const b = document.querySelector('.mem-reveal-btn'); if (b) b.click(); })()`);
        await delay(350);
        await screenshot(path.join(shotsDir, '02b-memory-revealed-light-1440.png'));
      }

      // Open Card Library tab inside Memory mode
      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.mem-head button, [role="tab"], [role="radio"]'))
            .find((el) => /卡片总库|卡片库|Cards/.test(el.textContent || ''));
          if (btn) btn.click();
        })()
      `);
      await delay(700);
      cardLibScroll = await measureScrollFluidity(evaluate, '.card-lib-list, .mem-lib-list, .mem-body', 35, 340);

      // Switch to Planner tab inside Memory mode
      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.mem-head button, [role="tab"], [role="radio"]'))
            .find((el) => /规划与节律|Planner/.test(el.textContent || ''));
          if (btn) btn.click();
        })()
      `);
      await delay(700);
      if (shotsDir) {
        await screenshot(path.join(shotsDir, '03-planner-light-1440.png'));
      }

      // 6. Switch to Lexicon Studio
      const tLex0 = performance.now();
      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.topbar button, nav button, [role="tab"]'))
            .find((el) => /词库|Lexicon/.test(el.textContent || ''));
          if (btn) btn.click();
        })()
      `);
      await waitUntil(`Boolean(document.querySelector('.lex-shell'))`, 'Lexicon studio', 60000);
      lexiconSwitchMs = Number((performance.now() - tLex0).toFixed(1));
      await delay(600);
      lexiconScroll = await measureScrollFluidity(evaluate, '.lex-list, .lex-list-scroll', 35, 280);
      if (shotsDir) {
        await screenshot(path.join(shotsDir, '04-lexicon-light-1440.png'));
      }
    }

    // 7. Multi-theme & Multi-viewport captures
    const viewportAudit = {};
    if (shotsDir) {
      await setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.send('Page.navigate', { url: `${server.baseUrl}/?theme=dark` });
      await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Dark Reading', 60000);
      await delay(450);
      viewportAudit.dark_1440 = await checkLayoutIntegrity(evaluate);
      await screenshot(path.join(shotsDir, '05-reading-dark-1440.png'));

      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.topbar button, nav button, [role="tab"]'))
            .find((el) => /复习|记忆|Memory/.test((el.textContent || '').trim()));
          if (btn) btn.click();
        })()
      `);
      await waitUntil(`Boolean(document.querySelector('.mem-workspace'))`, 'Dark Memory', 60000);
      await delay(450);
      await screenshot(path.join(shotsDir, '06-memory-dark-1440.png'));

      // Dark revealed card + 4-grade rating dock
      await evaluate(`(() => { const b = document.querySelector('.mem-reveal-btn'); if (b) b.click(); })()`);
      await delay(350);
      await screenshot(path.join(shotsDir, '06b-memory-revealed-dark-1440.png'));

      // Open Memory Insight Drawer (Observatory / Analytics)
      await evaluate(`(() => { const b = document.querySelector('.mem-insight-trigger'); if (b) b.click(); })()`);
      await delay(750);
      await screenshot(path.join(shotsDir, '09-memory-insight-dark-1440.png'));

      // Light Library Drawer open at 1440
      await page.send('Page.navigate', { url: `${server.baseUrl}/?theme=light` });
      await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Light Library Drawer', 60000);
      await delay(350);
      await evaluate(`(() => { const b = document.querySelector('.topbar-drawer-btn'); if (b) b.click(); })()`);
      await delay(500);
      await screenshot(path.join(shotsDir, '10-library-drawer-light-1440.png'));

      await setViewport({ width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
      await page.send('Page.navigate', { url: `${server.baseUrl}/?theme=light` });
      await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Narrow 1024 Reading', 60000);
      await delay(400);
      viewportAudit.light_1024 = await checkLayoutIntegrity(evaluate);
      await screenshot(path.join(shotsDir, '07-reading-light-1024.png'));

      await setViewport({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.send('Page.navigate', { url: `${server.baseUrl}/?theme=dark` });
      await waitUntil(`Boolean(document.querySelector('.prose .blk'))`, 'Mobile 390 Reading', 60000);
      await delay(400);
      viewportAudit.dark_390 = await checkLayoutIntegrity(evaluate);
      await screenshot(path.join(shotsDir, '08-reading-dark-390.png'));

      // Mobile 390 Memory Sanctuary
      await evaluate(`
        (() => {
          const btn = Array.from(document.querySelectorAll('.floating-dock button'))
            .find((el) => /复习|记忆|Memory/.test((el.textContent || '').trim()));
          if (btn) btn.click();
        })()
      `);
      await waitUntil(`Boolean(document.querySelector('.mem-workspace'))`, 'Mobile 390 Memory', 60000);
      await delay(450);
      viewportAudit.memory_390 = await checkLayoutIntegrity(evaluate);
      await screenshot(path.join(shotsDir, '11-memory-dark-390.png'));
    }

    const report = {
      timestamp: new Date().toISOString(),
      boot_tti_ms: bootTtiMs,
      boot_wire_kib: bootWireKib,
      boot_integrity: bootIntegrity,
      active_dom_at_boot: activeBlocksInfo,
      mega_book_scroll: megaScroll,
      mega_book_enter_edit_ms: typingLatencyMs,
      library_tree_scroll: treeScroll,
      memory_switch_ms: memorySwitchMs,
      card_library_scroll: cardLibScroll,
      lexicon_switch_ms: lexiconSwitchMs,
      lexicon_scroll: lexiconScroll,
      viewport_audit: viewportAudit,
      console_errors: consoleErrors,
      failed_requests: failedRequests,
    };

    console.log('\n=== Real Chrome CDP Frontend Benchmark ===');
    console.log(
      `  Boot TTI / Wire / DOM / Heap   : ${bootTtiMs} ms / ${bootWireKib} KiB / ${bootIntegrity.domNodes} DOM / ${bootIntegrity.heapMb} MB`,
    );
    console.log(
      `  Active Book / Blocks / TreeRows: ${activeBlocksInfo.blkCount} .blk DOM / ${activeBlocksInfo.treeRowCount} .tree-row DOM`,
    );
    if (megaScroll?.scrollable) {
      console.log(
        `  Mega-Book Scroll               : ${megaScroll.fps} FPS | P50 ${megaScroll.frame_p50_ms}ms | P99 ${megaScroll.frame_p99_ms}ms | Max ${megaScroll.frame_max_ms}ms | TargetDOM ${megaScroll.domNodesInTarget}`,
      );
    }
    if (treeScroll?.scrollable) {
      console.log(
        `  LibraryTree Scroll             : ${treeScroll.fps} FPS | P50 ${treeScroll.frame_p50_ms}ms | P99 ${treeScroll.frame_p99_ms}ms | Max ${treeScroll.frame_max_ms}ms | TargetDOM ${treeScroll.domNodesInTarget}`,
      );
    }
    if (cardLibScroll?.scrollable) {
      console.log(
        `  CardLibrary Scroll             : ${cardLibScroll.fps} FPS | P50 ${cardLibScroll.frame_p50_ms}ms | P99 ${cardLibScroll.frame_p99_ms}ms | TargetDOM ${cardLibScroll.domNodesInTarget}`,
      );
    }
    if (lexiconScroll?.scrollable) {
      console.log(
        `  Lexicon Scroll                 : ${lexiconScroll.fps} FPS | P50 ${lexiconScroll.frame_p50_ms}ms | P99 ${lexiconScroll.frame_p99_ms}ms | TargetDOM ${lexiconScroll.domNodesInTarget}`,
      );
    }
    console.log(`  Memory / Lexicon Switch        : ${memorySwitchMs ?? '-'} ms / ${lexiconSwitchMs ?? '-'} ms`);
    console.log(`  Console Errors / 4xx-5xx       : ${consoleErrors.length} / ${failedRequests.length}`);

    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`Saved browser report -> ${outPath}`);
    }
  } finally {
    await closeChrome(chrome, browser).catch(() => {});
    await server.stop().catch(() => {});
  }
}

await main();
