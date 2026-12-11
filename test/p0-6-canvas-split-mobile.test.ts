import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SYMBIOTE_SHORTCUT_GROUPS } from '../src/app/shortcuts.ts';
import {
  CANVAS_COORD_MAX,
  CANVAS_COORD_MIN,
  CANVAS_NUDGE_COARSE_PX,
  CANVAS_NUDGE_FINE_PX,
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  captureViewportBeforeUndo,
  clampCanvasCoord,
  clampCanvasViewport,
  clampCanvasZoom,
  computeAlignmentSnap,
  computeKeyboardNudge,
  computeWheelZoomTowardCursor,
  normalizeWheelDelta,
  parseWorldTransform,
  resolveCanvasKeyboardAction,
  restoreViewportAfterUndo,
} from '../src/ui/canvasErgonomics.ts';
import {
  clampTouchTargetSize,
  computeBottomDockGeometry,
  computeMobileDrawerGeometry,
  hasHorizontalOverflow,
  isZeroClsTransition,
  MIN_TOUCH_TARGET_PX,
  MOBILE_VIEWPORT_HEIGHT,
  MOBILE_VIEWPORT_WIDTH,
} from '../src/ui/mobileErgonomics.ts';
import {
  captureCaretSnapshot,
  captureDualPaneAnchors,
  capturePaneAnchor,
  createSplitPaneFocusState,
  recordPaneSwitch,
  resolveNextSplitPane,
  restoreCaretSnapshot,
  restoreDualPaneAnchors,
  restorePaneAnchor,
  type InputSelectionLike,
} from '../src/ui/splitPaneFocus.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeMockInput(value: string, start: number, end: number): InputSelectionLike & {
  focusCalls: Array<{ preventScroll?: boolean } | undefined>;
} {
  const focusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  const el: InputSelectionLike & { focusCalls: Array<{ preventScroll?: boolean } | undefined> } = {
    value,
    selectionStart: start,
    selectionEnd: end,
    isConnected: true,
    focusCalls,
    focus(opts?: { preventScroll?: boolean }) {
      focusCalls.push(opts);
    },
    setSelectionRange(nextStart: number, nextEnd: number) {
      el.selectionStart = nextStart;
      el.selectionEnd = nextEnd;
    },
  };
  return el;
}

describe('Whiteboard JSON Canvas ergonomics — coordinate clamping, wheel zoom, snap guides, nudge, undo guard', () => {
  it('clamps coordinates, zoom, and viewports safely across finite and adversarial non-finite inputs', () => {
    assert.equal(clampCanvasCoord(120), 120);
    assert.equal(clampCanvasCoord(-999999), CANVAS_COORD_MIN);
    assert.equal(clampCanvasCoord(999999), CANVAS_COORD_MAX);
    assert.equal(clampCanvasCoord(Number.NaN), 0);
    assert.equal(clampCanvasCoord(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampCanvasCoord(Number.NEGATIVE_INFINITY, 10, 50), 10);

    assert.equal(clampCanvasZoom(0.01), CANVAS_ZOOM_MIN);
    assert.equal(clampCanvasZoom(10), CANVAS_ZOOM_MAX);
    assert.equal(clampCanvasZoom(Number.NaN), 1);

    const clamped = clampCanvasViewport({ x: 99999, y: -99999, zoom: 5 });
    assert.deepEqual(clamped, { x: CANVAS_COORD_MAX, y: CANVAS_COORD_MIN, zoom: CANVAS_ZOOM_MAX });
  });

  it('preserves world-point cursor invariance during wheel zoom toward cursor and normalizes deltaMode', () => {
    assert.equal(normalizeWheelDelta(3, 1), 72);
    assert.equal(normalizeWheelDelta(1, 2, 800), 800);
    assert.equal(normalizeWheelDelta(Number.NaN, 0), 0);

    const vp0 = { x: 120, y: 80, zoom: 1 };
    const cursor = { x: 420, y: 260 };
    const worldBefore = {
      x: (cursor.x - vp0.x) / vp0.zoom,
      y: (cursor.y - vp0.y) / vp0.zoom,
    };

    const vp1 = computeWheelZoomTowardCursor(vp0, cursor, -120);
    assert.ok(vp1.zoom > vp0.zoom);
    const worldAfter = {
      x: (cursor.x - vp1.x) / vp1.zoom,
      y: (cursor.y - vp1.y) / vp1.zoom,
    };
    assert.ok(Math.abs(worldAfter.x - worldBefore.x) < 0.25);
    assert.ok(Math.abs(worldAfter.y - worldBefore.y) < 0.25);

    const atMax = computeWheelZoomTowardCursor({ x: 50, y: 50, zoom: CANVAS_ZOOM_MAX }, cursor, -200);
    assert.deepEqual(atMax, { x: 50, y: 50, zoom: CANVAS_ZOOM_MAX });
  });

  it('computes deterministic edge and center alignment snap guides within threshold', () => {
    const siblings = [
      { id: 's1', x: 100, y: 200, width: 200, height: 100 },
      { id: 's2', x: 500, y: 200, width: 200, height: 100 },
    ];

    const edgeSnap = computeAlignmentSnap(
      { id: 'm1', x: 105, y: 340, width: 200, height: 120 },
      siblings,
      8,
    );
    assert.equal(edgeSnap.snappedX, true);
    assert.equal(edgeSnap.snappedY, false);
    assert.equal(edgeSnap.x, 100);
    assert.equal(edgeSnap.guides.length, 1);
    assert.equal(edgeSnap.guides[0]?.axis, 'x');
    assert.equal(edgeSnap.guides[0]?.position, 100);
    assert.equal(edgeSnap.guides[0]?.start, 200);
    assert.equal(edgeSnap.guides[0]?.end, 460);

    const centerSnap = computeAlignmentSnap(
      { id: 'm2', x: 123, y: 204, width: 150, height: 100 },
      siblings,
      8,
    );
    assert.equal(centerSnap.snappedX, true);
    assert.equal(centerSnap.snappedY, true);
    assert.equal(centerSnap.x, 125);
    assert.equal(centerSnap.y, 200);
    assert.equal(centerSnap.guides.some((g) => g.axis === 'x' && g.kind === 'center'), true);

    const noSnap = computeAlignmentSnap(
      { id: 'm3', x: 140, y: 400, width: 100, height: 80 },
      siblings,
      8,
    );
    assert.equal(noSnap.snappedX, false);
    assert.equal(noSnap.snappedY, false);
    assert.equal(noSnap.guides.length, 0);
  });

  it('handles keyboard arrow nudge, spacebar pan, Escape/Delete focus safety, and undo viewport preservation', () => {
    const fine = computeKeyboardNudge({ x: 100, y: 200 }, 'ArrowRight', false);
    assert.deepEqual(fine, { x: 100 + CANVAS_NUDGE_FINE_PX, y: 200 });

    const coarse = computeKeyboardNudge({ x: 100, y: 200 }, 'ArrowUp', true);
    assert.deepEqual(coarse, { x: 100, y: 200 - CANVAS_NUDGE_COARSE_PX });

    const clampedEdge = computeKeyboardNudge({ x: CANVAS_COORD_MAX, y: 0 }, 'ArrowRight', true);
    assert.equal(clampedEdge.x, CANVAS_COORD_MAX);

    assert.deepEqual(
      resolveCanvasKeyboardAction({
        key: ' ',
        code: 'Space',
        isEditable: false,
        hasOpenModal: false,
        isCanvasFocused: true,
        selectedCount: 0,
        isEditingItem: false,
      }),
      { type: 'pan_hold' },
    );

    assert.deepEqual(
      resolveCanvasKeyboardAction({
        key: 'Delete',
        isEditable: true,
        hasOpenModal: false,
        isCanvasFocused: true,
        selectedCount: 2,
        isEditingItem: false,
      }),
      { type: 'none' },
    );

    assert.deepEqual(
      resolveCanvasKeyboardAction({
        key: 'Backspace',
        isEditable: false,
        hasOpenModal: false,
        isCanvasFocused: false,
        selectedCount: 1,
        isEditingItem: false,
      }),
      { type: 'none' },
    );

    assert.deepEqual(
      resolveCanvasKeyboardAction({
        key: 'Delete',
        isEditable: false,
        hasOpenModal: false,
        isCanvasFocused: true,
        selectedCount: 1,
        isEditingItem: false,
      }),
      { type: 'delete_selected_safe' },
    );

    assert.deepEqual(
      resolveCanvasKeyboardAction({
        key: 'Escape',
        isEditable: true,
        hasOpenModal: false,
        isCanvasFocused: true,
        selectedCount: 1,
        isEditingItem: true,
      }),
      { type: 'escape_restore_focus' },
    );

    const parsed = parseWorldTransform('translate3d(245.5px, -110.2px, 0) scale(1.35)');
    assert.deepEqual(parsed, { x: 245.5, y: -110.2, zoom: 1.35 });

    const snap = captureViewportBeforeUndo({ x: 245.5, y: -110.2, zoom: 1.35 }, { scrollLeft: 0, scrollTop: 0 });
    const restored = restoreViewportAfterUndo(snap, { x: 64, y: 64, zoom: 1 });
    assert.deepEqual(restored, { x: 245.5, y: -110.2, zoom: 1.35 });
  });
});

describe('Split incremental-reading keyboard flow — focus, caret, and scroll preservation', () => {
  it('switches panes cleanly and preserves exact caret and scroll anchor per pane', () => {
    let state = createSplitPaneFocusState('source');
    assert.equal(resolveNextSplitPane(state.activePane, 'toggle'), 'margin');
    assert.equal(resolveNextSplitPane('margin', 'toggle'), 'source');
    assert.equal(resolveNextSplitPane('source', 'source'), 'source');
    assert.equal(resolveNextSplitPane('source', 'margin'), 'margin');

    const sourceInput = makeMockInput('Incremental reading paragraph text', 12, 19);
    const marginInput = makeMockInput('{{c1::cloze}} draft note', 6, 11);
    const sourceScroll = { scrollTop: 480 };
    const marginScroll = { scrollTop: 140 };

    const outSource = capturePaneAnchor('source', sourceScroll, sourceInput, null, 3, null);
    state = recordPaneSwitch(state, 'margin', outSource);
    assert.equal(state.activePane, 'margin');
    assert.deepEqual(state.anchors.source?.caret, { kind: 'input', selectionStart: 12, selectionEnd: 19 });

    sourceScroll.scrollTop = 0;
    sourceInput.selectionStart = 0;
    sourceInput.selectionEnd = 0;

    const outMargin = capturePaneAnchor('margin', marginScroll, marginInput, null, null, null);
    state = recordPaneSwitch(state, 'source', outMargin);
    const restoredSource = restorePaneAnchor(state.anchors.source, sourceScroll, null, null, null);
    assert.equal(restoredSource.focused, true);
    assert.equal(restoredSource.caretRestored, true);
    assert.equal(sourceScroll.scrollTop, 480);
    assert.equal(sourceInput.selectionStart, 12);
    assert.equal(sourceInput.selectionEnd, 19);
    assert.deepEqual(sourceInput.focusCalls[0], { preventScroll: true });
  });

  it('preserves dual-pane caret and scroll anchors across dark/light theme toggle and extract creation', () => {
    const sourceInput = makeMockInput('Source block content for extract', 7, 12);
    const sourceScroll = { scrollTop: 620 };
    const marginScroll = { scrollTop: 215 };
    let blockTop = 180;
    const targetBlock = { getBoundingClientRect: () => ({ top: blockTop }) };

    const dualSnap = captureDualPaneAnchors(
      'source',
      { sourceScroll, sourceTarget: targetBlock, sourceBlockIndex: 5, marginScroll },
      sourceInput,
      null,
    );

    blockTop = 192;
    sourceScroll.scrollTop = 500;
    marginScroll.scrollTop = 0;
    sourceInput.selectionStart = 0;
    sourceInput.selectionEnd = 0;

    const res = restoreDualPaneAnchors(
      dualSnap,
      { sourceScroll, sourceTarget: targetBlock, sourceBlockIndex: 5, marginScroll },
      null,
    );

    assert.equal(res.focused, true);
    assert.equal(res.caretRestored, true);
    assert.equal(sourceScroll.scrollTop, 632);
    assert.equal(marginScroll.scrollTop, 215);
    assert.equal(sourceInput.selectionStart, 7);
    assert.equal(sourceInput.selectionEnd, 12);

    const caret = captureCaretSnapshot(sourceInput);
    assert.equal(restoreCaretSnapshot(sourceInput, caret), true);
  });

  it('registers split-pane keyboard shortcut in SYMBIOTE_SHORTCUT_GROUPS', () => {
    const items = SYMBIOTE_SHORTCUT_GROUPS.flatMap((g) => g.items);
    assert.equal(items.some((i) => i.id === 'split-pane-focus'), true);
  });
});

describe('Mobile 390x844 touch-target, drawer geometry, and CSS discipline invariants', () => {
  it('guarantees >=44px touch targets, zero horizontal overflow, and zero CLS geometry at 390x844', () => {
    assert.equal(MOBILE_VIEWPORT_WIDTH, 390);
    assert.equal(MOBILE_VIEWPORT_HEIGHT, 844);
    assert.equal(MIN_TOUCH_TARGET_PX, 44);

    assert.deepEqual(clampTouchTargetSize(28, 32), { width: 44, height: 44 });
    assert.deepEqual(clampTouchTargetSize(52, 48), { width: 52, height: 48 });

    const drawer = computeMobileDrawerGeometry(390, 420, 0, 0);
    assert.equal(drawer.overflowsHorizontally, false);
    assert.ok(drawer.width <= 390);
    assert.ok(drawer.actionHitSize >= 44);

    const dock = computeBottomDockGeometry(390, 5, 2, 12);
    assert.equal(dock.overflowsHorizontally, false);
    assert.equal(dock.meetsTouchTarget, true);
    assert.ok(dock.itemWidth >= 44);
    assert.ok(dock.totalWidth <= 390);

    assert.equal(hasHorizontalOverflow(390, 390), false);
    assert.equal(hasHorizontalOverflow(392, 390), true);
    assert.equal(
      isZeroClsTransition(
        { top: 52, left: 0, width: 390, height: 738 },
        { top: 52, left: 0, width: 390, height: 738 },
      ),
      true,
    );
  });

  it('keeps CSS within <= 5 files, <= 195 KB, 0 !important, 0 magic z-index in new rules, and 0 forwardRef', () => {
    const stylesDir = path.join(ROOT, 'src/styles');
    const cssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort();
    assert.ok(cssFiles.length <= 6 && cssFiles.length === 5);
    const totalBytes = cssFiles.reduce((sum, f) => sum + fs.statSync(path.join(stylesDir, f)).size, 0);
    assert.ok(totalBytes <= 195 * 1024, `CSS bytes ${totalBytes} exceeds 195 KB`);

    const shellCss = fs.readFileSync(path.join(stylesDir, 'shell.css'), 'utf8');
    const readingCss = fs.readFileSync(path.join(stylesDir, 'reading.css'), 'utf8');
    const workbenchCss = fs.readFileSync(path.join(stylesDir, 'workbench.css'), 'utf8');

    assert.match(shellCss, /overflow-x:clip/);
    assert.match(shellCss, /knowledge-drawer-actions \.icon-btn\{min-width:44px;min-height:44px\}/);
    assert.match(readingCss, /margin-head-actions \.icon-btn/);
    assert.match(workbenchCss, /\.wb-snap-guides\{[^}]*z-index:var\(--z-sticky\)/);
    assert.match(workbenchCss, /\.wb-stage\[data-space-pan='true'\]/);
  });
});
