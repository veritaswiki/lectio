/**
 * Lectio Knowledge Graph Builder & Deterministic Layout (Wave H5–H6 / R4)
 *
 * Pure zero-dependency module shared by Canvas2D KnowledgeGraphModal and unit tests.
 * Builds a unified graph across Topics, AtomicNotes, [[links]], ((block_refs)), #tags,
 * and Whiteboards, annotated with FSRS mastery heat tones.
 */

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

export function extractHashTagsFromText(text: string): string[] {
  const out = new Set<string>();
  HASH_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null = HASH_TAG_RE.exec(text);
  while (m !== null) {
    const tag = m[1]?.trim();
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
    const recall =
      typeof c.rwkv_recall === 'number' && Number.isFinite(c.rwkv_recall)
        ? c.rwkv_recall
        : typeof c.fsrs_retrievability === 'number' && Number.isFinite(c.fsrs_retrievability)
          ? c.fsrs_retrievability
          : c.reps > 0
            ? 0.78
            : 0.45;
    const isDue = c.due_at > 0 && c.due_at <= nowMs;
    if (c.topic_id) record(`topic:${c.topic_id}`, recall, isDue);
    if (c.note_id) record(`note:${c.note_id}`, recall, isDue);
  }
  return map;
}

export function computeGraphLayout(
  nodes: KnowledgeGraphNode[],
  edges: readonly KnowledgeGraphEdge[],
): void {
  const n = nodes.length;
  if (n === 0) return;
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
  const ringStep = 135;
  sorted.forEach((node, idx) => {
    if (idx === 0 && n > 1) {
      node.x = 0;
      node.y = 0;
      return;
    }
    const ring = Math.floor(Math.sqrt(idx)) + 1;
    const angle = idx * 2.399963229728653; // Golden angle spiral
    const radius = ring * ringStep * 0.68;
    node.x = Math.round(Math.cos(angle) * radius * 10) / 10;
    node.y = Math.round(Math.sin(angle) * radius * 10) / 10;
  });

  if (n > 160) return;
  const byId = new Map(nodes.map((nd) => [nd.id, nd]));
  const iterations = Math.min(28, Math.max(8, Math.floor(600 / Math.max(1, n))));
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      const a = nodes[i]!;
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy + 16;
        const dist = Math.sqrt(distSq);
        if (dist < 160) {
          const push = ((160 - dist) / dist) * 0.14;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
      }
    }
    for (const e of edges) {
      const s = byId.get(e.source);
      const t = byId.get(e.target);
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = ((dist - 125) / dist) * 0.04;
      s.x += dx * pull;
      s.y += dy * pull;
      t.x -= dx * pull;
      t.y -= dy * pull;
    }
  }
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
    if (edgeMap.has(edgeId)) return;
    edgeMap.set(edgeId, { id: edgeId, source, target, kind });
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
    for (const tag of extractHashTagsFromText(text)) {
      const tagKey = tag.toLowerCase();
      const tagNodeId = `tag:${tagKey}`;
      ensureNode(tagNodeId, tag, 'tag', `#${tag}`);
      addEdge(sourceNodeId, tagNodeId, 'tag');
    }
  };

  for (const t of input.topics) {
    if (t.is_folder) continue;
    if (t.body) scanTextConnections(`topic:${t.id}`, t.body);
  }

  for (const n of input.notes) {
    const nid = `note:${n.id}`;
    for (const tag of n.tags) {
      const clean = tag.trim().replace(/^#/, '');
      if (!clean) continue;
      const tagNodeId = `tag:${clean.toLowerCase()}`;
      ensureNode(tagNodeId, clean, 'tag', `#${clean}`);
      addEdge(nid, tagNodeId, 'tag');
    }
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
        item.kind === 'topic'
          ? `topic:${item.ref_id}`
          : item.kind === 'card'
            ? `note:${item.ref_id}`
            : item.kind === 'subboard'
              ? `whiteboard:${item.ref_id}`
              : null;
      if (refNodeId && nodeMap.has(refNodeId)) {
        addEdge(wbNodeId, refNodeId, 'whiteboard');
      }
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
  for (const nd of nodes) nd.degree = degreeMap.get(nd.id) ?? 0;

  computeGraphLayout(nodes, edges);

  return {
    nodes,
    edges,
    stats: {
      topicCount: nodes.filter((nd) => nd.kind === 'topic').length,
      noteCount: nodes.filter((nd) => nd.kind === 'note').length,
      tagCount: nodes.filter((nd) => nd.kind === 'tag').length,
      whiteboardCount: nodes.filter((nd) => nd.kind === 'whiteboard').length,
      edgeCount: edges.length,
    },
  };
}
