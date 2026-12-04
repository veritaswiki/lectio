import { CheckCircle2, FolderTree, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Topic, TopicStatus } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { ConfirmDialog, Dialog } from '../ui/Dialog.tsx';
import { errorMessage, fmtIntervalDays, pct } from '../ui/Formatters.ts';
import { Stepper } from '../ui/Stepper.tsx';
import type { ToastFn } from '../ui/Toast.tsx';

export type ElementParametersTarget =
  | { kind: 'topic'; topic: Topic }
  | { kind: 'card'; card: Card };

export interface ElementParametersDialogProps {
  target: ElementParametersTarget | null;
  topics: Topic[];
  onClose: () => void;
  onMutated: () => Promise<unknown>;
  toast: ToastFn;
}

function collectDescendantIds(topics: Topic[], rootId: string): Set<string> {
  const childrenMap = new Map<string, string[]>();
  for (const t of topics) {
    if (!t.parent_id) continue;
    const list = childrenMap.get(t.parent_id) ?? [];
    list.push(t.id);
    childrenMap.set(t.parent_id, list);
  }
  const blocked = new Set<string>([rootId]);
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const childId of childrenMap.get(cur) ?? []) {
      if (!blocked.has(childId)) {
        blocked.add(childId);
        stack.push(childId);
      }
    }
  }
  return blocked;
}

function buildTopicPathLabel(topicId: string, byId: Map<string, Topic>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = topicId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const t = byId.get(cur);
    if (!t) break;
    parts.unshift(t.title);
    cur = t.parent_id;
  }
  return parts.join(' / ');
}

export function ElementParametersDialog({
  target,
  topics,
  onClose,
  onMutated,
  toast,
}: ElementParametersDialogProps) {
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'done-topic' | 'forget-card' | null>(null);

  // Topic fields
  const [priority, setPriority] = useState(75);
  const [aFactor, setAFactor] = useState(1.8);
  const [intervalDays, setIntervalDays] = useState(1);
  const [reference, setReference] = useState('');
  const [status, setStatus] = useState<TopicStatus>('open');
  const [isConcept, setIsConcept] = useState(false);
  const [parentId, setParentId] = useState<string>('');

  // Card fields
  const [cardScheduleDays, setCardScheduleDays] = useState(1);
  const [cardSuspended, setCardSuspended] = useState(false);

  useEffect(() => {
    setConfirmAction(null);
    if (!target) return;
    if (target.kind === 'topic') {
      const t = target.topic;
      setPriority(Math.round(t.priority));
      setAFactor(Number(t.a_factor.toFixed(2)));
      setIntervalDays(Math.max(1, Math.round(t.interval_days)));
      setReference(t.reference ?? '');
      setStatus(t.status);
      setIsConcept(Boolean(t.is_concept));
      setParentId(t.parent_id ?? '');
    } else {
      const c = target.card;
      setParentId(c.topic_id ?? '');
      setCardScheduleDays(Math.max(1, Math.round(c.stability ?? c.rwkv_interval_days ?? 1)));
      setCardSuspended(Boolean(c.suspended));
    }
  }, [target]);

  const parentOptions = useMemo(() => {
    const byId = new Map(topics.map((t) => [t.id, t]));
    const blocked =
      target?.kind === 'topic' ? collectDescendantIds(topics, target.topic.id) : new Set<string>();
    return topics
      .filter((t) => !blocked.has(t.id))
      .map((t) => ({
        id: t.id,
        label: `${t.is_folder ? '[目录] ' : ''}${buildTopicPathLabel(t.id, byId)}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }, [target, topics]);

  const lastTargetRef = useRef<ElementParametersTarget | null>(null);
  if (target) lastTargetRef.current = target;
  const activeTarget = target ?? lastTargetRef.current;

  if (!activeTarget) return null;

  const topPercent = Math.max(0, Math.min(100, 100 - priority));

  const handleSaveTopic = async () => {
    if (!target || target.kind !== 'topic' || busy) return;
    setBusy(true);
    try {
      await api.updateTopic(target.topic.id, {
        priority,
        a_factor: aFactor,
        interval_days: intervalDays,
        reference,
        status,
        is_concept: isConcept ? 1 : 0,
        parent_id: parentId || null,
      });
      await onMutated();
      toast('已保存元素参数');
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '保存元素参数失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const handleDoneTopic = async () => {
    if (!target || target.kind !== 'topic' || busy) return;
    setBusy(true);
    try {
      const res = await api.completeTopicDone(target.topic.id);
      await onMutated();
      toast(
        `已消化清空「${target.topic.title}」正文并移出队列（完整保留 ${res.preserved_children} 个子主题与 ${res.preserved_cards} 张子卡）`,
      );
      setConfirmAction(null);
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '执行消化清空失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCard = async () => {
    if (!target || target.kind !== 'card' || busy) return;
    setBusy(true);
    try {
      const card = target.card;
      const nextTopicId = parentId || null;
      await api.updateCard(card.id, {
        suspended: cardSuspended ? 1 : 0,
        topic_id: nextTopicId,
      });
      const currentDays = Math.max(1, Math.round(card.stability ?? card.rwkv_interval_days ?? 1));
      if (cardScheduleDays !== currentDays) {
        await api.scheduleCard(card.id, cardScheduleDays);
      }
      await onMutated();
      toast('已更新卡片元素参数与归属位置');
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '更新卡片参数失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const handleResetCard = async () => {
    if (!target || target.kind !== 'card' || busy) return;
    setBusy(true);
    try {
      await api.forgetCard(target.card.id);
      await onMutated();
      toast(`已重置卡片 #${target.card.numeric_id} 的全部复习履历（保留正反面，作为新卡重学）`);
      setConfirmAction(null);
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '重置卡片履历失败'), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={Boolean(target)}
        onClose={confirmAction ? () => setConfirmAction(null) : onClose}
        title={
          activeTarget.kind === 'topic'
            ? `元素参数 · ${activeTarget.topic.title}`
            : `卡片元素参数 · #${activeTarget.card.numeric_id}`
        }
        subtitle="调整优先级、扩展因子、间隔、状态与知识树归属"
        size="md"
      >
        {activeTarget.kind === 'topic' ? (
          <div className="sm-params-body">
            <div className="sm-params-grid">
              <div className="sm-params-field">
                <label className="sm-params-lbl">
                  <span>优先级 Priority</span>
                  <span className="mono tabular-nums">
                    P{priority} · Top {topPercent}%
                  </span>
                </label>
                <Stepper
                  label="优先级"
                  value={priority}
                  min={0}
                  max={100}
                  step={5}
                  format={(v) => `P${v} (Top ${100 - v}%)`}
                  onChange={setPriority}
                />
              </div>

              <div className="sm-params-field">
                <label className="sm-params-lbl">
                  <span>A-Factor 扩张乘子</span>
                  <span className="mono tabular-nums">{aFactor.toFixed(1)}×</span>
                </label>
                <Stepper
                  label="A-Factor"
                  value={Math.round(aFactor * 10)}
                  min={12}
                  max={50}
                  step={1}
                  format={(v) => `${(v / 10).toFixed(1)}×`}
                  onChange={(v) => setAFactor(Number((v / 10).toFixed(1)))}
                />
              </div>

              <div className="sm-params-field">
                <label className="sm-params-lbl">
                  <span>下次阅读间隔（天）</span>
                  <span className="mono tabular-nums">{intervalDays} 天</span>
                </label>
                <Stepper
                  label="间隔天数"
                  value={intervalDays}
                  min={1}
                  max={3650}
                  step={1}
                  format={(v) => `${v} 天`}
                  onChange={setIntervalDays}
                />
              </div>

              <div className="sm-params-field">
                <label className="sm-params-lbl">
                  <span>队列状态 Status</span>
                </label>
                <select
                  className="text-in"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TopicStatus)}
                >
                  <option value="open">活跃队列 (Active)</option>
                  <option value="done">已移出队列 (Dismissed / Done)</option>
                  <option value="archived">归档 (Archived)</option>
                </select>
              </div>
            </div>

            <div className="sm-params-field">
              <label className="sm-params-lbl">
                <span>
                  <FolderTree size={12} strokeWidth={1.75} /> 所属父级节点（支持无限层级移动）
                </span>
              </label>
              <select
                className="text-in"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
              >
                <option value="">知识树根目录 (Root)</option>
                {parentOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm-params-field">
              <label className="sm-params-lbl">
                <span>出处引用 Reference (Alt+Q)</span>
              </label>
              <input
                type="text"
                className="text-in"
                value={reference}
                placeholder="作者 / 书名 / URL / 页码…"
                onChange={(e) => setReference(e.target.value)}
              />
            </div>

            <label className="sm-params-check">
              <input
                type="checkbox"
                checked={isConcept}
                onChange={(e) => setIsConcept(e.target.checked)}
              />
              <span>标记为概念节点</span>
            </label>

            <div className="sm-params-foot">
              {!activeTarget.topic.is_folder && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger is-danger-ghost is-danger"
                  disabled={busy}
                  title="消化清空：移出阅读队列并清空已消化正文，完整保留所有下级摘录与卡片"
                  onClick={() => setConfirmAction('done-topic')}
                >
                  <CheckCircle2 size={12} strokeWidth={1.75} />
                  <span>消化清空</span>
                </button>
              )}
              <div className="sm-params-foot-right">
                <button type="button" className="btn btn-sm" onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-accent-solid"
                  disabled={busy}
                  onClick={() => void handleSaveTopic()}
                >
                  <SlidersHorizontal size={12} strokeWidth={1.75} />
                  <span>{busy ? '保存中…' : '保存参数'}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="sm-params-body">
            <div className="sm-params-stats mono tabular-nums">
              <div>
                <small>稳定度 S</small>
                <strong>{fmtIntervalDays(activeTarget.card.stability)}</strong>
              </div>
              <div>
                <small>难度 D</small>
                <strong>
                  {activeTarget.card.difficulty !== null ? activeTarget.card.difficulty.toFixed(2) : '-'}
                </strong>
              </div>
              <div>
                <small>实时提取率 R</small>
                <strong>
                  {activeTarget.card.reps === 0
                    ? '新卡'
                    : pct(activeTarget.card.rwkv_recall ?? activeTarget.card.fsrs_retrievability)}
                </strong>
              </div>
              <div>
                <small>复习 / 遗忘</small>
                <strong>
                  {activeTarget.card.reps} / {activeTarget.card.lapses}
                </strong>
              </div>
            </div>

            <div className="sm-params-field">
              <label className="sm-params-lbl">
                <span>
                  <FolderTree size={12} strokeWidth={1.75} /> 挂接至知识树节点（无限层级归属）
                </span>
              </label>
              <select
                className="text-in"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
              >
                <option value="">未挂接父主题</option>
                {parentOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm-params-field">
              <label className="sm-params-lbl">
                <span>非破坏性重排间隔（Schedule · 天）</span>
                <span className="mono tabular-nums">{cardScheduleDays} 天</span>
              </label>
              <Stepper
                label="重排天数"
                value={cardScheduleDays}
                min={1}
                max={3650}
                step={1}
                format={(v) => `${v} 天`}
                onChange={setCardScheduleDays}
              />
            </div>

            <label className="sm-params-check">
              <input
                type="checkbox"
                checked={cardSuspended}
                onChange={(e) => setCardSuspended(e.target.checked)}
              />
              <span>搁置 / 暂停此卡片（Dismiss · 移出复习流但保留卡片）</span>
            </label>

            <div className="sm-params-foot">
              <button
                type="button"
                className="btn btn-sm btn-danger is-danger-ghost is-danger"
                disabled={busy}
                title="Forget / 重置：清空复习履历并保留正反面，当新卡重学"
                onClick={() => setConfirmAction('forget-card')}
              >
                <RotateCcw size={12} strokeWidth={1.75} />
                <span>重置履历 (Forget)</span>
              </button>
              <div className="sm-params-foot-right">
                <button type="button" className="btn btn-sm" onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-accent-solid"
                  disabled={busy}
                  onClick={() => void handleSaveCard()}
                >
                  <SlidersHorizontal size={12} strokeWidth={1.75} />
                  <span>{busy ? '保存中…' : '保存卡片参数'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={confirmAction === 'done-topic' && activeTarget.kind === 'topic'}
        title="确认消化清空"
        message={
          activeTarget.kind === 'topic' ? (
            <>
              确定要对主题「<strong>{activeTarget.topic.title}</strong>」执行消化清空吗？此操作将
              <strong>清空该主题的正文内容</strong>并将其移出阅读队列（标记为已完成），但会完整保留所有下级摘录、子主题与关联卡片。
            </>
          ) : null
        }
        confirmLabel="确认消化清空"
        danger
        onConfirm={handleDoneTopic}
        onClose={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction === 'forget-card' && activeTarget.kind === 'card'}
        title="确认重置复习履历"
        message={
          activeTarget.kind === 'card' ? (
            <>
              确定要重置卡片 <strong>#{activeTarget.card.numeric_id}</strong> 的复习履历吗？此操作将
              <strong>
                清空全部复习次数（{activeTarget.card.reps} 次）、遗忘记录（{activeTarget.card.lapses} 次）及当前稳定度与排期状态
              </strong>
              ，仅保留卡片正反面内容并作为新卡重新学习。
            </>
          ) : null
        }
        confirmLabel="确认重置履历"
        danger
        onConfirm={handleResetCard}
        onClose={() => setConfirmAction(null)}
      />
    </>
  );
}
