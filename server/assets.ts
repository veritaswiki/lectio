import fs from 'node:fs';
import path from 'node:path';
import { isSafeAssetName, MAX_ASSET_BYTES } from '../shared/assets.ts';
import type { SavedAsset } from '../shared/types.ts';
import { MAX_MEDIA_BYTES } from './config.ts';
import { PayloadTooLargeError, ValidationError } from './errors.ts';
import { sha256Hex } from './lib/common.ts';

export { isSafeAssetName, MAX_ASSET_BYTES, sha256Hex };

export interface ImageType {
  ext: string;
  mime: string;
}

/** 只认常见 Web 图片格式；以魔数为准，不信客户端的 Content-Type/文件名 */
const TYPES: ReadonlyArray<{ ext: string; mime: string; match: (b: Buffer) => boolean }> = [
  {
    ext: 'png',
    mime: 'image/png',
    match: (b) =>
      b.length >= 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a,
  },
  {
    ext: 'jpg',
    mime: 'image/jpeg',
    match: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: 'gif',
    mime: 'image/gif',
    match: (b) => b.length >= 6 && b.toString('ascii', 0, 4) === 'GIF8',
  },
  {
    ext: 'webp',
    mime: 'image/webp',
    match: (b) =>
      b.length >= 12 &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WEBP',
  },
];

export function sniffImageType(buf: Buffer): ImageType | null {
  const t = TYPES.find((x) => x.match(buf));
  return t ? { ext: t.ext, mime: t.mime } : null;
}

/** 非图片或超限直接抛错；返回值是识别出的真实格式 */
export function validateAssetBuffer(buf: Buffer): ImageType {
  if (buf.length === 0) throw new ValidationError('空文件');
  if (buf.length > MAX_ASSET_BYTES) {
    throw new PayloadTooLargeError(`图片超过上限 ${Math.round(MAX_ASSET_BYTES / 1024 / 1024)} MiB`);
  }
  const t = sniffImageType(buf);
  if (!t) throw new ValidationError('只接受 PNG / JPEG / GIF / WebP 图片');
  return t;
}

function saveBinaryAsset(
  assetsDir: string,
  buf: Buffer,
  type: ImageType,
  relPrefix: 'assets' | 'media',
): SavedAsset {
  const hash = sha256Hex(buf);
  const name = `${hash}.${type.ext}`;
  const full = path.join(assetsDir, name);
  fs.mkdirSync(assetsDir, { recursive: true });
  const deduped = fs.existsSync(full);
  if (!deduped) {
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, full);
  }
  return {
    name,
    rel_path: `${relPrefix}/${name}`,
    hash,
    ext: type.ext,
    mime: type.mime,
    bytes: buf.length,
    deduped,
  };
}

function resolveStoredAssetPath(
  assetsDir: string,
  name: string,
  isSafeName: (candidate: string) => boolean,
): string | null {
  if (!isSafeName(name)) return null;
  const full = path.join(assetsDir, name);
  const rel = path.relative(assetsDir, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

/**
 * 落盘一张图。文件名由内容决定，天然去重；写临时文件再 rename 保证原子性。
 */
export function saveAsset(assetsDir: string, buf: Buffer): SavedAsset {
  return saveBinaryAsset(assetsDir, buf, validateAssetBuffer(buf), 'assets');
}

/** 解析资产名到绝对路径；非法名或不落在 assetsDir 内返回 null */
export function resolveAssetPath(assetsDir: string, name: string): string | null {
  return resolveStoredAssetPath(assetsDir, name, isSafeAssetName);
}

export function mimeForAssetName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  return TYPES.find((t) => t.ext === ext)?.mime ?? 'application/octet-stream';
}

/** 正文里指向本资产库的引用：`](assets/<name>)`，外部 URL 不匹配 */
const LOCAL_REF_RE = /\]\(assets\/([^)\s]+)\)/g;

export function collectLocalAssetNames(markdown: string): string[] {
  const out: string[] = [];
  LOCAL_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LOCAL_REF_RE.exec(markdown)) !== null) {
    if (isSafeAssetName(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * 镜像里的图片引用要能直接打开：把 `](assets/x)` 改写成 `](../assets/x)`。
 */
export function rewriteMirrorImageRefs(body: string, prefix = '../assets/'): string {
  return body.replace(LOCAL_REF_RE, (_m, name: string) => `](${prefix}${name})`);
}

export const MEDIA_ASSET_NAME_RE = /^[a-f0-9]{64}\.(pdf|mp3|wav|ogg|mp4|webm|m4a|png|jpg|gif|webp)$/;

const MEDIA_TYPES: ReadonlyArray<{ ext: string; mime: string; match: (b: Buffer) => boolean }> = [
  {
    ext: 'pdf',
    mime: 'application/pdf',
    match: (b) => b.length >= 5 && b.toString('ascii', 0, 5) === '%PDF-',
  },
  {
    ext: 'mp3',
    mime: 'audio/mpeg',
    match: (b) =>
      (b.length >= 3 && b.toString('ascii', 0, 3) === 'ID3') ||
      (b.length >= 2 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  },
  {
    ext: 'wav',
    mime: 'audio/wav',
    match: (b) =>
      b.length >= 12 &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WAVE',
  },
  {
    ext: 'ogg',
    mime: 'audio/ogg',
    match: (b) => b.length >= 4 && b.toString('ascii', 0, 4) === 'OggS',
  },
  {
    ext: 'webm',
    mime: 'video/webm',
    match: (b) =>
      b.length >= 4 &&
      b[0] === 0x1a &&
      b[1] === 0x45 &&
      b[2] === 0xdf &&
      b[3] === 0xa3,
  },
  {
    ext: 'm4a',
    mime: 'audio/mp4',
    match: (b) =>
      b.length >= 12 &&
      b.toString('ascii', 4, 8) === 'ftyp' &&
      b.toString('ascii', 8, 12).startsWith('M4A'),
  },
  {
    ext: 'mp4',
    mime: 'video/mp4',
    match: (b) => b.length >= 8 && b.toString('ascii', 4, 8) === 'ftyp',
  },
];

export function isSafeMediaAssetName(name: string): boolean {
  return MEDIA_ASSET_NAME_RE.test(name);
}

export function sniffMediaType(buf: Buffer): ImageType | null {
  const media = MEDIA_TYPES.find((x) => x.match(buf));
  if (media) return { ext: media.ext, mime: media.mime };
  return sniffImageType(buf);
}

export function validateMediaBuffer(buf: Buffer): ImageType {
  if (buf.length === 0) throw new ValidationError('空文件');
  if (buf.length > MAX_MEDIA_BYTES) {
    throw new PayloadTooLargeError(`媒体文件超过上限 ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MiB`);
  }
  const t = sniffMediaType(buf);
  if (!t) {
    throw new ValidationError('只接受 PDF / MP3 / WAV / OGG / M4A / MP4 / WebM 或常见图片格式');
  }
  return t;
}

export function saveMediaAsset(assetsDir: string, buf: Buffer): SavedAsset {
  return saveBinaryAsset(assetsDir, buf, validateMediaBuffer(buf), 'media');
}

export function resolveMediaAssetPath(assetsDir: string, name: string): string | null {
  return resolveStoredAssetPath(assetsDir, name, isSafeMediaAssetName);
}

export function mimeForMediaAssetName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  const found = MEDIA_TYPES.find((t) => t.ext === ext);
  if (found) return found.mime;
  return mimeForAssetName(name);
}

