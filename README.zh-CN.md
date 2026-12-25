<h1 align="center">Silan</h1>

<p align="center">
  <strong>Agentic OS · Memory · Judgement · Action</strong>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2F5FA8.svg?style=flat-square" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
  <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
  <a href="./docs/architecture/ROADMAP.md"><img src="https://img.shields.io/badge/Stage-v0.5.5_Active-376139.svg?style=flat-square" alt="Stage: v0.5.5 Active" /></a>
</p>

---

> **Silan 与你维持值得延续的理解、经历和事情。**
> *她的记忆承接过去，判断回应当下，行动参与未来。*

聊天窗口转头就忘，工具割裂让你和智能体各干各的；失控代理令人不安，无休止的审批弹窗同样让人放弃委派。

**Silan（思兰）** 是一款开源的 **Agentic OS（智能体操作系统）**，让人与智能体共同使用同一个工作环境，并内置一位在架构上明确解耦的原生智能体，使记忆、判断与行动随时间持续沉淀——**为真实、长期的人类留存而造，拒绝演示剧场**；面向所有个人用户（创作者、研究者、创业者、设计师、产品经理、学习者与开发者），而非只为程序员而设的工具壳。

---

## 为什么是 Silan

| 核心支柱 | Silan 聚焦的价值与工程保障 |
| :--- | :--- |
| **共同工作现场与随时交接** | 让「我在 Silan 里做」与「我让 Silan 去做」在同一份成果上交替发生：跨空间零拷贝挂载的**动态笔记**（人类编辑块保护、乐观锁冲突对照）、**`Today`** 主窗口、无边画布与声明式 `SurfaceSpec` 可复用工具底座、一等隔离**协作者**与可复用**流程**。 |
| **长期白盒记忆与遗忘** | 5 层披露边界记忆（`global / space / conversation / bot / botInSpace`）、`512d Int8` 混合向量 + 中文 FTS5 召回、无损历史原档检索、回合后无阻塞 `MemCell` 提炼与睡眠期**个人 Wiki** 编译（`≤ 5%` 日预算、安静**边注**）。**彻底遗忘**会销毁分区密钥。内核测试验证了 SQLite、WAL 与 FTS5 中的样本明文清理。[跨空间派生副本](docs/product/NOW.md)仍需验证，备份、导出与系统交换区另受[物理边界](docs/architecture/KERNEL_LIMITS.md)限制。 |
| **放心放手、守住底线与零明文隐私** | 把人从频繁审批中解放出来：推动已授权范围内的可恢复改动低摩擦执行、诚实回执与冲突安全一键撤回；把真实花钱、扩大访问范围与不可逆外发守在 Ring-0 `2PC` **待确认**边界内，并配套零明文密钥库、Aho-Corasick 出站泄漏防火墙与 `bwrap --unshare-all` 沙箱。 |
| **受控 `S2` 执行核与可替换执行生态** | 内置受控 `S2` 执行核（热更新 Markdown 提示词与 JSON 软策略 + 内核硬安全顶盖、KEK 加密轨迹与 True Resume、Space MCP 工具注册表），同时通过 `@earendil-works/pi-ai` 与可替换重型执行器端口原生调度 **Codex / Claude Code / Pi / Antigravity ACP**，拒绝整仓分叉绑定。 |
| **七层设计系统与新前端主工作台（设计 5/5 + 后端 4/4 + Web 核心前端 100% @ `ef6eecf` 全绿合入）** | 在旧前端退役（保留 6 个独立 Logo）后，**设计 5/5 全阶段 + 后端全四波（`G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432`，CI `#51795043456` 绿，`532/532` PASS，Ring-0/1 零行改动）+ Web 核心前端 100%（`FE-W1a/b/c/d + FE-W2a/b + FE-W3a + FE-W3b @ ef6eecf`，R2 独立对抗终审 `APPROVE` 0/0/0，合并 worktree 已清零）已全部实装合入**：**Gate v2 机器门禁**（`docs/design/ui-manifest.json` `schemaVersion: 2`，`assets = 6 / tokens = 232 / components = 50`）、`packages/ui` 全 6 层（`65/65`）、`apps/ui-docs` 零业务 Studio（`0 chunk warnings`）、`apps/web` 全功能 Web 客户端（**`80/80` PASS**：`46+24+2+4+4` + `test:e2e:g2` PASS，懒加载 `@xyflow/react@13.1.0` MIT 无边画布〔非画布首屏 `0 KB`〕，隔离输出 `.silan/dist-next/` 首屏 `282.51 kB` / `xyflow-canvas-vendor` `246.44 kB` / `manifest.webmanifest` / `0 chunk warnings`）及根目录 `npm test`（`532/532` + 三套评测基准 PASS `NFR=0`）全绿。可选下一波为 `v0.6` Electron `<= 300 LOC` 超薄桌面壳（`FE-W3c`）；单次真云模型冒烟、macOS Retina/120Hz、B3 双真机跨网、真实邮件/付款通道、Android `silan-ime` M5 配对、14 天日用与 Lev 切流决策单列，线上 staging `apps/web/dist/`、`:4731`（`fd0f6d0`）、`/home/ubuntu/.silan-data` 与生产默认开关原样保留。 |
| **机械化 4 环闭合架构与 CI** | 由自动化边界门禁（`BOUNDARY-1..5`、`BOUNDARY-UI`、`BOUNDARY-ROUTE-NO-SQL`、`tsconfig.contracts-browser.json` 与设计系统 Gate v2）守卫全仓单向依赖：Ring-0 零业务名词、Ring-0/1 零外部 npm 依赖、HTTP 路由零裸 SQL；CI `verify-frontend` 已覆盖 `packages/ui`、`apps/web`、`apps/ui-docs` 三端自动检查，并落地零云端密钥 [Staging 发布脚本](scripts/deploy-staging.sh)。 |

---

## 4 环微内核架构

```mermaid
flowchart TD
    R2["Ring-2 · 轻薄端口与客户端<br/>apps/daemon (7 领域子目录) · apps/cli · packages/ports · packages/ui (232 Tokens / 50 组件，全 6 层) · apps/web (React 19 主工作台 + ThreadStateLedger) · apps/ui-docs (Vite 8 Studio)"]
    R15["Ring-1.5 · 认知与知识引擎<br/>packages/cognition (S2 Harness / 流程 / 个人 Wiki / 提炼) · packages/memory · packages/notes · packages/secrets · packages/contracts"]
    R1["Ring-1 · 闭合编排演算 (零外部依赖)<br/>packages/vm (7+1 组合子 · 非阻塞影子分流 · LowView)"]
    R0["Ring-0 · 主权微内核 (零依赖 · 零业务名词)<br/>packages/kernel (V 证据 DAG 与彻底遗忘 · A 权限与 IFC · R 预算守恒 · E 2PC 副作用 · P TransducerPort ABI)"]

    R2 --> R15
    R15 --> R1
    R1 --> R0
```

- **闭合测试**：如果守住安全必须逼着 Ring-0 认识一个业务名词，就修正抽象——绝不往内核打补丁。
- **全局优雅优于单点最优**：深模块、少样板、尊重显示器原生 VSync 刷新率（`60–240Hz`）、路由零裸 SQL。

---

## 仓库目录一览

```text
silan/
├── packages/
│   ├── kernel/         # Ring-0：V/A/R/E/P 微内核（零外部依赖、零业务名词）
│   ├── vm/             # Ring-1：闭合 7+1 编排演算（零外部依赖）
│   ├── sandbox/        # Linux bwrap --unshare-all 隔离运行器与敏感挂载遮蔽
│   ├── contracts/      # 浏览器安全 @silan/contracts（Zod v4、122 个 WS 事件、tsconfig.contracts-browser.json）
│   ├── secrets/        # 零明文密钥库与 Aho-Corasick 出站泄漏防火墙
│   ├── memory/         # 5 作用域记忆、512d Int8 混合检索与分区遗忘
│   ├── notes/          # 动态笔记、多空间零拷贝挂载、Today 随手记与 Wiki 块
│   ├── cognition/      # S2 Harness v2、MemCell 提炼器、睡眠期个人 Wiki 编译器、流程
│   └── ports/          # 多模型 pi-ai 路由、4-CLI 交接、邮件/日历/MCP、silan-ime M5
├── apps/
│   ├── daemon/         # 单权威本地守护进程（routes/ stores/ services/ s2/ runtime/ security/ connectors/）
│   └── cli/            # 无头 CLI 客户端
│                       # （设计 5/5 + 后端 4/4 [532/532] + Web 核心前端 100% FE-W1..W3b @ ef6eecf 全绿合入：packages/ui [232 Tokens/50 组件 65/65]、apps/web [80/80 + test:e2e:g2 PASS，输出 .silan/dist-next/ 首屏 282.51 kB + 懒加载 246.44 kB xyflow + PWA 0 warnings，apps/web/dist/ 不动]、apps/ui-docs [Studio 0 warnings]）
├── config/
│   ├── s2/             # 可热更新 Markdown 提示词与 JSON 软策略资产
│   └── models/         # 内置 chat / embedding / rerank / ASR 模型能力与价格目录
├── evals/              # 确定性认知与 S2 Harness 实战韧性评测基准
├── tests/              # 后端、内核、安全、模糊、架构边界与设计系统 Gate v2 测试套件
└── docs/               # 产品方向、架构规范、品牌、设计系统及历史归档
```

---

## 快速验证与启动

需要 **Node.js ≥ 24**（已在 CI 的 Node 24 与本地 Node 26 原生 TypeScript 和内置 `node:sqlite` 环境通过实测）。CI 自动运行 `verify`（后端全四波、内核、离线样张、Gate v2，根目录 `532/532`，CI `#51795043456` 绿）与 `verify-frontend`（`packages/ui` `65/65`、`apps/web` `80/80`〔`46+24+2+4+4`〕+ `test:e2e:g2` PASS 隔离构建至 `.silan/dist-next/` 首屏 `282.51 kB` + 懒加载 `246.44 kB` `xyflow-canvas-vendor` + `manifest.webmanifest` `0 warnings`、`apps/ui-docs` 三端；单次真云模型冒烟、真机实测、可选 `FE-W3c` 桌面薄壳与 Lev 切流决策单列，已部署 `fd0f6d0` `apps/web/dist/` 不动）：

```bash
# 1. 安装依赖
npm install

# 2. 后端类型检查与架构边界门禁
npx tsc --noEmit
npm run test:boundary

# 3. 后端与内核测试套件
npm test

# 4. 离线确定性 S2 Harness 韧性基准评测（23/23）
node evals/v0.5-s2-benchmark/run.ts
```

---

## 演进路线概览
先看[当前可用与限制](docs/product/NOW.md)，按[用户旅程](docs/product/JOURNEYS.md)核对真实体验。[路线图](docs/architecture/ROADMAP.md#direction-review)从接回同一份工作开始。明确托付后默认高自主是产品方向，生产授权与撤权尚待验收；工作树旧前端源资产已退役（已部署 `fd0f6d0` 保持不动）。

旧 HTML 原型（历史快照见 [`fd0f6d0`](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html)）已退役，不再约束未来视觉；在 `origin/main @ ef6eecf`（全仓合并 worktree 已清零），**设计 5/5 全阶段 + 后端全四波（`G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432`，CI `#51795043456` 绿，`532/532` PASS，Ring-0/1 零行改动）+ Web 核心前端 100%（`FE-W1a/b/c/d + FE-W2a/b + FE-W3a + FE-W3b @ ef6eecf`，R2 独立对抗终审 `APPROVE` 0/0/0）均已全绿合入**：[设计系统](docs/design/DESIGN_SYSTEM.md)运行 **Gate v2**（`schemaVersion: 2`，`assets = 6 / tokens = 232 / components = 50`）、定稿 5/5 全阶段（含[阶段 5 主窗口与 Meta Muse 双端同构](docs/design/pages/README.md) `#S1–#S4 = AAAA`）、`packages/ui`（`65/65`）、`apps/web`（**`80/80` PASS**：`46+24+2+4+4` + `test:e2e:g2` PASS，隔离构建输出 `.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、非画布首屏 `0 KB`、`manifest.webmanifest`、`0 chunk warnings`）、`apps/ui-docs` Studio（`0 chunk warnings`）与根目录 `npm test`（`532/532` + 三套评测基准 PASS `NFR=0`）全绿。按[演进实施计划](docs/plans/silan-evolution-plan.md)与[2026-12 标杆综合报告](docs/research/agentic-os-benchmarks-synthesis-2026-12.md)，下一步为单次真云模型冒烟与 Lev 正式切流决策、可选 `v0.6` Electron `<= 300 LOC` 超薄桌面壳（`FE-W3c`）及真机实测（macOS Retina/120Hz、B3 双真机跨网中继、真实邮件/付款通道、Android `silan-ime` M5 配对、14 天日常自用）；生产默认 `legacy_trust_cell` / `enableDetachedRuns=false` 与已部署 staging `fd0f6d0`（`:4731`、`apps/web/dist/`、`/home/ubuntu/.silan-data`）原样保留。

---

## 核心文档导航

- [**产品方向**](./docs/PRODUCT_DIRECTION.md) — 三年后，换过设备、模型和工具，你还希望 Silan 记得什么、能接着做什么？
- [**AGENTS.md**](./AGENTS.md) — 永恒单页架构宪章、4 环闭合测试与「全局优雅」原则。
- [**SECURITY.md**](./SECURITY.md) — 漏洞披露通道与安全边界说明。
- [**docs/DEV_WORKFLOW.md**](./docs/DEV_WORKFLOW.md) — 全局优雅标准（深模块、VSync `60–240Hz`）与分层验收门禁。
- [**docs/brand/BRAND_GUIDELINES.md**](./docs/brand/BRAND_GUIDELINES.md) — 冻结的 Ring-0 Logo 几何规范（Canon C-B 四分之一勿忘我）与标准术语表；旧 UI Token 与非 Logo 资产已退役（`fd0f6d0` 历史）。
- [**docs/design/DESIGN_SYSTEM.md**](./docs/design/DESIGN_SYSTEM.md) — 七层前端逻辑架构、AI 工程约束、Gate v2（`oxc-parser` + `postcss`，`assets = 6 / tokens = 232 / components = 50`，`65/65`）、5/5 全阶段定稿（[基础](./docs/design/foundations/color.md)/[组件](./docs/design/components/README.md)/[智能体组件](./docs/design/ai/README.md)/[交互模式](./docs/design/patterns/README.md)/[页面](./docs/design/pages/README.md)）、Web 核心前端 100%（`FE-W1..W3b @ ef6eecf`，`80/80`，首屏 `282.51 kB` + 懒加载 `xyflow`）。
- [**docs/architecture/ROADMAP.md**](./docs/architecture/ROADMAP.md) · [**FEATURE_MAP.md**](./docs/architecture/FEATURE_MAP.md) · [**ARCHITECTURE.md**](./docs/architecture/ARCHITECTURE.md)
- [**docs/architecture/KERNEL_SPEC.md**](./docs/architecture/KERNEL_SPEC.md) · [**KERNEL_LIMITS.md**](./docs/architecture/KERNEL_LIMITS.md) · [**TECH_STACK.md**](./docs/architecture/TECH_STACK.md)
- [演进实施计划](docs/plans/silan-evolution-plan.md) · [2026-12 标杆综合报告](docs/research/agentic-os-benchmarks-synthesis-2026-12.md) · [发布与 Staging](docs/RELEASE.md) · [执行与复现](docs/plans/) · [研究证据](docs/research/) · [历史索引](docs/archive/README.md)

---

## 开源协议与商标保留

- **源代码协议**：本项目源代码采用 [**Apache License, Version 2.0**](./LICENSE) 开源。
- **商标与品牌保留**：依据 Apache License 2.0 第 6 条及本项目 [**NOTICE**](./NOTICE) 声明，**「Silan / 思兰」**名称、品牌标语以及**「四分之一液态玻璃勿忘我」**（Canon C-B）视觉标识与品牌资产的商标权归作者（`Lev Nyo / K1ym`）保留。欢迎在 Apache-2.0 协议下自由 Fork、二次开发与自托管，但修改后的发行版、云服务或衍生产品须使用独立的名称与品牌视觉标识。
