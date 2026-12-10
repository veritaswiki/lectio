import { normalizeClozeSyntax, segmentClozeTemplate } from '../../../shared/parser.ts';

export type ComposerMode = 'cloze' | 'qa';
export type CardSubmitPayload = { kind: ComposerMode; front: string; back?: string };
export type PreviewSegment = { text: string; kind: 'plain' | 'blank' | 'answer' | 'other'; hint?: string };
export type SelectionTransform = { nextText: string; clozeIndex?: number; selectionStart?: number; selectionEnd?: number };
export type CardSubmissionInput = { mode: ComposerMode; clozeText: string; clozeCount: number; qaFront: string; qaBack: string };

function clampSelectionRange(len: number, rawStart: number, rawEnd: number): [number, number] {
  const s = Number.isFinite(rawStart) ? Math.max(0, Math.min(len, Math.trunc(rawStart))) : 0;
  const e = Number.isFinite(rawEnd) ? Math.max(0, Math.min(len, Math.trunc(rawEnd))) : 0;
  return s <= e ? [s, e] : [e, s];
}

export function buildClozePreviewSegments(rawTemplate: string, targetIdx: number, reveal: boolean): PreviewSegment[] {
  return segmentClozeTemplate(rawTemplate, targetIdx).map((seg): PreviewSegment => {
    if (seg.type === 'text') return { text: seg.text, kind: 'plain' };
    const ans = seg.answer.trim();
    const hint = seg.hint ?? undefined;
    if (!seg.isTarget) return { text: ans, kind: 'other' };
    return { text: reveal ? ans : hint ? `[${hint}]` : '[…]', kind: reveal ? 'answer' : 'blank', hint };
  });
}

export function extractOverlapCandidateItems(clozeText: string): string[] {
  const plain = clozeText.replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, '$1').trim();
  if (!plain) return [];
  const byLine = plain.split(/\r?\n/).map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '').trim()).filter(Boolean);
  if (byLine.length >= 2) return byLine;
  return plain.split(/[、，,;；]+/).map((item) => item.trim()).filter((item) => item.length >= 2);
}

export function wrapClozeSelection(
  text: string,
  rawStart: number,
  rawEnd: number,
  maxClozeIndex: number,
  sameIndex: boolean,
): SelectionTransform | null {
  const [start, end] = clampSelectionRange(text.length, rawStart, rawEnd);
  const selected = text.slice(start, end).trim();
  if (!selected) return null;
  const safeMax = Number.isFinite(maxClozeIndex) ? Math.max(0, Math.trunc(maxClozeIndex)) : 0;
  const clozeIndex = sameIndex ? Math.max(1, safeMax) : safeMax + 1;
  const wrapped = `{{c${clozeIndex}::${selected}}}`;
  const caret = start + wrapped.length;
  return { nextText: `${text.slice(0, start)}${wrapped}${text.slice(end)}`, clozeIndex, selectionStart: caret, selectionEnd: caret };
}

export function addHintToClozeSelection(
  text: string,
  rawStart: number,
  rawEnd: number,
  maxClozeIndex: number,
): SelectionTransform | null {
  const [start, end] = clampSelectionRange(text.length, rawStart, rawEnd);
  const selected = text.slice(start, end).trim();
  if (!selected) {
    const normalized = normalizeClozeSyntax(text);
    const replaced = normalized.replace(/\{\{c(\d+)::([^}:]+)\}\}(?![\s\S]*\{\{c\d+::)/, '{{c$1::$2::提示}}');
    return replaced !== normalized ? { nextText: replaced } : null;
  }
  const safeMax = Number.isFinite(maxClozeIndex) ? Math.max(0, Math.trunc(maxClozeIndex)) : 0;
  const clozeIndex = safeMax + 1;
  const wrapped = `{{c${clozeIndex}::${selected}::提示}}`;
  return {
    nextText: `${text.slice(0, start)}${wrapped}${text.slice(end)}`,
    clozeIndex,
    selectionStart: start + wrapped.length - 4,
    selectionEnd: start + wrapped.length - 2,
  };
}

export function buildOverlappingClozeText(items: readonly string[]): string | null {
  if (items.length < 2) return null;
  return items.slice(0, 6).map((item, i) => `${i + 1}. {{c${i + 1}::${item}}}`).join('\n');
}

export function canSubmitCard(input: CardSubmissionInput): boolean {
  return input.mode === 'cloze'
    ? input.clozeCount > 0 && input.clozeText.trim().length > 0
    : input.qaFront.trim().length > 0 && input.qaBack.trim().length > 0;
}

export function buildCardSubmitPayload(input: CardSubmissionInput): CardSubmitPayload | null {
  if (!canSubmitCard(input)) return null;
  return input.mode === 'cloze'
    ? { kind: 'cloze', front: normalizeClozeSyntax(input.clozeText.trim()) }
    : { kind: 'qa', front: input.qaFront.trim(), back: input.qaBack.trim() };
}
