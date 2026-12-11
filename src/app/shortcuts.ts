export interface ShortcutEntry {
  id: string;
  keys: readonly string[];
  label: string;
  description: string;
}

export interface ShortcutGroup {
  id: 'global' | 'reading' | 'editor' | 'memory';
  title: string;
  items: readonly ShortcutEntry[];
}

export const SYMBIOTE_SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'global',
    title: '全局导航与面板',
    items: [
      {
        id: 'open-palette',
        keys: ['⌘', 'K'],
        label: '打开命令面板与全文检索',
        description: '快速检索主题、原子笔记、记忆卡或执行工作台动作',
      },
      {
        id: 'open-shortcuts',
        keys: ['⌘', '/'],
        label: '打开键盘快捷键清单',
        description: '直接切入命令面板中的快捷键速查视图',
      },
      {
        id: 'toggle-sidebar',
        keys: ['⌘', '\\'],
        label: '展开 / 收起知识资料库抽屉',
        description: '一键呼出或收起知识树、今日队列与概念资料库',
      },
      {
        id: 'toggle-margin',
        keys: ['⌘', '.'],
        label: '展开 / 收起研读边栏',
        description: '在精读工作台中切换摘录、词汇、侧写笔记与目录',
      },
      {
        id: 'goto-chords',
        keys: ['G', 'R/D/W/M/L/S'],
        label: '板块和弦直达',
        description: '先按 G 再按首字母，瞬切精读 / 日记大纲 / 白板 / 复习 / 词库 / 设置',
      },
    ],
  },
  {
    id: 'reading',
    title: '阅读与习词一体化',
    items: [
      {
        id: 'nav-blocks',
        keys: ['J', '/', 'K'],
        label: '下一段 / 上一段聚焦导航',
        description: '键盘平滑漫游长文档段落并同步滚动位置',
      },
      {
        id: 'edit-focused-block',
        keys: ['E'],
        label: '就地编辑当前聚焦段落',
        description: '零跳变进入块级编辑，无需脱离阅读与习词现场',
      },
      {
        id: 'toggle-vocab-layer',
        keys: ['L'],
        label: '切换生词透视高亮',
        description: '控制正文生词轻下划线提示的显示与隐藏',
      },
      {
        id: 'step-vocab',
        keys: ['Tab', '/', '⇧Tab'],
        label: '逐词向前 / 向后推进查词',
        description: '在释义浮窗中连续标级并自动滚动定位下一生词',
      },
      {
        id: 'alt-click-word',
        keys: ['⌥', '点击'],
        label: '强制查词并标级',
        description: '在任意模式下点击正文词条即时唤起词典与语境制卡',
      },
      {
        id: 'extract-selection',
        keys: ['H', '或', '⌥X'],
        label: '摘录选中文本或聚焦段落',
        description: '直接沉淀至研读边栏并保留原文段落锚点',
      },
      {
        id: 'extract-child-topic',
        keys: ['⇧', '⌥', 'X'],
        label: '树形摘录为嵌套子主题',
        description: '在知识树中为选中内容建立子主题并继承出处与优先级',
      },
      {
        id: 'cloze-selection',
        keys: ['⌥', 'Z'],
        label: '将选中文本转为挖空卡',
        description: '打开交互式挖空工作台，支持实时预览与 20 条制卡质检',
      },
      {
        id: 'qa-selection',
        keys: ['⌥', 'Q'],
        label: '将选中文本制作问答纸卡',
        description: '打开纸卡问答模式，以选中内容作答案草稿并实时质检',
      },
      {
        id: 'split-selection',
        keys: ['⌥', 'S'],
        label: '将选中内容拆分为子文档',
        description: '建立层级子文档并在原处自动保留双链',
      },
      {
        id: 'dismiss-topic',
        keys: ['⌃', 'D'],
        label: '移出 / 恢复阅读队列（Dismiss）',
        description: '标记精读完成并移出渐进阅读队列，保留文档与已制卡片',
      },
      {
        id: 'done-topic',
        keys: ['⌃', '⇧', 'Enter'],
        label: '完成清文并保留子卡（Done!）',
        description: '移出阅读队列并清空已消化正文，完整保留所有下级摘录与卡片',
      },
      {
        id: 'element-parameters',
        keys: ['⌃', '⇧', 'P'],
        label: '打开元素参数面板（Element Parameters）',
        description: '精准调整 Priority / Top%、A-Factor、间隔天数、状态与无限树归属',
      },
      {
        id: 'move-element',
        keys: ['⇧', '⌃', 'V'],
        label: '移动元素至任意层级（Move Element）',
        description: '在知识树或复习台中快速检索并重挂节点或卡片的父级位置',
      },
      {
        id: 'branch-stats',
        keys: ['⌥', 'B'],
        label: '查看当前知识树分支统计',
        description: '汇总子树文档数、到期队列、卡片成熟度与累计停留时长',
      },
      {
        id: 'tree-supermemo-ops',
        keys: ['Insert', '/', '⇧Insert', '/', 'F11'],
        label: '知识树同级/子级新建 · 复制 · 随机抽测分支',
        description: '支持 Insert 建同级、⇧Insert 建子级、⌥B 处理分支、⌥L 复习分支、F11 分支随机抽测与 ⌃Home/End 首尾跳转',
      },
      {
        id: 'set-readpoint',
        keys: ['B'],
        label: '将聚焦段落设为阅读断点',
        description: '更新进度条上的断点书签以便下次续读',
      },
      {
        id: 'toggle-zen',
        keys: ['Z'],
        label: '切换沉浸专注模式',
        description: '隐藏周边栏位仅保留文档纸面（Esc 退出）',
      },
      {
        id: 'doc-find',
        keys: ['⌘', 'F'],
        label: '当前文档内即时检索',
        description: '统计全文命中段数并支持上下跳转定位（Readwise Reader 风格）',
      },
      {
        id: 'focus-dim',
        keys: ['F'],
        label: '段落聚光聚焦模式',
        description: '淡化非当前阅读段落，配合 J/K 键沉浸逐段精读',
      },
    ],
  },
  {
    id: 'editor',
    title: '块级编辑与双链',
    items: [
      {
        id: 'slash-cmd',
        keys: ['/'],
        label: '唤起块级斜杠命令菜单',
        description: '快速插入标题、列表、待办、引用、代码块与拆节',
      },
      {
        id: 'wiki-link',
        keys: ['[['],
        label: '插入主题 / 笔记双链',
        description: '实时联想全库文档与原子笔记并建立双向链接',
      },
      {
        id: 'editor-undo',
        keys: ['⌘', 'Z'],
        label: '撤销 / 重做块级编辑',
        description: '按住 ⇧ 可重做最近一次正文修改',
      },
      {
        id: 'exit-edit',
        keys: ['Esc'],
        label: '完成编辑返回阅读流',
        description: '自动保存当前段落并恢复即时点词高亮',
      },
      {
        id: 'outliner-zoom',
        keys: ['⌘', 'Enter'],
        label: '大纲缩放聚焦当前块',
        description: '在日记大纲中将当前节点缩放为聚焦视图',
      },
      {
        id: 'outliner-reorder',
        keys: ['⌥', '↑', '/', '↓'],
        label: '大纲块上下重排（保持光标与滚动）',
        description: '同级上下移动当前大纲块及子树，无损保留光标偏移与撤销历史',
      },
      {
        id: 'outliner-indent',
        keys: ['Tab', '/', '⇧Tab'],
        label: '大纲块缩进 / 反缩进嵌套',
        description: '按 Tab 挂入上一同级子节点，⇧Tab 升回父级同层，零跳版保光标',
      },
      {
        id: 'whiteboard-fit',
        keys: ['G', 'W'],
        label: '切换空间白板与画布漫游',
        description: '直达空间白板，通过命令面板一键居中画布或新建便签卡',
      },
    ],
  },
  {
    id: 'memory',
    title: '记忆流复习台',
    items: [
      {
        id: 'reveal-answer',
        keys: ['Space'],
        label: '揭示当前记忆卡答案',
        description: '展开挖空或问答背面并展示四档间隔预测',
      },
      {
        id: 'rate-card',
        keys: ['1', '2', '3', '4', '或', 'Enter'],
        label: '评分推进（四档 1–4 / 极简 Enter=知道）',
        description: '实时推进 RWKV 神经状态或 FSRS-6 记忆曲线',
      },
      {
        id: 'undo-review',
        keys: ['⌘', 'Z'],
        label: '无损撤销上一次评分',
        description: '回滚记忆状态、跨卡涟漪与复习日志',
      },
      {
        id: 'speak-card',
        keys: ['R'],
        label: '朗读当前卡片正文',
        description: '按自动检测语种朗读当前复习卡片',
      },
      {
        id: 'choose-interval',
        keys: ['J'],
        label: '自选下一次复习间隔',
        description: '揭示后打开五档间隔选择器手动微调排期',
      },
      {
        id: 'review-history',
        keys: ['⌥', '←', '/', '→'],
        label: '回看本轮已答卡片',
        description: '在当前复习会话内前进或后退检查刚答过的卡片',
      },
      {
        id: 'toggle-type-recall',
        keys: ['T'],
        label: '开启 / 关闭默写核对模式',
        description: '揭示答案前默写核心内容，揭示后展示词级 Diff 与匹配度',
      },
      {
        id: 'quick-edit-card',
        keys: ['Q'],
        label: '复习中就地编辑 / 精简当前卡片',
        description: '立即唤起卡片编辑器与制卡质量检查，保存后无缝继续复习流',
      },
      {
        id: 'skip-card-session',
        keys: ['S'],
        label: '本轮跳过（移至队尾）',
        description: '不改动调度算法，将当前卡延后至本轮队尾稍后再答',
      },
    ],
  },
];

export function filterShortcutGroups(query: string): ShortcutGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...SYMBIOTE_SHORTCUT_GROUPS];
  const out: ShortcutGroup[] = [];
  for (const group of SYMBIOTE_SHORTCUT_GROUPS) {
    const items = group.items.filter((item) => {
      const hay = `${group.title} ${item.label} ${item.description} ${item.keys.join(' ')}`.toLowerCase();
      return hay.includes(needle);
    });
    if (items.length > 0) {
      out.push({ ...group, items });
    }
  }
  return out;
}

export function computeScrollProgress(scrollTop: number, scrollHeight: number, clientHeight: number): {
  ratio: number;
  scrollable: boolean;
  percent: number;
} {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll <= 8) {
    return { ratio: 1, scrollable: false, percent: 100 };
  }
  const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
  return {
    ratio,
    scrollable: true,
    percent: Math.round(ratio * 100),
  };
}
