import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { saveAsset } from '../server/assets.ts';
import { createApiHandler } from '../server/router.ts';
import { cleanImportedTitle } from '../server/vault/clipperAndConverters.ts';
import {
  extractFrontmatterId,
  isValidDeterministicVaultId,
  migrateLegacyVaultLayout,
  sanitizeDeterministicVaultId,
} from '../server/vault/vaultFormat.ts';
import { archiveSourceFile } from '../server/vault/vaultClipAndExport.ts';
import { crc32, createZipArchive, extractZipArchive } from '../server/vault/zipArchive.ts';
import type {
  ChapterImportResult,
  ChapterPlanPayload,
  VaultFilePreview,
  VaultStatus,
  VaultTextCaptureResult,
} from '../shared/types.ts';
import { withTempStore } from './helpers.ts';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);

async function withHttpServer<T>(
  listener: http.RequestListener,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Progressive L0/L1/L2 + LLM Wiki 本地 Markdown Vault 与统一 I/O 管线', () => {
  it('生成多级 reading/ 目录树、L0/L1/L2 三层上下文、AGENTS.md/index.md/log.md、零侧车且兼容旧布局迁移', async () => {
    await withTempStore(async (store, dataDir) => {
      await store.resetWorkspace(false);
      const savedImg = saveAsset(store.assetsDir, PNG_BYTES);

      const rootFolder = store.createTopic({ title: '认知科学', body: '', is_folder: true });
      const subFolder = store.createTopic({ title: '记忆系统', body: '', parent_id: rootFolder.id, is_folder: true });
      const topic = store.createTopic({
        title: '工作记忆容量与块化',
        body: `人类工作记忆容量约为 {{c1::4±1}} 个组块。\n\n![模型图](${savedImg.rel_path})`,
        reference: 'Cowan, 2001',
        priority: 88,
        parent_id: subFolder.id,
      });
      const extRes = await store.createExtract({
        topic_id: topic.id,
        text: '组块化能够显著扩展有效记忆跨度',
        note_annotation: '与长期记忆图式联动',
        block_index: 0,
      });
      await store.createCard({
        topic_id: topic.id,
        extract_id: extRes.extract.id,
        kind: 'qa',
        front: '工作记忆的核心组块容量是多少？',
        back: '4±1 个组块 (Cowan, 2001)',
      });
      await store.createNote({
        title: '组块化原理',
        body: '组块化 :: 将零散信息整合为高阶有意义单元的过程',
        tags: 'cognition, memory',
      });

      const dup = store.createTopic({ title: '工作记忆容量与块化', body: '同名兄弟消歧验证', parent_id: subFolder.id });
      const reservedTopic = store.createTopic({ title: '_overview', body: '保留名防碰撞验证', parent_id: subFolder.id });
      const tempFolder = store.createTopic({ title: '待删目录', body: '', is_folder: true });
      store.syncMirror();

      const expectedTopicMd = path.join(store.vaultDir, 'reading', '认知科学', '记忆系统', '工作记忆容量与块化.md');
      const expectedDupMd = path.join(store.vaultDir, 'reading', '认知科学', '记忆系统', '工作记忆容量与块化 (2).md');
      const expectedReservedMd = path.join(store.vaultDir, 'reading', '认知科学', '记忆系统', '_overview (2).md');
      assert.ok(fs.existsSync(expectedTopicMd) && fs.existsSync(expectedDupMd) && fs.existsSync(expectedReservedMd));
      assert.ok(fs.existsSync(path.join(store.vaultDir, 'reading', '待删目录', '_overview.md')));

      const mdText = fs.readFileSync(expectedTopicMd, 'utf8');
      assert.match(mdText, /vault_folder: "reading\/认知科学\/记忆系统"/);
      assert.match(mdText, new RegExp(`\\]\\(\\.\\.\\/\\.\\.\\/\\.\\.\\/assets\\/${savedImg.name}\\)`));
      assert.match(mdText, /<!-- symbiote:extracts:start -->[\s\S]*## 渐进摘录与批注[\s\S]*与长期记忆图式联动[\s\S]*<!-- symbiote:extracts:end -->/);
      assert.ok(fs.existsSync(path.join(store.vaultDir, 'assets', savedImg.name)));

      store.deleteTopic(dup.id);
      store.deleteTopic(reservedTopic.id);
      store.deleteTopic(tempFolder.id);
      store.syncMirror();
      assert.ok(!fs.existsSync(expectedDupMd), '删除 SQLite 主题后陈旧 .md 应自动清理');
      assert.ok(!fs.existsSync(path.join(store.vaultDir, 'reading', '待删目录', '_overview.md')), '删除目录后陈旧 _overview.md 应清理');

      const agentsMd = fs.readFileSync(path.join(store.vaultDir, 'AGENTS.md'), 'utf8');
      assert.match(agentsMd, /Progressive Context Protocol \(L0 → L1 → L2\)[\s\S]*POST \/api\/vault\/sync/);

      const indexMd = fs.readFileSync(path.join(store.vaultDir, 'index.md'), 'utf8');
      assert.match(indexMd, /\[📁 认知科学\/\]\(reading\/认知科学\/_overview\.md\)/);
      assert.match(indexMd, /\[工作记忆容量与块化\]\(reading\/认知科学\/记忆系统\/工作记忆容量与块化\.md\) · P88 — 人类工作记忆容量/);
      assert.match(indexMd, /\[组块化原理\]\(notes\/组块化原理\.md\) · 标签: `cognition, memory`/);

      const leafOverview = fs.readFileSync(path.join(store.vaultDir, 'reading', '认知科学', '记忆系统', '_overview.md'), 'utf8');
      assert.match(leafOverview, /tier: "L1"[\s\S]*folder: "reading\/认知科学\/记忆系统"/);
      assert.match(leafOverview, /\[工作记忆容量与块化\]\(\.\/工作记忆容量与块化\.md\) · P88/);
      assert.match(leafOverview, /## 本分支重点摘录与批注[\s\S]*组块化能够显著扩展有效记忆跨度[\s\S]*与长期记忆图式联动/);
      assert.match(leafOverview, /## 本分支核心记忆卡提要[\s\S]*工作记忆的核心组块容量是多少？ -> 4±1 个组块/);

      assert.match(fs.readFileSync(path.join(store.vaultDir, 'notes', '_overview.md'), 'utf8'), /组块化 -> 将零散信息整合为高阶有意义单元的过程/);
      const logMd = fs.readFileSync(path.join(store.vaultDir, 'log.md'), 'utf8');
      assert.match(logMd, /^# Lectio Knowledge Vault Log[\s\S]*## \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] bootstrap \| 初始化本地 Markdown 知识库/m);

      assert.ok(!fs.existsSync(path.join(store.vaultDir, '.symbiote')) && !fs.existsSync(path.join(store.vaultDir, 'INDEX.md')) && !fs.existsSync(path.join(store.vaultDir, 'llms.txt')));
      assert.equal(store.mirrorDir, store.vaultDir, 'mirror 与 vault 统一为单一投影目录');
      assert.ok(fs.existsSync(path.join(store.vaultDir, '.vault-state.json')) && fs.existsSync(path.join(store.vaultDir, 'reading')));

      const migDir = path.join(dataDir, 'legacy-vault');
      for (const sub of ['Sources/uploads', '00-Inbox', 'Reading', '.symbiote']) fs.mkdirSync(path.join(migDir, sub), { recursive: true });
      fs.writeFileSync(path.join(migDir, 'INDEX.md'), 'old', 'utf8');
      fs.writeFileSync(path.join(migDir, 'llms.txt'), 'old', 'utf8');
      fs.writeFileSync(path.join(migDir, '.symbiote', 'cards.jsonl'), '{}', 'utf8');
      fs.writeFileSync(path.join(migDir, 'Sources', 'uploads', 'a.html'), '<p>a</p>', 'utf8');
      fs.writeFileSync(path.join(migDir, '00-Inbox', 'drop.md'), '# Drop', 'utf8');
      fs.writeFileSync(path.join(migDir, 'Reading', 'doc.md'), '# Doc', 'utf8');
      assert.equal(migrateLegacyVaultLayout(migDir), true);
      assert.ok(fs.existsSync(path.join(migDir, 'raw', 'uploads', 'a.html')) && fs.existsSync(path.join(migDir, 'inbox', 'drop.md')) && fs.existsSync(path.join(migDir, 'reading', 'doc.md')));
      assert.ok(!fs.existsSync(path.join(migDir, 'Sources')) && !fs.existsSync(path.join(migDir, '.symbiote')));
    });
  });

  it('双向同步：自动忽略 _overview.md、同步 reading 改写、入库外部投递 inbox / reading 子目录 / notes 并追加 log.md', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const savedImg = saveAsset(store.assetsDir, PNG_BYTES);
      const folder = store.createTopic({ title: '系统工程', body: '', is_folder: true });
      const topic = store.createTopic({ title: '一致性协议', body: `初始正文。\n\n![图](${savedImg.rel_path})`, parent_id: folder.id });
      await store.createExtract({ topic_id: topic.id, text: '多数派法定人数', block_index: 0 });
      store.syncMirror();

      const diskTopicPath = path.join(store.vaultDir, 'reading', '系统工程', '一致性协议.md');
      fs.writeFileSync(diskTopicPath, fs.readFileSync(diskTopicPath, 'utf8').replace('初始正文。', '外部编辑器改写后的 Raft 日志复制详解。'), 'utf8');
      fs.writeFileSync(path.join(store.vaultDir, 'inbox', '外部灵感速记.md'), '# 外部灵感速记\n\n这是直接丢进 inbox 的 Markdown 文档。', 'utf8');

      const newSubDir = path.join(store.vaultDir, 'reading', '分布式存储', '引擎内核');
      fs.mkdirSync(newSubDir, { recursive: true });
      fs.writeFileSync(path.join(newSubDir, 'LSM-Tree 读写放大.md'), '# LSM-Tree 读写放大\n\n通过顺序写换取高吞吐。', 'utf8');
      fs.writeFileSync(path.join(newSubDir, '_overview.md'), '# 手工伪造导读应被忽略', 'utf8');
      fs.writeFileSync(
        path.join(store.vaultDir, 'notes', '自由能笔记.md'),
        '# 自由能笔记\n\n变分自由能 :: 衡量内部生成模型预测与感官采样偏差的上界\n主动推理 >> 通过行动改变感官输入以最小化预测误差',
        'utf8',
      );

      const sync1 = await store.syncVaultNow();
      assert.equal(sync1.pulled_updates, 1);
      assert.equal(sync1.pulled_created, 3);

      const updatedTopic = store.getTopic(topic.id)!;
      assert.match(updatedTopic.body, /外部编辑器改写后的 Raft 日志复制详解/);
      assert.ok(!updatedTopic.body.includes('symbiote:extracts:start') && updatedTopic.body.includes(`](assets/${savedImg.name})`));

      const allTopics = store.listTopics();
      assert.ok(!allTopics.some((t) => t.title.includes('手工伪造导读') || t.title === '_overview'));
      assert.equal(allTopics.find((t) => t.title === '外部灵感速记')!.source_kind, 'vault');
      assert.ok(fs.existsSync(path.join(store.vaultDir, 'inbox', '_overview.md')));

      const lsmTopic = allTopics.find((t) => t.title === 'LSM-Tree 读写放大')!;
      const engineFolder = allTopics.find((t) => t.id === lsmTopic.parent_id)!;
      assert.equal(engineFolder.title, '引擎内核');
      assert.equal(engineFolder.is_folder, 1);

      const note = store.listNotes().find((n) => n.title === '自由能笔记')!;
      const cards = await store.listCardsWithLiveRecall();
      assert.ok(cards.some((c) => c.note_id === note.id && c.kind === 'concept' && c.front === '变分自由能'));
      assert.ok(cards.some((c) => c.note_id === note.id && c.kind === 'qa' && c.front === '主动推理'));
      assert.match(fs.readFileSync(path.join(store.vaultDir, 'log.md'), 'utf8'), /\] sync \| 外部磁盘同步 \(\+3 新增 \/ ~1 更新\)/);

      const sync2 = await store.syncVaultNow();
      assert.equal(sync2.pulled_updates, 0);
      assert.equal(sync2.pulled_created, 0);
    });
  });

  it('ZIP 归档往返：Notion 32-hex 后缀清洗、嵌套目录与图片重写、全库导出含 AGENTS/index/log/_overview 且防 Zip-Slip', async () => {
    assert.equal(cleanImportedTitle('读书笔记 8f3a9c12b4e54f019a2b3c4d5e6f7081.md'), '读书笔记');
    const maliciousZip = Buffer.from(
      createZipArchive([{ path: 'safe/ok.md', data: 'ok' }]).toString('latin1').replace(/safe\/ok\.md/g, '../evil.md'),
      'latin1',
    );
    assert.throws(() => extractZipArchive(maliciousZip), /路径穿越/);

    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const folderSeg = '深度学习 8f3a9c12b4e54f019a2b3c4d5e6f7081';
      const subSeg = '序列架构 a1b2c3d4e5f60718293a4b5c6d7e8f90';
      const docSeg = '状态空间模型 11223344556677889900aabbccddeeff.md';
      const zipInput = createZipArchive([
        { path: `${folderSeg}/${subSeg}/arch.png`, data: PNG_BYTES },
        { path: `${folderSeg}/${subSeg}/${docSeg}`, data: '# 状态空间模型 11223344556677889900aabbccddeeff\n\n核心递推具有 {{线性复杂度}}。\n\n![结构示意](arch.png)\n' },
      ]);

      const imported = await store.importVaultFiles({
        items: [{ filename: 'notion-export.zip', content_base64: zipInput.toString('base64') }],
      });
      assert.equal(imported.saved_assets, 1);
      assert.equal(imported.created_topics[0]!.vault_path, 'reading/深度学习/序列架构/状态空间模型.md');

      const createdTopic = store.getTopic(imported.created_topics[0]!.id)!;
      assert.match(createdTopic.body, /\{\{线性复杂度\}\}[\s\S]*!\[结构示意\]\(assets\/[0-9a-f]{64}\.png\)/);

      const paths = new Set(extractZipArchive(store.exportVaultZipBuffer()).map((e) => e.path));
      assert.ok(paths.has('AGENTS.md') && paths.has('index.md') && paths.has('log.md'));
      assert.ok(paths.has('reading/_overview.md') && paths.has('reading/深度学习/序列架构/_overview.md'));
      assert.ok(paths.has('reading/深度学习/序列架构/状态空间模型.md'));
      assert.ok(!Array.from(paths).some((p) => p.startsWith('.symbiote') || p.endsWith('.vault-state.json')));
      assert.ok(Array.from(paths).some((p) => p.startsWith('assets/') && p.endsWith('.png')));
    });
  });

  it('多格式导入（HTML / CSV / JSON）归档至 raw/uploads 并写入 ingest 日志与自动制卡', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const rawHtml = `<!doctype html><html><head><title>Ignored</title><meta property="og:title" content="HTML 转换测试"/><meta name="author" content="Ada"/></head>
        <body><nav>导航噪音</nav><script>alert(1)</script><article><h1>HTML 转换测试</h1><p>包含 <strong>加粗</strong> 与 &amp; 实体。</p>
        <ul><li><input type="checkbox" checked/> 已完成项</li></ul>
        <table><tr><th>算法</th><th>复杂度</th></tr><tr><td>RWKV</td><td>O(T)</td></tr></table></article></body></html>`;
      const rawCsv = 'Question,Answer\n"什么是 FSRS?","基于 DSR 模型的现代间隔重复调度器"\n"什么是渐进阅读?","先归档后摘录解耦阅读与记忆"';
      const rawJson = JSON.stringify({
        title: '知识卡片集',
        cards: [
          { front: '海马体的核心作用', back: '情景记忆的快速编码与巩固' },
          { term: '突触可塑性', definition: '神经元连接随活动增强或减弱的特性' },
        ],
      });

      const resTopics = await store.importVaultFiles({
        items: [
          { filename: 'article.html', content_base64: Buffer.from(rawHtml, 'utf8').toString('base64') },
          { filename: 'qa.csv', content_base64: Buffer.from(rawCsv, 'utf8').toString('base64') },
          { filename: 'deck.json', content_base64: Buffer.from(rawJson, 'utf8').toString('base64') },
        ],
      });
      assert.equal(resTopics.created_topics.length, 3);
      assert.equal(resTopics.saved_sources, 3);
      assert.equal(fs.readdirSync(path.join(store.vaultDir, 'raw', 'uploads')).length, 3);

      const htmlTopic = store.getTopic(resTopics.created_topics[0]!.id)!;
      assert.ok(!htmlTopic.body.includes('导航噪音') && !htmlTopic.body.includes('alert(1)'));
      assert.match(htmlTopic.body, /\*\*加粗\*\* 与 & 实体[\s\S]*- \[x\] 已完成项[\s\S]*\| 算法 \| 复杂度 \|/);
      assert.match(store.getTopic(resTopics.created_topics[1]!.id)!.body, /什么是 FSRS\? >> 基于 DSR 模型的现代间隔重复调度器/);

      const resNote = await store.importVaultFiles({
        target: 'note',
        items: [{ filename: 'deck.json', content_base64: Buffer.from(rawJson, 'utf8').toString('base64') }],
      });
      assert.equal(resNote.created_notes.length, 1);
      assert.equal(resNote.auto_cards, 2);
      assert.match(fs.readFileSync(path.join(store.vaultDir, 'log.md'), 'utf8'), /\] ingest \|/);
    });
  });

  it('网页剪藏（importVaultUrl）归档至 raw/clippings、落盘 inbox/ 并拦截 SSRF 回路', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      await withHttpServer(
        (_req, res) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head>
            <meta property="og:title" content="间隔重复的神经机制"/>
            <meta property="og:site_name" content="Veritas 实验室"/>
            <meta name="author" content="林博士"/>
          </head><body><nav>顶部栏</nav><article><h1>间隔重复的神经机制</h1>
            <p>间隔效应能够促进长时程增强（LTP），详见 <a href="/papers/ltp">参考文献</a>。</p>
            <img src="/img/synapse.png" alt="突触结构"/>
          </article><footer>底部版权</footer></body></html>`);
        },
        async (baseUrl) => {
          const targetUrl = `${baseUrl}/posts/spaced-repetition`;
          await assert.rejects(() => store.importVaultUrl({ url: targetUrl }), /安全限制|禁止抓取/);
          await assert.rejects(() => store.importVaultUrl({ url: 'http://169.254.169.254/latest/meta-data' }), /安全限制/);

          const clipped = await store.importVaultUrl({ url: targetUrl }, { allowLoopbackForTest: true });
          assert.equal(clipped.vault_path, 'inbox/间隔重复的神经机制.md');
          assert.match(clipped.snapshot_rel_path, /^raw\/clippings\/.+\.html$/);
          assert.ok(fs.existsSync(path.join(store.vaultDir, clipped.snapshot_rel_path)));
          assert.match(clipped.topic.body, new RegExp(`> 来源：\\[Veritas 实验室\\]\\(${targetUrl}\\)[\\s\\S]*\\[参考文献\\]\\(${baseUrl}/papers/ltp\\)`));
          assert.ok(!clipped.topic.body.includes('顶部栏') && !clipped.topic.body.includes('底部版权'));
          assert.match(fs.readFileSync(path.join(store.vaultDir, 'log.md'), 'utf8'), /\] clip \| 间隔重复的神经机制/);
        },
      );
    });
  });

  it('单篇导出、Anki TSV、Vault 状态分层统计与文件预览 API（含路径穿越防护）端到端验证', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const savedImg = saveAsset(store.assetsDir, PNG_BYTES);
      const handler = createApiHandler(store);
      await withHttpServer(
        (req, res) => { void handler(req, res); },
        async (baseUrl) => {
          const textRes = await fetch(`${baseUrl}/api/vault/import-text`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: '中文导出与制卡笔记',
              target: 'note',
              tags: ['ai', 'memory'],
              text: '情景记忆 :: 绑定特定时空背景的个人经历记忆',
            }),
          });
          assert.equal(textRes.status, 201);
          const textJson = (await textRes.json()) as { ok: boolean; data: VaultTextCaptureResult };
          assert.equal(textJson.data.auto_cards, 1);
          assert.equal(textJson.data.vault_path, 'notes/中文导出与制卡笔记.md');

          const folder = store.createTopic({ title: '认知架构', body: '', is_folder: true });
          const topic = store.createTopic({ title: '中文标题导出测试', body: `正文段落。\n\n![图](${savedImg.rel_path})`, parent_id: folder.id });
          await store.createExtract({ topic_id: topic.id, text: '关键摘录句', block_index: 0 });

          assert.match(store.exportTopicMarkdown(topic.id, true).content, /关键摘录句/);
          assert.ok(!store.exportTopicMarkdown(topic.id, false).content.includes('关键摘录句'));
          assert.match(await (await fetch(`${baseUrl}/api/export/anki.tsv`)).text(), /情景记忆\t绑定特定时空背景的个人经历记忆\t中文导出与制卡笔记\tlectio concept ai memory/);

          const statusJson = (await (await fetch(`${baseUrl}/api/vault/status`)).json()) as { ok: boolean; data: VaultStatus };
          assert.ok(statusJson.data.has_agents_md && statusJson.data.has_index_md && statusJson.data.has_log_md);
          assert.equal(statusJson.data.notes_count, 1);
          assert.equal(statusJson.data.reading_count, 1);
          assert.ok(statusJson.data.overview_count >= 3);

          const idxPrev = (await (await fetch(`${baseUrl}/api/vault/file?path=index.md`)).json()) as { ok: boolean; data: VaultFilePreview };
          assert.equal(idxPrev.data.tier, 'L0');
          assert.match(idxPrev.data.content, /中文标题导出测试/);

          const l1Prev = (await (await fetch(`${baseUrl}/api/vault/file?path=${encodeURIComponent('reading/认知架构/_overview.md')}`)).json()) as { ok: boolean; data: VaultFilePreview };
          assert.equal(l1Prev.data.tier, 'L1');
          assert.match(l1Prev.data.content, /关键摘录句/);

          const assetPrev = store.readVaultFilePreview(`assets/${savedImg.name}`);
          assert.equal(assetPrev.tier, 'ASSET');
          assert.match(assetPrev.content, /图片媒体文件/);

          assert.equal((await fetch(`${baseUrl}/api/vault/file?path=${encodeURIComponent('../symbiote.db')}`)).status, 400);
          assert.equal((await fetch(`${baseUrl}/api/vault/file?path=${encodeURIComponent('.vault-state.json')}`)).status, 400);
          assert.throws(() => store.readVaultFilePreview('../symbiote.db'), /禁止路径穿越/);

          const zipEntries = extractZipArchive(Buffer.from(await (await fetch(`${baseUrl}/api/export/vault.zip`)).arrayBuffer()));
          assert.ok(zipEntries.some((e) => e.path === 'notes/中文导出与制卡笔记.md'));
        },
      );
    });
  });

  it('智能分章规划与批量导入 API（POST /api/vault/plan-chapters & /api/vault/import-chapters）', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const handler = createApiHandler(store);
      await withHttpServer(
        (req, res) => { void handler(req, res); },
        async (baseUrl) => {
          const bookText = [
            '# 认知架构导论',
            '',
            '第一章 工作记忆与注意力',
            '工作记忆的容量限制要求我们采用渐进阅读与组块化策略来减轻认知负荷。'.repeat(12),
            '',
            '第二章 间隔重复与提取练习',
            '主动回忆与最优间隔调度显著提升长期稳定性与迁移能力。'.repeat(12),
            '',
            '第三章 原子笔记与知识网络',
            '通过双链与原子化概念将阅读摘录编织成可演化的长期记忆图谱。'.repeat(12),
          ].join('\n');

          const planRes = await fetch(`${baseUrl}/api/vault/plan-chapters`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: '认知架构导论', content: bookText, target_chars: 1200 }),
          });
          assert.equal(planRes.status, 200);
          const planJson = (await planRes.json()) as { ok: boolean; data: ChapterPlanPayload };
          assert.equal(planJson.ok, true);
          assert.equal(planJson.data.book_title, '认知架构导论');
          assert.ok(planJson.data.chapters.length >= 2, '应识别出多个章节');
          assert.ok(planJson.data.total_chars > 0);

          const badImport = await fetch(`${baseUrl}/api/vault/import-chapters`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ book_title: '空书', chapters: [] }),
          });
          assert.equal(badImport.status, 400);

          const importRes = await fetch(`${baseUrl}/api/vault/import-chapters`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              book_title: planJson.data.book_title,
              priority: 82,
              chapters: planJson.data.chapters.map((ch) => ({ title: ch.title, body: ch.body })),
            }),
          });
          assert.equal(importRes.status, 201);
          const importJson = (await importRes.json()) as { ok: boolean; data: ChapterImportResult };
          assert.equal(importJson.ok, true);
          assert.equal(importJson.data.folder_title, '认知架构导论');
          assert.equal(importJson.data.total_chapters, planJson.data.chapters.length);
          assert.equal(importJson.data.created_topics.length, planJson.data.chapters.length);
          const createdFolder = store.getTopic(importJson.data.folder_id);
          assert.equal(createdFolder?.is_folder, 1);
          assert.ok(
            importJson.data.created_topics.every(
              (t) => store.getTopic(t.id)?.parent_id === importJson.data.folder_id,
            ),
          );

          store.syncMirror();
          assert.ok(fs.existsSync(path.join(store.vaultDir, 'reading', '认知架构导论', '_overview.md')));

          const fontRes = await fetch(`${baseUrl}/api/settings`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ read_font_family: 'sans' }),
          });
          assert.equal(fontRes.status, 200);
          const fontJson = (await fontRes.json()) as { ok: boolean; data: { read_font_family: string } };
          assert.equal(fontJson.data.read_font_family, 'sans');
        },
      );
    });
  });

  it('活体教科书：固定 frontmatter id 首次导入绑定确定性 ID，且不误匹配正文 id 行', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);

      const textbookDir = path.join(store.vaultDir, 'reading', '系统架构教材');
      fs.mkdirSync(textbookDir, { recursive: true });
      const textbookMd = [
        '---',
        'id: "canon-tb-001"',
        'title: "复杂度控制与架构删减"',
        'version: "1.0.0"',
        'updated_at: "2026-12-05T08:00:00Z"',
        'tags:',
        '  - architecture',
        '  - systems',
        '---',
        '',
        '# 复杂度控制与架构删减',
        '',
        '## 第一节 删除检验',
        '',
        '- 检验任何封装或平行架构是否该留下的终极标尺是 {{删除检验 (Deletion Test)::若删除这一层后复杂度直接消失而非扩散到调用方，就立刻删掉}}，绝不被空壳欺骗。',
        '',
        '```yaml',
        'id: "code-block-fake-id"',
        'example: "{{不应在代码块中生卡::提示}}"',
        '```',
        '',
      ].join('\r\n');
      fs.writeFileSync(path.join(textbookDir, 'canon-tb-001.md'), textbookMd, 'utf8');

      // 无 frontmatter 但正文含 `id:` 行的普通文档不应误绑定正文中的 id
      const bodyIdOnlyMd = [
        '# 正文含 id 字段示例',
        '',
        'id: "body-fake-id"',
        '',
        '这是一段不含挖空语法的普通说明文本。',
      ].join('\n');
      fs.writeFileSync(path.join(store.vaultDir, 'inbox', 'body-id-only.md'), bodyIdOnlyMd, 'utf8');

      assert.equal(extractFrontmatterId(textbookMd), 'canon-tb-001');
      assert.equal(extractFrontmatterId(bodyIdOnlyMd), null);

      const syncRes = await store.syncVaultNow({ pullExternal: true });
      assert.equal(syncRes.pulled_created, 2);

      const canonTopic = store.getTopic('canon-tb-001');
      assert.ok(canonTopic, '应直接绑定确定性 ID canon-tb-001');
      assert.equal(canonTopic.id, 'canon-tb-001');
      assert.equal(canonTopic.title, '复杂度控制与架构删减');

      assert.equal(store.getTopic('body-fake-id'), null, '绝不可误匹配正文中的 id: 行');
      const bodyOnlyTopic = store.listTopics().find((t) => t.title === '正文含 id 字段示例')!;
      assert.match(bodyOnlyTopic.id, /^top_[0-9a-f]{12}$/);
    });
  });

  it('活体教科书：同 id 修改正文二次同步原地无损更新（保留阅读进度、摘录、卡片调度状态并生成版本快照）', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);

      const textbookDir = path.join(store.vaultDir, 'reading', '活体教材');
      fs.mkdirSync(textbookDir, { recursive: true });
      const initialMd = [
        '---',
        "id: 'canon-tb-002'",
        'title: "演化式系统设计"',
        'version: "1.0"',
        '---',
        '',
        '# 演化式系统设计',
        '',
        '第一段：系统边界应围绕真实变更轴划分。',
        '',
        '- 核心原则：{{删除检验 (Deletion Test)::若删除这一层后复杂度直接消失而非扩散到调用方，就立刻删掉}}。',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(textbookDir, '演化式系统设计.md'), initialMd, 'utf8');

      await store.syncVaultNow({ pullExternal: true });
      const topicBefore = store.getTopic('canon-tb-002')!;
      assert.equal(topicBefore.id, 'canon-tb-002');
      const topicCountBefore = store.listTopics().length;

      // 模拟用户阅读进度、停留时长、高亮摘录与卡片复习
      store.updateTopic(topicBefore.id, {
        read_offset: 420,
        read_point_text: '系统边界应围绕真实变更轴划分',
        add_dwell_ms: 15000,
      });
      const extRes = await store.createExtract({
        topic_id: topicBefore.id,
        text: '系统边界应围绕真实变更轴划分',
        note_annotation: '架构评审重点',
        block_index: 0,
      });
      const cardsBefore = (await store.listCardsWithLiveRecall()).filter((c) => c.topic_id === topicBefore.id);
      assert.equal(cardsBefore.length, 1);
      const targetCard = cardsBefore[0]!;
      await store.submitReview({ card_id: targetCard.id, rating: 3, duration_ms: 2400 });

      const reviewedCard = (await store.listCardsWithLiveRecall()).find((c) => c.id === targetCard.id)!;
      assert.equal(reviewedCard.reps, 1);
      assert.ok(reviewedCard.stability !== null && reviewedCard.stability > 0);
      assert.ok(reviewedCard.last_review_at !== null);

      // 修改磁盘上的同 ID Markdown 正文并再次同步
      const canonicalDiskPath = path.join(store.vaultDir, 'reading', '活体教材', '演化式系统设计.md');
      const updatedMd = fs
        .readFileSync(canonicalDiskPath, 'utf8')
        .replace('第一段：系统边界应围绕真实变更轴划分。', '第一段（v1.1 修订）：系统边界应围绕真实变更轴与数据所有权划分。\n\n新增补充段落：保持核心路径简洁。');
      fs.writeFileSync(canonicalDiskPath, updatedMd, 'utf8');

      const sync2 = await store.syncVaultNow({ pullExternal: true });
      assert.equal(sync2.pulled_updates, 1);
      assert.equal(sync2.pulled_created, 0);
      assert.equal(store.listTopics().length, topicCountBefore, 'Topic 数量不应增加');

      const topicAfter = store.getTopic('canon-tb-002')!;
      assert.equal(topicAfter.id, 'canon-tb-002');
      assert.match(topicAfter.body, /v1\.1 修订/);
      assert.match(topicAfter.body, /新增补充段落/);
      assert.equal(topicAfter.read_offset, 420, 'read_offset 必须保留');
      assert.equal(topicAfter.read_point_text, '系统边界应围绕真实变更轴划分', 'read_point_text 必须保留');
      assert.equal(topicAfter.dwell_ms, 15000, 'dwell_ms 必须保留');

      const extractsAfter = store.listExtracts(topicAfter.id);
      assert.equal(extractsAfter.length, 1);
      assert.equal(extractsAfter[0]!.id, extRes.extract.id);
      assert.equal(extractsAfter[0]!.note_annotation, '架构评审重点');

      const cardsAfter = (await store.listCardsWithLiveRecall()).filter((c) => c.topic_id === topicAfter.id);
      assert.equal(cardsAfter.length, 1, '不应重复创建卡片');
      assert.equal(cardsAfter[0]!.id, reviewedCard.id);
      assert.equal(cardsAfter[0]!.reps, reviewedCard.reps);
      assert.equal(cardsAfter[0]!.state, reviewedCard.state);
      assert.equal(cardsAfter[0]!.stability, reviewedCard.stability);
      assert.equal(cardsAfter[0]!.difficulty, reviewedCard.difficulty);
      assert.equal(cardsAfter[0]!.due_at, reviewedCard.due_at);
      assert.equal(cardsAfter[0]!.last_review_at, reviewedCard.last_review_at);
      assert.equal(cardsAfter[0]!.lapses, reviewedCard.lapses);

      const { revisions } = store.listRevisions('topic', topicAfter.id);
      assert.ok(revisions.length >= 1, '二次同步更新正文应生成版本快照');
      assert.match(revisions[0]!.body_after, /v1\.1 修订/);
    });
  });

  it('活体教科书：恶意/畸形 frontmatter id 安全拒绝并回退为随机 top_* ID', async () => {
    assert.equal(isValidDeterministicVaultId('canon-tb-001'), true);
    assert.equal(isValidDeterministicVaultId('../escape'), false);
    assert.equal(isValidDeterministicVaultId('a/b'), false);
    assert.equal(isValidDeterministicVaultId('a\\b'), false);
    assert.equal(isValidDeterministicVaultId('has space'), false);
    assert.equal(isValidDeterministicVaultId('a..b'), false);
    assert.equal(isValidDeterministicVaultId('x'.repeat(129)), false);
    assert.equal(sanitizeDeterministicVaultId('  canon_tb.01  '), 'canon_tb.01');
    assert.equal(sanitizeDeterministicVaultId('../escape'), null);

    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const badCases = [
        { file: 'bad-traversal.md', id: '../escape', title: '恶意路径穿越测试' },
        { file: 'bad-slash.md', id: 'a/b', title: '恶意斜杠测试' },
        { file: 'bad-space.md', id: 'has space', title: '恶意空格测试' },
        { file: 'bad-long.md', id: 'k'.repeat(200), title: '超长 ID 测试' },
      ];
      for (const item of badCases) {
        fs.writeFileSync(
          path.join(store.vaultDir, 'inbox', item.file),
          `---\nid: "${item.id}"\ntitle: "${item.title}"\n---\n\n# ${item.title}\n\n安全测试正文。\n`,
          'utf8',
        );
      }

      const syncRes = await store.syncVaultNow({ pullExternal: true });
      assert.equal(syncRes.pulled_created, badCases.length);

      const topics = store.listTopics();
      for (const item of badCases) {
        assert.equal(store.getTopic(item.id), null, `非法 ID ${item.id.slice(0, 16)} 不得入库`);
        const found = topics.find((t) => t.title === item.title);
        assert.ok(found, `应回退创建主题 ${item.title}`);
        assert.match(found.id, /^top_[0-9a-f]{12}$/, '非法 ID 必须安全回退为随机 top_*');
      }
      assert.ok(!fs.existsSync(path.join(store.dataDir, 'escape.md')), '不得发生目录穿越写文件');
    });
  });

  it('活体教科书：增量 {{关键词::直觉提示}} 卡片注册、多次同步严格幂等与普通文档零回归', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);

      const clozeDocPath = path.join(store.vaultDir, 'reading', '增量挖空教科书.md');
      fs.writeFileSync(
        clozeDocPath,
        [
          '---',
          'id: canon-tb-cloze-01',
          'title: "增量挖空教科书"',
          '---',
          '',
          '# 增量挖空教科书',
          '',
          '## 架构标尺',
          '',
          '- 检验任何封装或平行架构是否该留下的终极标尺是 {{删除检验 (Deletion Test)::若删除这一层后复杂度直接消失而非扩散到调用方，就立刻删掉}}，绝不被空壳欺骗。',
          '- 避免在 `{{行内代码示例::不应生卡}}` 中误触发，但普通 {{间隔效应}} 应正常生卡。',
          '',
          '```ts',
          'const ignored = "{{代码块挖空::不应生卡}}";',
          '```',
          '',
        ].join('\n'),
        'utf8',
      );

      // 不含挖空语法的普通 Markdown 文档
      fs.writeFileSync(
        path.join(store.vaultDir, 'reading', '普通参考文档.md'),
        '---\nid: canon-tb-plain-01\ntitle: "普通参考文档"\n---\n\n# 普通参考文档\n\n纯正文说明，不包含任何双大括号语法。\n',
        'utf8',
      );

      await store.syncVaultNow({ pullExternal: true });

      const allCards1 = await store.listCardsWithLiveRecall();
      const plainCards = allCards1.filter((c) => c.topic_id === 'canon-tb-plain-01');
      assert.equal(plainCards.length, 0, '不含挖空语法的普通 Markdown 应保持 0 卡片');

      const clozeCards1 = allCards1.filter((c) => c.topic_id === 'canon-tb-cloze-01');
      assert.equal(clozeCards1.length, 2, '应准确注册 2 张挖空卡片并跳过代码块与行内代码');

      const deletionCard = clozeCards1.find((c) => c.back === '删除检验 (Deletion Test)');
      assert.ok(deletionCard, '应提取出删除检验卡片');
      assert.equal(deletionCard.kind, 'cloze');
      assert.equal(deletionCard.cloze_index, 1);
      assert.equal(deletionCard.extract_id, null);
      assert.equal(deletionCard.note_id, null);
      assert.match(deletionCard.sync_key ?? '', /^vault-cloze:canon-tb-cloze-01:/);
      assert.match(
        deletionCard.front,
        /\{\{c1::删除检验 \(Deletion Test\)::若删除这一层后复杂度直接消失而非扩散到调用方，就立刻删掉\}\}/,
      );
      assert.match(deletionCard.context_breadcrumb ?? '', /增量挖空教科书/);

      const spacingCard = clozeCards1.find((c) => c.back === '间隔效应');
      assert.ok(spacingCard, '应提取出简写挖空 {{间隔效应}}');
      assert.match(spacingCard.front, /\{\{c1::间隔效应\}\}/);
      assert.ok(spacingCard.front.includes('`{{行内代码示例::不应生卡}}`'), '行内代码文本应保留且不生卡');

      // 复习第一张卡片，随后修改其他段落并执行二次与三次同步
      await store.submitReview({ card_id: deletionCard.id, rating: 4, duration_ms: 1800 });
      const reviewedDeletion = (await store.listCardsWithLiveRecall()).find((c) => c.id === deletionCard.id)!;

      const diskText2 = fs
        .readFileSync(clozeDocPath, 'utf8')
        .replace('## 架构标尺', '前导新段落：增删其他段落不应破坏已有 sync_key。\n\n## 架构标尺')
        .replace(
          '若删除这一层后复杂度直接消失而非扩散到调用方，就立刻删掉',
          '删掉这一层后复杂度直接消失而非转移给调用方，就立刻删掉',
        );
      fs.writeFileSync(clozeDocPath, diskText2, 'utf8');

      await store.syncVaultNow({ pullExternal: true });
      await store.syncVaultNow({ pullExternal: true });

      const clozeCardsAfter = (await store.listCardsWithLiveRecall()).filter((c) => c.topic_id === 'canon-tb-cloze-01');
      assert.equal(clozeCardsAfter.length, 2, '二次/三次同步绝不产生重复卡片');

      const deletionAfter = clozeCardsAfter.find((c) => c.id === deletionCard.id)!;
      assert.equal(deletionAfter.sync_key, deletionCard.sync_key, 'sync_key 必须保持稳定不变');
      assert.match(deletionAfter.front, /删掉这一层后复杂度直接消失而非转移给调用方，就立刻删掉/, 'front 提示语更新应原地生效');
      assert.equal(deletionAfter.reps, reviewedDeletion.reps);
      assert.equal(deletionAfter.state, reviewedDeletion.state);
      assert.equal(deletionAfter.stability, reviewedDeletion.stability);
      assert.equal(deletionAfter.difficulty, reviewedDeletion.difficulty);
      assert.equal(deletionAfter.due_at, reviewedDeletion.due_at);
      assert.equal(deletionAfter.last_review_at, reviewedDeletion.last_review_at);
    });
  });

  it('ZIP 安全加固：正常往返通过，并拦截 STORED OOM 伪造、symlink、加密、归一化重名、中央目录越界与跳过条目 DoS', () => {
    interface RawZipEntrySpec {
      name: string;
      payload: Buffer;
      method?: number;
      generalFlag?: number;
      externalAttrs?: number;
      compSize?: number;
      uncompSize?: number;
      crc?: number;
    }

    const buildCustomZip = (
      specs: RawZipEntrySpec[],
      opts?: { cdSizeOverride?: number; totalRecordsOverride?: number },
    ): Buffer => {
      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let localOffset = 0;
      for (const spec of specs) {
        const nameBuf = Buffer.from(spec.name, 'utf8');
        const method = spec.method ?? 0;
        const generalFlag = spec.generalFlag ?? 0x0800;
        const compSize = spec.compSize ?? spec.payload.length;
        const uncompSize = spec.uncompSize ?? spec.payload.length;
        const crc = spec.crc ?? crc32(spec.payload);
        const externalAttrs = spec.externalAttrs ?? 0;

        const lfh = Buffer.alloc(30 + nameBuf.length);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(generalFlag, 6);
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(compSize, 18);
        lfh.writeUInt32LE(uncompSize, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lfh, 30);

        const cdh = Buffer.alloc(46 + nameBuf.length);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(0x0314, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(generalFlag, 8);
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt32LE(crc, 16);
        cdh.writeUInt32LE(compSize, 20);
        cdh.writeUInt32LE(uncompSize, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt32LE(externalAttrs, 38);
        cdh.writeUInt32LE(localOffset, 42);
        nameBuf.copy(cdh, 46);

        localParts.push(lfh, spec.payload);
        centralParts.push(cdh);
        localOffset += lfh.length + spec.payload.length;
      }

      const centralBuf = Buffer.concat(centralParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      const totalRecords = opts?.totalRecordsOverride ?? specs.length;
      eocd.writeUInt16LE(totalRecords, 8);
      eocd.writeUInt16LE(totalRecords, 10);
      eocd.writeUInt32LE(opts?.cdSizeOverride ?? centralBuf.length, 12);
      eocd.writeUInt32LE(localOffset, 16);
      return Buffer.concat([...localParts, centralBuf, eocd]);
    };

    const roundtripZip = createZipArchive([
      { path: 'notes/a.md', data: '# A\nhello' },
      { path: 'notes/empty.md', data: '' },
    ]);
    const roundtripOut = extractZipArchive(roundtripZip);
    assert.equal(roundtripOut.length, 2);
    assert.equal(roundtripOut[0]!.path, 'notes/a.md');
    assert.equal(roundtripOut[0]!.data.toString('utf8'), '# A\nhello');
    assert.equal(roundtripOut[1]!.path, 'notes/empty.md');
    assert.equal(roundtripOut[1]!.data.length, 0);

    const storedOomZip = buildCustomZip([
      {
        name: 'notes/bomb.md',
        payload: Buffer.alloc(128, 0x41),
        method: 0,
        compSize: 128,
        uncompSize: 0,
      },
    ]);
    assert.throws(() => extractZipArchive(storedOomZip, { maxTotalBytes: 32 }), /安全上限|体积/);

    const storedMismatchZip = buildCustomZip([
      {
        name: 'notes/mismatch.md',
        payload: Buffer.from('abcdef', 'utf8'),
        method: 0,
        compSize: 6,
        uncompSize: 2,
      },
    ]);
    assert.throws(() => extractZipArchive(storedMismatchZip, { maxTotalBytes: 1024 }), /体积字段不一致/);

    const deflateRaw = Buffer.from('real inflated payload', 'utf8');
    const deflateMismatchZip = buildCustomZip([
      {
        name: 'notes/deflate-fake.md',
        payload: zlib.deflateRawSync(deflateRaw),
        method: 8,
        uncompSize: 4,
        crc: crc32(deflateRaw),
      },
    ]);
    assert.throws(() => extractZipArchive(deflateMismatchZip, { maxTotalBytes: 1024 }), /解压体积与声明不符/);

    const symlinkZip = buildCustomZip([
      {
        name: 'notes/link.md',
        payload: Buffer.from('../target-outside.md', 'utf8'),
        externalAttrs: (0o120777 << 16) >>> 0,
      },
    ]);
    assert.throws(() => extractZipArchive(symlinkZip), /符号链接/);

    const encryptedZip = buildCustomZip([
      {
        name: 'notes/secret.md',
        payload: Buffer.from('ciphertext', 'utf8'),
        generalFlag: 0x0801,
      },
    ]);
    assert.throws(() => extractZipArchive(encryptedZip), /加密/);

    const dupDotZip = buildCustomZip([
      { name: 'notes/a.md', payload: Buffer.from('first', 'utf8') },
      { name: 'notes/./a.md', payload: Buffer.from('second', 'utf8') },
    ]);
    assert.throws(() => extractZipArchive(dupDotZip), /重复路径/);

    const dupCaseZip = buildCustomZip([
      { name: 'notes/a.md', payload: Buffer.from('first', 'utf8') },
      { name: 'notes\\A.md', payload: Buffer.from('second', 'utf8') },
    ]);
    assert.throws(() => extractZipArchive(dupCaseZip), /重复路径/);

    const validSingle = buildCustomZip([{ name: 'notes/ok.md', payload: Buffer.from('ok', 'utf8') }]);
    const cdSizeOffset = validSingle.length - 10;
    const origCdSize = validSingle.readUInt32LE(cdSizeOffset);
    validSingle.writeUInt32LE(origCdSize - 4, cdSizeOffset);
    assert.throws(() => extractZipArchive(validSingle), /文件名字段越界|中央目录记录损坏/);

    const skippedFloodZip = buildCustomZip(
      Array.from({ length: 70 }, (_, idx) => ({
        name: `dir_${idx}/`,
        payload: Buffer.alloc(0),
      })),
    );
    assert.throws(() => extractZipArchive(skippedFloodZip, { maxEntries: 1 }), /中央目录记录数超过安全上限/);
  });

  it('archiveSourceFile 扩展名路径穿越防护：拒绝恶意 ext 并保持 html/csv/json 正常归档', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      const badExts = [
        '../evil',
        'html/../../../evil',
        'html\\evil',
        'html\0png',
        '',
        '.',
        '..html',
        'toolongextension123',
      ];
      for (const badExt of badExts) {
        assert.throws(
          () => archiveSourceFile(store.vaultDir, 'uploads', 'sample', badExt, 'payload'),
          /非法.*扩展名|路径越界/,
        );
      }
      assert.ok(!fs.existsSync(path.join(store.vaultDir, 'evil')));

      const htmlRel = archiveSourceFile(store.vaultDir, 'clippings', 'Clip Doc', 'html', '<p>hi</p>');
      const csvRel = archiveSourceFile(store.vaultDir, 'uploads', 'Data Set', '.csv', 'a,b\n1,2');
      const jsonRel = archiveSourceFile(store.vaultDir, 'uploads', 'Deck', 'JSON', '{"ok":true}');
      assert.match(htmlRel, /^raw\/clippings\/.+--[0-9a-f]{8}\.html$/);
      assert.match(csvRel, /^raw\/uploads\/.+--[0-9a-f]{8}\.csv$/);
      assert.match(jsonRel, /^raw\/uploads\/.+--[0-9a-f]{8}\.json$/);
      assert.ok(fs.existsSync(path.join(store.vaultDir, htmlRel)));
      assert.ok(fs.existsSync(path.join(store.vaultDir, csvRel)));
      assert.ok(fs.existsSync(path.join(store.vaultDir, jsonRel)));
    });
  });
});
