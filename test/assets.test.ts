import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  collectLocalAssetNames,
  isSafeAssetName,
  MAX_ASSET_BYTES,
  resolveAssetPath,
  rewriteMirrorImageRefs,
  saveAsset,
  sha256Hex,
  sniffImageType,
  validateAssetBuffer,
} from '../server/assets.ts';
import {
  buildImageMarkdown,
  parseImageBlock,
  replaceImageAlt,
  resolveAssetUrl,
} from '../shared/assets.ts';
import { parseBlock } from '../src/features/editor/markdown.ts';
import { withTempDir } from './helpers.ts';

/* ── 最简合法文件头：这里只验证魔数识别，不验证解码 ───────── */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

describe('图片路径解析', () => {
  it('独立成段的图片被识别为 image 块', () => {
    const name = `${'a'.repeat(64)}.png`;
    const p = parseBlock(`![图注](assets/${name})`);
    assert.equal(p.kind, 'image');
    assert.deepEqual(p.image, { alt: '图注', src: `assets/${name}` });
  });

  it('图片夹在文字里仍是普通段落（行内渲染）', () => {
    const p = parseBlock('前面 ![](assets/x.png) 后面');
    assert.equal(p.kind, 'p');
    assert.equal(p.image, undefined);
  });

  it('带空白的独立图片块也认', () => {
    assert.deepEqual(parseImageBlock('  ![a](assets/b.png)  '), { alt: 'a', src: 'assets/b.png' });
  });

  it('本地资产路径解析成 /api/assets', () => {
    const name = `${'b'.repeat(64)}.webp`;
    assert.equal(resolveAssetUrl(`assets/${name}`), `/api/assets/${name}`);
    assert.equal(resolveAssetUrl('assets/../etc/passwd'), null, '不允许路径穿越');
    assert.equal(resolveAssetUrl('assets/x.png'), null, '非内容哈希命名不认');
  });

  it('外部 http(s) 图片原样放行，危险协议拒绝', () => {
    assert.equal(resolveAssetUrl('https://example.com/a.png'), 'https://example.com/a.png');
    assert.equal(resolveAssetUrl('javascript:alert(1)'), null);
    assert.equal(resolveAssetUrl('data:image/png;base64,AAAA'), null);
  });

  it('改图注只换 alt，保留路径', () => {
    const name = `${'c'.repeat(64)}.jpg`;
    const raw = `![旧图注](assets/${name})`;
    const next = replaceImageAlt(raw, '新图注');
    assert.equal(next, `![新图注](assets/${name})`);
    assert.equal(replaceImageAlt('不是图片', 'x'), '不是图片');
  });

  it('alt 里的方括号会被清掉，避免破坏语法', () => {
    assert.equal(buildImageMarkdown('[草稿] 截图', 'assets/x.png'), '![草稿 截图](assets/x.png)');
  });
});

describe('图片类型识别与拒绝非图片', () => {
  it('认 PNG / JPEG / GIF / WebP 魔数', () => {
    assert.equal(sniffImageType(PNG)?.ext, 'png');
    assert.equal(sniffImageType(JPG)?.ext, 'jpg');
    assert.equal(sniffImageType(GIF)?.ext, 'gif');
    assert.equal(sniffImageType(WEBP)?.ext, 'webp');
  });

  it('文本、空文件、伪装扩展名都拒绝', () => {
    assert.equal(sniffImageType(Buffer.from('hello world')), null);
    assert.equal(sniffImageType(Buffer.alloc(0)), null);
    assert.throws(() => validateAssetBuffer(Buffer.from('not an image')), /只接受/);
    assert.throws(() => validateAssetBuffer(Buffer.alloc(0)), /空文件/);
  });
});

describe('内容哈希去重与落盘', () => {
  it('同内容两次上传只落一个文件，第二次标记 deduped', async () => {
    await withTempDir((dir) => {
      const first = saveAsset(dir, PNG);
      const second = saveAsset(dir, PNG);
      assert.equal(first.name, second.name);
      assert.equal(first.hash, sha256Hex(PNG));
      assert.equal(first.deduped, false);
      assert.equal(second.deduped, true);
      assert.equal(fs.readdirSync(dir).length, 1, '磁盘上只应有一个文件');
      assert.equal(first.rel_path, `assets/${first.name}`);
    }, 'symbiote-assets-');
  });

  it('不同内容得到不同文件名', async () => {
    await withTempDir((dir) => {
      const a = saveAsset(dir, PNG);
      const b = saveAsset(dir, JPG);
      assert.notEqual(a.name, b.name);
      assert.ok(a.name.endsWith('.png'));
      assert.ok(b.name.endsWith('.jpg'));
      assert.equal(fs.readdirSync(dir).length, 2);
    }, 'symbiote-assets-');
  });
});

describe('大小上限', () => {
  it('超过上限直接拒绝', async () => {
    const huge = Buffer.concat([PNG, Buffer.alloc(MAX_ASSET_BYTES)]);
    assert.throws(() => validateAssetBuffer(huge), /上限/);
    await withTempDir((dir) => {
      assert.throws(() => saveAsset(dir, huge), /上限/);
      assert.equal(fs.readdirSync(dir).length, 0, '拒绝时不应留垃圾文件');
    }, 'symbiote-assets-');
  });

  it('刚好等于上限可以通过', () => {
    const exact = Buffer.concat([PNG, Buffer.alloc(MAX_ASSET_BYTES - PNG.length)]);
    assert.doesNotThrow(() => validateAssetBuffer(exact));
  });
});

describe('资产文件名安全', () => {
  it('合法名通过，路径穿越与非法扩展名拒绝', () => {
    assert.ok(isSafeAssetName(`${'d'.repeat(64)}.png`));
    assert.ok(!isSafeAssetName('../secret.png'));
    assert.ok(!isSafeAssetName('/etc/passwd'));
    assert.ok(!isSafeAssetName(`${'d'.repeat(64)}.svg`));
    assert.ok(!isSafeAssetName(`${'d'.repeat(64)}.png/../../x`));
  });

  it('解析绝对路径时不越出 assets 目录', async () => {
    await withTempDir((dir) => {
      const ok = resolveAssetPath(dir, `${'e'.repeat(64)}.gif`);
      assert.ok(ok && ok.startsWith(dir));
      assert.equal(resolveAssetPath(dir, '../symbiote.db'), null);
      assert.equal(resolveAssetPath(dir, 'whatever.png'), null);
    }, 'symbiote-assets-');
  });
});

describe('镜像图片引用改写', () => {
  const name = `${'f'.repeat(64)}.png`;

  it('本地资产改成从 mirror/topics 可读的相对路径', () => {
    const body = `一段话\n\n![图](assets/${name})\n\n结尾`;
    assert.equal(
      rewriteMirrorImageRefs(body),
      `一段话\n\n![图](../assets/${name})\n\n结尾`,
    );
  });

  it('外部 URL 不动', () => {
    const body = '![远程](https://example.com/a.png)';
    assert.equal(rewriteMirrorImageRefs(body), body);
  });

  it('能列出正文引用的本地资产名（用于复制进 mirror/assets）', () => {
    const body = `![a](assets/${name}) 和 ![](assets/not-a-hash.png) 和 ![](https://x/y.png)`;
    assert.deepEqual(collectLocalAssetNames(body), [name]);
  });
});
