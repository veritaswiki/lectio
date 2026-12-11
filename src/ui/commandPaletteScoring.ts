export type PaletteItemKind = 'recent' | 'document' | 'daily' | 'cloze' | 'note' | 'action';

export type PaletteMatchTier =
  | 'idle'
  | 'exact'
  | 'prefix'
  | 'acronym_exact'
  | 'acronym_prefix'
  | 'word_prefix'
  | 'substring'
  | 'keyword_prefix'
  | 'keyword_acronym'
  | 'keyword_substring'
  | 'snippet'
  | 'subsequence';

export interface PaletteScoreCandidate {
  id: string;
  label: string;
  kind: PaletteItemKind;
  keywords?: string;
  hint?: string;
  snippet?: string;
  isContextual?: boolean;
  recencyRank?: number;
}

export interface PaletteScoreResult {
  score: number;
  tier: PaletteMatchTier;
  matchedAcronym: boolean;
}

export type RankedPaletteItem<T extends PaletteScoreCandidate> = T & PaletteScoreResult;

export type PaletteNavAction = 'next' | 'prev' | 'first' | 'last';

const KIND_TIE_BONUS: Record<PaletteItemKind, number> = {
  recent: 16,
  daily: 12,
  cloze: 10,
  document: 8,
  action: 6,
  note: 4,
};

const COMPACT_STRIP_RE = /[\s\-_/·.:,()[\]（）【】]+/g;
const DAILY_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/;
const CLOZE_TOKEN_RE = /\{\{c\d+::/;

function splitTokens(raw: string): string[] {
  const expanded = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return expanded
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((tok) => tok.length > 0);
}

export function extractAcronym(text: string): string {
  const tokens = splitTokens(text);
  let out = '';
  for (const tok of tokens) {
    out += tok[0] ?? '';
  }
  return out;
}

function subsequencePenalty(hay: string, needle: string): number | null {
  if (!needle) return null;
  let hi = 0;
  let first = -1;
  let last = -1;
  for (let ni = 0; ni < needle.length; ni += 1) {
    const ch = needle[ni]!;
    const found = hay.indexOf(ch, hi);
    if (found < 0) return null;
    if (first < 0) first = found;
    last = found;
    hi = found + 1;
  }
  const span = Math.max(0, last - first + 1 - needle.length);
  return Math.min(40, span * 2 + first);
}

function computeTieBonus(candidate: PaletteScoreCandidate): number {
  let bonus = KIND_TIE_BONUS[candidate.kind] ?? 0;
  if (candidate.kind === 'recent' && candidate.recencyRank !== undefined) {
    bonus = Math.max(6, bonus - Math.min(10, Math.max(0, candidate.recencyRank)));
  }
  if (candidate.isContextual) {
    bonus += 18;
  }
  return bonus;
}

export function isDailyNoteLike(title: string, tags?: readonly string[]): boolean {
  if (DAILY_DATE_RE.test(title)) return true;
  if (tags && tags.some((t) => t.toLowerCase() === 'daily')) return true;
  return false;
}

export function isClozeCardLike(front: string, kind?: string): boolean {
  if (kind === 'cloze') return true;
  return CLOZE_TOKEN_RE.test(front);
}

export function scorePaletteCandidate(
  query: string,
  candidate: PaletteScoreCandidate,
): PaletteScoreResult | null {
  const q = query.trim().toLowerCase();
  const tieBonus = computeTieBonus(candidate);
  if (!q) {
    return {
      score: 100 + tieBonus,
      tier: 'idle',
      matchedAcronym: false,
    };
  }

  const label = candidate.label.trim().toLowerCase();
  const qCompact = q.replace(COMPACT_STRIP_RE, '');
  const labelCompact = label.replace(COMPACT_STRIP_RE, '');
  const labelTokens = splitTokens(candidate.label);
  const labelAcronym = extractAcronym(candidate.label);

  if (label === q || (qCompact.length > 0 && labelCompact === qCompact)) {
    return { score: 1200 + tieBonus, tier: 'exact', matchedAcronym: false };
  }

  if (label.startsWith(q) || (qCompact.length > 0 && labelCompact.startsWith(qCompact))) {
    const lenPenalty = Math.min(60, Math.max(0, label.length - q.length));
    return { score: 1040 - lenPenalty + tieBonus, tier: 'prefix', matchedAcronym: false };
  }

  if (qCompact.length >= 2 && labelAcronym.length >= 2) {
    if (labelAcronym === qCompact) {
      return { score: 920 + tieBonus, tier: 'acronym_exact', matchedAcronym: true };
    }
    if (labelAcronym.startsWith(qCompact)) {
      const lenPenalty = Math.min(40, (labelAcronym.length - qCompact.length) * 4);
      return { score: 840 - lenPenalty + tieBonus, tier: 'acronym_prefix', matchedAcronym: true };
    }
  }

  const wordPrefixIdx = labelTokens.findIndex((tok) => tok.startsWith(q) || (qCompact.length > 0 && tok.startsWith(qCompact)));
  if (wordPrefixIdx >= 0) {
    return {
      score: 760 - Math.min(40, wordPrefixIdx * 6) + tieBonus,
      tier: 'word_prefix',
      matchedAcronym: false,
    };
  }

  const subIdx = label.indexOf(q);
  if (subIdx >= 0) {
    return {
      score: 640 - Math.min(50, subIdx * 2) + tieBonus,
      tier: 'substring',
      matchedAcronym: false,
    };
  }

  const metaRaw = `${candidate.hint ?? ''} ${candidate.keywords ?? ''}`.trim();
  if (metaRaw.length > 0) {
    const metaLower = metaRaw.toLowerCase();
    const metaTokens = splitTokens(metaRaw);
    const metaAcronym = extractAcronym(metaRaw);
    const metaPrefixIdx = metaTokens.findIndex(
      (tok) => tok.startsWith(q) || (qCompact.length > 0 && tok.startsWith(qCompact)),
    );
    if (metaPrefixIdx >= 0) {
      return {
        score: 520 - Math.min(30, metaPrefixIdx * 4) + tieBonus,
        tier: 'keyword_prefix',
        matchedAcronym: false,
      };
    }
    if (qCompact.length >= 2 && metaAcronym.length >= 2 && metaAcronym.startsWith(qCompact)) {
      return {
        score: 460 + tieBonus,
        tier: 'keyword_acronym',
        matchedAcronym: true,
      };
    }
    if (metaLower.includes(q)) {
      return {
        score: 340 + tieBonus,
        tier: 'keyword_substring',
        matchedAcronym: false,
      };
    }
  }

  const snippet = candidate.snippet?.trim().toLowerCase() ?? '';
  if (snippet.length > 0 && snippet.includes(q)) {
    return {
      score: 220 + tieBonus,
      tier: 'snippet',
      matchedAcronym: false,
    };
  }

  if (qCompact.length >= 2) {
    const penalty = subsequencePenalty(labelCompact, qCompact);
    if (penalty !== null) {
      return {
        score: 140 - penalty + tieBonus,
        tier: 'subsequence',
        matchedAcronym: false,
      };
    }
  }

  return null;
}

export function rankPaletteItems<T extends PaletteScoreCandidate>(
  query: string,
  items: readonly T[],
  limit?: number,
): Array<RankedPaletteItem<T>> {
  const scored: Array<RankedPaletteItem<T>> = [];
  for (const item of items) {
    const res = scorePaletteCandidate(query, item);
    if (!res) continue;
    scored.push({ ...item, ...res });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.label.length !== b.label.length) return a.label.length - b.label.length;
    return a.id.localeCompare(b.id);
  });
  return limit !== undefined && limit >= 0 ? scored.slice(0, limit) : scored;
}

export function stepPaletteSelection(
  currentKey: string | null,
  keys: readonly string[],
  action: PaletteNavAction,
): string | null {
  if (keys.length === 0) return null;
  if (action === 'first') return keys[0] ?? null;
  if (action === 'last') return keys[keys.length - 1] ?? null;
  const idx = currentKey ? keys.indexOf(currentKey) : -1;
  if (idx < 0) {
    return action === 'prev' ? (keys[keys.length - 1] ?? null) : (keys[0] ?? null);
  }
  const delta = action === 'next' ? 1 : -1;
  const nextIdx = (idx + delta + keys.length) % keys.length;
  return keys[nextIdx] ?? null;
}
