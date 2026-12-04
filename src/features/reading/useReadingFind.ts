import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { searchBlocksInDocument, type BlockSearchHit } from '../../lib/moduleEnhancements.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';

export interface UseReadingFindOptions {
  topicId: string | null;
  blocks: readonly string[];
  onFocusBlock: (blockIndex: number) => void;
  onJumpToBlock: (blockIndex: number) => void;
}

export interface ReadingFindController {
  open: boolean;
  query: string;
  setQuery: (next: string) => void;
  activeIdx: number;
  result: { totalMatches: number; hits: BlockSearchHit[] };
  presence: { mounted: boolean; state: 'open' | 'closing' };
  inputRef: RefObject<HTMLInputElement | null>;
  openFind: (selectInput?: boolean) => void;
  closeFind: () => void;
  jumpToHit: (nextIdx: number) => void;
  stepHit: (delta: -1 | 1) => void;
}

export function useReadingFind({
  topicId,
  blocks,
  onFocusBlock,
  onJumpToBlock,
}: UseReadingFindOptions): ReadingFindController {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const presence = usePresence(open, DURATION_MS.exit);

  useEffect(() => {
    setOpen(false);
    setQuery('');
    setActiveIdx(0);
  }, [topicId]);

  const result = useMemo(
    () => (open ? searchBlocksInDocument(blocks, query) : { totalMatches: 0, hits: [] }),
    [blocks, open, query],
  );

  const openFind = useCallback((selectInput = false) => {
    setOpen(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      if (selectInput) {
        inputRef.current?.select();
      }
    });
  }, []);

  const closeFind = useCallback(() => {
    setOpen(false);
  }, []);

  const jumpToHit = useCallback(
    (nextIdx: number) => {
      const len = result.hits.length;
      if (len === 0) return;
      const wrapped = ((nextIdx % len) + len) % len;
      setActiveIdx(wrapped);
      const hit = result.hits[wrapped]!;
      onFocusBlock(hit.blockIndex);
      onJumpToBlock(hit.blockIndex);
    },
    [onFocusBlock, onJumpToBlock, result.hits],
  );

  const stepHit = useCallback(
    (delta: -1 | 1) => {
      jumpToHit(activeIdx + delta);
    },
    [activeIdx, jumpToHit],
  );

  useEffect(() => {
    if (!open) return;
    setActiveIdx(0);
    if (result.hits.length > 0) {
      const firstBlock = result.hits[0]!.blockIndex;
      onFocusBlock(firstBlock);
      onJumpToBlock(firstBlock);
    }
  }, [open, query, result.hits, onFocusBlock, onJumpToBlock]);

  return {
    open,
    query,
    setQuery,
    activeIdx,
    result,
    presence,
    inputRef,
    openFind,
    closeFind,
    jumpToHit,
    stepHit,
  };
}
