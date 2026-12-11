import {
  CheckCircle2,
  Circle,
  Lock,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { DAY_MS } from '../../../shared/constants.ts';
import {
  computeProtectedAutoPostpone,
  priorityFromTopPercent,
  rankPriorityQueue,
  type DailyPlanSlot,
} from '../../../shared/supermemo18.ts';
import type { IncrementalTask, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { prunePrefixedKeys, readStorageJson, STORAGE_KEYS } from '../../lib/storage.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  buildFlatHeadStyle,
  buildFlatSectionStyle,
  buildFlushTableCellStyle,
  buildHairlineListStyle,
  buildHairlineRowStyle,
  buildSectionStackStyle,
} from './outlineRhythm.ts';

export const DAILY_PLAN_KEY_PREFIX = STORAGE_KEYS.dailyPlanPrefix;
const DAILY_PLAN_RETENTION_DAYS = 14;
const DEFAULT_PLAN_BUDGET_MIN = 160;
const VALID_PLAN_FOCUSES: ReadonlySet<DailyPlanSlot['focus']> = new Set([
  'memory',
  'reading',
  'language',
  'synthesis',
]);

export function createDefaultPlanSlots(): DailyPlanSlot[] {
  return [
    { id: 'mem', label: '临界记忆流复习', focus: 'memory', fixed: true, plannedMin: 45, actualMin: 0, done: false },
    { id: 'read', label: '高优渐进阅读与摘录', focus: 'reading', fixed: false, plannedMin: 50, actualMin: 0, done: false },
    { id: 'lang', label: '语境精读与习词', focus: 'language', fixed: false, plannedMin: 30, actualMin: 0, done: false },
    { id: 'syn', label: '原子笔记与蒸馏整理', focus: 'synthesis', fixed: false, plannedMin: 35, actualMin: 0, done: false },
  ];
}

function isValidPlanSlot(raw: unknown): raw is DailyPlanSlot {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    s.id.length > 0 &&
    typeof s.label === 'string' &&
    s.label.length > 0 &&
    typeof s.focus === 'string' &&
    VALID_PLAN_FOCUSES.has(s.focus as DailyPlanSlot['focus']) &&
    typeof s.fixed === 'boolean' &&
    typeof s.plannedMin === 'number' &&
    Number.isFinite(s.plannedMin) &&
    s.plannedMin >= 0 &&
    typeof s.actualMin === 'number' &&
    Number.isFinite(s.actualMin) &&
    s.actualMin >= 0 &&
    typeof s.done === 'boolean'
  );
}

export function loadDailyPlan(key: string): { budgetMin: number; slots: DailyPlanSlot[] } {
  const fallback = { budgetMin: DEFAULT_PLAN_BUDGET_MIN, slots: createDefaultPlanSlots() };
  const parsed = readStorageJson<unknown>(key);
  if (!parsed || typeof parsed !== 'object') return fallback;
  const record = parsed as { budgetMin?: unknown; slots?: unknown };
  const budgetMin =
    typeof record.budgetMin === 'number' &&
    Number.isFinite(record.budgetMin) &&
    record.budgetMin >= 15 &&
    record.budgetMin <= 1440
      ? Math.round(record.budgetMin)
      : fallback.budgetMin;
  const validSlots = Array.isArray(record.slots)
    ? record.slots.filter(isValidPlanSlot).map((slot) => ({
        id: slot.id,
        label: slot.label,
        focus: slot.focus,
        fixed: slot.fixed,
        plannedMin: Math.round(slot.plannedMin),
        actualMin: Math.round(slot.actualMin),
        done: slot.done,
      }))
    : [];
  return {
    budgetMin,
    slots: validSlots.length > 0 ? validSlots : fallback.slots,
  };
}

export function pruneStaleDailyPlans(nowMs = Date.now(), maxAgeDays = DAILY_PLAN_RETENTION_DAYS): void {
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;
  prunePrefixedKeys(DAILY_PLAN_KEY_PREFIX, (k) => {
    const datePart = k.slice(DAILY_PLAN_KEY_PREFIX.length);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
    if (!match) return false;
    const keyDateMs = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
    ).getTime();
    return Number.isFinite(keyDateMs) && keyDateMs >= cutoffMs;
  });
}

export interface PlannerDailyTabProps {
  topics: Topic[];
  tasks: IncrementalTask[];
  setTasks: Dispatch<SetStateAction<IncrementalTask[]>>;
  openTasksCount: number;
  planBudgetMin: number;
  planSlots: DailyPlanSlot[];
  activeSlotId: string | null;
  activeSlotSec: number;
  onPlanBudgetChange: (nextBudget: number) => void;
  onToggleSlotFixed: (slotId: string) => void;
  onToggleSlotTimer: (slotId: string) => void;
  onCompletePlanSlot: (slotId: string) => void;
  onResetPlan: () => void;
  protectTopPercent: number;
  onProtectTopPercentChange: (next: number) => void;
  onRunAutoQueue: () => Promise<void>;
  onOpenTopic: (topicId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function PlannerDailyTab({
  topics,
  tasks,
  setTasks,
  openTasksCount,
  planBudgetMin,
  planSlots,
  activeSlotId,
  activeSlotSec,
  onPlanBudgetChange,
  onToggleSlotFixed,
  onToggleSlotTimer,
  onCompletePlanSlot,
  onResetPlan,
  protectTopPercent,
  onProtectTopPercentChange,
  onRunAutoQueue,
  onOpenTopic,
  onRefreshSnapshot,
  toast,
}: PlannerDailyTabProps) {
  const [confirmResetPlanOpen, setConfirmResetPlanOpen] = useState(false);
  const [deleteTaskTarget, setDeleteTaskTarget] = useState<IncrementalTask | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskValue, setTaskValue] = useState(80);
  const [taskMin, setTaskMin] = useState(25);
  const [pqBusyId, setPqBusyId] = useState<string | null>(null);

  const rankedQueue = useMemo(
    () => rankPriorityQueue(topics, protectTopPercent),
    [protectTopPercent, topics],
  );

  const postponePreview = useMemo(
    () => computeProtectedAutoPostpone(topics, { protectTopPercent }),
    [protectTopPercent, topics],
  );

  const postponedDaysById = useMemo(
    () => new Map(postponePreview.postponedItems.map((item) => [item.topicId, item.postponeDays])),
    [postponePreview],
  );

  const handleSetTopicTopPercent = async (topicId: string, topPct: number) => {
    setPqBusyId(topicId);
    try {
      const nextPriority = priorityFromTopPercent(topPct);
      await api.updateTopic(topicId, { priority: nextPriority });
      await onRefreshSnapshot();
      toast(`已调整至 Top ${topPct}%（P${nextPriority}）`);
    } catch (err: unknown) {
      toast(errorMessage(err, '调整优先级失败'), true);
    } finally {
      setPqBusyId(null);
    }
  };

  const handleCreateTask = async () => {
    if (!taskTitle.trim()) return;
    try {
      const created = await api.createTask({
        title: taskTitle.trim(),
        value_score: taskValue,
        time_min: taskMin,
      });
      setTasks((prev) => [created, ...prev].sort((a, b) => b.ratio - a.ratio));
      setTaskTitle('');
      toast('已加入渐进任务表（按 Value / Time 自动排序）');
    } catch (err: unknown) {
      toast(errorMessage(err, '创建任务失败'), true);
    }
  };

  const visibleQueueRows = rankedQueue.slice(0, 10);

  return (
    <div className="planner-tab-stack" style={buildSectionStackStyle()}>
      <section className="planner-flat-section" aria-label="今日比例时间块" style={buildFlatSectionStyle(0)}>
        <div className="planner-flat-head" style={buildFlatHeadStyle()}>
          <div className="planner-flat-title">
            <h3>今日比例时间块</h3>
            <p className="adv-muted">提前完成或超时后，剩余弹性块自动按比例分配今日预算</p>
          </div>
          <div className="adv-control-row">
            <div className="planner-field">
              <span className="planner-field-lbl">总预算</span>
              <Stepper
                label="今日学习预算(分钟)"
                value={planBudgetMin}
                min={60}
                max={360}
                step={15}
                format={(v) => `${v}m`}
                onChange={onPlanBudgetChange}
              />
            </div>
            <button
              type="button"
              className="icon-btn"
              title="重置今日计划"
              aria-label="重置今日计划"
              onClick={() => setConfirmResetPlanOpen(true)}
            >
              <RotateCcw size={13} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="planner-hairline-list" style={buildHairlineListStyle()}>
          {planSlots.map((slot, slotIdx) => {
            const isRunning = activeSlotId === slot.id;
            const liveMin = Math.floor(activeSlotSec / 60);
            const liveSec = activeSlotSec % 60;
            return (
              <div
                key={slot.id}
                className={`planner-hairline-row sm18-plan-row${slot.done ? ' is-done' : ''}${isRunning ? ' is-running' : ''}`}
                style={buildHairlineRowStyle(slotIdx, planSlots.length, { isRunning })}
              >
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`标记「${slot.label}」完成并重平衡`}
                  onClick={() => onCompletePlanSlot(slot.id)}
                >
                  {slot.done ? (
                    <CheckCircle2 size={15} strokeWidth={1.75} className="adv-emerald" />
                  ) : (
                    <Circle size={15} strokeWidth={1.75} />
                  )}
                </button>
                <div className="sm18-plan-main">
                  <strong>{slot.label}</strong>
                  <span className="adv-muted mono tabular-nums">
                    {slot.done
                      ? `实耗 ${slot.actualMin}m（原计划 ${slot.plannedMin}m）`
                      : isRunning
                        ? `计时中 ${String(liveMin).padStart(2, '0')}:${String(liveSec).padStart(2, '0')} · 目标 ${slot.plannedMin}m`
                        : `${slot.fixed ? '固定块' : '弹性块'} · 分配 ${slot.plannedMin}m${slot.actualMin > 0 ? `（已计 ${slot.actualMin}m）` : ''}`}
                  </span>
                </div>
                <div className="adv-control-row">
                  {!slot.done && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={slot.fixed ? '切换为弹性块（参与自动重平衡）' : '锁定为固定时间块'}
                        onClick={() => onToggleSlotFixed(slot.id)}
                      >
                        {slot.fixed ? <Lock size={11} strokeWidth={1.75} /> : <SlidersHorizontal size={11} strokeWidth={1.75} />}
                        <span>{slot.fixed ? '固定' : '弹性'}</span>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm${isRunning ? ' is-on' : ''}`}
                        onClick={() => onToggleSlotTimer(slot.id)}
                      >
                        {isRunning ? <Pause size={11} strokeWidth={1.75} /> : <Play size={11} strokeWidth={1.75} />}
                        <span>{isRunning ? '暂停' : '计时'}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="planner-flat-section" aria-label="渐进任务表" style={buildFlatSectionStyle(1)}>
        <div className="planner-flat-head" style={buildFlatHeadStyle()}>
          <div className="planner-flat-title">
            <h3>渐进任务表</h3>
            <p className="adv-muted num">按单位时间价值排序 · 当前 {openTasksCount} 项待办</p>
          </div>
        </div>

        <div className="planner-inline-form">
          <input
            type="text"
            className="adv-input"
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && taskTitle.trim()) {
                e.preventDefault();
                void handleCreateTask();
              }
            }}
            placeholder="输入学习或研究任务…"
          />
          <div className="adv-control-row">
            <div className="planner-field">
              <span className="planner-field-lbl">价值</span>
              <Stepper label="价值" value={taskValue} min={10} max={100} step={5} onChange={setTaskValue} />
            </div>
            <div className="planner-field">
              <span className="planner-field-lbl">耗时(m)</span>
              <Stepper label="耗时(m)" value={taskMin} min={5} max={240} step={5} onChange={setTaskMin} />
            </div>
            <button
              type="button"
              className="btn btn-sm btn-solid"
              disabled={!taskTitle.trim()}
              onClick={() => void handleCreateTask()}
            >
              <Plus size={13} strokeWidth={1.75} />
              <span>入队</span>
            </button>
          </div>
        </div>

        {tasks.length === 0 ? (
          <div className="adv-empty-mini">
            按单位时间价值自动优先排列任务，先做性价比最高的知识产出。
          </div>
        ) : (
          <div className="planner-hairline-list" style={buildHairlineListStyle()}>
            {tasks.map((t, taskIdx) => (
              <div
                key={t.id}
                className={`planner-hairline-row planner-task-row${t.status === 'done' ? ' is-done' : ''}`}
                style={buildHairlineRowStyle(taskIdx, tasks.length)}
              >
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="切换完成状态"
                  onClick={() => {
                    const nextStatus = t.status === 'done' ? 'open' : 'done';
                    void api.updateTask(t.id, { status: nextStatus }).then((updated) => {
                      setTasks((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
                    });
                  }}
                >
                  {t.status === 'done' ? (
                    <CheckCircle2 size={15} strokeWidth={1.75} className="adv-emerald" />
                  ) : (
                    <Circle size={15} strokeWidth={1.75} />
                  )}
                </button>
                <div className="planner-task-main">
                  <div className="adv-list-item-title">{t.title}</div>
                  <div className="adv-muted num">
                    价值 {t.value_score} · 耗时 {t.time_min}m · 性价比 {t.ratio}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn is-danger"
                  aria-label="删除任务"
                  onClick={() => setDeleteTaskTarget(t)}
                >
                  <Trash2 size={13} strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="planner-flat-section" aria-label="优先级队列与保护性自动延迟" style={buildFlatSectionStyle(2)}>
        <div className="planner-flat-head" style={buildFlatHeadStyle()}>
          <div className="planner-flat-title">
            <h3>优先级队列与保护性自动延迟</h3>
            <p className="planner-meta-line mono tabular-nums">
              <span>在读 {postponePreview.totalOpen} 篇</span>
              <span>·</span>
              <span>到期 {postponePreview.dueCount} 篇</span>
              <span>·</span>
              <span>核心保护 {postponePreview.protectedCount} 篇</span>
              <span>·</span>
              <span>预计后移 {postponePreview.postponedItems.length} 篇</span>
            </p>
          </div>
          <div className="adv-control-row">
            <div className="planner-field">
              <span className="planner-field-lbl">高优保护线</span>
              <Stepper
                label="高优保护比例"
                value={protectTopPercent}
                min={10}
                max={80}
                step={5}
                format={(v) => `Top ${v}%`}
                onChange={onProtectTopPercentChange}
              />
            </div>
            <button type="button" className="btn btn-sm btn-solid" onClick={() => void onRunAutoQueue()}>
              <ShieldCheck size={13} strokeWidth={1.75} />
              <span>执行自动延迟</span>
            </button>
          </div>
        </div>

        {rankedQueue.length === 0 ? (
          <div className="adv-empty-mini">
            暂无开放中的渐进阅读材料。通过「+ 入库」导入文章后，将在此自动按优先级队列排序。
          </div>
        ) : (
          <div
            className="sm18-pq-table-wrap"
            style={{
              borderTop: 'none',
              borderRight: 'none',
              borderBottom: 'none',
              borderLeft: 'none',
              borderRadius: 0,
              background: 'transparent',
            }}
          >
            <table className="sm18-pq-table">
              <thead>
                <tr>
                  <th style={buildFlushTableCellStyle(0, 6, false)}>排位</th>
                  <th style={buildFlushTableCellStyle(1, 6, false)}>队列百分位</th>
                  <th style={buildFlushTableCellStyle(2, 6, false)}>阅读材料</th>
                  <th style={buildFlushTableCellStyle(3, 6, false)}>P值 / AF</th>
                  <th style={buildFlushTableCellStyle(4, 6, false)}>状态</th>
                  <th style={buildFlushTableCellStyle(5, 6, false)}>快速调位</th>
                </tr>
              </thead>
              <tbody>
                {visibleQueueRows.map((row, rowIdx) => {
                  const isLastRow = rowIdx === visibleQueueRows.length - 1;
                  return (
                    <tr key={row.topic.id}>
                      <td className="mono tabular-nums" style={buildFlushTableCellStyle(0, 6, isLastRow)}>#{row.rank}</td>
                      <td className="mono tabular-nums" style={buildFlushTableCellStyle(1, 6, isLastRow)}>
                        <span className={`sm18-tier-text is-${row.tier}`}>
                          Top {row.topPercent.toFixed(0)}%
                        </span>
                      </td>
                      <td style={buildFlushTableCellStyle(2, 6, isLastRow)}>
                        <button
                          type="button"
                          className="btn-link sm18-pq-title"
                          onClick={() => onOpenTopic(row.topic.id)}
                        >
                          {row.topic.title}
                        </button>
                      </td>
                      <td className="mono tabular-nums" style={buildFlushTableCellStyle(3, 6, isLastRow)}>
                        P{row.topic.priority} · AF {row.topic.a_factor.toFixed(1)}
                      </td>
                      <td className="mono tabular-nums" style={buildFlushTableCellStyle(4, 6, isLastRow)}>
                        {postponedDaysById.has(row.topic.id)
                          ? `将后移 +${postponedDaysById.get(row.topic.id)}d`
                          : row.tier === 'protected'
                            ? row.isDue
                              ? '核心保护 · 到期'
                              : '核心保护'
                            : row.isDue
                              ? '今日配额'
                              : '排期中'}
                      </td>
                      <td style={buildFlushTableCellStyle(5, 6, isLastRow)}>
                        <div className="adv-control-row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={pqBusyId === row.topic.id || row.topPercent <= 10}
                            onClick={() => void handleSetTopicTopPercent(row.topic.id, 5)}
                          >
                            提至 Top 5%
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={pqBusyId === row.topic.id || row.topPercent >= 65}
                            onClick={() => void handleSetTopicTopPercent(row.topic.id, 70)}
                          >
                            降至缓冲
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={confirmResetPlanOpen}
        title="重置今日计划"
        message="确定要重置今日所有时间块的计时与完成状态吗？将恢复为默认的四段比例时间块分配。"
        confirmLabel="确认重置"
        danger
        onConfirm={() => {
          onResetPlan();
        }}
        onClose={() => setConfirmResetPlanOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(deleteTaskTarget)}
        title="删除渐进任务"
        message={
          deleteTaskTarget ? (
            <>
              确定要删除任务「<strong>{deleteTaskTarget.title}</strong>」吗？此操作无法撤销。
            </>
          ) : null
        }
        confirmLabel="确认删除"
        danger
        onConfirm={async () => {
          if (!deleteTaskTarget) return;
          const targetId = deleteTaskTarget.id;
          try {
            await api.deleteTask(targetId);
            setTasks((prev) => prev.filter((x) => x.id !== targetId));
            toast('已删除渐进任务');
          } catch (err: unknown) {
            toast(errorMessage(err, '删除任务失败'), true);
          }
        }}
        onClose={() => setDeleteTaskTarget(null)}
      />
    </div>
  );
}
