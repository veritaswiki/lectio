/**
 * 图片资产的同构常量与 Markdown 解析工具。
 *
 * 正文里图片写成相对路径 `assets/<sha256>.<ext>`，渲染时换成 `/api/assets/<name>`。
 */

/** 单文件上限 10 MiB */
export const MAX_ASSET_BYTES = 10 * 1024 * 1024;

export const ACCEPTED_IMAGE_MIME_RE = /^image\/(png|jpe?g|gif|webp)$/i;

/** 合法资产名：sha256 十六进制 + 白名单扩展名（防路径穿越） */
export const ASSET_NAME_RE = /^[a-f0-9]{64}\.(png|jpg|gif|webp)$/;
const ASSET_NAME_CI_RE = /^[a-f0-9]{64}\.(png|jpg|gif|webp)$/i;
const LOCAL_ASSET_RE = /^assets\/([^/\\]+)$/;

export function isSafeAssetName(name: string): boolean {
  return ASSET_NAME_RE.test(name);
}

/**
 * 把正文里的图片引用解析成可用的 <img src>。
 *   assets/xxx.png → /api/assets/xxx.png
 *   http(s)://…    → 原样
 * 其余（data:、javascript:、随意路径）返回 null。
 */
export function resolveAssetUrl(src: string): string | null {
  const s = src.trim();
  if (/^https?:\/\//i.test(s)) return s;
  const local = LOCAL_ASSET_RE.exec(s);
  if (local && ASSET_NAME_CI_RE.test(local[1])) {
    return `/api/assets/${encodeURIComponent(local[1])}`;
  }
  return null;
}

/** 生成一段「单独成段」的图片 Markdown */
export function buildImageMarkdown(alt: string, relPath: string): string {
  const clean = alt.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
  return `![${clean}](${relPath})`;
}

/** 整块就是一个图片引用时返回它的 alt / src，否则 null */
export function parseImageBlock(raw: string): { alt: string; src: string } | null {
  const m = /^!\[([^\]\n]*)\]\(\s*([^)\s]+)\s*\)$/.exec(raw.trim());
  return m ? { alt: m[1], src: m[2] } : null;
}

/** 改图注：保留 src，只换 alt */
export function replaceImageAlt(raw: string, nextAlt: string): string {
  const parsed = parseImageBlock(raw);
  if (!parsed) return raw;
  return buildImageMarkdown(nextAlt, parsed.src);
}
