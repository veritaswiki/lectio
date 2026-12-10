import { useCallback, useEffect, useRef, useState } from 'react';
import type { HealthStatus, SyncStatusPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { SettingsNumericPatch } from './settingsSearchIndex.ts';

export function computeSettingsCssVars(patch: SettingsNumericPatch): Array<[string, string]> {
  const vars: Array<[string, string]> = [];
  if (typeof patch.read_font_size === 'number' && Number.isFinite(patch.read_font_size)) {
    vars.push(['--read-size', `${patch.read_font_size}px`]);
  }
  if (typeof patch.read_leading === 'number' && Number.isFinite(patch.read_leading)) {
    vars.push(['--read-leading', String(patch.read_leading)]);
  }
  if (typeof patch.ui_font_scale === 'number' && Number.isFinite(patch.ui_font_scale)) {
    vars.push(['--ui-scale', String(patch.ui_font_scale)]);
  }
  return vars;
}

export function useSystemSettingsSync(onRefreshSnapshot: () => Promise<unknown>, toast: ToastFn) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatusPayload | null>(null);
  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<SettingsNumericPatch>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const fetchHealth = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setHealthLoading(true);
    try {
      const [h, sync] = await Promise.all([api.getHealth(), api.getSyncStatus()]);
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      setHealth(h);
      setSyncStatus(sync);
    } catch (err: unknown) {
      if (mountedRef.current && seq === fetchSeqRef.current) toast(errorMessage(err, '读取运行状态失败'), true);
    } finally {
      if (mountedRef.current && seq === fetchSeqRef.current) setHealthLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const queueSettingsPatch = useCallback(
    (patch: SettingsNumericPatch) => {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const root = document.documentElement;
      for (const [name, value] of computeSettingsCssVars(patch)) root.style.setProperty(name, value);
      saveTimerRef.current = window.setTimeout(async () => {
        saveTimerRef.current = null;
        const payload = { ...pendingPatchRef.current };
        pendingPatchRef.current = {};
        try {
          await api.updateSettings(payload);
          if (mountedRef.current) await onRefreshSnapshot();
        } catch (err: unknown) {
          if (mountedRef.current) toast(errorMessage(err, '保存系统设置失败'), true);
        }
      }, 220);
    },
    [onRefreshSnapshot, toast],
  );

  return { health, healthLoading, syncStatus, setSyncStatus, fetchHealth, queueSettingsPatch };
}
