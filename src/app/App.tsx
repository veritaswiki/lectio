import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requiresHostedSignIn } from '../../shared/runtimeMode.ts';
import type { AtomicNote, Extract, RevisionEntityType, Topic } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { PinboardProvider } from '../features/pinboard/PinboardContext.tsx';
import { PinnedCardLayer } from '../features/pinboard/PinnedCardLayer.tsx';
import { usePinnedCards } from '../features/pinboard/usePinnedCards.ts';
import { ReadingAtelier } from '../features/reading/ReadingAtelier.tsx';
import { flushOfflineReviewQueue } from '../lib/offlineReviewQueue.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { restoreFocusTarget } from '../ui/focusRestore.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import { BootSkeleton } from '../ui/Skeleton.tsx';
import {
  AppModals,
  prefetchCommandPalette,
  prefetchQuickCaptureModal,
  type RevisionHistoryTarget,
} from './AppModals.tsx';
import { AppSecondaryWorkspaces, prefetchWorkspace } from './AppSecondaryWorkspaces.tsx';
import { AppTopbar } from './AppTopbar.tsx';
import {
  buildAppShellClassName,
  buildTopicTitleMap,
  computeDueCardsCount,
  computeIsDarkTheme,
  hasDueCardsInSnapshot,
} from './appRuntimeUtils.ts';
import {
  LazyToastHost,
  useAppToast,
  useCardsLazyHydration,
  useIdleWorkspacePrefetch,
  useOfflineBarMonitor,
} from './appToastHost.tsx';
import type { PaletteTab } from './CommandPalette.tsx';
import { FloatingLearningDock } from './FloatingLearningDock.tsx';
import { GuestPreviewStrip, type GuestPreviewStep } from './GuestPreviewStrip.tsx';
import { KnowledgeDrawer, prefetchLibraryPanel } from './KnowledgeDrawer.tsx';
import type { UseAppCommandsOptions } from './useAppCommands.ts';
import { useAppShortcuts } from './useAppShortcuts.ts';
import { useAppViewport } from './useAppViewport.ts';
import { useLayoutConfig } from './useLayoutConfig.ts';
import { useReadingPrefs } from './useReadingPrefs.ts';
import { useReviewPrefs } from './useReviewPrefs.ts';
import { useSplitReadingFlow } from './useSplitReadingFlow.ts';
import { computeTodayFlowState } from './todayFlowModel.ts';
import { useStore } from './useStore.ts';
import type { LexiconSubTab } from './workspaceTypes.ts';

const EMPTY_NOTES: readonly AtomicNote[] = [];
const EMPTY_EXTRACTS: readonly Extract[] = [];
const EMPTY_TOPICS: readonly Topic[] = [];

const OfflineIndicator = lazy(() =>
  import('../ui/PWAControls.tsx').then((m) => ({ default: m.OfflineIndicator })),
);

const loadAuthModal = () =>
  import('../features/auth/AuthModal.tsx').then((m) => ({ default: m.AuthModal }));
const AuthModal = lazy(loadAuthModal);

export function App() {
  const { toast, toastMounted, handleToastReady, warmToast } = useAppToast();
  const offlineBarNeeded = useOfflineBarMonitor();

  const store = useStore(toast);
  const { layout, updateLayout, reorderMarginTabs, applyPreset, resetLayout } = useLayoutConfig();
  const { prefs: readingPrefs, updatePrefs: updateReadingPrefs, resetPrefs: resetReadingPrefs } =
    useReadingPrefs();
  const { dailyQuota, continueBeyondQuota } = useReviewPrefs();

  const [zenMode, setZenMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteTab, setPaletteTab] = useState<PaletteTab>('commands');
  const [captureOpen, setCaptureOpen] = useState(false);
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [activeWhiteboardId, setActiveWhiteboardId] = useState<string | null>(null);
  const [lexiconSubTab, setLexiconSubTab] = useState<LexiconSubTab>('vocab');
  const [historyTarget, setHistoryTarget] = useState<RevisionHistoryTarget | null>(null);

  const {
    drawerOpen,
    supportsLibraryDrawer,
    effectiveDrawerOpen,
    effectiveDrawerPinned,
    setDrawerOpen,
    toggleKnowledgeDrawer,
    toggleDrawerPin,
    isMobileViewport,
    readingScrolled,
  } = useAppViewport({
    mode: store.mode,
    activeTopicId: store.activeTopic?.id ?? null,
    layout,
    updateLayout,
  });

  const openHistory = useCallback(
    (entityType: RevisionEntityType, entityId: string, title: string) => {
      setHistoryTarget({ entityType, entityId, title });
    },
    [],
  );

  const openPalette = useCallback((tab: PaletteTab = 'commands') => {
    setPaletteTab(tab);
    setPaletteOpen(true);
  }, []);

  const openWhiteboardById = useCallback(
    (boardId: string) => {
      setActiveWhiteboardId(boardId);
      store.setMode('whiteboard');
    },
    [store],
  );

  const openTopicById = useCallback((id: string) => store.openTopic(id), [store.openTopic]);
  const openNoteWithMargin = useCallback(
    (id: string) => {
      store.openNote(id);
      updateLayout({ marginOpen: true });
    },
    [store.openNote, updateLayout],
  );
  const openCaptureModal = useCallback(() => {
    if (requiresHostedSignIn(store.authStatus)) {
      store.openAuthModal();
      return;
    }
    setCaptureOpen(true);
  }, [store.authStatus, store.openAuthModal]);
  const handleGuestStepSelect = useCallback(
    (step: GuestPreviewStep) => {
      if (step === 'read') {
        store.setMode('read');
        updateLayout({ marginOpen: false });
      } else if (step === 'extract') {
        store.setMode('read');
        updateLayout({ marginOpen: true });
      } else {
        store.setMode(step);
      }
    },
    [store, updateLayout],
  );

  const openSystemSection = useCallback(
    (tab: 'appearance' | 'engine') => {
      store.setSystemTab(tab);
      store.setMode('system');
    },
    [store.setMode, store.setSystemTab],
  );

  const { chordPending } = useAppShortcuts({
    currentMode: store.mode,
    setMode: store.setMode,
    drawerOpen,
    effectiveDrawerOpen,
    effectiveDrawerPinned,
    setDrawerOpen,
    marginOpen: layout.marginOpen,
    updateLayout,
    paletteTab,
    setPaletteOpen,
    setPaletteTab,
    triggerUndo: store.triggerUndo,
    triggerRedo: store.triggerRedo,
  });

  const prefersDarkSystem =
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDarkTheme = computeIsDarkTheme(store.theme, prefersDarkSystem);

  const handleFlushOfflineQueue = useCallback(async () => {
    const res = await flushOfflineReviewQueue(async (item) => {
      await api.submitReview({
        card_id: item.card_id,
        rating: item.rating,
        duration_ms: item.duration_ms,
        target_retention: store.retention,
      });
    });
    if (res.synced > 0) {
      toast(`已自动同步 ${res.synced} 条离线复习记录`);
      await store.refreshSnapshot({ include_cards: true });
    }
    if (res.dropped > 0) {
      toast(`已跳过 ${res.dropped} 条失效离线复习记录（卡片可能已删除）`, { isError: true });
    }
  }, [store.refreshSnapshot, store.retention, toast]);

  const closeDrawer = useCallback(() => setDrawerOpen(false), [setDrawerOpen]);
  const handleSidebarWidthChange = useCallback(
    (sidebarWidth: number) => updateLayout({ sidebarWidth }),
    [updateLayout],
  );
  const openTrash = useCallback(() => setTrashOpen(true), []);
  const closeTrash = useCallback(() => setTrashOpen(false), []);
  const closeCustomizer = useCallback(() => setCustomizerOpen(false), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const closeCapture = useCallback(() => setCaptureOpen(false), []);
  const closeHistory = useCallback(() => setHistoryTarget(null), []);
  const openGraphModal = useCallback(() => setGraphOpen(true), []);
  const closeGraph = useCallback(() => setGraphOpen(false), []);
  const openCommandsPalette = useCallback(() => openPalette('commands'), [openPalette]);
  const prefetchSystem = useCallback(() => prefetchWorkspace('system'), []);
  const openCardById = useCallback((id: string) => store.openCard(id), [store.openCard]);

  const prevModeRef = useRef(store.mode);
  useEffect(() => {
    if (prevModeRef.current === store.mode) return;
    prevModeRef.current = store.mode;
    if (paletteOpen || captureOpen || customizerOpen || trashOpen || graphOpen) return;
    const raf = window.requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === document.documentElement || !document.activeElement) {
        restoreFocusTarget(null, { force: false });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [captureOpen, customizerOpen, graphOpen, paletteOpen, store.mode, trashOpen]);

  const commandOptions = useMemo<UseAppCommandsOptions>(
    () => ({
      store,
      layout,
      updateLayout,
      readingPrefs,
      updateReadingPrefs,
      isDarkTheme,
      supportsLibraryDrawer,
      effectiveDrawerOpen,
      effectiveDrawerPinned,
      setDrawerOpen,
      toggleDrawerPin,
      zenMode,
      setZenMode,
      setTrashOpen,
      setCaptureOpen,
      setCustomizerOpen,
      setLexiconSubTab,
      onOpenGraph: openGraphModal,
      currentMode: store.mode,
      toast,
    }),
    [
      effectiveDrawerOpen,
      effectiveDrawerPinned,
      isDarkTheme,
      layout,
      openGraphModal,
      readingPrefs,
      setDrawerOpen,
      store,
      supportsLibraryDrawer,
      toast,
      toggleDrawerPin,
      updateLayout,
      updateReadingPrefs,
      zenMode,
    ],
  );

  const toggleTheme = useCallback(
    () => store.setTheme(isDarkTheme ? 'light' : 'dark'),
    [isDarkTheme, store.setTheme],
  );
  const openMarginRail = useCallback(() => updateLayout({ marginOpen: true }), [updateLayout]);
  const { activePane, toggleThemePreservingAnchors } = useSplitReadingFlow({
    active: store.mode === 'read',
    marginOpen: layout.marginOpen,
    onOpenMargin: openMarginRail,
    onToggleThemeRaw: toggleTheme,
  });

  const showChrome = !zenMode || store.mode !== 'read';
  const drawerPresence = usePresence(showChrome && effectiveDrawerOpen, DURATION_MS.fast);
  const chordPresence = usePresence(chordPending, DURATION_MS.exit);

  useCardsLazyHydration({
    mode: store.mode,
    effectiveDrawerOpen,
    cardsLoaded: store.cardsLoaded,
    cardsLoading: store.cardsLoading,
    refreshCards: store.refreshCards,
  });

  useIdleWorkspacePrefetch({
    snapshotReady: Boolean(store.snapshot),
    idleHasDueCards: hasDueCardsInSnapshot(store.snapshot),
    supportsLibraryDrawer,
    warmToast,
  });

  const pinboard = usePinnedCards({
    notes: store.snapshot?.notes ?? EMPTY_NOTES,
    extracts: store.snapshot?.extracts ?? EMPTY_EXTRACTS,
    topics: store.snapshot?.topics ?? EMPTY_TOPICS,
    onRefreshSnapshot: store.refreshSnapshot,
    toast,
  });

  const topicTitleById = useMemo(
    () => buildTopicTitleMap(store.snapshot?.topics),
    [store.snapshot?.topics],
  );

  if (store.authChecking) return <BootSkeleton />;

  if (store.loading && !store.snapshot) return <BootSkeleton />;

  if (store.error && !store.snapshot) {
    return (
      <div className="boot-screen">
        <div className="boot-card is-error">
          <span className="boot-wordmark serif">Lectio</span>
          <p>{store.error}</p>
          <button
            type="button"
            className="btn btn-solid"
            onClick={() => (!store.authStatus ? window.location.reload() : void store.refreshSnapshot())}
          >
            重新连接
          </button>
        </div>
      </div>
    );
  }

  const snap = store.snapshot;
  if (!snap) return null;

  const dueCardsCount = computeDueCardsCount(snap.stream);
  const todayFlow = computeTodayFlowState({
    todayCompleted: snap.telemetry.today_reviews_completed,
    sessionReviewed: 0,
    rawDueCount: dueCardsCount,
    dailyQuota,
    continueBeyondQuota,
  });

  const knowledgeDrawerNode = supportsLibraryDrawer && (
    <KnowledgeDrawer
      mounted={drawerPresence.mounted}
      state={drawerPresence.state}
      pinned={effectiveDrawerPinned}
      sidebarWidth={layout.sidebarWidth}
      topics={snap.topics}
      extracts={snap.extracts}
      cards={store.cards}
      queue={snap.reading_queue}
      activeTopicId={store.activeTopic?.id ?? null}
      activeCardId={store.mode === 'read' ? store.activeCard?.id ?? null : null}
      activeHookTopicId={store.activeHookTopicId}
      trashCount={store.trashCount}
      trashOpen={trashOpen}
      onClose={closeDrawer}
      onTogglePin={toggleDrawerPin}
      onOpenTrash={openTrash}
      onSidebarWidthChange={handleSidebarWidthChange}
      onOpenTopic={store.openTopic}
      onSelectCard={store.openCard}
      onPracticeCard={store.practiceCard}
      onOpenHistory={openHistory}
      onUndo={store.triggerUndo}
      onRefreshSnapshot={store.refreshSnapshot}
      onRefreshCards={store.refreshCards}
      onCreateTopic={store.createTopic}
      onMoveTopic={store.moveTopic}
      onPatchTopic={store.patchTopicOptimistic}
      onDuplicateTopic={store.duplicateTopic}
      onSetHookTopic={store.setActiveHookTopicId}
      onDeleteTopic={store.deleteTopic}
      onSetReviewScope={store.setReviewScope}
      onSetMode={store.setMode}
      toast={toast}
    />
  );

  const shellClassName = buildAppShellClassName({
    mode: store.mode,
    zenMode,
    effectiveDrawerPinned,
    readingScrolled,
    paletteOpen,
  });

  return (
    <PinboardProvider value={pinboard}>
      <div className={shellClassName} data-split-pane={store.mode === 'read' ? activePane : undefined}>
        {effectiveDrawerPinned && knowledgeDrawerNode}

        <div className="app-main">
          {showChrome && (
            <AppTopbar
              mode={store.mode}
              drawerOpen={effectiveDrawerOpen}
              showDrawerToggle={supportsLibraryDrawer}
              dueCount={todayFlow.calmBadgeCount}
              todayQuotaMet={todayFlow.quotaMet && !todayFlow.continueBeyondQuota}
              showDocTabs={layout.showDocTabs}
              openDocs={store.openDocs}
              activeTopicId={store.activeTopic?.id ?? null}
              topicTitleById={topicTitleById}
              isDarkTheme={isDarkTheme}
              onModeChange={store.setMode}
              onPrefetchMode={prefetchWorkspace}
              onToggleDrawer={toggleKnowledgeDrawer}
              onPrefetchLibrary={prefetchLibraryPanel}
              onOpenTopic={store.openTopic}
              onCloseDocTab={store.closeDocTab}
              onReorderDocTabs={store.reorderDocTabs}
              onPrefetchPalette={prefetchCommandPalette}
              onOpenPalette={openCommandsPalette}
              onToggleTheme={toggleThemePreservingAnchors}
              onPrefetchSystem={prefetchSystem}
              onPrefetchCapture={prefetchQuickCaptureModal}
              onOpenCapture={openCaptureModal}
              showGuestAuthAction={requiresHostedSignIn(store.authStatus)}
              onOpenAuth={store.openAuthModal}
            />
          )}

          {showChrome && (
            <GuestPreviewStrip
              authStatus={store.authStatus}
              activeMode={store.mode}
              marginOpen={layout.marginOpen}
              onSelectStep={handleGuestStepSelect}
              onPreviewTopic={store.openGuestPreviewTopic}
              onOpenAuth={store.openAuthModal}
              toast={toast}
            />
          )}

          {offlineBarNeeded && (
            <Suspense fallback={null}>
              <OfflineIndicator onFlushQueue={handleFlushOfflineQueue} />
            </Suspense>
          )}

          <main
            key={store.mode}
            className="workspace-stage ui-view-enter"
            tabIndex={-1}
            data-workspace-focus-target="true"
          >
            {store.mode === 'read' && (
              <ErrorBoundary label="精读工作台">
                <ReadingAtelier
                  topic={store.activeTopic}
                  topics={snap.topics}
                  activeCard={store.activeCard}
                  activeCardMode={store.cardOpenMode}
                  activeCardModeSeq={store.cardOpenSeq}
                  topicEditRequest={store.topicEditRequest}
                  cards={store.cards}
                  dueCardsCount={dueCardsCount}
                  extracts={snap.extracts}
                  notes={snap.notes}
                  vocab={store.vocab}
                  marginOpen={layout.marginOpen}
                  marginDock={layout.marginDock}
                  marginWidth={layout.marginWidth}
                  marginHeight={layout.marginHeight}
                  marginFloatRect={layout.marginFloatRect}
                  marginTabOrder={layout.marginTabOrder}
                  proseMeasureCh={layout.proseMeasureCh}
                  onProseMeasureCh={(proseMeasureCh) => updateLayout({ proseMeasureCh })}
                  zenMode={zenMode}
                  readingPrefs={readingPrefs}
                  onUpdateReadingPrefs={updateReadingPrefs}
                  onToggleMargin={() => updateLayout({ marginOpen: !layout.marginOpen })}
                  onOpenMargin={() => updateLayout({ marginOpen: true })}
                  onMarginDock={(marginDock) => updateLayout({ marginDock, marginOpen: true })}
                  onMarginWidth={(marginWidth) => updateLayout({ marginWidth })}
                  onMarginHeight={(marginHeight) => updateLayout({ marginHeight })}
                  onMarginFloatRect={(marginFloatRect) => updateLayout({ marginFloatRect })}
                  onReorderMarginTabs={reorderMarginTabs}
                  onToggleZen={() => setZenMode((v) => !v)}
                  onOpenTopic={openTopicById}
                  onEditTopic={(id) => store.editTopic(id)}
                  onOpenCard={(id, mode) => store.openCard(id, mode)}
                  onOpenNote={openNoteWithMargin}
                  focusedNoteId={store.focusedNoteId}
                  onFocusedNoteHandled={() => store.setFocusedNoteId(null)}
                  onPatchTopic={store.patchTopicOptimistic}
                  activeHookTopicId={store.activeHookTopicId}
                  onSetHookTopic={store.setActiveHookTopicId}
                  onReviewBranch={(id, title) => {
                    store.setReviewScope({ id, title });
                    store.setMode('memory');
                    toast(`已锁定复习范围：${title}`);
                  }}
                  onPracticeCard={store.practiceCard}
                  onOpenHistory={openHistory}
                  onOpenLibrary={() => setDrawerOpen(true)}
                  onOpenQuickCapture={openCaptureModal}
                  onOpenFontSettings={() => openSystemSection('appearance')}
                  onUndo={store.triggerUndo}
                  onGoMemory={() => store.setMode('memory')}
                  onRefreshSnapshot={store.refreshSnapshot}
                  onRefreshVocab={store.refreshVocab}
                  toast={toast}
                />
              </ErrorBoundary>
            )}

            <AppSecondaryWorkspaces
              store={store}
              snap={snap}
              layout={layout}
              updateLayout={updateLayout}
              reorderMarginTabs={reorderMarginTabs}
              applyPreset={applyPreset}
              resetLayout={resetLayout}
              readingPrefs={readingPrefs}
              updateReadingPrefs={updateReadingPrefs}
              resetReadingPrefs={resetReadingPrefs}
              activeWhiteboardId={activeWhiteboardId}
              lexiconSubTab={lexiconSubTab}
              onLexiconSubTabChange={setLexiconSubTab}
              openTopicById={openTopicById}
              openNoteWithMargin={openNoteWithMargin}
              openWhiteboardById={openWhiteboardById}
              openGraphModal={() => setGraphOpen(true)}
              openSystemSection={openSystemSection}
              openPalette={openPalette}
              openCaptureModal={openCaptureModal}
              openTrash={() => setTrashOpen(true)}
              toast={toast}
            />
          </main>

          {showChrome && isMobileViewport && store.mode !== 'system' && (
            <FloatingLearningDock
              mode={store.mode}
              onMode={store.setMode}
              onPrefetchMode={prefetchWorkspace}
              dueCount={todayFlow.calmBadgeCount}
              todayQuotaMet={todayFlow.quotaMet && !todayFlow.continueBeyondQuota}
            />
          )}
        </div>

        {!effectiveDrawerPinned && knowledgeDrawerNode}

        {chordPresence.mounted && (
          <div
            className="chord-hud mono"
            data-state={chordPresence.state}
            role="status"
            aria-live="polite"
          >
            <kbd>G</kbd>
            <span>R 精读 · D 日记 · W 白板 · M 复习 · L 词库 · S 设置</span>
          </div>
        )}

        <AppModals
          customizerOpen={customizerOpen}
          onCloseCustomizer={closeCustomizer}
          layout={layout}
          onUpdateLayout={updateLayout}
          onReorderMarginTabs={reorderMarginTabs}
          onApplyPreset={applyPreset}
          onResetLayout={resetLayout}
          paletteOpen={paletteOpen}
          paletteTab={paletteTab}
          activeMode={store.mode}
          onClosePalette={closePalette}
          onNavigate={store.setMode}
          commandOptions={commandOptions}
          recentVisits={store.recentVisits}
          onOpenTopic={openTopicById}
          onOpenNote={openNoteWithMargin}
          onOpenCard={openCardById}
          captureOpen={captureOpen}
          onCloseCapture={closeCapture}
          topics={snap.topics}
          activeHookTopicId={store.activeHookTopicId}
          onRefreshSnapshot={store.refreshSnapshot}
          trashOpen={trashOpen}
          onCloseTrash={closeTrash}
          onApplySnapshot={store.applyAuthoritativeSnapshot}
          onUndo={store.triggerUndo}
          historyTarget={historyTarget}
          onCloseHistory={closeHistory}
          graphOpen={graphOpen}
          onCloseGraph={closeGraph}
          notes={snap.notes}
          cards={store.cards}
          onOpenWhiteboard={openWhiteboardById}
          toast={toast}
        />

        <PinnedCardLayer
          pinboard={pinboard}
          notes={snap.notes}
          extracts={snap.extracts}
          topics={snap.topics}
          suppressMobileBar={effectiveDrawerOpen}
          onOpenTopic={openTopicById}
          onOpenNote={openNoteWithMargin}
          onOpenWhiteboard={openWhiteboardById}
          onRefreshSnapshot={store.refreshSnapshot}
          toast={toast}
        />

        {store.authModalOpen && store.authStatus && requiresHostedSignIn(store.authStatus) && (
          <Suspense fallback={null}>
            <AuthModal
              authStatus={store.authStatus}
              onAuthenticated={store.handleAuthSuccess}
              onClose={store.closeAuthModal}
            />
          </Suspense>
        )}

        {toastMounted && (
          <Suspense fallback={null}>
            <LazyToastHost theme={isDarkTheme ? 'dark' : 'light'} onReady={handleToastReady} />
          </Suspense>
        )}
      </div>
    </PinboardProvider>
  );
}

export default App;
