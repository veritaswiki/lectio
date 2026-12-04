import type { DocBlock } from '../../shared/types.ts';
import { reconcileBlocks, splitBody } from '../blocks.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapBlockRow,
  uid,
  type BlockRow,
  type IdRow,
} from '../db/rows.ts';

export function readBlocks(ctx: StoreContext, topicId: string): DocBlock[] {
  const rows = ctx.queryAll<BlockRow>(
    'SELECT uid, ord, text FROM topic_blocks WHERE topic_id = ? ORDER BY ord ASC',
    topicId,
  );
  return rows.map(mapBlockRow);
}

/**
 * 把正文重新对齐到段落表上，并把摘录的 block_uid / block_index 原子性改写。
 */
export function syncBlocks(
  ctx: StoreContext,
  topicId: string,
  body: string,
): { created: number; removed: number; moved: number } {
  const oldBlocks = readBlocks(ctx, topicId);
  const newTexts = splitBody(body);
  const result = reconcileBlocks(oldBlocks, newTexts, () => uid('blk'));
  const now = Date.now();

  return ctx.inTransaction(() => {
    const oldByUid = new Map(oldBlocks.map((b) => [b.uid, b]));
    const insert = ctx.stmt(
      'INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const update = ctx.stmt('UPDATE topic_blocks SET ord = ?, text = ? WHERE uid = ?');
    const deleteBlock = ctx.stmt('DELETE FROM topic_blocks WHERE uid = ?');

    const keptUid = new Set<string>();
    for (const b of result.blocks) {
      const old = oldByUid.get(b.uid);
      keptUid.add(b.uid);
      if (old && old.ord === b.ord && old.text === b.text) continue;
      if (old) update.run(b.ord, b.text, b.uid);
      else insert.run(b.uid, topicId, b.ord, b.text, now);
    }
    for (const b of oldBlocks) {
      if (!keptUid.has(b.uid)) deleteBlock.run(b.uid);
    }

    const ordOf = new Map(result.blocks.map((b) => [b.uid, b.ord]));
    let moved = 0;
    const clearDroppedRef = ctx.stmt(
      "UPDATE extracts SET block_uid = NULL WHERE block_uid = ? AND status != 'dropped'",
    );
    const updateOrdOnly = ctx.stmt(
      'UPDATE extracts SET block_index = ? WHERE block_uid = ? AND block_index != ?',
    );
    const rebindExtract = ctx.stmt(
      'UPDATE extracts SET block_uid = ?, block_index = ? WHERE block_uid = ?',
    );

    for (const [oldUid, newUid] of result.remap) {
      if (newUid === null) {
        clearDroppedRef.run(oldUid);
        continue;
      }
      if (oldUid === newUid) {
        const nextOrd = ordOf.get(newUid);
        const prevOrd = oldByUid.get(oldUid)?.ord;
        if (nextOrd !== undefined && prevOrd !== nextOrd) {
          updateOrdOnly.run(nextOrd, newUid, nextOrd);
        }
        continue;
      }
      const nextOrd = ordOf.get(newUid) ?? 0;
      rebindExtract.run(newUid, nextOrd, oldUid);
      moved++;
    }

    return { created: result.created.length, removed: result.removed.length, moved };
  });
}

export function ensureBlocks(ctx: StoreContext, topicId: string, body: string): void {
  const has = ctx.queryGet('SELECT 1 FROM topic_blocks WHERE topic_id = ? LIMIT 1', topicId);
  if (has) return;
  syncBlocks(ctx, topicId, body);
}

export function topicScopeIds(ctx: StoreContext, rootId: string): Set<string> {
  const rows = ctx.queryAll<IdRow>(
    `WITH RECURSIVE branch(id) AS (
       SELECT id FROM topics WHERE id = ?
       UNION
       SELECT t.id FROM topics t JOIN branch b ON t.parent_id = b.id
     )
     SELECT id FROM branch`,
    rootId,
  );
  return new Set(rows.map((r) => String(r.id)));
}
