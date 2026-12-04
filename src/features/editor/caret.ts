export const CARET_MARKER = '\uFEFF';

type CaretDoc = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
};

export function caretFromPoint(x: number, y: number, within?: HTMLElement | null): Range | null {
  const doc = document as CaretDoc;
  let range: Range | null = null;
  if (typeof doc.caretRangeFromPoint === 'function') {
    range = doc.caretRangeFromPoint(x, y);
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
    }
  }
  if (!range) return null;
  if (within && !within.contains(range.startContainer)) return null;
  return range;
}

export function closestBlock(node: Node | null): HTMLElement | null {
  if (!node) return null;
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
  return el?.closest<HTMLElement>('.blk') ?? null;
}

const EURO_CHAR_RE = /[\p{Script=Latin}\p{Script=Cyrillic}'’\-]/u;
const WORD_CHAR_RE = /[\p{L}\p{N}'’-]/u;
const CJK_CHAR_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const KANA_CHAR_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HANGUL_CHAR_RE = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;

type SegmenterCtor = new (
  locale: string,
  options: { granularity: 'word' },
) => {
  segment(input: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }>;
};

const caretSegmenters = new Map<string, InstanceType<SegmenterCtor>>();

function getCaretSegmenter(lang: string): InstanceType<SegmenterCtor> | null {
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (typeof Ctor !== 'function') return null;
  let seg = caretSegmenters.get(lang);
  if (!seg) {
    seg = new Ctor(lang, { granularity: 'word' });
    caretSegmenters.set(lang, seg);
  }
  return seg;
}

/** Extract word + bounding Range around caret position inside text node */
export function wordAtRange(range: Range): { text: string; range: Range } | null {
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const content = node.textContent ?? '';
  if (!content) return null;
  const offset = Math.max(0, Math.min(range.startOffset, content.length));

  const chAt = offset < content.length ? content[offset]! : '';
  const chPrev = offset > 0 ? content[offset - 1]! : '';
  const isCjkHit = CJK_CHAR_RE.test(chAt) || (!EURO_CHAR_RE.test(chAt) && CJK_CHAR_RE.test(chPrev));

  if (isCjkHit) {
    const lang = KANA_CHAR_RE.test(content) ? 'ja' : HANGUL_CHAR_RE.test(content) ? 'ko' : 'zh';
    const seg = getCaretSegmenter(lang);
    const targetIdx = CJK_CHAR_RE.test(chAt) ? offset : Math.max(0, offset - 1);
    if (seg) {
      for (const part of seg.segment(content)) {
        const pStart = part.index;
        const pEnd = pStart + part.segment.length;
        if (targetIdx >= pStart && targetIdx < pEnd) {
          if (!part.isWordLike) return null;
          const trimmed = part.segment.trim();
          if (!trimmed) return null;
          const around = document.createRange();
          around.setStart(node, pStart);
          around.setEnd(node, pEnd);
          return { text: trimmed, range: around };
        }
      }
    }
    const around = document.createRange();
    around.setStart(node, targetIdx);
    around.setEnd(node, Math.min(content.length, targetIdx + 1));
    return { text: content.slice(targetIdx, targetIdx + 1), range: around };
  }

  let start = offset;
  let end = offset;
  const charRe =
    (chAt && EURO_CHAR_RE.test(chAt)) || (chPrev && EURO_CHAR_RE.test(chPrev))
      ? EURO_CHAR_RE
      : WORD_CHAR_RE;

  while (start > 0 && charRe.test(content[start - 1]!)) start--;
  while (end < content.length && charRe.test(content[end]!)) end++;

  const rawSlice = content.slice(start, end);
  const leadTrim = rawSlice.match(/^['’\-]+/)?.[0].length ?? 0;
  const trailTrim = rawSlice.match(/['’\-]+$/)?.[0].length ?? 0;
  const cleanStart = start + leadTrim;
  const cleanEnd = Math.max(cleanStart, end - trailTrim);
  const text = content.slice(cleanStart, cleanEnd);
  if (text.length === 0 || /^\d+$/.test(text) || !/\p{L}/u.test(text)) return null;
  const around = document.createRange();
  around.setStart(node, cleanStart);
  around.setEnd(node, cleanEnd);
  return { text, range: around };
}

export function placeCaretAtEdge(root: HTMLElement, edge: 'start' | 'end'): void {
  const range = document.createRange();
  const body =
    root.querySelector<HTMLElement>('.blk-callout-body, .blk-todo-text') ?? root;
  range.selectNodeContents(body);
  range.collapse(edge === 'start');
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

export function isCaretAtBlockStart(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!range.collapsed || !root.contains(range.startContainer)) return false;
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().replace(/\u200b/g, '').length === 0;
}

export function isCaretAtBlockEnd(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!range.collapsed || !root.contains(range.endContainer)) return false;
  const after = range.cloneRange();
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);
  return after.toString().replace(/\u200b/g, '').length === 0;
}

export function caretTextBefore(root: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return '';
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return '';
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().replace(/\u200b/g, '');
}

export function getCaretRect(root: HTMLElement): DOMRect {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const r = sel.getRangeAt(0).getBoundingClientRect();
    if (r.width > 0 || r.height > 0 || (r.left > 0 && r.top > 0)) return r;
  }
  return root.getBoundingClientRect();
}

export function measureMarkdownCaretOffset(
  root: HTMLElement,
  rawValue: string,
  serialize: (root: HTMLElement) => string,
): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return rawValue.length;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(false);
  const marker = document.createElement('span');
  marker.textContent = CARET_MARKER;
  range.insertNode(marker);
  const serialized = serialize(root);
  const idx = serialized.indexOf(CARET_MARKER);
  marker.remove();
  return idx >= 0 ? idx : serialized.length;
}
