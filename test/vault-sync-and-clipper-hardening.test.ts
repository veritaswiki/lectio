import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { StoreContext } from '../server/db/context.ts';
import { htmlToCleanMarkdown, jsonToMarkdown } from '../server/vault/clipperAndConverters.ts';
import { VAULT_STATE_FILENAME } from '../server/vault/vaultFormat.ts';
import { resolveSafeVaultDeletePath, syncVaultPushData } from '../server/vault/vaultSync.ts';
import { withTempDir } from './helpers.ts';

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
});
