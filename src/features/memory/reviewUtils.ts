import { DAY_MS } from '../../../shared/constants.ts';
import { parseOcclusionPayload } from '../../../shared/occlusion.ts';
import { plainText, segmentClozeTemplate, type ClozeTemplateSegment } from '../../../shared/parser.ts';
import type {
  MiniGradeMode,
  UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
import type { FinalDrillEntry, Sm18IntervalChoice } from '../../../shared/supermemo18.ts';
import {
  computeSm18IntervalChoices,
} from '../../../shared/supermemo18.ts';
import type {
  Card,
  CardKind,
  CardRatingPreview,
  CurveComparison,
  MemoryAnalyticsPayload,
  ReviewRating,
  StreamQueuePayload,
  Topic,
} from '../../../shared/types.ts';
import type { PushLocalUndoInput, ReviewScope, WorkspaceMode } from '../../app/useStore.ts';
import { fmtCompactInterval } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { InsightTab, ReviewSessionTelemetry } from './ReviewInsightDrawer.tsx';

export interface ReviewStageProps {
  snapshotStream: StreamQueuePayload;
  guestPreview?: boolean;
  topics: Topic[];
  readingQueueCount?: number;
  engineMode: string;
  engineLatencyMs: number;
  undoDepth: number;
  reviewScope: ReviewScope | null;
  onClearScope: () => void;
  focusReviewCard: Card | null;
  onFocusReviewCardHandled: () => void;
  retention: number;
  onRetentionChange: (value: number) => void;
  horizonSec: number;
  onHorizonSecChange: (value: number) => void;
  todayReviewsCompleted: number;
  onRefreshSnapshot: (opts?: { force_full?: boolean; include_cards?: boolean }) => Promise<unknown>;
  onMutatedCards: () => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onInspectCard?: (cardId: string) => void;
  analytics?: MemoryAnalyticsPayload | null;
  analyticsLoading?: boolean;
  allCards?: Card[];
  onEnsureAnalytics?: () => void;
  onOpenEngineSettings?: () => void;
  onReviewCardFromInsight?: (card: Card) => void;
  onReviewBranchFromInsight?: (topicId: string, title: string) => void;
  onJumpHorizonFromInsight?: (sec: number) => void;
  onRefreshAllInsights?: () => Promise<void>;
  requestedInsightTab?: InsightTab | null;
  requestedInsightSeq?: number;
  externalInspectedCardId?: string | null;
  onExternalInspectedCardHandled?: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  canUndo?: boolean;
  onUndo?: () => Promise<void> | void;
  onPushLocalUndo?: (entry: PushLocalUndoInput) => void;
  toast: ToastFn;
}

export type DrillMode = 'stream' | 'final_drill' | 'random_test';

export interface FormationDialogState {
  open: boolean;
  tab: 'formation' | 'mercy';
}

export interface NonDefaultModePill {
  label: string;
  tone: string;
  onClear: () => void;
}

export type InlineRichToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; value: string }
  | { kind: 'math'; tex: string }
  | { kind: 'audio'; url: string; startSec: number; endSec: number }
  | { kind: 'wikilink'; label: string };

export interface RenderedOcclusionMask {
  id: string;
  isTarget: boolean;
  hidden: boolean;
  displayText: string;
  className: string;
  leftPct: string;
  topPct: string;
  widthPct: string;
  heightPct: string;
}

export interface RenderedOcclusionStage {
  imageUrl: string;
  masks: RenderedOcclusionMask[];
}

export const HORIZONS: ReadonlyArray<{ sec: number; label: string }> = [
  { sec: 0, label: '现在' },
  { sec: 21600, label: '+6h' },
  { sec: 86400, label: '+1d' },
  { sec: 604800, label: '+7d' },
  { sec: 2592000, label: '+30d' },
];

export const KIND_LABELS: Record<CardKind, string> = {
  cloze: '挖空',
  vocab: '词汇',
  qa: '问答',
  concept: '概念',
  occlusion: '图像遮挡',
};

export const RATINGS: ReadonlyArray<{
  rating: ReviewRating;
  keyHint: string;
  label: string;
  tone: 'again' | 'hard' | 'good' | 'easy';
}> = [
  { rating: 1, keyHint: '1', label: '重来', tone: 'again' },
  { rating: 2, keyHint: '2', label: '困难', tone: 'hard' },
  { rating: 3, keyHint: '3', label: '良好', tone: 'good' },
  { rating: 4, keyHint: '4', label: '轻松', tone: 'easy' },
];

export const RATING_LABELS: Record<ReviewRating, string> = {
  1: '重来',
  2: '困难',
  3: '良好',
  4: '轻松',
};

export const FOCUS_TIMER_PRESETS = [10, 15, 25, 45] as const;
export const MIX_RATIO_OPTIONS = [1, 3, 5, 10] as const;

const INLINE_RICH_TOKEN_RE =
  /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\$([^\s$\n](?:[^$\n]*?[^\s$\n])?)\$|\[audio:([^\]#]+)#t=([\d.]+),([\d.]+)\]|\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;

export function cardRecall(card: Card, engineMode: string): number | null {
  if (engineMode === 'fsrs-6') return card.fsrs_retrievability;
  return card.rwkv_recall ?? card.fsrs_retrievability;
}

export function tokenizeInlineRich(text: string): InlineRichToken[] {
  const tokens: InlineRichToken[] = [];
  const tokenRe = new RegExp(INLINE_RICH_TOKEN_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: 'text', value: text.slice(last, m.index) });
    }
    if (m[1] !== undefined) {
      tokens.push({ kind: 'code', value: m[1] });
    } else if (m[2] !== undefined) {
      tokens.push({ kind: 'bold', value: m[2] });
    } else if (m[3] !== undefined) {
      tokens.push({ kind: 'math', tex: m[3] });
    } else if (m[4] !== undefined) {
      tokens.push({
        kind: 'audio',
        url: m[4],
        startSec: Number(m[5] ?? 0),
        endSec: Number(m[6] ?? 0),
      });
    } else if (m[7] !== undefined) {
      tokens.push({ kind: 'wikilink', label: m[8] ?? m[7] });
    }
    last = tokenRe.lastIndex;
  }
  if (last < text.length) {
    tokens.push({ kind: 'text', value: text.slice(last) });
  }
  return tokens;
}

export function getClozeRenderSegments(
  template: string,
  activeIndex: number,
): ClozeTemplateSegment[] {
  return segmentClozeTemplate(template, activeIndex <= 0 ? null : activeIndex);
}

export function formatClozeMaskText(hint?: string | null): string {
  return `[${hint ? `… ${hint}` : '…'}]`;
}

export function buildOcclusionStage(
  front: string,
  revealed: boolean,
): RenderedOcclusionStage | null {
  const occ = parseOcclusionPayload(front);
  if (!occ) return null;
  return {
    imageUrl: occ.imageUrl,
    masks: occ.masks.map((m) => {
      const isTarget = m.id === occ.targetMaskId;
      const hidden = isTarget ? !revealed : occ.mode === 'hide_all_guess_one';
      return {
        id: m.id,
        isTarget,
        hidden,
        displayText: isTarget && !revealed ? '?' : revealed || !hidden ? m.label : '',
        className: [
          'io-review-mask',
          isTarget ? 'is-target' : 'is-other',
          hidden ? 'is-hidden' : 'is-revealed',
        ].join(' '),
        leftPct: `${m.x * 100}%`,
        topPct: `${m.y * 100}%`,
        widthPct: `${m.w * 100}%`,
        heightPct: `${m.h * 100}%`,
      };
    }),
  };
}

export function formatTopicPreviewText(rawBody: string): string {
  return plainText(rawBody)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function computeTopicTopPercent(priority: number): number {
  return Math.max(0, Math.min(100, 100 - Math.round(priority)));
}

export function computeScopedTopics(topics: Topic[], branchScopeId: string): Topic[] {
  if (!branchScopeId) return topics;
  const childrenMap = new Map<string, string[]>();
  for (const t of topics) {
    if (!t.parent_id) continue;
    const list = childrenMap.get(t.parent_id) ?? [];
    list.push(t.id);
    childrenMap.set(t.parent_id, list);
  }
  const allowed = new Set<string>([branchScopeId]);
  const stack = [branchScopeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const cid of childrenMap.get(cur) ?? []) {
      if (!allowed.has(cid)) {
        allowed.add(cid);
        stack.push(cid);
      }
    }
  }
  return topics.filter((t) => allowed.has(t.id));
}

export function moveSkippedCardsToBack(raw: Card[], skippedCardIds: string[]): Card[] {
  if (skippedCardIds.length === 0 || raw.length <= 1) return raw;
  const skippedSet = new Set(skippedCardIds);
  const front: Card[] = [];
  const back: Card[] = [];
  for (const c of raw) {
    if (skippedSet.has(c.id)) back.push(c);
    else front.push(c);
  }
  return [...front, ...back];
}

export function computeCardIntervalChoices(
  activeCard: Card | null,
  activeCurve: CurveComparison | null,
  ratingPreview: CardRatingPreview | null,
  retention: number,
): Sm18IntervalChoice[] {
  if (!activeCard) return [];
  const elapsedDays = activeCard.last_review_at
    ? Math.max(0, (Date.now() - activeCard.last_review_at) / DAY_MS)
    : 0;
  const fsrsGoodDays =
    ratingPreview?.options[3]?.scheduled_days ?? activeCurve?.fsrs_interval_days ?? null;
  const rwkvDays = activeCard.rwkv_interval_days ?? activeCurve?.rwkv_interval_days ?? null;
  const prevIntervalDays = activeCard.stability ?? null;
  return computeSm18IntervalChoices({
    rwkvIntervalDays: rwkvDays,
    fsrsIntervalDays: fsrsGoodDays,
    prevIntervalDays,
    elapsedDays,
    targetRetention: retention,
  });
}

export function getCardBackLabel(kind: CardKind): string {
  if (kind === 'vocab') return '语境释义';
  if (kind === 'cloze') return '挖空答案';
  if (kind === 'occlusion') return '遮罩目标答案';
  return '参考答案';
}

export function formatBinaryBadHint(
  drillMode: DrillMode,
  ratingPreview: CardRatingPreview | null,
): string {
  if (drillMode === 'final_drill') return '留在错题重练';
  if (ratingPreview?.options[1]) {
    return `${fmtCompactInterval(ratingPreview.options[1].scheduled_days)} · 进巩固`;
  }
  return '重学 · 进巩固';
}

export function formatBinaryGoodHint(
  drillMode: DrillMode,
  ratingPreview: CardRatingPreview | null,
): string {
  if (drillMode === 'final_drill') return '达标出列';
  if (ratingPreview?.options[3]) {
    return fmtCompactInterval(ratingPreview.options[3].scheduled_days);
  }
  return '推进间隔';
}

export function buildTopicLookups(topics: Topic[]): {
  priorityById: Map<string, number>;
  titleById: Map<string, string>;
} {
  const priorityById = new Map<string, number>();
  const titleById = new Map<string, string>();
  for (const t of topics) {
    priorityById.set(t.id, t.priority);
    titleById.set(t.id, t.title);
  }
  return { priorityById, titleById };
}

export function buildCardMoveTitle(card: Card): string {
  return plainText(card.front).slice(0, 48) || `卡片 #${card.numeric_id}`;
}

export function buildResetCardSnapshot(card: Card): Card {
  return {
    ...card,
    state: 0,
    reps: 0,
    lapses: 0,
    stability: null,
    difficulty: null,
    due_at: Date.now(),
    last_review_at: null,
    snoozed_until: 0,
  };
}

export function buildInsightCards(
  allCards: Card[] | undefined,
  streamQueue: Card[],
  activeCard: Card | null,
): Card[] {
  const base = allCards && allCards.length > 0 ? allCards : streamQueue;
  if (activeCard && !base.some((card) => card.id === activeCard.id)) {
    return [activeCard, ...base];
  }
  return base;
}

export function moveSkippedTopicsToBack<T extends { kind: string; id: string }>(
  raw: T[],
  skippedTopicIds: string[],
): T[] {
  if (skippedTopicIds.length === 0 || raw.length <= 1) return raw;
  const skippedSet = new Set(skippedTopicIds);
  const front = raw.filter((item) => !(item.kind === 'topic' && skippedSet.has(item.id)));
  const back = raw.filter((item) => item.kind === 'topic' && skippedSet.has(item.id));
  return [...front, ...back];
}

export function filterNeuralScopeCards(
  allCards: Card[],
  scopeId: string,
  topicIds?: string[],
): Card[] {
  const allowedTopics = new Set(topicIds ?? [scopeId]);
  return allCards
    .filter((c) => !c.suspended && c.topic_id && allowedTopics.has(c.topic_id))
    .sort((a, b) => a.due_at - b.due_at);
}

export function formatFinalDrillToast(res: {
  graduated: boolean;
  nextQueue: FinalDrillEntry[];
  shouldCheck20Rules: boolean;
  attempts: number;
}): string {
  if (res.graduated) {
    return res.nextQueue.length === 0
      ? '巩固演练全部通关，已返回实时记忆流'
      : `已巩固出列，剩余 ${res.nextQueue.length} 张待演练`;
  }
  if (res.shouldCheck20Rules) {
    return `已放回演练队尾（第 ${res.attempts} 次重试）— 建议对照 20 条原则精简或拆分此卡`;
  }
  return '未通过巩固演练，已移至队尾稍后再次提取';
}

export function buildSessionTelemetry(params: {
  totalRemaining: number;
  urgentCount: number;
  unseenCount: number;
  stableCount: number;
  sessionReviewed: number;
  sessionPassed: number;
  sessionTotalMs: number;
  todayReviewsCompleted: number;
  engineMode: string;
  liveLatencyMs: number;
  drillRemaining: number;
}): ReviewSessionTelemetry {
  const { sessionReviewed, sessionPassed, sessionTotalMs, todayReviewsCompleted } = params;
  return {
    totalRemaining: params.totalRemaining,
    urgentCount: params.urgentCount,
    unseenCount: params.unseenCount,
    stableCount: params.stableCount,
    sessionReviewed,
    sessionPassRatePct:
      sessionReviewed > 0 ? Math.round((sessionPassed / sessionReviewed) * 100) : null,
    sessionAvgSec:
      sessionReviewed > 0 ? (sessionTotalMs / sessionReviewed / 1000).toFixed(1) : null,
    todayTotalCount: Math.max(todayReviewsCompleted, sessionReviewed),
    engineMode: params.engineMode,
    liveLatencyMs: params.liveLatencyMs,
    drillRemaining: params.drillRemaining,
  };
}

export function formatGradeModeToast(next: MiniGradeMode): string {
  return next === 'binary'
    ? '已切至极简二档映射（不知道→1 / 知道→3）'
    : '已切至 RWKV 原生四档评分（1 重来 · 2 困难 · 3 良好 · 4 轻松）';
}

export function formatMixModeToast(next: UnifiedStreamMode, cardsPerTopic: number): string {
  if (next === 'mixed') return `已切至混合学习流（卡片与到期阅读主题按 ${cardsPerTopic}:1 交织）`;
  if (next === 'topics') return '已切至纯阅读主题流（仅展示到期渐进阅读文档）';
  return '已切至纯记忆卡流';
}

export function resolveNonDefaultModePill(params: {
  drillMode: DrillMode;
  drillCount: number;
  reviewScopeKind?: ReviewScope['kind'];
  isCustomCardScope: boolean;
  streamMixMode: UnifiedStreamMode;
  cardsPerTopic: number;
  onClearDrill: () => void;
  onClearMix: () => void;
}): NonDefaultModePill | null {
  if (params.drillMode === 'final_drill') {
    return {
      label: `错题巩固 (${params.drillCount})`,
      tone: 'is-drill',
      onClear: params.onClearDrill,
    };
  }
  if (params.drillMode === 'random_test' && params.reviewScopeKind !== 'random_branch') {
    return { label: '随机抽测', tone: 'is-random', onClear: params.onClearDrill };
  }
  if (params.drillMode === 'stream' && !params.isCustomCardScope && params.streamMixMode === 'mixed') {
    return {
      label: `混合流 ${params.cardsPerTopic}:1`,
      tone: 'is-mix',
      onClear: params.onClearMix,
    };
  }
  if (params.drillMode === 'stream' && !params.isCustomCardScope && params.streamMixMode === 'topics') {
    return { label: '纯阅读', tone: 'is-mix', onClear: params.onClearMix };
  }
  return null;
}
