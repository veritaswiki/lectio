import { CheckCircle2, History, Scissors, Target } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { clampProgressRatio } from './reviewStageChromeUtils.ts';

export function ReviewProgressHairline(props: {
  blueCompletedPct: number;
  redDrillPct: number;
}) {
  const { blueCompletedPct, redDrillPct } = props;
  const blueRatio = clampProgressRatio(blueCompletedPct);
  const redRatio = clampProgressRatio(redDrillPct);

  return (
    <div
      className="mem-progress-hairline"
      role="progressbar"
      aria-label="复习主轨与错题巩固进度"
      aria-valuenow={Math.round(blueRatio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="mem-progress-blue"
        style={{ '--progress': String(blueRatio) } as CSSProperties}
      />
      {redDrillPct > 0 && (
        <div
          className="mem-progress-red"
          style={{ '--progress': String(redRatio) } as CSSProperties}
        />
      )}
    </div>
  );
}

export function ReviewHistoryBanner(props: {
  cursor: number;
  totalItems: number;
  onExitHistory: () => void;
}) {
  const { cursor, totalItems, onExitHistory } = props;
  return (
    <div className="mini-history-banner" role="status">
      <div className="mini-history-copy">
        <History size={13} strokeWidth={1.75} />
        <span>
          <strong>复习历史回看</strong> · 第 {cursor + 1} / {totalItems} 张 · 可重读、调 1天/2天间隔或重置
        </span>
      </div>
      <button type="button" className="btn btn-sm" onClick={onExitHistory}>
        返回实时队列
      </button>
    </div>
  );
}

export function ReviewFinalDrillBanner(props: {
  remainingCount: number;
  onRequestCutDrills: () => void;
  onExitDrill: () => void;
}) {
  const { remainingCount, onRequestCutDrills, onExitDrill } = props;
  return (
    <div className="sm18-drill-banner" role="status">
      <div className="sm18-drill-banner-copy">
        <Target size={13} strokeWidth={1.75} />
        <span>
          <strong>错题巩固演练</strong> · 剩余{' '}
          <span className="mono tabular-nums">{remainingCount}</span> 张 · 评 3/4 出列，评 1/2
          回到队尾，不改变长期记忆间隔
        </span>
      </div>
      <div className="sm18-drill-banner-actions">
        {remainingCount > 0 && (
          <button type="button" className="btn btn-sm" onClick={onRequestCutDrills}>
            <Scissors size={12} strokeWidth={1.75} />
            <span>清空演练</span>
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onExitDrill}>
          返回实时流
        </button>
      </div>
    </div>
  );
}

export function ReviewFlowNudgeBanner(props: {
  suggestion: string | null | undefined;
  onDismiss: () => void;
}) {
  const { suggestion, onDismiss } = props;
  return (
    <div className="mem-flow-nudge" role="status">
      <span>{suggestion ?? '专注节奏放缓，可小憩 2 分钟或按需调整'}</span>
      <button
        type="button"
        className="mem-flow-nudge-dismiss"
        aria-label="收起节奏提示"
        onClick={onDismiss}
      >
        稍后再说
      </button>
    </div>
  );
}

export function ReviewSoftQuotaBanner(props: {
  completedToday: number;
  softGoal: number;
  onFinishToday: () => void;
  onContinueBonus: () => void;
}) {
  const memCopy = useWorkspaceCopy().memory;
  return (
    <div className="mem-quota-banner" data-quota-banner="true" role="status" aria-live="polite">
      <div className="mem-quota-banner-copy">
        <CheckCircle2 size={15} strokeWidth={1.8} />
        <span>
          <strong>{memCopy.quotaCelebrationTitle}</strong> ·{' '}
          <span className="mono tabular-nums">
            {props.completedToday} / {props.softGoal}
          </span>{' '}
          · {memCopy.quotaCelebrationBody(props.completedToday)}
        </span>
      </div>
      <div className="mem-quota-banner-actions">
        <button type="button" className="btn btn-sm btn-solid" onClick={props.onFinishToday}>
          {memCopy.quotaFinishToday}
        </button>
        <button type="button" className="btn btn-sm" onClick={props.onContinueBonus}>
          {memCopy.quotaContinueBonus}
        </button>
      </div>
    </div>
  );
}
