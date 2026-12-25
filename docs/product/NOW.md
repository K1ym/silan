# Silan 当前可用能力与限制（NOW）

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](JOURNEYS.md) · [路线图](../architecture/ROADMAP.md#direction-review) · [架构取舍](../architecture/ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

核验台账：[功能地图](../architecture/FEATURE_MAP.md) · [内核边界](../architecture/KERNEL_LIMITS.md) · [设计系统](../design/DESIGN_SYSTEM.md) · [发布与 CI](../RELEASE.md) · [演进实施计划](../plans/silan-evolution-plan.md) · [2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md) · [交接复现页](../plans/agentic-os.md) · [授权基线](../plans/authorization-journey.md)

**2026-12-25 · 工作树 `origin/main @ d56f724`（Gate G1 正式收官；已部署 `fd0f6d0` 不动，生产策略未切；`BE-W1` L2 双签 + `FE-W1a/b/c` 全量合入，前端 `46/46` + `28/28`、根目录 `480/480` 全绿）**　`fd0f6d0` 线上已部署版本保持不动（仅健康与静态资源通过，**无线上登录日用验收**），生产默认维持 `authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`（0 Outbox DDL / 0 timer）、零存量迁移。工作树在旧前端退役（保留 6 个独立 Logo）基础上，已合入：**G1 共享契约冻结（`b243fd7`，`@silan/contracts` 浏览器安全门禁、`DAEMON_EVENT_TYPES = 122`）**、**七层[设计系统](../design/DESIGN_SYSTEM.md)门禁 v2（`526b9ae`，`schemaVersion: 2`，`oxc-parser` + `postcss` AST）**、**前端选型 `AAAAA` 与阶段 `1a–4` 全部定稿**（含阶段 4 [交互模式](../design/patterns/README.md) `#P1–#P4 = AAAA`）、**`FE-W1a/b/c` 全量基建**（`apps/web` 9 规则纯 TS `ThreadStateLedger` `28/28`，不覆盖 `apps/web/dist`；`packages/ui` `231` Tokens / `35` 真实组件含 `ai` 12 组件与 `399eae5` 1:1 大厂 P0–P2 精修 `46/46`；`apps/ui-docs` Vite 8 零业务 Studio）以及**后端 `BE-W1`（独立代码与 L2 安全双签 `APPROVE`、0 改 Ring-0/1）**——补齐 A4 离页原件回执/延迟快照/批准附言/手改增量/`C-3` 原位改期、A3 Outbox 连续前缀单调水位线、B1 `S2 ↔ Pi ↔ Codex` 会话槽位/`active-work`/委派硬边界、Ring-1.5 二维正交污点、全路径真实 `OutboundLeakFirewall`、KEK 24h 可控时钟续租与 RAM 清零、跨区派生彻底遗忘与 [REGRESSION_INDEX.md](../architecture/REGRESSION_INDEX.md)；CI `.github/workflows/ci.yml` `verify-frontend` 三端自动执行，[scripts/deploy-staging.sh](../../scripts/deploy-staging.sh) 已落地。当前 **`BE-W2`、`FE-W1d`（`packages/ui/src/patterns/` 实装）与阶段 5 主窗口设计**并行推进；**生产 Web 页面（`FE-W2`）仍未实现**，旧 Web 测试与回归不得冒绿。优先级见[路线图](../architecture/ROADMAP.md#direction-review)。

---

## 1. 一句话现状与功能地图口径

- [功能地图](../architecture/FEATURE_MAP.md)按入口记录交付、部分交付、待建和数据门控。查具体编号时同时看最后一列证据（其中 Web 交付记录属 `fd0f6d0` 历史交付面，当前工作树仅后端/CLI 独立有效）。
- 后端本地笔记、挂载文件批改、检索、画布与存储/接口能力保持独立有效。`fd0f6d0` 已部署版本保持不动（仅健康及静态资源通过，无线上登录日用验收），生产策略未切（仍维持 `legacy_trust_cell` / `enableDetachedRuns=false`、零存量迁移）；**Gate G1 已于 `d56f724` 正式收官**——工作树新前端基建已全量合入 Gate v2 与 `FE-W1a/b/c`（`231` Tokens / `35` 组件 + `399eae5` 1:1 精修，前端 `46/46` + `28/28` 全绿）及阶段 4 `patterns` 定稿（`AAAA`），**后端 `BE-W1` 已完成全量集成与 L2 双签合入（根目录 `480/480` 全绿）**：补齐 A4 离页续跑原件回执/Outbox 水位线/延迟快照/批准附言/`C-3` 卡内原位改期、B1 `S2 ↔ Pi ↔ Codex` 会话槽位/`active-work`/委派硬边界、二维正交污点、全路径真实 `OutboundLeakFirewall`、KEK 24h 续租与 RAM 清零及跨 Space 派生彻底遗忘；当前 `BE-W2`、`FE-W1d`（`patterns` 实装）与阶段 5 主窗口设计并行推进中，但生产 Web 页面（`FE-W2`）尚未建、A1–A3 仍仅隔离验收、**第一战役产品尚未走通**；真模型 A3、通用外网/宿主终端、B3 两台真机、崩溃自动续跑、`FE-W2` 新前端界面与线上日用均未验收，生产仍不能承诺离页后继续或自动沿用最新手改。
- [Default B 与钱包边界](../PRODUCT_DIRECTION.md#方向与边界)中，正常聊天交代、对话内按需确认（非设置页流程）、持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期优先）已定方向并完成后端隔离落地；代码已随 `fd0f6d0` 上线，但生产默认策略仍维持 `legacy_trust_cell`，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]`（旧确认卡原型已退役，未来视觉须按[设计系统](../design/DESIGN_SYSTEM.md)做原型评审并获 Lev 批准）。钱包与预授权额度尚属提议。

---

## 2. 当前已验证可用的能力（区分交付面）

以下只列已在源码与确定性测试中核验的能力，明确区分**后端 / CLI / 存储层（当前工作树独立有效）**与 **`fd0f6d0` 历史 Web 交付面（工作树旧前端已退役、新前端待建，旧 Web 回归不得冒绿）**：

| 能力面 | 今日可用范围 | 交付层级 | 对应功能与源码依据 |
| --- | --- | --- | --- |
| **冷启动、空间与基础工作区** | 本机模型探测与引导、空间建/管/归档、`Today` V1 基础工作面（条件披露、今日随手记、已连 CalDAV 日历读取）、390px 响应式布局、全域 `Cmd+K`（SQLite CJK Trigram FTS5） | 后端/CLI 有效；Web 属 `fd0f6d0` 历史（工作树已退役） | `F-01.01`、`F-01.03`、`F-01.04`、`F-03.03`；[TodayWorkspace.tsx（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/today/TodayWorkspace.tsx)、[FolderWorkbench.tsx（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/FolderWorkbench.tsx) |
| **动态笔记原位编辑** | 后端 `baseRevision` 乐观锁、人工段落保护（拒绝智能体静默覆盖人写块）、双向 Markdown 导入导出与 `note.updated` 广播；`fd0f6d0` 旧 Web 曾含 Tiptap v3 编辑与 A1 保真/三方冲突单测 | 后端/存储有效；旧 Web 编辑器已退役，新前端交回与直达入口待建 | `F-01.06` `[~]`、`F-02.08` `[~]`；[edits.ts](../../packages/notes/src/edits.ts#L95)、[DynamicNoteEditor.tsx（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/DynamicNoteEditor.tsx) |
| **记忆治理、判断史与归档** | 五作用域白盒记忆与最小披露、判断史与前提翻案自动作废旧审批、归档降权与按需唤醒；后端另已落盘混合检索、无损历史检索（`W2.5`）、后台 `MemCell` 提炼与个人 Wiki 编译 | 后端/CLI 有效（Wiki 与混合检索接口仅后端/CLI；旧 Web 视图已退役） | `F-02.03`、`F-02.05`、`F-02.06`；[wiki.ts](../../apps/daemon/src/routes/wiki.ts#L80)、[memory-wiki.ts](../../apps/daemon/src/services/memory-wiki.ts#L554) |
| **模型路由、协作者与隔离执行** | 多供应商中立路由（`@earendil-works/pi-ai`）、轻轮次低延迟护栏、一等协作者（Bot 主页与空间 `@` 召唤）、跨窗契约漂移提示、假设树重规划、内核级洁净室盲审（`sealed_runs`）、代码空间按需辅助与 4 类外部执行器混编（Codex/Claude/Pi/ACP + Linux `bwrap`）、对外受控 Memory MCP | 后端/CLI 有效（B1 跨执行器接续与 B2 跨模型长期判断另验；旧 Web 已退役） | `F-05.01`–`F-05.02`、`F-05.04`–`F-05.08`、`F-06.03`、`F-06.05`、`F-06.07`；[model-port.ts](../../packages/ports/src/model/model-port.ts)、[s2-adapter.ts](../../packages/ports/src/executor/s2-adapter.ts#L66) |
| **承诺、流程与小团队共享空间** | 单人态双向承诺账本（我来跟进 / 对方跟进）、Playbook V2、3–5 人共享空间（共享/私有硬隔离 + E2EE 信封 + 四态遗忘）、MCP 连接器读直通/写确认 | 后端/CLI 有效（跨用户联邦协作属 `v1.0`；旧 Web 已退役） | `F-03.07`、`F-07.01`–`F-07.03`；[shared-spaces.ts](../../apps/daemon/src/routes/shared-spaces.ts#L52)、[playbooks.ts](../../apps/daemon/src/routes/playbooks.ts) |
| **内核、密钥、隐私与数据主权** | 冻结 `kernel-v0.1.1`、凭据库加密、误贴密钥拦阻与清扫、隐私与权限审计中心、费用账本与花费上限、本地离线降级、一键加密备份/换机恢复/开放导出 | 后端/CLI 有效（`F-08` 后端护栏完整；未登记敏感样本缺口、跨源遗忘补缺与 KEK 24h 限制见 §3.2；旧 Web 界面已退役） | `F-08.01`–`F-08.07`；[KERNEL_LIMITS.md](../architecture/KERNEL_LIMITS.md) |
| **无边画布、`SurfaceSpec` 与今日接口** | `.canvas`（Obsidian JSON Canvas 1.0）导入导出、人工节点保护、8 原语 `SurfaceSpecV1` 与 [内置公式解析与校验](../../packages/contracts/src/v055-surface-formula.ts)、`/api/today/note/:date` 与多空间挂载路由 | **仅后端存储与 HTTP 路由就绪**（前端未接线） | `F-01.06` `[~]`；[canvases.ts](../../apps/daemon/src/routes/canvases.ts#L285)、[today.ts](../../apps/daemon/src/routes/today.ts#L152) |
| **新前端基建、组件库与设计工作室（`FE-W1a/b/c` 已全量合入 `d56f724` · Gate G1 收官）** | 七层[设计系统](../design/DESIGN_SYSTEM.md)门禁 v2（`docs/design/ui-manifest.json` `schemaVersion: 2`，`oxc-parser` + `postcss` AST）已运行于真实代码：保留 6 个独立 Logo，阶段 `1a–4` 全部定稿（7 项基础 + 阶段 2 `AAAA` + 阶段 3 `ai` `AAAA` + 阶段 4 `patterns` `AAAA` + 技术栈 `AAAAA`）；`FE-W1a` 在 `apps/web` 落地零框架纯 TS 9 规则 `ThreadStateLedger`（`28/28`，不覆盖 `apps/web/dist`），`FE-W1b/W1c` 在 `packages/ui` 落地 `231` Tokens / `35` 真实组件（含 `ai` 12 组件与 `399eae5` 1:1 精修，`46/46`）并在 `apps/ui-docs` 落地 Vite 8 零业务 Studio 全量展示；`FE-W1d`（`patterns` 实装）与阶段 5 主窗口设计已启动，生产 Web 页面（`FE-W2`）待建 | **Gate G1 收官（`FE-W1a/b/c` 全部落地）**（三端 CI `verify-frontend` 自动运行；生产 Web 页面 `FE-W2` 未建，`fd0f6d0` 仅历史参考） | [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md)、[components/README.md](../design/components/README.md)、[ai/README.md](../design/ai/README.md)、[patterns/README.md](../design/patterns/README.md)、[ui-manifest.json](../design/ui-manifest.json)、[packages/ui/package.json](../../packages/ui/package.json)、[apps/web/package.json](../../apps/web/package.json)、[apps/ui-docs/package.json](../../apps/ui-docs/package.json) |

---

## 3. 当前核心限制与已复现断点

以下逐项列出已由**隔离实测**或**源码审计**证实的限制，确保不会将“局部存在”误判为“旅程可用”。

### 3.1 交接回执、笔记保真与续跑断点

[交接复现](../research/handoff.mjs)记录了 `930c732` **历史基线**的 4 处 A1 断点（见[验收基线](../architecture/ROADMAP.md#a1-验收基线)）。后端事件与恢复契约继续独立保留；`fd0f6d0` 旧 Web 层修复与未提交 Web 改动均已随旧前端退役，仅作历史参考与新前端验收门槛：

1. **A1 `930c732` 历史断点（后端事件保留，旧 Web 层已随 `fd0f6d0` 退役）**：
   - **批改回执误报（验收门槛保留）**：`fd0f6d0` 旧 Web 曾通过 [s2ResumeOutcome.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2ResumeOutcome.ts#L654) 与 [useS2Decision.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useS2Decision.ts#L562) 拆开“已发生动作”与“后续任务”、共享单次决定并区分 `409`/`410`（历史测试 [a1-receipts.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts) 7/7，已退役、不得冒绿）。
   - **相邻保存降级 `surface` 与并发重放误删（验收门槛保留）**：`fd0f6d0` 旧 Web 曾通过 [noteBlockAdapter.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L70) 与 [noteConflictReplay.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteConflictReplay.ts#L275) 保真 `surface` 块与并发三方保护（历史测试 [a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts) 6/6，已退役）。
   - **交回原笔记事件广播（后端有效，UI 待新前端）**：[note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45) 已在直写、批写与实际恢复后发出真实版本 `note.updated`（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）。**仍存缺口**：旧 Web（含只读 [FilePreviewStage.tsx（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/workbench/FilePreviewStage.tsx#L28)）已退役，对话直达原笔记 UI、真实模型主动重读与新前端编辑器手改交回均待新前端建立后验收。
2. **A2 个人单暂停批次恢复（后端隔离验收保留，旧 Web 入口已退役）**：本人非匿名身份在活跃个人空间由主智能体触发的单 `files_patch_batch` 暂停点，已通过只读 `GET /api/spaces/:id/turns?conversationId=...&includeRecovery=1`（[conversations.ts#L122](../../apps/daemon/src/routes/conversations.ts#L122) → [turn-recovery.ts#L60](../../apps/daemon/src/s2/turn-recovery.ts#L60)）在隔离 daemon 验通只读找回、一次确认提交与原地回写完整正文（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts) 4/4；旧 Web 历史单测 [Web a2-turn-recovery.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts) 5/5 已退役）。**仍存限制**：默认 `continueRun: false`（[s2.ts#L42](../../apps/daemon/src/routes/s2.ts#L42)）与批准附言未透传续跑模型不变；A2 排除 `mcp_effect`、Bot、共享/归档空间与跨标签未发起方正文实时推送；真实付款/订阅确认流未建（`F-01.08` `[~]`）。
3. **A3-2 后台离页执行、主动停止与重启对账（生产默认关闭；后端隔离验收保留，旧 Web 入口已退役）**：
   - **生产默认未改**：[index.ts#L196](../../apps/daemon/src/index.ts#L196) 维持 `enableDetachedRuns=false`（零存量库 `ALTER TABLE`，未启用时传新字段返 `501`，默认同步流断 SSE 仍会中止请求）。
   - **隔离验收（仅临时测试配置 `enableDetachedRuns=true` + 模拟模型与 4 篇合成稿 + 本地受限工具）**：后端定向测试保留有效（[a3-detached-runs.test.ts](../../tests/a3-detached-runs.test.ts)、[a3-stop-run.test.ts](../../tests/a3-stop-run.test.ts)、[a3-detached-resume-e2e.test.ts](../../tests/a3-detached-resume-e2e.test.ts)），覆盖断连后台续跑、短期凭证/`finite` 到期重验、双 OS 进程 `SIGKILL` 重启对账（收敛为 `interrupted(daemon_restart)` 且**不自动继续**、零假对话）、未知效果禁重放及运行中目录撤权；`fd0f6d0` 旧 Web 离页/停止与终态通知补修仅作历史记录（[a3-detach-stop.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-detach-stop.test.ts)、[detachedRunSync.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/detachedRunSync.ts)，已随旧 Web 退役）。
   - **未测与不承诺项**：不承诺崩溃自动续跑、真模型 A3、通用外网或通用宿主终端；`files_patch_batch` 写盘中段或 `bwrap` 运行中对 daemon 发 `SIGKILL` 孤儿核对、缺 `bwrap` 降级、两台真机、新前端体验、真实验用与默认开关切换均未验收。
4. **A4 第一战役产品闭环未走通、后端事实保留与外部实测边界**：
   - **产品缺口**：A1–A3 仅完成隔离验收，第一战役产品尚未走通；旧前端清空重来后，A4 的正常界面闭环（「交代 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」，覆盖 **Lev 研究**与**编辑/店主**两类旅程，不得靠部署者塞资料）须待按[设计系统](../design/DESIGN_SYSTEM.md)建成新前端组件与界面后验收。
   - **本地未发布后端事实（与生产 `fd0f6d0` 分离，未整体签字；未提交 Web 改动已全部视为退役）**：**保留 A4 后端单笔记原件回执数据事实**——真实 daemon 与本地脚本模型定向通过 A4 后端 **4/4** 与 A2 后端 **4/4**，默认同步路径下同主体/空间/回合 `continueRun: true` 审批续跑已可跨刷新/重启保留前段已提交与续跑新添原笔记引用（不恢复旧暂停或拒绝态），但仅限默认同步路径，**A3 离页续跑与云模型未覆盖**且手改后重读为脚本夹具；此前未提交的 A4 Web 纯映射与 Web 单测（含原 A4 Web 4/4、A2 Web 5/5）均已随旧 Web 全部视为退役，不得冒绿。
   - **外部实测记录（《Silan 综合测试报告（2026-12-23）》，`fd0f6d0` 第 3–6 页）**：隔离真实 `gpt-6-luna` + 旧 `TrustCell` 路径下，`TC-E/F/G` 实测批改批准/拒绝/撤销、外部冲突指导重读合并，以及重启后同会话 6 轮（第 3 轮漏一文件、第 5 轮补齐）；当时旧 Web 单测 `190/190`（现旧 Web 已退役），且 `TC-J01` Web 受阻。**上述仅记为外部实测，不能推论真模型 A3、崩溃自动续跑或生产 UI 已走通**。

### 3.2 授权策略与运行时边界限制（`F-01.07` 仍为 `[~]`）

- **生产默认未切至 Default B**：[index.ts#L205](../../apps/daemon/src/index.ts#L205) 维持 `authorizationMode="legacy_trust_cell"`（零存量库迁移）；未授权对照 [authorization-journey.test.ts](../../tests/authorization-journey.test.ts) 保持新个人空间单文件 `5/6`、双文件 `6/6` 批暂停且撤回保留手改。
- **A3-1 隔离验收现状（仅临时测试配置 `explicit_default_b` 生效，后端保留、旧 Web 已退役，默认未切换）**：保持正常聊天交代、对话内按需简短确认卡（非设置页流程）、单次不晋级、持续托付未指定期限为显式 `until_revoked`（持续有效，直到你撤销，有限期 `finite` 优先，严禁缺字段/旧记录升永久与永久执行凭证）的产品语义与后端护栏。后端定向单测保留有效（[a3-once.test.ts](../../tests/a3-once.test.ts)、[a3-workspace-grants.test.ts](../../tests/a3-workspace-grants.test.ts)）；`fd0f6d0` 旧 Web 确认卡单测与浏览器连续链（[a3-once-confirm.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a3-once-confirm.test.ts)、C1/C3 同浏览器双页）仅作历史证据，已随旧 Web 退役。**因仅限隔离验收、生产默认维持 `legacy_trust_cell`、旧 Web 已退役且未验真实云模型与 `finite` 端到端界面，[F-01.07](../architecture/FEATURE_MAP.md#L42) 保持 `[~]` 部分交付**。
- **其余运行时与跨源限制（`BE-W1` 隔离确定性收口与仍未测边界，详据见[架构取舍](../architecture/ARCHITECTURE.md#35-短期授权续租与撤权)）**：
  - `TrustCell` 冻结/撤权（[routes/trust-cells.ts](../../apps/daemon/src/routes/trust-cells.ts)）已于 `BE-W1` 接入按 `activeMountRoots` 单目录精确中止（含 `legacy_trust_cell` 范围上报与未上报目录 fail-closed 中止）；
  - S2 污点传播已于 `BE-W1` 升级为 Ring-1.5 二维正交积格（[s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) + [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts)，0 改 Ring-1），覆盖外部工具报错信道与 `space_private` 远程只读 MCP 强制 2PC + `egress_log`（真实云模型日常误打断率待真机验收）；
  - **敏感信息防护与受控网关校验（`BE-W1` 已双签收口）**：已抽离统一 `inspectSensitiveWritePayload`（[sensitive-write-guard.ts](../../apps/daemon/src/security/sensitive-write-guard.ts)，真实 `OutboundLeakFirewall` + 窄 `sk-`），全路径覆盖 `memory`、`notes`（含 `sourceRef`）、`clipper`（`beforePersist` 落库前 0 字节阻断）、`executor_output`（含 `/resume` 续跑回复）、`export` 与 `PUT /api/settings/model` 网关 URL/label 密检；
  - 分区内存 KEK 24h 续租已于 `BE-W1` 落地可控时钟复现、`renewUnlockedKeks` 活跃续租、锁屏/`sessionUnlocked: false` 立即 `lock()` 清零及替换旧 32B 缓冲立即零化（[kek-manager.ts](../../packages/secrets/src/kek-manager.ts)，0 改 Ring-0；真实 24h 连续驻留与 OS 原生锁屏事件接入待 `v0.6` 桌面壳验证）；
  - Ring-0 全局 `authority_epoch` / `compartment_epoch` 仍保持冻结不变；跨 Space 彻底遗忘已于 `BE-W1` 落地统一 `ShredParticipant` 注册表（[shred-participants.ts](../../apps/daemon/src/services/shred-participants.ts)），确定性覆盖存活空间派生 `chat_turns`/FTS、跨区 S2 轨迹/快照、`derived_from` 记忆/向量、画布拷贝文本、`active_work`、`outbox` 与 Brain 原生会话文件 0 字节清理及防自删后置墓碑（全部 5 条 shred 路由）。

### 3.3 长期理解与跨对话接续限制（`B` 组）

- **B1 跨执行器连续性后端确定性闭环已合入（真实多模型与 B2 长期判断另验）**：外部实测 `TC-H`（`fd0f6d0`）曾显示跨执行器历史标记未命中与 `Codex → Codex` 失败。`BE-W1` 已合入 `S2 ↔ Pi ↔ Codex` Brain 原生会话槽位（解耦 `botCompartmentId`）、Pi/Codex `historyWatermark` 跨执行器精确增量历史、领域中立 `active-work` 持久化以及委派深度硬锁 `1` / 原话附尾 / `>4k` 截断 / 可选 90/10 配模（单任务 `K=1` 强制直连，默认关闭）（[b1-brain-sessions-active-work.test.ts](../../tests/b1-brain-sessions-active-work.test.ts)、[b1-delegation-guards.test.ts](../../tests/b1-delegation-guards.test.ts)）；`claude`/`acp` 未接有限历史，真实多模型语义长程接续与下述 **B2 跨模型长期判断** 仍分开验收。
- **B2 长期判断：首轮上下文漏线索且对措辞敏感**：在隔离 daemon + 脚本模型实测（[decision-continuity.test.ts](../../tests/decision-continuity.test.ts)）中，同一空间新开对话只说“接着弄冬季刊”，首轮提示可见 `2/5` 线索（`哑光纸`、`灯下反光`），漏掉 `这期例外`、`下期恢复`、`尚未发送`；在历史记录中将“通常用”改为“一般用”后首轮可见降为 `0/5`。上述测试靠脚本强制调用 `doc_search(sources: ["history"])` 找回 `5/5`，**真实模型在不代查时能否主动查证、多模型连续接续（`F-05.03`）均未实测**。
- **未接满的认知与展示入口**：普通对话装配未传入阻碍项（`F-02.01`）；空闲整理定时巡航（`F-02.07`）、草稿关闭/目录变化自动触发边注（`F-02.08`）、跨领域结构联想 Web 展示（`F-02.04`）、周期复盘 Web 视图（`F-02.09`）及文件夹破冰/偏好小样 Web 入口（`F-01.02`、`F-01.09`）尚未接入。

### 3.4 个人软件（App / 画布 / `SurfaceSpec`）限制（`C` 组）

- **后端就绪、新前端待接**：工作树旧 Web 已退役，`/api/canvases`、`/api/surfaces/validate`、`/api/wiki` 与 `/api/today/note/:date` 均仅后端就绪，待新前端接线。
- **工具复用仅过存储测试**：[quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts) 仅证明 `NoteStore` 关库重开后保留手改单价、可本地重算（240 → 360）并拒绝智能体覆盖人工节点；Web 界面直接重开报价工具、双份历史报价独立留存、对话提议加运费并采纳均未实现或验收。

### 3.5 多端、连接器、执行底座与正式交付限制

- **多机执行节点未跑真实产物（`F-06.06` `[~]`）**：配对、租约与 Web 吊销已通，但默认 CLI 节点处理器（[node-worker.ts#L57](../../packages/ports/src/nodes/node-worker.ts#L57)）仅返回输入负载的 SHA-256 摘要，尚无第二台实机产物与断连/接管验收。
- **移动端与输入法（`F-04.02`–`F-04.06` `[~]`）**：`silan-ime` 独立仓（M1–M4）与 daemon 配对/SSE 接口就绪，Android M5 真机联调未做；手机 Web 缺 PWA 清单、对话传图与长任务续办验收；轻待命中继仅做盲加密内存信箱，尚未支持电脑合盖收消息、挂提醒与唤醒接手。
- **连接器与多模态（`F-03.01`–`F-03.06` `[~]`）**：不支持扫描/压缩 PDF 与 Excel 原生读写及 Web 文件上传；语音转写需自配 `AsrProvider`；邮件/日历缺 Web 草稿发送界面与实邮核对；网页剪藏与桌面全局呼出仅后端/CLI。
- **执行组件已做隔离实验**。[三方案记录](../research/execution-recovery.md)覆盖 S2、Pi Env 与 Pi Durable 1.11.0 的本地进程与故障样例。扩展逻辑只在实验中验证，两个候选包都未接入生产。
- **线上发布、CI 与必要治理边界**：`fd0f6d0` 已部署至本地 VPS 并**保持不动**（仅健康检查与静态资源通过，**无线上登录日用验收**，生产策略未切：`legacy_trust_cell`、`enableDetachedRuns=false`）。零云端密钥 Staging 安全发布脚本 [deploy-staging.sh](../../scripts/deploy-staging.sh) 与 [RELEASE.md](../RELEASE.md) 已落地。`.github/workflows/ci.yml` 的 `verify-frontend` 已覆盖 `packages/ui`、`apps/web`、`apps/ui-docs` 三端自动安装/类型检查/测试/构建（`apps/web` 编至临时目录、不覆盖 `fd0f6d0` 的 `apps/web/dist`，**不代表 `FE-W2` 生产 Web 页面已可日用**）。后端全路径敏感信息防护、受控网关校验、二维正交污点、KEK 24h 续租与跨区彻底遗忘均已随 `BE-W1` 获独立 L2 双签合入主干（详见 §3.2），但真实 24h 连续驻留与真模型端到端仍未实测。
- **尚未开建或推进中的交付项**：`FE-W1d`（`packages/ui/src/patterns/` 实装）、设计系统阶段 5（首个完整主窗口原型）与 `FE-W2`/`FE-W3` 生产 Web 客户端（Gate G1 已于 `d56f724` 正式收官：`BE-W1` 双签与 `FE-W1a/b/c` 全量合入，当前并行推进 `BE-W2`、`FE-W1d` 与阶段 5）、Electron 桌面薄壳（`F-09.01`）、Skydive 级跨应用实时桌面协同与视觉测试（`F-06.02` 升维）、多平台安装包与数据安全自动更新（`F-09.03`）、全站双语与无障碍真机走查（`F-09.04`）、远端算力门禁与一键合入（`F-06.04`）、跨用户联邦委托协议与 UI（`F-07.04`–`F-07.06`）、`S3` 本地小模型（`F-09.05`）。

---

## 4. 证据与未测范围（2026-12-25 · `origin/main @ d56f724` Gate G1 收官 · 已部署 `fd0f6d0` 不动）

| 证据级别 | 已核验事实 | 严格边界（禁止外推） |
| --- | --- | --- |
| 原型演示（历史与分层样张） | `fd0f6d0` 历史原型（已退役，仅作历史参考）：[冬季刊原型（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html)、[托付原型（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-entrust.html)；六份纯分层离线样张（均已锁定、零整页布局）：阶段 `1a` [foundations-type-color.html](../design/prototypes/foundations-type-color.html)（B/B/A）、阶段 `1b` [foundations-layout-shape-icons.html](../design/prototypes/foundations-layout-shape-icons.html)（A/A/A/A）与 [foundations-motion-copy.html](../design/prototypes/foundations-motion-copy.html)（`#5–#7 = A/A/A`）、阶段 2 [components-core.html](../design/prototypes/components-core.html)（`AAAA`）、阶段 3 [ai-components.html](../design/prototypes/ai-components.html)（`AAAA`）、阶段 4 [patterns-core.html](../design/prototypes/patterns-core.html)（`#P1–#P4 = AAAA`） | 旧 HTML 原型已从工作树清除，不再约束未来视觉；六份离线样张与 `apps/ui-docs` Studio 均过 `verify-prototype.mjs` 或构建验证，但仅验证基础/组件/模式层，阶段 5 主窗口原型刚启动、不代表 `FE-W2` 生产整页界面已实现 |
| 确定性测试 | **根目录全量 `npm test` `480/480` + `packages/ui` `46/46` + `apps/web` `28/28` PASS（0 fail / 0 skip）** + `tsc --noEmit` + `typecheck:contracts-browser` + `test:boundary` 6/6：覆盖 G1 浏览器安全 `@silan/contracts`（`122` 事件）、Gate v2（`oxc-parser` + `postcss` AST，`assets = 6 / tokens = 231 / components = 35`）、`FE-W1a` 9 规则 `ThreadStateLedger`、`FE-W1b/W1c` `packages/ui`（含 `ai` 12 组件与 `399eae5` 1:1 精修）+ `apps/ui-docs` Studio，以及 **`BE-W1` 全部确定性与对抗套件（独立代码与 L2 安全双签 `APPROVE`）**：`a3-outbox-delivery`、`a4-detached-resume`、`b1-brain-sessions-active-work`、`b1-delegation-guards`、`b3-taint-kek-shred-governance`、`be-w1-integration`、`regression-index`（零 mock `OutboundLeakFirewall` / `bwrap`） | 后端用例均用模拟模型/脚本夹具或受限子进程；Gate G1（`FE-W1a/b/c` + `BE-W1`）绿灯**不代表 `FE-W1d`（`patterns` 代码）、`FE-W2` 生产 Web 页面或真模型 A4 已走通**；生产默认维持 `legacy_trust_cell` / `enableDetachedRuns=false`；`apps/web/dist` 与已部署 `fd0f6d0` 分离；旧 `fd0f6d0` Web 单测已退役不得冒绿 |
| 真实运行 | `fd0f6d0` 已部署本地 VPS（健康与静态资源通过，保持不动）；[本机隔离实验](../research/execution-recovery.md)、双 OS 进程 `SIGKILL`（对账 `interrupted` 不自动继续）与本地真实 `bwrap`/回环 MCP 夹具；[deploy-staging.sh](../../scripts/deploy-staging.sh) 零云端密钥 Staging 安全发布脚本已落地；`fd0f6d0` 旧浏览器 A2/A3 实测仅留作历史证据 | 线上无登录日用验收且生产策略未切；`FE-W1a/b/c` 仅含对账器、基础与 `ai` 组件及零业务 Studio，生产 Web 页面（`FE-W2`）尚未建；未验真模型 A3/A4/B1、真实 24h KEK 连续驻留、通用外网/宿主终端、崩溃自动续跑、真实验用、第二台设备或支付渠道 |
| 外部实测 | 《Silan 综合测试报告（2026-12-23）》（`fd0f6d0` 第 3–6 页）：隔离真实 `gpt-6-luna` + 旧 `TrustCell` 路径 `TC-E/F/G`（批改批准/拒绝/撤销、外部冲突指导重读合并、重启后同会话 6 轮第 3 轮漏一文件第 5 轮补齐）；`TC-H` 跨执行器历史标记未命中、`Pi → Pi` 成功、`Codex → Codex` 失败；`TC-I02` 未登记模拟敏感样本未受保护；当时旧 Web 单测 `190/190`、根 CI 未含前端三包、`TC-J01` Web 受阻 | 仅作外部实测记录，产品旅程为准、不转独立路线、不复制敏感样本；`TC-I02` 不代表真实泄漏；旧 Web 测试结果已随旧前端退役、不得冒绿；**不可推论**真模型 A3、崩溃自动续跑或生产 UI 已走通 |
| 源码推断 | [架构审计](../architecture/ARCHITECTURE.md)记录运行时和数据边界 | 仍须对照正常入口复验 |

**尚未通过整体验收**　`FE-W1d`（`packages/ui/src/patterns/` 实装）、设计系统阶段 5（首个完整主窗口原型）与 `FE-W2`/`FE-W3` 生产 Web 重建（Gate G1 已于 `d56f724` 正式收官：`BE-W1` 双签与 `FE-W1a/b/c` 全量合入，现并行推进 `BE-W2`、`FE-W1d` 与阶段 5）、生产默认策略与后台执行切换（`legacy_trust_cell` / `enableDetachedRuns=false` 不变，存量迁移与正式打标未批）、线上登录日用、A4 正常界面手改再委托与离页/跨日（Lev 研究与编辑/店主）、真模型 B1 跨执行器接续与真模型 A3/通用外网/终端、真实 24h KEK 驻留、B2 跨模型长期判断、B3 两台真机与跨机产物、C1 个人软件成长、Android M5 真机和 v0.6 连续 14 天日用。
