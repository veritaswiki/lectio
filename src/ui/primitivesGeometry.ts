import { clamp } from './Formatters.ts';

export type PopoverSide = 'top' | 'bottom' | 'left' | 'right';
export type PopoverAlign = 'start' | 'center' | 'end';

export interface RectBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface PopoverPositionResult {
  x: number;
  y: number;
  origin: string;
}

export function resolveRovingIndex(
  key: string,
  currentIndex: number,
  length: number,
  includeVertical = false,
): number {
  if (length < 2) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowRight' || (includeVertical && key === 'ArrowDown')) {
    return currentIndex < 0 || currentIndex >= length ? 0 : (currentIndex + 1) % length;
  }
  if (key === 'ArrowLeft' || (includeVertical && key === 'ArrowUp')) {
    return currentIndex < 0 || currentIndex >= length
      ? length - 1
      : (currentIndex - 1 + length) % length;
  }
  return -1;
}

export function shouldShowTabBadge(badge: unknown): boolean {
  if (badge === undefined || badge === null || typeof badge === 'boolean') return false;
  if (typeof badge === 'number') return Number.isFinite(badge) && badge > 0;
  const text = String(badge).trim();
  return text.length > 0 && text !== '0';
}

export function computePopoverPosition(
  trigger: RectBox,
  content: { width: number; height: number },
  viewport: { width: number; height: number },
  opts: { side: PopoverSide; align: PopoverAlign; sideOffset: number; pad?: number },
): PopoverPositionResult {
  const pad = opts.pad ?? 10;
  const { side, align, sideOffset } = opts;
  const horizontal = side === 'left' || side === 'right';
  let x = trigger.left;
  let y = trigger.top;
  let originX = 'center';
  let originY = 'top';

  if (horizontal) {
    if (align === 'center') y = trigger.top + (trigger.height - content.height) / 2;
    else if (align === 'end') y = trigger.bottom - content.height;
    originY = align === 'end' ? 'bottom' : align === 'start' ? 'top' : 'center';
    const leftPos = trigger.left - content.width - sideOffset;
    const rightPos = trigger.right + sideOffset;
    const useLeft =
      side === 'left'
        ? leftPos >= pad || rightPos + content.width > viewport.width - pad
        : rightPos + content.width > viewport.width - pad && leftPos >= pad;
    x = useLeft ? leftPos : rightPos;
    originX = useLeft ? 'right' : 'left';
  } else {
    if (align === 'center') x = trigger.left + (trigger.width - content.width) / 2;
    else if (align === 'end') x = trigger.right - content.width;
    originX = align === 'end' ? 'right' : align === 'start' ? 'left' : 'center';
    const topPos = trigger.top - content.height - sideOffset;
    const bottomPos = trigger.bottom + sideOffset;
    const useTop =
      side === 'top'
        ? topPos >= pad || bottomPos + content.height > viewport.height - pad
        : bottomPos + content.height > viewport.height - pad && topPos >= pad;
    y = useTop ? topPos : bottomPos;
    originY = useTop ? 'bottom' : 'top';
  }

  return {
    x: clamp(Math.round(x), pad, Math.max(pad, viewport.width - content.width - pad)),
    y: clamp(Math.round(y), pad, Math.max(pad, viewport.height - content.height - pad)),
    origin: `${originY} ${originX}`,
  };
}
