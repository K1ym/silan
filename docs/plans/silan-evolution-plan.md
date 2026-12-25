# Silan 全能力整合与前后端演进实施计划

> **文档状态：Lev 已批准方向（D1–D8，含 D3 修订）· 待独立计划评审清零后回写 `ROADMAP.md`**
>
> - **当前工作树基线（2026-12-25）**：线上已部署 `fd0f6d0` 保持不动，生产策略未切（维持 `authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`、零存量库迁移）；工作树内旧前端源资产已退役（仅保留 6 个独立 Logo），设计系统代码门禁维持七层 Logo-only v1（`components: []`），设计基础阶段 `1a` [颜色](../design/foundations/color.md)与[字体](../design/foundations/typography.md)已由 Lev 锁定（B / B / A），阶段 `1b` 其余基础项正在并行推进（**本计划不修改、不提前引用任何未定稿的阶段 `1b` 样张**）；后端（`apps/daemon`、`apps/cli`、`packages/*`）继续独立有效。
> - **修改边界声明**：本计划**未修改** `ROADMAP.md`、`NOW.md`、`ARCHITECTURE.md`、`FEATURE_MAP.md`、`DESIGN_SYSTEM.md`、任何源码、Schema、生产策略或冻结的 Ring-0/1；Lev 已于 2026-12-25 批准 D1–D8 方向（含 D3③ 预算自主化与后台受控 Harness 路由修订），待独立计划评审清零阻塞项后，再按已批准口径同步回 [路线图](../architecture/ROADMAP.md#direction-review) 并拆波实施。

活契约锚点：[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [路线图](../architecture/ROADMAP.md#direction-review) · [架构取舍](../architecture/ARCHITECTURE.md) · [功能地图](../architecture/FEATURE_MAP.md) · [技术栈](../architecture/TECH_STACK.md) · [研发与验收](../DEV_WORKFLOW.md) · [品牌规范](../brand/BRAND_GUIDELINES.md) · [设计系统](../design/DESIGN_SYSTEM.md)

调研与历史计划锚点：[2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md) · [CLS-RSI 精读](../research/cls-rsi-self-improvement-analysis.md) · [MiniMax Bunny 调研](../research/minimax-bunny-attention-harness-analysis.md) · [Alma 代码级审计](../research/alma-vs-silan-architecture-audit-analysis.md) · [执行与恢复实验](../research/execution-recovery.md) · [记忆 2.0 与个人 Wiki 调研](../research/memory-v2-personal-wiki-research.md) · [画布与动态 UI 调研](../research/v055-craft-canvas-surface-oss-research.md) · [交接复现页](agentic-os.md) · [授权基线](authorization-journey.md)

---

## 1. 文档定位、状态声明与两类任务分界

本计划的唯一职责，是将 Silan **现有六份活契约、`ROADMAP.md` 与 `FEATURE_MAP.md`（`F-01`..`F-09`）** 同 **2026-12 三项外部标杆调研（CLS-RSI × MiniMax Bunny × Alma）及既有技术调研（执行与恢复、记忆 2.0 × 个人 Wiki、画布 × `SurfaceSpec`）** 融会贯通，产出一份严格区分 **前后端共享契约、后端分波次需求（Ring-1.5 / Ring-2）与前端分波次需求（设计系统七层生长）** 的统筹实施方案。

为防止调研启发悄悄改写既有产品承诺，或把待评审改善与已冻结主线混为一谈，下表严格切分 **既有已批准主线** 与 **本次调研新增改善（Lev 2026-12-25 方向已批 · 待独立计划评审清零）**：

| 维度 | 既有已批准主线（来自活契约与 `ROADMAP.md`） | 本次 2026-12 调研新增改善（Lev 2026-12-25 方向已批 · 待独立计划评审清零） | 不可逆 / 须 Lev 显式批准闸门 |
| :--- | :--- | :--- | :--- |
| **共同工作现场与交接（A1–A4）** | 后端 `note.updated`、A2 单批恢复、A3-1 `explicit_default_b`/`until_revoked`/`finite` 与 C3 撤权、A3-2 离页/主动停/`SIGKILL` 对账、A4 后端单笔记原件引用（[NOW.md#L44-L55](../product/NOW.md#L44-L55)）；A4 正常界面闭环待新前端重建后验收 | ① **客户端纯 TS 状态对账器（9 规则 + 游标栅栏）** 作为新前端首条代码门禁（Alma PM-011）；<br>② **A3 Outbox 投递水位线 + 回合边界合批 + 协议级无结论静默收尾 + ~450 字金字塔回执**（Bunny 机制一/四） | 生产默认策略切换（`legacy_trust_cell` → `explicit_default_b`、`enableDetachedRuns=false` → `true`）、存量零静默迁移口径与正式打标须 Lev 批准 |
| **跨执行器与长程运行（B1）** | 授权内同一成果跨执行器接续（`S2 → Pi → Codex → Pi` 与 `Codex → Codex`）；有限历史本地定向 23 项已过（[b1-executor-history.test.ts](../../tests/b1-executor-history.test.ts)） | ① **Brain 轮次在当前 Space 舱室落盘 Pi/Codex 原生会话**（解耦 `botCompartmentId` 依赖）；<br>② **跨 `S2 ↔ Pi ↔ Codex` 持久化 `active-work` 短块**（硬标识符零转述丢失，Alma PM-357）；<br>③ **代码锁死委派深度 1 + 原话直拼 `user_words` + >4k 回报首尾截断** + 可选 `@Bot` 90/10 配模（Bunny 机制三，单线 $K=1$ 禁用） | 执行底座继续优先扩展 S2（[execution-recovery.md#L3](../research/execution-recovery.md#L3)）；未来若正式引入上游执行底座须过退出成本复核与 Lev 批准 |
| **长期判断与 Memory 2.0（B2）** | 换对话、换措辞、换模型找回依据、本期例外、下期恢复与草稿真实状态（`F-02.01`–`09`、`F-05.03`）；后端已有 `memory_embeddings`、`compilePersonalWiki` 与混合检索路由 | ① **S2 压缩水位前移（91.8%/98.4% 同步阻塞 → 60%–70% 软线）+ 外置活跃约束短块**（Bunny 机制二）；<br>② **配对负翻转率（NFR）门禁 + Playbook V2 只读影子回归（复用 Ring-1 `runShadowTap`）+ 激活版本回滚指针**（CLS-RSI）；<br>③ **偏好选样先局部试跑再升 `L0` + 睡眠期效用降权归档**（CLS-RSI）；<br>④ **中文聚类防塌缩护栏**（相对分位 + 簇上限 + FTS5 双验，坚持纯 SQLite BLOB 0 原生 `sqlite-vec` 依赖，Alma PM-024）；<br>⑤ **用户自主/超阈轻询问预算策略 + 后台整理支持路由至既有受控 Harness（`Codex / Claude CLI / Pi / ACP`，只读沙箱/防泄密/零直写库）**（Lev 2026-12-25 D3③ 修订） | D3 方向已获 Lev 批准；具体首次启用/超阈轻询问交互样张纳入 `FE-W0` 原型评审，生产默认行为变更须经独立评审与 Lev 放行 |
| **多端中继与个人软件（B3 / C1）** | B3 两台真机真实产物与撤权（`F-06.06`）、轻待命中继（`F-04.06`）；C1 个人软件延续 Artifact 身份/数据/手改/版本且演化不扩权（复用 `SurfaceSpec` / `Playbook` / `Canvas`） | ① **零落盘出站 WSS 拓扑 + 显式 `replaced` 接管终态**（Alma PM-266），底层严格守住 Silan `X25519/Ed25519/XChaCha20-Poly1305` E2EE；<br>② **按错单成本分级触发既有的 `sealed_runs` 洁净室复核**（反制“每单必挑错”与“全量重审”，Bunny）；<br>③ **极简回归事故索引门禁**（Alma Postmortem 纪律） | 独立钱包连接器与预授权额度维持未批准候选；若未来需要受限 App 运行时或 L2 内核微调（分域版本号/持久披露计数），须上层失败复现 + 独立双签 + Lev 批准 |
| **设计系统与新前端重建** | 遵守 [DESIGN_SYSTEM.md §8](../design/DESIGN_SYSTEM.md#8-建设节奏2026-12-24-确立2026-12-25-校准) 生长顺序（先基础→组件→模式→页面）、四区对标与阶段 `1a`（B / B / A）锁定取值 | 将 **纯 TS 客户端状态对账器** 前置于框架页面之前，把 **金字塔回执与 Manus 实时状态唇条** 纳入阶段 `3–4` 智能体组件与模式规范 | 每阶段基础/组件/模式/页面离线样张、门禁 v1→v2 升级、新前端 UI 库选型与生产视觉均由 Lev 批准 |

---

## 2. 一图看懂：全能力整合矩阵（调研 × Roadmap × 功能编号）

### 2.1 全能力整合主矩阵

| 演进板块 | Roadmap 位置与现状 | 关联功能编号（`FEATURE_MAP.md`） | 外部标杆与既有技术调研落点 | 后端波次 | 前端波次 |
| :--- | :--- | :--- | :--- | :---: | :---: |
| **A4 · 共同工作日用闭环** | 后端单笔记原件引用事实保留（4/4）；正常界面闭环待新前端（`v0.5.5` 战役一核心出口） | `F-01.03`、`F-01.05`–`F-01.08`、`F-06.01` | **Alma PM-011**（纯 TS 9 规则客户端状态对账器）、**Bunny 机制一/四**（A3 Outbox 水位线 + 静默收尾 + ~450 字金字塔回执直达原件）、[execution-recovery.md](../research/execution-recovery.md)（A3-2 解耦与重放禁令） | `BE-W1` | `FE-W1` → `FE-W2` |
| **B1 · 跨执行器连续性** | 授权内 `S2 → Pi → Codex → Pi` 与 `Codex → Codex`；本地有限历史 23 项已过，缺 Brain 会话槽位与跨执行器工作块 | `F-05.03`、`F-06.01`、`F-06.03`、`F-06.05` | **Alma PM-357 / PM-363**（跨执行器持久化 `active-work` 硬标识符、Daemon 状态机防 `argv` 抖动）、**Bunny 机制三**（深度硬锁 1 + 原话直拼 + >4k 截断 + `@Bot` 可选 90/10 配模） | `BE-W1` | `FE-W2`（展示态映射零改 UI） |
| **必要治理 · 安全与运行底座** | 进行中（`memory POST/PATCH` 3 项合成保护已补，非全局保证；`verify-frontend` 守退役边界） | `F-01.07`、`F-08.01`–`F-08.07`、`F-06.04`、`F-06.07` | **Silan 架构深审**（S2 三态污点、KEK 24h 续租、跨 Space 派生彻底遗忘注册表、`bwrap` 孤儿核对）、**Alma 事故纪律**（命名回归测试 + 1 行根因索引）、**CLS-RSI 安全红线**（污点闭合前禁外部轨迹自动提炼规则） | `BE-W1` | `FE-W1`（410 彻底遗忘清理）/ `FE-W3`（隐私与权限中心） |
| **B2 · 长期判断与 Memory 2.0** | 战役二核心：跨对话/换措辞/换模型找回依据与例外；后端已有向量表/Wiki 编译，首轮漏线索且对词敏感 | `F-02.01`–`F-02.09`、`F-05.01`–`F-05.07` | **Bunny 机制二**（S2 60%–70% 软线压缩 + 外置约束短块 + 原文检索）、**CLS-RSI**（NFR 门禁、Playbook V2 影子回归、`preference-samples` 局部缓冲、睡眠期主动归档剪枝）、**Alma PM-024 & 中文塌缩**（坚持纯 SQLite BLOB `Int8` + 中文聚类防塌缩护栏）、[memory-v2-personal-wiki-research.md](../research/memory-v2-personal-wiki-research.md) | `BE-W2` | `FE-W3`（Today / Wiki / 边注 / 复盘 / 偏好小样） |
| **B3 · 两台真机与轻待命中继** | 战役二多端目标：默认节点仅回显 SHA-256 摘要、中继仅为内存信箱 | `F-04.06`、`F-06.06`、`F-04.05` | **Alma PM-266 & `alma-relay` 拓扑**（零落盘出站 WSS + 显式 `replaced` 接管态，**保留 Silan `X25519/Ed25519/XChaCha20-Poly1305` E2EE**）、[execution-recovery.md](../research/execution-recovery.md)（保持单授权真源与可退出性） | `BE-W3` | `FE-W3`（设备状态 / 远端派发 / 一键吊销 / 移动 PWA） |
| **C1 · 个人软件成长与轻协作** | 战役三核心：App = 可运行可演进 Artifact；后端画布/`SurfaceSpec`/报价存储就绪，缺完整前端与演化闭环 | `F-01.06`、`F-03.01`、`F-03.06`–`F-03.07`、`F-07.01`–`F-07.03` | [v055-craft-canvas-surface-oss-research.md](../research/v055-craft-canvas-surface-oss-research.md)（JSON Canvas 1.0 + SQLite 节点变基 + 零 `eval` `SurfaceSpec`）、**CLS-RSI MVP-1**（Playbook V2 演化配对回归与版本回退）、**Bunny 持有成本公式**（按需加载控前缀税） | `BE-W3` | `FE-W3`（Canvas / `SurfaceSpec` 活卡片 / Today 钉选 / 共享空间） |
| **设计系统与新前端重建** | 旧前端退役、Logo-only v1 生效、阶段 `1a` 定稿（B / B / A）、阶段 `1b` 并行进行中 | 贯穿 `F-01`–`F-08` 全部 Web 入口 | [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md) 七层架构 + 四区对标（左 Apple/Dia/Arc、中 Codex、右 Craft、弹出与实时状态 Manus）+ **Alma PM-011**（状态对账器先行）+ **Bunny**（1 分钟金字塔回执） | 契约零漂移（`packages/contracts`） | `FE-W0` → `FE-W1` → `FE-W2` → `FE-W3` |
| **`v0.6` · 14 天真实日用与桌面交付** | 日用出口里程碑（待 A4/B1/B2/B3/C1 走通后进入） | `F-01.01`–`F-01.04`、`F-03.02`–`F-03.05`、`F-04.01`–`F-04.05`、`F-09.01`、`F-09.03`–`F-09.04` | Electron 桌面薄壳（`<= 300` 行壳 + 托管本地 Daemon + 全局呼出）、`silan-ime` Android M5 真机联调、迁移前快照回退、全站双语与无障碍真机走查 | `BE-W3` 收口与打包快照 | `FE-W3` 收口与 14 天日用 |

> **远期边界（不进入本轮施工，仅保留契约接口）**：`v0.7` 主动协助（Skydive 级按需跨应用桌面协同 `F-06.02` 升维、事件与日程触发、语音、可移植配方）、`v1.0` 跨用户联邦委托（`F-07.04`–`F-07.06`）与数据门控 `S3` 本机小决策模型（`F-09.05`，待脱敏回放集达标后通过 Ring-1 `runShadowTap` 评估）严格留在路线图对应里程碑与 [Parking Lot](../architecture/ROADMAP.md#3-parking-lot-out-of-scope-until-triggered)。

### 2.2 坚持保留的 Silan 护城河与「绝不照搬」红线

| 类别 | Silan 坚持守住的护城河 | 明确「绝不照搬」的外部做法与理由 |
| :--- | :--- | :--- |
| **产品形态** | **Artifact-First 共同工作现场**：人直接打开/手改动态笔记、挂载文件、画布与个人工具，对话是协作入口而非信息黑洞（[PRODUCT_DIRECTION.md#L16-L20](../PRODUCT_DIRECTION.md#L16-L20)）。 | **绝不照搬** Bunny 的「单聊天框总管吞噬成果主舞台」形态，亦不在非代码空间塞入 Git/分支/终端等开发者专属 UI（[AGENTS.md](../../AGENTS.md) 零开发者沙文主义）。 |
| **架构分层** | **Ring-0（`kernel-v0.1.1`）与 Ring-1（`packages/vm`）冻结**：零业务词表、零外部 npm 依赖、完整 2PC 与 Hash Chain（[boundary.test.ts](../../tests/boundary.test.ts)）。 | **绝不**为适配外部组件或研究机制向 Ring-0 塞入业务名词；**绝不**照搬 Go/MyGo WASM 跨语言重写或 `herdr` 终端窗格劫持。 |
| **隔离与防泄密** | **Linux `bwrap --unshare-all` 硬沙箱**（[packages/sandbox/src/index.ts#L37](../../packages/sandbox/src/index.ts#L37)）、外部执行器无写权 `forceScratchCwd: true`、[OutboundLeakFirewall](../../packages/secrets/src/leak-firewall.ts#L72) 与 RAM 临时凭据租约。 | **绝不照搬** Alma `bunSandbox.ts` 默认开网轻沙箱，绝不取消 `forceScratchCwd` 或在缺 `bwrap` 时静默降级裸宿主执行。 |
| **加密与中继** | **`X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305`** 信封，AAD 强绑定 `fencingToken/authorityEpoch/seqNo` 与 `E2eeReplayGuard`（[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)），配 DPoP + 衰减 `CapToken`。 | **绝不**放弃自家 E2EE 密码套改用 `alma-relay` 的独立 P-256 套件。 |
| **记忆与彻底遗忘** | **五作用域白盒记忆、双时间单头血缘、`HumanBlockProtectedError` 人工块保护与 0 字节物理彻底遗忘**（[compartment-shred.ts#L45-L49](../../apps/daemon/src/services/compartment-shred.ts#L45-L49)）。 | **绝不**采用带墓碑复活风险的 `Yjs`、破坏单库原子清零的外部图/向量双引擎（Neo4j/LanceDB），或阶段 1 默认必选跨平台易炸的原生 `sqlite-vec`（Alma PM-024）。 |
| **自演化边界** | **确定性代码边界 + 人类最终确认阀 + 零重复副作用只读影子重放（`runShadowTap`）**。 | **绝不**允许 Agent 自动改写工具/中间件源码；**绝不**无人类确认自动修改全局常驻提示词或 `harness-policy.json`；**绝不**照搬 CLS-RSI 在线高成本多探针重跑（527M Token）或论文超参自动放行。 |
| **注意力与开销** | **按需激活与用户自主开销治理**：后台整理、记忆提炼、Wiki 编译与剪枝采用**用户自定预算/超阈轻询问策略**（告别生硬固定比例封顶，支持自定义日/月上限、按需运行或路由至已配置受控 Harness 复用订阅/本机额度，绝不静默扣费），同时保持 Prompt Cache `>= 70%`、`deferMcpToolThreshold: 6`。 | **单任务（$K=1$）绝不硬套协调层**（避免多烧 31%–41% Token）；**绝不**默认给普通用户开 20 路待确认积压、强制“每单必挑错”或全量 40% 算力盲审；**绝不**把直接写库或跨 Space 读取权交给后台外部 Harness。 |

---

## 3. 前后端共享契约层（Contracts & Parallel Boundary）

### 3.1 零手工双份契约：前后端完全并行的机制保障

吸取 `fd0f6d0` 旧前端手工镜像 `v05Contracts.ts` 漂移的教训（[ARCHITECTURE.md#L50](../architecture/ARCHITECTURE.md#L50)），新演进期前后端并行遵循三条铁律：

1. **单一契约真源**：所有前后端交互类型、校验 Schema、错误码枚举与 WS 事件载荷全部定义在 [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)（仅依赖 `zod`，浏览器安全零 Node 依赖）。新前端 `apps/web` 直接消费 `packages/contracts` 浏览器安全导出（若构建工具链受阻，则由脚本从 Zod 自动生成只读 `.d.ts` 并加 CI 零差异门禁，**永久禁止手工抄写第二份类型文件**）。
2. **三段职责隔离**：后端 `apps/daemon` 只发布系统事实与受控动作接口；新前端 `apps/web`（`application` 层）独占协议适配、纯 TS 状态对账与事件订阅；共享 UI 六层 `packages/ui`（`foundation`–`patterns`）与 `apps/ui-docs` 严格零业务 I/O、零权限裁决、零 daemon 客户端导入（[DESIGN_SYSTEM.md#L46](../design/DESIGN_SYSTEM.md#L46)）。
3. **契约先锁、双轨并行**：每个汇合闸门前先合入 `packages/contracts` 只读契约与确定性夹具（Fixtures），后端依契约推进真实运行时与 SQLite/Kernel 集成，前端依同一契约推进纯 TS 状态对账器、设计系统样张与组件实现，两端零互等阻塞。

### 3.2 五组核心共享契约

| 契约组 | 核心契约对象与真源锚点 | 后端强制保证（Ring-1.5 / Ring-2） | 前端强制保证（纯 TS 对账器 + `application`） | 失败/竞态防假绿底线 |
| :--- | :--- | :--- | :--- | :--- |
| **C-1 · 状态对账与单调游标栅栏** | `WsHub` 递增游标（[ws-hub.ts#L40-L43](../../apps/daemon/src/runtime/ws-hub.ts#L40-L43)）、`daemon_events` 全事件表（[v04-web-live.ts](../../packages/contracts/src/v04-web-live.ts)）与新增零框架 `ThreadStateLedger` 契约 | ① WS 握手前鉴权，按 `afterCursor` 无缺口无重复追赶；<br>② 所有权威快照响应（会话、运行实况、笔记、托付）附带单调 `snapshotCursor` 或版本锚点；<br>③ 彻底遗忘发墓碑事件并对后续读取返 `410 CompartmentShredded` | ① **9 规则纯 TS 状态对账器**先于 UI 框架落地；<br>② HTTP/SWR 响应的 `snapshotCursor < localAppliedCursor` 时**拒绝覆写**流式进行中回合；<br>③ 收到 `410` / 墓碑即物理清出本地缓存且防旧响应回魂；<br>④ 主动停止后丢弃迟到流片段 | 严禁靠组件本地 `useState` 拼凑流态；过期快照、乱序重连、409/410 与双端并发必须在无浏览器单测中 100% 确定性覆测 |
| **C-2 · 离页 Outbox 与两行诚实/金字塔回执** | `GET /api/spaces/:id/turns?includeRecovery=1&includeRunStatus=1`（[conversations.ts#L141-L144](../../apps/daemon/src/routes/conversations.ts#L141-L144)）、`GET/POST /api/spaces/:id/s2/runs/:runId[/stop]`（[s2-runs.ts#L148](../../apps/daemon/src/routes/s2-runs.ts#L148), [L219](../../apps/daemon/src/routes/s2-runs.ts#L219)）、`resume-runner.ts` 回执与 `OutboxDeliveryCursor` | ① 严格分开“已发生动作”与“剩余任务”，透出 `effectState`、`replayForbidden: true`、`unknownEffectIds` 与单调 `costState`（`unsettled > estimated > reported > none`，[run-status.ts#L214](../../apps/daemon/src/s2/run-status.ts#L214)）；<br>② 重启收敛为 `interrupted(daemon_restart)` 绝不自动续跑；<br>③ Outbox 记录投递水位线，多任务在回合边界合批、无新结论静默收尾 | ① 回执 UI 强制分两行渲染（第一行已落盘动作，第二行剩余任务/新暂停/未知结果），新暂停优先；<br>② 离页任务结论按 **~450 字三层金字塔**（首句直答 + 原件直达链接 + 至多 3 条依据 + 唯一待确认项）呈现；<br>③ `replayForbidden: true` 时禁用盲目重放按钮；<br>④ 切页/卸载/断连只退订，**绝不调用 `/stop`** | 拒绝、部分回滚、`continueRun: false`、续跑抛错、`OutcomeUnknown`、重启中断均**不得**收折为「已完成」；未透传批准附言不得暗示已采纳 |
| **C-3 · Default B 一次/持续托付与撤权即停** | `WorkspaceGrantTermSchema` & `WorkspaceGrantDecisionSchema`（[v055-workspace-grants.ts#L74-L207](../../packages/contracts/src/v055-workspace-grants.ts#L74-L207)）、`GET/POST /api/spaces/:id/grants`（[grants.ts#L33](../../apps/daemon/src/routes/grants.ts#L33), [L75](../../apps/daemon/src/routes/grants.ts#L75)）、`revokeWorkspaceGrantThreeStep`（[workspace-grants.ts#L160](../../apps/daemon/src/services/workspace-grants.ts#L160)） | ① 显式判别期限 `{ kind: "until_revoked" } \| { kind: "finite", expiresAtMs }`，有限期优先，缺字段/哨兵值/旧 `TrustCell` 一律 fail-closed；<br>② 严禁发放永久执行凭证，每回合/每批仍签 10 分钟短期 Cap 并每文件实时核验 `(grantId, grantVersion)`；<br>③ C3 撤权在锁外三步即时中止目标目录在跑任务，续跑强制空工具，绝不动已写稿件 | ① 对话内按需浮出单张简短确认卡（绝不导向设置页或模式选档）；单次任务不诱导长期托付；<br>② 同一 `suspendedFiberId` 在全入口共享唯一一次决定，撤权后同步失效旧卡；<br>③ `application` 传输层严禁剥离 `grantDecision` 降级重试；<br>④ `ai` 确认卡纯 Props 渲染，不自行判定授权资格 | 保留未授权对照（单文件 5/6、双文件 6/6）；五类确认边界（首次托付、扩权越界、真实付款/提预算、对外不可逆承诺、污染后外发）与停止/撤权/撤回/遗忘四分独立 |
| **C-4 · 原笔记直达、`baseRevision`、人工块与 `surface` 保真** | `note.updated`（[note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45)、[routes/notes.ts#L417](../../apps/daemon/src/routes/notes.ts#L417)）、`touchedNotes`（[turn-recovery.ts#L40](../../apps/daemon/src/s2/turn-recovery.ts#L40)）、`HumanBlockProtectedError`（[edits.ts#L146](../../packages/notes/src/edits.ts#L146)）、`SurfaceSpecV1`（[v055-surface.ts](../../packages/contracts/src/v055-surface.ts)）、安全公式（[v055-surface-formula.ts#L10](../../packages/contracts/src/v055-surface-formula.ts#L10)）、[canvases.ts#L285](../../apps/daemon/src/routes/canvases.ts#L285)、[today.ts#L152](../../apps/daemon/src/routes/today.ts#L152) | ① 直写、批写与恢复落盘后均发真实单调版本 `note.updated`；<br>② `baseRevision` 乐观锁与人工块硬保护永不放宽；<br>③ 批次撤回保留外部手改且不误套独立保存笔记；<br>④ 画布严格兼容 Obsidian JSON Canvas 1.0 `.canvas`，`SurfaceSpec` 公式零 `eval` | ① 对话回执直接给出可点击「打开原件」入口，直达同一份动态笔记并自动消费 `note.updated` 原位刷新；<br>② 编辑相邻段落保存时，未改动 `surface` 块的 ID、类型、参数、公式与归属 100% 保真零降级；<br>③ 发生并发 `baseRevision` 冲突时执行三方规划：仅重放无冲突变更，遇同块冲突或基线不全即停并保留双方原文 | 严禁凭客户端本地草稿假装模型已重读新版本；严禁保存普通文本时将相邻 `surface` 块降级为 `paragraph`；严禁重放差异误删服务端新增段落 |
| **C-5 · 轻待命中继 E2EE + `replaced` 接管态** | `E2eeEnvelopeV1`（[e2ee-envelope.ts#L71-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L71-L120)）、`StandbyRelay`（[standby-relay.ts#L73](../../packages/ports/src/relay/standby-relay.ts#L73)）、IME/设备配对 DPoP（[pairing.ts#L42](../../packages/ports/src/ime/pairing.ts#L42)）与新增中继 `RelaySessionControl` | ① 中继零落盘、只存令牌哈希与在线会话表，零明文可见；<br>② 同配对主体新主机接管时向旧连接下发显式 `replaced` 终态，新主机递增 `fencingToken`；<br>③ 远端节点严格校验 `authorityEpoch`/`fencingToken`/`seqNo` 及 `E2eeReplayGuard` | ① 旧主机/客户端收到 `replaced` 立即停止自动重连，直至用户显式干预；<br>② 手机/桌面端清晰展示“资料停留在哪台设备、当前中继/直连状态、一键吊销该设备权限”；<br>③ 合盖期间离线发送的消息/暂停令明确标示「待主机上线接手」，绝不伪装已在远端执行 | 双机复用同一配对码零重连风暴、零脑裂；旧主机迟到帧 100% 被 `fencingToken` 拦截；中继内存与磁盘 0 字节明文 |

---

## 4. 后端需求与分波次实施计划（Backend Track · 零 Ring-0/1 改动）

> **四环合规与三项本地源码实证基线**：以下全部后端波次严格限定在 **Ring-1.5**（`packages/{contracts,secrets,memory,notes,cognition}`）与 **Ring-2**（`packages/{ports,sandbox}`、`apps/{daemon,cli}`、`evals/`），**冻结内核 `packages/kernel`（Ring-0）与 `packages/vm`（Ring-1）零改动**。实施前须锚定三项经本地工作树逐行核实的实证事实：
>
> 1. **实证事实一（B1 跨执行器已通有限历史，残留缺口已精确锁定）**：`pi-adapter.ts` 沙箱与进程内双路径（[pi-adapter.ts#L209](../../packages/ports/src/executor/pi-adapter.ts#L209)、[#L378](../../packages/ports/src/executor/pi-adapter.ts#L378)）及 `codex-adapter.ts`（[codex-adapter.ts#L320](../../packages/ports/src/executor/codex-adapter.ts#L320)）均已调用 [formatExternalExecutorHistory](../../packages/ports/src/executor/s2-adapter-helpers.ts#L284)，B1 定向 **23 项通过**（[b1-executor-history.test.ts](../../tests/b1-executor-history.test.ts)）。**真正残留的缺口**是：① 原生会话持久化强绑定 `req.botCompartmentId`（[pi-adapter.ts#L156-L186](../../packages/ports/src/executor/pi-adapter.ts#L156-L186)、[#L353](../../packages/ports/src/executor/pi-adapter.ts#L353)、[codex-adapter.ts#L216-L235](../../packages/ports/src/executor/codex-adapter.ts#L216-L235)），导致主智能体 Brain 轮次无法落盘原生会话；② 缺少跨 `S2 ↔ Pi ↔ Codex` 共享的持久化 `active-work` 工作状态短块。
> 2. **实证事实二（Silan 已有更强的 E2EE 底座，中继仅借拓扑与 `replaced` 态）**：Silan 已在 [e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120) 落地 `X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305` 与 AAD 强绑定 `fencingToken/authorityEpoch/seqNo` 及 `E2eeReplayGuard`。因此 B3 轻待命中继**只借 `alma-relay` 零落盘出站 WSS 拓扑与 PM-266 `replaced` 接管态，坚决守住自家加密与 DPoP/`CapToken` 授权**。
> 3. **实证事实三（S2 压缩水位实测高达 91.8% / 98.4% 且同步阻塞）**：[harness-policy.json#L22-L25](../../config/s2/harness-policy.json#L22-L25)（`reserveTokensRatio: 0.2`, `reserveTokensCap: 16384`）与 [s2-recovery.ts#L229-L249](../../packages/cognition/src/s2-recovery.ts#L229-L249) 导致 200k 窗口在 `91.8%`、1M 窗口在 `98.4%` 才在请求前同步 `await` 触发压缩。必须前移至 **60%–70% 软线**并外置活跃约束短块，同时打通 `doc_search(sources:["history"])` 检索通道。

### 4.1 `BE-W1` · A4/B1 收口 + 必要治理 + 长程防失忆与运行时补缺

- **目标**：把后端战役一（A4/A3）与 B1 跨执行器连续性补齐为可稳定供新前端消费的完整事实层，并一次性清零当前高危运行时治理缺口（敏感保护、三态污点、KEK 24h、跨区彻底遗忘、`bwrap` 孤儿核对），为 G1/G2 汇合做好零欠账准备。
- **关联功能编号**：`F-01.05`、`F-01.06`、`F-01.07`、`F-01.08`、`F-05.03`、`F-06.01`、`F-06.05`、`F-08.02`–`F-08.05`。
- **源码锚点（实读核验）**：
  - A4/A3 续跑与离页：[turn-recovery.ts#L37-L65](../../apps/daemon/src/s2/turn-recovery.ts#L37-L65)、[resume-runner.ts#L353-L396](../../apps/daemon/src/s2/resume-runner.ts#L353-L396)、[run-status.ts#L214-L360](../../apps/daemon/src/s2/run-status.ts#L214-L360)、[s2-runs.ts#L148-L232](../../apps/daemon/src/routes/s2-runs.ts#L148-L232)、[detached-runs.ts#L22-L30](../../apps/daemon/src/runtime/detached-runs.ts#L22-L30)、[ws-hub.ts#L40-L43](../../apps/daemon/src/runtime/ws-hub.ts#L40-L43)、[a4-note-refs.test.ts](../../tests/a4-note-refs.test.ts)。
  - B1 跨执行器：[pi-adapter.ts#L156-L209](../../packages/ports/src/executor/pi-adapter.ts#L156-L209), [#L353-L378](../../packages/ports/src/executor/pi-adapter.ts#L353-L378)、[codex-adapter.ts#L212-L235](../../packages/ports/src/executor/codex-adapter.ts#L212-L235), [#L320](../../packages/ports/src/executor/codex-adapter.ts#L320)、[s2-adapter-helpers.ts#L284](../../packages/ports/src/executor/s2-adapter-helpers.ts#L284)、[s2-compaction.ts#L191-L244](../../packages/cognition/src/s2-compaction.ts#L191-L244)。
  - 必要治理：[routes/memory.ts#L112-L137](../../apps/daemon/src/routes/memory.ts#L112-L137)、[s2-middleware.ts#L179](../../packages/cognition/src/s2-middleware.ts#L179)、[s2-kernel.ts#L252](../../packages/cognition/src/s2-kernel.ts#L252)、[mcp/index.ts#L264](../../packages/ports/src/mcp/index.ts#L264)、[kek-manager.ts#L14](../../packages/secrets/src/kek-manager.ts#L14)、[routes/trust-cells.ts#L32-L61](../../apps/daemon/src/routes/trust-cells.ts#L32-L61)、[compartment-shred.ts#L249-L315](../../apps/daemon/src/services/compartment-shred.ts#L249-L315)、[shred-purge.ts#L186-L190](../../apps/daemon/src/stores/shred-purge.ts#L186-L190)、[packages/sandbox/src/index.ts#L243-L248](../../packages/sandbox/src/index.ts#L243-L248)。
- **改动范围**：
  1. **A4 后端与 A3 Outbox 投递契约**：将已落地的 `touchedNotes` 原件回执（默认同步路径 4/4）扩展到 A3 离页续跑路径；在 `resume-runner.ts` 补齐批准附言透传、续跑前注入紧凑“暂停期间人工手改增量提示”（保持静态前缀稳定）、续跑完成后接入 `schedulePostTurnMemoryDistill`；在 `detached_runs` + `WsHub` 上补齐 **Outbox 投递水位线**（精确投递一次、回合边界 60s 合批限流、协议级无新结论静默收尾），并在响应快照中透出 `snapshotCursor` 供前端对账器做单调栅栏。
  2. **B1 跨执行器闭环与委派硬边界**：
     - 解耦 `pi-adapter.ts` / `codex-adapter.ts` 对 `botCompartmentId` 的强绑定，允许 Brain 主智能体在当前 Space 舱室内使用显式会话槽位落盘原生会话，并绑定同舱室彻底遗忘清理；
     - 下沉跨 `S2 ↔ Pi ↔ Codex` 共享的持久化 **`active-work` 工作状态短块**（承载当前任务目标、已读/已改路径与 `revision`、生效限制/本期例外、悬而未决项，由代码确定性注入而非仅留于消息数组）；
     - 在外部执行器与 `@Bot` 委派入口以代码硬锁三件套：**委派深度上限 `1`**、**末尾原样附带用户原话 `user_words`**、**`> 4,000` tokens 回报自动首尾各 `800` tokens 截断 + 原文轨迹指针**；提供可选的「强脑统筹 + 快手执行（90/10）」`@Bot` 后台配模预设（单任务 $K=1$ 保持直连）；
     - 统一以 Daemon `runId / sessionId` 状态机追踪外部执行器生命周期，绝不解析子进程 `ps/argv` 猜测会话态（防 PM-363）。
  3. **必要治理全路径闭环**：
     - 敏感信息防护由 `memory POST/PATCH`（`memory-secret-governance.test.ts`）扩展覆盖笔记写入、剪藏入库、外部执行器输出与导出边界；同步收口受控网关兼容且不降级隔离边界；
     - 接通 S2 **“公开 / 空间私有 / 外部不可信”三态污点追踪**（取代 `s2-middleware.ts:179` 与 `s2-kernel.ts:252` 硬编码 `L_public`），闭环「接触外部网页/邮件/第三方 MCP 后触发外发或跨界写」强制轻量确认，并将云模型外发与 `getEgressLog` 接入隐私审计视图；
     - 补齐 `routes/trust-cells.ts:28-30` 代码注释记录的并发单目录 `targetScope` 细分缺口（现有 `abortS2RunsForTrustCell` 已接入但尚未按目录区分同主体并发运行）；
     - 先做可控时钟复现 KEK 24h `LeaseExpired`，再增加绑定钥匙串/活跃会话的受控续租路径（锁屏或闲置超时不静默续解）；
     - 建立统一 `ShredParticipant` 注册表，补清遗忘源 Space 时存活空间内的跨区派生对话正文/FTS、他区 S2 轨迹/快照、经 `derived_from` 派生的记忆/向量与挂载画布拷贝文本；
     - 落地极简 **回归事故索引门禁**（高危回归均固化命名回归测试 + 1 行根因索引）。
- **明确不做的事**：不修改生产默认开关（维持 `authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`、零存量库迁移）；不修改 Ring-0/1 源码；不改造 `ExecutorPort` 为 Pi Durable/Pi Env；不在此波次调整 S2 压缩策略或 Playbook 演化（留 `BE-W2`）。
- **验证方法与失败用例**：
  - 确定性集成：`a1-note-events`、`a2-turn-recovery`、`a3-*`、`a4-note-refs`、`b1-executor-history`、`memory-secret-governance`、`physical-edges` 全绿；
  - 新增失败/对抗用例：① `S2 → Pi → Codex → Pi` 与 `Codex → Codex` 跨切换后硬标识符零丢失 + 源 Space 彻底遗忘后原生会话与 `active-work` 0 字节残留；② 嵌套委派（深度 2）被代码硬拒、`>4k` 回报准确首尾截断；③ 3 路并发离页任务完成 + 双 OS 进程 `SIGKILL`（含 `files_patch_batch` 写盘中段与 `bwrap` 运行中段孤儿进程表核对）仅合批投递 1 次、中断仅报 1 次且零自动重跑；④ 读取模拟恶意 MCP/网页后再触发外发被三态污点拦截确认；⑤ 可控时钟跨越 24h 验证 KEK 受控续租与锁屏拒绝；⑥ 跨 Space 读取后彻底遗忘源 Space，重启校验跨区派生文本与向量 0 字节残余。
- **回退方式**：所有新开关（`enableDetachedRuns`、`explicit_default_b`、Brain 原生会话落盘、90/10 预设）均受独立配置旗标门控，关闭即无缝退回现有 `fd0f6d0` 兼容路径；`ShredParticipant` 与污点检查均为可独立开关/回退的 Ring-1.5/2 模块，零不可逆表结构破坏。

### 4.2 `BE-W2` · B2 长期判断 + Memory 2.0 + CLS-RSI 防退化门禁 + 中文聚类防塌缩

- **目标**：攻克战役二核心 **B2 长期判断**（换对话、换措辞、换模型稳定找回依据、本期例外、下期恢复与草稿真实状态），用 **60%–70% 软线压缩 + 双速防过拟合 + 配对负翻转率（NFR）门禁 + 中文聚类防塌缩** 让 Memory 2.0 与 Playbook V2 在长期使用 1–3 年后“越用越准而不改坏旧事”。
- **关联功能编号**：`F-02.01`–`F-02.09`、`F-05.03`、`F-05.07`、`F-07.02`、`F-01.09`。
- **源码锚点（实读核验）**：
  - 压缩与上下文：[harness-policy.json#L22-L35](../../config/s2/harness-policy.json#L22-L35)、[s2-recovery.ts#L229-L249](../../packages/cognition/src/s2-recovery.ts#L229-L249)、[s2-compaction.ts#L191-L314](../../packages/cognition/src/s2-compaction.ts#L191-L314)、[v05-s2.ts#L146-L165](../../packages/contracts/src/v05-s2.ts#L146-L165)、[situation.ts#L400-L412](../../packages/cognition/src/situation.ts#L400-L412)、[routes/runtime.ts#L300-L356](../../apps/daemon/src/routes/runtime.ts#L300-L356)。
  - 记忆、偏好与 Wiki：[services/memory-wiki.ts#L470](../../apps/daemon/src/services/memory-wiki.ts#L470), [#L554](../../apps/daemon/src/services/memory-wiki.ts#L554)、[preference-samples.ts#L194-L285](../../packages/cognition/src/preference-samples.ts#L194-L285)、[embeddings.ts#L21-L78](../../packages/memory/src/embeddings.ts#L21-L78)、[consolidation.ts#L262](../../packages/memory/src/consolidation.ts#L262)、[personal-wiki-compiler.ts#L18](../../packages/cognition/src/personal-wiki-compiler.ts#L18), [#L321-L445](../../packages/cognition/src/personal-wiki-compiler.ts#L321-L445)、[margin-notes.ts#L13](../../packages/cognition/src/margin-notes.ts#L13)、[memory-consolidation.ts#L96-L99](../../apps/daemon/src/routes/memory-consolidation.ts#L96-L99)、[synthesis.ts#L81-L132](../../packages/cognition/src/synthesis.ts#L81-L132)。
  - 后台推理路由与受控 Harness：[model-port.ts#L64](../../packages/ports/src/model/model-port.ts#L64), [#L567](../../packages/ports/src/model/model-port.ts#L567)、[executor/types.ts#L91](../../packages/ports/src/executor/types.ts#L91), [#L230](../../packages/ports/src/executor/types.ts#L230)、[pi-adapter.ts#L205](../../packages/ports/src/executor/pi-adapter.ts#L205)、[codex-adapter.ts#L212](../../packages/ports/src/executor/codex-adapter.ts#L212)、[claude-cli-adapter.ts#L68](../../packages/ports/src/executor/claude-cli-adapter.ts#L68), [#L108](../../packages/ports/src/executor/claude-cli-adapter.ts#L108)、[acp-adapter.ts#L91](../../packages/ports/src/executor/acp-adapter.ts#L91), [#L129](../../packages/ports/src/executor/acp-adapter.ts#L129)。
  - Playbook 演化、影子重放与盲审：[playbook-v2-reflector.ts#L42](../../packages/cognition/src/playbook-v2-reflector.ts#L42)、[playbook-v2-store.ts#L268-L273](../../packages/cognition/src/playbook-v2-store.ts#L268-L273)、[packages/vm/src/index.ts#L175](../../packages/vm/src/index.ts#L175)、[asset-loader.ts#L105-L112](../../apps/daemon/src/s2/asset-loader.ts#L105-L112), [#L484](../../apps/daemon/src/s2/asset-loader.ts#L484)、[isolated-runner.ts#L369](../../apps/daemon/src/runtime/isolated-runner.ts#L369)。
- **改动范围**：
  1. **S2 软线压缩前移 + 外置活跃约束短块**：将 `s2-recovery.ts:229-249` 从固定 `reserveTokensCap` 同步硬切升级为支持按窗口比例配置软线（`softCompactionRatio: 0.60–0.70`），提前准备分段摘要并无缝前缀热切换；每次压缩与新回合自动注入 `<= 500` tokens 的外置活跃约束/例外块（独立于消息摘要，绝不被摘要冲掉）；同步开放 `doc_search` 历史检索引导（解决 `v05-s2.ts:152` 默认不含 `history`），并在普通对话装配（`routes/runtime.ts:300`）接入 `activeBlockers`（`situation.ts:407`，补齐 `F-02.01`）。
  2. **B2 跨措辞/换模型记忆与双速防过拟合**：
     - 消除 `services/memory-wiki.ts:470` 对字面触发词（“常用”）的过度敏感：补齐 `assistantReply` 与用户撤回/手改覆盖反馈接入、结构化语义提炼（带 `valid_until` / 作用域区分“本期例外”与“长期偏好”）与混合召回（CJK Trigram FTS5 + 512d `Int8` 向量 + RRF），配合内置模型目录表自动识别绑定中转站的可用 Embedding 模型（未配时诚实标示 `retrievalMode: "lexical_only"`）；
     - 调整 `preference-samples.ts:277-285`：单次对比选样不再直接写 `L0 + pinned`，改为先落局部/按需作用域试跑态（带适用条件与排除边界），经跨轮复现或用户显式确认“以后都如此”后再晋升 `L0`/`LivingSynthesis`；
     - 坚持纯 SQLite BLOB `Int8` 向量路线（零原生 `sqlite-vec` 依赖），在 `packages/memory` 与 `personal-wiki-compiler.ts` 的语义聚类中强制加入 **中文防塌缩三道护栏**：① 按模型分位校准或中心化相似度（禁写死 `0.75` 绝对余弦阈值）；② 最大簇规模硬上限 + 强制分裂守卫；③ CJK Trigram FTS5 与显式反链/实体共现双验；
     - **重构后台空闲调度、用户自主预算与受控 Harness 路由（Lev 2026-12-25 D3③ 修订）**：
       - **告别静态比例硬卡，改为「用户自主设定 + 超阈轻询问」**：重构 `memory-consolidation.ts:96-99`、`personal-wiki-compiler.ts:18` 与 `margin-notes.ts:13` 的静态比例限制，为后台空闲整理（`F-02.07`）、情景提炼、草稿关闭/目录变动自动边注（`F-02.08`）、个人 Wiki 增量编译与低效用规则主动降权归档建立统一的用户预算策略——首次启用或触达用户自定义提醒阈值时轻量询问用户，支持自主选择 **① 自定义每日/每月上限、② 每次按需手动运行、③ 使用包月订阅外部 Harness 或本机模型时不受按量 API 比例限制、④ 一键开关与随时暂停**，既尊重用户主权又绝不静默扣费；同时限制 Wiki 页面角色边界（防多页重叠膨胀）。
       - **薄后台推理适配器（`BackgroundCognitionInferencePort`）**：在 Ring-2 封装一层轻量后台推理入口，解耦对按量计费直连 API `ModelPort` 的死绑，允许用户按需路由至 **直连轻量/本机模型（`ModelPort.completeTurn`）** 或 **Silan 既有受控外部 Harness（`Codex` / `Claude CLI` / `Pi` / `ACP`，经 `ExecutorPort`）** 执行只读整理、摘要提炼、Wiki 编译与剪枝候选生成（复用用户已有订阅/包月或本机额度）。
       - **外部 Harness 后台执行严格四环安全护栏**：经外部 Harness 跑后台整理时，强制落实五条底线：① **零写权/只读提炼或严格沙箱 `forceScratchCwd: true`**（对齐 `pi-adapter.ts:205`、`codex-adapter.ts:212`、`claude-cli-adapter.ts:108`、`acp-adapter.ts:129`）；② 喂入片段必先经 `OutboundLeakFirewall` 密钥扫描与同 Space 舱室隐私/三态污点过滤（严禁喂入跨 Space 私有正文、越权共享内容或受污染不可信外文）；③ 外部 Harness 仅返回结构化 JSON/Markdown 候选，**绝不授予直接写库、跨 Space 读取或隐式外发权**，所有变更一律交由 Silan 本机 `NoteStore`/`MemoryStore` 确定性校验（含 `HumanBlockProtectedError`）后落盘；④ 响应 `AbortSignal` 前台活跃让路与一键撤销；⑤ 全量登记 `source_compartment_ids` 纳入 Ring-0 联动 0 字节彻底遗忘。
  3. **CLS-RSI 防退化门禁与分级复核**：
     - 在 `evals/v0.2-brain-blind-eval`、`evals/v0.5-s2-benchmark`、`evals/v0.5.5-history-ablation` 中强制并列输出 **配对正/负翻转（Fixes / Breaks / NFR）** 与按用户画像/“长期偏好 vs 单期例外”的分片指标；
     - 落地 **MVP-1（Playbook V2 配对回归门禁）**：在 `proposePlaybookEvolutionFromTelemetry` 产出候选补丁后、呈交人类 CAS 审批前，经由 Ring-1 零外发 `runShadowTap` 对近期历史运行做只读配对重放，生成一行人类可读证据（修复数 / 0 退化或阻断原因）；
     - 为 `playbook-v2-store.ts:268` 增加显式激活版本指针与一键回退，为 `asset-loader.ts:484` `writeAndReloadPolicy` 增加版本快照栈与一键回滚；
     - 为高代价交付建立 **按错单成本分级触发** 的两级验货策略（先零成本确定性检查，仅对不可逆外发/批量改稿/重要决策稿按需触发既有 `sealed_runs` / `isolated_rubric_review`，禁止每单必挑错）。
- **明确不做的事**：绝不自动改写工具或中间件源码；绝不无人类确认自动修改全局常驻系统提示词或 `harness-policy.json`；绝不在日间在线运行多探针重跑；绝不引入 `sqlite-vec` 为阶段 1 默认必选原生包；绝不把未通过三态污点检查的外部文本送入行为规则蒸馏；**绝不向后台外部 Harness 授予直接写库、跨 Space 读取或隐式外发权限，亦不在未确认启用或超过用户自定阈值时静默扣费**。
- **验证方法与失败用例**：
  - 扩展 [decision-continuity.test.ts](../../tests/decision-continuity.test.ts) 与真模型盲测：去掉脚本代查、将“通常用”改为“一般用”并跨句/换模型后，首轮 + 自主查证找回 5/5 关键依据且准确区分“本期例外”与“下期恢复”，并查真实系统记录确认草稿未发出；
  - 软线压缩长对话压测：跨 3 次压缩后“本期例外 / 翻案前提”保留率 `100%`、单轮平均上下文与成本下降、零压缩活锁、Prompt Cache 命中率维持 `>= 70%`；
  - 中文塌缩对抗夹具：注入模拟 `multilingual-e5-small` 全对余弦相似度 `0.78–0.92` 的无关中文记忆，验证聚类绝不塌缩为单一巨簇；
  - 后台受控 Harness 路由与预算安全对抗用例：① 外部 Harness 后台整理运行于只读沙箱 `forceScratchCwd: true`，尝试写宿主工作目录/SQLite 或跨 Space 读文件 100% 被阻断，仅结构化候选经本机 `NoteStore`/`MemoryStore` 校验落盘且零触碰 `author: 'user'` 块；② 含凭据样本在入模前被 `OutboundLeakFirewall` 拦截；③ 首次未启用或触达用户自定费用提醒阈值时暂停并轻询问，零静默扣费；④ 选择订阅 Harness / 本机模型模式时不再被旧静态比例硬截断；⑤ 前台活跃触发 `AbortSignal` 立即让路零半写态；
  - CLS-RSI MVP-1 验收：3 类注入过拟合 Playbook 补丁拦截率 `100%`（`NFR = 0`）、合法有效补丁放行率 `>= 80%`、只读重放零写盘零外发、一键回退旧版本后不破坏历史与手改；
  - 离线彻底遗忘验证：从被遗忘 Space 派生的向量、编译块、偏好与 Playbook 贡献项 0 字节残余。
- **回退方式**：`softCompactionRatio` 与空闲调度器均配置化可一键恢复；后台推理适配器可随时一键退回确定性 0-LLM 规则（纯 FTS5 / 启发式整理）或本机/直连轻量 `ModelPort`（零存储层耦合）；Playbook 激活指针回退至上一版本、`asset-loader` 策略回滚至前快照；`preference-samples` 试跑层可由策略项切回直接写入且不破旧表；`VectorIndexPort` 随时可无损退回 `lexical_only`。

### 4.3 `BE-W3` · B3 轻待命中继与远端真机节点 + C1 个人软件后端与连接器补齐

- **目标**：打通战役二多端目标 **B3**（合盖轻待命中继 + 第二台实机真实产物与撤权）与战役三 **C1 个人软件后端闭环**（离线可算、演化不毁手改、限范围共享边界与外发/付款硬闸门），为 `FE-W3` 与 `v0.6` 14 天日用提供完整后端。
- **关联功能编号**：`F-04.06`、`F-06.06`、`F-01.06`、`F-01.08`、`F-03.01`、`F-03.06`、`F-07.02`、`F-07.03`、`F-09.03`。
- **源码锚点（实读核验）**：
  - 中继与节点：[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)、[standby-relay.ts#L73-L100](../../packages/ports/src/relay/standby-relay.ts#L73-L100)、[node-worker.ts#L57-L98](../../packages/ports/src/nodes/node-worker.ts#L57-L98)、[commands-nodes.ts#L118](../../apps/cli/src/commands-nodes.ts#L118), [#L285](../../apps/cli/src/commands-nodes.ts#L285)、[pairing.ts#L42](../../packages/ports/src/ime/pairing.ts#L42)、[v04-waveD2-nodes-relay.test.ts](../../tests/v04-waveD2-nodes-relay.test.ts)。
  - 个人软件与连接器：[v055-surface.ts](../../packages/contracts/src/v055-surface.ts)、[v055-surface-formula.ts#L10-L27](../../packages/contracts/src/v055-surface-formula.ts#L10-L27)、[routes/canvases.ts#L285-L549](../../apps/daemon/src/routes/canvases.ts#L285-L549)、[routes/today.ts#L152-L291](../../apps/daemon/src/routes/today.ts#L152-L291)、[quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts)、[packages/ports/src/model/multimodal.ts](../../packages/ports/src/model/multimodal.ts)、[routes/connectors.ts](../../apps/daemon/src/routes/connectors.ts)。
- **改动范围**：
  1. **B3 轻待命中继（拓扑借壳、加密守己）**：升级 `standby-relay.ts` 支持零落盘出站 WSS NAT 穿透（中继仅存令牌 SHA-256 哈希与内存会话表）、电脑合盖期离线盲密文信箱（收消息、挂提醒、接暂停令，主机上线按游标自动接手）及 **PM-266 显式 `replaced` 接管终态**（新主机上线踢掉旧连接并递增 `fencingToken`，旧主机收到 `replaced` 立即停止重连）；全链路绑定 Silan `E2eeEnvelopeV1`（`X25519 + Ed25519 + XChaCha20-Poly1305`）与 DPoP/`CapToken`。
  2. **B3 远端节点真实产物执行（闭合 `F-06.06`）**：替换 `node-worker.ts:57` 仅回显输入 SHA-256 的默认处理器，落地受控本地沙箱/只读目录产物执行器（处理仅远端机持有的真实样本文件并返回可核验产物），打通断连按 `lastAckedCursorSeq` 续传、合盖休眠恢复与单设备秒级吊销租约。
  3. **C1 个人软件演化后端与高价值连接器补齐**：
     - 在 `SurfaceSpecV1` + `v055-surface-formula.ts` + `NoteStore` 上落地受控 `SurfaceDataBinding`（只读本地数据源绑定，零模型任意 JS 执行）与「工具规则/算法 × 人工手改参数 × 历史留存记录」三层分离契约，支持对话提议规则演化（如加 15 元运费）且用户采纳/拒绝分别得到精确历史留存（240 元不变、第二份 360 → 375 元或保持 360 元），严守规则演化零扩权；
     - 补齐 `Today` 钉选模块/小组件持久化、限范围共享空间撤回共享后的增量阻断与历史外发诚实边界；
     - 按用户旅程缺口补齐多模态压缩/扫描 PDF 与 Excel 读写端口（`F-03.01`）、真实邮件草稿发送核对（`F-03.06`）、模拟收款方场景下的付款/订阅/提高预算强制本人确认流（`F-01.08`，不含未批准钱包预授权）及升级前 SQLite/密钥原子快照与自动回退底座（`F-09.03`）。
- **明确不做的事**：不提前引入独立钱包连接器或事先免确认支付额度；不把个人软件做成独立插件商店或任意脚本沙箱；不引入 `Yjs` / 多主 P2P CRDT；不抓取微信机器人逆向协议；不在未满足退出条件前将执行底座替换为 Pi Durable/Pi Env。
- **验证方法与失败用例**：
  - 双主机复用同一配对码接入中继：旧主机收到 `replaced` 零重连风暴、旧帧被 `fencingToken` 拒绝、检查中继进程内存与磁盘 0 明文；
  - 两台真实机器跨网联调：第二台机器处理仅该机持有的样本交回真实产物（回显输入摘要直接判失败），实测断连重连、合盖唤醒与秒级单设备撤租；
  - 报价工具端到端后端测试：离线重开计算 240 / 360 元独立留存、恢复模型提议加 15 元运费（拒绝保 360、采纳变 375 且第一份仍 240、手改单价不丢、零新增目录或外发权）；
  - 模拟收款方付款/订阅/外发拒绝测试：拒绝后 0 外发、0 扣款、预算耗尽即停。
- **回退方式**：中继完全可选（关闭即退回局域网/Tailscale 直连）；远端节点按设备独立吊销即退回单机执行；`SurfaceDataBinding` 降级为静态回退 Markdown 且保留全部历史数据与手改；升级回滚通过升级前快照一键恢复。

---

## 5. 前端需求与分波次实施计划（Frontend Track · 严格遵守 `DESIGN_SYSTEM.md` 生长顺序）

> **设计系统生长铁律**：严格遵循 [DESIGN_SYSTEM.md §8](../design/DESIGN_SYSTEM.md#8-建设节奏2026-12-24-确立2026-12-25-校准) **「先基础 → 再组件 → 再模式 → 最后页面」** 与 **「上一步未获 Lev 确认，下一步不开工」** 纪律。当前已锁定阶段 `1a` [颜色](../design/foundations/color.md)与[字体](../design/foundations/typography.md)（B / B / A：纯白画布 `#FFFFFF` / 净墨玄炭 `#17181B`、冷润矿物灰 `C ≤ 0.0096`、用户消息极淡霁蓝 `#D7EBF8` / `#1D3446`、审批主确认唯一品牌色霁青蓝 `#1D689E` / `#226DA3` 单焦点、严格字重 `400/500/600` + `tabular-nums`）；**严禁照搬已退役的 `fd0f6d0` 旧前端代码、旧 Token、旧原型或旧 `@silan/ui` 分类规范**；**严禁提前引用并行中未定稿的阶段 `1b` 样张**。

### 5.1 `FE-W0` · 设计规范（阶段 `1b` → `2–4`）与门禁 v1 → v2 升级（零运行时代码）

- **入口条件**：阶段 `1a` 已定稿（已完成）；等待并行推进中的阶段 `1b`（间距与布局栅格、形状与层次、图标、动效、文案与语气）全部经 Lev 确认定稿后，按序启动阶段 `2–4`。
- **核心产出与范围**：
  1. **完成剩余设计规范与离线样张**：
     - 阶段 `1b` 定稿后 → **阶段 `2` 基础组件规范与离线样张**（按钮、输入、选择、菜单、对话框、列表、页签、状态微标等，含全状态、键盘与 ARIA 契约）；
     - **阶段 `3` 智能体组件规范与离线样张**（无框思考链与工具调用行、双层 Prompt Bar、两行诚实回执卡、一次/持续托付与 C3 撤权确认卡、Manus 式底托实时状态唇条与弹出卡、~450 字金字塔离页汇报卡）；
     - **阶段 `4` 交互模式规范与离线样张**（回执直达原件、共写笔记顶栏与三方冲突条、托付与撤回联动、跨设备接续与中继接管状态）。
  2. **新前端 Build vs. Adopt 独立选型与评审**：针对框架、无头无障碍原语、富文本动态笔记编辑器、日期/日历控件、无边画布引擎、表格/图表与排序原语，重新提交完整 Build vs. Adopt 与许可证审计并获 Lev 批准（旧 `fd0f6d0` 选型仅作历史参考、不自动延续）。
  3. **代码门禁升级（v1 → v2）**：在向 `packages/ui`、`apps/web`、`apps/ui-docs` 落盘首个非 Logo 文件前，将 `docs/design/ui-manifest.json`（现为 `schemaVersion: 1`, `components: []`）与 [tests/design-system.test.ts](../../tests/design-system.test.ts) 升级为 **v2**，实现真实导出核验、确定性示例核验与七层静态导入检查（强制阻断反向依赖、`application → primitives` 旁路、`packages/ui` 内业务 I/O 或 Store 导入）。
- **门禁与视觉红线**：
  - 离线样张必过 `node scripts/verify-prototype.mjs <prototype.html>`（`1280 / 728 / 390` 亮暗双态、零外链请求、零溢出、零控制台错误、静音可读）+ `node --test tests/brand-boundary.test.ts`；
  - 严禁在基础/组件阶段提前混入整页布局；严禁用 `backdrop-filter: blur()` 冒充 Liquid Glass；严禁在正文使用彩色竖线/色块标注归属；严禁暖黄纸色与四重红绿灯徽标。
- **验收标准**：阶段 `1b`、`2`、`3`、`4` 每步均获独立视觉评审 + Lev 明确批准；门禁 v2 测试正反用例全绿且仍保持 6 个独立 Logo 零退化。
- **回退方式**：本波次零运行时前端代码落盘，若任意阶段样张未达标或选型被否，直接迭代文档/样张，零代码沉没成本。

### 5.2 `FE-W1` · 纯 TS 状态对账器前置门禁 → 七层 `packages/ui` 与零业务 `apps/ui-docs` Studio

- **入口条件**：`FE-W0` 全部规范定稿、Build vs. Adopt 获批且设计系统门禁已升级为 v2；后端 `BE-W1` 锁定 `packages/contracts` 共享契约（G1 前置）。
- **核心产出与范围**：
  1. **首条客户端代码门禁 · 零框架纯 TS 状态对账器（对标 Alma PM-011）**：
     - 在编写任何页面或 UI 框架代码前，先落地零框架依赖的纯 TS `ThreadStateLedger`（直接消费 `packages/contracts` 浏览器安全导出与 `WsHub` 游标），机械锁定 **9 条对账规则**：① 单调 `cursor`/`requestedAt` 栅栏；② 过期 HTTP/SWR 快照拒绝覆写流式进行中回合；③ 墓碑（tombstone）与 `410 CompartmentShredded` 物理清缓存防复活；④ 同一 `suspendedFiberId` 跨入口单次决定防重复提交；⑤ `409 already_settled` 刷新终态 vs `409 wake_rejected` 清理失效卡严格分流；⑥ 离页/断连仅标记观察断开、绝不触发 `/stop`；⑦ 主动停止后丢弃迟到流片段；⑧ 离页 Outbox 终态合批幂等合并；⑨ 重启 `interrupted` 与 `replayForbidden: true` 锁定禁止盲重放。
  2. **七层共享包 `packages/ui` 实现**：
     - 按单包多出口落盘 `packages/ui/src/<foundation|brand|primitives|components|ai|patterns>/`；
     - `foundation` 落地阶段 `1a/1b` 全部语义 Token、60–240 Hz `requestAnimationFrame` 时间驱动动效与 `prefers-reduced-motion` 降级；
     - `primitives` 薄包装获批无头无障碍原语（键盘导航、焦点陷阱与归还、ARIA 实时播报）；
     - `components` / `ai` / `patterns` 全采用插槽组合（Slots，杜绝 20-prop 透传壳），纯 Props + 回调驱动，严守零业务 Store、零网络/存储 I/O、零权限裁决。
  3. **旁路文档工作台 `apps/ui-docs` Studio**：
     - 基于真实导出与确定性示例自动构建组件与模式展示台，覆盖 `1280 / 728 / 390` 亮暗态与交互态验证；严格 **零 daemon I/O、零真实业务状态**。
- **门禁要求**：`npm run test:boundary`（含 `BOUNDARY-UI`）、`DESIGN-SYSTEM-V2`（全导出/示例/依赖图检查）、`BOUNDARY-5` 零品牌禁词、纯 TS 状态对账器竞态单测套全绿、前端三包 `tsc` 与构建接入 CI `verify-frontend`。
- **验收标准**：所有竞态对抗用例（过期快照迟到、断线乱序补帧、双端并发审批、410 彻底遗忘、停止后迟到终态）100% 确定性通过；Studio 中逐个组件通过独立视觉/无障碍走查与 Lev 确认。
- **回退方式**：此阶段尚未接入生产页面路由，`packages/ui` 与对账器按模块独立解耦，任何原语选型若出现兼容性或体验缺陷均可在 `primitives` 端口内局部替换而不波及上层。

### 5.3 `FE-W2` · 战役一 A4 核心工作面重建（严格四区对标 + A1–A4 全部硬门槛）

- **入口条件**：`FE-W1`（纯 TS 状态对账器 + `packages/ui` + Studio）与 `BE-W1` 在 **闸门 G1** 汇合验证通过；阶段 `5` 核心工作面页面原型获 Lev 批准。
- **核心产出与范围**：
  1. **严格四区对标的主工作区（`apps/web` `application` 层，严禁串区混改）**：
     - **左侧边栏（Apple 原生 / Dia / Arc 方向）**：冷润微雾底 `#EFF2F5`（亮）/ `#111214`（暗）、`13px / 18px` 精密导航、中性激活胶囊，承载空间列表、协作者入口与今日入口，**严禁按 Codex 工业灰改造**。
     - **中间对话流（2026-12 最新版 Codex / ChatGPT 桌面端）**：均质 `15px / 24px` 正文、已锁定的极淡霁蓝用户消息底（`#D7EBF8` / `#1D3446`，零描边）、完全无框无底色的工具调用行与折叠思考链、克制三段单层审批/托付确认卡（主确认按钮锁定唯一品牌色霁青蓝 `#1D689E` / `#226DA3` 单焦点）、双层贴合 Prompt Bar（运行中键入无缝切换为插话纠偏）。
     - **右侧边栏 / 成果区（2026-12 最新版 Craft 3.7.4）**：纯文字无底顶页签、宽裕留白动态笔记编辑面、洁白内嵌子卡片（`0.5px` 发丝边 + 轻投影）与 `--color-bg-subtle` 浅灰任务微容器，**严守冷润矿物中性色，绝不引入暖米壁纸**。
     - **弹出卡片与「正在干什么」实时状态（2026-09~11 最新版 Manus）**：紧贴 Prompt Bar 顶边的微缩预览实时状态唇条（单枚 6px 霁青蓝运行点或完成绿勾 + `tabular-nums` 计时），点击弹出高留白细边卡片；离页任务返回按 **1 分钟 ~450 字金字塔结论卡 + 原件直达链接**呈现。
  2. **承接并重验全部 A1–A4 硬门槛（杜绝历史断点复发）**：
     - **A1 回执与笔记保真**：两行诚实回执（动作行 vs 剩余任务行）、编辑相邻段落保存不降级 `surface` 块、三方并发冲突规划（停在同块冲突保双方）、实时接收 `note.updated` 原位刷新已打开编辑器；
     - **A2 单批只读恢复**：重进/刷新自动查回有效暂停点、多入口（时间线/对话卡/侧栏）共享单次决定、批改落盘后原地回写完整正文；
     - **A3 离页继续、主动停止与对话托付/撤权**：切页/刷新/断连零中止后台任务、独立「停止」动作、对话内按需浮出一次/持续（`until_revoked`/`finite` 优先）与 C3 自然语言撤权确认卡；
     - **A4 核心工作闭环**：正常界面完成「交代任务 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」全链条（含全域 `Cmd+K` 与基础冷启动/设置）。
- **门禁要求**：端到端真实 daemon + 浏览器（含真模型）走通 A1–A4；`1280 / 728 / 390` 亮暗双态无溢出；macOS 实机（SF Pro + 苹方 + Display P3）目视终审；`BOUNDARY-UI`、`DESIGN-SYSTEM-V2`、`BOUNDARY-5` 零失败。
- **验收标准**：**闸门 G2** 通过——同时走通 **Lev 研究（J1 阶段 1–2）** 与 **独立编辑冬季刊（J2 阶段 1–3）** 正常界面全链，且未授权对照基线与四分控制（停止/撤权/撤回/遗忘）全量成立。
- **回退方式**：线上已部署 `fd0f6d0` 保持不动直到 Lev 明确批准发布切换；生产默认策略继续门控在 `legacy_trust_cell` / `enableDetachedRuns=false`，G2 验收前绝不默认切换。

### 5.4 `FE-W3` · 全能力接线（Today / Canvas / Wiki / C1）+ 移动 PWA + `v0.6` 桌面薄壳与 14 天日用

- **入口条件**：`FE-W2` 通过闸门 G2，按对应后端波次进度分别在 **闸门 G3（接 `BE-W2`）** 与 **闸门 G4（接 `BE-W3`）** 汇合接线。
- **核心产出与范围**：
  1. **接入已就绪后端接口 · 长期认知与个人工具工作面**：
     - **`Today` 主窗口**（接 `/api/today/*` 与多空间零拷贝挂载）：轻日历（日/周/月回溯日迹）、条件浮出关注区（无事 0px）、CalDAV 真实日程时间线、零摩擦今日随手记、「我来跟进 / 对方跟进」、受控钉选 `SurfaceSpec` 小组件（推荐上限 `<= 4` 张防仪表盘化）；
     - **个人 Wiki、纸边边注与认知成长视图**（接 `/api/wiki/*`、`/api/margin-notes`、`/api/memory/*`、`/api/cognition/*`）：双向 `[[wikilinks]]` 反链、宽屏纸边静默边注、空闲整理/Wiki 编译一键撤销、后台整理预算策略与引擎设置（首次启用/超阈轻询问、自定义日/月上限或按需运行、选择直连模型或已有受控 Harness 路由与一键暂停）、跨领域结构联想（`F-02.04`）、周期复盘（`F-02.09`）、文件夹破冰（`F-01.02`）与单维偏好小样（`F-01.09`）；
     - **无边画布与 C1 个人软件**（接 `/api/spaces/:spaceId/canvases*`、`/api/surfaces/validate`、Playbook V2）：按需懒加载无边画布（非画布页 0 KB 增量）、Obsidian `.canvas` 导入导出、画布内嵌动态笔记与 `SurfaceSpec` 活态卡片、离线重开报价工具并保留历史与手改、对话提议规则演化预览采纳与 Playbook 版本回退；
     - **多端、共享与治理中心**：3–5 人共享空间与撤回共享、邮件/日历草稿发送与实邮核对（`F-03.06`）、多模态文件上传（`F-03.01`）、隐私与权限中心（已连设备/输入法/协作者/MCP/远端节点派发与秒级吊销、费用账本与上限、一键加密备份与开放导出）。
  2. **移动端 PWA 与 `silan-ime` M5 真机联调**：补齐 PWA 清单、对话传图、390px 触控热区与虚拟键盘避让、手机查看/暂停/接管长任务（`F-04.05`），并完成 Android `silan-ime` M5 真机配对与四项 AI 能力联调（`F-04.02`–`04`）。
  3. **`v0.6` Electron 桌面薄壳与 14 天真实日用**：落地 `<= 300` 行 Electron 桌面薄壳（载入同一 Web + 托管本地 Daemon + 系统托盘 + 全局呼出 `F-03.04`）、多平台安装包与数据安全自动更新回退（`F-09.01`/`03`）、全站中英双语零黑话与无障碍真机走查（`F-09.04`），进入连续 14 天主力日用验收。
- **门禁要求**：性能红线（常规首屏 0 KB 画布/图表冗余、60–240 Hz 渲染流畅）、全站双语禁词清零、离线断网重开验证、`v0.6` L3 冻结与跨模型独立 QA 零阻塞。
- **验收标准**：通过 **闸门 G3**（B2 跨对话/换措辞/换模型判断）与 **闸门 G4**（B3 两台真机 + C1 个人软件演化 + 14 天连续日用零致命退回外部工具）。
- **回退方式**：`Today` / 画布 / Wiki / 桌面薄壳按功能模块独立挂载与懒加载，任一模块退化可单独摘除入口而不影响 A4 核心工作面；桌面更新失败自动回退升级前加密快照。

---

## 6. 前后端并行协作与汇合点

### 6.1 并行演进与汇合闸门图

```mermaid
flowchart LR
    subgraph Contracts["共享契约真源层 (packages/contracts + WsHub 游标)"]
        SC1["C-1/C-2/C-3/C-4 契约冻结：对账游标 · Outbox · Grant · Note"]
        SC2["C-5 中继与 SurfaceDataBinding 契约：E2EE + replaced 态 · 规则演化"]
    end

    subgraph Backend["后端轨道 (Ring-1.5 / Ring-2 · 零 Ring-0/1 改动)"]
        BEW1["BE-W1: A4/B1 收口 + 必要治理 (Outbox · Brain 会话 · active-work · 污点 · KEK · 跨区遗忘)"]
        BEW2["BE-W2: B2 长期判断 + Memory 2.0 (60-70% 软线压缩 · NFR/Playbook 影子门禁 · 中文防塌缩)"]
        BEW3["BE-W3: B3 轻待命中继与真机节点 (零落盘 WSS/replaced/保 E2EE · 真实产物 · C1 后端)"]
    end

    subgraph Frontend["前端轨道 (严守 DESIGN_SYSTEM.md 七层生长顺序)"]
        FEW0["FE-W0: 设计规范 1b -> 2-4 + 门禁 v1->v2 (离线样张 · Build vs Adopt · 零运行代码)"]
        FEW1["FE-W1: 纯 TS 状态对账器 (9 规则) + packages/ui 七层 + 零业务 Studio"]
        FEW2["FE-W2: 战役一 A4 核心工作面 (左 Apple/Dia · 中 Codex · 右 Craft · 弹出 Manus)"]
        FEW3["FE-W3: 全能力接线 + PWA + v0.6 桌面薄壳 (Today · Wiki · Canvas · C1 · M5 · 14天日用)"]
    end

    subgraph Gates["前后端联调汇合闸门"]
        G1(("G1 契约与对账汇合"))
        G2(("G2 战役一 A4 闭环"))
        G3(("G3 战役二 B2 汇合"))
        G4(("G4 B3/C1 与 v0.6 日用"))
    end

    SC1 --> BEW1
    SC1 --> FEW1
    FEW0 --> FEW1
    BEW1 --> G1
    FEW1 --> G1
    G1 --> FEW2
    G1 --> BEW2
    BEW1 --> G2
    FEW2 --> G2
    G2 --> FEW3
    SC2 --> BEW3
    BEW2 --> G3
    FEW3 --> G3
    BEW2 --> BEW3
    BEW3 --> G4
    G3 --> G4
```

### 6.2 四个联调汇合闸门准出标准

| 汇合闸门 | 参与波次 | 准出联调验证项 | 阻断条件（任一不通过即停步） | 签字归属 |
| :--- | :--- | :--- | :--- | :--- |
| **G1 · 契约与对账汇合** | `BE-W1` 契约面 × `FE-W1` | `packages/contracts` 零手工镜像；纯 TS 状态对账器 9 规则 + `WsHub` 游标竞态单测全绿；`packages/ui` 通过 `DESIGN-SYSTEM-V2` 与 `BOUNDARY-UI`；Studio 零业务 I/O | 存在双份手写类型漂移、任一竞态用例失败、或未升级门禁 v2 即写入前端源码 | 独立跨模型评审 |
| **G2 · 战役一 A4 闭环** | `BE-W1` 全量 × `FE-W2` | 真实 daemon + 真模型 + 新前端走通 J1/J2 核心交接（交代→直达原笔记→手改→重读→离页/重启）；四区视觉通过 macOS 实机复核；必要治理与 B1 跨执行器收口 | 回执误报、相邻 `surface` 降级、切页误杀后台任务、未授权静默扩权、跨区彻底遗忘残留 | 独立跨模型评审 + 黑盒 QA + **Lev 批准（决定是否切换生产默认与线上发布）** |
| **G3 · 战役二 B2 汇合** | `BE-W2` × `FE-W3`（Today/Wiki/认知面） | 换对话、换同义措辞（“一般用”替“通常用”）、换模型找回 5/5 依据与例外；S2 软线压缩零失忆；中文聚类防塌缩；后台整理用户自定预算轻询问与受控 Harness 只读沙箱零越权；Playbook V2 影子门禁 `NFR = 0` | 换措辞漏依据、单次例外污染长期规则、中文记忆塌缩单簇、后台整理静默扣费或外部 Harness 越权写盘、Playbook 演化改坏旧用例 | 独立跨模型评审 + 离线盲测 NFR 达标 |
| **G4 · B3 / C1 与 `v0.6` 日用** | `BE-W3` × `FE-W3`（Canvas/C1/PWA/桌面） | B3 两台真机真实产物 + 中继 `replaced` 零风暴 + E2EE 零明文；C1 报价离线重开与规则演化保留历史/手改；Electron 桌面薄壳 + `silan-ime` M5 + 连续 14 天日用 | 远端仅回显摘要、中继泄明文或脑裂、C1 演化覆写手改或扩权、日用出现不可恢复数据损毁 | L3 双签 + 黑盒 QA + **Lev 真实试用批准发布 `v0.6`** |

---

## 7. 统一 Build vs. Adopt、许可证红线与跨角色真实验收矩阵

### 7.1 统一 Build vs. Adopt 与许可证红线表

严守 [DEV_WORKFLOW.md §2.3](../DEV_WORKFLOW.md#3--契约计划和原型) 与 [TECH_STACK.md §3.2](../architecture/TECH_STACK.md#32-explicitly-excluded-packages--license-red-lines)（Ring-0/1 永保零外部依赖；外层优先 MIT / Apache-2.0 / BSD / ISC 成熟库经薄端口接入；自研例外仅限 Silan 专属架构不变量或 `<= 100` 行衔接代码）：

| 领域 / 需求 | 决策（Build vs. Adopt） | 选定/候选方案与许可 | 依据、端口边界与退出成本 |
| :--- | :---: | :--- | :--- |
| **微内核与编排控制（Ring-0 / Ring-1）** | **Build（冻结不变）** | `packages/kernel` + `packages/vm`（0 npm 依赖） | Silan 权限、2PC、彻底遗忘与 `runShadowTap` 核心护城河，零外部依赖。 |
| **共享契约、HTTP/WS 与模型路由** | **Adopt（现有延续）** | `zod` v4、`hono`、`ws`、`@earendil-works/pi-ai`（均 MIT） | 统一验证、游标广播与中立多供应商流式路由，全部裹在薄端口后。 |
| **执行与恢复底座（A3 / B1 / B3）** | **优先扩展现有 S2（暂缓新依赖）** | 延续自有 S2 + `ExecutorPort`（Codex Apache-2.0 / Pi MIT / ACP Apache-2.0 / 零 SDK `claude` 子进程）+ Linux `bwrap` | [execution-recovery.md#L3](../research/execution-recovery.md#L3) 实证暂缓 `@earendil-works/pi-durable` / `pi-env`；未来接入须过单授权真源、彻底遗忘与无损撤出测试。 |
| **本地存储与混合向量检索（B2）** | **Adopt（阶段 1 零新增原生依赖）** | Node 内置 `node:sqlite`（FTS5 Trigram + `memory_embeddings` BLOB `Int8`）+ `remark-parse`/`remark-wiki-link`（MIT）+ `yaml`（ISC） | 本机实测 10k 条 `45.28 ms` 且同事务 `secure_delete` 0 字节清零；吸取 Alma PM-024 教训，**阶段 1 不装 `sqlite-vec`**，超 20k 条再经 `VectorIndexPort` 可选评估。 |
| **后台整理/Wiki/剪枝推理路由（D3③）** | **Adopt（复用既有端口）+ Build（薄适配器 `<= 100` 行）** | 零新增依赖：复用既有 `ModelPort`（直连轻量/本机模型）与受控 `ExecutorPort`（`Codex` / `Claude CLI` / `Pi` / `ACP`）封装 `BackgroundCognitionInferencePort` | 允许复用用户已有包月/订阅或本机算力，配合用户自定预算/超阈轻询问消除硬比例限制；外部 Harness 强制只读/`forceScratchCwd: true` + `OutboundLeakFirewall` + 同舱室/三态污点过滤 + 仅输出结构化候选由本机确定性落盘；随时一键退回 0-LLM 规则或轻量直连模型。 |
| **凭据防泄密、中继加密与连接器** | **Adopt（现有延续）** | `modern-ahocorasick`、`@noble/{curves,ciphers}`、`oauth4webapi`、`imapflow`/`tsdav`/`node-ical`/`rrule`/`ical-generator`（全宽松许可） | 覆盖 Aho-Corasick O(N) 防火墙、X25519/Ed25519/XChaCha20 E2EE 与标准邮件/日历连接器；新增多模态 PDF/Excel 解析器将在 `BE-W3` 单独过许可证与安全审计。 |
| **安全公式求值与画布开放格式（C1）** | **Adopt 标准 + 既有安全解析器** | Obsidian JSON Canvas 1.0（MIT 规范）+ 既有本地 [v055-surface-formula.ts](../../packages/contracts/src/v055-surface-formula.ts)（零 `eval`，长度/深度/Token 硬限） | 避免 `expr-eval` RCE、`filtrex` CSP 破坏与 `mathjs` 膨胀，导出 `.canvas` 开放无锁定。 |
| **专属架构不变量（对账器 / 污点 / NFR / `active-work` / `replaced`）** | **Build（薄且专属）** | 纯 TS 客户端状态对账器、S2 三态污点传播、Playbook NFR 影子评估、跨执行器 `active-work` 短块、`StandbyRelay` `replaced` 终态 | 强绑定 Silan 四环、Ring-0 能力与 `WsHub` 游标语义，无通用第三方库可替代，保持高内聚小体积。 |
| **新前端栈与 UI 原语（`FE-W0` 独立选型）** | **Adopt（`FE-W0` 重新评审锁定）** | UI 框架、无头无障碍原语、动态笔记编辑器、轻日历、按需懒加载无边画布/表格/图表/排序库均在 `FE-W0` 重新执行 Build vs. Adopt 与 Lev 批准 | 彻底摆脱 `fd0f6d0` 历史绑定；所有组件库经 `packages/ui/src/primitives` 薄封装，保证未来可替换性。 |
| **桌面薄壳（`v0.6`）** | **Adopt（方向已批准）** | Electron（MIT，`<= 300` 行薄壳，经 HTTP/WS 与 Daemon 解耦） | 规避跨平台 WebView/IME 摩擦，单权限主体承接 `v0.6` 全局呼出与 `v0.7` 按需桌面协同。 |

**许可证与技术红线（CI `BOUNDARY-2` 硬禁止，零例外）**：
- **商业/专有受限**：`@anthropic-ai/claude-agent-sdk`（商业绑定）、`tldraw`（非 OSI 商业水印）、`Anytype`（ASAL 1.0）、`Open WebUI`（商业重标条款）、`FullCalendar` 商业/GPL 插件。
- **Copyleft 传染**：`AGPL-3.0` / `GPL-3.0`（`Cherry Studio`、`Skyvern`、`TruffleHog`、`basic-memory`、`Logseq`、`Khoj`、`Windmill`、`Zed`、`Restate`、`n8n`、`Dify`）；核心 `MPL-2.0` / `EPL-2.0`（`BlockNote`、`BlockSuite`、`ical.js`、`elkjs`）。
- **架构/安全/停维排除**：`Yjs`（墓碑复活冲突 0 字节彻底遗忘）、`expr-eval`（CVE-2025-12735/13204 RCE）、`filtrex`（`new Function()` 破严格 CSP）、`mathjs`（包体大 + CVE-2026-41139）、`arctic`（已停维）、`vaul`（已停维）、`react-grid-layout`（诱发仪表盘失控）、阶段 1 默认必选原生 `sqlite-vec`（Alma PM-024 跨平台打包陷阱）。

### 7.2 跨角色真实验收矩阵（覆盖非开发者 + 开发者 · 纳入 NFR 与禁假绿纪律）

严守 [AGENTS.md](../../AGENTS.md)「通用个人原语、零开发者沙文主义」与 [DEV_WORKFLOW.md §2.6](../DEV_WORKFLOW.md#6--交付证据) 证据分级纪律（原型演示、确定性测试、真实运行、未测项分开记录，**禁止模拟掉核心不变量或空跑冒绿**）：

| 用户画像与旅程 | 默认入口与真实操作 | 必过核心指标（含中断、产物与 NFR） | 会推翻方案的失败信号 | 最低证据级别 |
| :--- | :--- | :--- | :--- | :--- |
| **非开发者 1 · 独立编辑 / 写作者（`J2` 冬季刊）** | 新个人空间正常聊天：先单次改稿测未授权，再明确持续托付单目录 → 统一稿件与核对说明 → 回执直达原笔记将“周五打样”改为“周一打样” → 切页/离页 → 隔日开新对话用同义词（“一般用”替“通常用”）继续 | ① 未托付单次确认零诱导长期授权；明确持续托付后单/双文件各 6 批 **0 重复确认**；<br>② 回执两行诚实，手改周一后相邻 `surface` 0 降级，再委托重读新稿保人工段；<br>③ 换措辞/换模型 5/5 找回依据与“本期例外/下期恢复”，草稿状态查真实系统记录；<br>④ 记忆/规则更新后 **配对负翻转率 `NFR = 0`**（修好新规则不把旧“哑光纸例外”弄错）；<br>⑤ 撤权即停、撤回保留外部手改 | 要求先去设置页开权；缺字段或单次点击升级为持续托付；批改成功但续跑失败却报已完成；离页中断后台任务；“一般用”导致首轮 0 线索；覆盖人工段落 | 真实运行（真实 daemon + 真模型 + 新前端浏览器 + 确定性回归伴跑） |
| **非开发者 2 · 小店店主 / 个人经营者（`J3` 供货报价工具）** | 空间内把常用核价方法留成报价成果（App = 可运行 Artifact）→ 算 `12 × 20 = 240` → **断网/关模型离线重开**算 `12 × 30 = 360` → 恢复模型提议加 15 元运费 → 模拟发单/付款边界 → 与拍档限范围共享并收回 | ① 离线无模型可重开计算，两份历史报价（240 / 360）独立留存、手改单价不丢；<br>② 采纳运费规则后第二份变 `375`、第一份仍 `240`（拒绝保 `360`），规则演化 **0 扩权**；<br>③ Playbook V2 演进配对回归门禁 **`NFR = 0`**（过拟合补丁 100% 拦截）且支持一键回退旧版；<br>④ 真实付款/发单/提预算强制展示对象、金额与周期，拒绝 0 扣款 0 外发；<br>⑤ 共享空间私人底价 0 泄漏，收回共享后停止同步 | 仅剩静态表格或离线打不开；重算覆盖旧报价；演化工具抹掉手改单价或静默获得外发权；报价与付款混在一步；私人进货底价泄漏给拍档 | 真实运行（离线断网实测 + 真实 daemon + 新前端 + 模拟收款方零扣款核验） |
| **非开发者 3 · 普通跨设备用户（`J4` 家庭照片/资料委托）** | 手机浏览器/PWA 经轻待命中继向已授权家用电脑派发整理任务（或电脑合盖期间发消息/暂停令）→ 测试双桌面接管冲突与单设备撤权 | ① 零运维命令行门槛，界面看清资料所在设备与一键吊销入口；<br>② 家用电脑处理仅该机持有的真实样本交回真实产物；<br>③ 合盖收消息上线接手、双机接管旧机 `replaced` 零重连风暴、中继 0 字节明文；<br>④ 单设备秒级吊销后旧租约 100% 被拒 | 远端只回显 SHA-256 摘要；双机互踢或手机读库分裂；合盖消息丢失或重启重复执行；中继落盘明文 | 真实运行（两台物理/独立真机 + 真实中继进程 + 零明文内存/磁盘核查） |
| **开发者 / 复杂研究者 · Lev 跨周开源调研（`J1`）** | 空间挂载本地实验日志与「方案决策稿」→ 离页多步整理 → 直达原稿手改核心判断与翻案前提 → 跨 `S2 ↔ Pi ↔ Codex` 接续复核与洁净室盲审 → 读入外部仓库/网页测试污点外发拦截 → 配置后台空闲 Wiki/整理使用受控 Harness 与自定义预算阈值 → 跨机跑基准 + 彻底遗忘敏感草稿 | ① 跨执行器切换与 3 次软线压缩后硬标识符与翻案前提保留率 `100%`；<br>② 洁净室盲审零私有上下文泄漏；外部网页/MCP 污染后外发强制轻量确认；<br>③ 跨对话/换模型不掉智、配对 **`NFR < 5%`**（Playbook 确定性路径 **`NFR = 0`**）、Prompt Cache `>= 70%`；<br>④ 后台整理经受控 Harness 运行于只读沙箱零越权写盘、触达自定义预算阈值轻询问不静默扣费；<br>⑤ 彻底遗忘指定草稿后，跨源对话/轨迹/向量/快照重启复查 0 字节可恢复 | 切执行器或压缩后失忆；盲审泄漏私有路径；外部文本诱导静默外发；后台 Harness 绕过防泄密/直接写库或静默超额扣费；跨区彻底遗忘留下向量或衍生文本残余 | 真实运行（真实多模型 + 真实外部 CLI + 真实跨机 + 离线 `evals/` NFR 盲测 + `physical-edges` 字节核查） |

---

## 8. Lev 决策总表（2026-12-25 裁决状态）

以下合并记录了 [2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md#3-合并整理需-lev-裁决的-6-个关键决策点) 的 6 项核心决策点与本计划前后端并行排期及不可逆保留窗口。**Lev 已于 2026-12-25 对 `D1`–`D8` 给出明确裁决（`D1/D2/D4/D5/D6/D7/D8` 批准，`D3` 按③项修订后批准）；本文件现进入独立计划评审阶段，清零阻塞项后再同步回 `ROADMAP.md` 与拆波实施。**

| 编号 | 裁决事项 | 决策性质 | 2026-12-25 Lev 裁决状态 | 已批准执行口径（含 D3 修订） | 历史备选（未采纳） | 影响波次 |
| :---: | :--- | :---: | :---: | :--- | :--- | :--- |
| **D1** | **新前端首条代码门禁：纯 TS 客户端状态对账器（Alma PM-011）** | 可逆 · 最高时效 | **已批准** | 在 `FE-W0` 门禁升级 v1→v2 后，把零框架依赖的 9 规则纯 TS 状态对账器 + `WsHub` 游标竞态单测列为 `FE-W1` 首条必过门禁 | 直接在未来框架状态层内编写对账逻辑 | `FE-W1` / 闸门 G1 |
| **D2** | **CLS-RSI 防退化最小实验次序与 NFR 指标** | 可逆 | **已批准** | ① `evals/` 全部评测固定并列输出 **配对负翻转率（NFR）**；② 以 **Playbook V2 只读影子配对回归门禁（复用 Ring-1 `runShadowTap`）+ 激活版本回滚指针** 为 MVP-1，紧接服务 B2 的双速记忆评测（MVP-2） | 优先先做 MVP-2、将 Playbook 门禁顺延至 C1 | `BE-W2` / 闸门 G3 |
| **D3** | **记忆治理防过拟合、中文防塌缩与后台预算/Harness 路由** | 可逆（含轻交互取舍） | **已批准（含 ③ 修订）** | ① `preference-samples` 单次选样改为先局部/按需试跑，经复现或用户确认再升 `L0`；<br>② 中文语义聚类强制加分位校准 + 簇上限 + FTS5 双验，**坚持阶段 1 纯 SQLite BLOB 零 `sqlite-vec`**；<br>③ **取消生硬的固定比例封顶**，改为「用户自主设定 + 首次启用/超阈轻询问」预算策略（自定义日/月上限、按需运行、订阅/本机不设按量比例硬卡、一键暂停），并经薄后台推理适配器支持路由至直连模型或既有受控 Harness（`Codex / Claude CLI / Pi / ACP`，强制零写权/`forceScratchCwd: true` + `OutboundLeakFirewall` + 同舱室/三态污点过滤 + 仅返回结构化候选由本机确定性落盘 + `AbortSignal` 让路 + 0 字节彻底遗忘） | 原草案生硬固定比例日预算总池；或偏好直写 `L0 + pinned` | `BE-W2` / `FE-W3` / 闸门 G3 |
| **D4** | **长程上下文软线压缩与 B1 跨执行器接续** | 可逆 | **已批准** | ① S2 压缩从实测 `91.8%/98.4%` 同步阻塞前移至 **`60%–70%` 软线** + 外置活跃约束短块 + `doc_search` 历史检索；② 落地跨 `S2 ↔ Pi ↔ Codex` 持久化 `active-work`；③ 允许 Brain 轮次在当前 Space 舱室内落盘 Pi/Codex 原生会话（遵守彻底遗忘） | 维持 Brain 轮次仅靠有限历史、不落盘外部原生会话 | `BE-W1`（B1）+ `BE-W2`（软线压缩） |
| **D5** | **离页汇报契约与 `@Bot` 多模型 90/10 配模预设** | 可逆 | **已批准** | ① A3 离页任务采用 **Outbox 投递水位线 + 回合边界合批 + 无新结论静默收尾 + ~450 字金字塔回执直达原件**；② 在 `@Bot` 后台托付提供可选「强脑统筹 + 快手执行（90/10）」预设，单线任务（$K=1$）保持直连 | 每完成一任务单独推送完整摘要；或不提供 90/10 预设 | `BE-W1` / `FE-W0`（阶段 3–4 规范） / `FE-W2` |
| **D6** | **B3 轻待命中继架构定调（拓扑借壳、加密守己）** | 可逆 | **已批准** | 借 `alma-relay` 零落盘出站 WSS 拓扑与 PM-266 显式 `replaced` 接管态，**严格保留 Silan 既有 `X25519 + Ed25519 + XChaCha20-Poly1305` 信封、`fencingToken` 与 DPoP/`CapToken` 授权** | 暂不引入 `replaced` 接管协议、仅手工切换或直连 Tailscale | `BE-W3` / 闸门 G4 |
| **D7** | **前后端并行排期（`BE-W1..W3` × `FE-W0..W3`）与生产切换闸门** | 排期 & 不可逆开关门控 | **已批准** | 按本计划统筹排期推进：独立计划评审清零后同步回 [ROADMAP.md](../architecture/ROADMAP.md#direction-review) 并启动 `BE-W1` 与 `FE-W0` 并行；**生产默认 `legacy_trust_cell` / `enableDetachedRuns=false` 及已部署 `fd0f6d0` 维持不动**，直至闸门 **G2** 真模型 A4 闭环通过后再另行提请 Lev 批准切换 | 推迟 `BE-W2` 调研增强项至 `FE-W2` 上线后 | 全链路统筹排期 |
| **D8** | **三项长期不可逆议题保留窗口确认** | 不可逆 · 保持冻结 | **已批准（维持冻结）** | ① 独立钱包连接器与预授权额度维持未批准候选；② Ring-0 L2 微调（分域 `authority_epoch`/`compartment_epoch` + 持久披露计数）仅在上层实测复现跨区误杀后另行立项双签；③ 远程只读 MCP/云模型接触私有或受污染内容时采用「连接器显式范围 + 污染后外发轻量确认」 | 提前开启 L2 内核小改；或每次传出私有片段逐次弹窗 | 跨阶段架构红线 |

---

## 9. 独立评审与拆波执行清单（供主控使用）

1. **独立跨模型计划评审（当前下一步）**：基于 Lev 2026-12-25 已批准的 `D1`–`D8`（含 `D3③` 修订）口径对本计划做独立跨模型评审（核对四环合规、源码锚点准确性、后台受控 Harness 只读沙箱边界、Build vs. Adopt 与跨角色验收），清零全部阻塞项。
2. **回写权威活契约**：独立评审通过（APPROVE 且零阻塞）后，按已批准口径同步更新 [ROADMAP.md#direction-review](../architecture/ROADMAP.md#direction-review) 与 [TECH_STACK.md](../architecture/TECH_STACK.md)。
3. **冻结 G1 共享契约并拆波并行**：合入 `packages/contracts` 首批只读契约与夹具，启动 `BE-W1` 与 `FE-W0` 双轨并行推进。
