import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureDualPaneAnchors,
  capturePaneAnchor,
  createSplitPaneFocusState,
  recordPaneSwitch,
  resolveNextSplitPane,
  restoreDualPaneAnchors,
  restorePaneAnchor,
  type DualPaneScrollRefs,
  type SplitPaneFocusState,
  type SplitPaneId,
} from '../ui/splitPaneFocus.ts';
import type { FocusableElementLike } from '../ui/focusRestore.ts';

export interface UseSplitReadingFlowOptions {
  active: boolean;
  marginOpen: boolean;
  onOpenMargin: () => void;
  onToggleThemeRaw: () => void;
}

const MARGIN_FOCUSABLE_SELECTOR =
  '.margin-rail textarea:not([disabled]), .margin-rail input:not([disabled]), .margin-rail [contenteditable="true"], .margin-rail button:not([disabled]), .margin-rail [tabindex]:not([tabindex="-1"])';

const SOURCE_FOCUSABLE_SELECTOR =
  '.read-stage [contenteditable="true"], .read-stage textarea:not([disabled]), .read-stage .doc-prose [tabindex]:not([tabindex="-1"]), .read-stage .doc-scroll';

function collectDualPaneRefs(): DualPaneScrollRefs {
  const sourceScroll = document.querySelector<HTMLElement>('.read-stage .doc-scroll');
  const marginScroll = document.querySelector<HTMLElement>('.margin-rail .margin-scroll');
  const sourceTarget =
    document.querySelector<HTMLElement>('.read-stage .blk-row.is-focused') ??
    document.querySelector<HTMLElement>('.read-stage .blk-row.is-editing');
  return {
    sourceScroll,
    sourceTarget,
    sourceBlockIndex: null,
    marginScroll,
    marginTarget: null,
    marginBlockIndex: null,
  };
}

function detectPaneFromElement(el: Element | null): SplitPaneId {
  if (el?.closest('.margin-rail')) return 'margin';
  return 'source';
}

export function useSplitReadingFlow({
  active,
  marginOpen,
  onOpenMargin,
  onToggleThemeRaw,
}: UseSplitReadingFlowOptions) {
  const [activePane, setActivePane] = useState<SplitPaneId>('source');
  const focusStateRef = useRef<SplitPaneFocusState>(createSplitPaneFocusState('source'));
  const pendingFocusRafRef = useRef<number | null>(null);

  const scheduleRaf = useCallback((fn: () => void) => {
    if (pendingFocusRafRef.current !== null) {
      window.cancelAnimationFrame(pendingFocusRafRef.current);
    }
    pendingFocusRafRef.current = window.requestAnimationFrame(() => {
      pendingFocusRafRef.current = null;
      fn();
    });
  }, []);

  useEffect(() => {
    return () => {
      if (pendingFocusRafRef.current !== null) {
        window.cancelAnimationFrame(pendingFocusRafRef.current);
        pendingFocusRafRef.current = null;
      }
    };
  }, []);

  const switchSplitPane = useCallback(
    (direction: 'toggle' | 'source' | 'margin' = 'toggle') => {
      if (!active) return;
      const refs = collectDualPaneRefs();
      const currentPane = detectPaneFromElement(document.activeElement);
      const nextPane = resolveNextSplitPane(currentPane, direction);

      const outgoingScroll = currentPane === 'source' ? refs.sourceScroll : refs.marginScroll;
      const outgoingTarget = currentPane === 'source' ? refs.sourceTarget ?? null : null;
      const outgoingAnchor = capturePaneAnchor(
        currentPane,
        outgoingScroll,
        document.activeElement,
        outgoingTarget,
        null,
        document,
      );
      focusStateRef.current = recordPaneSwitch(focusStateRef.current, nextPane, outgoingAnchor);
      setActivePane(nextPane);

      if (nextPane === 'margin' && !marginOpen) {
        onOpenMargin();
      }

      scheduleRaf(() => {
        const latestRefs = collectDualPaneRefs();
        const saved = focusStateRef.current.anchors[nextPane];
        const targetScroll = nextPane === 'source' ? latestRefs.sourceScroll : latestRefs.marginScroll;
        const targetBlock = nextPane === 'source' ? latestRefs.sourceTarget ?? null : null;
        const fallback = document.querySelector<HTMLElement>(
          nextPane === 'margin' ? MARGIN_FOCUSABLE_SELECTOR : SOURCE_FOCUSABLE_SELECTOR,
        );
        if (fallback && fallback.classList.contains('doc-scroll') && !fallback.hasAttribute('tabindex')) {
          fallback.setAttribute('tabindex', '-1');
        }
        restorePaneAnchor(
          saved,
          targetScroll,
          targetBlock,
          fallback as FocusableElementLike | null,
          document,
        );
      });
    },
    [active, marginOpen, onOpenMargin, scheduleRaf],
  );

  const toggleThemePreservingAnchors = useCallback(() => {
    if (!active) {
      onToggleThemeRaw();
      return;
    }
    const refs = collectDualPaneRefs();
    const currentPane = detectPaneFromElement(document.activeElement);
    const snapshot = captureDualPaneAnchors(currentPane, refs, document.activeElement, document);
    onToggleThemeRaw();
    scheduleRaf(() => {
      restoreDualPaneAnchors(snapshot, collectDualPaneRefs(), document);
    });
  }, [active, onToggleThemeRaw, scheduleRaf]);

  useEffect(() => {
    if (!active) return;
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (target.closest('.margin-rail')) {
        setActivePane('margin');
        focusStateRef.current = { ...focusStateRef.current, activePane: 'margin' };
      } else if (target.closest('.read-stage')) {
        setActivePane('source');
        focusStateRef.current = { ...focusStateRef.current, activePane: 'source' };
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.scrim, .float-menu')) return;

      if (e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        switchSplitPane('toggle');
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.code === 'BracketRight' || e.code === 'BracketLeft') {
          e.preventDefault();
          switchSplitPane('toggle');
          return;
        }
        if (e.code === 'Digit1') {
          e.preventDefault();
          switchSplitPane('source');
          return;
        }
        if (e.code === 'Digit2') {
          e.preventDefault();
          switchSplitPane('margin');
          return;
        }
        if (e.code === 'KeyX' || e.code === 'KeyZ' || e.code === 'KeyQ') {
          const refs = collectDualPaneRefs();
          const snap = captureDualPaneAnchors('source', refs, document.activeElement, document);
          scheduleRaf(() => {
            const latestRefs = collectDualPaneRefs();
            if (detectPaneFromElement(document.activeElement) === 'source') {
              restoreDualPaneAnchors(snap, latestRefs, document);
            } else if (latestRefs.sourceScroll && snap.source.scrollAnchor) {
              restorePaneAnchor(
                { ...snap.source, element: null, caret: null },
                latestRefs.sourceScroll,
                latestRefs.sourceTarget ?? null,
                null,
                document,
              );
            }
          });
        }
      }
    };

    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [active, scheduleRaf, switchSplitPane]);

  return {
    activePane,
    switchSplitPane,
    toggleThemePreservingAnchors,
  };
}
