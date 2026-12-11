/**
 * Lectio Wave H3/R1 Outliner — Types, Feature Flag & Built-in `;;` Templates
 *
 * @experimental Wave H3/R1 (Lectio × Heptabase × Roam Research Fusion)
 * Feature Flag: `lectio:ff:outliner` (default enabled; set '0'/'false' to disable)
 * Default Kill Date: 2026-12-27
 */

import { formatTodoLine } from '../../../shared/syntaxBuilders.ts';
import type { AtomicNote, NamespaceDisplayMode, OutlinerNode } from '../../../shared/types.ts';
import { readStorageString, STORAGE_KEYS } from '../../lib/storage.ts';

export const OUTLINER_KILL_DATE = '2026-12-27';
export const OUTLINER_UNDO_LIMIT = 24;

export type OutlinerViewMode = 'outliner' | 'prose';
export type OutlinerSaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface OutlinerTemplateItem {
  id: string;
  label: string;
  keywords: string;
  lines: readonly string[];
}

export const OUTLINER_TEMPLATES: readonly OutlinerTemplateItem[] = [
  {
    id: 'daily-review',
    label: '今日精读与复盘',
    keywords: 'daily review journal 今日 复盘 日记',
    lines: [
      '今日核心阅读目标',
      `  - ${formatTodoLine('完成优先队列前 2 篇精读')}`,
      `  - ${formatTodoLine('蒸馏 3 张原子闪卡')}`,
      '关键洞见与疑问',
      '  - ',
    ],
  },
  {
    id: 'literature-meta',
    label: '文献属性头 (Roam Key:: Val)',
    keywords: 'book paper meta author 文献 属性 读书',
    lines: [
      'Author:: ',
      'Source:: ',
      'Status:: 阅读中',
      'Rating:: 5',
      'Takeaway:: {{核心论点}}',
    ],
  },
  {
    id: 'feynman-note',
    label: '费曼拆解框架',
    keywords: 'feynman concept card 费曼 概念 拆解',
    lines: [
      '核心概念 :: 一句话直觉定义',
      '关键推论 >> 为什么这个结论成立？',
      '反例与边界 ;;',
      '  - 适用前提 1',
      '  - 常见误区 2',
    ],
  },
  {
    id: 'todo-sprint',
    label: '待办冲刺清单',
    keywords: 'todo task checklist 待办 清单',
    lines: [
      formatTodoLine('任务一'),
      formatTodoLine('任务二'),
      formatTodoLine('任务三'),
    ],
  },
];

export interface OutlinerTemplatePickerState {
  nodeId: string;
  query: string;
  triggerIndex: number;
}

export interface OutlinerBlockRefPickerState {
  nodeId: string;
  query: string;
  triggerIndex: number;
}

export interface BlockVersionTrack {
  versions: string[];
  index: number;
}

export interface OutlinerState {
  docId: string;
  viewMode: OutlinerViewMode;
  nodes: OutlinerNode[];
  proseDraft: string;
  zoomRootId: string | null;
  focusedNodeId: string | null;
  editingNodeId: string | null;
  focusMode: boolean;
  namespaceMode: NamespaceDisplayMode;
  saveState: OutlinerSaveState;
  templatePicker: OutlinerTemplatePickerState | null;
  blockRefPicker: OutlinerBlockRefPickerState | null;
  blockVersions: Record<string, BlockVersionTrack>;
  undoStack: OutlinerNode[][];
}

export type OutlinerAction =
  | { type: 'LOAD_NODES'; docId: string; nodes: OutlinerNode[] }
  | { type: 'SET_VIEW_MODE'; mode: OutlinerViewMode }
  | { type: 'UPDATE_PROSE'; markdown: string }
  | { type: 'UPDATE_TEXT'; nodeId: string; text: string; caretOffset?: number }
  | { type: 'APPLY_TEMPLATE'; nodeId: string; template: OutlinerTemplateItem }
  | { type: 'CLOSE_TEMPLATE_PICKER' }
  | { type: 'INSERT_BLOCK_REF'; nodeId: string; targetBlockId: string; asEmbed?: boolean }
  | { type: 'CLOSE_BLOCK_REF_PICKER' }
  | { type: 'CYCLE_NAMESPACE_MODE' }
  | { type: 'CYCLE_BLOCK_VERSION'; nodeId: string }
  | { type: 'INSERT_AFTER'; nodeId: string; newId?: string }
  | { type: 'DELETE_EMPTY_NODE'; nodeId: string }
  | { type: 'INDENT_NODE'; nodeId: string }
  | { type: 'OUTDENT_NODE'; nodeId: string }
  | { type: 'TOGGLE_COLLAPSE'; nodeId: string; collapsed?: boolean }
  | { type: 'ZOOM_TO'; nodeId: string | null }
  | { type: 'FOCUS_NODE'; nodeId: string | null }
  | { type: 'START_EDIT_NODE'; nodeId: string }
  | { type: 'STOP_EDIT_NODE' }
  | { type: 'MOVE_FOCUS'; delta: -1 | 1 }
  | { type: 'MOVE_SIBLING'; nodeId: string; delta: -1 | 1 }
  | { type: 'TOGGLE_FOCUS_MODE' }
  | { type: 'SET_SAVE_STATE'; saveState: OutlinerSaveState }
  | { type: 'UNDO' };

export function isOutlinerFeatureEnabled(): boolean {
  const flag = readStorageString(STORAGE_KEYS.ffOutliner);
  if (flag === null) return true;
  const norm = flag.trim().toLowerCase();
  return norm !== '0' && norm !== 'false' && norm !== 'off';
}

export function isOutlinerAuthError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    const code = (err as { code?: unknown }).code;
    if (status === 401 || code === 'UNAUTHORIZED') return true;
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && /请先登录|unauthorized/i.test(msg)) return true;
  }
  if (typeof err === 'string' && /请先登录|unauthorized/i.test(err)) return true;
  return false;
}

export function extractRoamTemplatesFromNotes(notes: readonly AtomicNote[]): OutlinerTemplateItem[] {
  const out: OutlinerTemplateItem[] = [];
  for (const n of notes) {
    const titleLower = n.title.trim().toLowerCase();
    const isTplNote =
      titleLower === 'roam/templates' ||
      titleLower.startsWith('roam/templates/') ||
      String(n.tags || '').split(',').map((s) => s.trim().toLowerCase()).includes('roam/templates');
    if (!isTplNote) continue;
    const rawLines = n.body.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (rawLines.length === 0) continue;
    const label = titleLower === 'roam/templates' ? 'roam/templates 自定义模板' : n.title.replace(/^roam\/templates\//i, '');
    out.push({
      id: `roam-tpl-${n.id}`,
      label: `roam/templates · ${label}`,
      keywords: `roam templates ${n.title} ${String(n.tags || '')}`,
      lines: rawLines.map((l) => l.replace(/^\s*-\s+/, '')),
    });
  }
  return out;
}

export function filterOutlinerTemplates(
  query: string,
  extraTemplates: readonly OutlinerTemplateItem[] = [],
): OutlinerTemplateItem[] {
  const all = [...extraTemplates, ...OUTLINER_TEMPLATES];
  const q = query.trim().toLowerCase();
  if (!q) return all;
  return all.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.keywords.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q),
  );
}
