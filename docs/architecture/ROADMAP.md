# Silan 路线图

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [架构取舍](ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

这里决定下一件事和停止条件。按[功能地图](FEATURE_MAP.md)核对交付证据，按[执行页](../plans/agentic-os.md#先试一次交接)复现实例，最新演进统筹见[演进实施计划](../plans/silan-evolution-plan.md)与[2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md)。旧计划保留测试条件、设计依据和历史审批，排期与授权方向以本页和产品方向为准。

## Direction review

**2026-12-25 · `origin/main @ c971557`：G1 契约冻结、Design System 门禁 v2、阶段 `1a–3` 定稿与 `FE-W1a + FE-W1b` 已合入 `main`（442/442 全绿），`FE-W1c` / 阶段 4 / `BE-W1` 并行推进；已部署 `fd0f6d0` 保持不动且生产策略未切。** 继旧前端工作树退役（保留 6 个独立 Logo）后，本轮已在 `main` 合入四项核心基建：① **G1 共享契约冻结（`b243fd7`）**——`@silan/contracts` 浏览器安全门禁（`tsconfig.contracts-browser.json` + `BOUNDARY-3`）与 `DAEMON_EVENT_TYPES = 122`；② **七层[设计系统](../design/DESIGN_SYSTEM.md)门禁 v2（`526b9ae`）**——`schemaVersion: 2` + `oxc-parser`/`postcss` AST 静态检查；③ **设计规范阶段 `1a–3` 与前端选型 `AAAAA` 全部定稿锁定**（阶段 `1a` B/B/A、阶段 `1b` A/A/A/A + `#5–#7 = A/A/A`、阶段 2 [基础组件](../design/components/README.md) `AAAA`、阶段 3 [智能体原生组件](../design/ai/README.md) `AAAA` + 无回退静默隐去源图标 + 隐藏日常卡片模型运行费用 + 等宽一体 `LiveActivityBar`）；④ **`FE-W1a` + `FE-W1b` 真实落地**——`apps/web` 零框架纯 TS 9 规则 `ThreadStateLedger`（构建至临时目录、不覆盖 `apps/web/dist`）、`packages/ui`（`216` Tokens / `23` 真实 Base UI 组件）与 `apps/ui-docs` Vite 8 零业务 Studio，且 `.github/workflows/ci.yml` `verify-frontend` 三端自动执行、`scripts/deploy-staging.sh` 零云端密钥 Staging 安全发布脚本已落地。当前 **`FE-W1c`（`packages/ui/src/ai/`）、阶段 4（`patterns` 交互模式）与后端独立主控 `BE-W1`（隔离 worktree）** 正按[演进实施计划](../plans/silan-evolution-plan.md)（基于[2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md)，D1–D8 含 D3 修订已批准）并行推进。`fd0f6d0` 已部署版本保持不动（无线上登录日用验收），生产默认维持 `legacy_trust_cell`、`enableDetachedRuns=false`、零存量迁移，[F-01.07](FEATURE_MAP.md#L42) 保持 `[~]`；A1–A3 仍仅隔离验收、第一战役产品闭环待 `FE-W2` 生产 Web 页面建成后实测。所有排期仍以[用户旅程](../product/JOURNEYS.md)为准；详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)。

| 顺序 | 最小交付与当前状态 | 什么会阻止进入下一步 |
| --- | --- | --- |
| A1-1 · 已完成历史取证 | `930c732` 基线[交接脚本](../research/handoff.mjs)与已退役[冬季刊原型（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html)完成断点取证（见下文基线） | 历史基线仅作回归对照；旧原型已退役，新前端交互与 Lev 体验复核待新前端建立后单记 |
| A1-2 · 后端事件层保留，旧 Web 层已退役 | 后端 `note.updated` 广播保留（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）；旧 Web 回执与笔记保真修复（`fd0f6d0` 历史：[a1-receipts.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)、[a1-note-integrity.test.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)）随旧 Web 退役 | 新前端须延续回执诚实、单次决定与块保真门槛（拒绝/失败/未知不得报整项成功，批次撤回保留手改）；旧 Web 回归不得冒绿 |
| P0-PoC · 已有本地对照 | [三方案实测](../research/execution-recovery.md)支持优先扩展 S2；暂缓引入 Pi Env 与 Pi Durable 1.11.0 | 无生产接入决定；保持可核对未知效果、撤权、遗忘与可逆回退 |
| A2 · 后端单批恢复保留（旧 Web 入口已退役） | 个人空间本人主智能体单 `batch_coedit` 暂停点的后端只读找回（`includeRecovery=1`）、一次确认提交与原地回写完整正文已过隔离验收（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)；旧 Web 历史对照见 [Web a2-turn-recovery.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a2-turn-recovery.test.ts)） | 仅覆盖个人单 `batch_coedit`（不含 `mcp_effect`/Bot/共享空间/跨标签推送）；结果未知禁自动重放；新前端接入须重验 |
| A3 · 已隔离，第一战役产品未走通（生产策略未切，旧 Web 已退役） | **仅临时测试配置启用（模拟模型与 4 篇合成稿、本地受限工具）**：后端 A3-1 显式托付/`until_revoked`/撤权与 A3-2 离页继续、停止、重启对账（`interrupted` 不自动继续）均保留；`fd0f6d0` 旧浏览器实测与末轮补修仅作历史证据（详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)） | **未测与不承诺**：真实云模型 A3、通用外网/宿主终端、崩溃自动续跑、两台真机、新前端交互闭环与真实验用。生产维持 `legacy_trust_cell` + `enableDetachedRuns=false`、零存量迁移，[F-01.07](FEATURE_MAP.md) 保持 `[~]` |
| A4 · 后端推进中，`FE-W1a/W1b` 已合入，界面闭环待 `FE-W2`（共同工作日用验证） | 目标不变：从正常界面完整走通「交代任务 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」，覆盖 **Lev 研究**与**编辑/店主**两类旅程，不得靠部署者预塞资料。**当前保留后端单笔记原件回执数据与默认同步审批续跑引用事实**（A4 后端 4/4、A2 后端 4/4），并已合入 `FE-W1a` 9 规则纯 TS `ThreadStateLedger` 与 `FE-W1b` `packages/ui` 基础组件库/Studio | `FE-W1c`（`packages/ui/src/ai/`）、阶段 4（`patterns`）与 `FE-W2` 生产 Web 页面建成前无法完成正常界面闭环；后端独立主控 `BE-W1` 正在补齐 A3 离页续跑引用与 Outbox 投递，真实模型手改重读与两类旅程仍待验证 |
| B1 · 进行中（后端独立：授权内跨执行器连续性） | 验证授权内同一成果跨执行器接续，覆盖 `S2 → Pi → Codex → Pi` 与 `Codex → Codex`；本地未发布进展已实现可见历史有限送达 Pi 双路径/Codex（详据见[当前可用](../product/NOW.md#33-长期理解与跨对话接续限制b-组)），与 **B2 跨模型长期记忆/判断** 分开验收 | 非真实模型语义或长期记忆验证；跨执行器端到端实测闭环、权限边界与不混同 B2 长期判断仍待收口 |
| 必要治理 · 进行中（`BE-W1` 并行推进，`verify-frontend` 三端自动执行） | 后端 `BE-W1` 并行推进全路径**敏感信息防护**、二维正交污点、KEK 24h 续租、跨区彻底遗忘与**受控网关兼容**；`.github/workflows/ci.yml` 的 `verify-frontend` 已覆盖 `packages/ui`、`apps/web`、`apps/ui-docs` 三端自动安装/类型检查/测试/构建（`apps/web` 编至临时目录、不覆盖 `fd0f6d0` 的 `apps/web/dist`）；[deploy-staging.sh](../../scripts/deploy-staging.sh) 与 [RELEASE.md](../RELEASE.md) 已落地 | 敏感信息防护非全局保证、受控网关兼容与 `BE-W1` 治理项尚未收口；`FE-W2` 生产 Web 页面未建前不得把三端基建绿灯等同于生产 Web 端到端通过 |

**授权与发布前提**　按[产品方向](../PRODUCT_DIRECTION.md#方向与边界)执行。Default B、对话内按需确认产品语义与未指定期限持续托付为显式 `until_revoked`（持续有效，直到你撤销，有限期优先）已获 Lev 批准（旧确认卡原型已退役，未来视觉实现须遵循[设计系统](../design/DESIGN_SYSTEM.md)分层并经原型评审与 Lev 批准）。**明确区分「已部署 `fd0f6d0` 不动」「工作树旧前端退役」与「生产策略未切」**：`fd0f6d0` 代码已发布至 GitHub `main` 与本地 VPS（仅健康与静态资源通过，无线上登录日用验收），本次前端清空仅作用于工作树源资产；旧文档所称「未准正式发布」仅指新托付默认策略切换（`legacy_trust_cell`）、后台开关切换（`enableDetachedRuns=false`）、存量库迁移与正式打标尚未批准，保留兼容与回退。

**验收控制权**　保留[未授权对照](../plans/authorization-journey.md#可复查的基线)，再按[用户旅程](../product/JOURNEYS.md)检验受托与撤权后的相同行为。分开统计批次暂停、实际点击和完整任务成功率。显式授权与撤权端到端验收前，[F-01.07](FEATURE_MAP.md) 保持部分交付。

### A1 验收基线

[复现脚本](../research/handoff.mjs)记录的是 **`930c732` 历史基线**（临时文件、随机端口、真实 daemon、脚本模型）。以下第 3 项后端 `note.updated` 广播仍在工作区生效；第 1、2、4 项原属于 `fd0f6d0` 旧 Web 层的修复已随旧 Web 退役（历史链接指向 `fd0f6d0`），其验收门槛（诚实两行回执、`surface` 块保真、三方并发冲突保护）继续约束未来新前端。详见[执行页](../plans/agentic-os.md#今天能派什么)与[授权复盘](../plans/authorization-journey.md)。

1. **批改与续跑（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　沿用[脚本模型测试](../../tests/s2-v2-wave3.test.ts#L830)，`930c732` 下对两篇初稿发起 `files_patch_batch`，在省略 `continueRun`、续跑抛错、再触发新暂停点三种情况下，原时间线三次均误报已继续，批改卡仅报批次完成。`fd0f6d0` 曾以两行回执与三入口共享状态修复（历史参考：[a1-receipts.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-receipts.test.ts)），撤回仍保留手改。
2. **相邻内容保护（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　`930c732` 下将含日期段落和参数报价 `surface` 块的笔记经旧 Web [编辑器转换（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L70)与[保存差异（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L55)仅改日期后保存（[笔记接口](../../apps/daemon/src/routes/notes.ts#L429)），`surface` 块曾降级为 `paragraph`；`fd0f6d0` 历史测试见 [a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)。
3. **交回原笔记（后端事件广播保留，UI 入口待新前端验收）**　`930c732` 下[智能体直写](../../apps/daemon/src/s2/tool-backend.ts#L420)与批次写入缺 `note.updated` 广播；当前后端已由 [note-events.ts](../../apps/daemon/src/s2/note-events.ts#L45) 补齐（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）。新前端仍须验收模型主动重读、已打开编辑器刷新、直达原笔记入口与并发手改保留。
4. **并发冲突（`930c732` 历史断点 · `fd0f6d0` 旧 Web 曾修，新前端须延续门槛）**　`930c732` 下旧 Web [重放差异（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockDiff.ts#L76)可能误删服务端同期新增段落；`fd0f6d0` 曾改为三方规划 [planConflictReplay（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteConflictReplay.ts#L275)，遇同块冲突或基线不全即停并保留双方原文（[a1-note-integrity.test.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/a1-note-integrity.test.ts)）。

**回执契约（验收门槛保留；旧 Web 实现已随 `fd0f6d0` 退役）**　任何新前端必须区分已应用、已确认、已派发、拒绝、回滚与部分失败，另行解释后续任务；新暂停点优先，明确失败、未请求、旧服缺字段与未知结果分别呈现，跨入口共享单次决定且默认 `continueRun: false` 不变（`fd0f6d0` 历史参考：[v05Contracts.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05Contracts.ts#L79)、[s2ResumeOutcome.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2ResumeOutcome.ts#L654)、[useS2Decision.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useS2Decision.ts#L562)）。

## 0. Non-Negotiable Ground Rules

- 人能直接工作、交给 Silan、随时接手。系统保存事实、权限和实际效果。保持本地优先，更换模型或执行器后仍能找回成果。
- 本轮遵守[四环约束](../../AGENTS.md)与 `kernel-v0.1.1` 冻结。架构审计可以质疑未来取舍。变更内核须有上层失败复现、独立评审及 Lev 批准。通用组件优先采用许可合适的成熟库，Ring-0/1 保持零外部依赖。
- 原型先行。按[设计系统](../design/DESIGN_SYSTEM.md)（及 `docs/design/ui-manifest.json` Gate v2 `schemaVersion: 2`）的七层架构/AI 约束、已定稿锁定的阶段 `1a–3` 规范（7 项基础 + [阶段 2 基础组件](../design/components/README.md) `AAAA` + [阶段 3 智能体组件](../design/ai/README.md) `AAAA` + 前端选型 `AAAAA`）及[品牌规范](../brand/BRAND_GUIDELINES.md)的冻结 Logo 几何与术语约束检查密集真实内容与交接效率；旧设计原则与旧品牌视觉规范已归档，当前阶段 4（`patterns`）与 `FE-W1c` 并行推进，阶段 5 生产页面实现等 Lev 签字。
- 每个里程碑验证一至两个可被推翻的判断。失败先修复或缩小范围。跨设备先用单一权威主机、递增游标与可选备用中继。

## 1. Four Parallel Evolution Tracks

| 长期方向 | 进入条件与下一次检验 |
| --- | --- |
| 共同工作与交互 | A1–A3 已隔离；G1 契约冻结、Gate v2、阶段 `1a–3` 定稿与 `FE-W1a + FE-W1b`（`apps/web` 9 规则 `ThreadStateLedger` + `packages/ui` 216 Tokens/23 组件 + `apps/ui-docs` Vite 8 Studio）已合入 `main`（`c971557`），`FE-W1c`（`ai` 层）与阶段 4（`patterns`）并行推进中；战役一产品闭环由 **A4**（正常界面交代→回执直达原笔记→手改核心判断→再委托重读新稿→离页/跨日，覆盖 Lev 研究与编辑/店主）在 `FE-W2` 生产界面建成后验收。Canvas、SurfaceSpec、Today V2 与多空间挂载按旅程缺口取用 |
| 记忆与判断 | 战役二 **B2 长期判断**：换对话、措辞、模型后找回选纸理由、本期例外、下期恢复和草稿状态，纠正或撤销来源后复测（不与 B1 执行器连续性混同；历史检索命中仅证明可找到） |
| 多端与数据主权 | 战役二 **B3 两台真机**：从手机交给获授权的另一台设备，核对仅该机持有的样本与产物、断连、接管和撤权。默认节点回显摘要不足以通过 F-06.06 |
| 执行、个人软件与协作 | **B1** 先验授权内同一成果跨执行器接续（`S2 → Pi → Codex → Pi`、`Codex → Codex`）；战役三 **C1 个人软件成长**：重开原成果离线算两次报价，采用运费规则后保留旧报价与手改单价（优先复用 SurfaceSpec / Playbook，App 延续 Artifact 身份、数据与版本，演化不扩权），再试限范围分享和收回 |

当前按[演进实施计划](../plans/silan-evolution-plan.md)双轨并行推进：**前端已完成 G1 契约冻结、Gate v2、阶段 `1a–3` 定稿与 `FE-W1a + FE-W1b` 合入（`c971557`，442/442 全绿），正并行推进 `FE-W1c`（`packages/ui/src/ai/`）与阶段 4（`patterns`）；后端独立主控在隔离 worktree 并行推进 `BE-W1`（A4 后端、B1 与必要治理）**；**B2**、**B3**、**C1** 保留原承诺与验收标准，不漂移范围。个人 Wiki、缺席提醒、主动触发和轻协作按真实需求进入计划。技术选项见[技术栈](TECH_STACK.md)、[工作流与记忆](WORKSTREAMS_AND_MEMORY_EVOLUTION.md)、[2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md)、[记忆研究](../research/memory-v2-personal-wiki-research.md)和[画布研究](../research/v055-craft-canvas-surface-oss-research.md)。

## 2. Milestone Schedule (`v0.1` → `v1.0` + Data-Gated `S3`)

[历史索引](../archive/README.md)保留内核冻结、认知与笔记、Bot 与 Web、S2、共享空间和后续改造的计划与依据。完整的旧版路线图可用 `git show 930c732:docs/architecture/ROADMAP.md` 查阅。

- **v0.5.5 · 进行中**　后端 W2、W2.5、W3-BE 与治理已有合入记录；`fd0f6d0` 代码已上线（策略未切且保持不动）；`c971557` 已合入 G1 契约冻结（`b243fd7`）、Design System 门禁 v2（`526b9ae`）、阶段 `1a–3` 定稿与 `FE-W1a + FE-W1b`（`apps/web` `ThreadStateLedger` + `packages/ui` 216 Tokens/23 组件 + `apps/ui-docs` Vite 8 Studio，442/442 全绿），当前并行推进 `FE-W1c`、阶段 4（`patterns`）与后端独立主控 `BE-W1`，是否可用见[当前证据](../product/NOW.md)。
- **v0.6 · 日用**　以连续 14 天真实使用检验交接、长期理解、个人工具、远程执行与移动接续，记录回到外部工具的原因。另验云模型盲测、Android M5 实机配对、网页采集、桌面薄壳与快捷唤起、跨平台安装、升级快照与回退、双语、无障碍和离线。
- **v0.7 · 主动协助**　日用成立后再验证跨应用接管、事件与日程触发、语音和可移植配方。只按需看屏，隔离空间、遮蔽敏感窗口、支持物理接管和紧急停止。导入不带密钥与记忆，连接和自动流程默认关闭。开发者自举只作可选配方。验收零未批准的不可逆动作。
- **v1.0 · 跨用户协作与 S3**　两套独立实例至少三次真实交接，外来主张不触发本地动作，越权全部拦截，私有内容零泄漏。S3 仅在自愿提供本地脱敏判断与纠正记录后启动冻结集回放和 ShadowTap 旁路评估。事实不进入权重，实测优于云基线前不切换线上路由。

## 3. Parking Lot (Out of Scope Until Triggered)

离线多主 P2P CRDT、第三方 WASM 策略、硬断电 `dm-flakey` 验证、公开市场和社交流均待具体失败或用户需求触发。不抓取微信机器人协议，优先使用输入法、浏览器和有正式接口的连接器。

**长期演进留存记录（Lev 2026-12-25 确认）**：
- **`LiveActivityBar` 等宽一体展开后进一步展开/停靠至右侧边栏（成果区）**：阶段 3 与 `FE-W1` 仅在等宽一体展开面板中预留 `onDockModeChange` 扩展口，不提前做跨栏拖拽或强制停靠，后续按真实日用反馈推进。
- **本地离线模型（如 Ollama）与源图标策略**：日常云端 LLM 场景默认在线，源图标采用零写死连接器/元数据与本地轻缓存、缺失或加载失败时静默隐去（零回退占位）；未来集成 Ollama 等本地离线模型时再独立评估离线源图标策略。
