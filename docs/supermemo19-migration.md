# SuperMemo 19 → Symbiote：可迁移功能分析

写于 2026-11-16。原则：只迁「与渐进阅读闭环直接相关、且能落在当前本地优先架构上」的功能，
不为了像 SuperMemo 而像 SuperMemo。

## 一、结论

最值得迁移的五项，按性价比排序：

| 优先级 | 功能 | 为什么 | 工作量 |
|---|---|---|---|
| P0 | **子集复习**（按分支/筛选复习） | 现在复习队列只有「全库 + 时间窗」，打断不了「整库复习」的压迫感；SM 的 subset learning 是它最核心的日常入口 | S–M |
| P0 | **顽固卡 leech 识别与处置** | 已有 `lapses` 字段但没人用；反复忘的卡会一直挤占队列 | S |
| P0 | **Dismiss / Forget / Remember** | 只有 `open/done/archived`，缺「移出队列」与「重置记忆」两个明确动作 | S |
| P1 | **手动推迟 + 摊开**（postpone / spread） | `runReadingMercy` 已经会自动摊，但用户不能主动说「今天剩下的一半推到这周」 | S–M |
| P1 | **来源/参考字段**（reference） | 只有 `source_kind/source_path`；做卡片回溯和引用列表时信息不够 | M |

次优：拖拽语义（insert after）、优先级快捷操作、子集统计、图片挖空、增量任务。
不建议：增量视频/音频、模板系统、SleepChart、多集合、HTML 组件。

## 二、逐项对照

| SuperMemo 19 | Symbiote 现状 | 结论 |
|---|---|---|
| Contents 树、折叠、Close branch、Go to Last Child | 已有；本轮补了 auto-reveal 与「只展开当前分支」 | 不再迁 |
| Priority queue 0–100%（用「位置」表达，position 1 = 0% 最高） | `topics.priority` 0–100，**数值越大越优先**，无位置 UI、无快捷键 | 迁「快捷操作」；注意语义相反：SM 的 0% ≈ 我们的 100 |
| A-Factor 按文章长度/处理量自动给 | 有字段，默认 1.8，靠手工或推进时乘 | 迁「自动估算」 |
| Read Point / Extract / Cloze / Split topic | 已有 | 不再迁 |
| **Subset learning**（浏览器/搜索结果 → Learn / Review topics / Review all） | **已迁**：`topic_id` 递归裁剪，文档树右键「复习此分支」，范围条可退出 | 完成 |
| **Leech**（按 lapses+interval 判定，向导：Postpone / Edit / Forget / Dismiss / Delete） | 卡片库「顽固卡」筛选 + 搁置/遗忘/删除入口 | 部分完成 |
| **Dismiss / Forget / Remember** | 「搁置 / 记住 / 遗忘」三个入口；遗忘会删复习事件并重建 RWKV | 完成 |
| **Postpone / Mercy / Spread** | **已迁**：主题 mercy + 复习页「摊到未来」+ 卡片库单卡推迟/取回 | 完成 |
| Auto-postpone / Auto-sort | 无 | 可选，先手动 |
| Reference（作者/来源/日期，卡片上带出处） | **已迁**：`topics.reference` + 复习卡面/卡片库/镜像 frontmatter | 完成 |
| 网页导入、PDF 纯文本、YouTube 文本 | 外部文件夹导入 Markdown + 图片资产 | 部分迁（网页抓取另立项） |
| 增量视频 / 音频 | 无 | 不迁 |
| 图片挖空（graphic deletion） | 正文支持图片，卡片只有纯文本 front/back | 迁（P2，需要卡片媒体） |
| 增量任务（incremental task） | 无 | 可选（P2） |
| Item 模板 | 卡片只有 front/back | 不迁 |
| Plan / 学习时间线 | 有 `daily_reading_budget` | 可选 |
| 子集统计（保持率、稳定性） | 有曲线与 telemetry，无按分支统计 | 迁（P2） |
| 搜索 | FTS5 覆盖 topics/notes/cards，但没有筛选器 | 与子集复习一起做 |
| Contents 拖拽模式（Add as child / Insert after） | **已迁一部分**：拖入节点 + 上/下缘插入同级；`tree_order` 手工排序 | 多选拖拽以后再说 |

## 三、落地方案

### 1. 子集复习（P0）

- API：`GET /api/stream?topic_id=<id>`；快照同样接受 `topic_id`。
- 服务端：递归 CTE 取主题及后代，`buildStreamPayload` 先过滤 `allCards`，排序/召回逻辑不动。
- UI：文档树右键「复习此分支」；复习页顶部显示范围条，一键退出回全库。
- 已完成（2026-11-16），无 schema 变更；`compact_stream` 的计数与首卡都在分支内。

### 2. Leech（P0）

- 判定先用派生值，不写库：`lapses >= 8 && state !== 0`（阈值可配置），避免迁移。
- API：`/api/stream?leeches=1`；卡片库加「顽固卡」筛选与 badge。
- 处置：重写（进卡片编辑）、暂停（`suspended=1`）、遗忘（重置记忆）、删除。
- 工作量 S。

### 3. Dismiss / Forget / Remember（P0）

- `POST /api/cards/:id/forget` → 删除该卡 `review_log`，重置 `reps/lapses/state/stability/difficulty/due_at`，重建 RWKV。
- 卡片库按钮：搁置 / 记住 / 遗忘；遗忘带二次确认。
- 已完成（2026-11-16）。

### 4. 手动推迟 + 摊开（P1，已完成）

- 实际接口是 `POST /api/cards/snooze`，支持 `cardIds`、`topicId`、`all`、`days`、`spread`。
- 复习页用步进器选 1–30 天，再确认「摊到未来」；卡片库单卡可推迟/取回。
- 只改 `cards.snoozed_until`，不重置记忆，也不改 R(t)。

### 5. Reference（P1，已完成）

- schema v7：`topics.reference`（一行文本）；未单加 `source_url`，当前来源统一放这一行。
- 阅读页标题下可就地编辑；复习卡面、卡片库来源列、Markdown 镜像 frontmatter 同步。

### 6. 拖拽语义（P2，已落地基础版）

- schema v8 加 `topics.tree_order REAL`；同父级、同类型（文件夹/文档）第一次移动时统一编号。
- 拖到行上/下缘 = 插到同级前/后；行中段 = 放进节点。
- 右键「上移 / 下移」和 `Alt+↑ / Alt+↓` 提供不依赖拖拽的同一能力。
- 旧库 `tree_order = 0` 时仍按 pinned → priority → created_at → title，不会因迁移突然乱序。
- 尚未做多选拖拽与跨集合复制。

### 7. 图片挖空（P2）

- 需要给 `cards` 加媒体：`image_asset` + `occlusions` JSON；复习时按矩形遮罩渲染，评分后揭示。
- 工作量 L（卡片模型、渲染、编辑器三处都要动）。

## 四、不建议迁移

- **增量视频/音频**：抓取链路脆弱，且当前正文是 Markdown 段落模型，媒体时间轴会另起一套数据模型。
- **模板系统**：当前卡片只有 front/back，模板会引入用不上的抽象。
- **SleepChart / 睡眠时间线**：与阅读闭环无关。
- **多集合 / registry / 概念**：本地单库场景不需要。
- **HTML 组件**：会把设计系统重新打散。

## 五、建议顺序

1. 子集复习 + 搜索筛选（一起做，前者依赖后者）
2. Leech
3. Dismiss / Forget / Remember
4. 手动推迟 + 摊开
5. Reference（已完成）
6. 优先级快捷操作（置顶 / ±10 / 移到队首）
7. 拖拽语义、子集统计、图片挖空

子集复习、推迟/摊开、Reference、优先级快捷键与文档树基础排序均已落地；
下一步优先级最高的外围件是搜索条件范围、分支保持率与多选拖拽。
