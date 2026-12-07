import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { StoreContext } from '../server/db/context.ts';
import { createCardsBatch } from '../server/domains/cardsService.ts';
import { htmlToCleanMarkdown, jsonToMarkdown } from '../server/vault/clipperAndConverters.ts';
import { VAULT_STATE_FILENAME } from '../server/vault/vaultFormat.ts';
import { resolveSafeVaultDeletePath, syncVaultPushData } from '../server/vault/vaultSync.ts';
import { countRows, queryRow, withTempDir, withTempStore } from './helpers.ts';

describe('Vault 同步清理与剪藏转换器安全边界加固', () => {
  it('resolveSafeVaultDeletePath 与 syncVaultPushData 阻止路径穿越、绝对路径与符号链接越界删除，同时清理合法过期文件', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        const outsideRelTarget = path.join(dir, 'outside.txt');
        const outsideAbsTarget = path.join(dir, 'outside-abs.txt');
        const outsideSymTarget = path.join(dir, 'outside-sym-target.txt');
        const outsideExtraTarget = path.join(dir, 'outside-extra.txt');
        fs.writeFileSync(outsideRelTarget, 'keep-rel', 'utf8');
        fs.writeFileSync(outsideAbsTarget, 'keep-abs', 'utf8');
        fs.writeFileSync(outsideSymTarget, 'keep-sym', 'utf8');
        fs.writeFileSync(outsideExtraTarget, 'keep-extra', 'utf8');

        const readingDir = path.join(ctx.vaultDir, 'reading');
        fs.mkdirSync(readingDir, { recursive: true });
        const staleFile = path.join(readingDir, 'stale-doc.md');
        fs.writeFileSync(staleFile, '# Stale', 'utf8');
        const symlinkInVault = path.join(readingDir, 'evil-link.md');
        fs.symlinkSync(outsideSymTarget, symlinkInVault);

        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, ''), null);
        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, '../outside.txt'), null);
        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, 'reading/../../outside.txt'), null);
        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, '..\\outside.txt'), null);
        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, 'reading/a\0b.md'), null);
        assert.equal(resolveSafeVaultDeletePath(ctx.vaultDir, outsideAbsTarget), null);
        assert.equal(
          resolveSafeVaultDeletePath(ctx.vaultDir, 'reading/stale-doc.md'),
          path.resolve(ctx.vaultDir, 'reading/stale-doc.md'),
        );

        const poisonedManifest = {
          version: 1,
          entries: {
            '../outside.txt': { id: 'bad-rel', kind: 'topic', sha1: '0', mtime_ms: 0 },
            [outsideAbsTarget]: { id: 'bad-abs', kind: 'topic', sha1: '0', mtime_ms: 0 },
            'reading/evil-link.md': { id: 'bad-sym', kind: 'topic', sha1: '0', mtime_ms: 0 },
            'reading/stale-doc.md': { id: 'ok-stale', kind: 'topic', sha1: '0', mtime_ms: 0 },
          },
        };
        fs.writeFileSync(
          path.join(ctx.vaultDir, VAULT_STATE_FILENAME),
          JSON.stringify(poisonedManifest, null, 2),
          'utf8',
        );

        syncVaultPushData(
          ctx,
          { topics: [], extracts: [], notes: [], cards: [], vocab: [] },
          ['../outside-extra.txt', outsideAbsTarget, 'reading/evil-link.md'],
        );

        assert.equal(fs.existsSync(outsideRelTarget), true);
        assert.equal(fs.existsSync(outsideAbsTarget), true);
        assert.equal(fs.existsSync(outsideSymTarget), true);
        assert.equal(fs.existsSync(outsideExtraTarget), true);
        assert.equal(fs.lstatSync(symlinkInVault).isSymbolicLink(), true);
        assert.equal(fs.existsSync(staleFile), false);
      } finally {
        await ctx.close();
      }
    });
  });

  it('htmlToCleanMarkdown 拦截控制字符绕过的危险协议并编码合法 URL 中的括号与空格', () => {
    const html = `<article>
      <p>
        <a href="java\tscript:alert(1)">TabJS</a>
        <a href="javascript\n:alert(2)">NewlineJS</a>
        <a href="java&#9;script:alert(3)">EntityTabJS</a>
        <a href="data:text/html,&lt;script&gt;alert(4)&lt;/script&gt;">DataLink</a>
        <a href="file:///etc/passwd">FileLink</a>
        <a href="vbscript:msgbox(1)">VbsLink</a>
        <a href="blob:https://example.com/1234">BlobLink</a>
        <a href="https://example.com/docs/my guide (v1).html">SafeAbs</a>
        <a href="/notes/item (2) &lt;raw&gt;.md">SafeRel</a>
        <a href="mailto:user@example.com">Mail</a>
      </p>
      <img src="java\tscript:alert(5)" alt="BadImg" />
      <img src="file:///etc/shadow" alt="BadFileImg" />
      <img src="/assets/chart (final) 1.png" alt="GoodImg" />
    </article>`;

    const withBase = htmlToCleanMarkdown(html, 'https://example.com/articles/post');
    assert.ok(!/javascript:/i.test(withBase.markdown));
    assert.ok(!/data:text\/html/i.test(withBase.markdown));
    assert.ok(!/file:\/\//i.test(withBase.markdown));
    assert.ok(!/vbscript:/i.test(withBase.markdown));
    assert.ok(!/blob:/i.test(withBase.markdown));
    assert.ok(withBase.markdown.includes('TabJS'));
    assert.ok(withBase.markdown.includes('NewlineJS'));
    assert.ok(withBase.markdown.includes('EntityTabJS'));
    assert.ok(withBase.markdown.includes('[SafeAbs](https://example.com/docs/my%20guide%20%28v1%29.html)'));
    assert.ok(withBase.markdown.includes('[SafeRel](https://example.com/notes/item%20%282%29%20%3Craw%3E.md)'));
    assert.ok(withBase.markdown.includes('[Mail](mailto:user@example.com)'));
    assert.ok(withBase.markdown.includes('![GoodImg](https://example.com/assets/chart%20%28final%29%201.png)'));
    assert.ok(!withBase.markdown.includes('BadImg'));
    assert.ok(!withBase.markdown.includes('BadFileImg'));

    const withoutBase = htmlToCleanMarkdown(html);
    assert.ok(!/javascript:/i.test(withoutBase.markdown));
    assert.ok(!/data:text\/html/i.test(withoutBase.markdown));
    assert.ok(!/file:\/\//i.test(withoutBase.markdown));
    assert.ok(withoutBase.markdown.includes('[SafeAbs](https://example.com/docs/my%20guide%20%28v1%29.html)'));
    assert.ok(withoutBase.markdown.includes('[SafeRel](/notes/item%20%282%29%20%3Craw%3E.md)'));
  });

  it('htmlToCleanMarkdown 完整剥离 iframe、object、embed、template、math 标签及其内容', () => {
    const html = `<!doctype html><html><body><article>
      <h1>安全剪藏正文</h1>
      <p>保留的正常段落内容足够长以触发正文提取逻辑，确保不会误删正常文本。</p>
      <iframe src="https://evil.example/embed">IFRAME_LEAK_PAYLOAD</iframe>
      <iframe src="https://evil.example/self" />
      <object data="https://evil.example/app.swf"><param name="x" value="y"/>OBJECT_LEAK_PAYLOAD</object>
      <embed src="https://evil.example/plugin.swf" />
      <embed src="https://evil.example/paired.swf">EMBED_LEAK_PAYLOAD</embed>
      <template><p>TEMPLATE_LEAK_PAYLOAD</p></template>
      <math><mi>x</mi><mtext>MATH_LEAK_PAYLOAD</mtext></math>
    </article></body></html>`;

    const res = htmlToCleanMarkdown(html, 'https://example.com/safe');
    assert.ok(res.markdown.includes('保留的正常段落内容足够长以触发正文提取逻辑'));
    assert.ok(!res.markdown.includes('IFRAME_LEAK_PAYLOAD'));
    assert.ok(!res.markdown.includes('OBJECT_LEAK_PAYLOAD'));
    assert.ok(!res.markdown.includes('EMBED_LEAK_PAYLOAD'));
    assert.ok(!res.markdown.includes('TEMPLATE_LEAK_PAYLOAD'));
    assert.ok(!res.markdown.includes('MATH_LEAK_PAYLOAD'));
  });

  it('jsonToMarkdown 对 500 层深嵌套对象与数组安全截断返回而不触发栈溢出', () => {
    let deepObj: Record<string, unknown> = { leaf: 'bottom-value' };
    for (let i = 0; i < 500; i++) {
      deepObj = { nested: deepObj };
    }
    const objResult = jsonToMarkdown(JSON.stringify(deepObj), 'deep-object.json');
    assert.equal(objResult.title, 'deep-object');
    assert.equal(typeof objResult.body, 'string');
    assert.ok(objResult.body.length > 0);

    let deepArr: unknown = 'array-leaf';
    for (let i = 0; i < 500; i++) {
      deepArr = [deepArr];
    }
    const arrResult = jsonToMarkdown(JSON.stringify(deepArr), 'deep-array.json');
    assert.equal(arrResult.title, 'deep-array');
    assert.equal(typeof arrResult.body, 'string');
  });

  it('多填空 sync_key 幂等创建无 UNIQUE 冲突，且 createCardsBatch 支持 extract_id 晋升', async () => {
    await withTempStore(async (store) => {
      const topic = store.createTopic({ title: 'MultiCloze Topic', body: 'Seed body for extract promotion.' });
      const { extract } = await store.createExtract({
        topic_id: topic.id,
        text: 'Seed body',
      });
      const ctx = (store as unknown as { ctx: StoreContext }).ctx;

      const singleFirst = await store.createCard({
        topic_id: topic.id,
        kind: 'cloze',
        front: 'Alpha {{c1::first}} and {{c2::second}}',
        sync_key: 'multi-single-key',
      });
      assert.equal(singleFirst.cards.length, 2);
      assert.notEqual(singleFirst.cards[0]!.id, singleFirst.cards[1]!.id);
      assert.notEqual(singleFirst.cards[0]!.sync_key, singleFirst.cards[1]!.sync_key);

      const singleRepeat = await store.createCard({
        topic_id: topic.id,
        kind: 'cloze',
        front: 'Alpha {{c1::first}} and {{c2::second}}',
        sync_key: 'multi-single-key',
      });
      assert.deepEqual(
        singleRepeat.cards.map((c) => c.id),
        singleFirst.cards.map((c) => c.id),
      );
      assert.equal(
        countRows(store.db, "SELECT COUNT(*) AS c FROM cards WHERE sync_key LIKE 'multi-single-key%'"),
        2,
      );

      const batchFirst = await createCardsBatch(ctx, [
        {
          topic_id: topic.id,
          extract_id: extract.id,
          kind: 'cloze',
          front: 'Beta {{c1::one}} and {{c2::two}}',
          sync_key: 'multi-batch-key',
        },
        {
          topic_id: topic.id,
          kind: 'qa',
          front: 'Exact single key?',
          back: 'Preserved verbatim',
          sync_key: 'single-exact-key',
        },
      ]);
      assert.equal(batchFirst.cards.length, 3);
      assert.equal(batchFirst.cards[0]!.extract_id, extract.id);
      assert.equal(batchFirst.cards[1]!.extract_id, extract.id);
      assert.equal(batchFirst.cards[2]!.sync_key, 'single-exact-key');

      const promotedExtract = queryRow<{ status: string }>(
        store.db,
        'SELECT status FROM extracts WHERE id = ?',
        extract.id,
      );
      assert.equal(promotedExtract?.status, 'promoted');

      const batchRepeat = await createCardsBatch(ctx, [
        {
          topic_id: topic.id,
          extract_id: extract.id,
          kind: 'cloze',
          front: 'Beta {{c1::one}} and {{c2::two}}',
          sync_key: 'multi-batch-key',
        },
        {
          topic_id: topic.id,
          kind: 'qa',
          front: 'Exact single key?',
          back: 'Preserved verbatim',
          sync_key: 'single-exact-key',
        },
      ]);
      assert.deepEqual(
        batchRepeat.cards.map((c) => c.id),
        batchFirst.cards.map((c) => c.id),
      );
      assert.equal(
        countRows(store.db, "SELECT COUNT(*) AS c FROM cards WHERE sync_key LIKE 'multi-batch-key%'"),
        2,
      );
    });
  });

  it('Vault 填空孤儿退相干、命名空间隔离与 Vault/Note 复习卡片原地重新激活', async () => {
    await withTempStore(async (store) => {
      const readingDir = path.join(store.vaultDir, 'reading');
      fs.mkdirSync(readingDir, { recursive: true });
      const mdPath = path.join(readingDir, 'Vault A3 Test.md');
      const topicId = 'tpc_vault_a3_test';
      const writeTopicMd = (body: string) => {
        fs.writeFileSync(
          mdPath,
          `---\nid: ${topicId}\ntitle: Vault A3 Test\n---\n\n${body}\n`,
          'utf8',
        );
      };

      writeTopicMd('Fact one {{c1::alpha}}.\nFact two {{c1::beta}}.');
      await store.syncVaultNow();

      const syncedCards = (await store.listCardsWithLiveRecall()).filter(
        (c) => c.topic_id === topicId && c.sync_key?.startsWith(`vault-cloze:${topicId}:`),
      );
      assert.equal(syncedCards.length, 2);
      const reviewedCloze = syncedCards.find((c) => c.back === 'alpha')!;
      const unreviewedCloze = syncedCards.find((c) => c.back === 'beta')!;
      assert.ok(reviewedCloze.numeric_note_id !== null);
      assert.equal(reviewedCloze.numeric_note_id, unreviewedCloze.numeric_note_id);
      assert.equal(
        countRows(store.db, "SELECT COUNT(*) AS c FROM reading_events WHERE kind = 'card_create' AND ref_id = ?", reviewedCloze.id),
        1,
      );

      const { cards: manualCards } = await store.createCard({
        topic_id: topicId,
        kind: 'qa',
        front: 'Manual question',
        back: 'Manual answer',
      });
      const manualCard = manualCards[0]!;
      assert.equal(manualCard.sync_key, null);

      await store.submitReview({ card_id: reviewedCloze.id, rating: 3, duration_ms: 1200 });

      writeTopicMd('Plain paragraph without any cloze.');
      await store.syncVaultNow();

      const afterClear = await store.listCardsWithLiveRecall();
      assert.equal(afterClear.find((c) => c.id === unreviewedCloze.id), undefined);
      const suspendedVaultCard = afterClear.find((c) => c.id === reviewedCloze.id)!;
      assert.ok(suspendedVaultCard);
      assert.equal(suspendedVaultCard.suspended, 1);
      assert.equal(suspendedVaultCard.reps, 1);
      const manualAfterClear = afterClear.find((c) => c.id === manualCard.id)!;
      assert.ok(manualAfterClear);
      assert.equal(manualAfterClear.suspended, 0);

      writeTopicMd('Restored fact {{c1::alpha}}.');
      await store.syncVaultNow();

      const afterRestore = await store.listCardsWithLiveRecall();
      const reactivatedVaultCard = afterRestore.find((c) => c.id === reviewedCloze.id)!;
      assert.ok(reactivatedVaultCard);
      assert.equal(reactivatedVaultCard.suspended, 0);
      assert.equal(reactivatedVaultCard.reps, 1);

      const createdNote = await store.createNote({
        title: 'Inline A3 Note',
        body: 'Memory rule :: {{c1::spaced repetition}} works.',
      });
      assert.equal(createdNote.synced_cards.length, 1);
      const noteCard = createdNote.synced_cards[0]!;
      assert.equal(
        countRows(store.db, "SELECT COUNT(*) AS c FROM reading_events WHERE kind = 'card_create' AND ref_id = ?", noteCard.id),
        1,
      );

      await store.submitReview({ card_id: noteCard.id, rating: 3, duration_ms: 900 });
      await store.updateNote(createdNote.note.id, { body: 'Temporarily removed inline card.' });

      const suspendedNoteCard = (await store.listCardsWithLiveRecall(Date.now(), [noteCard.id]))[0]!;
      assert.equal(suspendedNoteCard.suspended, 1);
      assert.equal(suspendedNoteCard.reps, 1);

      const restoredNote = await store.updateNote(createdNote.note.id, {
        body: 'Memory rule :: {{c1::spaced repetition}} works.',
      });
      assert.equal(restoredNote.synced_cards.length, 1);
      assert.equal(restoredNote.synced_cards[0]!.id, noteCard.id);
      assert.equal(restoredNote.synced_cards[0]!.suspended, 0);
      assert.equal(restoredNote.synced_cards[0]!.reps, 1);
    });
  });
});
