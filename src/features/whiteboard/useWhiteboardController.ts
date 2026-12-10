import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type {
  AtomicNote,
  Card,
  Extract,
  Topic,
  WhiteboardColor,
  WhiteboardDetail,
  WhiteboardItem,
  WhiteboardItemKind,
  WhiteboardSection,
  WhiteboardSummary,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { getUiLocale, GOLDEN_PATH_COPY } from '../../lib/i18n.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from '../../lib/storage.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { createInitialWhiteboardState, whiteboardReducer } from './whiteboardMachine.ts';
import {
  buildBatchPayload,
  buildVirtualStarterWhiteboard,
  isWhiteboardEnabled,
  makeClientId,
  VIRTUAL_PREVIEW_BOARD_ID,
  type SyncedBoardIds,
} from './whiteboardSeed.ts';
import {
  computeFitViewport,
  computeMemoryHeatForItem,
  rectsIntersect,
  type WorldPoint,
} from './whiteboardTypes.ts';

export interface UseWhiteboardControllerOptions {
  initialBoardId?: string | null;
  guestPreview?: boolean;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  extracts: readonly Extract[];
  cards: readonly Card[];
  targetRetention: number;
  onStartScopedReview: (scope: ReviewScope) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function useWhiteboardController({
  initialBoardId,
  guestPreview = false,
  topics,
  notes,
  extracts,
  cards,
  targetRetention,
  onStartScopedReview,
  onRefreshSnapshot,
  toast,
}: UseWhiteboardControllerOptions) {
  const enabled = isWhiteboardEnabled();
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [activeBoard, setActiveBoard] = useState<WhiteboardSummary | null>(null);
  const [isVirtualPreview, setIsVirtualPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [state, dispatch] = useReducer(whiteboardReducer, undefined, createInitialWhiteboardState);
  const isVirtualPreviewRef = useRef(false);
  const syncedRef = useRef<SyncedBoardIds>({ boardId: null, itemIds: new Set(), secIds: new Set(), edgeIds: new Set() });
  const persistTimerRef = useRef<number | null>(null);
  const stageSizeRef = useRef<{ w: number; h: number }>({ w: 1200, h: 720 });
  const topicsRef = useRef(topics);
  topicsRef.current = topics;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const stateRef = useRef(state);
  stateRef.current = state;
  const lastFlushedDirtyRef = useRef<number>(0);

  const hydrateDetail = useCallback((detail: WhiteboardDetail, virtual = false) => {
    isVirtualPreviewRef.current = virtual;
    setIsVirtualPreview(virtual);
    setActiveBoard(detail.board);
    if (!virtual && detail.board.id !== 'guest_wb_preview' && detail.board.id !== VIRTUAL_PREVIEW_BOARD_ID) {
      writeStorageString(STORAGE_KEYS.activeWhiteboardId, detail.board.id);
    }
    syncedRef.current = {
      boardId: detail.board.id,
      itemIds: new Set(detail.items.map((i) => i.id)),
      secIds: new Set(detail.sections.map((s) => s.id)),
      edgeIds: new Set(detail.edges.map((e) => e.id)),
    };
    lastFlushedDirtyRef.current = 0;
    dispatch({ type: 'LOAD_BOARD', detail });
  }, []);

  const flushBatch = useCallback(async () => {
    if (guestPreview) return;
    const current = stateRef.current;
    const boardId = current.boardId;
    if (!boardId || syncedRef.current.boardId !== boardId) return;
    const flushingVersion = current.dirtyVersion;
    setSaving(true);
    try {
      if (isVirtualPreviewRef.current) {
        const created = await api.createWhiteboard({
          title: activeBoard?.title || (getUiLocale() === 'zh-CN' ? '空间记忆宫殿' : 'Spatial Memory Palace'),
        });
        const emptySynced: SyncedBoardIds = {
          boardId: created.board.id,
          itemIds: new Set(),
          secIds: new Set(),
          edgeIds: new Set(),
        };
        const { batch, nextSynced } = buildBatchPayload(
          { ...current, boardId: created.board.id },
          emptySynced,
        );
        const updated = await api.applyWhiteboardBatch(created.board.id, batch);
        isVirtualPreviewRef.current = false;
        setIsVirtualPreview(false);
        syncedRef.current = nextSynced;
        lastFlushedDirtyRef.current = Math.max(lastFlushedDirtyRef.current, flushingVersion);
        setActiveBoard(updated.board);
        setBoards((list) => [updated.board, ...list.filter((b) => b.id !== updated.board.id)]);
        writeStorageString(STORAGE_KEYS.activeWhiteboardId, updated.board.id);
        dispatch({ type: 'LOAD_BOARD', detail: updated });
        return;
      }
      const { batch, nextSynced } = buildBatchPayload(current, syncedRef.current);
      const updated = await api.applyWhiteboardBatch(boardId, batch);
      if (syncedRef.current.boardId === boardId) {
        syncedRef.current = nextSynced;
        lastFlushedDirtyRef.current = Math.max(lastFlushedDirtyRef.current, flushingVersion);
        setActiveBoard(updated.board);
      }
      setBoards((list) => list.map((b) => (b.id === updated.board.id ? updated.board : b)));
    } catch (err: unknown) {
      toast(errorMessage(err, '白板批量保存失败'), true);
    } finally {
      setSaving(false);
    }
  }, [activeBoard?.title, guestPreview, toast]);

  const flushBatchRef = useRef(flushBatch);
  flushBatchRef.current = flushBatch;

  const flushPendingBeforeSwitch = useCallback(async () => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (stateRef.current.boardId !== null && lastFlushedDirtyRef.current !== stateRef.current.dirtyVersion) {
      await flushBatch();
    }
  }, [flushBatch]);

  const loadBoardById = useCallback(async (boardId: string) => {
    await flushPendingBeforeSwitch();
    setLoading(true);
    try {
      const [detail, list] = await Promise.all([api.getWhiteboard(boardId), api.listWhiteboards()]);
      setBoards(list.boards);
      hydrateDetail(detail);
    } catch (err: unknown) {
      toast(errorMessage(err, '加载白板失败'), true);
    } finally {
      setLoading(false);
    }
  }, [flushPendingBeforeSwitch, hydrateDetail, toast]);

  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    if (guestPreview) {
      const preview = buildVirtualStarterWhiteboard(topicsRef.current, notesRef.current, getUiLocale(), true);
      setBoards([preview.board]);
      hydrateDetail(preview, true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const { boards: existing } = await api.listWhiteboards();
        if (cancelled) return;
        if (existing.length === 0) {
          const preview = buildVirtualStarterWhiteboard(topicsRef.current, notesRef.current, getUiLocale(), false);
          setBoards([]);
          hydrateDetail(preview, true);
        } else {
          setBoards(existing);
          const preferred = initialBoardId || readStorageString(STORAGE_KEYS.activeWhiteboardId) || existing[0]!.id;
          const targetId = existing.some((b) => b.id === preferred) ? preferred : existing[0]!.id;
          const detail = await api.getWhiteboard(targetId);
          if (!cancelled) hydrateDetail(detail, false);
        }
      } catch (err: unknown) {
        if (!cancelled) toast(errorMessage(err, '初始化空间白板失败'), true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, guestPreview, hydrateDetail, initialBoardId, toast]);

  useEffect(() => {
    if (guestPreview || state.dirtyVersion === 0 || !state.boardId) return;
    if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      void flushBatchRef.current();
    }, 360);
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
    };
  }, [state.boardId, state.dirtyVersion]);

  const addNewCardAt = useCallback(async (pt: WorldPoint, kind: WhiteboardItemKind = 'card', color: WhiteboardColor = 'default') => {
    if (!state.boardId) return;
    if (guestPreview) {
      toast(GOLDEN_PATH_COPY[getUiLocale()].toasts.whiteboardGuestPreview);
      return;
    }
    const now = Date.now();
    let refId: string | null = null;
    if (kind === 'card') {
      try {
        const created = await api.createNote({ title: '新空间卡片', body: '' });
        refId = created.note.id;
        void onRefreshSnapshot();
      } catch {
        kind = 'text';
      }
    }
    const item: WhiteboardItem = {
      id: makeClientId('wbi'), board_id: state.boardId, kind, ref_id: refId,
      x: Math.round(pt.x), y: Math.round(pt.y), width: 280, height: kind === 'text' ? 140 : 184,
      color, content: '', z_index: state.items.length + 1, collapsed: false, created_at: now, updated_at: now,
    };
    dispatch({ type: 'ADD_ITEM', item, edit: true });
  }, [onRefreshSnapshot, state.boardId, state.items.length]);

  const placeExistingRef = useCallback((kind: 'card' | 'topic' | 'extract', refId: string, label: string) => {
    if (!state.boardId) return;
    const { w, h } = stageSizeRef.current;
    const jitter = (state.items.length % 5) * 28;
    const now = Date.now();
    dispatch({
      type: 'ADD_ITEM',
      item: {
        id: makeClientId('wbi'), board_id: state.boardId, kind, ref_id: refId,
        x: Math.round((w / 2 - state.viewport.x) / state.viewport.zoom - 140 + jitter),
        y: Math.round((h / 2 - state.viewport.y) / state.viewport.zoom - 90 + jitter),
        width: 288, height: 184,
        color: kind === 'card' ? 'yellow' : kind === 'extract' ? 'orange' : 'blue',
        content: '', z_index: state.items.length + 1, collapsed: false, created_at: now, updated_at: now,
      },
    });
    toast(`已将「${label.slice(0, 24)}」放入当前白板`);
  }, [state.boardId, state.items.length, state.viewport, toast]);

  const groupSelectionIntoSection = useCallback(() => {
    if (!state.boardId) return;
    const selSet = new Set(state.selectedItemIds);
    const chosen = state.items.filter((it) => selSet.has(it.id));
    const pad = 28;
    const now = Date.now();
    const minX = chosen.length > 0 ? Math.min(...chosen.map((c) => c.x)) - pad : 120;
    const minY = chosen.length > 0 ? Math.min(...chosen.map((c) => c.y)) - pad - 12 : 120;
    const width = chosen.length > 0 ? Math.max(...chosen.map((c) => c.x + c.width)) - minX + pad : 460;
    const height = chosen.length > 0 ? Math.max(...chosen.map((c) => c.y + c.height)) - minY + pad : 320;
    dispatch({
      type: 'ADD_SECTION',
      section: {
        id: makeClientId('wbs'), board_id: state.boardId, title: `知识分组 ${state.sections.length + 1}`,
        x: Math.round(minX), y: Math.round(minY), width: Math.round(width), height: Math.round(height),
        color: 'blue', z_index: state.sections.length + 1, created_at: now, updated_at: now,
      },
    });
  }, [state.boardId, state.items, state.sections.length, state.selectedItemIds]);

  const createSubboardNode = useCallback(async () => {
    if (!state.boardId) return;
    try {
      const sub = await api.createWhiteboard({ title: `子白板 ${boards.length + 1}`, parent_id: state.boardId });
      setBoards((prev) => [sub.board, ...prev]);
      const { w, h } = stageSizeRef.current;
      const now = Date.now();
      dispatch({
        type: 'ADD_ITEM',
        item: {
          id: makeClientId('wbi'), board_id: state.boardId, kind: 'subboard', ref_id: sub.board.id,
          x: Math.round((w / 2 - state.viewport.x) / state.viewport.zoom - 130),
          y: Math.round((h / 2 - state.viewport.y) / state.viewport.zoom - 70),
          width: 260, height: 136, color: 'purple', content: sub.board.title,
          z_index: state.items.length + 1, collapsed: false, created_at: now, updated_at: now,
        },
      });
      toast(`已创建嵌套子白板「${sub.board.title}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '创建子白板失败'), true);
    }
  }, [boards.length, state.boardId, state.items.length, state.viewport, toast]);

  const createRootBoard = useCallback(async () => {
    try {
      await flushPendingBeforeSwitch();
      const created = await api.createWhiteboard({ title: `空间白板 ${boards.length + 1}` });
      setBoards((prev) => [created.board, ...prev]);
      hydrateDetail(created);
      toast(`已切换到「${created.board.title}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '新建白板失败'), true);
    }
  }, [boards.length, flushPendingBeforeSwitch, hydrateDetail, toast]);

  const heatByItemId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeMemoryHeatForItem>>();
    for (const item of state.items) map.set(item.id, computeMemoryHeatForItem(item, cards, targetRetention));
    return map;
  }, [cards, state.items, targetRetention]);

  const startBoardOrSectionReview = useCallback((section?: WhiteboardSection) => {
    const targetItems = section ? state.items.filter((it) => rectsIntersect(section, it)) : state.items;
    const cardIds = new Set<string>();
    const topicIds = new Set<string>();
    for (const it of targetItems) {
      const heat = heatByItemId.get(it.id);
      if (heat) for (const cid of heat.cardIds) cardIds.add(cid);
      if (it.kind === 'topic' && it.ref_id) topicIds.add(it.ref_id);
    }
    if (cardIds.size === 0 && topicIds.size === 0) {
      toast(section ? '该分组内暂无可复习卡片' : '当前白板暂无关联卡片，放入文档或笔记后即可定向复习');
      return;
    }
    onStartScopedReview({
      id: section ? `wb-sec:${section.id}` : `wb:${state.boardId ?? 'current'}`,
      title: section ? `白板分组：${section.title}` : `白板：${activeBoard?.title ?? '空间白板'}`,
      kind: 'subset',
      cardIds: Array.from(cardIds),
      topicIds: Array.from(topicIds),
    });
  }, [activeBoard?.title, heatByItemId, onStartScopedReview, state.boardId, state.items, toast]);

  const fitViewport = useCallback((selectedOnly = false) => {
    const { w, h } = stageSizeRef.current;
    const selSet = new Set(state.selectedItemIds);
    const rects = selectedOnly ? state.items.filter((it) => selSet.has(it.id)) : [...state.items, ...state.sections];
    dispatch({ type: 'SET_VIEWPORT', viewport: computeFitViewport(rects, w, h), markDirty: true });
  }, [state.items, state.sections, state.selectedItemIds]);

  const breadcrumbs = useMemo(() => {
    const byId = new Map(boards.map((b) => [b.id, b]));
    const chain: WhiteboardSummary[] = [];
    let cur: WhiteboardSummary | undefined = activeBoard ?? undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return chain;
  }, [activeBoard, boards]);

  return {
    enabled, boards, activeBoard, isVirtualPreview, breadcrumbs, loading, saving, state, dispatch, stageSizeRef,
    heatByItemId, loadBoardById, addNewCardAt, placeExistingRef, groupSelectionIntoSection,
    createSubboardNode, createRootBoard, startBoardOrSectionReview, fitViewport, flushBatch,
    extractsCount: extracts.length,
  };
}
