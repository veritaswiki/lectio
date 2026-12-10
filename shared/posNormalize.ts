import type { PosStyleGroup, PosTag } from './types.ts';

export const ALL_POS_TAGS: readonly PosTag[] = [
  'noun',
  'verb',
  'adj',
  'adv',
  'prep',
  'conj',
  'pron',
];

export interface PosMeta {
  tag: PosTag;
  short: string;
  zh: string;
  en: string;
  cssVar: string;
}

export const POS_META: Record<PosTag, PosMeta> = {
  noun: { tag: 'noun', short: 'n.', zh: '名词', en: 'Noun', cssVar: '--pos-noun' },
  verb: { tag: 'verb', short: 'v.', zh: '动词', en: 'Verb', cssVar: '--pos-verb' },
  adj: { tag: 'adj', short: 'adj.', zh: '形容词', en: 'Adjective', cssVar: '--pos-adj' },
  adv: { tag: 'adv', short: 'adv.', zh: '副词', en: 'Adverb', cssVar: '--pos-adv' },
  prep: { tag: 'prep', short: 'prep.', zh: '介词', en: 'Preposition', cssVar: '--pos-prep' },
  conj: { tag: 'conj', short: 'conj.', zh: '连词', en: 'Conjunction', cssVar: '--pos-conj' },
  pron: { tag: 'pron', short: 'pron.', zh: '代词', en: 'Pronoun', cssVar: '--pos-pron' },
};

export const ALL_POS_STYLE_GROUPS: readonly PosStyleGroup[] = [
  'noun',
  'verb',
  'verb_vt',
  'verb_vi',
  'adj',
  'adv',
  'prep',
  'conj',
  'pron',
];

export interface PosStyleMeta {
  group: PosStyleGroup;
  coreTag: PosTag;
  short: string;
  zh: string;
  en: string;
  cssVar: string;
  lineStyle: 'solid' | 'dashed';
}

export const POS_STYLE_META: Record<PosStyleGroup, PosStyleMeta> = {
  noun: { group: 'noun', coreTag: 'noun', short: 'n.', zh: '名词', en: 'Noun', cssVar: '--pos-noun', lineStyle: 'solid' },
  verb: { group: 'verb', coreTag: 'verb', short: 'v.', zh: '动词', en: 'Verb', cssVar: '--pos-verb', lineStyle: 'solid' },
  verb_vt: { group: 'verb_vt', coreTag: 'verb', short: 'vt.', zh: '及物动词', en: 'Transitive Verb', cssVar: '--pos-verb-vt', lineStyle: 'solid' },
  verb_vi: { group: 'verb_vi', coreTag: 'verb', short: 'vi.', zh: '不及物动词', en: 'Intransitive Verb', cssVar: '--pos-verb-vi', lineStyle: 'dashed' },
  adj: { group: 'adj', coreTag: 'adj', short: 'adj.', zh: '形容词', en: 'Adjective', cssVar: '--pos-adj', lineStyle: 'solid' },
  adv: { group: 'adv', coreTag: 'adv', short: 'adv.', zh: '副词', en: 'Adverb', cssVar: '--pos-adv', lineStyle: 'solid' },
  prep: { group: 'prep', coreTag: 'prep', short: 'prep.', zh: '介词', en: 'Preposition', cssVar: '--pos-prep', lineStyle: 'solid' },
  conj: { group: 'conj', coreTag: 'conj', short: 'conj.', zh: '连词', en: 'Conjunction', cssVar: '--pos-conj', lineStyle: 'solid' },
  pron: { group: 'pron', coreTag: 'pron', short: 'pron.', zh: '代词', en: 'Pronoun', cssVar: '--pos-pron', lineStyle: 'solid' },
};

const POS_TOKEN_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:v\.?t\.?|transitive(?:\s+verb)?)$/, 'vt.'],
  [/^(?:v\.?i\.?|intransitive(?:\s+verb)?)$/, 'vi.'],
  [/^(?:v\.?|verb|link\.?\s*v\.?|v\.?\s*link|linking\s+verb)$/, 'v.'],
  [/^(?:n\.?|noun|pl\.?|n\.?\s*pl\.?)$/, 'n.'],
  [/^(?:adj\.?|a\.?|adjective)$/, 'adj.'],
  [/^(?:adv\.?|ad\.?|adverb)$/, 'adv.'],
  [/^(?:prep\.?|preposition)$/, 'prep.'],
  [/^(?:conj\.?|conjunction)$/, 'conj.'],
  [/^(?:pron\.?|pronoun)$/, 'pron.'],
  [/^(?:phrase|phr\.?|idiom|短语|词组|习语)$/, 'phrase'],
  [/^(?:art\.?|article)$/, 'art.'],
  [/^(?:num\.?|numeral)$/, 'num.'],
  [/^(?:int\.?|interj\.?|interjection|excl\.?)$/, 'int.'],
  [/^(?:abbr\.?|abbrev\.?|abbreviation)$/, 'abbr.'],
  [/^(?:aux\.?|aux\.?\s*v\.?|auxiliary(?:\s+verb)?)$/, 'aux.'],
  [/^(?:modal\.?|modal\s+v\.?|modal\s+verb|mod\.?)$/, 'modal'],
  [/^(?:det\.?|determiner)$/, 'det.'],
  [/^(?:pref\.?|prefix)$/, 'pref.'],
  [/^(?:suff\.?|suffix)$/, 'suff.'],
];

const COMPOUND_VT_VI_RE =
  /^(?:v\.?t\.?\s*(?:&|\/|and)\s*v\.?i\.?|v\.?i\.?\s*(?:&|\/|and)\s*v\.?t\.?|v\.?\s*t\.?\s*&\s*i\.?)$/i;

const SHORT_TO_STYLE_GROUP = new Map<string, PosStyleGroup>([
  ['n.', 'noun'],
  ['v.', 'verb'],
  ['vt.', 'verb_vt'],
  ['vi.', 'verb_vi'],
  ['adj.', 'adj'],
  ['adv.', 'adv'],
  ['prep.', 'prep'],
  ['conj.', 'conj'],
  ['pron.', 'pron'],
]);

function normalizeSinglePosToken(token: string): string {
  const clean = token.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return '';
  for (const [pattern, normalized] of POS_TOKEN_RULES) {
    if (pattern.test(clean)) return normalized;
  }
  return '';
}

export function normalizePosShort(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed || /^[【\[（(]/.test(trimmed) || /[【】]/.test(trimmed)) return '';

  const stripped = trimmed.replace(/\s*(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）)\s*$/g, '').trim();
  if (!stripped) return '';
  if (COMPOUND_VT_VI_RE.test(stripped)) return 'v.';

  const direct = normalizeSinglePosToken(stripped);
  if (direct) return direct;

  if (/[&/,]/.test(stripped)) {
    const parts = stripped.split(/[&/,]+/).map(normalizeSinglePosToken).filter(Boolean);
    if (parts.length > 0) {
      const uniqueParts = new Set(parts);
      return uniqueParts.has('vt.') && uniqueParts.has('vi.') ? 'v.' : parts[0]!;
    }
  }

  return '';
}

export function posShortToStyleGroup(rawPos: string | null | undefined): PosStyleGroup | null {
  return SHORT_TO_STYLE_GROUP.get(normalizePosShort(rawPos)) ?? null;
}

export function posStyleGroupToCoreTag(group: PosStyleGroup): PosTag {
  return group === 'verb_vt' || group === 'verb_vi' ? 'verb' : group;
}
