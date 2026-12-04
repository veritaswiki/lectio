/**
 * JEV 场景可执行动作实现（只读浏览 + 实验台写操作）。
 */
import { delay } from '../lib/cdp.mjs';
import { locateEditablePointInBlock, scrollFirstProseBlockIntoCenter } from './selection.mjs';

const VIEW_ROTATION = [
  { id: 'read', label: '渐进阅读', stage: '阅读' },
  { id: 'review', label: '记忆流', stage: '记忆' },
  { id: 'cards', label: '卡片库', stage: '记忆' },
  { id: 'language', label: '语言学习', stage: '语言' },
  { id: 'notes', label: '原子笔记', stage: '笔记' },
  { id: 'docs', label: '资料', stage: '阅读' },
  { id: 'engine', label: '引擎与体检', stage: '系统' },
  { id: 'settings', label: '设置', stage: '系统' },
];

/**
 * 创建动作执行器。
 * @param {ReturnType<import('./dom-state.mjs').createJevDomState>} dom
 */
export function createJevActions(dom) {
  const { page, evaluate, waitUntil, mouseClick, pressKey, fetchJson } = dom;
  const { clickSelector, clickText, clickLeaf, counts, activeTopicId, openToolOne, ensureRead, selectTextInParagraph } = dom;

  async function pollCountsUntil(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let latest = await counts();
    while (Date.now() < deadline) {
      if (predicate(latest)) break;
      await delay(220);
      latest = await counts();
    }
    return latest;
  }

  async function actionReadMore(state) {
    if (state.view !== 'read') {
      await clickLeaf('渐进阅读', '阅读');
      await waitUntil(`document.querySelector('.main')?.dataset.view === 'read'`, '阅读视图');
    }
    await openToolOne();
    const canvas = await evaluate(`(() => {
      const el = document.querySelector('.canvas-wrap');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 420), before: el.scrollTop };
    })()`);
    if (!canvas) return { ok: false, reason: '找不到阅读滚动容器' };
    const wheel = async (deltaY) => {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: canvas.x,
        y: canvas.y,
        deltaX: 0,
        deltaY,
      });
      await delay(650);
      return evaluate(`document.querySelector('.canvas-wrap')?.scrollTop || 0`);
    };
    let after = await wheel(620);
    let direction = 'down';
    if (after <= canvas.before + 4) {
      after = await wheel(-900);
      direction = 'up';
    }
    return { ok: Math.abs(after - canvas.before) > 4, before: canvas.before, after, direction };
  }

  async function actionOpenOutline() {
    await ensureRead();
    if (await evaluate(`Boolean(document.querySelector('.outline-pane'))`)) {
      await clickSelector('.outline-close');
      await waitUntil(`!document.querySelector('.outline-pane')`, '收起章节目录', 4000);
    }
    await clickSelector('.outline-toggle');
    await waitUntil(`Boolean(document.querySelector('.outline-pane'))`, '展开章节目录', 4000);
    return { ok: true, toggled: true };
  }

  async function actionJumpSection() {
    await ensureRead();
    if (!(await evaluate(`Boolean(document.querySelector('.outline-pane'))`))) {
      await clickSelector('.outline-toggle');
      await waitUntil(`Boolean(document.querySelector('.outline-pane'))`, '展开章节目录', 4000);
    }
    const target = await evaluate(`(() => {
      const items = [...document.querySelectorAll('.outline-item')];
      if (items.length < 2) return null;
      const active = items.findIndex((el) => el.classList.contains('active'));
      const index = active >= 0 && active < items.length - 1 ? active + 1 : 0;
      const el = items[index];
      const r = el.getBoundingClientRect();
      return {
        index,
        title: el.querySelector('.outline-title')?.textContent?.trim() || '',
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        before: document.querySelector('.canvas-wrap')?.scrollTop || 0,
      };
    })()`);
    if (!target) return { ok: false, reason: '目录少于两项' };
    await mouseClick(target.x, target.y);
    await delay(900);
    const after = await evaluate(`(() => ({
      scroll: document.querySelector('.canvas-wrap')?.scrollTop || 0,
      active: document.querySelector('.outline-item.active .outline-title')?.textContent?.trim() || '',
    }))()`);
    return {
      ok: Math.abs(after.scroll - target.before) > 4 || after.active !== '',
      target: target.title,
      active: after.active,
      before: target.before,
      after: after.scroll,
    };
  }

  async function actionSearch() {
    const beforeTitle = await evaluate(`document.querySelector('.doc-title')?.textContent?.trim() || ''`);
    await pressKey('k', 'KeyK', 4);
    await waitUntil(`Boolean(document.querySelector('.palette input'))`, '命令面板', 6000);
    await page.send('Input.insertText', { text: '防御机制' });
    await waitUntil(
      `[...document.querySelectorAll('.palette-item')].some((el) => (el.textContent || '').includes('防御机制'))`,
      '搜索结果',
      8000,
    );
    const before = await evaluate(`document.querySelector('.main')?.dataset.view`);
    const clicked = await evaluate(`(() => {
      const items = [...document.querySelectorAll('.palette-item')];
      const item =
        items.find((el) => {
          const title = el.querySelector('.tit')?.textContent || '';
          return title.includes('防御机制') && !title.includes('工具一');
        }) ||
        items.find((el) => (el.textContent || '').includes('防御机制'));
      if (!item) return false;
      item.click();
      return true;
    })()`);
    await waitUntil(
      `(document.querySelector('.doc-title')?.textContent || '').includes('防御机制')`,
      '搜索命中文档',
      6000,
    ).catch(() => {});
    const after = await evaluate(`(() => ({
      palette: Boolean(document.querySelector('.palette')),
      title: document.querySelector('.doc-title')?.textContent?.trim() || '',
      view: document.querySelector('.main')?.dataset.view || '',
    }))()`);
    return {
      ok: clicked && !after.palette && after.view === 'read' && after.title.includes('防御机制'),
      before_view: before,
      before_title: beforeTitle,
      ...after,
    };
  }

  async function actionSwitchView() {
    const current = await evaluate(`document.querySelector('.main')?.dataset.view || ''`);
    const currentIndex = VIEW_ROTATION.findIndex((entry) => entry.id === current);
    const next = VIEW_ROTATION[(currentIndex + 1) % VIEW_ROTATION.length] || VIEW_ROTATION[0];
    const clicked = await clickLeaf(next.label, next.stage);
    await waitUntil(
      `document.querySelector('.main')?.dataset.view === ${JSON.stringify(next.id)}`,
      `切换到 ${next.id}`,
      6000,
    ).catch(() => false);
    const state = await evaluate(`(() => ({
      view: document.querySelector('.main')?.dataset.view || '',
      errorBanner: document.querySelectorAll('.error-banner, .empty-error').length,
      overflow: Math.max(
        document.documentElement.scrollWidth - window.innerWidth,
        document.body.scrollWidth - window.innerWidth,
      ),
    }))()`);
    return {
      ok: clicked && state.view === next.id && state.errorBanner === 0 && state.overflow <= 1,
      from: current,
      to: next.id,
      ...state,
    };
  }

  async function actionEditAndSave() {
    await ensureRead();
    const before = await fetchJson(`/api/topics/${await activeTopicId()}`);
    const blockIndex = await scrollFirstProseBlockIntoCenter(evaluate);
    if (blockIndex === null) return { ok: false, reason: '找不到可编辑段落' };
    await delay(600);
    const rect = await locateEditablePointInBlock(evaluate, blockIndex);
    if (!rect) return { ok: false, reason: '段落已消失' };
    await mouseClick(rect.x, rect.y);
    await waitUntil(
      `Boolean(document.querySelector('.block-rich-editor[contenteditable="true"]'))`,
      '单击进入编辑',
      5000,
    );
    const focused = await evaluate(
      `document.activeElement === document.querySelector('.block-rich-editor[contenteditable="true"]')`,
    );
    await page.send('Input.insertText', { text: '［JEV］' });
    await delay(900);
    await pressKey('Escape', 'Escape', 0);
    await delay(1300);
    const after = await fetchJson(`/api/topics/${before.id}`);
    const persisted = after.body.includes('［JEV］') && after.body.length > before.body.length;
    return {
      ok: focused && persisted,
      focused,
      before_length: before.body.length,
      after_length: after.body.length,
      marker: '［JEV］',
      topic_id: before.id,
    };
  }

  async function actionExtract() {
    await ensureRead();
    const before = await counts();
    const target = await selectTextInParagraph();
    if (!target) return { ok: false, reason: '无法选中正文' };
    if (!(await clickText('.float-bar button', '摘录'))) {
      return { ok: false, reason: '浮动条没有摘录按钮' };
    }
    const after = await pollCountsUntil((c) => c.extracts > before.extracts, 7000);
    let marginOpen = await evaluate(`Boolean(document.querySelector('.margin'))`);
    if (!marginOpen) {
      try {
        await waitUntil(`Boolean(document.querySelector('.margin'))`, '摘录栏自动打开', 2500);
        marginOpen = true;
      } catch {
        marginOpen = false;
      }
    }
    return {
      ok: after.extracts > before.extracts && marginOpen,
      selected: target.text,
      before_extracts: before.extracts,
      after_extracts: after.extracts,
      margin_open: marginOpen,
    };
  }

  async function actionCloze() {
    await ensureRead();
    const before = await counts();
    const target = await selectTextInParagraph();
    if (!target) return { ok: false, reason: '无法选中正文' };
    if (!(await clickText('.float-bar button', '挖空'))) {
      return { ok: false, reason: '浮动条没有挖空按钮' };
    }
    let autoOpened = false;
    try {
      await waitUntil(
        `Boolean(document.querySelector('.area-in[aria-label="挖空卡内容"]'))`,
        '挖空编辑器自动出现',
        3000,
      );
      autoOpened = true;
    } catch {
      autoOpened = false;
    }
    let editor = await evaluate(`Boolean(document.querySelector('.area-in[aria-label="挖空卡内容"]'))`);
    let openedMargin = false;
    if (!editor) {
      const openBtn = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find((el) =>
          (el.getAttribute('title') || '').includes('打开摘录与边注'),
        );
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (openBtn) {
        await delay(500);
        openedMargin = true;
        editor = await evaluate(`Boolean(document.querySelector('.area-in[aria-label="挖空卡内容"]'))`);
      }
    }
    if (!editor) {
      return {
        ok: false,
        reason: '点挖空后没有出现挖空编辑框',
        selected: target.text,
        margin_open: await evaluate(`Boolean(document.querySelector('.margin'))`),
      };
    }
    if (!(await clickText('.margin .ex-row button', '生成挖空卡'))) {
      return { ok: false, reason: '找不到生成挖空卡按钮' };
    }
    const after = await pollCountsUntil((c) => c.cards > before.cards, 8000);
    return {
      ok: after.cards > before.cards && autoOpened,
      selected: target.text,
      before_cards: before.cards,
      after_cards: after.cards,
      auto_opened: autoOpened,
      needed_manual_margin_open: openedMargin,
    };
  }

  async function actionReview() {
    if (!(await clickLeaf('记忆流', '记忆'))) return { ok: false, reason: '找不到复习导航' };
    await waitUntil(`document.querySelector('.main')?.dataset.view === 'review'`, '复习视图');
    await waitUntil(`Boolean(document.querySelector('.review-frame'))`, '复习框架');
    if (await evaluate(`Boolean(document.querySelector('.review-frame .empty'))`)) {
      return { ok: false, reason: '复习流已排空' };
    }
    const before = await counts();
    if (!(await clickText('.review-frame button', '揭示答案'))) {
      return { ok: false, reason: '找不到揭示答案按钮' };
    }
    await waitUntil(`document.querySelectorAll('.rate').length >= 4`, '评分按钮', 6000);
    const card = await evaluate(
      `document.querySelector('.card-face .card-text')?.textContent?.trim().slice(0, 100) || ''`,
    );
    if (!(await clickSelector('.rate[data-r="3"]'))) return { ok: false, reason: '评分按钮不可点' };
    await delay(1400);
    const after = await counts();
    return {
      ok: after.reviews > before.reviews,
      card,
      before_reviews: before.reviews,
      after_reviews: after.reviews,
    };
  }

  const handlers = {
    read_more: actionReadMore,
    open_outline: () => actionOpenOutline(),
    jump_section: () => actionJumpSection(),
    search: () => actionSearch(),
    switch_view: () => actionSwitchView(),
    edit_and_save: () => actionEditAndSave(),
    extract: () => actionExtract(),
    cloze: () => actionCloze(),
    review: () => actionReview(),
    finish: async () => ({ ok: true, finished: true }),
  };

  async function executeAction(action, state) {
    const fn = handlers[action];
    return fn ? fn(state) : { ok: false, reason: `未实现动作 ${action}` };
  }

  return { executeAction };
}
