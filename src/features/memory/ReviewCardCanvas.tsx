import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  FileText,
  FolderTree,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  SlidersHorizontal,
  Target,
  TrendingUp,
} from 'lucide-react';
import { Fragment, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { ProgressiveHint } from '../../../shared/cognitiveScheduler.ts';
import { LEECH_LAPSE_THRESHOLD } from '../../../shared/constants.ts';
import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type { Rule20LintReport } from '../../../shared/supermemo18.ts';
import type { Card, CardRatingPreview, ReviewRating, Topic } from '../../../shared/types.ts';
import type { ElementParametersTarget } from '../../app/ElementParametersDialog.tsx';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import type { TodayFlowState } from '../../app/todayFlowModel.ts';
import type { ReviewScope, WorkspaceMode } from '../../app/useStore.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import type { RecallDiffResult } from '../../lib/moduleEnhancements.ts';
import { fmtCompactInterval, pct } from '../../ui/Formatters.ts';
import { CompletionCheckmark } from '../../ui/motion.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import { AudioClipPlayer, MathInline } from '../../ui/RichRenderers.tsx';
import { EmptyState, FlashcardSkeleton } from '../../ui/Skeleton.tsx';
import { ReviewCardActions, ReviewTopicCard } from './ReviewCardActions.tsx';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  REVIEW_HEADER_MIN_HEIGHT_PX,
  computeStableCardMinHeight,
} from './reviewRhythm.ts';
import {
  buildCardMoveTitle,
  buildOcclusionStage,
  formatCardBreadcrumb,
  formatClozeMaskText,
  formatHintDisplayText,
  getCardBackLabel,
  getClozeRenderSegments,
  KIND_LABELS,
  tokenizeInlineRich,
  type DrillMode,
} from './reviewUtils.ts';

function renderInlineRich(text: string): ReactNode {
  return (
    <>
      {tokenizeInlineRich(text).map((tok, k) => {
        switch (tok.kind) {
          case 'text':
            return <Fragment key={`it-${k}`}>{tok.value}</Fragment>;
          case 'code':
            return <code key={`ic-${k}`}>{tok.value}</code>;
          case 'bold':
            return <strong key={`ib-${k}`}>{tok.value}</strong>;
          case 'math':
            return <MathInline key={`im-${k}`} tex={tok.tex} />;
          case 'audio':
            return <AudioClipPlayer key={`ia-${k}`} url={tok.url} startSec={tok.startSec} endSec={tok.endSec} />;
          case 'wikilink':
            return <span key={`iw-${k}`} className="mem-wikilink">{tok.label}</span>;
        }
      })}
    </>
  );
}

function renderLinesRich(text: string): ReactNode {
  return text.split('\n').map((line, i) => (
    <Fragment key={`ln-${i}`}>
      {i > 0 && <br />}
      {renderInlineRich(line)}
    </Fragment>
  ));
}

function renderClozeFront(template: string, activeIndex: number, revealed: boolean): ReactNode {
  return (
    <>
      {getClozeRenderSegments(template, activeIndex).map((seg, idx) => {
        if (seg.type === 'text') return <Fragment key={`txt-${idx}`}>{renderLinesRich(seg.text)}</Fragment>;
        const ans = seg.answer.trim();
        if (!seg.isTarget) return <Fragment key={`oth-${idx}`}>{ans}</Fragment>;
        return revealed ? (
          <span key={`clz-${idx}-r`} className="mem-cloze is-revealed">{ans}</span>
        ) : (
          <span key={`clz-${idx}-m`} className="mem-cloze is-masked">{formatClozeMaskText(seg.hint)}</span>
        );
      })}
    </>
  );
}

export interface ReviewCardCanvasProps {
  streamLoading: boolean;
  activeTopicItem: Topic | null;
  activeCard: Card | null;
  pinnedCard: Card | null;
  topicBodyCache: Record<string, string>;
  topicTitleById: Map<string, string>;
  sourceTopicTitle: string | null;
  topicActionBusy: boolean;
  revealed: boolean;
  submitting: boolean;
  scheduling: boolean;
  retention: number;
  currentRecall: number | null;
  isRwkv: boolean;
  gradeMode: MiniGradeMode;
  drillMode: DrillMode;
  sessionDrillCount: number;
  effectiveMixMode: UnifiedStreamMode;
  sessionReviewed: number;
  todayReviewsCompleted: number;
  todayFlow: TodayFlowState;
  viewingHistory: boolean;
  onContinueBeyondQuota: () => void;
  horizonSec: number;
  reviewScope: ReviewScope | null;
  focusScreen: boolean;
  ratingPreview: CardRatingPreview | null;
  pressedRating: ReviewRating | null;
  typeCheckEnabled: boolean;
  typedAnswer: string;
  recallDiff: RecallDiffResult | null;
  typeInputRef: RefObject<HTMLInputElement | null>;
  activeCard20Rules: Rule20LintReport | null;
  cardMenuOpen: boolean;
  intervalPickerOpen: boolean;
  effectiveCanUndo: boolean;
  hintLevel: 0 | 1 | 2;
  activeHint: ProgressiveHint | null;
  intervalPickerNode?: ReactNode;

  onSetCardMenuOpen: (open: boolean) => void;
  onReveal: () => void;
  onAdvanceHint: () => void;
  onSubmitRating: (rating: ReviewRating) => Promise<void> | void;
  onToggleTypeCheck: () => void;
  onTypedAnswerChange: (value: string) => void;
  onSkipCard: () => void;
  onToggleIntervalPicker: () => void;
  onRunUndo: () => Promise<void> | void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onSelectInsightTab: (tab: InsightTab) => void;
  onSetParamsTarget: (target: ElementParametersTarget) => void;
  onSetMoveTarget: (target: MoveElementTarget) => void;
  onSetEditingCard: (card: Card) => void;
  onSetTriageCard: (card: Card) => void;
  onOpenResetConfirm: () => void;
  onAdvanceStreamTopic: (topic: Topic) => Promise<void> | void;
  onDismissStreamTopic: (topic: Topic) => Promise<void> | void;
  onSkipStreamTopic: (topic: Topic) => void;
  onSetConfirmDoneTopic: (topic: Topic) => void;
  onSelectDrillMode: (mode: DrillMode) => Promise<void> | void;
  onHorizonSecChange: (sec: number) => void;
  onClearScope: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
}

function TodayFlowCompleteCard({ props }: { props: ReviewCardCanvasProps }) {
  const memCopy = useWorkspaceCopy().memory;
  const { todayFlow } = props;
  const showDrillBtn = props.drillMode === 'stream' && props.sessionDrillCount > 0;
  const hasRemaining = Boolean(props.activeCard || props.activeTopicItem);
  return (
    <div className="mem-empty-card mem-today-complete is-card-enter is-stage-centered" data-today-flow-complete="true">
      <EmptyState
        compact
        icon={<CompletionCheckmark size={34} />}
        title={memCopy.todayGoalTitle}
        description={
          <>
            {memCopy.todayGoalDesc(todayFlow.effectiveTodayCompleted)}
            {todayFlow.backlogHiddenCount > 0 && (
              <span className="mem-calm-backlog-note">
                {memCopy.todayGoalBacklogNote(todayFlow.backlogHiddenCount)}
              </span>
            )}
          </>
        }
        actions={
          <>
            {hasRemaining && (
              <button
                type="button"
                className="btn"
                data-continue-beyond-quota="true"
                onClick={props.onContinueBeyondQuota}
              >
                {memCopy.continueBeyondQuota}
              </button>
            )}
            {showDrillBtn && (
              <button
                type="button"
                className="btn"
                onClick={() => void props.onSelectDrillMode('final_drill')}
              >
                <Target size={13} strokeWidth={1.75} />
                <span>进入错题巩固 ({props.sessionDrillCount})</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-solid"
              onClick={() => props.onNavigate('read')}
            >
              {memCopy.backToRead}
            </button>
          </>
        }
      />
    </div>
  );
}

function ReviewEmptyCard({ props }: { props: ReviewCardCanvasProps }) {
  const memCopy = useWorkspaceCopy().memory;
  const showDrillBtn = props.drillMode === 'stream' && props.sessionDrillCount > 0;
  return (
    <div className="mem-empty-card is-card-enter is-stage-centered">
      <EmptyState
        compact
        icon={
          props.sessionReviewed > 0 ? (
            <CompletionCheckmark size={34} />
          ) : (
            <CheckCircle2 size={20} strokeWidth={1.75} />
          )
        }
        title={
          props.effectiveMixMode === 'topics'
            ? memCopy.emptyClear
            : props.sessionReviewed > 0
              ? memCopy.emptyDone
              : memCopy.emptyClear
        }
        description={
          <>
            今日已完成{' '}
            <strong className="mono">{Math.max(props.todayReviewsCompleted, props.sessionReviewed)}</strong>{' '}
            次复习
            {props.horizonSec === 0
              ? '，可以提前预习明天的内容，或回到精读台继续阅读。'
              : '。'}
          </>
        }
        actions={
          <>
            {showDrillBtn && (
              <button
                type="button"
                className="btn btn-solid"
                onClick={() => void props.onSelectDrillMode('final_drill')}
              >
                <Target size={13} strokeWidth={1.75} />
                <span>进入错题巩固 ({props.sessionDrillCount})</span>
              </button>
            )}
            {props.horizonSec < 86400 && (
              <button type="button" className="btn" onClick={() => props.onHorizonSecChange(86400)}>
                {memCopy.advance1d}
              </button>
            )}
            {props.horizonSec > 0 && (
              <button type="button" className="btn" onClick={() => props.onHorizonSecChange(0)}>
                {memCopy.backToNow}
              </button>
            )}
            {Boolean(props.reviewScope) && (
              <button type="button" className="btn" onClick={props.onClearScope}>
                {memCopy.subStream}
              </button>
            )}
            <button
              type="button"
              className={showDrillBtn ? 'btn' : 'btn btn-solid'}
              onClick={() => props.onNavigate('read')}
            >
              {memCopy.backToRead}
            </button>
          </>
        }
      />
    </div>
  );
}

function ReviewCardHeader({ props, card }: { props: ReviewCardCanvasProps; card: Card }) {
  const memCopy = useWorkspaceCopy().memory;
  const breadcrumbText = formatCardBreadcrumb(card.context_breadcrumb, props.sourceTopicTitle, card.deck_name);
  const originLabel = `${breadcrumbText} · ${props.pinnedCard ? '★ ' : ''}${KIND_LABELS[card.kind]}`;

  const renderMenuBtn = (
    icon: ReactNode,
    label: string,
    action: () => void,
    opts?: { kbd?: string; danger?: boolean; disabled?: boolean },
  ) => (
    <button
      type="button"
      className={`mem-card-menu-item${opts?.danger ? ' is-danger' : ''}`}
      disabled={opts?.disabled}
      onClick={() => {
        props.onSetCardMenuOpen(false);
        action();
      }}
    >
      {icon}
      <span>{label}</span>
      {Boolean(opts?.kbd) && <kbd className="mono mem-kbd-hint">{opts?.kbd}</kbd>}
    </button>
  );

  return (
    <header className="mem-card-meta" style={{ minHeight: REVIEW_HEADER_MIN_HEIGHT_PX }}>
      <div className="mem-card-origin">
        {card.topic_id ? (
          <button
            type="button"
            className="mem-breadcrumb mem-breadcrumb-link"
            title={`${breadcrumbText} · ${memCopy.openSource}`}
            onClick={() => props.onOpenTopic(card.topic_id!)}
          >
            {originLabel}
          </button>
        ) : (
          <span className="mem-breadcrumb" title={`${breadcrumbText} · ${KIND_LABELS[card.kind]}`}>
            {originLabel}
          </span>
        )}
      </div>

      <div className="mem-card-badges">
        {props.revealed && card.reps > 0 && (
          <span className="mem-card-meta-inline mem-micro-desktop-only mono">
            已巩固 {fmtCompactInterval(card.stability)} · 难度{' '}
            {card.difficulty !== null ? card.difficulty.toFixed(1) : '-'}
          </span>
        )}
        {props.revealed && card.lapses >= LEECH_LAPSE_THRESHOLD && (
          <button
            type="button"
            className="btn btn-sm mem-leech-triage-btn"
            title="优化较难卡片（拆分 / 重写 / 暂停）"
            onClick={() => props.onSetTriageCard(card)}
          >
            <AlertTriangle size={12} strokeWidth={1.75} />
            <span className="tabular-nums">难题优化 ({card.lapses}次遗忘)</span>
          </button>
        )}
        {props.revealed && (
          <span
            className={`mem-recall-readout mono${
              props.currentRecall !== null && props.currentRecall < props.retention ? ' is-low' : ''
            }`}
            title="预计记住概率"
          >
            记忆度 {card.reps === 0 ? '新卡' : pct(props.currentRecall)}
          </span>
        )}

        <div className={`mem-card-hover-actions${props.cardMenuOpen ? ' is-open' : ''}`}>
          <button
            type="button"
            className="mem-card-icon-btn mem-micro-desktop-only"
            title="就地编辑 / 精简卡片 (Q)"
            aria-label="编辑卡片"
            onClick={() => props.onSetEditingCard(card)}
          >
            <Pencil size={12} strokeWidth={1.75} />
          </button>
          <UiPopover open={props.cardMenuOpen} onOpenChange={props.onSetCardMenuOpen}>
            <UiPopoverTrigger
              className="mem-card-icon-btn mem-card-more-trigger"
              aria-label="卡片更多操作"
              title="卡片操作与来源"
            >
              <MoreHorizontal size={14} strokeWidth={1.75} />
            </UiPopoverTrigger>
            <UiPopoverContent align="end" sideOffset={6} className="mem-card-menu">
              {Boolean(card.topic_id) &&
                renderMenuBtn(<BookOpen size={13} strokeWidth={1.75} />, '查看原文', () => props.onOpenTopic(card.topic_id!), { kbd: '⌃↑' })}
              {Boolean(card.note_id) &&
                renderMenuBtn(<FileText size={13} strokeWidth={1.75} />, '查看笔记', () => props.onOpenNote(card.note_id!))}
              {renderMenuBtn(<Pencil size={13} strokeWidth={1.75} />, '编辑卡片', () => props.onSetEditingCard(card), { kbd: 'Q' })}
              {renderMenuBtn(<SlidersHorizontal size={13} strokeWidth={1.75} />, '调整复习计划', () => props.onSetParamsTarget({ kind: 'card', card }), { kbd: '⌃⇧P' })}
              {renderMenuBtn(
                <FolderTree size={13} strokeWidth={1.75} />,
                '移动到其他文件夹',
                () => props.onSetMoveTarget({ kind: 'card', id: card.id, title: buildCardMoveTitle(card), currentParentId: card.topic_id }),
                { kbd: '⇧⌃V' },
              )}
              <hr className="mem-row-menu-sep" />
              {renderMenuBtn(<TrendingUp size={13} strokeWidth={1.75} />, '记忆曲线与洞察', () => props.onSelectInsightTab('curve'))}
              {renderMenuBtn(<CalendarClock size={13} strokeWidth={1.75} />, '自选下次复习时间', props.onToggleIntervalPicker, { kbd: 'J', disabled: props.submitting })}
              {card.reps > 0 &&
                renderMenuBtn(<RotateCcw size={13} strokeWidth={1.75} />, '重置学习记录', props.onOpenResetConfirm, { danger: true, disabled: props.submitting || props.scheduling })}
            </UiPopoverContent>
          </UiPopover>
        </div>
      </div>
    </header>
  );
}

function ReviewCardBack({ props, card }: { props: ReviewCardCanvasProps; card: Card }) {
  const firstLintIssue = props.activeCard20Rules?.issues[0] ?? null;
  return (
    <div className="mem-card-back">
      {props.recallDiff !== null && (
        <div className="mem-diff-box" aria-label="默写比对结果">
          <div className="mem-diff-head mono tabular-nums">
            <span>默写比对</span>
            <strong className={props.recallDiff.exact ? 'is-jade' : ''}>
              {props.recallDiff.exact
                ? '完全一致 · 100%'
                : `匹配度 ${Math.round(props.recallDiff.accuracy * 100)}%`}
            </strong>
          </div>
          <div className="mem-diff-tokens">
            {props.recallDiff.tokens.map((tok, i) => (
              <span key={`${tok.kind}-${i}`} className={`mem-diff-tok is-${tok.kind}`}>
                {tok.text}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="mem-back-label mono">{getCardBackLabel(card.kind)}</div>
      <div className="mem-back-text">{renderLinesRich(card.back)}</div>
      {Boolean(card.reference) && <div className="mem-card-ref">出处：{card.reference}</div>}
      {firstLintIssue !== null && (
        <div className="sm18-lint-inline">
          <span className="sm18-lint-inline-copy">
            <strong>卡片优化建议 #{firstLintIssue.ruleNumber}</strong>{' '}
            {firstLintIssue.ruleTitle}：{firstLintIssue.message}
          </span>
          <button type="button" className="btn-link" onClick={() => props.onSetTriageCard(card)}>
            拆分优化 ↗
          </button>
        </div>
      )}
    </div>
  );
}

export function ReviewCardCanvas(props: ReviewCardCanvasProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const activeCardId = props.activeCard?.id ?? null;
  const [bodyHeightLock, setBodyHeightLock] = useState<{
    cardId: string | null;
    minHeight: number;
  }>({ cardId: activeCardId, minHeight: 0 });

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || activeCardId === null) return;
    const measured = el.getBoundingClientRect().height;
    setBodyHeightLock((prev) => {
      const cardChanged = prev.cardId !== activeCardId;
      const nextMinHeight = computeStableCardMinHeight(prev.minHeight, measured, cardChanged);
      if (!cardChanged && nextMinHeight === prev.minHeight) return prev;
      return { cardId: activeCardId, minHeight: nextMinHeight };
    });
  }, [activeCardId, props.revealed]);

  if (props.streamLoading && !props.activeCard && !props.activeTopicItem) {
    return <FlashcardSkeleton />;
  }

  if (!props.viewingHistory && !props.pinnedCard && props.todayFlow.showCalmCompletion) {
    return <TodayFlowCompleteCard props={props} />;
  }

  if (props.activeTopicItem) {
    return (
      <ReviewTopicCard
        topic={props.activeTopicItem}
        topicBodyCache={props.topicBodyCache}
        topicTitleById={props.topicTitleById}
        topicActionBusy={props.topicActionBusy}
        cardMenuOpen={props.cardMenuOpen}
        onSetCardMenuOpen={props.onSetCardMenuOpen}
        onSetParamsTarget={props.onSetParamsTarget}
        onSetMoveTarget={props.onSetMoveTarget}
        onDismissStreamTopic={props.onDismissStreamTopic}
        onSetConfirmDoneTopic={props.onSetConfirmDoneTopic}
        onOpenTopic={props.onOpenTopic}
        onAdvanceStreamTopic={props.onAdvanceStreamTopic}
        onSkipStreamTopic={props.onSkipStreamTopic}
      />
    );
  }

  if (!props.activeCard) return <ReviewEmptyCard props={props} />;

  const card = props.activeCard;
  const occlusionStage = card.kind === 'occlusion' ? buildOcclusionStage(card.front, props.revealed) : null;
  const lockedBodyMinHeight = bodyHeightLock.cardId === card.id ? bodyHeightLock.minHeight : 0;

  return (
    <article className="mem-flashcard is-stage-centered" aria-live="polite">
      <ReviewCardHeader props={props} card={card} />

      <div
        ref={bodyRef}
        key={card.id}
        className="mem-card-body is-card-enter"
        style={lockedBodyMinHeight > 0 ? { minHeight: lockedBodyMinHeight } : undefined}
      >
        {card.kind === 'occlusion' && occlusionStage !== null ? (
          <div className="io-review-stage">
            <img src={occlusionStage.imageUrl} alt="图像遮挡题目" className="io-review-img" />
            {occlusionStage.masks.map((m) => (
              <div
                key={m.id}
                className={m.className}
                style={{ left: m.leftPct, top: m.topPct, width: m.widthPct, height: m.heightPct }}
              >
                {m.displayText}
              </div>
            ))}
          </div>
        ) : (
          <div className="mem-card-front serif">
            {card.kind === 'cloze' || card.kind === 'vocab'
              ? renderClozeFront(card.front, card.cloze_index, props.revealed)
              : renderLinesRich(card.front)}
          </div>
        )}

        {!props.revealed && props.activeHint !== null && (
          <div className="mem-hint-strip" role="status" aria-live="polite">
            <span className="mem-hint-label mono">{props.activeHint.label}</span>
            <span className="mem-hint-text">{formatHintDisplayText(props.activeHint.text)}</span>
          </div>
        )}

        {!props.revealed && props.typeCheckEnabled && card.kind !== 'occlusion' && (
          <div className="mem-typecheck-box">
            <input
              ref={props.typeInputRef}
              type="text"
              className="text-in mem-typecheck-input"
              value={props.typedAnswer}
              placeholder="输入默写答案后按 Enter 揭示并自动比对…"
              aria-label="默写答案输入框"
              onChange={(e) => props.onTypedAnswerChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  props.onReveal();
                }
              }}
            />
          </div>
        )}

        <div
          style={{
            opacity: props.revealed ? 1 : 0,
            transition: 'opacity var(--dur-base) var(--ease-out)',
          }}
        >
          {Boolean(props.revealed) && <ReviewCardBack props={props} card={card} />}
        </div>
      </div>

      <ReviewCardActions
        activeCard={card}
        revealed={props.revealed}
        submitting={props.submitting}
        gradeMode={props.gradeMode}
        drillMode={props.drillMode}
        focusScreen={props.focusScreen}
        ratingPreview={props.ratingPreview}
        pressedRating={props.pressedRating}
        typeCheckEnabled={props.typeCheckEnabled}
        intervalPickerOpen={props.intervalPickerOpen}
        effectiveCanUndo={props.effectiveCanUndo}
        hintLevel={props.hintLevel}
        intervalPickerNode={props.intervalPickerNode}
        onReveal={props.onReveal}
        onAdvanceHint={props.onAdvanceHint}
        onSubmitRating={props.onSubmitRating}
        onToggleTypeCheck={props.onToggleTypeCheck}
        onSkipCard={props.onSkipCard}
        onToggleIntervalPicker={props.onToggleIntervalPicker}
        onRunUndo={props.onRunUndo}
        onSelectInsightTab={props.onSelectInsightTab}
      />
    </article>
  );
}
