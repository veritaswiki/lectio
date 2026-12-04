import fs from 'node:fs';
import path from 'node:path';
import type { CustomFontItem } from '../../shared/types.ts';
import { MAX_FONT_BYTES } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import { PayloadTooLargeError, ValidationError } from '../errors.ts';

export { MAX_FONT_BYTES };

type FontFormat = CustomFontItem['format'];

interface CustomFontDbRow {
  id: string;
  name: string;
  family: string;
  file_name: string;
  format: string;
  mime: string;
  bytes: number;
  created_at: number;
}

const FORMAT_MIME: Record<FontFormat, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

function mapFontRow(row: CustomFontDbRow): CustomFontItem {
  const id = String(row.id);
  return {
    id,
    name: String(row.name),
    family: String(row.family),
    file_name: String(row.file_name),
    format: row.format as FontFormat,
    mime: String(row.mime),
    bytes: Number(row.bytes),
    url: `/api/fonts/${encodeURIComponent(id)}/file`,
    created_at: Number(row.created_at),
  };
}

function detectFontFormatFromMagic(buf: Buffer): FontFormat | null {
  if (buf.length < 4) return null;
  const b0 = buf[0]!;
  const b1 = buf[1]!;
  const b2 = buf[2]!;
  const b3 = buf[3]!;

  if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x32) {
    return 'woff2';
  }
  if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x46) {
    return 'woff';
  }
  if (
    (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) ||
    (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65)
  ) {
    return 'ttf';
  }
  if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) {
    return 'otf';
  }
  return null;
}

function parseExtensionFormat(originalName: string): FontFormat | null {
  const ext = path.extname(originalName).trim().toLowerCase().replace(/^\./, '');
  if (ext === 'woff2' || ext === 'woff' || ext === 'ttf' || ext === 'otf') {
    return ext;
  }
  return null;
}

function buildSafeCssFamily(id: string, baseName: string): string {
  const shortId = id.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'font';
  const asciiBase = baseName
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return asciiBase ? `SymbioteCustom_${shortId}_${asciiBase}` : `SymbioteCustom_${shortId}`;
}

export function listFonts(ctx: StoreContext): { fonts: CustomFontItem[] } {
  const rows = ctx.queryAll<CustomFontDbRow>(
    'SELECT * FROM custom_fonts ORDER BY created_at DESC, id DESC',
  );
  return { fonts: rows.map(mapFontRow) };
}

export function uploadFont(
  ctx: StoreContext,
  buf: Buffer,
  originalName: string,
  displayName?: string,
): CustomFontItem {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new ValidationError('字体文件内容不能为空');
  }
  if (buf.length > MAX_FONT_BYTES) {
    throw new PayloadTooLargeError(
      `字体文件大小超过上限 ${Math.round(MAX_FONT_BYTES / 1024 / 1024)} MiB`,
    );
  }

  const extFormat = parseExtensionFormat(originalName);
  if (!extFormat) {
    throw new ValidationError('不支持的字体扩展名，仅支持 .woff2 / .woff / .ttf / .otf');
  }

  const magicFormat = detectFontFormatFromMagic(buf);
  if (!magicFormat || magicFormat !== extFormat) {
    throw new ValidationError('字体文件头部签名无效或与文件扩展名不匹配');
  }

  const id = uid('fnt');
  const format = magicFormat;
  const mime = FORMAT_MIME[format];
  const fileName = `${id}.${format}`;
  const rawBase = path.basename(originalName, path.extname(originalName)).trim();
  const cleanName = (displayName?.trim() || rawBase || '自定义字体').slice(0, 80);
  const family = buildSafeCssFamily(id, displayName?.trim() || rawBase);
  const createdAt = Date.now();

  fs.mkdirSync(ctx.fontsDir, { recursive: true });
  const fullPath = path.join(ctx.fontsDir, fileName);
  fs.writeFileSync(fullPath, buf);

  try {
    ctx.execRun(
      `INSERT INTO custom_fonts (id, name, family, file_name, format, mime, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      cleanName,
      family,
      fileName,
      format,
      mime,
      buf.length,
      createdAt,
    );
  } catch (err) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }

  return {
    id,
    name: cleanName,
    family,
    file_name: fileName,
    format,
    mime,
    bytes: buf.length,
    url: `/api/fonts/${encodeURIComponent(id)}/file`,
    created_at: createdAt,
  };
}

export function getFontFile(
  ctx: StoreContext,
  id: string,
): { fullPath: string; mime: string; font: CustomFontItem } | null {
  const row = ctx.queryGet<CustomFontDbRow>('SELECT * FROM custom_fonts WHERE id = ?', id);
  if (!row) return null;

  const safeName = path.basename(String(row.file_name));
  const resolvedDir = path.resolve(ctx.fontsDir);
  const fullPath = path.resolve(resolvedDir, safeName);
  if (!fullPath.startsWith(`${resolvedDir}${path.sep}`)) {
    return null;
  }
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  const font = mapFontRow(row);
  return { fullPath, mime: font.mime, font };
}

export function deleteFont(
  ctx: StoreContext,
  id: string,
): { deleted: boolean; id: string } {
  const row = ctx.queryGet<CustomFontDbRow>('SELECT * FROM custom_fonts WHERE id = ?', id);
  if (!row) {
    return { deleted: false, id };
  }

  let resetActiveSetting = false;
  ctx.inTransaction(() => {
    ctx.execRun('DELETE FROM custom_fonts WHERE id = ?', id);
    if (ctx.readFontCustomFamily === String(row.family)) {
      ctx.setSetting('read_font_family', 'serif');
      ctx.setSetting('read_font_custom_family', '');
      resetActiveSetting = true;
    }
  });
  if (resetActiveSetting) {
    ctx.invalidateCache();
  }

  const safeName = path.basename(String(row.file_name));
  const fullPath = path.resolve(ctx.fontsDir, safeName);
  try {
    if (fullPath.startsWith(`${path.resolve(ctx.fontsDir)}${path.sep}`) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore unlink errors
  }

  return { deleted: true, id };
}
