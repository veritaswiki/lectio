import { type Dispatch, type SetStateAction, useMemo } from 'react';
import { shouldShowHostedAccountUi, shouldShowHostedAdminUi } from '../../shared/runtimeMode.ts';
import { api } from '../api/client.ts';
import { errorMessage, fmtCompactCount } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import type { PaletteCommand } from './CommandPalette.tsx';
import type { LayoutConfig } from './useLayoutConfig.ts';
import type { ReadingPrefs } from './useReadingPrefs.ts';
import type { SymbioteStoreHandle } from './useStore.ts';
import type { LexiconSubTab } from './workspaceTypes.ts';

export interface UseAppCommandsOptions {
  store: SymbioteStoreHandle;
  layout: LayoutConfig;
  updateLayout: (patch: Partial<LayoutConfig>) => void;
  readingPrefs: ReadingPrefs;
  updateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  isDarkTheme: boolean;
  supportsLibraryDrawer: boolean;
  effectiveDrawerOpen: boolean;
  effectiveDrawerPinned: boolean;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawerPin: () => void;
  zenMode: boolean;
  setZenMode: Dispatch<SetStateAction<boolean>>;
  setTrashOpen: Dispatch<SetStateAction<boolean>>;
  setCaptureOpen: Dispatch<SetStateAction<boolean>>;
  setCustomizerOpen: Dispatch<SetStateAction<boolean>>;
  setLexiconSubTab?: Dispatch<SetStateAction<LexiconSubTab>>;
  onOpenGraph?: () => void;
  toast: ToastFn;
}

export function useAppCommands({
  store,
  layout,
  updateLayout,
  readingPrefs,
  updateReadingPrefs,
  isDarkTheme,
  supportsLibraryDrawer,
  effectiveDrawerOpen,
  effectiveDrawerPinned,
  setDrawerOpen,
  toggleDrawerPin,
  zenMode,
  setZenMode,
  setTrashOpen,
  setCaptureOpen,
  setCustomizerOpen,
  setLexiconSubTab,
  onOpenGraph,
  toast,
}: UseAppCommandsOptions): PaletteCommand[] {
  const hasSnapshot = Boolean(store.snapshot);
  const {
    authStatus,
    undoAvailable,
    lastUndoLabel,
    triggerUndo,
    redoAvailable,
    lastRedoLabel,
    triggerRedo,
    trashCount,
    setSystemTab,
    setMode,
    setMemorySubMode,
    setTheme,
    importTextbook,
    refreshSnapshot,
    activeHookTopicId,
    setActiveHookTopicId,
  } = store;

  return useMemo<PaletteCommand[]>(() => {
    if (!hasSnapshot) return [];
    const list: PaletteCommand[] = [];
    if (undoAvailable > 0) {
      list.push({
        id: 'undo-last-action',
        label: lastUndoLabel ? `撤销：${lastUndoLabel}` : '撤销上一步操作',
        hint: '⌘Z',
        keywords: 'undo 撤销 恢复 回退',
        run: () => void triggerUndo(),
      });
    }
    if (redoAvailable > 0) {
      list.push({
        id: 'redo-last-action',
        label: lastRedoLabel ? `重做：${lastRedoLabel}` : '重做已撤销操作',
        hint: '⇧⌘Z',
        keywords: 'redo 重做 取消撤销',
        run: () => void triggerRedo(),
      });
    }
    list.push(
      {
        id: 'open-reading-atelier',
        label: '切换到精读工作台（Reading Atelier）',
        hint: 'G R',
        keywords: 'read reading atelier 精读 阅读 文档 摘录',
        run: () => setMode('read'),
      },
      {
        id: 'open-daily-outliner',
        label: '打开今日日记与嵌套大纲',
        hint: 'G D',
        keywords: 'daily journal outliner 日记 大纲 缩放 模板',
        run: () => setMode('daily'),
      },
      {
        id: 'open-spatial-whiteboard',
        label: '打开空间白板（Whiteboard）',
        hint: 'G W',
        keywords: 'whiteboard canvas spatial 白板 画布 卡片 空间',
        run: () => setMode('whiteboard'),
      },
      {
        id: 'open-memory-workspace',
        label: '切换到复习记忆（FSRS / RWKV）',
        hint: 'G M',
        keywords: 'memory review fsrs rwkv 复习 记忆 闪卡',
        run: () => setMode('memory'),
      },
      {
        id: 'open-lexicon-studio',
        label: '打开多语词库工作台（Lexicon）',
        hint: 'G L',
        keywords: 'lexicon vocab word 词库 生词 词汇',
        run: () => {
          setLexiconSubTab?.('vocab');
          setMode('lexicon');
        },
      },
      ...(onOpenGraph
        ? [
            {
              id: 'open-knowledge-graph',
              label: '打开知识星图（Graph Overview · FSRS 热色图谱）',
              hint: 'Graph',
              keywords: 'graph overview canvas star map 星图 图谱 关系 知识网络',
              run: () => onOpenGraph(),
            },
          ]
        : []),
      {
        id: 'export-roam-json',
        label: '导出 Roam Research JSON（无损保留双链、块引与白板坐标）',
        hint: 'Export',
        keywords: 'export roam json backup 导出 无损 双链 块引 白板',
        run: () => {
          const a = document.createElement('a');
          a.href = api.getExportRoamJsonUrl();
          a.download = 'lectio-roam-export.json';
          a.click();
          toast('正在下载 Roam JSON 无损导出文件');
        },
      },
      {
        id: 'export-markdown-bundle',
        label: '导出 Markdown 知识包 ZIP（含双链、块引、标签与白板坐标）',
        hint: 'Export',
        keywords: 'export markdown bundle zip 导出 知识包 备份',
        run: () => {
          const a = document.createElement('a');
          a.href = api.getExportMarkdownBundleUrl();
          a.download = 'lectio-markdown-bundle.zip';
          a.click();
          toast('正在下载 Markdown 知识包 ZIP');
        },
      },
      {
        id: 'open-tag-database',
        label: '打开标签属性库（Table / Kanban / 一键生闪卡）',
        hint: 'TagDB',
        keywords: 'tag schema database table kanban 标签 属性 看板 闪卡',
        run: () => {
          setLexiconSubTab?.('tagdb');
          setMode('lexicon');
        },
      },
      {
        id: 'toggle-theme',
        label: isDarkTheme ? '切换为石纸浅墨主题（日间）' : '切换为深海观星暗色主题（夜间）',
        hint: 'Theme',
        keywords: 'theme dark light 主题 浅色 暗色 夜间 石纸 深海',
        run: () => {
          setTheme(isDarkTheme ? 'light' : 'dark');
          toast(isDarkTheme ? '已切换至石纸浅墨主题' : '已切换至深海观星暗色主题');
        },
      },
      {
        id: 'theme-crisp-white',
        label: '切换为纯白主题（Crisp White）',
        hint: 'Crisp',
        keywords: 'theme crisp white light 纯白 亮白 主题',
        run: () => {
          setTheme('crisp');
          toast('已切换至 Crisp White 纯白主题');
        },
      },
      {
        id: 'theme-warm-paper',
        label: '切换为暖纸主题（Warm Paper）',
        hint: 'Paper',
        keywords: 'theme warm paper stone light 暖纸 石纸 主题',
        run: () => {
          setTheme('light');
          toast('已切换至 Warm Paper 暖纸主题');
        },
      },
      {
        id: 'theme-carbon-noir',
        label: '切换为碳黑暗色主题（Carbon Noir）',
        hint: 'Noir',
        keywords: 'theme carbon noir dark 暗色 碳黑 夜间 主题',
        run: () => {
          setTheme('dark');
          toast('已切换至 Carbon Noir 暗色主题');
        },
      },
      {
        id: 'theme-auto',
        label: '主题外观跟随系统自动切换',
        hint: 'Auto',
        keywords: 'theme auto system 主题 跟随系统',
        run: () => {
          setTheme('auto');
          toast('主题已设为跟随系统外观');
        },
      },
      {
        id: 'toggle-knowledge-drawer',
        label: effectiveDrawerOpen ? '收起资料库侧栏' : '打开资料库侧栏',
        hint: '⌘\\',
        keywords: 'sidebar drawer library tree 侧栏 资料库 抽屉 目录树',
        run: () => {
          if (effectiveDrawerOpen) {
            setDrawerOpen(false);
          } else {
            if (!supportsLibraryDrawer) setMode('read');
            setDrawerOpen(true);
          }
        },
      },
      {
        id: 'toggle-pin-sidebar',
        label: effectiveDrawerPinned ? '取消固定资料库侧栏' : '固定资料库侧栏',
        hint: 'Pin',
        keywords: 'sidebar pin dock 侧栏 固定 停靠 折叠',
        run: () => {
          if (!supportsLibraryDrawer) {
            setMode('read');
            updateLayout({ sidebarOpen: true, sidebarPinned: true });
          } else {
            toggleDrawerPin();
          }
        },
      },
      ...(activeHookTopicId
        ? [
            {
              id: 'clear-default-target',
              label: '清除新文章默认存放位置',
              hint: 'Library',
              keywords: 'hook default target library 默认 存放 收纳',
              run: async () => {
                await setActiveHookTopicId(null);
              },
            },
          ]
        : []),
      {
        id: 'toggle-margin',
        label: layout.marginOpen ? '收起右侧研读边栏' : '展开右侧研读边栏',
        hint: '⌘.',
        keywords: 'margin rail sidebar 研读栏 边栏 摘录 目录',
        run: () => {
          setMode('read');
          updateLayout({ marginOpen: !layout.marginOpen });
        },
      },
      {
        id: 'toggle-zen',
        label: zenMode ? '退出沉浸专注模式 (Zen)' : '进入沉浸专注模式 (Zen)',
        hint: 'Z',
        keywords: 'zen focus distraction free 专注 沉浸 隐藏 全屏',
        run: () => {
          setMode('read');
          setZenMode((v) => !v);
        },
      },
      {
        id: 'toggle-focus-dim',
        label: '切换阅读段落聚光模式（柔和淡化非聚焦段落）',
        hint: 'F',
        keywords: 'focus dim spotlight 聚光 聚焦 段落',
        run: () => {
          setMode('read');
          window.requestAnimationFrame(() => {
            window.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true }),
            );
          });
        },
      },
      {
        id: 'toggle-vocab-highlight',
        label: readingPrefs.showUnseenVocab ? '关闭正文生词透视高亮' : '开启正文生词透视高亮',
        hint: 'L',
        keywords: 'vocab highlight unseen 生词 高亮 透视 词汇',
        run: () => {
          const next = !readingPrefs.showUnseenVocab;
          updateReadingPrefs({ showUnseenVocab: next });
          toast(next ? '已开启正文生词透视高亮' : '已关闭正文生词透视高亮');
        },
      },
      {
        id: 'cycle-tts-rate',
        label: `切换语音朗读语速（当前 ${readingPrefs.defaultTtsRate}×）`,
        hint: 'TTS',
        keywords: 'tts speech audio voice rate 朗读 语音 语速',
        run: () => {
          const rates = [1, 1.25, 1.5] as const;
          const idx = rates.indexOf(readingPrefs.defaultTtsRate as 1 | 1.25 | 1.5);
          const next = rates[(idx + 1) % rates.length]!;
          updateReadingPrefs({ defaultTtsRate: next });
          toast(`默认朗读语速已设为 ${next}×`);
        },
      },
      {
        id: 'open-review-insights',
        label: '打开复习观测台与深度洞察（曲线 / 知识图谱）',
        hint: 'Insights',
        keywords: 'review insights observatory topology curve 洞察 观测台 曲线 图谱',
        run: () => {
          setMemorySubMode('observatory');
          setMode('memory');
        },
      },
      {
        id: 'open-memory-planner',
        label: '前往复习规划与节律',
        hint: 'Planner',
        keywords: 'planner schedule exam 规划 节律 备考 队列',
        run: () => {
          setMemorySubMode('planner');
          setMode('memory');
        },
      },
      {
        id: 'open-card-library',
        label: '前往记忆卡片总库',
        hint: 'Cards',
        keywords: 'cards library 卡片 总库 检索',
        run: () => {
          setMemorySubMode('library');
          setMode('memory');
        },
      },
      {
        id: 'open-trash',
        label:
          trashCount > 0 ? `打开垃圾箱（${fmtCompactCount(trashCount)} 项可恢复）` : '打开垃圾箱',
        hint: 'Trash',
        keywords: 'trash recycle restore 垃圾箱 回收站 恢复 删除',
        run: () => setTrashOpen(true),
      },
      {
        id: 'quick-capture',
        label: '快速入库（速记 / 剪藏 / 导入 / 智能分章）',
        hint: 'Capture',
        keywords: 'capture import new 入库 剪藏 导入 分章',
        run: () => setCaptureOpen(true),
      },
      {
        id: 'settings-appearance',
        label: '设置 · 外观与排版（主题 / 字体 / 版心 / 行高 / 密度）',
        hint: 'Appearance',
        keywords:
          'settings appearance font theme measure typography 设置 外观 字体 排版 版心 行高 主题',
        run: () => {
          setSystemTab('appearance');
          setMode('system');
        },
      },
      {
        id: 'settings-reading',
        label: '设置 · 阅读与习词（交互策略 / 生词 / 词性 / 朗读 / 布局）',
        hint: 'Reading',
        keywords: 'settings reading vocab pos tts layout margin 设置 阅读 习词 词性 朗读 停靠 布局',
        run: () => {
          setSystemTab('reading');
          setMode('system');
        },
      },
      {
        id: 'settings-engine',
        label: '设置 · 记忆调度与引擎（保留率 / 评分模式 / RWKV & FSRS）',
        hint: 'Engine',
        keywords: 'settings engine rwkv fsrs retention rating 设置 记忆 调度 引擎 保留率 评分',
        run: () => {
          setSystemTab('engine');
          setMode('system');
        },
      },
      {
        id: 'settings-data',
        label: '设置 · 数据与同步（Vault / 导出 / 教科书 / 垃圾箱 / PWA）',
        hint: 'Data',
        keywords: 'settings data vault sync export backup pwa 设置 数据 同步 导出 备份 教科书',
        run: () => {
          setSystemTab('data');
          setMode('system');
        },
      },
      {
        id: 'import-textbook',
        label: '导入《Lectio 认知工程实战教科书》与 NYU 分析哲学原著库',
        hint: 'Textbook',
        keywords: 'textbook nyu starter import 教科书 导入 原著',
        run: () => void importTextbook(),
      },
      {
        id: 'layout-customizer',
        label: '自定义画布与研读栏停靠布局',
        hint: 'Layout',
        keywords: 'layout customizer dock margin sidebar 布局 停靠 自定义',
        run: () => setCustomizerOpen(true),
      },
      {
        id: 'sync-vault',
        label: '双向同步本地 Markdown Vault',
        hint: 'Vault',
        keywords: 'vault markdown sync 同步 本地',
        run: async () => {
          try {
            const res = await api.syncVault(true);
            toast(`已同步 Vault：写入 ${res.written_files} 个文件`);
            await refreshSnapshot();
          } catch (err: unknown) {
            toast(errorMessage(err, 'Vault 同步失败'), true);
          }
        },
      },
      {
        id: 'mercy',
        label: '一键顺延积压文章',
        hint: 'Queue',
        keywords: 'mercy postpone reading queue 顺延 积压 过载 待读',
        run: async () => {
          try {
            const res = await api.runReadingMercy();
            toast(
              res.postponed_count === 0
                ? '待读队列处于合理范围内'
                : `已顺延 ${res.postponed_count} 篇低优先级文章`,
            );
            await refreshSnapshot();
          } catch (err: unknown) {
            toast(errorMessage(err, '执行失败'), true);
          }
        },
      },
      ...(shouldShowHostedAccountUi(authStatus)
        ? [
            {
              id: 'open-account',
              label: '账号与安全（等级配额、授权码兑换、预留邮箱与令牌）',
              hint: 'Account',
              keywords: 'account auth profile password token 账号 安全 密码 令牌',
              run: () => {
                setSystemTab('account');
                setMode('system');
              },
            },
            ...(shouldShowHostedAdminUi(authStatus)
              ? [
                  {
                    id: 'open-admin',
                    label: '管理员控制台（用户等级限定、RWKV 权限与授权码发放）',
                    hint: 'Admin',
                    keywords: 'admin owner console 管理员 控制台',
                    run: () => {
                      setSystemTab('admin');
                      setMode('system');
                    },
                  },
                ]
              : []),
          ]
        : []),
      ...(authStatus?.capabilities.rwkv_enabled !== false
        ? [
            {
              id: 'checkpoint',
              label: '保存 RWKV 状态检查点',
              hint: 'Engine',
              keywords: 'rwkv checkpoint save 检查点 状态',
              run: async () => {
                try {
                  const res = await api.saveCheckpoint();
                  toast(`已保存检查点（${Math.round(res.checkpoint_bytes / 1024)} KB）`);
                  await refreshSnapshot();
                } catch (err: unknown) {
                  toast(errorMessage(err, '检查点保存失败'), true);
                }
              },
            },
          ]
        : []),
    );
    return list;
  }, [
    activeHookTopicId,
    authStatus,
    effectiveDrawerOpen,
    effectiveDrawerPinned,
    hasSnapshot,
    importTextbook,
    isDarkTheme,
    lastRedoLabel,
    lastUndoLabel,
    layout.marginOpen,
    readingPrefs.defaultTtsRate,
    readingPrefs.showUnseenVocab,
    redoAvailable,
    refreshSnapshot,
    setActiveHookTopicId,
    setCaptureOpen,
    setCustomizerOpen,
    setDrawerOpen,
    onOpenGraph,
    setLexiconSubTab,
    setMemorySubMode,
    setMode,
    setSystemTab,
    setTheme,
    setTrashOpen,
    setZenMode,
    supportsLibraryDrawer,
    toast,
    toggleDrawerPin,
    trashCount,
    triggerRedo,
    triggerUndo,
    undoAvailable,
    updateLayout,
    updateReadingPrefs,
    zenMode,
  ]);
}
