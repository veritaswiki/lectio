import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FileText,
  Folder,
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

export function TreeFilterTabs({
  treeFilter,
  onChange,
}: {
  treeFilter: TreeFilter;
  onChange: (next: TreeFilter) => void;
}) {
  return (
    <div className="seg" role="tablist" aria-label="概念树筛选">
      {(
        [
          ['all', '全部'],
          ['with_cards', '含卡片'],
          ['urgent', '待加固'],
        ] as const
      ).map(([val, label]) => (
        <button
          key={val}
          type="button"
          role="tab"
          aria-selected={treeFilter === val}
          className={treeFilter === val ? 'is-on' : ''}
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

export interface TopologyTreeOutlineProps {
  visibleTree: TreeBranch[];
  collapsedIds: Set<string>;
  selectedId: string | null;
  retention: number;
  embedded?: boolean;
  searchQuery?: string;
  onSearchQueryChange?: (next: string) => void;
  treeFilter?: TreeFilter;
  onTreeFilterChange?: (next: TreeFilter) => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  onToggleCollapse: (id: string) => void;
  onSelectNode: (id: string) => void;
  onReviewBranch: (scope: ReviewScope) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
}

export function TopologyTreeOutline({
  visibleTree,
  collapsedIds,
  selectedId,
  retention,
  embedded = false,
  searchQuery = '',
  onSearchQueryChange,
  treeFilter = 'all',
  onTreeFilterChange,
  onExpandAll,
  onCollapseAll,
  onToggleCollapse,
  onSelectNode,
  onReviewBranch,
  onOpenTopic,
  onOpenNote,
}: TopologyTreeOutlineProps) {
  const renderBranch = (branch: TreeBranch, depth: number) => {
    const { item, children } = branch;
    const hasKids = children.length > 0;
    const isCollapsed = collapsedIds.has(item.id);
    const isSelected = selectedId === item.id;

    const total = Math.max(0, item.total_cards);
    const maturePct = total > 0 ? (item.mature_cards / total) * 100 : 0;
    const urgentPct = total > 0 ? (item.urgent_cards / total) * 100 : 0;
    const unseenPct = total > 0 ? (item.unseen_cards / total) * 100 : 0;
    const steadyPct = Math.max(0, 100 - maturePct - urgentPct - unseenPct);

    return (
      <div key={item.id} className="rem-tree-group">
        <div
          className={`rem-tree-row${isSelected ? ' is-selected' : ''}${item.urgent_cards > 0 ? ' has-urgent' : ''}`}
          style={{ paddingLeft: `${12 + depth * 22}px` }}
        >
          <div className="rem-tree-lead">
            {hasKids ? (
              <button
                type="button"
                className="rem-tree-chevron"
                aria-label={isCollapsed ? '展开子节点' : '折叠子节点'}
                onClick={() => onToggleCollapse(item.id)}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
            ) : (
              <span className="rem-tree-spacer" />
            )}

            <span className="rem-tree-icon" aria-hidden="true">
              {item.node_type === 'note' ? (
                <FileText size={13} />
              ) : item.is_folder ? (
                <Folder size={13} />
              ) : (
                <BookOpen size={13} />
              )}
            </span>

            {depth >= 5 && (
              <span className="tree-depth-tag mono" title={`无限知识树深度 L${depth}`}>
                L{depth}
              </span>
            )}

            <button
              type="button"
              className="rem-tree-title"
              onClick={() => onSelectNode(item.id)}
              title="点击在上方图谱中聚焦此节点"
            >
              {item.title}
            </button>

            {(item.backlinks_count > 0 || item.outlinks_count > 0) && (
              <span className="rem-tree-links mono" title="反向引用 / 出链数量">
                ←{item.backlinks_count} · →{item.outlinks_count}
              </span>
            )}
          </div>

          <div className="rem-tree-metrics">
            {total > 0 ? (
              <>
                <div
                  className="rem-mastery-bar"
                  title={`成熟 ${item.mature_cards} · 稳态 ${Math.max(0, total - item.mature_cards - item.urgent_cards - item.unseen_cards)} · 急需 ${item.urgent_cards} · 新卡 ${item.unseen_cards}`}
                >
                  {maturePct > 0 && (
                    <span className="rem-bar-seg is-mature" style={{ width: `${maturePct}%` }} />
                  )}
                  {steadyPct > 0 && (
                    <span className="rem-bar-seg is-steady" style={{ width: `${steadyPct}%` }} />
                  )}
                  {urgentPct > 0 && (
                    <span className="rem-bar-seg is-urgent" style={{ width: `${urgentPct}%` }} />
                  )}
                  {unseenPct > 0 && (
                    <span className="rem-bar-seg is-unseen" style={{ width: `${unseenPct}%` }} />
                  )}
                </div>
                <span
                  className={`rem-power-val mono${
                    item.avg_recall !== null && item.avg_recall < retention ? ' is-danger' : ' is-jade'
                  }`}
                >
                  {pct0(powerToUnit(item.memory_power))}
                </span>
                <span className="rem-tree-stat mono">
                  {item.total_cards}卡{item.urgent_cards > 0 ? ` · 急${item.urgent_cards}` : ''}
                </span>
                <span className="rem-tree-stat mono is-muted">
                  S {fmtCompactInterval(item.avg_stability)}
                </span>
              </>
            ) : (
              <span className="rem-tree-stat is-empty-hint mono is-muted">
                {item.extract_count > 0 ? `${item.extract_count} 摘录 · 待制卡` : '尚无记忆卡'}
              </span>
            )}
          </div>

          <div className="rem-tree-actions">
            {item.node_type === 'topic' && item.total_cards > 0 && (
              <button
                type="button"
                className="btn-link"
                onClick={() => onReviewBranch({ id: item.id, title: item.title })}
              >
                <Play size={11} /> 复习分支
              </button>
            )}
            <button
              type="button"
              className="btn-link"
              onClick={() =>
                item.node_type === 'note' ? onOpenNote(item.id) : onOpenTopic(item.id)
              }
            >
              打开
            </button>
          </div>
        </div>

        {hasKids && !isCollapsed && (
          <div className="rem-tree-children">
            {children.map((child) => renderBranch(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  if (embedded) {
    return (
      <section className="rem-tree-section is-embedded" aria-label="概念层级掌握度大纲">
        {visibleTree.length === 0 ? (
          <div className="obs-empty">当前筛选条件下暂无匹配的知识节点。</div>
        ) : (
          <div className="rem-tree-list is-embedded" role="tree" aria-label="知识大纲掌握度列表">
            {visibleTree.map((branch) => renderBranch(branch, 0))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="rem-tree-section" aria-label="概念层级与掌握度大纲">
      <div className="rem-tree-head">
        <div className="rem-panel-title">
          <h2 className="serif">
            <GitBranch size={16} /> 概念层级掌握度树
          </h2>
          <span className="mono rem-panel-meta">
            按知识大纲聚合子树成熟度，支持一键聚焦复习薄弱分支
          </span>
        </div>

        <div className="rem-tree-controls">
          <label className="mem-search-box rem-search-box">
            <Search size={13} />
            <input
              type="search"
              className="mem-search-input"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange?.(e.target.value)}
              placeholder="检索概念节点…"
              aria-label="检索概念节点"
            />
          </label>

          {onTreeFilterChange && (
            <TreeFilterTabs treeFilter={treeFilter} onChange={onTreeFilterChange} />
          )}

          {onExpandAll && (
            <button type="button" className="btn-link" onClick={onExpandAll}>
              全展开
            </button>
          )}
          {onCollapseAll && (
            <button type="button" className="btn-link" onClick={onCollapseAll}>
              全折叠
            </button>
          )}
        </div>
      </div>

      {visibleTree.length === 0 ? (
        <div className="obs-empty">当前筛选条件下暂无匹配的知识节点。</div>
      ) : (
        <div className="rem-tree-list" role="tree" aria-label="知识大纲掌握度列表">
          {visibleTree.map((branch) => renderBranch(branch, 0))}
        </div>
      )}
    </section>
  );
}
