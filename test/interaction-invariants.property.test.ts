import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createBlockInteractionState,
  reduceBlockInteraction,
  resolveSafeZoomRootId,
  type BlockInteractionEvent,
} from '../shared/editorInteractionState.ts';
import { flattenVisibleOutliner } from '../shared/outliner.ts';
import type { OutlinerNode } from '../shared/types.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  createInitialOutlinerState,
  outlinerReducer,
} from '../src/features/outliner/outlinerMachine.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTree(docId: string): OutlinerNode[] {
  const now = Date.now();
  return [
    { id: 'n_root_1', doc_id: docId, parent_id: null, ord: 0, text: 'Root Branch 1', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
    { id: 'n_leaf_1a', doc_id: docId, parent_id: 'n_root_1', ord: 0, text: 'Leaf 1A', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
    { id: 'n_leaf_1b', doc_id: docId, parent_id: 'n_root_1', ord: 1, text: 'Leaf 1B', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
    { id: 'n_leaf_2', doc_id: docId, parent_id: null, ord: 1, text: 'Top Leaf 2', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
  ];
}

describe('Lectio R1 Formal Invariants (Property Tests >= 1,000 sequences)', () => {
  it('I1: >= 1,200 random click/double-click/triple-click/bullet sequences NEVER enter edit from browse/focus', () => {
    const rng = mulberry32(0x1ec71001);
    const blockIds = ['0', '1', '2', '3', '4'];
    let state = createBlockInteractionState();
    let clickTransitions = 0;
    let explicitEdits = 0;

    for (let step = 0; step < 1200; step++) {
      const id = blockIds[Math.floor(rng() * blockIds.length)]!;
      const roll = rng();
      let ev: BlockInteractionEvent;
      if (roll < 0.25) ev = { type: 'SINGLE_CLICK_TEXT', blockId: id };
      else if (roll < 0.45) ev = { type: 'DOUBLE_CLICK_TEXT', blockId: id };
      else if (roll < 0.60) ev = { type: 'TRIPLE_CLICK_TEXT', blockId: id };
      else if (roll < 0.75) ev = { type: 'CLICK_BULLET', blockId: id, hasChildren: rng() < 0.5 };
      else if (roll < 0.85) ev = { type: 'PRESS_KEY', key: rng() < 0.5 ? 'Escape' : 'e', hasTextSelection: rng() < 0.5 };
      else if (roll < 0.92) ev = { type: 'EXPLICIT_EDIT', blockId: id };
      else if (roll < 0.96) ev = { type: 'BLUR_COMMIT' };
      else ev = { type: 'CLEAR_FOCUS' };

      const prev = state;
      const res = reduceBlockInteraction(prev, ev);
      state = res.state;

      if (
        ev.type === 'SINGLE_CLICK_TEXT' ||
        ev.type === 'DOUBLE_CLICK_TEXT' ||
        ev.type === 'TRIPLE_CLICK_TEXT' ||
        ev.type === 'CLICK_BULLET'
      ) {
        clickTransitions += 1;
        if (prev.mode !== 'edit') {
          assert.notEqual(
            state.mode,
            'edit',
            `Invariant I1 violated at step ${step} on ${ev.type}: hijacked into edit mode`,
          );
        }
      }
      if (ev.type === 'EXPLICIT_EDIT') {
        explicitEdits += 1;
        assert.equal(state.mode, 'edit');
        assert.equal(state.focusedBlockId, ev.blockId);
      }
      if (ev.type === 'PRESS_KEY' && ev.key === 'e' && prev.mode === 'focus' && ev.hasTextSelection) {
        assert.equal(state.mode, 'focus', 'Pressing E with active text selection must not enter edit');
      }
    }

    assert.ok(clickTransitions >= 800, `expected >= 800 passive click checks, got ${clickTransitions}`);
    assert.ok(explicitEdits >= 40, `expected >= 40 explicit edits, got ${explicitEdits}`);
  });

  it('I2: >= 1,000 random Outliner zoom/collapse/focus/edit operations NEVER produce 0 visible rows', () => {
    const rng = mulberry32(0x1ec71002);
    const nodes = makeTree('doc_prop');
    let state = createInitialOutlinerState('doc_prop', nodes);
    assert.equal(state.editingNodeId, null, 'Outliner starts in Browse mode (editingNodeId=null)');

    const ids = [...nodes.map((n) => n.id), null, 'non_existent_id'];
    for (let step = 0; step < 1000; step++) {
      const target = ids[Math.floor(rng() * ids.length)]!;
      const roll = rng();

      if (roll < 0.35) {
        state = outlinerReducer(state, { type: 'ZOOM_TO', nodeId: target });
      } else if (roll < 0.55 && target !== null) {
        state = outlinerReducer(state, { type: 'TOGGLE_COLLAPSE', nodeId: target });
      } else if (roll < 0.75) {
        const prevEditing = state.editingNodeId;
        state = outlinerReducer(state, { type: 'FOCUS_NODE', nodeId: target });
        if (prevEditing === null) {
          assert.equal(state.editingNodeId, null, 'FOCUS_NODE must never hijack into editing');
        }
      } else if (roll < 0.88 && target !== null && nodes.some((n) => n.id === target)) {
        state = outlinerReducer(state, { type: 'START_EDIT_NODE', nodeId: target });
        assert.equal(state.editingNodeId, target);
      } else {
        state = outlinerReducer(state, { type: 'STOP_EDIT_NODE' });
        assert.equal(state.editingNodeId, null);
      }

      const visible = flattenVisibleOutliner(state.nodes, state.zoomRootId);
      assert.ok(
        visible.length >= 1,
        `Invariant I2 violated at step ${step}: 0-row black hole for zoomRootId=${String(state.zoomRootId)}`,
      );
      // Leaf zoom refusal check
      assert.equal(
        resolveSafeZoomRootId(state.nodes, 'n_leaf_1a', state.zoomRootId),
        state.zoomRootId,
        'Leaf node n_leaf_1a must never be accepted as zoomRootId',
      );
      // Even forced leaf zoom in flattenVisibleOutliner must still render >= 1 row
      assert.ok(flattenVisibleOutliner(state.nodes, 'n_leaf_1a').length >= 1);
    }
  });

  it('I3 & I5: 14-day Daily Notes produce 0 synthetic FSRS cards, and Topic Prose <-> Outliner shares single source of truth', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-r1-invariants-'));
    const store = new SymbioteStore(tmpDir);
    await store.init();
    try {
      const initialSnap = (await store.getSnapshot());
      const cardsBefore = initialSnap.cards.length;

      // I3: Open/create 14 consecutive Daily Notes -> strictly 0 cards added!
      for (let day = 1; day <= 14; day++) {
        const iso = `2026-11-${String(day).padStart(2, '0')}`;
        const res = await store.getOrCreateDailyNote(iso);
        assert.equal(res.note.generated_card_count, 0, `Daily ${iso} must generate 0 synthetic cards`);
        assert.ok(!res.note.body.includes('::'), `Daily ${iso} template must not contain :: syntax`);
        assert.ok(!res.note.body.includes('<->'), `Daily ${iso} template must not contain <-> syntax`);
        assert.ok(!res.note.body.includes('>>'), `Daily ${iso} template must not contain >> syntax`);
      }

      const afterDailySnap = (await store.getSnapshot());
      assert.equal(
        afterDailySnap.cards.length,
        cardsBefore,
        `Invariant I3 violated: Daily notes inflated cards from ${cardsBefore} to ${afterDailySnap.cards.length}`,
      );

      // I5: Topic canonical body <-> outliner_blocks round-trip fidelity
      const topic = store.createTopic({
        title: 'R1 Single Source Test',
        body: '## 第一节\n\n第一段真实正文内容\n\n第二段真实正文内容',
      });
      const initialOutliner = store.getOutlinerDoc(topic.id);
      assert.ok(initialOutliner.length >= 3, 'Outliner must hydrate real topic paragraphs');
      assert.ok(initialOutliner.some((n) => n.text.includes('第一段真实正文内容')));

      // Update canonical topic body -> stale outliner_blocks must invalidate and re-hydrate fresh body!
      store.updateTopic(topic.id, {
        body: '## 新标题\n\n更新后的正文甲\n\n更新后的正文乙\n\n更新后的正文丙',
      });
      const refreshedOutliner = store.getOutlinerDoc(topic.id);
      assert.ok(
        refreshedOutliner.some((n) => n.text.includes('更新后的正文丙')),
        'Invariant I5 violated: stale outliner_blocks shadowed updated topics.body',
      );
      assert.ok(
        !refreshedOutliner.some((n) => n.text.includes('第一段真实正文内容')),
        'Stale pre-edit block must not persist after topic update',
      );

      // Save edit from Outliner -> must write back to canonical topic.body
      const editedNodes = refreshedOutliner.map((n, idx) =>
        idx === 0 ? { ...n, text: '从大纲回写的新首段' } : n,
      );
      await store.saveOutlinerDoc(topic.id, editedNodes);
      const updatedTopic = (await store.getSnapshot()).topics.find((t) => t.id === topic.id);
      assert.ok(updatedTopic?.body.includes('从大纲回写的新首段'), 'Outliner save must update canonical topic.body');
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
