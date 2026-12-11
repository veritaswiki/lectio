import { useCallback, useEffect, useState } from 'react';
import {
  readStorageJson,
  readStorageString,
  STORAGE_KEYS,
  writeStorageJson,
} from '../lib/storage.ts';
import type { FloatRect } from '../ui/dockGeometry.ts';
import { clamp } from '../ui/Formatters.ts';
import type { MarginTab } from './workspaceTypes.ts';

export type { FloatRect };

export type MarginDock = 'right' | 'left' | 'bottom' | 'float';
export type LayoutDensity = 'compact' | 'comfortable' | 'relaxed';
export type SurfaceRadius = 'swiss' | 'soft';
export type LayoutPresetId = 'standard' | 'focus' | 'language' | 'research' | 'floating' | 'mirrored';

export interface LayoutConfig {
  marginDock: MarginDock;
  marginOpen: boolean;
  marginWidth: number;
  marginHeight: number;
  marginFloatRect: FloatRect;
  marginTabOrder: MarginTab[];
  proseMeasureCh: number;
  density: LayoutDensity;
  surfaceRadius: SurfaceRadius;
  subtleScrollbars: boolean;
  showDocTabs: boolean;
  sidebarOpen: boolean;
  sidebarPinned: boolean;
  sidebarWidth: number;
}

const ALL_MARGIN_TABS: readonly MarginTab[] = ['extracts', 'vocab', 'note', 'outline'];

export const PROSE_MEASURE_MIN = 44;
export const PROSE_MEASURE_MAX = 180;
export const PROSE_MEASURE_DEFAULT = 68;
export const SIDEBAR_WIDTH_MIN = 220;
export const SIDEBAR_WIDTH_MAX = 420;
export const SIDEBAR_WIDTH_DEFAULT = 288;

export function resolveActiveLayoutPreset(
  layout: Pick<LayoutConfig, 'marginOpen' | 'marginDock' | 'marginTabOrder'>,
): LayoutPresetId | null {
  if (!layout.marginOpen) return 'focus';
  if (layout.marginDock === 'bottom') return 'research';
  if (layout.marginDock === 'float') return 'floating';
  if (layout.marginDock === 'left') return 'mirrored';
  if (layout.marginDock === 'right') {
    return layout.marginTabOrder[0] === 'vocab' ? 'language' : 'standard';
  }
  return null;
}

export function createDefaultLayout(): LayoutConfig {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  return {
    marginDock: 'right',
    marginOpen: false,
    marginWidth: 348,
    marginHeight: 280,
    marginFloatRect: {
      x: Math.max(24, vw - 404),
      y: 64,
      w: 380,
      h: Math.min(620, Math.max(380, vh - 108)),
    },
    marginTabOrder: ['extracts', 'vocab', 'note', 'outline'],
    proseMeasureCh: PROSE_MEASURE_DEFAULT,
    density: 'comfortable',
    surfaceRadius: 'swiss',
    subtleScrollbars: true,
    showDocTabs: false,
    sidebarOpen: false,
    sidebarPinned: false,
    sidebarWidth: SIDEBAR_WIDTH_DEFAULT,
  };
}

function sanitizeOrder<T extends string>(raw: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(raw)) return [...allowed];
  const seen = new Set<T>();
  const out: T[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && (allowed as readonly string[]).includes(item) && !seen.has(item as T)) {
      seen.add(item as T);
      out.push(item as T);
    }
  }
  for (const item of allowed) {
    if (!seen.has(item)) out.push(item);
  }
  return out;
}

function sanitizeRect(raw: unknown, fallback: FloatRect, minW: number, maxW: number, minH: number, maxH: number): FloatRect {
  if (!raw || typeof raw !== 'object') return fallback;
  const rec = raw as Record<string, unknown>;
  const w = Number.isFinite(Number(rec.w)) ? clamp(Math.round(Number(rec.w)), minW, maxW) : fallback.w;
  const h = Number.isFinite(Number(rec.h)) ? clamp(Math.round(Number(rec.h)), minH, maxH) : fallback.h;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const x = Number.isFinite(Number(rec.x)) ? clamp(Math.round(Number(rec.x)), 8, Math.max(8, vw - Math.min(w, 260))) : fallback.x;
  const y = Number.isFinite(Number(rec.y)) ? clamp(Math.round(Number(rec.y)), 8, Math.max(8, vh - 120)) : fallback.y;
  return { x, y, w, h };
}

function loadInitialLayout(): LayoutConfig {
  const base = createDefaultLayout();
  const narrow = typeof window !== 'undefined' && window.innerWidth <= 1080;
  const parsed = readStorageJson<Record<string, unknown>>(STORAGE_KEYS.layout);
  if (parsed && typeof parsed === 'object') {
    const marginDock: MarginDock =
      parsed.marginDock === 'left' || parsed.marginDock === 'bottom' || parsed.marginDock === 'float'
        ? parsed.marginDock
        : 'right';
    const density: LayoutDensity =
      parsed.density === 'compact' || parsed.density === 'relaxed' ? parsed.density : 'comfortable';
    const surfaceRadius: SurfaceRadius = parsed.surfaceRadius === 'soft' ? 'soft' : 'swiss';

      const sidebarOpen = narrow
        ? false
        : typeof parsed.sidebarOpen === 'boolean'
          ? parsed.sidebarOpen
          : base.sidebarOpen;
      const sidebarPinned =
        narrow || !sidebarOpen
          ? false
          : typeof parsed.sidebarPinned === 'boolean'
            ? parsed.sidebarPinned
            : base.sidebarPinned;

      return {
        marginDock,
        marginOpen: narrow ? false : typeof parsed.marginOpen === 'boolean' ? parsed.marginOpen : base.marginOpen,
        marginWidth: Number.isFinite(Number(parsed.marginWidth))
          ? clamp(Math.round(Number(parsed.marginWidth)), 280, 560)
          : base.marginWidth,
        marginHeight: Number.isFinite(Number(parsed.marginHeight))
          ? clamp(Math.round(Number(parsed.marginHeight)), 180, 480)
          : base.marginHeight,
        marginFloatRect: sanitizeRect(parsed.marginFloatRect, base.marginFloatRect, 300, 640, 280, 860),
        marginTabOrder: sanitizeOrder(parsed.marginTabOrder, ALL_MARGIN_TABS),
        proseMeasureCh: (() => {
          const parsedMeasure = Number(parsed.proseMeasureCh);
          if (!Number.isFinite(parsedMeasure)) return base.proseMeasureCh;
          const ver = Number(parsed.measureVersion) || 0;
          const resolved = ver < 3 && Math.round(parsedMeasure) === 92 ? PROSE_MEASURE_DEFAULT : parsedMeasure;
          return clamp(Math.round(resolved), PROSE_MEASURE_MIN, PROSE_MEASURE_MAX);
        })(),
        density,
        surfaceRadius,
        subtleScrollbars: typeof parsed.subtleScrollbars === 'boolean' ? parsed.subtleScrollbars : base.subtleScrollbars,
        showDocTabs: typeof parsed.showDocTabs === 'boolean' ? parsed.showDocTabs : base.showDocTabs,
        sidebarOpen,
        sidebarPinned,
        sidebarWidth: Number.isFinite(Number(parsed.sidebarWidth))
          ? clamp(Math.round(Number(parsed.sidebarWidth)), SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX)
          : base.sidebarWidth,
      };
  }

  const legMarginOpen = readStorageString(STORAGE_KEYS.legacyMarginOpen);
  const legMarginW = readStorageString(STORAGE_KEYS.legacyMarginW);
  return {
    ...base,
    marginOpen: narrow
      ? false
      : legMarginOpen === '0'
        ? false
        : legMarginOpen === '1'
          ? true
          : base.marginOpen,
    marginWidth:
      legMarginW && Number.isFinite(Number(legMarginW))
        ? clamp(Math.round(Number(legMarginW)), 280, 560)
        : base.marginWidth,
  };
}

function reorderArray<T>(list: readonly T[], from: T, to: T): T[] {
  const fromIdx = list.indexOf(from);
  const toIdx = list.indexOf(to);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return [...list];
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved!);
  return next;
}

export function useLayoutConfig() {
  const [layout, setLayout] = useState<LayoutConfig>(loadInitialLayout);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1080px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setLayout((prev) =>
          prev.marginOpen || prev.sidebarPinned || prev.sidebarOpen
            ? { ...prev, marginOpen: false, sidebarPinned: false, sidebarOpen: false }
            : prev,
        );
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--measure', `${layout.proseMeasureCh}ch`);
    root.style.setProperty('--sidebar-w', `${layout.sidebarWidth}px`);
    root.dataset.density = layout.density;
    root.dataset.radius = layout.surfaceRadius;
    root.dataset.scrollbars = layout.subtleScrollbars ? 'subtle' : 'standard';

    const timer = window.setTimeout(() => {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1080;
      const toSave: LayoutConfig & { measureVersion: number } = {
        ...layout,
        marginOpen: isNarrow ? loadSavedBoolField('marginOpen', layout.marginOpen) : layout.marginOpen,
        sidebarOpen: isNarrow ? loadSavedBoolField('sidebarOpen', layout.sidebarOpen) : layout.sidebarOpen,
        sidebarPinned: isNarrow
          ? loadSavedBoolField('sidebarPinned', layout.sidebarPinned)
          : layout.sidebarPinned,
        measureVersion: 3,
      };
      writeStorageJson(STORAGE_KEYS.layout, toSave);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [layout]);

  const updateLayout = useCallback((patch: Partial<LayoutConfig>) => {
    setLayout((prev) => {
      const next = { ...prev, ...patch };
      if (patch.sidebarOpen === false && patch.sidebarPinned === undefined) {
        next.sidebarPinned = false;
      }
      if (patch.proseMeasureCh !== undefined && Number.isFinite(Number(patch.proseMeasureCh))) {
        next.proseMeasureCh = clamp(
          Math.round(Number(patch.proseMeasureCh)),
          PROSE_MEASURE_MIN,
          PROSE_MEASURE_MAX,
        );
      }
      if (patch.sidebarWidth !== undefined && Number.isFinite(Number(patch.sidebarWidth))) {
        next.sidebarWidth = clamp(
          Math.round(Number(patch.sidebarWidth)),
          SIDEBAR_WIDTH_MIN,
          SIDEBAR_WIDTH_MAX,
        );
      }
      return next;
    });
  }, []);

  const reorderMarginTabs = useCallback((from: MarginTab, to: MarginTab) => {
    setLayout((prev) => ({
      ...prev,
      marginTabOrder: reorderArray(prev.marginTabOrder, from, to),
    }));
  }, []);

  const applyPreset = useCallback((preset: LayoutPresetId) => {
    const defaults = createDefaultLayout();
    if (preset === 'standard') {
      setLayout({ ...defaults, marginOpen: true, proseMeasureCh: PROSE_MEASURE_DEFAULT });
    } else if (preset === 'focus') {
      setLayout((prev) => ({
        ...prev,
        marginDock: 'right',
        marginOpen: false,
        sidebarOpen: false,
        sidebarPinned: false,
        proseMeasureCh: 72,
        density: 'relaxed',
      }));
    } else if (preset === 'language') {
      setLayout((prev) => ({
        ...prev,
        marginDock: 'right',
        marginOpen: true,
        marginWidth: 368,
        marginTabOrder: ['vocab', 'extracts', 'note', 'outline'],
        proseMeasureCh: 66,
        density: 'comfortable',
      }));
    } else if (preset === 'research') {
      setLayout((prev) => ({
        ...prev,
        marginDock: 'bottom',
        marginOpen: true,
        marginHeight: 280,
        proseMeasureCh: 74,
        density: 'comfortable',
      }));
    } else if (preset === 'floating') {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      setLayout((prev) => ({
        ...prev,
        marginDock: 'float',
        marginOpen: true,
        marginFloatRect: {
          x: Math.max(24, vw - 404),
          y: 64,
          w: 380,
          h: Math.min(580, Math.max(360, vh - 120)),
        },
        proseMeasureCh: PROSE_MEASURE_DEFAULT,
      }));
    } else if (preset === 'mirrored') {
      setLayout((prev) => ({
        ...prev,
        marginDock: 'left',
        marginOpen: true,
        proseMeasureCh: 66,
      }));
    }
  }, []);

  const resetLayout = useCallback(() => {
    setLayout(createDefaultLayout());
  }, []);

  return {
    layout,
    updateLayout,
    reorderMarginTabs,
    applyPreset,
    resetLayout,
  };
}

function loadSavedBoolField(field: 'marginOpen' | 'sidebarOpen' | 'sidebarPinned', fallback: boolean): boolean {
  const parsed = readStorageJson<Record<string, unknown>>(STORAGE_KEYS.layout);
  if (!parsed || typeof parsed !== 'object') return fallback;
  return typeof parsed[field] === 'boolean' ? (parsed[field] as boolean) : fallback;
}
