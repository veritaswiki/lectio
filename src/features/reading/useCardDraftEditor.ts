import { useCallback, useEffect, useRef, useState } from 'react';
import type { Card } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { isCardDraftDirty, resolveSaveStatusText } from './cardReaderUtils.ts';

export interface UseCardDraftEditorOptions {
  card: Card;
  viewMode: CardOpenMode;
  onSetViewMode: (mode: CardOpenMode) => void;
  onMutated: () => Promise<unknown>;
  toast: ToastFn;
}

export function useCardDraftEditor({
  card,
  viewMode,
  onSetViewMode,
  onMutated,
  toast,
}: UseCardDraftEditorOptions) {
  const autosaveTimerRef = useRef<number | null>(null);
  const [frontDraft, setFrontDraft] = useState(card.front);
  const [backDraft, setBackDraft] = useState(card.back);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  const isOcclusion = card.kind === 'occlusion';
  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setFrontDraft(card.front);
    setBackDraft(card.back);
    setLastSavedAt(null);
    clearAutosaveTimer();
  }, [card.id, card.front, card.back, clearAutosaveTimer]);

  const dirty = isCardDraftDirty(card, frontDraft, backDraft);

  const persistDraft = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (saving) return;
      const nextFront = isOcclusion ? card.front : frontDraft.trim();
      const nextBack = backDraft.trim();
      if (!isOcclusion && !nextFront) {
        if (!opts?.silent) toast('卡片正面内容不能为空', true);
        return;
      }
      if (!dirty) return;
      setSaving(true);
      try {
        await api.updateCard(card.id, { front: nextFront, back: nextBack });
        setLastSavedAt(Date.now());
        await onMutated();
        if (!opts?.silent) toast('已保存卡片修改');
      } catch (err: unknown) {
        toast(errorMessage(err, '保存卡片失败'), true);
      } finally {
        setSaving(false);
      }
    },
    [backDraft, card.front, card.id, dirty, frontDraft, isOcclusion, onMutated, saving, toast],
  );

  useEffect(() => {
    if (!dirty || (!isOcclusion && !frontDraft.trim())) return;
    clearAutosaveTimer();
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistDraft({ silent: true });
    }, 1500);
    return clearAutosaveTimer;
  }, [dirty, frontDraft, backDraft, isOcclusion, persistDraft, clearAutosaveTimer]);

  const handleFinishEditing = useCallback(async () => {
    clearAutosaveTimer();
    if (dirty && (isOcclusion || frontDraft.trim())) await persistDraft({ silent: false });
    onSetViewMode('read');
  }, [clearAutosaveTimer, dirty, frontDraft, isOcclusion, onSetViewMode, persistDraft]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        clearAutosaveTimer();
        void persistDraft();
        return;
      }
      if (event.key === 'Escape' && viewMode === 'edit' && !document.querySelector('.scrim')) {
        event.preventDefault();
        void handleFinishEditing();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearAutosaveTimer, handleFinishEditing, persistDraft, viewMode]);

  return {
    frontDraft,
    setFrontDraft,
    backDraft,
    setBackDraft,
    saving,
    dirty,
    saveStatusText: resolveSaveStatusText({ saving, dirty, lastSavedAt }),
    persistDraft,
    handleFinishEditing,
  };
}
