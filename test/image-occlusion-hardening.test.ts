import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampUnit,
  computePreviewRect,
  computeRelativePoint,
  createQuickMask,
  finalizeDragMask,
  maskBoxStyle,
  removeMaskWithSelection,
  SAMPLE_DIAGRAM_SVG,
  SAMPLE_MASKS,
  updateMaskLabel,
} from '../src/features/reading/imageOcclusionHelpers.ts';

type OcclusionMask = Parameters<typeof removeMaskWithSelection>[0][number];

function parsePercent(value: string): number {
  assert.equal(typeof value, 'string');
  assert.ok(value.endsWith('%'));
  const numeric = Number.parseFloat(value.slice(0, -1));
  assert.ok(Number.isFinite(numeric));
  return numeric;
}

function assertPercentApprox(actual: string, expected: number, epsilon = 1e-4): void {
  assert.ok(Math.abs(parsePercent(actual) - expected) <= epsilon);
}

function makeMask(id: string, label: string, x = 0.1, y = 0.1, w = 0.2, h = 0.2): OcclusionMask {
  return { id, label, x, y, w, h };
}

describe('imageOcclusionHelpers hardening', () => {
  it('clamps unit values and handles non-finite numbers safely', () => {
    assert.equal(clampUnit(0), 0);
    assert.equal(clampUnit(0.5), 0.5);
    assert.equal(clampUnit(1), 1);
    assert.equal(clampUnit(-5), 0);
    assert.equal(clampUnit(5), 1);
    assert.equal(clampUnit(Number.NaN), 0);
    assert.equal(clampUnit(Number.NEGATIVE_INFINITY), 0);
    assert.equal(clampUnit(Number.POSITIVE_INFINITY), 1);
  });

  it('computes clamped relative points for null, degenerate, and out-of-bounds rects', () => {
    assert.deepEqual(computeRelativePoint(150, 250, null), { x: 0, y: 0 });
    assert.deepEqual(computeRelativePoint(50, 50, { left: 10, top: 20, width: 0, height: 100 }), { x: 0, y: 0 });
    assert.deepEqual(computeRelativePoint(50, 50, { left: 10, top: 20, width: 100, height: -5 }), { x: 0, y: 0 });

    const rect = { left: 100, top: 50, width: 200, height: 400 };
    assert.deepEqual(computeRelativePoint(200, 150, rect), { x: 0.5, y: 0.25 });
    assert.deepEqual(computeRelativePoint(-500, 9999, rect), { x: 0, y: 1 });
  });

  it('rejects micro-drags below 0.025 and normalizes reverse drags with 4-decimal rounding', () => {
    assert.equal(finalizeDragMask({ startX: 0.1, startY: 0.1, curX: 0.124, curY: 0.5 }, 0), null);
    assert.equal(finalizeDragMask({ startX: 0.1, startY: 0.1, curX: 0.5, curY: 0.124 }, 0), null);

    const exact = finalizeDragMask({ startX: 0.1, startY: 0.2, curX: 0.125, curY: 0.225 }, 0, 'edge');
    assert.ok(exact);
    assert.equal(exact.w, 0.025);
    assert.equal(exact.h, 0.025);

    const rev = finalizeDragMask({ startX: 0.87654, startY: 0.76543, curX: 0.12345, curY: 0.23456 }, 2, 'rev');
    assert.ok(rev);
    assert.equal(rev.id, 'rev');
    assert.equal(rev.x, 0.1235);
    assert.equal(rev.y, 0.2346);
    assert.equal(rev.w, 0.7531);
    assert.equal(rev.h, 0.5309);
    assert.equal(rev.label, '遮罩 #3');
  });

  it('computes preview rect styles for null and reversed drags', () => {
    assert.equal(computePreviewRect(null), null);
    const rev = computePreviewRect({ startX: 0.85, startY: 0.75, curX: 0.25, curY: 0.15 });
    assert.ok(rev);
    assertPercentApprox(rev.left, 25);
    assertPercentApprox(rev.top, 15);
    assertPercentApprox(rev.width, 60);
    assertPercentApprox(rev.height, 60);
  });

  it('keeps createQuickMask strictly within [0, 1] across wrap-around counts', () => {
    for (let i = 0; i < 25; i++) {
      const m = createQuickMask(i, `q_${i}`);
      assert.equal(m.id, `q_${i}`);
      assert.ok(m.x >= 0 && m.y >= 0);
      assert.ok(m.x + m.w <= 1 + 1e-9);
      assert.ok(m.y + m.h <= 1 + 1e-9);
    }
  });

  it('removes masks with deterministic selection fallback and updates labels immutably', () => {
    const base = [makeMask('m1', 'A'), makeMask('m2', 'B'), makeMask('m3', 'C')];

    const delFirst = removeMaskWithSelection(base, 'm1', 'm1');
    assert.deepEqual(delFirst.masks.map((m) => m.id), ['m2', 'm3']);
    assert.equal(delFirst.selectedMaskId, 'm2');

    const delLast = removeMaskWithSelection(base, 'm3', 'm3');
    assert.deepEqual(delLast.masks.map((m) => m.id), ['m1', 'm2']);
    assert.equal(delLast.selectedMaskId, 'm2');

    const delOnly = removeMaskWithSelection([makeMask('only', 'X')], 'only', 'only');
    assert.deepEqual(delOnly.masks, []);
    assert.equal(delOnly.selectedMaskId, null);

    const delOther = removeMaskWithSelection(base, 'm3', 'm1');
    assert.equal(delOther.selectedMaskId, 'm1');

    const renamed = updateMaskLabel(base, 'm2', 'Beta');
    assert.equal(renamed[1]?.label, 'Beta');
    assert.equal(base[1]?.label, 'B');
  });

  it('formats maskBoxStyle and exports valid SAMPLE_DIAGRAM_SVG and SAMPLE_MASKS', () => {
    const style = maskBoxStyle({ x: 0.25, y: 0.5, w: 0.3, h: 0.1 });
    assertPercentApprox(style.left, 25);
    assertPercentApprox(style.top, 50);
    assertPercentApprox(style.width, 30);
    assertPercentApprox(style.height, 10);

    const prefix = 'data:image/svg+xml;utf8,';
    assert.ok(SAMPLE_DIAGRAM_SVG.startsWith(prefix));
    const decoded = decodeURIComponent(SAMPLE_DIAGRAM_SVG.slice(prefix.length));
    assert.ok(decoded.includes('<svg') && decoded.includes('</svg>'));
    assert.ok(SAMPLE_MASKS.length >= 3);
    for (const m of SAMPLE_MASKS) {
      assert.ok(m.x >= 0 && m.y >= 0 && m.x + m.w <= 1 && m.y + m.h <= 1);
    }
  });
});
