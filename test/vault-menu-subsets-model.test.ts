import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  Card,
  ExternalImportResult,
  RevisionEntityType,
  SubsetField,
  SubsetRule,
  Topic,
  VaultFileNode,
  VaultStatus,
} from '../shared/types.ts';
import {
  buildLibraryTreeMenuEntries,
  collapseMenuSeparators,
  computeMenuPosition,
  type MenuEntry,
} from '../src/app/libraryTreeMenuModel.ts';
import type { LibraryNode } from '../src/app/treeModel.ts';
import {
  appendRuleForTarget,
  defaultRuleForField,
  defaultRulesForTarget,
  formatSubsetRule,
  normalizeRuleOperator,
  parseSubsetRuleValue,
  validOpsForField,
} from '../src/features/memory/plannerSubsetsModel.ts';
import {
  deriveImportDeckName,
  filterVaultFiles,
  formatImportSummary,
  formatVaultStatusSummary,
} from '../src/features/studio/vaultStudioModel.ts';

function makeVaultFile(overrides: Partial<VaultFileNode>): VaultFileNode {
  return {
    rel_path: 'reading/default.md',
    kind: 'reading',
    tier: 'L2',
    title: 'Default Title',
    entity_id: 'entity-1',
    size_bytes: 512,
    updated_at: 1_770_000_000_000,
    ...overrides,
  };
}

function makeVaultStatus(overrides: Partial<VaultStatus> = {}): VaultStatus {
  return {
    vault_dir: '/vault/lectio',
    total_md_files: 42,
    overview_count: 4,
    inbox_count: 5,
    reading_count: 20,
    notes_count: 13,
    raw_count: 3,
    assets_count: 2,
    has_agents_md: true,
    has_index_md: true,
    has_log_md: true,
    last_synced_at: null,
    files: [],
    ...overrides,
  };
}

function makeTopic(id: string, overrides: Partial<Topic> = {}): Topic {
  return {
    id,
    numeric_deck_id: 1,
    parent_id: null,
    title: `Topic ${id}`,
    body: 'Body text',
    source_kind: 'markdown',
    source_path: null,
    reference: '',
    is_folder: 0,
    is_concept: 0,
    tree_order: 0,
    priority: 50,
    a_factor: 2.0,
    interval_days: 3,
    due_at: 1_770_000_000_000,
    read_at: null,
    read_offset: 0,
    read_point_text: null,
    review_count: 1,
    dwell_ms: 10_000,
    pinned: 0,
    status: 'open',
    created_at: 1_760_000_000_000,
    updated_at: 1_765_000_000_000,
    last_edited_at: 0,
    extract_count: 0,
    card_count: 0,
    ...overrides,
  };
}

function makeCard(id: string, topicId: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    numeric_id: 101,
    topic_id: topicId,
    extract_id: null,
    note_id: null,
    numeric_note_id: null,
    numeric_deck_id: 1,
    deck_name: 'Default',
    kind: 'cloze',
    cloze_index: 1,
    sync_key: null,
    front: 'The {{c1::mitochondria}} is the powerhouse.',
    back: 'mitochondria',
    context_breadcrumb: null,
    block_uid: null,
    vocab_word_id: null,
    reference: null,
    state: 0,
    due_at: 1_770_000_000_000,
    stability: null,
    difficulty: null,
    fsrs_retrievability: null,
    rwkv_recall: null,
    rwkv_interval_days: null,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    suspended: 0,
    snoozed_until: 0,
    created_at: 1_760_000_000_000,
    ...overrides,
  };
}

function makeTopicNode(
  id: string,
  topicOverrides: Partial<Topic> = {},
  nodeOverrides: Partial<LibraryNode> = {},
): LibraryNode {
  const topic = makeTopic(id, topicOverrides);
  return {
    kind: topic.is_folder ? 'folder' : 'document',
    id,
    title: topic.title,
    topic,
    children: [],
    docCount: topic.is_folder ? 0 : 1,
    cardCount: 0,
    extractCount: 0,
    ...nodeOverrides,
  };
}

function makeCardNode(
  cardId: string,
  parentTopicId?: string,
  nodeOverrides: Partial<LibraryNode> = {},
): LibraryNode {
  const topic = makeTopic(parentTopicId ?? 'topic-orphan');
  const card = makeCard(cardId, topic.id);
  return {
    kind: 'card',
    id: card.id,
    title: `Card ${cardId}`,
    topic,
    card,
    cardKind: 'cloze',
    parentTopicId,
    children: [],
    docCount: 0,
    cardCount: 1,
    extractCount: 0,
    ...nodeOverrides,
  };
}

function assertSeparatorInvariants(entries: readonly MenuEntry[]): void {
  if (entries.length === 0) return;
  assert.notEqual(entries[0]?.kind, 'sep');
  assert.notEqual(entries[entries.length - 1]?.kind, 'sep');
  for (let i = 1; i < entries.length; i += 1) {
    assert.ok(!(entries[i - 1]?.kind === 'sep' && entries[i]?.kind === 'sep'));
  }
}

describe('vaultStudioModel', () => {
  const sampleFiles: VaultFileNode[] = [
    makeVaultFile({ rel_path: 'INDEX.md', kind: 'guide', tier: 'L0', title: 'Vault Index' }),
    makeVaultFile({ rel_path: 'AGENTS.md', kind: 'guide', tier: 'SCHEMA', title: 'Schema Rules' }),
    makeVaultFile({ rel_path: 'LOG.md', kind: 'guide', tier: 'LOG', title: 'Sync Log' }),
    makeVaultFile({ rel_path: 'reading/_overview.md', kind: 'overview', tier: 'L1', title: 'Reading Overview' }),
    makeVaultFile({ rel_path: 'reading/FSRS-Notes.md', kind: 'reading', tier: 'L2', title: 'Memory Retention' }),
    makeVaultFile({ rel_path: 'notes/Atomic-Graph.md', kind: 'note', tier: 'L2', title: 'Graph Theory' }),
    makeVaultFile({ rel_path: 'inbox/Quick-Clip.md', kind: 'inbox', tier: 'L2', title: 'Unsorted Draft' }),
    makeVaultFile({ rel_path: 'raw/Paper.pdf', kind: 'raw', tier: 'RAW', title: 'Original Paper' }),
    makeVaultFile({ rel_path: 'assets/Diagram.png', kind: 'asset', tier: 'ASSET', title: 'Architecture Chart' }),
  ];

  it('filterVaultFiles covers all 7 filters accurately', () => {
    assert.deepEqual(filterVaultFiles(sampleFiles, 'all', '').map((f) => f.rel_path), sampleFiles.map((f) => f.rel_path));
    assert.deepEqual(filterVaultFiles(sampleFiles, 'L0', '').map((f) => f.rel_path), ['INDEX.md', 'AGENTS.md', 'LOG.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'L1', '').map((f) => f.rel_path), ['reading/_overview.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'reading', '').map((f) => f.rel_path), ['reading/FSRS-Notes.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'notes', '').map((f) => f.rel_path), ['notes/Atomic-Graph.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'inbox', '').map((f) => f.rel_path), ['inbox/Quick-Clip.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'raw', '').map((f) => f.rel_path), ['raw/Paper.pdf', 'assets/Diagram.png']);
  });

  it('filterVaultFiles handles case-insensitive path/title search, whitespace queries, and empty lists', () => {
    assert.deepEqual(filterVaultFiles(sampleFiles, 'all', 'fsrs').map((f) => f.rel_path), ['reading/FSRS-Notes.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'all', '  GRAPH THEORY  ').map((f) => f.rel_path), ['notes/Atomic-Graph.md']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'raw', 'CHART').map((f) => f.rel_path), ['assets/Diagram.png']);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'reading', 'graph'), []);
    assert.deepEqual(filterVaultFiles(sampleFiles, 'L0', '   \t\n  ').map((f) => f.rel_path), ['INDEX.md', 'AGENTS.md', 'LOG.md']);
    assert.deepEqual(filterVaultFiles([], 'all', ''), []);
  });

  it('deriveImportDeckName handles default, empty/whitespace, custom decks, multi-dots, and extensionless files', () => {
    assert.equal(deriveImportDeckName('biology.tsv', '外部导入'), 'biology');
    assert.equal(deriveImportDeckName('clippings.txt', ''), 'clippings');
    assert.equal(deriveImportDeckName('anki.backup.v2.json', '   \t '), 'anki.backup.v2');
    assert.equal(deriveImportDeckName('MyClippings', '外部导入'), 'MyClippings');
    assert.equal(deriveImportDeckName('.tsv', '外部导入'), '外部导入');
    assert.equal(deriveImportDeckName('ignored.tsv', '自定义牌组'), '自定义牌组');
  });

  it('formatImportSummary and formatVaultStatusSummary format accurately', () => {
    const res: ExternalImportResult = {
      format: 'anki-tsv',
      created_topics: 3,
      created_extracts: 1,
      created_cards: 12,
      imported_revlogs: 45,
      warnings: [],
    };
    const summary = formatImportSummary(res);
    assert.ok(summary.includes('Anki 表格'));
    assert.ok(summary.includes('+3 篇文章'));
    assert.ok(summary.includes('+12 张卡'));
    assert.ok(summary.includes('+45 条复习记录'));

    assert.equal(formatVaultStatusSummary(null, () => '刚刚'), '正在读取本地文件夹状态…');
    assert.ok(formatVaultStatusSummary(makeVaultStatus({ last_synced_at: null }), () => '刚刚').includes('尚未同步'));
    assert.ok(formatVaultStatusSummary(makeVaultStatus({ last_synced_at: 1000 }), () => '3 分钟前').includes('3 分钟前'));
  });
});

describe('libraryTreeMenuModel', () => {
  it('computeMenuPosition clamps negative, NaN, Infinity, tiny viewports, and oversized coordinates', () => {
    assert.deepEqual(computeMenuPosition(-50, -100, 1280, 800), { popX: 8, popY: 8 });
    assert.deepEqual(computeMenuPosition(200, 150, 1280, 800), { popX: 200, popY: 150 });
    assert.deepEqual(computeMenuPosition(2000, 2000, 1280, 800), { popX: 1036, popY: 320 });
    assert.deepEqual(computeMenuPosition(100, 100, 200, 300), { popX: 8, popY: 8 });
    assert.deepEqual(computeMenuPosition(Number.NaN, Number.POSITIVE_INFINITY, 1280, 800), { popX: 8, popY: 8 });
    assert.deepEqual(computeMenuPosition(50, 50, Number.NaN, Number.NaN), { popX: 8, popY: 8 });
  });

  it('collapseMenuSeparators strips leading, trailing, consecutive, and all-separator lists', () => {
    const sep = (id: string): MenuEntry => ({ kind: 'sep', id });
    const item = (id: string, label: string): MenuEntry => ({ kind: 'item', id, label, action: () => {} });

    assert.deepEqual(collapseMenuSeparators([]), []);
    assert.deepEqual(collapseMenuSeparators([sep('s1'), sep('s2')]), []);

    const collapsed = collapseMenuSeparators([
      sep('l1'),
      sep('l2'),
      item('a', 'A'),
      sep('m1'),
      sep('m2'),
      item('b', 'B'),
      sep('t1'),
    ]);
    assert.deepEqual(collapsed.map((e) => (e.kind === 'item' ? e.label : 'SEP')), ['A', 'SEP', 'B']);
    assertSeparatorInvariants(collapsed);
  });

  it('buildLibraryTreeMenuEntries handles card nodes without orphan separators', () => {
    const calls: Array<{ name: string; args: unknown[] }> = [];
    const cardNode = makeCardNode('card-1', 'topic-parent-1');
    const baseHandlers = {
      onReviewBranch: () => {},
      onNewChildDoc: () => {},
      onNewSubFolder: () => {},
      onTogglePinned: () => {},
      onEditPriority: () => {},
      onStartRename: () => {},
      onRequestDelete: () => {},
    };

    const fullEntries = buildLibraryTreeMenuEntries(cardNode, {
      ...baseHandlers,
      onInspectCardNode: (n) => calls.push({ name: 'inspect', args: [n] }),
      onPracticeCardNode: (n) => calls.push({ name: 'practice', args: [n] }),
      onOpenHistory: (t, id, title) => calls.push({ name: 'history', args: [t, id, title] }),
      onOpenParameters: (n) => calls.push({ name: 'params', args: [n] }),
      onMoveElement: (n) => calls.push({ name: 'move', args: [n] }),
      onOpenCardParent: (tid) => calls.push({ name: 'parent', args: [tid] }),
      onDeleteCardNode: (n) => calls.push({ name: 'delete', args: [n] }),
    });
    assertSeparatorInvariants(fullEntries);
    const items = fullEntries.filter((e) => e.kind === 'item');
    assert.equal(items.length, 7);
    assert.equal(items[items.length - 1]?.danger, true);
    for (const entry of items) entry.action();
    assert.deepEqual(calls, [
      { name: 'inspect', args: [cardNode] },
      { name: 'practice', args: [cardNode] },
      { name: 'history', args: ['card', 'card-1', 'Card card-1'] },
      { name: 'params', args: [cardNode] },
      { name: 'move', args: [cardNode] },
      { name: 'parent', args: ['topic-parent-1'] },
      { name: 'delete', args: [cardNode] },
    ]);

    const deleteOnly = buildLibraryTreeMenuEntries(makeCardNode('card-2', undefined), {
      ...baseHandlers,
      onDeleteCardNode: () => {},
    });
    assertSeparatorInvariants(deleteOnly);
    assert.equal(deleteOnly.length, 1);
    assert.equal(deleteOnly[0]?.kind, 'item');
  });

  it('buildLibraryTreeMenuEntries hides document-only actions on folders and clamps priority Top%', () => {
    const folderNode = makeTopicNode('folder-1', { is_folder: 1, priority: 40 });
    const baseHandlers = {
      onReviewBranch: () => {},
      onNewChildDoc: () => {},
      onNewSubFolder: () => {},
      onTogglePinned: () => {},
      onEditPriority: () => {},
      onStartRename: () => {},
      onRequestDelete: () => {},
    };
    const folderEntries = buildLibraryTreeMenuEntries(folderNode, {
      ...baseHandlers,
      onOpenHistory: () => { throw new Error('folder must hide history'); },
      onToggleDismiss: () => { throw new Error('folder must hide dismiss'); },
      onDoneTopic: () => { throw new Error('folder must hide done'); },
    });
    assertSeparatorInvariants(folderEntries);
    const folderLabels = folderEntries.filter((e) => e.kind === 'item').map((e) => e.label);
    assert.ok(!folderLabels.includes('修改历史'));
    assert.ok(!folderLabels.some((l) => l.includes('阅读队列')));
    assert.ok(!folderLabels.includes('消化清空（保留子卡）'));

    const calls: string[] = [];
    const topicNode = makeTopicNode(
      'topic-1',
      { parent_id: 'root', title: 'Quantum', status: 'done', is_concept: 1, pinned: 1, priority: 125 },
      { children: [makeTopicNode('child-1')] },
    );
    const topicEntries = buildLibraryTreeMenuEntries(topicNode, {
      ...baseHandlers,
      activeHookTopicId: 'topic-1',
      isHoisted: true,
      onHoistBranch: () => calls.push('hoist'),
      onExpandBranchOnly: () => calls.push('expand'),
      onOpenHistory: (t: RevisionEntityType, id: string) => calls.push(`${t}:${id}`),
      onToggleDismiss: () => calls.push('dismiss'),
      onToggleConcept: () => calls.push('concept'),
      onSetHook: () => calls.push('hook'),
    });
    assertSeparatorInvariants(topicEntries);
    const labels = topicEntries.filter((e) => e.kind === 'item').map((e) => e.label);
    assert.ok(labels.includes('退出分支聚焦'));
    assert.ok(labels.includes('仅展开当前分支'));
    assert.ok(labels.includes('恢复到阅读队列 (⌃D)'));
    assert.ok(labels.includes('取消概念节点'));
    assert.ok(labels.includes('取消默认收纳点'));
    assert.ok(labels.includes('取消置顶'));
    assert.ok(labels.includes('优先级 (P125 · Top 0%)'));
    for (const entry of topicEntries) {
      if (entry.kind === 'item') entry.action();
    }
    assert.deepEqual(calls, ['hoist', 'expand', 'topic:topic-1', 'dismiss', 'concept', 'hook']);
  });
});

describe('plannerSubsetsModel', () => {
  it('validOpsForField and defaultRuleForField stay mutually consistent', () => {
    const fields: SubsetField[] = [
      'priority',
      'a_factor',
      'review_count',
      'days_since_read',
      'status',
      'title_contains',
      'lapses',
      'reps',
      'retrievability',
      'kind',
      'suspended',
    ];
    for (const field of fields) {
      const rule = defaultRuleForField(field);
      assert.ok(validOpsForField(field).includes(rule.op));
    }
    assert.deepEqual(defaultRulesForTarget('topics'), [{ field: 'priority', op: 'gte', value: 70 }]);
    assert.deepEqual(defaultRulesForTarget('cards'), [{ field: 'lapses', op: 'gte', value: 1 }]);
    assert.deepEqual(appendRuleForTarget('topics'), { field: 'a_factor', op: 'lte', value: 2.2 });
    assert.deepEqual(appendRuleForTarget('cards'), { field: 'reps', op: 'gte', value: 1 });
  });

  it('normalizeRuleOperator, parseSubsetRuleValue, and formatSubsetRule handle edge cases', () => {
    assert.equal(normalizeRuleOperator({ field: 'priority', op: 'contains', value: 10 }), 'gte');
    assert.equal(normalizeRuleOperator({ field: 'kind', op: 'neq', value: 'qa' }), 'neq');
    assert.equal(normalizeRuleOperator({ field: 'title_contains', op: 'eq', value: 'x' }), 'contains');

    assert.equal(parseSubsetRuleValue('priority', '75'), 75);
    assert.equal(parseSubsetRuleValue('a_factor', '2.25'), 2.25);
    assert.equal(parseSubsetRuleValue('priority', ''), '');
    assert.equal(parseSubsetRuleValue('priority', '   '), '   ');
    assert.equal(parseSubsetRuleValue('priority', 'Infinity'), 'Infinity');
    assert.equal(parseSubsetRuleValue('priority', 'NaN'), 'NaN');
    assert.equal(parseSubsetRuleValue('title_contains', '42'), '42');
    assert.equal(parseSubsetRuleValue('status', '100'), '100');

    assert.equal(formatSubsetRule({ field: 'kind', op: 'eq', value: 'cloze' }), '卡片类型 = 挖空卡');
    assert.equal(formatSubsetRule({ field: 'retrievability', op: 'lte', value: 85 }), '当前回忆率 <= 85%');
    assert.equal(
      formatSubsetRule({ field: 'kind', op: 'eq', value: 'custom_kind' } as SubsetRule),
      '卡片类型 = custom_kind',
    );
  });
});
