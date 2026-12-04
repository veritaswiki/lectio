import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Clock,
  History,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Scissors,
  Target,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  canStepHistoryBack,
  canStepHistoryForward,
  formatCountdownSec,
  stepReviewHistory,
} from '../../../shared/miniSystem.ts';
import { isEditableElement } from '../../lib/dom.ts';
import { fmtIntervalDays, pct } from '../../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { ReviewCardCanvas } from './ReviewCardCanvas.tsx';
import {
  ReviewAdvancedPopover,
  ReviewIntervalPicker,
  ReviewModalBundle,
  useReviewDialogState,
} from './ReviewDialogs.tsx';
import { ReviewInsightDrawer, type InsightTab } from './ReviewInsightDrawer.tsx';
import {
  HORIZONS,
  KIND_LABELS,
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

  const renderHistoryGroup = (compact: boolean) => (
    <div className="mem-tool-group mem-micro-desktop-only" role="group" aria-label="复习历史回看">
      <button
        type="button"
        className={`mem-tool-icon-btn${session.viewingHistory ? ' is-on' : ''}`}
        disabled={!canStepHistoryBack(session.historyStack)}
        title={compact ? '回看上一张 (⌥←)' : '回看上一张刚复习的卡片 (⌥←)'}
        aria-label={compact ? '回看上一张' : '复习历史后退'}
        onClick={() => session.setHistoryStack((prev) => stepReviewHistory(prev, -1))}
      >
        <ArrowLeft size={13} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="mem-tool-icon-btn"
        disabled={!canStepHistoryForward(session.historyStack)}
        title={compact ? '返回下一张 (⌥→)' : '沿复习足迹前进 (⌥→)'}
        aria-label={compact ? '返回下一张' : '复习历史前进'}
        onClick={() => session.setHistoryStack((prev) => stepReviewHistory(prev, 1))}
      >
        <ArrowRight size={13} strokeWidth={1.75} />
      </button>
    </div>
  );

  const renderSpeakButton = (desktopOnly: boolean) => (
    <button
      type="button"
      className={`mem-tool-icon-btn${desktopOnly ? ' mem-micro-desktop-only' : ''}${session.isSpeaking ? ' is-on' : ''}`}
      disabled={!session.activeCard}
      title={
        session.isSpeaking
          ? '停止朗读 (R)'
          : desktopOnly && session.autoSpeak
            ? '朗读当前卡 (R) · 自动朗读已开启'
            : '朗读当前卡 (R)'
      }
      aria-label={session.isSpeaking ? '停止朗读' : '朗读当前卡'}
      onClick={() => {
        if (session.isSpeaking) session.stopCardSpeech();
        else session.speakCurrentCard(session.activeCard, session.revealed);
      }}
    >
      {session.isSpeaking ? (
        <VolumeX size={13} strokeWidth={1.75} />
      ) : (
        <Volume2 size={13} strokeWidth={1.75} />
      )}
      {session.autoSpeak && <span className="mem-autospeak-dot" aria-hidden="true" />}
    </button>
  );

  const renderTimerPill = (focusMode: boolean) =>
    (session.timerRemainingSec !== null || session.timerDone) && (
      <button
        type="button"
        className={`mem-timer-pill mono tabular-nums${session.timerDone ? ' is-done' : ''}`}
        title={focusMode ? '单击停止专注倒计时' : '专注倒计时进行中，单击停止'}
        onClick={session.stopFocusTimer}
      >
        <Timer size={12} strokeWidth={1.75} />
        <span>
          {session.timerRemainingSec !== null
            ? formatCountdownSec(session.timerRemainingSec)
            : focusMode
              ? '完成'
              : '已完成'}
        </span>
      </button>
    );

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

      {focusScreen ? (
        <div
          className={`mem-microbar-zone is-focus${session.timerRemainingSec !== null || session.timerDone || session.isSpeaking || showFocusTelemetry ? ' is-pinned' : ''}`}
          role="toolbar"
          aria-label="专注复习微栏"
        >
          <div className="mem-microbar is-focus">
            <div className="mem-microbar-left">
              <span className="mem-micro-remain mono tabular-nums">
                剩余 {dualTrack.totalRemaining}
              </span>
            </div>
            <div className="mem-microbar-controls">
              {renderHistoryGroup(true)}
              {renderSpeakButton(false)}
              {session.revealed && session.activeCard && (
                <button
                  type="button"
                  className={`mem-tool-btn${showFocusTelemetry ? ' is-on' : ''}`}
                  aria-pressed={showFocusTelemetry}
                  title="展开或隐藏当前卡片记忆参数"
                  onClick={() => setShowFocusTelemetry((v) => !v)}
                >
                  <Activity size={12} strokeWidth={1.75} />
                  <span>卡片数据</span>
                </button>
              )}
              {renderTimerPill(true)}
              <button
                type="button"
                className="mem-tool-btn is-on"
                title="退出专注全屏 (Esc)"
                onClick={() => setFocusScreen(false)}
              >
                <Minimize2 size={13} strokeWidth={1.75} />
                <span>退出专注</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className={`mem-microbar-zone${microbarPinned ? ' is-pinned' : ''}`}
          role="toolbar"
          aria-label="记忆流控制微栏"
        >
          <div className="mem-microbar">
            <div className="mem-microbar-left">
              {reviewScope && (
                <span className="mem-scope-pill">
                  <span className="mem-scope-text">
                    {reviewScope.kind === 'random_branch'
                      ? '分支抽测'
                      : reviewScope.kind === 'neural'
                        ? '神经流'
                        : '范围'}
                    · {reviewScope.title}
                  </span>
                  <button
                    type="button"
                    className="mem-scope-clear"
                    aria-label="退出子集范围"
                    onClick={() => {
                      if (reviewScope.kind === 'random_branch') {
                        session.setDrillMode('stream');
                        session.setDrillQueue([]);
                      }
                      onClearScope();
                    }}
                  >
                    ×
                  </button>
                </span>
              )}

              {nonDefaultModePill && (
                <span className={`mem-mode-pill ${nonDefaultModePill.tone}`}>
                  <span className="tabular-nums">{nonDefaultModePill.label}</span>
                  <button
                    type="button"
                    className="mem-mode-clear"
                    aria-label="返回默认实时记忆流"
                    title="一键返回默认实时流"
                    onClick={nonDefaultModePill.onClear}
                  >
                    ×
                  </button>
                </span>
              )}

              <span className="mem-micro-remain mono tabular-nums">
                剩余 {dualTrack.totalRemaining}
              </span>
            </div>

            <div className="mem-microbar-controls">
              <div
                ref={horizonWrapRef}
                className="mem-hover-wrap mem-micro-desktop-only"
                onMouseEnter={() => {
                  cancelHorizonClose();
                  setHorizonMenuOpen(true);
                }}
                onMouseLeave={scheduleHorizonClose}
              >
                <button
                  type="button"
                  className={`mem-tool-btn mem-horizon-trigger mono tabular-nums${horizonSec > 0 ? ' is-accent' : ''}${horizonMenuOpen ? ' is-open' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={horizonMenuOpen}
                  title="切换时间推演视野"
                  onClick={() => {
                    cancelHorizonClose();
                    setAdvOpen(false);
                    setHorizonMenuOpen((v) => !v);
                  }}
                >
                  <Clock size={12} strokeWidth={1.75} />
                  <span>{currentHorizon.label}</span>
                  <ChevronDown size={11} strokeWidth={1.75} className="mem-caret" />
                </button>
                {horizonPresence.mounted && (
                  <div
                    className="mem-hover-menu is-row"
                    data-state={horizonPresence.state}
                    role="menu"
                    aria-label="时间推演视野选项"
                    onMouseEnter={cancelHorizonClose}
                    onMouseLeave={scheduleHorizonClose}
                  >
                    {HORIZONS.map((h) => (
                      <button
                        key={h.sec}
                        type="button"
                        role="menuitemradio"
                        aria-checked={horizonSec === h.sec}
                        className={`mem-hover-item mono tabular-nums${horizonSec === h.sec ? ' is-on' : ''}`}
                        onClick={() => {
                          onHorizonSecChange(h.sec);
                          setHorizonMenuOpen(false);
                        }}
                      >
                        {h.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {renderHistoryGroup(false)}
              {renderSpeakButton(true)}
              {renderTimerPill(false)}

              <button
                type="button"
                className={`mem-tool-btn mem-insight-trigger${insightTab !== null ? ' is-on' : ''}`}
                aria-pressed={insightTab !== null}
                aria-label="打开或关闭记忆洞察抽屉"
                title="洞察（观测台 / 知识图谱 / 遗忘曲线）"
                onClick={handleToggleInsightDrawer}
              >
                <Activity size={13} strokeWidth={1.75} />
                <span>洞察</span>
                {hasRipples && <span className="mem-ripple-dot" aria-hidden="true" />}
              </button>

              <button
                type="button"
                className="mem-tool-icon-btn mem-micro-desktop-only"
                title="进入全屏专注复习屏"
                aria-label="进入全屏专注复习屏"
                onClick={() => {
                  setAdvOpen(false);
                  setHorizonMenuOpen(false);
                  setInsightTab(null);
                  setFocusScreen(true);
                }}
              >
                <Maximize2 size={13} strokeWidth={1.75} />
              </button>

              <div ref={advWrapRef} className="mem-hover-wrap">
                <button
                  type="button"
                  className={`mem-tool-icon-btn mem-micro-more-btn${advOpen ? ' is-on is-open' : ''}`}
                  aria-haspopup="dialog"
                  aria-expanded={advOpen}
                  aria-label="更多复习设置"
                  title="队列、评分、朗读与专注设置"
                  onClick={() => {
                    setHorizonMenuOpen(false);
                    setAdvOpen((v) => !v);
                  }}
                >
                  <MoreHorizontal size={14} strokeWidth={1.75} />
                  {hasAdvancedOverrides && <span className="mem-adv-dot" aria-hidden="true" />}
                </button>

                <ReviewAdvancedPopover
                  open={advOpen}
                  drillMode={session.drillMode}
                  sessionDrillCount={session.sessionDrillEntries.length}
                  horizonSec={horizonSec}
                  isCustomCardScope={session.isCustomCardScope}
                  streamMixMode={session.streamMixMode}
                  cardsPerTopic={session.cardsPerTopic}
                  activeCard={session.activeCard}
                  submitting={session.submitting}
                  scheduling={session.scheduling}
                  advancing={session.advancing}
                  gradeMode={session.gradeMode}
                  timerMinutes={session.timerMinutes}
                  timerRemainingSec={session.timerRemainingSec}
                  autoSpeak={session.autoSpeak}
                  typeCheckEnabled={session.typeCheckEnabled}
                  retentionPct={retentionPct}
                  onSelectDrillMode={session.handleSelectDrillMode}
                  onHorizonSecChange={onHorizonSecChange}
                  onChangeMixMode={session.handleChangeMixMode}
                  onChangeCardsPerTopic={session.handleChangeCardsPerTopic}
                  onScheduleInterval={session.handleScheduleInterval}
                  onOpenIntervalPicker={() => session.setIntervalPickerOpen(true)}
                  onOpenResetConfirm={() => dialogs.setConfirmResetOpen(true)}
                  onOpenFormationDialog={() =>
                    dialogs.setFormationDialog({ open: true, tab: 'formation' })
                  }
                  onAdvanceCards={session.handleAdvanceCards}
                  onSelectGradeMode={session.handleSelectGradeMode}
                  onStartFocusTimer={session.startFocusTimer}
                  onStopFocusTimer={session.stopFocusTimer}
                  onToggleAutoSpeak={() => {
                    session.setAutoSpeak((v) => {
                      const next = !v;
                      toast(next ? '已开启切卡自动语音朗读' : '已关闭自动朗读');
                      if (!next) session.stopCardSpeech();
                      return next;
                    });
                  }}
                  onToggleTypeCheck={toggleTypeCheckWithFocus}
                  onEnterFocusScreen={() => {
                    setInsightTab(null);
                    setFocusScreen(true);
                  }}
                  onOpenEngineSettings={onOpenEngineSettings}
                  onClose={() => setAdvOpen(false)}
                />
              </div>
            </div>
          </div>
        </div>
      )}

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

      <div
        className={`mem-stage-grid${insightPresence.mounted ? ' has-insight' : ''}${insightPresence.mounted && insightWide ? ' is-insight-wide' : ''}`}
      >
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
        <aside className="mini-card-data-float mono tabular-nums" aria-label="卡片实时数据浮窗">
          <div className="mini-data-float-head">
            <span>卡片数据 #{session.activeCard.numeric_id}</span>
            <span>{KIND_LABELS[session.activeCard.kind]}</span>
          </div>
          <div className="mini-data-float-grid">
            <div>
              <small>稳定度 S</small>
              <strong>
                {session.activeCard.stability
                  ? fmtIntervalDays(session.activeCard.stability)
                  : '新卡'}
              </strong>
            </div>
            <div>
              <small>提取率 R</small>
              <strong>
                {session.activeCard.reps === 0 ? '新卡' : pct(session.currentRecall)}
              </strong>
            </div>
            <div>
              <small>难度 D</small>
              <strong>
                {session.activeCard.difficulty !== null
                  ? session.activeCard.difficulty.toFixed(1)
                  : '-'}
              </strong>
            </div>
            <div>
              <small>复习 / 遗忘</small>
              <strong>
                {session.activeCard.reps} / {session.activeCard.lapses}
              </strong>
            </div>
          </div>
        </aside>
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
