import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

interface ScrollAnchorSnapshot {
  container: HTMLElement;
  scrollTop: number;
  anchorTop: number;
}

const SCROLLABLE_OVERFLOW_Y = new Set(['auto', 'scroll', 'overlay']);
const SCROLL_DELTA_THRESHOLD_PX = 0.5;

export function computeRestoredScrollTop(
  prevScrollTop: number,
  prevAnchorTop: number,
  nextAnchorTop: number,
): number {
  return Math.max(0, prevScrollTop + (nextAnchorTop - prevAnchorTop));
}

export function findNearestScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let current = el?.parentElement ?? null;
  let fallback: HTMLElement | null = null;

  while (current !== null) {
    if (current.classList.contains('doc-scroll')) {
      return current;
    }

    if (fallback === null && typeof window !== 'undefined') {
      const { overflowY } = window.getComputedStyle(current);
      if (SCROLLABLE_OVERFLOW_Y.has(overflowY) && current.scrollHeight > current.clientHeight) {
        fallback = current;
      }
    }

    current = current.parentElement;
  }

  return fallback;
}

export function useScrollPreservingTransition(
  anchorRef: RefObject<HTMLElement | null>,
  transitionKey: string | boolean | number,
): { captureAnchor: () => void } {
  const snapshotRef = useRef<ScrollAnchorSnapshot | null>(null);

  const captureAnchor = useCallback(() => {
    const anchor = anchorRef.current;
    if (anchor === null) {
      snapshotRef.current = null;
      return;
    }

    const container = findNearestScrollContainer(anchor);
    if (container === null) {
      snapshotRef.current = null;
      return;
    }

    snapshotRef.current = {
      container,
      scrollTop: container.scrollTop,
      anchorTop: anchor.getBoundingClientRect().top,
    };
  }, [anchorRef]);

  useLayoutEffect(() => {
    const snapshot = snapshotRef.current;
    if (snapshot === null) {
      return;
    }

    snapshotRef.current = null;
    const anchor = anchorRef.current;
    if (anchor === null) {
      return;
    }

    const nextAnchorTop = anchor.getBoundingClientRect().top;
    const targetScrollTop = computeRestoredScrollTop(
      snapshot.scrollTop,
      snapshot.anchorTop,
      nextAnchorTop,
    );

    if (Math.abs(targetScrollTop - snapshot.container.scrollTop) > SCROLL_DELTA_THRESHOLD_PX) {
      snapshot.container.scrollTop = targetScrollTop;
    }
  }, [anchorRef, transitionKey]);

  return { captureAnchor };
}
