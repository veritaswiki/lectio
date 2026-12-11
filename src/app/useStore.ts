import { useCallback, useEffect, useRef, useState } from 'react';
import { READ_FONT_FAMILIES } from '../../shared/constants.ts';
import { requiresHostedSignIn } from '../../shared/runtimeMode.ts';
import type { BootstrapPayload, Card, CustomFontItem, Extract, ReadFontFamily, ThemeMode, VocabPayload, WorkspaceSnapshot } from '../../shared/types.ts';
import { api, type TopicPatch } from '../api/client.ts';
import { isOfflineDegradedError } from '../api/http.ts';
import { applyReadingFont, registerCustomFonts } from '../lib/fontLoader.ts';
import { buildFallbackWorkspaceSnapshot, loadWorkspaceSnapshot, persistWorkspaceSnapshotFromLive } from '../lib/localVaultStore.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from '../lib/storage.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { useAuthState } from './useAuthState.ts';
import { type LocalUndoEntry, type PushLocalUndoInput, type UndoRedoExecution, useUndoHistory } from './useUndoHistory.ts';
import { type OpenDocTab, useWorkspaceNav } from './useWorkspaceNav.ts';
import type { CardOpenMode, MemorySubMode, ReviewScope, SystemDataSubTab, SystemTab, WorkspaceMode } from './workspaceTypes.ts';

export type {
  CardOpenMode, LocalUndoEntry, MemorySubMode, OpenDocTab, PushLocalUndoInput,
  ReviewScope, SystemDataSubTab, SystemTab, UndoRedoExecution, WorkspaceMode,
};

const READ_FONT_FAMILY_SET: ReadonlySet<string> = new Set(READ_FONT_FAMILIES);
const STREAM_WINDOW_LIMIT = 240;
const READING_QUEUE_LIMIT = 200;

function mergeExtractsForTopic(existing: readonly Extract[], topicId: string, topicExtracts: readonly Extract[]): Extract[] {
  const others = existing.filter((e) => e.topic_id !== topicId);
  return others.length === 0 ? [...topicExtracts] : [...others, ...topicExtracts];
}

function isValidReadFont(value: unknown): value is ReadFontFamily {
  return typeof value === 'string' && READ_FONT_FAMILY_SET.has(value);
}

function readUrlTheme(): ThemeMode | null {
  const fromUrl = new URLSearchParams(window.location.search).get('theme');
  if (fromUrl === 'light' || fromUrl === 'crisp' || fromUrl === 'dark' || fromUrl === 'auto') return fromUrl;
  return null;
}

export function useStore(toast: ToastFn) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [cardsLoaded, setCardsLoaded] = useState(false);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [vocabByTopic, setVocabByTopic] = useState<Record<string, VocabPayload>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [retention, setRetention] = useState(0.9);
  const [horizonSec, setHorizonSec] = useState(0);

  const urlThemeRef = useRef(readUrlTheme() !== null);
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const urlTheme = readUrlTheme();
    if (urlTheme) return urlTheme;
    const saved = readStorageString(STORAGE_KEYS.theme);
    if (saved === 'light' || saved === 'crisp' || saved === 'dark' || saved === 'auto') return saved;
    return 'auto';
  });

  const [readFontFamilyOverride, setReadFontFamilyOverride] = useState<ReadFontFamily | null>(() => {
    const saved = readStorageString(STORAGE_KEYS.readFont);
    return isValidReadFont(saved) ? saved : null;
  });
  const [readFontCustomFamilyOverride, setReadFontCustomFamilyOverride] = useState<string | null>(
    () => readStorageString(STORAGE_KEYS.readFontCustom),
  );
  const [customFonts, setCustomFonts] = useState<CustomFontItem[]>([]);

  const bootstrappedRef = useRef(false);
  const cardsLoadedRef = useRef(false);
  const fullStreamLoadedRef = useRef(false);
  const memoryHydratingRef = useRef(false);
  const globalVocabRequestedRef = useRef(false);
  const extractsByTopicRef = useRef<Map<string, Extract[]>>(new Map());
  const activeTopicIdRef = useRef<string | null>(null);
  const guestModeRef = useRef(false);
  const hasSnapshotRef = useRef(false);

  const refreshCards = useCallback(async () => {
    if (guestModeRef.current) return cards;
    setCardsLoading(true);
    try {
      const list = await api.getCards();
      setCards(list);
      return list;
    } catch (err: unknown) {
      toast(errorMessage(err, '加载卡片库失败'), true);
      return [];
    } finally {
      cardsLoadedRef.current = true;
      setCardsLoaded(true);
      setCardsLoading(false);
    }
  }, [cards, toast]);

  const {
    clearTopicBodies, focusTopicInReader, syncOpenDocTitle, removeOpenDoc, resetNavigation, ...navPublic
  } = useWorkspaceNav({ snapshot, cards, cardsLoaded, cardsLoading, refreshCards, toast });

  const { mode, reviewScope, activeTopic, cacheTopicBody } = navPublic;
  activeTopicIdRef.current = activeTopic?.id ?? null;
  hasSnapshotRef.current = snapshot !== null;

  const hydrateTopicExtracts = useCallback(async (topicId: string, force = false) => {
    if (!topicId || guestModeRef.current) return;
    if (!force && extractsByTopicRef.current.has(topicId)) {
      const cached = extractsByTopicRef.current.get(topicId)!;
      setSnapshot((prev) => (prev ? { ...prev, extracts: mergeExtractsForTopic(prev.extracts, topicId, cached) } : prev));
      return;
    }
    try {
      const list = await api.listExtracts(topicId);
      extractsByTopicRef.current.set(topicId, list);
      setSnapshot((prev) => (prev ? { ...prev, extracts: mergeExtractsForTopic(prev.extracts, topicId, list) } : prev));
    } catch { return; }
  }, []);

  const hydrateOfflineFallback = useCallback(
    async (err: unknown, fallbackMessage: string): Promise<WorkspaceSnapshot | null> => {
      if (isOfflineDegradedError(err) && !hasSnapshotRef.current) {
        const fallback = buildFallbackWorkspaceSnapshot(await loadWorkspaceSnapshot().catch(() => null));
        if (fallback) {
          setSnapshot(fallback);
          if (fallback.cards_loaded !== false) {
            setCards(fallback.cards);
            cardsLoadedRef.current = true;
            setCardsLoaded(true);
          }
          setError(null);
          setLoading(false);
          toast('已加载本地离线快照（只读降级）');
          return fallback;
        }
      }
      setError(fallbackMessage);
      setLoading(false);
      return null;
    },
    [toast],
  );

  const refreshSnapshot = useCallback(
    async (opts?: {
      horizon_sec?: number;
      target_retention?: number;
      topic_id?: string | null;
      force_full?: boolean;
      include_cards?: boolean;
    }) => {
      const scopeTopicId = reviewScope?.kind === 'subset' || reviewScope?.kind === 'neural' ? null : (reviewScope?.id ?? null);
      const wantFull = Boolean(opts?.force_full) || mode === 'memory';
      const needFullCards = opts?.include_cards !== undefined ? opts.include_cards : cardsLoadedRef.current;
      const shouldFlagCardsLoading = needFullCards && !cardsLoadedRef.current;
      if (guestModeRef.current) {
        try {
          const data = await api.getGuestSnapshot();
          fullStreamLoadedRef.current = true;
          setSnapshot(data);
          setCards(data.cards);
          cardsLoadedRef.current = true;
          setCardsLoaded(true);
          setError(null);
          if (!bootstrappedRef.current) {
            bootstrappedRef.current = true;
            setRetention(data.telemetry.target_retention ?? data.stream.target_retention);
          }
          return data;
        } catch (err: unknown) {
          setError(errorMessage(err, '无法加载体验内容'));
          return null;
        } finally {
          setLoading(false);
        }
      }
      if (shouldFlagCardsLoading) setCardsLoading(true);
      try {
        const targetRetention = opts?.target_retention !== undefined
          ? opts.target_retention
          : (bootstrappedRef.current ? retention : undefined);
        const data = await api.getSnapshot({
          horizon_sec: opts?.horizon_sec ?? horizonSec,
          target_retention: targetRetention,
          topic_id: opts?.topic_id !== undefined ? opts.topic_id : scopeTopicId,
          include_bodies: false,
          compact_stream: !wantFull,
          include_cards: needFullCards,
          include_extracts: false,
          stream_limit: wantFull ? STREAM_WINDOW_LIMIT : undefined,
          reading_queue_limit: READING_QUEUE_LIMIT,
        });
        fullStreamLoadedRef.current = wantFull;
        const currentTopicId = activeTopicIdRef.current ?? data.reading_queue[0]?.id ?? null;
        const cachedForActive = currentTopicId ? extractsByTopicRef.current.get(currentTopicId) : undefined;
        setSnapshot(
          cachedForActive && currentTopicId
            ? { ...data, extracts: mergeExtractsForTopic(data.extracts, currentTopicId, cachedForActive) }
            : data,
        );
        if (currentTopicId) void hydrateTopicExtracts(currentTopicId, true);
        if (data.cards_loaded !== false) {
          setCards(data.cards);
          cardsLoadedRef.current = true;
          setCardsLoaded(true);
        }
        setError(null);
        void persistWorkspaceSnapshotFromLive(data).catch(() => {});
        if (!bootstrappedRef.current) {
          bootstrappedRef.current = true;
          setRetention(data.telemetry.target_retention ?? data.stream.target_retention);
        }
        return data;
      } catch (err: unknown) {
        return hydrateOfflineFallback(err, errorMessage(err, '无法连接 Lectio 本地服务'));
      } finally {
        if (shouldFlagCardsLoading) setCardsLoading(false);
        setLoading(false);
      }
    },
    [horizonSec, hydrateOfflineFallback, hydrateTopicExtracts, mode, retention, reviewScope?.id, reviewScope?.kind],
  );

  useEffect(() => {
    const id = activeTopic?.id;
    if (!id || !snapshot) return;
    void hydrateTopicExtracts(id);
  }, [activeTopic?.id, hydrateTopicExtracts, Boolean(snapshot)]);

  useEffect(() => {
    if (mode !== 'memory' || !snapshot || guestModeRef.current) return;
    if (memoryHydratingRef.current || fullStreamLoadedRef.current) return;
    memoryHydratingRef.current = true;
    const scopeTopicId = reviewScope?.kind === 'subset' || reviewScope?.kind === 'neural' ? null : (reviewScope?.id ?? null);
    void api
      .getStream({ horizon_sec: horizonSec, target_retention: retention, include_unseen: true, topic_id: scopeTopicId, stream_limit: STREAM_WINDOW_LIMIT })
      .then((nextStream) => {
        fullStreamLoadedRef.current = true;
        setSnapshot((prev) => (prev ? { ...prev, stream: nextStream } : prev));
      })
      .catch((err: unknown) => toast(errorMessage(err, '加载记忆流失败'), true))
      .finally(() => { memoryHydratingRef.current = false; });
  }, [horizonSec, mode, retention, reviewScope?.id, reviewScope?.kind, snapshot, toast]);

  const refreshCustomFonts = useCallback(async () => {
    try {
      const res = await api.listFonts();
      registerCustomFonts(res.fonts);
      setCustomFonts(res.fonts);
      return res.fonts;
    } catch {
      return [];
    }
  }, []);

  const applyAuthoritativeSnapshot = useCallback(
    (nextSnap: WorkspaceSnapshot) => {
      setSnapshot(nextSnap);
      clearTopicBodies();
      setVocabByTopic({});
      if (nextSnap.cards_loaded !== false) {
        setCards(nextSnap.cards);
        cardsLoadedRef.current = true;
        setCardsLoaded(true);
        fullStreamLoadedRef.current = true;
      } else {
        void refreshCards();
      }
    },
    [clearTopicBodies, refreshCards],
  );

  const { triggerUndoRef, resetUndoHistory, ...undoPublic } = useUndoHistory({
    telemetry: snapshot?.telemetry, applyAuthoritativeSnapshot, toast,
  });

  const refreshVocab = useCallback(
    async (topicId?: string | null) => {
      if (guestModeRef.current) return null;
      const key = topicId ?? '__global__';
      try {
        const payload = await api.getVocab(topicId);
        setVocabByTopic((prev) => {
          const next = { ...prev, [key]: payload };
          if (topicId && prev.__global__) delete next.__global__;
          return next;
        });
        return payload;
      } catch (err: unknown) {
        toast(errorMessage(err, '加载词库失败'), true);
        return null;
      }
    },
    [toast],
  );

  const resetInMemoryWorkspace = useCallback(() => {
    bootstrappedRef.current = false;
    cardsLoadedRef.current = false;
    fullStreamLoadedRef.current = false;
    globalVocabRequestedRef.current = false;
    extractsByTopicRef.current.clear();
    activeTopicIdRef.current = null;
    hasSnapshotRef.current = false;
    setSnapshot(null);
    setCards([]);
    setCardsLoaded(false);
    setVocabByTopic({});
    setCustomFonts([]);
    resetUndoHistory();
    resetNavigation();
  }, [resetNavigation, resetUndoHistory]);

  const applyBootstrapPayload = useCallback(
    (payload: BootstrapPayload) => {
      const isGuest = requiresHostedSignIn(payload.auth);
      guestModeRef.current = isGuest;
      const activeId = payload.active_topic_id;
      let nextSnapshot = payload.snapshot;
      if (!isGuest && activeId) {
        extractsByTopicRef.current.set(activeId, payload.active_topic_extracts);
        nextSnapshot = {
          ...nextSnapshot,
          extracts: mergeExtractsForTopic(nextSnapshot.extracts, activeId, payload.active_topic_extracts),
        };
      }
      if (activeId) {
        const hydratedActive = nextSnapshot.topics.find((t) => t.id === activeId);
        if (hydratedActive?.body_loaded) cacheTopicBody(hydratedActive);
      }
      fullStreamLoadedRef.current = isGuest || mode === 'memory';
      setSnapshot(nextSnapshot);
      if (nextSnapshot.cards_loaded !== false) {
        setCards(nextSnapshot.cards);
        cardsLoadedRef.current = true;
        setCardsLoaded(true);
      }
      registerCustomFonts(payload.custom_fonts);
      setCustomFonts(payload.custom_fonts);
      setError(null);
      if (!isGuest) void persistWorkspaceSnapshotFromLive(nextSnapshot).catch(() => {});
      if (!bootstrappedRef.current) {
        bootstrappedRef.current = true;
        setRetention(nextSnapshot.telemetry.target_retention ?? nextSnapshot.stream.target_retention);
      }
      setLoading(false);
    },
    [cacheTopicBody, mode],
  );

  const runBootstrap = useCallback(
    async (opts?: { fromLogin?: boolean }) => {
      const wantFull = mode === 'memory';
      if (opts?.fromLogin) { setError(null); setLoading(true); }
      try {
        const payload = await api.getBootstrap({
          horizon_sec: 0,
          active_topic_id: activeTopicIdRef.current ?? readStorageString(STORAGE_KEYS.activeDocId),
          include_bodies: false,
          compact_stream: !wantFull,
          include_cards: false,
          include_extracts: false,
          stream_limit: wantFull ? STREAM_WINDOW_LIMIT : undefined,
          reading_queue_limit: READING_QUEUE_LIMIT,
        });
        applyBootstrapPayload(payload);
        return payload;
      } catch (err: unknown) {
        await hydrateOfflineFallback(err, errorMessage(err, '无法连接 Lectio 本地服务'));
        return null;
      }
    },
    [applyBootstrapPayload, hydrateOfflineFallback, mode],
  );

  const { capabilities: _authCapabilities, ...authPublic } = useAuthState({
    toast,
    onResetWorkspace: resetInMemoryWorkspace,
    onBootstrapPayload: applyBootstrapPayload,
    onAuthenticatedBootstrap: ({ fromLogin } = {}) => {
      guestModeRef.current = false;
      void runBootstrap({ fromLogin });
    },
    onGuestPreviewBootstrap: () => {
      guestModeRef.current = true;
      setError(null);
      setLoading(true);
      void runBootstrap();
    },
    onBootstrapError: (err, msg) => {
      void hydrateOfflineFallback(err, msg);
    },
  });
  guestModeRef.current = requiresHostedSignIn(authPublic.authStatus);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = theme === 'auto' ? (mq.matches ? 'dark' : 'light') : theme;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    if (!urlThemeRef.current) writeStorageString(STORAGE_KEYS.theme, theme);
    if (theme !== 'auto') return;
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  const readFontFamily: ReadFontFamily = readFontFamilyOverride ?? snapshot?.telemetry?.read_font_family ?? 'serif';
  const readFontCustomFamily: string = readFontCustomFamilyOverride ?? snapshot?.telemetry?.read_font_custom_family ?? '';

  useEffect(() => {
    const tel = snapshot?.telemetry;
    if (!tel) return;
    const root = document.documentElement;
    root.style.setProperty('--read-size', `${tel.read_font_size}px`);
    root.style.setProperty('--read-leading', String(tel.read_leading));
    root.style.setProperty('--ui-scale', String(tel.ui_font_scale));
  }, [snapshot?.telemetry?.read_font_size, snapshot?.telemetry?.read_leading, snapshot?.telemetry?.ui_font_scale]);

  useEffect(() => {
    applyReadingFont(readFontFamily, readFontCustomFamily, customFonts);
  }, [customFonts, readFontCustomFamily, readFontFamily]);

  const setTheme = useCallback((next: ThemeMode) => {
    urlThemeRef.current = false;
    setThemeState(next);
  }, []);

  const setReadFontFamily = useCallback(
    async (family: ReadFontFamily, customFamily?: string) => {
      const resolvedCustom = customFamily !== undefined ? customFamily : readFontCustomFamily;
      setReadFontFamilyOverride(family);
      if (customFamily !== undefined) setReadFontCustomFamilyOverride(customFamily);
      applyReadingFont(family, resolvedCustom, customFonts);
      writeStorageString(STORAGE_KEYS.readFont, family);
      if (customFamily !== undefined) writeStorageString(STORAGE_KEYS.readFontCustom, customFamily);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              telemetry: {
                ...prev.telemetry,
                read_font_family: family,
                ...(customFamily !== undefined ? { read_font_custom_family: customFamily } : {}),
              },
            }
          : prev,
      );
      try {
        await api.updateSettings({
          read_font_family: family,
          ...(customFamily !== undefined ? { read_font_custom_family: customFamily } : {}),
        });
      } catch {
      }
    },
    [customFonts, readFontCustomFamily],
  );

  const activeHookTopicId = snapshot?.telemetry?.active_hook_topic_id ?? null;

  const setActiveHookTopicId = useCallback(
    async (topicId: string | null) => {
      setSnapshot((prev) => (prev ? { ...prev, telemetry: { ...prev.telemetry, active_hook_topic_id: topicId } } : prev));
      try {
        await api.updateSettings({ active_hook_topic_id: topicId });
        if (topicId) {
          const target = snapshot?.topics.find((t) => t.id === topicId);
          toast(`已将「${target?.title ?? '该节点'}」设为默认挂接点 (Hook)`);
        } else {
          toast('已取消默认挂接点 (Hook)');
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '更新默认挂接点失败'), true);
        void refreshSnapshot();
      }
    },
    [refreshSnapshot, snapshot?.topics, toast],
  );

  const importTextbook = useCallback(async () => {
    try {
      const res = await api.importTextbook();
      setSnapshot(res.snapshot);
      setVocabByTopic({});
      if (res.snapshot.cards_loaded !== false) {
        setCards(res.snapshot.cards);
        cardsLoadedRef.current = true;
        setCardsLoaded(true);
      } else if (cardsLoadedRef.current) {
        void refreshCards();
      }
      const firstChapter =
        res.snapshot.topics.find((t) => !t.is_folder && t.parent_id === res.root_topic_id) ??
        res.snapshot.topics.find((t) => !t.is_folder && (t.title.includes('第 1 课') || t.title.includes('第 1 章')));
      if (firstChapter) focusTopicInReader(firstChapter.id, firstChapter.title);
      const addedTotal = res.added_topics + res.added_cards + res.added_notes + res.added_vocab;
      toast(
        addedTotal > 0
          ? `已导入实战教科书与 NYU 分析哲学原著库：+${res.added_topics} 篇 · +${res.added_cards} 卡 · +${res.added_vocab} 词`
          : '实战教科书与 NYU 分析哲学原著库已在库中，已为您定位第 1 课',
      );
      return res;
    } catch (err: unknown) {
      toast(errorMessage(err, '导入教科书失败'), true);
      return null;
    }
  }, [focusTopicInReader, refreshCards, toast]);

  useEffect(() => {
    if (mode !== 'whiteboard' || cardsLoadedRef.current) return;
    void refreshCards();
  }, [mode, refreshCards]);

  useEffect(() => {
    if (mode !== 'lexicon' || vocabByTopic.__global__ || globalVocabRequestedRef.current) return;
    globalVocabRequestedRef.current = true;
    void refreshVocab(null).finally(() => { globalVocabRequestedRef.current = false; });
  }, [mode, refreshVocab, vocabByTopic.__global__]);

  const patchTopicOptimistic = useCallback(
    async (topicId: string, patch: TopicPatch, opts?: { keepalive?: boolean; reload?: boolean }) => {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              topics: prev.topics.map((t) => (t.id === topicId ? { ...t, ...patch } : t)),
              reading_queue: prev.reading_queue.map((t) => (t.id === topicId ? { ...t, ...patch } : t)),
            }
          : prev,
      );
      if (patch.title !== undefined) syncOpenDocTitle(topicId, patch.title);
      const updated = await api.updateTopic(topicId, patch, opts);
      cacheTopicBody(updated);
      setSnapshot((prev) => {
        if (!prev) return prev;
        const meta = { ...updated, body: '' };
        return {
          ...prev,
          topics: prev.topics.map((t) => (t.id === topicId ? meta : t)),
          reading_queue: prev.reading_queue.map((t) => (t.id === topicId ? meta : t)),
        };
      });
      if (opts?.reload !== false) await refreshSnapshot();
      return updated;
    },
    [cacheTopicBody, refreshSnapshot, syncOpenDocTitle],
  );

  const createTopic = useCallback(
    async (input: { title: string; body: string; parent_id?: string | null; priority?: number; is_folder?: boolean; is_concept?: boolean; use_hook?: boolean }) => {
      const created = await api.createTopic(input);
      if (!created.is_folder) cacheTopicBody(created);
      await refreshSnapshot();
      return created;
    },
    [cacheTopicBody, refreshSnapshot],
  );

  const duplicateTopic = useCallback(
    async (id: string, asChild = true) => {
      const copy = await api.duplicateTopic(id, { as_child: asChild });
      if (!copy.is_folder) cacheTopicBody(copy);
      await refreshSnapshot();
      toast(`已复制「${copy.title}」`, { action: { label: '撤销', onClick: () => void triggerUndoRef.current?.() } });
      return copy;
    },
    [cacheTopicBody, refreshSnapshot, toast, triggerUndoRef],
  );

  const moveTopic = useCallback(
    async (id: string, parentId: string | null, placement?: { beforeId?: string | null; afterId?: string | null }) => {
      await api.moveTopic(id, { parent_id: parentId, before_id: placement?.beforeId ?? null, after_id: placement?.afterId ?? null });
      await refreshSnapshot();
      toast(
        placement?.beforeId || placement?.afterId ? '已在同级重新排序' : parentId ? '已移动到文件夹' : '已移回根目录',
        { action: { label: '撤销', onClick: () => void triggerUndoRef.current?.() } },
      );
    },
    [refreshSnapshot, toast, triggerUndoRef],
  );

  const deleteTopic = useCallback(
    async (id: string, opts?: { cascade?: boolean }) => {
      const res = await api.deleteTopic(id, opts);
      removeOpenDoc(id);
      await refreshSnapshot();
      toast(
        opts?.cascade && (res.deleted_count ?? 1) > 1
          ? `已移入垃圾箱（共 ${res.deleted_count} 个节点）`
          : '已移入垃圾箱（子级已保留并上移）',
        { action: { label: '撤销', onClick: () => void triggerUndoRef.current?.() } },
      );
    },
    [refreshSnapshot, removeOpenDoc, toast, triggerUndoRef],
  );

  const streamScopeKey =
    reviewScope?.kind === 'subset' || reviewScope?.kind === 'neural' ? '' : reviewScope?.id ?? '';
  const streamQueryRef = useRef(`${horizonSec}|${retention}|${streamScopeKey}`);
  useEffect(() => {
    const key = `${horizonSec}|${retention}|${streamScopeKey}`;
    if (streamQueryRef.current === key) return;
    streamQueryRef.current = key;
    if (!bootstrappedRef.current || guestModeRef.current) return;
    let alive = true;
    const t = window.setTimeout(() => {
      void api
        .getStream({ horizon_sec: horizonSec, target_retention: retention, include_unseen: true, topic_id: streamScopeKey || null, stream_limit: STREAM_WINDOW_LIMIT })
        .then((nextStream) => {
          if (!alive) return;
          fullStreamLoadedRef.current = true;
          setSnapshot((prev) => (prev ? { ...prev, stream: nextStream } : prev));
        })
        .catch((err: unknown) => {
          if (alive) toast(errorMessage(err, '刷新记忆流失败'), true);
        });
    }, 100);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [horizonSec, retention, streamScopeKey, toast]);

  const activeVocab: VocabPayload | null = activeTopic ? vocabByTopic[activeTopic.id] ?? null : vocabByTopic.__global__ ?? null;

  const openGuestPreviewTopic = useCallback((topic: WorkspaceSnapshot['topics'][number]) => {
    cacheTopicBody(topic);
    setSnapshot((prev) => prev ? { ...prev, topics: [topic, ...prev.topics.filter((t) => t.id !== topic.id)], reading_queue: [topic, ...prev.reading_queue.filter((t) => t.id !== topic.id)] } : prev);
    navPublic.openTopic(topic.id); navPublic.setMode('read');
  }, [cacheTopicBody, navPublic]);

  return {
    ...authPublic, ...navPublic, ...undoPublic,
    snapshot, setSnapshot, applyAuthoritativeSnapshot,
    cards, cardsLoaded, cardsLoading,
    vocab: activeVocab, globalVocab: vocabByTopic.__global__ ?? null,
    loading, error, retention, setRetention, horizonSec, setHorizonSec,
    theme, setTheme, readFontFamily, readFontCustomFamily, customFonts,
    setReadFontFamily, refreshCustomFonts, activeHookTopicId, setActiveHookTopicId,
    importTextbook, refreshSnapshot, refreshCards, refreshVocab,
    patchTopicOptimistic, createTopic, duplicateTopic, moveTopic, deleteTopic, openGuestPreviewTopic,
  };
}

export type SymbioteStoreHandle = ReturnType<typeof useStore>;
