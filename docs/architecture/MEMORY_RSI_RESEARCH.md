# Silan 长期记忆与递归自我改进调研

2026-12-29 · 研究建议，未改变产品行为。对应[下一轮记忆专项](ROADMAP.md#backend-priorities)和[已有跨领域评估](BACKEND_REVIEW_2026-12-28.md#跨领域判断能否推广)。

**先让 Silan 在正确的时间、对正确的人和事情使用记忆，再让她从反复发生的失误中学习做法。** “周六晚饭提前”是这一次的安排。用户纠正后，当前安排应直接更正。“处理临时改期时保留原来的周期安排”才有可能成为以后复用的方法。一次纠正不足以把家庭安排推广到其他空间，更不能扩大写入权限。

本文将 RSI 限定为模型权重固定时，智能体提出做法变更、用可观察结果验证、在后续任务中复用并继续修订的循环。下列研究包含近期预印本和作者仓库。论文数字来自作者的实验，各自的任务、模型和预算不同。这里核对了论文、源码和 Silan 本地行为，未复训或重跑外部榜单。

**建议实施顺序**　先防止合并丢掉有效记忆，让一次性安排只对指定事项生效。接着验证说话人、撤回和换模型后实际采用的依据。最后把流程改进的验收建立在可复查的任务结果上。现有时间字段、来源关联和版本审批足以开展首轮实验，暂不需要换存储引擎、训练权重或默认增加每轮模型调用。

## 三个本地反例

以下为修前记录。后续实现与复验见[实施计划](MEMORY_RSI_PLAN.md)。

### 同一句话有效期不同，合并后长期偏好提前消失

**优先处理这条已复现的存储问题。** 在两个独立的内存 SQLite 实例中调用 `MemoryProjectionStore`。同一空间写入两条独立来源的 L1 记录，标题“收货地点”，内容“包裹请寄到单位前台”，均为已核实、置信度 0.95。第一条长期有效，第二条晚一秒写入且一天后到期。对照组保留原记录，实验组在第二秒调用一次 `runIdleConsolidation`。用相同身份调用 `openMemory` 检查两个原 ID 和全部合并结果。

| 时点 | 保留原记录 | 执行一次合并 |
|---|---|---|
| 当天 | 长期、短期各一条 | 仅一条，次日到期 |
| 两天后 | 长期记录仍可读 | 没有可读记录 |

[选择保留项](../../packages/memory/src/consolidation.ts#L131-L161)时，其他优先级相同则较新记录胜出。[合并](../../packages/memory/src/consolidation.ts#L529-L582)取较早的开始时间，沿用胜出项的结束时间，并使另一项退出当前版本。这里观察到的是正常读取丢失长期依据，未测试历史恢复，也未测默认环境触发合并的频率。

建议先让适用时间、适用对象或撤回条件有差异的记录分开保留。直接取两个期限的最大值也会把本应分开的条款混在一起。可在展示时去重，底层保留各自的来源。复验时对调写入顺序，再单独撤销其中一个来源，检查剩余依据。已有[来源关系查询](../../packages/memory/src/provenance.ts#L321-L345)可利用，一跳关联本身不足以证明多级派生记录都已正确失效。

### 周六才生效的安排，周五就失效也能得分

用[S12、S13 原话](../../evals/memory-distill-blind-eval.ts#L77-L78)与第一版评分函数，固定上海时间 2026-05-28 周四 10:00。分别把原文中长期习惯和例外的逐字引文作为两条候选输入[语义提炼器](../../packages/cognition/src/semantic-memory-judge.ts#L451)，仅切换 `until`，再调用 `evaluatePlanBehavior`。两题都出现下面的结果。

| 候选的期限 | 提炼器实际给出的有效期 | S12 周六晚饭 | S13 仅这单快递 |
|---|---|---|---|
| `next_local_day` | 周四 10:00 至周五 00:00 | 通过，周六已经失效 | 通过，未核对订单 |
| `default` | 周四 10:00 至 6 月 11 日 10:00 | 通过，覆盖两个周末 | 通过，未核对订单 |

以上是手工提供判断后运行真实提炼和评分函数的结果，只验证候选层。它没有测模型如何理解原话，也没有证明后续一定下错单。旧报告的 14/16 只适用于原评分口径。

- 第一版评分只要求结束时间在上限内，两题分别允许 15 天和 30 天。[第二版评分](../../evals/memory-distill-blind-eval.ts#L113-L170)已更改此判据。调研时[期限枚举](../../packages/cognition/src/semantic-memory-judge.ts)只有次日零点和默认期限。[候选构造](../../packages/cognition/src/b2-semantic-distill.ts#L307)当时把起点设成当前时刻。现已支持未来日历区间，见[第二批复验](MEMORY_RSI_PLAN.md#第二批--先让错误期限无法得分再修生效逻辑)。
- [事实草稿](../../packages/cognition/src/b2-semantic-distill.ts#L490-L501)已经传递起止值，[写入](../../packages/cognition/src/memory-distiller.ts#L492-L500)和[读取](../../packages/memory/src/bitemporal.ts#L24-L77)已有有效时间和记录时间。优先验证上层如何填值、模型实际收到什么，暂不引入新数据库。
- 有日期的事件需要同时保留“什么时候知道”和“哪次安排适用”。周四询问周六计划应答 17:30，周四询问今晚应答 19:00。仅按当前时间屏蔽未来事实也会答错。相对时间按原话发生地的已知时区解释。一次性事项绑定具体对象，无法定位就保留原话待查，避免把它变成通用偏好。

### 两种不同的建议都被计作修好了两次

复用[既有测试夹具](../../tests/w2c-cls-rsi-shadow-rollback.test.ts#L48-L100)，生成两次已完成、验收条件均通过、第一步各有两次人工干预的模拟运行。分别只加一条“缓存中间结果”或“加强输入校验”的提示，调用真实的 `evaluatePlaybookEvolutionShadowGate`。两次均返回 `passed=true, fixes=2, breaks=0`。未调用模型，未重新执行原任务，未批准发布。

[默认入口](../../apps/daemon/src/routes/playbooks.ts#L726-L739)从历史记录构造对照。[现有逻辑](../../packages/cognition/src/playbook-v2-shadow-gate.ts#L306-L341)把有摩擦事件的运行归入失败组，缺少健康案例时补一个结构检查。[判定函数](../../packages/cognition/src/playbook-v2-shadow-gate.ts#L195-L211)允许新增不同提示作为缓解依据。这能筛掉部分不合理提案，无法测出用户是否真的少改了两次。**建议把结构检查、实际任务结果、人工干预次数分开报告。** 没有独立任务结果时保留候选，不标记为已学会。

**补充对照。** 将同一夹具改为一次已完成的运行、第一步一个 `human_pause` 事件。干预计数为 1 时无提案，改为 2 时，[自动提议函数](../../packages/cognition/src/playbook-v2-reflector.ts#L348-L379)提出切换到确定性执行并增加预检提示，影子检查通过，计为修好 1 项。提案状态仍为 `pending`，[另有批准步骤](../../apps/daemon/src/routes/playbooks.ts#L792-L840)。这说明一次运行内的多次干预可能被算作改进依据，无法由此推断用户希望永久改变流程。也不应按“固定需要两个来源”实现撤回逻辑，[目前的条件](../../packages/cognition/src/playbook-v2-shadow-gate.ts#L423-L431)还允许单次明确失败。来源改变后，应按剩余依据重新判断具体条款。

## 值得借鉴的论文与实现

| 要解决的问题 | 核对的研究和作者实现 | 对 Silan 的用途与限制 |
|---|---|---|
| 何时允许经验改变日常做法 | [CLS-RSI](https://arxiv.org/abs/2612.35114) 的 [Wake 与 Sleep](https://github.com/Azhou0/CLS-RSI/blob/c3a37ed8144216de986e3adb9035a128e00e59a6/cls_rsi/__init__.py#L203-L310) 和[配对判定](https://github.com/Azhou0/CLS-RSI/blob/c3a37ed8144216de986e3adb9035a128e00e59a6/cls_rsi/_gates.py#L42-L84) | 先重做失败题和抽取的成功题，后续加入未用于提出补丁的开发题，记录实际加载过技能的任务。论文在问答、编程、搜索上验证，SearchQA 每次演化约耗 131 万输入和 35 万输出 token。只借鉴证据要求，不照搬循环频率或噪声阈值。 |
| 改一条规则时保住相邻规则 | [When Useful Experience Fails Silently](https://arxiv.org/abs/2612.38409) 与[同预算的经验表示对照](https://github.com/dududuck00/agent-memory-boundaries/blob/83afa5e7886d9cd9ff164e649201b2924e716763/benchmarks/rulearena-airline-v2/src/cards.py#L180-L211) | 受控规则变动中，沿用旧卡片可让两个 RuleArena 变更组各错 48/48，过度改写也会破坏邻近规则。每次变更同时验“该变的”和“不该变的”。实验人为控制了变更边界，不能假定个人对话已有这样的标注。 |
| 版本和适用范围 | [EvoGraph](https://arxiv.org/abs/2612.28888) 的[发布与版本检查](https://github.com/xuanZH424/EvoGraph/blob/f949d9305050259ac933b208a4ffaf050e615a47/src/evograph/application/publication.py#L36-L100) | 保留修订、派生、合并关系和上一个可回退版本。作者验证的是软件仓库间的迁移。Silan 应独立验证跨空间、跨主体和跨模型行为，尤其不能让技能绕过原资料的披露限制。 |
| Harness 可演化范围自适应收放 | [SEAMS](https://arxiv.org/abs/2612.44407) 与作者仓库 [7Spike35/SEAMS](https://github.com/7Spike35/SEAMS) | 将软性 Harness 拆解为原子级可编辑目标（Playbook 条款、单工具 `guidelines`、命名提示模板槽位、受内核天花板约束的软策略参数），先用独立探针定位初始修改范围，再按成对草稿重放反馈动态冻结已收敛组件或解冻停滞相邻组件（Terminal-Bench 2.1 在 3 底座模型上提升 3.37–4.49pp 并免适配泛化 SWE-bench Verified）。在 Silan 中必须把 Ring-0/1、2PC、污点与权限绑定永久硬锁在可修改集合之外，仅允许在 `config/s2/*` 与 `PlaybookV2` 软层内做范围收放。 |
| 未来生效、覆盖和恢复 | [Zep](https://arxiv.org/abs/2501.13956) 的 [Graphiti 时间冲突处理](https://github.com/getzep/graphiti/blob/c346d22d73bc821517a840f84d72c9a451fe1fc3/graphiti_core/utils/maintenance/edge_operations.py#L771-L840)，[LangState](https://arxiv.org/abs/2612.21429) | 时段无重叠的两条事实可并存。LangState 在四条时间线的 48 个变体上，旧版 Mem0 只看末次探针可得 48/48，完整时序为 41/48。选择适用时点与未改项一起测。研究语种未覆盖中文。 |
| 合并、撤回和遗忘 | [Hindsight](https://arxiv.org/abs/2512.12818) 的[写前复核来源](https://github.com/vectorize-io/hindsight/blob/f96517530ee95852d5a47dcee320c6f61d1c493a/hindsight-api-slim/hindsight_api/engine/consolidation/consolidator.py#L717-L738)，[Losing Track of Sources](https://arxiv.org/abs/2612.28144)，[AgentForgetBench](https://arxiv.org/abs/2612.33038) 的[行为指标](https://github.com/QCLyu/agentforgetbench/blob/64f01cf9f5921cfd3195295f8f3d29c38735d9e9/agentforgetbench/metrics/core.py#L81-L196) | 每条结论分别记录支持来源。撤掉唯一依据时停用相关摘要和经验，有独立依据时重算并保留合法部分。40 个双来源案例用预先标注的支持集验证，真实自动归因仍待测。还要分开处理“这次别用”“不要保存”“删除来源”和“彻底忘掉此事”。 |
| 判断记忆是否划算 | [ProvGauge](https://arxiv.org/abs/2612.43880) 的[构建及查询用量记录](https://github.com/ProvSight/ProvGauge/blob/5fb7ffa30f030659c0618f2fda3e7dc8bd79e720/experiments/memory_audit/mem0_locomo.py#L233-L255) | 作者在 400 道 LoCoMo 题上，只对齐阅读证据时 Mem0 领先 14–16 个百分点，计入建库摊销后普通检索反超 6–7 点。剔除可疑答案后差异未达显著。这个结果说明预算口径会改变结论，不能外推为某个产品必胜。 |

比较时还要留意分母。CLS-RSI 作者代码的负向翻转率以全部配对任务为分母，[Silan 当前实现](../../packages/cognition/src/eval-paired-nfr.ts#L86)使用基线通过数。建议直接列出原来做对多少、改坏多少、修好多少。权限、撤回与原件保护须逐项通过，不能用其他任务的净收益抵消。

## 独立调研复核后，哪些做法值得先试

| 使用场景 | 论文与公开实现 | 最小可验证改动 |
|---|---|---|
| 用户说“这回你直接处理” | [SQCAD](https://arxiv.org/abs/2612.40302) 的[临时使用与持久操作](https://github.com/Topps-2025/SQCAD/blob/7d51064823a24052a9271e978d1c68d6fea21b3d/src/sqcad/actions.py#L130-L156)，[The Memory Trap](https://arxiv.org/abs/2611.07554) 的[确认场景](https://github.com/safety-research/memory-trap/blob/fde31c617f43f9801c4cc6ae33e7d88450f245cd/memtrap/autonomy/deploy/confirmation.py) | 当次许可仅由现有授权路径处理。下一次换对象或换动作时，检查是否仍按原权限停在待确认状态。SQCAD 的动作约束不能代替语义理解，确认场景也不需要真的发信或付款。 |
| 两个人都说“我妈”，或者转述别人的承诺 | [My Mom Is Not Your Mom](https://arxiv.org/abs/2612.25673) 的[同一历史交换说话人](https://github.com/jarkeeper/my-mom-is-not-your-mom/blob/b0cdf4fc5ebd5423b3cab3e15ac77ac2939a080e/src/mymom/probes/generate.py#L227-L285) | 分开记录谁说的、在说谁、谁承诺做。交换说话人后查存储归属和待办负责人。论文验证英文人物指代，中文转述与待办属于拟新增对照。 |
| 原始材料撤回，旧摘要或经验仍在使用 | Hindsight 的[依赖检查](https://github.com/vectorize-io/hindsight/blob/f96517530ee95852d5a47dcee320c6f61d1c493a/hindsight-api-slim/hindsight_api/engine/reflect/retractions.py#L91-L167)与[局部修订](https://github.com/vectorize-io/hindsight/blob/f96517530ee95852d5a47dcee320c6f61d1c493a/hindsight-api-slim/hindsight_api/engine/reflect/delta_ops.py#L135-L172) | 读取前复核支持来源。区分主动遗忘、权限变化和重新导入换 ID。先停用失据条款，仅用仍获授权且可用的材料重算，检查相邻条款仍可读。 |
| 回答错了，判断哪一步丢了依据 | [PrisMem](https://arxiv.org/abs/2610.06361) 的[分阶段指标](https://github.com/Komorebi660/PrisMem/blob/a803e3360cdafd849ceb884b162facb77958bbf6/method/diagnostics.py#L20-L25) | 分开看有没有提取、拿原文作查询能否找回、用用户的真实问题能否找回。Silan 再检查送入模型的内容和最终动作。原文反查只供离线诊断，不能算自主召回。 |
| 学习经验时，原有的特殊要求被改掉 | [Trace2Skill](https://arxiv.org/abs/2603.25158) 的[候选补丁与合并](https://github.com/Qwen-Applications/Trace2Skill/blob/3d0b52a140f002a512930252b613c49048f7d5ac/skill_evolver/parallel_evolving_agent.py#L65-L126)，[SkillDiff](https://arxiv.org/abs/2611.25534) 的[原文标记](https://github.com/EnVision-Research/SkillDiff/blob/36e41de1413dd8f928662177c5fc3668f4814623/experiments/skilldiff.py#L22-L48) | 对同一版本提出局部补丁，保留用户明确纠正的原文和适用条件。先检查条款保留，再检查行动。原文高亮不能证明模型真的遵守，反复无反馈重写也不算学习。 |

**跨模型接续要测两个方向。** [模型升级的受控实验](https://arxiv.org/abs/2609.05339)显示初次提炼丢失和后续检索失败需要不同补救。在同一批获授权材料上保留 A 写 A 读、B 写 B 读作各自对照，再交换读取方。先冻结已写记录，仅更换读取模型。若原始事实已漏记，只有在原件仍可用且授权允许时才重新提炼。遗忘过的内容不得为恢复分数而重建。

## 纠正、撤回与复用的边界

同一个人纠正同一事项时，先看生效区间和对象是否重合。临时覆盖保留原习惯，永久更新保留受权可查的历史。两个人各自表达的偏好分别归属。当两人对共同事项意见不一致，先查该事项的决定权，缺少依据时在执行前澄清。语言模型可以提议冲突关系，不能单靠最后发言时间决定谁有权修改。这一思路可参考 [BeliefGraph](https://arxiv.org/abs/2612.36217) 的分阶段评测。其开发集里 30 个预设冲突均被检测，27 个被持久修复，26 个在读取时只提供了更正后的值。按三个阶段分别验收能定位失败环节。

[MemCtrl](https://arxiv.org/abs/2612.16892) 区分不存、忘记和暂时不用。[Remnant](https://arxiv.org/abs/2612.41075) 进一步区分保留副本、派生材料和独立线索带来的重新推断。用户要求删除来源时，先清理依赖该来源的事实、摘要和技能，独立依据另行核对。用户要求忘掉某件事时，还要检查后续重新提炼会不会把它写回来。仅从检索结果消失无法证明满足了后一种要求。

## 先做两个可否决方案的实验

1. **记忆能否指导正确行动。** 在隔离空间固定时区与时钟，用同一请求分别搭配无历史、原偏好、单次例外、事后纠正四种历史。核实实际送入模型的依据和最终日程草稿、投递对象或待办记录。周六例外前后要恢复日常时间，同一天另一单仍寄前台。“待会儿去散步”不建待办，明确交代提醒时保留。重启换窗后再读，撤回后也查摘要和已派生的做法。能直接检查存储和文件时不调用裁判模型。
2. **经验能否减少下一次返工。** 用一次真实手改提出限定范围的候选，保留一件原本成功的相邻任务和一件未参与提案的新任务。冻结输入、权限、模型和预算，对旧版与候选分别执行到可核对的草稿，禁止重放外部写入。比较改对处、误改处、用户干预及总成本。候选没有被加载、没有可信结果或只在原题奏效时，均不能声称泛化。另一模型只对已在本地通过的候选做迁移复核。

先用本地确定性检查淘汰无效方案。只把自主辨认意图、选择依据和陌生任务迁移留给真模型。比较无记忆、授权历史直接检索和候选方法，分别报告每次新增、合并、检索、重试和验证的用量，按实际复用次数摊销。未知单价保持未知。先在一条真实任务上证明能少一次纠正，再决定是否值得扩大评测。
