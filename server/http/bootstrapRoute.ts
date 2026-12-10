import type { IncomingMessage, ServerResponse } from 'node:http';
import { TARGET_RETENTION_MAX, TARGET_RETENTION_MIN } from '../../shared/constants.ts';
import type {
  AuthMode,
  AuthStatusPayload,
  BootstrapPayload,
  RwkvPolicy,
} from '../../shared/types.ts';
import { buildAuthStatus } from '../auth/authStore.ts';
import { getGuestPreviewSnapshot } from '../domains/guestPreviewService.ts';
import type { SymbioteStore } from '../store.ts';
import {
  buildWeakEtag,
  matchesIfNoneMatch,
  optionalQueryBool,
  optionalQueryNumber,
  sendJson,
  sendNotModified,
  sendPreEncodedJson,
} from './httpUtils.ts';

function parseBootstrapQuery(url: URL) {
  return {
    horizonSec: optionalQueryNumber(url, 'horizon_sec', { min: 0, max: 365 * 86_400 }),
    targetRetention: optionalQueryNumber(url, 'target_retention', {
      min: TARGET_RETENTION_MIN,
      max: TARGET_RETENTION_MAX,
    }),
    includeUnseen: optionalQueryBool(url, 'include_unseen'),
    scopeTopicId: url.searchParams.get('topic_id'),
    streamLimit: optionalQueryNumber(url, 'stream_limit', { min: 1, max: 50_000 }),
    readingQueueLimit: optionalQueryNumber(url, 'reading_queue_limit', { min: 1, max: 50_000 }),
    includeBodies: optionalQueryBool(url, 'include_bodies', false) ?? false,
    compactStream: optionalQueryBool(url, 'compact_stream', true) ?? true,
    includeCards: optionalQueryBool(url, 'include_cards', false) ?? false,
    includeExtracts: optionalQueryBool(url, 'include_extracts', false) ?? false,
    requestedActiveTopicId: (url.searchParams.get('active_topic_id') ?? '').trim() || null,
  };
}

export function handleBootstrapGuest(
  res: ServerResponse,
  authMode: AuthMode,
  rwkvPolicy: RwkvPolicy,
): void {
  const snapshot = getGuestPreviewSnapshot();
  const activeTopicId =
    snapshot.reading_queue.find((t) => !t.is_folder)?.id ??
    snapshot.topics.find((t) => !t.is_folder)?.id ??
    null;
  const data: BootstrapPayload = {
    auth: buildAuthStatus(authMode, rwkvPolicy, null),
    snapshot,
    custom_fonts: [],
    active_topic_id: activeTopicId,
    active_topic_extracts: [],
  };
  sendJson(res, 200, { ok: true, data });
}

export async function sendCachedStoreJson<T>(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  scopeKey: string,
  produce: () => Promise<T>,
): Promise<void> {
  const etag = buildWeakEtag(store.httpCacheTag(scopeKey));
  if (matchesIfNoneMatch(req, etag)) {
    sendNotModified(res, etag);
    return;
  }
  const cachedBuf = store.getCachedHttpResponse(scopeKey, etag);
  if (cachedBuf) {
    sendPreEncodedJson(res, 200, cachedBuf);
    return;
  }
  const data = await produce();
  const responseEtag = buildWeakEtag(store.httpCacheTag(scopeKey));
  const entry = {
    etag: responseEtag,
    raw: Buffer.from(JSON.stringify({ ok: true, data }), 'utf8'),
  };
  store.setCachedHttpResponse(scopeKey, entry);
  sendPreEncodedJson(res, 200, entry);
}

export async function handleBootstrapStore(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  authStatus: AuthStatusPayload,
  cacheScope: string,
): Promise<void> {
  const q = parseBootstrapQuery(url);
  const bootstrapScope = [
    cacheScope,
    '/api/bootstrap',
    authStatus.auth_mode,
    authStatus.authenticated ? 1 : 0,
    authStatus.user?.id ?? 'local',
    authStatus.user?.effective_tier ?? '',
    authStatus.capabilities.rwkv_enabled ? 1 : 0,
    q.horizonSec ?? 0,
    q.targetRetention ?? '',
    q.includeUnseen ?? '',
    q.scopeTopicId ?? '',
    q.requestedActiveTopicId ?? '',
    q.includeBodies ? 1 : 0,
    q.compactStream ? 1 : 0,
    q.includeCards ? 1 : 0,
    q.includeExtracts ? 1 : 0,
    q.streamLimit ?? '',
    q.readingQueueLimit ?? '',
  ].join(':');

  await sendCachedStoreJson(store, req, res, bootstrapScope, async () => {
    const rawSnapshot = await store.getSnapshot({
      horizonSec: q.horizonSec,
      targetRetention: q.targetRetention,
      includeUnseen: q.includeUnseen,
      scopeTopicId: q.scopeTopicId,
      streamLimit: q.streamLimit,
      includeBodies: q.includeBodies,
      compactStream: q.compactStream,
      includeCards: q.includeCards,
      includeExtracts: q.includeExtracts,
      readingQueueLimit: q.readingQueueLimit,
    });

    const requestedTopic = q.requestedActiveTopicId
      ? rawSnapshot.topics.find((t) => t.id === q.requestedActiveTopicId && !t.is_folder)
      : undefined;
    const resolvedTopic =
      requestedTopic ??
      rawSnapshot.reading_queue.find((t) => !t.is_folder) ??
      rawSnapshot.topics.find((t) => !t.is_folder) ??
      null;
    const activeTopicId = resolvedTopic?.id ?? null;

    let snapshot = rawSnapshot;
    if (activeTopicId && !q.includeBodies) {
      const fullActive = store.getTopic(activeTopicId);
      if (fullActive) {
        const hydratedTopic = { ...fullActive, body_loaded: true };
        snapshot = {
          ...rawSnapshot,
          topics: rawSnapshot.topics.map((t) => (t.id === activeTopicId ? hydratedTopic : t)),
          reading_queue: rawSnapshot.reading_queue.map((t) =>
            t.id === activeTopicId ? hydratedTopic : t,
          ),
        };
      }
    }

    const activeTopicExtracts = activeTopicId ? store.listExtracts(activeTopicId) : [];
    const customFonts = store.listFonts().fonts;
    const data: BootstrapPayload = {
      auth: authStatus,
      snapshot,
      custom_fonts: customFonts,
      active_topic_id: activeTopicId,
      active_topic_extracts: activeTopicExtracts,
    };
    return data;
  });
}
