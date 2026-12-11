import { Bookmark, Filter, Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import type {
  Card,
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
import {
  appendRuleForTarget,
  CARD_FIELD_OPTIONS,
  CARD_KIND_LABELS,
  CARD_KIND_OPTIONS,
  defaultRuleForField,
  defaultRulesForTarget,
  formatSubsetRule,
  normalizeRuleOperator,
  parseSubsetRuleValue,
  SUBSET_OP_LABELS,
  TOPIC_FIELD_OPTIONS,
  validOpsForField,
} from './plannerSubsetsModel.ts';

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
  const [rules, setRules] = useState<SubsetRule[]>(() => defaultRulesForTarget('cards'));
  const [subsetTopics, setSubsetTopics] = useState<Topic[]>([]);
  const [subsetCards, setSubsetCards] = useState<Card[]>([]);
  const [subsetQueried, setSubsetQueried] = useState(false);
  const [newSubsetName, setNewSubsetName] = useState('');
  const [savingSubset, setSavingSubset] = useState(false);
  const [deleteSubsetTarget, setDeleteSubsetTarget] = useState<SavedSubset | null>(null);

  const updateRule = (idx: number, updater: (rule: SubsetRule) => SubsetRule) => {
    setRules((prev) => prev.map((r, i) => (i === idx ? updater(r) : r)));
  };

  const switchTarget = (target: SubsetTarget) => {
    setSubsetTarget(target);
    setRules(defaultRulesForTarget(target));
    setSubsetQueried(false);
  };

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
      const created = await api.createSavedSubset({ name, target: subsetTarget, rules });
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

  const fieldOptions = subsetTarget === 'topics' ? TOPIC_FIELD_OPTIONS : CARD_FIELD_OPTIONS;

  return (
    <div className="planner-tab-stack">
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
                    onClick={() => onReviewBranch({ id: sub.id, title: sub.name, kind: 'subset' })}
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
              onClick={() => switchTarget('topics')}
            >
              筛选阅读材料
            </button>
            <button
              type="button"
              className={subsetTarget === 'cards' ? 'btn btn-sm is-on' : 'btn btn-sm'}
              onClick={() => switchTarget('cards')}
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
                  onChange={(e) => updateRule(idx, () => defaultRuleForField(e.target.value as SubsetField))}
                >
                  {fieldOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <select
                  className="adv-select"
                  value={normalizeRuleOperator(rule)}
                  onChange={(e) => updateRule(idx, (r) => ({ ...r, op: e.target.value as SubsetOperator }))}
                >
                  {validOps.map((op) => (
                    <option key={op} value={op}>{SUBSET_OP_LABELS[op]}</option>
                  ))}
                </select>
                {rule.field === 'kind' ? (
                  <select
                    className="adv-select"
                    value={String(rule.value)}
                    onChange={(e) => updateRule(idx, (r) => ({ ...r, value: e.target.value }))}
                  >
                    {CARD_KIND_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    className="adv-input"
                    value={String(rule.value)}
                    onChange={(e) => updateRule(idx, (r) => ({ ...r, value: parseSubsetRuleValue(r.field, e.target.value) }))}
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
            onClick={() => setRules((prev) => [...prev, appendRuleForTarget(subsetTarget)])}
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
            <div className="planner-hairline-list">
              {subsetTarget === 'topics'
                ? subsetTopics.slice(0, 12).map((t) => (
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
                  ))
                : subsetCards.slice(0, 12).map((c) => (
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
