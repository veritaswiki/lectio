import { DAY_MS } from '../../shared/constants.ts';
import { vocabLookupKeys } from '../../shared/lemmatizer.ts';
import { normalizePosShort } from '../../shared/posTagger.ts';
import type { VocabDictHint } from '../../shared/types.ts';
import { detectLanguage, normalizeWord } from '../../shared/vocab.ts';
import { lookupOfflineDict } from '../../shared/vocabDict.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import { mergeDictResults, resolvePrimaryPosFromSenses, type ParsedDictResult } from './dictMerger.ts';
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
const SINGLE_ENGLISH_WORD_RE = /^[a-z][a-z'-]*$/i;

interface DictMemLruEntry {
  hint: VocabDictHint | null;
  storedAt: number;
  ttlMs: number;
  epoch: number;
}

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

const dictMemLruByCtx = new WeakMap<StoreContext, Map<string, DictMemLruEntry>>();

function readDictMemLru(
  ctx: StoreContext,
  key: string,
  ttlMs: number,
): { hit: true; hint: VocabDictHint | null } | { hit: false } {
  const map = dictMemLruByCtx.get(ctx);
  const entry = map?.get(key);
  if (!map || !entry) return { hit: false };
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

function writeDictMemLru(ctx: StoreContext, key: string, hint: VocabDictHint | null, ttlMs: number): void {
  let map = dictMemLruByCtx.get(ctx);
  if (!map) {
    map = new Map<string, DictMemLruEntry>();
    dictMemLruByCtx.set(ctx, map);
  }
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
  if (!opts.allowExpired && ttlMs > 0 && Date.now() - Number(row.updated_at || 0) > ttlMs) return null;
  try {
    const parsed = JSON.parse(String(row.payload_json)) as VocabDictHint | null;
    return parsed && typeof parsed === 'object' && typeof parsed.headword === 'string'
      ? { ...parsed, cached: true }
      : null;
  } catch {
    return null;
  }
}

function writeCachedDictHint(ctx: StoreContext, normalized: string, lang: string, hint: VocabDictHint): void {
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
    return;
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
    const rows = ctx.queryAll<{ normalized: string; primary_pos: string }>(
      `SELECT normalized, primary_pos FROM dict_cache WHERE lang = ? AND primary_pos != '' AND normalized IN (${chunk.map(() => '?').join(', ')})`,
      targetLang,
      ...chunk,
    );
    for (const row of rows) {
      const normalizedKey = String(row.normalized || '');
      const primaryPos = normalizePosShort(row.primary_pos);
      if (normalizedKey && primaryPos) result[normalizedKey] = primaryPos;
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
  const safeTimeout = Number.isFinite(timeoutMs) ? Math.max(50, timeoutMs) : DEFAULT_DICT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
        'User-Agent': 'Lectio/1.0 (+https://lectio.wiki)',
      },
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonProvider(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  parser: (payload: unknown, query: string) => ParsedDictResult | null,
  query: string,
): Promise<ParsedDictResult | null> {
  const text = await fetchTextWithTimeout(fetchImpl, url, timeoutMs);
  if (!text) return null;
  try {
    return parser(JSON.parse(text) as unknown, query);
  } catch {
    return null;
  }
}

function toMyMemorySourceLang(lang: string): string | null {
  const lower = lang.trim().toLowerCase();
  if (!lower || lower === 'zh' || lower.startsWith('zh-')) return null;
  return /^[a-z]{2,3}$/.test(lower) ? lower : null;
}

const settledResult = (s: PromiseSettledResult<ParsedDictResult | null>): ParsedDictResult | null =>
  s.status === 'fulfilled' ? s.value : null;

const hasUsableSenses = (r: ParsedDictResult | null): boolean =>
  Boolean(r && r.senses.some((sense) => sense.glosses.length > 0));

function resolveFallbackHint(
  ctx: StoreContext,
  memKey: string,
  staleCached: VocabDictHint | null,
  normalized: string,
  lang: string,
  offline: ReturnType<typeof lookupOfflineDict>,
  cacheInLru: boolean,
): VocabDictHint | null {
  if (staleCached) {
    if (cacheInLru) writeDictMemLru(ctx, memKey, staleCached, DICT_MISS_LRU_TTL_MS);
    return { ...staleCached, cached: true };
  }
  const offlineMerged = mergeDictResults([], { query: normalized, lang, offline });
  const offlineRes = offlineMerged ? { ...offlineMerged, cached: false } : null;
  if (cacheInLru) writeDictMemLru(ctx, memKey, offlineRes, DICT_MISS_LRU_TTL_MS);
  return offlineRes;
}

export async function lookupDictHintOnline(
  ctx: StoreContext,
  rawWord: string,
  opts: OnlineDictLookupOptions = {},
): Promise<VocabDictHint | null> {
  const normalized = normalizeWord(rawWord);
  if (!normalized) return null;

  const lang = (opts.lang || detectLanguage(rawWord)).slice(0, 8);
  const ttlMs =
    typeof opts.ttlMs === 'number' && Number.isFinite(opts.ttlMs)
      ? opts.ttlMs
      : DEFAULT_DICT_CACHE_TTL_MS;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? opts.timeoutMs
      : DEFAULT_DICT_TIMEOUT_MS;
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
      return resolveFallbackHint(ctx, memKey, staleCached, normalized, lang, offline, false);
    }

    const encoded = encodeURIComponent(normalized);
    try {
      const [icibaSettled, youdaoSettled] = await Promise.allSettled([
        fetchJsonProvider(
          fetchImpl,
          `https://dict-mobile.iciba.com/interface/index.php?c=word&m=index&word=${encoded}`,
          timeoutMs,
          parseIcibaPayload,
          normalized,
        ),
        fetchJsonProvider(
          fetchImpl,
          `https://dict.youdao.com/jsonapi?q=${encoded}&dicts=%7B%22count%22%3A3%2C%22dicts%22%3A%5B%5B%22ec%22%2C%22web_trans%22%2C%22simple%22%5D%5D%7D`,
          timeoutMs,
          parseYoudaoPayload,
          normalized,
        ),
      ]);

      const icibaRes = settledResult(icibaSettled);
      const youdaoRes = settledResult(youdaoSettled);
      let dictCnRes: ParsedDictResult | null = null;
      let myMemoryRes: ParsedDictResult | null = null;

      if (!hasUsableSenses(icibaRes) && !hasUsableSenses(youdaoRes)) {
        const isSingleEnWord = lang === 'en' && SINGLE_ENGLISH_WORD_RE.test(normalized);
        const myMemoryLang = toMyMemorySourceLang(lang);
        const fallbackTasks: Array<Promise<ParsedDictResult | null>> = [];
        if (isSingleEnWord) {
          fallbackTasks.push(
            fetchTextWithTimeout(fetchImpl, `https://apii.dict.cn/mini.php?q=${encoded}`, timeoutMs).then(
              (html) => (html ? parseDictCnHtml(html, normalized) : null),
            ),
          );
        }
        if (myMemoryLang) {
          fallbackTasks.push(
            fetchJsonProvider(
              fetchImpl,
              `https://api.mymemory.translated.net/get?q=${encoded}&langpair=${myMemoryLang}|zh-CN`,
              timeoutMs,
              parseMyMemoryPayload,
              normalized,
            ),
          );
        }
        if (fallbackTasks.length > 0) {
          const fallbackSettled = await Promise.allSettled(fallbackTasks);
          let cursor = 0;
          if (isSingleEnWord) {
            dictCnRes = settledResult(fallbackSettled[cursor]!);
            cursor += 1;
          }
          if (myMemoryLang) myMemoryRes = settledResult(fallbackSettled[cursor]!);
        }
      }

      const onlineResults = [icibaRes, youdaoRes, dictCnRes, myMemoryRes];
      if (!onlineResults.some((result) => hasUsableSenses(result))) {
        return resolveFallbackHint(ctx, memKey, staleCached, normalized, lang, offline, false);
      }

      const merged = mergeDictResults(onlineResults, { query: normalized, lang, offline });
      if (merged && ((merged.senses && merged.senses.length > 0) || merged.glosses.length > 0)) {
        writeCachedDictHint(ctx, normalized, lang, merged);
        writeDictMemLru(ctx, memKey, merged, ttlMs);
        return { ...merged, cached: false };
      }

      return resolveFallbackHint(ctx, memKey, staleCached, normalized, lang, offline, true);
    } catch {
      return resolveFallbackHint(ctx, memKey, staleCached, normalized, lang, offline, true);
    }
  };

  if (opts.fetchImpl) return runLookup();
  return ctx.singleflight(`dict:${lang}:${normalized}:${opts.skipCache ? 'skip' : 'cache'}`, runLookup);
}
