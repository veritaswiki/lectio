import { LayoutDashboard, Play, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Card, OutlinerNode } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { sendOutlinerItemToWhiteboard } from './outlinerWhiteboardSync.ts';

export interface OutlinerQueryWidgetProps {
  expression: string;
  onStartScopedReview?: (scope: ReviewScope) => void;
  onJumpToLocalBlock?: (blockId: string) => void;
  onSendToWhiteboard?: (nodeId: string, text: string) => void;
  toast?: ToastFn;
}

interface QueryBlockHit {
  block: OutlinerNode;
  linked_card_ids: string[];
  has_due_card: boolean;
  min_recall: number | null;
}

export function OutlinerQueryWidget({
  expression,
  onStartScopedReview,
  onJumpToLocalBlock,
  onSendToWhiteboard,
  toast,
}: OutlinerQueryWidgetProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<QueryBlockHit[]>([]);
  const [cards, setCards] = useState<Card[]>([]);

  const runQuery = useCallback(async () => {
    const trimmed = expression.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.queryStructuredSubset({ query: trimmed, limit: 40 });
      setBlocks(res.blocks);
      setCards(res.cards);
    } catch (err: unknown) {
      setError(errorMessage(err, '查询执行失败'));
      setBlocks([]);
      setCards([]);
    } finally {
      setLoading(false);
    }
  }, [expression]);

  useEffect(() => {
    void runQuery();
  }, [runQuery]);

  const handleStartFsrsReview = () => {
    if (cards.length === 0) {
      toast?.('当前查询结果暂无可复习的 FSRS 卡片');
      return;
    }
    if (!onStartScopedReview) {
      toast?.(`已匹配 ${cards.length} 张卡片（请在主阅读/大纲工作区启动专题复习）`);
      return;
    }
    onStartScopedReview({
      id: `query_${Date.now().toString(36)}`,
      title: `查询专题：${truncate(expression, 24)}`,
      kind: 'subset',
      cardIds: cards.map((c) => c.id),
    });
  };

  return (
    <div className="ol-widget-card ol-query-card" role="region" aria-label="结构化查询结果">
      <div className="ol-widget-head">
        <span className="ol-widget-badge mono">
          <Search size={11} strokeWidth={1.75} />
          <span>QUERY</span>
        </span>
        <code className="ol-query-expr mono">{truncate(expression, 64)}</code>
        <div className="ol-widget-actions">
          <button
            type="button"
            className="ol-widget-btn"
            disabled={loading}
            onClick={() => void runQuery()}
            title="刷新查询"
          >
            <RefreshCw size={11} strokeWidth={1.75} />
            <span>{loading ? '查询中…' : `${blocks.length} 块 · ${cards.length} 卡`}</span>
          </button>
          <button
            type="button"
            className="ol-widget-btn is-primary"
            disabled={cards.length === 0}
            onClick={handleStartFsrsReview}
            title="将匹配卡片一键加入 FSRS 专题复习队列"
          >
            <Play size={11} strokeWidth={1.75} />
            <span>一键 FSRS 复习</span>
          </button>
          <button
            type="button"
            className="ol-widget-btn"
            disabled={blocks.length === 0}
            onClick={() => {
              const top = blocks[0];
              if (!top) return;
              if (onSendToWhiteboard) {
                onSendToWhiteboard(top.block.id, top.block.text);
                return;
              }
              void sendOutlinerItemToWhiteboard({
                text: top.block.text,
                docId: top.block.doc_id,
                docKind: 'note',
                docTitle: truncate(top.block.text, 24),
                blockId: top.block.id,
              })
                .then((res) => toast?.(`已将查询结果发送到白板「${res.boardTitle}」`))
                .catch((err: unknown) => toast?.(errorMessage(err, '发送到白板失败'), true));
            }}
            title="将查询结果一键发送到空间白板"
          >
            <LayoutDashboard size={11} strokeWidth={1.75} />
            <span>发往白板</span>
          </button>
        </div>
      </div>

      {error !== null ? (
        <div className="ol-widget-err">{error}</div>
      ) : blocks.length === 0 && cards.length === 0 ? (
        <div className="ol-widget-empty">{loading ? '正在检索知识库…' : '无匹配块或卡片'}</div>
      ) : (
        <div className="ol-query-results">
          {blocks.slice(0, 6).map((hit) => (
            <button
              key={hit.block.id}
              type="button"
              className="ol-query-hit"
              onClick={() => onJumpToLocalBlock?.(hit.block.id)}
            >
              <span className="ol-query-hit-text">{truncate(hit.block.text, 84)}</span>
              {hit.min_recall !== null && (
                <span className="ol-query-recall mono tabular-nums">
                  R {Math.round(hit.min_recall * 100)}%
                </span>
              )}
            </button>
          ))}
          {blocks.length === 0 &&
            cards.slice(0, 5).map((card) => (
              <div key={card.id} className="ol-query-hit">
                <span className="ol-query-hit-text">{truncate(card.front, 84)}</span>
                <span className="ol-query-recall mono tabular-nums">
                  {card.reps === 0 ? '新卡' : `R ${Math.round((card.rwkv_recall ?? card.fsrs_retrievability ?? 0) * 100)}%`}
                </span>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
