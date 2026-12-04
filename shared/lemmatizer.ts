/**
 * 纯函数英文词形还原器（Morphological Lemmatizer）
 * 让 LingQ 语境习词与词汇高亮能将动词变位、名词复数、形容词比较级自动归并到同一词元。
 */

const IRREGULAR_MAP: Readonly<Record<string, string>> = {
  // Verbs
  am: 'be',
  is: 'be',
  are: 'be',
  was: 'be',
  were: 'be',
  been: 'be',
  being: 'be',
  has: 'have',
  had: 'have',
  having: 'have',
  does: 'do',
  did: 'do',
  done: 'do',
  doing: 'do',
  went: 'go',
  gone: 'go',
  goes: 'go',
  going: 'go',
  ran: 'run',
  running: 'run',
  runs: 'run',
  came: 'come',
  coming: 'come',
  saw: 'see',
  seen: 'see',
  took: 'take',
  taken: 'take',
  taking: 'take',
  made: 'make',
  making: 'make',
  gave: 'give',
  given: 'give',
  giving: 'give',
  found: 'find',
  thought: 'think',
  told: 'tell',
  became: 'become',
  left: 'leave',
  felt: 'feel',
  brought: 'bring',
  began: 'begin',
  begun: 'begin',
  beginning: 'begin',
  kept: 'keep',
  held: 'hold',
  wrote: 'write',
  written: 'write',
  writing: 'write',
  stood: 'stand',
  heard: 'hear',
  meant: 'mean',
  met: 'meet',
  paid: 'pay',
  sat: 'sit',
  sitting: 'sit',
  spoke: 'speak',
  spoken: 'speak',
  lay: 'lie',
  lain: 'lie',
  lying: 'lie',
  led: 'lead',
  grew: 'grow',
  grown: 'grow',
  lost: 'lose',
  losing: 'lose',
  fell: 'fall',
  fallen: 'fall',
  sent: 'send',
  built: 'build',
  understood: 'understand',
  drew: 'draw',
  drawn: 'draw',
  broke: 'break',
  broken: 'break',
  spent: 'spend',
  rose: 'rise',
  risen: 'rise',
  drove: 'drive',
  driven: 'drive',
  bought: 'buy',
  wore: 'wear',
  worn: 'wear',
  chose: 'choose',
  chosen: 'choose',
  taught: 'teach',
  caught: 'catch',
  knew: 'know',
  known: 'know',
  flew: 'fly',
  flown: 'fly',
  forgave: 'forgive',
  forgiven: 'forgive',
  forgot: 'forget',
  forgotten: 'forget',
  forgetting: 'forget',
  hidden: 'hide',
  hid: 'hide',
  shook: 'shake',
  shaken: 'shake',
  stole: 'steal',
  stolen: 'steal',
  swam: 'swim',
  swum: 'swim',
  swimming: 'swim',
  threw: 'throw',
  thrown: 'throw',
  woke: 'wake',
  woken: 'wake',
  won: 'win',
  winning: 'win',
  // Irregular plurals
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  mice: 'mouse',
  geese: 'goose',
  feet: 'foot',
  teeth: 'tooth',
  indices: 'index',
  matrices: 'matrix',
  vertices: 'vertex',
  criteria: 'criterion',
  phenomena: 'phenomenon',
  analyses: 'analysis',
  hypotheses: 'hypothesis',
  theses: 'thesis',
  crises: 'crisis',
  stimuli: 'stimulus',
  foci: 'focus',
  // Irregular comparatives
  better: 'good',
  best: 'good',
  worse: 'bad',
  worst: 'bad',
  further: 'far',
  furthest: 'far',
  farther: 'far',
  farthest: 'far',
};

const DOUBLED_CONSONANT_RE = /([bcdfghjklmnpqrstvwxz])\1$/;
const SHORT_VOWEL_E_STEMS = new Set([
  'mak', 'tak', 'giv', 'liv', 'mov', 'us', 'writ', 'rid', 'driv', 'shin',
  'smil', 'clos', 'chos', 'los', 'lov', 'hop', 'not', 'rat', 'dat', 'creat',
  'stat', 'relat', 'generat', 'integrat', 'operat', 'activat', 'calculat',
  'estimat', 'evaluat', 'isolat', 'locat', 'modulat', 'simulat', 'validat',
  'memoriz', 'optimiz', 'organiz', 'recogniz', 'summariz', 'synthesiz',
  'analyz', 'visualiz', 'stabiliz', 'normaliz', 'decod', 'encod', 'stor',
  'scor', 'explor', 'ignor', 'restor', 'compar', 'prepar', 'shar', 'declar',
  'chang', 'manag', 'arrang', 'encourag', 'emerg', 'converg', 'diverg',
  'produc', 'reduc', 'induc', 'introduc', 'deduc', 'balanc', 'advanc',
  'enhanc', 'experienc', 'influenc', 'referenc', 'sequenc', 'practic',
  'notic', 'forc', 'sourc', 'rehears', 'revers', 'consolidat', 'updat',
]);

function restoreSilentE(stem: string): string {
  if (SHORT_VOWEL_E_STEMS.has(stem)) return `${stem}e`;
  if (/(?:at|iz|is|iv|ur|uc|nc|rg|dg|bl|pl|tl|gl|cl|fl|dl)$/.test(stem) && stem.length >= 4) {
    return `${stem}e`;
  }
  return stem;
}

/**
 * 将单个英文单词规范化为词元（lemma）。
 * 短语（含空格）仅对各词做轻量规范化并保留原词序。
 */
export function lemmatizeEnglishWord(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!clean) return '';
  if (clean.length <= 2) return IRREGULAR_MAP[clean] ?? clean;

  const irregular = IRREGULAR_MAP[clean];
  if (irregular) return irregular;

  // -ies -> -y (studies -> study, memories -> memory)
  if (clean.length > 4 && clean.endsWith('ies')) {
    return `${clean.slice(0, -3)}y`;
  }

  // -ied -> -y (studied -> study, applied -> apply)
  if (clean.length > 4 && clean.endsWith('ied')) {
    return `${clean.slice(0, -3)}y`;
  }

  // -ves -> -f / -fe (leaves -> leaf, wolves -> wolf)
  if (clean.length > 4 && clean.endsWith('ves')) {
    const stem = clean.slice(0, -3);
    return stem.endsWith('i') || stem.endsWith('k') || stem.endsWith('w') ? `${stem}fe` : `${stem}f`;
  }

  // -ing
  if (clean.length > 5 && clean.endsWith('ing')) {
    let stem = clean.slice(0, -3);
    if (stem.endsWith('y')) return stem;
    if (DOUBLED_CONSONANT_RE.test(stem) && !/(?:ll|ss|zz|ff)$/.test(stem)) {
      stem = stem.slice(0, -1);
    } else {
      stem = restoreSilentE(stem);
    }
    return stem;
  }

  // -ed
  if (clean.length > 4 && clean.endsWith('ed')) {
    let stem = clean.slice(0, -2);
    if (DOUBLED_CONSONANT_RE.test(stem) && !/(?:ll|ss|zz|ff)$/.test(stem)) {
      stem = stem.slice(0, -1);
    } else {
      stem = restoreSilentE(stem);
    }
    return stem;
  }

  // -es (watches -> watch, boxes -> box, classes -> class)
  if (clean.length > 4 && clean.endsWith('es')) {
    const base = clean.slice(0, -2);
    if (/(?:ch|sh|x|z|ss|o)$/.test(base)) {
      return base;
    }
    // e.g. makes -> make, notes -> note
    return clean.slice(0, -1);
  }

  // trailing -s (avoid stripping -ss, -us, -is like focus, analysis, class)
  if (clean.length > 3 && clean.endsWith('s') && !/(?:ss|us|is|os)$/.test(clean)) {
    return clean.slice(0, -1);
  }

  return clean;
}

/**
 * 返回词条的所有候选查找键（原词 + 词元），用于精准匹配和形态归并。
 */
export function vocabLookupKeys(raw: string): string[] {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return [];
  if (trimmed.includes(' ')) {
    const words = trimmed.split(/\s+/).filter(Boolean);
    const lemmatizedPhrase = words.map((w) => lemmatizeEnglishWord(w) || w).join(' ');
    return lemmatizedPhrase !== trimmed ? [trimmed, lemmatizedPhrase] : [trimmed];
  }
  const lemma = lemmatizeEnglishWord(trimmed);
  return lemma && lemma !== trimmed ? [trimmed, lemma] : [trimmed];
}
