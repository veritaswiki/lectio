/**
 * Workspace Snapshot, Telemetry, Search, Engine Health, Import & Sync Contracts
 */

import type { AuthStatusPayload } from './auth.ts';
import type {
  AtomicNote,
  Card,
  CustomFontItem,
  ExternalFolder,
  Extract,
  ReadFontFamily,
  SchedulerMode,
  Topic,
} from './core.ts';
import type { DocReferencesResult, OutlinerNode } from './media.ts';
import type { StreamQueuePayload } from './memory.ts';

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
  app_version: string;
  deployment_mode: 'local' | 'hosted';
  runtime_channel: 'release' | 'dev';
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

export interface WorkspaceSnapshot {
  engine: EngineStatus;
  telemetry: ReadingTelemetry;
  topics: Topic[];
  reading_queue: Topic[];
  extracts: Extract[];
  cards: Card[];
  cards_loaded?: boolean;
  stream: StreamQueuePayload;
  notes: AtomicNote[];
  external_folders: ExternalFolder[];
}

export interface BootstrapPayload {
  auth: AuthStatusPayload;
  snapshot: WorkspaceSnapshot;
  custom_fonts: CustomFontItem[];
  active_topic_id: string | null;
  active_topic_extracts: Extract[];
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

export interface GuestPreviewSuggestedCloze {
  front: string;
  back: string;
}

export interface GuestPreviewContentResult {
  topic: Topic;
  suggested_clozes: GuestPreviewSuggestedCloze[];
  word_count: number;
  est_minutes: number;
  source_label: string;
  read_only: true;
}

export interface DailyBundlePayload {
  iso_date: string;
  note: AtomicNote | null;
  is_virtual: boolean;
  virtual_title: string;
  virtual_markdown: string;
  outliner_nodes: OutlinerNode[];
  references: DocReferencesResult;
  ref_counts: Record<string, number>;
  daily_stream: {
    extracts: Extract[];
    notes: AtomicNote[];
    cards: Card[];
  };
  recent_daily_notes: AtomicNote[];
}

