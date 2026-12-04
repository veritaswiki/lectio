import { useCallback, useEffect, useRef, useState } from 'react';
import type { PosTag } from '../../shared/types.ts';
import { ALL_POS_TAGS } from '../../shared/posTagger.ts';
import {
  CLIENT_EVENTS,
  dispatchClientEvent,
  subscribeClientEvent,
} from '../lib/clientEvents.ts';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from '../lib/storage.ts';

export type ReadingInteractionMode = 'unified' | 'edit-first';
export type TtsRateOption = 1 | 1.25 | 1.5;

export const READING_PREFS_EVENT = CLIENT_EVENTS.readingPrefsChanged;

export interface ReadingPrefs {
  interactionMode: ReadingInteractionMode;
  showUnseenVocab: boolean;
  showScrollProgressPct: boolean;
  defaultTtsRate: TtsRateOption;
  posHighlightEnabled: boolean;
  posEnabledTags: PosTag[];
}

export const DEFAULT_READING_PREFS: ReadingPrefs = {
  interactionMode: 'unified',
  showUnseenVocab: false,
  showScrollProgressPct: false,
  defaultTtsRate: 1,
  posHighlightEnabled: false,
  posEnabledTags: [...ALL_POS_TAGS],
};

function prefsEqual(a: ReadingPrefs, b: ReadingPrefs): boolean {
  return (
    a.interactionMode === b.interactionMode &&
    a.showUnseenVocab === b.showUnseenVocab &&
    a.showScrollProgressPct === b.showScrollProgressPct &&
    a.defaultTtsRate === b.defaultTtsRate &&
    a.posHighlightEnabled === b.posHighlightEnabled &&
    a.posEnabledTags.length === b.posEnabledTags.length &&
    a.posEnabledTags.every((tag, idx) => tag === b.posEnabledTags[idx])
  );
}

function loadReadingPrefs(): ReadingPrefs {
  const parsed = readStorageJson<Record<string, unknown>>(STORAGE_KEYS.readingPrefs);
  if (!parsed || typeof parsed !== 'object') {
    return { ...DEFAULT_READING_PREFS, posEnabledTags: [...DEFAULT_READING_PREFS.posEnabledTags] };
  }
  const interactionMode: ReadingInteractionMode =
    parsed.interactionMode === 'edit-first' ? 'edit-first' : 'unified';
  const rate = Number(parsed.defaultTtsRate);
  const defaultTtsRate: TtsRateOption = rate === 1.25 || rate === 1.5 ? rate : 1;
  const validPos = new Set<string>(ALL_POS_TAGS);
  const rawPosTags = Array.isArray(parsed.posEnabledTags)
    ? parsed.posEnabledTags.filter((tag): tag is PosTag => typeof tag === 'string' && validPos.has(tag))
    : null;
  return {
    interactionMode,
    showUnseenVocab:
      typeof parsed.showUnseenVocab === 'boolean'
        ? parsed.showUnseenVocab
        : DEFAULT_READING_PREFS.showUnseenVocab,
    showScrollProgressPct:
      typeof parsed.showScrollProgressPct === 'boolean'
        ? parsed.showScrollProgressPct
        : DEFAULT_READING_PREFS.showScrollProgressPct,
    defaultTtsRate,
    posHighlightEnabled:
      typeof parsed.posHighlightEnabled === 'boolean'
        ? parsed.posHighlightEnabled
        : DEFAULT_READING_PREFS.posHighlightEnabled,
    posEnabledTags: rawPosTags ?? [...DEFAULT_READING_PREFS.posEnabledTags],
  };
}

function broadcastReadingPrefs(next: ReadingPrefs): void {
  dispatchClientEvent<ReadingPrefs>(CLIENT_EVENTS.readingPrefsChanged, next);
}

export function useReadingPrefs() {
  const [prefs, setPrefs] = useState<ReadingPrefs>(loadReadingPrefs);
  const prefsRef = useRef<ReadingPrefs>(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    const syncFromStorage = () => {
      const latest = loadReadingPrefs();
      if (!prefsEqual(prefsRef.current, latest)) {
        prefsRef.current = latest;
        setPrefs(latest);
      }
    };
    return subscribeClientEvent<ReadingPrefs>(CLIENT_EVENTS.readingPrefsChanged, syncFromStorage);
  }, []);

  const updatePrefs = useCallback((patch: Partial<ReadingPrefs>) => {
    const next: ReadingPrefs = { ...prefsRef.current, ...patch };
    if (prefsEqual(prefsRef.current, next)) return;
    prefsRef.current = next;
    writeStorageJson(STORAGE_KEYS.readingPrefs, next);
    setPrefs(next);
    broadcastReadingPrefs(next);
  }, []);

  const resetPrefs = useCallback(() => {
    const next: ReadingPrefs = {
      ...DEFAULT_READING_PREFS,
      posEnabledTags: [...DEFAULT_READING_PREFS.posEnabledTags],
    };
    prefsRef.current = next;
    writeStorageJson(STORAGE_KEYS.readingPrefs, next);
    setPrefs(next);
    broadcastReadingPrefs(next);
  }, []);

  return { prefs, updatePrefs, resetPrefs };
}
