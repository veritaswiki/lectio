import { useCallback, useEffect, useRef, useState } from 'react';
import { isEditableElement } from '../../lib/dom.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import type { InsightTab } from './ReviewInsightDrawer.tsx';
import {
  isFollowingActiveCard,
  resolveEffectiveInspectedCardId,
  shouldFetchAnalyticsForTab,
  shouldHandleHintKey,
} from './reviewStageChromeUtils.ts';

export interface UseReviewStageChromeOptions {
  activeCardId: string | null;
  activeCardKind: string | null;
  revealed: boolean;
  hasActiveTopicItem: boolean;
  advanceHint: () => void;
  onEnsureAnalytics?: () => void;
  requestedInsightTab: InsightTab | null;
  requestedInsightSeq: number;
  externalInspectedCardId: string | null;
  onExternalInspectedCardHandled?: () => void;
}

export function useReviewStageChrome(opts: UseReviewStageChromeOptions) {
  const {
    activeCardId,
    activeCardKind,
    revealed,
    hasActiveTopicItem,
    advanceHint,
    onEnsureAnalytics,
    requestedInsightTab,
    requestedInsightSeq,
    externalInspectedCardId,
    onExternalInspectedCardHandled,
  } = opts;

  const [focusScreen, setFocusScreen] = useState(false);
  const [horizonMenuOpen, setHorizonMenuOpen] = useState(false);
  const [cardMenuOpen, setCardMenuOpen] = useState(false);
  const [showFocusTelemetry, setShowFocusTelemetry] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [insightTab, setInsightTab] = useState<InsightTab | null>(null);
  const [insightWide, setInsightWide] = useState(false);
  const [manualInspectedCardId, setManualInspectedCardId] = useState<string | null>(null);
  const [focusCurveNonce, setFocusCurveNonce] = useState(0);

  const horizonPresence = usePresence(horizonMenuOpen, DURATION_MS.exit);
  const insightPresence = usePresence(Boolean(insightTab), DURATION_MS.exit);
  const lastInsightTabRef = useRef<InsightTab | null>(insightTab);
  if (insightTab) lastInsightTabRef.current = insightTab;
  const renderedInsightTab = insightTab ?? lastInsightTabRef.current;

  const horizonWrapRef = useRef<HTMLDivElement | null>(null);
  const advWrapRef = useRef<HTMLDivElement | null>(null);
  const horizonCloseTimerRef = useRef<number | null>(null);
  const handledInsightSeqRef = useRef(0);

  useEffect(() => {
    setCardMenuOpen(false);
    setShowFocusTelemetry(false);
  }, [activeCardId]);

  useEffect(() => {
    if (!focusScreen) setShowFocusTelemetry(false);
  }, [focusScreen]);

  const cancelHorizonClose = useCallback(() => {
    if (horizonCloseTimerRef.current !== null) {
      window.clearTimeout(horizonCloseTimerRef.current);
      horizonCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHorizonClose = useCallback(() => {
    cancelHorizonClose();
    horizonCloseTimerRef.current = window.setTimeout(() => {
      setHorizonMenuOpen(false);
      horizonCloseTimerRef.current = null;
    }, 160);
  }, [cancelHorizonClose]);

  useEffect(() => () => cancelHorizonClose(), [cancelHorizonClose]);

  useEffect(() => {
    if (!horizonMenuOpen && !advOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (horizonMenuOpen && horizonWrapRef.current && !horizonWrapRef.current.contains(target)) {
        setHorizonMenuOpen(false);
      }
      if (advOpen && advWrapRef.current && !advWrapRef.current.contains(target)) {
        setAdvOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [advOpen, horizonMenuOpen]);

  const handleToggleInsightDrawer = useCallback(() => {
    setInsightTab((prev) => {
      if (prev !== null) return null;
      const next: InsightTab = lastInsightTabRef.current ?? 'observatory';
      if (shouldFetchAnalyticsForTab(next)) onEnsureAnalytics?.();
      return next;
    });
  }, [onEnsureAnalytics]);

  const handleSelectInsightTab = useCallback(
    (tab: InsightTab) => {
      setInsightTab(tab);
      if (shouldFetchAnalyticsForTab(tab)) onEnsureAnalytics?.();
    },
    [onEnsureAnalytics],
  );

  const openCardInObservatory = useCallback(
    (cardId: string) => {
      setManualInspectedCardId(cardId === activeCardId ? null : cardId);
      setFocusCurveNonce((n) => n + 1);
      setInsightTab('observatory');
      onEnsureAnalytics?.();
    },
    [activeCardId, onEnsureAnalytics],
  );

  useEffect(() => {
    if (!requestedInsightTab || !requestedInsightSeq) return;
    if (handledInsightSeqRef.current === requestedInsightSeq) return;
    handledInsightSeqRef.current = requestedInsightSeq;
    setInsightTab(requestedInsightTab);
    if (shouldFetchAnalyticsForTab(requestedInsightTab)) {
      onEnsureAnalytics?.();
    }
  }, [onEnsureAnalytics, requestedInsightSeq, requestedInsightTab]);

  useEffect(() => {
    if (!externalInspectedCardId) return;
    setManualInspectedCardId(
      externalInspectedCardId === activeCardId ? null : externalInspectedCardId,
    );
    setFocusCurveNonce((n) => n + 1);
    setInsightTab('observatory');
    onEnsureAnalytics?.();
    onExternalInspectedCardHandled?.();
  }, [activeCardId, externalInspectedCardId, onEnsureAnalytics, onExternalInspectedCardHandled]);

  useEffect(() => {
    if (!activeCardId || revealed || hasActiveTopicItem || activeCardKind === 'occlusion') {
      return;
    }
    const onHintKey = (e: KeyboardEvent) => {
      const canHandle = shouldHandleHintKey({
        hasActiveCard: Boolean(activeCardId),
        activeCardKind,
        revealed,
        hasActiveTopicItem,
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        hasScrim: Boolean(document.querySelector('.scrim')),
        isEditableTarget: isEditableElement(e.target),
      });
      if (!canHandle) return;
      e.preventDefault();
      advanceHint();
    };
    window.addEventListener('keydown', onHintKey);
    return () => window.removeEventListener('keydown', onHintKey);
  }, [activeCardId, activeCardKind, advanceHint, hasActiveTopicItem, revealed]);

  const enterFocusScreen = useCallback(() => {
    setAdvOpen(false);
    setHorizonMenuOpen(false);
    setInsightTab(null);
    setFocusScreen(true);
  }, []);

  const closeMenus = useCallback(() => {
    setAdvOpen(false);
    setHorizonMenuOpen(false);
    setCardMenuOpen(false);
  }, []);

  const effectiveInspectedCardId = resolveEffectiveInspectedCardId(
    manualInspectedCardId,
    activeCardId,
  );
  const followingActiveCard = isFollowingActiveCard(manualInspectedCardId, activeCardId);

  return {
    focusScreen,
    setFocusScreen,
    horizonMenuOpen,
    setHorizonMenuOpen,
    cardMenuOpen,
    setCardMenuOpen,
    showFocusTelemetry,
    setShowFocusTelemetry,
    advOpen,
    setAdvOpen,
    insightTab,
    setInsightTab,
    insightWide,
    setInsightWide,
    manualInspectedCardId,
    setManualInspectedCardId,
    focusCurveNonce,
    horizonPresence,
    insightPresence,
    renderedInsightTab,
    horizonWrapRef,
    advWrapRef,
    cancelHorizonClose,
    scheduleHorizonClose,
    handleToggleInsightDrawer,
    handleSelectInsightTab,
    openCardInObservatory,
    enterFocusScreen,
    closeMenus,
    effectiveInspectedCardId,
    followingActiveCard,
  };
}
