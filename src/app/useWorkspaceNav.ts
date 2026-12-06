import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Topic, WorkspaceSnapshot } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import {
  loadRecentVisits,
  pushRecentItem,
  saveRecentVisits,
  type RecentVisitItem,
} from '../lib/moduleEnhancements.ts';
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  STORAGE_KEYS,
  writeStorageJson,
  writeStorageString,
} from '../lib/storage.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { resolveWorkspaceHash } from './moduleRegistry.ts';
import type {
  CardOpenMode,
  MemorySubMode,
  ReviewScope,
  SystemDataSubTab,
  SystemTab,
  WorkspaceMode,
} from './workspaceTypes.ts';

export interface OpenDocTab {
  topicId: string;
  title: string;
}

export interface UseWorkspaceNavOptions {
  snapshot: WorkspaceSnapshot | null;
  cards: Card[];
  cardsLoaded: boolean;
  cardsLoading: boolean;
  refreshCards: () => Promise<Card[]>;
  toast: ToastFn;
}

function initialModeFromHash(): WorkspaceMode {
  return resolveWorkspaceHash(window.location.hash);
}

function loadOpenDocs(): OpenDocTab[] {
  const parsed = readStorageJson<unknown>(STORAGE_KEYS.openDocs);
  if (Array.isArray(parsed)) {
    return parsed.filter(
      (d): d is OpenDocTab =>
        Boolean(d && typeof d === 'object' && typeof (d as OpenDocTab).topicId === 'string'),
    );
  }
  return [];
}

function loadActiveDocId(): string | null {
  return readStorageString(STORAGE_KEYS.activeDocId);
}

export function useWorkspaceNav({
  snapshot,
  cards,
  cardsLoaded,
  cardsLoading,
  refreshCards,
  toast,
}: UseWorkspaceNavOptions) {
  const [mode, setModeState] = useState<WorkspaceMode>(initialModeFromHash);
  const [memorySubMode, setMemorySubMode] = useState<MemorySubMode>('stream');
  const [systemTab, setSystemTab] = useState<SystemTab>('appearance');
  const [systemDataSubTab, setSystemDataSubTab] = useState<SystemDataSubTab>('vault');
  const [openDocs, setOpenDocs] = useState<OpenDocTab[]>(loadOpenDocs);
  const [recentVisits, setRecentVisits] = useState<RecentVisitItem[]>(loadRecentVisits);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(loadActiveDocId);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [cardOpenState, setCardOpenState] = useState<{ mode: CardOpenMode; seq: number }>({
    mode: 'read',
    seq: 0,
  });
  const [topicEditRequest, setTopicEditRequest] = useState<{
    topicId: string;
    seq: number;
  } | null>(null);
  const [reviewScope, setReviewScope] = useState<ReviewScope | null>(null);
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null);
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [focusReviewCard, setFocusReviewCard] = useState<Card | null>(null);
  const [topicBodies, setTopicBodies] = useState<
    Record<string, { body: string; updated_at: number }>
  >({});
  const bodyFetchRef = useRef<string | null>(null);

  const setMode = useCallback((next: WorkspaceMode) => {
    setModeState(next);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, '', `#${next}`);
    }
  }, []);

  useEffect(() => {
    const onHash = () => setModeState(initialModeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Persist open docs + active doc
  useEffect(() => {
    writeStorageJson(STORAGE_KEYS.openDocs, openDocs);
    if (activeTopicId) writeStorageString(STORAGE_KEYS.activeDocId, activeTopicId);
    else removeStorageKey(STORAGE_KEYS.activeDocId);
  }, [openDocs, activeTopicId]);

  // Prune deleted topics & notes from openDocs and recentVisits
  useEffect(() => {
    if (!snapshot) return;
    const topicIds = new Set(snapshot.topics.map((t) => t.id));
    const noteIds = new Set(snapshot.notes.map((n) => n.id));
    setOpenDocs((prev) => {
      const next = prev.filter((d) => topicIds.has(d.topicId));
      return next.length === prev.length ? prev : next;
    });
    setRecentVisits((prev) => {
      const next = prev.filter((item) =>
        item.kind === 'topic' ? topicIds.has(item.id) : noteIds.has(item.id),
      );
      if (next.length !== prev.length) saveRecentVisits(next);
      return next.length === prev.length ? prev : next;
    });
    if (activeTopicId && !topicIds.has(activeTopicId)) {
      const fallback =
        snapshot.reading_queue[0]?.id ?? snapshot.topics.find((t) => !t.is_folder)?.id ?? null;
      setActiveTopicId(fallback);
    } else if (!activeTopicId) {
      const fallback =
        snapshot.reading_queue[0]?.id ?? snapshot.topics.find((t) => !t.is_folder)?.id ?? null;
      if (fallback) setActiveTopicId(fallback);
    }
  }, [snapshot, activeTopicId]);

  const recordVisit = useCallback((kind: 'topic' | 'note', id: string, title: string) => {
    setRecentVisits((prev) => {
      const next = pushRecentItem(prev, { kind, id, title });
      saveRecentVisits(next);
      return next;
    });
  }, []);

  const openTopic = useCallback(
    (topicId: string, titleHint?: string) => {
      const found = snapshot?.topics.find((t) => t.id === topicId);
      if (found?.is_folder) return;
      const title = found?.title ?? titleHint ?? '未命名文档';
      setOpenDocs((prev) =>
        prev.some((d) => d.topicId === topicId) ? prev : [...prev, { topicId, title }],
      );
      recordVisit('topic', topicId, title);
      setActiveCardId(null);
      setActiveTopicId(topicId);
      setMode('read');
    },
    [recordVisit, snapshot?.topics, setMode],
  );

  const focusTopicInReader = useCallback(
    (topicId: string, title: string) => {
      setOpenDocs((prev) =>
        prev.some((d) => d.topicId === topicId) ? prev : [...prev, { topicId, title }],
      );
      setActiveCardId(null);
      setActiveTopicId(topicId);
      setMode('read');
    },
    [setMode],
  );

  const syncOpenDocTitle = useCallback((topicId: string, title: string) => {
    setOpenDocs((prev) =>
      prev.map((d) => (d.topicId === topicId ? { ...d, title: title || d.title } : d)),
    );
  }, []);

  const removeOpenDoc = useCallback((topicId: string) => {
    setOpenDocs((prev) => prev.filter((d) => d.topicId !== topicId));
  }, []);

  const closeDocTab = useCallback(
    (topicId: string) => {
      const idx = openDocs.findIndex((d) => d.topicId === topicId);
      const next = openDocs.filter((d) => d.topicId !== topicId);
      setOpenDocs(next);
      if (activeTopicId === topicId) {
        const fallback =
          next[Math.min(idx, next.length - 1)]?.topicId ?? snapshot?.reading_queue[0]?.id ?? null;
        setActiveTopicId(fallback);
      }
    },
    [activeTopicId, openDocs, snapshot?.reading_queue],
  );

  const reorderDocTabs = useCallback((fromTopicId: string, toTopicId: string) => {
    if (fromTopicId === toTopicId) return;
    setOpenDocs((prev) => {
      const fromIdx = prev.findIndex((d) => d.topicId === fromTopicId);
      const toIdx = prev.findIndex((d) => d.topicId === toTopicId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved!);
      return next;
    });
  }, []);

  const openNote = useCallback(
    (noteId: string) => {
      const found = snapshot?.notes.find((n) => n.id === noteId);
      if (found) {
        recordVisit('note', noteId, found.title);
        if (found.topic_id) {
          setActiveCardId(null);
          setActiveTopicId(found.topic_id);
        }
      }
      setFocusedNoteId(noteId);
      setMode('read');
    },
    [recordVisit, setMode, snapshot?.notes],
  );

  const openCard = useCallback(
    (cardId?: string, initialMode: CardOpenMode = 'read') => {
      if (cardId) {
        setActiveCardId(cardId);
        setCardOpenState((prev) => ({ mode: initialMode, seq: prev.seq + 1 }));
        setMode('read');
        if (!cards.some((card) => card.id === cardId)) {
          void refreshCards();
        }
        return;
      }
      setMode('memory');
    },
    [cards, refreshCards, setMode],
  );

  const editTopic = useCallback(
    (topicId: string) => {
      openTopic(topicId);
      setTopicEditRequest((prev) => ({ topicId, seq: (prev?.seq ?? 0) + 1 }));
    },
    [openTopic],
  );

  const practiceCard = useCallback(
    (card: Card) => {
      setFocusReviewCard(card);
      setMemorySubMode('stream');
      setMode('memory');
    },
    [setMode],
  );

  const cacheTopicBody = useCallback((topic: Topic) => {
    setTopicBodies((prev) => ({
      ...prev,
      [topic.id]: { body: topic.body, updated_at: topic.updated_at },
    }));
  }, []);

  const clearTopicBodies = useCallback(() => {
    setTopicBodies({});
  }, []);

  const resetNavigation = useCallback(() => {
    setTopicBodies({});
    setOpenDocs([]);
    setActiveTopicId(null);
    setActiveCardId(null);
    setReviewScope(null);
    setFocusedNoteId(null);
    setFocusedCardId(null);
    setFocusReviewCard(null);
    setSystemTab('appearance');
    removeStorageKey(STORAGE_KEYS.openDocs);
    removeStorageKey(STORAGE_KEYS.activeDocId);
  }, []);

  // Active topic resolution with lazy body hydration
  const activeTopic: Topic | null = useMemo(() => {
    if (!snapshot) return null;
    const base =
      snapshot.topics.find((t) => t.id === activeTopicId && !t.is_folder) ??
      snapshot.reading_queue[0] ??
      snapshot.topics.find((t) => !t.is_folder) ??
      null;
    if (!base) return null;
    const cached = topicBodies[base.id];
    if (!cached || cached.updated_at !== base.updated_at) return base;
    return { ...base, body: cached.body, body_loaded: true };
  }, [snapshot, activeTopicId, topicBodies]);

  useEffect(() => {
    if (mode !== 'read' || !activeTopic) return;
    const cached = topicBodies[activeTopic.id];
    const hasInlineBody = activeTopic.body_loaded === true && activeTopic.body.length > 0;
    const needsBody =
      !hasInlineBody &&
      (activeTopic.body_loaded === false || !cached || cached.updated_at !== activeTopic.updated_at);
    if (!needsBody) return;
    const fetchKey = `${activeTopic.id}:${activeTopic.updated_at}:${activeTopic.body_loaded === false ? '0' : '1'}`;
    if (bodyFetchRef.current === fetchKey) return;
    bodyFetchRef.current = fetchKey;
    let cancelled = false;
    api
      .getTopic(activeTopic.id)
      .then((full) => {
        if (cancelled) return;
        setTopicBodies((prev) => ({
          ...prev,
          [full.id]: { body: full.body, updated_at: full.updated_at },
        }));
      })
      .catch((err: unknown) => {
        bodyFetchRef.current = null;
        if (!cancelled) toast(errorMessage(err, '正文加载失败'), true);
      });
    return () => {
      cancelled = true;
      if (bodyFetchRef.current === fetchKey) bodyFetchRef.current = null;
    };
  }, [mode, activeTopic, topicBodies, toast]);

  const activeCard: Card | null = useMemo(
    () => (activeCardId ? cards.find((card) => card.id === activeCardId) ?? null : null),
    [activeCardId, cards],
  );

  useEffect(() => {
    if (!activeCardId || cardsLoading) return;
    if ((cardsLoaded || snapshot?.cards_loaded) && !cards.some((card) => card.id === activeCardId)) {
      setActiveCardId(null);
    }
  }, [activeCardId, cards, cardsLoaded, cardsLoading, snapshot?.cards_loaded]);

  return {
    activeTopic,
    activeCardId,
    setActiveCardId,
    activeCard,
    cardOpenMode: cardOpenState.mode,
    cardOpenSeq: cardOpenState.seq,
    topicEditRequest,
    mode,
    setMode,
    memorySubMode,
    setMemorySubMode,
    systemTab,
    setSystemTab,
    systemDataSubTab,
    setSystemDataSubTab,
    openDocs,
    recentVisits,
    activeTopicId,
    setActiveTopicId,
    openTopic,
    editTopic,
    closeDocTab,
    reorderDocTabs,
    openNote,
    openCard,
    practiceCard,
    reviewScope,
    setReviewScope,
    focusedNoteId,
    setFocusedNoteId,
    focusedCardId,
    setFocusedCardId,
    focusReviewCard,
    setFocusReviewCard,
    cacheTopicBody,
    clearTopicBodies,
    focusTopicInReader,
    syncOpenDocTitle,
    removeOpenDoc,
    resetNavigation,
  };
}
