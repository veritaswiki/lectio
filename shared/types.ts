/**
 * Symbiote Isomorphic Domain & API Contracts
 * Core Loop: Incremental Reading -> Progressive Distillation (Extracts) -> Spaced Repetition Cards -> RWKV Real-Time Stream
 */

import type {
  BRANCH_ACTIONS,
  CARD_KINDS,
  EXTRACT_STATUSES,
  MEDIA_KINDS,
  OCCLUSION_MODES,
  READ_FONT_FAMILIES,
  RWKV_POLICIES,
  SCHEDULER_MODES,
  SOURCE_KINDS,
  SUBSET_TARGETS,
  THEME_MODES,
  TOPIC_STATUSES,
  USER_TIERS,
  VOCAB_STATUSES,
} from './constants.ts';

export type SourceKind = (typeof SOURCE_KINDS)[number];
export type TopicStatus = (typeof TOPIC_STATUSES)[number];
export type ExtractStatus = (typeof EXTRACT_STATUSES)[number];
export type CardKind = (typeof CARD_KINDS)[number];
export type SchedulerMode = (typeof SCHEDULER_MODES)[number];
export type ReviewRating = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy
export type ThemeMode = (typeof THEME_MODES)[number];
export type ReadFontFamily = (typeof READ_FONT_FAMILIES)[number];
export type PosTag = 'noun' | 'verb' | 'adj' | 'adv' | 'prep' | 'conj' | 'pron';
export type PosStyleGroup =
  | 'noun'
  | 'verb'
  | 'verb_vt'
  | 'verb_vi'
  | 'adj'
  | 'adv'
  | 'prep'
  | 'conj'
  | 'pron';

export type TrashEntityType =
  | 'topic'
  | 'card'
  | 'note'
  | 'extract'
  | 'media'
  | 'tag_schema'
  | 'tag_row'
  | 'exam_plan'
  | 'sleep_log'
  | 'incremental_task'
  | 'external_folder';

export interface TrashItem {
  id: string;
  entity_type: TrashEntityType;
  entity_id: string;
  title: string;
  summary: string;
  parent_hint: string | null;
  deleted_at: number;
  restored_at: number | null;
}

export interface TrashRestoreResult {
  trash_id: string;
  entity_type: TrashEntityType;
  entity_id: string;
  title: string;
  restored_count: number;
}

export type RevisionEntityType = 'topic' | 'card' | 'note';

export interface EntityRevision {
  id: string;
  entity_type: RevisionEntityType;
  entity_id: string;
  title_before: string;
  title_after: string;
  body_before: string;
  body_after: string;
  extra_before_json: string | null;
  extra_after_json: string | null;
  reason: string;
  created_at: number;
}

export interface UndoJournalEntry {
  seq: number;
  action_id: string;
  action_type: string;
  label: string;
  entity_type: string | null;
  entity_id: string | null;
  undone: number;
  created_at: number;
}

export interface UndoHistorySummary {
  can_undo: boolean;
  can_redo: boolean;
  undo_count: number;
  redo_count: number;
  next_undo: UndoJournalEntry | null;
  next_redo: UndoJournalEntry | null;
  recent: UndoJournalEntry[];
}

export interface UndoRedoResult {
  ok: boolean;
  direction: 'undo' | 'redo';
  action_id: string;
  action_type: string;
  label: string;
  entity_type: string | null;
  entity_id: string | null;
  history: UndoHistorySummary;
}

export interface CustomFontItem {
  id: string;
  name: string;
  family: string;
  file_name: string;
  format: 'woff2' | 'woff' | 'ttf' | 'otf';
  mime: string;
  bytes: number;
  url: string;
  created_at: number;
}

export interface DocBlock {
  uid: string;
  ord: number;
  text: string;
}

export interface SavedAsset {
  name: string;
  /** 正文里写的相对路径 */
  rel_path: string;
  hash: string;
  ext: string;
  mime: string;
  bytes: number;
  /** 同内容已存在时为 true（本次没有重复落盘） */
  deduped: boolean;
}

export type AssetUpload = SavedAsset;

export interface Topic {
  id: string;
  numeric_deck_id: number;
  parent_id: string | null;
  title: string;
  body: string;
  source_kind: SourceKind;
  source_path: string | null;
  /** SuperMemo 的 Reference：作者 / 书名 / 期刊 / 日期等一行出处 */
  reference: string;
  /** 1 = 文档树里的文件夹节点；文件夹不进入阅读队列，也不生成镜像正文 */
  is_folder: number;
  /** 1 = SuperMemo 概念节点（Concept / Concept Group 根锚点） */
  is_concept?: number;
  /** 手工树序；0 = 尚未手工排序，沿用优先级/创建时间 */
  tree_order: number;
  priority: number; // 0..100 (SuperMemo 19 priority queue)
  a_factor: number; // 1.2..5.0 (SuperMemo article A-Factor interval multiplier)
  interval_days: number;
  due_at: number; // epoch ms
  read_at: number | null;
  read_offset: number; // paragraph block index for Read Point bookmark
  read_point_text: string | null;
  review_count: number;
  dwell_ms: number;
  pinned: number;
  status: TopicStatus;
  created_at: number;
  updated_at: number;
  last_edited_at: number; // 正文/标题最后一次改写的时间（0 = 从建立后没编辑过）
  extract_count: number;
  card_count: number;
  /** 段落身份表：uid 稳定，ord 是当前位置；摘录锚在 uid 上 */
  blocks?: DocBlock[];
  links_in?: Array<{ src_id: string; src_title: string; src_type: 'topic' | 'note' }>;
  /**
   * 快照摘要模式下为 false：body 被省略，客户端需再取 GET /api/topics/:id。
   * 完整对象（默认快照 / 单篇接口）不带这个字段，等价于已加载。
   */
  body_loaded?: boolean;
}

export interface Extract {
  id: string;
  topic_id: string;
  parent_extract_id: string | null;
  text: string;
  note_annotation: string | null;
  chars_offset: number;
  /** 段落在正文里的当前序号（投影，随编辑变动） */
  block_index: number;
  /** 段落身份：摘录真正锚在这上面，正文增删段不会错位 */
  block_uid: string | null;
  ord: number;
  status: ExtractStatus;
  created_at: number;
  card_count: number;
}

export interface TopicBranchStats {
  topic_id: string;
  title: string;
  total_nodes: number;
  max_depth: number;
  doc_count: number;
  folder_count: number;
  concept_count: number;
  open_docs: number;
  done_docs: number;
  archived_docs: number;
  due_docs: number;
  extract_count: number;
  total_cards: number;
  unseen_cards: number;
  due_cards: number;
  mature_cards: number;
  suspended_cards: number;
  avg_priority: number | null;
  avg_stability_days: number | null;
  total_dwell_ms: number;
}

export type BranchActionKind = (typeof BRANCH_ACTIONS)[number];

export interface BranchActionPayload {
  action: BranchActionKind;
  mode?: 'uniform' | 'spread';
  start_priority?: number;
  end_priority?: number;
  days?: number;
  spread?: boolean;
  include_cards?: boolean;
}

export interface BranchActionResult {
  topic_id: string;
  action: BranchActionKind;
  affected_topics: number;
  affected_cards: number;
}

export type TopicPatch = Partial<{
  title: string;
  body: string;
  reference: string;
  priority: number;
  a_factor: number;
  interval_days: number;
  due_at: number;
  read_offset: number;
  read_point_text: string | null;
  add_dwell_ms: number;
  pinned: number;
  is_concept: number;
  status: TopicStatus;
  parent_id: string | null;
}>;

export interface Card {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  extract_id: string | null;
  note_id: string | null;
  numeric_note_id: number | null;
  numeric_deck_id: number | null;
  deck_name: string;
  kind: CardKind;
  cloze_index: number;
  sync_key: string | null; // Deterministic key when generated from RemNote inline note syntax
  front: string; // Cloze template with {{c1::answer::hint}} or Question text
  back: string; // Answer or full unmasked context
  context_breadcrumb: string | null; // SuperMemo / RemNote ancestor trail
  /** 词汇卡锚定的段落身份；普通卡为 null */
  block_uid: string | null;
  /** 词汇卡来源词条；普通卡为 null */
  vocab_word_id: string | null;
  reference: string | null; // 主题的来源/参考字段（笔记卡为 null）
  state: number; // 0=New, 1=Learning, 2=Review, 3=Relearning
  due_at: number; // FSRS-6 / Curve fallback timestamp
  stability: number | null; // FSRS-6 S (days)
  difficulty: number | null; // FSRS-6 D [1..10]
  fsrs_retrievability: number | null; // FSRS-6 live R(t)
  rwkv_recall: number | null; // Live RWKV-Instant R(t) in [0, 1] at queried timestamp
  rwkv_interval_days: number | null; // RWKV-Curve 90% interval (V1)
  reps: number; // 0 = Unseen new card
  lapses: number;
  last_review_at: number | null;
  suspended: number;
  /** 手动推迟到此刻之后；0 = 未推迟 */
  snoozed_until: number;
  created_at: number;
}

/** 语境习词的状态：新词 / 学习中 / 已认识 / 忽略 */
export type VocabStatus = (typeof VOCAB_STATUSES)[number];
/** LingQ 1–5 熟悉度分级：1=新识, 2=有印象, 3=熟悉, 4=快掌握, 5=已掌握(known) */
export type VocabLevel = 1 | 2 | 3 | 4 | 5;

export interface VocabDictGloss {
  text: string;
  source?: string;
}

export interface VocabDictSense {
  pos: string;
  posGroup: PosStyleGroup | null;
  glosses: string[];
  items?: VocabDictGloss[];
}

export interface VocabDictHint {
  headword: string;
  phonetic?: string;
  phoneticUk?: string;
  phoneticUs?: string;
  audioUrl?: string;
  audioUkUrl?: string;
  audioUsUrl?: string;
  pos?: string;
  glosses: string[];
  senses?: VocabDictSense[];
  inflections?: Array<{ label: string; value: string }>;
  morphNote?: string;
  lang: string;
  sources?: string[];
  cached?: boolean;
}

export interface VocabWord {
  id: string;
  lang: string;
  /** 展示词形（保留用户第一次遇到的大小写） */
  lemma: string;
  /** 归一化后的查询键：小写、去首尾标点 */
  normalized: string;
  status: VocabStatus;
  level: VocabLevel;
  /** 当前选中的释义；LingQ 式的一词一义，后续可扩展多义 */
  meaning: string;
  note: string;
  pos: string;
  created_at: number;
  updated_at: number;
  /** 全库出现次数 */
  occurrence_count: number;
  /** 当前文档出现次数（未限定文档时为 0） */
  topic_count: number;
  /** 最近一次出现的原句，用于语境卡 */
  last_sentence: string | null;
  card_count: number;
}

export interface VocabCandidate {
  word: string;
  normalized: string;
  count: number;
  /** 该词在当前文档里的第一句 */
  sentence: string;
  dict_hint?: VocabDictHint | null;
}

export interface VocabStats {
  total_tokens: number;
  unique_words: number;
  known_tokens: number;
  learning_tokens: number;
  unseen_tokens?: number;
  coverage: number;
}

export interface VocabPayload {
  words: VocabWord[];
  candidates: VocabCandidate[];
  stats: VocabStats;
  dict_pos_map?: Record<string, string>;
}

export interface VocabLookup {
  word: VocabWord | null;
  normalized: string;
  display: string;
  sentence: string | null;
  topic_id: string | null;
  block_uid: string | null;
  dict_hint?: VocabDictHint | null;
}

export interface AtomicNote {
  id: string;
  numeric_id: number;
  topic_id: string | null;
  title: string;
  body: string; // Supports `概念 :: 定义`, `问题 >> 答案`, `{{挖空}}`, `[[双链]]`
  tags: string;
  revision_count: number;
  created_at: number;
  updated_at: number;
  generated_card_count: number;
  links_out: Array<{ dst_title: string; dst_id: string | null; dst_type: 'topic' | 'note' | null }>;
  links_in: Array<{ src_id: string; src_title: string; src_type: 'topic' | 'note' }>;
  revisions?: NoteRevision[];
}

export interface NoteRevision {
  id: string;
  note_id: string;
  body_before: string;
  body_after: string;
  reason: string | null;
  created_at: number;
}

export interface ExternalFolder {
  id: string;
  label: string;
  folder_path: string;
  file_count: number;
  indexed_at: number;
}

export interface ExternalDocEntry {
  folder_id: string;
  folder_label: string;
  rel_path: string;
  abs_path: string;
  title: string;
  size_bytes: number;
  mtime_ms: number;
  already_imported_topic_id: string | null;
}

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

/** ⌘K 内容搜索：三类命中各自带 id / 标题 / 上下文片段 */
export interface SearchHitBase {
  id: string;
  title: string;
  snippet: string;
}

export interface SearchResults {
  topics: Array<SearchHitBase & { kind: 'topic' }>;
  notes: Array<SearchHitBase & { kind: 'note' }>;
  cards: Array<SearchHitBase & { kind: 'card'; topic_id: string | null }>;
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

export interface EngineStatus {
  active_mode: SchedulerMode;
  requested_mode?: SchedulerMode;
  effective_mode?: SchedulerMode;
  degraded?: boolean;
  degraded_reason?: string | null;
  worker_alive: boolean;
  model_name: string;
  model_version: 'v1' | 'v5o' | 'fsrs';
  parameter_count: number;
  supports_curves: boolean;
  gpu_predict_available: boolean;
  state_precision: string;
  registered_cards: number;
  processed_review_count: number;
  undo_depth: number;
  last_latency_ms: number;
  data_dir: string;
  db_path: string;
  mirror_dir: string;
  mirror_file_count: number;
  available_models: Array<{
    mode: SchedulerMode;
    label: string;
    version: string;
    params: string;
    supports_instant: boolean;
    supports_curve: boolean;
  }>;
}

export interface WorkspaceSettings {
  target_retention: number;
  daily_reading_budget: number;
  read_font_size: number;
  read_leading: number;
  ui_font_scale: number;
  read_font_family?: ReadFontFamily;
  read_font_custom_family?: string;
  /** SuperMemo 默认挂接点（Hook）主题/概念 ID，新入库文档默认挂入其下 */
  active_hook_topic_id?: string | null;
}

export interface ReadingTelemetry {
  today_dwell_ms: number;
  today_topics_advanced: number;
  today_extracts_created: number;
  today_cards_created: number;
  today_reviews_completed: number;
  due_topics_count: number;
  total_topics_count: number;
  total_extracts_count: number;
  total_cards_count: number;
  cards_from_reading_ratio: number; // Ratio of cards born from Topics/Extracts
  daily_reading_budget: number;
  target_retention: number;
  /** 正文字号 px（设计系统 --fs-body 为 17） */
  read_font_size: number;
  /** 正文行高倍数（设计系统默认 1.85） */
  read_leading: number;
  /** 界面整体缩放，1 为设计系统原始尺寸 */
  ui_font_scale: number;
  /** 阅读正文字体族（serif | sans，默认 serif） */
  read_font_family?: ReadFontFamily;
  /** 当 read_font_family 为 system / custom 时的具体字体家族名 */
  read_font_custom_family?: string;
  /** SuperMemo 当前默认挂接点（Hook）主题 ID */
  active_hook_topic_id?: string | null;
  /** 垃圾箱当前条目数 */
  trash_count?: number;
  /** 全局撤销/重做可用深度与标签 */
  undo_available?: number;
  redo_available?: number;
  last_undo_label?: string | null;
  last_redo_label?: string | null;
}

export interface HealthStatus {
  alive: boolean;
  mode: SchedulerMode;
  effective_mode: SchedulerMode;
  data_dir: string;
  data_dir_writable: boolean;
  db_ok: boolean;
  schema_version: number;
  worker_alive: boolean;
  mirror_ok: boolean;
  mirror_file_count: number;
  vault_file_count: number;
  checkpoint_count: number;
  engine_boot_source: 'checkpoint' | 'rebuild' | 'fsrs' | 'fsrs-fallback';
  engine_degraded: boolean;
  engine_degraded_reason: string | null;
  uptime_ms: number;
}

export type HealthReport = HealthStatus;

export interface WorkspaceSnapshot {
  engine: EngineStatus;
  telemetry: ReadingTelemetry;
  topics: Topic[];
  reading_queue: Topic[];
  extracts: Extract[];
  cards: Card[];
  /** 摘要快照可能省略 cards 数组；卡片库视图会再取 GET /api/cards */
  cards_loaded?: boolean;
  stream: StreamQueuePayload;
  notes: AtomicNote[];
  external_folders: ExternalFolder[];
}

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

export interface ExternalImportResult {
  format: 'anki-tsv' | 'anki-json' | 'kindle-clippings';
  created_topics: number;
  created_extracts: number;
  created_cards: number;
  imported_revlogs: number;
  warnings: string[];
}

export interface SemanticInsightsPayload {
  scanned_cards: number;
  duplicate_cards: Array<{
    card_a_id: string;
    card_b_id: string;
    card_a_num: number;
    card_b_num: number;
    card_a_preview: string;
    card_b_preview: string;
    similarity: number;
    shared_terms: string[];
  }>;
  concept_links: Array<{
    source_id: string;
    source_title: string;
    source_kind: 'topic' | 'note';
    target_id: string;
    target_title: string;
    target_kind: 'topic' | 'note';
    similarity: number;
    shared_terms: string[];
  }>;
}

export interface SyncStatusPayload {
  device_id: string;
  total_events: number;
  review_events: number;
  latest_hlc: number;
  last_merged_at: number | null;
  state_precision: 'fp16' | 'fp32';
  active_window_limit: number;
}

export interface VaultUrlClipResult {
  topic: Topic;
  vault_path: string;
  snapshot_rel_path: string;
  extracted_chars: number;
  site_name: string;
  author: string;
}

export type AuthMode = 'off' | 'single' | 'invite' | 'open';
export type AuthRole = 'owner' | 'user';
export type UserTier = (typeof USER_TIERS)[number];
export type RwkvPolicy = (typeof RWKV_POLICIES)[number];

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  email_verified: boolean;
  role: AuthRole;
  tier: UserTier;
  effective_tier: UserTier;
  tier_expires_at: number | null;
  rwkv_enabled: boolean;
  storage_quota_mb: number;
  max_topics: number | null;
  max_cards: number | null;
  created_at: number;
}

export interface AuthCapabilities {
  hosted_multi_tenant: boolean;
  quota_enforced: boolean;
  rwkv_enabled: boolean;
  rwkv_policy: RwkvPolicy;
  email_verification_enabled: boolean;
  registration_open: boolean;
  invite_required: boolean;
}

export interface AuthStatusPayload {
  auth_mode: AuthMode;
  authenticated: boolean;
  user: AuthUser | null;
  capabilities: AuthCapabilities;
}

export interface AuthDeviceTokenItem {
  id: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
}

export interface UserQuotaUsage {
  topics_count: number;
  cards_count: number;
  storage_bytes: number;
  max_topics: number | null;
  max_cards: number | null;
  storage_quota_mb: number;
}

export interface AdminUserItem extends AuthUser {
  data_dir_rel: string;
  disabled: boolean;
  disabled_at: number | null;
  updated_at: number;
  active_sessions: number;
  last_seen_at: number | null;
}

export interface LicenseCodeItem {
  code: string;
  note: string;
  grant_tier: UserTier | null;
  grant_rwkv: boolean;
  grant_quota_mb: number | null;
  grant_max_topics: number | null;
  grant_max_cards: number | null;
  duration_days: number | null;
  max_uses: number;
  used_count: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
  created_by_username: string | null;
}

export interface AdminOverviewPayload {
  auth_mode: AuthMode;
  rwkv_policy: RwkvPolicy;
  stats: {
    total_users: number;
    active_users: number;
    disabled_users: number;
    tier_counts: Record<UserTier, number>;
    rwkv_authorized_users: number;
    active_licenses: number;
    total_redemptions: number;
  };
  users: AdminUserItem[];
  licenses: LicenseCodeItem[];
}

export interface RedeemLicenseResult {
  auth: AuthStatusPayload;
  applied: {
    code: string;
    grant_tier: UserTier | null;
    grant_rwkv: boolean;
    grant_quota_mb: number | null;
    tier_expires_at: number | null;
  };
}

export * from './vaultTypes.ts';
