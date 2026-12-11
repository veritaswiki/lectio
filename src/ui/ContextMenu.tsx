import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computeContextMenuPosition,
  getNavigableMenuIndices,
  normalizeContextMenuEntries,
  splitShortcutFromLabel,
  stepMenuActiveIndex,
  type ContextMenuEntry,
  type MenuSize,
} from './contextMenuModel.ts';
import { DURATION_MS, usePresence } from './motion.ts';

export type { ContextMenuEntry } from './contextMenuModel.ts';

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  entries: readonly ContextMenuEntry[];
  ariaLabel?: string;
  onClose: () => void;
}

export function ContextMenu({
  open,
  x,
  y,
  entries,
  ariaLabel = '上下文菜单',
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const { mounted, state } = usePresence(open, DURATION_MS.exit);
  const normalizedEntries = useMemo(() => normalizeContextMenuEntries(entries), [entries]);
  const [measuredSize, setMeasuredSize] = useState<MenuSize>({ width: 224, height: 280 });
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const lastSnapRef = useRef<{
    x: number;
    y: number;
    entries: ContextMenuEntry[];
  } | null>(null);

  if (open) {
    lastSnapRef.current = { x, y, entries: normalizedEntries };
  }

  const snap = open ? { x, y, entries: normalizedEntries } : lastSnapRef.current;

  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    const first = getNavigableMenuIndices(normalizedEntries)[0] ?? -1;
    setActiveIndex(first);
  }, [open, x, y, normalizedEntries]);

  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nextW = Math.ceil(rect.width);
      const nextH = Math.ceil(rect.height);
      setMeasuredSize((prev) =>
        Math.abs(prev.width - nextW) > 1 || Math.abs(prev.height - nextH) > 1
          ? { width: nextW, height: nextH }
          : prev,
      );
    }
  }, [open, normalizedEntries, x, y]);

  const invokeEntry = useCallback(
    (entry: ContextMenuEntry | undefined) => {
      if (!entry || entry.kind !== 'item' || entry.disabled) return;
      onClose();
      entry.action();
    },
    [onClose],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    const onWheel = (e: WheelEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    const onViewportChange = () => onClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => {
          const next = stepMenuActiveIndex(normalizedEntries, prev, e.key as 'ArrowDown' | 'ArrowUp' | 'Home' | 'End');
          const el = itemRefs.current.get(next);
          el?.scrollIntoView({ block: 'nearest' });
          return next;
        });
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        const current = normalizedEntries[activeIndex];
        if (current && current.kind === 'item' && !current.disabled) {
          e.preventDefault();
          e.stopPropagation();
          invokeEntry(current);
        }
      }
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', onViewportChange);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('blur', onViewportChange);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [activeIndex, invokeEntry, normalizedEntries, onClose, open]);

  if (!mounted || !snap || snap.entries.length === 0) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const pos = computeContextMenuPosition(snap.x, snap.y, measuredSize, {
    width: vw,
    height: vh,
    padding: 8,
  });

  const menuEl = (
    <div
      ref={menuRef}
      className="ctx-menu"
      data-state={state}
      role="menu"
      aria-label={ariaLabel}
      aria-activedescendant={
        activeIndex >= 0 && snap.entries[activeIndex]?.kind === 'item'
          ? `ctx-item-${snap.entries[activeIndex]!.id}`
          : undefined
      }
      style={
        {
          '--pop-x': `${pos.x}px`,
          '--pop-y': `${pos.y}px`,
          '--ctx-max-h': `${pos.maxHeight}px`,
          transformOrigin: `${pos.originY} ${pos.originX}`,
        } as CSSProperties
      }
      onContextMenu={(e) => e.preventDefault()}
    >
      {snap.entries.map((entry, idx) => {
        if (entry.kind === 'sep') {
          return <div key={entry.id} className="ctx-sep" role="separator" />;
        }
        if (entry.kind === 'group') {
          return (
            <div key={entry.id} className="ctx-group-label" role="presentation">
              {entry.label}
            </div>
          );
        }
        const parsed = entry.shortcut ? { text: entry.label, shortcut: entry.shortcut } : splitShortcutFromLabel(entry.label);
        const isActive = idx === activeIndex;
        return (
          <button
            key={entry.id}
            id={`ctx-item-${entry.id}`}
            ref={(el) => {
              if (el) itemRefs.current.set(idx, el);
              else itemRefs.current.delete(idx);
            }}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={[
              'ctx-item',
              entry.danger ? 'is-danger' : '',
              isActive ? 'is-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onMouseEnter={() => {
              if (!entry.disabled) setActiveIndex(idx);
            }}
            onClick={() => invokeEntry(entry)}
          >
            <span className="ctx-item-label">{parsed.text}</span>
            {parsed.shortcut && <kbd className="ctx-item-kbd mono">{parsed.shortcut}</kbd>}
          </button>
        );
      })}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(menuEl, document.body);
  }
  return menuEl;
}
