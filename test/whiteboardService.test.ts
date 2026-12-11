import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { runMigrations } from '../server/db/migrations.ts';
import type { StoreContext } from '../server/db/context.ts';
import {
  applyWhiteboardBatch,
  createWhiteboard,
  deleteWhiteboard,
  getWhiteboard,
  listWhiteboards,
  listWhiteboardsForRef,
  updateWhiteboard,
} from '../server/domains/whiteboardService.ts';
import { MAX_BATCH_OPS } from '../server/domains/whiteboardCodec.ts';
import { NotFoundError, ValidationError } from '../server/errors.ts';

function makeTestCtx(): { ctx: StoreContext; close: () => void } {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const ctx = {
    db,
    stmt(sql: string) {
      let s = cache.get(sql);
      if (!s) {
        s = db.prepare(sql);
        cache.set(sql, s);
      }
      return s;
    },
  } as unknown as StoreContext;
  return { ctx, close: () => db.close() };
}

describe('whiteboardService adversarial & boundary invariants', () => {
  it('enforces MAX_BATCH_OPS exact boundary (500 passes, 501 throws ValidationError)', () => {
    const { ctx, close } = makeTestCtx();
    try {
      const board = createWhiteboard(ctx, { title: 'Batch Boundary' });
      const items500 = Array.from({ length: MAX_BATCH_OPS }, (_, i) => ({
        id: `wbi_${i}`,
        kind: 'text' as const,
        x: i * 10,
        y: 0,
        content: `n${i}`,
      }));
      const ok = applyWhiteboardBatch(ctx, board.board.id, { upsert_items: items500 });
      assert.equal(ok.items.length, MAX_BATCH_OPS);

      const items501 = [...items500, { id: 'wbi_overflow', kind: 'text' as const, x: 0, y: 0 }];
      assert.throws(
        () => applyWhiteboardBatch(ctx, board.board.id, { upsert_items: items501 }),
        (err: unknown) => err instanceof ValidationError && /上限为 500/.test(err.message),
      );
      assert.equal(getWhiteboard(ctx, board.board.id).items.length, MAX_BATCH_OPS);
    } finally {
      close();
    }
  });

  it('rolls back mid-batch transaction atomically on edge validation failure and keeps connection healthy', () => {
    const { ctx, close } = makeTestCtx();
    try {
      const board = createWhiteboard(ctx, { title: 'Rollback Board' });
      const before = getWhiteboard(ctx, board.board.id);

      assert.throws(
        () =>
          applyWhiteboardBatch(ctx, board.board.id, {
            upsert_items: [{ id: 'wbi_transient', kind: 'text', x: 10, y: 20, content: 'should rollback' }],
            upsert_edges: [{ id: 'wbe_bad', source_item_id: 'wbi_transient', target_item_id: 'wbi_missing' }],
          }),
        (err: unknown) => err instanceof ValidationError && /不存在/.test(err.message),
      );

      const afterFail = getWhiteboard(ctx, board.board.id);
      assert.equal(afterFail.items.length, 0);
      assert.equal(afterFail.edges.length, 0);
      assert.equal(afterFail.board.updated_at, before.board.updated_at);

      const recovered = applyWhiteboardBatch(ctx, board.board.id, {
        upsert_items: [{ id: 'wbi_ok', kind: 'text', x: 5, y: 5, content: 'committed' }],
      });
      assert.equal(recovered.items.length, 1);
      assert.equal(recovered.items[0]!.id, 'wbi_ok');
    } finally {
      close();
    }
  });

  it('prevents cross-board item overwrite on ID collision and rejects cross-board edge endpoints', () => {
    const { ctx, close } = makeTestCtx();
    try {
      const boardA = createWhiteboard(ctx, { title: 'Board A' });
      const boardB = createWhiteboard(ctx, { title: 'Board B' });

      applyWhiteboardBatch(ctx, boardA.board.id, {
        upsert_items: [{ id: 'shared_id', kind: 'text', x: 100, y: 200, content: 'Owned by A' }],
      });

      applyWhiteboardBatch(ctx, boardB.board.id, {
        upsert_items: [{ id: 'shared_id', kind: 'text', x: 999, y: 999, content: 'Hijack attempt' }],
      });

      const aDetail = getWhiteboard(ctx, boardA.board.id);
      assert.equal(aDetail.items.length, 1);
      assert.equal(aDetail.items[0]!.content, 'Owned by A');
      assert.equal(aDetail.items[0]!.x, 100);

      assert.throws(
        () =>
          applyWhiteboardBatch(ctx, boardB.board.id, {
            upsert_items: [{ id: 'b_node', kind: 'text', x: 0, y: 0 }],
            upsert_edges: [{ source_item_id: 'shared_id', target_item_id: 'b_node' }],
          }),
        (err: unknown) => err instanceof ValidationError && /不存在/.test(err.message),
      );
    } finally {
      close();
    }
  });

  it('detects self-parent, 2-node, and deep 3-node parent cycles and missing parents', () => {
    const { ctx, close } = makeTestCtx();
    try {
      const a = createWhiteboard(ctx, { title: 'A' });
      const b = createWhiteboard(ctx, { title: 'B', parent_id: a.board.id });
      const c = createWhiteboard(ctx, { title: 'C', parent_id: b.board.id });

      assert.throws(
        () => updateWhiteboard(ctx, a.board.id, { parent_id: a.board.id }),
        (err: unknown) => err instanceof ValidationError && /自身/.test(err.message),
      );
      assert.throws(
        () => updateWhiteboard(ctx, a.board.id, { parent_id: c.board.id }),
        (err: unknown) => err instanceof ValidationError && /循环引用/.test(err.message),
      );
      assert.throws(
        () => createWhiteboard(ctx, { title: 'Orphan', parent_id: 'wbd_nonexistent' }),
        (err: unknown) => err instanceof NotFoundError,
      );
      assert.equal(listWhiteboards(ctx).boards.length, 3);
    } finally {
      close();
    }
  });

  it('rejects malformed numerics (NaN, Infinity, blank string, boolean), empty titles, and invalid kinds', () => {
    const { ctx, close } = makeTestCtx();
    try {
      assert.throws(() => createWhiteboard(ctx, { title: '   \t\n  ' }), ValidationError);
      const board = createWhiteboard(ctx, { title: '  Valid Board  ' });
      assert.equal(board.board.title, 'Valid Board');

      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '', true]) {
        assert.throws(
          () => updateWhiteboard(ctx, board.board.id, { viewport_zoom: bad as unknown as number }),
          ValidationError,
        );
      }

      assert.throws(
        () =>
          applyWhiteboardBatch(ctx, board.board.id, {
            upsert_items: [{ id: 'bad_kind', kind: 'invalid_kind' as unknown as 'text', x: 0, y: 0 }],
          }),
        ValidationError,
      );

      const clamped = applyWhiteboardBatch(ctx, board.board.id, {
        upsert_items: [
          {
            id: 'clamped_item',
            kind: 'text',
            x: 999_999,
            y: -999_999,
            width: 50,
            height: 5000,
            color: 'nonexistent_color' as unknown as 'default',
          },
        ],
        viewport: { x: 0, y: 0, zoom: 99 },
      });
      assert.equal(clamped.items[0]!.x, 200_000);
      assert.equal(clamped.items[0]!.y, -200_000);
      assert.equal(clamped.items[0]!.width, 140);
      assert.equal(clamped.items[0]!.height, 1200);
      assert.equal(clamped.items[0]!.color, 'default');
      assert.equal(clamped.board.viewport_zoom, 2.5);
    } finally {
      close();
    }
  });

  it('reparents children and cascades subboard ref items + incident edges on deleteWhiteboard, and guards listWhiteboardsForRef', () => {
    const { ctx, close } = makeTestCtx();
    try {
      const root = createWhiteboard(ctx, { title: 'Root' });
      const mid = createWhiteboard(ctx, { title: 'Mid', parent_id: root.board.id });
      const leaf = createWhiteboard(ctx, { title: 'Leaf', parent_id: mid.board.id });

      applyWhiteboardBatch(ctx, root.board.id, {
        upsert_items: [
          { id: 'n1', kind: 'text', x: 0, y: 0, content: 'keep' },
          { id: 'sub1', kind: 'subboard', ref_id: mid.board.id, x: 300, y: 0 },
        ],
        upsert_edges: [{ id: 'e1', source_item_id: 'n1', target_item_id: 'sub1' }],
      });

      assert.deepEqual(listWhiteboardsForRef(ctx, 'subboard', '   ').boards, []);
      assert.equal(listWhiteboardsForRef(ctx, 'subboard', mid.board.id).boards.length, 1);
      assert.throws(() => listWhiteboardsForRef(ctx, 'bogus' as unknown as 'text', 'x'), ValidationError);

      deleteWhiteboard(ctx, mid.board.id);
      assert.equal(getWhiteboard(ctx, leaf.board.id).board.parent_id, root.board.id);
      const rootAfter = getWhiteboard(ctx, root.board.id);
      assert.deepEqual(rootAfter.items.map((i) => i.id), ['n1']);
      assert.equal(rootAfter.edges.length, 0);
    } finally {
      close();
    }
  });
});
