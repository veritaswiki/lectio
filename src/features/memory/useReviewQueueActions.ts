import { useCallback, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { pushReviewHistory, type ReviewHistoryStack } from '../../../shared/miniSystem.ts';
import {
  cutFinalDrill,
  recordSessionReviewForFinalDrill,
  type FinalDrillEntry,
} from '../../../shared/supermemo18.ts';
import type { Card, ReviewSubmissionResult, StreamQueuePayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn, ToastOptions } from '../../ui/Toast.tsx';
import {
  buildResetCardSnapshot,
  type DrillMode,
  type ReviewStageProps,
} from './reviewUtils.ts';

export function filterStreamPendingIds(
  source: StreamQueuePayload,
  pending: ReadonlySet<string>,
): StreamQueuePayload {
  if (pending.size === 0) return source;
  const keep = (c: Card) => !pending.has(c.id);
  const streamQueue = source.stream_queue.filter(keep);
  const urgentCards = source.urgent_cards.filter(keep);
  const unseenCards = source.unseen_cards.filter(keep);
  const removedUrgent = source.urgent_cards.length - urgentCards.length;
  const removedUnseen = source.unseen_cards.length - unseenCards.length;
  return {
    ...source,
    stream_queue: streamQueue,
    urgent_cards: urgentCards,
    unseen_cards: unseenCards,
    urgent_count: Math.max(0, (source.urgent_count ?? source.urgent_cards.length) - removedUrgent),
    unseen_count: Math.max(0, (source.unseen_count ?? source.unseen_cards.length) - removedUnseen),
  };
}

export interface UseReviewQueueActionsOptions {
  activeCard: Card | null;
  pinnedCard: Card | null;
  baseQueueLength: number;
  drillMode: DrillMode;
  sessionDrillEntries: FinalDrillEntry[];
  reviewScope: ReviewStageProps['reviewScope'];
  branchScopeId: string;
  retention: number;
  submitting: boolean;
  setSubmitting: Dispatch<SetStateAction<boolean>>;
  localUndoDepth: number;
  setLocalUndoDepth: Dispatch<SetStateAction<number>>;
  pendingMutationRef: MutableRefObject<Promise<void>>;
  setLastOutcome: Dispatch<SetStateAction<ReviewSubmissionResult | null>>;
  onUndo: ReviewStageProps['onUndo'];
  undoToastAction: ToastOptions;
  fetchScopedStream: (topicId: string | null) => Promise<StreamQueuePayload>;
  resetActiveCardState: (keepHistory?: boolean) => void;
  notifyCardsMutated: (awaitSnapshot?: boolean) => Promise<unknown> | undefined;
  setStream: Dispatch<SetStateAction<StreamQueuePayload>>;
  setPinnedCard: Dispatch<SetStateAction<Card | null>>;
  setRevealed: Dispatch<SetStateAction<boolean>>;
  setTypedAnswer: Dispatch<SetStateAction<string>>;
  setSkippedCardIds: Dispatch<SetStateAction<string[]>>;
  setDrillMode: Dispatch<SetStateAction<DrillMode>>;
  setDrillQueue: Dispatch<SetStateAction<Card[]>>;
  setSessionDrillEntries: Dispatch<SetStateAction<FinalDrillEntry[]>>;
  setSubsetQueue: Dispatch<SetStateAction<Card[]>>;
  setHistoryStack: Dispatch<SetStateAction<ReviewHistoryStack>>;
  setIntervalPickerOpen: Dispatch<SetStateAction<boolean>>;
  onMutatedCards: ReviewStageProps['onMutatedCards'];
  onRefreshSnapshot: ReviewStageProps['onRefreshSnapshot'];
  onPushLocalUndo: ReviewStageProps['onPushLocalUndo'];
  toast: ToastFn;
}

export function useReviewQueueActions({
  activeCard,
  pinnedCard,
  baseQueueLength,
  drillMode,
  sessionDrillEntries,
  reviewScope,
  branchScopeId,
  retention,
  submitting,
  setSubmitting,
  localUndoDepth,
  setLocalUndoDepth,
  pendingMutationRef,
  setLastOutcome,
  onUndo,
  undoToastAction,
  fetchScopedStream,
  resetActiveCardState,
  notifyCardsMutated,
  setStream,
  setPinnedCard,
  setRevealed,
  setTypedAnswer,
  setSkippedCardIds,
  setDrillMode,
  setDrillQueue,
  setSessionDrillEntries,
  setSubsetQueue,
  setHistoryStack,
  setIntervalPickerOpen,
  onMutatedCards,
  onRefreshSnapshot,
  onPushLocalUndo,
  toast,
}: UseReviewQueueActionsOptions) {
  const [snoozing, setSnoozing] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [scheduling, setScheduling] = useState(false);

  const handleUndo = async () => {
    if (submitting || localUndoDepth <= 0) return;
    setSubmitting(true);
    try {
      await pendingMutationRef.current;
      const res = await api.undoReview({ stream_limit: 240 });
      setLocalUndoDepth(res.remaining_undo_depth);
      setLastOutcome(null);
      setRevealed(false);
      setPinnedCard(null);
      setStream(reviewScope?.id ? await fetchScopedStream(reviewScope.id) : res.stream);
      await notifyCardsMutated(true);
      toast('已撤销上一条记忆评分');
    } catch (err: unknown) {
      toast(errorMessage(err, '撤销失败'), true);
    } finally {
      setSubmitting(false);
    }
  };

  const runUndo = async () => {
    await pendingMutationRef.current;
    if (!onUndo) {
      await handleUndo();
      return;
    }
    setLastOutcome(null);
    setRevealed(false);
    setPinnedCard(null);
    await onUndo();
    if (reviewScope?.id) {
      try {
        setStream(await fetchScopedStream(reviewScope.id));
      } catch {
        /* ignore */
      }
    }
    onMutatedCards();
  };

  const handleSkipForSession = () => {
    if (!activeCard) return;
    if (pinnedCard) {
      const prevPinned = pinnedCard;
      resetActiveCardState();
      onPushLocalUndo?.({
        label: '跳过固定卡片',
        undo: () => {
          setPinnedCard(prevPinned);
          setRevealed(false);
          setTypedAnswer('');
        },
        redo: () => resetActiveCardState(),
      });
      toast('已退出当前固定卡片', undoToastAction);
      return;
    }
    if (baseQueueLength <= 1) {
      toast('队列中仅剩当前一张卡片');
      return;
    }
    const skippedId = activeCard.id;
    const pushSkip = () => {
      setSkippedCardIds((prev) => [...prev.filter((id) => id !== skippedId), skippedId]);
      setRevealed(false);
      setTypedAnswer('');
    };
    pushSkip();
    onPushLocalUndo?.({
      label: '跳过卡片',
      undo: () => {
        setSkippedCardIds((prev) => prev.filter((id) => id !== skippedId));
        setRevealed(false);
        setTypedAnswer('');
      },
      redo: pushSkip,
    });
    toast('已移至本轮队尾稍后再答（不影响算法调度）', undoToastAction);
  };

  const handleScheduleInterval = async (days: number, label?: string) => {
    if (!activeCard || scheduling) return;
    setScheduling(true);
    try {
      const res = await api.scheduleCard(activeCard.id, days);
      setHistoryStack((prev) => pushReviewHistory(prev, res.card));
      resetActiveCardState(true);
      setSessionDrillEntries((prev) => prev.filter((e) => e.cardId !== activeCard.id));
      if (reviewScope?.kind === 'subset') setSubsetQueue((prev) => prev.filter((c) => c.id !== activeCard.id));
      else setStream(await fetchScopedStream(branchScopeId || null));
      notifyCardsMutated();
      toast(`已重排至 ${res.scheduled_days} 天后${label ? `（${label}）` : ''}，原记忆稳定度保持不变`, undoToastAction);
    } catch (err: unknown) {
      toast(errorMessage(err, '调整复习间隔失败'), true);
    } finally {
      setScheduling(false);
    }
  };

  const handleResetCard = async () => {
    if (!activeCard || scheduling) return;
    setScheduling(true);
    try {
      await api.forgetCard(activeCard.id);
      setSessionDrillEntries((prev) =>
        recordSessionReviewForFinalDrill(prev, buildResetCardSnapshot(activeCard), 1),
      );
      setHistoryStack((prev) => ({ ...prev, cursor: -1 }));
      resetActiveCardState();
      setStream(await fetchScopedStream(branchScopeId || null));
      notifyCardsMutated();
      toast('已重置卡片履历并送回起跑线（内容保留，已同步加入总复习）');
    } catch (err: unknown) {
      toast(errorMessage(err, '重置卡片失败'), true);
    } finally {
      setScheduling(false);
    }
  };

  const handleSnoozeQueue = async (days = 3) => {
    if (snoozing) return;
    setSnoozing(true);
    try {
      const res = await api.snoozeCards({
        topic_id: reviewScope?.id ?? null,
        all: !reviewScope?.id,
        days,
        spread: true,
        target_retention: retention,
      });
      toast(
        res.snoozed === 0
          ? '当前范围内没有需要摊平的待复习卡'
          : `已将 ${res.snoozed} 张卡按未来 ${days} 天平滑摊平（无痛日清）`,
      );
      setStream(await fetchScopedStream(reviewScope?.id ?? null));
      setPinnedCard(null);
      setHistoryStack((prev) => ({ ...prev, cursor: -1 }));
      notifyCardsMutated();
    } catch (err: unknown) {
      toast(errorMessage(err, '推迟摊平失败'), true);
    } finally {
      setSnoozing(false);
    }
  };

  const handleSelectDrillMode = async (nextMode: DrillMode) => {
    setDrillMode(nextMode);
    setPinnedCard(null);
    setRevealed(false);
    setIntervalPickerOpen(false);
    if (nextMode === 'stream') {
      setDrillQueue([]);
      return;
    }
    if (nextMode === 'final_drill' && sessionDrillEntries.length > 0) {
      toast(`已进入本轮巩固演练（${sessionDrillEntries.length} 张待巩固，评分 3/4 即通关）`);
      return;
    }
    try {
      const isFinal = nextMode === 'final_drill';
      const list = await api.getDrillCards(nextMode, reviewScope?.id ?? null, isFinal ? 15 : 25);
      if (isFinal) {
        const now = Date.now();
        setSessionDrillEntries(list.map((card) => ({ cardId: card.id, card, attempts: 1, addedAt: now })));
        toast(
          list.length > 0
            ? `巩固演练已载入 ${list.length} 张近期易忘卡（评分 3/4 出列，不影响算法间隔）`
            : '暂无历史错题，本轮评分 1/2 的卡片将自动加入巩固演练',
        );
      } else {
        setDrillQueue(list);
        toast(`随机抽测已载入 ${list.length} 张卡片`);
      }
    } catch (err: unknown) {
      toast(errorMessage(err, nextMode === 'final_drill' ? '载入巩固演练队列失败' : '载入训练队列失败'), true);
      setDrillMode('stream');
    }
  };

  const handleCutDrills = () => {
    setSessionDrillEntries(cutFinalDrill());
    if (drillMode === 'final_drill') setDrillMode('stream');
    toast('已清空错题巩固队列');
  };

  const handleAdvanceCards = async () => {
    if (advancing) return;
    setAdvancing(true);
    try {
      const res = await api.advanceCards({ count: 8, topic_id: reviewScope?.id ?? null });
      if (res.advanced_count === 0) {
        toast('暂无可提前预习的未来卡片');
      } else {
        toast(`已提前调入 ${res.advanced_count} 张未来卡片`);
        setStream(await fetchScopedStream(reviewScope?.id ?? null));
        setDrillMode('stream');
        onMutatedCards();
        void onRefreshSnapshot({ include_cards: true });
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '提前预习失败'), true);
    } finally {
      setAdvancing(false);
    }
  };

  const handleCardEdited = useCallback(
    (updated: Card) => {
      setPinnedCard((prev) => (prev?.id === updated.id ? updated : prev));
      setStream((prev) => ({
        ...prev,
        stream_queue: prev.stream_queue.map((c) => (c.id === updated.id ? updated : c)),
      }));
      setSubsetQueue((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setDrillQueue((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      onMutatedCards();
      void onRefreshSnapshot({ include_cards: true });
    },
    [onMutatedCards, onRefreshSnapshot, setDrillQueue, setPinnedCard, setStream, setSubsetQueue],
  );

  const handleTriageResolved = useCallback(async () => {
    setPinnedCard(null);
    setRevealed(false);
    if (reviewScope?.kind === 'subset') {
      const refreshed = await api.getSavedSubsetCards(reviewScope.id);
      setSubsetQueue(refreshed.cards);
    } else {
      setStream(await fetchScopedStream(branchScopeId || null));
    }
    onMutatedCards();
    await onRefreshSnapshot({ include_cards: true });
  }, [branchScopeId, fetchScopedStream, onMutatedCards, onRefreshSnapshot, reviewScope, setPinnedCard, setRevealed, setStream, setSubsetQueue]);

  return {
    snoozing,
    advancing,
    scheduling,
    handleUndo,
    runUndo,
    handleSkipForSession,
    handleScheduleInterval,
    handleResetCard,
    handleSnoozeQueue,
    handleSelectDrillMode,
    handleCutDrills,
    handleAdvanceCards,
    handleCardEdited,
    handleTriageResolved,
  };
}
