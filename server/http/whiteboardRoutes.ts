import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  WHITEBOARD_ITEM_KINDS,
  type WhiteboardBatchRequest,
  type WhiteboardItemKind,
} from '../../shared/types.ts';
import { ValidationError } from '../errors.ts';
import type { SymbioteStore } from '../store.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalNullableString,
  optionalNumber,
  optionalString,
  readJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';

const VALID_REF_KINDS = new Set<string>(WHITEBOARD_ITEM_KINDS);

function parseArray<T>(val: unknown, field: string): T[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val)) throw new ValidationError(`${field} 必须是数组`);
  return val as T[];
}

export async function handleWhiteboardRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/whiteboards') {
    sendJson(res, 200, { ok: true, data: store.listWhiteboards() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/whiteboards') {
    const body = assertJsonObject(await readJsonBody(req));
    const data = store.createWhiteboard({
      title: requireString(body, 'title', 'title'),
      parent_id: optionalNullableString(body, 'parent_id'),
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/whiteboards/by-ref') {
    const rawKind = (url.searchParams.get('kind') ?? '').trim();
    const refId = (url.searchParams.get('ref_id') ?? '').trim();
    if (!VALID_REF_KINDS.has(rawKind) || !refId) {
      throw new ValidationError('缺少合法的 kind 或 ref_id 查询参数');
    }
    sendJson(res, 200, {
      ok: true,
      data: store.listWhiteboardsForRef(rawKind as WhiteboardItemKind, refId),
    });
    return true;
  }

  const batchMatch = /^\/api\/whiteboards\/([^/]+)\/batch$/.exec(pathname);
  if (method === 'POST' && batchMatch) {
    const boardId = decodePathParam(batchMatch[1]!, 'board_id');
    const body = assertJsonObject(await readJsonBody(req));
    const rawVp = body.viewport;
    let viewport: WhiteboardBatchRequest['viewport'];
    if (rawVp !== undefined) {
      const vpObj = assertJsonObject(rawVp, 'viewport');
      viewport = {
        x: optionalNumber(vpObj, 'x') ?? 0,
        y: optionalNumber(vpObj, 'y') ?? 0,
        zoom: optionalNumber(vpObj, 'zoom') ?? 1,
      };
    }
    const batch: WhiteboardBatchRequest = {
      upsert_items: parseArray(body.upsert_items, 'upsert_items'),
      delete_item_ids: parseArray(body.delete_item_ids, 'delete_item_ids'),
      upsert_sections: parseArray(body.upsert_sections, 'upsert_sections'),
      delete_section_ids: parseArray(body.delete_section_ids, 'delete_section_ids'),
      upsert_edges: parseArray(body.upsert_edges, 'upsert_edges'),
      delete_edge_ids: parseArray(body.delete_edge_ids, 'delete_edge_ids'),
      viewport,
    };
    sendJson(res, 200, { ok: true, data: store.applyWhiteboardBatch(boardId, batch) });
    return true;
  }

  const boardMatch = /^\/api\/whiteboards\/([^/]+)$/.exec(pathname);
  if (boardMatch) {
    const boardId = decodePathParam(boardMatch[1]!, 'board_id');
    if (method === 'GET') {
      sendJson(res, 200, { ok: true, data: store.getWhiteboard(boardId) });
      return true;
    }
    if (method === 'PATCH') {
      const body = assertJsonObject(await readJsonBody(req));
      const data = store.updateWhiteboard(boardId, {
        title: optionalString(body, 'title', 'title'),
        parent_id: optionalNullableString(body, 'parent_id'),
        viewport_x: optionalNumber(body, 'viewport_x'),
        viewport_y: optionalNumber(body, 'viewport_y'),
        viewport_zoom: optionalNumber(body, 'viewport_zoom'),
      });
      sendJson(res, 200, { ok: true, data });
      return true;
    }
    if (method === 'DELETE') {
      sendJson(res, 200, { ok: true, data: store.deleteWhiteboard(boardId) });
      return true;
    }
  }

  return false;
}
