import type { DatabaseSync } from 'node:sqlite';
import { splitBody } from '../../shared/blocks.ts';
import {
  migrateToV11,
  migrateToV12,
  migrateToV13,
  migrateToV14,
  migrateToV15,
  migrateToV16,
  migrateToV17,
  migrateToV19,
  migrateToV20,
  migrateToV21,
  migrateToV22,
  migrateToV23,
} from './migrationsLate.ts';
import { uid, type ExtractBlockIndexRow, type TableColumnRow, type TopicBodyRow, type UserVersionRow } from './rows.ts';

export {
  migrateToV11,
  migrateToV12,
  migrateToV13,
  migrateToV14,
  migrateToV15,
  migrateToV16,
  migrateToV17,
  migrateToV19,
  migrateToV20,
  migrateToV21,
  migrateToV22,
  migrateToV23,
};

export const SCHEMA_VERSION = 23;

export interface SchemaMigration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

function tableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as unknown as TableColumnRow[];
  return new Set(rows.map((r) => r.name));
}

/** 用 PRAGMA user_version 记录的 schema 迁移序列：只能追加，不改写已发布的版本 */
export const MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'initial',
    up: (db) => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seq_counters (
        name TEXT PRIMARY KEY,
        val INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        numeric_deck_id INTEGER NOT NULL UNIQUE,
        parent_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        source_kind TEXT NOT NULL DEFAULT 'manual',
        source_path TEXT,
        priority INTEGER NOT NULL DEFAULT 70,
        a_factor REAL NOT NULL DEFAULT 1.8,
        interval_days REAL NOT NULL DEFAULT 1.0,
        due_at INTEGER NOT NULL,
        read_at INTEGER,
        read_offset INTEGER NOT NULL DEFAULT 0,
        read_point_text TEXT,
        review_count INTEGER NOT NULL DEFAULT 0,
        dwell_ms INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS extracts (
        id TEXT PRIMARY KEY,
        numeric_source_id INTEGER NOT NULL UNIQUE,
        topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        parent_extract_id TEXT REFERENCES extracts(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        note_annotation TEXT,
        chars_offset INTEGER NOT NULL DEFAULT 0,
        block_index INTEGER NOT NULL DEFAULT 0,
        ord INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        numeric_id INTEGER NOT NULL UNIQUE,
        topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '',
        revision_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS note_revisions (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        body_before TEXT NOT NULL,
        body_after TEXT NOT NULL,
        reason TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        numeric_id INTEGER NOT NULL UNIQUE,
        topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
        extract_id TEXT REFERENCES extracts(id) ON DELETE SET NULL,
        note_id TEXT REFERENCES notes(id) ON DELETE CASCADE,
        numeric_note_id INTEGER,
        numeric_deck_id INTEGER,
        kind TEXT NOT NULL DEFAULT 'cloze',
        cloze_index INTEGER NOT NULL DEFAULT 1,
        sync_key TEXT UNIQUE,
        front TEXT NOT NULL,
        back TEXT NOT NULL,
        context_breadcrumb TEXT,
        state INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER NOT NULL,
        stability REAL,
        difficulty REAL,
        reps INTEGER NOT NULL DEFAULT 0,
        lapses INTEGER NOT NULL DEFAULT 0,
        learning_steps INTEGER NOT NULL DEFAULT 0,
        scheduled_days REAL NOT NULL DEFAULT 0,
        last_review_at INTEGER,
        suspended INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS review_log (
        id INTEGER PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        numeric_card_id INTEGER NOT NULL,
        rating INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        state_before INTEGER NOT NULL,
        due_before INTEGER NOT NULL,
        stability_before REAL,
        difficulty_before REAL,
        reps_before INTEGER NOT NULL,
        lapses_before INTEGER NOT NULL,
        learning_steps_before INTEGER NOT NULL,
        scheduled_days_before REAL NOT NULL,
        last_review_before INTEGER,
        pre_rwkv_recall REAL,
        reviewed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS external_folders (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        folder_path TEXT NOT NULL UNIQUE,
        indexed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reading_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        ref_id TEXT,
        value_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `);
    },
  },
  {
    version: 2,
    name: 'topics.last_edited_at',
    up: (db) => {
      if (!tableColumns(db, 'topics').has('last_edited_at')) {
        db.exec('ALTER TABLE topics ADD COLUMN last_edited_at INTEGER NOT NULL DEFAULT 0');
      }
    },
  },
  {
    version: 3,
    name: 'topic_blocks 段落身份',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS topic_blocks (
          uid TEXT PRIMARY KEY,
          topic_id TEXT NOT NULL,
          ord INTEGER NOT NULL,
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_blocks_topic ON topic_blocks(topic_id, ord);
      `);

      if (!tableColumns(db, 'extracts').has('block_uid')) {
        db.exec('ALTER TABLE extracts ADD COLUMN block_uid TEXT');
      }

      const now = Date.now();
      const topics = db
        .prepare('SELECT id, body FROM topics')
        .all() as unknown as Array<Required<TopicBodyRow>>;
      const hasBlocks = db.prepare('SELECT 1 FROM topic_blocks WHERE topic_id = ? LIMIT 1');
      const insertBlock = db.prepare(
        'INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      const selectExtracts = db.prepare(
        'SELECT id, block_index FROM extracts WHERE topic_id = ? AND block_uid IS NULL',
      );
      const bindExtract = db.prepare('UPDATE extracts SET block_uid = ? WHERE id = ?');

      for (const t of topics) {
        if (hasBlocks.get(t.id)) continue;
        const texts = splitBody(t.body);
        const uids: string[] = [];
        texts.forEach((text, ord) => {
          const blockUid = uid('blk');
          uids.push(blockUid);
          insertBlock.run(blockUid, t.id, ord, text, now);
        });

        const extracts = selectExtracts.all(t.id) as unknown as Array<Required<ExtractBlockIndexRow>>;
        for (const ex of extracts) {
          const target = uids[ex.block_index];
          if (target) bindExtract.run(target, ex.id);
        }
      }
    },
  },
  {
    version: 4,
    name: 'performance indexes',
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_extracts_topic ON extracts(topic_id);
        CREATE INDEX IF NOT EXISTS idx_extracts_block_uid ON extracts(block_uid);
        CREATE INDEX IF NOT EXISTS idx_cards_topic ON cards(topic_id);
        CREATE INDEX IF NOT EXISTS idx_cards_extract ON cards(extract_id);
        CREATE INDEX IF NOT EXISTS idx_cards_note ON cards(note_id);
        CREATE INDEX IF NOT EXISTS idx_notes_topic ON notes(topic_id);
        CREATE INDEX IF NOT EXISTS idx_review_log_card ON review_log(card_id);
        CREATE INDEX IF NOT EXISTS idx_review_log_reviewed ON review_log(reviewed_at);
      `);
    },
  },
  {
    version: 5,
    name: 'FTS5 trigram 内容检索',
    up: (db) => {
      try {
        db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS search_topics USING fts5(
            id UNINDEXED, title, body, tokenize='trigram'
          );
          CREATE VIRTUAL TABLE IF NOT EXISTS search_notes USING fts5(
            id UNINDEXED, title, body, tokenize='trigram'
          );
          CREATE VIRTUAL TABLE IF NOT EXISTS search_cards USING fts5(
            id UNINDEXED, front, back, tokenize='trigram'
          );

          DELETE FROM search_topics;
          DELETE FROM search_notes;
          DELETE FROM search_cards;
          INSERT INTO search_topics (id, title, body) SELECT id, title, body FROM topics;
          INSERT INTO search_notes (id, title, body) SELECT id, title, body FROM notes;
          INSERT INTO search_cards (id, front, back) SELECT id, front, back FROM cards;

          CREATE TRIGGER IF NOT EXISTS trg_topics_fts_ai AFTER INSERT ON topics BEGIN
            INSERT INTO search_topics (id, title, body) VALUES (new.id, new.title, new.body);
          END;
          CREATE TRIGGER IF NOT EXISTS trg_topics_fts_ad AFTER DELETE ON topics BEGIN
            DELETE FROM search_topics WHERE id = old.id;
          END;
          CREATE TRIGGER IF NOT EXISTS trg_topics_fts_au AFTER UPDATE OF title, body ON topics BEGIN
            DELETE FROM search_topics WHERE id = old.id;
            INSERT INTO search_topics (id, title, body) VALUES (new.id, new.title, new.body);
          END;

          CREATE TRIGGER IF NOT EXISTS trg_notes_fts_ai AFTER INSERT ON notes BEGIN
            INSERT INTO search_notes (id, title, body) VALUES (new.id, new.title, new.body);
          END;
          CREATE TRIGGER IF NOT EXISTS trg_notes_fts_ad AFTER DELETE ON notes BEGIN
            DELETE FROM search_notes WHERE id = old.id;
          END;
          CREATE TRIGGER IF NOT EXISTS trg_notes_fts_au AFTER UPDATE OF title, body ON notes BEGIN
            DELETE FROM search_notes WHERE id = old.id;
            INSERT INTO search_notes (id, title, body) VALUES (new.id, new.title, new.body);
          END;

          CREATE TRIGGER IF NOT EXISTS trg_cards_fts_ai AFTER INSERT ON cards BEGIN
            INSERT INTO search_cards (id, front, back) VALUES (new.id, new.front, new.back);
          END;
          CREATE TRIGGER IF NOT EXISTS trg_cards_fts_ad AFTER DELETE ON cards BEGIN
            DELETE FROM search_cards WHERE id = old.id;
          END;
          CREATE TRIGGER IF NOT EXISTS trg_cards_fts_au AFTER UPDATE OF front, back ON cards BEGIN
            DELETE FROM search_cards WHERE id = old.id;
            INSERT INTO search_cards (id, front, back) VALUES (new.id, new.front, new.back);
          END;
        `);
      } catch {
        // FTS5 不可用时静默跳过，searchAll 自动回退到 instr 扫描
      }
    },
  },
  {
    version: 6,
    name: '文档树文件夹与父子索引',
    up: (db) => {
      if (!tableColumns(db, 'topics').has('is_folder')) {
        db.exec('ALTER TABLE topics ADD COLUMN is_folder INTEGER NOT NULL DEFAULT 0');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_topics_parent ON topics(parent_id)');
    },
  },
  {
    version: 7,
    name: '卡片推迟与主题参考来源',
    up: (db) => {
      if (!tableColumns(db, 'cards').has('snoozed_until')) {
        db.exec('ALTER TABLE cards ADD COLUMN snoozed_until INTEGER NOT NULL DEFAULT 0');
      }
      if (!tableColumns(db, 'topics').has('reference')) {
        db.exec("ALTER TABLE topics ADD COLUMN reference TEXT NOT NULL DEFAULT ''");
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_cards_snoozed ON cards(snoozed_until)');
    },
  },
  {
    version: 8,
    name: '文档树手工排序位',
    up: (db) => {
      if (!tableColumns(db, 'topics').has('tree_order')) {
        db.exec('ALTER TABLE topics ADD COLUMN tree_order REAL NOT NULL DEFAULT 0');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_topics_parent_order ON topics(parent_id, tree_order)');
    },
  },
  {
    version: 9,
    name: '语境习词：全局词状态、出现位置与词汇卡锚点',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS vocab_words (
          id TEXT PRIMARY KEY,
          lang TEXT NOT NULL DEFAULT 'en',
          lemma TEXT NOT NULL,
          normalized TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'new',
          meaning TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(lang, normalized)
        );

        CREATE TABLE IF NOT EXISTS vocab_occurrences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          word_id TEXT NOT NULL REFERENCES vocab_words(id) ON DELETE CASCADE,
          topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
          block_uid TEXT,
          sentence TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_vocab_words_status ON vocab_words(lang, status);
        CREATE INDEX IF NOT EXISTS idx_vocab_occ_word ON vocab_occurrences(word_id);
        CREATE INDEX IF NOT EXISTS idx_vocab_occ_topic ON vocab_occurrences(topic_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_vocab_occ_unique
          ON vocab_occurrences(word_id, IFNULL(topic_id, ''), IFNULL(block_uid, ''), sentence);
      `);

      const cardCols = tableColumns(db, 'cards');
      if (!cardCols.has('block_uid')) {
        db.exec('ALTER TABLE cards ADD COLUMN block_uid TEXT');
      }
      if (!cardCols.has('vocab_word_id')) {
        db.exec('ALTER TABLE cards ADD COLUMN vocab_word_id TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_cards_block_uid ON cards(block_uid)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_cards_vocab_word ON cards(vocab_word_id)');
    },
  },
  {
    version: 10,
    name: 'LingQ 熟悉度分级（1-5 级）',
    up: (db) => {
      if (!tableColumns(db, 'vocab_words').has('level')) {
        db.exec('ALTER TABLE vocab_words ADD COLUMN level INTEGER NOT NULL DEFAULT 1');
        db.exec("UPDATE vocab_words SET level = 5 WHERE status = 'known'");
      }
    },
  },
  {
    version: 11,
    name: 'wiki_links 倒排索引、孤儿段落清理与 read_font_family 默认设置',
    up: (db) => {
      migrateToV11(db);
    },
  },
  {
    version: 12,
    name: '阶段一至三：影音PDF、无限大纲、属性表、考试倒计时、节律日志与渐进任务表',
    up: (db) => {
      migrateToV12(db);
    },
  },
  {
    version: 13,
    name: '迭代 2.0：持久智能复习子集、多端因果同步事件日志、PDF 标注锚点与大库推理配置',
    up: (db) => {
      migrateToV13(db);
    },
  },
  {
    version: 14,
    name: '高性能复合覆盖索引（遥测、阅读队列、复习流、笔记与大纲）',
    up: (db) => {
      migrateToV14(db);
    },
  },
  {
    version: 15,
    name: 'SuperMemo 概念节点（topics.is_concept）与默认挂接点 Hook 设置',
    up: (db) => {
      migrateToV15(db);
    },
  },
  {
    version: 16,
    name: '垃圾箱软删、统一实体版本历史、持久化全局撤销重做日志与自定义上传字体',
    up: (db) => {
      migrateToV16(db);
    },
  },
  {
    version: 17,
    name: '多源词典本地缓存表（dict_cache）与词条细分词性列（vocab_words.pos）',
    up: (db) => {
      migrateToV17(db);
    },
  },
  {
    version: 18,
    name: 'O(1) dataRevision 覆盖索引（topics.updated_at 与 notes.updated_at）',
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_topics_updated ON topics(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at DESC);
      `);
    },
  },
  {
    version: 19,
    name: '热查询复合覆盖索引与外部内容 FTS5 全文检索加速',
    up: (db) => {
      migrateToV19(db);
    },
  },
  {
    version: 20,
    name: '100x 全覆盖零扫索引（复习日志分析/RT、词条语境覆盖、卡片调度覆盖、摘录排序）',
    up: (db) => {
      migrateToV20(db);
    },
  },
  {
    version: 21,
    name: '卡片纯数值调度与分析零堆读覆盖索引',
    up: (db) => {
      migrateToV21(db);
    },
  },
  {
    version: 22,
    name: 'Wave H2 无限空间白板 4 张正交表（whiteboards / items / sections / edges）',
    up: (db) => {
      migrateToV22(db);
    },
  },
  {
    version: 23,
    name: 'Wave H3.5/R2 块引用与活嵌入倒排索引表（block_refs）',
    up: (db) => {
      migrateToV23(db);
    },
  },
];

export function runMigrations(db: DatabaseSync): void {
  const versionRow = db.prepare('PRAGMA user_version').get() as unknown as UserVersionRow | undefined;
  const current = Number(versionRow?.user_version ?? 0);

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.exec('BEGIN');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${Math.trunc(migration.version)}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
