import { BookOpen, Play, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clozeToPlain } from '../../../shared/parser.ts';
import type {
  Card,
  CardRatingPreview,
  CurveComparison,
  MemoryAnalyticsPayload,
  ReviewRating,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { CurveChart } from '../../ui/CurveChart.tsx';
import { fmtCompactInterval, fmtIntervalDays, pct0 } from '../../ui/Formatters.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import { CollectionCurveChart } from './ObservatoryCharts.tsx';

export type CurveLabMode = 'collection' | 'single';

const SIM_RATING_OPTIONS: ReadonlyArray<{
  rating: ReviewRating | null;
  label: string;
}> = [
  { rating: null, label: '当前轨道' },
  { rating: 1, label: '模拟 1 重来' },
  { rating: 2, label: '模拟 2 困难' },
  { rating: 3, label: '模拟 3 良好' },
  { rating: 4, label: '模拟 4 轻松' },
];

const COMPACT_SIM_OPTIONS: ReadonlyArray<{
  rating: ReviewRating | null;
  label: string;
}> = [
  { rating: null, label: '当前' },
  { rating: 1, label: '1 重来' },
  { rating: 2, label: '2 困难' },
  { rating: 3, label: '3 良好' },
  { rating: 4, label: '4 轻松' },
];

export function sortSelectableCards(cards: Card[]): Card[] {
  return cards.slice().sort((a, b) => {
    if ((b.reps > 0 ? 1 : 0) !== (a.reps > 0 ? 1 : 0)) {
      return (b.reps > 0 ? 1 : 0) - (a.reps > 0 ? 1 : 0);
    }
    const ra = a.rwkv_recall ?? a.fsrs_retrievability ?? 1;
    const rb = b.rwkv_recall ?? b.fsrs_retrievability ?? 1;
    return ra - rb;
  });
}

function getSimulatedLabel(simRating: ReviewRating | null): string | null {
  switch (simRating) {
    case 1:
      return '模拟·重来';
    case 2:
      return '模拟·困难';
    case 3:
      return '模拟·良好';
    case 4:
      return '模拟·轻松';
    default:
      return null;
  }
}

export interface ForgettingCurveLabProps {
  analytics: MemoryAnalyticsPayload;
  curveMode: CurveLabMode;
  onCurveModeChange: (mode: CurveLabMode) => void;
  selectableCards: Card[];
  activeCardId: string | null;
  activeCard: Card | null;
  retention: number;
  onRetentionChange: (value: number) => void;
  onInspectedCardChange: (cardId: string | null) => void;
  onReviewCard: (card: Card) => void;
  onOpenTopic: (topicId: string) => void;
  onRefreshAll?: () => Promise<void>;
  loading?: boolean;
  embedded?: boolean;
  followingActiveCard?: boolean;
  onResetToActiveCard?: () => void;
}

export function ForgettingCurveLab({
  analytics,
  curveMode,
  onCurveModeChange,
  selectableCards,
  activeCardId,
  activeCard,
  retention,
  onRetentionChange,
  onInspectedCardChange,
  onReviewCard,
  onOpenTopic,
  onRefreshAll,
  loading = false,
  embedded = false,
  followingActiveCard = true,
  onResetToActiveCard,
}: ForgettingCurveLabProps) {
  const [singleCurve, setSingleCurve] = useState<CurveComparison | null>(null);
  const [singlePreview, setSinglePreview] = useState<CardRatingPreview | null>(null);
  const [simRating, setSimRating] = useState<ReviewRating | null>(3);
  const [curveLoading, setCurveLoading] = useState(false);

  useEffect(() => {
    if (curveMode !== 'single' || !activeCardId) return;
    let alive = true;
    setCurveLoading(true);
    Promise.all([
      api.getCardCurve(activeCardId),
      api.getCardRatingPreview(activeCardId, retention),
    ])
      .then(([curveData, previewData]) => {
        if (!alive) return;
        setSingleCurve(curveData);
        setSinglePreview(previewData);
      })
      .catch(() => {
        if (!alive) return;
        setSingleCurve(null);
        setSinglePreview(null);
      })
      .finally(() => {
        if (alive) setCurveLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [curveMode, activeCardId, retention]);

  const summary = analytics.summary;
  const simulatedOption =
    simRating !== null && singlePreview ? singlePreview.options[simRating] : null;
  const simulatedLabel = getSimulatedLabel(simRating);

  const modeTabs = (
    <div className="seg" role="tablist" aria-label="遗忘曲线视角">
      <button
        type="button"
        role="tab"
        aria-selected={curveMode === 'collection'}
        className={curveMode === 'collection' ? 'is-on' : ''}
        onClick={() => onCurveModeChange('collection')}
      >
        全库聚合
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={curveMode === 'single'}
        className={curveMode === 'single' ? 'is-on' : ''}
        onClick={() => onCurveModeChange('single')}
      >
        单卡解剖
      </button>
    </div>
  );

  const collectionStatsDl = (className: string, kindLabel: string) => (
    <dl className={className}>
      <div>
        <dt>当前主引擎</dt>
        <dd className="mono">{summary.engine_mode}</dd>
      </div>
      <div>
        <dt>遗忘指数目标 FI</dt>
        <dd className="mono">{pct0(summary.forgetting_index_target)}</dd>
      </div>
      <div>
        <dt>平均思考耗时</dt>
        <dd className="mono">
          {summary.avg_review_duration_ms
            ? `${(summary.avg_review_duration_ms / 1000).toFixed(1)}s`
            : '-'}
        </dd>
      </div>
      <div>
        <dt>{kindLabel}</dt>
        <dd className="mono">
          挖空 {summary.cards_by_kind.cloze} · 概念 {summary.cards_by_kind.concept} · 问答{' '}
          {summary.cards_by_kind.qa} · 词 {summary.cards_by_kind.vocab}
        </dd>
      </div>
    </dl>
  );

  if (embedded) {
    return (
      <section className="obs-flat-section" aria-label="遗忘曲线实验室">
        <div className="obs-flat-head">
          <h3>RWKV × FSRS-6 遗忘曲线</h3>
          {modeTabs}
        </div>

        {curveMode === 'collection' ? (
          <div className="obs-embed-curve-stack">
            <CollectionCurveChart
              points={analytics.collection_curve.points}
              targetRetention={retention}
              sampleSize={analytics.collection_curve.sample_size}
              supportsRwkv={analytics.collection_curve.supports_rwkv}
            />
            {collectionStatsDl('obs-kv-list obs-embed-kv', '形态分布')}
          </div>
        ) : (
          <div className="obs-embed-curve-stack">
            <div className="obs-embed-single-head">
              <select
                className="obs-card-select"
                aria-label="选择要解剖遗忘曲线的卡片"
                value={activeCardId ?? ''}
                onChange={(e) => onInspectedCardChange(e.target.value || null)}
              >
                {selectableCards.map((card) => (
                  <option key={card.id} value={card.id}>
                    #{card.numeric_id} · {clozeToPlain(card.front).slice(0, 36)}
                  </option>
                ))}
              </select>
              {!followingActiveCard && onResetToActiveCard && (
                <button
                  type="button"
                  className="btn-link obs-follow-btn"
                  onClick={onResetToActiveCard}
                >
                  跟随当前卡
                </button>
              )}
            </div>

            <div className="seg obs-sim-seg" role="tablist" aria-label="What-If 评分模拟">
              {COMPACT_SIM_OPTIONS.map((opt) => (
                <button
                  key={String(opt.rating ?? 'none')}
                  type="button"
                  role="tab"
                  aria-selected={simRating === opt.rating}
                  className={simRating === opt.rating ? 'is-on' : ''}
                  onClick={() => setSimRating(opt.rating)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {curveLoading ? (
              <div className="obs-empty">正在查询 RWKV / FSRS 多视野回忆概率…</div>
            ) : (
              <CurveChart
                curve={singleCurve}
                width={440}
                height={190}
                simulatedPoints={simulatedOption?.curve_points ?? null}
                simulatedLabel={simulatedLabel}
              />
            )}

            {activeCard ? (
              <div className="obs-embed-card-meta">
                <p className="obs-card-excerpt">
                  #{activeCard.numeric_id} · {clozeToPlain(activeCard.front).slice(0, 88)}
                </p>
                <dl className="obs-kv-list obs-embed-kv">
                  <div>
                    <dt>RWKV / FSRS 推荐</dt>
                    <dd className="mono">
                      {fmtIntervalDays(singleCurve?.rwkv_interval_days)} /{' '}
                      {fmtIntervalDays(singleCurve?.fsrs_interval_days)}
                    </dd>
                  </div>
                  <div>
                    <dt>当前 S · D · 复习</dt>
                    <dd className="mono">
                      {fmtCompactInterval(activeCard.stability)} ·{' '}
                      {activeCard.difficulty !== null ? activeCard.difficulty.toFixed(1) : '-'} ·{' '}
                      {activeCard.reps}次/{activeCard.lapses}忘
                    </dd>
                  </div>
                  {simulatedOption && (
                    <div>
                      <dt>{simulatedLabel} 推演</dt>
                      <dd className="mono is-jade">
                        S′ {fmtCompactInterval(simulatedOption.next_stability)} · D′{' '}
                        {simulatedOption.next_difficulty.toFixed(1)} · 下次{' '}
                        {fmtCompactInterval(simulatedOption.scheduled_days)}
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="obs-inspector-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-solid"
                    onClick={() => onReviewCard(activeCard)}
                  >
                    <Play size={12} strokeWidth={1.75} className="icon-optical-play" /> 立即复习
                  </button>
                  {activeCard.topic_id && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onOpenTopic(activeCard.topic_id!)}
                    >
                      <BookOpen size={12} /> 原文
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="obs-empty">暂无卡片可检视</div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="obs-flat-section" aria-label="遗忘曲线实验室">
      <div className="obs-section-head">
        <div className="obs-section-title">
          <h2 className="serif">遗忘曲线动力学实验室</h2>
          <p>
            同口径对照 RWKV 五层神经状态与 FSRS-6 幂律衰减，并支持单卡 1–4 评分的 What-If 轨迹推演。
          </p>
        </div>
        <div className="obs-head-controls">
          <div className="mem-retention-ctl">
            <span className="mem-ctl-lbl">目标 R*</span>
            <Stepper
              label="目标记忆强度"
              value={Math.round(retention * 100)}
              min={70}
              max={98}
              step={1}
              format={(v) => `${v}%`}
              onChange={(v) => onRetentionChange(Number((v / 100).toFixed(2)))}
            />
          </div>
          {modeTabs}
          {onRefreshAll && (
            <button
              type="button"
              className="btn"
              onClick={() => void onRefreshAll()}
              disabled={loading}
            >
              <RefreshCw size={13} strokeWidth={1.75} /> 刷新
            </button>
          )}
        </div>
      </div>

      {curveMode === 'collection' ? (
        <div className="obs-curve-stage">
          <div className="obs-curve-canvas">
            <CollectionCurveChart
              points={analytics.collection_curve.points}
              targetRetention={retention}
              sampleSize={analytics.collection_curve.sample_size}
              supportsRwkv={analytics.collection_curve.supports_rwkv}
            />
          </div>
          <aside className="obs-curve-inspector">
            <h3>神经 × 幂律引擎口径</h3>
            {collectionStatsDl('obs-kv-list', '卡片形态分布')}
            <div className="obs-inspector-note">
              <Sparkles size={14} />
              <span>
                实线为 RWKV 连续时间神经记忆均值，虚线与浅色带为 FSRS-6 均值与 P25–P75 四分位包络。
              </span>
            </div>
          </aside>
        </div>
      ) : (
        <div className="obs-curve-stage">
          <div className="obs-curve-canvas">
            <div className="obs-single-bar">
              <select
                className="obs-card-select"
                aria-label="选择要解剖遗忘曲线的卡片"
                value={activeCardId ?? ''}
                onChange={(e) => onInspectedCardChange(e.target.value || null)}
              >
                {selectableCards.map((card) => (
                  <option key={card.id} value={card.id}>
                    #{card.numeric_id} · {card.deck_name} · {clozeToPlain(card.front).slice(0, 44)}
                  </option>
                ))}
              </select>

              <div className="seg obs-sim-seg" role="tablist" aria-label="What-If 评分模拟">
                {SIM_RATING_OPTIONS.map((opt) => (
                  <button
                    key={String(opt.rating ?? 'none')}
                    type="button"
                    role="tab"
                    aria-selected={simRating === opt.rating}
                    className={simRating === opt.rating ? 'is-on' : ''}
                    onClick={() => setSimRating(opt.rating)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {curveLoading ? (
              <div className="obs-empty">正在向神经引擎查询 8 个时间地平线的回忆概率…</div>
            ) : (
              <CurveChart
                curve={singleCurve}
                width={680}
                height={216}
                simulatedPoints={simulatedOption?.curve_points ?? null}
                simulatedLabel={simulatedLabel}
              />
            )}
          </div>

          <aside className="obs-curve-inspector">
            {activeCard ? (
              <>
                <h3 className="serif">#{activeCard.numeric_id} 记忆态透视</h3>
                <p className="obs-card-excerpt">{clozeToPlain(activeCard.front).slice(0, 92)}</p>
                <dl className="obs-kv-list">
                  <div>
                    <dt>RWKV / FSRS 推荐间隔</dt>
                    <dd className="mono">
                      {fmtIntervalDays(singleCurve?.rwkv_interval_days)} /{' '}
                      {fmtIntervalDays(singleCurve?.fsrs_interval_days)}
                    </dd>
                  </div>
                  <div>
                    <dt>当前 S · D · 复习</dt>
                    <dd className="mono">
                      {fmtCompactInterval(activeCard.stability)} ·{' '}
                      {activeCard.difficulty !== null ? activeCard.difficulty.toFixed(1) : '-'} ·{' '}
                      {activeCard.reps}次/{activeCard.lapses}忘
                    </dd>
                  </div>
                  {simulatedOption && (
                    <div>
                      <dt>{simulatedLabel} 后推演</dt>
                      <dd className="mono is-jade">
                        S′ {fmtCompactInterval(simulatedOption.next_stability)} · D′{' '}
                        {simulatedOption.next_difficulty.toFixed(1)} · 下次{' '}
                        {fmtCompactInterval(simulatedOption.scheduled_days)}
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="obs-inspector-actions">
                  <button
                    type="button"
                    className="btn btn-solid"
                    onClick={() => onReviewCard(activeCard)}
                  >
                    <Play size={13} strokeWidth={1.75} className="icon-optical-play" /> 立即复习
                  </button>
                  {activeCard.topic_id && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onOpenTopic(activeCard.topic_id!)}
                    >
                      <BookOpen size={13} /> 原文
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="obs-empty">暂无卡片可检视</div>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
