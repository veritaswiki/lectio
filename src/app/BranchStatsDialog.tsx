import { BarChart3, CalendarClock, CheckCircle2, FastForward, Play, RotateCcw, Shuffle, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BranchActionKind, TopicBranchStats } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { ConfirmDialog, Dialog } from '../ui/Dialog.tsx';
import { errorMessage, fmtDuration } from '../ui/Formatters.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';
import { Stepper } from '../ui/Stepper.tsx';
import type { ToastFn } from '../ui/Toast.tsx';
import {
  type BranchConfirmKind,
  buildBranchActionPayload,
  buildBranchStatCards,
  computeBranchActionDisabled,
  formatBranchActionToast,
  getBranchConfirmSpec,
} from './branchStatsModel.ts';

export interface BranchStatsDialogProps {
  topicId: string | null;
  topicTitle?: string;
  onClose: () => void;
  onReviewBranch?: (topicId: string, title: string) => void;
  onRandomTestBranch?: (topicId: string, title: string) => void;
  onMutated?: () => Promise<unknown> | void;
  toast?: ToastFn;
}

interface QuickActionDef {
  kind: 'advance' | 'dismiss' | 'restore' | 'reset_cards';
  label: string;
  title: string;
  className: string;
  icon?: ReactNode;
  confirm?: BranchConfirmKind;
  successLabel: string;
}

const PRIO_MODE_OPTIONS: Array<{ value: 'spread' | 'uniform'; label: string }> = [
  { value: 'spread', label: '梯度分布' },
  { value: 'uniform', label: '统一设定' },
];

const QUICK_ACTIONS: readonly QuickActionDef[] = [
  { kind: 'advance', label: '提前调入', title: '将本分支所有活跃阅读文档与卡片立刻调入今日队列', className: 'btn btn-sm', icon: <FastForward size={12} strokeWidth={1.75} />, successLabel: '已将分支元素提前调入今日队列' },
  { kind: 'dismiss', label: '全部移出队列', title: '将分支下全部阅读文档移出队列，保留正文与卡片', className: 'btn btn-sm', icon: <CheckCircle2 size={12} strokeWidth={1.75} />, confirm: 'dismiss', successLabel: '已将分支文档全部移出队列' },
  { kind: 'restore', label: '恢复队列', title: '将分支内已移出或归档的阅读文档重新恢复到渐进阅读队列', className: 'btn btn-sm', icon: <RotateCcw size={12} strokeWidth={1.75} />, successLabel: '已恢复分支文档至阅读队列' },
  { kind: 'reset_cards', label: '重置卡片', title: '清空分支下全部卡片复习履历并送回起跑线（卡片内容完整保留）', className: 'btn btn-sm btn-danger is-danger', confirm: 'reset_cards', successLabel: '已重置分支内全部卡片复习履历' },
];

export function BranchStatsDialog({
  topicId, topicTitle, onClose, onReviewBranch, onRandomTestBranch, onMutated, toast,
}: BranchStatsDialogProps) {
  const [stats, setStats] = useState<TopicBranchStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [prioMode, setPrioMode] = useState<'uniform' | 'spread'>('spread');
  const [startPrio, setStartPrio] = useState(85);
  const [endPrio, setEndPrio] = useState(45);
  const [postponeDays, setPostponeDays] = useState(5);
  const [includeCards, setIncludeCards] = useState(true);
  const [confirmKind, setConfirmKind] = useState<BranchConfirmKind | null>(null);
  const loadSeqRef = useRef(0);
  const activeTopicRef = useRef<string | null>(topicId);
  activeTopicRef.current = topicId;

  const loadStats = useCallback(async (id: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrMsg(null);
    try {
      const res = await api.getTopicBranchStats(id);
      if (loadSeqRef.current === seq) setStats(res);
    } catch (err: unknown) {
      if (loadSeqRef.current === seq) setErrMsg(errorMessage(err, '加载分支统计失败'));
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setConfirmKind(null);
    if (!topicId) {
      loadSeqRef.current += 1;
      setStats(null);
      setErrMsg(null);
      setLoading(false);
      return;
    }
    setStats(null);
    void loadStats(topicId);
    return () => { loadSeqRef.current += 1; };
  }, [loadStats, topicId]);

  const runBranchAction = async (kind: BranchActionKind, successLabel: string) => {
    if (!topicId || actionBusy) return;
    const targetId = topicId;
    setActionBusy(true);
    setConfirmKind(null);
    try {
      const payload = buildBranchActionPayload(kind, { prioMode, startPrio, endPrio, postponeDays, includeCards });
      const res = await api.executeTopicBranchAction(targetId, payload);
      if (activeTopicRef.current === targetId) await loadStats(targetId);
      await onMutated?.();
      toast?.(formatBranchActionToast(successLabel, res));
    } catch (err: unknown) {
      const msg = errorMessage(err, '执行分支治理操作失败');
      if (toast) toast(msg, true);
      else if (activeTopicRef.current === targetId) setErrMsg(msg);
    } finally {
      if (activeTopicRef.current === targetId) setActionBusy(false);
    }
  };

  const statCells = useMemo(() => (stats ? buildBranchStatCards(stats) : []), [stats]);
  const disabled = useMemo(() => computeBranchActionDisabled(stats, actionBusy, includeCards), [stats, actionBusy, includeCards]);
  const confirmSpec = useMemo(() => getBranchConfirmSpec(confirmKind, stats), [confirmKind, stats]);
  const title = stats?.title ?? topicTitle ?? '分支统计与治理';

  return (
    <Dialog
      open={topicId !== null}
      onClose={confirmKind ? () => setConfirmKind(null) : onClose}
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
            {statCells.map((cell) => (
              <div key={cell.id} className="branch-stat-cell">
                <span className="branch-stat-lbl">{cell.label}</span>
                <strong className="branch-stat-val num">{cell.value}</strong>
                <span className="branch-stat-sub num">{cell.sub}</span>
              </div>
            ))}
          </div>

          <div className="branch-stats-meta num">
            <span><BarChart3 size={12} strokeWidth={1.75} /> 平均稳定度 {stats.avg_stability_days !== null ? `${stats.avg_stability_days.toFixed(1)} 天` : '—'}</span>
            <span>·</span>
            <span>累计精读 {stats.total_dwell_ms < 1000 ? '0 分钟' : fmtDuration(stats.total_dwell_ms)}</span>
            <span>·</span>
            <span>子树节点 {stats.total_nodes}</span>
            <span>·</span>
            <span>最大深度 L{stats.max_depth}</span>
          </div>

          <section className="branch-process-box" aria-label="Process Branch 批量治理">
            <div className="branch-process-head">
              <strong><SlidersHorizontal size={12} strokeWidth={1.75} /> 处理分支 (Process Branch)</strong>
              <span className="muted-sm">递归作用于此分支下全部无限层级节点</span>
            </div>

            <div className="branch-process-row">
              <div className="branch-process-controls">
                <UiSegmentedControl<'spread' | 'uniform'> value={prioMode} onValueChange={setPrioMode} aria-label="分支优先级策略" options={PRIO_MODE_OPTIONS} />
                <Stepper label="起始优先级" value={startPrio} min={0} max={100} step={5} format={(v) => `P${v}`} onChange={setStartPrio} />
                {prioMode === 'spread' && (
                  <>
                    <span className="muted-sm">→</span>
                    <Stepper label="末尾优先级" value={endPrio} min={0} max={100} step={5} format={(v) => `P${v}`} onChange={setEndPrio} />
                  </>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={disabled.reprioritize}
                onClick={() => void runBranchAction('reprioritize', prioMode === 'spread' ? `已按梯度 P${startPrio}→P${endPrio} 重排分支优先级` : `已统一设定分支优先级为 P${startPrio}`)}
              >
                应用优先级
              </button>
            </div>

            <div className="branch-process-row">
              <div className="branch-process-controls">
                <CalendarClock size={13} strokeWidth={1.75} />
                <span className="muted-sm">平滑摊平推迟</span>
                <Stepper label="推迟天数" value={postponeDays} min={1} max={90} step={1} format={(v) => `${v} 天`} onChange={setPostponeDays} />
                <label className="branch-process-check">
                  <input type="checkbox" checked={includeCards} onChange={(e) => setIncludeCards(e.target.checked)} />
                  <span>同步顺延子卡片</span>
                </label>
              </div>
              <button type="button" className="btn btn-sm" disabled={disabled.postpone} onClick={() => void runBranchAction('postpone', `已将分支平滑推迟 ${postponeDays} 天`)}>
                推迟分支
              </button>
            </div>

            <div className="branch-process-quick">
              {QUICK_ACTIONS.map((act) => (
                <button key={act.kind} type="button" className={act.className} disabled={disabled[act.kind]} title={act.title} onClick={() => (act.confirm ? setConfirmKind(act.confirm) : void runBranchAction(act.kind, act.successLabel))}>
                  {act.icon}
                  <span>{act.label}</span>
                </button>
              ))}
            </div>
          </section>

          <div className="branch-stats-foot">
            <div className="branch-stats-foot-left">
              {onReviewBranch && (stats.total_cards > 0 || stats.open_docs > 0) && (
                <button type="button" className="btn btn-accent-solid" onClick={() => { onReviewBranch(stats.topic_id, stats.title); onClose(); }}>
                  <Play size={12} strokeWidth={1.8} /> 复习此分支 ({stats.total_cards} 卡)
                </button>
              )}
              {onRandomTestBranch && stats.total_cards > 0 && (
                <button type="button" className="btn" title="在此分支下随机抽测卡片 (F11)" onClick={() => { onRandomTestBranch(stats.topic_id, stats.title); onClose(); }}>
                  <Shuffle size={12} strokeWidth={1.75} /> 随机抽测 (F11)
                </button>
              )}
            </div>
            <button type="button" className="btn" onClick={onClose}>关闭</button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmSpec !== null}
        title={confirmSpec?.title ?? ''}
        message={confirmSpec?.message ?? ''}
        confirmLabel={confirmSpec?.confirmLabel ?? ''}
        danger
        onClose={() => setConfirmKind(null)}
        onConfirm={() => { if (confirmSpec) void runBranchAction(confirmSpec.kind, confirmSpec.successLabel); }}
      />
    </Dialog>
  );
}
