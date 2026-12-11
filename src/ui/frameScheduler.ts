export const PROMOTION_FRAME_BUDGET_MS = 1000 / 120;

export interface FrameSchedulerClock {
  raf: (cb: FrameRequestCallback) => number;
  cancel: (id: number) => void;
}

export interface RafBatcher<T> {
  schedule: (value: T) => void;
  flushNow: () => void;
  cancel: () => void;
  isPending: () => boolean;
}

const defaultClock: FrameSchedulerClock = {
  raf: (cb) =>
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(cb)
      : Number(setTimeout(() => cb(Date.now()), 0)),
  cancel: (id) => {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(id);
    } else {
      clearTimeout(id);
    }
  },
};

export function createRafBatcher<T>(
  flush: (latest: T) => void,
  clock: FrameSchedulerClock = defaultClock,
): RafBatcher<T> {
  let rafId: number | null = null;
  let hasPending = false;
  let latestValue: T | undefined;

  const runFlush = () => {
    rafId = null;
    if (!hasPending) return;
    const value = latestValue as T;
    hasPending = false;
    latestValue = undefined;
    flush(value);
  };

  return {
    schedule(value: T) {
      latestValue = value;
      hasPending = true;
      if (rafId === null) {
        rafId = clock.raf(runFlush);
      }
    },
    flushNow() {
      if (rafId !== null) {
        clock.cancel(rafId);
        rafId = null;
      }
      if (!hasPending) return;
      const value = latestValue as T;
      hasPending = false;
      latestValue = undefined;
      flush(value);
    },
    cancel() {
      if (rafId !== null) {
        clock.cancel(rafId);
        rafId = null;
      }
      hasPending = false;
      latestValue = undefined;
    },
    isPending() {
      return hasPending;
    },
  };
}

function sanitizeCoord(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round(n * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function gpuTranslate3d(x: number, y: number, scale?: number): string {
  const sx = sanitizeCoord(x);
  const sy = sanitizeCoord(y);
  if (scale !== undefined) {
    const safeScale = Number.isFinite(scale) && scale > 0 ? Math.round(scale * 10000) / 10000 : 1;
    return `translate3d(${sx}px, ${sy}px, 0) scale(${safeScale})`;
  }
  return `translate3d(${sx}px, ${sy}px, 0)`;
}

export interface ViewportSnapshot {
  x: number;
  y: number;
  zoom: number;
}

export function shouldCommitPanCulling(
  committed: ViewportSnapshot,
  live: ViewportSnapshot,
  thresholdPx = 180,
): boolean {
  const dx = Math.abs(live.x - committed.x);
  const dy = Math.abs(live.y - committed.y);
  if (dx >= thresholdPx || dy >= thresholdPx) return true;
  if (committed.zoom > 0 && live.zoom > 0) {
    const ratio = live.zoom / committed.zoom;
    if (ratio >= 1.15 || ratio <= 0.85) return true;
  }
  return false;
}
