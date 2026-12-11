import { Bookmark, GripVertical, Pencil, Plus } from 'lucide-react';
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { ACCEPTED_IMAGE_MIME_RE, buildImageMarkdown } from '../../../shared/assets.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import {
  findNearestScrollContainer,
  focusWithoutScroll,
  preserveScrollTop,
} from '../../ui/scrollLock.ts';
import { BlockContent } from './BlockContent.tsx';
import {
  caretTextBefore,
  getCaretRect,
  isCaretAtBlockEnd,
  isCaretAtBlockStart,
  measureMarkdownCaretOffset,
  placeCaretAtEdge,
} from './caret.ts';
import { parseBlock, toggleTodoLineInMarkdown } from './markdown.ts';
import { serializeBlock } from './serialize.ts';
import { filterSlashCommands, type SlashCommandItem } from './SlashMenu.tsx';
import { buildWikiOptions, type WikiCandidate, type WikiOption } from './WikiSuggest.tsx';

export interface OverlaySignal {
  slash: { query: string; x: number; y: number } | null;
  wiki: { query: string; x: number; y: number } | null;
}

export interface BlockRowProps {
  index: number;
  blockUid: string | null;
  raw: string;
  sectionNumber?: string;
  isEditing: boolean;
  isCurrent: boolean;
  isReadPoint: boolean;
  isReaderFocused: boolean;
  isSpeaking: boolean;
  extractHighlights?: string[];
  bionicMode?: boolean;
  clozeMaskWords?: ReadonlySet<string>;
  revealedMaskWords?: ReadonlySet<string>;
  onRevealMaskWord?: (normalized: string) => void;
  caretRef: RefObject<Range | null>;
  caretEdgeRef: RefObject<'start' | 'end' | null>;
  wikiCandidates: readonly WikiCandidate[];
  slashIdx: number;
  wikiIdx: number;
  onOverlayChange: (signal: OverlaySignal) => void;
  onStepOverlay: (kind: 'slash' | 'wiki', delta: -1 | 1, max: number) => void;
  onCommitRaw: (index: number, nextRaw: string, reason?: string) => void;
  onExitEdit: () => void;
  onSplitAt: (index: number, offset: number) => void;
  onMergePrevious: (index: number) => void;
  onFocusBlock: (index: number, edge: 'start' | 'end') => void;
  onInsertBelow: (index: number, initialText?: string) => void;
  onStartEdit?: (index: number) => void;
  onSetReadPoint?: (index: number) => void;
  onSplitDocBlock?: (index: number) => void;
  onMoveBlock: (from: number, to: number) => void;
  onUploadImage?: (file: File) => Promise<string | null>;
  onWikiClick?: (title: string) => void;
  onSlashPickRef?: RefObject<((cmd: SlashCommandItem) => void) | null>;
  onWikiPickRef?: RefObject<((opt: WikiOption) => void) | null>;
}

function areHighlightsEqual(a?: string[], b?: string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areBlockRowPropsEqual(prev: BlockRowProps, next: BlockRowProps): boolean {
  if (
    prev.index !== next.index ||
    prev.blockUid !== next.blockUid ||
    prev.raw !== next.raw ||
    prev.sectionNumber !== next.sectionNumber ||
    prev.isEditing !== next.isEditing ||
    prev.isCurrent !== next.isCurrent ||
    prev.isReadPoint !== next.isReadPoint ||
    prev.isReaderFocused !== next.isReaderFocused ||
    prev.isSpeaking !== next.isSpeaking ||
    prev.bionicMode !== next.bionicMode ||
    prev.clozeMaskWords !== next.clozeMaskWords ||
    prev.revealedMaskWords !== next.revealedMaskWords ||
    !areHighlightsEqual(prev.extractHighlights, next.extractHighlights)
  ) {
    return false;
  }
  if (
    (prev.isEditing || next.isEditing) &&
    (prev.slashIdx !== next.slashIdx ||
      prev.wikiIdx !== next.wikiIdx ||
      prev.wikiCandidates !== next.wikiCandidates)
  ) {
    return false;
  }
  return (
    prev.onOverlayChange === next.onOverlayChange &&
    prev.onStepOverlay === next.onStepOverlay &&
    prev.onCommitRaw === next.onCommitRaw &&
    prev.onExitEdit === next.onExitEdit &&
    prev.onSplitAt === next.onSplitAt &&
    prev.onMergePrevious === next.onMergePrevious &&
    prev.onFocusBlock === next.onFocusBlock &&
    prev.onInsertBelow === next.onInsertBelow &&
    prev.onStartEdit === next.onStartEdit &&
    prev.onSetReadPoint === next.onSetReadPoint &&
    prev.onSplitDocBlock === next.onSplitDocBlock &&
    prev.onMoveBlock === next.onMoveBlock &&
    prev.onUploadImage === next.onUploadImage &&
    prev.onWikiClick === next.onWikiClick &&
    prev.onRevealMaskWord === next.onRevealMaskWord
  );
}

export const BlockRow = memo(function BlockRow({
  index,
  blockUid,
  raw,
  sectionNumber,
  isEditing,
  isCurrent,
  isReadPoint,
  isReaderFocused,
  isSpeaking,
  extractHighlights,
  bionicMode,
  clozeMaskWords,
  revealedMaskWords,
  onRevealMaskWord,
  caretRef,
  caretEdgeRef,
  wikiCandidates,
  slashIdx,
  wikiIdx,
  onOverlayChange,
  onStepOverlay,
  onCommitRaw,
  onExitEdit,
  onSplitAt,
  onMergePrevious,
  onFocusBlock,
  onInsertBelow,
  onStartEdit,
  onSetReadPoint,
  onSplitDocBlock,
  onMoveBlock,
  onUploadImage,
  onWikiClick,
  onSlashPickRef,
  onWikiPickRef,
}: BlockRowProps) {
  const readCopy = useWorkspaceCopy().reading;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const editingRef = useRef(isEditing);
  editingRef.current = isEditing;
  const composingRef = useRef(false);
  const [dragOver, setDragOver] = useState(false);

  const parsed = useMemo(() => parseBlock(raw), [raw]);

  useLayoutEffect(() => {
    if (!isEditing) return;
    const el = bodyRef.current;
    if (!el) return;

    const pendingRange = caretRef.current;
    const edge = caretEdgeRef.current;
    caretRef.current = null;
    caretEdgeRef.current = null;

    const scrollEl = findNearestScrollContainer(el);
    const savedScrollTop = scrollEl?.scrollTop ?? 0;
    focusWithoutScroll(el, scrollEl);
    const sel = window.getSelection();
    if (!sel) {
      preserveScrollTop(scrollEl, savedScrollTop);
      return;
    }
    sel.removeAllRanges();

    if (pendingRange && el.contains(pendingRange.startContainer)) {
      sel.addRange(pendingRange);
      preserveScrollTop(scrollEl, savedScrollTop);
      return;
    }
    placeCaretAtEdge(el, edge === 'start' ? 'start' : 'end');
    preserveScrollTop(scrollEl, savedScrollTop);
  }, [isEditing, caretRef, caretEdgeRef, raw]);

  const inlineOpts = useMemo(
    () => ({
      onWikiClick,
      extractHighlights,
      bionicMode: isEditing ? false : bionicMode,
      clozeMaskWords: isEditing ? undefined : clozeMaskWords,
      revealedMaskWords: isEditing ? undefined : revealedMaskWords,
      onRevealMaskWord: isEditing ? undefined : onRevealMaskWord,
    }),
    [
      bionicMode,
      clozeMaskWords,
      extractHighlights,
      isEditing,
      onRevealMaskWord,
      onWikiClick,
      revealedMaskWords,
    ],
  );

  const detectOverlays = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const before = caretTextBefore(el);
    const rect = getCaretRect(el);

    const wikiMatch = /\[\[([^[\]\n]*)$/.exec(before);
    if (wikiMatch) {
      onOverlayChange({
        slash: null,
        wiki: { query: wikiMatch[1] ?? '', x: rect.left, y: rect.bottom },
      });
      return;
    }

    const slashMatch = /^\/([^\s/]*)$/.exec(before.trimStart());
    if (slashMatch) {
      onOverlayChange({
        slash: { query: slashMatch[1] ?? '', x: rect.left, y: rect.bottom },
        wiki: null,
      });
      return;
    }

    onOverlayChange({ slash: null, wiki: null });
  }, [onOverlayChange]);

  const applySlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      const el = bodyRef.current;
      if (!el) return;
      onOverlayChange({ slash: null, wiki: null });

      if (cmd.action === 'split-doc') {
        onExitEdit();
        onSplitDocBlock?.(index);
        return;
      }

      const currentMd = serializeBlock(el, parsed.kind);
      const stripped = currentMd.replace(/^\s*\/[^\s/]*\s*/, '');
      let nextMd = stripped;
      if (cmd.action === 'prefix') {
        nextMd = cmd.prefix ? `${cmd.prefix}${stripped}` : stripped || ' ';
      } else if (cmd.action === 'template') {
        nextMd = cmd.template ?? stripped;
      } else if (cmd.action === 'inline') {
        nextMd = `${stripped}${cmd.template ?? ''}`;
      }
      caretEdgeRef.current = 'end';
      onCommitRaw(index, nextMd, `slash:${cmd.id}`);
    },
    [caretEdgeRef, index, onCommitRaw, onExitEdit, onOverlayChange, onSplitDocBlock, parsed.kind],
  );

  const applyWikiOption = useCallback(
    (opt: WikiOption) => {
      const el = bodyRef.current;
      if (!el) return;
      onOverlayChange({ slash: null, wiki: null });
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const node = range.startContainer;
        if (node.nodeType === Node.TEXT_NODE) {
          const txt = node.textContent ?? '';
          const before = txt.slice(0, range.startOffset);
          const idx = before.lastIndexOf('[[');
          if (idx >= 0) {
            const replaced = `${txt.slice(0, idx)}[[${opt.target}]]${txt.slice(range.startOffset)}`;
            node.textContent = replaced;
            const afterOffset = idx + opt.target.length + 4;
            const nextRange = document.createRange();
            nextRange.setStart(node, Math.min(replaced.length, afterOffset));
            nextRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(nextRange);
          }
        }
      }
      const nextMd = serializeBlock(el, parsed.kind);
      caretEdgeRef.current = 'end';
      onCommitRaw(index, nextMd, 'wiki');
    },
    [caretEdgeRef, index, onCommitRaw, onOverlayChange, parsed.kind],
  );

  if (isEditing && onSlashPickRef) onSlashPickRef.current = applySlashCommand;
  if (isEditing && onWikiPickRef) onWikiPickRef.current = applyWikiOption;

  const commitCurrent = useCallback(
    (exitAfter = false) => {
      const el = bodyRef.current;
      onOverlayChange({ slash: null, wiki: null });
      if (!el) {
        if (exitAfter) onExitEdit();
        return;
      }
      const next = serializeBlock(el, parsed.kind);
      if (next !== raw) {
        onCommitRaw(index, next, `edit:${index}`);
      }
      if (exitAfter) onExitEdit();
    },
    [index, onCommitRaw, onExitEdit, onOverlayChange, parsed.kind, raw],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!editingRef.current || composingRef.current) return;
    const el = bodyRef.current;
    if (!el) return;

    // Live overlay navigation
    const before = caretTextBefore(el);
    const wikiMatch = /\[\[([^[\]\n]*)$/.exec(before);
    const slashMatch = /^\/([^\s/]*)$/.exec(before.trimStart());

    if (wikiMatch) {
      const opts = buildWikiOptions(wikiCandidates, wikiMatch[1] ?? '');
      if (e.key === 'ArrowDown' && opts.length > 0) {
        e.preventDefault();
        onStepOverlay('wiki', 1, opts.length);
        return;
      }
      if (e.key === 'ArrowUp' && opts.length > 0) {
        e.preventDefault();
        onStepOverlay('wiki', -1, opts.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && opts.length > 0) {
        e.preventDefault();
        applyWikiOption(opts[Math.max(0, Math.min(opts.length - 1, wikiIdx))]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onOverlayChange({ slash: null, wiki: null });
        return;
      }
    }

    if (slashMatch) {
      const cmds = filterSlashCommands(slashMatch[1] ?? '');
      if (e.key === 'ArrowDown' && cmds.length > 0) {
        e.preventDefault();
        onStepOverlay('slash', 1, cmds.length);
        return;
      }
      if (e.key === 'ArrowUp' && cmds.length > 0) {
        e.preventDefault();
        onStepOverlay('slash', -1, cmds.length);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && cmds.length > 0) {
        e.preventDefault();
        applySlashCommand(cmds[Math.max(0, Math.min(cmds.length - 1, slashIdx))]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onOverlayChange({ slash: null, wiki: null });
        return;
      }
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      commitCurrent(true);
      return;
    }

    // Enter splits into new paragraph unless Shift+Enter or inside code/list/quote
    if (e.key === 'Enter' && !e.shiftKey && parsed.kind !== 'code' && parsed.kind !== 'ul' && parsed.kind !== 'ol' && parsed.kind !== 'todo') {
      e.preventDefault();
      const offset = measureMarkdownCaretOffset(el, raw, (root) => serializeBlock(root, parsed.kind));
      const latest = serializeBlock(el, parsed.kind);
      if (latest !== raw) onCommitRaw(index, latest, `edit:${index}`);
      onSplitAt(index, offset);
      return;
    }

    if (e.key === 'Backspace' && isCaretAtBlockStart(el)) {
      if (index > 0) {
        e.preventDefault();
        const latest = serializeBlock(el, parsed.kind);
        if (latest !== raw) onCommitRaw(index, latest, `edit:${index}`);
        onMergePrevious(index);
      }
      return;
    }

    if (e.key === 'ArrowUp' && !e.shiftKey && isCaretAtBlockStart(el) && index > 0) {
      e.preventDefault();
      commitCurrent(false);
      onFocusBlock(index - 1, 'end');
      return;
    }

    if (e.key === 'ArrowDown' && !e.shiftKey && isCaretAtBlockEnd(el)) {
      e.preventDefault();
      commitCurrent(false);
      onFocusBlock(index + 1, 'start');
    }
  };

  const handlePaste = async (e: ClipboardEvent<HTMLDivElement>) => {
    if (!editingRef.current) return;
    const files = Array.from(e.clipboardData.files ?? []).filter((f) =>
      ACCEPTED_IMAGE_MIME_RE.test(f.type || ''),
    );
    if (files.length > 0 && onUploadImage) {
      e.preventDefault();
      const rel = await onUploadImage(files[0]!);
      if (rel) {
        const md = buildImageMarkdown(files[0]!.name.replace(/\.[^.]+$/, ''), rel);
        onInsertBelow(index, md);
      }
      return;
    }
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    setDragOver(false);
    const fromIdxStr = e.dataTransfer.getData('application/x-symbiote-block');
    if (fromIdxStr) {
      e.preventDefault();
      const fromIdx = Number.parseInt(fromIdxStr, 10);
      if (!Number.isNaN(fromIdx) && fromIdx !== index) {
        onMoveBlock(fromIdx, index);
      }
      return;
    }
    const files = Array.from(e.dataTransfer.files ?? []).filter((f) =>
      ACCEPTED_IMAGE_MIME_RE.test(f.type || ''),
    );
    if (files.length > 0 && onUploadImage) {
      e.preventDefault();
      const rel = await onUploadImage(files[0]!);
      if (rel) {
        const md = buildImageMarkdown(files[0]!.name.replace(/\.[^.]+$/, ''), rel);
        onInsertBelow(index, md);
      }
    }
  };

  const handleToggleTodo = useCallback(
    (itemIdx: number) => {
      const next = toggleTodoLineInMarkdown(raw, itemIdx);
      onCommitRaw(index, next, `todo:${index}`);
    },
    [index, onCommitRaw, raw],
  );

  return (
    <div
      className={[
        'blk',
        `blk--${parsed.kind}`,
        isCurrent ? 'is-current' : '',
        isReadPoint ? 'is-readpoint' : '',
        isReaderFocused ? 'is-reader-focus' : '',
        isSpeaking ? 'is-speaking' : '',
        isEditing ? 'is-editing' : '',
        dragOver ? 'is-dragover' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-block-index={index}
      data-block-uid={blockUid ?? undefined}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-symbiote-block') ||
          e.dataTransfer.types.includes('Files')
        ) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDrop(e)}
    >
      <div className="blk-gutter" aria-hidden={!isEditing}>
        <button
          type="button"
          className="blk-gutter-btn"
          title={readCopy.gutterInsert}
          aria-label={readCopy.gutterInsert}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onInsertBelow(index, '');
          }}
        >
          <Plus size={12} strokeWidth={1.85} />
        </button>
        {onStartEdit && !isEditing && (
          <button
            type="button"
            className="blk-gutter-btn"
            title={readCopy.gutterEdit}
            aria-label={readCopy.gutterEdit}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit(index);
            }}
          >
            <Pencil size={11.5} strokeWidth={1.8} />
          </button>
        )}
        {onSetReadPoint && (
          <button
            type="button"
            className={`blk-gutter-btn${isReadPoint ? ' is-active' : ''}`}
            title={readCopy.gutterReadpoint}
            aria-label={readCopy.gutterReadpoint}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onSetReadPoint(index);
            }}
          >
            <Bookmark size={11.5} strokeWidth={1.8} />
          </button>
        )}
        <span
          className="blk-gutter-drag"
          draggable
          title={readCopy.gutterDrag}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('application/x-symbiote-block', String(index));
          }}
        >
          <GripVertical size={12} strokeWidth={1.75} />
        </span>
      </div>

      {sectionNumber && (
        <span className="blk-sec-num mono" aria-hidden="true">
          {sectionNumber}
        </span>
      )}

      <div
        ref={bodyRef}
        className="blk-body"
        contentEditable={isEditing}
        suppressContentEditableWarning
        spellCheck={false}
        role={isEditing ? 'textbox' : undefined}
        aria-multiline={isEditing ? true : undefined}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          detectOverlays();
        }}
        onInput={() => {
          if (!composingRef.current) detectOverlays();
        }}
        onKeyUp={() => {
          if (editingRef.current && !composingRef.current) detectOverlays();
        }}
        onBlur={() => {
          if (editingRef.current) commitCurrent(true);
        }}
        onKeyDown={handleKeyDown}
        onPaste={(e) => void handlePaste(e)}
      >
        <BlockContent
          parsed={parsed}
          options={inlineOpts}
          onToggleTodoItem={handleToggleTodo}
        />
      </div>
    </div>
  );
}, areBlockRowPropsEqual);
