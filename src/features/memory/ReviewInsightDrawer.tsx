import { Activity, ChevronsLeft, ChevronsRight, Network, TrendingUp, X } from 'lucide-react';
import { lazy, type ReactNode, Suspense } from 'react';
import type { Card, CurveComparison, MemoryAnalyticsPayload, ReviewSubmissionResult } from '../../../shared/types.ts';
import { CurveChart } from '../../ui/CurveChart.tsx';
import { fmtIntervalDays } from '../../ui/Formatters.ts';
import { ObservatorySkeleton } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  formatOutcomeMetrics, formatRippleRow, formatTelemetrySummary, getCurveChartWidth,
  INSIGHT_TABS, type InsightTab, type ReviewSessionTelemetry,
} from './reviewInsightModel.ts';

export type { InsightTab, ReviewSessionTelemetry } from './reviewInsightModel.ts';

const MemoryObservatory = lazy(() => import('./MemoryObservatory.tsx').then((m) => ({ default: m.MemoryObservatory })));
const RemNoteTopology = lazy(() => import('./RemNoteTopology.tsx').then((m) => ({ default: m.RemNoteTopology })));

const TAB_ICONS: Record<InsightTab, ReactNode> = {
  observatory: <Activity size={12} strokeWidth={1.75} />,
  topology: <Network size={12} strokeWidth={1.75} />,
  curve: <TrendingUp size={12} strokeWidth={1.75} />,
};

export interface ReviewInsightDrawerProps {
  renderedTab: InsightTab;
  presenceState: string;
  insightWide: boolean;
  hasRipples: boolean;
  onSelectTab: (tab: InsightTab) => void;
  onToggleWide: () => void;
  onClose: () => void;
  sessionTelemetry?: ReviewSessionTelemetry;
  analytics: MemoryAnalyticsPayload | null;
  analyticsLoading: boolean;
  insightCards: Card[];
  retention: number;
  onRetentionChange: (value: number) => void;
  effectiveInspectedCardId: string | null;
  activeCardId: string | null;
  onInspectedCardChange: (cardId: string | null) => void;
  focusCurveNonce: number;
  followingActiveCard: boolean;
  onResetToActiveCard: () => void;
  activeInsightTopicId: string | null;
  lastOutcome: ReviewSubmissionResult | null;
  activeCurve: CurveComparison | null;
  onReviewCard: (card: Card) => void;
  onReviewBranch: (topicId: string, title: string) => void;
  onJumpHorizon: (horizonSec: number) => void;
  onOpenCardInObservatory: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onRefreshAll: () => Promise<void>;
  toast: ToastFn;
}

function TelemetryBar({ telemetry }: { telemetry: ReviewSessionTelemetry }) {
  const s = formatTelemetrySummary(telemetry);
  return (
    <div className="mem-insight-telemetry mono tabular-nums" aria-label="本轮复习遥测摘要">
      <span>待清 <strong>{s.totalRemaining}</strong></span>
      <span>·</span>
      <span>跌破 {s.urgentCount}</span>
      <span>·</span>
      <span>新卡 {s.unseenCount}</span>
      <span>·</span>
      <span>本轮 {s.sessionReviewed}</span>
      {s.passRateText !== null && (<><span>·</span><span>命中 {s.passRateText}</span></>)}
      <span>·</span>
      <span>{s.latencyText}</span>
    </div>
  );
}

function CurveInsightPane({
  insightWide, lastOutcome, activeCurve, onOpenCardInObservatory, onSelectTab,
}: {
  insightWide: boolean;
  lastOutcome: ReviewSubmissionResult | null;
  activeCurve: CurveComparison | null;
  onOpenCardInObservatory: (cardId: string) => void;
  onSelectTab: (tab: InsightTab) => void;
}) {
  const outcomeMetrics = lastOutcome ? formatOutcomeMetrics(lastOutcome) : null;
  const rippleRows = lastOutcome ? lastOutcome.ripples.map(formatRippleRow) : [];
  return (
    <div className="mem-insight-curve-pane">
      {outcomeMetrics && (
        <section className="mem-insight-section">
          <div className="mem-telemetry-title"><span>本次调度结果</span><span className="mono">{outcomeMetrics.latencyText}</span></div>
          <div className="mem-delta-row mono">
            <div><small>复习前 R(t)</small><strong>{outcomeMetrics.preRecallText}</strong></div>
            <span className="mem-delta-arrow">→</span>
            <div><small>复习后 R(t)</small><strong className="is-jade">{outcomeMetrics.postRecallText}</strong></div>
            <div><small>稳定度 S</small><strong>{outcomeMetrics.stabilityText}</strong></div>
            <div><small>难度 D</small><strong>{outcomeMetrics.difficultyText}</strong></div>
          </div>
        </section>
      )}

      {activeCurve && (
        <section className="mem-insight-section">
          <div className="mem-telemetry-title">
            <span>遗忘曲线对照</span>
            <span className="mono">{activeCurve.supports_rwkv_curve ? 'RWKV vs FSRS-6' : 'FSRS-6 Shadow'}</span>
          </div>
          <CurveChart curve={activeCurve} width={getCurveChartWidth(insightWide)} height={144} />
          <div className="mem-curve-legend mono">
            {activeCurve.supports_rwkv_curve && (
              <span className="mem-legend-rwkv">RWKV 推荐间隔 {fmtIntervalDays(activeCurve.rwkv_interval_days)}</span>
            )}
            <span className="mem-legend-fsrs">FSRS 影子 {fmtIntervalDays(activeCurve.fsrs_interval_days)}</span>
          </div>
          <div className="mem-curve-foot">
            <button type="button" className="btn-link" onClick={() => onOpenCardInObservatory(activeCurve.card_id)}>
              <Activity size={12} strokeWidth={1.75} /> 切至观测台深入解剖 →
            </button>
          </div>
        </section>
      )}

      {rippleRows.length > 0 && (
        <section className="mem-insight-section">
          <div className="mem-telemetry-title"><span>跨卡记忆涟漪</span><span className="mono">{rippleRows.length} 张关联</span></div>
          <ul className="mem-ripple-list">
            {rippleRows.map((r) => (
              <li key={r.cardId} className="mem-ripple-item">
                <div className="mem-ripple-main">
                  <span className="mem-ripple-role">{r.relationLabel}</span>
                  <span className="mem-ripple-preview">{r.frontPreview}</span>
                </div>
                <div className="mem-ripple-shift mono">
                  <span>{r.beforeText}</span><span>→</span><span>{r.afterText}</span>
                  <span className={r.deltaClass}>({r.deltaText})</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!lastOutcome && !activeCurve && (
        <div className="obs-empty">
          完成一次作答或载入记忆卡片后，此处将实时显示复习前后 R(t) 变化、遗忘曲线与跨卡记忆涟漪。
          <div className="mem-curve-empty-action">
            <button type="button" className="btn btn-sm" onClick={() => onSelectTab('observatory')}>
              <Activity size={12} strokeWidth={1.75} /> 切至观测台全局视角
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ReviewInsightDrawer(props: ReviewInsightDrawerProps) {
  const { renderedTab, presenceState, insightWide, hasRipples, onSelectTab, onToggleWide, onClose } = props;
  return (
    <aside className={`mem-insight-panel${insightWide ? ' is-wide' : ''}`} data-state={presenceState} aria-label="嵌入式记忆洞察侧栏">
      <div className="mem-insight-head">
        <div className="mem-insight-tabs" role="tablist" aria-label="洞察侧栏标签">
          {INSIGHT_TABS.map((tab) => (
            <button key={tab.id} type="button" role="tab" aria-selected={renderedTab === tab.id} className={renderedTab === tab.id ? 'is-on' : ''} onClick={() => onSelectTab(tab.id)}>
              {TAB_ICONS[tab.id]}
              <span>{tab.label}</span>
              {tab.id === 'curve' && hasRipples && <span className="mem-ripple-dot" aria-hidden="true" />}
            </button>
          ))}
        </div>

        <div className="mem-insight-head-actions">
          <button type="button" className={`mem-tool-icon-btn${insightWide ? ' is-on' : ''}`} title={insightWide ? '恢复紧凑宽度 (460px)' : '展开宽幅视图 (680px)'} aria-label={insightWide ? '收窄侧栏' : '加宽侧栏'} onClick={onToggleWide}>
            {insightWide ? <ChevronsRight size={13} strokeWidth={1.75} /> : <ChevronsLeft size={13} strokeWidth={1.75} />}
          </button>
          <button type="button" className="mem-tool-icon-btn" title="关闭洞察侧栏" aria-label="关闭洞察侧栏" onClick={onClose}>
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="mem-insight-body">
        {props.sessionTelemetry && <TelemetryBar telemetry={props.sessionTelemetry} />}

        {renderedTab === 'observatory' && (
          <Suspense fallback={<ObservatorySkeleton />}>
            <MemoryObservatory
              embedded analytics={props.analytics} loading={props.analyticsLoading} cards={props.insightCards}
              retention={props.retention} onRetentionChange={props.onRetentionChange}
              inspectedCardId={props.effectiveInspectedCardId}
              onInspectedCardChange={(cardId) => props.onInspectedCardChange(cardId === props.activeCardId ? null : cardId)}
              focusCurveNonce={props.focusCurveNonce} followingActiveCard={props.followingActiveCard}
              onResetToActiveCard={props.onResetToActiveCard} onReviewCard={props.onReviewCard}
              onReviewBranch={(scope) => props.onReviewBranch(scope.id, scope.title)}
              onJumpHorizon={props.onJumpHorizon} onOpenTopic={props.onOpenTopic}
              onRefreshAll={props.onRefreshAll} toast={props.toast}
            />
          </Suspense>
        )}

        {renderedTab === 'topology' && (
          <Suspense fallback={<ObservatorySkeleton />}>
            <RemNoteTopology
              embedded activeTopicId={props.activeInsightTopicId} analytics={props.analytics}
              loading={props.analyticsLoading} cards={props.insightCards} retention={props.retention}
              onReviewCard={props.onReviewCard} onReviewBranch={(scope) => props.onReviewBranch(scope.id, scope.title)}
              onInspectCard={props.onOpenCardInObservatory} onOpenTopic={props.onOpenTopic}
              onOpenNote={props.onOpenNote} onRefreshAll={props.onRefreshAll}
            />
          </Suspense>
        )}

        {renderedTab === 'curve' && (
          <CurveInsightPane
            insightWide={insightWide} lastOutcome={props.lastOutcome} activeCurve={props.activeCurve}
            onOpenCardInObservatory={props.onOpenCardInObservatory} onSelectTab={onSelectTab}
          />
        )}
      </div>
    </aside>
  );
}
