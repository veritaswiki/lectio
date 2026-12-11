import { useMemo } from 'react';
import { buildAppCommands, type UseAppCommandsOptions } from './appCommandsBuilder.ts';
import type { PaletteCommand } from './CommandPalette.tsx';

export type { UseAppCommandsOptions };

export function useAppCommands(options: UseAppCommandsOptions): PaletteCommand[] {
  const {
    store, layout, updateLayout, readingPrefs, updateReadingPrefs,
    isDarkTheme, supportsLibraryDrawer, effectiveDrawerOpen, effectiveDrawerPinned,
    setDrawerOpen, toggleDrawerPin, zenMode, setZenMode, setTrashOpen,
    setCaptureOpen, setCustomizerOpen, setLexiconSubTab, onOpenGraph, toast,
  } = options;
  const hasSnapshot = Boolean(store.snapshot);
  const {
    authStatus, undoAvailable, lastUndoLabel, triggerUndo,
    redoAvailable, lastRedoLabel, triggerRedo, trashCount,
    setSystemTab, setMode, setMemorySubMode, setTheme,
    importTextbook, refreshSnapshot, activeHookTopicId, setActiveHookTopicId,
  } = store;

  return useMemo<PaletteCommand[]>(
    () =>
      buildAppCommands({
        store: {
          snapshot: hasSnapshot, authStatus, undoAvailable, lastUndoLabel, triggerUndo,
          redoAvailable, lastRedoLabel, triggerRedo, trashCount, setSystemTab, setMode,
          setMemorySubMode, setTheme, importTextbook, refreshSnapshot,
          activeHookTopicId, setActiveHookTopicId,
        },
        layout: { marginOpen: layout.marginOpen },
        updateLayout,
        readingPrefs: {
          showUnseenVocab: readingPrefs.showUnseenVocab,
          defaultTtsRate: readingPrefs.defaultTtsRate,
        },
        updateReadingPrefs, isDarkTheme, supportsLibraryDrawer, effectiveDrawerOpen,
        effectiveDrawerPinned, setDrawerOpen, toggleDrawerPin, zenMode, setZenMode,
        setTrashOpen, setCaptureOpen, setCustomizerOpen, setLexiconSubTab, onOpenGraph,
        currentMode: options.currentMode ?? store.mode, toast,
      }),
    [
      activeHookTopicId, authStatus, effectiveDrawerOpen, effectiveDrawerPinned, hasSnapshot,
      importTextbook, isDarkTheme, lastRedoLabel, lastUndoLabel, layout.marginOpen, onOpenGraph,
      options.currentMode, readingPrefs.defaultTtsRate, readingPrefs.showUnseenVocab, redoAvailable,
      refreshSnapshot, setActiveHookTopicId, setCaptureOpen, setCustomizerOpen, setDrawerOpen,
      setLexiconSubTab, setMemorySubMode, setMode, setSystemTab, setTheme, setTrashOpen, setZenMode,
      store.mode, supportsLibraryDrawer, toast, toggleDrawerPin, trashCount, triggerRedo, triggerUndo,
      undoAvailable, updateLayout, updateReadingPrefs, zenMode,
    ],
  );
}
