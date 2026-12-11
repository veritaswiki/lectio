import { parseBlockRefs } from './blockRefs.ts';
import { extractWikiLinks } from './parser.ts';
import type {
  AtomicNote,
  Card,
  OutlinerNode,
  Topic,
  WhiteboardItem,
  WhiteboardSummary,
} from './types.ts';

export type KnowledgeGraphNodeKind = 'topic' | 'note' | 'tag' | 'whiteboard';
export type KnowledgeGraphEdgeKind = 'wiki' | 'block_ref' | 'tag' | 'whiteboard';
export type GraphHeatTone = 'high' | 'mid' | 'low' | 'none';

export interface KnowledgeGraphNode {
  id: string;
  entityId: string;
  kind: KnowledgeGraphNodeKind;
  label: string;
  degree: number;
  mastery: number | null;
  cardCount: number;
  dueCount: number;
  heatTone: GraphHeatTone;
  x: number;
  y: number;
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: KnowledgeGraphEdgeKind;
}

export interface KnowledgeGraphData {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  stats: {
    topicCount: number;
    noteCount: number;
    tagCount: number;
    whiteboardCount: number;
    edgeCount: number;
  };
}

export interface KnowledgeGraphInput {
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  outlinerBlocks?: readonly OutlinerNode[];
  whiteboards?: readonly WhiteboardSummary[];
  whiteboardItems?: readonly WhiteboardItem[];
  filterQuery?: string;
  kindFilter?: KnowledgeGraphNodeKind | 'all';
  nowMs?: number;
}

const HASH_TAG_RE = /(?:^|[\s(（[【])#([a-zA-Z0-9_\u4e00-\u9fa5/-]{1,40})/g;
const TAG_HAS_ALNUM_RE = /[\p{L}\p{N}]/u;
const GOLDEN_ANGLE = 2.399963229728653;

const TAG_TRIM_EDGE_RE = /[\s,，;；]/;

function cleanSingleTag(raw: string): string | null {
  const stripped = raw.trim().replace(/^#+/, '');
  let start = 0;
  let end = stripped.length;
  while (start < end && TAG_TRIM_EDGE_RE.test(stripped[start]!)) start += 1;
  while (end > start && TAG_TRIM_EDGE_RE.test(stripped[end - 1]!)) end -= 1;
  const cleaned = stripped.slice(start, end);
  return cleaned && TAG_HAS_ALNUM_RE.test(cleaned) ? cleaned : null;
}

export function parseTagList(raw: unknown): string[] {
  const seen = new Map<string, string>();
  const visited = new WeakSet<object>();
  const add = (candidate: string) => {
    if (seen.size >= 256) return;
    const clean = cleanSingleTag(candidate);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) seen.set(key, clean);
  };
  const visit = (val: unknown, depth: number) => {
    if (val === null || val === undefined || depth > 8 || seen.size >= 256) return;
    if (Array.isArray(val)) {
      if (visited.has(val)) return;
      visited.add(val);
      for (const item of val) visit(item, depth + 1);
      return;
    }
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          visit(parsed, depth + 1);
          return;
        }
      } catch {}
    }
    for (const part of trimmed.split(/[,，;；\s]+/)) add(part);
  };
  visit(raw, 0);
  return Array.from(seen.values());
}

export function extractHashTagsFromText(text: string): string[] {
  const out = new Set<string>();
  HASH_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null = HASH_TAG_RE.exec(text);
  while (m !== null) {
    const tag = m[1] ? cleanSingleTag(m[1]) : null;
    if (tag) out.add(tag);
    m = HASH_TAG_RE.exec(text);
  }
  return Array.from(out);
}

function classifyHeatTone(mastery: number | null): GraphHeatTone {
  if (mastery === null) return 'none';
  if (mastery >= 0.84) return 'high';
  if (mastery >= 0.62) return 'mid';
  return 'low';
}

function aggregateCardMastery(
  cards: readonly Card[],
  nowMs: number,
): Map<string, { sum: number; count: number; due: number }> {
  const map = new Map<string, { sum: number; count: number; due: number }>();
  const record = (key: string, recall: number, isDue: boolean) => {
    const prev = map.get(key) ?? { sum: 0, count: 0, due: 0 };
    prev.sum += recall;
    prev.count += 1;
    if (isDue) prev.due += 1;
    map.set(key, prev);
  };
  for (const c of cards) {
    const rawRecall =
      typeof c.rwkv_recall === 'number' && Number.isFinite(c.rwkv_recall)
        ? c.rwkv_recall
        : typeof c.fsrs_retrievability === 'number' && Number.isFinite(c.fsrs_retrievability)
          ? c.fsrs_retrievability
          : c.reps > 0
            ? 0.78
            : 0.45;
    const recall = Math.max(0, Math.min(1, rawRecall));
    const isDue = c.due_at > 0 && c.due_at <= nowMs;
    if (c.topic_id) record(`topic:${c.topic_id}`, recall, isDue);
    if (c.note_id) record(`note:${c.note_id}`, recall, isDue);
  }
  return map;
}

function isHubNode(nd: KnowledgeGraphNode): boolean {
  return nd.degree >= 2 || nd.kind === 'topic' || nd.kind === 'note';
}

function separatePairwise(
  nodes: KnowledgeGraphNode[],
  hard: boolean,
): void {
  const n = nodes.length;
  for (let i = 0; i < n; i++) {
    const a = nodes[i]!;
    const aHub = isHubNode(a);
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j]!;
      const bHub = isHubNode(b);
      const minDist = hard
        ? (aHub && bHub ? 112 : 68)
        : (aHub && bHub ? 175 : aHub || bHub ? 145 : 115);
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const dist = hard ? Math.sqrt(dx * dx + dy * dy) : Math.sqrt(dx * dx + dy * dy + 4);
      if (dist >= minDist) continue;
      if (hard ? dist < 0.01 : Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
        const ang = hard ? ((i + 1) * 1.618 + j) % (Math.PI * 2) : ((i * 31 + j * 17) % 360) * (Math.PI / 180);
        dx = Math.cos(ang);
        dy = Math.sin(ang);
      }
      const scale = hard
        ? ((minDist - dist) * 0.52) / (Math.sqrt(dx * dx + dy * dy) || 1)
        : ((minDist - dist) / dist) * 0.24;
      a.x -= dx * scale;
      a.y -= dy * scale;
      b.x += dx * scale;
      b.y += dy * scale;
    }
  }
}

export function computeGraphLayout(
  nodes: KnowledgeGraphNode[],
  edges: readonly KnowledgeGraphEdge[],
): void {
  const n = nodes.length;
  if (n === 0) return;
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  sorted.forEach((node, idx) => {
    if (idx === 0 && n > 1) {
      node.x = 0;
      node.y = 0;
      return;
    }
    const ring = Math.floor(Math.sqrt(idx)) + 1;
    const angle = idx * GOLDEN_ANGLE;
    const radius = (ring + 0.3) * 118.8;
    node.x = Math.round(Math.cos(angle) * radius * 10) / 10;
    node.y = Math.round(Math.sin(angle) * radius * 10) / 10;
  });

  if (n > 160) return;
  const byId = new Map(sorted.map((nd) => [nd.id, nd]));
  const sortedEdges = [...edges].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const iterations = Math.min(44, Math.max(16, Math.floor(900 / Math.max(1, n))));
  for (let iter = 0; iter < iterations; iter++) {
    separatePairwise(sorted, false);
    for (const e of sortedEdges) {
      const s = byId.get(e.source);
      const t = byId.get(e.target);
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const targetLen = s.degree >= 2 && t.degree >= 2 ? 185 : 145;
      const pull = ((dist - targetLen) / dist) * 0.03;
      s.x += dx * pull;
      s.y += dy * pull;
      t.x -= dx * pull;
      t.y -= dy * pull;
    }
  }
  for (let pass = 0; pass < 8; pass++) separatePairwise(sorted, true);
}

export function buildKnowledgeGraph(input: KnowledgeGraphInput): KnowledgeGraphData {
  const nowMs = input.nowMs ?? Date.now();
  const masteryMap = aggregateCardMastery(input.cards, nowMs);
  const nodeMap = new Map<string, KnowledgeGraphNode>();
  const titleToNodeId = new Map<string, string>();
  const blockToDocNodeId = new Map<string, string>();
  const edgeMap = new Map<string, KnowledgeGraphEdge>();

  const ensureNode = (
    id: string,
    entityId: string,
    kind: KnowledgeGraphNodeKind,
    label: string,
  ): KnowledgeGraphNode => {
    const existing = nodeMap.get(id);
    if (existing) return existing;
    const m = masteryMap.get(id);
    const mastery = m && m.count > 0 ? Math.max(0, Math.min(1, m.sum / m.count)) : null;
    const node: KnowledgeGraphNode = {
      id,
      entityId,
      kind,
      label: label.trim() || entityId,
      degree: 0,
      mastery,
      cardCount: m?.count ?? 0,
      dueCount: m?.due ?? 0,
      heatTone: classifyHeatTone(mastery),
      x: 0,
      y: 0,
    };
    nodeMap.set(id, node);
    return node;
  };

  const addEdge = (source: string, target: string, kind: KnowledgeGraphEdgeKind) => {
    if (source === target || !nodeMap.has(source) || !nodeMap.has(target)) return;
    const edgeId = `${kind}:${source}->${target}`;
    if (!edgeMap.has(edgeId)) edgeMap.set(edgeId, { id: edgeId, source, target, kind });
  };

  const linkTag = (sourceNodeId: string, tag: string) => {
    const tagNodeId = `tag:${tag.toLowerCase()}`;
    ensureNode(tagNodeId, tag, 'tag', `#${tag}`);
    addEdge(sourceNodeId, tagNodeId, 'tag');
  };

  for (const t of input.topics) {
    if (t.is_folder) continue;
    const nid = `topic:${t.id}`;
    ensureNode(nid, t.id, 'topic', t.title);
    titleToNodeId.set(t.title.trim().toLowerCase(), nid);
  }
  for (const n of input.notes) {
    const nid = `note:${n.id}`;
    ensureNode(nid, n.id, 'note', n.title);
    titleToNodeId.set(n.title.trim().toLowerCase(), nid);
  }
  for (const b of input.outlinerBlocks ?? []) {
    const docNodeId = nodeMap.has(`note:${b.doc_id}`)
      ? `note:${b.doc_id}`
      : nodeMap.has(`topic:${b.doc_id}`)
        ? `topic:${b.doc_id}`
        : null;
    if (docNodeId) blockToDocNodeId.set(b.id, docNodeId);
  }

  const scanTextConnections = (sourceNodeId: string, text: string) => {
    for (const targetTitle of extractWikiLinks(text)) {
      const targetNodeId = titleToNodeId.get(targetTitle.trim().toLowerCase());
      if (targetNodeId) addEdge(sourceNodeId, targetNodeId, 'wiki');
    }
    for (const ref of parseBlockRefs(text)) {
      const targetDocNode = blockToDocNodeId.get(ref.targetId);
      if (targetDocNode) addEdge(sourceNodeId, targetDocNode, 'block_ref');
    }
    for (const tag of extractHashTagsFromText(text)) linkTag(sourceNodeId, tag);
  };

  for (const t of input.topics) {
    if (!t.is_folder && t.body) scanTextConnections(`topic:${t.id}`, t.body);
  }
  for (const n of input.notes) {
    const nid = `note:${n.id}`;
    for (const clean of parseTagList(n.tags)) linkTag(nid, clean);
    if (n.body) scanTextConnections(nid, n.body);
  }
  for (const blk of input.outlinerBlocks ?? []) {
    const srcNodeId = blockToDocNodeId.get(blk.id);
    if (srcNodeId && blk.text) scanTextConnections(srcNodeId, blk.text);
  }
  for (const wb of input.whiteboards ?? []) {
    ensureNode(`whiteboard:${wb.id}`, wb.id, 'whiteboard', wb.title);
  }
  for (const item of input.whiteboardItems ?? []) {
    const wbNodeId = `whiteboard:${item.board_id}`;
    if (!nodeMap.has(wbNodeId)) continue;
    if (item.ref_id) {
      const refNodeId =
        item.kind === 'topic' ? `topic:${item.ref_id}`
          : item.kind === 'card' ? `note:${item.ref_id}`
            : item.kind === 'subboard' ? `whiteboard:${item.ref_id}` : null;
      if (refNodeId && nodeMap.has(refNodeId)) addEdge(wbNodeId, refNodeId, 'whiteboard');
    }
    if (item.content) scanTextConnections(wbNodeId, item.content);
  }

  let nodes = Array.from(nodeMap.values());
  let edges = Array.from(edgeMap.values());

  const kindFilter = input.kindFilter ?? 'all';
  if (kindFilter !== 'all') {
    const keptIds = new Set(nodes.filter((nd) => nd.kind === kindFilter).map((nd) => nd.id));
    nodes = nodes.filter((nd) => keptIds.has(nd.id));
    edges = edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target));
  }

  const q = (input.filterQuery ?? '').trim().toLowerCase();
  if (q.length > 0) {
    const direct = new Set(
      nodes
        .filter((nd) => nd.label.toLowerCase().includes(q) || nd.entityId.toLowerCase().includes(q))
        .map((nd) => nd.id),
    );
    const expanded = new Set(direct);
    for (const e of edges) {
      if (direct.has(e.source)) expanded.add(e.target);
      if (direct.has(e.target)) expanded.add(e.source);
    }
    nodes = nodes.filter((nd) => expanded.has(nd.id));
    edges = edges.filter((e) => expanded.has(e.source) && expanded.has(e.target));
  }

  const degreeMap = new Map<string, number>();
  for (const e of edges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
    degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
  }
  const stats = { topicCount: 0, noteCount: 0, tagCount: 0, whiteboardCount: 0, edgeCount: edges.length };
  for (const nd of nodes) {
    nd.degree = degreeMap.get(nd.id) ?? 0;
    if (nd.kind === 'topic') stats.topicCount += 1;
    else if (nd.kind === 'note') stats.noteCount += 1;
    else if (nd.kind === 'tag') stats.tagCount += 1;
    else stats.whiteboardCount += 1;
  }

  computeGraphLayout(nodes, edges);
  return { nodes, edges, stats };
}
