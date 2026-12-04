# 歸藏阅读设计系统

## 来源

Symbiote 的界面视觉参考自：

- 仓库：`https://github.com/op7418/dsh-guizang-design`
- Page Skill commit：`bb39103c94c286ea8e729daf40e5ed9348ac608e`
- 插件 commit：`e275f1e4d4a81bd4875c251d33c643c242a8a8fd`
- 许可证：AGPL-3.0

本项目迁移的是设计语言、色彩令牌、中文排版规则与版式方法，不是对上游 CSS 的逐字复制。
实现集中在 `src/guizang.css`，在旧的 `src/styles.css` 之后加载，以覆盖历史样式。

## 采用的主题

浅色采用「墨水经典」，深色采用同一系统的「午夜墨」。

```css
/* 墨水经典 */
--paper: #f1efea;
--paper-2: #e8e5de;
--ink: #0a0a0b;
--text-body: #2c2b2c;
--muted: #68625a;
--line-strong: #7e7d7b;
--line: #b7b5b2;
--line-subtle: #d1cfcb;
--accent: #111111;
--accent-soft: #d8d2c6;

/* 午夜墨 */
--paper: #0e0d0c;
--paper-2: #1a1714;
--ink: #ece2cf;
--text-body: #d5ccbb;
--muted: #9a8c75;
--line-strong: #67635b;
--line: #373430;
--line-subtle: #23211f;
--accent: #d4a04a;
--accent-soft: #3a2a14;
```

每套主题只有一个强调色。阅读、导航、表单、表格与反馈控件不再各自引入品牌色；
危险操作靠文案与细线区分，不靠红色色块。

## 字体

本机已有 Noto CJK，因此使用以下字体栈：

```css
--font-serif: "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC",
  "Songti SC", STSong, serif;
--font-sans: "Noto Sans CJK SC", "Noto Sans SC", "PingFang SC",
  "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
--font-mono: "Noto Sans Mono CJK SC", "SFMono-Regular", "SF Mono", Menlo,
  ui-monospace, monospace;
```

- 标题与正文：衬线字体。
- 界面文字、表头与操作：无衬线字体。
- kicker、文档编号、测量值、键名：等宽字体。

## 中文正文

- 正文默认 `17px / 1.85`（设计系统 `--fs-body` / `--lh-body`），
  可在 **设置页** 按 0.5px 步进调到 15–24px，行高 1.5–2.2 分别调整。
- 阅读栏保持窄栏，默认约 30–32 个汉字一行。
- 正文使用 `text-align: justify` 与 `text-justify: inter-character`。
- 列表、表格、代码和包含链接的段落保持左对齐。
- 段首不缩进，段距约 `1em`，靠留白分段。
- 中文强调使用着重号，不使用浏览器伪斜体。
- 标题使用 500 字重与正向字距 `0.03em`，不使用负字距。
- 使用 `line-break: strict`、`text-spacing-trim: normal` 与 `overflow-wrap: break-word`。

## 版式语言

- 阅读页是书页：居中标头、一行等宽 kicker、居中大标题、元信息、✦ 花饰与一条发丝线。
- 左栏是 Contents：导航用 `01–06` 编号，文档树是档案目录，活动项只留一条左侧细线。
- 右侧摘录是 marginalia：无卡片盒，无圆角，无投影，只有细线与页边留白。
- 表格是书页三线表：顶部与底部粗线，表头一条细线，无竖线、无斑马纹。
- 复习卡是校样页：大号衬线问题、单一强调色、评分区只有线，不再堆彩色块。
- 卡片库是账册，笔记与引擎是目录与版权页；统一取消大圆角、玻璃拟态和装饰性色块。
- 滚动条全部隐藏，但滚轮、触控板、键盘和程序滚动不变。
- 参数调节统一用 `− / 值 / +` 步进器，不再出现 range 滑杆；六个视图验收 `input[type=range]` 为 0。

## 工作流侧栏

默认是**工作流侧栏 · 正文**两栏。侧栏不是功能清单，而是一条工作流：

- 五个阶段固定为「阅读 → 记忆 → 语言 → 笔记 → 系统」，阶段内再列叶子入口。
- 点阶段原地展开，再点收起；侧栏永远单列，不并排、不整块替换。
- 文档树与阅读队列挂在「阅读」段里；切换到卡片库或复习再回来，树仍在原处。
- 左栏可直接隐藏 / 展开（`⌘\`），右缘拖拽改宽，双击手柄复位；宽度写 `localStorage`。
- 左栏里的「文档 / 队列」是两段可折叠下拉：点标题展开，再点收起，两段都开时按 2:1 分高度。
- 不再提供「把树拖到导航上/下方或右侧停靠」的第二套布局；单列是唯一形态。
- 摘录栏可在「第三栏」（参与布局）与「浮层」（覆盖正文）间切换；
  窄屏自动退回浮层，避免把正文挤没。
- 1024px 以下左栏收成 64px 图标栏，文档树成为贴着侧栏的抽屉。
- 章节目录是正文右侧的窄轴，按 `h2` 生成，滚动时高亮当前节，点击跳转。
- 快捷键：`⌘\` 开合整个左栏，`⌘⇧\` 开合章节目录。
- 文档树层级缩进 8px，用一像素引导线读层级，不再靠大段空白。

## 字号体系

字体大小不写死 px，而是走设计系统的 13 个排版角色：

| 角色 | 字号 | 用途 |
|---|---|---|
| `--fs-display` | 2.7rem | 文档大标题 |
| `--fs-heading` | 1.85rem | 章节标题 |
| `--fs-subhead` | 1rem | 小节标题、设置项名称 |
| `--fs-lead` | 1.05rem | 导语、副标题 |
| `--fs-body` | 1.0625rem (17px) | 正文 |
| `--fs-small` | 0.9rem | 次要正文 |
| `--fs-caption` | 0.8125rem (13px) | 说明文字、界面兜底字号 |
| `--fs-label` | 0.8125rem | kicker、编号、等宽标签 |
| `--fs-meta` | 0.75rem (12px) | 最小字号：度量值、批注、计数 |
| `--fs-quote` | 1.6rem | 引文 |

`--fs-meta` 是设计系统的**下限**。任何界面文字都不应小于 12px。
`magazine.css` 里 116 处历史硬编码（7px / 7.5px / 8px / 11px …）已全部映射到上述角色。

根字号锁 16px，界面缩放通过 `--ui-scale`（设置页可调 85%–125%）乘以根字号实现：
角色都是 rem，所以整条阶梯等比放大，不改栅格与行长比例。

## 设置页

`#settings` 提供四组设置，改完即时写库、无需保存按钮：

- **正文字号** 15–24px（默认 17）
- **正文行高** 1.5–2.2（默认 1.85）
- **界面字号** 85%–125%（默认 100%）
- **目标记忆强度 / 每日阅读预算 / 主题**

正文与界面字号解耦：阅读区跟随 `--text-size`，界面跟随 `--ui-scale`。
带一个按当前字号 / 行高实时渲染的 30 字阅读轴预览。

## 浏览器验收

验收脚本不引入 Playwright/Puppeteer，直接使用本机 Chrome 的 CDP。

```bash
npm run build
npm run test:browser
```

默认访问 `http://127.0.0.1:4318`，验证：

- 真实文档树 ≥ 10 行，层级缩进 ≤ 12px，存在拖拽手柄。
- 章节目录为第四栏，≥ 5 节且有当前节高亮。
- 打开真实材料「工具一 · 行为预判与动力学总览」。
- 正文 ≥ 20 块，真实 GFM 表格 ≥ 4 个且有数据行。
- 阅读区滚动条计算样式为 `none`。
- 右侧旧卡片盒数量为 0。
- 七个主视图（阅读 / 记忆流 / 卡片库 / 原子笔记 / 外部资料 / 引擎 / 设置）
  无页面级横向溢出、无错误横幅、无滑杆。
- 摘录栏默认停靠为第三栏，可切换为浮层；两种模式都不挤压 510px 阅读版心。
- 430px 移动端无横向溢出。
- 深色主题生效且无横向溢出。
- 浏览器无 console error。
- 同时生成桌面、移动端、深色截图与 `summary.json`。

可用环境变量：

```bash
SYMBIOTE_BASE_URL=http://127.0.0.1:4318 \
CHROME_BIN=/opt/google/chrome/chrome \
SYMBIOTE_SMOKE_DIR=/tmp/symbiote-smoke \
npm run test:browser
```

截图与摘要默认写到系统临时目录下的 `symbiote-browser-smoke-*`。
