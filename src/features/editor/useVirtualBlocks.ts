import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const VIRTUAL_BLOCK_THRESHOLD = 80;
const OVERSCAN_BLOCKS = 16;
const REWINDOW_MARGIN = 6;

export interface VirtualBlocksHandle {
  /** Returns estimated or measured top offset (px) of block `index` relative to `.prose` top. */
  getBlockOffset: (index: number) => number;
  /** Binary-searches the block index whose vertical band contains `offsetInProse` (px). */
  getBlockIndexAtOffset: (offsetInProse: number) => number;
  /** Ensures block `index` is mounted by snapping the virtual window around it. */
  ensureIndexVisible: (index: number) => void;
  totalHeight: number;
}

/**
 * WeakMap registry so `useReadingScroll` can query virtualized block geometry
 * in O(log N) without touching the DOM or polluting `window`.
 */
export const VIRTUAL_BLOCKS_HANDLES = new WeakMap<HTMLDivElement, VirtualBlocksHandle>();

export function estimateBlockHeight(raw: string): number {
  if (!raw) return 44;
  const c0 = raw.charCodeAt(0);
  // Headings (#, ##, ###)
  if (c0 === 35 /* '#' */) {
    if (raw.startsWith('### ')) return 56;
    if (raw.startsWith('## ')) return 66;
    if (raw.startsWith('# ')) return 78;
    return 50;
  }
  // Horizontal rule (---, ***, ___)
  if ((c0 === 45 || c0 === 42 || c0 === 95) && raw.length <= 8) return 44;
  // Code fence (```)
  if (c0 === 96 && raw.startsWith('```')) {
    let lines = 1;
    for (let i = 0; i < raw.length; i += 1) {
      if (raw.charCodeAt(i) === 10) lines += 1;
    }
    return Math.max(84, lines * 22 + 52);
  }
  // Display math ($$)
  if (c0 === 36 && raw.startsWith('$$')) return 92;
  // Standalone image (![...])
  if (c0 === 33 && raw.startsWith('![')) return 280;
  // Markdown table
  if (c0 === 124 /* '|' */) {
    let lines = 1;
    for (let i = 0; i < raw.length; i += 1) {
      if (raw.charCodeAt(i) === 10) lines += 1;
    }
    return Math.max(100, lines * 36 + 34);
  }
  // Paragraph / list / blockquote: ~44 chars per visual line at 680px measure × 31px leading + 20px block gap
  let newlineBreaks = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) === 10) newlineBreaks += 1;
  }
  const wrappedLines = Math.max(1, Math.ceil(raw.length / 44) + newlineBreaks);
  return Math.max(48, wrappedLines * 31 + 26);
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    if (cur.classList.contains('doc-scroll')) return cur;
    const style = window.getComputedStyle(cur);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      cur.scrollHeight >= cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function binarySearchOffset(offsets: Float64Array, count: number, targetPx: number): number {
  if (count <= 1 || targetPx <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid]! <= targetPx) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface UseVirtualBlocksOptions {
  entityId: string;
  rawBlocks: readonly string[];
  proseRef: RefObject<HTMLDivElement | null>;
  pinnedIndices: ReadonlyArray<number | null | undefined>;
}

export interface VirtualBlocksWindow {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
  /** Extra pinned indices outside `[startIndex, endIndex]` that must stay mounted (rare). */
  extraBefore: number[];
  extraAfter: number[];
}

export function useVirtualBlocks({
  entityId,
  rawBlocks,
  proseRef,
  pinnedIndices,
}: UseVirtualBlocksOptions): VirtualBlocksWindow {
  const count = rawBlocks.length;
  const virtualized = count > VIRTUAL_BLOCK_THRESHOLD;

  const heightsRef = useRef<Float64Array>(new Float64Array(0));
  const offsetsRef = useRef<Float64Array>(new Float64Array(1));
  const prevEntityRef = useRef<string>(entityId);
  const prevRawRef = useRef<readonly string[]>([]);
  const scrollElRef = useRef<HTMLElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const [range, setRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(count - 1, 36),
  });
  const rangeRef = useRef(range);
  rangeRef.current = range;

  // Synchronously synchronize heights & prefix-sum offsets when entity or block list changes
  const rebuildGeometry = useCallback(() => {
    const entityChanged = prevEntityRef.current !== entityId;
    const prevHeights = heightsRef.current;
    const prevRaw = prevRawRef.current;
    const nextHeights = new Float64Array(count);
    const nextOffsets = new Float64Array(count + 1);

    let acc = 0;
    for (let i = 0; i < count; i += 1) {
      let h: number;
      if (!entityChanged && i < prevHeights.length && prevRaw[i] === rawBlocks[i]) {
        h = prevHeights[i]!;
      } else {
        h = estimateBlockHeight(rawBlocks[i]!);
      }
      nextHeights[i] = h;
      nextOffsets[i] = acc;
      acc += h;
    }
    nextOffsets[count] = acc;

    heightsRef.current = nextHeights;
    offsetsRef.current = nextOffsets;
    prevEntityRef.current = entityId;
    prevRawRef.current = rawBlocks;
  }, [count, entityId, rawBlocks]);

  if (
    virtualized &&
    (prevEntityRef.current !== entityId ||
      heightsRef.current.length !== count ||
      prevRawRef.current !== rawBlocks)
  ) {
    rebuildGeometry();
  }

  const recomputeOffsetsFrom = useCallback((fromIdx: number) => {
    const heights = heightsRef.current;
    const offsets = offsetsRef.current;
    const n = heights.length;
    if (offsets.length !== n + 1) return;
    let acc = fromIdx > 0 ? offsets[fromIdx]! : 0;
    for (let i = fromIdx; i < n; i += 1) {
      offsets[i] = acc;
      acc += heights[i]!;
    }
    offsets[n] = acc;
  }, []);

  const computeWindowFromScroll = useCallback(() => {
    if (!virtualized) return;
    const prose = proseRef.current;
    const scrollEl = scrollElRef.current ?? findScrollContainer(prose);
    if (!prose || !scrollEl) return;
    scrollElRef.current = scrollEl;

    const offsets = offsetsRef.current;
    const proseTop = prose.offsetTop;
    const relTop = Math.max(0, scrollEl.scrollTop - proseTop);
    const viewH = scrollEl.clientHeight || 900;
    const relBottom = relTop + viewH;

    const firstVisible = binarySearchOffset(offsets, count, relTop);
    const lastVisible = binarySearchOffset(offsets, count, relBottom);
    const prev = rangeRef.current;

    // Hysteresis guard: keep current mounted slice untouched until viewport nears overscan edge,
    // so ~85% of scroll frames perform ZERO React re-renders and ZERO DOM mutations.
    const safeStart = prev.start === 0 ? 0 : prev.start + REWINDOW_MARGIN;
    const safeEnd = prev.end >= count - 1 ? count - 1 : prev.end - REWINDOW_MARGIN;
    if (firstVisible >= safeStart && lastVisible <= safeEnd) {
      return;
    }

    const nextStart = Math.max(0, firstVisible - OVERSCAN_BLOCKS);
    const nextEnd = Math.min(count - 1, lastVisible + OVERSCAN_BLOCKS);

    if (prev.start !== nextStart || prev.end !== nextEnd) {
      setRange({ start: nextStart, end: nextEnd });
    }
  }, [count, proseRef, virtualized]);

  // Register handle in WeakMap so `useReadingScroll` gets O(log N) offsets & jumpToBlock
  useLayoutEffect(() => {
    const prose = proseRef.current;
    if (!prose) return;
    if (!virtualized) {
      VIRTUAL_BLOCKS_HANDLES.delete(prose);
      return;
    }
    const handle: VirtualBlocksHandle = {
      getBlockOffset(index: number) {
        const clamped = Math.max(0, Math.min(count - 1, index));
        return offsetsRef.current[clamped] ?? 0;
      },
      getBlockIndexAtOffset(offsetInProse: number) {
        return binarySearchOffset(offsetsRef.current, count, offsetInProse);
      },
      ensureIndexVisible(index: number) {
        const clamped = Math.max(0, Math.min(count - 1, index));
        const nextStart = Math.max(0, clamped - OVERSCAN_BLOCKS);
        const nextEnd = Math.min(count - 1, clamped + OVERSCAN_BLOCKS + 12);
        setRange((prev) =>
          prev.start <= clamped && prev.end >= clamped ? prev : { start: nextStart, end: nextEnd },
        );
      },
      get totalHeight() {
        return offsetsRef.current[count] ?? 0;
      },
    };
    VIRTUAL_BLOCKS_HANDLES.set(prose, handle);
    return () => {
      VIRTUAL_BLOCKS_HANDLES.delete(prose);
    };
  }, [count, proseRef, virtualized]);

  // Reset window cleanly when switching documents
  useEffect(() => {
    if (!virtualized) return;
    setRange({ start: 0, end: Math.min(count - 1, 36) });
    requestAnimationFrame(computeWindowFromScroll);
  }, [entityId, virtualized, count, computeWindowFromScroll]);

  // Passive rAF-throttled scroll + container resize listener
  useEffect(() => {
    if (!virtualized) return;
    const prose = proseRef.current;
    const scrollEl = findScrollContainer(prose);
    scrollElRef.current = scrollEl;
    if (!scrollEl) return;

    const onScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        computeWindowFromScroll();
      });
    };

    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => computeWindowFromScroll())
        : null;
    ro?.observe(scrollEl);
    computeWindowFromScroll();

    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [computeWindowFromScroll, proseRef, virtualized]);

  // Measure actually mounted `.blk` elements ONLY when the virtual window or block count changes
  useLayoutEffect(() => {
    if (!virtualized) return;
    const prose = proseRef.current;
    if (!prose) return;
    const heights = heightsRef.current;
    const offsets = offsetsRef.current;
    const scrollEl = scrollElRef.current;
    const proseTop = prose.offsetTop;
    const scrollTop = scrollEl?.scrollTop ?? 0;

    let minDirty = count;
    let scrollDeltaAboveViewport = 0;

    const blockEls = prose.querySelectorAll<HTMLElement>(':scope > .blk[data-block-index]');
    // Read inter-block gap once instead of calling getComputedStyle() per block
    let cachedGapPx = 0;
    for (let i = 0; i < blockEls.length; i += 1) {
      const sample = blockEls[i]!;
      const sIdx = Number(sample.dataset.blockIndex);
      if (sIdx > 0) {
        cachedGapPx = parseFloat(window.getComputedStyle(sample).marginTop) || 0;
        break;
      }
    }

    for (let i = 0; i < blockEls.length; i += 1) {
      const el = blockEls[i]!;
      const idx = Number(el.dataset.blockIndex);
      if (Number.isNaN(idx) || idx < 0 || idx >= count) continue;
      const measured = el.offsetHeight + (idx > 0 ? cachedGapPx : 0);
      const prev = heights[idx]!;
      if (measured > 0 && Math.abs(measured - prev) > 1.5) {
        const diff = measured - prev;
        heights[idx] = measured;
        if (idx < minDirty) minDirty = idx;
        if (scrollEl && scrollTop > 40 && proseTop + (offsets[idx] ?? 0) < scrollTop) {
          scrollDeltaAboveViewport += diff;
        }
      }
    }

    if (minDirty < count) {
      recomputeOffsetsFrom(minDirty);
      if (scrollEl && Math.abs(scrollDeltaAboveViewport) > 1) {
        scrollEl.scrollTop += scrollDeltaAboveViewport;
      }
    }
  }, [count, entityId, proseRef, range.end, range.start, recomputeOffsetsFrom, virtualized]);

  if (!virtualized) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: Math.max(0, count - 1),
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      extraBefore: [],
      extraAfter: [],
    };
  }

  const startIndex = Math.max(0, Math.min(range.start, count - 1));
  const endIndex = Math.max(startIndex, Math.min(range.end, count - 1));
  const offsets = offsetsRef.current;
  const totalHeightPx = offsets[count] ?? 0;
  const topSpacerPx = offsets[startIndex] ?? 0;
  const bottomSpacerPx = Math.max(0, totalHeightPx - (offsets[endIndex + 1] ?? totalHeightPx));

  const extraBefore: number[] = [];
  const extraAfter: number[] = [];
  const seenExtra = new Set<number>();
  for (const idx of pinnedIndices) {
    if (idx === null || idx === undefined || idx < 0 || idx >= count) continue;
    if (idx >= startIndex && idx <= endIndex) continue;
    if (seenExtra.has(idx)) continue;
    seenExtra.add(idx);
    if (idx < startIndex) extraBefore.push(idx);
    else extraAfter.push(idx);
  }
  extraBefore.sort((a, b) => a - b);
  extraAfter.sort((a, b) => a - b);

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    extraBefore,
    extraAfter,
  };
}
