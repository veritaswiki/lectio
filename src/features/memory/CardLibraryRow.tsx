import {
  Activity,
  AlertTriangle,
  BookOpen,
  Clock,
  Edit3,
  FileText,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { LEECH_LAPSE_THRESHOLD } from '../../../shared/constants.ts';
import { occlusionPreviewText } from '../../../shared/occlusion.ts';
import { clozeBracketPreview, plainText } from '../../../shared/parser.ts';
import type { Card, CardKind } from '../../../shared/types.ts';
import { fmtCompactInterval, fmtDue, pct, truncate } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';

export const CARD_KIND_LABELS: Record<CardKind, string> = {
  cloze: '挖空',
  vocab: '词汇',
  qa: '问答',
  concept: '概念',
  occlusion: '遮挡',
};

export function effectiveCardRecall(card: Card, engineMode: string): number | null {
  if (engineMode === 'fsrs-6') return card.fsrs_retrievability;
  return card.rwkv_recall ?? card.fsrs_retrievability;
}

export function isDueCard(
  card: Card,
  engineMode: string,
  targetRetention: number,
  now: number,
): boolean {
  if (card.suspended || card.snoozed_until > now) return false;
  if (card.reps === 0) return false;
  const r = effectiveCardRecall(card, engineMode);
  return r !== null && r < targetRetention;
}

interface CardRowOverflowMenuProps {
  card: Card;
  isSnoozed: boolean;
  disabled: boolean;
  onInspectCard?: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onEdit: (card: Card) => void;
  onTriage: (card: Card) => void;
  onSnooze: (card: Card, days: number) => void;
  onToggleSuspend: (card: Card) => void;
  onForget: (card: Card) => void;
  onDelete: (card: Card) => void;
}

function CardRowOverflowMenu({
  card,
  isSnoozed,
  disabled,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
  onEdit,
  onTriage,
  onSnooze,
  onToggleSuspend,
  onForget,
  onDelete,
}: CardRowOverflowMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <UiPopover open={open} onOpenChange={setOpen}>
      <UiPopoverTrigger
        className="icon-btn mem-lib-more-btn"
        disabled={disabled}
        aria-label={`卡片 #${card.numeric_id} 更多操作`}
        title="更多操作"
      >
        <MoreHorizontal size={15} strokeWidth={1.75} />
      </UiPopoverTrigger>
      <UiPopoverContent align="end" sideOffset={6} className="mem-row-menu">
        {onInspectCard && (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onInspectCard(card.id);
            }}
          >
            <Activity size={13} strokeWidth={1.75} />
            <span>遗忘曲线</span>
          </button>
        )}
        {card.topic_id && (
          <button
            type="button"
            className="mem-card-menu-item"
            onClick={() => {
              setOpen(false);
              onOpenTopic(card.topic_id!);
            }}
          >
            <BookOpen size={13} strokeWidth={1.75} />
            <span>查看原文</span>
          </button>
        )}
        {card.note_id && (
          <button
            type="button"
            className="mem-card-menu-item"
            onClick={() => {
              setOpen(false);
              onOpenNote(card.note_id!);
            }}
          >
            <FileText size={13} strokeWidth={1.75} />
            <span>查看笔记</span>
          </button>
        )}
        <button
          type="button"
          className="mem-card-menu-item"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onEdit(card);
          }}
        >
          <Edit3 size={13} strokeWidth={1.75} />
          <span>编辑卡片</span>
        </button>
        {card.lapses >= LEECH_LAPSE_THRESHOLD && (
          <button
            type="button"
            className="mem-card-menu-item is-danger"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onTriage(card);
            }}
          >
            <AlertTriangle size={13} strokeWidth={1.75} />
            <span>顽固卡诊疗</span>
          </button>
        )}

        <hr className="mem-row-menu-sep" />

        {isSnoozed ? (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onSnooze(card, 0);
            }}
          >
            <Clock size={13} strokeWidth={1.75} />
            <span>取消推迟</span>
          </button>
        ) : card.suspended !== 1 ? (
          <>
            <button
              type="button"
              className="mem-card-menu-item"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSnooze(card, 1);
              }}
            >
              <Clock size={13} strokeWidth={1.75} />
              <span>推迟 +1d</span>
            </button>
            <button
              type="button"
              className="mem-card-menu-item"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSnooze(card, 3);
              }}
            >
              <Clock size={13} strokeWidth={1.75} />
              <span>推迟 +3d</span>
            </button>
          </>
        ) : null}

        <button
          type="button"
          className="mem-card-menu-item"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onToggleSuspend(card);
          }}
        >
          {card.suspended ? (
            <PlayCircle size={13} strokeWidth={1.75} />
          ) : (
            <PauseCircle size={13} strokeWidth={1.75} />
          )}
          <span>{card.suspended ? '恢复调度' : '暂停调度'}</span>
        </button>

        {card.reps > 0 && (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onForget(card);
            }}
          >
            <RotateCcw size={13} strokeWidth={1.75} />
            <span>遗忘重置</span>
          </button>
        )}

        <hr className="mem-row-menu-sep" />

        <button
          type="button"
          className="mem-card-menu-item is-danger"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onDelete(card);
          }}
        >
          <Trash2 size={13} strokeWidth={1.75} />
          <span>删除卡片</span>
        </button>
      </UiPopoverContent>
    </UiPopover>
  );
}

export interface CardLibraryRowProps {
  card: Card;
  engineMode: string;
  targetRetention: number;
  now: number;
  disabled: boolean;
  onReviewCard: (card: Card) => void;
  onInspectCard?: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onEdit: (card: Card) => void;
  onTriage: (card: Card) => void;
  onSnooze: (card: Card, days: number) => void;
  onToggleSuspend: (card: Card) => void;
  onForget: (card: Card) => void;
  onDelete: (card: Card) => void;
}

export function CardLibraryRow({
  card,
  engineMode,
  targetRetention,
  now,
  disabled,
  onReviewCard,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
  onEdit,
  onTriage,
  onSnooze,
  onToggleSuspend,
  onForget,
  onDelete,
}: CardLibraryRowProps) {
  const recall = effectiveCardRecall(card, engineMode);
  const isSnoozed = card.snoozed_until > now;
  const isDue = isDueCard(card, engineMode, targetRetention, now);
  const preview =
    card.kind === 'occlusion'
      ? truncate(occlusionPreviewText(card.front, card.back), 96)
      : truncate(plainText(clozeBracketPreview(card.front)), 96);

  return (
    <article
      role="listitem"
      className={`mem-lib-row${card.suspended ? ' is-suspended' : ''}`}
    >
      <div className="mem-lib-main">
        <div className="mem-lib-front">{preview}</div>
        <div className="mem-lib-sub">
          <span className="mono">#{card.numeric_id}</span>
          <span className="mem-lib-sep">·</span>
          <span className="mem-lib-kind">{CARD_KIND_LABELS[card.kind]}</span>
          <span className="mem-lib-sep">·</span>
          <span className="mem-lib-crumb">{card.context_breadcrumb || card.deck_name}</span>
          {card.lapses >= LEECH_LAPSE_THRESHOLD && (
            <span className="mem-lib-flag is-danger mono">· 顽固卡</span>
          )}
          {isSnoozed && (
            <span className="mem-lib-flag mono">
              · 已推迟（{fmtDue(card.snoozed_until, now, '已到期')}）
            </span>
          )}
          {card.suspended === 1 && <span className="mem-lib-flag">· 已暂停</span>}
        </div>
      </div>

      <div className="mem-lib-stats mono">
        <span
          className={`mem-lib-recall${
            isDue ? ' is-low' : card.reps === 0 ? ' is-new' : ''
          }`}
          title="实时回忆概率 R(t)"
        >
          {card.reps === 0 ? '新卡' : pct(recall)}
        </span>
        <span className="mem-lib-stat-meta">
          S {fmtCompactInterval(card.stability)} · D{' '}
          {card.difficulty !== null ? card.difficulty.toFixed(1) : '-'} · {card.reps}次 · 忘{card.lapses}
        </span>
      </div>

      <div className="mem-lib-actions">
        <button
          type="button"
          className="btn btn-sm btn-solid"
          disabled={disabled}
          onClick={() => onReviewCard(card)}
        >
          复习
        </button>

        <button
          type="button"
          className="btn-link mem-lib-hover-edit"
          disabled={disabled}
          onClick={() => onEdit(card)}
        >
          <Edit3 size={12} strokeWidth={1.75} /> 编辑
        </button>

        <CardRowOverflowMenu
          card={card}
          isSnoozed={isSnoozed}
          disabled={disabled}
          onInspectCard={onInspectCard}
          onOpenTopic={onOpenTopic}
          onOpenNote={onOpenNote}
          onEdit={onEdit}
          onTriage={onTriage}
          onSnooze={onSnooze}
          onToggleSuspend={onToggleSuspend}
          onForget={onForget}
          onDelete={onDelete}
        />
      </div>
    </article>
  );
}
