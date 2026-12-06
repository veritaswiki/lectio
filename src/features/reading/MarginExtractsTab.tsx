import {
  ArrowUpRight,
  Image as ImageIcon,
  Languages,
  Layers2,
  MessageSquarePlus,
  MoreHorizontal,
  Pin,
  Scissors,
  Sparkles,
  SquareDashed,
  TextQuote,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DistillationDraft } from '../../../shared/semantic.ts';
import type { Card, Extract, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { formatCardTreeLabel } from '../../app/treeModel.ts';
import type { CardOpenMode } from '../../app/workspaceTypes.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { InlineContent } from '../editor/BlockContent.tsx';
import { ClozeCardStudio, type ComposerMode } from './ClozeCardStudio.tsx';

export interface CardComposerState {
  mode: ComposerMode;
  blockIndex: number;
  blockUid: string | null;
  extractId?: string | null;
  clozeText: string;
  qaFront: string;
  qaBack: string;
}

export interface MarginExtractsTabProps {
  topic: Topic;
  blocks: string[];
  cards: Card[];
  extracts: Extract[];
  currentBlock: number;
  cardComposer: CardComposerState | null;
  sourceBreadcrumb: string;
  composerBusy: boolean;
  onChangeCardComposer: (next: CardComposerState | null) => void;
  onSubmitComposerCard: (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => Promise<void>;
  onOpenExtractInStudio: (ex: Extract) => void;
  onPromoteExtractToTopic: (ex: Extract) => Promise<void>;
  onAnnotateExtract: (ex: Extract) => void;
  onDeleteExtract: (ex: Extract) => void;
  onJumpToBlock: (idx: number) => void;
  onOpenExtract?: (ex: Extract, mode: 'read' | 'edit') => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onMutated: () => Promise<unknown>;
  toast: ToastFn;
}

export function MarginExtractsTab({
  topic,
  blocks,
  cards,
  extracts,
  currentBlock,
  cardComposer,
  sourceBreadcrumb,
  composerBusy,
  onChangeCardComposer,
  onSubmitComposerCard,
  onOpenExtractInStudio,
  onPromoteExtractToTopic,
  onAnnotateExtract,
  onDeleteExtract,
  onJumpToBlock,
  onOpenExtract,
  onOpenCard,
  onMutated,
  toast,
}: MarginExtractsTabProps) {
  const [distillExtractId, setDistillExtractId] = useState<string | null>(null);
  const [distillDrafts, setDistillDrafts] = useState<DistillationDraft[]>([]);
  const [distillBusy, setDistillBusy] = useState(false);
  const pinboard = usePinboard();
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const handleDistillExtract = async (ex: Extract) => {
    setDistillExtractId(ex.id);
    setDistillBusy(true);
    try {
      const res = await api.distillText({ text: ex.text, title: topic.title, max_drafts: 3 });
      setDistillDrafts(res.drafts);
      if (res.drafts.length === 0) {
        toast('该摘录较短，建议直接点「制成卡」手动挖空');
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '生成原子蒸馏草稿失败'), true);
    } finally {
      setDistillBusy(false);
    }
  };

  const handleAdoptDraft = async (draft: DistillationDraft) => {
    try {
      await api.createCard({
        kind: draft.kind === 'cloze' ? 'cloze' : 'qa',
        front: draft.front,
        back: draft.back,
        topic_id: topic.id,
      });
      await onMutated();
      toast('已采纳蒸馏草稿并生成原子记忆卡');
    } catch (err: unknown) {
      toast(errorMessage(err, '采纳草稿失败'), true);
    }
  };

  const extractGroups = useMemo(() => {
    const map = new Map<number, Extract[]>();
    for (const ex of extracts) {
      if (ex.topic_id !== topic.id || ex.status === 'dropped') continue;
      let idx = ex.block_index;
      if (ex.block_uid && topic.blocks) {
        const hit = topic.blocks.find((b) => b.uid === ex.block_uid);
        idx = hit ? hit.ord : -1;
      }
      const list = map.get(idx) ?? [];
      list.push(ex);
      map.set(idx, list);
    }
    return [...map.entries()].sort((a, b) => (a[0] === -1 ? 1 : b[0] === -1 ? -1 : a[0] - b[0]));
  }, [extracts, topic.id, topic.blocks]);

  const cardsByExtractId = useMemo(() => {
    const map = new Map<string, Card[]>();
    for (const card of cards) {
      if (!card.extract_id) continue;
      const list = map.get(card.extract_id) ?? [];
      list.push(card);
      map.set(card.extract_id, list);
    }
    return map;
  }, [cards]);

  return (
    <div className="margin-pane">
      {cardComposer !== null ? (
        <ClozeCardStudio
          mode={cardComposer.mode}
          onModeChange={(nextMode) =>
            onChangeCardComposer({ ...cardComposer, mode: nextMode })
          }
          blockIndex={cardComposer.blockIndex}
          clozeText={cardComposer.clozeText}
          onClozeTextChange={(clozeText) =>
            onChangeCardComposer({ ...cardComposer, clozeText })
          }
          qaFront={cardComposer.qaFront}
          onQaFrontChange={(qaFront) =>
            onChangeCardComposer({ ...cardComposer, qaFront })
          }
          qaBack={cardComposer.qaBack}
          onQaBackChange={(qaBack) =>
            onChangeCardComposer({ ...cardComposer, qaBack })
          }
          sourceBreadcrumb={sourceBreadcrumb}
          sourceReference={topic.reference}
          busy={composerBusy}
          onSubmit={onSubmitComposerCard}
          onCancel={() => onChangeCardComposer(null)}
        />
      ) : (
        <div className="margin-quick-composer-bar">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              onChangeCardComposer({
                mode: 'cloze',
                blockIndex: currentBlock,
                blockUid: topic.blocks?.find((b) => b.ord === currentBlock)?.uid ?? null,
                clozeText: blocks[currentBlock] ?? '',
                qaFront: '',
                qaBack: '',
              })
            }
          >
            <SquareDashed size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>新建挖空卡</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              onChangeCardComposer({
                mode: 'qa',
                blockIndex: currentBlock,
                blockUid: topic.blocks?.find((b) => b.ord === currentBlock)?.uid ?? null,
                clozeText: '',
                qaFront: '',
                qaBack: '',
              })
            }
          >
            <Layers2 size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>新建问答卡</span>
          </button>
        </div>
      )}

      {extractGroups.length === 0 && cardComposer === null ? (
        <div className="margin-empty">
          <strong>尚未摘录重点句</strong>
          <p>划选正文任意句子点「摘录 (⌥X)」、「摘录并进入 (⇧⌥X)」或「挖空 (⌥Z)」，即可生成知识树下级子主题与原子卡片。</p>
        </div>
      ) : (
        extractGroups.map(([blkIdx, items]) => (
          <section
            key={blkIdx}
            className={`ex-group${blkIdx === currentBlock ? ' is-active' : ''}`}
          >
            <button
              type="button"
              className="ex-group-head"
              disabled={blkIdx < 0}
              onClick={() => blkIdx >= 0 && onJumpToBlock(blkIdx)}
            >
              <span className="mono">{blkIdx >= 0 ? `第 ${blkIdx + 1} 段` : '原文已移除'}</span>
              <span className="ex-group-preview">
                {blkIdx >= 0 ? (blocks[blkIdx] ?? '').slice(0, 26) : `${items.length} 条`}
              </span>
            </button>
            {items.map((ex) => (
              <article key={ex.id} className="ex-card">
                <div className="ex-head-row">
                  <button
                    type="button"
                    className="ex-edit-badge"
                    title="点击图标直接编辑摘录"
                    aria-label="点击图标直接编辑摘录"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onOpenExtract) onOpenExtract(ex, 'edit');
                      else onAnnotateExtract(ex);
                    }}
                  >
                    <TextQuote size={13.5} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                  <div
                    className="ex-text is-clickable"
                    role="button"
                    tabIndex={0}
                    title="点击文字进入摘录阅读页"
                    onClick={() => {
                      if (onOpenExtract) onOpenExtract(ex, 'read');
                      else if (blkIdx >= 0) onJumpToBlock(blkIdx);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (onOpenExtract) onOpenExtract(ex, 'read');
                        else if (blkIdx >= 0) onJumpToBlock(blkIdx);
                      }
                    }}
                  >
                    <InlineContent text={ex.text} />
                  </div>
                </div>
                {ex.note_annotation && <div className="ex-note">{ex.note_annotation}</div>}
                <div className="ex-actions">
                  {ex.card_count > 0 && (
                    <span className="ex-card-meta num">{ex.card_count} 卡</span>
                  )}
                  <div className={`ex-actions-compact${openMenuId === ex.id ? ' is-open' : ''}`}>
                    {pinboard?.enabled && (
                      <button
                        type="button"
                        className={`ex-icon-btn${pinboard.isPinned({ kind: 'extract', id: ex.id }) ? ' is-pinned' : ''}`}
                        title="置顶到 Quick-Look 浮窗"
                        aria-label="置顶到 Quick-Look 浮窗"
                        onClick={() => pinboard.pinItem({ kind: 'extract', id: ex.id }, '摘录')}
                      >
                        <Pin size={13} strokeWidth={1.75} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="ex-icon-btn"
                      title={ex.card_count > 0 ? '再制卡' : '挖空 / 制卡'}
                      aria-label={ex.card_count > 0 ? '再制卡' : '挖空或制卡'}
                      onClick={() => onOpenExtractInStudio(ex)}
                    >
                      <Scissors size={13} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      className="ex-icon-btn"
                      title="编辑批注"
                      aria-label="编辑批注"
                      onClick={() => onAnnotateExtract(ex)}
                    >
                      <MessageSquarePlus size={13} strokeWidth={1.75} />
                    </button>
                    <UiPopover
                      open={openMenuId === ex.id}
                      onOpenChange={(next) => setOpenMenuId(next ? ex.id : null)}
                    >
                      <UiPopoverTrigger
                        className="ex-icon-btn"
                        title="更多摘录操作"
                        aria-label="更多摘录操作"
                      >
                        <MoreHorizontal size={13} strokeWidth={1.75} />
                      </UiPopoverTrigger>
                      <UiPopoverContent side="bottom" align="end" sideOffset={4} className="ex-more-pop">
                        <button
                          type="button"
                          className="doc-pop-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            onOpenExtractInStudio(ex);
                          }}
                        >
                          <Scissors size={13} strokeWidth={1.75} className="doc-pop-ico" />
                          <span className="doc-pop-item-text">
                            {ex.card_count > 0 ? '再制卡' : '挖空 / 制卡'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="doc-pop-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            void onPromoteExtractToTopic(ex);
                          }}
                        >
                          <ArrowUpRight size={13} strokeWidth={1.75} className="doc-pop-ico" />
                          <span className="doc-pop-item-text">升为子主题</span>
                        </button>
                        <button
                          type="button"
                          className="doc-pop-item"
                          disabled={distillBusy && distillExtractId === ex.id}
                          onClick={() => {
                            setOpenMenuId(null);
                            void handleDistillExtract(ex);
                          }}
                        >
                          <Sparkles size={13} strokeWidth={1.75} className="doc-pop-ico" />
                          <span className="doc-pop-item-text">原子蒸馏建议</span>
                        </button>
                        <button
                          type="button"
                          className="doc-pop-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            onAnnotateExtract(ex);
                          }}
                        >
                          <MessageSquarePlus size={13} strokeWidth={1.75} className="doc-pop-ico" />
                          <span className="doc-pop-item-text">批注</span>
                        </button>
                        <div className="doc-pop-divider" role="separator" />
                        <button
                          type="button"
                          className="doc-pop-item is-danger"
                          onClick={() => {
                            setOpenMenuId(null);
                            onDeleteExtract(ex);
                          }}
                        >
                          <Trash2 size={13} strokeWidth={1.75} className="doc-pop-ico" />
                          <span className="doc-pop-item-text">移除摘录</span>
                        </button>
                      </UiPopoverContent>
                    </UiPopover>
                  </div>
                </div>
                {onOpenCard && (cardsByExtractId.get(ex.id)?.length ?? 0) > 0 && (
                  <div className="ex-linked-cards" aria-label="该摘录已生成的卡片">
                    {(cardsByExtractId.get(ex.id) ?? []).map((card) => {
                      const info = formatCardTreeLabel(card);
                      const isCloze = card.kind === 'cloze';
                      const isVocab = card.kind === 'vocab';
                      const isOcclusion = card.kind === 'occlusion';
                      return (
                        <span
                          key={card.id}
                          className={`ex-linked-card-chip${isCloze ? ' is-cloze' : isVocab ? ' is-vocab' : ' is-qa'}`}
                        >
                          <button
                            type="button"
                            className="ex-linked-card-edit"
                            title={
                              isCloze
                                ? '完形卡片 · 点击编辑'
                                : isVocab
                                  ? '词卡 · 点击编辑'
                                  : isOcclusion
                                    ? '图像遮挡卡 · 点击编辑'
                                    : '问答卡片 · 点击编辑'
                            }
                            aria-label={`直接编辑卡片 ${info.title}`}
                            onClick={() => onOpenCard(card.id, 'edit')}
                          >
                            {isCloze ? (
                              <SquareDashed size={12.5} strokeWidth={1.7} aria-hidden="true" />
                            ) : isVocab ? (
                              <Languages size={12.5} strokeWidth={1.7} aria-hidden="true" />
                            ) : isOcclusion ? (
                              <ImageIcon size={12.5} strokeWidth={1.7} aria-hidden="true" />
                            ) : (
                              <Layers2 size={12.5} strokeWidth={1.7} aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className="ex-linked-card-main"
                            title={`点击文字进入卡片阅读页 #${card.numeric_id}：${info.title}`}
                            onClick={() => onOpenCard(card.id, 'read')}
                          >
                            <span className="ex-linked-card-title">{info.title}</span>
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
                {distillExtractId === ex.id && distillDrafts.length > 0 && (
                  <div className="distill-draft-list">
                    <div className="distill-draft-head mono">
                      <span>本地启发式原子卡建议 ({distillDrafts.length})</span>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => {
                          setDistillExtractId(null);
                          setDistillDrafts([]);
                        }}
                      >
                        收起
                      </button>
                    </div>
                    {distillDrafts.map((d, dIdx) => (
                      <div key={dIdx} className="distill-draft-item">
                        <div className="distill-draft-front">{d.front}</div>
                        <div className="distill-draft-foot">
                          <span className="muted-sm">{d.rationale}</span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void handleAdoptDraft(d)}
                          >
                            采纳制卡
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </section>
        ))
      )}
    </div>
  );
}
