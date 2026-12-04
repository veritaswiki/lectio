import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BRANCH_ACTIONS,
  CARD_KINDS,
  EXTRACT_STATUSES,
  SOURCE_KINDS,
  TARGET_RETENTION_MAX,
  TARGET_RETENTION_MIN,
  TOPIC_STATUSES,
  VOCAB_STATUSES,
} from '../../shared/constants.ts';
import type { ReviewRating, VocabLevel } from '../../shared/types.ts';
import type { SymbioteStore } from '../store.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalBoolean,
  optionalEnum,
  optionalFlag,
  optionalNullableString,
  optionalNumber,
  optionalQueryNumber,
  optionalString,
  optionalStringArray,
  readJsonBody,
  readOptionalJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';
import { ROUTE_PATHS, ROUTE_PATTERNS } from './routePaths.ts';

const REPRIORITIZE_MODES = ['uniform', 'spread'] as const;

export async function handleTopicAndExtractRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'POST' && pathname === ROUTE_PATHS.topics) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: store.createTopic({
        title: optionalString(body, 'title') ?? '',
        body: optionalString(body, 'body') ?? '',
        source_kind: optionalEnum(body, 'source_kind', SOURCE_KINDS, 'source_kind'),
        source_path: optionalNullableString(body, 'source_path'),
        reference: optionalString(body, 'reference'),
        priority: optionalNumber(body, 'priority'),
        a_factor: optionalNumber(body, 'a_factor'),
        parent_id: optionalNullableString(body, 'parent_id'),
        is_folder: optionalBoolean(body, 'is_folder'),
        is_concept: optionalBoolean(body, 'is_concept'),
        tree_order: optionalNumber(body, 'tree_order'),
        use_hook: optionalBoolean(body, 'use_hook'),
      }),
    });
    return true;
  }

  const topicAdvanceMatch = ROUTE_PATTERNS.topicAdvance.exec(pathname);
  if (method === 'POST' && topicAdvanceMatch) {
    const id = decodePathParam(topicAdvanceMatch[1]!, 'topic_id');
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, {
      ok: true,
      data: store.advanceTopic(id, {
        dwell_ms: optionalNumber(body, 'dwell_ms') ?? 0,
        read_offset: optionalNumber(body, 'read_offset') ?? 0,
        read_point_text: optionalNullableString(body, 'read_point_text'),
      }),
    });
    return true;
  }

  const topicSplitMatch = ROUTE_PATTERNS.topicSplit.exec(pathname);
  if (method === 'POST' && topicSplitMatch) {
    const id = decodePathParam(topicSplitMatch[1]!, 'topic_id');
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, {
      ok: true,
      data: store.splitTopic(id, {
        child_title: optionalString(body, 'child_title') ?? '',
        split_text: requireString(body, 'split_text', 'split_text'),
        remove_from_parent: optionalBoolean(body, 'remove_from_parent'),
        priority: optionalNumber(body, 'priority'),
      }),
    });
    return true;
  }

  const topicDoneMatch = ROUTE_PATTERNS.topicDone.exec(pathname);
  if (method === 'POST' && topicDoneMatch) {
    const id = decodePathParam(topicDoneMatch[1]!, 'topic_id');
    sendJson(res, 200, {
      ok: true,
      data: store.completeTopicDone(id),
    });
    return true;
  }

  const topicDuplicateMatch = ROUTE_PATTERNS.topicDuplicate.exec(pathname);
  if (method === 'POST' && topicDuplicateMatch) {
    const id = decodePathParam(topicDuplicateMatch[1]!, 'topic_id');
    const body = await readOptionalJsonBody(req);
    sendJson(res, 201, {
      ok: true,
      data: store.duplicateTopic(id, {
        as_child: optionalBoolean(body, 'as_child'),
      }),
    });
    return true;
  }

  const topicBranchStatsMatch = ROUTE_PATTERNS.topicBranchStats.exec(pathname);
  if (method === 'GET' && topicBranchStatsMatch) {
    const id = decodePathParam(topicBranchStatsMatch[1]!, 'topic_id');
    sendJson(res, 200, {
      ok: true,
      data: store.getTopicBranchStats(id),
    });
    return true;
  }

  const topicBranchActionMatch = ROUTE_PATTERNS.topicBranchAction.exec(pathname);
  if (method === 'POST' && topicBranchActionMatch) {
    const id = decodePathParam(topicBranchActionMatch[1]!, 'topic_id');
    const body = assertJsonObject(await readJsonBody(req));
    const action = optionalEnum(body, 'action', BRANCH_ACTIONS, 'action');
    if (!action) {
      sendJson(res, 400, { ok: false, error: 'Missing required branch action' });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      data: store.executeBranchAction(id, {
        action,
        mode: optionalEnum(body, 'mode', REPRIORITIZE_MODES, 'mode'),
        start_priority: optionalNumber(body, 'start_priority'),
        end_priority: optionalNumber(body, 'end_priority'),
        days: optionalNumber(body, 'days'),
        spread: optionalBoolean(body, 'spread'),
        include_cards: optionalBoolean(body, 'include_cards'),
      }),
    });
    return true;
  }

  const topicMoveMatch = ROUTE_PATTERNS.topicMove.exec(pathname);
  if (method === 'POST' && topicMoveMatch) {
    const id = decodePathParam(topicMoveMatch[1]!, 'topic_id');
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, {
      ok: true,
      data: store.moveTopic(id, {
        parent_id: optionalNullableString(body, 'parent_id') ?? null,
        before_id: optionalNullableString(body, 'before_id'),
        after_id: optionalNullableString(body, 'after_id'),
      }),
    });
    return true;
  }

  const topicIdMatch = ROUTE_PATTERNS.topicById.exec(pathname);
  if (topicIdMatch) {
    const id = decodePathParam(topicIdMatch[1]!, 'topic_id');
    if (method === 'GET') {
      const data = store.getTopic(id);
      if (!data) {
        sendJson(res, 404, { ok: false, error: `Topic not found: ${id}` });
        return true;
      }
      sendJson(res, 200, { ok: true, data });
      return true;
    }
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      sendJson(res, 200, {
        ok: true,
        data: store.updateTopic(id, {
          title: optionalString(body, 'title'),
          body: optionalString(body, 'body'),
          reference: optionalString(body, 'reference'),
          priority: optionalNumber(body, 'priority'),
          a_factor: optionalNumber(body, 'a_factor'),
          interval_days: optionalNumber(body, 'interval_days'),
          due_at: optionalNumber(body, 'due_at'),
          read_offset: optionalNumber(body, 'read_offset'),
          read_point_text: optionalNullableString(body, 'read_point_text'),
          add_dwell_ms: optionalNumber(body, 'add_dwell_ms'),
          pinned: optionalFlag(body, 'pinned'),
          is_concept: optionalFlag(body, 'is_concept'),
          status: optionalEnum(body, 'status', TOPIC_STATUSES, 'status'),
          parent_id: optionalNullableString(body, 'parent_id'),
        }),
      });
      return true;
    }
    if (method === 'DELETE') {
      const cascade =
        url.searchParams.get('cascade') === '1' ||
        url.searchParams.get('cascade') === 'true';
      sendJson(res, 200, { ok: true, data: store.deleteTopic(id, { cascade }) });
      return true;
    }
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.readingMercy) {
    sendJson(res, 200, { ok: true, data: store.runReadingMercy() });
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.extracts) {
    const topicId = url.searchParams.get('topic_id') ?? undefined;
    sendJson(res, 200, { ok: true, data: store.listExtracts(topicId) });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.extracts) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.createExtract({
        topic_id: requireString(body, 'topic_id', 'topic_id'),
        parent_extract_id: optionalNullableString(body, 'parent_extract_id'),
        text: requireString(body, 'text', '摘录内容'),
        note_annotation: optionalNullableString(body, 'note_annotation'),
        chars_offset: optionalNumber(body, 'chars_offset'),
        block_index: optionalNumber(body, 'block_index'),
        block_uid: optionalNullableString(body, 'block_uid'),
        as_child_topic: optionalBoolean(body, 'as_child_topic'),
        child_title: optionalString(body, 'child_title'),
        priority: optionalNumber(body, 'priority'),
      }),
    });
    return true;
  }

  const extractPromoteMatch = ROUTE_PATTERNS.extractPromoteTopic.exec(pathname);
  if (method === 'POST' && extractPromoteMatch) {
    const id = decodePathParam(extractPromoteMatch[1]!, 'extract_id');
    const body = await readOptionalJsonBody(req);
    sendJson(res, 201, {
      ok: true,
      data: store.promoteExtractToTopic(id, {
        title: optionalString(body, 'title'),
        priority: optionalNumber(body, 'priority'),
      }),
    });
    return true;
  }

  const extractIdMatch = ROUTE_PATTERNS.extractById.exec(pathname);
  if (extractIdMatch) {
    const id = decodePathParam(extractIdMatch[1]!, 'extract_id');
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      sendJson(res, 200, {
        ok: true,
        data: store.updateExtract(id, {
          text: optionalString(body, 'text'),
          note_annotation: optionalNullableString(body, 'note_annotation'),
          status: optionalEnum(body, 'status', EXTRACT_STATUSES, 'status'),
        }),
      });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: store.deleteExtract(id) });
      return true;
    }
  }

  return false;
}

export async function handleCardAndReviewRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url?: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === ROUTE_PATHS.cards) {
    sendJson(res, 200, { ok: true, data: await store.listCardsWithLiveRecall() });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.cards) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.createCard({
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
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.cardsSnooze) {
    const body = assertJsonObject(await readJsonBody(req));
    const days = optionalNumber(body, 'days', 'days') ?? 0;
    const data = await store.snoozeCards({
      cardIds: optionalStringArray(body, 'card_ids', 'card_ids'),
      topicId: optionalNullableString(body, 'topic_id') ?? null,
      all: optionalBoolean(body, 'all') ?? false,
      days,
      spread: optionalBoolean(body, 'spread') ?? true,
      targetRetention: optionalNumber(body, 'target_retention', 'target_retention'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  const cardForgetMatch = ROUTE_PATTERNS.cardForget.exec(pathname);
  if (method === 'POST' && cardForgetMatch) {
    const id = decodePathParam(cardForgetMatch[1]!, 'card_id');
    sendJson(res, 200, { ok: true, data: await store.forgetCard(id) });
    return true;
  }

  const cardScheduleMatch = ROUTE_PATTERNS.cardSchedule.exec(pathname);
  if (method === 'POST' && cardScheduleMatch) {
    const id = decodePathParam(cardScheduleMatch[1]!, 'card_id');
    const body = assertJsonObject(await readJsonBody(req));
    const days = optionalNumber(body, 'days') ?? 1;
    sendJson(res, 200, { ok: true, data: await store.scheduleCardInterval(id, days) });
    return true;
  }

  const cardCurveMatch = ROUTE_PATTERNS.cardCurve.exec(pathname);
  if (method === 'GET' && cardCurveMatch) {
    const id = decodePathParam(cardCurveMatch[1]!, 'card_id');
    sendJson(res, 200, { ok: true, data: await store.getCardCurve(id) });
    return true;
  }

  const cardPreviewMatch = ROUTE_PATTERNS.cardPreview.exec(pathname);
  if (method === 'GET' && cardPreviewMatch) {
    const id = decodePathParam(cardPreviewMatch[1]!, 'card_id');
    const retentionParam = url
      ? optionalQueryNumber(url, 'target_retention', {
          min: TARGET_RETENTION_MIN,
          max: TARGET_RETENTION_MAX,
        })
      : undefined;
    sendJson(res, 200, { ok: true, data: store.getCardRatingPreview(id, retentionParam) });
    return true;
  }

  const cardIdMatch = ROUTE_PATTERNS.cardById.exec(pathname);
  if (cardIdMatch) {
    const id = decodePathParam(cardIdMatch[1]!, 'card_id');
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      sendJson(res, 200, {
        ok: true,
        data: await store.updateCard(id, {
          front: optionalString(body, 'front'),
          back: optionalString(body, 'back'),
          suspended: optionalFlag(body, 'suspended'),
          topic_id: optionalNullableString(body, 'topic_id'),
        }),
      });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: await store.deleteCard(id) });
      return true;
    }
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.reviews) {
    const body = assertJsonObject(await readJsonBody(req));
    const ratingVal = optionalNumber(body, 'rating', 'rating');
    sendJson(res, 200, {
      ok: true,
      data: await store.submitReview({
        card_id: requireString(body, 'card_id', 'card_id'),
        rating: ratingVal as ReviewRating,
        duration_ms: optionalNumber(body, 'duration_ms') ?? 3500,
        target_retention: optionalNumber(body, 'target_retention'),
        include_unseen: optionalBoolean(body, 'include_unseen'),
        stream_limit: optionalNumber(body, 'stream_limit'),
      }),
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.reviewsUndo) {
    const body = await readOptionalJsonBody(req);
    const streamLimit = body ? optionalNumber(body, 'stream_limit') : undefined;
    sendJson(res, 200, { ok: true, data: await store.undoReview({ streamLimit }) });
    return true;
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
    sendJson(res, 200, { ok: true, data: store.listVocab(url.searchParams.get('topic_id')) });
    return true;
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
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vocab) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: store.upsertVocab({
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
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vocabBatchKnown) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, {
      ok: true,
      data: store.batchMarkVocabKnown({
        words: optionalStringArray(body, 'words', 'words') ?? [],
        topic_id: optionalNullableString(body, 'topic_id'),
        lang: optionalString(body, 'lang'),
      }),
    });
    return true;
  }

  const vocabCardMatch = ROUTE_PATTERNS.vocabCard.exec(pathname);
  if (method === 'POST' && vocabCardMatch) {
    const id = decodePathParam(vocabCardMatch[1]!, 'vocab_id');
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.createVocabCard(id, {
        topic_id: optionalNullableString(body, 'topic_id'),
        block_uid: optionalNullableString(body, 'block_uid'),
        sentence: optionalString(body, 'sentence'),
        meaning: optionalString(body, 'meaning'),
      }),
    });
    return true;
  }

  const vocabIdMatch = ROUTE_PATTERNS.vocabById.exec(pathname);
  if (vocabIdMatch && method === 'PATCH') {
    const id = decodePathParam(vocabIdMatch[1]!, 'vocab_id');
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 200, {
      ok: true,
      data: store.updateVocab(id, {
        status: optionalEnum(body, 'status', VOCAB_STATUSES, 'status'),
        level: optionalNumber(body, 'level') as VocabLevel | undefined,
        meaning: optionalString(body, 'meaning'),
        note: optionalString(body, 'note'),
        lemma: optionalString(body, 'lemma'),
        pos: optionalString(body, 'pos'),
      }),
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.notes) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.createNote({
        title: optionalString(body, 'title') ?? '',
        body: optionalString(body, 'body') ?? '',
        topic_id: optionalNullableString(body, 'topic_id'),
        tags: optionalString(body, 'tags'),
      }),
    });
    return true;
  }

  const noteRevMatch = ROUTE_PATTERNS.noteRevisions.exec(pathname);
  if (method === 'GET' && noteRevMatch) {
    const id = decodePathParam(noteRevMatch[1]!, 'note_id');
    sendJson(res, 200, { ok: true, data: store.getNoteRevisions(id) });
    return true;
  }

  const noteIdMatch = ROUTE_PATTERNS.noteById.exec(pathname);
  if (noteIdMatch) {
    const id = decodePathParam(noteIdMatch[1]!, 'note_id');
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      sendJson(res, 200, {
        ok: true,
        data: await store.updateNote(id, {
          title: optionalString(body, 'title'),
          body: optionalString(body, 'body') ?? '',
          reason: optionalString(body, 'reason'),
          tags: optionalString(body, 'tags'),
        }),
      });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: await store.deleteNote(id) });
      return true;
    }
  }

  return false;
}
