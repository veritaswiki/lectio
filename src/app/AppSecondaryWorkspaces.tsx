import { lazy, Suspense, useRef } from 'react';
import type { WorkspaceSnapshot } from '../../shared/types.ts';
import { CanvasSnapGuides } from '../ui/CanvasSnapGuides.tsx';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { useWorkspaceCopy } from '../lib/i18n.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import { CardLibrarySkeleton, FlashcardSkeleton } from '../ui/Skeleton.tsx';
import type { ToastFn } from '../ui/Toast.tsx';
import type { MarginTab } from '../features/reading/ReadingMargin.tsx';
import type { LayoutConfig, LayoutPresetId } from './useLayoutConfig.ts';
import type { ReadingPrefs } from './useReadingPrefs.ts';
import type { useStore } from './useStore.ts';
import type { PaletteTab } from './CommandPalette.tsx';
import { useWhiteboardErgonomics } from './useWhiteboardErgonomics.ts';
import type { LexiconSubTab, WorkspaceMode } from './workspaceTypes.ts';

const loadDailyOutlinerView = () =>
  import('../features/outliner/DailyOutlinerView.tsx').then((m) => ({
    default: m.DailyOutlinerView,
  }));
const loadTagDatabaseView = () =>
  import('../features/tagdb/TagDatabaseView.tsx').then((m) => ({
    default: m.TagDatabaseView,
  }));
const loadWhiteboardView = () =>
  import('../features/whiteboard/WhiteboardView.tsx').then((m) => ({ default: m.WhiteboardView }));
const loadMemoryView = () =>
  import('../features/memory/MemoryView.tsx').then((m) => ({ default: m.MemoryView }));
const loadLexiconStudio = () =>
  import('../features/studio/LexiconStudio.tsx').then((m) => ({ default: m.LexiconStudio }));
const loadSystemView = () =>
  import('../features/system/SystemView.tsx').then((m) => ({ default: m.SystemView }));

const DailyOutlinerView = lazy(loadDailyOutlinerView);
const TagDatabaseView = lazy(loadTagDatabaseView);
const WhiteboardView = lazy(loadWhiteboardView);
const MemoryView = lazy(loadMemoryView);
const LexiconStudio = lazy(loadLexiconStudio);
const SystemView = lazy(loadSystemView);

const WORKSPACE_PREFETCHERS: Partial<Record<WorkspaceMode, () => Promise<unknown>>> = {
  daily: loadDailyOutlinerView,
  whiteboard: loadWhiteboardView,
  memory: loadMemoryView,
  lexicon: loadLexiconStudio,
  system: loadSystemView,
};

const prefetchedStages = new Set<string>();
function prefetchOnce(key: string, loader: () => Promise<unknown>): void {
  if (prefetchedStages.has(key)) return;
  prefetchedStages.add(key);
  void loader().catch(() => {
    prefetchedStages.delete(key);
  });
}

export function prefetchWorkspace(mode: WorkspaceMode): void {
  const loader = WORKSPACE_PREFETCHERS[mode];
  if (loader) prefetchOnce(`workspace:${mode}`, loader);
}

export function canIdlePrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') return false;
  return true;
}

export interface AppSecondaryWorkspacesProps {
  store: ReturnType<typeof useStore>;
  snap: WorkspaceSnapshot;
  layout: LayoutConfig;
  updateLayout: (patch: Partial<LayoutConfig>) => void;
  reorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  applyPreset: (preset: LayoutPresetId) => void;
  resetLayout: () => void;
  readingPrefs: ReadingPrefs;
  updateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  resetReadingPrefs: () => void;
  activeWhiteboardId?: string | null;
  lexiconSubTab: LexiconSubTab;
  onLexiconSubTabChange: (tab: LexiconSubTab) => void;
  openTopicById: (id: string) => void;
  openNoteWithMargin: (id: string) => void;
  openWhiteboardById: (id: string) => void;
  openGraphModal: () => void;
  openSystemSection: (section: 'appearance' | 'engine') => void;
  openPalette: (tab?: PaletteTab) => void;
  openCaptureModal: () => void;
  openTrash: () => void;
  toast: ToastFn;
}

export function AppSecondaryWorkspaces({
  store,
  snap,
  layout,
  updateLayout,
  reorderMarginTabs,
  applyPreset,
  resetLayout,
  readingPrefs,
  updateReadingPrefs,
  resetReadingPrefs,
  activeWhiteboardId,
  lexiconSubTab,
  onLexiconSubTabChange,
  openTopicById,
  openNoteWithMargin,
  openWhiteboardById,
  openGraphModal,
  openSystemSection,
  openPalette,
  openCaptureModal,
  openTrash,
  toast,
}: AppSecondaryWorkspacesProps) {
  const copy = useWorkspaceCopy();
  const wbHostRef = useRef<HTMLDivElement | null>(null);
  const wbErgo = useWhiteboardErgonomics(wbHostRef, store.mode === 'whiteboard');
  return (
    <>
      {store.mode === 'daily' && (
        <ErrorBoundary label="日记大纲">
          <Suspense fallback={<CardLibrarySkeleton />}>
            <DailyOutlinerView
              notes={snap.notes}
              extracts={snap.extracts}
              topics={snap.topics}
              cards={store.cards}
              onOpenTopic={openTopicById}
              onOpenNote={openNoteWithMargin}
              onStartScopedReview={(scope) => {
                store.setReviewScope(scope);
                store.setMode('memory');
                toast(`已锁定大纲分支复习范围：${scope.title}`);
              }}
              onOpenWhiteboard={openWhiteboardById}
              onRefreshSnapshot={store.refreshSnapshot}
              toast={toast}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {store.mode === 'whiteboard' && (
        <ErrorBoundary label={copy.whiteboard.boardsHeading(0)}>
          <div ref={wbHostRef} className="wb-ergo-host">
            <Suspense fallback={<div className="wb-loading">{copy.whiteboard.loading}</div>}>
              <WhiteboardView
                initialBoardId={activeWhiteboardId}
                guestPreview={store.isGuestPreview}
                topics={snap.topics}
                notes={snap.notes}
                extracts={snap.extracts}
                cards={store.cards}
                targetRetention={store.retention}
                onOpenTopic={openTopicById}
                onOpenNote={openNoteWithMargin}
                onOpenDaily={() => store.setMode('daily')}
                onOpenGraph={openGraphModal}
                onStartScopedReview={(scope) => {
                  store.setReviewScope(scope);
                  store.setMode('memory');
                  toast(`已锁定白板复习范围：${scope.title}`);
                }}
                onRefreshSnapshot={store.refreshSnapshot}
                toast={toast}
              />
            </Suspense>
            <CanvasSnapGuides
              guides={wbErgo.guides}
              viewport={wbErgo.viewport}
              width={wbErgo.stageSize.width}
              height={wbErgo.stageSize.height}
            />
          </div>
        </ErrorBoundary>
      )}

      {store.mode === 'memory' && (
        <ErrorBoundary label="复习记忆">
          <Suspense
            fallback={
              <div className="mem-workspace">
                <div className="mem-body">
                  <FlashcardSkeleton />
                </div>
              </div>
            }
          >
            <MemoryView
              snapshot={snap}
              guestPreview={store.isGuestPreview}
              subMode={store.memorySubMode}
              onSubModeChange={store.setMemorySubMode}
              cards={store.cards}
              cardsLoaded={store.cardsLoaded}
              cardsLoading={store.cardsLoading}
              reviewScope={store.reviewScope}
              onSetReviewScope={store.setReviewScope}
              onClearScope={() => store.setReviewScope(null)}
              focusedCardId={store.focusedCardId}
              onFocusedCardHandled={() => store.setFocusedCardId(null)}
              focusReviewCard={store.focusReviewCard}
              onFocusReviewCardHandled={() => store.setFocusReviewCard(null)}
              retention={store.retention}
              onRetentionChange={store.setRetention}
              horizonSec={store.horizonSec}
              onHorizonSecChange={store.setHorizonSec}
              onRefreshSnapshot={store.refreshSnapshot}
              onRefreshCards={store.refreshCards}
              onOpenTopic={openTopicById}
              onOpenNote={openNoteWithMargin}
              onOpenEngineSettings={() => openSystemSection('engine')}
              onNavigate={store.setMode}
              canUndo={store.undoAvailable > 0}
              onUndo={store.triggerUndo}
              onPushLocalUndo={store.pushLocalUndo}
              toast={toast}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {store.mode === 'lexicon' && (
        <div className="studio-shell">
          <div className="studio-subnav">
            <UiSegmentedControl<LexiconSubTab>
              value={lexiconSubTab}
              onValueChange={onLexiconSubTabChange}
              aria-label={copy.lexicon.tabVocab}
              size="sm"
              options={[
                { value: 'vocab', label: copy.lexicon.tabVocab },
                { value: 'tagdb', label: copy.lexicon.tabTagDb },
              ]}
            />
          </div>
          <div className="studio-body">
            {lexiconSubTab === 'tagdb' ? (
              <ErrorBoundary label={copy.lexicon.tabTagDb}>
                <Suspense fallback={<CardLibrarySkeleton />}>
                  <TagDatabaseView
                    notes={snap.notes}
                    onRefreshSnapshot={store.refreshSnapshot}
                    toast={toast}
                  />
                </Suspense>
              </ErrorBoundary>
            ) : (
              <ErrorBoundary label={copy.lexicon.tabVocab}>
                <Suspense fallback={<CardLibrarySkeleton />}>
                  <LexiconStudio
                    snapshot={snap}
                    globalVocab={store.globalVocab}
                    onRefreshVocab={store.refreshVocab}
                    onRefreshSnapshot={store.refreshSnapshot}
                    onOpenTopic={openTopicById}
                    toast={toast}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
        </div>
      )}

      {store.mode === 'system' && (
        <ErrorBoundary label="系统与设置">
          <Suspense fallback={<CardLibrarySkeleton />}>
            <SystemView
              snapshot={snap}
              tab={store.systemTab}
              onTabChange={store.setSystemTab}
              dataSubTab={store.systemDataSubTab}
              onDataSubTabChange={store.setSystemDataSubTab}
              theme={store.theme}
              onThemeChange={store.setTheme}
              readFontFamily={store.readFontFamily}
              readFontCustomFamily={store.readFontCustomFamily}
              customFonts={store.customFonts}
              onReadFontFamilyChange={store.setReadFontFamily}
              onRefreshCustomFonts={store.refreshCustomFonts}
              layout={layout}
              onUpdateLayout={updateLayout}
              onReorderMarginTabs={reorderMarginTabs}
              onApplyLayoutPreset={applyPreset}
              onResetLayout={resetLayout}
              readingPrefs={readingPrefs}
              onUpdateReadingPrefs={updateReadingPrefs}
              onResetReadingPrefs={resetReadingPrefs}
              onOpenShortcutsPalette={() => openPalette('shortcuts')}
              onOpenTopic={openTopicById}
              onOpenNote={openNoteWithMargin}
              onOpenQuickCapture={openCaptureModal}
              onImportTextbook={store.importTextbook}
              onOpenTrash={openTrash}
              canUndo={store.undoAvailable > 0}
              lastUndoLabel={store.lastUndoLabel}
              onUndo={store.triggerUndo}
              onRetentionChange={store.setRetention}
              onRefreshSnapshot={store.refreshSnapshot}
              onSnapshotReplace={store.applyAuthoritativeSnapshot}
              onNavigate={store.setMode}
              authStatus={store.authStatus}
              onAuthStatusChange={store.setAuthStatus}
              onLogout={store.logout}
              toast={toast}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}
