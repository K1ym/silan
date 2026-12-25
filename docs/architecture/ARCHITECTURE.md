# Silan 架构取舍与演进契约

[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [路线图](ROADMAP.md#direction-review) · [研发与验收](../DEV_WORKFLOW.md)

配套规范：[内核规范](KERNEL_SPEC.md) · [内核边界](KERNEL_LIMITS.md) · [技术栈](TECH_STACK.md) · [工作流与记忆演进](WORKSTREAMS_AND_MEMORY_EVOLUTION.md) · [功能地图](FEATURE_MAP.md) · [设计系统](../design/DESIGN_SYSTEM.md) · [演进实施计划](../plans/silan-evolution-plan.md) · [2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md)

本文是 Silan 六份活契约之一，回答**系统职责边界、现状断层、保留/合并/替换判断与分阶段演进路径**。本轮实现遵守[四环约束](../../AGENTS.md)与 `kernel-v0.1.1` 冻结；作为独立架构审计，本文同时保留对未来取舍的质疑，并为每项判断注明**可推翻该建议的条件**。交互体验与工程架构共同设计，复杂度由团队吸收。

**区分现状、提案与验收**（对齐[研发与验收](../DEV_WORKFLOW.md#2-six-step-task-loop)）：文中后端**现状**基于 `930c732`–`fd0f6d0` 源码审计与后续隔离实测核对；**2026-12-25 `origin/main @ f5be7fd` 基线（后端全四波 `G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432` CI `#51795043456` 全绿收官 + 前端 `FE-W3a @ f5be7fd` R2 `APPROVE` 0/0/0 合入：`packages/ui` `65/65`、`apps/web` `46/46 + 13/13 + 2/2 + 4/4` + `test:e2e:g2` PASS、`.silan/dist-next/` 首屏 `274 kB` & Studio `0 chunk warnings`、根目录 `npm test` `532/532` + 三套评测基准全部 PASS `NFR=0`）**：继旧前端源资产退役（保留 6 个独立 Logo）后，主干已合入 **G1 浏览器安全 `@silan/contracts`（`b243fd7`，`DAEMON_EVENT_TYPES = 122`）**、**七层[设计系统](../design/DESIGN_SYSTEM.md)门禁 v2（`526b9ae`，`schemaVersion: 2`，`oxc-parser` + `postcss` AST）**、**前端选型 `AAAAA` 与设计体系 5/5 全阶段定稿**（含阶段 4 [交互模式](../design/patterns/README.md) `#P1–#P4 = AAAA` 与阶段 5 [主窗口与 Meta Muse 双端同构融合](../design/pages/README.md) `#S1–#S4 = AAAA`）、**`FE-W1a/b/c/d` + `FE-W2`（`69e4d73`，反假绿 `APPROVE`）+ `FE-W3a @ f5be7fd`（R2 `APPROVE` 0/0/0）**（`packages/ui` 全 6 层 `232` Tokens / `50` 公开组件 `65/65`、`apps/ui-docs` Studio `0 chunk warnings`、`apps/web` 完成主工作台及 Today / 个人 Wiki & 记忆 2.0 / `D3③` 自主预算治理 / 3–5 人共享空间含 `BE-W3 withdraw-share`，`46/46 + 13/13 + 2/2 + 4/4` + `test:e2e:g2` PASS，隔离构建输出 `.silan/dist-next/` 首屏 `274 kB` `0 chunk warnings`）、**后端 `BE-W1`（独立 L2 双签 `APPROVE`、0 改冻结 Ring-0/1）**、**后端 `BE-W2 @ c05bd4b`（独立代码与 L2 安全/Harness/彻底遗忘双签 `APPROVE`、0 改冻结 Ring-0/1）**以及**后端最后波次 `BE-W3 @ 2185432`（`e8490d1`，CI `#51795043456` 绿，独立代码架构 + L2 安全/E2EE 中继/支付/物理遗忘双签 `APPROVE` 0/0/0，全四波 0 改冻结 Ring-0/1）**——补齐 B3 零落盘盲中继单活 `replaced`（close `4001`）/离线盲密信箱/节点持久化单调守卫与沙箱真实产物、C1 浏览器安全零 JS `SurfaceDataBindingSchema`/三层个人软件演化/Today 钉选持久层/共享撤回断连、多模态压缩 PDF 与零依赖 `.xlsx` 线性解析、邮件 `/preview` 真实防火墙、强制本人主权支付 2PC 确认流（Ring-0 `irreversible` + 跨零点原子锁）与升级前 SQLite/secrets 原子快照 pre-flight 防半回滚及全链路 0 字节物理彻底遗忘；后端全四波已收官，当前前端推进最后一块核心能力拼图 **`FE-W3b`（对接 `BE-W3` C1 个人软件 / 无边画布 / B3 跨设备中继 / 支付邮件与升级回退）**（真云模型 1 次冒烟、B3 两台物理真机跨网、实邮/真实支付 UI 与 Lev 放行切换单列）；线上 `:4731`、`apps/web/dist/`（`fd0f6d0`）、生产默认 `legacy_trust_cell`/`enableDetachedRuns=false` 与冻结 Ring-0/1 保持不动，文中旧 Web/UI 链接仅作 `fd0f6d0` 历史审计依据；[F-01.07](FEATURE_MAP.md#L42) 保持部分交付 `[~]`。主线检验真实持续托付，以 Lev 的日常复杂研究、普通人生活事务与成果演进相互校验（冬季刊仅为其中一个具体用例）。

---

## 1. 系统职责与现状边界

### 1.1 三个核心对象的工程落位（现状）

| 核心对象 | 长期职责 | 当前工程落位（源码核对） | 当前主要断层 |
| --- | --- | --- | --- |
| **Space** | 长期工作的隔离边界、授权范围与记忆容器 | `daemon.sqlite`（`spaces`、挂载目录、`capabilities`、`mandates`、`deliberations`）+ Ring-0 `compartment_id` + `cognition.sqlite`（`living_synthesis`、`deliberation_search_docs`） | 权限与边界分散在 `capabilities`、`TrustCell` 与短期票据中，尚未收敛为显式工作区托付记录；**挂载目录本身不是授权** |
| **Agent** | Silan 原生智能体与 Space 挂载 Bot；有理解、判断与可见范围，人格不等于权限 | `daemon.sqlite`（`bots`、`space_bots`）+ `cognition.sqlite` 记忆与检索视图 + `ExecutorPort` | 运行态依赖内存映射与流式请求周期，缺少持久化的任务归属对象 |
| **Artifact（含 App）** | 人机共事的可读、可改、可撤回成果；App 延续 Artifact 身份、数据、手改与版本，演化不扩权 | `cognition.sqlite`（`notes`、`note_blocks`、`canvases`、`playbooks` / `playbook_runs`）+ 挂载文件夹（`PlainFolderPort`）+ `SurfaceSpec` | 笔记存在直写与批次两条不对称写链（两条后端链均已补发 `note.updated`）；旧前端已退役，新前端须延续保存相邻段落不降级 `surface` 块的门槛；App 现阶段优先复用 `SurfaceSpec` / `Playbook`，不另建第二套对象或插件协议 |

### 1.2 四环边界与机械门禁实际检查范围（现状）

按 [tests/boundary.test.ts](../../tests/boundary.test.ts) 实际执行的 6 项测试核对：

- **Ring-0（内核，冻结 `v0.1.1`）**：`packages/kernel`，`BOUNDARY-2/3` 强制零业务词表、零外部 npm 依赖（仅允许 `node:*` 内置模块）；负责加密记录、保全/遗忘、本地文件与外部效果的两阶段提交状态机、任务挂起/唤醒与资源账本。
- **Ring-1（编排，冻结）**：`packages/vm`，`BOUNDARY-3` 强制仅依赖 `packages/kernel` 且零外部 npm 依赖；提供薄异步组合子控制流。
- **Ring-1.5（契约、密钥与认知领域）**：单向分层依赖 `contracts → secrets → memory → notes → cognition`。按 `BOUNDARY-3/4` 实际检查：`packages/contracts`（`@silan/contracts`，`DAEMON_EVENT_TYPES = 122`）已过 `tsconfig.contracts-browser.json` 浏览器安全门禁（仅依赖 `zod`、禁 Node 全局与硬编码开发工具命令）；`packages/cognition` 与 `packages/memory` 禁止直接导入 `node:(fs|http|https|net|dgram|child_process)`；`packages/notes` 源码亦无 `node:fs`/`node:http` 导入；而 **`packages/secrets` 的 [fs-atomic.ts](../../packages/secrets/src/fs-atomic.ts)、[kek-manager.ts](../../packages/secrets/src/kek-manager.ts) 与 [credential-vault.ts](../../packages/secrets/src/credential-vault.ts) 实际使用 `node:fs`**（用于密钥与凭证的原子落盘，不在 `BOUNDARY-3` 禁 `node:fs` 列表内）。
- **Ring-2（端口、守护进程与客户端）**：工作树保留 `packages/ports`、`packages/sandbox`、`apps/{daemon,cli}`，并已于 `f5be7fd` 贯通全 7 层新前端并合入 `FE-W2` + `FE-W3a`——`packages/ui` 全 6 层（`232` Tokens / `50` 公开组件 `65/65`）、`apps/ui-docs` Vite 8 Studio（`0 chunk warnings`）与 `apps/web` `FE-W2` + `FE-W3a @ f5be7fd`（Today / 个人 Wiki & 记忆 2.0 / `D3③` 自主预算治理 / 3–5 人共享空间含 `BE-W3 withdraw-share`，R2 `APPROVE` 0/0/0，`46/46 + 13/13 + 2/2 + 4/4` + `test:e2e:g2` PASS，隔离构建输出 `.silan/dist-next/` 首屏 `274 kB` `0 chunk warnings`，零改动 `apps/web/dist/`）；当前已启动 **`FE-W3b`**（对接 `BE-W3` C1 个人软件 / 无边画布 / B3 跨设备中继 / 支付邮件与升级回退）。
  - `BOUNDARY-UI` 约束 `packages/ui/src` 零应用状态与业务 I/O，与 [设计系统](../design/DESIGN_SYSTEM.md) Gate v2 AST 门禁（`docs/design/ui-manifest.json` `schemaVersion: 2`、`oxc-parser` + `postcss`、`tests/design-system.test.ts`）共同守卫七层单向边界、适配包白名单与 CSS 红线。
  - `BOUNDARY-ROUTE-NO-SQL` 强制 `apps/daemon/src/routes/**` 零原生 SQL 与零原始数据库句柄，普通路由不引入原始存储切片。
  - `BOUNDARY-1` 对超过 1,000 行的源文件要求内聚复核或显式白名单登记。
- **本地存储现状**：单机当前使用多个 SQLite 库（`kernel.sqlite`、`daemon.sqlite`、`cognition.sqlite`、`ime.sqlite`、`clipper.sqlite`、`vault-meta.sqlite`、`daemon.lock.sqlite`）加三类加密产物目录（`preimages/`、`artifacts/<cmp>/`、`secrets/`）。本文**不预设分库或合库**，按事务一致性与遗忘成本逐项判断。

---

## 2. 七大架构面审计与取舍（现状 → 提案）

> 坚持**不预设换引擎、不预设分库、不预设删除 VM**。所有建议均区分**当前冻结期内可行项**与**证据触发后的演进项**。

| 架构面 | 判断 | 源码依据（现状） | 演进提案 | 可推翻本判断的条件 |
| --- | --- | --- | --- | --- |
| **1. 四环分层** | **保留**（收敛 `daemon` 胶水） | [boundary.test.ts](../../tests/boundary.test.ts) 有效阻止业务词表与反向依赖进入内核；实际摩擦主要在 `apps/daemon` 承担过多跨库编排（多存储遗忘扇出、多套费用账本）及 `apps/web` 未直接消费 `packages/contracts`。 | 本轮维持单向分层不变；逐步在 Ring-2 内收拢运行控制与遗忘注册表，并为 Web 补上单一契约来源（归入 A2/后续契约收口，不进 A1-2）。 | 若跨设备同步或新运行时导致大量能力被迫绕过 Ring-1.5 在 `daemon` 重建状态且无法靠调整包边界解决，则重审 Ring-1.5 / Ring-2 切分。 |
| **2. 微内核 (`packages/kernel`)** | **保留**（本轮冻结；未来按复现做 L2 微调） | 生产核心承重：`getAuthorityEpoch`、文件与外部效果两阶段提交、`suspendFiber`/`claimAndValidateWake`、KEK 管理、`shredRecord`/保全、`validateChain`、`capAllows`。同时有 4 个生产零引用休眠接口（`reconcileExternalEffect`、`getEgressLog`、`ftsSearch`、`wasBallastReleased`），以及三处结构局限：**全局单一授权版本号 `authority_epoch`**（[store.ts#L161](../../packages/kernel/src/store.ts#L161)）、**全局单一分区版本号 `compartment_epoch`**（[store.ts#L420-L423](../../packages/kernel/src/store.ts#L420-L423) + [effects.ts#L574-L580](../../packages/kernel/src/effects.ts#L574-L580)）、仅存内存的披露计数 `disclosureBySecret`（[effects.ts#L59](../../packages/kernel/src/effects.ts#L59)）。 | 本轮不改内核，先在上层接通外部效果查证与外发日志审计；若多 Space 并发或盲测揭示（[isolated-reveal.ts#L156-L157](../../apps/daemon/src/runtime/isolated-reveal.ts#L156-L157)）真实复现“跨 Space 误杀暂停任务”，再走 L2 审批将版本号拆分为按域/按分区管理并持久化披露计数。 | 若改分域版本号与持久披露需要大面积重写内核并破坏简洁性，或实测中全局版本号未造成跨 Space 阻塞，则调整演进方向或维持冻结。 |
| **3. VM (`packages/vm`)** | **保留（Ring-1 0 改动 · S2 污点与 Playbook 影子审计均已在 Ring-1.5 闭环）** | `packages/vm` 是薄异步组合子控制层而非字节码沙箱。**实际承重**：[s2-kernel.ts](../../packages/cognition/src/s2-kernel.ts) 与 [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts) 借其守住步数燃料上限、每步时钟与能力检查、并发只读与入口能力收紧；`BE-W1` 保持 `packages/vm` 二态 `TaintLevel` 0 行改动，在 Ring-1.5 [s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) 维护二维正交污点积格并折叠映射至 `L_secret`/`L_public`；`BE-W2` 保持 `packages/vm` 0 行改动，在 Ring-1.5 [playbook-v2-shadow-gate.ts](../../packages/cognition/src/playbook-v2-shadow-gate.ts) 完成纯内存零写盘配对重放，再经专用 `externalEgress: false` 本地端口单次调用冻结 `runShadowTap`（借 `reuseDekFromRecordId` 继承同舱室 0 字节彻底遗忘）。**其余保留接口**：`awaitWake`（同步挂起即唤醒）、`runShadowTap`（兼留 v1.0 S3）。 | 维持 `packages/vm` 冻结；结合[本地对照](../research/execution-recovery.md)与后续维护成本持续评估。 | 若后续外部执行底座使其沦为透传壳层且徒增维护成本，则经 L2 评审再议退役。 |
| **4. 执行器替换 (`ExecutorPort`)** | **保留抽象、瘦身请求参数、优先验证 S2**（不预设换引擎） | [executor/types.ts#L228-L234](../../packages/ports/src/executor/types.ts#L228-L234) 与 [failover.ts](../../packages/ports/src/executor/failover.ts)（有未清副作用时禁止切换）边界清晰，可插拔 S2、单轮模型与外部 CLI；但 `ExecutorStepRequest`（[types.ts#L92-L188](../../packages/ports/src/executor/types.ts#L92-L188)）混入大量 S2 内部装配字段。远端节点已于 `BE-W3` 落地持久化单调硬拦（[node-monotone-state.ts](../../packages/ports/src/nodes/node-monotone-state.ts)）与沙箱真实产物执行器（[sandboxed-artifact-handler.ts](../../packages/ports/src/nodes/sandboxed-artifact-handler.ts)），待两台物理真机跨网验收 `F-06.06`。 | [本地实验](../research/execution-recovery.md)未证明替换能降低总体成本。建议把 S2 专用依赖收回适配器内部；两台物理真机跨网实测真实产物与接管/撤权后再推进 `F-06.06`。 | 若候选引擎产生第二套无法与内核核对的权限/效果状态，或移除依赖后无法取回成果与遗忘，直接否决接入；若扩展 S2 维护代价明显高于局部组件，则局部替换。 |
| **5. 授权体系** | **合并收敛（归入 A3/后续提案，不改当前生产策略）** | 现状权限分散于 `capabilities`、`TrustCell`（默认单批限 1 项且混计文件与笔记）、`BotCapPreset`、临时票据与 MCP 策略；`note_patch_blocks` 绕开 `TrustCell`；[routes/trust-cells.ts#L51-L91](../../apps/daemon/src/routes/trust-cells.ts#L51-L91) 冻结/撤权未中止在跑任务。尚未落地 Default B 显式托付对象。 | **提案**：引入单一显式托付契约（记录主体、范围、预算、期限与退出方式），范围内默认高自主 Default B；**明确历史点击、登录、目录/笔记挂载与外来内容均不授权**；将 `TrustCell` 收敛为下属风控计数器。硬守五类边界确认（首次扩权、真实付款/提预算、对外不可逆承诺、受不可信输入污染后外发、越界）与**停止 / 撤权 / 撤回 / 遗忘**四分控制。**候选方案（未批准）**：评估独立钱包连接器与可选事先限额，但必须计入浏览器/终端/MCP 等其他花钱渠道的独立拦截，不把限额视为已开通。 | 若显式托付对象在“未授权对照 → 托付后单/双文件各六批 → 撤权重试”中仍出现误弹确认或越权漏拦，则调整范围粒度与默认阈值。 |
| **6. 任务与效果归属** | **先统一任务查询（A2/A3 备选）** | 现状无持久化的统一任务实体：运行中止句柄仅在内存；`chat_turns`（[stores/settings.ts#L294](../../apps/daemon/src/stores/settings.ts#L294)）不关联 `batchIds` 或 `suspendedFiberId`；费用与配额分散在 `daemon.sqlite`、`kernel.sqlite` 与 `cognition.sqlite` 四张表。 | A2/A3 先从现有记录组装只读视图，缺少持久关联时再评估 `runs` 与递增游标事件日志，按 `runId` 关联对话、主体、授权、批次、暂停点、外部效果、费用与成果版本，先提供只读查询契约再支持续跑。 | 若 `P0-PoC` 选定的底座自带可核对、可遗忘的事件日志，可直接映射为只读归属视图，避免重复落盘。 |
| **7. 前后端协同** | **保留 `WsHub` 并已全绿合入 `FE-W2` + `FE-W3a @ f5be7fd`（Gate v2 全 7 层贯通，已启动 `FE-W3b`）** | [ws-hub.ts](../../apps/daemon/src/runtime/ws-hub.ts) 游标补齐机制与后端 `note.updated` 广播保持独立有效；G1 浏览器安全 `@silan/contracts`（`DAEMON_EVENT_TYPES = 122`）、`FE-W1a` 9 规则 `ThreadStateLedger` 与 `FE-W2` + `FE-W3a @ f5be7fd`（Today / 个人 Wiki & 记忆 2.0 / `D3③` 自主预算治理 / 3–5 人共享空间含 `BE-W3 withdraw-share`，R2 `APPROVE` 0/0/0，`46/46 + 13/13 + 2/2 + 4/4` + `test:e2e:g2` PASS，首屏 `274 kB` `0 chunk warnings`）已落地 `apps/web/src/`。以下为 `fd0f6d0` 旧 Web 历史教训（已退役，避免新前端重蹈）：1) [v05Contracts.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05Contracts.ts#L12-L84) 手工镜像类型曾漂移迫使 [s2Api.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/s2Api.ts#L76) 兼容；2) [S2ExecutionTimeline.tsx（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L136) 与 [S2BatchConfirmCard.tsx（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L39) 曾失真呈现续跑态；3) [noteBlockAdapter.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/noteBlockAdapter.ts#L68-L96) 曾缺 `surface` 分支；4) [v05WsInvalidationMap.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/v05WsInvalidationMap.ts#L20-L31) 与 [wsQueryPatcher.ts（`fd0f6d0`）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/wsQueryPatcher.ts#L14) 曾缺笔记事件对齐。 | **新前端硬门槛（`FE-W2` + `FE-W3a @ f5be7fd` 已全绿，现推 `FE-W3b`）**：直接消费过 `tsconfig.contracts-browser.json` 门禁的 `@silan/contracts`，禁手工双份维护；诚实两行回执、原笔记直达、`surface` 块保护与三方并发安全；前后端只共享事实、应用层适配、通用 UI 六层不管业务 I/O，详见[设计系统](../design/DESIGN_SYSTEM.md)（Gate v2 运行态，`232` Tokens / `50` 组件 `65/65`，真模型/真机/实邮支付与 Lev 放行单列）。 | 若浏览器构建在后续波次无法直接消费 `@silan/contracts`，则改为脚本从 Zod 自动生成只读类型并加 CI 差异检查，仍禁手工维护两份定义。 |

---

## 3. 六条关键链路源码深审

### 3.1 笔记直写与批次两条链

- **现状（源码推断）**：
  - **直写链 `note_patch_blocks`**（[s2-aci.ts#L288-L306](../../packages/cognition/src/s2-aci.ts#L288-L306) → [tool-backend.ts#L420-L465](../../apps/daemon/src/s2/tool-backend.ts#L420-L465)）：校验写入权限、防泄密防火墙、`baseRevision` 版本锁与人工段落保护后直调 `noteStore.applyEdits`。
  - **批次链 `files_patch_batch`**（[tool-backend.ts#L467-L488](../../apps/daemon/src/s2/tool-backend.ts#L467-L488) → [s2-coedit-saga.ts](../../packages/cognition/src/s2-coedit-saga.ts) → [saga-backend.ts#L731-L760](../../apps/daemon/src/s2/saga-backend.ts#L731-L760)）：加密暂存清单 → 过 `TrustCell` → 事务提交笔记并保存改前快照 → 经内核两阶段提交写文件，支持回滚与冲突安全撤回。
- **发现的断层**：
  1. **事件广播已由后端补齐（UI 刷新与重读留待新前端验收）**：原 `930c732` 缺口已由 [note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45) 闭合，直写链（[tool-backend.ts#L453](../../apps/daemon/src/s2/tool-backend.ts#L453)）与批次链应用/恢复（[saga-backend.ts#L747](../../apps/daemon/src/s2/saga-backend.ts#L747)、[#L763](../../apps/daemon/src/s2/saga-backend.ts#L763)）均在落盘后发出与人工路由（[routes/notes.ts#L416-L422](../../apps/daemon/src/routes/notes.ts#L416-L422)）一致的真实单调版本 `note.updated`（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）；旧 Web 已退役，已打开编辑器自动刷新、直达原笔记入口与真实模型主动重读留待新前端建立后验收。
  2. **治理与撤回不对称（仍存断层，待后续收口）**：同一篇笔记走直写可绕开 `TrustCell` 且无撤回快照，走批次则计入单批上限。
  3. **多空间挂载笔记不可见（后续按需修复）**：[tool-backend.ts#L423](../../apps/daemon/src/s2/tool-backend.ts#L423) 硬检 `existing.spaceId !== space.id`，阻断了已挂载到当前 Space 的个人笔记；未来放开时须校验**显式读写授权（挂载本身不等于授权）**。
- **提案与证伪条件**：后端 `note.updated` 广播与“批次撤回不误套独立保存笔记”已落地保留；后续再按需评估合并统一风控与笔记直写撤回快照。若合并管线引入明显延迟或破坏 `baseRevision` 冲突语义，则保持独立入口、抽取共享后置钩子。

### 3.2 MCP 读取与云模型外发

- **现状（源码推断）**：
  - **MCP 分级**（[policy-mapper.ts#L41-L51](../../packages/ports/src/mcp/policy-mapper.ts#L41-L51) → [mcp/index.ts#L244-L280](../../packages/ports/src/mcp/index.ts#L244-L280)）：声明只读且非破坏的工具（除非第三方确认写策略）直接执行，不走内核外部效果暂存与 `egress_log`；写工具暂存时硬编码 `taintLabels: ["space_context"]`（[mcp/index.ts#L264](../../packages/ports/src/mcp/index.ts#L264)）。
  - **云模型外发**（[s2-adapter.ts#L417-L430](../../packages/ports/src/executor/s2-adapter.ts#L417-L430) → [model-port.ts#L296](../../packages/ports/src/model/model-port.ts#L296)）：做密钥扫描与脱敏后直调 `@earendil-works/pi-ai`，不经过内核 `Export` 校验或 `egress_log`。
  - **污点链路（`BE-W1` 已在 Ring-1.5 闭合，0 改 Ring-0/1）**：原 [s2-middleware.ts](../../packages/cognition/src/s2-middleware.ts) 硬编码 `L_public` 已替换为 [s2-taint-lattice.ts](../../packages/cognition/src/s2-taint-lattice.ts) 二维正交污点积格（`confidentiality × integrity`），覆盖外部工具报错信道与远程 `streamable_http`/`third_party` 只读 MCP 在 `space_private` 下强制走 Ring-0 `prepareExternalEffect` 2PC 与 `egress_log`（[b3-taint-kek-shred-governance.test.ts](../../tests/b3-taint-kek-shred-governance.test.ts) `B3-7`、`BE-W1-E2E-3` 实测通过）。
- **发现的断层（双向风险，尚未实测攻击样本）**：① 空间私有正文（非密钥）可能作为参数发给自称只读的远程 MCP；② 读取不可信外部 MCP/网页内容后，因未标记“受外部污染”，后续写操作或再次外发不会触发**污染后外发确认**；③ 云模型外发与 `getEgressLog` 尚未接入统一的隐私审计视图。
- **提案与证伪条件**：在 S2 启用“公开 / 空间私有 / 外部不可信”三态污点追踪；远程只读 MCP 接触私有或受污染上下文时受显式外发范围约束并记入审计；受外部不可信内容污染后的外发与越界写入强制轻量确认。若将全部只读 MCP 标为不可信在日常任务中造成频繁误打断，则按连接器信任级别与实际数据依赖细化污点，不取消污染后外发确认。

### 3.3 SSE 与任务解耦

- **现状（源码推断）**：
  - [routes/runtime.ts#L450](../../apps/daemon/src/routes/runtime.ts#L450)、[routes/bot-turn.ts#L326](../../apps/daemon/src/routes/bot-turn.ts#L326)、[routes/s2.ts#L488-L575](../../apps/daemon/src/routes/s2.ts#L488-L575) 与 [single-turn-fallback.ts#L449-L455](../../apps/daemon/src/runtime/single-turn-fallback.ts#L449-L455) 均把当前请求的 `AbortController` 绑定到 HTTP 请求中止信号与 SSE `ReadableStream.cancel()`。
  - `fd0f6d0` 旧前端 [useThreadStream.ts#L54-L58（`fd0f6d0` 历史）](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L54-L58) 曾在切换会话、组件卸载与点击停止时调用同一 `clearActiveStream()` 主动中止请求（现旧 Web 已退役，后端 A3-2 已独立补齐显式 `/stop` 接口）。
- **严格区分（避免夸大）**：按源码推断，**当连接真正断开或组件卸载触发主动 abort 时**，当前流式任务会被中止；但 **Daemon 进程本身仍存活**，此前已提交到磁盘/数据库的成果并不会消失；而浏览器切标签页、退后台与不同页面跳转是否必然断连，**尚未经真实浏览器复现**。此外，若在流式续跑期间连接断开，由于快照在续跑前已被消费（见 3.4），存在已提交批次但后续步骤丢失的风险。
- **提案（归入 P0-PoC / A3）与证伪条件**：将任务执行生命周期从 HTTP 流中解耦，由 Daemon 托管任务并写入可重连的递增事件流（复用 [ws-hub.ts](../../apps/daemon/src/runtime/ws-hub.ts) 游标协议），前端切页/断连只断开订阅不发中止；新增独立 `stop` 接口区分“主动停止”与“连接关闭”；进程重启后将未完任务标记为中断，先核对内核未决效果、禁自动重放。若 `P0-PoC` 实测纯文本单轮问答走持久日志导致首字延迟明显恶化，可为无副作用纯问答保留轻量直通路径，仅对含工具/续跑任务启用托管运行。

### 3.4 Bot 与审批续跑

- **现状（源码推断，含 A1 验收基线核对）**：
  - 值得保留的安全骨架：[resume-runner.ts#L473-L525](../../apps/daemon/src/s2/resume-runner.ts#L473-L525) 在续跑前重新核验原发起 Bot 存活、未卸载、未遗忘，并按实时权限上限重新收紧工具集、剔除已遗忘来源条目。
  - 发现的断层：
    1. **回执失真（A1-2 范围内）**：[routes/s2.ts#L42](../../apps/daemon/src/routes/s2.ts#L42) 默认不自动续跑，[resume-runner.ts#L415](../../apps/daemon/src/s2/resume-runner.ts#L415) 在未请求续跑时删除快照并返回动作结果；[A1 验收基线](ROADMAP.md#a1-验收基线)已在真实 daemon + 脚本模型中复现：时间线与批改卡未把动作结果与后续任务分开展示，且会误把未续跑、续跑失败或再次暂停渲染成继续/完成。
    2. **续跑生命周期与上下文断层（归入 A2 / P0-PoC 备选，不改 A1-2 范围）**：[resume-runner.ts#L449](../../apps/daemon/src/s2/resume-runner.ts#L449) 在执行续跑前即永久删快照（断连或崩溃后不可再续）；批准时用户附言未写回模型上下文（[resume-runner.ts#L533](../../apps/daemon/src/s2/resume-runner.ts#L533) 仅拒绝时写入）；续跑复用挂起前冻结的系统与动态上下文（[resume-runner.ts#L643-L645](../../apps/daemon/src/s2/resume-runner.ts#L643-L645)），不自动感知暂停期间的人工改稿；`memAccess` 失败静默传 `undefined`（[resume-runner.ts#L550](../../apps/daemon/src/s2/resume-runner.ts#L550)）；续跑完结未触发后台记忆整理（对照 [routes/runtime.ts#L372](../../apps/daemon/src/routes/runtime.ts#L372)）；全局版本号变更会令无关 Space 暂停态永久失效（[effects.ts#L574-L580](../../packages/kernel/src/effects.ts#L574-L580)）；会话历史返回（[stores/settings.ts#L294](../../apps/daemon/src/stores/settings.ts#L294)）不带暂停点与批次关联。
- **提案与证伪条件**：**A1-2** 只修正时间线与两处批改卡的诚实回执与不误导展示，不改动默认续跑选项与后端快照生命周期；**A2** 按 `P0-PoC` 结论设计只读恢复查询、双端单次生效确认、续跑达稳态后再清理快照、透传批准附言并注入人工改动摘要。若刷新全量上下文导致模型重复已完成动作或缓存命中大降，则改为保持前缀稳定、仅追加紧凑的“暂停期间人工变更”增量提示。

### 3.5 短期授权续租与撤权

- **现状（源码推断，未做 24 小时连续运行复现）**：

| 凭证 / 租约 | 源码位置 | 默认期限 | 自动续租 | 撤权实时性 | 源码推断的风险（待实测） |
| --- | --- | --- | --- | --- | --- |
| 分区 KEK（内存解锁） | [kek-manager.ts#L14](../../packages/secrets/src/kek-manager.ts#L14)、[daemon/index.ts#L173](../../apps/daemon/src/index.ts#L173) | 24 小时 | 无 | 遗忘时清零 | 启动解锁一次且未见续租定时器；按 [store.ts#L142-L145](../../packages/kernel/src/store.ts#L142-L145) 推断，进程连续存活超 24h 后 KEK 会被清零，需要该 KEK 的读写与唤醒可能报过期（**尚未经 24h 长驻复现**） |
| 单文件暂存效果 | [plain-folder-port.ts#L32](../../packages/ports/src/fs/plain-folder-port.ts#L32) | 60 秒 | 无 | 依赖全局版本号 | 人工审阅稍慢易过期 |
| MCP 写暂存效果 | [transport-builder.ts#L46](../../packages/ports/src/mcp/transport-builder.ts#L46) | 300 秒 | 无 | 全局版本号 + 启动代际 | 离页片刻易过期；按源码推断重启推进 `boot_epoch` 后旧票据会被拒（待重启实测） |
| S2 执行票据 `CapToken` | [saga-backend.ts#L138](../../apps/daemon/src/s2/saga-backend.ts#L138) | 10 分钟 | 无 | 内存中止 / 全局版本号 | 长任务超时可能在执行步内被拒 |
| 浏览器 Session / 令牌 | [session-auth.ts#L7](../../apps/daemon/src/security/session-auth.ts#L7) | 7 天（纯内存） | 无 | 重启即清，缺单端撤权 | 不绑定授权版本号；静态 `daemon.token` 无过期 |
| 外部记忆 MCP 令牌 | [stores/mcp-memory.ts#L160-L163](../../apps/daemon/src/stores/mcp-memory.ts#L160-L163) | 永不过期（`NULL`） | 不适用 | `revokeClient` 即刻失效 | 缺少默认短期期限与轮换 |
| IME 设备令牌 | [ime/pairing.ts#L41](../../packages/ports/src/ime/pairing.ts#L41) | 1h 访问 + 30d 滚动 | **有** | **独立 `ime_authority_epoch`，秒级单/全设备撤权** | **当前最佳参考实现** |
| 远端节点租约 | [routes/nodes.ts#L332-L369](../../apps/daemon/src/routes/nodes.ts#L332-L369) | 受上限约束 | 无 | 推送签名撤租消息 | 离线节点依赖租约自然到期兜底 |

- **核心断层**：① KEK 缺受控续租路径（源码推断风险，直接影响日用目标，需先复现再修）；② [routes/trust-cells.ts#L51-L91](../../apps/daemon/src/routes/trust-cells.ts#L51-L91) 冻结/撤权未调用 `abortS2RunsForTarget`，在跑任务不会立即停住；③ 全局 `authority_epoch` 过粗，IME 已被迫单建域级版本号；④ 给人确认的业务意图有效期与给机器执行的短票据混为一谈。
- **提案（归入 A3 / 后续）与证伪条件**：先对 24h KEK 过期做可控时钟复现，再增加绑定钥匙串/锁屏状态的受控续租；将撤权统一接入中止在跑任务与清理未生效暂存态；中期借鉴 IME 引入按空间/按授权的分域版本号，将短命执行票据与用户显式托付解耦（托付有效且未撤权时由心跳续签短票据，撤权即停且旧权限不可续跑）。若自动续租在系统锁屏后仍允许静默解密，则必须收紧到系统解锁事件或空闲锁定阈值。

### 3.6 跨来源派生数据遗忘

- **现状（源码推断）**：
  - 单分区遗忘基础扎实：[compartment-shred.ts](../../apps/daemon/src/services/compartment-shred.ts) 先落 `pending_shred_compartments` 意图，遵守内核保全阻断，执行多库 `secure_delete`、FTS5 优化与严格 WAL 截断/压缩，并已在 5 处建立来源关联表（笔记块、旁注、Wiki 编译批、记忆检查点及 Bot 产物清洗）。
- **发现的断层（源码推断，跨 Space 残留待测试复现）**：
  1. **多存储手工扇出易漏**：内核共享 DEK 机制（`reuseDekFromRecordId`，[store.ts#L226](../../packages/kernel/src/store.ts#L226)）生产零引用，当前依赖 [bootstrap-stores.ts#L146-L171](../../apps/daemon/src/bootstrap-stores.ts#L146-L171) 手工逐表接入。
  2. **跨 Space 读取后的对话与轨迹残留**：遗忘源 Space 时，[shred-purge.ts#L189](../../apps/daemon/src/stores/shred-purge.ts#L189) 仅清理他区 `chat_turns` 的引用字段而保留派生答复与全文索引；[compartment-shred.ts#L249-L258](../../apps/daemon/src/services/compartment-shred.ts#L249-L258) 仅在销毁 Bot 时清理跨区 S2 轨迹，遗忘 Space 时未扫他区 S2 轨迹与快照。
  3. **跨 Space 记忆/综合/张力卡物理残留**：[lineage-closure.ts](../../apps/daemon/src/services/lineage-closure.ts) 在查询期用三值闭包拦截发布，但未物理清除存活 Space 中经 `derived_from` 派生的记忆、向量与综合记录。
  4. **非 Wiki 写入的挂载笔记与画布缺来源登记**：仅 [personal-wiki-compiler.ts#L433](../../packages/cognition/src/personal-wiki-compiler.ts#L433) 登记 `note_block_source_compartments`；[canvas-search.ts#L204-L218](../../packages/notes/src/canvas-search.ts#L204-L218) 仅置空存活画布引用字段，不清洗节点内已拷贝的派生文本。
  5. **全局 `compartment_epoch` 误杀**：任意分区遗忘（含盲测揭示销毁临时分区）推进全局版本号，源码路径会令其他 Space 暂停任务永久失效。
  6. **已知物理边界（诚实披露）**：见 [KERNEL_LIMITS.md](KERNEL_LIMITS.md) 与 `F-07.03`（内核效果表保留路径审计字符串、共享空间外发副本无法远程物理销毁、存储介质磨损均衡与系统备份不在应用层担保范围）。
- **提案与证伪条件**：近期不破冻结，先建立统一 `ShredParticipant` 注册表防遗漏，补齐遗忘 Space 时的跨区轨迹/派生对话/派生记忆与挂载块来源清理，并在 [tests/physical-edges.test.ts](../../tests/physical-edges.test.ts) 补跨 Space 遗忘回归测试；中期按复现证据在 L2 评估分分区版本号或按需启用共享 DEK。若全量跨区扫描导致遗忘耗时过长或锁竞争严重，则改为按来源分区建统一派生索引表替代扫描。

---

## 4. 分阶段演进路径（现状对齐路线图，不预设换引擎 / 分库 / 删 VM）

| 阶段 | 对齐路线图 | 范围边界与当前状态 | 冻结约束 |
| --- | --- | --- | --- |
| **近期 · 最小交接闭环** | **A1-2**（后端事件层保留，旧 Web 层已退役） | 后端 `note.updated` 广播已落地并保留（[a1-note-events.test.ts](../../tests/a1-note-events.test.ts) 4/4）；`fd0f6d0` 旧 Web 层两行诚实回执、`surface` 块保真与三方[并发重放](ROADMAP.md#a1-验收基线)保护已随旧 Web 退役，其验收门槛留待新前端延续。**默认 `continueRun: false`、人工段落保护与冻结内核不变。** | 严守 Ring-0/1 冻结 |
| 执行底座 · 本机对照已完成 | P0-PoC | [实验记录](../research/execution-recovery.md)支持先验证扩展 S2，暂缓引入两项 Pi 组件。仍需实测真实跨机、费用核对与跨来源遗忘 | 不改变当前依赖或内核 |
| **中期 · 恢复、托付与解耦** | **A2 / A3 + 后端全四波 `BE-W3 @ 2185432` 收官 & `FE-W2` + `FE-W3a @ f5be7fd` 全绿合入（生产默认未切）** | 后端隔离验收已覆盖：A2 个人单批只读恢复（[a2-turn-recovery.test.ts](../../tests/a2-turn-recovery.test.ts)）、A3-1 显式 Default B 单目录托付/`until_revoked`/三步撤权与对话撤权（仅 `explicit_default_b` 隔离配置）及 A3-2 后台离页执行/显式 `stop`/双进程 `SIGKILL` 对账（仅 `enableDetachedRuns=true` 隔离配置）；**生产默认维持 `legacy_trust_cell` 与 `enableDetachedRuns=false`、零存量迁移**；[演进实施计划](../plans/silan-evolution-plan.md)中 G1 契约冻结、Gate v2、设计体系 5/5、`FE-W1a/b/c/d`（`232` Tokens / `50` 组件 `65/65` + Studio `0 chunk warnings`）、**`FE-W2`（`69e4d73`）+ `FE-W3a @ f5be7fd`（Today / 个人 Wiki & 记忆 2.0 / `D3③` 自主预算治理 / 3–5 人共享空间含 `BE-W3 withdraw-share`，R2 `APPROVE` 0/0/0，`apps/web` `46/46 + 13/13 + 2/2 + 4/4` + `test:e2e:g2` PASS，输出 `.silan/dist-next/` 首屏 `274 kB` `0 chunk warnings`）**与**后端全四波 `G1 + BE-W1 + BE-W2 @ c05bd4b + BE-W3 @ 2185432`（CI `#51795043456` 绿，全部双签 `APPROVE`，根目录 `npm test` `532/532` + 三套评测基准全部 PASS `NFR=0`）**均已合入 `main`，当前前端推进最后一块核心能力拼图 **`FE-W3b`（对接 `BE-W3` C1 个人软件 / 无边画布 / B3 跨设备中继 / 支付邮件与升级回退）**，真模型 1 次冒烟（待配 LLM Key）、两台真机、实邮/真实支付与生产切换待后续验收与 Lev 批准。 | 严守 Ring-0/1 冻结 |
| **远期 · 证据驱动微调** | **v0.6 日用 → v1.0** | 仅在上层出现具体失败复现且经独立双签与 Lev 批准后，才评估 L2 内核微调（分域版本号、持久披露计数、外部效果查证闭环）、远端节点真实执行与基于 `SurfaceSpec`/`Playbook` 的个人 App 演进。 | 须上层复现 + 双签 + Lev 批准 |

---

## 5. 待 Lev 决定的不可逆架构与契约议题

以下重大取舍均保留给 Lev 基于实测证据决定，本轮不擅自修改生产策略或核心契约：

1. **执行底座的长期承诺**　[本地对照](../research/execution-recovery.md)支持先延伸 S2。只有在上游能减少长期维护、授权与效果保持单一归属、组件退出后仍能恢复与遗忘时，再评估正式接入。
2. **Default B 显式托付的存量迁移与边界**：存量已挂载空间默认不自动升级为已托付；确定首次明确托付的默认期限、预算上限与扩权提示方式。
3. **付款控制与独立钱包连接器（候选方案，尚未批准）**：是否引入独立钱包连接器及可选事先限额；明确额度并非默认开通，且浏览器、终端、第三方 MCP 等其他渠道的付款、订阅与提预算仍须独立强确认与硬限制。
4. **远程只读 MCP 与云模型默认外发策略**：接触 Space 私有内容或受外部不可信内容污染时，采用连接器级显式勾选 + 污染后外发确认，还是每次传出私有片段前确认。
5. **Ring-0 演进窗口（L2 不可逆契约）**：若多 Space 并发与盲测揭示真实复现全局版本号跨区误杀，是否批准小范围 L2 内核升级（分域版本号 + 持久化披露计数）。
6. **个人软件**　App 延续 Artifact 身份、数据、版本与权限边界。先复用 `SurfaceSpec` 和 `Playbook`。若真实旅程证实能力不足，再提请评估受限运行时。

---

## 6. 验收状态与未测边界

| 证据级别 | 已核验内容 | 边界与说明 |
| --- | --- | --- |
| 原型（历史） | [冬季刊交接（`fd0f6d0` 已退役）](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html) | 旧原型已从工作树退役，不约束未来视觉，也不代替新前端验收 |
| 确定性测试 | [架构门禁](../../tests/boundary.test.ts)与[交接复现](ROADMAP.md#a1-验收基线) | 脚本安排了模型调用，不能证明自主判断 |
| **源码推断** | 本文 §1–§3 的链路剖析（含 SSE 连接中止机制、KEK 24h 无续租、MCP/云模型双向污点断链、跨 Space 遗忘缺口等），均已核对对应源码路径与行号。 | 静态分析不等于已实测复现，不得替代真实验收。 |
| 真实运行 | [执行实验](../research/execution-recovery.md)在隔离目录运行本地进程并注入故障 | 浏览器切页、真实云模型、长驻授权过期与跨设备实机联调待验收 |
| 未测 | 生产默认开启显式托付/离页执行、真模型与新前端端到端交接、双端实机接管、KEK 24h 续租、跨空间派生遗忘清理 | 隔离后端单测不代替生产默认与真实验用，逐项核对原件、事件与权限。[F-01.07](FEATURE_MAP.md) 保持部分交付 |
