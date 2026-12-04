/**
 * 分章（server/chapters.ts）单测。
 *
 * 覆盖代码围栏、frontmatter、标题后有无空行、空章、导言、单标题/零标题降级、空文档，
 * 并与 shared/blocks.ts 的 splitBody 规则对拍。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { paragraphSpans, planChapters, PREAMBLE_TITLE } from '../server/chapters.ts';
import { splitBody } from '../shared/blocks.ts';

const doc = (...lines: string[]) => lines.join('\n');

describe('Markdown 标题分章', () => {
  it('用 # 切开：标题、正文、行号、级别各归各的（章标题后空行与紧贴内容都要对）', () => {
    const plan = planChapters(doc('# 第一章 起航', '', '甲段。', '', '# 第二章 风暴', '乙段。', '丙段。'));

    assert.equal(plan.strategy, 'markdown-h1');
    assert.equal(plan.chapters.length, 2);
    assert.deepEqual(
      plan.chapters.map((c) => ({
        title: c.title,
        level: c.level,
        kind: c.kind,
        startLine: c.startLine,
        endLine: c.endLine,
      })),
      [
        { title: '第一章 起航', level: 1, kind: 'heading', startLine: 1, endLine: 3 },
        { title: '第二章 风暴', level: 1, kind: 'heading', startLine: 5, endLine: 7 },
      ],
    );
    assert.equal(plan.chapters[0].body, '甲段。');
    assert.equal(plan.chapters[1].body, '乙段。\n丙段。');
    assert.equal(plan.chapters[1].paragraphs, 1, '单换行的两行仍是一个段落');
  });

  it('h1 优先于 h2', () => {
    const plan = planChapters(doc('# A', '', '## a1', '', '# B', '', '## b1'));
    assert.equal(plan.strategy, 'markdown-h1');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['A', 'B'],
    );
    assert.match(plan.chapters[0].body, /^## a1/m);
  });

  it('只有一个 # 但有很多 ##：改用 ## 切分，并把那个 # 当书名', () => {
    const plan = planChapters(
      doc('# 我的书', '', '## 第一章', '', '内容一。', '', '## 第二章', '', '内容二。'),
    );
    assert.equal(plan.strategy, 'markdown-h2');
    assert.equal(plan.stats.h1Count, 1);
    assert.equal(plan.stats.h2Count, 2);
    assert.equal(plan.bookTitle, '我的书');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第一章', '第二章'],
    );
    assert.equal(plan.chapters[0].level, 2);
    assert.match(plan.strategyNote, /##/);
  });

  it('h2 策略下，## 之前的散文变成导言；书名单独留在 bookTitle', () => {
    const plan = planChapters(
      doc('# 我的书', '', '这是序言第一段。', '', '## 第一章', '', '内容一。', '', '## 第二章', '', '内容二。'),
    );
    assert.equal(plan.strategy, 'markdown-h2');
    assert.equal(plan.bookTitle, '我的书');
    assert.equal(plan.chapters[0].title, PREAMBLE_TITLE);
    assert.equal(plan.chapters[0].isPreamble, true);
    assert.equal(plan.chapters[0].body, '这是序言第一段。');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      [PREAMBLE_TITLE, '第一章', '第二章'],
    );
  });
});

describe('章节标记分章', () => {
  it('中文写法：第X章 / 第X节 / 第一部分 / 第X回', () => {
    const plan = planChapters(
      doc(
        '第一部分 总论', '', '甲。', '',
        '第一章 起航', '', '乙。', '',
        '第 2 节 细节', '', '丙。', '',
        '第三回 转折', '', '丁。',
      ),
    );
    assert.equal(plan.strategy, 'numbering');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第一部分 总论', '第一章 起航', '第 2 节 细节', '第三回 转折'],
    );
    assert.equal(plan.chapters[0].kind, 'numbering');
    assert.equal(plan.stats.numberingCount, 4);
  });

  it('全角数字与「第 1 章」空格差异都能识别，标题保留书本原样', () => {
    const plan = planChapters(doc('第１章 开始', '', '甲。', '', '第 ２ 章 继续', '', '乙。'));
    assert.equal(plan.strategy, 'numbering');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第１章 开始', '第 ２ 章 继续'],
    );
  });

  it('段首带章节名的正文段落不算章标题（否则整本书被切成碎片）', () => {
    const plan = planChapters(
      doc(
        '第一章 起航', '', '第1章正文第一段，讲主要观点。', '', '第1章正文第二段。', '',
        '第二章 风暴', '', '第二章正文第一段。',
      ),
    );
    assert.equal(plan.strategy, 'numbering');
    assert.equal(plan.stats.numberingCount, 2, '段首带章节名的正文段落不该被算成章标题');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第一章 起航', '第二章 风暴'],
    );
  });

  it('Chapter N / CHAPTER N', () => {
    const plan = planChapters(doc('Chapter 1', '', 'Alpha.', '', 'CHAPTER 2: The Storm', '', 'Beta.'));
    assert.equal(plan.strategy, 'numbering');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['Chapter 1', 'CHAPTER 2: The Storm'],
    );
  });

  it('独占一行的纯数字 / 罗马数字序号', () => {
    const plan = planChapters(doc('1', '', '甲。', '', '2', '', '乙。', '', 'III', '', '丙。'));
    assert.equal(plan.strategy, 'numbering');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['1', '2', 'III'],
    );
  });
});

describe('必须处理的边界', () => {
  it('代码围栏里的 # 不算标题，且围栏内容完整留在正文里', () => {
    const plan = planChapters(
      doc('# 真标题一', '', '正文一。', '', '```md', '# 不是标题', '```', '', '# 真标题二', '', '正文二。'),
    );
    assert.equal(plan.strategy, 'markdown-h1');
    assert.equal(plan.stats.h1Count, 2);
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['真标题一', '真标题二'],
    );
    assert.match(plan.chapters[0].body, /```md\n# 不是标题\n```/, '围栏原样保留');
  });

  it('YAML frontmatter 被剥离：里面的 # 不算标题，行号含 frontmatter', () => {
    const plan = planChapters(
      doc(
        '---', 'title: 示例书', '# 这是 YAML 注释，不是标题', '---', '',
        '# 第一章', '', '甲。', '',
        '# 第二章', '', '乙。',
      ),
    );
    assert.equal(plan.strategy, 'markdown-h1');
    assert.equal(plan.stats.h1Count, 2, 'frontmatter 里的 # 注释不能被算成标题');
    assert.equal(plan.stats.frontmatterLines, 4);
    assert.deepEqual(
      plan.chapters.map((c) => c.startLine),
      [6, 10],
      '行号按原文件（含 frontmatter）算',
    );
    assert.equal(plan.chapters[0].body, '甲。');
  });

  it('只有标题没有正文的章被跳过，计数写进 stats（不假装识别到了）', () => {
    const plan = planChapters(doc('# 第一章', '', '甲。', '', '# 空的', '', '# 第二章', '', '乙。'));
    assert.equal(plan.strategy, 'markdown-h1');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第一章', '第二章'],
    );
    assert.equal(plan.stats.skippedEmptyChapters, 1);
    assert.equal(plan.stats.h1Count, 3);
  });

  it('文档开头的引言不丢，成为第一章「导言」', () => {
    const plan = planChapters(
      doc('这是导言的第一段。', '', '导言第二段。', '', '# 第一章', '', '甲。', '', '# 第二章', '', '乙。'),
    );
    assert.equal(plan.chapters[0].title, PREAMBLE_TITLE);
    assert.equal(plan.chapters[0].isPreamble, true);
    assert.equal(plan.chapters[0].kind, 'preamble');
    assert.equal(plan.chapters[0].body, '这是导言的第一段。\n\n导言第二段。');
    assert.equal(plan.chapters[0].startLine, 1);
    assert.equal(plan.chapters[0].endLine, 3);
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      [PREAMBLE_TITLE, '第一章', '第二章'],
    );
  });

  it('只有一个标题、正文又短：不报错，降级为体量（1 块）', () => {
    const plan = planChapters(doc('# 唯一的标题', '', '第一段。', '', '第二段。'));
    assert.equal(plan.strategy, 'volume');
    assert.equal(plan.stats.degradedFrom, 'markdown-h1');
    assert.equal(plan.chapters.length, 1);
    assert.equal(plan.chapters[0].title, '唯一的标题');
    assert.match(plan.strategyNote, /降级/);
  });

  it('零个标题、零个标记：按体量兜底切成多块，并如实标注是兜底', () => {
    const paragraphs: string[] = [];
    for (let i = 1; i <= 100; i++) paragraphs.push(`第 ${i} 段文字`);
    const plan = planChapters(paragraphs.join('\n\n'));
    assert.equal(plan.strategy, 'volume');
    assert.ok(plan.chapters.length >= 3, `100 段应切成多块，实际 ${plan.chapters.length}`);
    assert.ok(plan.chapters.every((c) => c.kind === 'volume'));
    assert.match(plan.strategyNote, /兜底/);
    assert.equal(
      plan.chapters.reduce((n, c) => n + c.paragraphs, 0),
      100,
      '体量切分不能吃段',
    );
  });

  it('空文档 / 全空白 / 只有 frontmatter：返回空 plan，不抛异常', () => {
    for (const input of ['', '   \n\n\t\n  ', '---\ntitle: 只有元数据\n---\n']) {
      const plan = planChapters(input);
      assert.equal(plan.strategy, 'empty', JSON.stringify(input));
      assert.deepEqual(plan.chapters, [], JSON.stringify(input));
      assert.equal(plan.bookTitle, null);
    }
  });
});

describe('段落规则与 splitBody 保持一致', () => {
  const samples = ['甲\n\n乙', '甲\n \n乙', '甲\n\n \n\n乙', '甲\n\n\n乙', '甲\n \n', '甲'];

  it('paragraphSpans 与 shared/blocks.ts 的 splitBody 对每一份样本计数一致', () => {
    for (const s of samples) {
      const spans = paragraphSpans(s.split('\n'));
      assert.equal(spans.length, splitBody(s).length, JSON.stringify(s));
    }
  });

  it('单换行中文电子书：splitBody 只切出 1 段', () => {
    const bookLike = '第一段。\n第二段。\n第三段。\n第四段。';
    assert.equal(splitBody(bookLike).length, 1);
    const plan = planChapters(bookLike);
    assert.equal(plan.strategy, 'volume');
    assert.equal(plan.chapters.length, 1, '没有空行时兜底切不动，整本仍是一块');
    assert.equal(plan.chapters[0].paragraphs, 1);
  });
});

describe('词法细节', () => {
  it('#标题（# 后直接跟汉字，没有空格）也算标题', () => {
    const plan = planChapters('#第一章 起航\n\n甲。\n\n#第二章 风暴\n\n乙。');
    assert.equal(plan.strategy, 'markdown-h1');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['第一章 起航', '第二章 风暴'],
    );
  });

  it('### 及更深不切，留在章内当小节', () => {
    const plan = planChapters('# 章一\n\n### 小节\n\n甲。\n\n# 章二\n\n乙。');
    assert.equal(plan.strategy, 'markdown-h1');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['章一', '章二'],
    );
    assert.match(plan.chapters[0].body, /### 小节/);
  });

  it('CRLF 换行同样能切', () => {
    const plan = planChapters('# 章一\r\n\r\n甲。\r\n\r\n# 章二\r\n\r\n乙。');
    assert.equal(plan.strategy, 'markdown-h1');
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['章一', '章二'],
    );
    assert.equal(plan.chapters[0].body, '甲。');
  });

  it('~~~ 围栏里的 # 同样不算标题', () => {
    const plan = planChapters('# 章一\n\n~~~\n# 假\n~~~\n\n# 章二\n\n乙。');
    assert.equal(plan.stats.h1Count, 2);
    assert.deepEqual(
      plan.chapters.map((c) => c.title),
      ['章一', '章二'],
    );
  });

  it('单独一个 # 不是标题；7 个 # 也不是标题', () => {
    const plan = planChapters('#\n\n####### 也不是\n\n乙。');
    assert.equal(plan.stats.h1Count, 0);
    assert.equal(plan.strategy, 'volume');
    assert.equal(plan.chapters.length, 1);
  });

  it('frontmatter 没有闭合 --- 时不当 frontmatter，当正文处理', () => {
    const plan = planChapters('---\ntitle: x\n\n# 章一\n\n甲。\n\n# 章二\n\n乙。');
    assert.equal(plan.stats.frontmatterLines, 0);
    assert.equal(plan.strategy, 'markdown-h1');
    assert.equal(plan.chapters[0].title, PREAMBLE_TITLE);
    assert.match(plan.chapters[0].body, /^---$/m);
  });

  it('只有 frontmatter 没有正文：空 plan', () => {
    const plan = planChapters('---\ntitle: x\n---');
    assert.equal(plan.strategy, 'empty');
    assert.deepEqual(plan.chapters, []);
  });
});

describe('真实样本：40 章 + frontmatter + 代码围栏 + 导言', () => {
  function buildSample(): string {
    const lines: string[] = [
      '---', 'title: 分章样本', 'author: 测试', '---', '',
      '这是导言第一段，讲这本书要干什么。', '', '这是导言第二段。', '',
    ];
    for (let n = 1; n <= 40; n++) {
      lines.push(`# 第${n}章 章节标题${n}`, '', `第${n}章正文第一段。`, '');
      if (n === 7) {
        lines.push('```ts', '// 这里的 # 不是标题', 'const x = "# 也不是";', '```', '');
      }
      lines.push(`第${n}章正文第二段。`, '', `第${n}章正文第三段。`, '');
    }
    return lines.join('\n');
  }

  it('识别成 41 章（导言 + 40 章），围栏没造出假章', () => {
    const plan = planChapters(buildSample());
    assert.equal(plan.strategy, 'markdown-h1');
    assert.equal(plan.chapters.length, 41);
    assert.equal(plan.chapters[0].title, PREAMBLE_TITLE);
    assert.equal(plan.chapters[0].isPreamble, true);
    assert.equal(plan.chapters[1].title, '第1章 章节标题1');
    assert.equal(plan.chapters[40].title, '第40章 章节标题40');
    assert.equal(plan.stats.h1Count, 40);
    assert.equal(plan.stats.numberingCount, 0, '正文段首的「第N章…」不是章标题');
    assert.equal(plan.stats.frontmatterLines, 4);
    assert.ok(plan.chapters.every((c) => c.title !== '不是标题'), '围栏里的 # 没被当成标题');
    assert.match(plan.chapters[7].body, /```ts/, '第 7 章的代码围栏留在正文里');
  });

  it('体量：40 章 + 导言，正文都非空', () => {
    const plan = planChapters(buildSample());
    assert.ok(plan.chapters.every((c) => c.body.trim().length > 0));
    assert.ok(plan.chapters.every((c) => c.chars > 0));
  });
});
