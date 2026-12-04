import { History, Scissors, Target } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { isEditableElement } from '../../lib/dom.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { ReviewCardCanvas } from './ReviewCardCanvas.tsx';
import {
  ReviewIntervalPicker,
  ReviewModalBundle,
  useReviewDialogState,
} from './ReviewDialogs.tsx';
import { ReviewInsightDrawer, type InsightTab } from './ReviewInsightDrawer.tsx';
import { FocusCardTelemetryFloat, ReviewStageMicrobar } from './ReviewStageMicrobar.tsx';
import {
  HORIZONS,
  resolveNonDefaultModePill,
  type ReviewStageProps,
} from './reviewUtils.ts';
import { useReviewSession } from './useReviewSession.ts';
import { useReviewShortcuts } from './useReviewShortcuts.ts';

export type { ReviewStageProps };

export function ReviewStage(props: ReviewStageProps) {
  const {
    topics,
    reviewScope,
    onClearScope,
    retention,
    onRetentionChange,
    horizonSec,
    onHorizonSecChange,
    todayReviewsCompleted,
    onRefreshSnapshot,
    onMutatedCards,
    onOpenTopic,
    onOpenNote,
    analytics = null,
    analyticsLoading = false,
    onEnsureAnalytics,
    onOpenEngineSettings,
    onReviewCardFromInsight,
    onReviewBranchFromInsight,
    onJumpHorizonFromInsight,
    onRefreshAllInsights,
    requestedInsightTab = null,
    requestedInsightSeq = 0,
    externalInspectedCardId = null,
    onExternalInspectedCardHandled,
    onNavigate,
    onUndo,
    toast,
  } = props;

  const session = useReviewSession(props);
  const dialogs = useReviewDialogState();

  // Top-level UI chrome state (microbar popovers, focus screen, insight drawer)
  const [focusScreen, setFocusScreen] = useState(false);
  const [horizonMenuOpen, setHorizonMenuOpen] = useState(false);
  const [cardMenuOpen, setCardMenuOpen] = useState(false);
  const [showFocusTelemetry, setShowFocusTelemetry] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [insightTab, setInsightTab] = useState<InsightTab | null>(null);
  const [insightWide, setInsightWide] = useState(false);
  const [manualInspectedCardId, setManualInspectedCardId] = useState<string | null>(null);
  const [focusCurveNonce, setFocusCurveNonce] = useState(0);

  const horizonPresence = usePresence(horizonMenuOpen, DURATION_MS.exit);
  const insightPresence = usePresence(Boolean(insightTab), DURATION_MS.exit);
  const lastInsightTabRef = useRef<InsightTab | null>(insightTab);
  if (insightTab) lastInsightTabRef.current = insightTab;
  const renderedInsightTab = insightTab ?? lastInsightTabRef.current;

  const horizonWrapRef = useRef<HTMLDivElement | null>(null);
  const advWrapRef = useRef<HTMLDivElement | null>(null);
  const horizonCloseTimerRef = useRef<number | null>(null);
  const handledInsightSeqRef = useRef(0);

  useEffect(() => {
    setCardMenuOpen(false);
    setShowFocusTelemetry(false);
  }, [session.activeCard?.id]);

  useEffect(() => {
    if (!focusScreen) setShowFocusTelemetry(false);
  }, [focusScreen]);

  const cancelHorizonClose = useCallback(() => {
    if (horizonCloseTimerRef.current !== null) {
      window.clearTimeout(horizonCloseTimerRef.current);
      horizonCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHorizonClose = useCallback(() => {
    cancelHorizonClose();
    horizonCloseTimerRef.current = window.setTimeout(() => {
      setHorizonMenuOpen(false);
      horizonCloseTimerRef.current = null;
    }, 160);
  }, [cancelHorizonClose]);

  useEffect(() => () => cancelHorizonClose(), [cancelHorizonClose]);

  useEffect(() => {
    if (!horizonMenuOpen && !advOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (horizonMenuOpen && horizonWrapRef.current && !horizonWrapRef.current.contains(target)) {
        setHorizonMenuOpen(false);
      }
      if (advOpen && advWrapRef.current && !advWrapRef.current.contains(target)) {
        setAdvOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [advOpen, horizonMenuOpen]);

  const handleToggleInsightDrawer = useCallback(() => {
    setInsightTab((prev) => {
      if (prev !== null) return null;
      const next: InsightTab = lastInsightTabRef.current ?? 'observatory';
      if (next === 'observatory' || next === 'topology') onEnsureAnalytics?.();
      return next;
    });
  }, [onEnsureAnalytics]);

  const handleSelectInsightTab = useCallback(
    (tab: InsightTab) => {
      setInsightTab(tab);
      if (tab === 'observatory' || tab === 'topology') onEnsureAnalytics?.();
    },
    [onEnsureAnalytics],
  );

  const openCardInObservatory = useCallback(
    (cardId: string) => {
      setManualInspectedCardId(cardId === session.activeCard?.id ? null : cardId);
      setFocusCurveNonce((n) => n + 1);
      setInsightTab('observatory');
      onEnsureAnalytics?.();
    },
    [session.activeCard?.id, onEnsureAnalytics],
  );

  useEffect(() => {
    if (!requestedInsightTab || !requestedInsightSeq) return;
    if (handledInsightSeqRef.current === requestedInsightSeq) return;
    handledInsightSeqRef.current = requestedInsightSeq;
    setInsightTab(requestedInsightTab);
    if (requestedInsightTab === 'observatory' || requestedInsightTab === 'topology') {
      onEnsureAnalytics?.();
    }
  }, [onEnsureAnalytics, requestedInsightSeq, requestedInsightTab]);

  useEffect(() => {
    if (!externalInspectedCardId) return;
    setManualInspectedCardId(
      externalInspectedCardId === session.activeCard?.id ? null : externalInspectedCardId,
    );
    setFocusCurveNonce((n) => n + 1);
    setInsightTab('observatory');
    onEnsureAnalytics?.();
    onExternalInspectedCardHandled?.();
  }, [
    session.activeCard?.id,
    externalInspectedCardId,
    onEnsureAnalytics,
    onExternalInspectedCardHandled,
  ]);

  const toggleTypeCheckWithFocus = useCallback(() => {
    session.setTypeCheckEnabled((v) => {
      const next = !v;
      if (next) requestAnimationFrame(() => session.typeInputRef.current?.focus());
      return next;
    });
  }, [session.setTypeCheckEnabled, session.typeInputRef]);

  useEffect(() => {
    if (!session.activeCard || session.revealed || session.activeTopicItem || session.activeCard.kind === 'occlusion') {
      return;
    }
    const onHintKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'h') return;
      if (document.querySelector('.scrim') || isEditableElement(e.target)) return;
      e.preventDefault();
      session.advanceHint();
    };
    window.addEventListener('keydown', onHintKey);
    return () => window.removeEventListener('keydown', onHintKey);
  }, [session.activeCard, session.activeTopicItem, session.advanceHint, session.revealed]);

  useReviewShortcuts({
    activeTopicItem: session.activeTopicItem,
    activeCard: session.activeCard,
    revealed: session.revealed,
    submitting: session.submitting,
    gradeMode: session.gradeMode,
    hasExternalUndo: Boolean(onUndo),
    localUndoDepth: session.localUndoDepth,
    historyStack: session.historyStack,
    advOpen,
    horizonMenuOpen,
    speechMenuOpen: cardMenuOpen,
    intervalPickerOpen: session.intervalPickerOpen,
    insightTab,
    focusScreen,
    isSpeaking: session.isSpeaking,
    typeInputRef: session.typeInputRef,
    onSetParamsTarget: dialogs.setParamsTarget,
    onSetMoveTarget: dialogs.setMoveTarget,
    onSetConfirmDoneTopic: dialogs.setConfirmDoneTopic,
    onDismissStreamTopic: session.handleDismissStreamTopic,
    onSkipStreamTopic: session.handleSkipStreamTopic,
    onLocalUndo: session.handleUndo,
    onToggleIntervalPicker: () => session.setIntervalPickerOpen((v) => !v),
    onCloseIntervalPicker: () => session.setIntervalPickerOpen(false),
    onOpenTopic,
    onSetHistoryStack: session.setHistoryStack,
    onCloseMenus: () => {
      setAdvOpen(false);
      setHorizonMenuOpen(false);
      setCardMenuOpen(false);
    },
    onCloseInsight: () => setInsightTab(null),
    onCloseFocusScreen: () => setFocusScreen(false),
    onReveal: () => session.setRevealed(true),
    onTriggerRating: session.triggerKeyboardRating,
    onEditCard: dialogs.setEditingCard,
    onSpeakCard: session.speakCurrentCard,
    onStopSpeech: session.stopCardSpeech,
    onToggleTypeCheck: (onEnabled) => {
      session.setTypeCheckEnabled((v) => {
        const next = !v;
        if (next) onEnabled();
        return next;
      });
    },
    onSkipCard: session.handleSkipForSession,
  });

  const retentionPct = Math.round(retention * 100);
  const currentHorizon = HORIZONS.find((h) => h.sec === horizonSec) ?? HORIZONS[0];
  const hasRipples = Boolean(session.lastOutcome && session.lastOutcome.ripples.length > 0);
  const effectiveInspectedCardId = manualInspectedCardId ?? session.activeCard?.id ?? null;
  const followingActiveCard =
    manualInspectedCardId === null ||
    (session.activeCard !== null && manualInspectedCardId === session.activeCard.id);
  const activeInsightTopicId = session.activeCard?.topic_id ?? session.activeTopicItem?.id ?? null;

  const nonDefaultModePill = resolveNonDefaultModePill({
    drillMode: session.drillMode,
    drillCount: session.sessionDrillEntries.length,
    reviewScopeKind: reviewScope?.kind,
    isCustomCardScope: session.isCustomCardScope,
    streamMixMode: session.streamMixMode,
    cardsPerTopic: session.cardsPerTopic,
    onClearDrill: () => void session.handleSelectDrillMode('stream'),
    onClearMix: () => session.handleChangeMixMode('cards'),
  });

  const hasAdvancedOverrides =
    session.drillMode !== 'stream' ||
    (!session.isCustomCardScope && session.streamMixMode !== 'cards') ||
    session.formationStrategy !== 'default' ||
    session.typeCheckEnabled ||
    session.timerRemainingSec !== null;

  const microbarPinned =
    horizonMenuOpen ||
    advOpen ||
    Boolean(insightTab) ||
    Boolean(reviewScope) ||
    Boolean(nonDefaultModePill) ||
    session.timerRemainingSec !== null ||
    session.timerDone ||
    session.isSpeaking;

  const { dualTrack } = session;

  return (
    <div className={`mem-stream-shell${focusScreen ? ' is-mini-focus-screen' : ''}`}>
      <div
        className="mem-progress-hairline"
        role="progressbar"
        aria-label="复习主轨与错题巩固进度"
        aria-valuenow={Math.round(dualTrack.blueCompletedPct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="mem-progress-blue"
          style={
            {
              '--progress': String(Math.max(0, Math.min(1, dualTrack.blueCompletedPct / 100))),
            } as CSSProperties
          }
        />
        {dualTrack.redDrillPct > 0 && (
          <div
            className="mem-progress-red"
            style={
              {
                '--progress': String(Math.max(0, Math.min(1, dualTrack.redDrillPct / 100))),
              } as CSSProperties
            }
          />
        )}
      </div>

      <div
        className={`mem-stage-grid${insightPresence.mounted ? ' has-insight' : ''}${insightPresence.mounted && insightWide ? ' is-insight-wide' : ''}`}
      >
        <div className="mem-stage-main">
          <ReviewStageMicrobar
        focusScreen={focusScreen}
        microbarPinned={microbarPinned}
        showFocusTelemetry={showFocusTelemetry}
        onToggleFocusTelemetry={() => setShowFocusTelemetry((v) => !v)}
        onEnterFocusScreen={() => {
          setAdvOpen(false);
          setHorizonMenuOpen(false);
          setInsightTab(null);
          setFocusScreen(true);
        }}
        onExitFocusScreen={() => setFocusScreen(false)}
        dualTrackRemaining={dualTrack.totalRemaining}
        reviewScope={reviewScope}
        onClearScope={onClearScope}
        nonDefaultModePill={nonDefaultModePill}
        horizonSec={horizonSec}
        currentHorizonLabel={currentHorizon.label}
        horizonMenuOpen={horizonMenuOpen}
        horizonPresence={horizonPresence}
        horizonWrapRef={horizonWrapRef}
        onCancelHorizonClose={cancelHorizonClose}
        onScheduleHorizonClose={scheduleHorizonClose}
        onSetHorizonMenuOpen={setHorizonMenuOpen}
        onHorizonSecChange={onHorizonSecChange}
        advOpen={advOpen}
        advWrapRef={advWrapRef}
        hasAdvancedOverrides={hasAdvancedOverrides}
        onSetAdvOpen={setAdvOpen}
        insightTab={insightTab}
        hasRipples={hasRipples}
        onToggleInsightDrawer={handleToggleInsightDrawer}
        activeCard={session.activeCard}
        revealed={session.revealed}
        viewingHistory={session.viewingHistory}
        historyStack={session.historyStack}
        onSetHistoryStack={session.setHistoryStack}
        isSpeaking={session.isSpeaking}
        autoSpeak={session.autoSpeak}
        onSetAutoSpeak={session.setAutoSpeak}
        onSpeakCurrentCard={session.speakCurrentCard}
        onStopCardSpeech={session.stopCardSpeech}
        timerMinutes={session.timerMinutes}
        timerRemainingSec={session.timerRemainingSec}
        timerDone={session.timerDone}
        onStartFocusTimer={session.startFocusTimer}
        onStopFocusTimer={session.stopFocusTimer}
        drillMode={session.drillMode}
        sessionDrillCount={session.sessionDrillEntries.length}
        isCustomCardScope={session.isCustomCardScope}
        streamMixMode={session.streamMixMode}
        cardsPerTopic={session.cardsPerTopic}
        submitting={session.submitting}
        scheduling={session.scheduling}
        advancing={session.advancing}
        gradeMode={session.gradeMode}
        typeCheckEnabled={session.typeCheckEnabled}
        retentionPct={retentionPct}
        onSelectDrillMode={session.handleSelectDrillMode}
        onClearRandomBranchDrill={() => {
          session.setDrillMode('stream');
          session.setDrillQueue([]);
        }}
        onChangeMixMode={session.handleChangeMixMode}
        onChangeCardsPerTopic={session.handleChangeCardsPerTopic}
        onScheduleInterval={session.handleScheduleInterval}
        onOpenIntervalPicker={() => session.setIntervalPickerOpen(true)}
        onOpenResetConfirm={() => dialogs.setConfirmResetOpen(true)}
        onOpenFormationDialog={() => dialogs.setFormationDialog({ open: true, tab: 'formation' })}
        onAdvanceCards={session.handleAdvanceCards}
        onSelectGradeMode={session.handleSelectGradeMode}
        onToggleTypeCheck={toggleTypeCheckWithFocus}
        onOpenEngineSettings={onOpenEngineSettings}
        toast={toast}
      />

      {session.viewingHistory && (
        <div className="mini-history-banner" role="status">
          <div className="mini-history-copy">
            <History size={13} strokeWidth={1.75} />
            <span>
              <strong>复习历史回看</strong> · 第 {session.historyStack.cursor + 1} /{' '}
              {session.historyStack.items.length} 张 · 可重读、调 1天/2天间隔或重置
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => session.setHistoryStack((prev) => ({ ...prev, cursor: -1 }))}
          >
            返回实时队列
          </button>
        </div>
      )}

      {session.drillMode === 'final_drill' && (
        <div className="sm18-drill-banner" role="status">
          <div className="sm18-drill-banner-copy">
            <Target size={13} strokeWidth={1.75} />
            <span>
              <strong>错题巩固演练</strong> · 剩余{' '}
              <span className="mono tabular-nums">{session.sessionDrillEntries.length}</span> 张 ·
              评 3/4 出列，评 1/2 回到队尾，不改变长期记忆间隔
            </span>
          </div>
          <div className="sm18-drill-banner-actions">
            {session.sessionDrillEntries.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => dialogs.setConfirmCutDrillsOpen(true)}
              >
                <Scissors size={12} strokeWidth={1.75} />
                <span>清空演练</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void session.handleSelectDrillMode('stream')}
            >
              返回实时流
            </button>
          </div>
        </div>
      )}

        <div className="mem-card-stage">
          {session.sessionFlow.fatigued &&
            !session.flowNudgeDismissed &&
            !session.viewingHistory &&
            session.activeCard && (
              <div className="mem-flow-nudge" role="status">
                <span>{session.sessionFlow.suggestion ?? '专注节奏放缓，可小憩 2 分钟或按需调整'}</span>
                <button
                  type="button"
                  className="mem-flow-nudge-dismiss"
                  aria-label="收起节奏提示"
                  onClick={() => session.setFlowNudgeDismissed(true)}
                >
                  稍后再说
                </button>
              </div>
            )}
          <ReviewCardCanvas
            streamLoading={session.streamLoading}
            activeTopicItem={session.activeTopicItem}
            activeCard={session.activeCard}
            pinnedCard={session.pinnedCard}
            topicBodyCache={session.topicBodyCache}
            topicTitleById={session.topicTitleById}
            sourceTopicTitle={session.sourceTopicTitle}
            topicActionBusy={session.topicActionBusy}
            revealed={session.revealed}
            submitting={session.submitting}
            scheduling={session.scheduling}
            retention={retention}
            currentRecall={session.currentRecall}
            isRwkv={session.isRwkv}
            gradeMode={session.gradeMode}
            drillMode={session.drillMode}
            sessionDrillCount={session.sessionDrillEntries.length}
            effectiveMixMode={session.effectiveMixMode}
            sessionReviewed={session.sessionReviewed}
            todayReviewsCompleted={todayReviewsCompleted}
            horizonSec={horizonSec}
            reviewScope={reviewScope}
            focusScreen={focusScreen}
            ratingPreview={session.ratingPreview}
            pressedRating={session.pressedRating}
            typeCheckEnabled={session.typeCheckEnabled}
            typedAnswer={session.typedAnswer}
            recallDiff={session.recallDiff}
            typeInputRef={session.typeInputRef}
            activeCard20Rules={session.activeCard20Rules}
            cardMenuOpen={cardMenuOpen}
            intervalPickerOpen={session.intervalPickerOpen}
            effectiveCanUndo={session.effectiveCanUndo}
            hintLevel={session.hintLevel}
            activeHint={session.activeHint}
            intervalPickerNode={
              <ReviewIntervalPicker
                open={session.intervalPickerOpen}
                activeDrillEntry={session.activeDrillEntry}
                choices={session.activeIntervalChoices}
                customScheduleDays={dialogs.customScheduleDays}
                scheduling={session.scheduling}
                onCustomScheduleDaysChange={dialogs.setCustomScheduleDays}
                onSchedule={session.handleScheduleInterval}
                onClose={() => session.setIntervalPickerOpen(false)}
              />
            }
            onSetCardMenuOpen={setCardMenuOpen}
            onReveal={() => session.setRevealed(true)}
            onAdvanceHint={session.advanceHint}
            onSubmitRating={session.submitRating}
            onToggleTypeCheck={toggleTypeCheckWithFocus}
            onTypedAnswerChange={session.setTypedAnswer}
            onSkipCard={session.handleSkipForSession}
            onToggleIntervalPicker={() => session.setIntervalPickerOpen((v) => !v)}
            onRunUndo={session.runUndo}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onSelectInsightTab={handleSelectInsightTab}
            onSetParamsTarget={dialogs.setParamsTarget}
            onSetMoveTarget={dialogs.setMoveTarget}
            onSetEditingCard={dialogs.setEditingCard}
            onSetTriageCard={dialogs.setTriageCard}
            onOpenResetConfirm={() => dialogs.setConfirmResetOpen(true)}
            onAdvanceStreamTopic={session.handleAdvanceStreamTopic}
            onDismissStreamTopic={session.handleDismissStreamTopic}
            onSkipStreamTopic={session.handleSkipStreamTopic}
            onSetConfirmDoneTopic={dialogs.setConfirmDoneTopic}
            onSelectDrillMode={session.handleSelectDrillMode}
            onHorizonSecChange={onHorizonSecChange}
            onClearScope={onClearScope}
            onNavigate={onNavigate}
          />
        </div>
        </div>

        {insightPresence.mounted && renderedInsightTab && (
          <ReviewInsightDrawer
            renderedTab={renderedInsightTab}
            presenceState={insightPresence.state}
            insightWide={insightWide}
            hasRipples={hasRipples}
            onSelectTab={handleSelectInsightTab}
            onToggleWide={() => setInsightWide((v) => !v)}
            onClose={() => setInsightTab(null)}
            sessionTelemetry={session.sessionTelemetry}
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            insightCards={session.insightCards}
            retention={retention}
            onRetentionChange={onRetentionChange}
            effectiveInspectedCardId={effectiveInspectedCardId}
            activeCardId={session.activeCard?.id ?? null}
            onInspectedCardChange={setManualInspectedCardId}
            focusCurveNonce={focusCurveNonce}
            followingActiveCard={followingActiveCard}
            onResetToActiveCard={() => setManualInspectedCardId(null)}
            activeInsightTopicId={activeInsightTopicId}
            lastOutcome={session.lastOutcome}
            activeCurve={session.activeCurve}
            onReviewCard={(card) => {
              if (onReviewCardFromInsight) onReviewCardFromInsight(card);
              else {
                session.setPinnedCard(card);
                session.setRevealed(false);
              }
            }}
            onReviewBranch={(id, title) => onReviewBranchFromInsight?.(id, title)}
            onJumpHorizon={(sec) => {
              if (onJumpHorizonFromInsight) onJumpHorizonFromInsight(sec);
              else onHorizonSecChange(sec);
            }}
            onOpenCardInObservatory={openCardInObservatory}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onRefreshAll={
              onRefreshAllInsights ??
              (async () => {
                await onRefreshSnapshot();
              })
            }
            toast={toast}
          />
        )}
      </div>

      {/* 仅在专注屏揭示答案后且用户主动切换开启时按需显示卡片记忆参数 */}
      {focusScreen && session.activeCard && session.revealed && showFocusTelemetry && (
        <FocusCardTelemetryFloat
          card={session.activeCard}
          currentRecall={session.currentRecall}
        />
      )}

      <ReviewModalBundle
        dialogs={dialogs}
        baseQueue={session.baseQueue}
        topics={topics}
        formationStrategy={session.formationStrategy}
        snoozing={session.snoozing}
        sessionDrillCount={session.sessionDrillEntries.length}
        onChangeStrategy={(next) => {
          session.setFormationStrategy(next);
          toast('已切换待学习列阵顺序');
        }}
        onJumpToCard={(card) => {
          session.setHistoryStack((prev) => ({ ...prev, cursor: -1 }));
          session.setPinnedCard(card);
          session.setRevealed(false);
        }}
        onExecuteMercySpread={(days) => session.handleSnoozeQueue(days)}
        onParamsMutated={async () => {
          onMutatedCards();
          await onRefreshSnapshot({ include_cards: true });
        }}
        onMoveElement={session.handleMoveElementFromStage}
        onCardEdited={session.handleCardEdited}
        onTriageResolved={session.handleTriageResolved}
        onConfirmReset={session.handleResetCard}
        onConfirmCutDrills={session.handleCutDrills}
        onConfirmDoneTopic={session.handleDoneStreamTopic}
        toast={toast}
      />
    </div>
  );
}
