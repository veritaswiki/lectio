import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  FileText,
  FolderTree,
  Keyboard,
  Lightbulb,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Scissors,
  SkipForward,
  SlidersHorizontal,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import { Fragment, type ReactNode, type RefObject } from 'react';
import type { ProgressiveHint } from '../../../shared/cognitiveScheduler.ts';
import { LEECH_LAPSE_THRESHOLD } from '../../../shared/constants.ts';
import {
  mapBinaryGradeToRating,
  type MiniGradeMode,
  type UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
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
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  buildCardMoveTitle,
  buildOcclusionStage,
  computeTopicTopPercent,
  formatBinaryBadHint,
  formatBinaryGoodHint,
  formatClozeMaskText,
  formatTopicPreviewText,
  getCardBackLabel,
  getClozeRenderSegments,
  KIND_LABELS,
  RATINGS,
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
    const rawBody =
      activeTopicItem.body_loaded === false
        ? (topicBodyCache[activeTopicItem.id] ?? '')
        : activeTopicItem.body;
    const previewText = formatTopicPreviewText(rawBody);
    const topPercent = computeTopicTopPercent(activeTopicItem.priority);
    const parentTitle = activeTopicItem.parent_id
      ? topicTitleById.get(activeTopicItem.parent_id) ?? null
      : null;

    return (
      <article className="mem-flashcard mem-topic-card" aria-live="polite">
        <header className="mem-card-meta">
          <div className="mem-card-origin">
            <span className="mem-topic-badge mono">渐进阅读队列</span>
            {parentTitle && (
              <span className="mem-breadcrumb" title={parentTitle}>
                {parentTitle}
              </span>
            )}
          </div>
          <div className="mem-card-badges">
            <span className="mem-card-meta-inline mem-micro-desktop-only mono tabular-nums">
              P{Math.round(activeTopicItem.priority)} (Top {topPercent}%) · AF{' '}
              {activeTopicItem.a_factor.toFixed(1)}× · 间隔{' '}
              {fmtCompactInterval(activeTopicItem.interval_days)}
            </span>
            <div className="mem-card-hover-actions">
              <UiPopover open={cardMenuOpen} onOpenChange={onSetCardMenuOpen}>
                <UiPopoverTrigger
                  className="mem-card-icon-btn mem-card-more-trigger"
                  aria-label="主题更多操作"
                  title="更多操作"
                >
                  <MoreHorizontal size={14} strokeWidth={1.75} />
                </UiPopoverTrigger>
                <UiPopoverContent align="end" sideOffset={6} className="mem-card-menu">
                  <button
                    type="button"
                    className="mem-card-menu-item"
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      onSetParamsTarget({ kind: 'topic', topic: activeTopicItem });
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
                        kind: 'topic',
                        id: activeTopicItem.id,
                        title: activeTopicItem.title,
                        currentParentId: activeTopicItem.parent_id,
                      });
                    }}
                  >
                    <FolderTree size={13} strokeWidth={1.75} />
                    <span>移动主题节点</span>
                    <kbd className="mono mem-kbd-hint">⇧⌃V</kbd>
                  </button>
                  <hr className="mem-row-menu-sep" />
                  <button
                    type="button"
                    className="mem-card-menu-item"
                    disabled={topicActionBusy}
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      void onDismissStreamTopic(activeTopicItem);
                    }}
                  >
                    <CheckCircle2 size={13} strokeWidth={1.75} />
                    <span>移出队列（保留正文）</span>
                    <kbd className="mono mem-kbd-hint">⌃D</kbd>
                  </button>
                  <button
                    type="button"
                    className="mem-card-menu-item is-danger"
                    disabled={topicActionBusy}
                    onClick={() => {
                      onSetCardMenuOpen(false);
                      onSetConfirmDoneTopic(activeTopicItem);
                    }}
                  >
                    <Scissors size={13} strokeWidth={1.75} />
                    <span>消化清空并移出</span>
                  </button>
                </UiPopoverContent>
              </UiPopover>
            </div>
          </div>
        </header>

        <div key={activeTopicItem.id} className="mem-card-body is-card-enter">
          <h2 className="mem-topic-title serif">{activeTopicItem.title}</h2>
          {activeTopicItem.reference && (
            <div className="mem-card-ref">出处：{activeTopicItem.reference}</div>
          )}
          <p className="mem-topic-excerpt">
            {previewText
              ? previewText.slice(0, 260) + (previewText.length > 260 ? '…' : '')
              : activeTopicItem.body_loaded === false
                ? '正在载入正文摘要…'
                : '（该主题暂无正文内容，可进入阅读台编辑或整理下级摘录与卡片）'}
          </p>
          <div className="mem-topic-stats mono tabular-nums">
            <span>摘录 {activeTopicItem.extract_count}</span>
            <span>·</span>
            <span>关联卡片 {activeTopicItem.card_count}</span>
            <span>·</span>
            <span>已渐进 {activeTopicItem.review_count} 轮</span>
          </div>
        </div>

        <footer className="mem-card-actions">
          <div className="mem-reveal-primary">
            <button
              type="button"
              className="btn btn-accent-solid mem-reveal-btn"
              onClick={() => onOpenTopic(activeTopicItem.id)}
            >
              <BookOpen size={13} strokeWidth={1.75} />
              <span>进入精读台</span>
              <kbd className="mono mem-kbd-hint">Enter</kbd>
            </button>
          </div>
          <div className="mem-ghost-row is-pinned">
            <button
              type="button"
              className="mem-ghost-btn"
              disabled={topicActionBusy}
              title="记录本轮阅读并按 A-Factor 推算下一次渐进阅读间隔"
              onClick={() => void onAdvanceStreamTopic(activeTopicItem)}
            >
              <Check size={12} strokeWidth={1.75} />
              <span>推进本轮</span>
            </button>
            <button
              type="button"
              className="mem-ghost-btn"
              title="本轮跳过并移至队尾 (S)"
              onClick={() => onSkipStreamTopic(activeTopicItem)}
            >
              <SkipForward size={12} strokeWidth={1.75} />
              <span>跳过</span>
              <kbd className="mono mem-kbd-hint">S</kbd>
            </button>
          </div>
        </footer>
      </article>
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
  const breadcrumbText =
    activeCard.context_breadcrumb || sourceTopicTitle || activeCard.deck_name;

  const undoGhostBtn = effectiveCanUndo ? (
    <button
      type="button"
      className="mem-ghost-btn"
      disabled={submitting}
      title="撤销上一步操作 (⌘Z)"
      onClick={() => void onRunUndo()}
    >
      <RotateCcw size={12} strokeWidth={1.75} />
      <span>撤销</span>
      <kbd className="mono mem-kbd-hint">⌘Z</kbd>
    </button>
  ) : null;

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

      <footer className="mem-card-actions">
        {!revealed ? (
          <div className="mem-reveal-stack">
            <div className="mem-reveal-primary">
              <button
                type="button"
                className="btn btn-accent-solid mem-reveal-btn"
                onClick={onReveal}
              >
                <span>揭示答案</span>
                <kbd className="mono mem-kbd-hint">Space</kbd>
              </button>
            </div>
            <div
              className={`mem-ghost-row${
                typeCheckEnabled || intervalPickerOpen || hintLevel > 0 ? ' is-pinned' : ''
              }`}
            >
              {activeCard.kind !== 'occlusion' && (
                <>
                  <button
                    type="button"
                    className={`mem-ghost-btn${hintLevel > 0 ? ' is-on' : ''}`}
                    title={
                      hintLevel === 0
                        ? '渐进提示：首字骨架 (H)'
                        : hintLevel === 1
                          ? '再按一次显示语境线索 (H)'
                          : '已显示完整渐进提示'
                    }
                    aria-pressed={hintLevel > 0}
                    disabled={hintLevel >= 2}
                    onClick={onAdvanceHint}
                  >
                    <Lightbulb size={12} strokeWidth={1.75} />
                    <span>{hintLevel === 0 ? '提示' : hintLevel === 1 ? '更多提示' : '已提示'}</span>
                    <kbd className="mono mem-kbd-hint">H</kbd>
                  </button>
                  <button
                    type="button"
                    className={`mem-ghost-btn${typeCheckEnabled ? ' is-on' : ''}`}
                    title="开启默写核对模式 (T)"
                    aria-pressed={typeCheckEnabled}
                    onClick={onToggleTypeCheck}
                  >
                    <Keyboard size={12} strokeWidth={1.75} />
                    <span>默写核对</span>
                    <kbd className="mono mem-kbd-hint">T</kbd>
                  </button>
                </>
              )}
              <button
                type="button"
                className="mem-ghost-btn"
                title="本轮跳过：移至队尾稍后再答，不影响 FSRS/RWKV 调度 (S)"
                onClick={onSkipCard}
              >
                <SkipForward size={12} strokeWidth={1.75} />
                <span>跳过</span>
                <kbd className="mono mem-kbd-hint">S</kbd>
              </button>
              <button
                type="button"
                className={`mem-ghost-btn${intervalPickerOpen ? ' is-on' : ''}`}
                title="选间隔重排（Ctrl+J / J）：在不破坏记忆稳定度的前提下选择下次复习间隔"
                onClick={onToggleIntervalPicker}
              >
                <CalendarClock size={12} strokeWidth={1.75} />
                <span>选间隔</span>
                <kbd className="mono mem-kbd-hint">J</kbd>
              </button>
              {undoGhostBtn}
            </div>
          </div>
        ) : (
          <div className="mem-rate-stack">
            <div className="mem-rate-row">
              {gradeMode === 'binary' ? (
                <div className="mem-rate-grid is-binary" role="group" aria-label="极简二档评分">
                  <button
                    type="button"
                    className={`mem-rate-btn tone-again is-binary-btn${pressedRating === 1 || pressedRating === 2 ? ' is-kbd-press' : ''}`}
                    disabled={submitting}
                    title="不知道 / 没想起：重学并自动加入错题巩固队列 (1 / 2)"
                    onClick={() => void onSubmitRating(mapBinaryGradeToRating('bad'))}
                  >
                    <span className="mem-rate-main">
                      <X size={14} strokeWidth={2} />
                      <span>不知道</span>
                      <kbd className="mono mem-kbd-hint">1</kbd>
                    </span>
                    <span className="mem-rate-interval mono">
                      {formatBinaryBadHint(drillMode, ratingPreview)}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`mem-rate-btn tone-good is-binary-btn${pressedRating === 3 || pressedRating === 4 ? ' is-kbd-press' : ''}`}
                    disabled={submitting}
                    title="知道 / 记得：按算法推进间隔并移出错题巩固队列 (Enter / 3 / 4)"
                    onClick={() => void onSubmitRating(mapBinaryGradeToRating('good'))}
                  >
                    <span className="mem-rate-main">
                      <Check size={14} strokeWidth={2} />
                      <span>知道</span>
                      <kbd className="mono mem-kbd-hint">Enter</kbd>
                    </span>
                    <span className="mem-rate-interval mono">
                      {formatBinaryGoodHint(drillMode, ratingPreview)}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="mem-rate-grid" role="group" aria-label="记忆评分">
                  {RATINGS.map((r) => {
                    const previewOpt = ratingPreview?.options[r.rating] ?? null;
                    return (
                      <button
                        key={r.rating}
                        type="button"
                        className={`mem-rate-btn tone-${r.tone}${pressedRating === r.rating ? ' is-kbd-press' : ''}`}
                        disabled={submitting}
                        onClick={() => void onSubmitRating(r.rating)}
                      >
                        <span className="mem-rate-main">
                          <kbd className="mono mem-kbd-hint">{r.keyHint}</kbd>
                          <span>{r.label}</span>
                        </span>
                        {drillMode === 'final_drill' ? (
                          <span className="mem-rate-interval mono">
                            {r.rating >= 3 ? '出列' : '队尾重练'}
                          </span>
                        ) : (
                          previewOpt && (
                            <span className="mem-rate-interval mono">
                              {fmtCompactInterval(previewOpt.scheduled_days)}
                            </span>
                          )
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="mem-ghost-row is-pinned">
              <button
                type="button"
                className={`mem-ghost-btn${intervalPickerOpen ? ' is-on' : ''}`}
                title="选间隔重排（Ctrl+J / J）"
                onClick={onToggleIntervalPicker}
              >
                <CalendarClock size={12} strokeWidth={1.75} />
                <span>选间隔</span>
                <kbd className="mono mem-kbd-hint">J</kbd>
              </button>
              {!focusScreen && (
                <button
                  type="button"
                  className="mem-ghost-btn"
                  title="查看遗忘曲线与跨卡涟漪"
                  onClick={() => onSelectInsightTab('curve')}
                >
                  <TrendingUp size={12} strokeWidth={1.75} />
                  <span>遗忘曲线</span>
                </button>
              )}
              {undoGhostBtn}
            </div>
          </div>
        )}

        {intervalPickerNode}
      </footer>
    </article>
  );
}
