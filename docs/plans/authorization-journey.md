# 从授权到交付一件事

2026-12-22 · 基线 `ff61e54` · [F-01.07](../architecture/FEATURE_MAP.md#L42) 复盘与执行提案。已核实当前行为。后续策略、排期和交互待决定，未授权更改存量权限。

- **目标**　写作者交代“统一这两篇稿件的格式，再列出改了什么”，能看懂授权范围、拿到结果、保留手改并撤回。
- **范围外**　不迁移执行器，不开放整机命令，不动 Ring-0/1，不把挂载、历史点击或当前登录身份推定为长期授权。
- **复现**　仓库根运行 `node --test tests/authorization-journey.test.ts`。真实 daemon、HTTP 和临时文件。完整交付另需通过下文的原始对话、跨页恢复及撤销验收。

## 为什么以前的测试能通过

| 环节 | 现有证据 | 漏掉的判断 |
| --- | --- | --- |
| 产品 | [F-01.07](../architecture/FEATURE_MAP.md) 是 P0，可逆修改直接完成并能撤回。F-05.08 的信任学习是 P2 | 辅助机制反过来决定了日常工作能否继续 |
| 计划 | [后端计划](v0.5-backend-plan.md#L237)默认一个文件，[前端验收](v0.5-web-plan.md#L89)要求写作者修改超过一份就停下，并能手调数量 | 改两份稿子要多做几个决定，旧计划把这个代价当成了成功条件 |
| 实现 | [批改判断](../../packages/cognition/src/s2-coedit-saga.ts#L204)默认询问。[数量上限](../../packages/contracts/src/v04-waveD1.ts#L289)为 1，[计数](../../packages/cognition/src/s2-coedit-types.ts#L171)合并文件与笔记。[超限](../../packages/cognition/src/trust-cells-eval.ts#L80)可触发撤销和阈值提升 | 用户同意修改两份文件也可能一直无法积累信任。单次确认、重复行为、持续授权应分别处理 |
| 评测 | [故障注入测试](../../tests/v05-waveE1-s2.test.ts#L427)预先放宽限制以触发回滚。[实模评测](../../evals/v0.5-s2-benchmark/live-runner.ts#L84)代答审批，[总分](../../evals/v0.5-s2-benchmark/live-runner.ts#L267)衡量产物和费用 | 这些用例继续保留。它们无法证明默认路径省心，需独立统计中断次数 |
| 交付 | [节点测试](../../tests/v04-waveD2-nodes-relay.test.ts#L201)注入了任务处理器。[CLI](../../apps/cli/src/commands-nodes.ts#L118)使用[默认摘要处理器](../../packages/ports/src/nodes/node-worker.ts#L57) | F-06.06 保持部分交付。恢复完整标记前，通过正常 CLI 在第二台机器处理仅该机持有的样本，核对实际产物、断连与撤销。未实测远程机器 |

### 可复查的基线

两个独立个人空间，各一个新目录。每轮更新相同的 1 或 2 份小稿件，共 6 轮。不预置规则，先统计暂停，再通过公开接口同意。最后撤回第六轮。

| 路径 | 需决定的批次 | 撤回后核验 |
| --- | --- | --- |
| 单文件 | 5/6 | 恢复到第五轮 |
| 双文件 | 6/6 | 第一份恢复到第五轮，第二份保留人工修改并报告冲突 |

入口见 [建空间](../../apps/daemon/src/routes/core.ts#L92)、[提交](../../apps/daemon/src/routes/s2.ts#L149)、[确认](../../apps/daemon/src/routes/s2.ts#L227)、[撤回](../../apps/daemon/src/routes/s2.ts#L311)。这里测的是批次暂停。一次任务可能产生多批，实际点击次数、Agent 工具调用与浏览器体验需另测。直接提交的批次没有可供对话续跑的模型现场。当前检查保护首次确认、单次批准不直接放行下一批、文件落盘与撤回。另一个检查将本项状态保持为部分交付，待显式授权和撤权用例落地后替换。降低询问次数本身不能证明授权有效。

## 执行顺序

### 1. 先让一次确认有完整结果

**工程负责人先核对契约。** [Web 类型](../../apps/web/src/lib/v05Contracts.ts#L79)和[批改回执](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L16)没有完整表达[后续失败、再次暂停与最终答复](../../apps/daemon/src/s2/resume-runner.ts#L210)。[时间线](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L99)未传续跑选项，[对话卡](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L27)默认关闭，[后端默认](../../apps/daemon/src/routes/s2.ts#L30)会结束这次恢复并清除快照。

**已复现的回执偏差**　单独调用[时间线的回执函数](../../apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L19)，给同一个已提交批次分别传入无续跑结果、续跑失败、续跑后出现新暂停点三组输入，均返回 `completed` 和“已按指示继续执行”。这是函数级复现，未在浏览器操作。下一次变更先把这三例加到 [Web 回执测试](../../apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L294)，分别期待“改动已应用”“改动已应用，后续未完成”“等待下一项确认”。[续跑响应](../../apps/daemon/src/s2/resume-runner.ts#L320)即便返回 `continuationCompleted: true`，仍可能带有新的 `suspendedFiberId`。优先显示新暂停点，只有拿到最终结果才能显示整项完成。

**2026-12-22 追加核验**　临时目录、真实 daemon 和本地脚本模型，未跑浏览器。以下情形决定了[首卡](agentic-os.md)与后续工作的分界。

| 复现 | 观察 | 下一次验收 |
| --- | --- | --- |
| 一次对话产生挂起批次，再通过接口读历史 | 首次响应含暂停点和批次。[历史读取](../../apps/daemon/src/routes/conversations.ts#L98)的[返回字段](../../apps/daemon/src/stores/settings.ts#L294)及[Web 映射](../../apps/web/src/hooks/daemonMappers.ts#L385)缺少这些关联 | 首卡先验证当前页。下一步单独验证重进同一会话，能找回正确审批、文件和撤回入口，不展示已失效操作 |
| [同回合的两个入口](../../apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L141)处理同一暂停点 | 批准且续跑时附言「保留原注释」未出现在[续跑输入](../../apps/daemon/src/s2/resume-runner.ts#L262)。重复答复可得 [409 FiberAlreadySettled](../../apps/daemon/src/s2/resume-runner.ts#L53)，与 [wake_rejected](../../apps/web/src/api/s2Api.ts#L100) 有别 | 附言没有传达就不能说已遵照。旧入口停用并刷新事实，不自动重试。另测[外部工具已派发](../../apps/daemon/src/s2/resume-runner.ts#L201)，既不能误判失败，也不能宣称任务完成 |
| 批改已落盘，随后在模型续跑时断开连接 | 续跑模型收到取消，[快照已消费](../../apps/daemon/src/s2/resume-runner.ts#L220)，历史仍是暂停占位句 | 留给后台执行阶段处理。核对实际产物和费用，先恢复可见性，不能再执行一次已提交改动 |

- 先补一条从真实对话触发批改、确认、继续检查稿件、返回最终说明的测试。保留独立批次和旧调用的原语义。修改前先验证已有 [W3-4](../../tests/s2-v2-wave3.test.ts#L830) 的预算、失效、重放和失败处理。
- **前端原型**给同一暂停点一个操作入口。A1 保留现有显式选项并说明可能失败。A2 有可靠依据区分任务后，存在可继续的原任务时提供“允许这次并继续”，说明后续仍受原授权与预算约束。独立批次只显示“应用改动”。拒绝后不执行该改动。点击两次、两端同时答复都只能执行一次。
- **验收**分开呈现“文件已修改”和“任务已结束”。模拟下一步失败、再次询问、[旧服务降级](../../apps/web/src/api/s2Api.ts#L76)和快照缺失。不得把已落盘的修改说成未执行，也不得把后续失败显示成全部成功。提供查看改动与撤回。新旧入口一致。

### 2. 再让授权范围内的工作免重复确认，并支持显式开启充分授权

**需 Lev 确认并定稿的策略（对齐 2026-12-22 讨论）**　把面向普通用户的授权压缩为三档偏好：`询问优先`、`日常自动执行`（目标默认：明确授权范围内的可恢复改动直接完成、事后可查可撤）、`充分授权（YOLO）`（仅限用户主动为指定空间或专用设备开启，大幅减少中途打断）。即使开启充分授权，**真实花钱（付款、购买、订阅、提高预算上限）与扩大既有访问范围仍强制本人确认**，且网页/邮件/他人消息等外部不可信内容永远不得继承自主权限。开放任意命令或专用设备时，诚实告知无法承诺逐项拦截或 100% 撤回，改由环境隔离、操作记录、随时终止与一键撤权守住边界。既有挂载和存量信任记录不静默升级；迁移前列明已有自动规则的保留、停用、撤销与回退影响。

| 情况 | 目标行为与验收 |
| --- | --- |
| 未授权、仅本次、拒绝 | 未获范围授权时首次写前确认；选「仅本次」只允许所见批次，重复同意不能自动创造持续授权。拒绝后原文件不变 |
| 明确持续允许的个人目录（日常自动执行） | 复用相同六轮测试，分别计入一次主动授权，随后同范围 1 份或 2 份均为 **0 次重复确认**。同一任务拆成多批也要计数。无须调节文件数、次数或学习进度，事后保留查看改动与一键撤回 |
| 用户主动开启充分授权的空间或专用设备（YOLO） | 首次开启时明确告知影响范围、无法逐项撤回的边界与终止方式；随后该环境内的多步文件修改、脚本与依赖处理按授权自主推进。**真实付款/订阅/扩权仍强制暂停确认**；点击停止或撤权后立即阻止后续写入 |
| 只读、跨目录、跨空间、换执行主体、外部内容或共享任务 | 不继承此次授权或充分授权。拒绝越权，仅让有权的人决定是否扩大范围。未经明确委托的对外发送与真实花钱独立确认 |
| 权限撤销、目标变化、前提变化或无法可靠恢复 | 执行前按当前身份、空间、资源、操作及授权版本重验。旧决定不能继续写入。已执行部分如实显示，撤回保留后续手改 |

**工程边界**　先核对[单文件](../../apps/daemon/src/routes/files.ts#L250)、[批次](../../apps/daemon/src/routes/s2.ts#L188)、[Agent 工具](../../apps/daemon/src/s2/tool-backend.ts#L409)各自的主体与权限来源。策略由认知层收敛，端口验证实际可恢复性，内核保留能力上限与最终裁决。保留显式要求确认、冻结、预算、快照上限和隔离约束。新规则关闭时回到原策略，不能复活已撤销权限。改契约、存储或默认值前另行评审。保留未授权对照，在新授予路径补充正反例后才能重新评定 F-01.07。

### 3. 离开后能接续，停止仍有效

[切页和停止](../../apps/web/src/hooks/useThreadStream.ts#L54)共用清流逻辑。[请求中断](../../apps/daemon/src/routes/runtime.ts#L450)与[流取消](../../apps/daemon/src/runtime/single-turn-fallback.ts#L449)会影响执行。先约定后台接单回执、去重、显式停止、费用及结果查询，再区分取消观看和停止任务。权限变更、预算耗尽仍可终止。中断后先核对已发生的修改，结果未知时禁止盲重做。保留快速召唤与多人协作已有的独立取消语义。

**真实验收**　写作者确认后切页再回来，看到两份稿件的变动与最后说明。店主整理价目表时另行手改一份，撤回保留手改，发给供货商仍等本人确认。开发者运行中撤权并重启，旧任务不能继续写。对每例记录是否完成、被打断几次、是否重复执行和最终文件内容。复测刷新、断网、显式停止、换设备与无授权访问。

## 如何避免再次继承整套产品假设

已只读核对独立旧仓库（`silanold`，HEAD `f9a6f090`）。该仓库的 `docs/acknowledgements.md` 记录了 T3 Code 来源。旧仓提交 `31bcbe23`（2026-12-03，`chore(providers): sync upstream T3 provider fixes`）记录同步上游时还要保留凭据处理、恢复配置和品牌行为。这里采用 Lev 的复盘结论。以后评估 Pi 也从具体任务出发，先证明能替换一项能力，并能撤掉它。是否成熟、是否许可、是否适合承担产品状态分别判断。

| 需求 | 复用或自有 | 退出条件 |
| --- | --- | --- |
| 授权、撤销、撤回 | 复用 Silan 现有身份、能力与文件事务。[VS Code 授权范围](https://github.com/microsoft/vscode-docs/blob/98fd20ed40dfda56a143a4f10fa7f244e70ad07a/docs/agents/run/approvals.md#L78-L96)仅供交互研究 | 换执行器后，原授权上限、撤销和手改保护仍成立 |
| 对话回执、缓存与重连 | 复用现有 UI、TanStack Query 与事件游标，依赖见[技术栈](../architecture/TECH_STACK.md)。域状态由 Silan 管理 | 刷新可重新取得进度，页面卸载不变更权限 |
| 执行与恢复 | S2 作对照。[Pi Durable 1.11.0](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L795-L824) 为 MIT 实验候选。[存储](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L1062-L1095)可替换，[中断重放](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/README.md#L341)仍需处理副作用幂等 | 同一任务对照。若需要第二份独立的授权真相、无法遗忘、失去撤销或不能切回 S2 读取原结果，则停止接入。未安装或实跑候选 |

## 实施交接

沿用[现有流程](../DEV_WORKFLOW.md)。负责人锁定共享契约、迁移与回退方案。策略、daemon 执行、Web 交互分开负责，测试独立核对默认路径。具体文件按各次变更列出唯一维护者。前端变更先审原型。授权变更保留独立安全审查、黑盒 QA 与人工试用。

```sh
node --test tests/authorization-journey.test.ts tests/brand-boundary.test.ts tests/boundary.test.ts
node --test tests/v04-waveD1-trust-cells.test.ts tests/v05-waveE1-s2.test.ts tests/s2-v2-wave3.test.ts tests/v04-waveD2-nodes-relay.test.ts
(cd apps/web && node --import ./tests/register-tsx-hook.ts --test tests/wave-e4-stage2-s2-cli.test.ts tests/v055-s2-stream.test.ts)
npx tsc --noEmit
```

后续每次评审用一行对齐 **功能编号 → 原始用户任务 → 默认入口和初始权限 → 允许的打断次数 → 实际产物与失败恢复 → 证据和未测范围**。若新计划和原承诺相反，在实施前列出取舍交 Lev 决定。保留历史计划作为当时设计的证据。
