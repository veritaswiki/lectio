import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BRANCH_ACTIONS,
  EXTRACT_STATUSES,
  SOURCE_KINDS,
  TOPIC_STATUSES,
} from '../../shared/constants.ts';
import type { SymbioteStore } from '../store.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalBoolean,
  optionalEnum,
  optionalFlag,
  optionalNullableString,
  optionalNumber,
  optionalString,
  readJsonBody,
  readOptionalJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';
import { ROUTE_PATHS, ROUTE_PATTERNS } from './routePaths.ts';

const REPRIORITIZE_MODES = ['uniform', 'spread'] as const;

export function okJson(res: ServerResponse, data: unknown, status = 200): true {
  sendJson(res, status, { ok: true, data });
  return true;
}

export async function readObjectBody(req: IncomingMessage) {
  return assertJsonObject(await readJsonBody(req));
}

export function matchParam(
  method: string,
  expected: string,
  pattern: RegExp,
  pathname: string,
  paramName: string,
): string | null {
  if (method !== expected) return null;
  const match = pattern.exec(pathname);
  return match ? decodePathParam(match[1]!, paramName) : null;
}

export async function handleTopicAndExtractRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'POST' && pathname === ROUTE_PATHS.topics) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.createTopic({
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
      201,
    );
  }

  const advanceId = matchParam(method, 'POST', ROUTE_PATTERNS.topicAdvance, pathname, 'topic_id');
  if (advanceId !== null) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.advanceTopic(advanceId, {
        dwell_ms: optionalNumber(body, 'dwell_ms') ?? 0,
        read_offset: optionalNumber(body, 'read_offset') ?? 0,
        read_point_text: optionalNullableString(body, 'read_point_text'),
      }),
    );
  }

  const splitId = matchParam(method, 'POST', ROUTE_PATTERNS.topicSplit, pathname, 'topic_id');
  if (splitId !== null) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.splitTopic(splitId, {
        child_title: optionalString(body, 'child_title') ?? '',
        split_text: requireString(body, 'split_text', 'split_text'),
        remove_from_parent: optionalBoolean(body, 'remove_from_parent'),
        priority: optionalNumber(body, 'priority'),
      }),
    );
  }

  const doneId = matchParam(method, 'POST', ROUTE_PATTERNS.topicDone, pathname, 'topic_id');
  if (doneId !== null) return okJson(res, store.completeTopicDone(doneId));

  const dupId = matchParam(method, 'POST', ROUTE_PATTERNS.topicDuplicate, pathname, 'topic_id');
  if (dupId !== null) {
    const body = await readOptionalJsonBody(req);
    return okJson(
      res,
      store.duplicateTopic(dupId, { as_child: optionalBoolean(body, 'as_child') }),
      201,
    );
  }

  const statsId = matchParam(method, 'GET', ROUTE_PATTERNS.topicBranchStats, pathname, 'topic_id');
  if (statsId !== null) return okJson(res, store.getTopicBranchStats(statsId));

  const actionId = matchParam(
    method,
    'POST',
    ROUTE_PATTERNS.topicBranchAction,
    pathname,
    'topic_id',
  );
  if (actionId !== null) {
    const body = await readObjectBody(req);
    const action = optionalEnum(body, 'action', BRANCH_ACTIONS, 'action');
    if (!action) {
      sendJson(res, 400, { ok: false, error: 'Missing required branch action' });
      return true;
    }
    return okJson(
      res,
      store.executeBranchAction(actionId, {
        action,
        mode: optionalEnum(body, 'mode', REPRIORITIZE_MODES, 'mode'),
        start_priority: optionalNumber(body, 'start_priority'),
        end_priority: optionalNumber(body, 'end_priority'),
        days: optionalNumber(body, 'days'),
        spread: optionalBoolean(body, 'spread'),
        include_cards: optionalBoolean(body, 'include_cards'),
      }),
    );
  }

  const moveId = matchParam(method, 'POST', ROUTE_PATTERNS.topicMove, pathname, 'topic_id');
  if (moveId !== null) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      store.moveTopic(moveId, {
        parent_id: optionalNullableString(body, 'parent_id') ?? null,
        before_id: optionalNullableString(body, 'before_id'),
        after_id: optionalNullableString(body, 'after_id'),
      }),
    );
  }

  const inlineClozeId = matchParam(
    method,
    'POST',
    ROUTE_PATTERNS.topicInlineCloze,
    pathname,
    'topic_id',
  );
  if (inlineClozeId !== null) {
    const body = await readObjectBody(req);
    const result = await store.createInlineCloze(inlineClozeId, {
      selected_text: requireString(body, 'selected_text', 'selected_text'),
      block_index: optionalNumber(body, 'block_index'),
      block_uid: optionalNullableString(body, 'block_uid'),
      hint: optionalString(body, 'hint'),
    });
    return okJson(res, result, result.deduplicated ? 200 : 201);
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
      return okJson(res, data);
    }
    if (method === 'PATCH') {
      const body = await readObjectBody(req);
      return okJson(
        res,
        store.updateTopic(id, {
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
      );
    }
    if (method === 'DELETE') {
      const cascade =
        url.searchParams.get('cascade') === '1' || url.searchParams.get('cascade') === 'true';
      return okJson(res, store.deleteTopic(id, { cascade }));
    }
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.readingMercy) {
    return okJson(res, store.runReadingMercy());
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.extracts) {
    return okJson(res, store.listExtracts(url.searchParams.get('topic_id') ?? undefined));
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.extracts) {
    const body = await readObjectBody(req);
    return okJson(
      res,
      await store.createExtract({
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
      201,
    );
  }

  const promoteId = matchParam(
    method,
    'POST',
    ROUTE_PATTERNS.extractPromoteTopic,
    pathname,
    'extract_id',
  );
  if (promoteId !== null) {
    const body = await readOptionalJsonBody(req);
    return okJson(
      res,
      store.promoteExtractToTopic(promoteId, {
        title: optionalString(body, 'title'),
        priority: optionalNumber(body, 'priority'),
      }),
      201,
    );
  }

  const extractIdMatch = ROUTE_PATTERNS.extractById.exec(pathname);
  if (extractIdMatch) {
    const id = decodePathParam(extractIdMatch[1]!, 'extract_id');
    if (method === 'PATCH') {
      const body = await readObjectBody(req);
      return okJson(
        res,
        store.updateExtract(id, {
          text: optionalString(body, 'text'),
          note_annotation: optionalNullableString(body, 'note_annotation'),
          status: optionalEnum(body, 'status', EXTRACT_STATUSES, 'status'),
        }),
      );
    }
    if (method === 'DELETE') return okJson(res, store.deleteExtract(id));
  }

  return false;
}
