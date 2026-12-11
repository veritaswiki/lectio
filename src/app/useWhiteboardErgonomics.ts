import { useEffect, useRef, useState, type RefObject } from 'react';
import { isEditableElement } from '../lib/dom.ts';
import {
  CANVAS_SNAP_THRESHOLD_PX,
  captureViewportBeforeUndo,
  clampCanvasViewport,
  computeAlignmentSnap,
  computeKeyboardNudge,
  computeWheelZoomTowardCursor,
  parseWorldTransform,
  resolveCanvasKeyboardAction,
  restoreViewportAfterUndo,
  type CanvasRect,
  type CanvasSnapGuide,
  type CanvasViewport,
  type ViewportUndoSnapshot,
} from '../ui/canvasErgonomics.ts';
import { restoreFocusTarget } from '../ui/focusRestore.ts';

export interface WhiteboardErgonomicsOverlayState {
  guides: CanvasSnapGuide[];
  viewport: CanvasViewport;
  stageSize: { width: number; height: number };
}

function readWorldRect(el: HTMLElement): CanvasRect | null {
  const left = Number.parseFloat(el.style.left);
  const top = Number.parseFloat(el.style.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  const width = Number.parseFloat(el.style.width) || el.offsetWidth || 280;
  const height = Number.parseFloat(el.style.height) || el.offsetHeight || 160;
  return {
    id: el.dataset.wbItemId || undefined,
    x: left,
    y: top,
    width,
    height,
  };
}

export function useWhiteboardErgonomics(
  hostRef: RefObject<HTMLDivElement | null>,
  active: boolean,
): WhiteboardErgonomicsOverlayState {
  const [guides, setGuides] = useState<CanvasSnapGuide[]>([]);
  const [viewport, setViewport] = useState<CanvasViewport>({ x: 64, y: 64, zoom: 1 });
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const stageRectRef = useRef<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 1200,
    height: 720,
  });
  const spacePanRef = useRef(false);
  const dragCardsRef = useRef<{
    activeCard: HTMLElement | null;
    siblings: CanvasRect[];
  }>({ activeCard: null, siblings: [] });
  const undoSnapRef = useRef<ViewportUndoSnapshot | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) {
      setGuides([]);
      return;
    }
    const host = hostRef.current;
    if (!host) return;

    const getStage = () => host.querySelector<HTMLElement>('.wb-stage');
    const getWorld = () => host.querySelector<HTMLElement>('.wb-world');

    const syncStageRect = () => {
      const stage = getStage();
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      stageRectRef.current = {
        left: rect.left,
        top: rect.top,
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
      setStageSize({ width: stageRectRef.current.width, height: stageRectRef.current.height });
    };

    syncStageRect();
    let roRaf: number | null = null;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (roRaf !== null) window.cancelAnimationFrame(roRaf);
            roRaf = window.requestAnimationFrame(() => {
              roRaf = null;
              syncStageRect();
            });
          })
        : null;
    ro?.observe(host);

    const scheduleFrame = (fn: () => void) => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        fn();
      });
    };

    const onPointerDown = (e: PointerEvent) => {
      const stage = getStage();
      if (!stage) return;
      if (!stage.hasAttribute('tabindex')) {
        stage.setAttribute('tabindex', '-1');
      }
      const target = e.target as HTMLElement | null;
      if (spacePanRef.current && e.button === 0) {
        stage.dataset.spacePan = 'dragging';
        return;
      }
      const card = target?.closest<HTMLElement>('.wb-card') ?? null;
      if (!card || e.button !== 0 || isEditableElement(target)) return;
      const siblings: CanvasRect[] = [];
      for (const node of host.querySelectorAll<HTMLElement>('.wb-card')) {
        if (node === card) continue;
        const rect = readWorldRect(node);
        if (rect) siblings.push(rect);
      }
      dragCardsRef.current = { activeCard: card, siblings };
    };

    const onPointerMove = () => {
      const drag = dragCardsRef.current;
      if (!drag.activeCard || drag.siblings.length === 0) return;
      const world = getWorld();
      const vp = world ? parseWorldTransform(world.style.transform) : null;
      const moving = readWorldRect(drag.activeCard);
      if (!moving || !vp) return;

      scheduleFrame(() => {
        const snap = computeAlignmentSnap(moving, drag.siblings, CANVAS_SNAP_THRESHOLD_PX / vp.zoom);
        setViewport(vp);
        setGuides(snap.guides);
      });
    };

    const onPointerUp = () => {
      const stage = getStage();
      if (stage && spacePanRef.current) {
        stage.dataset.spacePan = 'true';
      }
      if (dragCardsRef.current.activeCard) {
        dragCardsRef.current = { activeCard: null, siblings: [] };
        setGuides([]);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const world = getWorld();
      const vp = world ? parseWorldTransform(world.style.transform) : null;
      if (!vp) return;
      const nextVp = computeWheelZoomTowardCursor(
        vp,
        {
          x: e.clientX - stageRectRef.current.left,
          y: e.clientY - stageRectRef.current.top,
        },
        e.deltaY,
        {
          deltaMode: e.deltaMode,
          pageHeight: stageRectRef.current.height,
        },
      );
      setViewport(nextVp);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const stage = getStage();
      const world = getWorld();
      const selectedCards = Array.from(host.querySelectorAll<HTMLElement>('.wb-card.is-selected'));
      const isEditingItem = Boolean(host.querySelector('.wb-card.is-editing'));
      const activeEl = document.activeElement;
      const isCanvasFocused =
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        host.contains(activeEl);

      const action = resolveCanvasKeyboardAction({
        key: e.key,
        code: e.code,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        repeat: e.repeat,
        isEditable: isEditableElement(e.target) || isEditableElement(activeEl),
        hasOpenModal: Boolean(document.querySelector('.scrim, .float-menu')),
        isCanvasFocused,
        selectedCount: selectedCards.length,
        isEditingItem,
      });

      if (action.type === 'pan_hold') {
        e.preventDefault();
        spacePanRef.current = true;
        if (stage) stage.dataset.spacePan = 'true';
        return;
      }

      if (action.type === 'nudge') {
        e.preventDefault();
        scheduleFrame(() => {
          for (const card of selectedCards) {
            const rect = readWorldRect(card);
            if (!rect) continue;
            const next = computeKeyboardNudge(
              { x: rect.x, y: rect.y },
              e.key,
              e.shiftKey,
            );
            card.style.left = `${next.x}px`;
            card.style.top = `${next.y}px`;
          }
        });
        return;
      }

      if (action.type === 'escape_restore_focus') {
        spacePanRef.current = false;
        if (stage) delete stage.dataset.spacePan;
        setGuides([]);
        scheduleFrame(() => {
          restoreFocusTarget(stage, { force: false });
        });
        return;
      }

      if (action.type === 'delete_selected_safe') {
        setGuides([]);
        scheduleFrame(() => {
          restoreFocusTarget(stage, { force: false });
        });
        return;
      }

      if (action.type === 'undo_preserve_viewport') {
        const vp = world ? parseWorldTransform(world.style.transform) : null;
        if (vp) {
          undoSnapRef.current = captureViewportBeforeUndo(vp, stage);
          scheduleFrame(() => {
            const liveWorld = getWorld();
            if (!liveWorld || !undoSnapRef.current) return;
            const afterVp = parseWorldTransform(liveWorld.style.transform) ?? vp;
            const restored = restoreViewportAfterUndo(undoSnapRef.current, afterVp);
            const clamped = clampCanvasViewport(restored);
            liveWorld.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0) scale(${clamped.zoom})`;
            setViewport(clamped);
            undoSnapRef.current = null;
          });
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        spacePanRef.current = false;
        const stage = getStage();
        if (stage) delete stage.dataset.spacePan;
      }
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    host.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerUp, true);
    host.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    return () => {
      if (roRaf !== null) window.cancelAnimationFrame(roRaf);
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      ro?.disconnect();
      host.removeEventListener('pointerdown', onPointerDown, true);
      host.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
      host.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [active, hostRef]);

  return { guides, viewport, stageSize };
}
