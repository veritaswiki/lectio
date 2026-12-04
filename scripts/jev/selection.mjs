/**
 * JEV 正文段落定位、文本选区与真实鼠标拖拽选词辅助。
 */
import { delay } from '../lib/cdp.mjs';

const TEXT_RANGE_HELPER = `
  const buildTextOffsets = (block) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    const nodes = [];
    let total = 0;
    while (node) {
      const len = (node.textContent || '').length;
      if (len) {
        nodes.push({ node, start: total, len });
        total += len;
      }
      node = walker.nextNode();
    }
    const at = (offset) => {
      for (const item of nodes) {
        if (offset <= item.start + item.len) {
          return { node: item.node, offset: Math.max(0, offset - item.start) };
        }
      }
      const last = nodes[nodes.length - 1];
      return { node: last.node, offset: last.len };
    };
    return { nodes, total, at };
  };
`;

/**
 * 滚动到第一个不少于 40 字的普通正文段并返回其 blockIndex。
 * @param {(expression: string) => Promise<unknown>} evaluate
 * @returns {Promise<number | null>}
 */
export async function scrollFirstProseBlockIntoCenter(evaluate) {
  return evaluate(`(() => {
    const block = [...document.querySelectorAll('.block')].find((el) => {
      if (el.classList.contains('section-heading') || el.classList.contains('is-wide')) return false;
      if (el.querySelector('.md-table, img, .md-fig-actions')) return false;
      return (el.textContent || '').replace(/\\s+/g, ' ').trim().length >= 40;
    });
    if (!block) return null;
    const canvas = document.querySelector('.canvas-wrap');
    if (canvas) {
      // 不用平滑 scrollIntoView，避免拖动或点击开始时滚动尚未停稳。
      canvas.scrollTop = Math.max(0, block.offsetTop - canvas.clientHeight / 2 + block.offsetHeight / 2);
    }
    return Number(block.dataset.blockIndex);
  })()`);
}

/**
 * 量取指定 block 内首个实词的屏幕中心点（供单击进入渲染态编辑）。
 * @param {(expression: string) => Promise<unknown>} evaluate
 * @param {number} blockIndex
 */
export async function locateEditablePointInBlock(evaluate, blockIndex) {
  return evaluate(`(() => {
    const block = document.querySelector('.block[data-block-index="${blockIndex}"]');
    if (!block) return null;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent || '';
      const start = text.search(/[^\\s•·\\-–—✦\\d]/);
      if (start >= 0 && text.slice(start).trim().length >= 6) {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, Math.min(text.length, start + 4));
        const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        if (rects.length) {
          const r = rects[0];
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
      }
      node = walker.nextNode();
    }
    return null;
  })()`);
}

/**
 * 在普通正文段内用真实鼠标拖拽选中一段文字，并等待浮动条 `.float-bar` 出现。
 * @param {{
 *   page: import('../lib/cdp.mjs').CdpClient;
 *   evaluate: (expression: string) => Promise<unknown>;
 *   waitUntil: (expression: string, label: string, timeoutMs?: number) => Promise<void>;
 * }} deps
 */
export async function selectTextInParagraph({ page, evaluate, waitUntil }) {
  const index = await scrollFirstProseBlockIntoCenter(evaluate);
  if (index === null) return null;
  await delay(250);

  const target = await evaluate(`(() => {
    ${TEXT_RANGE_HELPER}
    const block = document.querySelector('.block[data-block-index="${index}"]');
    if (!block) return null;
    const { nodes, total, at } = buildTextOffsets(block);
    if (total < 40) return null;
    const full = nodes.map((item) => item.node.textContent || '').join('');
    let start = 0;
    while (start < full.length && /[\\s•·\\-–—✦\\d]/.test(full[start])) start++;
    start = Math.min(start + 2, Math.max(0, total - 20));
    const end = Math.min(total, start + 16);
    const a = at(start);
    const b = at(end);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return null;
    const first = rects[0];
    const last = rects[rects.length - 1];
    return {
      index: Number(block.dataset.blockIndex),
      text: range.toString(),
      x1: first.left + 1,
      y1: first.top + first.height / 2,
      x2: last.right - 1,
      y2: last.top + last.height / 2,
      start,
      end,
    };
  })()`);
  if (!target) return null;

  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x1, y: target.y1 });
  await page.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: target.x1,
    y: target.y1,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= 4; i++) {
    const x = target.x1 + ((target.x2 - target.x1) * i) / 4;
    const y = target.y1 + ((target.y2 - target.y1) * i) / 4;
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'left',
      buttons: 1,
    });
    await delay(30);
  }
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: target.x2,
    y: target.y2,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await delay(260);

  const selected = await evaluate(`(window.getSelection()?.toString() || '').trim()`);
  if (!selected.includes(target.text.slice(0, 8))) {
    // 无头 Chrome 偶尔不会把跨行拖动识别成 selection；补等价选区并派发 mouseup 触发选区状态机。
    const fallback = await evaluate(`(() => {
      ${TEXT_RANGE_HELPER}
      const block = document.querySelector('.block[data-block-index="${target.index}"]');
      if (!block) return '';
      const { at } = buildTextOffsets(block);
      const a = at(${target.start});
      const b = at(${target.end});
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const host = block.closest('.read-row') || block;
      host.dispatchEvent(new MouseEvent('mouseup', {
        bubbles: true,
        clientX: ${target.x2},
        clientY: ${target.y2},
      }));
      return selection.toString();
    })()`);
    if (!fallback.trim()) {
      console.error(
        `选区失败：target=${JSON.stringify(target.text)} selected=${JSON.stringify(selected)} fallback=${JSON.stringify(fallback)}`,
      );
      return null;
    }
  }
  await waitUntil(`Boolean(document.querySelector('.float-bar'))`, '选区浮动条', 6000);
  return target;
}
