import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export type AutosaveFn<T> = (payload: T, opts?: { keepalive?: boolean }) => Promise<void>;

type TimerHandle = ReturnType<typeof globalThis.setTimeout> | number;

export interface AutosaveFollowUpDecision {
  failed: boolean;
  supersededWhileInFlight: boolean;
  sameEntity: boolean;
  hasPending: boolean;
  keepalive: boolean;
}

export function shouldChainAutosaveFollowUp({
  failed,
  supersededWhileInFlight,
  sameEntity,
  hasPending,
  keepalive,
}: AutosaveFollowUpDecision): boolean {
  if (!sameEntity || !hasPending || keepalive) return false;
  return !failed || supersededWhileInFlight;
}

export interface AutosaveControllerOptions<T> {
  delay?: number;
  entityKey?: string | null;
  onSave: AutosaveFn<T>;
  onStateChange?: (state: SaveState, lastSavedAt: number | null) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeoutFn?: (id: TimerHandle) => void;
  now?: () => number;
}

export class AutosaveController<T = string> {
  private delay: number;
  private entityKey: string | null;
  private onSave: AutosaveFn<T>;
  private onStateChange?: (state: SaveState, lastSavedAt: number | null) => void;
  private setTimeoutFn: (fn: () => void, ms: number) => TimerHandle;
  private clearTimeoutFn: (id: TimerHandle) => void;
  private now: () => number;

  private state: SaveState = 'idle';
  private lastSavedAt: number | null = null;
  private timer: TimerHandle | null = null;
  private pending: T | null = null;
  private inFlight = false;
  private inFlightPromise: Promise<void> | null = null;
  private runSeq = 0;
  private activeRunId = 0;
  private disposed = false;

  constructor(options: AutosaveControllerOptions<T>) {
    this.delay = options.delay ?? 800;
    this.entityKey = options.entityKey ?? null;
    this.onSave = options.onSave;
    this.onStateChange = options.onStateChange;
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimeoutFn =
      options.clearTimeoutFn ??
      ((id) => globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>));
    this.now = options.now ?? (() => Date.now());
  }

  getState(): SaveState {
    return this.state;
  }

  getLastSavedAt(): number | null {
    return this.lastSavedAt;
  }

  hasPending(): boolean {
    return this.pending !== null;
  }

  mount(): void {
    this.disposed = false;
  }

  syncConfig(entityKey: string | null, onSave: AutosaveFn<T>, delay: number): void {
    this.delay = delay;
    if (this.entityKey === entityKey) {
      this.onSave = onSave;
    }
  }

  private emitState(nextState: SaveState, nextLastSavedAt: number | null = this.lastSavedAt): void {
    this.state = nextState;
    this.lastSavedAt = nextLastSavedAt;
    if (!this.disposed) {
      this.onStateChange?.(this.state, this.lastSavedAt);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  switchEntity(nextKey: string | null, nextOnSave: AutosaveFn<T>): Promise<void> {
    if (this.entityKey === nextKey) {
      this.onSave = nextOnSave;
      return Promise.resolve();
    }
    this.clearTimer();
    const pending = this.pending;
    const oldSave = this.onSave;
    const oldInFlight = this.inFlightPromise;
    this.pending = null;
    this.activeRunId = 0;
    this.inFlight = false;
    this.inFlightPromise = null;
    this.entityKey = nextKey;
    this.onSave = nextOnSave;
    this.emitState('idle', null);
    if (pending === null) {
      return Promise.resolve();
    }
    const flushOld = () => oldSave(pending, { keepalive: true }).catch(() => {});
    if (oldInFlight) {
      return oldInFlight.catch(() => {}).then(flushOld);
    }
    return flushOld();
  }

  async runSave(opts?: { keepalive?: boolean }): Promise<void> {
    const keepalive = Boolean(opts?.keepalive);
    if (this.inFlight && !keepalive) return;
    const value = this.pending;
    if (value === null) return;
    this.clearTimer();
    const startedKey = this.entityKey;
    const activeSave = this.onSave;
    const runId = ++this.runSeq;
    this.pending = null;
    if (!keepalive) {
      this.inFlight = true;
      this.activeRunId = runId;
    }
    this.emitState('saving');
    let failed = false;
    let supersededWhileInFlight = false;
    const run = (async () => {
      try {
        await activeSave(value, opts);
        if (this.entityKey === startedKey) {
          this.emitState(this.pending !== null ? 'dirty' : 'saved', this.now());
        }
      } catch {
        failed = true;
        if (this.entityKey === startedKey) {
          if (this.pending === null) {
            this.pending = value;
            this.emitState('error');
          } else {
            supersededWhileInFlight = true;
            this.emitState('dirty');
          }
        }
      } finally {
        if (!keepalive && this.activeRunId === runId) {
          this.inFlight = false;
        }
      }
    })();
    if (!keepalive) {
      this.inFlightPromise = run;
    }
    try {
      await run;
    } finally {
      if (this.activeRunId === runId) {
        this.inFlightPromise = null;
        this.inFlight = false;
      }
      if (
        shouldChainAutosaveFollowUp({
          failed,
          supersededWhileInFlight,
          sameEntity: this.entityKey === startedKey,
          hasPending: this.pending !== null,
          keepalive,
        })
      ) {
        void this.runSave();
      }
    }
  }

  schedule(value: T): void {
    this.pending = value;
    this.emitState('dirty');
    this.clearTimer();
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      void this.runSave();
    }, this.delay);
  }

  async flush(): Promise<void> {
    this.clearTimer();
    if (this.inFlightPromise) {
      await this.inFlightPromise;
    }
    await this.runSave();
  }

  async retry(): Promise<void> {
    if (this.pending === null) return;
    this.clearTimer();
    await this.runSave();
  }

  cancel(): void {
    this.clearTimer();
    this.pending = null;
    this.emitState('idle');
  }

  flushKeepalive(): boolean {
    if (this.pending === null) return false;
    this.clearTimer();
    void this.runSave({ keepalive: true });
    return true;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.clearTimer();
    const pending = this.pending;
    const oldSave = this.onSave;
    const oldInFlight = this.inFlightPromise;
    this.pending = null;
    if (pending === null) return Promise.resolve();
    const flushFinal = () => oldSave(pending, { keepalive: true }).catch(() => {});
    if (oldInFlight) {
      return oldInFlight.catch(() => {}).then(flushFinal);
    }
    return flushFinal();
  }
}

export function useAutosave<T = string>({
  delay = 800,
  entityKey,
  onSave,
}: {
  delay?: number;
  entityKey?: string | null;
  onSave: AutosaveFn<T>;
}) {
  const normalizedKey = entityKey ?? null;
  const [status, setStatus] = useState<{ state: SaveState; lastSavedAt: number | null }>({
    state: 'idle',
    lastSavedAt: null,
  });

  const controllerRef = useRef<AutosaveController<T> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new AutosaveController<T>({
      delay,
      entityKey: normalizedKey,
      onSave,
      onStateChange: (nextState, nextLastSavedAt) => {
        setStatus((prev) =>
          prev.state === nextState && prev.lastSavedAt === nextLastSavedAt
            ? prev
            : { state: nextState, lastSavedAt: nextLastSavedAt },
        );
      },
      setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeoutFn: (id) => window.clearTimeout(id as number),
    });
  }

  controllerRef.current.syncConfig(normalizedKey, onSave, delay);

  useEffect(() => {
    void controllerRef.current?.switchEntity(normalizedKey, onSave);
  }, [normalizedKey, onSave]);

  const schedule = useCallback((value: T) => {
    controllerRef.current?.schedule(value);
  }, []);

  const flush = useCallback(async () => {
    await controllerRef.current?.flush();
  }, []);

  const retry = useCallback(async () => {
    await controllerRef.current?.retry();
  }, []);

  const cancel = useCallback(() => {
    controllerRef.current?.cancel();
  }, []);

  const hasPending = useCallback(() => {
    return controllerRef.current?.hasPending() ?? false;
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!controllerRef.current?.flushKeepalive()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        controllerRef.current?.flushKeepalive();
      }
    };
    const onPageHide = () => {
      controllerRef.current?.flushKeepalive();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const controller = controllerRef.current;
    controller?.mount();
    return () => {
      void controller?.dispose();
    };
  }, []);

  return useMemo(
    () => ({
      state: status.state,
      lastSavedAt: status.lastSavedAt,
      schedule,
      flush,
      retry,
      cancel,
      hasPending,
    }),
    [status.state, status.lastSavedAt, schedule, flush, retry, cancel, hasPending],
  );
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
