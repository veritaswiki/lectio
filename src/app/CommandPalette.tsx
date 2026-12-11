import { Command } from 'cmdk';
import { Keyboard, Search } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AtomicNote, Card, SearchResults, Topic } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import type { RecentVisitItem } from '../lib/moduleEnhancements.ts';
import { stepPaletteSelection } from '../ui/commandPaletteScoring.ts';
import {
  captureFocusTarget,
  cycleFocusInContainer,
  enforceFocusWithinContainer,
  restoreFocusTarget,
  type FocusableElementLike,
} from '../ui/focusRestore.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import {
  buildCommandPaletteActionRows,
  buildContentPaletteRows,
  buildRecentPaletteRows,
  type PaletteCommand,
  type PaletteCommandScope,
  type PaletteRow,
  type PaletteTab,
} from './commandPaletteModel.ts';
import { filterShortcutGroups } from './shortcuts.ts';
import type { WorkspaceMode } from './useStore.ts';

export type { PaletteCommand, PaletteCommandScope, PaletteTab };

export interface CommandPaletteProps {
  open: boolean;
  initialTab?: PaletteTab;
  activeMode?: WorkspaceMode;
  onClose: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  commands: PaletteCommand[];
  recentVisits?: readonly RecentVisitItem[];
  topics?: readonly Topic[];
  notes?: readonly AtomicNote[];
  cards?: readonly Card[];
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenCard: (cardId: string) => void;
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
  topics = [],
  notes = [],
  cards = [],
  onOpenTopic,
  onOpenNote,
  onOpenCard,
}: CommandPaletteProps) {
  const [activeTab, setActiveTab] = useState<PaletteTab>(initialTab);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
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
      setSelectedKey(null);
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
      inputRef.current?.focus({ preventScroll: true });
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

  const handleOpenShortcuts = useCallback(() => {
    setActiveTab('shortcuts');
    setQuery('');
  }, []);

  const { contextualRows, commandRows } = useMemo(
    () =>
      buildCommandPaletteActionRows({
        commands,
        activeMode,
        query,
        hasQuery,
        onOpenShortcuts: handleOpenShortcuts,
      }),
    [activeMode, commands, handleOpenShortcuts, hasQuery, query],
  );

  const recentRows = useMemo(
    () =>
      buildRecentPaletteRows({
        recentVisits,
        query,
        needle,
        hasQuery,
        onOpenTopic,
        onOpenNote,
      }),
    [hasQuery, needle, onOpenNote, onOpenTopic, query, recentVisits],
  );

  const contentRows = useMemo(
    () =>
      buildContentPaletteRows({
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
      }),
    [cards, hasQuery, needle, notes, onOpenCard, onOpenNote, onOpenTopic, query, recentRows, results, topics],
  );

  const flatRows = useMemo<PaletteRow[]>(
    () => [...recentRows, ...contentRows, ...contextualRows, ...commandRows],
    [commandRows, contentRows, contextualRows, recentRows],
  );
  const flatRowKeys = useMemo(() => flatRows.map((r) => r.key), [flatRows]);
  const rowByKey = useMemo(() => new Map(flatRows.map((r) => [r.key, r])), [flatRows]);

  useEffect(() => {
    if (!open || activeTab !== 'commands') return;
    setSelectedKey((prev) => {
      if (prev && rowByKey.has(prev) && !hasQuery) return prev;
      return flatRowKeys[0] ?? null;
    });
  }, [activeTab, flatRowKeys, hasQuery, needle, open, rowByKey]);

  const shortcutGroups = useMemo(() => filterShortcutGroups(query), [query]);

  const titleId = useId();
  const { mounted, state } = usePresence(open, DURATION_MS.exit);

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isPaletteToggle =
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        (e.code === 'KeyK' || e.code === 'Slash' || e.key === '/');
      if (isPaletteToggle) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        e.preventDefault();
        e.stopPropagation();
        cycleFocusInContainer(dialogRef.current, document.activeElement, e.shiftKey);
        return;
      }
      if (activeTab === 'commands' && !e.isComposing) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          setSelectedKey((cur) => stepPaletteSelection(cur, flatRowKeys, 'next'));
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          setSelectedKey((cur) => stepPaletteSelection(cur, flatRowKeys, 'prev'));
          return;
        }
        if (e.key === 'Home' && e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedKey((cur) => stepPaletteSelection(cur, flatRowKeys, 'first'));
          return;
        }
        if (e.key === 'End' && e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedKey((cur) => stepPaletteSelection(cur, flatRowKeys, 'last'));
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
          const activeRow =
            (selectedKey ? rowByKey.get(selectedKey) : undefined) ?? flatRows[0];
          if (activeRow) {
            e.preventDefault();
            e.stopPropagation();
            execRow(activeRow);
            return;
          }
        }
      }

      if (dialogRef.current && !dialogRef.current.contains(e.target as Node | null)) {
        e.preventDefault();
        e.stopPropagation();
        enforceFocusWithinContainer(dialogRef.current, document.activeElement, inputRef.current);
      } else {
        e.stopPropagation();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      enforceFocusWithinContainer(dialogRef.current, e.target, inputRef.current);
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [activeTab, execRow, flatRowKeys, flatRows, onClose, open, rowByKey, selectedKey]);

  void onNavigate;

  if (!mounted || typeof document === 'undefined') return null;

  const renderGroupRows = (rows: readonly PaletteRow[], withSnippet: boolean) =>
    rows.map((row) => (
      <Command.Item
        key={row.key}
        value={row.key}
        className="palette-item"
        data-selected={selectedKey === row.key ? 'true' : undefined}
        onSelect={() => execRow(row)}
      >
        {row.badge && (
          <span className={`palette-kind tone-${row.tone ?? 'topic'}`}>{row.badge}</span>
        )}
        <span className="palette-item-main">
          <span className="palette-item-title">
            <HighlightMatch text={row.label} needle={hasQuery ? (row.needle ?? needle) : undefined} />
          </span>
          {withSnippet && row.snippet && (
            <span className="palette-item-snip">
              <HighlightMatch text={row.snippet} needle={row.needle} />
            </span>
          )}
        </span>
        {!withSnippet && row.hint && <span className="palette-item-hint mono">{row.hint}</span>}
      </Command.Item>
    ));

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
              value={selectedKey ?? undefined}
              onValueChange={setSelectedKey}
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
                  placeholder="检索主题、日记、挖空卡片，或输入首字母缩写与命令…"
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
                    {renderGroupRows(recentRows, false)}
                  </Command.Group>
                )}

                {contentRows.length > 0 && (
                  <Command.Group heading="内容命中" className="palette-group-wrap">
                    {renderGroupRows(contentRows, true)}
                  </Command.Group>
                )}

                {contextualRows.length > 0 && (
                  <Command.Group heading="当前上下文与快捷动作" className="palette-group-wrap">
                    {renderGroupRows(contextualRows, false)}
                  </Command.Group>
                )}

                {commandRows.length > 0 && (
                  <Command.Group heading="导航与动作" className="palette-group-wrap">
                    {renderGroupRows(commandRows, false)}
                  </Command.Group>
                )}

                {!searching && flatRows.length === 0 && (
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
