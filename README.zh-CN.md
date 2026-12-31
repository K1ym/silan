<div align="center">
  <a href="https://silan.io">
    <img src="./docs/brand/readme-hero-21x9.jpg" width="100%" alt="Silan · 思兰 — 智能体操作系统" />
  </a>

  <br /><br />

  <p>
    <img src="./packages/ui/logo/silan-logo-quarter-glass.svg" width="22" height="22" alt="Silan" align="absmiddle" />
    &nbsp;<strong>思兰 · 智能体操作系统 · 去触碰你本该拥有的一切。</strong><br />
    <em>人与智能体共用一张桌面；系统守护边界，她在其间带来理解与判断。</em>
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong> &nbsp;|&nbsp;
    <a href="https://silan.io">官网</a> ·
    <a href="https://app.silan.io">网页端</a> ·
    <a href="https://www.npmjs.com/package/@eremion/silan">npm</a> ·
    <a href="./docs/product/NOW.md">当前可用</a> ·
    <a href="./docs/architecture/ROADMAP.md#direction-review">演进路线</a>
  </p>

  <p>
    <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/K1ym/silan/actions/workflows/release.yml"><img src="https://img.shields.io/badge/Release-%40eremion%2Fsilan_v2_ready-2F5FA8.svg?style=flat-square" alt="Release @eremion/silan" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-111113.svg?style=flat-square" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
    <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
    <a href="./docs/product/NOW.md"><img src="https://img.shields.io/badge/已验通过-762%20根仓%20%7C%2091%20前端%20%7C%2031%20组件库-376139.svg?style=flat-square" alt="Verified Tests" /></a>
  </p>
</div>

<br />

> **Silan 与你维持值得延续的理解、经历和事情。**
> *她的记忆承接过去，判断回应当下，行动参与未来。*

聊天窗口转头就忘，分散的工具让你与智能体各干各的；失控的自动化令人不安，无休止的审批弹窗同样让人放弃委派。

**Silan（思兰）** 是一款开源、**本地优先的 Agentic OS（智能体操作系统）**——为真实、长期的人类留存而造，拒绝演示剧场。无论你是创作者、研究者、创业者、设计师、店主、产品经理还是开发者，你都可以和原生智能体在同一张桌面上共写、共研、沉淀判断，并在清晰的安全边界内把重复劳动放心托付出去。

---

## 为什么是 Silan —— 而不是又一个聊天套壳或 IDE 分叉

| 现有 AI 工具的断点 | Silan 的解法 |
| :--- | :--- |
| **聊完即忘，人与工具各干各的** | **共同工作现场**：挂载任意本机文件夹，在**动态笔记**（人类编辑块保护、任意历史版本时间轴与差异恢复）、**无边画布**（跨画布实时段落引用写穿）、声明式 `SurfaceSpec` 轻量工具与 **`Today`** 主窗口上直接动手——你改任意一行，Silan 读懂后顺着往下做，绝不静默覆盖你的手改。 |
| **黑盒「记忆」既查不清也删不干净** | **五作用域白盒记忆 + 内核级彻底遗忘**：按 `global / space / conversation / bot / botInSpace` 严格披露，配备 `512d Int8` 混合向量 + 中文 FTS5、三层渐进式索引、空闲期**个人 Wiki**（`≤ 5%` 日预算）与 **SEAMS 自我演化（P0–P4）**；执行**彻底遗忘**直接销毁 Ring-0 分区密钥。 |
| **要么乱动失控，要么弹窗劝退** | **放心放手，守住硬边界**：已授权范围内的可恢复改动低摩擦推进，附诚实回执与冲突安全一键撤回；真实花钱、外发邮件与不可逆外部操作严格拦在 **Ring-0 2PC 单张确认条** 前。内置零明文密钥库、Aho-Corasick 出站防泄漏防火墙与 Linux `bwrap --unshare-all` 沙箱。 |
| **强制云登录与数据围墙** | **本地优先 + 可选远程连接（Silan Connect）**：不登录账号、甚至断网时，本机工作区（`~/.silan-data`）与开放 Markdown/JSON 导出依然 100% 完整可用；需要出门跨设备续办时，可一键接入 **Silan Connect**（Clerk 账号 + Cloudflare Tunnel `relay.silan.io`）。 |
| **绑定单一模型厂商或单一编码代理** | **中立模型路由 + 可替换执行生态**：自由接入 OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter 或任意本地 OpenAI 兼容网关（`@earendil-works/pi-ai`）；内置受控 **`S2` 执行核**，并可在隔离沙箱中按需调度 **Codex / Claude Code / Pi / Antigravity ACP**。 |

---

## 沉浸体验一览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./apps/website/public/art/couture/collab.jpg" width="100%" alt="共同工作现场：动态笔记、无边画布与清晰边界" />
      <h3>一张桌面，清晰边界</h3>
      <p>
        在<strong>动态笔记</strong>里并排共写、随时对比历史版本；在<strong>无边画布</strong>里引用原文并原位写穿；把常用的计算器或清单以 <code>SurfaceSpec</code> 钉在 <strong>Today</strong> 主页。
      </p>
      <p>
        草拟与核对在本地安静完成，真正发邮件、付款或触达外部系统的最后一毫米，永远停在一张克制清晰的确认条前等你决定。
      </p>
    </td>
    <td width="50%" valign="top">
      <img src="./apps/website/public/art/couture/memory.jpg" width="100%" alt="白盒记忆与彻底遗忘" />
      <h3>随时间沉淀，也能真正翻篇</h3>
      <p>
        每次回答都清晰标注记忆出处。空闲期自动提炼语义 <code>MemCell</code>、编译<strong>个人 Wiki</strong>，并在页边留下安静的<strong>边注</strong>——绝不擅改你的正稿。
      </p>
      <p>
        事情结束时点击<strong>彻底遗忘</strong>，底层同步销毁 Ring-0 分区密钥并清扫 SQLite、WAL、FTS5 与执行轨迹中的明文痕迹（物理边界见<a href="./docs/architecture/KERNEL_LIMITS.md">内核边界说明</a>）。
      </p>
    </td>
  </tr>
</table>

---

## 30 秒上手

运行环境要求 **Node.js ≥ 24**（原生 TypeScript 剥离执行 + 内置 `node:sqlite`）。

### 方式一：通过 npm CLI 启动器安装（`@eremion/silan`）

> 新四环架构不改名直接接管 `@eremion/silan`，从 **`v2.0.0-alpha.1`** 起走 `next` 通道分发（正式版 `v2.0.0` 发布前不覆盖旧版 `1.3.1` `latest`）。详见 [docs/RELEASE.md](./docs/RELEASE.md#3-eremionsilan-npm-接管分发与-v06-跨平台发布)。

```bash
# 安装 v2 预发布通道启动器（由 release.yml 发布 v2.0.0-alpha.1 后即可直装）
npm install -g @eremion/silan@next

# 启动本机单权威守护进程 + 内置 Web 工作空间
silan daemon start --data-dir ~/.silan-data

# 可选：检测 Cloudflare Relay + Clerk + cloudflared 远程连通性
silan cloud probe
```

### 方式二：从源码直接运行与自托管

```bash
# 1. 安装根仓与前端子包依赖
npm ci
npm --prefix packages/ui ci && npm --prefix apps/web ci && npm --prefix apps/website ci

# 2. 构建正式版工作空间前端 -> apps/web/dist/
npm --prefix apps/web run build

# 3. 启动本地守护进程并托管前端（默认 http://127.0.0.1:4731）
node apps/cli/src/bin.ts daemon start --data-dir ~/.silan-data --web-dist ./apps/web/dist
```

<details>
<summary><strong>运行全仓验证与本地发行打包门禁（根仓 762 + 组件库 31 + 前端 91 + Gate v2 + 盲测）</strong></summary>

```bash
npx tsc --noEmit
npm run typecheck:contracts-browser
node scripts/generate-ui-manifest.ts --check
npm run test:boundary
npm test
npm run eval:v02
npm --prefix packages/ui run typecheck && npm --prefix packages/ui test
npm --prefix apps/web run typecheck && npm --prefix apps/web test && npm --prefix apps/web run build
npm --prefix apps/website run build

# 本地生成可复现的 @eremion/silan v2 发行包与 SHA256SUMS.txt
node scripts/build-npm-release.mjs --version 2.0.0-alpha.1 --skip-web-build
```

</details>

---

## 4 环微内核架构

全仓依赖严格受 CI 机械门禁守卫（`BOUNDARY-1..5`、`BOUNDARY-UI`、`BOUNDARY-ROUTE-NO-SQL`、`tsconfig.contracts-browser.json` 与设计系统 Gate v2）：

```mermaid
flowchart TD
    R2["Ring-2 · 轻薄端口与客户端<br/>apps/daemon · apps/cli · packages/ports (pi-ai / 4-CLI / MCP / Silan Connect) · packages/ui (177 Tokens / 37 组件) · apps/web (React 19 · 105+ 路由) · apps/website · distribution/npm (@eremion/silan)"]
    R15["Ring-1.5 · 认知与知识引擎<br/>packages/cognition (S2 Harness / SEAMS RSI P0–P4 / 流程 / 个人 Wiki / 语义提炼) · packages/memory · packages/notes · packages/secrets · packages/contracts"]
    R1["Ring-1 · 闭合编排演算（零外部依赖）<br/>packages/vm (7+1 组合子 · 非阻塞影子分流 · LowView)"]
    R0["Ring-0 · 主权微内核（零依赖 · 零业务名词）<br/>packages/kernel (V 证据 DAG 与彻底遗忘 · A 权限与 IFC · R 预算守恒 · E 2PC 副作用 · P TransducerPort ABI)"]

    R2 --> R15
    R15 --> R1
    R1 --> R0
```

- **闭合测试**：如果守住安全必须逼着 Ring-0 认识一个业务名词，就修正抽象——绝不往内核打补丁。
- **全局优雅优于单点最优**：深模块、少样板、原生 `60–240Hz` VSync 帧节奏、HTTP 路由零裸 SQL。

<details>
<summary><strong>仓库目录一览</strong></summary>

```text
silan/
├── packages/
│   ├── kernel/         # Ring-0：V/A/R/E/P 微内核（零外部依赖、零业务名词）
│   ├── vm/             # Ring-1：闭合 7+1 编排演算（零外部依赖）
│   ├── sandbox/        # Linux bwrap --unshare-all 隔离运行器与敏感挂载遮蔽
│   ├── contracts/      # 浏览器安全 @silan/contracts（Zod v4、128 个 WS 事件、SEAMS、Silan Connect）
│   ├── secrets/        # 零明文密钥库与 Aho-Corasick 出站泄漏防火墙
│   ├── memory/         # 5 作用域记忆、512d Int8 混合检索、三层索引与分区彻底遗忘
│   ├── notes/          # 动态笔记、历史版本时间轴、跨画布实时段落引用写穿、Today 与 Wiki 块
│   ├── cognition/      # S2 Harness v2、MemCell 语义提炼、个人 Wiki、流程、SEAMS P0–P4
│   ├── ports/          # pi-ai 路由、4-CLI 交接、邮件/日历/MCP、ASR、节点/中继、Silan Connect
│   └── ui/             # 七层纯展示 @silan/ui（177 Tokens / 37 组件 / 6 Logo，Gate v2 守卫）
├── apps/
│   ├── daemon/         # 单权威本地守护进程（HTTP + WS + SSE + 单源静态 SPA 托管）
│   ├── cli/            # 无头 CLI（silan space/chat/note/cloud/daemon/tui）
│   ├── web/            # React 19 + Vite 8 主工作空间（零视觉降级拆包构建 -> apps/web/dist/）
│   └── website/        # 双语官网（silan.io / silan.io/en）
├── distribution/
│   └── npm/            # 零依赖 @eremion/silan npm 启动器（SHA-256 强制验签引导）
├── config/             # 可热更新 S2 Markdown 提示词、软策略与模型目录
├── evals/              # 确定性认知与 S2 Harness 实战韧性评测基准
├── tests/              # 145 套测试：内核、安全、模糊、边界、Gate v2、Silan Connect 与发行验证
└── docs/               # 产品方向、架构规范、品牌与设计系统工程契约
```

</details>

---

## 当前真实基线与 `v0.6` 路线

我们严格区分**自动化实测事实**与**长周期日用里程碑**，详见 [NOW.md](./docs/product/NOW.md) 与 [JOURNEYS.md](./docs/product/JOURNEYS.md)：

- **已合拢并通过验收（`v0.5.9` 主干基线）**：
  - 根仓 **762/762** 测试（145 套）+ **`eval:v02`** 止损盲测 + **`@silan/ui` 31/31** + **`@silan/web` 91/91** + **`@silan/website`** 双语构建 + **Gate v2**（`177` Tokens / `37` 组件 / `6` Logo）全绿。
  - 全栈落地 **记忆与 SEAMS P0–P4**、**笔记任意历史版本时间轴**、**跨画布实时段落写穿**、**主权持久化执行策略热开关**、**Ring-2 可选 Silan Connect**（`relay.silan.io` + `clerk.silan.io` + `cloudflared` + `WelcomeView` 云凭据免手贴登录）、零画质降级首屏拆包，以及 **`@eremion/silan` v2** npm 自动发行流水线。
- **下一站 `v0.6` 日用发行版**（[演进路线](./docs/architecture/ROADMAP.md#direction-review)）：
  - `Tauri v2` 桌面原生薄壳（`F-09.01`）、浏览器剪藏扩展（`F-03.05`）、多平台安装包与自动回滚（`F-09.03`）、Android `silan-ime` M5 真机配对（`F-04.02`–`F-04.04`）、`app.silan.io` 切流与连续 14 天真模型主力日用（`F-09.04`）。

---

## 核心文档导航

| 主题 | 核心文档 |
| :--- | :--- |
| **产品与愿景** | [产品方向](./docs/PRODUCT_DIRECTION.md) · [当前可用与限制（NOW）](./docs/product/NOW.md) · [用户旅程](./docs/product/JOURNEYS.md) · [PRODUCT.md](./PRODUCT.md) |
| **架构与安全** | [AGENTS.md](./AGENTS.md) · [ARCHITECTURE.md](./docs/architecture/ARCHITECTURE.md) · [KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) · [KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) · [SECURITY.md](./SECURITY.md) |
| **设计与研发** | [DESIGN.md](./DESIGN.md) · [DESIGN_SYSTEM.md](./docs/design/DESIGN_SYSTEM.md) · [BRAND_GUIDELINES.md](./docs/brand/BRAND_GUIDELINES.md) · [TECH_STACK.md](./docs/architecture/TECH_STACK.md) · [DEV_WORKFLOW.md](./docs/DEV_WORKFLOW.md) |
| **路线与发布** | [ROADMAP.md](./docs/architecture/ROADMAP.md) · [FEATURE_MAP.md](./docs/architecture/FEATURE_MAP.md) · [MEMORY_RSI_PLAN.md](./docs/architecture/MEMORY_RSI_PLAN.md) · [RELEASE.md](./docs/RELEASE.md) |

---

<div align="center">
  <img src="./apps/website/public/art/couture/closing.jpg" width="100%" alt="Silan，暂且这么叫你。" />
  <br /><br />
  <p><em>「Silan，暂且这么叫你。」 — Silan, as I will call you for now.</em></p>
</div>

## 开源协议与商标保留

- **源代码协议**：本项目源代码采用 [**Apache License, Version 2.0**](./LICENSE) 开源。
- **商标与品牌保留**：依据 Apache License 2.0 第 6 条及 [**NOTICE**](./NOTICE) 声明，**「Silan / 思兰」**名称、品牌标语以及**「四分之一液态玻璃勿忘我」**（Canon C-B）视觉标识与品牌资产的商标权归作者（`Lev Nyo / K1ym`）保留。欢迎在 Apache-2.0 协议下自由 Fork、二次开发与自托管，但修改后的发行版、云服务或衍生产品须使用独立的名称与品牌视觉标识。
