import { clampNumber } from '../../shared/constants.ts';
import type {
  Card,
  CardKind,
  KnowledgeGraphEdge,
  KnowledgeGraphNode,
  RemNoteTreeNode,
  Sm19QueueItem,
} from '../../shared/types.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import type { StoreContext } from '../db/context.ts';
import { getAllOutlinksMap } from '../db/wikiLinks.ts';
import { buildLinkIndex } from './linksAndSearch.ts';
import {
  classifyCardMaturity,
  computeMemoryPower,
  roundFixed,
} from './memoryAnalyticsMath.ts';
import { listNotes } from './notesService.ts';
import { listTopics } from './topicsService.ts';

const MAX_SM19_QUEUE_ITEMS = 250;
const MAX_REMNOTE_TREE_NODES = 1200;
const MAX_KNOWLEDGE_GRAPH_NODES = 800;
const LOG1P_30 = Math.log1p(30);

interface SubtreeRollup {
  totalCards: number;
  activeCards: number;
  seenCards: number;
  unseenCards: number;
  urgentCards: number;
  matureCards: number;
  extractCount: number;
  recallSum: number;
  stabilitySum: number;
  scoreSum: number;
  kinds: Record<CardKind, number>;
}

export interface MemoryTopologyAnalytics {
  sm19Queue: Sm19QueueItem[];
  remnoteTree: RemNoteTreeNode[];
  knowledgeGraph: {
    nodes: KnowledgeGraphNode[];
    edges: KnowledgeGraphEdge[];
  };
}

/**
 * SuperMemo 19 Priority Queue + RemNote Concept Tree + Bidirectional Knowledge Graph.
 * Loads lightweight topic metadata (`includeBodies: false`) + indexed `wiki_links` table
 * with zero body scans, O(N) memoized bottom-up subtree rollups, and mega-vault wire caps.
 */
export function buildMemoryTopologyAnalytics(input: {
  ctx: StoreContext;
  allCards: readonly Card[];
  scheduledDaysMap: ReadonlyMap<string, number>;
  getRecall: (card: Card) => number | null;
  now: number;
  targetRetention: number;
}): MemoryTopologyAnalytics {
  const { ctx, allCards, scheduledDaysMap, getRecall, now, targetRetention } = input;

  const linkIndex = buildLinkIndex(ctx);
  const topics = listTopics(ctx, linkIndex, { includeBodies: false });
  const notes = listNotes(ctx, linkIndex);
  const rawOutlinks = getAllOutlinksMap(ctx.db);

  // Resolve target_norm -> target id (notes take precedence over topics, matching buildLinkIndex)
  const targetIdByNorm = new Map<string, string>();
  for (const t of topics) {
    const norm = normalizeWikiTitle(t.title);
    if (norm && !targetIdByNorm.has(norm)) targetIdByNorm.set(norm, t.id);
  }
  for (const n of notes) {
    const norm = normalizeWikiTitle(n.title);
    if (norm) targetIdByNorm.set(norm, n.id);
  }

  const cardsByTopic = new Map<string, Card[]>();
  const cardsByNote = new Map<string, Card[]>();
  for (const card of allCards) {
    if (card.topic_id) {
      const list = cardsByTopic.get(card.topic_id) ?? [];
      list.push(card);
      cardsByTopic.set(card.topic_id, list);
    }
    if (card.note_id) {
      const list = cardsByNote.get(card.note_id) ?? [];
      list.push(card);
      cardsByNote.set(card.note_id, list);
    }
  }

  const sm19Queue: Sm19QueueItem[] = topics
    .filter((topic) => !topic.is_folder && topic.status !== 'archived')
    .map((topic) => {
      const topicCards = cardsByTopic.get(topic.id) ?? [];
      const power = computeMemoryPower(topicCards, getRecall);
      return {
        id: topic.id,
        parent_id: topic.parent_id,
        title: topic.title,
        priority: topic.priority,
        a_factor: topic.a_factor,
        interval_days: topic.interval_days,
        due_at: topic.due_at,
        is_due: topic.status === 'open' && topic.due_at <= now,
        review_count: topic.review_count,
        dwell_ms: topic.dwell_ms,
        extract_count: topic.extract_count,
        card_count: topicCards.length,
        avg_recall: power.avgRecall,
      };
    })
    .sort((a, b) => {
      if (a.is_due !== b.is_due) return a.is_due ? -1 : 1;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.due_at - b.due_at;
    })
    .slice(0, MAX_SM19_QUEUE_ITEMS);

  // Build topic descendant map & O(N) memoized bottom-up subtree rollups
  const childTopicMap = new Map<string, string[]>();
  const topicById = new Map<string, (typeof topics)[number]>();
  for (const topic of topics) {
    topicById.set(topic.id, topic);
    if (topic.parent_id) {
      const children = childTopicMap.get(topic.parent_id) ?? [];
      children.push(topic.id);
      childTopicMap.set(topic.parent_id, children);
    }
  }

  const rollupCache = new Map<string, SubtreeRollup>();
  const visiting = new Set<string>();

  const computeSubtreeRollup = (topicId: string): SubtreeRollup => {
    const cached = rollupCache.get(topicId);
    if (cached) return cached;

    const topic = topicById.get(topicId);
    const ownCards = cardsByTopic.get(topicId) ?? [];
    const agg: SubtreeRollup = {
      totalCards: ownCards.length,
      activeCards: 0,
      seenCards: 0,
      unseenCards: 0,
      urgentCards: 0,
      matureCards: 0,
      extractCount: topic?.extract_count ?? 0,
      recallSum: 0,
      stabilitySum: 0,
      scoreSum: 0,
      kinds: { cloze: 0, qa: 0, concept: 0, vocab: 0, occlusion: 0 },
    };

    for (const card of ownCards) {
      agg.kinds[card.kind] = (agg.kinds[card.kind] ?? 0) + 1;
      if (card.suspended) continue;
      agg.activeCards += 1;
      if (card.reps === 0) {
        agg.unseenCards += 1;
      } else {
        agg.seenCards += 1;
        const recallRaw = getRecall(card);
        const recall = recallRaw ?? 0.5;
        const stability = Math.max(0.1, card.stability ?? 1);
        agg.recallSum += recall;
        agg.stabilitySum += stability;
        agg.scoreSum += recall * 0.72 + Math.min(1, Math.log1p(stability) / LOG1P_30) * 0.28;

        if (card.snoozed_until <= now && recallRaw !== null && recallRaw < targetRetention) {
          agg.urgentCards += 1;
        }
        if (classifyCardMaturity(card, scheduledDaysMap.get(card.id) ?? 0) === 'mature') {
          agg.matureCards += 1;
        }
      }
    }

    visiting.add(topicId);
    const children = childTopicMap.get(topicId);
    if (children) {
      for (const childId of children) {
        if (visiting.has(childId)) continue;
        const child = computeSubtreeRollup(childId);
        agg.totalCards += child.totalCards;
        agg.activeCards += child.activeCards;
        agg.seenCards += child.seenCards;
        agg.unseenCards += child.unseenCards;
        agg.urgentCards += child.urgentCards;
        agg.matureCards += child.matureCards;
        agg.extractCount += child.extractCount;
        agg.recallSum += child.recallSum;
        agg.stabilitySum += child.stabilitySum;
        agg.scoreSum += child.scoreSum;
        agg.kinds.cloze += child.kinds.cloze;
        agg.kinds.qa += child.kinds.qa;
        agg.kinds.concept += child.kinds.concept;
        agg.kinds.vocab += child.kinds.vocab;
        agg.kinds.occlusion += child.kinds.occlusion;
      }
    }
    visiting.delete(topicId);
    rollupCache.set(topicId, agg);
    return agg;
  };

  const topicResolvedOutLinks = new Map<string, string[]>();
  const remnoteTree: RemNoteTreeNode[] = [];
  for (const topic of topics) {
    const rollup = computeSubtreeRollup(topic.id);
    const ownCards = cardsByTopic.get(topic.id) ?? [];

    let memoryPower: number | null = null;
    let avgRecall: number | null = null;
    let avgStability: number | null = null;
    if (rollup.activeCards > 0) {
      if (rollup.seenCards === 0) {
        memoryPower = 0;
      } else {
        const coverageWeight = rollup.seenCards / rollup.activeCards;
        const rawPower = (rollup.scoreSum / rollup.seenCards) * (0.35 + 0.65 * coverageWeight) * 100;
        memoryPower = Math.round(clampNumber(rawPower, 0, 100));
        avgRecall = roundFixed(rollup.recallSum / rollup.seenCards, 4);
        avgStability = roundFixed(rollup.stabilitySum / rollup.seenCards, 2);
      }
    }

    const dstIds: string[] = [];
    if (!topic.is_folder) {
      const targetNorms = rawOutlinks.get(`topic:${topic.id}`);
      if (targetNorms) {
        for (const norm of targetNorms) {
          const dstId = targetIdByNorm.get(norm);
          if (dstId) dstIds.push(dstId);
        }
      }
    }
    topicResolvedOutLinks.set(topic.id, dstIds);
    const inLinks = topic.links_in ?? linkIndex.linksInFor(topic.id);

    remnoteTree.push({
      id: topic.id,
      parent_id: topic.parent_id,
      title: topic.title,
      is_folder: Boolean(topic.is_folder),
      node_type: 'topic',
      priority: topic.priority,
      own_cards: ownCards.length,
      total_cards: rollup.totalCards,
      unseen_cards: rollup.unseenCards,
      urgent_cards: rollup.urgentCards,
      mature_cards: rollup.matureCards,
      extract_count: rollup.extractCount,
      memory_power: memoryPower,
      avg_recall: avgRecall,
      avg_stability: avgStability,
      backlinks_count: inLinks.length,
      outlinks_count: dstIds.length,
      kinds: { ...rollup.kinds },
    });
  }

  for (const note of notes) {
    const noteCards = cardsByNote.get(note.id) ?? [];
    const power = computeMemoryPower(noteCards, getRecall);
    const kinds: Record<CardKind, number> = { cloze: 0, qa: 0, concept: 0, vocab: 0, occlusion: 0 };
    let noteUnseen = 0;
    let noteUrgent = 0;
    let noteMature = 0;
    for (const card of noteCards) {
      kinds[card.kind] = (kinds[card.kind] ?? 0) + 1;
      if (card.suspended) continue;
      if (card.reps === 0) noteUnseen += 1;
      else {
        const recall = getRecall(card);
        if (card.snoozed_until <= now && recall !== null && recall < targetRetention) {
          noteUrgent += 1;
        }
        if (classifyCardMaturity(card, scheduledDaysMap.get(card.id) ?? 0) === 'mature') {
          noteMature += 1;
        }
      }
    }
    remnoteTree.push({
      id: note.id,
      parent_id: note.topic_id,
      title: note.title,
      is_folder: false,
      node_type: 'note',
      priority: 60,
      own_cards: noteCards.length,
      total_cards: noteCards.length,
      unseen_cards: noteUnseen,
      urgent_cards: noteUrgent,
      mature_cards: noteMature,
      extract_count: 0,
      memory_power: power.memoryPower,
      avg_recall: power.avgRecall,
      avg_stability: power.avgStability,
      backlinks_count: note.links_in.length,
      outlinks_count: note.links_out.filter((item) => item.dst_id !== null).length,
      kinds,
    });
  }

  const nodeIds = new Set<string>();
  const graphNodes: KnowledgeGraphNode[] = [];
  const edgeKeySet = new Set<string>();
  const graphEdges: KnowledgeGraphEdge[] = [];

  const addEdge = (source: string, target: string, kind: 'wiki_link' | 'hierarchy') => {
    if (!source || !target || source === target) return;
    if (!nodeIds.has(source) || !nodeIds.has(target)) return;
    const key = `${kind}:${source}->${target}`;
    if (edgeKeySet.has(key)) return;
    edgeKeySet.add(key);
    graphEdges.push({ source, target, kind });
  };

  for (const item of remnoteTree) {
    nodeIds.add(item.id);
    graphNodes.push({
      id: item.id,
      title: item.title,
      kind: item.node_type === 'note' ? 'note' : item.is_folder ? 'folder' : 'topic',
      parent_id: item.parent_id,
      card_count: item.own_cards,
      extract_count: item.extract_count,
      memory_power: item.memory_power,
      avg_recall: item.avg_recall,
      priority: item.priority,
      degree: 0,
    });
  }

  for (const topic of topics) {
    if (topic.parent_id) addEdge(topic.parent_id, topic.id, 'hierarchy');
    const dstIds = topicResolvedOutLinks.get(topic.id);
    if (dstIds) {
      for (const dstId of dstIds) addEdge(topic.id, dstId, 'wiki_link');
    }
  }
  for (const note of notes) {
    if (note.topic_id) addEdge(note.topic_id, note.id, 'hierarchy');
    for (const link of note.links_out) {
      if (link.dst_id) addEdge(note.id, link.dst_id, 'wiki_link');
    }
  }

  const degreeCount = new Map<string, number>();
  for (const edge of graphEdges) {
    degreeCount.set(edge.source, (degreeCount.get(edge.source) ?? 0) + 1);
    degreeCount.set(edge.target, (degreeCount.get(edge.target) ?? 0) + 1);
  }
  for (const node of graphNodes) {
    node.degree = degreeCount.get(node.id) ?? 0;
  }

  let finalRemnoteTree = remnoteTree;
  if (remnoteTree.length > MAX_REMNOTE_TREE_NODES) {
    const scored = remnoteTree
      .map((node, idx) => ({
        node,
        idx,
        score:
          (node.parent_id === null ? 1_000_000 : 0) +
          (node.is_folder ? 500_000 : 0) +
          node.urgent_cards * 1000 +
          node.total_cards * 10 +
          node.priority * 5 +
          (node.backlinks_count + node.outlinks_count) * 40,
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .slice(0, MAX_REMNOTE_TREE_NODES);
    scored.sort((a, b) => a.idx - b.idx);
    finalRemnoteTree = scored.map((entry) => entry.node);
  }

  let finalGraphNodes = graphNodes;
  let finalGraphEdges = graphEdges;
  if (graphNodes.length > MAX_KNOWLEDGE_GRAPH_NODES) {
    const kept = graphNodes
      .map((node, idx) => ({
        node,
        idx,
        score:
          (node.parent_id === null ? 1_000_000 : 0) +
          (node.kind === 'folder' ? 400_000 : 0) +
          node.degree * 120 +
          node.card_count * 25 +
          node.priority * 4,
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .slice(0, MAX_KNOWLEDGE_GRAPH_NODES);
    const keptIds = new Set(kept.map((entry) => entry.node.id));
    kept.sort((a, b) => a.idx - b.idx);
    finalGraphNodes = kept.map((entry) => entry.node);
    finalGraphEdges = graphEdges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target));
  }

  return {
    sm19Queue,
    remnoteTree: finalRemnoteTree,
    knowledgeGraph: {
      nodes: finalGraphNodes,
      edges: finalGraphEdges,
    },
  };
}
