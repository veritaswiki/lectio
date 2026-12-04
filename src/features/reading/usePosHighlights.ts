import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { PosStyleGroup, PosTag, VocabWord } from '../../../shared/types.ts';
import {
  collectContainerTextMap,
  rangeFromTextOffsets,
  supportsCustomHighlights,
} from '../../lib/domTextMap.ts';

type PosTaggerModule = typeof import('../../../shared/posTagger.ts');

let cachedPosTagger: PosTaggerModule | null = null;
let posTaggerPromise: Promise<PosTaggerModule> | null = null;

export function loadPosTagger(): Promise<PosTaggerModule> {
  if (cachedPosTagger) return Promise.resolve(cachedPosTagger);
  if (!posTaggerPromise) {
    posTaggerPromise = import('../../../shared/posTagger.ts')
      .then((mod) => {
        cachedPosTagger = mod;
        return mod;
      })
      .catch((err) => {
        posTaggerPromise = null;
        throw err;
      });
  }
  return posTaggerPromise;
}

export const POS_HIGHLIGHT_KEYS: Record<PosStyleGroup, string> = {
  noun: 'pos-noun',
  verb: 'pos-verb',
  verb_vt: 'pos-verb-vt',
  verb_vi: 'pos-verb-vi',
  adj: 'pos-adj',
  adv: 'pos-adv',
  prep: 'pos-prep',
  conj: 'pos-conj',
  pron: 'pos-pron',
};

const POS_STYLE_GROUPS: readonly PosStyleGroup[] = Object.keys(POS_HIGHLIGHT_KEYS) as PosStyleGroup[];
const ALL_POS_HIGHLIGHT_NAMES = Object.values(POS_HIGHLIGHT_KEYS);
const EMPTY_POS_OVERRIDES = new Map<string, PosStyleGroup>();
const MAX_RANGES_PER_TAG = 2400;
const SKIP_SELECTOR =
  'script, style, pre, code, .katex, katex, input, textarea, button, select, [contenteditable="true"], .blk-gutter, .blk-sec-num, .blk-toolbar, .card-read-meta';

export const supportsPosHighlights = supportsCustomHighlights;

export interface UsePosHighlightsOptions {
  proseRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  enabledTags: readonly PosTag[];
  vocabWords?: readonly VocabWord[];
  dictPosMap?: Readonly<Record<string, string>> | null;
  editingBlock?: number | null;
  entityKey?: string | null;
  contentVersion?: string;
}

export function usePosHighlights({
  proseRef,
  enabled,
  enabledTags,
  vocabWords = [],
  dictPosMap = null,
  editingBlock = null,
  entityKey = null,
  contentVersion = '',
}: UsePosHighlightsOptions): void {
  const tagsSignature = enabledTags.join(',');
  const [tagger, setTagger] = useState<PosTaggerModule | null>(() => cachedPosTagger);

  useEffect(() => {
    if (!enabled || tagger) return;
    let alive = true;
    void loadPosTagger()
      .then((mod) => {
        if (alive) setTagger(mod);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, tagger]);

  const { posOverrides, overrideSignature } = useMemo(() => {
    if (!enabled || !tagger) {
      return {
        posOverrides: EMPTY_POS_OVERRIDES,
        overrideSignature: '',
      };
    }
    const overrides = new Map<string, PosStyleGroup>();
    if (dictPosMap) {
      for (const [rawKey, rawPos] of Object.entries(dictPosMap)) {
        const key = rawKey.trim().toLowerCase();
        if (!key) continue;
        const group = tagger.posShortToStyleGroup(rawPos);
        if (group) overrides.set(key, group);
      }
    }
    for (const word of vocabWords) {
      if (!word.pos) continue;
      const group = tagger.posShortToStyleGroup(word.pos);
      if (!group) continue;
      const norm = (word.normalized || '').trim().toLowerCase();
      if (norm) overrides.set(norm, group);
      const lemma = (word.lemma || '').trim().toLowerCase();
      if (lemma && lemma !== norm) overrides.set(lemma, group);
    }
    const sigParts: string[] = [];
    for (const [key, group] of overrides.entries()) {
      sigParts.push(`${key}=${group}`);
    }
    sigParts.sort();
    return {
      posOverrides: overrides,
      overrideSignature: sigParts.join('|'),
    };
  }, [dictPosMap, enabled, tagger, vocabWords]);

  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!registry || typeof Highlight === 'undefined') return;

    const clearAll = () => {
      for (const name of ALL_POS_HIGHLIGHT_NAMES) {
        registry.delete(name);
      }
    };

    const prose = proseRef.current;
    if (!enabled || !prose || enabledTags.length === 0) {
      clearAll();
      return;
    }
    if (!tagger) return;

    const enabledSet = new Set<PosTag>(enabledTags);

    const paint = () => {
      const root = proseRef.current;
      if (!root) {
        clearAll();
        return;
      }

      const buckets: Record<PosStyleGroup, Range[]> = {
        noun: [],
        verb: [],
        verb_vt: [],
        verb_vi: [],
        adj: [],
        adv: [],
        prep: [],
        conj: [],
        pron: [],
      };

      const scanContainer = (container: HTMLElement) => {
        const { text, segments } = collectContainerTextMap(container, SKIP_SELECTOR);
        if (!text || !/[A-Za-z]/.test(text) || segments.length === 0) return;

        const posSegments = tagger.segmentTextWithPosStyle(
          text,
          enabledSet,
          posOverrides.size > 0 ? posOverrides : undefined,
        );
        let cursor = 0;
        for (const seg of posSegments) {
          const nextCursor = cursor + seg.text.length;
          if (seg.kind === 'word' && seg.posGroup) {
            const list = buckets[seg.posGroup];
            if (list.length < MAX_RANGES_PER_TAG) {
              const range = rangeFromTextOffsets(segments, cursor, nextCursor);
              if (range) list.push(range);
            }
          }
          cursor = nextCursor;
        }
      };

      const blockEls = root.querySelectorAll<HTMLElement>('.blk');
      if (blockEls.length > 0) {
        for (const blockEl of blockEls) {
          if (blockEl.classList.contains('is-editing')) continue;
          scanContainer(blockEl);
        }
      } else {
        scanContainer(root);
      }

      for (const group of POS_STYLE_GROUPS) {
        const key = POS_HIGHLIGHT_KEYS[group];
        const ranges = buckets[group];
        if (ranges.length > 0) {
          registry.set(key, new Highlight(...ranges));
        } else {
          registry.delete(key);
        }
      }
    };

    paint();

    let debounceTimer: number | null = null;
    let rafId = 0;
    const schedulePaint = () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          paint();
        });
      }, 48);
    };

    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            for (const rec of records) {
              if (rec.type !== 'attributes') {
                schedulePaint();
                return;
              }
              const target = rec.target as HTMLElement | null;
              const prevHadEdit = (rec.oldValue ?? '').includes('is-editing');
              const nextHasEdit = Boolean(target?.classList?.contains('is-editing'));
              if (prevHadEdit !== nextHasEdit) {
                schedulePaint();
                return;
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
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      clearAll();
    };
  }, [proseRef, enabled, tagger, tagsSignature, overrideSignature, posOverrides, editingBlock, entityKey, contentVersion]);
}
