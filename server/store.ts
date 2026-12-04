import type { DatabaseSync } from 'node:sqlite';
import type {
  AtomicNote, Card, CardRatingPreview, ChapterImportResult, ChapterPlanPayload, CurveComparison,
  CustomFontItem, EntityRevision,
  ExternalDocEntry, ExternalFolder, Extract, HealthStatus, NoteRevision,
  MemoryAnalyticsPayload, ReadFontFamily, ReadingTelemetry, RevisionEntityType,
  SchedulerMode, SearchResults, StreamQueuePayload,
  Topic, TopicBranchStats, TrashItem, TrashRestoreResult, UndoHistorySummary, UndoRedoResult,
  VaultFilePreview, VaultImportResult, VaultStatus, VaultSyncResult,
  VaultTextCaptureInput, VaultTextCaptureResult, VaultUrlClipInput, VaultUrlClipResult,
  VocabLookup, VocabPayload, VocabWord, WorkspaceSettings, WorkspaceSnapshot,
} from '../shared/types.ts';
import {
  PREDICTION_CACHE_TTL_MS,
  StoreContext,
  type HttpResponseCacheEntry,
} from './db/context.ts';
import { ForbiddenError } from './errors.ts';
import {
  createCard, deleteCard, forgetCard, listCardsWithLiveRecall, scheduleCardInterval, snoozeCards, updateCard,
} from './domains/cardsService.ts';
import {
  bootAndHydrateEngine, health, rebuildEngine, saveEngineCheckpoint, switchEngine,
} from './domains/engineService.ts';
import {
  exportFullBundleJson,
  importExternalBundle,
} from './domains/externalTransferService.ts';
import {
  blockOrdOf, createExtract, deleteExtract, listExtracts, promoteExtractToTopic, updateExtract,
} from './domains/extractsService.ts';
import {
  deleteFont, getFontFile, listFonts, uploadFont,
} from './domains/fontsService.ts';
import { searchAll, type LinkIndex } from './domains/linksAndSearch.ts';
import {
  addMediaClip,
  addPdfAnnotation,
  createAudioClipCard,
  createMediaItem,
  deleteMediaItem,
  listMediaItems,
  updateMediaItem,
} from './domains/mediaService.ts';
import {
  getCardRatingPreview,
  getMemoryAnalytics,
} from './domains/memoryAnalyticsService.ts';
import {
  createNote, deleteNote, getNoteRevisions, listNotes, updateNote,
} from './domains/notesService.ts';
import {
  advanceCards,
  batchMutateTopics,
  createOcclusionCards,
  getDrillCards,
  querySubset,
  runAutoQueueOptimization,
} from './domains/occlusionAndBatchService.ts';
import {
  createTagSchema,
  deleteTagRow,
  deleteTagSchema,
  generateCardsFromTagSchema,
  getOutlinerBlock,
  getOutlinerDoc,
  listTagRows,
  listTagSchemas,
  saveOutlinerDoc,
  searchOutlinerBlocks,
  upsertTagRow,
} from './domains/outlinerAndTagTablesService.ts';
import {
  createExamPlan,
  createIncrementalTask,
  createSleepLog,
  deleteExamPlan,
  deleteIncrementalTask,
  deleteSleepLog,
  getCircadianProfile,
  getOrCreateDailyNote,
  getReadingActivityAnalytics,
  listExamProjections,
  listIncrementalTasks,
  listSleepLogs,
  updateIncrementalTask,
} from './domains/plannerService.ts';
import {
  exportRevlogCsv, getCardCurve, getStreamPayload, submitReview, undoReview,
} from './domains/reviewsService.ts';
import {
  countTrash, emptyTrash, getUndoHistory, listRevisions, listTrash,
  purgeTrashItem, redoLastAction, restoreRevision, restoreTrashItem, undoLastAction,
} from './domains/safetyService.ts';
import {
  exportCausalDelta,
  getDistillationDrafts,
  getSemanticInsights,
  getSyncStatus,
  mergeCausalDelta,
  updateEngineScaleConfig,
} from './domains/semanticAndSyncService.ts';
import {
  createSavedSubset,
  deleteSavedSubset,
  getSavedSubsetCards,
  listSavedSubsets,
  triageLeechCard,
} from './domains/subsetsAndLeechService.ts';
import {
  advanceTopic, completeTopicDone, createTopic, deleteTopic, duplicateTopic, executeBranchAction,
  getReadingQueue, getTopic, getTopicBranchStats, listTopics, moveTopic, runReadingMercy,
  splitTopic, updateTopic,
} from './domains/topicsService.ts';
import {
  batchMarkVocabKnown, createVocabCard, listVocab, lookupVocab, lookupVocabOnline, updateVocab,
  upsertVocab,
} from './domains/vocabService.ts';
import {
  addExternalFolder, getSnapshot, getTelemetry, importExternalDoc, importTextbook, listExternalDocs,
  listExternalFolders, removeExternalFolder, resetWorkspace, seedStarterPack, syncMirrorNow,
  updateSettings,
} from './domains/workspaceService.ts';
import type { EngineManager } from './scheduler/engineManager.ts';
import type { RwkvSidecarAdapter } from './scheduler/rwkvAdapter.ts';
import type { EngineBootSource } from './scheduler/types.ts';
import {
  exportAnkiTsv, exportTopicMarkdown, exportVaultZipBuffer,
  importVaultChapters, importVaultFiles, importVaultText, importVaultUrl, planVaultChapters,
} from './vault/vaultIoService.ts';
import { getVaultStatus, readVaultFilePreview, syncVaultNow, syncVaultPush } from './vault/vaultSync.ts';

export interface SymbioteStoreOptions {
  /** 是否允许启用 Python RWKV 侧车；false 时强制纯 TypeScript FSRS-6，预留多用户 RWKV 接口。 */
  allowRwkv?: boolean;
}

/**
 * Symbiote 核心存储与领域门面：组合 StoreContext 与各领域服务，完整保留公开 API。
 */
export class SymbioteStore {
  private readonly ctx: StoreContext;
  private readonly allowRwkv: boolean;
  private readyPromise: Promise<void> | null = null;

  readonly dataDir: string;
  readonly dbPath: string;
  readonly mirrorDir: string;
  readonly vaultDir: string;
  readonly assetsDir: string;
  readonly checkpointDir: string;
  readonly fontsDir: string;
  readonly db: DatabaseSync;
  readonly engine: EngineManager;
  readonly rwkv: RwkvSidecarAdapter;

  constructor(dataDir?: string, options?: SymbioteStoreOptions) {
    this.ctx = new StoreContext(dataDir);
    this.allowRwkv = options?.allowRwkv !== false;
    const syncUnifiedVault = () => {
      if (!this.ctx.isPullingVault) {
        syncVaultPush(this.ctx);
      }
    };
    this.ctx.onVaultSync = syncUnifiedVault;
    this.ctx.onMirrorRefresh = syncUnifiedVault;
    this.dataDir = this.ctx.dataDir;
    this.dbPath = this.ctx.dbPath;
    this.vaultDir = this.ctx.vaultDir;
    this.mirrorDir = this.ctx.vaultDir;
    this.assetsDir = this.ctx.assetsDir;
    this.checkpointDir = this.ctx.checkpointDir;
    this.fontsDir = this.ctx.fontsDir;
    this.db = this.ctx.db;
    this.engine = this.ctx.engine;
    this.rwkv = this.ctx.engine.rwkv;
  }

  get rwkvAllowed(): boolean {
    return this.allowRwkv;
  }

  get lastEngineBootSource(): EngineBootSource {
    return this.ctx.engine.getBootSource();
  }

  get activeMode(): SchedulerMode { return this.ctx.activeMode; }
  get effectiveMode(): SchedulerMode { return this.ctx.engine.getEffectiveMode(); }
  get targetRetention(): number { return this.ctx.targetRetention; }
  get dailyReadingBudget(): number { return this.ctx.dailyReadingBudget; }
  get readFontSize(): number { return this.ctx.readFontSize; }
  get readLeading(): number { return this.ctx.readLeading; }
  get uiFontScale(): number { return this.ctx.uiFontScale; }
  get readFontFamily(): ReadFontFamily { return this.ctx.readFontFamily; }
  get readFontCustomFamily(): string { return this.ctx.readFontCustomFamily; }
  get activeHookTopicId(): string | null { return this.ctx.activeHookTopicId; }
  getSetting(key: string): string { return this.ctx.getSetting(key); }
  setSetting(key: string, value: string): void { this.ctx.setSetting(key, value); }
  getSettings(): WorkspaceSettings { return this.ctx.getSettings(); }

  updateSettings(patch: Parameters<typeof updateSettings>[1]): WorkspaceSettings {
    return updateSettings(this.ctx, patch);
  }

  async init(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        if (!this.ctx.getSetting('initialized')) {
          seedStarterPack(this.ctx);
          this.ctx.setSetting('initialized', '1');
          if (!this.allowRwkv) {
            this.ctx.setSetting('scheduler_mode', 'fsrs-6');
          }
        }
        const bootMode: SchedulerMode = this.allowRwkv ? this.activeMode : 'fsrs-6';
        await bootAndHydrateEngine(this.ctx, bootMode, { persistSetting: this.allowRwkv });
        const topicCountRow = this.ctx.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM topics');
        const topicCount = Number(topicCountRow?.c ?? 0);
        if (topicCount <= 200) {
          try {
            syncVaultPush(this.ctx);
          } catch {
            // 启动时 Vault 同步失败不阻塞服务初始化
          }
        }
      })();
    }
    return this.readyPromise;
  }

  async close(): Promise<void> {
    const topicCountRow = this.ctx.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM topics');
    if (Number(topicCountRow?.c ?? 0) <= 200) {
      this.ctx.flushVaultSync();
    } else {
      this.ctx.cancelPendingVaultSync();
    }
    if (this.ctx.engine.getEffectiveMode() !== 'fsrs-6') {
      try {
        await saveEngineCheckpoint(this.ctx);
      } catch {
        // 关闭时 checkpoint 失败不应阻止数据库正常收尾
      }
    }
    await this.ctx.close();
  }

  async switchEngine(mode: SchedulerMode): Promise<WorkspaceSnapshot> {
    if (!this.allowRwkv && mode !== 'fsrs-6') {
      throw new ForbiddenError(
        'RWKV 神经调度器暂未对当前账号开放（已预留，当前使用纯 TypeScript FSRS-6 引擎）',
        'RWKV_RESERVED',
      );
    }
    return switchEngine(this.ctx, mode, () => this.getSnapshot());
  }

  async rebuildEngine() { return rebuildEngine(this.ctx); }
  async saveEngineCheckpoint() { return saveEngineCheckpoint(this.ctx); }

  async resetWorkspace(includeStarter: boolean): Promise<WorkspaceSnapshot> {
    return resetWorkspace(this.ctx, includeStarter);
  }

  async importTextbook() {
    return importTextbook(this.ctx);
  }

  searchAll(q: string): SearchResults { return searchAll(this.ctx, q); }
  listTopics(linkIndex?: LinkIndex): Topic[] { return listTopics(this.ctx, linkIndex); }
  getTopic(id: string): Topic | null { return getTopic(this.ctx, id); }
  getReadingQueue(topics?: Topic[]): Topic[] { return getReadingQueue(this.ctx, topics); }

  createTopic(input: Parameters<typeof createTopic>[1]): Topic {
    return createTopic(this.ctx, input);
  }

  updateTopic(id: string, patch: Parameters<typeof updateTopic>[2]): Topic {
    return updateTopic(this.ctx, id, patch);
  }

  moveTopic(id: string, input: Parameters<typeof moveTopic>[2]): Topic {
    return moveTopic(this.ctx, id, input);
  }

  deleteTopic(id: string, opts?: { cascade?: boolean }): { deleted: string; deleted_count: number } {
    return deleteTopic(this.ctx, id, opts);
  }

  completeTopicDone(id: string): { topic: Topic; preserved_children: number; preserved_cards: number } {
    return completeTopicDone(this.ctx, id);
  }

  advanceTopic(id: string, input: Parameters<typeof advanceTopic>[2]): { topic: Topic; next_topic_id: string | null } {
    return advanceTopic(this.ctx, id, input);
  }

  splitTopic(id: string, input: Parameters<typeof splitTopic>[2]): { parent: Topic; child: Topic } {
    return splitTopic(this.ctx, id, input);
  }

  duplicateTopic(id: string, opts?: Parameters<typeof duplicateTopic>[2]): Topic {
    return duplicateTopic(this.ctx, id, opts);
  }

  getTopicBranchStats(id: string): TopicBranchStats {
    return getTopicBranchStats(this.ctx, id);
  }

  executeBranchAction(id: string, input: Parameters<typeof executeBranchAction>[2]) {
    return executeBranchAction(this.ctx, id, input);
  }

  runReadingMercy(): { postponed_count: number } { return runReadingMercy(this.ctx); }
  blockOrdOf(extractId: string): number | null { return blockOrdOf(this.ctx, extractId); }
  listExtracts(topicId?: string): Extract[] {
    if (topicId !== undefined) return listExtracts(this.ctx, topicId);
    const revision = this.ctx.cacheRevision();
    const cached = this.ctx.extractsCache;
    if (cached && cached.revision === revision) {
      return cached.extracts.slice();
    }
    const fresh = listExtracts(this.ctx);
    this.ctx.extractsCache = { revision, extracts: fresh };
    return fresh.slice();
  }

  async createExtract(
    input: Parameters<typeof createExtract>[1],
  ): Promise<{ extract: Extract; auto_cards: Card[]; child_topic?: Topic }> {
    return createExtract(this.ctx, input);
  }

  promoteExtractToTopic(
    extractId: string,
    opts?: Parameters<typeof promoteExtractToTopic>[2],
  ): { extract: Extract; child_topic: Topic } {
    return promoteExtractToTopic(this.ctx, extractId, opts);
  }

  updateExtract(id: string, patch: Parameters<typeof updateExtract>[2]): Extract {
    return updateExtract(this.ctx, id, patch);
  }

  deleteExtract(id: string): { deleted: string } { return deleteExtract(this.ctx, id); }

  async createCard(input: Parameters<typeof createCard>[1]): Promise<{ cards: Card[] }> {
    return createCard(this.ctx, input);
  }

  async updateCard(id: string, patch: Parameters<typeof updateCard>[2]): Promise<Card> {
    return updateCard(this.ctx, id, patch);
  }

  async deleteCard(id: string): Promise<{ deleted: string; rebuilt_reviews: number }> {
    return deleteCard(this.ctx, id);
  }

  async forgetCard(id: string): ReturnType<typeof forgetCard> { return forgetCard(this.ctx, id); }

  async snoozeCards(input: Parameters<typeof snoozeCards>[1]): ReturnType<typeof snoozeCards> {
    return snoozeCards(this.ctx, input);
  }

  async scheduleCardInterval(id: string, days: number): ReturnType<typeof scheduleCardInterval> {
    return scheduleCardInterval(this.ctx, id, days);
  }

  async listCardsWithLiveRecall(queryTimestampMs = Date.now(), cardIds?: string[]): Promise<Card[]> {
    return listCardsWithLiveRecall(this.ctx, queryTimestampMs, cardIds);
  }

  listVocab(topicId: string | null = null): VocabPayload { return listVocab(this.ctx, topicId); }

  lookupVocab(
    rawWord: string,
    topicId: string | null = null,
    blockUid: string | null = null,
  ): VocabLookup {
    return lookupVocab(this.ctx, rawWord, topicId, blockUid);
  }

  async lookupVocabOnline(
    rawWord: string,
    topicId: string | null = null,
    blockUid: string | null = null,
    opts?: Parameters<typeof lookupVocabOnline>[4],
  ): Promise<VocabLookup> {
    return lookupVocabOnline(this.ctx, rawWord, topicId, blockUid, opts);
  }

  upsertVocab(input: Parameters<typeof upsertVocab>[1]): VocabWord {
    return upsertVocab(this.ctx, input);
  }

  updateVocab(id: string, patch: Parameters<typeof updateVocab>[2]): VocabWord {
    return updateVocab(this.ctx, id, patch);
  }

  batchMarkVocabKnown(
    input: Parameters<typeof batchMarkVocabKnown>[1],
  ): ReturnType<typeof batchMarkVocabKnown> {
    return batchMarkVocabKnown(this.ctx, input);
  }

  async createVocabCard(
    id: string,
    input: Parameters<typeof createVocabCard>[2] = {},
  ): Promise<{ card: Card; word: VocabWord }> {
    return createVocabCard(this.ctx, id, input);
  }

  async getStreamPayload(opts?: Parameters<typeof getStreamPayload>[1]): Promise<StreamQueuePayload> {
    return getStreamPayload(this.ctx, opts);
  }

  async getCardCurve(cardId: string): Promise<CurveComparison> {
    return getCardCurve(this.ctx, cardId);
  }

  async submitReview(input: Parameters<typeof submitReview>[1]): ReturnType<typeof submitReview> {
    return submitReview(this.ctx, input);
  }

  async undoReview(
    opts?: Parameters<typeof undoReview>[1],
  ): Promise<{ undone_card_id: string; remaining_undo_depth: number; stream: StreamQueuePayload }> {
    return undoReview(this.ctx, opts);
  }

  listNotes(linkIndex?: LinkIndex): AtomicNote[] { return listNotes(this.ctx, linkIndex); }

  async createNote(input: Parameters<typeof createNote>[1]): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
    return createNote(this.ctx, input);
  }

  async updateNote(
    id: string,
    patch: Parameters<typeof updateNote>[2],
  ): Promise<{ note: AtomicNote; synced_cards: Card[] }> {
    return updateNote(this.ctx, id, patch);
  }

  getNoteRevisions(noteId: string): NoteRevision[] { return getNoteRevisions(this.ctx, noteId); }
  async deleteNote(id: string): Promise<{ deleted: string }> { return deleteNote(this.ctx, id); }
  listExternalFolders(): ExternalFolder[] { return listExternalFolders(this.ctx); }

  addExternalFolder(
    input: Parameters<typeof addExternalFolder>[1],
  ): { folder: ExternalFolder; docs: ExternalDocEntry[] } {
    return addExternalFolder(this.ctx, input);
  }

  listExternalDocs(query?: string): ExternalDocEntry[] { return listExternalDocs(this.ctx, query); }

  importExternalDoc(input: Parameters<typeof importExternalDoc>[1]): Topic {
    return importExternalDoc(this.ctx, input);
  }

  removeExternalFolder(id: string): { deleted: string } { return removeExternalFolder(this.ctx, id); }

  syncMirrorNow(): { mirror_dir: string; file_count: number; files_written: number; files: string[] } {
    return syncMirrorNow(this.ctx);
  }

  syncMirror(): { mirror_dir: string; file_count: number; files_written: number; files: string[] } {
    return syncMirrorNow(this.ctx);
  }

  getVaultStatus(): VaultStatus { return getVaultStatus(this.ctx); }

  readVaultFilePreview(relPath: string): VaultFilePreview {
    return readVaultFilePreview(this.ctx, relPath);
  }

  async syncVaultNow(opts?: { pullExternal?: boolean }): Promise<VaultSyncResult> {
    return syncVaultNow(this.ctx, opts);
  }

  async importVaultFiles(input: Parameters<typeof importVaultFiles>[1]): Promise<VaultImportResult> {
    return importVaultFiles(this.ctx, input);
  }

  async importVaultUrl(
    input: VaultUrlClipInput,
    opts?: { allowLoopbackForTest?: boolean },
  ): Promise<VaultUrlClipResult> {
    return importVaultUrl(this.ctx, input, opts);
  }

  async importVaultText(input: VaultTextCaptureInput): Promise<VaultTextCaptureResult> {
    return importVaultText(this.ctx, input);
  }

  planChapters(input: Parameters<typeof planVaultChapters>[0]): ChapterPlanPayload {
    return planVaultChapters(input);
  }

  importChapters(input: Parameters<typeof importVaultChapters>[1]): ChapterImportResult {
    return importVaultChapters(this.ctx, input);
  }

  exportVaultZipBuffer(): Buffer { return exportVaultZipBuffer(this.ctx); }

  exportTopicMarkdown(topicId: string, includeExtracts = true): { filename: string; content: string } {
    return exportTopicMarkdown(this.ctx, topicId, includeExtracts);
  }

  exportAnkiTsv(): string { return exportAnkiTsv(this.ctx); }
  exportRevlogCsv(): string { return exportRevlogCsv(this.ctx); }
  getTelemetry(): ReadingTelemetry { return getTelemetry(this.ctx); }
  health(): HealthStatus { return health(this.ctx); }
  dataRevision(): string { return this.ctx.dataRevision(); }
  httpCacheTag(scopeKey: string): string { return this.ctx.httpCacheTag(scopeKey); }

  async getSnapshot(opts?: Parameters<typeof getSnapshot>[1]): Promise<WorkspaceSnapshot> {
    const revision = this.ctx.cacheRevision();
    const key = `${revision}|${opts?.horizonSec ?? 0}|${opts?.targetRetention ?? ''}|${opts?.includeUnseen ?? true}|${opts?.scopeTopicId ?? ''}|${opts?.includeBodies ?? true}|${opts?.compactStream ?? false}|${opts?.includeCards ?? true}|${opts?.includeExtracts ?? true}|${opts?.streamLimit ?? ''}`;
    const now = Date.now();
    const cached = this.ctx.snapshotCache;
    if (cached && cached.key === key && now - cached.at < PREDICTION_CACHE_TTL_MS) {
      return cached.snapshot;
    }
    const snapshot = await getSnapshot(this.ctx, opts);
    if (this.ctx.cacheRevision() === revision) {
      this.ctx.snapshotCache = { key, at: Date.now(), snapshot };
    }
    return snapshot;
  }

  getCachedHttpResponse(key: string, etag: string): HttpResponseCacheEntry | null {
    return this.ctx.getCachedHttpResponse(key, etag);
  }

  setCachedHttpResponse(key: string, entry: HttpResponseCacheEntry): void {
    this.ctx.setCachedHttpResponse(key, entry);
  }

  getCardRatingPreview(cardId: string, targetRetention?: number): CardRatingPreview {
    return getCardRatingPreview(this.ctx, cardId, targetRetention);
  }

  async getMemoryAnalytics(
    opts?: Parameters<typeof getMemoryAnalytics>[1],
  ): Promise<MemoryAnalyticsPayload> {
    return getMemoryAnalytics(this.ctx, opts);
  }

  // --- Phase 1-3 Advanced Features ---
  async createOcclusionCards(input: Parameters<typeof createOcclusionCards>[1]) {
    return createOcclusionCards(this.ctx, input);
  }
  batchMutateTopics(input: Parameters<typeof batchMutateTopics>[1]) {
    return batchMutateTopics(this.ctx, input);
  }
  runAutoQueueOptimization(opts?: Parameters<typeof runAutoQueueOptimization>[1]) {
    return runAutoQueueOptimization(this.ctx, opts);
  }
  async advanceCards(input: Parameters<typeof advanceCards>[1]) {
    return advanceCards(this.ctx, input);
  }
  async getDrillCards(
    mode: Parameters<typeof getDrillCards>[1],
    opts?: Parameters<typeof getDrillCards>[2],
  ) {
    return getDrillCards(this.ctx, mode, opts);
  }
  async querySubset(input: Parameters<typeof querySubset>[1]) {
    return querySubset(this.ctx, input);
  }
  listMediaItems(kind?: Parameters<typeof listMediaItems>[1]) {
    return listMediaItems(this.ctx, kind);
  }
  createMediaItem(input: Parameters<typeof createMediaItem>[1]) {
    return createMediaItem(this.ctx, input);
  }
  updateMediaItem(id: string, patch: Parameters<typeof updateMediaItem>[2]) {
    return updateMediaItem(this.ctx, id, patch);
  }
  addMediaClip(mediaId: string, input: Parameters<typeof addMediaClip>[2]) {
    return addMediaClip(this.ctx, mediaId, input);
  }
  deleteMediaItem(id: string) {
    return deleteMediaItem(this.ctx, id);
  }
  getOutlinerDoc(docId: string) {
    return getOutlinerDoc(this.ctx, docId);
  }
  async saveOutlinerDoc(docId: string, nodes: Parameters<typeof saveOutlinerDoc>[2]) {
    return saveOutlinerDoc(this.ctx, docId, nodes);
  }
  getOutlinerBlock(blockId: string) {
    return getOutlinerBlock(this.ctx, blockId);
  }
  searchOutlinerBlocks(query?: string) {
    return searchOutlinerBlocks(this.ctx, query);
  }
  listTagSchemas() {
    return listTagSchemas(this.ctx);
  }
  createTagSchema(input: Parameters<typeof createTagSchema>[1]) {
    return createTagSchema(this.ctx, input);
  }
  deleteTagSchema(id: string) {
    return deleteTagSchema(this.ctx, id);
  }
  listTagRows(schemaId: string) {
    return listTagRows(this.ctx, schemaId);
  }
  upsertTagRow(schemaId: string, input: Parameters<typeof upsertTagRow>[2]) {
    return upsertTagRow(this.ctx, schemaId, input);
  }
  deleteTagRow(rowId: string) {
    return deleteTagRow(this.ctx, rowId);
  }
  async generateCardsFromTagSchema(schemaId: string) {
    return generateCardsFromTagSchema(this.ctx, schemaId);
  }
  async listExamProjections() {
    return listExamProjections(this.ctx);
  }
  async createExamPlan(input: Parameters<typeof createExamPlan>[1]) {
    return createExamPlan(this.ctx, input);
  }
  deleteExamPlan(id: string) {
    return deleteExamPlan(this.ctx, id);
  }
  async getOrCreateDailyNote(dateStr?: string) {
    return getOrCreateDailyNote(this.ctx, dateStr);
  }
  listSleepLogs() {
    return listSleepLogs(this.ctx);
  }
  createSleepLog(input: Parameters<typeof createSleepLog>[1]) {
    return createSleepLog(this.ctx, input);
  }
  deleteSleepLog(id: string) {
    return deleteSleepLog(this.ctx, id);
  }
  getCircadianProfile() {
    return getCircadianProfile(this.ctx);
  }
  getReadingActivityAnalytics(daysCount?: number) {
    return getReadingActivityAnalytics(this.ctx, daysCount);
  }
  listIncrementalTasks() {
    return listIncrementalTasks(this.ctx);
  }
  createIncrementalTask(input: Parameters<typeof createIncrementalTask>[1]) {
    return createIncrementalTask(this.ctx, input);
  }
  updateIncrementalTask(id: string, patch: Parameters<typeof updateIncrementalTask>[2]) {
    return updateIncrementalTask(this.ctx, id, patch);
  }
  deleteIncrementalTask(id: string) {
    return deleteIncrementalTask(this.ctx, id);
  }

  // ── V2 Iteration: Smart Subsets, Leech Triage, Importers, Semantic, Causal Sync, PDF/Audio ─
  listSavedSubsets() {
    return listSavedSubsets(this.ctx);
  }
  createSavedSubset(input: Parameters<typeof createSavedSubset>[1]) {
    return createSavedSubset(this.ctx, input);
  }
  deleteSavedSubset(id: string) {
    return deleteSavedSubset(this.ctx, id);
  }
  getSavedSubsetCards(id: string) {
    return getSavedSubsetCards(this.ctx, id);
  }
  triageLeechCard(cardId: string, input: Parameters<typeof triageLeechCard>[2]) {
    return triageLeechCard(this.ctx, cardId, input);
  }
  importExternalBundle(input: Parameters<typeof importExternalBundle>[1]) {
    return importExternalBundle(this.ctx, input);
  }
  exportFullBundleJson() {
    return exportFullBundleJson(this.ctx);
  }
  getSemanticInsights(opts?: Parameters<typeof getSemanticInsights>[1]) {
    return getSemanticInsights(this.ctx, opts);
  }
  getDistillationDrafts(text: string) {
    return getDistillationDrafts(text);
  }
  getSyncStatus() {
    return getSyncStatus(this.ctx);
  }
  updateEngineScaleConfig(input: Parameters<typeof updateEngineScaleConfig>[1]) {
    return updateEngineScaleConfig(this.ctx, input);
  }
  exportCausalDelta(sinceHlc?: number) {
    return exportCausalDelta(this.ctx, sinceHlc);
  }
  mergeCausalDelta(bundle: Parameters<typeof mergeCausalDelta>[1]) {
    return mergeCausalDelta(this.ctx, bundle);
  }
  addPdfAnnotation(mediaId: string, input: Parameters<typeof addPdfAnnotation>[2]) {
    return addPdfAnnotation(this.ctx, mediaId, input);
  }
  createAudioClipCard(mediaId: string, input: Parameters<typeof createAudioClipCard>[2]) {
    return createAudioClipCard(this.ctx, mediaId, input);
  }

  // ── Safety Suite: Trash, Entity Revisions, Global Undo/Redo, Custom Fonts ──
  listTrash(): { items: TrashItem[]; count: number } {
    return listTrash(this.ctx);
  }
  countTrash(): number {
    return countTrash(this.ctx);
  }
  restoreTrashItem(
    trashId: string,
  ): Promise<{ restored: TrashRestoreResult; snapshot: WorkspaceSnapshot }> {
    return restoreTrashItem(this.ctx, trashId, () => this.getSnapshot());
  }
  purgeTrashItem(trashId: string): { purged: boolean; id: string } {
    return purgeTrashItem(this.ctx, trashId);
  }
  emptyTrash(): { purged_count: number } {
    return emptyTrash(this.ctx);
  }
  listRevisions(
    entityType: RevisionEntityType,
    entityId: string,
    limit?: number,
  ): { revisions: EntityRevision[] } {
    return listRevisions(this.ctx, entityType, entityId, limit);
  }
  restoreRevision(
    revisionId: string,
  ): Promise<{ restored: EntityRevision; snapshot: WorkspaceSnapshot }> {
    return restoreRevision(this.ctx, revisionId, () => this.getSnapshot());
  }
  getUndoHistory(limit?: number): UndoHistorySummary {
    return getUndoHistory(this.ctx, limit);
  }
  undoLastAction(): Promise<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }> {
    return undoLastAction(this.ctx, () => this.getSnapshot());
  }
  redoLastAction(): Promise<{ result: UndoRedoResult; snapshot: WorkspaceSnapshot }> {
    return redoLastAction(this.ctx, () => this.getSnapshot());
  }
  listFonts(): { fonts: CustomFontItem[] } {
    return listFonts(this.ctx);
  }
  uploadFont(buf: Buffer, originalName: string, displayName?: string): CustomFontItem {
    return uploadFont(this.ctx, buf, originalName, displayName);
  }
  getFontFile(id: string) {
    return getFontFile(this.ctx, id);
  }
  deleteFont(id: string): { deleted: boolean; id: string } {
    return deleteFont(this.ctx, id);
  }
}
