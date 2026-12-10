import { useCallback, useEffect, useRef, useState } from 'react';
import {
  hasHostedAccountSession,
  isGuestPreviewMode,
  isHostedOwnerAdmin,
  isLocalSingleUserMode,
  requiresHostedSignIn,
} from '../../shared/runtimeMode.ts';
import type { AuthStatusPayload, BootstrapPayload } from '../../shared/types.ts';
import { api, setUnauthorizedHandler } from '../api/client.ts';
import { readStorageString, STORAGE_KEYS } from '../lib/storage.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { resolveWorkspaceHash } from './moduleRegistry.ts';

export interface UseAuthStateOptions {
  toast: ToastFn;
  onResetWorkspace: () => void;
  onBootstrapPayload: (payload: BootstrapPayload) => void;
  onAuthenticatedBootstrap: (opts?: { fromLogin?: boolean }) => void;
  onGuestPreviewBootstrap: () => void;
  onBootstrapError: (err: unknown, message: string) => void;
}

export function useAuthState({
  toast,
  onResetWorkspace,
  onBootstrapPayload,
  onAuthenticatedBootstrap,
  onGuestPreviewBootstrap,
  onBootstrapError,
}: UseAuthStateOptions) {
  const [authStatus, setAuthStatus] = useState<AuthStatusPayload | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const authStatusRef = useRef<AuthStatusPayload | null>(null);
  authStatusRef.current = authStatus;

  const callbacksRef = useRef({
    onResetWorkspace,
    onBootstrapPayload,
    onAuthenticatedBootstrap,
    onGuestPreviewBootstrap,
    onBootstrapError,
  });
  callbacksRef.current = {
    onResetWorkspace,
    onBootstrapPayload,
    onAuthenticatedBootstrap,
    onGuestPreviewBootstrap,
    onBootstrapError,
  };

  const openAuthModal = useCallback(() => {
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const handleAuthSuccess = useCallback((nextStatus: AuthStatusPayload) => {
    setAuthModalOpen(false);
    callbacksRef.current.onResetWorkspace();
    setAuthStatus(nextStatus);
    setAuthChecking(false);
    callbacksRef.current.onAuthenticatedBootstrap({ fromLogin: true });
  }, []);

  const logout = useCallback(async () => {
    try {
      const nextStatus = await api.logoutAuth();
      setAuthModalOpen(false);
      callbacksRef.current.onResetWorkspace();
      setAuthStatus(nextStatus);
      callbacksRef.current.onGuestPreviewBootstrap();
      toast('已安全退出登录');
    } catch (err: unknown) {
      toast(errorMessage(err, '退出登录失败'), true);
    }
  }, [toast]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      const prev = authStatusRef.current;
      if (!prev || isLocalSingleUserMode(prev.auth_mode)) return;
      if (!prev.authenticated && isGuestPreviewMode(prev)) return;
      setAuthModalOpen(true);
      if (prev.authenticated) {
        setAuthStatus({ ...prev, authenticated: false, user: null });
        callbacksRef.current.onResetWorkspace();
        callbacksRef.current.onGuestPreviewBootstrap();
      }
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const initialMode = resolveWorkspaceHash(window.location.hash);
        const wantFullStream = initialMode === 'memory';
        const payload = await api.getBootstrap({
          horizon_sec: 0,
          active_topic_id: readStorageString(STORAGE_KEYS.activeDocId),
          include_bodies: false,
          compact_stream: !wantFullStream,
          include_cards: false,
          include_extracts: false,
          stream_limit: wantFullStream ? 240 : undefined,
          reading_queue_limit: 200,
        });
        if (!alive) return;
        const status = payload.auth;
        setAuthStatus(status);
        setAuthChecking(false);
        callbacksRef.current.onBootstrapPayload(payload);
        if (requiresHostedSignIn(status) && !isGuestPreviewMode(status)) {
          setAuthModalOpen(true);
        }
      } catch (err: unknown) {
        if (!alive) return;
        setAuthChecking(false);
        callbacksRef.current.onBootstrapError(err, errorMessage(err, '无法连接 Lectio 服务'));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const isMultiUser = hasHostedAccountSession(authStatus);
  const isAuthenticated = !requiresHostedSignIn(authStatus);
  const isGuestPreview = isGuestPreviewMode(authStatus);
  const isOwner = isHostedOwnerAdmin(authStatus);
  const rwkvEnabled = authStatus ? authStatus.capabilities.rwkv_enabled : true;

  return {
    authStatus,
    authChecking,
    authModalOpen,
    openAuthModal,
    closeAuthModal,
    isGuestPreview,
    setAuthStatus,
    handleAuthSuccess,
    logout,
    capabilities: {
      isMultiUser,
      isAuthenticated,
      isGuestPreview,
      isOwner,
      rwkvEnabled,
    },
  };
}
