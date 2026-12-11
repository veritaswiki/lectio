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
import { useRef, useState } from 'react';
import type {
  MiniGradeMode,
  QueueFormationStrategy,
  UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
import type { FinalDrillEntry, Sm18IntervalChoice } from '../../../shared/supermemo18.ts';
import type { Card, Topic } from '../../../shared/types.ts';
import { DAILY_QUOTA_PRESETS, type DailyQuotaOption } from '../../app/todayFlowModel.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import {
  FOCUS_TIMER_PRESETS,
  HORIZONS,
  MIX_RATIO_OPTIONS,
  type DrillMode,
} from './reviewUtils.ts';
import {
  ReviewModalBundle,
  useReviewDialogState,
  type ReviewDialogState,
  type ReviewModalBundleProps,
} from './ReviewModalBundle.tsx';

export {
  ReviewModalBundle,
  useReviewDialogState,
  type ReviewDialogState,
  type ReviewModalBundleProps,
};

export interface ReviewIntervalPickerProps {
  open: boolean;
  activeDrillEntry: FinalDrillEntry | null;
  choices: Sm18IntervalChoice[];
  customScheduleDays: number;
  scheduling: boolean;
  onCustomScheduleDaysChange: (days: number) => void;
  onSchedule: (days: number, label?: string) => Promise<void> | void;
  onClose: () => void;
}

export function ReviewIntervalPicker({
  open,
  activeDrillEntry,
  choices,
  customScheduleDays,
  scheduling,
  onCustomScheduleDaysChange,
  onSchedule,
  onClose,
}: ReviewIntervalPickerProps) {
  const presence = usePresence(open, DURATION_MS.exit);
  if (!presence.mounted) return null;

  return (
    <div
      className="sm18-interval-picker"
      data-state={presence.state}
      role="region"
      aria-label="复习间隔选择器"
    >
      <div className="sm18-interval-head">
        <span>
          <strong>选择下次复习时间</strong>（不重置已有进度）
          {activeDrillEntry ? ` · 演练第 ${activeDrillEntry.attempts} 轮` : ''}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭间隔选择器"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="sm18-interval-grid">
        {choices.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`sm18-interval-opt${opt.recommended ? ' is-rec' : ''}`}
            disabled={scheduling}
            onClick={() => void onSchedule(opt.days, opt.label)}
          >
            <span className="sm18-interval-opt-top">
              <strong>{opt.label}</strong>
              <span className="mono tabular-nums">{opt.days} 天</span>
            </span>
            <span className="sm18-interval-opt-sub">{opt.subtitle}</span>
          </button>
        ))}
      </div>
      <div className="sm18-interval-custom">
        <span className="muted-sm">自定义间隔（天）</span>
        <Stepper
          label="自定义复习天数"
          value={customScheduleDays}
          min={1}
          max={365}
          step={1}
          format={(v) => `${v}d`}
          onChange={onCustomScheduleDaysChange}
        />
        <button
          type="button"
          className="btn btn-sm btn-solid"
          disabled={scheduling}
          onClick={() => void onSchedule(customScheduleDays, '手动指定')}
        >
          {scheduling ? '排期中…' : `排至 ${customScheduleDays} 天后`}
        </button>
      </div>
    </div>
  );
}

export interface ReviewAdvancedPopoverProps {
  open: boolean;
  dailyQuota: DailyQuotaOption;
  continueBeyondQuota: boolean;
  onChangeDailyQuota: (quota: number) => void;
  onToggleContinueBeyondQuota: (next: boolean) => void;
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

export function ReviewAdvancedPopover({
  open,
  dailyQuota,
  continueBeyondQuota,
  onChangeDailyQuota,
  onToggleContinueBeyondQuota,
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
  const memCopy = useWorkspaceCopy().memory;
  const presence = usePresence(open, DURATION_MS.exit);
  if (!presence.mounted) return null;

  return (
    <div
      className="mem-adv-popover"
      data-state={presence.state}
      role="dialog"
      aria-label="复习高级设置"
    >
      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">今日目标与复习模式</span>
        </div>

        <div className="mem-adv-subrow">
          <span className="mem-adv-sublabel">{memCopy.dailyGoalLabel}</span>
          <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label={memCopy.dailyGoalLabel}>
            {DAILY_QUOTA_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-quota-preset={preset}
                className={dailyQuota === preset ? 'is-on' : ''}
                onClick={() => onChangeDailyQuota(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`mem-adv-toggle-row${continueBeyondQuota ? ' is-on' : ''}`}
          aria-pressed={continueBeyondQuota}
          onClick={() => onToggleContinueBeyondQuota(!continueBeyondQuota)}
        >
          <span className="mem-adv-toggle-left">
            <span>{memCopy.continueToggleLabel}</span>
          </span>
          <span className="mono mem-hover-state">{continueBeyondQuota ? '已开启' : '关闭'}</span>
        </button>

        <div className="mem-adv-seg" role="group" aria-label="复习模式">
          <button
            type="button"
            className={drillMode === 'stream' ? 'is-on' : ''}
            onClick={() => {
              void onSelectDrillMode('stream');
              onClose();
            }}
          >
            今日复习
          </button>
          <button
            type="button"
            className={drillMode === 'final_drill' ? 'is-on' : ''}
            onClick={() => {
              void onSelectDrillMode('final_drill');
              onClose();
            }}
          >
            错题巩固{sessionDrillCount > 0 ? ` (${sessionDrillCount})` : ''}
          </button>
          <button
            type="button"
            className={drillMode === 'random_test' ? 'is-on' : ''}
            onClick={() => {
              void onSelectDrillMode('random_test');
              onClose();
            }}
          >
            <Shuffle size={11} strokeWidth={1.75} /> 随机抽测
          </button>
        </div>

        <div className="mem-adv-subrow">
          <span className="mem-adv-sublabel">提前预习</span>
          <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label="预习时间范围">
            {HORIZONS.map((h) => (
              <button
                key={h.sec}
                type="button"
                className={horizonSec === h.sec ? 'is-on' : ''}
                onClick={() => onHorizonSecChange(h.sec)}
              >
                {h.label}
              </button>
            ))}
          </div>
        </div>

        {drillMode === 'stream' && !isCustomCardScope && (
          <div className="mem-adv-subrow">
            <span className="mem-adv-sublabel">复习内容</span>
            <div className="mem-adv-seg is-compact" role="group" aria-label="复习内容">
              <button
                type="button"
                className={streamMixMode === 'cards' ? 'is-on' : ''}
                onClick={() => onChangeMixMode('cards')}
              >
                纯卡片
              </button>
              <button
                type="button"
                className={streamMixMode === 'mixed' ? 'is-on' : ''}
                onClick={() => onChangeMixMode('mixed')}
              >
                混合复习
              </button>
              <button
                type="button"
                className={streamMixMode === 'topics' ? 'is-on' : ''}
                onClick={() => onChangeMixMode('topics')}
              >
                纯阅读
              </button>
            </div>
          </div>
        )}

        {drillMode === 'stream' && !isCustomCardScope && streamMixMode === 'mixed' && (
          <div className="mem-adv-subrow">
            <span className="mem-adv-sublabel">卡片 : 阅读比例</span>
            <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label="混合流比例">
              {MIX_RATIO_OPTIONS.map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  className={cardsPerTopic === ratio ? 'is-on' : ''}
                  onClick={() => onChangeCardsPerTopic(ratio)}
                >
                  {ratio}:1
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">当前卡片与排期</span>
        </div>
        <div className="mem-adv-actions-grid">
          <button
            type="button"
            className="mem-adv-action"
            disabled={!activeCard || submitting || scheduling}
            onClick={() => {
              void onScheduleInterval(1, '1天巩固');
              onClose();
            }}
          >
            1天巩固
          </button>
          <button
            type="button"
            className="mem-adv-action"
            disabled={!activeCard || submitting || scheduling}
            onClick={() => {
              void onScheduleInterval(2, '2天巩固');
              onClose();
            }}
          >
            2天巩固
          </button>
          <button
            type="button"
            className="mem-adv-action"
            disabled={!activeCard || submitting}
            onClick={() => {
              onOpenIntervalPicker();
              onClose();
            }}
          >
            <CalendarClock size={12} strokeWidth={1.75} />
            <span>
              自选间隔<span className="mem-kbd-hint"> (J)</span>
            </span>
          </button>
          <button
            type="button"
            className="mem-adv-action is-danger"
            disabled={!activeCard || submitting || scheduling || activeCard.reps === 0}
            onClick={() => {
              onClose();
              onOpenResetConfirm();
            }}
          >
            <RotateCcw size={12} strokeWidth={1.75} />
            <span>重置学习记录</span>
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
            <span>排序与分散排期</span>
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
          <button
            type="button"
            className={gradeMode === 'binary' ? 'is-on' : ''}
            onClick={() => onSelectGradeMode('binary')}
          >
            简洁二档
          </button>
          <button
            type="button"
            className={gradeMode === 'classic' ? 'is-on' : ''}
            onClick={() => onSelectGradeMode('classic')}
          >
            精细四档 1–4
          </button>
        </div>

        <div className="mem-adv-subrow">
          <span className="mem-adv-sublabel">专注倒计时</span>
          <div className="mem-adv-timer-row mono tabular-nums">
            {FOCUS_TIMER_PRESETS.map((mins) => {
              const isRunningThis = timerRemainingSec !== null && timerMinutes === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  className={`mem-adv-chip${isRunningThis ? ' is-on' : ''}`}
                  onClick={() => onStartFocusTimer(mins)}
                >
                  {mins}m
                </button>
              );
            })}
            {timerRemainingSec !== null && (
              <button
                type="button"
                className="mem-adv-chip is-stop"
                onClick={onStopFocusTimer}
              >
                停止
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          className={`mem-adv-toggle-row${autoSpeak ? ' is-on' : ''}`}
          aria-pressed={autoSpeak}
          onClick={onToggleAutoSpeak}
        >
          <span className="mem-adv-toggle-left">
            <Volume2 size={12} strokeWidth={1.75} />
            <span>切卡自动朗读</span>
          </span>
          <span className="mono mem-hover-state">{autoSpeak ? '已开启' : '关闭'}</span>
        </button>

        {(!activeCard || activeCard.kind !== 'occlusion') && (
          <button
            type="button"
            className={`mem-adv-toggle-row${typeCheckEnabled ? ' is-on' : ''}`}
            aria-pressed={typeCheckEnabled}
            onClick={onToggleTypeCheck}
          >
            <span className="mem-adv-toggle-left">
              <Keyboard size={12} strokeWidth={1.75} />
              <span>
                打字默写核对<span className="mem-kbd-hint"> (T)</span>
              </span>
            </span>
            <span className="mono mem-hover-state">{typeCheckEnabled ? '已开启' : '关闭'}</span>
          </button>
        )}

        <button
          type="button"
          className="mem-adv-toggle-row"
          onClick={() => {
            onClose();
            onEnterFocusScreen();
          }}
        >
          <span className="mem-adv-toggle-left">
            <Maximize2 size={12} strokeWidth={1.75} />
            <span>全屏专注复习屏</span>
          </span>
          <span className="mono mem-hover-state">进入</span>
        </button>
      </section>

      <section className="mem-adv-group is-footer">
        <div className="mem-adv-retention-row">
          <span className="mem-adv-retention-val mono tabular-nums">
            目标记住率：<strong>{retentionPct}%</strong>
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
