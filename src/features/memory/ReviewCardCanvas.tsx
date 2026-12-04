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
import { Fragment, type ReactNode, type RefObject } from 'react';
import type { ProgressiveHint } from '../../../shared/cognitiveScheduler.ts';
import { LEECH_LAPSE_THRESHOLD } from '../../../shared/constants.ts';
import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type { Rule20LintReport } from '../../../shared/supermemo18.ts';
import type {
  Card,
  CardRatingPreview,
  ReviewRating,
  Topic,
} from '../../../shared/types.ts';
import type { ElementParametersTarget } from '../../app/ElementParametersDialog.tsx';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import type { ReviewScope, WorkspaceMode } from '../../app/useStore.ts';
import type { RecallDiffResult } from '../../lib/moduleEnhancements.ts';
import { fmtCompactInterval, pct } from '../../ui/Formatters.ts';
import { CompletionCheckmark } from '../../ui/motion.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import { AudioClipPlayer, MathInline } from '../../ui/RichRenderers.tsx';
import { EmptyState, FlashcardSkeleton } from '../../ui/Skeleton.tsx';
import { ReviewCardActions, ReviewTopicCard } from './ReviewCardActions.tsx';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  buildCardMoveTitle,
  buildOcclusionStage,
  formatClozeMaskText,
  getCardBackLabel,
  getClozeRenderSegments,
  KIND_LABELS,
  tokenizeInlineRich,
  type DrillMode,
} from './reviewUtils.ts';

function renderInlineRich(text: string): ReactNode {
  const tokens = tokenizeInlineRich(text);
  return (
    <>
      {tokens.map((tok, k) => {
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
            return (
              <AudioClipPlayer
                key={`ia-${k}`}
                url={tok.url}
                startSec={tok.startSec}
                endSec={tok.endSec}
              />
            );
          case 'wikilink':
            return (
              <span key={`iw-${k}`} className="mem-wikilink">
                {tok.label}
              </span>
            );
        }
      })}
    </>
  );
}

function renderLinesRich(text: string): ReactNode {
  const lines = text.split('\n');
  return lines.map((line, i) => (
    <Fragment key={`ln-${i}`}>
      {i > 0 && <br />}
      {renderInlineRich(line)}
    </Fragment>
  ));
}

function formatHintDisplayText(raw: string): string {
  const [skeletonPart, ...rest] = raw.split(' · 语境：');
  const collapsed = skeletonPart!
    .replace(/(?:_\s+){8,}_/g, '_ _ _ … _ _ _')
    .replace(/([^\s_…]) (?=[^\s_…（(])/g, (m, prev: string) => (prev === '·' ? m : prev))
    .replace(/([^\s_…]) (?=[（(])/g, '$1');
  return rest.length > 0 ? `${collapsed} · 语境：${rest.join(' · 语境：')}` : collapsed;
}

function renderClozeFront(template: string, activeIndex: number, revealed: boolean): ReactNode {
  const segments = getClozeRenderSegments(template, activeIndex);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <Fragment key={`txt-${idx}`}>{renderLinesRich(seg.text)}</Fragment>;
        }
        const ans = seg.answer.trim();
        if (seg.isTarget) {
          if (revealed) {
            return (
              <span key={`clz-${idx}-r`} className="mem-cloze is-revealed">
                {ans}
              </span>
            );
          }
          return (
            <span key={`clz-${idx}-m`} className="mem-cloze is-masked">
              {formatClozeMaskText(seg.hint)}
            </span>
          );
        }
        return <Fragment key={`oth-${idx}`}>{ans}</Fragment>;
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

export function ReviewCardCanvas({
  streamLoading,
  activeTopicItem,
  activeCard,
  pinnedCard,
  topicBodyCache,
  topicTitleById,
  sourceTopicTitle,
  topicActionBusy,
  revealed,
  submitting,
  scheduling,
  retention,
  currentRecall,
  isRwkv,
  gradeMode,
  drillMode,
  sessionDrillCount,
  effectiveMixMode,
  sessionReviewed,
  todayReviewsCompleted,
  horizonSec,
  reviewScope,
  focusScreen,
  ratingPreview,
  pressedRating,
  typeCheckEnabled,
  typedAnswer,
  recallDiff,
  typeInputRef,
  activeCard20Rules,
  cardMenuOpen,
  intervalPickerOpen,
  effectiveCanUndo,
  hintLevel,
  activeHint,
  intervalPickerNode,
  onSetCardMenuOpen,
  onReveal,
  onAdvanceHint,
  onSubmitRating,
  onToggleTypeCheck,
  onTypedAnswerChange,
  onSkipCard,
  onToggleIntervalPicker,
  onRunUndo,
  onOpenTopic,
  onOpenNote,
  onSelectInsightTab,
  onSetParamsTarget,
  onSetMoveTarget,
  onSetEditingCard,
  onSetTriageCard,
  onOpenResetConfirm,
  onAdvanceStreamTopic,
  onDismissStreamTopic,
  onSkipStreamTopic,
  onSetConfirmDoneTopic,
  onSelectDrillMode,
  onHorizonSecChange,
  onClearScope,
  onNavigate,
}: ReviewCardCanvasProps) {
  if (streamLoading && !activeCard && !activeTopicItem) {
    return <FlashcardSkeleton />;
  }

  if (activeTopicItem) {
    return (
      <ReviewTopicCard
        topic={activeTopicItem}
        topicBodyCache={topicBodyCache}
        topicTitleById={topicTitleById}
        topicActionBusy={topicActionBusy}
        cardMenuOpen={cardMenuOpen}
        onSetCardMenuOpen={onSetCardMenuOpen}
        onSetParamsTarget={onSetParamsTarget}
        onSetMoveTarget={onSetMoveTarget}
        onDismissStreamTopic={onDismissStreamTopic}
        onSetConfirmDoneTopic={onSetConfirmDoneTopic}
        onOpenTopic={onOpenTopic}
        onAdvanceStreamTopic={onAdvanceStreamTopic}
        onSkipStreamTopic={onSkipStreamTopic}
      />
    );
  }

  if (!activeCard) {
    return (
      <div className="mem-empty-card is-card-enter">
        <EmptyState
          compact
          icon={
            sessionReviewed > 0 ? (
              <CompletionCheckmark size={34} />
            ) : (
              <CheckCircle2 size={20} strokeWidth={1.75} />
            )
          }
          title={
            effectiveMixMode === 'topics'
              ? '当前时刻暂无到期的渐进阅读主题'
              : sessionReviewed > 0
                ? '本轮复习已全部完成'
                : '当前时刻暂无跌破保留线的记忆卡'
          }
          description={
            <>
              今日已完成{' '}
              <strong className="mono">{Math.max(todayReviewsCompleted, sessionReviewed)}</strong>{' '}
              次回忆调度
              {horizonSec === 0
                ? '，可以推演 +1d 提前预习明日曲线，或回到精读台继续渐进蒸馏。'
                : '。'}
            </>
          }
          actions={
            <>
              {drillMode === 'stream' && sessionDrillCount > 0 && (
                <button
                  type="button"
                  className="btn btn-solid"
                  onClick={() => void onSelectDrillMode('final_drill')}
                >
                  <Target size={13} strokeWidth={1.75} />
                  <span>进入错题巩固 ({sessionDrillCount})</span>
                </button>
              )}
              {horizonSec < 86400 && (
                <button type="button" className="btn" onClick={() => onHorizonSecChange(86400)}>
                  时间推演 +1d
                </button>
              )}
              {horizonSec > 0 && (
                <button type="button" className="btn" onClick={() => onHorizonSecChange(0)}>
                  回到现在
                </button>
              )}
              {reviewScope && (
                <button type="button" className="btn" onClick={onClearScope}>
                  查看全库队列
                </button>
              )}
              <button
                type="button"
                className={drillMode === 'stream' && sessionDrillCount > 0 ? 'btn' : 'btn btn-solid'}
                onClick={() => onNavigate('read')}
              >
                返回精读台
              </button>
            </>
          }
        />
      </div>
    );
  }

  const occlusionStage =
    activeCard.kind === 'occlusion' ? buildOcclusionStage(activeCard.front, revealed) : null;
  const breadcrumbText = (
    activeCard.context_breadcrumb || sourceTopicTitle || activeCard.deck_name
  ).replace(/\s*[▸›]\s*/g, ' › ');

  return (
    <article className="mem-flashcard" aria-live="polite">
      <header className="mem-card-meta">
        <div className="mem-card-origin">
          <span
            className="mem-breadcrumb"
            title={`${breadcrumbText} · ${pinnedCard ? '指定精修 · ' : ''}${KIND_LABELS[activeCard.kind]}`}
          >
            {breadcrumbText}
            {' · '}
            {pinnedCard ? '指定精修 · ' : ''}
            {KIND_LABELS[activeCard.kind]}
          </span>
        </div>

        <div className="mem-card-badges">
          {revealed && activeCard.reps > 0 && (
            <span className="mem-card-meta-inline mem-micro-desktop-only mono">
              稳定度 {fmtCompactInterval(activeCard.stability)} · 难度{' '}
              {activeCard.difficulty !== null ? activeCard.difficulty.toFixed(1) : '-'}
            </span>
          )}
          {revealed && activeCard.lapses >= LEECH_LAPSE_THRESHOLD && (
            <button
              type="button"
              className="btn btn-sm mem-leech-triage-btn"
              title="启动顽固卡诊疗工作流（拆分 / 重述 / 暂停）"
              onClick={() => onSetTriageCard(activeCard)}
            >
              <AlertTriangle size={12} strokeWidth={1.75} />
              <span className="tabular-nums">顽固卡诊疗 ({activeCard.lapses}忘)</span>
            </button>
          )}
          {revealed && (
            <span
              className={`mem-recall-readout mono${
                currentRecall !== null && currentRecall < retention ? ' is-low' : ''
              }`}
              title={isRwkv ? 'RWKV 实时回忆概率 R(t)' : 'FSRS-6 实时回忆概率 R(t)'}
            >
              回忆率 {activeCard.reps === 0 ? '新卡' : pct(currentRecall)}
            </span>
          )}

          <div className={`mem-card-hover-actions${cardMenuOpen ? ' is-open' : ''}`}>
            <button
              type="button"
              className="mem-card-icon-btn mem-micro-desktop-only"
              title="就地编辑 / 精简卡片 (Q)"
              aria-label="编辑卡片"
              onClick={() => onSetEditingCard(activeCard)}
            >
              <Pencil size={12} strokeWidth={1.75} />
            </button>
            <UiPopover open={cardMenuOpen} onOpenChange={onSetCardMenuOpen}>
              <UiPopoverTrigger
                className="mem-card-icon-btn mem-card-more-trigger"
                aria-label="卡片更多操作"
                title="卡片操作与来源"
              >
                <MoreHorizontal size={14} strokeWidth={1.75} />
              </UiPopoverTrigger>
              <UiPopoverContent align="end" sideOffset={6} className="mem-card-menu">
                {activeCard.topic_id && (
                  <button
                    type="button"
                    className="mem-card-menu-item"
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      onOpenTopic(activeCard.topic_id!);
                    }}
                  >
                    <BookOpen size={13} strokeWidth={1.75} />
                    <span>查看原文</span>
                    <kbd className="mono mem-kbd-hint">⌃↑</kbd>
                  </button>
                )}
                {activeCard.note_id && (
                  <button
                    type="button"
                    className="mem-card-menu-item"
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      onOpenNote(activeCard.note_id!);
                    }}
                  >
                    <FileText size={13} strokeWidth={1.75} />
                    <span>查看笔记</span>
                  </button>
                )}
                <button
                  type="button"
                  className="mem-card-menu-item"
                  onClick={() => {
                    onSetCardMenuOpen(false);
                    onSetEditingCard(activeCard);
                  }}
                >
                  <Pencil size={13} strokeWidth={1.75} />
                  <span>编辑卡片</span>
                  <kbd className="mono mem-kbd-hint">Q</kbd>
                </button>
                <button
                  type="button"
                  className="mem-card-menu-item"
                  onClick={() => {
                    onSetCardMenuOpen(false);
                    onSetParamsTarget({ kind: 'card', card: activeCard });
                  }}
                >
                  <SlidersHorizontal size={13} strokeWidth={1.75} />
                  <span>元素参数</span>
                  <kbd className="mono mem-kbd-hint">⌃⇧P</kbd>
                </button>
                <button
                  type="button"
                  className="mem-card-menu-item"
                  onClick={() => {
                    onSetCardMenuOpen(false);
                    onSetMoveTarget({
                      kind: 'card',
                      id: activeCard.id,
                      title: buildCardMoveTitle(activeCard),
                      currentParentId: activeCard.topic_id,
                    });
                  }}
                >
                  <FolderTree size={13} strokeWidth={1.75} />
                  <span>移动卡片节点</span>
                  <kbd className="mono mem-kbd-hint">⇧⌃V</kbd>
                </button>
                <hr className="mem-row-menu-sep" />
                <button
                  type="button"
                  className="mem-card-menu-item"
                  onClick={() => {
                    onSetCardMenuOpen(false);
                    onSelectInsightTab('curve');
                  }}
                >
                  <TrendingUp size={13} strokeWidth={1.75} />
                  <span>遗忘曲线与洞察</span>
                </button>
                <button
                  type="button"
                  className="mem-card-menu-item"
                  disabled={submitting}
                  onClick={() => {
                    onSetCardMenuOpen(false);
                    onToggleIntervalPicker();
                  }}
                >
                  <CalendarClock size={13} strokeWidth={1.75} />
                  <span>自选间隔重排</span>
                  <kbd className="mono mem-kbd-hint">J</kbd>
                </button>
                {activeCard.reps > 0 && (
                  <button
                    type="button"
                    className="mem-card-menu-item is-danger"
                    disabled={submitting || scheduling}
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      onOpenResetConfirm();
                    }}
                  >
                    <RotateCcw size={13} strokeWidth={1.75} />
                    <span>重置履历</span>
                  </button>
                )}
              </UiPopoverContent>
            </UiPopover>
          </div>
        </div>
      </header>

      <div key={activeCard.id} className="mem-card-body is-card-enter">
        {activeCard.kind === 'occlusion' && occlusionStage ? (
          <div className="io-review-stage">
            <img src={occlusionStage.imageUrl} alt="图像遮挡题目" className="io-review-img" />
            {occlusionStage.masks.map((m) => (
              <div
                key={m.id}
                className={m.className}
                style={{
                  left: m.leftPct,
                  top: m.topPct,
                  width: m.widthPct,
                  height: m.heightPct,
                }}
              >
                {m.displayText}
              </div>
            ))}
          </div>
        ) : (
          <div className="mem-card-front serif">
            {activeCard.kind === 'cloze' || activeCard.kind === 'vocab'
              ? renderClozeFront(activeCard.front, activeCard.cloze_index, revealed)
              : renderLinesRich(activeCard.front)}
          </div>
        )}

        {!revealed && activeHint && (
          <div className="mem-hint-strip" role="status" aria-live="polite">
            <span className="mem-hint-label mono">{activeHint.label}</span>
            <span className="mem-hint-text">{formatHintDisplayText(activeHint.text)}</span>
          </div>
        )}

        {!revealed && typeCheckEnabled && activeCard.kind !== 'occlusion' && (
          <div className="mem-typecheck-box">
            <input
              ref={typeInputRef}
              type="text"
              className="text-in mem-typecheck-input"
              value={typedAnswer}
              placeholder="输入默写答案后按 Enter 揭示并自动比对…"
              aria-label="默写答案输入框"
              onChange={(e) => onTypedAnswerChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onReveal();
                }
              }}
            />
          </div>
        )}

        {revealed && (
          <div className="mem-card-back">
            {recallDiff && (
              <div className="mem-diff-box" aria-label="默写比对结果">
                <div className="mem-diff-head mono tabular-nums">
                  <span>默写比对</span>
                  <strong className={recallDiff.exact ? 'is-jade' : ''}>
                    {recallDiff.exact
                      ? '完全一致 · 100%'
                      : `匹配度 ${Math.round(recallDiff.accuracy * 100)}%`}
                  </strong>
                </div>
                <div className="mem-diff-tokens">
                  {recallDiff.tokens.map((tok, i) => (
                    <span key={`${tok.kind}-${i}`} className={`mem-diff-tok is-${tok.kind}`}>
                      {tok.text}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="mem-back-label mono">{getCardBackLabel(activeCard.kind)}</div>
            <div className="mem-back-text">{renderLinesRich(activeCard.back)}</div>
            {activeCard.reference && (
              <div className="mem-card-ref">出处：{activeCard.reference}</div>
            )}
            {activeCard20Rules && activeCard20Rules.issues.length > 0 && (
              <div className="sm18-lint-inline">
                <span className="sm18-lint-inline-copy">
                  <strong>制卡优化建议 · 规则 #{activeCard20Rules.issues[0]!.ruleNumber}</strong>{' '}
                  {activeCard20Rules.issues[0]!.ruleTitle}：{activeCard20Rules.issues[0]!.message}
                </span>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => onSetTriageCard(activeCard)}
                >
                  诊疗拆卡 ↗
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <ReviewCardActions
        activeCard={activeCard}
        revealed={revealed}
        submitting={submitting}
        gradeMode={gradeMode}
        drillMode={drillMode}
        focusScreen={focusScreen}
        ratingPreview={ratingPreview}
        pressedRating={pressedRating}
        typeCheckEnabled={typeCheckEnabled}
        intervalPickerOpen={intervalPickerOpen}
        effectiveCanUndo={effectiveCanUndo}
        hintLevel={hintLevel}
        intervalPickerNode={intervalPickerNode}
        onReveal={onReveal}
        onAdvanceHint={onAdvanceHint}
        onSubmitRating={onSubmitRating}
        onToggleTypeCheck={onToggleTypeCheck}
        onSkipCard={onSkipCard}
        onToggleIntervalPicker={onToggleIntervalPicker}
        onRunUndo={onRunUndo}
        onSelectInsightTab={onSelectInsightTab}
      />
    </article>
  );
}
