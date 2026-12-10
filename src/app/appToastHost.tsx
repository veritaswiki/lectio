import { lazy, useCallback, useEffect, useRef, useState } from 'react';
import { CLIENT_EVENTS, subscribeClientEvent } from '../lib/clientEvents.ts';
import { readOfflineReviewQueue } from '../lib/offlineReviewQueue.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { prefetchCommandPalette } from './AppModals.tsx';
import { canIdlePrefetch, prefetchWorkspace } from './AppSecondaryWorkspaces.tsx';
import { createToastQueue, type ToastQueueController } from './appRuntimeUtils.ts';
import { prefetchLibraryPanel } from './KnowledgeDrawer.tsx';

type ToastModule = typeof import('../ui/Toast.tsx');

let cachedToastModule: ToastModule | null = null;
let toastModulePromise: Promise<ToastModule> | null = null;

export function loadToastModule(): Promise<ToastModule> {
  if (cachedToastModule) return Promise.resolve(cachedToastModule);
  if (!toastModulePromise) {
    toastModulePromise = import('../ui/Toast.tsx')
      .then((mod) => {
        cachedToastModule = mod;
        return mod;
      })
      .catch((err) => {
        toastModulePromise = null;
        throw err;
      });
  }
  return toastModulePromise;
}

export interface LazyToastHostProps {
  theme: 'light' | 'dark';
  onReady: (emit: ToastFn) => void;
}

export const LazyToastHost = lazy(() =>
  loadToastModule().then((mod) => ({
    default: function LoadedToastHost({ theme, onReady }: LazyToastHostProps) {
      useEffect(() => {
        onReady(mod.emitToast);
      }, [onReady]);
      return <mod.Toast theme={theme} />;
    },
  })),
);

export function useAppToast(): {
  toast: ToastFn;
  toastMounted: boolean;
  handleToastReady: (emit: ToastFn) => void;
  warmToast: () => void;
} {
  const [toastMounted, setToastMounted] = useState(() => Boolean(cachedToastModule));

  const warmToast = useCallback(() => {
    setToastMounted(true);
    void loadToastModule().catch(() => {});
  }, []);

  const queueRef = useRef<ToastQueueController | null>(null);
  if (!queueRef.current) {
    queueRef.current = createToastQueue(warmToast);
  }

  const handleToastReady = useCallback((emit: ToastFn) => {
    queueRef.current?.markReady(emit);
  }, []);

  const toast = useCallback<ToastFn>((text, isErrorOrOpts) => {
    queueRef.current?.enqueueOrEmit(text, isErrorOrOpts);
  }, []);

  return { toast, toastMounted, handleToastReady, warmToast };
}

export function useOfflineBarMonitor(): boolean {
  const [offlineBarNeeded, setOfflineBarNeeded] = useState(() => {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    return isOffline || readOfflineReviewQueue().length > 0;
  });

  useEffect(() => {
    if (offlineBarNeeded) return;
    const enable = () => setOfflineBarNeeded(true);
    const checkQueue = () => {
      if (readOfflineReviewQueue().length > 0) setOfflineBarNeeded(true);
    };
    window.addEventListener('offline', enable);
    const unsubQueue = subscribeClientEvent(CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED, checkQueue, {
      includeStorage: true,
    });
    return () => {
      window.removeEventListener('offline', enable);
      unsubQueue();
    };
  }, [offlineBarNeeded]);

  return offlineBarNeeded;
}

export function useCardsLazyHydration(opts: {
  mode: string;
  effectiveDrawerOpen: boolean;
  cardsLoaded: boolean;
  cardsLoading: boolean;
  refreshCards: () => Promise<unknown>;
}): void {
  const { mode, effectiveDrawerOpen, cardsLoaded, cardsLoading, refreshCards } = opts;
  useEffect(() => {
    if (
      (mode === 'memory' || mode === 'daily' || effectiveDrawerOpen) &&
      !cardsLoaded &&
      !cardsLoading
    ) {
      void refreshCards();
    }
  }, [effectiveDrawerOpen, mode, cardsLoaded, cardsLoading, refreshCards]);
}

export function useIdleWorkspacePrefetch(opts: {
  snapshotReady: boolean;
  idleHasDueCards: boolean;
  supportsLibraryDrawer: boolean;
  warmToast: () => void;
}): void {
  const { snapshotReady, idleHasDueCards, supportsLibraryDrawer, warmToast } = opts;
  useEffect(() => {
    if (!snapshotReady || !canIdlePrefetch()) return;
    let idleId: number | null = null;
    const warm = () => {
      warmToast();
      prefetchCommandPalette();
      if (supportsLibraryDrawer) prefetchLibraryPanel();
      if (idleHasDueCards) prefetchWorkspace('memory');
    };
    const timer = window.setTimeout(() => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(warm, { timeout: 3500 });
      } else {
        warm();
      }
    }, 2400);
    return () => {
      window.clearTimeout(timer);
      const win = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
    };
  }, [idleHasDueCards, snapshotReady, supportsLibraryDrawer, warmToast]);
}
