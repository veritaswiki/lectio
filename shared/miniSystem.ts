import { ANKI_CLOZE_RE, normalizeClozeSyntax, plainText } from './parser.ts';
import type { Card, ReviewRating, Topic } from './types.ts';

/**
 * 菜五《SuperMemo_学习系统》（Mini 系统）核心工作流纯逻辑：
 * - MN-2-4 / MN-3-9：极简二档评分（知道 Good / 不知道 Bad）
 * - MN-2-9：总复习（Drill）前蓝后红双轨进度条与 (Item / Topic / Drill) 状态栏
 * - MN-4-2：浏览器复习前列阵排序策略
 * - MN-4-4：SM 后退 / SM 前进 复习足迹历史栈
 * - MN-2-7 / MN-2-8：子集重订计划（日清摊平 Mercy）计算
 * - 20260221：以「朗读 / 重读」为核心的听觉复习文本提取
 */

export type MiniGradeMode = 'binary' | 'classic';

export type QueueFormationStrategy =
  | 'default'
  | 'short_interval'
  | 'overdue_first'
  | 'new_first'
  | 'topic_grouped';

export interface QueueFormationOption {
  id: QueueFormationStrategy;
  label: string;
  hint: string;
}

export const QUEUE_FORMATION_OPTIONS: ReadonlyArray<QueueFormationOption> = [
  { id: 'default', label: '算法默认', hint: '按当前引擎实时记忆流推荐顺序' },
  { id: 'short_interval', label: '短间隔快清', hint: '先清间隔最短的卡片，迅速缩小今日待复数' },
  { id: 'overdue_first', label: '积压最久', hint: '优先挽救逾期最久、提取率最低的卡片' },
  { id: 'new_first', label: '新卡优先', hint: '先攻克尚未首轮编码的新制卡片' },
  { id: 'topic_grouped', label: '同主题聚合', hint: '按所属文档与优先级聚拢，保持思考连贯' },
];

/**
 * MN-2-4 & MN-3-9：极简二档评分映射。
 * 菜五原则：按算法待遇归并——「知道」对应 Good (3)，「不知道」对应 Bad / Again (1)。
 */
export function mapBinaryGradeToRating(decision: 'good' | 'bad'): ReviewRating {
  return decision === 'good' ? 3 : 1;
}

/**
 * MN-4-4：SM 后退 / SM 前进 复习历史栈。
 * cursor === -1 表示停在实时队列顶部；0..items.length-1 表示正在回看某张已浏览/已评卡片。
 */
export interface ReviewHistoryStack {
  items: Card[];
  cursor: number;
}

export function createReviewHistoryStack(): ReviewHistoryStack {
  return { items: [], cursor: -1 };
}

export function pushReviewHistory(
  stack: ReviewHistoryStack,
  card: Card,
  maxSize = 60,
): ReviewHistoryStack {
  const deduped = stack.items.filter((c) => c.id !== card.id);
  const nextItems = [...deduped, card].slice(-maxSize);
  return { items: nextItems, cursor: -1 };
}

export function stepReviewHistory(
  stack: ReviewHistoryStack,
  delta: -1 | 1,
): ReviewHistoryStack {
  if (stack.items.length === 0) return stack;
  if (delta === -1) {
    if (stack.cursor === -1) {
      return { ...stack, cursor: stack.items.length - 1 };
    }
    if (stack.cursor === 0) return stack;
    return { ...stack, cursor: stack.cursor - 1 };
  }
  // delta === 1 (前进)
  if (stack.cursor === -1) return stack;
  if (stack.cursor >= stack.items.length - 1) {
    return { ...stack, cursor: -1 };
  }
  return { ...stack, cursor: stack.cursor + 1 };
}

export function activeHistoryCard(stack: ReviewHistoryStack): Card | null {
  if (stack.cursor < 0 || stack.cursor >= stack.items.length) return null;
  return stack.items[stack.cursor] ?? null;
}

export function canStepHistoryBack(stack: ReviewHistoryStack): boolean {
  if (stack.items.length === 0) return false;
  return stack.cursor === -1 || stack.cursor > 0;
}

export function canStepHistoryForward(stack: ReviewHistoryStack): boolean {
  return stack.cursor !== -1;
}

/**
 * MN-4-2：浏览器复习前列阵排序。
 */
export function orderReviewQueue(
  cards: ReadonlyArray<Card>,
  strategy: QueueFormationStrategy,
  topicPriorityById?: ReadonlyMap<string, number>,
): Card[] {
  if (strategy === 'default' || cards.length <= 1) return [...cards];

  const copy = [...cards];
  switch (strategy) {
    case 'short_interval':
      copy.sort((a, b) => {
        const sa = a.stability ?? (a.reps === 0 ? 0.5 : 1);
        const sb = b.stability ?? (b.reps === 0 ? 0.5 : 1);
        return sa - sb || a.due_at - b.due_at || a.numeric_id - b.numeric_id;
      });
      return copy;
    case 'overdue_first':
      copy.sort((a, b) => {
        const ra = a.rwkv_recall ?? a.fsrs_retrievability ?? 1;
        const rb = b.rwkv_recall ?? b.fsrs_retrievability ?? 1;
        return a.due_at - b.due_at || ra - rb || a.numeric_id - b.numeric_id;
      });
      return copy;
    case 'new_first':
      copy.sort((a, b) => {
        const na = a.reps === 0 ? 0 : 1;
        const nb = b.reps === 0 ? 0 : 1;
        return na - nb || a.created_at - b.created_at || a.numeric_id - b.numeric_id;
      });
      return copy;
    case 'topic_grouped':
      copy.sort((a, b) => {
        const pa = a.topic_id ? (topicPriorityById?.get(a.topic_id) ?? 50) : 50;
        const pb = b.topic_id ? (topicPriorityById?.get(b.topic_id) ?? 50) : 50;
        if (pa !== pb) return pb - pa;
        const ta = a.topic_id ?? '';
        const tb = b.topic_id ?? '';
        if (ta !== tb) return ta.localeCompare(tb);
        return a.cloze_index - b.cloze_index || a.numeric_id - b.numeric_id;
      });
      return copy;
  }
}

/**
 * MN-2-9：SuperMemo 状态栏「前蓝后红」双轨进度模型。
 * - 括号内三数：(学习卡片 Item / 主题文档 Topic / 总复习 Drill)
 * - 括号外：三者汇总
 * - 进度条：蓝色段为常规复习已完成比例，红色段为当前总复习（Drill）占比
 */
export interface DualTrackProgress {
  itemRemaining: number;
  topicRemaining: number;
  drillRemaining: number;
  totalRemaining: number;
  blueCompletedPct: number;
  redDrillPct: number;
  overallCompletedPct: number;
}

export function computeDualTrackProgress(input: {
  sessionReviewed: number;
  itemRemaining: number;
  topicRemaining: number;
  drillRemaining: number;
}): DualTrackProgress {
  const itemRemaining = Math.max(0, Math.round(input.itemRemaining));
  const topicRemaining = Math.max(0, Math.round(input.topicRemaining));
  const drillRemaining = Math.max(0, Math.round(input.drillRemaining));
  const reviewed = Math.max(0, Math.round(input.sessionReviewed));

  const totalRemaining = itemRemaining + topicRemaining + drillRemaining;
  const denom = Math.max(1, reviewed + itemRemaining + drillRemaining);
  const blueCompletedPct = Math.min(100, Math.round((reviewed / denom) * 100));
  const rawRedPct = drillRemaining > 0 ? Math.max(4, Math.round((drillRemaining / denom) * 100)) : 0;
  const redDrillPct = Math.min(100 - blueCompletedPct, rawRedPct);
  const overallCompletedPct =
    itemRemaining === 0 && drillRemaining === 0 && reviewed > 0 ? 100 : blueCompletedPct;

  return {
    itemRemaining,
    topicRemaining,
    drillRemaining,
    totalRemaining,
    blueCompletedPct,
    redDrillPct,
    overallCompletedPct,
  };
}

/**
 * MN-2-7 / MN-2-8：子集重订计划（日清摊平 Mercy）预估。
 */
export interface MercySpreadPlan {
  dueCount: number;
  days: number;
  perDay: number;
  summary: string;
}

export function computeMercySpreadPlan(dueCount: number, days: number): MercySpreadPlan {
  const safeCount = Math.max(0, Math.round(dueCount));
  const safeDays = Math.min(30, Math.max(1, Math.round(days)));
  const perDay = safeCount === 0 ? 0 : Math.max(1, Math.ceil(safeCount / safeDays));
  const summary =
    safeCount === 0
      ? '当前没有需要摊平的待复习卡片'
      : `将 ${safeCount} 张待复习卡片均匀分散至未来 ${safeDays} 天，每天约 ${perDay} 张`;
  return { dueCount: safeCount, days: safeDays, perDay, summary };
}

/**
 * 20260221：为 TTS 语音朗读提取干净可读的文本。
 * - 正面未揭示：挖空处读作「填空」或提示词，避免念出 `{{c1::...}}` 原码
 * - 背面已揭示：完整朗读答案与完整语境，适配移动/听觉日清
 */
function cleanSpeechProse(raw: string): string {
  return plainText(raw)
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCardSpeechText(card: Card, revealed: boolean): string {
  if (card.kind === 'cloze' || card.kind === 'vocab') {
    const normalized = normalizeClozeSyntax(card.front);
    const targetIdx = Math.max(1, card.cloze_index || 1);
    ANKI_CLOZE_RE.lastIndex = 0;
    const spoken = normalized.replace(ANKI_CLOZE_RE, (_m, idxStr: string, ans: string, hint?: string) => {
      const idx = Number.parseInt(idxStr || '1', 10) || 1;
      if (idx === targetIdx) {
        if (revealed) return (ans || '').trim();
        return hint?.trim() ? `，提示 ${hint.trim()}，` : '，空白，';
      }
      return (ans || '').trim();
    });
    const cleanFront = cleanSpeechProse(spoken);
    if (revealed && card.kind === 'vocab' && card.back.trim()) {
      return `${cleanFront}。释义：${cleanSpeechProse(card.back)}`;
    }
    return cleanFront;
  }

  const frontClean = cleanSpeechProse(card.front);
  if (!revealed) return frontClean;
  const backClean = cleanSpeechProse(card.back);
  return backClean ? `${backClean}` : frontClean;
}

export function formatCountdownSec(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * SuperMemo 官方 Outstanding Queue（混合学习流 · Topics Proportion）。
 * 将待复习记忆卡（Item）与到期渐进阅读主题（Topic）按比例交织进同一条学习流中：
 * - `cards`: 纯记忆卡模式
 * - `topics`: 纯渐进阅读主题模式
 * - `mixed`: 按 `cardsPerTopic`（例如 3 张卡穿插 1 篇阅读主题）自然交织
 */
export type UnifiedStreamMode = 'mixed' | 'cards' | 'topics';

export type UnifiedQueueItem =
  | { kind: 'card'; id: string; card: Card }
  | { kind: 'topic'; id: string; topic: Topic };

export function buildUnifiedOutstandingQueue(input: {
  cards: ReadonlyArray<Card>;
  topics: ReadonlyArray<Topic>;
  mode: UnifiedStreamMode;
  cardsPerTopic?: number;
  nowMs?: number;
}): UnifiedQueueItem[] {
  const now = input.nowMs ?? Date.now();
  const dueTopics = input.topics
    .filter((t) => !t.is_folder && t.status === 'open' && t.due_at <= now)
    .slice()
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return b.pinned - a.pinned;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.due_at - b.due_at;
    });

  if (input.mode === 'cards') {
    return input.cards.map((card) => ({ kind: 'card', id: card.id, card }));
  }
  if (input.mode === 'topics') {
    return dueTopics.map((topic) => ({ kind: 'topic', id: topic.id, topic }));
  }

  // mixed: interleave `cardsPerTopic` cards followed by 1 topic
  const ratio = Math.max(1, Math.min(12, Math.round(input.cardsPerTopic ?? 3)));
  const out: UnifiedQueueItem[] = [];
  let ci = 0;
  let ti = 0;
  while (ci < input.cards.length || ti < dueTopics.length) {
    for (let k = 0; k < ratio && ci < input.cards.length; k += 1) {
      const card = input.cards[ci++]!;
      out.push({ kind: 'card', id: card.id, card });
    }
    if (ti < dueTopics.length) {
      const topic = dueTopics[ti++]!;
      out.push({ kind: 'topic', id: topic.id, topic });
    }
  }
  return out;
}

