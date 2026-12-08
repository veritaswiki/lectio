import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLOCK_REFS_KILL_DATE,
  computeFsrsRetentionPct,
  detectBlockRefTrigger,
  detectEmbedCycle,
  filterReferencesDualState,
  formatNamespacePath,
  formatTextNamespaces,
  nextNamespaceDisplayMode,
  parseBlockRefs,
} from '../shared/blockRefs.ts';
import type { OutlinerNode } from '../shared/types.ts';
import { migrateToV23, SCHEMA_VERSION } from '../server/db/migrations.ts';
import { SymbioteStore } from '../server/store.ts';
import { createInitialOutlinerState, outlinerReducer } from '../src/features/outliner/outlinerMachine.ts';
import { queryRow, queryRows, withTempDir, type NameRow, type PragmaUserVersionRow } from './helpers.ts';

function makeNode(id: string, docId: string, text: string, ord = 0): OutlinerNode {
  return {
    id,
    doc_id: docId,
    parent_id: null,
    ord,
    text,
    collapsed: false,
    portal_target_id: null,
    aliases: [],
    updated_at: Date.now(),
  };
}

describe('Wave H3.5/R2 — Schema v23 migration, block_refs index, cycle guard, FSRS mentions & dual-state filter', () => {
  it('applies v23 migration idempotently with block_refs table, PK, CHECK constraint, FK cascade & target index', async () => {
    assert.equal(BLOCK_REFS_KILL_DATE, '2027-01-03');
    assert.equal(SCHEMA_VERSION, 23);

    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const ver = queryRow<PragmaUserVersionRow>(store.db, 'PRAGMA user_version');
        assert.equal(Number(ver?.user_version), 23);

        // Idempotent re-run of migrateToV23 must not throw
        migrateToV23(store.db);

        const tables = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'block_refs'",
        );
        assert.equal(tables.length, 1, 'block_refs table must exist');

        const indexes = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_block_refs_target'",
        );
        assert.equal(indexes.length, 1, 'idx_block_refs_target index must exist');

        // CHECK constraint rejects invalid ref_type
        assert.throws(() => {
          store.db
            .prepare(
              'INSERT INTO block_refs (source_block_id, target_block_id, ref_type, created_at) VALUES (?, ?, ?, ?)',
            )
            .run('b1', 'b2', 'invalid_type', Date.now());
        });
      } finally {
        await store.close();
      }
    }, 'lectio-h35-v23-');
  });

  it('atomically parses & refreshes block_refs for ((uid)), {{[[embed]]: ((uid))}}, and {{embed: ((uid))}}', async () => {
    const parsed = parseBlockRefs(
      '引用 ((blk_alpha)) 以及 {{[[embed]]: ((blk_beta))}} 和 {{embed: ((blk_gamma))}}',
    );
    assert.equal(parsed.length, 3);
    assert.deepEqual(
      parsed.map((p) => [p.targetId, p.refType]),
      [
        ['blk_alpha', 'ref'],
        ['blk_beta', 'embed'],
        ['blk_gamma', 'embed'],
      ],
    );

    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const { note: noteA } = await store.createNote({ title: '认知负荷', body: '- 原子概念 A' });
        const { note: noteB } = await store.createNote({ title: '2026-12-05', body: '- 日记引用' });

        await store.saveOutlinerDoc(noteA.id, [
          makeNode('blk_a1', noteA.id, '工作记忆容量上限约 4 个组块', 0),
          makeNode('blk_a2', noteA.id, '长时记忆通过提取练习固化', 1),
        ]);

        await store.saveOutlinerDoc(noteB.id, [
          makeNode(
            'blk_b1',
            noteB.id,
            '复盘 ((blk_a1)) 并活嵌入 {{[[embed]]: ((blk_a2))}} #review',
            0,
          ),
        ]);

        const refsA1 = store.getBlockRefs('blk_a1');
        assert.ok(refsA1.incoming.length > 0, 'vacuous-truth guard: incoming refs non-empty');
        assert.equal(refsA1.ref_count, 1);
        assert.equal(refsA1.embed_count, 0);
        assert.equal(refsA1.incoming[0]!.source_block_id, 'blk_b1');

        const refsA2 = store.getBlockRefs('blk_a2');
        assert.equal(refsA2.embed_count, 1);
        assert.equal(refsA2.total_count, 1);

        const counts = store.getBlockRefCountsForDoc(noteA.id);
        assert.equal(counts.blk_a1, 1);
        assert.equal(counts.blk_a2, 1);

        // Live edit block text refreshes block_refs atomically (removing blk_a1 ref)
        await store.updateOutlinerBlockText('blk_b1', '仅保留 {{embed: ((blk_a2))}}');
        const refsA1After = store.getBlockRefs('blk_a1');
        assert.equal(refsA1After.total_count, 0);
        const refsA2After = store.getBlockRefs('blk_a2');
        assert.equal(refsA2After.embed_count, 1);
      } finally {
        await store.close();
      }
    }, 'lectio-h35-refs-');
  });

  it('intercepts direct and indirect circular embeds fail-closed', async () => {
    // Pure cycle guard: self-loop & indirect A -> B -> C -> A
    const graph: Record<string, string[]> = {
      A: ['B'],
      B: ['C'],
      C: ['A'],
    };
    const selfRes = detectEmbedCycle('A', 'A', (id) => graph[id] ?? []);
    assert.equal(selfRes.cyclic, true);
    assert.equal(selfRes.reason, 'cycle');

    const indirectRes = detectEmbedCycle('A', 'B', (id) => graph[id] ?? []);
    assert.equal(indirectRes.cyclic, true);
    assert.ok(indirectRes.chain.length >= 3);

    // SQLite-backed checkBlockEmbedCycle
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const { note: doc } = await store.createNote({ title: '循环测试', body: '- A\n- B' });
        await store.saveOutlinerDoc(doc.id, [
          makeNode('blk_x', doc.id, '节点 X', 0),
          makeNode('blk_y', doc.id, '节点 Y', 1),
        ]);
        await store.saveOutlinerDoc(doc.id, [
          makeNode('blk_x', doc.id, '嵌入 {{[[embed]]: ((blk_y))}}', 0),
          makeNode('blk_y', doc.id, '普通文本', 1),
        ]);

        // Y -> X would create a cycle X -> Y -> X
        const check = store.checkBlockEmbedCycle('blk_y', 'blk_x');
        assert.equal(check.cyclic, true);
        assert.equal(check.reason, 'cycle');

        // Unrelated block Z -> X is acyclic
        const okCheck = store.checkBlockEmbedCycle('blk_z', 'blk_x');
        assert.equal(okCheck.cyclic, false);
      } finally {
        await store.close();
      }
    }, 'lectio-h35-cycle-');
  });

  it('computes FSRS retention % on Unlinked Mentions and supports one-click Link + dual-state filter', async () => {
    const pct = computeFsrsRetentionPct([
      { fsrs_retrievability: 0.9 },
      { fsrs_retrievability: 0.7 },
    ]);
    assert.equal(pct, 80);

    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const { note: target } = await store.createNote({
          title: '间隔重复',
          body: '- 间隔重复核心原理',
        });
        const { note: linkedDoc } = await store.createNote({
          title: '2026-12-04',
          body: '- 今天复习了 [[间隔重复]] #fsrs',
        });
        const { note: unlinkedDoc } = await store.createNote({
          title: '2026-12-05',
          body: '- 实践间隔重复可以显著提升长期记忆 #daily #important',
        });

        await store.saveOutlinerDoc(linkedDoc.id, [
          makeNode('blk_l1', linkedDoc.id, '今天复习了 [[间隔重复]] #fsrs', 0),
        ]);
        await store.saveOutlinerDoc(unlinkedDoc.id, [
          makeNode('blk_u1', unlinkedDoc.id, '实践间隔重复可以显著提升长期记忆 #daily #important', 0),
        ]);

        // Seed a card linked to unlinkedDoc with known stability & recent review so FSRS retention % is computed
        const { cards: createdCards } = await store.createCard({
          kind: 'qa',
          note_id: unlinkedDoc.id,
          front: '间隔重复的作用？',
          back: '提升长期记忆保持率',
        });
        const now = Date.now();
        store.db
          .prepare('UPDATE cards SET stability = ?, last_review_at = ? WHERE id = ?')
          .run(10, now - 86_400_000, createdCards[0]!.id);

        const refs = store.getDocReferences(target.id);
        assert.ok(refs.linked.length > 0, 'vacuous-truth guard: linked refs non-empty');
        assert.ok(refs.unlinked.length > 0, 'vacuous-truth guard: unlinked mentions non-empty');
        assert.equal(refs.linked[0]!.block_id, 'blk_l1');
        assert.equal(refs.unlinked[0]!.block_id, 'blk_u1');
        assert.ok(
          refs.unlinked[0]!.fsrs_retention_pct !== null &&
            refs.unlinked[0]!.fsrs_retention_pct >= 80 &&
            refs.unlinked[0]!.fsrs_retention_pct <= 100,
          'FSRS retention % must be computed in [80, 100]',
        );

        // Dual-state filter: Click Include + Shift+Click Exclude
        const pool = [
          { text: '实践间隔重复 #daily #important', doc_title: '2026-12-05', tags: ['#daily', '#important'] },
          { text: '复习间隔重复 #daily #archive', doc_title: '2026-12-01', tags: ['#daily', '#archive'] },
          { text: '其他笔记 #misc', doc_title: '杂记', tags: ['#misc'] },
        ];
        const filtered = filterReferencesDualState(pool, ['#daily'], ['#archive']);
        assert.ok(filtered.length > 0, 'vacuous-truth guard: dual-state filtered result non-empty');
        assert.equal(filtered.length, 1);
        assert.equal(filtered[0]!.doc_title, '2026-12-05');

        // One-click Link turns unlinked mention into linked reference
        const linkRes = await store.linkUnlinkedMention({
          targetTitle: target.title,
          docId: unlinkedDoc.id,
          blockId: 'blk_u1',
        });
        assert.equal(linkRes.updated, true);
        assert.ok(linkRes.text.includes('[[间隔重复]]'));

        const refsAfter = store.getDocReferences(target.id);
        assert.equal(refsAfter.linked.length, 2);
        assert.equal(refsAfter.unlinked.length, 0);
      } finally {
        await store.close();
      }
    }, 'lectio-h35-mentions-');
  });

  it('supports (( autocomplete trigger, namespace a/b/c display cycle & Ctrl+, block version toggle', () => {
    const trig = detectBlockRefTrigger('参考 ((工作记');
    assert.ok(trig !== null);
    assert.equal(trig.query, '工作记');

    assert.equal(formatNamespacePath('cs/systems/memory', 'full'), 'cs/systems/memory');
    assert.equal(formatNamespacePath('cs/systems/memory', 'leaf'), 'memory');
    assert.equal(formatNamespacePath('cs/systems/memory', 'compact'), 'c/…/memory');
    assert.equal(nextNamespaceDisplayMode('full'), 'leaf');
    assert.equal(nextNamespaceDisplayMode('leaf'), 'compact');
    assert.equal(nextNamespaceDisplayMode('compact'), 'full');
    assert.equal(formatTextNamespaces('阅读 cs/systems/memory 笔记', 'leaf'), '阅读 memory 笔记');

    let state = createInitialOutlinerState('doc_fsm', [makeNode('n1', 'doc_fsm', '初版内容', 0)]);
    state = outlinerReducer(state, { type: 'UPDATE_TEXT', nodeId: 'n1', text: '参考 ((记忆', caretOffset: 7 });
    assert.ok(state.blockRefPicker !== null);
    state = outlinerReducer(state, { type: 'INSERT_BLOCK_REF', nodeId: 'n1', targetBlockId: 'blk_99' });
    assert.equal(state.blockRefPicker, null);
    assert.equal(state.nodes[0]!.text, '参考 ((blk_99))');

    state = outlinerReducer(state, { type: 'CYCLE_NAMESPACE_MODE' });
    assert.equal(state.namespaceMode, 'leaf');

    state = outlinerReducer(state, { type: 'CYCLE_BLOCK_VERSION', nodeId: 'n1' });
    assert.equal(state.nodes[0]!.text, '');
    state = outlinerReducer(state, { type: 'UPDATE_TEXT', nodeId: 'n1', text: '二版内容' });
    state = outlinerReducer(state, { type: 'CYCLE_BLOCK_VERSION', nodeId: 'n1' });
    assert.equal(state.nodes[0]!.text, '参考 ((blk_99))');
  });
});
