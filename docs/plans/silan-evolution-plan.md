# Silan 全能力整合与前后端演进实施计划

> **文档状态：`origin/main @ 3639d55` 已全绿合入后端五波（`G1 + BE-W1..W4 @ 3639d55`，CI `#51904012312` 全绿，`540/540` PASS + 三套评测基准 PASS `NFR=0`，累计 5 波 Ring-0/1 零行改动）与 Web 功能基线（`FE-W1..W3b @ ef6eecf`，`apps/web` `80/80` + `test:e2e:g2` PASS、`packages/ui` `65/65`、Studio `0 chunk warnings`）；当前并行推进（均尚未合入 `main`）：① 后端 `BE-W5` 能力跃升波；② 独立分支 `feat/fe-v2-coss-studio` 前端方案 A 成熟组件重装（Step 0 + Step 1 已过 R2 评审，正进行 Step 1 v2.1 精修待 Lev 验收后进 Step 2 主工作台）；`v0.6` 桌面薄壳评估 `Tauri v2` 替代 Electron**
>
> - **当前工作树基线（2026-12-26 · `origin/main @ 3639d55`）**：线上 staging `fd0f6d0`（`:4731`、`apps/web/dist/`、`/home/ubuntu/.silan-data`）原样保留，生产策略未切（维持 `authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`、零存量库迁移）；主干已合入：① **G1 浏览器安全 `@silan/contracts`（`b243fd7`，`DAEMON_EVENT_TYPES = 122`）**与 **设计系统门禁 v2（`526b9ae`）**；② **后端五波 `G1 + BE-W1..W4 @ 3639d55`**（`BE-W4 @ 8a70380` 经 `Carbon (High)` 审计与务实独立评审一次 `APPROVE` 0/0/0，CI `#51904012312` 全绿，修透 8 项主线缺陷、落地 `F-02.07`/`F-02.08` 后台自动触发、完成 `F-01.07/A3` 真实存量 SQLite 正向切换/回滚演练、根治 2 处 2-vCPU CI 抖动并确立 5 条反过度防御测试准则，累计 5 波 0 改冻结 Ring-0/1，根目录 `npm test` `540/540` PASS + 三套评测基准 PASS `NFR=0`）；③ **Web 功能基线 `FE-W1..W3b @ ef6eecf`**（`packages/ui` `65/65`、`apps/ui-docs` `0 chunk warnings`、`apps/web` **`80/80` PASS** + `test:e2e:g2` PASS，`.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `@xyflow/react@13.1.0` MIT 画布 + `manifest.webmanifest`），CI `verify-frontend` 与 [scripts/deploy-staging.sh](../../scripts/deploy-staging.sh) 已落地。**当前并行进行中（尚未合入 `main`）**：**后端 `BE-W5`**（`B1` `Claude CLI` + `ACP` 五执行器、`F-06.04` 远端算力门禁一键合入、`F-01.05` S2 原生 PDF/Excel、`F-03.02` 开箱 `AsrProvider`、`v0.7` 后端先行）与 **前端方案 A 重装（独立分支 `feat/fe-v2-coss-studio`）**（`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` 原生 Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`，不用 `Vercel AI Elements`、零 `@radix-ui/*`，参考 Craft 3.x；Step 0 + Step 1 过 R2 评审，正做 Step 1 v2.1 精修待 Lev 验收后进 Step 2 主工作台）。`v0.6` 桌面薄壳评估 `Tauri v2` 替代 Electron（GPUI 仅作未来极速全局呼出条候选；可选交互式 `silan tui`）；单次真云模型冒烟、真机实测与 Lev 切流决策单列。
> - **执行与变更边界**：冻结 Ring-0/1（`packages/kernel` / `packages/vm`）保持零改动；Lev 已于 2026-12-25 批准 D1–D8 方向（含 D3③ 预算自主化与后台受控 Harness 路由修订），本统筹计划现已按 `3639d55` 实况同步回 [路线图](../architecture/ROADMAP.md#direction-review)、[当前可用](../product/NOW.md)、[架构取舍](../architecture/ARCHITECTURE.md) 与 [技术栈](../architecture/TECH_STACK.md)，生产切流与策略切换仍待方案 A 验收、单次真云模型冒烟与 Lev 批准。

活契约锚点：[产品方向](../PRODUCT_DIRECTION.md) · [用户旅程](../product/JOURNEYS.md) · [当前可用](../product/NOW.md) · [路线图](../architecture/ROADMAP.md#direction-review) · [架构取舍](../architecture/ARCHITECTURE.md) · [功能地图](../architecture/FEATURE_MAP.md) · [技术栈](../architecture/TECH_STACK.md) · [研发与验收](../DEV_WORKFLOW.md) · [品牌规范](../brand/BRAND_GUIDELINES.md) · [设计系统](../design/DESIGN_SYSTEM.md)

调研与历史计划锚点：[2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md) · [CLS-RSI 精读](../research/cls-rsi-self-improvement-analysis.md) · [MiniMax Bunny 调研](../research/minimax-bunny-attention-harness-analysis.md) · [Alma 代码级审计](../research/alma-vs-silan-architecture-audit-analysis.md) · [执行与恢复实验](../research/execution-recovery.md) · [记忆 2.0 与个人 Wiki 调研](../research/memory-v2-personal-wiki-research.md) · [画布与动态 UI 调研](../research/v055-craft-canvas-surface-oss-research.md) · [交接复现页](agentic-os.md) · [授权基线](authorization-journey.md)

---

## 1. 文档定位、状态声明与两类任务分界

本计划的唯一职责，是将 Silan **现有六份活契约、`ROADMAP.md` 与 `FEATURE_MAP.md`（`F-01`..`F-09`）** 同 **2026-12 三项外部标杆调研（CLS-RSI × MiniMax Bunny × Alma）及既有技术调研（执行与恢复、记忆 2.0 × 个人 Wiki、画布 × `SurfaceSpec`）** 融会贯通，产出一份严格区分 **前后端共享契约、后端分波次需求（Ring-1.5 / Ring-2）与前端分波次需求（设计系统七层生长）** 的统筹实施方案。

为防止调研启发悄悄改写既有产品承诺，或把待评审改善与已冻结主线混为一谈，下表严格切分 **既有已批准主线** 与 **本次调研新增改善（Lev 2026-12-25 批准并已过 R2 计划评审，`3639d55` 已合入后端五波 `BE-W4` 与 Web 功能基线 `FE-W1..W3b`，现并行推进 `BE-W5` 与独立分支 `feat/fe-v2-coss-studio` 方案 A 重装）**：

| 维度 | 既有已批准主线（来自活契约与 `ROADMAP.md`） | 本次 2026-12 调研新增改善（Lev 2026-12-25 已批 · `BE-W4 @ 3639d55` 收官，现并行推进 `BE-W5` 与方案 A 重装） | 不可逆 / 须 Lev 显式批准闸门 |
| :--- | :--- | :--- | :--- |
| **共同工作现场与交接（A1–A4）** | 后端 `note.updated`、A2 单批恢复、A3-1 `explicit_default_b`/`until_revoked`/`finite` 与 C3 撤权、A3-2 离页/主动停/`SIGKILL` 对账、A4 后端单笔记原件引用（[NOW.md#L44-L55](../product/NOW.md#L44-L55)）；A4 正常界面闭环待新前端重建后验收 | ① **客户端纯 TS 状态对账器（9 规则 + 游标栅栏）** 作为新前端首条代码门禁（Alma PM-011）；<br>② **A3 Outbox 投递水位线 + 回合边界合批（人类确认暂停 `immediate_approval` 直通豁免）+ 协议级无结论静默收尾 + 简明三层金字塔结构（按内容自然表达、不设机械字数上限）+ 原件直达链接**（Bunny 机制一/四） | 生产默认策略切换（`legacy_trust_cell` → `explicit_default_b`、`enableDetachedRuns=false` → `true`）、存量零静默迁移口径与正式打标须 Lev 批准 |
| **跨执行器与长程运行（B1）** | 授权内同一成果跨执行器接续（`S2 → Pi → Codex → Pi` 与 `Codex → Codex`）；有限历史本地定向 23 项已过（[b1-executor-history.test.ts](../../tests/b1-executor-history.test.ts)） | ① **Brain 轮次在当前 Space 舱室按 `(spaceId, conversationId, harness, actorScope)` 落盘 Pi/Codex 原生会话**（解耦 `botCompartmentId` 依赖，首期覆盖 `S2 ↔ Pi ↔ Codex`）；<br>② **跨 `S2 ↔ Pi ↔ Codex` 持久化领域中立 `active-work` 短块**（硬标识符零转述丢失，Alma PM-357）；<br>③ **代码锁死委派深度 1 + 原话直拼 `user_words` + >4k 回报首尾各 800 tokens 截断** + 可选 `@Bot` 90/10 配模（Bunny 机制三，单线 $K=1$ 禁用） | 执行底座继续优先扩展 S2（[execution-recovery.md#L3](../research/execution-recovery.md#L3)）；未来若正式引入上游执行底座须过退出成本复核与 Lev 批准 |
| **长期判断与 Memory 2.0（B2）** | 换对话、换措辞、换模型找回依据、本期例外、下期恢复与草稿真实状态（`F-02.01`–`09`、`F-05.03`）；后端已有 `memory_embeddings`、`compilePersonalWiki` 与混合检索路由 | ① **S2 一次性滞回软线压缩（越 60%–70% 一次性压至 `<= 35%`）+ 置尾外置活跃约束短块**（Bunny 机制二，稳守 Prompt Cache `>= 70%`）；<br>② **配对负翻转率（NFR）门禁 + Playbook V2 双阶段影子回归（Ring-1.5 纯内存重放 + 单次冻结 Ring-1 `runShadowTap` 审计落盘，0 行改 `packages/vm`，零业务写盘/零外发/纳入 0 字节彻底遗忘）+ 激活版本回滚指针**（CLS-RSI）；<br>③ **偏好选样先局部试跑再升 `L0` + 睡眠期效用降权归档**（CLS-RSI）；<br>④ **中文聚类防塌缩护栏**（相对分位 + 簇上限 + FTS5 双验，坚持纯 SQLite BLOB 0 原生 `sqlite-vec` 依赖，Alma PM-024）；<br>⑤ **用户自主/超阈轻询问预算策略 + 后台整理支持路由至既有受控 Harness（`Codex / Claude CLI / Pi / ACP`，`packages/contracts` 纯接口 + `packages/ports` 适配器，零宿主挂载 + `0700` 空临时 `scratchCwd` 退出即销毁 + 六条硬安全护栏）**（Lev 2026-12-25 D3③ 修订） | D3 方向已获 Lev 批准；具体首次启用/超阈轻询问交互样张纳入 `FE-W0` 原型评审，生产默认行为变更须经独立评审与 Lev 放行 |
| **多端中继与个人软件（B3 / C1）** | B3 两台真机真实产物与撤权（`F-06.06`）、轻待命中继（`F-04.06`）；C1 个人软件延续 Artifact 身份/数据/手改/版本且演化不扩权（复用 `SurfaceSpec` / `Playbook` / `Canvas`） | ① **零落盘出站 WSS 拓扑 + 严格单活 `primary_host` 显式 `replaced` 接管终态**（Alma PM-266），底层严格守住 Silan `X25519/Ed25519/XChaCha20-Poly1305` E2EE 并补齐节点持久 `fencingToken`/`authorityEpoch` 单调硬拦；<br>② **按错单成本分级触发既有的 `sealed_runs` 洁净室复核**（反制“每单必挑错”与“全量重审”，Bunny）；<br>③ **极简回归事故索引门禁**（`docs/architecture/REGRESSION_INDEX.md` + `tests/regression-index.test.ts`，Alma Postmortem 纪律） | 独立钱包连接器与预授权额度维持未批准候选；若未来需要受限 App 运行时或 L2 内核微调（分域版本号/持久披露计数），须上层失败复现 + 独立双签 + Lev 批准 |
| **设计系统与新前端重建** | `main @ 3639d55` 已合入 Web 功能基线 `FE-W1..W3b @ ef6eecf`（`232` Tokens / `50` 组件 `65/65`、`apps/web` `80/80` + `test:e2e:g2` PASS、`.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `@xyflow/react@13.1.0`、`0 chunk warnings`） | 经 Lev 亲测纯手搓 CSS Modules 未达一线视觉水准，已批准在独立分支 **`feat/fe-v2-coss-studio`** 启动**方案 A 成熟组件重装**（`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`，不用 `Vercel AI Elements`、零 `@radix-ui/*`，参考 Craft 3.x）；Step 0 + Step 1 过 R2 评审，正做 Step 1 v2.1 精修（尚未合入 `main`） | 方案 A Step 1 v2.1 验收、Step 2 主工作台精雕、单次真云模型冒烟、macOS Retina/120Hz 复核与线上切流均由 Lev 批准 |

---

## 2. 一图看懂：全能力整合矩阵（调研 × Roadmap × 功能编号）

### 2.1 全能力整合主矩阵

| 演进板块 | Roadmap 位置与现状 | 关联功能编号（`FEATURE_MAP.md`） | 外部标杆与既有技术调研落点 | 后端波次 | 前端波次 |
| :--- | :--- | :--- | :--- | :---: | :---: |
| **A4 · 共同工作日用闭环** | 后端 `BE-W1` 已双签合入；前端 `FE-W2`（`W2a + W2b @ 69e4d73`）确定性隔离真服务 + 真 Chromium Gate G2（A1–A4）已全绿合入（反假绿 `APPROVE`，`46/46 + 8/8 + 2/2` + `test:e2e:g2` PASS），真云模型 1 次冒烟与 Lev 切换放行单列 | `F-01.03`、`F-01.05`–`F-01.08`、`F-06.01` | **Alma PM-011**（纯 TS 9 规则客户端状态对账器）、**Bunny 机制一/四**（A3 Outbox 水位线 + 静默收尾 + 简明三层金字塔结构〔按内容自然表达、不设机械字数上限〕+ 原件直达链接）、[execution-recovery.md](../research/execution-recovery.md)（A3-2 解耦与重放禁令） | `BE-W1`（已完成） | `FE-W2`（隔离 G2 全绿；真模型冒烟单列）→ `FE-W3a` |
| **B1 · 跨执行器连续性** | 授权内 `S2 → Pi → Codex → Pi` 与 `Codex → Codex`；`BE-W1` 确定性闭环已双签合入（Brain 会话槽位、`active-work` 持久化、委派硬边界），真模型续验归 `BE-W2` | `F-05.03`、`F-06.01`、`F-06.03`、`F-06.05` | **Alma PM-357 / PM-363**（跨执行器持久化 `active-work` 硬标识符、Daemon 状态机防 `argv` 抖动）、**Bunny 机制三**（深度硬锁 1 + 原话直拼 + >4k 截断 + `@Bot` 可选 90/10 配模） | `BE-W1`（已完成） | `FE-W2`（展示态映射零改 UI） |
| **必要治理 · 安全与运行底座** | `BE-W1` 已获 L2 安全双签合入（二维正交污点、全路径 `OutboundLeakFirewall`、KEK 24h 续租与 RAM 清零、跨区彻底遗忘、`trust-cells` 单目录精准中止、`REGRESSION_INDEX.md`）；CI `verify-frontend` 守三端前端 | `F-01.07`、`F-08.01`–`F-08.07`、`F-06.04`、`F-06.07` | **Silan 架构深审**（Ring-1.5 二维正交污点积格且冻结 Ring-1 `packages/vm` 0 改动、统一 `inspectSensitiveWritePayload` 全路径、KEK 24h `kek-manager` 续租与 `zeroAllKeks()`、跨 Space 派生彻底遗忘注册表、`bwrap` 孤儿核对）、**Alma 事故纪律**（`docs/architecture/REGRESSION_INDEX.md` + `tests/regression-index.test.ts`）、**CLS-RSI 安全红线**（污点闭合前禁外部轨迹自动提炼规则） | `BE-W1`（已完成） | `FE-W1`（410 彻底遗忘清理已落地）/ `FE-W3`（隐私与权限中心） |
| **B2 · 长期判断与 Memory 2.0** | 后端 `BE-W2 @ c05bd4b` 确定性闭环已双签合入，前端 **`FE-W3a @ f5be7fd`**（Today / 个人 Wiki & 记忆 2.0 / `D3③` 自主预算治理，R2 `APPROVE` 0/0/0，根目录 `532/532` + 三套评测基准 PASS）已全绿合入；真云模型盲测单列 | `F-02.01`–`F-02.09`、`F-05.01`–`F-05.07` | **Bunny 机制二**（S2 越 60%–70% 一次性滞回压至 `<= 35%` + 置尾活跃约束短块 + 原文检索）、**CLS-RSI**（NFR 门禁、Playbook V2 双阶段影子回归〔0 行改 `packages/vm`〕、`preference-samples` 局部缓冲、睡眠期主动归档剪枝）、**Alma PM-024 & 中文塌缩**（坚持纯 SQLite BLOB `Int8` + 中文聚类防塌缩护栏）、[memory-v2-personal-wiki-research.md](../research/memory-v2-personal-wiki-research.md) | `BE-W2`（已完成） | `FE-W3a`（`f5be7fd` 已合入） |
| **B3 · 两台真机与轻待命中继** | 后端 `BE-W3 @ 2185432`（CI `#51795043456` 绿）与前端 **`FE-W3b @ ef6eecf`**（跨设备待命接力/节点掌控与 Mobile PWA，R2 `APPROVE` 0/0/0）均已全绿合入；两台物理真机跨网与 Android M5 配对留待真机实测 | `F-04.06`、`F-06.06`、`F-04.05` | **Alma PM-266 & `alma-relay` 拓扑**（零落盘出站 WSS + 严格单活 `primary_host` 显式 `replaced` 接管态，**保留 Silan `X25519/Ed25519/XChaCha20-Poly1305` E2EE** 并补齐节点持久 `fencingToken`/`authorityEpoch` 单调硬拦）、[execution-recovery.md](../research/execution-recovery.md)（保持单授权真源与可退出性） | `BE-W3`（`2185432` 已完成） | `FE-W3b`（`ef6eecf` 已合入，待双真机跨网实测） |
| **C1 · 个人软件成长与轻协作** | 后端 `BE-W3 @ 2185432` 与前端 **`FE-W3a` + `FE-W3b @ ef6eecf`**（C1 三层演进、Today 持久化钉选小组件、懒加载 `@xyflow/react@13.1.0` 无边画布与 `.canvas` 导入导出、共享空间 `withdraw-share`、多模态上传、邮件预览、付款 2PC 与原子升级回退，R2 `APPROVE` 0/0/0）均已全绿合入；真实邮件/付款通道与真模型离网日用留待真机验收 | `F-01.06`、`F-03.01`、`F-03.06`–`F-03.07`、`F-07.01`–`F-07.03` | [v055-craft-canvas-surface-oss-research.md](../research/v055-craft-canvas-surface-oss-research.md)（JSON Canvas 1.0 + SQLite 节点变基 + 零 `eval` `SurfaceSpec`）、**CLS-RSI MVP-1**（Playbook V2 双阶段配对回归与版本回退）、**Bunny 持有成本公式**（按需加载控前缀税） | `BE-W3`（`2185432` 已完成） | `FE-W3a + FE-W3b`（`ef6eecf` 100% 已合入） |
| **设计系统与新前端重建** | `main @ 3639d55` 运行 `FE-W1..W3b @ ef6eecf` 基线（`65/65`、`80/80` + `test:e2e:g2` PASS）；**方案 A 成熟组件重装在独立分支 `feat/fe-v2-coss-studio` 进行中（未合入 `main`）**：Step 0 + Step 1 过 R2 评审，正做 Step 1 v2.1 精修（6 套主题色实验室/原子组件库/独立 `Sidebar`/Craft 级 `RightInspector`） | 贯穿 `F-01`–`F-08` 全部 Web 入口 | 方案 A 栈：`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` 原生 Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`（不用 `Vercel AI Elements`、零 `@radix-ui/*`，参考 Craft 3.x）+ 保留 **Alma PM-011**（`ThreadStateLedger`）+ **Bunny**（三层金字塔离页回执） | 后端 `BE-W1..W4` 已完工，`BE-W5` 进行中 | `FE-W1..W3b` 基线在 `main`；方案 A Step 1 v2.1 进行中 → Step 2 |
| **`v0.6` · 14 天真实日用与桌面交付** | 日用出口里程碑（后端 `BE-W4 @ 3639d55` 收官且 `BE-W5` 启动，待前端方案 A 验收、单次真云模型冒烟、Lev 切流、桌面薄壳与真机实测） | `F-01.01`–`F-01.04`、`F-03.02`–`F-03.05`、`F-04.01`–`F-04.05`、`F-09.01`、`F-09.03`–`F-09.04` | 评估 **`Tauri v2`**（Rust 高性能薄壳复用 `apps/web`）替代重型 Electron（不以纯 GPUI 重写主 UI，GPUI 仅作未来极速全局呼出条候选；可选交互式 `silan tui`）、`silan-ime` Android M5 真机联调、离线 `pending-rollback.json` 升级回退、全站双语与无障碍真机走查 | `BE-W4` 已收官，`BE-W5` 进行中 | 方案 A Step 2 → `Tauri v2` 薄壳与 14 天日用 |

> **远期边界（不进入本轮施工，仅保留契约接口）**：`v0.7` 主动协助（Skydive 级按需跨应用桌面协同 `F-06.02` 升维、事件与日程触发、语音、可移植配方）、`v1.0` 跨用户联邦委托（`F-07.04`–`F-07.06`）与数据门控 `S3` 本机小决策模型（`F-09.05`，待脱敏回放集达标后通过 Ring-1 `runShadowTap` 评估）严格留在路线图对应里程碑与 [Parking Lot](../architecture/ROADMAP.md#3-parking-lot-out-of-scope-until-triggered)。

### 2.2 坚持保留的 Silan 护城河与「绝不照搬」红线

| 类别 | Silan 坚持守住的护城河 | 明确「绝不照搬」的外部做法与理由 |
| :--- | :--- | :--- |
| **产品形态** | **Artifact-First 共同工作现场**：人直接打开/手改动态笔记、挂载文件、画布与个人工具，对话是协作入口而非信息黑洞（[PRODUCT_DIRECTION.md#L16-L20](../PRODUCT_DIRECTION.md#L16-L20)）。 | **绝不照搬** Bunny 的「单聊天框总管吞噬成果主舞台」形态，亦不在非代码空间塞入 Git/分支/终端等开发者专属 UI（[AGENTS.md](../../AGENTS.md) 零开发者沙文主义）。 |
| **架构分层** | **Ring-0（`kernel-v0.1.1`）与 Ring-1（`packages/vm`）冻结**：零业务词表、零外部 npm 依赖、完整 2PC 与 Hash Chain（[boundary.test.ts](../../tests/boundary.test.ts)）。 | **绝不**为适配外部组件或研究机制向 Ring-0 塞入业务名词；**绝不**照搬 Go/MyGo WASM 跨语言重写或 `herdr` 终端窗格劫持。 |
| **隔离与防泄密** | **Linux `bwrap --unshare-all` 硬沙箱**（[packages/sandbox/src/index.ts#L37](../../packages/sandbox/src/index.ts#L37)）、外部执行器无写权 `forceScratchCwd: true`、[OutboundLeakFirewall](../../packages/secrets/src/leak-firewall.ts#L72) 与 RAM 临时凭据租约。 | **绝不照搬** Alma `bunSandbox.ts` 默认开网轻沙箱，绝不取消 `forceScratchCwd` 或在缺 `bwrap` 时静默降级裸宿主执行。 |
| **加密与中继** | **`X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305`** 信封，AAD 强绑定 `fencingToken/authorityEpoch/seqNo` 与 `E2eeReplayGuard`（[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)），配 DPoP + 衰减 `CapToken`。 | **绝不**放弃自家 E2EE 密码套改用 `alma-relay` 的独立 P-256 套件。 |
| **记忆与彻底遗忘** | **五作用域白盒记忆、双时间单头血缘、`HumanBlockProtectedError` 人工块保护与 0 字节物理彻底遗忘**（[compartment-shred.ts#L45-L49](../../apps/daemon/src/services/compartment-shred.ts#L45-L49)）。 | **绝不**采用带墓碑复活风险的 `Yjs`、破坏单库原子清零的外部图/向量双引擎（Neo4j/LanceDB），或阶段 1 默认必选跨平台易炸的原生 `sqlite-vec`（Alma PM-024）。 |
| **自演化边界** | **确定性代码边界 + 人类最终确认阀 + 零业务写盘/零外发双阶段影子回归（Ring-1.5 纯内存配对重放 + 单次冻结 Ring-1 `runShadowTap` 审计落盘并纳入同舱室 0 字节彻底遗忘）**。 | **绝不**允许 Agent 自动改写工具/中间件源码；**绝不**无人类确认自动修改全局常驻提示词或 `harness-policy.json`；**绝不**照搬 CLS-RSI 在线高成本多探针重跑（527M Token）或论文超参自动放行。 |
| **注意力与开销** | **按需激活与用户自主开销治理**：后台整理、记忆提炼、Wiki 编译与剪枝采用**用户自定预算/超阈轻询问策略**（告别生硬固定比例封顶，支持自定义日/月上限、按需运行或路由至已配置受控 Harness 复用订阅/本机额度，绝不静默扣费），同时保持 Prompt Cache `>= 70%`、`deferMcpToolThreshold: 6`。 | **单任务（$K=1$）绝不硬套协调层**（避免多烧 31%–41% Token）；**绝不**默认给普通用户开 20 路待确认积压、强制“每单必挑错”或全量 40% 算力盲审；**绝不**把直接写库或跨 Space 读取权交给后台外部 Harness。 |

---

## 3. 前后端共享契约层（Contracts & Parallel Boundary）

### 3.1 零手工双份契约：前后端完全并行的机制保障

吸取 `fd0f6d0` 旧前端手工镜像 `v05Contracts.ts` 漂移的教训（[ARCHITECTURE.md#L50](../architecture/ARCHITECTURE.md#L50)），新演进期前后端并行遵循三条铁律：

1. **单一契约真源与浏览器安全清零门禁（G1 `b243fd7` 已落地）**：所有前后端交互类型、校验 Schema、错误码枚举与 WS 事件载荷（`DAEMON_EVENT_TYPES = 122`）全部定义在 [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)（仅依赖 `zod`）。四项 G1 闭环已合入 `main`：① `TextEncoder` 替换 Node `Buffer.byteLength`；② 新增 `packages/contracts/package.json`（`@silan/contracts` browser-safe `exports`）；③ 新增 `tsconfig.contracts-browser.json`（`npm run typecheck:contracts-browser`）；④ [tests/boundary.test.ts](../../tests/boundary.test.ts) `BOUNDARY-3` 机械禁止 `packages/contracts/src/**` 出现非字符串字面量的 `Buffer` / `process` / `global` / `require`。新前端 `apps/web`（`FE-W1a`）已直接消费 `@silan/contracts` 浏览器安全导出，**永久禁止手工抄写第二份类型文件**。
2. **三段职责隔离**：后端 `apps/daemon` 只发布系统事实与受控动作接口；新前端 `apps/web`（`application` 层）独占协议适配、纯 TS 状态对账与事件订阅；共享 UI 六层 `packages/ui`（`foundation`–`patterns`）与 `apps/ui-docs` 严格零业务 I/O、零权限裁决、零 daemon 客户端导入（[DESIGN_SYSTEM.md#L50](../design/DESIGN_SYSTEM.md#L50)）。
3. **契约先锁、双轨并行**：每个汇合闸门前先合入 `packages/contracts` 只读契约与确定性夹具（Fixtures），后端依契约推进真实运行时与 SQLite/Kernel 集成，前端依同一契约推进纯 TS 状态对账器、设计系统样张与组件实现，两端零互等阻塞。

### 3.2 五组核心共享契约

| 契约组 | 核心契约对象与真源锚点 | 后端强制保证（Ring-1.5 / Ring-2） | 前端强制保证（纯 TS 对账器 + `application`） | 失败/竞态防假绿底线 |
| :--- | :--- | :--- | :--- | :--- |
| **C-1 · 状态对账与单调游标栅栏** | `WsHub` 递增游标（[ws-hub.ts#L40-L43](../../apps/daemon/src/runtime/ws-hub.ts#L40-L43)）、`daemon_events` 全事件表（[runtime.ts#L100-L243](../../packages/contracts/src/runtime.ts#L100-L243)，G1 增补 `s2.run_started` / `s2.run_updated` / `s2.run_settled` / `outbox.item_enqueued` / `outbox.batch_delivered`）、结构化 `409`/`410` 错误 Schema 与零框架 `ThreadStateLedger` 契约 | ① WS 握手前鉴权，按 `afterCursor` 无缺口无重复追赶；修复 [daemon-store.ts#L446-L449](../../apps/daemon/src/stores/daemon-store.ts#L446-L449) `getLatestCursor()` 为 `MAX(sqlite_sequence.seq, MAX(cursor))`，杜绝遗忘删行后游标回退；<br>② 所有权威快照响应（会话、运行实况、笔记、托付）统一透出单调 `snapshotCursor`（兼容保留旧 `cursor`/`streamCursor`）；<br>③ 所有 shred 路由（含 [routes/core.ts#L221-L233](../../apps/daemon/src/routes/core.ts#L221-L233)、[routes/shared-spaces.ts#L426-L440](../../apps/daemon/src/routes/shared-spaces.ts#L426-L440)、[routes/security.ts#L435-L442](../../apps/daemon/src/routes/security.ts#L435-L442)）统一在 `shredCompartment` **之后**发出 `compartment.shredded`（`spaceId: null`，`payload` 携带 `compartmentId` / `shreddedSpaceId`），防止墓碑刚写入即被 [shred-purge.ts#L193](../../apps/daemon/src/stores/shred-purge.ts#L193) 自删；后续读取一律返结构化 `410`（`code: "compartment_shredded"`） | ① **9 规则纯 TS 状态对账器**先于 UI 框架落地（直接消费过 `tsconfig.contracts-browser.json` 门禁的 `packages/contracts`）；<br>② HTTP/SWR 响应的 `snapshotCursor < localAppliedCursor` 时**拒绝覆写**流式进行中回合；<br>③ 收到 `410`（`compartment_shredded`）/ 墓碑即物理清出本地缓存且防旧响应回魂；<br>④ 消费结构化 `409`（`already_settled` / `wake_rejected` / `idempotency_conflict` / `stale_run_basis` / `space_archived` / `revision_conflict`）严格分流；主动停止后丢弃迟到流片段 | 严禁靠组件本地 `useState` 拼凑流态；过期快照、遗忘删行后游标不回退、墓碑防自删、乱序重连、409/410 与双端并发必须在无浏览器单测中 100% 确定性覆测 |
| **C-2 · 离页 Outbox 与两行诚实/金字塔回执** | `GET /api/spaces/:id/turns?includeRecovery=1&includeRunStatus=1`（[conversations.ts#L141-L144](../../apps/daemon/src/routes/conversations.ts#L141-L144)）、`GET/POST /api/spaces/:id/s2/runs/:runId[/stop]`（[s2-runs.ts#L148](../../apps/daemon/src/routes/s2-runs.ts#L148), [L219](../../apps/daemon/src/routes/s2-runs.ts#L219)）、提升冻结至 `packages/contracts` 的 `DetachedRunStatusView` / `S2ResumeRequestBody` / `S2ResumeResponse`（含 `approvalNoteApplied`）/ `S2RunStopResponse` / `ConversationTurnsResponse` / `OutboxDeliveryCursor` | ① 严格分开“已发生动作”与“剩余任务”，透出 `effectState`、`replayForbidden: true`、`unknownEffectIds` 与单调 `costState`（`unsettled > estimated > reported > none`，[run-status.ts#L214](../../apps/daemon/src/s2/run-status.ts#L214)）；<br>② 重启收敛为 `interrupted(daemon_restart)` 绝不自动续跑；<br>③ Outbox 新表 DDL 严格参照 [stores/attempts.ts#L38-L39](../../apps/daemon/src/stores/attempts.ts#L38-L39) 门控于 `enableDetachedRuns === true`（严守生产零存量库迁移）；记录投递水位线与完整终态枚举（`disposition: "delivered" \| "coalesced" \| "suppressed_no_new_finding" \| "immediate_approval"`），多任务在回合边界 60s 合批、无新结论静默收尾，**需人类立即确认的暂停事件直通豁免 60s 合批窗口（`immediate_approval`）** | ① 回执 UI 强制分两行渲染（第一行已落盘动作，第二行剩余任务/新暂停/未知结果），新暂停优先；<br>② 离页任务结论按 **简明三层金字塔结构（按内容自然表达、不设机械字数上限）+ 原件直达链接**（首句直答 + 原件直达链接 + 关键依据与差异 + 唯一待确认项，对齐 [voice-copy.md](../design/foundations/voice-copy.md)）呈现；<br>③ `replayForbidden: true` 时禁用盲目重放按钮；<br>④ 切页/卸载/断连只退订，**绝不调用 `/stop`** | 拒绝、部分回滚、`continueRun: false`、续跑抛错、`OutcomeUnknown`、重启中断均**不得**收折为「已完成」；未透传批准附言不得暗示已采纳（`approvalNoteApplied: false`）；人类确认暂停 0 延迟送达 |
| **C-3 · Default B 一次/持续托付与撤权即停** | `WorkspaceGrantTermSchema` & `WorkspaceGrantDecisionSchema`（[v055-workspace-grants.ts#L74-L207](../../packages/contracts/src/v055-workspace-grants.ts#L74-L207)）、`GET/POST /api/spaces/:id/grants`（[grants.ts#L33](../../apps/daemon/src/routes/grants.ts#L33), [L75](../../apps/daemon/src/routes/grants.ts#L75)）、`revokeWorkspaceGrantThreeStep`（[workspace-grants.ts#L160](../../apps/daemon/src/services/workspace-grants.ts#L160)） | ① 显式判别期限 `{ kind: "until_revoked" } \| { kind: "finite", expiresAtMs }`，有限期优先，缺字段/哨兵值/旧 `TrustCell` 一律 fail-closed；<br>② 严禁发放永久执行凭证，每回合/每批仍签 10 分钟短期 Cap 并每文件实时核验 `(grantId, grantVersion)`；<br>③ C3 撤权在锁外三步即时中止目标目录在跑任务，续跑强制空工具，绝不动已写稿件 | ① 对话内按需浮出单张简短确认卡（绝不导向设置页或模式选档）；单次任务不诱导长期托付；<br>② 同一 `suspendedFiberId` 在全入口共享唯一一次决定，撤权后同步失效旧卡；<br>③ `application` 传输层严禁剥离 `grantDecision` 降级重试；<br>④ `ai` 确认卡纯 Props 渲染，不自行判定授权资格 | 保留未授权对照（单文件 5/6、双文件 6/6）；五类确认边界（首次托付、扩权越界、真实付款/提预算、对外不可逆承诺、污染后外发）与停止/撤权/撤回/遗忘四分独立 |
| **C-4 · 原笔记直达、`baseRevision`、人工块与 `surface` 保真** | `note.updated`（[note-events.ts#L45](../../apps/daemon/src/s2/note-events.ts#L45)、[routes/notes.ts#L417](../../apps/daemon/src/routes/notes.ts#L417)）、`touchedNotes`（[turn-recovery.ts#L40](../../apps/daemon/src/s2/turn-recovery.ts#L40)）、`HumanBlockProtectedError`（[edits.ts#L146](../../packages/notes/src/edits.ts#L146)）、`SurfaceSpecV1`（[v055-surface.ts](../../packages/contracts/src/v055-surface.ts)）、安全公式（[v055-surface-formula.ts#L10](../../packages/contracts/src/v055-surface-formula.ts#L10)）、[canvases.ts#L285](../../apps/daemon/src/routes/canvases.ts#L285)、[today.ts#L152](../../apps/daemon/src/routes/today.ts#L152) | ① 直写、批写与恢复落盘后均发真实单调版本 `note.updated`；<br>② `baseRevision` 乐观锁与人工块硬保护永不放宽；<br>③ 批次撤回保留外部手改且不误套独立保存笔记；<br>④ 画布严格兼容 Obsidian JSON Canvas 1.0 `.canvas`，`SurfaceSpec` 公式零 `eval` | ① 对话回执直接给出可点击「打开原件」入口，直达同一份动态笔记并自动消费 `note.updated` 原位刷新；<br>② 编辑相邻段落保存时，未改动 `surface` 块的 ID、类型、参数、公式与归属 100% 保真零降级；<br>③ 发生并发 `baseRevision` 冲突时执行三方规划：仅重放无冲突变更，遇同块冲突或基线不全即停并保留双方原文 | 严禁凭客户端本地草稿假装模型已重读新版本；严禁保存普通文本时将相邻 `surface` 块降级为 `paragraph`；严禁重放差异误删服务端新增段落 |
| **C-5 · 轻待命中继 E2EE + `replaced` 接管态** | `E2eeEnvelopeV1`（[e2ee-envelope.ts#L71-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L71-L120)）、`StandbyRelay`（[standby-relay.ts#L73-L100](../../packages/ports/src/relay/standby-relay.ts#L73-L100), [#L312-L315](../../packages/ports/src/relay/standby-relay.ts#L312-L315)）、IME/设备配对 DPoP（[pairing.ts#L42](../../packages/ports/src/ime/pairing.ts#L42)）与 G1 草案占位 `RelaySessionControlSchema` / `STANDBY_MESSAGE \| STANDBY_STOP \| STANDBY_ACK` | ① 中继零落盘、只存令牌哈希与在线会话表，零明文可见；`StandbyRelay` `primary_host` 槽位严格单活，新主机接管时先发显式 `replaced` 控制帧再关闭旧连接并递增 `fencingToken`；<br>② 远端节点（[node-worker.ts#L190-L249](../../packages/ports/src/nodes/node-worker.ts#L190-L249)）除 `E2eeReplayGuard` 外，持久化按 `primaryPubId` 维护 `minAcceptedFencingToken` 与 `minAuthorityEpoch` 单调硬拦 | ① 旧主机/客户端收到 `replaced` 立即停止自动重连，直至用户显式干预；<br>② 手机/桌面端清晰展示“资料停留在哪台设备、当前中继/直连状态、一键吊销该设备权限”；<br>③ 合盖期间离线发送的消息/暂停令明确标示「待主机上线接手」，绝不伪装已在远端执行 | 双机复用同一配对码零重连风暴、零脑裂；跨重启旧主机迟到帧 100% 被持久化 `fencingToken`/`authorityEpoch` 拦截；中继内存与磁盘 0 字节明文 |

### 3.3 G1 前置 `packages/contracts` 冻结精确清单

为确保 `BE-W1` 与 `FE-W1` 完全并行且零类型漂移，G1 前置提交按「**第 1 步立即锁死**」与「**草案占位**」两层精准切分：

| 冻结级别 | 模块 / 契约对象 | 精确变更与门禁内容 | 消费方 |
| :--- | :--- | :--- | :--- |
| **第 1 步立即锁死** | **浏览器安全基建 & 禁包门禁（`B-01` / `m-02`）** | ① [v05-s2.ts#L448](../../packages/contracts/src/v05-s2.ts#L448) 改为 `S2_CONTRACT_UTF8_ENCODER.encode(s).byteLength`；② 新增 `packages/contracts/package.json`（browser-safe `exports`）；③ 新增 `tsconfig.contracts-browser.json`（`"types": []`, `"lib": ["ES2024"]`）`tsc --noEmit` 门禁；④ [tests/boundary.test.ts](../../tests/boundary.test.ts) `BOUNDARY-3` 禁非字符串字面量 `Buffer`/`process`/`global`/`require`；⑤ 同步扩充 `BOUNDARY-2` 禁包列表（增补 `tldraw`、`yjs`、`expr-eval`、`filtrex`、`mathjs`、`elkjs`、`react-grid-layout`、`@blocksuite/`、`sqlite-vec`） | 全仓库 CI、`apps/web`、`apps/daemon` |
| **第 1 步立即锁死** | **`C-1` 事件枚举、游标与结构化错误（`M-01` / `M-02`）** | ① [runtime.ts#L100-L243](../../packages/contracts/src/runtime.ts#L100-L243) `DAEMON_EVENT_TYPES` 增补 `s2.run_started` / `s2.run_updated` / `s2.run_settled` / `outbox.item_enqueued` / `outbox.batch_delivered`；② 统一快照字段 `snapshotCursor`（兼容保留 `cursor` / `streamCursor`）；③ 冻结结构化 `409`（`code: "already_settled" \| "wake_rejected" \| "idempotency_conflict" \| "stale_run_basis" \| "space_archived" \| "revision_conflict"`）与 `410`（`code: "compartment_shredded"`）错误 Schema；④ `ThreadStateLedger` 9 规则纯 TS 对账输入/输出契约 | `BE-W1`（`B-1`）× `FE-W1` |
| **第 1 步立即锁死** | **`C-2` 离页运行、续跑与 Outbox 契约（`M-02` / `m-03`）** | 提升冻结 `DetachedRunStatusView`、`S2ResumeRequestBody` / `S2ResumeResponse`（含 `approvalNoteApplied`）、`S2RunStopResponse`、`ConversationTurnsResponse` 与 `OutboxDeliveryCursor`（含 4 终态 `"delivered" \| "coalesced" \| "suppressed_no_new_finding" \| "immediate_approval"`） | `BE-W1`（`B-1`）× `FE-W1` / `FE-W2` |
| **第 1 步立即锁死** | **`C-3` / `C-4` 续锁 + 二维污点追踪字段（`B-02`）** | 保持 `WorkspaceGrant` / `note.updated` / `SurfaceSpecV1` 稳定；在 [v05-s2.ts#L420-L438](../../packages/contracts/src/v05-s2.ts#L420-L438) `S2ExecutionTraceSchema` 新增可选字段 `s2TaintState`（`{ confidentiality: "public" \| "space_private", integrity: "trusted" \| "external_untrusted", sources: string[] }`，兼容保留二态 `pcTaint`） | `BE-W1`（`B-3`）× `FE-W1` / `FE-W2` |
| **第 1 步立即锁死** | **`D3③` 后台认知推理纯接口（`B-04`）** | 参照 [v055-memory-wiki-ports.ts](../../packages/contracts/src/v055-memory-wiki-ports.ts) 在 `packages/contracts`（rank 2）定义纯 TS 接口 `BackgroundCognitionInferencePort` 与 `BackgroundCognitionBudgetPolicySchema`（零实现、零 Node 依赖） | `BE-W2`（`packages/ports` rank 7 + `apps/daemon` rank 8）× `FE-W3` |
| **第 1 步立即锁死** | **确定性契约夹具（Fixtures）** | 提供覆盖 9 规则竞态（过期快照、409 分流、410 墓碑、Outbox 合批与 `immediate_approval` 直通、两行回执、Default B 托付/撤权）的只读 JSON Fixtures，供无 daemon 单测与 Studio 示例直接消费 | `BE-W1` × `FE-W1` / `apps/ui-docs` |
| **仅作草案占位** | **`C-5` 中继会话控制 & `C1` 数据绑定草案（`M-06`）** | 仅预留类型名与草案 Schema：`RelaySessionControlSchema`、`E2eeMsgType` 增补草案（`STANDBY_MESSAGE \| STANDBY_STOP \| STANDBY_ACK`）与 `SurfaceDataBindingSchema`；不锁死内部细节，待 `BE-W3` / `G3–G4` 前按实机联调最终冻结 | `BE-W3` × `FE-W3`（`G3–G4` 前锁定） |

---

## 4. 后端需求与分波次实施计划（Backend Track · 零 Ring-0/1 改动）

> **四环合规与三项本地源码实证基线**：以下全部后端波次严格限定在 **Ring-1.5**（`packages/{contracts,secrets,memory,notes,cognition}`）与 **Ring-2**（`packages/{ports,sandbox}`、`apps/{daemon,cli}`、`evals/`），**冻结内核 `packages/kernel`（Ring-0）与 `packages/vm`（Ring-1）零改动**。实施前须锚定三项经本地工作树逐行核实的实证事实：
>
> 1. **实证事实一（B1 跨执行器已通有限历史，覆盖边界与残留缺口已精确锁定）**：`pi-adapter.ts` 沙箱与进程内双路径（[pi-adapter.ts#L209](../../packages/ports/src/executor/pi-adapter.ts#L209)、[#L378](../../packages/ports/src/executor/pi-adapter.ts#L378)）及 `codex-adapter.ts`（[codex-adapter.ts#L320](../../packages/ports/src/executor/codex-adapter.ts#L320)）均已调用 [formatExternalExecutorHistory](../../packages/ports/src/executor/s2-adapter-helpers.ts#L284)，B1 定向 **23 项通过**（[b1-executor-history.test.ts](../../tests/b1-executor-history.test.ts)）；而 [claude-cli-adapter.ts#L252](../../packages/ports/src/executor/claude-cli-adapter.ts#L252) 与 [acp-adapter.ts#L290](../../packages/ports/src/executor/acp-adapter.ts#L290) 尚未接入有限历史，故 **B1 首期明确覆盖 `S2 ↔ Pi ↔ Codex`**。**真正残留的缺口**是：① 原生会话持久化强绑定 `req.botCompartmentId`（[pi-adapter.ts#L156-L186](../../packages/ports/src/executor/pi-adapter.ts#L156-L186)、[#L353](../../packages/ports/src/executor/pi-adapter.ts#L353)、[codex-adapter.ts#L216-L235](../../packages/ports/src/executor/codex-adapter.ts#L216-L235)），导致主智能体 Brain 轮次无法落盘原生会话；② 缺少跨 `S2 ↔ Pi ↔ Codex` 共享的持久化领域中立 `active-work` 工作状态短块。
> 2. **实证事实二（Silan 已有更强的 E2EE 底座，中继仅借拓扑与 `replaced` 态）**：Silan 已在 [e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120) 落地 `X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305` 与 AAD 强绑定 `fencingToken/authorityEpoch/seqNo` 及 `E2eeReplayGuard`（但目前 `E2eeReplayGuard` 仅校验 `nonce`/`seqNo`，尚未在远端节点跨重启持久化 `fencingToken`/`authorityEpoch` 单调下界）。因此 B3 轻待命中继**只借 `alma-relay` 零落盘出站 WSS 拓扑与 PM-266 `replaced` 单活接管态，坚决守住自家加密与 DPoP/`CapToken` 授权**并补齐节点单调硬拦。
> 3. **实证事实三（S2 压缩水位实测高达 91.8% / 98.4% 且同步阻塞）**：[harness-policy.json#L22-L25](../../config/s2/harness-policy.json#L22-L25)（`reserveTokensRatio: 0.2`, `reserveTokensCap: 16384`）与 [s2-recovery.ts#L229-L249](../../packages/cognition/src/s2-recovery.ts#L229-L249) 导致 200k 窗口在 `91.8%`、1M 窗口在 `98.4%` 才在请求前同步 `await` 触发压缩。必须前移至 **60%–70% 软线并采用一次性滞回切换（压至 `<= 35%` 形成稳定新前缀）+ 置尾外置活跃约束短块**，同时打通 `doc_search(sources:["history"])` 检索通道，保住 Prompt Cache `>= 70%`。

### 4.1 `BE-W1` · A4/B1 收口 + 必要治理 + 长程防失忆与运行时补缺

- **目标**：把后端战役一（A4/A3）与 B1 跨执行器连续性补齐为可稳定供新前端消费的完整事实层，并一次性清零当前高危运行时治理缺口（全路径敏感保护、Ring-1.5 二维正交污点积格、KEK 24h 续租、跨区彻底遗忘、`bwrap` 孤儿核对），为 G1/G2 汇合做好零欠账准备。
- **关联功能编号**：`F-01.05`、`F-01.06`、`F-01.07`、`F-01.08`、`F-05.03`、`F-06.01`、`F-06.05`、`F-08.02`–`F-08.05`。
- **源码锚点（实读核验）**：
  - A4/A3 续跑、游标与离页：[turn-recovery.ts#L37-L65](../../apps/daemon/src/s2/turn-recovery.ts#L37-L65)、[resume-runner.ts#L353-L396](../../apps/daemon/src/s2/resume-runner.ts#L353-L396), [#L450](../../apps/daemon/src/s2/resume-runner.ts#L450), [#L534](../../apps/daemon/src/s2/resume-runner.ts#L534)、[run-status.ts#L214-L360](../../apps/daemon/src/s2/run-status.ts#L214-L360)、[s2-runs.ts#L148-L232](../../apps/daemon/src/routes/s2-runs.ts#L148-L232)、[stores/attempts.ts#L38-L39](../../apps/daemon/src/stores/attempts.ts#L38-L39)、[stores/daemon-store.ts#L446-L449](../../apps/daemon/src/stores/daemon-store.ts#L446-L449)、[detached-runs.ts#L22-L30](../../apps/daemon/src/runtime/detached-runs.ts#L22-L30)、[ws-hub.ts#L40-L43](../../apps/daemon/src/runtime/ws-hub.ts#L40-L43)、[a4-note-refs.test.ts](../../tests/a4-note-refs.test.ts)。
  - B1 跨执行器与委派：[pi-adapter.ts#L156-L209](../../packages/ports/src/executor/pi-adapter.ts#L156-L209), [#L353-L378](../../packages/ports/src/executor/pi-adapter.ts#L353-L378)、[codex-adapter.ts#L212-L235](../../packages/ports/src/executor/codex-adapter.ts#L212-L235), [#L320](../../packages/ports/src/executor/codex-adapter.ts#L320)、[claude-cli-adapter.ts#L252](../../packages/ports/src/executor/claude-cli-adapter.ts#L252)、[acp-adapter.ts#L290](../../packages/ports/src/executor/acp-adapter.ts#L290)、[s2-adapter-helpers.ts#L284](../../packages/ports/src/executor/s2-adapter-helpers.ts#L284)、[routes/conversations.ts#L205](../../apps/daemon/src/routes/conversations.ts#L205)、[collaboration-runner.ts](../../apps/daemon/src/runtime/collaboration-runner.ts)、[executor-turn-bridge.ts](../../apps/daemon/src/runtime/executor-turn-bridge.ts)、[s2-compaction.ts#L191-L244](../../packages/cognition/src/s2-compaction.ts#L191-L244)。
  - 必要治理：[routes/memory.ts#L112-L137](../../apps/daemon/src/routes/memory.ts#L112-L137)、[packages/vm/src/index.ts#L4-L8](../../packages/vm/src/index.ts#L4-L8)（冻结 0 改动）、[packages/kernel/src/effects.ts#L402-L407](../../packages/kernel/src/effects.ts#L402-L407)（冻结 0 改动）、[s2-middleware.ts#L179](../../packages/cognition/src/s2-middleware.ts#L179)、[s2-kernel.ts#L252](../../packages/cognition/src/s2-kernel.ts#L252)、[mcp/index.ts#L264](../../packages/ports/src/mcp/index.ts#L264)、[kek-manager.ts#L386-L422](../../packages/secrets/src/kek-manager.ts#L386-L422), [#L536-L548](../../packages/secrets/src/kek-manager.ts#L536-L548)、[types.ts#L302-L303](../../apps/daemon/src/types.ts#L302-L303)、[saga-backend.ts#L510-L522](../../apps/daemon/src/s2/saga-backend.ts#L510-L522)、[workspace-grants.ts#L130-L137](../../apps/daemon/src/services/workspace-grants.ts#L130-L137)、[routes/trust-cells.ts#L32-L61](../../apps/daemon/src/routes/trust-cells.ts#L32-L61)、[routes/core.ts#L221-L233](../../apps/daemon/src/routes/core.ts#L221-L233)、[routes/shared-spaces.ts#L426-L440](../../apps/daemon/src/routes/shared-spaces.ts#L426-L440)、[routes/security.ts#L435-L442](../../apps/daemon/src/routes/security.ts#L435-L442)、[compartment-shred.ts#L249-L315](../../apps/daemon/src/services/compartment-shred.ts#L249-L315)、[shred-purge.ts#L186-L195](../../apps/daemon/src/stores/shred-purge.ts#L186-L195)、[packages/sandbox/src/index.ts#L243-L248](../../packages/sandbox/src/index.ts#L243-L248)。
- **改动范围**：
  1. **`B-1` · A4 后端、游标防回退与 A3 Outbox 投递契约**：
     - 将已落地的 `touchedNotes` 原件回执（默认同步路径 4/4）扩展到 A3 离页续跑路径；
     - 改造 [resume-runner.ts#L450](../../apps/daemon/src/s2/resume-runner.ts#L450)：将恢复快照清理延迟至续跑进入终态或新暂停点后再执行（防续跑前崩溃/`StaleResumeBasis` 校验失败丢失现场），并在批准分支（对照 [resume-runner.ts#L534](../../apps/daemon/src/s2/resume-runner.ts#L534)）同步透传 `approvalNote`（回执诚实返回 `approvalNoteApplied`）、续跑前注入紧凑“暂停期间人工手改增量提示”（保持静态前缀稳定）、续跑完成后接入 `schedulePostTurnMemoryDistill`；
     - 在 `detached_runs` + `WsHub` 上补齐 **Outbox 投递水位线**（新表 DDL 严格参照 [stores/attempts.ts#L38-L39](../../apps/daemon/src/stores/attempts.ts#L38-L39) 门控于 `enableDetachedRuns === true`，严守生产零存量库迁移）：精确投递一次、回合边界 60s 合批限流、协议级无新结论静默收尾、**需人类立即确认的暂停事件直通豁免 60s 合批窗口（`disposition: "immediate_approval"`）**，并固化 `OutboxDeliveryCursor` 四终态枚举（`"delivered" | "coalesced" | "suppressed_no_new_finding" | "immediate_approval"`）；
     - 修复 [daemon-store.ts#L446-L449](../../apps/daemon/src/stores/daemon-store.ts#L446-L449) `getLatestCursor()` 改用 `MAX(sqlite_sequence.seq, MAX(cursor))` 防遗忘删行后游标回退，并在全部权威快照响应统一透出 `snapshotCursor`（兼容保留 `cursor`/`streamCursor`）；统一所有 shred 路由（[routes/core.ts#L221-L233](../../apps/daemon/src/routes/core.ts#L221-L233)、[routes/shared-spaces.ts#L426-L440](../../apps/daemon/src/routes/shared-spaces.ts#L426-L440)、[routes/security.ts#L435-L442](../../apps/daemon/src/routes/security.ts#L435-L442)）在 `shredCompartment` **之后**发出 `compartment.shredded`（`spaceId: null`，payload 携带 `compartmentId` / `shreddedSpaceId`），杜绝墓碑被 [shred-purge.ts#L193](../../apps/daemon/src/stores/shred-purge.ts#L193) 自删。
  2. **`B-2` · B1 跨执行器闭环（首期 `S2 ↔ Pi ↔ Codex`）与委派硬边界**：
     - 明示 `B1` 首期有限历史与接续覆盖 **`S2 ↔ Pi ↔ Codex`**（[claude-cli-adapter.ts#L252](../../packages/ports/src/executor/claude-cli-adapter.ts#L252) 与 [acp-adapter.ts#L290](../../packages/ports/src/executor/acp-adapter.ts#L290) 尚未接入有限历史，不混报覆盖）；
     - 解耦 `pi-adapter.ts` / `codex-adapter.ts` 对 `botCompartmentId` 的强绑定，新建按 **`(spaceId, conversationId, harness, actorScope)`** 索引的 Brain 原生会话槽位存储，并接入 [routes/conversations.ts#L205](../../apps/daemon/src/routes/conversations.ts#L205) 对话删除清理（与 `purgeConversationS2Artifacts` 同链路）及同舱室 0 字节彻底遗忘；
     - 下沉跨 `S2 ↔ Pi ↔ Codex` 共享的持久化 **`active-work` 工作状态短块**，采用严格**领域中立字段命名**（`currentGoal` / `touchedTargets` / `activeConstraints` / `openQuestions`，杜绝开发者专属字段名，承载当前目标、已读/已改对象与 `revision`、生效约束/本期例外与悬而未决项，由代码确定性注入而非仅留于消息数组）；
     - 在 [collaboration-runner.ts](../../apps/daemon/src/runtime/collaboration-runner.ts) 与委派桥接层（[executor-turn-bridge.ts](../../apps/daemon/src/runtime/executor-turn-bridge.ts)）以代码硬锁委派三件套：**委派深度上限 `1`**、**末尾原样附带用户原话 `user_words`**、**`> 4,000` tokens 回报自动首尾各 `800` tokens 截断 + 原文轨迹指针**，并挂载可选「强脑统筹 + 快手执行（90/10）」`@Bot` 后台配模预设（单任务 $K=1$ 保持直连）；
     - 统一以 Daemon `runId / sessionId` 状态机追踪外部执行器生命周期，绝不解析子进程 `ps/argv` 猜测会话态（防 PM-363）。
  3. **`B-3` · 必要治理全路径闭环（Ring-0 / Ring-1 零改动）**：
     - 抽离公共 `inspectSensitiveWritePayload`（统一封装 `OutboundLeakFirewall` + 窄 `sk-` 密钥前缀启发检查），由 `memory POST/PATCH`（`memory-secret-governance.test.ts`）统一扩展覆盖 `memory` / `notes` / `clipper` / `executor-output` / `export` 全写入与导出边界；同步收口受控网关兼容且不降级隔离边界；
     - **Ring-1.5 二维正交污点积格（保留冻结 Ring-1 0 行改动）**：原样保留冻结 Ring-1 [packages/vm/src/index.ts#L4-L8](../../packages/vm/src/index.ts#L4-L8) 的二态 `TaintLevel = "L_public" | "L_secret"`；在 Ring-1.5 `packages/cognition` 新建 `s2-taint-lattice.ts` 并接入 [s2-middleware.ts#L179](../../packages/cognition/src/s2-middleware.ts#L179) / [s2-kernel.ts#L252](../../packages/cognition/src/s2-kernel.ts#L252) 维护**二维正交污点积格** `{ confidentiality: "public" | "space_private", integrity: "trusted" | "external_untrusted", sources: string[] }`（天然表达同回合“空间私有 + 外部不可信”叠加高危态）；向 Ring-1 `vm` 折叠为二态（凡 `confidentiality === "space_private"` 或 `integrity === "external_untrusted"` 均折叠为 `"L_secret"`）；在 `S2ExecutionTraceSchema` 写入可选 `s2TaintState`（兼容保留 `pcTaint`），并向冻结 Ring-0 `prepareExternalEffect`（[packages/kernel/src/effects.ts#L402-L407](../../packages/kernel/src/effects.ts#L402-L407)）透传 `taintLabels`，自动升级 `effectiveClass = "irreversible"`、强制 `Export` 权与轻量确认并写入 `egress_log`；
     - **校准并发目录撤权过滤**：[types.ts#L302-L303](../../apps/daemon/src/types.ts#L302-L303)、[saga-backend.ts#L510-L522](../../apps/daemon/src/s2/saga-backend.ts#L510-L522) 与 [workspace-grants.ts#L130-L137](../../apps/daemon/src/services/workspace-grants.ts#L130-L137) 已实现 `activeGrantIds` / `activeMountRoots?: Set<string>` 追踪，`B-3` 补齐 [routes/trust-cells.ts#L32-L61](../../apps/daemon/src/routes/trust-cells.ts#L32-L61) 按 `cell.targetScope` 精准过滤并发运行（对未上报目录的在跑任务严格 fail-closed 中止）；
     - **校准 KEK 24h 受控续租（零改 Ring-0）**：在 [kek-manager.ts#L386-L422](../../packages/secrets/src/kek-manager.ts#L386-L422)（`unlockIntoKernel`）+ `apps/daemon` 注入可控时钟，先复现 24h `LeaseExpired`，再落地绑定钥匙串/活跃会话的受控续租路径；锁屏或闲置超时分支显式调用 `kernel.zeroAllKeks()`（经 [kek-manager.ts#L536-L548](../../packages/secrets/src/kek-manager.ts#L536-L548) `lock()`）保证 RAM 中 KEK 0 字节物理清零；
     - 建立统一 `ShredParticipant` 注册表，补清遗忘源 Space 时存活空间内的跨区派生对话正文/FTS、他区 S2 轨迹/快照、经 `derived_from` 派生的记忆/向量与挂载画布拷贝文本；
     - 落地极简 **回归事故索引门禁**：事故索引落盘 `docs/architecture/REGRESSION_INDEX.md` + 机械自检测试 `tests/regression-index.test.ts`（每条高危回归绑定命名回归测试 + 1 行根因索引）。
- **明确不做的事**：不修改生产默认开关（维持 `authorizationMode="legacy_trust_cell"`、`enableDetachedRuns=false`、零存量库迁移）；不修改 Ring-0（`packages/kernel`）与 Ring-1（`packages/vm`）源码；不改造 `ExecutorPort` 为 Pi Durable/Pi Env；不在 `BE-W1` 强接 Claude CLI / ACP 有限历史；不在此波次调整 S2 压缩策略或 Playbook 演化（留 `BE-W2`）。
- **验证方法与失败用例（对抗测试严禁 mock `OutboundLeakFirewall` 与 `bwrap`）**：
  - 确定性集成：`a1-note-events`、`a2-turn-recovery`、`a3-*`、`a4-note-refs`、`b1-executor-history`、`memory-secret-governance`、`physical-edges` 全绿；
  - 新增失败/对抗用例：① `S2 → Pi → Codex → Pi` 与 `Codex → Codex` 跨切换后硬标识符零丢失 + 对话删除与源 Space 彻底遗忘后 Brain 原生会话与 `active-work` 0 字节残留；② 嵌套委派（深度 2）被代码硬拒、`>4k` 回报准确首尾各 800 tokens 截断；③ 3 路并发离页任务完成 + 人类确认暂停 `immediate_approval` 0 延迟直通 + 双 OS 进程 `SIGKILL`（含 `files_patch_batch` 写盘中段与真实 `bwrap` 运行中段孤儿进程表核对）仅合批投递 1 次、中断仅报 1 次且零自动重跑；④ 恢复快照延迟清理（中断/旧 basis 不丢快照）+ 批准分支 `approvalNote` 实测透传；⑤ 同回合读入“空间私有笔记 + 外部不可信网页/MCP”后触发外发，经二维污点积格折叠 `L_secret` 并透传 `taintLabels` 至冻结 Ring-0 `prepareExternalEffect` 升级 `irreversible` 拦截确认；⑥ 真实 `OutboundLeakFirewall` 覆盖 `memory/notes/clipper/executor-output/export` 5 路径敏感拦截（零 mock）；⑦ 可控时钟跨越 24h 验证 KEK 受控续租与锁屏/闲置调 `kernel.zeroAllKeks()` 0 字节清零；⑧ 跨 Space 派生后彻底遗忘源 Space，验证 `getLatestCursor()` 不回退、`compartment.shredded` 墓碑不被自删且重启后 0 字节残余。
- **回退方式**：所有新开关（`enableDetachedRuns`、`explicit_default_b`、Brain 原生会话落盘、90/10 预设）均受独立配置旗标门控，关闭即无缝退回现有 `fd0f6d0` 兼容路径；`ShredParticipant` 与二维污点积格均为可独立开关/回退的 Ring-1.5/2 模块，零不可逆表结构破坏。

#### `BE-W1` 三路并行（`B-1` / `B-2` / `B-3`）独占文件切分与热文件主控薄接线矩阵

为避免并行合并冲突与文件体积失控（严守 [tests/boundary.test.ts](../../tests/boundary.test.ts) `BOUNDARY-1 < 1,000 LOC`），`BE-W1` 采用「**三路各自新建高内聚独占模块 + 14 个共享热文件统一由后端主控收口薄接线**」模式：

| 责任归属 | 独占新建 / 独占修改模块（零交叉改写） | 职责范围与 `BOUNDARY-1` 纪律 |
| :--- | :--- | :--- |
| **通道 `B-1`（A4/A3 Outbox + 续跑）** | `apps/daemon/src/stores/outbox-delivery.ts`（新建，DDL 门控于 `enableDetachedRuns === true`）、`apps/daemon/src/s2/resume-delta-context.ts`（新建，延迟快照清理与手改增量提示）、`tests/a3-outbox-delivery.test.ts`、`tests/a4-detached-resume.test.ts` | 独占 Outbox 60s 合批/`immediate_approval` 直通/`OutboxDeliveryCursor`、续跑批准附言与延迟快照消费辅助；单文件严格 `< 600 LOC` |
| **通道 `B-2`（B1 会话槽位 + `active-work` + 委派硬锁）** | `apps/daemon/src/stores/brain-executor-sessions.ts`（新建，按 `(spaceId, conversationId, harness, actorScope)` 索引）、`apps/daemon/src/s2/active-work-store.ts`（新建，领域中立 `active-work` 块）、`apps/daemon/src/runtime/delegation-guard.ts`（新建，深度 1 / 原话附尾 / >4k 首尾各 800 tokens 截断 / 90-10 预设）、`packages/ports/src/executor/pi-adapter.ts`（会话槽位入参解耦）、`packages/ports/src/executor/codex-adapter.ts`（会话槽位入参解耦）、`tests/b1-brain-sessions-active-work.test.ts`、`tests/b1-delegation-guards.test.ts` | 独占 `S2 ↔ Pi ↔ Codex` 会话槽位、领域中立 `active-work` 与委派硬锁三件套；单文件严格 `< 600 LOC` |
| **通道 `B-3`（必要治理全路径闭环）** | `packages/cognition/src/s2-taint-lattice.ts`（新建，二维正交污点积格 + 折叠映射）、`packages/cognition/src/s2-middleware.ts` & `packages/cognition/src/s2-kernel.ts`（接二维污点，0 改 `packages/vm`）、`apps/daemon/src/security/sensitive-write-guard.ts`（新建，公共 `inspectSensitiveWritePayload`）、`apps/daemon/src/services/shred-participants.ts`（新建，`ShredParticipant` 注册表）、`packages/secrets/src/kek-manager.ts`（可控时钟续租与锁屏 `zeroAllKeks()`）、`apps/daemon/src/routes/trust-cells.ts`（按 `activeMountRoots`/`targetScope` 过滤）、`docs/architecture/REGRESSION_INDEX.md` + `tests/regression-index.test.ts`、`tests/b3-taint-kek-shred-governance.test.ts` | 独占二维污点积格、全路径敏感拦截、`trust-cells` 过滤、KEK 24h 续租、跨区彻底遗忘注册表与事故索引门禁；单文件严格 `< 600 LOC` |
| **后端主控（14 个共享热文件收口薄接线）** | `apps/daemon/src/routes/memory.ts`、`apps/daemon/src/stores/attempts.ts`、`apps/daemon/src/s2/resume-runner.ts`、`apps/daemon/src/stores/daemon-store.ts`、`apps/daemon/src/routes/s2.ts`、`apps/daemon/src/s2/saga-backend.ts`、`apps/daemon/src/routes/runtime.ts`、`apps/daemon/src/runtime/executor-failover-runner.ts`、`apps/daemon/src/runtime/executor-turn-bridge.ts`、`apps/daemon/src/s2/turn-persistence.ts`、`apps/daemon/src/types.ts`、`apps/daemon/src/bootstrap-stores.ts`、`apps/daemon/src/index.ts`、`apps/daemon/src/routes/index.ts`（另统筹 `routes/core.ts` / `routes/shared-spaces.ts` / `routes/security.ts` / `routes/conversations.ts` / `runtime/collaboration-runner.ts` 的 5 处薄接线） | **三路并行分支禁止直接并发改写上述 14 个共享热文件**；待 `B-1`/`B-2`/`B-3` 独立模块单测全绿后，由主控按纯薄调用一次性装配并核验所有文件 `< 1,000 LOC`（超线前必须领域拆分，禁写 `-ext` 凑行数） |

### 4.2 `BE-W2` · B2 长期判断 + Memory 2.0 + CLS-RSI 防退化门禁 + 中文聚类防塌缩

- **目标**：攻克战役二核心 **B2 长期判断**（换对话、换措辞、换模型稳定找回依据、本期例外、下期恢复与草稿真实状态），用 **一次性滞回软线压缩 + 双速防过拟合 + 配对负翻转率（NFR）门禁 + 中文聚类防塌缩** 让 Memory 2.0 与 Playbook V2 在长期使用 1–3 年后“越用越准而不改坏旧事”。
- **关联功能编号**：`F-02.01`–`F-02.09`、`F-05.03`、`F-05.07`、`F-07.02`、`F-01.09`。
- **源码锚点（实读核验）**：
  - 压缩与上下文：[harness-policy.json#L22-L35](../../config/s2/harness-policy.json#L22-L35)、[s2-recovery.ts#L229-L249](../../packages/cognition/src/s2-recovery.ts#L229-L249)、[s2-compaction.ts#L191-L314](../../packages/cognition/src/s2-compaction.ts#L191-L314)、[v05-s2.ts#L146-L165](../../packages/contracts/src/v05-s2.ts#L146-L165)、[situation.ts#L400-L412](../../packages/cognition/src/situation.ts#L400-L412)、[routes/runtime.ts#L300-L356](../../apps/daemon/src/routes/runtime.ts#L300-L356)。
  - 记忆、偏好与 Wiki：[v055-memory-wiki-ports.ts](../../packages/contracts/src/v055-memory-wiki-ports.ts)、[services/memory-wiki.ts#L470](../../apps/daemon/src/services/memory-wiki.ts#L470), [#L554](../../apps/daemon/src/services/memory-wiki.ts#L554)、[preference-samples.ts#L194-L285](../../packages/cognition/src/preference-samples.ts#L194-L285)、[embeddings.ts#L21-L78](../../packages/memory/src/embeddings.ts#L21-L78)、[consolidation.ts#L262](../../packages/memory/src/consolidation.ts#L262)、[personal-wiki-compiler.ts#L18](../../packages/cognition/src/personal-wiki-compiler.ts#L18), [#L321-L445](../../packages/cognition/src/personal-wiki-compiler.ts#L321-L445)、[margin-notes.ts#L13](../../packages/cognition/src/margin-notes.ts#L13)、[memory-consolidation.ts#L96-L99](../../apps/daemon/src/routes/memory-consolidation.ts#L96-L99)、[synthesis.ts#L81-L132](../../packages/cognition/src/synthesis.ts#L81-L132)。
  - 后台推理路由与受控 Harness：[model-port.ts#L64](../../packages/ports/src/model/model-port.ts#L64), [#L567](../../packages/ports/src/model/model-port.ts#L567)、[executor/types.ts#L91](../../packages/ports/src/executor/types.ts#L91), [#L230](../../packages/ports/src/executor/types.ts#L230)、[executor-isolation-launcher.ts#L45-L73](../../apps/daemon/src/runtime/executor-isolation-launcher.ts#L45-L73)、[bwrap-args.ts#L236-L278](../../packages/sandbox/src/bwrap-args.ts#L236-L278), [#L301-L315](../../packages/sandbox/src/bwrap-args.ts#L301-L315), [#L334-L401](../../packages/sandbox/src/bwrap-args.ts#L334-L401)、[leak-firewall.ts#L97](../../packages/secrets/src/leak-firewall.ts#L97)、[pi-adapter.ts#L205](../../packages/ports/src/executor/pi-adapter.ts#L205)、[codex-adapter.ts#L212](../../packages/ports/src/executor/codex-adapter.ts#L212), [#L310](../../packages/ports/src/executor/codex-adapter.ts#L310)、[claude-cli-adapter.ts#L68](../../packages/ports/src/executor/claude-cli-adapter.ts#L68), [#L108](../../packages/ports/src/executor/claude-cli-adapter.ts#L108)、[acp-adapter.ts#L91](../../packages/ports/src/executor/acp-adapter.ts#L91), [#L129](../../packages/ports/src/executor/acp-adapter.ts#L129)、[acp-permission-guard.ts#L174](../../packages/ports/src/executor/acp-permission-guard.ts#L174)。
  - Playbook 演化、影子重放与盲审：[playbook-v2-reflector.ts#L42](../../packages/cognition/src/playbook-v2-reflector.ts#L42)、[playbook-v2-store.ts#L268-L273](../../packages/cognition/src/playbook-v2-store.ts#L268-L273)、[packages/vm/src/index.ts#L175-L221](../../packages/vm/src/index.ts#L175-L221)（冻结 0 改动）、[asset-loader.ts#L105-L112](../../apps/daemon/src/s2/asset-loader.ts#L105-L112), [#L484](../../apps/daemon/src/s2/asset-loader.ts#L484)、[isolated-runner.ts#L369](../../apps/daemon/src/runtime/isolated-runner.ts#L369)。
- **改动范围**：
  1. **S2 一次性滞回软线压缩 + 置尾外置活跃约束短块**：将 `s2-recovery.ts:229-249` 从固定 `reserveTokensCap` 同步硬切升级为**一次性滞回切换（hysteresis compaction）**——窗口占用越过 `softCompactionRatio: 0.60–0.70` 时一次性压缩至 **`<= 35%`** 形成长期稳定的新静态前缀（避免每轮渐进改前缀击穿缓存），且动态 `active-work` 与外置活跃约束/例外短块（`<= 500` tokens，独立于消息摘要绝不被冲掉）固定置尾，稳定守住 Prompt Cache 命中率 `>= 70%`；同步开放 `doc_search` 历史检索引导（解决 `v05-s2.ts:152` 默认不含 `history`），并在普通对话装配（`routes/runtime.ts:300`）接入 `activeBlockers`（`situation.ts:407`，补齐 `F-02.01`）。
  2. **B2 跨措辞/换模型记忆与双速防过拟合**：
     - 消除 `services/memory-wiki.ts:470` 对字面触发词（“常用”）的过度敏感：补齐 `assistantReply` 与用户撤回/手改覆盖反馈接入、结构化语义提炼（带 `valid_until` / 作用域区分“本期例外”与“长期偏好”）与混合召回（CJK Trigram FTS5 + 512d `Int8` 向量 + RRF），配合内置模型目录表自动识别绑定中转站的可用 Embedding 模型（未配时诚实标示 `retrievalMode: "lexical_only"`）；
     - 调整 `preference-samples.ts:277-285`：单次对比选样不再直接写 `L0 + pinned`，改为先落局部/按需作用域试跑态（带适用条件与排除边界），经跨轮复现或用户显式确认“以后都如此”后再晋升 `L0`/`LivingSynthesis`；
     - 坚持纯 SQLite BLOB `Int8` 向量路线（零原生 `sqlite-vec` 依赖），在 `packages/memory` 与 `personal-wiki-compiler.ts` 的语义聚类中强制加入 **中文防塌缩三道护栏**：① 按模型分位校准或中心化相似度（禁写死 `0.75` 绝对余弦阈值）；② 最大簇规模硬上限 + 强制分裂守卫；③ CJK Trigram FTS5 与显式反链/实体共现双验；
     - **重构后台空闲调度、用户自主预算与受控 Harness 路由（Lev 2026-12-25 D3③ 修订 · 四环合规与六条硬护栏）**：
       - **告别静态比例硬卡，改为「用户自主设定 + 超阈轻询问」**：重构 `memory-consolidation.ts:96-99`、`personal-wiki-compiler.ts:18` 与 `margin-notes.ts:13` 的静态比例限制，为后台空闲整理（`F-02.07`）、情景提炼、草稿关闭/目录变动自动边注（`F-02.08`）、个人 Wiki 增量编译与低效用规则主动降权归档建立统一的用户预算策略——首次启用或触达用户自定义提醒阈值时轻量询问用户，支持自主选择 **① 自定义每日/每月上限、② 每次按需手动运行、③ 使用包月订阅外部 Harness 或本机模型时不受按量 API 比例限制、④ 一键开关与随时暂停**，既尊重用户主权又绝不静默扣费；同时限制 Wiki 页面角色边界（防多页重叠膨胀）。
       - **严格四环落层（消除 Ring-1.5 反向依赖 Ring-2）**：参照 [v055-memory-wiki-ports.ts](../../packages/contracts/src/v055-memory-wiki-ports.ts)，将纯 TS 接口 `BackgroundCognitionInferencePort` 与 `BackgroundCognitionBudgetPolicySchema` 放 **`packages/contracts`（rank 2）**，直连轻量/本机 `ModelPort` 与受控 `ExecutorPort`（`Codex` / `Claude CLI` / `Pi` / `ACP`）适配器实现放 **`packages/ports`（rank 7）**，预算调度与依赖装配放 **`apps/daemon`（rank 8）**（`packages/cognition` 仅依赖 rank 2 契约接口）。
       - **外部 Harness 后台执行六条硬锁代码护栏**：
         1. **强制 OS 硬隔离无退路**：强制传入 `isolationLauncher`（[executor-isolation-launcher.ts#L45-L73](../../apps/daemon/src/runtime/executor-isolation-launcher.ts#L45-L73)）+ `requireHardIsolation: true`；宿主机缺失 `bwrap` 直接 fail-closed 抛 `HardSandboxUnavailable`，**严禁静默退回进程内或裸宿主子进程**；
         2. **强制空挂载、空工具集与最小出站白名单**：硬锁 `mountedFolders: []`、`worktreeDir: undefined`、`mcpBridge: undefined`、`allowedTools: []`、`isolatedExecution: false`、`capCeiling: { allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, allowedRights: ["ReadPlain"] }` + 仅放行目标模型 API 源的 `allowedEgressOrigins`（确保 Codex 关闭 `webSearchEnabled`（[codex-adapter.ts#L310](../../packages/ports/src/executor/codex-adapter.ts#L310)）、ACP 仅允许 `think`（[acp-permission-guard.ts#L174](../../packages/ports/src/executor/acp-permission-guard.ts#L174)）），进程工作目录为 **零宿主挂载 + `0700` 空临时 `scratchCwd`（退出即销毁）**（[bwrap-args.ts#L334-L401](../../packages/sandbox/src/bwrap-args.ts#L334-L401)）；
         3. **入模前主动防火墙与二维污点过滤**：喂入文本入模前显式执行 `OutboundLeakFirewall.inspect()`（[leak-firewall.ts#L97](../../packages/secrets/src/leak-firewall.ts#L97)，命中 `block` 即停）+ 同 Space 舱室隔离与二维正交污点过滤（严禁喂入跨 Space 私有文本、越权共享内容或 `integrity === "external_untrusted"` 外部不可信内容）；
         4. **四适配器输出全量双层脱敏**：Codex / Claude CLI / Pi / ACP 四个执行器适配器的流式输出、思考流与终态响应全量执行双层脱敏（`req.outboundRedactor` + `activeRedactor`）；
         5. **包月订阅认证硬边界**：仅允许经 `0700` 托管隔离副本 `authProfileDir`（过 [bwrap-args.ts#L236-L278](../../packages/sandbox/src/bwrap-args.ts#L236-L278) `assertAuthProfileDirIntegrity` 校验后 `--ro-bind`）注入，**严禁挂载宿主 `~/.claude` / `~/.codex`（[bwrap-args.ts#L301-L315](../../packages/sandbox/src/bwrap-args.ts#L301-L315)）**；未配置托管隔离副本时诚实退回 API Key 或本机模型；
         6. **确定性校验落盘、前台让路与彻底遗忘**：外部 Harness 仅输出结构化 JSON/Markdown 候选，一律交由 Silan 本机 `NoteStore`/`MemoryStore` 确定性校验落盘（含 `HumanBlockProtectedError` 人工块保护），响应 `AbortSignal` 前台活跃让路与一键撤销，并全量登记 `source_compartment_ids` 纳入 Ring-0 联动 0 字节彻底遗忘。
  3. **CLS-RSI 防退化门禁与分级复核（Ring-1 `packages/vm` 零改动）**：
     - 在 `evals/v0.2-brain-blind-eval`、`evals/v0.5-s2-benchmark`、`evals/v0.5.5-history-ablation` 中强制并列输出 **配对正/负翻转（Fixes / Breaks / NFR）** 与按用户画像/“长期偏好 vs 单期例外”的分片指标；
     - 落地 **MVP-1（Playbook V2 双阶段影子回归门禁 · 0 行改动 `packages/vm`）**：在 `proposePlaybookEvolutionFromTelemetry` 产出候选补丁后、呈交人类 CAS 审批前分两阶段执行——① 在 Ring-1.5 `packages/cognition` 内完成**纯内存、零写盘、零网络**的确定性配对重放与 NFR 计分；② 仅在单次候选补丁评估结束后，经专用 `externalEgress: false` 本地影子端口调用一次冻结 Ring-1 `runShadowTap`（[packages/vm/src/index.ts#L175-L221](../../packages/vm/src/index.ts#L175-L221)，锚定该 Space 已有 Ring-0 根记录以借 `reuseDekFromRecordId` 继承同舱室 0 字节彻底遗忘，且单次调用规避 `#L204` 同毫秒 `Date.now()` `shadowRecordId` 主键冲突）记录单条门禁审计摘要，生成一行人类可读证据（修复数 / 0 退化或阻断原因）；
     - 为 `playbook-v2-store.ts:268` 增加显式激活版本指针与一键回退，为 `asset-loader.ts:484` `writeAndReloadPolicy` 增加版本快照栈与一键回滚；
     - 为高代价交付建立 **按错单成本分级触发** 的两级验货策略（先零成本确定性检查，仅对不可逆外发/批量改稿/重要决策稿按需触发既有 `sealed_runs` / `isolated_rubric_review`，禁止每单必挑错）。
- **明确不做的事**：绝不修改冻结 Ring-0/1（含 `packages/vm`）；绝不自动改写工具或中间件源码；绝不无人类确认自动修改全局常驻系统提示词或 `harness-policy.json`；绝不在日间在线运行多探针重跑；绝不引入 `sqlite-vec` 为阶段 1 默认必选原生包；绝不把未通过二维污点检查的外部不可信文本送入行为规则蒸馏；**绝不向后台外部 Harness 授予直接写库、跨 Space 读取、宿主 `~/.claude`/`~/.codex` 挂载或隐式外发权限，亦不在未确认启用或超过用户自定阈值时静默扣费**。
- **验证方法与失败用例（对抗测试严禁 mock `OutboundLeakFirewall` 与 `bwrap`）**：
  - 扩展 [decision-continuity.test.ts](../../tests/decision-continuity.test.ts) 与真模型盲测：去掉脚本代查、将“通常用”改为“一般用”并跨句/换模型后，首轮 + 自主查证找回 5/5 关键依据且准确区分“本期例外”与“下期恢复”，并查真实系统记录确认草稿未发出；
  - 滞回软线压缩长对话压测：越过 `60%–70%` 一次性压至 `<= 35%`、跨 3 次压缩后置尾“本期例外 / 翻案前提”保留率 `100%`、单轮平均上下文与成本下降、零压缩活锁、Prompt Cache 命中率稳定维持 `>= 70%`；
  - 中文塌缩对抗夹具：注入模拟 `multilingual-e5-small` 全对余弦相似度 `0.78–0.92` 的无关中文记忆，验证聚类绝不塌缩为单一巨簇；
  - 后台受控 Harness 六条护栏与预算对抗用例：① 缺失 `bwrap` 时 `requireHardIsolation: true` 直接抛 `HardSandboxUnavailable`（禁退回裸进程）；② 外部 Harness 运行于 **零宿主挂载 + `0700` 空临时 `scratchCwd`（退出即销毁）** 与空工具集，尝试写宿主工作目录/SQLite、跨 Space 读文件、触发 Codex 联网搜索或非 `think` ACP 动作 100% 被阻断，仅结构化候选经本机 `NoteStore`/`MemoryStore` 校验落盘且零触碰 `author: 'user'` 块；③ 含凭据或 `external_untrusted` 样本入模前被真实 `OutboundLeakFirewall.inspect()` / 二维污点过滤拦截，四适配器输出经 `req.outboundRedactor` + `activeRedactor` 双层脱敏；④ 尝试挂载宿主 `~/.claude`/`~/.codex` 被 `bwrap-args` 拒绝，未配托管 `0700` `authProfileDir` 时诚实退回 API Key 或本机模型；⑤ 首次未启用或触达用户自定费用提醒阈值时暂停并轻询问，零静默扣费，订阅/本机模式不受旧静态比例硬截断；⑥ 前台活跃触发 `AbortSignal` 立即让路零半写态；
  - CLS-RSI MVP-1 验收：3 类注入过拟合 Playbook 补丁拦截率 `100%`（`NFR = 0`）、合法有效补丁放行率 `>= 80%`、**零业务写盘（笔记/文件/记忆/外部工具 0 变更）、零网络外发、影子审计记录纳入同舱室 0 字节彻底遗忘**、一键回退旧版本后不破坏历史与手改；
  - 离线彻底遗忘验证：从被遗忘 Space 派生的向量、编译块、偏好、Playbook 影子审计记录与贡献项 0 字节残余。
- **回退方式**：`softCompactionRatio` 与空闲调度器均配置化可一键恢复；后台推理适配器可随时一键退回确定性 0-LLM 规则（纯 FTS5 / 启发式整理）或本机/直连轻量 `ModelPort`（零存储层耦合）；Playbook 激活指针回退至上一版本、`asset-loader` 策略回滚至前快照；`preference-samples` 试跑层可由策略项切回直接写入且不破旧表；`VectorIndexPort` 随时可无损退回 `lexical_only`。

### 4.3 `BE-W3` · B3 轻待命中继与远端真机节点 + C1 个人软件后端与连接器补齐

- **目标**：打通战役二多端目标 **B3**（合盖轻待命中继 + 第二台实机真实产物与撤权）与战役三 **C1 个人软件后端闭环**（离线可算、演化不毁手改、限范围共享边界与外发/付款硬闸门），为 `FE-W3` 与 `v0.6` 14 天日用提供完整后端。
- **关联功能编号**：`F-04.06`、`F-06.06`、`F-01.06`、`F-01.08`、`F-03.01`、`F-03.06`、`F-07.02`、`F-07.03`、`F-09.03`。
- **源码锚点（实读核验）**：
  - 中继与节点：[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)、[standby-relay.ts#L73-L100](../../packages/ports/src/relay/standby-relay.ts#L73-L100), [#L312-L315](../../packages/ports/src/relay/standby-relay.ts#L312-L315)、[node-worker.ts#L57-L98](../../packages/ports/src/nodes/node-worker.ts#L57-L98), [#L190-L249](../../packages/ports/src/nodes/node-worker.ts#L190-L249)、[commands-nodes.ts#L118](../../apps/cli/src/commands-nodes.ts#L118), [#L285](../../apps/cli/src/commands-nodes.ts#L285)、[pairing.ts#L42](../../packages/ports/src/ime/pairing.ts#L42)、[v04-waveD2-nodes-relay.test.ts](../../tests/v04-waveD2-nodes-relay.test.ts)。
  - 个人软件与连接器：[v055-surface.ts](../../packages/contracts/src/v055-surface.ts)、[v055-surface-formula.ts#L10-L27](../../packages/contracts/src/v055-surface-formula.ts#L10-L27)、[routes/canvases.ts#L285-L549](../../apps/daemon/src/routes/canvases.ts#L285-L549)、[routes/today.ts#L152-L291](../../apps/daemon/src/routes/today.ts#L152-L291)、[quote-tool-journey.test.ts](../../tests/quote-tool-journey.test.ts)、[packages/ports/src/model/multimodal.ts](../../packages/ports/src/model/multimodal.ts)、[routes/connectors.ts](../../apps/daemon/src/routes/connectors.ts)。
- **改动范围**：
  1. **B3 轻待命中继（拓扑借壳、加密守己 · 严格单活 + 持久化单调硬拦）**：
     - 升级 `standby-relay.ts` 支持零落盘出站 WSS NAT 穿透（中继仅存令牌 SHA-256 哈希与内存会话表）、电脑合盖期离线盲密文信箱（收消息、挂提醒、接暂停令，主机上线按游标自动接手），将 [standby-relay.ts#L84](../../packages/ports/src/relay/standby-relay.ts#L84) / [#L312-L315](../../packages/ports/src/relay/standby-relay.ts#L312-L315) 的 `primary_host` 槽位改造为**严格单活**（同配对主体新主机接管时向旧连接下发显式 `replaced` 控制帧后立即关闭旧 WS 连接，并递增 `fencingToken`，旧主机收到 `replaced` 立即停止自动重连）；
     - 正式定稿 G1 预留的 `packages/contracts` 草案占位：`RelaySessionControlSchema` 与 `E2eeMsgType` 扩展（`STANDBY_MESSAGE | STANDBY_STOP | STANDBY_ACK`），全链路绑定 Silan `E2eeEnvelopeV1`（`X25519 + Ed25519 + XChaCha20-Poly1305`）与 DPoP/`CapToken`；
     - 为 [node-worker.ts#L190-L249](../../packages/ports/src/nodes/node-worker.ts#L190-L249) 增加按 `primaryPubId` 持久化的 **`minAcceptedFencingToken` 与 `minAuthorityEpoch` 单调硬拦**（显式补齐 [e2ee-envelope.ts#L90-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L90-L120) `E2eeReplayGuard` 只验 `nonce`/`seqNo` 而不跨重启拦截旧 `fencingToken`/`authorityEpoch` 的缺口）。
  2. **B3 远端节点真实产物执行（闭合 `F-06.06`）**：替换 `node-worker.ts:57` 仅回显输入 SHA-256 的默认处理器，落地受控本地沙箱/只读目录产物执行器（处理仅远端机持有的真实样本文件并返回可核验产物），打通断连按 `lastAckedCursorSeq` 续传、合盖休眠恢复与单设备秒级吊销租约。
  3. **C1 个人软件演化后端与高价值连接器补齐**：
     - 在 `SurfaceSpecV1` + `v055-surface-formula.ts` + `NoteStore` 上定稿 G1 草案占位的 `SurfaceDataBindingSchema`（只读本地数据源绑定，零模型任意 JS 执行）与「工具规则/算法 × 人工手改参数 × 历史留存记录」三层分离契约，支持对话提议规则演化（如加 15 元运费）且用户采纳/拒绝分别得到精确历史留存（240 元不变、第二份 360 → 375 元或保持 360 元），严守规则演化零扩权；
     - 补齐 `Today` 钉选模块/小组件持久化、限范围共享空间撤回共享后的增量阻断与历史外发诚实边界；
     - 按用户旅程缺口补齐多模态压缩/扫描 PDF 与 Excel 读写端口（`F-03.01`）、真实邮件草稿发送核对（`F-03.06`）、模拟收款方场景下的付款/订阅/提高预算强制本人确认流（`F-01.08`，不含未批准钱包预授权）及升级前 SQLite/密钥原子快照与自动回退底座（`F-09.03`）。
- **明确不做的事**：不提前引入独立钱包连接器或事先免确认支付额度；不把个人软件做成独立插件商店或任意脚本沙箱；不引入 `Yjs` / 多主 P2P CRDT；不抓取微信机器人逆向协议；不在未满足退出条件前将执行底座替换为 Pi Durable/Pi Env。
- **验证方法与失败用例**：
  - 双主机复用同一配对码接入中继：`primary_host` 严格单活，旧主机收到 `replaced` 后连接关闭且零重连风暴；远端节点重启后仍用持久化 `minAcceptedFencingToken` / `minAuthorityEpoch` 100% 拒绝旧主机迟到帧；检查中继进程内存与磁盘 0 明文；
  - 两台真实机器跨网联调：第二台机器处理仅该机持有的样本交回真实产物（回显输入摘要直接判失败），实测断连重连、合盖唤醒与秒级单设备撤租；
  - 报价工具端到端后端测试：离线重开计算 240 / 360 元独立留存、恢复模型提议加 15 元运费（拒绝保 360、采纳变 375 且第一份仍 240、手改单价不丢、零新增目录或外发权）；
  - 模拟收款方付款/订阅/外发拒绝测试：拒绝后 0 外发、0 扣款、预算耗尽即停。
- **回退方式**：中继完全可选（关闭即退回局域网/Tailscale 直连）；远端节点按设备独立吊销即退回单机执行；`SurfaceDataBinding` 降级为静态回退 Markdown 且保留全部历史数据与手改；升级回滚通过升级前快照一键恢复。

---

## 5. 前端需求与分波次实施计划（Frontend Track · 严格遵守 `DESIGN_SYSTEM.md` 生长顺序）

> **设计系统与方案 A 重装现状**：截至 `origin/main @ 3639d55`，主干已合入后端五波（`G1 + BE-W1..W4`，CI `#51904012312` 绿，`540/540` PASS）与 Web 功能基线（`FE-W1..W3b @ ef6eecf`，`packages/ui` `65/65`、`apps/ui-docs` `0 chunk warnings`、`apps/web` `80/80` + `test:e2e:g2` PASS）；经 Lev 亲测反馈原纯手搓 CSS Modules 未达一线视觉水准，已批准在独立分支 **`feat/fe-v2-coss-studio`** 启动**方案 A 成熟开源组件重装**（`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` 原生 Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`，明确不用 `Vercel AI Elements`、零 `@radix-ui/*`，多页面深度参考 Craft 3.x 实机交互；Step 0 + Step 1 已过 R2 评审，正进行 Step 1 v2.1 精修待 Lev 验收后进入 Step 2 主工作台精雕，**尚未合入 `main`**）；**严禁照搬已退役的 `fd0f6d0` 旧前端代码**。

### 5.1 `FE-W0` · 设计规范（5/5 全阶段）与门禁 v1 → v2 升级（已全部完成 · `e110c51`）

- **当前状态（`e110c51`）**：`FE-W0` 及设计体系 **5/5 全阶段** 已全部收官——阶段 `1a + 1b` 全部 7 项基础、前端核心选型 `AAAAA`、Gate v2（`526b9ae`，`oxc-parser` + `postcss` AST）、阶段 `2` 基础组件（`AAAA`）、阶段 `3` 智能体原生组件（`AAAA`）、阶段 `4` 交互模式（`#P1–#P4 = AAAA`）与阶段 `5` 首个完整主窗口与 Meta Muse 双端同构融合（`#S1–#S4 = AAAA`，`a22a424`）均已定稿合入 `main`。
- **核心产出与范围**：
  1. **设计规范与离线样张**：
     - **阶段 `2` 基础组件规范与离线样张（已完成）**：[components/README.md](../design/components/README.md) + [components-core.html](../design/prototypes/components-core.html)（`#C1–#C4 = AAAA`，含全状态、键盘与 ARIA 契约）；
     - **阶段 `3` 智能体组件规范与离线样张（已完成）**：[ai/README.md](../design/ai/README.md) + [ai-components.html](../design/prototypes/ai-components.html)（`#A1–#A4 = AAAA`，开源节点时间轴模型直出步骤去 14 条硬转译表、源图标零写死无回退静默隐去、隐藏日常卡片模型运行费用、等宽一体 `LiveActivityBar` 预留右侧栏停靠口、简明三层金字塔离页汇报不设机械上限）；
     - **阶段 `4–5` 交互模式与主窗口页面规范及高保真原型（已全部完成）**：阶段 4 [patterns/README.md](../design/patterns/README.md) + [patterns-core.html](../design/prototypes/patterns-core.html)（`#P1–#P4 = AAAA`）；阶段 5 [pages/README.md](../design/pages/README.md)、[pages/main-workbench.md](../design/pages/main-workbench.md)、[pages/right-workbench-context.md](../design/pages/right-workbench-context.md) + [main-workbench.html](../design/prototypes/main-workbench.html)（`#S1–#S4 = AAAA` + Meta Muse 双端同构融合）。
  2. **新前端 Build vs. Adopt 独立选型与评审（基础栈 `AAAAA` 已锁定落地）**：React 19 + 原生 CSS Variables/Modules/`@layer` + `@base-ui/react` + `lucide-react` + 按需 `motion` + Vite 8 Studio 已全量落地 `FE-W1b/c/d`；富文本动态笔记编辑器、无边画布、表格/图表等重型库留待 `FE-W2/W3` 独立评审。
  3. **代码门禁升级（v1 → v2 已完成并运行于全 6 层真实代码）**：`scripts/generate-ui-manifest.ts`、`docs/design/ui-manifest.json`（`schemaVersion: 2`，`assets = 6 / tokens = 232 / components = 50`）与 [tests/design-system.test.ts](../../tests/design-system.test.ts)（`oxc-parser` + `postcss` AST）已合入并由根 `npm test` 自动执行。
- **门禁与视觉红线**：
  - 离线样张必过 `node scripts/verify-prototype.mjs <prototype.html>`（`1280 / 728 / 390` 亮暗双态、零外链请求、零溢出、零控制台错误、静音可读）+ `node --test tests/brand-boundary.test.ts`；
  - 严禁在基础/组件阶段提前混入整页布局；严禁用 `backdrop-filter: blur()` 冒充 Liquid Glass；严禁在正文使用彩色竖线/色块标注归属；严禁暖黄纸色与四重红绿灯徽标。
- **验收标准**：阶段 `1a + 1b` 全部 7 项已锁定；阶段 `2`、`3`、`4` 每步均获独立视觉评审 + Lev 明确批准；门禁 v2 测试正反用例全绿且仍保持 6 个独立 Logo 零退化。
- **回退方式**：本波次零运行时前端代码落盘，若任意阶段样张未达标或选型被否，直接迭代文档/样张，零代码沉没成本。

### 5.2 `FE-W1` · 纯 TS 状态对账器前置门禁 → 七层 `packages/ui` 与零业务 `apps/ui-docs` Studio（`W1a/b/c/d` 四轨已全部合入 `e110c51` 收官）

- **当前状态（`e110c51`）**：**`FE-W1` 全部四轨已收官合入 `main`**——**`FE-W1a`**（`apps/web` 零框架纯 TS 9 规则 `ThreadStateLedger` + G1 金标准竞态测试套 `28/28`，不覆盖 `apps/web/dist`）、**`FE-W1b`**（`packages/ui` `foundation`/`brand`/`primitives`/`components` + `apps/ui-docs` Vite 8 Studio）、**`FE-W1c`**（`packages/ui/src/ai/` 12 个智能体原生组件 + `399eae5` 1:1 质感精修）与 **`FE-W1d`**（`packages/ui/src/patterns/` 15 个跨组件交互模式组件、`./patterns` 出口、`--color-warning-border` 与 Studio 交互实验室，全 6 层合计 `232` Tokens / `50` 公开组件，Vitest **`65/65 PASS`**，Studio **`0 chunk warnings`**）及根目录 `npm test`（`480/480`）全部绿灯，CI `verify-frontend` 三端自动执行。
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

### 5.3 `FE-W2` · 战役一 A4 核心工作面重建（`FE-W2a + FE-W2b` 确定性隔离 Gate G2 已于 `69e4d73` 全绿合入）

- **当前状态（`69e4d73`）**：**`FE-W2`（`W2a + W2b`）确定性隔离真服务 + 真 Chromium 浏览器 Gate G2（A1–A4）全链路验收已全绿线性合入 `main`**（独立反假绿评审 `APPROVE`，修复 12 项真实联调 Bug 并清零 4 项 Minor）——`apps/web` React 19 + Vite 8 + Vitest 主窗口全量消费 50 组件 / 232 Tokens 与 `ThreadStateLedger` 对接 `BE-W1` HTTP/WS（`46/46` 对账传输 + `8/8` React UI + `2/2` 隔离 Daemon E2E + **`test:e2e:g2` PASS**，隔离构建输出 `.silan/dist-next/` `0 chunk warnings`，零改动线上 `apps/web/dist/`）；**真模型实时推理留待配置 LLM Key 后执行 1 次冒烟，生产切换待 Lev 放行**。
- **核心产出与范围**：
  1. **严格四区对标 + Meta Muse 双端同构的主工作区（`apps/web` `application` 层，严禁串区混改）**：
     - **左侧双层轻导航（Apple 原生 / Dia / Arc + Meta Muse 融合）**：冷润微雾底 `#EFF2F5`（亮）/ `#111214`（暗），桌面最左 `48px` 极细 5-Tab 图标轨 + 可折叠 `216px` 轻列表栏（主对话 + 支线与空间 + 轻已连通道），与移动端 `390px` 底部 5-Tab 悬浮胶囊 100% 同构，**严禁按 Codex 工业灰改造**。
     - **中间对话流（2026-12 最新版 Codex / ChatGPT 桌面端 + Muse 双密度与单行胶囊底栏）**：均质 `15px / 24px` 正文、顶右双控（`16px` 极简 Context Window 圆环与右侧工作台切换）、轻问轻答与深度任务双密度呼吸、已锁定的极淡霁蓝用户消息底（`#E6F2FC` / `#1B2E3D`，`399eae5` 质感精修、零描边）、完全无框无底色的工具调用行与折叠思考链、克制三段单层审批/托付确认卡（主确认按钮锁定唯一品牌色霁青蓝 `#1D689E` / `#226DA3` 单焦点）、单行极轻胶囊 `PromptBar`（`+ ... 🎙`，低频控件入 `+` 轻浮层，与上方 `LiveActivityBar` 共用连续 `R20` 一体外壳）。
     - **右侧边栏 / 成果区（2026-12 最新版 Craft 3.7.4）**：静息默认收起按需展开、纯文字 `plain` 自由多页签（MRU 关闭回退）、宽裕留白 5 类冷润多内容工作台（含 `@container (max-width: 460px)` 窄宽 409 冲突自动单列堆叠）、洁白内嵌子卡片（`0.5px` 发丝边 + 轻投影）与 `--color-bg-subtle` 浅灰任务微容器，**严守冷润矿物中性色，绝不引入暖米壁纸**。
     - **弹出卡片与「正在干什么」实时状态（2026-09~11 最新版 Manus）**：紧贴 Prompt Bar 顶边的微缩预览实时状态唇条（单枚 6px 霁青蓝运行点或完成绿勾 + `tabular-nums` 计时），点击弹出高留白细边卡片；离页任务返回按 **简明三层金字塔结构（按内容自然表达、不设机械字数上限）+ 原件直达链接** 呈现。
  2. **承接并重验全部 A1–A4 硬门槛（杜绝历史断点复发）**：
     - **A1 回执与笔记保真**：两行诚实回执（动作行 vs 剩余任务行）、编辑相邻段落保存不降级 `surface` 块、三方并发冲突规划（停在同块冲突保双方）、实时接收 `note.updated` 原位刷新已打开编辑器；
     - **A2 单批只读恢复**：重进/刷新自动查回有效暂停点、多入口（时间线/对话卡/侧栏）共享单次决定、批改落盘后原地回写完整正文；
     - **A3 离页继续、主动停止与对话托付/撤权**：切页/刷新/断连零中止后台任务、独立「停止」动作、对话内按需浮出一次/持续（`until_revoked`/`finite` 优先）与 C3 自然语言撤权确认卡；
     - **A4 核心工作闭环**：正常界面完成「交代任务 → 回执直达原笔记 → 手改核心判断 → 再委托重读新稿 → 离页/跨日」全链条（含全域 `Cmd+K` 与基础冷启动/设置）。
- **门禁要求**：端到端真实 daemon + 浏览器（含真模型）走通 A1–A4；`1280 / 728 / 390` 亮暗双态无溢出；macOS 实机（SF Pro + 苹方 + Display P3）目视终审；`BOUNDARY-UI`、`DESIGN-SYSTEM-V2`、`BOUNDARY-5` 零失败。
- **验收标准**：**闸门 G2** 通过——同时走通 **Lev 研究（J1 阶段 1–2）** 与 **独立编辑冬季刊（J2 阶段 1–3）** 正常界面全链，且未授权对照基线与四分控制（停止/撤权/撤回/遗忘）全量成立。
- **回退方式**：线上已部署 `fd0f6d0` 保持不动直到 Lev 明确批准发布切换；生产默认策略继续门控在 `legacy_trust_cell` / `enableDetachedRuns=false`，G2 验收前绝不默认切换。

### 5.4 `FE-W3` · 全能力接线（Today / Canvas / Wiki / C1）+ 方案 A 精雕重装 + `v0.6` 桌面薄壳与 14 天日用（基线已合入，方案 A 在 `feat/fe-v2-coss-studio` 进行中）

- **当前进展（`main` 基线绿灯，方案 A 在独立分支 `feat/fe-v2-coss-studio` 推进中）**：`main @ 3639d55` 已合入 `FE-W1..W3b @ ef6eecf`（`apps/web` **`80/80` PASS** + `test:e2e:g2` PASS，`.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `@xyflow/react@13.1.0` MIT 画布 + `manifest.webmanifest`）及后端五波 **`BE-W4 @ 3639d55`**（CI `#51904012312` 绿，`540/540` PASS）；经 Lev 亲测反馈，已批准在独立分支 `feat/fe-v2-coss-studio` 推进**方案 A 成熟组件重装**（Step 0 + Step 1 已过 R2 评审，正做 Step 1 v2.1 精修〔6 套主题色实验室 / 原子组件库与调用代码扩充 / 独立 `Sidebar` 展开收起态 / Craft 级 `RightInspector` 重做〕，通过 Lev 验收后再进入 Step 2 主工作台精雕），并评估 **`Tauri v2`**（Rust 高性能薄壳复用 `apps/web`）作为 `v0.6` 桌面薄壳首选（另记交互式 `silan tui`），随后进入单次真云模型冒烟、Lev 切流与真机实测冲刺 **闸门 G4**。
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
    subgraph Contracts["共享契约真源层 (packages/contracts 浏览器安全 + WsHub 游标)"]
        SC1["G1 契约冻结 (b243fd7 已完成)：浏览器安全 · 122 事件 · C-1..C-4 · D3 接口"]
        SC2["G3-G4 已随 BE-W3 定稿 (2185432)：C-5 中继会话控制 (replaced/STANDBY_*) · SurfaceDataBinding"]
    end

    subgraph Backend["后端轨道 (Ring-1.5 / Ring-2 · 零 Ring-0/1 改动)"]
        BEW1["BE-W1 (已完成 · L2 双签): Outbox · Brain 会话 · active-work · 二维污点 · KEK · 跨区遗忘"]
        BEW2["BE-W2 (已完成 · c05bd4b L2 双签): B2 长期判断 + Memory 2.0 (滞回压缩 · Playbook 影子门禁 · D3 六护栏 · 中文防塌缩)"]
        BEW3["BE-W3+W4 (已完成 · 3639d55 CI 绿 540/540): B3/C1/8缺陷修透/F-02.07-08/A3迁移演练 -> BE-W5 启动"]
    end

    subgraph Frontend["前端轨道 (严守 DESIGN_SYSTEM.md 七层生长顺序)"]
        FEW0["FE-W0 (5/5 全阶段完成): 1a-5 全部定稿 (含阶段 5 Meta Muse 双端同构 AAAA) + Gate v2"]
        FEW1["FE-W1 (四轨全量完成 · e110c51): W1a + W1b/c/d(全6层 232 Tokens/50组件 65/65 + Studio 0 warnings)"]
        FEW2["FE-W2 (隔离 G2 全绿 · 69e4d73): W2a+W2b 真 Chromium+隔离 Daemon A1-A4 PASS (46+8+2+e2e:g2)"]
        FEW3["FE-W3 (main 基线 80/80 PASS; 方案 A 在 feat/fe-v2-coss-studio Step 1 v2.1 进行中 -> Step 2 -> Tauri v2)"]
    end

    subgraph Gates["前后端联调汇合闸门"]
        G1(("G1 契约与组件全量汇合 · e110c51 收官"))
        G2(("G2 隔离真浏览器 PASS · 69e4d73 (待真模型冒烟与Lev放行)"))
        G3(("G3 B2+FE-W3a 隔离全绿 · f5be7fd (待真模型盲测)"))
        G4(("G4 main 基线+BE-W4 全绿 · 3639d55 (待方案 A/BE-W5/真模型/双真机与 v0.6 日用)"))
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
| **G1 · 契约与对账汇合** | `BE-W1` 契约面 × `FE-W1` | `packages/contracts` 清零 `Buffer.byteLength`、过 `tsconfig.contracts-browser.json` `tsc --noEmit` 与 `BOUNDARY-3` 无 Node 全局门禁、扩充 `BOUNDARY-2` 禁包列表、零手工镜像；纯 TS 状态对账器 9 规则 + `WsHub` 游标竞态单测全绿；`packages/ui` 通过 `DESIGN-SYSTEM-V2` 与 `BOUNDARY-UI`；Studio 零业务 I/O | 存在 Node 全局残留/双份手写类型漂移、任一竞态用例失败、或未升级门禁 v2 即写入前端源码 | 独立跨模型评审 |
| **G2 · 战役一 A4 闭环** | `BE-W1` 全量 × `FE-W2` | 真实 daemon + 真模型 + 新前端走通 J1/J2 核心交接（交代→直达原笔记→手改→重读→离页/重启）；四区视觉通过 macOS 实机复核；必要治理（二维污点、统一敏感保护、KEK 24h、跨区彻底遗忘与游标防回退）与 B1 跨执行器收口 | 回执误报、相邻 `surface` 降级、切页误杀后台任务、未授权静默扩权、跨区彻底遗忘残留或墓碑自删 | 独立跨模型评审 + 黑盒 QA + **Lev 批准（决定是否切换生产默认与线上发布）** |
| **G3 · 战役二 B2 汇合** | `BE-W2` × `FE-W3`（Today/Wiki/认知面） | 换对话、换同义措辞（“一般用”替“通常用”）、换模型找回 5/5 依据与例外；S2 滞回软线压缩零失忆且 Prompt Cache `>= 70%`；中文聚类防塌缩；后台整理用户自定预算轻询问与受控 Harness 六条硬护栏（缺 `bwrap` fail-closed + 零宿主挂载/`0700` 空临时 `scratchCwd` + 禁挂宿主 `~/.claude`/`~/.codex`）；Playbook V2 双阶段影子门禁 `NFR = 0`（0 改 `packages/vm`，零业务写盘/零外发/审计纳入 0 字节彻底遗忘） | 换措辞漏依据、单次例外污染长期规则、中文记忆塌缩单簇、后台整理静默扣费或外部 Harness 越权/降级裸进程、Playbook 演化改坏旧用例 | 独立跨模型评审 + 离线盲测 NFR 达标 |
| **G4 · B3 / C1 与 `v0.6` 日用** | `BE-W3` × `FE-W3`（Canvas/C1/PWA/桌面） | B3 两台真机真实产物 + 中继单活 `replaced` 零风暴 + 节点持久 `fencingToken`/`authorityEpoch` 单调硬拦 + E2EE 零明文；C1 报价离线重开与规则演化保留历史/手改；Electron 桌面薄壳 + `silan-ime` M5 + 连续 14 天日用 | 远端仅回显摘要、中继泄明文或脑裂、旧主机迟到帧绕过节点重启、C1 演化覆写手改或扩权、日用出现不可恢复数据损毁 | L3 双签 + 黑盒 QA + **Lev 真实试用批准发布 `v0.6`** |

---

## 7. 统一 Build vs. Adopt、许可证红线与跨角色真实验收矩阵

### 7.1 统一 Build vs. Adopt 与许可证红线表

严守 [DEV_WORKFLOW.md §2.3](../DEV_WORKFLOW.md#3--契约计划和原型) 与 [TECH_STACK.md §3.2](../architecture/TECH_STACK.md#32-explicitly-excluded-packages--license-red-lines)（Ring-0/1 永保零外部依赖；外层优先 MIT / Apache-2.0 / BSD / ISC 成熟库经薄端口接入；自研例外仅限 Silan 专属架构不变量或 `<= 100` 行衔接代码）：

| 领域 / 需求 | 决策（Build vs. Adopt） | 选定/候选方案与许可 | 依据、端口边界与退出成本 |
| :--- | :---: | :--- | :--- |
| **微内核与编排控制（Ring-0 / Ring-1）** | **Build（冻结 0 行改动）** | `packages/kernel` + `packages/vm`（0 npm 依赖） | Silan 权限、2PC、彻底遗忘、二态 `TaintLevel`（[packages/vm/src/index.ts#L4-L8](../../packages/vm/src/index.ts#L4-L8)）与 `runShadowTap`（[#L175-L221](../../packages/vm/src/index.ts#L175-L221)）核心护城河，严守 0 行改动与零外部依赖。 |
| **共享契约、HTTP/WS 与模型路由** | **Adopt（现有延续 + 浏览器安全门禁）** | `zod` v4、`hono`、`ws`、`@earendil-works/pi-ai`（均 MIT） | 统一验证、游标广播与中立多供应商流式路由，全部裹在薄端口后；G1 同步补齐 `packages/contracts/package.json`、`tsconfig.contracts-browser.json` 与 `BOUNDARY-3` 禁 Node 全局门禁。 |
| **执行与恢复底座（A3 / B1 / B3）** | **优先扩展现有 S2（暂缓新依赖）** | 延续自有 S2 + `ExecutorPort`（Codex Apache-2.0 / Pi MIT / ACP Apache-2.0 / 零 SDK `claude` 子进程）+ Linux `bwrap` | [execution-recovery.md#L3](../research/execution-recovery.md#L3) 实证暂缓 `@earendil-works/pi-durable` / `pi-env`；未来接入须过单授权真源、彻底遗忘与无损撤出测试。 |
| **本地存储与混合向量检索（B2）** | **Adopt（阶段 1 零新增原生依赖）** | Node 内置 `node:sqlite`（FTS5 Trigram + `memory_embeddings` BLOB `Int8`）+ `remark-parse`/`remark-wiki-link`（MIT）+ `yaml`（ISC） | 本机实测 10k 条 `45.28 ms` 且同事务 `secure_delete` 0 字节清零；吸取 Alma PM-024 教训，**阶段 1 不装 `sqlite-vec`**，超 20k 条再经 `VectorIndexPort` 可选评估。 |
| **后台整理/Wiki/剪枝推理路由（D3③）** | **Adopt（复用既有端口）+ Build（薄适配器 `<= 100` 行）** | 零新增依赖：`packages/contracts`（rank 2）纯接口 `BackgroundCognitionInferencePort` / `BackgroundCognitionBudgetPolicySchema` + `packages/ports`（rank 7）复用 `ModelPort` / `ExecutorPort`（`Codex` / `Claude CLI` / `Pi` / `ACP`）+ `apps/daemon`（rank 8）装配 | 严格四环合规（消除 Ring-1.5 反向依赖 Ring-2）；允许复用订阅/本机算力并配合用户自定预算/超阈轻询问；外部 Harness 强制落实六条硬护栏（`requireHardIsolation: true` 缺 `bwrap` fail-closed、零宿主挂载 + `0700` 空临时 `scratchCwd` 退出即销毁 + 空工具集、入模前 `OutboundLeakFirewall.inspect()` + 同舱室/二维污点过滤、四适配器双层脱敏、`0700` 托管 `authProfileDir` 禁挂宿主 `~/.claude`/`~/.codex`、结构化候选由本机确定性落盘 + `AbortSignal` + 0 字节彻底遗忘）；随时一键退回 0-LLM 规则或轻量直连模型。 |
| **凭据防泄密、中继加密与连接器** | **Adopt（现有延续）** | `modern-ahocorasick`、`@noble/{curves,ciphers}`、`oauth4webapi`、`imapflow`/`tsdav`/`node-ical`/`rrule`/`ical-generator`（全宽松许可） | 覆盖 Aho-Corasick O(N) 防火墙、X25519/Ed25519/XChaCha20 E2EE 与标准邮件/日历连接器；新增多模态 PDF/Excel 解析器将在 `BE-W3` 单独过许可证与安全审计。 |
| **安全公式求值与画布开放格式（C1）** | **Adopt 标准 + 既有安全解析器** | Obsidian JSON Canvas 1.0（MIT 规范）+ 既有本地 [v055-surface-formula.ts](../../packages/contracts/src/v055-surface-formula.ts)（零 `eval`，长度/深度/Token 硬限） | 避免 `expr-eval` RCE、`filtrex` CSP 破坏与 `mathjs` 膨胀，导出 `.canvas` 开放无锁定。 |
| **专属架构不变量（对账器 / 二维污点 / NFR / `active-work` / `replaced`）** | **Build（薄且专属）** | 纯 TS 客户端状态对账器、Ring-1.5 S2 二维正交污点积格（折叠至冻结 Ring-1 二态）、Playbook V2 双阶段影子评估（Ring-1.5 纯内存重放 + 单次冻结 `runShadowTap` 审计）、跨执行器领域中立 `active-work` 短块、`StandbyRelay` 单活 `replaced` 终态与节点持久单调硬拦 | 强绑定 Silan 四环、Ring-0/1 冻结契约与 `WsHub` 游标语义，无通用第三方库可替代，保持高内聚小体积（严守 `BOUNDARY-1 < 1,000 LOC`）。 |
| **新前端栈与 UI 原语（`main` 基线已落地 + 独立分支方案 A 重装进行中）** | **Adopt（MIT/Apache-2.0 成熟生态）** | `main @ 3639d55` 运行 React 19 + 原生 CSS + `@base-ui/react` + `lucide-react` + `motion` + 懒加载 `@xyflow/react@13.1.0` + Gate v2；独立分支 `feat/fe-v2-coss-studio` 正在推进 Lev 批准的**方案 A 成熟组件重装**（`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` 原生 Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`，不用 `Vercel AI Elements`、零 `@radix-ui/*`，尚未合入 `main`） | 放弃纯手搓 CSS 视觉低效路线，采用免费宽松许可成熟原生 Base UI 生态并深度参考 Craft 3.x 实机交互；`@xyflow/react` 保持按需懒加载（`246.44 kB` 独立分包），`packages/ui` 仍禁业务 I/O。 |
| **桌面薄壳与可选终端（`v0.6`）** | **Adopt（评估 `Tauri v2` 为高性能首选）** | 评估 **`Tauri v2`**（Apache-2.0/MIT，Rust 高性能薄壳复用 `apps/web`，经 HTTP/WS 与 Daemon 解耦）替代重型 Electron（不以纯 GPUI 重写主 UI，GPUI 仅作未来极速全局呼出条候选；另记交互式 `silan tui` 为可选终端入口） | 复用同一 `apps/web` 同时显著降低内存与包体积（Electron 保留作跨 OS 兼容兜底），单权限主体承接 `v0.6` 全局呼出与 `v0.7` 按需桌面协同。 |

**许可证与技术红线（CI [tests/boundary.test.ts](../../tests/boundary.test.ts) `BOUNDARY-2` 硬禁止，零例外）**：
- **第 1 步（G1 前置）同步扩充 `BOUNDARY-2` 机械禁包清单**：在既有禁包（`@anthropic-ai/claude-agent-sdk`、`arctic`、`ical.js`、`trufflehog`、`vaul`、`@t3tools/`、`@blocknote/`）基础上，同步增补禁止 **`tldraw`、`yjs`、`expr-eval`、`filtrex`、`mathjs`、`elkjs`、`react-grid-layout`、`@blocksuite/`、`sqlite-vec`**，将下述文档红线 100% 机械化。
- **商业/专有受限**：`@anthropic-ai/claude-agent-sdk`（商业绑定）、`tldraw`（非 OSI 商业水印）、`Anytype`（ASAL 1.0）、`Open WebUI`（商业重标条款）、`FullCalendar` 商业/GPL 插件。
- **Copyleft 传染**：`AGPL-3.0` / `GPL-3.0`（`Cherry Studio`、`Skyvern`、`TruffleHog`、`basic-memory`、`Logseq`、`Khoj`、`Windmill`、`Zed`、`Restate`、`n8n`、`Dify`）；核心 `MPL-2.0` / `EPL-2.0`（`BlockNote`、`BlockSuite`、`ical.js`、`elkjs`）。
- **架构/安全/停维排除**：`Yjs`（墓碑复活冲突 0 字节彻底遗忘）、`expr-eval`（CVE-2025-12735/13204 RCE）、`filtrex`（`new Function()` 破严格 CSP）、`mathjs`（包体大 + CVE-2026-41139）、`arctic`（已停维）、`vaul`（已停维）、`react-grid-layout`（诱发仪表盘失控）、阶段 1 默认必选原生 `sqlite-vec`（Alma PM-024 跨平台打包陷阱）。

### 7.2 跨角色真实验收矩阵（覆盖非开发者 + 开发者 · 纳入 NFR 与禁假绿纪律）

严守 [AGENTS.md](../../AGENTS.md)「通用个人原语、零开发者沙文主义」与 [DEV_WORKFLOW.md §2.6](../DEV_WORKFLOW.md#6--交付证据) 证据分级纪律（原型演示、确定性测试、真实运行、未测项分开记录，**禁止模拟掉核心不变量或空跑冒绿**）：

| 用户画像与旅程 | 默认入口与真实操作 | 必过核心指标（含中断、产物与 NFR） | 会推翻方案的失败信号 | 最低证据级别 |
| :--- | :--- | :--- | :--- | :--- |
| **非开发者 1 · 独立编辑 / 写作者（`J2` 冬季刊）** | 新个人空间正常聊天：先单次改稿测未授权，再明确持续托付单目录 → 统一稿件与核对说明 → 回执直达原笔记将“周五打样”改为“周一打样” → 切页/离页 → 隔日开新对话用同义词（“一般用”替“通常用”）继续 | ① 未托付单次确认零诱导长期授权；明确持续托付后单/双文件各 6 批 **0 重复确认**；<br>② 回执两行诚实，手改周一后相邻 `surface` 0 降级，再委托重读新稿保人工段；<br>③ 换措辞/换模型 5/5 找回依据与“本期例外/下期恢复”，草稿状态查真实系统记录；<br>④ 记忆/规则更新后 **配对负翻转率 `NFR = 0`**（修好新规则不把旧“哑光纸例外”弄错）；<br>⑤ 撤权即停、撤回保留外部手改 | 要求先去设置页开权；缺字段或单次点击升级为持续托付；批改成功但续跑失败却报已完成；离页中断后台任务；“一般用”导致首轮 0 线索；覆盖人工段落 | 真实运行（真实 daemon + 真模型 + 新前端浏览器 + 确定性回归伴跑） |
| **非开发者 2 · 小店店主 / 个人经营者（`J3` 供货报价工具）** | 空间内把常用核价方法留成报价成果（App = 可运行 Artifact）→ 算 `12 × 20 = 240` → **断网/关模型离线重开**算 `12 × 30 = 360` → 恢复模型提议加 15 元运费 → 模拟发单/付款边界 → 与拍档限范围共享并收回 | ① 离线无模型可重开计算，两份历史报价（240 / 360）独立留存、手改单价不丢；<br>② 采纳运费规则后第二份变 `375`、第一份仍 `240`（拒绝保 `360`），规则演化 **0 扩权**；<br>③ Playbook V2 双阶段影子回归门禁 **`NFR = 0`**（过拟合补丁 100% 拦截，零业务写盘、零网络外发、影子审计记录纳入同舱室 0 字节彻底遗忘）且支持一键回退旧版；<br>④ 真实付款/发单/提预算强制展示对象、金额与周期，拒绝 0 扣款 0 外发；<br>⑤ 共享空间私人底价 0 泄漏，收回共享后停止同步 | 仅剩静态表格或离线打不开；重算覆盖旧报价；演化工具抹掉手改单价或静默获得外发权；报价与付款混在一步；私人进货底价泄漏给拍档 | 真实运行（离线断网实测 + 真实 daemon + 新前端 + 模拟收款方零扣款核验） |
| **非开发者 3 · 普通跨设备用户（`J4` 家庭照片/资料委托）** | 手机浏览器/PWA 经轻待命中继向已授权家用电脑派发整理任务（或电脑合盖期间发消息/暂停令）→ 测试双桌面接管冲突与单设备撤权 | ① 零运维命令行门槛，界面看清资料所在设备与一键吊销入口；<br>② 家用电脑处理仅该机持有的真实样本交回真实产物；<br>③ 合盖收消息上线接手、双机接管旧机 `replaced` 零重连风暴、节点持久化 `fencingToken`/`authorityEpoch` 拦旧帧、中继 0 字节明文；<br>④ 单设备秒级吊销后旧租约 100% 被拒 | 远端只回显 SHA-256 摘要；双机互踢或手机读库分裂；合盖消息丢失或重启重复执行；中继落盘明文 | 真实运行（两台物理/独立真机 + 真实中继进程 + 零明文内存/磁盘核查） |
| **开发者 / 复杂研究者 · Lev 跨周开源调研（`J1`）** | 空间挂载本地实验日志与「方案决策稿」→ 离页多步整理 → 直达原稿手改核心判断与翻案前提 → 跨 `S2 ↔ Pi ↔ Codex` 接续复核与洁净室盲审 → 同回合读入空间私有稿 + 外部仓库/网页测试二维污点外发拦截 → 配置后台空闲 Wiki/整理使用受控 Harness 与自定义预算阈值 → 跨机跑基准 + 彻底遗忘敏感草稿 | ① 跨执行器切换与 3 次滞回软线压缩后硬标识符与翻案前提保留率 `100%`；<br>② 洁净室盲审零私有上下文泄漏；二维正交污点积格精准捕获“空间私有 + 外部不可信”叠加态并透传 `taintLabels` 至 Ring-0 触发 `irreversible` 轻量确认；<br>③ 跨对话/换模型不掉智、配对 **`NFR < 5%`**（Playbook 确定性路径 **`NFR = 0`**）、Prompt Cache `>= 70%`；<br>④ 后台整理经受控 Harness 落实六条硬护栏（缺 `bwrap` fail-closed、零宿主挂载 + `0700` 空临时 `scratchCwd` 退出即销毁、四适配器双层脱敏、禁挂宿主 `~/.claude`/`~/.codex`）、触达自定义预算阈值轻询问不静默扣费；<br>⑤ 彻底遗忘指定草稿后，跨源对话/轨迹/向量/快照重启复查 0 字节可恢复 | 切执行器或压缩后失忆；盲审泄漏私有路径；外部文本诱导静默外发；后台 Harness 绕过防泄密/直接写库/挂载宿主认证目录或静默超额扣费；跨区彻底遗忘留下向量或衍生文本残余 | 真实运行（真实多模型 + 真实外部 CLI + 真实 `bwrap` 与真实 `OutboundLeakFirewall` 零 mock + 真实跨机 + 离线 `evals/` NFR 盲测 + `physical-edges` 字节核查） |

---

## 8. Lev 决策总表（2026-12-25 裁决状态）

以下合并记录了 [2026-12 标杆综合报告](../research/agentic-os-benchmarks-synthesis-2026-12.md#3-合并整理需-lev-裁决的-6-个关键决策点) 的 6 项核心决策点与本计划前后端并行排期及不可逆保留窗口。**Lev 已于 2026-12-25 对 `D1`–`D8` 给出明确裁决（`D1/D2/D4/D5/D6/D7/D8` 批准，`D3` 按③项修订后批准）；`origin/main @ 3639d55` 已全绿合入后端五波（`G1 + BE-W1..W4 @ 3639d55`，CI `#51904012312` 绿，`540/540` PASS，Ring-0/1 累计 5 波零行改动）与 Web 基线 `FE-W1..W3b @ ef6eecf`（`80/80` + `test:e2e:g2` PASS）；现并行推进后端 `BE-W5` 能力跃升波与独立分支 `feat/fe-v2-coss-studio` 前端方案 A 成熟组件重装（Step 1 v2.1 精修中，尚未合入 `main`），`v0.6` 桌面薄壳评估 `Tauri v2` 替代 Electron。**

| 编号 | 裁决事项 | 决策性质 | 2026-12-25 Lev 裁决状态 | 已批准执行口径（含 D3 修订与 R2 精确落层） | 历史备选（未采纳） | 影响波次 |
| :---: | :--- | :---: | :---: | :--- | :--- | :--- |
| **D1** | **新前端首条代码门禁：纯 TS 客户端状态对账器（Alma PM-011）** | 可逆 · 最高时效 | **已批准** | 在 `FE-W0` 门禁升级 v1→v2 且 `packages/contracts` 通过 `tsconfig.contracts-browser.json` 浏览器安全门禁后，把零框架依赖的 9 规则纯 TS 状态对账器 + `WsHub` 游标竞态单测列为 `FE-W1` 首条必过门禁 | 直接在未来框架状态层内编写对账逻辑 | `FE-W1` / 闸门 G1 |
| **D2** | **CLS-RSI 防退化最小实验次序与 NFR 指标** | 可逆 | **已批准** | ① `evals/` 全部评测固定并列输出 **配对负翻转率（NFR）**；② 以 **Playbook V2 双阶段影子配对回归门禁（Ring-1.5 纯内存重放 + 单次冻结 Ring-1 `runShadowTap` 审计落盘，0 行改动 `packages/vm`，零业务写盘/零网络外发/影子审计纳入 0 字节彻底遗忘）+ 激活版本回滚指针** 为 MVP-1，紧接服务 B2 的双速记忆评测（MVP-2） | 优先先做 MVP-2、将 Playbook 门禁顺延至 C1 | `BE-W2` / 闸门 G3 |
| **D3** | **记忆治理防过拟合、中文防塌缩与后台预算/Harness 路由** | 可逆（含轻交互取舍） | **已批准（含 ③ 修订）** | ① `preference-samples` 单次选样改为先局部/按需试跑，经复现或用户确认再升 `L0`；<br>② 中文语义聚类强制加分位校准 + 簇上限 + FTS5 双验，**坚持阶段 1 纯 SQLite BLOB 零 `sqlite-vec`**；<br>③ **取消生硬的固定比例封顶**，改为「用户自主设定 + 首次启用/超阈轻询问」预算策略（自定义日/月上限、按需运行、订阅/本机不设按量比例硬卡、一键暂停）；按四环将 `BackgroundCognitionInferencePort` / `BackgroundCognitionBudgetPolicySchema` 放 `packages/contracts`（rank 2）、适配器放 `packages/ports`（rank 7）、装配放 `apps/daemon`（rank 8），路由至直连模型或既有受控 Harness（`Codex / Claude CLI / Pi / ACP`）并硬锁**六条安全护栏**（`requireHardIsolation: true` 缺 `bwrap` fail-closed、零宿主挂载 + `0700` 空临时 `scratchCwd` 退出即销毁 + 空工具集 + 仅放行模型 API 源、入模前 `OutboundLeakFirewall.inspect()` + 同舱室/二维污点过滤、四适配器双层脱敏、`0700` 托管 `authProfileDir` 禁挂宿主 `~/.claude`/`~/.codex`、结构化候选由本机确定性落盘 + `AbortSignal` + 0 字节彻底遗忘） | 原草案生硬固定比例日预算总池；或偏好直写 `L0 + pinned` | `BE-W2` / `FE-W3` / 闸门 G3 |
| **D4** | **长程上下文滞回软线压缩与 B1 跨执行器接续** | 可逆 | **已批准** | ① S2 压缩从实测 `91.8%/98.4%` 同步阻塞前移至 **一次性滞回软线（越 `60%–70%` 压至 `<= 35%` 稳前缀）** + 置尾外置活跃约束短块（保 Prompt Cache `>= 70%`）+ `doc_search` 历史检索；② 落地跨 `S2 ↔ Pi ↔ Codex` 持久化领域中立 `active-work`；③ 允许 Brain 轮次在当前 Space 舱室内按 `(spaceId, conversationId, harness, actorScope)` 落盘 Pi/Codex 原生会话（接入对话删除与彻底遗忘） | 维持 Brain 轮次仅靠有限历史、不落盘外部原生会话 | `BE-W1`（B1）+ `BE-W2`（软线压缩） |
| **D5** | **离页汇报契约与 `@Bot` 多模型 90/10 配模预设** | 可逆 | **已批准** | ① A3 离页任务采用 **Outbox 投递水位线 + 回合边界 60s 合批（人类确认暂停 `immediate_approval` 直通豁免）+ 无新结论静默收尾 + 简明三层金字塔结构（按内容自然表达、不设机械字数上限）+ 原件直达链接**（DDL 门控于 `enableDetachedRuns === true`，对齐 [voice-copy.md](../design/foundations/voice-copy.md)）；② 在 `@Bot` 后台托付（`collaboration-runner` 与委派桥接层）提供可选「强脑统筹 + 快手执行（90/10）」预设，单线任务（$K=1$）保持直连 | 每完成一任务单独推送完整摘要；或不提供 90/10 预设 | `BE-W1` / `FE-W0`（阶段 3–4 规范） / `FE-W2` |
| **D6** | **B3 轻待命中继架构定调（拓扑借壳、加密守己）** | 可逆 | **已批准** | 借 `alma-relay` 零落盘出站 WSS 拓扑与 PM-266 严格单活 `primary_host` 显式 `replaced` 接管态，**严格保留 Silan 既有 `X25519 + Ed25519 + XChaCha20-Poly1305` 信封、`fencingToken` 与 DPoP/`CapToken` 授权**，并在远端节点持久化 `minAcceptedFencingToken`/`minAuthorityEpoch` 单调硬拦 | 暂不引入 `replaced` 接管协议、仅手工切换或直连 Tailscale | `BE-W3` / 闸门 G4 |
| **D7** | **前后端并行排期（`BE-W1..W3` × `FE-W0..W3`）与生产切换闸门** | 排期 & 不可逆开关门控 | **已批准** | 按本计划统筹排期推进：独立计划评审 R2 复审 `APPROVE` 后同步回 [ROADMAP.md](../architecture/ROADMAP.md#direction-review)，先锁 G1 `packages/contracts` 冻结清单与门禁，再按 §4.1 独占矩阵三路并行启动 `BE-W1` 并与 `FE-W0` 并行；**生产默认 `legacy_trust_cell` / `enableDetachedRuns=false` 及已部署 `fd0f6d0` 维持不动**，直至闸门 **G2** 真模型 A4 闭环通过后再另行提请 Lev 批准切换 | 推迟 `BE-W2` 调研增强项至 `FE-W2` 上线后 | 全链路统筹排期 |
| **D8** | **三项长期不可逆议题保留窗口确认** | 不可逆 · 保持冻结 | **已批准（维持冻结）** | ① 独立钱包连接器与预授权额度维持未批准候选；② Ring-0 L2 微调（分域 `authority_epoch`/`compartment_epoch` + 持久披露计数）仅在上层实测复现跨区误杀后另行立项双签；③ 远程只读 MCP/云模型接触私有或受污染内容时采用「连接器显式范围 + Ring-1.5 二维正交污点积格透传 `taintLabels` 至冻结 Ring-0 `prepareExternalEffect` 触发轻量确认」（0 改 Ring-0/1） | 提前开启 L2 内核小改；或每次传出私有片段逐次弹窗 | 跨阶段架构红线 |

---

## 9. 独立评审与拆波执行清单（供主控使用）

1. **主干已全绿合入基线（`origin/main @ 3639d55`）**：后端五波 **`G1 + BE-W1..W4 @ 3639d55`**（`BE-W4 @ 8a70380` 经 `Carbon (High)` 审计与务实独立评审一次 `APPROVE` 0/0/0，CI `#51904012312` 全绿，修透 8 项主线缺陷、落地 `F-02.07`/`F-02.08` 后台自动触发、完成 `F-01.07/A3` 存量 SQLite 正向切换/回滚演练、根治 2 处 2-vCPU CI 抖动并确立 5 条反过度防御测试准则，累计 5 波 Ring-0/1 零行改动，根目录 `npm test` **`540/540` PASS** + 三套评测基准 PASS `NFR=0`）与 Web 功能基线 **`FE-W1..W3b @ ef6eecf`**（`packages/ui` `65/65`、`apps/ui-docs` `0 chunk warnings`、`apps/web` **`80/80` PASS** + `test:e2e:g2` PASS，`.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `@xyflow/react@13.1.0`、`0 chunk warnings`）均已合入 `main`。
2. **当前两条并行新线（均尚未合入 `main`）**：① **后端 `BE-W5` 能力跃升波已启动**（`B1` `Claude CLI` + `ACP` 五执行器全打通、`F-06.04` 远端算力门禁与防泄密一键合入、`F-01.05` S2 挂载目录原生 PDF/Excel 工具流、`F-03.02` 开箱 `AsrProvider`、`v0.7` 后端先行〔默认关闭、停在发前 2PC 确认卡的主动触发引擎 + 零密钥零私人记忆可移植空间配方〕）；② **前端方案 A 成熟组件重装在独立分支 `feat/fe-v2-coss-studio` 推进中**（Step 0 + Step 1 已过 R2 评审，正进行 Step 1 v2.1 精修，通过 Lev 验收后进入 Step 2 主工作台精雕）。
3. **待执行切流与 `v0.6` 实机出口**：既有线上 staging `fd0f6d0`（`:4731`、`apps/web/dist/`、`/home/ubuntu/.silan-data`）与生产默认开关（`legacy_trust_cell` / `enableDetachedRuns=false`）原样保留；待方案 A 验收、单次真云模型冒烟与 Lev 批准切流后，推进 `v0.6` 桌面薄壳（评估 `Tauri v2` 替代 Electron，GPUI 仅作未来极速全局呼出条候选；可选交互式 `silan tui`）及 macOS Retina/120Hz、B3 双真机跨网、真实邮件/付款通道、Android `silan-ime` M5 配对与连续 14 天日常自用。
