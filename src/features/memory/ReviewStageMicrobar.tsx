import { Activity, Maximize2, Minimize2, MoreHorizontal } from 'lucide-react';
import type { RefObject } from 'react';
import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { ReviewAdvancedPopover } from './ReviewDialogs.tsx';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  FocusCardTelemetryFloat,
  MicrobarHorizonMenu,
  MicrobarSharedControls,
  type MicrobarHorizonMenuBase,
  type MicrobarSharedControlsBase,
} from './ReviewStageMicrobarParts.tsx';
import { getScopeKindLabel, isFocusMicrobarPinned } from './reviewMicrobarHelpers.ts';
import type { DrillMode, NonDefaultModePill } from './reviewUtils.ts';

export { FocusCardTelemetryFloat };

export interface ReviewStageMicrobarProps extends MicrobarSharedControlsBase, MicrobarHorizonMenuBase {
  focusScreen: boolean;
  microbarPinned: boolean;
  showFocusTelemetry: boolean;
  onToggleFocusTelemetry: () => void;
  onEnterFocusScreen: () => void;
  onExitFocusScreen: () => void;
  dualTrackRemaining: number;
  reviewScope: ReviewScope | null;
  onClearScope: () => void;
  nonDefaultModePill: NonDefaultModePill | null;
  advOpen: boolean;
  advWrapRef: RefObject<HTMLDivElement | null>;
  hasAdvancedOverrides: boolean;
  insightTab: InsightTab | null;
  hasRipples: boolean;
  onToggleInsightDrawer: () => void;
  onSetAutoSpeak: (updater: boolean | ((prev: boolean) => boolean)) => void;
  timerMinutes: number;
  onStartFocusTimer: (minutes: number) => void;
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
  const remainText =
    props.dualTrackRemaining > 0 ? memCopy.remaining(props.dualTrackRemaining) : memCopy.remainingZero;

  if (props.focusScreen) {
    const pinned = isFocusMicrobarPinned({
      timerRemainingSec: props.timerRemainingSec,
      timerDone: props.timerDone,
      isSpeaking: props.isSpeaking,
      showFocusTelemetry: props.showFocusTelemetry,
    });
    return (
      <div className={`mem-microbar-zone is-focus${pinned ? ' is-pinned' : ''}`} role="toolbar" aria-label="专注复习微栏">
        <div className="mem-microbar is-focus">
          <div className="mem-microbar-left">
            <span className="mem-micro-remain mono tabular-nums">{remainText}</span>
          </div>
          <div className="mem-microbar-controls">
            <MicrobarSharedControls
              focusMode
              viewingHistory={props.viewingHistory}
              historyStack={props.historyStack}
              onSetHistoryStack={props.onSetHistoryStack}
              activeCard={props.activeCard}
              revealed={props.revealed}
              isSpeaking={props.isSpeaking}
              autoSpeak={props.autoSpeak}
              onSpeakCurrentCard={props.onSpeakCurrentCard}
              onStopCardSpeech={props.onStopCardSpeech}
              timerRemainingSec={props.timerRemainingSec}
              timerDone={props.timerDone}
              onStopFocusTimer={props.onStopFocusTimer}
              betweenSpeakAndTimer={
                props.revealed && props.activeCard ? (
                  <button
                    type="button"
                    className={`mem-tool-btn${props.showFocusTelemetry ? ' is-on' : ''}`}
                    aria-pressed={props.showFocusTelemetry}
                    title="展开或隐藏当前卡片记忆参数"
                    onClick={props.onToggleFocusTelemetry}
                  >
                    <Activity size={12} strokeWidth={1.75} />
                    <span>{memCopy.cardData}</span>
                  </button>
                ) : null
              }
            />
            <button
              type="button"
              className="mem-tool-btn is-on"
              title={`${memCopy.exitFocus} (Esc)`}
              onClick={props.onExitFocusScreen}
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
      className={`mem-microbar-zone${props.microbarPinned ? ' is-pinned' : ''}`}
      role="toolbar"
      aria-label="记忆流控制微栏"
    >
      <div className="mem-microbar">
        <div className="mem-microbar-left">
          {props.reviewScope && (
            <span className="mem-scope-pill">
              <span className="mem-scope-text">
                {getScopeKindLabel(props.reviewScope.kind)}· {props.reviewScope.title}
              </span>
              <button
                type="button"
                className="mem-scope-clear"
                aria-label="退出子集范围"
                onClick={() => {
                  if (props.reviewScope?.kind === 'random_branch') props.onClearRandomBranchDrill();
                  props.onClearScope();
                }}
              >
                ×
              </button>
            </span>
          )}
          {props.nonDefaultModePill && (
            <span className={`mem-mode-pill ${props.nonDefaultModePill.tone}`}>
              <span className="tabular-nums">{props.nonDefaultModePill.label}</span>
              <button
                type="button"
                className="mem-mode-clear"
                aria-label="返回默认实时记忆流"
                title="一键返回默认实时流"
                onClick={props.nonDefaultModePill.onClear}
              >
                ×
              </button>
            </span>
          )}
          <span className="mem-micro-remain mono tabular-nums">{remainText}</span>
        </div>

        <div className="mem-microbar-controls">
          <MicrobarHorizonMenu
            horizonSec={props.horizonSec}
            currentHorizonLabel={props.currentHorizonLabel}
            horizonNowLabel={memCopy.horizonNow}
            horizonMenuOpen={props.horizonMenuOpen}
            horizonPresence={props.horizonPresence}
            horizonWrapRef={props.horizonWrapRef}
            onCancelHorizonClose={props.onCancelHorizonClose}
            onScheduleHorizonClose={props.onScheduleHorizonClose}
            onSetHorizonMenuOpen={props.onSetHorizonMenuOpen}
            onHorizonSecChange={props.onHorizonSecChange}
            onSetAdvOpen={props.onSetAdvOpen}
          />
          <MicrobarSharedControls
            focusMode={false}
            viewingHistory={props.viewingHistory}
            historyStack={props.historyStack}
            onSetHistoryStack={props.onSetHistoryStack}
            activeCard={props.activeCard}
            revealed={props.revealed}
            isSpeaking={props.isSpeaking}
            autoSpeak={props.autoSpeak}
            onSpeakCurrentCard={props.onSpeakCurrentCard}
            onStopCardSpeech={props.onStopCardSpeech}
            timerRemainingSec={props.timerRemainingSec}
            timerDone={props.timerDone}
            onStopFocusTimer={props.onStopFocusTimer}
          />
          <button
            type="button"
            className={`mem-tool-btn mem-insight-trigger${props.insightTab !== null ? ' is-on' : ''}`}
            aria-pressed={props.insightTab !== null}
            aria-label="打开或关闭记忆洞察抽屉"
            title="洞察（观测台 / 知识图谱 / 遗忘曲线）"
            onClick={props.onToggleInsightDrawer}
          >
            <Activity size={13} strokeWidth={1.75} />
            <span>{memCopy.insightBtn}</span>
            {props.hasRipples && <span className="mem-ripple-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="mem-tool-icon-btn mem-micro-desktop-only"
            title="进入全屏专注复习屏"
            aria-label="进入全屏专注复习屏"
            onClick={props.onEnterFocusScreen}
          >
            <Maximize2 size={13} strokeWidth={1.75} />
          </button>
          <div ref={props.advWrapRef} className="mem-hover-wrap">
            <button
              type="button"
              className={`mem-tool-icon-btn mem-micro-more-btn${props.advOpen ? ' is-on is-open' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={props.advOpen}
              aria-label="更多复习设置"
              title="队列、评分、朗读与专注设置"
              onClick={() => {
                props.onSetHorizonMenuOpen(false);
                props.onSetAdvOpen((v) => !v);
              }}
            >
              <MoreHorizontal size={14} strokeWidth={1.75} />
              {props.hasAdvancedOverrides && <span className="mem-adv-dot" aria-hidden="true" />}
            </button>
            <ReviewAdvancedPopover
              open={props.advOpen}
              drillMode={props.drillMode}
              sessionDrillCount={props.sessionDrillCount}
              horizonSec={props.horizonSec}
              isCustomCardScope={props.isCustomCardScope}
              streamMixMode={props.streamMixMode}
              cardsPerTopic={props.cardsPerTopic}
              activeCard={props.activeCard}
              submitting={props.submitting}
              scheduling={props.scheduling}
              advancing={props.advancing}
              gradeMode={props.gradeMode}
              timerMinutes={props.timerMinutes}
              timerRemainingSec={props.timerRemainingSec}
              autoSpeak={props.autoSpeak}
              typeCheckEnabled={props.typeCheckEnabled}
              retentionPct={props.retentionPct}
              onSelectDrillMode={props.onSelectDrillMode}
              onHorizonSecChange={props.onHorizonSecChange}
              onChangeMixMode={props.onChangeMixMode}
              onChangeCardsPerTopic={props.onChangeCardsPerTopic}
              onScheduleInterval={props.onScheduleInterval}
              onOpenIntervalPicker={props.onOpenIntervalPicker}
              onOpenResetConfirm={props.onOpenResetConfirm}
              onOpenFormationDialog={props.onOpenFormationDialog}
              onAdvanceCards={props.onAdvanceCards}
              onSelectGradeMode={props.onSelectGradeMode}
              onStartFocusTimer={props.onStartFocusTimer}
              onStopFocusTimer={props.onStopFocusTimer}
              onToggleAutoSpeak={() => {
                props.onSetAutoSpeak((v) => {
                  const next = !v;
                  props.toast(next ? '已开启切卡自动语音朗读' : '已关闭自动朗读');
                  if (!next) props.onStopCardSpeech();
                  return next;
                });
              }}
              onToggleTypeCheck={props.onToggleTypeCheck}
              onEnterFocusScreen={props.onEnterFocusScreen}
              onOpenEngineSettings={props.onOpenEngineSettings}
              onClose={() => props.onSetAdvOpen(false)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
