import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DAY_MS,
  MEDIA_KINDS,
  OCCLUSION_MODES,
  SUBSET_TARGETS,
} from '../../shared/constants.ts';
import type {
  OcclusionMask,
  OutlinerNode,
  SubsetRule,
  TagSchemaColumn,
} from '../../shared/types.ts';
import {
  mimeForMediaAssetName,
  resolveMediaAssetPath,
  saveMediaAsset,
} from '../assets.ts';
import { MAX_MEDIA_BYTES } from '../config.ts';
import type { SymbioteStore } from '../store.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalBoolean,
  optionalEnum,
  optionalNullableString,
  optionalNumber,
  optionalQueryNumber,
  optionalString,
  optionalStringArray,
  pipeFileSafely,
  readBinaryBody,
  readJsonBody,
  readOptionalJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';

const BATCH_ACTIONS = ['set_priority', 'move_parent', 'auto_a_factor', 'archive', 'delete'] as const;

export async function handleAdvancedRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  // --- Phase 1: Image Occlusion Cards ---
  if (method === 'POST' && pathname === '/api/cards/occlusion') {
    const body = assertJsonObject(await readJsonBody(req));
    const masks = Array.isArray(body.masks) ? (body.masks as OcclusionMask[]) : [];
    const data = await store.createOcclusionCards({
      topic_id: optionalNullableString(body, 'topic_id'),
      note_id: optionalNullableString(body, 'note_id'),
      image_url: requireString(body, 'image_url', 'image_url'),
      image_width: optionalNumber(body, 'image_width'),
      image_height: optionalNumber(body, 'image_height'),
      mode: optionalEnum(body, 'mode', OCCLUSION_MODES, 'mode') ?? 'hide_all_guess_one',
      masks,
      title: optionalString(body, 'title'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  // --- Phase 3: SuperMemo 18 Auto-Queue, Batch Ops, Advance, Drill & Subset ---
  if (method === 'POST' && pathname === '/api/topics/batch') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.batchMutateTopics({
      topic_ids: optionalStringArray(body, 'topic_ids', 'topic_ids') ?? [],
      action: optionalEnum(body, 'action', BATCH_ACTIONS, 'action') ?? 'set_priority',
      priority: optionalNumber(body, 'priority'),
      parent_id: optionalNullableString(body, 'parent_id'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/reading/auto-queue') {
    const body = await readOptionalJsonBody(req);
    const data = store.runAutoQueueOptimization({
      protect_top_percent: optionalNumber(body, 'protect_top_percent'),
      daily_budget: optionalNumber(body, 'daily_budget'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/cards/advance') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = await store.advanceCards({
      count: optionalNumber(body, 'count'),
      topic_id: optionalNullableString(body, 'topic_id'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/stream/drill') {
    const mode = url.searchParams.get('mode') === 'random_test' ? 'random_test' : 'final_drill';
    const topicId = url.searchParams.get('topic_id');
    const limit = optionalQueryNumber(url, 'limit', { min: 1, max: 100 });
    const data = await store.getDrillCards(mode, { topic_id: topicId, limit });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/subset/query') {
    const body = assertJsonObject(await readJsonBody(req));
    const structuredQuery = optionalString(body, 'query')?.trim();
    if (structuredQuery) {
      const data = await store.runStructuredQuery({
        query: structuredQuery,
        limit: optionalNumber(body, 'limit'),
        now_ms: optionalNumber(body, 'now_ms'),
      });
      sendJson(res, 200, { ok: true, data });
      return true;
    }
    const target = optionalEnum(body, 'target', SUBSET_TARGETS, 'target') ?? 'topics';
    const rules = Array.isArray(body.rules) ? (body.rules as SubsetRule[]) : [];
    const data = await store.querySubset({ target, rules });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  // --- Phase 2 & 3: Media Upload (PDF/Audio/Video) & Media Items ---
  if (method === 'POST' && pathname === '/api/media/upload') {
    const buf = await readBinaryBody(req, MAX_MEDIA_BYTES, '媒体文件');
    const saved = saveMediaAsset(store.assetsDir, buf);
    sendJson(res, 201, {
      ok: true,
      data: {
        ...saved,
        url: `/api/media/file/${encodeURIComponent(saved.name)}`,
      },
    });
    return true;
  }

  const mediaFileMatch = /^\/api\/media\/file\/([^/]+)$/.exec(pathname);
  if (method === 'GET' && mediaFileMatch) {
    const name = decodePathParam(mediaFileMatch[1]!);
    const full = resolveMediaAssetPath(store.assetsDir, name);
    if (!full || !fs.existsSync(full)) {
      sendJson(res, 404, { ok: false, error: 'media file not found' });
      return true;
    }
    await pipeFileSafely(full, res, {
      'Content-Type': mimeForMediaAssetName(name),
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/media') {
    const kindParam = url.searchParams.get('kind');
    const kind =
      kindParam === 'pdf' || kindParam === 'audio' || kindParam === 'video' ? kindParam : undefined;
    sendJson(res, 200, { ok: true, data: store.listMediaItems(kind) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/media') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.createMediaItem({
      kind: optionalEnum(body, 'kind', MEDIA_KINDS, 'kind') ?? 'audio',
      title: optionalString(body, 'title') ?? '',
      topic_id: optionalNullableString(body, 'topic_id'),
      asset_url: optionalNullableString(body, 'asset_url'),
      external_url: optionalNullableString(body, 'external_url'),
      duration_sec: optionalNumber(body, 'duration_sec'),
      total_pages: optionalNumber(body, 'total_pages'),
      transcript_raw: optionalString(body, 'transcript_raw'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const mediaClipMatch = /^\/api\/media\/([^/]+)\/clips$/.exec(pathname);
  if (method === 'POST' && mediaClipMatch) {
    const id = decodePathParam(mediaClipMatch[1]!);
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.addMediaClip(id, {
      title: optionalString(body, 'title') ?? '',
      start_sec: optionalNumber(body, 'start_sec') ?? 0,
      end_sec: optionalNumber(body, 'end_sec') ?? 15,
      note: optionalString(body, 'note'),
      create_topic: optionalBoolean(body, 'create_topic'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const mediaIdMatch = /^\/api\/media\/([^/]+)$/.exec(pathname);
  if (mediaIdMatch) {
    const id = decodePathParam(mediaIdMatch[1]!);
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      const data = store.updateMediaItem(id, {
        title: optionalString(body, 'title'),
        last_position_sec: optionalNumber(body, 'last_position_sec'),
        current_page: optionalNumber(body, 'current_page'),
        total_pages: optionalNumber(body, 'total_pages'),
        duration_sec: optionalNumber(body, 'duration_sec'),
        transcript_raw: optionalString(body, 'transcript_raw'),
      });
      sendJson(res, 200, { ok: true, data });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: store.deleteMediaItem(id) });
      return true;
    }
  }

  // --- Phase 2: Infinite Nested Zoomable Outliner & Live Portals ---
  if (method === 'GET' && pathname === '/api/outliner/search') {
    const q = url.searchParams.get('q') ?? '';
    sendJson(res, 200, { ok: true, data: store.searchOutlinerBlocks(q) });
    return true;
  }

  const outlinerBlockRefsMatch = /^\/api\/outliner\/block\/([^/]+)\/refs$/.exec(pathname);
  if (method === 'GET' && outlinerBlockRefsMatch) {
    const blockId = decodePathParam(outlinerBlockRefsMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.getBlockRefs(blockId) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/outliner/references/link') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = await store.linkUnlinkedMention({
      targetTitle: requireString(body, 'targetTitle', 'targetTitle'),
      docId: requireString(body, 'docId', 'docId'),
      blockId: optionalString(body, 'blockId') ?? null,
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  const outlinerRefCountsMatch = /^\/api\/outliner\/([^/]+)\/ref-counts$/.exec(pathname);
  if (method === 'GET' && outlinerRefCountsMatch) {
    const docId = decodePathParam(outlinerRefCountsMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.getBlockRefCountsForDoc(docId) });
    return true;
  }

  const outlinerDocRefsMatch = /^\/api\/outliner\/([^/]+)\/references$/.exec(pathname);
  if (method === 'GET' && outlinerDocRefsMatch) {
    const docId = decodePathParam(outlinerDocRefsMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.getDocReferences(docId) });
    return true;
  }

  const outlinerBlockMatch = /^\/api\/outliner\/block\/([^/]+)$/.exec(pathname);
  if (outlinerBlockMatch) {
    const blockId = decodePathParam(outlinerBlockMatch[1]!);
    if (method === 'GET') {
      const block = store.getOutlinerBlock(blockId);
      if (!block) {
        sendJson(res, 404, { ok: false, error: 'block not found' });
        return true;
      }
      sendJson(res, 200, { ok: true, data: block });
      return true;
    }
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      const updated = await store.updateOutlinerBlockText(blockId, requireString(body, 'text', 'text'));
      sendJson(res, 200, { ok: true, data: updated });
      return true;
    }
  }

  const outlinerDocMatch = /^\/api\/outliner\/([^/]+)$/.exec(pathname);
  if (outlinerDocMatch) {
    const docId = decodePathParam(outlinerDocMatch[1]!);
    if (method === 'GET') {
      sendJson(res, 200, { ok: true, data: store.getOutlinerDoc(docId) });
      return true;
    }
    if (method === 'PUT') {
      const body = assertJsonObject(await readJsonBody(req));
      const nodes = Array.isArray(body.nodes) ? (body.nodes as OutlinerNode[]) : [];
      const data = await store.saveOutlinerDoc(docId, nodes);
      sendJson(res, 200, { ok: true, data });
      return true;
    }
  }

  // --- Phase 3: RemNote Tag Property Tables / Schemas ---
  if (method === 'GET' && pathname === '/api/tag-schemas') {
    sendJson(res, 200, { ok: true, data: store.listTagSchemas() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/tag-schemas') {
    const body = assertJsonObject(await readJsonBody(req));
    const columns = Array.isArray(body.columns) ? (body.columns as TagSchemaColumn[]) : [];
    const data = store.createTagSchema({
      tag_name: requireString(body, 'tag_name', 'tag_name'),
      description: optionalString(body, 'description'),
      columns,
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const tagGenCardsMatch = /^\/api\/tag-schemas\/([^/]+)\/generate-cards$/.exec(pathname);
  if (method === 'POST' && tagGenCardsMatch) {
    const schemaId = decodePathParam(tagGenCardsMatch[1]!);
    sendJson(res, 201, { ok: true, data: await store.generateCardsFromTagSchema(schemaId) });
    return true;
  }

  const tagRowsMatch = /^\/api\/tag-schemas\/([^/]+)\/rows$/.exec(pathname);
  if (tagRowsMatch) {
    const schemaId = decodePathParam(tagRowsMatch[1]!);
    if (method === 'GET') {
      sendJson(res, 200, { ok: true, data: store.listTagRows(schemaId) });
      return true;
    }
    if (method === 'POST') {
      const body = assertJsonObject(await readJsonBody(req));
      const values =
        body.values && typeof body.values === 'object' && !Array.isArray(body.values)
          ? (body.values as Record<string, string>)
          : {};
      const data = store.upsertTagRow(schemaId, {
        id: optionalString(body, 'id'),
        title: requireString(body, 'title', 'title'),
        entity_id: optionalNullableString(body, 'entity_id'),
        values,
      });
      sendJson(res, 201, { ok: true, data });
      return true;
    }
  }

  const tagRowDeleteMatch = /^\/api\/tag-rows\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && tagRowDeleteMatch) {
    const rowId = decodePathParam(tagRowDeleteMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.deleteTagRow(rowId) });
    return true;
  }

  const tagSchemaDeleteMatch = /^\/api\/tag-schemas\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && tagSchemaDeleteMatch) {
    const id = decodePathParam(tagSchemaDeleteMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.deleteTagSchema(id) });
    return true;
  }

  // --- Phase 3: Exam Countdown Scheduler & Daily Documents ---
  if (method === 'GET' && pathname === '/api/exams') {
    sendJson(res, 200, { ok: true, data: await store.listExamProjections() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/exams') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = await store.createExamPlan({
      title: requireString(body, 'title', 'title'),
      exam_date_ms: optionalNumber(body, 'exam_date_ms') ?? Date.now() + 14 * DAY_MS,
      scope_topic_id: optionalNullableString(body, 'scope_topic_id'),
      target_retention: optionalNumber(body, 'target_retention'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const examDeleteMatch = /^\/api\/exams\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && examDeleteMatch) {
    const id = decodePathParam(examDeleteMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.deleteExamPlan(id) });
    return true;
  }

  const dailyBundleMatch = /^\/api\/daily\/(\d{4}-\d{2}-\d{2})\/bundle$/.exec(pathname);
  if (method === 'GET' && dailyBundleMatch) {
    const data = await store.getDailyBundle(dailyBundleMatch[1]!);
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/notes/daily') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = await store.getOrCreateDailyNote(optionalString(body, 'date'));
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  // --- Phase 2 & 3: Reading Activity Visualization + SleepChart & Circadian Profile ---
  if (method === 'GET' && pathname === '/api/analytics/reading-activity') {
    const days = optionalQueryNumber(url, 'days', { min: 1, max: 365 }) ?? 14;
    sendJson(res, 200, { ok: true, data: store.getReadingActivityAnalytics(days) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/sleep/logs') {
    sendJson(res, 200, { ok: true, data: store.listSleepLogs() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/sleep/logs') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.createSleepLog({
      sleep_start_ms: optionalNumber(body, 'sleep_start_ms') ?? Date.now() - 8 * 3_600_000,
      wake_end_ms: optionalNumber(body, 'wake_end_ms') ?? Date.now(),
      quality: optionalNumber(body, 'quality'),
      note: optionalString(body, 'note'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const sleepDeleteMatch = /^\/api\/sleep\/logs\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && sleepDeleteMatch) {
    const id = decodePathParam(sleepDeleteMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.deleteSleepLog(id) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/sleep/circadian') {
    sendJson(res, 200, { ok: true, data: store.getCircadianProfile() });
    return true;
  }

  // --- Phase 3: SuperMemo 18 Incremental Tasklists ---
  if (method === 'GET' && pathname === '/api/tasks') {
    sendJson(res, 200, { ok: true, data: store.listIncrementalTasks() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/tasks') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.createIncrementalTask({
      title: requireString(body, 'title', 'title'),
      value_score: optionalNumber(body, 'value_score'),
      time_min: optionalNumber(body, 'time_min'),
      priority: optionalNumber(body, 'priority'),
      topic_id: optionalNullableString(body, 'topic_id'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const taskIdMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
  if (taskIdMatch) {
    const id = decodePathParam(taskIdMatch[1]!);
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      const status = body.status === 'done' || body.status === 'open' ? body.status : undefined;
      const data = store.updateIncrementalTask(id, {
        title: optionalString(body, 'title'),
        value_score: optionalNumber(body, 'value_score'),
        time_min: optionalNumber(body, 'time_min'),
        priority: optionalNumber(body, 'priority'),
        status,
      });
      sendJson(res, 200, { ok: true, data });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: store.deleteIncrementalTask(id) });
      return true;
    }
  }

  return false;
}
