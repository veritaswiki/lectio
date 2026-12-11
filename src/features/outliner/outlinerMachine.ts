import {
  flattenVisibleOutliner,
  indentOutlinerNode,
  outdentOutlinerNode,
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
} from '../../../shared/outliner.ts';
import { detectBlockRefTrigger, nextNamespaceDisplayMode } from '../../../shared/blockRefs.ts';
import { resolveSafeZoomRootId } from '../../../shared/editorInteractionState.ts';
import { detectEditTemplateTrigger } from '../../../shared/parser.ts';
import { formatEmbedRefToken } from '../../../shared/syntaxBuilders.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import {
  applyTemplateAtNode,
  ensureNonEmptyNodes,
  insertNodeAfter,
  normalizeSiblingOrders,
  pushUndo,
} from './outlinerOps.ts';
import type { OutlinerAction, OutlinerState } from './outlinerTypes.ts';

export { collectSubtreeNodes, createOutlinerNodeId, extractOutlinerAttributes, matchBranchCards } from './outlinerOps.ts';

type NodePatch = Partial<OutlinerNode> | ((node: OutlinerNode) => Partial<OutlinerNode>);

function updateNode(nodes: readonly OutlinerNode[], nodeId: string, patch: NodePatch): OutlinerNode[] {
  const now = Date.now();
  return nodes.map((n) =>
    n.id === nodeId ? { ...n, ...(typeof patch === 'function' ? patch(n) : patch), updated_at: now } : n,
  );
}

function commitNodeEdit(
  state: OutlinerState,
  nextNodes: OutlinerNode[],
  extra: Partial<OutlinerState> = {},
  pushHistory = false,
): OutlinerState {
  return {
    ...state,
    nodes: nextNodes,
    proseDraft: serializeOutlinerToMarkdown(nextNodes),
    saveState: 'dirty',
    ...(pushHistory ? { undoStack: pushUndo(state.undoStack, state.nodes) } : {}),
    ...extra,
  };
}

function retainValidZoom(nodes: readonly OutlinerNode[], zoomRootId: string | null): string | null {
  return zoomRootId !== null && nodes.some((n) => n.id === zoomRootId) ? zoomRootId : null;
}

function handleUpdateText(state: OutlinerState, nodeId: string, text: string, caretOffset?: number): OutlinerState {
  const nextNodes = updateNode(state.nodes, nodeId, { text });
  const beforeCaret = caretOffset != null ? text.slice(0, caretOffset) : text;
  const trigger = detectEditTemplateTrigger(beforeCaret);
  const refTrigger = trigger ? null : detectBlockRefTrigger(beforeCaret);
  return commitNodeEdit(state, nextNodes, {
    templatePicker: trigger ? { nodeId, query: trigger.query, triggerIndex: trigger.triggerIndex } : null,
    blockRefPicker: refTrigger ? { nodeId, query: refTrigger.query, triggerIndex: refTrigger.triggerIndex } : null,
  });
}

function handleInsertBlockRef(
  state: OutlinerState,
  nodeId: string,
  targetBlockId: string,
  asEmbed?: boolean,
): OutlinerState {
  const target = state.nodes.find((n) => n.id === nodeId);
  if (!target) return { ...state, blockRefPicker: null };
  const start =
    state.blockRefPicker?.nodeId === nodeId ? state.blockRefPicker.triggerIndex : target.text.lastIndexOf('((');
  const prefix = start >= 0 ? target.text.slice(0, start) : target.text;
  const token = asEmbed ? formatEmbedRefToken(targetBlockId) : `((${targetBlockId}))`;
  return commitNodeEdit(state, updateNode(state.nodes, nodeId, { text: `${prefix}${token}` }), { blockRefPicker: null }, true);
}

function handleCycleBlockVersion(state: OutlinerState, nodeId: string): OutlinerState {
  const target = state.nodes.find((n) => n.id === nodeId);
  if (!target) return state;
  const track = state.blockVersions[nodeId];
  let nextTrack: { versions: string[]; index: number };
  if (!track || track.versions.length === 0) {
    nextTrack = { versions: [target.text, ''], index: 1 };
  } else {
    const versions = [...track.versions];
    versions[track.index] = target.text;
    nextTrack = { versions, index: (track.index + 1) % versions.length };
  }
  const nextText = nextTrack.versions[nextTrack.index] ?? '';
  return commitNodeEdit(state, updateNode(state.nodes, nodeId, { text: nextText }), {
    blockVersions: { ...state.blockVersions, [nodeId]: nextTrack },
  });
}

function handleDeleteEmptyNode(state: OutlinerState, nodeId: string): OutlinerState {
  if (state.nodes.length <= 1) return state;
  const target = state.nodes.find((n) => n.id === nodeId);
  if (!target || target.text.trim().length > 0 || state.nodes.some((n) => n.parent_id === target.id)) return state;
  const visible = flattenVisibleOutliner(state.nodes, state.zoomRootId);
  const idx = visible.findIndex((item) => item.node.id === nodeId);
  const fallbackFocus =
    idx > 0 ? visible[idx - 1]!.node.id : (visible[idx + 1]?.node.id ?? state.zoomRootId ?? null);
  const nextNodes = ensureNonEmptyNodes(
    state.docId,
    normalizeSiblingOrders(state.nodes.filter((n) => n.id !== nodeId), target.parent_id),
  );
  return commitNodeEdit(state, nextNodes, { focusedNodeId: fallbackFocus, templatePicker: null }, true);
}

function handleMoveSibling(state: OutlinerState, nodeId: string, delta: -1 | 1): OutlinerState {
  const target = state.nodes.find((n) => n.id === nodeId);
  if (!target) return state;
  const siblings = state.nodes.filter((n) => n.parent_id === target.parent_id).sort((a, b) => a.ord - b.ord);
  const idx = siblings.findIndex((s) => s.id === target.id);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return state;
  const swapped = [...siblings];
  [swapped[idx], swapped[swapIdx]] = [swapped[swapIdx]!, swapped[idx]!];
  const ordMap = new Map(swapped.map((n, i) => [n.id, i]));
  const now = Date.now();
  const nextNodes = state.nodes.map((n) =>
    ordMap.has(n.id) ? { ...n, ord: ordMap.get(n.id)!, updated_at: now } : n,
  );
  return commitNodeEdit(state, nextNodes, undefined, true);
}

function handleZoomTo(state: OutlinerState, nodeId: string | null): OutlinerState {
  if (nodeId !== null && !state.nodes.some((n) => n.id === nodeId)) return state;
  const safeZoomRootId = resolveSafeZoomRootId(state.nodes, nodeId, state.zoomRootId);
  if (nodeId !== null && safeZoomRootId !== nodeId) return { ...state, focusedNodeId: nodeId };
  const visible = flattenVisibleOutliner(state.nodes, safeZoomRootId);
  return {
    ...state,
    zoomRootId: safeZoomRootId,
    focusedNodeId: visible[0]?.node.id ?? safeZoomRootId,
    editingNodeId: null,
    templatePicker: null,
  };
}

export function createInitialOutlinerState(
  docId: string,
  initialNodes: readonly OutlinerNode[] = [],
): OutlinerState {
  const nodes = ensureNonEmptyNodes(docId, initialNodes);
  return {
    docId,
    viewMode: 'outliner',
    nodes,
    proseDraft: serializeOutlinerToMarkdown(nodes),
    zoomRootId: null,
    focusedNodeId: nodes[0]?.id ?? null,
    editingNodeId: null,
    focusMode: false,
    namespaceMode: 'full',
    saveState: 'idle',
    templatePicker: null,
    blockRefPicker: null,
    blockVersions: {},
    undoStack: [],
  };
}

export function outlinerReducer(state: OutlinerState, action: OutlinerAction): OutlinerState {
  switch (action.type) {
    case 'LOAD_NODES': {
      const nodes = ensureNonEmptyNodes(action.docId, action.nodes);
      const sameDoc = state.docId === action.docId;
      return {
        ...state,
        docId: action.docId,
        nodes,
        proseDraft: serializeOutlinerToMarkdown(nodes),
        zoomRootId: sameDoc ? retainValidZoom(nodes, state.zoomRootId) : null,
        focusedNodeId: nodes[0]?.id ?? null,
        editingNodeId: null,
        saveState: 'idle',
        templatePicker: null,
        blockRefPicker: null,
        undoStack: sameDoc ? state.undoStack : [],
      };
    }
    case 'SET_VIEW_MODE': {
      if (action.mode === state.viewMode) return state;
      if (action.mode === 'prose') {
        return {
          ...state,
          viewMode: 'prose',
          proseDraft: serializeOutlinerToMarkdown(state.nodes),
          editingNodeId: null,
          templatePicker: null,
        };
      }
      const nextNodes = ensureNonEmptyNodes(state.docId, parseMarkdownToOutliner(state.docId, state.proseDraft));
      return {
        ...state,
        viewMode: 'outliner',
        nodes: nextNodes,
        zoomRootId: retainValidZoom(nextNodes, state.zoomRootId),
        focusedNodeId: nextNodes[0]?.id ?? null,
        editingNodeId: null,
        templatePicker: null,
      };
    }
    case 'UPDATE_PROSE':
      return { ...state, proseDraft: action.markdown, saveState: 'dirty' };
    case 'UPDATE_TEXT':
      return handleUpdateText(state, action.nodeId, action.text, action.caretOffset);
    case 'APPLY_TEMPLATE': {
      const triggerIndex = state.templatePicker?.nodeId === action.nodeId ? state.templatePicker.triggerIndex : 0;
      const { nodes: nextNodes, focusId } = applyTemplateAtNode(state.docId, state.nodes, action.nodeId, triggerIndex, action.template);
      return commitNodeEdit(state, nextNodes, { focusedNodeId: focusId, templatePicker: null }, true);
    }
    case 'CLOSE_TEMPLATE_PICKER':
      return state.templatePicker ? { ...state, templatePicker: null } : state;
    case 'INSERT_BLOCK_REF':
      return handleInsertBlockRef(state, action.nodeId, action.targetBlockId, action.asEmbed);
    case 'CLOSE_BLOCK_REF_PICKER':
      return state.blockRefPicker ? { ...state, blockRefPicker: null } : state;
    case 'CYCLE_NAMESPACE_MODE':
      return { ...state, namespaceMode: nextNamespaceDisplayMode(state.namespaceMode) };
    case 'CYCLE_BLOCK_VERSION':
      return handleCycleBlockVersion(state, action.nodeId);
    case 'INSERT_AFTER': {
      const { nodes: nextNodes, createdId } = insertNodeAfter(state.docId, state.nodes, action.nodeId, action.newId);
      return commitNodeEdit(state, nextNodes, { focusedNodeId: createdId, editingNodeId: createdId, templatePicker: null }, true);
    }
    case 'DELETE_EMPTY_NODE':
      return handleDeleteEmptyNode(state, action.nodeId);
    case 'INDENT_NODE':
      return commitNodeEdit(state, indentOutlinerNode(state.nodes, action.nodeId), undefined, true);
    case 'OUTDENT_NODE': {
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target || target.parent_id === state.zoomRootId) return state;
      return commitNodeEdit(state, outdentOutlinerNode(state.nodes, action.nodeId), undefined, true);
    }
    case 'TOGGLE_COLLAPSE':
      return {
        ...state,
        nodes: updateNode(state.nodes, action.nodeId, (n) => ({ collapsed: action.collapsed ?? !n.collapsed })),
        saveState: 'dirty',
      };
    case 'ZOOM_TO':
      return handleZoomTo(state, action.nodeId);
    case 'FOCUS_NODE':
      return {
        ...state,
        focusedNodeId: action.nodeId,
        editingNodeId: state.editingNodeId === action.nodeId ? state.editingNodeId : null,
      };
    case 'START_EDIT_NODE':
      return { ...state, focusedNodeId: action.nodeId, editingNodeId: action.nodeId };
    case 'STOP_EDIT_NODE':
      return { ...state, editingNodeId: null, templatePicker: null, blockRefPicker: null };
    case 'MOVE_FOCUS': {
      const visible = flattenVisibleOutliner(state.nodes, state.zoomRootId);
      if (visible.length === 0) return state;
      const curIdx = visible.findIndex((item) => item.node.id === state.focusedNodeId);
      const nextIdx = curIdx < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, curIdx + action.delta));
      return { ...state, focusedNodeId: visible[nextIdx]!.node.id };
    }
    case 'MOVE_SIBLING':
      return handleMoveSibling(state, action.nodeId, action.delta);
    case 'TOGGLE_FOCUS_MODE':
      return { ...state, focusMode: !state.focusMode };
    case 'SET_SAVE_STATE':
      return { ...state, saveState: action.saveState };
    case 'UNDO': {
      if (state.undoStack.length === 0) return state;
      const prevNodes = state.undoStack[state.undoStack.length - 1]!;
      return commitNodeEdit(state, prevNodes, { undoStack: state.undoStack.slice(0, -1), templatePicker: null });
    }
  }
}
