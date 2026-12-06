import { DAY_MS } from './constants.ts';
import type { Topic } from './types.ts';

/**
 * SuperMemo 18 Knowledge Tree & Hierarchy Domain Logic
 * Reference: https://www.yuque.com/supermemo/wiki/building_the_knowledge_tree
 *            https://www.yuque.com/supermemo/wiki/concepts
 *            https://www.yuque.com/supermemo/wiki/knowledge_tree
 */

export type Sm18ElementKind = 'concept' | 'folder' | 'topic' | 'extract' | 'item';
export type Sm18LifecycleState = 'memorized' | 'pending' | 'dismissed';

export interface ElementClassification {
  kind: Sm18ElementKind;
  lifecycle: Sm18LifecycleState;
  code: 'C' | 'F' | 'T' | 'E' | 'L';
  stateLabel: string;
}

export interface MoveTargetOption {
  id: string | null;
  title: string;
  pathLabel: string;
  depth: number;
  isFolder: boolean;
  isConcept: boolean;
}

export interface ReprioritizeAssignment {
  topicId: string;
  priority: number;
}

export interface PostponeAssignment {
  topicId: string;
  newDueAt: number;
  shiftDays: number;
}

function safePriority(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function safeTreeOrder(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : Number.MAX_SAFE_INTEGER;
}

function compareBranchChildren(a: Topic, b: Topic): number {
  if (a.is_folder !== b.is_folder) return b.is_folder - a.is_folder;
  const ao = safeTreeOrder(a.tree_order);
  const bo = safeTreeOrder(b.tree_order);
  if (ao !== bo) return ao - bo;
  const pa = safePriority(a.priority);
  const pb = safePriority(b.priority);
  if (pb !== pa) return pb - pa;
  return a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id);
}

function compareMoveTargets(a: Topic, b: Topic): number {
  if (a.is_folder !== b.is_folder) return b.is_folder - a.is_folder;
  const pa = safePriority(a.priority);
  const pb = safePriority(b.priority);
  if (pb !== pa) return pb - pa;
  return a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id);
}

export function classifyTopicElement(topic: Topic): ElementClassification {
  if (topic.is_concept) {
    const lifecycle: Sm18LifecycleState =
      topic.status === 'done' || topic.status === 'archived'
        ? 'dismissed'
        : topic.is_folder
          ? 'memorized'
          : topic.review_count > 0
            ? 'memorized'
            : 'pending';
    return {
      kind: 'concept',
      lifecycle,
      code: 'C',
      stateLabel:
        lifecycle === 'dismissed'
          ? '概念 · 已搁置'
          : lifecycle === 'memorized'
            ? '概念 · 活跃'
            : '概念 · 等待',
    };
  }
  if (topic.is_folder) {
    return {
      kind: 'folder',
      lifecycle: 'dismissed',
      code: 'F',
      stateLabel: '分支容器',
    };
  }
  if (topic.status === 'done' || topic.status === 'archived') {
    return {
      kind: 'topic',
      lifecycle: 'dismissed',
      code: 'T',
      stateLabel: '主题 · 已搁置',
    };
  }
  if (topic.review_count > 0) {
    return {
      kind: 'topic',
      lifecycle: 'memorized',
      code: 'T',
      stateLabel: '主题 · 渐进复习中',
    };
  }
  return {
    kind: 'topic',
    lifecycle: 'pending',
    code: 'T',
    stateLabel: '主题 · 等待首次阅读',
  };
}

/**
 * Collects all descendant topic IDs (inclusive of rootId) along with each node's relative depth.
 */
export function collectBranchWithDepth(
  rootId: string,
  topics: readonly Topic[],
): Array<{ topic: Topic; depth: number }> {
  const byId = new Map(topics.map((t) => [t.id, t]));
  const childrenByParent = new Map<string, Topic[]>();
  for (const t of topics) {
    if (!t.parent_id) continue;
    const list = childrenByParent.get(t.parent_id) ?? [];
    list.push(t);
    childrenByParent.set(t.parent_id, list);
  }
  const root = byId.get(rootId);
  if (!root) return [];

  const result: Array<{ topic: Topic; depth: number }> = [];
  const seen = new Set<string>();
  const stack: Array<{ topic: Topic; depth: number }> = [{ topic: root, depth: 0 }];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur.topic.id)) continue;
    seen.add(cur.topic.id);
    result.push(cur);
    const rawKids = childrenByParent.get(cur.topic.id);
    if (!rawKids || rawKids.length === 0) continue;
    const kids = rawKids.length > 1 ? rawKids.slice().sort(compareBranchChildren) : rawKids;
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const kid = kids[i]!;
      if (!seen.has(kid.id)) {
        stack.push({ topic: kid, depth: cur.depth + 1 });
      }
    }
  }
  return result;
}

/**
 * SuperMemo 18 `Process branch -> Priority -> Spread / Uniform`.
 */
export function planBranchReprioritize(
  orderedTopicIds: readonly string[],
  opts: { mode: 'uniform' | 'spread'; startPriority: number; endPriority?: number },
): ReprioritizeAssignment[] {
  const clampP = (v: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 70)));
  const start = clampP(opts.startPriority);
  const end = clampP(opts.endPriority ?? start);
  const n = orderedTopicIds.length;
  if (n === 0) return [];
  if (opts.mode === 'uniform' || n === 1) {
    return orderedTopicIds.map((topicId) => ({ topicId, priority: start }));
  }
  return orderedTopicIds.map((topicId, idx) => {
    const ratio = idx / (n - 1);
    const interpolated = start + (end - start) * ratio;
    return { topicId, priority: clampP(interpolated) };
  });
}

/**
 * SuperMemo 18 `Process branch -> Postpone`.
 * Smoothly shifts or spreads open topics in a branch forward by `1..days` days.
 */
export function planBranchPostpone(
  branchTopics: readonly Topic[],
  days: number,
  spread = true,
  nowMs = Date.now(),
): PostponeAssignment[] {
  const safeDays = Math.max(1, Math.min(365, Math.round(Number.isFinite(days) ? days : 3)));
  const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const eligible = branchTopics.filter((t) => !t.is_folder && t.status === 'open');
  if (eligible.length === 0) return [];
  return eligible.map((topic, idx) => {
    const shiftDays =
      !spread || eligible.length === 1
        ? safeDays
        : Math.max(
            1,
            Math.min(365, Math.round(1 + ((safeDays - 1) * idx) / (eligible.length - 1))),
          );
    const topicDueAt =
      typeof topic.due_at === 'number' && Number.isFinite(topic.due_at) ? topic.due_at : safeNowMs;
    const baseMs = Math.max(safeNowMs, topicDueAt);
    const rawNewDueAt = Math.round(baseMs + shiftDays * DAY_MS);
    const newDueAt = Number.isFinite(rawNewDueAt) ? rawNewDueAt : safeNowMs + shiftDays * DAY_MS;
    return {
      topicId: topic.id,
      shiftDays,
      newDueAt,
    };
  });
}

/**
 * Lists all valid move targets for SuperMemo `Shift+Ctrl+V` (Move node to new location),
 * strictly excluding `movingId` and all of its descendants to guarantee an acyclic tree.
 */
export function listValidMoveTargets(
  topics: readonly Topic[],
  movingId: string,
): MoveTargetOption[] {
  const forbidden = new Set(collectBranchWithDepth(movingId, topics).map((e) => e.topic.id));
  const byParent = new Map<string | null, Topic[]>();
  const allIds = new Set(topics.map((t) => t.id));
  for (const t of topics) {
    const p = t.parent_id && allIds.has(t.parent_id) ? t.parent_id : null;
    const list = byParent.get(p) ?? [];
    list.push(t);
    byParent.set(p, list);
  }

  const options: MoveTargetOption[] = [
    {
      id: null,
      title: '知识库根目录 (Root)',
      pathLabel: '知识库根目录',
      depth: 0,
      isFolder: true,
      isConcept: false,
    },
  ];

  const visited = new Set<string>();
  const stack: Array<{ topic: Topic; depth: number; parentPath: string }> = [];

  const pushChildren = (parentId: string | null, depth: number, parentPath: string) => {
    const rawKids = byParent.get(parentId);
    if (!rawKids || rawKids.length === 0) return;
    const kids = rawKids.length > 1 ? rawKids.slice().sort(compareMoveTargets) : rawKids;
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const child = kids[i]!;
      if (forbidden.has(child.id) || visited.has(child.id)) continue;
      stack.push({ topic: child, depth, parentPath });
    }
  };

  pushChildren(null, 1, '');

  while (stack.length > 0) {
    const cur = stack.pop()!;
    const { topic: child, depth, parentPath } = cur;
    if (forbidden.has(child.id) || visited.has(child.id)) continue;
    visited.add(child.id);
    const pathLabel = parentPath ? `${parentPath} / ${child.title}` : child.title;
    options.push({
      id: child.id,
      title: child.title,
      pathLabel,
      depth,
      isFolder: Boolean(child.is_folder),
      isConcept: Boolean(child.is_concept),
    });
    pushChildren(child.id, depth + 1, pathLabel);
  }

  return options;
}

/**
 * Derive a concise child-topic title from extracted text, falling back to `<parentTitle> · 摘录`.
 */
export function deriveChildExtractTitle(text: string, parentTitle: string): string {
  const clean = text.replace(/[#>*`\[\]]/g, '').replace(/\s+/g, ' ').trim();
  const firstSentence = clean.split(/[。！？.!?\n]/)[0]?.trim() || clean;
  const trimmed = firstSentence.slice(0, 32).trim();
  return trimmed ? `${trimmed}${firstSentence.length > 32 ? '…' : ''}` : `${parentTitle} · 摘录`;
}
