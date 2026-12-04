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

interface QuadCell {
  cx: number;
  cy: number;
  half: number;
  mass: number;
  comX: number;
  comY: number;
  avgR: number;
  bodyIdx: number; // >= 0 for single-body leaf, -1 for empty/internal/coincident bucket
  children: [QuadCell | null, QuadCell | null, QuadCell | null, QuadCell | null] | null;
}

const BH_THETA = 0.85;
const BH_MAX_DEPTH = 16;

function createQuadCell(cx: number, cy: number, half: number): QuadCell {
  return { cx, cy, half, mass: 0, comX: 0, comY: 0, avgR: 0, bodyIdx: -1, children: null };
}

function quadIndex(cell: QuadCell, px: number, py: number): 0 | 1 | 2 | 3 {
  const east = px >= cell.cx ? 1 : 0;
  const south = py >= cell.cy ? 2 : 0;
  return (east + south) as 0 | 1 | 2 | 3;
}

function insertQuadBody(
  cell: QuadCell,
  idx: number,
  px: number,
  py: number,
  pr: number,
  xs: Float64Array,
  ys: Float64Array,
  rs: Float64Array,
  depth: number,
): void {
  const prevMass = cell.mass;
  const nextMass = prevMass + 1;
  cell.comX = (cell.comX * prevMass + px) / nextMass;
  cell.comY = (cell.comY * prevMass + py) / nextMass;
  cell.avgR = (cell.avgR * prevMass + pr) / nextMass;
  cell.mass = nextMass;

  if (prevMass === 0) {
    cell.bodyIdx = idx;
    return;
  }

  if (depth >= BH_MAX_DEPTH || cell.half < 0.05) {
    cell.bodyIdx = -1;
    return;
  }

  if (!cell.children) {
    cell.children = [null, null, null, null];
    const oldIdx = cell.bodyIdx;
    cell.bodyIdx = -1;
    if (oldIdx >= 0) {
      const ox = xs[oldIdx]!;
      const oy = ys[oldIdx]!;
      const q = quadIndex(cell, ox, oy);
      const qHalf = cell.half * 0.5;
      const child = createQuadCell(
        cell.cx + (q & 1 ? qHalf : -qHalf),
        cell.cy + (q & 2 ? qHalf : -qHalf),
        qHalf,
      );
      cell.children[q] = child;
      insertQuadBody(child, oldIdx, ox, oy, rs[oldIdx]!, xs, ys, rs, depth + 1);
    }
  }

  const q = quadIndex(cell, px, py);
  let child = cell.children[q];
  if (!child) {
    const qHalf = cell.half * 0.5;
    child = createQuadCell(
      cell.cx + (q & 1 ? qHalf : -qHalf),
      cell.cy + (q & 2 ? qHalf : -qHalf),
      qHalf,
    );
    cell.children[q] = child;
  }
  insertQuadBody(child, idx, px, py, pr, xs, ys, rs, depth + 1);
}

function accumulateBarnesHutForce(
  cell: QuadCell,
  idx: number,
  px: number,
  py: number,
  pr: number,
  vx: Float64Array,
  vy: Float64Array,
): void {
  if (cell.mass === 0 || cell.bodyIdx === idx) return;

  let dx = cell.comX - px;
  let dy = cell.comY - py;
  const distSq = dx * dx + dy * dy + 0.01;
  const size = cell.half * 2;

  if (!cell.children || (size * size) / distSq < BH_THETA * BH_THETA) {
    const dist = Math.sqrt(distSq);
    if (dist < 0.001) {
      dx = 1;
      dy = 0.5;
    }
    const minGap = pr + cell.avgR + 118;
    const repulse = ((minGap * minGap * 0.65) / distSq) * cell.mass;
    vx[idx]! -= (dx / dist) * repulse;
    vy[idx]! -= (dy / dist) * repulse;
    return;
  }

  for (let q = 0; q < 4; q += 1) {
    const child = cell.children[q];
    if (child) accumulateBarnesHutForce(child, idx, px, py, pr, vx, vy);
  }
}

export function computeDeterministicLayout(
  nodes: KnowledgeGraphNode[],
  edges: KnowledgeGraphEdge[],
): Map<string, LayoutNode> {
  const result = new Map<string, LayoutNode>();
  const total = nodes.length;
  if (total === 0) return result;

  const centerX = GRAPH_W / 2;
  const centerY = GRAPH_H / 2;
  const sorted = nodes
    .slice()
    .sort(
      (a, b) => b.degree - a.degree || b.card_count - a.card_count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  const xs = new Float64Array(total);
  const ys = new Float64Array(total);
  const vx = new Float64Array(total);
  const vy = new Float64Array(total);
  const rs = new Float64Array(total);
  const idxById = new Map<string, number>();

  for (let idx = 0; idx < total; idx += 1) {
    const node = sorted[idx]!;
    idxById.set(node.id, idx);
    const radius = Math.min(
      20,
      9.5 + Math.sqrt(node.card_count) * 2.1 + Math.min(4, node.degree * 0.6),
    );
    rs[idx] = radius;
    if (total === 1) {
      xs[idx] = centerX;
      ys[idx] = centerY;
      continue;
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
    xs[idx] = centerX + Math.cos(angle) * orbitX;
    ys[idx] = centerY + Math.sin(angle) * orbitY;
  }

  // Flat typed edge index arrays eliminate Map.get per edge per iteration
  const edgeSrc: number[] = [];
  const edgeDst: number[] = [];
  const edgeIsHier: number[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i]!;
    if (edge.source === edge.target) continue;
    const s = idxById.get(edge.source);
    const d = idxById.get(edge.target);
    if (s === undefined || d === undefined) continue;
    edgeSrc.push(s);
    edgeDst.push(d);
    edgeIsHier.push(edge.kind === 'hierarchy' ? 1 : 0);
  }
  const edgeCount = edgeSrc.length;

  // Exact O(N^2) for tiny graphs (<= 48 nodes), Barnes-Hut Quadtree O(N log N) for larger graphs (~70x faster at 1500 nodes)
  const useBarnesHut = total > 48;
  const iterations = total > 800 ? 36 : total > 300 ? 48 : Math.min(72, Math.max(30, total * 4));

  for (let step = 0; step < iterations; step += 1) {
    const cool = 1 - step / (iterations + 6);

    if (!useBarnesHut) {
      for (let left = 0; left < total; left += 1) {
        const ax = xs[left]!;
        const ay = ys[left]!;
        const ar = rs[left]!;
        for (let right = left + 1; right < total; right += 1) {
          let dx = xs[right]! - ax;
          let dy = ys[right]! - ay;
          const distSq = dx * dx + dy * dy + 0.01;
          const dist = Math.sqrt(distSq);
          if (dist < 0.001) {
            dx = 1;
            dy = 0.5;
          }
          const minGap = ar + rs[right]! + 118;
          const repulse = (minGap * minGap * 0.65) / distSq;
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          vx[left]! -= fx;
          vy[left]! -= fy;
          vx[right]! += fx;
          vy[right]! += fy;
        }
      }
    } else {
      let minX = xs[0]!;
      let maxX = minX;
      let minY = ys[0]!;
      let maxY = minY;
      for (let i = 1; i < total; i += 1) {
        const x = xs[i]!;
        const y = ys[i]!;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const half = Math.max(maxX - minX, maxY - minY, 1) * 0.5 + 4;
      const root = createQuadCell((minX + maxX) * 0.5, (minY + maxY) * 0.5, half);
      for (let i = 0; i < total; i += 1) {
        insertQuadBody(root, i, xs[i]!, ys[i]!, rs[i]!, xs, ys, rs, 0);
      }
      for (let i = 0; i < total; i += 1) {
        accumulateBarnesHutForce(root, i, xs[i]!, ys[i]!, rs[i]!, vx, vy);
      }
    }

    for (let e = 0; e < edgeCount; e += 1) {
      const a = edgeSrc[e]!;
      const b = edgeDst[e]!;
      const dx = xs[b]! - xs[a]!;
      const dy = ys[b]! - ys[a]!;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const isHier = edgeIsHier[e] === 1;
      const ideal = isHier ? 176 : 228;
      const spring = (dist - ideal) * (isHier ? 0.03 : 0.02);
      const fx = (dx / dist) * spring;
      const fy = (dy / dist) * spring;
      vx[a]! += fx;
      vy[a]! += fy;
      vx[b]! -= fx;
      vy[b]! -= fy;
    }

    const maxStep = 18 * cool + 1.5;
    for (let i = 0; i < total; i += 1) {
      let nVx = (vx[i]! + (centerX - xs[i]!) * 0.005) * 0.72;
      let nVy = (vy[i]! + (centerY - ys[i]!) * 0.013) * 0.72;
      const speedSq = nVx * nVx + nVy * nVy;
      if (speedSq > maxStep * maxStep) {
        const scale = maxStep / Math.sqrt(speedSq);
        nVx *= scale;
        nVy *= scale;
      }
      vx[i] = nVx;
      vy[i] = nVy;
      const nx = xs[i]! + nVx;
      const ny = ys[i]! + nVy;
      xs[i] = nx < 68 ? 68 : nx > GRAPH_W - 68 ? GRAPH_W - 68 : nx;
      ys[i] = ny < 40 ? 40 : ny > GRAPH_H - 44 ? GRAPH_H - 44 : ny;
    }
  }

  for (let i = 0; i < total; i += 1) {
    const node = sorted[i]!;
    result.set(node.id, { node, x: xs[i]!, y: ys[i]!, radius: rs[i]! });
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
