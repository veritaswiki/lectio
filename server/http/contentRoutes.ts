import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CARD_KINDS,
  TARGET_RETENTION_MAX,
  TARGET_RETENTION_MIN,
  VOCAB_STATUSES,
} from '../../shared/constants.ts';
import type { ReviewRating, VocabLevel } from '../../shared/types.ts';
import { ValidationError } from '../errors.ts';
import type { SymbioteStore } from '../store.ts';
import {
  decodePathParam,
  optionalBoolean,
  optionalEnum,
  optionalFlag,
  optionalNullableString,
  optionalNumber,
  optionalQueryNumber,
  optionalString,
  optionalStringArray,
  readOptionalJsonBody,
  requireString,
} from './httpUtils.ts';
import { ROUTE_PATHS, ROUTE_PATTERNS } from './routePaths.ts';
import {
  handleTopicAndExtractRoutes,
  matchParam,
  okJson,
  readObjectBody,
} from './topicExtractRoutes.ts';

export { handleTopicAndExtractRoutes };

export async function handleCardAndReviewRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url?: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === ROUTE_PATHS.cards) {
    return okJson(res, await store.listCardsWithLiveRecall());
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.cards) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.createCard({
        topic_id: optionalNullableString(body, 'topic_id'),
        extract_id: optionalNullableString(body, 'extract_id'),
        note_id: optionalNullableString(body, 'note_id'),
        kind: optionalEnum(body, 'kind', CARD_KINDS, 'kind') ?? 'cloze',
        front: requireString(body, 'front', 'front'),
        back: optionalString(body, 'back'),
        sync_key: optionalNullableString(body, 'sync_key'),
        block_uid: optionalNullableString(body, 'block_uid'),
        vocab_word_id: optionalNullableString(body, 'vocab_word_id'),
      }),
      201,
    );
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.cardsSnooze) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.snoozeCards({
        cardIds: optionalStringArray(body, 'card_ids', 'card_ids'),
        topicId: optionalNullableString(body, 'topic_id') ?? null,
        all: optionalBoolean(body, 'all') ?? false,
        days: optionalNumber(body, 'days', 'days') ?? 0,
        spread: optionalBoolean(body, 'spread') ?? true,
        targetRetention: optionalNumber(body, 'target_retention', 'target_retention'),
      }),
    );
  }

  const forgetId = matchParam(method, 'POST', ROUTE_PATTERNS.cardForget, pathname, 'card_id');
  if (forgetId !== null) return okJson(res, await store.forgetCard(forgetId));

  const scheduleId = matchParam(method, 'POST', ROUTE_PATTERNS.cardSchedule, pathname, 'card_id');
  if (scheduleId !== null) {
    const body = await readObjectBody(req);
    return okJson(res, await store.scheduleCardInterval(scheduleId, optionalNumber(body, 'days') ?? 1));
  }

  const curveId = matchParam(method, 'GET', ROUTE_PATTERNS.cardCurve, pathname, 'card_id');
  if (curveId !== null) return okJson(res, await store.getCardCurve(curveId));

  const previewId = matchParam(method, 'GET', ROUTE_PATTERNS.cardPreview, pathname, 'card_id');
  if (previewId !== null) {
    const retentionParam = url
      ? optionalQueryNumber(url, 'target_retention', {
          min: TARGET_RETENTION_MIN,
          max: TARGET_RETENTION_MAX,
        })
      : undefined;
    return okJson(res, store.getCardRatingPreview(previewId, retentionParam));
  }

  const cardIdMatch = ROUTE_PATTERNS.cardById.exec(pathname);
  if (cardIdMatch) {
    const id = decodePathParam(cardIdMatch[1]!, 'card_id');
    if (method === 'PATCH') {
      const body = await readObjectBody(req);
      return okJson(
        res,
        await store.updateCard(id, {
          front: optionalString(body, 'front'),
          back: optionalString(body, 'back'),
          suspended: optionalFlag(body, 'suspended'),
          topic_id: optionalNullableString(body, 'topic_id'),
        }),
      );
    }
    if (method === 'DELETE') return okJson(res, await store.deleteCard(id));
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.reviews) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.submitReview({
        card_id: requireString(body, 'card_id', 'card_id'),
        rating: optionalNumber(body, 'rating', 'rating') as ReviewRating,
        duration_ms: optionalNumber(body, 'duration_ms') ?? 3500,
        target_retention: optionalNumber(body, 'target_retention'),
        include_unseen: optionalBoolean(body, 'include_unseen'),
        stream_limit: optionalNumber(body, 'stream_limit'),
      }),
    );
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.reviewsUndo) {
    const body = await readOptionalJsonBody(req);
    const streamLimit = body ? optionalNumber(body, 'stream_limit') : undefined;
    return okJson(res, await store.undoReview({ streamLimit }));
  }

  return false;
}

export async function handleVocabAndNoteRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === ROUTE_PATHS.vocab) {
    return okJson(res, store.listVocab(url.searchParams.get('topic_id')));
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.vocabLookup) {
    const word = url.searchParams.get('word') ?? '';
    const topicId = url.searchParams.get('topic_id');
    const blockUid = url.searchParams.get('block_uid');
    let data;
    try {
      data = await store.lookupVocabOnline(word, topicId, blockUid);
    } catch {
      data = store.lookupVocab(word, topicId, blockUid);
    }
    return okJson(res, data);
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vocab) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.upsertVocab({
        word: requireString(body, 'word', '词'),
        meaning: optionalString(body, 'meaning'),
        note: optionalString(body, 'note'),
        pos: optionalString(body, 'pos'),
        status: optionalEnum(body, 'status', VOCAB_STATUSES, 'status'),
        level: optionalNumber(body, 'level') as VocabLevel | undefined,
        lang: optionalString(body, 'lang'),
        topic_id: optionalNullableString(body, 'topic_id'),
        block_uid: optionalNullableString(body, 'block_uid'),
        sentence: optionalString(body, 'sentence'),
      }),
      201,
    );
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vocabBatchKnown) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.batchMarkVocabKnown({
        words: optionalStringArray(body, 'words', 'words') ?? [],
        topic_id: optionalNullableString(body, 'topic_id'),
        lang: optionalString(body, 'lang'),
      }),
    );
  }

  const vocabCardId = matchParam(method, 'POST', ROUTE_PATTERNS.vocabCard, pathname, 'vocab_id');
  if (vocabCardId !== null) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.createVocabCard(vocabCardId, {
        topic_id: optionalNullableString(body, 'topic_id'),
        block_uid: optionalNullableString(body, 'block_uid'),
        sentence: optionalString(body, 'sentence'),
        meaning: optionalString(body, 'meaning'),
      }),
      201,
    );
  }

  const vocabPatchId = matchParam(method, 'PATCH', ROUTE_PATTERNS.vocabById, pathname, 'vocab_id');
  if (vocabPatchId !== null) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.updateVocab(vocabPatchId, {
        status: optionalEnum(body, 'status', VOCAB_STATUSES, 'status'),
        level: optionalNumber(body, 'level') as VocabLevel | undefined,
        meaning: optionalString(body, 'meaning'),
        note: optionalString(body, 'note'),
        lemma: optionalString(body, 'lemma'),
        pos: optionalString(body, 'pos'),
      }),
    );
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.capture) {
    const body = await readObjectBody(req);
    const rawHeaderKey = req.headers['idempotency-key'];
    const headerKey = typeof rawHeaderKey === 'string'
      ? rawHeaderKey.trim() || undefined
      : Array.isArray(rawHeaderKey)
        ? rawHeaderKey[0]?.trim() || undefined
        : undefined;
    const result = await store.captureQuickItem({
      text: requireString(body, 'text', 'text'),
      context: optionalString(body, 'context'),
      translation: optionalString(body, 'translation'),
      sourceApp: optionalString(body, 'sourceApp'),
      sourceUrl: optionalString(body, 'sourceUrl'),
      kind: optionalEnum(body, 'kind', ['vocab', 'extract', 'url'] as const, 'kind'),
      idempotencyKey: optionalString(body, 'idempotencyKey') || headerKey,
    });
    return okJson(res, result, result.deduplicated ? 200 : 201);
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.captureInbox) {
    const rawStatus = url.searchParams.get('status') ?? undefined;
    const status =
      rawStatus === 'pending' || rawStatus === 'triaged' || rawStatus === 'archived' || rawStatus === 'all'
        ? rawStatus
        : undefined;
    const limit = optionalQueryNumber(url, 'limit', { min: 1, max: 200 });
    return okJson(res, store.listCaptureInbox({ status, limit }));
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.captureTriage) {
    const body = await readObjectBody(req);
    const action = optionalEnum(body, 'action', ['cloze', 'reading', 'vocab', 'archive'] as const, 'action');
    if (!action) {
      throw new ValidationError('action must be cloze, reading, vocab, or archive');
    }
    const result = await store.triageCaptureItem({
      item_id: requireString(body, 'item_id', 'item_id'),
      action,
      cloze_text: optionalString(body, 'cloze_text'),
      title: optionalString(body, 'title'),
    });
    return okJson(res, result, result.deduplicated ? 200 : 201);
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.notes) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.createNote({
        title: optionalString(body, 'title') ?? '',
        body: optionalString(body, 'body') ?? '',
        topic_id: optionalNullableString(body, 'topic_id'),
        tags: optionalString(body, 'tags'),
      }),
      201,
    );
  }

  const noteRevId = matchParam(method, 'GET', ROUTE_PATTERNS.noteRevisions, pathname, 'note_id');
  if (noteRevId !== null) return okJson(res, store.getNoteRevisions(noteRevId));

  const noteIdMatch = ROUTE_PATTERNS.noteById.exec(pathname);
  if (noteIdMatch) {
    const id = decodePathParam(noteIdMatch[1]!, 'note_id');
    if (method === 'PATCH') {
      const body = await readObjectBody(req);
      return okJson(
        res,
        await store.updateNote(id, {
          title: optionalString(body, 'title'),
          body: optionalString(body, 'body') ?? '',
          reason: optionalString(body, 'reason'),
          tags: optionalString(body, 'tags'),
        }),
      );
    }
    if (method === 'DELETE') return okJson(res, await store.deleteNote(id));
  }

  return false;
}
