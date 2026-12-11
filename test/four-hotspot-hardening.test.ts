import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { runMigrations, SCHEMA_VERSION } from '../server/db/migrations.ts';
import {
  migrateToV11,
  migrateToV12,
  migrateToV13,
  migrateToV14,
  migrateToV15,
  migrateToV16,
  migrateToV17,
  migrateToV19,
  migrateToV20,
  migrateToV21,
  migrateToV22,
  migrateToV23,
} from '../server/db/migrationsLate.ts';
import {
  canShowMixRatioControls,
  canShowStreamMixControls,
  canShowTypeCheckToggle,
  computePopoverActionGuards,
  formatDrillCountSuffix,
  GRADE_MODE_OPTIONS,
  QUICK_CONSOLIDATE_PRESETS,
  STREAM_MIX_OPTIONS,
} from '../src/features/memory/reviewPopoverModel.ts';
import {
  buildOutlinerRowClassName,
  resolveBulletClickAction,
  shouldStartEditOnKeyDown,
  sliceOutlinerPreviewSegments,
} from '../src/features/outliner/outlinerRowHelpers.ts';
import {
  appendInlineTagToBack,
  extractInlineTags,
  isCardDraftDirty,
  normalizeInlineTag,
  parseClozeReadableSegments,
  resolveCardEditorCopy,
  resolveSaveStatusText,
} from '../src/features/reading/cardReaderUtils.ts';
import { parseBlockRefs } from '../shared/blockRefs.ts';
import { parseOutlinerHeading } from '../shared/outlinerMarkdown.ts';

describe('outlinerRowHelpers adversarial invariants', () => {
  it('resolves bullet click actions without leaf zoom regressions', () => {
    assert.equal(resolveBulletClickAction({ shiftKey: true, hasChildren: true }), 'pin');
    assert.equal(resolveBulletClickAction({ shiftKey: true, hasChildren: false }), 'pin');
    assert.equal(resolveBulletClickAction({ shiftKey: false, hasChildren: true }), 'toggle_collapse');
    assert.equal(resolveBulletClickAction({ shiftKey: false, hasChildren: false }), 'focus');
  });

  it('guards keyboard edit entry against modifiers and active text selection', () => {
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'e', metaKey: false, ctrlKey: false, altKey: false, hasSelection: false }),
      true,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'E', metaKey: false, ctrlKey: false, altKey: false, hasSelection: false }),
      true,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'Enter', metaKey: false, ctrlKey: false, altKey: false, hasSelection: false }),
      true,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'e', metaKey: true, ctrlKey: false, altKey: false, hasSelection: false }),
      false,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'Enter', metaKey: false, ctrlKey: true, altKey: false, hasSelection: false }),
      false,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'e', metaKey: false, ctrlKey: false, altKey: true, hasSelection: false }),
      false,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'e', metaKey: false, ctrlKey: false, altKey: false, hasSelection: true }),
      false,
    );
    assert.equal(
      shouldStartEditOnKeyDown({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, hasSelection: false }),
      false,
    );
  });

  it('builds row classes accurately across collapsed leaf and focus mode combinations', () => {
    assert.equal(
      buildOutlinerRowClassName({ focused: true, focusMode: true, collapsed: true, hasChildren: false }),
      'ol-row is-focused',
    );
    assert.equal(
      buildOutlinerRowClassName({ focused: false, focusMode: true, collapsed: true, hasChildren: true }),
      'ol-row is-dimmed is-collapsed',
    );
    assert.equal(
      buildOutlinerRowClassName({ focused: false, focusMode: false, collapsed: false, hasChildren: false }),
      'ol-row',
    );
  });

  it('slices headings, adjacent refs, and omits embed tokens without raw syntax leakage', () => {
    assert.deepEqual(sliceOutlinerPreviewSegments('', [], 0), []);

    const text = '## 标题 ((blk_a))((blk_b)) {{[[embed]]: ((blk_c))}} 尾部';
    const heading = parseOutlinerHeading(text);
    assert.ok(heading);
    const contentStart = text.length - heading.content.length;
    const refs = parseBlockRefs(text);
    const slices = sliceOutlinerPreviewSegments(text, refs, contentStart);

    assert.equal(slices.filter((s) => s.kind === 'ref').length, 2);
    assert.deepEqual(
      slices.filter((s) => s.kind === 'ref').map((s) => s.targetId),
      ['blk_a', 'blk_b'],
    );
    const plainJoined = slices
      .filter((s) => s.kind === 'plain')
      .map((s) => s.text)
      .join('');
    assert.ok(plainJoined.includes('标题 '));
    assert.ok(plainJoined.includes(' 尾部'));
    assert.ok(!plainJoined.includes('embed'));
    assert.ok(!plainJoined.includes('blk_c'));
  });
});

describe('cardReaderUtils adversarial edge cases', () => {
  it('parses cloze segments with hints, trimming, and target selection', () => {
    const segs = parseClozeReadableSegments('Alpha {{c1::  beta  ::hint1}} and {{c2::gamma}}', 2);
    const clozes = segs.filter((s) => s.kind === 'cloze');
    assert.equal(clozes.length, 2);
    assert.deepEqual(clozes[0], {
      kind: 'cloze',
      text: 'beta',
      index: 1,
      hint: 'hint1',
      isTarget: false,
    });
    assert.deepEqual(clozes[1], {
      kind: 'cloze',
      text: 'gamma',
      index: 2,
      hint: undefined,
      isTarget: true,
    });
  });

  it('extracts and deduplicates unicode/nested inline tags while rejecting malformed hashes', () => {
    const text = '#神经科学 word #bio/cell-1 foo#not_tag # #! #a_b #神经科学';
    assert.deepEqual(extractInlineTags(text), ['神经科学', 'bio/cell-1', 'a_b']);
    assert.deepEqual(extractInlineTags('plain text without tags'), []);
  });

  it('normalizes and appends inline tags without duplicates or empty tokens', () => {
    assert.equal(normalizeInlineTag('###  spaced   tag  '), 'spaced-tag');
    assert.equal(normalizeInlineTag('###'), '');
    assert.equal(appendInlineTagToBack('', '###', []), null);
    assert.equal(appendInlineTagToBack('note #ml', '#ml', ['ml']), null);
    assert.equal(appendInlineTagToBack('', 'ml basics', []), '#ml-basics');
    assert.equal(appendInlineTagToBack('answer   ', '#bio', []), 'answer #bio');
  });

  it('computes dirty state, save status precedence, and editor copy across card kinds', () => {
    assert.equal(
      isCardDraftDirty({ kind: 'occlusion', front: 'img1', back: 'ans' }, 'mutated-front', 'ans'),
      false,
    );
    assert.equal(
      isCardDraftDirty({ kind: 'occlusion', front: 'img1', back: 'ans' }, 'img1', 'ans2'),
      true,
    );
    assert.equal(
      isCardDraftDirty({ kind: 'cloze', front: 'a', back: 'b' }, 'a2', 'b'),
      true,
    );

    assert.equal(resolveSaveStatusText({ saving: true, dirty: true, lastSavedAt: 100 }), '保存中…');
    assert.equal(resolveSaveStatusText({ saving: false, dirty: true, lastSavedAt: 100 }), '未保存');
    assert.equal(resolveSaveStatusText({ saving: false, dirty: false, lastSavedAt: 100 }), '已自动保存');
    assert.equal(resolveSaveStatusText({ saving: false, dirty: false, lastSavedAt: null }), '');

    assert.equal(resolveCardEditorCopy('cloze').frontRows, 5);
    assert.equal(resolveCardEditorCopy('occlusion').backLabel, '遮罩目标答案与补充说明');
    assert.equal(resolveCardEditorCopy('vocab').frontLabel, '词条与原句语境（正面）');
    assert.equal(resolveCardEditorCopy('qa').backLabel, '完整解答与补充说明（背面）');
  });
});

describe('reviewPopoverModel adversarial visibility and guard invariants', () => {
  it('enforces stream mix, ratio, and occlusion type-check visibility rules', () => {
    assert.equal(canShowStreamMixControls('stream', false), true);
    assert.equal(canShowStreamMixControls('stream', true), false);
    assert.equal(canShowStreamMixControls('final_drill', false), false);
    assert.equal(canShowStreamMixControls('random_test', false), false);

    assert.equal(canShowMixRatioControls('stream', false, 'mixed'), true);
    assert.equal(canShowMixRatioControls('stream', false, 'cards'), false);
    assert.equal(canShowMixRatioControls('stream', true, 'mixed'), false);

    assert.equal(canShowTypeCheckToggle(null), true);
    assert.equal(canShowTypeCheckToggle({ kind: 'cloze' }), true);
    assert.equal(canShowTypeCheckToggle({ kind: 'occlusion' }), false);
  });

  it('computes disabled guards accurately for null card, zero reps, scheduling, and submitting', () => {
    assert.deepEqual(
      computePopoverActionGuards({ activeCard: null, submitting: false, scheduling: false }),
      { disableConsolidate: true, disableIntervalPicker: true, disableResetHistory: true },
    );
    assert.deepEqual(
      computePopoverActionGuards({ activeCard: { reps: 0 }, submitting: false, scheduling: false }),
      { disableConsolidate: false, disableIntervalPicker: false, disableResetHistory: true },
    );
    assert.deepEqual(
      computePopoverActionGuards({ activeCard: { reps: 3 }, submitting: false, scheduling: true }),
      { disableConsolidate: true, disableIntervalPicker: false, disableResetHistory: true },
    );
    assert.deepEqual(
      computePopoverActionGuards({ activeCard: { reps: 3 }, submitting: true, scheduling: false }),
      { disableConsolidate: true, disableIntervalPicker: true, disableResetHistory: true },
    );
    assert.deepEqual(
      computePopoverActionGuards({ activeCard: { reps: 3 }, submitting: false, scheduling: false }),
      { disableConsolidate: false, disableIntervalPicker: false, disableResetHistory: false },
    );
  });

  it('formats drill count suffixes and keeps option tables non-empty with unique keys', () => {
    assert.equal(formatDrillCountSuffix(0), '');
    assert.equal(formatDrillCountSuffix(-2), '');
    assert.equal(formatDrillCountSuffix(5), ' (5)');

    assert.equal(new Set(STREAM_MIX_OPTIONS.map((o) => o.mode)).size, STREAM_MIX_OPTIONS.length);
    assert.equal(new Set(GRADE_MODE_OPTIONS.map((o) => o.mode)).size, GRADE_MODE_OPTIONS.length);
    assert.equal(
      new Set(QUICK_CONSOLIDATE_PRESETS.map((o) => o.days)).size,
      QUICK_CONSOLIDATE_PRESETS.length,
    );
  });
});

describe('migrationsLate adversarial SQLite invariants', () => {
  it('runs V1->V23 cleanly and remains 100% idempotent when re-invoking every late migration', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON');
      runMigrations(db);
      const ver = db.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.equal(Number(ver.user_version), SCHEMA_VERSION);

      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('rwkv_state_precision', 'fp32')").run();
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('read_font_family', 'mono')").run();

      for (const fn of [
        migrateToV11,
        migrateToV12,
        migrateToV13,
        migrateToV14,
        migrateToV15,
        migrateToV16,
        migrateToV17,
        migrateToV19,
        migrateToV20,
        migrateToV21,
        migrateToV22,
        migrateToV23,
      ]) {
        fn(db);
      }

      const precision = db.prepare("SELECT value FROM settings WHERE key = 'rwkv_state_precision'").get() as {
        value: string;
      };
      const font = db.prepare("SELECT value FROM settings WHERE key = 'read_font_family'").get() as {
        value: string;
      };
      assert.equal(precision.value, 'fp32');
      assert.equal(font.value, 'mono');
    } finally {
      db.close();
    }
  });

  it('enforces V11 wiki_links folder exclusion, deduplication, and orphan topic_blocks cleanup', () => {
    const db = new DatabaseSync(':memory:');
    try {
      runMigrations(db);
      db.exec('DELETE FROM wiki_links');
      db.prepare(
        `INSERT INTO topics (id, numeric_deck_id, title, body, due_at, created_at, updated_at, is_folder)
         VALUES ('t_doc', 1, 'Doc', 'See [[Alpha]] and [[alpha]] and [[]]', 0, 1, 1, 0),
                ('t_dir', 2, 'Dir', 'Ignored [[FolderLink]]', 0, 1, 1, 1)`,
      ).run();
      db.prepare(
        `INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at)
         VALUES ('blk_keep', 't_doc', 0, 'keep', 1),
                ('blk_orphan', 'missing_topic', 0, 'orphan', 1)`,
      ).run();

      migrateToV11(db);

      const links = db.prepare('SELECT src_id, target_norm FROM wiki_links').all() as Array<{
        src_id: string;
        target_norm: string;
      }>;
      assert.equal(links.length, 1);
      assert.equal(links[0].src_id, 't_doc');
      assert.equal(links[0].target_norm, 'alpha');

      const blocks = db.prepare('SELECT uid FROM topic_blocks').all() as Array<{ uid: string }>;
      assert.deepEqual(
        blocks.map((b) => b.uid),
        ['blk_keep'],
      );
    } finally {
      db.close();
    }
  });

  it('keeps V19 external-content FTS5 tables synchronized across insert, update, no-op update, and delete', () => {
    const db = new DatabaseSync(':memory:');
    try {
      runMigrations(db);
      const hasFts = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'search_cards'")
        .get();
      if (!hasFts) return;

      db.prepare(
        `INSERT INTO cards (id, numeric_id, front, back, due_at, created_at)
         VALUES ('c1', 101, 'quantum entanglement', 'nonlocal correlation', 0, 1)`,
      ).run();
      assert.equal(
        (db.prepare("SELECT COUNT(*) AS c FROM search_cards WHERE search_cards MATCH 'entanglement'").get() as {
          c: number;
        }).c,
        1,
      );

      db.prepare("UPDATE cards SET front = 'quantum entanglement', back = 'nonlocal correlation' WHERE id = 'c1'").run();
      db.prepare("UPDATE cards SET front = 'superposition principle' WHERE id = 'c1'").run();
      assert.equal(
        (db.prepare("SELECT COUNT(*) AS c FROM search_cards WHERE search_cards MATCH 'entanglement'").get() as {
          c: number;
        }).c,
        0,
      );
      assert.equal(
        (db.prepare("SELECT COUNT(*) AS c FROM search_cards WHERE search_cards MATCH 'superposition'").get() as {
          c: number;
        }).c,
        1,
      );

      db.prepare("DELETE FROM cards WHERE id = 'c1'").run();
      assert.equal(
        (db.prepare("SELECT COUNT(*) AS c FROM search_cards WHERE search_cards MATCH 'superposition'").get() as {
          c: number;
        }).c,
        0,
      );
    } finally {
      db.close();
    }
  });

  it('enforces V22 whiteboard and V23 block_refs foreign-key and CHECK constraints', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON');
      runMigrations(db);

      db.prepare(
        `INSERT INTO whiteboards (id, title, parent_id, created_at, updated_at)
         VALUES ('wb_root', 'Root', NULL, 1, 1), ('wb_child', 'Child', 'wb_root', 1, 1)`,
      ).run();
      db.prepare(
        `INSERT INTO whiteboard_items (id, board_id, kind, x, y, created_at, updated_at)
         VALUES ('wi1', 'wb_root', 'text', 0, 0, 1, 1), ('wi2', 'wb_root', 'text', 10, 10, 1, 1)`,
      ).run();
      db.prepare(
        `INSERT INTO whiteboard_edges (id, board_id, source_item_id, target_item_id, created_at, updated_at)
         VALUES ('we1', 'wb_root', 'wi1', 'wi2', 1, 1)`,
      ).run();

      db.prepare("DELETE FROM whiteboards WHERE id = 'wb_root'").run();
      const child = db.prepare("SELECT parent_id FROM whiteboards WHERE id = 'wb_child'").get() as {
        parent_id: string | null;
      };
      assert.equal(child.parent_id, null);
      assert.equal((db.prepare('SELECT COUNT(*) AS c FROM whiteboard_items').get() as { c: number }).c, 0);
      assert.equal((db.prepare('SELECT COUNT(*) AS c FROM whiteboard_edges').get() as { c: number }).c, 0);

      db.prepare(
        `INSERT INTO outliner_blocks (id, doc_id, ord, text, updated_at)
         VALUES ('b1', 'd1', 0, 'src', 1), ('b2', 'd1', 1, 'dst', 1)`,
      ).run();
      db.prepare(
        `INSERT INTO block_refs (source_block_id, target_block_id, ref_type, created_at)
         VALUES ('b1', 'b2', 'ref', 1), ('b1', 'b2', 'embed', 1)`,
      ).run();
      assert.throws(() => {
        db.prepare(
          `INSERT INTO block_refs (source_block_id, target_block_id, ref_type, created_at)
           VALUES ('b1', 'b2', 'invalid', 1)`,
        ).run();
      });

      db.prepare("DELETE FROM outliner_blocks WHERE id = 'b2'").run();
      assert.equal((db.prepare('SELECT COUNT(*) AS c FROM block_refs').get() as { c: number }).c, 0);
    } finally {
      db.close();
    }
  });
});
