import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PosTag, Topic, VocabDictHint, VocabPayload, VocabWord } from '../../../shared/types.ts';
import {
  findSentence,
  normalizeWord,
  selectionWord,
  stripMarkdownForVocab,
  tokenizeLearnableWords,
} from '../../../shared/vocab.ts';
import { api } from '../../api/client.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import { extractSentenceFromBlockRange } from '../../lib/domTextMap.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { scrollBehavior } from '../../ui/motion.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  buildOrderedVocabWords,
  computeVocabPositionLabel,
  filterStudyWords,
  isWordInteractive,
  pickNextStudyWord,
} from './readingVocabModel.ts';
import { usePosHighlights } from './usePosHighlights.ts';
import {
  findWordRangeInProse,
  isCapitalizedOrCodeIdentifier,
  isIgnoredUnseenProperNoun,
  isPredominantlyCjk,
  supportsVocabHighlights,
  useVocabHighlights,
} from './useVocabHighlights.ts';
import type { VocabSavePatch } from './VocabPopover.tsx';

type VocabDictModule = typeof import('../../../shared/vocabDict.ts');

let cachedVocabDict: VocabDictModule | null = null;
let vocabDictPromise: Promise<VocabDictModule> | null = null;

export function loadVocabDict(): Promise<VocabDictModule> {
  if (cachedVocabDict) return Promise.resolve(cachedVocabDict);
  if (!vocabDictPromise) {
    vocabDictPromise = import('../../../shared/vocabDict.ts')
      .then((mod) => {
        cachedVocabDict = mod;
        return mod;
      })
      .catch((err) => {
        vocabDictPromise = null;
        throw err;
      });
  }
  return vocabDictPromise;
}

function lookupOfflineDictCached(rawWord: string): VocabDictHint | null {
  return cachedVocabDict ? cachedVocabDict.lookupOfflineDict(rawWord) : null;
}

function resolveAnchorAndSentence(
  topic: Topic,
  blocks: readonly string[],
  proseEl: HTMLDivElement | null,
  word: string,
  rect: DOMRect | null,
  blockUid: string | null,
  options?: { locateInProse?: boolean; sentence?: string | null },
): { finalRect: DOMRect; resolvedBlockUid: string | null; resolvedSentence: string | null } {
  let anchorRect = rect;
  let resolvedBlockUid = blockUid;
  let resolvedSentence = options?.sentence?.trim() || null;

  if (options?.locateInProse || !anchorRect) {
    const hit = findWordRangeInProse(proseEl, word, blockUid);
    if (hit) {
      hit.blockEl?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      const liveRect = hit.range.getBoundingClientRect();
      if (liveRect.width > 0 || liveRect.height > 0) anchorRect = liveRect;
      resolvedBlockUid = hit.blockUid ?? resolvedBlockUid;
      if (!resolvedSentence && hit.blockEl) {
        const candidate = extractSentenceFromBlockRange(hit.blockEl, hit.range, word);
        if (candidate && normalizeWord(candidate) !== normalizeWord(word)) resolvedSentence = candidate;
      }
    }
  }

  if (!resolvedSentence && resolvedBlockUid) {
    const matchedBlock = topic.blocks?.find((b) => b.uid === resolvedBlockUid);
    const blockText =
      matchedBlock && typeof blocks[matchedBlock.ord] === 'string'
        ? blocks[matchedBlock.ord]
        : (matchedBlock?.text ?? '');
    if (blockText) resolvedSentence = findSentence(blockText, normalizeWord(word));
  }

  const fallbackX = typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.42) : 320;
  const fallbackY = typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.34) : 220;
  return {
    finalRect: anchorRect ?? new DOMRect(fallbackX, fallbackY, 64, 22),
    resolvedBlockUid,
    resolvedSentence,
  };
}

export interface VocabPopoverTarget {
  word: string;
  entry: VocabWord | null;
  sentence: string | null;
  dictHint: VocabDictHint | null;
  loadingDict?: boolean;
  x: number;
  y: number;
  anchorTop: number;
  blockUid: string | null;
}

export interface UseReadingVocabOptions {
  topic: Topic | null;
  hasActiveCard: boolean;
  bodyDraft: string;
  blocks: readonly string[];
  vocab: VocabPayload | null;
  showUnseenVocab: boolean;
  posHighlightEnabled: boolean;
  posEnabledTags: readonly PosTag[];
  editingBlock: number | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  proseRef: RefObject<HTMLDivElement | null>;
  onUpdateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  onRefreshVocab: (topicId: string) => Promise<VocabPayload | null>;
  onRefreshSnapshot: () => Promise<unknown>;
  onClearSelection: () => void;
  toast: ToastFn;
}

export interface ReadingVocabController {
  strippedProseText: string;
  unseenUniqueWords: string[];
  mergedDictPosMap: Record<string, string>;
  highlightSupported: boolean;
  vocabTarget: VocabPopoverTarget | null;
  displayVocabTarget: VocabPopoverTarget | null;
  vocabBusy: boolean;
  vocabPositionLabel: string | null;
  clearVocabTarget: () => void;
  toggleUnseenVocab: () => void;
  isKnownOrTrackedWord: (word: string) => boolean;
  isVocabInteractiveWord: (word: string) => boolean;
  getCachedDictHint: (text: string) => VocabDictHint | null;
  executeBatchMarkKnown: (targets: string[]) => Promise<void>;
  openVocabLookup: (
    word: string,
    rect: DOMRect | null,
    blockUid: string | null,
    options?: { locateInProse?: boolean; sentence?: string | null },
  ) => Promise<void>;
  saveVocabEntry: (
    patch: VocabSavePatch,
    overrideTarget?: { word: string; blockUid: string | null; sentence: string | null },
    updateOpenTarget?: boolean,
  ) => Promise<void>;
  createVocabCard: (meaning: string, pos?: string) => Promise<void>;
  closeVocabPopover: (pendingSave?: VocabSavePatch) => void;
  stepVocabWord: (delta: -1 | 1, pendingSave?: VocabSavePatch) => Promise<void>;
}

export function useReadingVocab(opts: UseReadingVocabOptions): ReadingVocabController {
  const {
    topic, hasActiveCard, bodyDraft, blocks, vocab, showUnseenVocab,
    posHighlightEnabled, posEnabledTags, editingBlock, scrollRef, proseRef,
    onUpdateReadingPrefs, onRefreshVocab, onRefreshSnapshot, onClearSelection, toast,
  } = opts;
  const [vocabTarget, setVocabTarget] = useState<VocabPopoverTarget | null>(null);
  const [vocabBusy, setVocabBusy] = useState(false);
  const [liveDictPosMap, setLiveDictPosMap] = useState<Record<string, string>>({});

  const dictCacheRef = useRef<Map<string, VocabDictHint>>(new Map());
  const vocabLookupSeqRef = useRef(0);
  const pendingVocabSaveRef = useRef<Promise<void> | null>(null);
  const currentTopicIdRef = useRef<string | null>(topic?.id ?? null);
  const lastVocabTargetRef = useRef<VocabPopoverTarget | null>(null);

  if (vocabTarget) lastVocabTargetRef.current = vocabTarget;
  const highlightSupported = supportsVocabHighlights();

  useEffect(() => {
    currentTopicIdRef.current = topic?.id ?? null;
    vocabLookupSeqRef.current += 1;
    setVocabTarget(null);
  }, [topic?.id]);

  const strippedProseText = useMemo(() => stripMarkdownForVocab(bodyDraft), [bodyDraft]);
  const learnableDocTokens = useMemo(() => tokenizeLearnableWords(strippedProseText), [strippedProseText]);
  const vocabStatusByNorm = useMemo(
    () => new Map((vocab?.words ?? []).map((w) => [w.normalized, w.status])),
    [vocab?.words],
  );
  const docIsPredominantlyCjk = useMemo(() => isPredominantlyCjk(strippedProseText), [strippedProseText]);
  const orderedAllWords = useMemo(
    () => buildOrderedVocabWords(learnableDocTokens, vocabStatusByNorm),
    [learnableDocTokens, vocabStatusByNorm],
  );
  const shouldSkipUnseen = useCallback(
    (item: { normalized: string; raw: string }) =>
      isIgnoredUnseenProperNoun(item.normalized) ||
      (docIsPredominantlyCjk && isCapitalizedOrCodeIdentifier(item.raw)),
    [docIsPredominantlyCjk],
  );

  const unseenUniqueWords = useMemo(
    () => filterStudyWords(orderedAllWords, vocabStatusByNorm, true, shouldSkipUnseen),
    [orderedAllWords, shouldSkipUnseen, vocabStatusByNorm],
  );
  const orderedStudyWords = useMemo(
    () => filterStudyWords(orderedAllWords, vocabStatusByNorm, false, shouldSkipUnseen),
    [orderedAllWords, shouldSkipUnseen, vocabStatusByNorm],
  );
  const fallbackStudyList = useMemo(
    () => (orderedStudyWords.length > 0 ? orderedStudyWords : (vocab?.candidates.map((c) => c.word) ?? [])),
    [orderedStudyWords, vocab?.candidates],
  );
  const unseenNormSet = useMemo(() => new Set(unseenUniqueWords.map((w) => normalizeWord(w))), [unseenUniqueWords]);
  const unseenWords = useMemo(() => (showUnseenVocab ? unseenUniqueWords : []), [showUnseenVocab, unseenUniqueWords]);
  const mergedDictPosMap = useMemo<Record<string, string>>(() => {
    const serverMap = vocab?.dict_pos_map;
    return !serverMap && Object.keys(liveDictPosMap).length === 0 ? {} : { ...(serverMap ?? {}), ...liveDictPosMap };
  }, [liveDictPosMap, vocab?.dict_pos_map]);

  useVocabHighlights({
    proseRef, words: vocab?.words ?? [], unseenWords, activeWord: vocabTarget?.word ?? null,
    showOverlay: showUnseenVocab && !hasActiveCard, posActive: posHighlightEnabled && !hasActiveCard,
    editingBlock, topicId: hasActiveCard ? null : (topic?.id ?? null), body: bodyDraft,
  });

  usePosHighlights({
    proseRef, enabled: posHighlightEnabled && !hasActiveCard, enabledTags: posEnabledTags,
    vocabWords: vocab?.words ?? [], dictPosMap: mergedDictPosMap, editingBlock,
    entityKey: topic?.id ?? null, contentVersion: bodyDraft,
  });

  const clearVocabTarget = useCallback(() => setVocabTarget(null), []);

  const toggleUnseenVocab = useCallback(() => {
    const next = !showUnseenVocab;
    onUpdateReadingPrefs({ showUnseenVocab: next });
    if (next && !highlightSupported) toast('当前浏览器暂不支持生词高亮透视，仍可直接点击生词查释义');
  }, [highlightSupported, onUpdateReadingPrefs, showUnseenVocab, toast]);

  const isKnownOrTrackedWord = useCallback(
    (word: string) => {
      const norm = normalizeWord(word);
      return Boolean(norm && vocabStatusByNorm.has(norm));
    },
    [vocabStatusByNorm],
  );

  const isVocabInteractiveWord = useCallback(
    (word: string) => isWordInteractive(word, vocabStatusByNorm, unseenNormSet),
    [unseenNormSet, vocabStatusByNorm],
  );

  const getCachedDictHint = useCallback((text: string): VocabDictHint | null => {
    const picked = selectionWord(text);
    const norm = picked ? normalizeWord(picked) : '';
    return norm ? (dictCacheRef.current.get(norm) ?? (picked ? lookupOfflineDictCached(picked) : null)) : null;
  }, []);

  const executeBatchMarkKnown = useCallback(
    async (targets: string[]) => {
      const cleaned = targets.map((w) => w.trim()).filter(Boolean);
      if (!topic || cleaned.length === 0) return;
      try {
        let totalMarked = 0;
        // pack3-l1-allow: await-in-loop (sequential SQLite batch-write chunks)
        for (let idx = 0; idx < cleaned.length; idx += 450) {
          const res = await api.batchKnownVocab({ words: cleaned.slice(idx, idx + 450), topic_id: topic.id });
          totalMarked += res.marked_count;
        }
        await onRefreshVocab(topic.id);
        toast(`已将 ${totalMarked} 个生词标为已掌握`);
      } catch (err: unknown) {
        toast(errorMessage(err, '批量标熟失败'), true);
      }
    },
    [onRefreshVocab, toast, topic],
  );

  const openVocabLookup = useCallback(
    async (
      word: string,
      rect: DOMRect | null,
      blockUid: string | null,
      options?: { locateInProse?: boolean; sentence?: string | null },
    ) => {
      if (!topic || !word.trim()) return;
      onClearSelection();
      const seq = ++vocabLookupSeqRef.current;
      const targetTopicId = topic.id;
      const isCurrent = () => vocabLookupSeqRef.current === seq && currentTopicIdRef.current === targetTopicId;
      const { finalRect, resolvedBlockUid, resolvedSentence } = resolveAnchorAndSentence(
        topic, blocks, proseRef.current, word, rect, blockUid, options,
      );

      const normKey = normalizeWord(word);
      const cachedHint = normKey ? (dictCacheRef.current.get(normKey) ?? null) : null;
      const localExistingEntry =
        (vocab?.words ?? []).find(
          (item) => item.normalized === normKey || item.lemma.toLowerCase() === word.trim().toLowerCase(),
        ) ?? null;
      const dictTask = cachedVocabDict ? null : loadVocabDict().catch(() => null);
      const immediateHint = cachedHint ?? lookupOfflineDictCached(word);
      const posRect = { x: finalRect.left, y: finalRect.bottom, anchorTop: finalRect.top };

      setVocabTarget({
        word: localExistingEntry?.lemma || word,
        entry: localExistingEntry,
        sentence: (resolvedSentence ?? findSentence(strippedProseText, normKey)) ?? localExistingEntry?.last_sentence ?? null,
        dictHint: immediateHint,
        loadingDict: !cachedHint,
        ...posRect,
        blockUid: resolvedBlockUid,
      });

      if (!immediateHint && dictTask) {
        void dictTask.then((dictMod) => {
          if (!dictMod || !isCurrent()) return;
          const offlineHint = dictMod.lookupOfflineDict(word);
          if (offlineHint) {
            setVocabTarget((prev) => (prev && prev.loadingDict && !prev.dictHint ? { ...prev, dictHint: offlineHint } : prev));
          }
        });
      }

      try {
        if (pendingVocabSaveRef.current) await pendingVocabSaveRef.current;
        const res = await api.lookupVocab(word, targetTopicId, resolvedBlockUid);
        if (!isCurrent()) return;
        const display = res.display || word;
        let resolvedHint = res.dict_hint ?? cachedHint ?? null;
        if (!resolvedHint) {
          const dictMod = cachedVocabDict ?? (dictTask ? await dictTask : null);
          if (!isCurrent()) return;
          resolvedHint = dictMod?.lookupOfflineDict(display) ?? dictMod?.lookupOfflineDict(word) ?? null;
        }
        if (resolvedHint && (resolvedHint.senses?.length || resolvedHint.glosses.length)) {
          if (normKey) dictCacheRef.current.set(normKey, resolvedHint);
          const displayNorm = normalizeWord(display);
          if (displayNorm && displayNorm !== normKey) dictCacheRef.current.set(displayNorm, resolvedHint);
          if (resolvedHint.pos && normKey) {
            const nextPos = resolvedHint.pos;
            setLiveDictPosMap((prev) => (prev[normKey] === nextPos ? prev : { ...prev, [normKey]: nextPos }));
          }
        }
        setVocabTarget({
          word: display,
          entry: res.word,
          sentence: (resolvedSentence ?? findSentence(strippedProseText, normKey)) ?? res.sentence,
          dictHint: resolvedHint,
          loadingDict: false,
          ...posRect,
          blockUid: resolvedBlockUid ?? res.block_uid,
        });
      } catch (err: unknown) {
        if (vocabLookupSeqRef.current !== seq) return;
        setVocabTarget((prev) => (prev ? { ...prev, loadingDict: false } : prev));
        toast(errorMessage(err, '查词失败'), true);
      }
    },
    [blocks, onClearSelection, proseRef, strippedProseText, toast, topic, vocab?.words],
  );

  useEffect(() => {
    if (!vocabTarget) return;
    const scroller = scrollRef.current;
    let rafId = 0;

    const syncAnchor = () => {
      rafId = 0;
      const prose = proseRef.current;
      if (!prose) return;
      const hit = findWordRangeInProse(prose, vocabTarget.word, vocabTarget.blockUid);
      if (!hit) return;
      const rect = hit.range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const box = scroller?.getBoundingClientRect();
      const popEl = document.querySelector<HTMLElement>('.vocab-pop');
      const activeInPop = Boolean(popEl && document.activeElement && popEl.contains(document.activeElement));
      if (box && popEl?.dataset.dragged !== 'true' && !activeInPop && (rect.bottom < box.top - 36 || rect.top > box.bottom + 36)) {
        setVocabTarget(null);
        return;
      }

      setVocabTarget((prev) => {
        if (!prev || prev.word !== vocabTarget.word) return prev;
        if (Math.abs(prev.x - rect.left) < 1 && Math.abs(prev.y - rect.bottom) < 1 && Math.abs(prev.anchorTop - rect.top) < 1) {
          return prev;
        }
        return { ...prev, x: rect.left, y: rect.bottom, anchorTop: rect.top };
      });
    };

    const scheduleSync = () => { if (!rafId) rafId = window.requestAnimationFrame(syncAnchor); };
    scroller?.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scroller?.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', scheduleSync);
    };
  }, [proseRef, scrollRef, vocabTarget?.word, vocabTarget?.blockUid]);

  const saveVocabEntry = useCallback(
    async (
      patch: VocabSavePatch,
      overrideTarget?: { word: string; blockUid: string | null; sentence: string | null },
      updateOpenTarget = true,
    ) => {
      const target = overrideTarget ?? vocabTarget;
      if (!topic || !target) return;
      const topicId = topic.id;
      const prevTask = pendingVocabSaveRef.current;
      setVocabBusy(true);
      const task = (async () => {
        try {
          if (prevTask) await prevTask;
          const saved = await api.upsertVocab({
            word: target.word, meaning: patch.meaning, pos: patch.pos, status: patch.status,
            level: patch.level, topic_id: topicId, block_uid: target.blockUid, sentence: target.sentence ?? undefined,
          });
          if (updateOpenTarget) {
            setVocabTarget((prev) => (prev && prev.word === target.word ? { ...prev, entry: saved } : prev));
          }
          await onRefreshVocab(topicId);
        } catch (err: unknown) {
          toast(errorMessage(err, '词条保存失败'), true);
        } finally {
          setVocabBusy(false);
        }
      })();
      pendingVocabSaveRef.current = task.finally(() => {
        if (pendingVocabSaveRef.current === task) pendingVocabSaveRef.current = null;
      });
      await task;
    },
    [onRefreshVocab, toast, topic, vocabTarget],
  );

  const createVocabCard = useCallback(
    async (meaning: string, pos?: string) => {
      if (!topic || !vocabTarget) return;
      setVocabBusy(true);
      try {
        const entry =
          vocabTarget.entry ??
          (await api.upsertVocab({
            word: vocabTarget.word, meaning, pos, status: 'learning', level: 1,
            topic_id: topic.id, block_uid: vocabTarget.blockUid, sentence: vocabTarget.sentence ?? undefined,
          }));
        const res = await api.createVocabCard(entry.id, {
          topic_id: topic.id, block_uid: vocabTarget.blockUid, sentence: vocabTarget.sentence ?? undefined, meaning,
        });
        setVocabTarget((prev) => (prev ? { ...prev, entry: res.word } : prev));
        await Promise.all([onRefreshVocab(topic.id), onRefreshSnapshot()]);
        toast(`已为「${res.word.lemma}」创建语境记忆卡`);
      } catch (err: unknown) {
        toast(errorMessage(err, '加入复习失败'), true);
      } finally {
        setVocabBusy(false);
      }
    },
    [onRefreshSnapshot, onRefreshVocab, toast, topic, vocabTarget],
  );

  const closeVocabPopover = useCallback(
    (pendingSave?: VocabSavePatch) => {
      const snap = vocabTarget;
      setVocabTarget(null);
      if (pendingSave && snap) void saveVocabEntry(pendingSave, snap, false);
    },
    [saveVocabEntry, vocabTarget],
  );

  const stepVocabWord = useCallback(
    async (delta: -1 | 1, pendingSave?: VocabSavePatch) => {
      const snap = vocabTarget;
      if (pendingSave && snap) await saveVocabEntry(pendingSave, snap, true);
      const nextWord = pickNextStudyWord({
        orderedAllWords, orderedStudyWords, fallbackStudyList,
        currentWord: snap?.word ?? null, delta, pendingStatus: pendingSave?.status,
      });
      if (!nextWord) {
        toast('本文生词与学习中词条已全部掌握');
        return;
      }
      void openVocabLookup(nextWord, null, null, { locateInProse: true });
    },
    [fallbackStudyList, openVocabLookup, orderedAllWords, orderedStudyWords, saveVocabEntry, toast, vocabTarget],
  );

  const vocabPositionLabel = useMemo(
    () => computeVocabPositionLabel(vocabTarget?.word, fallbackStudyList),
    [fallbackStudyList, vocabTarget?.word],
  );

  return {
    strippedProseText, unseenUniqueWords, mergedDictPosMap, highlightSupported,
    vocabTarget, displayVocabTarget: vocabTarget ?? lastVocabTargetRef.current,
    vocabBusy, vocabPositionLabel, clearVocabTarget, toggleUnseenVocab,
    isKnownOrTrackedWord, isVocabInteractiveWord, getCachedDictHint, executeBatchMarkKnown,
    openVocabLookup, saveVocabEntry, createVocabCard, closeVocabPopover, stepVocabWord,
  };
}
