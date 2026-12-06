/**
 * Lectio Wave H3.5 / R2 — Pure Isomorphic Block Reference, Live Embed,
 * Dual-State Reference Filtering & Namespace Display Helpers.
 *
 * @experimental Wave H3.5/R2 (Kill Date: 2027-01-03)
 */

import type { BlockRefType, NamespaceDisplayMode } from './types/media.ts';

export const BLOCK_REFS_KILL_DATE = '2027-01-03';
export const MAX_EMBED_DEPTH = 6;

export interface ParsedBlockRefToken {
  targetId: string;
  refType: BlockRefType;
  raw: string;
  index: number;
  length: number;
}

export interface BlockRefTriggerMatch {
  query: string;
  triggerIndex: number;
}

export interface EmbedCycleResult {
  cyclic: boolean;
  chain: string[];
  reason: 'ok' | 'cycle' | 'max_depth';
}

export interface FsrsRetentionCardInput {
  fsrs_retrievability?: number | null;
  rwkv_recall?: number | null;
  stability?: number | null;
  last_review_at?: number | null;
}

const EMBED_RE = /\{\{(?:\[\[embed\]\]|embed)\s*:\s*\(\(([a-zA-Z0-9_-]{3,80})\)\)\}\}/gi;
const REF_RE = /\(\(([a-zA-Z0-9_-]{3,80})\)\)/g;
const BLOCK_REF_TRIGGER_RE = /\(\(([^()\n]{0,64})$/;
const INLINE_TAG_RE = /(?:^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fff/-]{1,48})/g;
const WIKI_LINK_TOKEN_RE = /\[\[([^\[\]\n]{1,120})\]\]/g;
const NAMESPACE_TOKEN_RE = /(?:^|[\s([「])([a-zA-Z0-9_\u4e00-\u9fff-]+(?:\/[a-zA-Z0-9_\u4e00-\u9fff-]+){1,5})(?=$|[\s)\],.;:!?」])/g;

/**
 * Parse both `{{[[embed]]: ((uid))}}` / `{{embed: ((uid))}}` and standalone `((uid))`
 * tokens from block text in source order, without double-counting the inner `((uid))`
 * inside an embed token.
 */
export function parseBlockRefs(text: string): ParsedBlockRefToken[] {
  if (!text) return [];
  const tokens: ParsedBlockRefToken[] = [];
  const coveredRanges: Array<[number, number]> = [];

  EMBED_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EMBED_RE.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    coveredRanges.push([start, end]);
    tokens.push({
      targetId: m[1]!,
      refType: 'embed',
      raw: m[0],
      index: start,
      length: m[0].length,
    });
  }

  REF_RE.lastIndex = 0;
  while ((m = REF_RE.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const insideEmbed = coveredRanges.some(([s, e]) => start >= s && end <= e);
    if (insideEmbed) continue;
    tokens.push({
      targetId: m[1]!,
      refType: 'ref',
      raw: m[0],
      index: start,
      length: m[0].length,
    });
  }

  tokens.sort((a, b) => a.index - b.index);
  return tokens;
}

/**
 * Detect edit-time `((` block reference autocomplete trigger immediately before caret.
 */
export function detectBlockRefTrigger(beforeCaret: string): BlockRefTriggerMatch | null {
  if (!beforeCaret) return null;
  const match = BLOCK_REF_TRIGGER_RE.exec(beforeCaret);
  if (!match) return null;
  return {
    query: match[1] ?? '',
    triggerIndex: match.index,
  };
}

/**
 * Fail-closed cycle detection for block embeds (`{{[[embed]]: ((uid))}}`).
 * Traverses outgoing embed edges from `targetId` and fails closed if `sourceId`
 * is reachable, if any cycle is encountered, or if depth exceeds `maxDepth`.
 */
export function detectEmbedCycle(
  sourceId: string,
  targetId: string,
  getOutgoingEmbeds: (blockId: string) => readonly string[],
  maxDepth = MAX_EMBED_DEPTH,
): EmbedCycleResult {
  const src = sourceId.trim();
  const dst = targetId.trim();
  if (!src || !dst) {
    return { cyclic: true, chain: [src, dst].filter(Boolean), reason: 'cycle' };
  }
  if (src === dst) {
    return { cyclic: true, chain: [src, dst], reason: 'cycle' };
  }

  const stack: Array<{ id: string; path: string[] }> = [{ id: dst, path: [src, dst] }];
  const expanded = new Set<string>();

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.path.length - 1 > maxDepth) {
      return { cyclic: true, chain: current.path, reason: 'max_depth' };
    }
    const nextTargets = getOutgoingEmbeds(current.id);
    for (const nextId of nextTargets) {
      if (nextId === src || current.path.includes(nextId)) {
        return { cyclic: true, chain: [...current.path, nextId], reason: 'cycle' };
      }
      if (!expanded.has(nextId)) {
        expanded.add(nextId);
        stack.push({ id: nextId, path: [...current.path, nextId] });
      }
    }
  }

  return { cyclic: false, chain: [src, dst], reason: 'ok' };
}

/**
 * Extract `#tag` and `[[WikiLink]]` filter facets from block text.
 */
export function extractBlockFilterTags(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  INLINE_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_TAG_RE.exec(text)) !== null) {
    const tag = m[1]!.trim();
    const key = tag.toLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      out.push(`#${tag}`);
    }
  }

  WIKI_LINK_TOKEN_RE.lastIndex = 0;
  while ((m = WIKI_LINK_TOKEN_RE.exec(text)) !== null) {
    const page = m[1]!.trim();
    const key = `wiki:${page.toLowerCase()}`;
    if (page && !seen.has(key)) {
      seen.add(key);
      out.push(page);
    }
  }
  return out;
}

/**
 * Dual-state reference filter (Click = Include, Shift+Click = Exclude).
 * An item matches iff ALL include terms match and ZERO exclude terms match.
 */
export function filterReferencesDualState<
  T extends { text: string; doc_title?: string; tags?: readonly string[] },
>(
  items: readonly T[],
  includeTerms: readonly string[],
  excludeTerms: readonly string[],
): T[] {
  const inc = includeTerms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const exc = excludeTerms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (inc.length === 0 && exc.length === 0) return [...items];

  const matchesTerm = (item: T, term: string): boolean => {
    const normalized = term.startsWith('#') ? term.slice(1) : term;
    if (item.tags && item.tags.some((t) => t.toLowerCase() === term || t.toLowerCase().replace(/^#/, '') === normalized)) {
      return true;
    }
    const haystack = `${item.doc_title ?? ''} ${item.text}`.toLowerCase();
    return haystack.includes(term) || (normalized.length > 0 && haystack.includes(normalized));
  };

  return items.filter((item) => {
    for (const term of inc) {
      if (!matchesTerm(item, term)) return false;
    }
    for (const term of exc) {
      if (matchesTerm(item, term)) return false;
    }
    return true;
  });
}

/**
 * Compute mean FSRS memory retention percentage (0..100) for a set of cards.
 * Uses `fsrs_retrievability`, falling back to `rwkv_recall` or FSRS-5 power-law
 * decay `R(t, S) = (1 + (19/81) * t / S)^(-0.5)` when `stability` & `last_review_at` exist.
 */
export function computeFsrsRetentionPct(
  cards: readonly FsrsRetentionCardInput[],
  nowMs = Date.now(),
): number | null {
  if (cards.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const c of cards) {
    let r: number | null = null;
    if (typeof c.fsrs_retrievability === 'number' && Number.isFinite(c.fsrs_retrievability)) {
      r = c.fsrs_retrievability;
    } else if (typeof c.rwkv_recall === 'number' && Number.isFinite(c.rwkv_recall)) {
      r = c.rwkv_recall;
    } else if (
      typeof c.stability === 'number' &&
      Number.isFinite(c.stability) &&
      c.stability > 0 &&
      typeof c.last_review_at === 'number' &&
      Number.isFinite(c.last_review_at) &&
      c.last_review_at > 0
    ) {
      const elapsedDays = Math.max(0, (nowMs - c.last_review_at) / 86_400_000);
      r = Math.pow(1 + (19 / 81) * (elapsedDays / c.stability), -0.5);
    }
    if (r !== null) {
      sum += Math.max(0, Math.min(1, r));
      count += 1;
    }
  }
  if (count === 0) return null;
  return Math.round((sum / count) * 100);
}

/**
 * Cycle Roam-style namespace path display (`Ctrl+C Ctrl+L`):
 *   - `'full'`    -> `a/b/c`
 *   - `'leaf'`    -> `c`
 *   - `'compact'` -> `a/…/c`
 */
export function nextNamespaceDisplayMode(mode: NamespaceDisplayMode): NamespaceDisplayMode {
  if (mode === 'full') return 'leaf';
  if (mode === 'leaf') return 'compact';
  return 'full';
}

export function formatNamespacePath(pathText: string, mode: NamespaceDisplayMode): string {
  const parts = pathText.split('/').filter(Boolean);
  if (parts.length < 2 || mode === 'full') return pathText;
  if (mode === 'leaf') return parts[parts.length - 1]!;
  if (parts.length === 2) return `${parts[0]!.slice(0, 1)}/${parts[1]!}`;
  return `${parts[0]!.slice(0, 1)}/…/${parts[parts.length - 1]!}`;
}

/**
 * Format any `a/b/c` namespace tokens within a line of text according to `mode`.
 */
export function formatTextNamespaces(text: string, mode: NamespaceDisplayMode): string {
  if (!text || mode === 'full' || !text.includes('/')) return text;
  NAMESPACE_TOKEN_RE.lastIndex = 0;
  return text.replace(NAMESPACE_TOKEN_RE, (full, nsPath: string) => {
    const formatted = formatNamespacePath(nsPath, mode);
    return full.slice(0, full.length - nsPath.length) + formatted;
  });
}
