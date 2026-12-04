import { createEmptyCard } from 'ts-fsrs';
import { DAY_MS } from '../../shared/constants.ts';
import type { WorkspaceSnapshot } from '../../shared/types.ts';
import { normalizeWord } from '../../shared/vocab.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import { syncWikiLinksForSource } from '../db/wikiLinks.ts';
import { SYMBIOTE_TEXTBOOK } from '../textbook.ts';
import { toFsrsGrade } from './cardsService.ts';
import { rebuildEngine } from './engineService.ts';
import { guessBlockOf } from './extractsService.ts';
import { createNoteSync } from './notesService.ts';
import { readBlocks, syncBlocks } from './topicsService.ts';

export interface TextbookImportResult {
  snapshot: WorkspaceSnapshot;
  root_topic_id: string;
  added_topics: number;
  added_extracts: number;
  added_cards: number;
  added_notes: number;
  added_vocab: number;
}

interface SeedCounts {
  rootTopicId: string;
  addedTopics: number;
  addedExtracts: number;
  addedCards: number;
  addedNotes: number;
  addedVocab: number;
}

function insertTextbookItems(ctx: StoreContext, opts: { idempotent: boolean }): SeedCounts {
  const now = Date.now();
  const baseCreated = now - 7 * DAY_MS;
  const topicIds = new Map<string, { id: string; deckId: number; title: string }>();
  const extractIds = new Map<string, { id: string; sourceId: number; text: string }>();

  let addedTopics = 0;
  let addedExtracts = 0;
  let addedCards = 0;
  let addedNotes = 0;
  let addedVocab = 0;

  for (const t of SYMBIOTE_TEXTBOOK.topics) {
    const parentId = t.parentKey ? (topicIds.get(t.parentKey)?.id ?? null) : null;
    if (opts.idempotent) {
      const legacyTitle = t.title.replace(/Lectio/g, 'Symbiote');
      const existing = ctx.queryGet<{ id: string; numeric_deck_id: number; title: string }>(
        'SELECT id, numeric_deck_id, title FROM topics WHERE title = ? OR title = ? LIMIT 1',
        t.title,
        legacyTitle,
      );
      if (existing) {
        if (t.is_concept) {
          ctx.execRun('UPDATE topics SET is_concept = 1 WHERE id = ?', existing.id);
        }
        topicIds.set(t.key, {
          id: String(existing.id),
          deckId: Number(existing.numeric_deck_id),
          title: String(existing.title),
        });
        continue;
      }
    }

    const id = uid('top');
    const deckId = ctx.nextSeq('deck', 10);
    const isFolder = t.is_folder ? 1 : 0;
    const isConcept = t.is_concept ? 1 : 0;

    ctx.execRun(
      `INSERT INTO topics (
        id, numeric_deck_id, parent_id, title, body, source_kind, source_path,
        reference, is_folder, is_concept, tree_order,
        priority, a_factor, interval_days, due_at, read_offset, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'starter', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      deckId,
      parentId,
      t.title,
      t.body,
      t.reference,
      isFolder,
      isConcept,
      t.tree_order,
      t.priority,
      t.a_factor,
      t.interval_days,
      now - 3600_000,
      t.read_offset,
      baseCreated,
      baseCreated,
    );
    syncBlocks(ctx, id, t.body);
    if (!isFolder) {
      syncWikiLinksForSource(ctx.db, 'topic', id, t.body);
    }
    topicIds.set(t.key, { id, deckId, title: t.title });
    addedTopics += 1;
  }

  const rootTopicId = topicIds.get(SYMBIOTE_TEXTBOOK.rootKey)?.id ?? '';
  const defaultHookSeed = SYMBIOTE_TEXTBOOK.topics.find((t) => t.is_default_hook);
  const defaultHookId = defaultHookSeed ? (topicIds.get(defaultHookSeed.key)?.id ?? '') : rootTopicId;
  if (defaultHookId && (!opts.idempotent || !ctx.activeHookTopicId)) {
    ctx.setSetting('active_hook_topic_id', defaultHookId);
  }

  let ord = 1;
  for (const ex of SYMBIOTE_TEXTBOOK.extracts) {
    const t = topicIds.get(ex.topicKey);
    if (!t) continue;
    if (opts.idempotent) {
      const existing = ctx.queryGet<{ id: string; numeric_source_id: number; text: string }>(
        'SELECT id, numeric_source_id, text FROM extracts WHERE topic_id = ? AND text = ? LIMIT 1',
        t.id,
        ex.text,
      );
      if (existing) {
        extractIds.set(ex.key, {
          id: String(existing.id),
          sourceId: Number(existing.numeric_source_id),
          text: String(existing.text),
        });
        continue;
      }
    }

    const id = uid('ext');
    const sourceId = ctx.nextSeq('note_source', 1000);
    const blocks = readBlocks(ctx, t.id);
    const topicBody = SYMBIOTE_TEXTBOOK.topics.find((x) => x.key === ex.topicKey)?.body ?? '';
    const anchor = blocks[ex.block_index] ?? guessBlockOf(blocks, ex.text, topicBody);
    ctx.execRun(
      `INSERT INTO extracts (
        id, numeric_source_id, topic_id, parent_extract_id, text, note_annotation,
        chars_offset, block_index, block_uid, ord, status, created_at
      ) VALUES (?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, 'promoted', ?)`,
      id,
      sourceId,
      t.id,
      ex.text,
      ex.note_annotation,
      anchor ? anchor.ord : ex.block_index,
      anchor ? anchor.uid : null,
      ord++,
      baseCreated + 600_000,
    );
    extractIds.set(ex.key, { id, sourceId, text: ex.text });
    addedExtracts += 1;
  }

  const maxRevRow = ctx.queryGet<{ m: number }>('SELECT COALESCE(MAX(id), 0) AS m FROM review_log');
  let revSeq = Number(maxRevRow?.m ?? 0) + 1;

  for (const c of SYMBIOTE_TEXTBOOK.cards) {
    const t = topicIds.get(c.topicKey);
    if (!t) continue;
    if (opts.idempotent) {
      const existingCard = ctx.queryGet<{ id: string }>(
        'SELECT id FROM cards WHERE topic_id = ? AND front = ? LIMIT 1',
        t.id,
        c.front,
      );
      if (existingCard) continue;
    }

    const ex = c.extractKey ? extractIds.get(c.extractKey) : undefined;
    const cardId = uid('crd');
    const numericId = ctx.nextSeq('card', 101);
    const numericNoteId = ex ? ex.sourceId : ctx.nextSeq('note_source', 1000);
    const breadcrumb = ex ? `${t.title} ▸ 摘录` : t.title;
    const cardCreated = baseCreated + 900_000;

    let fsrsState = createEmptyCard(new Date(cardCreated));
    let dueAt = cardCreated;
    let lastReviewAt: number | null = null;

    ctx.execRun(
      `INSERT INTO cards (
        id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
        kind, cloze_index, sync_key, front, back, context_breadcrumb,
        state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
        last_review_at, suspended, created_at
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1, NULL, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
      cardId,
      numericId,
      t.id,
      ex?.id ?? null,
      numericNoteId,
      t.deckId,
      c.kind,
      c.front,
      c.back,
      breadcrumb,
      dueAt,
      cardCreated,
    );
    addedCards += 1;

    for (const rev of c.initialReviews ?? []) {
      const revAt = Math.round(now - rev.daysAgo * DAY_MS);
      const before = { ...fsrsState };
      const res = ctx.engine.fsrsEngine.next(fsrsState, new Date(revAt), toFsrsGrade(rev.rating));
      fsrsState = res.card;
      dueAt = fsrsState.due.getTime();
      const prevRev = lastReviewAt;
      lastReviewAt = revAt;

      const reviewId = revSeq++;
      ctx.execRun(
        `INSERT INTO review_log (
          id, card_id, numeric_card_id, rating, duration_ms,
          state_before, due_before, stability_before, difficulty_before,
          reps_before, lapses_before, learning_steps_before, scheduled_days_before,
          last_review_before, pre_rwkv_recall, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        reviewId,
        cardId,
        numericId,
        rev.rating,
        rev.durationMs,
        before.state,
        before.due.getTime(),
        before.stability || null,
        before.difficulty || null,
        before.reps,
        before.lapses,
        before.learning_steps,
        before.scheduled_days,
        prevRev,
        revAt,
      );
    }

    if ((c.initialReviews?.length ?? 0) > 0) {
      ctx.execRun(
        `UPDATE cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?,
          reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ?
         WHERE id = ?`,
        fsrsState.state,
        dueAt,
        fsrsState.stability,
        fsrsState.difficulty,
        fsrsState.reps,
        fsrsState.lapses,
        fsrsState.learning_steps,
        fsrsState.scheduled_days,
        lastReviewAt,
        cardId,
      );
    }
  }

  for (const n of SYMBIOTE_TEXTBOOK.notes) {
    const t = topicIds.get(n.topicKey);
    if (opts.idempotent) {
      const legacyTitle = n.title.replace(/Lectio/g, 'Symbiote');
      const existingNote = ctx.queryGet<{ id: string }>(
        'SELECT id FROM notes WHERE title = ? OR title = ? LIMIT 1',
        n.title,
        legacyTitle,
      );
      if (existingNote) continue;
    }
    createNoteSync(ctx, {
      title: n.title,
      body: n.body,
      topic_id: t?.id ?? null,
      tags: n.tags,
    });
    addedNotes += 1;
  }

  for (const v of SYMBIOTE_TEXTBOOK.vocab) {
    const normalized = normalizeWord(v.lemma);
    if (!normalized) continue;
    const t = topicIds.get(v.topicKey);
    const existingWord = ctx.queryGet<{ id: string }>(
      'SELECT id FROM vocab_words WHERE lang = ? AND normalized = ? LIMIT 1',
      v.lang,
      normalized,
    );
    let wordId = existingWord ? String(existingWord.id) : '';
    if (!wordId) {
      wordId = uid('voc');
      ctx.execRun(
        `INSERT INTO vocab_words (id, lang, lemma, normalized, status, level, meaning, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        wordId,
        v.lang,
        v.lemma,
        normalized,
        v.status,
        v.level,
        v.meaning,
        v.note,
        now,
        now,
      );
      addedVocab += 1;
    }
    if (t && v.sentence) {
      const existingOcc = ctx.queryGet<{ id: string }>(
        'SELECT id FROM vocab_occurrences WHERE word_id = ? AND topic_id = ? LIMIT 1',
        wordId,
        t.id,
      );
      if (!existingOcc) {
        const blocks = readBlocks(ctx, t.id);
        const matchedBlock = blocks.find((b) =>
          b.text.toLowerCase().includes(normalized),
        );
        ctx.execRun(
          `INSERT INTO vocab_occurrences (word_id, topic_id, block_uid, sentence, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          wordId,
          t.id,
          matchedBlock?.uid ?? null,
          v.sentence,
          now,
        );
      }
    }
  }

  ctx.execRun('INSERT OR REPLACE INTO seq_counters (name, val) VALUES (?, ?)', 'review', revSeq + 10);
  return {
    rootTopicId,
    addedTopics,
    addedExtracts,
    addedCards,
    addedNotes,
    addedVocab,
  };
}

export function seedStarterPack(ctx: StoreContext): void {
  ctx.inTransaction(() => {
    insertTextbookItems(ctx, { idempotent: false });
  });
}

export async function importTextbookPack(
  ctx: StoreContext,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<TextbookImportResult> {
  const counts = ctx.inTransaction(() => insertTextbookItems(ctx, { idempotent: true }));
  ctx.invalidateCache();
  if (counts.addedCards > 0 || counts.addedNotes > 0) {
    await rebuildEngine(ctx);
  }
  ctx.scheduleVaultSync();
  ctx.flushVaultSync();
  const snapshot = await getSnapshotFn();
  return {
    snapshot,
    root_topic_id: counts.rootTopicId,
    added_topics: counts.addedTopics,
    added_extracts: counts.addedExtracts,
    added_cards: counts.addedCards,
    added_notes: counts.addedNotes,
    added_vocab: counts.addedVocab,
  };
}

export async function resetWorkspaceWithSnapshot(
  ctx: StoreContext,
  includeStarter: boolean,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<WorkspaceSnapshot> {
  ctx.inTransaction(() => {
    ctx.db.exec(`
      DELETE FROM review_log;
      DELETE FROM cards;
      DELETE FROM vocab_occurrences;
      DELETE FROM vocab_words;
      DELETE FROM note_revisions;
      DELETE FROM notes;
      DELETE FROM extracts;
      DELETE FROM topic_blocks;
      DELETE FROM wiki_links;
      DELETE FROM topics;
      DELETE FROM reading_events;
      DELETE FROM seq_counters;
      DELETE FROM trash_items;
      DELETE FROM entity_revisions;
      DELETE FROM undo_journal;
    `);
    ctx.setSetting('active_hook_topic_id', '');
    if (includeStarter) {
      seedStarterPack(ctx);
    }
  });
  await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  ctx.flushVaultSync();
  return getSnapshotFn();
}
