/**
 * Native Outliner Block Widgets AST & Helpers (re-exported via shared/parser.ts).
 * Covers: TODO/DONE, query, table, kanban, calc, slider, pomodoro, word-count, video, audio.
 */

import { evaluateSafeCalc, type CalcResult } from './calcEval.ts';
import type { OutlinerNode } from './types.ts';

export type BlockWidgetDescriptor =
  | { kind: 'todo'; checked: false; raw: string; index: number; length: number }
  | { kind: 'done'; checked: true; raw: string; index: number; length: number }
  | { kind: 'query'; expression: string; raw: string; index: number; length: number }
  | { kind: 'table'; raw: string; index: number; length: number }
  | { kind: 'kanban'; raw: string; index: number; length: number }
  | { kind: 'calc'; expression: string; result: CalcResult; raw: string; index: number; length: number }
  | { kind: 'slider'; min: number; max: number; step: number; value: number; raw: string; index: number; length: number }
  | { kind: 'pomodoro'; minutes: number; raw: string; index: number; length: number }
  | { kind: 'word-count'; raw: string; index: number; length: number }
  | { kind: 'video'; url: string; raw: string; index: number; length: number }
  | { kind: 'audio'; url: string; raw: string; index: number; length: number };

export interface TableWidgetMatrix {
  headers: string[];
  rows: string[][];
}

export interface KanbanWidgetColumn {
  id: string;
  title: string;
  items: OutlinerNode[];
}

function findDoubleBraceTokens(text: string): Array<{ raw: string; inner: string; index: number; length: number }> {
  const found: Array<{ raw: string; inner: string; index: number; length: number }> = [];
  let i = 0;
  while (i < text.length - 3) {
    if (text[i] === '{' && text[i + 1] === '{') {
      let outerDepth = 1;
      let innerSingleDepth = 0;
      let j = i + 2;
      while (j < text.length && outerDepth > 0) {
        if (text[j] === '{' && text[j + 1] === '{') {
          outerDepth += 1;
          j += 2;
        } else if (text[j] === '{') {
          innerSingleDepth += 1;
          j += 1;
        } else if (text[j] === '}' && innerSingleDepth > 0) {
          innerSingleDepth -= 1;
          j += 1;
        } else if (text[j] === '}' && text[j + 1] === '}' && innerSingleDepth === 0) {
          outerDepth -= 1;
          if (outerDepth === 0) break;
          j += 2;
        } else {
          j += 1;
        }
      }
      if (outerDepth === 0 && j + 1 < text.length) {
        const raw = text.slice(i, j + 2);
        const inner = text.slice(i + 2, j).trim();
        found.push({ raw, inner, index: i, length: raw.length });
        i = j + 2;
        continue;
      }
    }
    i += 1;
  }
  return found;
}

function parseSliderSpec(arg: string): { min: number; max: number; step: number; value: number } {
  const clean = arg.trim();
  const rangeMatch = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?(?:=(-?\d+(?:\.\d+)?))?$/.exec(clean);
  if (rangeMatch) {
    const min = Number.parseFloat(rangeMatch[1]!);
    const max = Math.max(min + 1, Number.parseFloat(rangeMatch[2]!));
    const step = rangeMatch[3] ? Math.max(0.1, Number.parseFloat(rangeMatch[3])) : 1;
    const rawVal = rangeMatch[4] ? Number.parseFloat(rangeMatch[4]) : Math.round((min + max) / 2);
    const value = Math.max(min, Math.min(max, rawVal));
    return { min, max, step, value };
  }
  const singleNum = Number.parseFloat(clean);
  if (Number.isFinite(singleNum)) {
    return { min: 0, max: 10, step: 1, value: Math.max(0, Math.min(10, singleNum)) };
  }
  return { min: 0, max: 10, step: 1, value: 5 };
}

function parseSingleWidget(inner: string, raw: string, index: number, length: number): BlockWidgetDescriptor | null {
  if (/^(?:\[\[TODO\]\]|TODO)$/i.test(inner)) {
    return { kind: 'todo', checked: false, raw, index, length };
  }
  if (/^(?:\[\[DONE\]\]|DONE)$/i.test(inner)) {
    return { kind: 'done', checked: true, raw, index, length };
  }
  if (/^(?:\[\[table\]\]|table)$/i.test(inner)) {
    return { kind: 'table', raw, index, length };
  }
  if (/^(?:\[\[kanban\]\]|kanban)$/i.test(inner)) {
    return { kind: 'kanban', raw, index, length };
  }
  if (/^(?:\[\[word-count\]\]|word-count)$/i.test(inner)) {
    return { kind: 'word-count', raw, index, length };
  }

  const queryMatch = /^(?:\[\[query\]\]|query)\s*:\s*([\s\S]+)$/i.exec(inner);
  if (queryMatch) {
    return { kind: 'query', expression: queryMatch[1]!.trim(), raw, index, length };
  }

  const calcMatch = /^(?:\[\[calc\s*:\s*([\s\S]+)\]\]|(?:\[\[calc\]\]|calc)\s*:\s*([\s\S]+))$/i.exec(inner);
  if (calcMatch) {
    const expression = (calcMatch[1] ?? calcMatch[2] ?? '').trim();
    return {
      kind: 'calc',
      expression,
      result: evaluateSafeCalc(expression),
      raw,
      index,
      length,
    };
  }

  const sliderMatch = /^(?:\[\[slider(?:\s*:\s*([^\]]*))?\]\]|slider(?:\s*:\s*(.+))?)$/i.exec(inner);
  if (sliderMatch) {
    const spec = parseSliderSpec(sliderMatch[1] ?? sliderMatch[2] ?? '');
    return { kind: 'slider', ...spec, raw, index, length };
  }

  const pomoMatch = /^(?:\[\[pomodoro(?:\s*:\s*(\d+))?\]\]|pomodoro(?:\s*:\s*(\d+))?)$/i.exec(inner);
  if (pomoMatch) {
    const rawMin = Number.parseInt(pomoMatch[1] ?? pomoMatch[2] ?? '25', 10);
    const minutes = Number.isFinite(rawMin) ? Math.max(1, Math.min(120, rawMin)) : 25;
    return { kind: 'pomodoro', minutes, raw, index, length };
  }

  const videoMatch = /^(?:\[\[video\s*:\s*([^\]]+)\]\]|(?:\[\[video\]\]|video)\s*:\s*(.+)|\[\[video\]\]|video)$/i.exec(inner);
  if (videoMatch) {
    return { kind: 'video', url: (videoMatch[1] ?? videoMatch[2] ?? '').trim(), raw, index, length };
  }

  const audioMatch = /^(?:\[\[audio\s*:\s*([^\]]+)\]\]|(?:\[\[audio\]\]|audio)\s*:\s*(.+)|\[\[audio\]\]|audio)$/i.exec(inner);
  if (audioMatch) {
    return { kind: 'audio', url: (audioMatch[1] ?? audioMatch[2] ?? '').trim(), raw, index, length };
  }

  return null;
}

export function parseBlockWidgets(text: string): BlockWidgetDescriptor[] {
  const tokens = findDoubleBraceTokens(text);
  const widgets: BlockWidgetDescriptor[] = [];
  for (const tok of tokens) {
    const parsed = parseSingleWidget(tok.inner, tok.raw, tok.index, tok.length);
    if (parsed) widgets.push(parsed);
  }
  return widgets;
}

export function toggleTodoToken(text: string): string {
  if (/\{\{\s*\[\[TODO\]\]\s*\}\}/i.test(text)) {
    return text.replace(/\{\{\s*\[\[TODO\]\]\s*\}\}/i, '{{[[DONE]]}}');
  }
  if (/\{\{\s*\[\[DONE\]\]\s*\}\}/i.test(text)) {
    return text.replace(/\{\{\s*\[\[DONE\]\]\s*\}\}/i, '{{[[TODO]]}}');
  }
  if (/\{\{\s*TODO\s*\}\}/i.test(text)) {
    return text.replace(/\{\{\s*TODO\s*\}\}/i, '{{DONE}}');
  }
  if (/\{\{\s*DONE\s*\}\}/i.test(text)) {
    return text.replace(/\{\{\s*DONE\s*\}\}/i, '{{TODO}}');
  }
  return text;
}

export function updateSliderTokenValue(text: string, nextValue: number, min = 0, max = 10, step = 1): string {
  const clamped = Math.max(min, Math.min(max, nextValue));
  const formatted = `{{[[slider:${min}..${max}/${step}=${clamped}]]}}`;
  const re = /\{\{\s*(?:\[\[slider(?:\s*:[^\]]*)?\]\]|slider(?:\s*:[^}]*)?)\s*\}\}/i;
  return re.test(text) ? text.replace(re, formatted) : text;
}

function directChildrenOf(parentId: string, allNodes: readonly OutlinerNode[]): OutlinerNode[] {
  return allNodes
    .filter((n) => n.parent_id === parentId)
    .sort((a, b) => a.ord - b.ord);
}

/**
 * Build a table matrix from a `{{[[table]]}}` block's nested children.
 * First child row becomes headers; subsequent child rows become body rows.
 */
function splitPipeRow(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isMarkdownDividerRow(cells: readonly string[]): boolean {
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function buildTableMatrix(parentId: string, allNodes: readonly OutlinerNode[]): TableWidgetMatrix {
  const rowNodes = directChildrenOf(parentId, allNodes);
  if (rowNodes.length === 0) return { headers: [], rows: [] };

  const extractRowCells = (rowNode: OutlinerNode): string[] => {
    const firstChildren = directChildrenOf(rowNode.id, allNodes);
    if (firstChildren.length === 0 && rowNode.text.includes('|')) {
      return splitPipeRow(rowNode.text);
    }
    const cells: string[] = [rowNode.text.trim()];
    let cur = firstChildren;
    while (cur.length > 0) {
      if (cur.length === 1) {
        cells.push(cur[0]!.text.trim());
        cur = directChildrenOf(cur[0]!.id, allNodes);
      } else {
        for (const c of cur) cells.push(c.text.trim());
        break;
      }
    }
    return cells;
  };

  const rawMatrix = rowNodes.map(extractRowCells);
  const matrix = rawMatrix.filter((row, idx) => !(idx === 1 && isMarkdownDividerRow(row)));
  if (matrix.length === 0) return { headers: [], rows: [] };
  const colCount = matrix.reduce((m, r) => Math.max(m, r.length), 0);
  const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
  return {
    headers: padRow(matrix[0]!),
    rows: matrix.slice(1).map(padRow),
  };
}

/**
 * Group first-level children of a `{{[[kanban]]}}` block into columns.
 */
export function buildKanbanColumns(parentId: string, allNodes: readonly OutlinerNode[]): KanbanWidgetColumn[] {
  return directChildrenOf(parentId, allNodes).map((col) => ({
    id: col.id,
    title: col.text.trim() || '未命名列',
    items: directChildrenOf(col.id, allNodes),
  }));
}

export function countSubtreeWords(nodeId: string, allNodes: readonly OutlinerNode[]): { words: number; chars: number } {
  const byParent = new Map<string | null, OutlinerNode[]>();
  for (const n of allNodes) {
    const list = byParent.get(n.parent_id) ?? [];
    list.push(n);
    byParent.set(n.parent_id, list);
  }
  const root = allNodes.find((n) => n.id === nodeId);
  if (!root) return { words: 0, chars: 0 };

  const texts: string[] = [];
  const stack: OutlinerNode[] = [root];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur.id)) continue;
    seen.add(cur.id);
    const stripped = cur.text.replace(/\{\{[^}]+\}\}/g, ' ').trim();
    if (stripped) texts.push(stripped);
    for (const child of byParent.get(cur.id) ?? []) {
      stack.push(child);
    }
  }
  const joined = texts.join(' ');
  const cjk = (joined.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const latin = (joined.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[a-zA-Z0-9_'-]+/g) ?? []).length;
  return { words: cjk + latin, chars: joined.replace(/\s+/g, '').length };
}
