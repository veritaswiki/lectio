import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  REVEAL_RATING_GUARD_MS,
  CARD_ENTER_REVEAL_GUARD_MS,
  RATING_PRESS_FEEDBACK_MS,
  REVIEW_HEADER_MIN_HEIGHT_PX,
  REVIEW_ACTIONS_MIN_HEIGHT_PX,
  isDiscreteReviewActionKey,
  shouldAcceptRevealShortcut,
  shouldAcceptRatingShortcut,
  resolveKeyboardRating,
  computeStableCardMinHeight,
} from '../src/features/memory/reviewRhythm.ts';

import {
  computeTreeRowIndentPx,
  buildSectionStackStyle,
  buildFlatSectionStyle,
  buildFlatHeadStyle,
  buildHairlineListStyle,
  buildHairlineRowStyle,
  buildFlushTableCellStyle,
} from '../src/features/memory/outlineRhythm.ts';

import {
  GRAPH_MIN_ZOOM,
  GRAPH_MAX_ZOOM,
  GRAPH_SNAP_EPSILON,
  GRAPH_ELASTIC_OVERSCROLL_PX,
  clampGraphZoom,
  computeGraphWorldBounds,
  computeViewportPanLimits,
  clampGraphViewport,
  stepViewportSnap,
  zoomViewportAtPoint,
  createOnDemandRafScheduler,
  clampTopologyPan,
} from '../src/features/graph/graphViewport.ts';

import {
  hitTestGraphNode,
  drawKnowledgeGraphCanvas,
  readGraphThemePalette,
} from '../src/features/graph/graphCanvasRenderer.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function hasVisibleBorder(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 && trimmed !== 'none' && trimmed !== '0' && trimmed !== '0px';
}

function isZeroPx(value: unknown): boolean {
  if (typeof value === 'number') return value === 0;
  if (typeof value === 'string') {
    const t = value.trim().toLowerCase();
    return t === '0' || t === '0px';
  }
  return false;
}

function createMockCanvas() {
  let backingWidth = 0;
  let backingHeight = 0;
  let widthWrites = 0;
  let heightWrites = 0;
  let drawOps = 0;

  const noop = () => {
    drawOps += 1;
  };

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: noop,
    restore: noop,
    setTransform: noop,
    scale: noop,
    translate: noop,
    clearRect: noop,
    fillRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    roundRect: noop,
    stroke: noop,
    fill: noop,
    fillText: noop,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
  };

  const canvas = {
    get width() {
      return backingWidth;
    },
    set width(v: number) {
      widthWrites += 1;
      backingWidth = v;
    },
    get height() {
      return backingHeight;
    },
    set height(v: number) {
      heightWrites += 1;
      backingHeight = v;
    },
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    getMetrics: () => ({ backingWidth, backingHeight, widthWrites, heightWrites, drawOps }),
  };
}

describe('reviewRhythm', () => {
  it('exports positive finite rhythm constants and discrete key matcher', () => {
    for (const c of [
      REVEAL_RATING_GUARD_MS,
      CARD_ENTER_REVEAL_GUARD_MS,
      RATING_PRESS_FEEDBACK_MS,
      REVIEW_HEADER_MIN_HEIGHT_PX,
      REVIEW_ACTIONS_MIN_HEIGHT_PX,
    ]) {
      assert.equal(typeof c, 'number');
      assert.ok(Number.isFinite(c) && c > 0);
    }
    assert.equal(isDiscreteReviewActionKey(' '), true);
    assert.equal(isDiscreteReviewActionKey('Enter'), true);
    assert.equal(isDiscreteReviewActionKey('Q'), true);
    assert.equal(isDiscreteReviewActionKey('ArrowDown'), false);
  });

  it('enforces exact guard boundaries and non-finite timestamp rejection', () => {
    const gReveal = CARD_ENTER_REVEAL_GUARD_MS;
    assert.equal(
      shouldAcceptRevealShortcut({
        repeat: false,
        revealed: false,
        submitting: false,
        hasActiveCard: true,
        nowMs: 1000 + gReveal - 1,
        cardShownAtMs: 1000,
      }),
      false,
    );
    assert.equal(
      shouldAcceptRevealShortcut({
        repeat: false,
        revealed: false,
        submitting: false,
        hasActiveCard: true,
        nowMs: 1000 + gReveal,
        cardShownAtMs: 1000,
      }),
      true,
    );

    const gRate = REVEAL_RATING_GUARD_MS;
    assert.equal(
      shouldAcceptRatingShortcut({
        repeat: false,
        revealed: true,
        submitting: false,
        hasActiveCard: true,
        nowMs: 2000 + gRate - 1,
        revealedAtMs: 2000,
      }),
      false,
    );
    assert.equal(
      shouldAcceptRatingShortcut({
        repeat: false,
        revealed: true,
        submitting: false,
        hasActiveCard: true,
        nowMs: 2000 + gRate,
        revealedAtMs: 2000,
      }),
      true,
    );

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(
        shouldAcceptRevealShortcut({
          repeat: false,
          revealed: false,
          submitting: false,
          hasActiveCard: true,
          nowMs: bad,
          cardShownAtMs: 1000,
        }),
        false,
      );
      assert.equal(
        shouldAcceptRatingShortcut({
          repeat: false,
          revealed: true,
          submitting: false,
          hasActiveCard: true,
          nowMs: 5000,
          revealedAtMs: bad,
        }),
        false,
      );
    }
  });

  it('resolves keyboard ratings and stabilizes card min height', () => {
    assert.equal(resolveKeyboardRating('1', 'classic'), 1);
    assert.equal(resolveKeyboardRating('2', 'classic'), 2);
    assert.equal(resolveKeyboardRating('3', 'classic'), 3);
    assert.equal(resolveKeyboardRating('4', 'classic'), 4);
    assert.equal(resolveKeyboardRating('Enter', 'classic'), null);
    assert.equal(resolveKeyboardRating('1', 'binary'), 1);
    assert.equal(resolveKeyboardRating('2', 'binary'), 1);
    assert.equal(resolveKeyboardRating('3', 'binary'), 3);
    assert.equal(resolveKeyboardRating('4', 'binary'), 3);
    assert.equal(resolveKeyboardRating('Enter', 'binary'), 3);

    assert.equal(computeStableCardMinHeight(240, 180, false), 240);
    assert.equal(computeStableCardMinHeight(240, 310, false), 310);
    assert.equal(computeStableCardMinHeight(240, 160, true), 160);
    assert.equal(computeStableCardMinHeight(Number.NaN, 150, false), 150);
    assert.equal(computeStableCardMinHeight(200, Number.NaN, false), 200);
    assert.equal(computeStableCardMinHeight(200, Number.NaN, true), 0);
    assert.equal(computeStableCardMinHeight(-50, -10, false), 0);
  });

  it('property (200x): never grades an unread card on key-repeat or sub-guard double-tap', () => {
    const rng = mulberry32(0x51ed2026);
    for (let i = 0; i < 200; i += 1) {
      const repeat = rng() < 0.35;
      const revealed = rng() < 0.5;
      const submitting = rng() < 0.25;
      const hasActiveCard = rng() < 0.8;
      const baseMs = Math.floor(randRange(rng, 0, 100_000));
      const guardMs = Math.floor(randRange(rng, 20, 400));
      const dt = Math.floor(randRange(rng, -50, guardMs * 2));
      const nowMs = baseMs + dt;

      const canRate = shouldAcceptRatingShortcut({
        repeat,
        revealed,
        submitting,
        hasActiveCard,
        nowMs,
        revealedAtMs: baseMs,
        guardMs,
      });
      assert.equal(canRate, !(repeat || !revealed || submitting || !hasActiveCard || dt < guardMs));

      const canReveal = shouldAcceptRevealShortcut({
        repeat,
        revealed,
        submitting,
        hasActiveCard,
        nowMs,
        cardShownAtMs: baseMs,
        guardMs,
      });
      assert.equal(canReveal, !(repeat || revealed || submitting || !hasActiveCard || dt < guardMs));
    }
  });
});

describe('outlineRhythm', () => {
  it('computes monotonic finite capped tree indents across edge depths', () => {
    const d0 = computeTreeRowIndentPx(0);
    const d1 = computeTreeRowIndentPx(1);
    const d5 = computeTreeRowIndentPx(5);
    const d10 = computeTreeRowIndentPx(10);
    const d30 = computeTreeRowIndentPx(30);
    assert.equal(d0, 0);
    assert.ok(d1 > d0 && d5 > d1 && d10 > d5);
    assert.equal(d10, 130);
    assert.equal(d30, 130);

    for (const bad of [-5, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      assert.equal(computeTreeRowIndentPx(bad), 0);
    }
    assert.equal(computeTreeRowIndentPx(Number.POSITIVE_INFINITY), 0);
  });

  it('maintains layout rhythm and zero-redundant-border invariants', () => {
    assert.equal(typeof buildSectionStackStyle(), 'object');
    assert.equal(typeof buildFlatHeadStyle(), 'object');
    assert.equal(typeof buildHairlineListStyle(), 'object');

    const sec0 = buildFlatSectionStyle(0) as Record<string, unknown>;
    const sec1 = buildFlatSectionStyle(1) as Record<string, unknown>;
    assert.equal(hasVisibleBorder(sec0.borderTop), false);
    assert.equal(hasVisibleBorder(sec1.borderTop), true);
    assert.equal(hasVisibleBorder(sec0.borderBottom), false);
    assert.equal(hasVisibleBorder(sec1.borderBottom), false);

    for (const total of [1, 2, 5]) {
      const rows = Array.from({ length: total }, (_, idx) =>
        buildHairlineRowStyle(idx, total) as Record<string, unknown>,
      );
      for (let i = 0; i < total - 1; i += 1) {
        assert.equal(hasVisibleBorder(rows[i]!.borderBottom), true);
        assert.equal(hasVisibleBorder(rows[i + 1]!.borderTop), false);
      }
      assert.equal(hasVisibleBorder(rows[total - 1]!.borderBottom), false);
    }

    const firstCell = buildFlushTableCellStyle(0, 6, false) as Record<string, unknown>;
    const lastCell = buildFlushTableCellStyle(5, 6, true) as Record<string, unknown>;
    assert.equal(isZeroPx(firstCell.paddingLeft), true);
    assert.equal(isZeroPx(lastCell.paddingRight), true);
    assert.equal(hasVisibleBorder(firstCell.borderBottom), true);
    assert.equal(hasVisibleBorder(lastCell.borderBottom), false);
    assert.equal(hasVisibleBorder(firstCell.borderTop), false);
  });
});

describe('graphViewport', () => {
  it('clamps zoom and computes bounds for empty and invalid inputs', () => {
    assert.ok(GRAPH_MIN_ZOOM > 0 && GRAPH_MAX_ZOOM > GRAPH_MIN_ZOOM);
    assert.ok(GRAPH_SNAP_EPSILON > 0 && GRAPH_ELASTIC_OVERSCROLL_PX >= 0);

    assert.equal(clampGraphZoom(0), GRAPH_MIN_ZOOM);
    assert.equal(clampGraphZoom(999), GRAPH_MAX_ZOOM);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(clampGraphZoom(bad), 1);
    }

    assert.equal(computeGraphWorldBounds([]), null);
    assert.deepEqual(computeViewportPanLimits(null, { w: 800, h: 600 }, 1), {
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
    });
  });

  it('property (200x): clampGraphViewport intersects canvas and stepViewportSnap converges <= 40 frames', () => {
    const rng = mulberry32(0x1ec71001);
    for (let i = 0; i < 200; i += 1) {
      const size = {
        w: Math.floor(randRange(rng, 240, 1600)),
        h: Math.floor(randRange(rng, 200, 1000)),
      };
      const nodeCount = 1 + Math.floor(rng() * 12);
      const nodes = Array.from({ length: nodeCount }, () => ({
        x: randRange(rng, -1200, 1200),
        y: randRange(rng, -900, 900),
        degree: Math.floor(rng() * 12),
      }));
      const bounds = computeGraphWorldBounds(nodes);
      assert.ok(bounds !== null);

      const rawViewport = {
        x: randRange(rng, -8000, 8000),
        y: randRange(rng, -8000, 8000),
        zoom: randRange(rng, -1, GRAPH_MAX_ZOOM * 2),
      };

      const clamped = clampGraphViewport(rawViewport, bounds, size, 0);
      assert.ok(clamped.zoom >= GRAPH_MIN_ZOOM && clamped.zoom <= GRAPH_MAX_ZOOM);

      const left = size.w / 2 + clamped.x + bounds.minX * clamped.zoom;
      const right = size.w / 2 + clamped.x + bounds.maxX * clamped.zoom;
      const top = size.h / 2 + clamped.y + bounds.minY * clamped.zoom;
      const bottom = size.h / 2 + clamped.y + bounds.maxY * clamped.zoom;
      assert.ok(right >= -1e-9 && left <= size.w + 1e-9);
      assert.ok(bottom >= -1e-9 && top <= size.h + 1e-9);

      let current = clampGraphViewport(rawViewport, bounds, size, GRAPH_ELASTIC_OVERSCROLL_PX);
      let settled = false;
      for (let frame = 0; frame < 40; frame += 1) {
        const res = stepViewportSnap(current, clamped);
        current = res.next;
        if (res.settled) {
          settled = true;
          break;
        }
      }
      assert.equal(settled, true);
      assert.deepEqual(current, clamped);
    }
  });

  it('property (100x): zoomViewportAtPoint preserves world coordinate under cursor within 1e-9', () => {
    const rng = mulberry32(0x700a9e11);
    for (let i = 0; i < 100; i += 1) {
      const size = {
        w: Math.floor(randRange(rng, 320, 1920)),
        h: Math.floor(randRange(rng, 240, 1080)),
      };
      const viewport = {
        x: randRange(rng, -1000, 1000),
        y: randRange(rng, -1000, 1000),
        zoom: randRange(rng, GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM),
      };
      const nextZoom = randRange(rng, GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM);
      const screenX = randRange(rng, 0, size.w);
      const screenY = randRange(rng, 0, size.h);

      const beforeX = (screenX - size.w / 2 - viewport.x) / viewport.zoom;
      const beforeY = (screenY - size.h / 2 - viewport.y) / viewport.zoom;

      const next = zoomViewportAtPoint(viewport, nextZoom, screenX, screenY, size);
      const afterX = (screenX - size.w / 2 - next.x) / next.zoom;
      const afterY = (screenY - size.h / 2 - next.y) / next.zoom;

      assert.ok(Math.abs(afterX - beforeX) < 1e-9);
      assert.ok(Math.abs(afterY - beforeY) < 1e-9);
    }
  });

  it('coalesces 50 rapid schedule() calls to 1 draw, zero idle frames, and honors cancel/dispose', () => {
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let drawCount = 0;

    const rafFn = (cb: FrameRequestCallback): number => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    };
    const cancelFn = (id: number): void => {
      pending.delete(id);
    };
    const flushOneFrame = (ts: number): void => {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, cb] of entries) cb(ts);
    };

    const scheduler = createOnDemandRafScheduler(
      () => {
        drawCount += 1;
      },
      rafFn,
      cancelFn,
    );

    for (let i = 0; i < 50; i += 1) scheduler.schedule();
    assert.equal(pending.size, 1);
    assert.equal(scheduler.isPending(), true);
    assert.equal(drawCount, 0);

    flushOneFrame(16);
    assert.equal(drawCount, 1);
    assert.equal(scheduler.isPending(), false);

    flushOneFrame(32);
    assert.equal(drawCount, 1);

    scheduler.schedule();
    scheduler.cancel();
    assert.equal(scheduler.isPending(), false);
    flushOneFrame(48);
    assert.equal(drawCount, 1);

    scheduler.schedule();
    scheduler.dispose();
    scheduler.schedule();
    assert.equal(pending.size, 0);
    flushOneFrame(64);
    assert.equal(drawCount, 1);
  });
});

describe('graphCanvasRenderer & TopologyGraphSvg', () => {
  it('hit-tests nodes accurately and draws without reallocating unchanged canvas backing store', () => {
    const size = { w: 640, h: 480 };
    const viewport = { x: 20, y: -10, zoom: 1.5 };
    const nodes = [
      { id: 'a', entityId: 'a', kind: 'topic', label: 'Alpha', x: 0, y: 0, degree: 2, mastery: 0.9, cardCount: 3, dueCount: 1, heatTone: 'high' },
      { id: 'b', entityId: 'b', kind: 'note', label: 'Beta', x: 100, y: 60, degree: 1, mastery: null, cardCount: 0, dueCount: 0, heatTone: 'none' },
    ] as const;
    const edges = [{ id: 'e1', source: 'a', target: 'b', kind: 'block_ref' }] as const;
    const palette = readGraphThemePalette();

    assert.equal(hitTestGraphNode([], 320, 240, size, viewport), null);
    assert.equal(hitTestGraphNode(nodes, Number.NaN, 240, size, viewport), null);

    const sxA = size.w / 2 + viewport.x + nodes[0].x * viewport.zoom;
    const syA = size.h / 2 + viewport.y + nodes[0].y * viewport.zoom;
    assert.equal(hitTestGraphNode(nodes, sxA, syA, size, viewport)?.id, 'a');
    assert.equal(hitTestGraphNode(nodes, -9999, -9999, size, viewport), null);

    const mock = createMockCanvas();
    drawKnowledgeGraphCanvas(mock.canvas, nodes, edges, null, size, viewport, palette);
    const first = mock.getMetrics();
    assert.equal(first.widthWrites, 1);
    assert.equal(first.heightWrites, 1);
    assert.ok(first.drawOps > 0);

    for (let i = 0; i < 10; i += 1) {
      drawKnowledgeGraphCanvas(
        mock.canvas,
        nodes,
        edges,
        i % 2 === 0 ? nodes[0] : null,
        size,
        { x: viewport.x + i * 5, y: viewport.y - i * 3, zoom: viewport.zoom },
        palette,
      );
    }
    const steady = mock.getMetrics();
    assert.equal(steady.widthWrites, 1);
    assert.equal(steady.heightWrites, 1);

    drawKnowledgeGraphCanvas(mock.canvas, nodes, edges, null, { w: 800, h: 600 }, viewport, palette);
    const resized = mock.getMetrics();
    assert.equal(resized.widthWrites, 2);
    assert.equal(resized.heightWrites, 2);
  });

  it('clamps topology pan deterministically across extreme and non-finite inputs', () => {
    assert.deepEqual(clampTopologyPan({ x: 0, y: 0 }, 1), { x: 0, y: 0 });
    const hi = clampTopologyPan({ x: 1e6, y: 1e6 }, 1.5);
    const lo = clampTopologyPan({ x: -1e6, y: -1e6 }, 1.5);
    assert.ok(Number.isFinite(hi.x) && Number.isFinite(hi.y) && Math.abs(hi.x) < 1e6);
    assert.ok(Number.isFinite(lo.x) && Number.isFinite(lo.y) && Math.abs(lo.x) < 1e6);
    assert.deepEqual(clampTopologyPan(hi, 1.5), hi);
    assert.deepEqual(clampTopologyPan(lo, 1.5), lo);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.deepEqual(clampTopologyPan({ x: bad, y: bad }, bad), { x: 0, y: 0 });
    }
  });
});
