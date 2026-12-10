import { GripHorizontal, PanelBottom, PanelLeft, PanelLeftClose, PanelRight, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  clampFloatRect,
  hitTestDockZone,
  resizeFloatRect,
  type FloatRect,
  type PanelBounds,
  type ResizeDirection,
} from './dockGeometry.ts';
import {
  DockDropOverlay,
  getViewportSize,
  type DockDropOverlayProps,
  type DockTarget,
} from './DockDropOverlay.tsx';
import {
  allocateFloatPanelId,
  focusFloatPanel,
  getInitialFloatZIndex,
  registerFloatPanel,
  unregisterFloatPanel,
} from './floatZStack.ts';

export { DockDropOverlay, hitTestDockZone };
export type { DockDropOverlayProps, DockTarget };

export interface FloatingPanelProps {
  title: string;
  rect: FloatRect;
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
  allowBottomDock?: boolean;
  allowSidebarDock?: boolean;
  sidebarDock?: 'left' | 'right' | 'float';
  sidebarWidth?: number;
  defaultDock?: Exclude<DockTarget, 'float'>;
  onChangeRect: (next: FloatRect) => void;
  onDock: (target: Exclude<DockTarget, 'float'>) => void;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

const RESIZE_DIRS: readonly ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function cancelPendingRaf(rafRef: { current: number | null }): void {
  if (rafRef.current === null) return;
  cancelAnimationFrame(rafRef.current);
  rafRef.current = null;
}

function scheduleRaf(rafRef: { current: number | null }, task: () => void): void {
  if (rafRef.current !== null) return;
  rafRef.current = requestAnimationFrame(() => {
    rafRef.current = null;
    task();
  });
}

function releaseCaptureIfHeld(target: HTMLElement, pointerId: number): void {
  if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
}

export function FloatingPanel({
  title,
  rect,
  minWidth,
  maxWidth,
  minHeight,
  maxHeight,
  allowBottomDock = false,
  allowSidebarDock = false,
  sidebarDock = 'left',
  sidebarWidth = 252,
  defaultDock,
  onChangeRect,
  onDock,
  onClose,
  className = '',
  children,
}: FloatingPanelProps) {
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [hoveredDock, setHoveredDock] = useState<DockTarget | null>(null);
  const [zIndex, setZIndex] = useState<number>(getInitialFloatZIndex);
  const [, setViewportTick] = useState(0);

  const floatIdRef = useRef<number | null>(null);
  if (floatIdRef.current === null) floatIdRef.current = allocateFloatPanelId();
  const panelRef = useRef<HTMLElement | null>(null);
  const liveRectRef = useRef<FloatRect>(rect);
  const rafRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ clientX: number; clientY: number; rect: FloatRect } | null>(null);
  const resizeStartRef = useRef<{ dir: ResizeDirection; clientX: number; clientY: number; rect: FloatRect } | null>(
    null,
  );

  useEffect(() => {
    const id = floatIdRef.current!;
    registerFloatPanel({ id, setZ: setZIndex });
    return () => unregisterFloatPanel(id);
  }, []);

  useEffect(() => {
    const onViewportResize = () => setViewportTick((tick) => tick + 1);
    window.addEventListener('resize', onViewportResize);
    return () => {
      window.removeEventListener('resize', onViewportResize);
      cancelPendingRaf(rafRef);
    };
  }, []);

  const applyLiveRectDom = useCallback((next: FloatRect) => {
    liveRectRef.current = next;
    const el = panelRef.current;
    if (!el) return;
    el.style.setProperty('--flt-x', `${next.x}px`);
    el.style.setProperty('--flt-y', `${next.y}px`);
    el.style.setProperty('--flt-w', `${next.w}px`);
    el.style.setProperty('--flt-h', `${next.h}px`);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragStartRef.current) {
        cancelPendingRaf(rafRef);
        applyLiveRectDom(dragStartRef.current.rect);
        onChangeRect(dragStartRef.current.rect);
        dragStartRef.current = null;
        setDragging(false);
        setHoveredDock(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [applyLiveRectDom, dragging, onChangeRect]);

  const bounds: PanelBounds = { minWidth, maxWidth, minHeight, maxHeight };
  const hitTestOptions = { allowBottom: allowBottomDock, allowSidebar: allowSidebarDock, sidebarDock, sidebarWidth };

  const clampRect = useCallback(
    (next: FloatRect): FloatRect => {
      const { vw, vh } = getViewportSize();
      return clampFloatRect(next, vw, vh, { minWidth, maxWidth, minHeight, maxHeight });
    },
    [maxHeight, maxWidth, minHeight, minWidth],
  );

  const renderRect = typeof window !== 'undefined' ? clampRect(rect) : rect;
  const bringToFront = () => focusFloatPanel(floatIdRef.current!);

  const startMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    bringToFront();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { clientX: e.clientX, clientY: e.clientY, rect: renderRect };
    liveRectRef.current = renderRect;
    setDragging(true);
    setHoveredDock('float');
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = dragStartRef.current;
    if (!s) return;
    const { clientX, clientY } = e;
    liveRectRef.current = clampRect({ ...s.rect, x: s.rect.x + (clientX - s.clientX), y: s.rect.y + (clientY - s.clientY) });
    scheduleRaf(rafRef, () => {
      applyLiveRectDom(liveRectRef.current);
      const { vw, vh } = getViewportSize();
      const zone = hitTestDockZone(clientX, clientY, vw, vh, hitTestOptions);
      setHoveredDock((prev) => (prev === zone ? prev : zone));
    });
  };

  const endMove = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const s = dragStartRef.current;
    if (!s) return;
    dragStartRef.current = null;
    cancelPendingRaf(rafRef);
    releaseCaptureIfHeld(e.currentTarget, e.pointerId);
    const finalRect = cancelled ? s.rect : liveRectRef.current;
    applyLiveRectDom(finalRect);
    onChangeRect(finalRect);
    const { vw, vh } = getViewportSize();
    const zone = hitTestDockZone(e.clientX, e.clientY, vw, vh, hitTestOptions);
    setDragging(false);
    setHoveredDock(null);
    if (!cancelled && zone !== 'float') onDock(zone);
  };

  const startResize = (dir: ResizeDirection) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bringToFront();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeStartRef.current = { dir, clientX: e.clientX, clientY: e.clientY, rect: renderRect };
    liveRectRef.current = renderRect;
    setResizing(true);
  };

  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = resizeStartRef.current;
    if (!s) return;
    const { vw, vh } = getViewportSize();
    liveRectRef.current = resizeFloatRect(s.rect, s.dir, e.clientX - s.clientX, e.clientY - s.clientY, vw, vh, bounds);
    scheduleRaf(rafRef, () => applyLiveRectDom(liveRectRef.current));
  };

  const endResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeStartRef.current) return;
    resizeStartRef.current = null;
    cancelPendingRaf(rafRef);
    applyLiveRectDom(liveRectRef.current);
    onChangeRect(liveRectRef.current);
    setResizing(false);
    releaseCaptureIfHeld(e.currentTarget, e.pointerId);
  };

  const activeRect = dragging || resizing ? liveRectRef.current : renderRect;
  const dockActions = [
    { target: 'sidebar' as const, label: '嵌回主侧栏', Icon: PanelLeftClose, show: allowSidebarDock },
    { target: 'left' as const, label: '停靠到左侧', Icon: PanelLeft, show: true },
    { target: 'right' as const, label: '停靠到右侧', Icon: PanelRight, show: true },
    { target: 'bottom' as const, label: '停靠到底部', Icon: PanelBottom, show: allowBottomDock },
  ];

  return (
    <>
      <DockDropOverlay
        active={dragging}
        hovered={hoveredDock}
        allowBottom={allowBottomDock}
        allowSidebar={allowSidebarDock}
        sidebarDock={sidebarDock}
        sidebarWidth={sidebarWidth}
        railWidth={activeRect.w}
        label={title}
      />
      <section
        ref={panelRef}
        className={`float-panel${dragging ? ' is-dragging' : ''}${resizing ? ' is-resizing' : ''} ${className}`.trim()}
        style={
          {
            '--flt-x': `${activeRect.x}px`,
            '--flt-y': `${activeRect.y}px`,
            '--flt-w': `${activeRect.w}px`,
            '--flt-h': `${activeRect.h}px`,
            '--flt-z': String(zIndex),
          } as CSSProperties
        }
        onPointerDown={bringToFront}
        aria-label={`${title}（自由悬浮窗）`}
      >
        <div
          className="float-panel-bar"
          title="拖拽移动或吸附停靠边缘 · 双击恢复停靠"
          onPointerDown={startMove}
          onPointerMove={onMove}
          onPointerUp={(e) => endMove(e, false)}
          onPointerCancel={(e) => endMove(e, true)}
          onDoubleClick={() => {
            if (defaultDock) onDock(defaultDock);
          }}
        >
          <span className="float-panel-grip" aria-hidden="true">
            <GripHorizontal size={13} strokeWidth={1.75} />
          </span>
          <span className="float-panel-title">{title}</span>
          <div className="float-panel-actions">
            {dockActions
              .filter((a) => a.show)
              .map(({ target, label, Icon }) => (
                <button key={target} type="button" className="icon-btn" title={label} aria-label={label} onClick={() => onDock(target)}>
                  <Icon size={13} strokeWidth={1.75} />
                </button>
              ))}
            <button type="button" className="icon-btn" title="收起面板" aria-label="收起悬浮面板" onClick={onClose}>
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="float-panel-body">{children}</div>

        {RESIZE_DIRS.map((dir) => (
          <div
            key={dir}
            className={`float-resize-${dir}`}
            onPointerDown={startResize(dir)}
            onPointerMove={onResizeMove}
            onPointerUp={endResize}
            onPointerCancel={endResize}
          />
        ))}
      </section>
    </>
  );
}
