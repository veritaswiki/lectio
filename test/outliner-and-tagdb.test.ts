import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  flattenVisibleOutliner,
  getZoomBreadcrumb,
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
} from '../shared/outliner.ts';
import type { AtomicNote, Card } from '../shared/types.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  createInitialOutlinerState,
  extractOutlinerAttributes,
  matchBranchCards,
  outlinerReducer,
} from '../src/features/outliner/outlinerMachine.ts';
import {
  OUTLINER_KILL_DATE,
  OUTLINER_TEMPLATES,
} from '../src/features/outliner/outlinerTypes.ts';
import {
  createInitialTagDbState,
  extractSyncCandidatesFromNotes,
  groupRowsForKanban,
  tagDbReducer,
} from '../src/features/tagdb/tagdbMachine.ts';
import { TAGDB_KILL_DATE } from '../src/features/tagdb/tagdbTypes.ts';

describe('Wave H3/R1 Outliner FSM & lossless Prose<->Outliner roundtrip', () => {
  it('verifies Kill Date 2026-12-27 and lossless Markdown <-> Outliner roundtrip', () => {
    assert.equal(OUTLINER_KILL_DATE, '2026-12-27');
    assert.equal(TAGDB_KILL_DATE, '2026-12-27');

    const md = [
      '- 认知架构',
      '  - Author:: {{Andy Clark}}',
      '  - 工作记忆容量有限',
      '    - 组块化降低内在负荷',
      '- {{[[TODO]]}} 复习今日卡片',
    ].join('\n');

    const seeded = parseMarkdownToOutliner('doc_1', md);
    assert.ok(seeded.length > 0, 'vacuous-truth guard: seeded nodes must be non-empty');
    let state = createInitialOutlinerState('doc_1', seeded);

    // Switch Outliner -> Prose -> Outliner without losing hierarchy or content
    state = outlinerReducer(state, { type: 'SET_VIEW_MODE', mode: 'prose' });
    assert.equal(state.viewMode, 'prose');
    assert.ok(state.proseDraft.includes('Author:: {{Andy Clark}}'));
    assert.ok(state.proseDraft.includes('    - 组块化降低内在负荷'));

    state = outlinerReducer(state, { type: 'SET_VIEW_MODE', mode: 'outliner' });
    assert.equal(state.viewMode, 'outliner');
    assert.equal(state.nodes.length, seeded.length);
    assert.equal(serializeOutlinerToMarkdown(state.nodes), md);

    const attrs = extractOutlinerAttributes(state.nodes);
    assert.ok(attrs.length > 0, 'vacuous-truth guard: attributes extracted');
    assert.equal(attrs[0]!.key, 'Author');
    assert.equal(attrs[0]!.hasCloze, true);
  });

  it('supports keyboard indent/outdent, collapse guide, Bullet Zoom breadcrumb, Focus Mode, ;; templates & Undo', () => {
    const seeded = parseMarkdownToOutliner('doc_2', '- 根节点\n- 兄弟节点');
    let state = createInitialOutlinerState('doc_2', seeded);
    assert.equal(state.nodes.length, 2);

    const rootId = state.nodes[0]!.id;
    const siblingId = state.nodes[1]!.id;

    // Indent sibling under root
    state = outlinerReducer(state, { type: 'INDENT_NODE', nodeId: siblingId });
    assert.equal(state.nodes.find((n) => n.id === siblingId)?.parent_id, rootId);

    // Collapse root hides its child in flattenVisibleOutliner
    state = outlinerReducer(state, { type: 'TOGGLE_COLLAPSE', nodeId: rootId });
    const visibleCollapsed = flattenVisibleOutliner(state.nodes, null);
    assert.equal(visibleCollapsed.length, 1);
    assert.equal(visibleCollapsed[0]!.hasChildren, true);

    // Expand and Zoom into root
    state = outlinerReducer(state, { type: 'TOGGLE_COLLAPSE', nodeId: rootId });
    state = outlinerReducer(state, { type: 'ZOOM_TO', nodeId: rootId });
    assert.equal(state.zoomRootId, rootId);
    const crumb = getZoomBreadcrumb(state.nodes, state.zoomRootId);
    assert.ok(crumb.length > 0, 'vacuous-truth guard: zoom breadcrumb non-empty');
    assert.equal(crumb[0]!.id, rootId);

    // Focus mode toggle
    state = outlinerReducer(state, { type: 'TOGGLE_FOCUS_MODE' });
    assert.equal(state.focusMode, true);

    // Edit-time `;;` triggers template picker and APPLY_TEMPLATE expands nodes
    state = outlinerReducer(state, {
      type: 'UPDATE_TEXT',
      nodeId: siblingId,
      text: ';;meta',
      caretOffset: 6,
    });
    assert.ok(state.templatePicker !== null);
    assert.equal(state.templatePicker.query, 'meta');

    const countBefore = state.nodes.length;
    state = outlinerReducer(state, {
      type: 'APPLY_TEMPLATE',
      nodeId: siblingId,
      template: OUTLINER_TEMPLATES[1]!,
    });
    assert.equal(state.templatePicker, null);
    assert.ok(state.nodes.length > countBefore, 'template expansion should add nodes');

    // Undo restores previous tree
    state = outlinerReducer(state, { type: 'UNDO' });
    assert.equal(state.nodes.length, countBefore);
  });

  it('matches zoomed branch cards for one-click branch review', () => {
    const nodes = parseMarkdownToOutliner(
      'note_branch',
      '- 分支A\n  - 记忆的{{稳定性}}决定间隔\n- 分支B\n  - 另一主题',
    );
    const branchA = nodes[0]!;
    const mockCards = [
      { id: 'c1', note_id: 'note_branch', topic_id: null, front: '记忆的{{c1::稳定性}}决定间隔', back: '稳定性' },
      { id: 'c2', note_id: 'note_branch', topic_id: null, front: '另一主题问题', back: '无关答案' },
    ] as unknown as Card[];

    const matched = matchBranchCards(nodes, branchA.id, 'note_branch', mockCards);
    assert.ok(matched.length > 0, 'vacuous-truth guard: matched branch cards non-empty');
    assert.equal(matched.length, 1);
    assert.equal(matched[0]!.id, 'c1');
  });
});

describe('Wave H3/R1 Tag Database FSM, Key:: Val sync & SQLite flashcard generation', () => {
  it('extracts Roam Key:: Val attributes from notes and groups Kanban lanes cleanly', () => {
    const schema = {
      id: 'tgs_book',
      tag_name: 'Book',
      description: '',
      columns: [
        { key: 'Author', label: '作者', type: 'text' as const, is_card_back: true },
        { key: 'Status', label: '状态', type: 'select' as const, is_card_back: false },
      ],
      row_count: 0,
      created_at: 1,
      updated_at: 1,
    };

    const notes = [
      {
        id: 'nte_1',
        title: 'Surfing Uncertainty',
        body: 'Author:: {{Andy Clark}}\nStatus:: 已读完\n概念 :: 不应混入属性',
        tags: 'Book',
      },
    ] as unknown as AtomicNote[];

    const candidates = extractSyncCandidatesFromNotes(schema, notes);
    assert.ok(candidates.length > 0, 'vacuous-truth guard: sync candidates non-empty');
    assert.equal(candidates[0]!.values.Author, 'Andy Clark');
    assert.equal(candidates[0]!.values.Status, '已读完');

    let state = createInitialTagDbState();
    state = tagDbReducer(state, { type: 'LOAD_SCHEMAS_OK', schemas: [schema] });
    assert.equal(state.activeSchemaId, schema.id);
    assert.equal(state.kanbanGroupKey, 'Status');

    const rows = [
      { id: 'r1', schema_id: schema.id, entity_id: 'nte_1', entity_type: 'note' as const, title: 'Book A', values: { Author: 'Clark', Status: '已读完' }, updated_at: 1 },
      { id: 'r2', schema_id: schema.id, entity_id: null, entity_type: 'custom' as const, title: 'Book B', values: { Author: 'Friston', Status: '阅读中' }, updated_at: 2 },
    ];
    state = tagDbReducer(state, { type: 'LOAD_ROWS_OK', rows });
    const lanes = groupRowsForKanban(state.rows, state.kanbanGroupKey);
    assert.ok(lanes.length >= 2, 'vacuous-truth guard: kanban lanes non-empty');
  });

  it('persists outliner blocks and generates flashcards from tag_schemas / tag_rows without new DB tables', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-h3-r1-'));
    const store = new SymbioteStore(tmpDir);
    await store.init();
    try {
      const noteRes = await store.createNote({
        title: '2026-12-06',
        body: '- Author:: {{Andy Clark}}\n- {{[[TODO]]}} 不生卡',
        tags: 'daily,Book',
      });
      assert.ok(noteRes.synced_cards.length === 1, 'Author:: {{Andy Clark}} generates 1 cloze card and TODO generates 0');

      const loadedNodes = store.getOutlinerDoc(noteRes.note.id);
      assert.ok(loadedNodes.length > 0, 'vacuous-truth guard: outliner blocks loaded');

      const schema = store.createTagSchema({
        tag_name: 'Book',
        description: '书目表',
        columns: [
          { key: 'Author', label: '作者', type: 'text', is_card_back: true },
          { key: 'Status', label: '状态', type: 'select', is_card_back: false },
        ],
      });
      const row = store.upsertTagRow(schema.id, {
        title: 'Surfing Uncertainty',
        entity_id: noteRes.note.id,
        values: { Author: 'Andy Clark', Status: '已读完' },
      });
      assert.equal(row.values.Author, 'Andy Clark');

      const gen = await store.generateCardsFromTagSchema(schema.id);
      assert.ok(gen.created_count > 0, 'vacuous-truth guard: generated cards must be non-empty');
      assert.equal(gen.cards[0]!.back, 'Andy Clark');
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('guards OutlinerWorkspace hydration effect against initialMarkdown dependency resets and stale docId saves', () => {
    const src = fs.readFileSync(
      new URL('../src/features/outliner/OutlinerWorkspace.tsx', import.meta.url),
      'utf8',
    );
    const hydrateIdx = src.indexOf('getOutlinerDoc(docId)');
    assert.ok(hydrateIdx > 0, 'getOutlinerDoc hydration call must exist');
    const effectStart = src.lastIndexOf('useEffect(', hydrateIdx);
    const depsMatch = src.slice(effectStart).match(/\}\s*,\s*\[([^\]]*)\]\s*\);/);
    assert.ok(depsMatch !== null, 'hydration useEffect dependency array must exist');
    const deps = depsMatch[1]!
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.ok(
      !deps.includes('initialMarkdown'),
      `hydration deps must not include initialMarkdown: ${deps.join(', ')}`,
    );
    assert.deepEqual(deps, ['docId', 'refreshRefCounts']);
    assert.ok(src.includes('initialMarkdownRef.current'));
    assert.ok(src.includes('activeDocIdRef.current === targetDocId'));
  });
});
