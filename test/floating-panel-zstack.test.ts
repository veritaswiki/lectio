import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { clampFloatRect, hitTestDockZone, resizeFloatRect } from '../src/ui/dockGeometry.ts';
import {
  allocateFloatPanelId,
  FLOAT_Z_MAX,
  FLOAT_Z_MIN,
  focusFloatPanel,
  getInitialFloatZIndex,
  registerFloatPanel,
  resetFloatZStack,
  unregisterFloatPanel,
} from '../src/ui/floatZStack.ts';

describe('floatZStack & FloatingPanel geometry boundaries', () => {
  beforeEach(() => {
    resetFloatZStack();
  });

  it('bounds z-index strictly within [70, 78] from 1 up to 50 panels and preserves monotonic order', () => {
    const zById = new Map<number, number>();
    for (let i = 0; i < 50; i += 1) {
      const id = allocateFloatPanelId();
      const initZ = getInitialFloatZIndex();
      assert.ok(initZ >= FLOAT_Z_MIN && initZ <= FLOAT_Z_MAX);
      registerFloatPanel({ id, setZ: (z) => zById.set(id, z) });
    }
    const ordered = Array.from(zById.entries()).sort((a, b) => a[0] - b[0]);
    assert.equal(ordered.length, 50);
    assert.equal(ordered[0]![1], FLOAT_Z_MIN);
    assert.equal(ordered[ordered.length - 1]![1], FLOAT_Z_MAX);
    for (let i = 1; i < ordered.length; i += 1) {
      const z = ordered[i]![1];
      assert.ok(z >= FLOAT_Z_MIN && z <= FLOAT_Z_MAX);
      assert.ok(z >= ordered[i - 1]![1]);
    }
  });

  it('promotes focused panel to top, deduplicates re-registration, and ignores unknown IDs', () => {
    const zMap = new Map<number, number>();
    const ids = [allocateFloatPanelId(), allocateFloatPanelId(), allocateFloatPanelId()];
    ids.forEach((id) => registerFloatPanel({ id, setZ: (z) => zMap.set(id, z) }));
    assert.deepEqual(
      ids.map((id) => zMap.get(id)),
      [70, 71, 72],
    );

    focusFloatPanel(ids[0]!);
    assert.equal(zMap.get(ids[0]!), 72);
    assert.equal(zMap.get(ids[1]!), 70);
    assert.equal(zMap.get(ids[2]!), 71);

    registerFloatPanel({ id: ids[1]!, setZ: (z) => zMap.set(ids[1]!, z) });
    assert.equal(zMap.get(ids[1]!), 72);

    focusFloatPanel(9999);
    unregisterFloatPanel(9999);
    assert.equal(zMap.get(ids[1]!), 72);

    unregisterFloatPanel(ids[0]!);
    assert.equal(zMap.get(ids[2]!), 70);
    assert.equal(zMap.get(ids[1]!), 71);
  });

  it('clamps and resizes safely under tiny viewports and extreme deltas', () => {
    const bounds = { minWidth: 280, maxWidth: 600, minHeight: 220, maxHeight: 500 };
    const tiny = clampFloatRect({ x: -500, y: 9999, w: 900, h: 900 }, 240, 200, bounds);
    assert.ok(tiny.x >= 8 && tiny.y >= 8);
    assert.ok(tiny.w <= 224 && tiny.h <= 184);

    const resized = resizeFloatRect({ x: 100, y: 100, w: 320, h: 260 }, 'nw', -5000, -5000, 1280, 800, bounds);
    assert.ok(resized.x >= 8 && resized.y >= 8);
    assert.ok(resized.w <= bounds.maxWidth && resized.h <= bounds.maxHeight);

    assert.equal(hitTestDockZone(10, 400, 1440, 900), 'left');
    assert.equal(hitTestDockZone(1430, 400, 1440, 900), 'right');
    assert.equal(hitTestDockZone(700, 890, 1440, 900, { allowBottom: true }), 'bottom');
    assert.equal(hitTestDockZone(700, 450, 1440, 900), 'float');
  });
});
