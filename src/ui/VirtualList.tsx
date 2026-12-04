import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export interface VirtualListProps<T> {
  items: readonly T[];
  estimateItemHeight: number;
  overscan?: number;
  virtualizeThreshold?: number;
  getKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
  className?: string;
  role?: string;
  ariaLabel?: string;
  /** External scroll container (e.g. parent wrapper with overflow-y: auto). When omitted, the list container itself scrolls. */
  scrollContainerRef?: RefObject<HTMLElement | null>;
}

/**
 * Lightweight spacer-based virtualized list for large variable-height collections.
 * Preserves natural flex flow (zero row overlap even when text wraps) while capping
 * active DOM nodes to the visible viewport + overscan window.
 */
export function VirtualList<T>({
  items,
  estimateItemHeight,
  overscan = 6,
  virtualizeThreshold = 40,
  getKey,
  renderItem,
  className,
  role,
  ariaLabel,
  scrollContainerRef,
}: VirtualListProps<T>) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 720 });
  const shouldVirtualize = items.length >= virtualizeThreshold;

  useEffect(() => {
    if (!shouldVirtualize) return;
    const scroller = scrollContainerRef?.current ?? ownRef.current;
    if (!scroller) return;

    let rafId = 0;
    const sync = () => {
      rafId = 0;
      const nextTop = scroller.scrollTop;
      const nextHeight = scroller.clientHeight || 720;
      setViewport((prev) =>
        Math.abs(prev.scrollTop - nextTop) < 16 && prev.height === nextHeight
          ? prev
          : { scrollTop: nextTop, height: nextHeight },
      );
    };

    const onScroll = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(sync);
      }
    };

    sync();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onScroll);
      ro.observe(scroller);
    }
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [scrollContainerRef, shouldVirtualize]);

  const { startIndex, endIndex, topSpacer, bottomSpacer } = useMemo(() => {
    if (!shouldVirtualize) {
      return {
        startIndex: 0,
        endIndex: items.length,
        topSpacer: 0,
        bottomSpacer: 0,
      };
    }
    const rowH = Math.max(24, estimateItemHeight);
    const visibleCount = Math.ceil(viewport.height / rowH);
    const rawStart = Math.floor(viewport.scrollTop / rowH) - overscan;
    const start = Math.max(0, Math.min(rawStart, Math.max(0, items.length - 1)));
    const end = Math.min(items.length, start + visibleCount + overscan * 2);
    return {
      startIndex: start,
      endIndex: end,
      topSpacer: start * rowH,
      bottomSpacer: Math.max(0, (items.length - end) * rowH),
    };
  }, [estimateItemHeight, items.length, overscan, shouldVirtualize, viewport.height, viewport.scrollTop]);

  const visibleSlice = shouldVirtualize ? items.slice(startIndex, endIndex) : items;

  return (
    <div
      ref={ownRef}
      className={className}
      role={role}
      aria-label={ariaLabel}
    >
      {topSpacer > 0 && (
        <div
          aria-hidden="true"
          style={{ height: `${topSpacer}px`, flexShrink: 0, pointerEvents: 'none' }}
        />
      )}
      {visibleSlice.map((item, offset) => {
        const index = startIndex + offset;
        return (
          <div key={getKey(item, index)} style={{ display: 'contents' }}>
            {renderItem(item, index)}
          </div>
        );
      })}
      {bottomSpacer > 0 && (
        <div
          aria-hidden="true"
          style={{ height: `${bottomSpacer}px`, flexShrink: 0, pointerEvents: 'none' }}
        />
      )}
    </div>
  );
}
