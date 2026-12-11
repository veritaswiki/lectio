import { useCallback, useState } from 'react';
import { computeDailySoftQuota, DEFAULT_DAILY_SOFT_QUOTA } from '../../../shared/todayFlow.ts';
import { ReviewCardCanvas } from './ReviewCardCanvas.tsx';
import {
  ReviewIntervalPicker,
  ReviewModalBundle,
  useReviewDialogState,
} from './ReviewDialogs.tsx';
import { ReviewInsightDrawer } from './ReviewInsightDrawer.tsx';
import {
  ReviewFinalDrillBanner,
  ReviewFlowNudgeBanner,
  ReviewHistoryBanner,
  ReviewProgressHairline,
  ReviewSoftQuotaBanner,
} from './ReviewStageBanners.tsx';
import { FocusCardTelemetryFloat, ReviewStageMicrobar } from './ReviewStageMicrobar.tsx';
import {
  computeHasAdvancedOverrides,
  computeMicrobarPinned,
} from './reviewStageChromeUtils.ts';
import {
  HORIZONS,
  resolveNonDefaultModePill,
  type ReviewStageProps,
} from './reviewUtils.ts';
import { useReviewSession } from './useReviewSession.ts';
import { useReviewShortcuts } from './useReviewShortcuts.ts';
import { useReviewStageChrome } from './useReviewStageChrome.ts';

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
  const chrome = useReviewStageChrome({
    activeCardId: session.activeCard?.id ?? null,
    activeCardKind: session.activeCard?.kind ?? null,
    revealed: session.revealed,
    hasActiveTopicItem: Boolean(session.activeTopicItem),
    advanceHint: session.advanceHint,
    onEnsureAnalytics,
    requestedInsightTab,
    requestedInsightSeq,
    externalInspectedCardId,
    onExternalInspectedCardHandled,
  });

  const toggleTypeCheckWithFocus = useCallback(() => {
    session.setTypeCheckEnabled((v) => {
      const next = !v;
      if (next) requestAnimationFrame(() => session.typeInputRef.current?.focus());
      return next;
    });
  }, [session.setTypeCheckEnabled, session.typeInputRef]);

  useReviewShortcuts({
    activeTopicItem: session.activeTopicItem,
    activeCard: session.activeCard,
    revealed: session.revealed,
    submitting: session.submitting,
    gradeMode: session.gradeMode,
    hasExternalUndo: Boolean(onUndo),
    localUndoDepth: session.localUndoDepth,
    historyStack: session.historyStack,
    advOpen: chrome.advOpen,
    horizonMenuOpen: chrome.horizonMenuOpen,
    speechMenuOpen: chrome.cardMenuOpen,
    intervalPickerOpen: session.intervalPickerOpen,
    insightTab: chrome.insightTab,
    focusScreen: chrome.focusScreen,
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
    onCloseMenus: chrome.closeMenus,
    onCloseInsight: () => chrome.setInsightTab(null),
    onCloseFocusScreen: () => chrome.setFocusScreen(false),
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

  const hasAdvancedOverrides = computeHasAdvancedOverrides({
    drillMode: session.drillMode,
    isCustomCardScope: session.isCustomCardScope,
    streamMixMode: session.streamMixMode,
    formationStrategy: session.formationStrategy,
    typeCheckEnabled: session.typeCheckEnabled,
    timerRemainingSec: session.timerRemainingSec,
  });

  const microbarPinned = computeMicrobarPinned({
    horizonMenuOpen: chrome.horizonMenuOpen,
    advOpen: chrome.advOpen,
    hasInsightTab: Boolean(chrome.insightTab),
    hasReviewScope: Boolean(reviewScope),
    hasNonDefaultModePill: Boolean(nonDefaultModePill),
    timerRemainingSec: session.timerRemainingSec,
    timerDone: session.timerDone,
    isSpeaking: session.isSpeaking,
  });

  const { dualTrack } = session;
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState(false);
  const dailyQuota = computeDailySoftQuota({
    completedToday: Math.max(todayReviewsCompleted, session.sessionReviewed),
    pendingCount: dualTrack.totalRemaining,
    softGoal: props.dailySoftQuota ?? DEFAULT_DAILY_SOFT_QUOTA,
  });

  return (
    <div className={`mem-stream-shell${chrome.focusScreen ? ' is-mini-focus-screen' : ''}`}>
      <ReviewProgressHairline
        blueCompletedPct={dualTrack.blueCompletedPct}
        redDrillPct={dualTrack.redDrillPct}
      />

      <div
        className={`mem-stage-grid${chrome.insightPresence.mounted ? ' has-insight' : ''}${chrome.insightPresence.mounted && chrome.insightWide ? ' is-insight-wide' : ''}`}
      >
        <div className="mem-stage-main">
          {session.viewingHistory && (
            <ReviewHistoryBanner
              cursor={session.historyStack.cursor}
              totalItems={session.historyStack.items.length}
              onExitHistory={() => session.setHistoryStack((prev) => ({ ...prev, cursor: -1 }))}
            />
          )}

          {session.drillMode === 'final_drill' && (
            <ReviewFinalDrillBanner
              remainingCount={session.sessionDrillEntries.length}
              onRequestCutDrills={() => dialogs.setConfirmCutDrillsOpen(true)}
              onExitDrill={() => void session.handleSelectDrillMode('stream')}
            />
          )}

          <div className="mem-card-stage">
            <ReviewStageMicrobar
              focusScreen={chrome.focusScreen}
              microbarPinned={microbarPinned}
              showFocusTelemetry={chrome.showFocusTelemetry}
              onToggleFocusTelemetry={() => chrome.setShowFocusTelemetry((v) => !v)}
              onEnterFocusScreen={chrome.enterFocusScreen}
              onExitFocusScreen={() => chrome.setFocusScreen(false)}
              dualTrackRemaining={dualTrack.totalRemaining}
              quotaCompletedToday={dailyQuota.completedToday}
              quotaSoftGoal={dailyQuota.softGoal}
              quotaGoalMet={dailyQuota.goalMet}
              reviewScope={reviewScope}
              onClearScope={onClearScope}
              nonDefaultModePill={nonDefaultModePill}
              horizonSec={horizonSec}
              currentHorizonLabel={currentHorizon.label}
              horizonMenuOpen={chrome.horizonMenuOpen}
              horizonPresence={chrome.horizonPresence}
              horizonWrapRef={chrome.horizonWrapRef}
              onCancelHorizonClose={chrome.cancelHorizonClose}
              onScheduleHorizonClose={chrome.scheduleHorizonClose}
              onSetHorizonMenuOpen={chrome.setHorizonMenuOpen}
              onHorizonSecChange={onHorizonSecChange}
              advOpen={chrome.advOpen}
              advWrapRef={chrome.advWrapRef}
              hasAdvancedOverrides={hasAdvancedOverrides}
              onSetAdvOpen={chrome.setAdvOpen}
              insightTab={chrome.insightTab}
              hasRipples={hasRipples}
              onToggleInsightDrawer={chrome.handleToggleInsightDrawer}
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

            {dailyQuota.goalMet &&
              !quotaBannerDismissed &&
              !session.viewingHistory &&
              Boolean(session.activeCard) && (
                <ReviewSoftQuotaBanner
                  completedToday={dailyQuota.completedToday}
                  softGoal={dailyQuota.softGoal}
                  onFinishToday={() => onNavigate('today')}
                  onContinueBonus={() => setQuotaBannerDismissed(true)}
                />
              )}

            {session.sessionFlow.fatigued &&
              !session.flowNudgeDismissed &&
              !session.viewingHistory &&
              Boolean(session.activeCard) && (
                <ReviewFlowNudgeBanner
                  suggestion={session.sessionFlow.suggestion}
                  onDismiss={() => session.setFlowNudgeDismissed(true)}
                />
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
              focusScreen={chrome.focusScreen}
              ratingPreview={session.ratingPreview}
              pressedRating={session.pressedRating}
              typeCheckEnabled={session.typeCheckEnabled}
              typedAnswer={session.typedAnswer}
              recallDiff={session.recallDiff}
              typeInputRef={session.typeInputRef}
              activeCard20Rules={session.activeCard20Rules}
              cardMenuOpen={chrome.cardMenuOpen}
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
              onSetCardMenuOpen={chrome.setCardMenuOpen}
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
              onSelectInsightTab={chrome.handleSelectInsightTab}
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

        {chrome.insightPresence.mounted && chrome.renderedInsightTab && (
          <ReviewInsightDrawer
            renderedTab={chrome.renderedInsightTab}
            presenceState={chrome.insightPresence.state}
            insightWide={chrome.insightWide}
            hasRipples={hasRipples}
            onSelectTab={chrome.handleSelectInsightTab}
            onToggleWide={() => chrome.setInsightWide((v) => !v)}
            onClose={() => chrome.setInsightTab(null)}
            sessionTelemetry={session.sessionTelemetry}
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            insightCards={session.insightCards}
            retention={retention}
            onRetentionChange={onRetentionChange}
            effectiveInspectedCardId={chrome.effectiveInspectedCardId}
            activeCardId={session.activeCard?.id ?? null}
            onInspectedCardChange={chrome.setManualInspectedCardId}
            focusCurveNonce={chrome.focusCurveNonce}
            followingActiveCard={chrome.followingActiveCard}
            onResetToActiveCard={() => chrome.setManualInspectedCardId(null)}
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
            onOpenCardInObservatory={chrome.openCardInObservatory}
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

      {chrome.focusScreen && session.activeCard && session.revealed && chrome.showFocusTelemetry && (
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
