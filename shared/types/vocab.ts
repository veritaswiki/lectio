/**
 * Contextual Vocabulary & Dictionary Hint Contracts
 */

import type { VOCAB_STATUSES } from '../constants.ts';
import type { PosStyleGroup, PosTag } from './core.ts';

/** 语境习词的状态：新词 / 学习中 / 已认识 / 忽略 */
export type VocabStatus = (typeof VOCAB_STATUSES)[number];
/** LingQ 1–5 熟悉度分级：1=新识, 2=有印象, 3=熟悉, 4=快掌握, 5=已掌握(known) */
export type VocabLevel = 1 | 2 | 3 | 4 | 5;

export interface VocabDictGloss {
  text: string;
  source?: string;
}

export interface VocabDictSense {
  pos: string;
  posGroup: PosStyleGroup | null;
  glosses: string[];
  items?: VocabDictGloss[];
}

export interface VocabDictHint {
  headword: string;
  phonetic?: string;
  phoneticUk?: string;
  phoneticUs?: string;
  audioUrl?: string;
  audioUkUrl?: string;
  audioUsUrl?: string;
  pos?: string;
  glosses: string[];
  senses?: VocabDictSense[];
  inflections?: Array<{ label: string; value: string }>;
  morphNote?: string;
  lang: string;
  sources?: string[];
  cached?: boolean;
}

export interface VocabWord {
  id: string;
  lang: string;
  /** 展示词形（保留用户第一次遇到的大小写） */
  lemma: string;
  /** 归一化后的查询键：小写、去首尾标点 */
  normalized: string;
  status: VocabStatus;
  level: VocabLevel;
  /** 当前选中的释义；LingQ 式的一词一义，后续可扩展多义 */
  meaning: string;
  note: string;
  pos: string;
  created_at: number;
  updated_at: number;
  /** 全库出现次数 */
  occurrence_count: number;
  /** 当前文档出现次数（未限定文档时为 0） */
  topic_count: number;
  /** 最近一次出现的原句，用于语境卡 */
  last_sentence: string | null;
  card_count: number;
}

export interface VocabCandidate {
  word: string;
  normalized: string;
  count: number;
  /** 该词在当前文档里的第一句 */
  sentence: string;
  dict_hint?: VocabDictHint | null;
}

export interface VocabStats {
  total_tokens: number;
  unique_words: number;
  known_tokens: number;
  learning_tokens: number;
  unseen_tokens?: number;
  coverage: number;
}

export interface VocabPayload {
  words: VocabWord[];
  candidates: VocabCandidate[];
  stats: VocabStats;
  dict_pos_map?: Record<string, string>;
}

export interface VocabLookup {
  word: VocabWord | null;
  normalized: string;
  display: string;
  sentence: string | null;
  topic_id: string | null;
  block_uid: string | null;
  dict_hint?: VocabDictHint | null;
}

