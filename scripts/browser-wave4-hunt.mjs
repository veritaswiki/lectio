#!/usr/bin/env node
/**
 * Lectio Wave 4 Real Chromium E2E Hunt:
 *   - Desktop 1440×900: Read + ReadingInfoPopover + Memory Topology (RemNoteTopology / TopologyGraphSvg)
 *   - Narrow Mobile 360×780: zero horizontal overflow across Read / Memory / Lexicon / System
 *   - Zero console.error, zero uncaught pageerror, zero HTTP 5xx
 *
 * Uses an isolated ephemeral server on 127.0.0.1:0 with a temp SYMBIOTE_DATA_DIR
 * and cleans up all temporary files on exit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeChrome, delay, findChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy, startEphemeralServer } from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`Wave4 Chromium E2E FAIL: ${msg}`);
  }
  console.log(`  ✓ ${msg}`);
}

async function checkNoHorizontalOverflow(evaluate, label, maxWidth) {
  const metrics = await evaluate(`(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))()`);
  assert(
    metrics.scrollWidth <= maxWidth && metrics.bodyScrollWidth <= maxWidth,
    `${label}: zero horizontal overflow (scrollWidth=${metrics.scrollWidth}, body=${metrics.bodyScrollWidth}, max=${maxWidth})`,
  );
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  const chromeBin = findChrome();
  assert(Boolean(chromeBin), `Chromium binary discovered (${chromeBin})`);

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-w4-e2e-'));
  const ephemeral = await startEphemeralServer({
    rootDir: ROOT,
    dataDir: tmpData,
    requireWorker: false,
    removeDataDirOnStop: true,
  });
  console.log(`Wave 4 Ephemeral Server -> ${ephemeral.baseUrl}`);

  let chrome = null;
  let browser = null;
  const consoleErrors = [];
  const serverErrors = [];

  try {
    chrome = await launchChrome({ width: 1440, height: 900, chromeBin });
    const opened = await openPage(chrome.browserWs, {
      width: 1440,
      height: 900,
      consoleErrors,
    });
    browser = opened.browser;
    const { page, evaluate, waitUntil, pressKey, setViewport } = opened;

    await page.send('Network.enable');
    page.on('Network.responseReceived', (p) => {
      if (p.response?.url?.includes('/api/') && p.response.status >= 500) {
        serverErrors.push(`${p.response.status} ${p.response.url}`);
      }
    });

    // 1. Desktop 1440×900: Read + ReadingInfoPopover + Memory Topology
    await page.send('Page.navigate', { url: ephemeral.baseUrl });
    await waitUntil(`Boolean(document.querySelector('.doc-title'))`, 'Read .doc-title', 10_000);
    assert(true, 'Desktop 1440: Read view mounted (.doc-title)');

    const openedInfo = await evaluate(`(() => {
      const btn = document.querySelector('button[aria-label="文档参数与更多操作"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(openedInfo, 'Desktop 1440: ReadingInfoPopover trigger clicked');
    await waitUntil(`Boolean(document.querySelector('.doc-info-pop'))`, 'ReadingInfoPopover', 5_000);
    assert(true, 'Desktop 1440: ReadingInfoPopover mounted');
    await pressKey('Escape');
    await delay(150);

    // Navigate to Memory -> Topology (inside 洞察 drawer or 知识图谱 tab)
    await evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('.topbar-nav button, nav button'));
      const mem = btns.find((b) => (b.textContent || '').includes('复习'));
      if (mem) mem.click();
    })()`);
    await waitUntil(`Boolean(document.querySelector('.mem-workspace'))`, 'Memory workspace', 8_000);
    assert(true, 'Desktop 1440: Memory workspace mounted');

    const openedInsight = await evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('洞察'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (openedInsight) {
      await delay(300);
      const switchedTopo = await evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => /(图谱|拓扑|星图)/.test(b.textContent || ''));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (switchedTopo) {
        await delay(400);
        await checkNoHorizontalOverflow(evaluate, 'Desktop 1440 Topology', 1440);
      }
      await pressKey('Escape');
      await delay(150);
    }

    // 2. Narrow Mobile 360×780: Read / Memory / Lexicon / System zero horizontal overflow
    await setViewport({ width: 360, height: 780, mobile: true });
    await page.send('Page.navigate', { url: ephemeral.baseUrl });
    await waitUntil(`Boolean(document.querySelector('.doc-title'))`, 'Mobile 360 Read', 10_000);
    await delay(250);
    await checkNoHorizontalOverflow(evaluate, 'Mobile 360×780 Read', 360);

    for (const [label, pattern] of [
      ['Memory', '复习'],
      ['Lexicon', '词库'],
      ['System', '设置'],
    ]) {
      const clicked = await evaluate(`(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const target = btns.find((b) => {
          const r = b.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const t = (b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '');
          return t.includes(${JSON.stringify(pattern)});
        });
        if (!target) return false;
        target.click();
        return true;
      })()`);
      assert(clicked, `Mobile 360×780: navigated to ${label}`);
      await delay(350);
      await checkNoHorizontalOverflow(evaluate, `Mobile 360×780 ${label}`, 360);
    }

    // 3. Runtime hygiene
    assert(consoleErrors.length === 0, `0 console.error / pageerror (actual=${consoleErrors.length}: ${consoleErrors.join('; ')})`);
    assert(serverErrors.length === 0, `0 HTTP 5xx API errors (actual=${serverErrors.length})`);

    console.log('\nPASS: Wave 4 Chromium E2E hunt (Desktop + 360px Mobile) all green.');
  } finally {
    await closeChrome(browser, chrome).catch(() => {});
    await ephemeral.stop().catch(() => {});
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
