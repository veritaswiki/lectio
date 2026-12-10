import { Keyboard, Search, X } from 'lucide-react';
import type { RefObject } from 'react';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import type { CoreSystemTab, NavSectionMeta } from './settingsSearchIndex.ts';

export interface SystemNavSidebarProps {
  visibleSections: ReadonlyArray<NavSectionMeta>;
  activeTab: CoreSystemTab;
  isSearching: boolean;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  matchCountByGroup: ReadonlyMap<CoreSystemTab, number>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSelectTab: (tab: CoreSystemTab) => void;
  onOpenShortcutsPalette: () => void;
}

export function SystemNavSidebar(p: SystemNavSidebarProps) {
  const copy = useWorkspaceCopy().settings;
  return (
    <nav className="settings-nav" aria-label={copy.title}>
      <div className="settings-nav-head">
        <h1 className="serif">{copy.title}</h1>
        <p>{copy.subtitle}</p>
      </div>
      <div className="settings-search-wrap">
        <Search size={14} strokeWidth={1.75} className="settings-search-ico" aria-hidden="true" />
        <input
          ref={p.searchInputRef}
          type="search"
          className="settings-search-input"
          value={p.searchQuery}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchPlaceholder}
          onChange={(e) => p.onSearchQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && p.searchQuery.length > 0) {
              e.preventDefault();
              p.onSearchQueryChange('');
            }
          }}
        />
        {p.searchQuery.length > 0 && (
          <button
            type="button"
            className="settings-search-clear"
            aria-label={copy.clearSearch}
            onClick={() => {
              p.onSearchQueryChange('');
              p.searchInputRef.current?.focus();
            }}
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        )}
      </div>
      <div className="settings-nav-list" role="tablist" aria-orientation="vertical">
        {p.visibleSections.map(({ id, label, caption, Icon }) => {
          const active = !p.isSearching && p.activeTab === id;
          const matchCount = p.matchCountByGroup.get(id) ?? 0;
          const dimmed = p.isSearching && matchCount === 0;
          const secCopy = copy.sections[id] ?? { label, caption };
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`settings-nav-item${active ? ' is-active' : ''}${dimmed ? ' is-dimmed' : ''}`}
              onClick={() => {
                if (p.isSearching) p.onSearchQueryChange('');
                p.onSelectTab(id);
              }}
            >
              <Icon size={16} strokeWidth={active ? 1.85 : 1.65} />
              <span className="settings-nav-copy">
                <span className="settings-nav-title-line">
                  <strong>{secCopy.label}</strong>
                  {p.isSearching && matchCount > 0 && <span className="settings-nav-match mono">{matchCount}</span>}
                </span>
                <small>{secCopy.caption}</small>
              </span>
            </button>
          );
        })}
      </div>
      <div className="settings-nav-foot">
        <button type="button" className="settings-shortcut-btn" onClick={p.onOpenShortcutsPalette}>
          <Keyboard size={14} strokeWidth={1.75} />
          <span>{copy.shortcutsBtn}</span>
          <kbd className="mono">⌘/</kbd>
        </button>
      </div>
    </nav>
  );
}
