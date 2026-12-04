import {
  Activity,
  ChevronsLeft,
  ChevronsRight,
  Network,
  TrendingUp,
  X,
} from 'lucide-react';
import { lazy, Suspense } from 'react';
import type {
  Card,
  CurveComparison,
  MemoryAnalyticsPayload,
  ReviewSubmissionResult,
  RippleDelta,
} from '../../../shared/types.ts';
import { CurveChart } from '../../ui/CurveChart.tsx';
import { fmtIntervalDays, pct } from '../../ui/Formatters.ts';
import { ObservatorySkeleton } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

const MemoryObservatory = lazy(() =>
  import('./MemoryObservatory.tsx').then((m) => ({ default: m.MemoryObservatory })),
);
const RemNoteTopology = lazy(() =>
  import('./RemNoteTopology.tsx').then((m) => ({ default: m.RemNoteTopology })),
);

export type InsightTab = 'observatory' | 'topology' | 'curve';

const RELATION_LABELS: Record<RippleDelta['relation'], string> = {
  reviewed: '本次卡片',
  sibling_source: '同源兄弟卡',
  same_topic: '同主题关联',
  collection: '记忆流联动',
};

export interface ReviewSessionTelemetry {
  totalRemaining: number;
  urgentCount: number;
  unseenCount: number;
  stableCount: number;
  sessionReviewed: number;
  sessionPassRatePct: number | null;
  sessionAvgSec: string | null;
  todayTotalCount: number;
  engineMode: string;
  liveLatencyMs: number;
  drillRemaining: number;
}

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

export function ReviewInsightDrawer({
  renderedTab,
  presenceState,
  insightWide,
  hasRipples,
  onSelectTab,
  onToggleWide,
  onClose,
  sessionTelemetry,
  analytics,
  analyticsLoading,
  insightCards,
  retention,
  onRetentionChange,
  effectiveInspectedCardId,
  activeCardId,
  onInspectedCardChange,
  focusCurveNonce,
  followingActiveCard,
  onResetToActiveCard,
  activeInsightTopicId,
  lastOutcome,
  activeCurve,
  onReviewCard,
  onReviewBranch,
  onJumpHorizon,
  onOpenCardInObservatory,
  onOpenTopic,
  onOpenNote,
  onRefreshAll,
  toast,
}: ReviewInsightDrawerProps) {
  return (
    <aside
      className={`mem-insight-panel${insightWide ? ' is-wide' : ''}`}
      data-state={presenceState}
      aria-label="嵌入式记忆洞察侧栏"
    >
      <div className="mem-insight-head">
        <div className="mem-insight-tabs" role="tablist" aria-label="洞察侧栏标签">
          <button
            type="button"
            role="tab"
            aria-selected={renderedTab === 'observatory'}
            className={renderedTab === 'observatory' ? 'is-on' : ''}
            onClick={() => onSelectTab('observatory')}
          >
            <Activity size={12} strokeWidth={1.75} />
            <span>观测台</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={renderedTab === 'topology'}
            className={renderedTab === 'topology' ? 'is-on' : ''}
            onClick={() => onSelectTab('topology')}
          >
            <Network size={12} strokeWidth={1.75} />
            <span>知识图谱</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={renderedTab === 'curve'}
            className={renderedTab === 'curve' ? 'is-on' : ''}
            onClick={() => onSelectTab('curve')}
          >
            <TrendingUp size={12} strokeWidth={1.75} />
            <span>曲线与涟漪</span>
            {hasRipples && <span className="mem-ripple-dot" aria-hidden="true" />}
          </button>
        </div>

        <div className="mem-insight-head-actions">
          <button
            type="button"
            className={`mem-tool-icon-btn${insightWide ? ' is-on' : ''}`}
            title={insightWide ? '恢复紧凑宽度 (460px)' : '展开宽幅视图 (680px)'}
            aria-label={insightWide ? '收窄侧栏' : '加宽侧栏'}
            onClick={onToggleWide}
          >
            {insightWide ? (
              <ChevronsRight size={13} strokeWidth={1.75} />
            ) : (
              <ChevronsLeft size={13} strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            className="mem-tool-icon-btn"
            title="关闭洞察侧栏"
            aria-label="关闭洞察侧栏"
            onClick={onClose}
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="mem-insight-body">
        {sessionTelemetry && (
          <div className="mem-insight-telemetry mono tabular-nums" aria-label="本轮复习遥测摘要">
            <span>
              待清 <strong>{sessionTelemetry.totalRemaining}</strong>
            </span>
            <span>·</span>
            <span>跌破 {sessionTelemetry.urgentCount}</span>
            <span>·</span>
            <span>新卡 {sessionTelemetry.unseenCount}</span>
            <span>·</span>
            <span>本轮 {sessionTelemetry.sessionReviewed}</span>
            {sessionTelemetry.sessionPassRatePct !== null && (
              <>
                <span>·</span>
                <span>命中 {sessionTelemetry.sessionPassRatePct}%</span>
              </>
            )}
            <span>·</span>
            <span>{sessionTelemetry.liveLatencyMs.toFixed(0)}ms</span>
          </div>
        )}

        {renderedTab === 'observatory' && (
          <Suspense fallback={<ObservatorySkeleton />}>
            <MemoryObservatory
              embedded
              analytics={analytics}
              loading={analyticsLoading}
              cards={insightCards}
              retention={retention}
              onRetentionChange={onRetentionChange}
              inspectedCardId={effectiveInspectedCardId}
              onInspectedCardChange={(cardId) =>
                onInspectedCardChange(cardId === activeCardId ? null : cardId)
              }
              focusCurveNonce={focusCurveNonce}
              followingActiveCard={followingActiveCard}
              onResetToActiveCard={onResetToActiveCard}
              onReviewCard={onReviewCard}
              onReviewBranch={(scope) => onReviewBranch(scope.id, scope.title)}
              onJumpHorizon={onJumpHorizon}
              onOpenTopic={onOpenTopic}
              onRefreshAll={onRefreshAll}
              toast={toast}
            />
          </Suspense>
        )}

        {renderedTab === 'topology' && (
          <Suspense fallback={<ObservatorySkeleton />}>
            <RemNoteTopology
              embedded
              activeTopicId={activeInsightTopicId}
              analytics={analytics}
              loading={analyticsLoading}
              cards={insightCards}
              retention={retention}
              onReviewCard={onReviewCard}
              onReviewBranch={(scope) => onReviewBranch(scope.id, scope.title)}
              onInspectCard={onOpenCardInObservatory}
              onOpenTopic={onOpenTopic}
              onOpenNote={onOpenNote}
              onRefreshAll={onRefreshAll}
            />
          </Suspense>
        )}

        {renderedTab === 'curve' && (
          <div className="mem-insight-curve-pane">
            {lastOutcome && (
              <section className="mem-insight-section">
                <div className="mem-telemetry-title">
                  <span>本次调度结果</span>
                  <span className="mono">{lastOutcome.engine_latency_ms.toFixed(1)} ms</span>
                </div>
                <div className="mem-delta-row mono">
                  <div>
                    <small>复习前 R(t)</small>
                    <strong>{pct(lastOutcome.pre_review_recall)}</strong>
                  </div>
                  <span className="mem-delta-arrow">→</span>
                  <div>
                    <small>复习后 R(t)</small>
                    <strong className="is-jade">{pct(lastOutcome.post_review_recall)}</strong>
                  </div>
                  <div>
                    <small>稳定度 S</small>
                    <strong>{fmtIntervalDays(lastOutcome.reviewed_card.stability)}</strong>
                  </div>
                  <div>
                    <small>难度 D</small>
                    <strong>
                      {lastOutcome.reviewed_card.difficulty !== null
                        ? lastOutcome.reviewed_card.difficulty.toFixed(1)
                        : '-'}
                    </strong>
                  </div>
                </div>
              </section>
            )}

            {activeCurve && (
              <section className="mem-insight-section">
                <div className="mem-telemetry-title">
                  <span>遗忘曲线对照</span>
                  <span className="mono">
                    {activeCurve.supports_rwkv_curve ? 'RWKV vs FSRS-6' : 'FSRS-6 Shadow'}
                  </span>
                </div>
                <CurveChart curve={activeCurve} width={insightWide ? 600 : 412} height={144} />
                <div className="mem-curve-legend mono">
                  {activeCurve.supports_rwkv_curve && (
                    <span className="mem-legend-rwkv">
                      RWKV 推荐间隔 {fmtIntervalDays(activeCurve.rwkv_interval_days)}
                    </span>
                  )}
                  <span className="mem-legend-fsrs">
                    FSRS 影子 {fmtIntervalDays(activeCurve.fsrs_interval_days)}
                  </span>
                </div>
                <div className="mem-curve-foot">
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => onOpenCardInObservatory(activeCurve.card_id)}
                  >
                    <Activity size={12} strokeWidth={1.75} /> 切至观测台深入解剖 →
                  </button>
                </div>
              </section>
            )}

            {lastOutcome && lastOutcome.ripples.length > 0 && (
              <section className="mem-insight-section">
                <div className="mem-telemetry-title">
                  <span>跨卡记忆涟漪</span>
                  <span className="mono">{lastOutcome.ripples.length} 张关联</span>
                </div>
                <ul className="mem-ripple-list">
                  {lastOutcome.ripples.map((r) => (
                    <li key={r.card_id} className="mem-ripple-item">
                      <div className="mem-ripple-main">
                        <span className="mem-ripple-role">{RELATION_LABELS[r.relation]}</span>
                        <span className="mem-ripple-preview">{r.front_preview}</span>
                      </div>
                      <div className="mem-ripple-shift mono">
                        <span>{pct(r.before_recall)}</span>
                        <span>→</span>
                        <span>{pct(r.after_recall)}</span>
                        <span
                          className={
                            r.delta > 0 ? 'is-up' : r.delta < 0 ? 'is-down' : ''
                          }
                        >
                          ({r.delta >= 0 ? '+' : ''}
                          {(r.delta * 100).toFixed(1)}%)
                        </span>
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
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onSelectTab('observatory')}
                  >
                    <Activity size={12} strokeWidth={1.75} /> 切至观测台全局视角
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
