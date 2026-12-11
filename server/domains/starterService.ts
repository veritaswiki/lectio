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

type SeedCounts = Omit<TextbookImportResult, 'snapshot'>;
interface TopicRef { id: string; deckId: number; title: string; body: string }
interface ExtractRef { id: string; sourceId: number; text: string }
interface SeedEnv { ctx: StoreContext; idempotent: boolean; now: number; baseCreated: number }

const RESET_TABLES = [
  'review_log', 'cards', 'vocab_occurrences', 'vocab_words', 'note_revisions',
  'notes', 'extracts', 'topic_blocks', 'wiki_links', 'topics',
  'reading_events', 'seq_counters', 'trash_items', 'entity_revisions', 'undo_journal',
] as const;

const RESET_SQL = RESET_TABLES.map((t) => `DELETE FROM ${t};`).join('\n');

const SQL = {
  insertTopic: `INSERT INTO topics (id, numeric_deck_id, parent_id, title, body, source_kind, source_path, reference, is_folder, is_concept, tree_order, priority, a_factor, interval_days, due_at, read_offset, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'starter', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertExtract: `INSERT INTO extracts (id, numeric_source_id, topic_id, parent_extract_id, text, note_annotation, chars_offset, block_index, block_uid, ord, status, created_at) VALUES (?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, 'promoted', ?)`,
  insertCard: `INSERT INTO cards (id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id, kind, cloze_index, sync_key, front, back, context_breadcrumb, state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days, last_review_at, suspended, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1, NULL, ?, ?, ?, 0, ?, NULL, NULL, 0, 0, 0, 0, NULL, 0, ?)`,
  insertReview: `INSERT INTO review_log (id, card_id, numeric_card_id, rating, duration_ms, state_before, due_before, stability_before, difficulty_before, reps_before, lapses_before, learning_steps_before, scheduled_days_before, last_review_before, pre_rwkv_recall, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  updateCard: `UPDATE cards SET state = ?, due_at = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ? WHERE id = ?`,
  insertVocab: `INSERT INTO vocab_words (id, lang, lemma, normalized, status, level, meaning, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertVocabOcc: `INSERT INTO vocab_occurrences (word_id, topic_id, block_uid, sentence, created_at) VALUES (?, ?, ?, ?, ?)`,
} as const;

const legacyTitle = (title: string): string => title.replace(/Lectio/g, 'Symbiote');

function seedTopics({ ctx, idempotent, now, baseCreated }: SeedEnv) {
  const topicIds = new Map<string, TopicRef>();
  let added = 0;

  for (const t of SYMBIOTE_TEXTBOOK.topics) {
    const parentId = t.parentKey ? (topicIds.get(t.parentKey)?.id ?? null) : null;
    if (idempotent) {
      const existing = ctx.queryGet<{ id: string; numeric_deck_id: number; title: string }>(
        'SELECT id, numeric_deck_id, title FROM topics WHERE title = ? OR title = ? LIMIT 1',
        t.title, legacyTitle(t.title),
      );
      if (existing) {
        if (t.is_concept) ctx.execRun('UPDATE topics SET is_concept = 1 WHERE id = ?', existing.id);
        topicIds.set(t.key, { id: String(existing.id), deckId: Number(existing.numeric_deck_id), title: String(existing.title), body: t.body });
        continue;
      }
    }

    const id = uid('top');
    const deckId = ctx.nextSeq('deck', 10);
    const isFolder = t.is_folder ? 1 : 0;
    ctx.execRun(
      SQL.insertTopic,
      id, deckId, parentId, t.title, t.body, t.reference, isFolder, t.is_concept ? 1 : 0,
      t.tree_order, t.priority, t.a_factor, t.interval_days, now - 3600_000, t.read_offset, baseCreated, baseCreated,
    );
    syncBlocks(ctx, id, t.body);
    if (!isFolder) syncWikiLinksForSource(ctx.db, 'topic', id, t.body);
    topicIds.set(t.key, { id, deckId, title: t.title, body: t.body });
    added += 1;
  }

  const rootTopicId = topicIds.get(SYMBIOTE_TEXTBOOK.rootKey)?.id ?? '';
  const defaultHookSeed = SYMBIOTE_TEXTBOOK.topics.find((t) => t.is_default_hook);
  const defaultHookId = defaultHookSeed ? (topicIds.get(defaultHookSeed.key)?.id ?? '') : rootTopicId;
  if (defaultHookId && (!idempotent || !ctx.activeHookTopicId)) ctx.setSetting('active_hook_topic_id', defaultHookId);
  return { topicIds, rootTopicId, added };
}

function seedExtracts({ ctx, idempotent, baseCreated }: SeedEnv, topicIds: Map<string, TopicRef>) {
  const extractIds = new Map<string, ExtractRef>();
  let added = 0;
  let ord = 1;

  for (const ex of SYMBIOTE_TEXTBOOK.extracts) {
    const t = topicIds.get(ex.topicKey);
    if (!t) continue;
    if (idempotent) {
      const existing = ctx.queryGet<{ id: string; numeric_source_id: number; text: string }>(
        'SELECT id, numeric_source_id, text FROM extracts WHERE topic_id = ? AND text = ? LIMIT 1',
        t.id, ex.text,
      );
      if (existing) {
        extractIds.set(ex.key, { id: String(existing.id), sourceId: Number(existing.numeric_source_id), text: String(existing.text) });
        continue;
      }
    }

    const id = uid('ext');
    const sourceId = ctx.nextSeq('note_source', 1000);
    const blocks = readBlocks(ctx, t.id);
    const anchor = blocks[ex.block_index] ?? guessBlockOf(blocks, ex.text, t.body);
    ctx.execRun(
      SQL.insertExtract,
      id, sourceId, t.id, ex.text, ex.note_annotation,
      anchor ? anchor.ord : ex.block_index, anchor ? anchor.uid : null, ord++, baseCreated + 600_000,
    );
    extractIds.set(ex.key, { id, sourceId, text: ex.text });
    added += 1;
  }
  return { extractIds, added };
}

function seedCardsAndReviews(
  { ctx, idempotent, now, baseCreated }: SeedEnv,
  topicIds: Map<string, TopicRef>,
  extractIds: Map<string, ExtractRef>,
): number {
  let revSeq = Number(ctx.queryGet<{ m: number }>('SELECT COALESCE(MAX(id), 0) AS m FROM review_log')?.m ?? 0) + 1;
  let added = 0;
  const cardCreated = baseCreated + 900_000;

  for (const c of SYMBIOTE_TEXTBOOK.cards) {
    const t = topicIds.get(c.topicKey);
    if (!t) continue;
    if (idempotent && ctx.queryGet<{ id: string }>('SELECT id FROM cards WHERE topic_id = ? AND front = ? LIMIT 1', t.id, c.front)) continue;

    const ex = c.extractKey ? extractIds.get(c.extractKey) : undefined;
    const cardId = uid('crd');
    const numericId = ctx.nextSeq('card', 101);
    const numericNoteId = ex ? ex.sourceId : ctx.nextSeq('note_source', 1000);
    let fsrsState = createEmptyCard(new Date(cardCreated));
    let dueAt = cardCreated;
    let lastReviewAt: number | null = null;

    ctx.execRun(
      SQL.insertCard,
      cardId, numericId, t.id, ex?.id ?? null, numericNoteId, t.deckId,
      c.kind, c.front, c.back, ex ? `${t.title} ▸ 摘录` : t.title, dueAt, cardCreated,
    );
    added += 1;

    const reviews = c.initialReviews ?? [];
    for (const rev of reviews) {
      const revAt = Math.round(now - rev.daysAgo * DAY_MS);
      const before = { ...fsrsState };
      fsrsState = ctx.engine.fsrsEngine.next(fsrsState, new Date(revAt), toFsrsGrade(rev.rating)).card;
      dueAt = fsrsState.due.getTime();
      const prevRev = lastReviewAt;
      lastReviewAt = revAt;

      ctx.execRun(
        SQL.insertReview,
        revSeq++, cardId, numericId, rev.rating, rev.durationMs,
        before.state, before.due.getTime(), before.stability || null, before.difficulty || null,
        before.reps, before.lapses, before.learning_steps, before.scheduled_days, prevRev, revAt,
      );
    }

    if (reviews.length > 0) {
      ctx.execRun(
        SQL.updateCard,
        fsrsState.state, dueAt, fsrsState.stability, fsrsState.difficulty,
        fsrsState.reps, fsrsState.lapses, fsrsState.learning_steps, fsrsState.scheduled_days, lastReviewAt, cardId,
      );
    }
  }

  ctx.execRun('INSERT OR REPLACE INTO seq_counters (name, val) VALUES (?, ?)', 'review', revSeq + 10);
  return added;
}

function seedNotes({ ctx, idempotent }: SeedEnv, topicIds: Map<string, TopicRef>): number {
  let added = 0;
  for (const n of SYMBIOTE_TEXTBOOK.notes) {
    if (idempotent && ctx.queryGet<{ id: string }>('SELECT id FROM notes WHERE title = ? OR title = ? LIMIT 1', n.title, legacyTitle(n.title))) continue;
    createNoteSync(ctx, { title: n.title, body: n.body, topic_id: topicIds.get(n.topicKey)?.id ?? null, tags: n.tags });
    added += 1;
  }
  return added;
}

function seedVocab({ ctx, now }: SeedEnv, topicIds: Map<string, TopicRef>): number {
  let added = 0;
  for (const v of SYMBIOTE_TEXTBOOK.vocab) {
    const normalized = normalizeWord(v.lemma);
    if (!normalized) continue;
    const t = topicIds.get(v.topicKey);
    const existing = ctx.queryGet<{ id: string }>('SELECT id FROM vocab_words WHERE lang = ? AND normalized = ? LIMIT 1', v.lang, normalized);
    let wordId = existing ? String(existing.id) : '';
    if (!wordId) {
      wordId = uid('voc');
      ctx.execRun(SQL.insertVocab, wordId, v.lang, v.lemma, normalized, v.status, v.level, v.meaning, v.note, now, now);
      added += 1;
    }
    if (t && v.sentence && !ctx.queryGet<{ id: string }>('SELECT id FROM vocab_occurrences WHERE word_id = ? AND topic_id = ? LIMIT 1', wordId, t.id)) {
      const matched = readBlocks(ctx, t.id).find((b) => b.text.toLowerCase().includes(normalized));
      ctx.execRun(SQL.insertVocabOcc, wordId, t.id, matched?.uid ?? null, v.sentence, now);
    }
  }
  return added;
}

function insertTextbookItems(ctx: StoreContext, opts: { idempotent: boolean }): SeedCounts {
  const now = Date.now();
  const env: SeedEnv = { ctx, idempotent: opts.idempotent, now, baseCreated: now - 7 * DAY_MS };
  const topics = seedTopics(env);
  const extracts = seedExtracts(env, topics.topicIds);
  return {
    root_topic_id: topics.rootTopicId,
    added_topics: topics.added,
    added_extracts: extracts.added,
    added_cards: seedCardsAndReviews(env, topics.topicIds, extracts.extractIds),
    added_notes: seedNotes(env, topics.topicIds),
    added_vocab: seedVocab(env, topics.topicIds),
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
  if (counts.added_cards > 0 || counts.added_notes > 0) await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  ctx.flushVaultSync();
  return { snapshot: await getSnapshotFn(), ...counts };
}

export async function resetWorkspaceWithSnapshot(
  ctx: StoreContext,
  includeStarter: boolean,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<WorkspaceSnapshot> {
  ctx.inTransaction(() => {
    ctx.db.exec(RESET_SQL);
    ctx.setSetting('active_hook_topic_id', '');
    if (includeStarter) seedStarterPack(ctx);
  });
  await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  ctx.flushVaultSync();
  return getSnapshotFn();
}
