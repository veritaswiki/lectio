import {
  isRestorableElement,
  type FocusDocumentLike,
  type FocusableElementLike,
} from './focusRestore.ts';
import {
  captureScrollAnchor,
  restoreScrollAnchor,
  type RectTargetLike,
  type ScrollAnchor,
  type ScrollContainerLike,
} from './scrollLock.ts';

export type SplitPaneId = 'source' | 'margin';

export interface CaretSnapshot {
  kind: 'input' | 'contenteditable' | 'none';
  selectionStart: number;
  selectionEnd: number;
}

export interface SplitPaneAnchor {
  pane: SplitPaneId;
  scrollAnchor: ScrollAnchor | null;
  caret: CaretSnapshot | null;
  element: FocusableElementLike | null;
}

export interface SplitPaneFocusState {
  activePane: SplitPaneId;
  anchors: Record<SplitPaneId, SplitPaneAnchor | null>;
}

export interface InputSelectionLike extends FocusableElementLike {
  selectionStart?: number | null;
  selectionEnd?: number | null;
  setSelectionRange?: (start: number, end: number) => void;
  value?: string;
}

export interface ContentEditableLike extends FocusableElementLike {
  isContentEditable?: boolean;
  textContent?: string | null;
}

export interface DualPaneScrollRefs {
  sourceScroll: ScrollContainerLike | null;
  sourceTarget?: RectTargetLike | null;
  sourceBlockIndex?: number | null;
  marginScroll: ScrollContainerLike | null;
  marginTarget?: RectTargetLike | null;
  marginBlockIndex?: number | null;
}

export interface DualPaneSnapshot {
  activePane: SplitPaneId;
  source: SplitPaneAnchor;
  margin: SplitPaneAnchor;
}

export function createSplitPaneFocusState(initialPane: SplitPaneId = 'source'): SplitPaneFocusState {
  return {
    activePane: initialPane,
    anchors: {
      source: null,
      margin: null,
    },
  };
}

export function resolveNextSplitPane(
  current: SplitPaneId,
  direction: 'toggle' | 'source' | 'margin' = 'toggle',
): SplitPaneId {
  if (direction === 'source') return 'source';
  if (direction === 'margin') return 'margin';
  return current === 'source' ? 'margin' : 'source';
}

export function captureCaretSnapshot(el: unknown): CaretSnapshot | null {
  if (!el || typeof el !== 'object') return null;
  const inputLike = el as InputSelectionLike;
  if (
    typeof inputLike.setSelectionRange === 'function' &&
    typeof inputLike.selectionStart === 'number' &&
    typeof inputLike.selectionEnd === 'number'
  ) {
    const maxLen = typeof inputLike.value === 'string' ? inputLike.value.length : Number.MAX_SAFE_INTEGER;
    const start = Math.max(0, Math.min(maxLen, inputLike.selectionStart));
    const end = Math.max(start, Math.min(maxLen, inputLike.selectionEnd));
    return { kind: 'input', selectionStart: start, selectionEnd: end };
  }

  const editable = el as ContentEditableLike;
  if (editable.isContentEditable) {
    const win = globalThis as {
      getSelection?: () => {
        rangeCount: number;
        getRangeAt: (idx: number) => {
          startOffset: number;
          endOffset: number;
          startContainer: unknown;
        };
      } | null;
    };
    const sel = typeof win.getSelection === 'function' ? win.getSelection() : null;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const start = Math.max(0, Number.isFinite(range.startOffset) ? range.startOffset : 0);
      const end = Math.max(start, Number.isFinite(range.endOffset) ? range.endOffset : start);
      return { kind: 'contenteditable', selectionStart: start, selectionEnd: end };
    }
    return { kind: 'contenteditable', selectionStart: 0, selectionEnd: 0 };
  }

  return { kind: 'none', selectionStart: 0, selectionEnd: 0 };
}

export function restoreCaretSnapshot(el: unknown, caret: CaretSnapshot | null): boolean {
  if (!el || !caret || caret.kind === 'none' || typeof el !== 'object') return false;
  if (caret.kind === 'input') {
    const inputLike = el as InputSelectionLike;
    if (typeof inputLike.setSelectionRange !== 'function') return false;
    const maxLen = typeof inputLike.value === 'string' ? inputLike.value.length : Number.MAX_SAFE_INTEGER;
    const start = Math.max(0, Math.min(maxLen, caret.selectionStart));
    const end = Math.max(start, Math.min(maxLen, caret.selectionEnd));
    try {
      inputLike.setSelectionRange(start, end);
      return true;
    } catch {
      return false;
    }
  }
  if (caret.kind === 'contenteditable') {
    const editable = el as ContentEditableLike & { firstChild?: unknown };
    const doc = (globalThis as {
      document?: {
        createRange?: () => {
          setStart: (node: unknown, offset: number) => void;
          setEnd: (node: unknown, offset: number) => void;
        };
      };
      getSelection?: () => {
        removeAllRanges: () => void;
        addRange: (r: unknown) => void;
      } | null;
    }).document;
    const sel =
      typeof (globalThis as { getSelection?: () => unknown }).getSelection === 'function'
        ? (
            globalThis as {
              getSelection: () => { removeAllRanges: () => void; addRange: (r: unknown) => void } | null;
            }
          ).getSelection()
        : null;
    const textNode = editable.firstChild ?? editable;
    const maxLen = typeof editable.textContent === 'string' ? editable.textContent.length : 0;
    const start = Math.max(0, Math.min(maxLen, caret.selectionStart));
    const end = Math.max(start, Math.min(maxLen, caret.selectionEnd));
    if (doc?.createRange && sel) {
      try {
        const range = doc.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, end);
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function capturePaneAnchor(
  pane: SplitPaneId,
  scrollEl: ScrollContainerLike | null,
  activeEl: unknown,
  targetEl: RectTargetLike | null = null,
  blockIndex: number | null = null,
  doc?: FocusDocumentLike | null,
): SplitPaneAnchor {
  const restorable = isRestorableElement(activeEl, doc) ? activeEl : null;
  return {
    pane,
    scrollAnchor: captureScrollAnchor(scrollEl, targetEl, blockIndex),
    caret: restorable ? captureCaretSnapshot(restorable) : null,
    element: restorable,
  };
}

export function restorePaneAnchor(
  anchor: SplitPaneAnchor | null,
  scrollEl: ScrollContainerLike | null,
  targetEl: RectTargetLike | null = null,
  fallbackEl: FocusableElementLike | null = null,
  doc?: FocusDocumentLike | null,
): { focused: boolean; caretRestored: boolean; scrollDelta: number } {
  const savedTop = anchor?.scrollAnchor?.scrollTop ?? null;
  const focusTarget =
    anchor?.element && isRestorableElement(anchor.element, doc)
      ? anchor.element
      : fallbackEl && isRestorableElement(fallbackEl, doc)
        ? fallbackEl
        : null;

  let focused = false;
  let caretRestored = false;
  if (focusTarget) {
    try {
      focusTarget.focus({ preventScroll: true });
      focused = true;
    } catch {
      focused = false;
    }
    if (focused && anchor?.caret) {
      caretRestored = restoreCaretSnapshot(focusTarget, anchor.caret);
    }
  }

  let scrollDelta = 0;
  if (scrollEl && anchor?.scrollAnchor) {
    scrollDelta = restoreScrollAnchor(scrollEl, targetEl, anchor.scrollAnchor);
  } else if (scrollEl && savedTop !== null && Number.isFinite(scrollEl.scrollTop)) {
    const nextTop = Math.max(0, Math.round(savedTop));
    scrollDelta = nextTop - scrollEl.scrollTop;
    if (Math.abs(scrollDelta) >= 0.5) {
      scrollEl.scrollTop = nextTop;
    } else {
      scrollDelta = 0;
    }
  }

  return { focused, caretRestored, scrollDelta };
}

export function recordPaneSwitch(
  state: SplitPaneFocusState,
  nextPane: SplitPaneId,
  outgoingAnchor: SplitPaneAnchor,
): SplitPaneFocusState {
  return {
    activePane: nextPane,
    anchors: {
      ...state.anchors,
      [outgoingAnchor.pane]: outgoingAnchor,
    },
  };
}

export function captureDualPaneAnchors(
  activePane: SplitPaneId,
  refs: DualPaneScrollRefs,
  activeEl: unknown,
  doc?: FocusDocumentLike | null,
): DualPaneSnapshot {
  return {
    activePane,
    source: capturePaneAnchor(
      'source',
      refs.sourceScroll,
      activePane === 'source' ? activeEl : null,
      refs.sourceTarget ?? null,
      refs.sourceBlockIndex ?? null,
      doc,
    ),
    margin: capturePaneAnchor(
      'margin',
      refs.marginScroll,
      activePane === 'margin' ? activeEl : null,
      refs.marginTarget ?? null,
      refs.marginBlockIndex ?? null,
      doc,
    ),
  };
}

export function restoreDualPaneAnchors(
  snapshot: DualPaneSnapshot,
  refs: DualPaneScrollRefs,
  doc?: FocusDocumentLike | null,
): { sourceScrollDelta: number; marginScrollDelta: number; caretRestored: boolean; focused: boolean } {
  const sourceRes =
    snapshot.activePane === 'source'
      ? restorePaneAnchor(snapshot.source, refs.sourceScroll, refs.sourceTarget ?? null, null, doc)
      : {
          focused: false,
          caretRestored: false,
          scrollDelta: restoreScrollAnchor(
            refs.sourceScroll,
            refs.sourceTarget ?? null,
            snapshot.source.scrollAnchor,
          ),
        };
  const marginRes =
    snapshot.activePane === 'margin'
      ? restorePaneAnchor(snapshot.margin, refs.marginScroll, refs.marginTarget ?? null, null, doc)
      : {
          focused: false,
          caretRestored: false,
          scrollDelta: restoreScrollAnchor(
            refs.marginScroll,
            refs.marginTarget ?? null,
            snapshot.margin.scrollAnchor,
          ),
        };

  return {
    sourceScrollDelta: sourceRes.scrollDelta,
    marginScrollDelta: marginRes.scrollDelta,
    caretRestored: snapshot.activePane === 'source' ? sourceRes.caretRestored : marginRes.caretRestored,
    focused: snapshot.activePane === 'source' ? sourceRes.focused : marginRes.focused,
  };
}
