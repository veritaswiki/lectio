import { Activity, ArrowDown, ArrowUp, Download, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Card, MemoryAnalyticsPayload, Sm19QueueItem } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import {
  errorMessage,
  fmtCompactInterval,
  fmtDue,
  fmtDuration,
  fmtIntervalDays,
  pct,
  pct0,
} from '../../ui/Formatters.ts';
import { EmptyState, ObservatorySkeleton } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  ForgettingCurveLab,
  sortSelectableCards,
  type CurveLabMode,
} from './ForgettingCurveLab.tsx';
import {
  AnkiDistributionPanel,
  AnkiForecastChart,
  AnkiHeatmapChart,
  SrdPhaseSpaceChart,
} from './ObservatoryCharts.tsx';

export interface MemoryObservatoryProps {
  analytics: MemoryAnalyticsPayload | null;
  loading: boolean;
  cards: Card[];
  retention: number;
  onRetentionChange: (value: number) => void;
  inspectedCardId: string | null;
  onInspectedCardChange: (cardId: string | null) => void;
  onReviewCard: (card: Card) => void;
  onReviewBranch: (scope: { id: string; title: string }) => void;
  onJumpHorizon: (horizonSec: number) => void;
  onOpenTopic: (topicId: string) => void;
  onRefreshAll: () => Promise<void>;
  toast: ToastFn;
  embedded?: boolean;
  focusCurveNonce?: number;
  followingActiveCard?: boolean;
  onResetToActiveCard?: () => void;
}

type EmbeddedObsTab = 'overview' | 'curves' | 'srd' | 'forecast';

const EMBEDDED_TABS: ReadonlyArray<{ id: EmbeddedObsTab; label: string }> = [
  { id: 'overview', label: '总览与热力图' },
  { id: 'curves', label: '遗忘曲线实验' },
  { id: 'srd', label: 'S–R–D 相空间' },
  { id: 'forecast', label: '负荷预测' },
];

export function MemoryObservatory({
  analytics,
  loading,
  cards,
  retention,
  onRetentionChange,
  inspectedCardId,
  onInspectedCardChange,
  onReviewCard,
  onReviewBranch,
  onJumpHorizon,
  onOpenTopic,
  onRefreshAll,
  toast,
  embedded = false,
  focusCurveNonce = 0,
  followingActiveCard = true,
  onResetToActiveCard,
}: MemoryObservatoryProps) {
  const [embedTab, setEmbedTab] = useState<EmbeddedObsTab>(() =>
    focusCurveNonce > 0 ? 'curves' : 'overview',
  );
  const [curveMode, setCurveMode] = useState<CurveLabMode>(() =>
    focusCurveNonce > 0 || (!embedded && inspectedCardId) ? 'single' : 'collection',
  );
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);
  const [mercyBusy, setMercyBusy] = useState(false);

  const selectableCards = useMemo(() => sortSelectableCards(cards), [cards]);
  const activeCardId = inspectedCardId ?? selectableCards[0]?.id ?? null;
  const activeCard = useMemo(
    () => cards.find((card) => card.id === activeCardId) ?? null,
    [cards, activeCardId],
  );

  useEffect(() => {
    if (!embedded && inspectedCardId) {
      setCurveMode('single');
    }
  }, [embedded, inspectedCardId]);

  useEffect(() => {
    if (focusCurveNonce > 0) {
      setEmbedTab('curves');
      setCurveMode('single');
    }
  }, [focusCurveNonce]);

  const handleAdjustPriority = useCallback(
    async (item: Sm19QueueItem, delta: number) => {
      const nextPriority = Math.min(100, Math.max(1, Math.round(item.priority + delta)));
      if (nextPriority === item.priority) return;
      setQueueBusyId(item.id);
      try {
        await api.updateTopic(item.id, { priority: nextPriority });
        await onRefreshAll();
        toast(`已调整《${item.title}》优先级至 P${nextPriority}`);
      } catch (err: unknown) {
        toast(errorMessage(err, '更新优先级失败'), true);
      } finally {
        setQueueBusyId(null);
      }
    },
    [onRefreshAll, toast],
  );

  const handleRunMercy = useCallback(async () => {
    if (mercyBusy) return;
    setMercyBusy(true);
    try {
      const res = await api.runReadingMercy();
      await onRefreshAll();
      toast(
        res.postponed_count > 0
          ? `过载顺延已延后 ${res.postponed_count} 篇待读文档`
          : '当前阅读队列负载均衡，无需顺延',
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '执行过载顺延失败'), true);
    } finally {
      setMercyBusy(false);
    }
  }, [mercyBusy, onRefreshAll, toast]);

  if (!analytics) {
    if (loading) return <ObservatorySkeleton />;
    return (
      <div className={`obs-shell${embedded ? ' is-embedded' : ''}`}>
        <EmptyState
          icon={<Activity size={20} strokeWidth={1.75} />}
          title="暂无可展示的记忆观测数据"
          description="完成几轮复习调度后，这里将自动呈现 RWKV 与 FSRS-6 双轨遗忘曲线和保留率统计。"
          actions={
            <button type="button" className="btn" onClick={() => void onRefreshAll()}>
              <RefreshCw size={13} strokeWidth={1.75} /> 重新采样
            </button>
          }
        />
      </div>
    );
  }

  const summary = analytics.summary;
  const recallDanger =
    summary.avg_retrievability !== null && summary.avg_retrievability < retention;

  const curveLabProps = {
    analytics,
    curveMode,
    onCurveModeChange: setCurveMode,
    selectableCards,
    activeCardId,
    activeCard,
    retention,
    onRetentionChange,
    onInspectedCardChange,
    onReviewCard,
    onOpenTopic,
    onRefreshAll,
    loading,
    followingActiveCard,
    onResetToActiveCard,
  };

  const heatmapChart = (
    <AnkiHeatmapChart
      days={analytics.heatmap}
      streakDays={summary.streak_days}
      longestStreak={summary.longest_streak_days}
      activeDaysTotal={summary.active_days_total}
      totalStudyMs={summary.total_study_ms}
    />
  );

  const distributionPanel = (
    <AnkiDistributionPanel
      ratings={analytics.rating_breakdown}
      intervals={analytics.interval_histogram}
      trueRetention={summary.true_retention}
      totalReviews={summary.total_reviews}
    />
  );

  const renderMercyBtn = (iconSize: number, label: string, className: string) => (
    <button type="button" className={className} disabled={mercyBusy} onClick={() => void handleRunMercy()}>
      <ShieldAlert size={iconSize} />
      {mercyBusy ? '顺延中…' : label}
    </button>
  );

  const renderDocLink = (item: Sm19QueueItem) => (
    <button type="button" className="obs-doc-link" onClick={() => onOpenTopic(item.id)}>
      {item.title}
    </button>
  );

  const renderQueueActions = (item: Sm19QueueItem) => (
    <div className="obs-row-actions">
      {item.card_count > 0 && (
        <button type="button" className="btn-link" onClick={() => onReviewBranch({ id: item.id, title: item.title })}>
          复习
        </button>
      )}
      <button type="button" className="btn-link" onClick={() => onOpenTopic(item.id)}>
        阅读
      </button>
    </div>
  );

  if (embedded) {
    return (
      <div className="obs-shell is-embedded is-flat">
        <section className="obs-embed-kpi is-flat" aria-label="核心记忆动力学指标">
          <div className="obs-embed-kpi-cell">
            <span className="obs-kpi-label">平均回忆 R(t)</span>
            <strong className={`obs-kpi-value mono${recallDanger ? ' is-danger' : ' is-jade'}`}>
              {pct(summary.avg_retrievability)}
            </strong>
            <span className="obs-kpi-sub mono">
              目标 {Math.round(retention * 100)}% · 急需 {summary.urgent_cards}
            </span>
          </div>
          <div className="obs-embed-kpi-cell">
            <span className="obs-kpi-label">真实保持率</span>
            <strong className="obs-kpi-value mono">{pct(summary.true_retention)}</strong>
            <span className="obs-kpi-sub mono">
              实测 FI {pct0(summary.observed_forgetting_index)}
            </span>
          </div>
          <div className="obs-embed-kpi-cell">
            <span className="obs-kpi-label">中位 S · 难度 D</span>
            <strong className="obs-kpi-value mono">
              {fmtCompactInterval(summary.median_stability_days)}
              <span className="obs-kpi-sep">/</span>
              {summary.avg_difficulty !== null ? summary.avg_difficulty.toFixed(1) : '-'}
            </strong>
            <span className="obs-kpi-sub mono">顽固卡 {summary.leech_cards}</span>
          </div>
          <div className="obs-embed-kpi-cell">
            <span className="obs-kpi-label">日均负荷 · 连续</span>
            <strong className="obs-kpi-value mono">
              {summary.daily_burden.toFixed(1)}
              <span className="obs-kpi-sep">·</span>
              {summary.streak_days}d
            </strong>
            <span className="obs-kpi-sub mono">
              成熟 {summary.mature_cards}/{summary.active_cards}
            </span>
          </div>
        </section>

        <div className="obs-embed-tabs is-flat" role="tablist" aria-label="观测台分栏">
          {EMBEDDED_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={embedTab === tab.id}
              className={`obs-embed-tab${embedTab === tab.id ? ' is-on' : ''}`}
              onClick={() => setEmbedTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="obs-embed-body is-flat">
          {embedTab === 'overview' && (
            <>
              <section className="obs-flat-section" aria-label="16 周记忆热力图">
                <div className="obs-flat-head">
                  <h3>16 周记忆热力图</h3>
                  <span className="mono obs-panel-meta">近 30d 复习 {summary.reviews_last_30d}</span>
                </div>
                {heatmapChart}
              </section>

              <section className="obs-flat-section" aria-label="评分谱与间隔成熟分布">
                <div className="obs-flat-head">
                  <h3>评分谱与间隔分布</h3>
                  <div className="obs-export-links">
                    <a className="btn-link mono" href={api.getExportAnkiTsvUrl()} download>
                      <Download size={11} /> TSV
                    </a>
                    <a className="btn-link mono" href={api.getExportRevlogUrl()} download>
                      <Download size={11} /> CSV
                    </a>
                  </div>
                </div>
                {distributionPanel}
              </section>

              <section className="obs-flat-section" aria-label="渐进阅读优先级队列">
                <div className="obs-flat-head">
                  <h3>渐进阅读优先级队列</h3>
                  {renderMercyBtn(11, '过载顺延', 'btn-link')}
                </div>
                {analytics.sm19_queue.length === 0 ? (
                  <div className="obs-empty">阅读库中暂无可调度的活跃文档。</div>
                ) : (
                  <ul className="obs-embed-queue-list is-flat">
                    {analytics.sm19_queue.slice(0, 6).map((item) => (
                      <li key={item.id} className={`obs-flat-queue-item${item.is_due ? ' is-due' : ''}`}>
                        <div className="obs-embed-queue-main">
                          {renderDocLink(item)}
                          <span className="obs-embed-queue-meta mono">
                            P{item.priority} · AF {item.a_factor.toFixed(1)}× ·{' '}
                            {item.is_due ? '待读' : fmtDue(item.due_at)} · R {pct(item.avg_recall)}
                          </span>
                        </div>
                        {renderQueueActions(item)}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {embedTab === 'curves' && <ForgettingCurveLab {...curveLabProps} embedded />}

          {embedTab === 'srd' && (
            <section className="obs-flat-section" aria-label="S-R-D 记忆相空间">
              <div className="obs-flat-head">
                <h3>S–R–D 记忆相空间</h3>
                <span className="mono obs-panel-meta">{analytics.srd_points.length} 张激活卡</span>
              </div>
              <SrdPhaseSpaceChart
                points={analytics.srd_points}
                targetRetention={retention}
                selectedCardId={activeCardId}
                onSelectCard={(cardId) => {
                  onInspectedCardChange(cardId);
                  setCurveMode('single');
                  setEmbedTab('curves');
                }}
              />
              <p className="obs-embed-hint">
                点击相空间中的任意圆点，立即切入该卡的 RWKV × FSRS-6 遗忘曲线解剖与 What-If 模拟。
              </p>
            </section>
          )}

          {embedTab === 'forecast' && (
            <section className="obs-flat-section" aria-label="未来 30 日复习负荷推演">
              <div className="obs-flat-head">
                <h3>未来 30 日复习负荷推演</h3>
                <span className="mono obs-panel-meta">目标 R* {Math.round(retention * 100)}%</span>
              </div>
              <AnkiForecastChart forecast={analytics.forecast} onJumpHorizon={onJumpHorizon} />
              <div className="obs-embed-maturity mono">
                <span>新卡 {summary.unseen_cards}</span>
                <span>学习 {summary.learning_cards}</span>
                <span>年轻 {summary.young_cards}</span>
                <span>成熟 {summary.mature_cards}</span>
              </div>
            </section>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="obs-shell is-flat">
      <section className="obs-kpi-strip is-flat" aria-label="核心记忆动力学指标">
        <div className="obs-kpi-cell">
          <span className="obs-kpi-label">平均回忆率 R(t)</span>
          <strong className={`obs-kpi-value mono${recallDanger ? ' is-danger' : ' is-jade'}`}>
            {pct(summary.avg_retrievability)}
          </strong>
          <span className="obs-kpi-sub mono">
            目标 R* {Math.round(retention * 100)}% · 急需 {summary.urgent_cards}
          </span>
        </div>
        <div className="obs-kpi-cell">
          <span className="obs-kpi-label">真实保持率</span>
          <strong className="obs-kpi-value mono">{pct(summary.true_retention)}</strong>
          <span className="obs-kpi-sub mono">
            实测遗忘指数 FI {pct0(summary.observed_forgetting_index)}
          </span>
        </div>
        <div className="obs-kpi-cell">
          <span className="obs-kpi-label">稳定性 S · 难度 D</span>
          <strong className="obs-kpi-value mono">
            {fmtCompactInterval(summary.avg_stability_days)}
            <span className="obs-kpi-sep">/</span>
            {summary.avg_difficulty !== null ? summary.avg_difficulty.toFixed(1) : '-'}
          </strong>
          <span className="obs-kpi-sub mono">
            中位 S {fmtCompactInterval(summary.median_stability_days)} · 顽固卡 {summary.leech_cards}
          </span>
        </div>
        <div className="obs-kpi-cell">
          <span className="obs-kpi-label">日均稳态负荷</span>
          <strong className="obs-kpi-value mono">{summary.daily_burden.toFixed(2)}</strong>
          <span className="obs-kpi-sub mono">
            张/日稳态 · 近 30d 复习 {summary.reviews_last_30d}
          </span>
        </div>
        <div className="obs-kpi-cell">
          <span className="obs-kpi-label">成熟谱与连续性</span>
          <strong className="obs-kpi-value mono">
            {summary.streak_days}d
            <span className="obs-kpi-sep">·</span>
            {summary.mature_cards}/{summary.active_cards}
          </strong>
          <span className="obs-kpi-sub mono">
            新 {summary.unseen_cards} · 学 {summary.learning_cards} · 近 {summary.young_cards} · 熟{' '}
            {summary.mature_cards}
          </span>
        </div>
      </section>

      <ForgettingCurveLab {...curveLabProps} />

      <section className="obs-two-col is-flat" aria-label="相空间与负荷预测">
        <div className="obs-flat-section">
          <div className="obs-panel-head">
            <h2 className="serif">S–R–D 记忆相空间</h2>
            <span className="mono obs-panel-meta">{analytics.srd_points.length} 张已激活卡片</span>
          </div>
          <SrdPhaseSpaceChart
            points={analytics.srd_points}
            targetRetention={retention}
            selectedCardId={activeCardId}
            onSelectCard={(cardId) => {
              onInspectedCardChange(cardId);
              setCurveMode('single');
            }}
          />
        </div>
        <div className="obs-flat-section">
          <div className="obs-panel-head">
            <h2 className="serif">未来 30 日复习负荷推演</h2>
            <span className="mono obs-panel-meta">按当前目标 R* 实时测算</span>
          </div>
          <AnkiForecastChart forecast={analytics.forecast} onJumpHorizon={onJumpHorizon} />
        </div>
      </section>

      <section className="obs-two-col is-flat" aria-label="热力图与评分间隔分布">
        <div className="obs-flat-section">
          <div className="obs-panel-head">
            <h2 className="serif">16 周记忆热力图</h2>
            <span className="mono obs-panel-meta">
              <Activity size={12} /> 复习与渐进摘录日历
            </span>
          </div>
          {heatmapChart}
        </div>
        <div className="obs-flat-section">
          <div className="obs-panel-head">
            <h2 className="serif">评分谱与间隔成熟分布</h2>
            <div className="obs-export-links">
              <a className="btn-link mono" href={api.getExportAnkiTsvUrl()} download>
                <Download size={12} /> TSV 导出
              </a>
              <a className="btn-link mono" href={api.getExportRevlogUrl()} download>
                <Download size={12} /> Revlog CSV
              </a>
            </div>
          </div>
          {distributionPanel}
        </div>
      </section>

      <section className="obs-flat-section" aria-label="渐进阅读队列">
        <div className="obs-section-head">
          <div className="obs-section-title">
            <h2 className="serif">渐进阅读优先级与 A-Factor 矩阵</h2>
            <p>
              按优先级与到期态统一调度阅读文档，支持就地调优优先级、执行过载顺延，或针对单一分支发起聚焦复习。
            </p>
          </div>
          <div className="obs-head-controls">{renderMercyBtn(13, '执行过载顺延', 'btn')}</div>
        </div>

        {analytics.sm19_queue.length === 0 ? (
          <div className="obs-empty">阅读库中暂无可调度的活跃文档。</div>
        ) : (
          <div className="obs-table-wrap">
            <table className="obs-sm19-table">
              <thead>
                <tr>
                  <th>文档标题</th>
                  <th>优先级</th>
                  <th className="num">A-Factor</th>
                  <th className="num">间隔 / 到期</th>
                  <th className="num">摘录 / 卡片</th>
                  <th className="num">分支 R(t)</th>
                  <th className="num">调度操作</th>
                </tr>
              </thead>
              <tbody>
                {analytics.sm19_queue.slice(0, 14).map((item) => {
                  const busy = queueBusyId === item.id;
                  const branchDanger = item.avg_recall !== null && item.avg_recall < retention;
                  return (
                    <tr key={item.id} className={item.is_due ? 'is-due' : ''}>
                      <td className="obs-td-title">
                        {renderDocLink(item)}
                        {item.dwell_ms > 0 && (
                          <span className="obs-td-sub mono">
                            驻留 {fmtDuration(item.dwell_ms)} · 读过 {item.review_count} 次
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="obs-prio-cell">
                          <span className="mono">P{item.priority}</span>
                          <div className="obs-prio-track">
                            <span
                              className={`obs-prio-fill${item.priority >= 80 ? ' is-danger' : item.priority >= 60 ? ' is-cobalt' : ''}`}
                              style={{ width: `${Math.min(100, Math.max(4, item.priority))}%` }}
                            />
                          </div>
                          <button type="button" className="icon-btn obs-prio-btn" title="优先级 +5" disabled={busy} onClick={() => void handleAdjustPriority(item, 5)}>
                            <ArrowUp size={12} />
                          </button>
                          <button type="button" className="icon-btn obs-prio-btn" title="优先级 -5" disabled={busy} onClick={() => void handleAdjustPriority(item, -5)}>
                            <ArrowDown size={12} />
                          </button>
                        </div>
                      </td>
                      <td className="num mono">{item.a_factor.toFixed(2)}×</td>
                      <td className="num mono">
                        <span>{fmtIntervalDays(item.interval_days)}</span>
                        <span className={item.is_due ? ' is-danger' : ' is-muted'}>
                          {' '}· {item.is_due ? '待读' : fmtDue(item.due_at)}
                        </span>
                      </td>
                      <td className="num mono">
                        {item.extract_count} / {item.card_count}
                      </td>
                      <td className="num mono">
                        <span className={branchDanger ? 'is-danger' : 'is-jade'}>
                          {pct(item.avg_recall)}
                        </span>
                      </td>
                      <td className="num">{renderQueueActions(item)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
