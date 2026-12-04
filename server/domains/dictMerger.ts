import { normalizePosShort, posShortToStyleGroup } from '../../shared/posTagger.ts';
import type { VocabDictGloss, VocabDictHint, VocabDictSense } from '../../shared/types.ts';
import { detectLanguage, normalizeWord } from '../../shared/vocab.ts';
import { decodeHtmlEntities } from '../lib/common.ts';

const MAX_GLOSSES_PER_SENSE = 10;
const MAX_FLAT_GLOSSES = 16;
const MAX_INFLECTIONS = 10;

export interface ParsedDictResult {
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
  morphNote?: string;
  lang?: string;
}

export function splitGlossText(raw: string): string[] {
  const cleaned = decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const chunks: string[] = [];
  let depth = 0;
  let start = 0;

  for (let idx = 0; idx < cleaned.length; idx += 1) {
    const ch = cleaned[idx]!;
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === '）' || ch === ']' || ch === '】') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && (ch === ';' || ch === '；')) {
      const slice = cleaned.slice(start, idx).trim();
      if (slice) chunks.push(slice);
      start = idx + 1;
    }
  }

  const tail = cleaned.slice(start).trim();
  if (tail) chunks.push(tail);

  return chunks.filter((item) => item.length > 0 && !/^[,，.。:：;；\-—]+$/.test(item));
}

export function glossDedupKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildSense(
  rawPos: string,
  glossTexts: ReadonlyArray<string>,
  source: string,
): VocabDictSense | null {
  const pos = rawPos ? normalizePosShort(rawPos) : '';
  const posGroup = pos ? posShortToStyleGroup(pos) : null;
  const seen = new Set<string>();
  const glosses: string[] = [];
  const items: VocabDictGloss[] = [];

  for (const rawGloss of glossTexts) {
    for (const part of splitGlossText(rawGloss)) {
      const key = glossDedupKey(part);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      glosses.push(part);
      items.push({ text: part, source });
      if (glosses.length >= MAX_GLOSSES_PER_SENSE) break;
    }
    if (glosses.length >= MAX_GLOSSES_PER_SENSE) break;
  }

  if (glosses.length === 0) return null;
  return { pos, posGroup, glosses, items };
}

function offlineHintToParsedResult(offline: VocabDictHint): ParsedDictResult {
  const senses: VocabDictSense[] = [];
  if (offline.glosses.length > 0) {
    const sense = buildSense(offline.pos ?? '', offline.glosses, '内置');
    if (sense) senses.push(sense);
  }
  return {
    source: '内置',
    headword: offline.headword,
    ...(offline.phonetic ? { phonetic: offline.phonetic } : {}),
    senses,
    ...(offline.morphNote ? { morphNote: offline.morphNote } : {}),
    lang: offline.lang,
  };
}

export function resolvePrimaryPosFromSenses(
  senses: ReadonlyArray<VocabDictSense>,
  fallbackPos?: string,
): string {
  const firstStyled = senses.find((sense) => sense.posGroup !== null && sense.pos);
  if (firstStyled) return firstStyled.pos;
  const firstNamed = senses.find((sense) => sense.pos);
  if (firstNamed) return firstNamed.pos;
  return normalizePosShort(fallbackPos);
}

export function mergeDictResults(
  results: ReadonlyArray<ParsedDictResult | null | undefined>,
  opts: { query?: string; lang?: string; offline?: VocabDictHint | null } = {},
): VocabDictHint | null {
  const items: ParsedDictResult[] = [];
  for (const result of results) {
    if (result) items.push(result);
  }
  if (opts.offline) {
    items.push(offlineHintToParsedResult(opts.offline));
  }
  if (items.length === 0) return null;

  const normalizedQuery = normalizeWord(opts.query ?? '');
  let headword = '';
  if (
    opts.offline?.headword &&
    normalizedQuery &&
    opts.offline.headword !== normalizedQuery &&
    opts.offline.morphNote?.includes('词形还原自')
  ) {
    headword = opts.offline.headword;
  } else {
    headword =
      items.find((item) => item.headword)?.headword ||
      opts.offline?.headword ||
      normalizedQuery;
  }
  if (!headword) return null;

  const lang = (
    opts.lang ||
    items.find((item) => item.lang)?.lang ||
    opts.offline?.lang ||
    detectLanguage(opts.query || headword)
  ).slice(0, 8);

  let phonetic: string | undefined;
  let phoneticUk: string | undefined;
  let phoneticUs: string | undefined;
  let audioUrl: string | undefined;
  let audioUkUrl: string | undefined;
  let audioUsUrl: string | undefined;
  let morphNote: string | undefined;

  const inflections: Array<{ label: string; value: string }> = [];
  const seenInflections = new Set<string>();
  const sourceSet = new Set<string>();

  const buckets = new Map<
    string,
    {
      pos: string;
      posGroup: VocabDictSense['posGroup'];
      glosses: string[];
      items: VocabDictGloss[];
      seen: Set<string>;
    }
  >();

  for (const item of items) {
    let contributed = false;

    if (!phoneticUk && item.phoneticUk) {
      phoneticUk = item.phoneticUk;
      contributed = true;
    }
    if (!phoneticUs && item.phoneticUs) {
      phoneticUs = item.phoneticUs;
      contributed = true;
    }
    if (!phonetic && item.phonetic) {
      phonetic = item.phonetic;
      contributed = true;
    }
    if (!audioUkUrl && item.audioUkUrl) {
      audioUkUrl = item.audioUkUrl;
      contributed = true;
    }
    if (!audioUsUrl && item.audioUsUrl) {
      audioUsUrl = item.audioUsUrl;
      contributed = true;
    }
    if (!audioUrl && item.audioUrl) {
      audioUrl = item.audioUrl;
      contributed = true;
    }
    if (!morphNote && item.morphNote) {
      morphNote = item.morphNote;
      contributed = true;
    }

    if (item.inflections) {
      for (const inf of item.inflections) {
        if (inflections.length >= MAX_INFLECTIONS) break;
        const label = inf.label.trim();
        const value = inf.value.trim();
        if (!label || !value) continue;
        const key = `${label.toLowerCase()}::${value.toLowerCase()}`;
        if (seenInflections.has(key)) continue;
        seenInflections.add(key);
        inflections.push({ label, value });
        contributed = true;
      }
    }

    for (const sense of item.senses) {
      const posKey = sense.pos ? normalizePosShort(sense.pos) : '';
      let bucket = buckets.get(posKey);
      if (!bucket) {
        bucket = {
          pos: posKey,
          posGroup: posKey ? posShortToStyleGroup(posKey) : null,
          glosses: [],
          items: [],
          seen: new Set<string>(),
        };
        buckets.set(posKey, bucket);
      }

      const senseItems: VocabDictGloss[] =
        sense.items && sense.items.length > 0
          ? sense.items
          : sense.glosses.map((text) => ({ text, source: item.source }));

      for (const glossItem of senseItems) {
        if (bucket.glosses.length >= MAX_GLOSSES_PER_SENSE) break;
        for (const chunk of splitGlossText(glossItem.text)) {
          if (bucket.glosses.length >= MAX_GLOSSES_PER_SENSE) break;
          const key = glossDedupKey(chunk);
          if (!key || bucket.seen.has(key)) continue;
          bucket.seen.add(key);
          bucket.glosses.push(chunk);
          const itemSource = glossItem.source || item.source;
          bucket.items.push({ text: chunk, source: itemSource });
          if (itemSource) sourceSet.add(itemSource);
          contributed = true;
        }
      }
    }

    if (contributed && item.source) {
      sourceSet.add(item.source);
    }
  }

  phonetic = phonetic ?? phoneticUs ?? phoneticUk;
  audioUrl = audioUrl ?? audioUsUrl ?? audioUkUrl;
  if (!morphNote && opts.offline?.morphNote) {
    morphNote = opts.offline.morphNote;
    sourceSet.add('内置');
  }

  const taggedSenses: VocabDictSense[] = [];
  const untaggedBucket = buckets.get('');
  const taggedGlossKeys = new Set<string>();

  for (const [key, bucket] of buckets.entries()) {
    if (key === '' || bucket.glosses.length === 0) continue;
    taggedSenses.push({
      pos: bucket.pos,
      posGroup: bucket.posGroup,
      glosses: bucket.glosses,
      items: bucket.items,
    });
    for (const gloss of bucket.glosses) {
      taggedGlossKeys.add(glossDedupKey(gloss));
    }
  }

  const senses: VocabDictSense[] = [...taggedSenses];
  if (untaggedBucket && untaggedBucket.glosses.length > 0) {
    const filteredGlosses: string[] = [];
    const filteredItems: VocabDictGloss[] = [];
    for (let idx = 0; idx < untaggedBucket.glosses.length; idx += 1) {
      const text = untaggedBucket.glosses[idx]!;
      const item = untaggedBucket.items[idx]!;
      if (taggedSenses.length > 0 && taggedGlossKeys.has(glossDedupKey(text))) {
        continue;
      }
      filteredGlosses.push(text);
      filteredItems.push(item);
    }
    if (filteredGlosses.length > 0) {
      senses.push({
        pos: '',
        posGroup: null,
        glosses: filteredGlosses,
        items: filteredItems,
      });
    }
  }

  const flatGlosses: string[] = [];
  const seenFlat = new Set<string>();
  for (const sense of senses) {
    for (const gloss of sense.glosses) {
      const key = glossDedupKey(gloss);
      if (!key || seenFlat.has(key)) continue;
      seenFlat.add(key);
      flatGlosses.push(gloss);
      if (flatGlosses.length >= MAX_FLAT_GLOSSES) break;
    }
    if (flatGlosses.length >= MAX_FLAT_GLOSSES) break;
  }

  const primaryPos = resolvePrimaryPosFromSenses(senses, opts.offline?.pos);

  if (senses.length === 0 && flatGlosses.length === 0 && !morphNote) {
    return null;
  }

  const sources = Array.from(sourceSet);
  return {
    headword,
    ...(phonetic ? { phonetic } : {}),
    ...(phoneticUk ? { phoneticUk } : {}),
    ...(phoneticUs ? { phoneticUs } : {}),
    ...(audioUrl ? { audioUrl } : {}),
    ...(audioUkUrl ? { audioUkUrl } : {}),
    ...(audioUsUrl ? { audioUsUrl } : {}),
    ...(primaryPos ? { pos: primaryPos } : {}),
    glosses: flatGlosses,
    ...(senses.length > 0 ? { senses } : {}),
    ...(inflections.length > 0 ? { inflections } : {}),
    ...(morphNote ? { morphNote } : {}),
    lang,
    ...(sources.length > 0 ? { sources } : {}),
  };
}
