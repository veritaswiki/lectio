import { RotateCcw, X } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { shouldShowHostedAccountUi, shouldShowHostedAdminUi } from '../../../shared/runtimeMode.ts';
import type {
  AuthStatusPayload,
  CustomFontItem,
  ReadFontFamily,
  ThemeMode,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import type { LayoutConfig, LayoutPresetId } from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import { useReviewPrefs } from '../../app/useReviewPrefs.ts';
import type { MarginTab, SystemDataSubTab, SystemTab, WorkspaceMode } from '../../app/workspaceTypes.ts';
import { useBiText, useWorkspaceCopy } from '../../lib/i18n.ts';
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
} from './settingsSearchIndex.ts';
import { SystemNavSidebar } from './SystemNavSidebar.tsx';
import { useSystemSettingsSync } from './useSystemSettingsSync.ts';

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

export function SystemView(p: SystemViewProps) {
  const copy = useWorkspaceCopy().settings;
  const L = useBiText();
  const authMultiUser = shouldShowHostedAccountUi(p.authStatus);
  const isOwnerAdmin = shouldShowHostedAdminUi(p.authStatus);
  const rwkvEnabled = p.authStatus ? p.authStatus.capabilities.rwkv_enabled : true;

  const [internalTab, setInternalTab] = useState<CoreSystemTab>(() => normalizeSystemTab(p.tab, authMultiUser, isOwnerAdmin));
  const activeTab = normalizeSystemTab(p.tab ?? internalTab, authMultiUser, isOwnerAdmin);
  const setTab = useCallback((next: CoreSystemTab) => {
    setInternalTab(next);
    p.onTabChange?.(next);
  }, [p.onTabChange]);

  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const clearSearch = () => {
    setSearchQuery('');
    searchInputRef.current?.focus();
  };

  const { health, healthLoading, syncStatus, setSyncStatus, fetchHealth, queueSettingsPatch } =
    useSystemSettingsSync(p.onRefreshSnapshot, p.toast);
  const { gradeMode, streamMixMode, cardsPerTopic, setGradeMode, setStreamMixMode, setCardsPerTopic } =
    useReviewPrefs();

  const visibleSections = useMemo(() => getVisibleSections(authMultiUser, isOwnerAdmin), [authMultiUser, isOwnerAdmin]);
  const visibleSectionIds = useMemo(() => new Set<CoreSystemTab>(visibleSections.map((s) => s.id)), [visibleSections]);
  const search = useMemo(() => matchSettingsSearch(searchQuery, visibleSectionIds, streamMixMode), [searchQuery, streamMixMode, visibleSectionIds]);
  const { isSearching, matchedIds, matchCountByGroup, totalMatches: totalSearchMatches } = search;
  const visibleAccountSections = useMemo(() => getVisibleAccountSections(isSearching, matchedIds), [isSearching, matchedIds]);

  const hasGroupMatches = (group: CoreSystemTab) =>
    isSearching ? (matchCountByGroup.get(group) ?? 0) > 0 : activeTab === group;
  const activeMeta = visibleSections.find((s) => s.id === activeTab) ?? visibleSections[0]!;
  const getSectionCopy = (id: CoreSystemTab, fallbackLabel: string, fallbackCaption: string) =>
    copy.sections[id] ?? { label: fallbackLabel, caption: fallbackCaption };
  const activeCopy = getSectionCopy(activeMeta.id, activeMeta.label, activeMeta.caption);

  const renderGroupBanner = (groupId: CoreSystemTab) => {
    if (!isSearching) return null;
    const meta = visibleSections.find((s) => s.id === groupId);
    if (!meta) return null;
    const secCopy = getSectionCopy(groupId, meta.label, meta.caption);
    return (
      <div className="settings-search-group-head">
        <h3>{secCopy.label}</h3>
        <button type="button" className="btn-link" onClick={() => { setSearchQuery(''); setTab(groupId); }}>
          {L('进入该分组', 'Open section')}
        </button>
      </div>
    );
  };

  return (
    <div className="settings-shell">
      <SystemNavSidebar
        visibleSections={visibleSections}
        activeTab={activeTab}
        isSearching={isSearching}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        matchCountByGroup={matchCountByGroup}
        searchInputRef={searchInputRef}
        onSelectTab={setTab}
        onOpenShortcutsPalette={p.onOpenShortcutsPalette}
      />

      <div className="settings-content">
        <div key={isSearching ? 'search-results' : activeTab} className="settings-inner ui-view-enter">
          <header className="settings-section-head">
            <div>
              <h2 className="serif">{isSearching ? copy.searchResults : activeCopy.label}</h2>
              <p>{isSearching ? copy.searchSummary(searchQuery.trim(), totalSearchMatches) : activeCopy.caption}</p>
            </div>
            {isSearching ? (
              <button type="button" className="btn btn-sm" onClick={clearSearch}>
                <X size={13} strokeWidth={1.75} /> {copy.clearSearch}
              </button>
            ) : (
              <>
                {activeTab === 'appearance' && <span className="num sys-autosave-hint">{copy.autosaveHint}</span>}
                {activeTab === 'reading' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const prevPrefs: ReadingPrefs = { ...p.readingPrefs, posEnabledTags: [...p.readingPrefs.posEnabledTags] };
                      p.onResetReadingPrefs();
                      p.toast('已恢复阅读与习词默认配置', {
                        action: {
                          label: '撤销',
                          onClick: () => {
                            p.onUpdateReadingPrefs(prevPrefs);
                            p.toast('已还原先前的阅读与习词配置');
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
              <button type="button" className="btn btn-sm" onClick={clearSearch}>{copy.clearSearch}</button>
            </div>
          ) : (
            <div className="settings-groups-flow">
              {hasGroupMatches('appearance') && (
                <AppearanceSettingsPanel
                  key="group-appearance"
                  telemetry={p.snapshot.telemetry}
                  theme={p.theme}
                  onThemeChange={p.onThemeChange}
                  readFontFamily={p.readFontFamily}
                  readFontCustomFamily={p.readFontCustomFamily ?? ''}
                  customFonts={p.customFonts ?? []}
                  onReadFontFamilyChange={p.onReadFontFamilyChange}
                  onRefreshCustomFonts={p.onRefreshCustomFonts}
                  layout={p.layout}
                  onUpdateLayout={p.onUpdateLayout}
                  onQueueSettingsPatch={queueSettingsPatch}
                  search={search}
                  groupBanner={renderGroupBanner('appearance')}
                  toast={p.toast}
                />
              )}
              {hasGroupMatches('reading') && (
                <ReadingVocabSettingsPanel
                  key="group-reading"
                  snapshot={p.snapshot}
                  layout={p.layout}
                  onUpdateLayout={p.onUpdateLayout}
                  onReorderMarginTabs={p.onReorderMarginTabs}
                  onApplyLayoutPreset={p.onApplyLayoutPreset}
                  onResetLayout={p.onResetLayout}
                  readingPrefs={p.readingPrefs}
                  onUpdateReadingPrefs={p.onUpdateReadingPrefs}
                  onQueueSettingsPatch={queueSettingsPatch}
                  onRefreshSnapshot={p.onRefreshSnapshot}
                  expandAdvancedInitially={p.tab === 'layout'}
                  search={search}
                  groupBanner={renderGroupBanner('reading')}
                  toast={p.toast}
                />
              )}
              {hasGroupMatches('engine') && (
                <EngineMemorySettingsPanel
                  key="group-engine"
                  snapshot={p.snapshot}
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
                  onRetentionChange={p.onRetentionChange}
                  onQueueSettingsPatch={queueSettingsPatch}
                  onRefreshSnapshot={p.onRefreshSnapshot}
                  onSnapshotReplace={p.onSnapshotReplace}
                  search={search}
                  groupBanner={renderGroupBanner('engine')}
                  toast={p.toast}
                />
              )}
              {hasGroupMatches('data') && (
                <DataWorkspaceSettingsPanel
                  key="group-data"
                  snapshot={p.snapshot}
                  health={health}
                  syncStatus={syncStatus}
                  onSyncStatusChange={setSyncStatus}
                  onFetchHealth={fetchHealth}
                  onOpenTopic={p.onOpenTopic}
                  onOpenNote={p.onOpenNote}
                  onOpenQuickCapture={p.onOpenQuickCapture}
                  onImportTextbook={p.onImportTextbook}
                  onOpenTrash={p.onOpenTrash}
                  canUndo={p.canUndo}
                  lastUndoLabel={p.lastUndoLabel}
                  onUndo={p.onUndo}
                  onRefreshSnapshot={p.onRefreshSnapshot}
                  onSnapshotReplace={p.onSnapshotReplace}
                  onNavigate={p.onNavigate}
                  expandAdvancedInitially={p.dataSubTab === 'sync'}
                  search={search}
                  groupBanner={renderGroupBanner('data')}
                  toast={p.toast}
                />
              )}
              {hasGroupMatches('account') && authMultiUser && p.authStatus && p.onAuthStatusChange && p.onLogout && (
                <div className="settings-stack" key="group-account">
                  {renderGroupBanner('account')}
                  <AccountSettingsSection
                    authStatus={p.authStatus}
                    onAuthStatusChange={p.onAuthStatusChange}
                    onLogout={p.onLogout}
                    searchQuery={isSearching ? searchQuery : ''}
                    visibleSections={visibleAccountSections}
                    toast={p.toast}
                  />
                </div>
              )}
              {hasGroupMatches('admin') && isOwnerAdmin && p.authStatus && (
                <div className="settings-stack" key="group-admin">
                  {renderGroupBanner('admin')}
                  <AdminConsoleSection authStatus={p.authStatus} toast={p.toast} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
