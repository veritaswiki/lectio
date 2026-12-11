import { useEffect } from 'react';
import { plainText } from '../../../shared/parser.ts';
import type { Card, Topic } from '../../../shared/types.ts';
import { isEditableElement } from '../../lib/dom.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface UseReadingShortcutsOptions {
  topic: Topic | null;
  topics: Topic[];
  activeCard: Card | null;
  editingBlock: number | null;
  hasVocabTarget: boolean;
  blocks: readonly string[];
  currentBlock: number;
  readerFocusBlock: number | null;
  zenMode: boolean;
  findOpen: boolean;
  selection: { text: string; blockIndex: number; blockUid: string | null } | null;
  onSetReaderFocusBlock: (idx: number) => void;
  onJumpToBlock: (idx: number) => void;
  onRequestEditBlock: (idx: number) => void;
  onSetReadPoint: (idx: number) => Promise<void> | void;
  onToggleUnseenVocab: () => void;
  onToggleFocusDim: () => void;
  onToggleZen: () => void;
  onOpenFind: (selectAll?: boolean) => void;
  onCloseFind: () => void;
  onToggleDismissCurrentTopic: () => Promise<void> | void;
  onOpenTopic: (topicId: string) => void;
  onOpenParams: () => void;
  onOpenConfirmDone: () => void;
  onOpenBranchStats: () => void;
  onCreateExtractFromText: (
    text: string,
    blockIndex: number,
    blockUid: string | null,
    opts?: { asChildTopic?: boolean; openChildAfter?: boolean },
  ) => Promise<void> | void;
  onCreateInlineClozeFromSelection?: () => Promise<void> | void;
  onStartClozeFromSelection: () => void;
  onStartQaFromSelection: () => void;
  onSplitFromSelection: () => void;
  toast: ToastFn;
}

/**
 * Reader keyboard shortcuts:
 * J/K, H, E, B, L, F, Z, Esc, ⌥B/X/Z/Q/S, ⌘⇧P, ⌘⇧Enter, ⌘F, ⌘D, ⌘↑
 */
export function useReadingShortcuts({
  topic,
  topics,
  activeCard,
  editingBlock,
  hasVocabTarget,
  blocks,
  currentBlock,
  readerFocusBlock,
  zenMode,
  findOpen,
  selection,
  onSetReaderFocusBlock,
  onJumpToBlock,
  onRequestEditBlock,
  onSetReadPoint,
  onToggleUnseenVocab,
  onToggleFocusDim,
  onToggleZen,
  onOpenFind,
  onCloseFind,
  onToggleDismissCurrentTopic,
  onOpenTopic,
  onOpenParams,
  onOpenConfirmDone,
  onOpenBranchStats,
  onCreateExtractFromText,
  onCreateInlineClozeFromSelection,
  onStartClozeFromSelection,
  onStartQaFromSelection,
  onSplitFromSelection,
  toast,
}: UseReadingShortcutsOptions): void {
  useEffect(() => {
    if (!topic || activeCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingBlock !== null || hasVocabTarget) return;
      if (isEditableElement(document.activeElement)) return;
      if (document.querySelector('.scrim, .float-menu')) return;

      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        if (e.code === 'KeyB') {
          e.preventDefault();
          onOpenBranchStats();
          return;
        }
        if (selection) {
          if (e.code === 'KeyX') {
            e.preventDefault();
            void onCreateExtractFromText(selection.text, selection.blockIndex, selection.blockUid, {
              asChildTopic: true,
              openChildAfter: e.shiftKey,
            });
          } else if (e.code === 'KeyZ') {
            e.preventDefault();
            if (!e.shiftKey && onCreateInlineClozeFromSelection) {
              void onCreateInlineClozeFromSelection();
            } else {
              onStartClozeFromSelection();
            }
          } else if (e.code === 'KeyQ') {
            e.preventDefault();
            onStartQaFromSelection();
          } else if (e.code === 'KeyS') {
            e.preventDefault();
            onSplitFromSelection();
          }
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.shiftKey && e.code === 'KeyP') {
          e.preventDefault();
          onOpenParams();
          return;
        }
        if (e.shiftKey && e.key === 'Enter' && !topic.is_folder) {
          e.preventDefault();
          onOpenConfirmDone();
          return;
        }
        if (e.code === 'KeyF') {
          e.preventDefault();
          onOpenFind(true);
          return;
        }
        if (e.code === 'KeyD') {
          e.preventDefault();
          void onToggleDismissCurrentTopic();
          return;
        }
        if (e.key === 'ArrowUp' && topic.parent_id) {
          const parentTopic = topics.find((t) => t.id === topic.parent_id);
          if (parentTopic) {
            e.preventDefault();
            if (!parentTopic.is_folder) {
              onOpenTopic(parentTopic.id);
              toast(`已沿层级锁定来源：「${parentTopic.title}」`);
            } else {
              toast(`所属上级目录：「${parentTopic.title}」`);
            }
            return;
          }
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'j' || k === 'k') {
        if (blocks.length === 0) return;
        e.preventDefault();
        const base = readerFocusBlock ?? currentBlock;
        const next = Math.max(0, Math.min(blocks.length - 1, base + (k === 'j' ? 1 : -1)));
        onSetReaderFocusBlock(next);
        onJumpToBlock(next);
      } else if (k === 'h') {
        if (selection) {
          e.preventDefault();
          void onCreateExtractFromText(selection.text, selection.blockIndex, selection.blockUid);
        } else if (readerFocusBlock !== null) {
          e.preventDefault();
          const uid = topic.blocks?.find((b) => b.ord === readerFocusBlock)?.uid ?? null;
          void onCreateExtractFromText(plainText(blocks[readerFocusBlock] ?? ''), readerFocusBlock, uid);
        }
      } else if (k === 'e') {
        if (blocks.length === 0) return;
        e.preventDefault();
        onRequestEditBlock(readerFocusBlock ?? currentBlock);
      } else if (k === 'b' && readerFocusBlock !== null) {
        e.preventDefault();
        void onSetReadPoint(readerFocusBlock);
      } else if (k === 'l') {
        e.preventDefault();
        onToggleUnseenVocab();
      } else if (k === 'f') {
        e.preventDefault();
        onToggleFocusDim();
      } else if (k === 'z') {
        e.preventDefault();
        onToggleZen();
      } else if (e.key === 'Escape') {
        if (findOpen) {
          e.preventDefault();
          onCloseFind();
        } else if (zenMode) {
          e.preventDefault();
          onToggleZen();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCard,
    blocks,
    currentBlock,
    editingBlock,
    findOpen,
    hasVocabTarget,
    onCloseFind,
    onCreateExtractFromText,
    onCreateInlineClozeFromSelection,
    onJumpToBlock,
    onOpenBranchStats,
    onOpenConfirmDone,
    onOpenFind,
    onOpenParams,
    onOpenTopic,
    onRequestEditBlock,
    onSetReadPoint,
    onSetReaderFocusBlock,
    onSplitFromSelection,
    onStartClozeFromSelection,
    onStartQaFromSelection,
    onToggleDismissCurrentTopic,
    onToggleFocusDim,
    onToggleUnseenVocab,
    onToggleZen,
    readerFocusBlock,
    selection,
    toast,
    topic,
    topics,
    zenMode,
  ]);
}
