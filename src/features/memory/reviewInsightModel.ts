import type { ReviewSubmissionResult, RippleDelta } from '../../../shared/types.ts';
import { fmtIntervalDays, pct } from '../../ui/Formatters.ts';

export type InsightTab = 'observatory' | 'topology' | 'curve';
export interface InsightTabMeta { readonly id: InsightTab; readonly label: string; }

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

export interface FormattedTelemetrySummary {
  totalRemaining: number;
  urgentCount: number;
  unseenCount: number;
  sessionReviewed: number;
  passRateText: string | null;
  latencyText: string;
}

export interface FormattedOutcomeMetrics {
  latencyText: string;
  preRecallText: string;
  postRecallText: string;
  stabilityText: string;
  difficultyText: string;
}

export interface FormattedRippleRow {
  cardId: string;
  relationLabel: string;
  frontPreview: string;
  beforeText: string;
  afterText: string;
  deltaText: string;
  deltaClass: 'is-up' | 'is-down' | '';
}

export const INSIGHT_TABS: readonly InsightTabMeta[] = [
  { id: 'observatory', label: '观测台' },
  { id: 'topology', label: '知识图谱' },
  { id: 'curve', label: '曲线与涟漪' },
];

export const RELATION_LABELS: Record<RippleDelta['relation'], string> = {
  reviewed: '本次卡片',
  sibling_source: '同源兄弟卡',
  same_topic: '同主题关联',
  collection: '记忆流联动',
};

const clampCount = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);

export function formatTelemetrySummary(telemetry: ReviewSessionTelemetry): FormattedTelemetrySummary {
  const latencyMs = Number.isFinite(telemetry.liveLatencyMs) && telemetry.liveLatencyMs >= 0 ? telemetry.liveLatencyMs : 0;
  const passRate =
    telemetry.sessionPassRatePct !== null && Number.isFinite(telemetry.sessionPassRatePct)
      ? `${Math.max(0, Math.min(100, Math.round(telemetry.sessionPassRatePct)))}%`
      : null;
  return {
    totalRemaining: clampCount(telemetry.totalRemaining),
    urgentCount: clampCount(telemetry.urgentCount),
    unseenCount: clampCount(telemetry.unseenCount),
    sessionReviewed: clampCount(telemetry.sessionReviewed),
    passRateText: passRate,
    latencyText: `${latencyMs.toFixed(0)}ms`,
  };
}

export function formatOutcomeMetrics(outcome: ReviewSubmissionResult): FormattedOutcomeMetrics {
  const diff = outcome.reviewed_card.difficulty;
  return {
    latencyText: Number.isFinite(outcome.engine_latency_ms) && outcome.engine_latency_ms >= 0 ? `${outcome.engine_latency_ms.toFixed(1)} ms` : '—',
    preRecallText: pct(outcome.pre_review_recall),
    postRecallText: pct(outcome.post_review_recall),
    stabilityText: fmtIntervalDays(outcome.reviewed_card.stability),
    difficultyText: diff !== null && Number.isFinite(diff) ? diff.toFixed(1) : '-',
  };
}

export function formatRippleRow(ripple: RippleDelta): FormattedRippleRow {
  const pctVal = (Number.isFinite(ripple.delta) ? ripple.delta : 0) * 100;
  const normalized = Math.abs(pctVal) < 0.05 ? 0 : pctVal;
  return {
    cardId: ripple.card_id,
    relationLabel: RELATION_LABELS[ripple.relation] ?? '关联卡片',
    frontPreview: ripple.front_preview,
    beforeText: pct(ripple.before_recall),
    afterText: pct(ripple.after_recall),
    deltaText: `${normalized >= 0 ? '+' : ''}${normalized.toFixed(1)}%`,
    deltaClass: normalized > 0 ? 'is-up' : normalized < 0 ? 'is-down' : '',
  };
}

export const getCurveChartWidth = (insightWide: boolean): number => (insightWide ? 600 : 412);
