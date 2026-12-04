import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceSnapshot } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';

export interface LocalUndoEntry {
  id: string;
  label: string;
  timestamp: number;
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;
}

export type PushLocalUndoInput = Omit<LocalUndoEntry, 'id' | 'timestamp'>;

export interface UndoRedoExecution {
  ok: boolean;
  label: string | null;
}

export interface UseUndoHistoryOptions {
  telemetry: WorkspaceSnapshot['telemetry'] | undefined;
  applyAuthoritativeSnapshot: (nextSnap: WorkspaceSnapshot) => void;
  toast: ToastFn;
}

export function useUndoHistory({
  telemetry,
  applyAuthoritativeSnapshot,
  toast,
}: UseUndoHistoryOptions) {
  const [localUndoStack, setLocalUndoStack] = useState<LocalUndoEntry[]>([]);
  const [localRedoStack, setLocalRedoStack] = useState<LocalUndoEntry[]>([]);

  const undoBusyRef = useRef(false);
  const serverUndoEpochRef = useRef(0);
  const serverRedoEpochRef = useRef(0);
  const prevServerUndoSigRef = useRef<string>('');
  const triggerUndoRef = useRef<(() => Promise<void>) | null>(null);
  const triggerRedoRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!telemetry) return;
    const undoSig = `${telemetry.undo_available ?? 0}:${telemetry.last_undo_label ?? ''}`;
    if (
      prevServerUndoSigRef.current &&
      prevServerUndoSigRef.current !== undoSig &&
      (telemetry.undo_available ?? 0) > 0
    ) {
      serverUndoEpochRef.current = Date.now();
    }
    prevServerUndoSigRef.current = undoSig;
  }, [telemetry?.last_undo_label, telemetry?.undo_available]);

  const pushLocalUndo = useCallback((entry: PushLocalUndoInput) => {
    const record: LocalUndoEntry = {
      ...entry,
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
    };
    setLocalUndoStack((prev) => [...prev.slice(-19), record]);
    setLocalRedoStack([]);
  }, []);

  const resetUndoHistory = useCallback(() => {
    prevServerUndoSigRef.current = '';
    setLocalUndoStack([]);
    setLocalRedoStack([]);
  }, []);

  const serverUndoCount = telemetry?.undo_available ?? 0;
  const serverRedoCount = telemetry?.redo_available ?? 0;
  const trashCount = telemetry?.trash_count ?? 0;
  const topLocalUndo = localUndoStack[localUndoStack.length - 1] ?? null;
  const topLocalRedo = localRedoStack[localRedoStack.length - 1] ?? null;
  const preferLocalUndo = Boolean(
    topLocalUndo && (serverUndoCount === 0 || topLocalUndo.timestamp >= serverUndoEpochRef.current),
  );
  const preferLocalRedo = Boolean(
    topLocalRedo && (serverRedoCount === 0 || topLocalRedo.timestamp >= serverRedoEpochRef.current),
  );
  const undoAvailable = serverUndoCount + localUndoStack.length;
  const redoAvailable = serverRedoCount + localRedoStack.length;
  const lastUndoLabel = preferLocalUndo
    ? topLocalUndo?.label ?? null
    : telemetry?.last_undo_label ?? topLocalUndo?.label ?? null;
  const lastRedoLabel = preferLocalRedo
    ? topLocalRedo?.label ?? null
    : telemetry?.last_redo_label ?? topLocalRedo?.label ?? null;

  const runHistoryStep = useCallback(
    async (direction: 'undo' | 'redo'): Promise<UndoRedoExecution> => {
      if (undoBusyRef.current) return { ok: false, label: null };
      undoBusyRef.current = true;
      const isUndo = direction === 'undo';
      const preferLocal = isUndo ? preferLocalUndo : preferLocalRedo;
      const topLocal = isUndo ? topLocalUndo : topLocalRedo;
      const serverCount = isUndo ? serverUndoCount : serverRedoCount;
      const runLocal = async (entry: LocalUndoEntry): Promise<UndoRedoExecution> => {
        if (isUndo) {
          setLocalUndoStack((prev) => prev.slice(0, -1));
          await entry.undo();
          setLocalRedoStack((prev) => [...prev.slice(-19), { ...entry, timestamp: Date.now() }]);
        } else {
          setLocalRedoStack((prev) => prev.slice(0, -1));
          await entry.redo();
          setLocalUndoStack((prev) => [...prev.slice(-19), { ...entry, timestamp: Date.now() }]);
        }
        return { ok: true, label: entry.label };
      };
      try {
        if (preferLocal && topLocal) return await runLocal(topLocal);
        if (serverCount > 0) {
          const res = isUndo ? await api.undoLastAction() : await api.redoLastAction();
          applyAuthoritativeSnapshot(res.snapshot);
          if (isUndo) serverRedoEpochRef.current = Date.now();
          else serverUndoEpochRef.current = Date.now();
          return {
            ok: res.result.ok,
            label: res.result.label || (isUndo ? '上一步操作' : '已撤销操作'),
          };
        }
        if (topLocal) return await runLocal(topLocal);
        return { ok: false, label: null };
      } finally {
        undoBusyRef.current = false;
      }
    },
    [
      applyAuthoritativeSnapshot,
      preferLocalRedo,
      preferLocalUndo,
      serverRedoCount,
      serverUndoCount,
      topLocalRedo,
      topLocalUndo,
    ],
  );

  const performUndo = useCallback(() => runHistoryStep('undo'), [runHistoryStep]);
  const performRedo = useCallback(() => runHistoryStep('redo'), [runHistoryStep]);

  const triggerUndo = useCallback(async () => {
    try {
      const res = await performUndo();
      if (res.ok) {
        toast(`已撤销：${res.label ?? '上一步操作'}`, {
          action: { label: '重做', onClick: () => void triggerRedoRef.current?.() },
        });
      } else {
        toast('当前没有可撤销的操作');
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '撤销失败'), true);
    }
  }, [performUndo, toast]);

  const triggerRedo = useCallback(async () => {
    try {
      const res = await performRedo();
      if (res.ok) {
        toast(`已重做：${res.label ?? '操作'}`, {
          action: { label: '撤销', onClick: () => void triggerUndoRef.current?.() },
        });
      } else {
        toast('当前没有可重做的操作');
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '重做失败'), true);
    }
  }, [performRedo, toast]);

  triggerUndoRef.current = triggerUndo;
  triggerRedoRef.current = triggerRedo;

  return {
    undoAvailable,
    redoAvailable,
    lastUndoLabel,
    lastRedoLabel,
    trashCount,
    pushLocalUndo,
    performUndo,
    performRedo,
    triggerUndo,
    triggerRedo,
    triggerUndoRef,
    resetUndoHistory,
  };
}
