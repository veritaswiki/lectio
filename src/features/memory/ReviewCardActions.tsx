import {
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  FolderTree,
  Keyboard,
  Lightbulb,
  MoreHorizontal,
  RotateCcw,
  Scissors,
  SkipForward,
  SlidersHorizontal,
  TrendingUp,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import {
  mapBinaryGradeToRating,
  type MiniGradeMode,
} from '../../../shared/miniSystem.ts';
import type {
  Card,
  CardRatingPreview,
  ReviewRating,
  Topic,
} from '../../../shared/types.ts';
import type { ElementParametersTarget } from '../../app/ElementParametersDialog.tsx';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import { fmtCompactInterval } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  computeTopicTopPercent,
  formatBinaryBadHint,
  formatBinaryGoodHint,
  formatTopicPreviewText,
  RATINGS,
  type DrillMode,
} from './reviewUtils.ts';

export interface ReviewTopicCardProps {
  topic: Topic;
  topicBodyCache: Record<string, string>;
  topicTitleById: Map<string, string>;
  topicActionBusy: boolean;
  cardMenuOpen: boolean;
  onSetCardMenuOpen: (open: boolean) => void;
  onSetParamsTarget: (target: ElementParametersTarget) => void;
  onSetMoveTarget: (target: MoveElementTarget) => void;
  onDismissStreamTopic: (topic: Topic) => Promise<void> | void;
  onSetConfirmDoneTopic: (topic: Topic) => void;
  onOpenTopic: (topicId: string) => void;
  onAdvanceStreamTopic: (topic: Topic) => Promise<void> | void;
  onSkipStreamTopic: (topic: Topic) => void;
}

export function ReviewTopicCard({
  topic,
  topicBodyCache,
  topicTitleById,
  topicActionBusy,
  cardMenuOpen,
  onSetCardMenuOpen,
  onSetParamsTarget,
  onSetMoveTarget,
  onDismissStreamTopic,
  onSetConfirmDoneTopic,
  onOpenTopic,
  onAdvanceStreamTopic,
  onSkipStreamTopic,
}: ReviewTopicCardProps) {
  const rawBody =
    topic.body_loaded === false ? (topicBodyCache[topic.id] ?? '') : topic.body;
  const previewText = formatTopicPreviewText(rawBody);
  const topPercent = computeTopicTopPercent(topic.priority);
  const parentTitle = topic.parent_id ? topicTitleById.get(topic.parent_id) ?? null : null;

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
            P{Math.round(topic.priority)} (Top {topPercent}%) · AF {topic.a_factor.toFixed(1)}× · 间隔{' '}
            {fmtCompactInterval(topic.interval_days)}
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
                    onSetParamsTarget({ kind: 'topic', topic });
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
                      id: topic.id,
                      title: topic.title,
                      currentParentId: topic.parent_id,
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
                    void onDismissStreamTopic(topic);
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
                    onSetConfirmDoneTopic(topic);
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

      <div key={topic.id} className="mem-card-body is-card-enter">
        <h2 className="mem-topic-title serif">{topic.title}</h2>
        {topic.reference && <div className="mem-card-ref">出处：{topic.reference}</div>}
        <p className="mem-topic-excerpt">
          {previewText
            ? previewText.slice(0, 260) + (previewText.length > 260 ? '…' : '')
            : topic.body_loaded === false
              ? '正在载入正文摘要…'
              : '（该主题暂无正文内容，可进入阅读台编辑或整理下级摘录与卡片）'}
        </p>
        <div className="mem-topic-stats mono tabular-nums">
          <span>摘录 {topic.extract_count}</span>
          <span>·</span>
          <span>关联卡片 {topic.card_count}</span>
          <span>·</span>
          <span>已渐进 {topic.review_count} 轮</span>
        </div>
      </div>

      <footer className="mem-card-actions">
        <div className="mem-reveal-primary">
          <button
            type="button"
            className="btn btn-accent-solid mem-reveal-btn"
            onClick={() => onOpenTopic(topic.id)}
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
            onClick={() => void onAdvanceStreamTopic(topic)}
          >
            <Check size={12} strokeWidth={1.75} />
            <span>推进本轮</span>
          </button>
          <button
            type="button"
            className="mem-ghost-btn"
            title="本轮跳过并移至队尾 (S)"
            onClick={() => onSkipStreamTopic(topic)}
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

export interface ReviewCardActionsProps {
  activeCard: Card;
  revealed: boolean;
  submitting: boolean;
  gradeMode: MiniGradeMode;
  drillMode: DrillMode;
  focusScreen: boolean;
  ratingPreview: CardRatingPreview | null;
  pressedRating: ReviewRating | null;
  typeCheckEnabled: boolean;
  intervalPickerOpen: boolean;
  effectiveCanUndo: boolean;
  hintLevel: 0 | 1 | 2;
  intervalPickerNode?: ReactNode;
  onReveal: () => void;
  onAdvanceHint: () => void;
  onSubmitRating: (rating: ReviewRating) => Promise<void> | void;
  onToggleTypeCheck: () => void;
  onSkipCard: () => void;
  onToggleIntervalPicker: () => void;
  onRunUndo: () => Promise<void> | void;
  onSelectInsightTab: (tab: InsightTab) => void;
}

export function ReviewCardActions({
  activeCard,
  revealed,
  submitting,
  gradeMode,
  drillMode,
  focusScreen,
  ratingPreview,
  pressedRating,
  typeCheckEnabled,
  intervalPickerOpen,
  effectiveCanUndo,
  hintLevel,
  intervalPickerNode,
  onReveal,
  onAdvanceHint,
  onSubmitRating,
  onToggleTypeCheck,
  onSkipCard,
  onToggleIntervalPicker,
  onRunUndo,
  onSelectInsightTab,
}: ReviewCardActionsProps) {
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
  );
}
