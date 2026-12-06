import {
  BookOpen,
  Crosshair,
  FileText,
  GitBranch,
  Link2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { clozeToPlain } from '../../../shared/parser.ts';
import type { Card, KnowledgeGraphNode, RemNoteTreeNode } from '../../../shared/types.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { fmtCompactInterval, pct, pct0, truncate } from '../../ui/Formatters.ts';
import {
  kindLabel,
  nodeTone,
  powerToUnit,
  type EdgeFilter,
  type EmbeddedTopologyView,
  type SelectedLinks,
  type TreeBranch,
  type TreeFilter,
} from './topologyLayout.ts';
import {
  TopologyTreeOutline,
  TreeFilterTabs,
  type TopologyTreeOutlineProps,
} from './TopologyTreeOutline.tsx';

export { TopologyTreeOutline, TreeFilterTabs, type TopologyTreeOutlineProps };

export interface TopologyNodeInspectorProps {
  selectedNode: KnowledgeGraphNode | null;
  selectedTreeNode: RemNoteTreeNode | null;
  selectedLinks: SelectedLinks;
  selectedCards: Card[];
  neighborhoodIds: Set<string>;
  retention: number;
  embedded?: boolean;
  onSelectNode: (id: string) => void;
  onReviewCard: (card: Card) => void;
  onReviewBranch: (scope: ReviewScope) => void;
  onInspectCard: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
}

export function TopologyNodeInspector({
  selectedNode,
  selectedTreeNode,
  selectedLinks,
  selectedCards,
  neighborhoodIds,
  retention,
  embedded = false,
  onSelectNode,
  onReviewCard,
  onReviewBranch,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
}: TopologyNodeInspectorProps) {
  const ringRadius = 26;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const selectedPower = powerToUnit(
    selectedTreeNode?.memory_power ?? selectedNode?.memory_power ?? null,
  );
  const ringOffset =
    selectedPower !== null
      ? ringCircumference * (1 - Math.max(0, Math.min(1, selectedPower)))
      : ringCircumference;

  return (
    <aside
      className={`rem-inspector-panel${embedded ? ' is-embedded' : ''}`}
      aria-label={embedded ? '选中节点记忆详情' : '当前节点记忆透视'}
    >
      {!selectedNode ? (
        <div className="obs-empty">
          点击图谱中的任意概念节点以查看其记忆掌握度、双链与卡片。
        </div>
      ) : (
        <>
          <div className="rem-inspector-head">
            <div className="rem-inspector-title-wrap">
              <span className="rem-node-kind mono">{kindLabel(selectedNode.kind)}</span>
              <h3 className="serif">{selectedNode.title}</h3>
            </div>
            <div className="rem-power-ring-wrap" title="子树综合记忆掌握度">
              <svg
                className="rem-power-ring"
                viewBox="0 0 64 64"
                width={embedded ? 50 : 60}
                height={embedded ? 50 : 60}
              >
                <circle cx={32} cy={32} r={ringRadius} className="rem-ring-bg" />
                <circle
                  cx={32}
                  cy={32}
                  r={ringRadius}
                  className={`rem-ring-fg tone-${nodeTone(selectedNode, retention)}`}
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  transform="rotate(-90 32 32)"
                />
              </svg>
              <span className="rem-ring-num mono">{pct0(selectedPower)}</span>
            </div>
          </div>

          <div className="rem-inspector-stats mono">
            <div>
              <small>子树卡片</small>
              <strong>{selectedTreeNode?.total_cards ?? selectedNode.card_count}</strong>
            </div>
            <div>
              <small>急需巩固</small>
              <strong className={(selectedTreeNode?.urgent_cards ?? 0) > 0 ? 'is-danger' : ''}>
                {selectedTreeNode?.urgent_cards ?? 0}
              </strong>
            </div>
            <div>
              <small>平均 R(t)</small>
              <strong>{pct(selectedTreeNode?.avg_recall ?? selectedNode.avg_recall)}</strong>
            </div>
            <div>
              <small>平均 S</small>
              <strong>{fmtCompactInterval(selectedTreeNode?.avg_stability)}</strong>
            </div>
          </div>

          <div className="rem-inspector-actions">
            {selectedNode.kind !== 'note' &&
              (selectedTreeNode?.total_cards ?? selectedNode.card_count) > 0 && (
                <button
                  type="button"
                  className={`btn${embedded ? ' btn-sm' : ''} btn-solid`}
                  onClick={() =>
                    onReviewBranch({ id: selectedNode.id, title: selectedNode.title })
                  }
                >
                  <Play size={12} /> 聚焦复习分支
                </button>
              )}
            <button
              type="button"
              className={`btn${embedded ? ' btn-sm' : ''}`}
              onClick={() =>
                selectedNode.kind === 'note'
                  ? onOpenNote(selectedNode.id)
                  : onOpenTopic(selectedNode.id)
              }
            >
              {selectedNode.kind === 'note' ? <FileText size={12} /> : <BookOpen size={12} />}
              打开{selectedNode.kind === 'note' ? '笔记' : '原文'}
            </button>
          </div>

          <div className="rem-inspector-block">
            <div className="rem-block-head">
              <span>
                <Link2 size={12} /> 双向语义链接
              </span>
              <span className="mono is-muted">
                ←{selectedLinks.incoming.length} · →{selectedLinks.outgoing.length}
              </span>
            </div>
            {selectedLinks.incoming.length === 0 && selectedLinks.outgoing.length === 0 ? (
              <p className="rem-muted-hint">此节点暂无跨文档双链或子主题关联。</p>
            ) : (
              <div className="rem-link-chips">
                {selectedLinks.incoming.map((link) => (
                  <button
                    key={`in-${link.id}`}
                    type="button"
                    className="rem-link-chip"
                    onClick={() => onSelectNode(link.id)}
                  >
                    <span className="mono is-muted">←</span> {truncate(link.title, 18)}
                  </button>
                ))}
                {selectedLinks.outgoing.map((link) => (
                  <button
                    key={`out-${link.id}`}
                    type="button"
                    className="rem-link-chip"
                    onClick={() => onSelectNode(link.id)}
                  >
                    <span className="mono is-cobalt">→</span> {truncate(link.title, 18)}
                  </button>
                ))}
              </div>
            )}
            {neighborhoodIds.size > 1 && (
              <div className="rem-neural-launch">
                <button
                  type="button"
                  className="btn btn-sm"
                  title="神经扩散复习流：沿着当前概念的关联邻域复习记忆卡片"
                  onClick={() =>
                    onReviewBranch({
                      id: selectedNode.id,
                      title: `神经扩散 · ${selectedNode.title}`,
                      kind: 'neural',
                      topicIds: Array.from(neighborhoodIds),
                    })
                  }
                >
                  <Play size={11} strokeWidth={1.8} /> 神经扩散复习 ({neighborhoodIds.size} 节点)
                </button>
              </div>
            )}
          </div>

          <div className="rem-inspector-block">
            <div className="rem-block-head">
              <span>直属记忆卡片</span>
              <span className="mono is-muted">{selectedCards.length} 张预览</span>
            </div>
            {selectedCards.length === 0 ? (
              <p className="rem-muted-hint">
                该节点下暂无直属卡片（可在阅读台划词摘录或制卡）。
              </p>
            ) : (
              <ul className="rem-card-mini-list">
                {selectedCards.map((card) => {
                  const recall = card.rwkv_recall ?? card.fsrs_retrievability;
                  return (
                    <li key={card.id} className="rem-card-mini">
                      <div className="rem-card-mini-text">
                        {truncate(clozeToPlain(card.front), 56)}
                      </div>
                      <div className="rem-card-mini-foot mono">
                        <span
                          className={
                            card.reps === 0
                              ? 'is-cobalt'
                              : recall !== null && recall < retention
                                ? 'is-danger'
                                : 'is-jade'
                          }
                        >
                          {card.reps === 0 ? '新卡' : pct(recall)}
                        </span>
                        <div className="rem-card-mini-btns">
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => onInspectCard(card.id)}
                          >
                            曲线
                          </button>
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => onReviewCard(card)}
                          >
                            复习
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

export function EdgeFilterTabs({
  edgeFilter,
  onChange,
}: {
  edgeFilter: EdgeFilter;
  onChange: (next: EdgeFilter) => void;
}) {
  return (
    <div className="seg" role="tablist" aria-label="关系边筛选">
      {(
        [
          ['all', '全部'],
          ['wiki_link', '双链'],
          ['hierarchy', '大纲'],
        ] as const
      ).map(([val, label]) => (
        <button
          key={val}
          type="button"
          role="tab"
          aria-selected={edgeFilter === val}
          className={edgeFilter === val ? 'is-on' : ''}
          onClick={() => onChange(val)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export interface TopologyEmbeddedToolbarProps {
  embedView: EmbeddedTopologyView;
  onEmbedViewChange: (next: EmbeddedTopologyView) => void;
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  edgeFilter: EdgeFilter;
  onEdgeFilterChange: (next: EdgeFilter) => void;
  treeFilter: TreeFilter;
  onTreeFilterChange: (next: TreeFilter) => void;
  hasActiveTopicNode: boolean;
  activeTopicId: string | null;
  selectedId: string | null;
  onSelectNode: (id: string) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetView: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

export function TopologyEmbeddedToolbar({
  embedView,
  onEmbedViewChange,
  searchQuery,
  onSearchQueryChange,
  edgeFilter,
  onEdgeFilterChange,
  treeFilter,
  onTreeFilterChange,
  hasActiveTopicNode,
  activeTopicId,
  selectedId,
  onSelectNode,
  onZoomIn,
  onZoomOut,
  onResetView,
  onExpandAll,
  onCollapseAll,
}: TopologyEmbeddedToolbarProps) {
  return (
    <div className="rem-embed-toolbar">
      <div className="rem-embed-toolbar-row">
        <div className="seg rem-embed-view-seg" role="tablist" aria-label="知识图谱视图">
          <button
            type="button"
            role="tab"
            aria-selected={embedView === 'graph'}
            className={embedView === 'graph' ? 'is-on' : ''}
            onClick={() => onEmbedViewChange('graph')}
          >
            知识图谱
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={embedView === 'tree'}
            className={embedView === 'tree' ? 'is-on' : ''}
            onClick={() => onEmbedViewChange('tree')}
          >
            层级树
          </button>
        </div>

        <label className="mem-search-box rem-embed-search">
          <Search size={12} />
          <input
            type="search"
            className="mem-search-input"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="检索概念节点…"
            aria-label="检索概念节点"
          />
        </label>
      </div>

      <div className="rem-embed-subbar">
        {embedView === 'graph' ? (
          <>
            <EdgeFilterTabs edgeFilter={edgeFilter} onChange={onEdgeFilterChange} />
            <div className="rem-zoom-group" aria-label="图谱缩放与定位">
              {hasActiveTopicNode && activeTopicId && (
                <button
                  type="button"
                  className={`icon-btn${selectedId === activeTopicId ? ' is-on' : ''}`}
                  title="定位当前卡片来源节点"
                  aria-label="定位当前卡片来源节点"
                  onClick={() => onSelectNode(activeTopicId)}
                >
                  <Crosshair size={13} />
                </button>
              )}
              <button type="button" className="icon-btn" title="放大" aria-label="放大图谱" onClick={onZoomIn}>
                <ZoomIn size={13} />
              </button>
              <button type="button" className="icon-btn" title="缩小" aria-label="缩小图谱" onClick={onZoomOut}>
                <ZoomOut size={13} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="重置缩放与平移"
                aria-label="重置视图"
                onClick={onResetView}
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </>
        ) : (
          <>
            <TreeFilterTabs treeFilter={treeFilter} onChange={onTreeFilterChange} />
            <div className="rem-embed-tree-btns">
              <button type="button" className="btn-link" onClick={onExpandAll}>
                全展开
              </button>
              <button type="button" className="btn-link" onClick={onCollapseAll}>
                全折叠
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export interface TopologyGraphControlsProps {
  edgeFilter: EdgeFilter;
  onEdgeFilterChange: (next: EdgeFilter) => void;
  renderEngine: 'canvas' | 'svg';
  onRenderEngineChange: (next: 'canvas' | 'svg') => void;
  loading: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetView: () => void;
  onRefreshAll: () => Promise<void>;
}

export function TopologyGraphControls({
  edgeFilter,
  onEdgeFilterChange,
  renderEngine,
  onRenderEngineChange,
  loading,
  onZoomIn,
  onZoomOut,
  onResetView,
  onRefreshAll,
}: TopologyGraphControlsProps) {
  return (
    <div className="rem-graph-controls">
      <EdgeFilterTabs edgeFilter={edgeFilter} onChange={onEdgeFilterChange} />
      <div className="seg" role="tablist" aria-label="渲染引擎切换">
        <button
          type="button"
          role="tab"
          aria-selected={renderEngine === 'canvas'}
          className={renderEngine === 'canvas' ? 'is-on' : ''}
          title="High-DPI Canvas 2D 加速渲染（支持拖拽平移与大规模节点）"
          onClick={() => onRenderEngineChange('canvas')}
        >
          Canvas
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={renderEngine === 'svg'}
          className={renderEngine === 'svg' ? 'is-on' : ''}
          onClick={() => onRenderEngineChange('svg')}
        >
          SVG
        </button>
      </div>
      <div className="rem-zoom-group" aria-label="图谱缩放">
        <button type="button" className="icon-btn" title="放大" aria-label="放大图谱" onClick={onZoomIn}>
          <ZoomIn size={14} />
        </button>
        <button type="button" className="icon-btn" title="缩小" aria-label="缩小图谱" onClick={onZoomOut}>
          <ZoomOut size={14} />
        </button>
        <button type="button" className="icon-btn" title="重置视图" aria-label="重置缩放" onClick={onResetView}>
          <RotateCcw size={13} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="刷新拓扑"
          aria-label="刷新知识拓扑"
          disabled={loading}
          onClick={() => void onRefreshAll()}
        >
          <RefreshCw size={13} />
        </button>
      </div>
    </div>
  );
}
