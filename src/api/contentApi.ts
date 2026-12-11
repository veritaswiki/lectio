import type {
  AtomicNote,
  BranchActionPayload,
  BranchActionResult,
  Card,
  DailyBundlePayload,
  Extract,
  ExtractStatus,
  MediaClip,
  MediaItem,
  MediaKind,
  NoteRevision,
  BlockRefsSummary,
  DocReferencesResult,
  OutlinerNode,
  ReadingActivityPayload,
  SourceKind,
  TagSchema,
  TagSchemaColumn,
  TagTableRow,
  Topic,
  TopicBranchStats,
  TopicPatch,
} from '../../shared/types.ts';
import {
  deleteRequest,
  patchJson,
  postJson,
  putJson,
  request,
  withQuery,
} from './http.ts';

export const contentApi = {
  // ── Topics & Reading ────────────────────────────────────────────
  getTopic: (id: string) => request<Topic>(`/api/topics/${encodeURIComponent(id)}`),

  createTopic: (input: {
    title: string;
    body: string;
    source_kind?: SourceKind;
    source_path?: string | null;
    reference?: string;
    priority?: number;
    a_factor?: number;
    parent_id?: string | null;
    is_folder?: boolean;
    is_concept?: boolean;
    use_hook?: boolean;
  }) => postJson<Topic>('/api/topics', input),

  duplicateTopic: (id: string, opts?: { as_child?: boolean }) =>
    postJson<Topic>(`/api/topics/${encodeURIComponent(id)}/duplicate`, opts ?? {}),

  getTopicBranchStats: (id: string) =>
    request<TopicBranchStats>(`/api/topics/${encodeURIComponent(id)}/branch-stats`),

  executeTopicBranchAction: (id: string, input: BranchActionPayload) =>
    postJson<BranchActionResult>(`/api/topics/${encodeURIComponent(id)}/branch-action`, input),

  updateTopic: (id: string, patch: TopicPatch, opts?: { keepalive?: boolean }) =>
    patchJson<Topic>(`/api/topics/${encodeURIComponent(id)}`, patch, opts),

  deleteTopic: (id: string, opts?: { cascade?: boolean }) =>
    deleteRequest<{ deleted: string; deleted_count?: number }>(
      withQuery(`/api/topics/${encodeURIComponent(id)}`, {
        cascade: opts?.cascade ? '1' : undefined,
      }),
    ),

  completeTopicDone: (id: string) =>
    postJson<{ topic: Topic; preserved_children: number; preserved_cards: number }>(
      `/api/topics/${encodeURIComponent(id)}/done`,
    ),

  moveTopic: (
    id: string,
    input: { parent_id: string | null; before_id?: string | null; after_id?: string | null },
  ) => postJson<Topic>(`/api/topics/${encodeURIComponent(id)}/move`, input),

  advanceTopic: (
    id: string,
    input: { dwell_ms: number; read_offset: number; read_point_text?: string | null },
  ) =>
    postJson<{ topic: Topic; next_topic_id: string | null }>(
      `/api/topics/${encodeURIComponent(id)}/advance`,
      input,
    ),

  splitTopic: (
    id: string,
    input: {
      child_title: string;
      split_text: string;
      remove_from_parent?: boolean;
      priority?: number;
    },
  ) =>
    postJson<{ parent: Topic; child: Topic }>(`/api/topics/${encodeURIComponent(id)}/split`, input),

  runReadingMercy: () => postJson<{ postponed_count: number }>('/api/reading/mercy'),

  batchMutateTopics: (input: {
    topic_ids: string[];
    action: 'set_priority' | 'move_parent' | 'auto_a_factor' | 'archive' | 'delete';
    priority?: number;
    parent_id?: string | null;
  }) => postJson<{ affected: number }>('/api/topics/batch', input),

  runAutoQueue: (opts?: { protect_top_percent?: number; daily_budget?: number }) =>
    postJson<{
      a_factors_updated: number;
      postponed_count: number;
      protected_count: number;
      protect_top_percent: number;
    }>('/api/reading/auto-queue', opts ?? {}),

  getReadingActivity: (days = 14) =>
    request<ReadingActivityPayload>(withQuery('/api/analytics/reading-activity', { days })),

  listExtracts: (topicId?: string | null) =>
    request<Extract[]>(withQuery('/api/extracts', { topic_id: topicId || undefined })),

  // ── Extracts ────────────────────────────────────────────────────
  createExtract: (input: {
    topic_id: string;
    parent_extract_id?: string | null;
    text: string;
    note_annotation?: string | null;
    chars_offset?: number;
    block_index?: number;
    block_uid?: string | null;
    as_child_topic?: boolean;
    child_title?: string;
    priority?: number;
  }) => postJson<{ extract: Extract; auto_cards: Card[]; child_topic?: Topic }>('/api/extracts', input),

  promoteExtractToTopic: (id: string, opts?: { title?: string; priority?: number }) =>
    postJson<{ extract: Extract; child_topic: Topic }>(
      `/api/extracts/${encodeURIComponent(id)}/promote-topic`,
      opts ?? {},
    ),

  updateExtract: (
    id: string,
    patch: Partial<{ text: string; note_annotation: string | null; status: ExtractStatus }>,
  ) => patchJson<Extract>(`/api/extracts/${encodeURIComponent(id)}`, patch),

  deleteExtract: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/extracts/${encodeURIComponent(id)}`),

  // ── Atomic Notes ────────────────────────────────────────────────
  createNote: (input: {
    title: string;
    body: string;
    topic_id?: string | null;
    tags?: string;
  }) => postJson<{ note: AtomicNote; synced_cards: Card[] }>('/api/notes', input),

  updateNote: (
    id: string,
    input: { title?: string; body: string; reason?: string; tags?: string },
    opts?: { keepalive?: boolean },
  ) =>
    patchJson<{ note: AtomicNote; synced_cards: Card[] }>(
      `/api/notes/${encodeURIComponent(id)}`,
      input,
      opts,
    ),

  deleteNote: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/notes/${encodeURIComponent(id)}`),

  getNoteRevisions: (id: string) =>
    request<NoteRevision[]>(`/api/notes/${encodeURIComponent(id)}/revisions`),

  getOrCreateDailyNote: (date?: string) =>
    postJson<{ note: AtomicNote; created: boolean }>('/api/notes/daily', date ? { date } : {}),

  getDailyBundle: (date: string) =>
    request<DailyBundlePayload>(`/api/daily/${encodeURIComponent(date)}/bundle`),

  createMediaItem: (input: {
    kind: MediaKind;
    title: string;
    topic_id?: string | null;
    asset_url?: string | null;
    external_url?: string | null;
    duration_sec?: number;
    total_pages?: number;
    transcript_raw?: string;
  }) => postJson<MediaItem>('/api/media', input),

  addMediaClip: (
    mediaId: string,
    input: {
      title: string;
      start_sec: number;
      end_sec: number;
      note?: string;
      create_topic?: boolean;
    },
  ) =>
    postJson<{ media: MediaItem; clip: MediaClip; spawned_topic: Topic | null }>(
      `/api/media/${encodeURIComponent(mediaId)}/clips`,
      input,
    ),

  deleteMediaItem: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/media/${encodeURIComponent(id)}`),

  // ── Infinite Nested Outliner & Portals ──────────────────────────
  getOutlinerDoc: (docId: string) =>
    request<OutlinerNode[]>(`/api/outliner/${encodeURIComponent(docId)}`),

  saveOutlinerDoc: (docId: string, nodes: OutlinerNode[]) =>
    putJson<{ nodes: OutlinerNode[]; synced_cards_count: number }>(
      `/api/outliner/${encodeURIComponent(docId)}`,
      { nodes },
    ),

  getOutlinerBlock: (blockId: string) =>
    request<OutlinerNode>(`/api/outliner/block/${encodeURIComponent(blockId)}`),

  searchOutlinerBlocks: (query = '') =>
    request<OutlinerNode[]>(`/api/outliner/search?q=${encodeURIComponent(query)}`),

  getBlockRefs: (blockId: string) =>
    request<BlockRefsSummary>(`/api/outliner/block/${encodeURIComponent(blockId)}/refs`),

  getBlockRefCounts: (docId: string) =>
    request<Record<string, number>>(`/api/outliner/${encodeURIComponent(docId)}/ref-counts`),

  getDocReferences: (docId: string) =>
    request<DocReferencesResult>(`/api/outliner/${encodeURIComponent(docId)}/references`),

  updateOutlinerBlockText: (blockId: string, text: string) =>
    patchJson<OutlinerNode>(`/api/outliner/block/${encodeURIComponent(blockId)}`, { text }),

  linkUnlinkedMention: (input: { targetTitle: string; docId: string; blockId?: string | null }) =>
    postJson<{ updated: boolean; text: string }>('/api/outliner/references/link', input),

  // ── RemNote Tag Property Tables ─────────────────────────────────
  listTagSchemas: () => request<TagSchema[]>('/api/tag-schemas'),

  createTagSchema: (input: {
    tag_name: string;
    description?: string;
    columns: TagSchemaColumn[];
  }) => postJson<TagSchema>('/api/tag-schemas', input),

  deleteTagSchema: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/tag-schemas/${encodeURIComponent(id)}`),

  listTagRows: (schemaId: string) =>
    request<TagTableRow[]>(`/api/tag-schemas/${encodeURIComponent(schemaId)}/rows`),

  upsertTagRow: (
    schemaId: string,
    input: { id?: string; title: string; entity_id?: string | null; values: Record<string, string> },
  ) => postJson<TagTableRow>(`/api/tag-schemas/${encodeURIComponent(schemaId)}/rows`, input),

  deleteTagRow: (rowId: string) =>
    deleteRequest<{ deleted: string }>(`/api/tag-rows/${encodeURIComponent(rowId)}`),

  generateCardsFromTagSchema: (schemaId: string) =>
    postJson<{ created_count: number; cards: Card[] }>(
      `/api/tag-schemas/${encodeURIComponent(schemaId)}/generate-cards`,
    ),

  createInlineCloze: (
    topicId: string,
    input: {
      selected_text: string;
      block_index?: number;
      block_uid?: string | null;
      hint?: string;
    },
  ) =>
    postJson<{
      topic: Topic;
      cards: Card[];
      created_count: number;
      deduplicated: boolean;
      cloze_token: string;
      sync_key: string;
    }>(`/api/topics/${encodeURIComponent(topicId)}/inline-cloze`, input),

  captureQuickItem: (input: {
    text: string;
    context?: string;
    translation?: string;
    sourceApp?: string;
    sourceUrl?: string;
    kind?: 'vocab' | 'extract' | 'url';
    idempotencyKey?: string;
  }) =>
    postJson<{
      kind: 'vocab' | 'extract' | 'url';
      deduplicated: boolean;
      idempotency_key: string;
      daily_note_id: string | null;
      entry_markdown: string | null;
      inbox_item?: CaptureInboxItemDto | null;
    }>('/api/capture', input),

  listCaptureInbox: (opts?: { status?: 'pending' | 'triaged' | 'archived' | 'all'; limit?: number }) =>
    request<{
      items: CaptureInboxItemDto[];
      pending_count: number;
      total_count: number;
    }>(withQuery('/api/capture/inbox', { status: opts?.status, limit: opts?.limit })),

  triageCaptureItem: (input: {
    item_id: string;
    action: 'cloze' | 'reading' | 'vocab' | 'archive';
    cloze_text?: string;
    title?: string;
  }) =>
    postJson<{
      item: CaptureInboxItemDto;
      deduplicated: boolean;
      action: 'cloze' | 'reading' | 'vocab' | 'archive';
      card?: Card | null;
      topic?: Topic | null;
    }>('/api/capture/triage', input),
};

export interface CaptureInboxItemDto {
  id: string;
  kind: 'vocab' | 'extract' | 'url';
  text: string;
  context?: string;
  translation?: string;
  sourceApp?: string;
  sourceUrl?: string;
  idempotency_key: string;
  status: 'pending' | 'triaged' | 'archived';
  triaged_action?: 'cloze' | 'reading' | 'vocab' | 'archive';
  result_id?: string;
  created_at: number;
  updated_at: number;
}
