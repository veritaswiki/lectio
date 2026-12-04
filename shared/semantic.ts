/**
 * 纯本地混合语义检索引擎（零外部 API 依赖，支持中英混排）：
 * - 基于中文字符 2-gram + 英文词元 TF-IDF 余弦相似度
 * - 功能 1：重复/干扰卡片预警（detectDuplicateCards）
 * - 功能 2：隐性跨文档双链推荐（recommendConceptLinks）
 * - 功能 3：本地启发式原子蒸馏建议（draftDistillationSuggestions）
 */

import { lemmatizeEnglishWord } from './lemmatizer.ts';
import { clozeToPlain } from './parser.ts';

export interface DuplicateCardPair {
  card_a_id: string;
  card_b_id: string;
  card_a_num: number;
  card_b_num: number;
  card_a_preview: string;
  card_b_preview: string;
  similarity: number;
  shared_terms: string[];
}

export interface ConceptLinkSuggestion {
  source_id: string;
  source_title: string;
  source_kind: 'topic' | 'note';
  target_id: string;
  target_title: string;
  target_kind: 'topic' | 'note';
  similarity: number;
  shared_terms: string[];
}

export interface DistillationDraft {
  kind: 'cloze' | 'qa';
  front: string;
  back: string;
  rationale: string;
}

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'what', 'all', 'can', 'will', 'one',
  'about', 'which', 'when', 'there', 'their', 'they', 'been', 'into', 'more',
  'than', 'then', 'them', 'also', 'such', 'only', 'over', 'some', 'very',
]);

const ZH_STOP = new Set([
  '的是', '可以', '一个', '我们', '他们', '这个', '那个', '进行', '通过',
  '因为', '所以', '如果', '但是', '以及', '或者', '不是', '就是', '已经',
]);

export function tokenizeHybridText(text: string): string[] {
  const clean = clozeToPlain(text)
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, '$2 $1')
    .replace(/`[^`]+`/g, ' ')
    .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, ' ')
    .toLowerCase();

  const tokens: string[] = [];

  // English / Latin words (lemmatized)
  const enMatches = clean.match(/[a-z]{3,}/g) ?? [];
  for (const w of enMatches) {
    const lemma = lemmatizeEnglishWord(w);
    if (lemma.length >= 3 && !EN_STOPWORDS.has(lemma)) {
      tokens.push(lemma);
    }
  }

  // CJK bigrams (consistent regardless of sentence length)
  const zhRuns = clean.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of zhRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      const bi = run.slice(i, i + 2);
      if (!ZH_STOP.has(bi)) tokens.push(bi);
    }
  }

  return tokens;
}

interface SparseVec {
  weights: Map<string, number>;
  norm: number;
}

function buildTfIdfVectors(docs: Array<{ id: string; text: string }>): Map<string, SparseVec> {
  const docCount = Math.max(1, docs.length);
  const df = new Map<string, number>();
  const rawTfs = new Map<string, Map<string, number>>();

  for (const doc of docs) {
    const tokens = tokenizeHybridText(doc.text);
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    rawTfs.set(doc.id, tf);
    for (const tok of tf.keys()) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  const vectors = new Map<string, SparseVec>();
  for (const [id, tf] of rawTfs.entries()) {
    const weights = new Map<string, number>();
    let sumSq = 0;
    for (const [tok, count] of tf.entries()) {
      const docFreq = df.get(tok) ?? 1;
      const idf = Math.log(1 + (docCount + 2) / (docFreq + 0.5));
      const w = (1 + Math.log(count)) * idf;
      weights.set(tok, w);
      sumSq += w * w;
    }
    vectors.set(id, { weights, norm: Math.sqrt(sumSq) });
  }
  return vectors;
}

function cosineSimilarity(a: SparseVec, b: SparseVec): { score: number; shared: string[] } {
  if (a.norm === 0 || b.norm === 0) return { score: 0, shared: [] };
  const [small, large] = a.weights.size <= b.weights.size ? [a, b] : [b, a];
  let dot = 0;
  const contributions: Array<{ term: string; val: number }> = [];
  for (const [term, w1] of small.weights.entries()) {
    const w2 = large.weights.get(term);
    if (w2 !== undefined) {
      const prod = w1 * w2;
      dot += prod;
      contributions.push({ term, val: prod });
    }
  }
  if (dot <= 0) return { score: 0, shared: [] };
  contributions.sort((x, y) => y.val - x.val);
  return {
    score: dot / (a.norm * b.norm),
    shared: contributions.slice(0, 5).map((c) => c.term),
  };
}

export function detectDuplicateCards(
  cards: Array<{ id: string; numeric_id: number; front: string; back: string; kind: string; suspended?: number }>,
  opts?: { threshold?: number; limit?: number },
): DuplicateCardPair[] {
  const threshold = opts?.threshold ?? 0.48;
  const limit = opts?.limit ?? 24;
  const active = cards.filter((c) => !c.suspended && c.kind !== 'occlusion').slice(0, 600);
  if (active.length < 2) return [];

  const vectors = buildTfIdfVectors(
    active.map((c) => ({ id: c.id, text: `${c.front} ${c.back}` })),
  );

  // Inverted index to avoid O(N^2) empty comparisons
  const posting = new Map<string, number[]>();
  active.forEach((c, idx) => {
    const vec = vectors.get(c.id);
    if (!vec) return;
    // Index up to 64 terms so short flashcards retain all shared concepts
    const topTerms = Array.from(vec.weights.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 64);
    for (const [term] of topTerms) {
      const list = posting.get(term);
      if (list) {
        if (list.length < 48) list.push(idx);
      } else {
        posting.set(term, [idx]);
      }
    }
  });

  const candidatePairs = new Set<string>();
  const results: DuplicateCardPair[] = [];

  for (const list of posting.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const aIdx = list[i]!;
        const bIdx = list[j]!;
        const key = aIdx < bIdx ? `${aIdx}:${bIdx}` : `${bIdx}:${aIdx}`;
        if (candidatePairs.has(key)) continue;
        candidatePairs.add(key);

        const ca = active[aIdx]!;
        const cb = active[bIdx]!;
        const va = vectors.get(ca.id)!;
        const vb = vectors.get(cb.id)!;
        const { score, shared } = cosineSimilarity(va, vb);
        if (score >= threshold) {
          results.push({
            card_a_id: ca.id,
            card_b_id: cb.id,
            card_a_num: ca.numeric_id,
            card_b_num: cb.numeric_id,
            card_a_preview: ca.front.slice(0, 90),
            card_b_preview: cb.front.slice(0, 90),
            similarity: Number(score.toFixed(3)),
            shared_terms: shared,
          });
        }
      }
    }
  }

  results.sort((a, b) => b.similarity - a.similarity);
  return results.slice(0, limit);
}

export function recommendConceptLinks(
  docs: Array<{ id: string; title: string; body: string; kind: 'topic' | 'note'; existingLinks?: string[] }>,
  opts?: { sourceId?: string; threshold?: number; limit?: number },
): ConceptLinkSuggestion[] {
  const threshold = opts?.threshold ?? 0.24;
  const limit = opts?.limit ?? 15;
  const slice = docs.slice(0, 300);
  if (slice.length < 2) return [];

  const vectors = buildTfIdfVectors(
    slice.map((d) => ({ id: d.id, text: `${d.title} ${d.title} ${d.body.slice(0, 2000)}` })),
  );

  const suggestions: ConceptLinkSuggestion[] = [];
  const sources = opts?.sourceId
    ? slice.filter((d) => d.id === opts.sourceId)
    : slice.slice(0, 30);

  for (const src of sources) {
    const vSrc = vectors.get(src.id);
    if (!vSrc) continue;
    const linkedSet = new Set((src.existingLinks ?? []).map((s) => s.toLowerCase()));
    for (const tgt of slice) {
      if (tgt.id === src.id) continue;
      if (linkedSet.has(tgt.title.toLowerCase())) continue;
      const vTgt = vectors.get(tgt.id);
      if (!vTgt) continue;
      const { score, shared } = cosineSimilarity(vSrc, vTgt);
      if (score >= threshold) {
        suggestions.push({
          source_id: src.id,
          source_title: src.title,
          source_kind: src.kind,
          target_id: tgt.id,
          target_title: tgt.title,
          target_kind: tgt.kind,
          similarity: Number(score.toFixed(3)),
          shared_terms: shared,
        });
      }
    }
  }

  suggestions.sort((a, b) => b.similarity - a.similarity);
  // Deduplicate unordered pairs when global
  const seen = new Set<string>();
  const deduped: ConceptLinkSuggestion[] = [];
  for (const s of suggestions) {
    const pair = [s.source_id, s.target_id].sort().join('::');
    if (seen.has(pair)) continue;
    seen.add(pair);
    deduped.push(s);
    if (deduped.length >= limit) break;
  }
  return deduped;
}

/**
 * 纯本地启发式原子制卡草稿生成器（遵循最小信息原则，零网络依赖）：
 * 从一段文本中自动提炼定义式问答卡与关键术语挖空卡。
 */
export function draftDistillationSuggestions(rawText: string): DistillationDraft[] {
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (clean.length < 12) return [];

  const drafts: DistillationDraft[] = [];
  const sentences = clean
    .split(/(?<=[。！？.!?])\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  for (const sent of sentences.slice(0, 6)) {
    // Pattern 1: Definition "X 是 Y" / "X 指的是 Y" / "X is Y"
    const zhDef = /^([^，。：:]{2,18}?)(?:是指|指的是|定义为|本质上是|的核心是|是)(.{8,120})$/.exec(sent);
    if (zhDef) {
      const term = zhDef[1]!.trim();
      const def = zhDef[2]!.trim();
      drafts.push({
        kind: 'qa',
        front: `什么是「${term}」？`,
        back: def,
        rationale: '识别到核心概念定义句，已拆解为原子问答卡',
      });
      drafts.push({
        kind: 'cloze',
        front: `{{c1::${term}}}：${def}`,
        back: sent,
        rationale: '通过反向术语挖空强化概念检索线索',
      });
      continue;
    }

    const enDef = /^([A-Za-z][A-Za-z0-9\s-]{2,32}?)\s+(?:is defined as|refers to|means|is)\s+(.{10,140})$/i.exec(sent);
    if (enDef) {
      const term = enDef[1]!.trim();
      const def = enDef[2]!.trim();
      drafts.push({
        kind: 'qa',
        front: `Define: ${term}`,
        back: def,
        rationale: 'Detected definition structure; distilled into atomic Q&A',
      });
      continue;
    }

    // Pattern 2: Quoted or bold key term inside sentence
    const quoted = /[「『“"]([^」』”"]{2,20})[」』”"]/.exec(sent);
    if (quoted) {
      const term = quoted[1]!;
      drafts.push({
        kind: 'cloze',
        front: sent.replace(term, `{{c1::${term}}}`),
        back: term,
        rationale: '提取引号内的关键概念做最小信息挖空',
      });
    }
  }

  // Fallback: pick highest-information clause for cloze if no pattern matched
  if (drafts.length === 0 && sentences.length > 0) {
    const first = sentences[0]!;
    const pivot = first.match(/([A-Za-z][A-Za-z0-9_-]{3,}|[\u4e00-\u9fff]{3,6})/);
    if (pivot) {
      drafts.push({
        kind: 'cloze',
        front: first.replace(pivot[1]!, `{{c1::${pivot[1]!}}}`),
        back: pivot[1]!,
        rationale: '基于首句主干词生成基础挖空草稿',
      });
    }
  }

  return drafts.slice(0, 4);
}
