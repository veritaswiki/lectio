import { escapeRegExp } from './constants.ts';
import type { VocabCandidate, VocabLevel, VocabStats, VocabStatus } from './types.ts';

export const LATIN_TOKEN_RE = /[A-Za-z][A-Za-z'’\-]*/g;
const SENTENCE_BREAK_RE = /[.!?。！？\n]/;
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
const CYRILLIC_RE = /[\u0400-\u04ff]/;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const HAN_GLOBAL_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
const LATIN_GLOBAL_RE = /\p{Script=Latin}/gu;
const CJK_OR_KANA_OR_HANGUL_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const EURO_WORD_RE = /^[\p{Script=Latin}\p{Script=Cyrillic}][\p{Script=Latin}\p{Script=Cyrillic}'’\-]*$/u;
const DE_CHAR_RE = /[ßäöüÄÖÜ]/;
const ES_CHAR_RE = /[ñÑ¿¡áíóúÁÍÓÚ]/;
const FR_CHAR_RE = /[çœæÇŒÆêèàùâîôûëïéÉ]/;
const EN_FUNC_RE = /^(the|and|that|this|with|from|have|will|for|are|was|not)$/;
const DE_FUNC_RE = /^(der|das|und|ist|nicht|mit|auf|dem|ein|eine|sich)$/;
const ES_FUNC_RE = /^(el|los|las|del|una|por|esta|como|pero|muy)$/;
const FR_FUNC_RE = /^(le|la|les|des|dans|avec|pour|une|est|sont|nous|vous)$/;
const SELECTION_EDGE_RE = /^['"“”‘’«»「」『』()[\],，、]+|['"“”‘’«»「」『』()[\],，、]+$/g;
const MAX_SEGMENTER_CACHE = 32;

const MARKDOWN_STRIP_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/!\[([^\]]*)\]\([^)]*\)/g, '$1'],
  [/\[([^\]]+)\]\([^)]*\)/g, '$1'],
  [/\{\{(?:c\d+::)?([^:}]+?)(?:::[^}]*)?\}\}/g, '$1'],
  [/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2'],
  [/\[\[([^\]]+)\]\]/g, '$1'],
  [/^[ \t]*>[ \t]*\[![A-Z]+\][ \t]*/gm, ''],
  [/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)/gm, ''],
  [/`([^`\n]+)`/g, '$1'],
  [/\*\*([^*\n]+)\*\*/g, '$1'],
  [/__([^_\n]+)__/g, '$1'],
  [/~~([^~\n]+)~~/g, '$1'],
  [/==([^=\n]+)==/g, '$1'],
  [/(^|[^\p{L}\p{N}*])\*([^*\n]+)\*(?![\p{L}\p{N}*])/gu, '$1$2'],
  [/(^|[^\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, '$1$2'],
];

const STOPWORDS = new Set(
  `
  a about above after again against all am an and any are aren't as at be because been before being below
  between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each
  few for from further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself
  him himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't
  my myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she she'd
  she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's
  these they they'd they'll they're they've this those through to too under until up very was wasn't we we'd we'll
  we're we've were weren't what what's when when's where where's which while who who's whom why why's with won't
  would wouldn't you you'd you'll you're you've your yours yourself yourselves
  also just like make made many much may might must need now one two three first new use used using get got
  le la les de des du un une et est dans pour que qui sur par pas plus avec sont cette aux
  el los las del una por con para como pero sus esta son
  der die das und ist von mit auf für nicht ein eine dem den sich
  です ます から まで する した して いる ある なる こと もの ため これ それ
  `
    .split(/\s+/)
    .filter(Boolean),
);

export function isStopword(normalized: string): boolean {
  return STOPWORDS.has(normalized.toLowerCase());
}

export function stripMarkdownForVocab(markdown: string): string {
  if (!markdown) return '';
  let out = markdown.replace(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_m, inner: string) => inner);
  for (const [re, replacement] of MARKDOWN_STRIP_RULES) {
    out = out.replace(re, replacement);
  }
  return out;
}

export interface TokenSpan {
  raw: string;
  normalized: string;
  start: number;
  end: number;
}

export const VOCAB_STATUS_LABEL: Record<VocabStatus, string> = {
  new: '新词',
  learning: '学习中',
  known: '已认识',
  ignored: '已忽略',
};

export const VOCAB_LEVEL_LABEL: Record<VocabLevel, string> = {
  1: '1 · 新词',
  2: '2 · 有印象',
  3: '3 · 熟悉',
  4: '4 · 快掌握',
  5: '✓ 已认识',
};

const SPEECH_LANG_MAP: Record<string, string> = {
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  fr: 'fr-FR',
  es: 'es-ES',
  de: 'de-DE',
  ru: 'ru-RU',
  zh: 'zh-CN',
};

export function normalizeWord(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ');
}

export function detectLanguage(text: string): string {
  const sample = text.trim();
  if (!sample) return 'en';
  if (KANA_RE.test(sample)) return 'ja';
  if (HANGUL_RE.test(sample)) return 'ko';
  if (CYRILLIC_RE.test(sample)) return 'ru';

  const hanCount = (sample.match(HAN_GLOBAL_RE) ?? []).length;
  const latinCount = (sample.match(LATIN_GLOBAL_RE) ?? []).length;
  if (hanCount > 0 && hanCount >= latinCount * 0.25) return 'zh';
  if (DE_CHAR_RE.test(sample)) return 'de';
  if (ES_CHAR_RE.test(sample)) return 'es';
  if (FR_CHAR_RE.test(sample)) return 'fr';

  const words = sample.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 3 && hanCount === 0 && !words.some((w) => EN_FUNC_RE.test(w))) {
    const countHits = (re: RegExp) => words.filter((w) => re.test(w)).length;
    if (countHits(DE_FUNC_RE) >= 2) return 'de';
    if (countHits(ES_FUNC_RE) >= 2) return 'es';
    if (countHits(FR_FUNC_RE) >= 2) return 'fr';
  }
  return latinCount > 0 && hanCount === 0 ? 'en' : 'zh';
}

export function speechLangTag(lang: string): string {
  const clean = lang.trim();
  if (clean.includes('-')) return clean;
  return SPEECH_LANG_MAP[clean.toLowerCase()] ?? 'en-US';
}

const segmenterCache = new Map<string, Intl.Segmenter>();

function getWordSegmenter(lang: string): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return null;
  const key = lang.trim().toLowerCase() || 'en';
  const cached = segmenterCache.get(key);
  if (cached) return cached;
  if (segmenterCache.size >= MAX_SEGMENTER_CACHE) {
    const oldest = segmenterCache.keys().next().value;
    if (oldest !== undefined) segmenterCache.delete(oldest);
  }
  let seg: Intl.Segmenter;
  try {
    seg = new Intl.Segmenter(key, { granularity: 'word' });
  } catch {
    seg = new Intl.Segmenter('en', { granularity: 'word' });
  }
  segmenterCache.set(key, seg);
  return seg;
}

export function segmentWords(text: string, langHint?: string): TokenSpan[] {
  if (!text) return [];
  const seg = getWordSegmenter(langHint || detectLanguage(text));
  if (!seg) return tokenizeLatin(text);

  const rawSpans: TokenSpan[] = [];
  for (const part of seg.segment(text)) {
    if (!part.isWordLike) continue;
    const normalized = normalizeWord(part.segment);
    if (!normalized || /^\d+$/.test(normalized)) continue;
    const start = part.index;
    const end = start + part.segment.length;
    const prev = rawSpans[rawSpans.length - 1];
    if (
      prev &&
      prev.end + 1 === start &&
      text[prev.end] === '-' &&
      EURO_WORD_RE.test(prev.raw) &&
      EURO_WORD_RE.test(part.segment)
    ) {
      const mergedRaw = text.slice(prev.start, end);
      prev.raw = mergedRaw;
      prev.normalized = normalizeWord(mergedRaw);
      prev.end = end;
      continue;
    }
    rawSpans.push({ raw: part.segment, normalized, start, end });
  }
  return rawSpans;
}

export function tokenizeLearnableWords(
  text: string,
  options?: { includeCjk?: boolean },
): TokenSpan[] {
  if (!text) return [];
  const includeCjk = Boolean(options?.includeCjk);
  const hasKana = KANA_RE.test(text);
  const hasHangul = HANGUL_RE.test(text);
  const lang = hasKana ? 'ja' : hasHangul ? 'ko' : detectLanguage(text);
  const tokens = segmentWords(text, lang === 'zh' && !includeCjk ? 'en' : lang);
  return includeCjk || hasKana || hasHangul ? tokens : tokens.filter((t) => !HAN_RE.test(t.raw));
}

export function selectionWord(text: string): string | null {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed || SENTENCE_BREAK_RE.test(trimmed) || /[；;]/.test(trimmed)) return null;
  const clean = trimmed.replace(SELECTION_EDGE_RE, '').trim();
  if (!clean || clean.length > 64 || !/\p{L}/u.test(clean)) return null;
  if (!CJK_OR_KANA_OR_HANGUL_RE.test(clean) && /[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(clean)) {
    const words = clean.split(' ').filter(Boolean);
    if (words.length === 0 || words.length > 5) return null;
    return words.every((w) => EURO_WORD_RE.test(w)) ? clean : null;
  }
  return clean.length <= 16 ? clean : null;
}

export function tokenizeLatin(text: string): TokenSpan[] {
  const out: TokenSpan[] = [];
  LATIN_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LATIN_TOKEN_RE.exec(text)) !== null) {
    const normalized = normalizeWord(match[0]);
    if (!normalized) continue;
    out.push({ raw: match[0], normalized, start: match.index, end: match.index + match[0].length });
  }
  return out;
}

export function sentenceAt(text: string, start: number, end: number, max = 280): string {
  const limit = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : 280;
  let left = Math.max(0, Math.min(start, text.length));
  let right = Math.max(left, Math.min(end, text.length));
  while (left > 0 && !SENTENCE_BREAK_RE.test(text[left - 1]!)) left--;
  while (right < text.length && !SENTENCE_BREAK_RE.test(text[right]!)) right++;
  if (right < text.length) right++;
  const sentence = text.slice(left, right).replace(/\s+/g, ' ').trim();
  return sentence.length > limit ? `${sentence.slice(0, limit - 1)}…` : sentence;
}

function buildVocabRegex(target: string, flags: string, bounded: boolean): RegExp {
  const pattern = escapeRegExp(target).replace(/['’]/g, "['’]").replace(/\s+/g, '\\s+');
  const source = bounded ? `(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])` : pattern;
  return new RegExp(source, flags);
}

export function findSentence(text: string, normalized: string): string | null {
  const cleanNeedle = normalized.trim();
  if (!cleanNeedle || !text) return null;
  const cleanText = stripMarkdownForVocab(text);
  const needleNorm = normalizeWord(cleanNeedle);

  const searchWith = (regex: RegExp): { rich: string | null; bare: string | null } => {
    let bare: string | null = null;
    let match: RegExpExecArray | null;
    for (let guard = 0; (match = regex.exec(cleanText)) !== null && guard < 80; guard += 1) {
      const cand = sentenceAt(cleanText, match.index, match.index + match[0].length);
      if (cand) {
        if (normalizeWord(cand) !== needleNorm) return { rich: cand, bare };
        if (!bare) bare = cand;
      }
      if (match[0].length === 0) regex.lastIndex += 1;
    }
    return { rich: null, bare };
  };

  let bareFallback: string | null = null;
  if (!CJK_OR_KANA_OR_HANGUL_RE.test(cleanNeedle)) {
    const hit = searchWith(buildVocabRegex(cleanNeedle, 'giu', true));
    if (hit.rich) return hit.rich;
    bareFallback = hit.bare;
  }
  const looseHit = searchWith(buildVocabRegex(cleanNeedle, 'giu', false));
  return looseHit.rich ?? bareFallback ?? looseHit.bare;
}

export function buildClozeFront(sentence: string, display: string): string {
  const target = display.trim();
  const clean = sentence.trim();
  if (!clean || !target) return `{{c1::${target || display}}}`;
  if (!CJK_OR_KANA_OR_HANGUL_RE.test(target)) {
    const boundaryRe = buildVocabRegex(target, 'iu', true);
    if (boundaryRe.test(clean)) return clean.replace(boundaryRe, () => `{{c1::${target}}}`);
  }
  const looseRe = buildVocabRegex(target, 'iu', false);
  return looseRe.test(clean) ? clean.replace(looseRe, () => `{{c1::${target}}}`) : `{{c1::${target}}}`;
}

export function computeCoverage(
  text: string,
  statusOf: (normalized: string) => VocabStatus | null,
  precomputedTokens?: ReturnType<typeof tokenizeLearnableWords>,
): VocabStats {
  const tokens = precomputedTokens ?? tokenizeLearnableWords(text);
  const unique = new Set<string>();
  let known = 0;
  let learning = 0;
  let unseen = 0;
  for (const token of tokens) {
    unique.add(token.normalized);
    const status = statusOf(token.normalized);
    if (status === 'known') known++;
    else if (status === 'learning') learning++;
    else if (status !== 'ignored') unseen++;
  }
  return {
    total_tokens: tokens.length,
    unique_words: unique.size,
    known_tokens: known,
    learning_tokens: learning,
    unseen_tokens: unseen,
    coverage: tokens.length > 0 ? Number((known / tokens.length).toFixed(4)) : 0,
  };
}

export function topCandidates(
  text: string,
  exclude: Set<string>,
  limit = 40,
  precomputedTokens?: ReturnType<typeof tokenizeLearnableWords>,
): VocabCandidate[] {
  const maxItems = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (maxItems === 0) return [];
  const counts = new Map<string, { count: number; sentence: string }>();
  for (const token of precomputedTokens ?? tokenizeLearnableWords(text)) {
    if (token.normalized.length < 2 || STOPWORDS.has(token.normalized) || exclude.has(token.normalized)) {
      continue;
    }
    const entry = counts.get(token.normalized);
    if (entry) entry.count++;
    else counts.set(token.normalized, { count: 1, sentence: sentenceAt(text, token.start, token.end) });
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, maxItems)
    .map(([normalized, entry]) => ({
      word: normalized,
      normalized,
      count: entry.count,
      sentence: entry.sentence,
    }));
}
