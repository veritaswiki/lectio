import type { CustomFontItem, ReadFontFamily } from '../../../shared/types.ts';

export const FONT_PRESET_DESCRIPTIONS: Record<ReadFontFamily, { zh: string; en: string }> = {
  serif: { zh: '思源宋体与 Source Serif 4 搭配，适合长文精读', en: 'Source Serif 4 paired with Noto Serif SC for deep reading' },
  sans: { zh: '苹方黑体与现代无衬线搭配，干净利落', en: 'Clean modern sans-serif for crisp scanning' },
  wenkai: { zh: '霞鹜文楷，温润舒适的开源楷书字体', en: 'LXGW WenKai open-source calligraphic serif' },
  system: { zh: '使用电脑里已安装的任意中英文字体', en: 'Use any local font installed on your computer' },
  custom: { zh: '使用自己上传的字体文件（支持 .woff2 / .woff / .ttf / .otf）', en: 'Use your own uploaded font files (.woff2 / .woff / .ttf / .otf)' },
};

export function filterLocalFonts(
  localFonts: ReadonlyArray<string>,
  query: string,
  limit = 60,
): string[] {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  if (cap === 0) return [];
  const clean = query.trim().toLowerCase();
  if (!clean) return localFonts.slice(0, cap);
  return localFonts.filter((name) => name.toLowerCase().includes(clean)).slice(0, cap);
}

export function isSystemFontSelected(
  readFontFamily: ReadFontFamily,
  readFontCustomFamily: string,
  candidateFamily: string,
): boolean {
  if (readFontFamily !== 'system') return false;
  const active = readFontCustomFamily.trim().toLowerCase();
  const candidate = candidateFamily.trim().toLowerCase();
  return active.length > 0 && active === candidate;
}

export function formatActiveFontSummary(
  readFontFamily: ReadFontFamily,
  readFontCustomFamily: string,
  customFonts: ReadonlyArray<Pick<CustomFontItem, 'name'>>,
  isEn: boolean,
): string {
  if (readFontFamily === 'serif') return isEn ? 'Serif' : '衬线体';
  if (readFontFamily === 'sans') return isEn ? 'Sans' : '无衬线';
  if (readFontFamily === 'wenkai') return isEn ? 'WenKai' : '霞鹜文楷';
  const trimmed = readFontCustomFamily.trim();
  if (readFontFamily === 'system') {
    return isEn ? `System · ${trimmed || 'Default Sans'}` : `系统字体 · ${trimmed || '默认无衬线'}`;
  }
  const customLabel = trimmed || customFonts[0]?.name || (isEn ? 'None' : '未上传');
  return isEn ? `Custom · ${customLabel}` : `自定义字体 · ${customLabel}`;
}

export function resolvePresetTarget(
  preset: ReadFontFamily,
  readFontCustomFamily: string,
  systemDraft: string,
  customFonts: ReadonlyArray<Pick<CustomFontItem, 'family'>>,
): { family: ReadFontFamily; customFamily?: string } {
  if (preset === 'system') {
    return {
      family: 'system',
      customFamily: readFontCustomFamily.trim() || systemDraft.trim() || 'PingFang SC',
    };
  }
  if (preset === 'custom') {
    const preferred =
      customFonts.find((item) => item.family === readFontCustomFamily)?.family ??
      customFonts[0]?.family ??
      '';
    return { family: 'custom', customFamily: preferred };
  }
  return { family: preset };
}

export function resolveFontAfterDelete(
  readFontFamily: ReadFontFamily,
  readFontCustomFamily: string,
  deletedFamily: string,
  remainingFonts: ReadonlyArray<Pick<CustomFontItem, 'family'>>,
): { family: ReadFontFamily; customFamily: string } | null {
  if (readFontFamily !== 'custom' || readFontCustomFamily !== deletedFamily) return null;
  return remainingFonts[0]
    ? { family: 'custom', customFamily: remainingFonts[0].family }
    : { family: 'serif', customFamily: '' };
}
