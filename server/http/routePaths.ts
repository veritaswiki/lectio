/**
 * Canonical API Route Paths — Single Source of Truth
 *
 * Shared by HTTP route handlers (`router.ts`, `vaultRoutes.ts`, `contentRoutes.ts`, etc.)
 * and `server/auth/quotaGuard.ts` so quota enforcement and route matching can never drift.
 */

export const ROUTE_PATHS = {
  // Core content
  topics: '/api/topics',
  topicsBatch: '/api/topics/batch',
  readingMercy: '/api/reading/mercy',
  extracts: '/api/extracts',
  cards: '/api/cards',
  cardsBatch: '/api/cards/batch',
  cardsOcclusion: '/api/cards/occlusion',
  cardsSnooze: '/api/cards/snooze',
  reviews: '/api/reviews',
  reviewsUndo: '/api/reviews/undo',
  vocab: '/api/vocab',
  vocabLookup: '/api/vocab/lookup',
  vocabBatchKnown: '/api/vocab/batch-known',
  capture: '/api/capture',
  captureInbox: '/api/capture/inbox',
  captureTriage: '/api/capture/triage',
  guestPreview: '/api/guest/preview',
  notes: '/api/notes',

  // Vault & workspace import/export
  vaultStatus: '/api/vault/status',
  vaultFile: '/api/vault/file',
  vaultSync: '/api/vault/sync',
  vaultPlanChapters: '/api/vault/plan-chapters',
  vaultImportChapters: '/api/vault/import-chapters',
  vaultImportFiles: '/api/vault/import-files',
  vaultImportUrl: '/api/vault/import-url',
  vaultImportText: '/api/vault/import-text',
  workspaceReset: '/api/workspace/reset',
  workspaceImportTextbook: '/api/workspace/import-textbook',
  importExternal: '/api/import/external',
  importBundle: '/api/import/bundle',

  // Binary / storage uploads
  assets: '/api/assets',
  fonts: '/api/fonts',
  mediaUpload: '/api/media/upload',

  // Host folders & exports
  folders: '/api/folders',
  foldersDocs: '/api/folders/docs',
  foldersImport: '/api/folders/import',
  exportVaultZip: '/api/export/vault.zip',
  exportProjectZip: '/api/export/project.zip',
  exportAnkiTsv: '/api/export/anki.tsv',
  exportRevlogCsv: '/api/export/revlog.csv',
  exportRoamJson: '/api/export/roam-json',
  exportMarkdownBundle: '/api/export/markdown-bundle',
} as const;

export const ROUTE_PATTERNS = {
  topicAdvance: /^\/api\/topics\/([^/]+)\/advance$/,
  topicSplit: /^\/api\/topics\/([^/]+)\/split$/,
  topicDone: /^\/api\/topics\/([^/]+)\/done$/,
  topicDuplicate: /^\/api\/topics\/([^/]+)\/duplicate$/,
  topicBranchStats: /^\/api\/topics\/([^/]+)\/branch-stats$/,
  topicBranchAction: /^\/api\/topics\/([^/]+)\/branch-action$/,
  topicMove: /^\/api\/topics\/([^/]+)\/move$/,
  topicInlineCloze: /^\/api\/topics\/([^/]+)\/inline-cloze$/,
  topicById: /^\/api\/topics\/([^/]+)$/,
  extractPromoteTopic: /^\/api\/extracts\/([^/]+)\/promote-topic$/,
  extractById: /^\/api\/extracts\/([^/]+)$/,
  cardForget: /^\/api\/cards\/([^/]+)\/forget$/,
  cardSchedule: /^\/api\/cards\/([^/]+)\/schedule$/,
  cardCurve: /^\/api\/cards\/([^/]+)\/curve$/,
  cardPreview: /^\/api\/cards\/([^/]+)\/preview$/,
  cardById: /^\/api\/cards\/([^/]+)$/,
  vocabCard: /^\/api\/vocab\/([^/]+)\/card$/,
  vocabById: /^\/api\/vocab\/([^/]+)$/,
  noteRevisions: /^\/api\/notes\/([^/]+)\/revisions$/,
  noteById: /^\/api\/notes\/([^/]+)$/,
  mediaAudioCard: /^\/api\/media\/([^/]+)\/audio-card$/,
  tagSchemaGenerateCards: /^\/api\/tag-schemas\/([^/]+)\/generate-cards$/,
  tagsGenerateCards: /^\/api\/tags\/([^/]+)\/generate-cards$/,
  exportTopicMarkdown: /^\/api\/export\/topic\/([^/]+)\.md$/,
} as const;
