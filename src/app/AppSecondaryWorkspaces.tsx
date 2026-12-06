import { lazy, Suspense } from 'react';
import type { WorkspaceSnapshot } from '../../shared/types.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { CardLibrarySkeleton, FlashcardSkeleton } from '../ui/Skeleton.tsx';
import type { ToastFn } from '../ui/Toast.tsx';
import type { MarginTab } from '../features/reading/ReadingMargin.tsx';
import type { LayoutConfig, LayoutPresetId } from './useLayoutConfig.ts';
import type { ReadingPrefs } from './useReadingPrefs.ts';
import type { useStore } from './useStore.ts';
import type { PaletteTab } from './CommandPalette.tsx';
import type { WorkspaceMode } from './workspaceTypes.ts';

const loadWhiteboardView = () =>
  import('../features/whiteboard/WhiteboardView.tsx').then((m) => ({ default: m.WhiteboardView }));
const loadMemoryView = () =>
  import('../features/memory/MemoryView.tsx').then((m) => ({ default: m.MemoryView }));
const loadLexiconStudio = () =>
  import('../features/studio/LexiconStudio.tsx').then((m) => ({ default: m.LexiconStudio }));
const loadSystemView = () =>
  import('../features/system/SystemView.tsx').then((m) => ({ default: m.SystemView }));

const WhiteboardView = lazy(loadWhiteboardView);
const MemoryView = lazy(loadMemoryView);
const LexiconStudio = lazy(loadLexiconStudio);
const SystemView = lazy(loadSystemView);

const WORKSPACE_PREFETCHERS: Partial<Record<WorkspaceMode, () => Promise<unknown>>> = {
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
  openTopicById: (id: string) => void;
  openNoteWithMargin: (id: string) => void;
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
  openTopicById,
  openNoteWithMargin,
  openSystemSection,
  openPalette,
  openCaptureModal,
  openTrash,
  toast,
}: AppSecondaryWorkspacesProps) {
  return (
    <>
      {store.mode === 'whiteboard' && (
        <ErrorBoundary label="空间白板">
          <Suspense fallback={<div className="wb-loading">正在加载空间白板…</div>}>
            <WhiteboardView
              initialBoardId={activeWhiteboardId}
              topics={snap.topics}
              notes={snap.notes}
              extracts={snap.extracts}
              cards={store.cards}
              targetRetention={store.retention}
              onOpenTopic={openTopicById}
              onStartScopedReview={(scope) => {
                store.setReviewScope(scope);
                store.setMode('memory');
                toast(`已锁定白板复习范围：${scope.title}`);
              }}
              onRefreshSnapshot={store.refreshSnapshot}
              toast={toast}
            />
          </Suspense>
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
          <div className="studio-body">
            <ErrorBoundary label="词库工作台">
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
