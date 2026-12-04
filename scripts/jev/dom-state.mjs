/**
 * JEV 场景的页面状态采集与真实浏览器交互原语。
 */
import fs from 'node:fs';
import path from 'node:path';
import { delay } from '../lib/cdp.mjs';
import { selectTextInParagraph as selectParagraphRange } from './selection.mjs';

/**
 * 创建页面状态与交互工具集。
 * @param {{
 *   baseUrl: string;
 *   outPath: string;
 *   page: import('../lib/cdp.mjs').CdpClient;
 *   evaluate: (expression: string) => Promise<unknown>;
 *   waitUntil: (expression: string, label: string, timeoutMs?: number) => Promise<void>;
 *   mouseClick: (x: number, y: number, clickCount?: number) => Promise<void>;
 *   pressKey: (key: string, code: string, modifiers?: number) => Promise<void>;
 *   cdpScreenshot: (file: string) => Promise<string>;
 *   report: { screenshots: string[] };
 * }} deps
 */
export function createJevDomState({
  baseUrl,
  outPath,
  page,
  evaluate,
  waitUntil,
  mouseClick,
  pressKey,
  cdpScreenshot,
  report,
}) {
  async function fetchJson(pathname) {
    const sep = pathname.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}${pathname}${sep}_=${Date.now()}`);
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload?.ok === false) {
      throw new Error(`HTTP ${res.status} ${pathname}: ${payload?.error || 'invalid JSON'}`);
    }
    return payload?.data !== undefined ? payload.data : payload;
  }

  async function screenshot(name) {
    const file = path.join(path.dirname(outPath), name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await cdpScreenshot(file);
    report.screenshots.push(file);
    return file;
  }

  async function elementRect(selector, text = null) {
    const finder =
      text === null
        ? 'nodes[0]'
        : `nodes.find((n) => (n.textContent || '').includes(${JSON.stringify(text)}))`;
    return evaluate(`(() => {
      const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = ${finder};
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        width: r.width,
        height: r.height,
        disabled: Boolean(el.disabled),
        text: (el.textContent || '').trim().slice(0, 120),
      };
    })()`);
  }

  async function clickSelector(selector, text = null) {
    const rect = await elementRect(selector, text);
    if (!rect || rect.disabled) return false;
    await mouseClick(rect.x, rect.y);
    return true;
  }

  async function clickText(selector, text) {
    return clickSelector(selector, text);
  }

  /**
   * 侧栏是按阶段折叠的工作流：叶子可能还藏在未展开的 stage 里。
   * 先用真实鼠标点可见叶子；找不到就先点开对应阶段，再点叶子。
   */
  async function clickLeaf(label, stageLabel) {
    const aim = () =>
      evaluate(`(() => {
        const leaf = [...document.querySelectorAll('.stage-leaf')].find(
          (n) => (n.textContent || '').includes(${JSON.stringify(label)}) && n.getClientRects().length > 0,
        );
        if (leaf) {
          const r = leaf.getBoundingClientRect();
          return { kind: 'leaf', x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        const stage = [...document.querySelectorAll('.stage-toggle')].find((n) =>
          (n.textContent || '').includes(${JSON.stringify(stageLabel)}),
        );
        if (!stage) return null;
        const r = stage.getBoundingClientRect();
        return { kind: 'stage', x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);

    let target = await aim();
    if (!target) return false;
    await mouseClick(target.x, target.y);
    if (target.kind === 'leaf') return true;

    await delay(260);
    target = await aim();
    if (!target || target.kind !== 'leaf') return false;
    await mouseClick(target.x, target.y);
    return true;
  }

  async function navigate(hash = '#read') {
    const loaded = page.waitFor('Page.loadEventFired', 25000);
    await page.send('Page.navigate', { url: `${baseUrl}/${hash}` });
    await loaded;
    await waitUntil(`Boolean(document.querySelector('.app') && document.querySelector('.main'))`, '应用骨架');
    await evaluate('document.fonts.ready.then(() => true)').catch(() => {});
  }

  async function counts() {
    const snap = await fetchJson('/api/snapshot?include_bodies=0&include_cards=0');
    return {
      extracts: Number(snap.telemetry?.total_extracts_count || 0),
      cards: Number(snap.telemetry?.total_cards_count || 0),
      reviews: Number(snap.telemetry?.today_reviews_completed || 0),
      topics: Number(snap.telemetry?.total_topics_count || 0),
      due_topics: Number(snap.telemetry?.due_topics_count || 0),
      urgent: Number(snap.stream?.urgent_count || 0),
      unseen: Number(snap.stream?.unseen_count || 0),
      stable: Number(snap.stream?.stable_count || 0),
    };
  }

  async function activeTopicId() {
    return evaluate(`document.querySelector('.tree-row.active')?.dataset.id || null`);
  }

  async function openToolOne() {
    await evaluate(`location.hash = '#read'`);
    await waitUntil(`document.querySelectorAll('.tree-row').length >= 5`, '文档树');
    const title = await evaluate(`document.querySelector('.doc-title')?.textContent?.trim() || ''`);
    if (title.includes('工具一')) {
      await waitUntil(`document.querySelectorAll('.block').length >= 20`, '工具一正文');
      return true;
    }

    let clicked = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((el) =>
        (el.textContent || '').includes('工具一'),
      );
      if (!row) return false;
      row.click();
      return true;
    })()`);

    if (!clicked) {
      await pressKey('k', 'KeyK', 4);
      await waitUntil(`Boolean(document.querySelector('.palette input'))`, '命令面板');
      await page.send('Input.insertText', { text: '工具一' });
      await waitUntil(
        `[...document.querySelectorAll('.palette-item')].some((el) => (el.textContent || '').includes('工具一'))`,
        '命令面板搜索工具一',
      );
      clicked = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.palette-item')].find((el) =>
          (el.textContent || '').includes('工具一'),
        );
        if (!item) return false;
        item.click();
        return true;
      })()`);
    }

    if (!clicked) return false;
    await waitUntil(`(document.querySelector('.doc-title')?.textContent || '').includes('工具一')`, '工具一标题');
    await waitUntil(`document.querySelectorAll('.block').length >= 20`, '工具一正文');
    return true;
  }

  async function ensureRead() {
    const view = await evaluate(`document.querySelector('.main')?.dataset.view || ''`);
    if (view !== 'read') {
      await clickLeaf('渐进阅读', '阅读');
      await waitUntil(`document.querySelector('.main')?.dataset.view === 'read'`, '阅读视图');
    }
    return openToolOne();
  }

  async function collectState() {
    const dom = await evaluate(`(() => {
      const canvas = document.querySelector('.canvas-wrap');
      const scrollTop = canvas?.scrollTop || 0;
      const max = Math.max(1, (canvas?.scrollHeight || 0) - (canvas?.clientHeight || 0));
      return {
        view: document.querySelector('.main')?.dataset.view || '',
        title: document.querySelector('.doc-title')?.textContent?.trim() || '',
        topic_id: document.querySelector('.tree-row.active')?.dataset.id || null,
        blocks: document.querySelectorAll('.block').length,
        scroll_pct: Math.round((scrollTop / max) * 100),
        scroll_top: Math.round(scrollTop),
        outline_open: Boolean(document.querySelector('.outline-pane')),
        outline_items: document.querySelectorAll('.outline-item').length,
        active_outline: document.querySelector('.outline-item.active .outline-title')?.textContent?.trim() || '',
        editing: Boolean(document.querySelector('.block-textarea, .block-rich-editor')),
        selected: (window.getSelection()?.toString() || '').trim().slice(0, 100),
        margin_open: Boolean(document.querySelector('.margin')),
        error_banner: document.querySelectorAll('.error-banner, .empty-error').length,
        overflow: Math.max(
          document.documentElement.scrollWidth - window.innerWidth,
          document.body.scrollWidth - window.innerWidth,
        ),
      };
    })()`);
    return { ...dom, counts: await counts() };
  }

  return {
    page,
    evaluate,
    waitUntil,
    mouseClick,
    pressKey,
    fetchJson,
    screenshot,
    elementRect,
    clickSelector,
    clickText,
    clickLeaf,
    navigate,
    counts,
    activeTopicId,
    openToolOne,
    ensureRead,
    collectState,
    selectTextInParagraph: () => selectParagraphRange({ page, evaluate, waitUntil }),
  };
}
