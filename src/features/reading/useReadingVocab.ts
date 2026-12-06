import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PosTag, Topic, VocabDictHint, VocabPayload, VocabWord } from '../../../shared/types.ts';
import {
  findSentence,
  isStopword,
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
    overrideTarget?: {
      word: string;
      blockUid: string | null;
      sentence: string | null;
    },
    updateOpenTarget?: boolean,
  ) => Promise<void>;
  createVocabCard: (meaning: string, pos?: string) => Promise<void>;
  closeVocabPopover: (pendingSave?: VocabSavePatch) => void;
  stepVocabWord: (delta: -1 | 1, pendingSave?: VocabSavePatch) => Promise<void>;
}

export function useReadingVocab({
  topic,
  hasActiveCard,
  bodyDraft,
  blocks,
  vocab,
  showUnseenVocab,
  posHighlightEnabled,
  posEnabledTags,
  editingBlock,
  scrollRef,
  proseRef,
  onUpdateReadingPrefs,
  onRefreshVocab,
  onRefreshSnapshot,
  onClearSelection,
  toast,
}: UseReadingVocabOptions): ReadingVocabController {
  const [vocabTarget, setVocabTarget] = useState<VocabPopoverTarget | null>(null);
  const [vocabBusy, setVocabBusy] = useState(false);
  const [liveDictPosMap, setLiveDictPosMap] = useState<Record<string, string>>({});

  const dictCacheRef = useRef<Map<string, VocabDictHint>>(new Map());
  const vocabLookupSeqRef = useRef(0);
  const pendingVocabSaveRef = useRef<Promise<void> | null>(null);
  const currentTopicIdRef = useRef<string | null>(topic?.id ?? null);
  const lastVocabTargetRef = useRef<VocabPopoverTarget | null>(null);

  if (vocabTarget) {
    lastVocabTargetRef.current = vocabTarget;
  }

  const highlightSupported = supportsVocabHighlights();

  useEffect(() => {
    currentTopicIdRef.current = topic?.id ?? null;
    vocabLookupSeqRef.current += 1;
    setVocabTarget(null);
  }, [topic?.id]);

  const strippedProseText = useMemo(
    () => stripMarkdownForVocab(bodyDraft),
    [bodyDraft],
  );

  const learnableDocTokens = useMemo(
    () => tokenizeLearnableWords(strippedProseText),
    [strippedProseText],
  );

  const vocabStatusByNorm = useMemo(
    () => new Map((vocab?.words ?? []).map((w) => [w.normalized, w.status])),
    [vocab?.words],
  );

  const docIsPredominantlyCjk = useMemo(
    () => isPredominantlyCjk(strippedProseText),
    [strippedProseText],
  );

  const orderedAllWords = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ normalized: string; raw: string }> = [];
    for (const tok of learnableDocTokens) {
      if (!/\p{L}/u.test(tok.normalized)) continue;
      const explicit = vocabStatusByNorm.get(tok.normalized);
      if (!explicit && isStopword(tok.normalized)) continue;
      if (seen.has(tok.normalized)) continue;
      seen.add(tok.normalized);
      out.push({ normalized: tok.normalized, raw: tok.raw });
    }
    return out;
  }, [learnableDocTokens, vocabStatusByNorm]);

  const unseenUniqueWords = useMemo(() => {
    const out: string[] = [];
    for (const item of orderedAllWords) {
      const st = vocabStatusByNorm.get(item.normalized);
      if (st === 'known' || st === 'learning' || st === 'ignored') continue;
      if (!st) {
        if (isIgnoredUnseenProperNoun(item.normalized)) continue;
        if (docIsPredominantlyCjk && isCapitalizedOrCodeIdentifier(item.raw)) continue;
      }
      out.push(item.raw);
    }
    return out;
  }, [docIsPredominantlyCjk, orderedAllWords, vocabStatusByNorm]);

  const orderedStudyWords = useMemo(() => {
    const out: string[] = [];
    for (const item of orderedAllWords) {
      const st = vocabStatusByNorm.get(item.normalized);
      if (st === 'known' || st === 'ignored') continue;
      if (!st) {
        if (isIgnoredUnseenProperNoun(item.normalized)) continue;
        if (docIsPredominantlyCjk && isCapitalizedOrCodeIdentifier(item.raw)) continue;
      }
      out.push(item.raw);
    }
    return out;
  }, [docIsPredominantlyCjk, orderedAllWords, vocabStatusByNorm]);

  const unseenNormSet = useMemo(
    () => new Set(unseenUniqueWords.map((w) => normalizeWord(w))),
    [unseenUniqueWords],
  );

  const unseenWords = useMemo(
    () => (showUnseenVocab ? unseenUniqueWords : []),
    [showUnseenVocab, unseenUniqueWords],
  );

  const mergedDictPosMap = useMemo<Record<string, string>>(() => {
    const serverMap = vocab?.dict_pos_map;
    if (!serverMap && Object.keys(liveDictPosMap).length === 0) return {};
    return { ...(serverMap ?? {}), ...liveDictPosMap };
  }, [liveDictPosMap, vocab?.dict_pos_map]);

  useVocabHighlights({
    proseRef,
    words: vocab?.words ?? [],
    unseenWords,
    activeWord: vocabTarget?.word ?? null,
    showOverlay: showUnseenVocab && !hasActiveCard,
    posActive: posHighlightEnabled && !hasActiveCard,
    editingBlock,
    topicId: hasActiveCard ? null : (topic?.id ?? null),
    body: bodyDraft,
  });

  usePosHighlights({
    proseRef,
    enabled: posHighlightEnabled && !hasActiveCard,
    enabledTags: posEnabledTags,
    vocabWords: vocab?.words ?? [],
    dictPosMap: mergedDictPosMap,
    editingBlock,
    entityKey: topic?.id ?? null,
    contentVersion: bodyDraft,
  });

  const clearVocabTarget = useCallback(() => {
    setVocabTarget(null);
  }, []);

  const toggleUnseenVocab = useCallback(() => {
    const next = !showUnseenVocab;
    onUpdateReadingPrefs({ showUnseenVocab: next });
    if (next && !highlightSupported) {
      toast('当前浏览器暂不支持生词高亮透视，仍可直接点击生词查释义');
    }
  }, [highlightSupported, onUpdateReadingPrefs, showUnseenVocab, toast]);

  const isKnownOrTrackedWord = useCallback(
    (word: string) => {
      const norm = normalizeWord(word);
      return Boolean(norm && vocabStatusByNorm.has(norm));
    },
    [vocabStatusByNorm],
  );

  const isVocabInteractiveWord = useCallback(
    (word: string) => {
      const norm = normalizeWord(word);
      if (!norm) return false;
      const status = vocabStatusByNorm.get(norm);
      if (status === 'learning' || status === 'new') return true;
      if (status === 'known' || status === 'ignored') return false;
      return unseenNormSet.has(norm);
    },
    [unseenNormSet, vocabStatusByNorm],
  );

  const getCachedDictHint = useCallback((text: string): VocabDictHint | null => {
    const picked = selectionWord(text);
    const norm = picked ? normalizeWord(picked) : '';
    if (!norm) return null;
    return dictCacheRef.current.get(norm) ?? (picked ? lookupOfflineDictCached(picked) : null);
  }, []);

  const executeBatchMarkKnown = useCallback(
    async (targets: string[]) => {
      if (!topic || targets.length === 0) return;
      try {
        let totalMarked = 0;
        const chunkSize = 450;
        // pack3-l1-allow: await-in-loop (sequential SQLite batch-write chunks)
        for (let idx = 0; idx < targets.length; idx += chunkSize) {
          const chunk = targets.slice(idx, idx + chunkSize);
          const res = await api.batchKnownVocab({ words: chunk, topic_id: topic.id });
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
      if (!topic) return;
      onClearSelection();
      const seq = ++vocabLookupSeqRef.current;
      const targetTopicId = topic.id;

      let anchorRect = rect;
      let resolvedBlockUid = blockUid;
      let resolvedSentence = options?.sentence?.trim() || null;
      if (options?.locateInProse || !anchorRect) {
        const hit = findWordRangeInProse(proseRef.current, word, blockUid);
        if (hit) {
          hit.blockEl?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
          const liveRect = hit.range.getBoundingClientRect();
          if (liveRect.width > 0 || liveRect.height > 0) {
            anchorRect = liveRect;
          }
          resolvedBlockUid = hit.blockUid ?? resolvedBlockUid;
          if (!resolvedSentence && hit.blockEl) {
            const candidate = extractSentenceFromBlockRange(hit.blockEl, hit.range, word);
            if (candidate && normalizeWord(candidate) !== normalizeWord(word)) {
              resolvedSentence = candidate;
            }
          }
        }
      }
      if (!resolvedSentence && resolvedBlockUid) {
        const matchedBlock = topic.blocks?.find((b) => b.uid === resolvedBlockUid);
        const blockText =
          matchedBlock && typeof blocks[matchedBlock.ord] === 'string'
            ? blocks[matchedBlock.ord]
            : (matchedBlock?.text ?? '');
        if (blockText) {
          resolvedSentence = findSentence(blockText, normalizeWord(word));
        }
      }
      const fallbackX = typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.42) : 320;
      const fallbackY = typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.34) : 220;
      const finalRect = anchorRect ?? new DOMRect(fallbackX, fallbackY, 64, 22);
      const normKey = normalizeWord(word);
      const cachedHint = normKey ? (dictCacheRef.current.get(normKey) ?? null) : null;
      const localExistingEntry =
        (vocab?.words ?? []).find(
          (item) => item.normalized === normKey || item.lemma.toLowerCase() === word.trim().toLowerCase(),
        ) ?? null;
      const initialSentence = resolvedSentence ?? findSentence(strippedProseText, normKey);

      const dictTask = cachedVocabDict ? null : loadVocabDict().catch(() => null);
      const immediateHint = cachedHint ?? lookupOfflineDictCached(word);

      setVocabTarget({
        word: localExistingEntry?.lemma || word,
        entry: localExistingEntry,
        sentence: initialSentence ?? localExistingEntry?.last_sentence ?? null,
        dictHint: immediateHint,
        loadingDict: !cachedHint,
        x: finalRect.left,
        y: finalRect.bottom,
        anchorTop: finalRect.top,
        blockUid: resolvedBlockUid,
      });

      if (!immediateHint && dictTask) {
        void dictTask.then((dictMod) => {
          if (!dictMod || vocabLookupSeqRef.current !== seq || currentTopicIdRef.current !== targetTopicId) {
            return;
          }
          const offlineHint = dictMod.lookupOfflineDict(word);
          if (!offlineHint) return;
          setVocabTarget((prev) =>
            prev && prev.loadingDict && !prev.dictHint ? { ...prev, dictHint: offlineHint } : prev,
          );
        });
      }

      try {
        if (pendingVocabSaveRef.current) {
          await pendingVocabSaveRef.current;
        }
        const res = await api.lookupVocab(word, targetTopicId, resolvedBlockUid);
        if (vocabLookupSeqRef.current !== seq || currentTopicIdRef.current !== targetTopicId) return;
        const display = res.display || word;
        let resolvedHint = res.dict_hint ?? cachedHint ?? null;
        if (!resolvedHint) {
          const dictMod = cachedVocabDict ?? (dictTask ? await dictTask : null);
          if (vocabLookupSeqRef.current !== seq || currentTopicIdRef.current !== targetTopicId) return;
          resolvedHint =
            dictMod?.lookupOfflineDict(display) ?? dictMod?.lookupOfflineDict(word) ?? null;
        }
        if (resolvedHint && (resolvedHint.senses?.length || resolvedHint.glosses.length)) {
          if (normKey) dictCacheRef.current.set(normKey, resolvedHint);
          const displayNorm = normalizeWord(display);
          if (displayNorm && displayNorm !== normKey) {
            dictCacheRef.current.set(displayNorm, resolvedHint);
          }
          if (resolvedHint.pos && normKey) {
            const nextPos = resolvedHint.pos;
            setLiveDictPosMap((prev) =>
              prev[normKey] === nextPos ? prev : { ...prev, [normKey]: nextPos },
            );
          }
        }
        const localSentence =
          resolvedSentence ?? findSentence(strippedProseText, normalizeWord(word));
        setVocabTarget({
          word: display,
          entry: res.word,
          sentence: localSentence ?? res.sentence,
          dictHint: resolvedHint,
          loadingDict: false,
          x: finalRect.left,
          y: finalRect.bottom,
          anchorTop: finalRect.top,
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

  // Keep open VocabPopover anchored to its word on scroll / resize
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
      const dragged = popEl?.dataset.dragged === 'true';
      const activeInPop = Boolean(popEl && document.activeElement && popEl.contains(document.activeElement));
      if (box && !dragged && !activeInPop) {
        if (rect.bottom < box.top - 36 || rect.top > box.bottom + 36) {
          setVocabTarget(null);
          return;
        }
      }

      setVocabTarget((prev) => {
        if (!prev || prev.word !== vocabTarget.word) return prev;
        if (
          Math.abs(prev.x - rect.left) < 1 &&
          Math.abs(prev.y - rect.bottom) < 1 &&
          Math.abs(prev.anchorTop - rect.top) < 1
        ) {
          return prev;
        }
        return { ...prev, x: rect.left, y: rect.bottom, anchorTop: rect.top };
      });
    };

    const scheduleSync = () => {
      if (!rafId) rafId = window.requestAnimationFrame(syncAnchor);
    };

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
      overrideTarget?: {
        word: string;
        blockUid: string | null;
        sentence: string | null;
      },
      updateOpenTarget = true,
    ) => {
      const target = overrideTarget ?? vocabTarget;
      if (!topic || !target) return;
      const topicId = topic.id;
      setVocabBusy(true);
      const task = (async () => {
        try {
          const saved = await api.upsertVocab({
            word: target.word,
            meaning: patch.meaning,
            pos: patch.pos,
            status: patch.status,
            level: patch.level,
            topic_id: topicId,
            block_uid: target.blockUid,
            sentence: target.sentence ?? undefined,
          });
          if (updateOpenTarget) {
            setVocabTarget((prev) =>
              prev && prev.word === target.word ? { ...prev, entry: saved } : prev,
            );
          }
          await onRefreshVocab(topicId);
        } catch (err: unknown) {
          toast(errorMessage(err, '词条保存失败'), true);
        } finally {
          setVocabBusy(false);
        }
      })();
      pendingVocabSaveRef.current = task.finally(() => {
        if (pendingVocabSaveRef.current === task) {
          pendingVocabSaveRef.current = null;
        }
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
        let entry = vocabTarget.entry;
        if (!entry) {
          entry = await api.upsertVocab({
            word: vocabTarget.word,
            meaning,
            pos,
            status: 'learning',
            level: 1,
            topic_id: topic.id,
            block_uid: vocabTarget.blockUid,
            sentence: vocabTarget.sentence ?? undefined,
          });
        }
        const res = await api.createVocabCard(entry.id, {
          topic_id: topic.id,
          block_uid: vocabTarget.blockUid,
          sentence: vocabTarget.sentence ?? undefined,
          meaning,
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
      if (pendingSave && snap) {
        void saveVocabEntry(pendingSave, snap, false);
      }
    },
    [saveVocabEntry, vocabTarget],
  );

  const stepVocabWord = useCallback(
    async (delta: -1 | 1, pendingSave?: VocabSavePatch) => {
      const snap = vocabTarget;
      if (pendingSave && snap) {
        await saveVocabEntry(pendingSave, snap, true);
      }
      const studyNormSet = new Set(orderedStudyWords.map((w) => normalizeWord(w)));
      const curNorm = snap ? normalizeWord(snap.word) : '';
      if (pendingSave && curNorm) {
        if (pendingSave.status === 'known' || pendingSave.status === 'ignored') {
          studyNormSet.delete(curNorm);
        } else {
          studyNormSet.add(curNorm);
        }
      }

      if (studyNormSet.size === 0) {
        toast('本文生词与学习中词条已全部掌握');
        return;
      }

      let anchorAllIdx = curNorm
        ? orderedAllWords.findIndex((item) => item.normalized === curNorm)
        : -1;
      if (anchorAllIdx < 0 && curNorm.includes(' ')) {
        const firstTok = curNorm.split(' ')[0] ?? '';
        anchorAllIdx = orderedAllWords.findIndex((item) => item.normalized === firstTok);
      }

      let nextWord: string | null = null;
      const totalAll = orderedAllWords.length;
      if (anchorAllIdx >= 0 && totalAll > 0) {
        for (let step = 1; step <= totalAll; step++) {
          const idx = (anchorAllIdx + delta * step + totalAll * step) % totalAll;
          const cand = orderedAllWords[idx]!;
          if (studyNormSet.has(cand.normalized)) {
            nextWord = cand.raw;
            break;
          }
        }
      }

      if (!nextWord) {
        const fallbackList =
          orderedStudyWords.length > 0
            ? orderedStudyWords
            : (vocab?.candidates.map((c) => c.word) ?? []);
        nextWord =
          delta > 0 ? (fallbackList[0] ?? null) : (fallbackList[fallbackList.length - 1] ?? null);
      }
      if (!nextWord) {
        toast('本文生词与学习中词条已全部掌握');
        return;
      }
      void openVocabLookup(nextWord, null, null, { locateInProse: true });
    },
    [openVocabLookup, orderedAllWords, orderedStudyWords, saveVocabEntry, toast, vocab?.candidates, vocabTarget],
  );

  const vocabPositionLabel = useMemo(() => {
    if (!vocabTarget) return null;
    const list =
      orderedStudyWords.length > 0
        ? orderedStudyWords
        : (vocab?.candidates.map((c) => c.word) ?? []);
    if (list.length === 0) return null;
    const idx = list.findIndex((w) => normalizeWord(w) === normalizeWord(vocabTarget.word));
    if (idx < 0) return null;
    return `${idx + 1}/${list.length}`;
  }, [orderedStudyWords, vocab?.candidates, vocabTarget]);

  return {
    strippedProseText,
    unseenUniqueWords,
    mergedDictPosMap,
    highlightSupported,
    vocabTarget,
    displayVocabTarget: vocabTarget ?? lastVocabTargetRef.current,
    vocabBusy,
    vocabPositionLabel,
    clearVocabTarget,
    toggleUnseenVocab,
    isKnownOrTrackedWord,
    isVocabInteractiveWord,
    getCachedDictHint,
    executeBatchMarkKnown,
    openVocabLookup,
    saveVocabEntry,
    createVocabCard,
    closeVocabPopover,
    stepVocabWord,
  };
}
