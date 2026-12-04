import { createElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

export interface SpringSpec {
  stiffness: number;
  damping: number;
  mass: number;
}

/**
 * Unified Apple Fluid Interfaces Spring Presets
 * - pill: snappy sliding indicator (Dock, SegmentedControl, Tabs) — zero wobble
 * - sheet: grounded drawers & panels — interruptible mid-flight
 * - micro: icon swaps & tactile micro-confirmations
 */
export const SPRING = {
  pill: { stiffness: 520, damping: 38, mass: 0.9 },
  sheet: { stiffness: 420, damping: 36, mass: 0.95 },
  micro: { stiffness: 600, damping: 32, mass: 0.7 },
} as const satisfies Record<string, SpringSpec>;

export const DURATION_MS = {
  instant: 90,
  fast: 140,
  base: 190,
  exit: 120,
  emphasis: 260,
} as const;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

/**
 * Presence hook for enter + exit transitions without heavy animation libraries.
 * Keeps content mounted for `exitMs` while `data-state="closing"` plays its GPU exit curve.
 */
export function usePresence(
  open: boolean,
  exitMs: number = DURATION_MS.exit,
): { mounted: boolean; state: 'open' | 'closing' } {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    if (prefersReducedMotion() || exitMs <= 0) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, mounted, exitMs]);

  return {
    mounted: open || mounted,
    state: open ? 'open' : 'closing',
  };
}

interface IndicatorGeom {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SpringAxis {
  pos: number;
  vel: number;
  target: number;
}

function stepSpring(axis: SpringAxis, dt: number, spec: SpringSpec): boolean {
  const disp = axis.pos - axis.target;
  const force = -spec.stiffness * disp - spec.damping * axis.vel;
  const acc = force / spec.mass;
  axis.vel += acc * dt;
  axis.pos += axis.vel * dt;
  const settled = Math.abs(axis.pos - axis.target) < 0.25 && Math.abs(axis.vel) < 0.5;
  if (settled) {
    axis.pos = axis.target;
    axis.vel = 0;
  }
  return settled;
}

/**
 * Interruptible spring indicator with velocity-preserving mid-flight retargeting.
 * - axis='x' (tab underlines): pure compositor translate3d + scaleX
 * - axis='xy' (rounded pills): GPU translate3d positioning + exact width/height for razor-sharp border-radius
 */
export function useSpringIndicator(
  containerRef: RefObject<HTMLElement | null>,
  indicatorRef: RefObject<HTMLElement | null>,
  activeSelector: string,
  activeKey: string | number | null,
  options?: {
    spec?: SpringSpec;
    axis?: 'x' | 'xy';
  },
): void {
  const spec = options?.spec ?? SPRING.pill;
  const axisMode = options?.axis ?? 'x';

  const stateRef = useRef<{
    initialized: boolean;
    rafId: number | null;
    lastTime: number;
    lastW: number;
    lastH: number;
    x: SpringAxis;
    y: SpringAxis;
    w: SpringAxis;
    h: SpringAxis;
  }>({
    initialized: false,
    rafId: null,
    lastTime: 0,
    lastW: -1,
    lastH: -1,
    x: { pos: 0, vel: 0, target: 0 },
    y: { pos: 0, vel: 0, target: 0 },
    w: { pos: 0, vel: 0, target: 0 },
    h: { pos: 0, vel: 0, target: 0 },
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const indicator = indicatorRef.current;
    if (!container || !indicator) return;

    const applyStyle = (g: IndicatorGeom) => {
      if (g.w <= 0.5) {
        indicator.style.opacity = '0';
        return;
      }
      indicator.style.opacity = '1';
      if (axisMode === 'xy') {
        const st = stateRef.current;
        if (Math.abs(g.w - st.lastW) > 0.4) {
          indicator.style.width = `${g.w.toFixed(1)}px`;
          st.lastW = g.w;
        }
        if (Math.abs(g.h - st.lastH) > 0.4) {
          indicator.style.height = `${g.h.toFixed(1)}px`;
          st.lastH = g.h;
        }
        indicator.style.transform = `translate3d(${g.x.toFixed(2)}px, ${g.y.toFixed(2)}px, 0)`;
      } else {
        indicator.style.transform = `translate3d(${g.x.toFixed(2)}px, 0, 0) scaleX(${(g.w / 100).toFixed(4)})`;
      }
    };

    const measure = (): IndicatorGeom | null => {
      const activeEl = container.querySelector<HTMLElement>(activeSelector);
      if (!activeEl) return null;
      const cRect = container.getBoundingClientRect();
      const aRect = activeEl.getBoundingClientRect();
      if (aRect.width <= 0 || aRect.height <= 0) return null;
      return {
        x: aRect.left - cRect.left + container.scrollLeft,
        y: aRect.top - cRect.top + container.scrollTop,
        w: aRect.width,
        h: aRect.height,
      };
    };

    const syncTarget = (instant: boolean) => {
      const target = measure();
      const st = stateRef.current;
      if (!target) {
        indicator.style.opacity = '0';
        return;
      }

      if (instant || !st.initialized || prefersReducedMotion()) {
        if (st.rafId !== null) {
          cancelAnimationFrame(st.rafId);
          st.rafId = null;
        }
        st.x = { pos: target.x, vel: 0, target: target.x };
        st.y = { pos: target.y, vel: 0, target: target.y };
        st.w = { pos: target.w, vel: 0, target: target.w };
        st.h = { pos: target.h, vel: 0, target: target.h };
        st.initialized = true;
        applyStyle(target);
        return;
      }

      // Preserve live velocity & presentation position for Apple-grade mid-flight interruption
      st.x.target = target.x;
      st.y.target = target.y;
      st.w.target = target.w;
      st.h.target = target.h;

      if (st.rafId !== null) return;
      st.lastTime = performance.now();

      const tick = (now: number) => {
        const dt = Math.min(0.032, Math.max(0.001, (now - st.lastTime) / 1000));
        st.lastTime = now;

        const sx = stepSpring(st.x, dt, spec);
        const sw = stepSpring(st.w, dt, spec);
        const sy = axisMode === 'xy' ? stepSpring(st.y, dt, spec) : true;
        const sh = axisMode === 'xy' ? stepSpring(st.h, dt, spec) : true;

        applyStyle({
          x: st.x.pos,
          y: st.y.pos,
          w: Math.max(1, st.w.pos),
          h: Math.max(1, st.h.pos),
        });

        if (sx && sw && sy && sh) {
          st.rafId = null;
        } else {
          st.rafId = requestAnimationFrame(tick);
        }
      };

      st.rafId = requestAnimationFrame(tick);
    };

    syncTarget(!stateRef.current.initialized);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncTarget(true));
      ro.observe(container);
    }

    return () => {
      ro?.disconnect();
      if (stateRef.current.rafId !== null) {
        cancelAnimationFrame(stateRef.current.rafId);
        stateRef.current.rafId = null;
      }
    };
  }, [activeKey, activeSelector, axisMode, containerRef, indicatorRef, spec]);
}

/**
 * Crisp micro-animated icon swap (Sun/Moon, Copy/Check, Play/Pause).
 * Pure GPU transform + opacity via CSS keyframe, zero layout shift.
 */
export function AnimatedIconSwap({
  iconKey,
  children,
  className = '',
}: {
  iconKey: string;
  children: ReactNode;
  className?: string;
}) {
  return createElement(
    'span',
    {
      key: iconKey,
      className: `ui-icon-swap${className ? ` ${className}` : ''}`,
    },
    children,
  );
}

/**
 * Restrained Apple-grade emerald checkmark with smooth stroke-draw on review completion.
 */
export function CompletionCheckmark({ size = 34 }: { size?: number }) {
  return createElement(
    'span',
    { className: 'ui-complete-check', 'aria-hidden': true },
    createElement(
      'svg',
      { width: size, height: size, viewBox: '0 0 36 36', fill: 'none' },
      createElement('circle', {
        className: 'ui-complete-ring',
        cx: 18,
        cy: 18,
        r: 15.5,
        strokeWidth: 1.75,
      }),
      createElement('path', {
        className: 'ui-complete-tick',
        d: 'M11.5 18.5L16 23L25 13.5',
        strokeWidth: 2.1,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
    ),
  );
}
