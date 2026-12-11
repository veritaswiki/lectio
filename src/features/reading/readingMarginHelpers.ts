import type { MarginDock } from '../../app/useLayoutConfig.ts';
import type { MarginTab } from '../../app/workspaceTypes.ts';

export interface DockResizeDescriptor {
  axis: 'width' | 'height';
  label: string;
  value: number;
  min: number;
  max: number;
  edge: 'left' | 'right' | 'top';
  defaultValue: number;
}

export interface MarginTabMeta {
  label: string;
  count?: number;
}

export function findActiveOutlineBlockIndex(
  sections: readonly { blockIndex: number }[],
  currentBlock: number,
): number | null {
  if (!Number.isFinite(currentBlock) || sections.length === 0) return null;
  let best: number | null = null;
  for (const sec of sections) {
    if (Number.isFinite(sec.blockIndex) && sec.blockIndex <= currentBlock && (best === null || sec.blockIndex > best)) {
      best = sec.blockIndex;
    }
  }
  return best;
}

export function formatNoteSeedQuote(seedText: string, topicTitle: string): string {
  const normalized = seedText.replace(/\r\n?/g, '\n');
  if (normalized.trim().length === 0) return '';
  return `> ${normalized.replace(/\n/g, '\n> ')}\n\n来源：[[${topicTitle}]]\n\n`;
}

export function countActiveExtracts(
  extracts: readonly { topic_id: string; status: string }[],
  topicId: string,
): number {
  let count = 0;
  for (const ex of extracts) {
    if (ex.topic_id === topicId && ex.status !== 'dropped') count += 1;
  }
  return count;
}

export function getDockResizeDescriptor(
  dock: MarginDock,
  width: number,
  height: number,
): DockResizeDescriptor | null {
  if (dock === 'right') {
    return { axis: 'width', label: '调整右侧研读栏宽度', value: width, min: 280, max: 560, edge: 'left', defaultValue: 360 };
  }
  if (dock === 'bottom') {
    return { axis: 'height', label: '调整底部研读栏高度', value: height, min: 180, max: 520, edge: 'top', defaultValue: 280 };
  }
  if (dock === 'left') {
    return { axis: 'width', label: '调整左侧研读栏宽度', value: width, min: 280, max: 560, edge: 'right', defaultValue: 360 };
  }
  return null;
}

export function getDockClassName(dock: MarginDock): string {
  return dock === 'left' ? ' is-dock-left' : dock === 'bottom' ? ' is-dock-bottom' : '';
}

export function buildMarginTabMeta(counts: {
  extracts: number;
  vocab: number;
  outline: number;
}): Record<MarginTab, MarginTabMeta> {
  return {
    extracts: { label: '摘录', count: counts.extracts },
    vocab: { label: '词汇', count: counts.vocab },
    note: { label: '笔记' },
    outline: { label: '目录', count: counts.outline },
  };
}
