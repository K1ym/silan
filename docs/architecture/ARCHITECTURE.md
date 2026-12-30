# Silan 架构取舍与演进契约

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [路线图](ROADMAP.md#direction-review) · [研发与验收](../DEV_WORKFLOW.md)

配套规范：[内核规范](KERNEL_SPEC.md) · [内核边界](KERNEL_LIMITS.md) · [技术栈](TECH_STACK.md) · [工作流与记忆演进](WORKSTREAMS_AND_MEMORY_EVOLUTION.md) · [功能地图](FEATURE_MAP.md) · [设计系统](../design/DESIGN_SYSTEM.md) · [视觉规范](../../DESIGN.md)

本文是 Silan 六份活契约之一，回答**系统职责边界、现状断层、保留/合并/替换判断与分阶段演进路径**。本轮实现遵守[四环约束](../../AGENTS.md)与 `kernel-v0.1.1` 冻结；作为独立架构审计，本文同时保留对未来取舍的质疑，并为每项判断注明**可推翻该建议的条件**。交互体验与工程架构共同设计，复杂度由团队吸收。

**2026-12-29 · 阅读顺序。** 第 1 节记录职责和当前设计目标。第 2–6 节保留分阶段审计、历史证据和待决取舍，涉及旧版本的运行状态只适用于标注的基线。按[当前优先级](ROADMAP.md#backend-priorities)、[已复现断点](BACKEND_REVIEW_2026-12-28.md#s2-continuity)与[验收方法](../DEV_WORKFLOW.md#2-six-step-task-loop)判断本轮交付。

---

## 1. 系统职责与现状边界

### 1.1 三个核心对象的工程落位（现状）

| 核心对象 | 长期职责 | 当前工程落位（源码核对） | 当前主要断层 |
| --- | --- | --- | --- |
| **Space** | 长期工作的隔离边界、授权范围与记忆容器 | `daemon.sqlite`（`spaces`、挂载目录、`capabilities`、`mandates`、`deliberations`）+ Ring-0 `compartment_id` + `cognition.sqlite`（`living_synthesis`、`deliberation_search_docs`） | 权限与边界分散在 `capabilities`、`TrustCell` 与短期票据中，尚未收敛为显式工作区托付记录；**挂载目录本身不是授权** |
| **Agent** | Silan 原生智能体与 Space 挂载 Bot；有理解、判断与可见范围，人格不等于权限 | `daemon.sqlite`（`bots`、`space_bots`）+ `cognition.sqlite` 记忆与检索视图 + `ExecutorPort` | 运行态依赖内存映射与流式请求周期，缺少持久化的任务归属对象 |
| **Artifact（含 App）** | 人机共事的可读、可改、可撤回成果；App 延续 Artifact 身份、数据、手改与版本，演化不扩权 | `cognition.sqlite`（`notes`、`note_blocks`、`canvases`、`playbooks` / `playbook_runs`）+ 挂载文件夹（`PlainFolderPort`）+ `SurfaceSpec` | 笔记存在直写与批次两条不对称写链（两条后端链均已补发 `note.updated`）；旧前端已退役，新前端须延续保存相邻段落不降级 `surface` 块的门槛；App 现阶段优先复用 `SurfaceSpec` / `Playbook`，不另建第二套对象或插件协议 |

### 1.2 四环边界与机械门禁实际检查范围（现状）

按 [tests/boundary.test.ts](../../tests/boundary.test.ts) 实际执行的 6 项测试核对：

- **Ring-0（内核，冻结 `v0.1.1`）**：`packages/kernel`，`BOUNDARY-2/3` 强制零业务词表、零外部 npm 依赖（仅允许 `node:*` 内置模块）；负责加密记录、保全/遗忘、本地文件与外部效果的两阶段提交状态机、任务挂起/唤醒与资源账本。
- **Ring-1（编排，冻结）**：`packages/vm`，`BOUNDARY-3` 强制仅依赖 `packages/kernel` 且零外部 npm 依赖；提供薄异步组合子控制流。
- **Ring-1.5（契约、密钥与认知领域）**：单向分层依赖 `contracts → secrets → memory → notes → cognition`。按 `BOUNDARY-3/4` 实际检查：`packages/contracts`（`@silan/contracts`，`DAEMON_EVENT_TYPES = 123`）已过 `tsconfig.contracts-browser.json` 浏览器安全门禁（仅依赖 `zod`、禁 Node 全局与硬编码开发工具命令）；`packages/cognition` 与 `packages/memory` 禁止直接导入 `node:(fs|http|https|net|dgram|child_process)`；`packages/notes` 源码亦无 `node:fs`/`node:http` 导入；而 **`packages/secrets` 的 [fs-atomic.ts](../../packages/secrets/src/fs-atomic.ts)、[kek-manager.ts](../../packages/secrets/src/kek-manager.ts) 与 [credential-vault.ts](../../packages/secrets/src/credential-vault.ts) 实际使用 `node:fs`**（用于密钥与凭证的原子落盘，不在 `BOUNDARY-3` 禁 `node:fs` 列表内）。
- **Ring-2（端口、守护进程与客户端）**　`packages/ports`、`packages/sandbox` 和 `apps` 中的客户端与守护进程负责适配外部环境。设备、模型和执行器可替换，访问范围与实际效果仍由系统核验。
  - `BOUNDARY-UI` 约束 `packages/ui/src` 零应用状态与业务 I/O，与 [设计系统](../design/DESIGN_SYSTEM.md) Gate v2 AST 门禁（`docs/design/ui-manifest.json` `schemaVersion: 2`、`oxc-parser` + `postcss`、`tests/design-system.test.ts`）共同守卫七层单向边界、适配包白名单与 CSS 红线。
  - `BOUNDARY-ROUTE-NO-SQL` 强制 `apps/daemon/src/routes/**` 零原生 SQL 与零原始数据库句柄，普通路由不引入原始存储切片。
  - `BOUNDARY-1` 对超过 1,000 行的源文件要求内聚复核或显式白名单登记。
- **本地存储现状**：单机当前使用多个 SQLite 库（`kernel.sqlite`、`daemon.sqlite`、`cognition.sqlite`、`ime.sqlite`、`clipper.sqlite`、`vault-meta.sqlite`、`daemon.lock.sqlite`）加三类加密产物目录（`preimages/`、`artifacts/<cmp>/`、`secrets/`）。本文**不预设分库或合库**，按事务一致性与遗忘成本逐项判断。

---

### 1.3 提示词、工具表与执行权限

**2026-12-28 · 核心原则**　可变的提示词、工具说明、展示顺序和软策略由独立资产维护。每项内容只有一个人工编辑来源。代码按契约组装上下文，校验模型输入输出，并执行权限、预算、撤销、隔离和实际落盘检查。避免在实现中写入业务场景、示范答案、关键词分流表或另一份默认文案。

- 改变模型看到的指令时，先查[提示词清单](../../config/s2/prompts/manifest.json)与[工具使用指引](../../config/s2/prompts/tools.json)。模型不能通过文案获得新能力。调整提示词不应要求同步修改执行器、路由和测试里的同一段文字。
- 增加工具时，先定义程序可以验证的输入及副作用。模型看到的参数与实际校验共享同一契约。工具表描述如何发现或调用一项已注册能力。修改描述、排序或提示词不能绕过授权或改变目标范围。
- 运行中按同一份已验证的配置完成当次工作。错误配置不得覆盖最后可用版本。离线默认内容从同一份资产生成，通过自动检查防止漂移。领域层不直接读文件。

**异步子任务**　S2 可按任务需要选择独立的 S2、Codex 或 Antigravity 上下文。主会话按需获取状态、结果摘要、证据引用和待决定事项。[后台委派](BACKEND_REVIEW_2026-12-28.md#async-subtasks)已复用[委派限制](../../apps/daemon/src/runtime/delegation-guard.ts)和[执行器注册](../../apps/daemon/src/runtime/collaboration-bootstrap.ts)。首版默认关闭，限单层只读。

委派时分开记录协调者的任务说明、可披露的用户原话与协作者判断。默认不自动附上父会话原话。接收方包括实际使用的模型供应商。更换接收方时重新核对披露权限。子任务的输出不得作为用户原话写入长期记忆。以相同编号重试时，任务内容、披露范围和预算都应一致。核查结果需注明所用资料的版本，缺少依据时保留未知状态。

### 1.4 空间目录、工具和多设备存算分离

**产品方向，2026-12-28。** 空间组织可见的资料与成果。笔记和画布是按需调用的工具，保存的文档和布局是有身份与版本的成果。目录只投影获准查看的引用和必要元数据，打开时再解析内容。枚举目录不触发模型、创建文档或扩大授权。移除工具、解除引用、卸载存储和删除原件各有独立语义。

**保持单机可用。** 沿用单一权威主机管理空间、权限、版本和实际生效记录。它可以与资料存放端、计算节点和交互端位于同一台设备。多设备时分开检查以下职责，不要求用户配置四台机器。

| 职责 | 已有依据 | 仍需验收 |
| --- | --- | --- |
| 查看和控制 | [本人设备清单](../../apps/daemon/src/routes/backup.ts#L232)按来源列出输入法会话和计算节点，保留[计算节点撤销](../../apps/daemon/src/routes/nodes.ts)与输入法会话撤销的独立语义 | 按设备展示角色、可见空间、进行中的任务和撤权结果。不能仅凭设备名拼接身份，未能关联的授权分别列明 |
| 保存和定位原件 | [只读目录](../../apps/daemon/src/services/space-contents.ts)列出挂载根、笔记与画布。挂载引用只在当前快照内有效，打开时重新核对访问范围 | 跨设备按存储来源、资源标识与版本定位，路径和挂载列表序号只在各自上下文中使用。两端同名文件不能互替 |
| 受托计算 | [节点派发](../../apps/daemon/src/routes/nodes.ts)按空间、能力上限和租约约束任务。[只读执行器](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts)处理节点可见根内的文件，也可接收[本人指定版本的文本](BACKEND_REVIEW_2026-12-28.md#staged-space-inputs)，记录来源摘要与执行节点 | 验收跨网设备与限范围的外发托付。计算节点不因接单获得整库、长期记忆或永久挂载。待命中继仅转交消息 |
| 采纳结果 | 暂存输入的结果按原件摘要复核，原件仍由其存储端管理 | 采纳前核对任务、当前权限、有效租约、来源版本与结果归属。旧版结果标明依据，撤权后的迟到结果不得生效，重复送达只采纳一次 |

**当前边界。** [同机验证](BACKEND_REVIEW_2026-12-28.md#staged-space-inputs)覆盖共享挂载与不挂载原目录的只读计算。独立存储服务、跨网真机与写回采纳另行验收。暂不引入第二个写入权威，也不预设全库同步或特定存储供应商。

### 1.5 主对话、共享能力与空间工作记忆

**设计目标，待[跨窗口旅程](../product/JOURNEYS.md#space-working-memory)验证。** 空间是动态文件夹，保留资料的来源、成果版本、共同进展和未决问题。计算任务按授权取得所需版本和结果写回范围。更换执行设备不改变资料归属，也不要求把空间复制给计算端。

**谁在运行。** Silan 的身份、托付和记忆可以跨运行保留。模型提供语义判断，Harness 驱动观察、行动、核验和继续或停止。[普通入口](../../apps/daemon/src/runtime/executor-turn-bridge.ts)在没有指定或配置其他执行器时使用 S2。[S2 适配器](../../packages/ports/src/executor/s2-adapter.ts)将模型接入执行循环。[直连模型](../../packages/ports/src/executor/model-adapter.ts)可生成回复，不具备同一套循环。没有活跃运行时，系统仍可记录变化，调度器可按托付启动新运行。身份本身不会持续推理。

**谁决定共享范围。** 建议由系统根据已有授权自动收窄，用户无需给每条记忆分配读者。分别检查来源允许披露的范围、当前任务、接收者、计算地点与操作类型。Silan 可以提议本次工作需要哪些依据，在允许的集合内判断相关性。合并多个来源生成的摘要继承各来源的限制。某个窗口缺少其中一份的访问权时，只从它能读取的来源重新生成可见内容，连同标题、引用和变化提示一起过滤。读取、写回和外发独立授权。只有确实需要扩大现有托付时，才请求有权人决定。

**能力由系统提供。** 同一项操作只维护一份参数契约、说明和效果处理逻辑。S2 可以在进程内调用，Codex 等外部执行器通过受限的 MCP 桥调用，无须启动另一段 S2 对话。按任务、主体、空间、设备和执行器实际支持范围筛选。模型先看简短的可用能力说明，按需取参数或激活工具。用任务语义选择工具，不依据用户措辞、长度或语言猜测要开放的能力。激活只改变模型能看见的参数，执行时仍要检查当前权限、来源版本和批准条件。与某次运行绑定的压缩回读和工具激活只在具备相应状态的运行时提供。

**空间可以存放的工作与此刻能运行的工作分开计算。** 空间里的会话、待办和成果不占执行名额。并发准入由实际执行端根据共享容量、在途工作及剩余授权预算决定。主对话应能继续接收纠正和取消。多个空间使用同一设备时不能各自按整机容量派单。任务暂时无法启动时，明确告知是资源繁忙、费用不足还是执行器不可用。只有已经受理且能追踪的任务才可以称为排队中。

**空间工作记忆是可重建的视图。** 复用[空间事件游标](../../apps/daemon/src/stores/daemon-store.ts)、成果版本、执行回执、承诺与裁决。保留[会话工作状态](../../apps/daemon/src/s2/active-work-store.ts)的私有边界。每个窗口可以查询三件事。

1. **发生了什么。** 原件保存、批准、实际执行、撤回分别取自相应记录。附来源、执行者、任务、时间、对象与版本。只有批准记录时，执行结果仍待核实。事件只提示需要重读哪些状态，不能直接把事件载荷交给模型。
2. **谁据此作了什么判断。** 协作者可以留下带依据的发现、分歧或待解决问题。标明它基于哪版材料，发生冲突时保留双方。依据改变后标注待复核，只有依赖旧依据的步骤需要暂停。助手的判断不能自动变成用户决定、长期偏好或执行指令。
3. **我错过了什么。** 主对话开轮、恢复和长任务可以调整计划时，先取有界的变化摘要，再按需读取证据。每个获准的消费者独立记录进度。只推进到已处理的连续位置，重复送达去重，断连可补读，缺失历史则重新核对当前状态。唤醒和通知由托付与打扰设置控制。即使没有通知，下一轮仍能发现变化。

对摘要、引用和原文分别检查可见性。隔离任务默认不发布。撤权后禁止继续读取或采纳受限内容，遗忘覆盖派生摘要与索引。压缩后从当前记录重建有效约束、例外期限、未决动作及证据入口，执行前重新核验。用户可以从 Wiki 查阅核实过的结论，也可以按需用笔记和画布整理材料。未创建这些文档时仍能协作。

**上下文清空后仍能继续。** 目标是从有效托付、最新原件、用户纠正、待决事项与效果回执重建当前工作。收到新事件时重读相关依据，只重排受影响的步骤。根据风险与成本选择重读、重算或独立复核。核验不了的结果保留未知，不能靠模型自述确认。执行循环可继续、交给子任务、等待事件或停止，等待期间无需让模型反复空转。

记忆按用途和生命周期区分。以下划分便于设计接续和遗忘，沿用现有授权作用域，不要求增加五套存储。

| 用途 | 保留什么 | 何时重取或失效 |
| --- | --- | --- |
| 当前执行上下文 | 本步输入、必要原文、可回读的工具结果 | 随本步任务变化按需装入，压缩后取回证据 |
| 会话工作记忆 | 目标、最新纠正、待核实的效果和停止位置 | 换轮、暂停或重启后重核，私有内容不自动跨窗 |
| 空间工作记忆 | 多人多窗口的进展、发现、分歧、依据与版本 | 来源更新或撤回时标明失效，只给获准的接收者 |
| 空间知识 | 经核实的结论、决定与适用前提 | 前提被推翻时重审，Wiki 可以呈现依据 |
| 个人长期记忆 | 经核实的用户经历、偏好与例外 | 按授权跨任务使用，接受更正、到期和遗忘 |

<a id="model-operating-budget"></a>

### 1.6 S2 的模型上下文与成本

**目标。** 按实际供应商、网关、模型与版本识别能力。S2 用同一份信息决定装入多少上下文、何时压缩、能否承担下一次调用。切换模型时重新解析，记录生效值及其来源。不要将某一供应商的同名模型参数或价格套给另一个网关。[本地验证](BACKEND_REVIEW_2026-12-28.md#s2-model-budget)列出了配置、网关和内置目录的生效范围。

- **支持范围。** 分清上下文硬上限、最大输出、请求方限额和未知时的保守估算。装入历史前要为系统消息、工具、附件及本次输出留出余量，同一段上下文只算一次。压缩不能丢失本轮附件或刚收到的纠正。
- **何时压缩。** 开轮装载历史、运行中触发压缩、压缩后保留多少是三个决定。工作窗口已经估算过的余量只扣一次。开轮时允许保留仍放得下的原文，给本轮增长留出空间。触发压缩后才降到较低的保留目标，避免下一次工具返回立刻再次压缩。换模型时以接收方的实际能力和调用方限额重新核算。
- **建议工作窗口。** 以能正确保持约束、找回依据并完成任务的上下文长度为目标。在相同模型版本和任务条件下改变输入长度，记录正确率、延迟与费用，保留测量条件。没有这类依据时标明配置值或策略估算。压缩触发比例不能证明模型在这个长度最优。
- **价格。** 分开记录输入、输出、缓存读取与写入的币种、计价单位和来源。区分预留、估计和已结算。未报价与明确免费分别处理，无法核实费用时不能宣称满足预算。压缩、重试与子任务的调用也要计入实际消耗。

<a id="activity-memory"></a>

### 1.7 用户操作轨迹与记忆证据

**目标与边界。** 让用户在 Silan 中的操作可以追溯，包括查看、编辑、批注、交办、纠正、批准、撤回和删除。以业务动作及实际结果为单位。优先复用已有原件版本、事件、批次和执行回执。当前缺少观测的入口逐项标出，不能用某个后端事件推断用户已经阅读、同意或完成。

一条记录需要能回答谁发起、谁执行、何时、在哪个空间、涉及哪份原件和版本、实际发生了什么。授权允许时引用用户留下的说明或笔记，保留作者和当时版本。缺少依据时保持未知。用户无需逐次写附注，不自动创建笔记。操作记录、助手解释与长期记忆候选分别保存来源。

默认不采集每次击键、指针移动、凭据和无关正文。审计可见范围、空间内可见范围、能否交给某个模型分别判断。隔离内容不得借摘要或计数流出。撤权或遗忘时重核引用、派生摘要、索引与检查点，保留必要的去重语义，避免重放已发生的动作。用[跨窗口操作旅程](../product/JOURNEYS.md#activity-evidence)验收。[首版活动查询](BACKEND_REVIEW_2026-12-28.md#space-activity)从当前有权访问的原件与回执重建进展，各窗口独立补读。S2 按需获取这份视图。

<a id="task-and-attention"></a>

### 1.8 任务进度、唤醒和对人的汇报

**候选设计，待验收。** [ludamn 关于 Claude Project 的文章](https://ludamn.com/writing/claude-project-harness/)依据社区资料分析协作方式。以下是针对 Silan 的取舍，未核实其他产品的内部实现。

**任务可以跨越多次执行。** 一项托付可以经过多个对话、执行器与设备。保留用户原始消息及后续纠正的受限引用，另记协调者的任务说明。缺少原话时不能把模型生成的说明标为用户决定。子任务只取权限允许的必要部分，摘录注明不完整。长消息末尾的限制和后来的撤销必须在行动前重核。

**一次执行结束，需要能回答接下来由谁继续。** 例如核对报价的子任务已结束，团队仍在等第三份报价。系统记录还缺什么、依据版本、等待的事件与重新检查条件。新资料到达时，先对照版本、任务状态、权限和预算。重复事件不重复派工，重启后可从原件和回执补查。等待期间不消耗模型轮次。未知效果不得因再次唤醒就自动重放。

**知情、处理与通知分别记录。** 空间事件可以让状态更新，无需每条事件都触发一次模型推理。Silan 在当前工作受影响或需要判断时被唤醒。尚可自行处理的进展留在空间；用户正在交谈时，普通结果可暂缓合并，记录何时再判断。已经向本人交付的同一版本避免跨窗口、跨设备重复打扰。影响当前决定、将要产生不可逆效果或即将错过时限时，先暂停相关动作，按托付决定是否及时提醒。用户主动询问时可随时给出进展与出处。沿用[现有投递队列](../../apps/daemon/src/stores/outbox-delivery.ts)的去重和合批基础，具体时长遵循设置与任务条件。

**记忆要说明何时值得回读。** [现有目录](../../packages/memory/src/budget.ts)已有标题和预览。下一轮比较正文截取与带适用条件、有效期及依据版本的主题说明，观察新接手的智能体少问了哪些问题、错用了哪些旧答案。目录只用于选取资料，不能下达指令。共享主题更新时核对读取版本，冲突先重读，能并存的证据一起保留，有实质分歧的判断不能用后写覆盖。保留原始操作轨迹，主题摘要可重建。

## 2. 七大架构面审计与取舍（现状 → 提案）

> 坚持**不预设换引擎、不预设分库、不预设删除 VM**。所有建议均区分**当前冻结期内可行项**与**证据触发后的演进项**。

| 架构面 | 判断 | 源码依据（现状） | 演进提案 | 可推翻本判断的条件 |
| --- | --- | --- | --- | --- |
| **1. 四环分层** | **保留**（收敛 `daemon` 胶水） | [boundary.test.ts](../../tests/boundary.test.ts) 有效阻止业务词表与反向依赖进入内核；实际摩擦主要在 `apps/daemon` 承担过多跨库编排（多存储遗忘扇出、多套费用账本）及 `apps/web` 未直接消费 `packages/contracts`。 | 本轮维持单向分层不变；逐步在 Ring-2 内收拢运行控制与遗忘注册表，并为 Web 补上单一契约来源（归入 A2/后续契约收口，不进 A1-2）。 | 若跨设备同步或新运行时导致大量能力被迫绕过 Ring-1.5 在 `daemon` 重建状态且无法靠调整包边界解决，则重审 Ring-1.5 / Ring-2 切分。 |
| **2. 微内核 (`packages/kernel`)** | **保留**（本轮冻结；未来按复现做 L2 微调） | 生产核心承重：`getAuthorityEpoch`、文件与外部效果两阶段提交、`suspendFiber`/`claimAndValidateWake`、KEK 管理、`shredRecord`/保全、`validateChain`、`capAllows`。同时有 4 个生产零引用休眠接口（`reconcileExternalEffect`、`getEgressLog`、`ftsSearch`、`wasBallastReleased`），以及三处结构局限：**全局单一授权版本号 `authority_epoch`**（[store.ts#L161](../../packages/kernel/src/store.ts#L161)）、**全局单一分区版本号 `compartment_epoch`**（[store.ts#L420-L423](../../packages/kernel/src/store.ts#L420-L423) + [effects.ts#L574-L580](../../packages/kernel/src/effects.ts#L574-L580)）、仅存内存的披露计数 `disclosureBySecret`（[effects.ts#L59](../../packages/kernel/src/effects.ts#L59)）。 | 本轮不改内核，先在上层接通外部效果查证与外发日志审计；若多 Space 并发或盲测揭示（[isolated-reveal.ts#L156-L157](../../apps/daemon/src/runtime/isolated-reveal.ts#L156-L157)）真实复现“跨 Space 误杀暂停任务”，再走 L2 审批将版本号拆分为按域/按分区管理并持久化披露计数。 | 若改分域版本号与持久披露需要大面积重写内核并破坏简洁性，或实测中全局版本号未造成跨 Space 阻塞，则调整演进方向或维持冻结。 |
| **3. VM (`packages/vm`)** | **保留（Ring-1 0 改动 · S2 污点与 Playbook 影子审计均已在 Ring-1.5 闭环）** | `packages/vm` 是薄异步组合子控制层而非字节码沙箱。**实际承重**：[s2-kernel.ts](../../packages/cognition/src/s2-kernel.ts) 与 [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts) 借其守住步数燃料上限、每步时钟与能力检查、并发只读与入口能力收紧；`BE-W1` 保持 `packages/vm` 二态 `TaintLevel` 0 行改动，在 Ring-1.5 [s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) 维护二维正交污点积格并折叠映射至 `L_secret`/`L_public`；`BE-W2` 保持 `packages/vm` 0 行改动，在 Ring-1.5 [playbook-v2-shadow-gate.ts](../../packages/cognition/src/playbook-v2-shadow-gate.ts) 完成纯内存零写盘配对重放，再经专用 `externalEgress: false` 本地端口单次调用冻结 `runShadowTap`（借 `reuseDekFromRecordId` 继承同舱室 0 字节彻底遗忘）。**其余保留接口**：`awaitWake`（同步挂起即唤醒）、`runShadowTap`（兼留 v1.0 S3）。 | 维持 `packages/vm` 冻结；结合本地对照与后续维护成本持续评估。 | 若后续外部执行底座使其沦为透传壳层且徒增维护成本，则经 L2 评审再议退役。 |
| **4. 执行器替换 (`ExecutorPort`)** | **保留抽象、瘦身请求参数、优先验证 S2**（不预设换引擎） | [executor/types.ts#L228-L234](../../packages/ports/src/executor/types.ts#L228-L234) 与 [failover.ts](../../packages/ports/src/executor/failover.ts)（有未清副作用时禁止切换）边界清晰，可插拔 S2、单轮模型与外部 CLI；但 `ExecutorStepRequest`（[types.ts#L92-L188](../../packages/ports/src/executor/types.ts#L92-L188)）混入大量 S2 内部装配字段。远端节点已于 `BE-W3` 落地持久化单调硬拦（[node-monotone-state.ts](../../packages/ports/src/nodes/node-monotone-state.ts)）与沙箱真实产物执行器（[sandboxed-artifact-handler.ts](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts)），待两台物理真机跨网验收 `F-06.06`。 | 本地对照实验未证明替换能降低总体成本。建议把 S2 专用依赖收回适配器内部；两台物理真机跨网实测真实产物与接管/撤权后再推进 `F-06.06`。 | 若候选引擎产生第二套无法与内核核对的权限/效果状态，或移除依赖后无法取回成果与遗忘，直接否决接入；若扩展 S2 维护代价明显高于局部组件，则局部替换。 |
| **5. 授权体系** | **合并收敛（归入 A3/后续提案，不改当前生产策略）** | 现状权限分散于 `capabilities`、`TrustCell`（默认单批限 1 项且混计文件与笔记）、`BotCapPreset`、临时票据与 MCP 策略；`note_patch_blocks` 绕开 `TrustCell`；[routes/trust-cells.ts#L51-L91](../../apps/daemon/src/routes/trust-cells.ts#L51-L91) 冻结/撤权未中止在跑任务。尚未落地 Default B 显式托付对象。 | **提案**：引入单一显式托付契约（记录主体、范围、预算、期限与退出方式），范围内默认高自主 Default B；**明确历史点击、登录、目录/笔记挂载与外来内容均不授权**；将 `TrustCell` 收敛为下属风控计数器。硬守五类边界确认（首次扩权、真实付款/提预算、对外不可逆承诺、受不可信输入污染后外发、越界）与**停止 / 撤权 / 撤回 / 遗忘**四分控制。**候选方案（未批准）**：评估独立钱包连接器与可选事先限额，但必须计入浏览器/终端/MCP 等其他花钱渠道的独立拦截，不把限额视为已开通。 | 若显式托付对象在“未授权对照 → 托付后单/双文件各六批 → 撤权重试”中仍出现误弹确认或越权漏拦，则调整范围粒度与默认阈值。 |
| **6. 任务与效果归属** | **先统一任务查询（A2/A3 备选）** | 现状无持久化的统一任务实体：运行中止句柄仅在内存；`chat_turns`（[stores/settings.ts#L294](../../apps/daemon/src/stores/settings.ts#L294)）不关联 `batchIds` 或 `suspendedFiberId`；费用与配额分散在 `daemon.sqlite`、`kernel.sqlite` 与 `cognition.sqlite` 四张表。 | A2/A3 先从现有记录组装只读视图，缺少持久关联时再评估 `runs` 与递增游标事件日志，按 `runId` 关联对话、主体、授权、批次、暂停点、外部效果、费用与成果版本，先提供只读查询契约再支持续跑。 | 若 `P0-PoC` 选定的底座自带可核对、可遗忘的事件日志，可直接映射为只读归属视图，避免重复落盘。 |
| **7. 前后端协同** | **保留 `WsHub` 与主干 Web 基线 `FE-W1..W3b @ ef6eecf`；方案 A 重装在 `feat/fe-v2-coss-studio` 推进中（未合入 `main`）** | [ws-hub.ts](../../apps/daemon/src/runtime/ws-hub.ts) 游标补齐机制与后端 `note.updated` 广播保持独立有效；G1 浏览器安全 `@silan/contracts`（`DAEMON_EVENT_TYPES = 122`）、`FE-W1a` 9 规则 `ThreadStateLedger` 与 `FE-W1..W3b @ ef6eecf`（**`80/80` PASS** + `test:e2e:g2` PASS）已在 `main` 运行；独立分支 `feat/fe-v2-coss-studio` 正在保留同一契约与 `ThreadStateLedger` 的前提下执行方案 A 组件重装（Step 1 v2.1 精修中）。以下为 `fd0f6d0` 旧 Web 历史教训（已退役，避免新前端重蹈）：1) [v05Contracts.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05Contracts.ts#L12-L84) 手工镜像类型曾漂移迫使 [s2Api.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2Api.ts#L76) 兼容；2) [S2ExecutionTimeline.tsx（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L136) 与 [S2BatchConfirmCard.tsx（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L39) 曾失真呈现续跑态；3) [noteBlockAdapter.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L68-L96) 曾缺 `surface` 分支；4) [v05WsInvalidationMap.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05WsInvalidationMap.ts#L20-L31) 与 [wsQueryPatcher.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/wsQueryPatcher.ts#L14) 曾缺笔记事件对齐。 | **新前端硬门槛（`main` 基线绿灯，方案 A 延续同一底线）**：直接消费过 `tsconfig.contracts-browser.json` 门禁的 `@silan/contracts`，禁手工双份维护；诚实两行回执、原笔记直达、`surface` 块保护与三方并发安全；前后端只共享事实、应用层适配、通用 UI 六层不管业务 I/O，方案 A 经 Lev 验收后合入 `main`。 | 若浏览器构建在后续波次无法直接消费 `@silan/contracts`，则改为脚本从 Zod 自动生成只读类型并加 CI 差异检查，仍禁手工维护两份定义。 |

---

## 3. 六条关键链路源码深审

### 3.1 笔记直写与批次两条链

- **现状（源码推断）**：
  - **直写链 `note_patch_blocks`**（[s2-aci.ts#L288-L306](../../packages/cognition/src/s2-aci.ts#L288-L306) → [tool-backend.ts#L420-L465](../../apps/daemon/src/s2/tool-backend.ts#L420-L465)）：校验写入权限、防泄密防火墙、`baseRevision` 版本锁与人工段落保护后直调 `noteStore.applyEdits`。
  - **批次链 `files_patch_batch`**（[tool-backend.ts#L467-L488](../../apps/daemon/src/s2/tool-backend.ts#L467-L488) → [s2-coedit-saga.ts](../../packages/cognition/src/s2-coedit-saga.ts) → [saga-backend.ts#L731-L760](../../apps/daemon/src/s2/saga-backend.ts#L731-L760)）：加密暂存清单 → 过 `TrustCell` → 事务提交笔记并保存改前快照 → 经内核两阶段提交写文件，支持回滚与冲突安全撤回。
- **发现的断层**：
  1. **事件广播已由后端补齐（UI 刷新与重读留待新前端验收）**：原 `930c732` 缺口已由 [note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45) 闭合，直写链（[tool-backend.ts#L453](../../apps/daemon/src/s2/tool-backend.ts#L453)）与批次链应用/恢复（[saga-backend.ts#L747](../../apps/daemon/src/s2/saga-backend.ts#L747)、[#L763](../../apps/daemon/src/s2/saga-backend.ts#L763)）均在落盘后发出与人工路由（[routes/notes.ts#L416-L422](../../apps/daemon/src/routes/notes.ts#L416-L422)）一致的真实单调版本 `note.updated`（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）；旧 Web 已退役，已打开编辑器自动刷新、直达原笔记入口与真实模型主动重读留待新前端建立后验收。
  2. **治理与撤回不对称（仍存断层，待后续收口）**：同一篇笔记走直写可绕开 `TrustCell` 且无撤回快照，走批次则计入单批上限。
  3. **多空间挂载笔记不可见（后续按需修复）**：[tool-backend.ts#L423](../../apps/daemon/src/s2/tool-backend.ts#L423) 硬检 `existing.spaceId !== space.id`，阻断了已挂载到当前 Space 的个人笔记；未来放开时须校验**显式读写授权（挂载本身不等于授权）**。
- **提案与证伪条件**：后端 `note.updated` 广播与“批次撤回不误套独立保存笔记”已落地保留；后续再按需评估合并统一风控与笔记直写撤回快照。若合并管线引入明显延迟或破坏 `baseRevision` 冲突语义，则保持独立入口、抽取共享后置钩子。

### 3.2 MCP 读取与云模型外发

- **现状（源码推断）**：
  - **MCP 分级**（[policy-mapper.ts#L41-L51](../../packages/ports/src/mcp/policy-mapper.ts#L41-L51) → [mcp/index.ts#L244-L280](../../packages/ports/src/mcp/index.ts#L244-L280)）：声明只读且非破坏的工具（除非第三方确认写策略）直接执行，不走内核外部效果暂存与 `egress_log`；写工具暂存时硬编码 `taintLabels: ["space_context"]`（[mcp/index.ts#L264](../../packages/ports/src/mcp/index.ts#L264)）。
  - **云模型外发**（[s2-adapter.ts#L417-L430](../../packages/ports/src/executor/s2-adapter.ts#L417-L430) → [model-port.ts#L296](../../packages/ports/src/model/model-port.ts#L296)）：做密钥扫描与脱敏后直调 `@earendil-works/pi-ai`，不经过内核 `Export` 校验或 `egress_log`。
  - **污点链路（`BE-W1` 已在 Ring-1.5 闭合，0 改 Ring-0/1）**：原 [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts) 硬编码 `L_public` 已替换为 [s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) 二维正交污点积格（`confidentiality × integrity`），覆盖外部工具报错信道与远程 `streamable_http`/`third_party` 只读 MCP 在 `space_private` 下强制走 Ring-0 `prepareExternalEffect` 2PC 与 `egress_log`（[b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) `B3-7`、`BE-W1-E2E-3` 实测通过）。
- **发现的断层（双向风险，尚未实测攻击样本）**：① 空间私有正文（非密钥）可能作为参数发给自称只读的远程 MCP；② 读取不可信外部 MCP/网页内容后，因未标记“受外部污染”，后续写操作或再次外发不会触发**污染后外发确认**；③ 云模型外发与 `getEgressLog` 尚未接入统一的隐私审计视图。
- **提案与证伪条件**：在 S2 启用“公开 / 空间私有 / 外部不可信”三态污点追踪；远程只读 MCP 接触私有或受污染上下文时受显式外发范围约束并记入审计；受外部不可信内容污染后的外发与越界写入强制轻量确认。若将全部只读 MCP 标为不可信在日常任务中造成频繁误打断，则按连接器信任级别与实际数据依赖细化污点，不取消污染后外发确认。

### 3.3 SSE 与任务解耦

- **现状（源码推断）**：
  - [routes/runtime.ts#L450](../../apps/daemon/src/routes/runtime.ts#L450)、[routes/bot-turn.ts#L326](../../apps/daemon/src/routes/bot-turn.ts#L326)、[routes/s2.ts#L488-L575](../../apps/daemon/src/routes/s2.ts#L488-L575) 与 [single-turn-fallback.ts#L449-L455](../../apps/daemon/src/runtime/single-turn-fallback.ts#L449-L455) 均把当前请求的 `AbortController` 绑定到 HTTP 请求中止信号与 SSE `ReadableStream.cancel()`。
  - `fd0f6d0` 旧前端 [useThreadStream.ts#L54-L58（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L54-L58) 曾在切换会话、组件卸载与点击停止时调用同一 `clearActiveStream()` 主动中止请求（现旧 Web 已退役，后端 A3-2 已独立补齐显式 `/stop` 接口）。
- **严格区分（避免夸大）**：按源码推断，**当连接真正断开或组件卸载触发主动 abort 时**，当前流式任务会被中止；但 **Daemon 进程本身仍存活**，此前已提交到磁盘/数据库的成果并不会消失；而浏览器切标签页、退后台与不同页面跳转是否必然断连，**尚未经真实浏览器复现**。此外，若在流式续跑期间连接断开，由于快照在续跑前已被消费（见 3.4），存在已提交批次但后续步骤丢失的风险。
- **提案（归入 P0-PoC / A3）与证伪条件**：将任务执行生命周期从 HTTP 流中解耦，由 Daemon 托管任务并写入可重连的递增事件流（复用 [ws-hub.ts](../../apps/daemon/src/runtime/ws-hub.ts) 游标协议），前端切页/断连只断开订阅不发中止；新增独立 `stop` 接口区分“主动停止”与“连接关闭”；进程重启后将未完任务标记为中断，先核对内核未决效果、禁自动重放。若 `P0-PoC` 实测纯文本单轮问答走持久日志导致首字延迟明显恶化，可为无副作用纯问答保留轻量直通路径，仅对含工具/续跑任务启用托管运行。

### 3.4 Bot 与审批续跑

- **现状（源码推断，含 A1 验收基线核对）**：
  - 值得保留的安全骨架：[resume-runner.ts#L473-L525](../../apps/daemon/src/s2/resume-runner.ts#L473-L525) 在续跑前重新核验原发起 Bot 存活、未卸载、未遗忘，并按实时权限上限重新收紧工具集、剔除已遗忘来源条目。
  - 发现的断层：
    1. **回执失真（A1-2 范围内）**：[routes/s2.ts#L42](../../apps/daemon/src/routes/s2.ts#L42) 默认不自动续跑，[resume-runner.ts#L415](../../apps/daemon/src/s2/resume-runner.ts#L415) 在未请求续跑时删除快照并返回动作结果；[A1 验收基线](ROADMAP.md#a1-验收基线)已在真实 daemon + 脚本模型中复现：时间线与批改卡未把动作结果与后续任务分开展示，且会误把未续跑、续跑失败或再次暂停渲染成继续/完成。
    2. **续跑生命周期与上下文断层（归入 A2 / P0-PoC 备选，不改 A1-2 范围）**：[resume-runner.ts#L449](../../apps/daemon/src/s2/resume-runner.ts#L449) 在执行续跑前即永久删快照（断连或崩溃后不可再续）；批准时用户附言未写回模型上下文（[resume-runner.ts#L533](../../apps/daemon/src/s2/resume-runner.ts#L533) 仅拒绝时写入）；续跑复用挂起前冻结的系统与动态上下文（[resume-runner.ts#L643-L645](../../apps/daemon/src/s2/resume-runner.ts#L643-L645)），不自动感知暂停期间的人工改稿；`memAccess` 失败静默传 `undefined`（[resume-runner.ts#L550](../../apps/daemon/src/s2/resume-runner.ts#L550)）；续跑完结未触发后台记忆整理（对照 [routes/runtime.ts#L372](../../apps/daemon/src/routes/runtime.ts#L372)）；全局版本号变更会令无关 Space 暂停态永久失效（[effects.ts#L574-L580](../../packages/kernel/src/effects.ts#L574-L580)）；会话历史返回（[stores/settings.ts#L294](../../apps/daemon/src/stores/settings.ts#L294)）不带暂停点与批次关联。
- **提案与证伪条件**：**A1-2** 只修正时间线与两处批改卡的诚实回执与不误导展示，不改动默认续跑选项与后端快照生命周期；**A2** 按 `P0-PoC` 结论设计只读恢复查询、双端单次生效确认、续跑达稳态后再清理快照、透传批准附言并注入人工改动摘要。若刷新全量上下文导致模型重复已完成动作或缓存命中大降，则改为保持前缀稳定、仅追加紧凑的“暂停期间人工变更”增量提示。

### 3.5 短期授权续租与撤权

- **现状（源码推断，未做 24 小时连续运行复现）**：

| 凭证 / 租约 | 源码位置 | 默认期限 | 自动续租 | 撤权实时性 | 源码推断的风险（待实测） |
| --- | --- | --- | --- | --- | --- |
| 分区 KEK（内存解锁） | [kek-manager.ts#L14](../../packages/secrets/src/kek-manager.ts#L14)、[daemon/index.ts#L173](../../apps/daemon/src/index.ts#L173) | 24 小时 | 无 | 遗忘时清零 | 启动解锁一次且未见续租定时器；按 [store.ts#L142-L145](../../packages/kernel/src/store.ts#L142-L145) 推断，进程连续存活超 24h 后 KEK 会被清零，需要该 KEK 的读写与唤醒可能报过期（**尚未经 24h 长驻复现**） |
| 单文件暂存效果 | [plain-folder-port.ts#L32](../../packages/ports/src/fs/plain-folder-port.ts#L32) | 60 秒 | 无 | 依赖全局版本号 | 人工审阅稍慢易过期 |
| MCP 写暂存效果 | [transport-builder.ts#L46](../../packages/ports/src/mcp/transport-builder.ts#L46) | 300 秒 | 无 | 全局版本号 + 启动代际 | 离页片刻易过期；按源码推断重启推进 `boot_epoch` 后旧票据会被拒（待重启实测） |
| S2 执行票据 `CapToken` | [saga-backend.ts#L138](../../apps/daemon/src/s2/saga-backend.ts#L138) | 10 分钟 | 无 | 内存中止 / 全局版本号 | 长任务超时可能在执行步内被拒 |
| 浏览器 Session / 令牌 | [session-auth.ts#L7](../../apps/daemon/src/security/session-auth.ts#L7) | 7 天（纯内存） | 无 | 重启即清，缺单端撤权 | 不绑定授权版本号；静态 `daemon.token` 无过期 |
| 外部记忆 MCP 令牌 | [stores/mcp-memory.ts#L160-L163](../../apps/daemon/src/stores/mcp-memory.ts#L160-L163) | 永不过期（`NULL`） | 不适用 | `revokeClient` 即刻失效 | 缺少默认短期期限与轮换 |
| IME 设备令牌 | [ime/pairing.ts#L41](../../packages/ports/src/ime/pairing.ts#L41) | 1h 访问 + 30d 滚动 | **有** | **独立 `ime_authority_epoch`，秒级单/全设备撤权** | **当前最佳参考实现** |
| 远端节点租约 | [routes/nodes.ts#L332-L369](../../apps/daemon/src/routes/nodes.ts#L332-L369) | 受上限约束 | 无 | 推送签名撤租消息 | 离线节点依赖租约自然到期兜底 |

- **核心断层**：① KEK 缺受控续租路径（源码推断风险，直接影响日用目标，需先复现再修）；② [routes/trust-cells.ts#L51-L91](../../apps/daemon/src/routes/trust-cells.ts#L51-L91) 冻结/撤权未调用 `abortS2RunsForTarget`，在跑任务不会立即停住；③ 全局 `authority_epoch` 过粗，IME 已被迫单建域级版本号；④ 给人确认的业务意图有效期与给机器执行的短票据混为一谈。
- **提案（归入 A3 / 后续）与证伪条件**：先对 24h KEK 过期做可控时钟复现，再增加绑定钥匙串/锁屏状态的受控续租；将撤权统一接入中止在跑任务与清理未生效暂存态；中期借鉴 IME 引入按空间/按授权的分域版本号，将短命执行票据与用户显式托付解耦（托付有效且未撤权时由心跳续签短票据，撤权即停且旧权限不可续跑）。若自动续租在系统锁屏后仍允许静默解密，则必须收紧到系统解锁事件或空闲锁定阈值。

### 3.6 跨来源派生数据遗忘

- **现状（源码推断）**：
  - 单分区遗忘基础扎实：[compartment-shred.ts](../../apps/daemon/src/services/compartment-shred.ts) 先落 `pending_shred_compartments` 意图，遵守内核保全阻断，执行多库 `secure_delete`、FTS5 优化与严格 WAL 截断/压缩，并已在 5 处建立来源关联表（笔记块、旁注、Wiki 编译批、记忆检查点及 Bot 产物清洗）。
- **发现的断层（源码推断，跨 Space 残留待测试复现）**：
  1. **多存储手工扇出易漏**：内核共享 DEK 机制（`reuseDekFromRecordId`，[store.ts#L226](../../packages/kernel/src/store.ts#L226)）生产零引用，当前依赖 [bootstrap-stores.ts#L146-L171](../../apps/daemon/src/bootstrap-stores.ts#L146-L171) 手工逐表接入。
  2. **跨 Space 读取后的对话与轨迹残留**：遗忘源 Space 时，[shred-purge.ts#L189](../../apps/daemon/src/stores/shred-purge.ts#L189) 仅清理他区 `chat_turns` 的引用字段而保留派生答复与全文索引；[compartment-shred.ts#L249-L258](../../apps/daemon/src/services/compartment-shred.ts#L249-L258) 仅在销毁 Bot 时清理跨区 S2 轨迹，遗忘 Space 时未扫他区 S2 轨迹与快照。
  3. **跨 Space 记忆/综合/张力卡物理残留**：[lineage-closure.ts](../../apps/daemon/src/services/lineage-closure.ts) 在查询期用三值闭包拦截发布，但未物理清除存活 Space 中经 `derived_from` 派生的记忆、向量与综合记录。
  4. **非 Wiki 写入的挂载笔记与画布缺来源登记**：仅 [personal-wiki-compiler.ts#L433](../../packages/cognition/src/personal-wiki-compiler.ts#L433) 登记 `note_block_source_compartments`；[canvas-search.ts#L204-L218](../../packages/notes/src/canvas-search.ts#L204-L218) 仅置空存活画布引用字段，不清洗节点内已拷贝的派生文本。
  5. **全局 `compartment_epoch` 误杀**：任意分区遗忘（含盲测揭示销毁临时分区）推进全局版本号，源码路径会令其他 Space 暂停任务永久失效。
  6. **已知物理边界（诚实披露）**：见 [KERNEL_LIMITS.md](KERNEL_LIMITS.md) 与 `F-07.03`（内核效果表保留路径审计字符串、共享空间外发副本无法远程物理销毁、存储介质磨损均衡与系统备份不在应用层担保范围）。
- **提案与证伪条件**：近期不破冻结，先建立统一 `ShredParticipant` 注册表防遗漏，补齐遗忘 Space 时的跨区轨迹/派生对话/派生记忆与挂载块来源清理，并在 [tests/physical-edges.test.ts](../../tests/physical-edges.test.ts) 补跨 Space 遗忘回归测试；中期按复现证据在 L2 评估分分区版本号或按需启用共享 DEK。若全量跨区扫描导致遗忘耗时过长或锁竞争严重，则改为按来源分区建统一派生索引表替代扫描。

---

## 4. 分阶段演进路径（现状对齐路线图，不预设换引擎 / 分库 / 删 VM）

| 阶段 | 对齐路线图 | 范围边界与当前状态 | 冻结约束 |
| --- | --- | --- | --- |
| **近期 · 最小交接闭环** | **A1-2**（后端事件层保留，旧 Web 层已退役） | 后端 `note.updated` 广播已落地并保留（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）；`fd0f6d0` 旧 Web 层两行诚实回执、`surface` 块保真与三方[并发重放](ROADMAP.md#a1-验收基线)保护已随旧 Web 退役，其验收门槛留待新前端延续。**默认 `continueRun: false`、人工段落保护与冻结内核不变。** | 严守 Ring-0/1 冻结 |
| 执行底座 · 本机对照已完成 | P0-PoC | 本地隔离对照实验支持先验证扩展 S2，暂缓引入两项 Pi 组件。仍需实测真实跨机、费用核对与跨来源遗忘 | 不改变当前依赖或内核 |
| **中期 · 恢复、托付与解耦** | **A2 / A3 + 后端七波 `BE-W1..W6 @ bf5901f` 合入 + 前端路线 A 质感收口（生产默认未切）** | 后端隔离验收已覆盖：A2 个人单批只读恢复（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)）、A3-1 显式 Default B 单目录托付/`until_revoked`/三步撤权与对话撤权（仅 `explicit_default_b` 隔离配置）、A3-2 后台离页执行/显式 `stop`/双进程 `SIGKILL` 对账（仅 `enableDetachedRuns=true` 隔离配置）及 `BE-W4 @ 3639d55` 真实存量 SQLite 正向切换/一键回滚演练（[be-w4-policy-migration-drill.test.ts](../../tests/be-w4-policy-migration-drill.test.ts)）；**生产默认维持 `legacy_trust_cell` 与 `enableDetachedRuns=false`、零存量迁移**；后端七波 **`G1 + BE-W1..W6 @ bf5901f`**（`557/557` PASS + 三套评测基准 PASS `NFR=0`，累计 7 波 0 改 Ring-0/1）已合入 `main`；前端推进路线 A（[`DESIGN.md`](../../DESIGN.md)）质感精修与全站统一收口，待单次真云模型冒烟与 Lev 正式切流及 `v0.6` 桌面薄壳（评估 `Tauri v2` 替代 Electron）与真机实测。 | 严守 Ring-0/1 冻结 |
| **远期 · 证据驱动微调** | **v0.6 日用 → v1.0** | 仅在上层出现具体失败复现且经独立双签与 Lev 批准后，才评估 L2 内核微调（分域版本号、持久披露计数、外部效果查证闭环）、远端节点真实执行与基于 `SurfaceSpec`/`Playbook` 的个人 App 演进。 | 须上层复现 + 双签 + Lev 批准 |

---

## 5. 待 Lev 决定的不可逆架构与契约议题

以下重大取舍均保留给 Lev 基于实测证据决定，本轮不擅自修改生产策略或核心契约：

1. **执行底座的长期承诺**　本地对照实验支持先延伸 S2。只有在上游能减少长期维护、授权与效果保持单一归属、组件退出后仍能恢复与遗忘时，再评估正式接入。
2. **Default B 显式托付的存量迁移与边界**：存量已挂载空间默认不自动升级为已托付；确定首次明确托付的默认期限、预算上限与扩权提示方式。
3. **付款控制与独立钱包连接器（候选方案，尚未批准）**：是否引入独立钱包连接器及可选事先限额；明确额度并非默认开通，且浏览器、终端、第三方 MCP 等其他渠道的付款、订阅与提预算仍须独立强确认与硬限制。
4. **远程只读 MCP 与云模型默认外发策略**：接触 Space 私有内容或受外部不可信内容污染时，采用连接器级显式勾选 + 污染后外发确认，还是每次传出私有片段前确认。
5. **Ring-0 演进窗口（L2 不可逆契约）**：若多 Space 并发与盲测揭示真实复现全局版本号跨区误杀，是否批准小范围 L2 内核升级（分域版本号 + 持久化披露计数）。
6. **个人软件**　App 延续 Artifact 身份、数据、版本与权限边界。先复用 `SurfaceSpec` 和 `Playbook`。若真实旅程证实能力不足，再提请评估受限运行时。

---

## 6. 验收状态与未测边界

| 证据级别 | 已核验内容 | 边界与说明 |
| --- | --- | --- |
| 原型（历史） | [冬季刊交接（`fd0f6d0` 已退役）](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html) | 旧原型已从工作树退役，不约束未来视觉，也不代替新前端验收 |
| 确定性测试 | [架构门禁](../../tests/boundary.test.ts)与[交接复现](ROADMAP.md#a1-验收基线) | 脚本安排了模型调用，不能证明自主判断 |
| **源码推断** | 本文 §1–§3 的链路剖析（含 SSE 连接中止机制、KEK 24h 无续租、MCP/云模型双向污点断链、跨 Space 遗忘缺口等），均已核对对应源码路径与行号。 | 静态分析不等于已实测复现，不得替代真实验收。 |
| 真实运行 | 本地执行对照实验在隔离目录运行本地进程并注入故障 | 浏览器切页、真实云模型、长驻授权过期与跨设备实机联调待验收 |
| 未测 | 生产默认开启显式托付/离页执行、真模型与新前端端到端交接、双端实机接管、KEK 24h 续租、跨空间派生遗忘清理 | 隔离后端单测不代替生产默认与真实验用，逐项核对原件、事件与权限。[F-01.07](FEATURE_MAP.md) 保持部分交付 |
