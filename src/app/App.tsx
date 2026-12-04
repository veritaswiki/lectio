import { Library, Pin, Trash2, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RevisionEntityType } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { ReadingAtelier } from '../features/reading/ReadingAtelier.tsx';
import { CLIENT_EVENTS, subscribeClientEvent } from '../lib/clientEvents.ts';
import { flushOfflineReviewQueue, readOfflineReviewQueue } from '../lib/offlineReviewQueue.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import { BootSkeleton, CardLibrarySkeleton, FlashcardSkeleton } from '../ui/Skeleton.tsx';
import type { ToastFn, ToastOptions } from '../ui/Toast.tsx';
import {
  AppModals,
  prefetchCommandPalette,
  prefetchQuickCaptureModal,
  prefetchTrashDialog,
  type RevisionHistoryTarget,
} from './AppModals.tsx';
import { AppTopbar } from './AppTopbar.tsx';
import type { PaletteTab } from './CommandPalette.tsx';
import { FloatingLearningDock } from './FloatingLearningDock.tsx';
import type { UseAppCommandsOptions } from './useAppCommands.ts';
import { useAppShortcuts } from './useAppShortcuts.ts';
import { useAppViewport } from './useAppViewport.ts';
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  useLayoutConfig,
} from './useLayoutConfig.ts';
import { useReadingPrefs } from './useReadingPrefs.ts';
import { useStore, type WorkspaceMode } from './useStore.ts';

type ToastModule = typeof import('../ui/Toast.tsx');
let cachedToastModule: ToastModule | null = null;
let toastModulePromise: Promise<ToastModule> | null = null;

function loadToastModule(): Promise<ToastModule> {
  if (cachedToastModule) return Promise.resolve(cachedToastModule);
  if (!toastModulePromise) {
    toastModulePromise = import('../ui/Toast.tsx')
      .then((mod) => {
        cachedToastModule = mod;
        return mod;
      })
      .catch((err) => {
        toastModulePromise = null;
        throw err;
      });
  }
  return toastModulePromise;
}

const LazyToastHost = lazy(() =>
  loadToastModule().then((mod) => ({
    default: function LoadedToastHost({
      theme,
      onReady,
    }: {
      theme: 'light' | 'dark';
      onReady: (emit: ToastFn) => void;
    }) {
      useEffect(() => {
        onReady(mod.emitToast);
      }, [onReady]);
      return <mod.Toast theme={theme} />;
    },
  })),
);

const OfflineIndicator = lazy(() =>
  import('../ui/PWAControls.tsx').then((m) => ({ default: m.OfflineIndicator })),
);
const ResizeHandle = lazy(() =>
  import('../ui/ResizeHandle.tsx').then((m) => ({ default: m.ResizeHandle })),
);

const loadAuthModal = () =>
  import('../features/auth/AuthModal.tsx').then((m) => ({ default: m.AuthModal }));
const loadLibraryPanel = () =>
  import('../features/library/LibraryPanel.tsx').then((m) => ({ default: m.LibraryPanel }));
const loadMemoryView = () =>
  import('../features/memory/MemoryView.tsx').then((m) => ({ default: m.MemoryView }));
const loadLexiconStudio = () =>
  import('../features/studio/LexiconStudio.tsx').then((m) => ({ default: m.LexiconStudio }));
const loadSystemView = () =>
  import('../features/system/SystemView.tsx').then((m) => ({ default: m.SystemView }));

const AuthModal = lazy(loadAuthModal);
const LibraryPanel = lazy(loadLibraryPanel);
const MemoryView = lazy(loadMemoryView);
const LexiconStudio = lazy(loadLexiconStudio);
const SystemView = lazy(loadSystemView);

const WORKSPACE_PREFETCHERS: Partial<Record<WorkspaceMode, () => Promise<unknown>>> = {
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

function prefetchWorkspace(mode: WorkspaceMode): void {
  const loader = WORKSPACE_PREFETCHERS[mode];
  if (loader) prefetchOnce(`mode:${mode}`, loader);
}

function prefetchLibraryPanel(): void {
  prefetchOnce('panel:library', loadLibraryPanel);
}

function canIdlePrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return false;
  return true;
}

export function App() {
  const [toastMounted, setToastMounted] = useState(() => Boolean(cachedToastModule));
  const emitToastRef = useRef<ToastFn | null>(null);
  const pendingToastsRef = useRef<Array<[string, boolean | ToastOptions | undefined]>>([]);

  const handleToastReady = useCallback((emit: ToastFn) => {
    emitToastRef.current = emit;
    if (pendingToastsRef.current.length > 0) {
      const queued = pendingToastsRef.current.splice(0, pendingToastsRef.current.length);
      for (const [text, opts] of queued) {
        emit(text, opts);
      }
    }
  }, []);

  const toast = useCallback<ToastFn>((text, isErrorOrOpts) => {
    if (emitToastRef.current) {
      emitToastRef.current(text, isErrorOrOpts);
      return;
    }
    pendingToastsRef.current.push([text, isErrorOrOpts]);
    setToastMounted(true);
    void loadToastModule().catch(() => {});
  }, []);

  const [offlineBarNeeded, setOfflineBarNeeded] = useState(() => {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    return isOffline || readOfflineReviewQueue().length > 0;
  });

  useEffect(() => {
    if (offlineBarNeeded) return;
    const enable = () => setOfflineBarNeeded(true);
    const checkQueue = () => {
      if (readOfflineReviewQueue().length > 0) setOfflineBarNeeded(true);
    };
    window.addEventListener('offline', enable);
    const unsubQueue = subscribeClientEvent(CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED, checkQueue, {
      includeStorage: true,
    });
    return () => {
      window.removeEventListener('offline', enable);
      unsubQueue();
    };
  }, [offlineBarNeeded]);

  const store = useStore(toast);
  const { layout, updateLayout, reorderMarginTabs, applyPreset, resetLayout } = useLayoutConfig();
  const {
    prefs: readingPrefs,
    updatePrefs: updateReadingPrefs,
    resetPrefs: resetReadingPrefs,
  } = useReadingPrefs();

  const [zenMode, setZenMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteTab, setPaletteTab] = useState<PaletteTab>('commands');
  const [captureOpen, setCaptureOpen] = useState(false);
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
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

  const openTopicById = useCallback((id: string) => store.openTopic(id), [store.openTopic]);
  const openNoteWithMargin = useCallback(
    (id: string) => {
      store.openNote(id);
      updateLayout({ marginOpen: true });
    },
    [store.openNote, updateLayout],
  );
  const openCaptureModal = useCallback(() => setCaptureOpen(true), []);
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

  const isDarkTheme =
    store.theme === 'dark' ||
    (store.theme === 'auto' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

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
      toast,
    }),
    [
      effectiveDrawerOpen,
      effectiveDrawerPinned,
      isDarkTheme,
      layout,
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

  const showChrome = !zenMode || store.mode !== 'read';
  const drawerPresence = usePresence(showChrome && effectiveDrawerOpen, DURATION_MS.fast);
  const chordPresence = usePresence(chordPending, DURATION_MS.exit);

  // Lazily hydrate full cards list once the user enters Memory workspace or opens the Library drawer
  useEffect(() => {
    if (
      (store.mode === 'memory' || effectiveDrawerOpen) &&
      !store.cardsLoaded &&
      !store.cardsLoading
    ) {
      void store.refreshCards();
    }
  }, [effectiveDrawerOpen, store.mode, store.cardsLoaded, store.cardsLoading, store.refreshCards]);

  // Idle-time prefetch of high-frequency lazy chunks after initial paint settles (0ms ⌘K & navigation)
  const snapshotReady = Boolean(store.snapshot);
  const idleHasDueCards = Boolean(
    store.snapshot &&
      ((store.snapshot.stream.urgent_count ?? store.snapshot.stream.urgent_cards.length) +
        (store.snapshot.stream.unseen_count ?? store.snapshot.stream.unseen_cards.length) >
        0),
  );
  useEffect(() => {
    if (!snapshotReady || !canIdlePrefetch()) return;
    let idleId: number | null = null;
    const warm = () => {
      setToastMounted(true);
      void loadToastModule().catch(() => {});
      prefetchCommandPalette();
      if (supportsLibraryDrawer) prefetchLibraryPanel();
      if (idleHasDueCards) prefetchWorkspace('memory');
    };
    const timer = window.setTimeout(() => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(warm, { timeout: 3500 });
      } else {
        warm();
      }
    }, 2400);
    return () => {
      window.clearTimeout(timer);
      const win = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
    };
  }, [idleHasDueCards, snapshotReady, supportsLibraryDrawer]);

  const topicTitleById = useMemo(() => {
    const map = new Map<string, string>();
    const list = store.snapshot?.topics;
    if (list) {
      for (const t of list) map.set(t.id, t.title);
    }
    return map;
  }, [store.snapshot?.topics]);

  if (store.authChecking) return <BootSkeleton />;

  if (store.authStatus && store.authStatus.auth_mode !== 'off' && !store.authStatus.authenticated) {
    return (
      <>
        <Suspense fallback={<BootSkeleton />}>
          <AuthModal authStatus={store.authStatus} onAuthenticated={store.handleAuthSuccess} />
        </Suspense>
        {toastMounted && (
          <Suspense fallback={null}>
            <LazyToastHost theme={isDarkTheme ? 'dark' : 'light'} onReady={handleToastReady} />
          </Suspense>
        )}
      </>
    );
  }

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

  const dueCardsCount =
    (snap.stream.urgent_count ?? snap.stream.urgent_cards.length) +
    (snap.stream.unseen_count ?? snap.stream.unseen_cards.length);

  const knowledgeDrawerNode = supportsLibraryDrawer && drawerPresence.mounted && (
    <>
      {!effectiveDrawerPinned && (
        <div
          className="knowledge-drawer-scrim"
          data-state={drawerPresence.state}
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      <aside
        className={`knowledge-drawer${effectiveDrawerPinned ? ' is-pinned' : ''}`}
        data-state={drawerPresence.state}
        aria-label="资料库"
      >
        <div className="knowledge-drawer-head">
          <div className="knowledge-drawer-title">
            <Library size={14} strokeWidth={1.75} />
            <strong>资料库</strong>
            <span className="num">
              {fmtCompactCount(snap.topics.filter((t) => !t.is_folder).length)} 篇
            </span>
          </div>
          <div className="knowledge-drawer-actions">
            <button
              type="button"
              className={`icon-btn${effectiveDrawerPinned ? ' is-on' : ''}`}
              title={
                effectiveDrawerPinned
                  ? '取消固定侧栏（打开文章后自动收起）'
                  : '固定侧栏（分栏停靠并支持拖拽调宽）'
              }
              aria-label={effectiveDrawerPinned ? '取消固定侧栏' : '固定侧栏'}
              aria-pressed={effectiveDrawerPinned}
              onClick={toggleDrawerPin}
            >
              <Pin size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="收起资料库侧栏 (⌘\ / Esc)"
              aria-label="收起资料库侧栏"
              onClick={() => setDrawerOpen(false)}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="knowledge-drawer-body">
          <ErrorBoundary label="资料库">
            <Suspense fallback={<CardLibrarySkeleton />}>
              <LibraryPanel
                topics={snap.topics}
                extracts={snap.extracts}
                cards={store.cards}
                queue={snap.reading_queue}
                activeTopicId={store.mode === 'read' ? store.activeTopic?.id ?? null : null}
                activeCardId={store.mode === 'read' ? store.activeCard?.id ?? null : null}
                activeHookTopicId={store.activeHookTopicId}
                onOpenTopic={(id) => {
                  store.openTopic(id);
                  if (!effectiveDrawerPinned) setDrawerOpen(false);
                }}
                onSelectCard={(cardId, initialMode) => {
                  store.openCard(cardId, initialMode);
                  if (!effectiveDrawerPinned) setDrawerOpen(false);
                }}
                onPracticeCard={(card) => {
                  store.practiceCard(card);
                  if (!effectiveDrawerPinned) setDrawerOpen(false);
                }}
                onOpenHistory={openHistory}
                onUndo={store.triggerUndo}
                onRefreshSnapshot={store.refreshSnapshot}
                onRefreshCards={store.refreshCards}
                onCreateTopic={store.createTopic}
                onMoveTopic={store.moveTopic}
                onRenameTopic={async (id, title) => {
                  await store.patchTopicOptimistic(id, { title });
                  toast('已重命名');
                }}
                onPatchTopic={async (id, patch) => {
                  await store.patchTopicOptimistic(id, patch);
                }}
                onDuplicateTopic={store.duplicateTopic}
                onSetHookTopic={store.setActiveHookTopicId}
                onDeleteTopic={store.deleteTopic}
                onReviewBranch={(id, title) => {
                  store.setReviewScope({ id, title, kind: 'branch' });
                  store.setMode('memory');
                  if (!effectiveDrawerPinned) setDrawerOpen(false);
                  toast(`已锁定复习分支：${title}`);
                }}
                onRandomTestBranch={(id, title) => {
                  store.setReviewScope({ id, title, kind: 'random_branch' });
                  store.setMode('memory');
                  if (!effectiveDrawerPinned) setDrawerOpen(false);
                  toast(`已启动分支随机抽测 (F11)：${title}`);
                }}
                toast={toast}
              />
            </Suspense>
          </ErrorBoundary>
        </div>

        {store.trashCount > 0 && (
          <footer className="knowledge-drawer-foot" aria-label="垃圾箱">
            <button
              type="button"
              className={`drawer-foot-btn${trashOpen ? ' is-on' : ''}`}
              title={`打开垃圾箱（${fmtCompactCount(store.trashCount)} 项可恢复）`}
              aria-label="打开垃圾箱"
              onMouseEnter={prefetchTrashDialog}
              onClick={() => {
                setTrashOpen(true);
                if (!effectiveDrawerPinned) setDrawerOpen(false);
              }}
            >
              <Trash2 size={14} strokeWidth={1.75} />
              <span>垃圾箱</span>
              <span className="drawer-foot-count num">{fmtCompactCount(store.trashCount)}</span>
            </button>
          </footer>
        )}

        {effectiveDrawerPinned && (
          <Suspense fallback={null}>
            <ResizeHandle
              edge="right"
              label="拖拽调整资料库侧栏宽度（双击恢复默认）"
              value={layout.sidebarWidth}
              min={SIDEBAR_WIDTH_MIN}
              max={SIDEBAR_WIDTH_MAX}
              onChange={(sidebarWidth) => updateLayout({ sidebarWidth })}
              onDoubleClick={() => updateLayout({ sidebarWidth: SIDEBAR_WIDTH_DEFAULT })}
            />
          </Suspense>
        )}
      </aside>
    </>
  );

  return (
    <div
      className={[
        'app-shell',
        'is-sidebarless',
        zenMode && store.mode === 'read' ? 'is-zen' : '',
        effectiveDrawerPinned ? 'is-drawer-pinned' : '',
        store.mode === 'read' && readingScrolled && !paletteOpen ? 'is-reading-scrolled' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {effectiveDrawerPinned && knowledgeDrawerNode}

      <div className="app-main">
        {showChrome && (
          <AppTopbar
            mode={store.mode}
            drawerOpen={effectiveDrawerOpen}
            showDrawerToggle={supportsLibraryDrawer}
            dueCount={dueCardsCount}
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
            onOpenPalette={() => openPalette('commands')}
            onToggleTheme={() => store.setTheme(isDarkTheme ? 'light' : 'dark')}
            onPrefetchSystem={() => prefetchWorkspace('system')}
            onPrefetchCapture={prefetchQuickCaptureModal}
            onOpenCapture={openCaptureModal}
          />
        )}

        {offlineBarNeeded && (
          <Suspense fallback={null}>
            <OfflineIndicator onFlushQueue={handleFlushOfflineQueue} />
          </Suspense>
        )}

        <main key={store.mode} className="workspace-stage ui-view-enter">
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
            <ErrorBoundary label="系统设置">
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
                  onOpenTrash={() => setTrashOpen(true)}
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
        </main>

        {showChrome && isMobileViewport && store.mode !== 'system' && (
          <FloatingLearningDock
            mode={store.mode}
            onMode={store.setMode}
            onPrefetchMode={prefetchWorkspace}
            dueCount={dueCardsCount}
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
          <span>R 精读 · M 复习 · L 词库 · S 设置</span>
        </div>
      )}

      <AppModals
        customizerOpen={customizerOpen}
        onCloseCustomizer={() => setCustomizerOpen(false)}
        layout={layout}
        onUpdateLayout={updateLayout}
        onReorderMarginTabs={reorderMarginTabs}
        onApplyPreset={applyPreset}
        onResetLayout={resetLayout}
        paletteOpen={paletteOpen}
        paletteTab={paletteTab}
        onClosePalette={() => setPaletteOpen(false)}
        onNavigate={store.setMode}
        commandOptions={commandOptions}
        recentVisits={store.recentVisits}
        onOpenTopic={openTopicById}
        onOpenNote={openNoteWithMargin}
        onOpenCard={(id) => store.openCard(id)}
        captureOpen={captureOpen}
        onCloseCapture={() => setCaptureOpen(false)}
        topics={snap.topics}
        activeHookTopicId={store.activeHookTopicId}
        onRefreshSnapshot={store.refreshSnapshot}
        trashOpen={trashOpen}
        onCloseTrash={() => setTrashOpen(false)}
        onApplySnapshot={store.applyAuthoritativeSnapshot}
        onUndo={store.triggerUndo}
        historyTarget={historyTarget}
        onCloseHistory={() => setHistoryTarget(null)}
        toast={toast}
      />

      {toastMounted && (
        <Suspense fallback={null}>
          <LazyToastHost theme={isDarkTheme ? 'dark' : 'light'} onReady={handleToastReady} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
