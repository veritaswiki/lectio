/**
 * Wave H4 / R3 — Backend structured `{{[[query]]}}` execution service for `POST /api/subset/query`.
 */

import {
  evaluateStructuredQuery,
  parseStructuredQuery,
  type QueryEvaluatableItem,
  type StructuredQueryAst,
} from '../../shared/structuredQuery.ts';
import type { Card, OutlinerNode } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { ValidationError } from '../errors.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';

interface OutlinerBlockRow {
  id: string;
  doc_id: string;
  parent_id: string | null;
  ord: number;
  text: string;
  collapsed: number;
  portal_target_id: string | null;
  aliases: string;
  updated_at: number;
}

export interface StructuredQueryBlockHit {
  block: OutlinerNode;
  linked_card_ids: string[];
  has_due_card: boolean;
  min_recall: number | null;
}

export interface StructuredQueryResult {
  target: 'query';
  query: string;
  ast: StructuredQueryAst;
  blocks: StructuredQueryBlockHit[];
  cards: Card[];
  count: number;
}

function mapRowToNode(r: OutlinerBlockRow): OutlinerNode {
  return {
    id: String(r.id),
    doc_id: String(r.doc_id),
    parent_id: r.parent_id ? String(r.parent_id) : null,
    ord: Number(r.ord ?? 0),
    text: String(r.text ?? ''),
    collapsed: Boolean(r.collapsed),
    portal_target_id: r.portal_target_id ? String(r.portal_target_id) : null,
    aliases: String(r.aliases ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    updated_at: Number(r.updated_at),
  };
}

export async function runStructuredQuery(
  ctx: StoreContext,
  input: { query: string; limit?: number; now_ms?: number },
): Promise<StructuredQueryResult> {
  const nowMs =
    typeof input.now_ms === 'number' && Number.isFinite(input.now_ms)
      ? input.now_ms
      : Date.now();
  const limit = Math.max(1, Math.min(200, Math.round(input.limit ?? 80)));
  const parsed = parseStructuredQuery(input.query, nowMs);
  if (!parsed.ok) {
    throw new ValidationError(`结构化查询语法错误: ${parsed.error}`);
  }

  const allCards = await listCardsWithLiveRecall(ctx, nowMs);
  const blockRows = ctx.queryAll<OutlinerBlockRow>(
    'SELECT * FROM outliner_blocks ORDER BY updated_at DESC',
  );

  // Index active cards by doc_id (note_id / topic_id) and block_uid
  const cardsByDoc = new Map<string, Card[]>();
  const cardsByBlockUid = new Map<string, Card[]>();
  for (const card of allCards) {
    if (card.suspended) continue;
    const docKey = card.note_id ?? card.topic_id;
    if (docKey) {
      const list = cardsByDoc.get(docKey) ?? [];
      list.push(card);
      cardsByDoc.set(docKey, list);
    }
    if (card.block_uid) {
      const list = cardsByBlockUid.get(card.block_uid) ?? [];
      list.push(card);
      cardsByBlockUid.set(card.block_uid, list);
    }
  }

  const matchedBlocks: StructuredQueryBlockHit[] = [];
  const matchedCardMap = new Map<string, Card>();

  for (const row of blockRows) {
    const node = mapRowToNode(row);
    // Avoid self-matching query blocks
    if (/\{\{\s*(?:\[\[query\]\]|query)\s*:/i.test(node.text)) continue;

    const linked = [
      ...(cardsByBlockUid.get(node.id) ?? []),
      ...(cardsByDoc.get(node.doc_id) ?? []),
    ];
    const dedupLinked = Array.from(new Map(linked.map((c) => [c.id, c])).values());
    let earliestDue: number | null = null;
    let minRecall: number | null = null;
    for (const c of dedupLinked) {
      if (earliestDue === null || c.due_at < earliestDue) earliestDue = c.due_at;
      const r = c.rwkv_recall ?? c.fsrs_retrievability;
      if (typeof r === 'number' && Number.isFinite(r)) {
        if (minRecall === null || r < minRecall) minRecall = r;
      }
    }

    const evalItem: QueryEvaluatableItem = {
      id: node.id,
      text: node.text,
      updatedAtMs: node.updated_at,
      dueAtMs: earliestDue,
      recall: minRecall,
      fsrsRetrievability: minRecall,
      suspended: false,
    };

    if (evaluateStructuredQuery(parsed.ast, evalItem, nowMs)) {
      matchedBlocks.push({
        block: node,
        linked_card_ids: dedupLinked.map((c) => c.id),
        has_due_card: earliestDue !== null && earliestDue <= nowMs,
        min_recall: minRecall,
      });
      for (const c of dedupLinked) {
        matchedCardMap.set(c.id, c);
      }
      if (matchedBlocks.length >= limit) break;
    }
  }

  // Also evaluate cards directly so pure card-level queries (e.g. `{and: #neuro fsrs:due}`) return cards even without outliner blocks
  for (const card of allCards) {
    if (card.suspended) continue;
    const evalCard: QueryEvaluatableItem = {
      id: card.id,
      text: `${card.front}\n${card.back}`,
      updatedAtMs: card.created_at,
      createdAtMs: card.created_at,
      dueAtMs: card.due_at,
      recall: card.rwkv_recall ?? card.fsrs_retrievability,
      fsrsRetrievability: card.fsrs_retrievability,
      suspended: Boolean(card.suspended),
    };
    if (evaluateStructuredQuery(parsed.ast, evalCard, nowMs)) {
      matchedCardMap.set(card.id, card);
    }
  }

  const cards = Array.from(matchedCardMap.values())
    .sort((a, b) => {
      const ra = a.reps === 0 ? 1.5 : (a.rwkv_recall ?? a.fsrs_retrievability ?? 1.2);
      const rb = b.reps === 0 ? 1.5 : (b.rwkv_recall ?? b.fsrs_retrievability ?? 1.2);
      return ra - rb || a.due_at - b.due_at;
    })
    .slice(0, limit);

  return {
    target: 'query',
    query: input.query,
    ast: parsed.ast,
    blocks: matchedBlocks,
    cards,
    count: matchedBlocks.length + cards.length,
  };
}
