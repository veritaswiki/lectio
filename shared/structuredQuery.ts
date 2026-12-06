/**
 * Wave H4 / R3 — Structured `{{[[query]]}}` parser & pure evaluator
 * Supports: `and`, `or`, `not`, `between`, `#tag`, `[[WikiLink]]`, `fsrs:due`, `fsrs:low`.
 */

import { DAY_MS } from './constants.ts';

export const H4_R3_KILL_DATE = '2027-01-10';

export type StructuredQueryAst =
  | { type: 'and'; children: StructuredQueryAst[] }
  | { type: 'or'; children: StructuredQueryAst[] }
  | { type: 'not'; child: StructuredQueryAst }
  | { type: 'between'; startMs: number; endMs: number; startRaw: string; endRaw: string }
  | { type: 'tag'; tag: string }
  | { type: 'fsrs'; filter: 'due' | 'low'; threshold: number }
  | { type: 'text'; value: string };

export type ParsedStructuredQuery =
  | { ok: true; ast: StructuredQueryAst; raw: string }
  | { ok: false; error: string; raw: string };

export interface QueryEvaluatableItem {
  id: string;
  text: string;
  tags?: readonly string[];
  updatedAtMs?: number;
  createdAtMs?: number;
  dueAtMs?: number | null;
  recall?: number | null;
  fsrsRetrievability?: number | null;
  suspended?: boolean;
}

const DEFAULT_LOW_RECALL_THRESHOLD = 0.75;

function stripQueryWrapper(raw: string): string {
  const trimmed = raw.trim();
  const wrapped = /^\{\{\s*(?:\[\[query\]\]|query)\s*:\s*([\s\S]+?)\s*\}\}$/i.exec(trimmed);
  return wrapped ? wrapped[1]!.trim() : trimmed;
}

function parseDateBound(raw: string, isEnd: boolean, nowMs: number): number | null {
  const clean = raw.trim().replace(/^\[\[|\]\]$/g, '').trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'today' || clean === 'now') {
    const d = new Date(nowMs);
    return isEnd
      ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999)
      : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
  }
  if (clean === 'yesterday') {
    return parseDateBound('today', isEnd, nowMs - DAY_MS);
  }
  const relMatch = /^([+-]\d+)d$/.exec(clean);
  if (relMatch) {
    const delta = Number.parseInt(relMatch[1]!, 10);
    return nowMs + delta * DAY_MS;
  }
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (isoMatch) {
    const y = Number.parseInt(isoMatch[1]!, 10);
    const m = Number.parseInt(isoMatch[2]!, 10) - 1;
    const d = Number.parseInt(isoMatch[3]!, 10);
    return isEnd
      ? Date.UTC(y, m, d, 23, 59, 59, 999)
      : Date.UTC(y, m, d, 0, 0, 0, 0);
  }
  const parsed = Date.parse(clean);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseAtomToken(token: string): StructuredQueryAst {
  const clean = token.trim();
  const fsrsLowMatch = /^#?fsrs:low(?::(\d+(?:\.\d+)?))?$/i.exec(clean);
  if (fsrsLowMatch) {
    const rawTh = fsrsLowMatch[1] ? Number.parseFloat(fsrsLowMatch[1]) : DEFAULT_LOW_RECALL_THRESHOLD;
    const threshold = Number.isFinite(rawTh) && rawTh > 0 && rawTh <= 1 ? rawTh : DEFAULT_LOW_RECALL_THRESHOLD;
    return { type: 'fsrs', filter: 'low', threshold };
  }
  if (/^#?fsrs:due$/i.test(clean)) {
    return { type: 'fsrs', filter: 'due', threshold: DEFAULT_LOW_RECALL_THRESHOLD };
  }
  if (clean.startsWith('#')) {
    const tag = clean.slice(1).replace(/^\[\[|\]\]$/g, '').trim().toLowerCase();
    return { type: 'tag', tag };
  }
  const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(clean);
  if (wikiMatch) {
    return { type: 'tag', tag: wikiMatch[1]!.trim().toLowerCase() };
  }
  return { type: 'text', value: clean.replace(/^["']|["']$/g, '').trim().toLowerCase() };
}

function splitTopLevelItems(src: string): string[] {
  const items: string[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    while (i < len && /\s/.test(src[i]!)) i += 1;
    if (i >= len) break;

    if (src[i] === '{') {
      let depth = 0;
      const start = i;
      while (i < len) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
        i += 1;
      }
      if (depth !== 0) throw new Error('查询语句缺少闭合大括号 }');
      items.push(src.slice(start, i));
      continue;
    }

    if (src[i] === '[' && src[i + 1] === '[') {
      const end = src.indexOf(']]', i + 2);
      if (end < 0) throw new Error('查询语句缺少闭合 ]]');
      items.push(src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    if (src[i] === '#' && src[i + 1] === '[' && src[i + 2] === '[') {
      const end = src.indexOf(']]', i + 3);
      if (end < 0) throw new Error('查询语句缺少闭合 ]]');
      items.push(src.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    if (src[i] === '"' || src[i] === "'") {
      const quote = src[i]!;
      const start = i;
      i += 1;
      while (i < len && src[i] !== quote) i += 1;
      if (i >= len) throw new Error('查询语句缺少闭合引号');
      i += 1;
      items.push(src.slice(start, i));
      continue;
    }

    const start = i;
    while (i < len && !/\s/.test(src[i]!) && src[i] !== '{' && src[i] !== '}') {
      i += 1;
    }
    items.push(src.slice(start, i));
  }

  return items;
}

function parseNode(expr: string, nowMs: number): StructuredQueryAst {
  const trimmed = expr.trim();
  if (!trimmed) throw new Error('查询条件不能为空');

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).trim();
    const colonIdx = inner.indexOf(':');
    if (colonIdx <= 0) throw new Error(`无效查询算子: ${trimmed}`);
    const op = inner.slice(0, colonIdx).trim().toLowerCase();
    const rest = inner.slice(colonIdx + 1).trim();
    const parts = splitTopLevelItems(rest);

    if (op === 'and' || op === 'or') {
      if (parts.length === 0) throw new Error(`{${op}:} 至少需要一个子条件`);
      const children = parts.map((p) => parseNode(p, nowMs));
      return { type: op, children };
    }
    if (op === 'not') {
      if (parts.length === 0) throw new Error('{not:} 需要一个子条件');
      const child =
        parts.length === 1
          ? parseNode(parts[0]!, nowMs)
          : { type: 'and' as const, children: parts.map((p) => parseNode(p, nowMs)) };
      return { type: 'not', child };
    }
    if (op === 'between') {
      if (parts.length < 2) throw new Error('{between:} 需要起止两个日期');
      const startRaw = parts[0]!;
      const endRaw = parts[1]!;
      const startMs = parseDateBound(startRaw, false, nowMs);
      const endMs = parseDateBound(endRaw, true, nowMs);
      if (startMs === null || endMs === null) {
        throw new Error(`无效日期区间: ${startRaw} .. ${endRaw}`);
      }
      return {
        type: 'between',
        startMs: Math.min(startMs, endMs),
        endMs: Math.max(startMs, endMs),
        startRaw,
        endRaw,
      };
    }
    throw new Error(`不支持的查询算子: ${op}`);
  }

  const parts = splitTopLevelItems(trimmed);
  if (parts.length === 1) {
    return parseAtomToken(parts[0]!);
  }
  return {
    type: 'and',
    children: parts.map((p) => parseNode(p, nowMs)),
  };
}

export function parseStructuredQuery(raw: string, nowMs = Date.now()): ParsedStructuredQuery {
  const inner = stripQueryWrapper(raw);
  if (!inner) {
    return { ok: false, error: '查询表达式为空', raw };
  }
  try {
    const ast = parseNode(inner, nowMs);
    return { ok: true, ast, raw };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '查询解析失败',
      raw,
    };
  }
}

export function extractQueryTags(text: string): string[] {
  const tags = new Set<string>();
  const hashBracketRe = /#\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = hashBracketRe.exec(text)) !== null) {
    const t = m[1]!.trim().toLowerCase();
    if (t) tags.add(t);
  }
  const hashRe = /(?:^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5/-]+)/g;
  while ((m = hashRe.exec(text)) !== null) {
    const t = m[1]!.trim().toLowerCase();
    if (t) tags.add(t);
  }
  const wikiRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g;
  while ((m = wikiRe.exec(text)) !== null) {
    const t = m[1]!.trim().toLowerCase();
    if (t) tags.add(t);
  }
  return Array.from(tags);
}

export function evaluateStructuredQuery(
  ast: StructuredQueryAst,
  item: QueryEvaluatableItem,
  nowMs = Date.now(),
): boolean {
  switch (ast.type) {
    case 'and':
      return ast.children.length > 0 && ast.children.every((c) => evaluateStructuredQuery(c, item, nowMs));
    case 'or':
      return ast.children.some((c) => evaluateStructuredQuery(c, item, nowMs));
    case 'not':
      return !evaluateStructuredQuery(ast.child, item, nowMs);
    case 'between': {
      const ts = item.updatedAtMs ?? item.createdAtMs ?? 0;
      return ts >= ast.startMs && ts <= ast.endMs;
    }
    case 'tag': {
      if (!ast.tag) return false;
      const explicitTags = (item.tags ?? []).map((t) => t.trim().toLowerCase());
      if (explicitTags.includes(ast.tag)) return true;
      const inlineTags = extractQueryTags(item.text);
      return inlineTags.includes(ast.tag);
    }
    case 'fsrs': {
      if (item.suspended) return false;
      if (ast.filter === 'due') {
        return item.dueAtMs != null && Number.isFinite(item.dueAtMs) && item.dueAtMs <= nowMs;
      }
      const recall = item.recall ?? item.fsrsRetrievability;
      return typeof recall === 'number' && Number.isFinite(recall) && recall < ast.threshold;
    }
    case 'text':
      return ast.value.length > 0 && item.text.toLowerCase().includes(ast.value);
  }
}

export function filterItemsByStructuredQuery<T extends QueryEvaluatableItem>(
  items: readonly T[],
  queryOrAst: string | StructuredQueryAst,
  nowMs = Date.now(),
): { ok: true; ast: StructuredQueryAst; items: T[] } | { ok: false; error: string; items: T[] } {
  if (typeof queryOrAst === 'string') {
    const parsed = parseStructuredQuery(queryOrAst, nowMs);
    if (!parsed.ok) return { ok: false, error: parsed.error, items: [] };
    return {
      ok: true,
      ast: parsed.ast,
      items: items.filter((item) => evaluateStructuredQuery(parsed.ast, item, nowMs)),
    };
  }
  return {
    ok: true,
    ast: queryOrAst,
    items: items.filter((item) => evaluateStructuredQuery(queryOrAst, item, nowMs)),
  };
}
