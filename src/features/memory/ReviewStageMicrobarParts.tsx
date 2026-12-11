import { ArrowLeft, ArrowRight, ChevronDown, Clock, Timer, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import {
  canStepHistoryBack,
  canStepHistoryForward,
  formatCountdownSec,
  stepReviewHistory,
  type ReviewHistoryStack,
} from '../../../shared/miniSystem.ts';
import type { Card } from '../../../shared/types.ts';
import { fmtIntervalDays, pct } from '../../ui/Formatters.ts';
import {
  formatTelemetryDifficulty,
  formatTelemetryRecall,
  formatTelemetryStability,
  formatTimerPillLabel,
  getSpeakButtonTitle,
  shouldShowTimerPill,
} from './reviewMicrobarHelpers.ts';
import { HORIZONS, KIND_LABELS } from './reviewUtils.ts';

export interface MicrobarSharedControlsBase {
  viewingHistory: boolean;
  historyStack: ReviewHistoryStack;
  onSetHistoryStack: (updater: ReviewHistoryStack | ((prev: ReviewHistoryStack) => ReviewHistoryStack)) => void;
  activeCard: Card | null;
  revealed: boolean;
  isSpeaking: boolean;
  autoSpeak: boolean;
  onSpeakCurrentCard: (card: Card | null, isRevealed: boolean) => void;
  onStopCardSpeech: () => void;
  timerRemainingSec: number | null;
  timerDone: boolean;
  onStopFocusTimer: () => void;
}

export interface MicrobarSharedControlsProps extends MicrobarSharedControlsBase {
  focusMode: boolean;
  betweenSpeakAndTimer?: ReactNode;
}

export function MicrobarSharedControls(props: MicrobarSharedControlsProps) {
  const { focusMode } = props;
  const desktopSpeakOnly = !focusMode;
  return (
    <>
      <div className="mem-tool-group mem-micro-desktop-only" role="group" aria-label="复习历史回看">
        <button
          type="button"
          className={`mem-tool-icon-btn${props.viewingHistory ? ' is-on' : ''}`}
          disabled={!canStepHistoryBack(props.historyStack)}
          title={focusMode ? '回看上一张 (⌥←)' : '回看上一张刚复习的卡片 (⌥←)'}
          aria-label={focusMode ? '回看上一张' : '复习历史后退'}
          onClick={() => props.onSetHistoryStack((prev) => stepReviewHistory(prev, -1))}
        >
          <ArrowLeft size={13} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="mem-tool-icon-btn"
          disabled={!canStepHistoryForward(props.historyStack)}
          title={focusMode ? '返回下一张 (⌥→)' : '沿复习足迹前进 (⌥→)'}
          aria-label={focusMode ? '返回下一张' : '复习历史前进'}
          onClick={() => props.onSetHistoryStack((prev) => stepReviewHistory(prev, 1))}
        >
          <ArrowRight size={13} strokeWidth={1.75} />
        </button>
      </div>
      <button
        type="button"
        className={`mem-tool-icon-btn${desktopSpeakOnly ? ' mem-micro-desktop-only' : ''}${props.isSpeaking ? ' is-on' : ''}`}
        disabled={!props.activeCard}
        title={getSpeakButtonTitle(props.isSpeaking, desktopSpeakOnly, props.autoSpeak)}
        aria-label={props.isSpeaking ? '停止朗读' : '朗读当前卡'}
        onClick={() => (props.isSpeaking ? props.onStopCardSpeech() : props.onSpeakCurrentCard(props.activeCard, props.revealed))}
      >
        {props.isSpeaking ? <VolumeX size={13} strokeWidth={1.75} /> : <Volume2 size={13} strokeWidth={1.75} />}
        {props.autoSpeak && <span className="mem-autospeak-dot" aria-hidden="true" />}
      </button>
      {props.betweenSpeakAndTimer}
      {shouldShowTimerPill(props.timerRemainingSec, props.timerDone) && (
        <button
          type="button"
          className={`mem-timer-pill mono tabular-nums${props.timerDone ? ' is-done' : ''}`}
          title={focusMode ? '单击停止专注倒计时' : '专注倒计时进行中，单击停止'}
          onClick={props.onStopFocusTimer}
        >
          <Timer size={12} strokeWidth={1.75} />
          <span>{formatTimerPillLabel(props.timerRemainingSec, focusMode, formatCountdownSec)}</span>
        </button>
      )}
    </>
  );
}

export interface MicrobarHorizonMenuBase {
  horizonSec: number;
  currentHorizonLabel: string;
  horizonMenuOpen: boolean;
  horizonPresence: { mounted: boolean; state: 'open' | 'closing' };
  horizonWrapRef: RefObject<HTMLDivElement | null>;
  onCancelHorizonClose: () => void;
  onScheduleHorizonClose: () => void;
  onSetHorizonMenuOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onHorizonSecChange: (sec: number) => void;
  onSetAdvOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
}

export interface MicrobarHorizonMenuProps extends MicrobarHorizonMenuBase {
  horizonNowLabel: string;
}

export function MicrobarHorizonMenu(props: MicrobarHorizonMenuProps) {
  return (
    <div
      ref={props.horizonWrapRef}
      className="mem-hover-wrap mem-micro-desktop-only"
      onMouseEnter={() => {
        props.onCancelHorizonClose();
        props.onSetHorizonMenuOpen(true);
      }}
      onMouseLeave={props.onScheduleHorizonClose}
    >
      <button
        type="button"
        className={`mem-tool-btn mem-horizon-trigger mono tabular-nums${props.horizonSec > 0 ? ' is-accent' : ''}${props.horizonMenuOpen ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={props.horizonMenuOpen}
        title="切换时间推演视野"
        onClick={() => {
          props.onCancelHorizonClose();
          props.onSetAdvOpen(false);
          props.onSetHorizonMenuOpen((v) => !v);
        }}
      >
        <Clock size={12} strokeWidth={1.75} />
        <span>{props.horizonSec === 0 ? props.horizonNowLabel : props.currentHorizonLabel}</span>
        <ChevronDown size={11} strokeWidth={1.75} className="mem-caret" />
      </button>
      {props.horizonPresence.mounted && (
        <div
          className="mem-hover-menu is-row"
          data-state={props.horizonPresence.state}
          role="menu"
          aria-label="时间推演视野选项"
          onMouseEnter={props.onCancelHorizonClose}
          onMouseLeave={props.onScheduleHorizonClose}
        >
          {HORIZONS.map((h) => (
            <button
              key={h.sec}
              type="button"
              role="menuitemradio"
              aria-checked={props.horizonSec === h.sec}
              className={`mem-hover-item mono tabular-nums${props.horizonSec === h.sec ? ' is-on' : ''}`}
              onClick={() => {
                props.onHorizonSecChange(h.sec);
                props.onSetHorizonMenuOpen(false);
              }}
            >
              {h.label}
            </button>
          ))}
        </div>
      )}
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
    <aside className="mini-card-data-float mono tabular-nums" aria-label="卡片实时数据浮窗">
      <div className="mini-data-float-head">
        <span>卡片数据 #{card.numeric_id}</span>
        <span>{KIND_LABELS[card.kind]}</span>
      </div>
      <div className="mini-data-float-grid">
        <div>
          <small>稳定度 S</small>
          <strong>{formatTelemetryStability(card.stability, fmtIntervalDays)}</strong>
        </div>
        <div>
          <small>提取率 R</small>
          <strong>{formatTelemetryRecall(card.reps, currentRecall, pct)}</strong>
        </div>
        <div>
          <small>难度 D</small>
          <strong>{formatTelemetryDifficulty(card.difficulty)}</strong>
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
