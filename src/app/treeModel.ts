import { deriveChildExtractTitle } from '../../shared/knowledgeTree.ts';
import { ANKI_CLOZE_RE, normalizeClozeSyntax } from '../../shared/parser.ts';
import type { Card, Extract, Topic } from '../../shared/types.ts';

export type LibraryNodeKind = 'folder' | 'document' | 'extract' | 'card';
export type LibraryCardKind = 'cloze' | 'qa' | 'occlusion';

export interface LibraryNode {
  kind: LibraryNodeKind;
  id: string;
  title: string;
  topic: Topic;
  extract?: Extract;
  card?: Card;
  cardKind?: LibraryCardKind;
  parentTopicId?: string;
  cardTag?: string;
  cardAnswerPreview?: string;
  children: LibraryNode[];
  docCount: number;
  cardCount: number;
  extractCount: number;
}

export interface BuildLibraryTreeOptions {
  includeCards?: boolean;
  extracts?: readonly Extract[];
}

export type TreeSort = 'manual' | 'priority' | 'due' | 'title';

export const TREE_SORTS: ReadonlyArray<{ key: TreeSort; label: string; short: string }> = [
  { key: 'manual', label: '手工顺序', short: '手工' },
  { key: 'priority', label: '优先级', short: '优先级' },
  { key: 'due', label: '到期时间', short: '到期' },
  { key: 'title', label: '按标题', short: '标题' },
];

type TopicWithOptionalExtractMeta = Topic & {
  kind?: string;
  source_extract_id?: string | null;
};

function stripInlineMarkup(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripClozeMarkup(raw: string): string {
  ANKI_CLOZE_RE.lastIndex = 0;
  return stripInlineMarkup(
    normalizeClozeSyntax(raw).replace(ANKI_CLOZE_RE, (_full, _idx, ans: string) =>
      (ans ?? '').trim(),
    ),
  );
}

export function resolveLibraryCardKind(kind: Card['kind']): LibraryCardKind {
  if (kind === 'cloze') return 'cloze';
  if (kind === 'occlusion') return 'occlusion';
  return 'qa';
}

export function classifyTopicTreeKind(
  topic: Topic,
  parentKind: 'folder' | 'document' | 'extract' | null,
): 'folder' | 'document' | 'extract' {
  if (topic.is_folder) return 'folder';
  const meta = topic as TopicWithOptionalExtractMeta;
  if (meta.kind === 'extract' || Boolean(meta.source_extract_id)) return 'extract';
  if (parentKind === 'document' || parentKind === 'extract') return 'extract';
  if (topic.reference.trim().startsWith('摘自：')) return 'extract';
  return 'document';
}

export function formatExtractTreeTitle(extract: Extract): string {
  const clean = stripClozeMarkup(extract.text || '');
  if (clean) return clean.slice(0, 88);
  const note = stripInlineMarkup(extract.note_annotation || '');
  return note ? note.slice(0, 88) : '摘录片段';
}

export function formatCardTreeLabel(card: Card): {
  tag: string;
  title: string;
  answerPreview: string;
} {
  if (card.kind === 'cloze') {
    const normalized = normalizeClozeSyntax(card.front || '');
    const targetIdx = Math.max(1, Number(card.cloze_index) || 1);
    let targetAnswer = '';
    ANKI_CLOZE_RE.lastIndex = 0;
    const masked = normalized.replace(
      ANKI_CLOZE_RE,
      (_full, idxStr: string, ans: string, hint?: string) => {
        const idx = Number.parseInt(idxStr, 10) || 1;
        const cleanAns = (ans ?? '').trim();
        if (idx === targetIdx) {
          if (!targetAnswer) targetAnswer = cleanAns;
          return hint?.trim() ? `[${hint.trim()}]` : '[…]';
        }
        return cleanAns;
      },
    );
    const answer = stripInlineMarkup(targetAnswer || card.back || '');
    const cleanMasked = stripInlineMarkup(masked);
    const title = answer
      ? `${answer} · ${cleanMasked}`.slice(0, 88)
      : cleanMasked.slice(0, 88) || `挖空卡 #${card.numeric_id}`;
    return {
      tag: `c${targetIdx}`,
      title,
      answerPreview: answer,
    };
  }

  if (card.kind === 'occlusion') {
    const cleanBack = stripInlineMarkup(card.back || '');
    return {
      tag: '图',
      title: (cleanBack || `图像遮挡卡 #${card.numeric_id}`).slice(0, 88),
      answerPreview: cleanBack,
    };
  }

  if (card.kind === 'vocab') {
    const frontClean = stripClozeMarkup(card.front || '');
    const backClean = stripInlineMarkup(card.back || '');
    const title = (backClean || frontClean || `词卡 #${card.numeric_id}`).slice(0, 88);
    return {
      tag: '词',
      title,
      answerPreview: backClean,
    };
  }

  const qClean = stripClozeMarkup(card.front || '');
  const aClean = stripInlineMarkup(card.back || '');
  return {
    tag: '问',
    title: (qClean || aClean || `问答卡 #${card.numeric_id}`).slice(0, 88),
    answerPreview: aClean,
  };
}

export function treeNodeKindTooltip(node: LibraryNode): string {
  if (node.kind === 'folder') return '文件夹';
  if (node.kind === 'document') return '文档';
  if (node.kind === 'extract') return '摘录';
  if (node.cardKind === 'cloze') return '完形卡片';
  if (node.cardKind === 'occlusion') return '图像遮挡卡片';
  return '问答卡片';
}

export function treeNodeTitleTooltip(node: LibraryNode): string {
  if (node.kind === 'card') {
    if (node.cardAnswerPreview && !node.title.includes(node.cardAnswerPreview)) {
      return `${node.title}\n答案：${node.cardAnswerPreview}`;
    }
    return node.title;
  }
  if (node.extract) {
    return node.extract.note_annotation
      ? `${node.extract.text}\n批注：${node.extract.note_annotation}`
      : node.extract.text;
  }
  return node.title;
}

const ZH_COLLATOR = new Intl.Collator('zh-CN');

const byTitle = (a: LibraryNode, b: LibraryNode) =>
  ZH_COLLATOR.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function kindRank(kind: LibraryNodeKind): number {
  if (kind === 'folder') return 0;
  if (kind === 'document') return 1;
  if (kind === 'extract') return 2;
  return 3;
}

function compareCards(a: Card, b: Card): number {
  if (a.created_at !== b.created_at) return a.created_at - b.created_at;
  if (a.cloze_index !== b.cloze_index) return a.cloze_index - b.cloze_index;
  return a.numeric_id - b.numeric_id;
}

function compareExtracts(a: Extract, b: Extract): number {
  if (a.block_index !== b.block_index) return a.block_index - b.block_index;
  if (a.ord !== b.ord) return a.ord - b.ord;
  if (a.created_at !== b.created_at) return a.created_at - b.created_at;
  return a.id.localeCompare(b.id);
}

function compareNodes(a: LibraryNode, b: LibraryNode, sort: TreeSort = 'manual'): number {
  const aIsCard = a.kind === 'card';
  const bIsCard = b.kind === 'card';
  if (aIsCard !== bIsCard) return aIsCard ? 1 : -1;
  if (aIsCard && bIsCard) return compareCards(a.card!, b.card!);

  if (sort === 'manual' && a.topic.tree_order > 0 && b.topic.tree_order > 0) {
    if (a.topic.tree_order !== b.topic.tree_order) {
      return a.topic.tree_order - b.topic.tree_order;
    }
  }
  if (a.kind !== b.kind) return kindRank(a.kind) - kindRank(b.kind);
  if (a.topic.pinned !== b.topic.pinned) return b.topic.pinned - a.topic.pinned;
  switch (sort) {
    case 'priority':
      return b.topic.priority - a.topic.priority || a.topic.due_at - b.topic.due_at || byTitle(a, b);
    case 'due':
      return a.topic.due_at - b.topic.due_at || b.topic.priority - a.topic.priority || byTitle(a, b);
    case 'title':
      return byTitle(a, b);
    default: {
      if (a.topic.tree_order !== 0 || b.topic.tree_order !== 0) {
        const ao = a.topic.tree_order > 0 ? a.topic.tree_order : Number.MAX_SAFE_INTEGER;
        const bo = b.topic.tree_order > 0 ? b.topic.tree_order : Number.MAX_SAFE_INTEGER;
        if (ao !== bo) return ao - bo;
      }
      if (a.topic.priority !== b.topic.priority) return b.topic.priority - a.topic.priority;
      if (a.topic.created_at !== b.topic.created_at) return a.topic.created_at - b.topic.created_at;
      return byTitle(a, b);
    }
  }
}

function makeCardNode(card: Card, topic: Topic): LibraryNode {
  const label = formatCardTreeLabel(card);
  return {
    kind: 'card',
    id: card.id,
    title: label.title,
    topic,
    card,
    cardKind: resolveLibraryCardKind(card.kind),
    parentTopicId: topic.id,
    cardTag: label.tag,
    cardAnswerPreview: label.answerPreview,
    children: [],
    docCount: 0,
    cardCount: 1,
    extractCount: 0,
  };
}

function normalizeExtractMatchKey(raw: string): string {
  return raw.replace(/[#>*`\[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

interface PromotedChildLookup {
  exact: Set<string>;
  prefixes: string[];
}

function buildPromotedChildLookup(childTopics: readonly Topic[]): PromotedChildLookup | null {
  if (childTopics.length === 0) return null;
  let exact: Set<string> | null = null;
  let prefixes: string[] | null = null;
  for (let i = 0; i < childTopics.length; i += 1) {
    const child = childTopics[i]!;
    if (child.is_folder) continue;
    const childNorm = normalizeExtractMatchKey(child.title).replace(/…$/, '');
    if (!childNorm) continue;
    if (!exact) exact = new Set<string>();
    exact.add(childNorm);
    if (childNorm.length >= 8) {
      if (!prefixes) prefixes = [];
      prefixes.push(childNorm);
    }
  }
  return exact ? { exact, prefixes: prefixes ?? [] } : null;
}

function isExtractPromotedToChildTopicFast(
  ex: Extract,
  parentTopic: Topic,
  lookup: PromotedChildLookup | null,
): boolean {
  if (!lookup) return false;
  const expected = normalizeExtractMatchKey(deriveChildExtractTitle(ex.text, parentTopic.title)).replace(
    /…$/,
    '',
  );
  if (expected && lookup.exact.has(expected)) return true;
  if (lookup.prefixes.length === 0) return false;
  const fullNorm = normalizeExtractMatchKey(ex.text);
  for (let i = 0; i < lookup.prefixes.length; i += 1) {
    if (fullNorm.startsWith(lookup.prefixes[i]!)) return true;
  }
  return false;
}

function buildInlineExtractNodes(
  topic: Topic,
  topicExtracts: readonly Extract[],
  cardsByExtract: ReadonlyMap<string, Card[]>,
  includeCards: boolean,
): LibraryNode[] {
  if (topicExtracts.length === 0) return [];
  const byId = new Map(topicExtracts.map((ex) => [ex.id, ex]));
  const childrenOf = new Map<string, Extract[]>();
  const roots: Extract[] = [];

  for (const ex of topicExtracts) {
    const pid = ex.parent_extract_id;
    if (pid && pid !== ex.id && byId.has(pid)) {
      const list = childrenOf.get(pid) ?? [];
      list.push(ex);
      childrenOf.set(pid, list);
    } else {
      roots.push(ex);
    }
  }

  const visited = new Set<string>();
  const path = new Set<string>();
  const buildExtractNode = (ex: Extract): LibraryNode => {
    visited.add(ex.id);
    path.add(ex.id);
    const subExtractNodes = (childrenOf.get(ex.id) ?? [])
      .filter((child) => !path.has(child.id))
      .slice()
      .sort(compareExtracts)
      .map((child) => buildExtractNode(child));
    path.delete(ex.id);

    const attachedCards = (cardsByExtract.get(ex.id) ?? []).slice().sort(compareCards);
    const cardNodes = includeCards ? attachedCards.map((c) => makeCardNode(c, topic)) : [];
    const ownCards = Math.max(Number(ex.card_count || 0), attachedCards.length);
    return {
      kind: 'extract',
      id: ex.id,
      title: formatExtractTreeTitle(ex),
      topic,
      extract: ex,
      parentTopicId: topic.id,
      children: [...subExtractNodes, ...cardNodes],
      docCount: 0,
      cardCount: ownCards + subExtractNodes.reduce((sum, child) => sum + child.cardCount, 0),
      extractCount: 1 + subExtractNodes.reduce((sum, child) => sum + child.extractCount, 0),
    };
  };

  const nodes = roots.slice().sort(compareExtracts).map((ex) => buildExtractNode(ex));
  for (const ex of topicExtracts) {
    if (visited.has(ex.id)) continue;
    nodes.push(buildExtractNode(ex));
  }
  return nodes;
}

export function buildLibraryTree(
  topics: Topic[],
  sort: TreeSort = 'manual',
  cards?: Card[],
  options: boolean | BuildLibraryTreeOptions = true,
): LibraryNode[] {
  const includeCards = typeof options === 'boolean' ? options : (options.includeCards ?? true);
  const extracts = typeof options === 'boolean' ? undefined : options.extracts;

  const byId = new Map(topics.map((t) => [t.id, t]));
  const childrenOf = new Map<string, Topic[]>();
  const roots: Topic[] = [];

  for (const topic of topics) {
    const parentId = topic.parent_id;
    if (parentId && parentId !== topic.id && byId.has(parentId)) {
      const list = childrenOf.get(parentId) ?? [];
      list.push(topic);
      childrenOf.set(parentId, list);
    } else {
      roots.push(topic);
    }
  }

  const extractsByTopic = new Map<string, Extract[]>();
  if (extracts && extracts.length > 0) {
    for (const ex of extracts) {
      if (ex.status === 'dropped' || !byId.has(ex.topic_id)) continue;
      const list = extractsByTopic.get(ex.topic_id) ?? [];
      list.push(ex);
      extractsByTopic.set(ex.topic_id, list);
    }
  }

  const cardsByTopic = new Map<string, Card[]>();
  if (cards && cards.length > 0) {
    for (const card of cards) {
      if (!card.topic_id || !byId.has(card.topic_id)) continue;
      const list = cardsByTopic.get(card.topic_id) ?? [];
      list.push(card);
      cardsByTopic.set(card.topic_id, list);
    }
  }

  const visited = new Set<string>();
  const path = new Set<string>();
  const buildNode = (
    topic: Topic,
    parentKind: 'folder' | 'document' | 'extract' | null,
  ): LibraryNode => {
    visited.add(topic.id);
    path.add(topic.id);
    const nodeKind = classifyTopicTreeKind(topic, parentKind);

    const topicChildren = (childrenOf.get(topic.id) ?? [])
      .filter((child) => !path.has(child.id))
      .map((child) => buildNode(child, nodeKind))
      .sort((a, b) => compareNodes(a, b, sort));
    path.delete(topic.id);

    const directChildTopics = childrenOf.get(topic.id) ?? [];
    const rawTopicExtracts = extractsByTopic.get(topic.id);
    let topicExtracts: Extract[];
    if (!rawTopicExtracts || rawTopicExtracts.length === 0) {
      topicExtracts = [];
    } else if (directChildTopics.length === 0) {
      topicExtracts = rawTopicExtracts;
    } else {
      const childLookup = buildPromotedChildLookup(directChildTopics);
      topicExtracts = childLookup
        ? rawTopicExtracts.filter((ex) => !isExtractPromotedToChildTopicFast(ex, topic, childLookup))
        : rawTopicExtracts;
    }
    const activeExtractIds = new Set(topicExtracts.map((ex) => ex.id));
    const topicCards = (cardsByTopic.get(topic.id) ?? []).slice().sort(compareCards);

    const cardsByExtract = new Map<string, Card[]>();
    const directTopicCards: Card[] = [];
    for (const card of topicCards) {
      if (card.extract_id && activeExtractIds.has(card.extract_id)) {
        const list = cardsByExtract.get(card.extract_id) ?? [];
        list.push(card);
        cardsByExtract.set(card.extract_id, list);
      } else {
        directTopicCards.push(card);
      }
    }

    const extractChildren = buildInlineExtractNodes(
      topic,
      topicExtracts,
      cardsByExtract,
      includeCards,
    );
    const cardChildren = includeCards
      ? directTopicCards.map((card) => makeCardNode(card, topic))
      : [];

    const children = [...topicChildren, ...extractChildren, ...cardChildren];
    const docCount =
      (nodeKind === 'folder' ? 0 : 1) +
      topicChildren.reduce((sum, child) => sum + child.docCount, 0);
    const ownCardCount = Math.max(Number(topic.card_count || 0), topicCards.length);
    const ownExtractCount = Math.max(Number(topic.extract_count || 0), topicExtracts.length);

    return {
      kind: nodeKind,
      id: topic.id,
      title: topic.title,
      topic,
      children,
      docCount,
      cardCount: ownCardCount + topicChildren.reduce((sum, child) => sum + child.cardCount, 0),
      extractCount:
        ownExtractCount + topicChildren.reduce((sum, child) => sum + child.extractCount, 0),
    };
  };

  const tree = roots
    .map((topic) => buildNode(topic, null))
    .sort((a, b) => compareNodes(a, b, sort));

  for (const topic of topics) {
    if (visited.has(topic.id)) continue;
    tree.push(buildNode(topic, null));
  }
  return tree.sort((a, b) => compareNodes(a, b, sort));
}

export function filterLibraryTree(nodes: LibraryNode[], query: string): LibraryNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  const out: LibraryNode[] = [];
  for (const node of nodes) {
    const children = filterLibraryTree(node.children, needle);
    const selfHit =
      node.title.toLowerCase().includes(needle) ||
      (node.extract !== undefined &&
        (node.extract.text.toLowerCase().includes(needle) ||
          (node.extract.note_annotation ?? '').toLowerCase().includes(needle))) ||
      (node.kind === 'card' &&
        node.card !== undefined &&
        (node.card.front.toLowerCase().includes(needle) ||
          node.card.back.toLowerCase().includes(needle)));
    if (selfHit || children.length > 0) {
      out.push({ ...node, children });
    }
  }
  return out;
}

export function ancestorIdsOf(nodes: LibraryNode[], targetId: string): string[] {
  return ancestorNodesOf(nodes, targetId).map((n) => n.id);
}

export function ancestorNodesOf(nodes: LibraryNode[], targetId: string): LibraryNode[] {
  const trail: LibraryNode[] = [];
  const walk = (list: LibraryNode[]): boolean => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      if (node.id === targetId) return true;
      if (node.children.length > 0) {
        trail.push(node);
        if (walk(node.children)) return true;
        trail.pop();
      }
    }
    return false;
  };
  return walk(nodes) ? trail : [];
}

export function findTreeNode(nodes: LibraryNode[], targetId: string): LibraryNode | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.id === targetId) return node;
    if (node.children.length > 0) {
      const hit = findTreeNode(node.children, targetId);
      if (hit) return hit;
    }
  }
  return null;
}

export function visibleLibraryRows(
  nodes: LibraryNode[],
  expanded: ReadonlySet<string>,
  depth = 0,
): Array<{ node: LibraryNode; depth: number }> {
  const out: Array<{ node: LibraryNode; depth: number }> = [];
  const push = (list: LibraryNode[], d: number) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      out.push({ node, depth: d });
      if (node.children.length > 0 && expanded.has(node.id)) {
        push(node.children, d + 1);
      }
    }
  };
  push(nodes, depth);
  return out;
}

export function allFolderIds(nodes: LibraryNode[]): string[] {
  const out: string[] = [];
  const walk = (list: LibraryNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder') {
        out.push(node.id);
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function allExpandableIds(nodes: LibraryNode[]): string[] {
  const out: string[] = [];
  const walk = (list: LibraryNode[]) => {
    for (const node of list) {
      if (node.children.length > 0) {
        out.push(node.id);
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function isTopicBackedNode(node: LibraryNode): boolean {
  return node.kind !== 'card' && !node.extract;
}

export function collectBranchExpandIds(tree: LibraryNode[], node: LibraryNode): Set<string> {
  const next = new Set<string>(ancestorIdsOf(tree, node.id));
  const walk = (n: LibraryNode) => {
    if (n.children.length > 0 || n.kind === 'folder') next.add(n.id);
    for (const c of n.children) walk(c);
  };
  walk(node);
  return next;
}

export function findSiblingNeighborId(
  rows: ReadonlyArray<{ node: LibraryNode; depth: number }>,
  node: LibraryNode,
  direction: -1 | 1,
): string | null {
  const siblings = rows.filter(
    (r) => isTopicBackedNode(r.node) && r.node.topic.parent_id === node.topic.parent_id,
  );
  const idx = siblings.findIndex((r) => r.node.id === node.id);
  return siblings[idx + direction]?.node.id ?? null;
}

export function buildTreeRowClassName(
  node: LibraryNode,
  opts: {
    isActive: boolean;
    isExpanded: boolean;
    isDismissed: boolean;
    dropPos?: 'before' | 'inside' | 'after' | null;
  },
): string {
  return [
    'tree-row',
    `is-${node.kind}`,
    opts.isActive ? 'is-active' : '',
    opts.isExpanded ? 'is-expanded' : '',
    opts.isDismissed ? 'is-dismissed' : '',
    opts.dropPos ? `drop-${opts.dropPos}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export type TreeKeyIntent =
  | { type: 'move-dialog' }
  | { type: 'params-dialog' }
  | { type: 'done-topic' }
  | { type: 'stats' }
  | { type: 'duplicate' }
  | { type: 'review-branch' }
  | { type: 'reorder'; dir: -1 | 1 }
  | { type: 'dismiss' }
  | { type: 'focus'; targetId: string }
  | { type: 'random-test' }
  | { type: 'new-doc'; parentId: string | null }
  | { type: 'delete' }
  | { type: 'toggle-expand' }
  | { type: 'activate' }
  | { type: 'rename' };

export function resolveTreeKeyIntent(
  keyEvent: {
    key: string;
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  },
  ctx: {
    node: LibraryNode;
    rowIdx: number;
    isExpanded: boolean;
    rows: ReadonlyArray<{ node: LibraryNode; depth: number }>;
    activeRoots: LibraryNode[];
  },
): TreeKeyIntent | null {
  const { key, code, ctrlKey, metaKey, shiftKey, altKey } = keyEvent;
  const { node, rowIdx, isExpanded, rows, activeRoots } = ctx;
  const isTopicBacked = isTopicBackedNode(node);
  const isFolder = node.kind === 'folder';
  const isInlineExtract = Boolean(node.extract);
  const hasChildren = node.children.length > 0;

  if ((ctrlKey || metaKey) && shiftKey && !altKey) {
    if (code === 'KeyV' && !isInlineExtract) return { type: 'move-dialog' };
    if (code === 'KeyP' && !isInlineExtract) return { type: 'params-dialog' };
    if (key === 'Enter' && isTopicBacked && !isFolder) return { type: 'done-topic' };
    return null;
  }
  if (altKey && !metaKey && !ctrlKey && isTopicBacked) {
    if (code === 'KeyB') return { type: 'stats' };
    if (code === 'KeyD') return { type: 'duplicate' };
    if (code === 'KeyL') return { type: 'review-branch' };
    if (key === 'ArrowUp') return { type: 'reorder', dir: -1 };
    if (key === 'ArrowDown') return { type: 'reorder', dir: 1 };
    return null;
  }
  if ((ctrlKey || metaKey) && !altKey && !shiftKey) {
    if (code === 'KeyD' && isTopicBacked && !isFolder) return { type: 'dismiss' };
    if (key === 'Home' && rows[0]) return { type: 'focus', targetId: rows[0].node.id };
    if (key === 'End' && rows.length > 0) return { type: 'focus', targetId: rows[rows.length - 1]!.node.id };
    return null;
  }
  if (key === 'F11' && isTopicBacked) return { type: 'random-test' };
  if (key === 'Insert' && isTopicBacked) {
    return { type: 'new-doc', parentId: shiftKey ? node.id : (node.topic.parent_id ?? null) };
  }
  if (key === 'Delete') return { type: 'delete' };
  if (key === 'ArrowDown' && rows[rowIdx + 1]) return { type: 'focus', targetId: rows[rowIdx + 1]!.node.id };
  if (key === 'ArrowUp' && rows[rowIdx - 1]) return { type: 'focus', targetId: rows[rowIdx - 1]!.node.id };
  if (key === 'ArrowRight' && hasChildren && !isExpanded) return { type: 'toggle-expand' };
  if (key === 'ArrowLeft') {
    if (hasChildren && isExpanded) return { type: 'toggle-expand' };
    const parentRowId = ancestorIdsOf(activeRoots, node.id).at(-1);
    return parentRowId ? { type: 'focus', targetId: parentRowId } : null;
  }
  if (key === 'Enter' || key === ' ') return { type: 'activate' };
  if (key === 'F2' && isTopicBacked) return { type: 'rename' };
  return null;
}
