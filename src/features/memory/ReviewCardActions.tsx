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
import { mapBinaryGradeToRating, type MiniGradeMode } from '../../../shared/miniSystem.ts';
import type { Card, CardRatingPreview, ReviewRating, Topic } from '../../../shared/types.ts';
import type { ElementParametersTarget } from '../../app/ElementParametersDialog.tsx';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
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

function GhostActionButton(props: {
  icon: ReactNode;
  label: string;
  kbd?: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  ariaPressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`mem-ghost-btn${props.active ? ' is-on' : ''}`}
      title={props.title}
      aria-pressed={props.ariaPressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
      <span>{props.label}</span>
      {Boolean(props.kbd) && <kbd className="mono mem-kbd-hint">{props.kbd}</kbd>}
    </button>
  );
}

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
  const rawBody = topic.body_loaded === false ? (topicBodyCache[topic.id] ?? '') : topic.body;
  const previewText = formatTopicPreviewText(rawBody);
  const topPercent = computeTopicTopPercent(topic.priority);
  const parentTitle = topic.parent_id ? (topicTitleById.get(topic.parent_id) ?? null) : null;
  const priorityLabel = Number.isFinite(topic.priority) ? Math.round(topic.priority) : 0;
  const aFactorLabel = Number.isFinite(topic.a_factor) ? topic.a_factor.toFixed(1) : '0.0';

  const menuItems = [
    {
      key: 'params',
      icon: <SlidersHorizontal size={13} strokeWidth={1.75} />,
      label: '元素参数',
      kbd: '⌃⇧P',
      onAction: () => onSetParamsTarget({ kind: 'topic', topic }),
    },
    {
      key: 'move',
      icon: <FolderTree size={13} strokeWidth={1.75} />,
      label: '移动主题节点',
      kbd: '⇧⌃V',
      onAction: () =>
        onSetMoveTarget({
          kind: 'topic',
          id: topic.id,
          title: topic.title,
          currentParentId: topic.parent_id,
        }),
    },
    {
      key: 'dismiss',
      sepBefore: true,
      icon: <CheckCircle2 size={13} strokeWidth={1.75} />,
      label: '移出队列（保留正文）',
      kbd: '⌃D',
      disabled: topicActionBusy,
      onAction: () => void onDismissStreamTopic(topic),
    },
    {
      key: 'done',
      icon: <Scissors size={13} strokeWidth={1.75} />,
      label: '消化清空并移出',
      danger: true,
      disabled: topicActionBusy,
      onAction: () => onSetConfirmDoneTopic(topic),
    },
  ];

  return (
    <article className="mem-flashcard mem-topic-card" aria-live="polite">
      <header className="mem-card-meta">
        <div className="mem-card-origin">
          <span className="mem-topic-badge mono">渐进阅读队列</span>
          {Boolean(parentTitle) && (
            <span className="mem-breadcrumb" title={parentTitle ?? undefined}>
              {parentTitle}
            </span>
          )}
        </div>
        <div className="mem-card-badges">
          <span className="mem-card-meta-inline mem-micro-desktop-only mono tabular-nums">
            P{priorityLabel} (Top {topPercent}%) · AF {aFactorLabel}× · 间隔{' '}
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
                {menuItems.map((item) => (
                  <div key={item.key}>
                    {Boolean(item.sepBefore) && <hr className="mem-row-menu-sep" />}
                    <button
                      type="button"
                      className={`mem-card-menu-item${item.danger ? ' is-danger' : ''}`}
                      disabled={item.disabled}
                      onClick={() => {
                        onSetCardMenuOpen(false);
                        item.onAction();
                      }}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                      {Boolean(item.kbd) && <kbd className="mono mem-kbd-hint">{item.kbd}</kbd>}
                    </button>
                  </div>
                ))}
              </UiPopoverContent>
            </UiPopover>
          </div>
        </div>
      </header>

      <div key={topic.id} className="mem-card-body is-card-enter">
        <h2 className="mem-topic-title serif">{topic.title}</h2>
        {Boolean(topic.reference) && <div className="mem-card-ref">出处：{topic.reference}</div>}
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
          <GhostActionButton
            icon={<Check size={12} strokeWidth={1.75} />}
            label="推进本轮"
            disabled={topicActionBusy}
            title="记录本轮阅读并按 A-Factor 推算下一次渐进阅读间隔"
            onClick={() => void onAdvanceStreamTopic(topic)}
          />
          <GhostActionButton
            icon={<SkipForward size={12} strokeWidth={1.75} />}
            label="跳过"
            kbd="S"
            title="本轮跳过并移至队尾 (S)"
            onClick={() => onSkipStreamTopic(topic)}
          />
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
  const memCopy = useWorkspaceCopy().memory;
  const ratingLabels: Record<ReviewRating, string> = {
    1: memCopy.again,
    2: memCopy.hard,
    3: memCopy.good,
    4: memCopy.easy,
  };
  const scheduleBtn = (
    <GhostActionButton
      icon={<CalendarClock size={12} strokeWidth={1.75} />}
      label={memCopy.scheduleBtn}
      kbd="J"
      active={intervalPickerOpen}
      title={`${memCopy.scheduleBtn} (J)`}
      onClick={onToggleIntervalPicker}
    />
  );
  const undoGhostBtn = effectiveCanUndo ? (
    <GhostActionButton
      icon={<RotateCcw size={12} strokeWidth={1.75} />}
      label={memCopy.undoBtn}
      kbd="⌘Z"
      disabled={submitting}
      title={`${memCopy.undoBtn} (⌘Z)`}
      onClick={() => void onRunUndo()}
    />
  ) : null;

  const binaryButtons = [
    {
      key: 'bad',
      tone: 'tone-again',
      pressed: pressedRating === 1 || pressedRating === 2,
      icon: <X size={14} strokeWidth={2} />,
      label: memCopy.forgot,
      kbd: '1',
      hint: formatBinaryBadHint(drillMode, ratingPreview),
      rating: mapBinaryGradeToRating('bad'),
    },
    {
      key: 'good',
      tone: 'tone-good',
      pressed: pressedRating === 3 || pressedRating === 4,
      icon: <Check size={14} strokeWidth={2} />,
      label: memCopy.remembered,
      kbd: 'Enter',
      hint: formatBinaryGoodHint(drillMode, ratingPreview),
      rating: mapBinaryGradeToRating('good'),
    },
  ];

  return (
    <footer className="mem-card-actions">
      {!revealed ? (
        <div className="mem-reveal-stack">
          <div className="mem-reveal-primary">
            <button type="button" className="btn btn-accent-solid mem-reveal-btn" onClick={onReveal}>
              <span>{memCopy.revealAnswer}</span>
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
                <GhostActionButton
                  icon={<Lightbulb size={12} strokeWidth={1.75} />}
                  label={memCopy.hintBtn}
                  kbd="H"
                  active={hintLevel > 0}
                  ariaPressed={hintLevel > 0}
                  disabled={hintLevel >= 2}
                  title={`${memCopy.hintBtn} (H)`}
                  onClick={onAdvanceHint}
                />
                <GhostActionButton
                  icon={<Keyboard size={12} strokeWidth={1.75} />}
                  label={memCopy.typeCheckBtn}
                  kbd="T"
                  active={typeCheckEnabled}
                  ariaPressed={typeCheckEnabled}
                  title={`${memCopy.typeCheckBtn} (T)`}
                  onClick={onToggleTypeCheck}
                />
              </>
            )}
            <GhostActionButton
              icon={<SkipForward size={12} strokeWidth={1.75} />}
              label={memCopy.skipBtn}
              kbd="S"
              title={`${memCopy.skipBtn} (S)`}
              onClick={onSkipCard}
            />
            {scheduleBtn}
            {undoGhostBtn}
          </div>
        </div>
      ) : (
        <div className="mem-rate-stack">
          <div className="mem-rate-row">
            {gradeMode === 'binary' ? (
              <div className="mem-rate-grid is-binary" role="group" aria-label={memCopy.heading}>
                {binaryButtons.map((btn) => (
                  <button
                    key={btn.key}
                    type="button"
                    className={`mem-rate-btn ${btn.tone} is-binary-btn${btn.pressed ? ' is-kbd-press' : ''}`}
                    disabled={submitting}
                    onClick={() => void onSubmitRating(btn.rating)}
                  >
                    <span className="mem-rate-main">
                      {btn.icon}
                      <span>{btn.label}</span>
                      <kbd className="mono mem-kbd-hint">{btn.kbd}</kbd>
                    </span>
                    <span className="mem-rate-interval mono">{btn.hint}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="mem-rate-grid" role="group" aria-label={memCopy.heading}>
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
                        <span>{ratingLabels[r.rating]}</span>
                      </span>
                      {drillMode === 'final_drill' ? (
                        <span className="mem-rate-interval mono">{r.rating >= 3 ? '✓' : '↻'}</span>
                      ) : (
                        previewOpt !== null && (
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
            {scheduleBtn}
            {!focusScreen && (
              <GhostActionButton
                icon={<TrendingUp size={12} strokeWidth={1.75} />}
                label={memCopy.insightBtn}
                onClick={() => onSelectInsightTab('curve')}
              />
            )}
            {undoGhostBtn}
          </div>
        </div>
      )}
      {intervalPickerNode}
    </footer>
  );
}
