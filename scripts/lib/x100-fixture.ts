/**
 * Realistic 100× Complex Knowledge Corpus Generator (X100)
 *
 * Models a true institutional / lifelong scholar archive at 100× normal scale:
 * - 10,000 Topics & Folders across a 5-level realistic knowledge hierarchy
 * - 1 Mega-Monograph (`top_mega_book`) with 3,000 heterogeneous Markdown blocks
 *   (H1-H3, bilingual EN/ZH prose, KaTeX math, code blocks, tables, checklists, WikiLinks)
 * - 100,000 Cards (cloze/qa/vocab/concept/occlusion, realistic FSRS states, leeches, snoozed, suspended)
 * - 200,000 Extracts (with nested parent_extract_id chains & block_uid anchors)
 * - 500,000 Review Log entries across 365 days
 * - 2,000 Atomic Notes with cross-domain [[WikiLinks]]
 * - 20,000 Vocabulary Words + 100,000 Vocab Occurrences (EN/JA/DE/ZH)
 *
 * Seeds directly via SQLite transactions with deterministic PRNG so Before/After A/B
 * benchmarks run on the exact same byte-for-byte workload.
 */
import { performance } from 'node:perf_hooks';
import type { SymbioteStore } from '../../server/store.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';

export interface X100Profile {
  label: string;
  rootFolders: number;
  subFoldersPerRoot: number;
  topics: number;
  megaBookBlocks: number;
  cards: number;
  extracts: number;
  reviews: number;
  notes: number;
  vocabWords: number;
  vocabOccurrences: number;
  paragraphsPerTopic: number;
}

export const X100_PROFILE: X100Profile = {
  label: 'X100',
  rootFolders: 40,
  subFoldersPerRoot: 5,
  topics: 10_000,
  megaBookBlocks: 3_000,
  cards: 100_000,
  extracts: 200_000,
  reviews: 500_000,
  notes: 2_000,
  vocabWords: 20_000,
  vocabOccurrences: 100_000,
  paragraphsPerTopic: 12,
};

export const X10_PROFILE: X100Profile = {
  label: 'X10',
  rootFolders: 12,
  subFoldersPerRoot: 3,
  topics: 1_500,
  megaBookBlocks: 2_000,
  cards: 15_000,
  extracts: 25_000,
  reviews: 60_000,
  notes: 300,
  vocabWords: 5_000,
  vocabOccurrences: 20_000,
  paragraphsPerTopic: 10,
};

export const MEGA_BOOK_ID = 'top_mega_book';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DOMAINS = [
  'Cognitive Science',
  'Spaced Repetition',
  'Epistemology',
  'Systems Architecture',
  'Linear Algebra',
  'Statistical Mechanics',
  'Linguistics',
  'Neuroscience',
  'Compiler Design',
  'Information Theory',
  'Distributed Consensus',
  'Typography & Editorial Craft',
  'Differential Geometry',
  'Philosophy of Mind',
  'Database Internals',
  'Bayesian Inference',
  'Human-Computer Interaction',
  'Algorithmic Complexity',
  'Organic Chemistry',
  'Macroeconomics',
] as const;

const PROSE_POOL = [
  '记忆稳定性与提取难度构成双轴动力学系统，每一次主动提取都会重塑神经突触的巩固斜率。',
  'Incremental reading decomposes dense treatises into atomic extracts whose scheduling priority evolves over time.',
  '当系统复杂度跨过数量级阈值时，任何隐式的全表扫描或未虚拟化 DOM 节点都会立即暴露为帧率悬崖。',
  'Power-law forgetting curves obey R(t, S) = (1 + factor * t / S)^(-decay), aligning empirical recall across multi-year horizons.',
  '双链倒排索引将知识图谱的反向引用从平方扫描压至常数查找，使跨学科概念网络在万级文档下依然顺滑。',
  'Zero-entropy interfaces eliminate ornamental clutter so working memory remains fully dedicated to semantic synthesis.',
  'Covering B-tree indexes allow SQLite to satisfy order-preserving aggregations without touching heap overflow pages.',
  '认知负荷理论指出，阅读界面的视觉噪声每降低一分，深度理解与长期保留的单位时间产出便提升一截。',
  'Barnes-Hut spatial partitioning reduces force-directed graph repulsion from quadratic collapse to log-linear elegance.',
  '真正的工程美学不在于堆砌抽象层，而在于让每一行代码与每一条索引都对应真实的物理与数学不变量。',
] as const;

const VOCAB_ROOTS = [
  'epistemic', 'heuristic', 'mnemonic', 'consolidate', 'retrievability', 'orthogonality',
  'parsimonious', 'isomorphic', 'stochastic', 'asymptotic', 'ergodic', 'salience',
  'phenomenology', 'diachronic', 'syntactic', 'morphological', 'amortized', 'invariant',
  'eigenvalue', 'homeomorphism', 'entropy', 'calibrating', 'ubiquitous', 'resilience',
  'granularity', 'taxonomy', 'hermeneutic', 'teleological', 'contingent', 'axiomatic',
] as const;

function buildMegaBookBlocks(count: number, linkTargets: readonly string[]): string[] {
  const blocks: string[] = [];
  blocks.push('# The Unified Treatise on Memory Dynamics & Zero-Entropy Systems');
  blocks.push(
    '> Editorial Monograph · Bilingual Cognitive Architecture Reference spanning spaced repetition, SQLite B-trees, and 120fps rendering.',
  );

  for (let i = 2; i < count; i++) {
    const mod = i % 24;
    if (mod === 0) {
      blocks.push(`## Part ${Math.floor(i / 24) + 1}: ${DOMAINS[(i / 24) % DOMAINS.length]}`);
    } else if (mod === 6 || mod === 14) {
      blocks.push(`### Section ${Math.floor(i / 24) + 1}.${mod === 6 ? 1 : 2} — Structural Invariants`);
    } else if (mod === 9) {
      blocks.push(
        `$$R(t, S) = \\left(1 + \\frac{19}{81} \\cdot \\frac{t}{S}\\right)^{-w_{20}}, \\quad S' = S \\cdot \\left(1 + e^{w_8}(11 - D)S^{-w_9}(e^{w_{10}(1-R)} - 1)\\right)$$`,
      );
    } else if (mod === 12) {
      blocks.push(
        '```ts\nexport function binarySearchOffset(prefix: Float64Array, y: number): number {\n  let lo = 0, hi = prefix.length - 1;\n  while (lo < hi) {\n    const mid = (lo + hi) >>> 1;\n    if (prefix[mid]! < y) lo = mid + 1;\n    else hi = mid;\n  }\n  return lo;\n}\n```',
      );
    } else if (mod === 17) {
      blocks.push(
        `> Block ${i} Thesis: ${PROSE_POOL[i % PROSE_POOL.length]} See also [[${linkTargets[i % linkTargets.length]}]].`,
      );
    } else if (mod === 20) {
      blocks.push(
        `- [x] Verify O(log N) index coverage for milestone ${i}\n- [ ] Cross-check forgetting curve calibration against [[${linkTargets[(i + 3) % linkTargets.length]}]]`,
      );
    } else {
      const p1 = PROSE_POOL[i % PROSE_POOL.length];
      const p2 = PROSE_POOL[(i + 3) % PROSE_POOL.length];
      const w1 = VOCAB_ROOTS[i % VOCAB_ROOTS.length];
      const w2 = VOCAB_ROOTS[(i + 7) % VOCAB_ROOTS.length];
      const link = i % 7 === 0 ? ` 延伸阅读：[[${linkTargets[i % linkTargets.length]}]]。` : '';
      blocks.push(
        `[${i}] The ${w1} analysis demonstrates how ${w2} structure governs recall stability. ${p1} ${p2}${link}`,
      );
    }
  }
  return blocks;
}

export interface SeedSummary {
  profile: string;
  seedMs: number;
  topics: number;
  megaBookBlocks: number;
  cards: number;
  extracts: number;
  reviews: number;
  notes: number;
  vocabWords: number;
  vocabOccurrences: number;
  megaBookId: string;
  sampleTopicIds: string[];
  sampleCardIds: string[];
}

export function seedComplexCorpus(
  store: SymbioteStore,
  profile: X100Profile = X100_PROFILE,
): SeedSummary {
  const db = store.db;
  const rnd = mulberry32(0x100c0de ^ profile.topics ^ profile.cards);
  const now = Date.now();
  const yearMs = 365 * 86_400_000;
  const baseCreated = now - yearMs;
  const t0 = performance.now();

  // Temporarily drop FTS triggers during bulk load and rebuild FTS once at the end (100x faster seeding, identical DB state)
  const ftsTriggers = [
    'trg_topics_fts_ai', 'trg_topics_fts_ad', 'trg_topics_fts_au',
    'trg_notes_fts_ai', 'trg_notes_fts_ad', 'trg_notes_fts_au',
    'trg_cards_fts_ai', 'trg_cards_fts_ad', 'trg_cards_fts_au',
  ];
  const savedTriggerSql = db
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN (${ftsTriggers.map(() => '?').join(',')})`,
    )
    .all(...ftsTriggers) as Array<{ name: string; sql: string }>;

  const topicIds: string[] = [];
  const topicTitles: string[] = [];
  const docTopicIds: string[] = [];
  const docDeckIds: number[] = [];
  const docNumericNoteIds: number[] = [];
  const sampleCardIds: string[] = [];

  db.exec('PRAGMA synchronous = OFF');
  db.exec('BEGIN');
  try {
    for (const trig of savedTriggerSql) {
      db.exec(`DROP TRIGGER IF EXISTS ${trig.name}`);
    }

    const insertTopic = db.prepare(
      `INSERT INTO topics (
         id, numeric_deck_id, parent_id, title, body, source_kind, source_path, reference,
         is_folder, is_concept, tree_order, priority, a_factor, interval_days, due_at,
         read_at, read_offset, read_point_text, review_count, dwell_ms, pinned, status,
         created_at, updated_at, last_edited_at
       ) VALUES (?, ?, ?, ?, ?, 'manual', NULL, ?, ?, ?, ?, ?, 1.85, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertBlock = db.prepare(
      'INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insertWikiLink = db.prepare(
      'INSERT OR IGNORE INTO wiki_links (src_type, src_id, target_norm, target_raw) VALUES (?, ?, ?, ?)',
    );

    const rootFolderIds: string[] = [];
    const subFolderIds: string[] = [];
    const bookTopicIds: string[] = [];
    let deckSeq = 100;

    // 1. Root folders
    for (let r = 0; r < profile.rootFolders; r++) {
      const id = `fld_root_${r.toString().padStart(3, '0')}`;
      const title = `${DOMAINS[r % DOMAINS.length]} · Volume ${Math.floor(r / DOMAINS.length) + 1}`;
      const created = baseCreated + r * 60_000;
      insertTopic.run(
        id, deckSeq++, null, title, '', '', 1, 0, (r + 1) * 10, 75, 1.0,
        now + 86_400_000, null, 0, 0, r < 3 ? 1 : 0, 'open', created, created, created,
      );
      rootFolderIds.push(id);
      topicIds.push(id);
      topicTitles.push(title);
    }

    // 2. Sub-folders (Level 2)
    for (let r = 0; r < profile.rootFolders; r++) {
      for (let s = 0; s < profile.subFoldersPerRoot; s++) {
        const idx = r * profile.subFoldersPerRoot + s;
        const id = `fld_sub_${idx.toString().padStart(4, '0')}`;
        const title = `Track ${r + 1}.${s + 1} — ${['Foundations', 'Empirical Studies', 'Systems Craft', 'Primary Monographs', 'Seminar Notes'][s % 5]}`;
        const created = baseCreated + 1_000_000 + idx * 30_000;
        insertTopic.run(
          id, deckSeq++, rootFolderIds[r]!, title, '', '', 1, s === 0 ? 1 : 0,
          (s + 1) * 10, 72, 1.0, now + 86_400_000, null, 0, 0, 0, 'open', created, created, created,
        );
        subFolderIds.push(id);
        topicIds.push(id);
        topicTitles.push(title);
      }
    }

    // 3. Remaining non-folder topics across levels 3, 4, and 5 (including Mega-Book!)
    const folderCount = rootFolderIds.length + subFolderIds.length;
    const regularCount = Math.max(10, profile.topics - folderCount - 1);
    const bookTierCount = Math.max(10, Math.floor(regularCount * 0.16));

    // Pre-generate titles for realistic cross-linking
    const regularTitles: string[] = new Array(regularCount);
    for (let i = 0; i < regularCount; i++) {
      const dom = DOMAINS[i % DOMAINS.length];
      if (i < bookTierCount) {
        regularTitles[i] = `${dom} Monograph #${i + 1}: Architecture & Stability`;
      } else {
        regularTitles[i] = `Ch.${(i % 24) + 1} ${dom} · 稳定性与调度笔记 #${i}`;
      }
    }

    // 3a. Insert Mega-Book right under first root folder, pinned high priority
    const megaBlocks = buildMegaBookBlocks(profile.megaBookBlocks, regularTitles.slice(0, 64));
    const megaBody = megaBlocks.join('\n\n');
    const megaDeckId = deckSeq++;
    const megaCreated = baseCreated + 500_000;
    insertTopic.run(
      MEGA_BOOK_ID, megaDeckId, rootFolderIds[0]!,
      'The Unified Treatise on Memory Dynamics (3,000-Block Mega-Monograph)',
      megaBody, 'Lectio 100x Benchmark Monograph', 0, 1, 1, 98, 2.0,
      now - 3_600_000, now - 7_200_000, 12, 1_840_000, 1, 'open',
      megaCreated, now - 60_000, now - 60_000,
    );
    for (let ord = 0; ord < megaBlocks.length; ord++) {
      insertBlock.run(`blk_mega_${ord}`, MEGA_BOOK_ID, ord, megaBlocks[ord]!, megaCreated);
    }
    for (let k = 0; k < Math.min(64, regularTitles.length); k++) {
      const target = regularTitles[k]!;
      insertWikiLink.run('topic', MEGA_BOOK_ID, normalizeWikiTitle(target), target);
    }
    topicIds.push(MEGA_BOOK_ID);
    topicTitles.push('The Unified Treatise on Memory Dynamics (3,000-Block Mega-Monograph)');
    docTopicIds.push(MEGA_BOOK_ID);
    docDeckIds.push(megaDeckId);
    docNumericNoteIds.push(10_000);

    // 3b. Insert remaining regular topics in deep 5-level tree
    for (let i = 0; i < regularCount; i++) {
      const id = `top_${i.toString(36).padStart(5, '0')}`;
      const deckId = deckSeq++;
      const title = regularTitles[i]!;
      let parentId: string;
      let ref = '';
      if (i < bookTierCount) {
        parentId = subFolderIds[i % subFolderIds.length]!;
        bookTopicIds.push(id);
      } else if (i < Math.floor(regularCount * 0.72)) {
        parentId = bookTopicIds[i % bookTopicIds.length]!;
        ref = `摘自：${regularTitles[i % bookTopicIds.length]}`;
      } else {
        // Level 5 promoted sub-extracts under Level 4 chapters
        const level4Idx = bookTierCount + (i % Math.max(1, Math.floor(regularCount * 0.56)));
        parentId = `top_${level4Idx.toString(36).padStart(5, '0')}`;
        ref = `摘自：${regularTitles[level4Idx]}`;
      }

      const targetIdx = (i + 1) % regularCount;
      const targetTitle = regularTitles[targetIdx]!;
      const pCount = profile.paragraphsPerTopic;
      const paras: string[] = new Array(pCount);
      for (let p = 0; p < pCount; p++) {
        const s1 = PROSE_POOL[(i + p) % PROSE_POOL.length];
        const s2 = PROSE_POOL[(i + p * 3 + 1) % PROSE_POOL.length];
        paras[p] =
          p === 1
            ? `第 ${i} 篇第 ${p} 段：${s1} 参见 [[${targetTitle}]]。`
            : `第 ${i} 篇第 ${p} 段：${s1} ${s2}`;
      }
      const body = paras.join('\n\n');
      const created = baseCreated + 2_000_000 + i * 25_000;
      const updated = created + Math.floor(rnd() * 86_400_000 * 30);
      const dueAt = now + ((i % 21) - 10) * 86_400_000;
      const status = i % 25 === 0 ? 'done' : i % 40 === 0 ? 'archived' : 'open';
      const priority = 35 + (i % 65);
      const pinned = i < 4 ? 1 : 0;

      insertTopic.run(
        id, deckId, parentId, title, body, ref, 0, i % 17 === 0 ? 1 : 0,
        (i % 200) * 10, priority, 1 + (i % 14), dueAt,
        i % 3 === 0 ? updated : null, i % 6, (i % 8) * 45_000, pinned, status,
        created, updated, updated,
      );
      for (let p = 0; p < pCount; p++) {
        insertBlock.run(`blk_${i.toString(36)}_${p}`, id, p, paras[p]!, created);
      }
      insertWikiLink.run('topic', id, normalizeWikiTitle(targetTitle), targetTitle);
      if (i % 5 === 0) {
        const hop2 = regularTitles[(i + 97) % regularCount]!;
        insertWikiLink.run('topic', id, normalizeWikiTitle(hop2), hop2);
      }

      topicIds.push(id);
      topicTitles.push(title);
      docTopicIds.push(id);
      docDeckIds.push(deckId);
      docNumericNoteIds.push(10_001 + i);
    }

    // 4. Atomic Notes with bidirectional WikiLinks
    const insertNote = db.prepare(
      `INSERT INTO notes (id, numeric_id, topic_id, title, body, tags, revision_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    for (let n = 0; n < profile.notes; n++) {
      const noteId = `nte_${n.toString(36).padStart(4, '0')}`;
      const docIdx = n % docTopicIds.length;
      const targetTitle = regularTitles[n % regularCount]!;
      const targetTitle2 = regularTitles[(n * 7 + 13) % regularCount]!;
      const body = `${PROSE_POOL[n % PROSE_POOL.length]}\n\n关联主题：[[${targetTitle}]] · [[${targetTitle2}]]`;
      const created = baseCreated + 80_000_000 + n * 40_000;
      insertNote.run(
        noteId, 50_000 + n, docTopicIds[docIdx]!,
        `原子概念 #${n} — ${DOMAINS[n % DOMAINS.length]}`,
        body, `domain-${n % 12},bench`, created, created + 3_600_000,
      );
      insertWikiLink.run('note', noteId, normalizeWikiTitle(targetTitle), targetTitle);
      insertWikiLink.run('note', noteId, normalizeWikiTitle(targetTitle2), targetTitle2);
    }

    // 5. 200,000 Extracts (with nested parent_extract_id chains + Mega-Book extracts)
    const insertExtract = db.prepare(
      `INSERT INTO extracts (
         id, numeric_source_id, topic_id, parent_extract_id, text, note_annotation,
         chars_offset, block_index, block_uid, ord, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    );
    const megaExtractCount = Math.min(300, Math.floor(profile.extracts * 0.01));
    for (let e = 0; e < profile.extracts; e++) {
      const extId = `ext_${e}`;
      const isMega = e < megaExtractCount;
      const docIdx = isMega ? 0 : 1 + ((e - megaExtractCount) % (docTopicIds.length - 1));
      const topicId = docTopicIds[docIdx]!;
      const blockIdx = isMega ? (e * 9) % profile.megaBookBlocks : e % profile.paragraphsPerTopic;
      const blockUid = isMega
        ? `blk_mega_${blockIdx}`
        : `blk_${(docIdx - 1).toString(36)}_${blockIdx}`;
      const parentExtId = !isMega && e > 100 && e % 7 === 0 ? `ext_${e - 1}` : null;
      const text = `${PROSE_POOL[e % PROSE_POOL.length]} (Excerpt #${e})`;
      const note = e % 4 === 0 ? `Synthesis note for excerpt #${e}` : null;
      const status = e % 30 === 0 ? 'dropped' : e % 12 === 0 ? 'promoted' : 'active';
      const created = baseCreated + Math.floor((e / profile.extracts) * yearMs);
      insertExtract.run(
        extId, 100_000 + e, topicId, parentExtId, text, note,
        blockIdx, blockUid, (e % 25) + 1, status, created,
      );
    }

    // 6. 20,000 Vocabulary Words + 100,000 Occurrences
    const insertVocab = db.prepare(
      `INSERT INTO vocab_words (
         id, lang, lemma, normalized, status, level, meaning, note, pos, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertOcc = db.prepare(
      `INSERT OR IGNORE INTO vocab_occurrences (word_id, topic_id, block_uid, sentence, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const langs = ['en', 'en', 'en', 'zh', 'ja', 'de'] as const;
    const posTags = ['n.', 'v.', 'adj.', 'adv.'] as const;
    const statuses = ['learning', 'learning', 'known', 'known', 'new', 'ignored'] as const;
    const vocabIds: string[] = new Array(profile.vocabWords);
    for (let v = 0; v < profile.vocabWords; v++) {
      const id = `voc_${v.toString(36).padStart(5, '0')}`;
      vocabIds[v] = id;
      const lang = langs[v % langs.length]!;
      const root = VOCAB_ROOTS[v % VOCAB_ROOTS.length]!;
      const lemma = v < VOCAB_ROOTS.length ? root : `${root}-${v}`;
      const status = statuses[v % statuses.length]!;
      const level = status === 'known' ? 5 : status === 'ignored' ? 0 : (v % 4) + 1;
      const created = baseCreated + v * 15_000;
      insertVocab.run(
        id, lang, lemma, lemma.toLowerCase(), status, level,
        `Core domain meaning #${v} (${DOMAINS[v % DOMAINS.length]})`,
        v % 5 === 0 ? 'Contextual nuance in scholarly reading' : '',
        posTags[v % posTags.length]!,
        created, created + (v % 100) * 1000,
      );
    }
    for (let o = 0; o < profile.vocabOccurrences; o++) {
      const wordId = vocabIds[o % profile.vocabWords]!;
      const isMega = o < Math.min(2000, profile.vocabOccurrences * 0.05);
      const docIdx = isMega ? 0 : 1 + (o % (docTopicIds.length - 1));
      const topicId = docTopicIds[docIdx]!;
      const blockUid = isMega
        ? `blk_mega_${o % profile.megaBookBlocks}`
        : `blk_${(docIdx - 1).toString(36)}_${o % profile.paragraphsPerTopic}`;
      const sentence = `The ${VOCAB_ROOTS[o % VOCAB_ROOTS.length]} dynamics govern recall stability in context #${o}.`;
      insertOcc.run(wordId, topicId, blockUid, sentence, baseCreated + o * 3_000);
    }

    // 7. 100,000 Spaced-Repetition Cards
    const insertCard = db.prepare(
      `INSERT INTO cards (
         id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
         kind, cloze_index, sync_key, front, back, context_breadcrumb,
         state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
         last_review_at, suspended, snoozed_until, vocab_word_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    );
    const cardKinds = ['cloze', 'cloze', 'cloze', 'qa', 'vocab', 'concept', 'occlusion'] as const;
    for (let c = 0; c < profile.cards; c++) {
      const cardId = `crd_${c}`;
      if (c < 10) sampleCardIds.push(cardId);
      const docIdx = c % docTopicIds.length;
      const kind = cardKinds[c % cardKinds.length]!;
      const isUnseen = c % 5 === 0;
      const isDue = !isUnseen && c % 3 === 0;
      const isLeech = !isUnseen && c % 37 === 0;
      const isSuspended = c % 100 === 99;
      const isSnoozed = !isSuspended && c % 100 === 98;

      const reps = isUnseen ? 0 : 1 + (c % 12);
      const lapses = isLeech ? 6 + (c % 5) : isUnseen ? 0 : c % 3;
      const stability = isUnseen ? null : Number((0.6 + ((c * 17) % 180) * 0.45).toFixed(2));
      const difficulty = isUnseen ? null : Number((3.2 + (c % 62) * 0.1).toFixed(2));
      const elapsedDays = isDue
        ? Math.max(1, (stability ?? 2) * (1.25 + (c % 5) * 0.35))
        : Math.max(0.1, (stability ?? 2) * 0.35);
      const lastReviewAt = isUnseen ? null : Math.round(now - elapsedDays * 86_400_000);
      const scheduledDays = isUnseen ? 0 : Math.max(1, Math.round((stability ?? 2) * 0.9));
      const dueAt = isUnseen
        ? now
        : isDue
          ? Math.round(now - ((c % 7) + 1) * 86_400_000)
          : Math.round(now + ((c % 60) + 1) * 86_400_000);
      const snoozedUntil = isSnoozed ? now + 3 * 86_400_000 : 0;
      const state = isUnseen ? 0 : scheduledDays >= 21 ? 2 : 1;
      const created = baseCreated + Math.floor((c / profile.cards) * (yearMs - 86_400_000));
      const extractId = c < profile.extracts && c % 2 === 0 ? `ext_${c}` : null;
      const noteId = c % 15 === 0 ? `nte_${(c % profile.notes).toString(36).padStart(4, '0')}` : null;
      const vocabWordId = kind === 'vocab' ? vocabIds[c % profile.vocabWords]! : null;
      const front =
        kind === 'cloze' || kind === 'vocab'
          ? `在 ${DOMAINS[c % DOMAINS.length]} 中，{{c1::核心不变量-${c}}} 如何决定稳定性衰减？`
          : `简述 ${DOMAINS[c % DOMAINS.length]} 场景 #${c} 中的记忆巩固机制与索引约束。`;
      const back = `核心不变量-${c} 通过降低检索熵并匹配目标保留率来稳定间隔增长。`;

      insertCard.run(
        cardId, 1000 + c, docTopicIds[docIdx]!, extractId, noteId,
        docNumericNoteIds[docIdx]!, docDeckIds[docIdx]!,
        kind, front, back, `${DOMAINS[c % DOMAINS.length]} ▸ Ch.${(c % 24) + 1}`,
        state, dueAt, stability, difficulty, reps, lapses, scheduledDays,
        lastReviewAt, isSuspended ? 1 : 0, snoozedUntil, vocabWordId, created,
      );
    }

    // 8. 500,000 Review Log Entries spanning 365 days
    const insertReview = db.prepare(
      `INSERT INTO review_log (
         id, card_id, numeric_card_id, rating, duration_ms,
         state_before, due_before, stability_before, difficulty_before,
         reps_before, lapses_before, learning_steps_before, scheduled_days_before,
         last_review_before, pre_rwkv_recall, reviewed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, NULL, ?)`,
    );
    const ratingPattern = [3, 3, 3, 4, 2, 3, 1, 3, 4, 3];
    for (let r = 0; r < profile.reviews; r++) {
      const c = r % profile.cards;
      const reviewedAt = Math.round(now - yearMs + (r / profile.reviews) * (yearMs - 60_000));
      const rating = ratingPattern[r % ratingPattern.length]!;
      const durationMs = 1100 + ((r * 97) % 8500);
      insertReview.run(
        r + 1, `crd_${c}`, 1000 + c, rating, durationMs,
        r % 3 === 0 ? 1 : 2, reviewedAt - 86_400_000,
        1 + (c % 45), 4 + (c % 5), Math.floor(r / profile.cards),
        Math.max(1, (r % 28) + 1), reviewedAt,
      );
    }

    // 9. Advance sequence counters & settings
    const setSeq = db.prepare('INSERT OR REPLACE INTO seq_counters (name, val) VALUES (?, ?)');
    setSeq.run('deck', deckSeq + 10);
    setSeq.run('card', 1000 + profile.cards + 10);
    setSeq.run('note_source', 100_000 + profile.extracts + 10);
    setSeq.run('review', profile.reviews + 100);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('initialized', '1');
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('scheduler_mode', 'fsrs-6');

    // 10. Rebuild FTS5 trigram indexes once & restore triggers
    for (const trig of savedTriggerSql) {
      db.exec(trig.sql);
    }
    try {
      db.exec("INSERT INTO search_topics(search_topics) VALUES('rebuild')");
      db.exec("INSERT INTO search_notes(search_notes) VALUES('rebuild')");
      db.exec("INSERT INTO search_cards(search_cards) VALUES('rebuild')");
    } catch {
      // ignore if FTS5 unavailable
    }

    db.exec('COMMIT');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('ANALYZE');
  } catch (err) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA synchronous = NORMAL');
    throw err;
  }

  return {
    profile: profile.label,
    seedMs: Number((performance.now() - t0).toFixed(1)),
    topics: topicIds.length,
    megaBookBlocks: profile.megaBookBlocks,
    cards: profile.cards,
    extracts: profile.extracts,
    reviews: profile.reviews,
    notes: profile.notes,
    vocabWords: profile.vocabWords,
    vocabOccurrences: profile.vocabOccurrences,
    megaBookId: MEGA_BOOK_ID,
    sampleTopicIds: docTopicIds.slice(0, 10),
    sampleCardIds,
  };
}
