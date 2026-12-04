import { useCallback, useEffect, useRef, useState } from 'react';
import type { MiniGradeMode, UnifiedStreamMode } from '../../shared/miniSystem.ts';
import {
  CLIENT_EVENTS,
  dispatchClientEvent,
  subscribeClientEvent,
} from '../lib/clientEvents.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from '../lib/storage.ts';

export type CardsPerTopicOption = 1 | 3 | 5 | 10;

export const REVIEW_PREFS_EVENT = CLIENT_EVENTS.reviewPrefsChanged;

export interface ReviewPrefs {
  gradeMode: MiniGradeMode;
  streamMixMode: UnifiedStreamMode;
  cardsPerTopic: CardsPerTopicOption;
}

export function normalizeGradeMode(raw: unknown): MiniGradeMode {
  return raw === 'classic' ? 'classic' : 'binary';
}

export function normalizeStreamMixMode(raw: unknown): UnifiedStreamMode {
  return raw === 'mixed' || raw === 'topics' ? raw : 'cards';
}

export function normalizeCardsPerTopic(raw: unknown): CardsPerTopicOption {
  const n = Number(raw);
  return n === 1 || n === 3 || n === 5 || n === 10 ? n : 3;
}

export function readReviewPrefs(): ReviewPrefs {
  return {
    gradeMode: normalizeGradeMode(
      readStorageString(STORAGE_KEYS.miniGradeMode, STORAGE_KEYS.legacyMiniGradeMode),
    ),
    streamMixMode: normalizeStreamMixMode(
      readStorageString(STORAGE_KEYS.unifiedStreamMode, STORAGE_KEYS.legacyUnifiedStreamMode),
    ),
    cardsPerTopic: normalizeCardsPerTopic(
      readStorageString(
        STORAGE_KEYS.unifiedCardsPerTopic,
        STORAGE_KEYS.legacyUnifiedCardsPerTopic,
      ),
    ),
  };
}

function reviewPrefsEqual(a: ReviewPrefs, b: ReviewPrefs): boolean {
  return (
    a.gradeMode === b.gradeMode &&
    a.streamMixMode === b.streamMixMode &&
    a.cardsPerTopic === b.cardsPerTopic
  );
}

export function useReviewPrefs() {
  const [prefs, setPrefs] = useState<ReviewPrefs>(readReviewPrefs);
  const prefsRef = useRef<ReviewPrefs>(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    const syncFromStorage = () => {
      const latest = readReviewPrefs();
      if (!reviewPrefsEqual(prefsRef.current, latest)) {
        prefsRef.current = latest;
        setPrefs(latest);
      }
    };
    return subscribeClientEvent<ReviewPrefs>(CLIENT_EVENTS.reviewPrefsChanged, syncFromStorage, {
      includeStorage: true,
    });
  }, []);

  const setGradeMode = useCallback((next: MiniGradeMode) => {
    const normalized = normalizeGradeMode(next);
    const updated: ReviewPrefs = { ...prefsRef.current, gradeMode: normalized };
    prefsRef.current = updated;
    setPrefs(updated);
    writeStorageString(STORAGE_KEYS.miniGradeMode, normalized);
    dispatchClientEvent<ReviewPrefs>(CLIENT_EVENTS.reviewPrefsChanged, updated);
  }, []);

  const setStreamMixMode = useCallback((next: UnifiedStreamMode) => {
    const normalized = normalizeStreamMixMode(next);
    const updated: ReviewPrefs = { ...prefsRef.current, streamMixMode: normalized };
    prefsRef.current = updated;
    setPrefs(updated);
    writeStorageString(STORAGE_KEYS.unifiedStreamMode, normalized);
    dispatchClientEvent<ReviewPrefs>(CLIENT_EVENTS.reviewPrefsChanged, updated);
  }, []);

  const setCardsPerTopic = useCallback((next: number) => {
    const normalized = normalizeCardsPerTopic(next);
    const updated: ReviewPrefs = { ...prefsRef.current, cardsPerTopic: normalized };
    prefsRef.current = updated;
    setPrefs(updated);
    writeStorageString(STORAGE_KEYS.unifiedCardsPerTopic, String(normalized));
    dispatchClientEvent<ReviewPrefs>(CLIENT_EVENTS.reviewPrefsChanged, updated);
  }, []);

  return {
    prefs,
    gradeMode: prefs.gradeMode,
    streamMixMode: prefs.streamMixMode,
    cardsPerTopic: prefs.cardsPerTopic,
    setGradeMode,
    setStreamMixMode,
    setCardsPerTopic,
  };
}
