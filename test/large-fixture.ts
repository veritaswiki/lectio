/**
 * 大数据压测 / 性能回归共用的造数夹具。
 *
 * 直接走 SQL 落库（不经过侧车）：100k 条复习记录如果逐条 submitReview，
 * 压测本身就要跑几个小时，测不出系统瓶颈。造出来的数据形状按任务书：
 * 主题平均 20 段、卡片 / 摘录 / 复习记录按阶梯铺开。
 */
import { performance } from 'node:perf_hooks';
import type { SymbioteStore } from '../server/store.ts';
import type { DocBlock } from '../shared/types.ts';
import { normalizeWikiTitle } from '../shared/wiki.ts';

export interface Tier {
  label: string;
  topics: number;
  cards: number;
  extracts: number;
  reviews: number;
  notes: number;
  paragraphs: number;
}

/** 阶梯：100 / 500 / 2000 / 5000 篇；卡片 1k / 10k / 50k；摘录 5k / 50k；复习 10k–100k */
export const TIERS: Tier[] = [
  { label: 'T1', topics: 100, cards: 1000, extracts: 5000, reviews: 10000, notes: 4, paragraphs: 20 },
  { label: 'T2', topics: 500, cards: 10000, extracts: 5000, reviews: 50000, notes: 20, paragraphs: 20 },
  { label: 'T3', topics: 2000, cards: 10000, extracts: 50000, reviews: 100000, notes: 80, paragraphs: 20 },
  { label: 'T4', topics: 5000, cards: 50000, extracts: 50000, reviews: 100000, notes: 200, paragraphs: 20 },
];

/** 确定性伪随机：同一档每次造出来的数据一致，数字可复现 */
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

const SENTENCE_POOL = [
  '记忆强度的衰减并不是线性的，稳定性决定遗忘曲线有多平，难度刻画这张卡本身的阻力。',
  '复习事件到来时，调度器需要把评分、用时与距上次复习的间隔一起编码进状态，才能给出下一次召回概率。',
  '间隔重复的价值在于把有限的复习预算压到最容易被遗忘的那部分材料上，而不是平均用力。',
  '当一张卡的召回概率跌破目标保留率，它就应该出现在今天的复习流里，顺序按风险从高到低。',
  '阅读侧与卡片侧是两套调度：前者用优先级和 A 因子决定读什么，后者用可提取性决定何时再问。',
  '同一条笔记下产生的卡片共享来源，其中一张的复习会通过状态更新影响同源的其它卡。',
  '真正的瓶颈往往不在模型推理，而在每次改动都重算全量派生数据这种结构性的浪费。',
  '段落身份必须锚定稳定 uid，位置只是投影；一旦按第几段硬锚，插入一段就会让摘录整体错位。',
  '把全库正文塞进一次快照，看起来省事，实际会让首屏加载随内容线性膨胀，直到不可用。',
  '倒排索引把「谁引用了我」从平方级扫描降成一次哈希查找，代价只是写入时多维护一张表。',
  '缓存的关键不是缓存本身，而是失效条件是否可证明；按复习日志最大 id 失效比按时间失效更可靠。',
  '增量写段落表只有在能证明哪些行没变时才有意义，否则只是把 DELETE+INSERT 换成逐行 UPDATE。',
];

function makeParagraph(rnd: () => number, topicIdx: number, pIdx: number): string {
  const n = 2 + Math.floor(rnd() * 2);
  const parts: string[] = [`第 ${topicIdx} 篇第 ${pIdx} 段：`];
  for (let i = 0; i < n; i++) {
    parts.push(SENTENCE_POOL[Math.floor(rnd() * SENTENCE_POOL.length)]);
  }
  return parts.join('');
}

export function topicTitle(i: number): string {
  return `主题-${i}-${['调度', '记忆', '索引', '快照', '摘录', '段落'][i % 6]}笔记`;
}

/** 按阶梯配置直接落库，返回造数耗时（不掺进被测操作） */
export function seedTier(store: SymbioteStore, tier: Tier): number {
  const db = store.db;
  const rnd = mulberry32(0x5eed ^ tier.topics);
  const now = Date.now();
  const baseCreated = now - 30 * 86_400_000;
  const t0 = performance.now();

  const topicIds: string[] = [];
  const deckIds: number[] = [];
  const blocksByTopic: DocBlock[][] = [];
  const numericNoteIds: number[] = [];

  const insertTopic = db.prepare(
    `INSERT INTO topics (
       id, numeric_deck_id, parent_id, title, body, source_kind, source_path,
       priority, a_factor, interval_days, due_at, read_at, read_offset, read_point_text,
       review_count, dwell_ms, pinned, status, created_at, updated_at, last_edited_at
     ) VALUES (?, ?, NULL, ?, ?, 'manual', NULL, ?, 1.8, 1.0, ?, NULL, 0, NULL, 0, 0, 0, 'open', ?, ?, ?)`,
  );
  const insertBlock = db.prepare(
    'INSERT INTO topic_blocks (uid, topic_id, ord, text, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const insertWikiLink = db.prepare(
    'INSERT OR IGNORE INTO wiki_links (src_type, src_id, target_norm, target_raw) VALUES (?, ?, ?, ?)',
  );

  db.exec('BEGIN');
  try {
    for (let i = 0; i < tier.topics; i++) {
      const id = `top_${i.toString(36).padStart(4, '0')}`;
      const deckId = 100 + i;
      const paragraphs: string[] = [];
      const blocks: DocBlock[] = [];
      for (let p = 0; p < tier.paragraphs; p++) {
        let text = makeParagraph(rnd, i, p);
        if (p === 2 && tier.topics >= 2) {
          const target = (i + 1) % tier.topics;
          text += `参见 [[${topicTitle(target)}]]。`;
        }
        paragraphs.push(text);
        blocks.push({ uid: `blk_${i.toString(36)}_${p}`, ord: p, text });
      }
      const body = paragraphs.join('\n\n');
      const created = baseCreated + i * 60_000;
      insertTopic.run(
        id,
        deckId,
        topicTitle(i),
        body,
        60 + (i % 35),
        created + 86_400_000,
        created,
        created,
        created,
      );
      for (const b of blocks) insertBlock.run(b.uid, id, b.ord, b.text, created);
      if (tier.topics >= 2) {
        const targetTitle = topicTitle((i + 1) % tier.topics);
        insertWikiLink.run('topic', id, normalizeWikiTitle(targetTitle), targetTitle);
      }
      topicIds.push(id);
      deckIds.push(deckId);
      blocksByTopic.push(blocks);
      numericNoteIds.push(1000 + i);
    }

    const insertNote = db.prepare(
      `INSERT INTO notes (id, numeric_id, topic_id, title, body, tags, revision_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const insertRevision = db.prepare(
      'INSERT INTO note_revisions (id, note_id, body_before, body_after, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (let n = 0; n < tier.notes; n++) {
      const noteId = `nte_${n.toString(36)}`;
      const topicIdx = Math.floor((n * tier.topics) / Math.max(1, tier.notes));
      const lines: string[] = [];
      for (let l = 0; l < 8; l++) lines.push(`${SENTENCE_POOL[(n + l) % SENTENCE_POOL.length]}`);
      lines.push(`相关：[[${topicTitle(topicIdx % tier.topics)}]]`);
      const body = lines.join('\n');
      const created = baseCreated + 90_000_000 + n * 60_000;
      insertNote.run(
        noteId,
        5000 + n,
        topicIds[topicIdx],
        `笔记-${n}-${['概念', '问答', '摘录'][n % 3]}`,
        body,
        'bench',
        created,
        created,
      );
      insertRevision.run(`rev_${n}`, noteId, '旧正文', body, 'bench', created);
      const linkedTitle = topicTitle(topicIdx % tier.topics);
      insertWikiLink.run('note', noteId, normalizeWikiTitle(linkedTitle), linkedTitle);
    }

    const insertExtract = db.prepare(
      `INSERT INTO extracts (
         id, numeric_source_id, topic_id, parent_extract_id, text, note_annotation,
         chars_offset, block_index, block_uid, ord, status, created_at
       ) VALUES (?, ?, ?, NULL, ?, NULL, 0, ?, ?, ?, 'active', ?)`,
    );
    for (let e = 0; e < tier.extracts; e++) {
      const ti = e % tier.topics;
      const blocks = blocksByTopic[ti];
      const b = blocks[e % blocks.length];
      const created = baseCreated + 200_000_000 + e * 1000;
      insertExtract.run(
        `ext_${e}`,
        10_000 + e,
        topicIds[ti],
        b.text.slice(0, 60),
        b.ord,
        b.uid,
        Math.floor(e / tier.topics) + 1,
        created,
      );
    }

    const insertCard = db.prepare(
      `INSERT INTO cards (
         id, numeric_id, topic_id, extract_id, note_id, numeric_note_id, numeric_deck_id,
         kind, cloze_index, sync_key, front, back, context_breadcrumb,
         state, due_at, stability, difficulty, reps, lapses, learning_steps, scheduled_days,
         last_review_at, suspended, created_at
       ) VALUES (?, ?, ?, NULL, NULL, ?, ?, 'cloze', 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, ?)`,
    );
    const cardIds: string[] = [];
    const numericCardIds: number[] = [];
    for (let c = 0; c < tier.cards; c++) {
      const ti = c % tier.topics;
      const reps = c % 5 === 0 ? 0 : 1 + (c % 3);
      const created = baseCreated + 300_000_000 + c * 20_000;
      const stability = 1 + (c % 30);
      const due = now + ((c % 14) - 7) * 86_400_000;
      const lastReview = reps > 0 ? created + 3_600_000 : null;
      insertCard.run(
        `crd_${c}`,
        101 + c,
        topicIds[ti],
        numericNoteIds[ti],
        deckIds[ti],
        `{{c1::关键词-${c}}} 属于哪一类调度？`,
        `答案-${c}`,
        `主题 ▸ 摘录`,
        reps > 0 ? 2 : 0,
        due,
        reps > 0 ? stability : null,
        reps > 0 ? 4 + (c % 4) : null,
        reps,
        reps > 0 ? Number((stability * 0.8).toFixed(2)) : 0,
        lastReview,
        created,
      );
      cardIds.push(`crd_${c}`);
      numericCardIds.push(101 + c);
    }

    const insertReview = db.prepare(
      `INSERT INTO review_log (
         id, card_id, numeric_card_id, rating, duration_ms,
         state_before, due_before, stability_before, difficulty_before,
         reps_before, lapses_before, learning_steps_before, scheduled_days_before,
         last_review_before, pre_rwkv_recall, reviewed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, NULL, ?)`,
    );
    for (let r = 0; r < tier.reviews; r++) {
      const c = r % tier.cards;
      const reviewedAt = now - 180 * 86_400_000 + Math.floor((r / tier.reviews) * 180 * 86_400_000);
      insertReview.run(
        r + 1,
        cardIds[c],
        numericCardIds[c],
        (r % 4) + 1,
        1500 + (r % 5000),
        1,
        reviewedAt - 86_400_000,
        1 + (c % 30),
        4 + (c % 4),
        Math.floor(r / tier.cards),
        Math.max(1, (r % 15) + 1),
        reviewedAt,
      );
    }

    // 序号计数器必须推到造数之后，否则后续 createCard 会撞 numeric_id UNIQUE
    const setSeq = db.prepare('INSERT OR REPLACE INTO seq_counters (name, val) VALUES (?, ?)');
    setSeq.run('deck', 100 + tier.topics);
    setSeq.run('card', 101 + tier.cards);
    setSeq.run('note_source', 10_000 + Math.max(tier.extracts, 5000));
    setSeq.run('review', tier.reviews + 100);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('initialized', '1');

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return performance.now() - t0;
}
