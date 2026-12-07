import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { findCurrentBlock } from '../../../shared/scrollMath.ts';
import { computeScrollProgress } from '../../app/shortcuts.ts';
import { scrollBehavior } from '../../ui/motion.ts';
import { VIRTUAL_BLOCKS_HANDLES } from '../editor/useVirtualBlocks.ts';

export interface ScrollProgressState {
  ratio: number;
  scrollable: boolean;
  percent: number;
}

export interface UseReadingScrollOptions {
  topicId: string | null;
  initialReadOffset: number;
  blockCount: number;
  editingBlock: number | null;
  proseRef: RefObject<HTMLDivElement | null>;
}

export interface ReadingScrollController {
  scrollRef: RefObject<HTMLDivElement | null>;
  progressFillRef: RefObject<HTMLDivElement | null>;
  currentBlock: number;
  scrollState: ScrollProgressState;
  isScrolledDeep: boolean;
  handleScroll: () => void;
  handleScrubProgress: (clientX: number, rect: DOMRect) => void;
  jumpToBlock: (idx: number) => void;
}

export function useReadingScroll({
  topicId,
  initialReadOffset,
  blockCount,
  editingBlock,
  proseRef,
}: UseReadingScrollOptions): ReadingScrollController {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);
  const offsetsRef = useRef<number[] | null>(null);
  const rafRef = useRef<number | null>(null);
  const blockSettleTimerRef = useRef<number | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const jumpHighlightElRef = useRef<HTMLElement | null>(null);
  const jumpRafRef = useRef<number | null>(null);
  const restoreRafRef = useRef<number | null>(null);
  const pendingBlockRef = useRef<number>(initialReadOffset);
  const prevTopicIdRef = useRef<string | null>(topicId);
  const activeTopicIdRef = useRef<string | null>(topicId);

  const [currentBlock, setCurrentBlock] = useState(initialReadOffset);
  const [scrollState, setScrollState] = useState<ScrollProgressState>({
    ratio: 0,
    scrollable: false,
    percent: 0,
  });
  const [isScrolledDeep, setIsScrolledDeep] = useState(false);

  const clearPendingScrollWork = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (blockSettleTimerRef.current !== null) {
      window.clearTimeout(blockSettleTimerRef.current);
      blockSettleTimerRef.current = null;
    }
    if (jumpHighlightTimerRef.current !== null) {
      window.clearTimeout(jumpHighlightTimerRef.current);
      jumpHighlightTimerRef.current = null;
    }
    if (jumpHighlightElRef.current) {
      jumpHighlightElRef.current.classList.remove('is-anchor-hit');
      jumpHighlightElRef.current = null;
    }
    if (jumpRafRef.current !== null) {
      cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = null;
    }
    if (restoreRafRef.current !== null) {
      cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    activeTopicIdRef.current = topicId;
    if (prevTopicIdRef.current === topicId) return;
    prevTopicIdRef.current = topicId;
    clearPendingScrollWork();
    pendingBlockRef.current = initialReadOffset;
    setCurrentBlock(initialReadOffset);
    setScrollState({ ratio: 0, scrollable: false, percent: 0 });
    setIsScrolledDeep(false);
    offsetsRef.current = null;

    const wrap = scrollRef.current;
    if (!wrap) return;
    if (initialReadOffset <= 0) {
      wrap.scrollTop = 0;
      if (progressFillRef.current) {
        progressFillRef.current.style.setProperty('--progress', '0');
      }
      return;
    }

    const targetTopicId = topicId;
    const targetBlock = initialReadOffset;
    restoreRafRef.current = requestAnimationFrame(() => {
      restoreRafRef.current = null;
      if (activeTopicIdRef.current !== targetTopicId) return;
      const container = scrollRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`[data-block-index="${targetBlock}"]`);
      if (el) {
        container.scrollTo({ top: Math.max(0, el.offsetTop - 24), behavior: 'auto' });
        return;
      }
      const prose = proseRef.current;
      const virtHandle = prose ? VIRTUAL_BLOCKS_HANDLES.get(prose) : undefined;
      if (!prose || !virtHandle) return;
      const targetTop = Math.max(0, prose.offsetTop + virtHandle.getBlockOffset(targetBlock) - 24);
      virtHandle.ensureIndexVisible(targetBlock);
      container.scrollTo({ top: targetTop, behavior: 'auto' });
    });
  }, [topicId, initialReadOffset, clearPendingScrollWork, proseRef]);

  useEffect(() => {
    return () => {
      clearPendingScrollWork();
    };
  }, [clearPendingScrollWork]);

  const measureOffsets = useCallback(() => {
    const prose = proseRef.current;
    const arr: number[] = [];
    if (prose) {
      prose.querySelectorAll<HTMLElement>('[data-block-index]').forEach((el) => {
        arr[Number(el.dataset.blockIndex)] = el.offsetTop;
      });
    }
    offsetsRef.current = arr;
    return arr;
  }, [proseRef]);

  const syncScrollMetrics = useCallback(() => {
    const wrap = scrollRef.current;
    if (!wrap) return;
    const prose = proseRef.current;
    const virtHandle = prose ? VIRTUAL_BLOCKS_HANDLES.get(prose) : undefined;
    const nextBlock = virtHandle && prose
      ? virtHandle.getBlockIndexAtOffset(Math.max(0, wrap.scrollTop + 96 - prose.offsetTop))
      : findCurrentBlock(offsetsRef.current ?? measureOffsets(), wrap.scrollTop + 96);
    if (virtHandle) {
      const scheduledTopicId = activeTopicIdRef.current;
      pendingBlockRef.current = nextBlock;
      if (blockSettleTimerRef.current !== null) {
        window.clearTimeout(blockSettleTimerRef.current);
      }
      blockSettleTimerRef.current = window.setTimeout(() => {
        blockSettleTimerRef.current = null;
        if (activeTopicIdRef.current !== scheduledTopicId) return;
        const settled = pendingBlockRef.current;
        setCurrentBlock((prev) => (prev === settled ? prev : settled));
      }, 110);
    } else {
      setCurrentBlock((prev) => (prev === nextBlock ? prev : nextBlock));
    }
    const next = computeScrollProgress(wrap.scrollTop, wrap.scrollHeight, wrap.clientHeight);
    if (progressFillRef.current) {
      progressFillRef.current.style.setProperty('--progress', String(next.scrollable ? next.ratio : 0));
    }
    const nextDeep = wrap.scrollTop > 80;
    setIsScrolledDeep((prev) => (prev === nextDeep ? prev : nextDeep));
    setScrollState((prev) => {
      if (
        prev.scrollable === next.scrollable &&
        (prev.ratio >= 0.96) === (next.ratio >= 0.96) &&
        (prev.percent > 5) === (next.percent > 5) &&
        Math.abs(prev.percent - next.percent) < 5
      ) {
        return prev;
      }
      return next;
    });
  }, [measureOffsets, proseRef]);

  useEffect(() => {
    offsetsRef.current = null;
    const id = requestAnimationFrame(syncScrollMetrics);
    return () => cancelAnimationFrame(id);
  }, [blockCount, editingBlock, topicId, syncScrollMetrics]);

  useEffect(() => {
    const wrap = scrollRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      offsetsRef.current = null;
      syncScrollMetrics();
    });
    ro.observe(wrap);
    if (proseRef.current) ro.observe(proseRef.current);
    return () => ro.disconnect();
  }, [proseRef, syncScrollMetrics, topicId]);

  const handleScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      syncScrollMetrics();
    });
  }, [syncScrollMetrics]);

  const handleScrubProgress = useCallback((clientX: number, rect: DOMRect) => {
    const wrap = scrollRef.current;
    if (!wrap || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const maxScroll = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    wrap.scrollTo({ top: Math.round(ratio * maxScroll), behavior: scrollBehavior() });
  }, []);

  const jumpToBlock = useCallback((idx: number) => {
    const wrap = scrollRef.current;
    if (!wrap) return;
    if (jumpRafRef.current !== null) {
      cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = null;
    }
    const targetTopicId = activeTopicIdRef.current;
    const highlightBlock = (el: HTMLElement) => {
      wrap.scrollTo({ top: Math.max(0, el.offsetTop - 24), behavior: scrollBehavior() });
      pendingBlockRef.current = idx;
      setCurrentBlock(idx);
      if (jumpHighlightTimerRef.current !== null) {
        window.clearTimeout(jumpHighlightTimerRef.current);
        jumpHighlightTimerRef.current = null;
      }
      if (jumpHighlightElRef.current && jumpHighlightElRef.current !== el) {
        jumpHighlightElRef.current.classList.remove('is-anchor-hit');
      }
      el.classList.remove('is-anchor-hit');
      void el.offsetWidth;
      el.classList.add('is-anchor-hit');
      jumpHighlightElRef.current = el;
      jumpHighlightTimerRef.current = window.setTimeout(() => {
        jumpHighlightTimerRef.current = null;
        if (jumpHighlightElRef.current === el) {
          jumpHighlightElRef.current = null;
        }
        el.classList.remove('is-anchor-hit');
      }, 720);
    };

    const el = wrap.querySelector<HTMLElement>(`[data-block-index="${idx}"]`);
    if (el) {
      highlightBlock(el);
      return;
    }

    const prose = proseRef.current;
    const virtHandle = prose ? VIRTUAL_BLOCKS_HANDLES.get(prose) : undefined;
    if (!prose || !virtHandle) return;
    const targetTop = Math.max(0, prose.offsetTop + virtHandle.getBlockOffset(idx) - 24);
    virtHandle.ensureIndexVisible(idx);
    wrap.scrollTo({ top: targetTop, behavior: 'auto' });
    pendingBlockRef.current = idx;
    setCurrentBlock(idx);
    jumpRafRef.current = requestAnimationFrame(() => {
      jumpRafRef.current = null;
      if (activeTopicIdRef.current !== targetTopicId) return;
      const mounted = wrap.querySelector<HTMLElement>(`[data-block-index="${idx}"]`);
      if (mounted) highlightBlock(mounted);
    });
  }, [proseRef]);

  return {
    scrollRef,
    progressFillRef,
    currentBlock,
    scrollState,
    isScrolledDeep,
    handleScroll,
    handleScrubProgress,
    jumpToBlock,
  };
}
