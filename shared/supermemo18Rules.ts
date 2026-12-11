import { clozeToPlain } from './parser.ts';
import type { CardKind } from './types.ts';

export interface Rule20Issue {
  ruleNumber: number;
  ruleTitle: string;
  severity: 'warn' | 'info';
  message: string;
  suggestion: string;
}

export interface Rule20LintReport {
  score: number;
  grade: '优秀' | '可精简' | '建议拆分';
  issues: Rule20Issue[];
}

export function lintCardAgainst20Rules(input: {
  front: string;
  back: string;
  kind?: CardKind;
  lapses?: number;
  contextBreadcrumb?: string | null;
}): Rule20LintReport {
  const kind = input.kind ?? 'qa';
  if (kind === 'occlusion') return { score: 100, grade: '优秀', issues: [] };

  const front = (input.front ?? '').trim();
  const back = (input.back ?? '').trim();
  const rawLapses = Number(input.lapses ?? 0);
  const lapses = Number.isFinite(rawLapses) && rawLapses > 0 ? Math.floor(rawLapses) : 0;
  const issues: Rule20Issue[] = [];
  let penalty = 0;

  const add = (
    pts: number,
    ruleNumber: number,
    ruleTitle: string,
    severity: Rule20Issue['severity'],
    message: string,
    suggestion: string,
  ): void => {
    penalty += pts;
    issues.push({ ruleNumber, ruleTitle, severity, message, suggestion });
  };

  const plainFront = clozeToPlain(front).trim();
  const plainBack = clozeToPlain(back).trim();
  const backWords = plainBack.split(/\s+/).filter(Boolean).length;
  const backSentences = plainBack.split(/[。！？.!?\n;；]+/).filter((s) => s.trim().length > 2).length;

  if (plainBack.length > 90 || backWords > 24 || backSentences >= 3) {
    add(30, 4, '最小信息原则', 'warn',
      `答案包含 ${plainBack.length} 字符（${backSentences} 个子句），单次回忆负荷过重。`,
      '将答案拆分为 2–3 张单点问答或独立填空卡，每次只提取一个原子事实。');
  } else if (plainBack.length > 55) {
    add(12, 4, '最小信息原则', 'info',
      `答案略长（${plainBack.length} 字符），可能拖慢提取速度。`,
      '尝试提炼为一个核心术语、因果结论或简短词组。');
  }

  if (kind === 'cloze') {
    const clozeMatches = Array.from(front.matchAll(/\{\{c(\d+)::([^}:]+)(?:::[^}]+)?\}\}/g));
    const distinctIds = new Set(clozeMatches.map((m) => m[1]));
    const longBlank = clozeMatches.find((m) => (m[2] ?? '').trim().length > 36);
    if (distinctIds.size >= 4) {
      add(18, 5, '填空题粒度控制', 'warn',
        `单段文本包含 ${distinctIds.size} 组挖空，容易导致上下文支离破碎。`,
        '保持每句 1–2 个高价值核心空位，长句先拆分为独立摘录再制卡。');
    }
    if (longBlank) {
      add(15, 5, '填空题简单有效', 'warn',
        `挖空目标「${(longBlank[2] ?? '').slice(0, 18)}…」过长，难以稳定复现。`,
        '只挖去最关键的动词、专有名词或核心参数，保留周围语义线索。');
    }
  }

  const numberedItems = (plainBack.match(/(?:^|\n|\s)[1-9][.、)）]\s*/g) ?? []).length;
  const listSeparators = (plainBack.match(/[、，,]/g) ?? []).length;
  if (numberedItems >= 3 || listSeparators >= 4) {
    add(25, 10, '避免集合与枚举陷阱', 'warn',
      '检测到多点列举/集合式答案，大脑难以稳定按序提取整组列表。',
      '改用“重叠填空（Overlapping Cloze）”或将每个要点独立成问。');
  }

  const vaguePronoun = /^(它|这个|那个|上述|该|this|that|it)\b/i.test(plainFront);
  if (plainFront.length > 0 && plainFront.length < 10 && !input.contextBreadcrumb) {
    add(16, 16, '提供上下文线索', 'info',
      '题面过短且缺少所属主题前缀，脱离原文后容易产生歧义。',
      '在题首补充简短领域前缀（如「分析哲学：…」或「FSRS：…」）。');
  } else if (vaguePronoun) {
    add(15, 16, '消除指代歧义', 'warn',
      '题面以模糊代词开头，在跨主题混排复习时会丢失主语上下文。',
      '将代词替换为明确的概念或人物名称，使卡片可独立理解。');
  }

  if (lapses >= 2) {
    add(15, 19, '对抗记忆干扰（顽固卡预警）', 'warn',
      `此卡已遗忘 ${lapses} 次，单纯重复可能正在消耗高昂的时间成本。`,
      '使用「顽固卡诊疗」拆分概念、加入反例对比，或在挖空中补充 ::提示。');
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade: Rule20LintReport['grade'] = score >= 82 ? '优秀' : score >= 58 ? '可精简' : '建议拆分';
  return { score, grade, issues };
}
