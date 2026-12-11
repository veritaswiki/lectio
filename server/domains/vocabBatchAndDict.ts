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
import { captureRowsByColumn, recordUndoAction, type RowRecord } from './safetyService.ts';

const VOCAB_IN_CHUNK_SIZE = 400;
const CJK_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;
const REGEX_BATCH_SIZE = 250;

type BatchMarkKnownItem = { lang: string; normalized: string; lemma: string };

const buildBatchRegex = (batch: readonly string[]): RegExp =>
  new RegExp(batch.map((v) => v.replace(REGEX_META_RE, '\\$&')).join('|'), 'g');

function normalizeSentenceText(text: string): string {
  return stripMarkdownForVocab(text).replace(/\s+/g, ' ').trim();
}

function hasSuffixPrefixOverlap(a: string, b: string): boolean {
  const max = Math.min(a.length, b.length) - 1;
  for (let len = 1; len <= max; len += 1) {
    if (a.endsWith(b.slice(0, len))) return true;
  }
  return false;
}

function countNonOverlapping(haystack: string, needle: string): number {
  if (!haystack || !needle || needle.length > haystack.length) return 0;
  let count = 0;
  for (let from = 0; from <= haystack.length - needle.length; ) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    count += 1;
    from = idx + needle.length;
  }
  return count;
}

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
    return levelIn === 5 ? { status: 'known', level: 5 } : { status: 'learning', level: levelIn };
  }
  if (statusIn === 'known') return { status: 'known', level: 5 };
  if (statusIn === 'learning') {
    const prev = existing?.status === 'learning' ? clampVocabLevel(existing.level, 'learning') : 1;
    return { status: 'learning', level: prev };
  }
  if (statusIn === 'new') return { status: 'new', level: 1 };
  if (existing) {
    const prevStatus: VocabStatus = isValidVocabStatus(existing.status) ? existing.status : 'new';
    return { status: prevStatus, level: clampVocabLevel(existing.level, prevStatus) };
  }
  return { status: 'new', level: 1 };
}

export function buildTopicTokenCounts(
  body: string,
  precomputedTokens?: readonly ReturnType<typeof tokenizeLearnableWords>[number][],
  bodyAlreadyClean = false,
): { tokenCounts: Map<string, number>; lowerBody: string } {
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
  return normalized.includes(' ') || CJK_SCRIPT_RE.test(normalized)
    ? countNonOverlapping(lowerBody, normalized)
    : 0;
}

function matchTermsByBatchedRegex(
  lowerBody: string,
  rows: ReadonlyArray<{ id: string; normalized: string }>,
  matchedIds: Set<string>,
): void {
  if (!lowerBody || rows.length === 0) return;
  const idByNorm = new Map<string, string[]>();
  const uniqueNorms: string[] = [];
  for (const row of rows) {
    const norm = String(row.normalized);
    if (!norm) continue;
    const list = idByNorm.get(norm);
    if (list) list.push(String(row.id));
    else {
      idByNorm.set(norm, [String(row.id)]);
      uniqueNorms.push(norm);
    }
  }
  if (uniqueNorms.length === 0) return;
  const addIds = (term: string) => {
    for (const id of idByNorm.get(term) ?? []) matchedIds.add(id);
  };
  uniqueNorms.sort((a, b) => b.length - a.length);
  for (let offset = 0; offset < uniqueNorms.length; offset += REGEX_BATCH_SIZE) {
    const batch = uniqueNorms.slice(offset, offset + REGEX_BATCH_SIZE);
    const re = buildBatchRegex(batch);
    const foundInBatch = new Set<string>();
    const foundTerms: string[] = [];
    for (let m = re.exec(lowerBody); m !== null; m = re.exec(lowerBody)) {
      if (foundInBatch.has(m[0])) continue;
      foundInBatch.add(m[0]);
      foundTerms.push(m[0]);
      addIds(m[0]);
      if (foundInBatch.size === batch.length) break;
    }
    if (foundTerms.length === 0 || foundInBatch.size === batch.length) continue;
    for (const u of batch) {
      if (foundInBatch.has(u)) continue;
      const inFound = foundTerms.some((f) => f.length > u.length && f.includes(u));
      if (inFound || (foundTerms.some((f) => hasSuffixPrefixOverlap(f, u)) && lowerBody.includes(u))) {
        addIds(u);
      }
    }
  }
}

export function countSubstringTermsInBody(lowerBody: string, terms: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (!lowerBody || terms.length === 0) return counts;
  const unique = Array.from(new Set(terms.filter(Boolean)));
  if (unique.length === 0) return counts;
  if (unique.length <= 16 || lowerBody.length <= 16_384) {
    for (const norm of unique) counts.set(norm, countNonOverlapping(lowerBody, norm));
    return counts;
  }
  unique.sort((a, b) => b.length - a.length);
  for (const norm of unique) counts.set(norm, 0);
  for (let offset = 0; offset < unique.length; offset += REGEX_BATCH_SIZE) {
    const batch = unique.slice(offset, offset + REGEX_BATCH_SIZE);
    const re = buildBatchRegex(batch);
    const foundSet = new Set<string>();
    for (let m = re.exec(lowerBody); m !== null; m = re.exec(lowerBody)) {
      foundSet.add(m[0]);
      counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
    }
    if (foundSet.size === 0) continue;
    const foundTerms = Array.from(foundSet);
    for (const u of batch) {
      if (foundTerms.some((f) => f !== u && (f.includes(u) || hasSuffixPrefixOverlap(f, u)))) {
        counts.set(u, countNonOverlapping(lowerBody, u));
      }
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

  const uniqueTokenSamples = new Map<string, string>();
  for (const token of tokens) {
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
    if (bodyLang && bodyLang !== tokenLang) addCandidate(bodyLang, norm);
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
      for (const row of rows) matched.add(String(row.id));
    }
  }

  const phraseRows = ctx.queryAll<{ id: string; normalized: string }>(
    `SELECT id, normalized FROM vocab_words WHERE instr(normalized, ' ') > 0`,
  );
  matchTermsByBatchedRegex(lowerBody, phraseRows, matched);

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
  const clean = normalizeSentenceText(provided || '');
  if (clean) return clean.slice(0, 400);
  if (topicId && wordId && normalized) {
    const occ = ctx.queryGet<Pick<VocabOccurrenceRow, 'sentence'>>(
      `SELECT sentence FROM vocab_occurrences
       WHERE word_id = ? AND topic_id = ? AND (? IS NULL OR block_uid = ?) AND sentence != ''
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      wordId,
      topicId,
      blockUid,
      blockUid,
    );
    const occClean = occ?.sentence ? normalizeSentenceText(String(occ.sentence)) : '';
    if (occClean && occClean.toLowerCase().includes(normalized)) return occClean;
  }
  if (topicId && blockUid && normalized) {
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
  if (topicId && normalized) {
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
  const cleanSentence = normalizeSentenceText(sentence);
  if (!cleanSentence && !normalized) return null;
  const rows = ctx.queryAll<Pick<BlockRow, 'uid' | 'text'>>(
    'SELECT uid, text FROM topic_blocks WHERE topic_id = ? ORDER BY ord',
    topicId,
  );
  if (cleanSentence) {
    for (const row of rows) {
      if (normalizeSentenceText(String(row.text)).includes(cleanSentence)) return String(row.uid);
    }
  }
  if (normalized) {
    for (const row of rows) {
      if (stripMarkdownForVocab(String(row.text)).toLowerCase().includes(normalized)) return String(row.uid);
    }
  }
  return null;
}

function prepareBatchMarkKnownItems(words: readonly unknown[], lang?: string): BatchMarkKnownItem[] {
  const deduped: BatchMarkKnownItem[] = [];
  const seen = new Set<string>();
  const explicitLang = lang ? String(lang).trim().slice(0, 8) : '';
  for (const raw of words) {
    if (deduped.length >= 2000) break;
    if (typeof raw !== 'string') continue;
    const normalized = normalizeWord(raw);
    if (!normalized || normalized.length > 120 || /^\d+$/.test(normalized)) continue;
    const itemLang = explicitLang || detectLanguage(raw).slice(0, 8);
    const key = `${itemLang}\0${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ lang: itemLang, normalized, lemma: raw.trim() || normalized });
  }
  return deduped;
}

export function executeBatchMarkKnown(
  ctx: StoreContext,
  input: { words: string[]; lang?: string },
): number {
  if (!input || !Array.isArray(input.words)) {
    throw new ValidationError('words 必须是字符串数组');
  }
  const deduped = prepareBatchMarkKnownItems(input.words, input.lang);
  const now = Date.now();
  const markedCount =
    deduped.length === 0
      ? 0
      : ctx.inTransaction(() => {
          const normsByLang = new Map<string, string[]>();
          for (const item of deduped) {
            const list = normsByLang.get(item.lang);
            if (list) list.push(item.normalized);
            else normsByLang.set(item.lang, [item.normalized]);
          }
          const existingByKey = new Map<string, Pick<VocabWordRow, 'id' | 'status'>>();
          for (const [lang, norms] of normsByLang.entries()) {
            for (let offset = 0; offset < norms.length; offset += VOCAB_IN_CHUNK_SIZE) {
              const chunk = norms.slice(offset, offset + VOCAB_IN_CHUNK_SIZE);
              const placeholders = chunk.map(() => '?').join(', ');
              const rows = ctx.queryAll<Pick<VocabWordRow, 'id' | 'status' | 'normalized'>>(
                `SELECT id, status, normalized FROM vocab_words WHERE lang = ? AND normalized IN (${placeholders})`,
                lang,
                ...chunk,
              );
              for (const row of rows) {
                existingByKey.set(`${lang}\0${row.normalized}`, { id: String(row.id), status: row.status });
              }
            }
          }

          const upgradeIds: string[] = [];
          const toInsert: BatchMarkKnownItem[] = [];
          for (const item of deduped) {
            const existing = existingByKey.get(`${item.lang}\0${item.normalized}`);
            if (!existing) toInsert.push(item);
            else if (existing.status === 'new') upgradeIds.push(existing.id);
          }

          const beforeRows: RowRecord[] =
            upgradeIds.length > 0 ? captureRowsByColumn(ctx, 'vocab_words', 'id', upgradeIds) : [];
          const touchedIds: string[] = [...upgradeIds];

          for (let offset = 0; offset < upgradeIds.length; offset += VOCAB_IN_CHUNK_SIZE) {
            const chunk = upgradeIds.slice(offset, offset + VOCAB_IN_CHUNK_SIZE);
            const placeholders = chunk.map(() => '?').join(', ');
            ctx.execRun(
              `UPDATE vocab_words SET status = 'known', level = 5, updated_at = ? WHERE id IN (${placeholders})`,
              now,
              ...chunk,
            );
          }

          for (const item of toInsert) {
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
          }

          if (touchedIds.length > 0) {
            const afterRows = captureRowsByColumn(ctx, 'vocab_words', 'id', touchedIds);
            recordUndoAction(ctx, {
              action_type: 'vocab_batch_known',
              label: `批量标记已掌握 (${touchedIds.length} 词)`,
              entity_type: 'vocab',
              entity_id: touchedIds[0] ?? null,
              before: { tables: beforeRows.length > 0 ? { vocab_words: beforeRows } : {} },
              after: { tables: afterRows.length > 0 ? { vocab_words: afterRows } : {} },
            });
          }
          return touchedIds.length;
        });

  ctx.scheduleVaultSync();
  return markedCount;
}
