import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  GitBranch,
  Play,
  Search,
} from 'lucide-react';
import type { ReviewScope } from '../../app/useStore.ts';
import { fmtCompactInterval, pct0 } from '../../ui/Formatters.ts';
import {
  buildFlatHeadStyle,
  buildFlatSectionStyle,
  buildHairlineListStyle,
  buildHairlineRowStyle,
  computeTreeRowIndentPx,
} from './outlineRhythm.ts';
import {
  powerToUnit,
  type TreeBranch,
  type TreeFilter,
} from './topologyLayout.ts';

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
  const renderBranch = (branch: TreeBranch, depth: number, isLastBranch: boolean) => {
    const { item, children } = branch;
    const hasKids = children.length > 0;
    const isCollapsed = collapsedIds.has(item.id);
    const isSelected = selectedId === item.id;
    const hasVisibleKids = hasKids && !isCollapsed;
    const isLastVisibleRow = isLastBranch && !hasVisibleKids;

    const total = Math.max(0, item.total_cards);
    const maturePct = total > 0 ? (item.mature_cards / total) * 100 : 0;
    const urgentPct = total > 0 ? (item.urgent_cards / total) * 100 : 0;
    const unseenPct = total > 0 ? (item.unseen_cards / total) * 100 : 0;
    const steadyPct = Math.max(0, 100 - maturePct - urgentPct - unseenPct);

    return (
      <div
        key={item.id}
        className="rem-tree-group"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 0,
          borderTop: 'none',
          borderRight: 'none',
          borderBottom: 'none',
          borderLeft: 'none',
        }}
      >
        <div
          className={`rem-tree-row${isSelected ? ' is-selected' : ''}${item.urgent_cards > 0 ? ' has-urgent' : ''}`}
          style={buildHairlineRowStyle(isLastVisibleRow ? 1 : 0, 2, {
            indentPx: computeTreeRowIndentPx(depth),
            isSelected,
          })}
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

        {hasVisibleKids && (
          <div className="rem-tree-children">
            {children.map((child, childIdx) =>
              renderBranch(child, depth + 1, isLastBranch && childIdx === children.length - 1),
            )}
          </div>
        )}
      </div>
    );
  };

  if (embedded) {
    return (
      <section
        className="rem-tree-section is-embedded"
        aria-label="概念层级掌握度大纲"
        style={buildFlatSectionStyle(0)}
      >
        {visibleTree.length === 0 ? (
          <div className="obs-empty">当前筛选条件下暂无匹配的知识节点。</div>
        ) : (
          <div
            className="rem-tree-list is-embedded"
            role="tree"
            aria-label="知识大纲掌握度列表"
            style={buildHairlineListStyle()}
          >
            {visibleTree.map((branch, idx) => renderBranch(branch, 0, idx === visibleTree.length - 1))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      className="rem-tree-section"
      aria-label="概念层级与掌握度大纲"
      style={buildFlatSectionStyle(0)}
    >
      <div className="rem-tree-head" style={buildFlatHeadStyle()}>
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
        <div
          className="rem-tree-list"
          role="tree"
          aria-label="知识大纲掌握度列表"
          style={buildHairlineListStyle()}
        >
          {visibleTree.map((branch, idx) => renderBranch(branch, 0, idx === visibleTree.length - 1))}
        </div>
      )}
    </section>
  );
}
