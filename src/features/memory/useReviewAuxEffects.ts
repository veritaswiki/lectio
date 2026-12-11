import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { extractCardSpeechText } from '../../../shared/miniSystem.ts';
import type {
  Card,
  CardRatingPreview,
  CurveComparison,
  ReviewSubmissionResult,
  Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import type { PushLocalUndoInput } from '../../app/useStore.ts';
import { isSpeechSupported, speakText, stopSpeech } from '../../lib/speech.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export function useReviewAuxEffects(input: {
  activeCard: Card | null;
  nextCard?: Card | null;
  activeTopicItem: Topic | null;
  guestPreview?: boolean;
  revealed: boolean;
  lastOutcome: ReviewSubmissionResult | null;
  retention: number;
  toast: ToastFn;
}) {
  const { activeCard, nextCard = null, activeTopicItem, guestPreview = false, revealed, lastOutcome, retention, toast } = input;
  const curveCacheRef = useRef<Map<string, CurveComparison>>(new Map());
  const previewCacheRef = useRef<Map<string, CardRatingPreview>>(new Map());

  const [activeCurve, setActiveCurve] = useState<CurveComparison | null>(null);
  const [ratingPreview, setRatingPreview] = useState<CardRatingPreview | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [timerMinutes, setTimerMinutes] = useState<number>(25);
  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(null);
  const [timerDone, setTimerDone] = useState(false);
  const [topicBodyCache, setTopicBodyCache] = useState<Record<string, string>>({});

  // Lazy-load active topic body preview when reviewing a topic in mixed stream
  useEffect(() => {
    if (guestPreview || !activeTopicItem) return;
    if (activeTopicItem.body_loaded !== false && activeTopicItem.body) return;
    if (topicBodyCache[activeTopicItem.id] !== undefined) return;
    let alive = true;
    api
      .getTopic(activeTopicItem.id)
      .then((full) => {
        if (alive) setTopicBodyCache((prev) => ({ ...prev, [activeTopicItem.id]: full.body }));
      })
      .catch(() => {
        /* ignore lazy preview fetch failure */
      });
    return () => {
      alive = false;
    };
  }, [activeTopicItem, guestPreview, topicBodyCache]);

  // Focus timer countdown
  useEffect(() => {
    if (timerRemainingSec === null) return;
    if (timerRemainingSec <= 0) {
      setTimerRemainingSec(null);
      setTimerDone(true);
      toast(`本轮 ${timerMinutes} 分钟专注计时完成，辛苦了！`);
      return;
    }
    const id = window.setTimeout(() => {
      setTimerRemainingSec((s) => (s === null ? null : Math.max(0, s - 1)));
    }, 1000);
    return () => window.clearTimeout(id);
  }, [timerMinutes, timerRemainingSec, toast]);

  const startFocusTimer = useCallback(
    (minutes: number) => {
      setTimerDone(false);
      if (timerRemainingSec !== null && timerMinutes === minutes) {
        setTimerRemainingSec(null);
        toast('已停止专注计时');
        return;
      }
      setTimerMinutes(minutes);
      setTimerRemainingSec(minutes * 60);
      toast(`已开启 ${minutes} 分钟专注倒计时`);
    },
    [timerMinutes, timerRemainingSec, toast],
  );

  const stopFocusTimer = useCallback(() => {
    setTimerDone(false);
    if (timerRemainingSec !== null) {
      setTimerRemainingSec(null);
      toast('已停止专注计时');
    }
  }, [timerRemainingSec, toast]);

  // Speech playback
  const stopCardSpeech = useCallback(() => {
    stopSpeech();
    setIsSpeaking(false);
  }, []);

  const speakCurrentCard = useCallback(
    (card: Card | null, isRevealed: boolean) => {
      if (!card) return;
      if (!isSpeechSupported()) {
        toast('当前浏览器环境不支持语音朗读', true);
        return;
      }
      const text = extractCardSpeechText(card, isRevealed);
      if (!text) return;
      setIsSpeaking(true);
      const started = speakText(text, {
        rate: 1.08,
        onStart: () => setIsSpeaking(true),
        onEnd: () => setIsSpeaking(false),
        onCancel: () => setIsSpeaking(false),
        onError: () => setIsSpeaking(false),
      });
      if (!started) setIsSpeaking(false);
    },
    [toast],
  );

  useEffect(() => () => stopCardSpeech(), [stopCardSpeech]);

  useEffect(() => {
    if (!autoSpeak || !activeCard) return;
    speakCurrentCard(activeCard, revealed);
  }, [activeCard, autoSpeak, revealed, speakCurrentCard]);

  useEffect(() => {
    if (guestPreview) {
      setActiveCurve(null);
      setRatingPreview(null);
      return;
    }
    const curveTargetId = lastOutcome?.reviewed_card.id ?? activeCard?.id ?? null;
    const previewTargetId = activeCard?.id ?? null;
    if (!curveTargetId && !previewTargetId) {
      setActiveCurve(null);
      setRatingPreview(null);
      return;
    }
    const curveKey = curveTargetId ? `${curveTargetId}:${activeCard?.reps ?? 0}` : '';
    const previewKey = previewTargetId ? `${previewTargetId}:${activeCard?.reps ?? 0}:${retention}` : '';
    const reuseOutcomeCurve = Boolean(
      lastOutcome && lastOutcome.reviewed_card.id === curveTargetId && lastOutcome.curve,
    );
    if (reuseOutcomeCurve && lastOutcome?.curve) {
      setActiveCurve(lastOutcome.curve);
      if (curveKey) curveCacheRef.current.set(curveKey, lastOutcome.curve);
    } else if (curveKey && curveCacheRef.current.has(curveKey)) {
      setActiveCurve(curveCacheRef.current.get(curveKey) ?? null);
    }

    const cachedPreview = previewKey ? previewCacheRef.current.get(previewKey) ?? null : null;
    if (cachedPreview) setRatingPreview(cachedPreview);

    let alive = true;
    const needCurve = Boolean(curveTargetId) && !reuseOutcomeCurve && !curveCacheRef.current.has(curveKey);
    const needPreview = Boolean(previewTargetId) && !cachedPreview;

    if (needCurve || needPreview) {
      const curveP = needCurve && curveTargetId
        ? api.getCardCurve(curveTargetId).catch(() => null)
        : Promise.resolve<CurveComparison | null>(null);
      const previewP = needPreview && previewTargetId
        ? api.getCardRatingPreview(previewTargetId, retention).catch(() => null)
        : Promise.resolve<CardRatingPreview | null>(null);

      void Promise.all([curveP, previewP]).then(([curve, preview]) => {
        if (!alive) return;
        if (needCurve) {
          if (curve && curveKey) curveCacheRef.current.set(curveKey, curve);
          setActiveCurve(curve);
        }
        if (needPreview) {
          if (preview && previewKey) previewCacheRef.current.set(previewKey, preview);
          setRatingPreview(preview);
        }
      });
    }

    let prefetchTimer: number | null = null;
    if (nextCard && nextCard.id !== activeCard?.id) {
      const nextCurveKey = `${nextCard.id}:${nextCard.reps}`;
      const nextPreviewKey = `${nextCard.id}:${nextCard.reps}:${retention}`;
      if (!curveCacheRef.current.has(nextCurveKey) || !previewCacheRef.current.has(nextPreviewKey)) {
        prefetchTimer = window.setTimeout(() => {
          if (!alive) return;
          if (!curveCacheRef.current.has(nextCurveKey)) {
            void api.getCardCurve(nextCard.id).then((c) => {
              if (c) curveCacheRef.current.set(nextCurveKey, c);
            }).catch(() => {});
          }
          if (!previewCacheRef.current.has(nextPreviewKey)) {
            void api.getCardRatingPreview(nextCard.id, retention).then((p) => {
              if (p) previewCacheRef.current.set(nextPreviewKey, p);
            }).catch(() => {});
          }
        }, 160);
      }
    }

    return () => {
      alive = false;
      if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
    };
  }, [activeCard?.id, activeCard?.reps, guestPreview, lastOutcome, nextCard, retention]);

  return {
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
  };
}

export function useReviewTopicActions(input: {
  cardShownAtRef: MutableRefObject<number>;
  runUndoRef: MutableRefObject<() => Promise<void>>;
  onRefreshSnapshot: (opts?: { force_full?: boolean; include_cards?: boolean }) => Promise<unknown>;
  onMutatedCards: () => void;
  onPushLocalUndo?: (entry: PushLocalUndoInput) => void;
  onSetSessionReviewed: (updater: (n: number) => number) => void;
  onSetSessionPassed: (updater: (n: number) => number) => void;
  onSetSkippedTopicIds: (updater: (prev: string[]) => string[]) => void;
  toast: ToastFn;
}) {
  const {
    cardShownAtRef,
    runUndoRef,
    onRefreshSnapshot,
    onMutatedCards,
    onPushLocalUndo,
    onSetSessionReviewed,
    onSetSessionPassed,
    onSetSkippedTopicIds,
    toast,
  } = input;

  const [topicActionBusy, setTopicActionBusy] = useState(false);

  const runTopicStreamAction = useCallback(
    async (action: () => Promise<void>, fallbackErr: string) => {
      if (topicActionBusy) return;
      setTopicActionBusy(true);
      try {
        await action();
      } catch (err: unknown) {
        toast(errorMessage(err, fallbackErr), true);
      } finally {
        setTopicActionBusy(false);
      }
    },
    [toast, topicActionBusy],
  );

  const handleAdvanceStreamTopic = useCallback(
    (topic: Topic) =>
      runTopicStreamAction(async () => {
        await api.advanceTopic(topic.id, {
          dwell_ms: Math.max(0, Date.now() - cardShownAtRef.current),
          read_offset: topic.read_offset,
          read_point_text: topic.read_point_text,
        });
        onSetSessionReviewed((n) => n + 1);
        onSetSessionPassed((n) => n + 1);
        cardShownAtRef.current = Date.now();
        await onRefreshSnapshot();
        toast(`已完成「${topic.title}」本轮渐进阅读并推进下次间隔`);
      }, '推进主题失败'),
    [cardShownAtRef, onRefreshSnapshot, onSetSessionPassed, onSetSessionReviewed, runTopicStreamAction, toast],
  );

  const handleDoneStreamTopic = useCallback(
    (topic: Topic) =>
      runTopicStreamAction(async () => {
        const res = await api.completeTopicDone(topic.id);
        onSetSessionReviewed((n) => n + 1);
        onSetSessionPassed((n) => n + 1);
        cardShownAtRef.current = Date.now();
        await onRefreshSnapshot();
        toast(
          `已消化清空并移出队列（保留 ${res.preserved_children} 子主题 · ${res.preserved_cards} 子卡）`,
          { action: { label: '撤销', onClick: () => void runUndoRef.current() } },
        );
      }, '执行消化清空失败'),
    [cardShownAtRef, onRefreshSnapshot, onSetSessionPassed, onSetSessionReviewed, runTopicStreamAction, runUndoRef, toast],
  );

  const handleDismissStreamTopic = useCallback(
    (topic: Topic) =>
      runTopicStreamAction(async () => {
        await api.updateTopic(topic.id, { status: 'done' });
        cardShownAtRef.current = Date.now();
        await onRefreshSnapshot();
        toast(`已将「${topic.title}」移出阅读队列`, {
          action: { label: '撤销', onClick: () => void runUndoRef.current() },
        });
      }, '移出队列失败'),
    [cardShownAtRef, onRefreshSnapshot, runTopicStreamAction, runUndoRef, toast],
  );

  const handleSkipStreamTopic = useCallback(
    (topic: Topic) => {
      const topicId = topic.id;
      onSetSkippedTopicIds((prev) => [...prev.filter((id) => id !== topicId), topicId]);
      cardShownAtRef.current = Date.now();
      onPushLocalUndo?.({
        label: `跳过主题「${topic.title}」`,
        undo: () => onSetSkippedTopicIds((prev) => prev.filter((id) => id !== topicId)),
        redo: () => onSetSkippedTopicIds((prev) => [...prev.filter((id) => id !== topicId), topicId]),
      });
      toast('已跳过本篇主题（移至本轮队尾）', {
        action: { label: '撤销', onClick: () => void runUndoRef.current() },
      });
    },
    [cardShownAtRef, onPushLocalUndo, onSetSkippedTopicIds, runUndoRef, toast],
  );

  const handleMoveElementFromStage = useCallback(
    async (target: MoveElementTarget, destinationParentId: string | null) => {
      if (target.kind === 'card') {
        await api.updateCard(target.id, { topic_id: destinationParentId });
        onMutatedCards();
        await onRefreshSnapshot({ include_cards: true });
        toast(destinationParentId ? '已重挂卡片至目标节点' : '已解除卡片父主题挂接');
      } else {
        await api.moveTopic(target.id, { parent_id: destinationParentId });
        await onRefreshSnapshot();
        toast('已移动主题至目标层级');
      }
    },
    [onMutatedCards, onRefreshSnapshot, toast],
  );

  return {
    topicActionBusy,
    handleAdvanceStreamTopic,
    handleDoneStreamTopic,
    handleDismissStreamTopic,
    handleSkipStreamTopic,
    handleMoveElementFromStage,
  };
}
