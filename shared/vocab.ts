import { escapeRegExp } from './constants.ts';
import type { VocabCandidate, VocabLevel, VocabStats, VocabStatus } from './types.ts';

/**
 * 语境习词的分词与句子工具（前后端同构）。
 *
 * 支持拉丁/欧洲语言、西里尔字母及基于 Intl.Segmenter 的日/韩/多语种分词；
 * 中外混排正文中默认仅提取外语词，避免把母语汉字全部标为生词。
 */
export const LATIN_TOKEN_RE = /[A-Za-z][A-Za-z'’\-]*/g;
const SENTENCE_BREAK_RE = /[.!?。！？\n]/;
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
const CYRILLIC_RE = /[\u0400-\u04ff]/;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_OR_KANA_OR_HANGUL_RE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const EURO_WORD_RE = /^[\p{Script=Latin}\p{Script=Cyrillic}][\p{Script=Latin}\p{Script=Cyrillic}'’\-]*$/u;

/** 高频功能词不进入候选列表；它们仍然可以被手动查询和标记。 */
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

/**
 * 剥离常见 Markdown 语法（粗体、斜体、行内代码、链接/图片 URL、标题/引用/列表前缀、挖空与双链），
 * 保留读者可见文本，确保分词、覆盖率、例句提取与跨样式短语匹配不被语法标记污染。
 */
export function stripMarkdownForVocab(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_m, inner: string) => inner)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\{\{(?:c\d+::)?([^:}]+?)(?:::[^}]*)?\}\}/g, '$1')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^[ \t]*>[ \t]*\[![A-Z]+\][ \t]*/gm, '')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/==([^=\n]+)==/g, '$1')
    .replace(/(^|[^\p{L}\p{N}*])\*([^*\n]+)\*(?![\p{L}\p{N}*])/gu, '$1$2')
    .replace(/(^|[^\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, '$1$2');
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

/**
 * 归一化查询键：小写、去首尾标点、压缩空白。
 * 内部的撇号与连字符保留（don't / well-being 是一个词）。
 */
export function normalizeWord(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ');
}

/** 识别文本主语种：供分词器、TTS 发音与词表语种归档共用（纯 ASCII 拉丁词保持 'en'）。 */
export function detectLanguage(text: string): string {
  const sample = text.trim();
  if (!sample) return 'en';
  if (KANA_RE.test(sample)) return 'ja';
  if (HANGUL_RE.test(sample)) return 'ko';
  if (CYRILLIC_RE.test(sample)) return 'ru';

  const hanCount = (sample.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const latinCount = (sample.match(/\p{Script=Latin}/gu) ?? []).length;
  if (hanCount > 0 && hanCount >= latinCount * 0.25) return 'zh';

  if (/[ßäöüÄÖÜ]/.test(sample)) return 'de';
  if (/[ñÑ¿¡áíóúÁÍÓÚ]/.test(sample)) return 'es';
  if (/[çœæÇŒÆêèàùâîôûëïéÉ]/.test(sample)) return 'fr';

  // 多词纯 ASCII 句子仅在无常见英语虚词且出现 >= 2 个法/西/德典型虚词时判为对应语种，单词一律保持 'en'
  const words = sample.toLowerCase().split(/\s+/).filter(Boolean);
  if (
    words.length >= 3 &&
    hanCount === 0 &&
    !words.some((w) => /^(the|and|that|this|with|from|have|will|for|are|was|not)$/.test(w))
  ) {
    const countHits = (re: RegExp) => words.filter((w) => re.test(w)).length;
    if (countHits(/^(der|das|und|ist|nicht|mit|auf|dem|ein|eine|sich)$/) >= 2) return 'de';
    if (countHits(/^(el|los|las|del|una|por|esta|como|pero|muy)$/) >= 2) return 'es';
    if (countHits(/^(le|la|les|des|dans|avec|pour|une|est|sont|nous|vous)$/) >= 2) return 'fr';
  }

  if (latinCount > 0 && hanCount === 0) return 'en';
  return 'zh';
}

export function speechLangTag(lang: string): string {
  const clean = lang.trim();
  if (clean.includes('-')) return clean;
  return SPEECH_LANG_MAP[clean.toLowerCase()] ?? 'en-US';
}

const segmenterCache = new Map<string, Intl.Segmenter>();

function getWordSegmenter(lang: string): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return null;
  const key = lang || 'en';
  let seg = segmenterCache.get(key);
  if (!seg) {
    try {
      seg = new Intl.Segmenter(key, { granularity: 'word' });
    } catch {
      seg = new Intl.Segmenter('en', { granularity: 'word' });
    }
    segmenterCache.set(key, seg);
  }
  return seg;
}

/** 使用 Intl.Segmenter 对多语种文本切分精确词区间，合并拉丁连字符复合词并过滤纯数字。 */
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

/**
 * 面向阅读习词的分词器：
 * - 日/韩/俄/法/西/德/英或显式 `includeCjk: true` 时保留目标语言词元；
 * - 中外混排或中文母语文档（不含假名/谚文且未开 `includeCjk`）自动剔除纯汉字词，仅提取外语词元。
 */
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

  if (includeCjk || hasKana || hasHangul) {
    return tokens;
  }
  return tokens.filter((t) => !HAN_RE.test(t.raw));
}

/** 选区是单个词或短语（Phrase LingQ：最多 5 个拉丁/欧洲词，或 16 字内中日韩短语）时作为查词目标；整句仍走摘录。 */
export function selectionWord(text: string): string | null {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed || SENTENCE_BREAK_RE.test(trimmed) || /[；;]/.test(trimmed)) return null;
  const clean = trimmed
    .replace(/^['"“”‘’«»「」『』()[\],，、]+|['"“”‘’«»「」『』()[\],，、]+$/g, '')
    .trim();
  if (!clean || clean.length > 64 || !/\p{L}/u.test(clean)) return null;

  if (!CJK_OR_KANA_OR_HANGUL_RE.test(clean) && /[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(clean)) {
    const words = clean.split(' ').filter(Boolean);
    if (words.length === 0 || words.length > 5) return null;
    return words.every((w) => EURO_WORD_RE.test(w)) ? clean : null;
  }
  return clean.length <= 16 ? clean : null;
}

/** 返回原文中所有拉丁词的精确字符区间，供行内高亮与句子定位复用。 */
export function tokenizeLatin(text: string): TokenSpan[] {
  const out: TokenSpan[] = [];
  LATIN_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LATIN_TOKEN_RE.exec(text)) !== null) {
    const normalized = normalizeWord(match[0]);
    if (!normalized) continue;
    out.push({
      raw: match[0],
      normalized,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return out;
}

/** 取包含 [start, end) 的完整句子；没有句读时退化为整段（截到 280 字）。 */
export function sentenceAt(text: string, start: number, end: number, max = 280): string {
  let left = Math.max(0, Math.min(start, text.length));
  let right = Math.max(left, Math.min(end, text.length));

  while (left > 0 && !SENTENCE_BREAK_RE.test(text[left - 1]!)) left--;
  while (right < text.length && !SENTENCE_BREAK_RE.test(text[right]!)) right++;
  if (right < text.length) right++;

  let sentence = text.slice(left, right).replace(/\s+/g, ' ').trim();
  if (sentence.length > max) {
    sentence = `${sentence.slice(0, max - 1)}…`;
  }
  return sentence;
}

/** 在文本里定位一个词并返回它所在句子；找不到就返回 null。 */
export function findSentence(text: string, normalized: string): string | null {
  const cleanNeedle = normalized.trim();
  if (!cleanNeedle || !text) return null;
  const cleanText = stripMarkdownForVocab(text);
  const needleNorm = normalizeWord(cleanNeedle);
  const pattern = escapeRegExp(cleanNeedle)
    .replace(/['’]/g, "['’]")
    .replace(/\s+/g, '\\s+');

  const searchWith = (regex: RegExp): { rich: string | null; bare: string | null } => {
    let bare: string | null = null;
    let match: RegExpExecArray | null;
    let guard = 0;
    while ((match = regex.exec(cleanText)) !== null && guard < 80) {
      guard += 1;
      const cand = sentenceAt(cleanText, match.index, match.index + match[0].length);
      if (!cand) {
        if (match[0].length === 0) regex.lastIndex += 1;
        continue;
      }
      if (normalizeWord(cand) !== needleNorm) {
        return { rich: cand, bare };
      }
      if (!bare) bare = cand;
      if (match[0].length === 0) regex.lastIndex += 1;
    }
    return { rich: null, bare };
  };

  let bareFallback: string | null = null;
  if (!CJK_OR_KANA_OR_HANGUL_RE.test(cleanNeedle)) {
    const boundaryRe = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
    const hit = searchWith(boundaryRe);
    if (hit.rich) return hit.rich;
    bareFallback = hit.bare;
  }

  const looseRe = new RegExp(pattern, 'giu');
  const looseHit = searchWith(looseRe);
  return looseHit.rich ?? bareFallback ?? looseHit.bare;
}

/** 把原句里的目标词/短语换成 c1 挖空，兼容拉丁词边界、法/西/德变音符号与日韩无空格文本。 */
export function buildClozeFront(sentence: string, display: string): string {
  const target = display.trim();
  const clean = sentence.trim();
  if (!clean || !target) return `{{c1::${target || display}}}`;

  const pattern = escapeRegExp(target)
    .replace(/['’]/g, "['’]")
    .replace(/\s+/g, '\\s+');

  if (!CJK_OR_KANA_OR_HANGUL_RE.test(target)) {
    const boundaryRe = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'iu');
    if (boundaryRe.test(clean)) {
      return clean.replace(boundaryRe, () => `{{c1::${target}}}`);
    }
  }

  const looseRe = new RegExp(pattern, 'iu');
  if (!looseRe.test(clean)) return `{{c1::${target}}}`;
  return clean.replace(looseRe, () => `{{c1::${target}}}`);
}

/** 计算当前文档的「已认识 token 覆盖率」与未见新词数。 */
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

/** 文档候选词：按出现频率排序，过滤功能词和已保存词。 */
export function topCandidates(
  text: string,
  exclude: Set<string>,
  limit = 40,
  precomputedTokens?: ReturnType<typeof tokenizeLearnableWords>,
): VocabCandidate[] {
  const counts = new Map<string, { count: number; sentence: string }>();
  for (const token of precomputedTokens ?? tokenizeLearnableWords(text)) {
    if (token.normalized.length < 2) continue;
    if (STOPWORDS.has(token.normalized)) continue;
    if (exclude.has(token.normalized)) continue;
    const entry = counts.get(token.normalized);
    if (entry) {
      entry.count++;
    } else {
      counts.set(token.normalized, {
        count: 1,
        sentence: sentenceAt(text, token.start, token.end),
      });
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, limit))
    .map(([normalized, entry]) => ({
      word: normalized,
      normalized,
      count: entry.count,
      sentence: entry.sentence,
    }));
}
