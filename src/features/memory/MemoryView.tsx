import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { Card, MemoryAnalyticsPayload, WorkspaceSnapshot } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { PushLocalUndoInput, ReviewScope, WorkspaceMode } from '../../app/useStore.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import { CardLibrarySkeleton, FlashcardSkeleton } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { ReviewStage } from './ReviewStage.tsx';

import type { MemorySubMode } from '../../app/useStore.ts';
export type { MemorySubMode };

type VisibleMemorySubMode = 'stream' | 'planner' | 'library';

const CardLibraryPanel = lazy(() =>
  import('./CardLibraryPanel.tsx').then((m) => ({ default: m.CardLibraryPanel })),
);
const PlannerStudio = lazy(() =>
  import('./PlannerStudio.tsx').then((m) => ({ default: m.PlannerStudio })),
);

export interface MemoryViewProps {
  snapshot: WorkspaceSnapshot;
  guestPreview?: boolean;
  subMode?: MemorySubMode;
  onSubModeChange?: (next: MemorySubMode) => void;
  cards: Card[];
  cardsLoaded?: boolean;
  cardsLoading: boolean;
  reviewScope: ReviewScope | null;
  onSetReviewScope: (scope: ReviewScope | null) => void;
  onClearScope: () => void;
  focusedCardId: string | null;
  onFocusedCardHandled: () => void;
  focusReviewCard: Card | null;
  onFocusReviewCardHandled: () => void;
  retention: number;
  onRetentionChange: (value: number) => void;
  horizonSec: number;
  onHorizonSecChange: (value: number) => void;
  onRefreshSnapshot: (opts?: { force_full?: boolean; include_cards?: boolean }) => Promise<unknown>;
  onRefreshCards: () => Promise<Card[]>;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenEngineSettings?: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  canUndo?: boolean;
  onUndo?: () => Promise<void> | void;
  onPushLocalUndo?: (entry: PushLocalUndoInput) => void;
  toast: ToastFn;
}

export function MemoryView({
  snapshot,
  guestPreview = false,
  subMode: controlledSubMode,
  onSubModeChange,
  cards,
  cardsLoaded = cards.length > 0,
  cardsLoading,
  reviewScope,
  onSetReviewScope,
  onClearScope,
  focusedCardId,
  onFocusedCardHandled,
  focusReviewCard,
  onFocusReviewCardHandled,
  retention,
  onRetentionChange,
  horizonSec,
  onHorizonSecChange,
  onRefreshSnapshot,
  onRefreshCards,
  onOpenTopic,
  onOpenNote,
  onOpenEngineSettings,
  onNavigate,
  canUndo,
  onUndo,
  onPushLocalUndo,
  toast,
}: MemoryViewProps) {
  const memCopy = useWorkspaceCopy().memory;
  const [internalSubMode, setInternalSubMode] = useState<MemorySubMode>('stream');
  const subMode = controlledSubMode ?? internalSubMode;
  const setSubMode = useCallback(
    (next: MemorySubMode) => {
      setInternalSubMode(next);
      onSubModeChange?.(next);
    },
    [onSubModeChange],
  );
  const [pendingReviewCard, setPendingReviewCard] = useState<Card | null>(null);
  const [analytics, setAnalytics] = useState<MemoryAnalyticsPayload | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [requestedInsightTab, setRequestedInsightTab] = useState<
    'observatory' | 'topology' | 'curve' | null
  >(null);
  const [requestedInsightSeq, setRequestedInsightSeq] = useState(0);
  const [externalInspectedCardId, setExternalInspectedCardId] = useState<string | null>(null);
  const analyticsReqRef = useRef(0);
  const analyticsDirtyRef = useRef(true);
  const hasLoadedAnalyticsRef = useRef(false);

  const loadAnalytics = useCallback(async () => {
    if (guestPreview) return;
    const reqId = ++analyticsReqRef.current;
    setAnalyticsLoading(true);
    try {
      const payload = await api.getMemoryAnalytics({ target_retention: retention });
      if (reqId === analyticsReqRef.current) {
        setAnalytics(payload);
        analyticsDirtyRef.current = false;
        hasLoadedAnalyticsRef.current = true;
      }
    } catch (err: unknown) {
      if (reqId === analyticsReqRef.current) {
        toast(errorMessage(err, '加载记忆观测数据失败'), true);
      }
    } finally {
      if (reqId === analyticsReqRef.current) {
        setAnalyticsLoading(false);
      }
    }
  }, [guestPreview, retention, toast]);

  useEffect(() => {
    if (focusedCardId) {
      setSubMode('library');
    }
  }, [focusedCardId, setSubMode]);

  useEffect(() => {
    if (focusReviewCard) {
      setSubMode('stream');
    }
  }, [focusReviewCard, setSubMode]);

  useEffect(() => {
    analyticsDirtyRef.current = true;
    if (hasLoadedAnalyticsRef.current) {
      void loadAnalytics();
    }
  }, [retention, loadAnalytics]);

  const ensureAnalytics = useCallback(() => {
    if (!cardsLoaded && !cardsLoading) {
      void onRefreshCards();
    }
    if ((!analytics || analyticsDirtyRef.current) && !analyticsLoading) {
      void loadAnalytics();
    }
  }, [analytics, analyticsLoading, cardsLoaded, cardsLoading, loadAnalytics, onRefreshCards]);

  useEffect(() => {
    if (subMode === 'observatory' || subMode === 'topology') {
      setRequestedInsightTab(subMode);
      setRequestedInsightSeq((seq) => seq + 1);
      setSubMode('stream');
      if (!cardsLoaded && !cardsLoading) {
        void onRefreshCards();
      }
      if (!analytics || analyticsDirtyRef.current) {
        void loadAnalytics();
      }
    }
  }, [analytics, cardsLoaded, cardsLoading, loadAnalytics, onRefreshCards, setSubMode, subMode]);

  const handleSwitchMode = (next: VisibleMemorySubMode) => {
    setSubMode(next);
    if (next === 'library') {
      if (!cardsLoaded && !cardsLoading) {
        void onRefreshCards();
      }
    }
  };

  const handleInspectCard = useCallback(
    (cardId: string) => {
      setExternalInspectedCardId(cardId);
      setRequestedInsightTab('observatory');
      setRequestedInsightSeq((seq) => seq + 1);
      setSubMode('stream');
      if (!cardsLoaded && !cardsLoading) {
        void onRefreshCards();
      }
      if (!analytics || analyticsDirtyRef.current) {
        void loadAnalytics();
      }
    },
    [analytics, cardsLoaded, cardsLoading, loadAnalytics, onRefreshCards, setSubMode],
  );

  const handleReviewBranch = useCallback(
    (scope: ReviewScope) => {
      onSetReviewScope(scope);
      setSubMode('stream');
      toast(`已锁定复习分支：${scope.title}`);
    },
    [onSetReviewScope, setSubMode, toast],
  );

  const handleJumpHorizon = useCallback(
    (nextHorizonSec: number) => {
      onHorizonSecChange(nextHorizonSec);
      setSubMode('stream');
    },
    [onHorizonSecChange, setSubMode],
  );

  const handleMutatedCards = useCallback(() => {
    analyticsDirtyRef.current = true;
  }, []);

  const handleRefreshAll = useCallback(async () => {
    analyticsDirtyRef.current = true;
    await Promise.all([
      onRefreshSnapshot({ force_full: true, include_cards: cardsLoaded }),
      loadAnalytics(),
    ]);
  }, [cardsLoaded, loadAnalytics, onRefreshSnapshot]);

  const activeFocusCard = focusReviewCard ?? pendingReviewCard;
  const effectiveEngineMode = snapshot.engine.effective_mode ?? snapshot.engine.active_mode;
  const visibleSubMode: VisibleMemorySubMode =
    subMode === 'planner' || subMode === 'library' ? subMode : 'stream';

  return (
    <div className={`mem-workspace${visibleSubMode === 'stream' ? ' is-stream' : ''}`}>
      <h1 className="sr-only">{memCopy.heading}</h1>
      <header className={`mem-head is-stream${visibleSubMode !== 'stream' ? ' has-divider' : ''}`}>
        <UiSegmentedControl<VisibleMemorySubMode>
          value={visibleSubMode}
          onValueChange={handleSwitchMode}
          aria-label={memCopy.heading}
          size="sm"
          className="mem-mode-seg"
          options={[
            { value: 'stream', label: memCopy.subStream },
            { value: 'planner', label: memCopy.subPlanner },
            { value: 'library', label: memCopy.subLibrary },
          ]}
        />
      </header>

      <div key={visibleSubMode} className="mem-body ui-view-enter">
        {visibleSubMode === 'stream' ? (
          <ReviewStage
            snapshotStream={snapshot.stream}
            guestPreview={guestPreview}
            topics={snapshot.topics}
            readingQueueCount={snapshot.reading_queue.length}
            engineMode={effectiveEngineMode}
            engineLatencyMs={snapshot.engine.last_latency_ms}
            undoDepth={snapshot.engine.undo_depth}
            reviewScope={reviewScope}
            onClearScope={onClearScope}
            focusReviewCard={activeFocusCard}
            onFocusReviewCardHandled={() => {
              if (focusReviewCard) onFocusReviewCardHandled();
              setPendingReviewCard(null);
            }}
            retention={retention}
            onRetentionChange={onRetentionChange}
            horizonSec={horizonSec}
            onHorizonSecChange={onHorizonSecChange}
            todayReviewsCompleted={snapshot.telemetry.today_reviews_completed}
            onRefreshSnapshot={onRefreshSnapshot}
            onMutatedCards={handleMutatedCards}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onInspectCard={handleInspectCard}
            onOpenEngineSettings={onOpenEngineSettings}
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            allCards={cards}
            onEnsureAnalytics={ensureAnalytics}
            onReviewCardFromInsight={(card) => {
              setPendingReviewCard(card);
              setSubMode('stream');
            }}
            onReviewBranchFromInsight={(topicId, title) =>
              handleReviewBranch({ id: topicId, title })
            }
            onJumpHorizonFromInsight={handleJumpHorizon}
            onRefreshAllInsights={handleRefreshAll}
            requestedInsightTab={requestedInsightTab}
            requestedInsightSeq={requestedInsightSeq}
            externalInspectedCardId={externalInspectedCardId}
            onExternalInspectedCardHandled={() => setExternalInspectedCardId(null)}
            onNavigate={onNavigate}
            canUndo={canUndo}
            onUndo={onUndo}
            onPushLocalUndo={onPushLocalUndo}
            toast={toast}
          />
        ) : visibleSubMode === 'planner' ? (
          <Suspense fallback={<FlashcardSkeleton />}>
            <PlannerStudio
              topics={snapshot.topics}
              onReviewBranch={handleReviewBranch}
              onOpenTopic={onOpenTopic}
              onRefreshSnapshot={onRefreshSnapshot}
              toast={toast}
            />
          </Suspense>
        ) : (
          <Suspense fallback={<CardLibrarySkeleton />}>
            <CardLibraryPanel
              cards={cards}
              cardsLoaded={cardsLoaded}
              loading={cardsLoading}
              engineMode={effectiveEngineMode}
              targetRetention={retention}
              focusedCardId={focusedCardId}
              onFocusedCardHandled={onFocusedCardHandled}
              onRefreshCards={onRefreshCards}
              onRefreshSnapshot={onRefreshSnapshot}
              onReviewCard={(card) => {
                setPendingReviewCard(card);
                setSubMode('stream');
              }}
              onInspectCard={handleInspectCard}
              onOpenTopic={onOpenTopic}
              onOpenNote={onOpenNote}
              onUndo={onUndo}
              toast={toast}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
