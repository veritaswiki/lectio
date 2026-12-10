import { useEffect, type RefObject } from 'react';
import type { VocabWord } from '../../../shared/types.ts';
import {
  collectContainerTextMap,
  rangeFromTextOffsets,
  supportsCustomHighlights,
} from '../../lib/domTextMap.ts';
import {
  ALL_HIGHLIGHT_KEYS,
  buildHighlightBucketDefs,
  findVisibleBlocksInRange,
  findWordRangeInProse,
  getInactiveHighlightKeys,
  getScrollViewportBounds,
  HIGHLIGHT_ACTIVE,
  HIGHLIGHT_NEW,
  IGNORED_UNSEEN_PROPER_NOUNS,
  isCapitalizedOrCodeIdentifier,
  isIgnoredUnseenProperNoun,
  isPredominantlyCjk,
  shouldSkipUnseenHighlight,
  VIEWPORT_SCOPE_THRESHOLD,
} from './vocabHighlightMatcher.ts';

export {
  findWordRangeInProse,
  IGNORED_UNSEEN_PROPER_NOUNS,
  isCapitalizedOrCodeIdentifier,
  isIgnoredUnseenProperNoun,
  isPredominantlyCjk,
  shouldSkipUnseenHighlight,
};

export const supportsVocabHighlights = supportsCustomHighlights;

export interface UseVocabHighlightsOptions {
  proseRef: RefObject<HTMLElement | null>;
  words: VocabWord[];
  unseenWords?: string[];
  activeWord?: string | null;
  showOverlay?: boolean;
  posActive?: boolean;
  editingBlock: number | null;
  topicId: string | null;
  body: string;
}

export function useVocabHighlights({
  proseRef,
  words,
  unseenWords = [],
  activeWord = null,
  showOverlay = false,
  posActive = false,
  editingBlock,
  topicId,
  body,
}: UseVocabHighlightsOptions): void {
  useEffect(() => {
    const prose = proseRef.current;
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!prose || !registry || typeof Highlight === 'undefined') return;

    const clearAll = () => {
      for (const key of ALL_HIGHLIGHT_KEYS) registry.delete(key);
    };

    const { bucketDefs, trackedNormSet, hasAny } = buildHighlightBucketDefs(
      words,
      unseenWords,
      activeWord,
      showOverlay,
      posActive,
    );
    if (!hasAny) {
      clearAll();
      return;
    }

    const scrollRoot = prose.closest<HTMLElement>('.doc-scroll');
    const ioVisibleBlocks = new Set<HTMLElement>();
    const ioObservedBlocks = new Set<HTMLElement>();
    let ioReady = false;
    let isLargeDoc = prose.querySelectorAll('.blk').length > VIEWPORT_SCOPE_THRESHOLD;

    const paint = () => {
      for (const staleKey of getInactiveHighlightKeys(posActive)) {
        registry.delete(staleKey);
      }

      const buckets = bucketDefs.map((def) => ({
        key: def.key,
        re: def.re,
        ranges: [] as Range[],
      }));

      const collectInContainer = (container: HTMLElement) => {
        const { text, segments } = collectContainerTextMap(container);
        if (!text.trim() || segments.length === 0) return;
        const cjkContainer = isPredominantlyCjk(text);
        const isHeadingOrCode = Boolean(
          container.querySelector('h1, h2, h3, h4, pre, .katex-display'),
        );
        const suppressUnseen = isHeadingOrCode || Boolean(container.querySelector('blockquote'));
        for (const bucket of buckets) {
          if (!bucket.re || bucket.ranges.length >= 1500) continue;
          const isUnseenBucket = bucket.key === HIGHLIGHT_NEW;
          if (isHeadingOrCode && bucket.key !== HIGHLIGHT_ACTIVE) continue;
          if (isUnseenBucket && suppressUnseen) continue;
          bucket.re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = bucket.re.exec(text)) !== null && bucket.ranges.length < 1500) {
            if (isUnseenBucket && shouldSkipUnseenHighlight(m[0], cjkContainer, trackedNormSet)) {
              if (m[0].length === 0) bucket.re.lastIndex++;
              continue;
            }
            const r = rangeFromTextOffsets(segments, m.index, m.index + m[0].length);
            if (r) bucket.ranges.push(r);
            if (m[0].length === 0) bucket.re.lastIndex++;
          }
        }
      };

      const blockEls = prose.querySelectorAll<HTMLElement>('.blk');
      isLargeDoc = blockEls.length > VIEWPORT_SCOPE_THRESHOLD;
      if (blockEls.length > 0) {
        let targets: Iterable<HTMLElement>;
        if (!isLargeDoc) {
          targets = blockEls;
        } else if (ioReady && ioVisibleBlocks.size > 0) {
          targets = ioVisibleBlocks;
        } else {
          const bounds = getScrollViewportBounds(scrollRoot);
          targets = findVisibleBlocksInRange(blockEls, bounds.top, bounds.bottom);
        }
        for (const blk of targets) {
          if (!blk.isConnected || blk.classList.contains('is-editing')) continue;
          collectInContainer(blk);
        }
      } else {
        collectInContainer(prose);
      }

      for (const bucket of buckets) {
        if (bucket.ranges.length > 0) {
          registry.set(bucket.key, new Highlight(...bucket.ranges));
        } else {
          registry.delete(bucket.key);
        }
      }
    };

    let rafId = 0;
    let scrollThrottleTimer = 0;
    let mutationDebounceTimer = 0;
    const schedulePaint = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        paint();
      });
    };
    const scheduleDeferredPaint = () => {
      if (mutationDebounceTimer) window.clearTimeout(mutationDebounceTimer);
      mutationDebounceTimer = window.setTimeout(() => {
        mutationDebounceTimer = 0;
        schedulePaint();
      }, 120);
    };

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              ioReady = true;
              let changed = false;
              for (const entry of entries) {
                const el = entry.target as HTMLElement;
                if (entry.isIntersecting) {
                  if (!ioVisibleBlocks.has(el)) {
                    ioVisibleBlocks.add(el);
                    changed = true;
                  }
                } else if (ioVisibleBlocks.delete(el)) {
                  changed = true;
                }
              }
              if (changed && isLargeDoc) schedulePaint();
            },
            {
              root: scrollRoot ?? null,
              rootMargin: '150% 0px 150% 0px',
              threshold: 0,
            },
          )
        : null;

    const syncObservedBlocks = () => {
      if (!intersectionObserver) return;
      const blockEls = prose.querySelectorAll<HTMLElement>('.blk');
      isLargeDoc = blockEls.length > VIEWPORT_SCOPE_THRESHOLD;
      if (!isLargeDoc) {
        if (ioObservedBlocks.size > 0) {
          intersectionObserver.disconnect();
          ioObservedBlocks.clear();
          ioVisibleBlocks.clear();
          ioReady = false;
        }
        return;
      }
      const nextSet = new Set<HTMLElement>(blockEls);
      for (const prevEl of ioObservedBlocks) {
        if (!nextSet.has(prevEl)) {
          intersectionObserver.unobserve(prevEl);
          ioObservedBlocks.delete(prevEl);
          ioVisibleBlocks.delete(prevEl);
        }
      }
      for (const el of nextSet) {
        if (!ioObservedBlocks.has(el)) {
          intersectionObserver.observe(el);
          ioObservedBlocks.add(el);
        }
      }
    };

    const onPassiveScroll = () => {
      if (!isLargeDoc || scrollThrottleTimer) return;
      scrollThrottleTimer = window.setTimeout(() => {
        scrollThrottleTimer = 0;
        if (!ioReady) schedulePaint();
      }, 80);
    };

    syncObservedBlocks();
    paint();

    const scrollTarget: EventTarget = scrollRoot ?? window;
    scrollTarget.addEventListener('scroll', onPassiveScroll, { passive: true });

    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            let needsResync = false;
            let needsPaint = false;
            for (const rec of records) {
              if (rec.type === 'childList') {
                needsResync = true;
                needsPaint = true;
                break;
              }
              if (rec.type !== 'attributes') {
                needsPaint = true;
                continue;
              }
              const target = rec.target as HTMLElement | null;
              const prevHadEdit = (rec.oldValue ?? '').includes('is-editing');
              const nextHasEdit = Boolean(target?.classList?.contains('is-editing'));
              if (prevHadEdit !== nextHasEdit) needsPaint = true;
            }
            if (needsResync) syncObservedBlocks();
            if (needsPaint) {
              if (needsResync && prose.classList.contains('is-virtualized')) {
                scheduleDeferredPaint();
              } else {
                schedulePaint();
              }
            }
          })
        : null;
    observer?.observe(prose, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['class'],
    });

    return () => {
      observer?.disconnect();
      intersectionObserver?.disconnect();
      scrollTarget.removeEventListener('scroll', onPassiveScroll);
      if (scrollThrottleTimer) window.clearTimeout(scrollThrottleTimer);
      if (mutationDebounceTimer) window.clearTimeout(mutationDebounceTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      clearAll();
    };
  }, [proseRef, words, unseenWords, activeWord, showOverlay, posActive, editingBlock, topicId, body]);
}
