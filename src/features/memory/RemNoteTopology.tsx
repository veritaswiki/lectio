import { useEffect, useMemo, useRef, useState } from 'react';
import type { Card, MemoryAnalyticsPayload, RemNoteTreeNode } from '../../../shared/types.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { pct0, truncate } from '../../ui/Formatters.ts';
import {
  TopologyEmbeddedToolbar,
  TopologyGraphControls,
  TopologyNodeInspector,
  TopologyTreeOutline,
} from './TopologyInspector.tsx';
import {
  buildTreeHierarchy,
  collectCollapsibleIds,
  computeCanvasTransform,
  computeDeterministicLayout,
  computeEdgeControlPoint,
  computeNeighborhoodIds,
  computeSearchHitIds,
  computeSelectedCards,
  computeSelectedLinks,
  computeSvgViewBox,
  computeTopologyMetrics,
  filterTree,
  GRAPH_H,
  GRAPH_W,
  hitTestGraphLayout,
  nodeTone,
  pickDefaultSelectedNodeId,
  powerToUnit,
  type EdgeFilter,
  type EmbeddedTopologyView,
  type NodeTone,
  type TreeFilter,
} from './topologyLayout.ts';

export interface RemNoteTopologyProps {
  analytics: MemoryAnalyticsPayload | null;
  loading: boolean;
  cards: Card[];
  retention: number;
  onReviewCard: (card: Card) => void;
  onReviewBranch: (scope: ReviewScope) => void;
  onInspectCard: (cardId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onRefreshAll: () => Promise<void>;
  embedded?: boolean;
  activeTopicId?: string | null;
}

const CANVAS_TONE_COLORS: Record<NodeTone, string> = {
  jade: '#10b981',
  ochre: '#d97706',
  danger: '#e11d48',
  cobalt: '#6366f1',
};

export function RemNoteTopology({
  analytics,
  loading,
  cards,
  retention,
  onReviewCard,
  onReviewBranch,
  onInspectCard,
  onOpenTopic,
  onOpenNote,
  onRefreshAll,
  embedded = false,
  activeTopicId = null,
}: RemNoteTopologyProps) {
  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('all');
  const [treeFilter, setTreeFilter] = useState<TreeFilter>('all');
  const [embedView, setEmbedView] = useState<EmbeddedTopologyView>('graph');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [renderEngine, setRenderEngine] = useState<'canvas' | 'svg'>(() =>
    embedded ? 'svg' : 'canvas',
  );
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const graphNodes = analytics?.knowledge_graph.nodes ?? [];
  const graphEdges = analytics?.knowledge_graph.edges ?? [];
  const treeNodes = analytics?.remnote_tree ?? [];

  const filteredEdges = useMemo(
    () => (edgeFilter === 'all' ? graphEdges : graphEdges.filter((e) => e.kind === edgeFilter)),
    [graphEdges, edgeFilter],
  );
  const layout = useMemo(
    () => computeDeterministicLayout(graphNodes, graphEdges),
    [graphNodes, graphEdges],
  );
  const treeNodeById = useMemo(() => {
    const map = new Map<string, RemNoteTreeNode>();
    for (const node of treeNodes) map.set(node.id, node);
    return map;
  }, [treeNodes]);

  useEffect(() => {
    if (graphNodes.length === 0) {
      setSelectedId(null);
      return;
    }
    if (selectedId && graphNodes.some((node) => node.id === selectedId)) return;
    setSelectedId(pickDefaultSelectedNodeId(graphNodes, activeTopicId));
  }, [activeTopicId, graphNodes, selectedId]);

  const activeFocusId = hoveredId ?? selectedId;
  const neighborhoodIds = useMemo(
    () => computeNeighborhoodIds(activeFocusId, filteredEdges),
    [activeFocusId, filteredEdges],
  );
  const searchHitIds = useMemo(
    () => computeSearchHitIds(graphNodes, searchQuery),
    [graphNodes, searchQuery],
  );
  const selectedNode = useMemo(
    () => graphNodes.find((node) => node.id === selectedId) ?? null,
    [graphNodes, selectedId],
  );
  const selectedTreeNode = selectedId ? treeNodeById.get(selectedId) ?? null : null;
  const selectedLinks = useMemo(
    () => computeSelectedLinks(graphNodes, graphEdges, selectedId),
    [graphEdges, graphNodes, selectedId],
  );
  const selectedCards = useMemo(
    () => computeSelectedCards(cards, selectedNode),
    [cards, selectedNode],
  );
  const treeHierarchy = useMemo(() => buildTreeHierarchy(treeNodes), [treeNodes]);
  const visibleTree = useMemo(
    () => filterTree(treeHierarchy, treeFilter, searchQuery),
    [treeHierarchy, treeFilter, searchQuery],
  );
  const metrics = useMemo(
    () => computeTopologyMetrics(graphNodes, graphEdges, treeNodes),
    [graphEdges, graphNodes, treeNodes],
  );

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const collapseAll = () => setCollapsedIds(collectCollapsibleIds(treeHierarchy));
  const expandAll = () => setCollapsedIds(new Set());
  const zoomIn = () => setZoom((z) => Math.min(2.2, Number((z + 0.2).toFixed(2))));
  const zoomOut = () => setZoom((z) => Math.max(0.7, Number((z - 0.2).toFixed(2))));
  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // High-DPI Canvas 2D renderer for large-scale force-directed graph
  useEffect(() => {
    if (renderEngine !== 'canvas') return;
    const canvas = canvasRef.current;
    if (!canvas || graphNodes.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, rect.width || GRAPH_W);
    const cssH = Math.max(260, rect.height || GRAPH_H);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const styles = getComputedStyle(document.documentElement);
    const inkColor = styles.getPropertyValue('--ink').trim() || '#e4e4e7';
    const mutedColor = styles.getPropertyValue('--ink-3').trim() || '#71717a';
    const borderColor =
      styles.getPropertyValue('--border-strong').trim() || 'rgba(255,255,255,0.14)';
    const surfaceColor = styles.getPropertyValue('--surface-2').trim() || '#18181b';

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const { effScale, offsetX, offsetY } = computeCanvasTransform(cssW, cssH, zoom, pan);
    ctx.translate(offsetX, offsetY);
    ctx.scale(effScale, effScale);

    // Orbit guides
    ctx.save();
    ctx.strokeStyle = borderColor;
    ctx.globalAlpha = 0.45;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.ellipse(GRAPH_W / 2, GRAPH_H / 2, 158, 96, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(GRAPH_W / 2, GRAPH_H / 2, 292, 172, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Viewport bounds in graph space for frustum culling (adds 40px margin)
    const viewMinX = -offsetX / effScale - 40;
    const viewMaxX = (cssW - offsetX) / effScale + 40;
    const viewMinY = -offsetY / effScale - 40;
    const viewMaxY = (cssH - offsetY) / effScale + 40;

    // Batched Edge Rendering (4 batched stroke passes instead of N save/restore/stroke calls!)
    const dimAlpha = hoveredId ? 0.1 : 0.24;
    const edgeBuckets: Array<{
      strokeStyle: string;
      alpha: number;
      lineWidth: number;
      dashed: boolean;
      edges: Array<{ sx: number; sy: number; cx: number; cy: number; dx: number; dy: number }>;
    }> = [
      { strokeStyle: mutedColor, alpha: dimAlpha, lineWidth: 1, dashed: true, edges: [] },
      { strokeStyle: mutedColor, alpha: dimAlpha, lineWidth: 1, dashed: false, edges: [] },
      { strokeStyle: inkColor, alpha: 0.65, lineWidth: 1.5, dashed: true, edges: [] },
      { strokeStyle: '#c47d3b', alpha: 0.65, lineWidth: 1.5, dashed: false, edges: [] },
    ];

    for (let i = 0; i < filteredEdges.length; i += 1) {
      const edge = filteredEdges[i]!;
      const src = layout.get(edge.source);
      const dst = layout.get(edge.target);
      if (!src || !dst) continue;
      if (
        (src.x < viewMinX && dst.x < viewMinX) ||
        (src.x > viewMaxX && dst.x > viewMaxX) ||
        (src.y < viewMinY && dst.y < viewMinY) ||
        (src.y > viewMaxY && dst.y > viewMaxY)
      ) {
        continue;
      }
      const isLit =
        !activeFocusId || edge.source === activeFocusId || edge.target === activeFocusId;
      const { ctrlX, ctrlY } = computeEdgeControlPoint(src, dst, edge.kind);
      const bucketIdx = (isLit ? 2 : 0) + (edge.kind === 'wiki_link' ? 1 : 0);
      edgeBuckets[bucketIdx]!.edges.push({
        sx: src.x,
        sy: src.y,
        cx: ctrlX,
        cy: ctrlY,
        dx: dst.x,
        dy: dst.y,
      });
    }

    for (let b = 0; b < edgeBuckets.length; b += 1) {
      const bucket = edgeBuckets[b]!;
      if (bucket.edges.length === 0) continue;
      ctx.save();
      ctx.strokeStyle = bucket.strokeStyle;
      ctx.globalAlpha = bucket.alpha;
      ctx.lineWidth = bucket.lineWidth;
      if (bucket.dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < bucket.edges.length; i += 1) {
        const e = bucket.edges[i]!;
        ctx.moveTo(e.sx, e.sy);
        ctx.quadraticCurveTo(e.cx, e.cy, e.dx, e.dy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Nodes (with viewport frustum culling)
    for (const { node, x, y, radius } of layout.values()) {
      if (
        x + radius + 48 < viewMinX ||
        x - radius - 48 > viewMaxX ||
        y + radius + 36 < viewMinY ||
        y - radius - 36 > viewMaxY
      ) {
        continue;
      }
      const color = CANVAS_TONE_COLORS[nodeTone(node, retention)];
      const isSelected = selectedId === node.id;
      const isHovered = hoveredId === node.id;
      const isNeighbor = !activeFocusId || neighborhoodIds.has(node.id);
      const isSearchMatch = !searchHitIds || searchHitIds.has(node.id);
      const alpha =
        !isSearchMatch || (Boolean(hoveredId) && !isNeighbor && !isSelected)
          ? 0.22
          : !isNeighbor && !isSelected
            ? 0.55
            : 1;
      const power = powerToUnit(node.memory_power) ?? node.avg_recall ?? 0;

      ctx.save();
      ctx.globalAlpha = alpha;

      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 9, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha * 0.16;
        ctx.fill();
        ctx.globalAlpha = alpha;
      }

      const ringR = radius + 4;
      ctx.beginPath();
      ctx.arc(x, y, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (node.card_count > 0 && power > 0) {
        ctx.beginPath();
        ctx.arc(x, y, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.05, power));
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      ctx.beginPath();
      if (node.kind === 'folder') {
        const s = radius * 1.5;
        ctx.roundRect(x - s / 2, y - s / 2, s, s, 4);
      } else {
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
      ctx.fillStyle = surfaceColor;
      ctx.fill();
      ctx.strokeStyle = isSelected ? color : borderColor;
      ctx.lineWidth = isSelected ? 2 : 1.25;
      ctx.stroke();

      if (node.card_count > 0) {
        ctx.fillStyle = inkColor;
        ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(node.card_count), x, y + 0.5);
      }

      ctx.fillStyle = inkColor;
      ctx.font = `${isSelected || isHovered ? '600' : '400'} 11px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(truncate(node.title, isSelected || isHovered ? 20 : 12), x, y + radius + 9);
      ctx.restore();
    }

    ctx.restore();
  }, [
    renderEngine,
    graphNodes,
    filteredEdges,
    layout,
    zoom,
    pan,
    activeFocusId,
    hoveredId,
    selectedId,
    neighborhoodIds,
    searchHitIds,
    retention,
  ]);

  const hitTestCanvas = (clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return hitTestGraphLayout(layout, clientX, clientY, canvas.getBoundingClientRect(), zoom, pan);
  };

  if (!analytics) {
    return (
      <div className={`rem-shell${embedded ? ' is-embedded' : ''}`}>
        <div className="rem-loading-state">
          {loading ? '正在编织知识图谱双链拓扑与子树记忆强度…' : '暂无可展示的知识图谱数据。'}
        </div>
      </div>
    );
  }

  const viewBox = computeSvgViewBox(zoom, pan);
  const hasActiveTopicNode = Boolean(
    activeTopicId && graphNodes.some((node) => node.id === activeTopicId),
  );

  const renderGraphVisual = () => {
    if (graphNodes.length === 0) {
      return (
        <div className="obs-empty">
          尚无文档或原子笔记节点，导入文献或建立 [[双链]] 后这里将呈现知识拓扑场。
        </div>
      );
    }
    if (renderEngine === 'canvas' && !embedded) {
      return (
        <canvas
          ref={canvasRef}
          className="rem-graph-canvas"
          aria-label="High-DPI Canvas 知识拓扑力导向图（支持拖拽平移与点击聚焦）"
          onPointerDown={(e) => {
            dragRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
              moved: false,
            };
            (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (dragRef.current.active) {
              const dx = e.clientX - dragRef.current.startX;
              const dy = e.clientY - dragRef.current.startY;
              if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
              setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
            } else {
              const hit = hitTestCanvas(e.clientX, e.clientY);
              if (hit !== hoveredId) setHoveredId(hit);
            }
          }}
          onPointerUp={(e) => {
            if (!dragRef.current.moved) {
              const hit = hitTestCanvas(e.clientX, e.clientY);
              if (hit) setSelectedId(hit);
            }
            dragRef.current.active = false;
          }}
          onPointerLeave={() => {
            dragRef.current.active = false;
            setHoveredId(null);
          }}
        />
      );
    }
    return (
      <svg
        ref={svgRef}
        className="rem-graph-svg"
        viewBox={viewBox}
        role="img"
        aria-label="知识图谱与记忆掌握度拓扑（支持拖拽平移与缩放）"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          dragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            origX: pan.x,
            origY: pan.y,
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return;
          const dx = e.clientX - dragRef.current.startX;
          const dy = e.clientY - dragRef.current.startY;
          if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
          const rect = svgRef.current?.getBoundingClientRect();
          const scale = GRAPH_W / (rect?.width || GRAPH_W);
          setPan({
            x: dragRef.current.origX + dx * scale,
            y: dragRef.current.origY + dy * scale,
          });
        }}
        onPointerUp={() => {
          dragRef.current.active = false;
        }}
        onPointerLeave={() => {
          dragRef.current.active = false;
          setHoveredId(null);
        }}
      >
        <ellipse cx={GRAPH_W / 2} cy={GRAPH_H / 2} rx={158} ry={96} className="rem-orbit-guide" />
        <ellipse cx={GRAPH_W / 2} cy={GRAPH_H / 2} rx={292} ry={172} className="rem-orbit-guide" />

        {filteredEdges.map((edge, idx) => {
          const src = layout.get(edge.source);
          const dst = layout.get(edge.target);
          if (!src || !dst) return null;
          const isLit =
            !activeFocusId || edge.source === activeFocusId || edge.target === activeFocusId;
          const edgeState = isLit ? ' is-lit' : hoveredId ? ' is-dim' : ' is-soft';
          const { ctrlX, ctrlY } = computeEdgeControlPoint(src, dst, edge.kind);
          return (
            <path
              key={`${edge.kind}-${edge.source}-${edge.target}-${idx}`}
              d={`M ${src.x},${src.y} Q ${ctrlX},${ctrlY} ${dst.x},${dst.y}`}
              className={`rem-edge is-${edge.kind}${edgeState}`}
            />
          );
        })}

        {Array.from(layout.values()).map(({ node, x, y, radius }) => {
          const tone = nodeTone(node, retention);
          const isSelected = selectedId === node.id;
          const isHovered = hoveredId === node.id;
          const isNeighbor = !activeFocusId || neighborhoodIds.has(node.id);
          const isSearchMatch = !searchHitIds || searchHitIds.has(node.id);
          const isHardDim = !isSearchMatch || (Boolean(hoveredId) && !isNeighbor && !isSelected);
          const isSoftDim = !isHardDim && !isNeighbor && !isSelected;
          const power = powerToUnit(node.memory_power) ?? node.avg_recall ?? 0;
          const ringR = radius + 4.5;
          const ringC = 2 * Math.PI * ringR;
          const dashLen = node.card_count > 0 ? Math.max(2, power * ringC) : 0;

          return (
            <g
              key={node.id}
              className={`rem-node tone-${tone}${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hover' : ''}${isHardDim ? ' is-dim' : isSoftDim ? ' is-soft' : ''}`}
              transform={`translate(${x}, ${y})`}
              onMouseEnter={() => setHoveredId(node.id)}
              onClick={() => {
                if (!dragRef.current.moved) setSelectedId(node.id);
              }}
            >
              {(isSelected || isHovered) && (
                <circle r={radius + 10} className="rem-node-halo" />
              )}
              <circle r={ringR} className="rem-node-ring-track" />
              {dashLen > 0 && (
                <circle
                  r={ringR}
                  className="rem-node-ring-fill"
                  strokeDasharray={`${dashLen} ${ringC}`}
                  transform="rotate(-90)"
                />
              )}
              {node.kind === 'folder' ? (
                <rect
                  x={-radius * 0.78}
                  y={-radius * 0.78}
                  width={radius * 1.56}
                  height={radius * 1.56}
                  rx={4}
                  className="rem-node-core"
                />
              ) : (
                <circle r={radius} className="rem-node-core" />
              )}
              {node.kind === 'note' && <circle r={3.2} className="rem-node-note-dot" />}
              {node.card_count > 0 && (
                <text y={3.4} textAnchor="middle" className="rem-node-count mono">
                  {node.card_count}
                </text>
              )}
              <text y={radius + 17} textAnchor="middle" className="rem-node-label">
                {truncate(node.title, isSelected || isHovered ? 20 : 12)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  };

  const inspectorProps = {
    selectedNode,
    selectedTreeNode,
    selectedLinks,
    selectedCards,
    neighborhoodIds,
    retention,
    embedded,
    onSelectNode: setSelectedId,
    onReviewCard,
    onReviewBranch,
    onInspectCard,
    onOpenTopic,
    onOpenNote,
  };

  if (embedded) {
    return (
      <div className="rem-shell is-embedded">
        <TopologyEmbeddedToolbar
          embedView={embedView}
          onEmbedViewChange={setEmbedView}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          edgeFilter={edgeFilter}
          onEdgeFilterChange={setEdgeFilter}
          treeFilter={treeFilter}
          onTreeFilterChange={setTreeFilter}
          hasActiveTopicNode={hasActiveTopicNode}
          activeTopicId={activeTopicId}
          selectedId={selectedId}
          onSelectNode={setSelectedId}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onResetView={resetView}
          onExpandAll={expandAll}
          onCollapseAll={collapseAll}
        />

        {embedView === 'graph' ? (
          <div className="rem-embed-graph-stack">
            <section className="rem-graph-panel is-embedded" aria-label="知识图谱画布">
              <div className="rem-graph-stage is-embedded">{renderGraphVisual()}</div>
              <div className="rem-graph-legend is-embedded mono">
                <span><i className="rem-legend-dot is-jade" /> 稳态 ≥R*</span>
                <span><i className="rem-legend-dot is-ochre" /> 临界</span>
                <span><i className="rem-legend-dot is-danger" /> 跌破 R*</span>
                <span><i className="rem-legend-dot is-cobalt" /> 笔记/无卡</span>
              </div>
            </section>
            <TopologyNodeInspector {...inspectorProps} />
          </div>
        ) : (
          <TopologyTreeOutline
            visibleTree={visibleTree}
            collapsedIds={collapsedIds}
            selectedId={selectedId}
            retention={retention}
            embedded
            onToggleCollapse={toggleCollapse}
            onSelectNode={setSelectedId}
            onReviewBranch={onReviewBranch}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
          />
        )}
      </div>
    );
  }

  return (
    <div className="rem-shell">
      <section className="rem-summary-strip" aria-label="知识拓扑概览指标">
        <div className="rem-summary-cell">
          <span className="rem-summary-label">知识图谱节点</span>
          <strong className="rem-summary-val mono">{graphNodes.length}</strong>
          <span className="rem-summary-sub mono">
            文档与目录 {metrics.topicCount} · 原子笔记 {metrics.noteCount}
          </span>
        </div>
        <div className="rem-summary-cell">
          <span className="rem-summary-label">语义双链与层级</span>
          <strong className="rem-summary-val mono">
            {metrics.wikiCount}
            <span className="rem-summary-sep">/</span>
            {metrics.hierCount}
          </strong>
          <span className="rem-summary-sub mono">WikiLink 双链 / 大纲父子边</span>
        </div>
        <div className="rem-summary-cell">
          <span className="rem-summary-label">概念综合掌握度</span>
          <strong className="rem-summary-val mono is-jade">
            {pct0(powerToUnit(metrics.avgPower))}
          </strong>
          <span className="rem-summary-sub mono">子树综合记忆掌握度加权值</span>
        </div>
        <div className="rem-summary-cell">
          <span className="rem-summary-label">待加固知识分支</span>
          <strong
            className={`rem-summary-val mono${metrics.urgentBranches > 0 ? ' is-danger' : ''}`}
          >
            {metrics.urgentBranches}
          </strong>
          <span className="rem-summary-sub mono">存在跌破 R* 卡片的子树</span>
        </div>
      </section>

      <section className="rem-split" aria-label="双向链接知识图谱与节点检视">
        <div className="rem-graph-panel">
          <div className="rem-panel-head">
            <div className="rem-panel-title">
              <h2 className="serif">概念拓扑与记忆场</h2>
              <span className="mono rem-panel-meta">
                圆环弧长映射子树掌握度 · 悬停高亮直接关联邻域
              </span>
            </div>
            <TopologyGraphControls
              edgeFilter={edgeFilter}
              onEdgeFilterChange={setEdgeFilter}
              renderEngine={renderEngine}
              onRenderEngineChange={setRenderEngine}
              loading={loading}
              onZoomIn={zoomIn}
              onZoomOut={zoomOut}
              onResetView={resetView}
              onRefreshAll={onRefreshAll}
            />
          </div>

          <div className="rem-graph-stage">{renderGraphVisual()}</div>

          <div className="rem-graph-legend mono">
            <span><i className="rem-legend-dot is-jade" /> 稳态 ≥R*</span>
            <span><i className="rem-legend-dot is-ochre" /> 临界衰减</span>
            <span><i className="rem-legend-dot is-danger" /> 跌破 R*</span>
            <span><i className="rem-legend-dot is-cobalt" /> 笔记 / 未制卡</span>
            <span className="rem-legend-sep">实弧 [[双链]] · 虚线 大纲归属</span>
          </div>
        </div>

        <TopologyNodeInspector {...inspectorProps} />
      </section>

      <TopologyTreeOutline
        visibleTree={visibleTree}
        collapsedIds={collapsedIds}
        selectedId={selectedId}
        retention={retention}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        treeFilter={treeFilter}
        onTreeFilterChange={setTreeFilter}
        onExpandAll={expandAll}
        onCollapseAll={collapseAll}
        onToggleCollapse={toggleCollapse}
        onSelectNode={setSelectedId}
        onReviewBranch={onReviewBranch}
        onOpenTopic={onOpenTopic}
        onOpenNote={onOpenNote}
      />
    </div>
  );
}
