import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planVaultChapters } from '../server/vault/vaultIoService.ts';
import { createZipArchive } from '../server/vault/zipArchive.ts';
import { withTempStore } from './helpers.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

const toBase64 = (input: string | Uint8Array): string => Buffer.from(input).toString('base64');

describe('vaultIoService hardening', () => {
  it('rejects empty items, invalid base64, and unsupported extensions', async () => {
    await withTempStore(async (store) => {
      await assert.rejects(() => store.importVaultFiles({ items: [] }), { name: 'ValidationError' });
      await assert.rejects(
        () => store.importVaultFiles({ items: [{ filename: 'bad.md', content_base64: '%%%invalid%%%' }] }),
        { name: 'ValidationError' },
      );
      await assert.rejects(
        () => store.importVaultFiles({ items: [{ filename: 'odd.md', content_base64: 'abc' }] }),
        { name: 'ValidationError' },
      );
      await assert.rejects(
        () => store.importVaultFiles({ items: [{ filename: 'drop.exe', content_base64: toBase64('MZ') }] }),
        { name: 'ValidationError' },
      );
    });
  });

  it('decodes data-URI base64 with whitespace and handles note/inbox targets', async () => {
    await withTempStore(async (store) => {
      const md = '# Chemistry\n\nWater is {{c1::H2O}} and salt is {{c2::NaCl}}.';
      const raw = toBase64(md);
      const spaced = `data:text/markdown;base64, ${raw.slice(0, 8)}\n  ${raw.slice(8)} `;

      const noteRes = await store.importVaultFiles({
        target: 'note',
        items: [{ filename: 'chem.md', content_base64: spaced }],
      });
      assert.equal(noteRes.created_notes.length, 1);
      assert.ok(noteRes.auto_cards >= 2);

      const inboxRes = await store.importVaultFiles({
        target: 'inbox',
        items: [{ filename: 'clip.md', content_base64: toBase64('# Inbox Clip\n\nQuick note.') }],
      });
      assert.equal(inboxRes.created_topics.length, 1);
      const topic = store.getTopic(inboxRes.created_topics[0]!.id);
      assert.ok(topic);
      assert.equal(topic.parent_id, null);
      assert.equal(topic.source_kind, 'paste');
    });
  });

  it('rewrites relative & URI-encoded ZIP image links with query/hash suffixes cleanly', async () => {
    await withTempStore(async (store) => {
      const lessonMd = [
        '# Lesson One',
        '',
        '![Diagram](./img/pic.png?v=1)',
        '![Encoded](./img/my%20chart.png#top)',
        '![Escape](../../../secret.png)',
      ].join('\n');

      const zipBytes = createZipArchive([
        { path: 'course/unit-1/lesson.md', data: Buffer.from(lessonMd, 'utf8') },
        { path: 'course/unit-1/img/pic.png', data: PNG_BYTES },
        { path: 'course/unit-1/img/my chart.png', data: PNG_BYTES },
      ]);

      const res = await store.importVaultFiles({
        items: [{ filename: 'bundle.zip', content_base64: toBase64(zipBytes) }],
      });
      assert.ok(res.saved_assets >= 2);
      const lesson = store.listTopics().find((t) => t.title === 'Lesson One');
      assert.ok(lesson);
      assert.ok(!lesson.body.includes('./img/pic.png'));
      assert.ok(!lesson.body.includes('./img/my%20chart.png'));
      assert.match(lesson.body, /!\[Diagram\]\(assets\//);
      assert.match(lesson.body, /!\[Encoded\]\(assets\//);
      assert.ok(lesson.body.includes('![Escape](../../../secret.png)'));
    });
  });

  it('hardens importVaultText title fallback and note tag trimming', async () => {
    await withTempStore(async (store) => {
      await assert.rejects(() => store.importVaultText({ text: '   \n\t  ' }), { name: 'ValidationError' });

      const longLine = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz';
      const fallback = await store.importVaultText({ text: `\n\n${longLine}\nSecond line.` });
      assert.equal(fallback.title, longLine.slice(0, 42));

      const noteRes = await store.importVaultText({
        target: 'note',
        title: 'Tagged',
        text: 'Body text',
        tags: ['  alpha ', '', '   ', 'beta'],
      });
      const note = store.listNotes().find((n) => n.id === noteRes.id);
      assert.ok(note);
      assert.equal(note.tags, 'alpha, beta');
    });
  });

  it('rechunks volume plans when target_chars >= 200 and ignores < 200 or NaN', () => {
    assert.throws(() => planVaultChapters({ content: '   ' }), { name: 'ValidationError' });
    const para = 'Incremental reading decomposes dense material into durable memory units across intervals.';
    const volumeText = Array.from({ length: 14 }, (_, i) => `${i + 1}. ${para}`).join('\n\n');

    const baseline = planVaultChapters({ content: volumeText });
    const rechunked = planVaultChapters({ content: volumeText, target_chars: 250 });
    const tooSmall = planVaultChapters({ content: volumeText, target_chars: 199 });
    const nanTarget = planVaultChapters({ content: volumeText, target_chars: Number.NaN });

    assert.ok(rechunked.chapters.length >= 2);
    assert.equal(tooSmall.chapters.length, baseline.chapters.length);
    assert.equal(nanTarget.chapters.length, baseline.chapters.length);
    for (const plan of [baseline, rechunked, tooSmall, nanTarget]) {
      assert.equal(plan.total_chars, plan.chapters.reduce((sum, ch) => sum + ch.chars, 0));
    }
  });

  it('validates importChapters parent_id, sanitizes titles, and clamps priority', async () => {
    await withTempStore(async (store) => {
      assert.throws(() => store.importChapters({ book_title: '', chapters: [{ title: 'A', body: 'B' }] }), {
        name: 'ValidationError',
      });
      assert.throws(() => store.importChapters({ book_title: 'Book', chapters: [] }), {
        name: 'ValidationError',
      });
      assert.throws(
        () =>
          store.importChapters({
            book_title: 'Orphan',
            parent_id: 'nonexistent-parent-id',
            chapters: [{ title: 'Ch1', body: 'Body' }],
          }),
        { name: 'NotFoundError' },
      );

      const imported = store.importChapters({
        book_title: 'Hardened Book',
        priority: 999,
        chapters: [
          { title: '', body: 'First' },
          { title: '   ', body: 'Second' },
          { title: 'Explicit', body: 'Third' },
        ],
      });
      assert.equal(imported.total_chapters, 3);
      assert.deepEqual(imported.created_topics.map((t) => t.title), ['第 1 章', '第 2 章', 'Explicit']);
      const firstTopic = store.getTopic(imported.created_topics[0]!.id);
      assert.ok(firstTopic);
      assert.ok(firstTopic.priority >= 0 && firstTopic.priority <= 100);
    });
  });
});
