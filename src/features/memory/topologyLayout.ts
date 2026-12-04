import type {
  Card,
  KnowledgeGraphEdge,
  KnowledgeGraphNode,
  RemNoteTreeNode,
} from '../../../shared/types.ts';

export type EdgeFilter = 'all' | 'wiki_link' | 'hierarchy';
export type TreeFilter = 'all' | 'with_cards' | 'urgent';
export type EmbeddedTopologyView = 'graph' | 'tree';
export type NodeTone = 'jade' | 'ochre' | 'danger' | 'cobalt';

export interface LayoutNode {
  node: KnowledgeGraphNode;
  x: number;
  y: number;
  radius: number;
}

export interface TreeBranch {
  item: RemNoteTreeNode;
  children: TreeBranch[];
}

export interface TopologyMetrics {
  wikiCount: number;
  hierCount: number;
  topicCount: number;
  noteCount: number;
  urgentBranches: number;
  avgPower: number | null;
}

export interface SelectedLinks {
  incoming: KnowledgeGraphNode[];
  outgoing: KnowledgeGraphNode[];
}

export interface GraphPan {
  x: number;
  y: number;
}

export const GRAPH_W = 760;
export const GRAPH_H = 440;

export function hashUnit(seed: string): number {
  let hash = 2166136261;
  for (let idx = 0; idx < seed.length; idx += 1) {
    hash ^= seed.charCodeAt(idx);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 10000) / 10000;
}

export function powerToUnit(power: number | null | undefined): number | null {
  if (power === null || power === undefined || !Number.isFinite(power)) return null;
  return Math.max(0, Math.min(1, power / 100));
}

export function nodeTone(node: KnowledgeGraphNode, retention: number): NodeTone {
  if (node.card_count === 0) return 'cobalt';
  const metric = node.avg_recall ?? powerToUnit(node.memory_power);
  if (metric === null) return 'cobalt';
  if (metric < retention - 0.08) return 'danger';
  if (metric < retention) return 'ochre';
  return 'jade';
}

export function kindLabel(kind: KnowledgeGraphNode['kind']): string {
  if (kind === 'folder') return '知识目录';
  if (kind === 'note') return '原子笔记';
  return '渐进文档';
}

export function computeDeterministicLayout(
  nodes: KnowledgeGraphNode[],
  edges: KnowledgeGraphEdge[],
): Map<string, LayoutNode> {
  const result = new Map<string, LayoutNode>();
  if (nodes.length === 0) return result;

  const centerX = GRAPH_W / 2;
  const centerY = GRAPH_H / 2;
  const sorted = nodes
    .slice()
    .sort(
      (a, b) => b.degree - a.degree || b.card_count - a.card_count || a.id.localeCompare(b.id),
    );

  const pos = new Map<
    string,
    { x: number; y: number; vx: number; vy: number; radius: number }
  >();
  const total = sorted.length;

  sorted.forEach((node, idx) => {
    const radius = Math.min(
      20,
      9.5 + Math.sqrt(node.card_count) * 2.1 + Math.min(4, node.degree * 0.6),
    );
    if (total === 1) {
      pos.set(node.id, { x: centerX, y: centerY, vx: 0, vy: 0, radius });
      return;
    }
    const ring =
      idx === 0 && node.degree >= 2
        ? 0
        : idx < Math.min(7, Math.ceil(total * 0.35))
          ? 1
          : 2;
    const angle = (idx / Math.max(1, total)) * Math.PI * 2 + hashUnit(node.id) * 0.45;
    const orbitX = ring === 0 ? 18 : ring === 1 ? 174 : 298;
    const orbitY = ring === 0 ? 12 : ring === 1 ? 102 : 170;
    pos.set(node.id, {
      x: centerX + Math.cos(angle) * orbitX,
      y: centerY + Math.sin(angle) * orbitY,
      vx: 0,
      vy: 0,
      radius,
    });
  });

  const ids = sorted.map((node) => node.id);
  const validEdges = edges.filter(
    (edge) => pos.has(edge.source) && pos.has(edge.target) && edge.source !== edge.target,
  );

  const iterations = Math.min(72, Math.max(30, total * 4));
  for (let step = 0; step < iterations; step += 1) {
    const cool = 1 - step / (iterations + 6);

    for (let left = 0; left < ids.length; left += 1) {
      const nodeA = pos.get(ids[left]!)!;
      for (let right = left + 1; right < ids.length; right += 1) {
        const nodeB = pos.get(ids[right]!)!;
        let dx = nodeB.x - nodeA.x;
        let dy = nodeB.y - nodeA.y;
        const distSq = dx * dx + dy * dy + 0.01;
        const dist = Math.sqrt(distSq);
        if (dist < 0.001) {
          dx = 1;
          dy = 0.5;
        }
        const minGap = nodeA.radius + nodeB.radius + 118;
        const repulse = (minGap * minGap * 0.65) / distSq;
        const forceX = (dx / dist) * repulse;
        const forceY = (dy / dist) * repulse;
        nodeA.vx -= forceX;
        nodeA.vy -= forceY;
        nodeB.vx += forceX;
        nodeB.vy += forceY;
      }
    }

    for (const edge of validEdges) {
      const nodeA = pos.get(edge.source)!;
      const nodeB = pos.get(edge.target)!;
      const dx = nodeB.x - nodeA.x;
      const dy = nodeB.y - nodeA.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const ideal = edge.kind === 'hierarchy' ? 176 : 228;
      const spring = (dist - ideal) * (edge.kind === 'hierarchy' ? 0.03 : 0.02);
      const forceX = (dx / dist) * spring;
      const forceY = (dy / dist) * spring;
      nodeA.vx += forceX;
      nodeA.vy += forceY;
      nodeB.vx -= forceX;
      nodeB.vy -= forceY;
    }

    for (const id of ids) {
      const item = pos.get(id)!;
      item.vx += (centerX - item.x) * 0.005;
      item.vy += (centerY - item.y) * 0.013;
      item.vx *= 0.72;
      item.vy *= 0.72;
      const maxStep = 18 * cool + 1.5;
      const speed = Math.hypot(item.vx, item.vy);
      if (speed > maxStep) {
        item.vx = (item.vx / speed) * maxStep;
        item.vy = (item.vy / speed) * maxStep;
      }
      item.x = Math.min(GRAPH_W - 68, Math.max(68, item.x + item.vx));
      item.y = Math.min(GRAPH_H - 44, Math.max(40, item.y + item.vy));
    }
  }

  for (const node of sorted) {
    const point = pos.get(node.id)!;
    result.set(node.id, { node, x: point.x, y: point.y, radius: point.radius });
  }
  return result;
}

export function buildTreeHierarchy(nodes: RemNoteTreeNode[]): TreeBranch[] {
  const byId = new Map<string, TreeBranch>();
  for (const item of nodes) {
    byId.set(item.id, { item, children: [] });
  }
  const roots: TreeBranch[] = [];
  for (const item of nodes) {
    const branch = byId.get(item.id)!;
    if (item.parent_id && byId.has(item.parent_id)) {
      byId.get(item.parent_id)!.children.push(branch);
    } else {
      roots.push(branch);
    }
  }
  const sortBranches = (list: TreeBranch[]) => {
    list.sort(
      (a, b) =>
        b.item.urgent_cards - a.item.urgent_cards ||
        b.item.total_cards - a.item.total_cards ||
        b.item.priority - a.item.priority ||
        a.item.title.localeCompare(b.item.title, 'zh-CN'),
    );
    for (const child of list) sortBranches(child.children);
  };
  sortBranches(roots);
  return roots;
}

export function filterTree(
  branches: TreeBranch[],
  filter: TreeFilter,
  query: string,
): TreeBranch[] {
  const needle = query.trim().toLowerCase();
  const walk = (list: TreeBranch[]): TreeBranch[] => {
    const out: TreeBranch[] = [];
    for (const branch of list) {
      const kids = walk(branch.children);
      const matchesFilter =
        filter === 'all' ||
        (filter === 'with_cards' && branch.item.total_cards > 0) ||
        (filter === 'urgent' && branch.item.urgent_cards > 0);
      const matchesQuery = !needle || branch.item.title.toLowerCase().includes(needle);
      if ((matchesFilter && matchesQuery) || kids.length > 0) {
        out.push({ item: branch.item, children: kids });
      }
    }
    return out;
  };
  return walk(branches);
}

export function collectCollapsibleIds(branches: TreeBranch[]): Set<string> {
  const next = new Set<string>();
  const collect = (list: TreeBranch[]) => {
    for (const branch of list) {
      if (branch.children.length > 0) {
        next.add(branch.item.id);
        collect(branch.children);
      }
    }
  };
  collect(branches);
  return next;
}

export function pickDefaultSelectedNodeId(
  graphNodes: KnowledgeGraphNode[],
  activeTopicId: string | null,
): string | null {
  if (graphNodes.length === 0) return null;
  if (activeTopicId && graphNodes.some((node) => node.id === activeTopicId)) {
    return activeTopicId;
  }
  const best = graphNodes
    .slice()
    .sort((a, b) => b.card_count - a.card_count || b.degree - a.degree)[0];
  return best?.id ?? null;
}

export function computeNeighborhoodIds(
  activeFocusId: string | null,
  filteredEdges: KnowledgeGraphEdge[],
): Set<string> {
  const set = new Set<string>();
  if (!activeFocusId) return set;
  set.add(activeFocusId);
  for (const edge of filteredEdges) {
    if (edge.source === activeFocusId) set.add(edge.target);
    if (edge.target === activeFocusId) set.add(edge.source);
  }
  return set;
}

export function computeSearchHitIds(
  graphNodes: KnowledgeGraphNode[],
  searchQuery: string,
): Set<string> | null {
  const needle = searchQuery.trim().toLowerCase();
  if (!needle) return null;
  const hits = new Set<string>();
  for (const node of graphNodes) {
    if (node.title.toLowerCase().includes(needle)) hits.add(node.id);
  }
  return hits;
}

export function computeSelectedLinks(
  graphNodes: KnowledgeGraphNode[],
  graphEdges: KnowledgeGraphEdge[],
  selectedId: string | null,
): SelectedLinks {
  if (!selectedId) {
    return { incoming: [], outgoing: [] };
  }
  const nodeMap = new Map(graphNodes.map((node) => [node.id, node]));
  const incoming: KnowledgeGraphNode[] = [];
  const outgoing: KnowledgeGraphNode[] = [];
  const inSeen = new Set<string>();
  const outSeen = new Set<string>();
  for (const edge of graphEdges) {
    if (edge.target === selectedId && !inSeen.has(edge.source)) {
      const src = nodeMap.get(edge.source);
      if (src) {
        inSeen.add(src.id);
        incoming.push(src);
      }
    }
    if (edge.source === selectedId && !outSeen.has(edge.target)) {
      const dst = nodeMap.get(edge.target);
      if (dst) {
        outSeen.add(dst.id);
        outgoing.push(dst);
      }
    }
  }
  return { incoming, outgoing };
}

export function computeSelectedCards(
  cards: Card[],
  selectedNode: KnowledgeGraphNode | null,
): Card[] {
  if (!selectedNode) return [];
  return cards
    .filter((card) =>
      selectedNode.kind === 'note'
        ? card.note_id === selectedNode.id
        : card.topic_id === selectedNode.id,
    )
    .sort(
      (a, b) =>
        (a.rwkv_recall ?? a.fsrs_retrievability ?? 1) -
        (b.rwkv_recall ?? b.fsrs_retrievability ?? 1),
    )
    .slice(0, 5);
}

export function computeTopologyMetrics(
  graphNodes: KnowledgeGraphNode[],
  graphEdges: KnowledgeGraphEdge[],
  treeNodes: RemNoteTreeNode[],
): TopologyMetrics {
  const wikiCount = graphEdges.filter((edge) => edge.kind === 'wiki_link').length;
  const hierCount = graphEdges.filter((edge) => edge.kind === 'hierarchy').length;
  const topicCount = graphNodes.filter((node) => node.kind !== 'note').length;
  const noteCount = graphNodes.filter((node) => node.kind === 'note').length;
  const urgentBranches = treeNodes.filter((node) => node.urgent_cards > 0).length;
  const powerSamples = treeNodes.filter(
    (node) => node.memory_power !== null && node.own_cards > 0,
  );
  const avgPower =
    powerSamples.length > 0
      ? powerSamples.reduce((acc, node) => acc + (node.memory_power ?? 0) * node.own_cards, 0) /
        Math.max(
          1,
          powerSamples.reduce((acc, node) => acc + node.own_cards, 0),
        )
      : null;
  return { wikiCount, hierCount, topicCount, noteCount, urgentBranches, avgPower };
}

export function computeCanvasTransform(
  cssW: number,
  cssH: number,
  zoom: number,
  pan: GraphPan,
) {
  const baseScale = Math.min(cssW / GRAPH_W, cssH / GRAPH_H);
  const effScale = baseScale * zoom;
  const offsetX = cssW / 2 + pan.x - (GRAPH_W / 2) * effScale;
  const offsetY = cssH / 2 + pan.y - (GRAPH_H / 2) * effScale;
  return { effScale, offsetX, offsetY };
}

export function hitTestGraphLayout(
  layout: Map<string, LayoutNode>,
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  zoom: number,
  pan: GraphPan,
): string | null {
  const cssW = rect.width || GRAPH_W;
  const cssH = rect.height || GRAPH_H;
  const { effScale, offsetX, offsetY } = computeCanvasTransform(cssW, cssH, zoom, pan);
  const gx = (clientX - rect.left - offsetX) / effScale;
  const gy = (clientY - rect.top - offsetY) / effScale;

  let hit: string | null = null;
  let bestDist = Infinity;
  for (const { node, x, y, radius } of layout.values()) {
    const d = Math.hypot(gx - x, gy - y);
    if (d <= radius + 8 && d < bestDist) {
      bestDist = d;
      hit = node.id;
    }
  }
  return hit;
}

export function computeSvgViewBox(zoom: number, pan: GraphPan): string {
  const vbW = GRAPH_W / zoom;
  const vbH = GRAPH_H / zoom;
  const vbX = (GRAPH_W - vbW) / 2 - pan.x / zoom;
  const vbY = (GRAPH_H - vbH) / 2 - pan.y / zoom;
  return `${vbX} ${vbY} ${vbW} ${vbH}`;
}

export function computeEdgeControlPoint(
  src: { x: number; y: number },
  dst: { x: number; y: number },
  kind: KnowledgeGraphEdge['kind'],
): { ctrlX: number; ctrlY: number } {
  const midX = (src.x + dst.x) / 2;
  const midY = (src.y + dst.y) / 2;
  const bend = kind === 'wiki_link' ? 0.14 : 0.04;
  return {
    ctrlX: midX - (dst.y - src.y) * bend,
    ctrlY: midY + (dst.x - src.x) * bend,
  };
}
