import { useCallback, useEffect, useState, type RefObject } from 'react';
import { deriveChildExtractTitle } from '../../../shared/knowledgeTree.ts';
import { plainText } from '../../../shared/parser.ts';
import { formatClozeToken } from '../../../shared/syntaxBuilders.ts';
import { buildInstantClozePayload } from '../../../shared/todayFlow.ts';
import type { Extract, Topic } from '../../../shared/types.ts';
import { api, type TopicPatch } from '../../api/client.ts';
import { extractSentenceFromBlockRange } from '../../lib/domTextMap.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { CardComposerState, MarginTab } from './ReadingMargin.tsx';
import type { SelectionState } from './SelectionBar.tsx';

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
  isGuestPreview?: boolean;
  onGuestCreateCard?: (input: { topicId: string; front: string; back: string; kind: 'cloze' | 'qa'; blockUid?: string | null }) => unknown;
  onUndo?: () => Promise<void> | void;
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
  instantClozeFromSelection: () => Promise<void>;
  startClozeFromSelection: () => void;
  startQaFromSelection: () => void;
  synthesizeNoteFromSelection: () => void;
  splitFromSelection: () => void;
  openExtractInStudio: (ex: Extract) => void;
  promoteExtractToTopic: (ex: Extract) => Promise<void>;
  handleOpenExtract: (ex: Extract, mode: 'read' | 'edit') => Promise<void>;
  submitComposerCard: (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => Promise<void>;
}

function normalizeExcerptText(text: string): string {
  return text.replace(/[#>*`\[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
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
  isGuestPreview = false,
  onGuestCreateCard,
  onUndo,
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

  // Reset per-document overlays & dialogs on topic change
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

    const blk = (range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : (range.startContainer as HTMLElement)
    )?.closest<HTMLElement>('.blk');
    const blockIndex = blk ? Number(blk.dataset.blockIndex) : 0;
    const blockUid = blk?.dataset.blockUid ?? topic?.blocks?.find((b) => b.ord === blockIndex)?.uid ?? null;
    const sentence = extractSentenceFromBlockRange(blk ?? null, range, text);
    setSelection({ text, rect, blockIndex, blockUid, sentence });
  }, [proseRef, topic?.blocks]);

  useEffect(() => {
    const clearIfCollapsed = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed || s.toString().trim().length < 2) {
        setSelection(null);
      }
    };
    const onDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.selection-bar')) return;
      clearIfCollapsed();
    };
    const onUp = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.selection-bar')) return;
      clearIfCollapsed();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    document.addEventListener('selectionchange', clearIfCollapsed);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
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
      const shouldSpawnChild = opts?.asChildTopic ?? true;
      setBusy(true);
      try {
        const res = await api.createExtract({
          topic_id: topic.id,
          text: text.trim(),
          block_index: blockIndex,
          block_uid: blockUid,
          as_child_topic: shouldSpawnChild,
        });
        setSelection(null);
        window.getSelection()?.removeAllRanges();
        onSelectMarginTab('extracts');
        onOpenMargin();
        // SuperMemo Reading Point: auto-record extract location on the parent topic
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
      } catch (err: unknown) {
        toast(errorMessage(err, '摘录失败'), true);
      } finally {
        setBusy(false);
      }
    },
    [blocks, onOpenMargin, onOpenTopic, onPatchTopic, onRefreshSnapshot, onSelectMarginTab, toast, topic],
  );

  const instantClozeFromSelection = useCallback(async () => {
    if (!topic || !selection) return;
    const snap = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    const rawBlock = blocks[snap.blockIndex] ?? snap.sentence ?? snap.text;
    const payload = buildInstantClozePayload({
      selectedText: snap.text,
      blockText: rawBlock,
      sentence: snap.sentence,
    });
    if (!payload) return;
    const resolvedBlockUid =
      snap.blockUid ?? topic.blocks?.find((b) => b.ord === snap.blockIndex)?.uid ?? null;
    if (isGuestPreview && onGuestCreateCard) {
      onGuestCreateCard({
        topicId: topic.id,
        front: payload.front,
        back: payload.back,
        kind: 'cloze',
        blockUid: resolvedBlockUid,
      });
      toast('已生成体验挖空卡（未写入云端）');
      return;
    }
    setBusy(true);
    try {
      const res = await api.createCard({
        topic_id: topic.id,
        extract_id: null,
        kind: 'cloze',
        front: payload.front,
        back: payload.back,
        block_uid: resolvedBlockUid,
      });
      void onRefreshSnapshot();
      toast(
        res.cards.length > 1
          ? `已闪电制卡 · ${res.cards.length} 张挖空卡`
          : '已闪电制卡 · 挖空卡已入队',
        onUndo ? { action: { label: '撤销', onClick: () => void onUndo() } } : undefined,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '闪电制卡失败'), true);
    } finally {
      setBusy(false);
    }
  }, [blocks, isGuestPreview, onGuestCreateCard, onRefreshSnapshot, onUndo, selection, toast, topic]);

  const startClozeFromSelection = useCallback(() => {
    if (!selection) return;
    const raw = blocks[selection.blockIndex] ?? selection.text;
    const clozeToken = formatClozeToken(selection.text);
    const draft = raw.includes(selection.text)
      ? raw.replace(selection.text, clozeToken)
      : clozeToken;
    setCardComposer({
      mode: 'cloze',
      blockIndex: selection.blockIndex,
      blockUid: selection.blockUid,
      extractId: null,
      clozeText: draft,
      qaFront: '',
      qaBack: selection.text,
    });
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onSelectMarginTab('extracts');
    onOpenMargin();
  }, [blocks, onOpenMargin, onSelectMarginTab, selection]);

  const startQaFromSelection = useCallback(() => {
    if (!selection) return;
    setCardComposer({
      mode: 'qa',
      blockIndex: selection.blockIndex,
      blockUid: selection.blockUid,
      extractId: null,
      clozeText: selection.text,
      qaFront: '',
      qaBack: selection.text,
    });
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onSelectMarginTab('extracts');
    onOpenMargin();
  }, [onOpenMargin, onSelectMarginTab, selection]);

  const synthesizeNoteFromSelection = useCallback(() => {
    if (!selection) return;
    setNoteSeedText(selection.text);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onSelectMarginTab('note');
    onOpenMargin();
  }, [onOpenMargin, onSelectMarginTab, selection]);

  const splitFromSelection = useCallback(() => {
    if (!selection) return;
    setSplitTarget({ text: selection.text, blockIndex: selection.blockIndex });
    setSelection(null);
  }, [selection]);

  const openExtractInStudio = useCallback(
    (ex: Extract) => {
      setCardComposer({
        mode: 'cloze',
        blockIndex: Math.max(0, ex.block_index),
        blockUid: ex.block_uid,
        extractId: ex.id,
        clozeText: ex.text,
        qaFront: '',
        qaBack: ex.text,
      });
      onSelectMarginTab('extracts');
      onOpenMargin();
    },
    [onOpenMargin, onSelectMarginTab],
  );

  const promoteExtractToTopic = useCallback(
    async (ex: Extract) => {
      setBusy(true);
      try {
        const res = await api.promoteExtractToTopic(ex.id);
        await onRefreshSnapshot();
        toast(`已升级为子主题「${res.child_topic.title}」`);
      } catch (err: unknown) {
        toast(errorMessage(err, '升级为子主题失败'), true);
      } finally {
        setBusy(false);
      }
    },
    [onRefreshSnapshot, toast],
  );

  const handleOpenExtract = useCallback(
    async (ex: Extract, mode: 'read' | 'edit') => {
      if (!topic) return;
      const expectedTitle = deriveChildExtractTitle(ex.text, topic.title);
      const expectedNorm = normalizeExcerptText(expectedTitle).replace(/…$/, '');
      const excerptNorm = normalizeExcerptText(ex.text);
      const childCandidates = topics.filter(
        (item) => item.parent_id === topic.id && !item.is_folder,
      );
      const existingChild =
        childCandidates.find((item) => item.title.trim() === expectedTitle.trim()) ??
        childCandidates.find((item) => {
          const itemTitleNorm = normalizeExcerptText(item.title).replace(/…$/, '');
          if (itemTitleNorm && expectedNorm && itemTitleNorm === expectedNorm) return true;
          if (item.body) {
            const itemBodyNorm = normalizeExcerptText(item.body);
            if (excerptNorm.length >= 8 && itemBodyNorm.startsWith(excerptNorm.slice(0, 48))) {
              return true;
            }
          }
          if (itemTitleNorm.length >= 8 && excerptNorm.startsWith(itemTitleNorm)) {
            return true;
          }
          return false;
        });

      let targetTopicId = existingChild?.id ?? null;
      if (!targetTopicId) {
        setBusy(true);
        try {
          const res = await api.promoteExtractToTopic(ex.id);
          await onRefreshSnapshot();
          targetTopicId = res.child_topic.id;
        } catch (err: unknown) {
          toast(errorMessage(err, '打开摘录子文档失败'), true);
          return;
        } finally {
          setBusy(false);
        }
      }

      if (mode === 'edit') {
        (onEditTopic ?? onOpenTopic)(targetTopicId);
      } else {
        onOpenTopic(targetTopicId);
      }
    },
    [onEditTopic, onOpenTopic, onRefreshSnapshot, toast, topic, topics],
  );

  const submitComposerCard = useCallback(
    async (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => {
      if (!topic || !cardComposer) return;
      setBusy(true);
      try {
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
      } catch (err: unknown) {
        toast(errorMessage(err, '制卡失败'), true);
      } finally {
        setBusy(false);
      }
    },
    [cardComposer, onRefreshSnapshot, toast, topic],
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
    instantClozeFromSelection,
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
