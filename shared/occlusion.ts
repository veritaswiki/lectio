import type { ImageOcclusionPayload, OcclusionMask, OcclusionMode } from './types.ts';

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, Number(v.toFixed(4))));
}

function normalizeOcclusionMask(mask: OcclusionMask, fallbackIndex: number): OcclusionMask {
  const x = clamp01(mask.x);
  const y = clamp01(mask.y);
  const w = clamp01(Math.min(1 - x, Math.max(0.02, mask.w)));
  const h = clamp01(Math.min(1 - y, Math.max(0.02, mask.h)));
  return {
    id: (mask.id || `m${fallbackIndex + 1}`).trim(),
    x,
    y,
    w,
    h,
    label: (mask.label || `遮罩 #${fallbackIndex + 1}`).trim(),
    group: mask.group?.trim() || undefined,
  };
}

export function isSafeOcclusionImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/assets/') || trimmed.startsWith('assets/')) return true;
  if (trimmed.startsWith('data:image/svg+xml') || trimmed.startsWith('data:image/png')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface CompiledOcclusionCard {
  clozeIndex: number;
  front: string;
  back: string;
  targetMaskId: string;
}

/**
 * Compile an image + drawn mask rectangles into 1..N occlusion flashcards.
 * Each card stores a self-contained JSON payload in `front` and the human-readable
 * target label in `back` so full-text search & review stage both work seamlessly.
 */
export function buildOcclusionCardPayloads(input: {
  imageUrl: string;
  imageWidth?: number;
  imageHeight?: number;
  mode: OcclusionMode;
  masks: OcclusionMask[];
  title?: string;
}): CompiledOcclusionCard[] {
  const normalizedMasks = input.masks
    .slice(0, 32)
    .map((m, idx) => normalizeOcclusionMask(m, idx));

  if (normalizedMasks.length === 0) return [];

  const width = Math.max(100, Math.round(input.imageWidth ?? 800));
  const height = Math.max(100, Math.round(input.imageHeight ?? 500));
  const titlePrefix = input.title?.trim() ? `${input.title.trim()} · ` : '';

  return normalizedMasks.map((mask, idx) => {
    const payload: ImageOcclusionPayload = {
      version: 1,
      imageUrl: input.imageUrl.trim(),
      imageWidth: width,
      imageHeight: height,
      mode: input.mode,
      targetMaskId: mask.id,
      masks: normalizedMasks,
    };
    return {
      clozeIndex: idx + 1,
      front: JSON.stringify(payload),
      back: `${titlePrefix}${mask.label}`,
      targetMaskId: mask.id,
    };
  });
}

export function parseOcclusionPayload(rawFront: string): ImageOcclusionPayload | null {
  if (!rawFront || !rawFront.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(rawFront) as Partial<ImageOcclusionPayload>;
    if (
      parsed.version !== 1 ||
      typeof parsed.imageUrl !== 'string' ||
      !Array.isArray(parsed.masks) ||
      typeof parsed.targetMaskId !== 'string'
    ) {
      return null;
    }
    return {
      version: 1,
      imageUrl: parsed.imageUrl,
      imageWidth: Number(parsed.imageWidth) || 800,
      imageHeight: Number(parsed.imageHeight) || 500,
      mode: parsed.mode === 'hide_one_guess_one' ? 'hide_one_guess_one' : 'hide_all_guess_one',
      targetMaskId: parsed.targetMaskId,
      masks: parsed.masks.map((m, i) => normalizeOcclusionMask(m, i)),
    };
  } catch {
    return null;
  }
}

export function occlusionPreviewText(rawFront: string, back: string): string {
  const payload = parseOcclusionPayload(rawFront);
  if (!payload) return back || '图像遮挡卡';
  const target = payload.masks.find((m) => m.id === payload.targetMaskId);
  return `[图像遮挡 · ${payload.masks.length}区] ${target?.label || back}`;
}
