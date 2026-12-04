# SuperMemo 18 帮助文档（Yuque 中文版）系统学习与 Symbiote 实现对照

> 来源文档：<https://www.yuque.com/supermemo/wiki/help>（SuperMemo China 汉化版，130 篇核心条目）

---

## 一、全书知识架构总览（130 篇目录脉络）

| 模块 | 核心条目（Yuque Slug） | 核心思想 |
| --- | --- | --- |
| **1. 快速了解** | `supermemo`, `features`, `whats_new_in_supermemo`, `three_decades_from_sm1.0_to_sm18.0` | 间隔重复算法从 SM-2 演进到基于记忆三因素（DSR：难度 D、稳定度 S、可提取性 R）的 SM-17/18，并与渐进学习深度融合。 |
| **2. 渐进学习核心流** | `incremental_learning` (01–16), `priority_queue`, `visual_learning`, `incremental_writing`, `neural_creativity` | 阅读不再是“从头读到尾再遗忘”，而是「导入 → 渐进阅读 → 摘录 Extract → 挖空 Cloze → 长期记忆调度」的持续蒸馏流水线。 |
| **3. 知识树与概念系统** | `building_the_knowledge_tree`, `concepts`, `link_registry`, `neural_review` | 通过知识树、概念组（Concept Group）、默认挂接点（Hook）与 2-hop 扩散激活（Neural Review）避免孤岛记忆。 |
| **4. 过载控制三驾马车** | `priority_queue`, `auto_postpone`, `postpone_advance_and_mercy`, `mercy` | 人类记忆容量远小于求知欲（“数量与保留之战”）。通过 **Priority Queue（优先级队列）**、**Auto-Postpone（保护高优的自动延迟）**、**Advance（提前预习）** 与 **Mercy（平滑支配）** 确保有限时间永远优先服务最重要的知识。 |
| **5. 精准调度与巩固** | `which_interval_do_you_want_to_use`, `final_drill`, `subset_learning` | 提供非破坏性间隔选择（算法最优 / 最小非回归间隔 / 最小递增间隔 / 手动排期），并在复习结束后通过 **Final Drill（巩固演练）** 反复提取当日错题直至过关。 |
| **6. 认知工程与时间系统** | `20rules`, `decalog`, `tasklist`, `plan`, `sleepchart` | 用《处理知识的 20 条规则》消灭低效制卡，用《任务清单（Value / Time）》排序知识产出，用 `Plan` 比例时间块与 `SleepChart` 昼夜节律对齐大脑最佳窗口。 |

---

## 二、本次落地实现的 6 项核心 SuperMemo 18 能力

### 1. 真正的会话级 Final Drill 巩固演练（`final_drill`）
- **Yuque 规范**：正常复习中评分偏低（4 档制下为 `1 重来` / `2 困难`）的卡片自动进入巩固演练队列；在巩固演练模式中，只有评 `3 良好` / `4 轻松` 才出列通关，否则移至队尾继续演练；**不扭曲正常 FSRS/RWKV 长期调度间隔**；支持 **`Cut drills`（清空演练队列）**，并对重复失败 ≥ 2 次的卡片提示对照《20 条规则》重构。
- **Symbiote 实现**：
  - 纯状态机：`shared/supermemo18.ts`（`recordSessionReviewForFinalDrill`, `gradeFinalDrillCard`, `cutFinalDrill`）
  - 交互入口：`记忆工作台 → 记忆流 → 巩固演练 (N)`（正常队列清零时自动给出「进入巩固演练」主按钮，演练模式顶栏提供「清空演练 (Cut drills)」）。

### 2. 「您想选哪个复习间隔？」与非破坏性重排（`which_interval_do_you_want_to_use` / `Ctrl+J`）
- **Yuque 规范**：当学习者希望手工调整某张卡片的下次间隔时，SM-17/18 并列给出算法最优间隔、**最小非回归间隔（`已过天数 + 1d`）**、**最小递增间隔（`上次间隔 + 1d`）** 与手动天数，且**不破坏卡片既有 DSR 稳定度与历史曲线**。
- **Symbiote 实现**：
  - 纯算法：`computeSm18IntervalChoices` (`shared/supermemo18.ts`)
  - 后端接口：`POST /api/cards/:id/schedule` (`server/domains/cardsService.ts` → `scheduleCardInterval`)
  - 交互入口：记忆流卡片底栏 **`选间隔 (J)`**（或快捷键 `J` / `Ctrl+J`）。

### 3. Priority Queue 排位百分位（`#Rank · Top X%`）与保护性 Auto-Postpone（`priority_queue` / `auto_postpone`）
- **Yuque 规范**：优先级队列以 **`Top 0%` 为最高优先级**，在材料过载时，Auto-Postpone 严格保护排名前 `X%` 的核心材料不被延迟，仅将低优溢出材料平滑分散至未来数日。
- **Symbiote 实现**：
  - 纯算法：`rankPriorityQueue`, `priorityFromTopPercent`, `computeProtectedAutoPostpone` (`shared/supermemo18.ts`)
  - 后端接口：`POST /api/reading/auto-queue` 支持 `{ protect_top_percent, daily_budget }`
  - 交互入口：`记忆工作台 → 规划与节律 → 优先级队列（Rank · Top X% 保护与自动延迟）`，支持调节高优保护线（如 `Top 30%`）、实时预览受保护/待延迟篇数，以及单篇一键「提至 Top 5% / 降至缓冲」。

### 4. 《处理知识的 20 条规则》实时制卡质检器（`20rules`）
- **Yuque 规范**：针对最常见的制卡病灶——违背**最小信息原则（规则 #4）**、**填空粒度失控（规则 #5）**、**集合与枚举陷阱（规则 #9/#10）**、**缺少上下文/模糊代词（规则 #16）**、**高频遗忘干扰（规则 #19）**——给出即时可执行重构建议。
- **Symbiote 实现**：
  - 纯规则引擎：`lintCardAgainst20Rules` (`shared/supermemo18.ts`)
  - 交互入口：
    1. `ReviewStage` 揭示答案后，对触发规则警告的卡片给出单行柔和提示并直达「诊疗拆卡」；
    2. `LeechTriageDialog`（顽固卡诊疗）自动诊断原卡违背的具体规则号，并在「重述」时实时打分；
    3. `CardEditDialog`（卡片编辑弹窗）实时显示 0–100 质检分与修正建议。

### 5. SuperMemo `Plan` 比例时间块重平衡计划器（`plan`）
- **Yuque 规范**：将每日学习切分为「固定时间块（Fixed）」与「弹性时间块（Flexible）」，当某项活动提前完成或超时后，剩余弹性时间块按原始权重**自动按比例重平衡**，防止一处延误拖垮全天节奏。
- **Symbiote 实现**：
  - 纯重平衡器：`rebalancePlanSlots` (`shared/supermemo18.ts`)
  - 交互入口：`记忆工作台 → 规划与节律 → 昼夜节律与最佳学习窗口` 下方的 `SUPERMEMO 18 PLAN` 面板，支持预算调整、固定/弹性切换、实时计时与一键完成重平衡（按自然日自动本地持久化）。

### 6. 已有基础能力的有机贯通
- **渐进任务清单（`tasklist`）**：已在 `规划与节律` 中按 `Value / Time` 性价比自动排序。
- **条件子集与智能复习子集（`subset_learning`）**：支持多条件 AND 过滤阅读材料或卡片，并保存为可一键启动复习流的智能子集。
- **SleepChart 昼夜节律**：双过程警觉度模型结合历史复习命中率，自动定位每日最佳学习窗口。
- **无侧边栏直达学习流**：全部 SuperMemo 18 工具均自然融入现有工作台与浮层中，零常驻侧栏割裂感。
