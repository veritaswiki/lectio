import { useCallback, useEffect, useRef, useState } from 'react';
import type { LayoutConfig } from './useLayoutConfig.ts';
import type { WorkspaceMode } from './workspaceTypes.ts';

export interface UseAppViewportOptions {
  mode: WorkspaceMode;
  activeTopicId: string | null;
  layout: LayoutConfig;
  updateLayout: (patch: Partial<LayoutConfig>) => void;
}

/**
 * Coordinates responsive viewport detection, passive reading scroll Focus-Fade,
 * and library drawer open/pin behavior across workspace modes.
 */
export function useAppViewport({
  mode,
  activeTopicId,
  layout,
  updateLayout,
}: UseAppViewportOptions) {
  const drawerOpen = layout.sidebarOpen;
  const drawerPinned = layout.sidebarPinned;
  const [readingScrolled, setReadingScrolled] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 640px)').matches
      : false,
  );
  const readingScrolledRef = useRef(false);

  const supportsLibraryDrawer = mode === 'read' || mode === 'memory';
  const effectiveDrawerOpen = supportsLibraryDrawer && drawerOpen;
  const effectiveDrawerPinned = effectiveDrawerOpen && drawerPinned;

  const setDrawerOpen = useCallback(
    (open: boolean) => {
      updateLayout(open ? { sidebarOpen: true } : { sidebarOpen: false, sidebarPinned: false });
    },
    [updateLayout],
  );

  const toggleKnowledgeDrawer = useCallback(() => {
    if (!supportsLibraryDrawer) return;
    setDrawerOpen(!drawerOpen);
  }, [drawerOpen, setDrawerOpen, supportsLibraryDrawer]);

  const toggleDrawerPin = useCallback(() => {
    if (!supportsLibraryDrawer) return;
    const nextPinned = !drawerPinned;
    updateLayout({
      sidebarPinned: nextPinned,
      sidebarOpen: nextPinned ? true : drawerOpen,
    });
  }, [drawerOpen, drawerPinned, supportsLibraryDrawer, updateLayout]);

  // Track mobile breakpoint (<= 640px) so desktop never mounts the bottom dock
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = () => setIsMobileViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Auto-close unpinned library drawer when switching into modes that have their own left panel
  useEffect(() => {
    if (!supportsLibraryDrawer && drawerOpen && !drawerPinned) {
      updateLayout({ sidebarOpen: false, sidebarPinned: false });
    }
  }, [supportsLibraryDrawer, drawerOpen, drawerPinned, updateLayout]);

  // Track Reading scroll depth (> 80px) passively for desktop Focus-Fade without per-frame re-renders
  useEffect(() => {
    if (mode !== 'read') {
      readingScrolledRef.current = false;
      setReadingScrolled(false);
      return;
    }
    readingScrolledRef.current = false;
    setReadingScrolled(false);
    const onScrollCapture = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains('doc-scroll')) return;
      const nextScrolled = target.scrollTop > 80;
      if (nextScrolled !== readingScrolledRef.current) {
        readingScrolledRef.current = nextScrolled;
        setReadingScrolled(nextScrolled);
      }
    };
    window.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', onScrollCapture, { capture: true });
    };
  }, [mode, activeTopicId]);

  return {
    drawerOpen,
    supportsLibraryDrawer,
    effectiveDrawerOpen,
    effectiveDrawerPinned,
    setDrawerOpen,
    toggleKnowledgeDrawer,
    toggleDrawerPin,
    isMobileViewport,
    readingScrolled,
  };
}
