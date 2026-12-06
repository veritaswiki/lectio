import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { AtomicNote, Extract, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { readStorageJson, readStorageString, STORAGE_KEYS, writeStorageJson } from '../../lib/storage.ts';
import type { FloatRect } from '../../ui/dockGeometry.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  createInitialPinboardState,
  pinboardReducer,
  sanitizePersistedPinboard,
  type PinboardState,
  type PinTarget,
} from './pinboardMachine.ts';

const MOBILE_PINBOARD_MQ = '(max-width: 639px)';

export function isPinboardFeatureEnabled(): boolean {
  const flag = readStorageString(STORAGE_KEYS.ffPinboard);
  if (flag === null) return true;
  const norm = flag.trim().toLowerCase();
  return norm !== '0' && norm !== 'false' && norm !== 'off';
}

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

export function usePinnedCards({
  notes,
  extracts,
  topics,
  onRefreshSnapshot,
  toast,
}: UsePinnedCardsOptions): PinboardController {
  const [enabled] = useState<boolean>(() => isPinboardFeatureEnabled());
  const [dailyBusy, setDailyBusy] = useState(false);

  const [state, dispatch] = useReducer(pinboardReducer, undefined, () => {
    const isMobile =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(MOBILE_PINBOARD_MQ).matches
        : false;
    const persisted = enabled
      ? sanitizePersistedPinboard(readStorageJson<unknown>(STORAGE_KEYS.pinboardState))
      : [];
    return createInitialPinboardState(isMobile, persisted);
  });

  useEffect(() => {
    if (!enabled) return;
    writeStorageJson(STORAGE_KEYS.pinboardState, state.items);
  }, [enabled, state.items]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_PINBOARD_MQ);
    const sync = () => dispatch({ type: 'SET_VIEWPORT_MOBILE', isMobile: mq.matches });
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Reconcile stale deleted entities when snapshot changes (only after snapshot is loaded)
  const validNoteIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const validExtractIds = useMemo(() => new Set(extracts.map((e) => e.id)), [extracts]);
  const validTopicIds = useMemo(() => new Set(topics.map((t) => t.id)), [topics]);

  const hasPinnedNote = useMemo(
    () => state.items.some((it) => it.kind === 'note' && validNoteIds.has(it.id)),
    [state.items, validNoteIds],
  );

  const undo = useCallback(() => {
    dispatch({ type: 'UNDO' });
  }, []);

  const pinItem = useCallback(
    (target: PinTarget, label?: string) => {
      if (!enabled) return;
      dispatch({ type: 'PIN_ITEM', target });
      if (label) {
        toast(`已置顶「${label}」`, { action: { label: '撤销', onClick: undo } });
      }
    },
    [enabled, toast, undo],
  );

  const pinBatch = useCallback(
    (targets: readonly PinTarget[]) => {
      if (!enabled || targets.length === 0) return;
      dispatch({ type: 'PIN_BATCH', targets });
      toast(`已批量置顶 ${Math.min(targets.length, 4)} 张卡片`, {
        action: { label: '撤销', onClick: undo },
      });
    },
    [enabled, toast, undo],
  );

  const unpinItem = useCallback((key: string) => {
    dispatch({ type: 'UNPIN_ITEM', key });
  }, []);

  const clearAll = useCallback(() => {
    const count = state.items.length;
    if (count === 0) return;
    dispatch({ type: 'CLEAR_ALL' });
    toast(`已关闭 ${count} 张置顶卡`, { action: { label: '撤销', onClick: undo } });
  }, [state.items.length, toast, undo]);

  const detachItem = useCallback((key: string) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    dispatch({ type: 'DETACH_ITEM', key, vw, vh });
  }, []);

  const dockItem = useCallback((key: string) => {
    dispatch({ type: 'DOCK_ITEM', key });
  }, []);

  const moveDetached = useCallback((key: string, rect: FloatRect) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    dispatch({ type: 'MOVE_DETACHED', key, rect, vw, vh });
  }, []);

  const focusItem = useCallback((key: string) => {
    dispatch({ type: 'FOCUS_ITEM', key });
  }, []);

  const toggleInfo = useCallback((key: string) => {
    dispatch({ type: 'TOGGLE_INFO', key });
  }, []);

  const closeInfo = useCallback(() => {
    dispatch({ type: 'CLOSE_INFO' });
  }, []);

  const setMobileSheetOpen = useCallback((open: boolean) => {
    dispatch({ type: 'SET_MOBILE_SHEET_OPEN', open });
  }, []);

  const toggleSidebarCollapse = useCallback(() => {
    dispatch({ type: 'TOGGLE_SIDEBAR_COLLAPSE' });
  }, []);

  const pinByLinkTarget = useCallback(
    async ({ kind, value }: { kind: 'wiki' | 'block' | 'tag'; value: string }): Promise<boolean> => {
      if (!enabled) return false;
      const clean = value.trim().replace(/^#/, '');
      if (!clean) return false;
      const openMobileIfNeeded = () => {
        if (state.mode === 'collapsed_mobile') {
          dispatch({ type: 'SET_MOBILE_SHEET_OPEN', open: true });
        }
      };
      if (kind === 'wiki') {
        const lower = clean.toLowerCase();
        const hitNote = notes.find((n) => n.title.trim().toLowerCase() === lower);
        if (hitNote) {
          dispatch({ type: 'PIN_ITEM', target: { kind: 'note', id: hitNote.id } });
          openMobileIfNeeded();
          toast(`已在右侧分屏打开「${hitNote.title}」`);
          return true;
        }
        const hitTopic = topics.find((t) => t.title.trim().toLowerCase() === lower);
        if (hitTopic) {
          dispatch({ type: 'PIN_ITEM', target: { kind: 'topic', id: hitTopic.id } });
          openMobileIfNeeded();
          toast(`已在右侧分屏打开「${hitTopic.title}」`);
          return true;
        }
        toast(`未找到双链目标「${clean}」`, true);
        return false;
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
      const lowerTag = clean.toLowerCase();
      const targets: PinTarget[] = [];
      for (const n of notes) {
        if (
          String(n.tags || '').split(',').map((s) => s.trim().toLowerCase()).includes(lowerTag) ||
          n.body.toLowerCase().includes(`#${lowerTag}`)
        ) {
          targets.push({ kind: 'note', id: n.id });
          if (targets.length >= 2) break;
        }
      }
      if (targets.length < 2) {
        for (const t of topics) {
          if (t.body && t.body.toLowerCase().includes(`#${lowerTag}`)) {
            targets.push({ kind: 'topic', id: t.id });
            if (targets.length >= 2) break;
          }
        }
      }
      if (targets.length > 0) {
        dispatch({ type: 'PIN_BATCH', targets });
        openMobileIfNeeded();
        toast(`已在右侧分屏打开 #${clean} 相关 ${targets.length} 项`);
        return true;
      }
      toast(`暂未找到包含 #${clean} 的笔记或文档`);
      return false;
    },
    [enabled, notes, state.mode, toast, topics],
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const onShiftLink = (e: Event) => {
      const detail = (e as CustomEvent<{ kind: 'wiki' | 'block' | 'tag'; value: string }>).detail;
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
      if (state.mode === 'collapsed_mobile') {
        dispatch({ type: 'SET_MOBILE_SHEET_OPEN', open: true });
      }
      toast(created ? `已创建并置顶今日日记「${note.title}」` : `已置顶今日日记「${note.title}」`, {
        action: { label: '撤销', onClick: undo },
      });
    } catch (err: unknown) {
      toast(errorMessage(err, '打开今日日记失败'), true);
    } finally {
      setDailyBusy(false);
    }
  }, [dailyBusy, enabled, onRefreshSnapshot, state.mode, toast, undo]);

  const appendQuoteToPinnedNote = useCallback(
    async ({ text, sourceTitle }: { text: string; sourceTitle: string }): Promise<boolean> => {
      if (!enabled) return false;
      const focused = state.items.find(
        (it) => it.key === state.focusedKey && it.kind === 'note' && validNoteIds.has(it.id),
      );
      const fallback = state.items.find((it) => it.kind === 'note' && validNoteIds.has(it.id));
      const targetEntry = focused ?? fallback;
      if (!targetEntry) return false;

      const note = notes.find((n) => n.id === targetEntry.id);
      if (!note) return false;
      const cleanQuote = text.trim().replace(/\n+/g, '\n> ');
      const citation = sourceTitle.trim() ? `\n— [[${sourceTitle.trim()}]]` : '';
      const snippet = `> ${cleanQuote}${citation}`;
      const nextBody = note.body.trim() ? `${note.body.trimEnd()}\n\n${snippet}\n` : `${snippet}\n`;

      try {
        await api.updateNote(note.id, { title: note.title, body: nextBody, reason: 'quick-quote-pin' });
        await onRefreshSnapshot();
        dispatch({ type: 'FOCUS_ITEM', key: targetEntry.key });
        toast(`已引用到置顶笔记「${note.title}」`);
        return true;
      } catch (err: unknown) {
        toast(errorMessage(err, '引用写入置顶笔记失败'), true);
        return false;
      }
    },
    [enabled, notes, onRefreshSnapshot, state.focusedKey, state.items, toast, validNoteIds],
  );

  const extractAndPin = useCallback(
    async ({
      topicId,
      text,
      blockIndex,
      blockUid,
    }: {
      topicId: string;
      text: string;
      blockIndex: number;
      blockUid: string | null;
    }) => {
      if (!enabled) return;
      try {
        const res = await api.createExtract({
          topic_id: topicId,
          text: text.trim(),
          block_index: blockIndex,
          block_uid: blockUid,
          priority: 82,
          as_child_topic: false,
        });
        await onRefreshSnapshot();
        dispatch({ type: 'PIN_ITEM', target: { kind: 'extract', id: res.extract.id } });
        toast('已摘录并置顶到悬浮编辑层', { action: { label: '撤销', onClick: undo } });
      } catch (err: unknown) {
        toast(errorMessage(err, '摘录并置顶失败'), true);
      }
    },
    [enabled, onRefreshSnapshot, toast, undo],
  );

  // Filter out stale ids only when snapshot actually contains data
  const hasAnyCatalog = validNoteIds.size > 0 || validExtractIds.size > 0 || validTopicIds.size > 0;
  const activeState = useMemo(() => {
    if (!hasAnyCatalog) return state;
    const validItems = state.items.filter(
      (it) =>
        (it.kind === 'note' && validNoteIds.has(it.id)) ||
        (it.kind === 'extract' && validExtractIds.has(it.id)) ||
        (it.kind === 'topic' && validTopicIds.has(it.id)),
    );
    if (validItems.length === state.items.length) return state;
    return { ...state, items: validItems };
  }, [hasAnyCatalog, state, validExtractIds, validNoteIds, validTopicIds]);

  const isPinned = useCallback(
    (target: PinTarget): boolean => {
      const key = `${target.kind}:${target.id}`;
      return activeState.items.some((it) => it.key === key);
    },
    [activeState.items],
  );

  return {
    enabled,
    state: activeState,
    dailyBusy,
    hasPinnedNote,
    isPinned,
    pinItem,
    pinBatch,
    unpinItem,
    clearAll,
    detachItem,
    dockItem,
    moveDetached,
    focusItem,
    toggleInfo,
    closeInfo,
    setMobileSheetOpen,
    toggleSidebarCollapse,
    pinByLinkTarget,
    undo,
    pinDailyNote,
    appendQuoteToPinnedNote,
    extractAndPin,
  };
}
