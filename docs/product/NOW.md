# Silan 当前可用能力与限制（NOW）

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](JOURNEYS.md) · [路线图](../architecture/ROADMAP.md#direction-review) · [架构取舍](../architecture/ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

核验台账：[功能地图](../architecture/FEATURE_MAP.md) · [内核边界](../architecture/KERNEL_LIMITS.md) · [设计系统](../design/DESIGN_SYSTEM.md) · [视觉规范](../../DESIGN.md) · [产品宪章](../../PRODUCT.md) · [发布与 CI](../RELEASE.md)

**2026-12-31 · 主干基线已内外统一至 `2.0.0-alpha.1`（原 `v0.5.9` 收官 + `v0.6` 首轮交付合拢）。** 全仓所有包清单与发行产物已统一为单一 SemVer **`2.0.0-alpha.1`**（告别旧 `1.3.1` 与内部 `v0.5.9`/`v0.6` 双轨版本号），已完成 `apps/desktop` Tauri v2 跨平台原生薄壳（零捆绑 `@openai/codex`，自动扫描用户本机 CLI）、`infra/web/` Cloudflare `app.silan.io` 静态托管与托管态 Clerk/Relay 设备选择、VPS Docker 及后端严格白名单 CORS。此前后端 **P0–P4 记忆与 SEAMS 自我演化**（[MEMORY_RSI_PLAN.md](../architecture/MEMORY_RSI_PLAN.md)，`cc27f39a`）、**笔记历史版本时间轴、跨画布实时段落引用写穿与主权持久化执行策略热开关 + O(1) `/api/health`**（`5746afad`）、**Ring-2 可选 `Silan Connect`**、路线 A **`@silan/ui` + `@silan/web`** 与双语官网 **`apps/website`** 均已合入 `main` 并完成 `:4731` Staging 切流；冷启动默认策略保持 `legacy_trust_cell` + `enableDetachedRuns=false`。

---

## 1. 一句话现状与功能地图口径

**S2 主对话跨轮与压缩接续已完成后端闭环与无提示真模型小样本复验，多模型长程泛化继续补验。** [长请求中的用户更正](../architecture/BACKEND_REVIEW_2026-12-28.md#delivered-corrections)、[按预算加载历史与缺口提示](../architecture/BACKEND_REVIEW_2026-12-28.md#history-budget)、[暂停期间改规则、手工改盘与附件来源核验](../architecture/BACKEND_REVIEW_2026-12-28.md#s2-resume)以及[跨轮压缩摘要加密延续与撤权/遗忘失效](../architecture/BACKEND_REVIEW_2026-12-28.md#compaction-continuity)均已通过本地真实服务验收。无关键词与工具名提示的 [P0 在线套件](../architecture/BACKEND_REVIEW_2026-12-28.md#p0-live-recheck)已在本机 `gpt-6-luna` 通过两项功能实测（9/16 请求，本机网关未公布单价故费用上限保持未验证）。离页执行默认仍关闭；尚无优于 Codex 或 Claude Code 的同题对比证据。

**外部工具。** S2 和外部执行器共用内置工具（含 `spreadsheet_write` 与按权限开启的显式目录委托参数）及动态已授权扩展工具（`mcp__*`、`node_*`）的能力说明与输入契约，实际可见项随授权变化。[真实本地 CLI 沙箱验收](../architecture/BACKEND_REVIEW_2026-12-28.md#external-tool-descriptions)已在 `bwrap --unshare-all` 内通过本机 `codex-cli` 与 `agy acp` 核实按权限发现、参数校验、批准暂存、单次批准/拒绝、撤权中止与防泄密。[无工具名真模型复测](../architecture/BACKEND_REVIEW_2026-12-28.md#live-tool-discovery)中，S2 自行发现工具完成比价记笔记和 60 笔订单对账，网关单价未知；真实云端外部 CLI 在线推理保持显式开启。

**模型与协作。** [模型预算与校准](../architecture/BACKEND_REVIEW_2026-12-28.md#s2-model-budget)区分显式配置、同任务实测质量、计费阶梯、运行时校准估算与默认策略五类依据，按确切模型与网关指纹隔离校准；大模型切入小模型时按已披露子集重算记忆和历史并保持工具配对，切换大模型绝不扩大披露。花费上限已清理散落的局部写死小顶，收口为**设置中默认关闭（`enabled: false`）的全局可选预算上限**：未开启时不阻断订阅制 CLI、本地模型与无单价网关；用户在设置中显式开启上限后，未知单价模型在派发前以 `402 UnverifiedModelPricingUnderActiveBudget` 诚实拦阻（除非显式允许未核价用量），且主步、瞬态重试、压缩摘要与派生的异步子任务共享同一 `taskId` 预算桶（任一子调用缺价则 `costKnown=false`，绝不伪报零成本）。显式开启后台运行后，[异步只读委派](../architecture/BACKEND_REVIEW_2026-12-28.md#async-subtasks)支持按空间公平有界排队、7 项执行前重核、按供应商隔离的真实 HTTP `429`/`Retry-After` 冷却背压、崩溃重启仅接回确认零执行的排队项以及可消费加密完成回执。

**空间工作记忆。** [跨窗口活动、持久化作者归属与主对话增量接回](../architecture/BACKEND_REVIEW_2026-12-28.md#space-activity)已覆盖笔记、文件、画布增改删、表面记录/规则更新以及外部编辑器直改挂载盘（`file.external_created/modified/deleted`）；事件写入时持久化经鉴权核实的操作者元数据（`verified`，后续同块覆盖或删除仍保留历史归属），严格区分旧主权入口推断（`route_inferred`）与未知来源（`unknown` / `unattributed`），并显式声明 `unobservedActionKinds: ["passive_view"]`；同一空间另一会话发言时按独立单调水位线自动注入最近经核实的跨窗口变更与关联合法附注，不混入自身刚完成的回声或他空间资料。

**2026-12-28 · 空间与设备**　[空间目录与设备管理](../architecture/BACKEND_REVIEW_2026-12-28.md#空间目录与设备管理)已在本机隔离服务验证。空间可单独列出挂载根、笔记和画布，不启动模型。一个盘不可用时仍能浏览其他盘。本人可以在同一份清单查看输入法会话和计算节点的授权，无法观测的连接不推定为在线或离线。尚未验收前端与跨网真机。

**2026-12-30 · 记忆与 SEAMS P0–P4 闭环**　聊天回合已彻底移除 `planB2PostTurnDistillation` 正则猜记忆兜底，默认走纯语义后台提炼（用户暂停或切 `deterministic_only` 时 0 调用、0 写入）；完成三层渐进式披露索引、结构化溯源撤回级联、SEAMS 三任务零副作用草稿重放与自主起草、多组件冲突/老化治理、跨模型族退化自动隔离与外部 CLI 只读轨迹清洗适配器，详见 [MEMORY_RSI_PLAN.md](../architecture/MEMORY_RSI_PLAN.md)。

- [功能地图](../architecture/FEATURE_MAP.md)按入口记录交付范围。新前端 `@silan/web`（Wave 0–5）已合入 `main` 并在隔离预览（`:4232`）跑通真实 daemon 联调与 Chromium 五视口复验；`fd0f6d0` 历史记录仅作对照。
- 后端本地笔记、挂载文件、检索、画布和存储接口可独立使用。冷启动默认策略仍为 `legacy_trust_cell` + `enableDetachedRuns=false`；`v0.5.9` 已提供主权人类可持久热切的 `GET/PUT /api/settings/execution-policy`（优先级 `CLI/env > persisted > default`）。线上 `:4731` Staging 已切流至 `v0.5.9` 主干；公网 `app.silan.io` 仍服务旧版，待 `v0.6` 统一切换。
- [Default B 与钱包边界](../PRODUCT_DIRECTION.md#方向与边界)中，正常聊天交代、对话内按需确认（非设置页流程）、持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期优先）已落地后端与新前端 `ApprovalSlip` + `ExecutionPolicySettingsCard`，但生产默认冷启动策略仍维持 `legacy_trust_cell` 且真实云模型多日日用未完成，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]`。钱包与预授权额度尚属提议。

---

## 2. 当前已验证可用的能力（区分交付面）

以下按 `v0.5.9` 全栈主干口径区分后端/CLI、已合入的新前端 `@silan/web`（已对齐构建至 `apps/web/dist/`）与线上 `:4731` Staging：

| 能力面 | 今日可用范围 | 交付层级 | 对应功能与源码依据 |
| --- | --- | --- | --- |
| **冷启动、空间、成果库与工作区** | 本机模型探测与引导、空间建/管/归档、全局「成果」一级页（`ArtifactsLibraryView`）、`Today` 主窗口（日历/钉选小组件/随手记）、左栏设置弹窗（7 Tab，含可选 Silan Connect 卡片）、升级版 `WelcomeView`（支持本地配对 + 云端凭据免手贴登录）、全域 `Cmd+K` 与 390px 手机壳（`MobileHomeView`） | 后端/CLI + `@silan/web` 已合入 `main` 并切流 `:4731` Staging（公网 `app.silan.io` 待切） | `F-01.01`、`F-01.03`、`F-01.04`、`F-03.03`；[ArtifactsLibraryView.tsx](../../apps/web/src/views/ArtifactsLibraryView.tsx)、[TodayView.tsx](../../apps/web/src/views/TodayView.tsx) |
| **动态笔记、历史时间轴与跨画布写穿** | `baseRevision` 乐观锁、人工段落保护、双向 Markdown 导入导出、`note.updated` 广播、**`v0.5.9` 任意历史版本时间轴/块级 Diff/恢复**（`NoteRevisionsPanel`）、**跨画布实时段落引用 `refBlockId` 与原位写穿 + SSE 多画布联动**（`CanvasWorkspaceView`） | 后端/CLI + `@silan/web` 已合入 `main`（真实 `:4232` daemon 联调通过；14 天主力日用待验） | `F-01.06` `[~]`、`F-02.08` `[~]`；[revisions.ts](../../packages/notes/src/revisions.ts)、[transclusion.ts](../../packages/notes/src/transclusion.ts)、[NoteRevisionsPanel.tsx](../../apps/web/src/views/NoteRevisionsPanel.tsx) |
| **白盒记忆、Wiki 与 SEAMS P0–P4 自我演化** | 五作用域白盒记忆、三层渐进式披露索引、零正则纯语义后台提炼、结构化溯源撤回级联、个人 Wiki 编译、`SEAMS` 自主起草/三任务重放/冲突老化治理/跨模型族运行态退化隔离与外部 CLI 只读轨迹适配 | 后端/CLI（P0–P4 全完）+ `@silan/web`（`MemoryGovernancePanel`、`WikiWorkbenchPanel`、`SeamsEvolutionPanel` 已接至 P3；P4 跨模型矩阵控件待补） | `F-02.03`、`F-02.05`、`F-02.06`；[MEMORY_RSI_PLAN.md](../architecture/MEMORY_RSI_PLAN.md)、[MemoryGovernancePanel.tsx](../../apps/web/src/views/MemoryGovernancePanel.tsx) |
| **模型路由、协作者与隔离执行** | 多供应商中立路由（`@earendil-works/pi-ai`）、按预算挂载工具、一等协作者（`BotsView` + `BotWorkbenchPanel` + `@` 召唤）、内核级洁净室盲审、代码空间按需辅助与 4 类外部执行器混编（Codex/Claude/Pi/ACP + Linux `bwrap`）、受控 Memory MCP | 后端/CLI + `@silan/web` 已合入 `main`（真实多模型长程日用另验） | `F-05.01`–`F-05.02`、`F-05.04`–`F-05.08`、`F-06.03`、`F-06.05`、`F-06.07`；[model-port.ts](../../packages/ports/src/model/model-port.ts)、[BotWorkbenchPanel.tsx](../../apps/web/src/views/BotWorkbenchPanel.tsx) |
| **承诺、流程、连接器与共享空间** | 单人态双向承诺账本、Playbook V2、一级导航「共享空间」（3–5 人 E2EE + 撤回分享 + 四态遗忘）、Email/CalDAV 连接器与一键 MCP、语音/多模态快记 | 后端/CLI + `@silan/web` 已合入 `main`（真实 SMTP/支付/ASR 外部渠道待实机日用） | `F-03.07`、`F-07.01`–`F-07.03`；[SharedSpacesPanel.tsx](../../apps/web/src/views/SharedSpacesPanel.tsx)、[ConnectorsMcpPanel.tsx](../../apps/web/src/views/ConnectorsMcpPanel.tsx) |
| **内核、密钥、主权策略与数据主权** | 冻结 `kernel-v0.1.1`、凭据库与误贴拦阻、隐私与设备中心、费用账本与全局预算上限、**`v0.5.9` 持久化执行策略热开关 + O(1) `/api/health`**、一键加密备份/恢复/开放导出 | 后端/CLI + `@silan/web` 已合入 `main`（`ExecutionPolicySettingsCard`、`VaultBudgetSettingsPanel`、`BackupPrivacySettingsPanel`） | `F-08.01`–`F-08.07`；[ExecutionPolicySettingsCard.tsx](../../apps/web/src/views/ExecutionPolicySettingsCard.tsx)、[KERNEL_LIMITS.md](../architecture/KERNEL_LIMITS.md) |
| **无边画布、`SurfaceSpec` 与官网** | `.canvas` 导入导出、封装于 `@silan/ui` 的 `InfiniteCanvas`（`@xyflow/react`）、8 原语 `SurfaceSpecV1`（`SurfaceSpecRunner`）、Today 钉选小组件；独立双语官网 `apps/website`（`silan.io` / `silan.io/en`） | 后端 + `@silan/ui` + `@silan/web` + `apps/website` 均已合入 `main` | `F-01.06` `[~]`；[CanvasWorkspaceView.tsx](../../apps/web/src/views/CanvasWorkspaceView.tsx)、[SurfaceSpecRunner.tsx](../../apps/web/src/views/SurfaceSpecRunner.tsx) |

---

## 3. 当前核心限制与已复现断点

以下逐项列出已由**隔离实测**或**源码审计**证实的限制，确保不会将“局部存在”误判为“旅程可用”。

### 3.1 交接回执、笔记保真与续跑断点

`930c732` **历史基线**的 4 处 A1 断点详见[验收基线](../architecture/ROADMAP.md#a1-验收基线)。后端事件与恢复契约继续独立保留；`fd0f6d0` 旧 Web 层修复与未提交 Web 改动均已随旧前端退役，仅作历史参考与新前端验收门槛：

1. **A1 `930c732` 历史断点（后端事件保留，旧 Web 层已随 `fd0f6d0` 退役）**：
   - **批改回执误报（验收门槛保留）**：`fd0f6d0` 旧 Web 曾通过 [s2ResumeOutcome.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2ResumeOutcome.ts#L654) 与 [useS2Decision.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useS2Decision.ts#L562) 拆开“已发生动作”与“后续任务”、共享单次决定并区分 `409`/`410`（历史测试 [a1-receipts.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts) 7/7，已退役、不得冒绿）。
   - **相邻保存降级 `surface` 与并发重放误删（验收门槛保留）**：`fd0f6d0` 旧 Web 曾通过 [noteBlockAdapter.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L70) 与 [noteConflictReplay.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteConflictReplay.ts#L275) 保真 `surface` 块与并发三方保护（历史测试 [a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts) 6/6，已退役）。
   - **交回原笔记事件广播（后端有效，UI 已接新前端）**：[note-events.ts#L203](../../apps/daemon/src/s2/note-events.ts#L203) 已在直写、批写与实际恢复后发出真实版本 `note.updated`（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4），新前端 `useWorkspaceRealtime` 已订阅多画布/笔记联动；真实云模型 14 天主力日用持续观察。
2. **A2 个人单暂停批次恢复（后端隔离验收保留，旧 Web 入口已退役）**：本人非匿名身份在活跃个人空间由主智能体触发的单 `files_patch_batch` 暂停点，已通过只读 `GET /api/spaces/:id/turns?conversationId=...&includeRecovery=1`（[conversations.ts#L122](../../apps/daemon/src/routes/conversations.ts#L122) → [turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60)）在隔离 daemon 验通只读找回、一次确认提交与原地回写完整正文（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts) 4/4；旧 Web 历史单测 [Web a2-turn-recovery.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts) 5/5 已退役）。**仍存限制**：默认只处理本次确认。显式选择 `continueRun: true` 后，[续跑模型可见本任务的审批附言](../architecture/BACKEND_REVIEW_2026-12-28.md#s2-resume)，附言不增加授权；A2 排除 `mcp_effect`、Bot、共享/归档空间与跨标签未发起方正文实时推送；真实付款/订阅确认流未建（`F-01.08` `[~]`）。
3. **A3-2 后台离页执行、主动停止与重启对账（生产默认关闭；后端隔离验收保留，旧 Web 入口已退役）**：
   - **生产默认未改**：[index.ts#L287](../../apps/daemon/src/index.ts#L287) 维持冷启动默认 `enableDetachedRuns=false`（零存量库 `ALTER TABLE`，未启用时传新字段返 `501`；`v0.5.9` 起可在应用内经 `PUT /api/settings/execution-policy` 由主权人类一键持久化热启/热停）。
   - **隔离验收（仅临时测试配置 `enableDetachedRuns=true` + 模拟模型与 4 篇合成稿 + 本地受限工具）**：后端定向测试保留有效（[a3-detached-runs.test.ts](../../tests/a3-detached-runs.test.ts)、[a3-stop-run.test.ts](../../tests/a3-stop-run.test.ts)、[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts)），覆盖断连后台续跑、短期凭证/`finite` 到期重验、双 OS 进程 `SIGKILL` 重启对账（收敛为 `interrupted(daemon_restart)` 且**不自动继续**、零假对话）、未知效果禁重放及运行中目录撤权；`fd0f6d0` 旧 Web 离页/停止与终态通知补修仅作历史记录（[a3-detach-stop.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-detach-stop.test.ts)、[detachedRunSync.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/detachedRunSync.ts)，已随旧 Web 退役）。
   - **未测与不承诺项**：不承诺崩溃自动续跑、真模型 A3、通用外网或通用宿主终端；`files_patch_batch` 写盘中段或 `bwrap` 运行中对 daemon 发 `SIGKILL` 孤儿核对、缺 `bwrap` 降级、两台真机、新前端体验、真实验用与默认开关切换均未验收。
4. **A4 第一战役产品闭环未走通、后端事实保留与外部实测边界**：
   - **产品缺口**：A1–A3 仅完成隔离验收，第一战役产品尚未走通；旧前端清空重来后，A4 的正常界面闭环（「交代 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」，覆盖 **Lev 研究**与**编辑/店主**两类旅程，不得靠部署者塞资料）须待按[设计系统](../design/DESIGN_SYSTEM.md)建成新前端组件与界面后验收。
   - **本地未发布后端事实（与生产 `fd0f6d0` 分离，未整体签字；未提交 Web 改动已全部视为退役）**：**保留 A4 后端单笔记原件回执数据事实**——真实 daemon 与本地脚本模型定向通过 A4 后端 **4/4** 与 A2 后端 **4/4**，默认同步路径下同主体/空间/回合 `continueRun: true` 审批续跑已可跨刷新/重启保留前段已提交与续跑新添原笔记引用（不恢复旧暂停或拒绝态），但仅限默认同步路径，**A3 离页续跑与云模型未覆盖**且手改后重读为脚本夹具；此前未提交的 A4 Web 纯映射与 Web 单测（含原 A4 Web 4/4、A2 Web 5/5）均已随旧 Web 全部视为退役，不得冒绿。
   - **外部实测记录（《Silan 综合测试报告（2026-12-23）》，`fd0f6d0` 第 3–6 页）**：隔离真实 `gpt-6-luna` + 旧 `TrustCell` 路径下，`TC-E/F/G` 实测批改批准/拒绝/撤销、外部冲突指导重读合并，以及重启后同会话 6 轮（第 3 轮漏一文件、第 5 轮补齐）；当时旧 Web 单测 `190/190`（现旧 Web 已退役），且 `TC-J01` Web 受阻。**上述仅记为外部实测，不能推论真模型 A3、崩溃自动续跑或生产 UI 已走通**。

### 3.2 授权策略与运行时边界限制（`F-01.07` 仍为 `[~]`）

- **生产默认未切至 Default B**：[默认授权模式](../../apps/daemon/src/index.ts#L295) 维持冷启动默认 `authorizationMode="legacy_trust_cell"`（零存量库迁移，支持应用内通过 `PUT /api/settings/execution-policy` 持久化热切至 `explicit_default_b` 及原子撤权回退）；未授权对照 [authorization-journey.test.ts](../../tests/authorization-journey.test.ts) 保持新个人空间单文件 `5/6`、双文件 `6/6` 批暂停且撤回保留手改。
- **A3-1 隔离验收现状（仅临时测试配置 `explicit_default_b` 生效，后端保留、旧 Web 已退役，默认未切换）**：保持正常聊天交代、对话内按需简短确认卡（非设置页流程）、单次不晋级、持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期 `finite` 优先，严禁缺字段/旧记录升永久与永久执行凭证）的产品语义与后端护栏。后端定向单测保留有效（[a3-once.test.ts](../../tests/a3-once.test.ts)、[a3-workspace-grants.test.ts](../../tests/a3-workspace-grants.test.ts)）；`fd0f6d0` 旧 Web 确认卡单测与浏览器连续链（[a3-once-confirm.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-once-confirm.test.ts)、C1/C3 同浏览器双页）仅作历史证据，已随旧 Web 退役。**因仅限隔离验收、生产默认维持 `legacy_trust_cell`、旧 Web 已退役且未验真实云模型与 `finite` 端到端界面，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]` 部分交付**。
- **其余运行时与跨源限制（`BE-W1` 隔离确定性收口与仍未测边界，详据见[架构取舍](../architecture/ARCHITECTURE.md#35-短期授权续租与撤权)）**：
  - `TrustCell` 冻结/撤权（[routes/trust-cells.ts](../../apps/daemon/src/routes/trust-cells.ts)）已于 `BE-W1` 接入按 `activeMountRoots` 单目录精确中止（含 `legacy_trust_cell` 范围上报与未上报目录 fail-closed 中止）；
  - S2 污点传播已于 `BE-W1` 升级为 Ring-1.5 二维正交积格（[s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) + [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts)，0 改 Ring-1），覆盖外部工具报错信道与 `space_private` 远程只读 MCP 强制 2PC + `egress_log`（真实云模型日常误打断率待真机验收）；
  - **敏感信息防护与受控网关校验（`BE-W1` 已双签收口）**：已抽离统一 `inspectSensitiveWritePayload`（[sensitive-write-guard.ts](../../apps/daemon/src/security/sensitive-write-guard.ts)，真实 `OutboundLeakFirewall` + 窄 `sk-`），全路径覆盖 `memory`、`notes`（含 `sourceRef`）、`clipper`（`beforePersist` 落库前 0 字节阻断）、`executor_output`（含 `/resume` 续跑回复）、`export` 与 `PUT /api/settings/model` 网关 URL/label 密检；
  - 分区内存 KEK 24h 续租已于 `BE-W1` 落地可控时钟复现、`renewUnlockedKeks` 活跃续租、锁屏/`sessionUnlocked: false` 立即 `lock()` 清零及替换旧 32B 缓冲立即零化，于 `BE-W4` 在生产 `createDaemon` 挂载默认 6h `.unref()` 自动续期定时器（锁屏/关停即停，[kek-manager.ts](../../packages/secrets/src/kek-manager.ts)，0 改 Ring-0），并于 `BE-W6` 补齐 `v0.6` 桌面安全桥接（`POST /api/system/lock` 即时同步零化 KEK + 中止活跃运行 + 落库广播单调 `"system.locked"` 事件，及 `GET /api/system/tray-summary`，[system-desktop.ts](../../apps/daemon/src/routes/system-desktop.ts)；真实 24h 连续驻留与 OS 原生锁屏事件接入待 `v0.6` `Tauri v2` 桌面壳验证）；
  - Ring-0 全局 `authority_epoch` / `compartment_epoch` 仍保持冻结不变；跨 Space 彻底遗忘已于 `BE-W1` 落地统一 `ShredParticipant` 注册表（[shred-participants.ts](../../apps/daemon/src/services/shred-participants.ts)），确定性覆盖存活空间派生 `chat_turns`/FTS、跨区 S2 轨迹/快照、`derived_from` 记忆/向量、画布拷贝文本、`active_work`、`outbox` 与 Brain 原生会话文件 0 字节清理及防自删后置墓碑（全部 5 条 shred 路由）。

### 3.3 长期理解与跨对话接续限制（`B` 组）

- **B1 跨执行器连续性后端五执行器全家族确定性闭环已合入（真实多模型与 B2 长期判断另验）**：外部实测 `TC-H`（`fd0f6d0`）曾显示跨执行器历史标记未命中与 `Codex → Codex` 失败。`BE-W1` + `BE-W5 @ 2d381db` 已打通 `S2 ↔ Pi ↔ Codex ↔ Claude Code ↔ ACP` 五执行器全家族 Brain 原生会话槽位（解耦 `botCompartmentId`）、`historyWatermark` 跨执行器精确增量历史、领域中立 `active-work` 持久化、Space Forget 0 字节会话清理以及委派深度硬锁 `1` / 原话附尾 / `>4k` 截断 / 可选 90/10 配模（单任务 `K=1` 强制直连，默认关闭）（[b1-brain-sessions-active-work.test.ts](../../tests/b1-brain-sessions-active-work.test.ts)、[b1-delegation-guards.test.ts](../../tests/b1-delegation-guards.test.ts)、[be-w5-executors-remote-gate.test.ts](../../tests/be-w5-executors-remote-gate.test.ts)）；真实多模型语义长程接续与下述 **B2 跨模型长期判断** 仍分开验收。
- **B2 长期判断与 SEAMS P0–P4 已完成核心闭环（长周期日用待验）**：[MEMORY_RSI_PLAN.md](../architecture/MEMORY_RSI_PLAN.md) 已完成聊天回合零正则纯语义后台提炼（`planB2PostTurnDistillation` 兜底已移除）、三层渐进式披露索引、多说话人归属与结构化溯源撤回级联、SEAMS 自主起草/三任务重放/冲突与老化治理及跨模型族运行态退化隔离（`gemini-pro-latest` ↔ `gemma-4-26b-a4b-it` / `gemini-3.5-flash-lite` 实测通过）。跨 14 天自然老化与多人共享空间公共事项裁决留待 `v0.6` 实机日用。
- **认知与展示入口现状**：普通对话装配（`routes/runtime.ts`）已接入 `activeBlockers`；`F-02.07` 空闲整理、`F-02.08` 三类安静边注、`F-02.04` 跨空间结构联想、`F-02.09` 周期复盘、`F-01.02` 文件夹破冰与 `F-01.09` 偏好校准均已随 `@silan/web` Wave 3/4 接入 `SpaceCognitionDrawer` 与实验室模式，待真实云模型 14 天主力日用验收。

### 3.4 个人软件（App / 画布 / `SurfaceSpec`）限制（`C` 组）

- **后端 `BE-W3 @ 2185432` 与前端 `FE-W3a` + `FE-W3b @ ef6eecf` 确定性闭环均已双签/终审合入，待真实云模型与真机离网日用验收**：`/api/canvases`、`/api/surfaces/validate`、`/api/surfaces/evolve`、`/api/today/widgets`、`/api/shared-spaces/:id/withdraw-share`、`/api/wiki` 与 `/api/today/note/:date` 均已由 `BE-W3` 后端与 `FE-W3a/W3b` 前端全量贯通（`apps/web` `test:daemon:w3b` 4/4 + `test:ui` 24/24 PASS，含懒加载 `@xyflow/react@13.1.0` 无边画布与 `.canvas` 导入导出、C1 三层演进、Today 持久化钉选小组件与共享撤回）；[surface-evolution.ts](../../packages/notes/src/surface-evolution.ts) 与 [w3b-personal-software-c1.test.ts](../../tests/w3b-personal-software-c1.test.ts) / [quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts) 已验通三层分离（规则更新不覆盖历史报价 240/360/375 与人工单价、零 `eval`、演化不扩权）。**仍未测边界**：真实云模型下的离网重开与 14 天日常自用及线上 staging 切流。

### 3.5 多端、连接器、执行底座与正式交付限制

**2026-12-29 · 存算分离。** [智能体跨节点工具、本机专属围栏、主端零原件留存与受控写回](../architecture/BACKEND_REVIEW_2026-12-28.md#staged-space-inputs)及 [EasyTier 异构双物理机跨网实测](../architecture/BACKEND_REVIEW_2026-12-28.md#easytier-dual-machine-p1)（`levps` `linux/arm64` ↔ `Kyonas` `linux/x64`）已通过：覆盖无挂载节点隔离、同版换节点复算、手改旧版拦截、75,000 行流式任务在途撤权中止、迟到签名结果拒收、本人 `/adopt` 及 `node_adopt_proposal` 受控写回（采纳前手改保护、主端本地挂载 `local_mount` 一键冲突安全撤回、并发重复采纳互斥 `409 AdoptionInProgress`）、`localOnlyPaths` 单文件/目录本机专属硬拦（`403 SourcePinnedLocalOnly`）、主端中转后安全清零完整原件副本（远端存储节点本地保存 `0600` 加密 `writeback-preimages`，跨设备远端一键 `/undo` 与空间 `Forget` 跨机遗忘清理协议留待后续协议波次）、`<= 4 MiB` 二进制原件核验与远端存储 `diff_files`。仅不受空间限制的本人身份可批准跨节点原件外发与采纳写回；`> 4 MiB` 大体积二进制分片流式写回与新前端跨设备派发界面留待后续波次。

- **多机执行节点与轻待命中继（后端 `BE-W3 @ 2185432`、P1 独立存储交接/写回与 EasyTier 双物理机 CLI/协议实测已通过，手机/Web 跨公网界面联调待验，`F-06.06` / `F-04.06` 保持 `[~]`）**：`BE-W3` 已落地盲中继单活 `primary_host` 接管显式 `replaced`（close `4001`）与离线盲密 `STANDBY_MESSAGE`/`STANDBY_STOP`/`STANDBY_ACK`（[standby-relay.ts](../../packages/ports/src/relay/standby-relay.ts)）、节点持久化单调守卫与新令牌撤租（[node-monotone-state.ts](../../packages/ports/src/nodes/node-monotone-state.ts)、[node-worker.ts](../../packages/ports/src/nodes/node-worker.ts)）、沙箱真实产物执行器 [sandboxed-artifact-handler.ts](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts) 及版本化交接与受控采纳（[node-storage-handoff.ts](../../apps/daemon/src/services/node-storage-handoff.ts)、[node-staged-adoption.ts](../../apps/daemon/src/services/node-staged-adoption.ts)、[run-dual-machine-p1.ts](../../evals/device-journey/run-dual-machine-p1.ts)），`FE-W3b` 已完成跨设备待命接力与节点掌控前端接入。**仍未测边界**：手机端与新前端界面跨公网多日驻留接管及二进制大文件写回尚未实测。
- **移动端与输入法（`F-04.02`–`F-04.05` `[~]`）**：`silan-ime` 独立仓（M1–M4）与 daemon 配对/SSE 接口就绪，Android M5 真机联调未做；`FE-W3b @ ef6eecf` 已补齐 Mobile PWA `manifest.webmanifest`（Vite 插件生成）与多模态附件解析上传，跨设备长任务手机真机续办验收留待真机实测。
- **连接器、多模态、支付确认流与升级快照回退（后端 `BE-W3 @ 2185432` 与前端 `FE-W3b @ ef6eecf` 隔离闭环均已合入，真渠道与桌面安装包未验，`F-03.01` / `F-03.06` / `F-01.08` 保持 `[~]`）**：`BE-W3` 已落地压缩 FlateDecode/UTF-16BE/扫描 PDF 解析（[multimodal.ts](../../packages/ports/src/model/multimodal.ts)）与零依赖 OOXML `.xlsx` 原生读写（[spreadsheet-port.ts](../../packages/ports/src/model/spreadsheet-port.ts)，全文件正则严格 $O(N)$ 防 DoS/炸弹）、邮件草稿 `/preview`（真实 `OutboundLeakFirewall` 脱敏与发前复检）与 `/cancel`、强制本人主权付款/订阅/提预算 Ring-0 `irreversible` 2PC 确认流（[payment-approval.ts](../../apps/daemon/src/connectors/payment-approval.ts)，跨午夜/跨月原子锁、零预授权钱包）以及升级前 SQLite/secrets 原子快照与全量 pre-flight 防半回滚自动回退（[upgrade-snapshot.ts](../../packages/ports/src/backup/upgrade-snapshot.ts)）（[w3c-multimodal-email-payment-upgrade.test.ts](../../tests/w3c-multimodal-email-payment-upgrade.test.ts)、[be-w3-r1-hardening.test.ts](../../tests/be-w3-r1-hardening.test.ts)），`FE-W3b` 已完成多模态附件上传、邮件草稿发前预览/脱敏/取消、付款 2PC 本人确认与 402 限额诚实提示及原子升级前快照回退 UI 接线。**仍未测边界**：`BE-W5` 已补齐 S2 挂载目录原生 PDF/`.xlsx` 双向工具流与可撤回批次（[office-document-tools.ts](../../apps/daemon/src/s2/office-document-tools.ts)）以及开箱可用 `AsrProvider`（[asr-providers.ts](../../packages/ports/src/audio/asr-providers.ts)，OpenAI 兼容 Vault Key + 本机 `whisper.cpp`，未配诚实报 `503 asr_unconfigured`）与语音成动态笔记/承诺闭环（[be-w5-s2-office-asr.test.ts](../../tests/be-w5-s2-office-asr.test.ts)），真实云 ASR / 本机 whisper 实测、真实 SMTP 外发核对、真实支付渠道与桌面升级安装包实测均待真机 / `v0.6` 验收。
- **执行组件已做隔离实验**。三方案本地对照实验覆盖 S2、Pi Env 与 Pi Durable 1.11.0 的本地进程与故障样例；扩展逻辑只在实验中验证，两个候选包都未接入生产。
- **线上发布、CI 与必要治理边界**：零云端密钥 Staging 安全发布脚本 [deploy-staging.sh](../../scripts/deploy-staging.sh) 与 [RELEASE.md](../RELEASE.md) 已落地，且 `apps/web/vite.config.ts` 已对齐输出至 `apps/web/dist/`，与 `deploy-staging.sh` 及 `:4731` 切流闭环一致（安全冷启动默认策略仍保持 `legacy_trust_cell` + `enableDetachedRuns=false`）。`.github/workflows/ci.yml` 的 `verify-frontend` 已清理过时 `apps/ui-docs` 步骤，完整覆盖 `packages/ui`、`apps/web` 与双语官网 `apps/website` 三端自动安装、类型检查、单测与构建。后端全路径敏感信息防护、受控网关校验、二维正交污点、KEK 24h 续租、受控 Harness 六条护栏、支付 2PC 与 Space/Bot 0 字节物理彻底遗忘均已合入主干（详见 §3.2），真实 24h 连续驻留与真模型长程日用留待 `v0.6`。
- **另行验收。** 新客户端、桌面安装包、两台物理设备跨网、真实外部渠道、生产切换与长期日用按[路线图](../architecture/ROADMAP.md#direction-review)推进。

---

## 4. 现行验证证据与未测范围（2026-12-31 · `main @ v0.5.9`）

| 证据级别 | 已核验事实 | 严格边界（禁止外推） |
| --- | --- | --- |
| 视觉与设计门禁 | 根目录 [`DESIGN.md`](../../DESIGN.md) 与 [`docs/design/ui-manifest.json`](../design/ui-manifest.json)（Gate v2：`schemaVersion=2, assets=6, tokens=177, components=37`）全通；`impeccable detect` 0 警告；无头 Chromium 五视口亮暗双态实拍 0 PageError / 0 Console Error / 0 水平溢出；零画质降级拆包将主入口从 `1,577 KB gzip` 降至 `378 KB gzip` | Staging（`:4731`）与单测通过不代替 14 天真人连续日用与公网 `app.silan.io` 正式切流 |
| 确定性测试 | **根目录全量 `npm test` `762/762` PASS（145 份测试文件，0 fail）+ `npm run eval:v02` + `@silan/ui` `31/31` PASS + `@silan/web` `91/91` PASS（12 个测试文件，构建至 `apps/web/dist/`）+ `@silan/website` 构建与类型检查 `0` 错误** + `tsc --noEmit` + `typecheck:contracts-browser`（`128` 事件）+ `generate-ui-manifest.ts --check` + `test:boundary` + `tests/documentation.test.ts`（24 篇文档）+ 全部 `v0.5.8`（P0–P4）、`v0.5.9`、`CLOUD-CONNECT-1` 与 `NPM-RELEASE-1` 回归套件全绿 | 确定性单测以脚本模型或受限子进程为主；不代替真实云模型 14 天日用、真实邮件/付款/ASR 渠道、Android M5 真机联调或桌面薄壳打包验收 |
| 真实运行与真模型 | ① 本机 New API 真模型（`gemini-helium` / `gemini-pro-latest` / `gemma-4-26b-a4b-it` / `gemini-3.5-flash-lite`）实测通过 P0 v2 `2/2`、P1 三层渐进式披露、P2/P2.5/P3/P4 自主起草与跨模型族退化隔离；② EasyTier 双物理机（`levps` ↔ `Kyonas`）存算分离实测 `9/9` 通过；③ `:4731` Staging 通过 `scripts/deploy-staging.sh` 7 库 `VACUUM INTO` 备份并正式切流运行（`GET /health` + `GET /api/auth/methods` 实测 200 OK）；④ 公网 `silan.io` / `clerk.silan.io` / `relay.silan.io` 实探连通 | 公网 `app.silan.io` 仍运行旧版，npm `@eremion/silan@next` 待配置 `NPM_TOKEN` 后发版；真机跨公网多日驻留、24h KEK 实跑、桌面安装包与 14 天主力日用留待 `v0.6` |

**本轮验收**　见[默认入口断点与复现条件](../architecture/BACKEND_REVIEW_2026-12-28.md#s2-continuity)。历史测试通过的数量不可直接套用到当前工作树。
