import type { FinalDrillEntry, Sm18IntervalChoice } from '../../../shared/supermemo18.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import {
  ReviewAdvancedPopover,
  type ReviewAdvancedPopoverProps,
} from './ReviewAdvancedPopover.tsx';
import {
  ReviewModalBundle,
  useReviewDialogState,
  type ReviewDialogState,
  type ReviewModalBundleProps,
} from './ReviewModalBundle.tsx';

export {
  ReviewAdvancedPopover,
  ReviewModalBundle,
  useReviewDialogState,
  type ReviewAdvancedPopoverProps,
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
