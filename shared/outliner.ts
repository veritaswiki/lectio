import type { OutlinerNode } from './types.ts';

export interface OutlinerTreeItem {
  node: OutlinerNode;
  depth: number;
  hasChildren: boolean;
  childrenCount: number;
}

/**
 * Parse indented Markdown bullets/headings into a structured nested OutlinerNode list.
 */
export function parseMarkdownToOutliner(docId: string, markdown: string): OutlinerNode[] {
  const lines = markdown.split(/\r?\n/);
  const nodes: OutlinerNode[] = [];
  const stack: Array<{ indent: number; id: string }> = [];
  const ordCounters = new Map<string, number>();
  const now = Date.now();

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw.trim()) continue;
    let indent = 0;
    for (let c = 0; c < raw.length; c++) {
      if (raw[c] === ' ') indent += 1;
      else if (raw[c] === '\t') indent += 2;
      else break;
    }
    const cleanText = raw.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '');
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }
    const parentId = stack.length > 0 ? stack[stack.length - 1]!.id : null;
    const key = parentId ?? '__root__';
    const ord = ordCounters.get(key) ?? 0;
    ordCounters.set(key, ord + 1);

    const portalMatch = /^\(\(([a-zA-Z0-9_-]{4,64})\)\)$/.exec(cleanText);
    const id = `rem_${docId.slice(-6)}_${i + 1}`;
    nodes.push({
      id,
      doc_id: docId,
      parent_id: parentId,
      ord,
      text: cleanText,
      collapsed: false,
      portal_target_id: portalMatch ? portalMatch[1]! : null,
      aliases: [],
      updated_at: now,
    });
    stack.push({ indent, id });
  }

  return nodes;
}

/**
 * Serialize a nested OutlinerNode tree back into clean indented Markdown bullets
 * so inline card sync (`::`, `>>`, `>>>`, `;;`, `<->`) works identically on outliner docs!
 */
export function serializeOutlinerToMarkdown(nodes: readonly OutlinerNode[]): string {
  const byParent = new Map<string | null, OutlinerNode[]>();
  for (const n of nodes) {
    const arr = byParent.get(n.parent_id) ?? [];
    arr.push(n);
    byParent.set(n.parent_id, arr);
  }
  for (const arr of byParent.values()) {
    arr.sort((a, b) => a.ord - b.ord);
  }

  const lines: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const pad = '  '.repeat(depth);
      const body = child.portal_target_id ? `((${child.portal_target_id}))` : child.text;
      lines.push(`${pad}- ${body}`);
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return lines.join('\n');
}

/**
 * Flatten visible nodes under an optional zoomed root node (`zoomRootId`).
 */
export function flattenVisibleOutliner(
  nodes: readonly OutlinerNode[],
  zoomRootId: string | null = null,
): OutlinerTreeItem[] {
  const byParent = new Map<string | null, OutlinerNode[]>();
  for (const n of nodes) {
    const arr = byParent.get(n.parent_id) ?? [];
    arr.push(n);
    byParent.set(n.parent_id, arr);
  }
  for (const arr of byParent.values()) {
    arr.sort((a, b) => a.ord - b.ord);
  }

  const out: OutlinerTreeItem[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const list = byParent.get(parentId) ?? [];
    for (const node of list) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const kids = byParent.get(node.id) ?? [];
      out.push({
        node,
        depth,
        hasChildren: kids.length > 0,
        childrenCount: kids.length,
      });
      if (!node.collapsed && kids.length > 0) {
        walk(node.id, depth + 1);
      }
    }
  };
  walk(zoomRootId, 0);
  // Invariant I2: never collapse a non-empty document into a 0-row leaf black hole.
  if (out.length === 0 && zoomRootId !== null && nodes.length > 0) {
    const zoomedNode = nodes.find((n) => n.id === zoomRootId);
    if (zoomedNode) {
      out.push({
        node: zoomedNode,
        depth: 0,
        hasChildren: false,
        childrenCount: 0,
      });
    } else {
      walk(null, 0);
    }
  }
  return out;
}

/** Compute ancestor breadcrumb trail from root down to `zoomRootId`. */
export function getZoomBreadcrumb(
  nodes: readonly OutlinerNode[],
  zoomRootId: string | null,
): OutlinerNode[] {
  if (!zoomRootId) return [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const trail: OutlinerNode[] = [];
  const seen = new Set<string>();
  let cur: OutlinerNode | undefined = byId.get(zoomRootId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    trail.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return trail;
}

/** Indent a node under its immediate previous sibling (Tab key in RemNote). */
export function indentOutlinerNode(nodes: readonly OutlinerNode[], nodeId: string): OutlinerNode[] {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) return [...nodes];
  const siblings = nodes
    .filter((n) => n.parent_id === target.parent_id)
    .sort((a, b) => a.ord - b.ord);
  const idx = siblings.findIndex((s) => s.id === nodeId);
  if (idx <= 0) return [...nodes];
  const newParent = siblings[idx - 1]!;
  const newParentKids = nodes.filter((n) => n.parent_id === newParent.id);
  const maxOrd = newParentKids.reduce((m, k) => Math.max(m, k.ord), -1);
  return nodes.map((n) => {
    if (n.id === nodeId) {
      return { ...n, parent_id: newParent.id, ord: maxOrd + 1, updated_at: Date.now() };
    }
    if (n.id === newParent.id && n.collapsed) {
      return { ...n, collapsed: false };
    }
    return n;
  });
}

/** Outdent a node to become the next sibling of its current parent (Shift+Tab in RemNote). */
export function outdentOutlinerNode(nodes: readonly OutlinerNode[], nodeId: string): OutlinerNode[] {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target || !target.parent_id) return [...nodes];
  const parent = nodes.find((n) => n.id === target.parent_id);
  if (!parent) return [...nodes];
  const grandParentId = parent.parent_id;
  const uncles = nodes
    .filter((n) => n.parent_id === grandParentId)
    .sort((a, b) => a.ord - b.ord);
  const parentIdx = uncles.findIndex((u) => u.id === parent.id);
  const newOrd = parentIdx >= 0 ? parent.ord + 0.5 : uncles.length;

  const updated = nodes.map((n) =>
    n.id === nodeId
      ? { ...n, parent_id: grandParentId, ord: newOrd, updated_at: Date.now() }
      : n,
  );
  // Normalize sibling ords under grandParentId
  const reordered = updated
    .filter((n) => n.parent_id === grandParentId)
    .sort((a, b) => a.ord - b.ord);
  const ordMap = new Map(reordered.map((n, idx) => [n.id, idx]));
  return updated.map((n) => (ordMap.has(n.id) ? { ...n, ord: ordMap.get(n.id)! } : n));
}
