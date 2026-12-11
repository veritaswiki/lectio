import type { VocabWord } from '../../../shared/types.ts';
import { isStopword, normalizeWord } from '../../../shared/vocab.ts';

export interface OrderedVocabWord {
  normalized: string;
  raw: string;
}

export function buildOrderedVocabWords(
  tokens: ReadonlyArray<{ normalized: string; raw: string }>,
  vocabStatusByNorm: ReadonlyMap<string, VocabWord['status']>,
): OrderedVocabWord[] {
  const seen = new Set<string>();
  const out: OrderedVocabWord[] = [];
  for (const tok of tokens) {
    if (!/\p{L}/u.test(tok.normalized)) continue;
    const explicit = vocabStatusByNorm.get(tok.normalized);
    if (!explicit && isStopword(tok.normalized)) continue;
    if (seen.has(tok.normalized)) continue;
    seen.add(tok.normalized);
    out.push({ normalized: tok.normalized, raw: tok.raw });
  }
  return out;
}

export function filterStudyWords(
  orderedAllWords: readonly OrderedVocabWord[],
  vocabStatusByNorm: ReadonlyMap<string, VocabWord['status']>,
  excludeLearning: boolean,
  shouldSkipUnseen: (item: OrderedVocabWord) => boolean,
): string[] {
  const out: string[] = [];
  for (const item of orderedAllWords) {
    const st = vocabStatusByNorm.get(item.normalized);
    if (st === 'known' || st === 'ignored' || (excludeLearning && st === 'learning')) continue;
    if (!st && shouldSkipUnseen(item)) continue;
    out.push(item.raw);
  }
  return out;
}

export function isWordInteractive(
  word: string,
  vocabStatusByNorm: ReadonlyMap<string, VocabWord['status']>,
  unseenNormSet: ReadonlySet<string>,
): boolean {
  const norm = normalizeWord(word);
  if (!norm) return false;
  const status = vocabStatusByNorm.get(norm);
  if (status === 'learning' || status === 'new') return true;
  if (status === 'known' || status === 'ignored') return false;
  return unseenNormSet.has(norm);
}

export function pickNextStudyWord(params: {
  orderedAllWords: readonly OrderedVocabWord[];
  orderedStudyWords: readonly string[];
  fallbackStudyList: readonly string[];
  currentWord: string | null;
  delta: -1 | 1;
  pendingStatus?: VocabWord['status'];
}): string | null {
  const { orderedAllWords, orderedStudyWords, fallbackStudyList, currentWord, delta, pendingStatus } = params;
  const studyNormSet = new Set(orderedStudyWords.map((w) => normalizeWord(w)).filter(Boolean));
  const curNorm = currentWord ? normalizeWord(currentWord) : '';

  if (pendingStatus && curNorm) {
    if (pendingStatus === 'known' || pendingStatus === 'ignored') {
      studyNormSet.delete(curNorm);
    } else {
      studyNormSet.add(curNorm);
    }
  }

  if (studyNormSet.size === 0) return null;

  let anchorAllIdx = curNorm
    ? orderedAllWords.findIndex((item) => item.normalized === curNorm)
    : -1;
  if (anchorAllIdx < 0 && curNorm.includes(' ')) {
    const firstTok = curNorm.split(' ')[0] ?? '';
    anchorAllIdx = orderedAllWords.findIndex((item) => item.normalized === firstTok);
  }

  const totalAll = orderedAllWords.length;
  if (anchorAllIdx >= 0 && totalAll > 0) {
    for (let step = 1; step <= totalAll; step++) {
      const idx = (((anchorAllIdx + delta * step) % totalAll) + totalAll) % totalAll;
      const cand = orderedAllWords[idx]!;
      if (studyNormSet.has(cand.normalized)) return cand.raw;
    }
  }

  return delta > 0
    ? (fallbackStudyList[0] ?? null)
    : (fallbackStudyList[fallbackStudyList.length - 1] ?? null);
}

export function computeVocabPositionLabel(
  targetWord: string | null | undefined,
  fallbackStudyList: readonly string[],
): string | null {
  if (!targetWord || fallbackStudyList.length === 0) return null;
  const targetNorm = normalizeWord(targetWord);
  if (!targetNorm) return null;
  const idx = fallbackStudyList.findIndex((w) => normalizeWord(w) === targetNorm);
  return idx < 0 ? null : `${idx + 1}/${fallbackStudyList.length}`;
}
