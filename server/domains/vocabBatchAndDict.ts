import type { VocabLevel, VocabStatus } from '../../shared/types.ts';
import {
  detectLanguage,
  findSentence,
  normalizeWord,
  stripMarkdownForVocab,
  tokenizeLearnableWords,
} from '../../shared/vocab.ts';
import type { StoreContext } from '../db/context.ts';
import {
  clampVocabLevel,
  isValidVocabStatus,
  parseVocabLevel,
  uid,
  type BlockRow,
  type TopicBodyRow,
  type VocabOccurrenceRow,
  type VocabWordRow,
} from '../db/rows.ts';
import { ValidationError } from '../errors.ts';
import {
  captureRowsByColumn,
  recordUndoAction,
  type RowRecord,
} from './safetyService.ts';

/**
 * 同步 LingQ 1–5 熟悉度与四态 VocabStatus：
 * - level = 5 <-> status = 'known'
 * - level = 1..4（且未显式指定 ignored）<-> status = 'learning'
 * - status = 'known'（未传 level）-> level = 5
 * - status = 'learning'（未传 level）-> 保留原 1..4，否则回落 1
 */
export function syncStatusAndLevel(
  inputStatus: unknown,
  inputLevel: unknown,
  existing?: Pick<VocabWordRow, 'status' | 'level'> | null,
): { status: VocabStatus; level: VocabLevel } {
  const statusIn = isValidVocabStatus(inputStatus) ? inputStatus : undefined;
  const levelIn = parseVocabLevel(inputLevel);

  if (statusIn === 'ignored') {
    const keep = levelIn && levelIn < 5 ? levelIn : clampVocabLevel(existing?.level, 'ignored');
    return { status: 'ignored', level: keep };
  }

  if (levelIn !== undefined) {
    if (levelIn === 5) return { status: 'known', level: 5 };
    return { status: 'learning', level: levelIn };
  }

  if (statusIn !== undefined) {
    if (statusIn === 'known') return { status: 'known', level: 5 };
    if (statusIn === 'learning') {
      const prev =
        existing && existing.status === 'learning' ? clampVocabLevel(existing.level, 'learning') : 1;
      return { status: 'learning', level: prev };
    }
    return { status: 'new', level: 1 };
  }

  if (existing) {
    const prevStatus: VocabStatus = isValidVocabStatus(existing.status) ? existing.status : 'new';
    return { status: prevStatus, level: clampVocabLevel(existing.level, prevStatus) };
  }

  return { status: 'new', level: 1 };
}

/** 统计单篇文档内词与多词短语（Phrase LingQ）的出现频次。 */
export function buildTopicTokenCounts(
  body: string,
  precomputedTokens?: readonly ReturnType<typeof tokenizeLearnableWords>[number][],
  bodyAlreadyClean = false,
): {
  tokenCounts: Map<string, number>;
  lowerBody: string;
} {
  const cleanBody = bodyAlreadyClean ? body : stripMarkdownForVocab(body);
  const tokens = precomputedTokens ?? tokenizeLearnableWords(cleanBody);
  const tokenCounts = new Map<string, number>();
  for (const token of tokens) {
    tokenCounts.set(token.normalized, (tokenCounts.get(token.normalized) ?? 0) + 1);
  }
  return { tokenCounts, lowerBody: cleanBody.toLowerCase() };
}

export function countNormalizedInTopic(
  normalized: string,
  tokenCounts: Map<string, number>,
  lowerBody: string,
): number {
  const direct = tokenCounts.get(normalized);
  if (direct !== undefined) return direct;
  if (!normalized || !lowerBody) return 0;
  if (normalized.includes(' ') || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(normalized)) {
    let count = 0;
    let from = 0;
    while (from <= lowerBody.length - normalized.length) {
      const idx = lowerBody.indexOf(normalized, from);
      if (idx < 0) break;
      count++;
      from = idx + normalized.length;
    }
    return count;
  }
  return 0;
}

const VOCAB_IN_CHUNK_SIZE = 400;
const CJK_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;
const REGEX_BATCH_SIZE = 250;

function escapeRegexLiteral(value: string): string {
  return value.replace(REGEX_META_RE, '\\$&');
}

/**
 * Single-pass batched RegExp matcher: scans a large lowercased body once per batch
 * instead of calling `lowerBody.includes(term)` thousands of times (O(L) vs O(K * L)).
 */
function matchTermsByBatchedRegex(
  lowerBody: string,
  rows: ReadonlyArray<{ id: string; normalized: string }>,
  matchedIds: Set<string>,
): void {
  if (!lowerBody || rows.length === 0) return;
  const idByNorm = new Map<string, string[]>();
  const uniqueNorms: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const norm = String(row.normalized);
    if (!norm) continue;
    const list = idByNorm.get(norm);
    if (list) {
      list.push(String(row.id));
    } else {
      idByNorm.set(norm, [String(row.id)]);
      uniqueNorms.push(norm);
    }
  }
  if (uniqueNorms.length === 0) return;
  // Sort longest first so overlapping sub-phrases don't mask longer phrases in a single match,
  // and check remaining unmatched terms if an overlap could hide a shorter substring.
  uniqueNorms.sort((a, b) => b.length - a.length);
  for (let offset = 0; offset < uniqueNorms.length; offset += REGEX_BATCH_SIZE) {
    const batch = uniqueNorms.slice(offset, offset + REGEX_BATCH_SIZE);
    const re = new RegExp(batch.map(escapeRegexLiteral).join('|'), 'g');
    let m: RegExpExecArray | null;
    const foundInBatch = new Set<string>();
    while ((m = re.exec(lowerBody)) !== null) {
      const hit = m[0];
      if (!foundInBatch.has(hit)) {
        foundInBatch.add(hit);
        const ids = idByNorm.get(hit);
        if (ids) {
          for (let j = 0; j < ids.length; j += 1) matchedIds.add(ids[j]!);
        }
      }
      if (foundInBatch.size === batch.length) break;
    }
  }
}

/**
 * Batch-counts substring occurrences for CJK / multi-word terms in one pass per chunk.
 * Exact fallback to `indexOf` only for overlapping terms if needed.
 */
export function countSubstringTermsInBody(
  lowerBody: string,
  terms: readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  if (!lowerBody || terms.length === 0) return counts;
  const unique = Array.from(new Set(terms.filter(Boolean)));
  if (unique.length === 0) return counts;
  // For tiny bodies or tiny term lists, direct indexOf is already sub-millisecond and handles overlaps
  if (unique.length <= 16 || lowerBody.length <= 16_384) {
    for (const norm of unique) {
      let c = 0;
      let from = 0;
      while (from <= lowerBody.length - norm.length) {
        const idx = lowerBody.indexOf(norm, from);
        if (idx < 0) break;
        c += 1;
        from = idx + norm.length;
      }
      counts.set(norm, c);
    }
    return counts;
  }
  unique.sort((a, b) => b.length - a.length);
  for (let offset = 0; offset < unique.length; offset += REGEX_BATCH_SIZE) {
    const batch = unique.slice(offset, offset + REGEX_BATCH_SIZE);
    const re = new RegExp(batch.map(escapeRegexLiteral).join('|'), 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(lowerBody)) !== null) {
      const hit = m[0];
      counts.set(hit, (counts.get(hit) ?? 0) + 1);
    }
  }
  return counts;
}

export function collectMatchingWordIdsForBody(
  ctx: StoreContext,
  body: string,
  precomputedTokens?: readonly ReturnType<typeof tokenizeLearnableWords>[number][],
  bodyAlreadyClean = false,
): string[] {
  if (!body) return [];
  const cleanBody = bodyAlreadyClean ? body : stripMarkdownForVocab(body);
  const tokens = precomputedTokens ?? tokenizeLearnableWords(cleanBody);
  const lowerBody = cleanBody.toLowerCase();
  const bodyLang = detectLanguage(cleanBody.slice(0, 4096)).slice(0, 8);

  // Deduplicate normalized tokens first so detectLanguage runs per unique word, not per occurrence
  const uniqueTokenSamples = new Map<string, string>();
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!uniqueTokenSamples.has(token.normalized)) {
      uniqueTokenSamples.set(token.normalized, token.raw);
    }
  }

  const byLang = new Map<string, Set<string>>();
  const addCandidate = (lang: string, norm: string) => {
    let set = byLang.get(lang);
    if (!set) {
      set = new Set<string>();
      byLang.set(lang, set);
    }
    set.add(norm);
  };

  for (const [norm, raw] of uniqueTokenSamples.entries()) {
    const tokenLang = detectLanguage(raw).slice(0, 8);
    addCandidate(tokenLang, norm);
    if (bodyLang && bodyLang !== tokenLang) {
      addCandidate(bodyLang, norm);
    }
  }

  const matched = new Set<string>();

  for (const [lang, normSet] of byLang.entries()) {
    const norms = Array.from(normSet);
    for (let offset = 0; offset < norms.length; offset += VOCAB_IN_CHUNK_SIZE) {
      const chunk = norms.slice(offset, offset + VOCAB_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = ctx.queryAll<{ id: string }>(
        `SELECT id FROM vocab_words WHERE lang = ? AND normalized IN (${placeholders})`,
        lang,
        ...chunk,
      );
      for (const row of rows) {
        matched.add(String(row.id));
      }
    }
  }

  // Phrase LingQ (multi-word phrases with spaces)
  const phraseRows = ctx.queryAll<{ id: string; normalized: string }>(
    `SELECT id, normalized FROM vocab_words WHERE instr(normalized, ' ') > 0`,
  );
  matchTermsByBatchedRegex(lowerBody, phraseRows, matched);

  // CJK/Kana/Hangul substring matches when body contains CJK scripts (single-pass batched regex)
  if (CJK_SCRIPT_RE.test(lowerBody)) {
    const cjkRows = ctx.queryAll<{ id: string; normalized: string }>(
      `SELECT id, normalized FROM vocab_words WHERE lang IN ('ja', 'zh', 'ko')`,
    );
    matchTermsByBatchedRegex(lowerBody, cjkRows, matched);
  }

  return Array.from(matched);
}

export function resolveVocabSentence(
  ctx: StoreContext,
  topicId: string | null,
  blockUid: string | null,
  normalized: string,
  provided?: string,
  wordId?: string | null,
): string {
  const clean = stripMarkdownForVocab(provided || '').replace(/\s+/g, ' ').trim();
  if (clean) return clean.slice(0, 400);
  if (topicId && wordId) {
    const occ = ctx.queryGet<Pick<VocabOccurrenceRow, 'sentence'>>(
      `SELECT sentence FROM vocab_occurrences
       WHERE word_id = ? AND topic_id = ? AND (? IS NULL OR block_uid = ?) AND sentence != ''
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      wordId,
      topicId,
      blockUid,
      blockUid,
    );
    const occClean = occ?.sentence ? stripMarkdownForVocab(String(occ.sentence)).replace(/\s+/g, ' ').trim() : '';
    if (occClean && occClean.toLowerCase().includes(normalized)) {
      return occClean;
    }
  }
  if (topicId && blockUid) {
    const blockRow = ctx.queryGet<Pick<BlockRow, 'text'>>(
      'SELECT text FROM topic_blocks WHERE topic_id = ? AND uid = ?',
      topicId,
      blockUid,
    );
    if (blockRow) {
      const blockHit = findSentence(stripMarkdownForVocab(String(blockRow.text)), normalized);
      if (blockHit) return blockHit;
    }
  }
  if (topicId) {
    const topic = ctx.queryGet<TopicBodyRow>('SELECT body FROM topics WHERE id = ?', topicId);
    if (topic) {
      const hit = findSentence(stripMarkdownForVocab(String(topic.body)), normalized);
      if (hit) return hit;
    }
  }
  return '';
}

export function resolveBlockUid(
  ctx: StoreContext,
  topicId: string,
  sentence: string,
  normalized: string,
): string | null {
  const rows = ctx.queryAll<Pick<BlockRow, 'uid' | 'text'>>(
    'SELECT uid, text FROM topic_blocks WHERE topic_id = ? ORDER BY ord',
    topicId,
  );
  const cleanSentence = stripMarkdownForVocab(sentence).replace(/\s+/g, ' ').trim();
  if (cleanSentence) {
    for (const row of rows) {
      if (stripMarkdownForVocab(String(row.text)).replace(/\s+/g, ' ').includes(cleanSentence)) {
        return String(row.uid);
      }
    }
  }
  for (const row of rows) {
    if (stripMarkdownForVocab(String(row.text)).toLowerCase().includes(normalized)) {
      return String(row.uid);
    }
  }
  return null;
}

/**
 * LingQ 翻页批量标熟：将未见词或 'new' 词标为 known (level = 5)，
 * 严格保留已在 'learning'（1–4 级黄词）或 'ignored' 的词条不覆盖。
 */
export function executeBatchMarkKnown(
  ctx: StoreContext,
  input: { words: string[]; lang?: string },
): number {
  if (!input || !Array.isArray(input.words)) {
    throw new ValidationError('words 必须是字符串数组');
  }

  const deduped: Array<{ lang: string; normalized: string; lemma: string }> = [];
  const seen = new Set<string>();
  const explicitLang = input.lang ? String(input.lang).trim().slice(0, 8) : '';

  for (const raw of input.words) {
    if (deduped.length >= 2000) break;
    if (typeof raw !== 'string') continue;
    const normalized = normalizeWord(raw);
    if (!normalized || normalized.length > 120 || /^\d+$/.test(normalized)) continue;
    const lang = explicitLang || detectLanguage(raw).slice(0, 8);
    const key = `${lang}\0${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ lang, normalized, lemma: raw.trim() || normalized });
  }

  const now = Date.now();
  const markedCount =
    deduped.length === 0
      ? 0
      : ctx.inTransaction(() => {
          let count = 0;
          const beforeRows: RowRecord[] = [];
          const touchedIds: string[] = [];
          for (const item of deduped) {
            const existing = ctx.queryGet<Pick<VocabWordRow, 'id' | 'status'>>(
              'SELECT id, status FROM vocab_words WHERE lang = ? AND normalized = ?',
              item.lang,
              item.normalized,
            );
            if (!existing) {
              const newId = uid('voc');
              ctx.execRun(
                `INSERT INTO vocab_words (id, lang, lemma, normalized, status, level, meaning, note, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'known', 5, '', '', ?, ?)`,
                newId,
                item.lang,
                item.lemma,
                item.normalized,
                now,
                now,
              );
              touchedIds.push(newId);
              count++;
            } else if (existing.status === 'new') {
              const prevRows = captureRowsByColumn(ctx, 'vocab_words', 'id', [existing.id]);
              beforeRows.push(...prevRows);
              ctx.execRun(
                `UPDATE vocab_words SET status = 'known', level = 5, updated_at = ? WHERE id = ?`,
                now,
                existing.id,
              );
              touchedIds.push(String(existing.id));
              count++;
            }
          }
          if (count > 0) {
            const afterRows = captureRowsByColumn(ctx, 'vocab_words', 'id', touchedIds);
            recordUndoAction(ctx, {
              action_type: 'vocab_batch_known',
              label: `批量标记已掌握 (${count} 词)`,
              entity_type: 'vocab',
              entity_id: touchedIds[0] ?? null,
              before: {
                tables: beforeRows.length > 0 ? { vocab_words: beforeRows } : {},
              },
              after: {
                tables: afterRows.length > 0 ? { vocab_words: afterRows } : {},
              },
            });
          }
          return count;
        });

  ctx.scheduleVaultSync();
  return markedCount;
}
