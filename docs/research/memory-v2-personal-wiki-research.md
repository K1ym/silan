# Silan 记忆 2.0 × Today 随手记 × 个人 Wiki 知识库 · 前沿调研与架构选型报告

> **调研基线日期**：2026-12-21（基于本地 `origin/main` `0a0bf36` 及 `v0.5` / `S2-W1` 现状，提交于独立调研分支 `research/memory-v2-personal-wiki`，严格零业务代码改动、零原型改动、不合入 `main`）。
> **方法论（遵循 [`docs/DEV_WORKFLOW.md`](../DEV_WORKFLOW.md) §2 Step 2）**：双轨独立核验——**轨道 1（2024–2026 SOTA 学术论文与真实消融实验）** × **轨道 2（成熟开源记忆引擎、本地混合向量检索引擎与个人 Wiki 范式，严守许可证边界区分 `Adopt` 与 `Study & Clean-Room Migrate`）**。每一项 arXiv 编号、开源许可证与 npm 版本均经 2026-12-21 实测/联网核验，未查证或存在行业争议的指标均如实注明。
> **冻结层与不变量**：`packages/kernel/src/**`（Ring-0）、`packages/vm/src/**`（Ring-1）、根目录 `AGENTS.md` **零修改**；单向依赖 DAG 严格遵守 `kernel → vm → contracts → secrets → memory → notes → cognition → ports → apps/daemon → apps/{cli,web,desktop}`。
> **规范术语基线（对齐 [`docs/brand/BRAND_GUIDELINES.md`](../brand/BRAND_GUIDELINES.md) §5 及 Lev 2026-12-21 最新决策）**：**动态笔记 / Today（今日随手记）/ 待确认 / 记忆引用 / 隐私与权限 / 协作者 / 流程 / 彻底遗忘 / 边注 / 模型路由 / 我来跟进 / 对方跟进**；统一运行态文案 **思考中 / 处理中 / 等待确认 / 已完成 / 未完成**。

---

## 1. 执行摘要与核心判断（Executive Summary）

### 1.1 Silan 当前记忆底座的真实定位（代码级盘点）

经过对 `packages/memory/src/**`、`packages/notes/src/**`、`packages/cognition/src/**` 与 `apps/daemon/src/**` 的逐行审计，Silan 在**治理、隔离、审计、双时间与彻底遗忘**五个维度已经显著领先市面上绝大多数开源 Agent 记忆框架：

| 维度 | Silan 现有已验证实现（`file:line` 锚点） | 当前代差（Memory 2.0 × 个人 Wiki 需补齐） |
| :--- | :--- | :--- |
| **治理与舱室隔离** | 5 级作用域（`global / space / conversation / bot / botInSpace`）、`silan_brain` vs 受限协作者披露、共享空间 Mode A 强隔离、`cmp_isolated_*` 盲审舱室（`packages/memory/src/disclosure.ts:91-194`、`query.ts:202-348`） | **已达高标准**，后续所有向量索引、Wiki 链接与 `Today` 随手记必须无缝继承同一套 SQL 下推过滤与舱室隔离契约。 |
| **双时间与版本血缘** | 半开区间事件时间（`valid_from/valid_until`）+ 事务时间（`recorded_at/superseded_at`）+ 单头血缘（`lineage_id/revision/is_head`）+ `entity_provenance_edges` 有界 1 跳扩展（`bitemporal.ts:24-79`、`provenance.ts:64-387`） | `entity_provenance_edges` 当前硬编码仅支持 `memory → memory`（`provenance.ts:97-120`），尚未统一连接 **动态笔记 / 剪藏 / 语音纪要 / 外部文件**；无 `[[wikilinks]]` 反链图。 |
| **彻底遗忘与形式化遗忘** | 形式化遗忘（`lifecycle_state = 'archived'` + 权重压低 + 按需唤醒，`disclosure.ts:224-369`）；密码学彻底遗忘跨多库原子清零 + `FTS5 optimize` + `wal_checkpoint(TRUNCATE)` + `VACUUM`（`checkpoints.ts:18-51,271-430`、`compartment-shred.ts:55-463`） | 引入向量索引后必须防堵 **`Vec2Text`（`arXiv:2310.06816`）嵌入反演风险**与 **`sqlite-vec` 虚表影子页残留风险**，确保彻底遗忘联动向量表实现 **0 字节物理清零**。 |
| **混合语义召回** | 双语 CJK Trigram FTS5 + 1–2 字 `LIKE` 回退 + `bm25 × (confidence * decay_score)`（`fts.ts:55-184`、`search.ts:26-143`），`L0 (300–1200t)` / `L1 (400–2400t)` 静态缓存友好预算器（`budget.ts:38-206`） | **0 语义向量召回**：跨同义词、跨中英表达、抽象意图查询容易漏召回；`TECH_STACK.md:57` 预留的 `memory_embeddings` 表尚未落表。 |
| **自动吸收与沉淀** | 对话（`routes-runtime.ts:347-376`）、网页剪藏（`clipper.ts:88-108`）、语音纪要（`routes-sovereignty.ts:288-316`）、输入法收件箱（`routes-ime.ts:84`）、本地目录快照（`situation.ts:387-412`）各自落库或返回瞬态 JSON | **缺少静默自动吸收与日终睡眠期整理管道**：`recordChatTurn` 之后无自动提炼；剪藏/语音/IME 与 `memory_entries`/动态笔记割裂；`consolidation.ts:65-116` 目前仅靠词法 Jaccard + 正则极性/数字比对，尚未接入低成本异步 LLM 提炼与 Wiki 编译；缺少 **`Today` 今日随手记**主入口。 |
| **人机共编个人 Wiki** | `NoteStore` 已具备块级归属（`author: 'user' | 'silan' | 'persona'`）、`baseRevision` 乐观锁、`HumanBlockProtectedError` 铁律防覆写、章节目录索引（`note_sections`）与双向 Markdown 导入导出（`packages/notes/src/{store,edits,markdown}.ts`）；`MarginNoteStore` 已具备 0-LLM 本地碰撞预检、`<= 5%` 空闲预算与忽略 2 次自动归档（`margin-notes.ts:117-508`） | **底座极佳但尚未“织网”**：尚无 `[[wikilinks]]` 语法解析与双向反链表、无 Wiki 页面角色/概念页/目录页（MOC）编译、无来源证据内联引用同步、无面向人类审阅的“记忆 → 知识页”增量编译与一键批量回滚闭环。 |

### 1.2 五条核心调研结论（一句话决策锚点）

1. **拒绝重型盲抽三元组知识图谱，拥抱「4 路本地混合召回 + 预编译 Markdown 个人 Wiki」**：2025–2026 真实消融实验（HippoRAG 2、Hindsight、EverMemOS、Letta Filesystem、LightRAG 批判评测）共同证明——对个人长周期记忆真正稳定打赢纯 FTS5 + 衰减的，不是昂贵且充满抽取噪声的全量 LLM 三元组图谱，而是 **① 双语词法 + 稠密向量 RRF 混合召回**、**② 事实/经历/实体页/信念与判断的结构化分层**、**③ 睡眠期（Sleep-time）将零散情景流预编译为可复用的常青概念页（`MemScene` / LLM Wiki）**、以及 **④ 通过单头版本与归档物理驱逐旧事实以消除前摄干扰（Proactive Interference, `arXiv:2506.08184`）**。
2. **向量存储采用「两阶段可替换端口（`VectorIndexPort`）」**：**阶段 1（0 新增依赖）**在现有 `cognition.sqlite` 内落 `memory_embeddings` 普通表（MRL `512d` + `Int8` 量化，单条仅 `512 B`），在当前宿主 Node `v26.15.1` 实测 **2,000 条单空间扫描仅 `12.19 ms`、10,000 条全库扫描 `45.28 ms`**，且 `PRAGMA secure_delete = ON + DELETE + VACUUM` 天然 100% 满足 **0 字节彻底遗忘**；**阶段 2（超过 `20,000` 条大规模语料时按需启用）**接入 npm 已验证的 `sqlite-vec@0.1.9`（`MIT OR Apache-2.0`、`compartment_id PARTITION KEY`），并在彻底遗忘事务中强制执行影子表清零/重建 + `VACUUM` + 二进制字节回归门禁。明确排除 `@orama/orama`（内存常驻破坏单事务清零）与 `@lancedb/lancedb`（双引擎破坏单库备份与彻底遗忘闭环）。
3. **个人 Wiki 不另起新库，直接生长在 `packages/notes`（动态笔记）之上**：以 Karpathy `LLM Wiki`（“停止每次临时检索，改为持续编译”）× Evergreen Notes × Logseq Daily Notes × Basic Memory 洁净室语法为灵感，**将「个人 Wiki 页面」与「`Today` 今日随手记」统一建构为 `NoteStore` 的一等文档形态**；利用现有 `author: 'user'` 与 `HumanBlockProtectedError` 从内核级保证 **AI 睡眠期编译器只更新 `author: 'silan'` 编译块、绝不静默覆写人类手写块**，冲突一律降级为安静 **边注（Margin Note）** 与冲突候选队列，且 100% 支持无锁定纯 Markdown + `[[wikilinks]]` 导出。
4. **以 `Today`（今日随手记）作为全人类日常总入口，驱动「日间零摩擦记录 → 夜间睡眠期编译 → 次日清爽翻页」**：用户在 `Today` 随手记录、语音口述、剪藏网页、通过 `silan-ime` 随时捕获或查看条件浮出的 **我来跟进 / 对方跟进** 事项，完全不必手动分类建文件夹；空闲/日终由严格封顶（`<= 5%` 日预算）的异步睡眠期流程提炼情景记忆（`MemCell`）、更新关联 Wiki 页面编译块、建立双向 `[[wikilinks]]` 与溯源引用，次日 `Today` 自动开启空白新页并附 1 行可一键撤销的安静整理回执，往日记录按日历完整回溯。
5. **所有增强机制严格受「等预算盲测消融门禁（`>= +10pp` Recall@10）」与「三类全人类画像中立性」约束**：不因论文酷炫而增加用户心智负担或后台隐形账单；对写作者、小店主/运营者、开发者三类画像，核心原语 100% 领域中立，0 代码术语泄露到通用界面。

---

## 2. 轨道 1：2024–2026 最前沿学术论文调研与真实消融分析

### 2.1 SOTA 论文全景核验矩阵（全部 arXiv ID 与实证结果经 2026-12-21 核验）

| 论文 / 系统 | 核验 ID 与发表 | 核心机制 | 论文实证分数与关键消融结论 | 对 Silan 记忆 2.0 × Wiki 的真实启发（取舍） |
| :--- | :--- | :--- | :--- | :--- |
| **HippoRAG** & **HippoRAG 2** | `arXiv:2405.14831` *(NeurIPS 2024)*<br>`arXiv:2502.14802` *(ICML 2025)* | 双节点图（稀疏短语/实体节点 + 稠密段落节点）、Query-to-Triple 链接、在线识别记忆（Recognition Memory）过滤、Personalized PageRank (PPR) 单步多跳扩散。 | 联想/多跳任务（MuSiQue/2Wiki/HotpotQA）超越 `NV-Embed-v2` 约 **+7pp F1**；**关键消融**：移除段落节点导致 Passage Recall@5 大幅崩塌，证明**纯稀疏三元组 KG 会伤害基础事实召回**，必须保留原文段落/证据块节点。 | **取**：保留原文证据（`evidence_quote` + `NoteBlock`）与显式链接双节点；仅对高信噪比显式边（`[[wikilinks]]` + `entity_provenance_edges`）按消融门禁引入轻量 1–2 跳 PPR。<br>**舍**：拒绝昂贵的在线 LLM Triple 过滤（增加首字延迟）。 |
| **Zep / Graphiti** | `arXiv:2501.13956` *(Jan 2025)* | 双时间知识图谱（`t_valid/t_invalid` 事件时间 + `t_created/t_expired` 事务时间）；三层子图（情景 / 实体 / 社区）；新事实自动关闭旧边而非覆写。 | DMR **94.8%**（vs MemGPT 93.4%）；LongMemEval 较基线最高 **+18.5%** 准确率、延迟降 **90%**。<br>*争议注*：LoCoMo 分数与 Mem0 爆发公开争议（Mem0 测 Zep ~65.99%，Zep 自称 84% 后更正为 75.14%，Mem0 CTO 指出含 Cat-5 题后净分约 58.44%），详见 §2.2。 | **取**：双时间边关闭语义与三层分层思想（Silan `bitemporal.ts` 已具备完整双时间模型！）。<br>**舍**：拒绝引入独立 Neo4j/FalkorDB 图库与每轮重型 LLM 图抽取。 |
| **Mem0 / Mem0g** | `arXiv:2504.19413` *(Apr 2025)* | 两阶段管道：提取显著事实 → 向量召回相似旧记忆 → 工具调用决策 `ADD / UPDATE / DELETE / NOOP`；`Mem0g` 叠加有向实体关系图。 | LoCoMo 上较全上下文方案 **p95 延迟降 91%、Token 省 >90%**（开源/独立复现总分约 62%–68% 区间，依裁判与基座不同波动）；`Mem0g` 仅比纯向量 `Mem0` 高约 **~2%**。 | **取**：紧凑的异步提取与 `ADD / SUPERSEDE / CONFLICT / NOOP` 离散动作集。<br>**舍**：拒绝破坏性的原地 `UPDATE/DELETE`（会丢失历史回溯与证据链；Silan 应改为新建 `revision` 并关闭旧头），且 2% 增益不值得引入独立重型图数据库。 |
| **Letta (MemGPT) × Sleep-time Compute** | `arXiv:2504.13171` *(Apr 2025)* + Letta Filesystem LoCoMo 评测 | 将重度推理与记忆重构移至**空闲睡眠期**，对话期仅读预整理记忆块（Anytime Memory），支持“前台小快模型 + 后台强模型”非对称路由。 | Stateful GSM-Symbolic/AIME 上达到同等准确率所需**测试期算力降 ~5×**，准确率提升 **+13% / +18%**，多查询摊销成本降 **2.5×**；同期 Letta **纯文件系统 + `grep` 基线在 LoCoMo 拿到 74.0%**。 | **取**：**核心采纳范式之一**——用空闲/日终睡眠期把 `Today` 与对话流预编译为动态笔记/Wiki；同时借鉴“文件系统可读性”，让 `S2` 内核能直接按章节窗口深读 Markdown 笔记。<br>**舍**：不靠纯 `grep` 循环替代索引（避免高延迟与高 Token 消耗）。 |
| **A-MEM** | `arXiv:2502.12110` *(NeurIPS 2025)* | 受 **Zettelkasten（卡片盒）**启发：每条记忆构造成含上下文描述、关键词、标签、时间戳与向量的原子卡片；支持动态**链接生成（LG）**与**记忆演化（ME，新记忆反向刷新旧卡片标签与语境）**。 | LoCoMo 多跳与时间推理显著优于扁平向量基线，召回上下文压至 **1.2k–2.5k tokens**（vs 16.9k 全历史）；**关键消融**：同时移除 LG 与 ME 后多跳指标断崖下滑，单独移除任一项均显著退化。 | **取**：原子卡片结构 + 新证据反向刷新关联 Wiki 概念页的“演化（ME）”思想。<br>**舍**：防止无约束反向修改触发漂移，Silan 限定仅允许刷新 `author: 'silan'` 编译块且保留版本快照与一键撤销。 |
| **Memory-R1** | `arXiv:2508.19828` *(Aug 2025)* | 双智能体分工：**Memory Manager**（执行 `ADD/UPDATE/DELETE/NOOP`）+ **Answer Agent**（检索并蒸馏去噪），使用结果驱动强化学习（PPO / GRPO）端到端训练。 | 仅用 **152 条** QA 训练数据即在 LoCoMo / LongMemEval 上显著超越启发式基线（Mem0/Zep/LangMem），并泛化至 **3B–14B** 开源小模型（LLaMA / Qwen）。 | **取**：**远期 `S3` 本地小决策模型蓝图**——验证了“记忆管理决策 + 召回蒸馏”完全可下沉至本地小模型，短期先通过 Silan 审计日志积累高质量人类确认/纠错偏好样本。 |
| **LightRAG** | `arXiv:2410.05779` *(Oct 2024)* | 双层图检索：Low-level（具体实体与近邻属性）+ High-level（跨文档宏观主题与关系模式），支持增量更新。 | 消融证明 `-High` 崩于全局综合、`-Low` 丢精确数字细节；但 **2025–2026 独立批判评测**指出：在精确数字、表格与日常文档问答中，其前端 LLM 抽取噪声与邻域语义漂移导致**经常输给标准 BM25 + 向量混合检索 + 重排**。 | **取**：双层意图分流思想——“精确事实查词法/向量混合”，“宏观主题查已编译 Wiki 概念页/MOC”。<br>**舍**：坚决不照搬 LightRAG 的全文档 LLM 实体关系盲抽。 |
| **Hindsight** | `arXiv:2512.12818` *(Dec 2025 / ACL 2026)* | 将记忆划分为**四个正交逻辑网络**：① 客观世界事实、② 交互经历、③ 综合实体摘要、④ 演进中的主观信念；核心三操作 **Retain / Recall（语义+BM25+时间+图 4 路并联）/ Reflect**。 | LongMemEval 上 20B 开源模型从全上下文 **39.0% 跃升至 83.6%**（高配基座达 **91.4%**，其中跨会话 21.1%→79.7%、知识更新 60.3%→84.6%）；LoCoMo 最高 **89.61%**；**消融**：去掉追加式事实/信念分离或改用原地覆写，得分骤降 **10–19 分**。 | **取**：**高度契合 Silan 现有对象模型**——世界事实/经历（`memory_entries`）+ 实体摘要（个人 Wiki 概念/实体页）+ 演进信念与判断（`Deliberation` + `LivingSynthesis` + 翻案条件）+ 4 路并行召回。<br>**舍**：不依赖 PostgreSQL/pgvector，全量收敛进 `cognition.sqlite`。 |
| **EverMemOS** | `arXiv:2601.02163` *(Jan 2026 / ACL 2026)* | 仿大脑记忆印迹三阶段：**MemCell**（情景迹+原子事实+时效前瞻信号）→ **MemScene**（聚类为主题语义场景并更新用户画像）→ 重构式召回。 | LoCoMo (`GPT-4.1-mini`) **93.05%**（均耗 2.3k tokens，对比 Zep 85.22%、MemOS 80.76%、Mem0 64.20%）；LongMemEval **83.00%**（均耗 2.8k tokens，对比 MemOS 77.80%、Mem0 66.40%、Zep 63.80%）。<br>**精确消融**：LoCoMo `93.05% → 89.16% (去 MemScene) → 81.82% (去 MemCell)`；LongMemEval `83.00% → 79.60% (去 MemScene) → 71.20% (去 MemCell)`。 | **取**：**直接量化了“从原始碎片 → 情景原子（+7.3~8.4pp）→ 主题编译场景（再 +3.4~3.9pp）”的真实两级增益**，完美印证 Silan 的 `Today/对话 → 原子记忆 → 个人 Wiki 主题页` 三级编译架构！ |
| **SimpleMem** | `arXiv:2601.02553` *(Jan 2026)* | 熵感知语义无损压缩过滤低信息量闲聊 + 在线递归语义合并 + 意图感知自适应检索深度规划。 | LoCoMo 上大幅压缩推理期上下文 Token 的同时显著提升 F1，减少冗余抽取成本。 | **取**：在吸收管道最前端加入 **0-LLM 信息密度/熵过滤闸门**，跳过“好的/收到”等低熵闲聊，控制提取账单。 |
| **前摄干扰与选择性遗忘系列**（`PI-LLM` / `SleepGate` / `FSFM` / `Oblivion` / `MaRS` / `MemoryAgentBench`） | `arXiv:2506.08184` *(Jun 2025)*<br>`arXiv:2507.05257` *(ICLR 2026)*<br>`arXiv:2512.12856` *(Dec 2025)*<br>`arXiv:2603.14517` *(Mar 2026)*<br>`arXiv:2604.00131` *(Apr 2026)*<br>`arXiv:2604.20300` *(Apr 2026)* | 揭示 LLM 存在严重**前摄干扰（PI）**：旧的过期事实残留在上下文中会使召回准确率对数线性跌向 0，且提示词无法缓解；提出睡眠期突触下调、ACT-R/艾宾浩斯衰减控制、冲突标签与隐私合规遗忘策略。 | `FSFM` 选择性遗忘提升信噪比 **+29.2%**；`SleepGate` 冲突门控将干扰视界由 $O(n)$ 降至 $O(\log n)$；多项消融共同证明：**纯时间衰减不足以防错，必须结合冲突检测与过期事实的物理驱逐**。 | **取**：从认知科学层面铁证 Silan 现有设计完全正确——**单头 `is_head = 1` + 形式化遗忘 `archived` + 冲突候选队列 + 翻案失效**必须作为召回硬过滤器，绝不把被取代或归档的旧版本塞进活跃窗口。 |
| **Vec2Text（向量隐私红线）** | `arXiv:2310.06816` *(EMNLP 2023)* | 迭代式受控生成嵌入反演攻击。 | 可从稠密向量中**精确还原 92% 的 32-token 原文**并提取人名/病历等敏感 PII。 | **安全红线**：证明**向量与明文同等敏感**；彻底遗忘时如果向量表残留旧数据块，等于彻底遗忘失效！ |

### 2.2 真实消融解剖：哪些机制真正打赢「FTS5 + 衰减」，哪些是重型图谱噱头？

2025–2026 记忆领域最值得警惕的行业教训是 **LoCoMo 厂商自测乱象**（Mem0 vs Zep 公开争议，以及 Letta 仅靠纯文本文件 + `grep` 拿到 74.0% 的“打脸实验”）。综合 **Hindsight、EverMemOS、HippoRAG 2、LightRAG 批判研究与 BM25-at-Scale 基准**，我们可以把所有记忆机制清晰划分为「经消融证实的高 ROI 胜出项」与「重型图谱噱头/反模式」：

```text
[真实消融有效增益排序（均以 Silan 现有 CJK Trigram FTS5 + 衰减为 0 点基线）]

Tier 1 · 确定性高 ROI（必做，直接补齐 Silan 最大短板）
  ├── 1. 语义 + 词法双路混合召回（CJK FTS5 + 512d Int8 稠密向量 + RRF k=60）
  │      ↳ 解决跨同义词/跨中英/模糊意图的召回断层，同时保留 FTS5 对精确数字/代码/专名的绝对优势。
  ├── 2. 情景流自动原子提炼（EverMemOS MemCell 消融证实 +7.3~8.4pp）
  │      ↳ 把长对话、Today 随手记、剪藏、语音、IME 去噪提炼为带 evidence_quote 与双时间的原子事实。
  └── 3. 事实 vs 信念/判断分离 + 前摄干扰驱逐（Hindsight 消融 +10~19pp；PI-LLM 证实）
         ↳ 永不原地毁灭覆写，而是双时间封口 + 归档驱逐，避免旧事实污染活跃上下文。

Tier 2 · 结构性复利 ROI（个人 Wiki 质变核心）
  ├── 4. 睡眠期主题编译（EverMemOS MemScene 消融再 +3.4~3.9pp；Sleep-time Compute 降 5× 推理算力）
  │      ↳ 把零散原子记忆在空闲期持续编译成可读、可共编的 Evergreen 个人 Wiki 概念页/目录页。
  └── 5. 显式双向链接 [[wikilinks]] + 溯源 1 跳扩展（A-MEM 消融证实多跳大幅提升）
         ↳ 0 LLM 抽取成本的确定性链接图，配合有界 1 跳扩展与按需轻量 PPR（严格受 >= +10pp 消融门禁约束）。

Tier 3 · 重型图谱噱头与反模式（坚决拒绝）
  ├── ✗ 全文无差别 LLM 三元组 KG 盲抽（LightRAG / 传统 GraphRAG）
  │      ↳ 索引成本高 5–10×、实体消歧错误与抽取幻觉固化进图谱、数字/财务精确查询反而退化。
  ├── ✗ 引入第二套外部图/向量数据库（Neo4j / Qdrant / Postgres / LanceDB）
  │      ↳ 破坏 Silan 单机零运维、加密备份（VACUUM INTO）与 Ring-0 同事务 0 字节彻底遗忘。
  └── ✗ 每轮无条件全量注入 20+ 碎片块（Always-on RAG Stuffing）
         ↳ 触发前摄干扰、击穿 Prompt Cache 前缀（破坏 >= 70% 缓存命中红线）且浪费 Token。
```

---

## 3. 轨道 2：开源记忆引擎、本地混合向量引擎与个人 Wiki 范式审计

> **合规铁律（[`docs/DEV_WORKFLOW.md`](../DEV_WORKFLOW.md) §2 Step 2 & [`docs/architecture/TECH_STACK.md`](../architecture/TECH_STACK.md) §3.2）**：
> - **`Adopt`（直接依赖采用）**：仅限已实证核验的宽松许可证（`MIT` / `MIT-0` / `Apache-2.0` / `BSD-2/3` / `ISC`），包装在薄本地 Port 之后，且不得触碰禁用名单；
> - **`Study & Clean-Room Migrate`（洁净室学习借鉴）**：所有 `AGPL-3.0` / `GPL-3.0` / 核心 `MPL-2.0` / 源可用 / 闭源商业软件，以及架构不兼容的重型 Python 服务栈，**绝不安装依赖、绝不复制一行代码**，仅提炼其最强架构、语法与交互模式做洁净室重构。

### 3.1 开源记忆引擎全景审计（许可证实证核验）

| 项目 | 仓库 / npm 包 | 核验版本与许可证 | 底层栈与架构特征 | Silan 处置结论 | 核心取舍理由 |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Mem0** | `mem0ai/mem0` (`mem0ai`) | `3.3.1` · **Apache-2.0** *(npm 核验)* | Extract + Vector + `ADD/UPDATE/DELETE/NOOP`，可选图扩展 `Mem0g`。 | **Study & Clean-Room Migrate** | 许可证宽松，但 SDK 强绑定外部向量库/云端抽象、默认覆写破坏双时间审计且无 Ring-0 舱室隔离；仅借鉴其 4 动作增量裁决状态机。 |
| **Graphiti (Zep)** | `getzep/graphiti` | **Apache-2.0** *(GitHub 核验；旧 Zep CE 已归档)* | Python 双时间实体/社区知识图谱引擎。 | **Study & Clean-Room Migrate** | 依赖外部图数据库（Neo4j/FalkorDB/Kuzu），破坏单库部署与原子彻底遗忘；Silan `bitemporal.ts` + `provenance.ts` 已在 `node:sqlite` 内实现更严格的双时间闭环。 |
| **Letta (MemGPT)** | `letta-ai/letta` (`@letta-ai/letta-client`) | `1.12.1` · **Apache-2.0** *(npm 核验)* | Python 状态化 Agent 运行时、内存分层（Core/Archival）与 Sleep-time 代理。 | **Study & Clean-Room Migrate** | 完整运行时与 Silan Ring-1 VM / `S2` 冲突；洁净室采纳其 **Sleep-time 非对称整理**与**可读 Markdown 优先**原则。 |
| **Cognee** | `topoteretes/cognee` | **Apache-2.0** *(GitHub 核验)* | Python ECL（Extract-Cognify-Load）多存储记忆管道。 | **Study & Clean-Room Migrate** | 重型 Python 依赖与多库拼装不符合 Silan 轻量 TS 底座；仅参考其可重放的阶段化摄取管道设计。 |
| **Hindsight** | `vectorize-io/hindsight` | **MIT** *(GitHub 核验)* | 4 逻辑网络（事实/经历/实体摘要/信念）+ 4 路并行召回 + Reflect（Postgres/pgvector）。 | **Study & Clean-Room Migrate** | **2025–2026 最契合 Silan 认知分层的设计蓝本**；不搬其 Postgres 栈，将其 4 网络语义无损映射至 Silan 的 `memory_entries` + Wiki 概念页 + `Deliberation/LivingSynthesis`。 |
| **EverMemOS** | `EverMind-AI/EverMemOS` | **Apache-2.0** *(GitHub 核验)* | `MemCell → MemScene` 自组织情景到主题场景编译管道。 | **Study & Clean-Room Migrate** | 多服务重架构不适合单机；洁净室采纳其两级编译漏斗与时效前瞻信号设计。 |

### 3.2 本地混合向量检索引擎深度选型（含 Node v26 实测与 0 字节彻底遗忘审计）

在当前工作区宿主环境 **Node `v26.15.1`** 下，我们直接对内置 `node:sqlite` 与三大主流嵌入式检索引擎进行了 API 兼容、延迟基准、许可证与彻底遗忘安全审计：

| 候选引擎 | 核验版本与许可证 | 运行形态与混合检索能力 | 性能实测 / 规模边界 | **0 字节彻底遗忘（Ring-0 安全红线）审计** | 选型裁决 |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **方案 A：`node:sqlite` 普通 BLOB 表 + 纯 TS `Int8` 点积 + 现有 FTS5 Trigram** | Node 26 内置 · **0 新增依赖** | `memory_embeddings` 普通表存 MRL `512d` `Int8` 量化向量（512 B/条）+ 现有 `memory_fts`/`note_fts`（Trigram）+ RRF ($k=60$) 融合；所有作用域/舱室/双时间/归档过滤 100% SQL 下推。 | **本机实测（Node v26.15.1）**：<br>• 单空间 2,000 × 512d Int8：**`12.19 ms`**<br>• 全库 10,000 × 512d Int8：**`45.28 ms`**<br>• 10,000 条向量仅占 ~5 MB 磁盘。<br>适合 `<= 20,000` 条个人活跃规模。 | **满分（原生闭环）**：普通 B-Tree 表天然受 `PRAGMA secure_delete = ON` 覆盖清零；同事务 `DELETE WHERE compartment_id = ?` + `wal_checkpoint(TRUNCATE)` + `VACUUM` 物理保障 **0 字节明文与向量残留**，无 C++ ABI 脆弱性。 | **阶段 1 默认首选（Adopt 0-dep）** |
| **方案 B：`sqlite-vec`** | `0.1.9` · **MIT OR Apache-2.0** *(npm 核验，2026-03-31 发布)* | 纯 C SQLite 扩展（预编译 Linux/macOS/Windows 二进制）；**实测 Node `v26.15.1` `DatabaseSync({ allowExtension: true })` 原生支持 `loadExtension`**；支持 `compartment_id TEXT PARTITION KEY` 分区预过滤、元数据列与 `int8`/`bit` 量化。 | `20k–200k+` 规模下分舱室 KNN 稳定 `< 10–15 ms`；与 SQLite 单文件同事务。 | **重大安全审计发现**：① 历史 Issue `#178`（`vec0` `DELETE` 不清理 `_vector_chunks` 影子块）虽于 2026-03-17 PR `#268` / `0.1.7–0.1.9` 修复空间回收，但 ② SQLite `PRAGMA secure_delete = ON` **不保证自动零填充虚表影子页**！**强制缓解**：彻底遗忘必须执行 `DELETE` + 必要时重建 `vec0` + `wal_checkpoint(TRUNCATE)` + `VACUUM`，并由二进制字节扫描测试门禁验证 `0` 残余字节。 | **阶段 2 可选加速器（Behind `VectorIndexPort`）** |
| **方案 C：`@orama/orama`** | `3.1.18` · **Apache-2.0** *(npm 核验)* | 纯 TS 内存型搜索引擎，内置 BM25 + 向量 + RRF，零原生编译。 | 内存检索极快（`< 5 ms`），但全库常驻 RAM，磁盘需整包 JSON/二进制快照序列化。 | **不适配主存储**：与 `cognition.sqlite` 分裂成双真源，无法在同一 `BEGIN IMMEDIATE` 事务内执行 Ring-0 原子清零；CJK Trigram 精度弱于 Silan 已达 `30/30 100%` 的 `memory_fts`。 | **不采用为主存储** |
| **方案 D：`@lancedb/lancedb`** | `0.42.1` · **Apache-2.0** *(npm 核验)* | Rust 嵌入式列存多模态 ANN 向量库（Lance 格式）+ BM25 + RRF，磁盘直查。 | 百万级以上多模态语料优势明显。 | **过度设计且破坏彻底遗忘闭环**：引入独立 `*.lance` 多版本目录文件，需额外 compaction/cleanup 才能物理清零旧版本分片，破坏 Silan 单目录 `VACUUM INTO` 加密备份与原子碎钥。 | **不采用（归入远期百万级多模态 Parking Lot）** |

> **关键设计决定**：在 `packages/memory/src/` 定义薄接口 `VectorIndexPort`（`upsertVectors / deleteByCompartment / searchTopK / verifyZeroResidue`）。`memory_embeddings` 普通表永远作为向量投影真源；阶段 1 零依赖启用 `SqliteBlobVectorIndex`（`<= 20k` 向量 `< 20 ms/Space`）；阶段 2 按需挂载 `SqliteVecAccelerator`（`sqlite-vec@0.1.9`），随时可无损降级回纯 SQLite BLOB 而零业务代码改动。

#### 向量嵌入模型、内置模型目录表自动识别与本地离线策略（Lev 2026-12-21 定调）

1. **内置「模型能力 / 价格 / 性能注册表（Model Capability Catalog）」+ 绑定中转站自动识别（首期核心方案）**：
   - 在产品内注入一份可持续更新的轻量本地模型目录表（覆盖 `modelType: 'chat' | 'embedding' | 'rerank' | 'asr'`、规范名与常见中转站别名/前缀匹配规则、默认维度 `defaultDims`、是否支持 MRL 截断与推荐维度 `recommendedDims`、最大上下文、每百万 Token 价格、中文/多语言检索性能档位）。
   - **用户绑定中转站 / 网关（如 `new-api` / OneAPI / OpenRouter / 官方网关 / 本地 Ollama）时的自动识别闭环**：
     1. 复用现有 Provider Probe 拉取网关 `GET /v1/models` 列表；
     2. 本地与内置模型目录表自动交叉匹配，**自动识别出该中转站实际可用的全部 Embedding 模型**并带出价格、中文检索质量与维度信息；
     3. 给出「首推 1 项 + 可选清单」，用户无需背诵模型名、查维度或手填价格，**一键确认即可启用语义混合检索**（对未知别名可发 1 次轻量 `"ping"` 探针实测返回维度 `dims`）；
     4. 价格元数据同步接入 Silan 预算账本，保障嵌入与睡眠整理花费完全白盒透明。
2. **统一 `EmbeddingPort`（0 新增核心依赖，复用 `undici` + `ModelPort` 密钥租约）**：
   - 对原生支持 **MRL（Matryoshka Representation Learning）** 的模型（如 `text-embedding-3-small`、`gemini-embedding-001`、`Qwen3-Embedding`、`text-embedding-v3`）默认推荐 **`512d` + `Int8` 量化**；对固定维度模型（如本地 Ollama `bge-m3` `1024d`）直接按原维度自适应存储（`memory_embeddings` 记录真实 `dims` 与 `quant_kind`）。
   - 本地隐私零出网可选直连 **Ollama**；`@huggingface/transformers@4.3.2`（**Apache-2.0**）保留为远期按需下载的纯离线插件（首期**绝不默认捆绑 ONNX**，遵守 `TECH_STACK.md:57`）。
3. **诚实降级原则**：当所绑中转站未提供任何可用 Embedding 模型或用户暂未启用时，系统**绝不静默假装已做语义检索**——自动平滑退回 CJK Trigram FTS5 + 衰减 + 显式反链检索，并在状态诊断中诚实标示 `retrievalMode: "lexical_only"`。

### 3.3 个人 Wiki / 知识库范式与许可证审计

| 范式 / 项目 | 核验许可证 | 核心范式亮点 | 痛点与规模化缺陷 | Silan 合规处置与洁净室转化 |
| :--- | :---: | :--- | :--- | :--- |
| **Karpathy `LLM Wiki`** *(2026-04 GitHub Gist)* | 概念范式（无依赖） | **“停止每次临时 RAG，改为把原料持续编译成个人 Wiki”**：`raw/`（不可变原料）→ `wiki/`（互链 Markdown 页面）+ `index.md`（目录地图）+ `log.md`（追加日志）+ `lint`（一致性巡检）。 | 实测暴露 5 大瓶颈：① 超数百页后 `index.md` 撑爆上下文；② 级联更新疲劳导致多页矛盾；③ 过度摘要丢失原始细节与边角案例；④ 纯本地文件夹缺多端/移动/MCP 访问；⑤ LLM 自我记账漂移且**直接覆写 Markdown 会冲掉人工修改**。 | **核心吸收并系统性修复 5 大缺陷**：Silan 以 `NoteStore` + `L0/L1` 章节目录替代膨胀 `index.md`；用 `entity_provenance_edges` + `note_wiki_links` 确定性定位受影响页面；强制保留 `evidence_quote`；通过 Daemon/Web/IME/Memory MCP 跨端直达；用 `HumanBlockProtectedError` 铁律根除覆写人工块。 |
| **Evergreen Notes** *(Andy Matuschak)* | 方法论 | **原子化、概念导向、高密度互联、渐进成文**（允许短桩页面存在并随新证据生长，摆脱僵化多层文件夹分类焦虑）。 | 纯手工维护链接与概念演化心智负担极高，普通人难以坚持超过 3 个月。 | Silan 由睡眠期编译器承担“提炼、建链、聚合概念页”的机械劳动，人类只负责在 `Today` 随手记录与关键处审阅批注。 |
| **Obsidian** | **闭源专有软件** *(个人/工作免费)* | 本地纯 Markdown 资产主权、`[[wikilinks]]` / `[[页#节]]` / `[[页\|别名]]`、Daily Notes、双向反链与未链接提及（Unlinked Mentions）。 | 无内置治理型长期记忆、无舱室彻底遗忘、无 AI 块级防覆写协议。 | **UX 与开放格式参考（0 代码借鉴）**：Silan Open-Export 导出 100% 兼容 Obsidian/任意纯文本编辑器的标准 Markdown + YAML Frontmatter + `[[wikilinks]]`。 |
| **Logseq** (`logseq/logseq`) | **AGPL-3.0** *(禁用依赖)* | **每日日记（Daily Journal）即默认主界面** + **块级一等公民**（每段皆可引用、反链与查询）。 | AGPL-3.0 强传染；大库性能与多端同步历史包袱重。 | **严格洁净室借鉴（0 安装/0 抄代码）**：直接启发 Silan **`Today` 主窗口每日随手记** 与复用 `NoteStore` 现有 `NoteBlock` 块级 ID 锚点。 |
| **Basic Memory** (`basicmachines-co/basic-memory`) | **AGPL-3.0** *(已在 `TECH_STACK.md` §3.2 禁用)* | 人类可读的轻量 Markdown 观察（`- [fact] ...`）与有类型关系（`- relates_to [[目标]]`）语法；未解析桩链接追踪；本地 SQLite 镜像 + MCP 资源 URI。 | AGPL-3.0 不可直接依赖；无 Ring-0 舱室/彻底遗忘机制。 | **严格洁净室借鉴（0 安装/0 抄代码）**：在 `packages/notes` 引入纯洁净室的 `[[wikilinks]]` 与未解析目标桩追踪表，并扩展 `v0.5` 已上线的 `silan://` Memory MCP 资源面。 |
| **Khoj** (`khoj-ai/khoj`) | **AGPL-3.0** *(禁用依赖)* | 多源增量索引（笔记/PDF/剪藏）+ 语义联想自动发现“语义相关但尚未手工建链”的笔记。 | AGPL-3.0；偏独立搜索助手，缺人机共编与执行闭环。 | **严格洁净室借鉴（0 安装/0 抄代码）**：将“语义相似但未建链的潜在关联”作为睡眠期候选推荐，经低噪 **边注** 轻轻提示用户。 |
| **SilverBullet** (`silverbulletmd/silverbullet`) | **MIT** *(服务端；Desktop 专有)* | “一切皆页面” + 页面内声明式动态查询块（无需手动维护目录表）。 | 偏极客可编程 Wiki（Space Lua），对非技术用户门槛偏高。 | **架构参考**：启发 Silan 个人 Wiki 页面内嵌**只读声明式 `SurfaceSpec` 活卡片**（零任意脚本执行，纯 Zod Schema 投影反链、跟进项与翻案提醒）。 |
| **Foam** (`foambubble/foam`) | **MIT** | `[[wikilinks]]` + 文件尾部自动维护标准 Markdown 引用定义，确保导出的文档在 GitHub/通用阅读器里也能直接跳转。 | 绑定 VS Code，面向开发者。 | **导出细节参考**：Silan Open-Export 提供“标准相对 `.md` 链接 / `[[wikilinks]]`”双模式导出。 |

---

## 4. 落回 Silan 架构的融合蓝图：Today × Memory 2.0 × 个人 Wiki 知识库

### 4.1 全局架构总览（零 Ring-0/1 改动，严格遵守四环边界）

```mermaid
flowchart TB
    subgraph Channels["全渠道输入层 (Ring-2 Ports & UI · 零摩擦采集)"]
        C1["Today 今日随手记<br/>(Daily Note · 默认主窗口)"]
        C2["空间对话流<br/>(routes-runtime.ts)"]
        C3["网页剪藏<br/>(clipper.sqlite)"]
        C4["本地挂载文件<br/>(PlainFolderPort)"]
        C5["语音与会议纪要<br/>(audio-port.ts)"]
        C6["silan-ime 输入法捕获<br/>(ime.sqlite)"]
    end

    subgraph Gate["前置零开销闸门 (Ring-1.5 · 0 LLM)"]
        G1["SecretScan 密钥拦截<br/>+ 抑制词过滤 + 舱室打标<br/>+ SHA-256 去重 + 熵/密度闸门"]
    end

    subgraph Mem2["Memory 2.0 投影层 (cognition.sqlite · Ring-1.5)"]
        M1["memory_entries<br/>(5作用域 · 双时间 · 单头血缘 · 归档)"]
        M2["memory_fts (CJK Trigram)<br/>+ memory_embeddings (512d Int8)"]
        M3["commitments (我来跟进 / 对方跟进)<br/>+ deliberations (翻案前提) + tension_cards"]
        M4["entity_provenance_edges<br/>(多实体溯源边)"]
    end

    subgraph Wiki["个人 Wiki 共编层 (packages/notes · 单一真源)"]
        W1["动态笔记 & Wiki 概念/实体/目录页<br/>user 块铁律保护 · silan 块增量编译"]
        W2["note_wiki_links<br/>([[wikilinks]] · 反链 · 未建桩)"]
        W3["margin_notes (静默边注)<br/>+ conflict_candidates (矛盾队列)"]
        W4["纯 Markdown + YAML 开放导出<br/>(open-export · 零锁定)"]
    end

    subgraph Recall["在线低延迟召回 (P95 <= 80ms · 缓存安全)"]
        R1["静态前缀: L0 + LivingSynthesis<br/>(>= 70% Prompt Cache 命中)"]
        R2["动态槽: 4路并行 RRF 召回<br/>(FTS5 + 向量 + 时间/衰减 + 1跳链接)"]
        R3["Knowledge Hub 3视角 + 无边画布<br/>+ SurfaceSpec 声明式活卡片"]
    end

    subgraph Ring0["冻结内核 (Ring-0 / Ring-1 · 0 修改)"]
        K1["Compartment / KEK / authority_epoch<br/>+ 原子级 0 字节彻底遗忘联动清零"]
    end

    Channels --> Gate
    Gate -->|"异步情景提炼 (MemCell)"| Mem2
    Mem2 -->|"睡眠期/日终编译 (MemScene · <=5%预算 · 可一键撤销)"| Wiki
    Wiki -.->|"人工块变更/新链接反向更新索引"| M2
    Mem2 --> Recall
    Wiki --> Recall
    Ring0 ==>|"同事务强制隔离与 0 字节清零"| Mem2
    Ring0 ==>|"同事务强制隔离与 0 字节清零"| Wiki
```

### 4.2 核心数据模型扩展（全部增量落于 `cognition.sqlite`，100% 绑定 `compartment_id`）

遵循“**单一真源、不建平行 Wiki 库、不破坏现有表结构**”原则，全部为向后兼容的增量迁移：

1. **向量索引表（`packages/memory/src/embeddings.ts`）**：
   - `memory_embeddings(entity_kind, entity_id, compartment_id, space_id, scope, bot_id, model_id, dims, quant_kind, vector_blob, norm_scale, content_hash, updated_at_ms)`（主真源表，普通 SQLite 表，`PRAGMA secure_delete = ON`）；
   - `entity_kind` 统一覆盖 `'memory' | 'note_section' | 'wiki_page' | 'clip' | 'deliberation'`，避免记忆搜索与知识库搜索各自维护两套向量；
   - 阶段 2 可选加速虚表 `vec_memory_idx USING vec0(embedding int8[512], compartment_id TEXT PARTITION KEY, entity_kind TEXT, +entity_id TEXT)`，严格从 `memory_embeddings` 派生并可随时重建。
2. **动态笔记解耦单一空间 + 多空间挂载 + 个人 Wiki 一等实体（对齐 [`docs/design/DESIGN_PRINCIPLES.md`](../archive/design/DESIGN_PRINCIPLES.md) §二.1 与 Lev 2026-12-21 决策）**：
   - **解除「笔记死绑单一 Space」的现状限制**：当前 `packages/notes/src/schema.ts:67-76` 中 `notes.space_id` 为 `NOT NULL` 单值外键，需演进为「**知识真源归属（`ownership_mode`）与多空间挂载（`note_space_mounts`）解耦**」模型：
     - `notes` 演进列：`space_id TEXT`（向后兼容旧空间专属笔记；自由知识/个人 Wiki/`Today` 日记可为 `NULL`）、`compartment_id TEXT NOT NULL`（记录真源所有权舱室——自由个人知识/个人 Wiki/`Today` 归属个人知识舱室 `cmp_personal` 或按需独立舱室；保密/共享 Mode A 空间独占笔记仍归属 `cmp_space_*` / `cmp_shared_*`）、`ownership_mode TEXT NOT NULL DEFAULT 'space_exclusive'`（`'personal_mountable' | 'space_exclusive' | 'shared_snapshot'`）、`page_kind TEXT NOT NULL DEFAULT 'note'`（开放标识校验，内置标准值 `'note' | 'daily' | 'wiki_concept' | 'wiki_entity' | 'wiki_moc' | 'wiki_index'`）、`daily_date TEXT`（`YYYY-MM-DD`，配复合索引 `idx_notes_daily_date ON notes(page_kind, daily_date DESC, compartment_id)` 以支撑 `Today` 内置日历按月/按日毫秒级检索与历史日迹翻页）、`canonical_slug TEXT`、`aliases_json TEXT NOT NULL DEFAULT '[]'`、`wiki_status TEXT NOT NULL DEFAULT 'active'`（`'seed' | 'growing' | 'evergreen' | 'active' | 'archived'`）；
     - **新增多空间挂载关系表 `note_space_mounts(note_id, space_id, space_compartment_id, mount_scope, block_id, mounted_by, mounted_at_ms)`**：同一份自由动态笔记、个人 Wiki 概念页或 `Today` 随手记（支持整页挂载或按块拆出挂载）可**同时挂载到多个个人空间**，一处编辑多处同步可见，绝不产生重复拷贝；空间侧列表、搜索与协作者知识切片自动合并「本空间独占笔记 ∪ 本空间已挂载的自由笔记」；
     - **共享空间（Mode A）硬边界**：禁止将个人活指针直接挂载进外部成员可见的共享空间（防止日后私密续写意外外泄）；挂载到共享空间时必须经 **最低披露确认卡（待确认）+ `OutboundLeakFirewall`** 生成受控快照副本（`ownership_mode = 'shared_snapshot'`），彻底隔离后续个人隐私改动。
   - `note_wiki_links(id, src_note_id, src_block_id, src_compartment_id, raw_target, normalized_target, target_heading, display_alias, relation_kind, dst_note_id, dst_compartment_id, resolved, updated_at_ms)`：每次笔记保存时经 `remark-parse + remark-wiki-link`（MIT）确定性增量重算（0 LLM 成本）；
   - `note_block_source_compartments(note_id, block_id, source_compartment_id)`：仿照 `margin_note_compartments`（`packages/cognition/src/margin-notes.ts:185-190`）的成熟安全模式——**任何 `author: 'silan'` 编译块只要引用了舱室 `C` 的记忆/剪藏/对话，即登记来源舱室 `C`**；一旦用户对舱室 `C` 执行 **彻底遗忘**，该编译块被同事务精准剥离，同时保留同一页面内其他无关舱室块与人类 `user` 手写块！
   - **按日回溯与轻量只读查询契约（服务 `Today` 日历与 `SurfaceSpec` 小组件）**：在 Ring-1.5 暴露统一只读索引查询——① 按日历月份聚合每日日迹密度（`listDailyCalendarSummary({ fromDate, toDate, ctx })`，仅返回 `{ date, hasNote, blockCount, memoryCount, wikiUpdateCount }` 元信息，0 全文加载、严格排除已归档/已彻底遗忘/盲审与 Mode A 共享舱室）；② 按日期精确直达历史当日视图（`getDailySnapshot({ date, ctx })`，同时聚合当日随手记、`source_ref` 指向该日的提炼记忆、当日触发的 Wiki 编译增量与当日到期跟进项）。
3. **跨实体溯源边扩展（`packages/memory/src/provenance.ts` 泛化）**：
   - 将 `entity_provenance_edges` 已有但当前硬编码为 `'memory'` 的 `src_kind / dst_kind` 开放为 `'memory' | 'note' | 'note_block' | 'clip' | 'audio_memo' | 'ime_event' | 'file' | 'deliberation' | 'commitment'`，支持从 Wiki 页面任意一句一键穿透到原始 `Today` 日记块、对话回合、网页剪藏或语音转写原文。
4. **全渠道摄取水位线与睡眠期批次表（`packages/memory/src/ingest.ts`）**：
   - `ingest_watermarks(source_kind, source_id, compartment_id, last_content_hash, last_processed_at_ms)`：确保同一段剪藏、同一天 `Today` 未改动块、同一轮对话绝不重复提取（幂等、防费用膨胀）；
   - 复用 `memory_consolidation_batches` + 新增 `wiki_compile_batches`（记录 `before_note_snapshots` + `created_memory_ids` + `created_margin_note_ids`），与 `NoteStore.restoreBatchSnapshots`（`packages/notes/src/store.ts:430-438`）直连，实现**每次睡眠期编译 1 键原子回滚**。

### 4.3 `Today` 主窗口（日常随手记）→ 情景记忆 → 个人 Wiki 的闭环流转（Lev 2026-12-21 核心需求）

`Today` 是原「此刻」界面的进化形态，遵循 [`docs/design/DESIGN_PRINCIPLES.md`](../archive/design/DESIGN_PRINCIPLES.md)「单屏单焦点、条件浮出、无事留白」原则，把**零摩擦日常捕获**与**长期个人 Wiki 生长**连成一条顺滑曲线：

#### 1. 日间阶段：零摩擦捕获、内置日历回溯与可钉选回顾小组件（`0` 分类焦虑，`0` 阻塞延迟）
- **今日随手记（Daily Note）与内置日历视图**：每天打开 `Today`，系统按本地时区懒创建当日 `daily` 动态笔记（`daily_date = 'YYYY-MM-DD'`）。用户直接打字、贴链接、录语音、拖文件，或从手机端 `silan-ime` 发送随手记；默认全部落为 `author: 'user'` 块，**绝不强制用户选文件夹、填标签或选归属空间**。顶栏/侧边内置轻量**日历视图（Calendar）**，有记录的日期仅呈极细圆点线索（无记录日期留白），点击任意历史日期即可毫秒级翻看该日随手记与当日沉淀的日迹（记忆、Wiki 变更、判断快照），并随时 1 键回到「今天」。
- **条件浮出关注项、双向跟进与可钉选 `SurfaceSpec` 小组件**：`Today` 仅在条件成立时安静浮出 1–2 条高优先事项——包括待确认外发、前提翻案对比卡，以及双向跟进清单（严格使用规范措辞：**「我来跟进」** `owed_by_me` / **「对方跟进」** `owed_to_me`）；同时支持用户按个人习惯在 `Today` 自由钉选少量由声明式 `SurfaceSpec` 驱动的只读知识/回顾小组件（如「今日 Wiki 脉络」「近期判断回顾」「关联记忆提醒」），未钉选或无匹配数据时遵循零占位留白原则。
- **交互式「挂载到空间」与自由多空间挂载（Lev 2026-12-21 定调）**：用户在 `Today` 某段随手记或任意自由笔记/Wiki 页上，既可输入 `@空间名` / `[[某概念页]]`，也可直接点击 **「挂载到空间」按钮**——Silan 立即通过混合语义检索推荐最相关的 `1–3` 个候选空间（同时支持用户手动搜索与**多选同时挂载到多个空间**），用户确认后即写入 `note_space_mounts`（零拷贝、原位共享、随时可取消挂载）。未挂载的随手记留在个人知识体（`cmp_personal`），**天然与共享空间 Mode A 及 `cmp_isolated_*` 盲审舱室物理隔离**。

#### 2. 日终 / 空闲阶段：Sleep-Time Consolidation（睡眠期 5 步编译管道）
在用户本地空闲（如连续无键鼠交互 `>= 15 min` 或本地夜间设定窗口，或用户手动点击「整理今日」）时，后台按**严格预算封顶（默认共享 `<= 5%` 日预算上限，约 `$0.05/天`，并沿用 `MarginNoteStore` 事务级预扣-结算账本）**执行 5 步增量编译：

1. **Step 1 · 增量采集与 0-LLM 预检**：收集 `Today` 变更块 + 当日新增空间对话、网页剪藏、语音纪要、`silan-ime` 事件、挂载文件变更；逐条过 `OutboundLeakFirewall` 密钥拦截、`memory_suppressions` 抑制词、内容哈希去重与低熵闲聊过滤器（SimpleMem 模式）。
2. **Step 2 · 情景原子提炼（`MemCell` 层，轻量小模型）**：提取结构化候选——
   - 长期事实 / 偏好 / 经验 → 写入 `memory_entries`（`provenance: 'inferred'`，强制带原文 `evidence_quote` + `source_ref: daily:YYYY-MM-DD#blk_xxx` + 双时间窗），并生成 `512d Int8` 向量；
   - 隐含承诺 → 仅生成 `status: 'proposed'` 的 **我来跟进 / 对方跟进** 建议（绝不静默生效，由用户在 `Today` 轻点采纳或忽略）；
   - 与已有记忆/判断矛盾 → 绝不静默覆写或推进 Ring-0 `authority_epoch`，严格写入 `memory_conflict_candidates` 并在相关笔记挂出安静 **边注**。
3. **Step 3 · 语义关联与 Wiki 页面匹配**：对新增 `MemCell` 运行 4 路混合检索（FTS5 + 向量 + 显式 `[[wikilinks]]` + 空间归属），命中已有个人 Wiki 概念/实体页或识别出跨日高密度新主题簇（如连续 `>= 2` 天或 `>= 3` 条来源指向同一概念）。
4. **Step 4 · 块级安全 Wiki 编译（`MemScene` / Karpathy Compile 层）**：
   - **铁律 1（绝不覆写人工块）**：对命中的 Wiki 页面，编译器只允许通过 `NoteStore.applyBatchEdits`（`author: 'silan'`, 带 `baseRevision` 乐观锁）创建或刷新受管编译块（例如「近期更新摘要」「已沉淀事实与记忆引用」「关联脉络」），**物理上无法修改、删除或重排任何 `author: 'user'` 块**（由 `HumanBlockProtectedError` 在 `packages/notes/src/edits.ts:145-162` 硬保障）。
   - **铁律 2（跨舱室零静默渗漏 + 可确认挂载建议）**：默认**同舱室编译**（空间 A 独占的对话/剪藏只编译进空间 A 的独占页；自由个人知识/个人 Wiki 归属个人知识舱室并按 `note_space_mounts` 投影至已挂载空间）。若睡眠期语义匹配发现 `Today` 某段随手记或某篇自由 Wiki 与空间 A/B 强相关，编译器**绝不静默挂载或跨舱室拷贝明文**，而是在次日回执或条目旁给出轻量的「建议挂载到《空间 A / B》」按钮，由用户确认和勾选挂载；**共享空间（Mode A）永远禁止自动挂载个人动态笔记**，必须经用户最低披露确认发布为受控快照。
   - **铁律 3（新概念页克制生长）**：仅当主题簇达到密度阈值（如 `>= 3` 条有效证据且跨 `>= 2` 个来源）才自动起草 `wiki_status = 'seed'` 新概念页，避免每说一句话就制造一堆垃圾碎片页。
5. **Step 5 · 确定性 Wiki Lint（0 LLM）与次日翻新**：
   - 扫描更新 `note_wiki_links`（双向反链、未创建桩链接）、检测孤岛页与失效 `source_ref`、刷新紧凑的 `wiki_index`（供 `L1` 目录使用）；
   - 次日打开 `Today` 自动呈递全新空白今日页，顶/尾仅在昨晚确有编译产出时显示 **1 行安静可收折回执**（如：`昨日随手记已沉淀 4 条记忆，更新《供应商报价对比》等 2 篇知识页 · 查看变更 / 撤销`），往日日记可按日期无缝翻回。

### 4.4 在线混合召回算法（L0 / L1 / L2 + 4 路 RRF，严守缓存与前摄干扰红线）

为了既让当下对话“想得起、找得准”，又不击穿 LLM Prompt Cache（保持 `>= 70%` 命中率）且不触发前摄干扰（`arXiv:2506.08184`）：

1. **静态前缀层（严格不含动态查询与时间戳，最大化 Prompt Cache）**：
   - `L0`（`clamp(W * 0.01, 300, 1200)` tokens）：核心固定记忆 + 空间 `LivingSynthesis`（保留 6 段式与 `humanStated`/否定词保护，见 `synthesis.ts:263-404`）；
   - `L1`（`clamp(W * 0.015, 400, 2400)` tokens）：高权重单行记忆目录 + **本空间/个人 Wiki 顶层 `wiki_index` 紧凑目录**（1 行 1 概念页，让模型知道知识库里“有什么可深读”）。
2. **每轮动态槽（Dynamic Turn Slot，仅按需召回 `<= 1,500t` 轻轮 / `<= 3,000t` 重轮）**：
   - **第一步：Fail-Closed SQL 预过滤**（全部下推到 SQLite）：强制限定 `compartment_id` 可见集、`strictCompartmentId`（共享空间 Mode A）、`excludedCompartmentIds`（待碎钥/盲审/排除协作者）、`lifecycle_state = 'active'`（默认物理驱逐归档记忆）、`is_head = 1 AND superseded_at IS NULL`（物理驱逐过时旧版本防前摄干扰）、双时间窗 `valid_from <= V < valid_until`，以及全量 NFKC `memory_suppressions` 抑制过滤。
   - **第二步：4 路并行召回 + 加权 RRF 融合（$k = 60$）**：
     $$\text{Score}(d) = \left(\frac{w_{\text{lex}}}{60 + r_{\text{fts}}(d)} + \frac{w_{\text{vec}}}{60 + r_{\text{vec}}(d)} + \frac{w_{\text{graph}}}{60 + r_{\text{link}}(d)}\right) \times \text{TemporalDecay}(d) \times \text{ProvenanceBoost}(d)$$
     - **Route A（词法精确路）**：复用现有 `memory_fts` + `note_fts`（CJK Trigram + 短词 `LIKE`），保底精确人名、金额、日期、型号、代码符号；
     - **Route B（语义向量路）**：`VectorIndexPort`（`512d Int8` 余弦相似度 Top-30），覆盖同义表述与中英跨语查询；
     - **Route C（双时间 & 激活衰减路）**：对 `pinned = 1` 零衰减；普通记忆采用平滑 ACT-R / 艾宾浩斯半衰期（结合最近访问时间与命中频次动态强化，而非一刀切线性过期）；明确带时间词查询（如“上个月/去年底”）自动下推 `validAtMs` 窗口；
     - **Route D（显式链接 1 跳扩展路）**：对 Top-5 种子命中，沿 `note_wiki_links`（双向 `[[wikilinks]]`）与 `entity_provenance_edges` 做有界 1 跳扩展（`<= 16` 邻居，遵循同样舱室可见性门禁）；轻量 PPR 作为消融开关，**仅在等预算盲测证明 `Recall@10 >= +10pp` 且 P95 增量 `< 15 ms` 时默认开启**。
   - **第三步：深读按需下钻（`L2`）**：命中某篇个人 Wiki 页面时，动态槽默认仅注入命中的相关 `NoteSection`（按 `note_sections` 章节索引）+ 记忆引用卡片，避免把整篇长文灌爆上下文；`S2` 内核需要全貌时再调用 `note_read_section` / `openMemory` 展开。

### 4.5 Ring-0 隔离、归档唤醒、0 字节彻底遗忘与纯 Markdown 开放导出保障

| 安全与主权不变量 | 具体工程闭环设计 | 机械验证门禁 |
| :--- | :--- | :--- |
| **舱室隔离 & Mode A 硬锁** | 所有向量表、Wiki 链接表、编译批次表均带 `compartment_id`；共享空间 Mode A 查询强制 `compartment_id = strictCmp`；盲审舱室 `cmp_isolated_*` 强制 `indexInFts: false, indexInVec: false, allowWikiCompile: false`。 | 扩展 `tests/boundary.test.ts` 与跨空间非干涉测试，验证盲审与 Mode A 间 `0` 向量/反链/存在性侧信道泄露。 |
| **形式化遗忘（Archive / Wake）** | 归档空间/协作者/记忆/Wiki 页时置 `lifecycle_state = 'archived'`；向量检索与 Wiki 反链默认过滤归档项（0 干扰、0 丢失）；用户一键「唤醒」或开启 `includeArchived: true` 瞬间恢复原权重与反链可见性。 | 单元测试验证归档后 4 路召回返回 `0` 命中，唤醒后原位完整恢复且不触发重复 Embedding 计费。 |
| **0 字节彻底遗忘（Forget）与多空间挂载边界** | 在 `MemoryProjectionStore.purgeCompartmentProjection` 与 `executeCompartmentShred`（`compartment-shred.ts:299-317`）同一 `BEGIN IMMEDIATE` 事务中联动清除：<br>1. `memory_embeddings`（`WHERE compartment_id = ?`）；<br>2. 若启用 `sqlite-vec` 加速表，执行 `DELETE` 并在同流程触发安全表重建/清零（防 Issue #178 / 影子页残留）；<br>3. `note_space_mounts`（对**空间独占笔记**整篇物理销毁；对**多空间挂载的自由个人笔记**仅解除该空间的挂载记录、保留其他空间与个人知识库中的原文，同时清零该空间在自由笔记上留下的受污染 `silan` 编译块）；<br>4. `note_wiki_links`（`WHERE src_compartment_id = ? OR dst_compartment_id = ?`，避免暴露曾指向已遗忘舱室的标题残影）；<br>5. `note_block_source_compartments` 关联的受污染 `silan` 编译块（保留同页无关人工块），并同步重算 `note_fts`（`optimize`）；<br>6. `wiki_compile_batches` 与 `ingest_watermarks`；<br>7. 事务提交后执行严格 `PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM` + 二次 WAL 截断（遇并发读阻塞抛出 `IncompletePurgeError` 绝不静默放行）。 | **二进制物理清零测试**：写入含独特标记串与独特向量特征的舱室数据（含独占笔记 + 跨空间挂载的自由笔记）→ 对该空间执行彻底遗忘 → 对 `cognition.sqlite`、`-wal`、`-shm` 做原始 Buffer 字节搜索，断言 **该空间独占明文与向量残余 = `0` 字节**，且其他空间挂载的无关自由笔记毫发无损。 |
| **纯 Markdown 开放导出** | 扩展 `packages/ports/src/backup/open-export*`：导出目录含 `daily/YYYY-MM-DD.md`、`wiki/<slug>.md`、`spaces/<space>/...`；每文件含纯净 YAML Frontmatter（`title / kind / tags / updated / aliases`）与可读 Markdown 正文，默认去掉内部 HTML 块锚点（`includeAnchors: false`），支持选择 `[[wikilinks]]` 或标准相对 `[标题](./slug.md)` 链接；严格沿用 `collectShreddedState` 排除已彻底遗忘与隔离舱室。 | 导出产物不依赖任何 Silan 工具，直接可在 Obsidian / Typora / VS Code / 任意纯文本编辑器中无损打开与互链跳转。 |

### 4.6 与「知识中枢 3 视角」、无边笔记画布及 `SurfaceSpec` 活卡片的无缝衔接

- **与「知识」中枢 3 视角零摩擦合一（对齐 [`docs/design/DESIGN_PRINCIPLES.md`](../archive/design/DESIGN_PRINCIPLES.md) §二.1）**：
  - `全部资产`：统一展示动态笔记、**个人 Wiki 概念/实体/目录页**、往日 `Today` 日记与无边画布（轻量筛选芯片：`全部 / Wiki 知识页 / 日记 / 动态笔记 / 画布`），点开任意 Wiki 页支持右侧安静抽屉看「反链与记忆引用」；
  - `阅读与摄取`：网页剪藏、语音纪要、`silan-ime` 捕获与本地文档的统一消化台，清晰标示「已沉淀至某 Wiki 页（可点击跳转）」或「待整理」；
  - `记忆与判断`：白盒呈现原子记忆、冲突候选与带翻案条件的判断史，并反向展示“该记忆正支撑哪几篇 Wiki 页面”。
- **与后续无边笔记画布（Infinite Canvas）的数据同源契约**：
  - 所有个人 Wiki 页、原子记忆、`Today` 块与判断史统一暴露稳定的 `KnowledgeNodeRef`（`{ kind, id, spaceId, compartmentId, title, summary, revision }`），`note_wiki_links` 与 `entity_provenance_edges` 直接投影为画布初始连线（`KnowledgeEdgeRef`）。
  - 用户在无边画布拖入一个概念页并点击「展开关联」，画布直接拉取其双向 `[[wikilinks]]` 与 1 跳支撑记忆自动排布成思维导图/证据板；在画布上连线两个概念页，也可反向写回一条真实的 `note_wiki_links` 关系——**画布只是空间视图，底层永远只有一份个人知识体**。
- **与后续 `SurfaceSpec` 声明式活卡片及 `Today` 可钉选小组件的零侵入对接**：
  - 在 `NoteBlockKind` 预留只读声明式嵌入类型（`kind: 'surface_card'`，内容为经 Zod 严格校验的 `SurfaceSpec` JSON，**绝不含任何可执行 JS/Lua**），并向 `Today` 开放同一套只读轻量查询原语（目标 `P95 <= 30 ms`，0 额外 LLM 调用），同时服务两类场景：
    - **钉选于 `Today` 主窗口的个人知识/回顾小组件**：
      - `today_wiki_pulse`（**今日 Wiki 脉络**：近 24h/7d 新生长或更新的个人 Wiki 概念页与新增反链）；
      - `recent_deliberations_review`（**近期判断回顾**：活跃 `Deliberation` 及其翻案前提提醒、周度反思摘要）；
      - `contextual_memory_echo`（**关联记忆提醒**：基于今日随手记文本或日期周期，通过轻量 4 路召回浮出的往日高相关记忆或“去年今日”回溯）；
      - `daily_followups`（当日及临期 **我来跟进 / 对方跟进** 清单）。
    - **内嵌于个人 Wiki 页面的动态视图卡片**：
      - `backlinks_list`（引用本页的所有 `Today` 日记、动态笔记与对话）；
      - `contradictions_and_flips`（本主题待核实矛盾与已翻案前提）；
      - `timeline_evolution`（本概念跨时间的双时间演变轨）。
  - 所有 `SurfaceSpec` 活卡片与 `Today` 日历查询强制走统一只读投影边界（接受 `QueryWindow { fromDate?, toDate?, spaceId?, includeArchived? }` 并强制绑定调用方 `MemoryAccessContext` / `GlobalSearchAccessContext`），在共享空间 Mode A、盲审舱室或只读导出时自动隔离/降级为静态 Markdown 摘要，彻底杜绝侧信道越权。

---

## 5. 分阶段落地方案、硬指标 SLA 与 Build vs. Adopt 选型矩阵

### 5.1 分阶段演进路线（每个阶段均有独立可证伪的验收门禁）

| 阶段 | 核心交付范围 | 关键工程内容 | 硬性可证伪验收门禁（不达标不进入下阶段） |
| :--- | :--- | :--- | :--- |
| **M2-P1 · 混合语义检索与盲测基线** | `memory_embeddings` 表 + `VectorIndexPort`（0 依赖 SQLite BLOB `512d Int8`）+ `EmbeddingPort`（API/Ollama）+ 4 路 RRF 融合 + 0 字节彻底遗忘测试。 | • 落 `packages/memory/src/{embeddings,hybrid-search}.ts`<br>• 复用现有 `memory_fts` + `note_fts` + `bitemporal` + `disclosure`<br>• 接入 `purgeCompartmentProjection` + `VACUUM` 物理清零<br>• 扩展 `evals/` 建立中英混合语义召回盲测集（跨词/跨语/时间更新/归档防干扰） | 1. 等预算盲测 **Recall@10 较纯 FTS5 基线提升 `>= +10pp`**；<br>2. 10k 条数据单空间在线召回 **`P95 <= 80 ms`**；<br>3. 彻底遗忘后原始文件扫描 **`0` 字节明文 + `0` 字节向量残余**；<br>4. 未配 Embedding 时诚实降级 `lexical_only` 且 0 报错。 |
| **M2-P2 · `Today` 今日随手记与全渠道静默吸收** | `Today` Daily Note 存储与路由 + 6 渠道统一摄取管道 + 异步情景提炼器（`MemCell`）+ 规范化 **我来跟进 / 对方跟进** 建议流。 | • `notes` 增量支持 `page_kind='daily'` & `daily_date`<br>• `routes-runtime.ts`、`clipper`、`audio`、`ime`、`Today` 接入异步非阻塞摄取队列（0-LLM 密钥/抑制词/熵预检）<br>• 轻量小模型异步提取原子记忆与提案跟进项<br>• 严格遵循 `<= 5%` 日预算账本与防投毒 provenance 分级 | 1. 对话首字与完整回复延迟 **增量 `= 0 ms`**（全异步后置）；<br>2. 恶意网页剪藏/外部提示词注入导致 **`0` 条 `stated/verified` 越权写入、`0` 次 `L0` 污染**；<br>3. `Today` 次日自动翻页且往日按日期 100% 可溯源；<br>4. 闲聊跳过率 `>= 60%`，单日正常使用提炼成本 **`<= $0.02/天`**。 |
| **M2-P3 · 个人 Wiki 睡眠期编译器与双向链接** | `[[wikilinks]]` AST 解析与 `note_wiki_links` 反链表 + 睡眠期 Wiki 编译器（`MemScene`）+ 块级防覆写与边注冲突 + 确定性 Lint + 纯 Markdown 开放导出。 | • 采用 `remark-parse` + `remark-wiki-link` + `yaml`（MIT/ISC）做 0-LLM 链接解析<br>• `note_block_source_compartments` 保障跨舱室局部清零<br>• 睡眠期编译器仅操作 `author: 'silan'` 块（复用 `HumanBlockProtectedError` + `applyBatchEdits`）<br>• 一键撤销整批编译（`restoreBatchSnapshots`）<br>• 升级 `open-export` 支持纯 Markdown 个人 Wiki 导出 | 1. **100% 人工块保护**：睡眠期编译对任意 `author: 'user'` 块覆写/删除/重排数为 **`0`**；<br>2. 冲突事实自动落入 **边注**（忽略 2 次自动静默归档）与冲突队列；<br>3. 整批睡眠编译支持 **1 键 100% 精确回滚**；<br>4. 跨 14 天连续模拟测试，人类手动整理耗时下降 **`>= 70%`**，且 Prompt Cache 命中率维持 **`>= 70%`**。 |
| **M2-P4 · 大规模加速、离线插件与画布 / `SurfaceSpec` 桥接** | 可选 `sqlite-vec@0.1.9` 加速后端（`> 20k` 向量自动切换）+ 可选 `@huggingface/transformers` 本地离线 Embedding 插件 + `KnowledgeNodeRef` / `SurfaceSpec` 活卡片投影 + 外部 Memory MCP 暴露 Wiki 概念页资源。 | • `SqliteVecAccelerator` 挂入 `VectorIndexPort`（配彻底遗忘重建 + 0 字节门禁）<br>• 可选本地 ONNX 插件独立加载不入核心依赖<br>• 暴露 `silan://wiki/{slug}` 与 `SurfaceSpec` 只读查询协议<br>• 探索基于用户审核日志微调本地 `S3` 小决策模型（Memory-R1 路线） | 1. 100k 向量下 `sqlite-vec` 分区召回 **`P95 <= 25 ms`** 且彻底遗忘物理清零测试绿；<br>2. 断网环境启用本地 Embedding 后端混合召回可用率 100%；<br>3. 无边画布与 `SurfaceSpec` 活卡片 0 存储复制、0 跨舱室越权。 |

### 5.2 成本与延迟硬指标 SLA 汇总

| 指标维度 | 目标硬红线 | 实现手段 |
| :--- | :--- | :--- |
| **在线上下文装配（`SituationFrame + L0 + L1 + 4路混合召回`）** | **`P95 <= 80 ms`**（单空间 `<= 10k` 条）；**`0` 次阻塞式 LLM 调用** | SQL 预过滤 + `512d Int8` 紧凑向量扫描（实测 2k 条 `12.19 ms`）+ 已有 `6.94 ms` `assembleL1` |
| **对话首字延迟额外开销（TTFT Overhead）** | **`0 ms`** | 记忆提炼与 Wiki 编译全部异步解耦至后置队列与空闲睡眠期 |
| **Prompt Cache 命中率（8 轮以上长对话）** | **`>= 70%`** | `L0` + `LivingSynthesis` 放静态前缀且无时间戳；动态混合召回仅放当轮动态槽 |
| **Embedding 生成成本** | **每 10,000 条记忆 `<= $0.05`**（云端 MRL 512d API）或 **`$0`**（本地 Ollama / 可选 ONNX） | 内容哈希去重（未变动块不重复嵌入）+ 低熵闲聊预过滤 |
| **后台睡眠期整理 + Wiki 编译日预算上限** | **硬封顶 `<= 5%` 用户日总额度**（默认 `<= $0.05/天`），单批条目封顶（如 `<= 50` 条/次） | 沿用 `MarginNoteStore` 事务级预扣-结算账本（`margin_quota_ledger` 模式）+ 非对称模型路由（小模型提炼、大模型仅做周级/高密度深度编译） |
| **向量存储体积开销** | **`<= 1 KB / 条`**（含元数据，`512d Int8` 向量体仅 `512 B`） | MRL 维度截断 + `Int8` 标量量化（较 `1536d Float32` 的 `6,144 B` 缩小 **12×**） |

### 5.3 Build vs. Adopt 选型矩阵（遵循 `DEV_WORKFLOW.md` §2 Step 3 反手搓门禁）

| 技术关注点 | 决策 | 选定库 / 方案（版本与许可证全部实证核验） | 边界与说明 |
| :--- | :---: | :--- | :--- |
| **阶段 1 本地向量存储与相似度扫描（`<= 20k` 条）** | **Build（薄适配 `<= 150 LOC`）** | Node 26 内置 `node:sqlite` 普通表（`memory_embeddings`）+ 纯 TS `Int8` 点积 | **0 新增依赖**、实测 `12–45 ms`、原生 100% 满足 `secure_delete + VACUUM` 0 字节彻底遗忘，无原生二进制兼容风险。 |
| **阶段 2 大规模本地向量加速（`> 20k` 条）** | **Adopt（可选按需）** | `sqlite-vec@0.1.9`（**MIT OR Apache-2.0**） | 包装在 `VectorIndexPort` 之后；利用 `PARTITION KEY` 分舱室预过滤；强制配合彻底遗忘表重建 + `VACUUM` + 二进制清零测试。 |
| **Markdown / YAML / `[[wikilinks]]` AST 解析** | **Adopt** | `unified@11.0.5` + `remark-parse@11.0.0` + `remark-gfm@4.0.1` + `remark-frontmatter@5.0.0` + `remark-wiki-link@2.0.1`（**MIT**）+ `yaml@2.9.1`（**ISC**） | 遵守 `TECH_STACK.md` §3.1 禁止手搓 Markdown/YAML/Wiki 链接正则解析器；供 `packages/notes` 增量解析双向链接与标准导出。 |
| **向量 Embedding 传输调用** | **Adopt（复用现有）** | 复用已安装 `undici@8.14.1`（**MIT**）+ `packages/ports/src/model/` 统一网关/Ollama | 包装为薄 `EmbeddingPort`，支持 MRL 维度截断、本地 Ollama 零出网与 `RuntimeCredentialLease` 密钥隔离。 |
| **可选纯本地离线 Embedding 运行时** | **Adopt（延迟可选插件）** | `@huggingface/transformers@4.3.2`（**Apache-2.0**） | 绝不默认打入核心依赖（遵守 `TECH_STACK.md:57`），仅用户开启“完全断网语义检索”时按需下载。 |
| **多路 RRF 融合、双时间过滤、睡眠期 Wiki 编译器、`Today` 流转引擎** | **Build（Silan 核心认知资产）** | `packages/memory/src/*`、`packages/notes/src/*`、`packages/cognition/src/*` | 深度绑定 Ring-0 舱室、`HumanBlockProtectedError`、`authority_epoch`、预算账本与 0 字节彻底遗忘，属于 Silan 不可替代的核心差异化层。 |
| **明确排除依赖（仅洁净室学习）** | **Reject / Clean-Room Only** | `basic-memory`（**AGPL-3.0**）、`logseq`（**AGPL-3.0**）、`khoj`（**AGPL-3.0**）、`Obsidian`（**闭源**）、`sqlite-vector`（**ELv2 源可用**）、`mem0ai` / `graphiti` / `letta` / `cognee` / `Orama` / `LanceDB` | Copyleft/闭源严禁安装或抄代码；宽松许可的重型外部运行时/双数据库引擎不引入以保护单库主权与彻底遗忘闭环。 |

---

## 6. 三类全人类画像中立性校验（Universal Human-First Gate）

遵循 [`docs/DEV_WORKFLOW.md`](../DEV_WORKFLOW.md) §2 Step 3「反开发者中心主义门禁」，检验本架构在三类截然不同人群日常使用中的自然度，确保**零工程术语泄露、零强制文件/语法门槛、零硬编码单一职业枚举**：

| 维度 | 画像 1：写作者 / 独立研究者 | 画像 2：小店主 / 线下品牌运营者（如社区烘焙店） | 画像 3：开发者 / 技术架构师 |
| :--- | :--- | :--- | :--- |
| **在 `Today` 随手记什么？** | 读书摘录、采访录音转写、突发章节灵感、网页政策剪藏；顺手记一句「周五前给编辑回第二章大纲（**我来跟进**）」。 | 手机 `silan-ime` 语音口述：“今天黄油供应商报价涨到 68 元/公斤，周末试做低糖开心果卷反响很好，让包装厂下周二寄新盒样（**对方跟进**）”。 | 排查故障结论、压测延迟数字、接口约束与评审意见；贴一段线上监控摘要与外部参考文章。 |
| **睡眠期静默编译出什么个人 Wiki？** | 自动生长出《城市更新田野观察》《核心受访者观点谱系》等概念页，正反论点附带**记忆引用**与原文链接；不改动作者手写的任何成稿段落。 | 自动沉淀出《原料与供应商台账》《热销单品与客群反馈》常青知识页：发现“黄油报价 68 元 vs 上月 61 元”时，不改写店主手写配方备注，只在页边挂 1 条安静**边注**提醒成本变动。 | 自动更新《架构决策记录》《模块边界与排障手册》并建立跨空间 `[[wikilinks]]`，且通过外部 Memory MCP 安全供受控 IDE/CLI 按需只读引用。 |
| **混合语义召回如何帮到当下？** | 问“之前哪篇访谈提到过社区公共空间运营难？”——即使原文写的是“菜场改造后的摊位续租率低”，512d 语义向量仍准确命中并带出处。 | 问“上次谁说甜度偏高来着？成本涨了多少？”——跨语音口语与账目表述直接召回对应日记与供应商页，不必记住当时存进了哪个文件夹。 | 问“为什么之前否决了独立图数据库？”——精确召回 `Deliberation` 裁决、翻案前提与关联性能基准笔记。 |
| **隐私与彻底遗忘体验** | 对保密调研受访者的专属空间一键**彻底遗忘**，所有摘录、向量、概念页关联引用瞬间物理清零，其他公开书稿毫发无损。 | 结束与某合作方试运营后，先**归档**（日常不再打扰，需要时可唤醒）；涉及保密配方或旧合作合同则一键**彻底遗忘**，安心无残留。 | 某客户项目完结或 NDA 到期时一键**彻底遗忘**该空间，包含向量索引、反链、MCP 授权与缓存全部清零；常规技术 Wiki 一键导出纯净 Markdown 归档。 |
| **中立性校验结果** | **PASS**：无代码术语，原生支持长文本引用、反链与人工稿件绝对保护。 | **PASS**：用户全程无需懂 Markdown / `[[双链]]` / 向量 / 数据库概念，只在 `Today` 说话打字，系统自动把碎片织成可随时查阅的经营手册。 | **PASS**：开放标准 Markdown + `[[wikilinks]]` 导出 + 外部 Memory MCP，不把小店主界面复杂化，也不阉割极客控制权。 |

---

## 7. Lev 绑定决策定调记录（Binding Decision Record · 2026-12-21）

> 以下 3 项核心决策已于 **2026-12-21 获 Lev 明确确认**，直接作为后续 Memory 2.0 × `Today` × 个人 Wiki 架构设计与实施计划的约束基线：

| # | 决策主题 | Lev 确认方案（生效基线） | 关键工程约束 |
| :-: | :--- | :--- | :--- |
| **1** | **`Today` 跨空间流转 & 笔记与空间解耦挂载** | **笔记/Wiki/日记原语不死绑单一空间，采用「个人知识真源 + 多空间挂载（`note_space_mounts`）」**；用户可点击按钮让 Silan 智能推荐相关空间，由用户确认/多选挂载到 1 个或多个空间（同时支持随时取消挂载）。 | ① 自由个人知识页可多空间零拷贝挂载；② 机密空间/共享空间 Mode A 仍保独占舱室隔离，挂入共享空间必须经最低披露确认生成受控快照（`shared_snapshot`）；③ 彻底遗忘某空间时，独占笔记 0 字节销毁、挂载的自由笔记仅解绑该空间并清除其派生编译块，不误伤其他空间。 |
| **2** | **首期 Embedding 模型配置与中转站自动识别** | **首期不默认捆绑 ONNX，由用户配置 Embedding 模型；产品内置「模型类型 / 价格 / 性能 / 维度 / MRL 能力表」**，用户在绑定中转站/网关时，由 Silan 自动拉取并识别出可用 Embedding 模型、展示价格与性能档位并给出首推项，用户一键确认即可启用。 | ① 复用现有 Provider Probe + `EmbeddingPort`（0 新增核心依赖）；② 价格与维度元数据直通 Silan 预算账本与 `memory_embeddings`；③ 网关未暴露可用向量模型时诚实降级 `lexical_only`，远期按需开放本地离线插件。 |
| **3** | **睡眠期个人 Wiki 编译默认节奏** | **自动整理（空闲/日终自动运行）**。 | 严格封顶 `<= 5%` 日预算、物理零触碰 `author: 'user'` 人工块（`HumanBlockProtectedError`）、冲突落安静 **边注** 与冲突队列、次日 `Today` 给 1 行安静回执并支持整批 1 键原子撤销（`restoreBatchSnapshots`）。 |

---

## 8. 核验来源索引（Verified Evidence Index）

1. **学术论文（均已联网核验 arXiv 编号）**：
   - HippoRAG (`arXiv:2405.14831`, NeurIPS 2024) & HippoRAG 2 (`arXiv:2502.14802`, ICML 2025)
   - Zep / Graphiti (`arXiv:2501.13956`, Jan 2025)
   - Mem0 / Mem0g (`arXiv:2504.19413`, Apr 2025)
   - A-MEM (`arXiv:2502.12110`, NeurIPS 2025)
   - Sleep-time Compute (`arXiv:2504.13171`, Apr 2025)
   - Memory-R1 (`arXiv:2508.19828`, Aug 2025)
   - LightRAG (`arXiv:2410.05779`, Oct 2024)
   - Hindsight (`arXiv:2512.12818`, Dec 2025 / ACL 2026)
   - EverMemOS (`arXiv:2601.02163`, Jan 2026 / ACL 2026)
   - SimpleMem (`arXiv:2601.02553`, Jan 2026)
   - LoCoMo (`arXiv:2402.17753`) & LongMemEval (`arXiv:2410.10813`) & MemoryAgentBench (`arXiv:2507.05257`, ICLR 2026)
   - Proactive Interference & Selective Forgetting: PI-LLM (`arXiv:2506.08184`), Forgetful but Faithful / MaRS (`arXiv:2512.12856`), SleepGate (`arXiv:2603.14517`), Oblivion (`arXiv:2604.00131`), FSFM (`arXiv:2604.20300`)
   - Embedding Inversion Security: Vec2Text (`arXiv:2310.06816`, EMNLP 2023)
2. **npm 与 GitHub 实测核验（2026-12-21）**：
   - `sqlite-vec@0.1.9` (`MIT OR Apache-2.0`, PR `#268` / Issue `#178` 核验)、`@orama/orama@3.1.18` (`Apache-2.0`)、`@lancedb/lancedb@0.42.1` (`Apache-2.0`)、`@huggingface/transformers@4.3.2` (`Apache-2.0`)、`unified@11.0.5` (`MIT`)、`remark-parse@11.0.0` (`MIT`)、`remark-gfm@4.0.1` (`MIT`)、`remark-frontmatter@5.0.0` (`MIT`)、`remark-wiki-link@2.0.1` (`MIT`)、`yaml@2.9.1` (`ISC`)、`marked@18.4.2` (`MIT`)、`mem0ai@3.3.1` (`Apache-2.0`)、`@letta-ai/letta-client@1.12.1` (`Apache-2.0`)。
   - 非宽松/闭源清单核验：`khoj-ai/khoj` (`AGPL-3.0`)、`basicmachines-co/basic-memory` (`AGPL-3.0`)、`logseq/logseq` (`AGPL-3.0`)、`Obsidian` (闭源专有)、`silverbulletmd/silverbullet` (服务端 `MIT` / Desktop 专有)、`foambubble/foam` (`MIT`)、`vectorize-io/hindsight` (`MIT`)、`EverMind-AI/EverMemOS` (`Apache-2.0`)、`getzep/graphiti` (`Apache-2.0`)、`topoteretes/cognee` (`Apache-2.0`)。
3. **本机运行时实测（Node `v26.15.1`）**：
   - `node:sqlite` `DatabaseSync(':memory:', { allowExtension: true })` 原生支持 `loadExtension` / `enableLoadExtension`；
   - SQLite BLOB `512d Int8` 纯 JS 扫描实测：2,000 条 `12.19 ms`、10,000 条 `45.28 ms`。
