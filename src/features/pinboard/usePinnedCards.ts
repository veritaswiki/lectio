import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { AtomicNote, Extract, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from '../../lib/storage.ts';
import type { FloatRect } from '../../ui/dockGeometry.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  findTargetPinnedNote, formatQuotedNoteBody, getViewportSize, isMobileViewport,
  isPinboardFeatureEnabled, MOBILE_PINBOARD_MQ, reconcileActivePinboardState,
  resolveTagTargets, resolveWikiTarget,
} from './pinboardHelpers.ts';
import {
  createInitialPinboardState, PINBOARD_MAX_ITEMS, pinboardReducer, pinKeyOf,
  sanitizePersistedPinboard, type PinboardState, type PinTarget,
} from './pinboardMachine.ts';

export { isPinboardFeatureEnabled } from './pinboardHelpers.ts';

export interface UsePinnedCardsOptions {
  notes: readonly AtomicNote[];
  extracts: readonly Extract[];
  topics: readonly Topic[];
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export interface PinboardController {
  enabled: boolean;
  state: PinboardState;
  dailyBusy: boolean;
  hasPinnedNote: boolean;
  isPinned: (target: PinTarget) => boolean;
  pinItem: (target: PinTarget, label?: string) => void;
  pinBatch: (targets: readonly PinTarget[]) => void;
  unpinItem: (key: string) => void;
  clearAll: () => void;
  detachItem: (key: string) => void;
  dockItem: (key: string) => void;
  moveDetached: (key: string, rect: FloatRect) => void;
  focusItem: (key: string) => void;
  toggleInfo: (key: string) => void;
  closeInfo: () => void;
  setMobileSheetOpen: (open: boolean) => void;
  toggleSidebarCollapse: () => void;
  pinByLinkTarget: (input: { kind: 'wiki' | 'block' | 'tag'; value: string }) => Promise<boolean>;
  undo: () => void;
  pinDailyNote: () => Promise<void>;
  appendQuoteToPinnedNote: (input: { text: string; sourceTitle: string }) => Promise<boolean>;
  extractAndPin: (input: {
    topicId: string;
    text: string;
    blockIndex: number;
    blockUid: string | null;
  }) => Promise<void>;
}

type LinkPinInput = Parameters<PinboardController['pinByLinkTarget']>[0];
type ExtractPinInput = Parameters<PinboardController['extractAndPin']>[0];

export function usePinnedCards(opts: UsePinnedCardsOptions): PinboardController {
  const { notes, extracts, topics, onRefreshSnapshot, toast } = opts;
  const [enabled] = useState<boolean>(() => isPinboardFeatureEnabled());
  const [dailyBusy, setDailyBusy] = useState(false);

  const [state, dispatch] = useReducer(pinboardReducer, undefined, () => {
    const persisted = enabled ? sanitizePersistedPinboard(readStorageJson<unknown>(STORAGE_KEYS.pinboardState)) : [];
    return createInitialPinboardState(isMobileViewport(), persisted);
  });

  useEffect(() => {
    if (enabled) writeStorageJson(STORAGE_KEYS.pinboardState, state.items);
  }, [enabled, state.items]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_PINBOARD_MQ);
    const sync = () => dispatch({ type: 'SET_VIEWPORT_MOBILE', isMobile: mq.matches });
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const validNoteIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const validExtractIds = useMemo(() => new Set(extracts.map((e) => e.id)), [extracts]);
  const validTopicIds = useMemo(() => new Set(topics.map((t) => t.id)), [topics]);
  const hasPinnedNote = useMemo(
    () => state.items.some((it) => it.kind === 'note' && validNoteIds.has(it.id)),
    [state.items, validNoteIds],
  );

  const actions = useMemo(() => ({
    undo: () => dispatch({ type: 'UNDO' }),
    unpinItem: (key: string) => dispatch({ type: 'UNPIN_ITEM', key }),
    detachItem: (key: string) => dispatch({ type: 'DETACH_ITEM', key, ...getViewportSize() }),
    dockItem: (key: string) => dispatch({ type: 'DOCK_ITEM', key }),
    moveDetached: (key: string, rect: FloatRect) => dispatch({ type: 'MOVE_DETACHED', key, rect, ...getViewportSize() }),
    focusItem: (key: string) => dispatch({ type: 'FOCUS_ITEM', key }),
    toggleInfo: (key: string) => dispatch({ type: 'TOGGLE_INFO', key }),
    closeInfo: () => dispatch({ type: 'CLOSE_INFO' }),
    setMobileSheetOpen: (open: boolean) => dispatch({ type: 'SET_MOBILE_SHEET_OPEN', open }),
    toggleSidebarCollapse: () => dispatch({ type: 'TOGGLE_SIDEBAR_COLLAPSE' }),
  }), []);

  const undoToast = useMemo(() => ({ action: { label: '撤销', onClick: actions.undo } }), [actions.undo]);
  const openMobileIfNeeded = useCallback(() => {
    if (state.mode === 'collapsed_mobile') dispatch({ type: 'SET_MOBILE_SHEET_OPEN', open: true });
  }, [state.mode]);

  const pinItem = useCallback((target: PinTarget, label?: string) => {
    if (!enabled) return;
    dispatch({ type: 'PIN_ITEM', target });
    if (label) toast(`已置顶「${label}」`, undoToast);
  }, [enabled, toast, undoToast]);

  const pinBatch = useCallback((targets: readonly PinTarget[]) => {
    if (!enabled || targets.length === 0) return;
    dispatch({ type: 'PIN_BATCH', targets });
    toast(`已批量置顶 ${Math.min(targets.length, PINBOARD_MAX_ITEMS)} 张卡片`, undoToast);
  }, [enabled, toast, undoToast]);

  const clearAll = useCallback(() => {
    const count = state.items.length;
    if (count === 0) return;
    dispatch({ type: 'CLEAR_ALL' });
    toast(`已关闭 ${count} 张置顶卡`, undoToast);
  }, [state.items.length, toast, undoToast]);

  const pinByLinkTarget = useCallback(async ({ kind, value }: LinkPinInput): Promise<boolean> => {
    if (!enabled) return false;
    const clean = value.trim().replace(/^#/, '');
    if (!clean) return false;
    if (kind === 'wiki') {
      const hit = resolveWikiTarget(clean, notes, topics);
      if (!hit) { toast(`未找到双链目标「${clean}」`, true); return false; }
      dispatch({ type: 'PIN_ITEM', target: hit.target });
      openMobileIfNeeded();
      toast(`已在右侧分屏打开「${hit.title}」`);
      return true;
    }
    if (kind === 'block') {
      try {
        const blk = await api.getOutlinerBlock(clean);
        const isTopic = topics.some((t) => t.id === blk.doc_id);
        dispatch({ type: 'PIN_ITEM', target: { kind: isTopic ? 'topic' : 'note', id: blk.doc_id } });
        openMobileIfNeeded();
        toast(`已在右侧分屏打开块引用 ((${clean.slice(-8)}))`);
        return true;
      } catch {
        toast(`未找到块引用 ((${clean}))`, true);
        return false;
      }
    }
    const targets = resolveTagTargets(clean, notes, topics, 2);
    if (targets.length === 0) { toast(`暂未找到包含 #${clean} 的笔记或文档`); return false; }
    dispatch({ type: 'PIN_BATCH', targets });
    openMobileIfNeeded();
    toast(`已在右侧分屏打开 #${clean} 相关 ${targets.length} 项`);
    return true;
  }, [enabled, notes, openMobileIfNeeded, toast, topics]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const onShiftLink = (e: Event) => {
      const detail = (e as CustomEvent<LinkPinInput>).detail;
      if (detail?.kind && detail?.value) void pinByLinkTarget(detail);
    };
    window.addEventListener('lectio:shift-pin-link', onShiftLink);
    return () => window.removeEventListener('lectio:shift-pin-link', onShiftLink);
  }, [enabled, pinByLinkTarget]);

  const pinDailyNote = useCallback(async () => {
    if (!enabled || dailyBusy) return;
    setDailyBusy(true);
    try {
      const { note, created } = await api.getOrCreateDailyNote();
      await onRefreshSnapshot();
      dispatch({ type: 'PIN_ITEM', target: { kind: 'note', id: note.id } });
      openMobileIfNeeded();
      toast(created ? `已创建并置顶今日日记「${note.title}」` : `已置顶今日日记「${note.title}」`, undoToast);
    } catch (err: unknown) {
      toast(errorMessage(err, '打开今日日记失败'), true);
    } finally {
      setDailyBusy(false);
    }
  }, [dailyBusy, enabled, onRefreshSnapshot, openMobileIfNeeded, toast, undoToast]);

  const appendQuoteToPinnedNote = useCallback(async ({ text, sourceTitle }: { text: string; sourceTitle: string }): Promise<boolean> => {
    if (!enabled) return false;
    const found = findTargetPinnedNote(state, notes, validNoteIds);
    if (!found) return false;
    const nextBody = formatQuotedNoteBody(found.note.body, text, sourceTitle);
    try {
      await api.updateNote(found.note.id, { title: found.note.title, body: nextBody, reason: 'quick-quote-pin' });
      await onRefreshSnapshot();
      dispatch({ type: 'FOCUS_ITEM', key: found.entry.key });
      toast(`已引用到置顶笔记「${found.note.title}」`);
      return true;
    } catch (err: unknown) {
      toast(errorMessage(err, '引用写入置顶笔记失败'), true);
      return false;
    }
  }, [enabled, notes, onRefreshSnapshot, state, toast, validNoteIds]);

  const extractAndPin = useCallback(async ({ topicId, text, blockIndex, blockUid }: ExtractPinInput) => {
    if (!enabled) return;
    try {
      const res = await api.createExtract({
        topic_id: topicId, text: text.trim(), block_index: blockIndex,
        block_uid: blockUid, priority: 82, as_child_topic: false,
      });
      await onRefreshSnapshot();
      dispatch({ type: 'PIN_ITEM', target: { kind: 'extract', id: res.extract.id } });
      toast('已摘录并置顶到悬浮编辑层', undoToast);
    } catch (err: unknown) {
      toast(errorMessage(err, '摘录并置顶失败'), true);
    }
  }, [enabled, onRefreshSnapshot, toast, undoToast]);

  const activeState = useMemo(
    () => reconcileActivePinboardState(state, validNoteIds, validExtractIds, validTopicIds),
    [state, validExtractIds, validNoteIds, validTopicIds],
  );

  const isPinned = useCallback(
    (target: PinTarget): boolean => activeState.items.some((it) => it.key === pinKeyOf(target)),
    [activeState.items],
  );

  return {
    enabled, state: activeState, dailyBusy, hasPinnedNote, isPinned,
    pinItem, pinBatch, clearAll, ...actions,
    pinByLinkTarget, pinDailyNote, appendQuoteToPinnedNote, extractAndPin,
  };
}
