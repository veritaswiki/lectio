import { Command } from 'cmdk';
import { Keyboard, Search } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SearchResults } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import type { RecentVisitItem } from '../lib/moduleEnhancements.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import { WORKSPACE_MODULES } from './moduleRegistry.ts';
import { filterShortcutGroups } from './shortcuts.ts';
import type { WorkspaceMode } from './useStore.ts';

export type PaletteTab = 'commands' | 'shortcuts';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void | Promise<void>;
}

export interface CommandPaletteProps {
  open: boolean;
  initialTab?: PaletteTab;
  onClose: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  commands: PaletteCommand[];
  recentVisits?: readonly RecentVisitItem[];
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenCard: (cardId: string) => void;
}

interface PaletteRow {
  key: string;
  group: '最近访问' | '内容命中' | '导航与动作';
  label: string;
  badge?: string;
  tone?: 'topic' | 'note' | 'card';
  snippet?: string;
  hint?: string;
  keywords?: string;
  needle?: string;
  keepOpen?: boolean;
  run: () => void | Promise<void>;
}

const MODE_KEYWORDS: Record<WorkspaceMode, string> = {
  today: 'today home flow start 今日 心流 首页 目标',
  read: 'read reading 精读 阅读 文档 正文',
  daily: 'daily journal outliner 日记 大纲 块编辑 缩放 模板',
  whiteboard: 'whiteboard board canvas 白板 空间 画布 卡片',
  memory: 'memory review 复习 记忆 闪卡 卡片',
  lexicon: 'lexicon vocab 词库 生词 词汇',
  system: 'system settings 设置 偏好 引擎 同步 外观',
};

const MODES = WORKSPACE_MODULES.map((m) => ({
  mode: m.id,
  label: `前往 ${m.label}`,
  hint: m.chordLabel,
  keywords: MODE_KEYWORDS[m.id],
}));

function cleanSnippetMarkdown(raw?: string): string | undefined {
  if (!raw) return raw;
  return raw
    .replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, '$1')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/\[\[|\]\]/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|\s)[-*+]\s+/g, ' ')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function HighlightMatch({ text, needle }: { text: string; needle?: string }) {
  if (!needle) return <>{text}</>;
  const hay = text.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let at = hay.indexOf(needle);
  while (at >= 0) {
    if (at > from) out.push(text.slice(from, at));
    out.push(
      <mark key={`${at}-${from}`} className="palette-hit">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
    at = hay.indexOf(needle, from);
  }
  if (from < text.length) out.push(text.slice(from));
  return <>{out}</>;
}

export function CommandPalette({
  open,
  initialTab = 'commands',
  onClose,
  onNavigate,
  commands,
  recentVisits = [],
  onOpenTopic,
  onOpenNote,
  onOpenCard,
}: CommandPaletteProps) {
  const [activeTab, setActiveTab] = useState<PaletteTab>(initialTab);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const needle = query.trim().toLowerCase();
  const hasQuery = needle.length >= 1;

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setQuery('');
    setResults(null);
    setSearching(false);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, activeTab]);

  useEffect(() => {
    if (!open || activeTab !== 'commands' || !hasQuery) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .searchWorkspace(needle, { signal: controller.signal })
        .then((res) => {
          if (!controller.signal.aborted) setResults(res);
        })
        .catch(() => {
          if (!controller.signal.aborted) setResults(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 160);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, activeTab, hasQuery, needle]);

  const commandRows = useMemo<PaletteRow[]>(() => {
    const all: PaletteRow[] = [
      {
        key: 'builtin:shortcuts',
        group: '导航与动作',
        label: '查看键盘快捷键清单',
        hint: '⌘/',
        keywords: 'shortcuts keyboard 快捷键 键位',
        keepOpen: true,
        run: () => {
          setActiveTab('shortcuts');
          setQuery('');
        },
      },
      ...MODES.map<PaletteRow>((m) => ({
        key: `mode:${m.mode}`,
        group: '导航与动作',
        label: m.label,
        hint: m.hint,
        keywords: m.keywords,
        run: () => onNavigate(m.mode),
      })),
      ...commands.map<PaletteRow>((c) => ({
        key: `cmd:${c.id}`,
        group: '导航与动作',
        label: c.label,
        hint: c.hint,
        keywords: c.keywords,
        run: c.run,
      })),
    ];
    if (!hasQuery) return all;
    return all.filter(
      (r) =>
        r.label.toLowerCase().includes(needle) ||
        (r.hint ?? '').toLowerCase().includes(needle) ||
        (r.keywords ?? '').toLowerCase().includes(needle),
    );
  }, [commands, hasQuery, needle, onNavigate]);

  const contentRows = useMemo<PaletteRow[]>(() => {
    if (!hasQuery || !results) return [];
    const list: PaletteRow[] = [];
    for (const hit of results.topics) {
      list.push({
        key: `t:${hit.id}`,
        group: '内容命中',
        label: hit.title,
        badge: '主题',
        tone: 'topic',
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        run: () => onOpenTopic(hit.id),
      });
    }
    for (const hit of results.notes) {
      list.push({
        key: `n:${hit.id}`,
        group: '内容命中',
        label: hit.title,
        badge: '笔记',
        tone: 'note',
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        run: () => onOpenNote(hit.id),
      });
    }
    for (const hit of results.cards) {
      list.push({
        key: `c:${hit.id}`,
        group: '内容命中',
        label: hit.title,
        badge: '卡片',
        tone: 'card',
        snippet: cleanSnippetMarkdown(hit.snippet),
        needle,
        run: () => onOpenCard(hit.id),
      });
    }
    return list;
  }, [hasQuery, needle, onOpenCard, onOpenNote, onOpenTopic, results]);

  const recentRows = useMemo<PaletteRow[]>(() => {
    if (hasQuery || recentVisits.length === 0) return [];
    return recentVisits.slice(0, 6).map((item) => ({
      key: `recent:${item.kind}:${item.id}`,
      group: '最近访问',
      label: item.title,
      badge: item.kind === 'topic' ? '文档' : '笔记',
      tone: item.kind,
      hint: '最近',
      run: () => (item.kind === 'topic' ? onOpenTopic(item.id) : onOpenNote(item.id)),
    }));
  }, [hasQuery, onOpenNote, onOpenTopic, recentVisits]);

  const shortcutGroups = useMemo(() => filterShortcutGroups(query), [query]);

  const titleId = useId();
  const { mounted, state } = usePresence(open, DURATION_MS.exit);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const execRow = (row: PaletteRow) => {
    if (!row.keepOpen) onClose();
    void row.run();
  };

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <div className="scrim" data-state={state} aria-hidden="true" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-state={state}
        className="palette-dialog"
      >
        <h2 id={titleId} className="sr-only">
          全局命令、全文检索与键盘快捷键清单
        </h2>
        <div className="dialog-motion-frame is-palette" data-state={state}>
          <div className="palette-mode-bar">
            <UiSegmentedControl<PaletteTab>
              value={activeTab}
              onValueChange={(next) => {
                setActiveTab(next);
                setQuery('');
              }}
              size="sm"
              aria-label="命令面板模式切换"
              options={[
                {
                  value: 'commands',
                  label: (
                    <>
                      <Search size={12} strokeWidth={1.75} />
                      <span>命令与检索</span>
                    </>
                  ),
                },
                {
                  value: 'shortcuts',
                  label: (
                    <>
                      <Keyboard size={12} strokeWidth={1.75} />
                      <span>键盘快捷键清单</span>
                    </>
                  ),
                },
              ]}
            />
            <span className="palette-mode-hint num">
              {activeTab === 'commands'
                ? '⌘/ 切至快捷键'
                : `共 ${shortcutGroups.reduce((acc, g) => acc + g.items.length, 0)} 项`}
            </span>
          </div>

          {activeTab === 'commands' ? (
            <Command
              className="palette"
              shouldFilter={false}
              loop
              label="全局命令与全文检索"
            >
              <div className="palette-input-row">
                <Search
                  size={16}
                  strokeWidth={1.75}
                  className="palette-search-icon"
                  aria-hidden="true"
                />
                <Command.Input
                  ref={inputRef}
                  className="palette-input"
                  value={query}
                  onValueChange={setQuery}
                  placeholder="检索主题、笔记、卡片，或输入命令…"
                  aria-label="全局检索与命令"
                  autoFocus
                />
                <kbd className="palette-esc mono">ESC</kbd>
              </div>

              <Command.List className="palette-list">
                {hasQuery && searching && contentRows.length === 0 && (
                  <div className="palette-group">正在搜索全文…</div>
                )}

                {recentRows.length > 0 && (
                  <Command.Group heading="最近访问" className="palette-group-wrap">
                    {recentRows.map((row) => (
                      <Command.Item
                        key={row.key}
                        value={row.key}
                        className="palette-item"
                        onSelect={() => execRow(row)}
                      >
                        {row.badge && (
                          <span className={`palette-kind tone-${row.tone ?? 'topic'}`}>
                            {row.badge}
                          </span>
                        )}
                        <span className="palette-item-main">
                          <span className="palette-item-title">{row.label}</span>
                        </span>
                        {row.hint && <span className="palette-item-hint mono">{row.hint}</span>}
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {contentRows.length > 0 && (
                  <Command.Group heading="内容命中" className="palette-group-wrap">
                    {contentRows.map((row) => (
                      <Command.Item
                        key={row.key}
                        value={row.key}
                        className="palette-item"
                        onSelect={() => execRow(row)}
                      >
                        {row.badge && (
                          <span className={`palette-kind tone-${row.tone ?? 'topic'}`}>
                            {row.badge}
                          </span>
                        )}
                        <span className="palette-item-main">
                          <span className="palette-item-title">
                            <HighlightMatch text={row.label} needle={row.needle} />
                          </span>
                          {row.snippet && (
                            <span className="palette-item-snip">
                              <HighlightMatch text={row.snippet} needle={row.needle} />
                            </span>
                          )}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {commandRows.length > 0 && (
                  <Command.Group heading="导航与动作" className="palette-group-wrap">
                    {commandRows.map((row) => (
                      <Command.Item
                        key={row.key}
                        value={row.key}
                        className="palette-item"
                        onSelect={() => execRow(row)}
                      >
                        <span className="palette-item-main">
                          <span className="palette-item-title">{row.label}</span>
                        </span>
                        {row.hint && <span className="palette-item-hint mono">{row.hint}</span>}
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {!searching && contentRows.length === 0 && commandRows.length === 0 && (
                  <Command.Empty className="palette-empty">
                    未找到相关文档、卡片或命令
                  </Command.Empty>
                )}
              </Command.List>
            </Command>
          ) : (
            <div className="palette palette-shortcuts-panel" role="region" aria-label="键盘快捷键清单">
              <div className="palette-input-row">
                <Keyboard
                  size={16}
                  strokeWidth={1.75}
                  className="palette-search-icon"
                  aria-hidden="true"
                />
                <input
                  ref={inputRef}
                  type="search"
                  className="palette-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选快捷键功能或按键（如 摘录、Space、⌘K）…"
                  aria-label="筛选键盘快捷键"
                  autoFocus
                />
                <kbd className="palette-esc mono">ESC</kbd>
              </div>

              <div className="palette-list palette-shortcuts-list">
                {shortcutGroups.length === 0 ? (
                  <div className="palette-empty">未找到匹配的快捷键</div>
                ) : (
                  shortcutGroups.map((group) => (
                    <section key={group.id} className="palette-group-wrap">
                      <div className="palette-group">{group.title}</div>
                      {group.items.map((item) => (
                        <div key={item.id} className="palette-shortcut-row">
                          <div className="palette-shortcut-copy">
                            <span className="palette-item-title">
                              <HighlightMatch
                                text={item.label}
                                needle={hasQuery ? needle : undefined}
                              />
                            </span>
                            <span className="palette-item-snip">{item.description}</span>
                          </div>
                          <div className="palette-shortcut-keys" aria-label={item.keys.join(' ')}>
                            {item.keys.map((token, idx) =>
                              token === '/' || token === '或' ? (
                                <span key={`${item.id}-sep-${idx}`} className="shortcut-sep">
                                  {token}
                                </span>
                              ) : (
                                <Fragment key={`${item.id}-k-${idx}`}>
                                  <kbd className="shortcut-kbd mono">{token}</kbd>
                                </Fragment>
                              ),
                            )}
                          </div>
                        </div>
                      ))}
                    </section>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
