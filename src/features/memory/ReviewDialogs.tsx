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
import { lazy, Suspense, useRef, useState } from 'react';
import type {
  MiniGradeMode,
  QueueFormationStrategy,
  UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
import type { FinalDrillEntry, Sm18IntervalChoice } from '../../../shared/supermemo18.ts';
import type { Card, Topic } from '../../../shared/types.ts';
import {
  ElementParametersDialog,
  type ElementParametersTarget,
} from '../../app/ElementParametersDialog.tsx';
import { MoveElementDialog, type MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { QueueFormationDialog } from './QueueFormationDialog.tsx';
import {
  FOCUS_TIMER_PRESETS,
  HORIZONS,
  MIX_RATIO_OPTIONS,
  type DrillMode,
  type FormationDialogState,
} from './reviewUtils.ts';

const LeechTriageDialog = lazy(() =>
  import('./LeechTriageDialog.tsx').then((m) => ({ default: m.LeechTriageDialog })),
);
const CardEditDialog = lazy(() =>
  import('./CardEditDialog.tsx').then((m) => ({ default: m.CardEditDialog })),
);

export function useReviewDialogState() {
  const [formationDialog, setFormationDialog] = useState<FormationDialogState>({
    open: false,
    tab: 'formation',
  });
  const [paramsTarget, setParamsTarget] = useState<ElementParametersTarget | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveElementTarget | null>(null);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [triageCard, setTriageCard] = useState<Card | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [confirmCutDrillsOpen, setConfirmCutDrillsOpen] = useState(false);
  const [confirmDoneTopic, setConfirmDoneTopic] = useState<Topic | null>(null);
  const [customScheduleDays, setCustomScheduleDays] = useState(7);

  return {
    formationDialog,
    setFormationDialog,
    paramsTarget,
    setParamsTarget,
    moveTarget,
    setMoveTarget,
    editingCard,
    setEditingCard,
    triageCard,
    setTriageCard,
    confirmResetOpen,
    setConfirmResetOpen,
    confirmCutDrillsOpen,
    setConfirmCutDrillsOpen,
    confirmDoneTopic,
    setConfirmDoneTopic,
    customScheduleDays,
    setCustomScheduleDays,
  };
}

export type ReviewDialogState = ReturnType<typeof useReviewDialogState>;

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
          <strong>您想选哪个复习间隔？</strong>（非破坏性重排，保持记忆稳定度）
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

  return (
    <div
      className="mem-adv-popover"
      data-state={presence.state}
      role="dialog"
      aria-label="复习高级设置"
    >
      <section className="mem-adv-group">
        <div className="mem-adv-group-head">
          <span className="mem-adv-group-title">队列与时间视野</span>
        </div>
        <div className="mem-adv-seg" role="group" aria-label="训练队列模式">
          <button
            type="button"
            className={drillMode === 'stream' ? 'is-on' : ''}
            onClick={() => {
              void onSelectDrillMode('stream');
              onClose();
            }}
          >
            实时流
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
          <span className="mem-adv-sublabel">时间推演</span>
          <div className="mem-adv-seg is-compact mono tabular-nums" role="group" aria-label="时间视野">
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
            <span className="mem-adv-sublabel">学习流构成</span>
            <div className="mem-adv-seg is-compact" role="group" aria-label="学习流构成">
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
                混合流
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
          <span className="mem-adv-group-title">本卡与队列干预</span>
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
          <button
            type="button"
            className={gradeMode === 'binary' ? 'is-on' : ''}
            onClick={() => onSelectGradeMode('binary')}
          >
            极简二档
          </button>
          <button
            type="button"
            className={gradeMode === 'classic' ? 'is-on' : ''}
            onClick={() => onSelectGradeMode('classic')}
          >
            四档精细 1–4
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

export interface ReviewModalBundleProps {
  dialogs: ReviewDialogState;
  baseQueue: Card[];
  topics: Topic[];
  formationStrategy: QueueFormationStrategy;
  snoozing: boolean;
  sessionDrillCount: number;
  onChangeStrategy: (next: QueueFormationStrategy) => void;
  onJumpToCard: (card: Card) => void;
  onExecuteMercySpread: (days: number) => Promise<void>;
  onParamsMutated: () => Promise<void>;
  onMoveElement: (target: MoveElementTarget, destinationParentId: string | null) => Promise<void>;
  onCardEdited: (updated: Card) => void;
  onTriageResolved: () => Promise<void>;
  onConfirmReset: () => Promise<void>;
  onConfirmCutDrills: () => void;
  onConfirmDoneTopic: (topic: Topic) => Promise<void>;
  toast: ToastFn;
}

export function ReviewModalBundle({
  dialogs,
  baseQueue,
  topics,
  formationStrategy,
  snoozing,
  sessionDrillCount,
  onChangeStrategy,
  onJumpToCard,
  onExecuteMercySpread,
  onParamsMutated,
  onMoveElement,
  onCardEdited,
  onTriageResolved,
  onConfirmReset,
  onConfirmCutDrills,
  onConfirmDoneTopic,
  toast,
}: ReviewModalBundleProps) {
  const {
    formationDialog,
    setFormationDialog,
    paramsTarget,
    setParamsTarget,
    moveTarget,
    setMoveTarget,
    editingCard,
    setEditingCard,
    triageCard,
    setTriageCard,
    confirmResetOpen,
    setConfirmResetOpen,
    confirmCutDrillsOpen,
    setConfirmCutDrillsOpen,
    confirmDoneTopic,
    setConfirmDoneTopic,
  } = dialogs;

  const editDialogOpenedRef = useRef(false);
  if (editingCard) editDialogOpenedRef.current = true;
  const triageDialogOpenedRef = useRef(false);
  if (triageCard) triageDialogOpenedRef.current = true;

  return (
    <>
      <QueueFormationDialog
        open={formationDialog.open}
        initialTab={formationDialog.tab}
        cards={baseQueue}
        topics={topics}
        strategy={formationStrategy}
        mercyBusy={snoozing}
        onChangeStrategy={onChangeStrategy}
        onJumpToCard={onJumpToCard}
        onExecuteMercySpread={onExecuteMercySpread}
        onClose={() => setFormationDialog((prev) => ({ ...prev, open: false }))}
      />

      <ElementParametersDialog
        target={paramsTarget}
        topics={topics}
        onClose={() => setParamsTarget(null)}
        onMutated={onParamsMutated}
        toast={toast}
      />

      <MoveElementDialog
        target={moveTarget}
        topics={topics}
        onMove={onMoveElement}
        onClose={() => setMoveTarget(null)}
      />

      {editDialogOpenedRef.current && (
        <Suspense fallback={null}>
          <CardEditDialog
            card={editingCard}
            onClose={() => setEditingCard(null)}
            onSaved={onCardEdited}
            toast={toast}
          />
        </Suspense>
      )}

      {triageDialogOpenedRef.current && (
        <Suspense fallback={null}>
          <LeechTriageDialog
            card={triageCard}
            onClose={() => setTriageCard(null)}
            onResolved={onTriageResolved}
            toast={toast}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={confirmResetOpen}
        danger
        title="重置此卡片的记忆履历？"
        confirmLabel="确认重置"
        message="将清空此卡片的全部复习稳定度与间隔记录，使其重新作为新卡开始学习。"
        onConfirm={onConfirmReset}
        onClose={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={confirmCutDrillsOpen}
        danger
        title="清空本轮错题巩固队列？"
        confirmLabel="确认清空"
        message={
          <>
            将清空当前 <strong>{sessionDrillCount}</strong> 张待巩固错题并返回实时记忆流（不会影响卡片的长期记忆调度记录）。
          </>
        }
        onConfirm={onConfirmCutDrills}
        onClose={() => setConfirmCutDrillsOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDoneTopic)}
        danger
        title="清空已消化正文并移出队列？"
        confirmLabel="确认消化清空"
        message={
          confirmDoneTopic
            ? `将清空「${confirmDoneTopic.title}」的原文正文并将其移出阅读队列；其下级摘录与卡片会完整保留。操作后可通过 ⌘Z 撤销。`
            : ''
        }
        onConfirm={async () => {
          if (confirmDoneTopic) {
            await onConfirmDoneTopic(confirmDoneTopic);
          }
        }}
        onClose={() => setConfirmDoneTopic(null)}
      />
    </>
  );
}
