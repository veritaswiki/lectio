export interface ScrollAnchor {
  scrollTop: number;
  targetTop: number | null;
  blockIndex: number | null;
}

export interface ScrollContainerLike {
  scrollTop: number;
}

export interface RectTargetLike {
  getBoundingClientRect: () => { top: number };
}

function readTargetTop(targetEl: RectTargetLike | null): number | null {
  if (!targetEl) return null;
  const rect = targetEl.getBoundingClientRect();
  return Number.isFinite(rect.top) ? rect.top : null;
}

export function computeLockedScrollTop(
  anchor: ScrollAnchor,
  currentTargetTop: number | null,
): number {
  const baseScrollTop = Number.isFinite(anchor.scrollTop) ? anchor.scrollTop : 0;
  if (
    anchor.targetTop !== null &&
    currentTargetTop !== null &&
    Number.isFinite(anchor.targetTop) &&
    Number.isFinite(currentTargetTop)
  ) {
    return Math.max(0, Math.round(baseScrollTop + (currentTargetTop - anchor.targetTop)));
  }
  return Math.max(0, Math.round(baseScrollTop));
}

export function captureScrollAnchor(
  scrollEl: ScrollContainerLike | null,
  targetEl: RectTargetLike | null,
  blockIndex: number | null,
): ScrollAnchor | null {
  if (!scrollEl || !Number.isFinite(scrollEl.scrollTop)) return null;
  return {
    scrollTop: scrollEl.scrollTop,
    targetTop: readTargetTop(targetEl),
    blockIndex,
  };
}

export function restoreScrollAnchor(
  scrollEl: ScrollContainerLike | null,
  targetEl: RectTargetLike | null,
  anchor: ScrollAnchor | null,
): number {
  if (!scrollEl || !anchor || !Number.isFinite(scrollEl.scrollTop)) return 0;
  const currentTop = scrollEl.scrollTop;
  const nextTop = computeLockedScrollTop(anchor, readTargetTop(targetEl));
  const delta = nextTop - currentTop;
  if (Math.abs(delta) >= 0.5) {
    scrollEl.scrollTop = nextTop;
    return delta;
  }
  return 0;
}

export function findNearestScrollContainer(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>('.doc-scroll, .daily-main, .ol-workspace') ?? null;
}

export function preserveScrollTop(
  scrollEl: ScrollContainerLike | null,
  expectedScrollTop: number,
): number {
  if (!scrollEl || !Number.isFinite(expectedScrollTop) || !Number.isFinite(scrollEl.scrollTop)) {
    return 0;
  }
  const nextTop = Math.max(0, Math.round(expectedScrollTop));
  const delta = nextTop - scrollEl.scrollTop;
  if (Math.abs(delta) >= 0.5) {
    scrollEl.scrollTop = nextTop;
    return delta;
  }
  return 0;
}

export function focusWithoutScroll(
  targetEl: HTMLElement | null,
  scrollEl?: ScrollContainerLike | null,
): number {
  if (!targetEl) return 0;
  const container = scrollEl ?? findNearestScrollContainer(targetEl);
  const savedTop = container && Number.isFinite(container.scrollTop) ? container.scrollTop : null;
  targetEl.focus({ preventScroll: true });
  if (container && savedTop !== null) {
    return preserveScrollTop(container, savedTop);
  }
  return 0;
}
