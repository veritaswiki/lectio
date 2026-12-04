import { useEffect, type RefObject } from 'react';
import type { VocabWord } from '../../../shared/types.ts';
import { escapeRegExp } from '../../lib/dom.ts';
import {
  collectContainerTextMap,
  rangeFromTextOffsets,
  supportsCustomHighlights,
} from '../../lib/domTextMap.ts';

const HIGHLIGHT_NEW = 'symbiote-vocab-new';
const HIGHLIGHT_LV1 = 'symbiote-vocab-lv1';
const HIGHLIGHT_LV2 = 'symbiote-vocab-lv2';
const HIGHLIGHT_LV3 = 'symbiote-vocab-lv3';
const HIGHLIGHT_LV4 = 'symbiote-vocab-lv4';
const HIGHLIGHT_LV1_BG = 'symbiote-vocab-lv1-bg';
const HIGHLIGHT_LV2_BG = 'symbiote-vocab-lv2-bg';
const HIGHLIGHT_LV3_BG = 'symbiote-vocab-lv3-bg';
const HIGHLIGHT_LV4_BG = 'symbiote-vocab-lv4-bg';
const HIGHLIGHT_KNOWN = 'symbiote-vocab-known';
const HIGHLIGHT_ACTIVE = 'symbiote-vocab-active';

const ALL_HIGHLIGHT_KEYS = [
  HIGHLIGHT_NEW,
  HIGHLIGHT_LV1,
  HIGHLIGHT_LV2,
  HIGHLIGHT_LV3,
  HIGHLIGHT_LV4,
  HIGHLIGHT_LV1_BG,
  HIGHLIGHT_LV2_BG,
  HIGHLIGHT_LV3_BG,
  HIGHLIGHT_LV4_BG,
  HIGHLIGHT_KNOWN,
  HIGHLIGHT_ACTIVE,
] as const;

const CJK_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_GLOBAL_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
const LETTER_GLOBAL_RE = /\p{L}/gu;
const NON_CJK_WORD_RE = /[\p{Script=Latin}\p{Script=Cyrillic}][\p{Script=Latin}\p{Script=Cyrillic}'’\-]*/gu;

/**
 * Brand/product proper nouns & common technical acronyms that should never be
 * auto-highlighted as "unseen L2 vocabulary" unless the user explicitly saved
 * them into their vocabulary list.
 */
export const IGNORED_UNSEEN_PROPER_NOUNS = new Set<string>([
  'lectio',
  'symbiote',
  'supermemo',
  'anki',
  'notion',
  'obsidian',
  'logseq',
  'remnote',
  'lingq',
  'fsrs',
  'rwkv',
  'markdown',
  'vault',
  'nyu',
  't3',
  'macos',
  'ios',
  'pdf',
  'html',
  'css',
  'api',
  'cli',
  'url',
  'ui',
  'ux',
]);

export function isIgnoredUnseenProperNoun(term: string): boolean {
  const norm = term.trim().toLowerCase();
  if (!norm) return false;
  if (IGNORED_UNSEEN_PROPER_NOUNS.has(norm)) return true;
  const stem = norm.replace(/-\d+(?:\.\d+)*$/, '');
  return stem !== norm && IGNORED_UNSEEN_PROPER_NOUNS.has(stem);
}

/**
 * True when `text` is predominantly CJK: >50% CJK letter ratio, or >=40% CJK
 * letters while CJK characters outnumber non-CJK words by more than 2:1
 * (handles Chinese prose embedding a few multi-letter English terms/brand names).
 */
export function isPredominantlyCjk(text: string): boolean {
  const totalLetters = (text.match(LETTER_GLOBAL_RE) ?? []).length;
  if (totalLetters === 0) return false;
  const cjkChars = (text.match(CJK_GLOBAL_RE) ?? []).length;
  if (cjkChars === 0) return false;
  if (cjkChars / totalLetters > 0.5) return true;
  const nonCjkWords = (text.match(NON_CJK_WORD_RE) ?? []).length;
  return cjkChars / totalLetters >= 0.4 && cjkChars > nonCjkWords * 2;
}

/**
 * True for capitalized single English proper nouns, ALL-CAPS acronyms, or
 * camelCase/code identifiers (e.g. `Lectio`, `NYU`, `macOS`, `BlockCanvas`).
 */
export function isCapitalizedOrCodeIdentifier(rawToken: string): boolean {
  const trimmed = rawToken.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (/^[A-Z]/.test(trimmed)) return true;
  if (/[a-z][A-Z]/.test(trimmed)) return true;
  if (/[_\d]/.test(trimmed)) return true;
  return false;
}

export function shouldSkipUnseenHighlight(
  rawMatch: string,
  containerIsCjk: boolean,
  trackedNorms?: ReadonlySet<string>,
): boolean {
  const norm = rawMatch.trim().toLowerCase();
  if (!norm) return true;
  if (trackedNorms?.has(norm)) return false;
  if (isIgnoredUnseenProperNoun(norm)) return true;
  if (containerIsCjk && isCapitalizedOrCodeIdentifier(rawMatch)) return true;
  return false;
}

export const supportsVocabHighlights = supportsCustomHighlights;

function buildTermRegex(list: string[]): RegExp | null {
  if (list.length === 0) return null;
  const unique = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))).sort(
    (a, b) => b.length - a.length,
  );
  const euro: string[] = [];
  const cjk: string[] = [];
  for (const t of unique.slice(0, 500)) {
    if (!/\p{L}/u.test(t)) continue;
    const esc = escapeRegExp(t)
      .replace(/['’]/g, "['’]")
      .replace(/\s+/g, '\\s+');
    if (CJK_RE.test(t)) cjk.push(esc);
    else euro.push(esc);
  }
  const parts: string[] = [];
  if (euro.length > 0) {
    parts.push(`(?<![\\p{L}\\p{N}\\-])(?:${euro.join('|')})(?![\\p{L}\\p{N}\\-])`);
  }
  if (cjk.length > 0) {
    parts.push(`(?:${cjk.join('|')})`);
  }
  if (parts.length === 0) return null;
  return new RegExp(parts.join('|'), 'giu');
}

/** Locate the first matching occurrence of `word` inside `.prose` for smooth scrolling & popover anchoring. */
export function findWordRangeInProse(
  prose: HTMLElement | null,
  word: string,
  preferredBlockUid?: string | null,
): { range: Range; blockUid: string | null; blockEl: HTMLElement | null } | null {
  if (!prose || !word.trim()) return null;
  const re = buildTermRegex([word.trim()]);
  if (!re) return null;

  const searchBlock = (blockEl: HTMLElement) => {
    if (blockEl.classList.contains('is-editing')) return null;
    const { text, segments } = collectContainerTextMap(blockEl);
    if (!text.trim()) return null;
    re.lastIndex = 0;
    const match = re.exec(text);
    if (!match) return null;
    const range = rangeFromTextOffsets(segments, match.index, match.index + match[0].length);
    if (!range) return null;
    return { range, blockUid: blockEl.dataset.blockUid ?? null, blockEl };
  };

  if (preferredBlockUid) {
    const preferredEl = prose.querySelector<HTMLElement>(
      `.blk[data-block-uid="${CSS.escape(preferredBlockUid)}"]`,
    );
    if (preferredEl) {
      const hit = searchBlock(preferredEl);
      if (hit) return hit;
    }
  }
  const blocks = prose.querySelectorAll<HTMLElement>('.blk');
  if (blocks.length > 0) {
    for (const blk of blocks) {
      const hit = searchBlock(blk);
      if (hit) return hit;
    }
    return null;
  }
  const { text, segments } = collectContainerTextMap(prose);
  re.lastIndex = 0;
  const match = re.exec(text);
  if (!match) return null;
  const range = rangeFromTextOffsets(segments, match.index, match.index + match[0].length);
  if (!range) return null;
  return { range, blockUid: null, blockEl: null };
}

const VIEWPORT_SCOPE_THRESHOLD = 80;
const VIEWPORT_BUFFER_SCREENS = 1.5;

function getScrollViewportBounds(scrollRoot: HTMLElement | null): { top: number; bottom: number } {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  if (scrollRoot) {
    const r = scrollRoot.getBoundingClientRect();
    const height = Math.max(r.height, 300);
    const buffer = Math.round(height * VIEWPORT_BUFFER_SCREENS);
    return { top: r.top - buffer, bottom: r.bottom + buffer };
  }
  const buffer = Math.round(vh * VIEWPORT_BUFFER_SCREENS);
  return { top: -buffer, bottom: vh + buffer };
}

/** O(log N + K) visible-range finder for large documents (viewport + 1.5-screen buffer). */
function findVisibleBlocksInRange(
  blocks: NodeListOf<HTMLElement>,
  viewTop: number,
  viewBottom: number,
): HTMLElement[] {
  const n = blocks.length;
  if (n === 0) return [];
  let lo = 0;
  let hi = n - 1;
  let first = n;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const rect = blocks[mid]!.getBoundingClientRect();
    if (rect.bottom >= viewTop) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const out: HTMLElement[] = [];
  for (let i = first; i < n; i++) {
    const blk = blocks[i]!;
    const rect = blk.getBoundingClientRect();
    if (rect.top > viewBottom) break;
    out.push(blk);
  }
  return out;
}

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

/**
 * 使用 CSS Custom Highlight API (`CSS.highlights`) 在非编辑段落上绘制不破坏 DOM 盒模型的分级词汇下划线：
 * - 未见生词（蓝）
 * - 学习中 Lv.1–Lv.4（由深到浅琥珀色）
 * - 已认识（极淡青瓷底线，仅蓝词透视开启时显示）
 * - 当前查词焦点（普鲁士蓝高亮框）
 */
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

    const lv1Terms: string[] = [];
    const lv2Terms: string[] = [];
    const lv3Terms: string[] = [];
    const lv4Terms: string[] = [];
    const knownTerms: string[] = [];
    const trackedNormSet = new Set<string>();

    for (const w of words) {
      const term = (w.normalized || w.lemma).trim();
      if (!term || !/\p{L}/u.test(term)) continue;
      trackedNormSet.add(term.toLowerCase());
      if (w.lemma.trim()) trackedNormSet.add(w.lemma.trim().toLowerCase());
      if (w.status === 'learning' || w.status === 'new') {
        const lv = w.level ?? 1;
        if (lv <= 1) lv1Terms.push(term);
        else if (lv === 2) lv2Terms.push(term);
        else if (lv === 3) lv3Terms.push(term);
        else lv4Terms.push(term);
      } else if (w.status === 'known' && showOverlay && !posActive) {
        knownTerms.push(term);
      }
    }

    const newTerms = showOverlay
      ? unseenWords.filter((term) => {
          const norm = term.trim().toLowerCase();
          if (!norm) return false;
          if (trackedNormSet.has(norm)) return false;
          return !isIgnoredUnseenProperNoun(norm);
        })
      : [];
    const activeTerms = activeWord && activeWord.trim() ? [activeWord.trim()] : [];

    if (
      lv1Terms.length === 0 &&
      lv2Terms.length === 0 &&
      lv3Terms.length === 0 &&
      lv4Terms.length === 0 &&
      knownTerms.length === 0 &&
      newTerms.length === 0 &&
      activeTerms.length === 0
    ) {
      clearAll();
      return;
    }

    const bucketDefs: Array<{ key: string; re: RegExp | null }> = [
      { key: HIGHLIGHT_NEW, re: buildTermRegex(newTerms) },
      { key: HIGHLIGHT_KNOWN, re: buildTermRegex(knownTerms) },
      { key: posActive ? HIGHLIGHT_LV4_BG : HIGHLIGHT_LV4, re: buildTermRegex(lv4Terms) },
      { key: posActive ? HIGHLIGHT_LV3_BG : HIGHLIGHT_LV3, re: buildTermRegex(lv3Terms) },
      { key: posActive ? HIGHLIGHT_LV2_BG : HIGHLIGHT_LV2, re: buildTermRegex(lv2Terms) },
      { key: posActive ? HIGHLIGHT_LV1_BG : HIGHLIGHT_LV1, re: buildTermRegex(lv1Terms) },
      { key: HIGHLIGHT_ACTIVE, re: buildTermRegex(activeTerms) },
    ];

    const scrollRoot = prose.closest<HTMLElement>('.doc-scroll');
    const ioVisibleBlocks = new Set<HTMLElement>();
    const ioObservedBlocks = new Set<HTMLElement>();
    let ioReady = false;
    let isLargeDoc = prose.querySelectorAll('.blk').length > VIEWPORT_SCOPE_THRESHOLD;

    const paint = () => {
      const inactiveKeys = posActive
        ? [HIGHLIGHT_LV1, HIGHLIGHT_LV2, HIGHLIGHT_LV3, HIGHLIGHT_LV4, HIGHLIGHT_KNOWN]
        : [HIGHLIGHT_LV1_BG, HIGHLIGHT_LV2_BG, HIGHLIGHT_LV3_BG, HIGHLIGHT_LV4_BG];
      for (const staleKey of inactiveKeys) {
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
        // Editorial typography hygiene: never draw vocabulary underlines over display headings,
        // code blocks, or display equations; keep blockquotes free of noisy unseen-word underlines.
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
              if (prevHadEdit !== nextHasEdit) {
                needsPaint = true;
              }
            }
            if (needsResync) syncObservedBlocks();
            if (needsPaint) {
              // Debounce virtualized childList window swaps so continuous 120fps scrolling never blocks on RegExp/Range work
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
