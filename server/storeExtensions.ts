import type { StoreContext } from './db/context.ts';
import {
  captureQuickItem,
  listCaptureInbox,
  triageCaptureItem,
  type CaptureInboxStatus,
  type CaptureTriageInput,
  type QuickCaptureInput,
} from './domains/captureService.ts';
import {
  createInlineCloze,
  type CreateInlineClozeInput,
} from './domains/inlineClozeService.ts';
import { exportMarkdownBundleZip, exportRoamJson } from './vault/roamAndBundleExport.ts';
import {
  exportFullBundleJson,
  importExternalBundle,
} from './domains/externalTransferService.ts';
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
  checkBlockEmbedCycle,
  getBlockRefCountsForDoc,
  getBlockRefs,
  getDocReferences,
  getOutlinerBlock,
  getOutlinerDoc,
  linkUnlinkedMention,
  listTagRows,
  listTagSchemas,
  saveOutlinerDoc,
  searchOutlinerBlocks,
  updateOutlinerBlockText,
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
  getDailyBundle,
  getOrCreateDailyNote,
  getReadingActivityAnalytics,
  listExamProjections,
  listIncrementalTasks,
  listSleepLogs,
  updateIncrementalTask,
} from './domains/plannerService.ts';
import {
  exportCausalDelta,
  getDistillationDrafts,
  getSemanticInsights,
  getSyncStatus,
  mergeCausalDelta,
  updateEngineScaleConfig,
} from './domains/semanticAndSyncService.ts';
import { runStructuredQuery } from './domains/structuredQueryService.ts';
import {
  createSavedSubset,
  deleteSavedSubset,
  getSavedSubsetCards,
  listSavedSubsets,
  triageLeechCard,
} from './domains/subsetsAndLeechService.ts';

/**
 * Symbiote 扩展领域门面基类：聚合媒体、大纲标签表、考试/昼夜规划、子集与同步等委托方法。
 */
export class SymbioteStoreExtensions {
  protected readonly ctx: StoreContext;

  constructor(ctx: StoreContext) {
    this.ctx = ctx;
  }

  async createOcclusionCards(input: Parameters<typeof createOcclusionCards>[1]) {
    return createOcclusionCards(this.ctx, input);
  }
  async captureQuickItem(input: QuickCaptureInput) {
    return captureQuickItem(this.ctx, input);
  }
  listCaptureInbox(opts?: { status?: CaptureInboxStatus | 'all'; limit?: number }) {
    return listCaptureInbox(this.ctx, opts);
  }
  async triageCaptureItem(input: CaptureTriageInput) {
    return triageCaptureItem(this.ctx, input);
  }
  async createInlineCloze(topicId: string, input: CreateInlineClozeInput) {
    return createInlineCloze(this.ctx, topicId, input);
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
  async runStructuredQuery(input: Parameters<typeof runStructuredQuery>[1]) {
    return runStructuredQuery(this.ctx, input);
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
  getBlockRefs(blockId: string) {
    return getBlockRefs(this.ctx, blockId);
  }
  getBlockRefCountsForDoc(docId: string) {
    return getBlockRefCountsForDoc(this.ctx, docId);
  }
  checkBlockEmbedCycle(sourceBlockId: string, targetBlockId: string) {
    return checkBlockEmbedCycle(this.ctx, sourceBlockId, targetBlockId);
  }
  getDocReferences(docId: string) {
    return getDocReferences(this.ctx, docId);
  }
  async updateOutlinerBlockText(blockId: string, text: string) {
    return updateOutlinerBlockText(this.ctx, blockId, text);
  }
  async linkUnlinkedMention(input: Parameters<typeof linkUnlinkedMention>[1]) {
    return linkUnlinkedMention(this.ctx, input);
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
  async getDailyBundle(dateStr?: string) {
    return getDailyBundle(this.ctx, dateStr);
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
  exportRoamJson() {
    return exportRoamJson(this.ctx);
  }
  exportMarkdownBundleZip() {
    return exportMarkdownBundleZip(this.ctx);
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
}
