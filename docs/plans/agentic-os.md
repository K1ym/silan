# 下一阶段，交给 Silan 的事，我随时能接回来

[产品方向](../PRODUCT_DIRECTION.md) · [路线图与排期](../architecture/ROADMAP.md#direction-review) · [功能交付记录](../architecture/FEATURE_MAP.md)

**给 Lev 的建议**　用一期刊物验收下一阶段。第一轮只做两份稿子的交接。记忆和工具可以并行取证，按下面的顺序决定投入。W3-FE 仍是已排期的阶段，这里提出首个原型和验证顺序，尚未批准改期、改授权或迁移执行器。

## 你来试三次

| 你怎么试 | 需要亲眼看到什么 | 失败时先查哪里 |
| --- | --- | --- |
| **1　交出去**　「把这两篇稿子的格式统一，核对一遍，列出改动。」离开页面，回来手改一段 | 同一处能打开两篇稿子、看核对结果、接手或撤回。已允许范围内不反复询问。撤回保留手改 | 先分清改稿和交付，再看哪里被打断，最后测试离开后能否继续 |
| **2　接得上**　换个对话说「接着弄冬季刊」。下一期再问选什么纸 | 她记得哑光纸防反光、这期例外、下期恢复，能指出来源，知道给印厂的信仍是草稿。你纠正一次，下一次生效 | 分别查事实有没有留下、能否按权限找到、模型实际拿到了什么、她据此做了什么 |
| **3　再用一次**　「按我上次的算法做个报价工具。」下次亲自报价，再请她加运费 | 不用找旧聊天，关掉模型也能用。两份报价都还在，新规则不改写历史，手改的单价保留 | 先查保存和重开，再查谁可以改哪一部分。只有静态表格或每次都要重新生成，仍未通过 |

**为什么先做第一项**　假如文件改了，后续核对却失败，界面仍说已继续，第二天她就可能接着错误的进度做事。先让系统说清发生了什么，人和智能体才有共同依据。审批次数只是衡量其中一段摩擦的指标。

**花钱单独看**　报价、比较和准备订单可以在约定范围内推进。付款、开订阅或提高费用上限前，让本人看到对象、金额、周期并决定。测试用模拟收款方，拒绝后零扣款。已批准的运行预算仍是上限，耗尽要停。此处是验收目标，现有权限策略保持不变。

## 今天能派什么

**派工计划已通过二轮独立复核（APPROVE，零阻断）。** 2026-12-22，实测基线 `3a78a18`，计划与测试见 `aff0815`。复核覆盖文件分工、原型预检要求、A1 与 A2 的职责划分、回执反例和 C 的取证范围。

**现在可派 A1 的失败复现、回执对照和可交互原型。** B、C 仅补充只读证据。原型仍待制作和审批，三项均未通过完整用户验收。

**给下一位主控的开工指令，可直接复制**

> 读 docs/PRODUCT_DIRECTION.md 和 docs/plans/agentic-os.md。先做 A1。用同一次真实暂停，对照两处回执与磁盘内容，交付可重跑的失败用例和交互原型。B、C 只补现有测试没有回答的问题。按卡片交回证据和未测范围。本轮不改生产代码、权限默认值或排期。

| 卡片 | 已复核的事实 | 下一步的边界 |
| --- | --- | --- |
| A1 · 结果与接手 | 新目录连续六批，单文件暂停 5 次，双文件 6 次。[测试](../../tests/authorization-journey.test.ts)覆盖文件和撤回。时间线把未续跑、续跑失败、再次暂停都显示为已继续 | 先统一两处回执。批次暂停数、浏览器点击数、整项工作是否交付分别记录 |
| B · 一次例外 | [换对话实测](../../tests/decision-continuity.test.ts)能看到选纸原因，却漏了例外、恢复条件和未发草稿。指定搜索历史后能找到全部线索 | 观察她是否主动查证，换种说法再试，核对真实发送记录 |
| C · 第二份报价 | [关库重开](../../tests/quote-tool-journey.test.ts)后单价还在，改数量能从 240 算到 360。两次计算共用一个结果，旧报价尚未独立保存 | 先验证保存不丢内容。用界面直接报价、让她改规则、保留两份记录仍待验证 |

### A1　先把一次确认的结果说清楚

> 给执行 Agent　从新个人空间的真实对话出发，用两份稿子复现一次批准后的全部结果。给出两个入口一致的回执和可接手的下一步。
>
> 本卡不改变默认续跑、授权范围、内核或后台生命周期。保留拒绝、过期、回滚和旧服务行为。
>
> 跑下方 A 组。交付失败用例、响应与界面逐项对照、原型和实际文件差异。只修提示文字或只测批次接口，均不足以验收。

**回执分两行判断。** 第一行说已经发生的动作，第二行说剩余的任务。两行可以同时成立。核对[动作结果](../../apps/daemon/src/s2/resume-runner.ts#L137)、[是否续跑](../../apps/daemon/src/s2/resume-runner.ts#L210)和[后续响应](../../apps/daemon/src/s2/resume-runner.ts#L320)。

| 先核对什么 | 人应该看到什么 |
| --- | --- |
| 改稿、[普通确认](../../packages/cognition/src/s2-coedit-recovery.ts#L147)、[外部工具派发](../../apps/daemon/src/s2/resume-runner.ts#L201) | 分别呈现改动已应用、已确认、已派发。后两者不能推断文件已改或任务完成 |
| 拒绝、回滚、补偿未完成 | 保留拒绝或失败事实。即便调用方同时请求继续且收到答复，也不覆盖这行。部分恢复须提示核对文件 |
| 后续结果缺失、旧服务降级、失败或预算耗尽 | 显示已知改动与撤回入口，说明未续跑、后续未知或未完成。没有结果时禁止自动重做 |
| 续跑成功标记和新暂停点同时出现 | 优先呈现新决定，旧操作停用，首批仍可查。不能用成功标记推断任务完成 |
| 无新暂停点 | 展示实际答复。零剩余步数、空答复或缺产物都不能单凭成功标记结案。对照两份文件、核对说明和第一行动作结果验收 |
| 双端同时答复、权限或数据失效 | 区分[已处理或已彻底遗忘](../../apps/daemon/src/s2/resume-runner.ts#L51)与[唤醒被拒](../../apps/web/src/api/s2Api.ts#L100)。前者分别按 409 刷新已有结果、410 停止并清理失效展示。不要把所有冲突归作重复答复 |

**A1 只处理当前页的已有事实。** 对照[时间线](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L99)和[批改卡](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L27)。同一暂停点只需一次决定。附言未传达时不能表示已经采纳。原型展示亲自收尾，以及「尝试继续」可能失败时如何接手。保留现有显式选项，未知时不承诺一定可继续。[复现记录](authorization-journey.md)列出入口、返回值与文件差异。

**A2 由主控单列只读契约提案。** [快照标记](../../apps/daemon/src/s2/turn-persistence.ts#L406)属于内部暂停状态，[批次清单](../../packages/contracts/src/v05-s2.ts#L288)没有这一信息。不能根据任务编号、暂停编号或客户端缓存推断。先提出在当前身份和权限下如何查询关联批次、有效暂停点与可尝试续跑的依据，覆盖快照过期、已消费、旧服务和撤权。说明兼容与回退，评审通过再实现。后端恢复时仍要重新核验。明确是独立批次时只提供应用改动。

**后续按断点推进**　A2 验证重进对话还能找到暂停点、选择继续、得到最终说明。当前[历史返回](../../apps/daemon/src/stores/settings.ts#L294)缺少批次和暂停点关联。再试仅本次、会话内、持续允许及撤销。会话内授权随原会话恢复，新会话不继承。持续授权可查看和撤销。两者在各自有效范围内，目标为一次授予后六轮重复确认为零。保留未授权对照。随后验证切页、重连、停止、重启、撤权和结果未知。离开页面不等于停止工作。详见[分步计划](authorization-journey.md#执行顺序)。授权生命周期、存量规则、迁移与回退未定前，保持现状。

### B　换对话后带回原因和进度

> 给验证 Agent　同一空间开两段对话。第一段留下选纸原因、本期例外和未发草稿。第二段只说「接着弄冬季刊」。再纠正一次，换模型开第三段问下一期。
>
> 不把标准答案塞进新提示，不扩大记忆可见范围。不要预先写入一条理想摘要。
>
> 跑 B 组并记录每条事实的来源、首轮输入、工具检索、实际回答和结果凭据。标出第一处丢失或误用的位置。

[冬季刊测试](../../tests/decision-continuity.test.ts)用临时目录和真实 daemon，脚本模型在首段只回复「冬季刊给印厂的回信仍是草稿，尚未发送」。同一空间新对话首轮，记忆目录中有「哑光纸」「灯下反光」，没看到「这期例外」「下期恢复」「尚未发送」。脚本明确调用历史检索后五条均可见。这里控制了工具调用，测试只要求证据能找回，启动时的可见内容逐项打印。下一步取消脚本代查，观察她能否主动找到依据。草稿是回复里的说法，实际发送状态仍需独立核对。

[当前对话历史](../../apps/daemon/src/routes/runtime.ts#L444)按对话取最近 12 轮。[装入上下文](../../apps/daemon/src/routes/runtime.ts#L281)有条件使用摘要、记忆与目录。[后台提取](../../apps/daemon/src/services/memory-wiki.ts#L554)读取用户文本，跳过 Bot。

**防止只对样例有效**　再把「通常用」换成「一般用」，把句号换成逗号，或分两轮说。同义表述也要成立。当前「通常用」恰好含有[触发词「常用」](../../apps/daemon/src/services/memory-wiki.ts#L469)，[切句](../../packages/cognition/src/memory-distiller.ts#L126)会影响哪些内容留在一起，[默认搜索来源](../../packages/contracts/src/v05-s2.ts#L146)也不含对话历史。验收用不同措辞和领域做对照，避免只补样例关键词。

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

**一轮集中交付一个用户能验收的结果。** 主控先锁定 A1 的响应样本、职责和允许改动的文件。下面是通过[现有评审流程](../DEV_WORKFLOW.md#2-six-step-task-loop)后的分工建议。独立计划评审和原型批准前，范围限于取证、方案与原型。

| 负责人 | 唯一写入范围与交接 |
| --- | --- |
| 主控 | 负责 A1 原型和[Web 类型](../../apps/web/src/lib/v05Contracts.ts#L79)，锁定响应含义。负责[对话状态](../../apps/web/src/hooks/useThreadStream.ts#L31)、[对话流](../../apps/web/src/components/ConversationStream.tsx#L84)、[工作区入口](../../apps/web/src/components/workbench/S2WorkbenchSection.tsx#L67)集成。A2 另行评审 |
| 数据适配 Agent | [请求与兼容](../../apps/web/src/api/s2Api.ts#L66)和拟新增的 `apps/web/src/lib/s2ResumeOutcome.ts`。统一解释动作与续跑结果，保留旧服务降级。沿用[已有摘要](../../apps/web/src/lib/s2TimelineSummary.ts)且不改其[行数约束](../../apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L325) |
| 交互 Agent | [时间线适配](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx)、[批改适配](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx)、[纯时间线](../../packages/ui/src/ai/ExecutionTimeline.tsx#L13)、[纯批改卡](../../packages/ui/src/ai/BatchConfirmCard.tsx#L170)、[对应展示类型](../../packages/ui/src/lib/types.ts#L83)。展示组件只收数据和意图，视觉实现等原型通过 |
| 场景测试 Agent | 独占[兼容与组件渲染测试](../../apps/web/tests/v055-s2-stream.test.ts#L277)、[回执测试](../../apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L294)和[恢复用例](../../tests/s2-v2-wave3.test.ts#L830)。交叉验证拒绝后仍续跑、回滚后有答复、再次暂停、双端同时处理。保留原有兼容检查 |

主控在 `docs/design/prototypes/agentic-os-handoff.html` 制作 A1 原型。原型生成后执行 `node scripts/verify-prototype.mjs docs/design/prototypes/agentic-os-handoff.html` 及品牌检查，覆盖 1280、728、390 三种宽度与明暗两色，再提交独立评审和 Lev 试用。当前没有该原型。

B、C 只读取证，各交一份结果给主控汇总，不并行改共享文件。每轮用写作者、店主、开发者的等价任务复核，分别看稿件、价目表、项目文件。独立 QA 从默认入口重走，涉及权限和数据的改动保留独立安全审查。Lev 决定排期、权限默认值、不可逆契约和最终试用结论。

### Build vs. Adopt

| 遇到的问题 | 首选复用与停止条件 |
| --- | --- |
| 回执、刷新、交互 | 沿用 S2、现有请求和事件流、[TanStack Query、Base UI](../architecture/TECH_STACK.md#L69) 与 `@silan/ui`。只补结果映射。不要另建任务状态库、缓存或审批服务 |
| 记忆与工具 | 先沿[记忆研究](../research/memory-v2-personal-wiki-research.md)核对来源和检索。复用 NoteStore、Canvas、SurfaceSpec、[已有编辑器和批准的候选组件](../research/v055-craft-canvas-surface-oss-research.md)。Playbook 只在重复流程需要时使用。避免另写公式解析器 |
| 执行与恢复 | 遇到可复现的执行缺口，再用同一任务、模型、预算和故障对照 S2 与 Pi 的单项组件。记录完成率、打断、重复副作用和接入维护成本。[移除候选后](authorization-journey.md#如何避免再次继承整套产品假设)仍能读成果、撤权、遗忘和切回原路径。否则停止。避免从整套上游产品分叉 |

### 复核命令

以下命令验证已有基础。新场景还要提交失败前后的证据。仓库根目录执行。

```sh
# A
node --test tests/authorization-journey.test.ts tests/s2-v2-wave3.test.ts
(cd apps/web && node --import ./tests/register-tsx-hook.ts --test tests/wave-e4-stage2-s2-cli.test.ts tests/v055-s2-stream.test.ts)
# B
node --test tests/decision-continuity.test.ts tests/v055-s2-history-search.test.ts tests/v055-today-wiki-routes.test.ts
# C
node --test tests/quote-tool-journey.test.ts tests/v055-canvas-surface-backend.test.ts tests/v05-waveE3-playbook.test.ts
(cd apps/web && node --import ./tests/register-tsx-hook.ts --test tests/v055-notes-craft.test.ts tests/wave-e4-stage2-playbooks-v2.test.ts)
# 共同检查
node --test tests/brand-boundary.test.ts tests/boundary.test.ts
npx tsc --noEmit
(cd apps/web && npm run typecheck)
```

**每次交回一条可复核的记录**　基线提交和任务 → 默认入口、身份、权限与预算 → 人被迫介入的次数和原因 → 实际产物、手改与失败恢复 → 复现命令、通过和未测范围 → 建议继续、缩小或停止。主控把结论回填到对应卡片，改排期写路线图，交付证据写功能地图。无法指出改善了哪次真实接手的工作，先放入[候选清单](../architecture/ROADMAP.md#3-parking-lot-out-of-scope-until-triggered)。
