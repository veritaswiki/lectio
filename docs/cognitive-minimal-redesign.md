# Lectio 认知科学极简重构规范（Cognitive-Minimal UI/UX & Settings Redesign）

> **设计宪法基石**：奥卡姆剃刀（*Entia non sunt multiplicanda praeter necessitatem* — 「如无必要，勿增实体」）× 认知科学循证设计（Evidence-Based Cognitive Ergonomics）  
> **适用范围**：Lectio（<https://lectio.wiki>）全局壳层、渐进阅读工作台（Reading Atelier）、主动回忆舞台（Memory Review Stage）与设置中心（Settings Center）  
> **实证基线**：结合本工作树实测基线数据（`feat/lectio-cognitive-minimal-ui`）与 **70 篇经 OpenAlex / PubMed / Europe PMC / arXiv 真实 API 检索核验的同行评审论文、系统综述与元分析（归纳为 44 组循证条目）**。

---

## 1. 第一性原理与奥卡姆剃刀框架（What / Why / How）

### 1.1 What — 我们在重构什么？

Lectio 的本质是一个面向深度知识工作者的**「增量阅读 → 语境习词 → 神经/概率间隔重复（RWKV / FSRS）」认知闭环工作台**。它服务的不是「管理按钮与仪表盘」，而是人类最稀缺的生物资源——**持续注意流（Sustained Attention）与工作记忆带宽（Working Memory Capacity）**。

然而，对当前 `feat/lectio-cognitive-minimal-ui` 基线的实测审计揭示了严重的界面熵增与认知污染：

| 界面表面 | 当前基线实测指标 | 核心认知病灶 |
|---|---|---|
| **精读台（Reading）** | **59 个可见按钮**（1440px）、57 个（1280px）、34 个（390px）；三层堆叠顶部 Chrome 在 1280px 占 **~260px（36% 视口高度）**、390px 占 **~340px（40%+ 高度）**；右侧边栏默认常开占 **348px（24% 宽度）**；默认正文版心 **`92ch`（1004px）**、行高 **`1.84`** | 视觉特征拥挤（Visual Clutter）、15 图标工具墙、顶部/底栏双重挤压文本、超宽行距拉低回扫精度、实验性无效功能（Bionic/RSVP）占据一级视觉通道 |
| **复习台（Memory / Review）** | 揭示答案前即存在 **33 个可见按钮** 与 **4 层堆叠 Chrome**（全局顶栏 + 二级模式栏 + 遥测/分析工具条 + 底部悬浮 Dock）；卡片内并行 5 个操作按钮 | 主动回忆阶段暴露大量次级控件与队列计数，破坏单焦点提取心流；遥测与图谱入口诱发统计焦虑与外在线索干扰 |
| **设置中心（Settings）** | **41 个可见按钮**（1440px）；8 个碎片化分类（含非设置的「板块架构蓝图」）；**4 项排版配置在多处重复出现**；严重「卡片套卡片」嵌套；零检索、零基础/高级分层 | 选择过载（Choice Overload）与专家反转惩罚（Expertise Reversal）；高频排版设置与低频引擎运维参数平权铺开，用户无法按心智模型快速定位 |
| **左侧资料库（Sidebar）** | 非全屏下树列表存在 CSS 容器高度剪裁，**超出视口时无法垂直滚动**；折叠与停靠状态未持久化 | 空间定位中断、基础导航失效 |

### 1.2 Why — 认知科学第一性原理证明

奥卡姆剃刀在人机交互中不是审美洁癖，而是由人脑神经架构决定的硬物理约束：

1. **工作记忆的零和预算（Cognitive Load Theory）**：Sweller 等（2019）与 van Merriënboer & Sweller（2010）指出，所有新信息的加工都必须通过容量和持续时间极度有限的工作记忆。总认知负荷满足：
   $$L_{\text{total}} = L_{\text{intrinsic}} + L_{\text{extraneous}} + L_{\text{germane}} \le C_{\text{WM}}$$
   精读学术文献与进行主动回忆本身就携带高**内在负荷（Intrinsic Load）**；每一个常驻工具按钮、数字徽章、静态药丸和冗余边框都在吞噬本应用于建构图式的**相关负荷（Germane Load）**。Noetel 等（2021）涵盖 **29 项系统综述、1,189 项研究、78,177 名被试**的元-元分析证实：消除诱惑性冗余细节（Coherence / Seductive Details，Sundararajan & Adesope, 2020, $g = -0.33$）与保持空间邻近（Spatial Contiguity，Schroeder & Cenkci, 2018, $g \approx 0.63$）是改善学习表现与降低认知负荷的最稳健手段。Kienitz 等（2023）进一步证明，冗余视觉元素主要通过**注意力分流（Diversion）**损害记忆——即便它没有打断主流程，只要停留在视野中就会分走加工时间。
2. **视觉杂波与特征拥挤（Feature Congestion）**：Rosenholtz、Li 与 Nakano（2007）表明，界面中元素密度、边缘密度与色彩方差越高，周边视觉拥挤（Crowding）和视觉搜索成本越高。当精读台顶部出现 15 个高对比度图标与彩色徽章时，正文标题与首段丧失了图形-背景（Figure-Ground）绝对主导权。
3. **中断的指数级恢复代价（Goal Decay & Problem-State Bottleneck）**：依据 Altmann & Trafton（2002）的目标激活记忆模型、Monk 等（2008）的中断恢复实验与 Borst 等（2015）的问题状态瓶颈模型，阅读或回忆时每发生一次视觉或模式打断，挂起目标的激活度便迅速衰减；Chen 等（2024）的 EEG 研究更证明连续微中断具有**累积性工作记忆破坏效应**，而 Mark 等（2008）发现即便人们加速补偿，中断仍显著推高压力、挫败感与主观负荷。
4. **选择过载与希克-海曼反应时（Hick-Hyman Law & Choice Overload）**：Hick（1952）与 Hyman（1953）证明决策反应时间随可见选项数 $n$ 呈对数增长（$RT = a + b \log_2(n + 1)$）；Chernev、Böckenholt 与 Goodman（2015）对 **99 项观察（$N = 7,202$）**的元分析证实，当选项集复杂、决策困难或用户追求省力时，过多选项直接引发选择过载、后悔与放弃。
5. **算法遥测与元认知污染（JOL Cue Bias & Progressive Transparency）**：Koriat（1997）的线索利用框架指出，学习者的学习判断（JOL）会被显眼的外部线索扭曲；Springer & Whittaker（2019）在 ACM IUI 的实证研究进一步推翻了「全量透明即最优」的直觉——用户在真实使用后发现，持续暴露算法内部状态反而分散注意力并破坏其工作启发式，**先简洁、后按需渐进披露（Progressive Disclosure）**显著优于前置全量指标。

### 1.3 How — 「先全部隐藏」的三阶工程方法论

遵循「如无必要，勿增实体」，Lectio 的重构坚持三条硬性工程法则：

1. **一阶法则 · 默认隐藏（Hide-First Architecture）**：进入精读台或复习台时，除**内容画布本身、一条 2px 发丝级进度线、以及 1 个极静默主锚点**外，其余所有工具条、边栏、文档标签、遥测条、图谱按钮与浮动 Dock **默认全部隐藏或退隐**。
2. **二阶法则 · 零阻力渐进揭示（Frictionless Progressive Reveal + 无障碍兜底）**：
   - **桌面端**：利用 Fitts 定律的「无限屏幕边缘」效应（Farris et al., 2001，边缘目标获取提速最高达 ~393 ms），通过 **0px 左/右/顶边缘悬停热区**、**专注时淡出（Focus-Fade）**、**命令面板（`⌘K`）** 与 **按需抽屉/浮层** 在 140–190 ms 内平滑揭示（仅动画 `transform`/`opacity`）。
   - **触控与键盘无障碍一等公民**：绝不制造「仅悬停可达的陷阱（Hover-Only Trap）」。依据 Hinckley 等（2016）对电容触控屏原生缺乏悬停态的硬件分析与 WCAG 2.1/2.2 SC 1.4.13，所有悬停热区均以 `@media (hover: hover) and (pointer: fine)` 隔离；触控设备与键盘焦点提供显式低干扰触发锚点（≥44×44px 触控靶）、边缘轻扫/点按显隐与全量快捷键直达。
3. **三阶法则 · 证据驱动的默认值与分层设置（Evidence-Backed Defaults & Expertise Reversal IA）**：
   - 基于眼动阅读实证校准默认排版（`68ch` 版心、`18px` 正文、`1.72` 行高、石纸浅墨 / 深海观星台 90/10 中性对比）；
   - 依据 Tetzlaff 等（2025）专家反转效应元分析（新手高脚手架增益 $d = 0.505$，专家反受其害 $d = -0.428$），将设置中心重塑为**「4 大心智模型基础分组 + 顶部即时检索 + 原生折叠高级选项」**，新手不被专家参数淹没，老手一秒检索直达。

---

## 2. 四大领域循证文献矩阵（Verified Literature Matrix）

> **数据库检索与许可声明（Mandatory Source & License Attribution）**：本矩阵全部 **70 篇论文（44 组条目）**均于本次研究中通过官方科学文献技能 CLI 实时检索并核验元数据与摘要，数据来源于 **OpenAlex**（条款：<https://help.openalex.org/>）、**Europe PMC**（条款：<https://europepmc.org/>）、**NCBI PubMed**（条款：<https://pubmed.ncbi.nlm.nih.gov/disclaimer/> 与 <https://www.ncbi.nlm.nih.gov/home/about/policies/>）及 **arXiv**（条款：<https://info.arxiv.org/help/api/index.html>）。在进一步复用或分发单篇论文全文时，请务必核查各出版商/文章对应许可协议。所有引用的 DOI、PMID、PMCID、arXiv ID 与量化效应值均严格对应检索返回的真实记录，零编造。

### 领域一：认知负荷理论（CLT）、视觉杂波、注意力分散与一致性原则

| # | 作者与年份 | 论文标题 | 期刊 / 会议 | 已核验标识与直链 | 关键实证发现 |
|---|---|---|---|---|---|
| 1 | Sweller, J., van Merriënboer, J. J. G., & Paas, F. (2019) | Cognitive Architecture and Instructional Design: 20 Years Later | *Educational Psychology Review* | DOI: [10.1007/s10648-019-09465-5](https://doi.org/10.1007/s10648-019-09465-5) (OpenAlex `W2913144876`, 4,160 cites) | 系统总结 20 年认知负荷理论：所有新信息必须经过容量与时长高度受限的工作记忆加工后方能存入无限长时记忆；降低外在负荷是释放图式建构带宽的前提。 |
| 2 | van Merriënboer, J. J. G., & Sweller, J. (2010) | Cognitive load theory in health professional education: design principles and strategies | *Medical Education* | PMID: [20078759](https://pubmed.ncbi.nlm.nih.gov/20078759/) · DOI: [10.1111/j.1365-2923.2009.03498.x](https://doi.org/10.1111/j.1365-2923.2009.03498.x) | 提出 15 项设计策略：通过整合信息源、消除冗余降低外在负荷；强调专家反转效应意味着新手与老手需要差异化交互脚手架。 |
| 3 | Mayer, R. E., & Moreno, R. (2003) | Nine Ways to Reduce Cognitive Load in Multimedia Learning | *Educational Psychologist* | DOI: [10.1207/s15326985ep3801_6](https://doi.org/10.1207/s15326985ep3801_6) (OpenAlex `W2126153334`, 5,987 cites) | 基于双通道、有限容量与主动加工假设，系统归纳 5 类认知过载场景及 9 种减负方案（含去除无关材料、信号提示、空间对齐、分段呈现）。 |
| 4 | Noetel, M., Griffith, S., Delaney, O., Harris, N. R., Sanders, T., & Parker, P. D. (2021) | Multimedia Design for Learning: An Overview of Reviews With Meta-Meta-Analysis | *Review of Educational Research* | DOI: [10.3102/00346543211052329](https://doi.org/10.3102/00346543211052329) (OpenAlex) | 涵盖 **29 项系统综述、1,189 项研究、78,177 名被试**的元-元分析：证实 11 项原则显著提升学习、5 项显著优化认知负荷，其中**空间/时间邻近、信号提示与去除诱惑性细节（一致性）**效应最稳健。 |
| 5 | Schroeder, N. L., & Cenkci, A. T. (2018) | Spatial Contiguity and Spatial Split-Attention Effects in Multimedia Learning Environments: a Meta-Analysis | *Educational Psychology Review*, 30(3), 679–701 | DOI: [10.1007/s10648-018-9435-9](https://doi.org/10.1007/s10648-018-9435-9) (OpenAlex `W2794691683`) | 空间邻近与注意力分散效应元分析：将关联文本与视觉/注释紧密整合呈现相较于分离呈现具有显著中大型正向效应（Hedges' $g \approx 0.63, p < 0.001$）。 |
| 6 | Sundararajan, N., & Adesope, O. O. (2020) | Keep it Coherent: A Meta-Analysis of the Seductive Details Effect | *Educational Psychology Review*, 32, 707–734 | DOI: [10.1007/s10648-020-09522-4](https://doi.org/10.1007/s10648-020-09522-4) (OpenAlex `W3007403454`) | 诱惑性细节元分析：加入有趣但与当前学习目标无关的信息/装饰性元素会显著损害学习成效（Hedges' $g = -0.33$），直接支撑界面「一致性/去装饰」原则。 |
| 7 | Kienitz, A., Krebs, M.-C., & Eitel, A. (2023) | Seductive details hamper learning even when they do not disrupt | *Instructional Science* | DOI: [10.1007/s11251-023-09632-w](https://doi.org/10.1007/s11251-023-09632-w) (OpenAlex `W4382182553`) | $N = 247$ 实验表明，无关细节损害回忆的核心机制是**注意力分流（Diversion）**而非整合中断——只要呈现于视线中就会挤占有效加工时间，因此必须从源头隐藏或降噪。 |
| 8 | Castro-Alonso, J. C., de Koning, B. B., Fiorella, L., & Paas, F. (2021) | Five Strategies for Optimizing Instructional Materials: Instructor- and Learner-Managed Cognitive Load | *Educational Psychology Review* | PMID: [33716467](https://pubmed.ncbi.nlm.nih.gov/33716467/) · DOI: [10.1007/s10648-021-09606-9](https://doi.org/10.1007/s10648-021-09606-9) | 对比系统预设减负与学习者自管理减负：受专家反转效应调节，**新手在系统默认简化环境下更佳，高阶用户则受益于按需自主控制**。 |
| 9 | Tetzlaff, L., Simonsmeier, B. A., Peters, T., & Brod, G. (2025) | A cornerstone of adaptivity – A meta-analysis of the expertise reversal effect | *Learning and Instruction* | DOI: [10.1016/j.learninstruc.2025.102142](https://doi.org/10.1016/j.learninstruc.2025.102142) (OpenAlex `W4409534651`) | 纳入 **60 项实验研究、176 个效应量、$N = 5,924$**：低先验知识用户受益于高引导（$d = 0.505$），而高先验知识用户在高引导下表现反而下降（$d = -0.428$），证明界面必须支持新手简洁默认值与专家快捷直达的分层适配。 |
| 10 | Rosenholtz, R., Li, Y., & Nakano, L. (2007) | Measuring visual clutter | *Journal of Vision*, 7(2):17 | PMID: [18217832](https://pubmed.ncbi.nlm.nih.gov/18217832/) · DOI: [10.1167/7.2.17](https://doi.org/10.1167/7.2.17) (OpenAlex `W1986533012`) | 提出 Feature Congestion（特征拥挤度）与 Subband Entropy（子带熵）量化视觉杂波，并实验证明**色彩方差（Color Variability）会显著加剧视觉杂波并拖慢视觉搜索**，直接为 90/10 中性单强调色提供视觉感知依据。 |
| 11 | Klepsch, M., Schmitz, F., & Seufert, T. (2017) | Development and Validation of Two Instruments Measuring Intrinsic, Extraneous, and Germane Cognitive Load | *Frontiers in Psychology* | PMID: [29201011](https://pubmed.ncbi.nlm.nih.gov/29201011/) · PMCID: [PMC5696680](https://europepmc.org/article/PMC/PMC5696680) · DOI: [10.3389/fpsyg.2017.01997](https://doi.org/10.3389/fpsyg.2017.01997) | 验证内在/外在/相关三类认知负荷的可分离测量工具，确认界面交互摩擦产生的外在负荷可直接被学习者感知并独立削弱学习效率。 |

### 领域二：阅读心理学、眼动排版学、显示极性与中断恢复代价

| # | 作者与年份 | 论文标题 | 期刊 / 会议 | 已核验标识与直链 | 关键实证发现 |
|---|---|---|---|---|---|
| 12 | Rayner, K. (1998) | Eye movements in reading and information processing: 20 years of research | *Psychological Bulletin*, 124(3), 372–422 | PMID: [9849112](https://pubmed.ncbi.nlm.nih.gov/9849112/) · DOI: [10.1037/0033-2909.124.3.372](https://doi.org/10.1037/0033-2909.124.3.372) (OpenAlex `W2013112874`, 9,930 cites) | 眼动阅读奠基综述：界定阅读时的注视时长、眼跳幅度、知觉广度（Perceptual Span）与跨眼跳信息整合机制，证明物理排版直接作用于实时语言加工。 |
| 13 | Rayner, K., Schotter, E. R., Masson, M. E. J., Potter, M. C., & Treiman, R. (2016) | So Much to Read, So Little Time: How Do We Read, and Can Speed Reading Help? | *Psychological Science in the Public Interest* | PMID: [26769745](https://pubmed.ncbi.nlm.nih.gov/26769745/) · DOI: [10.1177/1529100615623267](https://doi.org/10.1177/1529100615623267) | 综述速读与 RSVP 技术：速度与理解存在不可消除的权衡，商业速读/RSVP 剥夺副中央凹预览与自然回视，无法在不损失深层理解的前提下倍增阅读速度；真正提速依靠词汇量与语言熟练度。 |
| 14 | Inhoff, A. W., Kim, A., & Radach, R. (2019) | Regressions during Reading | *Vision*, 3(3):35 | PMID: [31735836](https://pubmed.ncbi.nlm.nih.gov/31735836/) · DOI: [10.3390/vision3030035](https://doi.org/10.3390/vision3030035) | 区分两类阅读回视（Regressions）：大回视用于重新加工前文以修正语义表征、提升理解；小回视用于纠正眼动定位误差并依赖空间位置记忆——解释为何破坏文本空间稳定性的模式（RSVP/布局跳变）损害精读理解。 |
| 15 | Dyson, M. C., & Haselgrove, M. (2001) & Dyson, M. C. (2004) | The influence of reading speed and line length on the effectiveness of reading from screen / How physical text layout affects reading from screen | *IJHCS* (2001) / *Behaviour & Information Technology* (2004) | DOI: [10.1006/ijhc.2001.0458](https://doi.org/10.1006/ijhc.2001.0458) · DOI: [10.1080/01449290410001715714](https://doi.org/10.1080/01449290410001715714) | 系统整合屏幕排版变量（行长、分栏、窗口与行距），确认**每行字符数（CPL）是影响屏幕阅读效能的关键自变量**，并揭示阅读速度、理解与滚动模式的权衡。 |
| 16 | Duchnicky, R. L., & Kolers, P. A. (1983) | Readability of Text Scrolled on Visual Display Terminals as a Function of Window Size | *Human Factors* | DOI: [10.1177/001872088302500605](https://doi.org/10.1177/001872088302500605) (OpenAlex, 269 cites) | 屏幕滚动阅读基准实验：80 CPL 文本阅读速度较过窄的 40 CPL 快 **30%**，说明过窄版心（`<45ch`）会因高频换行显著拖慢阅读流。 |
| 17 | Schneps, M. H., Thomson, J., Sonnert, G., Pomplun, M., Chen, C., & Heffner-Wong, A. (2013) | Shorter Lines Facilitate Reading in Those Who Struggle | *PLoS ONE* | DOI: [10.1371/journal.pone.0071161](https://doi.org/10.1371/journal.pone.0071161) (OpenAlex, 139 cites) | 眼动实验发现适度收窄过宽行长可减少左侧拥挤，使阅读困难群体阅读速度提升 **27%**、注视次数减少 **11%**、回视眼跳减少**超过一倍（>50%）**且无理解损失，揭示行宽呈倒 U 型最优区间。 |
| 18 | Rello, L., Pielot, M., & Marcos, M.-C. (2016) | Make It Big! The Effect of Font Size and Line Spacing on Online Readability | *ACM CHI 2016* | DOI: [10.1145/2858036.2858204](https://doi.org/10.1145/2858036.2858204) (OpenAlex, 150 cites) | $N = 104$ Wikipedia 眼动实验（10–26 pt 字号，0.8–1.8 行距）：**18 pt 及以上**显著缩短平均注视时长并显著提高理解题正确率；而**两个极端行距（0.8 过密与 1.8 过疏）均损害可读性**。 |
| 19 | Chan, A. H. S., & Lee, P. S. K. (2005) | Effect of display factors on Chinese reading times, comprehension scores and preferences | *Behaviour & Information Technology* | DOI: [10.1080/0144929042000267073](https://doi.org/10.1080/0144929042000267073) (OpenAlex, 114 cites) | $N = 72$ 母语中文读者屏幕实验：明体/宋体（衬线）、**较大字号（14pt vs 10pt）**、**宽裕行距（倍距 vs 单距）**与**正极性（浅底深字）**均带来更快中文阅读速度与更高偏好，且字号显著影响理解得分。 |
| 20 | Ling, J., & van Schaik, P. (2006 / 2007) | The influence of font type and line length on visual search... / The influence of line spacing and text alignment on visual search of web pages | *IJHCS* (2006) / *Displays* (2007) | DOI: [10.1016/j.ijhcs.2005.08.015](https://doi.org/10.1016/j.ijhcs.2005.08.015) · DOI: [10.1016/j.displa.2007.04.003](https://doi.org/10.1016/j.displa.2007.04.003) | 网页信息检索与视觉搜索系列实验，验证字形、行长、行距与对齐方式共同决定屏幕扫描效率与主观可读性偏好。 |
| 21 | Piepenbrock, C., Mayr, S., Mund, I., & Buchner, A. (2013) & Piepenbrock, C., Mayr, S., & Buchner, A. (2014) | Positive display polarity is advantageous for both younger and older adults / Positive Display Polarity Is Particularly Advantageous for Small Character Sizes | *Ergonomics* (2013) / *Human Factors* (2014) | PMID: [23654206](https://pubmed.ncbi.nlm.nih.gov/23654206/) · DOI: [10.1080/00140139.2013.790485](https://doi.org/10.1080/00140139.2013.790485) · PMID: [25141597](https://pubmed.ncbi.nlm.nih.gov/25141597/) · DOI: [10.1177/0018720813515509](https://doi.org/10.1177/0018720813515509) | 证明**正极性（浅底深字）**对年轻与年长读者均具备更高的视敏度与校对准确率，且**随着字号减小，正极性优势呈线性放大**——因此暗色主题必须杜绝微小字号并提供柔白抗晕光对比。 |
| 22 | Snell, J. (2024) & Beelders, T. (2025) | No, Bionic Reading does not work / Guiding the Gaze: How Bionic Reading Influences Eye Movements | *Acta Psychologica* (2024) / *Journal of Eye Movement Research* (2025) | PMID: [38723450](https://pubmed.ncbi.nlm.nih.gov/38723450/) · DOI: [10.1016/j.actpsy.2024.104304](https://doi.org/10.1016/j.actpsy.2024.104304) · DOI: [10.3390/jemr18050049](https://doi.org/10.3390/jemr18050049) | Snell（2024）100 段对照测试与 Beelders（2025）眼动实验一致证实：**仿生阅读（Bionic Reading）既不加快阅读速度，也不减少注视次数或促进低频生词加工**，不应占据核心阅读顶栏。 |
| 23 | Altmann, E. M., & Trafton, J. G. (2002) & Altmann, E. M., Trafton, J. G., & Hambrick, D. Z. (2017) | Memory for goals: an activation-based model / Effects of interruption length on procedural errors | *Cognitive Science* (2002) / *JEP: Applied* (2017) | DOI: [10.1207/s15516709cog2601_2](https://doi.org/10.1207/s15516709cog2601_2) · PMID: [28150961](https://pubmed.ncbi.nlm.nih.gov/28150961/) · DOI: [10.1037/xap0000117](https://doi.org/10.1037/xap0000117) | 建立目标激活与线索启动模型，并实证揭示中断时长直接增加「丢失当前位置（Sequence Errors）」的概率，凸显持续阅读断点与零跳转上下文保持的价值。 |
| 24 | Monk, C. A., Trafton, J. G., & Boehm-Davis, D. A. (2008) | The effect of interruption duration and demand on resuming suspended goals | *Journal of Experimental Psychology: Applied* | PMID: [19102614](https://pubmed.ncbi.nlm.nih.gov/19102614/) · DOI: [10.1037/a0014402](https://doi.org/10.1037/a0014402) | 三项交错任务实验证明：中断持续时间越长、认知要求越高，恢复被挂起主任务的滞后（Resumption Lag）越显著，验证激活衰减机制。 |
| 25 | Mark, G., Gudith, D., & Klocke, U. (2008); Borst, J. P., Taatgen, N. A., & van Rijn, H. (2015); Chen, Y., et al. (2024) | The cost of interrupted work: more speed and stress / What Makes Interruptions Disruptive? / The Effect of Task Interruption on Working Memory Performance | *ACM CHI* (2008, 2015) / *Human Factors* (2024) | DOI: [10.1145/1357054.1357072](https://doi.org/10.1145/1357054.1357072) · DOI: [10.1145/2702123.2702156](https://doi.org/10.1145/2702123.2702156) · PMID: [36451347](https://pubmed.ncbi.nlm.nih.gov/36451347/) · DOI: [10.1177/00187208221139017](https://doi.org/10.1177/00187208221139017) | 中断显著推高压力、挫败感与脑电负荷（P3/Alpha 升高）且存在累积破坏；Borst 等提出界面必须在**低问题状态时刻才介入**，并在切换时**替用户保存问题状态**。 |

### 领域三：记忆科学、间隔重复、元认知与复习界面体验

| # | 作者与年份 | 论文标题 | 期刊 / 会议 | 已核验标识与直链 | 关键实证发现 |
|---|---|---|---|---|---|
| 26 | Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006); Cepeda et al. (2008, 2009) | Distributed practice in verbal recall tasks / Spacing Effects in Learning: A Temporal Ridgeline / Optimizing Distributed Practice | *Psychological Bulletin* (2006) / *Psychological Science* (2008) / *Experimental Psychology* (2009) | PMID: [16719566](https://pubmed.ncbi.nlm.nih.gov/16719566/) · DOI: [10.1037/0033-2909.132.3.354](https://doi.org/10.1037/0033-2909.132.3.354) · PMID: [19076480](https://pubmed.ncbi.nlm.nih.gov/19076480/) · DOI: [10.1111/j.1467-9280.2008.02209.x](https://doi.org/10.1111/j.1467-9280.2008.02209.x) · DOI: [10.1027/1618-3169.56.4.236](https://doi.org/10.1027/1618-3169.56.4.236) | 涵盖 **184 篇文献、317 项实验、839 次评估**（2006）与 $N > 1,350$ 一年期实验（2008）：最优复习间隔随目标保持期非单调上升（1 周保持期约 20–40%，1 年保持期约 5–10%），最优间隔可使最终回忆提升最高达 **150%**（2009）。 |
| 27 | Roediger, H. L., & Karpicke, J. D. (2006) & Roediger, H. L., & Butler, A. C. (2011) | Test-Enhanced Learning: Taking Memory Tests Improves Long-Term Retention / The critical role of retrieval practice in long-term retention | *Psychological Science* (2006) / *Trends in Cognitive Sciences* (2011) | PMID: [16507066](https://pubmed.ncbi.nlm.nih.gov/16507066/) · DOI: [10.1111/j.1467-9280.2006.01693.x](https://doi.org/10.1111/j.1467-9280.2006.01693.x) · PMID: [20951630](https://pubmed.ncbi.nlm.nih.gov/20951630/) · DOI: [10.1016/j.tics.2010.09.003](https://doi.org/10.1016/j.tics.2010.09.003) | 确立测试效应（Testing Effect）：延迟测试中主动提取显著优于重复阅读（即便重读给人更高的虚假信心），而提供及时反馈可进一步放大提取收益。 |
| 28 | Rowland, C. A. (2014) | The effect of testing versus restudy on retention: A meta-analytic review of the testing effect | *Psychological Bulletin* | PMID: [25150680](https://pubmed.ncbi.nlm.nih.gov/25150680/) · DOI: [10.1037/a0037559](https://doi.org/10.1037/a0037559) | 元分析证实**需要费力提取的回忆测试（Recall）比再认（Recognition）产生更强长时记忆增益**，支持 Lectio 坚持纯主动回忆与可选默写核对（Type-Check）的设计。 |
| 29 | Adesope, O. O., Trevisan, D. A., & Sundararajan, N. (2017); Yang, C., et al. (2021); Ruitenburg, S. K., et al. (2026) | Rethinking the Use of Tests / Testing (quizzing) boosts classroom learning / Effectiveness and Boundary Conditions of Retrieval, Distributed, and Interleaved Practice | *Review of Educational Research* (2017) / *Psychological Bulletin* (2021) / *Educational Psychology Review* (2026) | DOI: [10.3102/0034654316689306](https://doi.org/10.3102/0034654316689306) · PMID: [33683913](https://pubmed.ncbi.nlm.nih.gov/33683913/) · DOI: [10.1037/bul0000309](https://doi.org/10.1037/bul0000309) · DOI: [10.1007/s10648-026-10225-5](https://doi.org/10.1007/s10648-026-10225-5) | Yang 等整合 **222 项独立研究、48,478 名学生**证实真实情境测试效应达中等显著（$g = 0.499$）；Ruitenburg 等（2026，53 项研究、$N = 7,303$）证实提取（$g = 0.37$）、间隔（$g = 0.20$）与穿插（$g = 0.40$）仅在真正激发对应认知加工时稳健生效。 |
| 30 | Bjork, R. A., & Bjork, E. L. (2020) & Bjork, R. A., & Kroll, J. F. (2015) | Desirable difficulties in theory and practice / Desirable Difficulties in Vocabulary Learning | *JARMAC* (2020) / *American Journal of Psychology* (2015) | DOI: [10.1016/j.jarmac.2020.09.003](https://doi.org/10.1016/j.jarmac.2020.09.003) · DOI: [10.5406/amerjpsyc.128.2.0241](https://doi.org/10.5406/amerjpsyc.128.2.0241) | 区分**必要困难（Desirable Difficulties，如间隔、主动提取、词汇语境生成）**与**无益交互摩擦（Undesirable Difficulties，如界面杂乱、查找按钮）**——极简 UI 旨在清除后者、保护前者。 |
| 31 | Brunmair, M., & Richter, T. (2019) | Similarity matters: A meta-analysis of interleaved learning and its moderators | *Psychological Bulletin* | PMID: [31556629](https://pubmed.ncbi.nlm.nih.gov/31556629/) · DOI: [10.1037/bul0000209](https://doi.org/10.1037/bul0000209) | **59 项研究、238 个效应量**：穿插学习总体正向（$g = 0.42$，视觉/概念分类高达 $g = 0.67$，数学 $g = 0.34$），但**对孤立词汇材料反呈负效应（$g = -0.39$，组块更优）**，提示 Lectio 应将主题/卡片混排作为按需策略而非强制全局默认。 |
| 32 | Koriat, A. (1997) | Monitoring one's own knowledge during study: A cue-utilization approach to judgments of learning | *Journal of Experimental Psychology: General* | DOI: [10.1037/0096-3445.126.4.349](https://doi.org/10.1037/0096-3445.126.4.349) (OpenAlex `W2019760471`, 1,627 cites) | 提出 JOL 的三类线索（内在、外在、记忆提取体验）：随着练习，精准的元认知校准依赖**纯粹的提取流畅度线索**；在揭示前暴露算法外在线索（`S`/`D`/`R(t)`）会直接污染自评。 |
| 33 | Ye, J., Su, J., & Cao, Y. (2022); Choffin et al. (2019); Zaidi et al. (2020) | A Stochastic Shortest Path Algorithm for Optimizing Spaced Repetition Scheduling / DAS3H / Adaptive Forgetting Curves | *ACM SIGKDD* (2022) / *arXiv* (`1905.06873`, `2004.11327`) | DOI: [10.1145/3534678.3539081](https://doi.org/10.1145/3534678.3539081) · [arXiv:1905.06873](https://arxiv.org/abs/1905.06873) · [arXiv:2004.11327](https://arxiv.org/abs/2004.11327) | Ye 等基于 **2.2 亿条真实记忆日志**建立 FSRS/SSP-MMC 算法并降低 12.6% 复习成本；Choffin（2019）与 Zaidi（2020）展示多技能与神经语言遗忘曲线——算法负责后台精密调度，前台只需向用户暴露单一「目标保留率 $R^*$」与简洁评分。 |
| 34 | Sailer, M., & Homner, L. (2020); Hanus, M. D., & Fox, J. (2015); Rodrigues, L., et al. (2022) | The Gamification of Learning: a Meta-analysis / Assessing the effects of gamification in the classroom / Gamification suffers from the novelty effect | *Educational Psychology Review* (2020) / *Computers & Education* (2015) / *IJETHE* (2022) | DOI: [10.1007/s10648-019-09498-w](https://doi.org/10.1007/s10648-019-09498-w) · DOI: [10.1016/j.compedu.2014.08.019](https://doi.org/10.1016/j.compedu.2014.08.019) · DOI: [10.1186/s41239-021-00314-6](https://doi.org/10.1186/s41239-021-00314-6) | 高严谨度子样本中游戏化的动机与行为效应不稳定（Sailer & Homner, 2020），外在徽章/连击长期受新奇衰减困扰（Rodrigues et al., 2022）甚至削弱内在动机（Hanus & Fox, 2015）——直接论证复习台应拒绝游戏化噪点与炫目连击统计。 |
| 35 | Chernev, A., Böckenholt, U., & Goodman, J. K. (2015) | Choice overload: A conceptual review and meta-analysis | *Journal of Consumer Psychology* | DOI: [10.1016/j.jcps.2014.08.002](https://doi.org/10.1016/j.jcps.2014.08.002) (OpenAlex `W2087356051`, 1,171 cites) | **99 项观察（$N = 7,202$）**元分析：当选项集复杂、决策难度高、偏好不确定且目标为省力时，大选项集显著引发选择过载、后悔与决策推迟——解释为何极简 2 档/4 档评分与折叠高级设置优于平铺按钮墙。 |

### 领域四：增量阅读、L2 语境词汇习得与 HCI 交互定律

| # | 作者与年份 | 论文标题 | 期刊 / 会议 | 已核验标识与直链 | 关键实证发现 |
|---|---|---|---|---|---|
| 36 | Abraham, L. B. (2008) | Computer-mediated glosses in second language reading comprehension and vocabulary learning: A meta-analysis | *Computer Assisted Language Learning* | DOI: [10.1080/09588220802090246](https://doi.org/10.1080/09588220802090246) (OpenAlex `W2153093261`, 371 cites) | 11 项计算机辅助注释（Gloss）元分析：对 L2 阅读理解具中等正向效应，对伴随词汇习得具**大型正向效应**。 |
| 37 | Yanagisawa, A., Webb, S., & Uchihara, T. (2020) | How Do Different Forms of Glossing Contribute to L2 Vocabulary Learning from Reading? A Meta-Regression Analysis | *Studies in Second Language Acquisition* | DOI: [10.1017/s0272263119000688](https://doi.org/10.1017/s0272263119000688) (OpenAlex `W2999945694`) | **42 项研究、359 个效应量、$N = 3,802$**：有注释阅读较无注释将即时习词率从 **26.6% 提至 45.3%**、延迟保持率从 **19.8% 提至 33.4%**；且**文内硬插注与分离词汇表效果最差**，L1 交互式注释与主动参与型注释最优。 |
| 38 | He, S., Shaari, A. H., & Shi, N. L. (2026); Hulstijn et al. (1996); Hulme & Rodd (2021) | The effects of glosses on English L2 incidental vocabulary learning / Incidental Vocabulary Learning by Advanced FL Students / Learning new word meanings from story reading | *Frontiers in Language Sciences* (2026) / *MLJ* (1996) / *PeerJ* (2021) | DOI: [10.3389/flang.2026.1815571](https://doi.org/10.3389/flang.2026.1815571) · DOI: [10.1111/j.1540-4781.1996.tb01614.x](https://doi.org/10.1111/j.1540-4781.1996.tb01614.x) · PMCID: [PMC8362668](https://europepmc.org/article/PMC/PMC8362668) · DOI: [10.7717/peerj.11693](https://doi.org/10.7717/peerj.11693) | He 等（2026，26 项研究）证实交互式按需注释效应大于静态位置/多模态堆砌；Hulstijn 等（1996）证明复现与就地查词协同强化词形-语义联结；Hulme & Rodd（2021）证实阅读后衔接即时提取可巩固新词义。 |
| 39 | DeStefano, D., & LeFevre, J.-A. (2007) & Madrid, R. I., van Oostendorp, H., & Puerta Melguizo, M. C. (2009) | Cognitive load in hypertext reading: A review / The effects of the number of links and navigation support on cognitive load and learning with hypertext | *Computers in Human Behavior* (2007, 2009) | DOI: [10.1016/j.chb.2005.08.012](https://doi.org/10.1016/j.chb.2005.08.012) · DOI: [10.1016/j.chb.2008.06.005](https://doi.org/10.1016/j.chb.2008.06.005) | 超文本中密集链接与分支决策迫使读者不断做出「点击还是继续读」的元决策，显著推高外在认知负荷；因此 Lectio 正文中的生词与双链必须保持极低视觉噪点，默认不强行中断线性阅读流。 |
| 40 | Hick, W. E. (1952) & Hyman, R. (1953) | On the Rate of Gain of Information / Stimulus information as a determinant of reaction time | *QJEP* (1952) / *JEP* (1953) | DOI: [10.1080/17470215208416600](https://doi.org/10.1080/17470215208416600) · PMID: [13052851](https://pubmed.ncbi.nlm.nih.gov/13052851/) · DOI: [10.1037/h0056940](https://doi.org/10.1037/h0056940) | 确立希克-海曼定律：单次视觉-动作选择反应时与可见选项熵呈线性关系（信息传输率约 5 bits/s），削减每层一级可见按钮是降低日常操作摩擦的数学必然。 |
| 41 | Fitts, P. M. (1954); MacKenzie, I. S. (1992); Farris, J. S., Jones, K. S., & Anders, B. A. (2001) | The information capacity of the human motor system / Fitts' Law as a Research and Design Tool / Acquisition Speed with Targets on the Edge of the Screen | *JEP* (1954) / *HCI* (1992) / *Proc. HFES* (2001) | DOI: [10.1037/h0055392](https://doi.org/10.1037/h0055392) · DOI: [10.1207/s15327051hci0701_3](https://doi.org/10.1207/s15327051hci0701_3) · DOI: [10.1177/154193120104501511](https://doi.org/10.1177/154193120104501511) | Farris 等（2001）实证检验 Tognazzini 屏幕边缘假说：**紧贴 0px 屏幕边缘的交互热区恒定快于距边缘哪怕 1px 的目标，最大速度优势达 ~393 ms**，直接奠定边缘悬停唤出抽屉/顶栏的工效学基础。 |
| 42 | Putkonen, A., Jiang, Y., Zeng, J., Tammilehto, O., Jokinen, J., & Oulasvirta, A. (2025) | Understanding visual search in graphical user interfaces | *International Journal of Human-Computer Studies* | DOI: [10.1016/j.ijhcs.2025.103483](https://doi.org/10.1016/j.ijhcs.2025.103483) (OpenAlex `W4408080032`) | 基于 **900 个真实 GUI、$N = 84$、10,282 次试验**的眼动研究：GUI 视觉搜索遵循 **Guess-Scan-Confirm** 模式，前几次注视高频锚定于**左上角**——支持将全局导航与可折叠左侧栏入口稳定置于左上角。 |
| 43 | Carroll, J. M., & Carrithers, C. (1984); Findlater, L., Moffatt, K., McGrenere, J., & Dawson, J. Q. (2009); Springer, A., & Whittaker, S. (2019) | Training wheels in a user interface / Ephemeral adaptation / Progressive disclosure: empirically motivated approaches to designing effective transparency | *CACM* (1984) / *ACM CHI* (2009) / *ACM IUI* (2019, `arXiv:1811.02164`) | DOI: [10.1145/358198.358218](https://doi.org/10.1145/358198.358218) · DOI: [10.1145/1518701.1518956](https://doi.org/10.1145/1518701.1518956) · DOI: [10.1145/3301275.3302322](https://doi.org/10.1145/3301275.3302322) · [arXiv:1811.02164](https://arxiv.org/abs/1811.02164) | 渐进披露三支柱：屏蔽高风险/高级状态可消除约 **25%** 新手错误恢复耗时（Carroll, 1984）；短时渐现（Ephemeral Adaptation）缩短搜索同时保持空间稳定性（Findlater, 2009）；先简化反馈再按需披露算法细节优于全量透明（Springer & Whittaker, 2019）。 |
| 44 | Cai, T., Niklaus, A. G., Kraley, M., Kerr, B., & Bylinskii, Z. (2023) & Hinckley, K., et al. (2016) | THERIF: A Pipeline for Generating Themes for Readability / Pre-Touch Sensing for Mobile Interaction | *arXiv* (`2303.04221`) / *ACM CHI* (2016) | DOI: [10.48550/arxiv.2303.04221](https://doi.org/10.48550/arxiv.2303.04221) · DOI: [10.1145/2858036.2858095](https://doi.org/10.1145/2858036.2858095) | Cai 等（2023）表明将字体/字号/行距打包为少量**预设阅读主题**可显著降低手动调参的交互摩擦；Hinckley 等（2016）揭示常规触控屏物理上缺乏原生 Hover 感知，要求一切悬停揭示 UI 必须具备对等的触控与键盘兜底。 |

---

## 3. 十大可落地认知极简设计原则（1-to-1 映射 Lectio 重构）

以下 **10 条原则**严格对应 Lectio 的四大重构支柱，每一条均给出「科学依据 → 当前病灶 → Lectio 具体落地规格」。

### 支柱一：先全部隐藏架构（Hide-First Architecture）

#### 原则 1 · 默认纯画布与外在负荷清零（Zero-Chrome Default Canvas）
- **科学依据**：Sweller et al. (2019)、Sundararajan & Adesope (2020, $g = -0.33$)、Kienitz et al. (2023)、Rosenholtz et al. (2007)。
- **当前病灶**：精读台默认打开 `ReadingMargin`（348px 宽）、`AppTopbar` 含多文档标签与撤销/垃圾箱/PWA 按钮、`TopicLineageBar` 在 H1 上方堆叠操作按钮和子卡片芯片、底部 `FloatingLearningDock` 遮挡正文。
- **Lectio 落地规格**：
  - **精读台默认可见元素仅限 4 项**：① 正文标题 `h1.doc-title` 与干净正文 `BlockCanvas`；② 顶部 `2px` 发丝级滚动进度线 `.progress-track`；③ 左上角极低噪点侧栏/品牌锚点；④ 悬停或静止时渐隐的极简页眉元信息与单主 CTA。
  - **默认关闭非必要侧板**：`useLayoutConfig.ts` 中 `marginOpen` 默认值从 `!narrow` 改为 **`false`**；`showDocTabs` 默认值从 `true` 改为 **`false`**；左侧知识树侧栏默认折叠（`sidebarOpen: false, sidebarPinned: false`，支持一键固定停靠与拖拽调宽并持久化至 `STORAGE_KEYS.layout`）。
  - **根治单列左侧栏滚动缺陷**：修复 `src/styles/app.css` 中 `.library-panel`、`.tree-wrap`、`.tree-list` / `.queue-list` / `.concept-list` 的 `flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain;`，确保非全屏窗口下左侧单列导航永远可平滑滚到底部，零剪裁。

#### 原则 2 · 0px 屏幕边缘 Fitts 热区与专注淡出（Infinite-Edge Hotzones & Focus-Fade）
- **科学依据**：Fitts (1954)、MacKenzie (1992)、Farris et al. (2001，边缘目标提速高达 ~393 ms)、Findlater et al. (2009，渐进显现保持空间一致性)、Putkonen et al. (2025，左上角首注视锚点)。
- **当前病灶**：功能按钮永远裸露在内容区上下左右，抢夺眼动注视；收起边栏后唤出入口孤立漂浮，甚至在 390px 移动端与按钮重叠。
- **Lectio 落地规格**：
  - **左边缘 `0px` 热区（宽 `12px`）**：桌面端鼠标贴左边缘（或点击左上角静默触发图标 / `⌘\`）平滑滑出单列可滚动知识树侧栏；若用户主动「钉住（Pin）」则转为常规分栏不遮挡正文。
  - **右边缘 `0px` 热区（宽 `12px`）**：精读台右侧 `ReadingMargin` 默认隐藏；鼠标轻触右边缘或按 `⌘.` 展开（支持右侧/底部/悬浮停靠）；未展开时边缘仅保留 `opacity: 0.14 → 1` 的发丝把手（保留 `button[aria-label="展开研读边栏"]` 测试契约）。
  - **顶边缘与专注淡出（Focus-Fade）**：正文向下滚动超过 `80px` 或进入块级编辑时，精读页眉次级控件与 `FloatingLearningDock` 自动衰减（桌面端鼠标移近顶部/底部边缘 `0px` 热区即 `160ms` `cubic-bezier(0.22, 1, 0.36, 1)` 仅经 `transform`/`opacity` 柔和复现；严禁触发布局重排）。
  - **去重全局入口**：删除 `AppTopbar` 里的冗余 `Undo`/`Redo`/`Trash` 常驻条与 `PWAInstallButton`（`Undo/Redo` 交由 `⌘Z/⇧⌘Z` + `sonner` Toast 即时撤销动作；`Trash` 迁入左侧栏底栏 + `⌘K` + 设置；`PWAInstallButton` 仅保留在设置 → 数据与同步）；消除 `AppTopbar` 与 `FloatingLearningDock` 重复的 `⌘K` 搜索触发器。

#### 原则 3 · 无悬停陷阱原则——触控屏与键盘无障碍一等兜底（Touch & Keyboard Parity）
- **科学依据**：Hinckley et al. (2016，电容触控屏原生无 Hover 态)、WCAG 2.1/2.2 SC 1.4.13（Content on Hover or Focus）、`DESIGN.md` 移动端 11 项细节。
- **当前病灶**：纯靠 CSS `:hover` 隐藏关键功能会导致 iPad/手机触控用户与纯键盘用户陷入「功能不可达」或移动端粘滞 hover。
- **Lectio 落地规格**：
  - **严格媒体查询隔离**：所有边缘悬停热区与 Focus-Fade 隐匿逻辑必须包裹在 `@media (hover: hover) and (pointer: fine)` 中。
  - **触控设备兜底（`@media (hover: none), (pointer: coarse)`）**：禁用悬停隐藏；在精读/复习页顶栏提供极简 3 键常驻微栏（`资料库` + `⋯ 更多` + `研读栏`），按钮点击热区 `>= 44×44px`，配合 `touch-action: manipulation` 与 `100dvh`；底部 Dock 在移动端自动紧贴安全区（`env(safe-area-inset-bottom)`）或随向下滚动自然退让，确保**绝不遮挡正文或设置中心控件**（根治基线 390px 遮挡 `正文版心宽度` Stepper 问题）。
  - **键盘与焦点兜底**：所有自动淡出的控件在 `:focus-within` 或 `:focus-visible` 时立即恢复 `opacity: 1; pointer-events: auto;`；全站任何隐藏功能均同时绑定 `⌘K` 命令面板与无冲突快捷键（`⌘\`、`⌘.`、`Z`、`F`、`G R/M/L/S`、`Esc`）。

#### 原则 4 · 按循证效力分级裁撤阅读工具墙（Evidence-Tiered Tool Demotion）
- **科学依据**：Snell (2024)、Beelders (2025)、Rayner et al. (2016)、Inhoff et al. (2019)、Hick (1952)、Hyman (1953)。
- **当前病灶**：`ReadingAtelier.tsx` `.doc-header-tools` 一字排开 **15 个图标按钮**，且将**已被实证否定的仿生阅读（Bionic）**、**破坏回视理解的 RSVP**、低频的文本模糊盲听、词性彩色下划线、图像遮挡等全部与核心「推进本轮」并列。
- **Lectio 落地规格**：
  - **一级显露（仅 3 项，位于静默页眉右侧）**：① **唯一主 CTA**「推进本轮」；② **统一阅读工具/参数弹出菜单**（保留 `button[aria-label="文档参数与更多操作"]` 及 `.doc-info-pop` 契约）；③ 研读栏开关（`⌘.`）。
  - **二级收纳（移入「阅读辅助 / 更多」弹出层与 `⌘K`）**：生词高亮开关（`L`）、定位下一生词（`Tab`）、语音朗读与语速、段落聚光（`F`）、专注模式（`Z`）、文内查找（`⌘F`）、图像遮挡制卡；将**实验性辅助模式**（Bionic 仿生阅读、RSVP 速读、文本盲听模糊、语境完形填空、词性彩色下划线）归入弹出层底部「实验性辅助」折叠组——当某模式开启时，仅在页眉呈现一个可点击关闭的极简文字状态提示，默认零占用。
  - **精简 `TopicLineageBar` 与 `SelectionBar`**：将 `TopicLineageBar` 中的 `参数 / 分支统计 / 消化清空 / 移出队列` 全部迁入文档 `⋯` 菜单与 `⌘K`，子主题/子卡片芯片改为单行可展开计数（如 `3 子主题 · 5 卡 ▸`）；将选中划词栏 `SelectionBar` 从 8 按钮压缩为主 4 项（`摘录`、`挖空`、`问答卡`、`查词/笔记`）+ `⋯` 溢出（`摘录并进入`、`批注`、`拆分`）。

---

### 支柱二：眼动排版、色彩极性与空间节律（Typography, Polarity & Spatial Rhythm）

#### 原则 5 · 中英双语黄金版心与行距节律（Bilingual Eye-Movement Typography）
- **科学依据**：Duchnicky & Kolers (1983，80 CPL 比 40 CPL 快 30%)、Dyson & Haselgrove (2001)、Dyson (2004)、Schneps et al. (2013，适度收窄行长提速 27%、回视减半)、Rello et al. (2016，18pt+ 提升理解，0.8 与 1.8 极端行距损可读性)、Chan & Lee (2005，中文需宋体/明体 + 较大字号 + 宽裕行距)、Cai et al. (2023，THERIF 预设主题降低调参负担)。
- **当前病灶**：`PROSE_MEASURE_DEFAULT = 92ch`（实测 `1004px` 过宽，远超双语精读眼动舒适区，造成长距离换行回扫误差），`--read-leading: 1.84` 略超出 Rello 等（2016）拉丁文可读性上限 `1.8`。
- **Lectio 落地规格**：
  - **默认版心宽度**：从 `92ch` 校准为 **`68ch`**（约 `680–740px`，英文约 64–72 CPL、中文约 34–38 字/行，精确落于倒 U 型眼动甜点区；仍保留 `44–180ch` 调节范围与画布边缘拖拽）。
  - **默认字号与行高**：正文字号保持 **`18px`**（契合 Rello et al. 2016 理解拐点与双语视距），正文行高从 `1.84` 校准为 **`1.72`**（兼顾英文不破 `1.8` 疏松阈值与中文方块字行间呼吸感）；段间距 `1.15em`。
  - **3 套循证阅读预设（Reading Themes）**：在设置与阅读工具面板中提供一键预设——**「精读标准（68ch · 18px · 1.72）」**、**「学术紧凑（62ch · 17px · 1.65）」**、**「宽幅舒朗（78ch · 19px · 1.78）」**，消除多滑块联动调参的试错摩擦（Cai et al., 2023）。
  - **去噪 H1 容器**：移除阅读台 `h1.doc-title` 外围的底色边框盒，回归书页级无框排版与 `text-wrap: balance`。

#### 原则 6 · 石纸浅墨与深海观星台 90/10 极性校准（Stone-Paper Light & Deep-Sea Dark 90/10 Polarity）
- **科学依据**：Piepenbrock et al. (2013, 2014，正极性跨年龄段具视敏度优势且在小字号下线性放大)、Chan & Lee (2005)、Rosenholtz et al. (2007，色彩方差推高视觉杂波)、`DESIGN.md` 90/10 中性色宪法。
- **当前病灶**：`src/styles/tokens.css` 现为冷硬 Zinc 灰（`#FAFAFA`/`#09090B`），尚未落实用户偏好的温润**石纸浅墨（Stone-Paper Ink Light）**与**深海观星台暗色（Deep-Sea Observatory Dark）**；`PlannerStudio.tsx` 仍存在硬编码十六进制颜色与全大写英文字标。
- **Lectio 落地规格**：
  - **石纸浅墨（默认日间高清晰主题）**：画布底 `#FAF8F5`、表面 `#F2EFE9`、书页 `#FFFDF9`、一级墨色 `#1A1917`（对比度 >15:1）、二级 `#57534E`、三级 `#78716C`（满足 WCAG AA `>= 4.5:1`）、发丝边框 `rgba(26, 25, 23, 0.08)`，搭配**唯一克制主强调色**（松青/石绿 `#0F766E` 或 `#059669`）。
  - **深海观星台暗色（低照度护眼主题）**：深海基底 `#0B111A`、层级表面 `#101826`、浮层书页 `#152030`、柔白一级文字 `#E8EEF5`（避免 `#FFFFFF` 在 `#000000` 上的散光光晕）、二级 `#94A3B8`、三级 `#64748B`（调优对比度 `>= 4.5:1`）、发丝边框 `rgba(226, 238, 255, 0.09)`、全局暗色字距微调 `letter-spacing: 0.01em`；严格贯彻 Piepenbrock et al. (2014) 结论——**暗色模式严禁在主内容与关键标签上使用 `<13px` 微型字号**。
  - **严格零装饰纪律**：90% 界面为石纸/深海中性灰，消除静态元数据胶囊（Zero-Pill Metadata，改用 `·` 分隔 + `tabular-nums`）、消除一切硬编码 SVG 色值与全大写眉标、消除卡片套卡片（改用留白与 `1px` 发丝分割线）。

#### 原则 7 · 空间邻近与零跳变原地读写习词（Spatial Contiguity & Zero-Jump In-Place Workflow）
- **科学依据**：Schroeder & Cenkci (2018, $g \approx 0.63$)、Noetel et al. (2021)、Yanagisawa et al. (2020，42 项研究证实交互式邻近释义显著优于文内硬插与分离词汇表)、DeStefano & LeFevre (2007，超文本链接密度增加外在负荷)、Altmann & Trafton (2002)、Borst et al. (2015)。
- **当前病灶**：部分交互会强制拉开右侧边栏或打断当前阅读位置；`VocabPopover` 内部存在嵌套框线。
- **Lectio 落地规格**：
  - **严守单 DOM 零跳变编辑**：完全保留 `BlockCanvas` / `BlockRow` 单节点 `contenteditable` 原地编辑契约（切换编辑时高度变化 `<= 4px`），不跳模态框、不切预览/源码模式，保持工作记忆中的段落空间坐标。
  - **克制且邻近的 L2 语境释义**：生词在正文中仅采用极柔和低饱和下划线（不喧宾夺主，防止 DeStefano & LeFevre 2007 揭示的超文本视觉噪点），点击后在词旁**原地弹出极简 `VocabPopover`**（去除内部卡片套卡片边框，改用 `1px` 分割线），优先呈现精准 L1 释义与语境例句（契合 Yanagisawa et al. 2020 的 L1 交互注释优势），一键加入 SRS 实现阅读→即时提取闭环（Hulme & Rodd, 2021）。

---

### 支柱三：零干扰主动回忆舞台（Distraction-Free Review Stage）

#### 原则 8 · 揭示前元认知零污染圣殿（Unbiased Pre-Recall Sanctuary）
- **科学依据**：Roediger & Karpicke (2006)、Rowland (2014)、Yang et al. (2021, $g = 0.499$)、Koriat (1997，外在线索污染 JOL)、Springer & Whittaker (2019，前置算法透明干扰工作启发式)、Sailer & Homner (2020) & Hanus & Fox (2015，游戏化/统计噪音弊端)。
- **当前病灶**：`ReviewStage.tsx` 揭示答案前上方堆叠了全局顶栏 + `记忆工作台` 二级头 + `.mem-toolbar`（含 `待清 15 跌破 1 · 新卡 4 · 0ms`、`高级`、`观测台 | 知识图谱 | 曲线` 三连按钮）+ 底部悬浮 Dock，共 33 个可见按钮；专注屏左下角还常驻 `mini-card-data-float` 暴露 `S / R / D`。
- **Lectio 落地规格**：
  - **揭示前极净舞台（≤ 5 个可见交互点）**：居中呈现记忆卡本体 + 顶部一条 `2px` 静音双轨进度发丝线（`.mem-progress-hairline`）+ 卡片上方仅 1 行极淡上下文来源面包屑 + 卡片底部**唯一实心主按钮「揭示答案 `Space`」**（`默写核对 T`、`跳过 S`、`选间隔 J`、`撤销 ⌘Z` 降为极克制幽灵文字/次级行或悬停显现）。
  - **绝对零遥测前置**：揭示前严禁展示 `S`（稳定度）、`D`（难度）、`R(t)`（回忆率）、引擎延迟 `ms`、遗忘次数警示或连击数（同时守护 `browser-smoke-v2.mjs` 对 `.mem-card-badges` 无偏测验的硬断言！）；移除全屏专注复习模式左下角默认常驻的 `mini-card-data-float`，改为按需展开。
  - **洞察分析三合一退隐**：将 `.mem-toolbar` 的「观测台 | 知识图谱 | 曲线」三连按钮合并为**单一静音「洞察」图标触发器**，置于顶部边缘悬停显形微栏内；`ReviewInsightDrawer` 默认关闭，打开后在抽屉内部自由切换三个深度分析视图。

#### 原则 9 · 极简评分流与反选择过载调度（Minimal Rating & Anti-Choice-Overload Flow）
- **科学依据**：Hick (1952)、Hyman (1953)、Chernev et al. (2015, $N = 7,202$)、Cepeda et al. (2006, 2008, 2009)、Bjork & Bjork (2020)、Ye et al. (2022)、Brunmair & Richter (2019)。
- **当前病灶**：复习卡片头尾堆叠过多低频管理按钮（元素参数、移动节点、选间隔、1天/2天巩固等），且 `CardLibraryPanel` 每行有 10 个平铺按钮；评分模式与混合流设置藏在复习台内部 `高级` 弹窗而不在统一设置中心。
- **Lectio 落地规格**：
  - **0ms 瞬时极简评分**：答案揭示后，仅突出呈现当前选定的 **极简二档（不知道 `1` / 知道 `Enter`）** 或 **经典四档（`1` 重来 / `2` 困难 / `3` 良好 / `4` 轻松）** 评分网格，按钮点击与键盘响应严格 **0ms 无阻塞动画**（遵守 `DESIGN.md` 高频零动画铁律）。
  - **低频卡片治理退隐**：卡片右上角的编辑、参数、移动图标降为卡片悬停显现或收敛至单一 `⋯` 菜单；`CardLibraryPanel` 每行仅保留主按钮 `复习`（悬停显 `编辑`），其余 8 项全部迁入行末 `⋯` 菜单。
  - **科学混排策略默认化**：依据 Brunmair & Richter（2019）发现穿插学习对概念类有益（$g = 0.42–0.67$）但对孤立词表可能产生干扰（$g = -0.39$），复习流默认保持纯净卡片序列（`cards`），将「渐进阅读与卡片混排（`mixed`）」及混排比例清晰归口至「设置 → 记忆与调度 → 高级选项」与复习台 `⋯` 菜单。

---

### 支柱四：渐进披露的设置中心信息架构（Progressive Disclosure Settings IA）

#### 原则 10 · 心智模型分组、即时搜索与专家反转两层披露（Mental-Model Settings IA & Progressive Disclosure）
- **科学依据**：Tetzlaff et al. (2025，专家反转元分析：新手高支持 $d = 0.505$，专家反降 $d = -0.428$)、Carroll & Carrithers (1984，Training Wheels 屏蔽高级区减少 ~25% 误操作恢复时间)、Chernev et al. (2015)、Springer & Whittaker (2019)、Hick-Hyman 定律。
- **当前病灶**：设置中心有 8 个割裂分类、4 项配置在「外观」与「布局」间重复出现、3 项核心学习配置缺失（只存在于阅读/复习局部菜单）、`FontSettingsSection` 出现三层卡片套卡片与错误文案（「点击右上角上传」但按钮在左）、无搜索过滤、零高级选项折叠。
- **Lectio 落地规格**：
  - **收敛为 4 个核心心智模型分组（+ 条件显示多用户组）**：
    1. **外观与排版（`appearance`）**：视觉主题、字形与纸面比例（彻底去重原 `layout` 中重复的版心、密度、圆角、滚动条）。
    2. **阅读与习词（`reading`）**：阅读交互策略、生词透视、语音朗读、每日阅读预算，以及折叠的词性标色、研读栏停靠预设与默认收纳点。
    3. **记忆与调度（`engine`）**：目标记忆保留率 $R^*$、复习评分模式（二档/四档）、调度引擎选择，以及折叠的混合学习流、RWKV 大库 FP16/活跃窗口参数、引擎运行时体检与重建操作。
    4. **数据与同步（`data`）**：Vault 双向同步、一键开放格式导出、内置教科书导入、垃圾箱/撤销恢复与 PWA 安装，以及折叠的多源导入、外部目录、语义双链、因果事件日志同步与危险重置区。
    5. **账号与安全（`account`，多用户启用时）** & **管理员控制台（`admin`，Owner 角色时）**。
    - *裁撤冗余分类*：移除伪设置 Tab「板块架构蓝图（`modules`）」，将其中的教科书导入统一归入「数据与同步」，保留底部静默「快捷键清单 `⌘/`」按钮（同时在路由/状态层对历史 `layout`/`modules` Tab 值做平滑重定向以保证向后兼容）。
  - **顶部即时检索过滤（Instant Filter）**：在设置导航顶部内置单一干净搜索框，支持按中文/英文/缩写（如 `版心`、`行高`、`FSRS`、`RWKV`、`FP16`、`词性`、`二档`、`导出`、`重置`）跨分组实时匹配，命中折叠高级项时自动展开并高亮对应行，消除跨页寻找的希克-海曼摩擦。
  - **去套娃单层行列表 + 原生 `<details>` / 受控折叠「高级选项」**：彻底铲除「卡片套卡片」；每个分组内采用「**基础设置（默认直出，每组 ≤ 5 项，循证默认值开箱即用）** → `1px` 分割线 → **高级选项（默认折叠，一键展开）**」双层结构；`FontSettingsSection` 合并为清爽的字体选择器 + 单层无嵌套实时双语纸面预览（保留 `.sys-preview-paper` 契约），自定义字体上传区仅在选择「自定义字体」或展开高级区时呈现。

---

## 4. Lectio 1-to-1 重构蓝图与量化验收基线

### 4.1 重构前后量化认知负荷预算（Before vs. After Targets）

| 验收维度 | 重构前实测基线（来源 `#5` / `#6`） | 重构后目标约束 | 对应认知科学原则 |
|---|---|---|---|
| **精读台可见按钮数（1440px）** | `59` 个 | **`≤ 8` 个**（非悬停静止态） | P1 / P2 / P4（Hick-Hyman + CLT） |
| **精读台顶部 Chrome 占高（1280px）** | `~260px`（36% 视口） | **`≤ 56px`**（≤ 8% 视口，滚动时进一步淡出） | P1 / P2（视觉杂波清零） |
| **精读台默认右侧研读栏** | 默认常开（`348px` / 24% 宽） | **默认关闭（`marginOpen: false`）**，0px 右边缘 / `⌘.` 唤出 | P1 / P2（空间聚焦） |
| **精读台默认正文版心 & 行高** | `92ch`（`1004px`） / `1.84` | **`68ch`**（`60–72ch` 甜点）/ **`1.72`** / **`18px`** | P5（眼动回扫 + 双语可读性） |
| **复习台揭示前可见按钮数** | `33` 个（4 层 Chrome） | **`≤ 5` 个**（1 层极净舞台） | P8（零干扰提取） |
| **复习台揭示前遥测暴露** | `待清/跌破/新卡/0ms` + 专注屏 `S/R/D` 浮窗 | **`0` 项算法遥测**（仅在揭示后或按需洞察抽屉可见） | P8（Koriat JOL + Springer 2019） |
| **设置中心分类数 & 搜索** | 8 个 Tab、4 项重复、无搜索、零折叠 | **4 个核心分组**（+ 条件 Auth/Admin）、0 重复、**有即时搜索**、**全部专家参数折叠** | P10（专家反转 + 反选择过载） |
| **移动端（390px）遮挡与溢出** | 底栏遮挡正文与设置 Stepper；顶栏占 40%+ | **`0` 元素遮挡、`0` 水平溢出、`≥ 44px` 触控靶、`0` 悬停陷阱** | P3（触控与无障碍对等） |

### 4.2 先全部隐藏元素分层矩阵（含触控 & 键盘兜底）

| 界面区域 | 默认可见（A · 极静默锚点） | 隐藏 → 边缘/悬停/抽屉揭示（B） | 移入 `⌘K` / `⋯` 菜单（C） | 迁入统一设置（D） | 触控屏 & 键盘无障碍兜底 |
|---|---|---|---|---|---|
| **全局壳层** | 单一极简顶缘/左上角 `资料库` 锚点、`+ 入库`（静默态）、`⌘K` 单一触发 | 单列可滚动左侧栏（左 0px 边缘悬停或钉住）、多文档标签（默认关）、底部 `FloatingLearningDock`（精读滚动自动淡出，底缘悬停显形） | `撤销`/`重做`（Toast + `⌘Z`）、`垃圾箱`（侧栏底栏 + `⌘K`）、主题速切（侧栏底栏 + `⌘K`） | `PWAInstallButton`、多文档标签默认开关、侧栏停靠偏好 | 触控端取消悬停隐藏，左上固定 44px 菜单键；键盘 `⌘\` 侧栏、`⌘K` 命令、`G R/M/L/S` 切板块 |
| **精读工作台** | `h1.doc-title`、纯净 `BlockCanvas` 正文、`2px` 进度发丝线、页眉唯一主 CTA `推进本轮` | 顶部轻元信息（`·` 分隔）、阅读工具/参数弹出层（`文档参数与更多操作`）、右侧 `ReadingMargin`（右 0px 边缘 / `⌘.`）、子主题/子卡折叠计数、划词 `SelectionBar`（主 4 + `⋯`）、点词 `VocabPopover` | Bionic、RSVP、盲听模糊、词性下划线、语境完形、TTS 朗读/语速、文内查找 `⌘F`、图像遮挡、分支统计、参数 `⌃⇧P`、拆分、导出 `.md`、历史、`消化清空`、`移出队列` | 默认字体/字号/行高/版心、点击交互策略、生词高亮默认开关、默认语速、词性标色筛选、每日阅读预算、过载顺延 | 触控端保留精简 3 键顶微栏（资料库 / `⋯` / 研读栏）；键盘 `J/K` 漫游、`E` 原地编辑、`L` 生词、`F` 聚光、`Z` 专注 |
| **记忆复习台** | 居中记忆卡本体、`2px` 双轨发丝进度线、极淡来源面包屑、揭示前唯一主按钮 `揭示答案 Space`、揭示后 `2档/4档` 评分网格 | 顶缘悬停微栏（时间视界、历史 `←/→`、朗读、单一「洞察」抽屉触发器、全屏切换）、卡片悬停编辑/`⋯` 菜单、`ReviewInsightDrawer`（内含观测台/图谱/曲线）、`默写 T / 跳过 S / 选间隔 J` 次级轻入口 | 1天/2天巩固、重置履历、队列编排与积压摊平、提前预习、元素参数、移动卡片、顽固卡诊疗（仅超阈值揭示后出现） | 目标保留率 $R^*$、默认评分模式（`binary`/`classic`）、学习流构成与混排比例、调度引擎切换、RWKV Scale 参数 | 触控端卡片右上常驻极简 `⋯` 与顶部单键「洞察」；键盘 `Space` 揭示、`1–4`/`Enter` 评分、`T`/`S`/`J`/`R`/`⌘Z` 全覆盖 |

### 4.3 设置中心心智模型信息架构映射（Basic vs. Folded Advanced）

| 设置分组 | 检索关键词例 | 基础选项（默认可见 · ≤5 项） | 高级选项（默认原生折叠 · 搜索命中自动展开） | 持久化层 |
|---|---|---|---|---|
| **1. 外观与排版** (`appearance`) | `主题 浅色 暗色 字体 字号 行高 版心 宽度 密度 缩放 圆角 滚动条 标签` | ① 色彩主题（跟随系统 / 石纸浅色 / 深海暗色）<br>② 阅读字体族 + 单层双语实时预览（`.sys-preview-paper`）<br>③ 排版快捷预设（精读标准 `68ch` / 学术紧凑 / 宽幅舒朗）<br>④ 字号（`18px`）・行高（`1.72`）・版心（`68ch`）Stepper<br>⑤ 界面密度（紧凑 / 舒适 / 舒朗） | • 自定义字体库上传管理（仅选 `custom` 时自动展开）<br>• 界面整体缩放（`ui_font_scale`）<br>• 圆角轮廓（瑞士锐角 / 柔和书页）<br>• 隐形滚动条开关（`subtleScrollbars`）<br>• 顶部多文档标签开关（`showDocTabs`，默认关） | SQLite (`read_font_*`, `ui_font_scale`) + localStorage (`theme`, `layout`) |
| **2. 阅读与习词** (`reading`) | `阅读 编辑 交互 生词 高亮 词性 POS 朗读 语速 预算 顺延 边栏 停靠 预设 收纳` | ① 纸面点击交互策略（智能融合 / 编辑优先）<br>② 默认生词高亮透视开关（`showUnseenVocab`）<br>③ 默认语音朗读语速（`1.0× / 1.25× / 1.5×`）<br>④ 每日阅读文章预算（`daily_reading_budget`） | • 英文词性彩色下划线开关与 7 类词性筛选（原缺失项补齐）<br>• 实时滚动进度百分比显示（默认关）<br>• 阅读过载顺延（Mercy）一键执行<br>• 默认收纳点（Active Hook）<br>• 工作区边栏停靠预设、尺寸与研读栏标签排序（合并原 `layout`） | SQLite (`daily_reading_budget`, `active_hook_topic_id`) + localStorage (`readingPrefs`, `layout`) |
| **3. 记忆与调度** (`engine`) | `记忆 保留率 R* 评分 二档 四档 RWKV FSRS 引擎 混排 FP16 窗口 体检 检查点 重建` | ① 目标记忆保留率 $R^*$（`90%`，Stepper `75%–95%`）<br>② 复习评分界面模式（极简二档 / 四档精细，原缺失项补齐）<br>③ 调度引擎选择（`.sys-mode-grid`：RWKV V1 5k / V1 100 / V5o / FSRS-6，去卡片套卡片） | • 统一学习流构成与混排比例（纯卡片 / 混排 / 纯阅读；原缺失项补齐）<br>• RWKV 大库推理优化（`state_precision` FP16/FP32、`active_window_limit`）<br>• 引擎运行时体检、路径诊断、Checkpoint 保存与全量状态重建<br>• 今日认知劳动与知识产出台账 | SQLite (`target_retention`, `scheduler_mode`, `rwkv_*`) + localStorage (`miniGradeMode`, `unifiedStreamMode`) |
| **4. 数据与同步** (`data`) | `Vault 同步 导出 ZIP Anki CSV 教科书 垃圾箱 撤销 PWA 导入 外部目录 双链 因果 重置` | ① Markdown Vault 一键双向同步与 PWA 安装<br>② 开放格式导出（Vault ZIP / Anki TSV / 复习记录 CSV / 整库备份）<br>③ 内置实战教科书与 NYU 原著库导入<br>④ 垃圾箱与安全撤销恢复 | • 多源导入（Anki / Kindle）与分层 Vault 文件浏览器<br>• 外部只读文件夹挂载与隐性语义双链洞察<br>• 多端因果事件日志同步（Causal Event Sync 导出/粘贴归并）<br>• **危险操作区（独立二次折叠）**：重置示例工作区 / 清空空白工作区 | SQLite + Vault FS |
| **5. 账号与安全 / 管理员** (`account` / `admin`) | `账号 邮箱 密码 授权码 令牌 管理员 权限` | （仅多用户模式可见）会员配额、授权码兑换、个人资料与改密 | • 设备同步令牌（Device Token）管理<br>• Owner 专属管理员控制台（去卡片嵌套） | Auth SQLite |

### 4.4 工程门禁与测试契约守护清单（供 Phase 2 实施对齐）

为确保认知极简重构顺利通过全部静态检查、单元测试与浏览器 E2E 门禁（参见 `#6` 审计报告），所有实现必须严守以下契约：

1. **CSS 铁律（`scripts/css-discipline.mjs` + `test/design-craft.test.ts`）**：严格保持 `src/styles/` 下恰好 **3 个 CSS 文件**（`tokens.css`, `app.css`, `reading.css`）；**0 个 `!important`**；总 `font-family:` 声明 **`≤ 4`**（当前已用 3/4）；**0 个 `<input type="range">`**（数值调节一律使用 `Stepper`）；**0 个 raw `vh`**（一律 `dvh`）；交互态（`:hover`/`:active`/`:focus`/`.is-active` 等）**严禁改变 `font-weight`**；完整保留 `tokens.css` 内 `tabular-nums`、`prefers-reduced-motion`、`100dvh`、`text-wrap: balance/pretty`、`touch-action: manipulation`、`font-size: 16px` 与全部 `--z-*` 变量。
2. **架构 DAG 与 IO 单源（`scripts/arch-discipline.mjs`）**：零循环依赖；所有 `localStorage` 读写仅经 `src/lib/storage.ts`；所有 API 请求仅经 `src/api/client.ts`；零未定义 CSS 变量；`package.json` 全部运行时依赖保持被引用。
3. **关键 DOM 与交互契约（`scripts/browser-smoke-v2.mjs` + `npm test`）**：
   - 保留 `.app-shell`、`data-theme`、`button[aria-label="切换主题"]`、`.topbar-drawer-btn`、`.knowledge-drawer`、`.topbar-search-btn`、`.btn-capture`、`button[aria-label="设置中心"]`；
   - 保留 `.prose .blk` 原地零跳变编辑（`<= 4px`）、`button[aria-label="展开研读边栏"]`、`button[aria-label="文档参数与更多操作"]` → `.doc-info-pop`、`.doc-scroll` + `.progress-fill` (`--progress`)；
   - 保留 `.mem-workspace`、`.mem-mode-seg .ui-seg-item`、`.mem-flashcard`、`.mem-reveal-btn`、`.mem-rate-grid`、`.mem-rate-btn.tone-good` 与**揭示前 `.mem-card-badges` 不含 `S/D/R(t)` 断言**；
   - 保留 `.settings-shell`、`.sys-preview-paper`、`.stepper`（`>= 2`）、`.settings-nav-item` 含「记忆调度与引擎」→ `.sys-mode-grid` / `.sys-mode-card`（`>= 4`）且无原始 `snake_case` 字段泄漏；
   - 保留 `WORKSPACE_MODULES.length === 4`（`read/memory/lexicon/system`）与 `SYMBIOTE_SHORTCUT_GROUPS` 快捷键单元测试断言（并同步修复 `browser-smoke-v2.mjs` 中遗留的 `笔记` Dock 过时断言）。

---

## 5. 检索数据来源与完整参考文献直链索引

本文全部循证结论依托以下 **4 个学术数据库 API**（经 `literature-search-openalex`、`literature-search-europepmc`、`pubmed-database`、`literature-search-arxiv` 技能 CLI 检索验证）：

- **OpenAlex** (<https://help.openalex.org/>)
- **Europe PMC** (<https://europepmc.org/>)
- **NCBI PubMed** (<https://pubmed.ncbi.nlm.nih.gov/disclaimer/> · <https://www.ncbi.nlm.nih.gov/home/about/policies/>)
- **arXiv** (<https://info.arxiv.org/help/api/index.html>)

### 已核验论文 URL 完整列表（70 篇）

1. Sweller, van Merriënboer & Paas (2019): <https://doi.org/10.1007/s10648-019-09465-5>
2. van Merriënboer & Sweller (2010): <https://pubmed.ncbi.nlm.nih.gov/20078759/> · <https://doi.org/10.1111/j.1365-2923.2009.03498.x>
3. Mayer & Moreno (2003): <https://doi.org/10.1207/s15326985ep3801_6>
4. Noetel et al. (2021): <https://doi.org/10.3102/00346543211052329>
5. Schroeder & Cenkci (2018): <https://doi.org/10.1007/s10648-018-9435-9>
6. Sundararajan & Adesope (2020): <https://doi.org/10.1007/s10648-020-09522-4>
7. Kienitz, Krebs & Eitel (2023): <https://doi.org/10.1007/s11251-023-09632-w>
8. Castro-Alonso, de Koning, Fiorella & Paas (2021): <https://pubmed.ncbi.nlm.nih.gov/33716467/> · <https://doi.org/10.1007/s10648-021-09606-9>
9. Tetzlaff, Simonsmeier, Peters & Brod (2025): <https://doi.org/10.1016/j.learninstruc.2025.102142>
10. Rosenholtz, Li & Nakano (2007): <https://pubmed.ncbi.nlm.nih.gov/18217832/> · <https://doi.org/10.1167/7.2.17>
11. Klepsch, Schmitz & Seufert (2017): <https://europepmc.org/article/PMC/PMC5696680> · <https://doi.org/10.3389/fpsyg.2017.01997>
12. Rayner (1998): <https://pubmed.ncbi.nlm.nih.gov/9849112/> · <https://doi.org/10.1037/0033-2909.124.3.372>
13. Rayner, Schotter, Masson, Potter & Treiman (2016): <https://pubmed.ncbi.nlm.nih.gov/26769745/> · <https://doi.org/10.1177/1529100615623267>
14. Inhoff, Kim & Radach (2019): <https://pubmed.ncbi.nlm.nih.gov/31735836/> · <https://doi.org/10.3390/vision3030035>
15. Dyson & Haselgrove (2001): <https://doi.org/10.1006/ijhc.2001.0458>
16. Dyson (2004): <https://doi.org/10.1080/01449290410001715714>
17. Duchnicky & Kolers (1983): <https://doi.org/10.1177/001872088302500605>
18. Schneps et al. (2013): <https://doi.org/10.1371/journal.pone.0071161>
19. Rello, Pielot & Marcos (2016): <https://doi.org/10.1145/2858036.2858204>
20. Chan & Lee (2005): <https://doi.org/10.1080/0144929042000267073>
21. Ling & van Schaik (2006): <https://doi.org/10.1016/j.ijhcs.2005.08.015>
22. Ling & van Schaik (2007): <https://doi.org/10.1016/j.displa.2007.04.003>
23. Piepenbrock, Mayr, Mund & Buchner (2013): <https://pubmed.ncbi.nlm.nih.gov/23654206/> · <https://doi.org/10.1080/00140139.2013.790485>
24. Piepenbrock, Mayr & Buchner (2014): <https://pubmed.ncbi.nlm.nih.gov/25141597/> · <https://doi.org/10.1177/0018720813515509>
25. Snell (2024): <https://pubmed.ncbi.nlm.nih.gov/38723450/> · <https://doi.org/10.1016/j.actpsy.2024.104304>
26. Beelders (2025): <https://doi.org/10.3390/jemr18050049>
27. Altmann & Trafton (2002): <https://doi.org/10.1207/s15516709cog2601_2>
28. Altmann, Trafton & Hambrick (2017): <https://pubmed.ncbi.nlm.nih.gov/28150961/> · <https://doi.org/10.1037/xap0000117>
29. Monk, Trafton & Boehm-Davis (2008): <https://pubmed.ncbi.nlm.nih.gov/19102614/> · <https://doi.org/10.1037/a0014402>
30. Mark, Gudith & Klocke (2008): <https://doi.org/10.1145/1357054.1357072>
31. Borst, Taatgen & van Rijn (2015): <https://doi.org/10.1145/2702123.2702156>
32. Chen, Fang, Bao & Guo (2024): <https://pubmed.ncbi.nlm.nih.gov/36451347/> · <https://doi.org/10.1177/00187208221139017>
33. Cepeda et al. (2006): <https://pubmed.ncbi.nlm.nih.gov/16719566/> · <https://doi.org/10.1037/0033-2909.132.3.354>
34. Cepeda et al. (2008): <https://pubmed.ncbi.nlm.nih.gov/19076480/> · <https://doi.org/10.1111/j.1467-9280.2008.02209.x>
35. Cepeda et al. (2009): <https://doi.org/10.1027/1618-3169.56.4.236>
36. Roediger & Karpicke (2006): <https://pubmed.ncbi.nlm.nih.gov/16507066/> · <https://doi.org/10.1111/j.1467-9280.2006.01693.x>
37. Roediger & Butler (2011): <https://pubmed.ncbi.nlm.nih.gov/20951630/> · <https://doi.org/10.1016/j.tics.2010.09.003>
38. Rowland (2014): <https://pubmed.ncbi.nlm.nih.gov/25150680/> · <https://doi.org/10.1037/a0037559>
39. Adesope, Trevisan & Sundararajan (2017): <https://doi.org/10.3102/0034654316689306>
40. Yang, Luo, Vadillo, Yu & Shanks (2021): <https://pubmed.ncbi.nlm.nih.gov/33683913/> · <https://doi.org/10.1037/bul0000309>
41. Ruitenburg et al. (2026): <https://doi.org/10.1007/s10648-026-10225-5>
42. Bjork & Bjork (2020): <https://doi.org/10.1016/j.jarmac.2020.09.003>
43. Bjork & Kroll (2015): <https://doi.org/10.5406/amerjpsyc.128.2.0241>
44. Brunmair & Richter (2019): <https://pubmed.ncbi.nlm.nih.gov/31556629/> · <https://doi.org/10.1037/bul0000209>
45. Koriat (1997): <https://doi.org/10.1037/0096-3445.126.4.349>
46. Ye, Su & Cao (2022): <https://doi.org/10.1145/3534678.3539081>
47. Choffin, Popineau, Bourda & Vie (2019): <https://arxiv.org/abs/1905.06873>
48. Zaidi, Caines, Moore, Buttery & Rice (2020): <https://arxiv.org/abs/2004.11327>
49. Sailer & Homner (2020): <https://doi.org/10.1007/s10648-019-09498-w>
50. Hanus & Fox (2015): <https://doi.org/10.1016/j.compedu.2014.08.019>
51. Rodrigues et al. (2022): <https://doi.org/10.1186/s41239-021-00314-6>
52. Chernev, Böckenholt & Goodman (2015): <https://doi.org/10.1016/j.jcps.2014.08.002>
53. Abraham (2008): <https://doi.org/10.1080/09588220802090246>
54. Yanagisawa, Webb & Uchihara (2020): <https://doi.org/10.1017/s0272263119000688>
55. He, Shaari & Shi (2026): <https://doi.org/10.3389/flang.2026.1815571>
56. Hulstijn, Hollander & Greidanus (1996): <https://doi.org/10.1111/j.1540-4781.1996.tb01614.x>
57. Hulme & Rodd (2021): <https://europepmc.org/article/PMC/PMC8362668> · <https://doi.org/10.7717/peerj.11693>
58. DeStefano & LeFevre (2007): <https://doi.org/10.1016/j.chb.2005.08.012>
59. Madrid, van Oostendorp & Puerta Melguizo (2009): <https://doi.org/10.1016/j.chb.2008.06.005>
60. Hick (1952): <https://doi.org/10.1080/17470215208416600>
61. Hyman (1953): <https://pubmed.ncbi.nlm.nih.gov/13052851/> · <https://doi.org/10.1037/h0056940>
62. Fitts (1954): <https://doi.org/10.1037/h0055392>
63. MacKenzie (1992): <https://doi.org/10.1207/s15327051hci0701_3>
64. Farris, Jones & Anders (2001): <https://doi.org/10.1177/154193120104501511>
65. Putkonen, Jiang, Zeng, Tammilehto, Jokinen & Oulasvirta (2025): <https://doi.org/10.1016/j.ijhcs.2025.103483>
66. Carroll & Carrithers (1984): <https://doi.org/10.1145/358198.358218>
67. Findlater, Moffatt, McGrenere & Dawson (2009): <https://doi.org/10.1145/1518701.1518956>
68. Springer & Whittaker (2019): <https://doi.org/10.1145/3301275.3302322> · <https://arxiv.org/abs/1811.02164>
69. Cai, Niklaus, Kraley, Kerr & Bylinskii (2023): <https://doi.org/10.48550/arxiv.2303.04221>
70. Hinckley, Heo, Pahud, Holz, Benko & Sellen (2016): <https://doi.org/10.1145/2858036.2858095>
