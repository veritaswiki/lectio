# 《Symbiote 认知工程实战教科书》与 NYU 分析哲学精读库

> 本文档与内置试读库（`server/textbook.ts`）完全同步，遵循**终极三问（What / Why / How）**、**第一性原理**与**破除知识诅咒**三大编写原则，并与最新的**无侧栏直达学习流**界面保持一致。

---

## 一、为什么彻底砍掉常驻左侧栏？（认知科学架构说明）

1. **消除外在认知负荷（Extraneous Cognitive Load）**：常驻 6 栏菜单把完整的学习周期（输入 → 提炼 → 提取 → 联结）硬生生割裂成 6 个孤立房间，视线每次扫过侧栏红点和层级目录都在消耗工作记忆。
2. **主次分离**：设置中心不属于学习主心流，不应与「精读 / 复习」平起平坐；Symbiote 将其轻量化收至右上角图标。
3. **无侧栏学流（Direct-to-Learning Flow）**：
   - **默认直达学习画布**：打开即进入当前文档。
   - **底部悬浮学流坞**：融合「精读 · 复习 · 笔记 · 词库 · 影音 · ⌘K」，一触切换，禅意模式（`Z`）下自动隐藏。
   - **左上角资料库抽屉（`⌘\`）**：按需滑出知识树、今日队列、概念组（Concepts）、默认 Hook 与 2-Hop 神经联想推荐；点开文档自动收起（亦可手动钉住）。
   - **阅读辅助有机收敛**：仿生阅读、文本模糊盲听、语境完形填空与 RSVP 快速阅读不再占用独立工具栏按钮，统一收纳于文档右上角「阅读辅助与文档参数」菜单内。

---

## 二、6 节零基础实战课程大纲（What → Why → How）

| 课程 | 核心痛点与生活比喻（What） | 认知第一性原理（Why） | 30 秒当场试做（How） |
| :--- | :--- | :--- | :--- |
| **第 1 课** | 读完就忘：把书切下一小块真懂的精华交给系统排期 | 打破流利度错觉（再认 ≠ 提取） | 划词摘录/制卡 → 观察底部悬浮坞复习数 +1 → `⌘\` 呼出资料库 |
| **第 2 课** | 渐进阅读：像吃自助餐一样同时读多篇难文 | 工作记忆 4±1 组块与交叉学习效应 | 调优先级/A-Factor、开启 `F` 段落聚光 / `Z` 禅意模式、拆分章节 |
| **第 3 课** | 最小信息原则：2 秒能脱口而出的原子卡片 | 消除认知干扰（Interference）与精准提取线索 | `{{c1::挖空}}` 制卡、悬浮坞切「复习」按 `Space / 1–4` 评分与默写 Diff |
| **第 4 课** | 双轨记忆算法：在遗忘悬崖边缘推你一把的节拍器 | DSR 记忆模型、必要难度与 FSRS-6 / RWKV-7 协同 | 调节目标留存率（0.88–0.90）、按概念子集专注复习 |
| **第 5 课** | 外语原著精读：把词典、生词本、精听与速读缝进同一页纸 | 可理解输入（i+1）与多模态语境绑定 | 打开 NYU 原著单击查词、在右上角菜单试开仿生/盲听/完形/RSVP |
| **第 6 课** | 概念组、Hook 与双链：告别数字墓地，织出会生长的地图 | 扩散激活网络（Spreading Activation）与 2-Hop 联想 | `⌘\` 切「概念」查看默认 Hook 与神经联想，切「笔记」读延展心灵笔记 |

---

## 三、内置真实学术语料：《NYU 分析哲学与认知科学 · 英文原著精读库》

系统默认预置以下四篇纽约大学（New York University）分析哲学与认知科学经典原文选段、真实课程作业题（Seminar Prompts）以及 14 个语境锚定学术词汇（`externalism`, `epistemic`, `dispositional`, `parity`, `scaffolding`, `retrievability`, `intractable`, `reductionism`, `phenomenal`, `qualia`, `supervenience`, `inference`, `counterexample`, `consolidation`）：

1. **Andy Clark & David Chalmers (NYU)** — *The Extended Mind* (*Analysis*, 1998) + NYU PHIL-UA 78 分析写作作业题
2. **Thomas Nagel (NYU)** — *What Is It Like to Be a Bat?* (*The Philosophical Review*, 1974) + NYU Response Paper 作业题
3. **David J. Chalmers (NYU)** — *Facing Up to the Problem of Consciousness* (*JCS*, 1995) + NYU 认知科学研讨课作业题
4. **Jim Pryor (NYU)** — *Guidelines on Reading & Reconstructing Analytic Philosophy*（NYU 哲学系三遍精读法与逻辑路标指南）
