import type { BranchActionKind, BranchActionPayload, TopicBranchStats } from '../../shared/types.ts';

export type BranchConfirmKind = 'dismiss' | 'reset_cards';
export interface BranchStatCell { id: 'materials' | 'queue' | 'cards' | 'extracts'; label: string; value: string; sub: string; }
export interface BranchActionParams { prioMode?: 'uniform' | 'spread'; startPrio?: number; endPrio?: number; postponeDays?: number; includeCards?: boolean; }
export interface BranchActionResultLike { affected_topics: number; affected_cards: number; }
export interface BranchConfirmSpec { kind: BranchConfirmKind; title: string; message: string; confirmLabel: string; successLabel: string; }
export type BranchActionDisabledMap = Record<BranchActionKind, boolean>;

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (Number.isNaN(value)) return fallback;
  if (value === Number.POSITIVE_INFINITY) return max;
  if (value === Number.NEGATIVE_INFINITY) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

const safeCount = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);

export function buildBranchStatCards(stats: TopicBranchStats): BranchStatCell[] {
  const avgPrio = stats.avg_priority !== null && Number.isFinite(stats.avg_priority) ? `均 P${clampInt(stats.avg_priority, 0, 100, 0)}` : '—';
  return [
    { id: 'materials', label: '阅读材料', value: String(safeCount(stats.doc_count)), sub: `文件夹 ${safeCount(stats.folder_count)} · 概念 ${safeCount(stats.concept_count)}` },
    { id: 'queue', label: '阅读队列状态', value: `${safeCount(stats.due_docs)} 到期`, sub: `活跃 ${safeCount(stats.open_docs)} · 已移出 ${safeCount(stats.done_docs)} · 归档 ${safeCount(stats.archived_docs)}` },
    { id: 'cards', label: '记忆卡片', value: String(safeCount(stats.total_cards)), sub: `待复 ${safeCount(stats.due_cards)} · 新卡 ${safeCount(stats.unseen_cards)} · 成熟 ${safeCount(stats.mature_cards)}` },
    { id: 'extracts', label: '摘录与优先级', value: avgPrio, sub: `摘录 ${safeCount(stats.extract_count)} 条 · 暂停 ${safeCount(stats.suspended_cards)} 卡` },
  ];
}

export function buildBranchActionPayload(kind: BranchActionKind, params: BranchActionParams = {}): BranchActionPayload {
  const includeCards = params.includeCards ?? true;
  if (kind === 'reprioritize') {
    const mode = params.prioMode === 'uniform' ? 'uniform' : 'spread';
    const startPriority = clampInt(params.startPrio ?? 85, 0, 100, 85);
    const endPriority = mode === 'uniform' ? startPriority : clampInt(params.endPrio ?? 45, 0, 100, 45);
    return { action: 'reprioritize', mode, start_priority: startPriority, end_priority: endPriority };
  }
  if (kind === 'postpone') return { action: 'postpone', days: clampInt(params.postponeDays ?? 5, 1, 90, 5), spread: true, include_cards: includeCards };
  if (kind === 'advance') return { action: 'advance', include_cards: includeCards };
  return { action: kind };
}

export function formatBranchActionToast(successLabel: string, res: BranchActionResultLike): string {
  const topics = safeCount(res.affected_topics);
  const cards = safeCount(res.affected_cards);
  const summary = [topics > 0 ? `${topics} 篇主题` : null, cards > 0 ? `${cards} 张卡片` : null].filter(Boolean).join(' · ');
  return `${successLabel}${summary ? `（${summary}）` : '（当前分支无可变更元素）'}`;
}

export function getBranchConfirmSpec(kind: BranchConfirmKind | null, stats: TopicBranchStats | null): BranchConfirmSpec | null {
  if (!kind || !stats) return null;
  return kind === 'dismiss'
    ? {
        kind,
        title: '将整个分支文档全部移出队列？',
        message: `将把「${stats.title}」及其下属全部 ${safeCount(stats.open_docs)} 篇活跃阅读文档移出队列。正文内容与关联卡片都会完整保留，随时可点击「恢复队列」还原。`,
        confirmLabel: '确认全部移出',
        successLabel: '已将分支文档全部移出队列',
      }
    : {
        kind,
        title: '重置本分支全部卡片的复习履历？',
        message: `将清空「${stats.title}」下全部 ${safeCount(stats.total_cards)} 张卡片的间隔、稳定性与记忆进度，送回新卡起点（卡片正文内容完整保留）。`,
        confirmLabel: '确认重置全部卡片',
        successLabel: '已重置分支内全部卡片复习履历',
      };
}

export function computeBranchActionDisabled(stats: TopicBranchStats | null, actionBusy: boolean, includeCards: boolean): BranchActionDisabledMap {
  const blocked = actionBusy || !stats;
  return {
    reprioritize: blocked || stats.doc_count === 0,
    postpone: blocked || (stats.open_docs === 0 && (!includeCards || stats.total_cards === 0)),
    advance: blocked || (stats.open_docs === 0 && stats.total_cards === 0),
    dismiss: blocked || stats.open_docs === 0,
    restore: blocked || (stats.done_docs === 0 && stats.archived_docs === 0),
    reset_cards: blocked || stats.total_cards === 0,
  };
}
