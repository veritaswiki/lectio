import { useEffect, useRef } from 'react';
import {
  captureEditableCaret,
  classifyOutlinerKeyCommand,
  restoreEditableCaret,
  type CaretSelection,
} from '../ui/outlinerBlockErgonomics.ts';
import {
  captureScrollAnchor,
  findNearestScrollContainer,
  preserveScrollTop,
  restoreScrollAnchor,
  type ScrollAnchor,
} from '../ui/scrollLock.ts';

export interface UseOutlinerErgonomicsOptions {
  enabled: boolean;
}

interface PendingOutlinerRestore {
  nodeId: string;
  caret: CaretSelection | null;
  scrollEl: HTMLElement | null;
  anchor: ScrollAnchor | null;
  rafId: number | null;
}

function findOutlinerRowById(root: Document, nodeId: string): HTMLElement | null {
  const rows = root.querySelectorAll<HTMLElement>('.ol-row[data-node-id]');
  for (const row of rows) {
    if (row.dataset.nodeId === nodeId) return row;
  }
  return null;
}

export function useOutlinerErgonomics({ enabled }: UseOutlinerErgonomicsOptions): void {
  const pendingRef = useRef<PendingOutlinerRestore | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const cancelPending = () => {
      const pending = pendingRef.current;
      if (pending && pending.rafId !== null) {
        window.cancelAnimationFrame(pending.rafId);
      }
      pendingRef.current = null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.scrim, .float-menu')) return;
      const target = e.target;
      if (!(target instanceof HTMLTextAreaElement) || !target.classList.contains('ol-input')) {
        return;
      }
      const workspace = target.closest('.ol-workspace');
      if (!workspace) return;

      const cmd = classifyOutlinerKeyCommand(e);
      if (cmd !== 'move_up' && cmd !== 'move_down' && cmd !== 'indent' && cmd !== 'outdent') {
        return;
      }

      const rowEl = target.closest<HTMLElement>('.ol-row[data-node-id]');
      const nodeId = rowEl?.dataset.nodeId;
      if (!rowEl || !nodeId) return;

      const scrollEl = findNearestScrollContainer(target);
      const prevPending = pendingRef.current;
      const reuseAnchor =
        prevPending &&
        prevPending.nodeId === nodeId &&
        prevPending.scrollEl === scrollEl &&
        prevPending.anchor !== null
          ? prevPending.anchor
          : captureScrollAnchor(scrollEl, rowEl, null);

      const caret = captureEditableCaret(target);

      if (prevPending && prevPending.rafId !== null) {
        window.cancelAnimationFrame(prevPending.rafId);
      }

      const pending: PendingOutlinerRestore = {
        nodeId,
        caret,
        scrollEl,
        anchor: reuseAnchor,
        rafId: null,
      };
      pendingRef.current = pending;

      pending.rafId = window.requestAnimationFrame(() => {
        if (pendingRef.current !== pending) return;
        pendingRef.current = null;
        const nextRow = findOutlinerRowById(document, pending.nodeId);
        const nextInput = nextRow?.querySelector<HTMLTextAreaElement>('textarea.ol-input') ?? null;
        if (nextInput) {
          restoreEditableCaret(nextInput, pending.caret);
        }
        if (pending.scrollEl && pending.anchor) {
          const delta = restoreScrollAnchor(pending.scrollEl, nextRow, pending.anchor);
          if (delta === 0 && !nextRow) {
            preserveScrollTop(pending.scrollEl, pending.anchor.scrollTop);
          }
        }
      });
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      cancelPending();
    };
  }, [enabled]);
}
