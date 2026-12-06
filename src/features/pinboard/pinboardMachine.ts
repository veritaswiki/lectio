/**
 * Lectio Editable Quick-Look Pin — Explicit Finite State Machine
 *
 * @experimental Wave H1 (Lectio × Heptabase Fusion)
 * Feature Flag: `lectio:ff:pinboard` | Default Kill Date: 2026-12-20
 * Modes: `docked` | `detached` | `collapsed_mobile` (zero boolean explosion)
 */

import { clampFloatRect } from '../../ui/dockGeometry.ts';
import {
  createDefaultDetachedRect,
  PINBOARD_FLOAT_BOUNDS,
  PINBOARD_MAX_ITEMS,
  PINBOARD_UNDO_LIMIT,
  pinKeyOf,
  type PinboardAction,
  type PinboardMode,
  type PinboardState,
  type PinboardUndoSnapshot,
  type PinnedCardEntry,
  type PinTarget,
} from './pinboardTypes.ts';

export * from './pinboardTypes.ts';

function deriveDesktopMode(items: readonly PinnedCardEntry[]): 'docked' | 'detached' {
  return items.some((item) => item.detached) ? 'detached' : 'docked';
}

function pushUndo(
  stack: readonly PinboardUndoSnapshot[],
  label: string,
  state: PinboardState,
): PinboardUndoSnapshot[] {
  const snap: PinboardUndoSnapshot = {
    label,
    items: state.items.map((it) => ({ ...it, rect: it.rect ? { ...it.rect } : null })),
    focusedKey: state.focusedKey,
    infoKey: state.infoKey,
  };
  return [...stack.slice(-(PINBOARD_UNDO_LIMIT - 1)), snap];
}

function evictToMax(items: PinnedCardEntry[], focusedKey: string | null): PinnedCardEntry[] {
  const next = [...items];
  while (next.length > PINBOARD_MAX_ITEMS) {
    const evictIdx = next.findIndex((it) => it.key !== focusedKey);
    next.splice(evictIdx >= 0 ? evictIdx : 0, 1);
  }
  return next;
}

export function createInitialPinboardState(
  isMobile: boolean,
  persistedItems: PinnedCardEntry[] = [],
): PinboardState {
  const items = evictToMax(persistedItems, null);
  const focusedKey = items.length > 0 ? items[items.length - 1]!.key : null;
  return {
    mode: isMobile ? 'collapsed_mobile' : deriveDesktopMode(items),
    items,
    focusedKey,
    infoKey: null,
    mobileSheetOpen: false,
    sidebarCollapsed: false,
    undoStack: [],
  };
}

export function pinboardReducer(state: PinboardState, action: PinboardAction): PinboardState {
  switch (action.type) {
    case 'PIN_ITEM': {
      const key = pinKeyOf(action.target);
      const existing = state.items.find((it) => it.key === key);
      if (existing) {
        return {
          ...state,
          items: [...state.items.filter((it) => it.key !== key), existing],
          focusedKey: key,
          sidebarCollapsed: false,
        };
      }
      const entry: PinnedCardEntry = {
        key,
        kind: action.target.kind,
        id: action.target.id,
        pinnedAt: action.now ?? Date.now(),
        detached: false,
        rect: null,
      };
      const items = evictToMax([...state.items, entry], key);
      const mode: PinboardMode =
        state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : deriveDesktopMode(items);
      return {
        ...state,
        mode,
        items,
        focusedKey: key,
        sidebarCollapsed: false,
        undoStack: pushUndo(state.undoStack, '置顶卡片', state),
      };
    }

    case 'PIN_BATCH': {
      if (action.targets.length === 0) return state;
      const now = action.now ?? Date.now();
      const seen = new Set<string>();
      const uniqueTargets: PinTarget[] = [];
      for (const t of action.targets) {
        if (!t.id) continue;
        const k = pinKeyOf(t);
        if (seen.has(k)) continue;
        seen.add(k);
        uniqueTargets.push(t);
      }
      if (uniqueTargets.length === 0) return state;

      const existingMap = new Map(state.items.map((it) => [it.key, it]));
      const kept = state.items.filter((it) => !seen.has(it.key));
      const added: PinnedCardEntry[] = uniqueTargets.map((t, idx) => {
        const k = pinKeyOf(t);
        const prev = existingMap.get(k);
        return prev ?? { key: k, kind: t.kind, id: t.id, pinnedAt: now + idx, detached: false, rect: null };
      });
      const lastKey = added[added.length - 1]!.key;
      const items = evictToMax([...kept, ...added], lastKey);
      const changed =
        items.length !== state.items.length ||
        items.some((it, i) => state.items[i]?.key !== it.key);
      if (!changed && state.focusedKey === lastKey) return state;
      const mode: PinboardMode =
        state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : deriveDesktopMode(items);
      return {
        ...state,
        mode,
        items,
        focusedKey: lastKey,
        sidebarCollapsed: false,
        undoStack: changed ? pushUndo(state.undoStack, `批量置顶 ${added.length} 张`, state) : state.undoStack,
      };
    }

    case 'UNPIN_ITEM': {
      if (!state.items.some((it) => it.key === action.key)) return state;
      const items = state.items.filter((it) => it.key !== action.key);
      const focusedKey =
        state.focusedKey === action.key
          ? (items[items.length - 1]?.key ?? null)
          : state.focusedKey;
      const infoKey = state.infoKey === action.key ? null : state.infoKey;
      const mode: PinboardMode =
        state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : deriveDesktopMode(items);
      return {
        ...state,
        mode,
        items,
        focusedKey,
        infoKey,
        mobileSheetOpen: items.length === 0 ? false : state.mobileSheetOpen,
        undoStack: pushUndo(state.undoStack, '关闭置顶卡', state),
      };
    }

    case 'CLEAR_ALL': {
      if (state.items.length === 0) return state;
      return {
        ...state,
        mode: state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : 'docked',
        items: [],
        focusedKey: null,
        infoKey: null,
        mobileSheetOpen: false,
        undoStack: pushUndo(state.undoStack, `清空 ${state.items.length} 张置顶卡`, state),
      };
    }

    case 'DETACH_ITEM': {
      if (state.mode === 'collapsed_mobile') return state;
      const idx = state.items.findIndex((it) => it.key === action.key);
      if (idx < 0) return state;
      const target = state.items[idx]!;
      if (target.detached && target.rect) return state;
      const rect = target.rect
        ? clampFloatRect(target.rect, action.vw, action.vh, PINBOARD_FLOAT_BOUNDS)
        : createDefaultDetachedRect(idx, action.vw, action.vh);
      const items = state.items.map((it) => (it.key === action.key ? { ...it, detached: true, rect } : it));
      return {
        ...state,
        mode: 'detached',
        items,
        focusedKey: action.key,
        undoStack: pushUndo(state.undoStack, '拆出浮窗', state),
      };
    }

    case 'DOCK_ITEM': {
      const target = state.items.find((it) => it.key === action.key);
      if (!target || !target.detached) return state;
      const items = state.items.map((it) => (it.key === action.key ? { ...it, detached: false } : it));
      const mode: PinboardMode =
        state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : deriveDesktopMode(items);
      return {
        ...state,
        mode,
        items,
        focusedKey: action.key,
        undoStack: pushUndo(state.undoStack, '归队堆叠', state),
      };
    }

    case 'MOVE_DETACHED': {
      const clamped = clampFloatRect(action.rect, action.vw, action.vh, PINBOARD_FLOAT_BOUNDS);
      const items = state.items.map((it) =>
        it.key === action.key ? { ...it, detached: true, rect: clamped } : it,
      );
      return { ...state, items };
    }

    case 'FOCUS_ITEM': {
      if (state.focusedKey === action.key) return state;
      const target = state.items.find((it) => it.key === action.key);
      if (!target) return state;
      return {
        ...state,
        items: [...state.items.filter((it) => it.key !== action.key), target],
        focusedKey: action.key,
      };
    }

    case 'TOGGLE_INFO':
      return { ...state, infoKey: state.infoKey === action.key ? null : action.key };

    case 'CLOSE_INFO':
      return state.infoKey === null ? state : { ...state, infoKey: null };

    case 'SET_VIEWPORT_MOBILE': {
      if (action.isMobile) {
        return state.mode === 'collapsed_mobile'
          ? state
          : { ...state, mode: 'collapsed_mobile', mobileSheetOpen: false };
      }
      if (state.mode !== 'collapsed_mobile') return state;
      return { ...state, mode: deriveDesktopMode(state.items), mobileSheetOpen: false };
    }

    case 'SET_MOBILE_SHEET_OPEN':
      if (state.mode !== 'collapsed_mobile') return state;
      return { ...state, mobileSheetOpen: action.open && state.items.length > 0 };

    case 'TOGGLE_SIDEBAR_COLLAPSE':
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed };

    case 'SET_SIDEBAR_COLLAPSE':
      return { ...state, sidebarCollapsed: action.collapsed };

    case 'UNDO': {
      if (state.undoStack.length === 0) return state;
      const prev = state.undoStack[state.undoStack.length - 1]!;
      const undoStack = state.undoStack.slice(0, -1);
      const mode: PinboardMode =
        state.mode === 'collapsed_mobile' ? 'collapsed_mobile' : deriveDesktopMode(prev.items);
      return {
        ...state,
        mode,
        items: prev.items,
        focusedKey: prev.focusedKey,
        infoKey: prev.infoKey,
        mobileSheetOpen: prev.items.length === 0 ? false : state.mobileSheetOpen,
        undoStack,
      };
    }
  }
}
