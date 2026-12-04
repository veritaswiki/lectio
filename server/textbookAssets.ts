import type { ReviewRating } from '../shared/types.ts';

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

export const TEXTBOOK_EXTRACTS: TextbookExtractSeed[] = [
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
];

export const TEXTBOOK_CARDS: TextbookCardSeed[] = [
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
];

export const TEXTBOOK_NOTES: TextbookNoteSeed[] = [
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
];

export const TEXTBOOK_VOCAB: TextbookVocabSeed[] = [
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
];
