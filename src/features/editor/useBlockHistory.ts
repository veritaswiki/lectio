import { useCallback, useRef, useState } from 'react';

export interface HistoryState {
  past: string[];
  present: string;
  future: string[];
}

const DEFAULT_LIMIT = 80;

export function createHistory(initial: string): HistoryState {
  return { past: [], present: initial, future: [] };
}

export function pushHistory(
  state: HistoryState,
  next: string,
  key: string | null,
  lastKey: string | null,
  limit = DEFAULT_LIMIT,
): { state: HistoryState; lastKey: string | null } {
  if (next === state.present) return { state, lastKey };
  if (key !== null && key === lastKey && state.past.length > 0) {
    return { state: { ...state, present: next, future: [] }, lastKey };
  }
  const past = [...state.past, state.present];
  while (past.length > limit) past.shift();
  return { state: { past, present: next, future: [] }, lastKey: key };
}

export function undoHistory(state: HistoryState): HistoryState {
  if (state.past.length === 0) return state;
  const past = [...state.past];
  const present = past.pop()!;
  return { past, present, future: [state.present, ...state.future] };
}

export function redoHistory(state: HistoryState): HistoryState {
  if (state.future.length === 0) return state;
  const [present, ...future] = state.future;
  return { past: [...state.past, state.present], present, future };
}

export function useBlockHistory(initial: string) {
  const [state, setState] = useState<HistoryState>(() => createHistory(initial));
  const lastKeyRef = useRef<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const commit = useCallback((next: string, key: string | null = null) => {
    const res = pushHistory(stateRef.current, next, key, lastKeyRef.current);
    lastKeyRef.current = res.lastKey;
    stateRef.current = res.state;
    setState(res.state);
  }, []);

  const undo = useCallback((): string | null => {
    lastKeyRef.current = null;
    const cur = stateRef.current;
    const next = undoHistory(cur);
    if (next === cur) return null;
    stateRef.current = next;
    setState(next);
    return next.present;
  }, []);

  const redo = useCallback((): string | null => {
    lastKeyRef.current = null;
    const cur = stateRef.current;
    const next = redoHistory(cur);
    if (next === cur) return null;
    stateRef.current = next;
    setState(next);
    return next.present;
  }, []);

  const reset = useCallback((text: string) => {
    lastKeyRef.current = null;
    const fresh = createHistory(text);
    stateRef.current = fresh;
    setState(fresh);
  }, []);

  return {
    text: state.present,
    commit,
    undo,
    redo,
    reset,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
