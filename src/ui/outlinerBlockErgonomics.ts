import { indentOutlinerNode, outdentOutlinerNode } from '../../shared/outliner.ts';
import type { OutlinerNode } from '../../shared/types.ts';
import {
  captureScrollAnchor,
  preserveScrollTop,
  restoreScrollAnchor,
  type RectTargetLike,
  type ScrollContainerLike,
} from './scrollLock.ts';

export interface CaretSelection {
  start: number;
  end: number;
}

export type OutlinerBlockMoveCommand =
  | 'move_up'
  | 'move_down'
  | 'indent'
  | 'outdent'
  | 'undo'
  | 'redo';

export interface OutlinerBlockSnapshot {
  nodes: OutlinerNode[];
  focusedNodeId: string | null;
  editingNodeId: string | null;
  caret: CaretSelection | null;
}

export interface OutlinerErgonomicsState {
  nodes: OutlinerNode[];
  zoomRootId: string | null;
  focusedNodeId: string | null;
  editingNodeId: string | null;
  caret: CaretSelection | null;
  undoStack: OutlinerBlockSnapshot[];
  redoStack: OutlinerBlockSnapshot[];
}

export interface CaretTargetLike {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  focus: (options?: { preventScroll?: boolean }) => void;
  setSelectionRange?: (start: number, end: number) => void;
}

export interface OutlinerKeyEventLike {
  key: string;
  code?: string;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
}

export interface ScrollLockedMoveResult<T> {
  result: T;
  caret: CaretSelection | null;
  scrollDelta: number;
}

const MAX_HISTORY_DEPTH = 64;

function clampCaret(caret: CaretSelection | null, textLength: number): CaretSelection | null {
  if (!caret) return null;
  const max = Math.max(0, textLength);
  const start = Math.max(0, Math.min(max, Math.trunc(caret.start)));
  const end = Math.max(start, Math.min(max, Math.trunc(caret.end)));
  return { start, end };
}

function normalizeParentSiblings(nodes: readonly OutlinerNode[], parentId: string | null): OutlinerNode[] {
  const siblings = nodes
    .filter((n) => n.parent_id === parentId)
    .sort((a, b) => a.ord - b.ord);
  const ordById = new Map(siblings.map((n, idx) => [n.id, idx]));
  return nodes.map((n) => (ordById.has(n.id) ? { ...n, ord: ordById.get(n.id)! } : n));
}

function pushBounded(
  stack: readonly OutlinerBlockSnapshot[],
  entry: OutlinerBlockSnapshot,
): OutlinerBlockSnapshot[] {
  const next = [...stack, entry];
  return next.length > MAX_HISTORY_DEPTH ? next.slice(next.length - MAX_HISTORY_DEPTH) : next;
}

function snapshotOf(state: OutlinerErgonomicsState, caretOverride?: CaretSelection | null): OutlinerBlockSnapshot {
  return {
    nodes: state.nodes.map((n) => ({ ...n, aliases: [...n.aliases] })),
    focusedNodeId: state.focusedNodeId,
    editingNodeId: state.editingNodeId,
    caret: caretOverride !== undefined ? caretOverride : state.caret,
  };
}

export function createOutlinerErgonomicsState(
  nodes: readonly OutlinerNode[],
  options?: {
    zoomRootId?: string | null;
    focusedNodeId?: string | null;
    editingNodeId?: string | null;
    caret?: CaretSelection | null;
  },
): OutlinerErgonomicsState {
  const cloned = nodes.map((n) => ({ ...n, aliases: [...n.aliases] }));
  const focusedNodeId = options?.focusedNodeId ?? cloned[0]?.id ?? null;
  const editingNodeId = options?.editingNodeId ?? null;
  const activeNode = cloned.find((n) => n.id === (editingNodeId ?? focusedNodeId));
  return {
    nodes: cloned,
    zoomRootId: options?.zoomRootId ?? null,
    focusedNodeId,
    editingNodeId,
    caret: clampCaret(options?.caret ?? null, activeNode?.text.length ?? 0),
    undoStack: [],
    redoStack: [],
  };
}

export function classifyOutlinerKeyCommand(e: OutlinerKeyEventLike): OutlinerBlockMoveCommand | null {
  if (e.isComposing) return null;
  const meta = Boolean(e.metaKey);
  const ctrl = Boolean(e.ctrlKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);

  if (alt && !meta && !ctrl && !shift) {
    if (e.key === 'ArrowUp') return 'move_up';
    if (e.key === 'ArrowDown') return 'move_down';
  }
  if (e.key === 'Tab' && !meta && !ctrl && !alt) {
    return shift ? 'outdent' : 'indent';
  }
  if ((meta || ctrl) && !alt) {
    const k = e.key.toLowerCase();
    if ((e.code === 'KeyZ' || k === 'z') && !shift) return 'undo';
    if ((e.code === 'KeyZ' || k === 'z') && shift) return 'redo';
    if (ctrl && !meta && (e.code === 'KeyY' || k === 'y') && !shift) return 'redo';
  }
  return null;
}

export function moveOutlinerBlockSibling(
  nodes: readonly OutlinerNode[],
  nodeId: string,
  delta: -1 | 1,
): { nodes: OutlinerNode[]; moved: boolean } {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) return { nodes: [...nodes], moved: false };
  const siblings = nodes
    .filter((n) => n.parent_id === target.parent_id)
    .sort((a, b) => a.ord - b.ord);
  const idx = siblings.findIndex((s) => s.id === target.id);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) {
    return { nodes: [...nodes], moved: false };
  }
  const reordered = [...siblings];
  [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx]!, reordered[idx]!];
  const ordMap = new Map(reordered.map((n, i) => [n.id, i]));
  const now = Date.now();
  const nextNodes = nodes.map((n) =>
    ordMap.has(n.id) ? { ...n, ord: ordMap.get(n.id)!, updated_at: now } : n,
  );
  return { nodes: nextNodes, moved: true };
}

export function indentOutlinerBlock(
  nodes: readonly OutlinerNode[],
  nodeId: string,
): { nodes: OutlinerNode[]; moved: boolean } {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) return { nodes: [...nodes], moved: false };
  const siblings = nodes
    .filter((n) => n.parent_id === target.parent_id)
    .sort((a, b) => a.ord - b.ord);
  const idx = siblings.findIndex((s) => s.id === nodeId);
  if (idx <= 0) return { nodes: [...nodes], moved: false };
  const oldParentId = target.parent_id;
  const indented = indentOutlinerNode(nodes, nodeId);
  const normalized = normalizeParentSiblings(indented, oldParentId);
  return { nodes: normalized, moved: true };
}

export function outdentOutlinerBlock(
  nodes: readonly OutlinerNode[],
  nodeId: string,
  zoomRootId: string | null = null,
): { nodes: OutlinerNode[]; moved: boolean } {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target || target.parent_id === null || target.parent_id === zoomRootId) {
    return { nodes: [...nodes], moved: false };
  }
  const oldParentId = target.parent_id;
  const outdented = outdentOutlinerNode(nodes, nodeId);
  const normalized = normalizeParentSiblings(outdented, oldParentId);
  return { nodes: normalized, moved: true };
}

export function applyOutlinerBlockCommand(
  state: OutlinerErgonomicsState,
  command: OutlinerBlockMoveCommand,
  options?: {
    nodeId?: string;
    caret?: CaretSelection | null;
  },
): OutlinerErgonomicsState {
  if (command === 'undo') {
    if (state.undoStack.length === 0) return state;
    const previous = state.undoStack[state.undoStack.length - 1]!;
    const currentSnap = snapshotOf(state, options?.caret);
    return {
      ...state,
      nodes: previous.nodes,
      focusedNodeId: previous.focusedNodeId,
      editingNodeId: previous.editingNodeId,
      caret: previous.caret,
      undoStack: state.undoStack.slice(0, -1),
      redoStack: pushBounded(state.redoStack, currentSnap),
    };
  }

  if (command === 'redo') {
    if (state.redoStack.length === 0) return state;
    const nextSnap = state.redoStack[state.redoStack.length - 1]!;
    const currentSnap = snapshotOf(state, options?.caret);
    return {
      ...state,
      nodes: nextSnap.nodes,
      focusedNodeId: nextSnap.focusedNodeId,
      editingNodeId: nextSnap.editingNodeId,
      caret: nextSnap.caret,
      undoStack: pushBounded(state.undoStack, currentSnap),
      redoStack: state.redoStack.slice(0, -1),
    };
  }

  const targetId = options?.nodeId ?? state.editingNodeId ?? state.focusedNodeId;
  if (!targetId) return state;
  const targetNode = state.nodes.find((n) => n.id === targetId);
  if (!targetNode) return state;

  const activeCaret = clampCaret(
    options?.caret !== undefined ? options.caret : state.caret,
    targetNode.text.length,
  );

  const opResult =
    command === 'move_up'
      ? moveOutlinerBlockSibling(state.nodes, targetId, -1)
      : command === 'move_down'
        ? moveOutlinerBlockSibling(state.nodes, targetId, 1)
        : command === 'indent'
          ? indentOutlinerBlock(state.nodes, targetId)
          : outdentOutlinerBlock(state.nodes, targetId, state.zoomRootId);

  if (!opResult.moved) {
    return activeCaret !== state.caret ? { ...state, caret: activeCaret } : state;
  }

  const beforeSnap = snapshotOf(state, activeCaret);
  return {
    ...state,
    nodes: opResult.nodes,
    focusedNodeId: targetId,
    editingNodeId: state.editingNodeId === targetId ? targetId : state.editingNodeId,
    caret: activeCaret,
    undoStack: pushBounded(state.undoStack, beforeSnap),
    redoStack: [],
  };
}

export function captureEditableCaret(el: CaretTargetLike | null): CaretSelection | null {
  if (!el) return null;
  const max = el.value.length;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) {
    return { start: max, end: max };
  }
  return clampCaret({ start, end }, max);
}

export function restoreEditableCaret(
  el: CaretTargetLike | null,
  caret: CaretSelection | null,
): boolean {
  if (!el) return false;
  try {
    el.focus({ preventScroll: true });
    if (caret) {
      const clamped = clampCaret(caret, el.value.length);
      if (clamped) {
        if (typeof el.setSelectionRange === 'function') {
          el.setSelectionRange(clamped.start, clamped.end);
        } else {
          el.selectionStart = clamped.start;
          el.selectionEnd = clamped.end;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function runScrollLockedBlockMove<T>(options: {
  scrollEl: ScrollContainerLike | null;
  targetEl: (RectTargetLike & CaretTargetLike) | null;
  blockIndex?: number | null;
  execute: () => T;
  resolveAfterTarget?: () => (RectTargetLike & CaretTargetLike) | null;
}): ScrollLockedMoveResult<T> {
  const { scrollEl, targetEl, blockIndex = null, execute, resolveAfterTarget } = options;
  const anchor = captureScrollAnchor(scrollEl, targetEl, blockIndex);
  const caret = captureEditableCaret(targetEl);
  const result = execute();
  const afterTarget = resolveAfterTarget ? resolveAfterTarget() : targetEl;
  restoreEditableCaret(afterTarget, caret);
  let scrollDelta = 0;
  if (scrollEl && anchor) {
    scrollDelta = restoreScrollAnchor(scrollEl, afterTarget, anchor);
    if (scrollDelta === 0 && Math.abs(scrollEl.scrollTop - anchor.scrollTop) >= 0.5 && !afterTarget) {
      scrollDelta = preserveScrollTop(scrollEl, anchor.scrollTop);
    }
  }
  return { result, caret, scrollDelta };
}
