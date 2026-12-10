import { parseImageBlock } from '../../../shared/assets.ts';

export type BlockKind =
  | 'p'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'ul'
  | 'ol'
  | 'todo'
  | 'quote'
  | 'callout'
  | 'code'
  | 'math'
  | 'hr'
  | 'image'
  | 'table';

export type CalloutTone = 'note' | 'tip' | 'important' | 'warning';
export type TableAlign = 'left' | 'center' | 'right' | null;

export interface TableData {
  headers: string[];
  align: TableAlign[];
  rows: string[][];
}

export interface TodoItem {
  text: string;
  depth: number;
  checked: boolean;
}

export interface ListItem {
  text: string;
  depth: number;
  marker: string;
  start: number | null;
}

export interface ParsedBlock {
  kind: BlockKind;
  text: string;
  start: number | null;
  lang: string | null;
  image?: { alt: string; src: string };
  table?: TableData;
  listItems?: ListItem[];
  todoItems?: TodoItem[];
  calloutTone?: CalloutTone;
}

const UL_RE = /^[-*+][ \t]+/;
const OL_RE = /^(\d{1,3})[.)][ \t]+/;
const TODO_HEAD_RE = /^[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/;
const CALLOUT_HEAD_RE = /^>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING)\](?:[ \t]+(.*))?$/i;
const QUOTE_RE = /^>\s?/;
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const TABLE_SEP_RE = /^:?-{3,}:?$/;

const CALLOUT_ICONS: Record<CalloutTone, string> = {
  note: '✦',
  tip: '◈',
  important: '◉',
  warning: '▲',
};

export function calloutIcon(tone: CalloutTone = 'note'): string {
  return CALLOUT_ICONS[tone] ?? '✦';
}

function splitTableRow(line: string): string[] {
  const text = line.trim();
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && text[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  if (text.startsWith('|')) cells.shift();
  if (text.endsWith('|') && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

function parseTableBlock(text: string): TableData | null {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length < 2) return null;
  if (!lines[0].includes('|') || !lines[1].includes('|')) return null;

  const headers = splitTableRow(lines[0]);
  const separators = splitTableRow(lines[1]);
  if (headers.length === 0 || separators.length !== headers.length) return null;
  if (!separators.every((cell) => TABLE_SEP_RE.test(cell))) return null;

  const align: TableAlign[] = separators.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });

  const rows: string[][] = [];
  for (const line of lines.slice(2)) {
    if (!line.includes('|')) return null;
    const cells = splitTableRow(line);
    rows.push(Array.from({ length: headers.length }, (_, i) => cells[i] ?? ''));
  }
  return { headers, align, rows };
}

function parseListItems(lines: string[]): ListItem[] {
  const items: ListItem[] = [];
  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const indent = rawLine.match(/^[ \t]*/)?.[0].replace(/\t/g, '  ').length ?? 0;
    const trimmed = rawLine.trimStart();
    const marker = /^([-*+]|\d{1,3}[.)])(?:[ \t]+(.*)|[ \t]*)$/.exec(trimmed);
    if (marker && rawLine.trimStart() !== marker[1]) {
      items.push({
        text: (marker[2] ?? '').replace(/\s+$/, ''),
        depth: Math.max(0, Math.floor(indent / 2)),
        marker: /^\d/.test(marker[1]) ? marker[1] : '•',
        start: /^\d/.test(marker[1]) ? Number.parseInt(marker[1], 10) : null,
      });
    } else if (items.length > 0) {
      items[items.length - 1].text += `\n${trimmed.replace(/\s+$/, '')}`;
    }
  }
  return items;
}

function parseTodoItems(lines: string[]): TodoItem[] {
  const items: TodoItem[] = [];
  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const indent = rawLine.match(/^[ \t]*/)?.[0].replace(/\t/g, '  ').length ?? 0;
    const trimmed = rawLine.trimStart();
    const match = TODO_HEAD_RE.exec(trimmed);
    if (match) {
      items.push({
        text: (match[2] ?? '').replace(/\s+$/, ''),
        depth: Math.max(0, Math.floor(indent / 2)),
        checked: match[1].toLowerCase() === 'x',
      });
    } else if (items.length > 0) {
      const clean = trimmed.replace(/\s+$/, '');
      items[items.length - 1].text += items[items.length - 1].text ? `\n${clean}` : clean;
    }
  }
  return items;
}

export function parseBlock(raw: string): ParsedBlock {
  const rawLines = raw.replace(/[\r\n]+$/, '');
  const rawFirst = rawLines.split('\n', 1)[0] ?? '';
  const text = raw.replace(/\s+$/, '');
  const first = text.split('\n', 1)[0] ?? '';

  const fence = /^```(\w*)\s*$/.exec(first);
  if (fence) {
    const lines = text.split('\n');
    const closed = lines.length > 2 && /^```\s*$/.test(lines[lines.length - 1] ?? '');
    return {
      kind: 'code',
      text: closed ? lines.slice(1, -1).join('\n') : lines.slice(1).join('\n'),
      start: null,
      lang: fence[1] || null,
    };
  }

  if (/^\$\$\s*$/.test(first)) {
    const lines = text.split('\n');
    const closed = lines.length > 2 && /^\$\$\s*$/.test(lines[lines.length - 1] ?? '');
    return {
      kind: 'math',
      text: closed ? lines.slice(1, -1).join('\n').trim() : lines.slice(1).join('\n').trim(),
      start: null,
      lang: 'latex',
    };
  }
  const singleLineMath = /^\$\$([\s\S]+?)\$\$$/.exec(text.trim());
  if (singleLineMath && singleLineMath[1]?.trim()) {
    return {
      kind: 'math',
      text: singleLineMath[1].trim(),
      start: null,
      lang: 'latex',
    };
  }

  const image = parseImageBlock(text);
  if (image) return { kind: 'image', text, start: null, lang: null, image };

  if (HR_RE.test(first.trim())) return { kind: 'hr', text: '', start: null, lang: null };

  const h = /^(#{1,3})[ \t]+(.*)$/.exec(rawFirst);
  if (h) {
    const rest = text.slice(first.length).replace(/^\n/, '');
    const headBody = h[2].replace(/\s+$/, '');
    const body = headBody + (rest ? `\n${rest}` : '');
    const kind: BlockKind = h[1].length === 1 ? 'h1' : h[1].length === 2 ? 'h2' : 'h3';
    return { kind, text: body, start: null, lang: null };
  }

  const callout = CALLOUT_HEAD_RE.exec(rawFirst);
  if (callout) {
    const tone = callout[1].toLowerCase() as CalloutTone;
    const headText = (callout[2] ?? '').replace(/\s+$/, '');
    const tailLines = rawLines
      .split('\n')
      .slice(1)
      .map((l) => l.replace(QUOTE_RE, '').replace(/\s+$/, ''));
    const body = headText
      ? [headText, ...tailLines].join('\n').replace(/\s+$/, '')
      : tailLines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
    return { kind: 'callout', text: body, start: null, lang: null, calloutTone: tone };
  }

  if (QUOTE_RE.test(first)) {
    const lines = text.split('\n').map((l) => l.replace(QUOTE_RE, ''));
    return { kind: 'quote', text: lines.join('\n').replace(/^\n/, ''), start: null, lang: null };
  }

  const table = parseTableBlock(text);
  if (table) return { kind: 'table', text, start: null, lang: null, table };

  const todoFirst = TODO_HEAD_RE.exec(rawFirst);
  if (todoFirst) {
    const todoItems = parseTodoItems(rawLines.split('\n'));
    const rest = text.slice(first.length);
    const firstBody = (todoFirst[2] ?? '').replace(/\s+$/, '');
    return {
      kind: 'todo',
      text: firstBody + (rest ? `\n${rest}` : ''),
      start: null,
      lang: null,
      todoItems,
    };
  }

  if (UL_RE.test(rawFirst) || OL_RE.test(rawFirst)) {
    const listItems = parseListItems(rawLines.split('\n'));
    const ol = OL_RE.exec(rawFirst);
    const marker = ol ?? UL_RE.exec(rawFirst)!;
    const rest = text.slice(first.length);
    const firstBody = rawFirst.slice(marker[0].length).replace(/\s+$/, '');
    return {
      kind: ol ? 'ol' : 'ul',
      text: firstBody + (rest ? `\n${rest}` : ''),
      start: ol ? Number(ol[1]) : null,
      lang: null,
      listItems,
    };
  }

  return { kind: 'p', text, start: null, lang: null };
}

export function stripBlockPrefix(raw: string): string {
  const lines = raw.split('\n');
  const firstCalloutOnly = /^>[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING)\][ \t]*$/i.test(lines[0] ?? '');
  if (firstCalloutOnly && lines.length > 1) {
    return lines
      .slice(1)
      .map((line) => line.replace(/^>\s?/, ''))
      .join('\n');
  }
  return lines
    .map((line, i) => {
      if (i === 0) {
        return line.replace(
          /^(#{1,3}\s+|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d{1,3}[.)]\s+|>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING)\]\s*|>\s?)/i,
          '',
        );
      }
      return line.replace(/^(?:[ \t]*[-*+]\s+\[[ xX]\]\s*|>\s?)/, '');
    })
    .join('\n');
}

export function applyBlockType(raw: string, prefix: string): string {
  const body = stripBlockPrefix(raw);
  if (prefix === '> ') {
    return body
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  }
  if (/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING)\]\s*$/i.test(prefix)) {
    const head = prefix.endsWith(' ') ? prefix : `${prefix} `;
    const lines = body.split('\n');
    if (lines.length <= 1) return `${head}${body}`;
    return [`${head}${lines[0]}`, ...lines.slice(1).map((line) => `> ${line}`)].join('\n');
  }
  if (prefix === '- [ ] ') {
    const lines = body.split('\n');
    if (lines.length <= 1) return `- [ ] ${body}`;
    return lines.map((line) => `- [ ] ${line}`).join('\n');
  }
  return prefix ? `${prefix}${body}` : body;
}

export type BlockFormatAction = 'heading' | 'bold' | 'code' | 'cloze';

export function applyBlockFormatAction(
  raw: string,
  action: BlockFormatAction,
  selectedText?: string,
): string {
  if (action === 'heading') {
    const trimmed = raw.trimStart();
    if (/^#{1,3}\s+/.test(trimmed)) return stripBlockPrefix(raw);
    return applyBlockType(raw, '## ');
  }
  const wrap = (text: string): string => {
    if (action === 'bold') return `**${text}**`;
    if (action === 'code') return `\`${text}\``;
    return `{{c1::${text}}}`;
  };
  const sel = selectedText?.trim();
  if (sel && raw.includes(sel)) {
    return raw.replace(sel, wrap(sel));
  }
  const placeholder = action === 'code' ? 'code' : action === 'cloze' ? 'concept' : 'bold';
  return raw.trimEnd() ? `${raw.trimEnd()} ${wrap(placeholder)}` : wrap(placeholder);
}

export function toggleTodoLineInMarkdown(raw: string, itemIndex: number): string {
  let seen = 0;
  return raw
    .split('\n')
    .map((line) => {
      const m = /^([ \t]*[-*+][ \t]+\[)([ xX])(\].*)$/.exec(line);
      if (!m) return line;
      const isTarget = seen === itemIndex;
      seen += 1;
      if (!isTarget) return line;
      const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
      return `${m[1]}${nextMark}${m[3]}`;
    })
    .join('\n');
}
