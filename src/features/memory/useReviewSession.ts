import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildProgressiveHint, evaluateSessionFlow } from '../../../shared/cognitiveScheduler.ts';
import {
  activeHistoryCard, buildUnifiedOutstandingQueue, computeDualTrackProgress,
  createReviewHistoryStack, orderReviewQueue, pushReviewHistory,
  type MiniGradeMode, type QueueFormationStrategy, type ReviewHistoryStack, type UnifiedStreamMode,
} from '../../../shared/miniSystem.ts';
import { plainText } from '../../../shared/parser.ts';
import {
  cutFinalDrill, gradeFinalDrillCard, lintCardAgainst20Rules,
  recordSessionReviewForFinalDrill, type FinalDrillEntry,
} from '../../../shared/supermemo18.ts';
import type {
  Card, ReviewRating, ReviewSubmissionResult, StreamQueuePayload, Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { useReviewPrefs } from '../../app/useReviewPrefs.ts';
import { diffRecallAnswer } from '../../lib/moduleEnhancements.ts';
import { enqueueOfflineReview } from '../../lib/offlineReviewQueue.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import {
  buildInsightCards, buildResetCardSnapshot, buildSessionTelemetry, buildTopicLookups,
  cardRecall, computeCardIntervalChoices, computeScopedTopics, filterNeuralScopeCards,
  formatFinalDrillToast, formatGradeModeToast, formatMixModeToast, getClozeRenderSegments,
  moveSkippedCardsToBack, moveSkippedTopicsToBack, RATING_LABELS,
  type DrillMode, type ReviewStageProps,
} from './reviewUtils.ts';
import { useReviewAuxEffects, useReviewTopicActions } from './useReviewAuxEffects.ts';

function filterStreamPendingIds(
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

export function useReviewSession({
  snapshotStream, topics, readingQueueCount = 0, engineMode, engineLatencyMs, undoDepth,
  reviewScope, focusReviewCard, onFocusReviewCardHandled, retention, horizonSec,
  todayReviewsCompleted, onRefreshSnapshot, onMutatedCards, allCards, canUndo,
  onUndo, onPushLocalUndo, toast,
}: ReviewStageProps) {
  const [stream, setStream] = useState<StreamQueuePayload>(snapshotStream);
  const [streamLoading, setStreamLoading] = useState(false);
  const [pinnedCard, setPinnedCard] = useState<Card | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [snoozing, setSnoozing] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<ReviewSubmissionResult | null>(null);
  const [localUndoDepth, setLocalUndoDepth] = useState(undoDepth);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionPassed, setSessionPassed] = useState(0);
  const [sessionTotalMs, setSessionTotalMs] = useState(0);
  const [typeCheckEnabled, setTypeCheckEnabled] = useState(false);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [skippedCardIds, setSkippedCardIds] = useState<string[]>([]);
  const [drillMode, setDrillMode] = useState<DrillMode>('stream');
  const [drillQueue, setDrillQueue] = useState<Card[]>([]);
  const [sessionDrillEntries, setSessionDrillEntries] = useState<FinalDrillEntry[]>([]);
  const [subsetQueue, setSubsetQueue] = useState<Card[]>([]);
  const [advancing, setAdvancing] = useState(false);
  const [intervalPickerOpen, setIntervalPickerOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);

  const { gradeMode, streamMixMode, cardsPerTopic, setGradeMode, setStreamMixMode, setCardsPerTopic } =
    useReviewPrefs();

  const [historyStack, setHistoryStack] = useState<ReviewHistoryStack>(() =>
    createReviewHistoryStack(),
  );
  const [formationStrategy, setFormationStrategy] = useState<QueueFormationStrategy>('default');
  const [pressedRating, setPressedRating] = useState<ReviewRating | null>(null);
  const [skippedTopicIds, setSkippedTopicIds] = useState<string[]>([]);
  const [hintLevel, setHintLevel] = useState<0 | 1 | 2>(0);
  const [recentReviews, setRecentReviews] = useState<Array<{ rating: number; durationMs: number }>>([]);
  const [flowNudgeDismissed, setFlowNudgeDismissed] = useState(false);

  const cardShownAtRef = useRef<number>(Date.now());
  const activeCardIdRef = useRef<string | null>(null);
  const pressedRatingTimerRef = useRef<number | null>(null);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const pendingMutationRef = useRef<Promise<void>>(Promise.resolve());
  const optimisticIdsRef = useRef<Set<string>>(new Set());

  useEffect(
    () => setStream(filterStreamPendingIds(snapshotStream, optimisticIdsRef.current)),
    [snapshotStream],
  );
  useEffect(() => {
    if (optimisticIdsRef.current.size === 0) setLocalUndoDepth(undoDepth);
  }, [undoDepth]);

  useEffect(() => {
    if (!focusReviewCard) return;
    setPinnedCard(focusReviewCard);
    setRevealed(false);
    cardShownAtRef.current = Date.now();
    onFocusReviewCardHandled();
  }, [focusReviewCard, onFocusReviewCardHandled]);

  const isCustomCardScope =
    reviewScope?.kind === 'subset' || reviewScope?.kind === 'neural';
  const branchScopeId = isCustomCardScope ? '' : reviewScope?.id ?? '';

  const fetchScopedStream = useCallback(
    (topicId: string | null) =>
      api.getStream({
        horizon_sec: horizonSec,
        target_retention: retention,
        include_unseen: true,
        topic_id: topicId,
        stream_limit: 240,
      }),
    [horizonSec, retention],
  );

  const resetActiveCardState = useCallback((closePicker = false) => {
    setPinnedCard(null);
    setRevealed(false);
    setTypedAnswer('');
    setHintLevel(0);
    if (closePicker) setIntervalPickerOpen(false);
  }, []);

  // Load Saved Smart Subset, 2-hop Neural Review, or Branch Random Test queue
  useEffect(() => {
    const kind = reviewScope?.kind;
    if (!kind || kind === 'branch') {
      setSubsetQueue([]);
      return;
    }
    let alive = true;
    setStreamLoading(true);
    if (kind === 'random_branch') {
      setSubsetQueue([]);
      setDrillMode('random_test');
      setPinnedCard(null);
      setRevealed(false);
    }
    void (async () => {
      try {
        if (kind === 'subset') {
          const res = await api.getSavedSubsetCards(reviewScope.id);
          if (alive) setSubsetQueue(res.cards);
        } else if (kind === 'neural') {
          const all = await api.getCards();
          if (alive) {
            setSubsetQueue(filterNeuralScopeCards(all, reviewScope.id, reviewScope.topicIds));
          }
        } else if (kind === 'random_branch') {
          const list = await api.getDrillCards('random_test', reviewScope.id, 30);
          if (alive) setDrillQueue(list);
        }
      } catch (err: unknown) {
        if (!alive) return;
        const msg =
          kind === 'subset'
            ? '加载智能子集卡片失败'
            : kind === 'neural'
              ? '加载神经扩散卡片失败'
              : '加载分支随机抽测失败';
        toast(errorMessage(err, msg), true);
        if (kind === 'random_branch') setDrillMode('stream');
      } finally {
        if (alive) setStreamLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [reviewScope?.id, reviewScope?.kind, reviewScope?.topicIds, toast]);

  const { priorityById: topicPriorityById, titleById: topicTitleById } = useMemo(
    () => buildTopicLookups(topics),
    [topics],
  );

  const baseQueue = useMemo(() => {
    const raw = isCustomCardScope
      ? subsetQueue
      : drillMode === 'stream'
        ? orderReviewQueue(stream.stream_queue, formationStrategy, topicPriorityById)
        : drillMode === 'final_drill'
          ? sessionDrillEntries.map((entry) => entry.card)
          : drillQueue;
    return moveSkippedCardsToBack(raw, skippedCardIds);
  }, [drillMode, drillQueue, formationStrategy, isCustomCardScope, sessionDrillEntries, skippedCardIds, stream.stream_queue, subsetQueue, topicPriorityById]);

  const scopedTopics = useMemo(
    () => computeScopedTopics(topics, branchScopeId),
    [branchScopeId, topics],
  );
  const effectiveMixMode: UnifiedStreamMode =
    drillMode === 'stream' && !isCustomCardScope ? streamMixMode : 'cards';

  const unifiedQueue = useMemo(() => {
    const raw = buildUnifiedOutstandingQueue({
      cards: baseQueue,
      topics: scopedTopics,
      mode: effectiveMixMode,
      cardsPerTopic,
      nowMs: Date.now() + horizonSec * 1000,
    });
    return moveSkippedTopicsToBack(raw, skippedTopicIds);
  }, [baseQueue, cardsPerTopic, effectiveMixMode, horizonSec, scopedTopics, skippedTopicIds]);

  const historyCard = activeHistoryCard(historyStack);
  const activeUnifiedItem = historyCard || pinnedCard ? null : (unifiedQueue[0] ?? null);
  const activeTopicItem =
    !historyCard && !pinnedCard && activeUnifiedItem?.kind === 'topic'
      ? activeUnifiedItem.topic
      : null;
  const activeCard =
    historyCard ??
    pinnedCard ??
    (activeUnifiedItem?.kind === 'card'
      ? activeUnifiedItem.card
      : activeTopicItem
        ? null
        : (baseQueue[0] ?? null));
  const viewingHistory = historyCard !== null;

  const {
    activeCurve,
    ratingPreview,
    autoSpeak,
    setAutoSpeak,
    isSpeaking,
    speakCurrentCard,
    stopCardSpeech,
    timerMinutes,
    timerRemainingSec,
    timerDone,
    startFocusTimer,
    stopFocusTimer,
    topicBodyCache,
  } = useReviewAuxEffects({
    activeCard,
    activeTopicItem,
    revealed,
    lastOutcome,
    retention,
    toast,
  });

  useEffect(() => {
    const id = activeCard?.id ?? null;
    if (activeCardIdRef.current !== id) {
      activeCardIdRef.current = id;
      setRevealed(false);
      setTypedAnswer('');
      setHintLevel(0);
      setIntervalPickerOpen(false);
      cardShownAtRef.current = Date.now();
    }
  }, [activeCard?.id]);

  const advanceHint = useCallback(() => {
    setHintLevel((lv) => (lv === 0 ? 1 : 2));
  }, []);

  const activeHint = useMemo(() => {
    if (revealed || hintLevel === 0 || !activeCard || activeCard.kind === 'occlusion') return null;
    if (activeCard.kind === 'cloze' || activeCard.kind === 'vocab') {
      const segs = getClozeRenderSegments(activeCard.front, activeCard.cloze_index);
      const targetSeg = segs.find(
        (s): s is Extract<(typeof segs)[number], { type: 'cloze' }> => s.type === 'cloze' && s.isTarget,
      );
      return buildProgressiveHint(targetSeg?.answer ?? activeCard.back, plainText(activeCard.front), hintLevel);
    }
    return buildProgressiveHint(plainText(activeCard.back), activeCard.reference || null, hintLevel);
  }, [activeCard, hintLevel, revealed]);

  const sessionFlow = useMemo(() => evaluateSessionFlow(recentReviews), [recentReviews]);

  useEffect(() => {
    return () => {
      if (pressedRatingTimerRef.current !== null) {
        window.clearTimeout(pressedRatingTimerRef.current);
        pressedRatingTimerRef.current = null;
      }
    };
  }, []);

  const handleSelectGradeMode = useCallback(
    (next: MiniGradeMode) => {
      setGradeMode(next);
      toast(formatGradeModeToast(next));
    },
    [setGradeMode, toast],
  );

  const activeDrillEntry = useMemo(
    () =>
      drillMode === 'final_drill' && activeCard
        ? sessionDrillEntries.find((e) => e.cardId === activeCard.id) ?? null
        : null,
    [activeCard, drillMode, sessionDrillEntries],
  );

  const activeCard20Rules = useMemo(() => {
    if (!activeCard) return null;
    return lintCardAgainst20Rules({
      front: activeCard.front,
      back: activeCard.back,
      kind: activeCard.kind,
      lapses: activeCard.lapses,
      contextBreadcrumb: activeCard.context_breadcrumb,
    });
  }, [activeCard]);

  const activeIntervalChoices = useMemo(
    () => computeCardIntervalChoices(activeCard, activeCurve, ratingPreview, retention),
    [activeCard, activeCurve, ratingPreview, retention],
  );

  const recallDiff = useMemo(() => {
    if (!revealed || !typeCheckEnabled || !activeCard || !typedAnswer.trim()) return null;
    return diffRecallAnswer(activeCard.back, typedAnswer);
  }, [activeCard, revealed, typeCheckEnabled, typedAnswer]);

  const notifyCardsMutated = useCallback(
    (awaitSnapshot = false) => {
      onMutatedCards();
      const promise = onRefreshSnapshot({ include_cards: false });
      return awaitSnapshot ? promise : undefined;
    },
    [onMutatedCards, onRefreshSnapshot],
  );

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

  const runUndoRef = useRef(runUndo);
  runUndoRef.current = runUndo;
  const effectiveCanUndo = Boolean(canUndo || localUndoDepth > 0);
  const undoToastAction = { action: { label: '撤销', onClick: () => void runUndoRef.current() } };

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
    if (baseQueue.length <= 1) {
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

  const submitRating = (rating: ReviewRating) => {
    if (!activeCard || !revealed || submitting) return;

    if (drillMode === 'final_drill' && reviewScope?.kind !== 'subset') {
      const res = gradeFinalDrillCard(sessionDrillEntries, activeCard.id, rating);
      setSessionDrillEntries(res.nextQueue);
      resetActiveCardState(true);
      if (res.graduated && res.nextQueue.length === 0) setDrillMode('stream');
      toast(formatFinalDrillToast(res));
      return;
    }

    const card = activeCard;
    if (optimisticIdsRef.current.has(card.id)) return;
    const durationMs = Math.max(300, Date.now() - cardShownAtRef.current);
    const snap = { stream, subsetQueue, drillQueue, pinnedCard, historyStack, sessionDrillEntries, skippedCardIds, localUndoDepth };

    // 0ms optimistic advance: update UI synchronously before background HTTP commit
    optimisticIdsRef.current.add(card.id);
    setLocalUndoDepth((d) => d + 1);
    setSessionReviewed((c) => c + 1);
    if (rating >= 3) setSessionPassed((c) => c + 1);
    setSessionTotalMs((ms) => ms + Math.min(durationMs, 120_000));
    setRecentReviews((prev) => [...prev.slice(-24), { rating, durationMs }]);
    setHistoryStack((prev) => pushReviewHistory(prev, card));
    setSessionDrillEntries((prev) => recordSessionReviewForFinalDrill(prev, card, rating));
    setSkippedCardIds((prev) => prev.filter((id) => id !== card.id));
    resetActiveCardState(true);
    cardShownAtRef.current = Date.now();
    if (isCustomCardScope) setSubsetQueue((prev) => prev.filter((c) => c.id !== card.id));
    else if (drillMode === 'random_test') setDrillQueue((prev) => prev.filter((c) => c.id !== card.id));
    else setStream((prev) => filterStreamPendingIds(prev, optimisticIdsRef.current));
    toast(`已记录评分：${RATING_LABELS[rating]}`, undoToastAction);

    const runBg = async () => {
      try {
        const outcome = await api.submitReview({
          card_id: card.id,
          rating,
          duration_ms: durationMs,
          target_retention: retention,
          include_unseen: true,
          stream_limit: 240,
        });
        optimisticIdsRef.current.delete(card.id);
        setLastOutcome(outcome);
        setLocalUndoDepth(outcome.undo_depth);
        setHistoryStack((prev) => ({
          ...prev,
          items: prev.items.map((c) => (c.id === outcome.reviewed_card.id ? outcome.reviewed_card : c)),
        }));
        setSessionDrillEntries((prev) =>
          prev.map((e) => (e.cardId === outcome.reviewed_card.id ? { ...e, card: outcome.reviewed_card } : e)),
        );
        if (optimisticIdsRef.current.size === 0) {
          if (!isCustomCardScope && drillMode === 'stream') {
            const fresh = branchScopeId ? await fetchScopedStream(branchScopeId) : outcome.stream;
            setStream(filterStreamPendingIds(fresh, optimisticIdsRef.current));
          }
          notifyCardsMutated();
        }
      } catch (err: unknown) {
        optimisticIdsRef.current.delete(card.id);
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          enqueueOfflineReview({ card_id: card.id, rating, duration_ms: durationMs });
          toast('已暂存离线复习记录，联网后自动归并');
          return;
        }
        setStream(snap.stream);
        setSubsetQueue(snap.subsetQueue);
        setDrillQueue(snap.drillQueue);
        setPinnedCard(snap.pinnedCard);
        setHistoryStack(snap.historyStack);
        setSessionDrillEntries(snap.sessionDrillEntries);
        setSkippedCardIds(snap.skippedCardIds);
        setLocalUndoDepth(snap.localUndoDepth);
        setSessionReviewed((c) => Math.max(0, c - 1));
        if (rating >= 3) setSessionPassed((c) => Math.max(0, c - 1));
        setSessionTotalMs((ms) => Math.max(0, ms - Math.min(durationMs, 120_000)));
        setRecentReviews((prev) => prev.slice(0, -1));
        setRevealed(true);
        toast(errorMessage(err, '提交复习记录失败，已回滚'), true);
      }
    };
    pendingMutationRef.current = pendingMutationRef.current.then(runBg, runBg);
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

  const handleChangeMixMode = useCallback(
    (next: UnifiedStreamMode) => {
      setStreamMixMode(next);
      setPinnedCard(null);
      setRevealed(false);
      toast(formatMixModeToast(next, cardsPerTopic));
    },
    [cardsPerTopic, setStreamMixMode, toast],
  );

  const handleChangeCardsPerTopic = useCallback(
    (nextRatio: number) => {
      setCardsPerTopic(nextRatio);
      toast(`已调整混合流比例为 ${nextRatio}:1`);
    },
    [setCardsPerTopic, toast],
  );

  const {
    topicActionBusy,
    handleAdvanceStreamTopic,
    handleDoneStreamTopic,
    handleDismissStreamTopic,
    handleSkipStreamTopic,
    handleMoveElementFromStage,
  } = useReviewTopicActions({
    cardShownAtRef,
    runUndoRef,
    onRefreshSnapshot,
    onMutatedCards,
    onPushLocalUndo,
    onSetSessionReviewed: setSessionReviewed,
    onSetSessionPassed: setSessionPassed,
    onSetSkippedTopicIds: setSkippedTopicIds,
    toast,
  });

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
    [onMutatedCards, onRefreshSnapshot],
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
  }, [branchScopeId, fetchScopedStream, onMutatedCards, onRefreshSnapshot, reviewScope]);

  const triggerKeyboardRating = (rating: ReviewRating) => {
    if (pressedRatingTimerRef.current !== null) {
      window.clearTimeout(pressedRatingTimerRef.current);
    }
    setPressedRating(rating);
    pressedRatingTimerRef.current = window.setTimeout(() => {
      setPressedRating(null);
      pressedRatingTimerRef.current = null;
    }, 90);
    void submitRating(rating);
  };

  const urgentCount = stream.urgent_count ?? stream.urgent_cards.length;
  const unseenCount = stream.unseen_count ?? stream.unseen_cards.length;
  const stableCount = stream.stable_count ?? stream.stable_cards.length;
  const totalDue = urgentCount + unseenCount;
  const isRwkv = engineMode !== 'fsrs-6';
  const liveLatency = stream.engine_latency_ms || engineLatencyMs;
  const sourceTopicTitle = activeCard?.topic_id
    ? topicTitleById.get(activeCard.topic_id) ?? null
    : null;
  const currentRecall = activeCard ? cardRecall(activeCard, engineMode) : null;

  const insightCards = useMemo(
    () => buildInsightCards(allCards, stream.stream_queue, activeCard),
    [activeCard, allCards, stream.stream_queue],
  );

  const dualTrack = useMemo(
    () =>
      computeDualTrackProgress({
        sessionReviewed,
        itemRemaining: reviewScope?.kind === 'subset' ? subsetQueue.length : totalDue,
        topicRemaining: readingQueueCount,
        drillRemaining: sessionDrillEntries.length,
      }),
    [readingQueueCount, reviewScope?.kind, sessionDrillEntries.length, sessionReviewed, subsetQueue.length, totalDue],
  );

  const sessionTelemetry = useMemo(
    () =>
      buildSessionTelemetry({
        totalRemaining: dualTrack.totalRemaining,
        urgentCount,
        unseenCount,
        stableCount,
        sessionReviewed,
        sessionPassed,
        sessionTotalMs,
        todayReviewsCompleted,
        engineMode,
        liveLatencyMs: liveLatency,
        drillRemaining: dualTrack.drillRemaining,
      }),
    [dualTrack.drillRemaining, dualTrack.totalRemaining, engineMode, liveLatency, sessionPassed, sessionReviewed, sessionTotalMs, stableCount, todayReviewsCompleted, unseenCount, urgentCount],
  );

  return {
    streamLoading, pinnedCard, setPinnedCard, revealed, setRevealed, submitting, snoozing,
    lastOutcome, activeCurve, ratingPreview, localUndoDepth, sessionReviewed,
    typeCheckEnabled, setTypeCheckEnabled, typedAnswer, setTypedAnswer,
    drillMode, setDrillMode, setDrillQueue, sessionDrillEntries, baseQueue,
    activeTopicItem, activeCard, viewingHistory, effectiveMixMode, isCustomCardScope,
    topicTitleById, topicBodyCache, topicActionBusy, sourceTopicTitle, currentRecall,
    isRwkv, insightCards, dualTrack, sessionTelemetry, activeDrillEntry,
    activeCard20Rules, activeIntervalChoices, recallDiff, effectiveCanUndo, pressedRating,
    gradeMode, streamMixMode, cardsPerTopic, historyStack, setHistoryStack,
    formationStrategy, setFormationStrategy, autoSpeak, setAutoSpeak, isSpeaking,
    speakCurrentCard, stopCardSpeech, timerMinutes, timerRemainingSec, timerDone,
    startFocusTimer, stopFocusTimer, intervalPickerOpen, setIntervalPickerOpen,
    scheduling, advancing, typeInputRef, hintLevel, activeHint, advanceHint,
    sessionFlow, flowNudgeDismissed, setFlowNudgeDismissed,
    submitRating, triggerKeyboardRating, handleUndo, runUndo, handleSkipForSession,
    handleScheduleInterval, handleResetCard, handleSnoozeQueue, handleSelectDrillMode,
    handleCutDrills, handleAdvanceCards, handleSelectGradeMode, handleChangeMixMode,
    handleChangeCardsPerTopic, handleAdvanceStreamTopic, handleDoneStreamTopic,
    handleDismissStreamTopic, handleSkipStreamTopic, handleMoveElementFromStage,
    handleCardEdited, handleTriageResolved,
  };
}
