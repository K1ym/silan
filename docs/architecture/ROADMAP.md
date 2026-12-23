# Silan 路线图

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [架构取舍](ARCHITECTURE.md) · [研发与验收](../DEV_WORKFLOW.md)

这里决定下一件事和停止条件。按[功能地图](FEATURE_MAP.md)核对交付证据，按[执行页](../plans/agentic-os.md#先试一次交接)复现实例。旧计划保留测试条件、设计依据和历史审批，排期与授权方向以本页和产品方向为准。

## Direction review

**2026-12-23 · 战役一先让人接回同一份工作。** A1 数据/事件修复、A2 个人单批恢复及仅在临时测试配置启用的 A3-1/A3-2 均已完成隔离验收与独立复核（详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)）；生产默认维持 `legacy_trust_cell` 与 `enableDetachedRuns=false`，[F-01.07](FEATURE_MAP.md) 保持 `[~]`。下一步按需补齐真实云模型/实机与切默认审批，或推进 B/C 真实旅程，并以 Lev 的研究稿和店主的报价复核，避免只为编辑案例优化。

| 顺序 | 最小交付与当前状态 | 什么会阻止进入下一步 |
| --- | --- | --- |
| A1-1 · 已完成历史取证 | `930c732` 基线[交接脚本](../research/handoff.mjs)与[冬季刊原型](../design/prototypes/agentic-os-handoff.html)完成断点取证（见下文基线） | 历史基线仅作回归对照；真实浏览器手改与 Lev 体验复核单记 |
| A1-2 · 数据/事件层已落地，浏览器入口待复核 | 已落地两行回执、三入口单次决定、`surface` 保真、三方冲突保护与 `note.updated` 广播（[a1-receipts.test.ts](../../apps/web/tests/a1-receipts.test.ts)、[a1-note-integrity.test.ts](../../apps/web/tests/a1-note-integrity.test.ts)、[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)） | 仍缺对话直达原笔记 UI、真实浏览器交回与独立交付复核。拒绝/失败/未知不得报整项成功，批次撤回保留手改 |
| P0-PoC · 已有本地对照 | [三方案实测](../research/execution-recovery.md)支持优先扩展 S2；暂缓引入 Pi Env 与 Pi Durable 1.11.0 | 无生产接入决定；保持可核对未知效果、撤权、遗忘与可逆回退 |
| A2 · 个人单批恢复已过隔离验收 | 个人空间本人主智能体单 `batch_coedit` 暂停点的只读找回（`includeRecovery=1`）、一次确认提交与原地更新完整正文已过隔离 daemon + 真实浏览器验收（模拟模型，[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)、[Web a2-turn-recovery.test.ts](../../apps/web/tests/a2-turn-recovery.test.ts)） | 仅覆盖个人单 `batch_coedit`（不含 `mcp_effect`/Bot/共享空间/跨标签未发起方正文实时推送）；结果未知禁自动重放 |
| A3 · 隔离验收与独立复核已过（生产默认未切换） | **仅临时测试配置启用（模拟模型与 4 篇合成稿、本地受限工具）**：A3-1 对话内确认/`until_revoked`/撤权与 A3-2 离页继续、停止、重启对账（`interrupted` 不自动继续）及旧卡/撤权/切空间独立复核均已通过；含末轮增量浏览器实测（C1 撤回恢复四稿与徽标已撤回且托付仍有效、C3 同浏览器双页清过期操作）及浏览器后补修刷新/切空间丢终态通知（可控时序旧红新绿，未重跑整套浏览器；详据见[当前可用](../product/NOW.md#31-交接回执笔记保真与续跑断点)） | **未测与不承诺**：真实云模型、通用外网/宿主终端、崩溃自动续跑、两台真机、浏览器 `finite` 到期/硬边界、`files_patch_batch`/沙箱运行中 `SIGKILL`、缺 `bwrap` 降级与真实验用。生产维持 `legacy_trust_cell` + `enableDetachedRuns=false`、零存量迁移，[F-01.07](FEATURE_MAP.md) 保持 `[~]` |

**授权前提**　按[产品方向](../PRODUCT_DIRECTION.md#方向与边界)执行。Default B、新版对话内确认交互与未指定期限持续托付为显式 `until_revoked`（持续有效，直到你撤销，有限期优先）已获 Lev 批准；生产默认策略、后台开关、存量库迁移与正式发布未批准，保留兼容与回退。

**验收控制权**　保留[未授权对照](../plans/authorization-journey.md#可复查的基线)，再按[用户旅程](../product/JOURNEYS.md)检验受托与撤权后的相同行为。分开统计批次暂停、实际点击和完整任务成功率。显式授权与撤权端到端验收前，[F-01.07](FEATURE_MAP.md) 保持部分交付。

### A1 验收基线

[复现脚本](../research/handoff.mjs)记录的是 **`930c732` 历史基线**（临时文件、随机端口、真实 daemon、脚本模型）。以下 1、2、4 项及第 3 项的 `note.updated` 广播已在当前工作区数据与事件层修复（见上表测试证据），保留条目作回归基线；浏览器直达原件、真实模型主动重读与独立交付复核仍须从正常界面再验。详见[执行页](../plans/agentic-os.md#今天能派什么)与[授权复盘](../plans/authorization-journey.md)。

1. **批改与续跑（`930c732` 历史断点 → 回执数据层已修）**　沿用[脚本模型测试](../../tests/s2-v2-wave3.test.ts#L830)，`930c732` 下对两篇初稿发起 `files_patch_batch`，在省略 `continueRun`、续跑抛错、再触发新暂停点三种情况下，原时间线三次均误报已继续，批改卡仅报批次完成。当前已由两行回执与三入口共享状态修复（[a1-receipts.test.ts](../../apps/web/tests/a1-receipts.test.ts)），撤回仍保留手改。
2. **相邻内容保护（`930c732` 历史断点 → 编解码与保存守卫已修）**　`930c732` 下将含日期段落和参数报价 `surface` 块的笔记经[编辑器转换](../../apps/web/src/features/notes/noteBlockAdapter.ts#L70)与[保存差异](../../apps/web/src/features/notes/noteBlockDiff.ts#L55)仅改日期后保存（[笔记接口](../../apps/daemon/src/routes/notes.ts#L429)），`surface` 块曾降级为 `paragraph`。当前已保真且 0 无关操作（[a1-note-integrity.test.ts](../../apps/web/tests/a1-note-integrity.test.ts)）。
3. **交回原笔记（`930c732` 历史断点 → 事件广播已修，UI 入口待验）**　`930c732` 下[智能体直写](../../apps/daemon/src/s2/tool-backend.ts#L420)与批次写入缺 `note.updated` 广播；当前已由 [note-events.ts](../../apps/daemon/src/s2/note-events.ts#L45) 补齐（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts)）。仍须验收模型主动重读、已打开编辑器刷新、直达原笔记入口与并发手改保留。
4. **并发冲突（`930c732` 历史断点 → 三方冲突规划已修）**　`930c732` 下[重放差异](../../apps/web/src/features/notes/noteBlockDiff.ts#L76)可能误删服务端同期新增段落；当前已改为三方规划 [planConflictReplay](../../apps/web/src/features/notes/noteConflictReplay.ts#L275)，遇同块冲突或基线不全即停并保留双方原文（[a1-note-integrity.test.ts](../../apps/web/tests/a1-note-integrity.test.ts)）。

**回执契约（已落地数据层）**　保留[原动作状态](../../apps/web/src/lib/v05Contracts.ts#L79)并在 [s2ResumeOutcome.ts](../../apps/web/src/lib/s2ResumeOutcome.ts#L654) 与 [useS2Decision.ts](../../apps/web/src/hooks/useS2Decision.ts#L562) 落地两行判断：区分已应用、已确认、已派发、拒绝、回滚与部分失败，另行解释后续任务；新暂停点优先，明确失败、未请求、旧服缺字段与未知结果分别呈现，两类组件、三处入口共享判断且默认 `continueRun: false` 不变。

## 0. Non-Negotiable Ground Rules

- 人能直接工作、交给 Silan、随时接手。系统保存事实、权限和实际效果。保持本地优先，更换模型或执行器后仍能找回成果。
- 本轮遵守[四环约束](../../AGENTS.md)与 `kernel-v0.1.1` 冻结。架构审计可以质疑未来取舍。变更内核须有上层失败复现、独立评审及 Lev 批准。通用组件优先采用许可合适的成熟库，Ring-0/1 保持零外部依赖。
- 原型先行。按[设计原则](../design/DESIGN_PRINCIPLES.md)和[品牌规范](../brand/BRAND_GUIDELINES.md)检查密集真实内容、留白、术语与交接效率。允许探索新的视觉语言，避免退回通用聊天栏加目录树。生产视觉实现等 Lev 签字。
- 每个里程碑验证一至两个可被推翻的判断。失败先修复或缩小范围。跨设备先用单一权威主机、递增游标与可选备用中继。

## 1. Four Parallel Evolution Tracks

| 长期方向 | 进入条件与下一次检验 |
| --- | --- |
| 共同工作与交互 | 战役一先验收 A1–A3。W3-FE 中 Canvas、SurfaceSpec、Today V2、多空间挂载与视觉探索按旅程缺口取用 |
| 记忆与判断 | 战役二 B 换对话、措辞、模型后找回选纸理由、本期例外、下期恢复和草稿状态。纠正或撤销来源后复测。历史检索命中仅证明可找到 |
| 多端与数据主权 | 战役二从手机交给获授权的另一台设备，核对仅该机持有的样本与产物、断连、接管和撤权。默认节点回显摘要不足以通过 F-06.06 |
| 执行、个人软件与协作 | 战役三 C 重开原成果，离线算两次报价，采用运费规则后保留旧报价与手改单价。优先复用 SurfaceSpec / Playbook。App 延续 Artifact 身份、数据与版本，演化不扩权。再试限范围分享和收回 |

B、C 目前只补证据。个人 Wiki、缺席提醒、主动触发和轻协作按真实需求进入计划。技术选项见[技术栈](TECH_STACK.md)、[工作流与记忆](WORKSTREAMS_AND_MEMORY_EVOLUTION.md)、[记忆研究](../research/memory-v2-personal-wiki-research.md)和[画布研究](../research/v055-craft-canvas-surface-oss-research.md)。

## 2. Milestone Schedule (`v0.1` → `v1.0` + Data-Gated `S3`)

[历史索引](../archive/README.md)保留内核冻结、认知与笔记、Bot 与 Web、S2、共享空间和后续改造的计划与依据。完整的旧版路线图可用 `git show 930c732:docs/architecture/ROADMAP.md` 查阅。

- **v0.5.5 · 进行中**　W1、W2、W2.5、W3-BE、UI Studio 与后端治理已有合入记录。W3-FE 从 A1 开始，是否可用见[当前证据](../product/NOW.md)。
- **v0.6 · 日用**　以连续 14 天真实使用检验交接、长期理解、个人工具、远程执行与移动接续，记录回到外部工具的原因。另验云模型盲测、Android M5 实机配对、网页采集、桌面薄壳与快捷唤起、跨平台安装、升级快照与回退、双语、无障碍和离线。
- **v0.7 · 主动协助**　日用成立后再验证跨应用接管、事件与日程触发、语音和可移植配方。只按需看屏，隔离空间、遮蔽敏感窗口、支持物理接管和紧急停止。导入不带密钥与记忆，连接和自动流程默认关闭。开发者自举只作可选配方。验收零未批准的不可逆动作。
- **v1.0 · 跨用户协作与 S3**　两套独立实例至少三次真实交接，外来主张不触发本地动作，越权全部拦截，私有内容零泄漏。S3 仅在自愿提供本地脱敏判断与纠正记录后启动冻结集回放和 ShadowTap 旁路评估。事实不进入权重，实测优于云基线前不切换线上路由。

## 3. Parking Lot (Out of Scope Until Triggered)

离线多主 P2P CRDT、第三方 WASM 策略、硬断电 `dm-flakey` 验证、公开市场和社交流均待具体失败或用户需求触发。不抓取微信机器人协议，优先使用输入法、浏览器和有正式接口的连接器。
