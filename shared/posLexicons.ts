/**
 * Static English POS Lexicons (function words and high-frequency content word sets)
 */

export const ARTICLES_AND_SKIP = new Set(['a', 'an', 'the']);

export const DETERMINERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'its', 'our',
  'their', 'each', 'every', 'some', 'any', 'no', 'such', 'whose', 'another', 'both', 'neither',
  'either', 'many', 'much', 'several', 'few', 'certain',
]);

export const MODALS_AND_AUX_BEFORE_VERB = new Set([
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'cannot', 'to',
  'do', 'does', 'did', "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "couldn't",
  "shouldn't", "mustn't", 'let', 'lets', 'help', 'helps', 'helped',
]);

export const BE_AND_LINKING_VERBS = new Set([
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'seem', 'seems', 'seemed', 'become',
  'becomes', 'became', 'remain', 'remains', 'remained', 'appear', 'appears', 'feel', 'feels',
  'look', 'looks', 'sound', 'sounds', 'stay', 'stays',
]);

export const SUBJECT_PRONOUNS = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'who']);

export const PRONOUNS = new Set([
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves', 'they', 'them', 'their', 'theirs', 'themselves',
  'who', 'whom', 'whose', 'which', 'what', 'whoever', 'whatever', 'whichever',
  'this', 'that', 'these', 'those', 'someone', 'somebody', 'something', 'anyone', 'anybody',
  'anything', 'everyone', 'everybody', 'everything', 'noone', 'nobody', 'nothing', 'none',
  'one', 'ones', 'oneself', 'other', 'others', 'each', 'both', 'all', 'some', 'any', 'few',
  'many', 'most', 'several', 'either', 'neither',
]);

export const PREPOSITIONS = new Set([
  'about', 'above', 'across', 'after', 'against', 'along', 'amid', 'amidst', 'among', 'amongst',
  'around', 'as', 'at', 'before', 'behind', 'below', 'beneath', 'beside', 'besides', 'between',
  'beyond', 'by', 'concerning', 'despite', 'down', 'during', 'except', 'for', 'from', 'in',
  'inside', 'into', 'like', 'near', 'of', 'off', 'on', 'onto', 'out', 'outside', 'over', 'past',
  'per', 'regarding', 'round', 'since', 'through', 'throughout', 'till', 'to', 'toward',
  'towards', 'under', 'underneath', 'until', 'unto', 'up', 'upon', 'versus', 'via', 'with',
  'within', 'without',
]);

export const CONJUNCTIONS = new Set([
  'and', 'or', 'but', 'nor', 'yet', 'so', 'although', 'though', 'because', 'if', 'unless',
  'whereas', 'while', 'whether', 'however', 'therefore', 'moreover', 'furthermore', 'nevertheless',
  'nonetheless', 'otherwise', 'instead', 'meanwhile', 'thus', 'hence', 'consequently', 'than',
  'whenever', 'wherever', 'once', 'even',
]);

export const COMMON_ADVERBS = new Set([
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

export const ADJ_ENDING_LY = new Set([
  'early', 'daily', 'weekly', 'monthly', 'yearly', 'hourly', 'friendly', 'lovely', 'lively',
  'lonely', 'likely', 'unlikely', 'costly', 'deadly', 'elderly', 'holy', 'silly', 'ugly',
  'timely', 'orderly', 'scholarly', 'bodily', 'earthly', 'heavenly', 'only', 'manly', 'womanly',
]);

export const COMMON_VERBS = new Set([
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

export const COMMON_ADJECTIVES = new Set([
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

export const COMMON_NOUNS = new Set([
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

