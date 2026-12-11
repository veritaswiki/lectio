import {
  GripHorizontal,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  clampFloatRect,
  computeDockPreviewRect,
  hitTestDockZone,
  resizeFloatRect,
  type DockZone,
  type FloatRect,
  type PanelBounds,
  type ResizeDirection,
} from './dockGeometry.ts';
import { DURATION_MS, usePresence } from './motion.ts';

export type DockTarget = DockZone;

// Bounded z-index focus stack strictly inside [70, 78] (below modal scrim 80)
const FLOAT_Z_MIN = 70;
const FLOAT_Z_MAX = 78;

interface FloatZEntry {
  id: number;
  setZ: (z: number) => void;
}

let nextFloatPanelId = 1;
let floatZStack: FloatZEntry[] = [];

function syncFloatZStack(): void {
  const count = floatZStack.length;
  const span = FLOAT_Z_MAX - FLOAT_Z_MIN;
  floatZStack.forEach((entry, index) => {
    const z =
      count <= span + 1
        ? FLOAT_Z_MIN + index
        : FLOAT_Z_MIN + Math.round((index / Math.max(1, count - 1)) * span);
    entry.setZ(Math.min(FLOAT_Z_MAX, Math.max(FLOAT_Z_MIN, z)));
  });
}

function registerFloatPanel(entry: FloatZEntry): void {
  floatZStack = [...floatZStack.filter((item) => item.id !== entry.id), entry];
  syncFloatZStack();
}

function focusFloatPanel(id: number): void {
  const idx = floatZStack.findIndex((item) => item.id === id);
  if (idx < 0 || idx === floatZStack.length - 1) return;
  const next = [...floatZStack];
  const [moved] = next.splice(idx, 1);
  next.push(moved!);
  floatZStack = next;
  syncFloatZStack();
}

function unregisterFloatPanel(id: number): void {
  floatZStack = floatZStack.filter((item) => item.id !== id);
  syncFloatZStack();
}

export interface DockDropOverlayProps {
  active: boolean;
  hovered: DockTarget | null;
  allowBottom?: boolean;
  allowSidebar?: boolean;
  sidebarDock?: 'left' | 'right' | 'float';
  sidebarWidth?: number;
  railWidth?: number;
  bottomHeight?: number;
  label: string;
}

export function DockDropOverlay({
  active,
  hovered,
  allowBottom = false,
  allowSidebar = false,
  sidebarDock = 'left',
  sidebarWidth = 252,
  railWidth = 280,
  bottomHeight = 260,
  label,
}: DockDropOverlayProps) {
  const { mounted, state } = usePresence(active, DURATION_MS.exit);
  if (!mounted) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const ghostRect =
    hovered && hovered !== 'float'
      ? computeDockPreviewRect(hovered, vw, vh, {
          railWidth,
          bottomHeight,
          sidebarDock,
          sidebarWidth,
        })
      : null;

  const hintText =
    hovered === 'left'
      ? `松手停靠到左侧 · ${label}`
      : hovered === 'right'
        ? `松手停靠到右侧 · ${label}`
        : hovered === 'bottom'
          ? `松手停靠到底部 · ${label}`
          : hovered === 'sidebar'
            ? `松手嵌回侧栏 · ${label}`
            : `松手以自由浮窗打开「${label}」· Esc 取消`;

  return (
    <div className="dock-overlay" data-state={state} aria-hidden="true">
      {ghostRect && (
        <div
          className="dock-snap-ghost"
          style={
            {
              '--ghost-x': `${ghostRect.x}px`,
              '--ghost-y': `${ghostRect.y}px`,
              '--ghost-w': `${ghostRect.w}px`,
              '--ghost-h': `${ghostRect.h}px`,
            } as CSSProperties
          }
        />
      )}

      <div className={`dock-zone dock-zone-left${hovered === 'left' ? ' is-hot' : ''}`}>
        <PanelLeft size={15} strokeWidth={1.75} />
        <span>左侧停靠</span>
      </div>

      <div className={`dock-zone dock-zone-right${hovered === 'right' ? ' is-hot' : ''}`}>
        <PanelRight size={15} strokeWidth={1.75} />
        <span>右侧停靠</span>
      </div>

      {allowBottom && (
        <div className={`dock-zone dock-zone-bottom${hovered === 'bottom' ? ' is-hot' : ''}`}>
          <PanelBottom size={15} strokeWidth={1.75} />
          <span>底部停靠</span>
        </div>
      )}

      {allowSidebar && sidebarDock !== 'float' && (
        <div
          className={`dock-zone dock-zone-sidebar${sidebarDock === 'right' ? ' is-right' : ''}${hovered === 'sidebar' ? ' is-hot' : ''}`}
        >
          <PanelLeftClose size={15} strokeWidth={1.75} />
          <span>嵌回侧栏</span>
        </div>
      )}

      <div className={`dock-zone-center${hovered === 'float' ? ' is-hot' : ''}`}>
        <span>{hintText}</span>
      </div>
    </div>
  );
}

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

const RESIZE_HANDLES: ReadonlyArray<{ dir: ResizeDirection; cls: string }> = [
  { dir: 'n', cls: 'float-resize-n' },
  { dir: 's', cls: 'float-resize-s' },
  { dir: 'e', cls: 'float-resize-e' },
  { dir: 'w', cls: 'float-resize-w' },
  { dir: 'ne', cls: 'float-resize-ne' },
  { dir: 'nw', cls: 'float-resize-nw' },
  { dir: 'se', cls: 'float-resize-se' },
  { dir: 'sw', cls: 'float-resize-sw' },
];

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
  const [zIndex, setZIndex] = useState<number>(() =>
    Math.min(FLOAT_Z_MAX, FLOAT_Z_MIN + floatZStack.length),
  );
  const [, setViewportTick] = useState(0);

  const floatIdRef = useRef<number | null>(null);
  if (floatIdRef.current === null) {
    floatIdRef.current = nextFloatPanelId++;
  }
  const panelRef = useRef<HTMLElement | null>(null);
  const liveRectRef = useRef<FloatRect>(rect);
  const rafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragStartRef = useRef<{ clientX: number; clientY: number; rect: FloatRect } | null>(null);
  const resizeStartRef = useRef<{
    dir: ResizeDirection;
    clientX: number;
    clientY: number;
    rect: FloatRect;
  } | null>(null);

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
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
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
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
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

  const clampRect = useCallback(
    (next: FloatRect): FloatRect => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      return clampFloatRect(next, vw, vh, { minWidth, maxWidth, minHeight, maxHeight });
    },
    [maxHeight, maxWidth, minHeight, minWidth],
  );

  const renderRect = typeof window !== 'undefined' ? clampRect(rect) : rect;

  const bringToFront = () => {
    focusFloatPanel(floatIdRef.current!);
  };

  const startMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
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
    const clientX = e.clientX;
    const clientY = e.clientY;
    pendingPointerRef.current = { x: clientX, y: clientY };
    const next = clampRect({ ...s.rect, x: s.rect.x + (clientX - s.clientX), y: s.rect.y + (clientY - s.clientY) });
    liveRectRef.current = next;
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        applyLiveRectDom(liveRectRef.current);
        const pt = pendingPointerRef.current;
        if (!pt) return;
        const zone = hitTestDockZone(pt.x, pt.y, window.innerWidth, window.innerHeight, {
          allowBottom: allowBottomDock,
          allowSidebar: allowSidebarDock,
          sidebarDock,
          sidebarWidth,
        });
        setHoveredDock((prev) => (prev === zone ? prev : zone));
      });
    }
  };

  const endMove = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const s = dragStartRef.current;
    if (!s) return;
    dragStartRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const finalRect = cancelled ? s.rect : liveRectRef.current;
    applyLiveRectDom(finalRect);
    onChangeRect(finalRect);
    const zone = hitTestDockZone(e.clientX, e.clientY, window.innerWidth, window.innerHeight, {
      allowBottom: allowBottomDock,
      allowSidebar: allowSidebarDock,
      sidebarDock,
      sidebarWidth,
    });
    setDragging(false);
    setHoveredDock(null);
    if (!cancelled && zone !== 'float') {
      onDock(zone);
    }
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
    const dx = e.clientX - s.clientX;
    const dy = e.clientY - s.clientY;
    liveRectRef.current = resizeFloatRect(
      s.rect,
      s.dir,
      dx,
      dy,
      window.innerWidth,
      window.innerHeight,
      bounds,
    );
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        applyLiveRectDom(liveRectRef.current);
      });
    }
  };

  const endResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeStartRef.current) return;
    resizeStartRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    applyLiveRectDom(liveRectRef.current);
    onChangeRect(liveRectRef.current);
    setResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const activeRect = dragging || resizing ? liveRectRef.current : renderRect;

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
            contain: 'layout style',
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
            {allowSidebarDock && (
              <button
                type="button"
                className="icon-btn"
                title="嵌回主侧栏"
                aria-label="嵌回主侧栏"
                onClick={() => onDock('sidebar')}
              >
                <PanelLeftClose size={13} strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              title="停靠到左侧"
              aria-label="停靠到左侧"
              onClick={() => onDock('left')}
            >
              <PanelLeft size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="停靠到右侧"
              aria-label="停靠到右侧"
              onClick={() => onDock('right')}
            >
              <PanelRight size={13} strokeWidth={1.75} />
            </button>
            {allowBottomDock && (
              <button
                type="button"
                className="icon-btn"
                title="停靠到底部"
                aria-label="停靠到底部"
                onClick={() => onDock('bottom')}
              >
                <PanelBottom size={13} strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              title="收起面板"
              aria-label="收起悬浮面板"
              onClick={onClose}
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="float-panel-body">{children}</div>

        {RESIZE_HANDLES.map(({ dir, cls }) => (
          <div
            key={dir}
            className={cls}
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

export { hitTestDockZone } from './dockGeometry.ts';
