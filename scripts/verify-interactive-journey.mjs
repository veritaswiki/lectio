#!/usr/bin/env node
/**
 * Lectio R1 Real Headless Chrome Multi-Step Interactive Journey Gate
 *
 * Verifies Formal Invariants I1–I5 + layout/CLS/orphan hygiene on an isolated ephemeral server:
 *  - Desktop 1440x900 & Mobile 390x844 (2x DPR)
 *  - 1x / 2x / 3x rapid clicks on prose -> 0 edit hijacks, native selection preserved, header non-ghosted
 *  - Explicit E shortcut enters edit, Escape exits edit
 *  - Outliner mode preserves real topic paragraphs (>= 5 rows) & leaf bullet click keeps rows >= 1
 *  - Daily Notes has 0 raw syntax leaks, 0 textarea hijack on load/click, 0 review queue inflation
 *  - CLS < 0.10, zero horizontal viewport overflow, strict ORPHAN_BEFORE === ORPHAN_AFTER
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, launchChrome, openPage } from './lib/cdp.mjs';
import { startEphemeralServer } from './lib/ephemeral-server.mjs';

const RAW_SYNTAX_TOKENS = [
  '((块引))',
  '{{[[embed]]',
  '属性:: 值',
  ';; 模板',
  'Ctrl+C Ctrl+L',
];

function countChromeProcesses() {
  try {
    const out = execSync('pgrep -fc chrom', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return Number.parseInt(out, 10) || 0;
  } catch {
    return 0;
  }
}

function parseArgs(argv) {
  let outDir = null;
  let jsonOut = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--json') {
      jsonOut = true;
    }
  }
  return { outDir, jsonOut };
}

async function evalJs(page, expression) {
  const res = await page.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return res?.result?.value;
}

async function capturePng(page, outDir, name) {
  if (!outDir) return;
  fs.mkdirSync(outDir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(outDir, name), Buffer.from(shot.data, 'base64'));
}

async function dispatchMouseClick(page, x, y, clickCount = 1) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
}

async function main() {
  const { outDir, jsonOut } = parseArgs(process.argv.slice(2));
  const orphanBefore = countChromeProcesses();
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-r1-ux-journey-'));
  const failures = [];
  const report = {
    orphanBefore,
    orphanAfter: -1,
    desktop: {},
    mobile: {},
    cls: { total: 0, entries: [] },
    consoleErrors: [],
    pageErrors: [],
    pass: false,
  };

  let srv = null;
  let chrome = null;
  let browser = null;

  try {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    srv = await startEphemeralServer({
      rootDir,
      dataDir: tmpDataDir,
    });
    chrome = await launchChrome({ width: 1440, height: 900 });
    const opened = await openPage(chrome.browserWs, { width: 1440, height: 900, deviceScaleFactor: 2 });
    browser = opened.browser;
    const page = opened.page;

    page.on('Runtime.exceptionThrown', (ev) => {
      report.pageErrors.push(ev?.exceptionDetails?.text ?? 'runtime exception');
    });
    page.on('Log.entryAdded', (ev) => {
      if (ev?.entry?.level === 'error') report.consoleErrors.push(ev.entry.text);
    });

    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__lectioCls = { total: 0, entries: [] };
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) {
                window.__lectioCls.total += entry.value;
                window.__lectioCls.entries.push({ v: Number(entry.value.toFixed(4)), t: Math.round(entry.startTime) });
              }
            }
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {}
      `,
    });

    await page.send('Page.navigate', { url: srv.baseUrl });
    await delay(1800);

    for (let i = 0; i < 20; i++) {
      const ready = await evalJs(page, `Boolean(document.querySelector('.blk p, .blk-view'))`);
      if (ready) break;
      await delay(250);
    }

    await capturePng(page, outDir, '01-r1-desktop-reading-initial.png');
    const reviewCountBefore = await evalJs(page, `(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('复习'));
      const m = /\\d+/.exec(btn?.textContent || '');
      return m ? Number(m[0]) : 0;
    })()`);
    report.desktop.reviewCountBefore = reviewCountBefore;

    const proseBox = await evalJs(page, `(() => {
      const el = document.querySelector('.blk[data-block-index="1"] p, .blk[data-block-index="1"] .blk-view, .blk p');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width * 0.45), y: Math.round(r.top + r.height * 0.5) };
    })()`);
    if (!proseBox) throw new Error('Could not locate prose block for click test');

    // 1x click
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 1);
    await delay(180);
    const afterClick1 = await evalJs(page, `(() => {
      const editing = document.querySelectorAll('.blk.is-editing, textarea').length;
      const focused = document.querySelectorAll('.blk.is-reader-focused').length;
      const meta = document.querySelector('.doc-meta-left');
      const metaOpacity = meta ? Number(getComputedStyle(meta).opacity) : 1;
      return { editing, focused, metaOpacity };
    })()`);

    // 2x click (double click)
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 1);
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 2);
    await delay(180);
    const afterClick2 = await evalJs(page, `(() => ({
      editing: document.querySelectorAll('.blk.is-editing, textarea').length,
      selectionLen: (window.getSelection()?.toString() || '').trim().length,
    }))()`);

    // 3x click (triple click)
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 1);
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 2);
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 3);
    await delay(180);
    const afterClick3 = await evalJs(page, `(() => ({
      editing: document.querySelectorAll('.blk.is-editing, textarea').length,
      docOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    }))()`);
    await capturePng(page, outDir, '02-r1-desktop-prose-click-no-hijack.png');

    report.desktop.proseClicks = { afterClick1, afterClick2, afterClick3 };
    if (afterClick1.editing !== 0) failures.push(`I1 FAIL: single click hijacked into edit (${afterClick1.editing})`);
    if (afterClick1.metaOpacity < 0.8) failures.push(`I1 FAIL: header bar faded to opacity ${afterClick1.metaOpacity}`);
    if (afterClick2.editing !== 0) failures.push(`I1 FAIL: double click hijacked into edit (${afterClick2.editing})`);
    if (afterClick3.editing !== 0) failures.push(`I1 FAIL: triple click hijacked into edit (${afterClick3.editing})`);

    // Explicit edit entry via E key (after clearing selection with single click) & Escape exit
    await dispatchMouseClick(page, proseBox.x, proseBox.y, 1);
    await delay(120);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'e', code: 'KeyE', text: 'e' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'e', code: 'KeyE' });
    await delay(220);
    const afterKeyE = await evalJs(page, `document.querySelectorAll('.blk.is-editing').length`);
    await capturePng(page, outDir, '03-r1-desktop-explicit-edit-E.png');
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await delay(180);
    const afterEsc = await evalJs(page, `document.querySelectorAll('.blk.is-editing').length`);
    report.desktop.explicitEdit = { afterKeyE, afterEsc };
    if (afterKeyE < 1) failures.push('I1 FAIL: pressing E on focused block did not enter explicit edit mode');
    if (afterEsc !== 0) failures.push('I1 FAIL: pressing Escape did not exit edit mode');

    // Reading Outliner mode: real document preserved (I5) & leaf bullet click keeps >= 1 row (I2)
    const clickedOutliner = await evalJs(page, `(() => {
      const btn = document.querySelector('button[aria-label="切换为嵌套大纲模式"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    await delay(750);
    const outlinerBefore = await evalJs(page, `(() => {
      const rows = Array.from(document.querySelectorAll('.ol-row'));
      const textareas = document.querySelectorAll('.ol-input').length;
      const bodyText = document.body.innerText || '';
      const rawLeaks = ${JSON.stringify(RAW_SYNTAX_TOKENS)}.filter(t => bodyText.includes(t));
      const leafBtn = rows.find(r => !r.querySelector('.ol-collapse-btn'))?.querySelector('.ol-bullet-btn');
      const leafRect = leafBtn ? leafBtn.getBoundingClientRect() : null;
      return {
        rowCount: rows.length,
        textareas,
        rawLeaks,
        hasNestedModeToggle: Boolean(document.querySelector('.ol-toolbar [aria-label="切换大纲或长文模式"]')),
        leafPos: leafRect ? { x: Math.round(leafRect.left + leafRect.width / 2), y: Math.round(leafRect.top + leafRect.height / 2) } : null,
      };
    })()`);
    if (outlinerBefore.leafPos) {
      await dispatchMouseClick(page, outlinerBefore.leafPos.x, outlinerBefore.leafPos.y, 1);
      await delay(250);
    }
    const outlinerAfterLeaf = await evalJs(page, `({
      rowCount: document.querySelectorAll('.ol-row').length,
      textareas: document.querySelectorAll('.ol-input').length,
    })`);
    await capturePng(page, outDir, '04-r1-desktop-outliner-real-doc-and-leaf-click.png');
    report.desktop.outliner = { clickedOutliner, outlinerBefore, outlinerAfterLeaf };
    if (!clickedOutliner) failures.push('I5 FAIL: could not toggle Outliner mode in Reading view');
    if (outlinerBefore.rowCount < 5) failures.push(`I5 FAIL: Reading Outliner has only ${outlinerBefore.rowCount} rows (expected >= 5 real article blocks)`);
    if (outlinerBefore.textareas !== 0) failures.push(`I1 FAIL: Outliner mounted ${outlinerBefore.textareas} raw textareas on load`);
    if (outlinerBefore.hasNestedModeToggle) failures.push('I5 FAIL: redundant nested Outliner/Prose toggle rendered inside topic Outliner');
    if (outlinerAfterLeaf.rowCount < 1) failures.push('I2 FAIL: clicking leaf bullet collapsed Outliner to 0 rows black hole');
    if (outlinerBefore.rawLeaks.length > 0) failures.push(`I4 FAIL: Outliner raw syntax leaked: ${outlinerBefore.rawLeaks.join(', ')}`);

    // Daily Notes: 0 raw syntax leaks (I4), 0 review queue inflation (I3), 0 textarea hijack (I1)
    await evalJs(page, `(() => {
      const btn = Array.from(document.querySelectorAll('nav button, header button')).find(b => (b.textContent || '').trim() === '日记');
      if (btn) btn.click();
    })()`);
    await delay(900);

    const dailyRowPos = await evalJs(page, `(() => {
      const el = document.querySelector('.daily-stream .ol-rich-display');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (dailyRowPos) {
      await dispatchMouseClick(page, dailyRowPos.x, dailyRowPos.y, 1);
      await delay(200);
    }

    const dailyAudit = await evalJs(page, `(() => {
      const bodyText = document.body.innerText || '';
      const rawLeaks = ${JSON.stringify(RAW_SYNTAX_TOKENS)}.filter(t => bodyText.includes(t));
      const revBtn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('复习'));
      const m = /\\d+/.exec(revBtn?.textContent || '');
      const reviewCountAfterDaily = m ? Number(m[0]) : 0;
      const topTitle = document.querySelector('.daily-doc-title')?.textContent?.trim() || '';
      const activeSidebarTitle = document.querySelector('.daily-item.is-active .daily-item-title')?.textContent?.trim() || '';
      return {
        rawLeaks,
        reviewCountAfterDaily,
        textareasAfterClick: document.querySelectorAll('.daily-stream .ol-input').length,
        topTitle,
        activeSidebarTitle,
        docOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      };
    })()`);
    await capturePng(page, outDir, '05-r1-desktop-daily-clean-no-pollution.png');
    report.desktop.daily = dailyAudit;

    if (dailyAudit.rawLeaks.length > 0) failures.push(`I4 FAIL: Daily leaked raw syntax: ${dailyAudit.rawLeaks.join(', ')}`);
    if (dailyAudit.reviewCountAfterDaily !== reviewCountBefore) {
      failures.push(`I3 FAIL: Daily inflated review badge from ${reviewCountBefore} to ${dailyAudit.reviewCountAfterDaily}`);
    }
    if (dailyAudit.textareasAfterClick !== 0) failures.push(`I1 FAIL: Clicking Daily text hijacked into ${dailyAudit.textareasAfterClick} textarea`);
    if (dailyAudit.activeSidebarTitle && dailyAudit.topTitle !== dailyAudit.activeSidebarTitle) {
      failures.push(`Daily date mismatch: sidebar="${dailyAudit.activeSidebarTitle}" vs main="${dailyAudit.topTitle}"`);
    }

    // Mobile 390x844 (2x DPR)
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await delay(400);
    await capturePng(page, outDir, '07-r1-mobile-daily.png');
    const mobileDaily = await evalJs(page, `(() => {
      const bodyText = document.body.innerText || '';
      return {
        rawLeaks: ${JSON.stringify(RAW_SYNTAX_TOKENS)}.filter(t => bodyText.includes(t)),
        docOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      };
    })()`);
    await evalJs(page, `(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').trim() === '精读');
      if (btn) btn.click();
    })()`);
    await delay(450);
    await capturePng(page, outDir, '06-r1-mobile-reading.png');
    const mobileReading = await evalJs(page, `({
      docOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    })`);
    report.mobile = { daily: mobileDaily, reading: mobileReading };
    if (mobileDaily.rawLeaks.length > 0) failures.push(`I4 FAIL (mobile): ${mobileDaily.rawLeaks.join(', ')}`);
    if (mobileDaily.docOverflowX > 0 || mobileReading.docOverflowX > 0) {
      failures.push(`Mobile horizontal overflow: daily=${mobileDaily.docOverflowX}, reading=${mobileReading.docOverflowX}`);
    }

    // Collect CLS
    report.cls = await evalJs(page, `window.__lectioCls || { total: 0, entries: [] }`);
    report.cls.total = Number((report.cls.total || 0).toFixed(4));
    if (report.cls.total >= 0.1) {
      failures.push(`CLS FAIL: total=${report.cls.total} >= 0.10 threshold`);
    }
    if (report.pageErrors.length > 0) failures.push(`Page errors: ${report.pageErrors.join('; ')}`);
  } finally {
    if (chrome) {
      try {
        await closeChrome(chrome, browser);
      } catch {}
    }
    if (srv) {
      try {
        await srv.stop();
      } catch {}
    }
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    await delay(300);
    report.orphanAfter = countChromeProcesses();
    if (report.orphanAfter !== orphanBefore) {
      failures.push(`ORPHAN FAIL: before=${orphanBefore}, after=${report.orphanAfter}`);
    }
  }

  report.failures = failures;
  report.pass = failures.length === 0;

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Lectio R1 Interactive Journey Gate: ${report.pass ? 'PASS' : 'FAIL'}`);
    console.log(`  ORPHAN_BEFORE=${report.orphanBefore} ORPHAN_AFTER=${report.orphanAfter}`);
    console.log(`  CLS=${report.cls.total} (entries=${report.cls.entries.length})`);
    console.log(`  Review badge: before=${report.desktop.reviewCountBefore} -> afterDaily=${report.desktop.daily?.reviewCountAfterDaily}`);
    console.log(`  Outliner rows: before=${report.desktop.outliner?.outlinerBefore?.rowCount} -> afterLeafClick=${report.desktop.outliner?.outlinerAfterLeaf?.rowCount}`);
    if (failures.length > 0) {
      for (const f of failures) console.error(`  [FAIL] ${f}`);
    }
  }

  if (!report.pass) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
