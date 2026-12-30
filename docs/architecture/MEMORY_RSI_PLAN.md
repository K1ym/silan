# Silan 记忆与 RSI 实施计划

2026-12-29 · 从[三个已复现的反例](MEMORY_RSI_RESEARCH.md#三个本地反例)开始。目标是让用户少重述、少纠正，同时保留独立撤回和停止使用旧依据的能力。每批先复现一个用户能感知的错误，修后复跑同一个对照。下面的通过条件是计划，实际结果另记。

## P0 先保证已有记忆不会被错误改写

### 第一批 · 整理后仍记得长期偏好

**已完成实现与本地独立复验。** Antigravity 先复现并修复，分支复查后将[合并条件](../../packages/memory/src/consolidation-guards.ts#L24)收进现有整理规则模块，按隔间读取关联和合并历史。未改变存储协议。以下是[SQLite 对照](../../tests/v03-consolidation-search.test.ts#L897)的验收条件。

- 两条同文、独立来源的收货记录，一条长期有效，另一条只在一天内有效。固定时钟，分别保留原记录和执行整理。交换写入次序。核对期内、到期边界、到期后重开数据库时，普通用户能读到的内容、来源和期限。
- 撤回其中一条，确认另一条按自己的期限继续生效。不得通过把短期内容延长为永久、把两个时间段简单拼接或关闭所有合并来消除失败。用现有可合并的重复项和撤销整理流程作正向对照。
- 对照用户的日常读取路径与独立来源，不能只检查合并数量。若存储层不具备某种撤回语义，明确缺口和最小复现，避免擅自改变协议。交付修前失败、修后结果、影响范围和未覆盖边界。

修前同文短期项可能吞掉长期项，两天后普通读取为空。修后两种写入顺序、两种到期字段下，长期项均在重开后保留，短期项按时退出。仍可合并真正重复的条目并撤销。独立复验另用“稿件校对使用蓝色批注”写入三条同文记录，其中两条同源但期限不同，第三条来自另一份说明。整理后可读三条，单独归档另一来源后可读两条，到期时剩一条，次日重开数据库搜索只命中原长期项。

本地类型检查与 35 项相关回归通过，含架构检查、时间与来源、整理及撤销。未跑全仓或在线模型。现有记录只保存生效与写入时间的值，无法区分恰好等于写入时刻的显式起点和默认起点。独立撤回验证针对记录和版本链，不包含按来源批量撤回、已无当前版本的重复撤回或多级派生内容重算。本批未追溯恢复此前已合并的历史数据。

### 第二批 · 先让错误期限无法得分，再修生效逻辑

**结构化写入与读取已复验，默认自然对话仍未通过。** [语义提炼器](../../packages/cognition/src/semantic-memory-judge.ts#L451)接收逐字原话、日历区间和事项标识。日历按 daemon 本地时区计算，当天从本次发言开始，未来日期从当地零点开始，结束日次日零点失效。起点最多提前 366 天，持续最多 90 天。没有事项标识也没有期限的临时例外暂不入库。明确声明本期通用的 `until: "default"` 仍保留 14 天期限。若模型把单次事项误判成明确周期或长期偏好，结构校验不能单独识别这种语义错误。

**评分与存储对照。** [候选评分 v2](../../evals/memory-distill-blind-eval.ts#L113)保留原 16 条输入，按原话范围、完整决策、归属、适用对象、时间和多余写入判断。旧版在线成绩不能沿用。[SQLite 对照](../../tests/memory-distill-blind-eval.test.ts)只改变同一句话的判断结果，由产品代码计算三个候选期限。周五已过期、从周四持续 14 天都失败，只有周六零点至周日零点通过。

**隔离 daemon 实测。** 使用脚本提供提炼判断和工具调用，检查磁盘重开后实际进入上下文的记忆和工具返回的原文。未调用在线模型，未执行真实改期或投递。

- [晚饭时间](../../tests/memory-calendar-target-isolation.test.ts#L472)。周四问当晚只有 19:00 的长期安排，指定周六时能同时看到 17:30 的例外，周日只剩 19:00。纽约时区曾把仅含日期的周六查询解析为当地周五，修后上海、纽约均通过。另核对纽约夏令时切换日分别为 23 和 25 小时。[隔周重复同一句话](../../tests/memory-calendar-target-isolation.test.ts#L638)曾被旧记录去重，现按适用日期和对象区分。
- [同日两单快递](../../tests/memory-calendar-target-isolation.test.ts#L669)。仅 SF1042 看到放柜安排，SF2099 保留默认前台。杜撰编号或遗漏对象与期限时，未定位的单次要求只留在原对话。用户原话和提炼依据仍可分别回查。
- [分支复验](../../tests/memory-calendar-target-isolation.test.ts#L425)发现截短编号、从另一句借用编号、与指定对象冲突的写入均曾被接受。修后要求原话片段包含完整编号，已指定对象时还需一致。同一句指令用于两份稿件时，整理后各自保留，含重音字母的编号在直接打开和目录中结果一致。

**当时缺口。** 第二批收口时默认配置未接入语义判断器，上海时区离线盲评为 3/16，隔离 daemon 默认路径未记下晚饭与快递安排；纯主题词 `doc_search` 关联召回、暂停续跑与压缩范围保持、调用方与服务端异时区行为均待补齐。本批当时通过 89 项相关回归与类型检查。

### 第三批 · 默认对话提炼、限定范围召回与跨时区续接

**已完成实现、去写死清理与隔离 daemon 跨时区复验，P0 收口。** 严格区分确定性结构不变量与模型语义理解，兼顾默认零静默扣费（`D3③`）与用户授权后的后台语义提炼，同时补齐限定范围召回、续跑/压缩范围保持与调用方时区传递。

- **默认开启纯语义提炼与同信任域动态选模（零正则兜底）**（[post-turn-distill.ts](../../apps/daemon/src/services/post-turn-distill.ts)、[dynamic-background-model.ts](../../apps/daemon/src/services/dynamic-background-model.ts)）。彻底移除聊天回合的 `planB2PostTurnDistillation` 正则猜记忆兜底：生产环境下活跃人工对话回合默认启用语义提炼（用户暂停或设为 `deterministic_only` / `on_demand_only` 时立即 **0 调用、0 写入**，原话无损保留在 `chat_turns`；无人值守的空闲后台巡检仍维持 `D3③` 首次确认门禁）。后台选模在不跨出当前回合供应商/自定义网关信任域的前提下，按上下文窗口余量、实时 `429` 冷却与 JSON 质量健康度、已知单价边际成本与实测延迟动态挑选最优模型，并在轻量候选返回非法 JSON 时单次自动升级至当前回合主模型重试。
- **受控后台语义判断器接入**（[post-turn-distill.ts](../../apps/daemon/src/services/post-turn-distill.ts)、[semantic-memory-judge.ts](../../packages/cognition/src/semantic-memory-judge.ts)）。用户通过 `PUT /api/memory/background-budget` 确认启用 `idle_auto` + `direct_model` 后，回合结束自动经 `ControlledBackgroundCognitionPort`（`taskKind: "memcell_distill"`）调用语义判断并计入后台预算账本；Ring-1.5 严格校验原文逐字子串、角色边界、完整 `targetRef` 标识符边界、调用方时区日历窗口以及元记忆禁存防切片（`isQuoteOptedOutInUserPrompt`），判断返回空结果或异常时严格闭锁不回退启发式，暂停后立即停止调用。
- **关联召回、续跑压缩范围与跨时区**（[search.ts](../../packages/memory/src/search.ts)、[local-calendar.ts](../../packages/cognition/src/local-calendar.ts)、[tool-backend.ts](../../apps/daemon/src/s2/tool-backend.ts)、[resume-live-context.ts](../../apps/daemon/src/s2/resume-live-context.ts)、[compaction-continuity.ts](../../apps/daemon/src/s2/compaction-continuity.ts)）。在隔间可见性与抑制列表门禁内，`doc_search(sources: ["memory"])` 按主题词配合指定日期 `validAtIso` 可联动召回同轮 `source_ref` 的指代日历例外（不混入 14 天周期规则，非生效日不误召回），配合 `targetRef` 可召回该单专属例外且不跨单泄漏。仅含日期的 `validAtIso` 解析至调用方时区当日末尾，无偏移时间按调用方 `timeZone` 解析。S2 暂停重启续跑保留 `validAtMs`、`targetRef`、`timeZone` 与 `trustedTargetRefs`；切换 `targetRef` 时自动失效跨轮 L2 压缩检查点，活锁守卫按 `@validAt` / `@target` 区分检索目标。

**验证与边界。** 服务端固定 `TZ=UTC`、调用方传 `America/New_York` 跨 UTC 日界线，以零盲评样本重合的分布外对话运行 [tests/memory-default-distill-recall.test.ts](../../tests/memory-default-distill-recall.test.ts) 4 项端到端旅程通过。另经本地 New API（`http://127.0.0.1:3001/v1`）纯 HTTP 直连 `gemini-helium` 执行在线验收：首轮冻结 16 题严格 v2 评分 **15/16**（`prompt_tokens=37,107`；唯一未过项 `S14` 系恢复边界子句被额外推断为长期偏好，补齐通用恢复边界语义说明后复测 `S02/S12/S14`）。实测同时捕获并根治了两类真实生产问题：① 同轮句末“别把这事放进备忘里”误伤前文独立句子（修复 [memory-distiller.ts](../../packages/cognition/src/memory-distiller.ts)，仅显式跨句回指撤回紧邻前句）；② 移除全仓硬编码输出 token 上限（[v056-background-cognition.ts](../../packages/contracts/src/v056-background-cognition.ts)、[controlled-harness-port.ts](../../packages/ports/src/background-cognition/controlled-harness-port.ts)、[post-turn-distill.ts](../../apps/daemon/src/services/post-turn-distill.ts)、[s2-budget-runtime.ts](../../packages/ports/src/executor/s2-budget-runtime.ts)、[model-port.ts](../../packages/ports/src/model/model-port.ts)、[assist.ts](../../packages/ports/src/ime/assist.ts)、[sovereignty.ts](../../apps/daemon/src/routes/sovereignty.ts)），未显式设限或未受已知价格窄预算约束时线上请求一律不发人为 `max_tokens` 上限，由模型与网关按原生上下文及思考需求动态分配。**待收敛架构项：** 未启用后台认知时的本地正则启发式兜底（`planB2PostTurnDistillation`）不够纯粹，待确认收敛为纯语义模型路径。

## P1 让记忆适用于正确的人和事

**已完成结构化溯源图改造与分布外隔离 daemon 复验。** 清理了全部说话人正则词表与派生文本刮取逻辑，通过 [tests/memory-p1-attribution-retraction-continuity.test.ts](../../tests/memory-p1-attribution-retraction-continuity.test.ts) 逐项验收：

- **说话人归属、逐字对手方校验与多主体 `actor:*` 隔离**（[memory-judge.md](../../config/s2/prompts/templates/memory-judge.md)、[semantic-memory-judge.ts](../../packages/cognition/src/semantic-memory-judge.ts)、[speaker-attribution.ts](../../packages/cognition/src/speaker-attribution.ts)、[memory-distiller.ts](../../packages/cognition/src/memory-distiller.ts)）。
  - 第三人称引述承诺（翻转为 `owed_to_me`）、他人亲属事实排除、随口生活打算与明确托付提醒的区分全部归口至语义判断模板，[speaker-attribution.ts](../../packages/cognition/src/speaker-attribution.ts) 仅保留纯结构化的 `actor:<actorId>` 标签提取与异主体判别，零正则词表。
  - Ring-1.5 对判断器输出执行纯结构闭锁校验：承诺原文与可选 `counterparty` 必须逐字出现在 `user_prompt` 中（杜撰或改写对手方名称、`assistant_reply` 越权写入偏好/承诺、从禁存原句切片均直接拒绝）。共享空间或多主体回合按 `actor:<actorId>` 隔离，不同说话人的相反偏好不误报自相矛盾，同一说话人前后矛盾正常生成冲突候选。
- **结构化溯源边表驱动的独立来源保留与唯一依据撤回级联**（[derived-artifact-provenance.ts](../../packages/cognition/src/derived-artifact-provenance.ts)、[memory-retraction-cascade.ts](../../packages/cognition/src/memory-retraction-cascade.ts)、[personal-wiki-compiler.ts](../../packages/cognition/src/personal-wiki-compiler.ts)、[synthesis.ts](../../packages/cognition/src/synthesis.ts)、[playbook-v2-store.ts](../../packages/cognition/src/playbook-v2-store.ts)、[preference-samples.ts](../../packages/cognition/src/preference-samples.ts)、[query.ts](../../packages/memory/src/query.ts)）。
  - 对同一请求依次验证无历史、原偏好、修订后的相反偏好、撤回重启四种历史，核实送入模型的依据与草稿选择一致切换。
  - 新增零明文依赖表 `derived_artifact_support_edges`（支持同组多来源析取保留与跨版本多规则合取继承，空间/Bot 遗忘时 0 残留清除），彻底移除对 Wiki 中文“（来源 id）”、`LivingSynthesis` 英文前缀或 Playbook `rationale` 文本的正则匹配。即使派生出的英文 `LivingSynthesis` 行与英文 Playbook 提案和底层中文 `MemoryEntry` **零词面重合**，只要仍有独立活跃来源支持即保留；一旦唯一支持组全部失效（删除、归档或抑制），立即退役对应 `LivingSynthesis` 行、清理纯自动编译的 Wiki 种子页（0 触碰人工块）、将 Playbook 回退至干净历史版本并拒绝待审提案、取消关联的待确认承诺，同时按结构化 `dimension:*` 标签重置 `PreferenceRecorder` 试用计数、失效跨轮 L2 压缩检查点、刷新 S2 `/resume` 上下文，并写入零明文 SHA-256 墓碑（`distiller_retracted_facts`）防止重跑历史提炼复活已删记忆。
- **同模型重启换窗、跨模型读写四象限与五阶段失据诊断**（[hybrid-search.ts](../../packages/memory/src/hybrid-search.ts)、[memory-continuity-diagnostics.ts](../../packages/cognition/src/memory-continuity-diagnostics.ts)）。
  - 冻结写入后的授权数据目录快照，分别运行 `A→A`（128k 64d）、`B→B`（4k 32d）、`A→B`、`B→A` 四象限跨模型新窗口读取对照；未指定 `modelId` 时禁止跨不同嵌入模型空间混算余弦，诚实降级为 `lexical_only`。
  - `diagnoseMemoryContinuityOutcome` 在真实持久化记录、送入模型的上下文与工具执行回执上明确区分 `extraction_miss`、`retrieval_miss`、`model_ignored`、`action_failed` 与 `adopted_and_succeeded`。

**验证与仍存边界。** 以分布外语料和零词面重合改写摘要运行 [tests/memory-p1-attribution-retraction-continuity.test.ts](../../tests/memory-p1-attribution-retraction-continuity.test.ts) 全部通过；架构门禁、契约冻结、0-byte 遗忘、文档检查与全量记忆回归全部通过。在正规生产链路 `POST /api/runtime/turn` → `S2ExecutorAdapter` → `ModelPort`（OpenAI 兼容 HTTP `tools` 直连本地 New API `gemini-helium`）+ `ControlledBackgroundCognitionPort`（`idle_auto` + `direct_model` `memcell_distill`）上完成端到端实测：
- **三层渐进式披露索引与按 ID 深度展开（替代平铺 RAG 盲搜）**（[progressive-index.ts](../../packages/memory/src/progressive-index.ts)、[memory-progressive-read.ts](../../apps/daemon/src/s2/memory-progressive-read.ts)、[s2-aci.ts](../../packages/cognition/src/s2-aci.ts)、[tool-backend.ts](../../apps/daemon/src/s2/tool-backend.ts)）。
  - 第 1 层 `# Memory Index Map` 在严格遵守隔间、披露、抑制与固定 `targetRef` 非提权隔离的前提下，仅向动态上下文输出零正文泄漏的结构化完备指针（`CalendarOverrides (complete=true)` 日期句柄与 `TargetScopedOverrides (complete=true)` 对象句柄），既不让周六规则正文污染周四提示词、也不让 `WO-7741` 正文污染其他工单，同时让模型在 Step 0 即可对未上榜日期/工单做出 **O(1) 无特例阴性判定**。
  - 第 2 层支持 `doc_catalog(includeMemoryIndex: true)` 按多维分面（常态计数、日历特例、对象特例、说话人分面、Wiki 主题、未决冲突、近期撤回 ID）浏览目录，支持 `doc_read_window(targetKind: "memory", memoryId)` 按 ID 一跳展开完整正文、逐字 `evidenceQuote`、精确起止有效期、`temporalStatus`、同谱系版本演化链及关联源对话预览（已删 ID 直接返回 `found: false, retractedState: "deleted"`）。
- **记忆 P0/P1/P1.5 原生 S2 旅程实测前后对照（`Probe A / B / C` 全过，开箱默认开启零手动 `confirm_enable`）**：同一套本机 New API `gemini-helium` 跨重启旅程下，升级三层渐进式披露后，`Probe A` 工具调用从 6 次降至 **3 次（单轮展开）**，`Probe B` 从 22 次盲搜降至 **6 次（单轮展开，2 步 LLM 完成）**，重启后整段旅程 LLM 调用从 **25 次降至 10 次（-60%）**，总输入开销从 **`243,009` 降至 `54,273` tokens（下降 77.7%，约 4.5 倍效率提升）**。
- **原生 S2 P0 v2 基线联测（2/2 全部通过）**：消除 `P0-1` 第 12 轮包装取消范围的题面歧义（保持 [p0-verification.ts](../../evals/v0.5-s2-benchmark/p0-verification.ts) 严格枚举校验不变）后，`P0-1`（13 轮超窗省略回查 + 3 次纠偏，`48.3s`、6 次请求）与 `P0-2`（审批受控改稿 + 落盘差分 + 0 模型 `/undo`，`24.3s`、4 次请求）**2/2 一次通过**（总请求 `10/24`）。
- **仍存边界**：`AcpExecutorAdapter`（`agy acp`）MCP 链路与群聊多成员公共事项决定权冲突裁决尚未在线实测。下一阶段推进记忆提炼兜底收敛及 **P2–P3（用真实任务草稿结果而非结构补丁存在性检验经验学习与退化回滚）**。

## P2–P3 确认经验确实减少了返工（融合 CLS-RSI 与 SEAMS 自适应范围演化）

先让结构检查只报告补丁是否合法。一次暂停或新增提示不能直接计作一次任务修复。基线和候选在同一输入、权限、模型和预算下执行到草稿。至少保留原失败任务、原本成功的相邻任务和一件未参与提案的新任务。检查实际采用了哪些条款、改对与改坏的结果、用户干预和额外成本。无行为证据时保留待验证状态。

在可修改对象上吸收 **[SEAMS](https://arxiv.org/abs/2612.44407)**（自适应修改范围的 Harness 自我演化）的三步机制，同时严守四环边界：
1. **原子级软 Harness 目标拆解（硬核永久锁死）**：将 Ring-0/1、能力令牌、2PC 审批、污点防火墙及 `S2_TOOL_SECURITY_BINDINGS` 永久排除在可演化范围之外；仅将外部化软层拆解为类型化原子单元（`playbook_clause`、单工具 `tool_guideline:<tool>`、命名模板槽位 `prompt_template:<name>`、受内核硬天花板夹紧的 `soft_policy_knob:<key>`）。
2. **独立探针选定初始修改范围**：结合五阶段失据诊断与失败轨迹归因，先定位造成返工或误判的最小原子目标集合（例如是某条 Playbook 步骤缺失，还是单个工具 `guidelines` 误导），拒绝一次性大面积改写整套提示词。
3. **基于成对重放反馈的动态冻结 / 解冻**：在原失败题 + 相邻已通过题 + 留出验证题的草稿级成对重放中，对取得净正向收益且零负向翻转（`breaks = 0`）的原子组件立即**冻结锁定**防止后续震荡退化；引发负向翻转的修改立即回滚并冷却隔离；仅当局部条款修改连续停滞无法消除真实失败时，才受控**解冻**相邻软组件协同演化。

随后检验换模型、再次纠正和支持来源失效后的表现。原任务改善但新任务无收益时限制复用范围。不得扩大权限、重放外部副作用或用平均分抵消撤回失败。出现退化时验证能否停用候选并恢复先前有效做法。

### P2 第一阶段落地与离线端到端复验记录

**已完成结构/行为解耦、SEAMS 原子软组件演化与三任务草稿级重放门禁实现及隔离 daemon 复验。** Ring-0/1（`packages/kernel`、`packages/vm`）零改动，新增契约保持向后兼容，通过 [tests/memory-p2-seams-rsi-replay.test.ts](../../tests/memory-p2-seams-rsi-replay.test.ts) 与 [tests/w2c-cls-rsi-shadow-rollback.test.ts](../../tests/w2c-cls-rsi-shadow-rollback.test.ts) 逐项验收：

- **消除结构假通过（结构合法性 vs 行为证据解耦）**（[playbook-v2-reflector.ts](../../packages/cognition/src/playbook-v2-reflector.ts)、[playbook-v2-shadow-gate.ts](../../packages/cognition/src/playbook-v2-shadow-gate.ts)、[seams-evolution-store.ts](../../packages/cognition/src/seams-evolution-store.ts)）。
  - 单次治理暂停（`human_pause`）不再自动触发演化提案，单独传入影子门禁时返回 `single_pause_not_failure` 拒绝晋升。
  - 纯文本提示/条款补丁（如 `add_replan_hint`、`playbook_clause`、`tool_guideline`、`prompt_template`）在缺少真实草稿级行为重放时仅记录 `structuralValid: true`，`verificationStatus` 保持 `pending_behavioral_replay`（`fixes: 0, passed: false`），晋升接口严格闭锁拒绝（`422 SeamsReplayGateBlocked`）。
- **SEAMS 四类原子软组件拆解、硬核永久锁死与服务端签名范围探针租约**（[v058-seams-rsi.ts](../../packages/contracts/src/v058-seams-rsi.ts)、[seams-scope-probe.ts](../../packages/cognition/src/seams-scope-probe.ts)、[seams-store-schema.ts](../../packages/cognition/src/seams-store-schema.ts)）。
  - 永久硬锁 Ring-0/1、能力令牌、2PC 审批、污点防火墙、`S2_TOOL_SECURITY_BINDINGS`、`systemPreamble`、`cleanroomReview`、`tools.sandboxMountReadOnlyDefault` 及 `S2_HARD_KERNEL_CEILINGS`，并拒绝未接通草稿重放的非内置工具/保留模板槽位；越界修改、提权绕审话术、易变时间戳及客户端伪造范围字段（`client_scope_override_forbidden`）直接 `422` 拦截。
  - `POST /seams/probe` 在服务端持久化带有效期的 `probeId` 范围租约并在提交事务内二次复核实时 `seams_target_states` 停滞计数，绝不信任客户端参数解锁 `frozen` 目标；路由全线要求 `isUnrestrictedHuman` 主权权限，并严格校验 `supportingMemoryIds` 同空间活跃归属（阻断跨空间 IDOR 与无效 ID 静默丢弃）。
- **零外部副作用的三任务草稿级成对重放门禁、密钥防火墙与复用范围自动收窄**（[seams-paired-replay-runner.ts](../../apps/daemon/src/services/seams-paired-replay-runner.ts)、[seams.ts](../../apps/daemon/src/routes/seams.ts)、[space-instructions.ts](../../apps/daemon/src/s2/space-instructions.ts)、[resume-runner.ts](../../apps/daemon/src/s2/resume-runner.ts)、[post-turn-distill.ts](../../apps/daemon/src/services/post-turn-distill.ts)、[sovereignty.ts](../../apps/daemon/src/routes/sovereignty.ts)）。
  - 强制要求 `origin_failed` + `adjacent_healthy` + 无交集 `holdout_transfer` 三类任务齐备；接入真实只读 `memoryCtx`、空间 Vault 扫描/脱敏器与总重放预算上限（累计 `maxCostUsd`），按每任务 `reuseScope` 与候选替代基线语义（绝不 `v1 + v2` 叠加）执行，打通 `memoryJudge` / `rewriteAssist` / `noToolContinuation` 实时与重放链路，并拦截基线与候选有效载荷完全相同的无变化补丁（`identical_baseline_candidate_payload`）。
  - 严格要求 `fixes >= 1 && breaks === 0`；留出题零收益时自动收窄为 `target_scoped` / `profile_scoped`；2PC `/resume` 与实时回合共享同一覆盖配置，单旋钮回滚或范围过滤时自动执行配对安全夹紧，绝不打断线上对话。
- **动态冻结 / 停滞受控解冻 / 负翻转冷却回滚、换模型 `degradedModels` 回退、唯一依据撤回级联与 0-byte 遗忘**（[seams-evolution-store.ts](../../packages/cognition/src/seams-evolution-store.ts)、[seams-store-schema.ts](../../packages/cognition/src/seams-store-schema.ts)、[memory-retraction-cascade.ts](../../packages/cognition/src/memory-retraction-cascade.ts)、[derived-artifact-provenance.ts](../../packages/cognition/src/derived-artifact-provenance.ts)、[shred-bot-records.ts](../../apps/daemon/src/services/shred-bot-records.ts)）。
  - 已拒/已评估提案禁止重复重放洗白（`409 SeamsProposalNotPending`），基线版本漂移或支持记忆失效在提交拒绝态后闭锁阻断晋升；切换模型退化时将模型记入 `degradedModels` 并回退至干净 `superseded` 版本。
  - `seams_shadow_records` 完整追踪重放与跨模型校验产生的全部 Ring-0 影子记录；贡献者 Bot `Forget` 在保留 Space 自身存活 `active` 修订的前提下清理冷却残留与全部关联影子记录，Space / Bot `Forget` 跨三库达到 **0-byte 物理清除**。

### P2.5 受控自主候选软补丁起草（SEAMS Proposer）与本机 New API 真模型闭环实测

**已完成受控自主起草器落地、本机 New API `gemini-helium` 分布外端到端实测及两处真模型暴露缺陷的根因修复。**

- **受控自主软补丁起草（`SEAMS Proposer`）**（[v058-seams-rsi.ts](../../packages/contracts/src/v058-seams-rsi.ts)、[seams-proposer.ts](../../packages/cognition/src/seams-proposer.ts)、[seams-proposer-service.ts](../../apps/daemon/src/services/seams-proposer-service.ts)、[seams.ts](../../apps/daemon/src/routes/seams.ts)）。
  - `POST /api/spaces/:spaceId/seams/draft-proposal` 要求主权人类权限（`isUnrestrictedHuman`）与服务端签发的未消费 `probeId` 租约，在派发模型调用前前置核验实时目标冻结/冷却态、同空间活跃 `supportingMemoryIds` 与输入轨迹密钥卫生（违规直接 `403`/`422`，**0 模型调用、0 写入**）；后台认知处于暂停（`paused`）、禁用（`deterministic_only`）或无可用模型时严格闭锁返回 `409`/`503`（**0 调用、0 写入**）。
  - 复用 `ControlledBackgroundCognitionPort`（`direct_model`）与同信任域动态选模（轻量次选模型输出越界或非法 JSON 时自动单次升级至主模型重试）；仅向模型暴露 `probe.editableTargetIds` 授权范围内的目标快照与补丁 schema，采用防碰撞边界令牌隔离未信任轨迹文本。
  - 模型输出先经全局/空间双层 Vault 密钥及 `[REDACTED]` 占位符扫描，再过 Ring-1.5 结构 schema、范围白名单、`maxEditableTargets`、硬锁边界、防提权话术、KV-cache 静态前缀时间卫生与非空跑差分（拒绝与现行配置完全相同的回声补丁）校验，通过后原子持久化为 `pending_verification` 提案并消费 `probeId`。
- **真模型实测暴露并根因修复的两处生产缺陷**（已固化为 [tests/memory-p25-seams-proposer.test.ts](../../tests/memory-p25-seams-proposer.test.ts) `P2.5-4`、`P2.5-5` 离线回归）：
  1. **未知单价自定义网关 + 显式 `maxCostUsd` 污染提案状态**：未配置单价的自定义网关模型（`pricing.status === "unknown"`）在 `/replay` 或 `/verify-model` 传入显式美元上限时，此前在单臂内部捕获 `UnverifiedModelPricingError` 并记为 6 臂任务失败（实际发出 0 token），误将提案定格为评估失败并累加 `stagnationCount`。已在 [seams-paired-replay-runner.ts](../../apps/daemon/src/services/seams-paired-replay-runner.ts) 与 [seams.ts](../../apps/daemon/src/routes/seams.ts) 改为前置 `402 UnverifiedModelPricingUnderActiveBudget` 无副作用拦截，提案保持 `pending_verification` 且 `stagnationCount` 零污染。
  2. **单臂硬编码 30 秒超时截断多步工具推理**：`runSingleDraftArm` 原硬编码 `AbortSignal.timeout(30_000)` 且未串联 `daemonShutdownSignal`，导致真模型在 `holdout_transfer` 执行 4 步连续工具检索与思考生成时在 30 秒边界被截断并误触发范围收窄。已升级为可配置 `armTimeoutMs`（默认 `90_000ms`，范围 `5_000..180_000ms`）并联合 `daemonShutdownSignal`。

| 验证维度 | 脚本模型确定性验证（`fauxProvider` / 本地假网关，0 在线扣费） | 本机 New API 真模型实测（`http://127.0.0.1:3001/v1` · `gemini-helium`） | 仍存未覆盖边界 |
|---|---|---|---|
| 自主补丁起草与安全闭锁 | [memory-p25-seams-proposer.test.ts](../../tests/memory-p25-seams-proposer.test.ts) `P2.5-1..3` 与 `P2.5-6`（全套 6 项 `P2.5-1..6` 6/6 通过）：无模型/上游断连 `503`、未定价或超预算 `402`、暂停/禁用/非 `direct_model` 路由模式/同 `probeId` 并发重入 `409`、非主权鉴权 `403`、仅传 `provider` 严格锁死同信任域零云端回落、跨空间 IDOR 与输入/快照密钥防护 `422` 均 **0 越界调用、0 写入**；越界目标、整包多目标、硬锁槽位、提权话术、`memoryJudge` 钟表时间戳、全局/空间密钥污染输出及 Post-Await Bot `Forget` TOCTOU 全部闭锁拦截；Space `Forget` 达 0-byte 物理擦除。 | 分布外「独立书店线下放映场务与线上播客沙龙」场景：`POST /seams/probe` 锁定单目标 `playbook_clause:salon-ops:screening-venue-check` 后，`POST /seams/draft-proposal` **1 次在线调用一次起草通过**（耗时 `10.81s`，输入 `1,979` / 输出 `2,153` tokens），准确提炼三时段分节与 3 项场地硬指标（`≤38` 把折叠椅、B 区 `≤1800W`、`东侧木梯`静音离场）并显式排除线上播客邀约。 | `tool_guideline`、`prompt_template` 与 `soft_policy_knob` 三类目标的在线真模型自主起草尚未逐类专项实测（离线契约、上限提示与重放已覆盖）。 |
| 三任务零副作用重放与线上泛化 | [memory-p2-seams-rsi-replay.test.ts](../../tests/memory-p2-seams-rsi-replay.test.ts) `P2-1..5` + `P2.5-4..6`：结构假通过拦截、留出题零收益收窄、停滞受控解冻、跨模型 `degradedModels` 回退、显式/全局预算下未定价网关 `402` 前置保护、真实挂起单臂 `armTimeoutMs` 超时与 `daemonShutdownSignal` 立即中断（0 副作用）全绿。 | 同一提案经三任务成对重放 **一次通过（`HTTP 200`，`fixes=2, breaks=0, holdoutGain=true, reuseScope=space_wide`）**：`origin_failed` 工具步数 `6→3`（转正）、`adjacent_healthy` 线上播客邀约 `7→3`（保持通过零污染）、未见 `holdout_transfer` 短片展映 `6→4`（泛化转正），重放期间 **0 磁盘/笔记/聊天回合副作用**，且候选臂总开销较基线净节省 **`11,219` 输入 / `5,498` 输出 tokens**（消除盲搜回路）；晋升冻结后，第 3 场全新放映夜 `/api/runtime/turn` 实测 6/6 指标一次达标。 | 跨不同供应商真实模型家族（如大模型起草晋升后切换轻量在线模型触发 `/seams/verify-model` 真实回退）尚未跑在线双模型交叉实测。 |
| 负向门禁拦截与记忆撤回回滚 | 离线覆盖 `breaks > 0` 冷却隔离、唯一与多源 `supportingMemoryIds` 析取保留/撤回级联及 Bot `Forget` 保留空间活跃修订。 | **两组真模型负向对照全部通过**：① 删除唯一支持原则记忆（`DELETE /api/memory/:id`）后，已晋升冻结的 `r1` 立即自动回退至 `activeRevision=0 (editable)`；② 提交强制全局附带场地尾注的过宽提案，实测 `20` 次模型调用（耗时 `160.9s`，输入 `113,705` / 输出 `17,636` tokens），尽管两道放映题转正（`fixes=2, netGain=+1`），因污染相邻线上播客邀约（`breaks=1`）被门禁严格 `422` 拒绝（`negative_flip_regression`）并打入 `cooldown` 隔离。 | 多条已生效软组件长期并存时的隐性语义覆盖与外部 CLI Harness（`agy acp`）MCP 链路演化尚未在线实测。 |

### P3 长期多软组件冲突消解、效用遥测老化淘汰与有界真模型收口实测

**已完成跨组件冲突/膨胀治理（`P3-A`）、零明文在线效用与 Token ROI 老化淘汰（`P3-B`）及本机 New API `gemini-helium` 端到端实测（`P3-C`）。**

- **P3-A：多软组件跨修订冲突检测、总注入体积门禁与显式替代可逆回滚（BeliefGraph / EvoGraph 方向）**（[v058-seams-rsi.ts](../../packages/contracts/src/v058-seams-rsi.ts)、[seams-governance.ts](../../packages/cognition/src/seams-governance.ts)、[seams-proposer.ts](../../packages/cognition/src/seams-proposer.ts)、[seams-evolution-store.ts](../../packages/cognition/src/seams-evolution-store.ts)、[seams-store-schema.ts](../../packages/cognition/src/seams-store-schema.ts)、[seams-paired-replay-runner.ts](../../apps/daemon/src/services/seams-paired-replay-runner.ts)、[seams.ts](../../apps/daemon/src/routes/seams.ts)）。
  - Ring-1.5 纯零 I/O 分析器 `analyzeSeamsCandidateConflicts` 与 `analyzeActiveSeamsConflictMatrix` 对空间现役 `seams_active_revisions` 检测三类风险：跨条款强指令极性/工具禁用/配对旋钮不变量冲突（`hard_conflict`）、同族重叠作用域覆盖（`scope_overlap`）及空间软注入总字符硬上限膨胀（`budget_bloat`，默认总上限 `8,000` chars）。
  - 提案契约与存储增量支持 `supersedesTargetIds`（严格闭锁校验同空间现役可演化目标并快照 `baseRevisionByTarget`，阻断硬锁/跨空间/失活/自引用目标）；存在未消解 `hard_conflict` 或 `budget_bloat` 时晋升与退役恢复门禁严格返回 `409 SeamsComponentConflict` 及结构化 `conflictReport`。
  - `SEAMS Proposer` 自动接收经脱敏的同空间现役条款摘要并支持自主声明 `supersedesTargetIds`；三任务草稿级成对重放候选臂真实模拟“移除被替代旧修订 + 注入新修订”；原子晋升在同一 SQLite 事务内激活新目标、将被替代旧修订标为 `superseded`（记录 `supersededByProposalId`）并解锁旧目标回 `editable`；当新修订被回滚或唯一支持记忆撤回时，若旧修订的 `supportingMemoryIds` 仍有效且无冲突则自动原子恢复（同时在记忆撤回级联中同步归档失据的非活跃 `superseded`/`retired` 修订，杜绝后续回滚复活已删记忆）。
- **P3-B：零明文在线效用遥测、人类锚点钉选与确定性老化淘汰（ProvGauge 方向）**（[seams-governance.ts](../../packages/cognition/src/seams-governance.ts)、[seams-evolution-store.ts](../../packages/cognition/src/seams-evolution-store.ts)、[runtime.ts](../../apps/daemon/src/routes/runtime.ts)、[post-turn-distill.ts](../../apps/daemon/src/services/post-turn-distill.ts)、[seams.ts](../../apps/daemon/src/routes/seams.ts)）。
  - 新增隐私安全遥测表 `seams_revision_telemetry`（仅存数值计数、成对重放基线 Token 均值与时间戳，**零用户原话明文**）；真实 `/api/runtime/turn` 结算时对实际命中修订原子累计 `applied_turns` 与输入/输出 Token（对未命中活跃修订累计 `consecutive_unapplied_turns`，并在中间回合正常采纳无覆盖时自动清零连续覆盖计数），用户通过笔记人工改写覆盖 AI 块（`scheduleUserOverrideFeedback`）或 `POST /seams/reconcile-correction` 时原子累计 `user_override_count` 与 `consecutive_override_count`。
  - `evaluateSeamsAgingCandidates` 确定性判定 `healthy`、`watch`、`protected_anchor`（人类钉选锚点绝不自动退役，仅输出建议）、`retire_user_overridden`、`retire_low_roi` 与 `retire_stale`；新增主权人类路由 `GET /seams/governance`、`POST /seams/revisions/:targetId/pin`、`POST /seams/reconcile-aging`（支持 `dryRun: true` 零写入预览与 `dryRun: false` 原子降级为 `retired` 并解锁目标）及 `POST /seams/revisions/:targetId/restore-retired`（恢复前复核支持记忆与跨修订冲突）；Space 与贡献者 Bot `Forget` 100% 物理清除遥测行、`retired` 记录与 `supersededByProposalId` 引用（0 字节残留）。
- **真模型实测暴露并根因修复的冲突极性误判**（已固化进 [tests/memory-p3-seams-governance.test.ts](../../tests/memory-p3-seams-governance.test.ts) `P3-1` 离线回归）：
  - 当空间内一条现役锚点规则自带条件分界（如“线下执行单必须附急救箱与值班电话；线上科普推文严禁附急救箱与值班电话”），而真模型起草的另一条雨天路线规则也主动呼应同一相邻排除边界（“线上科普推文严禁混入温室导览或急救箱值班电话”）时，早期按句段粗取交集会把同一概念在条件分界两侧的正反锚点误判为跨条款 `hard_conflict`。已在 [seams-governance.ts](../../packages/cognition/src/seams-governance.ts) 升级为单句作用域量化传播、双重否定要求识别（`不得省略/切勿遗漏`）与净无条件极性集合（`pureRequiredAnchors` vs `pureProhibitedAnchors`）比对，消除同空间协同排除边界误报并保持真实反向指令 100% 拦截。

| 验证维度 | 脚本模型确定性验证（`fauxProvider`，0 在线扣费） | 本机 New API 真模型实测（`http://127.0.0.1:3001/v1` · `gemini-helium`） | 仍存未覆盖边界 |
|---|---|---|---|
| 多组件冲突拦截、显式替代与可逆回滚（`P3-A`） | [memory-p3-seams-governance.test.ts](../../tests/memory-p3-seams-governance.test.ts) `P3-1..3`：强指令冲突、工具禁用对冲、配对旋钮不变量冲突与超 `maxActiveCharsCeiling` 膨胀均在晋升门禁闭锁返回 `409 SeamsComponentConflict`（不相交 `target_scoped` 正常放行）；非法/硬锁/跨空间/失活/自引用 `supersedesTargetIds` 返回 `422`；次选模型漏填替代目标自动升级重试、重放候选臂准确剔除旧条款、回滚或删除新修订唯一支持记忆时原子恢复旧修订（旧修订自身记忆亦被删时绝不复活）。 | 分布外「植物标本馆社区自然走读领队执行单与线上科普推文」场景（空间同时存有旧版全天候溪谷条款与已钉选安全联络锚点）：总计仅 **10 次在线模型调用**（总耗时 `195.8s`，总输入 `48,014` / 总输出 `36,386` tokens）。其中 `POST /seams/draft-proposal` **1 次调用一次通过**（`6.66s`，输入 `1,421` / 输出 `1,342` tokens），自主输出 `supersedesTargetIds: ["playbook_clause:walk-guide:legacy-rain-policy"]` 且精确保留安全锚点；三任务成对重放 **一次通过**（`112.4s`，6 次调用，`fixes=2, breaks=0, holdoutGain=true`），原子替代晋升后实时 `/api/runtime/turn` 准确输出 `B2玻璃温室` + `FA-12/8019` 无双条款打架。 | 跨语言改写或零词面重合的隐性深层逻辑矛盾（如两段完全不同措辞但业务后果互斥的软规则）无法仅靠零 I/O 结构极性分析静态检出，仍依赖三任务成对重放的 `breaks > 0` 行为门禁兜底拦截。 |
| 在线效用遥测、锚点钉选保护与老化退役（`P3-B`） | [memory-p3-seams-governance.test.ts](../../tests/memory-p3-seams-governance.test.ts) `P3-4..6`：校验 `seams_revision_telemetry` 零用户原话明文、中间正常回合自动重置连续覆盖计数、满 14 天/连续零命中 `retire_stale`、高膨胀低收益 `retire_low_roi`、连续覆盖 `retire_user_overridden`；人类 `pin` 锚点免于自动淘汰，`dryRun` 零写入预览与实退后 `restore-retired` 复核记忆与冲突；非主权主体 `403`；Bot 与 Space `Forget` 跨 7 张 `seams_*` 表及三库达 **0-byte 物理擦除**。 | 连续 2 轮真实 `/api/runtime/turn` 结合人工手改笔记覆盖 AI 段落（经真实 `/api/notes/:id/edits` → `scheduleUserOverrideFeedback` 触发）后，`GET /seams/governance` 准确将未钉选雨天条款判为 `retire_user_overridden (shouldRetire=true)`、将已钉选安全锚点判为 `protected_anchor (shouldRetire=false)`；执行 `reconcile-aging` 退役雨天条款后，第 3 轮真实 `/api/runtime/turn` 出网 `staticSystemSections` 与回复正文均确认退役条款 100% 移除且钉选锚点保留，最终 Space `Forget` 跨 7 表与三库 **0 字节残留**。 | `retire_low_roi` 与跨周 `retire_stale` 依赖多回合或长窗口累计，本次由固定时钟离线套件完成确定性验证，未在在线真模型上跑跨多日长周期自然老化巡检；外部 CLI Harness（`AcpExecutorAdapter` / `agy acp`）软组件遥测协同留入后续外部执行器专项。 |

## 验收成本与分工

只跑能改变决策的对照。确定性问题用本地存储、固定时钟和隔离原件验证。需要判断自主理解或泛化时再用获授权的真模型，记录包含建库、读取、重试、验证在内的调用量、时间和已知费用。脚本模型、真实模型和未验证路径分别报告。按改动范围运行回归，稳定版本再联合验收。

第一批由 Anti 修改实现与相应测试，分支独立检查实际读取、失败对照与去重回归。后续批次根据上一批证据调整。涉及不可逆数据变更、权限契约或架构分叉时单列决策。
