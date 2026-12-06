/**
 * Memory Analytics, Review Streams, RWKV/FSRS Curves & Knowledge Graph Contracts
 */

import type {
  Card,
  CardKind,
  ReviewRating,
  SchedulerMode,
  TopicStatus,
} from './core.ts';

export interface RippleDelta {
  card_id: string;
  numeric_id: number;
  front_preview: string;
  deck_name: string;
  relation: 'reviewed' | 'sibling_source' | 'same_topic' | 'collection';
  before_recall: number;
  after_recall: number;
  delta: number;
}

export interface CurveComparison {
  card_id: string;
  supports_rwkv_curve: boolean;
  target_retention: number;
  rwkv_interval_days: number | null;
  fsrs_interval_days: number | null;
  points: Array<{
    horizon_sec: number;
    label: string;
    rwkv_prob: number | null;
    fsrs_prob: number;
  }>;
}

export interface CardRatingPreviewItem {
  rating: ReviewRating;
  scheduled_days: number;
  next_due_at: number;
  next_stability: number;
  next_difficulty: number;
  next_state: number;
  curve_points: Array<{
    horizon_sec: number;
    label: string;
    prob: number;
  }>;
}

export interface CardRatingPreview {
  card_id: string;
  target_retention: number;
  evaluated_at: number;
  options: Record<ReviewRating, CardRatingPreviewItem>;
}

export interface MemoryHeatmapDay {
  date: string;
  reviews: number;
  again: number;
  passed: number;
  duration_ms: number;
  extracts: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface MemoryForecastDay {
  day_offset: number;
  date: string;
  label: string;
  mature_due: number;
  young_due: number;
  total_due: number;
  cumulative: number;
}

export interface MemoryRatingBucket {
  rating: ReviewRating;
  count: number;
  ratio: number;
  learning_count: number;
  review_count: number;
  avg_duration_ms: number;
}

export interface MemoryIntervalBucket {
  key: string;
  label: string;
  count: number;
  avg_recall: number | null;
}

export interface MemorySrdPoint {
  card_id: string;
  numeric_id: number;
  kind: CardKind;
  front_preview: string;
  deck_name: string;
  topic_id: string | null;
  note_id: string | null;
  stability: number;
  difficulty: number;
  retrievability: number;
  rwkv_recall: number | null;
  fsrs_retrievability: number | null;
  reps: number;
  lapses: number;
  scheduled_days: number;
  maturity: 'new' | 'learning' | 'young' | 'mature';
  is_leech: boolean;
}

export interface CollectionCurvePoint {
  horizon_sec: number;
  label: string;
  mean_fsrs_prob: number | null;
  p25_fsrs_prob: number | null;
  p75_fsrs_prob: number | null;
  mean_rwkv_prob: number | null;
}

export interface Sm19QueueItem {
  id: string;
  parent_id: string | null;
  title: string;
  priority: number;
  a_factor: number;
  interval_days: number;
  due_at: number;
  is_due: boolean;
  review_count: number;
  dwell_ms: number;
  extract_count: number;
  card_count: number;
  avg_recall: number | null;
}

export interface RemNoteTreeNode {
  id: string;
  parent_id: string | null;
  title: string;
  is_folder: boolean;
  node_type: 'topic' | 'note';
  priority: number;
  own_cards: number;
  total_cards: number;
  unseen_cards: number;
  urgent_cards: number;
  mature_cards: number;
  extract_count: number;
  memory_power: number | null;
  avg_recall: number | null;
  avg_stability: number | null;
  backlinks_count: number;
  outlinks_count: number;
  kinds: Record<CardKind, number>;
}

export interface KnowledgeGraphNode {
  id: string;
  title: string;
  kind: 'topic' | 'folder' | 'note';
  parent_id: string | null;
  card_count: number;
  extract_count: number;
  memory_power: number | null;
  avg_recall: number | null;
  priority: number;
  degree: number;
}

export interface KnowledgeGraphEdge {
  source: string;
  target: string;
  kind: 'wiki_link' | 'hierarchy';
}

export interface MemoryAnalyticsSummary {
  engine_mode: SchedulerMode;
  engine_degraded: boolean;
  target_retention: number;
  forgetting_index_target: number;
  observed_forgetting_index: number | null;
  true_retention: number | null;
  total_cards: number;
  active_cards: number;
  unseen_cards: number;
  learning_cards: number;
  young_cards: number;
  mature_cards: number;
  suspended_cards: number;
  snoozed_cards: number;
  leech_cards: number;
  urgent_cards: number;
  due_now_cards: number;
  avg_retrievability: number | null;
  avg_stability_days: number | null;
  median_stability_days: number | null;
  avg_difficulty: number | null;
  daily_burden: number;
  total_reviews: number;
  reviews_last_30d: number;
  avg_review_duration_ms: number | null;
  total_study_ms: number;
  streak_days: number;
  longest_streak_days: number;
  active_days_total: number;
  cards_by_kind: Record<CardKind, number>;
}

export interface MemoryAnalyticsPayload {
  generated_at: number;
  summary: MemoryAnalyticsSummary;
  heatmap: MemoryHeatmapDay[];
  forecast: MemoryForecastDay[];
  rating_breakdown: MemoryRatingBucket[];
  interval_histogram: MemoryIntervalBucket[];
  srd_points: MemorySrdPoint[];
  collection_curve: {
    sample_size: number;
    supports_rwkv: boolean;
    points: CollectionCurvePoint[];
  };
  sm19_queue: Sm19QueueItem[];
  remnote_tree: RemNoteTreeNode[];
  knowledge_graph: {
    nodes: KnowledgeGraphNode[];
    edges: KnowledgeGraphEdge[];
  };
}

export interface ReviewSubmissionResult {
  reviewed_card: Card;
  pre_review_recall: number | null;
  post_review_recall: number | null;
  engine_latency_ms: number;
  undo_depth: number;
  ripples: RippleDelta[];
  curve: CurveComparison | null;
  stream: StreamQueuePayload;
}


export interface StreamQueuePayload {
  query_timestamp_ms: number;
  horizon_offset_sec: number;
  target_retention: number;
  include_unseen: boolean;
  urgent_cards: Card[]; // Seen cards with live R(t) < target_retention (ascending R(t))
  unseen_cards: Card[]; // Newly created cards from Incremental Reading (reps === 0)
  stable_cards: Card[]; // Seen cards with live R(t) >= target_retention (ascending R(t))
  stream_queue: Card[]; // Interleaved active review stream ready to study right now
  /** 数组可能被摘要快照裁空，计数始终完整 */
  urgent_count?: number;
  unseen_count?: number;
  stable_count?: number;
  engine_latency_ms: number;
}

