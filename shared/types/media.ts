/**
 * Media, Image Occlusion, Outliner, Tag Schemas, Exams, Circadian & Subset Contracts
 */

import type {
  MEDIA_KINDS,
  OCCLUSION_MODES,
  SUBSET_TARGETS,
} from '../constants.ts';
import type { Card, Topic } from './core.ts';

export interface OcclusionMask {
  id: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number; // normalized 0..1
  h: number; // normalized 0..1
  label: string;
  group?: string;
}

export type OcclusionMode = (typeof OCCLUSION_MODES)[number];

export interface ImageOcclusionPayload {
  version: 1;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  mode: OcclusionMode;
  targetMaskId: string;
  masks: OcclusionMask[];
}

export interface TranscriptCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  translation?: string;
}

export interface MediaClip {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  note: string;
  topicId?: string | null;
  createdAt: number;
}

export type MediaKind = (typeof MEDIA_KINDS)[number];

export interface MediaItem {
  id: string;
  topic_id: string | null;
  kind: MediaKind;
  title: string;
  asset_url: string | null;
  external_url: string | null;
  duration_sec: number;
  last_position_sec: number;
  total_pages: number;
  current_page: number;
  cues: TranscriptCue[];
  clips: MediaClip[];
  annotations?: PdfAnnotation[];
  created_at: number;
  updated_at: number;
}

export interface OutlinerNode {
  id: string;
  doc_id: string;
  parent_id: string | null;
  ord: number;
  text: string;
  collapsed: boolean;
  portal_target_id: string | null;
  aliases: string[];
  updated_at: number;
}

export type BlockRefType = 'ref' | 'embed';
export type NamespaceDisplayMode = 'full' | 'leaf' | 'compact';

export interface BlockRefEntry {
  source_block_id: string;
  source_doc_id: string;
  source_doc_title: string;
  source_doc_kind: 'note' | 'topic';
  source_text: string;
  target_block_id: string;
  ref_type: BlockRefType;
  created_at: number;
}

export interface BlockRefsSummary {
  block_id: string;
  ref_count: number;
  embed_count: number;
  total_count: number;
  incoming: BlockRefEntry[];
  outgoing: Array<{
    target_block_id: string;
    ref_type: BlockRefType;
    target_text: string | null;
    target_doc_id: string | null;
  }>;
}

export interface DocLinkedRefItem {
  block_id: string;
  doc_id: string;
  doc_title: string;
  doc_kind: 'note' | 'topic';
  text: string;
  tags: string[];
  updated_at: number;
  ref_kind: 'wiki' | 'block_ref' | 'embed';
}

export interface DocUnlinkedMentionItem {
  block_id: string | null;
  doc_id: string;
  doc_title: string;
  doc_kind: 'note' | 'topic';
  text: string;
  snippet: string;
  tags: string[];
  fsrs_retention_pct: number | null;
  card_count: number;
  updated_at: number;
}

export interface DocReferencesResult {
  doc_id: string;
  doc_title: string;
  linked: DocLinkedRefItem[];
  unlinked: DocUnlinkedMentionItem[];
}

export interface TagSchemaColumn {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'date';
  is_card_back?: boolean;
}

export interface TagSchema {
  id: string;
  tag_name: string;
  description: string;
  columns: TagSchemaColumn[];
  row_count: number;
  created_at: number;
  updated_at: number;
}

export interface TagTableRow {
  id: string;
  schema_id: string;
  entity_id: string | null;
  entity_type: 'topic' | 'note' | 'custom';
  title: string;
  values: Record<string, string>;
  updated_at: number;
}

export interface ExamPlan {
  id: string;
  title: string;
  exam_date_ms: number;
  scope_topic_id: string | null;
  target_retention: number;
  status: 'active' | 'completed';
  created_at: number;
  updated_at: number;
}

export interface ExamScheduleProjection {
  plan: ExamPlan;
  days_remaining: number;
  scoped_cards: number;
  unseen_cards: number;
  recommended_daily_reviews: number;
  recommended_daily_new: number;
  readiness_score: number; // 0..1
  cram_factor: number; // 1.0..2.5
}

export interface SleepLog {
  id: string;
  sleep_start_ms: number;
  wake_end_ms: number;
  quality: number; // 1..5
  note: string;
  created_at: number;
}

export interface CircadianHourBucket {
  hour: number; // 0..23
  alertness: number; // 0..1
  review_count: number;
  retention_rate: number | null;
  avg_duration_ms: number | null;
}

export interface CircadianProfile {
  avg_sleep_hours: number | null;
  avg_wake_hour: number | null;
  peak_window_label: string;
  peak_hours: number[];
  hourly: CircadianHourBucket[];
  recommended_plan: Array<{
    slot: string;
    label: string;
    minutes: number;
    focus: 'memory' | 'reading' | 'language' | 'synthesis';
  }>;
}

export interface IncrementalTask {
  id: string;
  title: string;
  value_score: number; // 1..100
  time_min: number; // > 0
  ratio: number; // value_score / time_min
  priority: number; // 0..100
  status: 'open' | 'done';
  due_at: number;
  topic_id: string | null;
  created_at: number;
  updated_at: number;
}

export type SubsetTarget = (typeof SUBSET_TARGETS)[number];
export type SubsetField =
  | 'priority'
  | 'a_factor'
  | 'review_count'
  | 'days_since_read'
  | 'status'
  | 'title_contains'
  | 'lapses'
  | 'reps'
  | 'retrievability'
  | 'kind'
  | 'suspended';
export type SubsetOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq' | 'contains';

export interface SubsetRule {
  field: SubsetField;
  op: SubsetOperator;
  value: string | number | boolean;
}

export interface DailyReadingPoint {
  date: string;
  label: string;
  dwell_minutes: number;
  topics_advanced: number;
  extracts_created: number;
  reviews_completed: number;
}

export interface ReadingActivityPayload {
  days: DailyReadingPoint[];
  total_dwell_minutes: number;
  total_topics_advanced: number;
  total_extracts_created: number;
  known_words_count: number;
  learning_words_count: number;
  phrase_count: number;
  cefr_level: 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
  cefr_progress: number; // 0..1 toward next level
  cefr_next_target: number;
}

export interface PdfAnnotation {
  id: string;
  page: number;
  text: string;
  note?: string;
  extract_id?: string | null;
  created_at: number;
}

export interface SavedSubset {
  id: string;
  name: string;
  target: SubsetTarget;
  rules: SubsetRule[];
  pinned: boolean;
  match_count: number;
  avg_recall: number | null;
  created_at: number;
  updated_at: number;
}

