import { Bookmark, Filter, Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import type {
  Card,
  CardKind,
  SavedSubset,
  SubsetField,
  SubsetOperator,
  SubsetRule,
  SubsetTarget,
  Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

const CARD_KIND_LABELS: Record<CardKind, string> = {
  cloze: '挖空卡',
  qa: '问答卡',
  vocab: '词汇卡',
  concept: '概念卡',
  occlusion: '图像遮挡卡',
};

const SUBSET_FIELD_LABELS: Record<SubsetField, string> = {
  priority: '优先级',
  a_factor: 'A-Factor',
  review_count: '阅读次数',
  days_since_read: '距上次阅读天数',
  status: '状态',
  title_contains: '内容包含',
  lapses: '遗忘次数',
  reps: '复习次数',
  retrievability: '当前回忆率',
  kind: '卡片类型',
  suspended: '已暂停',
};

const SUBSET_OP_LABELS: Record<SubsetOperator, string> = {
  gte: '>=',
  lte: '<=',
  gt: '>',
  lt: '<',
  eq: '=',
  neq: '≠',
  contains: '包含',
};

function validOpsForField(field: SubsetField): ReadonlyArray<SubsetOperator> {
  if (field === 'title_contains') return ['contains'];
  if (field === 'kind' || field === 'status' || field === 'suspended') return ['eq', 'neq'];
  return ['gte', 'lte', 'gt', 'lt', 'eq'];
}

function defaultRuleForField(field: SubsetField): SubsetRule {
  if (field === 'title_contains') return { field, op: 'contains', value: '' };
  if (field === 'kind') return { field, op: 'eq', value: 'cloze' };
  if (field === 'status') return { field, op: 'eq', value: 'active' };
  if (field === 'suspended') return { field, op: 'eq', value: 0 };
  if (field === 'priority') return { field, op: 'gte', value: 70 };
  if (field === 'a_factor') return { field, op: 'lte', value: 2.2 };
  if (field === 'retrievability') return { field, op: 'lte', value: 85 };
  return { field, op: 'gte', value: 1 };
}

function formatSubsetRule(rule: SubsetRule): string {
  const fieldLabel = SUBSET_FIELD_LABELS[rule.field] ?? rule.field;
  const opLabel = SUBSET_OP_LABELS[rule.op] ?? rule.op;
  const rawVal = String(rule.value);
  const valLabel =
    rule.field === 'kind'
      ? (CARD_KIND_LABELS[rawVal as CardKind] ?? rawVal)
      : rule.field === 'retrievability'
        ? `${rawVal}%`
        : rawVal;
  return `${fieldLabel} ${opLabel} ${valLabel}`;
}

export interface PlannerSubsetsTabProps {
  savedSubsets: SavedSubset[];
  setSavedSubsets: Dispatch<SetStateAction<SavedSubset[]>>;
  onReviewBranch: (scope: ReviewScope) => void;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

export function PlannerSubsetsTab({
  savedSubsets,
  setSavedSubsets,
  onReviewBranch,
  onOpenTopic,
  toast,
}: PlannerSubsetsTabProps) {
  const [subsetTarget, setSubsetTarget] = useState<SubsetTarget>('cards');
  const [rules, setRules] = useState<SubsetRule[]>([{ field: 'lapses', op: 'gte', value: 1 }]);
  const [subsetTopics, setSubsetTopics] = useState<Topic[]>([]);
  const [subsetCards, setSubsetCards] = useState<Card[]>([]);
  const [subsetQueried, setSubsetQueried] = useState(false);
  const [newSubsetName, setNewSubsetName] = useState('');
  const [savingSubset, setSavingSubset] = useState(false);
  const [deleteSubsetTarget, setDeleteSubsetTarget] = useState<SavedSubset | null>(null);

  const handleRunSubset = async () => {
    try {
      const res = await api.querySubset({ target: subsetTarget, rules });
      setSubsetTopics(res.topics ?? []);
      setSubsetCards(res.cards ?? []);
      setSubsetQueried(true);
      toast(`条件子集命中 ${res.count} 项`);
    } catch (err: unknown) {
      toast(errorMessage(err, '执行子集筛选失败'), true);
    }
  };

  const handleSaveSmartSubset = async () => {
    const name = newSubsetName.trim();
    if (!name || rules.length === 0) {
      toast('请先为智能子集命名', true);
      return;
    }
    setSavingSubset(true);
    try {
      const created = await api.createSavedSubset({
        name,
        target: subsetTarget,
        rules,
      });
      setSavedSubsets((prev) => [created, ...prev]);
      setNewSubsetName('');
      toast(`已保存智能子集「${created.name}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '保存智能子集失败'), true);
    } finally {
      setSavingSubset(false);
    }
  };

  const handleDeleteSavedSubset = async (id: string) => {
    try {
      await api.deleteSavedSubset(id);
      setSavedSubsets((prev) => prev.filter((s) => s.id !== id));
      toast('已删除智能子集');
    } catch (err: unknown) {
      toast(errorMessage(err, '删除智能子集失败'), true);
    }
  };

  return (
    <div className="planner-tab-stack">
      {/* 1. Saved Smart Subsets */}
      {savedSubsets.length > 0 && (
        <section className="planner-flat-section" aria-label="已保存的智能复习子集">
          <div className="planner-flat-head">
            <div className="planner-flat-title">
              <h3>已保存的智能复习子集</h3>
              <p className="adv-muted num">共 {savedSubsets.length} 个子集，点击即可启动专注复习流</p>
            </div>
          </div>
          <div className="planner-hairline-list">
            {savedSubsets.map((sub) => (
              <div key={sub.id} className="planner-hairline-row saved-subset-flat-row">
                <div className="saved-subset-main">
                  <strong>{sub.name}</strong>
                  <span className="adv-muted mono tabular-nums">
                    {sub.rules.map(formatSubsetRule).join(' · ')}
                    {sub.match_count !== undefined ? ` · 命中 ${sub.match_count} 项` : ''}
                  </span>
                </div>
                <div className="adv-control-row">
                  <button
                    type="button"
                    className="btn btn-sm btn-solid"
                    onClick={() =>
                      onReviewBranch({ id: sub.id, title: sub.name, kind: 'subset' })
                    }
                  >
                    <Play size={11} strokeWidth={1.75} className="icon-optical-play" />
                    <span>启动复习流</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn is-danger"
                    aria-label={`删除智能子集 ${sub.name}`}
                    onClick={() => setDeleteSubsetTarget(sub)}
                  >
                    <Trash2 size={13} strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 2. Conditional Subset Filter Builder */}
      <section className="planner-flat-section" aria-label="条件子集构建器">
        <div className="planner-flat-head">
          <div className="planner-flat-title">
            <h3>条件子集构建器</h3>
            <p className="adv-muted">组合多条筛选条件，定向聚焦易忘卡或高优阅读材料</p>
          </div>
          <div className="adv-control-row">
            <button
              type="button"
              className={subsetTarget === 'topics' ? 'btn btn-sm is-on' : 'btn btn-sm'}
              onClick={() => {
                setSubsetTarget('topics');
                setRules([{ field: 'priority', op: 'gte', value: 70 }]);
                setSubsetQueried(false);
              }}
            >
              筛选阅读材料
            </button>
            <button
              type="button"
              className={subsetTarget === 'cards' ? 'btn btn-sm is-on' : 'btn btn-sm'}
              onClick={() => {
                setSubsetTarget('cards');
                setRules([{ field: 'lapses', op: 'gte', value: 1 }]);
                setSubsetQueried(false);
              }}
            >
              筛选记忆卡片
            </button>
          </div>
        </div>

        <div className="subset-rules">
          {rules.map((rule, idx) => {
            const validOps = validOpsForField(rule.field);
            return (
              <div key={idx} className="subset-rule-row">
                <select
                  className="adv-select"
                  value={rule.field}
                  onChange={(e) => {
                    const field = e.target.value as SubsetField;
                    setRules((prev) => prev.map((r, i) => (i === idx ? defaultRuleForField(field) : r)));
                  }}
                >
                  {subsetTarget === 'topics' ? (
                    <>
                      <option value="priority">优先级 (0-100)</option>
                      <option value="a_factor">A-Factor</option>
                      <option value="review_count">阅读次数</option>
                      <option value="days_since_read">距上次阅读天数</option>
                      <option value="title_contains">标题/来源包含</option>
                    </>
                  ) : (
                    <>
                      <option value="lapses">遗忘次数 (Lapses)</option>
                      <option value="reps">复习次数 (Reps)</option>
                      <option value="retrievability">当前回忆率 (%)</option>
                      <option value="kind">卡片类型</option>
                      <option value="title_contains">正背面包含</option>
                    </>
                  )}
                </select>

                <select
                  className="adv-select"
                  value={validOps.includes(rule.op) ? rule.op : validOps[0]}
                  onChange={(e) => {
                    const op = e.target.value as SubsetOperator;
                    setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, op } : r)));
                  }}
                >
                  {validOps.map((op) => (
                    <option key={op} value={op}>
                      {SUBSET_OP_LABELS[op]}
                    </option>
                  ))}
                </select>

                {rule.field === 'kind' ? (
                  <select
                    className="adv-select"
                    value={String(rule.value)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, value: val } : r)));
                    }}
                  >
                    <option value="cloze">挖空卡</option>
                    <option value="qa">问答卡</option>
                    <option value="vocab">词汇卡</option>
                    <option value="concept">概念卡</option>
                    <option value="occlusion">图像遮挡卡</option>
                  </select>
                ) : (
                  <input
                    type="text"
                    className="adv-input"
                    value={String(rule.value)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const num = Number(raw);
                      const val =
                        rule.field === 'title_contains' || rule.field === 'status'
                          ? raw
                          : raw !== '' && Number.isFinite(num)
                            ? num
                            : raw;
                      setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, value: val } : r)));
                    }}
                  />
                )}

                {rules.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="删除规则"
                    onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={13} strokeWidth={1.75} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="adv-control-row">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              setRules((prev) => [
                ...prev,
                subsetTarget === 'topics'
                  ? { field: 'a_factor', op: 'lte', value: 2.2 }
                  : { field: 'reps', op: 'gte', value: 1 },
              ])
            }
          >
            <Plus size={13} strokeWidth={1.75} />
            <span>追加条件</span>
          </button>
          <button type="button" className="btn btn-sm btn-solid" onClick={() => void handleRunSubset()}>
            <Filter size={13} strokeWidth={1.75} />
            <span>执行子集查询</span>
          </button>
          <input
            type="text"
            className="adv-input subset-save-input"
            value={newSubsetName}
            onChange={(e) => setNewSubsetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && newSubsetName.trim() && !savingSubset) {
                e.preventDefault();
                void handleSaveSmartSubset();
              }
            }}
            placeholder="命名此条件为智能子集（如：考前顽固卡）"
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={savingSubset || !newSubsetName.trim()}
            onClick={() => void handleSaveSmartSubset()}
          >
            <Bookmark size={13} strokeWidth={1.75} />
            <span>{savingSubset ? '保存中…' : '保存智能子集'}</span>
          </button>
        </div>

        {subsetQueried && (
          <div className="subset-results">
            <div className="planner-subsection-title num">
              命中结果 · {subsetTarget === 'topics' ? subsetTopics.length : subsetCards.length} 项
            </div>
            {subsetTarget === 'topics' ? (
              <div className="planner-hairline-list">
                {subsetTopics.slice(0, 12).map((t) => (
                  <div key={t.id} className="planner-hairline-row subset-result-flat-row">
                    <div className="planner-task-main">
                      <strong>{t.title}</strong>
                      <span className="adv-muted num">
                        P{t.priority} · AF {t.a_factor} · 阅读 {t.review_count} 次
                      </span>
                    </div>
                    <div className="adv-control-row">
                      <button type="button" className="btn btn-sm" onClick={() => onOpenTopic(t.id)}>
                        阅读
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onReviewBranch({ id: t.id, title: t.title })}
                      >
                        <Sparkles size={12} strokeWidth={1.75} />
                        <span>专注复习</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="planner-hairline-list">
                {subsetCards.slice(0, 12).map((c) => (
                  <div key={c.id} className="planner-hairline-row subset-result-flat-row">
                    <div className="planner-task-main">
                      <strong>{c.back || c.front.slice(0, 48)}</strong>
                      <span className="adv-muted num">
                        {CARD_KIND_LABELS[c.kind] ?? c.kind} · 复习 {c.reps} · 遗忘 {c.lapses} · {c.deck_name}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteSubsetTarget)}
        title="删除智能子集"
        message={
          deleteSubsetTarget ? (
            <>
              确定要删除智能子集「<strong>{deleteSubsetTarget.name}</strong>」吗？删除后不会影响原卡片或阅读材料。
            </>
          ) : null
        }
        confirmLabel="确认删除"
        danger
        onConfirm={async () => {
          if (!deleteSubsetTarget) return;
          await handleDeleteSavedSubset(deleteSubsetTarget.id);
        }}
        onClose={() => setDeleteSubsetTarget(null)}
      />
    </div>
  );
}
