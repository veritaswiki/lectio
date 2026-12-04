import {
  Activity,
  AlertTriangle,
  BookOpen,
  Clock,
  Edit3,
  FileText,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { LEECH_LAPSE_THRESHOLD } from '../../../shared/constants.ts';
import { occlusionPreviewText } from '../../../shared/occlusion.ts';
import { clozeBracketPreview, plainText } from '../../../shared/parser.ts';
import type { Card, CardKind, SemanticInsightsPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtCompactCount, fmtCompactInterval, fmtDue, pct, truncate } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import { CardLibrarySkeleton, EmptyState } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { VirtualList } from '../../ui/VirtualList.tsx';

const CardEditDialog = lazy(() =>
  import('./CardEditDialog.tsx').then((m) => ({ default: m.CardEditDialog })),
);
const LeechTriageDialog = lazy(() =>
  import('./LeechTriageDialog.tsx').then((m) => ({ default: m.LeechTriageDialog })),
);

export type CardFilter = 'all' | 'due' | 'new' | 'leech' | 'snoozed' | 'suspended';

export interface CardLibraryPanelProps {
  cards: Card[];
  cardsLoaded?: boolean;
  loading: boolean;
  engineMode: string;
  targetRetention: number;
  focusedCardId: string | null;
  onFocusedCardHandled: () => void;
  onRefreshCards: () => Promise<Card[]>;
  onRefreshSnapshot: (opts?: { force_full?: boolean; include_cards?: boolean }) => Promise<unknown>;
  onReviewCard: (card: Card) => void;
  onInspectCard?: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onUndo?: () => Promise<void> | void;
  toast: ToastFn;
}

const KIND_LABELS: Record<CardKind, string> = {
  cloze: '挖空',
  vocab: '词汇',
  qa: '问答',
  concept: '概念',
  occlusion: '遮挡',
};

function effectiveCardRecall(card: Card, engineMode: string): number | null {
  if (engineMode === 'fsrs-6') return card.fsrs_retrievability;
  return card.rwkv_recall ?? card.fsrs_retrievability;
}

function isDueCard(card: Card, engineMode: string, targetRetention: number, now: number): boolean {
  if (card.suspended || card.snoozed_until > now) return false;
  if (card.reps === 0) return false;
  const r = effectiveCardRecall(card, engineMode);
  return r !== null && r < targetRetention;
}

interface CardRowOverflowMenuProps {
  card: Card;
  isSnoozed: boolean;
  disabled: boolean;
  onInspectCard?: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onEdit: (card: Card) => void;
  onTriage: (card: Card) => void;
  onSnooze: (card: Card, days: number) => void;
  onToggleSuspend: (card: Card) => void;
  onForget: (card: Card) => void;
  onDelete: (card: Card) => void;
}

function CardRowOverflowMenu({
  card,
  isSnoozed,
  disabled,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
  onEdit,
  onTriage,
  onSnooze,
  onToggleSuspend,
  onForget,
  onDelete,
}: CardRowOverflowMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <UiPopover open={open} onOpenChange={setOpen}>
      <UiPopoverTrigger
        className="icon-btn mem-lib-more-btn"
        disabled={disabled}
        aria-label={`卡片 #${card.numeric_id} 更多操作`}
        title="更多操作"
      >
        <MoreHorizontal size={15} strokeWidth={1.75} />
      </UiPopoverTrigger>
      <UiPopoverContent align="end" sideOffset={6} className="mem-row-menu">
        {onInspectCard && (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onInspectCard(card.id);
            }}
          >
            <Activity size={13} strokeWidth={1.75} />
            <span>遗忘曲线</span>
          </button>
        )}
        {card.topic_id && (
          <button
            type="button"
            className="mem-card-menu-item"
            onClick={() => {
              setOpen(false);
              onOpenTopic(card.topic_id!);
            }}
          >
            <BookOpen size={13} strokeWidth={1.75} />
            <span>查看原文</span>
          </button>
        )}
        {card.note_id && (
          <button
            type="button"
            className="mem-card-menu-item"
            onClick={() => {
              setOpen(false);
              onOpenNote(card.note_id!);
            }}
          >
            <FileText size={13} strokeWidth={1.75} />
            <span>查看笔记</span>
          </button>
        )}
        <button
          type="button"
          className="mem-card-menu-item"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onEdit(card);
          }}
        >
          <Edit3 size={13} strokeWidth={1.75} />
          <span>编辑卡片</span>
        </button>
        {card.lapses >= LEECH_LAPSE_THRESHOLD && (
          <button
            type="button"
            className="mem-card-menu-item is-danger"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onTriage(card);
            }}
          >
            <AlertTriangle size={13} strokeWidth={1.75} />
            <span>顽固卡诊疗</span>
          </button>
        )}

        <hr className="mem-row-menu-sep" />

        {isSnoozed ? (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onSnooze(card, 0);
            }}
          >
            <Clock size={13} strokeWidth={1.75} />
            <span>取消推迟</span>
          </button>
        ) : card.suspended !== 1 ? (
          <>
            <button
              type="button"
              className="mem-card-menu-item"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSnooze(card, 1);
              }}
            >
              <Clock size={13} strokeWidth={1.75} />
              <span>推迟 +1d</span>
            </button>
            <button
              type="button"
              className="mem-card-menu-item"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSnooze(card, 3);
              }}
            >
              <Clock size={13} strokeWidth={1.75} />
              <span>推迟 +3d</span>
            </button>
          </>
        ) : null}

        <button
          type="button"
          className="mem-card-menu-item"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onToggleSuspend(card);
          }}
        >
          {card.suspended ? (
            <PlayCircle size={13} strokeWidth={1.75} />
          ) : (
            <PauseCircle size={13} strokeWidth={1.75} />
          )}
          <span>{card.suspended ? '恢复调度' : '暂停调度'}</span>
        </button>

        {card.reps > 0 && (
          <button
            type="button"
            className="mem-card-menu-item"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onForget(card);
            }}
          >
            <RotateCcw size={13} strokeWidth={1.75} />
            <span>遗忘重置</span>
          </button>
        )}

        <hr className="mem-row-menu-sep" />

        <button
          type="button"
          className="mem-card-menu-item is-danger"
          disabled={disabled}
          onClick={() => {
            setOpen(false);
            onDelete(card);
          }}
        >
          <Trash2 size={13} strokeWidth={1.75} />
          <span>删除卡片</span>
        </button>
      </UiPopoverContent>
    </UiPopover>
  );
}

export function CardLibraryPanel({
  cards,
  cardsLoaded = cards.length > 0,
  loading,
  engineMode,
  targetRetention,
  focusedCardId,
  onFocusedCardHandled,
  onRefreshCards,
  onRefreshSnapshot,
  onReviewCard,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
  onUndo,
  toast,
}: CardLibraryPanelProps) {
  const [filter, setFilter] = useState<CardFilter>('all');
  const [kindFilter, setKindFilter] = useState<CardKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [triageCard, setTriageCard] = useState<Card | null>(null);
  const [forgetTarget, setForgetTarget] = useState<Card | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Card | null>(null);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [insights, setInsights] = useState<SemanticInsightsPayload | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const listWrapRef = useRef<HTMLDivElement | null>(null);
  const editOpenedRef = useRef(false);
  if (editingCard) editOpenedRef.current = true;
  const triageOpenedRef = useRef(false);
  if (triageCard) triageOpenedRef.current = true;
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    if (!cardsLoaded && !loading) {
      void onRefreshCards();
    }
  }, [cardsLoaded, loading, onRefreshCards]);

  useEffect(() => {
    setClockNow(Date.now());
  }, [cards]);

  useEffect(() => {
    const id = window.setInterval(() => setClockNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const handleLoadSemanticDuplicates = async () => {
    const nextOpen = !insightsOpen;
    setInsightsOpen(nextOpen);
    if (!nextOpen) return;
    setInsightsLoading(true);
    try {
      const data = await api.getSemanticInsights();
      setInsights(data);
    } catch (err: unknown) {
      toast(errorMessage(err, '执行本地语义查重失败'), true);
    } finally {
      setInsightsLoading(false);
    }
  };

  useEffect(() => {
    if (!focusedCardId || cards.length === 0) return;
    const hit = cards.find((c) => c.id === focusedCardId);
    if (hit) {
      setFilter('all');
      setQuery(`#${hit.numeric_id}`);
    }
    onFocusedCardHandled();
  }, [cards, focusedCardId, onFocusedCardHandled]);

  const now = clockNow;

  const cardsById = useMemo(() => {
    const map = new Map<string, Card>();
    for (const c of cards) map.set(c.id, c);
    return map;
  }, [cards]);

  const counts = useMemo(() => {
    let due = 0;
    let newCount = 0;
    let leech = 0;
    let snoozed = 0;
    let suspended = 0;
    for (const c of cards) {
      if (isDueCard(c, engineMode, targetRetention, now)) due += 1;
      if (c.reps === 0 && !c.suspended) newCount += 1;
      if (c.lapses >= LEECH_LAPSE_THRESHOLD) leech += 1;
      if (c.snoozed_until > now) snoozed += 1;
      if (c.suspended) suspended += 1;
    }
    return { all: cards.length, due, new: newCount, leech, snoozed, suspended };
  }, [cards, engineMode, now, targetRetention]);

  const filteredCards = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = cards.filter((c) => {
      if (filter === 'due' && !isDueCard(c, engineMode, targetRetention, now)) return false;
      if (filter === 'new' && !(c.reps === 0 && !c.suspended)) return false;
      if (filter === 'leech' && c.lapses < LEECH_LAPSE_THRESHOLD) return false;
      if (filter === 'snoozed' && c.snoozed_until <= now) return false;
      if (filter === 'suspended' && !c.suspended) return false;
      if (kindFilter !== 'all' && c.kind !== kindFilter) return false;

      if (!q) return true;
      if (q.startsWith('#') && String(c.numeric_id) === q.slice(1)) return true;
      const hay = [
        c.front,
        c.back,
        c.deck_name,
        c.context_breadcrumb ?? '',
        String(c.numeric_id),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    // Sort by ascending R(t); unseen new cards after active recalled cards
    return [...list].sort((a, b) => {
      const ra = a.reps === 0 ? 1.5 : (effectiveCardRecall(a, engineMode) ?? 1.2);
      const rb = b.reps === 0 ? 1.5 : (effectiveCardRecall(b, engineMode) ?? 1.2);
      if (ra !== rb) return ra - rb;
      return a.created_at - b.created_at;
    });
  }, [cards, deferredQuery, engineMode, filter, kindFilter, now, targetRetention]);

  const refreshAll = async () => {
    await onRefreshSnapshot({ include_cards: true });
  };

  const handleToggleSuspend = async (card: Card) => {
    setBusyId(card.id);
    try {
      await api.updateCard(card.id, { suspended: card.suspended ? 0 : 1 });
      toast(
        card.suspended ? '已恢复卡片调度' : '已暂停卡片调度',
        onUndo
          ? {
              action: {
                label: '撤销',
                onClick: async () => {
                  await onUndo();
                },
              },
            }
          : undefined,
      );
      await refreshAll();
    } catch (err: unknown) {
      toast(errorMessage(err, '更新卡片状态失败'), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleSnooze = async (card: Card, days: number) => {
    setBusyId(card.id);
    try {
      await api.snoozeCards({ card_ids: [card.id], days, spread: false });
      toast(days === 0 ? '已取消推迟' : `已推迟 +${days} 天`);
      await refreshAll();
    } catch (err: unknown) {
      toast(errorMessage(err, '推迟操作失败'), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleForget = async (card: Card) => {
    setBusyId(card.id);
    try {
      const res = await api.forgetCard(card.id);
      toast(`已重置为新卡（清理 ${res.deleted_reviews} 条历史复习）`);
      await refreshAll();
    } catch (err: unknown) {
      toast(errorMessage(err, '遗忘重置失败'), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (card: Card) => {
    setBusyId(card.id);
    try {
      await api.deleteCard(card.id);
      toast(
        '已将卡片移入垃圾箱',
        onUndo
          ? {
              action: {
                label: '撤销',
                onClick: async () => {
                  await onUndo();
                },
              },
            }
          : undefined,
      );
      await refreshAll();
    } catch (err: unknown) {
      toast(errorMessage(err, '删除卡片失败'), true);
    } finally {
      setBusyId(null);
    }
  };

  const filters: ReadonlyArray<{
    key: CardFilter;
    label: string;
    count: number;
    hideZero?: boolean;
  }> = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'due', label: '待复习', count: counts.due },
    { key: 'new', label: '新卡', count: counts.new },
    { key: 'leech', label: '顽固卡', count: counts.leech, hideZero: true },
    { key: 'snoozed', label: '已推迟', count: counts.snoozed, hideZero: true },
    { key: 'suspended', label: '已暂停', count: counts.suspended, hideZero: true },
  ];

  return (
    <div className="mem-lib-shell">
      <div className="mem-lib-toolbar">
        <div className="seg mem-filter-seg" role="tablist" aria-label="卡片筛选">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={filter === f.key ? 'is-on' : ''}
              onClick={() => setFilter(f.key)}
            >
              <span>{f.label}</span>
              {(!f.hideZero || f.count > 0) && (
                <span className="mono">{fmtCompactCount(f.count)}</span>
              )}
            </button>
          ))}
        </div>

        <div className="mem-lib-search-group">
          <select
            className="mem-kind-select"
            aria-label="按卡片类型筛选"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as CardKind | 'all')}
          >
            <option value="all">全部形态</option>
            <option value="cloze">挖空卡</option>
            <option value="concept">概念卡</option>
            <option value="qa">问答卡</option>
            <option value="vocab">词汇卡</option>
            <option value="occlusion">图像遮挡卡</option>
          </select>

          <label className="mem-search-box">
            <Search size={14} strokeWidth={1.75} />
            <input
              type="search"
              className="mem-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索卡片正背面、来源或 #ID…"
              aria-label="搜索卡片库"
            />
          </label>

          <button
            type="button"
            className={insightsOpen ? 'btn btn-sm is-on' : 'btn btn-sm'}
            onClick={() => void handleLoadSemanticDuplicates()}
          >
            <Sparkles size={13} strokeWidth={1.75} />
            <span>语义查重与干扰预警</span>
          </button>
        </div>
      </div>

      {insightsOpen && (
        <section className="semantic-dup-panel" aria-label="全文检索查重与干扰预警">
          <div className="semantic-dup-head">
            <div>
              <strong>全文检索语义查重与干扰检测</strong>
              <span className="muted-sm tabular-nums">
                {insights
                  ? `已扫描 ${insights.scanned_cards} 张卡片 · 发现 ${insights.duplicate_cards.length} 组高相似/易混淆对`
                  : '正在计算中英文词形归一化向量相似度…'}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={insightsLoading}
              onClick={() => {
                setInsightsLoading(true);
                void api
                  .getSemanticInsights()
                  .then(setInsights)
                  .finally(() => setInsightsLoading(false));
              }}
            >
              {insightsLoading ? '扫描中…' : '重新扫描'}
            </button>
          </div>
          {insights && insights.duplicate_cards.length === 0 ? (
            <p className="muted-sm">未发现高于阈值的重复或语义干扰卡片，卡片库原子性良好。</p>
          ) : insights ? (
            <div className="semantic-dup-list">
              {insights.duplicate_cards.slice(0, 8).map((pair) => {
                const cardA = cardsById.get(pair.card_a_id);
                const cardB = cardsById.get(pair.card_b_id);
                return (
                  <div key={`${pair.card_a_id}-${pair.card_b_id}`} className="semantic-dup-row">
                    <div className="semantic-dup-score mono tabular-nums">
                      {Math.round(pair.similarity * 100)}%
                    </div>
                    <div className="semantic-dup-cards">
                      <div className="semantic-dup-text">{truncate(plainText(pair.card_a_preview), 72)}</div>
                      <div className="semantic-dup-text is-secondary">
                        ⇄ {truncate(plainText(pair.card_b_preview), 72)}
                      </div>
                      {pair.shared_terms.length > 0 && (
                        <div className="muted-sm mono">
                          重合语义词：{pair.shared_terms.slice(0, 5).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="semantic-dup-actions">
                      {cardA && (
                        <button type="button" className="btn btn-sm" onClick={() => setTriageCard(cardA)}>
                          诊疗卡 A
                        </button>
                      )}
                      {cardB && (
                        <button type="button" className="btn btn-sm" onClick={() => void handleToggleSuspend(cardB)}>
                          {cardB.suspended ? '恢复卡 B' : '暂停卡 B'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      )}

      <div ref={listWrapRef} className="mem-lib-list-wrap">
        {loading && cards.length === 0 ? (
          <CardLibrarySkeleton />
        ) : filteredCards.length === 0 ? (
          <EmptyState
            icon={<Search size={20} strokeWidth={1.75} />}
            title="当前筛选条件下没有匹配的记忆卡"
            description={
              query.trim() || filter !== 'all' || kindFilter !== 'all'
                ? '可以清空检索词或重置筛选条件查看全部卡片。'
                : '在阅读工作台划词挖空或摘录后，卡片将自动汇总于此。'
            }
            actions={
              query.trim() || filter !== 'all' || kindFilter !== 'all' ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setFilter('all');
                    setKindFilter('all');
                    setQuery('');
                  }}
                >
                  重置筛选条件
                </button>
              ) : undefined
            }
          />
        ) : (
          <VirtualList
            items={filteredCards}
            estimateItemHeight={84}
            overscan={8}
            virtualizeThreshold={40}
            scrollContainerRef={listWrapRef}
            className="mem-lib-table"
            role="list"
            ariaLabel="卡片索引列表"
            getKey={(card) => card.id}
            renderItem={(card) => {
              const recall = effectiveCardRecall(card, engineMode);
              const isSnoozed = card.snoozed_until > now;
              const isDue = isDueCard(card, engineMode, targetRetention, now);
              const preview =
                card.kind === 'occlusion'
                  ? truncate(occlusionPreviewText(card.front, card.back), 96)
                  : truncate(plainText(clozeBracketPreview(card.front)), 96);
              const disabled = busyId === card.id;

              return (
                <article
                  role="listitem"
                  className={`mem-lib-row${card.suspended ? ' is-suspended' : ''}`}
                >
                  <div className="mem-lib-main">
                    <div className="mem-lib-front">{preview}</div>
                    <div className="mem-lib-sub">
                      <span className="mono">#{card.numeric_id}</span>
                      <span className="mem-lib-sep">·</span>
                      <span className="mem-lib-kind">{KIND_LABELS[card.kind]}</span>
                      <span className="mem-lib-sep">·</span>
                      <span className="mem-lib-crumb">
                        {card.context_breadcrumb || card.deck_name}
                      </span>
                      {card.lapses >= LEECH_LAPSE_THRESHOLD && (
                        <span className="mem-lib-flag is-danger mono">· 顽固卡</span>
                      )}
                      {isSnoozed && (
                        <span className="mem-lib-flag mono">
                          · 已推迟（{fmtDue(card.snoozed_until, now, '已到期')}）
                        </span>
                      )}
                      {card.suspended === 1 && <span className="mem-lib-flag">· 已暂停</span>}
                    </div>
                  </div>

                  <div className="mem-lib-stats mono">
                    <span
                      className={`mem-lib-recall${
                        isDue ? ' is-low' : card.reps === 0 ? ' is-new' : ''
                      }`}
                      title="实时回忆概率 R(t)"
                    >
                      {card.reps === 0 ? '新卡' : pct(recall)}
                    </span>
                    <span className="mem-lib-stat-meta">
                      S {fmtCompactInterval(card.stability)} · D{' '}
                      {card.difficulty !== null ? card.difficulty.toFixed(1) : '-'} · {card.reps}次 · 忘{card.lapses}
                    </span>
                  </div>

                  <div className="mem-lib-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-solid"
                      disabled={disabled}
                      onClick={() => onReviewCard(card)}
                    >
                      复习
                    </button>

                    <button
                      type="button"
                      className="btn-link mem-lib-hover-edit"
                      disabled={disabled}
                      onClick={() => setEditingCard(card)}
                    >
                      <Edit3 size={12} strokeWidth={1.75} /> 编辑
                    </button>

                    <CardRowOverflowMenu
                      card={card}
                      isSnoozed={isSnoozed}
                      disabled={disabled}
                      onInspectCard={onInspectCard}
                      onOpenTopic={onOpenTopic}
                      onOpenNote={onOpenNote}
                      onEdit={setEditingCard}
                      onTriage={setTriageCard}
                      onSnooze={(target, days) => void handleSnooze(target, days)}
                      onToggleSuspend={(target) => void handleToggleSuspend(target)}
                      onForget={setForgetTarget}
                      onDelete={setDeleteTarget}
                    />
                  </div>
                </article>
              );
            }}
          />
        )}
      </div>

      {editOpenedRef.current && (
        <Suspense fallback={null}>
          <CardEditDialog
            card={editingCard}
            onClose={() => setEditingCard(null)}
            onSaved={() => void refreshAll()}
            toast={toast}
          />
        </Suspense>
      )}

      {triageOpenedRef.current && (
        <Suspense fallback={null}>
          <LeechTriageDialog
            card={triageCard}
            onClose={() => setTriageCard(null)}
            onResolved={() => void refreshAll()}
            toast={toast}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(forgetTarget)}
        title="遗忘并重置此卡片？"
        message={
          forgetTarget ? (
            <>
              将清空卡片 <strong>#{forgetTarget.numeric_id}</strong> 的复习记录并重置为未学习新卡，同时重建神经网络记忆状态。
            </>
          ) : null
        }
        confirmLabel="确认遗忘"
        danger
        onConfirm={() => {
          if (forgetTarget) void handleForget(forgetTarget);
        }}
        onClose={() => setForgetTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="将卡片移入垃圾箱？"
        message={
          deleteTarget ? (
            <>
              将卡片 <strong>#{deleteTarget.numeric_id}</strong> 移入垃圾箱？可在垃圾箱中恢复或按 ⌘Z 撤销。
            </>
          ) : null
        }
        confirmLabel="移入垃圾箱"
        danger
        onConfirm={() => {
          if (deleteTarget) void handleDelete(deleteTarget);
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
