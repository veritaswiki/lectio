import { useCallback, useEffect, useRef, useState } from 'react';

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export function useAutosave<T = string>({
  delay = 800,
  entityKey,
  onSave,
}: {
  delay?: number;
  entityKey?: string | null;
  onSave: (payload: T, opts?: { keepalive?: boolean }) => Promise<void>;
}) {
  const [state, setState] = useState<SaveState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<T | null>(null);
  const inFlightRef = useRef(false);
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  const saveRef = useRef(onSave);
  const prevKeyRef = useRef(entityKey);
  const prevSaveRef = useRef(onSave);

  if (prevKeyRef.current === entityKey) {
    saveRef.current = onSave;
    prevSaveRef.current = onSave;
  }

  useEffect(() => {
    if (prevKeyRef.current === entityKey) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    const oldSave = prevSaveRef.current;
    pendingRef.current = null;
    prevKeyRef.current = entityKey;
    saveRef.current = onSave;
    prevSaveRef.current = onSave;
    setState('idle');
    setLastSavedAt(null);
    if (pending !== null) {
      void oldSave(pending, { keepalive: true }).catch(() => {});
    }
  }, [entityKey, onSave]);

  const runSave = useCallback(async (opts?: { keepalive?: boolean }) => {
    if (inFlightRef.current && !opts?.keepalive) return;
    const value = pendingRef.current;
    if (value === null) return;
    const startedKey = prevKeyRef.current;
    const activeSave = saveRef.current;
    pendingRef.current = null;
    inFlightRef.current = true;
    if (mountedRef.current) setState('saving');
    const run = (async () => {
      try {
        await activeSave(value, opts);
        if (mountedRef.current && prevKeyRef.current === startedKey) {
          setLastSavedAt(Date.now());
          setState(pendingRef.current !== null ? 'dirty' : 'saved');
        }
      } catch {
        if (prevKeyRef.current === startedKey) {
          if (pendingRef.current === null) pendingRef.current = value;
          if (mountedRef.current) setState('error');
        }
      } finally {
        inFlightRef.current = false;
      }
    })();
    inFlightPromiseRef.current = run;
    try {
      await run;
    } finally {
      if (inFlightPromiseRef.current === run) {
        inFlightPromiseRef.current = null;
      }
      if (
        prevKeyRef.current === startedKey &&
        pendingRef.current !== null &&
        !opts?.keepalive
      ) {
        void runSave();
      }
    }
  }, []);

  const schedule = useCallback(
    (value: T) => {
      pendingRef.current = value;
      setState('dirty');
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void runSave();
      }, delay);
    },
    [delay, runSave],
  );

  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightPromiseRef.current) {
      await inFlightPromiseRef.current;
    }
    await runSave();
  }, [runSave]);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
    setState('idle');
  }, []);

  useEffect(() => {
    const flushKeepalive = () => {
      if (pendingRef.current === null) return false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      void runSave({ keepalive: true });
      return true;
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!flushKeepalive()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushKeepalive();
      }
    };
    const onPageHide = () => {
      flushKeepalive();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [runSave]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      const val = pendingRef.current;
      if (val !== null) {
        pendingRef.current = null;
        void saveRef.current(val, { keepalive: true }).catch(() => {});
      }
    };
  }, []);

  return { state, lastSavedAt, schedule, flush, cancel, hasPending: () => pendingRef.current !== null };
}

export function saveStateLabel(state: SaveState, lastSavedAt: number | null): string {
  switch (state) {
    case 'dirty':
      return '待保存';
    case 'saving':
      return '保存中…';
    case 'saved':
      return lastSavedAt
        ? `已保存 ${new Date(lastSavedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
        : '已保存';
    case 'error':
      return '保存失败';
    default:
      return '';
  }
}
