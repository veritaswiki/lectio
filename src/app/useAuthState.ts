import { useCallback, useEffect, useRef, useState } from 'react';
import {
  hasHostedAccountSession,
  isHostedOwnerAdmin,
  isLocalSingleUserMode,
  requiresHostedSignIn,
} from '../../shared/runtimeMode.ts';
import type { AuthStatusPayload } from '../../shared/types.ts';
import { api, setUnauthorizedHandler } from '../api/client.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';

export interface UseAuthStateOptions {
  toast: ToastFn;
  onResetWorkspace: () => void;
  onAuthenticatedBootstrap: (opts?: { fromLogin?: boolean }) => void;
  onUnauthenticatedReady: () => void;
  onBootstrapError: (message: string) => void;
}

export function useAuthState({
  toast,
  onResetWorkspace,
  onAuthenticatedBootstrap,
  onUnauthenticatedReady,
  onBootstrapError,
}: UseAuthStateOptions) {
  const [authStatus, setAuthStatus] = useState<AuthStatusPayload | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const callbacksRef = useRef({
    onResetWorkspace,
    onAuthenticatedBootstrap,
    onUnauthenticatedReady,
    onBootstrapError,
  });
  callbacksRef.current = {
    onResetWorkspace,
    onAuthenticatedBootstrap,
    onUnauthenticatedReady,
    onBootstrapError,
  };

  const handleAuthSuccess = useCallback((nextStatus: AuthStatusPayload) => {
    callbacksRef.current.onResetWorkspace();
    setAuthStatus(nextStatus);
    setAuthChecking(false);
    callbacksRef.current.onAuthenticatedBootstrap({ fromLogin: true });
  }, []);

  const logout = useCallback(async () => {
    try {
      const nextStatus = await api.logoutAuth();
      callbacksRef.current.onResetWorkspace();
      setAuthStatus(nextStatus);
      callbacksRef.current.onUnauthenticatedReady();
      toast('已安全退出登录');
    } catch (err: unknown) {
      toast(errorMessage(err, '退出登录失败'), true);
    }
  }, [toast]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthStatus((prev) => {
        if (!prev || isLocalSingleUserMode(prev.auth_mode)) return prev;
        if (!prev.authenticated) return prev;
        return { ...prev, authenticated: false, user: null };
      });
      callbacksRef.current.onResetWorkspace();
      callbacksRef.current.onUnauthenticatedReady();
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const status = await api.getAuthMe();
        if (!alive) return;
        setAuthStatus(status);
        setAuthChecking(false);
        if (!requiresHostedSignIn(status)) {
          callbacksRef.current.onAuthenticatedBootstrap({ fromLogin: false });
        } else {
          callbacksRef.current.onUnauthenticatedReady();
        }
      } catch (err: unknown) {
        if (!alive) return;
        setAuthChecking(false);
        callbacksRef.current.onBootstrapError(errorMessage(err, '无法连接 Lectio 服务'));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const isMultiUser = hasHostedAccountSession(authStatus);
  const isAuthenticated = !requiresHostedSignIn(authStatus);
  const isOwner = isHostedOwnerAdmin(authStatus);
  const rwkvEnabled = authStatus ? authStatus.capabilities.rwkv_enabled : true;

  return {
    authStatus,
    authChecking,
    setAuthStatus,
    handleAuthSuccess,
    logout,
    capabilities: {
      isMultiUser,
      isAuthenticated,
      isOwner,
      rwkvEnabled,
    },
  };
}
