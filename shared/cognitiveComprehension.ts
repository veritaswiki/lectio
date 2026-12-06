/**
 * Krashen / Nation i+1 Comprehensible-Input Coverage Analyzer
 */

import { clampNumber } from './constants.ts';
import { isStopword, stripMarkdownForVocab } from './vocab.ts';

export interface ComprehensionCoverage {
  totalTokens: number;
  uniqueWords: number;
  knownCount: number;
  learningCount: number;
  unseenCount: number;
  coveragePct: number; // 0..100
  band: 'comfort' | 'optimal-i1' | 'stretch' | 'intensive';
  topUnseen: Array<{ word: string; count: number; score: number }>;
}

const NOISE_AND_BRAND_TOKENS = new Set<string>([
  'lectio', 'symbiote', 'supermemo', 'anki', 'notion', 'obsidian', 'logseq', 'remnote',
  'lingq', 'fsrs', 'rwkv', 'markdown', 'vault', 'macos', 'ios', 'pdf', 'html', 'css',
  'api', 'cli', 'url', 'http', 'https', 'www', 'com', 'org', 'net', 'json', 'sql',
  'sqlite', 'tsx', 'jsx',
]);

const URL_STRIP_RE = /https?:\/\/\S+|www\.\S+/gi;
const ENGLISH_LEXICAL_RE = /[A-Za-z][A-Za-z'’\-]*[A-Za-z]/g;

function normalizeStatusLookup(
  vocabStatusByWord: ReadonlyMap<string, string> | Record<string, string>,
): (word: string) => string | undefined {
  if (!vocabStatusByWord) {
    return () => undefined;
  }
  if (typeof (vocabStatusByWord as ReadonlyMap<string, string>).get === 'function') {
    const map = vocabStatusByWord as ReadonlyMap<string, string>;
    return (word: string) => {
      const val = map.get(word);
      return typeof val === 'string' ? val : undefined;
    };
  }
  const record = vocabStatusByWord as Record<string, string>;
  const lowered = new Map<string, string>();
  for (const [key, val] of Object.entries(record)) {
    if (typeof val === 'string') {
      lowered.set(key.trim().toLowerCase(), val);
    }
  }
  return (word: string) => lowered.get(word);
}

/**
 * Analyze English lexical comprehension coverage against Krashen / Nation i+1 thresholds:
 * - `>= 98%`: `'comfort'` (effortless pleasure reading)
 * - `92%..97.9%`: `'optimal-i1'` (ideal comprehensible-input acquisition zone)
 * - `82%..91.9%`: `'stretch'` (challenging intensive input)
 * - `< 82%`: `'intensive'` (heavy vocabulary scaffolding recommended)
 */
export function analyzeComprehensionCoverage(
  text: string,
  vocabStatusByWord: ReadonlyMap<string, string> | Record<string, string>,
): ComprehensionCoverage {
  if (typeof text !== 'string' || !text.trim()) {
    return {
      totalTokens: 0,
      uniqueWords: 0,
      knownCount: 0,
      learningCount: 0,
      unseenCount: 0,
      coveragePct: 0,
      band: 'intensive',
      topUnseen: [],
    };
  }

  const lookupStatus = normalizeStatusLookup(vocabStatusByWord);
  const cleaned = stripMarkdownForVocab(text).replace(URL_STRIP_RE, ' ');

  let totalTokens = 0;
  let knownCount = 0;
  let learningCount = 0;
  let unseenCount = 0;
  const uniqueSet = new Set<string>();
  const unseenCounts = new Map<string, number>();

  ENGLISH_LEXICAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ENGLISH_LEXICAL_RE.exec(cleaned)) !== null) {
    const word = match[0]
      .toLowerCase()
      .replace(/^['’\-]+|['’\-]+$/g, '')
      .replace(/’/g, "'");
    if (word.length < 3) continue;
    if (isStopword(word) || NOISE_AND_BRAND_TOKENS.has(word)) continue;

    totalTokens += 1;
    uniqueSet.add(word);

    const status = lookupStatus(word)?.toLowerCase();
    if (status === 'known' || status === 'ignored') {
      knownCount += 1;
    } else if (status === 'learning') {
      learningCount += 1;
    } else {
      unseenCount += 1;
      unseenCounts.set(word, (unseenCounts.get(word) ?? 0) + 1);
    }
  }

  const rawCoverage =
    totalTokens > 0 ? Math.round((knownCount / totalTokens) * 1000) / 10 : 0;
  const coveragePct = clampNumber(rawCoverage, 0, 100);

  const band: ComprehensionCoverage['band'] =
    coveragePct >= 98
      ? 'comfort'
      : coveragePct >= 92
        ? 'optimal-i1'
        : coveragePct >= 82
          ? 'stretch'
          : 'intensive';

  const topUnseen = [...unseenCounts.entries()]
    .map(([word, count]) => ({
      word,
      count,
      score: Number((count * (1 + Math.min(word.length, 12) / 24)).toFixed(4)),
    }))
    .sort((a, b) => b.score - a.score || b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, 20);

  return {
    totalTokens,
    uniqueWords: uniqueSet.size,
    knownCount,
    learningCount,
    unseenCount,
    coveragePct,
    band,
    topUnseen,
  };
}
