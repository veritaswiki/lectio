import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RevisionEntityType } from '../../shared/types.ts';
import { MAX_FONT_BYTES } from '../config.ts';
import { ValidationError } from '../errors.ts';
import type { SymbioteStore } from '../store.ts';
import {
  decodePathParam,
  optionalQueryNumber,
  pipeFileSafely,
  readBinaryBody,
  sendJson,
} from './httpUtils.ts';

function readDecodedHeader(req: IncomingMessage, headerName: string): string | undefined {
  const raw = req.headers[headerName];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || !val.trim()) return undefined;
  return decodePathParam(val.trim(), headerName);
}

export async function handleSafetyAndFontRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/trash') {
    sendJson(res, 200, { ok: true, data: store.listTrash() });
    return true;
  }

  if (method === 'DELETE' && pathname === '/api/trash') {
    sendJson(res, 200, { ok: true, data: store.emptyTrash() });
    return true;
  }

  const trashRestoreMatch = /^\/api\/trash\/([^/]+)\/restore$/.exec(pathname);
  if (method === 'POST' && trashRestoreMatch) {
    const id = decodePathParam(trashRestoreMatch[1]!, 'trash_id');
    const data = await store.restoreTrashItem(id);
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  const trashIdMatch = /^\/api\/trash\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && trashIdMatch) {
    const id = decodePathParam(trashIdMatch[1]!, 'trash_id');
    sendJson(res, 200, { ok: true, data: store.purgeTrashItem(id) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/revisions') {
    const rawType = (url.searchParams.get('entity_type') ?? '').trim();
    if (rawType !== 'topic' && rawType !== 'card' && rawType !== 'note') {
      throw new ValidationError('entity_type 必须是 topic | card | note');
    }
    const entityId = (url.searchParams.get('entity_id') ?? '').trim();
    if (!entityId) {
      throw new ValidationError('entity_id 必须是非空字符串');
    }
    const limit = optionalQueryNumber(url, 'limit', { min: 1, max: 200 }) ?? 50;
    sendJson(res, 200, {
      ok: true,
      data: store.listRevisions(rawType as RevisionEntityType, entityId, limit),
    });
    return true;
  }

  const revisionRestoreMatch = /^\/api\/revisions\/([^/]+)\/restore$/.exec(pathname);
  if (method === 'POST' && revisionRestoreMatch) {
    const revisionId = decodePathParam(revisionRestoreMatch[1]!, 'revision_id');
    const data = await store.restoreRevision(revisionId);
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/actions/history') {
    const limit = optionalQueryNumber(url, 'limit', { min: 1, max: 200 }) ?? 30;
    sendJson(res, 200, { ok: true, data: store.getUndoHistory(limit) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/actions/undo') {
    const data = await store.undoLastAction();
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === '/api/actions/redo') {
    const data = await store.redoLastAction();
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'GET' && pathname === '/api/fonts') {
    sendJson(res, 200, { ok: true, data: store.listFonts() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/fonts') {
    const fileName = readDecodedHeader(req, 'x-file-name');
    if (!fileName) {
      throw new ValidationError('缺少 X-File-Name 请求头');
    }
    const displayName = readDecodedHeader(req, 'x-font-name');
    const buf = await readBinaryBody(req, MAX_FONT_BYTES, '字体文件');
    const data = store.uploadFont(buf, fileName, displayName);
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  const fontFileMatch = /^\/api\/fonts\/([^/]+)\/file$/.exec(pathname);
  if (method === 'GET' && fontFileMatch) {
    const id = decodePathParam(fontFileMatch[1]!, 'font_id');
    const found = store.getFontFile(id);
    if (!found) {
      sendJson(res, 404, { ok: false, error: 'font not found' });
      return true;
    }
    await pipeFileSafely(found.fullPath, res, {
      'Content-Type': found.mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    return true;
  }

  const fontIdMatch = /^\/api\/fonts\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && fontIdMatch) {
    const id = decodePathParam(fontIdMatch[1]!, 'font_id');
    sendJson(res, 200, { ok: true, data: store.deleteFont(id) });
    return true;
  }

  return false;
}
