import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SyncDeltaBundle } from '../../shared/causalSync.ts';
import { SUBSET_TARGETS } from '../../shared/constants.ts';
import type { SubsetRule } from '../../shared/types.ts';
import { MAX_EXTERNAL_BUNDLE_BYTES } from '../config.ts';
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
  readJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';

const TRIAGE_ACTIONS = ['split', 'rewrite', 'suspend'] as const;
const PRECISIONS = ['fp16', 'fp32'] as const;

export async function handleV2Routes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  // ── Saved Smart Subsets ─────────────────────────────────────────
  if (method === 'GET' && pathname === '/api/subsets') {
    sendJson(res, 200, { ok: true, data: await store.listSavedSubsets() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/subsets') {
    const body = assertJsonObject(await readJsonBody(req));
    const target = optionalEnum(body, 'target', SUBSET_TARGETS, 'target') ?? 'cards';
    const rules = Array.isArray(body.rules)
      ? (body.rules as SubsetRule[])
      : body.rule && typeof body.rule === 'object'
        ? [body.rule as SubsetRule]
        : [];
    const data = await store.createSavedSubset({
      name: requireString(body, 'name', '子集名称'),
      target,
      rules,
      pinned: optionalBoolean(body, 'pinned'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const subsetCardsMatch = /^\/api\/subsets\/([^/]+)\/cards$/.exec(pathname);
  if (method === 'GET' && subsetCardsMatch) {
    const id = decodePathParam(subsetCardsMatch[1]!);
    sendJson(res, 200, { ok: true, data: await store.getSavedSubsetCards(id) });
    return true;
  }

  const subsetDeleteMatch = /^\/api\/subsets\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && subsetDeleteMatch) {
    const id = decodePathParam(subsetDeleteMatch[1]!);
    sendJson(res, 200, { ok: true, data: store.deleteSavedSubset(id) });
    return true;
  }

  // ── Guided Leech Triage ─────────────────────────────────────────
  const triageMatch = /^\/api\/cards\/([^/]+)\/triage$/.exec(pathname);
  if (method === 'POST' && triageMatch) {
    const id = decodePathParam(triageMatch[1]!);
    const body = assertJsonObject(await readJsonBody(req));
    const action = optionalEnum(body, 'action', TRIAGE_ACTIONS, 'action') ?? 'rewrite';
    const splitCards = Array.isArray(body.split_cards)
      ? body.split_cards
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            front: String(item.front ?? ''),
            back: String(item.back ?? ''),
          }))
      : undefined;
    const mnemonic = optionalString(body, 'mnemonic')?.trim();
    const rawBack = optionalString(body, 'back');
    const finalBack =
      rawBack !== undefined && mnemonic
        ? `${rawBack}\n\n[助记线索] ${mnemonic}`
        : rawBack;
    const data = await store.triageLeechCard(id, {
      action,
      front: optionalString(body, 'front'),
      back: finalBack,
      reset_progress: optionalBoolean(body, 'reset_progress') ?? optionalBoolean(body, 'reset_history'),
      split_cards: splitCards,
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  // ── External Multi-Source Import & Bundle Export ────────────────
  if (method === 'POST' && pathname === '/api/import/external') {
    const body = assertJsonObject(await readJsonBody(req, MAX_EXTERNAL_BUNDLE_BYTES));
    const data = await store.importExternalBundle({
      content: requireString(body, 'content', '导入内容'),
      filename: optionalString(body, 'filename') ?? optionalString(body, 'deck_name'),
      parent_id: optionalNullableString(body, 'parent_id'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/export/bundle.json') {
    const json = await store.exportFullBundleJson();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="lectio-deck-bundle.json"',
      'Cache-Control': 'no-store',
    });
    res.end(json);
    return true;
  }

  // ── Local Hybrid Semantic Insights & Distillation Drafts ────────
  if (method === 'GET' && pathname === '/api/semantic/insights') {
    const sourceTopicId = url.searchParams.get('source_id') || undefined;
    const threshold = optionalQueryNumber(url, 'threshold', { min: 0.05, max: 0.99 });
    const data = await store.getSemanticInsights({ sourceTopicId, threshold });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/semantic/distill') {
    const body = assertJsonObject(await readJsonBody(req));
    const text = requireString(body, 'text', '待蒸馏文本');
    sendJson(res, 200, { ok: true, data: { drafts: store.getDistillationDrafts(text) } });
    return true;
  }

  // ── Causal Event Log Sync & Large-Vault Engine Scale Config ─────
  if (method === 'GET' && pathname === '/api/sync/status') {
    sendJson(res, 200, { ok: true, data: store.getSyncStatus() });
    return true;
  }

  if (method === 'PATCH' && pathname === '/api/sync/engine-config') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.updateEngineScaleConfig({
      state_precision: optionalEnum(body, 'state_precision', PRECISIONS, 'state_precision'),
      active_window_limit: optionalNumber(body, 'active_window_limit'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/sync/export') {
    const sinceHlc =
      Number(url.searchParams.get('since_hlc') ?? url.searchParams.get('since_ms') ?? '0') || 0;
    const bundle = store.exportCausalDelta(sinceHlc);
    sendJson(res, 200, { ok: true, data: bundle });
    return true;
  }

  if (method === 'POST' && pathname === '/api/sync/merge') {
    const body = assertJsonObject(await readJsonBody(req, MAX_EXTERNAL_BUNDLE_BYTES));
    const bundle = (body.bundle ?? body) as unknown as SyncDeltaBundle;
    const data = await store.mergeCausalDelta(bundle);
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  // ── Native PDF Annotations & Audio Sentence-Mining Cards ────────
  const pdfAnnMatch = /^\/api\/media\/([^/]+)\/annotations$/.exec(pathname);
  if (method === 'POST' && pdfAnnMatch) {
    const mediaId = decodePathParam(pdfAnnMatch[1]!);
    const body = assertJsonObject(await readJsonBody(req));
    const annText =
      optionalString(body, 'text')?.trim() ||
      requireString(body, 'quote', '摘录文本');
    const data = await store.addPdfAnnotation(mediaId, {
      page: optionalNumber(body, 'page') ?? 1,
      text: annText,
      note: optionalString(body, 'note'),
      create_extract: optionalBoolean(body, 'create_extract'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const audioCardMatch = /^\/api\/media\/([^/]+)\/audio-card$/.exec(pathname);
  if (method === 'POST' && audioCardMatch) {
    const mediaId = decodePathParam(audioCardMatch[1]!);
    const body = assertJsonObject(await readJsonBody(req));
    const cueText =
      optionalString(body, 'text')?.trim() ||
      requireString(body, 'transcript', '例句文本');
    const data = await store.createAudioClipCard(mediaId, {
      text: cueText,
      translation: optionalString(body, 'translation'),
      start_sec: optionalNumber(body, 'start_sec') ?? 0,
      end_sec: optionalNumber(body, 'end_sec') ?? 10,
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  return false;
}
