import assert from 'node:assert/strict';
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
});
