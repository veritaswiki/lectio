import type { VocabDictHint } from './types.ts';
import { detectLanguage, normalizeWord } from './vocab.ts';

interface DictEntry {
  pos: string;
  phonetic?: string;
  glosses: string[];
  lang: string;
}

const IRREGULAR_LEMMAS: Record<string, string> = {
  went: 'go', gone: 'go', goes: 'go', thought: 'think', built: 'build',
  written: 'write', wrote: 'write', spoken: 'speak', spoke: 'speak',
  known: 'know', knew: 'know', taken: 'take', took: 'take',
  driven: 'drive', drove: 'drive', given: 'give', gave: 'give',
  seen: 'see', saw: 'see', done: 'do', did: 'do', made: 'make',
  found: 'find', held: 'hold', kept: 'keep', left: 'leave', lost: 'lose',
  meant: 'mean', met: 'meet', paid: 'pay', ran: 'run', said: 'say',
  sent: 'send', shown: 'show', slept: 'sleep', spent: 'spend', stood: 'stand',
  taught: 'teach', told: 'tell', understood: 'understand', won: 'win',
  forgotten: 'forget', forgot: 'forget', chosen: 'choose', chose: 'choose',
  broken: 'break', broke: 'break', fallen: 'fall', fell: 'fall',
  grown: 'grow', grew: 'grow', drawn: 'draw', drew: 'draw',
  hidden: 'hide', hid: 'hide', begun: 'begin', began: 'begin',
  felt: 'feel', led: 'lead', children: 'child', men: 'man', women: 'woman',
  mice: 'mouse', phenomena: 'phenomenon', criteria: 'criterion',
  hypotheses: 'hypothesis', analyses: 'analysis', syntheses: 'synthesis',
  indices: 'index', matrices: 'matrix', vertices: 'vertex',
};

/** 紧凑离线词库：每项 `lang|headword|pos|phonetic|gloss1;gloss2`，行内支持 ` || ` 分隔 */
const RAW_DICT_LINES = `
en|anki|n.|/ˈɑːŋki/|Anki 间隔重复闪卡系统;暗记（源自日语「暗記」） || en|metal|n.|/ˈmetl/|Apple Metal GPU 加速计算框架;金属
en|rwkv|n.|/ˌɑːr.dʌbəljuː.keɪˈviː/|RWKV 线性注意力循环神经网络架构;连续时间序列建模引擎 || en|fsrs|n.|/ˌef.es.ɑːrˈes/|自由间隔重复调度算法（Free Spaced Repetition Scheduler）
en|incremental|adj.|/ˌɪŋkrəˈmentl/|渐进的;增量的;逐步累积的
en|reading|n.|/ˈriːdɪŋ/|阅读;研读;读数 || en|read|v.|/riːd/|阅读;解读;读取 || en|memory|n.|/ˈmeməri/|记忆;记忆力;内存
en|recall|n./v.|/rɪˈkɔːl/|回忆;检索提取;回想 || en|retention|n.|/rɪˈtenʃn/|记忆保留率;保持;留存
en|retrievability|n.|/rɪˌtriːvəˈbɪləti/|可提取性（FSRS 核心指标 R：当下成功回忆的概率） || en|retrievable|adj.|/rɪˈtriːvəbl/|可检索的;可提取的
en|retrieve|v.|/rɪˈtriːv/|检索;提取（记忆/数据）;找回 || en|stability|n.|/stəˈbɪləti/|记忆稳定性（S：保留率衰减至 90% 所需天数）;稳固性
en|stable|adj.|/ˈsteɪbl/|稳定的;稳固的 || en|difficulty|n.|/ˈdɪfɪkəlti/|难度（D：材料本身的记忆阻力）;困难
en|interval|n.|/ˈɪntərvl/|复习间隔;时间区间;间距 || en|spaced|adj.|/speɪst/|间隔排布的;分时段进行的 || en|space|n./v.|/speɪs/|空间;间隔;分隔开
en|repetition|n.|/ˌrepəˈtɪʃn/|重复;反复练习;复现 || en|repeat|v.|/rɪˈpiːt/|重复;复述;重做
en|schedule|v./n.|/ˈskedʒuːl/|排期调度;安排时间;日程表 || en|scheduler|n.|/ˈskedʒuːlər/|调度器;排程算法 || en|algorithm|n.|/ˈælɡərɪðəm/|算法;计算规程
en|forgetting|n.|/fərˈɡetɪŋ/|遗忘;记忆消退 || en|forget|v.|/fərˈɡet/|遗忘;忘记 || en|curve|n.|/kɜːrv/|曲线（如遗忘曲线）;弧线
en|lapse|n./v.|/læps/|遗忘失误（已掌握卡片再次答错）;流逝 || en|review|n./v.|/rɪˈvjuː/|复习;回顾;审阅
en|extract|n./v.|/ˈekstrækt/|渐进阅读摘录片段;提炼;抽取 || en|cloze|n.|/kloʊz/|挖空测验（完形填空卡）
en|context|n.|/ˈkɒntekst/|上下文;语境;背景脉络 || en|atomic|adj.|/əˈtɒmɪk/|原子化的（不可再拆的单一概念）;微粒的
en|note|n./v.|/noʊt/|笔记;注解;留意到 || en|concept|n.|/ˈkɒnsept/|概念;观念;抽象范畴
en|heuristic|n./adj.|/hjʊˈrɪstɪk/|启发式方法;经验法则;启发式的 || en|cognitive|adj.|/ˈkɒɡnətɪv/|认知的;心智加工的
en|cognition|n.|/kɒɡˈnɪʃn/|认知;认识过程 || en|load|n./v.|/loʊd/|负荷（如认知负荷）;装载;加载 || en|attention|n.|/əˈtenʃn/|注意力;注意机制
en|projection|n.|/prəˈdʒekʃn/|投射（心理防御机制）;预测推演;投影 || en|project|v./n.|/prəˈdʒekt/|投射;预估;项目
en|regression|n.|/rɪˈɡreʃn/|退行（心理防御机制）;回归分析;倒退 || en|regress|v.|/rɪˈɡres/|退行;倒退;回归
en|defense|n.|/dɪˈfens/|防御（如自我防御机制）;防卫 || en|mechanism|n.|/ˈmekənɪzəm/|机制;机理;机械装置
en|ego|n.|/ˈiːɡoʊ/|自我（精神分析中的现实调节核心）;自尊 || en|superego|n.|/ˌsuːpərˈiːɡoʊ/|超我（内化的道德规范与理想标准）
en|id|n.|/ɪd/|本我（潜意识的原始本能冲动） || en|unconscious|adj./n.|/ʌnˈkɒnʃəs/|潜意识的;无意识 || en|conscious|adj.|/ˈkɒnʃəs/|有意识的;自觉的
en|sublimation|n.|/ˌsʌblɪˈmeɪʃn/|升华（把本能冲动转化为建设性创造） || en|displacement|n.|/dɪsˈpleɪsmənt/|移置/置换（将情感转移到替代对象）;位移
en|displace|v.|/dɪsˈpleɪs/|移置;取代;迫使离开 || en|denial|n.|/dɪˈnaɪəl/|否认（拒绝承认痛苦现实的防御机制） || en|deny|v.|/dɪˈnaɪ/|否认;拒绝
en|rationalization|n.|/ˌræʃnələˈzeɪʃn/|合理化（用看似合理的借口掩盖真实动机） || en|rationalize|v.|/ˈræʃnəlaɪz/|使合理化;自圆其说
en|affect|n./v.|/ˈæfekt/|情感体验/情绪反应（心理学）;影响 || en|behavior|n.|/bɪˈheɪvjər/|行为;举止;表现特性
en|dynamic|adj./n.|/daɪˈnæmɪk/|动态的;精神动力学的;内在动力 || en|predict|v.|/prɪˈdɪkt/|预测;预言;推算 || en|prediction|n.|/prɪˈdɪkʃn/|预测结果;预估
en|model|n./v.|/ˈmɒdl/|模型;建模;范例 || en|architecture|n.|/ˈɑːrkɪtektʃər/|系统架构;体系结构;建筑学
en|latency|n.|/ˈleɪtnsi/|延迟;响应潜伏期 || en|kernel|n.|/ˈkɜːrnl/|计算内核（GPU/系统核心算子）;核心要义
en|state|n./v.|/steɪt/|状态（如递归隐藏状态）;陈述 || en|layer|n.|/ˈleɪər/|层;网络层级;层次
en|coupling|n.|/ˈkʌplɪŋ/|耦合;联动关系 || en|couple|v./n.|/ˈkʌpl/|耦合;连接;一对
en|checkpoint|n.|/ˈtʃekpɔɪnt/|检查点（状态持久化快照）;核验点 || en|snapshot|n.|/ˈsnæpʃɒt/|快照;瞬时全量状态
en|index|n./v.|/ˈɪndeks/|索引;指标;为…建立索引 || en|vector|n.|/ˈvektər/|向量;矢量;载体 || en|token|n.|/ˈtoʊkən/|词元（分词最小单位）;标记
en|gradient|n.|/ˈɡreɪdiənt/|梯度;斜率变化率 || en|entropy|n.|/ˈentrəpi/|熵;不确定性度量;无序度
en|hypothesis|n.|/haɪˈpɒθəsɪs/|假说;待验假设 || en|empirical|adj.|/ɪmˈpɪrɪkl/|经验主义的;实证的
en|paradigm|n.|/ˈpærədaɪm/|范式;理论框架;典范 || en|synthesis|n.|/ˈsɪnθəsɪs/|综合;合题;融会贯通
en|distill|v.|/dɪˈstɪl/|蒸馏提炼（去粗取精浓缩知识） || en|distillation|n.|/ˌdɪstɪˈleɪʃn/|渐进蒸馏;提炼精华
en|anchor|n./v.|/ˈæŋkər/|锚点;将…稳固锚定于 || en|cascade|n./v.|/kæˈskeɪd/|级联反应;层叠传递 || en|ripple|n./v.|/ˈrɪpl/|涟漪（跨卡片状态联动偏移）;波纹
en|horizon|n.|/həˈraɪzn/|时间推演跨度;视野地平线 || en|threshold|n.|/ˈθreʃhoʊld/|阈值;临界点;门槛
en|autonomous|adj.|/ɔːˈtɒnəməs/|自主的;自治的 || en|implicit|adj.|/ɪmˈplɪsɪt/|隐式的;内隐的;含蓄的 || en|explicit|adj.|/ɪkˈsplɪsɪt/|显式的;外显的;明确清晰的
en|intrinsic|adj.|/ɪnˈtrɪnzɪk/|内在的;固有的;本质的 || en|extrinsic|adj.|/ɪkˈstrɪnzɪk/|外在的;外部驱动的
en|ephemeral|adj.|/ɪˈfemərəl/|短暂的;转瞬即逝的;非持久的 || en|persistent|adj.|/pərˈsɪstənt/|持久化的;持续不退的;执着的
en|immutable|adj.|/ɪˈmjuːtəbl/|不可变的;恒定的 || en|idempotent|adj.|/ˌaɪdemˈpoʊtənt/|幂等的（重复执行结果完全一致）
en|invariant|n./adj.|/ɪnˈveəriənt/|不变量;恒定不变的 || en|serialize|v.|/ˈsɪəriəlaɪz/|序列化（转为可存储字节/文本流）
en|parse|v.|/pɑːrs/|语法解析;拆解分析 || en|render|v.|/ˈrendər/|渲染绘制;呈现;致使
en|priority|n.|/praɪˈɒrəti/|优先级;优先事项 || en|factor|n.|/ˈfæktər/|因子/乘子（如 A-Factor）;要素 || en|queue|n./v.|/kjuː/|队列;排队等待处理
en|topic|n.|/ˈtɒpɪk/|主题文章;课题;论题 || en|bookmark|n./v.|/ˈbʊkmɑːrk/|书签（阅读断点）;标记位置
en|principle|n.|/ˈprɪnsəpl/|原则;原理;基本定律 || en|minimum|n./adj.|/ˈmɪnɪməm/|最小量;最低限度的 || en|information|n.|/ˌɪnfərˈmeɪʃn/|信息;资料
en|trajectory|n.|/trəˈdʒektəri/|轨迹;演化路径 || en|breadcrumb|n.|/ˈbredkrʌm/|面包屑路径（上下文层级导航）
en|avalanche|n.|/ˈævəlæntʃ/|雪崩（如到期卡片堆积雪崩） || en|sequence|n.|/ˈsiːkwəns/|序列;先后次序 || en|recursive|adj.|/rɪˈkɜːrsɪv/|递归的;循环自相似的
en|probability|n.|/ˌprɒbəˈbɪləti/|概率;可能性 || en|slope|n.|/sloʊp/|斜率;衰减坡度 || en|sibling|n.|/ˈsɪblɪŋ/|同源兄弟节点/兄弟卡片
en|offset|n./v.|/ˈɒfset/|偏移量;抵消 || en|workflow|n.|/ˈwɜːrkfloʊ/|工作流;作业闭环
en|consolidation|n.|/kənˌsɒlɪˈdeɪʃn/|记忆巩固（短期痕迹转化为长期连接）;整合 || en|consolidate|v.|/kənˈsɒlɪdeɪt/|巩固;整合强化
en|encoding|n.|/ɪnˈkoʊdɪŋ/|编码（信息写入记忆表征） || en|encode|v.|/ɪnˈkoʊd/|编码;表征转换
en|interference|n.|/ˌɪntərˈfɪərəns/|干扰效应（前摄/倒摄记忆混淆） || en|priming|n.|/ˈpraɪmɪŋ/|启动效应 || en|chunking|n.|/ˈtʃʌŋkɪŋ/|组块化
en|metacognition|n.|/ˌmetəkɒɡˈnɪʃn/|元认知（对自身认知与记忆状态的觉察） || en|episodic|adj.|/ˌepɪˈsɒdɪk/|情景的（如情景记忆）;片段式的
en|semantic|adj.|/sɪˈmæntɪk/|语义的（如语义记忆网络） || en|procedural|adj.|/prəˈsiːdʒərəl/|程序性的（技能与肌肉记忆）
en|declarative|adj.|/dɪˈklærətɪv/|陈述性的（可言传的事实与概念记忆） || en|hippocampus|n.|/ˌhɪpəˈkæmpəs/|海马体（记忆巩固中枢）
en|cortex|n.|/ˈkɔːrteks/|大脑皮层;外皮 || en|plasticity|n.|/plæˈstɪsəti/|神经可塑性 || en|synapse|n.|/ˈsɪnæps/|突触（神经元间信号接点）
en|salience|n.|/ˈseɪliəns/|显著性;突出重要度 || en|salient|adj.|/ˈseɪliənt/|显著的;核心突出的
en|transference|n.|/trænsˈfɜːrəns/|移情（把早年关系模式投向当下对象） || en|ambivalence|n.|/æmˈbɪvələns/|矛盾情感（趋避同时并存）
en|repression|n.|/rɪˈpreʃn/|压抑（将冲突冲动排斥到潜意识之外） || en|repress|v.|/rɪˈpres/|压抑;克制
en|trauma|n.|/ˈtrɔːmə/|心理创伤;重创 || en|catharsis|n.|/kəˈθɑːrsɪs/|宣泄;情感净化 || en|attachment|n.|/əˈtætʃmənt/|依恋关系;附着
en|inference|n.|/ˈɪnfərəns/|推理（模型前向推断/逻辑推论） || en|infer|v.|/ɪnˈfɜːr/|推断;推论出
en|tensor|n.|/ˈtensər/|张量（多维数组表征） || en|matrix|n.|/ˈmeɪtrɪks/|矩阵;母体环境 || en|embedding|n.|/ɪmˈbedɪŋ/|向量嵌入表征;内嵌
en|embed|v.|/ɪmˈbed/|嵌入;深植于 || en|recurrent|adj.|/rɪˈkɜːrənt/|循环的（如循环神经网络）;反复出现的
en|parameter|n.|/pəˈræmɪtər/|参数;参量边界 || en|convergence|n.|/kənˈvɜːrdʒəns/|收敛;汇合趋同 || en|converge|v.|/kənˈvɜːrdʒ/|收敛;汇聚
en|divergence|n.|/daɪˈvɜːrdʒəns/|发散;分歧偏离 || en|optimization|n.|/ˌɒptɪmaɪˈzeɪʃn/|最优化;调优 || en|optimize|v.|/ˈɒptɪmaɪz/|优化
en|stochastic|adj.|/stəˈkæstɪk/|随机过程的;概率性的 || en|deterministic|adj.|/dɪˌtɜːrmɪˈnɪstɪk/|确定性的（同输入必得同输出）
en|asynchronous|adj.|/eɪˈsɪŋkrənəs/|异步的;非阻塞并发的 || en|concurrency|n.|/kənˈkɜːrənsi/|并发执行;同时发生
en|throughput|n.|/ˈθruːpʊt/|吞吐量;单位时间处理量 || en|cache|n./v.|/kæʃ/|高速缓存;暂存复用 || en|mutation|n.|/mjuːˈteɪʃn/|状态变更;突变
en|reconcile|v.|/ˈrekənsaɪl/|对齐调和（如段落身份与状态对齐）;和解 || en|hydration|n.|/haɪˈdreɪʃn/|状态水合（从快照恢复内存状态）
en|migration|n.|/maɪˈɡreɪʃn/|数据库结构迁移;迁徙 || en|schema|n.|/ˈskiːmə/|数据模式/表结构;认知图式
en|transaction|n.|/trænˈzækʃn/|原子事务;交易处理 || en|telemetry|n.|/təˈlemətri/|遥测指标;运行状态采集
en|granularity|n.|/ˌɡrænjəˈlærəti/|颗粒度（拆解细密程度） || en|isomorphic|adj.|/ˌaɪsəˈmɔːrfɪk/|同构的（前后端共用同一套逻辑模型）
en|abstraction|n.|/æbˈstrækʃn/|抽象层;概念提纯 || en|modular|adj.|/ˈmɒdʒələr/|模块化的;可组合拆装的
en|orthogonal|adj.|/ɔːrˈθɒɡənl/|正交的（职责彼此独立互不干扰） || en|canonical|adj.|/kəˈnɒnɪkl/|规范标准的;权威经典的
en|taxonomy|n.|/tækˈsɒnəmi/|分类体系;分类学 || en|ontology|n.|/ɒnˈtɒlədʒi/|本体论;概念实体关系网 || en|epistemology|n.|/ɪˌpɪstəˈmɒlədʒi/|认识论
en|phenomenon|n.|/fəˈnɒmɪnən/|现象;可观测事实 || en|criterion|n.|/kraɪˈtɪəriən/|判据;评判标准 || en|anomaly|n.|/əˈnɒməli/|异常值;反常现象
en|correlation|n.|/ˌkɒrəˈleɪʃn/|相关性;关联度 || en|causality|n.|/kɔːˈzæləti/|因果关系;因果律
en|axiom|n.|/ˈæksiəm/|公理;不证自明的前提 || en|theorem|n.|/ˈθɪərəm/|定理;严密推证命题 || en|lemma|n.|/ˈlemə/|词典原形（词条基准形）;引理
en|premise|n.|/ˈpremɪs/|前提假设;立论根据 || en|ambiguity|n.|/ˌæmbɪˈɡjuːəti/|歧义;模棱两可 || en|ambiguous|adj.|/æmˈbɪɡjuəs/|含糊不清的;有歧义的
en|coherence|n.|/koʊˈhɪərəns/|连贯性;逻辑自洽 || en|coherent|adj.|/koʊˈhɪərənt/|连贯一致的;条理清晰的
en|ubiquitous|adj.|/juːˈbɪkwɪtəs/|无处不在的;普遍存在的 || en|pragmatic|adj.|/præɡˈmætɪk/|务实的;实用主义的
en|arbitrary|adj.|/ˈɑːrbɪtreri/|任意武断的;随意的 || en|inherent|adj.|/ɪnˈhɪərənt/|内在固有的;与生俱来的
en|plausible|adj.|/ˈplɔːzəbl/|合乎情理的;貌似可信的 || en|rigorous|adj.|/ˈrɪɡərəs/|严谨周密的;严苛的
en|nuance|n.|/ˈnuːɑːns/|细微差别;微妙层次 || en|paradox|n.|/ˈpærədɒks/|悖论;似非而是的隽语 || en|bottleneck|n.|/ˈbɒtlnek/|性能瓶颈;制约关卡
en|leverage|v./n.|/ˈlevərɪdʒ/|撬动利用;杠杆支点 || en|mitigate|v.|/ˈmɪtɪɡeɪt/|缓解;减轻负面影响 || en|scrutinize|v.|/ˈskruːtənaɪz/|细致审视;严密推敲
en|corroborate|v.|/kəˈrɒbəreɪt/|佐证;以新证据印证 || en|refute|v.|/rɪˈfjuːt/|反驳;证伪推翻 || en|elucidate|v.|/ɪˈluːsɪdeɪt/|阐明;把复杂机理讲透
en|articulate|v./adj.|/ɑːrˈtɪkjuleɪt/|清晰表达;逻辑清楚的 || en|juxtapose|v.|/ˌdʒʌkstəˈpoʊz/|并置对照 || en|extrapolate|v.|/ɪkˈstræpəleɪt/|外推预测
en|calibrate|v.|/ˈkælɪbreɪt/|校准;标定误差 || en|attenuate|v.|/əˈtenjueɪt/|衰减;削弱信号强度 || en|amplify|v.|/ˈæmplɪfaɪ/|放大;增强效应
en|propagate|v.|/ˈprɒpəɡeɪt/|传播;传导扩散 || en|accumulate|v.|/əˈkjuːmjəleɪt/|累积;积聚 || en|fluctuate|v.|/ˈflʌktʃueɪt/|波动;上下起伏
en|underpin|v.|/ˌʌndərˈpɪn/|构成…的理论基石;支撑 || en|supersede|v.|/ˌsuːpərˈsiːd/|取代;淘汰旧方案
en|quartz|n.|/kwɔːrts/|石英;水晶晶体 || en|zephyr|n.|/ˈzefər/|和风;轻柔微风 || en|study|v./n.|/ˈstʌdi/|学习;研究;研习
en|stop|v./n.|/stɒp/|停止;中断;停顿点 || en|go|v.|/ɡoʊ/|前往;进行;运转 || en|think|v.|/θɪŋk/|思考;认为;推想
en|build|v.|/bɪld/|构建;建立;编译打包 || en|write|v.|/raɪt/|书写;写入;撰稿 || en|speak|v.|/spiːk/|说;讲某种语言;发言
en|know|v.|/noʊ/|知道;认识;掌握 || en|take|v.|/teɪk/|采取;拿取;耗费 || en|drive|v./n.|/draɪv/|驱动;驱力（精神分析本能驱力）
en|spaced repetition|phr.||间隔重复：在记忆即将衰减时精准复习的长期记忆法 || en|incremental reading|phr.||渐进阅读：分优先级交错阅读、摘录与制卡的知识内化闭环
en|cognitive load|phr.||认知负荷：工作记忆在同一时刻承受的信息加工总量 || en|working memory|phr.||工作记忆：负责临时保持与操作信息的有限容量心智工作台
en|forgetting curve|phr.||遗忘曲线：记忆可提取性随时间呈指数或幂律衰减的规律 || en|defense mechanism|phr.||心理防御机制：自我为缓解冲突与焦虑而无意识采取的保护策略
en|minimum information principle|phr.||最小信息原则：每张闪卡只检验一个不可再分的原子判断
fr|mémoire|n.f.|/me.mwaʁ/|记忆;回忆;存储器 || fr|lecture|n.f.|/lɛk.tyʁ/|阅读;研读 || fr|apprentissage|n.m.|/a.pʁɑ̃.ti.saʒ/|学习;习得过程
fr|répétition|n.f.|/ʁe.pe.ti.sjɔ̃/|重复;复现练习 || fr|connaissance|n.f.|/kɔ.nɛ.sɑ̃s/|知识;认识;认知
es|tiempo|n.m.|/ˈtjempo/|时间;时期;光阴 || es|memoria|n.f.|/meˈmoɾja/|记忆;记忆力 || es|lectura|n.f.|/lekˈtuɾa/|阅读;读物
es|aprendizaje|n.m.|/apɾendiˈsaxe/|学习;掌握 || de|gedächtnis|n.|/ɡəˈdɛçtnɪs/|记忆力;记忆系统 || de|wiederholung|n.f.|/viːdɐˈhoːlʊŋ/|重复;复习巩固
ja|記憶|名|/きおく/|记忆;脑海留存的印象与知识 || ja|学習|名·サ変|/がくしゅう/|学习;研习训练 || ja|反復|名·サ変|/はんぷく/|反复;多次重复强化
ja|間隔|名|/かんかく/|时间间隔;间距 || ja|忘却|名·サ変|/ぼうきゃく/|遗忘;记忆消退 || ja|定着|名·サ変|/ていちゃく/|扎根稳固;长期记忆定型
ko|기억|명|/ki.ʌk/|记忆;回忆 || ko|학습|명|/hak.sɯp/|学习;习得 || ru|память|сущ.|/ˈpamʲɪtʲ/|记忆;内存 || zh|记忆|名|jì yì|保持并再现过往经验与知识的心理过程
`;

let _dictCache: Map<string, DictEntry> | null = null;

function getDict(): Map<string, DictEntry> {
  if (_dictCache) return _dictCache;
  const map = new Map<string, DictEntry>();
  for (const entryRaw of RAW_DICT_LINES.trim().split(/\n|\s*\|\|\s*/)) {
    const [lang, head, pos, phonetic, glossRaw] = entryRaw.trim().split('|');
    if (!lang || !head || !glossRaw) continue;
    map.set(normalizeWord(head), {
      pos: pos || '',
      phonetic: phonetic || undefined,
      glosses: glossRaw.split(';').filter(Boolean),
      lang,
    });
  }
  _dictCache = map;
  return map;
}

function canRestoreSilentE(stem: string): boolean {
  if (stem.length < 3) return false;
  if (/[bcdfghjklmnpqrstvwxz]l$/.test(stem)) return true;
  if (/[cgsvz]$/.test(stem)) return true;
  return /(?:^|[^aeiou])[aeiou][bdfgklmnprstvz]$/.test(stem);
}

/** 英语轻量词形还原：按优先级返回候选原形词干（不依赖外部词库，前后端通用）。 */
export function stemEnglish(normalized: string): string[] {
  const word = normalizeWord(normalized);
  if (!word || word.length < 3 || !/^[a-z][a-z'-]*$/.test(word)) return [];

  const out: string[] = [];
  const push = (cand: string) => {
    if (cand.length >= 2 && cand !== word && !out.includes(cand)) out.push(cand);
  };

  const irregular = IRREGULAR_LEMMAS[word];
  if (irregular) push(irregular);

  if (word.endsWith('ability') && word.length > 8) {
    const stem = word.slice(0, -7);
    push(`${stem}able`);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  } else if (word.endsWith('ibility') && word.length > 8) {
    const stem = word.slice(0, -7);
    push(`${stem}ible`);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  }

  if (word.endsWith('ies') && word.length > 4) {
    push(`${word.slice(0, -3)}y`);
  } else if (/(?:ches|shes|xes|zes|sses)$/.test(word) && word.length > 4) {
    push(word.slice(0, -2));
  } else if (word.endsWith('ves') && word.length > 4) {
    if (/^(?:lea|hal|wol|sel|cal|kni|wi|li)ves$/.test(word)) {
      push(`${word.slice(0, -3)}f`);
      push(`${word.slice(0, -3)}fe`);
    }
    push(word.slice(0, -1));
  } else if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word) && word.length > 3) {
    push(word.slice(0, -1));
  }

  if (word.endsWith('ied') && word.length > 4) {
    push(`${word.slice(0, -3)}y`);
  } else if (/([bcdfghjklmnpqrstvwxz])\1ed$/.test(word) && !/[lsfz]ed$/.test(word)) {
    push(word.slice(0, -3));
  } else if (word.endsWith('ed') && word.length > 3) {
    const stem = word.slice(0, -2);
    if (canRestoreSilentE(stem)) {
      push(`${stem}e`);
      if (getDict().has(word)) out.push(word);
      push(stem);
    } else {
      push(stem);
    }
  }

  if (/([bcdfghjklmnpqrstvwxz])\1ing$/.test(word) && !/[lsfz]ing$/.test(word)) {
    push(word.slice(0, -4));
  } else if (word.endsWith('ying') && word.length > 4) {
    push(word.slice(0, -3));
    if (word.length > 5) push(`${word.slice(0, -4)}ie`);
  } else if (word.endsWith('ing') && word.length > 4) {
    const stem = word.slice(0, -3);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  }

  if (word.endsWith('ation') && word.length > 7) {
    const stem = word.slice(0, -5);
    push(`${stem}ate`);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  } else if (/(?:tion|sion)$/.test(word) && word.length > 6) {
    const stem = word.slice(0, -4);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  } else if (word.endsWith('ment') && word.length > 6) {
    const stem = word.slice(0, -4);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  } else if (word.endsWith('ness') && word.length > 6) {
    push(word.endsWith('iness') ? `${word.slice(0, -5)}y` : word.slice(0, -4));
  } else if (word.endsWith('ally') && word.length > 6) {
    push(`${word.slice(0, -4)}al`);
  } else if (word.endsWith('ily') && word.length > 5) {
    push(`${word.slice(0, -3)}y`);
  } else if (word.endsWith('ly') && word.length > 4) {
    push(word.slice(0, -2));
  } else if (/(?:able|ible)$/.test(word) && word.length > 6) {
    const stem = word.slice(0, -4);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  } else if (word.endsWith('er') && word.length > 5) {
    const stem = word.slice(0, -2);
    if (canRestoreSilentE(stem)) push(`${stem}e`);
    push(stem);
  }

  return out;
}

const PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['counter', '反向/对抗'], ['inter', '相互/之间'], ['trans', '跨越/转换'], ['super', '超/上层'],
  ['under', '不足/在下'], ['hyper', '超常/高维'], ['micro', '微观/细小'], ['multi', '多重/多维'],
  ['over', '过度/越过'], ['meta', '元/超越'], ['auto', '自动/自主'], ['post', '后/之后'],
  ['anti', '反/抗衡'], ['semi', '半/部分'], ['non', '非/不'], ['pre', '预先/在前'],
  ['sub', '次级/潜层'], ['con', '共同/聚合'], ['com', '共同/聚合'], ['dis', '分离/否定'],
  ['mis', '误/偏差'], ['out', '超越/向外'], ['un', '否定/逆转'], ['re', '重新/反复'],
  ['de', '去除/逆向'], ['co', '共同/协同'], ['bi', '双/二元'], ['in', '内/否定'], ['im', '内/否定'],
];

const SUFFIXES: ReadonlyArray<readonly [string, string, string]> = [
  ['ability', '名词·可…性', 'n.'], ['ibility', '名词·可…性', 'n.'],
  ['ization', '名词·…化过程', 'n.'], ['isation', '名词·…化过程', 'n.'],
  ['ology', '学科/理论体系', 'n.'], ['ition', '名词·过程/状态', 'n.'],
  ['ation', '名词·行为/结果', 'n.'], ['tion', '名词·过程/状态', 'n.'],
  ['sion', '名词·过程/状态', 'n.'], ['ment', '名词·结果/行为', 'n.'],
  ['ness', '名词·性质/状态', 'n.'], ['ence', '名词·性质/状态', 'n.'],
  ['ance', '名词·性质/状态', 'n.'], ['able', '形容词·可…的', 'adj.'],
  ['ible', '形容词·可…的', 'adj.'], ['less', '形容词·无…的', 'adj.'],
  ['ious', '形容词·具…特征', 'adj.'], ['ous', '形容词·充满…的', 'adj.'],
  ['ive', '形容词·具…倾向', 'adj.'], ['ize', '动词·使…化', 'v.'],
  ['ise', '动词·使…化', 'v.'], ['ist', '名词·研究者/主义者', 'n.'],
  ['ism', '名词·学说/机制', 'n.'], ['al', '形容词', 'adj.'],
  ['ic', '形容词·…学的', 'adj.'], ['ly', '副词', 'adv.'],
];

function matchAffixes(word: string): { note: string; pos?: string } | null {
  if (word.length < 6 || !/^[a-z]+$/.test(word)) return null;
  let pre: readonly [string, string] | undefined;
  let rest = word;
  for (const p of PREFIXES) {
    if (rest.startsWith(p[0]) && rest.length - p[0].length >= 4) {
      pre = p;
      rest = rest.slice(p[0].length);
      break;
    }
  }
  let suf: readonly [string, string, string] | undefined;
  for (const s of SUFFIXES) {
    if (rest.endsWith(s[0]) && rest.length - s[0].length >= 3) {
      suf = s;
      rest = rest.slice(0, -s[0].length);
      break;
    }
  }
  if (!pre && !suf) return null;
  if (rest.length < 3) return null;
  const parts: string[] = [];
  if (pre) parts.push(`${pre[0]}-（${pre[1]}）`);
  parts.push(rest);
  if (suf) parts.push(`-${suf[0]}（${suf[1]}）`);
  return { note: `词形拆解：${parts.join(' + ')}`, pos: suf?.[2] };
}

/** 词缀构词拆解：对未登录学术词给出前缀 + 词根 + 后缀提示。 */
export function analyzeMorphology(word: string): string | undefined {
  return matchAffixes(normalizeWord(word))?.note;
}

/** 轻量零分配词性查询：专为 POS 高亮热路径设计，避免拼接中文构词说明和克隆释义数组。 */
export function lookupOfflineDictPos(normalizedLower: string): string | undefined {
  if (!normalizedLower) return undefined;
  const dict = getDict();
  const exact = dict.get(normalizedLower);
  if (exact) return exact.pos || undefined;
  for (const base of stemEnglish(normalizedLower)) {
    const baseEntry = dict.get(base);
    if (baseEntry) return baseEntry.pos || undefined;
  }
  const morph = matchAffixes(normalizedLower);
  return morph?.pos || undefined;
}

/** 零网络开销离线查词：精确命中 -> 英语词形还原 -> 词缀构词拆解。 */
export function lookupOfflineDict(rawWord: string): VocabDictHint | null {
  const normalized = normalizeWord(rawWord);
  if (!normalized) return null;

  const dict = getDict();
  const exact = dict.get(normalized);
  const morph = matchAffixes(normalized);
  if (exact) {
    return {
      headword: normalized,
      ...(exact.phonetic ? { phonetic: exact.phonetic } : {}),
      ...(exact.pos ? { pos: exact.pos } : {}),
      glosses: [...exact.glosses],
      ...(morph ? { morphNote: morph.note } : {}),
      lang: exact.lang,
    };
  }

  for (const base of stemEnglish(normalized)) {
    const baseEntry = dict.get(base);
    if (baseEntry) {
      const note = morph ? `词形还原自 ${base} · ${morph.note}` : `词形还原自 ${base}`;
      return {
        headword: base,
        ...(baseEntry.phonetic ? { phonetic: baseEntry.phonetic } : {}),
        ...(baseEntry.pos ? { pos: baseEntry.pos } : {}),
        glosses: [...baseEntry.glosses],
        morphNote: note,
        lang: baseEntry.lang,
      };
    }
  }

  if (morph) {
    return {
      headword: normalized,
      ...(morph.pos ? { pos: morph.pos } : {}),
      glosses: [],
      morphNote: morph.note,
      lang: detectLanguage(normalized),
    };
  }

  return null;
}
