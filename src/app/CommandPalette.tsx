import { Command } from 'cmdk';
import { Keyboard, Search } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SearchResults } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import type { RecentVisitItem } from '../lib/moduleEnhancements.ts';
import {
  captureFocusTarget,
  cycleFocusInContainer,
  restoreFocusTarget,
  type FocusableElementLike,
} from '../ui/focusRestore.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import { filterShortcutGroups } from './shortcuts.ts';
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

export interface CommandPaletteProps {
  open: boolean;
  initialTab?: PaletteTab;
  activeMode?: WorkspaceMode;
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
  group: '最近访问' | '内容命中' | '当前上下文与快捷动作' | '导航与动作';
  label: string;
  badge?: string;
  tone?: 'topic' | 'note' | 'card';
  snippet?: string;
  hint?: string;
  keywords?: string;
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
  activeMode = 'read',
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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevFocusRef = useRef<FocusableElementLike | null>(null);
  const focusTransferredRef = useRef(false);
  const wasOpenRef = useRef(false);
  const restoreRafRef = useRef<number | null>(null);

  const needle = query.trim().toLowerCase();
  const hasQuery = needle.length >= 1;

  const scheduleFocusRestore = useCallback(() => {
    if (restoreRafRef.current !== null) {
      window.cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = null;
    }
    const saved = prevFocusRef.current;
    const transferred = focusTransferredRef.current;
    const container = dialogRef.current;
    prevFocusRef.current = null;
    focusTransferredRef.current = false;

    restoreRafRef.current = window.requestAnimationFrame(() => {
      restoreRafRef.current = null;
      if (transferred) {
        if (document.activeElement === document.body || document.activeElement === document.documentElement) {
          restoreFocusTarget(null, { container, force: false });
        }
        return;
      }
      restoreFocusTarget(saved, { container, force: false });
    });
  }, []);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!wasOpen && open) {
      if (restoreRafRef.current !== null) {
        window.cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = null;
      }
      prevFocusRef.current = captureFocusTarget();
      focusTransferredRef.current = false;
      setActiveTab(initialTab);
      setQuery('');
      setResults(null);
      setSearching(false);
    } else if (wasOpen && !open) {
      scheduleFocusRestore();
    }
  }, [open, initialTab, scheduleFocusRestore]);

  useEffect(() => {
    return () => {
      if (restoreRafRef.current !== null) {
        window.cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = null;
      }
    };
  }, []);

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

  const { contextualRows, commandRows } = useMemo(() => {
    const sorted = [...commands].sort(
      (a, b) =>
        getScopePriority(a.scope ?? 'global', activeMode) -
        getScopePriority(b.scope ?? 'global', activeMode),
    );
    const contextual: PaletteRow[] = [];
    const general: PaletteRow[] = [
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
    ];
    for (const c of sorted) {
      const scope = c.scope ?? 'global';
      const isContextual = scope === activeMode || scope === 'capture';
      const row: PaletteRow = {
        key: `cmd:${c.id}`,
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
    const matches = (r: PaletteRow) =>
      r.label.toLowerCase().includes(needle) ||
      (r.hint ?? '').toLowerCase().includes(needle) ||
      (r.keywords ?? '').toLowerCase().includes(needle);
    if (!hasQuery) return { contextualRows: contextual, commandRows: general };
    return {
      contextualRows: contextual.filter(matches),
      commandRows: general.filter(matches),
    };
  }, [activeMode, commands, hasQuery, needle]);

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
        transfersFocus: true,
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
        transfersFocus: true,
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
        transfersFocus: true,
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
      transfersFocus: true,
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
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        if (cycleFocusInContainer(dialogRef.current, document.activeElement, e.shiftKey)) {
          e.preventDefault();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const execRow = useCallback(
    (row: PaletteRow) => {
      if (row.transfersFocus) {
        focusTransferredRef.current = true;
      }
      if (!row.keepOpen) onClose();
      void row.run();
    },
    [onClose],
  );

  void onNavigate;

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <div className="scrim" data-state={state} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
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

                {contextualRows.length > 0 && (
                  <Command.Group heading="当前上下文与快捷动作" className="palette-group-wrap">
                    {contextualRows.map((row) => (
                      <Command.Item
                        key={row.key}
                        value={row.key}
                        className="palette-item"
                        onSelect={() => execRow(row)}
                      >
                        <span className="palette-item-main">
                          <span className="palette-item-title">
                            <HighlightMatch text={row.label} needle={hasQuery ? needle : undefined} />
                          </span>
                        </span>
                        {row.hint && <span className="palette-item-hint mono">{row.hint}</span>}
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
                          <span className="palette-item-title">
                            <HighlightMatch text={row.label} needle={hasQuery ? needle : undefined} />
                          </span>
                        </span>
                        {row.hint && <span className="palette-item-hint mono">{row.hint}</span>}
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {!searching && contentRows.length === 0 && contextualRows.length === 0 && commandRows.length === 0 && (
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
