import { useCallback, useEffect, useState, type RefObject } from 'react';
import { plainText } from '../../../shared/parser.ts';
import type { Extract, Topic } from '../../../shared/types.ts';
import { api, type TopicPatch } from '../../api/client.ts';
import { extractSentenceFromBlockRange } from '../../lib/domTextMap.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { CardComposerState, MarginTab } from './ReadingMargin.tsx';
import type { SelectionState } from './SelectionBar.tsx';
import {
  buildComposerFromExtract,
  buildComposerFromSelection,
  findMatchingChildTopic,
  parseSafeBlockIndex,
} from './readingOverlayHelpers.ts';

export interface SplitTarget {
  text: string;
  blockIndex: number;
}

export interface UseReadingOverlaysOptions {
  topic: Topic | null;
  topics: readonly Topic[];
  blocks: readonly string[];
  proseRef: RefObject<HTMLDivElement | null>;
  onSelectMarginTab: (tab: MarginTab) => void;
  onOpenMargin: () => void;
  onOpenTopic: (topicId: string) => void;
  onEditTopic?: (topicId: string) => void;
  onPatchTopic: (topicId: string, patch: TopicPatch, opts?: { keepalive?: boolean; reload?: boolean }) => Promise<Topic>;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export interface ReadingOverlaysController {
  busy: boolean;
  selection: SelectionState | null;
  clearSelection: () => void;
  captureSelection: () => void;
  cardComposer: CardComposerState | null;
  setCardComposer: (next: CardComposerState | null) => void;
  branchStatsOpen: boolean;
  setBranchStatsOpen: (open: boolean) => void;
  paramsOpen: boolean;
  setParamsOpen: (open: boolean) => void;
  annotateTarget: Extract | null;
  setAnnotateTarget: (target: Extract | null) => void;
  deleteTarget: Extract | null;
  setDeleteTarget: (target: Extract | null) => void;
  splitTarget: SplitTarget | null;
  setSplitTarget: (target: SplitTarget | null) => void;
  noteSeedText: string | null;
  setNoteSeedText: (text: string | null) => void;
  batchKnownTargets: string[] | null;
  setBatchKnownTargets: (targets: string[] | null) => void;
  confirmDoneOpen: boolean;
  setConfirmDoneOpen: (open: boolean) => void;
  createExtractFromText: (
    text: string,
    blockIndex: number,
    blockUid: string | null,
    opts?: { openNoteAfter?: boolean; asChildTopic?: boolean; openChildAfter?: boolean },
  ) => Promise<void>;
  startClozeFromSelection: () => void;
  startQaFromSelection: () => void;
  synthesizeNoteFromSelection: () => void;
  splitFromSelection: () => void;
  openExtractInStudio: (ex: Extract) => void;
  promoteExtractToTopic: (ex: Extract) => Promise<void>;
  handleOpenExtract: (ex: Extract, mode: 'read' | 'edit') => Promise<void>;
  submitComposerCard: (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => Promise<void>;
}

export function useReadingOverlays({
  topic,
  topics,
  blocks,
  proseRef,
  onSelectMarginTab,
  onOpenMargin,
  onOpenTopic,
  onEditTopic,
  onPatchTopic,
  onRefreshSnapshot,
  toast,
}: UseReadingOverlaysOptions): ReadingOverlaysController {
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [cardComposer, setCardComposer] = useState<CardComposerState | null>(null);
  const [branchStatsOpen, setBranchStatsOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [annotateTarget, setAnnotateTarget] = useState<Extract | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Extract | null>(null);
  const [splitTarget, setSplitTarget] = useState<SplitTarget | null>(null);
  const [noteSeedText, setNoteSeedText] = useState<string | null>(null);
  const [batchKnownTargets, setBatchKnownTargets] = useState<string[] | null>(null);
  const [confirmDoneOpen, setConfirmDoneOpen] = useState(false);

  useEffect(() => {
    setSelection(null);
    setCardComposer(null);
    setBranchStatsOpen(false);
    setBatchKnownTargets(null);
    setConfirmDoneOpen(false);
    setParamsOpen(false);
    setAnnotateTarget(null);
    setDeleteTarget(null);
    setSplitTarget(null);
  }, [topic?.id]);

  const clearSelection = useCallback(() => {
    setSelection(null);
  }, []);

  const dismissSelectionAndOpenMargin = useCallback(
    (tab: MarginTab) => {
      setSelection(null);
      window.getSelection()?.removeAllRanges();
      onSelectMarginTab(tab);
      onOpenMargin();
    },
    [onOpenMargin, onSelectMarginTab],
  );

  const runBusy = useCallback(
    async <T,>(task: () => Promise<T>, fallbackError: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        return await task();
      } catch (err: unknown) {
        toast(errorMessage(err, fallbackError), true);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );

  const captureSelection = useCallback(() => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !proseRef.current) return;
    const text = s.toString().trim();
    if (text.length < 2) {
      setSelection(null);
      return;
    }
    const range = s.getRangeAt(0);
    if (!proseRef.current.contains(range.startContainer)) return;
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const anchorEl =
      range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as HTMLElement);
    const blk = anchorEl?.closest<HTMLElement>('.blk') ?? null;
    const blockIndex = parseSafeBlockIndex(blk?.dataset.blockIndex);
    const blockUid = blk?.dataset.blockUid ?? topic?.blocks?.find((b) => b.ord === blockIndex)?.uid ?? null;
    const sentence = extractSentenceFromBlockRange(blk, range, text);
    setSelection({ text, rect, blockIndex, blockUid, sentence });
  }, [proseRef, topic?.blocks]);

  useEffect(() => {
    const clearIfCollapsed = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed || s.toString().trim().length < 2) {
        setSelection(null);
      }
    };
    const onPointerEvent = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.selection-bar')) return;
      clearIfCollapsed();
    };
    window.addEventListener('mousedown', onPointerEvent);
    window.addEventListener('mouseup', onPointerEvent);
    document.addEventListener('selectionchange', clearIfCollapsed);
    return () => {
      window.removeEventListener('mousedown', onPointerEvent);
      window.removeEventListener('mouseup', onPointerEvent);
      document.removeEventListener('selectionchange', clearIfCollapsed);
    };
  }, []);

  const createExtractFromText = useCallback(
    async (
      text: string,
      blockIndex: number,
      blockUid: string | null,
      opts?: { openNoteAfter?: boolean; asChildTopic?: boolean; openChildAfter?: boolean },
    ) => {
      if (!topic || !text.trim()) return;
      await runBusy(async () => {
        const res = await api.createExtract({
          topic_id: topic.id,
          text: text.trim(),
          block_index: blockIndex,
          block_uid: blockUid,
          as_child_topic: opts?.asChildTopic ?? true,
        });
        dismissSelectionAndOpenMargin('extracts');
        const snippet = plainText(blocks[blockIndex] ?? text).slice(0, 120);
        void onPatchTopic(
          topic.id,
          { read_offset: blockIndex, read_point_text: snippet || null },
          { reload: false },
        ).catch(() => {});
        await onRefreshSnapshot();
        if (res.child_topic) {
          if (opts?.openChildAfter) {
            toast(`已摘录并进入子主题「${res.child_topic.title}」`);
            onOpenTopic(res.child_topic.id);
          } else {
            toast(`已创建下级摘录子主题「${res.child_topic.title}」 · 已同步阅读点`);
          }
        } else {
          toast(
            res.auto_cards.length > 0
              ? `已摘录，并生成 ${res.auto_cards.length} 张下级挖空卡`
              : '已摘录到研读栏',
          );
        }
        if (opts?.openNoteAfter) setAnnotateTarget(res.extract);
      }, '摘录失败');
    },
    [blocks, dismissSelectionAndOpenMargin, onOpenTopic, onPatchTopic, onRefreshSnapshot, runBusy, toast, topic],
  );

  const startClozeFromSelection = useCallback(() => {
    if (!selection) return;
    setCardComposer(buildComposerFromSelection('cloze', selection, blocks));
    dismissSelectionAndOpenMargin('extracts');
  }, [blocks, dismissSelectionAndOpenMargin, selection]);

  const startQaFromSelection = useCallback(() => {
    if (!selection) return;
    setCardComposer(buildComposerFromSelection('qa', selection, blocks));
    dismissSelectionAndOpenMargin('extracts');
  }, [blocks, dismissSelectionAndOpenMargin, selection]);

  const synthesizeNoteFromSelection = useCallback(() => {
    if (!selection) return;
    setNoteSeedText(selection.text);
    dismissSelectionAndOpenMargin('note');
  }, [dismissSelectionAndOpenMargin, selection]);

  const splitFromSelection = useCallback(() => {
    if (!selection) return;
    setSplitTarget({ text: selection.text, blockIndex: selection.blockIndex });
    setSelection(null);
  }, [selection]);

  const openExtractInStudio = useCallback(
    (ex: Extract) => {
      setCardComposer(buildComposerFromExtract(ex));
      onSelectMarginTab('extracts');
      onOpenMargin();
    },
    [onOpenMargin, onSelectMarginTab],
  );

  const promoteExtractToTopic = useCallback(
    async (ex: Extract) => {
      await runBusy(async () => {
        const res = await api.promoteExtractToTopic(ex.id);
        await onRefreshSnapshot();
        toast(`已升级为子主题「${res.child_topic.title}」`);
      }, '升级为子主题失败');
    },
    [onRefreshSnapshot, runBusy, toast],
  );

  const handleOpenExtract = useCallback(
    async (ex: Extract, mode: 'read' | 'edit') => {
      if (!topic) return;
      let targetTopicId = findMatchingChildTopic(ex, topic, topics)?.id ?? null;
      if (!targetTopicId) {
        const promotedId = await runBusy(async () => {
          const res = await api.promoteExtractToTopic(ex.id);
          await onRefreshSnapshot();
          return res.child_topic.id;
        }, '打开摘录子文档失败');
        if (!promotedId) return;
        targetTopicId = promotedId;
      }
      if (mode === 'edit') {
        (onEditTopic ?? onOpenTopic)(targetTopicId);
      } else {
        onOpenTopic(targetTopicId);
      }
    },
    [onEditTopic, onOpenTopic, onRefreshSnapshot, runBusy, topic, topics],
  );

  const submitComposerCard = useCallback(
    async (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => {
      if (!topic || !cardComposer) return;
      await runBusy(async () => {
        const resolvedBlockUid =
          cardComposer.blockUid ??
          topic.blocks?.find((b) => b.ord === cardComposer.blockIndex)?.uid ??
          null;
        const res = await api.createCard({
          topic_id: topic.id,
          extract_id: cardComposer.extractId ?? null,
          kind: payload.kind,
          front: payload.front,
          back: payload.back,
          block_uid: resolvedBlockUid,
        });
        setCardComposer(null);
        await onRefreshSnapshot();
        toast(
          payload.kind === 'cloze'
            ? `已生成 ${res.cards.length} 张挖空卡并挂接至本文下级`
            : '已生成问答纸卡并挂接至本文下级',
        );
      }, '制卡失败');
    },
    [cardComposer, onRefreshSnapshot, runBusy, toast, topic],
  );

  return {
    busy,
    selection,
    clearSelection,
    captureSelection,
    cardComposer,
    setCardComposer,
    branchStatsOpen,
    setBranchStatsOpen,
    paramsOpen,
    setParamsOpen,
    annotateTarget,
    setAnnotateTarget,
    deleteTarget,
    setDeleteTarget,
    splitTarget,
    setSplitTarget,
    noteSeedText,
    setNoteSeedText,
    batchKnownTargets,
    setBatchKnownTargets,
    confirmDoneOpen,
    setConfirmDoneOpen,
    createExtractFromText,
    startClozeFromSelection,
    startQaFromSelection,
    synthesizeNoteFromSelection,
    splitFromSelection,
    openExtractInStudio,
    promoteExtractToTopic,
    handleOpenExtract,
    submitComposerCard,
  };
}
