/**
 * Lectio Cognitive Memory Scheduler & L2 Comprehension Engine
 *
 * Pure isomorphic TypeScript deep module (zero external dependencies; imports
 * strictly from `shared/*`) implementing four cognitive-science breakthroughs:
 *
 * 1. ACT-R x Bjork RT-Fluency Stability Calibration (`computeFluencyMultiplier`)
 * 2. Anti-Interference Sibling & Lexical-Overlap Queue Dispersion (`disperseReviewQueue`, `orderForCognitiveFlow`)
 * 3. Krashen / Nation i+1 Comprehensible-Input Coverage Analyzer (`analyzeComprehensionCoverage`)
 * 4. Progressive Retrieval-Induced Hint Scaffolding (`buildProgressiveHint`)
 * 5. Calm Cognitive Flow & Session Fatigue Detection (`evaluateSessionFlow`)
 */

import { clampNumber, DAY_MS, escapeRegExp } from './constants.ts';
import { isStopword, stripMarkdownForVocab } from './vocab.ts';

// ---------------------------------------------------------------------------
// 1. ACT-R x Bjork RT-Fluency Stability Calibration
// ---------------------------------------------------------------------------

export const RT_FLUENCY_MIN_MS = 300;
export const RT_FLUENCY_MAX_MS = 120_000;
export const RT_FLUENCY_MIN_RATIO = 0.35;
export const RT_FLUENCY_MAX_RATIO = 3.0;
export const RT_FLUENCY_FLUENT_RATIO = 0.78;
export const RT_FLUENCY_EFFORTFUL_RATIO = 1.55;
export const RT_FLUENCY_MIN_MULTIPLIER = 0.88;
export const RT_FLUENCY_MAX_MULTIPLIER = 1.12;
export const RT_FLUENCY_HARD_MIN_MULTIPLIER = 0.92;

const LOG_FLUENT_SPAN = Math.log(RT_FLUENCY_FLUENT_RATIO / RT_FLUENCY_MIN_RATIO);
const LOG_EFFORTFUL_SPAN = Math.log(RT_FLUENCY_MAX_RATIO / RT_FLUENCY_EFFORTFUL_RATIO);

export interface FluencyModulation {
  multiplier: number; // strictly bounded [0.88, 1.12]
  rtRatio: number;
  band: 'fluent' | 'normal' | 'effortful';
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function isValidRtMs(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= RT_FLUENCY_MIN_MS &&
    value <= RT_FLUENCY_MAX_MS
  );
}

/**
 * Compute a personal median reaction time (ms) from recent valid review durations.
 * Returns `null` until at least `minSamples` valid durations are available to prevent
 * cold-start miscalibration from noisy initial cards.
 */
export function computeMedianRtMs(
  durationsMs: ReadonlyArray<number | null | undefined>,
  minSamples = 5,
): number | null {
  const valid: number[] = [];
  for (const raw of durationsMs) {
    if (isValidRtMs(raw)) valid.push(raw);
  }
  const threshold = Math.max(1, Math.trunc(minSamples));
  if (valid.length < threshold) return null;
  valid.sort((a, b) => a - b);
  const mid = valid.length >> 1;
  if ((valid.length & 1) === 1) {
    return valid[mid]!;
  }
  return Math.round((valid[mid - 1]! + valid[mid]!) / 2);
}

/**
 * Smooth log-ratio ACT-R x Bjork stability calibration factor from response fluency.
 *
 * In ACT-R, retrieval latency scales inversely with memory activation
 * (`RT = F * exp(-f * A) + t0`), so `ln(RT / medianRT)` tracks retrieval fluency.
 * - Rating 3 (Good) / 4 (Easy): fast fluent recall (`rtRatio < 0.78`) smoothly boosts
 *   stability growth up to `1.12x`; effortful struggle (`rtRatio > 1.55`) gently
 *   dampens stability down to `0.88x` to prevent premature forgetting.
 * - Rating 2 (Hard): never boosts; effortful struggle gently nudges down to `0.92x`.
 * - Rating 1 (Again): never boosts or alters lapse reset (`1.0x`).
 */
export function computeFluencyMultiplier(
  durationMs: number | null | undefined,
  medianRtMs: number | null | undefined,
  rating: 1 | 2 | 3 | 4,
): FluencyModulation {
  if (!isValidRtMs(durationMs) || !isValidRtMs(medianRtMs)) {
    return { multiplier: 1.0, rtRatio: 1.0, band: 'normal' };
  }

  const rtRatio = clampNumber(
    durationMs / medianRtMs,
    RT_FLUENCY_MIN_RATIO,
    RT_FLUENCY_MAX_RATIO,
  );
  const band: FluencyModulation['band'] =
    rtRatio < RT_FLUENCY_FLUENT_RATIO
      ? 'fluent'
      : rtRatio > RT_FLUENCY_EFFORTFUL_RATIO
        ? 'effortful'
        : 'normal';

  let multiplier = 1.0;

  if (rating === 3 || rating === 4) {
    if (rtRatio < RT_FLUENCY_FLUENT_RATIO) {
      const progress = Math.log(RT_FLUENCY_FLUENT_RATIO / rtRatio) / LOG_FLUENT_SPAN;
      multiplier = 1.0 + (RT_FLUENCY_MAX_MULTIPLIER - 1.0) * clampNumber(progress, 0, 1);
    } else if (rtRatio > RT_FLUENCY_EFFORTFUL_RATIO) {
      const progress = Math.log(rtRatio / RT_FLUENCY_EFFORTFUL_RATIO) / LOG_EFFORTFUL_SPAN;
      multiplier = 1.0 - (1.0 - RT_FLUENCY_MIN_MULTIPLIER) * clampNumber(progress, 0, 1);
    }
  } else if (rating === 2 && rtRatio > RT_FLUENCY_EFFORTFUL_RATIO) {
    const progress = Math.log(rtRatio / RT_FLUENCY_EFFORTFUL_RATIO) / LOG_EFFORTFUL_SPAN;
    multiplier = 1.0 - (1.0 - RT_FLUENCY_HARD_MIN_MULTIPLIER) * clampNumber(progress, 0, 1);
  }

  const bounded = clampNumber(multiplier, RT_FLUENCY_MIN_MULTIPLIER, RT_FLUENCY_MAX_MULTIPLIER);
  return {
    multiplier: round6(bounded),
    rtRatio: round6(rtRatio),
    band,
  };
}

// ---------------------------------------------------------------------------
// 2. Anti-Interference Sibling & Lexical-Overlap Queue Dispersion + Flow Order
// ---------------------------------------------------------------------------

export interface CognitiveQueueCard {
  id: string;
  topic_id?: string | null;
  extract_id?: string | null;
  note_id?: string | null;
  numeric_note_id?: number | null;
  front: string;
  back?: string;
  reps?: number;
  lapses?: number;
  stability?: number | null;
  due_at?: number;
  created_at?: number;
  rwkv_recall?: number | null;
  fsrs_retrievability?: number | null;
}

export interface CognitiveDispersionOptions {
  /** Minimum spacing window to suppress sibling/lexical interference (default: 3). */
  minGap?: number;
  /** Lookahead window size W for O(N * W) greedy selection (default: 24). */
  windowSize?: number;
  /** Normalized stem/bigram Jaccard threshold triggering lexical penalty (default: 0.35). */
  lexicalOverlapThreshold?: number;
}

export interface CognitiveFlowOptions extends CognitiveDispersionOptions {
  /** Target retention separating urgent due vs stable cards (default: 0.90). */
  targetRetention?: number;
  /** Maximum high-confidence warm-up cards placed at session opening (default: 2). */
  maxWarmupCards?: number;
  /** Optional topic priority map (0..100) for high-value tie-breaking. */
  topicPriorityById?: ReadonlyMap<string, number>;
  /** Reference timestamp in ms (default: Date.now()). */
  nowMs?: number;
}

interface LexicalSignature {
  content: Set<string>;
  answer: Set<string>;
}

const CLOZE_UNWRAP_RE = /\{\{(?:c\d+::)?([^:}]+?)(?:::[^}]*)?\}\}/g;
const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_RE = /[a-z]+(?:['’\-][a-z]+)*/g;

function unwrapClozeText(raw: string): string {
  if (!raw) return '';
  return raw.replace(CLOZE_UNWRAP_RE, '$1').replace(/\s+/g, ' ').trim();
}

function lightEnglishStem(word: string): string {
  if (word.length <= 4) return word;
  if (word.endsWith('tion') && word.length > 6) return word.slice(0, -3);
  if (word.endsWith('ment') && word.length > 6) return word.slice(0, -4);
  if (word.endsWith('ness') && word.length > 6) return word.slice(0, -4);
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3);
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ed') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 4) return word.slice(0, -1);
  return word;
}

function addCharBigrams(target: Set<string>, token: string): void {
  const chars = Array.from(token);
  if (chars.length === 0) return;
  if (chars.length === 1) {
    target.add(chars[0]!);
    return;
  }
  for (let i = 0; i < chars.length - 1; i++) {
    target.add(`${chars[i]}${chars[i + 1]}`);
  }
}

function buildLexicalSignature(card: Pick<CognitiveQueueCard, 'front' | 'back'>): LexicalSignature {
  const content = new Set<string>();
  const answer = new Set<string>();

  const combined = `${unwrapClozeText(card.front)} ${unwrapClozeText(card.back ?? '')}`.toLowerCase();

  LATIN_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LATIN_WORD_RE.exec(combined)) !== null) {
    const w = m[0];
    if (w.length < 3 || isStopword(w)) continue;
    content.add(lightEnglishStem(w));
  }

  CJK_RUN_RE.lastIndex = 0;
  while ((m = CJK_RUN_RE.exec(combined)) !== null) {
    addCharBigrams(content, m[0]);
  }

  const cleanAnswer = unwrapClozeText(card.back ?? '').toLowerCase();
  if (cleanAnswer.length > 0 && cleanAnswer.length <= 36) {
    CJK_RUN_RE.lastIndex = 0;
    let cjkMatched = false;
    while ((m = CJK_RUN_RE.exec(cleanAnswer)) !== null) {
      cjkMatched = true;
      addCharBigrams(answer, m[0]);
    }
    if (!cjkMatched) {
      const latinTokens = cleanAnswer.match(LATIN_WORD_RE) ?? [];
      if (latinTokens.length >= 1 && latinTokens.length <= 3) {
        for (const tok of latinTokens) {
          if (tok.length >= 3) addCharBigrams(answer, tok);
        }
      }
    }
  }

  return { content, answer };
}

function jaccardSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
  minThreshold = 0,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  // Exact upper bound: |A ∩ B| / |A ∪ B| <= |small| / |large|
  if (minThreshold > 0 && small.size < minThreshold * large.size) return 0;
  let intersection = 0;
  for (const item of small) {
    if (large.has(item)) intersection += 1;
  }
  if (intersection === 0) return 0;
  return intersection / (a.size + b.size - intersection);
}

function signatureOverlap(a: LexicalSignature, b: LexicalSignature, minThreshold = 0): number {
  const answerSim = jaccardSimilarity(a.answer, b.answer, minThreshold);
  const contentSim = jaccardSimilarity(a.content, b.content, Math.max(minThreshold, answerSim));
  return Math.max(contentSim, answerSim);
}

/**
 * Compute normalized stem/bigram Jaccard lexical overlap in `[0, 1]` between two cards.
 * Catches confusable L2 word pairs (e.g., `affect` / `effect`) and overlapping CJK/concept cards.
 */
export function computeLexicalOverlap(
  a: Pick<CognitiveQueueCard, 'front' | 'back'>,
  b: Pick<CognitiveQueueCard, 'front' | 'back'>,
): number {
  return round6(signatureOverlap(buildLexicalSignature(a), buildLexicalSignature(b)));
}

function effectiveCardRecall(card: CognitiveQueueCard): number | null {
  if (typeof card.rwkv_recall === 'number' && Number.isFinite(card.rwkv_recall)) {
    return clampNumber(card.rwkv_recall, 0, 1);
  }
  if (typeof card.fsrs_retrievability === 'number' && Number.isFinite(card.fsrs_retrievability)) {
    return clampNumber(card.fsrs_retrievability, 0, 1);
  }
  return null;
}

function interferencePenalty(
  candidate: CognitiveQueueCard,
  candidateSig: LexicalSignature,
  recent: ReadonlyArray<{ card: CognitiveQueueCard; sig: LexicalSignature }>,
  minGap: number,
  lexicalThreshold: number,
): number {
  if (recent.length === 0 || minGap <= 0) return 0;

  let penalty = 0;
  const lookback = Math.min(recent.length, minGap);
  for (let offset = 0; offset < lookback; offset++) {
    const prev = recent[recent.length - 1 - offset]!;
    const distance = offset + 1;
    const recency = (minGap + 1 - distance) / minGap;

    const sameExtract = Boolean(
      candidate.extract_id && prev.card.extract_id && candidate.extract_id === prev.card.extract_id,
    );
    const sameNote = Boolean(
      (candidate.note_id && prev.card.note_id && candidate.note_id === prev.card.note_id) ||
        (candidate.numeric_note_id != null &&
          prev.card.numeric_note_id != null &&
          candidate.numeric_note_id === prev.card.numeric_note_id),
    );
    const sameTopic = Boolean(
      candidate.topic_id && prev.card.topic_id && candidate.topic_id === prev.card.topic_id,
    );

    if (sameExtract) {
      penalty += 4.2 * recency;
    } else if (sameNote) {
      penalty += 3.0 * recency;
    }
    if (sameTopic) {
      penalty += 1.8 * recency;
    }

    const overlap = signatureOverlap(candidateSig, prev.sig, lexicalThreshold);
    if (overlap >= lexicalThreshold) {
      penalty += 2.6 * overlap * recency;
    }
  }
  return penalty;
}

/**
 * Greedy O(N * W) anti-interference queue disperser.
 *
 * Preserves priority rank while penalizing candidates that share `extract_id`,
 * `note_id`, `topic_id`, or high lexical stem/bigram Jaccard overlap (`>= 0.35`)
 * with the immediately preceding `minGap` (default 3) cards.
 */
export function disperseReviewQueue<T extends CognitiveQueueCard>(
  cards: ReadonlyArray<T>,
  opts?: CognitiveDispersionOptions & { seedHistory?: ReadonlyArray<T> },
): T[] {
  if (cards.length <= 1) return [...cards];

  const minGap = Math.max(1, Math.trunc(opts?.minGap ?? 3));
  const windowSize = Math.max(4, Math.trunc(opts?.windowSize ?? 24));
  const lexicalThreshold = clampNumber(opts?.lexicalOverlapThreshold ?? 0.35, 0.1, 0.95);

  const pool = cards.map((card) => ({ card, sig: buildLexicalSignature(card) }));
  const placed: Array<{ card: T; sig: LexicalSignature }> = (opts?.seedHistory ?? [])
    .slice(-minGap)
    .map((card) => ({ card, sig: buildLexicalSignature(card) }));

  const result: T[] = [];
  const used = new Uint8Array(pool.length);
  let scanStart = 0;

  for (let step = 0; step < pool.length; step++) {
    while (scanStart < pool.length && used[scanStart] === 1) {
      scanStart += 1;
    }

    let bestIndex = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    let inspected = 0;

    for (let idx = scanStart; idx < pool.length && inspected < windowSize; idx++) {
      if (used[idx] === 1) continue;
      const rankCost = (inspected / windowSize) * 0.45;
      // Exact branch-and-bound: interf >= 0 and rankCost strictly rises with inspected.
      if (rankCost >= bestCost) break;
      const entry = pool[idx]!;
      const interf = interferencePenalty(
        entry.card,
        entry.sig,
        placed,
        minGap,
        lexicalThreshold,
      );
      const totalCost = interf + rankCost;

      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestIndex = idx;
        // First zero-interference candidate is globally optimal within the lookahead window.
        if (interf === 0) break;
      }
      inspected += 1;
    }

    if (bestIndex === -1) break;
    used[bestIndex] = 1;
    const chosen = pool[bestIndex]!;
    result.push(chosen.card);
    placed.push(chosen);
    if (placed.length > minGap) {
      placed.shift();
    }
  }

  return result;
}

/**
 * Expected Information Gain / Desirable Difficulty priority score for cognitive ordering.
 * Favors Bjork's desirable difficulty sweet spot (`R(t) in [0.78, 0.92]`) and recoverable
 * high-value overdue cards over already-saturated stable cards (`R(t) > 0.96`).
 */
export function computeCognitivePriorityScore(
  card: CognitiveQueueCard,
  opts?: { targetRetention?: number; topicPriority?: number; nowMs?: number },
): number {
  const targetRetention = clampNumber(opts?.targetRetention ?? 0.9, 0.7, 0.99);
  const topicPriority = clampNumber(opts?.topicPriority ?? 50, 0, 100);
  const priorityBonus = ((topicPriority - 50) / 50) * 0.14;

  const isUnseen = (card.reps ?? 0) === 0;
  const r = effectiveCardRecall(card);
  if (isUnseen || r === null) {
    return round6(0.74 + priorityBonus);
  }

  // Bjork optimal retrievability bell centered at R = 0.85 (high across [0.78, 0.92])
  const delta = r - 0.85;
  const desirableDifficulty = Math.exp(-(delta * delta) / (2 * 0.095 * 0.095));

  // Overdue rescue pressure when below target retention; moderate cap prevents deep lapses
  // from crowding out recoverable high-information-gain items.
  const deficit = Math.max(0, targetRetention - r);
  const urgency =
    deficit > 0 ? Math.min(1, deficit / 0.35) * (r >= 0.35 ? 0.74 : 0.56) : 0;

  // Higher stability cards represent greater accumulated memory investment to protect.
  const stabilityLeverage =
    typeof card.stability === 'number' && Number.isFinite(card.stability) && card.stability > 0
      ? Math.min(0.18, Math.log1p(card.stability) * 0.05)
      : 0;

  // Mild overdue time tie-breaker (up to +0.08 across 14 overdue days)
  let overdueTimeBonus = 0;
  if (typeof card.due_at === 'number' && Number.isFinite(card.due_at)) {
    const nowMs = opts?.nowMs ?? Date.now();
    const overdueDays = Math.max(0, (nowMs - card.due_at) / DAY_MS);
    overdueTimeBonus = Math.min(0.08, overdueDays * 0.006);
  }

  return round6(desirableDifficulty + urgency + priorityBonus + stabilityLeverage + overdueTimeBonus);
}

/**
 * Full cognitive flow queue optimizer:
 * 1. Opens with up to `maxWarmupCards` (default 2) high-confidence warm-up cards
 *    (`R(t) in [0.85, 0.95]`, mutually non-interfering) to establish review flow momentum.
 * 2. Ranks remaining cards by Desirable Difficulty / Expected Information Gain priority.
 * 3. Runs O(N * W) anti-interference sibling & lexical dispersion seeded with the warm-up cards.
 */
export function orderForCognitiveFlow<T extends CognitiveQueueCard>(
  cards: ReadonlyArray<T>,
  opts?: CognitiveFlowOptions,
): T[] {
  if (cards.length <= 1) return [...cards];

  const targetRetention = clampNumber(opts?.targetRetention ?? 0.9, 0.7, 0.99);
  const maxWarmup = cards.length >= 4 ? Math.max(0, Math.trunc(opts?.maxWarmupCards ?? 2)) : 0;
  const minGap = Math.max(1, Math.trunc(opts?.minGap ?? 3));
  const lexicalThreshold = clampNumber(opts?.lexicalOverlapThreshold ?? 0.35, 0.1, 0.95);
  const nowMs = opts?.nowMs ?? Date.now();

  const warmups: T[] = [];
  const warmupIds = new Set<string>();

  if (maxWarmup > 0) {
    const warmupCandidates = cards
      .filter((card) => {
        if ((card.reps ?? 0) === 0) return false;
        const r = effectiveCardRecall(card);
        return r !== null && r >= 0.85 && r <= 0.95;
      })
      .sort((a, b) => {
        // Prefer center of warm-up zone (~0.90) and higher topic priority
        const ra = effectiveCardRecall(a) ?? 0.9;
        const rb = effectiveCardRecall(b) ?? 0.9;
        const distDiff = Math.abs(ra - 0.9) - Math.abs(rb - 0.9);
        if (Math.abs(distDiff) > 1e-6) return distDiff;
        const pa = a.topic_id ? (opts?.topicPriorityById?.get(a.topic_id) ?? 50) : 50;
        const pb = b.topic_id ? (opts?.topicPriorityById?.get(b.topic_id) ?? 50) : 50;
        return pb - pa || (a.created_at ?? 0) - (b.created_at ?? 0);
      });

    const placedWarmups: Array<{ card: T; sig: LexicalSignature }> = [];
    for (const cand of warmupCandidates) {
      if (warmups.length >= maxWarmup) break;
      const sig = buildLexicalSignature(cand);
      const pen = interferencePenalty(cand, sig, placedWarmups, minGap, lexicalThreshold);
      if (placedWarmups.length > 0 && pen > 0) continue;
      warmups.push(cand);
      warmupIds.add(cand.id);
      placedWarmups.push({ card: cand, sig });
    }
  }

  const remaining = cards.filter((c) => !warmupIds.has(c.id));
  const scored = remaining.map((card, originalIndex) => {
    const topicPriority = card.topic_id
      ? (opts?.topicPriorityById?.get(card.topic_id) ?? 50)
      : 50;
    return {
      card,
      originalIndex,
      score: computeCognitivePriorityScore(card, { targetRetention, topicPriority, nowMs }),
    };
  });

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    return a.originalIndex - b.originalIndex;
  });

  const dispersed = disperseReviewQueue(
    scored.map((entry) => entry.card),
    {
      minGap,
      windowSize: opts?.windowSize,
      lexicalOverlapThreshold: lexicalThreshold,
      seedHistory: warmups,
    },
  );

  return [...warmups, ...dispersed];
}

// ---------------------------------------------------------------------------
// 3. Krashen / Nation i+1 Comprehensible-Input Coverage Analyzer
// ---------------------------------------------------------------------------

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
  if (typeof (vocabStatusByWord as ReadonlyMap<string, string>).get === 'function') {
    const map = vocabStatusByWord as ReadonlyMap<string, string>;
    return (word: string) => map.get(word);
  }
  const record = vocabStatusByWord as Record<string, string>;
  const lowered = new Map<string, string>();
  for (const [key, val] of Object.entries(record)) {
    lowered.set(key.trim().toLowerCase(), val);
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
  if (!text || !text.trim()) {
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

  const coveragePct =
    totalTokens > 0 ? Math.round((knownCount / totalTokens) * 1000) / 10 : 0;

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

// ---------------------------------------------------------------------------
// 4. Progressive Retrieval-Induced Hint Scaffolding
// ---------------------------------------------------------------------------

export interface ProgressiveHint {
  level: 1 | 2;
  text: string;
  label: string;
}

const HAS_CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const LETTER_CHAR_RE = /\p{L}/u;

function buildLatinWordSkeleton(word: string, level: 1 | 2): string {
  const chars = Array.from(word);
  const letterIndices: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (LETTER_CHAR_RE.test(chars[i]!)) letterIndices.push(i);
  }
  const len = letterIndices.length;
  if (len === 0) return word;

  const revealPositions = new Set<number>();
  if (level === 1) {
    if (len >= 2) {
      revealPositions.add(letterIndices[0]!);
    }
    if (len >= 7) {
      revealPositions.add(letterIndices[len - 1]!);
    }
  } else {
    // Level 2: strict superset of Level 1 revealing ~45-55% while preserving active retrieval
    if (len === 2) {
      revealPositions.add(letterIndices[0]!);
    } else if (len === 3) {
      revealPositions.add(letterIndices[0]!);
      revealPositions.add(letterIndices[1]!);
    } else if (len <= 6) {
      const prefixCount = Math.ceil(len * 0.5);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(letterIndices[i]!);
    } else {
      const prefixCount = Math.max(2, Math.floor(len / 2) - 1);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(letterIndices[i]!);
      revealPositions.add(letterIndices[len - 1]!);
    }
  }

  return chars
    .map((ch, idx) => (!LETTER_CHAR_RE.test(ch) || revealPositions.has(idx) ? ch : '_'))
    .join(' ');
}

function buildCjkSkeleton(text: string, level: 1 | 2): { skeleton: string; charCount: number } {
  const chars = Array.from(text.replace(/\s+/g, ''));
  const len = chars.length;
  if (len === 0) return { skeleton: '_', charCount: 0 };

  const revealPositions = new Set<number>();
  if (level === 1) {
    if (len >= 2) revealPositions.add(0);
    if (len >= 4) revealPositions.add(len - 1);
  } else {
    if (len === 2) {
      revealPositions.add(0);
    } else if (len === 3) {
      revealPositions.add(0);
      revealPositions.add(2);
    } else if (len === 4) {
      revealPositions.add(0);
      revealPositions.add(1);
      revealPositions.add(3);
    } else {
      const prefixCount = Math.max(2, Math.floor(len / 2) - 1);
      for (let i = 0; i < prefixCount; i++) revealPositions.add(i);
      revealPositions.add(len - 1);
    }
  }

  const skeleton = chars.map((ch, idx) => (revealPositions.has(idx) ? ch : '_')).join(' ');
  return { skeleton, charCount: len };
}

function buildMaskedContextCue(answer: string, contextSentence: string, maxLen = 88): string | null {
  const cleanedContext = unwrapClozeText(contextSentence);
  if (!cleanedContext) return null;

  const isCjk = HAS_CJK_RE.test(answer);
  const pattern = escapeRegExp(answer)
    .replace(/['’]/g, "['’]")
    .replace(/\s+/g, '\\s+');

  let masked = cleanedContext;
  if (!isCjk) {
    const boundaryRe = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
    masked = masked.replace(boundaryRe, '____');
  }
  const looseRe = new RegExp(pattern, 'giu');
  masked = masked.replace(looseRe, '____');

  // If the full multi-word phrase did not match verbatim, mask significant component tokens too
  if (masked === cleanedContext) {
    const parts = answer.split(/\s+/).filter((p) => p.length >= 4);
    for (const part of parts) {
      const partRe = new RegExp(escapeRegExp(part), 'giu');
      masked = masked.replace(partRe, '____');
    }
  }

  const stripped = masked.replace(/[_…\s·\-—.,;:!?。！？，、：「」"']+/g, '');
  if (!stripped) return null;

  if (masked.length <= maxLen) return masked;

  const blankIdx = masked.indexOf('____');
  if (blankIdx === -1) {
    return `${masked.slice(0, maxLen - 1).trimEnd()}…`;
  }
  const half = Math.floor((maxLen - 4) / 2);
  const start = Math.max(0, blankIdx - half);
  const end = Math.min(masked.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < masked.length ? '…' : '';
  return `${prefix}${masked.slice(start, end).trim()}${suffix}`;
}

/**
 * Progressive retrieval-induced hint scaffolding:
 * - Level 1: Smart structural skeleton (English word boundaries + length cue; CJK anchor chars + char count).
 * - Level 2: Half-character progressive reveal (strict superset of Level 1) + truncated masked contextual cue.
 */
export function buildProgressiveHint(
  answer: string,
  contextSentence?: string | null,
  level: 1 | 2 = 1,
): ProgressiveHint {
  const effectiveLevel: 1 | 2 = level === 2 ? 2 : 1;
  const cleaned = unwrapClozeText(answer);
  if (!cleaned) {
    return {
      level: effectiveLevel,
      text: '（暂无可提示内容）',
      label: effectiveLevel === 1 ? '轮廓提示' : '进阶提示',
    };
  }

  const isCjk = HAS_CJK_RE.test(cleaned);

  if (effectiveLevel === 1) {
    if (isCjk) {
      const { skeleton, charCount } = buildCjkSkeleton(cleaned, 1);
      return {
        level: 1,
        text: `${skeleton}（${charCount} 字）`,
        label: '轮廓提示',
      };
    }
    const words = cleaned.split(/\s+/).filter(Boolean);
    const skeleton = words.map((w) => buildLatinWordSkeleton(w, 1)).join('  ');
    const unitLabel = words.length > 1 ? `${words.length} 词` : `${Array.from(cleaned).length} 字母`;
    return {
      level: 1,
      text: `${skeleton} (${unitLabel})`,
      label: '轮廓提示',
    };
  }

  // Level 2: half-character reveal + masked contextual sentence cue
  const halfReveal = isCjk
    ? buildCjkSkeleton(cleaned, 2).skeleton
    : cleaned
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => buildLatinWordSkeleton(w, 2))
        .join('  ');

  const cue = contextSentence ? buildMaskedContextCue(cleaned, contextSentence) : null;
  if (cue) {
    return {
      level: 2,
      text: `${halfReveal} · 语境：「${cue}」`,
      label: '进阶语境提示',
    };
  }

  return {
    level: 2,
    text: halfReveal,
    label: '半显提示',
  };
}

// ---------------------------------------------------------------------------
// 5. Calm Cognitive Flow & Session Fatigue Detection
// ---------------------------------------------------------------------------

export interface SessionFlowSignal {
  fatigued: boolean;
  rollingAccuracy: number;
  rtRatio: number;
  reviewedCount: number;
  suggestion: string | null;
}

const FLOW_WINDOW_SIZE = 12;
const FLOW_MIN_REVIEWS_FOR_FATIGUE = 8;

/**
 * Detect cognitive fatigue calmly from rolling accuracy and response-time drift.
 * Conservative thresholds ensure zero false alarms during warm-up or normal variance.
 */
export function evaluateSessionFlow(
  recentReviews: ReadonlyArray<{ rating: number; durationMs?: number | null }>,
  baselineRtMs?: number | null,
): SessionFlowSignal {
  const reviewedCount = recentReviews.length;
  if (reviewedCount === 0) {
    return {
      fatigued: false,
      rollingAccuracy: 1,
      rtRatio: 1,
      reviewedCount: 0,
      suggestion: null,
    };
  }

  const windowSlice = recentReviews.slice(-FLOW_WINDOW_SIZE);
  let passed = 0;
  for (const item of windowSlice) {
    if (item.rating >= 3) passed += 1;
  }
  const rollingAccuracy = round6(passed / windowSlice.length);

  // Determine personal baseline RT (caller historical median, or early-session self-calibration)
  let effectiveBaseline: number | null = isValidRtMs(baselineRtMs) ? baselineRtMs : null;
  if (effectiveBaseline === null && reviewedCount >= FLOW_MIN_REVIEWS_FOR_FATIGUE) {
    const firstHalf = recentReviews
      .slice(0, Math.floor(reviewedCount / 2))
      .map((r) => r.durationMs);
    effectiveBaseline = computeMedianRtMs(firstHalf, 3);
  }

  const recentDurations = windowSlice.slice(-8).map((r) => r.durationMs);
  const recentRt = computeMedianRtMs(recentDurations, 3);

  const rtRatio =
    effectiveBaseline !== null && recentRt !== null
      ? round6(clampNumber(recentRt / effectiveBaseline, RT_FLUENCY_MIN_RATIO, RT_FLUENCY_MAX_RATIO))
      : 1;

  if (reviewedCount < FLOW_MIN_REVIEWS_FOR_FATIGUE) {
    return {
      fatigued: false,
      rollingAccuracy,
      rtRatio,
      reviewedCount,
      suggestion: null,
    };
  }

  const tail3 = windowSlice.slice(-3);
  const acuteLapseStreak = tail3.length === 3 && tail3.every((r) => r.rating === 1);
  const dualDegradation = rollingAccuracy < 0.72 && rtRatio >= 1.35;
  const severeAccuracyDrop = rollingAccuracy < 0.58;
  const sustainedSlowdown = reviewedCount >= 15 && rtRatio >= 1.65 && rollingAccuracy < 0.85;

  const fatigued = acuteLapseStreak || dualDegradation || severeAccuracyDrop || sustainedSlowdown;

  let suggestion: string | null = null;
  if (fatigued) {
    if (rtRatio >= 1.45 && rollingAccuracy < 0.75) {
      suggestion = '反应耗时上升且准确率回落，建议小憩 2 分钟或先切回轻松阅读';
    } else if (severeAccuracyDrop || acuteLapseStreak) {
      suggestion = '近期连续失误偏多，可暂歇片刻或按 H 使用渐进提示减轻检索负荷';
    } else {
      suggestion = '专注节奏放缓，可小憩 2 分钟或按需调整本轮节奏';
    }
  }

  return {
    fatigued,
    rollingAccuracy,
    rtRatio,
    reviewedCount,
    suggestion,
  };
}
