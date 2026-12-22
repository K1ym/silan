<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/readme-banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/brand/readme-banner-light.svg" />
    <img src="./docs/brand/readme-banner-light.svg" alt="Silan — Agentic OS · Memory · Judgement · Action" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2F5FA8.svg?style=flat-square" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
  <img src="https://img.shields.io/badge/UI-React_19_%2B_Base_UI-2F5FA8.svg?style=flat-square" alt="React 19 + Base UI" />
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
| **长期白盒记忆与物理级「彻底遗忘」** | 5 层披露边界记忆（`global / space / conversation / bot / botInSpace`）、`512d Int8` 混合向量 + 中文 FTS5 召回、无损历史原档检索、回合后无阻塞 `MemCell` 提炼与睡眠期**个人 Wiki** 编译（`≤ 5%` 日预算、安静**边注**）。点击**彻底遗忘**时，Ring-0 销毁密钥并在 SQLite / WAL / SHM / 向量索引中实现 **0 字节物理清零**。 |
| **放心放手、守住底线与零明文隐私** | 把人从频繁审批中解放出来：推动已授权范围内的可恢复改动低摩擦执行、诚实回执与冲突安全一键撤回；把真实花钱、扩大访问范围与不可逆外发守在 Ring-0 `2PC` **待确认**边界内，并配套零明文密钥库、Aho-Corasick 出站泄漏防火墙与 `bwrap --unshare-all` 沙箱。 |
| **受控 `S2` 执行核与可替换执行生态** | 内置受控 `S2` 执行核（热更新 Markdown 提示词与 JSON 软策略 + 内核硬安全顶盖、KEK 加密轨迹与 True Resume、Space MCP 工具注册表），同时通过 `@earendil-works/pi-ai` 与可替换重型执行器端口原生调度 **Codex / Claude Code / Pi / Antigravity ACP**，拒绝整仓分叉绑定。 |
| **纯组件库 `@silan/ui` 与活体体验台** | 基于成熟 React 19 无样式底座（`@base-ui/react`、`streamdown`、`motion`、`@tiptap`、`@daypicker/react`）以单一 CSS Token 面板统一换皮，零业务状态与 IO 耦合，并配套三页签 **Silan Design & UX Studio**（`apps/ui-docs`）支持确定性端到端体验调优。 |
| **机械化 4 环闭合架构** | 由 **7 道自动化边界门禁**（`BOUNDARY-1..5`、`BOUNDARY-UI`、`BOUNDARY-ROUTE-NO-SQL`）守卫严格单向依赖：Ring-0 零业务名词、Ring-0/1 零外部 npm 依赖、HTTP 路由零裸 SQL、`@silan/ui` 零应用状态依赖。 |

---

## 4 环微内核架构

```mermaid
flowchart TD
    R2["Ring-2 · 轻薄端口与客户端<br/>apps/web · apps/ui-docs · apps/cli · apps/daemon (7 领域子目录) · packages/ui · packages/ports"]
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
│   ├── contracts/      # 领域中立 Zod 契约与不可覆盖的 S2 内核硬顶盖
│   ├── secrets/        # 零明文密钥库与 Aho-Corasick 出站泄漏防火墙
│   ├── memory/         # 5 作用域记忆、512d Int8 混合检索与 0 字节彻底遗忘
│   ├── notes/          # 动态笔记、多空间零拷贝挂载、Today 随手记与 Wiki 块
│   ├── cognition/      # S2 Harness v2、MemCell 提炼器、睡眠期个人 Wiki 编译器、流程
│   ├── ports/          # 多模型 pi-ai 路由、4-CLI 交接、邮件/日历/MCP、silan-ime M5
│   └── ui/             # 纯 Props-Only @silan/ui 设计系统（Base UI + 单一 CSS Token 面板）
├── apps/
│   ├── daemon/         # 单权威本地守护进程（routes/ stores/ services/ s2/ runtime/ security/ connectors/）
│   ├── web/            # 响应式 React 19 Agentic OS 前端
│   ├── ui-docs/        # 活体三页签 Silan Design & UX Studio
│   └── cli/            # 无头 CLI 客户端
├── config/
│   ├── s2/             # 可热更新 Markdown 提示词与 JSON 软策略资产
│   └── models/         # 内置 chat / embedding / rerank / ASR 模型能力与价格目录
├── evals/              # 确定性认知与 S2 Harness 实战韧性评测基准
├── tests/              # 352 项后端/内核/安全/模糊/边界测试（+ 149 项前端测试）
└── docs/               # 架构规范、品牌视觉指南、设计宪章与前沿调研归档
```

---

## 快速验证与启动

需要 **Node.js ≥ 24**（已在 CI 的 Node 24 与本地 Node 26 原生 TypeScript 和内置 `node:sqlite` 环境通过实测）。

```bash
# 1. 安装依赖
npm install

# 2. 类型检查 + 全部 7 道架构与品牌边界门禁
npx tsc --noEmit
npm run test:boundary && node --test tests/brand-boundary.test.ts

# 3. 全量后端、内核、组件库与前端单测
npm test
npm --prefix packages/ui test
npm --prefix apps/web test

# 4. 离线确定性 S2 Harness 韧性基准评测（23/23）
node evals/v0.5-s2-benchmark/run.ts
```

本地一键体验零后端 **Silan Design & UX Studio**：

```bash
npm --prefix apps/ui-docs run dev
```

---

## 演进路线概览

- **`v0.1 – v0.4`（已交付）**：Ring-0/1 形式化微内核、5 作用域记忆与彻底遗忘、零明文密钥库、动态笔记、一等协作者与 React 19 Web 工作台。
- **`v0.5 – v0.5.1`（底座已交付）**：外设与连接器底座（邮件 / CalDAV / MCP / 多机节点配对 / `silan-ime` M5 服务端）、4-CLI 无损交接与 `bwrap` 隔离，以及 **S2 Harness v2** 后端底座（11/11 靶点、热更新提示词与策略、23/23 离线韧性基准；各端到端用户旅程状态以 [`FEATURE_MAP.md`](./docs/architecture/FEATURE_MAP.md) 实证口径为准）。
- **`v0.5.5`（推进中 · `v0.5.5-rc.1`）**：**`Today` V1**、**记忆 2.0 + 个人 Wiki + 多空间挂载**、S2 只读无损 `history` 原档检索（`W2.5`）、**`@silan/ui` + Design & UX Studio + 思考流升级**、**后端 7 领域优雅治理**与**无边画布（`.canvas`）× `SurfaceSpecV1` 后端**（`W3-BE`）已合入；按 [`ROADMAP.md#direction-review`](./docs/architecture/ROADMAP.md#direction-review)，`W3-FE` 从共同工作现场交接原型与最小闭环（`A1-1 → A1-2`）起步，按真实用户旅程逐步接入画布、声明式界面、个人 Wiki 与 `Today` V2。
- **`v0.6`（规划中 · 真正可日用的 Agentic OS）**：共同工作现场、三档低摩擦授权（守住真实花钱与扩权确认）、离页后台续跑、跨会话长期理解与可复用个性化工具正式闭环；本地与远程设备真执行落地；Electron 原生薄壳（`≤ 300 LOC`）、多平台安全回滚打包、全站双语打磨、`silan-ime` Android 真机联调与 14 天主力日用门禁。
- **`v0.7`（规划中 · 主动性与新一代桌面协同）**：对话式触发器与可移植空间配方、Electron `WebContentsView` CDP + 按需 **Skydive 级桌面操控与实时看屏指导**（含视觉交互 QA 模式），以及按需可插拔自举研发配方。
- **`v1.0`（规划中 · 跨人联邦与 `S3` 筹备）**：跨主体个人 Silan 联邦协作（双向承诺协议、入站主权防火墙、出站最小披露）与数据门控本机小决策模型（`S3`）长期筹备。

---

## 核心文档导航

- [**产品方向**](./docs/PRODUCT_DIRECTION.md) — 三年后，换过设备、模型和工具，你还希望 Silan 记得什么、能接着做什么？
- [**AGENTS.md**](./AGENTS.md) — 永恒单页架构宪章、4 环闭合测试与「全局优雅」原则。
- [**SECURITY.md**](./SECURITY.md) — 漏洞披露通道与安全边界说明。
- [**docs/DEV_WORKFLOW.md**](./docs/DEV_WORKFLOW.md) — 全局优雅标准（深模块、VSync `60–240Hz`）与分层验收门禁。
- [**docs/brand/BRAND_GUIDELINES.md**](./docs/brand/BRAND_GUIDELINES.md) — 品牌视觉锚点（Canon C-B 四分之一液态玻璃勿忘我）、色板与标准术语表。
- [**docs/design/DESIGN_PRINCIPLES.md**](./docs/design/DESIGN_PRINCIPLES.md) — 设计宪章 v2.0（条件渐进披露、反手搓成熟底座、高级磨砂微质感与思考流规范）。
- [**docs/architecture/ROADMAP.md**](./docs/architecture/ROADMAP.md) · [**FEATURE_MAP.md**](./docs/architecture/FEATURE_MAP.md) · [**PRODUCT_CAPABILITIES.md**](./docs/architecture/PRODUCT_CAPABILITIES.md)
- [**docs/architecture/KERNEL_SPEC.md**](./docs/architecture/KERNEL_SPEC.md) · [**KERNEL_LIMITS.md**](./docs/architecture/KERNEL_LIMITS.md) · [**TECH_STACK.md**](./docs/architecture/TECH_STACK.md)
- [**docs/plans/**](./docs/plans/) · [**docs/research/**](./docs/research/) — 分阶段实施方案与前沿调研档案。

---

## 开源协议与商标保留

- **源代码协议**：本项目源代码采用 [**Apache License, Version 2.0**](./LICENSE) 开源。
- **商标与品牌保留**：依据 Apache License 2.0 第 6 条及本项目 [**NOTICE**](./NOTICE) 声明，**「Silan / 思兰」**名称、品牌标语以及**「四分之一液态玻璃勿忘我」**（Canon C-B）视觉标识与品牌资产的商标权归作者（`Lev Nyo / K1ym`）保留。欢迎在 Apache-2.0 协议下自由 Fork、二次开发与自托管，但修改后的发行版、云服务或衍生产品须使用独立的名称与品牌视觉标识。
