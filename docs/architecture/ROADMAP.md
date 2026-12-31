# Silan 路线图

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [架构取舍](ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

这里决定下一件事和停止条件。按[功能地图](FEATURE_MAP.md)核对交付证据，按[用户旅程](../product/JOURNEYS.md)复现真实任务，视觉与产品信息架构遵循 [`DESIGN.md`](../../DESIGN.md) 与 [`PRODUCT.md`](../../PRODUCT.md)。历史计划与归档文档已从工作树清除（可通过 `git log` 查阅），排期与授权方向以本页和产品方向为准。

## Direction review

### 2026-12-31 · 统一内外版本线至 `2.0.0-alpha.1`（告别双轨版本号）

**接手先读这里（2026-12-31 Lev 裁决）。** 为消除旧仓 npm `@eremion/silan@1.3.1` 与新仓内部代号（原 `v0.6`/`v0.7`/`v1.0`）并存造成的信息膨胀，自本阶段起**对内与对外统一采用单一 SemVer 2.0 版本线**：全仓所有包清单与发行产物对齐 **`2.0.0-alpha.1`**（历史 `v0.1`–`v0.5.9` 归档证据与测试文件保持原样不改名）：

- **`2.0.0-alpha.x` → `2.0.0-beta/rc` → `2.0.0`（原 `v0.6` 日用发行版）**：全栈收口 + `apps/desktop` Tauri v2 跨平台原生薄壳（零捆绑 `@openai/codex`，扫描用户已安装 CLI）+ `infra/web/` Cloudflare `app.silan.io` 托管切流 + VPS Docker + 外围入口（浏览器剪藏 / Android `silan-ime` M5）+ 轨道 C 空间多上下文隔离与跨产物 Derive（规格 [MULTI_CONTEXT_AND_DERIVE_SPEC.md](MULTI_CONTEXT_AND_DERIVE_SPEC.md) 与原型已入库待体验后一并升级）+ 连续 14 天主力日用门禁。
- **`2.1.x`（原 `v0.7` 主动协助）** → **`2.2.x` / `3.0.x`（原 `v1.0` 跨人联邦协作与数据门控 `S3`）**。

#### `v0.5.9` 全栈合拢收官基线（已归档）

**接手先读这里。** `main`（`cb5bbb60`）现已完成 **`v0.5.8`（记忆与 SEAMS 自我演化 P0–P4）+ `v0.5.9`（笔记任意历史版本时间轴、跨画布实时改块写穿、主权持久化执行策略热开关与 O(1) `/api/health`）+ 路线 A 新前端（Wave 0–5 接线 105 个真实后端路由及全站 UX/UI 深度整改）+ 双语官网（`apps/website`）**全栈零冲突合拢——根仓 **`760/760` PASS**（143 份测试文件，零改 Ring-0/1）、`@silan/ui` **`31/31` PASS**（Gate v2 `177 tokens / 37 components / 6 logos`）、`@silan/web` **`88/88` PASS**（构建 `.silan/dist-next/`）、`@silan/website` 0 错误：

- **记忆与自我演化主线（P0–P4）已全部收口**：详见 [MEMORY_RSI_PLAN.md](MEMORY_RSI_PLAN.md)。已完成零正则纯语义后台提炼、跨时区日历/对象隔离、`actor:*` 归属与结构化溯源撤回级联、三层渐进式披露索引（实测输入 token 降 `77.7%`）、P0 v2 真模型基线 `2/2` 通过、SEAMS 四类原子软组件三任务零副作用重放与自主起草、多组件冲突/老化治理，以及跨模型族运行态退化隔离（`gemini-pro-latest` ↔ `gemma-4-26b-a4b-it` / `gemini-3.5-flash-lite` 实测闭环）与外部 CLI 只读轨迹清洗适配器。
- **下一阶段主战场（`v0.6` 日用发行版）**：① 线上 `:4731` Staging 新前端切流签字；② `F-09.01` `Tauri v2` 桌面原生薄壳（托盘、全局热键 `/api/quick-summon`、OS 锁屏联动 `/api/system/lock`）；③ `F-03.05` 浏览器一键剪藏扩展与 `F-04.02–04` `silan-ime` Android M5 真机连脑联调；④ `F-09.03` 多平台安装包/Docker 与升级快照回滚；⑤ `F-09.04` 连续 14 天主力日用门禁；⑥ 备选体验增强：同空间主线程 vs 产物专注子线程上下文隔离与跨产物 `Derive` 溯源流转。

<a id="backend-priorities"></a>

### 2026-12-29 · 后端 P0–P2 里程碑记录（已完成）

本轮已完成后端 P0–P2 实现与洁净室审查已定位问题修复，并在真实双机网络上验证空间内协作与存算分离。随后已于 `2026-12-30` 完整收口记忆 P0–P4 与 `v0.5.9` 三项能力（见上文与 [MEMORY_RSI_PLAN.md](MEMORY_RSI_PLAN.md)）。[后端全量联合验收](BACKEND_REVIEW_2026-12-28.md#stable-integration-dec29)与 [EasyTier 双物理机存算分离实测](BACKEND_REVIEW_2026-12-28.md#easytier-dual-machine-p1)保留作历史记录。

| 顺序 | 要交付的行为 | 验收依据与未完成项 |
| --- | --- | --- |
| P0 · S2 循环 | 用户中途纠正、暂停期间改规则、续跑时发生压缩，都要按最新有效要求继续。已写入与后续失败分别记录，未知结果先对账 | [跨轮压缩接续与主动回查](BACKEND_REVIEW_2026-12-28.md#compaction-continuity)已落地加密可信来源绑定、覆盖水位线及撤权/删除/遗忘联动失效；[续跑复验](BACKEND_REVIEW_2026-12-28.md#s2-resume)覆盖暂停期空间规则/指令文件实时刷新（无变更保持静态前缀缓存不变）、挂载盘外部手工改稿增量、延迟提炼、更正留存、并发手改归属、附件来源证明与请求限额保持。[无提示 P0 评估](BACKEND_REVIEW_2026-12-28.md#p0-live-recheck)已升级为 **评分 v2**（[p0-verification.ts](../../evals/v0.5-s2-benchmark/p0-verification.ts)：`P0-1` 仅补无答案七行字段格式并按整单精确校验与份数÷每箱容量推导总箱数，自由文本标 `needs_review` 不自动放行；`P0-2` 核实三行允许替换值、其余全文逐字保留、唯一目标路径及同目录内容、审批与撤回）：此前 `gpt-6-luna` 实测 `2/2`（`9 / 16` 请求，网关未公布单价故费用门禁 `unverified`）**仅属旧口径，v2 尚未在线复跑**；真模型 L2 压缩接续、运行中 `/steer` 与暂停改规则续跑当前仅过本地零提示行为回归，未做在线模型盲评 |
| P0 · 上下文与价格 | 每次选模型或切换供应商，S2 都知道支持窗口、最大输出、建议工作窗口、价格及依据 | [模型预算、全局可选限额与切备重算](BACKEND_REVIEW_2026-12-28.md#s2-model-budget)已区分五类工作窗依据、确切模型/网关指纹隔离校准与大模型切小模型重算取舍；清理遗留局部写死小额上限，统一收口为**设置中默认关闭（`enabled: false`）的全局可选花费上限**（开启上限后未知单价模型派发前以 `402` 诚实拦阻，父回合与异步子任务共享同一 `taskId` 预算桶，分项覆盖主步/重试/压缩/子任务）及[可复现实验](../../evals/model-working-window/run.ts)。校准记录当前为进程内态，真实云模型长窗口退化曲线另测 |
| P0 · 共享工具 | 同一套能力按授权供 S2 与外部执行器发现和调用。工具说明与提示词可独立更新，选择不依赖关键词 | [外部执行器真实 CLI 受限验收](BACKEND_REVIEW_2026-12-28.md#external-tool-descriptions)已在真实 `bwrap --unshare-all` 下通过本机 `codex-cli` 与 `agy acp` 校验按权限发现、输入校验、2PC 批准/拒绝/撤销及泄密拦阻，并对齐 `spreadsheet_write`、可配置显式目录委托参数门禁与动态扩展工具（`mcp__*`、`node_*`）；[无工具名真模型实测](BACKEND_REVIEW_2026-12-28.md#live-tool-discovery)完成两题自主激活。真实云端外部 CLI 在线推理保持显式开启 |
| P1 · 操作轨迹与空间工作记忆 | 让人、Silan 和其他获准窗口从原件与回执了解发生了什么。来源、操作者、用户附注与助手判断可区分 | [跨窗口进展、持久化作者归属与外部改盘接回](BACKEND_REVIEW_2026-12-28.md#space-activity)已在事件写入时持久化经核实操作者（`verified`，防同块覆盖或删除丢归属），明确区分历史主权入口推断（`route_inferred`）与未知来源/外部直改挂载盘（`unknown` / `file.external_*`）并披露 `unobservedActionKinds: ["passive_view"]`，配合会话级单调水位线自动增量接回、附注开关与彻底遗忘。前端跨窗口展示与超大规模事件长期开销待客户端联调验收 |
| P1 · 异步子任务 | S2 可以在独立上下文委派给可用的 S2、Codex、Antigravity 等。主会话能继续、取消、核实和按需取证 | [有界待执行队列、429 背压与父子共享计费](BACKEND_REVIEW_2026-12-28.md#async-subtasks)已落地按空间公平排队、7 项执行前重核、按供应商隔离的真实 HTTP `429`/`Retry-After` 冷却、父子共享 `taskId` 预算桶、崩溃重启仅接回确认零执行的 `planned` 项（在途 `running` 转 `paused_recoverable` 禁重放）及可消费加密回执。生产默认仍维持 `enableDetachedRuns=false` |
| P1 · 存算分离 | 空间定位原件，计算端只获得任务需要的版本和写回范围。换设备、来源更新、撤权和迟到结果有据可查 | [智能体跨节点工具、本机专属围栏与主端零原件留存](BACKEND_REVIEW_2026-12-28.md#staged-space-inputs)及 [EasyTier 双物理机跨网实测](BACKEND_REVIEW_2026-12-28.md#easytier-dual-machine-p1)（`levps` `linux/arm64` ↔ `Kyonas` `linux/x64`，经专网盲中继 `standby_relay`）已通过：支持 `node_catalog`/`node_dispatch`/`node_adopt_proposal` 对话内审批暂存与写回，严格区分派发成功与计算节点失败/在途/超时/撤权及嵌套 `autoAdopt` `OutcomeUnknown`（停续跑禁重放），支持 `localOnlyPaths` 本机专属硬拦（`403 SourcePinnedLocalOnly`）、主端中转后清零完整原件副本、`<= 4 MiB` 二进制原件核验与跨存储节点 `diff_files`。远端存储节点 `writeback-preimages` 跨机 `/undo` 与跨机 `Forget` 协议、跨物理机直连 `/ws/nodes`、在线模型跨物理机自主驱动、`> 4 MiB` 流式写回与前端派发界面仍待后续协议决策与 `v0.6` 验收 |
| P2 · Rust 评估 | 保留 S2 的现有执行契约，选真实负载比较当前实现与 Rust，测正确性、启动、稳定运行和跨进程成本 | [历史检索、正则引擎与密文轨迹多密钥脱敏全链路对照](RUST_EVALUATION.md)已完成（含 V8 `Irregexp` vs 纯标准库线性 `PikeVM` 及 200 份 `AES-256-GCM` 轨迹 + 12 密钥五段拆解），并已在纯 TS 内落地 `%[0-9A-Fa-f]{2}` 十六进制转义与非 `%` 字面锚点预筛、主键快照 `32` 行分页拉取、轨迹 `128` 行正则批处理与逐项 `4 ms` `setTimeout(0)` I/O 轮询让出（连续 11 轮重负载并发 `GET /api/health` P99 `27.04–58.77 ms < 100 ms`），不支持为检索新增独立进程或整体重写 S2。其他组件按[评估边界](TECH_STACK.md#rust-evaluation)独立判断 |

**历史记忆专项说明（2026-12-29 起草，已于 2026-12-30 在 P0–P4 全量收口，详见 [MEMORY_RSI_PLAN.md](MEMORY_RSI_PLAN.md)）**。后续对比 Codex、Claude Code 时仍须记录版本、工具、模型与权限差异，未有同题证据前不宣称领先。

**交接规则。** 从[当前可用](../product/NOW.md)核对默认入口，再查[本轮反馈](BACKEND_REVIEW_2026-12-28.md#s2-continuity)的实际复现条件。每项以原问题能否复验、实际行为和剩余缺口更新。测试只保留能捕获行为回退的断言，禁止把答案、语言词表或业务示例写进运行逻辑。保持四环与既有扩展边界，生产开关、数据迁移和不可逆契约另议。

### 2026-12-28 · 空间、按需工具与多设备管理

**本轮决策**　空间像文件夹一样容纳多种资料和成果。人和 Silan 根据需要打开笔记、画布、Wiki 或其他工具，可以始终只用原文件。多设备管理贯穿空间、授权与存算分离。沿用单一权威主机，单机无需额外服务。具体分工见[架构取舍](ARCHITECTURE.md#14-空间目录工具和多设备存算分离)。

| 先验收的能力 | 通过条件 | 缺口 |
| --- | --- | --- |
| 空间能独立使用 · F-01.03–06 | 无模型、无笔记和画布也能浏览、打开原件。按需保存的成果保留身份和版本 | [本机目录](BACKEND_REVIEW_2026-12-28.md#空间目录与设备管理)已验证同名项、单盘离线及移除引用。跨设备打开原件、保存并重新接手待验 |
| 按设备管理 · F-04.05–06、F-08.04 | 用户能查到设备角色、允许访问的空间、任务和权限；能单独停用操作端或计算节点，并了解哪些动作仍在等待确认 | [本人设备清单](../../apps/daemon/src/routes/backup.ts#L232)已列出输入法会话与计算节点，按角色分别撤权。其他设备身份与真机离线反馈待验 |
| 存算分离 · F-06.06 | 在一个端下达任务，指定获授权的执行端处理同一来源版本。换执行端保留原件，失效授权和过时结果不能覆盖新版本 | [独立存储交接与受控写回](BACKEND_REVIEW_2026-12-28.md#staged-space-inputs)及 [EasyTier 双物理机跨网实测](BACKEND_REVIEW_2026-12-28.md#easytier-dual-machine-p1)（含 B3 远端独有资料与 J5 独立远端存储节点 A + 无挂载计算节点 B + 零挂载主端）已 9/9 通过；Web/手机派发界面与大体积二进制流式写回仍待新前端日用验收，`F-06.06` 保持 `[~]` |

按[用户旅程 J5](../product/JOURNEYS.md#device-roles)记录能实际完成的步骤。节点在线、已配对、能访问指定版本、已执行成功分别取证。任何一项不可用都要说明原因和已发生的效果。

### S2 主对话与跨窗口协作

按[共享能力与空间工作记忆](ARCHITECTURE.md#15-主对话共享能力与空间工作记忆)推进。第一条验收路径是[别的窗口有了新发现，我不用替它传话](../product/JOURNEYS.md#space-working-memory)。以下均为目标。

1. 同一份原件和授权下，S2 与 Codex 按需发现并调用同一项后端能力。换语言或仅说「继续」不改变授权范围。两边都能准确区分等待批准、已执行与效果未知。
2. 让两个独立窗口通过空间发现最新进度、证据和过期判断，再用 S2 异步委派复验同一任务。主对话继续工作，子任务可取消、可对账。即使没有给主对话发送消息，重启后也能按权限接回。用[任务进度与用户注意力](ARCHITECTURE.md#task-and-attention)检查等待事件、唤醒、合并汇报和遗漏提醒。
3. 对长任务连续压缩、用户中途改口、来源更新和中断恢复做联合验收。按新依据调整相关步骤，保留无关成果。用未见过的真实材料和相反案例复测，记录最终成果、错误动作、用户重述次数和总消耗。

### 历史基线与保留的验收条件

以下合入和测试数字描述当时的历史阶段（现行全栈主干为 `main @ cb5bbb60`，`760/760` 根测试 + `@silan/ui` `31/31` + `@silan/web` `88/88`）。历史旧 Web 记录（`fd0f6d0`）不用于判定当前可用性。

**2026-12-26 的版本记录。** 后端 `G1 + BE-W1..W6 @ bf5901f` 当时通过 557 项根测试。旧 Web 功能基线为 `ef6eecf`，历史源码见 `archive/fe-v2-20261227`。以下条目保留当时的范围和未满足条件。

| 顺序 | 最小交付与当前状态 | 什么会阻止进入下一步 |
| --- | --- | --- |
| A1-1 · 已完成历史取证 | `930c732` 历史基线断点取证已完成（见下文基线） | 历史基线仅作回归对照；旧原型已退役，新前端交互与 Lev 体验复核按路线 A 新前端验收 |
| A1-2 · 后端事件层保留，旧 Web 层已退役 | 后端 `note.updated` 广播保留（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）；旧 Web 回执与笔记保真修复（`fd0f6d0` 历史：[a1-receipts.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)、[a1-note-integrity.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)）随旧 Web 退役 | 新前端须延续回执诚实、单次决定与块保真门槛（拒绝/失败/未知不得报整项成功，批次撤回保留手改）；旧 Web 回归不得冒绿 |
| P0-PoC · 已有本地对照 | 本地执行恢复实测支持优先扩展 S2；暂缓引入 Pi Env 与 Pi Durable 1.11.0 | 无生产接入决定；保持可核对未知效果、撤权、遗忘与可逆回退 |
| A2 · 后端单批恢复保留（旧 Web 入口已退役） | 个人空间本人主智能体单 `batch_coedit` 暂停点的后端只读找回（`includeRecovery=1`）、一次确认提交与原地回写完整正文已过隔离验收（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)；旧 Web 历史对照见 [Web a2-turn-recovery.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts)） | 仅覆盖个人单 `batch_coedit`（不含 `mcp_effect`/Bot/共享空间/跨标签推送）；结果未知禁自动重放；新前端接入须重验 |
| A3 · 已隔离，第一战役产品未走通（生产策略未切，旧 Web 已退役） | **仅临时测试配置启用（模拟模型与 4 篇合成稿、本地受限工具）**：后端 A3-1 显式托付/`until_revoked`/撤权与 A3-2 离页继续、停止、重启对账（`interrupted` 不自动继续）均保留；`fd0f6d0` 旧浏览器实测与末轮补修仅作历史证据（详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)） | **未测与不承诺**：真实云模型 A3、通用外网/宿主终端、崩溃自动续跑、两台真机、新前端交互闭环与真实验用。生产维持 `legacy_trust_cell` + `enableDetachedRuns=false`、零存量迁移，[F-01.07](FEATURE_MAP.md) 保持 `[~]` |
| A4 · `FE-W2`（`W2a + W2b @ 69e4d73`）确定性隔离真服务 + 真浏览器 Gate G2 已全绿合入，真模型 1 次冒烟与 Lev 切换放行单列 | 目标不变：从正常界面完整走通「交代任务 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」，覆盖 **Lev 研究**与**编辑/店主**两类旅程，不得靠部署者预塞资料。**后端 `BE-W1` 已合入并过 L2 双签**：离页续跑 `touchedNotes`、延迟快照清理、批准附言透传、手改增量提示、`C-3` 卡内原位改期、Outbox 连续前缀单调水位线（60s 自动冲刷 + `immediate_approval` 0ms 直通）与单调游标/防自删墓碑（[a3-outbox-delivery.test.ts](../../tests/a3-outbox-delivery.test.ts)、[a4-detached-resume.test.ts](../../tests/a4-detached-resume.test.ts)、[be-w1-integration.test.ts](../../tests/be-w1-integration.test.ts)）；**前端 `FE-W2`（`W2a + W2b @ 69e4d73`，独立反假绿评审 `APPROVE`）**已在 `apps/web` 完成真实 React 19 + Vite 8 主窗口并通过真实 Chromium + 真实隔离 Daemon Gate G2（A1–A4）全链路验收（修 12 项真实联调 Bug 清零 4 项 Minor，`46/46 + 8/8 + 2/2` + `test:e2e:g2` PASS，构建输出 `.silan/dist-next/` `0 chunk warnings`） | 真实云模型实时推理 1 次冒烟（待配置 LLM Key）、macOS 实机视觉复核与 Lev 明确放行切换前，不切换线上 `apps/web/dist/`、`:4731` 或生产默认开关（`legacy_trust_cell` + `enableDetachedRuns=false`），[F-01.07](FEATURE_MAP.md#L42) 保持 `[~]` |
| B1 · 后端 `BE-W1` + `BE-W5 @ 2d381db` 五执行器全家族确定性闭环已合入（`S2 ↔ Pi ↔ Codex ↔ Claude Code ↔ ACP` + 委派硬边界） | 验证授权内同一成果跨执行器接续，覆盖 `S2 → Pi → Codex → Claude CLI → ACP → S2` 与 `Codex → Codex`；已合入 Brain 原生会话槽位（解耦 `botCompartmentId`、纯 `runId/sessionId` 状态机）、五执行器全家族 `historyWatermark` 跨执行器增量续接、领域中立 `active-work` 持久化、委派深度硬锁 `1` / 原话附尾 / `>4k` 截断与可选 90/10 配模（单任务 `K=1` 直连，默认关闭）（[b1-brain-sessions-active-work.test.ts](../../tests/b1-brain-sessions-active-work.test.ts)、[b1-delegation-guards.test.ts](../../tests/b1-delegation-guards.test.ts)、[be-w5-executors-remote-gate.test.ts](../../tests/be-w5-executors-remote-gate.test.ts)），与 **B2 跨模型长期记忆/判断** 分开验收 | 仍属本地确定性与受限子进程验收；真实多模型语义长程接续与不混同 B2 长期判断仍待真模型实测验收 |
| 必要治理 · `BE-W1` 安全/治理/遗忘全路径已双签合入，`verify-frontend` 自动执行 | `BE-W1` 经 L2 安全双签合入：Ring-1.5 二维正交污点（含外部工具报错信道与 `space_private` 远程只读 MCP 强制 2PC + `egress_log`）、全路径真实 `OutboundLeakFirewall`（`memory`/`notes`/`clipper` 落库前阻断/`executor_output`/`export`/`PUT /api/settings/model` 网关密检）、KEK 24h 可控时钟续租与锁屏/覆盖 RAM 0 字节清零、统一 `ShredParticipant` 跨区派生彻底遗忘、`trust-cells` 单目录精准中止与 [REGRESSION_INDEX.md](REGRESSION_INDEX.md) 门禁（[b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts)）；`.github/workflows/ci.yml` `verify-frontend` 与 [deploy-staging.sh](../../scripts/deploy-staging.sh) 保持有效 | 真实 24h 连续驻留、系统原生锁屏信号接入与线上 staging `:4731` 切流及 14 天主力日用尚未覆盖 |

**授权与发布前提**　[产品方向](../PRODUCT_DIRECTION.md#方向与边界)已确定明确托付后的高自主模式和可撤销授权。生产切换、存量迁移与正式发布均未包含在本轮。后端隔离验证与用户实际使用分开记录。

**验收控制权**　保留[未授权对照测试](../../tests/authorization-journey.test.ts)，再按[用户旅程](../product/JOURNEYS.md)检验受托与撤权后的相同行为。分开统计批次暂停、实际点击和完整任务成功率。显式授权与撤权端到端验收前，[F-01.07](FEATURE_MAP.md) 保持部分交付。

### A1 验收基线

`930c732` 历史基线（临时文件、随机端口、真实 daemon、脚本模型）确立的四项交接门槛中，第 3 项后端 `note.updated` 广播仍在工作区生效；第 1、2、4 项验收门槛（诚实两行回执、`surface` 块保真、三方并发冲突保护）继续约束新前端。详见[用户旅程](../product/JOURNEYS.md)。

1. **批改与续跑（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　沿用[脚本模型测试](../../tests/s2-v2-wave3.test.ts#L830)，`930c732` 下对两篇初稿发起 `files_patch_batch`，在省略 `continueRun`、续跑抛错、再触发新暂停点三种情况下，原时间线三次均误报已继续，批改卡仅报批次完成。`fd0f6d0` 曾以两行回执与三入口共享状态修复（历史参考：[a1-receipts.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)），撤回仍保留手改。
2. **相邻内容保护（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　`930c732` 下将含日期段落和参数报价 `surface` 块的笔记经旧 Web [编辑器转换（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L70)与[保存差异（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L55)仅改日期后保存（[笔记接口](../../apps/daemon/src/routes/notes.ts#L429)），`surface` 块曾降级为 `paragraph`；`fd0f6d0` 历史测试见 [a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)。
3. **交回原笔记（后端事件广播保留，UI 入口待新前端验收）**　`930c732` 下[智能体直写](../../apps/daemon/src/s2/tool-backend.ts#L420)与批次写入缺 `note.updated` 广播；当前后端已由 [note-events.ts](../../apps/daemon/src/s2/note-events.ts#L45) 补齐（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）。新前端仍须验收模型主动重读、已打开编辑器刷新、直达原笔记入口与并发手改保留。
4. **并发冲突（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　`930c732` 下旧 Web [重放差异（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L76)可能误删服务端同期新增段落；`fd0f6d0` 曾改为三方规划 [planConflictReplay（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteConflictReplay.ts#L275)，遇同块冲突或基线不全即停并保留双方原文（[a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)）。

**回执契约（验收门槛保留；旧 Web 实现已随 `fd0f6d0` 退役）**　任何新前端必须区分已应用、已确认、已派发、拒绝、回滚与部分失败，另行解释后续任务；新暂停点优先，明确失败、未请求、旧服缺字段与未知结果分别呈现，跨入口共享单次决定且默认 `continueRun: false` 不变（`fd0f6d0` 历史参考：[v05Contracts.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05Contracts.ts#L79)、[s2ResumeOutcome.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2ResumeOutcome.ts#L654)、[useS2Decision.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useS2Decision.ts#L562)）。

## 0. Non-Negotiable Ground Rules

- 人能直接工作、交给 Silan、随时接手。系统保存事实、权限和实际效果。保持本地优先，更换模型或执行器后仍能找回成果。
- 本轮遵守[四环约束](../../AGENTS.md)与 `kernel-v0.1.1` 冻结。架构审计可以质疑未来取舍。变更内核须有上层失败复现、独立评审及 Lev 批准。通用组件优先采用许可合适的成熟库，Ring-0/1 保持零外部依赖。
- 交互遵循[设计系统](../design/DESIGN_SYSTEM.md)与[品牌规范](../brand/BRAND_GUIDELINES.md)。客户端与后端分别验收。重新接入现有功能时核对真实入口、操作人、结果与撤回。
- 每个里程碑验证一至两个可被推翻的判断。失败先修复或缩小范围。跨设备先用单一权威主机、递增游标与可选备用中继。

## 1. Four Parallel Evolution Tracks

| 长期方向 | 进入条件与下一次检验 |
| --- | --- |
| 共同工作与交互 | 用 [J1–J3](../product/JOURNEYS.md) 验证用户能打开原件、手改、交回、停止和撤回。历史 Web 证据不替代本次入口验收。 |
| 记忆与判断 | 先处理 [S2 跨轮断点](BACKEND_REVIEW_2026-12-28.md#s2-continuity)，再验证跨措辞、跨模型的判断质量。已召回、已送达模型、被正确采用分别核验。 |
| 多端与数据主权 | 战役二 **B3 两台真机**：后端 `BE-W3 @ e8490d1` 盲中继单活与节点单调硬拦之外，已在两台独立物理/异构主机（`levps` `linux/arm64` ↔ `Kyonas` `linux/x64`，经 EasyTier 专网与零明文盲中继）完成 [P1 跨机存算分离、在途撤权与独立远端存储受控写回 9/9 实测](BACKEND_REVIEW_2026-12-28.md#easytier-dual-machine-p1)（[run-dual-machine-p1.ts](../../evals/device-journey/run-dual-machine-p1.ts)）；手机端与新 Web 界面跨公网交互验收完成前 `F-06.06` 保持 `[~]` |
| 执行、个人软件与协作 | **B1** 后端确定性闭环已合入；战役三 **C1 个人软件成长**：后端 `BE-W3 @ 2185432` 与前端 **`FE-W3a` + `FE-W3b @ ef6eecf`**（R2 `APPROVE` 0/0/0）均已双签/终审合入——覆盖零 JS `SurfaceDataBindingSchema`、三层分离演化（`ruleLayer` × `humanOverrideLayer` × 不可变 `historicalRecordsLayer` 240/360/375）、`Today` 持久化钉选小组件、懒加载 `@xyflow/react@13.1.0`（MIT）无边画布与 `.canvas` 导入导出、共享空间 `withdraw-share` 及付款 2PC/邮件草稿预览（[w3b-personal-software-c1.test.ts](../../tests/w3b-personal-software-c1.test.ts)、[quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts)）；真模型/真机离网重开、真实邮件与真实支付通道留待实机日用验收 |

工程取舍见[架构](ARCHITECTURE.md)和[技术栈](TECH_STACK.md)。[早期记忆设计](WORKSTREAMS_AND_MEMORY_EVOLUTION.md)用于追溯历史。

## 2. Milestone Schedule (`v0.1` → `v1.0` + Data-Gated `S3`)

历史规划与归档文档已清理，必要时可通过 `git log` 追溯早期版本记录。

- **v0.5.5 → v0.5.9 · 全栈合拢基线（已归档）**　已完成后端笔记/记忆/Wiki/协作/治理、**记忆与 SEAMS P0–P4 自我演化（`v0.5.8`）**、**笔记历史版本时间轴 + 跨画布实时段落引用写穿 + 主权持久化执行策略开关（`v0.5.9`）**、路线 A **`@silan/ui` + `@silan/web`**（直通 105 个真实后端路由）及双语官网 **`apps/website`** 全栈合拢。
- **2.0.0-alpha.x → 2.0.0 · 日用正式版（原 `v0.6`）**　内外统一版本号。交付 `apps/desktop` Tauri v2 跨平台原生薄壳、VPS Docker、`app.silan.io` 托管切流、`@eremion/silan` v2 分发、空间多上下文隔离与跨产物 Derive（见 [MULTI_CONTEXT_AND_DERIVE_SPEC.md](MULTI_CONTEXT_AND_DERIVE_SPEC.md)），并以连续 14 天真实使用检验交接、长期理解、个人工具、远程执行与移动接续，记录回到外部工具的原因。另验云模型盲测、Android M5 实机配对、网页采集、双语、无障碍和离线。
- **2.1.x · 主动协助（原 `v0.7`）**　日用成立后再验证跨应用接管、事件与日程触发、语音和可移植配方。只按需看屏，隔离空间、遮蔽敏感窗口、支持物理接管和紧急停止。导入不带密钥与记忆，连接和自动流程默认关闭。开发者自举只作可选配方。验收零未批准的不可逆动作。
- **2.2.x · 跨用户协作与 S3（原 `v1.0`）**　两套独立实例至少三次真实交接，外来主张不触发本地动作，越权全部拦截，私有内容零泄漏。S3 仅在自愿提供本地脱敏判断与纠正记录后启动冻结集回放和 ShadowTap 旁路评估。事实不进入权重，实测优于云基线前不切换线上路由。

## 3. Parking Lot (Out of Scope Until Triggered)

离线多主 P2P CRDT、第三方 WASM 策略、硬断电 `dm-flakey` 验证、公开市场和社交流均待具体失败或用户需求触发。不抓取微信机器人协议，优先使用输入法、浏览器和有正式接口的连接器。

**长期演进留存记录（Lev 2026-12-25 确认）**：
- **`LiveActivityBar` 等宽一体展开后进一步展开/停靠至右侧边栏（成果区）**：阶段 3–5 与 `FE-W1c/d` 已落地 `onDockModeChange` 与 `DockableLiveActivityShell` 显式点击「停靠右侧」交互模式并纳入阶段 5 主窗口蓝图；自由跨栏拖拽与自动强制停靠仍保留在候选清单，待后续真实日用反馈推进。
- **本地离线模型（如 Ollama）与源图标策略**：日常云端 LLM 场景默认在线，源图标采用零写死连接器/元数据与本地轻缓存、缺失或加载失败时静默隐去（零回退占位）；未来集成 Ollama 等本地离线模型时再独立评估离线源图标策略。
