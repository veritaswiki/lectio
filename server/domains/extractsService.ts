import { deriveChildExtractTitle } from '../../shared/knowledgeTree.ts';
import { parseClozeCards } from '../../shared/parser.ts';
import type {
  Card,
  DocBlock,
  Extract,
  ExtractStatus,
  Topic,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapExtractRow,
  uid,
  type ExtractBlockIndexRow,
  type ExtractRow,
  type ExtractWithCountRow,
  type MaxOrdRow,
  type TopicRow,
} from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { createCard } from './cardsService.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  captureWikiLinks,
  recordUndoAction,
  softDeleteEntity,
  withUndoSuppressed,
  type TableSnapshot,
} from './safetyService.ts';
import { createTopic, ensureBlocks, readBlocks } from './topicsService.ts';

/**
 * 摘录落点兜底：调用方没给下标也没给 uid 时，用摘录文字去正文里找它出自哪一段。
 */
export function guessBlockOf(
  blocks: readonly DocBlock[],
  extractText: string,
  body: string,
): DocBlock | null {
  const needle = extractText.replace(/\s+/g, '').toLowerCase();
  if (!needle) return null;

  for (const b of blocks) {
    if (b.text.replace(/\s+/g, '').toLowerCase().includes(needle)) return b;
  }
  for (const b of blocks) {
    const hay = b.text.replace(/\s+/g, '').toLowerCase();
    if (hay.length > 0 && needle.includes(hay)) return b;
  }

  void body;
  return blocks[0] ?? null;
}

export function blockOrdOf(ctx: StoreContext, extractId: string): number | null {
  const row = ctx.queryGet<ExtractBlockIndexRow>(
    'SELECT block_index FROM extracts WHERE id = ?',
    extractId,
  );
  return row ? Number(row.block_index) : null;
}

export function listExtracts(ctx: StoreContext, topicId?: string): Extract[] {
  if (topicId) {
    const rows = ctx.queryAll<ExtractWithCountRow>(
      `SELECT e.*, (SELECT COUNT(*) FROM cards c WHERE c.extract_id = e.id) AS card_count
       FROM extracts e
       WHERE e.topic_id = ? AND e.status != 'dropped'
       ORDER BY e.block_index ASC, e.ord ASC, e.created_at ASC`,
      topicId,
    );
    return rows.map(mapExtractRow);
  }

  const revision = ctx.cacheRevision();
  if (ctx.extractsCache && ctx.extractsCache.revision === revision) {
    return ctx.extractsCache.extracts.slice();
  }

  const cardCounts = new Map<string, number>();
  for (const r of ctx.queryAll<{ extract_id: string; c: number }>(
    'SELECT extract_id, COUNT(*) AS c FROM cards WHERE extract_id IS NOT NULL GROUP BY extract_id',
  )) {
    cardCounts.set(String(r.extract_id), Number(r.c));
  }

  const rows = ctx.queryAll<ExtractRow>(
    `SELECT * FROM extracts WHERE status != 'dropped' ORDER BY created_at DESC`,
  );
  const extracts = rows.map((row) =>
    mapExtractRow({
      ...row,
      card_count: cardCounts.get(String(row.id)) ?? 0,
    }),
  );
  ctx.extractsCache = { revision, extracts };
  return extracts.slice();
}

function getExtractById(ctx: StoreContext, id: string): Extract | null {
  const row = ctx.queryGet<ExtractWithCountRow>(
    `SELECT e.*, (SELECT COUNT(*) FROM cards c WHERE c.extract_id = e.id) AS card_count
     FROM extracts e WHERE e.id = ?`,
    id,
  );
  return row ? mapExtractRow(row) : null;
}

export async function createExtract(
  ctx: StoreContext,
  input: {
    topic_id: string;
    parent_extract_id?: string | null;
    text: string;
    note_annotation?: string | null;
    chars_offset?: number;
    block_index?: number;
    block_uid?: string | null;
    as_child_topic?: boolean;
    child_title?: string;
    priority?: number;
  },
): Promise<{ extract: Extract; auto_cards: Card[]; child_topic?: Topic }> {
  const topic = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', input.topic_id);
  if (!topic) throw new NotFoundError(`Topic not found: ${input.topic_id}`);
  const cleanText = input.text.trim();
  if (!cleanText) throw new ValidationError('Extract text cannot be empty');

  const now = Date.now();
  const id = uid('ext');

  ctx.inTransaction(() => {
    const sourceId = ctx.nextSeq('note_source', 1000);
    const maxOrdRow = ctx.queryGet<MaxOrdRow>(
      'SELECT COALESCE(MAX(ord), 0) AS m FROM extracts WHERE topic_id = ?',
      input.topic_id,
    );

    ensureBlocks(ctx, input.topic_id, topic.body);
    const blocks = readBlocks(ctx, input.topic_id);
    let blockUid = input.block_uid?.trim() || null;
    let blockIndex = input.block_index ?? 0;

    if (!blockUid) {
      const byOrd = blocks[input.block_index ?? -1];
      if (byOrd) {
        blockUid = byOrd.uid;
        blockIndex = byOrd.ord;
      } else {
        const guess = guessBlockOf(blocks, cleanText, topic.body);
        if (guess) {
          blockUid = guess.uid;
          blockIndex = guess.ord;
        }
      }
    } else {
      const hit = blocks.find((b) => b.uid === blockUid);
      if (hit) blockIndex = hit.ord;
    }

    ctx.execRun(
      `INSERT INTO extracts (
        id, numeric_source_id, topic_id, parent_extract_id, text, note_annotation,
        chars_offset, block_index, block_uid, ord, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      id,
      sourceId,
      input.topic_id,
      input.parent_extract_id ?? null,
      cleanText,
      input.note_annotation?.trim() || null,
      input.chars_offset ?? 0,
      blockIndex,
      blockUid,
      Number(maxOrdRow?.m ?? 0) + 1,
      now,
    );
    ctx.logEvent('extract_create', id, 0);
  });

  let childTopic: Topic | undefined;
  if (input.as_child_topic) {
    const childTitle = input.child_title?.trim() || deriveChildExtractTitle(cleanText, String(topic.title));
    const childBody = input.note_annotation?.trim()
      ? `${cleanText}\n\n> 批注：${input.note_annotation.trim()}`
      : cleanText;
    childTopic = createTopic(ctx, {
      title: childTitle,
      body: childBody,
      source_kind: topic.source_kind,
      source_path: null,
      reference: topic.reference || `摘自：${topic.title}`,
      priority: input.priority ?? Math.min(100, Number(topic.priority) + 5),
      a_factor: Number(topic.a_factor),
      parent_id: input.topic_id,
    });
    ctx.execRun(`UPDATE extracts SET status = 'promoted' WHERE id = ?`, id);
  }

  const clozes = parseClozeCards(cleanText);
  let autoCards: Card[] = [];
  if (clozes.length > 0) {
    const res = await createCard(ctx, {
      topic_id: childTopic?.id ?? input.topic_id,
      extract_id: id,
      kind: 'cloze',
      front: cleanText,
    });
    autoCards = res.cards;
  }

  ctx.scheduleVaultSync();
  const extract = getExtractById(ctx, id)!;
  return childTopic
    ? { extract, auto_cards: autoCards, child_topic: childTopic }
    : { extract, auto_cards: autoCards };
}

/**
 * SuperMemo 知识树摘录升级：把侧边栏摘录提升为父主题下的独立子主题（继承出处与略高优先级，进入渐进阅读队列）。
 */
export function promoteExtractToTopic(
  ctx: StoreContext,
  extractId: string,
  opts?: { title?: string; priority?: number },
): { extract: Extract; child_topic: Topic } {
  const existing = ctx.queryGet<ExtractRow>('SELECT * FROM extracts WHERE id = ?', extractId);
  if (!existing) throw new NotFoundError(`Extract not found: ${extractId}`);
  const parent = ctx.queryGet<TopicRow>('SELECT * FROM topics WHERE id = ?', existing.topic_id);
  if (!parent) throw new NotFoundError(`Topic not found: ${existing.topic_id}`);

  const title = opts?.title?.trim() || deriveChildExtractTitle(String(existing.text), String(parent.title));
  const body = existing.note_annotation
    ? `${existing.text}\n\n> 批注：${existing.note_annotation}`
    : String(existing.text);

  const beforeSnap = captureSingleTableSnapshot(ctx, 'extracts', [extractId]);
  const childTopic = withUndoSuppressed(ctx, () => {
    const created = createTopic(ctx, {
      title,
      body,
      source_kind: parent.source_kind,
      source_path: null,
      reference: parent.reference || `摘自：${parent.title}`,
      priority: opts?.priority ?? Math.min(100, Number(parent.priority) + 5),
      a_factor: Number(parent.a_factor),
      parent_id: String(parent.id),
    });
    ctx.execRun(`UPDATE extracts SET status = 'promoted' WHERE id = ?`, extractId);
    return created;
  });

  const afterSnap: TableSnapshot = {
    tables: {
      extracts: captureRowsByColumn(ctx, 'extracts', 'id', [extractId]),
      topics: captureRowsByColumn(ctx, 'topics', 'id', [childTopic.id]),
      topic_blocks: captureRowsByColumn(ctx, 'topic_blocks', 'topic_id', [childTopic.id]),
      wiki_links: captureWikiLinks(ctx, 'topic', [childTopic.id]),
    },
  };
  recordUndoAction(ctx, {
    action_type: 'extract_promote',
    label: '提升摘录为子主题',
    entity_type: 'extract',
    entity_id: extractId,
    before: beforeSnap,
    after: afterSnap,
  });
  ctx.scheduleVaultSync();
  return {
    extract: getExtractById(ctx, extractId)!,
    child_topic: childTopic,
  };
}

export function updateExtract(
  ctx: StoreContext,
  id: string,
  patch: Partial<{ text: string; note_annotation: string | null; status: ExtractStatus }>,
): Extract {
  const existing = ctx.queryGet<ExtractRow>('SELECT * FROM extracts WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Extract not found: ${id}`);

  const text = patch.text !== undefined ? patch.text.trim() || existing.text : existing.text;
  const noteAnnotation =
    patch.note_annotation !== undefined
      ? patch.note_annotation?.trim() || null
      : existing.note_annotation;
  const status = patch.status ?? existing.status;

  ctx.execRun(
    'UPDATE extracts SET text = ?, note_annotation = ?, status = ? WHERE id = ?',
    text,
    noteAnnotation,
    status,
    id,
  );
  ctx.scheduleVaultSync();
  return getExtractById(ctx, id)!;
}

export function deleteExtract(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<ExtractRow>('SELECT * FROM extracts WHERE id = ?', id);
  if (existing && existing.status !== 'dropped') {
    const parentTopic = ctx.queryGet<{ title: string }>(
      'SELECT title FROM topics WHERE id = ?',
      existing.topic_id,
    );
    const before = captureSingleTableSnapshot(ctx, 'extracts', [id]);
    const preview = String(existing.text).replace(/\s+/g, ' ').trim().slice(0, 64);
    softDeleteEntity(ctx, {
      entity_type: 'extract',
      entity_id: id,
      title: preview || '摘录',
      summary: existing.note_annotation
        ? `含批注 · ${String(existing.note_annotation).slice(0, 40)}`
        : '摘录片段',
      parent_hint: parentTopic ? String(parentTopic.title) : null,
      action_type: 'extract_delete',
      label: '丢弃摘录',
      before,
      executeDelete: () => {
        ctx.execRun(`UPDATE extracts SET status = 'dropped' WHERE id = ?`, id);
      },
      captureAfter: () => captureSingleTableSnapshot(ctx, 'extracts', [id]),
    });
  } else {
    ctx.execRun(`UPDATE extracts SET status = 'dropped' WHERE id = ?`, id);
  }
  ctx.scheduleVaultSync();
  return { deleted: id };
}
