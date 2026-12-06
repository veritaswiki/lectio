import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { VaultImportItemInput, VaultImportTarget } from '../../shared/types.ts';
import { MAX_VAULT_IMPORT_JSON_BYTES } from '../config.ts';
import { ValidationError } from '../errors.ts';
import { logError } from '../logger.ts';
import { PROJECT_ROOT } from '../scheduler/types.ts';
import type { SymbioteStore } from '../store.ts';
import {
  assertJsonObject,
  decodePathParam,
  optionalEnum,
  optionalNullableString,
  optionalNumber,
  optionalString,
  optionalStringArray,
  pipeFileSafely,
  readJsonBody,
  requireString,
  sendJson,
} from './httpUtils.ts';
import { ROUTE_PATHS, ROUTE_PATTERNS } from './routePaths.ts';

const VAULT_TARGETS: readonly VaultImportTarget[] = ['inbox', 'reading', 'note'];

export async function handleVaultAndExportRoutes(
  store: SymbioteStore,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method === 'GET' && pathname === ROUTE_PATHS.vaultStatus) {
    sendJson(res, 200, { ok: true, data: store.getVaultStatus() });
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.vaultFile) {
    const relPath = url.searchParams.get('path') ?? '';
    sendJson(res, 200, { ok: true, data: store.readVaultFilePreview(relPath) });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultSync) {
    const body = assertJsonObject(await readJsonBody(req));
    const pullExternal = body.pull_external === undefined ? true : Boolean(body.pull_external);
    sendJson(res, 200, { ok: true, data: await store.syncVaultNow({ pullExternal }) });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultPlanChapters) {
    const body = assertJsonObject(await readJsonBody(req, MAX_VAULT_IMPORT_JSON_BYTES));
    const rawContent = optionalString(body, 'content') ?? optionalString(body, 'markdown') ?? '';
    if (!rawContent.trim()) {
      throw new ValidationError('文档内容不能为空');
    }
    const data = store.planChapters({
      title: optionalString(body, 'title'),
      content: rawContent,
      target_chars: optionalNumber(body, 'target_chars'),
    });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultImportChapters) {
    const body = assertJsonObject(await readJsonBody(req, MAX_VAULT_IMPORT_JSON_BYTES));
    const rawChapters = body.chapters;
    if (!Array.isArray(rawChapters) || rawChapters.length === 0) {
      throw new ValidationError('chapters 必须是非空数组');
    }
    const chapters = rawChapters.map((item, idx) => {
      const ch = assertJsonObject(item, `chapters[${idx}]`);
      return {
        title: optionalString(ch, 'title') ?? `第 ${idx + 1} 章`,
        body: optionalString(ch, 'body') ?? '',
      };
    });
    const data = store.importChapters({
      book_title: requireString(body, 'book_title', '书名'),
      parent_id: optionalNullableString(body, 'parent_id'),
      priority: optionalNumber(body, 'priority'),
      chapters,
    });
    sendJson(res, 201, { ok: true, data });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultImportFiles) {
    const body = assertJsonObject(await readJsonBody(req, MAX_VAULT_IMPORT_JSON_BYTES));
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new ValidationError('请至少提供一个待导入文件');
    }
    const items: VaultImportItemInput[] = body.items.map((raw, idx) => {
      const obj = assertJsonObject(raw, `items[${idx}]`);
      return {
        filename: requireString(obj, 'filename', `items[${idx}].filename`),
        content_base64: optionalString(obj, 'content_base64') ?? '',
        mime_type: optionalString(obj, 'mime_type'),
      };
    });
    sendJson(res, 201, {
      ok: true,
      data: await store.importVaultFiles({
        parent_id: optionalNullableString(body, 'parent_id'),
        target: optionalEnum(body, 'target', VAULT_TARGETS, 'target'),
        priority: optionalNumber(body, 'priority'),
        items,
      }),
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultImportUrl) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.importVaultUrl({
        url: requireString(body, 'url', '网页链接'),
        title: optionalString(body, 'title'),
        parent_id: optionalNullableString(body, 'parent_id'),
        priority: optionalNumber(body, 'priority'),
      }),
    });
    return true;
  }

  if (method === 'POST' && pathname === ROUTE_PATHS.vaultImportText) {
    const body = assertJsonObject(await readJsonBody(req));
    sendJson(res, 201, {
      ok: true,
      data: await store.importVaultText({
        text: requireString(body, 'text', '文本内容'),
        title: optionalString(body, 'title'),
        target: optionalEnum(body, 'target', VAULT_TARGETS, 'target'),
        parent_id: optionalNullableString(body, 'parent_id'),
        priority: optionalNumber(body, 'priority'),
        tags: optionalStringArray(body, 'tags'),
      }),
    });
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.exportVaultZip) {
    const zipBuf = store.exportVaultZipBuffer();
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="lectio-vault.zip"',
      'Content-Length': String(zipBuf.length),
      'Cache-Control': 'no-store',
    });
    res.end(zipBuf);
    return true;
  }

  if ((method === 'GET' || method === 'HEAD') && pathname === ROUTE_PATHS.exportProjectZip) {
    const pkgCandidates = [
      path.join(PROJECT_ROOT, 'packaging', 'dist', 'lectio-project.zip'),
      path.join(PROJECT_ROOT, 'packaging', 'dist', 'symbiote-project.zip'),
    ];
    const pkgPath = pkgCandidates.find((p) => fs.existsSync(p));
    const baseHeaders = {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="lectio-source-code.zip"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (pkgPath) {
      const stat = fs.statSync(pkgPath);
      if (method === 'HEAD') {
        res.writeHead(200, { ...baseHeaders, 'Content-Length': String(stat.size) });
        res.end();
        return true;
      }
      await pipeFileSafely(pkgPath, res, { ...baseHeaders, 'Content-Length': String(stat.size) });
      return true;
    }

    if (method === 'HEAD') {
      res.writeHead(200, baseHeaders);
      res.end();
      return true;
    }

    await new Promise<void>((resolve) => {
      const child = spawn('git', ['archive', '--format=zip', '--prefix=lectio/', 'HEAD'], {
        cwd: PROJECT_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let settled = false;
      let headersWritten = false;
      let stderrBuf = '';
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      child.stderr.on('data', (chunk: Buffer | string) => {
        if (stderrBuf.length < 4096) {
          stderrBuf += String(chunk);
        }
      });
      child.stderr.on('error', () => {
        // ignore secondary stderr error
      });

      child.stdout.once('data', (firstChunk: Buffer) => {
        if (settled || res.writableEnded || res.destroyed) return;
        headersWritten = true;
        res.writeHead(200, baseHeaders);
        res.write(firstChunk);
        child.stdout.pipe(res);
      });

      child.stdout.on('error', (err) => {
        logError('vaultRoutes', 'git archive stdout error', err);
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: '导出项目源码失败，请查看服务端日志' });
        } else if (!res.writableEnded) {
          res.destroy();
        }
        done();
      });

      child.on('error', (err) => {
        logError('vaultRoutes', 'git archive spawn error', err);
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: '导出项目源码失败，请查看服务端日志' });
        } else if (!res.writableEnded) {
          res.destroy();
        }
        done();
      });

      child.on('close', (code, signal) => {
        if (code !== 0) {
          logError('vaultRoutes', 'git archive failed', undefined, {
            code,
            signal,
            stderr: stderrBuf.trim().slice(0, 1000),
          });
          if (!headersWritten && !res.headersSent) {
            sendJson(res, 500, { ok: false, error: '导出项目源码失败，请查看服务端日志' });
          } else if (!res.writableEnded) {
            res.destroy();
          }
        } else if (!headersWritten && !res.headersSent) {
          res.writeHead(200, baseHeaders);
          res.end();
        }
        done();
      });

      res.once('close', () => {
        if (!res.writableEnded && child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
        }
        done();
      });
    });
    return true;
  }

  const topicExportMatch = ROUTE_PATTERNS.exportTopicMarkdown.exec(pathname);
  if (method === 'GET' && topicExportMatch) {
    const topicId = decodePathParam(topicExportMatch[1]!, 'topic_id');
    const includeExtracts = url.searchParams.has('include_extracts')
      ? url.searchParams.get('include_extracts') !== '0'
      : true;
    const { filename, content } = store.exportTopicMarkdown(topicId, includeExtracts);
    const asciiFallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'topic.md';
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content);
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.exportAnkiTsv) {
    const tsv = store.exportAnkiTsv();
    res.writeHead(200, {
      'Content-Type': 'text/tab-separated-values; charset=utf-8',
      'Content-Disposition': 'attachment; filename="lectio-anki.tsv"',
      'Cache-Control': 'no-store',
    });
    res.end(tsv);
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.exportRoamJson) {
    const payload = store.exportRoamJson();
    const jsonBuf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="lectio-roam-export.json"',
      'Content-Length': String(jsonBuf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(jsonBuf);
    return true;
  }

  if (method === 'GET' && pathname === ROUTE_PATHS.exportMarkdownBundle) {
    const zipBuf = store.exportMarkdownBundleZip();
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="lectio-markdown-bundle.zip"',
      'Content-Length': String(zipBuf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(zipBuf);
    return true;
  }

  return false;
}
