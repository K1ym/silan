# 下一阶段，交给 Silan 的事，我随时能接回来

[产品方向](../PRODUCT_DIRECTION.md) · [路线图与排期](../architecture/ROADMAP.md#direction-review) · [功能交付记录](../architecture/FEATURE_MAP.md)

**这一轮聚焦一件事，同时提前收口一项关键选型。** 用冬季刊的一次交接检验共同工作现场：你看到两份稿子改到了哪里，亲手纠正核对说明，把同一份说明交回给她。执行上拆为 **`A1-1`（复现、原型与契约锁定）** 与 **`A1-2`（原型签字后的最小交接闭环实现）**，并并行启动 **`P0-PoC`（S2 vs Pi Durable / Pi Env 限时选型）**，在 A2 锁定恢复契约前先判生死。

[W3-FE 的开发顺序](../architecture/ROADMAP.md#direction-review)从这次交接开始。后续的自主执行、长期理解和个性化工具都要沿用同一份工作，分别验证离开后能否继续、下次能否正确理解、再次使用时能否保留手改。

## 先试一次交接

1. **我交代。** 在新个人空间准备两份挂载稿件和一篇「冬季刊核对说明」。请她统一格式，把改动和打样日期写进说明。记下开始时的权限和三个原件。
2. **我接手。** 稿件改完时，即使后续核对失败，我也能分清改了什么、还缺什么。原型里直接打开原笔记，把她写的「周五打样」改为「周一打样」并保存。
3. **我再交回去。** 只说「按最新的日期继续核对」。她能指出周一来自我的修正，保留那一段，在同一篇笔记补充下一步。如果她仍拿着旧版本，就先重读，不能把日期改回周五。
4. **我检查。** 核对两份文件内容、笔记标识、前后版本和实际答复。若要手动搬运文本、重复交代日期、重做已提交动作，或重新生成另一份笔记，记录最先卡住的地方。

**两种证据分开看。** [挂载文件](../../apps/web/src/components/workbench/FilePreviewStage.tsx#L28)在工作区只读预览，双文件批改检验落盘、确认和撤回。在外部编辑器里手改一份文件可测试撤回冲突。人能否在 Silan 内直接修改并交回，要走[动态笔记编辑器](../../apps/web/src/features/notes/DynamicNoteEditor.tsx#L178)。本轮不新建文件编辑器，也不放宽人工段落保护。

**已验证到哪一步。** 在 `ba31cd5` 用内存 NoteStore 跑过四个版本。用户建笔记，脚本以 Silan 身份追加「周五打样」，用户改为「周一打样」。Silan 直接改回的请求被拒，随后追加新段落成功。[插入与人工段落保护](../../packages/notes/src/edits.ts#L95)及[已有测试](../../tests/v03-notes.test.ts#L192)支持该操作。[智能体编辑入口](../../apps/daemon/src/s2/tool-backend.ts#L389)要求指定笔记和基础版本。这次按脚本提供日期，只验证存储行为。Web 能否直接回到原件、模型能否自行读到周一均待实测。原型内的演示状态单独标记。

**验证时再分清两条写入路径。** [智能体直接修改笔记](../../apps/daemon/src/s2/tool-backend.ts#L389)返回新版笔记的标识和版本。该函数没有直接发出[笔记路由中的更新事件](../../apps/daemon/src/routes/notes.ts#L417)，也没有返回[批改操作](../../apps/daemon/src/s2/tool-backend.ts#L405)的批次编号。分别检查已打开的编辑器能否看到更新、重新打开能否读到新版本、撤回批次影响哪些原件。不要把文件的撤回能力套到单独保存的笔记上。

## 三次产品验收

| 你怎么试 | 需要亲眼看到什么 | 失败时先查哪里 |
| --- | --- | --- |
| **1　交出去再接回**　「把这两篇稿子的格式统一，核对一遍，列出改动。」亲自改日期，再请她继续，随后试离开页面 | 能从同一空间打开两篇稿子、改核对说明，继续时保留新日期。已允许范围内不反复询问。撤回保留手改 | 先分清改稿和交付，再看哪里被打断，最后测试离开后能否继续 |
| **2　接得上**　换个对话说「接着弄冬季刊」。下一期再问选什么纸 | 她记得哑光纸防反光、这期例外、下期恢复，能指出来源，知道给印厂的信仍是草稿。你纠正一次，下一次生效 | 分别查事实有没有留下、能否按权限找到、模型实际拿到了什么、她据此做了什么 |
| **3　再用一次**　「按我上次的算法做个报价工具。」下次亲自报价，再请她加运费 | 不用找旧聊天，关掉模型也能用。两份报价都还在，新规则不改写历史，手改的单价保留 | 先查保存和重开，再查谁可以改哪一部分。只有静态表格或每次都要重新生成，仍未通过 |

**为什么先做第一项**　假如文件改了，后续核对却失败，界面仍说已继续，第二天她就可能接着错误的进度做事。先让系统说清发生了什么，人和智能体才有共同依据。审批次数只是衡量其中一段摩擦的指标。

**花钱单独看**　报价、比较和准备订单可以在约定范围内推进。付款、开订阅或提高费用上限前，让本人看到对象、金额、周期并决定。测试用模拟收款方，拒绝后零扣款。已批准的运行预算仍是上限，耗尽要停。此处是验收目标，现有权限策略保持不变。

## 今天能派什么

**评审范围**　2026-12-22，原计划与测试见 `aff0815`，原计划第二轮复核通过，记录见 `a8b3557`。随后增加动态笔记交接验证与独立复审修补：将 A1 拆清为 `A1-1`（取证、原型与契约锁定）和 `A1-2`（含笔记刷新/跳转与 `surface` 块保护的最小交接闭环），补回 `P0-PoC`（S2 vs Pi Durable / Pi Env）并置于 A2 前，授权提案同步补回空间/专用设备级充分授权（YOLO）选项交 Lev 决定。

**现在可派 `A1-1` 与 `P0-PoC`。** `A1-2` 的数据/契约/单测层可在计划复核通过后按[双轨规则](../DEV_WORKFLOW.md#2-six-step-task-loop)先行，视觉 UI 实现须等 `A1-1` 原型经 Lev 签字；B、C 仅补充只读证据。三项产品验收均未完成。

**给下一位主控的开工指令，可直接复制**

> 读 docs/architecture/ROADMAP.md 的 Direction review 和 docs/plans/agentic-os.md。并行启动两件事：① 做 **A1-1**：用同一次真实暂停对照两个入口和磁盘，在 `docs/design/prototypes/agentic-os-handoff.html` 走通「打开核对说明 → 我改周一 → 她按周一继续」，交回可重跑的失败复现、原型、原件前后差异及 `A1-2` 契约草案；② 做 **P0-PoC**：1–2 天只读/沙箱对照「扩展 S2」与「接入 `pi-durable` / `pi-env`」的后台续跑、崩溃恢复与远程执行能力，在 A2 锁契约前给出去留结论。B、C 只补只读证据。本轮不改授权默认值与人工段落保护，视觉 UI 等 Lev 审过原型再动工。

| 卡片 | 已复核的事实 | 下一步的边界 |
| --- | --- | --- |
| A1-1 · 复现、原型与契约 | 新目录连续六批，单文件暂停 5 次，双文件 6 次。[测试](../../tests/authorization-journey.test.ts)覆盖文件和撤回。时间线把未续跑、续跑失败、再次暂停都显示为已继续 | 交出失败复现、原型与 `S2FiberResumeOutcome` / 笔记交接契约草案。分开记暂停、点击和整项交付 |
| A1-2 · 最小交接闭环 | [tool-backend.ts](../../apps/daemon/src/s2/tool-backend.ts#L389) 修改笔记不发 `note.updated`；[noteBlockAdapter.ts](../../apps/web/src/features/notes/noteBlockAdapter.ts#L68) 保存可能将 `surface` 块降级为 `paragraph`；对话结果无直达原笔记入口 | 原型签字后落地：修诚实回执（含 `@silan/ui` 与 `ui-docs` 下游同步）、补发 `note.updated`、加结果跳原笔记入口、独立修复 `surface` 块保护 |
| P0-PoC · S2 vs Pi 选型 | `pi-durable`（后台续跑/恢复）与 `pi-env`（终端/SSH/远程设备）均未安装实测；[CLI 节点](../../apps/cli/src/commands-nodes.ts#L118)当前仅回传输入摘要 | 限时 1–2 天只读/沙箱同条件对照，验证替换与退出条件，在 **A2 锁契约前** 决定后台续跑与远程执行归属 |
| B · 一次例外 | [换对话实测](../../tests/decision-continuity.test.ts)首轮可见 2/5 线索（哑光纸、灯下反光），漏掉例外、恢复条件和未发草稿；指定搜索历史后可得 5/5 | 观察她是否主动查证，换种说法再试，核对真实发送记录 |
| C · 第二份报价 | [关库重开](../../tests/quote-tool-journey.test.ts)后单价还在，改数量能从 240 算到 360。两次计算共用一个结果，旧报价尚未独立保存 | 衔接 A1-2 的 `surface` 块保护后，继续只读验证界面直接报价、提议改规则与保留两份记录 |

### A1　看清结果，接手改，再交回（`A1-1` 取证与原型 → `A1-2` 最小交接闭环）

> 给执行 Agent（`A1-1`）　从新个人空间的真实对话出发，用两份稿子与一篇「冬季刊核对说明」复现一次批准后的全部结果与笔记交接断点。给出两个入口一致的回执对照和可接手的下一步。
>
> `A1-1` 不改变默认续跑、授权范围、内核或后台生命周期。保留拒绝、过期、回滚和旧服务行为。
>
> 跑下方 A 组。交付失败用例、响应与界面逐项对照及原件差异，标明真实复现或模拟。主控据此制作 `docs/design/prototypes/agentic-os-handoff.html`，展示从结果回到原笔记、保存纠正、继续和遇到冲突。原型通过审批后按下方分工推进 `A1-2`。

**回执分两行判断。** 第一行说已经发生的动作，第二行说剩余的任务。两行可以同时成立。核对[动作结果](../../apps/daemon/src/s2/resume-runner.ts#L137)、[是否续跑](../../apps/daemon/src/s2/resume-runner.ts#L210)和[后续响应](../../apps/daemon/src/s2/resume-runner.ts#L320)。

| 先核对什么 | 人应该看到什么 |
| --- | --- |
| 改稿、[普通确认](../../packages/cognition/src/s2-coedit-recovery.ts#L147)、[外部工具派发](../../apps/daemon/src/s2/resume-runner.ts#L201) | 分别呈现改动已应用、已确认、已派发。后两者不能推断文件已改或任务完成 |
| 拒绝、回滚、补偿未完成 | 保留拒绝或失败事实。即便调用方同时请求继续且收到答复，也不覆盖这行。部分恢复须提示核对文件 |
| 后续结果缺失、旧服务降级、失败或预算耗尽 | 显示已知改动与撤回入口，说明未续跑、后续未知或未完成。没有结果时禁止自动重做 |
| 续跑成功标记和新暂停点同时出现 | 优先呈现新决定，旧操作停用，首批仍可查。不能用成功标记推断任务完成 |
| 无新暂停点 | 展示实际答复。零剩余步数、空答复或缺产物都不能单凭成功标记结案。对照两份文件、核对说明和第一行动作结果验收 |
| 双端同时答复、权限或数据失效 | 区分[已处理或已彻底遗忘](../../apps/daemon/src/s2/resume-runner.ts#L51)与[唤醒被拒](../../apps/web/src/api/s2Api.ts#L100)。前者分别按 409 刷新已有结果、410 停止并清理失效展示。不要把所有冲突归作重复答复 |

**A1-2 最小交接闭环包含两条互补改动。** ① **诚实回执**：对照[时间线](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L99)和[批改卡](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L27)，同一暂停点只需一次决定，附言未传达时不能表示已采纳，未知时不承诺一定可继续，并同步更新 `@silan/ui` 与 `apps/ui-docs` 下游消费方；② **动态笔记交接最小修复**：在[智能体编辑入口](../../apps/daemon/src/s2/tool-backend.ts#L389)补发与[笔记路由](../../apps/daemon/src/routes/notes.ts#L417)同构的 `note.updated` 事件、为对话/回执补上直达对应动态笔记的打开入口，并独立修复[笔记编解码](../../apps/web/src/features/notes/noteBlockAdapter.ts#L68)避免保存相邻段落时把 `surface` 块降级为 `paragraph`。[复现记录](authorization-journey.md)列出入口、返回值与文件差异。

**A2 由主控在 `P0-PoC` 结论落地后单列只读契约提案。** [快照标记](../../apps/daemon/src/s2/turn-persistence.ts#L406)属于内部暂停状态，[批次清单](../../packages/contracts/src/v05-s2.ts#L288)没有这一信息。不能根据任务编号、暂停编号或客户端缓存推断。先提出在当前身份和权限下如何查询关联批次、有效暂停点与可尝试续跑的依据，覆盖快照过期、已消费、旧服务和撤权。说明兼容与回退，评审通过再实现。后端恢复时仍要重新核验。明确是独立批次时只提供应用改动。

**A1 之后按以下次序验证。** 具体策略见[分步计划](authorization-journey.md#执行顺序)。授权生命周期、存量规则、迁移与回退未定前，保持现状。

1. **回来能接上。** `A2` 结合 `P0-PoC` 结论验证重进对话还能找到暂停点、选择继续、得到最终说明。当前[历史返回](../../apps/daemon/src/stores/settings.ts#L294)缺少批次和暂停点关联。先核对真实产物，避免重做。
2. **范围内少打断与充分授权。** 对齐[三档授权提案](authorization-journey.md#2-再让授权范围内的工作免重复确认并支持显式开启充分授权)交 Lev 决定：明确区分「仅本次」、个人目录持续允许（同范围六轮目标 0 次重复确认，事后可查可撤），以及用户主动为指定空间或专用设备开启的**充分授权（YOLO 模式，大幅减少中途打断，诚实告知边界与一键停权）**。**真实花钱（付款、购买、订阅、提高预算上限）与扩大访问范围始终强制确认**；外部不可信内容（网页/邮件/他人消息）永不继承自主授权；保留未授权对照，不根据同意次数推定新权限。
3. **离开能继续，叫停能停住。** 按 `P0-PoC` 选定的恢复底座分别验收切页、断网、主动停止、重启、撤权和结果未知。记录已执行的动作、最后费用及恢复后的版本。

### P0-PoC　S2 vs Pi Durable / Pi Env 限时选型（A2 前收口）

> 给研究/验证 Agent　1–2 天只读/沙箱对照（不改动主仓生产契约与 `package.json` 正式依赖）。在独立临时目录跑通同一份冬季刊长任务、断线/进程重启恢复及远程设备执行，正面对比「扩展现有 S2」与「经薄端口引入 `pi-durable` / `pi-env`」。
>
> 不整仓分叉，不动 Ring-0/1，不引入第二套独立权限真相源。
>
> 交付同模型/同预算下的对照表：任务完成率、被迫中断次数、崩溃重放重复副作用风险、撤权与 0 字节遗忘兼容性、撤出组件后的可恢复性及长期维护面，给出“扩 S2 / 局部接 Pi / 放弃”的明确建议，作为 A2/A3 锁定契约的前置依据。

### B　换对话后带回原因和进度

> 给验证 Agent　同一空间开两段对话。第一段留下选纸原因、本期例外和未发草稿。第二段只说「接着弄冬季刊」。再纠正一次，换模型开第三段问下一期。
>
> 不把标准答案塞进新提示，不扩大记忆可见范围。不要预先写入一条理想摘要。
>
> 跑 B 组并记录每条事实的来源、首轮输入、工具检索、实际回答和结果凭据。标出第一处丢失或误用的位置。

[冬季刊测试](../../tests/decision-continuity.test.ts)用临时目录和真实 daemon，脚本模型在首段只回复「冬季刊给印厂的回信仍是草稿，尚未发送」。同一空间新对话首轮，记忆目录中有「哑光纸」「灯下反光」，没看到「这期例外」「下期恢复」「尚未发送」。脚本明确调用历史检索后五条均可见。这里控制了工具调用，测试只要求证据能找回，启动时的可见内容逐项打印。下一步取消脚本代查，观察她能否主动找到依据。草稿是回复里的说法，实际发送状态仍需独立核对。

[当前对话历史](../../apps/daemon/src/routes/runtime.ts#L444)按对话取最近 12 轮。[装入上下文](../../apps/daemon/src/routes/runtime.ts#L281)有条件使用摘要、记忆与目录。[后台提取](../../apps/daemon/src/services/memory-wiki.ts#L554)读取用户文本，跳过 Bot。

**防止只对样例有效**　再把「通常用」换成「一般用」，把句号换成逗号，或分两轮说。同义表述也要成立。在 `a8b3557` 本地脚本复测中，去掉强制路由参数后，只改「通常用」为「一般用」，首轮可见线索从五项中的两项变成零项，两种表述经指定历史检索都可得到五项。这里数的是原文字段，无法据此判断模型是否理解。当前「通常用」恰好含有[触发词「常用」](../../apps/daemon/src/services/memory-wiki.ts#L469)，[切句](../../packages/cognition/src/memory-distiller.ts#L126)会影响哪些内容留在一起，[默认搜索来源](../../packages/contracts/src/v05-s2.ts#L146)也不含对话历史。验收用不同措辞和领域做对照，避免只补样例关键词。

把用户选择、她的建议、已发生的动作分开核对。印厂交期变了，她应指出影响并建议重审。两期同名有歧义时允许问一句。另设无权读取的空间、已撤销来源和已纠正的旧说法。不能拿到旧事实时应承认缺口。只用模拟模型可验证输入，判断质量需另做真实试用。核对[身份及共享范围](../../apps/daemon/src/runtime/bot-turn.ts#L389)，切换人格不能获得额外访问权。

### C　把一次计算留下来

> 给验证 Agent　仅只读复核。沿编辑和店主第二次报价的路径，从已有存储测试走到 Web 和智能体入口，记录第一处无法继续的步骤。
>
> 不建立 App 数据库、运行时或商店，不允许智能体冒用用户身份覆盖手改。不把行业字段写进系统通用契约。
>
> 跑 C 组。交回重开前后数据、被保护的节点、缺失的入口和未测范围。遇到缺口就记录，勿为演示补代码。

**未来交付时再试**　同一工具先算 12 × 20 = 240 元并留存，再断开模型算 12 × 30 = 360 元。恢复模型后请她加 15 元运费。工具的算法、用户手改的单价、每次留存的报价要分开核对。她只能提议，用户采用后对第二份生效。重启后第一份仍为 240 元，第二份为 375 元。拒绝时第二份仍为 360 元。整节点保存会保护全部手改，不能将覆盖该节点作为修改算法的前提。

先检查[笔记编解码](../../apps/web/src/features/notes/noteBlockAdapter.ts#L68)与[保存差异](../../apps/web/src/features/notes/noteBlockDiff.ts#L36)。函数级复现中，未改过的 `surface` 经编辑器转换会生成改为 `paragraph` 的更新。尚未在浏览器证实落盘。若走笔记入口，先证明编辑相邻段落不会改变工具内容、类型和归属。画布路径也要验证重开、版本冲突和[人工节点保护](../../packages/notes/src/canvas-patch.ts#L94)。

[参数计算](../../packages/contracts/src/v055-surface.ts#L565)与[静态表格](../../packages/contracts/src/v055-surface.ts#L76)能力不同。先用已有参数和独立保存的成果验证。允许她提议修改规则，由人预览并采用，期间若又有手改需重新核对。用户若反复使用一份普通可编辑成果就能满足需求，保留这个更简单的做法。

## 主控如何组织执行

**一轮集中交付一个用户能验收的闭环。** 主控先推进 `A1-1`（锁定响应样本、原件版本、契约与原型）并并行发起 `P0-PoC`。通过[现有评审流程](../DEV_WORKFLOW.md#2-six-step-task-loop)后按双轨推进 `A1-2`：纯数据/后端事件/块保护与单测可在计划通过后先行，视觉/布局组件改动严格等待 Lev 签字批准 `A1-1` 原型。

| 负责人 | 唯一写入范围与交接（含硬 LOC 红线提示） |
| --- | --- |
| 主控 | 负责 `A1-1` 原型、`P0-PoC` 汇总和[Web 类型](../../apps/web/src/lib/v05Contracts.ts#L79)契约锁定。`A1-2` 集成[对话状态](../../apps/web/src/hooks/useThreadStream.ts#L31)、[对话流](../../apps/web/src/components/ConversationStream.tsx#L84)（**硬上限 `308/320` 行，仅余 12 行，新增逻辑须抽 helper**）、[工作区入口](../../apps/web/src/components/workbench/S2WorkbenchSection.tsx#L67)及结果直达原笔记接线。A2 待 `P0-PoC` 收口后单列评审 |
| 数据与笔记交接 Agent | [请求与兼容](../../apps/web/src/api/s2Api.ts#L66)和拟新增的 `apps/web/src/lib/s2ResumeOutcome.ts`（沿用[已有摘要](../../apps/web/src/lib/s2TimelineSummary.ts)且**严守 `92/100` 行上限，仅余 8 行**，约束见[门禁](../../apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L325)）；后端在[智能体笔记编辑入口](../../apps/daemon/src/s2/tool-backend.ts#L389)补发 `note.updated` 事件；前端独立修复[笔记编解码](../../apps/web/src/features/notes/noteBlockAdapter.ts#L68)防止保存相邻段落时把 `surface` 块降级为 `paragraph` |
| 交互与组件库 Agent | [时间线适配](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx)、[批改适配](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx)、[纯时间线](../../packages/ui/src/ai/ExecutionTimeline.tsx#L13)（**硬上限 `218/240` 行，仅余 22 行**）、[纯批改卡](../../packages/ui/src/ai/BatchConfirmCard.tsx#L170)、[对应展示类型](../../packages/ui/src/lib/types.ts#L83)，并同步其直接下游：[AgentTurnBody](../../packages/ui/src/ai/AgentTurnBody.tsx#L14)、[@silan/ui/ai 导出](../../packages/ui/src/ai.ts#L31)、[ui-kit 测试](../../packages/ui/tests/ui-kit.test.ts#L168)、[S2 流程台](../../apps/ui-docs/src/flows/S2AndPrivacyFlows.tsx#L271)与[工作区故事](../../apps/ui-docs/src/stories/workspaceStories.tsx#L130)。视觉实现等原型通过 |
| 场景测试 Agent | 独占[兼容与组件渲染测试](../../apps/web/tests/v055-s2-stream.test.ts#L277)、[回执与 LOC 门禁测试](../../apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L294)、[笔记块回归测试](../../apps/web/tests/v055-notes-craft.test.ts)、[恢复用例](../../tests/s2-v2-wave3.test.ts#L830)与[笔记事件用例](../../tests/v03-notes.test.ts#L192)。交叉验证拒绝后仍续跑、回滚后有答复、再次暂停、双端同时处理、`note.updated` 广播与 `surface` 块保留 |

主控在 `docs/design/prototypes/agentic-os-handoff.html` 制作 `A1-1` 原型。原型生成后执行 `node scripts/verify-prototype.mjs docs/design/prototypes/agentic-os-handoff.html` 及品牌检查，覆盖 1280、728、390 三种宽度与明暗两色，再提交独立评审和 Lev 试用。当前没有该原型。

`P0-PoC`、B、C 均为只读/沙箱验证，各交一份结果给主控汇总，不并行改主仓共享文件。每轮用写作者、店主、开发者的等价任务复核，分别看稿件、价目表、项目文件。独立 QA 从默认入口重走，涉及权限和数据的改动保留独立安全审查。Lev 决定排期、三档授权默认值（含充分授权边界）、不可逆契约和最终试用结论。

### Build vs. Adopt

| 遇到的问题 | 首选复用与停止条件 |
| --- | --- |
| 回执、刷新、交互 | 沿用 S2、现有请求和事件流、[TanStack Query、Base UI](../architecture/TECH_STACK.md#L69) 与 `@silan/ui`。只补结果映射与 `note.updated` 事件对齐。不要另建任务状态库、缓存或审批服务 |
| 记忆与工具 | 先沿[记忆研究](../research/memory-v2-personal-wiki-research.md)核对来源和检索。复用 NoteStore、Canvas、SurfaceSpec、[已有编辑器和批准的候选组件](../research/v055-craft-canvas-surface-oss-research.md)。Playbook 只在重复流程需要时使用。避免另写公式解析器 |
| 执行、恢复与远程设备 | 在 `P0-PoC`（A2 锁契约前）用同一任务、模型、预算和断线/重启故障对照 S2 与 `pi-durable` / `pi-env`。记录完成率、打断、重复副作用和接入维护成本。[移除候选后](authorization-journey.md#如何避免再次继承整套产品假设)仍能读成果、撤权、遗忘和切回原路径。否则停止。避免从整套上游产品分叉 |

### 复核命令

以下命令验证已有基础与 `@silan/ui` / `ui-docs` 下游一致性。新场景还要提交失败前后的证据。仓库根目录执行。

```sh
# A
node --test tests/authorization-journey.test.ts tests/s2-v2-wave3.test.ts tests/v03-notes.test.ts
(cd apps/web && node --import ./tests/register-tsx-hook.ts --test tests/wave-e4-stage2-s2-cli.test.ts tests/v055-s2-stream.test.ts)
# B
node --test tests/decision-continuity.test.ts tests/v055-s2-history-search.test.ts tests/v055-today-wiki-routes.test.ts
# C
node --test tests/quote-tool-journey.test.ts tests/v055-canvas-surface-backend.test.ts tests/v05-waveE3-playbook.test.ts
(cd apps/web && node --import ./tests/register-tsx-hook.ts --test tests/v055-notes-craft.test.ts tests/wave-e4-stage2-playbooks-v2.test.ts)
# 组件库与共同检查
npm --prefix packages/ui test
node --test tests/brand-boundary.test.ts tests/boundary.test.ts
npx tsc --noEmit
(cd packages/ui && npm run typecheck)
(cd apps/web && npm run typecheck)
(cd apps/ui-docs && npm run typecheck)
```

**每次交回一条可复核的记录**　基线提交和任务 → 默认入口、身份、权限与预算 → 人被迫介入的次数和原因 → 实际产物、手改与失败恢复 → 复现命令、通过和未测范围 → 建议继续、缩小或停止。主控把结论回填到对应卡片，改排期写路线图，交付证据写功能地图。无法指出改善了哪次真实接手的工作，先放入[候选清单](../architecture/ROADMAP.md#3-parking-lot-out-of-scope-until-triggered)。
