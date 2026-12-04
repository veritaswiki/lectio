# Symbiote 板块化架构与标杆项目能力迁移蓝图

本文档将 Symbiote 梳理为 **1 个全局调度壳层 + 6 个高内聚业务板块**，逐一对照全球同类标杆产品的核心优势，并记录已落地与规划中的迁移项。

---

## 0. 全局工作区壳层（Shell & Command Hub）
- **核心职责**：多标签文档管理、可停靠/悬浮三栏布局、全局命令面板、跨板块导航与离线队列同步。
- **代码边界**：`src/app/moduleRegistry.ts`、`src/app/App.tsx`、`src/app/Sidebar.tsx`、`src/app/CommandPalette.tsx`、`src/app/useStore.ts`。
- **对标标杆**：**Linear** · **Raycast** · **Obsidian Quick Switcher** · **Arc Browser**
- **标杆优点拆解与迁移**：
  - ✅ **单一模块注册表（Module Registry）**：将 6 大板块的路由、Hash 别名、标题、图标、预加载器、快捷键和弦收敛至 `src/app/moduleRegistry.ts`，消除多处硬编码重复。
  - ✅ **Linear 双键和弦导航（`G` → `R/M/N/L/V/S`）**：任意非输入状态下先按 `G` 再按板块首字母，毫秒级直达目标工作台，并显示轻量和弦提示。
  - ✅ **Raycast / Obsidian 最近访问历史（MRU Recent Switcher）**：打开 `⌘K` 且未输入关键词时，置顶展示最近访问的文档与笔记，一键回跳工作现场。

---

## 1. 阅读工作台（`read` · Reading Atelier & Margin）
- **核心职责**：渐进阅读队列、块级就地编辑、划词摘录/挖空/拆子文、生词高亮透视、语音朗读、研读边栏。
- **代码边界**：`src/features/reading/*`、`src/features/editor/*`、`src/features/library/*`。
- **对标标杆**：**Readwise Reader** · **SuperMemo 19** · **LingQ** · **MarginNote**
- **标杆优点拆解与迁移**：
  - ✅ **Readwise Reader 文内即时检索（`⌘F` / 搜索条）**：在不打断阅读排版的前提下，实时统计命中段数并支持上下跳转定位到对应块。
  - ✅ **Readwise Reader 段落聚光聚焦（Focus Dim）**：开启聚焦模式后，淡化非当前段落，配合 `J/K` 键形成沉浸式逐段精读体验。
  - ✅ **Readwise Reader 动态剩余阅读时长**：依据实时滚动比例动态计算「剩 X 分钟」，取代静态总耗时。
  - 🔜 **后续演进**：多色语义荧光笔分类、文章级阅读热力回放。

---

## 2. 记忆工作台（`memory` · Memory Stream & Observatory）
- **核心职责**：RWKV-7 / FSRS-6 双轨连续时间调度、记忆流复习、顽固卡诊疗、记忆观测台、知识拓扑、规划节律与卡片总库。
- **代码边界**：`src/features/memory/*`。
- **对标标杆**：**Anki (FSRS)** · **Mochi** · **RemNote** · **SuperMemo**
- **标杆优点拆解与迁移**：
  - ✅ **Anki / RemNote 复习会话进度条（Session Pace HUD）**：在卡片上方呈现本轮进度、本轮保留命中率（Good+Easy 占比）与单卡平均反应耗时。
  - ✅ **Mochi / Anki 默写核对模式（Type-in Recall Diff，`T`）**：支持揭示答案前输入默写内容，揭示后以词/字级 Diff 高亮命中、遗漏与多余部分并给出精确匹配度。
  - ✅ **Anki / RemNote 本轮跳过（Bury / Skip for Session，`S`）**：遇到暂时不想作答的卡片可一键移至本轮队尾，不污染 FSRS/RWKV 长期调度参数。
  - 🔜 **后续演进**：自定义过滤牌组构建器、卡片批量标签模板。

---

## 3. 笔记与数据表（`notes` · Notes & Supertags）
- **核心职责**：Zettelkasten 原子笔记、Markdown / Outliner 双模态编辑、行内闪卡语法、双链图谱、版本历史、超级标签属性表。
- **代码边界**：`src/features/notes/*`、`src/features/studio/NotesStudio.tsx`、`src/features/studio/OutlinerEditor.tsx`、`src/features/studio/TagTablesStudio.tsx`。
- **对标标杆**：**Obsidian** · **Tana** · **Logseq** · **Notion**
- **标杆优点拆解与迁移**：
  - ✅ **Obsidian 潜在未链接提及（Unlinked Mentions）**：自动扫描全库其他笔记与文档正文中提到当前笔记标题但尚未加 `[[...]]` 的位置，支持一键转为双链或直达原文。
  - ✅ **Obsidian / Tana 标签筛选条与多维排序**：自动聚合所有笔记标签为可点击筛选器，支持按最近更新、标题 A–Z、关联卡片数、双链连接数排序。
  - 🔜 **后续演进**：块引用嵌入预览（`![[...]]`）、看板/画廊多视图切换。

---

## 4. 多语词库（`lexicon` · Multilingual Lexicon）
- **核心职责**：跨文档词汇采集、LingQ 1–5 熟悉度分级、CEFR 水平估算、离线词典音标词性提示、语境制卡与原文出处反查。
- **代码边界**：`src/features/studio/LexiconStudio.tsx`、`shared/vocab.ts`、`shared/vocabDict.ts`。
- **对标标杆**：**LingQ** · **Readlang** · **Migaku** · **Anki**
- **标杆优点拆解与迁移**：
  - ✅ **LingQ / Readlang 键盘极速分拣流**：列表内支持 `J/K`（或 `↑/↓`）切词、`1–5` 秒标熟悉度并自动推进下一词、`P` 朗读发音，摆脱鼠标往返点击。
  - ✅ **多维词频与熟悉度排序**：支持按全库高频优先、最近更新、熟悉度升序（优先攻克生词）与字母顺序排序。
  - ✅ **Anki TSV 一键导出**：将当前筛选结果导出为标准制表符分隔 `.tsv` 文件（词形 / 释义 / 例句 / 语种 / 等级），无缝兼容 Anki 导入。
  - 🔜 **后续演进**：词根词缀同族聚类、语境例句轮播。

---

## 5. 影音与 PDF（`media` · Media & PDF Workbench）
- **核心职责**：音文同步精听与原声切片制卡、PDF.js 原生阅读与图像遮挡制卡、渐进视频时间轴切片。
- **代码边界**：`src/features/studio/MediaWorkbench.tsx`、`shared/mediaSync.ts`。
- **对标标杆**：**Language Reactor (LLN)** · **Migaku** · **LiquidText** · **MarginNote**
- **标杆优点拆解与迁移**：
  - ✅ **Language Reactor 盲听遮译（`B`）与逐句自动暂停（Auto-Pause）**：盲听模式下模糊遮罩译文（悬停或按键显示），配合逐句播完自动暂停，打造影子跟读闭环。
  - ✅ **Language Reactor 精听键盘播控**：`Space` 播放/暂停、`A/D` 上一句/下一句、`R` 重播当前句、`B` 切换盲听。
  - ✅ **LiquidText / MarginNote PDF 锚点回跳**：右侧已保存的页码摘录卡片支持点击直跳对应 PDF 页码，并高亮当前页所属摘录。
  - 🔜 **后续演进**：PDF 双页视图与文本框选高亮层、音频波形缩略图。

---

## 6. 系统与模块中心（`system` · Settings & Module Hub）
- **核心职责**：主题与排版微调、工作区布局预设、阅读习词偏好、RWKV/FSRS 引擎调度与体检、Vault 双向同步与因果增量同步。
- **代码边界**：`src/features/system/SystemView.tsx`、`src/features/studio/VaultStudio.tsx`。
- **对标标杆**：**Linear Settings** · **Raycast Extensions** · **Obsidian Core Plugins**
- **标杆优点拆解与迁移**：
  - ✅ **模块架构蓝图面板（Module Hub）**：在设置中心内直观呈现 6 大板块的实时数据量、对标标杆能力矩阵、和弦快捷键与一键跳转入口。
