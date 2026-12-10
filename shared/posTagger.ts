import { vocabLookupKeys } from './lemmatizer.ts';
import {
  ADJ_ENDING_LY,
  ARTICLES_AND_SKIP,
  BE_AND_LINKING_VERBS,
  COMMON_ADJECTIVES,
  COMMON_ADVERBS,
  COMMON_NOUNS,
  COMMON_VERBS,
  CONJUNCTIONS,
  DETERMINERS,
  MODALS_AND_AUX_BEFORE_VERB,
  PREPOSITIONS,
  PRONOUNS,
  SUBJECT_PRONOUNS,
} from './posLexicons.ts';
import { posStyleGroupToCoreTag } from './posNormalize.ts';
import type { PosStyleGroup, PosTag } from './types.ts';
import { lookupOfflineDictPos, stemEnglish } from './vocabDict.ts';

export {
  ALL_POS_STYLE_GROUPS,
  ALL_POS_TAGS,
  normalizePosShort,
  POS_META,
  POS_STYLE_META,
  posShortToStyleGroup,
  posStyleGroupToCoreTag,
} from './posNormalize.ts';
export type { PosMeta, PosStyleMeta } from './posNormalize.ts';

const DICT_POS_RULES: ReadonlyArray<readonly [RegExp, string, PosTag]> = [
  [/(^|[/,\s])n\./, 'n', 'noun'],
  [/(^|[/,\s])(v|vt|vi)\./, 'v', 'verb'],
  [/(^|[/,\s])adj\./, 'adj', 'adj'],
  [/(^|[/,\s])adv\./, 'adv', 'adv'],
  [/(^|[/,\s])prep\./, 'prep', 'prep'],
  [/(^|[/,\s])conj\./, 'conj', 'conj'],
  [/(^|[/,\s])pron\./, 'pron', 'pron'],
];

const TOKEN_RE = /([A-Za-z][A-Za-z'’-]*|[^A-Za-z]+)/g;

interface TagContext {
  afterModalOrTo: boolean;
  afterDeterminer: boolean;
  afterBe: boolean;
  afterSubjPron: boolean;
  nextLower: string | undefined;
}

export interface PosSegment {
  kind: 'plain' | 'word';
  text: string;
  pos?: PosTag;
}

export interface PosStyleSegment {
  kind: 'plain' | 'word';
  text: string;
  pos?: PosTag;
  posGroup?: PosStyleGroup;
}

function mapDictPosToCandidates(rawPos: string | undefined): PosTag[] {
  if (!rawPos) return [];
  const lower = rawPos.toLowerCase();
  const out: PosTag[] = [];
  for (const [pattern, exact, tag] of DICT_POS_RULES) {
    if (pattern.test(lower) || lower === exact) out.push(tag);
  }
  return out;
}

function suffixPos(lower: string): PosTag | null {
  if (lower.length < 4) return null;
  if (lower.endsWith('ly')) return ADJ_ENDING_LY.has(lower) ? 'adj' : 'adv';
  if (
    /(?:tion|sion|ment|ness|ity|ance|ence|ship|ism|ist|ology|graphy|dom|hood|ture|sure|ery|ory)$/.test(
      lower,
    )
  ) {
    return lower.endsWith('ory') && lower.length <= 7 ? null : 'noun';
  }
  if (/(?:ous|ful|less|able|ible|ive|ical|ic|ish|esque|ward)$/.test(lower)) return 'adj';
  if (lower.endsWith('al') && lower.length >= 5) return 'adj';
  if (/(?:ize|ise|ify)$/.test(lower) && lower.length >= 5) return 'verb';
  return null;
}

function looksLikelyNoun(lower: string | undefined): boolean {
  if (!lower) return false;
  if (COMMON_NOUNS.has(lower) || suffixPos(lower) === 'noun') return true;
  const cands = mapDictPosToCandidates(lookupOfflineDictPos(lower));
  return cands.includes('noun') && !cands.includes('verb');
}

function disambiguateContextualPos(
  hasVerb: boolean,
  hasAdj: boolean,
  hasNoun: boolean,
  ctx: TagContext,
): PosTag | null {
  if ((ctx.afterModalOrTo || ctx.afterSubjPron) && hasVerb) return 'verb';
  if (ctx.afterDeterminer) {
    if (hasAdj && looksLikelyNoun(ctx.nextLower)) return 'adj';
    if (hasNoun) return 'noun';
    if (hasAdj) return 'adj';
  }
  if (ctx.afterBe && hasAdj) return 'adj';
  return null;
}

export function tagEnglishWord(
  rawWord: string,
  prevLower?: string,
  nextLower?: string,
  isSentenceStart = false,
): PosTag | null {
  if (!rawWord || !/^[A-Za-z][A-Za-z'’-]*$/.test(rawWord)) return null;
  const clean = rawWord.replace(/’/g, "'");
  const lower = clean.toLowerCase();
  if ((lower.length === 1 && lower !== 'i') || ARTICLES_AND_SKIP.has(lower)) return null;

  if (lower.endsWith("n't")) return 'verb';
  if (lower.endsWith("'s")) {
    const stem = lower.slice(0, -2);
    return SUBJECT_PRONOUNS.has(stem) ||
      stem === 'that' ||
      stem === 'there' ||
      stem === 'what' ||
      stem === 'who'
      ? 'pron'
      : 'noun';
  }
  if (
    lower.endsWith("'re") ||
    lower.endsWith("'ve") ||
    lower.endsWith("'ll") ||
    lower.endsWith("'d") ||
    lower === "i'm"
  ) {
    return 'pron';
  }

  if (lower === 'that') {
    return prevLower && (COMMON_VERBS.has(prevLower) || BE_AND_LINKING_VERBS.has(prevLower))
      ? 'conj'
      : 'pron';
  }
  if (lower === 'to') return 'prep';
  if (CONJUNCTIONS.has(lower)) return 'conj';
  if (PREPOSITIONS.has(lower)) return 'prep';
  if (PRONOUNS.has(lower)) {
    return lower === 'one' && prevLower && DETERMINERS.has(prevLower) ? 'noun' : 'pron';
  }

  const inVerb = COMMON_VERBS.has(lower);
  const inAdj = COMMON_ADJECTIVES.has(lower);
  const inAdv = COMMON_ADVERBS.has(lower);
  const inNoun = COMMON_NOUNS.has(lower);
  const ctx: TagContext = {
    afterModalOrTo: Boolean(prevLower && MODALS_AND_AUX_BEFORE_VERB.has(prevLower)),
    afterDeterminer: Boolean(prevLower && DETERMINERS.has(prevLower)),
    afterBe: Boolean(prevLower && BE_AND_LINKING_VERBS.has(prevLower)),
    afterSubjPron: Boolean(prevLower && SUBJECT_PRONOUNS.has(prevLower)),
    nextLower,
  };

  if (inAdv && !inAdj && !inVerb && !inNoun) return 'adv';
  if (inVerb && !inNoun && !inAdj) return 'verb';
  if (inAdj && !inNoun && !inVerb) return 'adj';
  if (inNoun && !inVerb && !inAdj) return 'noun';

  if (inVerb || inAdj || inNoun || inAdv) {
    const contextual = disambiguateContextualPos(inVerb, inAdj, inNoun, ctx);
    if (contextual) return contextual;
    if (inAdv && (ctx.afterBe || (nextLower && COMMON_ADJECTIVES.has(nextLower)))) return 'adv';
    if (inVerb) return 'verb';
    if (inAdj) return 'adj';
    if (inNoun) return 'noun';
    return 'adv';
  }

  const dictCands = mapDictPosToCandidates(lookupOfflineDictPos(lower));
  if (dictCands.length === 1) {
    const single = dictCands[0]!;
    return single === 'noun' && ctx.afterModalOrTo && lower.endsWith('e') ? 'verb' : single;
  }
  if (dictCands.length > 1) {
    const contextual = disambiguateContextualPos(
      dictCands.includes('verb'),
      dictCands.includes('adj'),
      dictCands.includes('noun'),
      ctx,
    );
    return contextual ?? dictCands[0]!;
  }

  if (lower.endsWith('ing') && lower.length >= 5) {
    if (ctx.afterBe || ctx.afterSubjPron) return 'verb';
    if (ctx.afterDeterminer) return looksLikelyNoun(nextLower) ? 'adj' : 'noun';
    return 'verb';
  }
  if (lower.endsWith('ed') && lower.length >= 4) {
    if (ctx.afterDeterminer && looksLikelyNoun(nextLower)) return 'adj';
    if (ctx.afterBe && !nextLower?.startsWith('by')) return 'adj';
    return 'verb';
  }
  const suf = suffixPos(lower);
  if (suf) return suf;
  if (!isSentenceStart && /^[A-Z][a-z]+$/.test(clean)) return 'noun';
  if (ctx.afterModalOrTo || ctx.afterSubjPron) return 'verb';
  if (ctx.afterDeterminer) return looksLikelyNoun(nextLower) ? 'adj' : 'noun';
  if (ctx.afterBe) return 'adj';
  if (
    lower.endsWith('s') &&
    lower.length >= 4 &&
    !lower.endsWith('ss') &&
    !lower.endsWith('us') &&
    !lower.endsWith('is')
  ) {
    return ctx.afterSubjPron ? 'verb' : 'noun';
  }
  return 'noun';
}

function lookupPosOverride(
  token: string,
  posOverrides?: ReadonlyMap<string, PosStyleGroup>,
): PosStyleGroup | null {
  if (!posOverrides || posOverrides.size === 0) return null;
  const lower = token.toLowerCase().replace(/^['’-]+|['’-]+$/g, '');
  if (!lower) return null;
  const exact = posOverrides.get(lower);
  if (exact) return exact;
  if (ARTICLES_AND_SKIP.has(lower) || lower.length < 3) return null;

  for (const candidate of vocabLookupKeys(lower)) {
    if (candidate !== lower) {
      const hit = posOverrides.get(candidate);
      if (hit) return hit;
    }
  }
  for (const stem of stemEnglish(lower)) {
    if (stem !== lower) {
      const hit = posOverrides.get(stem);
      if (hit) return hit;
    }
  }
  return null;
}

function gapBetween(rawTokens: readonly string[], fromExclusive: number, toExclusive: number): string {
  const count = toExclusive - fromExclusive - 1;
  if (count <= 0) return '';
  if (count === 1) return rawTokens[fromExclusive + 1]!;
  return rawTokens.slice(fromExclusive + 1, toExclusive).join('');
}

function pushPlain<T extends { kind: 'plain' | 'word'; text: string }>(out: T[], text: string): void {
  const prev = out[out.length - 1];
  if (prev && prev.kind === 'plain') prev.text += text;
  else out.push({ kind: 'plain', text } as T);
}

function segmentTokens<T extends { kind: 'plain' | 'word'; text: string }>(
  text: string,
  resolveWord: (tok: string, prevLower: string | undefined, nextLower: string | undefined, prevBoundary: boolean) => T | null,
): T[] {
  if (!text || !/[A-Za-z]/.test(text)) {
    return text ? ([{ kind: 'plain', text }] as T[]) : [];
  }
  const rawTokens = text.match(TOKEN_RE);
  if (!rawTokens) return [{ kind: 'plain', text }] as T[];

  const wordIndices: number[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (/^[A-Za-z]/.test(rawTokens[i]!)) wordIndices.push(i);
  }

  const out: T[] = [];
  let wordPosInList = 0;
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]!;
    if (!/^[A-Za-z]/.test(tok)) {
      pushPlain(out, tok);
      continue;
    }
    const prevWordIdx = wordPosInList > 0 ? wordIndices[wordPosInList - 1] : undefined;
    const nextWordIdx = wordPosInList + 1 < wordIndices.length ? wordIndices[wordPosInList + 1] : undefined;
    const prevGap = prevWordIdx !== undefined ? gapBetween(rawTokens, prevWordIdx, i) : '';
    const nextGap = nextWordIdx !== undefined ? gapBetween(rawTokens, i, nextWordIdx) : '';
    const prevBoundary = prevWordIdx === undefined || /[.!?\n;:]/.test(prevGap);
    const nextBoundary = nextWordIdx === undefined || /[.!?\n;:,]/.test(nextGap);
    const prevLower = prevBoundary ? undefined : rawTokens[prevWordIdx!]!.toLowerCase();
    const nextLower = nextBoundary ? undefined : rawTokens[nextWordIdx!]!.toLowerCase();
    wordPosInList += 1;

    const seg = resolveWord(tok, prevLower, nextLower, prevBoundary);
    if (seg) out.push(seg);
    else pushPlain(out, tok);
  }
  return out;
}

export function segmentTextWithPos(
  text: string,
  enabledTags?: ReadonlySet<PosTag>,
): PosSegment[] {
  return segmentTokens<PosSegment>(text, (tok, prevLower, nextLower, prevBoundary) => {
    const pos = tagEnglishWord(tok, prevLower, nextLower, prevBoundary);
    return pos && (!enabledTags || enabledTags.has(pos)) ? { kind: 'word', text: tok, pos } : null;
  });
}

export function segmentTextWithPosStyle(
  text: string,
  enabledTags?: ReadonlySet<PosTag>,
  posOverrides?: ReadonlyMap<string, PosStyleGroup>,
): PosStyleSegment[] {
  return segmentTokens<PosStyleSegment>(text, (tok, prevLower, nextLower, prevBoundary) => {
    const resolvedGroup: PosStyleGroup | null =
      lookupPosOverride(tok, posOverrides) ?? tagEnglishWord(tok, prevLower, nextLower, prevBoundary);
    const coreTag = resolvedGroup ? posStyleGroupToCoreTag(resolvedGroup) : null;
    return resolvedGroup && coreTag && (!enabledTags || enabledTags.has(coreTag))
      ? { kind: 'word', text: tok, pos: coreTag, posGroup: resolvedGroup }
      : null;
  });
}
