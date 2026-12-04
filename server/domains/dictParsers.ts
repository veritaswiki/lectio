import { normalizePosShort } from '../../shared/posTagger.ts';
import type { VocabDictSense } from '../../shared/types.ts';
import { normalizeWord } from '../../shared/vocab.ts';
import { decodeHtmlEntities } from '../lib/common.ts';
import { buildSense, glossDedupKey, type ParsedDictResult } from './dictMerger.ts';

const MAX_WEB_TRANS = 4;

const LEADING_POS_RE =
  /^((?:v\.?t\.?\s*(?:&|\/|and)\s*v\.?i\.?|v\.?i\.?\s*(?:&|\/|and)\s*v\.?t\.?|v\.?\s*t\.?\s*&\s*i\.?|v\.?[ti]\.?|aux\.?\s*v\.?|modal(?:\s+v\.?)?|interj\.|abbr\.|prep\.|conj\.|pron\.|adj\.|adv\.|art\.|num\.|int\.|det\.|phr\.|pl\.|vt\.|vi\.|ad\.|v\.|n\.|a\.)(?:\s*\/\s*(?:vt\.|vi\.|v\.|n\.|adj\.|adv\.|prep\.|conj\.|pron\.))*)(?:\s+|(?=[\u4e00-\u9fff（(【<]))(.+)$/i;

const ICIBA_EXCHANGE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['word_third', '第三人称单数'],
  ['word_past', '过去式'],
  ['word_done', '过去分词'],
  ['word_ing', '现在分词'],
  ['word_pl', '复数'],
  ['word_er', '比较级'],
  ['word_est', '最高级'],
];

const MYMEMORY_ERROR_RE =
  /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID LANGUAGE|PLEASE SELECT|TOO MANY REQUESTS|NO QUERY SPECIFIED|QUOTA|IS AN INVALID/i;

const DICT_CN_NOT_FOUND_RE = /^(?:not defined|对不起|没有找到|未找到)/i;

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return asRecord(value[0]);
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeAudioUrl(raw: unknown): string | undefined {
  const trimmed = stringOrEmpty(raw);
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

function buildYoudaoAudioUrl(speech: unknown): string | undefined {
  const trimmed = stringOrEmpty(speech);
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    return normalizeAudioUrl(trimmed);
  }
  const compact = trimmed.replace(/\s+/g, '+');
  return `https://dict.youdao.com/dictvoice?audio=${compact}`;
}

function formatPhonetic(raw: unknown): string | undefined {
  const trimmed = decodeHtmlEntities(stringOrEmpty(raw))
    .replace(/^[\s/[\]()（）]+|[\s/[\]()（）]+$/g, '')
    .trim();
  if (!trimmed) return undefined;
  return `/${trimmed}/`;
}

function isHumanNameEntry(text: string): boolean {
  const trimmed = text.trim();
  return /^【名】/.test(trimmed) || /[（(]人名[）)]\s*$/.test(trimmed);
}

function extractLeadingPosAndBody(
  line: string,
  isPhrase: boolean,
): { pos: string; body: string } {
  const trimmed = line.trim();
  const match = LEADING_POS_RE.exec(trimmed);
  if (match) {
    const pos = normalizePosShort(match[1]);
    const body = match[2]!.trim();
    if (pos && body) {
      return { pos, body };
    }
  }
  return { pos: isPhrase ? 'phrase' : '', body: trimmed };
}

function extractStringsFromYoudaoNode(node: unknown): string[] {
  if (typeof node === 'string') {
    const trimmed = node.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(node)) {
    const out: string[] = [];
    for (const item of node) {
      out.push(...extractStringsFromYoudaoNode(item));
    }
    return out;
  }
  const rec = asRecord(node);
  if (!rec) return [];
  if (rec['#text'] !== undefined) {
    return extractStringsFromYoudaoNode(rec['#text']);
  }
  return [];
}

export function parseIcibaPayload(payload: unknown, query = ''): ParsedDictResult | null {
  const root = asRecord(payload);
  if (!root) return null;
  const message = asRecord(root.message);
  const base = asRecord(message?.baesInfo) ?? asRecord(root.baesInfo) ?? (root.symbols ? root : null);
  if (!base) return null;

  const headword = stringOrEmpty(base.word_name) || stringOrEmpty(query);
  const isPhrase = /\s+/.test(headword.trim());
  const symbol = firstRecord(base.symbols);

  const phoneticUk = formatPhonetic(symbol?.ph_en);
  const phoneticUs = formatPhonetic(symbol?.ph_am);
  const phoneticOther = formatPhonetic(symbol?.ph_other);
  const phonetic = phoneticUs ?? phoneticUk ?? phoneticOther;

  const audioUkUrl = normalizeAudioUrl(symbol?.ph_en_mp3 || symbol?.ph_en_mp3_bk);
  const audioUsUrl = normalizeAudioUrl(symbol?.ph_am_mp3 || symbol?.ph_am_mp3_bk);
  const audioTtsUrl = normalizeAudioUrl(symbol?.ph_tts_mp3 || symbol?.ph_tts_mp3_bk);
  const audioUrl = audioUsUrl ?? audioUkUrl ?? audioTtsUrl;

  const senses: VocabDictSense[] = [];
  const rawParts = Array.isArray(symbol?.parts) ? symbol.parts : [];
  for (const rawPart of rawParts) {
    const partObj = asRecord(rawPart);
    if (!partObj) continue;
    const rawPos = stringOrEmpty(partObj.part);
    const rawMeans = Array.isArray(partObj.means) ? partObj.means : [];
    const meanTexts: string[] = [];
    for (const meanItem of rawMeans) {
      if (typeof meanItem === 'string') {
        const trimmed = meanItem.trim();
        if (trimmed) meanTexts.push(trimmed);
      } else {
        const meanRec = asRecord(meanItem);
        const text = stringOrEmpty(meanRec?.word_mean ?? meanRec?.mean);
        if (text) meanTexts.push(text);
      }
    }
    const effectivePos = rawPos || (isPhrase ? 'phrase' : '');
    const sense = buildSense(effectivePos, meanTexts, '词霸');
    if (sense) senses.push(sense);
  }

  if (senses.length === 0) {
    const translated = stringOrEmpty(base.translate_result);
    if (translated) {
      const sense = buildSense(isPhrase ? 'phrase' : '', [translated], '词霸');
      if (sense) senses.push(sense);
    }
  }

  const inflections: Array<{ label: string; value: string }> = [];
  const exchange = asRecord(base.exchange);
  if (exchange) {
    for (const [key, label] of ICIBA_EXCHANGE_LABELS) {
      const rawVal = exchange[key];
      const vals = Array.isArray(rawVal)
        ? rawVal.map((entry) => stringOrEmpty(entry)).filter(Boolean)
        : typeof rawVal === 'string' && rawVal.trim()
          ? [rawVal.trim()]
          : [];
      if (vals.length > 0) {
        inflections.push({ label, value: Array.from(new Set(vals)).join(' / ') });
      }
    }
  }

  if (senses.length === 0 && !phonetic && !audioUrl && inflections.length === 0) {
    return null;
  }

  return {
    source: '词霸',
    ...(headword ? { headword } : {}),
    ...(phonetic ? { phonetic } : {}),
    ...(phoneticUk ? { phoneticUk } : {}),
    ...(phoneticUs ? { phoneticUs } : {}),
    ...(audioUrl ? { audioUrl } : {}),
    ...(audioUkUrl ? { audioUkUrl } : {}),
    ...(audioUsUrl ? { audioUsUrl } : {}),
    senses,
    ...(inflections.length > 0 ? { inflections } : {}),
  };
}

export function parseYoudaoPayload(payload: unknown, query = ''): ParsedDictResult | null {
  const root = asRecord(payload);
  if (!root) return null;

  const ec = asRecord(root.ec);
  const ecWord = firstRecord(ec?.word);
  const simple = asRecord(root.simple);
  const simpleWord = firstRecord(simple?.word);

  const ecReturnPhrase = asRecord(asRecord(ecWord?.['return-phrase'])?.l)?.i;
  const headword =
    extractStringsFromYoudaoNode(ecReturnPhrase)[0] ||
    stringOrEmpty(simpleWord?.['return-phrase']) ||
    stringOrEmpty(root.input) ||
    stringOrEmpty(query);
  const normalizedTarget = normalizeWord(query || headword);
  const isPhrase = /\s+/.test((headword || query).trim());

  const phoneticUk = formatPhonetic(ecWord?.ukphone || simpleWord?.ukphone);
  const phoneticUs = formatPhonetic(ecWord?.usphone || simpleWord?.usphone);
  const phoneticFallback = formatPhonetic(ecWord?.phone || simpleWord?.phone);
  const phonetic = phoneticUs ?? phoneticUk ?? phoneticFallback;

  const audioUkUrl = buildYoudaoAudioUrl(ecWord?.ukspeech || simpleWord?.ukspeech);
  const audioUsUrl = buildYoudaoAudioUrl(ecWord?.usspeech || simpleWord?.usspeech);
  const audioFallback = buildYoudaoAudioUrl(ecWord?.speech || simpleWord?.speech);
  const audioUrl = audioUsUrl ?? audioUkUrl ?? audioFallback;

  const inflections: Array<{ label: string; value: string }> = [];
  const rawWfs = Array.isArray(ecWord?.wfs) ? ecWord.wfs : [];
  for (const wfItem of rawWfs) {
    const wf = asRecord(asRecord(wfItem)?.wf) ?? asRecord(wfItem);
    const label = stringOrEmpty(wf?.name);
    const value = stringOrEmpty(wf?.value);
    if (label && value) {
      inflections.push({ label, value });
    }
  }

  const senses: VocabDictSense[] = [];
  const humanNameFallbackLines: string[] = [];

  const rawTrs = Array.isArray(ecWord?.trs) ? ecWord.trs : [];
  for (const rawTr of rawTrs) {
    const trRec = asRecord(rawTr);
    if (!trRec) continue;

    if (typeof trRec.tran === 'string' && trRec.tran.trim()) {
      const explicitPos = stringOrEmpty(trRec.pos);
      const line = explicitPos ? `${explicitPos} ${trRec.tran.trim()}` : trRec.tran.trim();
      if (isHumanNameEntry(line)) {
        humanNameFallbackLines.push(line);
        continue;
      }
      const parsed = extractLeadingPosAndBody(line, isPhrase);
      const sense = buildSense(parsed.pos, [parsed.body], '有道');
      if (sense) senses.push(sense);
      continue;
    }

    const innerList = Array.isArray(trRec.tr) ? trRec.tr : [];
    for (const innerItem of innerList) {
      const innerRec = asRecord(innerItem);
      const lRec = asRecord(innerRec?.l);
      const lines = extractStringsFromYoudaoNode(lRec?.i);
      for (const line of lines) {
        if (!line) continue;
        if (isHumanNameEntry(line)) {
          humanNameFallbackLines.push(line);
          continue;
        }
        const parsed = extractLeadingPosAndBody(line, isPhrase);
        const sense = buildSense(parsed.pos, [parsed.body], '有道');
        if (sense) senses.push(sense);
      }
    }
  }

  const webTransRoot = asRecord(root.web_trans);
  const webList = Array.isArray(webTransRoot?.['web-translation'])
    ? webTransRoot['web-translation']
    : [];
  let matchedWebEntry: Record<string, unknown> | null = null;
  for (const entry of webList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const keyNorm = normalizeWord(stringOrEmpty(rec.key));
    if (
      rec['@same'] === 'true' ||
      rec['@same'] === true ||
      (normalizedTarget && keyNorm === normalizedTarget)
    ) {
      matchedWebEntry = rec;
      break;
    }
  }

  if (matchedWebEntry) {
    const rawTrans = Array.isArray(matchedWebEntry.trans) ? matchedWebEntry.trans : [];
    const webValues: string[] = [];
    const seenWeb = new Set<string>();
    for (const transItem of rawTrans) {
      const val = stringOrEmpty(asRecord(transItem)?.value);
      if (!val || val.length > 64) continue;
      const key = glossDedupKey(val);
      if (seenWeb.has(key)) continue;
      seenWeb.add(key);
      webValues.push(val);
      if (webValues.length >= MAX_WEB_TRANS) break;
    }
    if (webValues.length > 0) {
      const webSense = buildSense(isPhrase ? 'phrase' : '', webValues, '网络');
      if (webSense) senses.push(webSense);
    }
  }

  if (senses.length === 0 && humanNameFallbackLines.length > 0) {
    const cleanedNames = humanNameFallbackLines
      .map((line) => line.replace(/^【名】\s*/, '').trim())
      .filter(Boolean);
    const fallbackSense = buildSense('n.', cleanedNames, '有道');
    if (fallbackSense) senses.push(fallbackSense);
  }

  if (senses.length === 0 && !phonetic && !audioUrl && inflections.length === 0) {
    return null;
  }

  return {
    source: '有道',
    ...(headword ? { headword } : {}),
    ...(phonetic ? { phonetic } : {}),
    ...(phoneticUk ? { phoneticUk } : {}),
    ...(phoneticUs ? { phoneticUs } : {}),
    ...(audioUrl ? { audioUrl } : {}),
    ...(audioUkUrl ? { audioUkUrl } : {}),
    ...(audioUsUrl ? { audioUsUrl } : {}),
    senses,
    ...(inflections.length > 0 ? { inflections } : {}),
  };
}

export function parseDictCnHtml(html: string, query = ''): ParsedDictResult | null {
  if (!html || typeof html !== 'string') return null;

  const headwordMatch = /<span[^>]*class=["'][^"']*\bk\b[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(html);
  const headword = decodeHtmlEntities(headwordMatch?.[1] ?? '').trim() || query.trim();

  const phoneticMatch = /<span[^>]*class=["'][^"']*\bp\b[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(html);
  const phonetic = formatPhonetic(phoneticMatch?.[1]);

  const defBlockMatch = /<div[^>]*id=["']e["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const rawBlock = defBlockMatch?.[1] ?? '';
  if (!rawBlock.trim()) return null;

  const lines = rawBlock
    .split(/<br\s*\/?>|\r?\n/i)
    .map((line) => decodeHtmlEntities(line.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !DICT_CN_NOT_FOUND_RE.test(line));

  const isPhrase = /\s+/.test(headword.trim());
  const senses: VocabDictSense[] = [];
  for (const line of lines) {
    const parsed = extractLeadingPosAndBody(line, isPhrase);
    const sense = buildSense(parsed.pos, [parsed.body], '海词');
    if (sense) senses.push(sense);
  }

  if (senses.length === 0) return null;

  return {
    source: '海词',
    ...(headword ? { headword } : {}),
    ...(phonetic ? { phonetic } : {}),
    senses,
  };
}

export function parseMyMemoryPayload(payload: unknown, query = ''): ParsedDictResult | null {
  const root = asRecord(payload);
  if (!root) return null;
  if (root.quotaFinished === true) return null;

  const statusVal = root.responseStatus;
  if (statusVal !== undefined && statusVal !== null && Number(statusVal) !== 200) {
    return null;
  }

  const normalizedQuery = normalizeWord(query);
  const isPhrase = /\s+/.test(query.trim());
  const rawCandidates: string[] = [];

  const responseData = asRecord(root.responseData);
  const primaryText = stringOrEmpty(responseData?.translatedText);
  if (primaryText) rawCandidates.push(primaryText);

  const matches = Array.isArray(root.matches) ? root.matches : [];
  for (const matchItem of matches) {
    const rec = asRecord(matchItem);
    if (!rec) continue;
    const score = Number(rec.match ?? 0);
    if (Number.isFinite(score) && score < 0.7) continue;
    const translation = stringOrEmpty(rec.translation);
    if (translation) rawCandidates.push(translation);
  }

  const accepted: string[] = [];
  const seen = new Set<string>();
  for (const candidate of rawCandidates) {
    const cleaned = decodeHtmlEntities(candidate).replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 80) continue;
    if (MYMEMORY_ERROR_RE.test(cleaned)) continue;
    if (normalizedQuery && normalizeWord(cleaned) === normalizedQuery) continue;
    if (!CJK_CHAR_RE.test(cleaned)) continue;
    const key = glossDedupKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    accepted.push(cleaned);
    if (accepted.length >= 4) break;
  }

  if (accepted.length === 0) return null;

  const sense = buildSense(isPhrase ? 'phrase' : '', accepted, '翻译');
  if (!sense) return null;

  return {
    source: '翻译',
    ...(query.trim() ? { headword: query.trim() } : {}),
    senses: [sense],
  };
}
