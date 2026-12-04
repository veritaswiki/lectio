# Lectio Design Constitution (`DESIGN.md`)

> 融合 **Emil Kowalski (Linear / Sonner / Vaul)**、**Rauno Freiberg (Vercel)**、**Jakub Krehel** 与 **Julien Thibeaut (ibelick)** 的顶级设计工程规范，作为 Lectio（<https://lectio.wiki>）长期迭代的视觉与交互宪法（`learn-taste` 沉淀基线）。

## 1. 组件白名单与技术栈铁律 (`pick-ui-library`)
- **样式系统**：Semantic CSS Variables + Tailwind / 严格刻度变量（杜绝魔法数字与任意硬编码色值）。
- **专精体验组件**：
  - 通知 Toast → `sonner`
  - 命令菜单 (`⌘K`) → `cmdk`
  - 物理动效与过渡 → `motion/react`
  - 图标系统 → `lucide-react`（统一 `strokeWidth={1.75}`，按钮内 `14px–16px`，标题旁 `18px–20px`）
  - 数学公式 → `katex`（行内 `$...$` 与块级 `$$...$$`）
  - 原生 PDF 渲染 → `pdfjs-dist`（真实文本层与页码锚点）
  - 离线优先 → `vite-plugin-pwa`

## 2. 90/10 中性色与光影工艺 (`make-interfaces-feel-better`)
- **90/10 色彩配比**：90% 界面由冷静克制的石纸/静夜中性灰构成，全站仅保留 **1 个** 主强调色用于核心 CTA 与选中态。
- **反廉价感禁令**：
  - 严禁大面积蓝紫/彩虹渐变与渐变大标题。
  - 严禁使用 Emoji 代替正式 UI 图标。
  - 严禁所有卡片排成完全对称的三列方阵；按信息权重使用非对称 Bento 布局、细分割线与留白。
  - 严禁静态元数据套胶囊药丸（Zero-Pill Metadata）；静态标签/数字/时间使用 `·` 分隔的干净文本。
- **多层拟真阴影与极细边框**：
  - 浅色边框 `rgba(0, 0, 0, 0.08)`，深色边框 `rgba(255, 255, 255, 0.08)`，搭配极低透明度多层阴影。
  - 图片外层加内嵌微描边 `inset 0 0 0 1px rgba(0, 0, 0, 0.1)`，防止浅色图边缘融进背景。
  - **嵌套圆角数学一致**：外层半径 = 内层半径 + 内边距（如外层 `12px`，内层 `8px`）。
- **排版与光学对齐**：
  - 标题使用 `text-wrap: balance` 与紧凑字距；说明文字使用 `text-wrap: pretty` 并降色。
  - 所有数字、回忆率、间隔、计数、时间戳强制 `font-variant-numeric: tabular-nums`。
  - **Hover / Active 状态严禁改变 `font-weight`**，杜绝文字水平抖动。
  - 播放三角形或方向箭头图标做 `1px` 光学视觉居中偏移。

## 3. 物理动效与频率门控 (`emil-design-eng`)
- **高频零动画铁律**：每日触发 100+ 次的操作（键盘导航、评分提交、切卡、删除、右键菜单）必须瞬间响应，绝不叠加冗余延迟动画。
- **精确缓动与时长**：
  - 弹窗/抽屉/Toast 入场：`cubic-bezier(0.23, 1, 0.32, 1)`，时长严格控制在 `150ms–220ms`（绝不超过 `300ms`）。
  - 弹窗缩放从 `scale(0.96)` + `opacity: 0` 入场（禁止 `scale(0)`）。
  - 按钮按压阻尼：`active: scale(0.97)`。
- **GPU 性能红线**：仅动画 `transform` 与 `opacity`，严禁动画 `height` / `width` / `padding`；严格尊重 `prefers-reduced-motion`。

## 4. 隐形交互与移动端原生感 (`web-design-guidelines` & `mobile-native`)
- **消除点击死区**：列表项、菜单项与导航项使用内部 `padding` 填满间距，鼠标滑动无空白缝隙。
- **事件隔离**：按钮、Tab、快捷键芯片禁用文本选中（`user-select: none`）；装饰层强制 `pointer-events: none`。
- **圆角焦点环**：统一 `:focus-visible` 圆角光环，禁止破坏性的原生矩形外框。
- **移动端 11 项细节**：全屏容器使用 `min-height: 100dvh`（禁止 `100vh`）、移动端输入框字号 `>= 16px` 防 iOS 缩放、禁用 `-webkit-tap-highlight-color`、配置 `touch-action: manipulation`、避免移动端粘滞 hover。

## 5. 极端边界压力测试 (`break-ui`)
每次 UI 迭代必须通过以下脏数据边界检查：
1. **超长文本（50+ 字符标题/文件名/URL）**：必须 `min-width: 0` + `text-overflow: ellipsis` 或 `line-clamp`，绝不撑破容器或产生水平滚动条。
2. **超大数字（`9,999,999` 卡片数 / 复习次数）**：强制 `tabular-nums` + 紧凑格式化（`fmtCompactCount`）。
3. **空态与加载态**：所有列表、筛选、检索结果都必须具备设计完整的 `EmptyState`（含下一步主操作按钮）与匹配几何高度的 `Skeleton`。
