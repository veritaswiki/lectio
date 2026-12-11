import type { OcclusionMask } from '../../../shared/types.ts';

export interface DragRectState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

export interface RelativeBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MaskBoxCssStyle {
  left: string;
  top: string;
  width: string;
  height: string;
}

const MIN_MASK_EXTENT = 0.025;
const QUICK_MASK_W = 0.22;
const QUICK_MASK_H = 0.14;

const SAMPLE_NODES: ReadonlyArray<{
  x: number;
  y: number;
  w: number;
  h: number;
  stroke: string;
  title: string;
  sub: string;
  titleFill: string;
  subFill: string;
}> = [
  { x: 52, y: 106, w: 180, h: 84, stroke: '#3f3f46', title: '感官输入', sub: '渐进摘录与分层切片', titleFill: '#e4e4e7', subFill: '#a1a1aa' },
  { x: 302, y: 106, w: 210, h: 84, stroke: '#10b981', title: '海马体索引', sub: '主动回忆与挖空提取', titleFill: '#fafafa', subFill: '#34d399' },
  { x: 582, y: 106, w: 204, h: 84, stroke: '#3f3f46', title: '新皮层长期痕迹', sub: '高记忆稳定度 S(t)', titleFill: '#e4e4e7', subFill: '#a1a1aa' },
  { x: 160, y: 264, w: 230, h: 92, stroke: '#3f3f46', title: '睡眠巩固', sub: '昼夜节律重放与整合', titleFill: '#e4e4e7', subFill: '#a1a1aa' },
  { x: 448, y: 264, w: 240, h: 92, stroke: '#3f3f46', title: '连续回忆率 R(t)', sub: '遗忘曲线动态排程', titleFill: '#e4e4e7', subFill: '#a1a1aa' },
];

const buildSampleSvg = (): string => {
  const boxes = SAMPLE_NODES.map((n) => {
    const cx = n.x + n.w / 2;
    return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="#18181b" stroke="${n.stroke}"/><text x="${cx}" y="${n.y + 38}" text-anchor="middle" fill="${n.titleFill}" font-size="14" font-weight="600">${n.title}</text><text x="${cx}" y="${n.y + 62}" text-anchor="middle" fill="${n.subFill}" font-size="12">${n.sub}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="460" viewBox="0 0 840 460" font-family="system-ui, -apple-system, sans-serif"><rect width="840" height="460" fill="#0e0e11"/><rect x="24" y="24" width="792" height="412" rx="14" fill="#121215" stroke="#27272a" stroke-width="1.5"/><text x="52" y="66" fill="#fafafa" font-size="18" font-weight="600">记忆巩固通路（渐进阅读 × 主动回忆）</text>${boxes}<path d="M236 148 L296 148 M516 148 L576 148" stroke="#10b981" stroke-width="2"/><path d="M407 194 L275 260 M407 194 L568 260" stroke="#52525b" stroke-width="1.5" stroke-dasharray="4 4"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

export const SAMPLE_DIAGRAM_SVG = buildSampleSvg();

export const SAMPLE_MASKS: ReadonlyArray<OcclusionMask> = [
  { id: 'm1', x: 0.36, y: 0.23, w: 0.25, h: 0.18, label: '海马体索引' },
  { id: 'm2', x: 0.69, y: 0.23, w: 0.24, h: 0.18, label: '新皮层长期痕迹' },
  { id: 'm3', x: 0.19, y: 0.57, w: 0.27, h: 0.2, label: '睡眠巩固' },
];

const round4 = (v: number): number => Number(v.toFixed(4));

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return value === Number.POSITIVE_INFINITY ? 1 : 0;
  return Math.max(0, Math.min(1, value));
}

export function computeRelativePoint(
  clientX: number,
  clientY: number,
  rect: RelativeBounds | null,
): { x: number; y: number } {
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: clampUnit((clientX - rect.left) / rect.width),
    y: clampUnit((clientY - rect.top) / rect.height),
  };
}

export function finalizeDragMask(
  drawing: DragRectState,
  existingCount: number,
  id?: string,
): OcclusionMask | null {
  const x1 = clampUnit(drawing.startX);
  const y1 = clampUnit(drawing.startY);
  const x2 = clampUnit(drawing.curX);
  const y2 = clampUnit(drawing.curY);
  const w = round4(Math.abs(x2 - x1));
  const h = round4(Math.abs(y2 - y1));
  if (w < MIN_MASK_EXTENT || h < MIN_MASK_EXTENT) return null;
  const idx = Math.max(0, Math.floor(existingCount)) + 1;
  return {
    id: id ?? `m_${Date.now().toString(36).slice(-4)}_${idx}`,
    x: round4(Math.min(x1, x2)),
    y: round4(Math.min(y1, y2)),
    w,
    h,
    label: `遮罩 #${idx}`,
  };
}

export function computePreviewRect(drawing: DragRectState | null): MaskBoxCssStyle | null {
  if (!drawing) return null;
  const x1 = clampUnit(drawing.startX);
  const y1 = clampUnit(drawing.startY);
  const x2 = clampUnit(drawing.curX);
  const y2 = clampUnit(drawing.curY);
  return {
    left: `${Math.min(x1, x2) * 100}%`,
    top: `${Math.min(y1, y2) * 100}%`,
    width: `${Math.abs(x2 - x1) * 100}%`,
    height: `${Math.abs(y2 - y1) * 100}%`,
  };
}

export function createQuickMask(existingCount: number, id?: string): OcclusionMask {
  const count = Math.max(0, Math.floor(existingCount));
  const x = round4(Math.min(1 - QUICK_MASK_W, 0.1 + ((count * 0.08) % 0.55)));
  const y = round4(Math.min(1 - QUICK_MASK_H, 0.15 + ((count * 0.1) % 0.55)));
  return {
    id: id ?? `m_${Date.now().toString(36).slice(-4)}_${count + 1}`,
    x,
    y,
    w: QUICK_MASK_W,
    h: QUICK_MASK_H,
    label: `遮罩 #${count + 1}`,
  };
}

export function removeMaskWithSelection(
  masks: ReadonlyArray<OcclusionMask>,
  targetId: string,
  selectedMaskId: string | null,
): { masks: OcclusionMask[]; selectedMaskId: string | null } {
  const idx = masks.findIndex((m) => m.id === targetId);
  if (idx === -1) return { masks: [...masks], selectedMaskId };
  const next = masks.filter((m) => m.id !== targetId);
  if (selectedMaskId !== targetId) return { masks: next, selectedMaskId };
  const nextSel = next.length > 0 ? next[Math.min(idx, next.length - 1)]!.id : null;
  return { masks: next, selectedMaskId: nextSel };
}

export function updateMaskLabel(
  masks: ReadonlyArray<OcclusionMask>,
  targetId: string,
  label: string,
): OcclusionMask[] {
  return masks.map((m) => (m.id === targetId ? { ...m, label } : m));
}

export function maskBoxStyle(mask: Pick<OcclusionMask, 'x' | 'y' | 'w' | 'h'>): MaskBoxCssStyle {
  return {
    left: `${clampUnit(mask.x) * 100}%`,
    top: `${clampUnit(mask.y) * 100}%`,
    width: `${clampUnit(mask.w) * 100}%`,
    height: `${clampUnit(mask.h) * 100}%`,
  };
}
