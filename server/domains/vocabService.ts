import { vocabLookupKeys } from '../../shared/lemmatizer.ts';
import { normalizePosShort } from '../../shared/posTagger.ts';
import type {
  Card, VocabLevel, VocabLookup, VocabPayload, VocabStatus, VocabWord,
} from '../../shared/types.ts';
import {
  buildClozeFront, computeCoverage, detectLanguage, findSentence, isStopword, normalizeWord,
  stripMarkdownForVocab, tokenizeLearnableWords, topCandidates,
} from '../../shared/vocab.ts';
import { lookupOfflineDict, stemEnglish } from '../../shared/vocabDict.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mapVocabWordRow, uid, type IdRow, type TopicBodyRow,
  type VocabOccurrenceRow, type VocabWordRow, type VocabWordWithStatsRow,
} from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { createCard, listCardsWithLiveRecall } from './cardsService.ts';
import {
  listCachedPosForWords,
  lookupDictHintOnline,
  readCachedDictHint,
  type OnlineDictLookupOptions,
} from './dictLookupService.ts';
import {
  captureRowsByColumn,
  captureSingleTableSnapshot,
  recordUndoAction,
  type TableSnapshot,
} from './safetyService.ts';
import {
  buildTopicTokenCounts, collectMatchingWordIdsForBody, countNormalizedInTopic,
  countSubstringTermsInBody, executeBatchMarkKnown, resolveBlockUid, resolveVocabSentence,
  syncStatusAndLevel,
} from './vocabBatchAndDict.ts';

const VOCAB_STATS_SELECT = `
  SELECT v.*,
         (SELECT COUNT(*) FROM vocab_occurrences o WHERE o.word_id = v.id) AS occurrence_count,
         (SELECT COUNT(*) FROM vocab_occurrences o WHERE o.word_id = v.id AND o.topic_id = ?) AS topic_count,
         (SELECT o.sentence FROM vocab_occurrences o
           WHERE o.word_id = v.id AND (? IS NULL OR o.topic_id = ?)
           ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS last_sentence,
         (SELECT COUNT(*) FROM cards c WHERE c.vocab_word_id = v.id) AS card_count
  FROM vocab_words v`;

const VOCAB_GLOBAL_SELECT = `
  SELECT v.*,
         COALESCE(oa.occurrence_count, 0) AS occurrence_count,
         0 AS topic_count,
         (SELECT o.sentence FROM vocab_occurrences o
           WHERE o.word_id = v.id
           ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS last_sentence,
         COALESCE(ca.card_count, 0) AS card_count
  FROM vocab_words v
  LEFT JOIN (
    SELECT word_id, COUNT(*) AS occurrence_count
    FROM vocab_occurrences
    GROUP BY word_id
  ) oa ON oa.word_id = v.id
  LEFT JOIN (
    SELECT vocab_word_id, COUNT(*) AS card_count
    FROM cards
    WHERE vocab_word_id IS NOT NULL
    GROUP BY vocab_word_id
  ) ca ON ca.vocab_word_id = v.id`;

const VOCAB_TOPIC_SCOPED_SELECT = `
  WITH target_ids(word_id) AS (
    SELECT DISTINCT word_id FROM vocab_occurrences WHERE topic_id = ?
    UNION
    SELECT value FROM json_each(?)
  )
  SELECT v.*,
         (SELECT COUNT(*) FROM vocab_occurrences o WHERE o.word_id = v.id) AS occurrence_count,
         (SELECT COUNT(*) FROM vocab_occurrences o WHERE o.word_id = v.id AND o.topic_id = ?) AS topic_count,
         (SELECT o.sentence FROM vocab_occurrences o
           WHERE o.word_id = v.id AND o.topic_id = ?
           ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS last_sentence,
         (SELECT COUNT(*) FROM cards c WHERE c.vocab_word_id = v.id) AS card_count
  FROM vocab_words v
  JOIN target_ids t ON t.word_id = v.id
  ORDER BY CASE v.status WHEN 'learning' THEN 0 WHEN 'new' THEN 1 WHEN 'known' THEN 2 ELSE 3 END,
           v.updated_at DESC`;

function getVocabWordById(
  ctx: StoreContext,
  id: string,
  topicId: string | null = null,
): VocabWord | null {
  const row = ctx.queryGet<VocabWordWithStatsRow>(
    `${VOCAB_STATS_SELECT} WHERE v.id = ?`,
    topicId, topicId, topicId, id,
  );
  return row ? mapVocabWordRow(row) : null;
}

export function listVocabWords(
  ctx: StoreContext,
  topicId: string | null = null,
  precomputedBody?: string,
  precomputedTokens?: readonly ReturnType<typeof tokenizeLearnableWords>[number][],
): VocabWord[] {
  if (!topicId) {
    const rows = ctx.queryAll<VocabWordWithStatsRow>(
      `${VOCAB_GLOBAL_SELECT}
       ORDER BY CASE v.status WHEN 'learning' THEN 0 WHEN 'new' THEN 1 WHEN 'known' THEN 2 ELSE 3 END,
                v.updated_at DESC`,
    );
    return rows.map(mapVocabWordRow);
  }

  const body =
    precomputedBody ??
    stripMarkdownForVocab(
      String(ctx.queryGet<TopicBodyRow>('SELECT body FROM topics WHERE id = ?', topicId)?.body ?? ''),
    );
  const matchedJson = JSON.stringify(
    collectMatchingWordIdsForBody(ctx, body, precomputedTokens, true),
  );

  const rows = ctx.queryAll<VocabWordWithStatsRow>(
    VOCAB_TOPIC_SCOPED_SELECT,
    topicId,
    matchedJson,
    topicId,
    topicId,
  );
  return rows.map(mapVocabWordRow);
}

export function listVocab(ctx: StoreContext, topicId: string | null = null): VocabPayload {
  if (!topicId) {
    const revision = ctx.cacheRevision();
    if (ctx.vocabGlobalCache && ctx.vocabGlobalCache.revision === revision) {
      return ctx.vocabGlobalCache.payload;
    }
    const words = listVocabWords(ctx, null);
    const posQueryWords = new Set<string>();
    for (const word of words) {
      if (!word.normalized) continue;
      posQueryWords.add(word.normalized);
      for (const stem of stemEnglish(word.normalized)) {
        posQueryWords.add(stem);
      }
    }
    const dictPosMap = listCachedPosForWords(ctx, Array.from(posQueryWords), 'en');
    const payload: VocabPayload = {
      words,
      candidates: [],
      stats: computeCoverage('', () => null, []),
      dict_pos_map: dictPosMap,
    };
    ctx.vocabGlobalCache = { revision, payload };
    return payload;
  }

  const revision = ctx.cacheRevision();
  const cachedTopic = ctx.getCachedVocabTopic(topicId, revision);
  if (cachedTopic) {
    return cachedTopic;
  }

  const bodyRow = ctx.queryGet<TopicBodyRow>('SELECT body FROM topics WHERE id = ?', topicId);
  const body = bodyRow ? stripMarkdownForVocab(String(bodyRow.body)) : '';
  const tokens = body ? tokenizeLearnableWords(body) : [];
  const words = listVocabWords(ctx, topicId, body, tokens);
  const statusMap = new Map(words.map((w) => [w.normalized, w.status]));
  const { tokenCounts, lowerBody } = buildTopicTokenCounts(body, tokens, true);

  const candidates = topCandidates(body, new Set(statusMap.keys()), 40, tokens).map((c) => ({
    ...c,
    dict_hint: readCachedDictHint(ctx, c.word) ?? lookupOfflineDict(c.word),
  }));

  const posQueryWords = new Set<string>();
  for (const tokenNorm of tokenCounts.keys()) {
    if (!/[a-z]/i.test(tokenNorm)) continue;
    posQueryWords.add(tokenNorm);
    for (const stem of stemEnglish(tokenNorm)) {
      posQueryWords.add(stem);
    }
  }
  for (const word of words) {
    if (!word.normalized) continue;
    posQueryWords.add(word.normalized);
    for (const stem of stemEnglish(word.normalized)) {
      posQueryWords.add(stem);
    }
  }
  const dictPosMap = listCachedPosForWords(ctx, Array.from(posQueryWords), 'en');

  const substringTerms: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const norm = words[i]!.normalized;
    if (
      norm &&
      !tokenCounts.has(norm) &&
      (norm.includes(' ') || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(norm))
    ) {
      substringTerms.push(norm);
    }
  }
  const subCounts = countSubstringTermsInBody(lowerBody, substringTerms);

  const payload: VocabPayload = {
    words: words.map((w) => {
      const direct = tokenCounts.get(w.normalized);
      const topicCount =
        direct !== undefined
          ? direct
          : subCounts.get(w.normalized) ?? countNormalizedInTopic(w.normalized, tokenCounts, '');
      return {
        ...w,
        topic_count: topicCount,
      };
    }),
    candidates,
    stats: computeCoverage(
      body,
      (normalized) => {
        const explicit = statusMap.get(normalized);
        if (explicit) return explicit;
        return isStopword(normalized) ? 'known' : null;
      },
      tokens,
    ),
    dict_pos_map: dictPosMap,
  };
  ctx.setCachedVocabTopic(topicId, revision, payload);
  return payload;
}

export function lookupVocab(
  ctx: StoreContext,
  rawWord: string,
  topicId: string | null = null,
  preferredBlockUid: string | null = null,
): VocabLookup {
  const normalized = normalizeWord(rawWord);
  const lookupKeys = vocabLookupKeys(normalized);
  const lemmaKey = lookupKeys[1] ?? normalized;
  const preferredLang = detectLanguage(rawWord).slice(0, 8);
  const row = ctx.queryGet<VocabWordWithStatsRow>(
    `${VOCAB_STATS_SELECT}
     WHERE v.normalized IN (?, ?)
     ORDER BY CASE WHEN v.normalized = ? THEN 0 ELSE 1 END,
              CASE v.lang WHEN ? THEN 0 WHEN 'en' THEN 1 ELSE 2 END,
              v.updated_at DESC
     LIMIT 1`,
    topicId, topicId, topicId, normalized, lemmaKey, normalized, preferredLang,
  );

  const found = row ? mapVocabWordRow(row) : null;
  const bodyRow = topicId
    ? ctx.queryGet<TopicBodyRow>('SELECT body FROM topics WHERE id = ?', topicId)
    : undefined;
  const body = bodyRow ? stripMarkdownForVocab(String(bodyRow.body)) : '';
  if (found) {
    const { tokenCounts, lowerBody } = buildTopicTokenCounts(body);
    found.topic_count = countNormalizedInTopic(normalized, tokenCounts, lowerBody);
  }

  let sentence: string | null = null;
  let blockUid: string | null = null;
  if (topicId && preferredBlockUid) {
    const blockRow = ctx.queryGet<{ text: string }>(
      'SELECT text FROM topic_blocks WHERE topic_id = ? AND uid = ?',
      topicId,
      preferredBlockUid,
    );
    if (blockRow) {
      const blockSentence = findSentence(stripMarkdownForVocab(String(blockRow.text)), normalized);
      if (blockSentence) {
        sentence = blockSentence;
        blockUid = preferredBlockUid;
      }
    }
  }
  if (!sentence && topicId) {
    const occ = ctx.queryGet<VocabOccurrenceRow>(
      `SELECT block_uid, sentence FROM vocab_occurrences
       WHERE word_id = ? AND topic_id = ? AND (? IS NULL OR block_uid = ?)
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      found?.id ?? '',
      topicId,
      preferredBlockUid,
      preferredBlockUid,
    );
    if (occ) {
      sentence = occ.sentence ? stripMarkdownForVocab(occ.sentence) : null;
      blockUid = occ.block_uid ?? null;
    }
  }
  if (!sentence && body) sentence = findSentence(body, normalized);
  if (!sentence && found?.last_sentence) sentence = stripMarkdownForVocab(found.last_sentence);
  if (!blockUid && preferredBlockUid) blockUid = preferredBlockUid;

  const display = found?.lemma || rawWord.trim();
  const cachedHint =
    readCachedDictHint(ctx, normalized, preferredLang) ??
    (found ? readCachedDictHint(ctx, found.normalized, found.lang) : null);
  const dictHint =
    cachedHint ?? lookupOfflineDict(rawWord) ?? (found ? lookupOfflineDict(found.lemma) : null);
  return {
    word: found,
    normalized,
    display,
    sentence,
    topic_id: topicId,
    block_uid: blockUid,
    dict_hint: dictHint,
  };
}

const VOCAB_LOOKUP_LRU_MAX = 512;

interface VocabLookupLruEntry {
  revision: string;
  dictEpoch: number;
  payload: VocabLookup;
}

const vocabLookupLruByCtx = new WeakMap<StoreContext, Map<string, VocabLookupLruEntry>>();

function readVocabLookupLru(ctx: StoreContext, key: string, revision: string): VocabLookup | null {
  const map = vocabLookupLruByCtx.get(ctx);
  if (!map) return null;
  const hit = map.get(key);
  if (!hit) return null;
  if (hit.revision !== revision || hit.dictEpoch !== ctx.dictCacheEpoch) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, hit);
  return hit.payload;
}

function writeVocabLookupLru(
  ctx: StoreContext,
  key: string,
  revision: string,
  payload: VocabLookup,
): void {
  let map = vocabLookupLruByCtx.get(ctx);
  if (!map) {
    map = new Map<string, VocabLookupLruEntry>();
    vocabLookupLruByCtx.set(ctx, map);
  }
  if (map.has(key)) {
    map.delete(key);
  } else {
    while (map.size >= VOCAB_LOOKUP_LRU_MAX) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  map.set(key, { revision, dictEpoch: ctx.dictCacheEpoch, payload });
}

export async function lookupVocabOnline(
  ctx: StoreContext,
  rawWord: string,
  topicId: string | null = null,
  preferredBlockUid: string | null = null,
  opts?: OnlineDictLookupOptions,
): Promise<VocabLookup> {
  const normalizedKey = normalizeWord(rawWord);
  const canUseLru = Boolean(normalizedKey) && !opts?.skipCache && !opts?.fetchImpl;
  const lruKey = `${normalizedKey}|${topicId ?? ''}|${preferredBlockUid ?? ''}|${opts?.lang ?? ''}`;
  const revBefore = canUseLru ? ctx.cacheRevision() : '';
  if (canUseLru) {
    const cached = readVocabLookupLru(ctx, lruKey, revBefore);
    if (cached) return cached;
  }

  const base = lookupVocab(ctx, rawWord, topicId, preferredBlockUid);
  if (!base.normalized) return base;

  const lang = (opts?.lang || base.word?.lang || detectLanguage(rawWord)).slice(0, 8);
  let dictHint = null;
  try {
    dictHint = await lookupDictHintOnline(ctx, rawWord, { ...opts, lang });
    if (
      !dictHint &&
      base.word?.lemma &&
      normalizeWord(base.word.lemma) !== base.normalized
    ) {
      dictHint = await lookupDictHintOnline(ctx, base.word.lemma, {
        ...opts,
        lang: (opts?.lang || base.word.lang || lang).slice(0, 8),
      });
    }
  } catch {
    dictHint = null;
  }
  const result: VocabLookup = {
    ...base,
    dict_hint: dictHint ?? base.dict_hint ?? null,
  };
  if (canUseLru) {
    writeVocabLookupLru(ctx, lruKey, ctx.cacheRevision(), result);
  }
  return result;
}

export function upsertVocab(
  ctx: StoreContext,
  input: {
    word: string;
    meaning?: string;
    note?: string;
    pos?: string;
    status?: VocabStatus;
    level?: VocabLevel;
    lang?: string;
    topic_id?: string | null;
    block_uid?: string | null;
    sentence?: string;
  },
): VocabWord {
  const normalized = normalizeWord(input.word);
  if (!normalized) throw new ValidationError('词不能为空');
  if (normalized.length > 120) throw new ValidationError('词条过长（上限 120 字符）');

  const lang = (input.lang || detectLanguage(input.word)).slice(0, 8);
  const now = Date.now();
  const topicId = input.topic_id ?? null;

  const { id, synced, resolvedPos } = ctx.inTransaction(() => {
    const existing = ctx.queryGet<VocabWordRow>(
      'SELECT * FROM vocab_words WHERE lang = ? AND normalized = ?',
      lang, normalized,
    );
    const beforeWordRows = existing ? captureRowsByColumn(ctx, 'vocab_words', 'id', [existing.id]) : [];
    const beforeOccRows = existing
      ? captureRowsByColumn(ctx, 'vocab_occurrences', 'word_id', [existing.id])
      : [];
    const next = syncStatusAndLevel(input.status, input.level, existing);
    const nextPos =
      input.pos !== undefined ? normalizePosShort(input.pos) : String(existing?.pos || '');

    let wordId: string;
    if (existing) {
      wordId = String(existing.id);
      ctx.execRun(
        'UPDATE vocab_words SET status = ?, level = ?, meaning = ?, note = ?, lemma = ?, pos = ?, updated_at = ? WHERE id = ?',
        next.status,
        next.level,
        input.meaning !== undefined ? String(input.meaning).trim() : existing.meaning,
        input.note !== undefined ? String(input.note).trim() : existing.note,
        String(input.word).trim() || existing.lemma,
        nextPos,
        now,
        wordId,
      );
    } else {
      wordId = uid('voc');
      ctx.execRun(
        `INSERT INTO vocab_words (id, lang, lemma, normalized, status, level, meaning, note, pos, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        wordId, lang, String(input.word).trim(), normalized,
        next.status, next.level,
        String(input.meaning || '').trim(), String(input.note || '').trim(), nextPos,
        now, now,
      );
    }

    if (topicId) {
      const sentence = resolveVocabSentence(ctx, topicId, input.block_uid ?? null, normalized, input.sentence, wordId);
      const blockUid = input.block_uid ?? resolveBlockUid(ctx, topicId, sentence, normalized);
      ctx.execRun(
        'INSERT OR IGNORE INTO vocab_occurrences (word_id, topic_id, block_uid, sentence, created_at) VALUES (?, ?, ?, ?, ?)',
        wordId, topicId, blockUid, sentence, now,
      );
    }

    const afterWordRows = captureRowsByColumn(ctx, 'vocab_words', 'id', [wordId]);
    const afterOccRows = captureRowsByColumn(ctx, 'vocab_occurrences', 'word_id', [wordId]);
    const beforeSnap: TableSnapshot = {
      tables: {
        ...(beforeWordRows.length > 0 ? { vocab_words: beforeWordRows } : {}),
        ...(beforeOccRows.length > 0 ? { vocab_occurrences: beforeOccRows } : {}),
      },
    };
    const afterSnap: TableSnapshot = {
      tables: {
        ...(afterWordRows.length > 0 ? { vocab_words: afterWordRows } : {}),
        ...(afterOccRows.length > 0 ? { vocab_occurrences: afterOccRows } : {}),
      },
    };
    const lemmaLabel = String(input.word).trim() || normalized;
    recordUndoAction(ctx, {
      action_type: 'vocab_upsert',
      label: `标记词汇状态「${lemmaLabel}」`,
      entity_type: 'vocab',
      entity_id: wordId,
      before: beforeSnap,
      after: afterSnap,
    });
    return { id: wordId, synced: next, resolvedPos: nextPos };
  });

  ctx.scheduleVaultSync();
  return (
    getVocabWordById(ctx, id, topicId) ?? {
      id, lang,
      lemma: String(input.word).trim(),
      normalized,
      status: synced.status,
      level: synced.level,
      meaning: String(input.meaning || '').trim(),
      note: String(input.note || '').trim(),
      pos: resolvedPos,
      created_at: now, updated_at: now,
      occurrence_count: 0, topic_count: 0, last_sentence: null, card_count: 0,
    }
  );
}

export function updateVocab(
  ctx: StoreContext,
  id: string,
  patch: Partial<{
    status: VocabStatus;
    level: VocabLevel;
    meaning: string;
    note: string;
    lemma: string;
    pos: string;
  }>,
): VocabWord {
  const existing = ctx.queryGet<VocabWordRow>('SELECT * FROM vocab_words WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Vocab word not found: ${id}`);

  const next = syncStatusAndLevel(patch.status, patch.level, existing);
  const nextPos = patch.pos !== undefined ? normalizePosShort(patch.pos) : String(existing.pos || '');
  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'vocab_words', [id]);
    ctx.execRun(
      'UPDATE vocab_words SET status = ?, level = ?, meaning = ?, note = ?, lemma = ?, pos = ?, updated_at = ? WHERE id = ?',
      next.status,
      next.level,
      patch.meaning !== undefined ? String(patch.meaning).trim() : existing.meaning,
      patch.note !== undefined ? String(patch.note).trim() : existing.note,
      patch.lemma !== undefined ? String(patch.lemma).trim() || existing.lemma : existing.lemma,
      nextPos,
      Date.now(),
      id,
    );
    const afterSnap = captureSingleTableSnapshot(ctx, 'vocab_words', [id]);
    recordUndoAction(ctx, {
      action_type: 'vocab_update',
      label: `标记词汇状态「${existing.lemma}」`,
      entity_type: 'vocab',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
  });

  ctx.scheduleVaultSync();
  const row = ctx.queryGet<VocabWordWithStatsRow>(
    `SELECT v.*,
            (SELECT COUNT(*) FROM vocab_occurrences o WHERE o.word_id = v.id) AS occurrence_count,
            0 AS topic_count,
            (SELECT o.sentence FROM vocab_occurrences o
              WHERE o.word_id = v.id ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS last_sentence,
            (SELECT COUNT(*) FROM cards c WHERE c.vocab_word_id = v.id) AS card_count
     FROM vocab_words v WHERE v.id = ?`,
    id,
  );
  return mapVocabWordRow(row!);
}

export function batchMarkVocabKnown(
  ctx: StoreContext,
  input: { words: string[]; topic_id?: string | null; lang?: string },
): { marked_count: number; payload: VocabPayload } {
  const markedCount = executeBatchMarkKnown(ctx, input);
  return {
    marked_count: markedCount,
    payload: listVocab(ctx, input?.topic_id ?? null),
  };
}

export async function createVocabCard(
  ctx: StoreContext,
  id: string,
  input: { topic_id?: string | null; block_uid?: string | null; sentence?: string; meaning?: string } = {},
): Promise<{ card: Card; word: VocabWord }> {
  const row = ctx.queryGet<VocabWordRow>('SELECT * FROM vocab_words WHERE id = ?', id);
  if (!row) throw new NotFoundError(`Vocab word not found: ${id}`);

  const latestOcc = ctx.queryGet<VocabOccurrenceRow>(
    'SELECT topic_id, block_uid, sentence FROM vocab_occurrences WHERE word_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    id,
  );

  const topicId = input.topic_id ?? latestOcc?.topic_id ?? null;
  const initialBlockUid = input.block_uid ?? latestOcc?.block_uid ?? null;
  const norm = String(row.normalized);
  const sentence =
    resolveVocabSentence(ctx, topicId, initialBlockUid, norm, input.sentence, id) ||
    (latestOcc?.sentence && latestOcc.sentence.toLowerCase().includes(norm) ? String(latestOcc.sentence) : '') ||
    '';
  const blockUid = initialBlockUid ?? (topicId ? resolveBlockUid(ctx, topicId, sentence, norm) : null);
  const display = String(row.lemma || row.normalized);
  const meaning = String(input.meaning ?? row.meaning ?? '').trim();
  const front = buildClozeFront(sentence, display);
  const back = meaning || display;

  const syncKey = `vocab:${id}:${topicId ?? 'global'}`;
  const existing = ctx.queryGet<IdRow>('SELECT id FROM cards WHERE sync_key = ?', syncKey);
  if (existing) {
    ctx.execRun(
      'UPDATE cards SET front = ?, back = ?, block_uid = COALESCE(?, block_uid), vocab_word_id = ? WHERE id = ?',
      front, back, blockUid, id, existing.id,
    );
    ctx.scheduleVaultSync();
    const cards = await listCardsWithLiveRecall(ctx, Date.now(), [String(existing.id)]);
    const word = getVocabWordById(ctx, id, topicId);
    if (!word) throw new NotFoundError('词条读取失败');
    return { card: cards[0]!, word };
  }

  const created = await createCard(ctx, {
    topic_id: topicId, kind: 'vocab', front, back,
    sync_key: syncKey, block_uid: blockUid, vocab_word_id: id,
  });

  if (row.status === 'new') {
    ctx.execRun(
      `UPDATE vocab_words SET status = 'learning', level = CASE WHEN level >= 1 AND level <= 4 THEN level ELSE 1 END, updated_at = ? WHERE id = ?`,
      Date.now(), id,
    );
  }
  if (meaning && meaning !== row.meaning) {
    ctx.execRun('UPDATE vocab_words SET meaning = ?, updated_at = ? WHERE id = ?', meaning, Date.now(), id);
  }
  ctx.scheduleVaultSync();

  const word = getVocabWordById(ctx, id, topicId);
  if (!word) throw new NotFoundError('词条读取失败');
  return { card: created.cards[0]!, word };
}
