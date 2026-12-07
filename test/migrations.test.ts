import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { SCHEMA_VERSION } from '../server/db/migrations.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  queryRow,
  queryRows,
  withTempDir,
  type LegacyTopicRow,
  type NameRow,
  type PragmaUserVersionRow,
  type TableColumnRow,
} from './helpers.ts';

describe('schema 迁移（PRAGMA user_version）', () => {
  it('v1 老库升级到 v9：补齐全部新列/索引/FTS/词表，保留旧数据，且重复打开幂等', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'symbiote.db');

      const bootstrap = new SymbioteStore(dir);
      let seeded: ReturnType<SymbioteStore['createTopic']>;
      try {
        seeded = bootstrap.createTopic({
          title: '迁移前就在的主题',
          body: '老库正文',
          priority: 70,
        });
      } finally {
        await bootstrap.close();
      }

      const rollback = new DatabaseSync(dbPath);
      try {
        rollback.exec('DROP INDEX IF EXISTS idx_topics_queue');
        rollback.exec('ALTER TABLE topics DROP COLUMN last_edited_at');
        rollback.exec('ALTER TABLE topics DROP COLUMN is_folder');
        rollback.exec('PRAGMA user_version = 1');
        const beforeColumns = queryRows<TableColumnRow>(rollback, 'PRAGMA table_info(topics)');
        assert.ok(
          !beforeColumns.some((c) => c.name === 'last_edited_at'),
          '前置条件：v1 库里不该有 last_edited_at',
        );
      } finally {
        rollback.close();
      }

      const store = new SymbioteStore(dir);
      let again: SymbioteStore | null = null;
      try {
        const columns = queryRows<TableColumnRow>(store.db, 'PRAGMA table_info(topics)');
        assert.ok(columns.some((c) => c.name === 'last_edited_at'), 'v2 迁移必须补出 last_edited_at');
        assert.ok(columns.some((c) => c.name === 'is_folder'), 'v6 迁移必须补出 is_folder');
        assert.ok(columns.some((c) => c.name === 'reference'), 'v7 迁移必须补出 topics.reference');
        assert.ok(columns.some((c) => c.name === 'tree_order'), 'v8 迁移必须补出 tree_order');

        const version = queryRow<PragmaUserVersionRow>(store.db, 'PRAGMA user_version');
        assert.equal(Number(version?.user_version), SCHEMA_VERSION, `迁移后 user_version 推进到 ${SCHEMA_VERSION}`);

        const indexNames = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'",
        ).map((i) => i.name);
        assert.ok(indexNames.includes('idx_cards_extract'), 'v4 迁移必须补出 cards.extract_id 索引');
        assert.ok(indexNames.includes('idx_topics_parent'), 'v6 迁移必须补出 parent_id 索引');
        assert.ok(indexNames.includes('idx_wiki_links_target'), 'v11 迁移必须补出 wiki_links 目标索引');
        assert.ok(indexNames.includes('idx_topics_queue'), 'v14 迁移必须补出 topics 阅读队列复合索引');
        assert.ok(indexNames.includes('idx_cards_active_due'), 'v14 迁移必须补出 cards 活跃到期复合索引');
        assert.ok(indexNames.includes('idx_reading_events_kind_created'), 'v14 迁移必须补出 reading_events 遥测复合索引');

        const ftsNames = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('search_topics', 'search_notes', 'search_cards')",
        ).map((r) => r.name);
        assert.equal(ftsNames.length, 3, 'v5 迁移必须建出三张 FTS 表');

        const cardColumns = queryRows<TableColumnRow>(store.db, 'PRAGMA table_info(cards)');
        assert.ok(cardColumns.some((c) => c.name === 'snoozed_until'), 'v7 迁移必须补出 snoozed_until');
        assert.ok(cardColumns.some((c) => c.name === 'vocab_word_id'), 'v9 迁移必须补出 vocab_word_id');

        const vocabTables = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('vocab_words', 'vocab_occurrences', 'wiki_links')",
        ).map((r) => r.name);
        assert.equal(vocabTables.length, 3, 'v9/v11 迁移必须建出语境词表与 wiki_links 倒排表');
        const vocabColumns = queryRows<TableColumnRow>(store.db, 'PRAGMA table_info(vocab_words)');
        assert.ok(vocabColumns.some((c) => c.name === 'level'), 'v10 迁移必须补出 vocab_words.level');
        assert.equal(store.getSetting('read_font_family'), 'serif', 'v11 迁移必须写入默认 read_font_family');

        const legacyRow = queryRow<LegacyTopicRow>(
          store.db,
          'SELECT id, title, last_edited_at, is_folder FROM topics WHERE id = ?',
          seeded.id,
        );
        assert.ok(legacyRow);
        assert.equal(legacyRow.title, '迁移前就在的主题', '老数据必须原样保留');
        assert.equal(Number(legacyRow.last_edited_at), 0, '新列对老数据默认 0');
        assert.equal(Number(legacyRow.is_folder), 0, '老主题默认是文档而不是文件夹');

        const created = store.createTopic({ title: '迁移后新建', body: '正文', priority: 50 });
        assert.equal(created.last_edited_at, 0, '新建主题尚未编辑正文/标题时 last_edited_at 应为 0');
        const editedBody = store.updateTopic(created.id, { body: '改过的正文' });
        assert.ok(editedBody.last_edited_at > 0, 'updateTopic 修改正文应写入 last_edited_at');
        const editedTitle = store.updateTopic(created.id, { title: '迁移后改标题' });
        assert.ok(editedTitle.last_edited_at >= editedBody.last_edited_at, 'updateTopic 修改标题应刷新 last_edited_at');

        // 幂等性：重复打开同一个库，user_version 仍为 SCHEMA_VERSION 且不会重复建列报错
        again = new SymbioteStore(dir);
        const versionAgain = queryRow<PragmaUserVersionRow>(again.db, 'PRAGMA user_version');
        assert.equal(Number(versionAgain?.user_version), SCHEMA_VERSION);
        const columnsAgain = queryRows<TableColumnRow>(again.db, 'PRAGMA table_info(topics)');
        assert.equal(columnsAgain.filter((c) => c.name === 'last_edited_at').length, 1);
        assert.equal(columnsAgain.filter((c) => c.name === 'is_folder').length, 1);
      } finally {
        try {
          if (again) {
            await again.close();
            assert.equal(again.rwkv.isAlive, false);
          }
        } finally {
          await store.close();
          assert.equal(store.rwkv.isAlive, false);
        }
      }
    }, 'symbiote-migrate-');
  });

  it('v11 迁移：回填 wiki_links、清理孤儿 topic_blocks、保留自定义 read_font_family', async () => {
    const { migrateToV11 } = await import('../server/db/migrations.ts');
    const {
      deleteWikiLinksForSource,
      getAllBacklinksMap,
      getBacklinksForTitle,
      syncWikiLinksForSource,
    } = await import('../server/db/wikiLinks.ts');
    const { normalizeWikiTitle } = await import('../shared/wiki.ts');

    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'symbiote.db');
      const bootstrap = new SymbioteStore(dir);
      let srcTopic: ReturnType<SymbioteStore['createTopic']>;
      try {
        const target = bootstrap.createTopic({
          title: '工具一 · 行为预判与动力学总览',
          body: '核心正文',
          priority: 80,
        });
        srcTopic = bootstrap.createTopic({
          title: '目录 MOC',
          body: '参见 [[01-工具一-行为预判与动力学总览]] 与 [[孤立链接]]',
          priority: 70,
        });
        bootstrap.db
          .prepare(
            `INSERT INTO notes (id, numeric_id, topic_id, title, body, tags, revision_count, created_at, updated_at)
             VALUES ('nte_mig', 2001, ?, '笔记来源', '指向 [[工具一 · 行为预判与动力学总览]]', '', 1, 1000, 1000)`,
          )
          .run(target.id);
        bootstrap.db
          .prepare(
            `INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at)
             VALUES ('blk_orphan_1', 'top_deleted_missing', 0, '孤儿段', 1000)`,
          )
          .run();
        bootstrap.setSetting('read_font_family', 'sans');
      } finally {
        await bootstrap.close();
      }

      const raw = new DatabaseSync(dbPath);
      try {
        raw.exec('DROP TABLE IF EXISTS wiki_links');
        raw.exec('PRAGMA user_version = 10');
      } finally {
        raw.close();
      }

      const { StoreContext } = await import('../server/db/context.ts');
      const upgraded = new SymbioteStore(dir);
      let ctxCheck: InstanceType<typeof StoreContext> | null = null;
      try {
        ctxCheck = new StoreContext(dir);
        const ver = queryRow<PragmaUserVersionRow>(upgraded.db, 'PRAGMA user_version');
        assert.equal(Number(ver?.user_version), SCHEMA_VERSION);
        assert.equal(upgraded.getSetting('read_font_family'), 'sans', '已有设置不应被默认值覆盖');
        assert.equal(ctxCheck.getSettings().read_font_family, 'sans');

        const orphanBlocks = queryRow<{ c: number }>(
          upgraded.db,
          "SELECT COUNT(*) AS c FROM topic_blocks WHERE topic_id = 'top_deleted_missing'",
        );
        assert.equal(Number(orphanBlocks?.c ?? 0), 0, '孤儿 topic_blocks 应被清理');

        const backlinks = getBacklinksForTitle(upgraded.db, '工具一 · 行为预判与动力学总览');
        assert.equal(backlinks.length, 2);
        assert.ok(backlinks.some((b) => b.type === 'topic' && b.id === srcTopic.id));
        assert.ok(backlinks.some((b) => b.type === 'note' && b.id === 'nte_mig'));

        const allMap = getAllBacklinksMap(upgraded.db);
        const normKey = normalizeWikiTitle('工具一 · 行为预判与动力学总览');
        assert.equal(allMap.get(normKey)?.length, 2);

        syncWikiLinksForSource(upgraded.db, 'topic', srcTopic.id, '改写为 [[另一个目标]]');
        assert.equal(getBacklinksForTitle(upgraded.db, '工具一 · 行为预判与动力学总览').length, 1);

        deleteWikiLinksForSource(upgraded.db, 'note', 'nte_mig');
        assert.equal(getBacklinksForTitle(upgraded.db, '工具一 · 行为预判与动力学总览').length, 0);

        // 直接调用 migrateToV11 幂等
        migrateToV11(upgraded.db);
      } finally {
        try {
          await ctxCheck?.close();
        } finally {
          await upgraded.close();
          assert.equal(upgraded.rwkv.isAlive, false);
        }
      }
    }, 'symbiote-v11-');
  });
});
