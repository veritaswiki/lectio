import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, useEffect, useRef } from 'react';
import {
  canStepHistoryBack,
  canStepHistoryForward,
  stepReviewHistory,
  type MiniGradeMode,
  type ReviewHistoryStack,
} from '../../../shared/miniSystem.ts';
import { plainText } from '../../../shared/parser.ts';
import type { Card, ReviewRating, Topic } from '../../../shared/types.ts';
import type { ElementParametersTarget } from '../../app/ElementParametersDialog.tsx';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import { isEditableElement } from '../../lib/dom.ts';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  isDiscreteReviewActionKey,
  resolveKeyboardRating,
  shouldAcceptRatingShortcut,
  shouldAcceptRevealShortcut,
} from './reviewRhythm.ts';

export interface UseReviewShortcutsOptions {
  activeTopicItem: Topic | null;
  activeCard: Card | null;
  revealed: boolean;
  submitting: boolean;
  gradeMode: MiniGradeMode;
  hasExternalUndo: boolean;
  localUndoDepth: number;
  historyStack: ReviewHistoryStack;
  advOpen: boolean;
  horizonMenuOpen: boolean;
  speechMenuOpen: boolean;
  intervalPickerOpen: boolean;
  insightTab: InsightTab | null;
  focusScreen: boolean;
  isSpeaking: boolean;
  typeInputRef: RefObject<HTMLInputElement | null>;
  cardShownAtRef?: MutableRefObject<number>;
  revealedAtRef?: MutableRefObject<number>;

  onSetParamsTarget: (target: ElementParametersTarget | null) => void;
  onSetMoveTarget: (target: MoveElementTarget | null) => void;
  onSetConfirmDoneTopic: (topic: Topic | null) => void;
  onDismissStreamTopic: (topic: Topic) => Promise<void> | void;
  onSkipStreamTopic: (topic: Topic) => void;
  onLocalUndo: () => Promise<void> | void;
  onToggleIntervalPicker: () => void;
  onCloseIntervalPicker: () => void;
  onOpenTopic: (topicId: string) => void;
  onSetHistoryStack: Dispatch<SetStateAction<ReviewHistoryStack>>;
  onCloseMenus: () => void;
  onCloseInsight: () => void;
  onCloseFocusScreen: () => void;
  onReveal: () => void;
  onTriggerRating: (rating: ReviewRating) => void;
  onEditCard: (card: Card) => void;
  onSpeakCard: (card: Card, revealed: boolean) => void;
  onStopSpeech: () => void;
  onToggleTypeCheck: (onEnabled: () => void) => void;
  onSkipCard: () => void;
}

export function useReviewShortcuts(options: UseReviewShortcutsOptions): void {
  const keydownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const internalCardShownAtRef = useRef<number>(Date.now());
  const internalRevealedAtRef = useRef<number>(0);

  useEffect(() => {
    if (!options.cardShownAtRef) {
      internalCardShownAtRef.current = Date.now();
    }
    if (!options.revealedAtRef) {
      internalRevealedAtRef.current = 0;
    }
  }, [options.activeCard?.id, options.cardShownAtRef, options.revealedAtRef]);

  useEffect(() => {
    if (options.revealedAtRef) return;
    if (!options.revealed) {
      internalRevealedAtRef.current = 0;
      return;
    }
    if (internalRevealedAtRef.current === 0) {
      internalRevealedAtRef.current = Date.now();
    }
  }, [options.activeCard?.id, options.revealed, options.revealedAtRef]);

  keydownRef.current = (e: KeyboardEvent) => {
    if (document.querySelector('.scrim')) return;
    if (isEditableElement(e.target)) {
      return;
    }

    const {
      activeTopicItem,
      activeCard,
      revealed,
      submitting,
      gradeMode,
      hasExternalUndo,
      localUndoDepth,
      historyStack,
      advOpen,
      horizonMenuOpen,
      speechMenuOpen,
      intervalPickerOpen,
      insightTab,
      focusScreen,
      isSpeaking,
      typeInputRef,
    } = options;

    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
      if (e.code === 'KeyP') {
        if (activeTopicItem) {
          e.preventDefault();
          options.onSetParamsTarget({ kind: 'topic', topic: activeTopicItem });
          return;
        }
        if (activeCard) {
          e.preventDefault();
          options.onSetParamsTarget({ kind: 'card', card: activeCard });
          return;
        }
      }
      if (e.code === 'KeyV') {
        if (activeTopicItem) {
          e.preventDefault();
          options.onSetMoveTarget({
            kind: 'topic',
            id: activeTopicItem.id,
            title: activeTopicItem.title,
            currentParentId: activeTopicItem.parent_id,
          });
          return;
        }
        if (activeCard) {
          e.preventDefault();
          options.onSetMoveTarget({
            kind: 'card',
            id: activeCard.id,
            title: plainText(activeCard.front).slice(0, 48) || `卡片 #${activeCard.numeric_id}`,
            currentParentId: activeCard.topic_id,
          });
          return;
        }
      }
      if (e.key === 'Enter' && activeTopicItem) {
        e.preventDefault();
        options.onSetConfirmDoneTopic(activeTopicItem);
        return;
      }
    }

    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyD' && activeTopicItem) {
      e.preventDefault();
      void options.onDismissStreamTopic(activeTopicItem);
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ' && !e.shiftKey) {
      if (!hasExternalUndo && localUndoDepth > 0) {
        e.preventDefault();
        void options.onLocalUndo();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyJ' && activeCard) {
      e.preventDefault();
      options.onToggleIntervalPicker();
      return;
    }
    // 菜五 MN-2-2：Ctrl+↑ 锁定并跳转至当前卡片的父级来源文档
    if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowUp' && activeCard?.topic_id) {
      e.preventDefault();
      options.onOpenTopic(activeCard.topic_id);
      return;
    }
    // 菜五 MN-4-4：Alt+← / Alt+→ 在复习历史中后退与前进
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      if (e.key === 'ArrowLeft' && canStepHistoryBack(historyStack)) {
        e.preventDefault();
        options.onSetHistoryStack((prev) => stepReviewHistory(prev, -1));
        return;
      }
      if (e.key === 'ArrowRight' && canStepHistoryForward(historyStack)) {
        e.preventDefault();
        options.onSetHistoryStack((prev) => stepReviewHistory(prev, 1));
        return;
      }
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.repeat && isDiscreteReviewActionKey(e.key)) {
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      if (advOpen || horizonMenuOpen || speechMenuOpen) {
        e.preventDefault();
        options.onCloseMenus();
        return;
      }
      if (intervalPickerOpen) {
        e.preventDefault();
        options.onCloseIntervalPicker();
        return;
      }
      if (insightTab) {
        e.preventDefault();
        options.onCloseInsight();
        return;
      }
      if (focusScreen) {
        e.preventDefault();
        options.onCloseFocusScreen();
        return;
      }
    }

    if (activeTopicItem) {
      if (e.key === 'Enter') {
        e.preventDefault();
        options.onOpenTopic(activeTopicItem.id);
        return;
      }
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        options.onSkipStreamTopic(activeTopicItem);
        return;
      }
      return;
    }

    const nowMs = Date.now();
    const cardShownAtMs = options.cardShownAtRef
      ? options.cardShownAtRef.current
      : internalCardShownAtRef.current;
    const revealedAtMs = options.revealedAtRef
      ? options.revealedAtRef.current
      : internalRevealedAtRef.current;
    const hasActiveCard = Boolean(activeCard);

    if ((e.code === 'Space' || e.key === 'Enter') && activeCard && !revealed) {
      e.preventDefault();
      if (
        shouldAcceptRevealShortcut({
          repeat: e.repeat,
          revealed,
          submitting,
          hasActiveCard,
          nowMs,
          cardShownAtMs,
        })
      ) {
        if (!options.revealedAtRef) {
          internalRevealedAtRef.current = nowMs;
        }
        options.onReveal();
      }
      return;
    }

    if (revealed && activeCard) {
      const rating = resolveKeyboardRating(e.key, gradeMode);
      if (rating !== null) {
        e.preventDefault();
        if (
          shouldAcceptRatingShortcut({
            repeat: e.repeat,
            revealed,
            submitting,
            hasActiveCard,
            nowMs,
            revealedAtMs,
          })
        ) {
          options.onTriggerRating(rating);
        }
        return;
      }
    }

    const low = e.key.toLowerCase();
    if (low === 'q' && activeCard && !submitting) {
      e.preventDefault();
      options.onEditCard(activeCard);
      return;
    }
    if (low === 'r' && activeCard) {
      e.preventDefault();
      if (isSpeaking) options.onStopSpeech();
      else options.onSpeakCard(activeCard, revealed);
      return;
    }
    if (low === 'j' && activeCard && !submitting) {
      e.preventDefault();
      options.onToggleIntervalPicker();
      return;
    }
    if (low === 't' && activeCard && !revealed && activeCard.kind !== 'occlusion') {
      e.preventDefault();
      options.onToggleTypeCheck(() => {
        requestAnimationFrame(() => typeInputRef.current?.focus());
      });
      return;
    }

    if (low === 's' && activeCard && !submitting) {
      e.preventDefault();
      options.onSkipCard();
      return;
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keydownRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
