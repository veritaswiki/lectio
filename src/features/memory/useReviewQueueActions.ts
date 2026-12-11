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
  appendSkippedCardId,
  buildFinalDrillEntries,
  filterStreamPendingIds,
  removeSkippedCardId,
  replaceCardInStream,
} from './reviewQueueHelpers.ts';
import { buildResetCardSnapshot, type DrillMode, type ReviewStageProps } from './reviewUtils.ts';

export { filterStreamPendingIds };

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

export function useReviewQueueActions(opts: UseReviewQueueActionsOptions) {
  const {
    activeCard,
    reviewScope,
    branchScopeId,
    fetchScopedStream,
    setStream,
    setPinnedCard,
    setRevealed,
    setDrillQueue,
    setSubsetQueue,
    onMutatedCards,
    onRefreshSnapshot,
    toast,
  } = opts;
  const [snoozing, setSnoozing] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [scheduling, setScheduling] = useState(false);

  const runGuarded = async (
    busy: boolean,
    setBusy: Dispatch<SetStateAction<boolean>>,
    fallbackMsg: string,
    work: () => Promise<void>,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (err: unknown) {
      toast(errorMessage(err, fallbackMsg), true);
    } finally {
      setBusy(false);
    }
  };

  const resetHistoryCursor = () => opts.setHistoryStack((prev) => ({ ...prev, cursor: -1 }));

  const handleUndo = () =>
    opts.localUndoDepth <= 0
      ? Promise.resolve()
      : runGuarded(opts.submitting, opts.setSubmitting, '撤销失败', async () => {
          await opts.pendingMutationRef.current;
          const res = await api.undoReview({ stream_limit: 240 });
          opts.setLocalUndoDepth(res.remaining_undo_depth);
          opts.setLastOutcome(null);
          setRevealed(false);
          setPinnedCard(null);
          setStream(reviewScope?.id ? await fetchScopedStream(reviewScope.id) : res.stream);
          await opts.notifyCardsMutated(true);
          toast('已撤销上一条记忆评分');
        });

  const runUndo = async () => {
    await opts.pendingMutationRef.current;
    if (!opts.onUndo) return handleUndo();
    opts.setLastOutcome(null);
    setRevealed(false);
    setPinnedCard(null);
    await opts.onUndo();
    if (reviewScope?.id) {
      try {
        setStream(await fetchScopedStream(reviewScope.id));
      } catch {
        void 0;
      }
    }
    onMutatedCards();
  };

  const handleSkipForSession = () => {
    if (!activeCard) return;
    if (opts.pinnedCard) {
      const prevPinned = opts.pinnedCard;
      opts.resetActiveCardState();
      opts.onPushLocalUndo?.({
        label: '跳过固定卡片',
        undo: () => {
          setPinnedCard(prevPinned);
          setRevealed(false);
          opts.setTypedAnswer('');
        },
        redo: () => opts.resetActiveCardState(),
      });
      toast('已退出当前固定卡片', opts.undoToastAction);
      return;
    }
    if (opts.baseQueueLength <= 1) {
      toast('队列中仅剩当前一张卡片');
      return;
    }
    const skippedId = activeCard.id;
    const applySkip = (add: boolean) => {
      opts.setSkippedCardIds((prev) => (add ? appendSkippedCardId(prev, skippedId) : removeSkippedCardId(prev, skippedId)));
      setRevealed(false);
      opts.setTypedAnswer('');
    };
    applySkip(true);
    opts.onPushLocalUndo?.({ label: '跳过卡片', undo: () => applySkip(false), redo: () => applySkip(true) });
    toast('已移至本轮队尾稍后再答（不影响算法调度）', opts.undoToastAction);
  };

  const handleScheduleInterval = (days: number, label?: string) =>
    !activeCard
      ? Promise.resolve()
      : runGuarded(scheduling, setScheduling, '调整复习间隔失败', async () => {
          const res = await api.scheduleCard(activeCard.id, days);
          opts.setHistoryStack((prev) => pushReviewHistory(prev, res.card));
          opts.resetActiveCardState(true);
          opts.setSessionDrillEntries((prev) => prev.filter((e) => e.cardId !== activeCard.id));
          if (reviewScope?.kind === 'subset') setSubsetQueue((prev) => prev.filter((c) => c.id !== activeCard.id));
          else setStream(await fetchScopedStream(branchScopeId || null));
          opts.notifyCardsMutated();
          toast(`已重排至 ${res.scheduled_days} 天后${label ? `（${label}）` : ''}，原记忆稳定度保持不变`, opts.undoToastAction);
        });

  const handleResetCard = () =>
    !activeCard
      ? Promise.resolve()
      : runGuarded(scheduling, setScheduling, '重置卡片失败', async () => {
          await api.forgetCard(activeCard.id);
          opts.setSessionDrillEntries((prev) =>
            recordSessionReviewForFinalDrill(prev, buildResetCardSnapshot(activeCard), 1),
          );
          resetHistoryCursor();
          opts.resetActiveCardState();
          setStream(await fetchScopedStream(branchScopeId || null));
          opts.notifyCardsMutated();
          toast('已重置卡片履历并送回起跑线（内容保留，已同步加入总复习）');
        });

  const handleSnoozeQueue = (days = 3) =>
    runGuarded(snoozing, setSnoozing, '推迟摊平失败', async () => {
      const res = await api.snoozeCards({
        topic_id: reviewScope?.id ?? null,
        all: !reviewScope?.id,
        days,
        spread: true,
        target_retention: opts.retention,
      });
      toast(
        res.snoozed === 0
          ? '当前范围内没有需要摊平的待复习卡'
          : `已将 ${res.snoozed} 张卡按未来 ${days} 天平滑摊平（无痛日清）`,
      );
      setStream(await fetchScopedStream(reviewScope?.id ?? null));
      setPinnedCard(null);
      resetHistoryCursor();
      opts.notifyCardsMutated();
    });

  const handleSelectDrillMode = async (nextMode: DrillMode) => {
    opts.setDrillMode(nextMode);
    setPinnedCard(null);
    setRevealed(false);
    opts.setIntervalPickerOpen(false);
    if (nextMode === 'stream') {
      setDrillQueue([]);
      return;
    }
    if (nextMode === 'final_drill' && opts.sessionDrillEntries.length > 0) {
      toast(`已进入本轮巩固演练（${opts.sessionDrillEntries.length} 张待巩固，评分 3/4 即通关）`);
      return;
    }
    const isFinal = nextMode === 'final_drill';
    try {
      const list = await api.getDrillCards(nextMode, reviewScope?.id ?? null, isFinal ? 15 : 25);
      if (isFinal) {
        opts.setSessionDrillEntries(buildFinalDrillEntries(list));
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
      toast(errorMessage(err, isFinal ? '载入巩固演练队列失败' : '载入训练队列失败'), true);
      opts.setDrillMode('stream');
    }
  };

  const handleCutDrills = () => {
    opts.setSessionDrillEntries(cutFinalDrill());
    if (opts.drillMode === 'final_drill') opts.setDrillMode('stream');
    toast('已清空错题巩固队列');
  };

  const handleAdvanceCards = () =>
    runGuarded(advancing, setAdvancing, '提前预习失败', async () => {
      const res = await api.advanceCards({ count: 8, topic_id: reviewScope?.id ?? null });
      if (res.advanced_count === 0) {
        toast('暂无可提前预习的未来卡片');
        return;
      }
      toast(`已提前调入 ${res.advanced_count} 张未来卡片`);
      setStream(await fetchScopedStream(reviewScope?.id ?? null));
      opts.setDrillMode('stream');
      onMutatedCards();
      void onRefreshSnapshot({ include_cards: true });
    });

  const handleCardEdited = useCallback(
    (updated: Card) => {
      setPinnedCard((prev) => (prev?.id === updated.id ? updated : prev));
      setStream((prev) => replaceCardInStream(prev, updated));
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
