import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import {
  createDetachedRect,
  hitTestDockZone,
  type DockZone,
  type HitTestOptions,
  type PanelBounds,
  type PanelRect,
} from './dockGeometry.ts';

export interface UseDockDragOptions extends HitTestOptions {
  enabled: boolean;
  floatRect: PanelRect;
  bounds: PanelBounds;
  onDock: (target: DockZone, detachedRect?: PanelRect) => void;
}

export interface DockDragState {
  dragging: boolean;
  hoveredZone: DockZone | null;
  bindHandle: {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  };
}

const DRAG_THRESHOLD_PX = 6;

export function useDockDrag({
  enabled,
  floatRect,
  bounds,
  allowBottom = false,
  allowSidebar = false,
  sidebarDock = 'left',
  sidebarWidth = 252,
  onDock,
}: UseDockDragOptions): DockDragState {
  const [dragging, setDragging] = useState(false);
  const [hoveredZone, setHoveredZone] = useState<DockZone | null>(null);
  const startRef = useRef<{ x: number; y: number; active: boolean; pointerId: number } | null>(null);

  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        startRef.current = null;
        setDragging(false);
        setHoveredZone(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dragging]);

  const hitOpts: HitTestOptions = { allowBottom, allowSidebar, sidebarDock, sidebarWidth };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, a, select, textarea')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startRef.current = { x: e.clientX, y: e.clientY, active: false, pointerId: e.pointerId };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const start = startRef.current;
    if (!start) return;
    if (!start.active) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      start.active = true;
      setDragging(true);
    }
    setHoveredZone(hitTestDockZone(e.clientX, e.clientY, window.innerWidth, window.innerHeight, hitOpts));
  };

  const finishDrag = (e: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const start = startRef.current;
    if (!start) return;
    startRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const wasActive = start.active;
    setDragging(false);
    setHoveredZone(null);
    if (!wasActive || cancelled) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const target = hitTestDockZone(e.clientX, e.clientY, vw, vh, hitOpts);
    if (target === 'float') {
      const detached = createDetachedRect(e.clientX, e.clientY, floatRect, vw, vh, bounds);
      onDock('float', detached);
    } else {
      onDock(target);
    }
  };

  return {
    dragging,
    hoveredZone,
    bindHandle: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (e) => finishDrag(e, false),
      onPointerCancel: (e) => finishDrag(e, true),
    },
  };
}
