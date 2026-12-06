/**
 * Living Daily Stream — Strictly Read-Only Daily Aggregation (Invariant I3 compliant).
 * Aggregates real highlights (extracts), atomic notes, and cloze/QA cards created or updated
 * on a given calendar day without ever writing synthetic records to SQLite or FSRS queues.
 */

import { formatClozePreviewText } from './syntaxBuilders.ts';
import type { AtomicNote, Card, Extract, Topic } from './types.ts';

export interface DailyExtractItem {
  id: string;
  topicId: string;
  topicTitle: string;
  text: string;
  annotation: string | null;
  createdAt: number;
}

export interface DailyNoteItem {
  id: string;
  title: string;
  topicId: string | null;
  topicTitle: string | null;
  preview: string;
  cardCount: number;
  updatedAt: number;
}

export interface DailyCardItem {
  id: string;
  topicId: string | null;
  noteId: string | null;
  deckName: string;
  kind: Card['kind'];
  frontPreview: string;
  createdAt: number;
}

export interface LivingDailyDigest {
  isoDate: string;
  totalCount: number;
  extracts: DailyExtractItem[];
  notes: DailyNoteItem[];
  cards: DailyCardItem[];
}

export interface AggregateLivingDailyInput {
  isoDate: string;
  extracts: readonly Extract[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  topics: readonly Topic[];
  excludeNoteId?: string | null;
}

/** Normalize epoch seconds or milliseconds to milliseconds. */
export function normalizeEpochMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts < 1e12 ? ts * 1000 : ts;
}

/** Format a local calendar Date or epoch timestamp into `YYYY-MM-DD`. */
export function toLocalIsoDate(tsOrDate: number | Date): string {
  const date = tsOrDate instanceof Date ? tsOrDate : new Date(normalizeEpochMs(tsOrDate));
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isDailyNoteRecord(note: AtomicNote): boolean {
  const tags = (note.tags || '')
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tags.includes('daily')) return true;
  return /^每日日记\s*·\s*\d{4}-\d{2}-\d{2}/.test(note.title.trim());
}

/**
 * Pure read-only aggregation of a day's reading highlights, atomic notes, and cloze cards.
 */
export function aggregateLivingDailyStream({
  isoDate,
  extracts,
  notes,
  cards,
  topics,
  excludeNoteId = null,
}: AggregateLivingDailyInput): LivingDailyDigest {
  const topicTitleById = new Map<string, string>();
  for (const t of topics) {
    topicTitleById.set(t.id, t.title);
  }

  const dayExtracts: DailyExtractItem[] = [];
  for (const ex of extracts) {
    if (toLocalIsoDate(ex.created_at) !== isoDate) continue;
    dayExtracts.push({
      id: ex.id,
      topicId: ex.topic_id,
      topicTitle: topicTitleById.get(ex.topic_id) ?? '未归属文档',
      text: ex.text.trim(),
      annotation: ex.note_annotation?.trim() || null,
      createdAt: normalizeEpochMs(ex.created_at),
    });
  }
  dayExtracts.sort((a, b) => b.createdAt - a.createdAt);

  const dayNotes: DailyNoteItem[] = [];
  for (const n of notes) {
    if (excludeNoteId && n.id === excludeNoteId) continue;
    if (isDailyNoteRecord(n)) continue;
    const matchCreated = toLocalIsoDate(n.created_at) === isoDate;
    const matchUpdated = toLocalIsoDate(n.updated_at) === isoDate;
    if (!matchCreated && !matchUpdated) continue;
    const noteTitle = n.title.trim() || '未命名笔记';
    const bodyLines = (n.body || '')
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .filter(Boolean);
    const filteredLines =
      bodyLines.length > 1 && bodyLines[0] === noteTitle ? bodyLines.slice(1) : bodyLines;
    const rawPreview = filteredLines
      .join(' ')
      .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) =>
        (alias ?? target).trim(),
      )
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    dayNotes.push({
      id: n.id,
      title: noteTitle,
      topicId: n.topic_id,
      topicTitle: n.topic_id ? topicTitleById.get(n.topic_id) ?? null : null,
      preview: formatClozePreviewText(rawPreview).slice(0, 120),
      cardCount: n.generated_card_count,
      updatedAt: normalizeEpochMs(n.updated_at || n.created_at),
    });
  }
  dayNotes.sort((a, b) => b.updatedAt - a.updatedAt);

  const dayCards: DailyCardItem[] = [];
  for (const c of cards) {
    if (toLocalIsoDate(c.created_at) !== isoDate) continue;
    dayCards.push({
      id: c.id,
      topicId: c.topic_id,
      noteId: c.note_id,
      deckName: c.deck_name || (c.topic_id ? topicTitleById.get(c.topic_id) ?? '默认卡组' : '默认卡组'),
      kind: c.kind,
      frontPreview: formatClozePreviewText(c.front).slice(0, 120),
      createdAt: normalizeEpochMs(c.created_at),
    });
  }
  dayCards.sort((a, b) => b.createdAt - a.createdAt);

  return {
    isoDate,
    totalCount: dayExtracts.length + dayNotes.length + dayCards.length,
    extracts: dayExtracts,
    notes: dayNotes,
    cards: dayCards,
  };
}
