/**
 * Core Domain Entities, Enums, Revisions, Undo, Topics, Extracts, Cards, Notes
 */

import type {
  BRANCH_ACTIONS,
  CARD_KINDS,
  EXTRACT_STATUSES,
  READ_FONT_FAMILIES,
  SCHEDULER_MODES,
  SOURCE_KINDS,
  THEME_MODES,
  TOPIC_STATUSES,
} from '../constants.ts';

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

