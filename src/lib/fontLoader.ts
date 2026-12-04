import type { CustomFontItem, ReadFontFamily } from '../../shared/types.ts';

const WENKAI_LINK_ID = 'symbiote-lxgw-wenkai-css';
const WENKAI_CSS_HREF = '/fonts/lxgw-wenkai/style.css';

const registeredCustomFontKeys = new Set<string>();

export interface CuratedSystemFont {
  family: string;
  label: string;
  group: 'zh' | 'en';
}

export const CURATED_SYSTEM_FONTS: ReadonlyArray<CuratedSystemFont> = [
  { family: 'PingFang SC', label: '苹方 PingFang SC', group: 'zh' },
  { family: 'Songti SC', label: '华文宋体 Songti SC', group: 'zh' },
  { family: 'Kaiti SC', label: '华文楷体 Kaiti SC', group: 'zh' },
  { family: 'Hiragino Sans GB', label: '冬青黑体 Hiragino', group: 'zh' },
  { family: 'STSong', label: '华文宋体 STSong', group: 'zh' },
  { family: 'Source Han Serif SC', label: '思源宋体 Source Han Serif', group: 'zh' },
  { family: 'Noto Serif SC', label: 'Noto Serif SC', group: 'zh' },
  { family: 'Noto Sans SC', label: 'Noto Sans SC', group: 'zh' },
  { family: 'Microsoft YaHei', label: '微软雅黑 YaHei', group: 'zh' },
  { family: 'FangSong', label: '仿宋 FangSong', group: 'zh' },
  { family: 'Georgia', label: 'Georgia', group: 'en' },
  { family: 'Palatino', label: 'Palatino', group: 'en' },
  { family: 'Iowan Old Style', label: 'Iowan Old Style', group: 'en' },
  { family: 'Baskerville', label: 'Baskerville', group: 'en' },
  { family: 'Charter', label: 'Charter', group: 'en' },
  { family: 'Times New Roman', label: 'Times New Roman', group: 'en' },
  { family: 'Inter', label: 'Inter', group: 'en' },
  { family: 'SF Pro Text', label: 'SF Pro Text', group: 'en' },
];

export function quoteFontFamily(rawFamily: string): string {
  const cleaned = rawFamily.replace(/[\r\n;"']/g, '').trim();
  if (!cleaned) return '';
  return `"${cleaned}"`;
}

export function ensureWenKaiLoaded(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(WENKAI_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = WENKAI_LINK_ID;
  link.rel = 'stylesheet';
  link.href = WENKAI_CSS_HREF;
  document.head.appendChild(link);
}

export function registerCustomFonts(fonts: CustomFontItem[]): void {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  for (const font of fonts) {
    if (!font.family || !font.url) continue;
    const cacheKey = `${font.id}::${font.family}::${font.url}`;
    if (registeredCustomFontKeys.has(cacheKey)) continue;
    registeredCustomFontKeys.add(cacheKey);
    try {
      const face = new FontFace(font.family, `url("${font.url}")`);
      document.fonts.add(face);
      void face.load().catch(() => {
        registeredCustomFontKeys.delete(cacheKey);
      });
    } catch {
      registeredCustomFontKeys.delete(cacheKey);
    }
  }
}

export function resolveReadingFontStack(
  family: ReadFontFamily,
  customFamily?: string,
  customFonts?: CustomFontItem[],
): string {
  if (family === 'sans') {
    return 'var(--font-sans)';
  }
  if (family === 'wenkai') {
    return "'LXGW WenKai Screen', 'Kaiti SC', 'STKaiti', var(--font-serif)";
  }
  if (family === 'system') {
    const quoted = quoteFontFamily(customFamily ?? '');
    return quoted ? `${quoted}, var(--font-sans)` : 'var(--font-sans)';
  }
  if (family === 'custom') {
    const matched =
      customFonts?.find((item) => item.family === customFamily) ??
      customFonts?.[0] ??
      null;
    const targetName = matched?.family || customFamily || '';
    const quoted = quoteFontFamily(targetName);
    return quoted ? `${quoted}, var(--font-sans)` : 'var(--font-serif)';
  }
  return 'var(--font-serif)';
}

export function applyReadingFont(
  family: ReadFontFamily,
  customFamily?: string,
  customFonts?: CustomFontItem[],
): string {
  if (family === 'wenkai') {
    ensureWenKaiLoaded();
  }
  if (customFonts && customFonts.length > 0) {
    registerCustomFonts(customFonts);
  }
  const resolvedStack = resolveReadingFontStack(family, customFamily, customFonts);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.readFont = family;
    document.documentElement.style.setProperty('--font-reading', resolvedStack);
  }
  return resolvedStack;
}

export interface LocalFontDetectResult {
  supported: boolean;
  families: string[];
  error?: string;
}

interface LocalFontDataLike {
  family?: string;
}

export async function detectLocalSystemFonts(): Promise<LocalFontDetectResult> {
  if (typeof window === 'undefined') {
    return { supported: false, families: [] };
  }
  const queryLocalFonts = (
    window as Window & { queryLocalFonts?: () => Promise<LocalFontDataLike[]> }
  ).queryLocalFonts;
  if (typeof queryLocalFonts !== 'function') {
    return {
      supported: false,
      families: [],
      error: '当前浏览器不支持本机字体扫描（仅 Chrome / Edge 桌面端支持），可直接选用推荐字体或手动输入字体族名。',
    };
  }
  try {
    const list = await queryLocalFonts();
    const unique = new Set<string>();
    for (const entry of list) {
      const familyName = (entry.family ?? '').trim();
      if (familyName && !familyName.startsWith('.')) {
        unique.add(familyName);
      }
    }
    return {
      supported: true,
      families: Array.from(unique).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error && err.name === 'NotAllowedError'
        ? '未授予本机字体访问权限，可直接在下方选择常用字体或手动输入字体名。'
        : '读取本机字体列表失败，可直接从推荐列表选择或手动输入字体族名。';
    return { supported: true, families: [], error: msg };
  }
}
