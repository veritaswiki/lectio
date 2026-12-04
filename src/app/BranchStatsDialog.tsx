import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  FastForward,
  Play,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { BranchActionPayload, TopicBranchStats } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { ConfirmDialog, Dialog } from '../ui/Dialog.tsx';
import { errorMessage, fmtDuration } from '../ui/Formatters.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import { Stepper } from '../ui/Stepper.tsx';
import type { ToastFn } from '../ui/Toast.tsx';

export interface BranchStatsDialogProps {
  topicId: string | null;
  topicTitle?: string;
  onClose: () => void;
  onReviewBranch?: (topicId: string, title: string) => void;
  onRandomTestBranch?: (topicId: string, title: string) => void;
  onMutated?: () => Promise<unknown> | void;
  toast?: ToastFn;
}

export function BranchStatsDialog({
  topicId,
  topicTitle,
  onClose,
  onReviewBranch,
  onRandomTestBranch,
  onMutated,
  toast,
}: BranchStatsDialogProps) {
  const [stats, setStats] = useState<TopicBranchStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Batch branch scheduling controls
  const [prioMode, setPrioMode] = useState<'uniform' | 'spread'>('spread');
  const [startPrio, setStartPrio] = useState(85);
  const [endPrio, setEndPrio] = useState(45);
  const [postponeDays, setPostponeDays] = useState(5);
  const [includeCards, setIncludeCards] = useState(true);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDismiss, setConfirmDismiss] = useState(false);

  const loadStats = useCallback(async (id: string) => {
    setLoading(true);
    setErrMsg(null);
    try {
      const res = await api.getTopicBranchStats(id);
      setStats(res);
    } catch (err: unknown) {
      setErrMsg(errorMessage(err, '加载分支统计失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setConfirmReset(false);
    setConfirmDismiss(false);
    if (!topicId) {
      setErrMsg(null);
      return;
    }
    void loadStats(topicId);
  }, [loadStats, topicId]);

  const runBranchAction = async (payload: BranchActionPayload, successLabel: string) => {
    if (!topicId || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await api.executeTopicBranchAction(topicId, payload);
      setConfirmReset(false);
      await loadStats(topicId);
      await onMutated?.();
      const summary = [
        res.affected_topics > 0 ? `${res.affected_topics} 篇主题` : null,
        res.affected_cards > 0 ? `${res.affected_cards} 张卡片` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      toast?.(`${successLabel}${summary ? `（${summary}）` : '（当前分支无可变更元素）'}`);
    } catch (err: unknown) {
      toast?.(errorMessage(err, '执行分支治理操作失败'), true);
    } finally {
      setActionBusy(false);
    }
  };

  const title = stats?.title ?? topicTitle ?? '分支统计与治理';

  return (
    <Dialog
      open={topicId !== null}
      onClose={
        confirmDismiss
          ? () => setConfirmDismiss(false)
          : confirmReset
            ? () => setConfirmReset(false)
            : onClose
      }
      title={`分支统计与治理 · ${title}`}
      subtitle="无限知识树子树汇总 & Process Branch 批处理（Alt+B）"
      size="lg"
    >
      {loading && !stats ? (
        <div className="branch-stats-loading">正在聚合无限子树统计…</div>
      ) : errMsg ? (
        <div className="branch-stats-error">{errMsg}</div>
      ) : stats ? (
        <div className="branch-stats-body">
          <div className="branch-stats-grid">
            <div className="branch-stat-cell">
              <span className="branch-stat-lbl">阅读材料</span>
              <strong className="branch-stat-val num">{stats.doc_count}</strong>
              <span className="branch-stat-sub num">
                文件夹 {stats.folder_count} · 概念 {stats.concept_count}
              </span>
            </div>
            <div className="branch-stat-cell">
              <span className="branch-stat-lbl">阅读队列状态</span>
              <strong className="branch-stat-val num">{stats.due_docs} 到期</strong>
              <span className="branch-stat-sub num">
                活跃 {stats.open_docs} · 已移出 {stats.done_docs} · 归档 {stats.archived_docs}
              </span>
            </div>
            <div className="branch-stat-cell">
              <span className="branch-stat-lbl">记忆卡片</span>
              <strong className="branch-stat-val num">{stats.total_cards}</strong>
              <span className="branch-stat-sub num">
                待复 {stats.due_cards} · 新卡 {stats.unseen_cards} · 成熟 {stats.mature_cards}
              </span>
            </div>
            <div className="branch-stat-cell">
              <span className="branch-stat-lbl">摘录与优先级</span>
              <strong className="branch-stat-val num">
                {stats.avg_priority !== null ? `均 P${Math.round(stats.avg_priority)}` : '—'}
              </strong>
              <span className="branch-stat-sub num">
                摘录 {stats.extract_count} 条 · 暂停 {stats.suspended_cards} 卡
              </span>
            </div>
          </div>

          <div className="branch-stats-meta num">
            <span>
              <BarChart3 size={12} strokeWidth={1.75} /> 平均稳定度{' '}
              {stats.avg_stability_days !== null ? `${stats.avg_stability_days.toFixed(1)} 天` : '—'}
            </span>
            <span>·</span>
            <span>
              累计精读 {stats.total_dwell_ms < 1000 ? '0 分钟' : fmtDuration(stats.total_dwell_ms)}
            </span>
            <span>·</span>
            <span>子树节点 {stats.total_nodes}</span>
            <span>·</span>
            <span>最大深度 L{stats.max_depth}</span>
          </div>

          <section className="branch-process-box" aria-label="Process Branch 批量治理">
            <div className="branch-process-head">
              <strong>
                <SlidersHorizontal size={12} strokeWidth={1.75} /> 处理分支 (Process Branch)
              </strong>
              <span className="muted-sm">递归作用于此分支下全部无限层级节点</span>
            </div>

            <div className="branch-process-row">
              <div className="branch-process-controls">
                <UiSegmentedControl<'spread' | 'uniform'>
                  value={prioMode}
                  onValueChange={setPrioMode}
                  aria-label="分支优先级策略"
                  options={[
                    { value: 'spread', label: '梯度分布' },
                    { value: 'uniform', label: '统一设定' },
                  ]}
                />
                <Stepper
                  label="起始优先级"
                  value={startPrio}
                  min={0}
                  max={100}
                  step={5}
                  format={(v) => `P${v}`}
                  onChange={setStartPrio}
                />
                {prioMode === 'spread' && (
                  <>
                    <span className="muted-sm">→</span>
                    <Stepper
                      label="末尾优先级"
                      value={endPrio}
                      min={0}
                      max={100}
                      step={5}
                      format={(v) => `P${v}`}
                      onChange={setEndPrio}
                    />
                  </>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || stats.doc_count === 0}
                onClick={() =>
                  void runBranchAction(
                    {
                      action: 'reprioritize',
                      mode: prioMode,
                      start_priority: startPrio,
                      end_priority: prioMode === 'spread' ? endPrio : startPrio,
                    },
                    prioMode === 'spread'
                      ? `已按梯度 P${startPrio}→P${endPrio} 重排分支优先级`
                      : `已统一设定分支优先级为 P${startPrio}`,
                  )
                }
              >
                应用优先级
              </button>
            </div>

            <div className="branch-process-row">
              <div className="branch-process-controls">
                <CalendarClock size={13} strokeWidth={1.75} />
                <span className="muted-sm">平滑摊平推迟</span>
                <Stepper
                  label="推迟天数"
                  value={postponeDays}
                  min={1}
                  max={90}
                  step={1}
                  format={(v) => `${v} 天`}
                  onChange={setPostponeDays}
                />
                <label className="branch-process-check">
                  <input
                    type="checkbox"
                    checked={includeCards}
                    onChange={(e) => setIncludeCards(e.target.checked)}
                  />
                  <span>同步顺延子卡片</span>
                </label>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || (stats.open_docs === 0 && (!includeCards || stats.total_cards === 0))}
                onClick={() =>
                  void runBranchAction(
                    {
                      action: 'postpone',
                      days: postponeDays,
                      spread: true,
                      include_cards: includeCards,
                    },
                    `已将分支平滑推迟 ${postponeDays} 天`,
                  )
                }
              >
                推迟分支
              </button>
            </div>

            <div className="branch-process-quick">
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || (stats.open_docs === 0 && stats.total_cards === 0)}
                title="将本分支所有活跃阅读文档与卡片立刻调入今日队列"
                onClick={() =>
                  void runBranchAction(
                    { action: 'advance', include_cards: includeCards },
                    '已将分支元素提前调入今日队列',
                  )
                }
              >
                <FastForward size={12} strokeWidth={1.75} />
                <span>提前调入</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || stats.open_docs === 0}
                title="将分支下全部阅读文档移出队列，保留正文与卡片"
                onClick={() => setConfirmDismiss(true)}
              >
                <CheckCircle2 size={12} strokeWidth={1.75} />
                <span>全部移出队列</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || (stats.done_docs === 0 && stats.archived_docs === 0)}
                title="将分支内已移出或归档的阅读文档重新恢复到渐进阅读队列"
                onClick={() =>
                  void runBranchAction({ action: 'restore' }, '已恢复分支文档至阅读队列')
                }
              >
                <RotateCcw size={12} strokeWidth={1.75} />
                <span>恢复队列</span>
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger is-danger"
                disabled={actionBusy || stats.total_cards === 0}
                title="清空分支下全部卡片复习履历并送回起跑线（卡片内容完整保留）"
                onClick={() => setConfirmReset(true)}
              >
                <span>重置卡片</span>
              </button>
            </div>
          </section>

          <div className="branch-stats-foot">
            <div className="branch-stats-foot-left">
              {onReviewBranch && (stats.total_cards > 0 || stats.open_docs > 0) && (
                <button
                  type="button"
                  className="btn btn-accent-solid"
                  onClick={() => {
                    onReviewBranch(stats.topic_id, stats.title);
                    onClose();
                  }}
                >
                  <Play size={12} strokeWidth={1.8} /> 复习此分支 ({stats.total_cards} 卡)
                </button>
              )}
              {onRandomTestBranch && stats.total_cards > 0 && (
                <button
                  type="button"
                  className="btn"
                  title="在此分支下随机抽测卡片 (F11)"
                  onClick={() => {
                    onRandomTestBranch(stats.topic_id, stats.title);
                    onClose();
                  }}
                >
                  <Shuffle size={12} strokeWidth={1.75} /> 随机抽测 (F11)
                </button>
              )}
            </div>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmDismiss && Boolean(stats)}
        title="将整个分支文档全部移出队列？"
        message={`将把「${stats?.title ?? ''}」及其下属全部 ${stats?.open_docs ?? 0} 篇活跃阅读文档移出队列。正文内容与关联卡片都会完整保留，随时可点击「恢复队列」还原。`}
        confirmLabel="确认全部移出"
        danger
        onClose={() => setConfirmDismiss(false)}
        onConfirm={() => {
          setConfirmDismiss(false);
          void runBranchAction({ action: 'dismiss' }, '已将分支文档全部移出队列');
        }}
      />

      <ConfirmDialog
        open={confirmReset && Boolean(stats)}
        title="重置本分支全部卡片的复习履历？"
        message={`将清空「${stats?.title ?? ''}」下全部 ${stats?.total_cards ?? 0} 张卡片的间隔、稳定性与记忆进度，送回新卡起点（卡片正文内容完整保留）。`}
        confirmLabel="确认重置全部卡片"
        danger
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          void runBranchAction({ action: 'reset_cards' }, '已重置分支内全部卡片复习履历');
        }}
      />
    </Dialog>
  );
}
