import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Clock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { RefObject } from 'react';
import {
  canStepHistoryBack,
  canStepHistoryForward,
  formatCountdownSec,
  stepReviewHistory,
  type MiniGradeMode,
  type ReviewHistoryStack,
  type UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
import type { Card } from '../../../shared/types.ts';
import type { DailyQuotaOption, TodayFlowState } from '../../app/todayFlowModel.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { fmtIntervalDays, pct } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { ReviewAdvancedPopover } from './ReviewDialogs.tsx';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import { HORIZONS, KIND_LABELS, type DrillMode, type NonDefaultModePill } from './reviewUtils.ts';

export interface ReviewStageMicrobarProps {
  focusScreen: boolean;
  microbarPinned: boolean;
  showFocusTelemetry: boolean;
  onToggleFocusTelemetry: () => void;
  onEnterFocusScreen: () => void;
  onExitFocusScreen: () => void;
  dualTrackRemaining: number;
  todayFlow: TodayFlowState;
  dailyQuota: DailyQuotaOption;
  continueBeyondQuota: boolean;
  onChangeDailyQuota: (quota: number) => void;
  onToggleContinueBeyondQuota: (next: boolean) => void;
  reviewScope: ReviewScope | null;
  onClearScope: () => void;
  nonDefaultModePill: NonDefaultModePill | null;
  horizonSec: number;
  currentHorizonLabel: string;
  horizonMenuOpen: boolean;
  horizonPresence: { mounted: boolean; state: 'open' | 'closing' };
  horizonWrapRef: RefObject<HTMLDivElement | null>;
  onCancelHorizonClose: () => void;
  onScheduleHorizonClose: () => void;
  onSetHorizonMenuOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onHorizonSecChange: (sec: number) => void;
  advOpen: boolean;
  advWrapRef: RefObject<HTMLDivElement | null>;
  hasAdvancedOverrides: boolean;
  onSetAdvOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  insightTab: InsightTab | null;
  hasRipples: boolean;
  onToggleInsightDrawer: () => void;
  activeCard: Card | null;
  revealed: boolean;
  viewingHistory: boolean;
  historyStack: ReviewHistoryStack;
  onSetHistoryStack: (
    updater: ReviewHistoryStack | ((prev: ReviewHistoryStack) => ReviewHistoryStack),
  ) => void;
  isSpeaking: boolean;
  autoSpeak: boolean;
  onSetAutoSpeak: (updater: boolean | ((prev: boolean) => boolean)) => void;
  onSpeakCurrentCard: (card: Card | null, isRevealed: boolean) => void;
  onStopCardSpeech: () => void;
  timerMinutes: number;
  timerRemainingSec: number | null;
  timerDone: boolean;
  onStartFocusTimer: (minutes: number) => void;
  onStopFocusTimer: () => void;
  drillMode: DrillMode;
  sessionDrillCount: number;
  isCustomCardScope: boolean;
  streamMixMode: UnifiedStreamMode;
  cardsPerTopic: number;
  submitting: boolean;
  scheduling: boolean;
  advancing: boolean;
  gradeMode: MiniGradeMode;
  typeCheckEnabled: boolean;
  retentionPct: number;
  onSelectDrillMode: (mode: DrillMode) => Promise<void> | void;
  onClearRandomBranchDrill: () => void;
  onChangeMixMode: (mode: UnifiedStreamMode) => void;
  onChangeCardsPerTopic: (ratio: number) => void;
  onScheduleInterval: (days: number, label?: string) => Promise<void> | void;
  onOpenIntervalPicker: () => void;
  onOpenResetConfirm: () => void;
  onOpenFormationDialog: () => void;
  onAdvanceCards: () => Promise<void> | void;
  onSelectGradeMode: (mode: MiniGradeMode) => void;
  onToggleTypeCheck: () => void;
  onOpenEngineSettings?: () => void;
  toast: ToastFn;
}

export function ReviewStageMicrobar(props: ReviewStageMicrobarProps) {
  const memCopy = useWorkspaceCopy().memory;
  const {
    focusScreen,
    microbarPinned,
    showFocusTelemetry,
    onToggleFocusTelemetry,
    onEnterFocusScreen,
    onExitFocusScreen,
    dualTrackRemaining,
    todayFlow,
    dailyQuota,
    continueBeyondQuota,
    onChangeDailyQuota,
    onToggleContinueBeyondQuota,
    reviewScope,
    onClearScope,
    nonDefaultModePill,
    horizonSec,
    currentHorizonLabel,
    horizonMenuOpen,
    horizonPresence,
    horizonWrapRef,
    onCancelHorizonClose,
    onScheduleHorizonClose,
    onSetHorizonMenuOpen,
    onHorizonSecChange,
    advOpen,
    advWrapRef,
    hasAdvancedOverrides,
    onSetAdvOpen,
    insightTab,
    hasRipples,
    onToggleInsightDrawer,
    activeCard,
    revealed,
    viewingHistory,
    historyStack,
    onSetHistoryStack,
    isSpeaking,
    autoSpeak,
    onSetAutoSpeak,
    onSpeakCurrentCard,
    onStopCardSpeech,
    timerMinutes,
    timerRemainingSec,
    timerDone,
    onStartFocusTimer,
    onStopFocusTimer,
    drillMode,
    sessionDrillCount,
    isCustomCardScope,
    streamMixMode,
    cardsPerTopic,
    submitting,
    scheduling,
    advancing,
    gradeMode,
    typeCheckEnabled,
    retentionPct,
    onSelectDrillMode,
    onClearRandomBranchDrill,
    onChangeMixMode,
    onChangeCardsPerTopic,
    onScheduleInterval,
    onOpenIntervalPicker,
    onOpenResetConfirm,
    onOpenFormationDialog,
    onAdvanceCards,
    onSelectGradeMode,
    onToggleTypeCheck,
    onOpenEngineSettings,
    toast,
  } = props;

  const renderHistoryGroup = (compact: boolean) => (
    <div className="mem-tool-group mem-micro-desktop-only" role="group" aria-label="复习历史回看">
      <button
        type="button"
        className={`mem-tool-icon-btn${viewingHistory ? ' is-on' : ''}`}
        disabled={!canStepHistoryBack(historyStack)}
        title={compact ? '回看上一张 (⌥←)' : '回看上一张刚复习的卡片 (⌥←)'}
        aria-label={compact ? '回看上一张' : '复习历史后退'}
        onClick={() => onSetHistoryStack((prev) => stepReviewHistory(prev, -1))}
      >
        <ArrowLeft size={13} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="mem-tool-icon-btn"
        disabled={!canStepHistoryForward(historyStack)}
        title={compact ? '返回下一张 (⌥→)' : '沿复习足迹前进 (⌥→)'}
        aria-label={compact ? '返回下一张' : '复习历史前进'}
        onClick={() => onSetHistoryStack((prev) => stepReviewHistory(prev, 1))}
      >
        <ArrowRight size={13} strokeWidth={1.75} />
      </button>
    </div>
  );

  const renderSpeakButton = (desktopOnly: boolean) => (
    <button
      type="button"
      className={`mem-tool-icon-btn${desktopOnly ? ' mem-micro-desktop-only' : ''}${isSpeaking ? ' is-on' : ''}`}
      disabled={!activeCard}
      title={
        isSpeaking
          ? '停止朗读 (R)'
          : desktopOnly && autoSpeak
            ? '朗读当前卡 (R) · 自动朗读已开启'
            : '朗读当前卡 (R)'
      }
      aria-label={isSpeaking ? '停止朗读' : '朗读当前卡'}
      onClick={() => {
        if (isSpeaking) onStopCardSpeech();
        else onSpeakCurrentCard(activeCard, revealed);
      }}
    >
      {isSpeaking ? (
        <VolumeX size={13} strokeWidth={1.75} />
      ) : (
        <Volume2 size={13} strokeWidth={1.75} />
      )}
      {autoSpeak && <span className="mem-autospeak-dot" aria-hidden="true" />}
    </button>
  );

  const renderTimerPill = (focusMode: boolean) =>
    (timerRemainingSec !== null || timerDone) && (
      <button
        type="button"
        className={`mem-timer-pill mono tabular-nums${timerDone ? ' is-done' : ''}`}
        title={focusMode ? '单击停止专注倒计时' : '专注倒计时进行中，单击停止'}
        onClick={onStopFocusTimer}
      >
        <Timer size={12} strokeWidth={1.75} />
        <span>
          {timerRemainingSec !== null
            ? formatCountdownSec(timerRemainingSec)
            : focusMode
              ? '完成'
              : '已完成'}
        </span>
      </button>
    );

  const renderProgressIndicator = () => {
    if (todayFlow.todayFlowActive) {
      return (
        <>
          <span
            className="mem-micro-remain is-today-flow mono tabular-nums"
            data-today-flow-progress="true"
          >
            {todayFlow.continueBeyondQuota
              ? memCopy.extraPractice(dualTrackRemaining)
              : memCopy.todayProgress(todayFlow.effectiveTodayCompleted, todayFlow.dailyQuota)}
          </span>
          {todayFlow.continueBeyondQuota && (
            <button
              type="button"
              className="mem-mode-pill"
              title={memCopy.returnToTodayFlow}
              onClick={() => onToggleContinueBeyondQuota(false)}
            >
              <span>{memCopy.returnToTodayFlow}</span>
            </button>
          )}
        </>
      );
    }
    return (
      <span className="mem-micro-remain mono tabular-nums" data-today-flow-progress="true">
        {dualTrackRemaining > 0 ? memCopy.remaining(dualTrackRemaining) : memCopy.remainingZero}
      </span>
    );
  };

  if (focusScreen) {
    return (
      <div
        className={`mem-microbar-zone is-focus${timerRemainingSec !== null || timerDone || isSpeaking || showFocusTelemetry ? ' is-pinned' : ''}`}
        role="toolbar"
        aria-label="专注复习微栏"
      >
        <div className="mem-microbar is-focus">
          <div className="mem-microbar-left">{renderProgressIndicator()}</div>
          <div className="mem-microbar-controls">
            {renderHistoryGroup(true)}
            {renderSpeakButton(false)}
            {revealed && activeCard && (
              <button
                type="button"
                className={`mem-tool-btn${showFocusTelemetry ? ' is-on' : ''}`}
                aria-pressed={showFocusTelemetry}
                title="展开或隐藏卡片状态"
                onClick={onToggleFocusTelemetry}
              >
                <Activity size={12} strokeWidth={1.75} />
                <span>{memCopy.cardData}</span>
              </button>
            )}
            {renderTimerPill(true)}
            <button
              type="button"
              className="mem-tool-btn is-on"
              title={`${memCopy.exitFocus} (Esc)`}
              onClick={onExitFocusScreen}
            >
              <Minimize2 size={13} strokeWidth={1.75} />
              <span>{memCopy.exitFocus}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`mem-microbar-zone${microbarPinned ? ' is-pinned' : ''}`}
      role="toolbar"
      aria-label="复习控制栏"
    >
      <div className="mem-microbar">
        <div className="mem-microbar-left">
          {reviewScope && (
            <span className="mem-scope-pill">
              <span className="mem-scope-text">
                {reviewScope.kind === 'random_branch'
                  ? '分支抽测'
                  : reviewScope.kind === 'neural'
                    ? '关联复习'
                    : '范围'}
                · {reviewScope.title}
              </span>
              <button
                type="button"
                className="mem-scope-clear"
                aria-label="退出子集范围"
                onClick={() => {
                  if (reviewScope.kind === 'random_branch') onClearRandomBranchDrill();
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
                aria-label="返回今日复习"
                title="返回今日复习"
                onClick={nonDefaultModePill.onClear}
              >
                ×
              </button>
            </span>
          )}

          {renderProgressIndicator()}
        </div>

        <div className="mem-microbar-controls">
          <div
            ref={horizonWrapRef}
            className="mem-hover-wrap mem-micro-desktop-only"
            onMouseEnter={() => {
              onCancelHorizonClose();
              onSetHorizonMenuOpen(true);
            }}
            onMouseLeave={onScheduleHorizonClose}
          >
            <button
              type="button"
              className={`mem-tool-btn mem-horizon-trigger mono tabular-nums${horizonSec > 0 ? ' is-accent' : ''}${horizonMenuOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={horizonMenuOpen}
              title="预习未来到期内容"
              onClick={() => {
                onCancelHorizonClose();
                onSetAdvOpen(false);
                onSetHorizonMenuOpen((v) => !v);
              }}
            >
              <Clock size={12} strokeWidth={1.75} />
              <span>{horizonSec === 0 ? memCopy.horizonNow : currentHorizonLabel}</span>
              <ChevronDown size={11} strokeWidth={1.75} className="mem-caret" />
            </button>
            {horizonPresence.mounted && (
              <div
                className="mem-hover-menu is-row"
                data-state={horizonPresence.state}
                role="menu"
                aria-label="预习时间范围"
                onMouseEnter={onCancelHorizonClose}
                onMouseLeave={onScheduleHorizonClose}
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
                      onSetHorizonMenuOpen(false);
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
            aria-label="打开或关闭复习洞察抽屉"
            title="复习洞察（统计 / 关系图 / 记忆曲线）"
            onClick={onToggleInsightDrawer}
          >
            <Activity size={13} strokeWidth={1.75} />
            <span>{memCopy.insightBtn}</span>
            {hasRipples && <span className="mem-ripple-dot" aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="mem-tool-icon-btn mem-micro-desktop-only"
            title="进入全屏专注复习屏"
            aria-label="进入全屏专注复习屏"
            onClick={onEnterFocusScreen}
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
                onSetHorizonMenuOpen(false);
                onSetAdvOpen((v) => !v);
              }}
            >
              <MoreHorizontal size={14} strokeWidth={1.75} />
              {hasAdvancedOverrides && <span className="mem-adv-dot" aria-hidden="true" />}
            </button>

            <ReviewAdvancedPopover
              open={advOpen}
              dailyQuota={dailyQuota}
              continueBeyondQuota={continueBeyondQuota}
              onChangeDailyQuota={onChangeDailyQuota}
              onToggleContinueBeyondQuota={onToggleContinueBeyondQuota}
              drillMode={drillMode}
              sessionDrillCount={sessionDrillCount}
              horizonSec={horizonSec}
              isCustomCardScope={isCustomCardScope}
              streamMixMode={streamMixMode}
              cardsPerTopic={cardsPerTopic}
              activeCard={activeCard}
              submitting={submitting}
              scheduling={scheduling}
              advancing={advancing}
              gradeMode={gradeMode}
              timerMinutes={timerMinutes}
              timerRemainingSec={timerRemainingSec}
              autoSpeak={autoSpeak}
              typeCheckEnabled={typeCheckEnabled}
              retentionPct={retentionPct}
              onSelectDrillMode={onSelectDrillMode}
              onHorizonSecChange={onHorizonSecChange}
              onChangeMixMode={onChangeMixMode}
              onChangeCardsPerTopic={onChangeCardsPerTopic}
              onScheduleInterval={onScheduleInterval}
              onOpenIntervalPicker={onOpenIntervalPicker}
              onOpenResetConfirm={onOpenResetConfirm}
              onOpenFormationDialog={onOpenFormationDialog}
              onAdvanceCards={onAdvanceCards}
              onSelectGradeMode={onSelectGradeMode}
              onStartFocusTimer={onStartFocusTimer}
              onStopFocusTimer={onStopFocusTimer}
              onToggleAutoSpeak={() => {
                onSetAutoSpeak((v) => {
                  const next = !v;
                  toast(next ? '已开启切卡自动语音朗读' : '已关闭自动朗读');
                  if (!next) onStopCardSpeech();
                  return next;
                });
              }}
              onToggleTypeCheck={onToggleTypeCheck}
              onEnterFocusScreen={onEnterFocusScreen}
              onOpenEngineSettings={onOpenEngineSettings}
              onClose={() => onSetAdvOpen(false)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function FocusCardTelemetryFloat({
  card,
  currentRecall,
}: {
  card: Card;
  currentRecall: number | null;
}) {
  return (
    <aside className="mini-card-data-float mono tabular-nums" aria-label="卡片状态浮窗">
      <div className="mini-data-float-head">
        <span>卡片状态 #{card.numeric_id}</span>
        <span>{KIND_LABELS[card.kind]}</span>
      </div>
      <div className="mini-data-float-grid">
        <div>
          <small>记忆时长</small>
          <strong>{card.stability ? fmtIntervalDays(card.stability) : '新卡'}</strong>
        </div>
        <div>
          <small>记忆度</small>
          <strong>{card.reps === 0 ? '新卡' : pct(currentRecall)}</strong>
        </div>
        <div>
          <small>难度</small>
          <strong>{card.difficulty !== null ? card.difficulty.toFixed(1) : '-'}</strong>
        </div>
        <div>
          <small>复习 / 遗忘</small>
          <strong>
            {card.reps} / {card.lapses}
          </strong>
        </div>
      </div>
    </aside>
  );
}
