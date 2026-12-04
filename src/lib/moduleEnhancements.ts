import { plainText } from '../../shared/parser.ts';
import type { AtomicNote, Topic, VocabWord } from '../../shared/types.ts';
import { escapeRegExp } from './dom.ts';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from './storage.ts';

// ---------------------------------------------------------------------------
// 1. Shell / Command Palette: MRU Recent History (Linear / Raycast / Obsidian)
// ---------------------------------------------------------------------------
export interface RecentVisitItem {
  kind: 'topic' | 'note';
  id: string;
  title: string;
  visitedAt: number;
}

const MAX_RECENT_ITEMS = 8;

export function pushRecentItem(
  list: readonly RecentVisitItem[],
  item: Omit<RecentVisitItem, 'visitedAt'> & { visitedAt?: number },
  limit = MAX_RECENT_ITEMS,
): RecentVisitItem[] {
  const title = item.title.trim();
  if (!item.id || !title) return [...list];
  const entry: RecentVisitItem = {
    kind: item.kind,
    id: item.id,
    title,
    visitedAt: item.visitedAt ?? Date.now(),
  };
  const deduped = list.filter((x) => !(x.kind === entry.kind && x.id === entry.id));
  return [entry, ...deduped].slice(0, limit);
}

export function loadRecentVisits(): RecentVisitItem[] {
  const parsed = readStorageJson<unknown>(STORAGE_KEYS.recentVisits);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (x): x is RecentVisitItem =>
        Boolean(
          x &&
            typeof x === 'object' &&
            ((x as RecentVisitItem).kind === 'topic' || (x as RecentVisitItem).kind === 'note') &&
            typeof (x as RecentVisitItem).id === 'string' &&
            typeof (x as RecentVisitItem).title === 'string',
        ),
    )
    .slice(0, MAX_RECENT_ITEMS);
}

export function saveRecentVisits(list: readonly RecentVisitItem[]): void {
  writeStorageJson(STORAGE_KEYS.recentVisits, list.slice(0, MAX_RECENT_ITEMS));
}

// ---------------------------------------------------------------------------
// 2. Reading Atelier: In-Document Find & Remaining ETA (Readwise Reader)
// ---------------------------------------------------------------------------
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
    let from = 0;
    let count = 0;
    let firstAt = -1;
    let at = lower.indexOf(needle, from);
    while (at >= 0) {
      if (firstAt < 0) firstAt = at;
      count += 1;
      from = at + needle.length;
      at = lower.indexOf(needle, from);
    }
    if (count > 0) {
      totalMatches += count;
      const start = Math.max(0, firstAt - 18);
      const end = Math.min(text.length, firstAt + needle.length + 34);
      const prefix = start > 0 ? '…' : '';
      const suffix = end < text.length ? '…' : '';
      hits.push({
        blockIndex: i,
        count,
        snippet: `${prefix}${text.slice(start, end)}${suffix}`,
      });
    }
  }

  return { totalMatches, hits };
}

export function estimateRemainingMinutes(totalEstMinutes: number, scrollRatio: number): number {
  if (totalEstMinutes <= 1) return scrollRatio >= 0.92 ? 0 : 1;
  const clamped = Math.min(1, Math.max(0, scrollRatio));
  if (clamped >= 0.96) return 0;
  return Math.max(1, Math.round(totalEstMinutes * (1 - clamped)));
}

// ---------------------------------------------------------------------------
// 3. Memory Stage: Active Recall Typed-Answer Diff (Anki / Mochi)
// ---------------------------------------------------------------------------
export interface RecallDiffToken {
  text: string;
  kind: 'match' | 'missing' | 'extra';
}

export interface RecallDiffResult {
  tokens: RecallDiffToken[];
  accuracy: number;
  exact: boolean;
}

function tokenizeForRecall(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];
  // If text contains CJK characters, split CJK individually while keeping Latin words intact
  const re = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[a-zA-Z0-9'-]+/g;
  const matched = clean.match(re);
  return matched ?? [clean];
}

export function diffRecallAnswer(expectedRaw: string, typedRaw: string): RecallDiffResult {
  const expectedClean = plainText(expectedRaw).trim();
  const typedClean = typedRaw.trim();
  const expTokens = tokenizeForRecall(expectedClean);
  const typTokens = tokenizeForRecall(typedClean);

  if (expTokens.length === 0) {
    return { tokens: [], accuracy: 1, exact: true };
  }
  if (typTokens.length === 0) {
    return {
      tokens: expTokens.map((text) => ({ text, kind: 'missing' as const })),
      accuracy: 0,
      exact: false,
    };
  }

  const m = expTokens.length;
  const n = typTokens.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i -= 1) {
    const ei = expTokens[i]!.toLowerCase();
    for (let j = n - 1; j >= 0; j -= 1) {
      if (ei === typTokens[j]!.toLowerCase()) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const tokens: RecallDiffToken[] = [];
  let i = 0;
  let j = 0;
  let matchedCount = 0;

  while (i < m && j < n) {
    if (expTokens[i]!.toLowerCase() === typTokens[j]!.toLowerCase()) {
      tokens.push({ text: expTokens[i]!, kind: 'match' });
      matchedCount += 1;
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      tokens.push({ text: expTokens[i]!, kind: 'missing' });
      i += 1;
    } else {
      tokens.push({ text: typTokens[j]!, kind: 'extra' });
      j += 1;
    }
  }
  while (i < m) {
    tokens.push({ text: expTokens[i]!, kind: 'missing' });
    i += 1;
  }
  while (j < n) {
    tokens.push({ text: typTokens[j]!, kind: 'extra' });
    j += 1;
  }

  const extraCount = tokens.filter((t) => t.kind === 'extra').length;
  const accuracy = Math.max(0, Math.min(1, matchedCount / Math.max(m, m + extraCount * 0.5)));
  const exact = matchedCount === m && extraCount === 0;

  return { tokens, accuracy, exact };
}

// ---------------------------------------------------------------------------
// 4. Notes Studio: Unlinked Mentions & Tag/Sort Helpers (Obsidian / Tana)
// ---------------------------------------------------------------------------
export interface UnlinkedMention {
  sourceKind: 'note' | 'topic';
  sourceId: string;
  sourceTitle: string;
  snippet: string;
}

function stripWikiBracketed(body: string): string {
  return body.replace(/\[\[[^\]]+\]\]/g, (m) => ' '.repeat(m.length));
}

export function findUnlinkedMentions(
  target: Pick<AtomicNote, 'id' | 'title'>,
  notes: readonly AtomicNote[],
  topics: readonly Topic[],
  limit = 12,
): UnlinkedMention[] {
  const title = target.title.trim();
  if (title.length < 2) return [];
  const lowerTitle = title.toLowerCase();
  const isAsciiWord = /^[a-z0-9\s-]+$/i.test(title);
  const re = isAsciiWord
    ? new RegExp(`\\b${escapeRegExp(title)}\\b`, 'i')
    : new RegExp(escapeRegExp(title), 'i');

  const out: UnlinkedMention[] = [];

  const scan = (sourceKind: 'note' | 'topic', sourceId: string, sourceTitle: string, body: string) => {
    if (!body || out.length >= limit) return;
    // Skip if already explicitly linked to this note title
    if (body.toLowerCase().includes(`[[${lowerTitle}`)) return;
    const masked = stripWikiBracketed(body);
    const hit = re.exec(masked);
    if (!hit) return;
    const idx = hit.index;
    const start = Math.max(0, idx - 22);
    const end = Math.min(body.length, idx + title.length + 38);
    const rawSnip = body.slice(start, end).replace(/\s+/g, ' ').trim();
    out.push({
      sourceKind,
      sourceId,
      sourceTitle,
      snippet: `${start > 0 ? '…' : ''}${rawSnip}${end < body.length ? '…' : ''}`,
    });
  };

  for (const n of notes) {
    if (n.id === target.id) continue;
    scan('note', n.id, n.title, n.body);
  }
  for (const t of topics) {
    if (t.is_folder || !t.body) continue;
    scan('topic', t.id, t.title, t.body);
  }

  return out;
}

export function wrapFirstUnlinkedMention(body: string, title: string): string | null {
  const cleanTitle = title.trim();
  if (cleanTitle.length < 2) return null;
  const isAsciiWord = /^[a-z0-9\s-]+$/i.test(cleanTitle);
  const re = isAsciiWord
    ? new RegExp(`\\b${escapeRegExp(cleanTitle)}\\b`, 'i')
    : new RegExp(escapeRegExp(cleanTitle), 'i');
  const masked = stripWikiBracketed(body);
  const match = re.exec(masked);
  if (!match) return null;
  const idx = match.index;
  const matchedRaw = body.slice(idx, idx + match[0].length);
  const replacement =
    matchedRaw === cleanTitle ? `[[${cleanTitle}]]` : `[[${cleanTitle}|${matchedRaw}]]`;
  return `${body.slice(0, idx)}${replacement}${body.slice(idx + match[0].length)}`;
}

export type NoteSortMode = 'updated' | 'title' | 'cards' | 'links';

export function extractNoteTags(notes: readonly AtomicNote[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const n of notes) {
    const raw = (n.tags ?? '').trim();
    if (!raw) continue;
    const seen = new Set<string>();
    for (const part of raw.split(/[\s,，;；]+/)) {
      const clean = part.replace(/^#+/, '').trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
}

export function sortNotes(notes: readonly AtomicNote[], mode: NoteSortMode): AtomicNote[] {
  const copy = [...notes];
  if (mode === 'title') {
    return copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }
  if (mode === 'cards') {
    return copy.sort((a, b) => b.generated_card_count - a.generated_card_count || b.updated_at - a.updated_at);
  }
  if (mode === 'links') {
    return copy.sort(
      (a, b) =>
        b.links_in.length + b.links_out.length - (a.links_in.length + a.links_out.length) ||
        b.updated_at - a.updated_at,
    );
  }
  return copy.sort((a, b) => b.updated_at - a.updated_at);
}

// ---------------------------------------------------------------------------
// 5. Lexicon Studio: Sorting & Anki TSV Export (LingQ / Readlang / Anki)
// ---------------------------------------------------------------------------
export type VocabSortMode = 'freq' | 'recent' | 'level_asc' | 'alpha';

const EN_ALPHA_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

export function sortVocabWords(words: readonly VocabWord[], mode: VocabSortMode): VocabWord[] {
  const copy = [...words];
  if (mode === 'freq') {
    return copy.sort((a, b) => b.occurrence_count - a.occurrence_count || b.updated_at - a.updated_at);
  }
  if (mode === 'level_asc') {
    return copy.sort((a, b) => a.level - b.level || b.occurrence_count - a.occurrence_count);
  }
  if (mode === 'alpha') {
    return copy.sort((a, b) => EN_ALPHA_COLLATOR.compare(a.lemma, b.lemma));
  }
  return copy.sort((a, b) => b.updated_at - a.updated_at);
}

function escapeTsvCell(text: string): string {
  return text.replace(/\t/g, ' ').replace(/\r?\n/g, ' <br> ').trim();
}

export function exportVocabToTsv(words: readonly VocabWord[]): string {
  const header = ['Lemma', 'Meaning', 'ContextSentence', 'Note', 'Language', 'Level', 'Status'].join('\t');
  const rows = words.map((w) =>
    [
      escapeTsvCell(w.lemma),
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
