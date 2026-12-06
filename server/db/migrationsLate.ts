import type { DatabaseSync } from 'node:sqlite';
import { extractWikiLinks } from '../../shared/parser.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import type { TableColumnRow } from './rows.ts';

function tableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as unknown as TableColumnRow[];
  return new Set(rows.map((r) => r.name));
}

export function migrateToV13(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS saved_subsets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT 'cards',
      rules_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_saved_subsets_pinned ON saved_subsets(pinned DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS sync_events (
      event_id TEXT PRIMARY KEY,
      hlc_ts INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      op TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_sync_events_hlc ON sync_events(hlc_ts ASC, event_id ASC);
    CREATE INDEX IF NOT EXISTS idx_sync_events_entity ON sync_events(entity_type, entity_id);
  `);

  if (!tableColumns(db, 'media_items').has('annotations_json')) {
    db.exec("ALTER TABLE media_items ADD COLUMN annotations_json TEXT NOT NULL DEFAULT '[]'");
  }

  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('rwkv_state_precision', 'fp16')").run();
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('rwkv_active_window', '2500')").run();
}

export function migrateToV12(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_items (
      id TEXT PRIMARY KEY,
      topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      asset_url TEXT,
      external_url TEXT,
      duration_sec REAL NOT NULL DEFAULT 0,
      last_position_sec REAL NOT NULL DEFAULT 0,
      total_pages INTEGER NOT NULL DEFAULT 0,
      current_page INTEGER NOT NULL DEFAULT 1,
      cues_json TEXT NOT NULL DEFAULT '[]',
      clips_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_media_items_kind ON media_items(kind, updated_at DESC);

    CREATE TABLE IF NOT EXISTS outliner_blocks (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      parent_id TEXT,
      ord INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL DEFAULT '',
      collapsed INTEGER NOT NULL DEFAULT 0,
      portal_target_id TEXT,
      aliases TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outliner_doc_ord ON outliner_blocks(doc_id, ord);

    CREATE TABLE IF NOT EXISTS tag_schemas (
      id TEXT PRIMARY KEY,
      tag_name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      columns_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tag_rows (
      id TEXT PRIMARY KEY,
      schema_id TEXT NOT NULL REFERENCES tag_schemas(id) ON DELETE CASCADE,
      entity_id TEXT,
      entity_type TEXT NOT NULL DEFAULT 'custom',
      title TEXT NOT NULL,
      values_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tag_rows_schema ON tag_rows(schema_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS exam_plans (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      exam_date_ms INTEGER NOT NULL,
      scope_topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      target_retention REAL NOT NULL DEFAULT 0.92,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sleep_logs (
      id TEXT PRIMARY KEY,
      sleep_start_ms INTEGER NOT NULL,
      wake_end_ms INTEGER NOT NULL,
      quality INTEGER NOT NULL DEFAULT 4,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sleep_logs_start ON sleep_logs(sleep_start_ms DESC);

    CREATE TABLE IF NOT EXISTS incremental_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      value_score REAL NOT NULL DEFAULT 60,
      time_min REAL NOT NULL DEFAULT 30,
      priority INTEGER NOT NULL DEFAULT 70,
      status TEXT NOT NULL DEFAULT 'open',
      due_at INTEGER NOT NULL,
      topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inc_tasks_status ON incremental_tasks(status, due_at);
  `);

  if (!tableColumns(db, 'topics').has('aliases')) {
    db.exec("ALTER TABLE topics ADD COLUMN aliases TEXT NOT NULL DEFAULT ''");
  }
  if (!tableColumns(db, 'notes').has('aliases')) {
    db.exec("ALTER TABLE notes ADD COLUMN aliases TEXT NOT NULL DEFAULT ''");
  }
}

export function migrateToV14(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reading_events_kind_created ON reading_events(kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_topics_queue ON topics(status, is_folder, pinned DESC, due_at, priority DESC);
    CREATE INDEX IF NOT EXISTS idx_cards_active_due ON cards(suspended, snoozed_until, due_at);
    CREATE INDEX IF NOT EXISTS idx_cards_created ON cards(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_extracts_status_created ON extracts(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_notes_title ON notes(title);
    CREATE INDEX IF NOT EXISTS idx_outliner_updated ON outliner_blocks(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_review_log_rating_card ON review_log(rating, card_id, reviewed_at DESC);
  `);
}

export function migrateToV15(db: DatabaseSync): void {
  if (!tableColumns(db, 'topics').has('is_concept')) {
    db.exec('ALTER TABLE topics ADD COLUMN is_concept INTEGER NOT NULL DEFAULT 0');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_topics_concept ON topics(is_concept)');
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('active_hook_topic_id', '')").run();
}

export function migrateToV16(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trash_items (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      parent_hint TEXT,
      payload_json TEXT NOT NULL,
      deleted_at INTEGER NOT NULL,
      restored_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_trash_active ON trash_items(restored_at, deleted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_trash_entity ON trash_items(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS entity_revisions (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      title_before TEXT NOT NULL DEFAULT '',
      title_after TEXT NOT NULL DEFAULT '',
      body_before TEXT NOT NULL DEFAULT '',
      body_after TEXT NOT NULL DEFAULT '',
      extra_before_json TEXT,
      extra_after_json TEXT,
      reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entity_revisions_lookup ON entity_revisions(entity_type, entity_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS undo_journal (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      action_id TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      label TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_undo_journal_state ON undo_journal(undone, seq DESC);

    CREATE TABLE IF NOT EXISTS custom_fonts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      family TEXT NOT NULL,
      file_name TEXT NOT NULL,
      format TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_custom_fonts_created ON custom_fonts(created_at DESC);
  `);

  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('read_font_custom_family', '')").run();
}

export function migrateToV17(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dict_cache (
      lang TEXT NOT NULL,
      normalized TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      primary_pos TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (lang, normalized)
    );
    CREATE INDEX IF NOT EXISTS idx_dict_cache_updated ON dict_cache(updated_at DESC);
  `);

  if (!tableColumns(db, 'vocab_words').has('pos')) {
    db.exec("ALTER TABLE vocab_words ADD COLUMN pos TEXT NOT NULL DEFAULT ''");
  }
}

export function migrateToV19(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cards_topic_due_suspended ON cards(topic_id, due_at, suspended);
    CREATE INDEX IF NOT EXISTS idx_cards_suspended_due ON cards(suspended, due_at);
    CREATE INDEX IF NOT EXISTS idx_review_log_card_reviewed ON review_log(card_id, reviewed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_extracts_topic_status_created ON extracts(topic_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_extracts_active_created ON extracts(created_at DESC) WHERE status != 'dropped';
    CREATE INDEX IF NOT EXISTS idx_topics_status_parent_order ON topics(status, parent_id, tree_order);
    CREATE INDEX IF NOT EXISTS idx_topics_list_order ON topics(pinned DESC, priority DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_topics_search_rank ON topics(pinned DESC, priority DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_topics_source_path ON topics(source_path) WHERE source_path IS NOT NULL;
  `);

  try {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_topics_fts_ai;
      DROP TRIGGER IF EXISTS trg_topics_fts_ad;
      DROP TRIGGER IF EXISTS trg_topics_fts_au;
      DROP TRIGGER IF EXISTS trg_notes_fts_ai;
      DROP TRIGGER IF EXISTS trg_notes_fts_ad;
      DROP TRIGGER IF EXISTS trg_notes_fts_au;
      DROP TRIGGER IF EXISTS trg_cards_fts_ai;
      DROP TRIGGER IF EXISTS trg_cards_fts_ad;
      DROP TRIGGER IF EXISTS trg_cards_fts_au;

      DROP TABLE IF EXISTS search_topics;
      DROP TABLE IF EXISTS search_notes;
      DROP TABLE IF EXISTS search_cards;

      CREATE VIRTUAL TABLE search_topics USING fts5(
        id UNINDEXED, title, body,
        content='topics', content_rowid='rowid',
        tokenize='trigram'
      );
      CREATE VIRTUAL TABLE search_notes USING fts5(
        id UNINDEXED, title, body,
        content='notes', content_rowid='rowid',
        tokenize='trigram'
      );
      CREATE VIRTUAL TABLE search_cards USING fts5(
        id UNINDEXED, front, back,
        content='cards', content_rowid='rowid',
        tokenize='trigram'
      );

      INSERT INTO search_topics(search_topics) VALUES('rebuild');
      INSERT INTO search_notes(search_notes) VALUES('rebuild');
      INSERT INTO search_cards(search_cards) VALUES('rebuild');

      CREATE TRIGGER trg_topics_fts_ai AFTER INSERT ON topics BEGIN
        INSERT INTO search_topics(rowid, id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
      END;
      CREATE TRIGGER trg_topics_fts_ad AFTER DELETE ON topics BEGIN
        INSERT INTO search_topics(search_topics, rowid, id, title, body)
          VALUES ('delete', old.rowid, old.id, old.title, old.body);
      END;
      CREATE TRIGGER trg_topics_fts_au AFTER UPDATE OF title, body ON topics
      WHEN old.title IS NOT new.title OR old.body IS NOT new.body BEGIN
        INSERT INTO search_topics(search_topics, rowid, id, title, body)
          VALUES ('delete', old.rowid, old.id, old.title, old.body);
        INSERT INTO search_topics(rowid, id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
      END;

      CREATE TRIGGER trg_notes_fts_ai AFTER INSERT ON notes BEGIN
        INSERT INTO search_notes(rowid, id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
      END;
      CREATE TRIGGER trg_notes_fts_ad AFTER DELETE ON notes BEGIN
        INSERT INTO search_notes(search_notes, rowid, id, title, body)
          VALUES ('delete', old.rowid, old.id, old.title, old.body);
      END;
      CREATE TRIGGER trg_notes_fts_au AFTER UPDATE OF title, body ON notes
      WHEN old.title IS NOT new.title OR old.body IS NOT new.body BEGIN
        INSERT INTO search_notes(search_notes, rowid, id, title, body)
          VALUES ('delete', old.rowid, old.id, old.title, old.body);
        INSERT INTO search_notes(rowid, id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
      END;

      CREATE TRIGGER trg_cards_fts_ai AFTER INSERT ON cards BEGIN
        INSERT INTO search_cards(rowid, id, front, back) VALUES (new.rowid, new.id, new.front, new.back);
      END;
      CREATE TRIGGER trg_cards_fts_ad AFTER DELETE ON cards BEGIN
        INSERT INTO search_cards(search_cards, rowid, id, front, back)
          VALUES ('delete', old.rowid, old.id, old.front, old.back);
      END;
      CREATE TRIGGER trg_cards_fts_au AFTER UPDATE OF front, back ON cards
      WHEN old.front IS NOT new.front OR old.back IS NOT new.back BEGIN
        INSERT INTO search_cards(search_cards, rowid, id, front, back)
          VALUES ('delete', old.rowid, old.id, old.front, old.back);
        INSERT INTO search_cards(rowid, id, front, back) VALUES (new.rowid, new.id, new.front, new.back);
      END;
    `);
  } catch {
    // FTS5 不可用时静默跳过，searchAll 自动回退到索引扫描
  }
}

export function migrateToV11(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wiki_links (
      src_type TEXT NOT NULL,
      src_id TEXT NOT NULL,
      target_norm TEXT NOT NULL,
      target_raw TEXT NOT NULL,
      PRIMARY KEY (src_type, src_id, target_norm)
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_links_target ON wiki_links(target_norm);
  `);

  const insertLink = db.prepare(
    `INSERT OR IGNORE INTO wiki_links (src_type, src_id, target_norm, target_raw)
     VALUES (?, ?, ?, ?)`,
  );

  const backfill = (srcType: 'topic' | 'note', rows: Array<{ id: string; body: string }>) => {
    for (const row of rows) {
      const seenNorm = new Set<string>();
      for (const raw of extractWikiLinks(String(row.body ?? ''))) {
        const norm = normalizeWikiTitle(raw);
        if (!norm || seenNorm.has(norm)) continue;
        seenNorm.add(norm);
        insertLink.run(srcType, String(row.id), norm, raw);
      }
    }
  };

  const topicRows = db
    .prepare('SELECT id, body FROM topics WHERE is_folder = 0')
    .all() as unknown as Array<{ id: string; body: string }>;
  backfill('topic', topicRows);

  const noteRows = db
    .prepare('SELECT id, body FROM notes')
    .all() as unknown as Array<{ id: string; body: string }>;
  backfill('note', noteRows);

  db.exec('DELETE FROM topic_blocks WHERE topic_id NOT IN (SELECT id FROM topics)');

  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('read_font_family', 'serif')").run();
}

export function migrateToV20(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_review_log_rt_recent
      ON review_log(reviewed_at DESC, id DESC, duration_ms);
    CREATE INDEX IF NOT EXISTS idx_review_log_analytics
      ON review_log(reviewed_at ASC, rating, duration_ms, state_before);
    CREATE INDEX IF NOT EXISTS idx_vocab_occ_topic_word
      ON vocab_occurrences(topic_id, word_id);
    CREATE INDEX IF NOT EXISTS idx_vocab_occ_word_latest
      ON vocab_occurrences(word_id, created_at DESC, id DESC, sentence);
    CREATE INDEX IF NOT EXISTS idx_vocab_occ_word_topic_latest
      ON vocab_occurrences(word_id, topic_id, created_at DESC, id DESC, sentence);
    CREATE INDEX IF NOT EXISTS idx_cards_sched_cover
      ON cards(suspended, snoozed_until, reps, due_at, stability, last_review_at);
    CREATE INDEX IF NOT EXISTS idx_extracts_topic_active_order
      ON extracts(topic_id, block_index ASC, ord ASC, created_at ASC)
      WHERE status != 'dropped';
  `);
}

export function migrateToV21(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cards_compact_cover
      ON cards(
        suspended,
        snoozed_until,
        id,
        numeric_id,
        topic_id,
        note_id,
        kind,
        reps,
        lapses,
        state,
        stability,
        difficulty,
        scheduled_days,
        last_review_at,
        due_at,
        created_at
      );
  `);
}

export function migrateToV22(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS whiteboards (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      parent_id TEXT NULL REFERENCES whiteboards(id) ON DELETE SET NULL,
      viewport_x REAL NOT NULL DEFAULT 0,
      viewport_y REAL NOT NULL DEFAULT 0,
      viewport_zoom REAL NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whiteboard_items (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES whiteboards(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      ref_id TEXT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL DEFAULT 280,
      height REAL NOT NULL DEFAULT 180,
      color TEXT NOT NULL DEFAULT 'default',
      content TEXT NOT NULL DEFAULT '',
      z_index INTEGER NOT NULL DEFAULT 0,
      collapsed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whiteboard_sections (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES whiteboards(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '未命名分组',
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL DEFAULT 420,
      height REAL NOT NULL DEFAULT 320,
      color TEXT NOT NULL DEFAULT 'blue',
      z_index INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whiteboard_edges (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES whiteboards(id) ON DELETE CASCADE,
      source_item_id TEXT NOT NULL REFERENCES whiteboard_items(id) ON DELETE CASCADE,
      target_item_id TEXT NOT NULL REFERENCES whiteboard_items(id) ON DELETE CASCADE,
      source_anchor TEXT NOT NULL DEFAULT 'auto',
      target_anchor TEXT NOT NULL DEFAULT 'auto',
      label TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'default',
      style TEXT NOT NULL DEFAULT 'solid',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wb_parent ON whiteboards(parent_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wb_items_board ON whiteboard_items(board_id, z_index ASC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_wb_items_ref ON whiteboard_items(kind, ref_id);
    CREATE INDEX IF NOT EXISTS idx_wb_sections_board ON whiteboard_sections(board_id, z_index ASC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_wb_edges_board ON whiteboard_edges(board_id, created_at ASC);
  `);
}

export function migrateToV23(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS block_refs (
      source_block_id TEXT NOT NULL REFERENCES outliner_blocks(id) ON DELETE CASCADE,
      target_block_id TEXT NOT NULL REFERENCES outliner_blocks(id) ON DELETE CASCADE,
      ref_type TEXT NOT NULL CHECK(ref_type IN ('ref', 'embed')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (source_block_id, target_block_id, ref_type)
    );
    CREATE INDEX IF NOT EXISTS idx_block_refs_target ON block_refs(target_block_id, ref_type);
  `);
}
