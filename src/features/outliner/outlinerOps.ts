/**
 * Lectio Wave H3/R1 Outliner — Pure Tree Operations, Template Expansion & Branch Review Helpers
 */

import { serializeOutlinerToMarkdown } from '../../../shared/outliner.ts';
import { parseRoamAttributes, type ParsedRoamAttribute } from '../../../shared/parser.ts';
import type { Card, OutlinerNode } from '../../../shared/types.ts';
import { OUTLINER_UNDO_LIMIT, type OutlinerTemplateItem } from './outlinerTypes.ts';

let localNodeSeq = 0;

export function createOutlinerNodeId(docId: string): string {
  localNodeSeq += 1;
  return `rem_${docId.slice(-6)}_${Date.now().toString(36)}_${localNodeSeq}`;
}

export function ensureNonEmptyNodes(
  docId: string,
  nodes: readonly OutlinerNode[],
): OutlinerNode[] {
  if (nodes.length > 0) return [...nodes];
  return [
    {
      id: createOutlinerNodeId(docId),
      doc_id: docId,
      parent_id: null,
      ord: 0,
      text: '',
      collapsed: false,
      portal_target_id: null,
      aliases: [],
      updated_at: Date.now(),
    },
  ];
}

export function pushUndo(
  stack: readonly OutlinerNode[][],
  prevNodes: OutlinerNode[],
): OutlinerNode[][] {
  const next = [...stack, prevNodes];
  return next.length > OUTLINER_UNDO_LIMIT ? next.slice(next.length - OUTLINER_UNDO_LIMIT) : next;
}

export function normalizeSiblingOrders(
  nodes: readonly OutlinerNode[],
  parentId: string | null,
): OutlinerNode[] {
  const siblings = nodes
    .filter((n) => n.parent_id === parentId)
    .sort((a, b) => a.ord - b.ord);
  const ordById = new Map(siblings.map((n, idx) => [n.id, idx]));
  return nodes.map((n) => (ordById.has(n.id) ? { ...n, ord: ordById.get(n.id)! } : n));
}

export function insertNodeAfter(
  docId: string,
  nodes: readonly OutlinerNode[],
  targetId: string,
  explicitId?: string,
): { nodes: OutlinerNode[]; createdId: string } {
  const target = nodes.find((n) => n.id === targetId);
  const now = Date.now();
  const createdId = explicitId ?? createOutlinerNodeId(docId);

  if (!target) {
    const rootSiblings = nodes.filter((n) => n.parent_id === null);
    const created: OutlinerNode = {
      id: createdId,
      doc_id: docId,
      parent_id: null,
      ord: rootSiblings.length,
      text: '',
      collapsed: false,
      portal_target_id: null,
      aliases: [],
      updated_at: now,
    };
    return { nodes: [...nodes, created], createdId };
  }

  const children = nodes.filter((n) => n.parent_id === target.id);
  const insertAsFirstChild = children.length > 0 && !target.collapsed;
  const parentId = insertAsFirstChild ? target.id : target.parent_id;
  const insertOrd = insertAsFirstChild ? -0.5 : target.ord + 0.5;

  const created: OutlinerNode = {
    id: createdId,
    doc_id: docId,
    parent_id: parentId,
    ord: insertOrd,
    text: '',
    collapsed: false,
    portal_target_id: null,
    aliases: [],
    updated_at: now,
  };
  return {
    nodes: normalizeSiblingOrders([...nodes, created], parentId),
    createdId,
  };
}

export function applyTemplateAtNode(
  docId: string,
  nodes: readonly OutlinerNode[],
  nodeId: string,
  triggerIndex: number,
  template: OutlinerTemplateItem,
): { nodes: OutlinerNode[]; focusId: string } {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target || template.lines.length === 0) {
    return { nodes: [...nodes], focusId: nodeId };
  }
  const now = Date.now();
  const prefix = target.text.slice(0, Math.max(0, triggerIndex)).trimEnd();
  const firstLine = template.lines[0]!.trim();
  const firstText = prefix ? `${prefix} ${firstLine}` : firstLine;

  const created: OutlinerNode[] = [];
  let ordCursor = target.ord + 0.1;
  let lastTopId = target.id;
  let childOrd = 0;

  for (let i = 1; i < template.lines.length; i += 1) {
    const rawLine = template.lines[i]!;
    const isIndented = /^\s+/.test(rawLine);
    const clean = rawLine.trim().replace(/^[-*+]\s+/, '');
    const id = createOutlinerNodeId(docId);
    if (isIndented) {
      created.push({
        id,
        doc_id: docId,
        parent_id: lastTopId,
        ord: childOrd,
        text: clean,
        collapsed: false,
        portal_target_id: null,
        aliases: [],
        updated_at: now,
      });
      childOrd += 1;
    } else {
      created.push({
        id,
        doc_id: docId,
        parent_id: target.parent_id,
        ord: ordCursor,
        text: clean,
        collapsed: false,
        portal_target_id: null,
        aliases: [],
        updated_at: now,
      });
      ordCursor += 0.1;
      lastTopId = id;
      childOrd = 0;
    }
  }

  const updated = nodes.map((n) =>
    n.id === nodeId ? { ...n, text: firstText, collapsed: false, updated_at: now } : n,
  );
  const merged = normalizeSiblingOrders([...updated, ...created], target.parent_id);
  return { nodes: merged, focusId: created[0]?.id ?? nodeId };
}

/** Collect a node and all of its descendant nodes. */
export function collectSubtreeNodes(
  nodes: readonly OutlinerNode[],
  rootId: string | null,
): OutlinerNode[] {
  if (!rootId) return [...nodes];
  const byParent = new Map<string | null, OutlinerNode[]>();
  for (const n of nodes) {
    const arr = byParent.get(n.parent_id) ?? [];
    arr.push(n);
    byParent.set(n.parent_id, arr);
  }
  const root = nodes.find((n) => n.id === rootId);
  if (!root) return [];
  const out: OutlinerNode[] = [];
  const visited = new Set<string>();
  const walk = (node: OutlinerNode) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    out.push(node);
    const kids = byParent.get(node.id) ?? [];
    for (const k of kids) walk(k);
  };
  walk(root);
  return out;
}

/** Extract all Roam `Key:: Val` attributes present in the current outliner tree. */
export function extractOutlinerAttributes(nodes: readonly OutlinerNode[]): ParsedRoamAttribute[] {
  return parseRoamAttributes(serializeOutlinerToMarkdown(nodes));
}

/** Match flashcards belonging to a zoomed outliner branch for scoped review. */
export function matchBranchCards(
  nodes: readonly OutlinerNode[],
  zoomRootId: string | null,
  docId: string,
  cards: readonly Card[],
): Card[] {
  const branchNodes = collectSubtreeNodes(nodes, zoomRootId);
  const docCards = cards.filter((c) => c.note_id === docId || c.topic_id === docId);
  if (!zoomRootId) return docCards;
  const branchCorpus = branchNodes.map((n) => n.text.toLowerCase()).join('\n');
  const matched = docCards.filter((c) => {
    const back = c.back.trim().toLowerCase();
    const front = c.front.trim().toLowerCase();
    return (
      (back.length >= 2 && branchCorpus.includes(back)) ||
      (front.length >= 2 && branchCorpus.includes(front))
    );
  });
  return matched.length > 0 ? matched : docCards;
}
