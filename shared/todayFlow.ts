export const DEFAULT_DAILY_SOFT_QUOTA = 20;
export const MIN_DAILY_SOFT_QUOTA = 5;
export const MAX_DAILY_SOFT_QUOTA = 200;

export interface DailySoftQuotaInput {
  completedToday: number;
  pendingCount: number;
  softGoal?: number | null;
}

export interface DailySoftQuotaState {
  softGoal: number;
  completedToday: number;
  remainingForGoal: number;
  progressRatio: number;
  goalMet: boolean;
  bonusAvailable: number;
  calmBadgeCount: number;
}

export interface InstantClozeInput {
  selectedText: string;
  blockText?: string | null;
  sentence?: string | null;
}

export interface InstantClozePayload {
  front: string;
  back: string;
  clozeText: string;
  contextSnippet: string;
}

export interface TodayTopicCandidate {
  id: string;
  title: string;
  is_folder?: number | boolean;
  read_offset?: number;
  status?: string;
  priority?: number;
}

export function normalizeDailySoftQuota(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_DAILY_SOFT_QUOTA;
  }
  const rounded = Math.round(raw);
  return Math.min(MAX_DAILY_SOFT_QUOTA, Math.max(MIN_DAILY_SOFT_QUOTA, rounded));
}

export function computeDailySoftQuota(input: DailySoftQuotaInput): DailySoftQuotaState {
  const softGoal = normalizeDailySoftQuota(input.softGoal);
  const completedToday = Math.max(0, Math.floor(Number.isFinite(input.completedToday) ? input.completedToday : 0));
  const pendingCount = Math.max(0, Math.floor(Number.isFinite(input.pendingCount) ? input.pendingCount : 0));
  const remainingForGoal = Math.max(0, softGoal - completedToday);
  const goalMet = completedToday >= softGoal || (pendingCount === 0 && completedToday > 0);
  const progressRatio = goalMet ? 1 : Math.min(1, completedToday / softGoal);
  const calmBadgeCount = goalMet ? 0 : Math.min(pendingCount, remainingForGoal);
  const bonusAvailable = goalMet ? pendingCount : Math.max(0, pendingCount - remainingForGoal);
  return {
    softGoal,
    completedToday,
    remainingForGoal,
    progressRatio,
    goalMet,
    bonusAvailable,
    calmBadgeCount,
  };
}

function cleanSelectionForCloze(raw: string): string {
  return raw
    .replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimContextAroundSelection(source: string, selected: string, maxLen = 220): string {
  const normalized = source.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  const idx = normalized.indexOf(selected);
  if (idx < 0) return normalized.slice(0, maxLen).trim();
  const half = Math.max(24, Math.floor((maxLen - selected.length) / 2));
  let start = Math.max(0, idx - half);
  let end = Math.min(normalized.length, idx + selected.length + half);
  if (start > 0) {
    const spaceAfter = normalized.indexOf(' ', start);
    if (spaceAfter > start && spaceAfter < idx) start = spaceAfter + 1;
  }
  if (end < normalized.length) {
    const spaceBefore = normalized.lastIndexOf(' ', end);
    if (spaceBefore > idx + selected.length) end = spaceBefore;
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
}

export function buildInstantClozePayload(input: InstantClozeInput): InstantClozePayload | null {
  const back = cleanSelectionForCloze(input.selectedText);
  if (back.length === 0) return null;
  const token = `{{c1::${back}}}`;
  const cleanSentence = input.sentence ? input.sentence.replace(/\s+/g, ' ').trim() : '';
  const cleanBlock = input.blockText ? input.blockText.replace(/\s+/g, ' ').trim() : '';

  let context = '';
  if (cleanSentence && cleanSentence.includes(back) && cleanSentence.length <= 240) {
    context = cleanSentence;
  } else if (cleanBlock && cleanBlock.includes(back)) {
    context = trimContextAroundSelection(cleanBlock, back, 220);
  } else if (cleanSentence) {
    context = trimContextAroundSelection(cleanSentence, back, 220);
  } else {
    context = back;
  }

  const clozeText = context.includes(back) ? context.replace(back, token) : token;
  const contextSnippet = context.length > 96 ? `${context.slice(0, 95).trim()}…` : context;
  return {
    front: clozeText,
    back,
    clozeText,
    contextSnippet,
  };
}

export function selectTodayResumeTopic<T extends TodayTopicCandidate>(
  topics: readonly T[],
  readingQueue: readonly T[],
  activeTopicId: string | null | undefined,
): T | null {
  if (activeTopicId) {
    const active = topics.find((t) => t.id === activeTopicId && !t.is_folder);
    if (active) return active;
  }
  const queued = readingQueue.find((t) => !t.is_folder);
  if (queued) return queued;
  return topics.find((t) => !t.is_folder) ?? null;
}

export function extractSuggestedClozesFromBody(
  body: string,
  maxCount = 3,
): Array<{ front: string; back: string }> {
  const blocks = body
    .split(/\n{2,}/)
    .map((b) => b.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ').trim())
    .filter((b) => b.length >= 24 && b.length <= 260);
  const out: Array<{ front: string; back: string }> = [];
  for (const block of blocks) {
    if (out.length >= maxCount) break;
    const boldMatch = /\*\*([^*]{2,48})\*\*/.exec(block);
    const quoteMatch = /[「“"]([^{}「」“”"\n]{2,40})[」”"]/.exec(block);
    const rawTarget = boldMatch?.[1] ?? quoteMatch?.[1] ?? null;
    if (!rawTarget) continue;
    const plainBlock = block.replace(/\*\*/g, '');
    const payload = buildInstantClozePayload({ selectedText: rawTarget, blockText: plainBlock });
    if (payload) {
      out.push({ front: payload.front, back: payload.back });
    }
  }
  return out;
}
