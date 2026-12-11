import { plainText } from '../../shared/parser.ts';
import type { AtomicNote, Topic, VocabWord } from '../../shared/types.ts';
import { escapeRegExp } from './dom.ts';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from './storage.ts';

export interface RecentVisitItem {
  kind: 'topic' | 'note';
  id: string;
  title: string;
  visitedAt: number;
}

const MAX_RECENT_ITEMS = 8;
const MAX_LCS_TOKENS = 256;
const ASCII_WORD_RE = /^[a-z0-9\s-]+$/i;
const RECALL_TOKEN_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[a-zA-Z0-9'-]+/g;
const EN_ALPHA_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

const buildExcerpt = (text: string, start: number, end: number, normalizeWs = false): string => {
  const slice = text.slice(start, end);
  return `${start > 0 ? '…' : ''}${normalizeWs ? slice.replace(/\s+/g, ' ').trim() : slice}${end < text.length ? '…' : ''}`;
};

export function pushRecentItem(
  list: readonly RecentVisitItem[],
  item: Omit<RecentVisitItem, 'visitedAt'> & { visitedAt?: number },
  limit = MAX_RECENT_ITEMS,
): RecentVisitItem[] {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0) return [];
  const title = item.title.trim();
  if (!item.id || !title) return [...list];
  const visitedAt = typeof item.visitedAt === 'number' && Number.isFinite(item.visitedAt) ? item.visitedAt : Date.now();
  const entry: RecentVisitItem = { kind: item.kind, id: item.id, title, visitedAt };
  return [entry, ...list.filter((x) => !(x.kind === entry.kind && x.id === entry.id))].slice(0, cap);
}

export function loadRecentVisits(): RecentVisitItem[] {
  const parsed = readStorageJson<unknown>(STORAGE_KEYS.recentVisits);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((x): x is RecentVisitItem => {
      if (!x || typeof x !== 'object') return false;
      const item = x as Partial<RecentVisitItem>;
      return (
        (item.kind === 'topic' || item.kind === 'note') &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        typeof item.title === 'string' &&
        item.title.trim().length > 0
      );
    })
    .slice(0, MAX_RECENT_ITEMS);
}

export const saveRecentVisits = (list: readonly RecentVisitItem[]): void => {
  writeStorageJson(STORAGE_KEYS.recentVisits, list.slice(0, MAX_RECENT_ITEMS));
};

export interface BlockSearchHit {
  blockIndex: number;
  count: number;
  snippet: string;
}

export function searchBlocksInDocument(
  blocks: readonly string[],
  rawQuery: string,
): { totalMatches: number; hits: BlockSearchHit[] } {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return { totalMatches: 0, hits: [] };
  const hits: BlockSearchHit[] = [];
  let totalMatches = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const text = plainText(blocks[i] ?? '');
    const lower = text.toLowerCase();
    let count = 0;
    let firstAt = -1;
    for (let at = lower.indexOf(needle, 0); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
      if (firstAt < 0) firstAt = at;
      count += 1;
    }
    if (count > 0) {
      totalMatches += count;
      hits.push({
        blockIndex: i,
        count,
        snippet: buildExcerpt(text, Math.max(0, firstAt - 18), Math.min(text.length, firstAt + needle.length + 34)),
      });
    }
  }
  return { totalMatches, hits };
}

export function estimateRemainingMinutes(totalEstMinutes: number, scrollRatio: number): number {
  if (!Number.isFinite(totalEstMinutes) || totalEstMinutes <= 0) return 0;
  const ratio = Number.isFinite(scrollRatio) ? Math.min(1, Math.max(0, scrollRatio)) : 0;
  if (totalEstMinutes <= 1) return ratio >= 0.92 ? 0 : 1;
  return ratio >= 0.96 ? 0 : Math.max(1, Math.round(totalEstMinutes * (1 - ratio)));
}

export interface RecallDiffToken {
  text: string;
  kind: 'match' | 'missing' | 'extra';
}

export interface RecallDiffResult {
  tokens: RecallDiffToken[];
  accuracy: number;
  exact: boolean;
}

const tokenizeForRecall = (text: string): string[] => {
  const clean = text.trim();
  return clean ? (clean.match(RECALL_TOKEN_RE) ?? [clean]) : [];
};

export function diffRecallAnswer(expectedRaw: string, typedRaw: string): RecallDiffResult {
  const expTokens = tokenizeForRecall(plainText(expectedRaw).trim()).slice(0, MAX_LCS_TOKENS);
  const typTokens = tokenizeForRecall(typedRaw.trim()).slice(0, MAX_LCS_TOKENS);
  if (expTokens.length === 0) return { tokens: [], accuracy: 1, exact: true };
  if (typTokens.length === 0) {
    return { tokens: expTokens.map((text) => ({ text, kind: 'missing' as const })), accuracy: 0, exact: false };
  }

  const m = expTokens.length;
  const n = typTokens.length;
  const expLower = expTokens.map((t) => t.toLowerCase());
  const typLower = typTokens.map((t) => t.toLowerCase());
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);

  for (let i = m - 1; i >= 0; i -= 1) {
    const ei = expLower[i];
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[row + j] = ei === typLower[j]
        ? (dp[nextRow + j + 1] ?? 0) + 1
        : Math.max(dp[nextRow + j] ?? 0, dp[row + j + 1] ?? 0);
    }
  }

  const tokens: RecallDiffToken[] = [];
  let i = 0;
  let j = 0;
  let matchedCount = 0;
  let extraCount = 0;
  while (i < m && j < n) {
    if (expLower[i] === typLower[j]) {
      tokens.push({ text: expTokens[i] ?? '', kind: 'match' });
      matchedCount += 1;
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
      tokens.push({ text: expTokens[i] ?? '', kind: 'missing' });
      i += 1;
    } else {
      tokens.push({ text: typTokens[j] ?? '', kind: 'extra' });
      extraCount += 1;
      j += 1;
    }
  }
  while (i < m) tokens.push({ text: expTokens[i++] ?? '', kind: 'missing' });
  while (j < n) {
    tokens.push({ text: typTokens[j++] ?? '', kind: 'extra' });
    extraCount += 1;
  }

  const accuracy = Math.max(0, Math.min(1, matchedCount / Math.max(m, m + extraCount * 0.5)));
  return { tokens, accuracy, exact: matchedCount === m && extraCount === 0 };
}

export interface UnlinkedMention {
  sourceKind: 'note' | 'topic';
  sourceId: string;
  sourceTitle: string;
  snippet: string;
}

const stripWikiBracketed = (body: string): string =>
  body.replace(/\[\[[^\]]+\]\]/g, (m) => ' '.repeat(m.length));

const buildMentionRegex = (cleanTitle: string): RegExp => {
  const escaped = escapeRegExp(cleanTitle);
  return ASCII_WORD_RE.test(cleanTitle) ? new RegExp(`\\b${escaped}\\b`, 'i') : new RegExp(escaped, 'i');
};

export function findUnlinkedMentions(
  target: Pick<AtomicNote, 'id' | 'title'>,
  notes: readonly AtomicNote[],
  topics: readonly Topic[],
  limit = 12,
): UnlinkedMention[] {
  const title = target.title.trim();
  if (title.length < 2 || limit <= 0) return [];
  const lowerLinkPrefix = `[[${title.toLowerCase()}`;
  const re = buildMentionRegex(title);
  const out: UnlinkedMention[] = [];

  const scan = (sourceKind: 'note' | 'topic', sourceId: string, sourceTitle: string, body: string) => {
    if (!body || out.length >= limit || body.toLowerCase().includes(lowerLinkPrefix)) return;
    const hit = re.exec(stripWikiBracketed(body));
    if (!hit) return;
    out.push({
      sourceKind,
      sourceId,
      sourceTitle,
      snippet: buildExcerpt(body, Math.max(0, hit.index - 22), Math.min(body.length, hit.index + title.length + 38), true),
    });
  };

  for (const n of notes) if (n.id !== target.id) scan('note', n.id, n.title, n.body);
  for (const t of topics) if (!t.is_folder && t.body) scan('topic', t.id, t.title, t.body);
  return out;
}

export function wrapFirstUnlinkedMention(body: string, title: string): string | null {
  const cleanTitle = title.trim();
  if (cleanTitle.length < 2) return null;
  const match = buildMentionRegex(cleanTitle).exec(stripWikiBracketed(body));
  if (!match) return null;
  const idx = match.index;
  const matchedRaw = body.slice(idx, idx + match[0].length);
  const replacement = matchedRaw === cleanTitle ? `[[${cleanTitle}]]` : `[[${cleanTitle}|${matchedRaw}]]`;
  return `${body.slice(0, idx)}${replacement}${body.slice(idx + match[0].length)}`;
}

export type NoteSortMode = 'updated' | 'title' | 'cards' | 'links';

export function extractNoteTags(notes: readonly AtomicNote[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const n of notes) {
    const raw = (n.tags ?? '').trim();
    if (!raw) continue;
    const seen = new Set<string>();
    for (const part of raw.split(/[\s,，;；]+/)) {
      const clean = part.replace(/^#+/, '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { tag: clean, count: 1 });
    }
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
}

const NOTE_COMPARATORS: Record<NoteSortMode, (a: AtomicNote, b: AtomicNote) => number> = {
  title: (a, b) => a.title.localeCompare(b.title, 'zh-CN'),
  cards: (a, b) => b.generated_card_count - a.generated_card_count || b.updated_at - a.updated_at,
  links: (a, b) => b.links_in.length + b.links_out.length - (a.links_in.length + a.links_out.length) || b.updated_at - a.updated_at,
  updated: (a, b) => b.updated_at - a.updated_at,
};

export const sortNotes = (notes: readonly AtomicNote[], mode: NoteSortMode): AtomicNote[] =>
  [...notes].sort(NOTE_COMPARATORS[mode]);

export type VocabSortMode = 'freq' | 'recent' | 'level_asc' | 'alpha';

const VOCAB_COMPARATORS: Record<VocabSortMode, (a: VocabWord, b: VocabWord) => number> = {
  freq: (a, b) => b.occurrence_count - a.occurrence_count || b.updated_at - a.updated_at,
  level_asc: (a, b) => a.level - b.level || b.occurrence_count - a.occurrence_count,
  alpha: (a, b) => EN_ALPHA_COLLATOR.compare(a.lemma, b.lemma),
  recent: (a, b) => b.updated_at - a.updated_at,
};

export const sortVocabWords = (words: readonly VocabWord[], mode: VocabSortMode): VocabWord[] =>
  [...words].sort(VOCAB_COMPARATORS[mode]);

const escapeTsvCell = (text: string): string => text.replace(/\t/g, ' ').replace(/\r?\n/g, ' <br> ').trim();

export function exportVocabToTsv(words: readonly VocabWord[]): string {
  const header = ['Lemma', 'Meaning', 'ContextSentence', 'Note', 'Language', 'Level', 'Status'].join('\t');
  const rows = words.map((w) =>
    [
      escapeTsvCell(w.lemma || ''),
      escapeTsvCell(w.meaning || ''),
      escapeTsvCell(w.last_sentence || ''),
      escapeTsvCell(w.note || ''),
      escapeTsvCell((w.lang || 'en').toLowerCase()),
      `L${w.level}`,
      w.status,
    ].join('\t'),
  );
  return [header, ...rows].join('\n');
}
