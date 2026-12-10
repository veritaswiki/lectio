import { Keyboard, RotateCcw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shouldShowHostedAccountUi, shouldShowHostedAdminUi } from '../../../shared/runtimeMode.ts';
import type {
  AuthStatusPayload,
  CustomFontItem,
  HealthStatus,
  ReadFontFamily,
  SyncStatusPayload,
  ThemeMode,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { useBiText, useWorkspaceCopy } from '../../lib/i18n.ts';
import type { LayoutConfig, LayoutPresetId } from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import { useReviewPrefs } from '../../app/useReviewPrefs.ts';
import type {
  MarginTab,
  SystemDataSubTab,
  SystemTab,
  WorkspaceMode,
} from '../../app/workspaceTypes.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { AccountSettingsSection } from './AccountSettingsSection.tsx';
import { AdminConsoleSection } from './AdminConsoleSection.tsx';
import { AppearanceSettingsPanel } from './AppearanceSettingsPanel.tsx';
import { DataWorkspaceSettingsPanel } from './DataWorkspaceSettingsPanel.tsx';
import { EngineMemorySettingsPanel } from './EngineMemorySettingsPanel.tsx';
import { ReadingVocabSettingsPanel } from './ReadingVocabSettingsPanel.tsx';
import {
  type CoreSystemTab,
  getVisibleAccountSections,
  getVisibleSections,
  matchSettingsSearch,
  normalizeSystemTab,
  type SettingsNumericPatch,
} from './settingsSearchIndex.ts';

export interface SystemViewProps {
  snapshot: WorkspaceSnapshot;
  tab?: SystemTab;
  onTabChange?: (next: SystemTab) => void;
  dataSubTab?: SystemDataSubTab;
  onDataSubTabChange?: (next: SystemDataSubTab) => void;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  readFontFamily: ReadFontFamily;
  readFontCustomFamily?: string;
  customFonts?: CustomFontItem[];
  onReadFontFamilyChange: (family: ReadFontFamily, customFamily?: string) => Promise<void>;
  onRefreshCustomFonts?: () => Promise<CustomFontItem[]>;
  layout: LayoutConfig;
  onUpdateLayout: (patch: Partial<LayoutConfig>) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onApplyLayoutPreset: (preset: LayoutPresetId) => void;
  onResetLayout: () => void;
  readingPrefs: ReadingPrefs;
  onUpdateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  onResetReadingPrefs: () => void;
  onOpenShortcutsPalette: () => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenQuickCapture: () => void;
  onImportTextbook?: () => Promise<unknown>;
  onOpenTrash?: () => void;
  canUndo?: boolean;
  lastUndoLabel?: string | null;
  onUndo?: () => Promise<void> | void;
  onRetentionChange?: (value: number) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  onSnapshotReplace: (snap: WorkspaceSnapshot) => void;
  onNavigate: (mode: WorkspaceMode) => void;
  authStatus?: AuthStatusPayload | null;
  onAuthStatusChange?: (status: AuthStatusPayload) => void;
  onLogout?: () => Promise<void>;
  toast: ToastFn;
}

export function SystemView({
  snapshot,
  tab: controlledTab,
  onTabChange,
  dataSubTab,
  theme,
  onThemeChange,
  readFontFamily,
  readFontCustomFamily = '',
  customFonts = [],
  onReadFontFamilyChange,
  onRefreshCustomFonts,
  layout,
  onUpdateLayout,
  onReorderMarginTabs,
  onApplyLayoutPreset,
  onResetLayout,
  readingPrefs,
  onUpdateReadingPrefs,
  onResetReadingPrefs,
  onOpenShortcutsPalette,
  onOpenTopic,
  onOpenNote,
  onOpenQuickCapture,
  onImportTextbook,
  onOpenTrash,
  canUndo,
  lastUndoLabel,
  onUndo,
  onRetentionChange,
  onRefreshSnapshot,
  onSnapshotReplace,
  onNavigate,
  authStatus,
  onAuthStatusChange,
  onLogout,
  toast,
}: SystemViewProps) {
  const copy = useWorkspaceCopy().settings;
  const L = useBiText();
  const authMultiUser = shouldShowHostedAccountUi(authStatus);
  const isOwnerAdmin = shouldShowHostedAdminUi(authStatus);
  const rwkvEnabled = authStatus ? authStatus.capabilities.rwkv_enabled : true;

  const [internalTab, setInternalTab] = useState<CoreSystemTab>(() =>
    normalizeSystemTab(controlledTab, authMultiUser, isOwnerAdmin),
  );
  const activeTab = normalizeSystemTab(controlledTab ?? internalTab, authMultiUser, isOwnerAdmin);

  const setTab = useCallback(
    (next: CoreSystemTab) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatusPayload | null>(null);

  const fetchHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const [h, sync] = await Promise.all([api.getHealth(), api.getSyncStatus()]);
      setHealth(h);
      setSyncStatus(sync);
    } catch (err: unknown) {
      toast(errorMessage(err, '读取运行状态失败'), true);
    } finally {
      setHealthLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const {
    gradeMode,
    streamMixMode,
    cardsPerTopic,
    setGradeMode,
    setStreamMixMode,
    setCardsPerTopic,
  } = useReviewPrefs();

  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<SettingsNumericPatch>({});

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const queueSettingsPatch = useCallback(
    (patch: SettingsNumericPatch) => {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);

      const root = document.documentElement;
      if (patch.read_font_size !== undefined) {
        root.style.setProperty('--read-size', `${patch.read_font_size}px`);
      }
      if (patch.read_leading !== undefined) {
        root.style.setProperty('--read-leading', String(patch.read_leading));
      }
      if (patch.ui_font_scale !== undefined) {
        root.style.setProperty('--ui-scale', String(patch.ui_font_scale));
      }

      saveTimerRef.current = window.setTimeout(async () => {
        const payload = { ...pendingPatchRef.current };
        pendingPatchRef.current = {};
        try {
          await api.updateSettings(payload);
          await onRefreshSnapshot();
        } catch (err: unknown) {
          toast(errorMessage(err, '保存系统设置失败'), true);
        }
      }, 220);
    },
    [onRefreshSnapshot, toast],
  );

  const visibleSections = useMemo(
    () => getVisibleSections(authMultiUser, isOwnerAdmin),
    [authMultiUser, isOwnerAdmin],
  );
  const visibleSectionIds = useMemo(
    () => new Set<CoreSystemTab>(visibleSections.map((s) => s.id)),
    [visibleSections],
  );

  const search = useMemo(
    () => matchSettingsSearch(searchQuery, visibleSectionIds, streamMixMode),
    [searchQuery, streamMixMode, visibleSectionIds],
  );
  const { isSearching, matchedIds, matchCountByGroup, totalMatches: totalSearchMatches } = search;

  const hasGroupMatches = (group: CoreSystemTab) =>
    isSearching ? (matchCountByGroup.get(group) ?? 0) > 0 : activeTab === group;

  const activeMeta = visibleSections.find((s) => s.id === activeTab) ?? visibleSections[0]!;
  const getSectionCopy = (id: CoreSystemTab, fallbackLabel: string, fallbackCaption: string) =>
    copy.sections[id] ?? { label: fallbackLabel, caption: fallbackCaption };
  const activeCopy = getSectionCopy(activeMeta.id, activeMeta.label, activeMeta.caption);

  const visibleAccountSections = useMemo(
    () => getVisibleAccountSections(isSearching, matchedIds),
    [isSearching, matchedIds],
  );

  const renderGroupBanner = (groupId: CoreSystemTab) => {
    if (!isSearching) return null;
    const meta = visibleSections.find((s) => s.id === groupId);
    if (!meta) return null;
    const secCopy = getSectionCopy(groupId, meta.label, meta.caption);
    return (
      <div className="settings-search-group-head">
        <h3>{secCopy.label}</h3>
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            setSearchQuery('');
            setTab(groupId);
          }}
        >
          {L('进入该分组', 'Open section')}
        </button>
      </div>
    );
  };

  return (
    <div className="settings-shell">
      <nav className="settings-nav" aria-label={copy.title}>
        <div className="settings-nav-head">
          <h1 className="serif">{copy.title}</h1>
          <p>{copy.subtitle}</p>
        </div>

        <div className="settings-search-wrap">
          <Search size={14} strokeWidth={1.75} className="settings-search-ico" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="settings-search-input"
            value={searchQuery}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchPlaceholder}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                setSearchQuery('');
              }
            }}
          />
          {searchQuery && (
            <button
              type="button"
              className="settings-search-clear"
              aria-label={copy.clearSearch}
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          )}
        </div>

        <div className="settings-nav-list" role="tablist" aria-orientation="vertical">
          {visibleSections.map(({ id, label, caption, Icon }) => {
            const active = !isSearching && activeTab === id;
            const matchCount = matchCountByGroup.get(id) ?? 0;
            const dimmed = isSearching && matchCount === 0;
            const secCopy = getSectionCopy(id, label, caption);
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`settings-nav-item${active ? ' is-active' : ''}${dimmed ? ' is-dimmed' : ''}`}
                onClick={() => {
                  if (isSearching) setSearchQuery('');
                  setTab(id);
                }}
              >
                <Icon size={16} strokeWidth={active ? 1.85 : 1.65} />
                <span className="settings-nav-copy">
                  <span className="settings-nav-title-line">
                    <strong>{secCopy.label}</strong>
                    {isSearching && matchCount > 0 && (
                      <span className="settings-nav-match mono">{matchCount}</span>
                    )}
                  </span>
                  <small>{secCopy.caption}</small>
                </span>
              </button>
            );
          })}
        </div>

        <div className="settings-nav-foot">
          <button
            type="button"
            className="settings-shortcut-btn"
            onClick={onOpenShortcutsPalette}
          >
            <Keyboard size={14} strokeWidth={1.75} />
            <span>{copy.shortcutsBtn}</span>
            <kbd className="mono">⌘/</kbd>
          </button>
        </div>
      </nav>

      <div className="settings-content">
        <div key={isSearching ? 'search-results' : activeTab} className="settings-inner ui-view-enter">
          <header className="settings-section-head">
            <div>
              <h2 className="serif">{isSearching ? copy.searchResults : activeCopy.label}</h2>
              <p>
                {isSearching
                  ? copy.searchSummary(searchQuery.trim(), totalSearchMatches)
                  : activeCopy.caption}
              </p>
            </div>
            {isSearching ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                <X size={13} strokeWidth={1.75} /> {copy.clearSearch}
              </button>
            ) : (
              <>
                {activeTab === 'appearance' && (
                  <span className="num sys-autosave-hint">{copy.autosaveHint}</span>
                )}
                {activeTab === 'reading' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const prevPrefs: ReadingPrefs = {
                        ...readingPrefs,
                        posEnabledTags: [...readingPrefs.posEnabledTags],
                      };
                      onResetReadingPrefs();
                      toast('已恢复阅读与习词默认配置', {
                        action: {
                          label: '撤销',
                          onClick: () => {
                            onUpdateReadingPrefs(prevPrefs);
                            toast('已还原先前的阅读与习词配置');
                          },
                        },
                      });
                    }}
                  >
                    <RotateCcw size={13} strokeWidth={1.75} /> {copy.resetReading}
                  </button>
                )}
              </>
            )}
          </header>

          {isSearching && totalSearchMatches === 0 ? (
            <div className="settings-empty" role="status">
              <p>{copy.noMatches(searchQuery.trim())}</p>
              <small>theme · font · size · leading · FSRS · RWKV · FP16 · export</small>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                {copy.clearSearch}
              </button>
            </div>
          ) : (
            <div className="settings-groups-flow">
              {hasGroupMatches('appearance') && (
                <AppearanceSettingsPanel
                  key="group-appearance"
                  telemetry={snapshot.telemetry}
                  theme={theme}
                  onThemeChange={onThemeChange}
                  readFontFamily={readFontFamily}
                  readFontCustomFamily={readFontCustomFamily}
                  customFonts={customFonts}
                  onReadFontFamilyChange={onReadFontFamilyChange}
                  onRefreshCustomFonts={onRefreshCustomFonts}
                  layout={layout}
                  onUpdateLayout={onUpdateLayout}
                  onQueueSettingsPatch={queueSettingsPatch}
                  search={search}
                  groupBanner={renderGroupBanner('appearance')}
                  toast={toast}
                />
              )}
              {hasGroupMatches('reading') && (
                <ReadingVocabSettingsPanel
                  key="group-reading"
                  snapshot={snapshot}
                  layout={layout}
                  onUpdateLayout={onUpdateLayout}
                  onReorderMarginTabs={onReorderMarginTabs}
                  onApplyLayoutPreset={onApplyLayoutPreset}
                  onResetLayout={onResetLayout}
                  readingPrefs={readingPrefs}
                  onUpdateReadingPrefs={onUpdateReadingPrefs}
                  onQueueSettingsPatch={queueSettingsPatch}
                  onRefreshSnapshot={onRefreshSnapshot}
                  expandAdvancedInitially={controlledTab === 'layout'}
                  search={search}
                  groupBanner={renderGroupBanner('reading')}
                  toast={toast}
                />
              )}
              {hasGroupMatches('engine') && (
                <EngineMemorySettingsPanel
                  key="group-engine"
                  snapshot={snapshot}
                  rwkvEnabled={rwkvEnabled}
                  health={health}
                  healthLoading={healthLoading}
                  syncStatus={syncStatus}
                  onSyncStatusChange={setSyncStatus}
                  onFetchHealth={fetchHealth}
                  gradeMode={gradeMode}
                  onGradeModeChange={setGradeMode}
                  streamMixMode={streamMixMode}
                  onStreamMixModeChange={setStreamMixMode}
                  cardsPerTopic={cardsPerTopic}
                  onCardsPerTopicChange={setCardsPerTopic}
                  onRetentionChange={onRetentionChange}
                  onQueueSettingsPatch={queueSettingsPatch}
                  onRefreshSnapshot={onRefreshSnapshot}
                  onSnapshotReplace={onSnapshotReplace}
                  search={search}
                  groupBanner={renderGroupBanner('engine')}
                  toast={toast}
                />
              )}
              {hasGroupMatches('data') && (
                <DataWorkspaceSettingsPanel
                  key="group-data"
                  snapshot={snapshot}
                  health={health}
                  syncStatus={syncStatus}
                  onSyncStatusChange={setSyncStatus}
                  onFetchHealth={fetchHealth}
                  onOpenTopic={onOpenTopic}
                  onOpenNote={onOpenNote}
                  onOpenQuickCapture={onOpenQuickCapture}
                  onImportTextbook={onImportTextbook}
                  onOpenTrash={onOpenTrash}
                  canUndo={canUndo}
                  lastUndoLabel={lastUndoLabel}
                  onUndo={onUndo}
                  onRefreshSnapshot={onRefreshSnapshot}
                  onSnapshotReplace={onSnapshotReplace}
                  onNavigate={onNavigate}
                  expandAdvancedInitially={dataSubTab === 'sync'}
                  search={search}
                  groupBanner={renderGroupBanner('data')}
                  toast={toast}
                />
              )}
              {hasGroupMatches('account') &&
                authMultiUser &&
                authStatus &&
                onAuthStatusChange &&
                onLogout && (
                  <div className="settings-stack" key="group-account">
                    {renderGroupBanner('account')}
                    <AccountSettingsSection
                      authStatus={authStatus}
                      onAuthStatusChange={onAuthStatusChange}
                      onLogout={onLogout}
                      searchQuery={isSearching ? searchQuery : ''}
                      visibleSections={visibleAccountSections}
                      toast={toast}
                    />
                  </div>
                )}
              {hasGroupMatches('admin') && isOwnerAdmin && authStatus && (
                <div className="settings-stack" key="group-admin">
                  {renderGroupBanner('admin')}
                  <AdminConsoleSection authStatus={authStatus} toast={toast} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
