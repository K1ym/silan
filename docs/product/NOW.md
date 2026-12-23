# Silan 当前可用能力与限制（NOW）

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](JOURNEYS.md) · [路线图](../architecture/ROADMAP.md#direction-review) · [架构取舍](../architecture/ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

核验台账：[功能地图](../architecture/FEATURE_MAP.md) · [内核边界](../architecture/KERNEL_LIMITS.md) · [交接复现页](../plans/agentic-os.md) · [授权基线](../plans/authorization-journey.md)

**2026-12-23 · 产品基线 `930c732` + 隔离工作区进展**　这里只列当前能走通的路径、断点和证据。文档与隔离开关不改变生产默认行为（`authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`）。优先级见[路线图](../architecture/ROADMAP.md#direction-review)。

---

## 1. 一句话现状与功能地图口径

- [功能地图](../architecture/FEATURE_MAP.md)按入口记录交付、部分交付、待建和数据门控。查具体编号时同时看最后一列证据。
- 本地笔记、挂载文件批改、检索和画布已有可复核路径。隔离工作区已完成 A1 数据/事件修复、A2 个人单批恢复，以及仅在临时测试配置启用的 A3-1/A3-2 隔离验收与独立复核（Chromium 真实 Web + daemon + 模拟模型与 4 篇合成稿 + 本地受限工具；详据见 §3.1–§3.2、§4）；但生产默认仍维持 `legacy_trust_cell` / `enableDetachedRuns=false`，真实云模型、通用外网/宿主终端、两台真机、崩溃自动续跑与真实验用未验收，生产仍不能承诺离页后继续或自动沿用最新手改。
- [Default B 与钱包边界](../PRODUCT_DIRECTION.md#方向与边界)中，正常聊天交代、对话内按需确认（非设置页流程）、持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期优先）已定方向并完成隔离落地；生产默认仍沿用 `legacy_trust_cell`，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]`。钱包与预授权额度尚属提议。

---

## 2. 当前已验证可用的能力（区分交付面）

以下只列已在源码与确定性测试中核验的能力，明确区分**全栈可用（Web + Daemon + CLI）**与**仅后端 / CLI / 存储层就绪（Web 尚未接通或未验完整闭环）**：

| 能力面 | 今日可用范围 | 交付层级 | 对应功能与源码依据 |
| --- | --- | --- | --- |
| **冷启动、空间与基础工作区** | 本机模型探测与引导、空间建/管/归档、`Today` V1 基础工作面（条件披露、今日随手记、已连 CalDAV 日历读取）、390px 响应式布局、全域 `Cmd+K`（SQLite CJK Trigram FTS5） | 全栈已交付（重进接续与画布界面另验） | `F-01.01`、`F-01.03`、`F-01.04`、`F-03.03`；[TodayWorkspace.tsx](../../apps/web/src/features/today/TodayWorkspace.tsx)、[FolderWorkbench.tsx](../../apps/web/src/features/space/FolderWorkbench.tsx) |
| **动态笔记原位编辑** | Tiptap v3 原位编辑（含 GFM 表格与斜杠菜单）、`baseRevision` 乐观锁、人工段落保护（拒绝智能体静默覆盖人写块）、双向 Markdown 导入导出、手触边注交互 | Web 编辑可用；A1 `surface` 保真、三方冲突与 `note.updated` 广播已过隔离单测，直达原笔记入口与真实浏览器交回待验 | `F-01.06` `[~]`、`F-02.08` `[~]`；[DynamicNoteEditor.tsx](../../apps/web/src/features/notes/DynamicNoteEditor.tsx)、[edits.ts](../../packages/notes/src/edits.ts#L95) |
| **记忆治理、判断史与归档** | 五作用域白盒记忆与最小披露、判断史与前提翻案自动作废旧审批、归档降权与按需唤醒；后端另已落盘混合检索、无损历史检索（`W2.5`）、后台 `MemCell` 提炼与个人 Wiki 编译 | 核心治理全栈交付；Wiki 与混合检索接口仅后端/CLI | `F-02.03`、`F-02.05`、`F-02.06`；[wiki.ts](../../apps/daemon/src/routes/wiki.ts#L80)、[memory-wiki.ts](../../apps/daemon/src/services/memory-wiki.ts#L554) |
| **模型路由、协作者与隔离执行** | 多供应商中立路由（`@earendil-works/pi-ai`）、轻轮次低延迟护栏、一等协作者（Bot 主页与空间 `@` 召唤）、跨窗契约漂移提示、假设树重规划、内核级洁净室盲审（`sealed_runs`）、代码空间按需辅助与 4 类外部执行器混编（Codex/Claude/Pi/ACP + Linux `bwrap`）、对外受控 Memory MCP | 全栈交付（跨模型连续任务另验） | `F-05.01`–`F-05.02`、`F-05.04`–`F-05.08`、`F-06.03`、`F-06.05`、`F-06.07`；[model-port.ts](../../packages/ports/src/model/model-port.ts)、[s2-adapter.ts](../../packages/ports/src/executor/s2-adapter.ts#L66) |
| **承诺、流程与小团队共享空间** | 单人态双向承诺账本（我来跟进 / 对方跟进）、Playbook V2、3–5 人共享空间（共享/私有硬隔离 + E2EE 信封 + 四态遗忘）、MCP 连接器读直通/写确认 | 全栈交付（跨用户联邦协作属 `v1.0`） | `F-03.07`、`F-07.01`–`F-07.03`；[shared-spaces.ts](../../apps/daemon/src/routes/shared-spaces.ts#L52)、[playbooks.ts](../../apps/daemon/src/routes/playbooks.ts) |
| **内核、密钥、隐私与数据主权** | 冻结 `kernel-v0.1.1`、凭据库加密、误贴密钥拦阻与清扫、隐私与权限审计中心、费用账本与花费上限、本地离线降级、一键加密备份/换机恢复/开放导出 | 全栈交付（`F-08` 全部 `[x]`；跨源遗忘补缺与 KEK 24h 限制见 §3.2） | `F-08.01`–`F-08.07`；[KERNEL_LIMITS.md](../architecture/KERNEL_LIMITS.md) |
| **无边画布、`SurfaceSpec` 与今日接口** | `.canvas`（Obsidian JSON Canvas 1.0）导入导出、人工节点保护、8 原语 `SurfaceSpecV1` 与 [内置公式解析与校验](../../packages/contracts/src/v055-surface-formula.ts)、`/api/today/note/:date` 与多空间挂载路由 | **仅后端存储与 HTTP 路由就绪**（`apps/web/src` 尚未接线） | `F-01.06` `[~]`；[canvases.ts](../../apps/daemon/src/routes/canvases.ts#L285)、[today.ts](../../apps/daemon/src/routes/today.ts#L152) |
| **组件库与设计工作室** | 纯 Props `@silan/ui` 组件库（零应用状态/I/O）与 `apps/ui-docs` 三标签 Design & UX Studio | 本地独立可运行 | [packages/ui](../../packages/ui/src/)、[apps/ui-docs](../../apps/ui-docs/src/) |

---

## 3. 当前核心限制与已复现断点

以下逐项列出已由**隔离实测**或**源码审计**证实的限制，确保不会将“局部存在”误判为“旅程可用”。

### 3.1 交接回执、笔记保真与续跑断点

[交接复现](../research/handoff.mjs)记录了 `930c732` **历史基线**的 4 处 A1 断点（见[验收基线](../architecture/ROADMAP.md#a1-验收基线)），其数据、冲突与事件层已在当前工作区修复并通过隔离测试；其余交互、默认策略与端到端边界现状如下：

1. **A1 已修复的 `930c732` 历史断点（数据与事件层，模拟模型/确定性测试）**：
   - **批改回执误报**：已通过 [s2ResumeOutcome.ts](../../apps/web/src/lib/s2ResumeOutcome.ts#L654) 与 [useS2Decision.ts](../../apps/web/src/hooks/useS2Decision.ts#L562) 拆开“已发生动作”与“后续任务”、共享三入口单次决定并区分 `409 wake_rejected`/`already_settled` 与 `410`（[a1-receipts.test.ts](../../apps/web/tests/a1-receipts.test.ts) 7/7）。
   - **相邻保存降级 `surface` 与并发重放误删**：[noteBlockAdapter.ts#L70](../../apps/web/src/features/notes/noteBlockAdapter.ts#L70)、`noteSurfaceGuard.ts` 与三方规划 [noteConflictReplay.ts#L275](../../apps/web/src/features/notes/noteConflictReplay.ts#L275) 保留未改 `surface` 块且遇同块/基线缺失即停保双方（[a1-note-integrity.test.ts](../../apps/web/tests/a1-note-integrity.test.ts) 6/6）。
   - **交回原笔记缺事件广播**：[note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45) 已在直写、批写与实际恢复后发出真实版本 `note.updated`（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）。**仍存缺口**：对话结果缺直达原笔记 UI 入口，挂载文件 Web 仍只读预览（[FilePreviewStage.tsx#L28](../../apps/web/src/components/workbench/FilePreviewStage.tsx#L28)），真实模型主动重读与浏览器编辑器手改交回未验。
2. **A2 个人单暂停批次恢复（已过隔离验收，限个人单 `batch_coedit`）**：本人非匿名身份在活跃个人空间由主智能体触发的单 `files_patch_batch` 暂停点，已通过只读 `GET /api/spaces/:id/turns?conversationId=...&includeRecovery=1`（[conversations.ts#L122](../../apps/daemon/src/routes/conversations.ts#L122) → [turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60)）在隔离 daemon 与真实浏览器（脚本模型）验通侧栏重进找回、一次确认提交、原地更新完整正文且切视图/重进一致、旧按钮失效（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts) 4/4、[Web a2-turn-recovery.test.ts](../../apps/web/tests/a2-turn-recovery.test.ts) 5/5）。**仍存限制**：默认 `continueRun: false`（[s2.ts#L42](../../apps/daemon/src/routes/s2.ts#L42)）与批准附言未透传续跑模型不变；A2 排除 `mcp_effect`、Bot、共享/归档空间与跨标签未发起方正文实时推送；真实付款/订阅确认流未建（`F-01.08` `[~]`）。
3. **A3-2 后台离页执行、主动停止与重启对账（生产默认关闭；隔离验收与独立复核已过）**：
   - **生产默认未改**：[index.ts#L196](../../apps/daemon/src/index.ts#L196) 维持 `enableDetachedRuns=false`（零存量库 `ALTER TABLE`，未启用时传新字段返 `501`，默认同步流断 SSE 仍会中止请求）。
   - **隔离验收与独立复核（仅临时测试配置 `enableDetachedRuns=true` + `VITE_SILAN_DETACHED_RUNS=1` + 模拟模型与 4 篇合成稿 + 本地受限工具）**：已过后端/Web 定向测试（[a3-detached-runs.test.ts](../../tests/a3-detached-runs.test.ts)、[a3-stop-run.test.ts](../../tests/a3-stop-run.test.ts)、[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts)、[a3-detach-stop.test.ts](../../apps/web/tests/a3-detach-stop.test.ts)），覆盖断连/首渲中止、短期凭证/`finite` 到期重验、双 OS 进程 `SIGKILL` 重启对账（收敛为 `interrupted(daemon_restart)` 且**不自动继续**、零假对话）、未知效果禁重放（MCP `OutcomeUnknown`/`Dispatched` 透出 `effectState` 停续跑、中止沙箱记 `error`）及运行中目录撤权；Chromium 真实 Web + daemon（零 API 代操作）已过普通后台离页重进、UI `停止生成`（零假 `chat_turns`）与审批后 `202` 离页续跑重进。旧卡、撤权、切空间独立复核均已通过；**最后一次浏览器实测后又修复了刷新和切空间期间再到任务结束通知会丢失的问题（[detachedRunSync.ts](../../apps/web/src/hooks/detachedRunSync.ts)），经可控时序测试旧红新绿、Web 定向 14/14、typecheck 与边界 6/6 验证通过，此项未再重跑整套浏览器**。
   - **未测与不承诺项**：不承诺崩溃自动续跑、真实云模型、通用外网或通用宿主终端；`files_patch_batch` 写盘中段或 `bwrap` 运行中对 daemon 发 `SIGKILL` 孤儿核对、缺 `bwrap` 降级、两台真机、真实验用与默认开关切换均未验收。

### 3.2 授权策略与运行时边界限制（`F-01.07` 仍为 `[~]`）

- **生产默认未切至 Default B**：[index.ts#L205](../../apps/daemon/src/index.ts#L205) 维持 `authorizationMode="legacy_trust_cell"`（零存量库迁移）；未授权对照 [authorization-journey.test.ts](../../tests/authorization-journey.test.ts) 保持新个人空间单文件 `5/6`、双文件 `6/6` 批暂停且撤回保留手改。
- **A3-1 隔离验收现状（仅临时测试配置 `explicit_default_b` 生效，隔离实测与独立复核已过，默认未切换）**：保持正常聊天交代、对话内按需简短确认卡（非设置页流程），单次不晋级，持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期 `finite` 优先，严禁缺字段/旧记录升永久与永久执行凭证）。后端与前端单元（[a3-once.test.ts](../../tests/a3-once.test.ts)、[a3-workspace-grants.test.ts](../../tests/a3-workspace-grants.test.ts)、[a3-once-confirm.test.ts](../../apps/web/tests/a3-once-confirm.test.ts)）及 Chromium 真实 Web + daemon（模拟模型与 4 篇合成稿，零 API 代操作）连续链（T1→C1→T2→T3→T4）均已通过；最后一次增量浏览器实测补验：① **C1** 硬刷新重进有「收回权限」与「撤回改动」，撤回后恢复四稿、徽标已撤回且持续托付仍有效；② **C3** 同浏览器双页（非两台真机），一页确认收回权限后另一页自动清过期操作，重进/硬刷新一致。旧卡、撤权、切空间独立复核均已通过；**因仅限隔离验收、生产默认维持 `legacy_trust_cell` 且未验真实云模型与浏览器 `finite` 到期/硬边界，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]` 部分交付**。
- **其余运行时与跨源限制（详据见[架构取舍](../architecture/ARCHITECTURE.md#35-短期授权续租与撤权)）**：
  - 默认 `legacy_trust_cell` 下 `TrustCell` 冻结/撤权仍不中止在跑 S2（仅隔离 `explicit_default_b` 三步撤权中止命中目录的在跑任务）；
  - S2 污点传播当前硬编码 `L_public`（[s2-middleware.ts#L160](../../packages/cognition/src/s2-middleware.ts#L160)，尚未接通不可信外部输入后的“污染后外发”轻量确认）；
  - 分区内存 KEK 固定 24h TTL 且无自动续租，守护进程连续运行超 24h 会报 `503 LeaseExpired`；
  - Ring-0 全局 `authority_epoch` / `compartment_epoch` 粒度过粗；跨 Space 读取后遗忘源 Space 时，存活空间内的派生对话、S2 轨迹与派生记忆/向量仍有跨源清理补缺项。

### 3.3 长期理解与跨对话接续限制（`B` 组）

- **首轮上下文漏线索且对措辞敏感**：在隔离 daemon + 脚本模型实测（[decision-continuity.test.ts](../../tests/decision-continuity.test.ts)）中，同一空间新开对话只说“接着弄冬季刊”，首轮提示可见 `2/5` 线索（`哑光纸`、`灯下反光`），漏掉 `这期例外`、`下期恢复`、`尚未发送`；在历史记录中将“通常用”改为“一般用”后首轮可见降为 `0/5`。上述测试靠脚本强制调用 `doc_search(sources: ["history"])` 找回 `5/5`，**真实模型在不代查时能否主动查证、多模型连续接续（`F-05.03`）均未实测**。
- **未接满的认知与展示入口**：普通对话装配未传入阻碍项（`F-02.01`）；空闲整理定时巡航（`F-02.07`）、草稿关闭/目录变化自动触发边注（`F-02.08`）、跨领域结构联想 Web 展示（`F-02.04`）、周期复盘 Web 视图（`F-02.09`）及文件夹破冰/偏好小样 Web 入口（`F-01.02`、`F-01.09`）尚未接入。

### 3.4 个人软件（App / 画布 / `SurfaceSpec`）限制（`C` 组）

- **后端就绪、Web 未接**：`apps/web/src` 当前零调用 `/api/canvases`、`/api/surfaces/validate`、`/api/wiki` 与 `/api/today/note/:date`（当前 Today 随手记走普通笔记的 `daily:` 标签）。
- **工具复用仅过存储测试**：[quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts) 仅证明 `NoteStore` 关库重开后保留手改单价、可本地重算（240 → 360）并拒绝智能体覆盖人工节点；Web 界面直接重开报价工具、双份历史报价独立留存、对话提议加运费并采纳均未实现或验收。

### 3.5 多端、连接器、执行底座与正式交付限制

- **多机执行节点未跑真实产物（`F-06.06` `[~]`）**：配对、租约与 Web 吊销已通，但默认 CLI 节点处理器（[node-worker.ts#L57](../../packages/ports/src/nodes/node-worker.ts#L57)）仅返回输入负载的 SHA-256 摘要，尚无第二台实机产物与断连/接管验收。
- **移动端与输入法（`F-04.02`–`F-04.06` `[~]`）**：`silan-ime` 独立仓（M1–M4）与 daemon 配对/SSE 接口就绪，Android M5 真机联调未做；手机 Web 缺 PWA 清单、对话传图与长任务续办验收；轻待命中继仅做盲加密内存信箱，尚未支持电脑合盖收消息、挂提醒与唤醒接手。
- **连接器与多模态（`F-03.01`–`F-03.06` `[~]`）**：不支持扫描/压缩 PDF 与 Excel 原生读写及 Web 文件上传；语音转写需自配 `AsrProvider`；邮件/日历缺 Web 草稿发送界面与实邮核对；网页剪藏与桌面全局呼出仅后端/CLI。
- **执行组件已做隔离实验**。[三方案记录](../research/execution-recovery.md)覆盖 S2、Pi Env 与 Pi Durable 1.11.0 的本地进程与故障样例。扩展逻辑只在实验中验证，两个候选包都未接入生产。
- **尚未开建的交付项**：Electron 桌面薄壳（`F-09.01`）、Skydive 级跨应用实时桌面协同与视觉测试（`F-06.02` 升维）、多平台安装包与数据安全自动更新（`F-09.03`）、全站双语与无障碍真机走查（`F-09.04`）、远端算力门禁与一键合入（`F-06.04`）、跨用户联邦委托协议与 UI（`F-07.04`–`F-07.06`）、`S3` 本地小模型（`F-09.05`）。

---

## 4. 证据与未测范围（2026-12-23 · 基线 `930c732` + 隔离工作区）

| 证据级别 | 已核验事实 | 严格边界（禁止外推） |
| --- | --- | --- |
| 原型演示 | [冬季刊原型](../design/prototypes/agentic-os-handoff.html)与[托付原型](../design/prototypes/agentic-os-entrust.html)覆盖交接与对话确认 | 托付交互已获 Lev 批准接入，不代表默认策略已切换 |
| 确定性测试 | [脚本与命令](../plans/agentic-os.md#复核命令)及 `a1-*`/`a2-*`/`a3-*` 隔离用例覆盖回执、笔记保护、A2 恢复、A3-1 托付撤权、A3-2 停/脱离/本地受限工具；末轮浏览器后补修刷新/切空间丢终态通知（可控时序旧红新绿、Web 定向 14/14、typecheck、边界 6/6） | 均用模拟模型、临时数据与显式隔离开关；末轮丢终态通知修复未再重跑整套浏览器；无法证明真实模型自主判断或生产默认体验 |
| 真实运行 | [本机隔离实验](../research/execution-recovery.md)、A2 真实浏览器重进与原地正文验收、A3 Chromium 真实 Web + daemon（模拟模型与 4 篇合成稿，零 API 代操作）连续链 + 增量 C1 撤回恢复四稿/徽标/持续托付仍有效 + C3 同浏览器双页撤权清过期操作 + 普通后台离页/UI 停止、双 OS 进程 `SIGKILL`（对账 `interrupted` 不自动继续）与本地 `bwrap`/回环 MCP 夹具 | 仅临时测试配置启用（C3 为同浏览器双页非两台真机）；未验真实云模型、通用外网/宿主终端、崩溃自动续跑、真实验用、第二台设备或支付渠道 |
| 源码推断 | [架构审计](../architecture/ARCHITECTURE.md)记录运行时和数据边界 | 仍须对照正常入口复验 |

**尚未通过整体验收**　生产默认策略与后台执行切换（`legacy_trust_cell` / `enableDetachedRuns=false` 不变）、真实云模型、通用外网/终端、浏览器手改再委托、跨模型长期判断、两台真机与跨机产物、Android M5 真机和连续 14 天日用。
