import {
  buildCasMediaDescriptor,
  parseCasUri,
  type CasMediaDescriptor,
  type CasMediaDescriptorInput,
  type CasMediaPointer,
} from '../../shared/casMedia.ts';
import { isSafeMediaUrl, parseTranscript } from '../../shared/mediaSync.ts';
import type {
  Card,
  MediaClip,
  MediaItem,
  MediaKind,
  PdfAnnotation,
  Topic,
  TranscriptCue,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { safeParseJson, uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { createCard } from './cardsService.ts';
import { createExtract } from './extractsService.ts';
import {
  captureSingleTableSnapshot,
  softDeleteEntity,
} from './safetyService.ts';
import { createTopic } from './topicsService.ts';

interface MediaItemRow {
  id: string;
  topic_id: string | null;
  kind: string;
  title: string;
  asset_url: string | null;
  external_url: string | null;
  duration_sec: number;
  last_position_sec: number;
  total_pages: number;
  current_page: number;
  cues_json: string;
  clips_json: string;
  annotations_json?: string;
  created_at: number;
  updated_at: number;
}

function mapMediaRow(r: MediaItemRow): MediaItem {
  return {
    id: String(r.id),
    topic_id: r.topic_id ? String(r.topic_id) : null,
    kind: (r.kind === 'pdf' || r.kind === 'audio' || r.kind === 'video' ? r.kind : 'audio') as MediaKind,
    title: String(r.title),
    asset_url: r.asset_url ? String(r.asset_url) : null,
    external_url: r.external_url ? String(r.external_url) : null,
    duration_sec: Number(r.duration_sec ?? 0),
    last_position_sec: Number(r.last_position_sec ?? 0),
    total_pages: Number(r.total_pages ?? 0),
    current_page: Number(r.current_page ?? 1),
    cues: safeParseJson<TranscriptCue[]>(r.cues_json, []),
    clips: safeParseJson<MediaClip[]>(r.clips_json, []),
    annotations: safeParseJson<PdfAnnotation[]>(r.annotations_json, []),
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Native PDF, Synced Audio + SRT, Incremental Video
// ---------------------------------------------------------------------------

export function listMediaItems(ctx: StoreContext, kind?: MediaKind): MediaItem[] {
  const rows = kind
    ? ctx.queryAll<MediaItemRow>(
        'SELECT * FROM media_items WHERE kind = ? ORDER BY updated_at DESC',
        kind,
      )
    : ctx.queryAll<MediaItemRow>('SELECT * FROM media_items ORDER BY updated_at DESC');
  return rows.map(mapMediaRow);
}

export function createMediaItem(
  ctx: StoreContext,
  input: {
    kind: MediaKind;
    title: string;
    topic_id?: string | null;
    asset_url?: string | null;
    external_url?: string | null;
    duration_sec?: number;
    total_pages?: number;
    transcript_raw?: string;
    cues?: TranscriptCue[];
  },
): MediaItem {
  const title = input.title.trim() || '未命名媒体';
  if (input.asset_url && !isSafeMediaUrl(input.asset_url) && !parseCasUri(input.asset_url)) {
    throw new ValidationError('媒体资产路径无效');
  }
  if (input.external_url && !isSafeMediaUrl(input.external_url)) {
    throw new ValidationError('外部媒体链接仅支持 http/https');
  }

  const cues =
    input.cues && input.cues.length > 0
      ? input.cues
      : input.transcript_raw
        ? parseTranscript(input.transcript_raw)
        : [];
  const durationSec =
    input.duration_sec && input.duration_sec > 0
      ? input.duration_sec
      : cues.length > 0
        ? cues[cues.length - 1]!.endSec
        : 0;

  const now = Date.now();
  const id = uid('med');
  ctx.execRun(
    `INSERT INTO media_items (
      id, topic_id, kind, title, asset_url, external_url,
      duration_sec, last_position_sec, total_pages, current_page,
      cues_json, clips_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, '[]', ?, ?)`,
    id,
    input.topic_id ?? null,
    input.kind,
    title,
    input.asset_url ?? null,
    input.external_url ?? null,
    durationSec,
    Math.max(0, Math.round(input.total_pages ?? 0)),
    JSON.stringify(cues),
    now,
    now,
  );
  const row = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', id)!;
  return mapMediaRow(row);
}

export function updateMediaItem(
  ctx: StoreContext,
  id: string,
  patch: {
    title?: string;
    last_position_sec?: number;
    current_page?: number;
    total_pages?: number;
    duration_sec?: number;
    transcript_raw?: string;
    cues?: TranscriptCue[];
  },
): MediaItem {
  const existing = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Media item not found: ${id}`);

  const title = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const lastPos = patch.last_position_sec !== undefined ? Math.max(0, patch.last_position_sec) : existing.last_position_sec;
  const currentPage = patch.current_page !== undefined ? Math.max(1, Math.round(patch.current_page)) : existing.current_page;
  const totalPages = patch.total_pages !== undefined ? Math.max(0, Math.round(patch.total_pages)) : existing.total_pages;
  const durationSec = patch.duration_sec !== undefined ? Math.max(0, patch.duration_sec) : existing.duration_sec;

  let cuesJson = existing.cues_json;
  if (patch.cues !== undefined) {
    cuesJson = JSON.stringify(patch.cues);
  } else if (patch.transcript_raw !== undefined) {
    cuesJson = JSON.stringify(parseTranscript(patch.transcript_raw));
  }

  const now = Date.now();
  ctx.execRun(
    `UPDATE media_items
     SET title = ?, last_position_sec = ?, current_page = ?, total_pages = ?, duration_sec = ?, cues_json = ?, updated_at = ?
     WHERE id = ?`,
    title,
    lastPos,
    currentPage,
    totalPages,
    durationSec,
    cuesJson,
    now,
    id,
  );

  const row = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', id)!;
  return mapMediaRow(row);
}

export function addMediaClip(
  ctx: StoreContext,
  mediaId: string,
  input: {
    title: string;
    start_sec: number;
    end_sec: number;
    note?: string;
    create_topic?: boolean;
  },
): { media: MediaItem; clip: MediaClip; spawned_topic: Topic | null } {
  const existing = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', mediaId);
  if (!existing) throw new NotFoundError(`Media item not found: ${mediaId}`);

  const startSec = Math.max(0, Number(input.start_sec) || 0);
  const endSec = Math.max(startSec + 1, Number(input.end_sec) || startSec + 15);
  const title = input.title.trim() || `${existing.title} [${Math.floor(startSec)}s–${Math.floor(endSec)}s]`;
  const note = (input.note ?? '').trim();

  let spawnedTopic: Topic | null = null;
  if (input.create_topic) {
    const body = [
      `> 来源媒体：${existing.title}`,
      `> 时间段：${Math.floor(startSec)}s – ${Math.floor(endSec)}s`,
      existing.external_url ? `> 链接：${existing.external_url}` : '',
      '',
      note || title,
    ]
      .filter(Boolean)
      .join('\n');
    spawnedTopic = createTopic(ctx, {
      title,
      body,
      source_kind: 'manual',
      parent_id: existing.topic_id ?? null,
      reference: existing.external_url || existing.title,
      priority: 75,
    });
  }

  const clips = safeParseJson<MediaClip[]>(existing.clips_json, []);
  const clip: MediaClip = {
    id: uid('clp'),
    title,
    startSec,
    endSec,
    note,
    topicId: spawnedTopic?.id ?? null,
    createdAt: Date.now(),
  };
  clips.push(clip);

  ctx.execRun(
    'UPDATE media_items SET clips_json = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(clips),
    Date.now(),
    mediaId,
  );

  const row = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', mediaId)!;
  return { media: mapMediaRow(row), clip, spawned_topic: spawnedTopic };
}

export function deleteMediaItem(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<MediaItemRow>('SELECT * FROM media_items WHERE id = ?', id);
  if (existing) {
    const before = captureSingleTableSnapshot(ctx, 'media_items', [id]);
    softDeleteEntity(ctx, {
      entity_type: 'media',
      entity_id: id,
      title: String(existing.title),
      summary: `${existing.kind.toUpperCase()} 媒体`,
      label: `删除媒体「${existing.title}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM media_items WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM media_items WHERE id = ?', id);
  }
  return { deleted: id };
}

// ---------------------------------------------------------------------------
// Native PDF Annotations & Audio Sentence-Mining Flashcards
// ---------------------------------------------------------------------------

export async function addPdfAnnotation(
  ctx: StoreContext,
  mediaId: string,
  input: { page: number; text: string; note?: string; create_extract?: boolean },
): Promise<{ annotation: PdfAnnotation; annotations: PdfAnnotation[] }> {
  const row = ctx.queryGet<{ id: string; title: string; topic_id: string | null; annotations_json?: string }>(
    'SELECT id, title, topic_id, annotations_json FROM media_items WHERE id = ?',
    mediaId,
  );
  if (!row) throw new NotFoundError(`Media item not found: ${mediaId}`);
  const text = input.text.trim();
  if (!text) throw new ValidationError('摘录文本不能为空');

  const page = Math.max(1, Math.round(input.page || 1));
  let extractId: string | null = null;
  if (input.create_extract) {
    let topicId = row.topic_id;
    if (!topicId) {
      const topic = createTopic(ctx, {
        title: `PDF · ${row.title}`,
        body: `> 原生 PDF 渐进研读笔记：${row.title}\n\n[Page ${page}] ${text}`,
        source_kind: 'manual',
        reference: `${row.title} · P.${page}`,
        priority: 76,
      });
      topicId = topic.id;
      ctx.execRun('UPDATE media_items SET topic_id = ? WHERE id = ?', topicId, mediaId);
    }
    const ex = await createExtract(ctx, {
      topic_id: topicId,
      text: `[P.${page}] ${text}`,
      note_annotation: input.note?.trim() || undefined,
    });
    extractId = ex.extract.id;
  }

  const list = safeParseJson<PdfAnnotation[]>(row.annotations_json, []);
  const annotation: PdfAnnotation = {
    id: uid('ann'),
    page,
    text,
    note: input.note?.trim() || undefined,
    extract_id: extractId,
    created_at: Date.now(),
  };
  list.unshift(annotation);
  ctx.execRun(
    'UPDATE media_items SET annotations_json = ?, current_page = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(list),
    page,
    Date.now(),
    mediaId,
  );
  return { annotation, annotations: list };
}

export async function createAudioClipCard(
  ctx: StoreContext,
  mediaId: string,
  input: { text: string; translation?: string; start_sec: number; end_sec: number },
): Promise<{ cards: Card[] }> {
  const row = ctx.queryGet<{ id: string; title: string; asset_url: string | null; topic_id: string | null }>(
    'SELECT id, title, asset_url, topic_id FROM media_items WHERE id = ?',
    mediaId,
  );
  if (!row) throw new NotFoundError(`Media item not found: ${mediaId}`);
  const text = input.text.trim();
  if (!text) throw new ValidationError('例句内容不能为空');

  const audioTag = row.asset_url
    ? `[audio:${row.asset_url}#t=${Math.max(0, input.start_sec).toFixed(1)},${Math.max(input.start_sec + 0.5, input.end_sec).toFixed(1)}]`
    : '';
  const front = audioTag ? `${audioTag}\n${text}` : text;
  const back = [
    input.translation?.trim() || '',
    `来源：${row.title} (${Math.floor(input.start_sec)}s–${Math.ceil(input.end_sec)}s)`,
  ]
    .filter(Boolean)
    .join('\n');

  return createCard(ctx, {
    topic_id: row.topic_id,
    kind: 'vocab',
    front,
    back,
  });
}

export function resolveMediaCasPointer(
  media: Pick<MediaItem, 'asset_url' | 'external_url'>,
): { pointer: CasMediaPointer | null; sha256: string | null; external_url: string | null } {
  const parsed = parseCasUri(media.asset_url);
  return {
    pointer: parsed?.uri ?? null,
    sha256: parsed?.hash ?? null,
    external_url: media.external_url ?? null,
  };
}

export function buildMediaCasDescriptor(input: CasMediaDescriptorInput): CasMediaDescriptor {
  try {
    return buildCasMediaDescriptor(input);
  } catch (err: unknown) {
    throw new ValidationError(err instanceof Error ? err.message : '无效的 CAS 媒体描述符');
  }
}
