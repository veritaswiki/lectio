import type { CardKind, SubsetField, SubsetOperator, SubsetRule, SubsetTarget } from '../../../shared/types.ts';

export const CARD_KIND_LABELS: Record<CardKind, string> = {
  cloze: '挖空卡',
  qa: '问答卡',
  vocab: '词汇卡',
  concept: '概念卡',
  occlusion: '图像遮挡卡',
};

export const CARD_KIND_OPTIONS: ReadonlyArray<{ value: CardKind; label: string }> = (
  Object.entries(CARD_KIND_LABELS) as Array<[CardKind, string]>
).map(([value, label]) => ({ value, label }));

export const TOPIC_FIELD_OPTIONS: ReadonlyArray<{ value: SubsetField; label: string }> = [
  { value: 'priority', label: '优先级 (0-100)' },
  { value: 'a_factor', label: 'A-Factor' },
  { value: 'review_count', label: '阅读次数' },
  { value: 'days_since_read', label: '距上次阅读天数' },
  { value: 'title_contains', label: '标题/来源包含' },
];

export const CARD_FIELD_OPTIONS: ReadonlyArray<{ value: SubsetField; label: string }> = [
  { value: 'lapses', label: '遗忘次数 (Lapses)' },
  { value: 'reps', label: '复习次数 (Reps)' },
  { value: 'retrievability', label: '当前回忆率 (%)' },
  { value: 'kind', label: '卡片类型' },
  { value: 'title_contains', label: '正背面包含' },
];

export const SUBSET_FIELD_LABELS: Record<SubsetField, string> = {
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

export const SUBSET_OP_LABELS: Record<SubsetOperator, string> = {
  gte: '>=',
  lte: '<=',
  gt: '>',
  lt: '<',
  eq: '=',
  neq: '≠',
  contains: '包含',
};

export function validOpsForField(field: SubsetField): ReadonlyArray<SubsetOperator> {
  if (field === 'title_contains') return ['contains'];
  if (field === 'kind' || field === 'status' || field === 'suspended') return ['eq', 'neq'];
  return ['gte', 'lte', 'gt', 'lt', 'eq'];
}

export function defaultRuleForField(field: SubsetField): SubsetRule {
  if (field === 'title_contains') return { field, op: 'contains', value: '' };
  if (field === 'kind') return { field, op: 'eq', value: 'cloze' };
  if (field === 'status') return { field, op: 'eq', value: 'active' };
  if (field === 'suspended') return { field, op: 'eq', value: 0 };
  if (field === 'priority') return { field, op: 'gte', value: 70 };
  if (field === 'a_factor') return { field, op: 'lte', value: 2.2 };
  if (field === 'retrievability') return { field, op: 'lte', value: 85 };
  return { field, op: 'gte', value: 1 };
}

export function defaultRulesForTarget(target: SubsetTarget): SubsetRule[] {
  return [defaultRuleForField(target === 'topics' ? 'priority' : 'lapses')];
}

export function appendRuleForTarget(target: SubsetTarget): SubsetRule {
  return defaultRuleForField(target === 'topics' ? 'a_factor' : 'reps');
}

export function parseSubsetRuleValue(field: SubsetField, raw: string): string | number {
  if (field === 'title_contains' || field === 'status' || field === 'kind') return raw;
  const num = Number(raw);
  return raw.trim() !== '' && Number.isFinite(num) ? num : raw;
}

export function formatSubsetRule(rule: SubsetRule): string {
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

export function normalizeRuleOperator(rule: SubsetRule): SubsetOperator {
  const validOps = validOpsForField(rule.field);
  return validOps.includes(rule.op) ? rule.op : validOps[0];
}
