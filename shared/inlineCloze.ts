import { parseClozeCards } from './parser.ts';
import { formatClozeToken } from './syntaxBuilders.ts';

export interface InlineClozeApplyResult {
  updatedText: string;
  clozeToken: string;
  clozeIndex: number;
  alreadyClozed: boolean;
}

export function normalizeClozeFeatureKey(
  clozeIndex: number,
  answer: string,
  occurrence = 0,
): string {
  const base = `c${clozeIndex}:${answer.replace(/\s+/g, ' ').trim().toLowerCase()}`;
  return occurrence === 0 ? base : `${base}#${occurrence}`;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isInsideExistingCloze(text: string, matchStart: number, matchEnd: number): boolean {
  const openIdx = text.lastIndexOf('{{', matchStart);
  if (openIdx < 0) return false;
  const closeBefore = text.indexOf('}}', openIdx);
  return closeBefore >= matchEnd;
}

function findUnclozedOccurrence(text: string, needle: string): number {
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) return -1;
    if (!isInsideExistingCloze(text, idx, idx + needle.length)) {
      return idx;
    }
    from = idx + needle.length;
  }
  return -1;
}

export function applyInlineClozeToText(
  blockText: string,
  selectedText: string,
  hint?: string,
): InlineClozeApplyResult {
  const cleanSelected = selectedText.trim();
  const existing = parseClozeCards(blockText);
  const normSelected = cleanSelected.replace(/\s+/g, ' ').toLowerCase();
  const matchedExisting = existing.find(
    (c) => c.plainAnswer.replace(/\s+/g, ' ').trim().toLowerCase() === normSelected,
  );
  if (matchedExisting) {
    const token = formatClozeToken(cleanSelected, hint, matchedExisting.clozeIndex);
    return {
      updatedText: blockText,
      clozeToken: token,
      clozeIndex: matchedExisting.clozeIndex,
      alreadyClozed: true,
    };
  }

  const maxIndex = existing.reduce((mx, c) => Math.max(mx, c.clozeIndex), 0);
  const nextIndex = maxIndex + 1;
  const clozeToken = formatClozeToken(cleanSelected, hint, nextIndex);

  const exactIdx = findUnclozedOccurrence(blockText, cleanSelected);
  if (exactIdx >= 0) {
    const updatedText =
      blockText.slice(0, exactIdx) +
      clozeToken +
      blockText.slice(exactIdx + cleanSelected.length);
    return {
      updatedText,
      clozeToken,
      clozeIndex: nextIndex,
      alreadyClozed: false,
    };
  }

  const flexPattern = new RegExp(
    cleanSelected
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => escapeRegExp(part))
      .join('\\s+'),
  );
  const flexMatch = flexPattern.exec(blockText);
  if (flexMatch && !isInsideExistingCloze(blockText, flexMatch.index, flexMatch.index + flexMatch[0].length)) {
    const matchedStr = flexMatch[0];
    const token = formatClozeToken(matchedStr, hint, nextIndex);
    const updatedText =
      blockText.slice(0, flexMatch.index) +
      token +
      blockText.slice(flexMatch.index + matchedStr.length);
    return {
      updatedText,
      clozeToken: token,
      clozeIndex: nextIndex,
      alreadyClozed: false,
    };
  }

  const trimmedBlock = blockText.trimEnd();
  const updatedText = trimmedBlock ? `${trimmedBlock}\n\n${clozeToken}` : clozeToken;
  return {
    updatedText,
    clozeToken,
    clozeIndex: nextIndex,
    alreadyClozed: false,
  };
}
