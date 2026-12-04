import crypto from 'node:crypto';
import { READ_FONT_FAMILIES, VOCAB_STATUSES } from '../../shared/constants.ts';
import type {
  AtomicNote, Card, CardKind, DocBlock, Extract, ExtractStatus, NoteRevision,
  ReadFontFamily, ReviewRating, SourceKind, Topic, TopicStatus, VocabLevel, VocabStatus, VocabWord,
} from '../../shared/types.ts';

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function localDateKey(ms: number): string {
  const dt = new Date(ms);
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function startOfLocalDayMs(ms = Date.now()): number {
  const dt = new Date(ms);
  dt.setHours(0, 0, 0, 0);
  return dt.getTime();
}

const VALID_READ_FONT_FAMILIES = new Set<string>(READ_FONT_FAMILIES);

export function normalizeReadFontFamily(value: unknown): ReadFontFamily {
  if (typeof value === 'string' && VALID_READ_FONT_FAMILIES.has(value)) {
    return value as ReadFontFamily;
  }
  return 'serif';
}

export interface SettingRow { key?: string; value: string }
export interface SeqRow { val: number }
export interface UserVersionRow { user_version: number }
export interface TableColumnRow { name: string }
export interface CountRow { c: number }
export interface SumRow { s: number }
export interface MaxOrdRow { m: number }
export interface IdRow { id: string }
export interface TopicDeckRow { numeric_deck_id: number }
export interface TopicBodyRow { id?: string; body: string }
export interface TopicSourcePathRow { id: string; source_path: string }
export interface TitleIdRow { id: string; title: string }
export interface TopicParentRow { id?: string; parent_id: string | null }
export interface TopicTitleParentRow { id?: string; title: string; parent_id: string | null }
export interface TopicPriorityRow { id: string; priority: number }
export interface ExtractBlockIndexRow { id?: string; block_index: number }
export interface TopicLinkSourceRow { id: string; title: string; body: string; is_folder?: number }
export interface TopicTreeRow { id: string; parent_id: string | null; is_folder: number; tree_order: number }
export interface TopicMercyRow { id: string; priority: number; interval_days: number }
export interface BlockRow { uid: string; topic_id?: string; ord: number; text: string; created_at?: number }
export interface CardSearchRow { id: string; topic_id: string | null; front: string; back: string }
export interface InlineCardExistingRow { id: string; sync_key: string | null; reps: number }
export interface VocabOccurrenceRow { topic_id?: string | null; block_uid: string | null; sentence: string }
export interface ExternalFolderRow { id: string; label: string; folder_path: string; indexed_at: number }

export interface CardCatalogRow {
  numeric_id: number;
  numeric_note_id: number | null;
  numeric_deck_id: number | null;
  created_at: number;
}

export interface CheckpointDbStateRow {
  review_seq: number;
  review_count: number;
  card_count: number;
  card_max_created_at: number;
}

export interface DataRevisionRow {
  review_seq: number;
  topic_seq: number;
  note_seq: number;
  card_count: number;
  card_seq: number;
}

export interface TopicRow {
  id: string;
  numeric_deck_id: number;
  parent_id: string | null;
  title: string;
  body: string;
  source_kind: SourceKind;
  source_path: string | null;
  reference: string;
  is_folder: number;
  is_concept?: number;
  tree_order: number;
  priority: number;
  a_factor: number;
  interval_days: number;
  due_at: number;
  read_at: number | null;
  read_offset: number;
  read_point_text: string | null;
  review_count: number;
  dwell_ms: number;
  pinned: number;
  status: TopicStatus;
  created_at: number;
  updated_at: number;
  last_edited_at: number;
}

export interface TopicWithCountsRow extends TopicRow {
  extract_count: number;
  card_count: number;
}

export interface ExtractRow {
  id: string;
  numeric_source_id: number;
  topic_id: string;
  parent_extract_id: string | null;
  text: string;
  note_annotation: string | null;
  chars_offset: number;
  block_index: number;
  block_uid: string | null;
  ord: number;
  status: ExtractStatus;
  created_at: number;
}

export interface ExtractWithCountRow extends ExtractRow {
  card_count: number;
}

export interface CardRow {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  extract_id: string | null;
  note_id: string | null;
  numeric_note_id: number | null;
  numeric_deck_id: number | null;
  kind: CardKind;
  cloze_index: number;
  sync_key: string | null;
  front: string;
  back: string;
  context_breadcrumb: string | null;
  block_uid: string | null;
  vocab_word_id: string | null;
  state: number;
  due_at: number;
  stability: number | null;
  difficulty: number | null;
  reps: number;
  lapses: number;
  learning_steps: number;
  scheduled_days: number;
  last_review_at: number | null;
  suspended: number;
  snoozed_until: number;
  created_at: number;
}

export interface JoinedCardRow extends CardRow {
  deck_name: string;
  topic_reference?: string | null;
}

export interface ReviewLogRow {
  id: number;
  card_id: string;
  numeric_card_id: number;
  rating: ReviewRating;
  duration_ms: number;
  state_before: number;
  due_before: number;
  stability_before: number | null;
  difficulty_before: number | null;
  reps_before: number;
  lapses_before: number;
  learning_steps_before: number;
  scheduled_days_before: number;
  last_review_before: number | null;
  pre_rwkv_recall: number | null;
  reviewed_at: number;
}

export interface JoinedReviewEventRow {
  id: number;
  numeric_card_id: number;
  rating: ReviewRating;
  duration_ms: number;
  state_before: number;
  reviewed_at: number;
  numeric_note_id: number | null;
  numeric_deck_id: number | null;
  card_created_at: number;
}

export interface ExportRevlogRow {
  card_id: string;
  numeric_card_id: number;
  reviewed_at: number;
  rating: ReviewRating;
  duration_ms: number;
  state_before: number;
  pre_rwkv_recall: number | null;
  deck_name: string;
}

export interface NoteRow {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  title: string;
  body: string;
  tags: string;
  revision_count: number;
  created_at: number;
  updated_at: number;
}

export interface NoteWithCountRow extends NoteRow {
  generated_card_count: number;
}

export interface NoteRevisionRow {
  id: string;
  note_id: string;
  body_before: string;
  body_after: string;
  reason: string | null;
  created_at: number;
}

export interface VocabWordRow {
  id: string;
  lang: string;
  lemma: string;
  normalized: string;
  status: string;
  level?: number;
  meaning: string;
  note: string;
  pos?: string | null;
  created_at: number;
  updated_at: number;
}

export interface VocabWordWithStatsRow extends VocabWordRow {
  occurrence_count: number;
  topic_count: number;
  last_sentence: string | null;
  card_count: number;
}

const VALID_VOCAB_STATUSES = new Set<VocabStatus>(VOCAB_STATUSES);

export function isValidVocabStatus(value: unknown): value is VocabStatus {
  return typeof value === 'string' && VALID_VOCAB_STATUSES.has(value as VocabStatus);
}

export function parseVocabLevel(value: unknown): VocabLevel | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : undefined;
}

export function clampVocabLevel(rawLevel: unknown, status: string): VocabLevel {
  if (status === 'known') return 5;
  const n = Number(rawLevel);
  if (!Number.isFinite(n) || n < 1 || n >= 5) return 1;
  return Math.min(4, Math.max(1, Math.trunc(n))) as VocabLevel;
}

export function mapBlockRow(row: BlockRow): DocBlock {
  return { uid: String(row.uid), ord: Number(row.ord), text: String(row.text) };
}

export function mapTopicRow(
  row: TopicWithCountsRow,
  blocks: DocBlock[],
  linksIn: NonNullable<Topic['links_in']>,
): Topic {
  return {
    id: String(row.id),
    numeric_deck_id: Number(row.numeric_deck_id),
    parent_id: row.parent_id ?? null,
    title: String(row.title),
    body: String(row.body),
    source_kind: row.source_kind,
    source_path: row.source_path ?? null,
    reference: String(row.reference ?? ''),
    is_folder: Number(row.is_folder ?? 0),
    is_concept: Number(row.is_concept ?? 0),
    tree_order: Number(row.tree_order ?? 0),
    priority: Number(row.priority),
    a_factor: Number(row.a_factor),
    interval_days: Number(row.interval_days),
    due_at: Number(row.due_at),
    read_at: row.read_at !== null && row.read_at !== undefined ? Number(row.read_at) : null,
    read_offset: Number(row.read_offset ?? 0),
    read_point_text: row.read_point_text ?? null,
    review_count: Number(row.review_count ?? 0),
    dwell_ms: Number(row.dwell_ms ?? 0),
    pinned: Number(row.pinned ?? 0),
    status: row.status,
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    last_edited_at: Number(row.last_edited_at ?? 0),
    extract_count: Number(row.extract_count || 0),
    card_count: Number(row.card_count || 0),
    blocks,
    links_in: linksIn,
  };
}

export function mapExtractRow(row: ExtractWithCountRow): Extract {
  return {
    id: String(row.id),
    topic_id: String(row.topic_id),
    parent_extract_id: row.parent_extract_id ?? null,
    text: String(row.text),
    note_annotation: row.note_annotation ?? null,
    chars_offset: Number(row.chars_offset ?? 0),
    block_index: Number(row.block_index ?? 0),
    block_uid: row.block_uid ?? null,
    ord: Number(row.ord ?? 0),
    status: row.status,
    created_at: Number(row.created_at),
    card_count: Number(row.card_count || 0),
  };
}

export function mapJoinedCardRow(
  row: JoinedCardRow,
  fsrsProb: number | null,
  rwkvProb: number | undefined,
): Card {
  return {
    id: String(row.id),
    numeric_id: Number(row.numeric_id),
    topic_id: row.topic_id ?? null,
    extract_id: row.extract_id ?? null,
    note_id: row.note_id ?? null,
    numeric_note_id: row.numeric_note_id !== null ? Number(row.numeric_note_id) : null,
    numeric_deck_id: row.numeric_deck_id !== null ? Number(row.numeric_deck_id) : null,
    deck_name: String(row.deck_name),
    kind: row.kind,
    cloze_index: Number(row.cloze_index || 1),
    sync_key: row.sync_key ?? null,
    front: String(row.front),
    back: String(row.back),
    context_breadcrumb: row.context_breadcrumb ?? null,
    block_uid: row.block_uid ?? null,
    vocab_word_id: row.vocab_word_id ?? null,
    reference: row.topic_reference ?? null,
    state: Number(row.state),
    due_at: Number(row.due_at),
    stability: row.stability !== null ? Number(row.stability) : null,
    difficulty: row.difficulty !== null ? Number(row.difficulty) : null,
    fsrs_retrievability: fsrsProb,
    rwkv_recall: typeof rwkvProb === 'number' ? Number(rwkvProb.toFixed(6)) : null,
    rwkv_interval_days: null,
    reps: Number(row.reps),
    lapses: Number(row.lapses),
    last_review_at: row.last_review_at !== null ? Number(row.last_review_at) : null,
    suspended: Number(row.suspended),
    snoozed_until: Number(row.snoozed_until ?? 0),
    created_at: Number(row.created_at),
  };
}

export function mapNoteRow(
  row: NoteWithCountRow,
  linksOut: AtomicNote['links_out'],
  linksIn: AtomicNote['links_in'],
): AtomicNote {
  return {
    id: String(row.id),
    numeric_id: Number(row.numeric_id),
    topic_id: row.topic_id ?? null,
    title: String(row.title),
    body: String(row.body),
    tags: String(row.tags ?? ''),
    revision_count: Number(row.revision_count),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    generated_card_count: Number(row.generated_card_count || 0),
    links_out: linksOut,
    links_in: linksIn,
  };
}

export function mapNoteRevisionRow(row: NoteRevisionRow): NoteRevision {
  return {
    id: String(row.id), note_id: String(row.note_id),
    body_before: String(row.body_before), body_after: String(row.body_after),
    reason: row.reason ?? null, created_at: Number(row.created_at),
  };
}

export function mapVocabWordRow(row: VocabWordWithStatsRow): VocabWord {
  const rawStatus = String(row.status || 'new');
  const status: VocabStatus = isValidVocabStatus(rawStatus) ? rawStatus : 'new';
  return {
    id: String(row.id),
    lang: String(row.lang || 'en'),
    lemma: String(row.lemma || row.normalized || ''),
    normalized: String(row.normalized || ''),
    status,
    level: clampVocabLevel(row.level, status),
    meaning: String(row.meaning || ''),
    note: String(row.note || ''),
    pos: String(row.pos || ''),
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0),
    occurrence_count: Number(row.occurrence_count || 0),
    topic_count: Number(row.topic_count || 0),
    last_sentence: row.last_sentence ? String(row.last_sentence) : null,
    card_count: Number(row.card_count || 0),
  };
}
