import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DAY_MS } from '../shared/constants.ts';
import { normalizeWikiTitle } from '../shared/wiki.ts';
import { STMT_CACHE_MAX, type StoreContext } from '../server/db/context.ts';
import {
  getBacklinksForTitle,
  getBacklinksForTitles,
  pruneOrphanWikiLinks,
} from '../server/db/wikiLinks.ts';
import {
  captureQuickItem,
  DEFAULT_CAPTURE_DEDUPE_WINDOW_MS,
  listCaptureInbox,
  triageCaptureItem,
} from '../server/domains/captureService.ts';
import {
  listCardsWithLiveRecall,
  selectJoinedCards,
} from '../server/domains/cardsQueryService.ts';
import { snoozeCards } from '../server/domains/cardsSchedulingService.ts';
import { createCardsBatch } from '../server/domains/cardsService.ts';
import { buildGuestPreviewSnapshot } from '../server/domains/guestPreviewService.ts';
import { buildStreamPayload, getStreamPayload } from '../server/domains/streamAndCurve.ts';
import { createTopic } from '../server/domains/topicsService.ts';
import { SymbioteStore } from '../server/store.ts';
import { VAULT_STATE_FILENAME } from '../server/vault/vaultFormat.ts';
import { syncVaultNow } from '../server/vault/vaultSync.ts';
import { withTempDir } from './helpers.ts';

function storeCtx(store: SymbioteStore): StoreContext {
  return (store as unknown as { ctx: StoreContext }).ctx;
}

function tableCount(ctx: StoreContext, table: string): number {
  return Number(ctx.queryGet<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`)?.c ?? 0);
}

function instrumentStmtCalls(ctx: StoreContext): {
  reset: () => void;
  getCount: () => number;
  restore: () => void;
} {
  const originalStmt = ctx.stmt.bind(ctx);
  let count = 0;
  ctx.stmt = ((sql: string) => {
    count += 1;
    return originalStmt(sql);
  }) as typeof ctx.stmt;
  return {
    reset: () => {
      count = 0;
    },
    getCount: () => count,
    restore: () => {
      ctx.stmt = originalStmt;
    },
  };
}

describe('Backend speed, capture idempotency, and Vault roundtrip invariants', () => {
  it('retrieves 500-card review queue and backlinks within bounded batch queries and sub-15ms', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);
        const ctx = storeCtx(store);
        const topicIds: string[] = [];
        const topicTitles: string[] = [];
        for (let i = 0; i < 10; i += 1) {
          const title = `Topic Node ${i}`;
          const nextTitle = `Topic Node ${(i + 1) % 10}`;
          const prevTitle = `Topic Node ${(i + 9) % 10}`;
          const topic = createTopic(ctx, {
            title,
            body: `Reference to [[${nextTitle}]] and [[${prevTitle}]].`,
            priority: 60 + i * 3,
          });
          topicIds.push(topic.id);
          topicTitles.push(title);
        }

        const batchInputs = Array.from({ length: 500 }, (_, idx) => ({
          topic_id: topicIds[idx % topicIds.length]!,
          kind: 'cloze' as const,
          front: `Concept ${idx} is {{c1::answer_${idx}}}`,
          back: `answer_${idx}`,
        }));
        const { cards: createdCards } = await createCardsBatch(ctx, batchInputs);
        assert.equal(createdCards.length, 500);

        const now = Date.now();
        ctx.inTransaction(() => {
          const updateCard = ctx.stmt(
            `UPDATE cards
             SET reps = ?, state = ?, stability = ?, difficulty = ?, last_review_at = ?,
                 due_at = ?, suspended = ?, snoozed_until = ?
             WHERE id = ?`,
          );
          for (let i = 0; i < createdCards.length; i += 1) {
            const cardId = createdCards[i]!.id;
            if (i < 220) {
              const stability = 1.5 + (i % 20) * 0.35;
              const daysAgo = 4 + (i % 15);
              updateCard.run(3, 2, stability, 5.2, now - daysAgo * DAY_MS, now - DAY_MS, 0, 0, cardId);
            } else if (i < 340) {
              updateCard.run(5, 2, 120, 4.1, now - 2 * DAY_MS, now + 40 * DAY_MS, 0, 0, cardId);
            } else if (i < 460) {
              updateCard.run(0, 0, null, null, null, now, 0, 0, cardId);
            } else if (i < 480) {
              updateCard.run(2, 2, 2.0, 5.5, now - 5 * DAY_MS, now - DAY_MS, 1, 0, cardId);
            } else {
              updateCard.run(2, 2, 2.0, 5.5, now - 5 * DAY_MS, now - DAY_MS, 0, now + 5 * DAY_MS, cardId);
            }
          }
        });
        ctx.invalidateCache();

        let fixedNow = 0;
        const readProbe = instrumentStmtCalls(ctx);
        try {
          const allIds = createdCards.map((c) => c.id);
          readProbe.reset();
          const joinedBatch = selectJoinedCards(ctx, allIds);
          const batchStmtCalls = readProbe.getCount();
          assert.equal(joinedBatch.length, 500);
          assert.ok(batchStmtCalls <= 3, `expected bounded batch query, got ${batchStmtCalls} stmt calls`);
          assert.ok(ctx.stmtCacheSize <= STMT_CACHE_MAX);

          const beforeCacheSize = ctx.stmtCacheSize;
          selectJoinedCards(ctx, allIds.slice(0, 17));
          selectJoinedCards(ctx, allIds.slice(0, 93));
          selectJoinedCards(ctx, allIds.slice(0, 311));
          assert.equal(ctx.stmtCacheSize, beforeCacheSize);

          readProbe.reset();
          const warmStream = await getStreamPayload(ctx, { streamLimit: 60, includeUnseen: true });
          const coldStreamStmtCalls = readProbe.getCount();
          assert.ok(
            coldStreamStmtCalls <= 5,
            `expected bounded cold getStreamPayload, got ${coldStreamStmtCalls} stmt calls`,
          );

          readProbe.reset();
          await getStreamPayload(ctx, { streamLimit: 60, includeUnseen: true });
          const warmCompactColdJoinStmtCalls = readProbe.getCount();
          assert.ok(
            warmCompactColdJoinStmtCalls <= 2,
            `expected <= 2 stmt calls with warm compact cache and cold joined cache, got ${warmCompactColdJoinStmtCalls}`,
          );

          fixedNow = warmStream.query_timestamp_ms;
          const allCardsLive = await listCardsWithLiveRecall(ctx, fixedNow);
          const referenceStream = buildStreamPayload(
            ctx,
            allCardsLive,
            fixedNow,
            { streamLimit: 60, includeUnseen: true },
            performance.now(),
          );
          assert.equal(warmStream.urgent_count, referenceStream.urgent_count);
          assert.equal(warmStream.unseen_count, referenceStream.unseen_count);
          assert.equal(warmStream.stable_count, referenceStream.stable_count);
          assert.deepEqual(
            warmStream.urgent_cards.map((c) => c.id),
            referenceStream.urgent_cards.map((c) => c.id),
          );
          assert.deepEqual(
            warmStream.stream_queue.map((c) => c.id),
            referenceStream.stream_queue.map((c) => c.id),
          );

          readProbe.reset();
          await getStreamPayload(ctx, { streamLimit: 60, includeUnseen: true });
          const warmJoinedStreamStmtCalls = readProbe.getCount();
          assert.equal(
            warmJoinedStreamStmtCalls,
            1,
            `expected exact 1 stmt call when compact and joined caches are warm, got ${warmJoinedStreamStmtCalls}`,
          );
          assert.ok(
            warmJoinedStreamStmtCalls < warmCompactColdJoinStmtCalls,
            `expected warm joined cache (${warmJoinedStreamStmtCalls}) < cold join (${warmCompactColdJoinStmtCalls})`,
          );
        } finally {
          readProbe.restore();
        }

        const samples: number[] = [];
        for (let run = 0; run < 5; run += 1) {
          const t0 = performance.now();
          await getStreamPayload(ctx, { streamLimit: 60, includeUnseen: true });
          samples.push(performance.now() - t0);
        }
        samples.sort((a, b) => a - b);
        const medianMs = samples[Math.floor(samples.length / 2)]!;
        assert.ok(
          medianMs < 15,
          `expected sub-15ms median review queue retrieval, got ${medianMs.toFixed(2)}ms (samples: ${samples.map((s) => s.toFixed(2)).join(', ')})`,
        );

        const writeProbe = instrumentStmtCalls(ctx);
        try {
          writeProbe.reset();
          const snoozeRes = await snoozeCards(ctx, { all: true, days: 4, spread: true });
          const snoozeStmtCalls = writeProbe.getCount();
          assert.ok(snoozeRes.snoozed >= 200);
          assert.ok(snoozeStmtCalls <= 40, `expected bounded snooze batch, got ${snoozeStmtCalls} stmt calls`);

          writeProbe.reset();
          const unsnoozeRes = await snoozeCards(ctx, { all: true, days: 0 });
          const unsnoozeStmtCalls = writeProbe.getCount();
          assert.ok(unsnoozeRes.cleared >= 200);
          assert.ok(unsnoozeStmtCalls <= 30, `expected bounded unsnooze batch, got ${unsnoozeStmtCalls} stmt calls`);

          writeProbe.reset();
          const batchBacklinks = getBacklinksForTitles(ctx, topicTitles);
          const backlinkStmtCalls = writeProbe.getCount();
          assert.equal(backlinkStmtCalls, 1);
          for (const title of topicTitles) {
            const norm = normalizeWikiTitle(title);
            const expected = getBacklinksForTitle(ctx, title).map((b) => `${b.type}:${b.id}`).sort();
            const actual = (batchBacklinks.get(norm) ?? []).map((b) => `${b.type}:${b.id}`).sort();
            assert.deepEqual(actual, expected);
            assert.equal(actual.length, 2);
          }

          const cardCountBeforeGuest = tableCount(ctx, 'cards');
          const guestSnap = buildGuestPreviewSnapshot(fixedNow);
          assert.ok(guestSnap.cards.length > 0);
          assert.equal(tableCount(ctx, 'cards'), cardCountBeforeGuest);
          assert.equal(
            ctx.queryAll('SELECT id FROM cards WHERE id LIKE ?', 'guest_%').length,
            0,
          );
        } finally {
          writeProbe.restore();
        }
      } finally {
        await store.close();
      }
    });
  });

  it('keeps Glossa offline retry bursts idempotent across vocab, extract, url, and triage without orphan blocks', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);
        const ctx = storeCtx(store);
        const baseNow = 1_760_000_000_000;

        const vocabBurst = await Promise.all(
          Array.from({ length: 10 }, () =>
            captureQuickItem(ctx, {
              text: 'perspicacious',
              context: 'A perspicacious analysis of memory curves.',
              translation: '敏锐的',
              sourceApp: 'Glossa',
              sourceUrl: 'https://example.com/memory-essay',
              kind: 'vocab',
              idempotencyKey: 'glossa-burst-vocab-1',
              nowMs: baseNow,
            }),
          ),
        );
        assert.equal(vocabBurst.filter((r) => !r.deduplicated).length, 1);
        const firstVocabCardId = vocabBurst[0]!.card!.id;
        for (const item of vocabBurst) assert.equal(item.card?.id, firstVocabCardId);
        assert.equal(tableCount(ctx, 'vocab_words'), 1);
        assert.equal(tableCount(ctx, 'cards'), 1);

        const extractBurst = await Promise.all(
          Array.from({ length: 10 }, (_, idx) =>
            captureQuickItem(ctx, {
              text: idx % 2 === 0
                ? 'Active recall strengthens synaptic consolidation over time.'
                : '  Active   recall strengthens synaptic consolidation over time. ',
              context: 'Chapter 4',
              translation: '主动回忆能巩固长期记忆。',
              sourceApp: 'Glossa',
              sourceUrl: 'https://example.com/neuroscience',
              kind: 'extract',
              nowMs: baseNow + idx * 100,
              dedupeWindowMs: DEFAULT_CAPTURE_DEDUPE_WINDOW_MS,
            }),
          ),
        );
        assert.equal(extractBurst.filter((r) => !r.deduplicated).length, 1);
        const dailyNoteId = extractBurst[0]!.daily_note_id!;
        const noteRow = ctx.queryGet<{ body: string }>('SELECT body FROM notes WHERE id = ?', dailyNoteId);
        assert.ok(noteRow);
        assert.equal(
          noteRow.body.split('Active recall strengthens synaptic consolidation over time.').length - 1,
          1,
        );

        const expiredRecapture = await captureQuickItem(ctx, {
          text: 'Active recall strengthens synaptic consolidation over time.',
          sourceApp: 'Glossa',
          sourceUrl: 'https://example.com/neuroscience',
          kind: 'extract',
          nowMs: baseNow + DEFAULT_CAPTURE_DEDUPE_WINDOW_MS + 60_000,
          dedupeWindowMs: DEFAULT_CAPTURE_DEDUPE_WINDOW_MS,
        });
        assert.equal(expiredRecapture.deduplicated, false);

        const keyedCapture1 = await captureQuickItem(ctx, {
          text: 'https://example.com/deterministic-url',
          sourceApp: 'Glossa',
          kind: 'url',
          idempotency_key: 'glossa-key-url-1',
          nowMs: baseNow,
          dedupeWindowMs: 1000,
        });
        assert.equal(keyedCapture1.deduplicated, false);
        const keyedCapture2 = await captureQuickItem(ctx, {
          text: 'https://example.com/deterministic-url',
          sourceApp: 'Glossa',
          kind: 'url',
          idempotencyKey: 'glossa-key-url-1',
          nowMs: baseNow + 10 * DAY_MS,
          dedupeWindowMs: 1000,
        });
        assert.equal(keyedCapture2.deduplicated, true);

        const pendingInbox = listCaptureInbox(ctx, { status: 'pending' });
        assert.ok(pendingInbox.items.length >= 2);
        const clozeTarget = pendingInbox.items[0]!;
        const readingTarget = pendingInbox.items[1]!;

        const clozeTriageBurst = await Promise.all(
          Array.from({ length: 6 }, () => triageCaptureItem(ctx, { item_id: clozeTarget.id, action: 'cloze' })),
        );
        assert.equal(clozeTriageBurst.filter((r) => !r.deduplicated).length, 1);
        assert.equal(tableCount(ctx, 'cards'), 2);

        const readingTriageBurst = await Promise.all(
          Array.from({ length: 6 }, () => triageCaptureItem(ctx, { item_id: readingTarget.id, action: 'reading' })),
        );
        assert.equal(readingTriageBurst.filter((r) => !r.deduplicated).length, 1);
        assert.equal(tableCount(ctx, 'topics'), 1);

        const orphanBlocks = ctx.queryGet<{ c: number }>(
          'SELECT COUNT(*) AS c FROM topic_blocks WHERE NOT EXISTS (SELECT 1 FROM topics t WHERE t.id = topic_blocks.topic_id)',
        );
        assert.equal(Number(orphanBlocks?.c ?? 0), 0);
      } finally {
        await store.close();
      }
    });
  });

  it('preserves deterministic frontmatter IDs, cloze syntax, and wiki-link edges across repeated Vault sync cycles', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir, { allowRwkv: false });
      try {
        await store.init();
        await store.resetWorkspace(false);
        const ctx = storeCtx(store);

        const seedTopicId = 'vault-topic-deterministic-01';
        const seedNoteId = 'vault-note-deterministic-01';

        const topicFile = path.join(ctx.vaultDir, 'reading', 'Cell Biology.md');
        fs.mkdirSync(path.dirname(topicFile), { recursive: true });
        fs.writeFileSync(
          topicFile,
          [
            '---',
            `id: "${seedTopicId}"`,
            'type: "topic"',
            'title: "Cell Biology"',
            'priority: 85',
            '---',
            '',
            '# Cell Biology',
            '',
            'The {{c1::mitochondrion::organelle}} synthesizes {{c2::ATP}} and links to [[Bioenergetics]].',
            '',
          ].join('\n'),
          'utf8',
        );

        const noteFile = path.join(ctx.vaultDir, 'notes', 'Bioenergetics.md');
        fs.mkdirSync(path.dirname(noteFile), { recursive: true });
        fs.writeFileSync(
          noteFile,
          [
            '---',
            `id: "${seedNoteId}"`,
            'type: "note"',
            'title: "Bioenergetics"',
            'tags: "bio, energy"',
            '---',
            '',
            '# Bioenergetics',
            '',
            'See [[Cell Biology]] for {{c1::oxidative phosphorylation}}.',
            '',
          ].join('\n'),
          'utf8',
        );

        const cycle1 = await syncVaultNow(ctx);
        assert.equal(cycle1.pulled_created, 2);

        const topic1 = ctx.queryGet<{ id: string; body: string }>('SELECT id, body FROM topics WHERE id = ?', seedTopicId);
        const note1 = ctx.queryGet<{ id: string; body: string }>('SELECT id, body FROM notes WHERE id = ?', seedNoteId);
        assert.ok(topic1);
        assert.ok(note1);
        assert.ok(topic1.body.includes('{{c1::mitochondrion::organelle}}'));
        assert.ok(topic1.body.includes('{{c2::ATP}}'));

        const cardsCycle1 = ctx
          .queryAll<{ id: string; sync_key: string }>('SELECT id, sync_key FROM cards ORDER BY sync_key ASC')
          .map((r) => `${r.sync_key}=${r.id}`);
        assert.equal(cardsCycle1.length, 3);

        const cycle2 = await syncVaultNow(ctx);
        assert.equal(cycle2.pulled_created, 0);
        assert.equal(cycle2.pulled_updates, 0);

        const renamedTopicPath = path.join(ctx.vaultDir, 'reading', 'Cell Biology Renamed Disk.md');
        const currentTopicDisk = fs.readFileSync(topicFile, 'utf8');
        fs.writeFileSync(
          renamedTopicPath,
          currentTopicDisk.replace('[[Bioenergetics]]', '[[Bioenergetics]] and [[Cell Biology]]'),
          'utf8',
        );
        fs.unlinkSync(topicFile);

        const duplicateCopyPath = path.join(ctx.vaultDir, 'notes', '00-CollidingCopy.md');
        fs.writeFileSync(
          duplicateCopyPath,
          [
            '---',
            `id: "${seedNoteId}"`,
            'type: "note"',
            'title: "Colliding Copy"',
            '---',
            '',
            '# Colliding Copy',
            '',
            'Independent copy referencing [[Cell Biology]].',
            '',
          ].join('\n'),
          'utf8',
        );

        const cycle3 = await syncVaultNow(ctx);
        assert.equal(cycle3.pulled_updates, 1);
        assert.equal(cycle3.pulled_created, 1);
        assert.equal(fs.existsSync(renamedTopicPath), false);
        assert.equal(fs.existsSync(topicFile), true);
        assert.equal(tableCount(ctx, 'topics'), 1);

        const noteAfterCollision = ctx.queryGet<{ title: string }>(
          'SELECT title FROM notes WHERE id = ?',
          seedNoteId,
        );
        assert.equal(noteAfterCollision?.title, 'Bioenergetics');

        fs.unlinkSync(path.join(ctx.vaultDir, VAULT_STATE_FILENAME));
        ctx.execRun(
          "INSERT INTO wiki_links (src_type, src_id, target_norm, target_raw) VALUES ('topic', 'ghost-deleted-topic', 'bioenergetics', 'Bioenergetics')",
        );

        const cycle4 = await syncVaultNow(ctx);
        assert.equal(cycle4.pulled_created, 0);
        assert.equal(tableCount(ctx, 'topics'), 1);
        assert.equal(tableCount(ctx, 'notes'), 2);

        const cardsCycle4 = ctx
          .queryAll<{ id: string; sync_key: string }>('SELECT id, sync_key FROM cards ORDER BY sync_key ASC')
          .map((r) => `${r.sync_key}=${r.id}`);
        assert.deepEqual(cardsCycle4, cardsCycle1);

        assert.equal(pruneOrphanWikiLinks(ctx), 0);

        const bioBacklinks = getBacklinksForTitle(ctx, 'Bioenergetics');
        assert.deepEqual(
          bioBacklinks.map((b) => `${b.type}:${b.id}`),
          [`topic:${seedTopicId}`],
        );

        const cellBacklinks = getBacklinksForTitle(ctx, 'Cell Biology');
        assert.ok(cellBacklinks.some((b) => b.type === 'note' && b.id === seedNoteId));

        const orphanBlocks = ctx.queryGet<{ c: number }>(
          'SELECT COUNT(*) AS c FROM topic_blocks WHERE NOT EXISTS (SELECT 1 FROM topics t WHERE t.id = topic_blocks.topic_id)',
        );
        assert.equal(Number(orphanBlocks?.c ?? 0), 0);
      } finally {
        await store.close();
      }
    });
  });
});
