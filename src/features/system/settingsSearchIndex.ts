import {
  BookOpen,
  Cpu,
  Database,
  Palette,
  Shield,
  UserCheck,
} from 'lucide-react';
import type { UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import { shouldShowHostedAccountUi, shouldShowHostedAdminUi } from '../../../shared/runtimeMode.ts';
import type { AuthStatusPayload } from '../../../shared/types.ts';
import type { SystemTab } from '../../app/workspaceTypes.ts';
import type { VaultAdvancedPanel } from '../studio/VaultStudio.tsx';
import type { AccountSectionKey } from './AccountSettingsSection.tsx';

export type CoreSystemTab = 'appearance' | 'reading' | 'engine' | 'data' | 'account' | 'admin';

export interface NavSectionMeta {
  id: CoreSystemTab;
  label: string;
  caption: string;
  Icon: typeof Palette;
}

export interface SettingsNumericPatch {
  read_font_size?: number;
  read_leading?: number;
  ui_font_scale?: number;
  target_retention?: number;
  daily_reading_budget?: number;
}

export const CORE_SECTIONS: ReadonlyArray<NavSectionMeta> = [
  { id: 'appearance', label: '外观与排版', caption: '主题、字体、字号与行宽', Icon: Palette },
  { id: 'reading', label: '阅读与习词', caption: '点按方式、生词、朗读与边栏', Icon: BookOpen },
  {
    id: 'engine',
    label: '记忆调度与引擎',
    caption: '保留率、评分方式与算法',
    Icon: Cpu,
  },
  { id: 'data', label: '数据与同步', caption: '本地同步、导出、教程与恢复', Icon: Database },
];

function resolveHostedSectionFlags(
  authMultiUserOrStatus: boolean | AuthStatusPayload | null | undefined,
  isOwnerAdminArg: boolean,
): { showAccount: boolean; showAdmin: boolean } {
  if (typeof authMultiUserOrStatus === 'boolean') {
    return {
      showAccount: authMultiUserOrStatus,
      showAdmin: authMultiUserOrStatus && isOwnerAdminArg,
    };
  }
  return {
    showAccount: shouldShowHostedAccountUi(authMultiUserOrStatus),
    showAdmin: shouldShowHostedAdminUi(authMultiUserOrStatus),
  };
}

export function getVisibleSections(
  authMultiUser: boolean,
  isOwnerAdmin: boolean,
): ReadonlyArray<NavSectionMeta>;
export function getVisibleSections(
  authStatus: AuthStatusPayload | null | undefined,
): ReadonlyArray<NavSectionMeta>;
export function getVisibleSections(
  authMultiUserOrStatus: boolean | AuthStatusPayload | null | undefined,
  isOwnerAdminArg = false,
): ReadonlyArray<NavSectionMeta> {
  const { showAccount, showAdmin } = resolveHostedSectionFlags(
    authMultiUserOrStatus,
    isOwnerAdminArg,
  );
  const list: NavSectionMeta[] = [...CORE_SECTIONS];
  if (showAccount) {
    list.push({
      id: 'account',
      label: '账号与安全',
      caption: '用量、授权码、资料与密钥',
      Icon: UserCheck,
    });
  }
  if (showAdmin) {
    list.push({
      id: 'admin',
      label: '管理员控制台',
      caption: '用户权限、等级与授权码',
      Icon: Shield,
    });
  }
  return list;
}

export function normalizeSystemTab(
  raw: SystemTab | undefined,
  authMultiUser: boolean,
  isOwnerAdmin: boolean,
): CoreSystemTab;
export function normalizeSystemTab(
  raw: SystemTab | undefined,
  authStatus: AuthStatusPayload | null | undefined,
): CoreSystemTab;
export function normalizeSystemTab(
  raw: SystemTab | undefined,
  authMultiUserOrStatus: boolean | AuthStatusPayload | null | undefined,
  isOwnerAdminArg = false,
): CoreSystemTab {
  const { showAccount, showAdmin } = resolveHostedSectionFlags(
    authMultiUserOrStatus,
    isOwnerAdminArg,
  );
  if (raw === 'layout') return 'reading';
  if (raw === 'modules') return 'data';
  if (raw === 'account') return showAccount ? 'account' : 'appearance';
  if (raw === 'admin') return showAdmin ? 'admin' : 'appearance';
  if (raw === 'reading' || raw === 'engine' || raw === 'data') return raw;
  return 'appearance';
}

export type SearchItemId =
  | 'appearance.theme'
  | 'appearance.presets'
  | 'appearance.typography'
  | 'appearance.density'
  | 'appearance.font'
  | 'appearance.customFonts'
  | 'appearance.uiScale'
  | 'appearance.docTabs'
  | 'reading.interaction'
  | 'reading.unseenVocab'
  | 'reading.ttsRate'
  | 'reading.budget'
  | 'reading.pos'
  | 'reading.scrollPct'
  | 'reading.activeHook'
  | 'reading.mercy'
  | 'reading.sidebar'
  | 'reading.layoutPresets'
  | 'reading.marginDock'
  | 'reading.marginOrder'
  | 'engine.retention'
  | 'engine.gradeMode'
  | 'engine.scheduler'
  | 'engine.streamMix'
  | 'engine.streamRatio'
  | 'engine.memoryPrecision'
  | 'engine.activeWindow'
  | 'engine.diagnostics'
  | 'engine.telemetry'
  | 'data.vaultSync'
  | 'data.export'
  | 'data.textbook'
  | 'data.recovery'
  | 'data.importer'
  | 'data.vaultFiles'
  | 'data.externalFolders'
  | 'data.semanticLinks'
  | 'data.causalSync'
  | 'data.dangerReset'
  | 'account.quota'
  | 'account.profile'
  | 'account.password'
  | 'account.tokens'
  | 'admin.all';

export interface SearchEntry {
  id: SearchItemId;
  group: CoreSystemTab;
  advanced?: boolean;
  danger?: boolean;
  keywords: string;
}

export const SEARCH_INDEX: ReadonlyArray<SearchEntry> = [
  {
    id: 'appearance.theme',
    group: 'appearance',
    keywords:
      '色彩主题 跟随系统 石纸浅色 石纸浅墨 深海暗色 深海观星 浅色 暗色 夜间 深色 theme light dark auto appearance 外观',
  },
  {
    id: 'appearance.presets',
    group: 'appearance',
    keywords:
      '常用排版预设 循证排版预设 标准精读 紧凑阅读 宽幅舒展 精读标准 学术紧凑 宽幅舒朗 68ch 62ch 78ch preset typography 外观',
  },
  {
    id: 'appearance.typography',
    group: 'appearance',
    keywords:
      '字号、行距与每行宽度 正文字号 行距 行高 每行宽度 行宽 版心宽度 宽度 比例 measure font size leading line-height ch px stepper 外观 排版',
  },
  {
    id: 'appearance.density',
    group: 'appearance',
    keywords: '界面密度 疏密 紧凑 舒适 宽松 舒朗 density compact comfortable relaxed 外观',
  },
  {
    id: 'appearance.font',
    group: 'appearance',
    keywords:
      '阅读字体 阅读字体族 衬线 无衬线 霞鹜文楷 文楷 系统字体 中英文预览 serif sans wenkai system font preview 外观',
  },
  {
    id: 'appearance.customFonts',
    group: 'appearance',
    advanced: true,
    keywords: '自定义字体 上传字体 本地字体 字库 woff2 woff ttf otf custom font upload 高级',
  },
  {
    id: 'appearance.uiScale',
    group: 'appearance',
    advanced: true,
    keywords: '界面整体缩放 界面缩放 整体缩放 缩放比例 scale zoom ui 高级',
  },
  {
    id: 'appearance.docTabs',
    group: 'appearance',
    advanced: true,
    keywords: '顶部多文档标签栏 多文档标签 文档标签 tabs showDocTabs 高级',
  },
  {
    id: 'reading.interaction',
    group: 'reading',
    keywords:
      '阅读页点击方式 纸面点击交互策略 智能点选 智能融合 编辑优先 查词 原地编辑 interaction unified edit-first 阅读',
  },
  {
    id: 'reading.unseenVocab',
    group: 'reading',
    keywords: '自动标出生词 生词高亮 透视 词汇 标词 习词 unseen vocab highlight 阅读',
  },
  {
    id: 'reading.ttsRate',
    group: 'reading',
    keywords: '默认朗读语速 语音朗读 朗读语速 倍速 发音 tts speech rate 1.0 1.25 1.5 阅读',
  },
  {
    id: 'reading.budget',
    group: 'reading',
    keywords: '每日阅读目标 每日阅读文章预算 阅读目标 阅读预算 文章队列 限额 budget daily reading',
  },
  {
    id: 'reading.pos',
    group: 'reading',
    advanced: true,
    keywords:
      '英文词性彩色下划线 英文词性标注 词性下划线 名词 动词 形容词 副词 介词 连词 代词 pos noun verb adj adv prep conj pron 高级',
  },
  {
    id: 'reading.scrollPct',
    group: 'reading',
    advanced: true,
    keywords: '显示阅读进度百分比 实时滚动进度 滚动进度 阅读进度 百分比 progress scroll percentage 高级',
  },
  {
    id: 'reading.activeHook',
    group: 'reading',
    advanced: true,
    keywords:
      '新内容默认存放位置 默认存放位置 默认收纳点 挂钩 收纳目录 归档 hook active hook topic folder 高级',
  },
  {
    id: 'reading.mercy',
    group: 'reading',
    advanced: true,
    keywords: '一键顺延积压文章 阅读过载顺延 顺延积压 减压 mercy postpone 高级',
  },
  {
    id: 'reading.sidebar',
    group: 'reading',
    advanced: true,
    keywords: '左侧资料库边栏 左侧栏 资料库边栏 侧栏 常驻固定 侧栏宽度 sidebar pinned width layout 高级',
  },
  {
    id: 'reading.layoutPresets',
    group: 'reading',
    advanced: true,
    keywords:
      '研读栏布局预设 工作区布局预设 标准精读 沉浸宽屏 双语习词 上下分屏 悬浮研读 左栏研读 preset layout 高级',
  },
  {
    id: 'reading.marginDock',
    group: 'reading',
    advanced: true,
    keywords:
      '研读栏默认展开与停靠位置 研读栏停靠 默认展开 右侧 左侧 底部 悬浮 研读栏宽度 研读栏高度 margin dock float 高级',
  },
  {
    id: 'reading.marginOrder',
    group: 'reading',
    advanced: true,
    keywords: '研读栏标签顺序 标签顺序 排列次序 拖拽排序 摘录 生词 笔记 目录 order tab drag margin 高级',
  },
  {
    id: 'engine.retention',
    group: 'engine',
    keywords: '目标记忆保留率 记忆保留率 R* 保留率阈值 复习间隔 retention target 90% 调度',
  },
  {
    id: 'engine.gradeMode',
    group: 'engine',
    keywords: '复习评分按钮 复习评分方式 评分界面模式 极简二档 二档 经典四档 四档 binary classic grade rating 记忆',
  },
  {
    id: 'engine.scheduler',
    group: 'engine',
    keywords:
      '记忆调度算法 记忆调度引擎 算法切换 模型切换 rwkv v1 5k 100 v5o fsrs fsrs-6 神经 scheduler engine',
  },
  {
    id: 'engine.streamMix',
    group: 'engine',
    advanced: true,
    keywords:
      '复习队列内容 统一学习流构成 混合复习 混合流 混排 纯卡片 纯阅读 穿插 unified stream mixed cards topics 高级',
  },
  {
    id: 'engine.streamRatio',
    group: 'engine',
    advanced: true,
    keywords: '文章穿插频率 混排穿插比例 穿插比例 穿插频率 1:1 3:1 5:1 10:1 ratio cards per topic 高级',
  },
  {
    id: 'engine.memoryPrecision',
    group: 'engine',
    advanced: true,
    keywords:
      '大词库内存优化 省内存模式 高精度模式 fp16 fp32 rwkv 隐藏状态张量精度 张量精度 scale precision memory 高级',
  },
  {
    id: 'engine.activeWindow',
    group: 'engine',
    advanced: true,
    keywords: '单次调度最大计算卡片数 活跃窗口预测上限 活跃窗口 最大计算卡片数 active window limit 性能 高级',
  },
  {
    id: 'engine.diagnostics',
    group: 'engine',
    advanced: true,
    keywords:
      '运行状态检查与维护 运行时状态体检 状态诊断 数据文件路径 本地文档目录 保存状态快照 检查点 checkpoint 重新整理记忆状态 全量重建 硬件加速 gpu cpu diagnostics rebuild 高级',
  },
  {
    id: 'engine.telemetry',
    group: 'engine',
    advanced: true,
    keywords: '今日学习统计 学习统计 认知劳动 产出台账 制卡占比 阅读时长 telemetry stats 高级',
  },
  {
    id: 'data.vaultSync',
    group: 'data',
    keywords:
      '本地 Markdown 文件夹同步与桌面安装 markdown vault 双向同步 本地文件夹 路径 离线 桌面应用 安装 pwa sync 数据',
  },
  {
    id: 'data.export',
    group: 'data',
    keywords:
      '导出数据与本地备份 开放格式导出 离线归档 zip anki tsv csv revlog 复习记录 完整本地备份 整库快照 json export backup 数据',
  },
  {
    id: 'data.textbook',
    group: 'data',
    keywords: '内置入门教程与经典原著 入门教程 内置教科书 实战课 nyu 分析哲学 原著 语料 导入 textbook import 数据',
  },
  {
    id: 'data.recovery',
    group: 'data',
    keywords: '垃圾箱与撤销恢复 垃圾箱 回收站 撤销恢复 版本历史 trash undo recover 数据',
  },
  {
    id: 'data.importer',
    group: 'data',
    advanced: true,
    keywords: '导入外部笔记与卡片 多源知识迁入 anki tsv json kindle 标注 clippings import 高级',
  },
  {
    id: 'data.vaultFiles',
    group: 'data',
    advanced: true,
    keywords:
      '本地 Markdown 文件浏览 分层文件索引 vault l0 l1 l2 总索引 目录概览 阅读库 笔记 收集箱 原始文件 files browser 高级',
  },
  {
    id: 'data.externalFolders',
    group: 'data',
    advanced: true,
    keywords: '关联外部本地文件夹 外部只读文件夹 挂载目录 论文 笔记 external folder mount 高级',
  },
  {
    id: 'data.semanticLinks',
    group: 'data',
    advanced: true,
    keywords: '相似内容关联推荐 隐性语义双链 语义双链 双链推荐 wikilink semantic links 高级',
  },
  {
    id: 'data.causalSync',
    group: 'data',
    advanced: true,
    keywords:
      '多设备增量同步 多端因果事件日志同步 增量同步包 合并 归并 hlc causal sync delta merge 高级',
  },
  {
    id: 'data.dangerReset',
    group: 'data',
    danger: true,
    keywords: '危险操作 恢复示例工作区 重置示例工作区 清空为空白工作区 删除 reset blank starter danger',
  },
  {
    id: 'account.quota',
    group: 'account',
    keywords:
      '会员等级、用量与授权码 账号安全 等级权益 配额 存储空间 文档数量 记忆卡片 授权码兑换 升级 tier quota license redeem rwkv account',
  },
  {
    id: 'account.profile',
    group: 'account',
    keywords: '个人资料与绑定邮箱 账号资料 显示名称 用户名 绑定邮箱 退出登录 profile email username logout account',
  },
  {
    id: 'account.password',
    group: 'account',
    keywords: '修改登录密码 账号密码 更新密码 安全 password security account',
  },
  {
    id: 'account.tokens',
    group: 'account',
    advanced: true,
    keywords:
      '设备访问密钥 设备同步令牌 访问密钥 同步令牌 device token bearer cli macbook api 撤销 吊销 account 高级',
  },
  {
    id: 'admin.all',
    group: 'admin',
    keywords:
      '管理员控制台 站点用户总览 用户管理 权限等级 停用账号 强制退出登录 授权码管理 卡密 admin owner users licenses',
  },
];

export interface SettingsSearchContext {
  isSearching: boolean;
  matchedIds: ReadonlySet<SearchItemId>;
  showItem: (id: SearchItemId) => boolean;
  hitClass: (id: SearchItemId) => string;
}

export interface SettingsSearchResult extends SettingsSearchContext {
  tokens: readonly string[];
  matchCountByGroup: ReadonlyMap<CoreSystemTab, number>;
  totalMatches: number;
}

export function matchSettingsSearch(
  query: string,
  visibleSectionIds: ReadonlySet<CoreSystemTab>,
  streamMixMode: UnifiedStreamMode,
): SettingsSearchResult {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const isSearching = tokens.length > 0;
  const matchedIds = new Set<SearchItemId>();
  const matchCountByGroup = new Map<CoreSystemTab, number>();

  if (isSearching) {
    for (const entry of SEARCH_INDEX) {
      if (!visibleSectionIds.has(entry.group)) continue;
      if (entry.id === 'engine.streamRatio' && streamMixMode !== 'mixed') continue;
      const hay = entry.keywords.toLowerCase();
      if (tokens.every((tok) => hay.includes(tok))) {
        matchedIds.add(entry.id);
        matchCountByGroup.set(entry.group, (matchCountByGroup.get(entry.group) ?? 0) + 1);
      }
    }
  }

  return {
    tokens,
    isSearching,
    matchedIds,
    matchCountByGroup,
    totalMatches: matchedIds.size,
    showItem: (id: SearchItemId) => !isSearching || matchedIds.has(id),
    hitClass: (id: SearchItemId) => (isSearching && matchedIds.has(id) ? ' is-search-hit' : ''),
  };
}

export function getVisibleVaultPanels(
  isSearching: boolean,
  matchedIds: ReadonlySet<SearchItemId>,
): readonly VaultAdvancedPanel[] {
  if (!isSearching) return ['importer', 'files', 'folders', 'semantic'];
  const panels: VaultAdvancedPanel[] = [];
  if (matchedIds.has('data.importer')) panels.push('importer');
  if (matchedIds.has('data.vaultFiles')) panels.push('files');
  if (matchedIds.has('data.externalFolders')) panels.push('folders');
  if (matchedIds.has('data.semanticLinks')) panels.push('semantic');
  return panels;
}

export function getVisibleAccountSections(
  isSearching: boolean,
  matchedIds: ReadonlySet<SearchItemId>,
): readonly AccountSectionKey[] | undefined {
  if (!isSearching) return undefined;
  const list: AccountSectionKey[] = [];
  if (matchedIds.has('account.quota')) list.push('quota');
  if (matchedIds.has('account.profile')) list.push('profile');
  if (matchedIds.has('account.password')) list.push('password');
  if (matchedIds.has('account.tokens')) list.push('tokens');
  return list;
}
