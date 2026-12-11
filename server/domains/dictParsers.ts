import { normalizePosShort } from '../../shared/posTagger.ts';
import type { VocabDictSense } from '../../shared/types.ts';
import { normalizeWord } from '../../shared/vocab.ts';
import { decodeHtmlEntities } from '../lib/common.ts';
import { buildSense, glossDedupKey, type ParsedDictResult } from './dictMerger.ts';

const MAX_WEB_TRANS = 4;
const MAX_NODE_DEPTH = 16;
const MAX_DICT_CN_HTML_LEN = 512_000;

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
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  return Array.isArray(value) && value.length > 0 ? asRecord(value[0]) : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeAudioUrl(raw: unknown): string | undefined {
  const trimmed = stringOrEmpty(raw);
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

function buildYoudaoAudioUrl(speech: unknown): string | undefined {
  const trimmed = stringOrEmpty(speech);
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    return normalizeAudioUrl(trimmed);
  }
  if (URL_SCHEME_RE.test(trimmed)) return undefined;
  return `https://dict.youdao.com/dictvoice?audio=${trimmed.replace(/\s+/g, '+')}`;
}

function formatPhonetic(raw: unknown): string | undefined {
  const trimmed = decodeHtmlEntities(stringOrEmpty(raw))
    .replace(/^[\s/[\]()（）]+|[\s/[\]()（）]+$/g, '')
    .trim();
  return trimmed ? `/${trimmed}/` : undefined;
}

function isHumanNameEntry(text: string): boolean {
  const trimmed = text.trim();
  return /^【名】/.test(trimmed) || /[（(]人名[）)]\s*$/.test(trimmed);
}

function extractLeadingPosAndBody(line: string, isPhrase: boolean): { pos: string; body: string } {
  const trimmed = line.trim();
  const match = LEADING_POS_RE.exec(trimmed);
  if (match) {
    const pos = normalizePosShort(match[1]);
    const body = match[2]!.trim();
    if (pos && body) return { pos, body };
  }
  return { pos: isPhrase ? 'phrase' : '', body: trimmed };
}

function pushLineSense(
  senses: VocabDictSense[],
  line: string,
  isPhrase: boolean,
  source: string,
  humanNameFallback?: string[],
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (humanNameFallback && isHumanNameEntry(trimmed)) {
    humanNameFallback.push(trimmed);
    return;
  }
  const parsed = extractLeadingPosAndBody(trimmed, isPhrase);
  const sense = buildSense(parsed.pos, [parsed.body], source);
  if (sense) senses.push(sense);
}

function extractStringsFromYoudaoNode(node: unknown, depth = 0): string[] {
  if (depth > MAX_NODE_DEPTH) return [];
  if (typeof node === 'string') {
    const trimmed = node.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(node)) {
    const out: string[] = [];
    for (const item of node) {
      out.push(...extractStringsFromYoudaoNode(item, depth + 1));
    }
    return out;
  }
  const rec = asRecord(node);
  return rec && rec['#text'] !== undefined ? extractStringsFromYoudaoNode(rec['#text'], depth + 1) : [];
}

function finalizeDictResult(fields: {
  source: string;
  headword?: string;
  phonetic?: string;
  phoneticUk?: string;
  phoneticUs?: string;
  audioUrl?: string;
  audioUkUrl?: string;
  audioUsUrl?: string;
  senses: VocabDictSense[];
  inflections?: Array<{ label: string; value: string }>;
}): ParsedDictResult | null {
  const { senses, inflections, phonetic, audioUrl } = fields;
  if (senses.length === 0 && !phonetic && !audioUrl && (!inflections || inflections.length === 0)) {
    return null;
  }
  return {
    source: fields.source,
    ...(fields.headword ? { headword: fields.headword } : {}),
    ...(phonetic ? { phonetic } : {}),
    ...(fields.phoneticUk ? { phoneticUk: fields.phoneticUk } : {}),
    ...(fields.phoneticUs ? { phoneticUs: fields.phoneticUs } : {}),
    ...(audioUrl ? { audioUrl } : {}),
    ...(fields.audioUkUrl ? { audioUkUrl: fields.audioUkUrl } : {}),
    ...(fields.audioUsUrl ? { audioUsUrl: fields.audioUsUrl } : {}),
    senses,
    ...(inflections && inflections.length > 0 ? { inflections } : {}),
  };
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
  const phonetic = phoneticUs ?? phoneticUk ?? formatPhonetic(symbol?.ph_other);

  const audioUkUrl = normalizeAudioUrl(symbol?.ph_en_mp3 || symbol?.ph_en_mp3_bk);
  const audioUsUrl = normalizeAudioUrl(symbol?.ph_am_mp3 || symbol?.ph_am_mp3_bk);
  const audioUrl = audioUsUrl ?? audioUkUrl ?? normalizeAudioUrl(symbol?.ph_tts_mp3 || symbol?.ph_tts_mp3_bk);

  const senses: VocabDictSense[] = [];
  for (const rawPart of Array.isArray(symbol?.parts) ? symbol.parts : []) {
    const partObj = asRecord(rawPart);
    if (!partObj) continue;
    const meanTexts: string[] = [];
    for (const meanItem of Array.isArray(partObj.means) ? partObj.means : []) {
      const text =
        typeof meanItem === 'string'
          ? meanItem.trim()
          : stringOrEmpty(asRecord(meanItem)?.word_mean ?? asRecord(meanItem)?.mean);
      if (text) meanTexts.push(text);
    }
    const sense = buildSense(stringOrEmpty(partObj.part) || (isPhrase ? 'phrase' : ''), meanTexts, '词霸');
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
        ? rawVal.map(stringOrEmpty).filter(Boolean)
        : typeof rawVal === 'string' && rawVal.trim()
          ? [rawVal.trim()]
          : [];
      if (vals.length > 0) {
        inflections.push({ label, value: Array.from(new Set(vals)).join(' / ') });
      }
    }
  }

  return finalizeDictResult({
    source: '词霸',
    headword,
    phonetic,
    phoneticUk,
    phoneticUs,
    audioUrl,
    audioUkUrl,
    audioUsUrl,
    senses,
    inflections,
  });
}

export function parseYoudaoPayload(payload: unknown, query = ''): ParsedDictResult | null {
  const root = asRecord(payload);
  if (!root) return null;

  const ecWord = firstRecord(asRecord(root.ec)?.word);
  const simpleWord = firstRecord(asRecord(root.simple)?.word);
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
  const phonetic = phoneticUs ?? phoneticUk ?? formatPhonetic(ecWord?.phone || simpleWord?.phone);

  const audioUkUrl = buildYoudaoAudioUrl(ecWord?.ukspeech || simpleWord?.ukspeech);
  const audioUsUrl = buildYoudaoAudioUrl(ecWord?.usspeech || simpleWord?.usspeech);
  const audioUrl = audioUsUrl ?? audioUkUrl ?? buildYoudaoAudioUrl(ecWord?.speech || simpleWord?.speech);

  const inflections: Array<{ label: string; value: string }> = [];
  for (const wfItem of Array.isArray(ecWord?.wfs) ? ecWord.wfs : []) {
    const wf = asRecord(asRecord(wfItem)?.wf) ?? asRecord(wfItem);
    const label = stringOrEmpty(wf?.name);
    const value = stringOrEmpty(wf?.value);
    if (label && value) inflections.push({ label, value });
  }

  const senses: VocabDictSense[] = [];
  const humanNameFallbackLines: string[] = [];

  for (const rawTr of Array.isArray(ecWord?.trs) ? ecWord.trs : []) {
    const trRec = asRecord(rawTr);
    if (!trRec) continue;
    if (typeof trRec.tran === 'string' && trRec.tran.trim()) {
      const explicitPos = stringOrEmpty(trRec.pos);
      const line = explicitPos ? `${explicitPos} ${trRec.tran.trim()}` : trRec.tran.trim();
      pushLineSense(senses, line, isPhrase, '有道', humanNameFallbackLines);
      continue;
    }
    for (const innerItem of Array.isArray(trRec.tr) ? trRec.tr : []) {
      const lRec = asRecord(asRecord(innerItem)?.l);
      for (const line of extractStringsFromYoudaoNode(lRec?.i)) {
        pushLineSense(senses, line, isPhrase, '有道', humanNameFallbackLines);
      }
    }
  }

  const webList = Array.isArray(asRecord(root.web_trans)?.['web-translation'])
    ? (asRecord(root.web_trans)!['web-translation'] as unknown[])
    : [];
  const matchedWebEntry = webList
    .map(asRecord)
    .find(
      (rec) =>
        rec !== null &&
        (rec['@same'] === 'true' ||
          rec['@same'] === true ||
          (normalizedTarget && normalizeWord(stringOrEmpty(rec.key)) === normalizedTarget)),
    );

  if (matchedWebEntry) {
    const webValues: string[] = [];
    const seenWeb = new Set<string>();
    for (const transItem of Array.isArray(matchedWebEntry.trans) ? matchedWebEntry.trans : []) {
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

  return finalizeDictResult({
    source: '有道',
    headword,
    phonetic,
    phoneticUk,
    phoneticUs,
    audioUrl,
    audioUkUrl,
    audioUsUrl,
    senses,
    inflections,
  });
}

export function parseDictCnHtml(html: string, query = ''): ParsedDictResult | null {
  if (!html || typeof html !== 'string') return null;
  const safeHtml = html.length > MAX_DICT_CN_HTML_LEN ? html.slice(0, MAX_DICT_CN_HTML_LEN) : html;

  const headwordMatch = /<span[^>]*class=["'][^"']*\bk\b[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(safeHtml);
  const headword = decodeHtmlEntities(headwordMatch?.[1] ?? '').trim() || query.trim();
  const phoneticMatch = /<span[^>]*class=["'][^"']*\bp\b[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(safeHtml);
  const phonetic = formatPhonetic(phoneticMatch?.[1]);

  const rawBlock = /<div[^>]*id=["']e["'][^>]*>([\s\S]*?)<\/div>/i.exec(safeHtml)?.[1] ?? '';
  if (!rawBlock.trim()) return null;

  const lines = rawBlock
    .split(/<br\s*\/?>|\r?\n/i)
    .map((line) => decodeHtmlEntities(line.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !DICT_CN_NOT_FOUND_RE.test(line));

  const isPhrase = /\s+/.test(headword.trim());
  const senses: VocabDictSense[] = [];
  for (const line of lines) {
    pushLineSense(senses, line, isPhrase, '海词');
  }
  if (senses.length === 0) return null;

  return finalizeDictResult({ source: '海词', headword, phonetic, senses });
}

export function parseMyMemoryPayload(payload: unknown, query = ''): ParsedDictResult | null {
  const root = asRecord(payload);
  if (!root || root.quotaFinished === true) return null;

  const statusVal = root.responseStatus;
  if (statusVal !== undefined && statusVal !== null && Number(statusVal) !== 200) return null;

  const normalizedQuery = normalizeWord(query);
  const isPhrase = /\s+/.test(query.trim());
  const rawCandidates: string[] = [];

  const primaryText = stringOrEmpty(asRecord(root.responseData)?.translatedText);
  if (primaryText) rawCandidates.push(primaryText);

  for (const matchItem of Array.isArray(root.matches) ? root.matches : []) {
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
    if (!cleaned || cleaned.length > 80 || MYMEMORY_ERROR_RE.test(cleaned)) continue;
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

  return finalizeDictResult({ source: '翻译', headword: query.trim(), senses: [sense] });
}
