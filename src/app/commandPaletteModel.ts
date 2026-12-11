import type { AtomicNote, Card, SearchResults, Topic } from '../../shared/types.ts';
import type { RecentVisitItem } from '../lib/moduleEnhancements.ts';
import {
  isClozeCardLike,
  isDailyNoteLike,
  rankPaletteItems,
  type PaletteItemKind,
  type PaletteScoreCandidate,
} from '../ui/commandPaletteScoring.ts';
import type { WorkspaceMode } from './useStore.ts';

export type PaletteTab = 'commands' | 'shortcuts';

export type PaletteCommandScope = WorkspaceMode | 'capture' | 'global';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  scope?: PaletteCommandScope;
  transfersFocus?: boolean;
  run: () => void | Promise<void>;
}

export interface PaletteRow extends PaletteScoreCandidate {
  key: string;
  group: '最近访问' | '内容命中' | '当前上下文与快捷动作' | '导航与动作';
  badge?: string;
  tone?: 'topic' | 'note' | 'card';
  needle?: string;
  keepOpen?: boolean;
  transfersFocus?: boolean;
  run: () => void | Promise<void>;
}

function getScopePriority(scope: PaletteCommandScope, activeMode: WorkspaceMode): number {
  if (scope === activeMode) return 0;
  if (scope === 'capture') return 1;
  return 2;
}

export function cleanSnippetMarkdown(raw?: string): string | undefined {
  if (!raw) return raw;
  return raw
    .replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, '$1')
    .replace(
      /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g,
      (_m, target: string, alias?: string) => alias ?? target,
    )
    .replace(/\[\[|\]\]/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|\s)[-*+]\s+/g, ' ')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCommandPaletteActionRows(options: {
  commands: readonly PaletteCommand[];
  activeMode: WorkspaceMode;
  query: string;
  hasQuery: boolean;
  onOpenShortcuts: () => void;
}): { contextualRows: PaletteRow[]; commandRows: PaletteRow[] } {
  const { commands, activeMode, query, hasQuery, onOpenShortcuts } = options;
  const sorted = [...commands].sort(
    (a, b) =>
      getScopePriority(a.scope ?? 'global', activeMode) -
      getScopePriority(b.scope ?? 'global', activeMode),
  );
  const contextual: PaletteRow[] = [];
  const general: PaletteRow[] = [
    {
      id: 'builtin:shortcuts',
      key: 'builtin:shortcuts',
      kind: 'action',
      group: '导航与动作',
      label: '查看键盘快捷键清单',
      hint: '⌘/',
      keywords: 'shortcuts keyboard 快捷键 键位',
      keepOpen: true,
      run: onOpenShortcuts,
    },
  ];
  for (const c of sorted) {
    const scope = c.scope ?? 'global';
    const isContextual = scope === activeMode || scope === 'capture';
    const row: PaletteRow = {
      id: `cmd:${c.id}`,
      key: `cmd:${c.id}`,
      kind: 'action',
      isContextual,
      group: isContextual ? '当前上下文与快捷动作' : '导航与动作',
      label: c.label,
      hint: c.hint,
      keywords: c.keywords,
      transfersFocus: c.transfersFocus,
      run: c.run,
    };
    if (isContextual) contextual.push(row);
    else general.push(row);
  }
  if (!hasQuery) return { contextualRows: contextual, commandRows: general };
  return {
    contextualRows: rankPaletteItems(query, contextual),
    commandRows: rankPaletteItems(query, general),
  };
}

export function buildRecentPaletteRows(options: {
  recentVisits: readonly RecentVisitItem[];
  query: string;
  needle: string;
  hasQuery: boolean;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
}): PaletteRow[] {
  const { recentVisits, query, needle, hasQuery, onOpenTopic, onOpenNote } = options;
  if (recentVisits.length === 0) return [];
  const base: PaletteRow[] = recentVisits.slice(0, 8).map((item, idx) => {
    const daily = item.kind === 'note' && isDailyNoteLike(item.title);
    return {
      id: `recent:${item.kind}:${item.id}`,
      key: `recent:${item.kind}:${item.id}`,
      kind: daily ? 'daily' : 'recent',
      recencyRank: idx,
      group: '最近访问',
      label: item.title,
      badge: daily ? '日记' : item.kind === 'topic' ? '文档' : '笔记',
      tone: item.kind,
      hint: '最近',
      keywords: daily ? 'daily journal 日记' : undefined,
      needle: hasQuery ? needle : undefined,
      transfersFocus: true,
      run: () => (item.kind === 'topic' ? onOpenTopic(item.id) : onOpenNote(item.id)),
    };
  });
  if (!hasQuery) return base.slice(0, 6);
  return rankPaletteItems(query, base, 6);
}

export function buildContentPaletteRows(options: {
  hasQuery: boolean;
  query: string;
  needle: string;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  results: SearchResults | null;
  recentRows: readonly PaletteRow[];
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenCard: (cardId: string) => void;
}): PaletteRow[] {
  const {
    hasQuery,
    query,
    needle,
    topics,
    notes,
    cards,
    results,
    recentRows,
    onOpenTopic,
    onOpenNote,
    onOpenCard,
  } = options;
  if (!hasQuery) return [];
  const byKey = new Map<string, PaletteRow>();
  const recentEntityKeys = new Set(
    recentRows.map((r) => `${r.tone === 'topic' ? 't' : 'n'}:${r.key.split(':').slice(2).join(':')}`),
  );

  const putRow = (row: PaletteRow) => {
    if (recentEntityKeys.has(row.key)) return;
    const existing = byKey.get(row.key);
    if (!existing || (!existing.snippet && row.snippet)) {
      byKey.set(row.key, row);
    }
  };

  for (const t of topics) {
    if (t.is_folder) continue;
    putRow({
      id: `t:${t.id}`,
      key: `t:${t.id}`,
      kind: 'document',
      group: '内容命中',
      label: t.title,
      badge: '主题',
      tone: 'topic',
      needle,
      transfersFocus: true,
      run: () => onOpenTopic(t.id),
    });
  }

  for (const n of notes) {
    const tagList = n.tags ? n.tags.split(/[\s,]+/).filter(Boolean) : [];
    const daily = isDailyNoteLike(n.title, tagList);
    putRow({
      id: `n:${n.id}`,
      key: `n:${n.id}`,
      kind: daily ? 'daily' : 'note',
      group: '内容命中',
      label: n.title,
      badge: daily ? '日记' : '笔记',
      tone: 'note',
      keywords: daily ? `daily journal 日记 ${n.tags}` : n.tags,
      snippet: cleanSnippetMarkdown(n.body.slice(0, 140)),
      needle,
      transfersFocus: true,
      run: () => onOpenNote(n.id),
    });
  }

  for (const c of cards) {
    const cloze = isClozeCardLike(c.front, c.kind);
    const cleanLabel = cleanSnippetMarkdown(c.front) ?? c.front;
    putRow({
      id: `c:${c.id}`,
      key: `c:${c.id}`,
      kind: cloze ? 'cloze' : 'note',
      group: '内容命中',
      label: cleanLabel.slice(0, 96),
      badge: cloze ? '挖空' : '卡片',
      tone: 'card',
      keywords: cloze ? 'cloze card 挖空 闪卡' : 'card 卡片',
      snippet: cleanSnippetMarkdown(c.back.slice(0, 120)),
      needle,
      transfersFocus: true,
      run: () => onOpenCard(c.id),
    });
  }

  if (results) {
    for (const hit of results.topics) {
      putRow({
        id: `t:${hit.id}`,
        key: `t:${hit.id}`,
        kind: 'document',
        group: '内容命中',
        label: hit.title,
        badge: '主题',
        tone: 'topic',
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        transfersFocus: true,
        run: () => onOpenTopic(hit.id),
      });
    }
    for (const hit of results.notes) {
      const daily = isDailyNoteLike(hit.title);
      putRow({
        id: `n:${hit.id}`,
        key: `n:${hit.id}`,
        kind: daily ? 'daily' : 'note',
        group: '内容命中',
        label: hit.title,
        badge: daily ? '日记' : '笔记',
        tone: 'note',
        keywords: daily ? 'daily journal 日记' : undefined,
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        transfersFocus: true,
        run: () => onOpenNote(hit.id),
      });
    }
    for (const hit of results.cards) {
      const cloze = isClozeCardLike(hit.title) || isClozeCardLike(hit.snippet ?? '');
      const kind: PaletteItemKind = cloze ? 'cloze' : 'note';
      putRow({
        id: `c:${hit.id}`,
        key: `c:${hit.id}`,
        kind,
        group: '内容命中',
        label: cleanSnippetMarkdown(hit.title) ?? hit.title,
        badge: cloze ? '挖空' : '卡片',
        tone: 'card',
        keywords: cloze ? 'cloze card 挖空 闪卡' : 'card 卡片',
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        transfersFocus: true,
        run: () => onOpenCard(hit.id),
      });
    }
  }

  return rankPaletteItems(query, Array.from(byKey.values()), 18);
}
