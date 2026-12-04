import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react';
import { isEditableElement } from '../lib/dom.ts';
import type { PaletteTab } from './CommandPalette.tsx';
import { MODULE_BY_CHORD } from './moduleRegistry.ts';
import type { LayoutConfig } from './useLayoutConfig.ts';
import type { WorkspaceMode } from './workspaceTypes.ts';

export interface UseAppShortcutsOptions {
  currentMode: WorkspaceMode;
  setMode: (next: WorkspaceMode) => void;
  drawerOpen: boolean;
  effectiveDrawerOpen: boolean;
  effectiveDrawerPinned: boolean;
  setDrawerOpen: (open: boolean) => void;
  marginOpen: boolean;
  updateLayout: (patch: Partial<LayoutConfig>) => void;
  paletteTab: PaletteTab;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setPaletteTab: Dispatch<SetStateAction<PaletteTab>>;
  triggerUndo: () => Promise<void>;
  triggerRedo: () => Promise<void>;
}

/**
 * Global keyboard shortcuts:
 * ⌘K palette, ⌘/ shortcuts, ⌘\ knowledge drawer, ⌘. margin, ⌘Z/⇧⌘Z undo/redo,
 * Esc drawer close, and G+R/M/L/S workspace chords.
 */
export function useAppShortcuts({
  currentMode,
  setMode,
  drawerOpen,
  effectiveDrawerOpen,
  effectiveDrawerPinned,
  setDrawerOpen,
  marginOpen,
  updateLayout,
  paletteTab,
  setPaletteOpen,
  setPaletteTab,
  triggerUndo,
  triggerRedo,
}: UseAppShortcutsOptions) {
  const [chordPending, setChordPending] = useState(false);
  const chordTimerRef = useRef<number | null>(null);
  const triggerUndoRef = useRef(triggerUndo);
  const triggerRedoRef = useRef(triggerRedo);
  triggerUndoRef.current = triggerUndo;
  triggerRedoRef.current = triggerRedo;

  // Clean up pending chord timer on unmount
  useEffect(() => {
    return () => {
      if (chordTimerRef.current !== null) {
        window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const clearChord = () => {
      if (chordTimerRef.current !== null) {
        window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }
      setChordPending(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        effectiveDrawerOpen &&
        !effectiveDrawerPinned &&
        !document.querySelector('.scrim, .float-menu')
      ) {
        setDrawerOpen(false);
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        clearChord();
        if (
          !e.altKey &&
          ((e.code === 'KeyZ' && e.shiftKey) || (e.ctrlKey && !e.metaKey && e.code === 'KeyY'))
        ) {
          if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
            return;
          }
          e.preventDefault();
          void triggerRedoRef.current();
        } else if (!e.altKey && e.code === 'KeyZ' && !e.shiftKey) {
          if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
            return;
          }
          e.preventDefault();
          void triggerUndoRef.current();
        } else if (e.code === 'KeyK') {
          e.preventDefault();
          setPaletteOpen((open) => {
            if (open && paletteTab === 'commands') return false;
            setPaletteTab('commands');
            return true;
          });
        } else if (e.code === 'Slash' || e.key === '/') {
          e.preventDefault();
          setPaletteOpen((open) => {
            if (open && paletteTab === 'shortcuts') return false;
            setPaletteTab('shortcuts');
            return true;
          });
        } else if (e.code === 'Backslash' || e.key === '\\') {
          e.preventDefault();
          if (currentMode === 'read' || currentMode === 'memory') {
            setDrawerOpen(!drawerOpen);
          }
        } else if (e.code === 'Period' || e.key === '.') {
          if (currentMode === 'read') {
            e.preventDefault();
            updateLayout({ marginOpen: !marginOpen });
          }
        }
        return;
      }

      if (e.altKey) return;
      if (isEditableElement(document.activeElement)) {
        return;
      }
      if (document.querySelector('.scrim, .float-menu')) return;

      const key = e.key.toLowerCase();
      if (chordTimerRef.current !== null) {
        const targetMod = MODULE_BY_CHORD[key];
        clearChord();
        if (targetMod) {
          e.preventDefault();
          e.stopPropagation();
          setMode(targetMod.id);
        }
        return;
      }

      if (key === 'g' && !e.shiftKey) {
        setChordPending(true);
        chordTimerRef.current = window.setTimeout(() => {
          chordTimerRef.current = null;
          setChordPending(false);
        }, 1400);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [
    currentMode,
    drawerOpen,
    effectiveDrawerOpen,
    effectiveDrawerPinned,
    marginOpen,
    paletteTab,
    setDrawerOpen,
    setMode,
    setPaletteOpen,
    setPaletteTab,
    updateLayout,
  ]);

  return { chordPending };
}
