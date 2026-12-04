import { vocabLookupKeys } from './lemmatizer.ts';
import type { PosStyleGroup, PosTag } from './types.ts';
import { lookupOfflineDictPos, stemEnglish } from './vocabDict.ts';

export const ALL_POS_TAGS: readonly PosTag[] = [
  'noun',
  'verb',
  'adj',
  'adv',
  'prep',
  'conj',
  'pron',
];

export interface PosMeta {
  tag: PosTag;
  short: string;
  zh: string;
  en: string;
  cssVar: string;
}

export const POS_META: Record<PosTag, PosMeta> = {
  noun: { tag: 'noun', short: 'n.', zh: '名词', en: 'Noun', cssVar: '--pos-noun' },
  verb: { tag: 'verb', short: 'v.', zh: '动词', en: 'Verb', cssVar: '--pos-verb' },
  adj: { tag: 'adj', short: 'adj.', zh: '形容词', en: 'Adjective', cssVar: '--pos-adj' },
  adv: { tag: 'adv', short: 'adv.', zh: '副词', en: 'Adverb', cssVar: '--pos-adv' },
  prep: { tag: 'prep', short: 'prep.', zh: '介词', en: 'Preposition', cssVar: '--pos-prep' },
  conj: { tag: 'conj', short: 'conj.', zh: '连词', en: 'Conjunction', cssVar: '--pos-conj' },
  pron: { tag: 'pron', short: 'pron.', zh: '代词', en: 'Pronoun', cssVar: '--pos-pron' },
};

export const ALL_POS_STYLE_GROUPS: readonly PosStyleGroup[] = [
  'noun',
  'verb',
  'verb_vt',
  'verb_vi',
  'adj',
  'adv',
  'prep',
  'conj',
  'pron',
];

export interface PosStyleMeta {
  group: PosStyleGroup;
  coreTag: PosTag;
  short: string;
  zh: string;
  en: string;
  cssVar: string;
  lineStyle: 'solid' | 'dashed';
}

export const POS_STYLE_META: Record<PosStyleGroup, PosStyleMeta> = {
  noun: { group: 'noun', coreTag: 'noun', short: 'n.', zh: '名词', en: 'Noun', cssVar: '--pos-noun', lineStyle: 'solid' },
  verb: { group: 'verb', coreTag: 'verb', short: 'v.', zh: '动词', en: 'Verb', cssVar: '--pos-verb', lineStyle: 'solid' },
  verb_vt: { group: 'verb_vt', coreTag: 'verb', short: 'vt.', zh: '及物动词', en: 'Transitive Verb', cssVar: '--pos-verb-vt', lineStyle: 'solid' },
  verb_vi: { group: 'verb_vi', coreTag: 'verb', short: 'vi.', zh: '不及物动词', en: 'Intransitive Verb', cssVar: '--pos-verb-vi', lineStyle: 'dashed' },
  adj: { group: 'adj', coreTag: 'adj', short: 'adj.', zh: '形容词', en: 'Adjective', cssVar: '--pos-adj', lineStyle: 'solid' },
  adv: { group: 'adv', coreTag: 'adv', short: 'adv.', zh: '副词', en: 'Adverb', cssVar: '--pos-adv', lineStyle: 'solid' },
  prep: { group: 'prep', coreTag: 'prep', short: 'prep.', zh: '介词', en: 'Preposition', cssVar: '--pos-prep', lineStyle: 'solid' },
  conj: { group: 'conj', coreTag: 'conj', short: 'conj.', zh: '连词', en: 'Conjunction', cssVar: '--pos-conj', lineStyle: 'solid' },
  pron: { group: 'pron', coreTag: 'pron', short: 'pron.', zh: '代词', en: 'Pronoun', cssVar: '--pos-pron', lineStyle: 'solid' },
};

function normalizeSinglePosToken(token: string): string {
  const clean = token.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return '';

  if (/^(?:v\.?t\.?|transitive(?:\s+verb)?)$/.test(clean)) return 'vt.';
  if (/^(?:v\.?i\.?|intransitive(?:\s+verb)?)$/.test(clean)) return 'vi.';
  if (/^(?:v\.?|verb|link\.?\s*v\.?|v\.?\s*link|linking\s+verb)$/.test(clean)) return 'v.';
  if (/^(?:n\.?|noun|pl\.?|n\.?\s*pl\.?)$/.test(clean)) return 'n.';
  if (/^(?:adj\.?|a\.?|adjective)$/.test(clean)) return 'adj.';
  if (/^(?:adv\.?|ad\.?|adverb)$/.test(clean)) return 'adv.';
  if (/^(?:prep\.?|preposition)$/.test(clean)) return 'prep.';
  if (/^(?:conj\.?|conjunction)$/.test(clean)) return 'conj.';
  if (/^(?:pron\.?|pronoun)$/.test(clean)) return 'pron.';
  if (/^(?:phrase|phr\.?|idiom|短语|词组|习语)$/.test(clean)) return 'phrase';
  if (/^(?:art\.?|article)$/.test(clean)) return 'art.';
  if (/^(?:num\.?|numeral)$/.test(clean)) return 'num.';
  if (/^(?:int\.?|interj\.?|interjection|excl\.?)$/.test(clean)) return 'int.';
  if (/^(?:abbr\.?|abbrev\.?|abbreviation)$/.test(clean)) return 'abbr.';
  if (/^(?:aux\.?|aux\.?\s*v\.?|auxiliary(?:\s+verb)?)$/.test(clean)) return 'aux.';
  if (/^(?:modal\.?|modal\s+v\.?|modal\s+verb|mod\.?)$/.test(clean)) return 'modal';
  if (/^(?:det\.?|determiner)$/.test(clean)) return 'det.';
  if (/^(?:pref\.?|prefix)$/.test(clean)) return 'pref.';
  if (/^(?:suff\.?|suffix)$/.test(clean)) return 'suff.';
  return '';
}

export function normalizePosShort(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  if (/^[【\[（(]/.test(trimmed) || /[【】]/.test(trimmed)) return '';

  const stripped = trimmed.replace(/\s*(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）)\s*$/g, '').trim();
  if (!stripped) return '';

  if (
    /^(?:v\.?t\.?\s*(?:&|\/|and)\s*v\.?i\.?|v\.?i\.?\s*(?:&|\/|and)\s*v\.?t\.?|v\.?\s*t\.?\s*&\s*i\.?)$/i.test(
      stripped,
    )
  ) {
    return 'v.';
  }

  const direct = normalizeSinglePosToken(stripped);
  if (direct) return direct;

  if (/[&/,]/.test(stripped)) {
    const parts = stripped
      .split(/[&/,]+/)
      .map((part) => normalizeSinglePosToken(part))
      .filter(Boolean);
    if (parts.length > 0) {
      const uniqueParts = new Set(parts);
      if (uniqueParts.has('vt.') && uniqueParts.has('vi.')) {
        return 'v.';
      }
      return parts[0]!;
    }
  }

  return '';
}

export function posShortToStyleGroup(rawPos: string | null | undefined): PosStyleGroup | null {
  const norm = normalizePosShort(rawPos);
  switch (norm) {
    case 'n.':
      return 'noun';
    case 'v.':
      return 'verb';
    case 'vt.':
      return 'verb_vt';
    case 'vi.':
      return 'verb_vi';
    case 'adj.':
      return 'adj';
    case 'adv.':
      return 'adv';
    case 'prep.':
      return 'prep';
    case 'conj.':
      return 'conj';
    case 'pron.':
      return 'pron';
    default:
      return null;
  }
}

export function posStyleGroupToCoreTag(group: PosStyleGroup): PosTag {
  if (group === 'verb_vt' || group === 'verb_vi') return 'verb';
  return group;
}

const ARTICLES_AND_SKIP = new Set(['a', 'an', 'the']);

const DETERMINERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'its', 'our',
  'their', 'each', 'every', 'some', 'any', 'no', 'such', 'whose', 'another', 'both', 'neither',
  'either', 'many', 'much', 'several', 'few', 'certain',
]);

const MODALS_AND_AUX_BEFORE_VERB = new Set([
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'cannot', 'to',
  'do', 'does', 'did', "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "couldn't",
  "shouldn't", "mustn't", 'let', 'lets', 'help', 'helps', 'helped',
]);

const BE_AND_LINKING_VERBS = new Set([
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'seem', 'seems', 'seemed', 'become',
  'becomes', 'became', 'remain', 'remains', 'remained', 'appear', 'appears', 'feel', 'feels',
  'look', 'looks', 'sound', 'sounds', 'stay', 'stays',
]);

const SUBJECT_PRONOUNS = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'who']);

const PRONOUNS = new Set([
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves', 'they', 'them', 'their', 'theirs', 'themselves',
  'who', 'whom', 'whose', 'which', 'what', 'whoever', 'whatever', 'whichever',
  'this', 'that', 'these', 'those', 'someone', 'somebody', 'something', 'anyone', 'anybody',
  'anything', 'everyone', 'everybody', 'everything', 'noone', 'nobody', 'nothing', 'none',
  'one', 'ones', 'oneself', 'other', 'others', 'each', 'both', 'all', 'some', 'any', 'few',
  'many', 'most', 'several', 'either', 'neither',
]);

const PREPOSITIONS = new Set([
  'about', 'above', 'across', 'after', 'against', 'along', 'amid', 'amidst', 'among', 'amongst',
  'around', 'as', 'at', 'before', 'behind', 'below', 'beneath', 'beside', 'besides', 'between',
  'beyond', 'by', 'concerning', 'despite', 'down', 'during', 'except', 'for', 'from', 'in',
  'inside', 'into', 'like', 'near', 'of', 'off', 'on', 'onto', 'out', 'outside', 'over', 'past',
  'per', 'regarding', 'round', 'since', 'through', 'throughout', 'till', 'to', 'toward',
  'towards', 'under', 'underneath', 'until', 'unto', 'up', 'upon', 'versus', 'via', 'with',
  'within', 'without',
]);

const CONJUNCTIONS = new Set([
  'and', 'or', 'but', 'nor', 'yet', 'so', 'although', 'though', 'because', 'if', 'unless',
  'whereas', 'while', 'whether', 'however', 'therefore', 'moreover', 'furthermore', 'nevertheless',
  'nonetheless', 'otherwise', 'instead', 'meanwhile', 'thus', 'hence', 'consequently', 'than',
  'whenever', 'wherever', 'once', 'even',
]);

const COMMON_ADVERBS = new Set([
  'not', "n't", 'never', 'always', 'often', 'sometimes', 'usually', 'rarely', 'seldom', 'ever',
  'also', 'too', 'very', 'quite', 'rather', 'almost', 'nearly', 'just', 'only', 'merely',
  'simply', 'still', 'already', 'soon', 'now', 'then', 'here', 'there', 'everywhere', 'nowhere',
  'somewhere', 'anywhere', 'today', 'tomorrow', 'yesterday', 'again', 'away', 'back', 'down',
  'forward', 'together', 'apart', 'well', 'better', 'best', 'worse', 'worst', 'far', 'further',
  'enough', 'perhaps', 'maybe', 'indeed', 'really', 'truly', 'actually', 'basically', 'certainly',
  'clearly', 'directly', 'easily', 'especially', 'exactly', 'finally', 'generally', 'hardly',
  'barely', 'scarcely', 'highly', 'immediately', 'largely', 'likely', 'mostly', 'naturally',
  'necessarily', 'obviously', 'particularly', 'possibly', 'probably', 'quickly', 'slowly',
  'specifically', 'strongly', 'suddenly', 'surely', 'totally', 'ultimately', 'widely', 'else',
  'why', 'how', 'when', 'where', 'much', 'more', 'most', 'less', 'least',
]);

const ADJ_ENDING_LY = new Set([
  'early', 'daily', 'weekly', 'monthly', 'yearly', 'hourly', 'friendly', 'lovely', 'lively',
  'lonely', 'likely', 'unlikely', 'costly', 'deadly', 'elderly', 'holy', 'silly', 'ugly',
  'timely', 'orderly', 'scholarly', 'bodily', 'earthly', 'heavenly', 'only', 'manly', 'womanly',
]);

const COMMON_VERBS = new Set([
  'be', 'am', 'is', 'are', 'was', 'were', 'been', 'being',
  'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing', 'done',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'cannot',
  'say', 'says', 'said', 'saying', 'get', 'gets', 'got', 'gotten', 'getting',
  'make', 'makes', 'made', 'making', 'go', 'goes', 'went', 'gone', 'going',
  'know', 'knows', 'knew', 'known', 'knowing', 'take', 'takes', 'took', 'taken', 'taking',
  'see', 'sees', 'saw', 'seen', 'seeing', 'come', 'comes', 'came', 'coming',
  'think', 'thinks', 'thought', 'thinking', 'look', 'looks', 'looked', 'looking',
  'want', 'wants', 'wanted', 'give', 'gives', 'gave', 'given', 'giving',
  'use', 'uses', 'used', 'using', 'find', 'finds', 'found', 'finding',
  'tell', 'tells', 'told', 'telling', 'ask', 'asks', 'asked', 'asking',
  'work', 'works', 'worked', 'working', 'seem', 'seems', 'seemed', 'seeming',
  'feel', 'feels', 'felt', 'feeling', 'try', 'tries', 'tried', 'trying',
  'leave', 'leaves', 'left', 'leaving', 'call', 'calls', 'called', 'calling',
  'keep', 'keeps', 'kept', 'keeping', 'let', 'lets', 'letting',
  'begin', 'begins', 'began', 'begun', 'beginning', 'help', 'helps', 'helped', 'helping',
  'show', 'shows', 'showed', 'shown', 'showing', 'hear', 'hears', 'heard', 'hearing',
  'play', 'plays', 'played', 'playing', 'run', 'runs', 'ran', 'running',
  'move', 'moves', 'moved', 'moving', 'live', 'lives', 'lived', 'living',
  'believe', 'believes', 'believed', 'believing', 'hold', 'holds', 'held', 'holding',
  'bring', 'brings', 'brought', 'bringing', 'happen', 'happens', 'happened', 'happening',
  'write', 'writes', 'wrote', 'written', 'writing', 'provide', 'provides', 'provided',
  'sit', 'sits', 'sat', 'stand', 'stands', 'stood', 'lose', 'loses', 'lost',
  'pay', 'pays', 'paid', 'meet', 'meets', 'met', 'include', 'includes', 'included',
  'continue', 'continues', 'continued', 'set', 'sets', 'learn', 'learns', 'learned', 'learnt',
  'change', 'changes', 'changed', 'lead', 'leads', 'led', 'understand', 'understands', 'understood',
  'watch', 'watches', 'watched', 'follow', 'follows', 'followed', 'stop', 'stops', 'stopped',
  'create', 'creates', 'created', 'speak', 'speaks', 'spoke', 'spoken', 'read', 'reads', 'reading',
  'allow', 'allows', 'allowed', 'add', 'adds', 'added', 'spend', 'spends', 'spent',
  'grow', 'grows', 'grew', 'grown', 'open', 'opens', 'opened', 'walk', 'walks', 'walked',
  'win', 'wins', 'won', 'offer', 'offers', 'offered', 'remember', 'remembers', 'remembered',
  'love', 'loves', 'loved', 'consider', 'considers', 'considered', 'appear', 'appears', 'appeared',
  'buy', 'buys', 'bought', 'wait', 'waits', 'waited', 'serve', 'serves', 'served',
  'die', 'dies', 'died', 'send', 'sends', 'sent', 'expect', 'expects', 'expected',
  'build', 'builds', 'built', 'stay', 'stays', 'stayed', 'fall', 'falls', 'fell', 'fallen',
  'cut', 'cuts', 'reach', 'reaches', 'reached', 'kill', 'kills', 'killed', 'remain', 'remains',
  'suggest', 'suggests', 'suggested', 'raise', 'raises', 'raised', 'pass', 'passes', 'passed',
  'sell', 'sells', 'sold', 'require', 'requires', 'required', 'report', 'reports', 'reported',
  'decide', 'decides', 'decided', 'pull', 'pulls', 'pulled', 'explain', 'explains', 'explained',
  'argue', 'argues', 'argued', 'claim', 'claims', 'claimed', 'assume', 'assumes', 'assumed',
  'suppose', 'supposes', 'supposed', 'imagine', 'imagines', 'imagined', 'describe', 'describes',
  'described', 'exist', 'exists', 'existed', 'depend', 'depends', 'depended', 'involve', 'involves',
  'involved', 'mean', 'means', 'meant', 'represent', 'represents', 'represented', 'reduce', 'reduces',
  'reduced', 'arise', 'arises', 'arose', 'arisen', 'emerge', 'emerges', 'emerged', 'produce',
  'produces', 'produced', 'cause', 'causes', 'caused', 'determine', 'determines', 'determined',
  'define', 'defines', 'defined', 'distinguish', 'distinguishes', 'distinguished', 'compare',
  'compares', 'compared', 'refer', 'refers', 'referred', 'apply', 'applies', 'applied',
  'store', 'stores', 'stored', 'retrieve', 'retrieves', 'retrieved', 'encode', 'encodes', 'encoded',
  'extend', 'extends', 'extended', 'couple', 'couples', 'coupled', 'rely', 'relies', 'relied',
  'consult', 'consults', 'consulted', 'remembering', 'forgetting', 'forget', 'forgets', 'forgot',
  'forgotten', 'review', 'reviews', 'reviewed', 'extract', 'extracts', 'extracted', 'contain',
  'contains', 'contained', 'consist', 'consists', 'consisted', 'become', 'becomes', 'became',
  'turn', 'turns', 'turned', 'start', 'starts', 'started', 'need', 'needs', 'needed', 'put', 'puts',
]);

const COMMON_ADJECTIVES = new Set([
  'good', 'new', 'first', 'last', 'long', 'great', 'little', 'own', 'old', 'right', 'big', 'high',
  'different', 'small', 'large', 'next', 'early', 'young', 'important', 'public', 'bad', 'same',
  'able', 'human', 'local', 'sure', 'clear', 'real', 'full', 'best', 'better', 'worse', 'worst',
  'true', 'false', 'mental', 'physical', 'conscious', 'unconscious', 'subjective', 'objective',
  'cognitive', 'external', 'internal', 'simple', 'complex', 'possible', 'impossible', 'necessary',
  'sufficient', 'certain', 'uncertain', 'similar', 'common', 'specific', 'general', 'particular',
  'single', 'whole', 'entire', 'active', 'passive', 'direct', 'indirect', 'central', 'basic',
  'key', 'main', 'major', 'minor', 'free', 'hard', 'easy', 'strong', 'weak', 'deep', 'wide',
  'narrow', 'short', 'fast', 'slow', 'rich', 'poor', 'raw', 'pure', 'mere', 'sheer', 'modern',
  'recent', 'current', 'present', 'future', 'natural', 'social', 'moral', 'logical', 'empirical',
  'philosophical', 'scientific', 'causal', 'functional', 'structural', 'phenomenal', 'experiential',
  'neural', 'biological', 'psychological', 'computational', 'epistemic', 'semantic', 'syntactic',
  'relevant', 'irrelevant', 'available', 'accessible', 'reliable', 'stable', 'fragile', 'durable',
  'abstract', 'concrete', 'explicit', 'implicit', 'distinct', 'identical', 'equal', 'unique',
  'familiar', 'strange', 'alien', 'ordinary', 'extraordinary', 'fundamental', 'essential',
  'crucial', 'critical', 'significant', 'trivial', 'obvious', 'subtle', 'vague', 'precise',
  'exact', 'rough', 'broad', 'fine', 'blind', 'deaf', 'alive', 'dead', 'aware', 'unaware',
  'dark', 'light', 'bright', 'warm', 'cold', 'hot', 'red', 'blue', 'green', 'black', 'white',
  'second', 'third', 'fourth', 'fifth', 'final', 'initial', 'original', 'further', 'inner', 'outer',
  'upper', 'lower', 'former', 'latter', 'prior', 'subsequent', 'mutual', 'shared', 'private',
  'visual', 'auditory', 'sensory', 'perceptual', 'conceptual', 'theoretical', 'practical',
]);

const COMMON_NOUNS = new Set([
  'mind', 'minds', 'brain', 'brains', 'world', 'worlds', 'body', 'bodies', 'experience',
  'experiences', 'consciousness', 'thought', 'thoughts', 'belief', 'beliefs', 'memory', 'memories',
  'notebook', 'notebooks', 'system', 'systems', 'process', 'processes', 'state', 'states',
  'problem', 'problems', 'question', 'questions', 'answer', 'answers', 'argument', 'arguments',
  'reason', 'reasons', 'theory', 'theories', 'concept', 'concepts', 'idea', 'ideas', 'fact',
  'facts', 'truth', 'truths', 'knowledge', 'time', 'times', 'way', 'ways', 'people', 'person',
  'persons', 'humans', 'man', 'men', 'woman', 'women', 'child', 'children', 'life', 'lives',
  'day', 'days', 'year', 'years', 'thing', 'things', 'part', 'parts', 'case', 'cases', 'point',
  'points', 'hand', 'hands', 'place', 'places', 'example', 'examples', 'sense', 'senses', 'view',
  'views', 'level', 'levels', 'form', 'forms', 'kind', 'kinds', 'sort', 'sorts', 'type', 'types',
  'nature', 'role', 'roles', 'order', 'power', 'language', 'word', 'words', 'text', 'texts',
  'book', 'books', 'paper', 'papers', 'article', 'articles', 'study', 'studies', 'research',
  'science', 'philosophy', 'bat', 'bats', 'organism', 'organisms', 'species', 'feature',
  'features', 'property', 'properties', 'phenomenon', 'phenomena', 'structure', 'structures',
  'function', 'functions', 'mechanism', 'mechanisms', 'information', 'data', 'model', 'models',
  'network', 'networks', 'card', 'cards', 'space', 'environment', 'action', 'actions', 'behavior',
  'perception', 'attention', 'agent', 'agents', 'subject', 'subjects', 'object', 'objects',
  'premise', 'premises', 'conclusion', 'conclusions', 'evidence', 'account', 'accounts',
  'explanation', 'explanations', 'perspective', 'perspectives', 'aspect', 'aspects', 'character',
  'quality', 'qualities', 'feeling', 'feelings', 'sensation', 'sensations', 'pain', 'color',
  'colour', 'sound', 'sonar', 'echolocation', 'head', 'skull', 'skin', 'museum', 'street',
  'address', 'page', 'pages', 'line', 'lines', 'note', 'notes', 'author', 'authors', 'reader',
  'readers', 'student', 'students', 'hypothesis', 'hypotheses', 'principle', 'principles',
  'rule', 'rules', 'law', 'laws', 'gap', 'bridge', 'boundary', 'boundaries', 'loop', 'loops',
  'tool', 'tools', 'device', 'devices', 'computer', 'computers', 'machine', 'machines', 'self',
]);

function mapDictPosToCandidates(rawPos: string | undefined): PosTag[] {
  if (!rawPos) return [];
  const lower = rawPos.toLowerCase();
  const out: PosTag[] = [];
  const push = (t: PosTag) => {
    if (!out.includes(t)) out.push(t);
  };
  if (/(^|[/,\s])n\./.test(lower) || lower === 'n') push('noun');
  if (/(^|[/,\s])(v|vt|vi)\./.test(lower) || lower === 'v') push('verb');
  if (/(^|[/,\s])adj\./.test(lower) || lower === 'adj') push('adj');
  if (/(^|[/,\s])adv\./.test(lower) || lower === 'adv') push('adv');
  if (/(^|[/,\s])prep\./.test(lower) || lower === 'prep') push('prep');
  if (/(^|[/,\s])conj\./.test(lower) || lower === 'conj') push('conj');
  if (/(^|[/,\s])pron\./.test(lower) || lower === 'pron') push('pron');
  return out;
}

function suffixPos(lower: string): PosTag | null {
  if (lower.length < 4) return null;
  if (lower.endsWith('ly')) {
    return ADJ_ENDING_LY.has(lower) ? 'adj' : 'adv';
  }
  if (
    /(?:tion|sion|ment|ness|ity|ance|ence|ship|ism|ist|ology|graphy|dom|hood|ture|sure|ery|ory)$/.test(
      lower,
    )
  ) {
    if (lower.endsWith('ory') && lower.length <= 7) return null;
    return 'noun';
  }
  if (/(?:ous|ful|less|able|ible|ive|ical|ic|ish|esque|ward)$/.test(lower)) {
    return 'adj';
  }
  if (lower.endsWith('al') && lower.length >= 5) {
    return 'adj';
  }
  if (/(?:ize|ise|ify)$/.test(lower) && lower.length >= 5) {
    return 'verb';
  }
  return null;
}

function looksLikelyNoun(lower: string | undefined): boolean {
  if (!lower) return false;
  if (COMMON_NOUNS.has(lower)) return true;
  if (suffixPos(lower) === 'noun') return true;
  const dictPos = lookupOfflineDictPos(lower);
  const cands = mapDictPosToCandidates(dictPos);
  return cands.includes('noun') && !cands.includes('verb');
}

/**
 * 离线英文词性判定：结合封闭词表、内置词典词性标注、前后文句法上下文与词缀形态学规则。
 */
export function tagEnglishWord(
  rawWord: string,
  prevLower?: string,
  nextLower?: string,
  isSentenceStart = false,
): PosTag | null {
  if (!rawWord || !/^[A-Za-z][A-Za-z'’-]*$/.test(rawWord)) return null;
  const clean = rawWord.replace(/’/g, "'");
  const lower = clean.toLowerCase();
  if (lower.length === 1 && lower !== 'i') return null;
  if (ARTICLES_AND_SKIP.has(lower)) return null;

  if (lower.endsWith("n't")) return 'verb';
  if (lower.endsWith("'s")) {
    const stem = lower.slice(0, -2);
    if (
      SUBJECT_PRONOUNS.has(stem) ||
      stem === 'that' ||
      stem === 'there' ||
      stem === 'what' ||
      stem === 'who'
    ) {
      return 'pron';
    }
    return 'noun';
  }
  if (
    lower.endsWith("'re") ||
    lower.endsWith("'ve") ||
    lower.endsWith("'ll") ||
    lower.endsWith("'d") ||
    lower === "i'm"
  ) {
    return 'pron';
  }

  if (lower === 'that') {
    if (prevLower && (COMMON_VERBS.has(prevLower) || BE_AND_LINKING_VERBS.has(prevLower))) {
      return 'conj';
    }
    return 'pron';
  }
  if (lower === 'to') return 'prep';
  if (CONJUNCTIONS.has(lower)) return 'conj';
  if (PREPOSITIONS.has(lower)) return 'prep';
  if (PRONOUNS.has(lower)) {
    if (lower === 'one' && prevLower && DETERMINERS.has(prevLower)) return 'noun';
    return 'pron';
  }

  const inVerb = COMMON_VERBS.has(lower);
  const inAdj = COMMON_ADJECTIVES.has(lower);
  const inAdv = COMMON_ADVERBS.has(lower);
  const inNoun = COMMON_NOUNS.has(lower);

  const afterModalOrTo = Boolean(prevLower && MODALS_AND_AUX_BEFORE_VERB.has(prevLower));
  const afterDeterminer = Boolean(prevLower && DETERMINERS.has(prevLower));
  const afterBe = Boolean(prevLower && BE_AND_LINKING_VERBS.has(prevLower));
  const afterSubjPron = Boolean(prevLower && SUBJECT_PRONOUNS.has(prevLower));

  if (inAdv && !inAdj && !inVerb && !inNoun) return 'adv';
  if (inVerb && !inNoun && !inAdj) return 'verb';
  if (inAdj && !inNoun && !inVerb) return 'adj';
  if (inNoun && !inVerb && !inAdj) return 'noun';

  if (inVerb || inAdj || inNoun || inAdv) {
    if (afterModalOrTo && inVerb) return 'verb';
    if (afterSubjPron && inVerb) return 'verb';
    if (afterDeterminer) {
      if (inAdj && looksLikelyNoun(nextLower)) return 'adj';
      if (inNoun) return 'noun';
      if (inAdj) return 'adj';
    }
    if (afterBe && inAdj) return 'adj';
    if (inAdv && (afterBe || (nextLower && COMMON_ADJECTIVES.has(nextLower)))) return 'adv';
    if (inVerb) return 'verb';
    if (inAdj) return 'adj';
    if (inNoun) return 'noun';
    if (inAdv) return 'adv';
  }

  const dictPos = lookupOfflineDictPos(lower);
  const dictCands = mapDictPosToCandidates(dictPos);
  if (dictCands.length === 1) {
    const single = dictCands[0]!;
    if (single === 'noun' && afterModalOrTo && lower.endsWith('e')) return 'verb';
    return single;
  }
  if (dictCands.length > 1) {
    if (afterModalOrTo && dictCands.includes('verb')) return 'verb';
    if (afterSubjPron && dictCands.includes('verb')) return 'verb';
    if (afterDeterminer) {
      if (dictCands.includes('adj') && looksLikelyNoun(nextLower)) return 'adj';
      if (dictCands.includes('noun')) return 'noun';
      if (dictCands.includes('adj')) return 'adj';
    }
    if (afterBe && dictCands.includes('adj')) return 'adj';
    return dictCands[0]!;
  }

  if (lower.endsWith('ing') && lower.length >= 5) {
    if (afterBe || afterSubjPron) return 'verb';
    if (afterDeterminer) return looksLikelyNoun(nextLower) ? 'adj' : 'noun';
    return 'verb';
  }
  if (lower.endsWith('ed') && lower.length >= 4) {
    if (afterDeterminer && looksLikelyNoun(nextLower)) return 'adj';
    if (afterBe && !nextLower?.startsWith('by')) return 'adj';
    return 'verb';
  }
  const suf = suffixPos(lower);
  if (suf) return suf;

  if (!isSentenceStart && /^[A-Z][a-z]+$/.test(clean)) {
    return 'noun';
  }

  if (afterModalOrTo || afterSubjPron) return 'verb';
  if (afterDeterminer) {
    return looksLikelyNoun(nextLower) ? 'adj' : 'noun';
  }
  if (afterBe) return 'adj';
  if (
    lower.endsWith('s') &&
    lower.length >= 4 &&
    !lower.endsWith('ss') &&
    !lower.endsWith('us') &&
    !lower.endsWith('is')
  ) {
    return afterSubjPron ? 'verb' : 'noun';
  }

  return 'noun';
}

export interface PosSegment {
  kind: 'plain' | 'word';
  text: string;
  pos?: PosTag;
}

export interface PosStyleSegment {
  kind: 'plain' | 'word';
  text: string;
  pos?: PosTag;
  posGroup?: PosStyleGroup;
}

function lookupPosOverride(
  token: string,
  posOverrides?: ReadonlyMap<string, PosStyleGroup>,
): PosStyleGroup | null {
  if (!posOverrides || posOverrides.size === 0) return null;
  const lower = token.toLowerCase().replace(/^['’-]+|['’-]+$/g, '');
  if (!lower) return null;

  const exact = posOverrides.get(lower);
  if (exact) return exact;

  if (ARTICLES_AND_SKIP.has(lower) || lower.length < 3) return null;

  for (const candidate of vocabLookupKeys(lower)) {
    if (candidate === lower) continue;
    const hit = posOverrides.get(candidate);
    if (hit) return hit;
  }

  for (const stem of stemEnglish(lower)) {
    if (stem === lower) continue;
    const hit = posOverrides.get(stem);
    if (hit) return hit;
  }

  return null;
}

const TOKEN_RE = /([A-Za-z][A-Za-z'’-]*|[^A-Za-z]+)/g;

function gapBetween(rawTokens: readonly string[], fromExclusive: number, toExclusive: number): string {
  const count = toExclusive - fromExclusive - 1;
  if (count <= 0) return '';
  if (count === 1) return rawTokens[fromExclusive + 1]!;
  return rawTokens.slice(fromExclusive + 1, toExclusive).join('');
}

/**
 * 将英文文本切分为词性片段，用于阅读态彩色下划线渲染；中文及标点原样保留。
 */
export function segmentTextWithPos(
  text: string,
  enabledTags?: ReadonlySet<PosTag>,
): PosSegment[] {
  if (!text || !/[A-Za-z]/.test(text)) {
    return text ? [{ kind: 'plain', text }] : [];
  }

  const rawTokens = text.match(TOKEN_RE);
  if (!rawTokens) return [{ kind: 'plain', text }];

  const wordIndices: number[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (/^[A-Za-z]/.test(rawTokens[i]!)) {
      wordIndices.push(i);
    }
  }

  const out: PosSegment[] = [];
  let wordPosInList = 0;

  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]!;
    if (!/^[A-Za-z]/.test(tok)) {
      const prevSeg = out[out.length - 1];
      if (prevSeg && prevSeg.kind === 'plain') {
        prevSeg.text += tok;
      } else {
        out.push({ kind: 'plain', text: tok });
      }
      continue;
    }

    const prevWordIdx = wordPosInList > 0 ? wordIndices[wordPosInList - 1] : undefined;
    const nextWordIdx =
      wordPosInList + 1 < wordIndices.length ? wordIndices[wordPosInList + 1] : undefined;
    const prevGap = prevWordIdx !== undefined ? gapBetween(rawTokens, prevWordIdx, i) : '';
    const nextGap = nextWordIdx !== undefined ? gapBetween(rawTokens, i, nextWordIdx) : '';

    const prevBoundary = prevWordIdx === undefined || /[.!?\n;:]/.test(prevGap);
    const nextBoundary = nextWordIdx === undefined || /[.!?\n;:,]/.test(nextGap);
    const prevLower = prevBoundary ? undefined : rawTokens[prevWordIdx!]!.toLowerCase();
    const nextLower = nextBoundary ? undefined : rawTokens[nextWordIdx!]!.toLowerCase();

    const pos = tagEnglishWord(tok, prevLower, nextLower, prevBoundary);
    wordPosInList += 1;

    if (pos && (!enabledTags || enabledTags.has(pos))) {
      out.push({ kind: 'word', text: tok, pos });
    } else {
      const prevSeg = out[out.length - 1];
      if (prevSeg && prevSeg.kind === 'plain') {
        prevSeg.text += tok;
      } else {
        out.push({ kind: 'plain', text: tok });
      }
    }
  }

  return out;
}

export function segmentTextWithPosStyle(
  text: string,
  enabledTags?: ReadonlySet<PosTag>,
  posOverrides?: ReadonlyMap<string, PosStyleGroup>,
): PosStyleSegment[] {
  if (!text || !/[A-Za-z]/.test(text)) {
    return text ? [{ kind: 'plain', text }] : [];
  }

  const rawTokens = text.match(TOKEN_RE);
  if (!rawTokens) return [{ kind: 'plain', text }];

  const wordIndices: number[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (/^[A-Za-z]/.test(rawTokens[i]!)) {
      wordIndices.push(i);
    }
  }

  const out: PosStyleSegment[] = [];
  let wordPosInList = 0;

  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]!;
    if (!/^[A-Za-z]/.test(tok)) {
      const prevSeg = out[out.length - 1];
      if (prevSeg && prevSeg.kind === 'plain') {
        prevSeg.text += tok;
      } else {
        out.push({ kind: 'plain', text: tok });
      }
      continue;
    }

    const prevWordIdx = wordPosInList > 0 ? wordIndices[wordPosInList - 1] : undefined;
    const nextWordIdx =
      wordPosInList + 1 < wordIndices.length ? wordIndices[wordPosInList + 1] : undefined;
    const prevGap = prevWordIdx !== undefined ? gapBetween(rawTokens, prevWordIdx, i) : '';
    const nextGap = nextWordIdx !== undefined ? gapBetween(rawTokens, i, nextWordIdx) : '';

    const prevBoundary = prevWordIdx === undefined || /[.!?\n;:]/.test(prevGap);
    const nextBoundary = nextWordIdx === undefined || /[.!?\n;:,]/.test(nextGap);
    const prevLower = prevBoundary ? undefined : rawTokens[prevWordIdx!]!.toLowerCase();
    const nextLower = nextBoundary ? undefined : rawTokens[nextWordIdx!]!.toLowerCase();

    const overrideGroup = lookupPosOverride(tok, posOverrides);
    const resolvedGroup: PosStyleGroup | null =
      overrideGroup ?? tagEnglishWord(tok, prevLower, nextLower, prevBoundary);
    wordPosInList += 1;

    const coreTag = resolvedGroup ? posStyleGroupToCoreTag(resolvedGroup) : null;
    if (resolvedGroup && coreTag && (!enabledTags || enabledTags.has(coreTag))) {
      out.push({ kind: 'word', text: tok, pos: coreTag, posGroup: resolvedGroup });
    } else {
      const prevSeg = out[out.length - 1];
      if (prevSeg && prevSeg.kind === 'plain') {
        prevSeg.text += tok;
      } else {
        out.push({ kind: 'plain', text: tok });
      }
    }
  }

  return out;
}
