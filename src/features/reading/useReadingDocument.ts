import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { splitBody } from '../../../shared/blocks.ts';
import { plainText } from '../../../shared/parser.ts';
import type { AtomicNote, Extract, Topic, VocabPayload } from '../../../shared/types.ts';
import { findTopicByWikiTitle } from '../../../shared/wiki.ts';
import { api, type TopicPatch } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn, ToastOptions } from '../../ui/Toast.tsx';
import { parseBlock } from '../editor/markdown.ts';
import { saveStateLabel, useAutosave, type SaveState } from '../editor/useAutosave.ts';
import type { WikiCandidate } from '../editor/WikiSuggest.tsx';
import type { OutlineSection } from './ReadingMargin.tsx';

export interface UseReadingDocumentOptions {
  topic: Topic | null;
  topics: readonly Topic[];
  extracts: readonly Extract[];
  notes: readonly AtomicNote[];
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onPatchTopic: (topicId: string, patch: TopicPatch, opts?: { keepalive?: boolean; reload?: boolean }) => Promise<Topic>;
  onRefreshSnapshot: () => Promise<unknown>;
  onRefreshVocab: (topicId: string) => Promise<VocabPayload | null>;
  undoToastOpts: () => ToastOptions | undefined;
  toast: ToastFn;
}

export interface ReadingDocumentController {
  bodyDraft: string;
  setBodyDraft: (next: string) => void;
  updateBody: (next: string) => void;
  saveState: SaveState;
  saveText: string;
  actionBusy: boolean;
  blocks: string[];
  metrics: { chars: number; estMin: number };
  sections: OutlineSection[];
  wikiCandidates: WikiCandidate[];
  topicExtracts: Extract[];
  sourceBreadcrumb: string;
  setReadPoint: (blockIndex: number) => Promise<void>;
  toggleDismissCurrentTopic: () => Promise<void>;
  handleDoneCurrentTopic: (externalBusy?: boolean) => Promise<void>;
  advanceReadingRound: (currentBlock: number) => Promise<void>;
  handleWikiClick: (targetTitle: string) => void;
}

export function useReadingDocument({
  topic,
  topics,
  extracts,
  notes,
  onOpenTopic,
  onOpenNote,
  onPatchTopic,
  onRefreshSnapshot,
  onRefreshVocab,
  undoToastOpts,
  toast,
}: UseReadingDocumentOptions): ReadingDocumentController {
  const [bodyDraft, setBodyDraft] = useState(topic?.body ?? '');
  const [dwellStartMs, setDwellStartMs] = useState(() => Date.now());
  const [actionBusy, setActionBusy] = useState(false);

  const {
    state: saveState,
    lastSavedAt,
    schedule: scheduleBodySave,
    flush: flushBodySave,
    cancel: cancelBodySave,
    hasPending: hasPendingBodySave,
  } = useAutosave({
    delay: 800,
    entityKey: topic?.id ?? null,
    onSave: async (nextBody, opts) => {
      if (!topic) return;
      await onPatchTopic(topic.id, { body: nextBody }, { keepalive: opts?.keepalive, reload: false });
      if (!opts?.keepalive) {
        void onRefreshVocab(topic.id);
      }
    },
  });

  const prevTopicIdRef = useRef<string | null>(null);
  const lastServerSigRef = useRef<{
    id: string;
    bodyLoaded: boolean;
    body: string;
    title: string;
    reference: string;
  } | null>(null);

  useEffect(() => {
    if (!topic) {
      prevTopicIdRef.current = null;
      lastServerSigRef.current = null;
      return;
    }
    if (prevTopicIdRef.current !== topic.id) {
      prevTopicIdRef.current = topic.id;
      setBodyDraft(topic.body);
      lastServerSigRef.current = {
        id: topic.id,
        bodyLoaded: topic.body_loaded !== false,
        body: topic.body,
        title: topic.title,
        reference: topic.reference,
      };
      setDwellStartMs(Date.now());
      void onRefreshVocab(topic.id);
      return;
    }

    const prevSig = lastServerSigRef.current;
    if (topic.body_loaded === false) {
      if (prevSig && prevSig.id === topic.id) {
        lastServerSigRef.current = { ...prevSig, bodyLoaded: false };
      }
      return;
    }

    const serverChanged =
      !prevSig ||
      prevSig.id !== topic.id ||
      !prevSig.bodyLoaded ||
      prevSig.body !== topic.body ||
      prevSig.title !== topic.title ||
      prevSig.reference !== topic.reference;

    if (serverChanged) {
      if (!hasPendingBodySave() && saveState !== 'saving' && topic.body !== bodyDraft) {
        setBodyDraft(topic.body);
      }
      lastServerSigRef.current = {
        id: topic.id,
        bodyLoaded: true,
        body: topic.body,
        title: topic.title,
        reference: topic.reference,
      };
    }
  }, [topic, bodyDraft, hasPendingBodySave, saveState, onRefreshVocab]);

  const updateBody = useCallback(
    (next: string) => {
      setBodyDraft(next);
      scheduleBodySave(next);
    },
    [scheduleBodySave],
  );

  const blocks = useMemo(() => splitBody(bodyDraft), [bodyDraft]);

  const metrics = useMemo(() => {
    let chars = 0;
    for (const blk of blocks) {
      const clean = plainText(blk).replace(/\s+/g, '');
      chars += clean.length;
    }
    return { chars, estMin: Math.max(1, Math.round(chars / 380)) };
  }, [blocks]);

  const sections = useMemo<OutlineSection[]>(() => {
    const out: OutlineSection[] = [];
    let h2 = 0;
    let h3 = 0;
    blocks.forEach((blk, idx) => {
      const p = parseBlock(blk);
      if (p.kind === 'h1') {
        out.push({ blockIndex: idx, level: 1, number: '§', title: plainText(p.text) });
      } else if (p.kind === 'h2') {
        h2 += 1;
        h3 = 0;
        out.push({
          blockIndex: idx,
          level: 2,
          number: String(h2).padStart(2, '0'),
          title: plainText(p.text),
        });
      } else if (p.kind === 'h3') {
        h3 += 1;
        out.push({
          blockIndex: idx,
          level: 3,
          number: `${h2 || 1}.${h3}`,
          title: plainText(p.text),
        });
      }
    });
    return out;
  }, [blocks]);

  const wikiCandidates = useMemo<WikiCandidate[]>(() => {
    return [
      ...topics.filter((t) => !t.is_folder).map((t) => ({ id: t.id, title: t.title, kind: 'topic' as const })),
      ...notes.map((n) => ({ id: n.id, title: n.title, kind: 'note' as const })),
    ];
  }, [topics, notes]);

  const topicExtracts = useMemo(
    () => (topic ? extracts.filter((e) => e.topic_id === topic.id) : []),
    [extracts, topic],
  );

  const sourceBreadcrumb = useMemo(() => {
    if (!topic) return '';
    const byId = new Map(topics.map((t) => [t.id, t]));
    const titles: string[] = [topic.title];
    const seen = new Set<string>([topic.id]);
    let cur = topic.parent_id;
    while (cur && !seen.has(cur)) {
      const p = byId.get(cur);
      if (!p) break;
      seen.add(cur);
      titles.unshift(p.title);
      cur = p.parent_id;
    }
    return titles.join(' ▸ ');
  }, [topic, topics]);

  const setReadPoint = useCallback(
    async (blockIndex: number) => {
      if (!topic) return;
      const snippet = plainText(blocks[blockIndex] ?? '').slice(0, 120);
      try {
        await onPatchTopic(topic.id, {
          read_offset: blockIndex,
          read_point_text: snippet || null,
        });
        toast(`已将第 ${blockIndex + 1} 段设为阅读断点`);
      } catch (err: unknown) {
        toast(errorMessage(err, '设置断点失败'), true);
      }
    },
    [blocks, onPatchTopic, toast, topic],
  );

  const toggleDismissCurrentTopic = useCallback(async () => {
    if (!topic) return;
    const nextStatus = topic.status === 'open' ? 'done' : 'open';
    setActionBusy(true);
    try {
      await onPatchTopic(topic.id, { status: nextStatus });
      toast(
        nextStatus === 'done'
          ? `已将「${topic.title}」移出阅读队列`
          : `已将「${topic.title}」恢复至活跃阅读队列`,
        undoToastOpts(),
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '更新队列状态失败'), true);
    } finally {
      setActionBusy(false);
    }
  }, [onPatchTopic, toast, topic, undoToastOpts]);

  const handleDoneCurrentTopic = useCallback(
    async (externalBusy = false) => {
      if (!topic || topic.is_folder || actionBusy || externalBusy) return;
      setActionBusy(true);
      try {
        cancelBodySave();
        const res = await api.completeTopicDone(topic.id);
        setBodyDraft('');
        await onRefreshSnapshot();
        toast(
          `已消化清空并移出队列（完整保留 ${res.preserved_children} 个子主题与 ${res.preserved_cards} 张子卡）`,
          undoToastOpts(),
        );
      } catch (err: unknown) {
        toast(errorMessage(err, '执行消化清空失败'), true);
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, cancelBodySave, onRefreshSnapshot, toast, topic, undoToastOpts],
  );

  const handleWikiClick = useCallback(
    (targetTitle: string) => {
      const matchedTopic = findTopicByWikiTitle(topics.filter((t) => !t.is_folder), targetTitle);
      if (matchedTopic) {
        onOpenTopic(matchedTopic.id);
        return;
      }
      const matchedNote = findTopicByWikiTitle(notes, targetTitle);
      if (matchedNote) {
        onOpenNote(matchedNote.id);
        return;
      }
      toast(`未找到双链目标「${targetTitle}」`, true);
    },
    [notes, onOpenNote, onOpenTopic, toast, topics],
  );

  const advanceReadingRound = useCallback(
    async (currentBlock: number) => {
      if (!topic) return;
      setActionBusy(true);
      try {
        await flushBodySave();
        const dwell = Math.max(0, Date.now() - dwellStartMs);
        const snippet = plainText(blocks[currentBlock] ?? '').slice(0, 120);
        const res = await api.advanceTopic(topic.id, {
          dwell_ms: dwell,
          read_offset: currentBlock,
          read_point_text: snippet || null,
        });
        await onRefreshSnapshot();
        toast('已完成本轮渐进阅读', undoToastOpts());
        if (res.next_topic_id) {
          onOpenTopic(res.next_topic_id);
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '推进本轮失败'), true);
      } finally {
        setActionBusy(false);
      }
    },
    [blocks, dwellStartMs, flushBodySave, onOpenTopic, onRefreshSnapshot, toast, topic, undoToastOpts],
  );

  const saveText = saveStateLabel(saveState, lastSavedAt);

  return {
    bodyDraft,
    setBodyDraft,
    updateBody,
    saveState,
    saveText,
    actionBusy,
    blocks,
    metrics,
    sections,
    wikiCandidates,
    topicExtracts,
    sourceBreadcrumb,
    setReadPoint,
    toggleDismissCurrentTopic,
    handleDoneCurrentTopic,
    advanceReadingRound,
    handleWikiClick,
  };
}
