import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampFloatRect,
  computeDockPreviewRect,
  createDetachedRect,
  hitTestDockZone,
  resizeFloatRect,
  type PanelBounds,
} from '../src/ui/dockGeometry.ts';

const BOUNDS: PanelBounds = {
  minWidth: 240,
  maxWidth: 520,
  minHeight: 260,
  maxHeight: 760,
};

test('hitTestDockZone detects left, right, bottom, sidebar, and float zones accurately', () => {
  assert.equal(hitTestDockZone(20, 400, 1440, 900, { allowBottom: true }), 'left');
  assert.equal(hitTestDockZone(1420, 400, 1440, 900, { allowBottom: true }), 'right');
  assert.equal(hitTestDockZone(720, 880, 1440, 900, { allowBottom: true }), 'bottom');
  assert.equal(hitTestDockZone(720, 880, 1440, 900, { allowBottom: false }), 'float');
  assert.equal(hitTestDockZone(720, 400, 1440, 900, { allowBottom: true }), 'float');

  assert.equal(
    hitTestDockZone(180, 420, 1440, 900, {
      allowSidebar: true,
      sidebarDock: 'left',
      sidebarWidth: 252,
    }),
    'sidebar',
  );
  assert.equal(
    hitTestDockZone(1260, 420, 1440, 900, {
      allowSidebar: true,
      sidebarDock: 'right',
      sidebarWidth: 252,
    }),
    'sidebar',
  );
});

test('clampFloatRect keeps panels strictly inside viewport bounds even on tiny screens', () => {
  const clamped = clampFloatRect({ x: -100, y: 9999, w: 900, h: 900 }, 1440, 900, BOUNDS);
  assert.equal(clamped.w, 520);
  assert.equal(clamped.h, 760);
  assert.ok(clamped.x >= 8 && clamped.x + clamped.w <= 1432);
  assert.ok(clamped.y >= 8 && clamped.y + clamped.h <= 892);

  const mobileClamped = clampFloatRect({ x: 50, y: 50, w: 400, h: 600 }, 390, 640, BOUNDS);
  assert.equal(mobileClamped.w, 374);
  assert.ok(mobileClamped.x + mobileClamped.w <= 382);
});

test('resizeFloatRect handles all 8 directions while anchoring opposite edges', () => {
  const start = { x: 400, y: 200, w: 320, h: 400 };

  // East expands right without moving x
  const e = resizeFloatRect(start, 'e', 60, 0, 1440, 900, BOUNDS);
  assert.equal(e.x, 400);
  assert.equal(e.w, 380);

  // West moves x left and preserves right edge (720)
  const w = resizeFloatRect(start, 'w', -50, 0, 1440, 900, BOUNDS);
  assert.equal(w.x + w.w, 720);
  assert.equal(w.w, 370);

  // North moves y up and preserves bottom edge (600)
  const n = resizeFloatRect(start, 'n', 0, -40, 1440, 900, BOUNDS);
  assert.equal(n.y + n.h, 600);
  assert.equal(n.h, 440);

  // NW corner moves both x and y while preserving bottom-right corner (720, 600)
  const nw = resizeFloatRect(start, 'nw', 30, 50, 1440, 900, BOUNDS);
  assert.equal(nw.x + nw.w, 720);
  assert.equal(nw.y + nw.h, 600);
  assert.equal(nw.w, 290);
  assert.equal(nw.h, 350);

  // SE respects viewport bottom boundary when y=200 (900 - 200 - 8 = 692)
  const se = resizeFloatRect(start, 'se', 500, 600, 1440, 900, BOUNDS);
  assert.equal(se.w, 520);
  assert.equal(se.h, 692);
  assert.equal(se.y + se.h, 892);

  // SE respects maxHeight (760) when ample viewport space exists
  const seRoomy = resizeFloatRect({ x: 400, y: 40, w: 320, h: 400 }, 'se', 500, 600, 1440, 900, BOUNDS);
  assert.equal(seRoomy.w, 520);
  assert.equal(seRoomy.h, 760);
});

test('createDetachedRect and computeDockPreviewRect produce valid non-empty rectangles', () => {
  const detached = createDetachedRect(700, 300, { x: 0, y: 0, w: 300, h: 520 }, 1440, 900, BOUNDS);
  assert.equal(detached.x, 550);
  assert.equal(detached.y, 280);

  for (const zone of ['left', 'right', 'bottom', 'sidebar'] as const) {
    const preview = computeDockPreviewRect(zone, 1440, 900, { railWidth: 280, bottomHeight: 260 });
    assert.ok(preview.w > 100 && preview.h > 100);
  }
});
