import { DAY_MS } from '../../shared/constants.ts';
import { vocabLookupKeys } from '../../shared/lemmatizer.ts';
import { normalizePosShort } from '../../shared/posTagger.ts';
import type { VocabDictHint } from '../../shared/types.ts';
import { detectLanguage, normalizeWord } from '../../shared/vocab.ts';
import { lookupOfflineDict } from '../../shared/vocabDict.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import {
  mergeDictResults,
  resolvePrimaryPosFromSenses,
  type ParsedDictResult,
} from './dictMerger.ts';
import {
  parseDictCnHtml,
  parseIcibaPayload,
  parseMyMemoryPayload,
  parseYoudaoPayload,
} from './dictParsers.ts';

export { mergeDictResults, type ParsedDictResult } from './dictMerger.ts';
export {
  parseDictCnHtml,
  parseIcibaPayload,
  parseMyMemoryPayload,
  parseYoudaoPayload,
} from './dictParsers.ts';

export const DEFAULT_DICT_TIMEOUT_MS = 2800;
export const DEFAULT_DICT_CACHE_TTL_MS = 30 * DAY_MS;
export const DICT_LOOKUP_LRU_MAX = 512;
const DICT_MISS_LRU_TTL_MS = 5 * 60 * 1000;

interface DictMemLruEntry {
  hint: VocabDictHint | null;
  storedAt: number;
  ttlMs: number;
  epoch: number;
}

const dictMemLruByCtx = new WeakMap<StoreContext, Map<string, DictMemLruEntry>>();

function getDictMemLru(ctx: StoreContext): Map<string, DictMemLruEntry> {
  let map = dictMemLruByCtx.get(ctx);
  if (!map) {
    map = new Map<string, DictMemLruEntry>();
    dictMemLruByCtx.set(ctx, map);
  }
  return map;
}

function readDictMemLru(
  ctx: StoreContext,
  key: string,
  ttlMs: number,
): { hit: true; hint: VocabDictHint | null } | { hit: false } {
  const map = dictMemLruByCtx.get(ctx);
  if (!map) return { hit: false };
  const entry = map.get(key);
  if (!entry) return { hit: false };
  if (entry.epoch !== ctx.dictCacheEpoch) {
    map.delete(key);
    return { hit: false };
  }
  const effectiveTtl = entry.hint ? Math.min(entry.ttlMs, ttlMs > 0 ? ttlMs : entry.ttlMs) : entry.ttlMs;
  if (effectiveTtl > 0 && Date.now() - entry.storedAt > effectiveTtl) {
    map.delete(key);
    return { hit: false };
  }
  map.delete(key);
  map.set(key, entry);
  return { hit: true, hint: entry.hint ? { ...entry.hint, cached: true } : null };
}

function writeDictMemLru(
  ctx: StoreContext,
  key: string,
  hint: VocabDictHint | null,
  ttlMs: number,
): void {
  const map = getDictMemLru(ctx);
  if (map.has(key)) {
    map.delete(key);
  } else {
    while (map.size >= DICT_LOOKUP_LRU_MAX) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  map.set(key, {
    hint: hint ? { ...hint, cached: true } : null,
    storedAt: Date.now(),
    ttlMs: hint ? ttlMs : DICT_MISS_LRU_TTL_MS,
    epoch: ctx.dictCacheEpoch,
  });
}

export function getDictLookupLruSize(ctx: StoreContext): number {
  return dictMemLruByCtx.get(ctx)?.size ?? 0;
}

export function clearDictLookupLru(ctx: StoreContext): void {
  dictMemLruByCtx.get(ctx)?.clear();
}

const SINGLE_ENGLISH_WORD_RE = /^[a-z][a-z'-]*$/i;

export interface OnlineDictLookupOptions {
  lang?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  ttlMs?: number;
  skipCache?: boolean;
}

interface DictCacheRow {
  lang: string;
  normalized: string;
  payload_json: string;
  primary_pos: string;
  updated_at: number;
}

interface DictCachePosRow {
  normalized: string;
  primary_pos: string;
}

export function readCachedDictHint(
  ctx: StoreContext,
  rawOrNormalized: string,
  lang?: string,
  opts: { ttlMs?: number; allowExpired?: boolean } = {},
): VocabDictHint | null {
  const normalized = normalizeWord(rawOrNormalized);
  if (!normalized) return null;

  const targetLang = (lang || detectLanguage(rawOrNormalized)).slice(0, 8);
  let row = ctx.queryGet<DictCacheRow>(
    'SELECT lang, normalized, payload_json, primary_pos, updated_at FROM dict_cache WHERE lang = ? AND normalized = ?',
    targetLang,
    normalized,
  );
  if (!row && !lang) {
    row = ctx.queryGet<DictCacheRow>(
      'SELECT lang, normalized, payload_json, primary_pos, updated_at FROM dict_cache WHERE normalized = ? ORDER BY updated_at DESC LIMIT 1',
      normalized,
    );
  }
  if (!row) return null;

  const ttlMs = opts.ttlMs ?? DEFAULT_DICT_CACHE_TTL_MS;
  if (!opts.allowExpired && ttlMs > 0 && Date.now() - Number(row.updated_at || 0) > ttlMs) {
    return null;
  }

  try {
    const parsed = JSON.parse(String(row.payload_json)) as VocabDictHint;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.headword !== 'string') {
      return null;
    }
    return { ...parsed, cached: true };
  } catch {
    return null;
  }
}

function writeCachedDictHint(
  ctx: StoreContext,
  normalized: string,
  lang: string,
  hint: VocabDictHint,
): void {
  const primaryPos = resolvePrimaryPosFromSenses(hint.senses ?? [], hint.pos);
  const { cached: _ignoredCached, ...storable } = hint;
  try {
    ctx.execRun(
      `INSERT INTO dict_cache (lang, normalized, payload_json, primary_pos, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(lang, normalized) DO UPDATE SET
         payload_json = excluded.payload_json,
         primary_pos = excluded.primary_pos,
         updated_at = excluded.updated_at`,
      lang,
      normalized,
      JSON.stringify(storable),
      primaryPos,
      Date.now(),
    );
  } catch {
    // Cache write failure must not break online lookup
  }
}

export function listCachedPosForWords(
  ctx: StoreContext,
  words: ReadonlyArray<string>,
  lang = 'en',
): Record<string, string> {
  if (!words || words.length === 0) return {};

  const lookupKeys = new Set<string>();
  for (const raw of words) {
    const norm = normalizeWord(raw);
    if (!norm) continue;
    lookupKeys.add(norm);
    for (const candidate of vocabLookupKeys(norm)) {
      if (candidate) lookupKeys.add(candidate);
    }
  }
  if (lookupKeys.size === 0) return {};

  const targetLang = lang.slice(0, 8) || 'en';
  const keysList = Array.from(lookupKeys);
  const result: Record<string, string> = {};

  for (let offset = 0; offset < keysList.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = keysList.slice(offset, offset + SQL_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = ctx.queryAll<DictCachePosRow>(
      `SELECT normalized, primary_pos
       FROM dict_cache
       WHERE lang = ? AND primary_pos != '' AND normalized IN (${placeholders})`,
      targetLang,
      ...chunk,
    );
    for (const row of rows) {
      const normalizedKey = String(row.normalized || '');
      const primaryPos = normalizePosShort(row.primary_pos);
      if (normalizedKey && primaryPos) {
        result[normalizedKey] = primaryPos;
      }
    }
  }

  return result;
}

async function fetchTextWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, timeoutMs));
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
        'User-Agent': 'Lectio/1.0 (+https://lectio.wiki)',
      },
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<unknown> {
  const text = await fetchTextWithTimeout(fetchImpl, url, timeoutMs);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toMyMemorySourceLang(lang: string): string | null {
  const lower = lang.trim().toLowerCase();
  if (!lower || lower === 'zh' || lower === 'zh-cn' || lower === 'zh-tw') return null;
  const map: Record<string, string> = {
    en: 'en',
    fr: 'fr',
    de: 'de',
    es: 'es',
    ja: 'ja',
    ko: 'ko',
    ru: 'ru',
    it: 'it',
    pt: 'pt',
  };
  return map[lower] ?? (/^[a-z]{2,3}$/.test(lower) ? lower : null);
}

async function fetchIciba(
  fetchImpl: typeof fetch,
  query: string,
  timeoutMs: number,
): Promise<ParsedDictResult | null> {
  const url = `https://dict-mobile.iciba.com/interface/index.php?c=word&m=index&word=${encodeURIComponent(query)}`;
  const payload = await fetchJsonWithTimeout(fetchImpl, url, timeoutMs);
  return payload ? parseIcibaPayload(payload, query) : null;
}

async function fetchYoudao(
  fetchImpl: typeof fetch,
  query: string,
  timeoutMs: number,
): Promise<ParsedDictResult | null> {
  const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(query)}&dicts=%7B%22count%22%3A3%2C%22dicts%22%3A%5B%5B%22ec%22%2C%22web_trans%22%2C%22simple%22%5D%5D%7D`;
  const payload = await fetchJsonWithTimeout(fetchImpl, url, timeoutMs);
  return payload ? parseYoudaoPayload(payload, query) : null;
}

async function fetchDictCn(
  fetchImpl: typeof fetch,
  query: string,
  timeoutMs: number,
): Promise<ParsedDictResult | null> {
  const url = `https://apii.dict.cn/mini.php?q=${encodeURIComponent(query)}`;
  const html = await fetchTextWithTimeout(fetchImpl, url, timeoutMs);
  return html ? parseDictCnHtml(html, query) : null;
}

async function fetchMyMemory(
  fetchImpl: typeof fetch,
  query: string,
  sourceLang: string,
  timeoutMs: number,
): Promise<ParsedDictResult | null> {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(query)}&langpair=${sourceLang}|zh-CN`;
  const payload = await fetchJsonWithTimeout(fetchImpl, url, timeoutMs);
  return payload ? parseMyMemoryPayload(payload, query) : null;
}

function settledResult(
  settled: PromiseSettledResult<ParsedDictResult | null>,
): ParsedDictResult | null {
  return settled.status === 'fulfilled' ? settled.value : null;
}

function hasUsableSenses(result: ParsedDictResult | null): boolean {
  return Boolean(result && result.senses.some((sense) => sense.glosses.length > 0));
}

export async function lookupDictHintOnline(
  ctx: StoreContext,
  rawWord: string,
  opts: OnlineDictLookupOptions = {},
): Promise<VocabDictHint | null> {
  const normalized = normalizeWord(rawWord);
  if (!normalized) return null;

  const lang = (opts.lang || detectLanguage(rawWord)).slice(0, 8);
  const ttlMs = opts.ttlMs ?? DEFAULT_DICT_CACHE_TTL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DICT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const memKey = `${lang}:${normalized}`;

  if (!opts.skipCache) {
    const memHit = readDictMemLru(ctx, memKey, ttlMs);
    if (memHit.hit) return memHit.hint;
    const freshCached = readCachedDictHint(ctx, normalized, lang, { ttlMs });
    if (freshCached) {
      writeDictMemLru(ctx, memKey, freshCached, ttlMs);
      return freshCached;
    }
  }

  const runLookup = async (): Promise<VocabDictHint | null> => {
    const staleCached = readCachedDictHint(ctx, normalized, lang, { allowExpired: true });
    const offline = lookupOfflineDict(rawWord);

    if (typeof fetchImpl !== 'function') {
      if (staleCached) return { ...staleCached, cached: true };
      const offlineMerged = mergeDictResults([], { query: normalized, lang, offline });
      return offlineMerged ? { ...offlineMerged, cached: false } : null;
    }

    try {
      const [icibaSettled, youdaoSettled] = await Promise.allSettled([
        fetchIciba(fetchImpl, normalized, timeoutMs),
        fetchYoudao(fetchImpl, normalized, timeoutMs),
      ]);

      const icibaRes = settledResult(icibaSettled);
      const youdaoRes = settledResult(youdaoSettled);
      const primaryResults: Array<ParsedDictResult | null> = [icibaRes, youdaoRes];

      let dictCnRes: ParsedDictResult | null = null;
      let myMemoryRes: ParsedDictResult | null = null;

      if (!hasUsableSenses(icibaRes) && !hasUsableSenses(youdaoRes)) {
        const fallbackTasks: Array<Promise<ParsedDictResult | null>> = [];
        const isSingleEnWord = lang === 'en' && SINGLE_ENGLISH_WORD_RE.test(normalized);
        const myMemoryLang = toMyMemorySourceLang(lang);

        if (isSingleEnWord) {
          fallbackTasks.push(fetchDictCn(fetchImpl, normalized, timeoutMs));
        }
        if (myMemoryLang) {
          fallbackTasks.push(fetchMyMemory(fetchImpl, normalized, myMemoryLang, timeoutMs));
        }

        if (fallbackTasks.length > 0) {
          const fallbackSettled = await Promise.allSettled(fallbackTasks);
          let cursor = 0;
          if (isSingleEnWord) {
            dictCnRes = settledResult(fallbackSettled[cursor]!);
            cursor += 1;
          }
          if (myMemoryLang) {
            myMemoryRes = settledResult(fallbackSettled[cursor]!);
          }
        }
      }

      const onlineResults = [...primaryResults, dictCnRes, myMemoryRes];
      const anyOnlineSenses = onlineResults.some((result) => hasUsableSenses(result));

      if (!anyOnlineSenses) {
        if (staleCached) return { ...staleCached, cached: true };
        const offlineMerged = mergeDictResults([], { query: normalized, lang, offline });
        return offlineMerged ? { ...offlineMerged, cached: false } : null;
      }

      const merged = mergeDictResults(onlineResults, { query: normalized, lang, offline });
      if (merged && ((merged.senses && merged.senses.length > 0) || merged.glosses.length > 0)) {
        writeCachedDictHint(ctx, normalized, lang, merged);
        writeDictMemLru(ctx, memKey, merged, ttlMs);
        return { ...merged, cached: false };
      }

      if (staleCached) {
        writeDictMemLru(ctx, memKey, staleCached, DICT_MISS_LRU_TTL_MS);
        return { ...staleCached, cached: true };
      }
      const offlineMerged = mergeDictResults([], { query: normalized, lang, offline });
      const offlineRes = offlineMerged ? { ...offlineMerged, cached: false } : null;
      writeDictMemLru(ctx, memKey, offlineRes, DICT_MISS_LRU_TTL_MS);
      return offlineRes;
    } catch {
      if (staleCached) {
        writeDictMemLru(ctx, memKey, staleCached, DICT_MISS_LRU_TTL_MS);
        return { ...staleCached, cached: true };
      }
      const offlineMerged = mergeDictResults([], { query: normalized, lang, offline });
      const offlineRes = offlineMerged ? { ...offlineMerged, cached: false } : null;
      writeDictMemLru(ctx, memKey, offlineRes, DICT_MISS_LRU_TTL_MS);
      return offlineRes;
    }
  };

  if (opts.fetchImpl) {
    return runLookup();
  }
  return ctx.singleflight(
    `dict:${lang}:${normalized}:${opts.skipCache ? 'skip' : 'cache'}`,
    runLookup,
  );
}
