import {
  BookOpen,
  BrainCircuit,
  CalendarDays,
  Languages,
  LayoutGrid,
  Settings,
} from 'lucide-react';
import type { WorkspaceMode } from './workspaceTypes.ts';

export interface WorkspaceModuleSpec {
  id: WorkspaceMode;
  label: string;
  navLabel: string;
  englishHint: string;
  chordKey: string;
  chordLabel: string;
  hashAliases: readonly string[];
  summary: string;
  benchmarks: readonly string[];
  migratedCapabilities: readonly string[];
  Icon: typeof BookOpen;
}

export const WORKSPACE_MODULES: readonly WorkspaceModuleSpec[] = [
  {
    id: 'read',
    label: '阅读工作台',
    navLabel: '阅读',
    englishHint: 'Read',
    chordKey: 'r',
    chordLabel: 'G R',
    hashAliases: ['read'],
    summary: '渐进精读队列、块级就地编辑、仿生阅读与语境完形、快速阅读、概念组与默认收纳点',
    benchmarks: ['渐进阅读内核', '多模式精读训练', '离线全文检索', '语境分级标词'],
    migratedCapabilities: ['仿生阅读与文本模糊', '语境完形与快速阅读', '概念组与默认收纳点', '联想扩散复习'],
    Icon: BookOpen,
  },
  {
    id: 'daily',
    label: '日记大纲',
    navLabel: '日记',
    englishHint: 'Daily',
    chordKey: 'd',
    chordLabel: 'G D',
    hashAliases: ['daily', 'journal', 'outliner'],
    summary: '今日日记、无限嵌套缩放大纲、长文与大纲双向无损切换、属性同步与分支定向复习',
    benchmarks: ['节点缩放聚焦', '长文与大纲互切', '缩进导引线折叠', '双栏对照阅读'],
    migratedCapabilities: ['顺滑键盘编辑', '快捷模板触发', '分支复习'],
    Icon: CalendarDays,
  },
  {
    id: 'whiteboard',
    label: '空间白板',
    navLabel: '白板',
    englishHint: 'Whiteboard',
    chordKey: 'w',
    chordLabel: 'G W',
    hashAliases: ['whiteboard', 'board', 'canvas'],
    summary: '无限空间白板、一卡多板引用、自动扩展分组、贝塞尔连线与按白板/分组定向复习',
    benchmarks: ['无限画布', '7色粉彩卡片', '嵌套子白板', '白板定向复习'],
    migratedCapabilities: ['大画布流畅缩放', '多态交互切换', '批量原子保存'],
    Icon: LayoutGrid,
  },
  {
    id: 'memory',
    label: '记忆工作台',
    navLabel: '记忆',
    englishHint: 'Memory',
    chordKey: 'm',
    chordLabel: 'G M',
    hashAliases: ['memory', 'review', 'cards'],
    summary: '智能遗忘曲线调度、子集复习、记忆趋势、知识拓扑与卡片总库',
    benchmarks: ['连续时间记忆模型', '自适应记忆调度', '行内闪卡同步', '知识拓扑分析'],
    migratedCapabilities: ['概念子集复习', '会话节奏进度条', '默写逐词核对', '本轮跳过延后'],
    Icon: BrainCircuit,
  },
  {
    id: 'lexicon',
    label: '多语词库',
    navLabel: '词库',
    englishHint: 'Lexicon',
    chordKey: 'l',
    chordLabel: 'G L',
    hashAliases: ['lexicon', 'language', 'vocab'],
    summary: '分级词库 1–5 熟悉度、CEFR 评级、离线词典提示与跨文档语境出处反查',
    benchmarks: ['分级词库 1–5', '词性彩色下划线', '多源离线词典', '语境反查与制卡'],
    migratedCapabilities: ['键盘极速分拣', '词频/熟悉度排序', '制表符表格导出'],
    Icon: Languages,
  },
  {
    id: 'system',
    label: '设置中心',
    navLabel: '设置',
    englishHint: 'Settings',
    chordKey: 's',
    chordLabel: 'G S',
    hashAliases: ['system', 'engine', 'settings', 'vault', 'docs'],
    summary: '纸面排版、三栏布局预设、记忆调度体检、本地知识库同步与内置教科书一键导入',
    benchmarks: ['纸面排版引擎', '全局命令面板', '本地知识库同步'],
    migratedCapabilities: ['教科书与试读指南一键导入', '统一模块注册表', '双键和弦导航'],
    Icon: Settings,
  },
] as const;

export const MODULE_BY_ID: Record<WorkspaceMode, WorkspaceModuleSpec> = WORKSPACE_MODULES.reduce(
  (acc, mod) => {
    acc[mod.id] = mod;
    return acc;
  },
  {} as Record<WorkspaceMode, WorkspaceModuleSpec>,
);

export const MODULE_BY_CHORD: Record<string, WorkspaceModuleSpec> = WORKSPACE_MODULES.reduce(
  (acc, mod) => {
    acc[mod.chordKey] = mod;
    return acc;
  },
  {} as Record<string, WorkspaceModuleSpec>,
);

const HASH_TO_MODE = new Map<string, WorkspaceMode>();
for (const mod of WORKSPACE_MODULES) {
  for (const alias of mod.hashAliases) {
    HASH_TO_MODE.set(alias, mod.id);
  }
}

export function resolveWorkspaceHash(rawHash: string): WorkspaceMode {
  const clean = rawHash.replace(/^#/, '').trim().toLowerCase();
  return HASH_TO_MODE.get(clean) ?? 'read';
}
