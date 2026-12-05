import {
  ArrowLeft,
  Brain,
  ChevronRight,
  Folder,
  History,
  Image as ImageIcon,
  Layers,
  MoreHorizontal,
  Pause,
  PauseCircle,
  PlayCircle,
  Scissors,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseOcclusionPayload } from '../../../shared/occlusion.ts';
import { clozeToPlain, plainText } from '../../../shared/parser.ts';
import type { Card, PosTag, RevisionEntityType, Topic, VocabWord } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { isSpeechSupported, speakText, stopSpeech } from '../../lib/speech.ts';
import { errorMessage, fmtAgo, fmtIntervalDays } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { InlineContent } from '../editor/BlockContent.tsx';
import {
  CardEditSaveControls,
  CardReaderEditorPane,
  ClozeSegments,
  extractInlineTags,
  OcclusionFrame,
  parseClozeReadableSegments,
  useCardDraftEditor,
  type ClozeReadableSegment,
} from './CardReaderEditorPane.tsx';
import { usePosHighlights } from './usePosHighlights.ts';

export interface CardReaderViewProps {
  card: Card;
  topics: Topic[];
  initialMode?: CardOpenMode;
  modeSeq?: number;
  onOpenTopic: (topicId: string) => void;
  onPracticeCard?: (card: Card) => void;
  onOpenHistory?: (entityType: RevisionEntityType, entityId: string, title: string) => void;
  onMutated: () => Promise<unknown>;
  onDeleted?: (fallbackTopicId: string | null) => void;
  onUndo?: () => Promise<void> | void;
  toast: ToastFn;
  posEnabled?: boolean;
  posEnabledTags?: readonly PosTag[];
  vocabWords?: readonly VocabWord[];
  dictPosMap?: Readonly<Record<string, string>> | null;
}

function getCardKindMeta(card: Card): { badge: string; label: string } {
  if (card.kind === 'cloze') {
    const idx = Math.max(1, card.cloze_index || 1);
    return { badge: `c${idx}`, label: `c${idx} · 挖空卡` };
  }
  if (card.kind === 'vocab') {
    return { badge: '词', label: '词 · 词汇卡' };
  }
  if (card.kind === 'occlusion') {
    return { badge: '图', label: '图 · 图像遮挡卡' };
  }
  if (card.kind === 'concept') {
    return { badge: '概', label: '概 · 概念卡' };
  }
  return { badge: '问', label: '问 · 问答卡' };
}

function summarizeCardTitle(card: Card): string {
  if (card.kind === 'occlusion') {
    return card.back.trim() || `图像遮挡卡 #${card.numeric_id}`;
  }
  const plain = clozeToPlain(card.front).replace(/\s+/g, ' ').trim();
  return plain.slice(0, 60) || `卡片 #${card.numeric_id}`;
}

function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function stripInlineTagTokens(text: string): string {
  return text.replace(/(?:^|\s)#[\p{L}\p{N}_/-]{1,32}(?=\s|$)/gu, '').trim();
}

export function CardReaderView({
  card,
  topics,
  initialMode = 'read',
  modeSeq = 0,
  onOpenTopic,
  onPracticeCard,
  onOpenHistory,
  onMutated,
  onDeleted,
  onUndo,
  toast,
  posEnabled = false,
  posEnabledTags = [],
  vocabWords = [],
  dictPosMap = null,
}: CardReaderViewProps) {
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<CardOpenMode>(initialMode);
  const [busyAction, setBusyAction] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const editor = useCardDraftEditor({
    card,
    viewMode,
    onSetViewMode: setViewMode,
    onMutated,
    toast,
  });

  useEffect(() => {
    setViewMode(initialMode);
  }, [card.id, initialMode, modeSeq]);

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, [card.id]);

  const isOcclusion = card.kind === 'occlusion';
  const isCloze = card.kind === 'cloze';
  const occlusionPayload = useMemo(
    () => (isOcclusion ? parseOcclusionPayload(editor.frontDraft) : null),
    [editor.frontDraft, isOcclusion],
  );

  const lineageTopics = useMemo(() => {
    if (!card.topic_id) return [] as Topic[];
    const byId = new Map(topics.map((item) => [item.id, item]));
    const chain: Topic[] = [];
    const seen = new Set<string>();
    let curId: string | null = card.topic_id;
    while (curId && !seen.has(curId)) {
      const hit = byId.get(curId);
      if (!hit) break;
      seen.add(curId);
      chain.unshift(hit);
      curId = hit.parent_id;
    }
    return chain;
  }, [card.topic_id, topics]);

  const sourceTopic = lineageTopics.length > 0 ? lineageTopics[lineageTopics.length - 1] : null;
  const kindMeta = useMemo(() => getCardKindMeta(card), [card]);

  const clozeSegments = useMemo(() => {
    if (!isCloze) return [] as ClozeReadableSegment[];
    return parseClozeReadableSegments(editor.frontDraft, Math.max(1, card.cloze_index || 1));
  }, [card.cloze_index, editor.frontDraft, isCloze]);

  const detectedTags = useMemo(
    () => extractInlineTags(`${isOcclusion ? '' : editor.frontDraft}\n${editor.backDraft}`),
    [editor.backDraft, editor.frontDraft, isOcclusion],
  );

  usePosHighlights({
    proseRef: previewRef,
    enabled: posEnabled && !isOcclusion && viewMode === 'read',
    enabledTags: posEnabledTags,
    vocabWords,
    dictPosMap,
    entityKey: `card-${card.id}-${viewMode}`,
    contentVersion: `${editor.frontDraft}\n${editor.backDraft}`,
  });

  const undoToastOpts = useCallback(
    () =>
      onUndo
        ? {
            action: {
              label: '撤销',
              onClick: () => void onUndo(),
            },
          }
        : undefined,
    [onUndo],
  );

  const handleToggleSuspend = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const next = card.suspended ? 0 : 1;
      await api.updateCard(card.id, { suspended: next });
      await onMutated();
      toast(
        next ? '已暂停此卡片的复习排程' : '已恢复此卡片的复习排程',
        undoToastOpts(),
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '更新卡片状态失败'), true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteToTrash = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await api.deleteCard(card.id);
      await onMutated();
      toast('已将卡片移至垃圾箱', undoToastOpts());
      onDeleted?.(card.topic_id);
    } catch (err: unknown) {
      toast(errorMessage(err, '删除卡片失败'), true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleSpeak = useCallback(() => {
    if (!isSpeechSupported()) {
      toast('当前浏览器不支持语音朗读', true);
      return;
    }
    if (speaking) {
      stopSpeech();
      setSpeaking(false);
      return;
    }
    const rawSpeak = isOcclusion
      ? editor.backDraft
      : `${clozeToPlain(editor.frontDraft)}\n${stripInlineTagTokens(editor.backDraft)}`;
    const clean = plainText(rawSpeak).trim();
    if (!clean) return;
    setSpeaking(true);
    const started = speakText(clean, {
      rate: 1.0,
      onEnd: () => setSpeaking(false),
      onCancel: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
    if (!started) setSpeaking(false);
  }, [editor.backDraft, editor.frontDraft, isOcclusion, speaking, toast]);

  const dueStatusText = card.suspended
    ? '已暂停'
    : card.reps === 0
      ? '新卡'
      : card.due_at <= Date.now()
        ? '已到期'
        : `巩固中 · 间隔 ${fmtIntervalDays(card.stability)}`;

  const historyTitle = summarizeCardTitle(card);
  const frontParagraphs = useMemo(() => splitParagraphs(editor.frontDraft), [editor.frontDraft]);
  const backParagraphs = useMemo(
    () => splitParagraphs(stripInlineTagTokens(editor.backDraft)),
    [editor.backDraft],
  );
  const isEditing = viewMode === 'edit';

  return (
    <article
      className={`card-read-sheet${isEditing ? ' is-editing' : ' is-reading'}`}
      aria-label={isEditing ? '编辑卡片' : '阅读卡片'}
    >
      <header className="card-read-head">
        <div className="card-read-lineage">
          <nav className="lineage-crumbs" aria-label="来源主题路径">
            {sourceTopic ? (
              <>
                <button
                  type="button"
                  className="card-read-back-btn"
                  title={`返回来源文档「${sourceTopic.title}」`}
                  onClick={() => onOpenTopic(sourceTopic.id)}
                >
                  <ArrowLeft size={13} strokeWidth={1.75} />
                  <span>返回原文</span>
                </button>
                <ChevronRight size={11} strokeWidth={1.75} className="lineage-sep" aria-hidden="true" />
                {lineageTopics.map((node, idx) => (
                  <span key={node.id} className="lineage-seg">
                    {idx > 0 && (
                      <ChevronRight
                        size={11}
                        strokeWidth={1.75}
                        className="lineage-sep"
                        aria-hidden="true"
                      />
                    )}
                    {node.is_folder ? (
                      <span className="lineage-folder">
                        <Folder size={10} strokeWidth={1.75} aria-hidden="true" /> {node.title}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="lineage-link"
                        title={`打开「${node.title}」`}
                        onClick={() => onOpenTopic(node.id)}
                      >
                        {node.title}
                      </button>
                    )}
                  </span>
                ))}
              </>
            ) : (
              <span className="lineage-root">
                {card.context_breadcrumb || '独立记忆卡片'}
              </span>
            )}
          </nav>

          <span className="card-read-kind">
            {isCloze ? (
              <Scissors size={12} strokeWidth={1.75} aria-hidden="true" />
            ) : isOcclusion ? (
              <ImageIcon size={12} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Layers size={12} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{kindMeta.label}</span>
          </span>
        </div>

        <h1 className="doc-title card-read-title" title={historyTitle}>
          {historyTitle}
        </h1>

        <div className="card-read-meta-row">
          <div className="card-read-meta num">
            <span>#{card.numeric_id}</span>
            <span>·</span>
            <span>牌组 {card.deck_name || '默认'}</span>
            <span>·</span>
            <span>{dueStatusText}</span>
            <span>·</span>
            <span>复习 {card.reps} 次</span>
            {card.lapses > 0 && (
              <>
                <span>·</span>
                <span>遗忘 {card.lapses} 次</span>
              </>
            )}
            {card.last_review_at != null && card.last_review_at > 0 && (
              <>
                <span>·</span>
                <span>上次 {fmtAgo(card.last_review_at)}</span>
              </>
            )}
          </div>

          <div className="card-read-actions doc-header-tools">
            <CardEditSaveControls
              isEditing={isEditing}
              dirty={editor.dirty}
              saving={editor.saving}
              saveStatusText={editor.saveStatusText}
              onSave={() => void editor.persistDraft()}
              onFinishEditing={() => void editor.handleFinishEditing()}
              onStartEditing={() => setViewMode('edit')}
            />

            <UiPopover open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
              <UiPopoverTrigger
                className={`doc-tool-btn${moreMenuOpen ? ' is-on' : ''}`}
                title="更多卡片操作（朗读 / 历史 / 暂停 / 删除）"
                aria-label="更多卡片操作"
              >
                <MoreHorizontal size={15} strokeWidth={1.75} />
              </UiPopoverTrigger>
              <UiPopoverContent side="bottom" align="end" sideOffset={6} className="ex-more-pop">
                <button
                  type="button"
                  className={`doc-pop-item${speaking ? ' is-on' : ''}`}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleToggleSpeak();
                  }}
                >
                  {speaking ? (
                    <Pause size={13} strokeWidth={1.75} className="doc-pop-ico" />
                  ) : (
                    <Volume2 size={13} strokeWidth={1.75} className="doc-pop-ico" />
                  )}
                  <span className="doc-pop-item-text">{speaking ? '停止朗读' : '朗读卡片'}</span>
                </button>

                {onOpenHistory && (
                  <button
                    type="button"
                    className="doc-pop-item"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenHistory('card', card.id, historyTitle);
                    }}
                  >
                    <History size={13} strokeWidth={1.75} className="doc-pop-ico" />
                    <span className="doc-pop-item-text">修改历史</span>
                  </button>
                )}

                <button
                  type="button"
                  className="doc-pop-item"
                  disabled={busyAction}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleToggleSuspend();
                  }}
                >
                  {card.suspended ? (
                    <PlayCircle size={13} strokeWidth={1.75} className="doc-pop-ico" />
                  ) : (
                    <PauseCircle size={13} strokeWidth={1.75} className="doc-pop-ico" />
                  )}
                  <span className="doc-pop-item-text">
                    {card.suspended ? '恢复复习排程' : '暂停复习排程'}
                  </span>
                </button>

                <div className="doc-pop-divider" role="separator" />

                <button
                  type="button"
                  className="doc-pop-item is-danger"
                  disabled={busyAction}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleDeleteToTrash();
                  }}
                >
                  <Trash2 size={13} strokeWidth={1.75} className="doc-pop-ico" />
                  <span className="doc-pop-item-text">移至垃圾箱</span>
                </button>
              </UiPopoverContent>
            </UiPopover>

            {onPracticeCard && (
              <button
                type="button"
                className="btn btn-accent-solid card-read-practice-btn"
                disabled={busyAction}
                onClick={() => onPracticeCard(card)}
              >
                <Brain size={13} strokeWidth={1.75} />
                <span>去记忆复习</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {isEditing ? (
        <CardReaderEditorPane
          card={card}
          modeSeq={modeSeq}
          frontDraft={editor.frontDraft}
          backDraft={editor.backDraft}
          onChangeFront={editor.setFrontDraft}
          onChangeBack={editor.setBackDraft}
          clozeSegments={clozeSegments}
          occlusionPayload={occlusionPayload}
          detectedTags={detectedTags}
        />
      ) : (
        <div
          className="card-read-editorial doc-prose card-read-prose"
          ref={previewRef}
          onDoubleClick={() => setViewMode('edit')}
          title="双击正文或点击右上角铅笔图标进入编辑"
        >
          {isCloze ? (
            <div className="card-read-flow-block is-cloze-flow">
              <ClozeSegments segments={clozeSegments} />
            </div>
          ) : isOcclusion && occlusionPayload ? (
            <OcclusionFrame payload={occlusionPayload} alt={card.back || '图像遮挡原图'} />
          ) : (
            <div className="card-read-flow-lead">
              {frontParagraphs.map((para, idx) => (
                <p key={idx} className="card-read-p is-lead">
                  <InlineContent text={para} />
                </p>
              ))}
            </div>
          )}

          {backParagraphs.length > 0 && (
            <div className="card-read-flow-answer">
              {backParagraphs.map((para, idx) => (
                <p key={idx} className="card-read-p">
                  <InlineContent text={para} />
                </p>
              ))}
            </div>
          )}

          {(detectedTags.length > 0 || card.reference) && (
            <footer className="card-read-editorial-foot">
              {detectedTags.length > 0 && (
                <div className="card-read-tags-inline">
                  {detectedTags.map((tag, idx) => (
                    <span key={tag} className="card-read-tag-text">
                      {idx > 0 ? ' · ' : ''}#{tag}
                    </span>
                  ))}
                </div>
              )}
              {card.reference && <p className="card-read-ref">出处：{card.reference}</p>}
            </footer>
          )}
        </div>
      )}
    </article>
  );
}
