import { extractWikiLinks } from './parser.ts';
import type { AtomicNote, Topic } from './types.ts';
import { normalizeWikiTitle } from './wiki.ts';

/**
 * SuperMemo Concepts, Concept Groups, Default Hook & Neural Review (Spreading Activation)
 * Reference: help.supermemo.org/wiki/Concepts, Concept_group, Hook, Neural_review
 */

export interface ConceptGroupSummary {
  concept: Topic;
  descendantTopicIds: string[];
  docCount: number;
  cardCount: number;
  extractCount: number;
  avgPriority: number;
  isHook: boolean;
  containsHook: boolean;
}

export interface NeuralReviewHop {
  topic: Topic;
  score: number;
  hop: number;
  reason: string;
}

/**
 * Resolve the nearest ancestor (or self) marked as a SuperMemo Concept node.
 */
export function resolveEffectiveConceptId(
  topicId: string | null | undefined,
  topicMap: ReadonlyMap<string, Topic>,
): string | null {
  if (!topicId) return null;
  let cur: string | null = topicId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const t = topicMap.get(cur);
    if (!t) break;
    if (t.is_concept) return t.id;
    cur = t.parent_id;
  }
  return null;
}

/**
 * Collect all descendant IDs (inclusive of rootId) without infinite loops on corrupted cycles.
 */
export function collectBranchTopicIds(
  rootId: string,
  topics: readonly Topic[],
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const t of topics) {
    if (!t.parent_id) continue;
    const list = childrenByParent.get(t.parent_id) ?? [];
    list.push(t.id);
    childrenByParent.set(t.parent_id, list);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    const kids = childrenByParent.get(id);
    if (kids) {
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        stack.push(kids[i]!);
      }
    }
  }
  return out;
}

/**
 * Compute all SuperMemo Concept Groups across the Knowledge Tree.
 */
export function computeConceptGroups(
  topics: readonly Topic[],
  activeHookTopicId: string | null = null,
): ConceptGroupSummary[] {
  const byId = new Map<string, Topic>();
  for (const t of topics) byId.set(t.id, t);

  const concepts = topics.filter((t) => Boolean(t.is_concept));
  const summaries: ConceptGroupSummary[] = concepts.map((concept) => {
    const descendantTopicIds = collectBranchTopicIds(concept.id, topics);
    const descSet = new Set(descendantTopicIds);
    let docCount = 0;
    let cardCount = 0;
    let extractCount = 0;
    let prioritySum = 0;

    for (const id of descendantTopicIds) {
      const node = byId.get(id);
      if (!node) continue;
      if (!node.is_folder) {
        docCount += 1;
        prioritySum += node.priority;
      }
      cardCount += node.card_count;
      extractCount += node.extract_count;
    }

    return {
      concept,
      descendantTopicIds,
      docCount,
      cardCount,
      extractCount,
      avgPriority: docCount > 0 ? Math.round(prioritySum / docCount) : concept.priority,
      isHook: activeHookTopicId === concept.id,
      containsHook: Boolean(activeHookTopicId && descSet.has(activeHookTopicId)),
    };
  });

  return summaries.sort(
    (a, b) =>
      Number(b.isHook || b.containsHook) - Number(a.isHook || a.containsHook) ||
      b.cardCount - a.cardCount ||
      b.docCount - a.docCount ||
      a.concept.title.localeCompare(b.concept.title, 'zh-CN'),
  );
}

/**
 * SuperMemo Neural Review (Spreading Activation):
 * Starting from a seed Concept or Topic, spreads activation energy across:
 *   1. Direct [[wikilinks]] (outlinks & backlinks) — strongest semantic bridge
 *   2. Concept Group / Parent-Child Knowledge Tree edges
 *   3. Shared Atomic Notes that link to both topics
 * Returns ranked associative topics for non-linear neural review & creative synthesis.
 */
export function computeNeuralReviewGraph(
  seedTopicId: string,
  topics: readonly Topic[],
  notes: readonly AtomicNote[],
  maxResults = 16,
): NeuralReviewHop[] {
  const byId = new Map<string, Topic>();
  const byNormTitle = new Map<string, Topic>();
  const childrenByParent = new Map<string, string[]>();

  for (const t of topics) {
    byId.set(t.id, t);
    const norm = normalizeWikiTitle(t.title);
    if (norm) byNormTitle.set(norm, t);
    if (t.parent_id) {
      const list = childrenByParent.get(t.parent_id) ?? [];
      list.push(t.id);
      childrenByParent.set(t.parent_id, list);
    }
  }

  const seed = byId.get(seedTopicId);
  if (!seed) return [];

  // Build weighted undirected association graph over topic IDs
  interface Edge {
    targetId: string;
    weight: number;
    reason: string;
  }
  const adj = new Map<string, Edge[]>();
  const addEdge = (from: string, to: string, weight: number, reason: string) => {
    if (from === to || !byId.has(from) || !byId.has(to)) return;
    const list = adj.get(from) ?? [];
    list.push({ targetId: to, weight, reason });
    adj.set(from, list);
  };

  for (const t of topics) {
    // 1. Tree parent/child structural links
    if (t.parent_id && byId.has(t.parent_id)) {
      addEdge(t.id, t.parent_id, 0.55, '所属概念树');
      addEdge(t.parent_id, t.id, 0.65, '概念子节点');
    }

    // 2. Explicit [[wikilink]] outlinks (and reverse backlinks)
    const links = extractWikiLinks(t.body || '');
    for (const rawTarget of links) {
      const norm = normalizeWikiTitle(rawTarget);
      const target = norm ? byNormTitle.get(norm) : undefined;
      if (target && target.id !== t.id) {
        addEdge(t.id, target.id, 0.92, '双向链接');
        addEdge(target.id, t.id, 0.85, '反向引用');
      }
    }

    // 3. Explicit backlinks already indexed on topic (covers body_loaded === false summaries)
    for (const back of t.links_in ?? []) {
      if (back.src_type === 'topic' && byId.has(back.src_id)) {
        addEdge(t.id, back.src_id, 0.85, '反向引用');
        addEdge(back.src_id, t.id, 0.9, '双向链接');
      }
    }
  }

  // 4. Atomic Note co-citation bridges (topics linked together inside the same note)
  for (const n of notes) {
    const linkedTopicIds = new Set<string>();
    if (n.topic_id && byId.has(n.topic_id)) linkedTopicIds.add(n.topic_id);
    for (const out of n.links_out ?? []) {
      if (out.dst_type === 'topic' && out.dst_id && byId.has(out.dst_id)) {
        linkedTopicIds.add(out.dst_id);
      }
    }
    const ids = Array.from(linkedTopicIds);
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        addEdge(ids[i]!, ids[j]!, 0.72, `笔记共现「${n.title}」`);
        addEdge(ids[j]!, ids[i]!, 0.72, `笔记共现「${n.title}」`);
      }
    }
  }

  // Two-hop spreading activation
  const activation = new Map<string, { score: number; hop: number; reason: string }>();
  activation.set(seed.id, { score: 1.0, hop: 0, reason: '起点概念' });

  const hop1 = adj.get(seed.id) ?? [];
  for (const e of hop1) {
    const prev = activation.get(e.targetId);
    if (!prev || e.weight > prev.score) {
      activation.set(e.targetId, { score: e.weight, hop: 1, reason: e.reason });
    }
  }

  // Spread from hop-1 nodes to hop-2 with decay factor 0.55
  const hop1Entries = Array.from(activation.entries()).filter(([, v]) => v.hop === 1);
  for (const [midId, midState] of hop1Entries) {
    const edges = adj.get(midId) ?? [];
    for (const e of edges) {
      if (e.targetId === seed.id) continue;
      const propagated = Number((midState.score * e.weight * 0.55).toFixed(3));
      const existing = activation.get(e.targetId);
      if (!existing) {
        activation.set(e.targetId, {
          score: propagated,
          hop: 2,
          reason: `二跳联想 · ${e.reason}`,
        });
      } else if (existing.hop === 2 && propagated > existing.score) {
        activation.set(e.targetId, {
          score: Math.min(0.95, Number((existing.score + propagated * 0.25).toFixed(3))),
          hop: 2,
          reason: existing.reason,
        });
      }
    }
  }

  const results: NeuralReviewHop[] = [];
  for (const [id, state] of activation.entries()) {
    const topic = byId.get(id);
    if (!topic) continue;
    if (topic.is_folder && topic.id !== seed.id) continue;
    if (topic.id === seed.id && topic.is_folder) continue;
    results.push({
      topic,
      score: state.score,
      hop: state.hop,
      reason: state.reason,
    });
  }

  return results
    .sort((a, b) => b.score - a.score || b.topic.priority - a.topic.priority)
    .slice(0, maxResults);
}
