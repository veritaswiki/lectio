import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Extract } from '../shared/types.ts';
import {
  allExpandableIds,
  allFolderIds,
  ancestorIdsOf,
  buildLibraryTree,
  filterLibraryTree,
  formatCardTreeLabel,
  resolveTreeKeyIntent,
  treeNodeKindTooltip,
  visibleLibraryRows,
  type TreeSort,
} from '../src/app/treeModel.ts';
import { makeCard, makeTopic } from './helpers.ts';

function makeExtract(id: string, topicId: string, text: string, patch: Partial<Extract> = {}): Extract {
  return {
    id,
    topic_id: topicId,
    parent_extract_id: null,
    text,
    note_annotation: null,
    chars_offset: 0,
    block_index: 0,
    block_uid: null,
    ord: 1,
    status: 'active',
    created_at: 1,
    card_count: 0,
    ...patch,
  };
}

describe('SuperMemo 式无限嵌套文档树', () => {
  const topics = [
    makeTopic('folder', '认知科学工具箱', { is_folder: 1, priority: 80 }),
    makeTopic('tool1', '工具一 · 行为预判', {
      parent_id: 'folder',
      priority: 78,
      card_count: 3,
      extract_count: 1,
      created_at: 2,
    }),
    makeTopic('tool2', '工具二 · 心理发展阶段', { parent_id: 'folder', priority: 78, created_at: 3 }),
    makeTopic('sub', '子文件夹', { is_folder: 1, parent_id: 'folder', priority: 60 }),
    makeTopic('deep', '术语表', { parent_id: 'sub', priority: 50, card_count: 2 }),
    makeTopic('starter', '示例导览', { priority: 90 }),
  ];

  it('按 parent_id 建树，文件夹优先，正确区分 folder / document 并递归统计', () => {
    const tree = buildLibraryTree(topics);
    assert.equal(tree[0].id, 'folder', '文件夹排在文档前');
    const folder = tree[0];
    assert.equal(folder.kind, 'folder');
    assert.equal(folder.docCount, 3, '文件夹本身不计入文档数');
    assert.equal(folder.cardCount, 5, '卡片数递归汇总');
    assert.equal(folder.extractCount, 1);
    assert.equal(folder.children[0].id, 'sub', '子文件夹仍在文档前');
    assert.equal(folder.children[0].kind, 'folder');
    assert.equal(folder.children[0].docCount, 1);
    assert.equal(folder.children[0].children[0].kind, 'document');
    assert.equal(tree[1].kind, 'document');

    const flat = visibleLibraryRows(tree, new Set(allFolderIds(tree)));
    assert.deepEqual(
      flat.map((r) => [r.depth, r.node.kind, r.node.id]),
      [
        [0, 'folder', 'folder'],
        [1, 'folder', 'sub'],
        [2, 'document', 'deep'],
        [1, 'document', 'tool1'],
        [1, 'document', 'tool2'],
        [0, 'document', 'starter'],
      ],
    );
  });

  it('筛选保留命中节点的祖先路径，折叠时不渲染后代', () => {
    const tree = buildLibraryTree(topics);
    const filtered = filterLibraryTree(tree, '工具一');
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, 'folder');
    assert.deepEqual(
      filtered[0].children.map((n) => n.id),
      ['tool1'],
    );

    const collapsed = visibleLibraryRows(tree, new Set());
    assert.deepEqual(
      collapsed.map((r) => r.node.id),
      ['folder', 'starter'],
    );
    assert.deepEqual(ancestorIdsOf(tree, 'deep'), ['folder', 'sub']);
    assert.deepEqual(ancestorIdsOf(tree, 'missing'), []);
  });

  it('父节点丢失或父链成环时，节点仍出现在树里且不会死循环', () => {
    const orphan = buildLibraryTree([makeTopic('a', '孤儿', { parent_id: 'missing' })]);
    assert.equal(orphan.length, 1);
    assert.equal(orphan[0].id, 'a');
    assert.equal(orphan[0].kind, 'document');

    const cyclic = buildLibraryTree([
      makeTopic('a', '甲', { parent_id: 'b' }),
      makeTopic('b', '乙', { parent_id: 'a' }),
    ]);
    assert.equal(cyclic.length, 1, '环会被截断成一个根节点');
    assert.equal(cyclic[0].children.length, 1);
    assert.equal(cyclic[0].children[0].children.length, 0);
  });

  it('四种排序模式：手工/优先级/到期时间/标题分别按各自键', () => {
    const mixed = [
      makeTopic('f', '文件夹', { is_folder: 1 }),
      makeTopic('a', '甲文档', { parent_id: 'f', priority: 90, due_at: 30, created_at: 10 }),
      makeTopic('b', '乙文档', { parent_id: 'f', priority: 50, due_at: 10, created_at: 20 }),
      makeTopic('c', '丙文档', { parent_id: 'f', priority: 70, due_at: 20, created_at: 30 }),
    ];
    const titles = (sort?: TreeSort) => buildLibraryTree(mixed, sort)[0].children.map((n) => n.title);

    assert.deepEqual(titles('manual'), ['甲文档', '丙文档', '乙文档'], '手工未设序时按优先级降序');
    assert.deepEqual(titles('priority'), ['甲文档', '丙文档', '乙文档'], '优先级高的在前');
    assert.deepEqual(titles('due'), ['乙文档', '丙文档', '甲文档'], '最先到期的在前');
    assert.deepEqual(titles('title'), ['丙文档', '甲文档', '乙文档'], '按拼音升序');
  });

  it('置顶优先于任何排序模式，文件夹仍排在文档前', () => {
    const mixed = [
      makeTopic('doc', '甲文档', { priority: 99, due_at: 1 }),
      makeTopic('folder', '文件夹', { is_folder: 1 }),
      makeTopic('pinned', '乙文档', { pinned: 1, priority: 1, due_at: 99, created_at: 99 }),
    ];
    for (const sort of ['manual', 'priority', 'due', 'title'] as const) {
      const tree = buildLibraryTree(mixed, sort);
      assert.equal(tree[0].id, 'folder', `${sort}: 文件夹先于文档`);
      assert.equal(tree[1].id, 'pinned', `${sort}: 置顶文档排在其余文档前`);
    }
  });

  it('手工 tree_order 优先于优先级，0 表示尚未排序并排到组尾', () => {
    const mixed = [
      makeTopic('a', '甲', { priority: 90, tree_order: 2 }),
      makeTopic('b', '乙', { priority: 10, tree_order: 1 }),
      makeTopic('c', '丙', { priority: 99, tree_order: 0 }),
    ];
    assert.deepEqual(
      buildLibraryTree(mixed).map((n) => n.id),
      ['b', 'a', 'c'],
    );
  });

  it('四类节点精确区分：folder / document / extract / card，且卡片不重复计数', () => {
    const smTopics = [
      makeTopic('todo', 'TODO', { is_folder: 1, is_concept: 1, priority: 80 }),
      makeTopic('parent', '渐进阅读核心原理', {
        parent_id: 'todo',
        priority: 75,
        card_count: 1,
      }),
      makeTopic('extract1', '摘录 · 主动提取与穿插学习', {
        parent_id: 'parent',
        priority: 72,
        card_count: 2,
      }),
    ];
    const smCards = [
      makeCard('card-qa', 'parent', {
        kind: 'qa',
        front: '什么是渐进阅读？',
        back: '将长材料拆分为小块并行阅读、摘录与制卡的方法',
        created_at: 100,
      }),
      makeCard('card-c2', 'extract1', {
        kind: 'cloze',
        cloze_index: 2,
        numeric_id: 2,
        front: '通过 {{c1::主动提取::Testing}} 与 {{c2::穿插学习}} 可以提升迁移能力',
        created_at: 200,
      }),
      makeCard('card-c1', 'extract1', {
        kind: 'cloze',
        cloze_index: 1,
        numeric_id: 1,
        front: '通过 {{c1::主动提取::Testing}} 与 {{c2::穿插学习}} 可以提升迁移能力',
        created_at: 200,
      }),
    ];

    const tree = buildLibraryTree(smTopics, 'manual', smCards);
    assert.equal(tree[0].id, 'todo');
    assert.equal(tree[0].kind, 'folder');
    assert.equal(tree[0].cardCount, 3, '父级与祖先卡片计数不重复累加');

    const parentNode = tree[0].children[0];
    assert.equal(parentNode.id, 'parent');
    assert.equal(parentNode.kind, 'document');
    assert.equal(parentNode.cardCount, 3, '包含子摘录的 2 张卡 + 自身 1 张卡');
    assert.deepEqual(
      parentNode.children.map((n) => [n.kind, n.id]),
      [
        ['extract', 'extract1'],
        ['card', 'card-qa'],
      ],
      '子摘录排在直接下级卡片前，且类型精确区分',
    );

    const extractNode = parentNode.children[0];
    assert.deepEqual(
      extractNode.children.map((n) => [n.kind, n.cardKind, n.cardTag, n.card?.id]),
      [
        ['card', 'cloze', 'c1', 'card-c1'],
        ['card', 'cloze', 'c2', 'card-c2'],
      ],
      '同一摘录下的多个挖空卡按 c1/c2 顺序挂接并保留 cardKind',
    );

    // 默认展开只包含文件夹，文档与摘录保持收起
    assert.deepEqual(allFolderIds(tree), ['todo']);

    const expandedAll = new Set(allExpandableIds(tree));
    assert.ok(expandedAll.has('todo') && expandedAll.has('parent') && expandedAll.has('extract1'));
    const rows = visibleLibraryRows(tree, expandedAll);
    assert.deepEqual(
      rows.map((r) => [r.depth, r.node.kind, r.node.id]),
      [
        [0, 'folder', 'todo'],
        [1, 'document', 'parent'],
        [2, 'extract', 'extract1'],
        [3, 'card', 'card-c1'],
        [3, 'card', 'card-c2'],
        [2, 'card', 'card-qa'],
      ],
    );

    // includeCards = false 时隐藏卡片节点，同时保留卡片统计数
    const withoutCards = buildLibraryTree(smTopics, 'manual', smCards, false);
    assert.equal(withoutCards[0].cardCount, 3);
    assert.deepEqual(
      withoutCards[0].children[0].children.map((n) => [n.kind, n.id]),
      [['extract', 'extract1']],
    );
    assert.equal(withoutCards[0].children[0].children[0].children.length, 0);

    const hitByAnswer = filterLibraryTree(tree, '穿插学习');
    assert.equal(hitByAnswer.length, 1);
    assert.equal(hitByAnswer[0].id, 'todo');
    assert.equal(hitByAnswer[0].children[0].id, 'parent');
    assert.equal(hitByAnswer[0].children[0].children[0].id, 'extract1');
    assert.deepEqual(
      hitByAnswer[0].children[0].children[0].children.map((n) => n.card?.id),
      ['card-c1', 'card-c2'],
    );
  });

  it('支持 6+ 层真正无限嵌套（Folder → Sub-Folder → Document → Extract → Sub-Extract → Sub-Sub-Extract → Card）', () => {
    const deepTopics = [
      makeTopic('f0', '认知科学', { is_folder: 1 }),
      makeTopic('f1', '分析哲学', { is_folder: 1, parent_id: 'f0' }),
      makeTopic('doc', 'The Extended Mind (1998)', { parent_id: 'f1' }),
      makeTopic('ex1', '摘录 L1 · Parity Principle', { parent_id: 'doc' }),
      makeTopic('ex2', '摘录 L2 · Active Externalism', { parent_id: 'ex1' }),
      makeTopic('ex3', '摘录 L3 · Trust-and-Glue', { parent_id: 'ex2' }),
      makeTopic('ex4', '摘录 L4 · Otto Notebook', { parent_id: 'ex3' }),
    ];
    const deepCards = [
      makeCard('c-deep', 'ex4', {
        kind: 'cloze',
        front: 'Otto relies on {{c1::constant availability}} of his notebook.',
      }),
      makeCard('c-occ', 'ex3', {
        kind: 'occlusion',
        front: '{"imageUrl":"/x.png","masks":[]}',
        back: '延展心灵三要素结构图',
      }),
    ];

    const tree = buildLibraryTree(deepTopics, 'manual', deepCards);
    const allRows = visibleLibraryRows(tree, new Set(allExpandableIds(tree)));
    assert.deepEqual(
      allRows.map((r) => [r.depth, r.node.kind, r.node.id]),
      [
        [0, 'folder', 'f0'],
        [1, 'folder', 'f1'],
        [2, 'document', 'doc'],
        [3, 'extract', 'ex1'],
        [4, 'extract', 'ex2'],
        [5, 'extract', 'ex3'],
        [6, 'extract', 'ex4'],
        [7, 'card', 'c-deep'],
        [6, 'card', 'c-occ'],
      ],
    );

    assert.deepEqual(ancestorIdsOf(tree, 'c-deep'), ['f0', 'f1', 'doc', 'ex1', 'ex2', 'ex3', 'ex4']);
    assert.deepEqual(allFolderIds(tree), ['f0', 'f1'], '默认仅展开文件夹，深层文档与摘录折叠');

    const occNode = allRows.find((r) => r.node.id === 'c-occ')!.node;
    assert.equal(occNode.cardKind, 'occlusion');
    assert.equal(occNode.title, '延展心灵三要素结构图');
    assert.equal(treeNodeKindTooltip(occNode), '图像遮挡卡片');

    const keyLeft = resolveTreeKeyIntent(
      { key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false },
      { node: occNode, rowIdx: 8, isExpanded: false, rows: allRows, activeRoots: tree },
    );
    assert.deepEqual(keyLeft, { type: 'focus', targetId: 'ex3' });
  });

  it('非丢弃 Extract 记录（含已制卡 promoted 与嵌套 parent_extract_id）与卡片优雅归位，仅在已升级为同标题子主题时去重', () => {
    const tList = [
      makeTopic('root', '教科书', { is_folder: 1 }),
      makeTopic('ch1', '第 1 课', { parent_id: 'root' }),
      makeTopic('child-promoted', '已升级为独立子主题的摘录', { parent_id: 'ch1' }),
    ];
    const extracts: Extract[] = [
      makeExtract('ext-1', 'ch1', '记忆不是存进硬盘，而是在遗忘临界点主动提取。', {
        status: 'promoted',
        note_annotation: '主动提取原理',
        block_index: 3,
      }),
      makeExtract('ext-1-sub', 'ch1', '二次精炼：遗忘临界点即 R ≈ 90%。', {
        parent_extract_id: 'ext-1',
        block_index: 3,
        ord: 2,
      }),
      makeExtract('ext-promoted-dup', 'ch1', '已升级为独立子主题的摘录', { status: 'promoted' }),
      makeExtract('ext-dropped', 'ch1', '已丢弃摘录', { status: 'dropped' }),
    ];
    const cards = [
      makeCard('c-ext', 'ch1', {
        extract_id: 'ext-1',
        kind: 'cloze',
        front: '在 {{c1::遗忘临界点}} 主动提取最有效',
      }),
      makeCard('c-direct', 'ch1', {
        kind: 'qa',
        front: '本课核心收获是什么？',
        back: '用主动提取替代反复重读',
      }),
    ];

    const tree = buildLibraryTree(tList, 'manual', cards, { includeCards: true, extracts });
    const rows = visibleLibraryRows(tree, new Set(allExpandableIds(tree)));
    assert.deepEqual(
      rows.map((r) => [r.depth, r.node.kind, r.node.id]),
      [
        [0, 'folder', 'root'],
        [1, 'document', 'ch1'],
        [2, 'extract', 'child-promoted'],
        [2, 'extract', 'ext-1'],
        [3, 'extract', 'ext-1-sub'],
        [3, 'card', 'c-ext'],
        [2, 'card', 'c-direct'],
      ],
    );
    assert.equal(tree[0].cardCount, 2, '挂接在摘录下的卡片不重复计入文档卡片数');

    const hitByNote = filterLibraryTree(tree, '主动提取原理');
    assert.equal(hitByNote[0].children[0].children[0].id, 'ext-1');
  });

  it('formatCardTreeLabel 正确格式化挖空卡（去语法且含提示词）、问答卡、词卡与图像遮挡卡', () => {
    const clozeLabel = formatCardTreeLabel(
      makeCard('c1', 't1', {
        kind: 'cloze',
        cloze_index: 1,
        front: 'SuperMemo 的核心是 {{c1::渐进阅读::IR}}',
      }),
    );
    assert.equal(clozeLabel.tag, 'c1');
    assert.equal(clozeLabel.answerPreview, '渐进阅读');
    assert.ok(clozeLabel.title.includes('渐进阅读'));
    assert.ok(!clozeLabel.title.includes('{{c1::'), '挖空语法已清理');

    const qaLabel = formatCardTreeLabel(
      makeCard('q1', 't1', { kind: 'qa', front: '为什么要设 TODO 概念组？', back: '避免过度分类' }),
    );
    assert.equal(qaLabel.tag, '问');
    assert.equal(qaLabel.title, '为什么要设 TODO 概念组？');
    assert.equal(qaLabel.answerPreview, '避免过度分类');

    const occLabel = formatCardTreeLabel(
      makeCard('o1', 't1', {
        kind: 'occlusion',
        front: '{"imageUrl":"/img.png","masks":[]}',
        back: '大脑皮层分区图',
      }),
    );
    assert.equal(occLabel.tag, '图');
    assert.equal(occLabel.title, '大脑皮层分区图');
  });
});
