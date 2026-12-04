/**
 * Symbiote Single Source of Truth — DOM Text Map, Custom Highlights & Sentence Extraction
 *
 * Shared across `features/reading` (vocab & POS CSS Custom Highlights) and
 * `features/editor` (BlockCanvas click/hover sentence extraction) to avoid
 * cross-feature dependency cycles and duplicated TreeWalker logic.
 */
import { findSentence, normalizeWord, sentenceAt } from '../../shared/vocab.ts';

export interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

export const DEFAULT_PROSE_SKIP_SELECTOR =
  'script, style, pre, code, [contenteditable="true"], .blk-gutter, .blk-sec-num';

export const SENTENCE_SKIP_SELECTOR = 'script, style, .blk-gutter, .blk-sec-num';

export function supportsCustomHighlights(): boolean {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return false;
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return Boolean(registry && typeof Highlight !== 'undefined');
}

export function collectContainerTextMap(
  root: HTMLElement,
  skipSelector = DEFAULT_PROSE_SKIP_SELECTOR,
): { text: string; segments: TextSegment[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (skipSelector && parent.closest(skipSelector)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const segments: TextSegment[] = [];
  let text = '';
  let node = walker.nextNode();
  while (node) {
    const txtNode = node as Text;
    const chunk = txtNode.nodeValue ?? '';
    if (chunk.length > 0) {
      const start = text.length;
      text += chunk;
      segments.push({ node: txtNode, start, end: text.length });
    }
    node = walker.nextNode();
  }
  return { text, segments };
}

export function rangeFromTextOffsets(
  segments: TextSegment[],
  matchStart: number,
  matchEnd: number,
): Range | null {
  if (segments.length === 0 || matchEnd <= matchStart) return null;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;

  for (const seg of segments) {
    if (!startNode && matchStart >= seg.start && matchStart < seg.end) {
      startNode = seg.node;
      startOffset = matchStart - seg.start;
    }
    if (matchEnd > seg.start && matchEnd <= seg.end) {
      endNode = seg.node;
      endOffset = matchEnd - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

/** 从当前被点击/划选的 DOM 块与 Range 精确提取所在句，避免重复词或同名标题误命中全文首句。 */
export function extractSentenceFromBlockRange(
  blockEl: HTMLElement | null,
  range: Range,
  fallbackWord?: string,
): string | null {
  if (!blockEl) return null;
  const { text, segments } = collectContainerTextMap(blockEl, SENTENCE_SKIP_SELECTOR);
  if (!text.trim() || segments.length === 0) return null;

  let startOffset = -1;
  let endOffset = -1;
  for (const seg of segments) {
    if (startOffset === -1) {
      if (seg.node === range.startContainer) {
        startOffset = seg.start + Math.min(range.startOffset, seg.end - seg.start);
      } else if (range.intersectsNode(seg.node)) {
        startOffset = seg.start;
      }
    }
    if (seg.node === range.endContainer) {
      endOffset = seg.start + Math.min(range.endOffset, seg.end - seg.start);
      break;
    }
    if (range.intersectsNode(seg.node)) {
      endOffset = seg.end;
    }
  }
  if (startOffset >= 0 && endOffset > startOffset) {
    return sentenceAt(text, startOffset, endOffset);
  }
  return fallbackWord ? findSentence(text, normalizeWord(fallbackWord)) : null;
}
