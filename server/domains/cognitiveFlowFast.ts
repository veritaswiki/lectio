import { unwrapClozeText } from '../../shared/cognitiveHintsAndFlow.ts';
import {
  computeCognitivePriorityScore,
  type CognitiveDispersionOptions,
  type CognitiveFlowOptions,
  type CognitiveQueueCard,
} from '../../shared/cognitiveScheduler.ts';
import { clampNumber } from '../../shared/constants.ts';
import { isStopword } from '../../shared/vocab.ts';

interface FastLexicalSignature {
  readonly content: Int32Array;
  readonly contentMask: number;
  readonly answer: Int32Array;
  readonly answerMask: number;
}

const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_RE = /[a-z]+(?:['’\-][a-z]+)*/g;
const MAX_SIG_CACHE = 4096;
const MAX_TOKEN_DICT = 65536;

const tokenDict = new Map<string, number>();
let nextTokenId = 1;
const sigCache = new Map<string, FastLexicalSignature>();

function internToken(tok: string): number {
  const existing = tokenDict.get(tok);
  if (existing !== undefined) return existing;
  const id = nextTokenId;
  nextTokenId += 1;
  tokenDict.set(tok, id);
  return id;
}

const sanitizeBoundedInt = (v: number | null | undefined, fb: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.trunc(v))) : fb;
const sanitizeNonNegInt = (v: number | null | undefined, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : fb;
const sanitizeFinite = (v: number | null | undefined, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fb;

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

function addCharBigramIds(target: Set<number>, token: string): void {
  const chars = Array.from(token);
  if (chars.length === 0) return;
  if (chars.length === 1) {
    target.add(internToken(chars[0]!));
    return;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    target.add(internToken(`${chars[i]}${chars[i + 1]}`));
  }
}

function packSortedIds(set: Set<number>): { arr: Int32Array; mask: number } {
  const arr = new Int32Array(set.size);
  let i = 0;
  let mask = 0;
  for (const id of set) {
    arr[i] = id;
    mask |= 1 << (id & 31);
    i += 1;
  }
  if (arr.length > 1) arr.sort();
  return { arr, mask };
}

function getFastLexicalSignature(card: Pick<CognitiveQueueCard, 'front' | 'back'>): FastLexicalSignature {
  const back = card.back ?? '';
  const cacheKey = `${card.front}\0${back}`;
  const cached = sigCache.get(cacheKey);
  if (cached !== undefined) {
    if (sigCache.size >= MAX_SIG_CACHE) {
      sigCache.delete(cacheKey);
      sigCache.set(cacheKey, cached);
    }
    return cached;
  }
  if (tokenDict.size >= MAX_TOKEN_DICT) {
    tokenDict.clear();
    sigCache.clear();
    nextTokenId = 1;
  } else if (sigCache.size >= MAX_SIG_CACHE) {
    const oldestKey = sigCache.keys().next().value;
    if (oldestKey !== undefined) sigCache.delete(oldestKey);
  }

  const contentSet = new Set<number>();
  const answerSet = new Set<number>();
  const cleanFront = unwrapClozeText(card.front);
  const cleanBack = unwrapClozeText(back);
  const combined = `${cleanFront} ${cleanBack}`.toLowerCase();

  LATIN_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LATIN_WORD_RE.exec(combined)) !== null) {
    const w = m[0];
    if (w.length < 3 || isStopword(w)) continue;
    contentSet.add(internToken(lightEnglishStem(w)));
  }
  CJK_RUN_RE.lastIndex = 0;
  while ((m = CJK_RUN_RE.exec(combined)) !== null) {
    addCharBigramIds(contentSet, m[0]);
  }

  const cleanAnswer = cleanBack.toLowerCase();
  if (cleanAnswer.length > 0 && cleanAnswer.length <= 36) {
    CJK_RUN_RE.lastIndex = 0;
    let cjkMatched = false;
    while ((m = CJK_RUN_RE.exec(cleanAnswer)) !== null) {
      cjkMatched = true;
      addCharBigramIds(answerSet, m[0]);
    }
    if (!cjkMatched) {
      const latinTokens = cleanAnswer.match(LATIN_WORD_RE) ?? [];
      if (latinTokens.length >= 1 && latinTokens.length <= 3) {
        for (let i = 0; i < latinTokens.length; i += 1) {
          const tok = latinTokens[i]!;
          if (tok.length >= 3) addCharBigramIds(answerSet, tok);
        }
      }
    }
  }

  const packedContent = packSortedIds(contentSet);
  const packedAnswer = packSortedIds(answerSet);
  const sig: FastLexicalSignature = {
    content: packedContent.arr,
    contentMask: packedContent.mask,
    answer: packedAnswer.arr,
    answerMask: packedAnswer.mask,
  };
  sigCache.set(cacheKey, sig);
  return sig;
}

function jaccardInt32(
  a: Int32Array,
  aMask: number,
  b: Int32Array,
  bMask: number,
  minThreshold: number,
): number {
  const aLen = a.length;
  const bLen = b.length;
  if (aLen === 0 || bLen === 0 || (aMask & bMask) === 0) return 0;
  if (a === b) return 1;
  const small = aLen <= bLen ? a : b;
  const large = aLen <= bLen ? b : a;
  const sLen = small.length;
  const lLen = large.length;
  if (minThreshold > 0 && sLen < minThreshold * lLen) return 0;
  let i = 0;
  let j = 0;
  let intersection = 0;
  while (i < sLen && j < lLen) {
    const sv = small[i]!;
    const lv = large[j]!;
    if (sv === lv) {
      intersection += 1;
      i += 1;
      j += 1;
    } else if (sv < lv) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return intersection === 0 ? 0 : intersection / (aLen + bLen - intersection);
}

function signatureOverlapFast(a: FastLexicalSignature, b: FastLexicalSignature, minThreshold: number): number {
  const answerSim = jaccardInt32(a.answer, a.answerMask, b.answer, b.answerMask, minThreshold);
  const contentSim = jaccardInt32(
    a.content,
    a.contentMask,
    b.content,
    b.contentMask,
    answerSim > minThreshold ? answerSim : minThreshold,
  );
  return contentSim > answerSim ? contentSim : answerSim;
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

function interferencePenaltyFast(
  candidate: CognitiveQueueCard,
  candidateSig: FastLexicalSignature,
  recent: ReadonlyArray<{ card: CognitiveQueueCard; sig: FastLexicalSignature }>,
  minGap: number,
  lexicalThreshold: number,
): number {
  const rLen = recent.length;
  if (rLen === 0 || minGap <= 0) return 0;
  let penalty = 0;
  const lookback = rLen < minGap ? rLen : minGap;
  for (let offset = 0; offset < lookback; offset += 1) {
    const prev = recent[rLen - 1 - offset]!;
    const recency = (minGap - offset) / minGap;
    const prevCard = prev.card;
    if (candidate.extract_id && prevCard.extract_id && candidate.extract_id === prevCard.extract_id) {
      penalty += 4.2 * recency;
    } else if (
      (candidate.note_id && prevCard.note_id && candidate.note_id === prevCard.note_id) ||
      (candidate.numeric_note_id != null &&
        prevCard.numeric_note_id != null &&
        candidate.numeric_note_id === prevCard.numeric_note_id)
    ) {
      penalty += 3.0 * recency;
    }
    if (candidate.topic_id && prevCard.topic_id && candidate.topic_id === prevCard.topic_id) {
      penalty += 1.8 * recency;
    }
    const overlap = signatureOverlapFast(candidateSig, prev.sig, lexicalThreshold);
    if (overlap >= lexicalThreshold) penalty += 2.6 * overlap * recency;
  }
  return penalty;
}

export function disperseReviewQueueFast<T extends CognitiveQueueCard>(
  cards: ReadonlyArray<T>,
  opts?: CognitiveDispersionOptions & { seedHistory?: ReadonlyArray<T>; maxOutput?: number },
): T[] {
  const n = cards.length;
  if (n <= 1) return [...cards];
  const minGap = sanitizeBoundedInt(opts?.minGap, 3, 1, 64);
  const windowSize = sanitizeBoundedInt(opts?.windowSize, 24, 4, 256);
  const lexicalThreshold = clampNumber(sanitizeFinite(opts?.lexicalOverlapThreshold, 0.35), 0.1, 0.95);
  const targetCount = opts?.maxOutput !== undefined && opts.maxOutput > 0 ? Math.min(n, Math.trunc(opts.maxOutput)) : n;

  const pool = new Array<{ card: T; sig: FastLexicalSignature }>(n);
  for (let i = 0; i < n; i += 1) {
    const card = cards[i]!;
    pool[i] = { card, sig: getFastLexicalSignature(card) };
  }
  const placed: Array<{ card: T; sig: FastLexicalSignature }> = [];
  const seed = opts?.seedHistory;
  if (seed && seed.length > 0) {
    for (let i = Math.max(0, seed.length - minGap); i < seed.length; i += 1) {
      const card = seed[i]!;
      placed.push({ card, sig: getFastLexicalSignature(card) });
    }
  }

  const result: T[] = [];
  const used = new Uint8Array(n);
  let scanStart = 0;
  for (let step = 0; step < targetCount; step += 1) {
    while (scanStart < n && used[scanStart] === 1) scanStart += 1;
    let bestIndex = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    let inspected = 0;
    for (let idx = scanStart; idx < n && inspected < windowSize; idx += 1) {
      if (used[idx] === 1) continue;
      const rankCost = (inspected / windowSize) * 0.45;
      if (rankCost >= bestCost) break;
      const entry = pool[idx]!;
      const interf = interferencePenaltyFast(entry.card, entry.sig, placed, minGap, lexicalThreshold);
      const totalCost = interf + rankCost;
      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestIndex = idx;
        if (interf === 0) break;
      }
      inspected += 1;
    }
    if (bestIndex === -1) break;
    used[bestIndex] = 1;
    const chosen = pool[bestIndex]!;
    result.push(chosen.card);
    placed.push(chosen);
    if (placed.length > minGap) placed.shift();
  }
  return result;
}

export function orderForCognitiveFlowFast<T extends CognitiveQueueCard>(
  cards: ReadonlyArray<T>,
  opts?: CognitiveFlowOptions & { maxOutput?: number },
): T[] {
  const n = cards.length;
  if (n <= 1) return [...cards];
  const targetRetention = clampNumber(sanitizeFinite(opts?.targetRetention, 0.9), 0.7, 0.99);
  const maxWarmup = n >= 4 ? sanitizeNonNegInt(opts?.maxWarmupCards, 2) : 0;
  const minGap = sanitizeBoundedInt(opts?.minGap, 3, 1, 64);
  const windowSize = sanitizeBoundedInt(opts?.windowSize, 24, 4, 256);
  const lexicalThreshold = clampNumber(sanitizeFinite(opts?.lexicalOverlapThreshold, 0.35), 0.1, 0.95);
  const nowMs = sanitizeFinite(opts?.nowMs, Date.now());

  const warmups: T[] = [];
  const warmupIndices = new Set<number>();
  if (maxWarmup > 0) {
    const warmupCandidates: Array<{ card: T; index: number }> = [];
    for (let i = 0; i < n; i += 1) {
      const card = cards[i]!;
      if (sanitizeNonNegInt(card.reps, 0) === 0) continue;
      const r = effectiveCardRecall(card);
      if (r !== null && r >= 0.85 && r <= 0.95) warmupCandidates.push({ card, index: i });
    }
    warmupCandidates.sort((a, b) => {
      const distDiff = Math.abs((effectiveCardRecall(a.card) ?? 0.9) - 0.9) - Math.abs((effectiveCardRecall(b.card) ?? 0.9) - 0.9);
      if (Math.abs(distDiff) > 1e-6) return distDiff;
      const pa = sanitizeFinite(a.card.topic_id ? opts?.topicPriorityById?.get(a.card.topic_id) : undefined, 50);
      const pb = sanitizeFinite(b.card.topic_id ? opts?.topicPriorityById?.get(b.card.topic_id) : undefined, 50);
      if (pb !== pa) return pb - pa;
      const ca = sanitizeFinite(a.card.created_at, 0);
      const cb = sanitizeFinite(b.card.created_at, 0);
      return ca !== cb ? ca - cb : a.index - b.index;
    });
    const placedWarmups: Array<{ card: T; sig: FastLexicalSignature }> = [];
    for (let i = 0; i < warmupCandidates.length && warmups.length < maxWarmup; i += 1) {
      const cand = warmupCandidates[i]!;
      const sig = getFastLexicalSignature(cand.card);
      if (placedWarmups.length > 0 && interferencePenaltyFast(cand.card, sig, placedWarmups, minGap, lexicalThreshold) > 0) continue;
      warmups.push(cand.card);
      warmupIndices.add(cand.index);
      placedWarmups.push({ card: cand.card, sig });
      if (placedWarmups.length > minGap) placedWarmups.shift();
    }
  }

  const scored: Array<{ card: T; originalIndex: number; score: number }> = [];
  for (let i = 0; i < n; i += 1) {
    if (warmupIndices.has(i)) continue;
    const card = cards[i]!;
    const topicPriority = sanitizeFinite(card.topic_id ? opts?.topicPriorityById?.get(card.topic_id) : undefined, 50);
    scored.push({
      card,
      originalIndex: i,
      score: computeCognitivePriorityScore(card, { targetRetention, topicPriority, nowMs }),
    });
  }
  scored.sort((a, b) => (Math.abs(b.score - a.score) > 1e-6 ? b.score - a.score : a.originalIndex - b.originalIndex));

  const remainingLimit =
    opts?.maxOutput !== undefined && opts.maxOutput > 0
      ? Math.max(0, Math.trunc(opts.maxOutput) - warmups.length)
      : undefined;
  if (remainingLimit === 0) return warmups.slice(0, Math.trunc(opts!.maxOutput!));

  const scoredCards = new Array<T>(scored.length);
  for (let i = 0; i < scored.length; i += 1) scoredCards[i] = scored[i]!.card;
  const dispersed = disperseReviewQueueFast(scoredCards, {
    minGap,
    windowSize,
    lexicalOverlapThreshold: lexicalThreshold,
    seedHistory: warmups,
    maxOutput: remainingLimit,
  });
  return [...warmups, ...dispersed];
}
