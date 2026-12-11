import {
  CalendarClock,
  FastForward,
  Keyboard,
  ListFilter,
  Maximize2,
  RotateCcw,
  Shuffle,
  Volume2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type { Card } from '../../../shared/types.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import {
  canShowMixRatioControls,
  canShowStreamMixControls,
  canShowTypeCheckToggle,
  computePopoverActionGuards,
  formatDrillCountSuffix,
  GRADE_MODE_OPTIONS,
  QUICK_CONSOLIDATE_PRESETS,
  STREAM_MIX_OPTIONS,
} from './reviewPopoverModel.ts';
import { FOCUS_TIMER_PRESETS, HORIZONS, MIX_RATIO_OPTIONS, type DrillMode } from './reviewUtils.ts';

export interface ReviewAdvancedPopoverProps {
  open: boolean;
  drillMode: DrillMode;
  sessionDrillCount: number;
  horizonSec: number;
  isCustomCardScope: boolean;
  streamMixMode: UnifiedStreamMode;
  cardsPerTopic: number;
  activeCard: Card | null;
  submitting: boolean;
  scheduling: boolean;
  advancing: boolean;
  gradeMode: MiniGradeMode;
  timerMinutes: number;
  timerRemainingSec: number | null;
  autoSpeak: boolean;
  typeCheckEnabled: boolean;
  retentionPct: number;
  onSelectDrillMode: (mode: DrillMode) => Promise<void> | void;
  onHorizonSecChange: (sec: number) => void;
  onChangeMixMode: (mode: UnifiedStreamMode) => void;
  onChangeCardsPerTopic: (ratio: number) => void;
  onScheduleInterval: (days: number, label?: string) => Promise<void> | void;
  onOpenIntervalPicker: () => void;
  onOpenResetConfirm: () => void;
  onOpenFormationDialog: () => void;
  onAdvanceCards: () => Promise<void> | void;
  onSelectGradeMode: (mode: MiniGradeMode) => void;
  onStartFocusTimer: (minutes: number) => void;
  onStopFocusTimer: () => void;
  onToggleAutoSpeak: () => void;
  onToggleTypeCheck: () => void;
  onEnterFocusScreen: () => void;
  onOpenEngineSettings?: () => void;
  onClose: () => void;
}

function PopoverToggleRow({
  icon,
  label,
  stateLabel,
  active,
  onClick,
}: {
  icon: ReactNode;
  label: ReactNode;
  stateLabel: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`mem-adv-toggle-row${active ? ' is-on' : ''}`}
      aria-pressed={active}
      onClick={onClick}
    >
      <span className="mem-adv-toggle-left">
        {icon}
        <span>{label}</span>
      </span>
      <span className="mono mem-hover-state">{stateLabel}</span>
    </button>
  );
}

export function ReviewAdvancedPopover({
  open,
  drillMode,
  sessionDrillCount,
  horizonSec,
  isCustomCardScope,
  streamMixMode,
  cardsPerTopic,
  activeCard,
  submitting,
  scheduling,
  advancing,
  gradeMode,
  timerMinutes,
  timerRemainingSec,
  autoSpeak,
  typeCheckEnabled,
  retentionPct,
  onSelectDrillMode,
  onHorizonSecChange,
  onChangeMixMode,
  onChangeCardsPerTopic,
  onScheduleInterval,
  onOpenIntervalPicker,
  onOpenResetConfirm,
  onOpenFormationDialog,
  onAdvanceCards,
  onSelectGradeMode,
  onStartFocusTimer,
  onStopFocusTimer,
  onToggleAutoSpeak,
  onToggleTypeCheck,
  onEnterFocusScreen,
  onOpenEngineSettings,
  onClose,
}: ReviewAdvancedPopoverProps) {
  const presence = usePresence(open, DURATION_MS.exit);
  if (!presence.mounted) return null;

  const guards = computePopoverActionGuards({ activeCard, submitting, scheduling });
  const selectModeAndClose = (mode: DrillMode) => {
    void onSelectDrillMode(mode);
    onClose();
  };

  return (
    <div className="mem-adv-popover" data-state={presence.state} role="dialog" aria-label="复习高级设置">
      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">队列与时间视野</span>
        </div>
        <div className="mem-adv-seg" role="group" aria-label="训练队列模式">
          <button type="button" className={drillMode === 'stream' ? 'is-on' : ''} onClick={() => selectModeAndClose('stream')}>
            实时流
          </button>
          <button type="button" className={drillMode === 'final_drill' ? 'is-on' : ''} onClick={() => selectModeAndClose('final_drill')}>
            错题巩固{formatDrillCountSuffix(sessionDrillCount)}
          </button>
          <button type="button" className={drillMode === 'random_test' ? 'is-on' : ''} onClick={() => selectModeAndClose('random_test')}>
            <Shuffle size={11} strokeWidth={1.75} /> 随机抽测
          </button>
        </div>

        <div className="mem-adv-subrow">
          <span className="mem-adv-sublabel">时间推演</span>
          <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label="时间视野">
            {HORIZONS.map((h) => (
              <button key={h.sec} type="button" className={horizonSec === h.sec ? 'is-on' : ''} onClick={() => onHorizonSecChange(h.sec)}>
                {h.label}
              </button>
            ))}
          </div>
        </div>

        {canShowStreamMixControls(drillMode, isCustomCardScope) && (
          <div className="mem-adv-subrow">
            <span className="mem-adv-sublabel">学习流构成</span>
            <div className="mem-adv-seg is-compact" role="group" aria-label="学习流构成">
              {STREAM_MIX_OPTIONS.map((opt) => (
                <button key={opt.mode} type="button" className={streamMixMode === opt.mode ? 'is-on' : ''} onClick={() => onChangeMixMode(opt.mode)}>
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {canShowMixRatioControls(drillMode, isCustomCardScope, streamMixMode) && (
          <div className="mem-adv-subrow">
            <span className="mem-adv-sublabel">卡片 : 阅读比例</span>
            <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label="混合流比例">
              {MIX_RATIO_OPTIONS.map((ratio) => (
                <button key={ratio} type="button" className={cardsPerTopic === ratio ? 'is-on' : ''} onClick={() => onChangeCardsPerTopic(ratio)}>
                  {ratio}:1
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">本卡与队列干预</span>
        </div>
        <div className="mem-adv-actions-grid">
          {QUICK_CONSOLIDATE_PRESETS.map((preset) => (
            <button
              key={preset.days}
              type="button"
              className="mem-adv-action"
              disabled={guards.disableConsolidate}
              onClick={() => {
                void onScheduleInterval(preset.days, preset.label);
                onClose();
              }}
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            className="mem-adv-action"
            disabled={guards.disableIntervalPicker}
            onClick={() => {
              onOpenIntervalPicker();
              onClose();
            }}
          >
            <CalendarClock size={12} strokeWidth={1.75} />
            <span>自选间隔<span className="mem-kbd-hint"> (J)</span></span>
          </button>
          <button
            type="button"
            className="mem-adv-action is-danger"
            disabled={guards.disableResetHistory}
            onClick={() => {
              onClose();
              onOpenResetConfirm();
            }}
          >
            <RotateCcw size={12} strokeWidth={1.75} />
            <span>重置履历</span>
          </button>
          <button
            type="button"
            className="mem-adv-action"
            onClick={() => {
              onOpenFormationDialog();
              onClose();
            }}
          >
            <ListFilter size={12} strokeWidth={1.75} />
            <span>队列编排与摊平</span>
          </button>
          <button
            type="button"
            className="mem-adv-action"
            disabled={advancing}
            onClick={() => {
              void onAdvanceCards();
              onClose();
            }}
          >
            <FastForward size={12} strokeWidth={1.75} />
            <span>{advancing ? '调入中…' : '提前预习'}</span>
          </button>
        </div>
      </section>

      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">评分、朗读与专注</span>
        </div>
        <div className="mem-adv-seg" role="group" aria-label="评分界面模式">
          {GRADE_MODE_OPTIONS.map((opt) => (
            <button key={opt.mode} type="button" className={gradeMode === opt.mode ? 'is-on' : ''} onClick={() => onSelectGradeMode(opt.mode)}>
              {opt.label}
            </button>
          ))}
        </div>

        <div className="mem-adv-subrow">
          <span className="mem-adv-sublabel">专注倒计时</span>
          <div className="mem-adv-timer-row mono tabular-nums">
            {FOCUS_TIMER_PRESETS.map((mins) => (
              <button
                key={mins}
                type="button"
                className={`mem-adv-chip${timerRemainingSec !== null && timerMinutes === mins ? ' is-on' : ''}`}
                onClick={() => onStartFocusTimer(mins)}
              >
                {mins}m
              </button>
            ))}
            {timerRemainingSec !== null && (
              <button type="button" className="mem-adv-chip is-stop" onClick={onStopFocusTimer}>
                停止
              </button>
            )}
          </div>
        </div>

        <PopoverToggleRow
          icon={<Volume2 size={12} strokeWidth={1.75} />}
          label="切卡自动朗读"
          stateLabel={autoSpeak ? '已开启' : '关闭'}
          active={autoSpeak}
          onClick={onToggleAutoSpeak}
        />
        {canShowTypeCheckToggle(activeCard) && (
          <PopoverToggleRow
            icon={<Keyboard size={12} strokeWidth={1.75} />}
            label={<>打字默写核对<span className="mem-kbd-hint"> (T)</span></>}
            stateLabel={typeCheckEnabled ? '已开启' : '关闭'}
            active={typeCheckEnabled}
            onClick={onToggleTypeCheck}
          />
        )}
        <PopoverToggleRow
          icon={<Maximize2 size={12} strokeWidth={1.75} />}
          label="全屏专注复习屏"
          stateLabel="进入"
          onClick={() => {
            onClose();
            onEnterFocusScreen();
          }}
        />
      </section>

      <section className="mem-adv-group is-footer">
        <div className="mem-adv-retention-row">
          <span className="mem-adv-retention-val mono tabular-nums">
            目标保留率 R*：<strong>{retentionPct}%</strong>
          </span>
          {onOpenEngineSettings && (
            <button
              type="button"
              className="btn-link mem-adv-settings-link"
              onClick={() => {
                onClose();
                onOpenEngineSettings();
              }}
            >
              去设置调整 →
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
