import { Download, WifiOff, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CLIENT_EVENTS, subscribeClientEvent } from '../lib/clientEvents.ts';
import { readOfflineReviewQueue } from '../lib/offlineReviewQueue.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) {
      setIsInstalled(true);
      return;
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
    return outcome === 'accepted';
  }, [deferredPrompt]);

  return { canInstall: Boolean(deferredPrompt) && !isInstalled, isInstalled, install };
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  return online;
}

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { canInstall, isInstalled, install } = usePWAInstall();

  if (isInstalled) {
    if (compact) return null;
    return <span className="pwa-installed-note">已作为独立桌面应用运行</span>;
  }
  if (!canInstall) return null;

  return (
    <button
      type="button"
      className={compact ? 'btn btn-cmd pwa-install-btn' : 'btn btn-solid pwa-install-btn'}
      onClick={() => void install()}
      title="将 Lectio 安装到本地桌面，支持离线优先复习"
    >
      <Download size={13} strokeWidth={1.75} />
      <span>{compact ? '安装' : '安装离线桌面应用 (PWA)'}</span>
    </button>
  );
}

export function OfflineIndicator({
  onFlushQueue,
}: {
  onFlushQueue?: () => Promise<void>;
}) {
  const online = useOnlineStatus();
  const [pendingCount, setPendingCount] = useState(() => readOfflineReviewQueue().length);
  const [syncing, setSyncing] = useState(false);

  const onFlushQueueRef = useRef(onFlushQueue);
  onFlushQueueRef.current = onFlushQueue;
  const flushingRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const lastFlushAtRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const syncCount = () => setPendingCount(readOfflineReviewQueue().length);
    return subscribeClientEvent(CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED, syncCount, {
      includeStorage: true,
    });
  }, []);

  const runFlush = useCallback(() => {
    const flush = onFlushQueueRef.current;
    if (!flush || flushingRef.current) return;
    const currentPending = readOfflineReviewQueue().length;
    if (currentPending === 0) {
      retryAttemptRef.current = 0;
      return;
    }
    const now = Date.now();
    if (retryAttemptRef.current > 0 && now - lastFlushAtRef.current < 2000) {
      return;
    }
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    flushingRef.current = true;
    lastFlushAtRef.current = now;
    setSyncing(true);
    void Promise.resolve(flush())
      .catch(() => {
        /* retry scheduled below if items remain pending */
      })
      .finally(() => {
        flushingRef.current = false;
        if (!mountedRef.current) return;
        setSyncing(false);
        const remaining = readOfflineReviewQueue().length;
        setPendingCount(remaining);
        if (remaining === 0) {
          retryAttemptRef.current = 0;
        } else if (typeof navigator === 'undefined' || navigator.onLine) {
          retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 5);
          const backoffMs = Math.min(60_000, 5_000 * 2 ** (retryAttemptRef.current - 1));
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            if (mountedRef.current && (typeof navigator === 'undefined' || navigator.onLine)) {
              runFlush();
            }
          }, backoffMs);
        }
      });
  }, []);

  useEffect(() => {
    if (!online) {
      retryAttemptRef.current = 0;
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      return;
    }
    if (pendingCount === 0) {
      retryAttemptRef.current = 0;
      return;
    }
    if (retryTimerRef.current === null && !flushingRef.current) {
      runFlush();
    }
  }, [online, pendingCount, runFlush]);

  if (online && pendingCount === 0) return null;

  return (
    <div className="offline-bar" role="status" aria-live="polite">
      {!online ? (
        <>
          <WifiOff size={13} strokeWidth={1.75} />
          <span>离线模式 · 复习评分将暂存本地并在恢复连接后自动归并</span>
          {pendingCount > 0 ? <span className="mono tabular-nums">({pendingCount} 条待同步)</span> : null}
        </>
      ) : (
        <>
          <RefreshCw size={13} strokeWidth={1.75} className={syncing ? 'is-spinning' : ''} />
          <span className="tabular-nums">
            {syncing ? '正在同步离线复习记录…' : `有 ${pendingCount} 条离线复习待同步`}
          </span>
        </>
      )}
    </div>
  );
}
