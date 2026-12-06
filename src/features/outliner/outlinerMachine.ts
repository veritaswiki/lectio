/**
 * Lectio Wave H3/R1 Outliner — Explicit Finite State Machine (Pure Reducer)
 */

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

export {
  collectSubtreeNodes,
  createOutlinerNodeId,
  extractOutlinerAttributes,
  matchBranchCards,
} from './outlinerOps.ts';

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
      const keepZoom =
        state.docId === action.docId &&
        state.zoomRootId !== null &&
        nodes.some((n) => n.id === state.zoomRootId);
      return {
        ...state,
        docId: action.docId,
        nodes,
        proseDraft: serializeOutlinerToMarkdown(nodes),
        zoomRootId: keepZoom ? state.zoomRootId : null,
        focusedNodeId: nodes[0]?.id ?? null,
        editingNodeId: null,
        saveState: 'idle',
        templatePicker: null,
        blockRefPicker: null,
        undoStack: state.docId === action.docId ? state.undoStack : [],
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
      const parsed = parseMarkdownToOutliner(state.docId, state.proseDraft);
      const nextNodes = ensureNonEmptyNodes(state.docId, parsed);
      const zoomValid =
        state.zoomRootId !== null && nextNodes.some((n) => n.id === state.zoomRootId);
      return {
        ...state,
        viewMode: 'outliner',
        nodes: nextNodes,
        zoomRootId: zoomValid ? state.zoomRootId : null,
        focusedNodeId: nextNodes[0]?.id ?? null,
        editingNodeId: null,
        templatePicker: null,
      };
    }

    case 'UPDATE_PROSE':
      return { ...state, proseDraft: action.markdown, saveState: 'dirty' };

    case 'UPDATE_TEXT': {
      const now = Date.now();
      const nextNodes = state.nodes.map((n) =>
        n.id === action.nodeId ? { ...n, text: action.text, updated_at: now } : n,
      );
      const beforeCaret =
        action.caretOffset != null ? action.text.slice(0, action.caretOffset) : action.text;
      const trigger = detectEditTemplateTrigger(beforeCaret);
      const refTrigger = trigger ? null : detectBlockRefTrigger(beforeCaret);
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        saveState: 'dirty',
        templatePicker: trigger
          ? { nodeId: action.nodeId, query: trigger.query, triggerIndex: trigger.triggerIndex }
          : null,
        blockRefPicker: refTrigger
          ? { nodeId: action.nodeId, query: refTrigger.query, triggerIndex: refTrigger.triggerIndex }
          : null,
      };
    }

    case 'APPLY_TEMPLATE': {
      const triggerIndex =
        state.templatePicker?.nodeId === action.nodeId ? state.templatePicker.triggerIndex : 0;
      const { nodes: nextNodes, focusId } = applyTemplateAtNode(
        state.docId,
        state.nodes,
        action.nodeId,
        triggerIndex,
        action.template,
      );
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        focusedNodeId: focusId,
        templatePicker: null,
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'CLOSE_TEMPLATE_PICKER':
      return state.templatePicker ? { ...state, templatePicker: null } : state;

    case 'INSERT_BLOCK_REF': {
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target) return { ...state, blockRefPicker: null };
      const start =
        state.blockRefPicker?.nodeId === action.nodeId
          ? state.blockRefPicker.triggerIndex
          : target.text.lastIndexOf('((');
      const prefix = start >= 0 ? target.text.slice(0, start) : target.text;
      const token = action.asEmbed
        ? formatEmbedRefToken(action.targetBlockId)
        : `((${action.targetBlockId}))`;
      const nextText = `${prefix}${token}`;
      const nextNodes = state.nodes.map((n) =>
        n.id === action.nodeId ? { ...n, text: nextText, updated_at: Date.now() } : n,
      );
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        blockRefPicker: null,
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'CLOSE_BLOCK_REF_PICKER':
      return state.blockRefPicker ? { ...state, blockRefPicker: null } : state;

    case 'CYCLE_NAMESPACE_MODE':
      return { ...state, namespaceMode: nextNamespaceDisplayMode(state.namespaceMode) };

    case 'CYCLE_BLOCK_VERSION': {
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target) return state;
      const track = state.blockVersions[action.nodeId];
      if (!track || track.versions.length === 0) {
        const nextTrack = { versions: [target.text, ''], index: 1 };
        const nextNodes = state.nodes.map((n) =>
          n.id === action.nodeId ? { ...n, text: '', updated_at: Date.now() } : n,
        );
        return {
          ...state,
          nodes: nextNodes,
          proseDraft: serializeOutlinerToMarkdown(nextNodes),
          blockVersions: { ...state.blockVersions, [action.nodeId]: nextTrack },
          saveState: 'dirty',
        };
      }
      const updatedVersions = [...track.versions];
      updatedVersions[track.index] = target.text;
      const nextIndex = (track.index + 1) % updatedVersions.length;
      const nextText = updatedVersions[nextIndex] ?? '';
      const nextNodes = state.nodes.map((n) =>
        n.id === action.nodeId ? { ...n, text: nextText, updated_at: Date.now() } : n,
      );
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        blockVersions: {
          ...state.blockVersions,
          [action.nodeId]: { versions: updatedVersions, index: nextIndex },
        },
        saveState: 'dirty',
      };
    }

    case 'INSERT_AFTER': {
      const { nodes: nextNodes, createdId } = insertNodeAfter(
        state.docId,
        state.nodes,
        action.nodeId,
        action.newId,
      );
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        focusedNodeId: createdId,
        editingNodeId: createdId,
        templatePicker: null,
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'DELETE_EMPTY_NODE': {
      if (state.nodes.length <= 1) return state;
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target || target.text.trim().length > 0) return state;
      if (state.nodes.some((n) => n.parent_id === target.id)) return state;

      const visible = flattenVisibleOutliner(state.nodes, state.zoomRootId);
      const idx = visible.findIndex((item) => item.node.id === action.nodeId);
      const fallbackFocus =
        idx > 0
          ? visible[idx - 1]!.node.id
          : visible[idx + 1]?.node.id ?? state.zoomRootId ?? null;

      const nextNodes = normalizeSiblingOrders(
        state.nodes.filter((n) => n.id !== action.nodeId),
        target.parent_id,
      );
      return {
        ...state,
        nodes: ensureNonEmptyNodes(state.docId, nextNodes),
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        focusedNodeId: fallbackFocus,
        templatePicker: null,
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'INDENT_NODE': {
      const nextNodes = indentOutlinerNode(state.nodes, action.nodeId);
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'OUTDENT_NODE': {
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target || target.parent_id === state.zoomRootId) return state;
      const nextNodes = outdentOutlinerNode(state.nodes, action.nodeId);
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'TOGGLE_COLLAPSE': {
      const nextNodes = state.nodes.map((n) =>
        n.id === action.nodeId
          ? { ...n, collapsed: action.collapsed ?? !n.collapsed, updated_at: Date.now() }
          : n,
      );
      return { ...state, nodes: nextNodes, saveState: 'dirty' };
    }

    case 'ZOOM_TO': {
      if (action.nodeId !== null && !state.nodes.some((n) => n.id === action.nodeId)) {
        return state;
      }
      // Invariant I2: refuse zooming into a leaf node (0 children -> 0-row black hole).
      const safeZoomRootId = resolveSafeZoomRootId(state.nodes, action.nodeId, state.zoomRootId);
      if (action.nodeId !== null && safeZoomRootId !== action.nodeId) {
        return { ...state, focusedNodeId: action.nodeId };
      }
      const visible = flattenVisibleOutliner(state.nodes, safeZoomRootId);
      return {
        ...state,
        zoomRootId: safeZoomRootId,
        focusedNodeId: visible[0]?.node.id ?? safeZoomRootId,
        editingNodeId: null,
        templatePicker: null,
      };
    }

    case 'FOCUS_NODE':
      return {
        ...state,
        focusedNodeId: action.nodeId,
        editingNodeId: state.editingNodeId === action.nodeId ? state.editingNodeId : null,
      };

    case 'START_EDIT_NODE':
      return {
        ...state,
        focusedNodeId: action.nodeId,
        editingNodeId: action.nodeId,
      };

    case 'STOP_EDIT_NODE':
      return {
        ...state,
        editingNodeId: null,
        templatePicker: null,
        blockRefPicker: null,
      };

    case 'MOVE_FOCUS': {
      const visible = flattenVisibleOutliner(state.nodes, state.zoomRootId);
      if (visible.length === 0) return state;
      const curIdx = visible.findIndex((item) => item.node.id === state.focusedNodeId);
      const nextIdx =
        curIdx < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, curIdx + action.delta));
      return { ...state, focusedNodeId: visible[nextIdx]!.node.id };
    }

    case 'MOVE_SIBLING': {
      const target = state.nodes.find((n) => n.id === action.nodeId);
      if (!target) return state;
      const siblings = state.nodes
        .filter((n) => n.parent_id === target.parent_id)
        .sort((a, b) => a.ord - b.ord);
      const idx = siblings.findIndex((s) => s.id === target.id);
      const swapIdx = idx + action.delta;
      if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return state;
      const swapped = [...siblings];
      const tmp = swapped[idx]!;
      swapped[idx] = swapped[swapIdx]!;
      swapped[swapIdx] = tmp;
      const ordMap = new Map(swapped.map((n, i) => [n.id, i]));
      const nextNodes = state.nodes.map((n) =>
        ordMap.has(n.id) ? { ...n, ord: ordMap.get(n.id)!, updated_at: Date.now() } : n,
      );
      return {
        ...state,
        nodes: nextNodes,
        proseDraft: serializeOutlinerToMarkdown(nextNodes),
        saveState: 'dirty',
        undoStack: pushUndo(state.undoStack, state.nodes),
      };
    }

    case 'TOGGLE_FOCUS_MODE':
      return { ...state, focusMode: !state.focusMode };

    case 'SET_SAVE_STATE':
      return { ...state, saveState: action.saveState };

    case 'UNDO': {
      if (state.undoStack.length === 0) return state;
      const prevNodes = state.undoStack[state.undoStack.length - 1]!;
      return {
        ...state,
        nodes: prevNodes,
        proseDraft: serializeOutlinerToMarkdown(prevNodes),
        undoStack: state.undoStack.slice(0, -1),
        saveState: 'dirty',
        templatePicker: null,
      };
    }
  }
}
