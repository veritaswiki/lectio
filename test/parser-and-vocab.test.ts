import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reconcileBlocks } from '../server/blocks.ts';
import { splitBody } from '../shared/blocks.ts';
import {
  clozeToPlain,
  detectEditTemplateTrigger,
  extractWikiLinks,
  isRoamComponentToken,
  normalizeClozeSyntax,
  parseClozeCards,
  parseMarkdownImport,
  parseNoteInlineCards,
  parseRoamAttributes,
  ROAM_COMPONENT_PREFIXES,
  roamAttributesToRecord,
} from '../shared/parser.ts';
import {
  buildClozeFront,
  computeCoverage,
  normalizeWord,
  sentenceAt,
  tokenizeLatin,
  topCandidates,
} from '../shared/vocab.ts';

describe('parser', () => {
  it('把简写挖空规范成 c1 模板并保留提示', () => {
    assert.equal(normalizeClozeSyntax('记忆的{{稳定性}}决定间隔'), '记忆的{{c1::稳定性}}决定间隔');
    assert.equal(normalizeClozeSyntax('{{稳定性::S}}'), '{{c1::稳定性::S}}');
    assert.equal(
      normalizeClozeSyntax('{{c1::甲}} 与 {{c2::乙}}'),
      '{{c1::甲}} 与 {{c2::乙}}',
      '显式序号不被改写',
    );
  });

  it('同一句里的多个不同序号拆成多张卡', () => {
    const cards = parseClozeCards('{{c1::Priority}} 与 {{c2::A-Factor}} 是阅读侧调度');
    assert.equal(cards.length, 2);
    assert.deepEqual(
      cards.map((c) => c.clozeIndex),
      [1, 2],
    );
    assert.equal(cards[0].plainAnswer, 'Priority');
    assert.equal(cards[1].plainAnswer, 'A-Factor');
  });

  it('同序号多次出现合并为一张卡的答案', () => {
    const cards = parseClozeCards('{{c1::甲}} 和 {{c1::乙}}');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].plainAnswer, '甲 / 乙');
  });

  it('解析 RemNote 内联三式：概念 / 问答 / 挖空', () => {
    const body = [
      '# 标题不生成卡',
      '- 最小信息原则 :: 一张卡只检索一个原子判断',
      '- 为什么文章不能进 FSRS？ >> 因为没有评分事件，R 无法估计',
      '- 阅读侧用 {{c1::A-Factor}} 做间隔乘子',
      '```',
      '概念 :: 代码块里不算',
      '```',
    ].join('\n');
    const cards = parseNoteInlineCards('note1', body);
    const kinds = cards.map((c) => c.kind).sort();
    assert.deepEqual(kinds, ['cloze', 'concept', 'qa']);
    const concept = cards.find((c) => c.kind === 'concept')!;
    assert.equal(concept.front, '最小信息原则');
    assert.equal(concept.back, '一张卡只检索一个原子判断');
    const qa = cards.find((c) => c.kind === 'qa')!;
    assert.equal(qa.front, '为什么文章不能进 FSRS？');
  });

  it('行内代码里的语法示例不生成卡片（写语法文档不能自己给自己造卡）', () => {
    const body = [
      '在笔记里写 `{{挖空}}` 就是挖空卡，写 `概念 :: 定义` 就是概念卡',
      '- 真实挖空：阅读侧用 {{c1::A-Factor}} 做间隔乘子',
    ].join('\n');
    const cards = parseNoteInlineCards('n2', body);
    assert.equal(cards.length, 1, '只有反引号外的那一句该成卡');
    assert.equal(cards[0].kind, 'cloze');
    assert.equal(cards[0].back, 'A-Factor');

    const onlyExamples = parseNoteInlineCards('n3', '`甲 :: 乙` 和 `丙 >> 丁`');
    assert.equal(onlyExamples.length, 0, '整行都是示例时一张卡都不该有');
  });

  it('内联卡 syncKey 以「概念本身」为身份：改定义是原地更新，换概念才是新卡', () => {
    const a = parseNoteInlineCards('n1', '甲 :: 乙');
    const b = parseNoteInlineCards('n1', '甲 :: 乙');
    assert.equal(a[0].syncKey, b[0].syncKey, '正文相同则 key 相同');

    const c = parseNoteInlineCards('n1', '甲 :: 丙');
    assert.equal(a[0].syncKey, c[0].syncKey, '同一概念改定义应命中同一张卡（合并而非追加）');
    assert.equal(c[0].back, '丙');

    const d = parseNoteInlineCards('n1', '丁 :: 乙');
    assert.notEqual(a[0].syncKey, d[0].syncKey, '换概念才是新卡');
  });

  it('抽取双链目标并支持别名与标题锚点', () => {
    assert.deepEqual(
      extractWikiLinks('见 [[最小信息原则]]、[[RWKV|记忆流]] 与 [[渐进阅读#摘录|片段]]'),
      ['最小信息原则', 'RWKV', '渐进阅读'],
    );
  });

  it('parseMarkdownImport 剥离 YAML frontmatter、提取 reference 并提升首行 H1', () => {
    const withFm = parseMarkdownImport(
      [
        '---',
        'title: "认知科学导论"',
        'reference: "Cabaniss, 2017"',
        '---',
        '',
        '# 认知科学导论',
        '',
        '第一段正文。',
      ].join('\r\n'),
      'fallback',
    );
    assert.deepEqual(withFm, {
      title: '认知科学导论',
      body: '第一段正文。',
      reference: 'Cabaniss, 2017',
    });

    const fromH1 = parseMarkdownImport('# 只有一级标题\n\n正文内容。', 'fallback');
    assert.deepEqual(fromH1, {
      title: '只有一级标题',
      body: '正文内容。',
      reference: '',
    });

    const diffH1 = parseMarkdownImport(
      '---\ntitle: 书名\n---\n# 第一章\n\n章节正文。',
      'fallback',
    );
    assert.equal(diffH1.title, '书名');
    assert.equal(diffH1.body, '# 第一章\n\n章节正文。', 'H1 与 frontmatter title 不同时保留在正文');

    const fallback = parseMarkdownImport('没有标题的纯段落。', '默认标题');
    assert.deepEqual(fallback, {
      title: '默认标题',
      body: '没有标题的纯段落。',
      reference: '',
    });
  });
});

describe('段落身份（锚点不随编辑漂移）', () => {
  it('对齐算法：插入/删除/合并/重排都不换 uid', () => {
    let n = 0;
    const mk = () => `b${++n}`;
    const A = '渐进阅读把材料放进优先级队列，每天用有限时间推进一点。';
    const B = '最小信息原则：一张卡只考一个点，宁可拆三张也不合成一张含糊的大卡。';
    const C = '摘录是原文片段，卡片是摘录的蒸馏，每蒸馏一层信息密度翻倍。';
    const base = reconcileBlocks([], [A, B, C], mk);
    const old = base.blocks;

    const ins = reconcileBlocks(old, ['全新插入的开头，讲为什么要做这件事。', A, B, C], mk);
    assert.equal(ins.blocks[1].uid, old[0].uid);
    assert.equal(ins.blocks[3].uid, old[2].uid);
    assert.equal(ins.created.length, 1);

    const del = reconcileBlocks(old, [A, C], mk);
    assert.equal(del.blocks[0].uid, old[0].uid);
    assert.equal(del.blocks[1].uid, old[2].uid);
    assert.equal(del.remap.get(old[1].uid), null);

    const mg = reconcileBlocks(old, [A + B, C], mk);
    assert.equal(mg.blocks[1].uid, old[2].uid);
    assert.equal(mg.remap.get(old[1].uid), mg.blocks[0].uid);

    const rev = reconcileBlocks(old, [C, B, A], mk);
    assert.equal(rev.blocks[0].uid, old[2].uid);
    assert.equal(rev.blocks[2].uid, old[0].uid);

    const edit = reconcileBlocks(old, [A.replace('有限时间', '一点时间'), B, C], mk);
    assert.equal(edit.blocks[0].uid, old[0].uid);
  });

  it('切分规则两端一致：连续空行只算一次分节', () => {
    assert.deepEqual(splitBody('甲\n\n\n乙\n\n  \n\n丙  \n'), ['甲', '乙', '丙']);
  });
});

describe('语境习词：分词与语境', () => {
  it('拉丁词保留撇号/连字符，归一化去首尾标点', () => {
    assert.equal(normalizeWord("  Don't, "), "don't");
    assert.equal(normalizeWord('Well-being.'), 'well-being');
    assert.equal(normalizeWord('«ephemeral»'), 'ephemeral');
  });

  it('分词返回精确字符区间，句子取到完整上下文', () => {
    const text = 'The ephemeral beauty faded. We kept reading!';
    const tokens = tokenizeLatin(text);
    assert.deepEqual(
      tokens.map((t) => t.normalized),
      ['the', 'ephemeral', 'beauty', 'faded', 'we', 'kept', 'reading'],
    );
    const eph = tokens.find((t) => t.normalized === 'ephemeral')!;
    assert.equal(sentenceAt(text, eph.start, eph.end), 'The ephemeral beauty faded.');
  });

  it('语境卡只挖掉目标词，保留原句大小写与标点', () => {
    assert.equal(
      buildClozeFront('The Ephemeral beauty faded.', 'ephemeral'),
      'The {{c1::ephemeral}} beauty faded.',
      '按不区分大小写匹配，但挖空里保留用户词形',
    );
    assert.equal(buildClozeFront('', 'ephemeral'), '{{c1::ephemeral}}');
  });

  it('候选词按频次排序，过滤功能词与已保存词，覆盖率按 token 计算', () => {
    const text = 'the quartz quartz quartz zephyr zephyr the';
    const candidates = topCandidates(text, new Set(), 10);
    assert.deepEqual(
      candidates.map((c) => [c.word, c.count]),
      [
        ['quartz', 3],
        ['zephyr', 2],
      ],
    );
    assert.equal(topCandidates(text, new Set(['quartz']), 10)[0].word, 'zephyr');

    const stats = computeCoverage(text, (w) =>
      w === 'quartz' ? 'known' : w === 'zephyr' ? 'learning' : null,
    );
    assert.equal(stats.total_tokens, 7);
    assert.equal(stats.known_tokens, 3);
    assert.equal(stats.learning_tokens, 2);
    assert.equal(stats.coverage, Number((3 / 7).toFixed(4)));
  });
});

describe('Wave H3/R1 parser三处语法防冲突 (vacuous-truth guarded)', () => {
  it('{{...}} 白名单拦截 Roam 原生组件与 {{[[...]]}}，不误生成挖空卡且既有挖空零回归', () => {
    const roamSamples = [
      '{{[[TODO]]}} 完成阅读',
      '{{[[DONE]]}} 已归档',
      '{{[[page]]}} 关联页',
      '{{TODO}} 待办事项',
      '{{DONE}} 已完成',
      '{{query: {and: [[A]] [[B]]}}}',
      '{{embed: ((rem_abc123))}}',
      '{{table}}',
      '{{kanban}}',
      '{{calc: 2 + 2}}',
      '{{slider}}',
      '{{pomodoro}}',
      '{{word-count}}',
      '{{attr-table: [[Book]]}}',
      '{{mermaid}}',
    ];
    assert.ok(roamSamples.length >= ROAM_COMPONENT_PREFIXES.length, 'vacuous-truth guard: samples non-empty');
    for (const sample of roamSamples) {
      assert.equal(parseClozeCards(sample).length, 0, `Roam component must not become cloze: ${sample}`);
      assert.equal(normalizeClozeSyntax(sample), sample, `normalizeClozeSyntax must preserve: ${sample}`);
      assert.equal(clozeToPlain(sample), sample, `clozeToPlain must preserve: ${sample}`);
    }
    assert.equal(isRoamComponentToken('[[TODO]]'), true);
    assert.equal(isRoamComponentToken('pomodoro'), true);
    assert.equal(isRoamComponentToken('稳定性'), false);

    // Mixed line: Roam prefix + genuine Lectio cloze must only create card for genuine cloze
    const mixed = '{{[[DONE]]}} 记忆的{{稳定性}}与{{c2::可提取性}}决定间隔';
    const mixedCards = parseClozeCards(mixed);
    assert.ok(mixedCards.length > 0, 'vacuous-truth guard: mixed cloze must produce cards');
    assert.equal(mixedCards.length, 2);
    assert.equal(mixedCards[0]!.plainAnswer, '可提取性');
    assert.equal(mixedCards[1]!.plainAnswer, '稳定性');
    assert.ok(mixedCards[0]!.normalizedTemplate.startsWith('{{[[DONE]]}}'));
  });

  it(':: 紧贴键名解析为 Roam Attribute（支持属性即闪卡），带空格保留 Lectio 概念卡', () => {
    const body = [
      '- Author:: Andy Clark',
      '- 评分:: 5',
      '- Takeaway:: {{预测加工}}是大脑的核心机制',
      '- 最小信息原则 :: 一张卡只检索一个原子判断',
    ].join('\n');

    const attrs = parseRoamAttributes(body);
    assert.ok(attrs.length > 0, 'vacuous-truth guard: attributes non-empty');
    assert.equal(attrs.length, 3);
    const rec = roamAttributesToRecord(attrs);
    assert.equal(rec.Author, 'Andy Clark');
    assert.equal(rec['评分'], '5');
    assert.equal(rec.Takeaway, '预测加工是大脑的核心机制');
    assert.equal(attrs[2]!.hasCloze, true);

    const cards = parseNoteInlineCards('note_attr', body);
    assert.ok(cards.length > 0, 'vacuous-truth guard: inline cards non-empty');
    assert.equal(cards.length, 2, 'only Takeaway cloze + concept card should be generated');
    const cloze = cards.find((c) => c.kind === 'cloze');
    const concept = cards.find((c) => c.kind === 'concept');
    assert.ok(cloze && cloze.back === '预测加工');
    assert.ok(concept && concept.front === '最小信息原则' && concept.back === '一张卡只检索一个原子判断');
  });

  it(';; 编辑态触发模板选择钩子，已保存行尾 ;; 保留列表回忆卡', () => {
    const trigEmpty = detectEditTemplateTrigger(';;');
    assert.ok(trigEmpty !== null);
    assert.equal(trigEmpty.query, '');
    assert.equal(trigEmpty.triggerIndex, 0);

    const trigQuery = detectEditTemplateTrigger('今日复盘 ;;daily');
    assert.ok(trigQuery !== null);
    assert.equal(trigQuery.query, 'daily');
    assert.equal(trigQuery.triggerIndex, 5);

    assert.equal(detectEditTemplateTrigger('普通文本'), null);

    const savedList = [
      '- 认知负荷三类 ;;',
      '  - 内在负荷',
      '  - 外在负荷',
      '  - 相关负荷',
    ].join('\n');
    const cards = parseNoteInlineCards('note_list', savedList);
    assert.ok(cards.length > 0, 'vacuous-truth guard: list recall card non-empty');
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.kind, 'concept');
    assert.equal(cards[0]!.front, '认知负荷三类（共 3 项）');
    assert.ok(cards[0]!.back.includes('1. 内在负荷'));
  });
});
