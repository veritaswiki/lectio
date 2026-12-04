import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApiHandler } from '../server/router.ts';
import { segmentTextWithPos, tagEnglishWord } from '../shared/posTagger.ts';
import type { CustomFontItem, PosTag, TrashItem } from '../shared/types.ts';
import {
  countRows,
  queryRow,
  queryRows,
  withTempDir,
  withTempStore,
  type NameRow,
  type PragmaUserVersionRow,
} from './helpers.ts';

interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  json: Record<string, unknown> | null;
}

async function startTestServer(handler: ReturnType<typeof createApiHandler>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function httpRequest(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { body?: Buffer | string; json?: unknown; headers?: Record<string, string> },
): Promise<HttpResponse> {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  let payload: Buffer | undefined;
  if (opts?.json !== undefined) {
    payload = Buffer.from(JSON.stringify(opts.json), 'utf8');
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
  } else if (opts?.body !== undefined) {
    payload = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body, 'utf8');
  }
  if (payload) {
    headers['Content-Length'] = String(payload.length);
  }

  const target = new URL(urlPath, baseUrl);
  return new Promise<HttpResponse>((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed: Record<string, unknown> | null = null;
          try {
            parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
          } catch {
            parsed = null;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            raw,
            json: parsed,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function makeValidWoff2(extra = 'symbiote-woff2-payload'): Buffer {
  return Buffer.concat([Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00]), Buffer.from(extra, 'utf8')]);
}

function makeValidTtf(extra = 'symbiote-ttf-payload'): Buffer {
  return Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x80]), Buffer.from(extra, 'utf8')]);
}

describe('Safety suite: v16 migration, trash, revisions, undo/redo, fonts, posTagger', () => {
  it('applies v16 migration with trash_items, entity_revisions, undo_journal, custom_fonts and font setting', async () => {
    await withTempStore((store) => {
      const versionRow = queryRow<PragmaUserVersionRow>(store.db, 'PRAGMA user_version');
      assert.ok(Number(versionRow?.user_version ?? 0) >= 16);

      const tables = new Set(
        queryRows<NameRow>(store.db, `SELECT name FROM sqlite_master WHERE type = 'table'`).map(
          (row) => row.name,
        ),
      );
      assert.ok(tables.has('trash_items'));
      assert.ok(tables.has('entity_revisions'));
      assert.ok(tables.has('undo_journal'));
      assert.ok(tables.has('custom_fonts'));

      const setting = store.getSetting('read_font_custom_family');
      assert.equal(setting, '');

      const telemetry = store.getTelemetry();
      assert.equal(telemetry.read_font_custom_family, '');
      assert.equal(telemetry.trash_count, 0);
      assert.equal(telemetry.undo_available, 0);
      assert.equal(telemetry.redo_available, 0);
      assert.equal(telemetry.last_undo_label, null);
      assert.equal(telemetry.last_redo_label, null);
    });
  });

  it('reverses and reapplies completeTopicDone via undoLastAction and redoLastAction with full blocks and wiki links', async () => {
    await withTempStore(async (store) => {
      await assert.rejects(() => store.undoLastAction(), /没有可撤销的操作/);
      await assert.rejects(() => store.redoLastAction(), /没有可重做的操作/);

      const target = store.createTopic({
        title: 'Target Reference',
        body: 'Target body paragraph.',
      });
      const originalBody = [
        'First paragraph mentioning [[Target Reference]] directly.',
        'Second paragraph with deep conceptual notes.',
      ].join('\n\n');
      const topic = store.createTopic({
        title: 'Primary Reading',
        body: originalBody,
      });

      const beforeBlocks = queryRows<{ uid: string; text: string }>(
        store.db,
        'SELECT uid, text FROM topic_blocks WHERE topic_id = ? ORDER BY ord ASC',
        topic.id,
      );
      assert.equal(beforeBlocks.length, 2);
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM wiki_links WHERE src_type = 'topic' AND src_id = ?`, topic.id),
        1,
      );

      const doneRes = store.completeTopicDone(topic.id);
      assert.equal(doneRes.topic.status, 'done');
      assert.equal(doneRes.topic.body, '');
      assert.equal(
        countRows(store.db, 'SELECT COUNT(*) AS c FROM topic_blocks WHERE topic_id = ?', topic.id),
        0,
      );
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM wiki_links WHERE src_type = 'topic' AND src_id = ?`, topic.id),
        0,
      );

      const revisionsAfterDone = store.listRevisions('topic', topic.id);
      assert.ok(revisionsAfterDone.revisions.some((rev) => rev.reason === 'done' && rev.body_before === originalBody));

      const undone = await store.undoLastAction();
      assert.equal(undone.result.direction, 'undo');
      assert.equal(undone.result.action_type, 'topic_done');
      assert.equal(undone.result.history.can_redo, true);

      const restoredTopic = store.getTopic(topic.id);
      assert.ok(restoredTopic);
      assert.equal(restoredTopic.status, 'open');
      assert.equal(restoredTopic.body, originalBody);

      const restoredBlocks = queryRows<{ uid: string; text: string }>(
        store.db,
        'SELECT uid, text FROM topic_blocks WHERE topic_id = ? ORDER BY ord ASC',
        topic.id,
      );
      assert.deepEqual(restoredBlocks, beforeBlocks);
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM wiki_links WHERE src_type = 'topic' AND src_id = ?`, topic.id),
        1,
      );

      const redone = await store.redoLastAction();
      assert.equal(redone.result.direction, 'redo');
      assert.equal(redone.result.action_type, 'topic_done');
      const doneAgain = store.getTopic(topic.id);
      assert.equal(doneAgain?.status, 'done');
      assert.equal(doneAgain?.body, '');
      assert.equal(
        countRows(store.db, 'SELECT COUNT(*) AS c FROM topic_blocks WHERE topic_id = ?', topic.id),
        0,
      );

      // Undoing again and executing a brand new action must clear the redo tail
      await store.undoLastAction();
      assert.equal(store.getUndoHistory().can_redo, true);
      store.updateTopic(target.id, { title: 'Target Reference Renamed' });
      assert.equal(store.getUndoHistory().can_redo, false);
      assert.equal(store.getUndoHistory().redo_count, 0);
    });
  });

  it('soft-deletes and restores topic subtrees (with missing-parent fallback), cards, notes, extracts, media, tags, exam plans, tasks, sleep logs, external folders, and supports purge/empty', async () => {
    await withTempDir(async (extDir) => {
      fs.writeFileSync(path.join(extDir, 'sample.md'), '# External Doc\n\nContent', 'utf8');

      await withTempStore(async (store) => {
        // 1. Topic subtree cascade delete + restore + undo restore
        const rootTopic = store.createTopic({ title: 'Root Subtree', body: 'Root text.' });
        const childTopic = store.createTopic({
          title: 'Child Subtree',
          body: 'Child text with concept.',
          parent_id: rootTopic.id,
        });
        const { extract: childExtract } = await store.createExtract({
          topic_id: childTopic.id,
          text: 'Child text with concept.',
        });
        const childCardRes = await store.createCard({
          topic_id: childTopic.id,
          extract_id: childExtract.id,
          kind: 'qa',
          front: 'What is the child concept?',
          back: 'Subtree concept.',
        });
        const childCard = childCardRes.cards[0]!;
        await store.submitReview({ card_id: childCard.id, rating: 3, duration_ms: 1200 });

        const delSubtree = store.deleteTopic(rootTopic.id, { cascade: true });
        assert.equal(delSubtree.deleted_count, 2);
        assert.equal(store.getTopic(rootTopic.id), null);
        assert.equal(store.getTopic(childTopic.id), null);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM cards WHERE id = ?', childCard.id), 0);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', childCard.id), 0);

        const trashAfterSubtree = store.listTrash();
        assert.equal(trashAfterSubtree.count, 1);
        const subtreeTrash = trashAfterSubtree.items[0]!;
        assert.equal(subtreeTrash.entity_type, 'topic');
        assert.equal(subtreeTrash.entity_id, rootTopic.id);

        const restoredSubtree = await store.restoreTrashItem(subtreeTrash.id);
        assert.equal(restoredSubtree.restored.entity_id, rootTopic.id);
        assert.ok(store.getTopic(rootTopic.id));
        assert.equal(store.getTopic(childTopic.id)?.parent_id, rootTopic.id);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM extracts WHERE id = ?', childExtract.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM cards WHERE id = ?', childCard.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', childCard.id), 1);
        assert.equal(store.listTrash().count, 0);

        // Undoing trash_restore removes restored subtree again; redoing brings it back
        const undoRestore = await store.undoLastAction();
        assert.equal(undoRestore.result.action_type, 'trash_restore');
        assert.equal(store.getTopic(rootTopic.id), null);
        assert.equal(store.listTrash().count, 1);
        await store.redoLastAction();
        assert.ok(store.getTopic(rootTopic.id));

        // 2. Missing-parent fallback on topic restore
        const parentTopic = store.createTopic({ title: 'Parent To Delete', body: 'Parent' });
        const orphanChild = store.createTopic({
          title: 'Orphan Child',
          body: 'Child',
          parent_id: parentTopic.id,
        });
        store.deleteTopic(orphanChild.id);
        store.deleteTopic(parentTopic.id);
        const orphanTrash = store.listTrash().items.find((item) => item.entity_id === orphanChild.id);
        assert.ok(orphanTrash);
        await store.restoreTrashItem(orphanTrash.id);
        const restoredOrphan = store.getTopic(orphanChild.id);
        assert.ok(restoredOrphan);
        assert.equal(restoredOrphan.parent_id, null);

        // 3. Card, Note, Extract, Media, Tag Schema, Exam Plan, Sleep Log, Incremental Task, External Folder
        const soloCard = (
          await store.createCard({
            topic_id: rootTopic.id,
            kind: 'qa',
            front: 'Solo Q',
            back: 'Solo A',
          })
        ).cards[0]!;
        await store.deleteCard(soloCard.id);

        const { note } = await store.createNote({
          title: 'Evergreen Note',
          body: 'Atomic insight with {{c1::spaced repetition}} and [[Root Subtree]].',
          topic_id: rootTopic.id,
        });
        await store.deleteNote(note.id);

        const { extract: freshExtract } = await store.createExtract({
          topic_id: rootTopic.id,
          text: 'Root text.',
          note_annotation: 'Important clue',
        });
        store.deleteExtract(freshExtract.id);

        const media = store.createMediaItem({
          kind: 'audio',
          title: 'Lecture Audio',
          external_url: 'https://example.com/lecture.mp3',
          topic_id: rootTopic.id,
        });
        store.deleteMediaItem(media.id);

        const schema = store.createTagSchema({
          tag_name: 'papers',
          description: 'Research papers',
          columns: [{ key: 'year', label: 'Year', type: 'number' }],
        });
        store.upsertTagRow(schema.id, {
          title: 'Memory Systems 2026',
          values: { year: '2026' },
        });
        store.deleteTagSchema(schema.id);

        const examProjection = await store.createExamPlan({
          title: 'Midterm Exam',
          exam_date_ms: Date.now() + 14 * 86_400_000,
          scope_topic_id: rootTopic.id,
        });
        const exam = examProjection.plan;
        store.deleteExamPlan(exam.id);

        const sleep = store.createSleepLog({
          sleep_start_ms: Date.now() - 8 * 3_600_000,
          wake_end_ms: Date.now() - 300_000,
          quality: 5,
          note: 'Deep sleep',
        });
        store.deleteSleepLog(sleep.id);

        const task = store.createIncrementalTask({
          title: 'Synthesize chapter 3',
          topic_id: rootTopic.id,
        });
        store.deleteIncrementalTask(task.id);

        const { folder } = store.addExternalFolder({ folder_path: extDir, label: 'Local Notes' });
        store.removeExternalFolder(folder.id);

        const trashAll = store.listTrash();
        const byType = new Map<string, TrashItem>();
        for (const item of trashAll.items) {
          if (!byType.has(item.entity_type)) byType.set(item.entity_type, item);
        }
        for (const expectedType of [
          'card',
          'note',
          'extract',
          'media',
          'tag_schema',
          'exam_plan',
          'sleep_log',
          'incremental_task',
          'external_folder',
        ]) {
          assert.ok(byType.has(expectedType), `expected trash item for ${expectedType}`);
        }

        // Restore each one and verify DB resurrection
        for (const expectedType of [
          'card',
          'note',
          'extract',
          'media',
          'tag_schema',
          'exam_plan',
          'sleep_log',
          'incremental_task',
          'external_folder',
        ]) {
          const item = byType.get(expectedType)!;
          await store.restoreTrashItem(item.id);
        }

        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM cards WHERE id = ?', soloCard.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM notes WHERE id = ?', note.id), 1);
        assert.equal(
          queryRow<{ status: string }>(store.db, 'SELECT status FROM extracts WHERE id = ?', freshExtract.id)?.status,
          'active',
        );
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM media_items WHERE id = ?', media.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM tag_schemas WHERE id = ?', schema.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM tag_rows WHERE schema_id = ?', schema.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM exam_plans WHERE id = ?', exam.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM sleep_logs WHERE id = ?', sleep.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM incremental_tasks WHERE id = ?', task.id), 1);
        assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM external_folders WHERE id = ?', folder.id), 1);

        // Purge single item + empty remaining trash
        const purgeCandidateA = store.createTopic({ title: 'Purge A', body: 'A' });
        const purgeCandidateB = store.createTopic({ title: 'Purge B', body: 'B' });
        store.deleteTopic(purgeCandidateA.id);
        store.deleteTopic(purgeCandidateB.id);

        const trashBeforePurge = store.listTrash();
        assert.ok(trashBeforePurge.count >= 2);
        const itemA = trashBeforePurge.items.find((item) => item.entity_id === purgeCandidateA.id)!;
        const purgedOne = store.purgeTrashItem(itemA.id);
        assert.equal(purgedOne.purged, true);
        assert.equal(store.listTrash().count, trashBeforePurge.count - 1);

        const emptied = store.emptyTrash();
        assert.ok(emptied.purged_count >= 1);
        assert.equal(store.listTrash().count, 0);
        assert.equal(store.getTelemetry().trash_count, 0);
      });
    });
  });

  it('tracks entity_revisions for topics, cards, and notes (including legacy note_revisions merge) and restores reversibly', async () => {
    await withTempStore(async (store) => {
      // Topic revision + restore + undo restore
      const topic = store.createTopic({
        title: 'Topic V1',
        body: 'Version 1 body with [[Linked Node]].',
      });
      store.updateTopic(topic.id, {
        title: 'Topic V2',
        body: 'Version 2 rewritten body.',
      });
      const topicRevs = store.listRevisions('topic', topic.id);
      assert.equal(topicRevs.revisions.length, 1);
      assert.equal(topicRevs.revisions[0]!.title_before, 'Topic V1');
      assert.equal(topicRevs.revisions[0]!.body_before, 'Version 1 body with [[Linked Node]].');

      await store.restoreRevision(topicRevs.revisions[0]!.id);
      const topicRestored = store.getTopic(topic.id)!;
      assert.equal(topicRestored.title, 'Topic V1');
      assert.equal(topicRestored.body, 'Version 1 body with [[Linked Node]].');
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM wiki_links WHERE src_type = 'topic' AND src_id = ?`, topic.id),
        1,
      );
      assert.equal(store.listRevisions('topic', topic.id).revisions.length, 2);
      assert.equal(store.listRevisions('topic', topic.id).revisions[0]!.reason, 'restore_revision');

      // Undoing the revision restore reverts back to V2
      await store.undoLastAction();
      assert.equal(store.getTopic(topic.id)?.title, 'Topic V2');
      assert.equal(store.getTopic(topic.id)?.body, 'Version 2 rewritten body.');

      // Card revision + restore
      const card = (
        await store.createCard({
          topic_id: topic.id,
          kind: 'qa',
          front: 'Card Front V1',
          back: 'Card Back V1',
        })
      ).cards[0]!;
      await store.updateCard(card.id, {
        front: 'Card Front V2',
        back: 'Card Back V2',
        suspended: 1,
      });
      const cardRevs = store.listRevisions('card', card.id);
      assert.equal(cardRevs.revisions.length, 1);
      await store.restoreRevision(cardRevs.revisions[0]!.id);
      const restoredCardRow = queryRow<{ front: string; back: string; suspended: number }>(
        store.db,
        'SELECT front, back, suspended FROM cards WHERE id = ?',
        card.id,
      );
      assert.equal(restoredCardRow?.front, 'Card Front V1');
      assert.equal(restoredCardRow?.back, 'Card Back V1');
      assert.equal(Number(restoredCardRow?.suspended), 0);

      // Note revision + legacy note_revisions merge & restore
      const { note } = await store.createNote({
        title: 'Legacy Note',
        body: 'Note V1 body',
      });
      const legacyRevId = 'rev_legacy_test_001';
      store.db
        .prepare(
          `INSERT INTO note_revisions (id, note_id, body_before, body_after, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(legacyRevId, note.id, 'Note V0 Legacy Body', 'Note V1 body', '历史迁移', Date.now() - 10_000);

      await store.updateNote(note.id, {
        body: 'Note V2 body',
        reason: 'v2 edit',
      });

      const noteRevs = store.listRevisions('note', note.id);
      assert.ok(noteRevs.revisions.some((rev) => rev.id === legacyRevId));
      assert.ok(noteRevs.revisions.some((rev) => rev.body_after === 'Note V2 body'));

      await store.restoreRevision(legacyRevId);
      assert.equal(
        queryRow<{ body: string }>(store.db, 'SELECT body FROM notes WHERE id = ?', note.id)?.body,
        'Note V0 Legacy Body',
      );
    });
  });

  it('restores review_log and FSRS schedule when undoing forgetCard', async () => {
    await withTempStore(async (store) => {
      const topic = store.createTopic({ title: 'Memory Topic', body: 'Spaced repetition test.' });
      const card = (
        await store.createCard({
          topic_id: topic.id,
          kind: 'qa',
          front: 'What is FSRS?',
          back: 'Free Spaced Repetition Scheduler',
        })
      ).cards[0]!;

      await store.submitReview({ card_id: card.id, rating: 3, duration_ms: 1500 });
      const beforeForget = queryRow<{ reps: number; stability: number; difficulty: number; due_at: number }>(
        store.db,
        'SELECT reps, stability, difficulty, due_at FROM cards WHERE id = ?',
        card.id,
      )!;
      assert.equal(Number(beforeForget.reps), 1);
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 1);

      const forgot = await store.forgetCard(card.id);
      assert.equal(forgot.deleted_reviews, 1);
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 0);
      assert.equal(
        Number(queryRow<{ reps: number }>(store.db, 'SELECT reps FROM cards WHERE id = ?', card.id)?.reps ?? -1),
        0,
      );

      const undone = await store.undoLastAction();
      assert.equal(undone.result.action_type, 'card_forget');
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 1);
      const afterUndo = queryRow<{ reps: number; stability: number; difficulty: number; due_at: number }>(
        store.db,
        'SELECT reps, stability, difficulty, due_at FROM cards WHERE id = ?',
        card.id,
      )!;
      assert.equal(Number(afterUndo.reps), Number(beforeForget.reps));
      assert.equal(Number(afterUndo.stability), Number(beforeForget.stability));
      assert.equal(Number(afterUndo.difficulty), Number(beforeForget.difficulty));
      assert.equal(Number(afterUndo.due_at), Number(beforeForget.due_at));
    });
  });

  it('supports undo and redo for splitTopic, promoteExtractToTopic, advanceTopic, snoozeCards, submitReview, and vocab mutations', async () => {
    await withTempStore(async (store) => {
      // 1. splitTopic
      const parent = store.createTopic({
        title: 'Long Chapter',
        body: 'Intro paragraph.\n\nSplit section text.\n\nOutro paragraph.',
      });
      const split = store.splitTopic(parent.id, {
        child_title: 'Extracted Section',
        split_text: 'Split section text.',
        remove_from_parent: true,
      });
      assert.ok(store.getTopic(split.child.id));
      assert.ok(store.getTopic(parent.id)?.body.includes('[[Extracted Section]]'));

      await store.undoLastAction();
      assert.equal(store.getTopic(split.child.id), null);
      assert.ok(store.getTopic(parent.id)?.body.includes('Split section text.'));

      await store.redoLastAction();
      assert.ok(store.getTopic(split.child.id));
      assert.ok(store.getTopic(parent.id)?.body.includes('[[Extracted Section]]'));

      // 2. promoteExtractToTopic
      const { extract: ext } = await store.createExtract({ topic_id: parent.id, text: 'Intro paragraph.' });
      const promoted = store.promoteExtractToTopic(ext.id, { title: 'Promoted Intro' });
      assert.equal(promoted.extract.status, 'promoted');
      assert.ok(store.getTopic(promoted.child_topic.id));

      await store.undoLastAction();
      assert.equal(store.getTopic(promoted.child_topic.id), null);
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM extracts WHERE id = ?', ext.id)?.status,
        'active',
      );

      await store.redoLastAction();
      assert.ok(store.getTopic(promoted.child_topic.id));
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM extracts WHERE id = ?', ext.id)?.status,
        'promoted',
      );

      // 3. advanceTopic
      const beforeAdvance = store.getTopic(parent.id)!;
      store.advanceTopic(parent.id, { dwell_ms: 4000, read_offset: 0.4 });
      const afterAdvance = store.getTopic(parent.id)!;
      assert.ok(afterAdvance.due_at > beforeAdvance.due_at);

      await store.undoLastAction();
      assert.equal(store.getTopic(parent.id)?.due_at, beforeAdvance.due_at);
      assert.equal(store.getTopic(parent.id)?.interval_days, beforeAdvance.interval_days);

      await store.redoLastAction();
      assert.equal(store.getTopic(parent.id)?.due_at, afterAdvance.due_at);

      // 4. snoozeCards
      const card = (
        await store.createCard({
          topic_id: parent.id,
          kind: 'qa',
          front: 'Snooze Q',
          back: 'Snooze A',
        })
      ).cards[0]!;
      const snoozed = await store.snoozeCards({ days: 5, topicId: parent.id });
      assert.equal(snoozed.snoozed, 1);
      const snoozedUntil = Number(
        queryRow<{ snoozed_until: number }>(store.db, 'SELECT snoozed_until FROM cards WHERE id = ?', card.id)
          ?.snoozed_until ?? 0,
      );
      assert.ok(snoozedUntil > Date.now());

      await store.undoLastAction();
      assert.equal(
        Number(
          queryRow<{ snoozed_until: number }>(store.db, 'SELECT snoozed_until FROM cards WHERE id = ?', card.id)
            ?.snoozed_until ?? -1,
        ),
        0,
      );

      await store.redoLastAction();
      assert.equal(
        Number(
          queryRow<{ snoozed_until: number }>(store.db, 'SELECT snoozed_until FROM cards WHERE id = ?', card.id)
            ?.snoozed_until ?? 0,
        ),
        snoozedUntil,
      );

      // 5. submitReview
      await store.snoozeCards({ days: 0, topicId: parent.id });
      await store.submitReview({ card_id: card.id, rating: 4, duration_ms: 900 });
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 1);

      await store.undoLastAction();
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 0);

      await store.redoLastAction();
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', card.id), 1);

      // 6. vocab upsert, update, batchMarkKnown
      const vocabTopic = store.createTopic({
        title: 'English Passage',
        body: 'Cognitive resilience develops quickly through deliberate practice.',
      });
      const word = store.upsertVocab({
        word: 'resilience',
        status: 'learning',
        meaning: '韧性',
        topic_id: vocabTopic.id,
      });
      assert.equal(word.status, 'learning');

      await store.undoLastAction();
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM vocab_words WHERE id = ?', word.id), 0);

      await store.redoLastAction();
      assert.equal(countRows(store.db, 'SELECT COUNT(*) AS c FROM vocab_words WHERE id = ?', word.id), 1);

      store.updateVocab(word.id, { level: 3, meaning: '复原力' });
      assert.equal(
        queryRow<{ level: number; meaning: string }>(
          store.db,
          'SELECT level, meaning FROM vocab_words WHERE id = ?',
          word.id,
        )?.meaning,
        '复原力',
      );
      await store.undoLastAction();
      assert.equal(
        queryRow<{ meaning: string }>(store.db, 'SELECT meaning FROM vocab_words WHERE id = ?', word.id)?.meaning,
        '韧性',
      );
      await store.redoLastAction();
      assert.equal(
        queryRow<{ meaning: string }>(store.db, 'SELECT meaning FROM vocab_words WHERE id = ?', word.id)?.meaning,
        '复原力',
      );

      const newWord = store.upsertVocab({
        word: 'cognitive',
        status: 'new',
        topic_id: vocabTopic.id,
      });
      const batchRes = store.batchMarkVocabKnown({
        words: ['resilience', 'cognitive', 'deliberate'],
        topic_id: vocabTopic.id,
      });
      assert.equal(batchRes.marked_count, 2);
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM vocab_words WHERE id = ?', word.id)?.status,
        'learning',
      );
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM vocab_words WHERE id = ?', newWord.id)?.status,
        'known',
      );
      assert.equal(
        queryRow<{ status: string }>(
          store.db,
          `SELECT status FROM vocab_words WHERE normalized = 'deliberate'`,
        )?.status,
        'known',
      );
      await store.undoLastAction();
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM vocab_words WHERE id = ?', newWord.id)?.status,
        'new',
      );
      assert.equal(
        countRows(store.db, `SELECT COUNT(*) AS c FROM vocab_words WHERE normalized = 'deliberate'`),
        0,
      );
      await store.redoLastAction();
      assert.equal(
        queryRow<{ status: string }>(store.db, 'SELECT status FROM vocab_words WHERE id = ?', newWord.id)?.status,
        'known',
      );
      assert.equal(
        queryRow<{ status: string }>(
          store.db,
          `SELECT status FROM vocab_words WHERE normalized = 'deliberate'`,
        )?.status,
        'known',
      );
    });
  });

  it('handles custom font upload, validation, binary serving, settings reset on delete, and safety HTTP routes', async () => {
    await withTempStore(async (store) => {
      const srv = await startTestServer(createApiHandler(store));
      try {
        // Upload valid .woff2 with URL-encoded Chinese display name
        const woff2Bytes = makeValidWoff2();
        const uploadWoff2 = await httpRequest(srv.baseUrl, 'POST', '/api/fonts', {
          body: woff2Bytes,
          headers: {
            'Content-Type': 'font/woff2',
            'X-File-Name': encodeURIComponent('霞鹜文楷.woff2'),
            'X-Font-Name': encodeURIComponent('霞鹜文楷自定义'),
          },
        });
        assert.equal(uploadWoff2.status, 201);
        assert.equal(uploadWoff2.json?.ok, true);
        const woff2Item = uploadWoff2.json?.data as CustomFontItem;
        assert.equal(woff2Item.name, '霞鹜文楷自定义');
        assert.equal(woff2Item.format, 'woff2');
        assert.equal(woff2Item.mime, 'font/woff2');
        assert.equal(woff2Item.bytes, woff2Bytes.length);
        assert.equal(woff2Item.url, `/api/fonts/${encodeURIComponent(woff2Item.id)}/file`);

        // Upload valid .ttf
        const ttfBytes = makeValidTtf();
        const uploadTtf = await httpRequest(srv.baseUrl, 'POST', '/api/fonts', {
          body: ttfBytes,
          headers: {
            'Content-Type': 'font/ttf',
            'X-File-Name': encodeURIComponent('BookSerif.ttf'),
          },
        });
        assert.equal(uploadTtf.status, 201);
        const ttfItem = uploadTtf.json?.data as CustomFontItem;
        assert.equal(ttfItem.format, 'ttf');
        assert.equal(ttfItem.mime, 'font/ttf');

        // Reject invalid extension
        const badExt = await httpRequest(srv.baseUrl, 'POST', '/api/fonts', {
          body: woff2Bytes,
          headers: { 'X-File-Name': encodeURIComponent('malware.exe') },
        });
        assert.equal(badExt.status, 400);

        // Reject corrupt/mismatched magic bytes
        const badMagic = await httpRequest(srv.baseUrl, 'POST', '/api/fonts', {
          body: Buffer.from('not-a-real-font-file-at-all', 'utf8'),
          headers: { 'X-File-Name': encodeURIComponent('fake.woff2') },
        });
        assert.equal(badMagic.status, 400);

        // Reject missing X-File-Name header
        const missingHeader = await httpRequest(srv.baseUrl, 'POST', '/api/fonts', {
          body: woff2Bytes,
        });
        assert.equal(missingHeader.status, 400);

        // List fonts
        const listRes = await httpRequest(srv.baseUrl, 'GET', '/api/fonts');
        assert.equal(listRes.status, 200);
        const listed = (listRes.json?.data as { fonts: CustomFontItem[] }).fonts;
        assert.equal(listed.length, 2);

        // Serve binary font file with proper MIME & private immutable Cache-Control
        const fileRes = await httpRequest(srv.baseUrl, 'GET', woff2Item.url);
        assert.equal(fileRes.status, 200);
        assert.equal(fileRes.headers['content-type'], 'font/woff2');
        assert.equal(fileRes.headers['cache-control'], 'private, max-age=31536000, immutable');
        assert.deepEqual(fileRes.raw, woff2Bytes);

        // Activate custom font in settings via PATCH /api/settings
        const patchSettings = await httpRequest(srv.baseUrl, 'PATCH', '/api/settings', {
          json: {
            read_font_family: 'custom',
            read_font_custom_family: woff2Item.family,
          },
        });
        assert.equal(patchSettings.status, 200);
        assert.equal(store.readFontFamily, 'custom');
        assert.equal(store.readFontCustomFamily, woff2Item.family);

        // Delete active custom font -> removes file, deletes DB row, and resets settings to serif
        const delFont = await httpRequest(
          srv.baseUrl,
          'DELETE',
          `/api/fonts/${encodeURIComponent(woff2Item.id)}`,
        );
        assert.equal(delFont.status, 200);
        assert.equal((delFont.json?.data as { deleted: boolean }).deleted, true);
        assert.equal(store.readFontFamily, 'serif');
        assert.equal(store.readFontCustomFamily, '');
        assert.equal(fs.existsSync(path.join(store.fontsDir, woff2Item.file_name)), false);

        const missingFileRes = await httpRequest(srv.baseUrl, 'GET', woff2Item.url);
        assert.equal(missingFileRes.status, 404);

        // Safety HTTP endpoints smoke check
        const emptyUndoRes = await httpRequest(srv.baseUrl, 'POST', '/api/actions/undo');
        assert.equal(emptyUndoRes.status, 400);
        const emptyRedoRes = await httpRequest(srv.baseUrl, 'POST', '/api/actions/redo');
        assert.equal(emptyRedoRes.status, 400);

        const topic = store.createTopic({ title: 'HTTP Safety Topic', body: 'Initial body' });
        store.updateTopic(topic.id, { body: 'Edited body' });

        const revRes = await httpRequest(
          srv.baseUrl,
          'GET',
          `/api/revisions?entity_type=topic&entity_id=${encodeURIComponent(topic.id)}&limit=10`,
        );
        assert.equal(revRes.status, 200);
        const revList = (revRes.json?.data as { revisions: Array<{ id: string }> }).revisions;
        assert.equal(revList.length, 1);

        const restoreRevRes = await httpRequest(
          srv.baseUrl,
          'POST',
          `/api/revisions/${encodeURIComponent(revList[0]!.id)}/restore`,
        );
        assert.equal(restoreRevRes.status, 200);
        assert.equal(store.getTopic(topic.id)?.body, 'Initial body');

        const historyRes = await httpRequest(srv.baseUrl, 'GET', '/api/actions/history?limit=10');
        assert.equal(historyRes.status, 200);
        assert.equal((historyRes.json?.data as { can_undo: boolean }).can_undo, true);

        const undoHttp = await httpRequest(srv.baseUrl, 'POST', '/api/actions/undo');
        assert.equal(undoHttp.status, 200);
        assert.equal(store.getTopic(topic.id)?.body, 'Edited body');

        const redoHttp = await httpRequest(srv.baseUrl, 'POST', '/api/actions/redo');
        assert.equal(redoHttp.status, 200);
        assert.equal(store.getTopic(topic.id)?.body, 'Initial body');

        store.deleteTopic(topic.id);
        const trashListRes = await httpRequest(srv.baseUrl, 'GET', '/api/trash');
        assert.equal(trashListRes.status, 200);
        const trashItems = (trashListRes.json?.data as { items: TrashItem[]; count: number }).items;
        assert.equal(trashItems.length, 1);

        const restoreTrashRes = await httpRequest(
          srv.baseUrl,
          'POST',
          `/api/trash/${encodeURIComponent(trashItems[0]!.id)}/restore`,
        );
        assert.equal(restoreTrashRes.status, 200);
        assert.ok(store.getTopic(topic.id));
      } finally {
        await srv.close();
      }
    });
  });

  it('tags English words and segments mixed English/Chinese text accurately with shared/posTagger', () => {
    assert.equal(tagEnglishWord('the'), null);
    assert.equal(tagEnglishWord('a'), null);
    assert.equal(tagEnglishWord('She', undefined, 'quickly', true), 'pron');
    assert.equal(tagEnglishWord('quickly', 'she', 'builds'), 'adv');
    assert.equal(tagEnglishWord('in', 'memory', 'modern'), 'prep');
    assert.equal(tagEnglishWord('and', 'reading', 'writing'), 'conj');
    assert.equal(tagEnglishWord('developing', 'is', 'systems'), 'verb');
    assert.equal(tagEnglishWord('cognitive', 'a', 'architecture'), 'adj');
    assert.equal(tagEnglishWord('architecture', 'cognitive', 'with'), 'noun');
    assert.equal(tagEnglishWord("don't", 'we', 'know'), 'verb');

    const mixed = '阅读笔记：She quickly builds a resilient memory system in modern cognition and review.';
    const segments = segmentTextWithPos(mixed);
    assert.equal(segments.map((seg) => seg.text).join(''), mixed);

    const zhPrefix = segments[0]!;
    assert.equal(zhPrefix.kind, 'plain');
    assert.equal(zhPrefix.text, '阅读笔记：');

    const wordMap = new Map(
      segments.filter((seg) => seg.kind === 'word').map((seg) => [seg.text.toLowerCase(), seg.pos]),
    );
    assert.equal(wordMap.get('she'), 'pron');
    assert.equal(wordMap.get('quickly'), 'adv');
    assert.equal(wordMap.get('in'), 'prep');
    assert.equal(wordMap.get('and'), 'conj');
    assert.equal(wordMap.has('a'), false);

    // Filtering via enabledTags keeps only requested tags as kind === 'word'
    const onlyVerbsAndPreps = segmentTextWithPos(mixed, new Set<PosTag>(['verb', 'prep']));
    assert.equal(onlyVerbsAndPreps.map((seg) => seg.text).join(''), mixed);
    for (const seg of onlyVerbsAndPreps) {
      if (seg.kind === 'word') {
        assert.ok(seg.pos === 'verb' || seg.pos === 'prep');
      }
    }

    // Pure Chinese text returns single plain segment
    const pureZh = segmentTextWithPos('纯中文段落，不包含英文。');
    assert.deepEqual(pureZh, [{ kind: 'plain', text: '纯中文段落，不包含英文。' }]);
  });
});
