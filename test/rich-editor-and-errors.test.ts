import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AppError,
  assertNonEmptyString,
  assertReviewRating,
  assertSchedulerMode,
  EngineError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
} from '../server/errors.ts';
import { CARET_MARKER } from '../src/features/editor/caret.ts';
import { parseBlock } from '../src/features/editor/markdown.ts';
import { serializeBlock } from '../src/features/editor/serialize.ts';
import { enableTsxStripHooks } from './helpers.ts';

enableTsxStripHooks();

const { BlockContent, InlineContent } = await import('../src/features/editor/BlockContent.tsx');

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

function renderBlock(raw: string): { kind: ReturnType<typeof parseBlock>['kind']; html: string; roundTrip: string } {
  const parsed = parseBlock(raw);
  const html = renderToStaticMarkup(createElement(BlockContent, { parsed }));
  const roundTrip = serializeBlock(parseMiniDom(html) as unknown as HTMLElement, parsed.kind);
  return { kind: parsed.kind, html, roundTrip };
}

describe('Symbiote 2.0 单 DOM BlockContent 渲染与 serializeBlock 序列化', () => {
  it('段落、粗体/斜体/行内代码、挖空与双链正确渲染并无损往返', () => {
    const paraMd = '记忆需要 **检索**、*间隔* 与 `R(t)` 反馈。';
    const para = renderBlock(paraMd);
    assert.equal(para.kind, 'p');
    assert.match(para.html, /<p>.*<strong>检索<\/strong>.*<em>间隔<\/em>.*<code>R\(t\)<\/code>.*<\/p>/);
    assert.equal(para.roundTrip, paraMd);

    const inlineHtml = renderToStaticMarkup(
      createElement(InlineContent, { text: '测试 {{稳定性::S}} 与 [[RWKV|记忆流]]' }),
    );
    assert.match(
      inlineHtml,
      /<span class="cloze-mark" data-cloze="1" data-hint="S" title="提示: S">稳定性<\/span>/,
    );
    assert.match(
      inlineHtml,
      /<span class="wiki-mark" data-wiki="RWKV" data-label="记忆流"/,
    );
    assert.equal(
      renderBlock('测试 {{c1::稳定性::S}} 与 [[RWKV|记忆流]]').roundTrip,
      '测试 {{c1::稳定性::S}} 与 [[RWKV|记忆流]]',
    );
  });

  it('无序与有序嵌套列表往返序列化保持缩进与起始序号', () => {
    const ulMd = '- 父项\n  - 子项';
    const ul = renderBlock(ulMd);
    assert.equal(ul.kind, 'ul');
    assert.match(ul.html, /<ul><li>.*<ul><li>/);
    assert.equal(ul.roundTrip, ulMd);

    const olMd = '3. 第三条\n4. 第四条';
    const ol = renderBlock(olMd);
    assert.equal(ol.kind, 'ol');
    assert.match(ol.html, /<ol data-start="3">/);
    assert.equal(ol.roundTrip, olMd);
  });

  it('GFM 表格保留列对齐属性、单元格行内格式并往返一致', () => {
    const tableMd = [
      '| 概念 | 权重 | 说明 |',
      '| :--- | :---: | ---: |',
      '| 稳定性 | **0.9** | `S` |',
    ].join('\n');
    const table = renderBlock(tableMd);
    assert.equal(table.kind, 'table');
    assert.match(table.html, /<th data-align="left" class="align-left">.*概念.*<\/th>/);
    assert.match(table.html, /<th data-align="center" class="align-center">.*权重.*<\/th>/);
    assert.match(table.html, /<th data-align="right" class="align-right">.*说明.*<\/th>/);
    assert.match(table.html, /<strong>0\.9<\/strong>/);
    assert.match(table.html, /<code>S<\/code>/);
    assert.equal(table.roundTrip, tableMd);
  });

  it('独立图片块区分合法哈希资产路径与损坏路径', () => {
    const validHash = `${'a'.repeat(64)}.png`;
    const okImg = renderBlock(`![脑图示意](assets/${validHash})`);
    assert.equal(okImg.kind, 'image');
    assert.match(okImg.html, new RegExp(`src="/api/assets/${validHash}"`));
    assert.match(okImg.html, new RegExp(`data-src="assets/${validHash}"`));
    assert.match(okImg.html, /<figcaption>脑图示意<\/figcaption>/);
    assert.equal(okImg.roundTrip, `![脑图示意](assets/${validHash})`);

    const brokenImg = renderBlock('![危险](javascript:void)');
    assert.equal(brokenImg.kind, 'image');
    assert.match(brokenImg.html, /class="img-missing"/);
    assert.ok(!brokenImg.html.includes('<img'), '非法协议图片不能渲染成 <img>');

    const nonHashAsset = renderBlock('![损坏](assets/not-a-hash.png)');
    assert.equal(nonHashAsset.kind, 'image');
    assert.match(nonHashAsset.html, /class="img-missing"/);
  });

  it('代码块、分割线、标题与 CARET_MARKER 零宽标记无损保留', () => {
    assert.equal(CARET_MARKER, '\uFEFF');

    assert.equal(renderBlock('## 二级标题').roundTrip, '## 二级标题');
    assert.equal(renderBlock('---').roundTrip, '---');
    assert.equal(renderBlock('```ts\nconst x = 1;\n```').roundTrip, '```ts\nconst x = 1;\n```');

    const inParagraph = renderBlock(`前半句${CARET_MARKER}后半句`);
    assert.ok(inParagraph.html.includes(`前半句${CARET_MARKER}后半句`));
    assert.equal(inParagraph.roundTrip, `前半句${CARET_MARKER}后半句`);

    const inStrong = renderBlock(`这是 **粗${CARET_MARKER}体** 文本`);
    assert.match(inStrong.html, new RegExp(`<strong>粗${CARET_MARKER}体</strong>`));
  });
});

describe('server/errors 错误分级与参数守卫', () => {
  it('五类领域异常分别携带对应 HTTP 状态码与默认/自定义错误码', () => {
    const cases = [
      { err: new ValidationError('参数非法'), status: 400, code: 'VALIDATION_ERROR', name: 'ValidationError' },
      { err: new ForbiddenError('禁止访问'), status: 403, code: 'FORBIDDEN', name: 'ForbiddenError' },
      { err: new NotFoundError('未找到资源'), status: 404, code: 'NOT_FOUND', name: 'NotFoundError' },
      { err: new PayloadTooLargeError('超出上限'), status: 413, code: 'PAYLOAD_TOO_LARGE', name: 'PayloadTooLargeError' },
      { err: new EngineError('侧车离线'), status: 503, code: 'ENGINE_ERROR', name: 'EngineError' },
    ];
    for (const c of cases) {
      assert.ok(c.err instanceof Error);
      assert.ok(c.err instanceof AppError);
      assert.equal(c.err.status, c.status);
      assert.equal(c.err.code, c.code);
      assert.equal(c.err.name, c.name);
    }

    const custom = new ValidationError('自定义码', 'INVALID_FIELD');
    assert.equal(custom.status, 400);
    assert.equal(custom.code, 'INVALID_FIELD');
  });

  it('assertSchedulerMode 放行四套合法模式，其余抛 ValidationError (400)', () => {
    for (const mode of ['rwkv-v1-5k', 'rwkv-v1-100', 'rwkv-v5o', 'fsrs-6'] as const) {
      assert.equal(assertSchedulerMode(mode), mode);
    }
    for (const bad of ['', 'anki-sm2', 'rwkv-v99', null, undefined, 42]) {
      assert.throws(
        () => assertSchedulerMode(bad),
        (err: unknown) => err instanceof ValidationError && err.status === 400,
      );
    }
  });

  it('assertReviewRating 仅接受 1..4 评分，越界或非数字抛 ValidationError (400)', () => {
    assert.equal(assertReviewRating(1), 1);
    assert.equal(assertReviewRating(2), 2);
    assert.equal(assertReviewRating(3), 3);
    assert.equal(assertReviewRating(4), 4);
    assert.equal(assertReviewRating('3'), 3);

    for (const bad of [0, 5, -1, 2.5, Number.NaN, 'again', null, undefined, {}]) {
      assert.throws(
        () => assertReviewRating(bad),
        (err: unknown) => err instanceof ValidationError && err.status === 400,
      );
    }
  });

  it('assertNonEmptyString 裁剪空白并对空串/非字符串抛 ValidationError', () => {
    assert.equal(assertNonEmptyString('  标题  ', '标题'), '标题');
    for (const bad of ['', '   ', null, undefined, 123]) {
      assert.throws(
        () => assertNonEmptyString(bad, '标题'),
        (err: unknown) => err instanceof ValidationError && err.status === 400,
      );
    }
  });
});
