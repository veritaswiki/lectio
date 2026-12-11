import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StoreContext } from '../server/db/context.ts';
import {
  importTextbookPack,
  resetWorkspaceWithSnapshot,
  seedStarterPack,
} from '../server/domains/starterService.ts';
import type { WorkspaceSnapshot } from '../shared/types.ts';
import { countRows, withTempStore } from './helpers.ts';

const RESET_TABLES_15 = [
  'review_log',
  'cards',
  'vocab_occurrences',
  'vocab_words',
  'note_revisions',
  'notes',
  'extracts',
  'topic_blocks',
  'wiki_links',
  'topics',
  'reading_events',
  'seq_counters',
  'trash_items',
  'entity_revisions',
  'undo_journal',
] as const;

const STARTER_POPULATED_TABLES = [
  'topics',
  'extracts',
  'cards',
  'review_log',
  'notes',
  'vocab_words',
  'vocab_occurrences',
  'seq_counters',
] as const;

function getCtx(store: unknown): StoreContext {
  return (store as { ctx: StoreContext }).ctx;
}

function stubSnapshot(): WorkspaceSnapshot {
  return {} as WorkspaceSnapshot;
}

describe('starterService adversarial suite', () => {
  it('seedStarterPack populates core starter tables, active_hook_topic_id, and review seq invariant', async () => {
    await withTempStore(async (store) => {
      const ctx = getCtx(store);
      await resetWorkspaceWithSnapshot(ctx, false, async () => stubSnapshot());
      seedStarterPack(ctx);

      for (const table of STARTER_POPULATED_TABLES) {
        assert.ok(countRows(ctx.db, `SELECT COUNT(*) AS c FROM ${table}`) > 0, `expected rows in ${table}`);
      }
      assert.ok((ctx.activeHookTopicId ?? '').length > 0);
      const maxRev = ctx.queryGet<{ m: number }>('SELECT MAX(id) AS m FROM review_log');
      const revSeq = ctx.queryGet<{ val: number }>('SELECT val FROM seq_counters WHERE name = ?', 'review');
      assert.ok((maxRev?.m ?? 0) > 0);
      assert.ok((revSeq?.val ?? 0) > (maxRev?.m ?? 0));
    });
  });

  it('importTextbookPack is idempotent and preserves existing active_hook_topic_id', async () => {
    await withTempStore(async (store) => {
      const ctx = getCtx(store);
      await resetWorkspaceWithSnapshot(ctx, false, async () => stubSnapshot());
      assert.equal(ctx.activeHookTopicId, null);

      const first = await importTextbookPack(ctx, async () => stubSnapshot());
      assert.ok(first.root_topic_id.length > 0);
      assert.ok(first.added_topics > 0);
      assert.ok((ctx.activeHookTopicId ?? '').length > 0);

      ctx.setSetting('active_hook_topic_id', 'custom-hook-id');
      const second = await importTextbookPack(ctx, async () => stubSnapshot());
      assert.equal(second.added_topics, 0);
      assert.equal(second.added_extracts, 0);
      assert.equal(second.added_cards, 0);
      assert.equal(second.added_notes, 0);
      assert.equal(second.added_vocab, 0);
      assert.equal(second.root_topic_id, first.root_topic_id);
      assert.equal(ctx.activeHookTopicId, 'custom-hook-id');
    });
  });

  it('importTextbookPack reuses legacy Symbiote titles without duplicating and upgrades is_concept', async () => {
    await withTempStore(async (store) => {
      const ctx = getCtx(store);
      const conceptTopic = ctx.queryGet<{ id: string; title: string }>(
        "SELECT id, title FROM topics WHERE title LIKE '%Lectio%' AND is_concept = 1 LIMIT 1",
      );
      if (conceptTopic) {
        const legacy = conceptTopic.title.replace(/Lectio/g, 'Symbiote');
        ctx.execRun('UPDATE topics SET title = ?, is_concept = 0 WHERE id = ?', legacy, conceptTopic.id);
        const beforeCount = countRows(ctx.db, 'SELECT COUNT(*) AS c FROM topics');
        await importTextbookPack(ctx, async () => stubSnapshot());
        assert.equal(countRows(ctx.db, 'SELECT COUNT(*) AS c FROM topics'), beforeCount);
        const upgraded = ctx.queryGet<{ is_concept: number }>('SELECT is_concept FROM topics WHERE id = ?', conceptTopic.id);
        assert.equal(upgraded?.is_concept, 1);
      }
    });
  });

  it('resetWorkspaceWithSnapshot clears all 15 tables with includeStarter=false and re-seeds cleanly with includeStarter=true', async () => {
    await withTempStore(async (store) => {
      const ctx = getCtx(store);
      await resetWorkspaceWithSnapshot(ctx, false, async () => stubSnapshot());
      assert.equal(ctx.activeHookTopicId, null);
      for (const table of RESET_TABLES_15) {
        assert.equal(countRows(ctx.db, `SELECT COUNT(*) AS c FROM ${table}`), 0, `expected empty ${table}`);
      }

      await resetWorkspaceWithSnapshot(ctx, true, async () => stubSnapshot());
      assert.ok((ctx.activeHookTopicId ?? '').length > 0);
      for (const table of STARTER_POPULATED_TABLES) {
        assert.ok(countRows(ctx.db, `SELECT COUNT(*) AS c FROM ${table}`) > 0, `expected re-seeded ${table}`);
      }
    });
  });
});
