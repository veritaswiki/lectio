import type { SyncDeltaBundle } from '../../shared/causalSync.ts';
import type {
  AssetUpload,
  BootstrapPayload,
  ChapterImportResult,
  ChapterPlanPayload,
  CustomFontItem,
  EntityRevision,
  ExternalDocEntry,
  ExternalFolder,
  ExternalImportResult,
  HealthStatus,
  ReadFontFamily,
  RevisionEntityType,
  SchedulerMode,
  SearchResults,
  SyncStatusPayload,
  Topic,
  TrashItem,
  TrashRestoreResult,
  UndoRedoResult,
  VaultFilePreview,
  VaultImportItemInput,
  VaultImportResult,
  VaultImportTarget,
  VaultStatus,
  VaultSyncResult,
  VaultTextCaptureInput,
  VaultTextCaptureResult,
  VaultUrlClipInput,
  VaultUrlClipResult,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import {
  assetUrl,
  deleteRequest,
  patchJson,
  postJson,
  request,
  uploadBinary,
  withQuery,
} from './http.ts';

export const systemApi = {
  // ── System / Snapshot / Settings / Search ───────────────────────
  assetUrl,

  getHealth: () => request<HealthStatus>('/api/health'),

  getBootstrap: (params?: {
    horizon_sec?: number;
    target_retention?: number;
    include_unseen?: boolean;
    topic_id?: string | null;
    active_topic_id?: string | null;
    include_bodies?: boolean;
    compact_stream?: boolean;
    include_cards?: boolean;
    include_extracts?: boolean;
    stream_limit?: number;
    reading_queue_limit?: number;
  }) =>
    request<BootstrapPayload>(
      withQuery('/api/bootstrap', {
        horizon_sec: params?.horizon_sec,
        target_retention: params?.target_retention,
        include_unseen: params?.include_unseen,
        topic_id: params?.topic_id || undefined,
        active_topic_id: params?.active_topic_id || undefined,
        include_bodies: params?.include_bodies,
        compact_stream: params?.compact_stream,
        include_cards: params?.include_cards,
        include_extracts: params?.include_extracts,
        stream_limit: params?.stream_limit,
        reading_queue_limit: params?.reading_queue_limit,
      }),
    ),

  getSnapshot: (params?: {
    horizon_sec?: number;
    target_retention?: number;
    include_unseen?: boolean;
    topic_id?: string | null;
    include_bodies?: boolean;
    compact_stream?: boolean;
    include_cards?: boolean;
    include_extracts?: boolean;
    stream_limit?: number;
    reading_queue_limit?: number;
  }) =>
    request<WorkspaceSnapshot>(
      withQuery('/api/snapshot', {
        horizon_sec: params?.horizon_sec,
        target_retention: params?.target_retention,
        include_unseen: params?.include_unseen,
        topic_id: params?.topic_id || undefined,
        include_bodies: params?.include_bodies,
        compact_stream: params?.compact_stream,
        include_cards: params?.include_cards,
        include_extracts: params?.include_extracts,
        stream_limit: params?.stream_limit,
        reading_queue_limit: params?.reading_queue_limit,
      }),
    ),

  searchWorkspace: (q: string, opts?: { signal?: AbortSignal }) =>
    request<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`, { signal: opts?.signal }),

  updateSettings: (
    patch: Partial<{
      target_retention: number;
      daily_reading_budget: number;
      read_font_size: number;
      read_leading: number;
      ui_font_scale: number;
      read_font_family: ReadFontFamily;
      read_font_custom_family: string;
      active_hook_topic_id: string | null;
    }>,
  ) => patchJson<WorkspaceSettings>('/api/settings', patch),

  uploadAsset: (file: File) => uploadBinary<AssetUpload>('/api/assets', file),

  resetWorkspace: (includeStarter: boolean) =>
    postJson<WorkspaceSnapshot>('/api/workspace/reset', { include_starter: includeStarter }),

  importTextbook: () =>
    postJson<{
      snapshot: WorkspaceSnapshot;
      root_topic_id: string;
      added_topics: number;
      added_extracts: number;
      added_cards: number;
      added_notes: number;
      added_vocab: number;
    }>('/api/workspace/import-textbook'),

  // ── Engine ──────────────────────────────────────────────────────
  switchEngine: (mode: SchedulerMode) =>
    postJson<WorkspaceSnapshot>('/api/engine/switch', { mode }),

  saveCheckpoint: () =>
    postJson<{ checkpoint_path: string; checkpoint_bytes: number; latency_ms: number }>(
      '/api/engine/checkpoint',
    ),

  rebuildEngine: () =>
    postJson<{ retained_review_count: number; catalog_card_count: number; latency_ms: number }>(
      '/api/engine/rebuild',
    ),

  // ── Vault & Chapter Ingest ──────────────────────────────────────
  getVaultStatus: () => request<VaultStatus>('/api/vault/status'),

  getVaultFile: (relPath: string) =>
    request<VaultFilePreview>(`/api/vault/file?path=${encodeURIComponent(relPath)}`),

  syncVault: (pullExternal = true) =>
    postJson<VaultSyncResult>('/api/vault/sync', { pull_external: pullExternal }),

  importVaultFiles: (input: {
    parent_id?: string | null;
    target?: VaultImportTarget;
    priority?: number;
    items: VaultImportItemInput[];
  }) => postJson<VaultImportResult>('/api/vault/import-files', input),

  importVaultUrl: (input: VaultUrlClipInput) =>
    postJson<VaultUrlClipResult>('/api/vault/import-url', input),

  importVaultText: (input: VaultTextCaptureInput) =>
    postJson<VaultTextCaptureResult>('/api/vault/import-text', input),

  planChapters: (input: { markdown: string; title?: string; target_chars?: number }) =>
    postJson<ChapterPlanPayload>('/api/vault/plan-chapters', {
      content: input.markdown,
      title: input.title,
      target_chars: input.target_chars,
    }),

  importChapters: (input: {
    book_title: string;
    parent_id?: string | null;
    priority?: number;
    chapters: Array<{ title: string; body: string }>;
  }) => postJson<ChapterImportResult>('/api/vault/import-chapters', input),

  // ── External Folders ────────────────────────────────────────────
  addExternalFolder: (input: { folder_path: string; label?: string }) =>
    postJson<{ folder: ExternalFolder; docs: ExternalDocEntry[] }>('/api/folders', input),

  getExternalDocs: (query?: string) =>
    request<ExternalDocEntry[]>(withQuery('/api/folders/docs', { q: query || undefined })),

  importExternalDoc: (input: { abs_path: string; priority?: number; parent_id?: string | null }) =>
    postJson<Topic>('/api/folders/import', input),

  deleteExternalFolder: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/folders/${encodeURIComponent(id)}`),

  // ── External Import / Export URLs / Causal Sync ─────────────────
  importExternalBundle: (input: {
    format?: 'auto' | 'anki_tsv' | 'anki_json' | 'kindle_clippings';
    content: string;
    deck_name?: string;
    replay_revlog?: boolean;
  }) => postJson<ExternalImportResult>('/api/import/external', input),

  exportBundleUrl: '/api/export/bundle.json',

  getExportVaultZipUrl: () => '/api/export/vault.zip',
  getExportAnkiTsvUrl: () => '/api/export/anki.tsv',
  getExportRevlogUrl: () => '/api/export/revlog.csv',
  getExportProjectZipUrl: () => '/api/export/project.zip',
  getExportRoamJsonUrl: () => '/api/export/roam-json',
  getExportMarkdownBundleUrl: () => '/api/export/markdown-bundle',
  getExportTopicMdUrl: (topicId: string) =>
    `/api/export/topic/${encodeURIComponent(topicId)}.md?include_extracts=1`,

  getSyncStatus: () => request<SyncStatusPayload>('/api/sync/status'),

  updateEngineScaleConfig: (patch: {
    state_precision?: 'fp16' | 'fp32';
    active_window_limit?: number;
  }) => patchJson<SyncStatusPayload>('/api/sync/engine-config', patch),

  exportSyncDelta: (sinceMs = 0) =>
    request<SyncDeltaBundle>(`/api/sync/export?since_ms=${encodeURIComponent(String(sinceMs))}`),

  mergeSyncDelta: (bundle: SyncDeltaBundle) =>
    postJson<{
      applied: number;
      duplicates: number;
      checksum_valid: boolean;
      replayed_engine: boolean;
      status: SyncStatusPayload;
    }>('/api/sync/merge', bundle),

  // ── Trash / Entity Revisions / Global Undo-Redo / Custom Fonts ──
  listTrash: () => request<{ items: TrashItem[]; count: number }>('/api/trash'),

  restoreTrashItem: (id: string) =>
    postJson<{ restored: TrashRestoreResult; snapshot: WorkspaceSnapshot }>(
      `/api/trash/${encodeURIComponent(id)}/restore`,
    ),

  purgeTrashItem: (id: string) =>
    deleteRequest<{ purged: boolean; id: string }>(`/api/trash/${encodeURIComponent(id)}`),

  emptyTrash: () => deleteRequest<{ purged_count: number }>('/api/trash'),

  listRevisions: (entityType: RevisionEntityType, entityId: string, limit = 50) =>
    request<{ revisions: EntityRevision[] }>(
      withQuery('/api/revisions', {
        entity_type: entityType,
        entity_id: entityId,
        limit,
      }),
    ),

  restoreRevision: (revisionId: string) =>
    postJson<{ restored: EntityRevision; snapshot: WorkspaceSnapshot }>(
      `/api/revisions/${encodeURIComponent(revisionId)}/restore`,
    ),

  undoLastAction: () =>
    postJson<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }>('/api/actions/undo'),

  redoLastAction: () =>
    postJson<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }>('/api/actions/redo'),

  listFonts: () => request<{ fonts: CustomFontItem[] }>('/api/fonts'),

  uploadFont: (file: File, displayName?: string) => {
    const extraHeaders: Record<string, string> = {
      'X-File-Name': encodeURIComponent(file.name),
    };
    if (displayName && displayName.trim()) {
      extraHeaders['X-Font-Name'] = encodeURIComponent(displayName.trim());
    }
    return uploadBinary<CustomFontItem>('/api/fonts', file, extraHeaders);
  },

  deleteFont: (id: string) =>
    deleteRequest<{ deleted: boolean; id: string }>(`/api/fonts/${encodeURIComponent(id)}`),
};
