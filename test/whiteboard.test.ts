import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../server/db/migrations.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  createInitialWhiteboardState,
  whiteboardReducer,
} from '../src/features/whiteboard/whiteboardMachine.ts';
import {
  computeBezierEdgePath,
  computeFitViewport,
  getVisibleWorldRect,
  rectsIntersect,
  WHITEBOARD_KILL_DATE,
} from '../src/features/whiteboard/whiteboardTypes.ts';
import { withTempDir } from './helpers.ts';

describe('Wave H2 Infinite Spatial Whiteboard — Schema v22, Batch API & FSM', () => {
  it('runs migration v22 idempotently and verifies strictly 4 whiteboard tables', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    runMigrations(db);
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'whiteboard%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.deepEqual(tables, [
      'whiteboard_edges',
      'whiteboard_items',
      'whiteboard_sections',
      'whiteboards',
    ]);
    db.close();
  });

  it('supports nested subboards, atomic batch CRUD, one-card-multi-board ref lookup, and fail-closed guards', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const noteRes = await store.createNote({ title: '空间记忆节点', body: '核心定义 :: 空间锚点' });
        const root = store.createWhiteboard({ title: '主白板' });
        const child = store.createWhiteboard({ title: '嵌套子白板', parent_id: root.board.id });

        assert.throws(
          () => store.updateWhiteboard(root.board.id, { parent_id: child.board.id }),
          /循环引用/,
        );

        const detail = store.applyWhiteboardBatch(root.board.id, {
          upsert_items: [
            { id: 'wbi_a', kind: 'card', ref_id: noteRes.note.id, x: 100, y: 120, width: 280, height: 180, color: 'yellow' },
            { id: 'wbi_b', kind: 'subboard', ref_id: child.board.id, x: 460, y: 120, width: 260, height: 140, color: 'purple', content: '嵌套子白板' },
          ],
          upsert_sections: [
            { id: 'wbs_1', title: '分组一', x: 60, y: 80, width: 700, height: 260, color: 'blue' },
          ],
          upsert_edges: [
            { id: 'wbe_1', source_item_id: 'wbi_a', target_item_id: 'wbi_b', label: '展开子图', color: 'blue' },
          ],
          viewport: { x: 40, y: 30, zoom: 1.1 },
        });

        assert.equal(detail.items.length, 2);
        assert.equal(detail.sections.length, 1);
        assert.equal(detail.edges.length, 1);
        assert.equal(detail.children.length, 1);
        assert.equal(detail.board.viewport_zoom, 1.1);

        store.applyWhiteboardBatch(child.board.id, {
          upsert_items: [
            { id: 'wbi_c', kind: 'card', ref_id: noteRes.note.id, x: 40, y: 40, width: 280, height: 180, color: 'green' },
          ],
        });
        const refs = store.listWhiteboardsForRef('card', noteRes.note.id);
        assert.equal(refs.boards.length, 2, 'vacuous-truth guard: card must appear on both boards');

        assert.throws(
          () =>
            store.applyWhiteboardBatch(root.board.id, {
              upsert_edges: [{ source_item_id: 'wbi_a', target_item_id: 'wbi_a' }],
            }),
          /必须不同/,
        );
        assert.throws(
          () =>
            store.applyWhiteboardBatch(root.board.id, {
              upsert_edges: [{ source_item_id: 'wbi_a', target_item_id: 'wbi_ghost' }],
            }),
          /不存在/,
        );
        assert.equal(store.getWhiteboard(root.board.id).edges.length, 1);
      } finally {
        await store.close();
      }
    }, 'wb-store');
  });

  it('executes explicit FSM transitions, auto-expanding sections, alignment, undo/redo, and 100-card viewport culling', () => {
    assert.match(WHITEBOARD_KILL_DATE, /^\d{4}-\d{2}-\d{2}$/);
    const now = Date.now();
    const items = Array.from({ length: 100 }, (_, i) => ({
      id: `wbi_${i}`,
      board_id: 'wbd_perf',
      kind: 'text' as const,
      ref_id: null,
      x: (i % 10) * 340,
      y: Math.floor(i / 10) * 240,
      width: 280,
      height: 180,
      color: 'default' as const,
      content: `Card ${i}`,
      z_index: i,
      collapsed: false,
      created_at: now,
      updated_at: now,
    }));

    let s = createInitialWhiteboardState();
    s = whiteboardReducer(s, {
      type: 'LOAD_BOARD',
      detail: {
        board: {
          id: 'wbd_perf',
          title: '100-Card Benchmark',
          parent_id: null,
          viewport_x: 0,
          viewport_y: 0,
          viewport_zoom: 1,
          item_count: 100,
          section_count: 1,
          edge_count: 0,
          created_at: now,
          updated_at: now,
        },
        items,
        sections: [
          {
            id: 'wbs_1',
            board_id: 'wbd_perf',
            title: 'Auto Section',
            x: 0,
            y: 0,
            width: 320,
            height: 220,
            color: 'blue',
            z_index: 1,
            created_at: now,
            updated_at: now,
          },
        ],
        edges: [],
        children: [],
      },
    });
    assert.equal(s.items.length, 100, 'vacuous-truth guard: 100 cards loaded');

    const visRect = getVisibleWorldRect({ x: 0, y: 0, zoom: 1 }, 1440, 900, 120);
    const visibleCount = s.items.filter((it) => rectsIntersect(visRect, it)).length;
    assert.ok(visibleCount > 0 && visibleCount < 50, `expected culled subset (0 < ${visibleCount} < 50)`);

    s = whiteboardReducer(s, { type: 'BEGIN_DRAG', itemIds: ['wbi_0'] });
    assert.equal(s.mode, 'dragging_items');
    s = whiteboardReducer(s, { type: 'MOVE_ITEMS', deltas: { wbi_0: { x: 240, y: 160 } } });
    s = whiteboardReducer(s, { type: 'END_DRAG' });
    assert.equal(s.mode, 'idle');
    assert.ok(s.sections[0]!.width > 320, 'section must auto-expand horizontally');

    s = whiteboardReducer(s, { type: 'SELECT_ITEMS', ids: ['wbi_0', 'wbi_1', 'wbi_2'] });
    s = whiteboardReducer(s, { type: 'ALIGN_SELECTED', op: 'top' });
    assert.equal(s.items[1]!.y, s.items[0]!.y);
    s = whiteboardReducer(s, { type: 'UNDO' });
    assert.equal(s.items[0]!.x, 240);
    s = whiteboardReducer(s, { type: 'REDO' });
    assert.equal(s.items[1]!.y, s.items[0]!.y);

    const curve = computeBezierEdgePath({ x: 0, y: 0 }, { x: 300, y: 120 });
    assert.ok(curve.d.startsWith('M ') && Number.isFinite(curve.mid.x));
    const fit = computeFitViewport(items, 1440, 900);
    assert.ok(fit.zoom >= 0.2 && fit.zoom <= 2.5);
  });

  it('cascades orphan edge deletion when applyWhiteboardBatch deletes items even with foreign_keys OFF', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const board = store.createWhiteboard({ title: '边级联清理测试' });
        store.applyWhiteboardBatch(board.board.id, {
          upsert_items: [
            { id: 'wbi_1', kind: 'text', x: 0, y: 0, content: 'A' },
            { id: 'wbi_2', kind: 'text', x: 300, y: 0, content: 'B' },
            { id: 'wbi_3', kind: 'text', x: 600, y: 0, content: 'C' },
          ],
          upsert_edges: [
            { id: 'wbe_12', source_item_id: 'wbi_1', target_item_id: 'wbi_2', label: 'A->B' },
            { id: 'wbe_23', source_item_id: 'wbi_2', target_item_id: 'wbi_3', label: 'B->C' },
            { id: 'wbe_13', source_item_id: 'wbi_1', target_item_id: 'wbi_3', label: 'A->C' },
          ],
        });

        store.db.exec('PRAGMA foreign_keys = OFF;');
        const afterDelete = store.applyWhiteboardBatch(board.board.id, {
          delete_item_ids: ['wbi_2'],
        });
        store.db.exec('PRAGMA foreign_keys = ON;');

        assert.deepEqual(
          afterDelete.items.map((it) => it.id),
          ['wbi_1', 'wbi_3'],
        );
        assert.equal(afterDelete.edges.length, 1);
        assert.equal(afterDelete.edges[0]!.id, 'wbe_13');
        assert.equal(afterDelete.board.edge_count, 1);

        const reloaded = store.getWhiteboard(board.board.id);
        assert.equal(reloaded.edges.length, 1);
        assert.ok(
          reloaded.edges.every((e) => e.source_item_id !== 'wbi_2' && e.target_item_id !== 'wbi_2'),
        );
      } finally {
        await store.close();
      }
    }, 'wb-orphan-edges');
  });

  it('atomically re-parents child subboards and removes subboard ref items and edges on deleteWhiteboard', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const root = store.createWhiteboard({ title: '根白板' });
        const mid = store.createWhiteboard({ title: '中间子白板', parent_id: root.board.id });
        const leaf = store.createWhiteboard({ title: '叶子子白板', parent_id: mid.board.id });

        store.applyWhiteboardBatch(root.board.id, {
          upsert_items: [
            { id: 'wbi_root_note', kind: 'text', x: 0, y: 0, content: '概述' },
            { id: 'wbi_sub_mid', kind: 'subboard', ref_id: mid.board.id, x: 320, y: 0, content: '中间子白板' },
          ],
          upsert_edges: [
            { id: 'wbe_root_sub', source_item_id: 'wbi_root_note', target_item_id: 'wbi_sub_mid' },
          ],
        });

        store.deleteWhiteboard(mid.board.id);

        const leafAfterMidDelete = store.getWhiteboard(leaf.board.id);
        assert.equal(leafAfterMidDelete.board.parent_id, root.board.id);

        const rootAfterMidDelete = store.getWhiteboard(root.board.id);
        assert.deepEqual(
          rootAfterMidDelete.items.map((it) => it.id),
          ['wbi_root_note'],
        );
        assert.equal(rootAfterMidDelete.edges.length, 0);
        assert.equal(rootAfterMidDelete.board.edge_count, 0);

        store.deleteWhiteboard(root.board.id);
        const leafAfterRootDelete = store.getWhiteboard(leaf.board.id);
        assert.equal(leafAfterRootDelete.board.parent_id, null);
      } finally {
        await store.close();
      }
    }, 'wb-delete-reparent');
  });

  it('guards useWhiteboardController initial load and debounce effects against unstable dependency resets', () => {
    const src = fs.readFileSync(
      new URL('../src/features/whiteboard/useWhiteboardController.ts', import.meta.url),
      'utf8',
    );
    const previewIdx = src.indexOf('buildVirtualStarterWhiteboard(');
    assert.ok(previewIdx > 0, 'buildVirtualStarterWhiteboard call must exist');
    assert.equal(src.includes('seedStarterWhiteboard('), false, 'read path must not silently seed starter whiteboard');
    const effectStart = src.lastIndexOf('useEffect(', previewIdx);
    const depsMatch = src.slice(effectStart).match(/\}\s*,\s*\[([^\]]*)\]\s*\);/);
    assert.ok(depsMatch !== null, 'initial load useEffect dependency array must exist');
    const deps = depsMatch[1]!
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.ok(!deps.includes('topics'), `initial load deps must not include topics: ${deps.join(', ')}`);
    assert.ok(!deps.includes('notes'), `initial load deps must not include notes: ${deps.join(', ')}`);
    assert.ok(src.includes('topicsRef.current') && src.includes('notesRef.current'));
    assert.ok(src.includes('await flushBatch()'));

    const debounceIdx = src.indexOf('flushBatchRef.current()');
    assert.ok(debounceIdx > 0, 'debounced flushBatchRef call must exist');
    const debounceStart = src.lastIndexOf('useEffect(', debounceIdx);
    const debounceDepsMatch = src.slice(debounceStart).match(/\}\s*,\s*\[([^\]]*)\]\s*\);/);
    assert.ok(debounceDepsMatch !== null, 'debounce useEffect dependency array must exist');
    const debounceDeps = debounceDepsMatch[1]!
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.deepEqual(debounceDeps, ['state.boardId', 'state.dirtyVersion']);
  });

  it('enforces Whiteboard v2 P0 layout, hover, overflow, edge-label, section, and breadcrumb invariants', () => {
    const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    const css = read('../src/styles/workbench.css');
    const edgeTsx = read('../src/features/whiteboard/WhiteboardEdgeSvg.tsx');
    const cardTsx = read('../src/features/whiteboard/WhiteboardCardNode.tsx');
    const rule = (sel: string) =>
      [...css.matchAll(new RegExp(`(?:^|[}{\\s,])${sel}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join('\n');

    const ws = rule('\\.wb-workspace');
    assert.match(ws, /(?:^|;|\s)flex(?:-grow)?\s*:/);
    assert.match(ws, /min-height\s*:\s*0\b/);
    assert.doesNotMatch(ws, /height\s*:\s*calc\(\s*100d?vh\s*-\s*var\(--topbar-h/);

    assert.match(css, /\.wb-card-actions[^{]*\{[^}]*opacity\s*:\s*0\b[^}]*pointer-events\s*:\s*none\b/);
    for (const s of ['.wb-card:hover', '.wb-card:focus-within', '.wb-card.is-selected', '.wb-card.is-connect-src']) {
      assert.match(css, new RegExp(`${s.replace(/\./g, '\\.')}\\s+\\.wb-card-actions[^{]*\\{[^}]*opacity\\s*:\\s*1\\b`));
    }
    assert.match(css, /@media[^{]*pointer\s*:\s*coarse[^{]*\{[\s\S]*?\.wb-card-actions[^{]*\{[^}]*opacity\s*:\s*1\b/);

    const preview = rule('\\.wb-card-preview');
    for (const p of [/flex\s*:\s*1\s+1\s+auto\b/, /min-height\s*:\s*0\b/, /overflow\s*:\s*hidden\b/]) {
      assert.match(preview, p);
    }
    assert.match(css, /\.wb-card-body\.is-overflowing\s+\.wb-card-preview\s*\{[^}]*mask-image\s*:/);
    assert.match(css, /\.wb-card-body\.is-overflowing\s+\.wb-card-fade\s*\{[^}]*opacity\s*:\s*1\b/);
    assert.match(rule('\\.wb-card-resize'), /position\s*:\s*absolute\b/);
    for (const c of ['wb-card-actions', 'wb-card-preview', 'is-overflowing', 'wb-card-fade', 'wb-card-resize']) {
      assert.match(cardTsx, new RegExp(c));
    }

    assert.doesNotMatch(edgeTsx, /<rect\b|wb-edge-label-bg/);
    assert.doesNotMatch(css, /wb-edge-label-bg/);
    assert.match(edgeTsx, /wb-edge-label-text/);
    assert.match(rule('\\.wb-edge-label-text'), /paint-order\s*:\s*stroke\s+fill\b/);

    const sec = rule('\\.wb-section');
    const mix = sec.match(/background\s*:\s*color-mix\(\s*in\s+srgb\s*,\s*[^;]*?(\d+(?:\.\d+)?)%/);
    assert.ok(mix && Number(mix[1]) <= 25);
    assert.match(sec, /border\s*:\s*1px\b/);

    const crumb = rule('\\.wb-crumb-btn');
    assert.doesNotMatch(css, /\.wb-crumb-btn[^{]*\{[^}]*display\s*:\s*inline-flex\b/);
    for (const p of [/display\s*:\s*block\b/, /overflow\s*:\s*hidden\b/, /text-overflow\s*:\s*ellipsis\b/, /white-space\s*:\s*nowrap\b/, /max-width\s*:/]) {
      assert.match(crumb, p);
    }
    assert.match(css, /\.wb-crumb-btn\.is-current\s*\{[^}]*max-width\s*:/);
  });
});
