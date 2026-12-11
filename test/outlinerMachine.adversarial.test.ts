import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { OutlinerNode } from '../shared/types.ts';
import {
  createInitialOutlinerState,
  outlinerReducer,
} from '../src/features/outliner/outlinerMachine.ts';

function makeNode(
  id: string,
  parentId: string | null,
  ord: number,
  text: string,
  collapsed = false,
  docId = 'doc-a',
): OutlinerNode {
  return {
    id,
    doc_id: docId,
    parent_id: parentId,
    ord,
    text,
    collapsed,
    portal_target_id: null,
    aliases: [],
    updated_at: 1,
  };
}

function getSiblingsSorted(nodes: readonly OutlinerNode[], parentId: string | null): OutlinerNode[] {
  return nodes.filter((n) => n.parent_id === parentId).sort((a, b) => a.ord - b.ord);
}

describe('outlinerMachine adversarial suite', () => {
  it('createInitialOutlinerState with empty array creates 1 placeholder node and focuses it', () => {
    const state = createInitialOutlinerState('doc-empty', []);
    assert.equal(state.nodes.length, 1);
    assert.ok(state.nodes[0]!.id.length > 0);
    assert.equal(state.nodes[0]!.parent_id, null);
    assert.equal(state.nodes[0]!.ord, 0);
    assert.equal(state.focusedNodeId, state.nodes[0]!.id);
    assert.equal(state.zoomRootId, null);
    assert.equal(state.undoStack.length, 0);
  });

  it('LOAD_NODES preserves zoomRootId and undoStack on same docId with existing zoom root, resets otherwise', () => {
    const initialNodes = [
      makeNode('p1', null, 0, 'Parent'),
      makeNode('c1', 'p1', 0, 'Child 1'),
      makeNode('c2', 'p1', 1, ''),
    ];
    let state = outlinerReducer(createInitialOutlinerState('doc-a', []), {
      type: 'LOAD_NODES',
      docId: 'doc-a',
      nodes: initialNodes,
    });
    state = outlinerReducer(state, { type: 'ZOOM_TO', nodeId: 'p1' });
    state = outlinerReducer(state, { type: 'DELETE_EMPTY_NODE', nodeId: 'c2' });
    assert.equal(state.zoomRootId, 'p1');
    assert.equal(state.undoStack.length, 1);

    const sameDocUpdated = [
      makeNode('p1', null, 0, 'Parent updated'),
      makeNode('c1', 'p1', 0, 'Child 1 updated'),
    ];
    const preserved = outlinerReducer(state, {
      type: 'LOAD_NODES',
      docId: 'doc-a',
      nodes: sameDocUpdated,
    });
    assert.equal(preserved.zoomRootId, 'p1');
    assert.equal(preserved.undoStack.length, 1);

    const changedDoc = outlinerReducer(preserved, {
      type: 'LOAD_NODES',
      docId: 'doc-b',
      nodes: sameDocUpdated,
    });
    assert.equal(changedDoc.zoomRootId, null);
    assert.equal(changedDoc.undoStack.length, 0);

    const missingZoomRoot = outlinerReducer(preserved, {
      type: 'LOAD_NODES',
      docId: 'doc-a',
      nodes: [makeNode('other', null, 0, 'Other root')],
    });
    assert.equal(missingZoomRoot.zoomRootId, null);
  });

  it('ZOOM_TO enforces Invariant I2 for leaf, nonexistent, parent, and null targets', () => {
    const nodes = [
      makeNode('p1', null, 0, 'Parent'),
      makeNode('c1', 'p1', 0, 'First child'),
      makeNode('c2', 'p1', 1, 'Second child'),
      makeNode('leaf', null, 1, 'Leaf'),
    ];
    const base = createInitialOutlinerState('doc-a', nodes);

    const zoomLeaf = outlinerReducer(base, { type: 'ZOOM_TO', nodeId: 'leaf' });
    assert.equal(zoomLeaf.zoomRootId, null);
    assert.equal(zoomLeaf.focusedNodeId, 'leaf');

    const zoomMissing = outlinerReducer(zoomLeaf, { type: 'ZOOM_TO', nodeId: 'does-not-exist' });
    assert.equal(zoomMissing, zoomLeaf);

    const zoomParent = outlinerReducer(zoomLeaf, { type: 'ZOOM_TO', nodeId: 'p1' });
    assert.equal(zoomParent.zoomRootId, 'p1');
    assert.equal(zoomParent.focusedNodeId, 'c1');

    const exitZoom = outlinerReducer(zoomParent, { type: 'ZOOM_TO', nodeId: null });
    assert.equal(exitZoom.zoomRootId, null);
  });

  it('DELETE_EMPTY_NODE enforces structural guards and focuses adjacent visible node with undo', () => {
    const singleEmpty = createInitialOutlinerState('doc-a', [makeNode('only', null, 0, '')]);
    assert.equal(outlinerReducer(singleEmpty, { type: 'DELETE_EMPTY_NODE', nodeId: 'only' }), singleEmpty);

    const mixedTree = createInitialOutlinerState('doc-a', [
      makeNode('non-empty', null, 0, 'Has text'),
      makeNode('empty-parent', null, 1, ''),
      makeNode('child', 'empty-parent', 0, 'Nested'),
      makeNode('empty-leaf', null, 2, '   '),
    ]);
    assert.equal(outlinerReducer(mixedTree, { type: 'DELETE_EMPTY_NODE', nodeId: 'non-empty' }), mixedTree);
    assert.equal(outlinerReducer(mixedTree, { type: 'DELETE_EMPTY_NODE', nodeId: 'empty-parent' }), mixedTree);

    const deletedPrev = outlinerReducer(mixedTree, { type: 'DELETE_EMPTY_NODE', nodeId: 'empty-leaf' });
    assert.equal(deletedPrev.nodes.length, 3);
    assert.equal(deletedPrev.focusedNodeId, 'child');
    assert.equal(deletedPrev.undoStack.length, 1);

    const firstEmpty = createInitialOutlinerState('doc-a', [
      makeNode('first-empty', null, 0, ''),
      makeNode('second', null, 1, 'Keep me'),
    ]);
    const deletedNext = outlinerReducer(firstEmpty, { type: 'DELETE_EMPTY_NODE', nodeId: 'first-empty' });
    assert.equal(deletedNext.nodes.length, 1);
    assert.equal(deletedNext.focusedNodeId, 'second');
    assert.equal(deletedNext.undoStack.length, 1);
  });

  it('OUTDENT_NODE refuses to escape zoomRootId boundary while allowing deeper outdents', () => {
    const nodes = [
      makeNode('root', null, 0, 'Root'),
      makeNode('child', 'root', 0, 'Child'),
      makeNode('grandchild', 'child', 0, 'Grandchild'),
    ];
    let state = outlinerReducer(createInitialOutlinerState('doc-a', nodes), { type: 'ZOOM_TO', nodeId: 'root' });
    const blocked = outlinerReducer(state, { type: 'OUTDENT_NODE', nodeId: 'child' });
    assert.equal(blocked, state);

    const allowed = outlinerReducer(blocked, { type: 'OUTDENT_NODE', nodeId: 'grandchild' });
    assert.equal(allowed.nodes.find((n) => n.id === 'grandchild')?.parent_id, 'root');
    assert.equal(allowed.undoStack.length, state.undoStack.length + 1);
  });

  it('MOVE_SIBLING swaps adjacent siblings with contiguous ord and no-ops at bounds', () => {
    const base = createInitialOutlinerState('doc-a', [
      makeNode('a', null, 0, 'A'),
      makeNode('b', null, 5, 'B'),
      makeNode('c', null, 10, 'C'),
    ]);
    assert.equal(outlinerReducer(base, { type: 'MOVE_SIBLING', nodeId: 'a', delta: -1 }), base);
    assert.equal(outlinerReducer(base, { type: 'MOVE_SIBLING', nodeId: 'c', delta: 1 }), base);

    const movedUp = outlinerReducer(base, { type: 'MOVE_SIBLING', nodeId: 'b', delta: -1 });
    assert.deepEqual(getSiblingsSorted(movedUp.nodes, null).map((n) => n.id), ['b', 'a', 'c']);
    assert.deepEqual(getSiblingsSorted(movedUp.nodes, null).map((n) => n.ord), [0, 1, 2]);

    const movedDown = outlinerReducer(movedUp, { type: 'MOVE_SIBLING', nodeId: 'a', delta: 1 });
    assert.deepEqual(getSiblingsSorted(movedDown.nodes, null).map((n) => n.id), ['b', 'c', 'a']);
    assert.deepEqual(getSiblingsSorted(movedDown.nodes, null).map((n) => n.ord), [0, 1, 2]);
  });

  it('CYCLE_BLOCK_VERSION initializes [original, ""], saves edits, and cycles across slots', () => {
    let state = createInitialOutlinerState('doc-a', [makeNode('v1', null, 0, 'Original text')]);
    state = outlinerReducer(state, { type: 'CYCLE_BLOCK_VERSION', nodeId: 'v1' });
    assert.equal(state.nodes.find((n) => n.id === 'v1')?.text, '');

    state = outlinerReducer(state, { type: 'UPDATE_TEXT', nodeId: 'v1', text: 'Alternate text' });
    state = outlinerReducer(state, { type: 'CYCLE_BLOCK_VERSION', nodeId: 'v1' });
    assert.equal(state.nodes.find((n) => n.id === 'v1')?.text, 'Original text');

    state = outlinerReducer(state, { type: 'CYCLE_BLOCK_VERSION', nodeId: 'v1' });
    assert.equal(state.nodes.find((n) => n.id === 'v1')?.text, 'Alternate text');
  });

  it('INSERT_BLOCK_REF replaces from triggerIndex or last ((, handles asEmbed, clears picker, pushes undo', () => {
    const base = createInitialOutlinerState('doc-a', [
      makeNode('n1', null, 0, 'Ref ((que'),
      makeNode('target-1', null, 1, 'Target One'),
    ]);
    const withPicker = {
      ...base,
      blockRefPicker: { nodeId: 'n1', query: 'que', triggerIndex: 4 },
    };
    const plainRef = outlinerReducer(withPicker, {
      type: 'INSERT_BLOCK_REF',
      nodeId: 'n1',
      targetBlockId: 'target-1',
      asEmbed: false,
    });
    assert.equal(plainRef.nodes.find((n) => n.id === 'n1')?.text, 'Ref ((target-1))');
    assert.equal(plainRef.blockRefPicker, null);
    assert.equal(plainRef.undoStack.length, 1);

    const fallbackState = createInitialOutlinerState('doc-a', [
      makeNode('n2', null, 0, 'Embed ((old'),
      makeNode('target-2', null, 1, 'Target Two'),
    ]);
    const embedRef = outlinerReducer(fallbackState, {
      type: 'INSERT_BLOCK_REF',
      nodeId: 'n2',
      targetBlockId: 'target-2',
      asEmbed: true,
    });
    assert.equal(embedRef.nodes.find((n) => n.id === 'n2')?.text, 'Embed {{[[embed]]: ((target-2))}}');
    assert.equal(embedRef.blockRefPicker, null);
    assert.equal(embedRef.undoStack.length, 1);
  });

  it('SET_VIEW_MODE round-trips outliner -> prose -> outliner and invalidates removed zoomRootId', () => {
    let state = createInitialOutlinerState('doc-a', [
      makeNode('p1', null, 0, 'Zoomed parent'),
      makeNode('c1', 'p1', 0, 'Child line'),
    ]);
    state = outlinerReducer(state, { type: 'ZOOM_TO', nodeId: 'p1' });
    const prose = outlinerReducer(state, { type: 'SET_VIEW_MODE', mode: 'prose' });
    assert.equal(prose.viewMode, 'prose');

    const editedProse = outlinerReducer(prose, { type: 'UPDATE_PROSE', markdown: '- Completely replaced' });
    const back = outlinerReducer(editedProse, { type: 'SET_VIEW_MODE', mode: 'outliner' });
    assert.equal(back.viewMode, 'outliner');
    assert.equal(back.zoomRootId, null);
  });

  it('UNDO restores previous nodes and decrements undoStack, no-op when empty', () => {
    const base = createInitialOutlinerState('doc-a', [
      makeNode('n1', null, 0, 'First'),
      makeNode('n2', null, 1, ''),
    ]);
    assert.equal(outlinerReducer(base, { type: 'UNDO' }), base);

    const mutated = outlinerReducer(base, { type: 'DELETE_EMPTY_NODE', nodeId: 'n2' });
    assert.equal(mutated.nodes.length, 1);
    const restored = outlinerReducer(mutated, { type: 'UNDO' });
    assert.deepEqual(restored.nodes.map((n) => n.id), ['n1', 'n2']);
    assert.equal(restored.undoStack.length, 0);
  });
});
