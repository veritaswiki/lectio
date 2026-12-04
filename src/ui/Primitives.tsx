import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { clamp } from './Formatters.ts';
import { DURATION_MS, SPRING, usePresence, useSpringIndicator } from './motion.ts';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface UiSegmentedControlProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  'aria-label'?: string;
  className?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
}

export function UiSegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  'aria-label': ariaLabel,
  className,
  size = 'md',
  fullWidth = false,
}: UiSegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);

  useSpringIndicator(groupRef, indicatorRef, '[data-checked="true"]', value, {
    spec: SPRING.pill,
    axis: 'xy',
  });

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const enabled = options.filter((o) => !o.disabled);
    if (enabled.length < 2) return;
    const idx = enabled.findIndex((o) => o.value === value);
    let nextIdx = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1 + enabled.length) % enabled.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + enabled.length) % enabled.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = enabled.length - 1;
    }
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = enabled[nextIdx]!;
      onValueChange(target.value);
      const btns = groupRef.current?.querySelectorAll<HTMLButtonElement>('.ui-seg-item:not(:disabled)');
      btns?.[nextIdx]?.focus();
    }
  };

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={`ui-seg${size === 'sm' ? ' is-sm' : ''}${fullWidth ? ' is-full' : ''}${className ? ` ${className}` : ''}`}
    >
      <span ref={indicatorRef} className="ui-seg-indicator" aria-hidden="true" />
      {options.map((opt) => {
        const checked = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={checked}
            data-checked={checked ? 'true' : undefined}
            tabIndex={checked ? 0 : -1}
            disabled={opt.disabled}
            title={opt.title}
            className="ui-seg-item"
            onClick={() => {
              if (!opt.disabled && opt.value !== value) onValueChange(opt.value);
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface UiTabItem<T extends string> {
  value: T;
  label: ReactNode;
  badge?: ReactNode;
  title?: string;
  draggable?: boolean;
  onDragStart?: React.DragEventHandler<HTMLButtonElement>;
  onDragOver?: React.DragEventHandler<HTMLButtonElement>;
  onDrop?: React.DragEventHandler<HTMLButtonElement>;
  onDragEnd?: React.DragEventHandler<HTMLButtonElement>;
}

export interface UiTabsBarProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  items: ReadonlyArray<UiTabItem<T>>;
  'aria-label'?: string;
  className?: string;
  variant?: 'underline' | 'rail';
  children?: ReactNode;
}

export function UiTabsBar<T extends string>({
  value,
  onValueChange,
  items,
  'aria-label': ariaLabel,
  className,
  variant = 'underline',
  children,
}: UiTabsBarProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);

  useSpringIndicator(listRef, indicatorRef, '[data-selected="true"]', value, {
    spec: SPRING.pill,
    axis: 'x',
  });

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (items.length < 2) return;
    const idx = items.findIndex((i) => i.value === value);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1 + items.length) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onValueChange(items[nextIdx]!.value);
      const btns = listRef.current?.querySelectorAll<HTMLButtonElement>('.ui-tabs-tab');
      btns?.[nextIdx]?.focus();
    }
  };

  return (
    <div className={`ui-tabs ui-tabs-${variant}${className ? ` ${className}` : ''}`}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className="ui-tabs-list"
      >
        {items.map((item) => {
          const selected = item.value === value;
          const showBadge =
            item.badge !== undefined &&
            item.badge !== null &&
            (typeof item.badge === 'number' ? item.badge > 0 : String(item.badge) !== '0' && String(item.badge).length > 0);
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={selected}
              data-selected={selected ? 'true' : undefined}
              tabIndex={selected ? 0 : -1}
              title={item.title}
              draggable={item.draggable}
              onDragStart={item.onDragStart}
              onDragOver={item.onDragOver}
              onDrop={item.onDrop}
              onDragEnd={item.onDragEnd}
              className="ui-tabs-tab"
              onClick={() => {
                if (item.value !== value) onValueChange(item.value);
              }}
            >
              <span className="ui-tabs-label">{item.label}</span>
              {showBadge && <span className="ui-tabs-count num">{item.badge}</span>}
            </button>
          );
        })}
        <span ref={indicatorRef} className="ui-tabs-indicator" aria-hidden="true" />
      </div>
      {children}
    </div>
  );
}

export interface UiSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  'aria-label'?: string;
  disabled?: boolean;
  className?: string;
}

export function UiSwitch({
  checked,
  onCheckedChange,
  'aria-label': ariaLabel,
  disabled,
  className,
}: UiSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-checked={checked ? 'true' : undefined}
      aria-label={ariaLabel}
      disabled={disabled}
      className={`ui-switch${className ? ` ${className}` : ''}`}
      onClick={() => {
        if (!disabled) onCheckedChange(!checked);
      }}
    >
      <span className="ui-switch-thumb" aria-hidden="true" />
    </button>
  );
}

/* ── Zero-Dependency Accessible Popover with Viewport Clamping & Presence ── */

interface PopoverContextValue {
  open: boolean;
  setOpen: (next: boolean) => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  titleId: string;
  hasTitle: boolean;
  registerTitle: () => () => void;
}

const PopoverCtx = createContext<PopoverContextValue | null>(null);

export interface UiPopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function UiPopover({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  children,
}: UiPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [titleCount, setTitleCount] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();

  const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  const registerTitle = useCallback(() => {
    setTitleCount((c) => c + 1);
    return () => setTitleCount((c) => Math.max(0, c - 1));
  }, []);

  return (
    <PopoverCtx.Provider
      value={{ open, setOpen, triggerRef, titleId, hasTitle: titleCount > 0, registerTitle }}
    >
      {children}
    </PopoverCtx.Provider>
  );
}

export function UiPopoverTrigger({
  onClick,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  const ctx = useContext(PopoverCtx);
  return (
    <button
      ref={ctx?.triggerRef}
      type="button"
      aria-expanded={ctx?.open ?? false}
      aria-haspopup="dialog"
      data-open={ctx?.open ? 'true' : undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) ctx?.setOpen(!ctx.open);
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface UiPopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
}

export function UiPopoverContent({
  side = 'bottom',
  align = 'center',
  sideOffset = 6,
  className = '',
  style,
  children,
  ...rest
}: UiPopoverContentProps) {
  const ctx = useContext(PopoverCtx);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const { mounted, state } = usePresence(Boolean(ctx?.open), DURATION_MS.exit);
  const [pos, setPos] = useState<{ x: number; y: number; origin: string }>({
    x: 12,
    y: 56,
    origin: 'top center',
  });

  const updatePos = useCallback(() => {
    const trigger = ctx?.triggerRef.current;
    const content = contentRef.current;
    if (!trigger || !content) return;
    const tRect = trigger.getBoundingClientRect();
    const cRect = content.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 10;

    let x = tRect.left;
    if (align === 'center') x = tRect.left + tRect.width / 2 - cRect.width / 2;
    else if (align === 'end') x = tRect.right - cRect.width;

    let y = tRect.bottom + sideOffset;
    let originY = 'top';
    if (side === 'top' || (side === 'bottom' && y + cRect.height > vh - pad && tRect.top - cRect.height - sideOffset >= pad)) {
      y = tRect.top - cRect.height - sideOffset;
      originY = 'bottom';
    }

    const clampedX = clamp(Math.round(x), pad, Math.max(pad, vw - cRect.width - pad));
    const clampedY = clamp(Math.round(y), pad, Math.max(pad, vh - cRect.height - pad));
    const originX = align === 'end' ? 'right' : align === 'start' ? 'left' : 'center';
    setPos({ x: clampedX, y: clampedY, origin: `${originY} ${originX}` });
  }, [align, ctx?.triggerRef, side, sideOffset]);

  useLayoutEffect(() => {
    if (!mounted) return;
    updatePos();
    const onResize = () => updatePos();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
    };
  }, [mounted, updatePos]);

  useEffect(() => {
    if (!ctx?.open) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        ctx.setOpen(false);
        ctx.triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (contentRef.current?.contains(target) || ctx.triggerRef.current?.contains(target)) return;
      ctx.setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [ctx]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={contentRef}
      className="ui-popover-pos"
      style={
        {
          position: 'fixed',
          top: 0,
          left: 0,
          zIndex: 'var(--z-popover, 96)',
          transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
        } as CSSProperties
      }
    >
      <div
        role="dialog"
        aria-labelledby={ctx?.hasTitle ? ctx.titleId : undefined}
        data-state={state}
        className={`ui-popover-surface ${className}`.trim()}
        style={{
          transformOrigin: pos.origin,
          ...style,
        }}
        {...rest}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function UiPopoverTitle({
  className = '',
  children,
  ...rest
}: HTMLAttributes<HTMLHeadingElement>) {
  const ctx = useContext(PopoverCtx);
  const registerTitle = ctx?.registerTitle;
  useEffect(() => {
    if (!registerTitle) return;
    return registerTitle();
  }, [registerTitle]);
  return (
    <h3 id={ctx?.titleId} className={className} {...rest}>
      {children}
    </h3>
  );
}
