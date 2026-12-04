import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  atBlockEnd,
  atBlockStart,
  caretOffset,
  insertAfter,
  joinBody,
  mergeWithNext,
  mergeWithPrevious,
  moveBlockTo,
  setBlock,
  splitBlockAt,
  splitBody,
} from '../shared/blocks.ts';
import {
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../src/features/editor/useBlockHistory.ts';
import { applyBlockType, parseBlock, stripBlockPrefix } from '../src/features/editor/markdown.ts';

describe('块级 Markdown 解析', () => {
  it('认标题 1-3 级，且保留多行内容', () => {
    assert.deepEqual(parseBlock('# 记忆'), { kind: 'h1', text: '记忆', start: null, lang: null });
    assert.equal(parseBlock('## 稳定性').kind, 'h2');
    assert.equal(parseBlock('### 细节').kind, 'h3');
    const multi = parseBlock('## 标题\n第二行');
    assert.equal(multi.text, '标题\n第二行', '标题行之后的正文不能丢');
  });

  it('认列表并剥离标记', () => {
    assert.equal(parseBlock('- 第一条').kind, 'ul');
    assert.equal(parseBlock('- 第一条').text, '第一条');
    const ol = parseBlock('3. 第三条');
    assert.equal(ol.kind, 'ol');
    assert.equal(ol.start, 3, '有序列表要记住起始序号');
    assert.equal(ol.text, '第三条');
  });

  it('认引用、分隔线、代码围栏', () => {
    assert.equal(parseBlock('> 引用一句').kind, 'quote');
    assert.equal(parseBlock('> 引用一句').text, '引用一句');
    assert.equal(parseBlock('---').kind, 'hr');
    const code = parseBlock('```js\nconst a = 1;\n```');
    assert.equal(code.kind, 'code');
    assert.equal(code.lang, 'js');
    assert.equal(code.text, 'const a = 1;', '围栏本身不进正文');
  });

  it('代码围栏里的 # 不当标题', () => {
    const code = parseBlock('```\n# 这是注释不是标题\n```');
    assert.equal(code.kind, 'code');
    assert.ok(code.text.includes('# 这是注释不是标题'));
  });

  it('普通段落原样返回，且支持块前缀切换', () => {
    const p = parseBlock('就是一句话。');
    assert.equal(p.kind, 'p');
    assert.equal(p.text, '就是一句话。');
    assert.equal(stripBlockPrefix('## 标题'), '标题');
    assert.equal(stripBlockPrefix('普通段落'), '普通段落');
    assert.equal(stripBlockPrefix('> 第一行\n> 第二行'), '第一行\n第二行');
    assert.equal(applyBlockType('## 旧标题', '### '), '### 旧标题');
    assert.equal(applyBlockType('第一行\n第二行', '> '), '> 第一行\n> 第二行');
  });

  it('认 GFM 表格，并保留对齐与单元格原文', () => {
    const table = parseBlock(
      ['| 类 | 含义 | 用法 |', '|:---|:---:|---:|', '| 行为 | 可观察 | **可验证** |', '| 想法 | 叙事 | 作线索 |'].join(
        '\n',
      ),
    );
    assert.equal(table.kind, 'table');
    assert.deepEqual(table.table?.headers, ['类', '含义', '用法']);
    assert.deepEqual(table.table?.align, ['left', 'center', 'right']);
    assert.deepEqual(table.table?.rows[0], ['行为', '可观察', '**可验证**']);
    assert.equal(table.table?.rows.length, 2);
  });

  it('缺分隔行或分隔行列数不匹配时不当表格', () => {
    assert.equal(parseBlock('| 甲 | 乙 |\n| 丙 | 丁 |').kind, 'p');
    assert.equal(parseBlock('| 甲 | 乙 |\n|---|').kind, 'p');
  });

  it('列表保留嵌套层级、原始序号与续行', () => {
    const list = parseBlock('- 父项\n  - 子项\n    续行\n- 第二项');
    assert.equal(list.kind, 'ul');
    assert.deepEqual(
      list.listItems?.map((i) => ({ text: i.text, depth: i.depth, marker: i.marker })),
      [
        { text: '父项', depth: 0, marker: '•' },
        { text: '子项\n续行', depth: 1, marker: '•' },
        { text: '第二项', depth: 0, marker: '•' },
      ],
    );
    const ordered = parseBlock('3. 第三\n4. 第四');
    assert.equal(ordered.kind, 'ol');
    assert.equal(ordered.start, 3);
    assert.deepEqual(ordered.listItems?.map((i) => i.marker), ['3.', '4.']);
  });
});

describe('正文编辑操作', () => {
  const base = ['第一段', '第二段', '第三段'];

  it('改某一段不改变其它段', () => {
    assert.deepEqual(setBlock(base, 1, '改过'), ['第一段', '改过', '第三段']);
  });

  it('清空某段即删除该段', () => {
    assert.deepEqual(setBlock(base, 1, '   '), ['第一段', '第三段']);
  });

  it('在光标处拆段', () => {
    const r = splitBlockAt(['记忆的稳定性决定间隔'], 0, 3);
    assert.deepEqual(r.blocks, ['记忆的', '稳定性决定间隔']);
    assert.equal(r.caret, 1, '光标落到新段');
  });

  it('段首拆段不留空段', () => {
    const r = splitBlockAt(['整段'], 0, 0);
    assert.deepEqual(r.blocks, ['整段'], 'head 为空时不该产生空段');
  });

  it('段首退格并回上一段', () => {
    const r = mergeWithPrevious(base, 1);
    assert.deepEqual(r.blocks, ['第一段\n第二段', '第三段']);
    assert.equal(r.caret, 4, '光标落在接缝处');
  });

  it('第一段不能往前并', () => {
    const r = mergeWithPrevious(base, 0);
    assert.deepEqual(r.blocks, base);
  });

  it('段尾 Delete 把下一段并上来', () => {
    const r = mergeWithNext(base, 0);
    assert.deepEqual(r.blocks, ['第一段\n第二段', '第三段']);
  });

  it('最后一段没有下一段可并', () => {
    const r = mergeWithNext(base, 2);
    assert.deepEqual(r.blocks, base);
  });

  it('插入空段', () => {
    const r = insertAfter(base, 1);
    assert.deepEqual(r.blocks, ['第一段', '第二段', '', '第三段']);
    assert.equal(r.caret, 2);
  });

  it('移动段落', () => {
    assert.deepEqual(moveBlockTo(base, 0, 2), ['第二段', '第三段', '第一段']);
    assert.deepEqual(moveBlockTo(base, 2, 0), ['第三段', '第一段', '第二段']);
  });

  it('越界移动原样返回', () => {
    assert.deepEqual(moveBlockTo(base, 0, 9), base);
    assert.deepEqual(moveBlockTo(base, 9, 0), base);
  });

  it('切段与拼回是互逆的', () => {
    const body = '甲\n\n乙\n\n丙';
    assert.deepEqual(splitBody(body), ['甲', '乙', '丙']);
    assert.equal(joinBody(splitBody(body)), body);
  });

  it('空行不产生空段', () => {
    assert.deepEqual(splitBody('甲\n\n\n\n乙'), ['甲', '乙']);
  });

  it('光标位置判断', () => {
    assert.equal(caretOffset('abc', 2), 2);
    assert.equal(caretOffset('abc', null), 3);
    assert.ok(atBlockStart('abc', 0, 0));
    assert.ok(!atBlockStart('abc', 1, 1));
    assert.ok(atBlockEnd('abc', 3, 3));
    assert.ok(!atBlockEnd('abc', 2, 2));
  });
});

describe('撤销栈', () => {
  it('基本撤销与重做', () => {
    let h = createHistory('a');
    h = pushHistory(h, 'ab', null, null).state;
    h = pushHistory(h, 'abc', null, null).state;
    assert.ok(h.past.length > 0);

    h = undoHistory(h);
    assert.equal(h.present, 'ab');
    h = undoHistory(h);
    assert.equal(h.present, 'a');
    assert.equal(h.past.length, 0);

    h = redoHistory(h);
    assert.equal(h.present, 'ab');
  });

  it('连续同类输入合并成一格', () => {
    let h = createHistory('');
    let last: string | null = null;
    for (const [i, text] of ['记', '记忆', '记忆的'].entries()) {
      const r = pushHistory(h, text, 'edit:0', last);
      h = r.state;
      last = r.lastKey;
      assert.equal(h.past.length, 1, `第 ${i + 1} 次输入不该新增撤销点`);
    }
    h = undoHistory(h);
    assert.equal(h.present, '');
  });

  it('不同段落各自成格', () => {
    let h = createHistory('');
    let last: string | null = null;
    let r = pushHistory(h, 'A', 'edit:0', last);
    h = r.state;
    last = r.lastKey;
    r = pushHistory(h, 'AB', 'edit:1', last);
    h = r.state;
    assert.equal(h.past.length, 2, '换了段落就该另起一格');
  });

  it('新编辑清空重做栈', () => {
    let h = createHistory('a');
    h = pushHistory(h, 'ab', null, null).state;
    h = undoHistory(h);
    assert.ok(h.future.length > 0);
    h = pushHistory(h, 'ax', null, null).state;
    assert.equal(h.future.length, 0, '撤销后再编辑，重做栈必须清空');
  });

  it('内容没变不压栈', () => {
    const h = createHistory('a');
    const r = pushHistory(h, 'a', null, null);
    assert.equal(r.state.past.length, 0);
  });

  it('深度有上限', () => {
    let h = createHistory('0');
    for (let i = 1; i <= 200; i++) h = pushHistory(h, String(i), null, null, 80).state;
    assert.ok(h.past.length <= 80, `撤销栈不该无限增长，实际 ${h.past.length}`);
  });
});
