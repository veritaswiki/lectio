import { useCallback, useEffect, useRef, useState } from 'react';
import { clamp } from './Formatters.ts';

export interface ResizeHandleProps {
  label: string;
  value: number;
  min: number;
  max: number;
  edge: 'right' | 'left' | 'top';
  step?: number;
  onChange: (next: number) => void;
  onDoubleClick?: () => void;
}

export function ResizeHandle({
  label,
  value,
  min,
  max,
  edge,
  step = 16,
  onChange,
  onDoubleClick,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ pos: number; value: number } | null>(null);
  const pendingValRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const bound = useCallback((v: number) => clamp(Math.round(v), min, max), [min, max]);
  const isVerticalAxis = edge === 'top';

  const flushPending = useCallback(() => {
    rafRef.current = null;
    if (pendingValRef.current !== null) {
      const next = pendingValRef.current;
      pendingValRef.current = null;
      onChange(next);
    }
  }, [onChange]);

  useEffect(() => {
    if (!dragging || typeof document === 'undefined') return;
    document.body.dataset.resizing = isVerticalAxis ? 'row' : 'col';
    return () => {
      delete document.body.dataset.resizing;
    };
  }, [dragging, isVerticalAxis]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const stopDrag = () => {
    start.current = null;
    setDragging(false);
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      flushPending();
    }
  };

  return (
    <div
      className={`resize-handle resize-${edge}${dragging ? ' is-dragging' : ''}`}
      role="separator"
      aria-orientation={isVerticalAxis ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pos: isVerticalAxis ? e.clientY : e.clientX, value };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const currentPos = isVerticalAxis ? e.clientY : e.clientX;
        const sign = edge === 'right' ? 1 : -1;
        const delta = (currentPos - start.current.pos) * sign;
        pendingValRef.current = bound(start.current.value + delta);
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(flushPending);
        }
      }}
      onPointerUp={(e) => {
        stopDrag();
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onPointerCancel={() => {
        stopDrag();
      }}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        if (isVerticalAxis) {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            onChange(bound(value + step));
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(bound(value - step));
          }
        } else {
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(bound(value + (edge === 'right' ? step : -step)));
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(bound(value + (edge === 'right' ? -step : step)));
          }
        }
        if (e.key === 'Home') {
          e.preventDefault();
          onChange(min);
        }
        if (e.key === 'End') {
          e.preventDefault();
          onChange(max);
        }
      }}
    />
  );
}
