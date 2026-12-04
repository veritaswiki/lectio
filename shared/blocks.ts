import type { DocBlock } from './types.ts';

export type { DocBlock };

/**
 * 正文段落切分与纯文本编辑操作（前后端单一真源）。
 *
 * 正文的真源是纯 Markdown 文本，连续两个及以上换行视为分节。
 * 前后端必须完全一致，确保编辑器操作与服务端段落身份对齐（reconcileBlocks）看到相同的块序列。
 */
export function splitBody(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((b) => b.replace(/\s+$/, ''))
    .filter((b) => b.trim().length > 0);
}

export function joinBody(blocks: string[]): string {
  return blocks.join('\n\n');
}

export const joinBlocks = joinBody;

/** 改某一段；清空即删除该段 */
export function setBlock(blocks: string[], index: number, text: string): string[] {
  if (index < 0 || index >= blocks.length) return blocks;
  const next = [...blocks];
  const cleaned = text.replace(/\s+$/, '');
  if (cleaned.trim().length === 0) next.splice(index, 1);
  else next[index] = cleaned;
  return next;
}

/** 在 offset 处把一段拆成两段（Enter） */
export function splitBlockAt(blocks: string[], index: number, offset: number): { blocks: string[]; caret: number } {
  if (index < 0 || index >= blocks.length) return { blocks, caret: index };
  const src = blocks[index];
  const at = Math.max(0, Math.min(src.length, offset));
  const head = src.slice(0, at).replace(/\s+$/, '');
  const tail = src.slice(at).replace(/^\s+/, '');
  const next = [...blocks];
  // 前半段为空时不要留一个空段，直接整段给后半段
  if (head.trim().length === 0) {
    next[index] = tail;
    return { blocks: next, caret: 0 };
  }
  next.splice(index, 1, head, tail);
  return { blocks: next, caret: index + 1 };
}

/** 在段首按 Backspace：把自己并回上一段 */
export function mergeWithPrevious(blocks: string[], index: number): { blocks: string[]; caret: number } {
  if (index <= 0 || index >= blocks.length) return { blocks, caret: 0 };
  const prev = blocks[index - 1];
  const cur = blocks[index];
  const caret = prev.length + 1;
  const next = [...blocks];
  next.splice(index - 1, 2, `${prev}\n${cur}`);
  return { blocks: next, caret };
}

/** 在段尾按 Delete：把下一段并上来 */
export function mergeWithNext(blocks: string[], index: number): { blocks: string[]; caret: number } {
  if (index < 0 || index >= blocks.length - 1) return { blocks, caret: 0 };
  const cur = blocks[index];
  const caret = cur.length;
  const next = [...blocks];
  next.splice(index, 2, `${cur}\n${blocks[index + 1]}`);
  return { blocks: next, caret };
}

/** 在某段之后插入一个空段，并把光标放进去 */
export function insertAfter(blocks: string[], index: number, text = ''): { blocks: string[]; caret: number } {
  const next = [...blocks];
  next.splice(index + 1, 0, text);
  return { blocks: next, caret: index + 1 };
}

/** 移动一段到新位置 */
export function moveBlockTo(blocks: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= blocks.length || to >= blocks.length) return blocks;
  const next = [...blocks];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** 光标的字符偏移裁剪 */
export function caretOffset(value: string, selectionStart: number | null): number {
  if (selectionStart === null || !Number.isFinite(selectionStart)) return value.length;
  return Math.max(0, Math.min(value.length, selectionStart));
}

/** 光标是否在段首 */
export function atBlockStart(value: string, selectionStart: number | null, selectionEnd: number | null): boolean {
  return selectionStart === 0 && (selectionEnd ?? 0) === 0;
}

/** 光标是否在段尾 */
export function atBlockEnd(value: string, selectionStart: number | null, selectionEnd: number | null): boolean {
  return selectionStart === value.length && (selectionEnd ?? 0) === value.length;
}
