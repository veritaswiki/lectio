import type { ReviewRating } from '../shared/types.ts';

/**
 * 《Lectio 认知工程实战教科书》 + 《NYU 分析哲学与认知科学 · 英文原著精读库》
 *
 * 设计原则（面向零基础新人的认知审计标准）：
 * 1. 终极三问结构：每一课严格按「What（一句话生活比喻）→ Why（认知科学第一性原理）→ How（30 秒当场试做）」展开。
 * 2. 破除“知识诅咒”：不默认读者懂 SuperMemo / FSRS / RWKV / Zettelkasten，先讲痛点与直觉，再给机制名称。
 * 3. 与当前极简学流架构 100% 同步：顶部极简导航栏（精读 · 复习 · 词库 · ⌘K，移动端落到底部导航）、左上角按需资料库抽屉（⌘\）、右上角统一阅读辅助菜单。
 * 4. 真实学术语料库：内嵌纽约大学（NYU）分析哲学与认知科学四篇真实经典论文与课程作业提示，开箱即用英文精读、生词标定与语境完形。
 */

export interface TextbookTopicSeed {
  key: string;
  parentKey?: string;
  title: string;
  reference: string;
  is_folder?: boolean;
  is_concept?: boolean;
  is_default_hook?: boolean;
  priority: number;
  a_factor: number;
  interval_days: number;
  read_offset: number;
  tree_order: number;
  body: string;
}

export interface TextbookExtractSeed {
  key: string;
  topicKey: string;
  text: string;
  note_annotation: string | null;
  block_index: number;
}

export interface TextbookCardSeed {
  key: string;
  topicKey: string;
  extractKey?: string;
  kind: 'cloze' | 'qa' | 'concept';
  front: string;
  back: string;
  initialReviews?: Array<{ daysAgo: number; rating: ReviewRating; durationMs: number }>;
}

export interface TextbookNoteSeed {
  title: string;
  topicKey: string;
  tags: string;
  body: string;
}

export interface TextbookVocabSeed {
  lemma: string;
  lang: string;
  status: 'learning' | 'known';
  level: 1 | 2 | 3 | 4 | 5;
  meaning: string;
  note: string;
  sentence: string;
  topicKey: string;
}

export interface TextbookSeed {
  rootKey: string;
  topics: TextbookTopicSeed[];
  extracts: TextbookExtractSeed[];
  cards: TextbookCardSeed[];
  notes: TextbookNoteSeed[];
  vocab: TextbookVocabSeed[];
}

export const SYMBIOTE_TEXTBOOK: TextbookSeed = {
  rootKey: 'tb-root',
  topics: [
    {
      key: 'tb-root',
      title: 'Lectio 认知工程实战教科书',
      reference: 'Lectio First-Principles Curriculum · 无侧栏学流版',
      is_folder: true,
      is_concept: true,
      is_default_hook: true,
      priority: 95,
      a_factor: 2.2,
      interval_days: 1,
      read_offset: 0,
      tree_order: 1,
      body: '',
    },
    {
      key: 'tb-ch1',
      parentKey: 'tb-root',
      title: '第 1 课 · 为什么读完就忘？三分钟跑通你的第一次认知闭环',
      reference: 'Lectio 实战教科书 · 入门第一课（What / Why / How）',
      priority: 98,
      a_factor: 2.0,
      interval_days: 1,
      read_offset: 0,
      tree_order: 10,
      body: `# 为什么你花了两小时精读，一周后却只记得书名？

如果你曾经把一篇文章划满荧光笔、工整抄进笔记软件，两周后却连核心论点都复述不出来——这不是你记忆力差，而是**工具把完整的学习过程硬生生切碎了**。

## What：一句话看懂 Lectio 是什么

你可以把 Lectio 当成你的**体外认知流水线**：你只管像翻书一样安静阅读，遇到真正打动你的句子就随手切下一小块；系统会自动在“你快要忘掉的那一天”，把它变成一道 3 秒就能答出的微型提问推回你面前。

为了不打断你的心流，Lectio **刻意砍掉了传统软件笨重的常驻左侧菜单栏**：
- **一打开就直接进入学习画布**：没有成排的文件夹和按钮抢夺注意力。
- **顶部极简导航栏**：把学习最核心的三个动作——**精读 → 复习 → 词库**——收拢在顶部同一条安静导航里（移动端自动落到底部导航栏），不遮挡正文，随时一触切换。
- **左上角「资料库 (⌘\\)」抽屉**：只有当你要换一篇文章、整理文件夹时才滑出来；点开文档后它会自动退场，把整块屏幕还给你。

## Why：打破“流利度错觉”的第一性原理

认知心理学里有一个最隐蔽的陷阱，叫做**流利度错觉（Illusion of Competence）**：当你第二遍重读一段划了重点的文字时，眼睛觉得“很眼熟”，大脑就误以为自己“已经学会了”。

但“眼熟（再认）”和“用的时候想得起来（提取）”走的是两条完全不同的神经回路。想让知识真正长进大脑，第一性原理只有一条：**用最小的心理阻力，把被动阅读转化为主动提取（Active Recall）**。

传统做法为什么坚持不下去？因为你需要“在浏览器读文章 → 复制到 Notion 记笔记 → 打开 Anki 手动建牌组 → 切去词典查生词”。每一次切换窗口都在消耗珍贵的工作记忆（外在认知负荷）。Lectio 把这整条链路收拢在同一个阅读现场里，做到**卡片 100% 从真实阅读中自然长出来**。

## How：花 30 秒，现在就亲手试一次

不要光用眼睛看，直接对下面这句关键结论动手操作：

> 记忆并不是“存进硬盘”，而是在即将遗忘的临界点上，通过一次主动提取重新加固神经连接。

1. **划词切出一块精华**：用鼠标拖选上面这句引用，在弹出的浮动菜单里点击 **「摘录」** 或 **「挖空制卡」**。
2. **观察顶部导航栏**：你会看到「复习」旁的待复习数字立刻 \`+1\`——你的第一张记忆卡已经诞生，并且永远保留着回到本课原文的溯源锚点。
3. **打开资料库抽屉**：按下 \`⌘\\\`（或点击左上角 **资料库**），你不仅能看到本套教科书的 6 节实战课，还能看到我们为你准备的 **《NYU 分析哲学与认知科学 · 英文原著精读库》**。

下一课，我们来解决另一个折磨所有深度学习者的难题：面对又长又难的论文或大部头，为什么你不应该“从头硬啃到尾”？请阅读 [[第 2 课 · 渐进阅读：别再硬啃长文，像吃自助餐一样读完一整本书]]。`,
    },
    {
      key: 'tb-ch2',
      parentKey: 'tb-root',
      title: '第 2 课 · 渐进阅读：别再硬啃长文，像吃自助餐一样读完一整本书',
      reference: 'Lectio 实战教科书 · 第二课（渐进阅读与注意力保护）',
      priority: 94,
      a_factor: 2.0,
      interval_days: 1,
      read_offset: 0,
      tree_order: 20,
      body: `# 别再强迫自己“一口气读完”一篇硬核文章

你大概有过这种经历：兴致勃勃收藏了一篇 8,000 字的深度论文，读到第 15 分钟大脑开始发胀、眼神漂移，最后关掉网页并暗暗发誓“周末再仔细看”——而那个周末永远不会到来。

## What：什么是渐进阅读（Incremental Reading）？

**渐进阅读**听起来很学术，其实它的生活比喻非常简单：**不要像吃一整块硬面包那样强迫自己从第一页啃到最后一页；要像吃自助餐一样，同时打开多篇好材料，今天只吃最有食欲的两口，剩下的交给系统排期，改天再接着吃。**

在 Lectio 里，每一篇文章都不是静态文件，而是活的“阅读队列成员”：
- 今天对 [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]] 读懂了开头两段？随手摘录下来，点一下 **「延后 / 下次再读」**，系统会在几天后把它再推回你的今日列表。
- 脑子累了？按 \`⌘\\\` 切去读一页轻松的随笔，或者切到顶部「复习」刷 5 张卡片换换脑子。

## Why：工作记忆的 4±1 铁律与交叉学习效应

从认知科学第一性原理看，人类大脑的前额叶工作记忆容量极小，一次只能同时稳住约 **4 个信息组块**。当你硬着头皮连续读 40 分钟高密度新概念时，新信息还没来得及完成突触巩固，就会把前 10 分钟的内容挤出缓存，这就是“越读越晕”的生理原因。

相反，教育心理学里的**交叉学习效应（Interleaving）**证明：把不同主题穿插阅读，并在几天间隔里多次重访同一篇文章，大脑会在睡眠期间自动在后台建立跨主题联想。每次重读旧段落时，你对它的理解深度会自然跃升一个台阶。

## How：三个动作掌控你的阅读节奏

1. **给文章定“重要度”与“重访速度”**：点击本文右上角的 **「阅读辅助与文档参数」图标（滑块图标）**，你会看到 **优先级（0–100）** 与 **A-Factor（间隔增长倍率）**。越想尽快吃透的核心论文，把优先级调高（如 90）、A-Factor 调小（如 1.6），系统就会更频繁地把它推给你。
2. **用聚光与禅意保护注意力**：按 \`F\` 开启段落聚光模式（淡化非当前段，用 \`J / K\` 逐段推进）；按 \`Z\` 进入全屏禅意模式，连顶部栏与底部悬浮坞都会暂时隐身。
3. **长文无痛拆解**：遇到特别长的一章，点击右上角菜单里的 **「拆分章节」**，把长文切成 3 分钟就能读完的清爽子主题。

你已经学会把材料切小块了。接下来是最容易踩坑的一步：为什么很多人做了上千张闪卡，最后却越背越痛苦？进入 [[第 3 课 · 最小信息原则：为什么你背不下来自己做的卡片？]]。`,
    },
    {
      key: 'tb-ch3',
      parentKey: 'tb-root',
      title: '第 3 课 · 最小信息原则：为什么你背不下来自己做的卡片？',
      reference: 'Lectio 实战教科书 · 第三课（制卡铁律与主动提取）',
      priority: 92,
      a_factor: 2.1,
      interval_days: 1,
      read_offset: 0,
      tree_order: 30,
      body: `# 为什么你认真做的闪卡，复习三次还是想不起来？

几乎每一个初次接触间隔重复的人，都会犯同一个致命错误：**把一整段教科书定义原封不动复制进卡片背面**。结果每次复习看到正面问题，心里都要背诵一篇小作文，只要漏掉一个要点就不知道该点“忘了”还是“模糊”，三天后干脆放弃打开软件。

## What：一句话记住“最小信息原则”

**一张好卡片，就像一道只需 2 秒就能脱口而出的精准快问快答——一次只考大脑一个原子事实。**

对比一下“折磨自己的坏卡片”和“越刷越爽的好卡片”：
- **坏卡片**：「问：请完整论述工作记忆、渐进阅读与主动提取的三个区别和四个应用场景。」（每次看到都想关掉软件）
- **好卡片**：「流利度错觉让人把对文字的 {{c1::再认（眼熟）}} 误当成了真正的 {{c2::主动提取}}。」（1 秒作答，黑白分明）

## Why：认知干扰效应与提取线索的纯净度

记忆心理学中的**认知干扰（Interference）**告诉我们：如果一张卡片同时绑着 4 个松散知识点，你的大脑就需要维护 4 条交缠的提取路径。只要其中一条模糊，整张卡片就会被判定失败，导致原本已经记住的另外 3 个点也被迫跟着降级重背——你的复习量会因此凭空暴涨 3 倍。

而**上下文挖空（Cloze Deletion）**之所以是最高效的制卡形态，是因为它用整句话为你保留了真实的语义锚点，同时只遮住最关键的那个核心词，让大脑精准锻炼那一条神经通路。

## How：30 秒体验正确制卡与 4 级回忆评分

1. **就地挖空制卡**：在阅读时拖选任意关键句，点击浮动条的 **「挖空制卡」**，用 \`{{c1::核心词}}\` 只挖掉 1–2 个决定性概念。如果一段话有 3 个独立要点，宁可拆成 3 张 2 秒卡片，也不要合并成 1 张 30 秒卡片。
2. **切到顶部「复习」**（或按 \`G\` 再按 \`M\`）：按 \`Space\` 翻开答案，并诚实用键盘 \`1 / 2 / 3 / 4\`（重来 / 困难 / 良好 / 简单）给这次提取打分。
3. **打开默写核对**：对于容易“以为自己记得、一写就错”的术语或英文句子，在复习界面开启默写输入，系统会用逐词 Diff 高亮你漏掉或拼错的细节。

卡片做好了，那么系统究竟是怎么算出“明天复习”还是“17 天后复习”的？我们到 [[第 4 课 · 双轨记忆算法：为什么“快忘的那一刻”复习最省时间？]] 揭开黑盒。`,
    },
    {
      key: 'tb-ch4',
      parentKey: 'tb-root',
      title: '第 4 课 · 双轨记忆算法：为什么“快忘的那一刻”复习最省时间？',
      reference: 'Lectio 实战教科书 · 第四课（DSR 模型、FSRS-6 与 RWKV-7）',
      priority: 90,
      a_factor: 2.1,
      interval_days: 1,
      read_offset: 0,
      tree_order: 40,
      body: `# 为什么“每天背一遍”反而是效率最低的背书方式？

如果你刚记住一个新概念，十分钟后又立刻看一遍，大脑几乎不费吹灰之力就能答出来——听起来很顺畅，但神经科学告诉我们：**毫不费力的重复，几乎不会增加长期记忆的牢固度。**

## What：在遗忘悬崖边缘拉你一把的智能节拍器

想象你在推一座秋千：秋千还没荡回来你就乱推，白费力气；秋千完全停了再推，要从头使劲。最省力的瞬间，是秋千刚好荡回最高点、正要掉下去的那一刹那。

Lectio 的记忆引擎，就是帮你精准捕捉每张卡片**“记忆留存率即将跌破 90%”**那一刻的节拍器。你不需要自己操心“今天该复习哪几张”，系统会精确排序，把濒临遗忘的卡片推到队列最前面。

## Why：第一性原理——DSR 记忆模型与必要难度

现代记忆科学把每一条记忆的状态拆解为三个极其优雅的物理量（**DSR 模型**）：
- **难度 D（Difficulty）**：这条知识对你个人而言有多拗口、多容易混淆。
- **稳定性 S（Stability）**：你的记忆从 100% 衰减到 90% 需要经过多少天。稳定性越高，记忆越耐遗忘。
- **可提取性 R（Retrievability）**：就在此刻，你能成功回忆出这条知识的概率。

心理学家比约克提出的**必要难度（Desirable Difficulty）**揭示了一条反直觉规律：当 R 已经跌到 85%–90%、你皱着眉头努力想了 2 秒才终于想起来时，这一次成功提取给 **稳定性 S** 带来的暴涨幅度，远大于在 R = 99% 时轻松扫一眼。

在底层算法上，Lectio 采用**双轨协同架构**：
1. **FSRS-6 数学解析轨**：用经过大规模实证校准的幂律遗忘曲线计算最优间隔，毫秒级响应且完全可解释。
2. **RWKV-7 连续时间神经轨**：把你的历史作答评分、反应耗时与遗忘间隔编码成连续时间状态流，动态感知你的疲劳度与个体差异。

## How：亲自拨动“目标留存率”，看见遗忘曲线的变化

1. 点击顶部导航栏的 **「复习」**（或按快捷键 \`G\` 再按 \`M\`）。
2. 留意 **设置中心 → 记忆调度与引擎** 里的 **目标记忆保留率**（通常推荐 **90%**）：
   - 调高到 \`95%\`：你会记得更牢，但每日复习量会显著增加（适合考前冲刺）。
   - 保持在 \`90%\`：投入产出比最高的黄金甜蜜点，用极少的时间守住绝大多数长期记忆。
3. 如果某一段时间只想集中攻克一个学科，可以按 \`⌘\\\` 打开资料库 → 点击任意文件夹行尾的 **\`⋯\`**（或右键）→ 选择 **「复习此分支」**，系统会立刻锁定子集范围。

接下来，我们进入许多用户最关心的实战场景：如何用 Lectio 直接啃下纽约大学级别的英文原版哲学与认知科学论文？请看 [[第 5 课 · 外语原著精读：把英文学术论文读成母语的 4 个杠杆]]。`,
    },
    {
      key: 'tb-ch5',
      parentKey: 'tb-root',
      title: '第 5 课 · 外语原著精读：把英文学术论文读成母语的 4 个杠杆',
      reference: 'Lectio 实战教科书 · 第五课（语境习得与听说读一体训练）',
      priority: 91,
      a_factor: 2.0,
      interval_days: 1,
      read_offset: 0,
      tree_order: 50,
      body: `# 读英文原著总卡壳？不是你词汇量不够，是查词方式错了

拿一篇真实的英语学术论文来读，大多数人会在第 3 段崩溃：遇到 \`epistemic\`、\`supervenience\` 这类词，切去翻译软件查完回来，已经忘了前半句在讲什么；就算把单词抄进生词本，脱离原句背了三天还是不认识。

## What：把词典、生词本、精听与速读缝进同一页纸

在 Lectio 里，**不需要为了学外语切换软件**。当你打开任意一篇英文文章时：
- **单击正文里的任意英文词**：就地弹出释义浮层，一键标定熟悉度 **L1（陌生）→ L5（已掌握）**，并自动抓取当前真实原句作为语境例句。
- **同词跨文自动高亮**：你在第一篇论文里标成 L2 的 \`epistemic\`，明天在另一篇论文里再次遇到它时会自动高亮提醒你，彻底打破“背了就忘”。
- **四种阅读与精听杠杆全部收拢在右上角菜单**：我们没有在界面上堆砌花哨按钮，而是把 **仿生阅读（Bionic）**、**文本模糊盲听**、**语境完形填空** 和 **RSVP 快速阅读** 统一收纳进了右上角的 **「阅读辅助与文档参数」图标** 里，需要时随手开启，不需要时画面保持绝对纯净。

## Why：可理解输入（i+1）与多模态语境绑定

二语习得理论的核心第一性原理是克拉申的 **可理解输入（i+1）**：只有当你能看懂句子里 90% 的结构、只在真实的逻辑语境里遭遇少量生词时，大脑才会把词义、搭配、情感色彩一起编织进语义网络。孤立背诵按字母顺序排列的单词表，等于强迫大脑去记没有挂钩的噪音。

同时，把视觉阅读与听觉输入结合（先开启**文本模糊盲听**配合语音朗读，用耳朵捕捉节奏，听不清再悬停揭示文字；再开启**语境完形填空**把已标定的 L1–L4 生词挖空自测），能把被动输入瞬间升级为主动输出检验。

## How：立刻用真实的 NYU 分析哲学论文做一次实战演练

我们已经为你直接导入了四篇**纽约大学（NYU）分析哲学与认知科学真实原著与课程作业**，并且预标注了 14 个高频学术核心词：

1. **打开真实英文论文**：按下 \`⌘\\\` 打开资料库抽屉，展开 **《NYU 分析哲学与认知科学 · 英文原著精读库》**，点击 [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]]（或 [[Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)]]）。
2. **单击高亮词汇**：点一下文中的 \`externalism\` 或 \`epistemic\`，感受零跳转的语境查词与熟悉度升级。
3. **打开右上角「阅读辅助（滑块图标）」**：
   - 试开 **仿生阅读（Bionic）**，感受加粗词首锚点带来的眼跳加速；
   - 试开 **语境完形填空**，看看刚才标注的生词如何瞬间变成互动填空题；
   - 点击 **启动 RSVP 快速阅读**，体验 300 WPM 红色中心定位点（ORP）的沉浸扫读。
4. **串联顶部「词库」**：点击顶部导航栏的 **「词库」** 可以批量整理你在所有论文里积累的学术词，查看跨文档语境原句并一键导出。

读完一篇好文章、记住了一批核心概念之后，最后一步决定你能不能把知识真正变成自己的思想：进入最后一课 [[第 6 课 · 概念组、Hook 与双链笔记：把碎片连成会生长的知识地图]]。`,
    },
    {
      key: 'tb-ch6',
      parentKey: 'tb-root',
      title: '第 6 课 · 概念组、Hook 与双链笔记：把碎片连成会生长的知识地图',
      reference: 'Lectio 实战教科书 · 第六课（知识架构与创造性涌现）',
      priority: 89,
      a_factor: 2.2,
      interval_days: 1,
      read_offset: 0,
      tree_order: 60,
      body: `# 为什么文件夹越建越多，知识却越来越死？

很多人记了三年笔记，最后拥有了一个装满 500 篇收藏的“数字墓地”。问题在于：**普通文件夹只负责“把东西藏起来”，却无法在你需要灵感的时候把相关概念推到你眼前。**

## What：用概念组、默认锚点（Hook）和双链让知识自己长起来

Lectio 借鉴了知识树与卢曼卡片盒（Zettelkasten）的精髓，只保留三个最锋利的概念，帮你彻底告别整理焦虑：

1. **概念组（Concept Group）**：把一个长期钻研的大领域（比如“认知工程”或“NYU 心灵哲学”）标记为**概念节点**。它不仅是目录，更是一个可独立统计卡片数、可一键“只复习这个领域”的认知边界。
2. **默认挂接点（Hook）**：就像给大脑指定一个“当前收件箱”。当你把某个概念组设为默认 Hook 后，之后点击右上角 **「+ 入库」** 剪藏任何网页或灵感，都会自动挂在它下面，绝不散落成孤岛。
3. **原子笔记与双链（\`[[链接]]\`）**：把你在不同文章里摘录的精华，用自己的话改写成一张只讲透一个观点的原子笔记，并用 \`[[标题]]\` 连向源文档或其他笔记。

## Why：扩散激活网络——灵感是“碰”出来的，不是“找”出来的

神经认知学中的**扩散激活理论（Spreading Activation）**指出：人类大脑检索信息时，并不是像电脑那样按路径一层层翻文件夹，而是像神经放电一样——激活一个概念节点，电流会自动沿着关联边扩散到 1 跳、2 跳以外的相关概念。

这就是为什么 Lectio 在资料库的 **「概念」** 页签里内置了 **神经联想复习（2-Hop Spreading Activation）**：当你打开一篇关于 [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]] 的论文时，系统能顺着双链和概念邻域，自动把你写过的关于“体外认知外脑”的笔记推到眼前，让跨学科灵感自然碰撞。

## How：完成你的第一次知识连网

1. **管理默认存放位置与分支复习**：按 \`⌘\\\` 打开资料库抽屉，点击本套教科书或 **《NYU 分析哲学与认知科学 · 英文原著精读库》** 行尾的 **\`⋯\`**，随时可以设为新文章默认存放位置或启动该分支的专项复习。
2. **探索右侧研读边栏的「笔记」**：按 \`⌘.\` 打开右侧研读边栏并切换到 **「笔记」**，查阅我们为你预写好的原子笔记 **《延展心灵假说与 Lectio：为什么笔记本就是大脑的一部分》**，感受一篇 1998 年的纽约大学哲学论文如何与你今天的认知工具产生共振。
3. **开始你自己的第一篇入库**：点击右上角 **「+ 入库」**，粘贴一篇你最近真正想啃下来的文章或论文，你的 Lectio 认知闭环正式启动。`,
    },
    // ═══════════════════════════════════════════════════════════════
    // Concept Group 2: Authentic NYU Analytic Philosophy & Cognitive Science Library
    // ═══════════════════════════════════════════════════════════════
    {
      key: 'nyu-root',
      title: 'NYU 分析哲学与认知科学 · 英文原著精读库',
      reference: 'New York University · Dept. of Philosophy & Center for Mind, Brain, and Consciousness',
      is_folder: true,
      is_concept: true,
      priority: 92,
      a_factor: 1.9,
      interval_days: 1,
      read_offset: 0,
      tree_order: 2,
      body: '',
    },
    {
      key: 'nyu-extended-mind',
      parentKey: 'nyu-root',
      title: 'Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)',
      reference: 'Analysis 58(1): 7–19 (1998) · David Chalmers (NYU) & Andy Clark · PHIL-UA 78 Philosophy of Mind',
      priority: 96,
      a_factor: 1.8,
      interval_days: 1,
      read_offset: 0,
      tree_order: 10,
      body: `# The Extended Mind

> **Source**: Andy Clark & David J. Chalmers (New York University), *Analysis*, Vol. 58, No. 1 (January 1998), pp. 7–19. Selected primary text & NYU Philosophy of Mind seminar study guide.

## I. Where Does the Mind Stop?

Where does the mind stop and the rest of the world begin? The question invites two standard replies. Some accept the demarcations of skin and skull, and say that what is outside the body is outside the mind. Others are impressed by arguments suggesting that the meaning of our words "just ain't in the head," and hold that this externalism about meaning carries over into an externalism about mind.

We propose to pursue a third position. We advocate a very different sort of **active externalism**, based on the active role of the environment in driving cognitive processes. In our view, the human organism is linked with an external entity in a two-way interaction, creating a coupled system that can be seen as a cognitive system in its own right. All the components in the system play an active causal role, and they jointly govern behavior in the same sort of way that cognition usually does. If we remove the external component, the system's behavioral competence will drop, just as it would if we removed part of its brain.

## II. Epistemic Action and the Parity Principle

Consider three cases of human problem-solving in a Tetris-like game where geometric shapes must be rotated to fit into sockets on a screen:

1. A person sits in front of a screen and must mentally rotate the shapes in her head to determine whether they fit.
2. A person sits in front of a screen and can choose either to mentally rotate the shapes or to press a physical rotate button that turns the image on screen faster than mental rotation.
3. Sometime in the cyberpunk future, a person sits in front of a screen with a neural implant that performs the exact same rotation operation inside the skull as fast as the button in Case 2.

How much cognition is present in these cases? Case 3 is clearly cognitive. Yet Case 2 exhibits the same computational structure as Case 3, except that part of the loop runs through the screen and button rather than strictly inside the cranium. This motivates our **Parity Principle**:

> If, as we confront some task, a part of the world functions as a process which, were it done in the head, we would have no hesitation in recognizing as part of the cognitive process, then that part of the world is (so we claim) part of the cognitive process. Cognitive processes ain't (all) in the head!

In such cases, pressing the rotate button or rearranging Scrabble tiles is not merely pragmatic action; it is **epistemic action**—action designed to alter the world so as to aid and augment cognitive processes such as recognition and search. External artifacts serve as cognitive **scaffolding** that dramatically lowers internal memory bottlenecks.

## III. From Extended Cognition to Extended Belief: Otto and Inga

Can the extended mind thesis reach beyond transient computational processes to standing mental states such as beliefs? Consider **Inga** and **Otto**:

**Inga** hears from a friend that there is an exhibition at the Museum of Modern Art (MoMA), and decides to go see it. She thinks for a moment and recalls that the museum is on 53rd Street, so she walks to 53rd Street and goes into the museum. Clearly, Inga had the **dispositional** belief that the museum is on 53rd Street even before she consulted her biological memory.

Now consider **Otto**. Otto suffers from Alzheimer's disease, and like many Alzheimer's patients, he relies on information in the environment to help structure his life. Otto carries a notebook around with him everywhere he goes. When he learns new information, he writes it down. When he needs some old information, he looks it up. For Otto, his notebook plays the role usually played by a biological memory. Today, Otto hears about the exhibition at the Museum of Modern Art, and decides to go see it. He consults the notebook, which says that the museum is on 53rd Street, so he walks to 53rd Street and goes into the museum.

In all relevant functional respects, Otto's notebook plays the exact same causal role as Inga's biological memory. The information in the notebook functions just like the information constituting an ordinary non-occurrent belief; it just happens that this information lies beyond the skin.

To prevent trivial "cognitive bloat" (such as claiming we believe everything written in an unread encyclopedia), Clark and Chalmers specify the **Trust-and-Glue criteria** for an external resource to count as part of one's dispositional memory:
- **Constant availability**: The resource is reliably available and typically invoked whenever relevant.
- **Automatic endorsement**: Any information retrieved from it is more or less automatically endorsed without critical scrutiny.
- **Easy retrievability**: Information contained in the resource is easily accessible as and when required.

## IV. NYU Seminar Analytical Assignment Prompt

> **Course Assignment (NYU Philosophy of Mind · 1,200–1,500 words)**
>
> 1. **Reconstruct the Argument**: State Clark and Chalmers's Parity Principle and explain how the Inga/Otto thought experiment uses functional isomorphism to challenge "skull-and-skin" internalism.
> 2. **Raise the Strongest Objection**: Critics (such as Adams & Aizawa) argue that Clark and Chalmers commit the *coupling-constitution fallacy*: merely being causally coupled to a notebook does not make the notebook *constitutive* of cognition, because biological memory undergoes internal consolidation and associative blending that ink on paper does not. Develop this objection charitably.
> 3. **Evaluate & Defend**: Does a modern spaced-repetition and wiki-linked knowledge system (like Lectio, which actively models forgetting curves and triggers associative recall) overcome the Adams–Aizawa objection better than Otto's static paper notebook? Defend a clear thesis.

Related Reading in This Library: [[Jim Pryor (NYU) — Guidelines on Reading & Reconstructing Analytic Philosophy]] · [[David J. Chalmers (NYU) — Facing Up to the Problem of Consciousness (1995)]]`,
    },
    {
      key: 'nyu-nagel-bat',
      parentKey: 'nyu-root',
      title: 'Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)',
      reference: 'The Philosophical Review 83(4): 435–450 (1974) · Thomas Nagel (University Professor Emeritus, NYU)',
      priority: 95,
      a_factor: 1.9,
      interval_days: 1,
      read_offset: 0,
      tree_order: 20,
      body: `# What Is It Like to Be a Bat?

> **Source**: Thomas Nagel (New York University), *The Philosophical Review*, Vol. 83, No. 4 (October 1974), pp. 435–450. Selected primary text & NYU Philosophy of Mind analytical reading guide.

## I. Reductionist Euphoria and the Intractability of Consciousness

Consciousness is what makes the mind-body problem really **intractable**. Perhaps that is why current discussions of the problem give it little attention or get it obviously wrong. The recent wave of reductionist euphoria has produced several analyses of mental phenomena and mental concepts designed to explain the possibility of some variety of materialism, psychophysical identification, or **reductionism**.

Without consciousness, the mind-body problem would be much less interesting. With consciousness, it seems hopeless. The most important and characteristic feature of conscious mental phenomena is very poorly understood. Most reductionist theories do not even try to explain it.

## II. The Subjective Character of Experience

The fact that an organism has conscious experience at all means, basically, that there is something it is like to be that organism. There may be further implications about the form of the experience; there may even (though I doubt it) be implications about the behavior of the organism. But fundamentally:

> An organism has conscious mental states if and only if there is something that it is like to be that organism—something it is like *for* the organism.

We may call this the **subjective character of experience** (or **phenomenal** consciousness). It is not captured by any of the familiar, recently devised reductive analyses of the mental, for all of them are logically compatible with its absence. It is not analyzable in terms of any explanatory system of functional states, or intentional states, since these could be ascribed to robots or automata that behaved like people though they experienced nothing.

## III. Why Bats? Echolocation and the Limits of Imagination

I have chosen bats instead of wasps or flounders because if one travels too far down the phylogenetic tree, people gradually shed their faith that there is experience there at all. Bats, although more closely related to us than those other species, nevertheless present a range of activity and a sensory apparatus so different from ours that the problem I want to pose is exceptionally vivid.

Most bats perceive the external world primarily by sonar, or **echolocation**, detecting the reflections, from objects within range, of their own rapid, subtly modulated, high-frequency shrieks. Their brains are designed to correlate the outgoing impulses with the subsequent echoes, and the information thus acquired enables bats to make precise discriminations of distance, size, shape, motion, and texture comparable to those we make by vision.

Yet bat sonar, though clearly a form of perception, is not similar in its operation to any sense that we possess, and there is no reason to suppose that it is subjectively like anything we can experience or imagine. It will not help to try to imagine that one has webbing on one's arms, which enables one to fly around at dusk and dawn catching insects in one's mouth; that one has very poor vision, and perceives the surrounding world by a system of reflected high-frequency sound signals; and that one spends the day hanging upside down by one's feet in an attic.

In so far as I can imagine this (which is not very far), it tells me only what it would be like for *me* to behave as a bat behaves. But that is not the question. I want to know what it is like for a *bat* to be a bat. Yet if I try to imagine this, I am restricted to the resources of my own mind, and those resources are inadequate to the task.

## IV. The Objective–Subjective Polarity and Objective Phenomenology

Here lies the core structural dilemma of **reductionism**. Every reduction in physical science moves in the direction of greater objectivity—toward a view from nowhere that strips away the peculiarities of any particular species' sensory point of view. Lightning is reduced to electrical discharge; heat is reduced to mean molecular kinetic energy.

But if the subjective character of experience is fully comprehensible only from *one* point of view, then any shift to greater objectivity—that is, less attachment to a specific viewpoint—does not take us nearer to the real nature of the phenomenon: it takes us *farther away* from it.

Nagel does not conclude that physicalism is definitely false; rather, he argues that we currently lack even the conceptual vocabulary to understand how physicalism *could* be true. Just as a pre-Socratic philosopher could not make sense of the claim that "matter is energy" without the theoretical machinery of twentieth-century physics, we need a new **objective phenomenology**—a method of describing structural features of subjective experience in terms comprehensible even to beings incapable of having those experiences.

## V. NYU Response Paper Assignment Prompt

> **Course Assignment (NYU PHIL-UA 78 · Response Paper · 1,000 words)**
>
> 1. **Distinguish Two Claims**: Carefully distinguish the *epistemic* claim ("Humans cannot imagine what it is like to be a bat") from the *metaphysical* claim ("Physicalism cannot capture subjective facts"). How does Nagel attempt to bridge the gap from the former to the latter?
> 2. **Test with a Counterexample**: Suppose a future neuroscientist achieves complete computational knowledge of the bat's auditory cortex. Does this provide a valid **counterexample** to Nagel's thesis, or does Nagel have a principled reply?
> 3. **Connect to Chalmers**: Compare Nagel's "subjective character of experience" with [[David J. Chalmers (NYU) — Facing Up to the Problem of Consciousness (1995)]]'s formulation of the Hard Problem.

Recommended Reading Method: [[Jim Pryor (NYU) — Guidelines on Reading & Reconstructing Analytic Philosophy]]`,
    },
    {
      key: 'nyu-chalmers-hard-problem',
      parentKey: 'nyu-root',
      title: 'David J. Chalmers (NYU) — Facing Up to the Problem of Consciousness (1995)',
      reference: 'Journal of Consciousness Studies 2(3): 200–219 (1995) · David J. Chalmers (University Professor, NYU)',
      priority: 94,
      a_factor: 1.9,
      interval_days: 1,
      read_offset: 0,
      tree_order: 30,
      body: `# Facing Up to the Problem of Consciousness

> **Source**: David J. Chalmers (Co-Director, Center for Mind, Brain, and Consciousness, New York University), *Journal of Consciousness Studies*, Vol. 2, No. 3 (1995), pp. 200–219. Selected primary text & NYU Cognitive Science seminar guide.

## I. The Easy Problems and the Hard Problem

Consciousness poses the most baffling problems in the science of the mind. There is nothing that we know more intimately than conscious experience, but there is nothing that is harder to explain. All sorts of mental phenomena have yielded to scientific investigation in recent years, but consciousness has stubbornly resisted.

To make progress, we must separate the **easy problems** of consciousness from the **hard problem**. The easy problems are those that seem directly susceptible to the standard methods of cognitive science, whereby a phenomenon is explained in terms of computational or neural mechanisms. They include:
- The ability to discriminate, categorize, and react to environmental stimuli;
- The integration of information by a cognitive system;
- The reportability of mental states and the ability of a system to access its own internal states;
- The focus of attention, the deliberate control of behavior, and the difference between wakefulness and sleep.

None of these problems is trivial in practice—it may take a century of empirical neuroscience to solve them—yet there is no conceptual mystery about *how* they will be explained. Once we specify a mechanism that performs the relevant cognitive function, the problem is solved.

The really **hard problem** of consciousness is the problem of **experience**. When we think and perceive, there is a whir of information-processing, but there is also a subjective aspect. As [[Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)]] puts it, there is something it is like to be a conscious organism. This subjective aspect is experience: the felt quality of redness, the dark quality of a cello note, the sharp stab of pain—what philosophers call **qualia**.

> Why should physical processing give rise to a rich inner life at all? It seems objectively unreasonable that it should, and yet it does.

## II. Why Reductive Explanation Fails for Experience

Why are the easy problems easy, and why is the hard problem hard? Because the standard method of reductive explanation in science explains *structure and function*. To explain life, biologists explained how DNA replicates, how cells metabolize, and how organisms adapt; once those functions were accounted for, no further question remained.

With consciousness, however, even when we have explained the performance of every cognitive and behavioral function in the vicinity of experience—perceptual discrimination, categorization, internal access, verbal report—there may still remain a further unanswered question: **Why is the performance of these functions accompanied by experience?**

This persistence of a further question is the **explanatory gap**. We can coherently conceive of a creature that is physically and functionally identical to a human being—processing visual wavelengths, uttering "I see red," and pulling its hand away from fire—yet completely lacks inner **phenomenal** experience (a philosophical zombie). Because consciousness does not logically follow from physical structure and function alone, it fails to exhibit logical **supervenience** on the physical.

## III. Toward a Nonreductive Theory: Naturalistic Dualism

If reductive physicalism cannot bridge the explanatory gap, must we abandon science? Chalmers argues *no*. In physics, when a phenomenon cannot be reduced to existing primitives—as Maxwell discovered with electromagnetic charge—science expands its ontology by taking that feature as **fundamental** and searching for simple, universal **psychophysical bridge laws** linking it to the physical world.

Chalmers sketches three candidate principles for a nonreductive science of consciousness:
1. **Structural Coherence**: The structure of conscious experience mirrors the structure of cognitive awareness (information directly available for global control and verbal report).
2. **Organizational Invariance**: Any two systems with the same fine-grained functional organization will have qualitatively identical experiences—whether implemented in biological neurons or silicon chips.
3. **The Double-Aspect Theory of Information**: Information spaces (abstract sets of states and differences, in Shannon's sense) may have two basic aspects: a *physical* aspect realized in causal dynamics, and a *phenomenal* aspect realized in experience.

## IV. NYU Cognitive Science Seminar Prompt

> **Seminar Discussion & Writing Prompt (NYU Center for Mind, Brain, and Consciousness)**
>
> 1. **Evaluate the Structure-and-Function Argument**: Reconstruct Chalmers's core **inference** from "physical explanation only explains structure and function" to "experience cannot be reductively explained."
> 2. **The Meta-Problem Challenge**: Why do physical brains *say* and *believe* that consciousness is puzzling? If an easy-problem functional mechanism fully explains why we *make reports about qualia*, does that undermine our justification for believing in nonreductive qualia?
> 3. **Information & Memory**: Connect Chalmers's Double-Aspect Theory of Information with the active externalism of [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]].`,
    },
    {
      key: 'nyu-pryor-reading',
      parentKey: 'nyu-root',
      title: 'Jim Pryor (NYU) — Guidelines on Reading & Reconstructing Analytic Philosophy',
      reference: 'New York University · Dept. of Philosophy · Prof. Jim Pryor (jimpryor.net/teaching/guidelines)',
      priority: 93,
      a_factor: 2.0,
      interval_days: 1,
      read_offset: 0,
      tree_order: 40,
      body: `# Guidelines on Reading Analytic Philosophy

> **Source**: Adapted from Prof. Jim Pryor (Department of Philosophy, New York University), *Guidelines on Reading Philosophy* — standard onboarding methodology assigned to NYU undergraduate and graduate philosophy students.

## I. Why Philosophy Cannot Be Read Like a Novel

Reading analytic philosophy is not like reading a novel, a newspaper, or even a standard textbook. Philosophy papers are dense networks of **arguments**—chains of premises designed to support a specific conclusion through deductive or inductive **inference**.

If you read a 15-page paper passively from page 1 to page 15 at a steady speed, you will reach the final paragraph with a vague impression of the topic and almost no grasp of the logical architecture. Instead, NYU philosophy courses train students to read **actively and incrementally** across three distinct passes.

## II. The Three-Pass Active Reading Protocol

### Pass 1: Skim for the Skeleton (5–10 minutes)
Do not pause over obscure paragraphs on your first pass. Read the introduction, section headings, and conclusion to identify two anchors:
- What is the author's **central thesis** (conclusion)?
- What rival view is the author trying to refute?

### Pass 2: Reconstruct the Argument (Deep Incremental Pass)
Now read slowly, pencil (or Lectio's extract tool) in hand. Your job is to translate prose into explicit **Premise → Conclusion** structure. Hunt relentlessly for **logical signposts**:
- **Premise indicators**: *because, since, for, given that, assuming that, inasmuch as*.
- **Conclusion indicators**: *therefore, thus, hence, consequently, it follows that, entails that*.
- **Dialectical pivots**: *however, nevertheless, one might object that, admittedly, yet*.

Whenever an author introduces a thought experiment—like Otto's notebook in [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]] or echolocation in [[Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)]]—ask: *Which exact premise in the formal argument is this thought experiment designed to prove?*

### Pass 3: Critical Evaluation and Counterexamples
Never settle for merely agreeing or disagreeing with the conclusion. To criticize an analytic argument, you must locate the exact step where the reasoning breaks:
- **Challenge a premise**: Is one of the starting assumptions false or question-begging?
- **Challenge the inference**: Even if every premise were true, does the conclusion actually follow, or is there an unstated hidden assumption?
- **Construct a counterexample**: Can you design a sharp hypothetical case where the author's definition or rule produces an absurd result?

## III. The Golden Psychological Rule: Expect to Feel Confused

Prof. Pryor offers one piece of cognitive **scaffolding** that every beginner needs to hear before opening their first philosophy paper:

> Expect to feel confused, and do not interpret confusion as failure. Even professional philosophers rarely understand a difficult paper on the first reading. Confusion is simply the signal that you have located the exact conceptual knot worth untangling.

In Lectio, this maps directly onto **Incremental Reading**: when a paragraph resists comprehension, extract the confusing claim as a focused card or question, pause, let your brain perform offline **consolidation**, and return to the passage tomorrow with fresh working memory.`,
    },
  ],
  extracts: [
    {
      key: 'ex-ch1-illusion',
      topicKey: 'tb-ch1',
      text: '记忆并不是“存进硬盘”，而是在即将遗忘的临界点上，通过一次主动提取重新加固神经连接。',
      note_annotation: '第一性原理：区分“再认（眼熟）”与“主动提取（回忆）”',
      block_index: 9,
    },
    {
      key: 'ex-ch3-mininfo',
      topicKey: 'tb-ch3',
      text: '一张好卡片，就像一道只需 2 秒就能脱口而出的精准快问快答——一次只考大脑一个原子事实。',
      note_annotation: '最小信息原则：避免多要点互相造成认知干扰',
      block_index: 3,
    },
    {
      key: 'ex-ch4-dsr',
      topicKey: 'tb-ch4',
      text: '当 R 已经跌到 85%–90%、你皱着眉头努力想了 2 秒才终于想起来时，这一次成功提取给稳定性 S 带来的暴涨幅度，远大于在 R = 99% 时轻松扫一眼。',
      note_annotation: '必要难度（Desirable Difficulty）与 DSR 模型的数学直觉',
      block_index: 7,
    },
    {
      key: 'ex-nyu-parity',
      topicKey: 'nyu-extended-mind',
      text: 'If, as we confront some task, a part of the world functions as a process which, were it done in the head, we would have no hesitation in recognizing as part of the cognitive process, then that part of the world is part of the cognitive process.',
      note_annotation: 'Clark & Chalmers Parity Principle — Lectio 作为体外认知系统的哲学基石',
      block_index: 9,
    },
    {
      key: 'ex-nyu-bat',
      topicKey: 'nyu-nagel-bat',
      text: 'An organism has conscious mental states if and only if there is something that it is like to be that organism—something it is like for the organism.',
      note_annotation: 'Nagel 对现象意识（Subjective Character of Experience）的经典界定',
      block_index: 6,
    },
    {
      key: 'ex-nyu-hard',
      topicKey: 'nyu-chalmers-hard-problem',
      text: 'Why is the performance of these functions accompanied by experience? This persistence of a further question is the explanatory gap.',
      note_annotation: 'Chalmers 困难问题与解释鸿沟（Explanatory Gap）',
      block_index: 10,
    },
    {
      key: 'ex-nyu-pryor',
      topicKey: 'nyu-pryor-reading',
      text: 'Confusion is simply the signal that you have located the exact conceptual knot worth untangling.',
      note_annotation: 'NYU 分析哲学阅读心法：把困惑视为高价值信号而非挫败',
      block_index: 14,
    },
  ],
  cards: [
    {
      key: 'crd-ch1-illusion',
      topicKey: 'tb-ch1',
      extractKey: 'ex-ch1-illusion',
      kind: 'cloze',
      front: '认知心理学中的「流利度错觉」让人误把反复重读带来的 {{c1::再认（眼熟）}} 当成了真正可用的 {{c2::主动提取（Active Recall）}}。',
      back: '重读只训练识别感；唯有在脱离提示时主动提取，才真正加固长期记忆回路。',
      initialReviews: [
        { daysAgo: 4.0, rating: 3, durationMs: 4200 },
        { daysAgo: 1.4, rating: 3, durationMs: 3100 },
      ],
    },
    {
      key: 'crd-ch3-mininfo',
      topicKey: 'tb-ch3',
      extractKey: 'ex-ch3-mininfo',
      kind: 'qa',
      front: '为什么一张记忆卡塞入 3–4 个独立要点会导致复习效率暴跌？',
      back: '会触发认知干扰（Interference）：只要其中一个要点模糊，整张卡片就被判失败，连带拖累已经记住的其余要点一起降级重背。',
      initialReviews: [{ daysAgo: 2.3, rating: 2, durationMs: 5400 }],
    },
    {
      key: 'crd-ch4-dsr',
      topicKey: 'tb-ch4',
      extractKey: 'ex-ch4-dsr',
      kind: 'cloze',
      front: 'DSR 记忆模型中，衡量记忆从 100% 衰减到 90% 所需天数的指标是 {{c1::稳定性 S（Stability）}}；在 {{c2::必要难度}} 临界点（R ≈ 90%）成功提取时，S 的增幅最大。',
      back: 'D = 难度 Difficulty，S = 稳定性 Stability，R = 可提取性 Retrievability。',
      initialReviews: [
        { daysAgo: 5.1, rating: 3, durationMs: 4600 },
        { daysAgo: 1.9, rating: 4, durationMs: 2800 },
      ],
    },
    {
      key: 'crd-nyu-parity',
      topicKey: 'nyu-extended-mind',
      extractKey: 'ex-nyu-parity',
      kind: 'cloze',
      front: 'Clark & Chalmers (NYU, 1998) formulate the {{c1::Parity Principle}}: if an external process would count as cognitive were it done in the head, then it is part of the cognitive process (active {{c2::externalism}}).',
      back: '等价原则（Parity Principle）与主动外在论（Active Externalism）：Otto 的笔记本与 Inga 的生物记忆在功能上等价。',
      initialReviews: [{ daysAgo: 1.5, rating: 3, durationMs: 4900 }],
    },
    {
      key: 'crd-nyu-trust-glue',
      topicKey: 'nyu-extended-mind',
      extractKey: 'ex-nyu-parity',
      kind: 'qa',
      front: 'What are Clark & Chalmers\'s three "Trust-and-Glue" criteria for Otto\'s notebook to count as extended dispositional belief?',
      back: '1) Constant availability (reliably carried & invoked), 2) Automatic endorsement (trusted without critical scrutiny), 3) Easy retrievability whenever required.',
    },
    {
      key: 'crd-nyu-nagel',
      topicKey: 'nyu-nagel-bat',
      extractKey: 'ex-nyu-bat',
      kind: 'cloze',
      front: 'According to Thomas Nagel (NYU, 1974), an organism has conscious mental states iff there is {{c1::something that it is like}} to be that organism — the {{c2::subjective character}} of experience.',
      back: '现象意识的不可还原性：任何朝向绝对客观化（剥离视角）的物理还原，反而会离体验本身的主观本质越来越远。',
    },
    {
      key: 'crd-nyu-chalmers',
      topicKey: 'nyu-chalmers-hard-problem',
      extractKey: 'ex-nyu-hard',
      kind: 'qa',
      front: 'Why does David Chalmers (NYU, 1995) argue that standard scientific reduction fails for the Hard Problem of Consciousness?',
      back: 'Standard reductive explanation accounts only for physical structure and cognitive function; even after all functions are explained, the "explanatory gap" remains: why is functional processing accompanied by subjective experience (qualia) at all?',
    },
    {
      key: 'crd-nyu-pryor',
      topicKey: 'nyu-pryor-reading',
      extractKey: 'ex-nyu-pryor',
      kind: 'cloze',
      front: 'In Prof. Jim Pryor\'s (NYU) Three-Pass Method, Pass 2 reconstructs prose into {{c1::Premise → Conclusion}} structure by hunting logical signposts, while Pass 3 tests definitions using {{c2::counterexamples}}.',
      back: '一读抓主干论点，二读按逻辑路标重构前提与推论，三读用反例与前提审视做批判性评估。',
    },
  ],
  notes: [
    {
      title: '延展心灵假说与 Lectio：为什么笔记本就是大脑的一部分',
      topicKey: 'nyu-extended-mind',
      tags: 'NYU分析哲学, 认知工程, 延展心灵',
      body: `# 延展心灵假说与 Lectio：为什么笔记本就是大脑的一部分

在 [[Andy Clark & David Chalmers (NYU) — The Extended Mind (1998)]] 中，Otto 的纸质笔记本满足了「随时可得、自动信任、极易提取」三条 Trust-and-Glue 标准，因此构成了他延展后的倾向性信念（dispositional belief）。

## 为什么 Lectio 比 Otto 的纸质笔记本更进一步？

批评者（Adams & Aizawa）曾质疑：纸质笔记本只是静态墨水，不会像生物记忆那样发生离线巩固（consolidation）与联想激活。而 Lectio 正是在补齐这两条缺失的动态机制：
- **双轨主动巩固**：FSRS-6 与 RWKV-7 在你遗忘临界点主动把记忆推回工作记忆（见 [[第 4 课 · 双轨记忆算法：为什么“快忘的那一刻”复习最省时间？]]）。
- **2-Hop 扩散激活**：概念组与 \`[[双链]]\` 让新输入的论文自动与历史笔记发生联想碰撞（见 [[第 6 课 · 概念组、Hook 与双链笔记：把碎片连成会生长的知识地图]]）。

> 核心推论：一个设计良好的渐进学习系统，本质上不是“外部硬盘”，而是与生物大脑实时耦合的**主动认知外脑**。`,
    },
    {
      title: '从第一性原理看：为什么“无侧栏学流”能减少认知分裂',
      topicKey: 'tb-ch1',
      tags: '第一性原理, 认知负荷, 产品心法',
      body: `# 从第一性原理看：为什么“无侧栏学流”能减少认知分裂

传统知识软件习惯在左侧常驻一条 6–8 个图标的竖栏（阅读 / 记忆 / 笔记 / 词库 / 影音 / 设置），但从认知负荷理论看，这种设计制造了严重的**空间割裂感**：

1. **视觉噪音常驻**：当你只想安静读完一段 [[Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)]] 时，左侧的菜单和红点一直在消耗前额叶抑制干扰的能量。
2. **伪平行层级**：「设置」和「阅读」被摆在同一层级，仿佛调参数和学习一样重要。
3. **学流重构**：Lectio 改为直接进入学习画布，把资料库变成 \`⌘\\\` 按需呼出的抽屉，把「精读 → 复习 → 词库」收拢进顶部极简导航栏，让工具退居幕后。`,
    },
    {
      title: 'NYU 心灵哲学双壁：Nagel 的蝙蝠与 Chalmers 的困难问题',
      topicKey: 'nyu-chalmers-hard-problem',
      tags: 'NYU分析哲学, 意识研究, 读书笔记',
      body: `# NYU 心灵哲学双壁：Nagel 的蝙蝠与 Chalmers 的困难问题

把 [[Thomas Nagel (NYU) — What Is It Like to Be a Bat? (1974)]] 与 [[David J. Chalmers (NYU) — Facing Up to the Problem of Consciousness (1995)]] 放在一起对照读，会立刻看清分析哲学推进问题的精密方式：

- **Nagel（1974）提出直觉钉子**：用蝙蝠回声定位指出「主观视角（what it is like）」无法被朝向“无视角客观性”的还原论吞并。
- **Chalmers（1995）完成结构解剖**：把所有可归结为结构与功能的认知机制划为“简单问题”，把“为何功能运转伴随着主观体验（qualia）”精准分离为“困难问题”，并提出信息双面论（Double-Aspect Theory of Information）作为非还原科学纲领。

阅读这两篇论文时，推荐严格套用 [[Jim Pryor (NYU) — Guidelines on Reading & Reconstructing Analytic Philosophy]] 的三遍重构法。`,
    },
  ],
  vocab: [
    {
      lemma: 'externalism',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '外在论（认为心智内容或认知过程不只局限于颅骨之内，而是部分由外部环境构成）',
      note: 'Clark & Chalmers 区分语义外在论与“主动外在论（active externalism）”',
      sentence: 'We advocate a very different sort of active externalism, based on the active role of the environment in driving cognitive processes.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'epistemic',
      lang: 'en',
      status: 'learning',
      level: 1,
      meaning: '认识论的；旨在获取或辅助认知信息的',
      note: 'epistemic action = 认识性动作（如旋转拼图、列草稿以减轻大脑负荷）',
      sentence: 'In such cases, pressing the rotate button or rearranging Scrabble tiles is not merely pragmatic action; it is epistemic action.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'dispositional',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '倾向性的；潜在储存的（非当前正浮现在意识中的信念）',
      note: '对比 occurrent belief（当前正在想的信念）',
      sentence: 'Clearly, Inga had the dispositional belief that the museum is on 53rd Street even before she consulted her biological memory.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'parity',
      lang: 'en',
      status: 'learning',
      level: 3,
      meaning: '等价性；对等原则',
      note: 'Parity Principle 是《延展心灵》全篇的论证核心',
      sentence: 'This motivates our Parity Principle: if a part of the world functions as a cognitive process, it is part of the cognitive process.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'scaffolding',
      lang: 'en',
      status: 'learning',
      level: 3,
      meaning: '脚手架；认知支架（支撑复杂思维的外部工具或结构）',
      note: '认知科学与教育心理学高频核心词',
      sentence: 'External artifacts serve as cognitive scaffolding that dramatically lowers internal memory bottlenecks.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'retrievability',
      lang: 'en',
      status: 'learning',
      level: 3,
      meaning: '可提取性；随时调取的能力',
      note: '同时是 FSRS/DSR 记忆模型中的 R 指标与 Trust-and-Glue 条件之一',
      sentence: 'Easy retrievability: Information contained in the resource is easily accessible as and when required.',
      topicKey: 'nyu-extended-mind',
    },
    {
      lemma: 'intractable',
      lang: 'en',
      status: 'learning',
      level: 1,
      meaning: '棘手的；极难驾驭或解决的',
      note: 'Nagel 开篇第一句核心动词性形容词',
      sentence: 'Consciousness is what makes the mind-body problem really intractable.',
      topicKey: 'nyu-nagel-bat',
    },
    {
      lemma: 'reductionism',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '还原论（主张高层现象可完全由底层物理或功能机制解释）',
      note: '分析哲学与科学哲学高频术语',
      sentence: 'The recent wave of reductionist euphoria has produced several analyses designed to explain the possibility of reductionism.',
      topicKey: 'nyu-nagel-bat',
    },
    {
      lemma: 'phenomenal',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '现象的；主观第一人称体验层面的',
      note: '哲学语境中指“主观感受性”，而非日常英语的“惊人的”',
      sentence: 'We may call this the subjective character of experience (or phenomenal consciousness).',
      topicKey: 'nyu-nagel-bat',
    },
    {
      lemma: 'qualia',
      lang: 'en',
      status: 'learning',
      level: 1,
      meaning: '感质（复数，单数 quale；红的质感、疼痛的尖锐感等主观体验特质）',
      note: '心灵哲学中“困难问题”的聚焦对象',
      sentence: 'This subjective aspect is experience: the felt quality of redness, the dark quality of a cello note, the sharp stab of pain—what philosophers call qualia.',
      topicKey: 'nyu-chalmers-hard-problem',
    },
    {
      lemma: 'supervenience',
      lang: 'en',
      status: 'learning',
      level: 1,
      meaning: '随附性（若 A 随附于 B，则 B 不变时 A 不可能发生变化）',
      note: 'logical supervenience vs. natural supervenience',
      sentence: 'Because consciousness does not logically follow from physical structure and function alone, it fails to exhibit logical supervenience on the physical.',
      topicKey: 'nyu-chalmers-hard-problem',
    },
    {
      lemma: 'inference',
      lang: 'en',
      status: 'learning',
      level: 3,
      meaning: '推论；推理步骤（从前提过渡到结论的逻辑过程）',
      note: '分析哲学论文重构核心词',
      sentence: 'Philosophy papers are dense networks of arguments—chains of premises designed to support a specific conclusion through deductive or inductive inference.',
      topicKey: 'nyu-pryor-reading',
    },
    {
      lemma: 'counterexample',
      lang: 'en',
      status: 'learning',
      level: 2,
      meaning: '反例（证明某一普遍命题或定义不成立的具体或假想案例）',
      note: '分析哲学批判论证最锋利的武器',
      sentence: 'Construct a counterexample: Can you design a sharp hypothetical case where the author\'s definition or rule produces an absurd result?',
      topicKey: 'nyu-pryor-reading',
    },
    {
      lemma: 'consolidation',
      lang: 'en',
      status: 'learning',
      level: 3,
      meaning: '（记忆的）巩固过程（从短期海马体缓存转化为长期皮层网络）',
      note: '睡眠与间隔重复的神经生理基础',
      sentence: 'Extract the confusing claim as a focused card or question, pause, let your brain perform offline consolidation, and return tomorrow.',
      topicKey: 'nyu-pryor-reading',
    },
  ],
};

export const LECTIO_TEXTBOOK = SYMBIOTE_TEXTBOOK;
