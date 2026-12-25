# 下一阶段，交给 Silan 的事，我随时能接回来

[产品方向](../PRODUCT_DIRECTION.md) · [路线图与排期](../architecture/ROADMAP.md#direction-review) · [功能交付记录](../architecture/FEATURE_MAP.md)

**战役一的验收样例**　看清两份稿子改到了哪里，亲手纠正核对说明，把同一份说明交回给她。当前证据见[交接断点](../product/NOW.md#31-交接回执笔记保真与续跑断点)。本页给出复现与拟议验收条件，实施与视觉审批分别记录。

> **2026-12-25 `ef6eecf` 里程碑终章同步（设计 5/5 + 后端 4/4 `BE-W3 @ 2185432` + Web 核心前端 100% `FE-W1..W3b @ ef6eecf` 全绿合入）**：在旧前端退役（保留 6 个独立 Logo）后，主干已 100% 合入 G1 浏览器安全 `@silan/contracts`（`122` 事件）、七层[设计系统](../design/DESIGN_SYSTEM.md) Gate v2（`assets = 6 / tokens = 232 / components = 50`）、5/5 全阶段设计与 `FE-W1a/b/c/d`（`packages/ui` `65/65`、`apps/ui-docs` Studio `0 chunk warnings`）、**`FE-W2` + `FE-W3a` + `FE-W3b @ ef6eecf`（R2 独立对抗终审 `APPROVE` 0/0/0）**（`apps/web` **`80/80` PASS**〔`46+24+2+4+4`〕+ `test:e2e:g2` PASS，隔离构建输出 `.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、非画布首屏 `0 KB`、`manifest.webmanifest`、`0 chunk warnings`，零改动 `apps/web/dist/`）以及全量双签后端 **`G1 + BE-W1 + BE-W2 @ c05bd4b + BE-W3 @ 2185432`**（CI `#51795043456` 绿，根目录 `532/532` + 三套评测基准 PASS `NFR=0`，Ring-0/1 零行改动，合并 worktree 已清零），下一步待单次真云模型冒烟与 Lev 正式切流决策及可选 `v0.6` Electron `<= 300 LOC` 桌面薄壳 `FE-W3c`（统筹路线见[演进实施计划](silan-evolution-plan.md)）；单次真云模型冒烟、macOS Retina/120Hz、B3 双真机跨网、真实邮件/付款通道、Android M5 配对、14 天日用与 Lev 切流前，既有线上 staging `fd0f6d0`（`:4731`、`apps/web/dist/`、`/home/ubuntu/.silan-data`）原样保留，下文旧 Web/UI 链接指向 `fd0f6d0` 历史快照，仅保留产品语义、审批决策、后端契约与验收门槛，不得将旧 Web 测试或原命令视为有效绿灯。

[W3-FE 的开发顺序](../architecture/ROADMAP.md#direction-review)从这次交接开始。后续的自主执行、长期理解和个性化工具都要沿用同一份工作，分别验证离开后能否继续、下次能否正确理解、再次使用时能否保留手改。

## 先试一次交接

1. **我交代。** 在新个人空间准备两份挂载稿件和一篇「冬季刊核对说明」。请她统一格式，把改动和打样日期写进说明。记下开始时的权限和三个原件。
2. **我接手。** 稿件改完时，即使后续核对失败，我也能分清改了什么、还缺什么。原型里直接打开原笔记，把她写的「周五打样」改为「周一打样」并保存。
3. **我再交回去。** 只说「按最新的日期继续核对」。她能指出周一来自我的修正，保留那一段，在同一篇笔记补充下一步。如果她仍拿着旧版本，就先重读，不能把日期改回周五。
4. **我检查。** 核对两份文件内容、笔记标识、前后版本和实际答复。若要手动搬运文本、重复交代日期、重做已提交动作，或重新生成另一份笔记，记录最先卡住的地方。

**两种证据分开看。** [挂载文件](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/workbench/FilePreviewStage.tsx#L28)在工作区只读预览，双文件批改检验落盘、确认和撤回。在外部编辑器里手改一份文件可测试撤回冲突。人能否在 Silan 内直接修改并交回，要走[动态笔记编辑器](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/DynamicNoteEditor.tsx#L178)。本轮不新建文件编辑器，也不放宽人工段落保护。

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

原计划与测试见 `aff0815`，原计划第二轮复核见 `a8b3557`。后续补充笔记交接与执行实验。历史审批不覆盖新增范围。

- **A1（数据/事件修复已落地，历史基线作回归对照）**　`930c732` 历史基线（[交接脚本](../research/handoff.mjs)、[验收基线](../architecture/ROADMAP.md#a1-验收基线)）复现的回执误报、`surface` 降级、并发误删与 `note.updated` 缺失已由工作区数据与事件层修复（[a1-receipts.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)、[a1-note-integrity.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)、[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）；浏览器直达原件、真实模型主动重读与独立交付复核待补。
- **A2（个人单批恢复已过隔离验收）**　个人空间本人主智能体单 `batch_coedit` 暂停点的只读找回（`includeRecovery=1`）、一次确认提交与原地更新完整正文已过隔离 daemon 与真实浏览器验收（模拟模型，[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)、[Web a2-turn-recovery.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts)）；不含 `mcp_effect`/Bot/共享空间与跨标签未发起方正文实时推送。
- **A3-1 / A3-2（隔离验收与独立复核已过，生产默认未改）**　`A3-1`（`explicit_default_b` 对话内确认/`until_revoked`/`finite` 优先、C1–C3，见[授权页](authorization-journey.md)）与 `A3-2a/2b/2c`（`enableDetachedRuns=true` 主动停/离页继续、审批后 `/resume` 脱离、双进程 `SIGKILL` 对账 `interrupted` 不自动继续、本地受限 `bwrap`/回环 MCP，见下文）已在临时测试配置下通过隔离实测与旧卡/撤权/切空间独立复核（完整证据与未测边界以[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)为准）；生产默认维持关闭且零存量迁移，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]`。B、C 暂只补证据；三次完整产品验收均未完成。

### A1　看清结果，接手改，再交回（`A1-1` 取证与原型 → `A1-2` 最小交接闭环）

核对两类组件、三处入口。时间线和对话下方的批改卡之外，[工作台](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/workbench/S2WorkbenchSection.tsx#L66)也显示批改卡。用同一暂停点验证从任一处决定后，其他入口及时失效且能看到后续结果。保留拒绝、过期、回滚和旧服务行为。原型不改变生产默认续跑、授权、内核或任务生命周期。

**回执分两行判断。** 第一行说已经发生的动作，第二行说剩余的任务。两行可以同时成立。核对[动作结果](../../apps/daemon/src/s2/resume-runner.ts#L137)、[是否续跑](../../apps/daemon/src/s2/resume-runner.ts#L210)和[后续响应](../../apps/daemon/src/s2/resume-runner.ts#L320)。

| 先核对什么 | 人应该看到什么 |
| --- | --- |
| 改稿、[普通确认](../../packages/cognition/src/s2-coedit-recovery.ts#L147)、[外部工具派发](../../apps/daemon/src/s2/resume-runner.ts#L201) | 分别呈现改动已应用、已确认、已派发。后两者不能推断文件已改或任务完成 |
| 拒绝、回滚、补偿未完成 | 保留拒绝或失败事实。即便调用方同时请求继续且收到答复，也不覆盖这行。部分恢复须提示核对文件 |
| 后续结果缺失、旧服务降级、失败或预算耗尽 | 显示已知改动与撤回入口，说明未续跑、后续未知或未完成。没有结果时禁止自动重做 |
| 续跑成功标记和新暂停点同时出现 | 优先呈现新决定，旧操作停用，首批仍可查。不能用成功标记推断任务完成 |
| 无新暂停点 | 展示实际答复。零剩余步数、空答复或缺产物都不能单凭成功标记结案。对照两份文件、核对说明和第一行动作结果验收 |
| 双端同时答复、权限或数据失效 | 区分[已处理或已彻底遗忘](../../apps/daemon/src/s2/resume-runner.ts#L51)与[唤醒被拒](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2Api.ts#L100)。前者分别按 409 刷新已有结果、410 停止并清理失效展示。不要把所有冲突归作重复答复 |

**A1-2 范围**　[时间线](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L99)与[批改卡](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L27)共享结果判断。附言未传达时不能表示已采纳。核对[直写](../../apps/daemon/src/s2/tool-backend.ts#L389)和[批次](../../apps/daemon/src/s2/saga-backend.ts#L426)两条路径的 `note.updated` 与原件跳转。编辑相邻日期后重读 `surface` 的 ID、类型、参数、公式和归属。另一端同时加段落时检查[冲突重放](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L75)，发现删除无关段落即停止，以免覆盖并发工作。

**A2 只读恢复契约已落地并过隔离验收（限个人单 `batch_coedit`）。** [快照标记](../../apps/daemon/src/s2/turn-persistence.ts#L406)属内部暂停状态，[批次清单](../../packages/contracts/src/v05-s2.ts#L288)不直接暴露；现由只读 `GET /api/spaces/:id/turns?includeRecovery=1` 经 [turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60) 校验归属与完整性并由正式 `/resume` 复验。独立批次、已消费/过期、共享/归档、Bot 与 `mcp_effect` 均排除。

**A1 之后按以下次序推进（现状同步）**，授权细节见[分步计划](authorization-journey.md#执行顺序)，生产默认保持不变：

1. **回来能接上（A2 已过隔离验收）。** 隔离 daemon 与真实浏览器（模拟模型）已验通重进找回有效暂停点、一次确认提交并原地更新完整正文、旧按钮失效；结果未知禁重放。
2. **范围内少打断（A3-1 隔离验收与独立复核已过，默认未切）。** 保留未授权对照、单次不晋级、对话内显式 `until_revoked`/`finite` 托付与 C3 自然语言撤权及旧卡同步（模拟模型与 4 篇合成稿，详见[明确托付验收](authorization-journey.md#2-明确托付后验证范围与退出)与[当前可用](../product/NOW.md)）；默认维持 `legacy_trust_cell`。
3. **离开能继续，叫停能停住（A3-2 隔离验收与独立复核已过，默认未切）。** 已验普通后台离页/UI 停止、审批后 `202` 离页重进、运行中目录撤权、短期凭证到期重验、本地受限工具、双进程 `SIGKILL` 对账（`interrupted` 不自动继续）及刷新/切空间丢终态通知时序修复（未重跑整套浏览器；详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)）；默认维持 `enableDetachedRuns=false`。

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

先检查[笔记编解码](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L68)与[保存差异](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L36)。函数级复现中，未改过的 `surface` 经编辑器转换会生成改为 `paragraph` 的更新。尚未在浏览器证实落盘。若走笔记入口，先证明编辑相邻段落不会改变工具内容、类型和归属。画布路径也要验证重开、版本冲突和[人工节点保护](../../packages/notes/src/canvas-patch.ts#L94)。

[参数计算](../../packages/contracts/src/v055-surface.ts#L565)与[静态表格](../../packages/contracts/src/v055-surface.ts#L76)能力不同。先用已有参数和独立保存的成果验证。允许她提议修改规则，由人预览并采用，期间若又有手改需重新核对。用户若反复使用一份普通可编辑成果就能满足需求，保留这个更简单的做法。

## 主控如何组织执行

**集成责任**　主控核对[Web 类型](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05Contracts.ts#L79)、[对话状态](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L31)、[对话流](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/ConversationStream.tsx#L84)与工作台入口，负责端到端交付。开工时按改动分配唯一写入人。遵守[局部门禁](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L325)，按领域组织逻辑。

| 核对面 | 受影响的文件与行为 |
| --- | --- |
| 数据与笔记 | [请求与兼容](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2Api.ts#L66)、[已有摘要](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2TimelineSummary.ts)、笔记更新事件、缓存和[编解码](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L68) |
| 交互与组件库 | [时间线适配](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx)、[批改适配](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx)、[纯时间线](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/ai/ExecutionTimeline.tsx#L13)、[纯批改卡](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/ai/BatchConfirmCard.tsx#L170)、[对应展示类型](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/lib/types.ts#L83)，并同步其直接下游：[AgentTurnBody](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/ai/AgentTurnBody.tsx#L14)、[@silan/ui/ai 导出](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/ai.ts#L31)、[ui-kit 测试](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/tests/ui-kit.test.ts#L168)、[S2 流程台](https://github.com/K1ym/silan/blob/fd0f6d0/apps/ui-docs/src/flows/S2AndPrivacyFlows.tsx#L271)与[工作区故事](https://github.com/K1ym/silan/blob/fd0f6d0/apps/ui-docs/src/stories/workspaceStories.tsx#L130)。视觉实现等原型通过 |
| 场景测试 | [兼容与组件渲染测试](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/v055-s2-stream.test.ts#L277)、[回执与 LOC 门禁测试](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L294)、[笔记块回归测试](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/v055-notes-craft.test.ts)、[恢复用例](../../tests/s2-v2-wave3.test.ts#L830)与[笔记事件用例](../../tests/v03-notes.test.ts#L192)。交叉验证拒绝后仍续跑、回滚后有答复、再次暂停、双端同时处理、`note.updated` 广播与 `surface` 块保留 |

每轮用写作者、店主、开发者的等价任务复核，分别看稿件、价目表、项目文件。独立 QA 从默认入口重走，涉及权限和数据的改动保留独立安全审查。

### 2026-12-22 · A1 到 A2 数据与交接契约（A1 数据/事件层已落地 · A2 个人单批恢复已过隔离验收）

基线 `930c732` 加当前工作区。以下 A1 数据/事件修复与 A2 个人单批恢复均已落地并通过隔离测试（保留默认 `continueRun: false`、人工保护、旧服兼容与冻结内核，浏览器直达原件入口与独立交付复核待补）：

| 唯一写入范围 | 已落地行为与验证证据（均用模拟模型与临时隔离目录） |
| --- | --- |
| Web 回执 · `s2Api.ts`、`v05Contracts.ts`、`s2ResumeOutcome.ts`、`useS2Decision.ts`、两处 `ui/ai/S2*.tsx` 与 [a1-receipts.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)（7/7） | 动作与后续两行分离，新暂停优先，拒绝/失败/未知单列且不伪称采纳附言；三入口共享 Query 单飞状态，409 刷新、410 清失效，旧服兼容不盲重试。 |
| Web 笔记 · `features/notes/`（`noteBlockAdapter`、`noteBlockDiff`、`noteConflictReplay`、`noteSurfaceGuard`、`noteEditorActions`）与 [a1-note-integrity.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)（6/6） | 三方冲突规划仅重放不冲突本地变更，远端新增与 `surface` 块保真；同块冲突或基线不全即停保双方。 |
| daemon 笔记 · `s2/{note-events,tool-backend,saga-backend}.ts` 与 [a1-note-events.test.ts](../../tests/a1-note-events.test.ts)（4/4） | 直写、批写与实际恢复后发出真实单调版本 `note.updated`；失败/未恢复静默；独立笔记不随稿件批次撤回。 |
| A2 恢复 · `routes/conversations.ts`、`s2/turn-recovery.ts`、`useThreadStream.ts`、`useS2Decision.ts` 与 [a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)（4/4）+ [Web a2-turn-recovery.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts)（5/5） | 隔离 daemon + 真实浏览器验通本人活跃个人空间主智能体单 `batch_coedit` 暂停点的只读找回、一次确认提交与原地更新完整正文（切视图与侧栏重进一致、旧按钮失效、重进 `recovery: null`）；排除 `mcp_effect`、Bot、共享/归档空间与跨标签未发起方正文实时推送。 |

- **A2 只读约束（保持不变）**：[conversations.ts#L122](../../apps/daemon/src/routes/conversations.ts#L122) 仅在 `conversationId` 明确且 `includeRecovery=1` 时调用 [turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60) 核验 `suspended` + `staged` + `hasResumeSnapshot` + `manifestDigestSha256` + 授权/预算一致性，不跑模型、不消费唤醒、不靠客户端缓存补齐；权限失效、已消费、`OutcomeUnknown`、非本人或旧服均省略恢复对象，由正式 `/resume` 复验。

<a id="2026-12-23--a3-2-后台执行与恢复实施计划a3-2a2b2c-隔离后端与-web-单元已落地--生产默认未改--web-联调与交付复核待追补"></a>
### 2026-12-23 · A3-2 后台执行与恢复实施计划（`A3-2a/2b/2c` 隔离验收与独立复核已过 · 生产默认未改）

基于 `930c732` 加当前工作区、[运行中任务实测补遗](../research/execution-recovery.md#a3-运行中任务现状实测补遗--2026-12-23)与独立复核/实测。**总约束（生产默认未改）**：生产默认维持 `authorizationMode="legacy_trust_cell"`（[index.ts#L205](../../apps/daemon/src/index.ts#L205)）与 `enableDetachedRuns=false`（[index.ts#L196](../../apps/daemon/src/index.ts#L196)）；禁止对真实存量库执行迁移；不建新表、不造通用任务系统、不增新视觉/DOM、不改冻结 Ring-0/1、不扩大主机/网络/外部权限。**产品口径**：正常聊天交代工作，缺授权时对话内出简短卡片（非设置页流程），确认后同一任务继续；持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期 `finite` 优先，单次不晋级，绝不因缺字段/旧记录/含糊输出升永久且严禁永久执行凭证）；**停止本次、撤权、撤回、遗忘四分独立，离页不是停止，崩溃对账只落 `interrupted` 不自动继续，任何未知结果禁止自动重放**；端到端托付与撤权验收前 [F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]` 部分交付。

#### 1. `A3-2a` 现状台账（已实装含真实 `SIGKILL` 验收，默认关闭）

- **已实现并实测通过（仅 `enableDetachedRuns=true` + 临时数据 + 模拟模型生效）**：
  - `A3-2a-0`：显式 `POST /api/spaces/:id/s2/runs/:runId/stop`（[s2-runs.ts#L219-L474](../../apps/daemon/src/routes/s2-runs.ts#L219-L474)）、`ActiveS2RunAbort.abortReason`、`aborted` 防覆写、Web [s2RunApi.ts#L282](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2RunApi.ts#L282) 与 [useThreadStream.ts#L59](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L59) `detachStreamView`/`stopRun` 拆分（[a3-stop-run.test.ts](../../tests/a3-stop-run.test.ts)、[a3-detach-stop.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-detach-stop.test.ts)）。
  - `A3-2a-1`：普通个人空间主智能体 S2 回合受理防重（[attempts.ts#L541-L585](../../apps/daemon/src/stores/attempts.ts#L541-L585)、[detached-runs.ts#L73-L136](../../apps/daemon/src/runtime/detached-runs.ts#L73-L136)，关闭默认零 `ALTER TABLE`/零访问新列、传新字段返 `501`）；断 SSE 后台续跑、共享 `turnRedactor` 归后台 `.finally()` 清空、真正 committed 后才写唯一 `chat_turns`（停止/失败/中断零假对话）；只读实况 `GET /api/spaces/:id/s2/runs/:runId`（[s2-runs.ts#L148-L218](../../apps/daemon/src/routes/s2-runs.ts#L148-L218)）与 `GET /api/spaces/:id/turns?includeRunStatus=1` 顶层 `runs[]`（[conversations.ts#L125](../../apps/daemon/src/routes/conversations.ts#L125) → [run-status.ts#L131](../../apps/daemon/src/s2/run-status.ts#L131)）；费用真实派发前标 `cost_state='unsettled'` 与 `unavailable` 永久锁存（不改旧 `taskId` 预算语义）；`daemon.close()` 排水与启动孤儿对账（[detached-runs.ts#L192](../../apps/daemon/src/runtime/detached-runs.ts#L192)）；单测见 [a3-detached-attempts-store.test.ts](../../tests/a3-detached-attempts-store.test.ts)、[a3-spend.test.ts](../../tests/a3-spend.test.ts)、[a3-detached-runs.test.ts](../../tests/a3-detached-runs.test.ts)。
  - **真实双 OS 进程 `SIGKILL` 实测通过（模拟模型）**：隔离临时目录 Step 1 `note_patch_blocks` 落盘 `rev 1→2`（`$0.016` `reported`）、Step 2 在途收 `text_delta` 时 `SIGKILL` 子进程，同数据重启自动收敛为 **`interrupted(daemon_restart)`（绝不自动继续）**、`replayForbidden:true`、`knownCostUsd:0.016`、`costState:"unsettled"`、`turns:[]`（零假对话）、`rev 2` 完整保留、同 `clientRequestId` 重试零重放（`stream:false` `200 deduplicated:true`、`stream:true` 仅 `meta+error` 无 `done`、异参 `409`）、`/stop` 幂等 `200(interrupted)`、0 幽灵任务。
- **仍未测项**：① `files_patch_batch` 多文件写盘中段双 OS 进程 `SIGKILL`；② `bwrap` 运行中直接对 daemon 发 `SIGKILL` 的宿主机孤儿核对；③ 真实外网、云端模型与计费、外部 CLI、`ManagedBrowserPort`/`WebClipperPort` 运行与生产默认切换。

<a id="2-a3-2b-隔离实现状态后端-e2e-与-web-单元已落地web-最终联调与独立交付复核待追补"></a>
#### 2. `A3-2b` 隔离实现状态（隔离验收与独立复核已过 · 生产默认未改）

沿用现有 `executor_attempts`、`run-status.ts`、`s2-runs.ts`、`detached-runs.ts`、`s2RunApi.ts`、`useS2Decision.ts`、`s2ResumeOutcome.ts`、`WsHub` 与 `workspace-grants.ts`，**零新表、零新视觉、默认开关维持关闭**：

1. **后端能力发现与 `/resume` 两段离页解耦（已落地并过隔离 daemon E2E，[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts) 4/4；联跑 `a3-detached-runs` / `a3-workspace-grants` 17/17）**：
   - [WorkspaceHealthSummarySchema](../../packages/contracts/src/v04-workspace-bootstrap.ts#L25) + [GET /api/workspace/bootstrap](../../apps/daemon/src/routes/workspace-bootstrap.ts#L313-L322) 仅在 `enableDetachedRuns === true` 时输出 `health.detachedRunsEnabled: true`（不暴露给未鉴权 `/health`，旧服缺省 `false`）。
   - [ResumeS2FiberBodySchema](../../apps/daemon/src/routes/s2.ts#L38-L55) 支持可选 `detachOnDisconnect?: boolean`（缺省 `false`），Phase 1 前验全量闸门（关闭 `501`、非个人空间/非本人/归属不匹配 `403`、缺 `continueRun: true`/Bot/`grantRevokeProposal` 或 `grantDecision.mode === "revoke"` 返 `400 UnsupportedDetachedOption`——**C3 撤权不支持脱离，保持同步只读零工具**）。
   - Phase 1 同步校验落盘；仅 Phase 2 真正启动时 `stream: false` 返 `202` `{ ...resumeOutcome, continuationDetached: true, continuationRunId, continuationAttemptId, continuationStatus: "running", ... }`（拒绝/回滚/`OutcomeUnknown`/预检失败返 `200`）；`stream: true` 先推 `action_settled` 再流式推续跑，断 SSE 仅 `detachObserver()` 不中止后台。
2. **运行中目录撤权、短期到期重验与多 attempt 聚合（已落地并通过上述 daemon E2E）**：
   - Phase 2 复用 [attempts.ts#L599](../../apps/daemon/src/stores/attempts.ts#L599)（`createFailoverAttempt`）+ `activeS2RunAborts`（登记 `activeGrantIds`/`activeMountRoots`）+ `turnRedactor.clear()` 归后台 `.finally()`；运行中目录撤权与 `finite` 到期重验仅中止目标目录并落 `aborted(authority_revoked)`，保已提交批与同空间他目录。
   - [run-status.ts#L131](../../apps/daemon/src/s2/run-status.ts#L131) 按 `runId` 聚合全部 attempt 效应与单调 `costState`（`unsettled > estimated > reported > none`），并将内核 `Dispatched` 与 `OutcomeUnknown` 一并计入 `unknownEffectIds` + `replayForbidden: true`。
3. **Web 非视觉双门控、只读同步与时间线收口（隔离验收与独立复核已过，[a3-detach-stop.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-detach-stop.test.ts) + [a3-once-confirm.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-once-confirm.test.ts)）**：
   - 前端镜像 [workspaceTypes.ts#L23](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/workspaceTypes.ts#L23) 增 `detachedRunsEnabled?: boolean`；仅当客户端非视觉开关与 `health.detachedRunsEnabled === true` 双门控成立且限本人活跃个人空间主智能体普通回合时，[daemonTurnDispatch.ts#L229](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/daemonTurnDispatch.ts#L229) 与 [s2Api.ts#L76](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2Api.ts#L76) 才传 `detachOnDisconnect: true`（C3 撤权不传；旧服 `400` 最多仅剥离 `detachOnDisconnect`，严禁剥离 `grantDecision`）。
   - 已修复首次渲染 `abort`、C2/C3 确认前重进可见、已提交卡重显与撤回角标状态；首帧 `meta` 即记 `conversationId`/`runId`，离页与 `deduplicated_running` 不回草稿；[s2RunApi.ts#L282](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2RunApi.ts#L282)、[#L475](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2RunApi.ts#L475) 兼容 `"interrupted"` 并在 `stopRun`/WS/重进/窗口聚焦时只读刷新 `runs[]` 与 `useS2Decision`（[useS2Decision.ts#L182](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useS2Decision.ts#L182) + [s2ResumeOutcome.ts#L677](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2ResumeOutcome.ts#L677) 表达 `running_detached` 并同步撤权旧卡状态，零伪成功、零空 `turns[]`）；[detachedRunSync.ts#L640-L658](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/detachedRunSync.ts#L640-L658) 补修刷新/切空间期间丢终态通知（可控时序旧红新绿，未重跑整套浏览器）。

#### 3. `A3-2c` 本地受限终端与联网边界（实测基线、已收口真值与硬限制）

**仅限本地受限工具**，绝不开放宿主机 Shell、绝不放宽只读挂载、绝不新增联网/外部写权限：

| 受限路径（已核实 + 本地无害实测） | 已验证基线与当前工作区已收口真值（零外网、本地回环桩） | 硬范围限制与仍未测项（只能收窄，绝不扩权） |
| --- | --- | --- |
| **终端沙箱** · [S2_TOOL_NAMES](../../packages/contracts/src/v05-s2.ts#L47-L59) 无宿主 Shell，仅 [sandbox_compute](../../apps/daemon/src/s2/tool-backend.ts#L346) 与 [verify_recipe](../../apps/daemon/src/s2/tool-backend.ts#L493) 强制 `requireHardIsolation: true` 走 [runSandboxedScriptAsync](../../packages/sandbox/src/index.ts#L332-L429) 与只读 `--ro-bind`（[bwrap-args.ts#L181](../../packages/sandbox/src/bwrap-args.ts#L181)、[#L193](../../packages/sandbox/src/bwrap-args.ts#L193)） | **已实测**：宿主 `/usr/bin/bwrap --unshare-all` `rc=0`；`sandbox_compute`（ESM 只读挂载，不接 CJS `require`）与 `verify_recipe` 跑通；运行中 `/stop` 45 ms 收敛 `stopped`。<br>**已收口真值**（[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts) `A3-2c`）：[tool-backend.ts#L399-L400](../../apps/daemon/src/s2/tool-backend.ts#L399-L400)、[#L519-L520](../../apps/daemon/src/s2/tool-backend.ts#L519-L520) 在中止时抛 `S2Aborted: SandboxAborted`，[run-status.ts#L105-L128](../../apps/daemon/src/s2/run-status.ts#L105-L128) 将中止工具归一化为 `"error"`（不再记 `"ok"`） | **未测**：缺 `bwrap` `HardSandboxUnavailable` 与沙箱运行中 `SIGKILL` daemon 后宿主进程表孤儿核对。缺沙箱或进程树回收未过线时后台禁用且绝不降级裸宿主；重启绝不宣称重连终端 |
| **联网与外部写** · S2 无内置 HTTP/搜索/浏览器工具（`ManagedBrowserPort`/`WebClipperPort` 未接入 S2）；MCP 经 [ssrf-dispatcher](../../packages/ports/src/mcp/transport-builder.ts#L112) + [classifyMcpToolCall](../../packages/ports/src/mcp/policy-mapper.ts#L24-L40) + [mcp-plugin.ts#L148-L215](../../apps/daemon/src/s2/mcp-plugin.ts#L148-L215) Ring-0 2PC；污点仍硬编码 `L_public`（[s2-middleware.ts#L160](../../packages/cognition/src/s2-middleware.ts#L160)） | **已实测**：无 `localAllowlist` 拒 `403 SsrfBlocked`；加白名单后只读 MCP 直跑、写工具 2PC 暂停/拒绝零外发；批准派发中段断连内核落 `OutcomeUnknown`、`GET /runs/:runId` 披露 `unknownEffectIds` + `replayForbidden:true`、重调 `/resume` 返 `409` 零重放。<br>**已收口真值**（[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts) `A3-2c`）：[resume-runner.ts#L334-L377](../../apps/daemon/src/s2/resume-runner.ts#L334-L377) 透出 `effectState`（核对 `disp.state` 与 Ring-0），`OutcomeUnknown`/`Dispatched` 必附 `replayForbidden:true` 并设 `haltContinuationReason` 停续跑（绝不返 `202`） | **保留边界与未测**：`GET /turns?includeRecovery=1`（[turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60)）按设计仅覆盖 `batch_coedit`（`mcp_effect` 返 `recovery:undefined`）；三态污点接通前外部写/发信/付款一律对话内确认，无外部凭据确认的派发禁自动重放；未测真实外网与真实外部服务 |

<a id="4-隔离验收汇总关闭回退与待追补门禁"></a>
#### 4. 隔离验收收敛、关闭回退与边界

- **隔离验收与独立复核（详据以[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)为准）**：`A3-1`（`explicit_default_b`）与 `A3-2a/2b/2c`（`enableDetachedRuns=true`）在临时测试配置、模拟模型与 4 篇合成稿及本地受限工具下已过后端/Web 隔离测试、Chromium 真实浏览器连续链与末轮增量实测（C1 撤回恢复四稿且徽标与持续托付一致、C3 同浏览器双页清过期操作），旧卡、撤权、切空间独立复核均已通过；浏览器后补修的刷新/切空间丢终态通知已过可控时序旧红新绿、Web 定向 14/14、typecheck 与 [boundary.test.ts](../../tests/boundary.test.ts) 6/6，未再重跑整套浏览器。
- **关闭与回退**：生产默认维持 `enableDetachedRuns=false`、`authorizationMode="legacy_trust_cell"`、Web 后台选项默认关闭（零存量库迁移、旧服 `400/404/405/501` 兼容退回同步流，不剥离 `grantDecision`）。任意时刻关闭开关即完整回退。
- **边界与未测项**：`A3-1`/`A3-2` 共享文件均 `< 1,000` 行并过 `boundary.test.ts` 与 `tsc`。不承诺崩溃自动续跑、真实云模型、通用外网/宿主终端与两台真机；`files_patch_batch`/沙箱运行中 `SIGKILL`、缺 `bwrap` 降级、浏览器 `finite` 到期与硬边界、真实验用、生产库迁移、默认开关切换及 [F-01.07](../architecture/FEATURE_MAP.md#L42) 状态变更均未验收或须另行审批。

### Build vs. Adopt

| 遇到的问题 | 首选复用与停止条件 |
| --- | --- |
| 回执、刷新、交互 | 沿用后端 S2、现有请求与 `note.updated` 事件流；旧前端 [TanStack Query、Base UI](../architecture/TECH_STACK.md#L69) 与 `@silan/ui` 已随 `fd0f6d0` 退役，新前端按[设计系统](../design/DESIGN_SYSTEM.md)分层（前后端只共享事实、应用层适配、通用 UI 不管 IO）另行选型。不要另建任务状态库、缓存或审批服务 |
| 记忆与工具 | 先沿[记忆研究](../research/memory-v2-personal-wiki-research.md)核对来源和检索。复用 NoteStore、Canvas、SurfaceSpec、[已有编辑器和批准的候选组件](../research/v055-craft-canvas-surface-oss-research.md)。Playbook 只在重复流程需要时使用。复用[现有公式解析器](../../packages/contracts/src/v055-surface-formula.ts)，`jsep` 仅为历史候选 |
| 执行、恢复与远程设备 | 沿[本地实验](../research/execution-recovery.md)补真实设备与成本证据，用同一任务、模型、预算和断线/重启故障对照 S2 与 `pi-durable` / `pi-env`。记录完成率、打断、重复副作用和接入维护成本。[移除候选后](authorization-journey.md#如何避免再次继承整套产品假设)仍能读成果、撤权、遗忘和切回原路径。否则停止。避免从整套上游产品分叉 |

### 复核命令

以下命令仅覆盖当前工作树独立保留的后端与架构边界核对（仓库根目录执行）；原 `docs/design/prototypes/*.html`、`packages/ui`、`apps/web` 与 `apps/ui-docs` 相关旧前端检查命令已随旧前端退役，**不得冒绿**。

```sh
# A（后端与基线脚本；原 HTML 原型与 apps/web 套件已退役）
node --test tests/authorization-journey.test.ts tests/s2-v2-wave3.test.ts tests/v03-notes.test.ts tests/a1-note-events.test.ts tests/a2-turn-recovery.test.ts
# B（后端）
node --test tests/decision-continuity.test.ts tests/v055-s2-history-search.test.ts tests/v055-today-wiki-routes.test.ts
# C（后端）
node --test tests/quote-tool-journey.test.ts tests/v055-canvas-surface-backend.test.ts tests/v05-waveE3-playbook.test.ts
# 后端类型与边界检查
node --test tests/boundary.test.ts
npx tsc --noEmit
```

**每次交回一条可复核的记录**　基线提交和任务 → 默认入口、身份、权限与预算 → 人被迫介入的次数和原因 → 实际产物、手改与失败恢复 → 复现命令、通过和未测范围 → 建议继续、缩小或停止。主控把断点回填到[当前可用](../product/NOW.md)，改排期写路线图，交付证据写功能地图。无法指出改善了哪次真实接手的工作，先放入[候选清单](../architecture/ROADMAP.md#3-parking-lot-out-of-scope-until-triggered)。
