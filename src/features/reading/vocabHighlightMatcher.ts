import type { VocabWord } from '../../../shared/types.ts';
import { escapeRegExp } from '../../lib/dom.ts';
import { collectContainerTextMap, rangeFromTextOffsets } from '../../lib/domTextMap.ts';

export const HIGHLIGHT_NEW = 'symbiote-vocab-new';
export const HIGHLIGHT_KNOWN = 'symbiote-vocab-known';
export const HIGHLIGHT_ACTIVE = 'symbiote-vocab-active';

const LEVEL_KEYS = [
  'symbiote-vocab-lv1',
  'symbiote-vocab-lv2',
  'symbiote-vocab-lv3',
  'symbiote-vocab-lv4',
] as const;

const LEVEL_BG_KEYS = [
  'symbiote-vocab-lv1-bg',
  'symbiote-vocab-lv2-bg',
  'symbiote-vocab-lv3-bg',
  'symbiote-vocab-lv4-bg',
] as const;

export const ALL_HIGHLIGHT_KEYS = [
  HIGHLIGHT_NEW,
  ...LEVEL_KEYS,
  ...LEVEL_BG_KEYS,
  HIGHLIGHT_KNOWN,
  HIGHLIGHT_ACTIVE,
] as const;

export function getInactiveHighlightKeys(posActive: boolean): readonly string[] {
  return posActive ? [...LEVEL_KEYS, HIGHLIGHT_KNOWN] : LEVEL_BG_KEYS;
}

const CJK_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_GLOBAL_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
const LETTER_GLOBAL_RE = /\p{L}/gu;
const NON_CJK_WORD_RE = /[\p{Script=Latin}\p{Script=Cyrillic}][\p{Script=Latin}\p{Script=Cyrillic}'’\-]*/gu;

export const IGNORED_UNSEEN_PROPER_NOUNS = new Set<string>([
  'lectio', 'symbiote', 'supermemo', 'anki', 'notion', 'obsidian', 'logseq', 'remnote',
  'lingq', 'fsrs', 'rwkv', 'markdown', 'vault', 'nyu', 't3', 'macos', 'ios',
  'pdf', 'html', 'css', 'api', 'cli', 'url', 'ui', 'ux',
]);

export function isIgnoredUnseenProperNoun(term: string): boolean {
  const norm = term.trim().toLowerCase();
  if (!norm) return false;
  if (IGNORED_UNSEEN_PROPER_NOUNS.has(norm)) return true;
  const stem = norm.replace(/-\d+(?:\.\d+)*$/, '');
  return stem !== norm && IGNORED_UNSEEN_PROPER_NOUNS.has(stem);
}

export function isPredominantlyCjk(text: string): boolean {
  const totalLetters = (text.match(LETTER_GLOBAL_RE) ?? []).length;
  if (totalLetters === 0) return false;
  const cjkChars = (text.match(CJK_GLOBAL_RE) ?? []).length;
  if (cjkChars === 0) return false;
  if (cjkChars / totalLetters > 0.5) return true;
  const nonCjkWords = (text.match(NON_CJK_WORD_RE) ?? []).length;
  return cjkChars / totalLetters >= 0.4 && cjkChars > nonCjkWords * 2;
}

export function isCapitalizedOrCodeIdentifier(rawToken: string): boolean {
  const trimmed = rawToken.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^[A-Z]/.test(trimmed) || /[a-z][A-Z]/.test(trimmed) || /[_\d]/.test(trimmed);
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
  return containerIsCjk && isCapitalizedOrCodeIdentifier(rawMatch);
}

export function buildTermRegex(list: readonly string[]): RegExp | null {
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
  if (cjk.length > 0) parts.push(`(?:${cjk.join('|')})`);
  return parts.length > 0 ? new RegExp(parts.join('|'), 'giu') : null;
}

export interface HighlightBucketDef {
  key: string;
  re: RegExp | null;
}

export function buildHighlightBucketDefs(
  words: readonly VocabWord[],
  unseenWords: readonly string[],
  activeWord: string | null,
  showOverlay: boolean,
  posActive: boolean,
): {
  bucketDefs: HighlightBucketDef[];
  trackedNormSet: Set<string>;
  hasAny: boolean;
} {
  const levelTerms: [string[], string[], string[], string[]] = [[], [], [], []];
  const knownTerms: string[] = [];
  const trackedNormSet = new Set<string>();

  for (const w of words) {
    const term = (w.normalized || w.lemma).trim();
    if (!term || !/\p{L}/u.test(term)) continue;
    trackedNormSet.add(term.toLowerCase());
    if (w.lemma.trim()) trackedNormSet.add(w.lemma.trim().toLowerCase());
    if (w.status === 'learning' || w.status === 'new') {
      const lv = w.level ?? 1;
      const idx = lv <= 1 ? 0 : lv === 2 ? 1 : lv === 3 ? 2 : 3;
      levelTerms[idx].push(term);
    } else if (w.status === 'known' && showOverlay && !posActive) {
      knownTerms.push(term);
    }
  }

  const newTerms = showOverlay
    ? unseenWords.filter((term) => {
        const norm = term.trim().toLowerCase();
        return Boolean(norm) && !trackedNormSet.has(norm) && !isIgnoredUnseenProperNoun(norm);
      })
    : [];
  const activeTerms = activeWord?.trim() ? [activeWord.trim()] : [];
  const hasAny =
    levelTerms.some((terms) => terms.length > 0) ||
    knownTerms.length > 0 ||
    newTerms.length > 0 ||
    activeTerms.length > 0;

  const lvKeys = posActive ? LEVEL_BG_KEYS : LEVEL_KEYS;
  const bucketDefs: HighlightBucketDef[] = [
    { key: HIGHLIGHT_NEW, re: buildTermRegex(newTerms) },
    { key: HIGHLIGHT_KNOWN, re: buildTermRegex(knownTerms) },
    { key: lvKeys[3], re: buildTermRegex(levelTerms[3]) },
    { key: lvKeys[2], re: buildTermRegex(levelTerms[2]) },
    { key: lvKeys[1], re: buildTermRegex(levelTerms[1]) },
    { key: lvKeys[0], re: buildTermRegex(levelTerms[0]) },
    { key: HIGHLIGHT_ACTIVE, re: buildTermRegex(activeTerms) },
  ];

  return { bucketDefs, trackedNormSet, hasAny };
}

export function findWordRangeInProse(
  prose: HTMLElement | null,
  word: string,
  preferredBlockUid?: string | null,
): { range: Range; blockUid: string | null; blockEl: HTMLElement | null } | null {
  if (!prose || !word.trim()) return null;
  const re = buildTermRegex([word.trim()]);
  if (!re) return null;

  const matchInElement = (el: HTMLElement, isBlock: boolean) => {
    if (isBlock && el.classList.contains('is-editing')) return null;
    const { text, segments } = collectContainerTextMap(el);
    if (!text.trim()) return null;
    re.lastIndex = 0;
    const match = re.exec(text);
    if (!match) return null;
    const range = rangeFromTextOffsets(segments, match.index, match.index + match[0].length);
    if (!range) return null;
    return {
      range,
      blockUid: isBlock ? (el.dataset.blockUid ?? null) : null,
      blockEl: isBlock ? el : null,
    };
  };

  if (preferredBlockUid) {
    const preferredEl = prose.querySelector<HTMLElement>(
      `.blk[data-block-uid="${CSS.escape(preferredBlockUid)}"]`,
    );
    const hit = preferredEl ? matchInElement(preferredEl, true) : null;
    if (hit) return hit;
  }
  const blocks = prose.querySelectorAll<HTMLElement>('.blk');
  if (blocks.length > 0) {
    for (const blk of blocks) {
      const hit = matchInElement(blk, true);
      if (hit) return hit;
    }
    return null;
  }
  return matchInElement(prose, false);
}

export const VIEWPORT_SCOPE_THRESHOLD = 80;
const VIEWPORT_BUFFER_SCREENS = 1.5;

export function getScrollViewportBounds(scrollRoot: HTMLElement | null): {
  top: number;
  bottom: number;
} {
  if (scrollRoot) {
    const r = scrollRoot.getBoundingClientRect();
    const buffer = Math.round(Math.max(r.height, 300) * VIEWPORT_BUFFER_SCREENS);
    return { top: r.top - buffer, bottom: r.bottom + buffer };
  }
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const buffer = Math.round(vh * VIEWPORT_BUFFER_SCREENS);
  return { top: -buffer, bottom: vh + buffer };
}

export function findVisibleBlocksInRange(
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
    if (blocks[mid]!.getBoundingClientRect().bottom >= viewTop) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const out: HTMLElement[] = [];
  for (let i = first; i < n; i++) {
    const blk = blocks[i]!;
    if (blk.getBoundingClientRect().top > viewBottom) break;
    out.push(blk);
  }
  return out;
}
