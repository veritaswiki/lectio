import { parseExternalKnowledgeBundle, type ImportedCardItem } from '../../shared/importers.ts';
import { parseClozeCards } from '../../shared/parser.ts';
import type { CardKind, ExternalImportResult, ReviewRating } from '../../shared/types.ts';
import { MAX_EXTERNAL_BUNDLE_BYTES } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow } from '../db/rows.ts';
import { ValidationError } from '../errors.ts';
import { createCardsBatch, listCardsWithLiveRecall } from './cardsService.ts';
import { rebuildEngine } from './engineService.ts';
import { createExtract } from './extractsService.ts';
import { getOrCreateDeviceId } from './semanticAndSyncService.ts';
import { createTopic } from './topicsService.ts';

function expectedCreatedCardCount(kind: CardKind, front: string): number {
  if (kind === 'cloze' || kind === 'vocab') {
    return Math.max(1, parseClozeCards(front).length);
  }
  return 1;
}

function sanitizeImportRating(raw: unknown): ReviewRating {
  if (raw === undefined || raw === null || raw === '') return 3;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 3;
  return Math.max(1, Math.min(4, Math.round(n))) as ReviewRating;
}

function sanitizeImportDurationMs(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 3500;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 3500;
  return Math.max(250, Math.min(120_000, Math.round(n)));
}

function sanitizeImportReviewedAt(raw: unknown, fallbackTs: number): number {
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed);
    }
  }
  return Number.isFinite(fallbackTs) && fallbackTs > 0 ? Math.round(fallbackTs) : Date.now();
}

function normalizeImportedCardRow(r: CardRow): CardRow {
  return {
    ...r,
    id: String(r.id),
    numeric_id: Number(r.numeric_id),
    state: Number(r.state),
    due_at: Number(r.due_at),
    stability: r.stability !== null && r.stability !== undefined ? Number(r.stability) : null,
    difficulty: r.difficulty !== null && r.difficulty !== undefined ? Number(r.difficulty) : null,
    reps: Number(r.reps),
    lapses: Number(r.lapses),
    learning_steps: Number(r.learning_steps),
    scheduled_days: Number(r.scheduled_days),
    last_review_at:
      r.last_review_at !== null && r.last_review_at !== undefined ? Number(r.last_review_at) : null,
    created_at: Number(r.created_at),
  };
}

export async function importExternalBundle(
  ctx: StoreContext,
  input: { content: string; filename?: string; parent_id?: string | null },
): Promise<ExternalImportResult> {
  const raw = input.content ?? '';
  if (!raw.trim()) throw new ValidationError('导入内容不能为空');
  if (Buffer.byteLength(raw, 'utf8') > MAX_EXTERNAL_BUNDLE_BYTES) {
    throw new ValidationError(`导入文件超过 ${Math.round(MAX_EXTERNAL_BUNDLE_BYTES / (1024 * 1024))}MB 限制`);
  }

  const parsed = parseExternalKnowledgeBundle(raw, input.filename ?? '');
  const warnings = [...parsed.warnings];
  let createdTopics = 0;
  let createdExtracts = 0;
  let createdCards = 0;
  let importedRevlogs = 0;

  if (parsed.format === 'kindle-clippings') {
    for (const book of parsed.books) {
      const bodyLines = [
        book.author ? `> 作者：${book.author}` : '',
        `> 来源：Kindle My Clippings（共 ${book.highlights.length} 条高亮）`,
        '',
        ...book.highlights.flatMap((h, i) => [
          `### 摘录 ${i + 1}${h.location ? ` · ${h.location}` : ''}`,
          h.text,
          '',
        ]),
      ].filter((l, idx) => idx > 0 || l.length > 0);

      const topic = createTopic(ctx, {
        title: book.title,
        body: bodyLines.join('\n'),
        source_kind: 'file',
        parent_id: input.parent_id ?? null,
        reference: book.author ? `Kindle · ${book.author}` : 'Kindle Clippings',
        priority: 72,
      });
      createdTopics += 1;

      for (const h of book.highlights.slice(0, 60)) {
        await createExtract(ctx, {
          topic_id: topic.id,
          text: h.text,
          note_annotation: h.location || undefined,
        });
        createdExtracts += 1;
      }
    }
  } else {

    const items = parsed.cards.slice(0, 1000);
    const deckTopicMap = new Map<string, string>();
    const batchInputs: Array<{
      topic_id: string;
      kind: CardKind;
      front: string;
      back: string;
    }> = [];
    const revlogPlans: Array<{
      cardIndex: number;
      revlog: NonNullable<ImportedCardItem['revlog']>;
    }> = [];

    let cardOffset = 0;
    for (const item of items) {
      let topicId = deckTopicMap.get(item.deck_name);
      if (!topicId) {
        const topic = createTopic(ctx, {
          title: item.deck_name,
          body: `从外部 ${parsed.format} 牌组导入的记忆卡集合。`,
          source_kind: 'file',
          parent_id: input.parent_id ?? null,
          reference: input.filename || parsed.format,
          priority: 70,
        });
        topicId = topic.id;
        deckTopicMap.set(item.deck_name, topicId);
        createdTopics += 1;
      }

      batchInputs.push({
        topic_id: topicId,
        kind: item.kind,
        front: item.front,
        back: item.back,
      });

      if (item.revlog && item.revlog.length > 0) {
        revlogPlans.push({ cardIndex: cardOffset, revlog: item.revlog });
      }
      cardOffset += expectedCreatedCardCount(item.kind, item.front);
    }

    const res = await createCardsBatch(ctx, batchInputs);
    createdCards = res.cards.length;

    if (revlogPlans.length > 0) {
      ctx.inTransaction(() => {
        const selectCard = ctx.stmt('SELECT * FROM cards WHERE id = ?');
        const insertRevlog = ctx.stmt(
          `INSERT INTO review_log (
            id, card_id, numeric_card_id, rating, duration_ms,
            state_before, due_before, stability_before, difficulty_before,
            reps_before, lapses_before, learning_steps_before, scheduled_days_before,
            last_review_before, pre_rwkv_recall, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        );
        const updateCardFsrs = ctx.stmt(
          `UPDATE cards SET
            state = ?, due_at = ?, stability = ?, difficulty = ?,
            reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ?
           WHERE id = ?`,
        );

        for (const plan of revlogPlans) {
          const firstCard = res.cards[plan.cardIndex];
          if (!firstCard) continue;
          const fetched = selectCard.get(firstCard.id) as unknown as CardRow | undefined;
          if (!fetched) continue;

          const cardRow = normalizeImportedCardRow(fetched);
          const orderedRevlog = plan.revlog
            .map((rv, index) => ({
              index,
              rating: sanitizeImportRating(rv.rating),
              duration_ms: sanitizeImportDurationMs(rv.duration_ms),
              reviewed_at: sanitizeImportReviewedAt(rv.reviewed_at, cardRow.created_at),
            }))
            .sort((a, b) =>
              a.reviewed_at !== b.reviewed_at ? a.reviewed_at - b.reviewed_at : a.index - b.index,
            );

          for (const rv of orderedRevlog) {
            const reviewedAt = Math.max(rv.reviewed_at, cardRow.last_review_at ?? 0);
            const fsrsOutcome = ctx.engine.evaluateFsrs(
              cardRow,
              rv.rating,
              reviewedAt,
              rv.duration_ms,
              null,
            );
            const fsrsAfter = fsrsOutcome.card;
            const nextDueAt = fsrsAfter.due.getTime();
            const reviewId = ctx.nextSeq('review', 100);
            insertRevlog.run(
              reviewId,
              cardRow.id,
              cardRow.numeric_id,
              rv.rating,
              rv.duration_ms,
              cardRow.state,
              cardRow.due_at,
              cardRow.stability,
              cardRow.difficulty,
              cardRow.reps,
              cardRow.lapses,
              cardRow.learning_steps,
              cardRow.scheduled_days,
              cardRow.last_review_at,
              reviewedAt,
            );
            cardRow.state = fsrsAfter.state;
            cardRow.due_at = nextDueAt;
            cardRow.stability = fsrsAfter.stability;
            cardRow.difficulty = fsrsAfter.difficulty;
            cardRow.reps = fsrsAfter.reps;
            cardRow.lapses = fsrsAfter.lapses;
            cardRow.learning_steps = fsrsAfter.learning_steps;
            cardRow.scheduled_days = fsrsAfter.scheduled_days;
            cardRow.last_review_at = reviewedAt;
            importedRevlogs += 1;
          }

          updateCardFsrs.run(
            cardRow.state,
            cardRow.due_at,
            cardRow.stability,
            cardRow.difficulty,
            cardRow.reps,
            cardRow.lapses,
            cardRow.learning_steps,
            cardRow.scheduled_days,
            cardRow.last_review_at,
            cardRow.id,
          );
        }
      });
    }

    if (importedRevlogs > 0) {
      try {
        await rebuildEngine(ctx);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        warnings.push(`记忆引擎重放失败，已保留 FSRS-6 调度状态：${detail}`);
      }
    }
  }

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();

  return {
    format: parsed.format,
    created_topics: createdTopics,
    created_extracts: createdExtracts,
    created_cards: createdCards,
    imported_revlogs: importedRevlogs,
    warnings,
  };
}

export async function exportFullBundleJson(ctx: StoreContext): Promise<string> {
  const cards = await listCardsWithLiveRecall(ctx);
  const revlogs = ctx.queryAll<{
    card_id: string;
    rating: number;
    duration_ms: number;
    reviewed_at: number;
  }>('SELECT card_id, rating, duration_ms, reviewed_at FROM review_log ORDER BY reviewed_at ASC');

  const revByCard = new Map<string, Array<{ rating: number; duration_ms: number; reviewed_at: number }>>();
  for (const r of revlogs) {
    const cid = String(r.card_id);
    const list = revByCard.get(cid);
    const entry = {
      rating: Number(r.rating),
      duration_ms: Number(r.duration_ms),
      reviewed_at: Number(r.reviewed_at),
    };
    if (list) list.push(entry);
    else revByCard.set(cid, [entry]);
  }

  return JSON.stringify(
    {
      format: 'lectio-deck-bundle-v1',
      exported_at: Date.now(),
      device_id: getOrCreateDeviceId(ctx),
      deck_name: 'Lectio Export',
      cards: cards.map((c) => ({
        id: c.id,
        numeric_id: c.numeric_id,
        kind: c.kind,
        deck_name: c.deck_name,
        front: c.front,
        back: c.back,
        revlog: revByCard.get(c.id) ?? [],
      })),
    },
    null,
    2,
  );
}
