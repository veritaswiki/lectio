export type VaultEntryKind =
  | 'guide'
  | 'overview'
  | 'inbox'
  | 'reading'
  | 'note'
  | 'raw'
  | 'asset';

export type VaultContextTier = 'L0' | 'L1' | 'L2' | 'SCHEMA' | 'LOG' | 'RAW' | 'ASSET';
export type VaultImportTarget = 'inbox' | 'reading' | 'note';

export interface VaultFileNode {
  rel_path: string;
  kind: VaultEntryKind;
  tier: VaultContextTier;
  title: string;
  entity_id: string | null;
  size_bytes: number;
  updated_at: number;
}

export interface VaultFilePreview {
  rel_path: string;
  kind: VaultEntryKind;
  tier: VaultContextTier;
  title: string;
  content: string;
  size_bytes: number;
  updated_at: number;
}

export interface VaultStatus {
  vault_dir: string;
  total_md_files: number;
  overview_count: number;
  inbox_count: number;
  reading_count: number;
  notes_count: number;
  raw_count: number;
  assets_count: number;
  has_agents_md: boolean;
  has_index_md: boolean;
  has_log_md: boolean;
  last_synced_at: number | null;
  files: VaultFileNode[];
}

export interface VaultSyncResult {
  vault_dir: string;
  pulled_updates: number;
  pulled_created: number;
  written_files: number;
  synced_at: number;
}

export interface VaultImportItemInput {
  filename: string;
  content_base64: string;
  mime_type?: string;
}

export interface VaultImportedEntity {
  id: string;
  title: string;
  vault_path: string;
}

export interface VaultImportResult {
  created_topics: VaultImportedEntity[];
  created_notes: VaultImportedEntity[];
  saved_assets: number;
  saved_sources: number;
  auto_cards: number;
}

export interface VaultUrlClipInput {
  url: string;
  title?: string;
  parent_id?: string | null;
  priority?: number;
}

export interface VaultTextCaptureInput {
  text: string;
  title?: string;
  target?: VaultImportTarget;
  parent_id?: string | null;
  priority?: number;
  tags?: string[];
}

export interface VaultTextCaptureResult {
  kind: 'topic' | 'note';
  id: string;
  title: string;
  vault_path: string;
  auto_cards: number;
}

export interface ChapterPlanItem {
  index: number;
  title: string;
  chars: number;
  headingLevel: number;
  preview: string;
  body: string;
}

export interface ChapterPlanPayload {
  book_title: string;
  strategy: string;
  total_chars: number;
  chapters: ChapterPlanItem[];
}

export interface ChapterImportResult {
  folder_id: string;
  folder_title: string;
  created_topics: Array<{ id: string; title: string }>;
  total_chapters: number;
}

