import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent, type RefObject,
} from 'react';
import {
  insertAfter, joinBody, mergeWithPrevious, moveBlockTo, setBlock, splitBlockAt, splitBody,
} from '../../../shared/blocks.ts';
import {
  INITIAL_BLOCK_INTERACTION_STATE, reduceBlockInteraction, type BlockInteractionState,
} from '../../../shared/editorInteractionState.ts';
import type { DocBlock, Extract } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { extractSentenceFromBlockRange } from '../../lib/domTextMap.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import {
  captureScrollAnchor, findNearestScrollContainer, restoreScrollAnchor, type ScrollAnchor,
} from '../../ui/scrollLock.ts';
import { BlockRow, type OverlaySignal } from './BlockRow.tsx';
import { caretFromPoint, closestBlock, wordAtRange } from './caret.ts';
import { applyBlockFormatAction, parseBlock, type BlockFormatAction } from './markdown.ts';
import { serializeBlock } from './serialize.ts';
import { SlashMenu, type SlashCommandItem } from './SlashMenu.tsx';
import { useBlockFocusKey } from './useBlockFocusKey.ts';
import { useBlockHistory } from './useBlockHistory.ts';
import { useVirtualBlocks } from './useVirtualBlocks.ts';
import { WikiSuggest, type WikiCandidate, type WikiOption } from './WikiSuggest.tsx';

export interface BlockCanvasControlHandle {
  applyFormat: (action: BlockFormatAction) => void;
  exitEdit: () => void;
  getEditingText: () => { index: number; text: string; blockUid: string | null } | null;
}

export interface BlockCanvasProps {
  entityId: string;
  body: string;
  docBlocks?: DocBlock[];
  extracts?: Extract[];
  currentBlock?: number;
  readPointOffset?: number;
  readerFocusBlock?: number | null;
  speakingBlock?: number | null;
  showSectionNumbers?: boolean;
  wikiCandidates?: readonly WikiCandidate[];
  interactionMode?: 'unified' | 'edit-first';
  isVocabInteractiveWord?: (word: string) => boolean;
  bionicMode?: boolean;
  clozeMaskWords?: ReadonlySet<string>;
  revealedMaskWords?: ReadonlySet<string>;
  onRevealMaskWord?: (normalized: string) => void;
  editRequest?: { blockIndex: number; seq: number } | null;
  controlRef?: RefObject<BlockCanvasControlHandle | null>;
  proseRef?: RefObject<HTMLDivElement | null>;
  onChangeBody: (nextBody: string) => void;
  onEditingChange?: (editingIndex: number | null) => void;
  onWordLookup?: (
    word: string,
    rect: DOMRect,
    blockUid: string | null,
    contextSentence?: string | null,
  ) => void;
  isKnownWord?: (word: string) => boolean;
  onWikiClick?: (title: string) => void;
  onSetReadPoint?: (blockIndex: number) => void;
  onSplitDocBlock?: (blockIndex: number, text: string) => void;
  onSelectionCapture?: () => void;
  onUploadError?: (msg: string) => void;
}

export function BlockCanvas({
  entityId, body, docBlocks, extracts = [], currentBlock = -1, readPointOffset = -1,
  readerFocusBlock = null, speakingBlock = null, showSectionNumbers = false,
  wikiCandidates = [], interactionMode = 'unified', isVocabInteractiveWord,
  bionicMode, clozeMaskWords, revealedMaskWords, onRevealMaskWord,
  editRequest = null, controlRef, proseRef: externalProseRef,
  onChangeBody, onEditingChange, onWordLookup, isKnownWord, onWikiClick,
  onSetReadPoint, onSplitDocBlock, onSelectionCapture, onUploadError,
}: BlockCanvasProps) {
  const internalProseRef = useRef<HTMLDivElement | null>(null);
  const proseRef = externalProseRef ?? internalProseRef;

  const history = useBlockHistory(body);
  const [interaction, setInteraction] = useState<BlockInteractionState>(
    INITIAL_BLOCK_INTERACTION_STATE,
  );
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [overlay, setOverlay] = useState<OverlaySignal>({ slash: null, wiki: null });
  const focusedIndex =
    interaction.focusedBlockId !== null ? Number(interaction.focusedBlockId) : null;
  const [slashIdx, setSlashIdx] = useState(0);
  const [wikiIdx, setWikiIdx] = useState(0);

  const caretRef = useRef<Range | null>(null);
  const caretEdgeRef = useRef<'start' | 'end' | null>(null);
  const slashPickRef = useRef<((cmd: SlashCommandItem) => void) | null>(null);
  const wikiPickRef = useRef<((opt: WikiOption) => void) | null>(null);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const prevEditingRef = useRef<number | null>(null);

  const setEditingIndexLocked = useCallback((nextIdx: number | null) => {
    const anchorIdx = nextIdx ?? prevEditingRef.current;
    if (anchorIdx !== null && proseRef.current) {
      const scrollEl = findNearestScrollContainer(proseRef.current);
      const targetEl = proseRef.current.querySelector<HTMLElement>(`.blk[data-block-index="${anchorIdx}"]`);
      scrollAnchorRef.current = captureScrollAnchor(scrollEl, targetEl, anchorIdx);
    }
    setEditingIndex(nextIdx);
  }, [proseRef]);

  useLayoutEffect(() => {
    prevEditingRef.current = editingIndex;
    const anchor = scrollAnchorRef.current;
    if (!anchor || !proseRef.current) return;
    scrollAnchorRef.current = null;
    const scrollEl = findNearestScrollContainer(proseRef.current);
    const targetEl = proseRef.current.querySelector<HTMLElement>(`.blk[data-block-index="${anchor.blockIndex}"]`);
    restoreScrollAnchor(scrollEl, targetEl, anchor);
  }, [editingIndex, proseRef]);

  const entityRef = useRef<string>(entityId);
  useEffect(() => {
    if (entityRef.current !== entityId) {
      entityRef.current = entityId;
      history.reset(body);
      setInteraction(INITIAL_BLOCK_INTERACTION_STATE);
      setEditingIndex(null);
      setOverlay({ slash: null, wiki: null });
    } else if (body !== history.text && editingIndex === null) {
      history.reset(body);
    }
  }, [entityId, body, editingIndex, history]);

  useEffect(() => {
    onEditingChange?.(editingIndex);
  }, [editingIndex, onEditingChange]);

  const lastEditReqSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!editRequest || editRequest.seq === lastEditReqSeqRef.current) return;
    lastEditReqSeqRef.current = editRequest.seq;
    caretRef.current = null;
    caretEdgeRef.current = 'end';
    setEditingIndexLocked(editRequest.blockIndex);
  }, [editRequest, setEditingIndexLocked]);

  const rawBlocks = useMemo(() => {
    const split = splitBody(history.text);
    return split.length > 0 ? split : [''];
  }, [history.text]);

  const onChangeBodyRef = useRef(onChangeBody);
  const onSetReadPointRef = useRef(onSetReadPoint);
  const onSplitDocBlockRef = useRef(onSplitDocBlock);
  const onUploadErrorRef = useRef(onUploadError);
  const onWikiClickRef = useRef(onWikiClick);
  const onRevealMaskWordRef = useRef(onRevealMaskWord);
  onChangeBodyRef.current = onChangeBody;
  onSetReadPointRef.current = onSetReadPoint;
  onSplitDocBlockRef.current = onSplitDocBlock;
  onUploadErrorRef.current = onUploadError;
  onWikiClickRef.current = onWikiClick;
  onRevealMaskWordRef.current = onRevealMaskWord;

  const historyCommit = history.commit;
  const commitBlocks = useCallback(
    (nextBlocks: string[], histKey: string | null = null) => {
      const joined = joinBody(nextBlocks);
      historyCommit(joined, histKey);
      onChangeBodyRef.current(joined);
    },
    [historyCommit],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const active = document.activeElement as HTMLElement | null;
      if (active && !proseRef.current?.contains(active)) return;
      e.preventDefault();
      const restored = e.shiftKey ? history.redo() : history.undo();
      if (restored !== null) onChangeBody(restored);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [history, onChangeBody, proseRef]);

  const sectionNumbers = useMemo(() => {
    const map = new Map<number, string>();
    if (!showSectionNumbers) return map;
    let h2 = 0;
    let h3 = 0;
    rawBlocks.forEach((blk, idx) => {
      const parsed = parseBlock(blk);
      if (parsed.kind === 'h2') {
        h2 += 1;
        h3 = 0;
        map.set(idx, String(h2).padStart(2, '0'));
      } else if (parsed.kind === 'h3' && h2 > 0) {
        h3 += 1;
        map.set(idx, `${h2}.${h3}`);
      }
    });
    return map;
  }, [rawBlocks, showSectionNumbers]);

  const rawBlocksRef = useRef(rawBlocks);
  rawBlocksRef.current = rawBlocks;

  const { uidByOrd, ordByUid } = useMemo(() => {
    const byOrd = new Map<number, string>();
    const byUid = new Map<string, number>();
    if (docBlocks) {
      for (const b of docBlocks) {
        byOrd.set(b.ord, b.uid);
        byUid.set(b.uid, b.ord);
      }
    }
    return { uidByOrd: byOrd, ordByUid: byUid };
  }, [docBlocks]);

  const highlightsByBlock = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const ex of extracts) {
      if (ex.status === 'dropped') continue;
      let idx = ex.block_index;
      if (ex.block_uid) {
        const hitOrd = ordByUid.get(ex.block_uid);
        if (hitOrd !== undefined) idx = hitOrd;
      }
      const list = map.get(idx) ?? [];
      list.push(ex.text);
      map.set(idx, list);
    }
    return map;
  }, [extracts, ordByUid]);

  const handleCommitRaw = useCallback(
    (idx: number, nextRaw: string, reason?: string) => {
      const next = setBlock(rawBlocksRef.current, idx, nextRaw);
      commitBlocks(next.length > 0 ? next : [''], reason ?? `edit:${idx}`);
    },
    [commitBlocks],
  );

  const handleExitEdit = useCallback(() => {
    setEditingIndexLocked(null);
    setInteraction((prev) => reduceBlockInteraction(prev, { type: 'BLUR_COMMIT' }).state);
    setOverlay({ slash: null, wiki: null });
  }, [setEditingIndexLocked]);

  const commitActiveBlockDom = useCallback(
    (exitAfter: boolean) => {
      if (editingIndex === null) return;
      const bodyEl = proseRef.current?.querySelector<HTMLDivElement>(
        `.blk[data-block-index="${editingIndex}"] .blk-body`,
      );
      if (bodyEl) {
        const curRaw = rawBlocksRef.current[editingIndex] ?? '';
        const parsed = parseBlock(curRaw);
        const serialized = serializeBlock(bodyEl, parsed.kind);
        if (serialized !== curRaw) {
          handleCommitRaw(editingIndex, serialized, `edit:${editingIndex}`);
        }
      }
      if (exitAfter) {
        if (document.activeElement instanceof HTMLElement && proseRef.current?.contains(document.activeElement)) {
          document.activeElement.blur();
        }
        handleExitEdit();
      }
    },
    [editingIndex, handleCommitRaw, handleExitEdit, proseRef],
  );

  useEffect(() => {
    if (editingIndex === null) return;
    const onWindowEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (overlay.slash || overlay.wiki || document.querySelector('.scrim')) return;
      e.preventDefault();
      commitActiveBlockDom(true);
    };
    window.addEventListener('keydown', onWindowEscape);
    return () => window.removeEventListener('keydown', onWindowEscape);
  }, [commitActiveBlockDom, editingIndex, overlay.slash, overlay.wiki]);

  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      applyFormat: (action: BlockFormatAction) => {
        if (editingIndex === null) return;
        const bodyEl = proseRef.current?.querySelector<HTMLDivElement>(
          `.blk[data-block-index="${editingIndex}"] .blk-body`,
        );
        const curRaw = rawBlocksRef.current[editingIndex] ?? '';
        const parsed = parseBlock(curRaw);
        const liveRaw = bodyEl ? serializeBlock(bodyEl, parsed.kind) : curRaw;
        const selectedText = window.getSelection()?.toString() ?? '';
        const nextRaw = applyBlockFormatAction(liveRaw, action, selectedText);
        caretEdgeRef.current = 'end';
        handleCommitRaw(editingIndex, nextRaw, `fmt:${action}`);
      },
      exitEdit: () => commitActiveBlockDom(true),
      getEditingText: () => {
        if (editingIndex === null) return null;
        const raw = rawBlocksRef.current[editingIndex] ?? '';
        const blockUid = uidByOrd.get(editingIndex) ?? null;
        const selected = window.getSelection()?.toString().trim() ?? '';
        return { index: editingIndex, text: selected.length >= 2 ? selected : raw, blockUid };
      },
    };
    return () => {
      controlRef.current = null;
    };
  }, [commitActiveBlockDom, controlRef, editingIndex, handleCommitRaw, proseRef, uidByOrd]);

  const handleSplitAt = useCallback(
    (idx: number, offset: number) => {
      const res = splitBlockAt(rawBlocksRef.current, idx, offset);
      commitBlocks(res.blocks, null);
      caretEdgeRef.current = 'start';
      setEditingIndex(Math.min(res.blocks.length - 1, idx + 1));
    },
    [commitBlocks],
  );

  const handleMergePrevious = useCallback(
    (idx: number) => {
      if (idx <= 0) return;
      const res = mergeWithPrevious(rawBlocksRef.current, idx);
      commitBlocks(res.blocks, null);
      caretEdgeRef.current = 'end';
      setEditingIndex(idx - 1);
    },
    [commitBlocks],
  );

  const handleFocusBlock = useCallback(
    (idx: number, edge: 'start' | 'end') => {
      if (idx < 0 || idx >= rawBlocksRef.current.length) return;
      caretEdgeRef.current = edge;
      setEditingIndexLocked(idx);
    },
    [setEditingIndexLocked],
  );

  const handleInsertBelow = useCallback(
    (idx: number, initialText = '') => {
      const res = insertAfter(rawBlocksRef.current, idx, initialText);
      commitBlocks(res.blocks, null);
      caretEdgeRef.current = 'start';
      setEditingIndex(res.caret);
    },
    [commitBlocks],
  );

  const handleMoveBlock = useCallback(
    (from: number, to: number) => {
      const moved = moveBlockTo(rawBlocksRef.current, from, to);
      commitBlocks(moved, null);
    },
    [commitBlocks],
  );

  const handleUploadImage = useCallback(async (file: File): Promise<string | null> => {
    try {
      const saved = await api.uploadAsset(file);
      return saved.rel_path;
    } catch (err: unknown) {
      onUploadErrorRef.current?.(errorMessage(err, '图片上传失败'));
      return null;
    }
  }, []);

  const handleOverlayChange = useCallback((sig: OverlaySignal) => {
    setOverlay(sig);
    if (sig.slash) setSlashIdx(0);
    if (sig.wiki) setWikiIdx(0);
  }, []);

  const handleStepOverlay = useCallback(
    (kind: 'slash' | 'wiki', delta: -1 | 1, max: number) => {
      if (max <= 0) return;
      if (kind === 'slash') {
        setSlashIdx((prev) => (prev + delta + max) % max);
      } else {
        setWikiIdx((prev) => (prev + delta + max) % max);
      }
    },
    [],
  );

  const handleSplitDocBlock = useCallback((idx: number) => {
    const text = rawBlocksRef.current[idx] ?? '';
    if (text.trim()) onSplitDocBlockRef.current?.(idx, text);
  }, []);

  const handleSetReadPoint = useCallback((idx: number) => {
    onSetReadPointRef.current?.(idx);
  }, []);

  const handleWikiClick = useCallback((title: string) => {
    onWikiClickRef.current?.(title);
  }, []);

  const handleRevealMaskWord = useCallback((normalized: string) => {
    onRevealMaskWordRef.current?.(normalized);
  }, []);

  const handleStartEditBlock = useCallback((idx: number) => {
    caretRef.current = null;
    caretEdgeRef.current = 'end';
    setInteraction((prev) =>
      reduceBlockInteraction(prev, { type: 'EXPLICIT_EDIT', blockId: String(idx) }).state,
    );
    setEditingIndexLocked(idx);
  }, [setEditingIndexLocked]);

  useBlockFocusKey(interaction, editingIndex, handleStartEditBlock, setInteraction);

  const handleMouseUp = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      if (event.detail >= 2) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
        onSelectionCapture?.();
        return;
      }
      if (editingIndex !== null) return;
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('.blk');
      if (!target) return;
      if (
        (event.target as HTMLElement | null)?.closest(
          '.blk-gutter, .todo-box, .wiki-mark, .tingyue-cloze-blank, a',
        )
      ) {
        return;
      }
      const idx = Number(target.dataset.blockIndex);
      if (Number.isNaN(idx)) return;
      const blockUid = target.dataset.blockUid ?? docBlocks?.find((b) => b.ord === idx)?.uid ?? null;

      const caret = caretFromPoint(event.clientX, event.clientY, target);
      if (caret && onWordLookup) {
        const word = wordAtRange(caret);
        if (word && (event.altKey || event.metaKey)) {
          onWordLookup(
            word.text,
            word.range.getBoundingClientRect(),
            blockUid,
            extractSentenceFromBlockRange(target, word.range, word.text),
          );
          return;
        }
        if (word && interactionMode === 'unified' && isVocabInteractiveWord?.(word.text)) {
          onWordLookup(
            word.text,
            word.range.getBoundingClientRect(),
            blockUid,
            extractSentenceFromBlockRange(target, word.range, word.text),
          );
          return;
        }
        if (word && isKnownWord?.(word.text) && event.shiftKey) {
          onWordLookup(
            word.text,
            word.range.getBoundingClientRect(),
            blockUid,
            extractSentenceFromBlockRange(target, word.range, word.text),
          );
          return;
        }
      }

      setInteraction((prev) =>
        reduceBlockInteraction(prev, { type: 'SINGLE_CLICK_TEXT', blockId: String(idx) }).state,
      );
    },
    [
      docBlocks,
      editingIndex,
      interactionMode,
      isKnownWord,
      isVocabInteractiveWord,
      onSelectionCapture,
      onWordLookup,
    ],
  );

  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (editingIndex !== null) return;
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('.blk');
      if (!target) return;
      if (
        (event.target as HTMLElement | null)?.closest(
          '.blk-gutter, .todo-box, .wiki-mark, .tingyue-cloze-blank, a',
        )
      ) {
        return;
      }
      const idx = Number(target.dataset.blockIndex);
      if (Number.isNaN(idx)) return;
      setInteraction((prev) =>
        reduceBlockInteraction(prev, { type: 'DOUBLE_CLICK_TEXT', blockId: String(idx) }).state,
      );
    },
    [editingIndex],
  );

  const isLongDoc = rawBlocks.length > 60;
  const hasSetReadPoint = Boolean(onSetReadPoint);
  const hasSplitDocBlock = Boolean(onSplitDocBlock);
  const hasWikiClick = Boolean(onWikiClick);
  const hasRevealMaskWord = Boolean(onRevealMaskWord);

  const pinnedIndices = useMemo(
    () => [editingIndex, speakingBlock, readerFocusBlock],
    [editingIndex, readerFocusBlock, speakingBlock],
  );
  const virt = useVirtualBlocks({
    entityId,
    rawBlocks,
    proseRef,
    pinnedIndices,
  });

  const renderBlock = (i: number) => {
    const raw = rawBlocks[i]!;
    const uid = uidByOrd.get(i) ?? null;
    const isEditing = editingIndex === i;
    return (
      <BlockRow
        key={uid ? `blk-${uid}` : `blk-ord-${i}`}
        index={i}
        blockUid={uid}
        raw={raw}
        sectionNumber={sectionNumbers.get(i)}
        isEditing={isEditing}
        isCurrent={currentBlock === i && !isEditing}
        isReadPoint={readPointOffset >= 0 && i === readPointOffset}
        isReaderFocused={readerFocusBlock === i || (focusedIndex === i && !isEditing)}
        isSpeaking={speakingBlock === i}
        extractHighlights={highlightsByBlock.get(i)}
        bionicMode={bionicMode}
        clozeMaskWords={clozeMaskWords}
        revealedMaskWords={revealedMaskWords}
        onRevealMaskWord={hasRevealMaskWord ? handleRevealMaskWord : undefined}
        caretRef={caretRef}
        caretEdgeRef={caretEdgeRef}
        wikiCandidates={wikiCandidates}
        slashIdx={isEditing ? slashIdx : 0}
        wikiIdx={isEditing ? wikiIdx : 0}
        onOverlayChange={handleOverlayChange}
        onStepOverlay={handleStepOverlay}
        onCommitRaw={handleCommitRaw}
        onExitEdit={handleExitEdit}
        onSplitAt={handleSplitAt}
        onMergePrevious={handleMergePrevious}
        onFocusBlock={handleFocusBlock}
        onInsertBelow={handleInsertBelow}
        onStartEdit={handleStartEditBlock}
        onSetReadPoint={hasSetReadPoint ? handleSetReadPoint : undefined}
        onSplitDocBlock={hasSplitDocBlock ? handleSplitDocBlock : undefined}
        onMoveBlock={handleMoveBlock}
        onUploadImage={handleUploadImage}
        onWikiClick={hasWikiClick ? handleWikiClick : undefined}
        onSlashPickRef={slashPickRef}
        onWikiPickRef={wikiPickRef}
      />
    );
  };

  const renderedIndices: number[] = [];
  const startIdx = virt.virtualized ? virt.startIndex : 0;
  const endIdx = virt.virtualized ? virt.endIndex : rawBlocks.length - 1;
  for (let i = startIdx; i <= endIdx; i += 1) {
    renderedIndices.push(i);
  }

  return (
    <div
      className={
        virt.virtualized
          ? 'prose is-virtualized'
          : isLongDoc
            ? 'prose is-long-doc'
            : 'prose'
      }
      ref={proseRef}
      onMouseUp={handleMouseUp}
      onDoubleClick={handleDoubleClick}
    >
      {virt.virtualized && virt.extraBefore.map((idx) => renderBlock(idx))}
      {virt.virtualized && virt.topSpacerPx > 0 && (
        <div
          className="blk-virt-spacer"
          style={{ height: `${Math.round(virt.topSpacerPx)}px` }}
          aria-hidden="true"
        />
      )}
      {renderedIndices.map((idx) => renderBlock(idx))}
      {virt.virtualized && virt.bottomSpacerPx > 0 && (
        <div
          className="blk-virt-spacer"
          style={{ height: `${Math.round(virt.bottomSpacerPx)}px` }}
          aria-hidden="true"
        />
      )}
      {virt.virtualized && virt.extraAfter.map((idx) => renderBlock(idx))}

      <SlashMenu
        open={Boolean(overlay.slash)}
        query={overlay.slash?.query ?? ''}
        activeIndex={slashIdx}
        x={overlay.slash?.x ?? 0}
        y={overlay.slash?.y ?? 0}
        allowSplitDoc={Boolean(onSplitDocBlock)}
        onSelect={(cmd) => slashPickRef.current?.(cmd)}
        onHoverIndex={setSlashIdx}
        onClose={() => setOverlay({ slash: null, wiki: null })}
      />

      <WikiSuggest
        open={Boolean(overlay.wiki)}
        query={overlay.wiki?.query ?? ''}
        candidates={wikiCandidates}
        activeIndex={wikiIdx}
        x={overlay.wiki?.x ?? 0}
        y={overlay.wiki?.y ?? 0}
        onSelect={(opt) => wikiPickRef.current?.(opt)}
        onHoverIndex={setWikiIdx}
        onClose={() => setOverlay({ slash: null, wiki: null })}
      />
    </div>
  );
}
