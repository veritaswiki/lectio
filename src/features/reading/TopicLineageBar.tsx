import {
  ChevronRight,
  CornerDownRight,
  Folder,
  Image as ImageIcon,
  Languages,
  Layers,
  Scissors,
} from 'lucide-react';
import { useMemo } from 'react';
import type { Card, Topic } from '../../../shared/types.ts';
import { formatCardTreeLabel } from '../../app/treeModel.ts';
import type { CardOpenMode } from '../../app/useStore.ts';

export interface TopicLineageBarProps {
  topic: Topic;
  topics: Topic[];
  cards?: Card[];
  onOpenTopic: (topicId: string) => void;
  onEditTopic?: (topicId: string) => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onInspectCard?: (card: Card) => void;
  onToggleDismiss?: () => void;
  onDoneTopic?: () => void;
  onOpenParameters?: () => void;
  onOpenBranchStats?: () => void;
  busy?: boolean;
}

export function TopicLineageBar({
  topic,
  topics,
  cards = [],
  onOpenTopic,
  onEditTopic,
  onOpenCard,
  onInspectCard,
}: TopicLineageBarProps) {
  const { ancestors, childTopics, childCards } = useMemo(() => {
    const byId = new Map<string, Topic>();
    const children: Topic[] = [];
    for (const t of topics) {
      byId.set(t.id, t);
      if (t.parent_id === topic.id) {
        children.push(t);
      }
    }
    children.sort((a, b) => a.tree_order - b.tree_order || b.priority - a.priority);

    const directCards = cards
      .filter((c) => c.topic_id === topic.id)
      .sort((a, b) => {
        if (a.created_at !== b.created_at) return a.created_at - b.created_at;
        if (a.cloze_index !== b.cloze_index) return a.cloze_index - b.cloze_index;
        return a.numeric_id - b.numeric_id;
      });

    // Unbounded, cycle-safe ancestor walk (supports arbitrarily deep infinite hierarchy)
    const chain: Topic[] = [];
    const seen = new Set<string>([topic.id]);
    let cur = topic.parent_id;
    while (cur && !seen.has(cur)) {
      const parent = byId.get(cur);
      if (!parent) break;
      seen.add(cur);
      chain.unshift(parent);
      cur = parent.parent_id;
    }
    return { ancestors: chain, childTopics: children, childCards: directCards };
  }, [cards, topic.id, topic.parent_id, topics]);

  const isDismissed = topic.status !== 'open';
  const hasChildren = childTopics.length > 0 || childCards.length > 0;

  if (ancestors.length === 0 && !hasChildren && !isDismissed) {
    return null;
  }

  const childrenSummaryParts: string[] = [];
  if (childTopics.length > 0) childrenSummaryParts.push(`${childTopics.length} 子主题`);
  if (childCards.length > 0) childrenSummaryParts.push(`${childCards.length} 卡`);
  const childrenSummaryLabel = childrenSummaryParts.join(' · ');

  return (
    <div className="lineage-shell">
      {ancestors.length > 0 && (
        <nav className="lineage-crumbs" aria-label="上级来源路径">
          {ancestors.map((anc, idx) => (
            <span key={anc.id} className="lineage-seg">
              {idx > 0 && (
                <ChevronRight
                  size={11}
                  strokeWidth={1.75}
                  className="lineage-sep"
                  aria-hidden="true"
                />
              )}
              {anc.is_folder ? (
                <span className="lineage-folder" title={anc.title}>
                  {anc.title}
                </span>
              ) : (
                <button
                  type="button"
                  className="lineage-link"
                  title={`返回上级文档：${anc.title}`}
                  onClick={() => onOpenTopic(anc.id)}
                >
                  {anc.title}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}

      {isDismissed && (
        <span className="lineage-status-note">已移出队列</span>
      )}

      {hasChildren && (
        <details key={topic.id} className="lineage-disclosure">
          <summary className="lineage-disclosure-toggle num">
            {ancestors.length > 0 && (
              <span className="lineage-dot" aria-hidden="true">·</span>
            )}
            <span>{childrenSummaryLabel}</span>
            <ChevronRight
              size={11}
              strokeWidth={1.75}
              className="lineage-disclosure-chevron"
              aria-hidden="true"
            />
          </summary>

          <div className="lineage-disclosure-body">
            {childTopics.length > 0 && (
              <div className="lineage-children" aria-label="下级子主题与子目录">
                <span className="lineage-children-lbl num">子主题 {childTopics.length}</span>
                <div className="lineage-children-list">
                  {childTopics.map((child) => {
                    const isFolder = Boolean(child.is_folder);
                    return (
                      <span
                        key={child.id}
                        className={[
                          'lineage-child-chip',
                          child.status !== 'open' ? 'is-dismissed' : '',
                          isFolder ? 'is-folder' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {isFolder ? (
                          <span className="lineage-child-ico-static" aria-hidden="true">
                            <Folder size={10} strokeWidth={1.75} />
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="lineage-child-ico-btn"
                            title={`点击图标直接编辑「${child.title}」`}
                            aria-label={`直接编辑 ${child.title}`}
                            onClick={() => {
                              if (onEditTopic) onEditTopic(child.id);
                              else onOpenTopic(child.id);
                            }}
                          >
                            <CornerDownRight size={10} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="lineage-child-main-btn"
                          disabled={isFolder}
                          title={
                            isFolder
                              ? `${child.title}（目录）`
                              : `${child.title}${child.card_count > 0 ? ` · ${child.card_count} 张卡片` : ''}\n点击文字进入阅读页；点击左侧图标直接编辑`
                          }
                          onClick={() => {
                            if (!isFolder) onOpenTopic(child.id);
                          }}
                        >
                          <span className="lineage-child-title">{child.title}</span>
                          {(isFolder || child.card_count > 0) && (
                            <span className="lineage-child-meta num">
                              {isFolder ? '目录' : `${child.card_count} 卡`}
                            </span>
                          )}
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {childCards.length > 0 && (
              <div className="lineage-children is-cards" aria-label="下级挖空与问答卡片">
                <span className="lineage-children-lbl num">下级卡片 {childCards.length}</span>
                <div className="lineage-children-list">
                  {childCards.map((card) => {
                    const info = formatCardTreeLabel(card);
                    const isCloze = card.kind === 'cloze';
                    const isVocab = card.kind === 'vocab';
                    const isOcclusion = card.kind === 'occlusion';
                    const isSuspended = Boolean(card.suspended);
                    const cardTag = isOcclusion ? '图' : info.tag;
                    const kindLabel = isCloze
                      ? '挖空卡'
                      : isVocab
                        ? '词卡'
                        : isOcclusion
                          ? '图像遮挡卡'
                          : '问答纸卡';
                    return (
                      <span
                        key={card.id}
                        className={[
                          'lineage-child-chip',
                          'is-card-item',
                          isCloze ? 'is-cloze' : isVocab ? 'is-vocab' : 'is-qa',
                          isSuspended ? 'is-dismissed' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <button
                          type="button"
                          className="lineage-child-ico-btn"
                          title={`点击图标直接编辑${kindLabel} #${card.numeric_id}`}
                          aria-label={`直接编辑卡片 ${info.title}`}
                          onClick={() => {
                            if (onOpenCard) onOpenCard(card.id, 'edit');
                            else onInspectCard?.(card);
                          }}
                        >
                          {isCloze ? (
                            <Scissors size={10} strokeWidth={1.75} aria-hidden="true" />
                          ) : isVocab ? (
                            <Languages size={10} strokeWidth={1.75} aria-hidden="true" />
                          ) : isOcclusion ? (
                            <ImageIcon size={10} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Layers size={10} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span className="lineage-card-tag mono">{cardTag}</span>
                        </button>
                        <button
                          type="button"
                          className="lineage-child-main-btn"
                          title={`${kindLabel} #${card.numeric_id}：${info.title}\n点击文字进入阅读视图；点击左侧图标/标签直接编辑`}
                          onClick={() => {
                            if (onOpenCard) onOpenCard(card.id, 'read');
                            else onInspectCard?.(card);
                          }}
                        >
                          <span className="lineage-child-title">{info.title}</span>
                          <span className="lineage-child-meta num">
                            {isSuspended ? '已暂停' : card.reps === 0 ? '新卡' : `已复习 ${card.reps} 次`}
                          </span>
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
