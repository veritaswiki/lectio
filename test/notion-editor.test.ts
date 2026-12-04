import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CARET_MARKER } from '../src/features/editor/caret.ts';
import {
  applyBlockType,
  calloutIcon,
  parseBlock,
  stripBlockPrefix,
  toggleTodoLineInMarkdown,
} from '../src/features/editor/markdown.ts';
import { serializeBlock } from '../src/features/editor/serialize.ts';
import { enableTsxStripHooks } from './helpers.ts';

enableTsxStripHooks();

const { BlockContent } = await import('../src/features/editor/BlockContent.tsx');
const { SLASH_COMMANDS, filterSlashCommands } = await import('../src/features/editor/SlashMenu.tsx');
const { buildWikiOptions } = await import('../src/features/editor/WikiSuggest.tsx');

if (typeof (globalThis as Record<string, unknown>).Node === 'undefined') {
  (globalThis as Record<string, unknown>).Node = {
    ELEMENT_NODE: 1,
    TEXT_NODE: 3,
  };
}

interface MiniNode {
  nodeType: 1 | 3;
  nodeValue: string | null;
  readonly textContent: string;
  tagName: string;
  attributes: Map<string, string>;
  dataset: Record<string, string>;
  classList: { contains: (cls: string) => boolean };
  childNodes: MiniNode[];
  readonly children: MiniNode[];
  getAttribute: (name: string) => string | null;
  querySelector: (selector: string) => MiniNode | null;
  querySelectorAll: (selector: string) => MiniNode[];
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function toCamelKey(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase());
}

function matchesSelector(node: MiniNode, selector: string): boolean {
  if (node.nodeType !== 1) return false;
  const sel = selector.trim();
  if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
  return node.tagName === sel.toUpperCase();
}

function makeElement(tagName: string, attrSource = ''): MiniNode {
  const attributes = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrSource)) !== null) {
    const key = m[1];
    const val = unescapeHtml(m[2] ?? '');
    attributes.set(key, val);
    if (key.startsWith('data-')) dataset[toCamelKey(key.slice(5))] = val;
  }
  const classes = new Set((attributes.get('class') ?? '').split(/\s+/).filter(Boolean));
  const childNodes: MiniNode[] = [];
  const collect = (node: MiniNode, selector: string, out: MiniNode[]): void => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        if (matchesSelector(child, selector)) out.push(child);
        collect(child, selector, out);
      }
    }
  };
  const self: MiniNode = {
    nodeType: 1,
    nodeValue: null,
    get textContent(): string {
      return childNodes.map((c) => c.textContent).join('');
    },
    tagName: tagName.toUpperCase(),
    attributes,
    dataset,
    classList: { contains: (cls: string) => classes.has(cls) },
    childNodes,
    get children() {
      return childNodes.filter((c) => c.nodeType === 1);
    },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    querySelector(selector: string): MiniNode | null {
      const hits: MiniNode[] = [];
      collect(self, selector, hits);
      return hits[0] ?? null;
    },
    querySelectorAll(selector: string): MiniNode[] {
      const hits: MiniNode[] = [];
      collect(self, selector, hits);
      return hits;
    },
  };
  return self;
}

function parseMiniDom(html: string): MiniNode {
  const root = makeElement('div');
  const stack: MiniNode[] = [root];
  const tokenRe = /<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)([^>]*?)(\/?)>|([^<]+)/g;
  const voidTags = new Set(['br', 'hr', 'img']);
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const parent = stack[stack.length - 1]!;
    if (m[1] !== undefined) {
      if (stack.length > 1) stack.pop();
    } else if (m[2] !== undefined) {
      const tag = m[2].toLowerCase();
      const el = makeElement(tag, m[3] ?? '');
      parent.childNodes.push(el);
      if (!m[4] && !voidTags.has(tag)) stack.push(el);
    } else if (m[5] !== undefined) {
      const text = unescapeHtml(m[5]);
      parent.childNodes.push({
        nodeType: 3,
        nodeValue: text,
        textContent: text,
        tagName: '',
        attributes: new Map(),
        dataset: {},
        classList: { contains: () => false },
        childNodes: [],
        children: [],
        getAttribute: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      });
    }
  }
  return root;
}

function renderAndRoundTrip(raw: string): { html: string; markdown: string } {
  const parsed = parseBlock(raw);
  const html = renderToStaticMarkup(createElement(BlockContent, { parsed }));
  const dom = parseMiniDom(html);
  return {
    html,
    markdown: serializeBlock(dom as unknown as HTMLElement, parsed.kind),
  };
}

describe('Symbiote 2.0 单 DOM 块编辑器：todo 待办清单与 callout 提示框', () => {
  it('解析单行与嵌套待办清单，同时不影响普通无序/有序列表', () => {
    const single = parseBlock('- [ ] 复习间隔曲线');
    assert.equal(single.kind, 'todo');
    assert.deepEqual(single.todoItems, [{ text: '复习间隔曲线', depth: 0, checked: false }]);

    const nested = parseBlock('- [ ] 父任务\n  - [x] 已完成子项\n    续行补充\n* [X] 第三项');
    assert.equal(nested.kind, 'todo');
    assert.deepEqual(nested.todoItems, [
      { text: '父任务', depth: 0, checked: false },
      { text: '已完成子项\n续行补充', depth: 1, checked: true },
      { text: '第三项', depth: 0, checked: true },
    ]);

    const ul = renderAndRoundTrip('- 普通无序项');
    assert.match(ul.html, /<ul><li>/);
    assert.equal(ul.markdown, '- 普通无序项');

    const ol = renderAndRoundTrip('3. 第三项\n4. 第四项');
    assert.match(ol.html, /<ol data-start="3">/);
    assert.equal(ol.markdown, '3. 第三项\n4. 第四项');
  });

  it('todo BlockContent 渲染与 serializeBlock 往返、勾选切换一致', () => {
    const md = '- [ ] 拆解 **概念** 与 {{c1::记忆槽}}\n  - [x] 关联 [[RWKV]]';
    const { html, markdown } = renderAndRoundTrip(md);
    assert.match(html, /class="blk-todo-item" data-depth="0" data-checked="0"/);
    assert.match(html, /class="blk-todo-item is-checked" data-depth="1" data-checked="1"/);
    assert.equal(markdown, md);

    const toggled = toggleTodoLineInMarkdown(md, 0);
    assert.equal(toggled, '- [x] 拆解 **概念** 与 {{c1::记忆槽}}\n  - [x] 关联 [[RWKV]]');
    assert.equal(
      toggleTodoLineInMarkdown(toggled, 1),
      '- [x] 拆解 **概念** 与 {{c1::记忆槽}}\n  - [ ] 关联 [[RWKV]]',
    );

    const withMarker = renderAndRoundTrip(`- [ ] 光标${CARET_MARKER}测试`);
    assert.ok(withMarker.html.includes(`光标${CARET_MARKER}测试`));
  });

  it('解析并往返序列化 NOTE / TIP / IMPORTANT / WARNING 提示框，保留普通 quote', () => {
    assert.equal(calloutIcon('note'), '✦');
    assert.equal(calloutIcon('tip'), '◈');
    assert.equal(calloutIcon('important'), '◉');
    assert.equal(calloutIcon('warning'), '▲');

    const noteMd = '> [!NOTE] 主动回忆优于被动重读';
    const note = parseBlock(noteMd);
    assert.equal(note.kind, 'callout');
    assert.equal(note.calloutTone, 'note');
    assert.equal(note.text, '主动回忆优于被动重读');
    const noteRound = renderAndRoundTrip(noteMd);
    assert.match(noteRound.html, /class="blk-callout tone-note" data-tone="note"/);
    assert.match(noteRound.html, /class="blk-callout-body"/);
    assert.equal(noteRound.markdown, noteMd);

    const tipMulti = '> [!TIP] 第一条启发\n> 第二条带 **强调**';
    const parsedTip = parseBlock(tipMulti);
    assert.equal(parsedTip.kind, 'callout');
    assert.equal(parsedTip.calloutTone, 'tip');
    assert.equal(parsedTip.text, '第一条启发\n第二条带 **强调**');
    assert.equal(renderAndRoundTrip(tipMulti).markdown, tipMulti);

    const warnInlineMulti = '> [!WARNING] 边界条件\n> 空输入不能触发拆段';
    const parsedWarn = parseBlock(warnInlineMulti);
    assert.equal(parsedWarn.kind, 'callout');
    assert.equal(parsedWarn.calloutTone, 'warning');
    assert.equal(renderAndRoundTrip(warnInlineMulti).markdown, warnInlineMulti);

    const imp = parseBlock('> [!IMPORTANT] 核心不变量');
    assert.equal(imp.kind, 'callout');
    assert.equal(imp.calloutTone, 'important');

    const plainQuote = parseBlock('> 普通引用保持 quote');
    assert.equal(plainQuote.kind, 'quote');
    assert.equal(plainQuote.calloutTone, undefined);
    assert.equal(renderAndRoundTrip('> 普通引用保持 quote').markdown, '> 普通引用保持 quote');
  });

  it('applyBlockType 与 stripBlockPrefix 支持在各块类型之间无损切换前缀', () => {
    const raw = '稳定性决定最佳复习间隔';
    const asH2 = applyBlockType(raw, '## ');
    assert.equal(asH2, '## 稳定性决定最佳复习间隔');
    const asTodo = applyBlockType(asH2, '- [ ] ');
    assert.equal(asTodo, '- [ ] 稳定性决定最佳复习间隔');
    const asCallout = applyBlockType(asTodo, '> [!NOTE] ');
    assert.equal(asCallout, '> [!NOTE] 稳定性决定最佳复习间隔');
    const asQuote = applyBlockType(asCallout, '> ');
    assert.equal(asQuote, '> 稳定性决定最佳复习间隔');
    assert.equal(stripBlockPrefix(asQuote), raw);
    assert.equal(applyBlockType(asQuote, ''), raw);
  });
});

describe('Symbiote 2.0 斜杠菜单 (SlashMenu) 与双链建议 (WikiSuggest)', () => {
  it('支持英文与中文过滤斜杠命令', () => {
    assert.ok(SLASH_COMMANDS.length >= 10);
    assert.equal(filterSlashCommands('/todo')[0]?.id, 'todo');
    assert.equal(filterSlashCommands('/待办')[0]?.id, 'todo');
    assert.equal(filterSlashCommands('/h2')[0]?.id, 'h2');
    assert.equal(filterSlashCommands('/cloze')[0]?.id, 'cloze');
    assert.equal(filterSlashCommands('/挖空')[0]?.id, 'cloze');
    assert.equal(filterSlashCommands('/split')[0]?.id, 'split-doc');
    assert.equal(filterSlashCommands('/拆分')[0]?.id, 'split-doc');
    assert.equal(filterSlashCommands('').length, SLASH_COMMANDS.length);
  });

  it('[[ 双链建议优先前缀匹配并支持新建双链条目', () => {
    const candidates = [
      { id: 't1', title: '渐进阅读工作流', kind: 'topic' as const },
      { id: 'n1', title: '工具演进与外部记忆', kind: 'note' as const },
    ];
    const hit = buildWikiOptions(candidates, '工具');
    assert.equal(hit[0]?.target, '工具演进与外部记忆');
    assert.equal(hit[0]?.badge, '笔记');

    const createOnly = buildWikiOptions(candidates, '新概念');
    assert.equal(createOnly.length, 1);
    assert.equal(createOnly[0]?.isCreate, true);
    assert.equal(createOnly[0]?.target, '新概念');

    const exactNoCreate = buildWikiOptions(candidates, '渐进阅读工作流');
    assert.equal(exactNoCreate.length, 1);
    assert.equal(exactNoCreate[0]?.isCreate, undefined);
  });
});
