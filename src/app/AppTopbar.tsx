import {
  Check,
  ChevronDown,
  Library,
  LogIn,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { usePinboard } from '../features/pinboard/PinboardContext.tsx';
import { GOLDEN_PATH_COPY, toggleUiLocale, useUiLocale } from '../lib/i18n.ts';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { AnimatedIconSwap } from '../ui/motion.ts';
import { MODULE_BY_ID } from './moduleRegistry.ts';
import type { OpenDocTab, WorkspaceMode } from './useStore.ts';

const PRIMARY_STAGE_IDS: readonly WorkspaceMode[] = ['today', 'read', 'memory'];
const SECONDARY_STAGE_IDS: readonly WorkspaceMode[] = ['daily', 'whiteboard', 'lexicon'];

export interface AppTopbarProps {
  mode: WorkspaceMode;
  drawerOpen: boolean;
  showDrawerToggle: boolean;
  dueCount: number;
  calmBadgeCount?: number;
  goalMet?: boolean;
  showDocTabs: boolean;
  openDocs: OpenDocTab[];
  activeTopicId: string | null;
  topicTitleById: Map<string, string>;
  isDarkTheme: boolean;
  onModeChange: (mode: WorkspaceMode) => void;
  onPrefetchMode: (mode: WorkspaceMode) => void;
  onToggleDrawer: () => void;
  onPrefetchLibrary: () => void;
  onOpenTopic: (topicId: string, title?: string) => void;
  onCloseDocTab: (topicId: string) => void;
  onReorderDocTabs: (fromId: string, toId: string) => void;
  onPrefetchPalette: () => void;
  onOpenPalette: () => void;
  onToggleTheme: () => void;
  onPrefetchSystem: () => void;
  onPrefetchCapture: () => void;
  onOpenCapture: () => void;
  showGuestAuthAction?: boolean;
  onOpenAuth?: () => void;
}

export function AppTopbar({
  mode,
  drawerOpen,
  showDrawerToggle,
  dueCount,
  calmBadgeCount,
  goalMet = false,
  showDocTabs,
  openDocs,
  activeTopicId,
  topicTitleById,
  isDarkTheme,
  onModeChange,
  onPrefetchMode,
  onToggleDrawer,
  onPrefetchLibrary,
  onOpenTopic,
  onCloseDocTab,
  onReorderDocTabs,
  onPrefetchPalette,
  onOpenPalette,
  onToggleTheme,
  onPrefetchSystem,
  onPrefetchCapture,
  onOpenCapture,
  showGuestAuthAction = false,
  onOpenAuth,
}: AppTopbarProps) {
  const locale = useUiLocale();
  const stageCopy = GOLDEN_PATH_COPY[locale].stages;
  const topbarCopy = GOLDEN_PATH_COPY[locale].topbar;
  const pinboard = usePinboard();
  const pinCount = pinboard?.state.items.length ?? 0;
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [overTabId, setOverTabId] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!moreWrapRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const effectiveCalmCount = calmBadgeCount ?? dueCount;
  const isSecondaryActive = SECONDARY_STAGE_IDS.includes(mode);

  const handleTabDragStart = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    setDragTabId(topicId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', topicId);
  };

  const handleTabDragOver = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    if (!dragTabId || dragTabId === topicId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverTabId(topicId);
  };

  const handleTabDrop = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (dragTabId && dragTabId !== topicId) {
      onReorderDocTabs(dragTabId, topicId);
    }
    setDragTabId(null);
    setOverTabId(null);
  };

  return (
    <header className={`topbar${mode === 'read' || mode === 'memory' ? ' is-quiet-mode' : ''}`}>
      <div className="topbar-left">
        {showDrawerToggle && (
          <button
            type="button"
            className={`topbar-drawer-btn${drawerOpen ? ' is-on' : ''}`}
            title={topbarCopy.libraryTitle}
            aria-label={topbarCopy.libraryAria}
            aria-expanded={drawerOpen}
            onMouseEnter={onPrefetchLibrary}
            onFocus={onPrefetchLibrary}
            onClick={onToggleDrawer}
          >
            <Library size={15} strokeWidth={1.75} />
            <span>{topbarCopy.library}</span>
          </button>
        )}

        <button
          type="button"
          className={`topbar-brand serif${mode !== 'read' && mode !== 'today' && mode !== 'system' ? ' is-secondary-mobile' : ''}`}
          title={topbarCopy.brandTitle}
          onClick={() => onModeChange('today')}
        >
          Lectio
        </button>

        {mode === 'system' && (
          <>
            <span className="topbar-sep" aria-hidden="true" />
            <span className="topbar-crumb" title={stageCopy[mode]}>
              {stageCopy[mode]}
            </span>
          </>
        )}

        {showDocTabs && mode === 'read' && openDocs.length > 0 && (
          <div className="doc-tabs" role="tablist" aria-label="已打开文档">
            {openDocs.map((doc) => {
              const active = doc.topicId === activeTopicId;
              const liveTitle = topicTitleById.get(doc.topicId) ?? doc.title;
              const isDragOver = overTabId === doc.topicId && dragTabId !== doc.topicId;
              return (
                <div
                  key={doc.topicId}
                  draggable
                  onDragStart={handleTabDragStart(doc.topicId)}
                  onDragOver={handleTabDragOver(doc.topicId)}
                  onDragLeave={() => setOverTabId((cur) => (cur === doc.topicId ? null : cur))}
                  onDrop={handleTabDrop(doc.topicId)}
                  onDragEnd={() => {
                    setDragTabId(null);
                    setOverTabId(null);
                  }}
                  className={`doc-tab${active ? ' is-active' : ''}${isDragOver ? ' is-drag-over' : ''}`}
                  title="点击切换文档 · 拖拽调整标签顺序"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="doc-tab-btn"
                    onClick={() => onOpenTopic(doc.topicId, liveTitle)}
                  >
                    {liveTitle}
                  </button>
                  <button
                    type="button"
                    className="doc-tab-close"
                    aria-label={`关闭 ${liveTitle}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseDocTab(doc.topicId);
                    }}
                  >
                    <X size={11} strokeWidth={1.75} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <nav className="topbar-nav" aria-label={topbarCopy.navAria}>
        {PRIMARY_STAGE_IDS.map((stageId) => {
          const spec = MODULE_BY_ID[stageId];
          const active = mode === stageId;
          const label = stageCopy[stageId];
          return (
            <button
              key={stageId}
              type="button"
              data-stage-id={stageId}
              className={`topbar-nav-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={`${label} (${spec.chordLabel})`}
              onMouseEnter={() => onPrefetchMode(stageId)}
              onFocus={() => onPrefetchMode(stageId)}
              onClick={() => onModeChange(stageId)}
            >
              <span>{label}</span>
              {stageId === 'memory' && goalMet ? (
                <span className="topbar-nav-dot is-complete" aria-hidden="true">
                  <Check size={10} strokeWidth={2.2} />
                </span>
              ) : stageId === 'memory' && effectiveCalmCount > 0 ? (
                <span className="topbar-nav-cnt num">{fmtCompactCount(effectiveCalmCount)}</span>
              ) : null}
            </button>
          );
        })}

        <div ref={moreWrapRef} className="topbar-more-wrap">
          <button
            type="button"
            data-topbar-more="true"
            className={`topbar-nav-item topbar-more-btn${isSecondaryActive || moreOpen ? ' is-active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-label={topbarCopy.moreAria}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <span>{isSecondaryActive ? stageCopy[mode] : topbarCopy.moreLabel}</span>
            <ChevronDown size={12} strokeWidth={1.75} />
          </button>

          <div className="topbar-more-menu" role="menu" aria-label={topbarCopy.moreAria} hidden={!moreOpen}>
            {SECONDARY_STAGE_IDS.map((stageId) => {
              const spec = MODULE_BY_ID[stageId];
              const Icon = spec.Icon;
              const active = mode === stageId;
              return (
                <button
                  key={stageId}
                  type="button"
                  role="menuitem"
                  data-stage-id={stageId}
                  className={active ? 'is-active' : undefined}
                  onMouseEnter={() => onPrefetchMode(stageId)}
                  onFocus={() => onPrefetchMode(stageId)}
                  onClick={() => {
                    setMoreOpen(false);
                    onModeChange(stageId);
                  }}
                >
                  <span className="topbar-more-item-label">
                    <Icon size={13} strokeWidth={1.75} />
                    <span>{stageCopy[stageId]}</span>
                  </span>
                  <kbd className="topbar-kbd">{spec.chordLabel}</kbd>
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      <div className="topbar-right">
        <button
          type="button"
          className={`topbar-search-btn${mode === 'system' ? ' is-hide-mobile' : ''}`}
          title={topbarCopy.searchTitle}
          aria-label={topbarCopy.searchAria}
          onMouseEnter={onPrefetchPalette}
          onFocus={onPrefetchPalette}
          onClick={onOpenPalette}
        >
          <Search size={14} strokeWidth={1.75} />
          <span className="topbar-search-label">{topbarCopy.search}</span>
          <kbd className="topbar-kbd">⌘K</kbd>
        </button>

        {pinboard?.enabled && (
          <button
            type="button"
            className={`icon-btn topbar-quiet-btn pin-topbar-btn${pinCount > 0 ? ' is-on' : ''}`}
            data-pin-topbar-trigger="true"
            title={pinCount > 0 ? `已置顶 ${pinCount} 项 · 点击置顶今日日记` : '置顶今日日记（Quick-Look Pin）'}
            aria-label={pinCount > 0 ? `已置顶 ${pinCount} 张卡片，点击打开今日日记` : '置顶今日日记'}
            onClick={() => {
              if (pinboard.state.mode === 'collapsed_mobile' && pinCount > 0) {
                pinboard.setMobileSheetOpen(!pinboard.state.mobileSheetOpen);
              } else {
                void pinboard.pinDailyNote();
              }
            }}
          >
            <Pin size={14} strokeWidth={1.75} />
            {pinCount > 0 && <span className="pin-topbar-count num">{pinCount}</span>}
          </button>
        )}

        <button
          type="button"
          className="icon-btn topbar-quiet-btn topbar-locale-btn"
          data-locale-toggle="true"
          title={topbarCopy.localeToggleTitle}
          aria-label={topbarCopy.localeToggleTitle}
          onClick={() => toggleUiLocale()}
        >
          <span>{topbarCopy.localeToggleLabel}</span>
        </button>

        <button
          type="button"
          className="icon-btn topbar-quiet-btn"
          data-theme-toggle="true"
          title={isDarkTheme ? topbarCopy.themeToLight : topbarCopy.themeToDark}
          aria-label={topbarCopy.themeAria}
          onClick={onToggleTheme}
        >
          <AnimatedIconSwap iconKey={isDarkTheme ? 'sun' : 'moon'}>
            {isDarkTheme ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
          </AnimatedIconSwap>
        </button>

        <button
          type="button"
          className={`icon-btn topbar-quiet-btn${mode === 'system' ? ' is-on' : ''}`}
          title={topbarCopy.settingsTitle}
          aria-label={topbarCopy.settingsAria}
          onMouseEnter={onPrefetchSystem}
          onFocus={onPrefetchSystem}
          onClick={() => onModeChange(mode === 'system' ? 'read' : 'system')}
        >
          <Settings size={15} strokeWidth={1.75} />
        </button>

        {showGuestAuthAction && onOpenAuth && (
          <button
            type="button"
            className="btn topbar-drawer-btn"
            data-guest-auth-trigger="true"
            title={topbarCopy.signInTitle}
            aria-label={topbarCopy.signInAria}
            onClick={onOpenAuth}
          >
            <LogIn size={14} strokeWidth={1.75} />
            <span>{topbarCopy.signInSync}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-capture"
          title={topbarCopy.captureTitle}
          onMouseEnter={onPrefetchCapture}
          onFocus={onPrefetchCapture}
          onClick={onOpenCapture}
        >
          <Plus size={14} strokeWidth={1.75} />
          <span>{topbarCopy.capture}</span>
        </button>
      </div>
    </header>
  );
}
