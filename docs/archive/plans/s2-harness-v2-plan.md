# Silan `S2` Harness v2 专项升级实施方案

> **状态**：Phase 1 方案草案（已完整融合 Lev 补充核心目标 #11：Prompt 与 Loop 策略外置化 + 安全热更新；待独立跨模型 Plan Review `VERDICT: APPROVE` 及 Lev 批准后按波次启动实施；当前 `0` 实现代码修改）。
> **工作分支**：`feat/s2-harness-v2`（基于 `origin/main` `1572ebd` 独立 worktree）。
> **调研依据**：[`docs/research/s2-harness-v2-research.md`](../research/s2-harness-v2-research.md)、[`docs/research/v0.5-research.md`](../research/v0.5-research.md)、[`docs/architecture/TECH_STACK.md`](../../architecture/TECH_STACK.md)、[`docs/brand/BRAND_GUIDELINES.md`](../../brand/BRAND_GUIDELINES.md) §5。

---

## 0. 三行任务简报（3-Line Brief）

- **单一具体目标**：在 100% 保留 Silan Ring-0/1 安全闭环（能力单调收紧、燃料守恒、规则翻转 `< 200ms` 熔断、2PC 原子多文件+动态笔记共改与一键撤回、真 `bwrap --unshare-all` 沙箱、0 字节**彻底遗忘**与零开发者中心主义）前提下，通过 **4 个独立小波（每波 `<= 2,700 LOC`）** 完成 **11 大核心靶点** 升级——涵盖可组合分段保缓存 System Prompt、外置化 Prompt 与数据化 Loop Policy 安全热更新（Hot-Reload）、路由纠偏、双层循环 Steering/Follow-Up、截断防御、实时进度流、单步重试与超窗防活锁压缩、插件化钩子与 Space MCP 并入、加密轨迹持久化与审批原地续跑、三大重度工具实战升级及 `--live` 真实大模型基准。
- **明确非目标（Non-Goals）**：
  1. **0 改动冻结层**：严禁修改 `packages/kernel/src/**`、`packages/vm/src/**`、根 `AGENTS.md`、`apps/web/**`、`docs/design/**`；且**不修改 `packages/contracts/src/runtime.ts` 中的 `DAEMON_EVENT_TYPES`**（因 `apps/web/tests/perf-and-bugs.test.ts` 锁步校验 `DAEMON_EVENT_TYPES.length`，本后端专班严守 0 前端改动）；
  2. **0 新增外部 npm 依赖**：不安装任何新 npm 包，不引入 `@anthropic-ai/claude-agent-sdk` 或非宽松协议依赖，不用 `pi-coding-agent` 替代 `S2` 编排核；
  3. **0 触碰现网与主分支**：严禁触碰 `http://10.144.144.1:4731`、`/home/ubuntu/.silan-data`、主仓 `apps/web/dist`，严禁合并 `main` 或 `git push`；
  4. **不做前端 UI 改造**：前端可选契约增量（含延后新增的 5 个专用 WS `DaemonEventType`）仅沉淀为 §6 契约清单，交由后续前端集成阶段按需承接。
- **全绿门禁与真实端到端验证路径**：
  - 静态与边界门禁：`npx tsc --noEmit && npm run test:boundary && node --test tests/brand-boundary.test.ts`；
  - 单元与集成回归：`node --test tests/v05-waveE1-s2.test.ts tests/s2-v2-wave*.test.ts tests/v02-model-port.test.ts tests/v04-web-live-w3.test.ts && npm run eval:v02`；
  - 真实端到端验证：离线 23 项（15 三领域 + 8 抗摔打与热更新）基准 `node evals/v0.5-s2-benchmark/run.ts` + 真实大模型实战基准 `node evals/v0.5-s2-benchmark/run.ts --live --provider <p> --model <m>`。

---

## 1. 架构不变量、Build vs. Adopt 与热文件拆解预算

### 1.1 硬边界与分层约束（`BOUNDARY-1..5`）

| 约束 | 强制要求 | 本方案保障机制 |
| :--- | :--- | :--- |
| **`BOUNDARY-1`** | `packages/*/src` 与 `apps/*/src` 全文件 `<= 600 LOC` | 所有新增能力拆入高内聚独立模块；现有 6 个 526–593 行热文件仅做薄接入并反哺抽离逻辑，目标均控制在 `<= 560 LOC`（详见 §1.3）。 |
| **`BOUNDARY-2`** | Ring-0 零业务词；零禁用依赖 | 冻结层 0 修改；0 新增 npm 包。 |
| **`BOUNDARY-3`** | 严格单向 DAG（`kernel 0 → vm 1 → contracts 2 → secrets 3 → memory 4 → notes 5 → cognition 6 → ports/sandbox 7 → daemon 8 → cli 9`）；`cognition` 零 `fs/http/child_process` | `packages/cognition/src/s2-*.ts` 纯内存/抽象 Port，绝不导入 `node:fs`/`child_process`/`@earendil-works/pi-ai`；`pi-ai` 仅限 `packages/ports`；Prompt/Policy 文件读取与 `fs.watch` 热加载严格收口在 Rank-8 `apps/daemon/src/s2-asset-loader.ts`；`packages/ports` 与 `packages/sandbox`（同 Rank 7）绝不互导，由 `apps/daemon` 装配。 |
| **`BOUNDARY-4`** | `packages/contracts/src` 领域中性，零硬编码构建命令 | 新增 Schema 全为领域中性原语（`space_instructions`、`S2SoftHarnessPolicySchema`、`edits`/`lineEdits`、`roBindMounts`、`steer`/`follow_up`、`mcp__` 插件描述）。 |
| **`BOUNDARY-5`** | 计划与客户端零禁用旧术语 | 严格采用规范术语（**动态笔记 / 待确认 / 记忆引用 / 隐私与权限 / 协作者 / 流程 / 彻底遗忘 / 边注 / 模型路由**；运行态 **思考中 / 处理中 / 等待确认 / 已完成 / 未完成**），通过 `node --test tests/brand-boundary.test.ts` 机械校验。 |

### 1.2 Build vs. Adopt 矩阵（Anti-Hand-Rolling Gate）

| 非平凡技术关切 | 选型方案 | 许可证 / 来源 | 决策 | 边界与豁免说明 |
| :--- | :--- | :--- | :---: | :--- |
| 增量 `SystemMessage`（`sections`、`toolsAdded`/`toolsRemoved`）与厂商适配 | `@earendil-works/pi-ai@1.10.0`（`normalizeContext`, `getCurrentSystemMessage`, `getCurrentTools`, `getToolStateChanges`, `getSystemMessageText`, `resolveTranscript`, `resolveTranscriptTools`） | **MIT**（已安装） | **Adopt** | 封装在 `packages/ports/src/model/model-transcript.ts`，绝不手写各厂商系统消息折叠/工具增量协议。 |
| 上下文超窗、可恢复截断与瞬态错误重试分类 | `@earendil-works/pi-ai@1.10.0`（`isContextOverflow`, `isRecoverableLength`, `isRetryableAssistantError`, `retryDelayMs`） | **MIT**（已安装） | **Adopt** | 接入 `packages/ports/src/executor/s2-adapter-helpers.ts`，覆盖 18+ 厂商超窗与 60+ 断流模式。 |
| Unified Diff 预览 | `diff@9.0.0`（`createTwoFilesPatch`） | **BSD-3-Clause**（已安装） | **Adopt** | 复用在 `s2-coedit-saga.ts`，全文件与局部 patch 共用。 |
| 外置 Prompt / Policy 解析、Schema 校验与文件监听 | Node.js 原生 `JSON.parse` + `fs.watch` + `zod@4.6.7` | Node `v26.15.1` + **MIT** | **Adopt** | 采用纯 JSON + 纯 Markdown 资产格式，避免引入 YAML/TOML/watcher 外部依赖或手写 frontmatter 解析器。 |
| 文件路径 Glob 匹配 | Node.js 原生 `node:path` `matchesGlob` | Node `v26.15.1` 内置 | **Adopt** | 用于 `doc_search` 纯 Node 回退路径过滤与忽略目录匹配，零手写 glob 解析器。 |
| 高速有界文件内容检索 | Host `rg`（`ripgrep 15.1.0` `--no-config --json --no-follow`）+ 纯 Node 流式回退（`PathGuard` + `regex-guard.ts`） | **MIT/Unlicense**（宿主机已验证 `/usr/bin/rg`） | **Adopt + Fallback** | 避免扫描 200 文件上限；逐命中行强制过 `PathGuard`（硬链/符号链/敏感段拦截）。 |
| 外部 MCP 工具发现与 2PC 调用 | `@modelcontextprotocol/sdk@1.32.3` + 现有 `McpConnectorManager` | **MIT**（已安装） | **Adopt** | 复用现有 `(connectorId, spaceId)` 隔离、`classifyMcpToolCall`、SSRF 防护与 Ring-0 2PC。 |
| `S2` 双层循环、中间件、分段 Prompt 组装、软策略合并、压缩与防活锁、局部 Patch 解析、加密轨迹持久化 | `packages/cognition/src/s2-*.ts` + `apps/daemon/src/s2-*.ts` | Clean-room over frozen Ring-0/1 | **Build（批准豁免）** | 必须运行在 frozen Ring-1 `packages/vm`（`handleTighten`/`loopBounded`/`parReduce`/`invoke`）与 Space KEK 加密存储闭环内，避免外部黑盒循环逃逸安全约束。 |

### 1.3 热文件 LOC 预算治理（预防 `BOUNDARY-1` 越界）

| 现有热文件 | 当前 LOC | 升级后策略 | 目标 LOC |
| :--- | :-: | :--- | :-: |
| `apps/daemon/src/routes.ts` | `599` | **0 行新增**：W1 `registerS2AssetRoutes` 与 W2 `registerS2ControlRoutes` 均由 `apps/daemon/src/routes-s2.ts`（`305` LOC）的 `registerS2Routes` 内部委托注册 | `599`（不改动） |
| `apps/daemon/src/index.ts` | `597` | 将 S2 资产热加载初始化/关闭与多类活跃 Run 统一停机清理抽离至 `s2-asset-loader.ts`（`createS2AssetRegistry` + `abortAllActiveDaemonRuns`），净减行数 | `<= 580` |
| `packages/ports/src/model/model-port.ts` | `593` | 将增量 `SystemMessage` / `TranscriptContext` 构造、`estInputTokens` 计算与终态错误封装抽至 `model-transcript.ts` | `<= 550` |
| `apps/daemon/src/s2-saga-backend.ts` | `592` | W3 将 `purgeBotOwnedSpaceS2Artifacts` 整体迁至 `s2-trajectory-store.ts`（本文件保留 1 行 re-export，净减 ~30 LOC），为 W4 局部 patch 预留充足余量 | `<= 565` |
| `apps/daemon/src/routes-runtime.ts` | `583` | 仅调用 `buildRuntimeS2PromptAndPolicy`（位于 `s2-asset-loader.ts`）与历史轨迹水合（位于 `s2-trajectory-store.ts`），把内联拼装改为 1 行委托 | `<= 575` |
| `packages/cognition/src/s2-kernel.ts` | `566` | 抽离工具管线至 `s2-middleware.ts`、截断/重试/超窗至 `s2-recovery.ts`、Steering/Follow-Up 至 `s2-steering.ts`、默认策略合并至 `s2-policy.ts` | `<= 450` |
| `apps/daemon/src/s2-tool-backend.ts` | `533` | `doc_search` 抽至 `s2-doc-search.ts`，MCP 工具插件抽至 `s2-mcp-plugin.ts`，沙箱挂盘收集抽至小辅助函数 | `<= 470` |
| `packages/ports/src/executor/s2-adapter.ts` | `526` | 将实时事件转发、重试/超窗分类、toolCall ID 归一化与历史映射抽至 `s2-adapter-helpers.ts` | `<= 460` |

---

## 2. 11 大核心靶点 × 4 小波总映射表

| 波次 | 覆盖靶点 | 预估净增代码 LOC | 独立可验收里程碑 | 审查轮次预算 |
| :---: | :--- | :---: | :--- | :---: |
| **Wave S2-W1** | **#11** 外置 Prompt 资产包 + 结构化 Harness Policy + 原子安全热更新引擎（Run-Scoped 快照锁、自动回滚、硬安全顶盖）<br>**#1** 分段保缓存 System Prompt<br>**#2** 修复 `lightweight` 误裁 + 循环内 `activate_tools`<br>**#4** `stopReason === "length"` 截断防御<br>**#5** 真实时 `tool_start`/`tool_update`/`tool_end` 流 | `~2,400–2,750` | Prompt 与策略彻底外置且无重启安全热更新（改坏自动回滚、进行中 Run 锁定 `promptBundleHash` 保缓存）；短句不再误裁工具；截断 toolCall 零误执行；SSE 毫秒级推送工具生命周期 | `1–2` 轮 |
| **Wave S2-W2** | **#3** 双层循环（运行中软插话 Steering + 结束追问 Follow-Up）<br>**#6** 单步瞬态自动重试 + 对话历史级压缩（消费外置 `compaction*.md` 与热更新策略）+ 超窗自动续跑（含防自诱活锁） | `~2,000–2,450` | 多步中途可安全插话纠偏；第 5 步 `503`/断流自动原步恢复不丢前 4 步；超窗自动摘要保留已读/已改文件清单且单轮防活锁 | `1–2` 轮 |
| **Wave S2-W3** | **#8** 统一插件化 `S2Middleware`/`S2ToolRegistry` + Space 外部 MCP 并入 `S2`<br>**#7** 加密持久化 `S2` 轨迹与 `ToolResultVault` + 人类审批后原地续跑（True Resume，绑定原 `promptBundleHash`/`policyHash`） | `~2,200–2,650` | Space MCP 工具在 Ring-0/1 能力上限内原生参与 `S2`（写工具自动 2PC 暂停）；审批**待确认**后可无缝回填结果续跑完剩余步骤；跨轮 `recall_evidence` 与 0 字节**彻底遗忘**全通 | `1–2` 轮 |
| **Wave S2-W4** | **#9** `sandbox_compute` `--ro-bind` 只读挂盘 + `files_patch_batch` 精准局部 patch + `doc_search` `rg`/正则/glob 升级（全部参数消费热更新 Policy）<br>**#10** 离线 23 项抗摔打/热更新基准 + `--live` 真实大模型基准 | `~2,000–2,500` | 10MB CSV 直接 `--ro-bind` 只读 `bwrap` 复算；大文件精准局部替换 + 2PC 一键撤回；毫秒级 `doc_search`；真实大模型 `--live` 实战跑分报告 | `1–2` 轮 |

---

## 3. 分波详细设计（含精确契约、代码锚点与安全不变量）

### Wave S2-W1：外置 Prompt/Policy 安全热更新基座 + 分段 Prompt + 路由纠偏 + 截断防御 + 实时流

#### W1.1 靶点 #11：Prompt 与 Loop 策略彻底解耦 + 安全热更新（Hot-Reload）
- **新增契约 `packages/contracts/src/v05-s2-policy.ts`（`<= 210 LOC`）**：
  - 明确区分 **Hard Kernel Ceilings（硬安全顶盖，代码不可覆盖常量）** 与 **Soft Harness Policy（可热调软策略）**：
    ```ts
    export const S2_HARD_KERNEL_CEILINGS = Object.freeze({
      absoluteMaxToolSteps: 48,
      absoluteMaxFollowUpTurns: 8,
      absoluteMaxVmFuel: 1024,
      absoluteMaxConsecutiveLengthTruncations: 4,
      absoluteMaxRetries: 5,
      absoluteMaxRetryDelayMs: 30_000,
      absoluteMaxOverflowRecoveryPerRun: 2,
      absoluteMaxDocReadLines: 400,
      absoluteMaxDocSearchLimit: 100,
      absoluteMaxDocSearchTimeoutMs: 15_000,
      absoluteMaxSandboxTimeoutMs: 30_000,
      absoluteMaxSandboxStdinBytes: 256 * 1024,
      absoluteMaxCoEditTargets: 10,
      absoluteMaxPromptFileBytes: 64 * 1024,
      absoluteMaxPromptBundleBytes: 256 * 1024,
      absoluteMaxPolicyFileBytes: 32 * 1024,
    });
    ```
  - 定义严格 `.strict()` Zod 校验的 `S2SoftHarnessPolicySchema`（所有嵌套对象均 `.strict()`、数值 `.max(...)` 严格 `<= S2_HARD_KERNEL_CEILINGS`，且带跨字段 `.superRefine` 校验：`folding.targetTokens <= folding.softInlineTokenCeiling`、`retry.baseDelayMs <= retry.maxDelayMs`、`tools.docReadDefaultLines <= tools.docReadMaxLines`、`tools.docSearchDefaultLimit <= tools.docSearchMaxLimit`；严禁出现跳过 2PC、放宽费用上限、关闭沙箱或泄漏防火墙的开关）：
    - `schemaVersion: z.literal(1)`
    - `loop`: `{ maxToolSteps (default 12), maxFollowUpTurns (4), maxConsecutiveLengthTruncations (2), steeringMode ("all"|"one-at-a-time", default "all"), followUpMode ("all"|"one-at-a-time", default "all") }`
    - `folding`: `{ chunkSteps (4), softInlineTokenCeiling (6000), targetTokens (2400) }`
    - `retry`: `{ enabled (true), maxRetries (3), baseDelayMs (1000), maxDelayMs (15000), jitterRatio (0.15) }`
    - `compaction`: `{ enabled (true), reserveTokensRatio (0.2), reserveTokensCap (16384), keepRecentTokensRatio (0.25), keepRecentTokensCap (20000), maxOverflowRecoveryPerRun (1), livelockRepeatThreshold (2) }`
    - `routing`: `{ lightweightToolBudgetTokens (1500), deferMcpToolThreshold (6), deferMcpSchemaTokenCeiling (1200) }`
    - `tools`: `{ docReadDefaultLines (120), docReadMaxLines (200), docSearchDefaultLimit (20), docSearchMaxLimit (100), docSearchTimeoutMs (5000), sandboxDefaultTimeoutMs (8000), sandboxMountReadOnlyDefault (true) }`
    - `scopedOverrides?: { bySpaceId?: Record<string, S2SoftHarnessPolicyOverride>; byBotId?: Record<string, S2SoftHarnessPolicyOverride>; byPlaybookId?: Record<string, S2SoftHarnessPolicyOverride> }`（仅全局 `<dataDir>/harness-policy.json` 可选携带，实现零 SQLite 迁移的 Space/协作者/流程热覆写）。
  - 定义严格 `.strict()` 的 `S2SoftHarnessPolicyOverrideSchema`（全可选嵌套覆写 Schema，任何未知字段或越界字段直接拒绝）：
    - 5 层零迁移覆写链：`default (config/s2/harness-policy.json)` → `global (<dataDir>/harness-policy.json)` → `space (space.capabilities.harnessPolicyOverride + global.scopedOverrides.bySpaceId[spaceId])` → `bot (global.scopedOverrides.byBotId[botId])` → `playbook (PlaybookStepV2.harnessPolicyOverride 存于既有 steps_json + global.scopedOverrides.byPlaybookId[playbookId])` → 可选单步请求覆写；
    - 同步将 `packages/cognition/src/s2-aci.ts` 内各工具参数 Zod `.max(...)` 放宽至与 `S2_HARD_KERNEL_CEILINGS` 对齐（`doc_read_window.maxLines <= 400`、`doc_search.limit <= 100`、`sandbox_compute.timeoutMs <= 30_000`），运行时再按锁定后的 `policy.tools.*` 动态收口，避免合法热调参数被 `validateS2ToolArgs` 误杀；
    - 同步更新 `s2-kernel.ts` Ring-1 VM 燃料计算为 `Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxVmFuel, Math.max(64, (maxToolSteps + maxFollowUpTurns) * 20))`，确保高步数/追问/并发只读步骤不被过小燃料提前饿死。
  - 定义 `S2PromptBundleSchema`：
    - `schemaVersion: z.literal(1)`
    - `systemPreamble: string`（领域中性核心身份提示）
    - `toolPrompts: Record<string, { snippet: string; guidelines: string[]; description?: string }>`（所有 `S2` 内置工具的提示片段与行为指南）
    - `compaction: { systemPrompt: string; initialPrompt: string; updatePrompt: string }`（历史摘要模板）
    - `templates: { cleanroomReview?: string; collaborationFraming?: string; reflectionGuidance?: string; rewriteAssist?: string; noToolContinuation?: string }`（外置洁净室/协作/反思/改写/无工具续跑模板，使用纯 `{{placeholder}}` 白名单替换，严禁代码执行）。
- **版本化随仓默认资产目录 `config/s2/`（纯 JSON + 纯 Markdown，零新增解析依赖）**：
  - `config/s2/harness-policy.json`
  - `config/s2/prompts/manifest.json`
  - `config/s2/prompts/system-preamble.md`
  - `config/s2/prompts/tools.json`
  - `config/s2/prompts/compaction.md`、`config/s2/prompts/compaction-update.md`
  - `config/s2/prompts/templates/{cleanroom-review,collaboration-framing,reflection-guidance,rewrite-assist,no-tool-continuation}.md`
- **Ring-1.5 纯策略合并器 `packages/cognition/src/s2-policy.ts`（`<= 160 LOC`，零 I/O）**：
  - 提供内置兜底默认常量（保障离线纯单测无需磁盘文件）、`mergeS2HarnessPolicy(base, ...overrides)`（按 `default → global → space → bot → playbook` 深合并并在合并后强制再走一遍完整 `S2SoftHarnessPolicySchema.parse()` 复核跨字段不变量与 `S2_HARD_KERNEL_CEILINGS`）、`computePromptBundleHash(bundle)` 与 `computePolicyHash(policy)`（规范 JSON SHA-256）、`renderSafePromptTemplate(template, vars)`（使用回调函数 `template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m))`，彻底杜绝价格如 `$128` 或 `$&`/`$$` 被 `RegExp` 替换符误解析）。
- **Rank-8 原子安全热更新资产管理器 `apps/daemon/src/s2-asset-loader.ts`（`<= 290 LOC`）+ 控制端点 `apps/daemon/src/routes-s2-assets.ts`（`<= 140 LOC`，由 `routes-s2.ts` 注册，零修改 `routes.ts`）**：
  - **三层覆盖加载**：随仓 `config/s2/` 默认层 → `<dataDir>/prompts/` & `<dataDir>/harness-policy.json` 全局覆盖层（缺失文件无缝继承默认层）；
  - **加载期安全门禁（每份候选快照必须 100% 通过）**：
    1. **零 TOCTOU 反链接与体量校验**：所有覆盖文件均通过 `openSync(filePath, O_RDONLY | O_NOFOLLOW)` 打开句柄后再对 `fd` 执行 `fstatSync(fd)`，校验 `stat.isFile()`、`stat.nlink === 1`（拒硬链）、`stat.size <= ceiling`（单文件 `<= 64 KiB`、总包 `<= 256 KiB`），杜绝 `lstat`→`readFile` 竞态；
    2. Zod `.strict()` Schema + 跨字段 `.superRefine` + `S2_HARD_KERNEL_CEILINGS` 校验；
    3. **缓存安全门禁**：对 `systemPreamble` 及全部 `toolPrompts[k].{snippet, guidelines}` 强制调用 `assertStaticPrefixCacheSafe`，拦截任何分钟/秒级时间戳（防止一次误编辑击穿全量 Prompt Cache）；
    4. **密钥防泄漏门禁**：对全部文本字段调用 `PreSendSecretScanner`（`getPatternOnlySecretScanner()` + 活跃 Vault scanner），禁止把密钥写入外置 Prompt 模板，错误诊断 0 明文回显；
    5. **原子快照切换与自动回退**：全部通过才原子替换不可变 `Object.freeze(activeSnapshot)`，更新 `versionSeq`、`promptBundleHash`、`policyHash`，并记入 Ring-0 审计记录（不改动 `DAEMON_EVENT_TYPES`）；**任何一步校验失败则保留上一有效快照不动**，记录脱敏 `lastReloadError`！
  - **防竞态双触发机制**：
    - **目录级 `fs.watch`（防 Linux `inotify` 原子 `rename` 丢 inode）**：监听 `<dataDir>`（按文件名过滤 `harness-policy.json`）与 `<dataDir>/prompts`（及 `templates/`）目录而非单文件 inode，150ms 去抖；`watchS2Assets?: boolean` 可配，`daemon.close()` 严格关闭全部 watcher；
    - **进程内异步互斥锁**：`fs.watch` 回调、`POST /api/settings/s2-assets/reload`、`PUT /api/settings/s2-policy` 全部经同一 `reloadMutex` 串行化，杜绝并发覆盖竞态；
    - 显式人类受控 HTTP 端点（均严格校验 `isUnrestrictedHuman(auth)`，非人类返回 `403 SovereignGateDenied`）：
      - `GET /api/settings/s2-assets`（返回当前生效 `promptBundleHash`、`policyHash`、`versionSeq`、`policy`、各槽位来源与 `lastReloadError`）；
      - `POST /api/settings/s2-assets/reload`（同步执行一次完整加载校验与原子切换，返回 `{ ok, reloaded, promptBundleHash, policyHash, error? }`）；
      - `PUT /api/settings/s2-policy`（先经 Zod `.strict()` + 跨字段 + Hard Ceiling 校验，再用 `0600` 临时文件 + `fsync` + `rename` 原子写入 `<dataDir>/harness-policy.json` 并立即热生效）。
  - **Run-Scoped 不可变快照锁**：每次回合启动时仅调用一次 `deps.s2AssetRegistry.getSnapshot()`，将锁定后的 `{ promptBundleHash, policyHash, prompts, policy }` 透传给整个 `runS2ExecutionLoop` 并记入 `S2ExecutionTrace`（`packages/contracts/src/v05-s2.ts` 新增可选字段 `promptBundleHash?: Sha256HexSchema`, `policyHash?: Sha256HexSchema`）。**运行期间的热更新绝不中途改写活跃 Run 的系统提示前缀，仅对下一新回合生效！**
  - **既有常量与外置模板平滑接入**：`runtime-tools.ts:36-42` 的 `STATIC_SILAN_SYSTEM_PREFIX` 保持导出（与 `config/s2/prompts/system-preamble.md` 同源并经 `assertStaticPrefixCacheSafe` 验证，保障 `eval:v02` 与既有测试 100% 绿）；`isolated-runner.ts:123`、`routes-sovereignty.ts:422`、`runtime-single-turn-fallback.ts:73` 支持注入热更新模板槽位。

#### W1.2 靶点 #1：可组合、保缓存分段 System Prompt
- **新增 `packages/cognition/src/s2-prompt.ts`（`<= 240 LOC`，纯函数，消费 `S2PromptBundle`）**：
  - 构建具名有序分段（段名严格匹配 `/^[a-z][a-z0-9_-]*$/`）：
    1. `preamble`（来自外置 `prompts.systemPreamble`，领域中性，严禁开发中心主义）；
    2. `tools`（按**当前已激活工具**从 `prompts.toolPrompts` 动态拼装 `snippet`；若有延迟未挂载的授权工具，附简明名称清单并提示调用 `activate_tools`）；
    3. `rules`（去重聚合当前激活工具的 `guidelines` + 额外 `promptGuidelines`）；
    4. `model`（可选：`You are powered by <modelId> (provider: <provider>).`）；
    5. `workspace`（只读 Space 摘要：Space 名称、挂载目录计数与可用能力开关，零易变时间戳，**在回合启动时读取一次并随 `assetSnapshot` 冻结**）；
    6. `space_instructions`（可选，置于系统静态前缀段之后以防用户改动击穿系统级 KV 前缀：来自 `space.description`、`space.capabilities.customInstructions`，及 Space 挂载目录顶层指导文件——由 daemon 经 `PlainFolderPort` + `PathGuard` **仅在回合启动时安全只读一次并冻结进 Run-Scoped 快照**，杜绝中途 `files_patch_batch` 改写 `SILAN.md` 造成步骤间缓存漂移；单文件 `<= 16 KiB`，强制经过 `OutputRedactor` + `scrubSecretPatterns` 脱敏与 `assertOutboundPromptClean` 密钥扫描；默认按序检查通用文件 `SILAN.md`、`INSTRUCTIONS.md`，亦兼容 `AGENTS.md` 或 `space.capabilities.instructionFiles`；允许人类自然文本如“营业时间 09:00-21:00”，不因用户内容触发 `StaticPrefixCacheViolation` 阻断回合）；
    7. 自定义扩展段（不可覆盖 `preamble`）。
  - 导出 `diffSystemPromptSections(previous, current)`（仅产出变更/移除段 patch）与 `renderS2SystemPrompt(sections)`。
- **新增 `packages/ports/src/model/model-transcript.ts`（`<= 230 LOC`）**：
  - 扩展 `ModelTurnMessage`（`packages/ports/src/model/types.ts:16-35`）增量支持 `role: "system"`（含 `sections?: Record<string, string | null>`, `toolsAdded?: readonly TurnToolDefinition[]`, `toolsRemoved?: ReadonlyArray<{ name: string }>`）；
  - 扩展 `ModelTurnRequest`（`packages/ports/src/model/types.ts:37-62`）增量支持 `staticSystemSections?: Record<string, string>`（对系统静态前缀段 `preamble`/`tools`/`rules`/`model` 强制 `assertStaticPrefixCacheSafe` 校验；`workspace` 与 `space_instructions` 排在系统前缀段之后不因自然钟点文本误杀，但全部段统一纳入 `assertOutboundPromptClean` 扫描）；
  - **严防 `pi-ai` `normalizeContext` 双 `SystemMessage` 陷阱与预算低估**：当启用分段 `staticSystemSections` / 转录本 `SystemMessage` 时，传给 `models.streamSimple` 的 `Context` 严格置 `systemPrompt: undefined, tools: undefined`，由 `context.messages[0]` 作为唯一首条 `SystemMessage { role: "system", content: "", sections, toolsAdded }`，并原样透传后续步的增量 `role: "system"`（避免 `normalizeContext` 重复前置第二条系统消息并误触 `findLastNonAdditiveToolChange`）；同时在 `model-port.ts` 经 `model-transcript.ts` 将 `getCurrentSystemPrompt(messages)` 与 `getCurrentTools(messages)` 的 schema token 完整计入 `estInputTokens`，确保调用前保守费用预扣准确无遗漏。

#### W1.3 靶点 #2：彻底修复 `lightweight` 误裁 + 循环内按需保缓存展开工具
- **精准修复 `packages/ports/src/model/turn-routing.ts:54-77`**：
  - **放宽 `GREETING_OR_ACK_RX` 支持 1–3 段纯寒暄/确认组合**（用 `[,，!！.。?？~～\s]+` 连接并严守 `^...$` 锚定，既匹配 `"你好"`、`"hi"`、`"收到"`、`"thanks!"`，也显式匹配 `"ok, thanks!"`、`"好的，谢谢！"`，严格守住 `eval:v02` Group 4、`tests/v02-model-port.test.ts:109-125`、`tests/v04-web-live-w3.test.ts:529-531` 的 `< 1500t` 红线）；
  - **删除第 72–75 行的 `length <= 40 && wordCount <= 8` 短句误裁逻辑**：所有含非寒暄/确认词的自然语言输入（如 `"算下本月毛利"`、`"把第三章开头改一下"`、`"ok, update my notes"`）一律归为 `"heavyweight"`，拥有完整能力集。
- **双集合解耦 + 循环内 `activate_tools` 增量声明**：
  - `S2` 严格区分 **`authorizedTools`**（经 Ring-0/Bot 能力上限与 `toolWhitelist` 过滤后的完整合法集，绝不受 `lightweight` 裁剪）与 **`initialMountedToolNames`**（首步实际挂载 Schema 集）；
  - 当存在已授权但暂未挂载的延迟工具（如显式 `explicitWeight: "lightweight"`、或外部 MCP 工具超出 `policy.routing.deferMcpToolThreshold`）时，挂载轻量内置工具 **`activate_tools`**（`tier: "core"`, `effectClass: "pure_read"`, `requiredRight: "ReadPlain"`, `< 100` tokens）；
  - 模型调用 `activate_tools({ toolNames })` 时，仅允许展开 `authorizedTools` 内工具（未授权返回 `blocked`，绝不提权），随后在下一步模型调用前通过 `declareToolChanges` + `diffSystemPromptSections` 追加一条增量 `role: "system"` 消息（`toolsAdded` + 更新后的 `tools`/`rules` 段），在不破坏首条前缀缓存的前提下完成动态展开！
  - 修复 `apps/daemon/src/executor-turn-bridge.ts:361`、`routes-runtime.ts:519-546` 与 `routes-bot-turn.ts:401-440`：区分传入 `authorizedToolNames` 与 `initialMountedToolNames`，且下游 `allowedToolNames` 取完整 `authorizedTools`（含 `activate_tools`），杜绝动态激活的工具调用被 SSE 管线或 `modelResult.toolCalls` 静默剥离！

#### W1.4 靶点 #4：`stopReason === "length"` 截断工具参数防御
- 当 `modelOut.value.stopReason === "length"` 且 `rawCalls.length > 0` 时：
  1. **严禁执行任何 `toolCall`**（不调用任何 backend、零副作用）；
  2. 将该 `assistant` 消息记入 `state.history`，对每个被截断的 `call` 实时 emit `tool_start` + `tool_end(status: "error")` 并写入结构化错误 `toolResult`（`isError: true`, `error: "TruncatedToolCallOutputLimit"`，明确提示参数因触达 `maxTokens` 截断未执行，请缩短或分批重发）；
  3. 计数连续截断次数，达到 `policy.loop.maxConsecutiveLengthTruncations`（默认 `2`，硬顶盖 `4`）则干净退出并返回明确提示，防死循环。

#### W1.5 靶点 #5：真实时工具生命周期与进度流（修复滞后批量补发、补齐 SSE 桥接与出站脱敏）
- **契约对齐（严格匹配 `.strict()` 与 §6.1）**：
  - `packages/contracts/src/v04-waveC.ts:298-328` `ExecutorEventSchema` 精确同步扩展：
    - `tool_start`：新增可选 `stepIndex?: number`；
    - 新增 `tool_update`：`{ type: "tool_update", toolName, callId, stream: "stdout"|"stderr"|"progress", delta: z.string().max(16_384) }`；
    - `tool_end`：`status` 扩展为 `"ok" | "error" | "blocked" | "suspended"`，新增可选 `durationMs?: number`；
    - 新增 `s2_status`：`{ type: "s2_status", kind: "retry"|"compaction"|"steering"|"followup", detail: z.string().max(1000), attempt?, maxAttempts? }`；
  - `S2ToolInvocationContext`（`packages/cognition/src/s2-aci.ts:343-348`）新增 `onProgress?: (update) => void`（内置 `acceptingUpdates` 开关，工具结束后自动忽略迟到回调）；
  - `RunS2KernelParams` 新增 `onLifecycleEvent?: (ev: S2LifecycleEvent) => void`（实时发出 `tool_start` / `tool_update` / `tool_end` / `step_start` / `step_end`）。
- **彻底修复 `packages/ports/src/executor/{types,s2-adapter}.ts` 与 Daemon SSE 桥接**：
  - **补齐出站脱敏与扫描（`packages/ports/src/executor/types.ts`）**：扩展 `assertOutboundPromptClean` 扫描 `staticSystemSections` 全部段；在 `emitRedactedExecutorEvent` 中显式对 `tool_update.delta` 与 `s2_status.detail` 执行 `redactText`，杜绝 `else { onEvent(ev) }` 透传未脱敏沙箱输出！
  - **上游 `toolCall.id` 归一化（`s2-adapter-helpers.ts`）**：入站即清洗/截断为 `1..128` 位合法非控制字符（缺省 `tc_<step>_<idx>`），防止非标兼容网关触发 `IdSchema` 异常。
  - **移除 `s2-adapter.ts:391-395` 流式过早发 `tool_start` 与 `s2-adapter.ts:450-456` 整轮结束批量补发 `tool_end`**；统一由 `runS2ExecutionLoop` 的 `onLifecycleEvent` 经 `emitRedactedExecutorEvent` 实时推送；
  - **补齐 `executor-turn-bridge.ts` → `createGuardedTurnSseResponse` 实时管线**：在 `executor-turn-bridge.ts` 中绑定 `stepReq.onEvent` 将 `tool_start` / `tool_update` / `tool_end` / `s2_status` 实时桥接进异步事件流，`runtime-single-turn-fallback.ts:264-352` 实时输出对应 SSE 帧（不再受限于旧 `ModelStreamEvent`）。

#### W1 文件清单与验收门禁
- **新增文件**：`packages/contracts/src/v05-s2-policy.ts`（~210 LOC）、`packages/cognition/src/s2-policy.ts`（~150 LOC）、`packages/cognition/src/s2-prompt.ts`（~230 LOC）、`packages/ports/src/model/model-transcript.ts`（~230 LOC）、`packages/ports/src/executor/s2-adapter-helpers.ts`（~180 LOC）、`apps/daemon/src/s2-asset-loader.ts`（~280 LOC）、`apps/daemon/src/routes-s2-assets.ts`（~140 LOC）、`config/s2/**`（默认外置 Prompt/Policy 资产）、`tests/s2-v2-wave1.test.ts`（~450 LOC）。
- **修改文件**：`packages/contracts/src/{index,space-capabilities,v04-waveC,v05-s2,v05-playbook}.ts`、`packages/cognition/src/{s2-aci,s2-kernel,index}.ts`、`packages/ports/src/{index,model/types,model/turn-routing,model/stream-helpers,model/model-port,executor/types,executor/s2-adapter}.ts`、`apps/daemon/src/{types,index,routes-s2,runtime-tools,executor-turn-bridge,runtime-single-turn-fallback,routes-runtime,routes-bot-turn,isolated-runner,routes-sovereignty}.ts`（**`routes.ts` 与 `contracts/src/runtime.ts` 均为 0 修改**）。
- **W1 必过测试**：
  1. 外置 Prompt/Policy 5 层零迁移覆写与无重启热更新：修改 `<dataDir>/prompts/system-preamble.md` & `harness-policy.json`（含原子 `rename` 触发目录级 `fs.watch` 与 `POST /api/settings/s2-assets/reload`）产出新 `promptBundleHash`/`policyHash`；注入含时间戳/含密钥/超硬顶盖（`maxToolSteps: 999`）/跨字段非法（`targetTokens > softInlineTokenCeiling`）/符号链的坏文件时，**100% 拒载并自动回退上一有效快照**；进行中的多步 Run 全程锁定启动时 `promptBundleHash` 与冻结的 `space_instructions`（前缀字节 100% 不变）；
  2. 分段 System Prompt 与 `diffSystemPromptSections` 增量更新 + 单一首条 `SystemMessage`（零重复 system 消息）+ `estInputTokens` 含段与工具 schema + Space `SILAN.md`（含 `"营业时间 09:00-21:00"` 不误杀、含密钥被 `assertOutboundPromptClean` 拦截）；
  3. 短句 `"算下本月毛利"` / `"把标题改成春天"` / `"ok, update my notes"` 归为 `heavyweight`；纯寒暄 `"你好"` / `"ok, thanks!"` / `"好的，谢谢！"` 仍 `< 1500t`（`tests/v02-model-port.test.ts` 与 `eval:v02` 全绿）；`explicitWeight: "lightweight"` 下调用 `activate_tools` 可展开授权工具（且不被 SSE 剥离）、拦截越权工具；
  4. `stopReason: "length"` + 半残 `files_patch_batch`：工具调用执行次数为 `0`，不误发提前 `tool_start`，回填错误后下一步恢复；
  5. 多步并发/串行工具验证 `tool_start → tool_update → tool_end` 经 `executor-turn-bridge` 实时到达 SSE，且 `tool_update.delta` 经 `emitRedactedExecutorEvent` 脱敏 0 密钥泄漏；`tests/boundary.test.ts`（`routes.ts <= 599`、`index.ts <= 580`）全绿。

---

### Wave S2-W2：双层循环（Steering + Follow-Up）+ 单步瞬态自动重试 + 超窗自动压缩续跑

#### W2.1 靶点 #3：双层循环运行中软插话（Steering）+ 结束追问（Follow-Up）
- **新增 `packages/cognition/src/s2-steering.ts`（`<= 170 LOC`，纯 Ring-1.5 状态机）**：
  - 定义 `S2MessageQueue`：读自锁定后的 `policy.loop.steeringMode` / `followUpMode`（`"all" | "one-at-a-time"`），每队列硬上限 `8` 条、单条 `<= 32 KiB`。
  - 双层循环运行在 Ring-1 `loopBounded` 全局总步数上限（`policy.loop.maxToolSteps + policy.loop.maxFollowUpTurns`，且严守 `S2_HARD_KERNEL_CEILINGS`）内：
    - **内层（Steering 注入点）**：每批工具完成并追加完配对 `toolResult` 后、下一次调 LLM 之前，先检 `assertActiveRun`（`authority_epoch` + `AbortSignal`），再拉取 `getSteeringMessages()`；有插话则实时 emit `steering_delivered` 并将用户纠偏消息作为新 `user` 消息入史，下一模型步立即响应（绝不破坏 `toolCall ↔ toolResult` 配对，无需硬 `Abort` 重来）。
    - **外层（Follow-Up 注入点）**：仅当本步无 `toolCalls` 且未挂起 `suspendedFiberId`（准备自然结束）时拉取 `getFollowUpMessages()`；有追问则 emit `followup_delivered` 并开启下一子回合。
- **Daemon 运行时控制注册表与受控路由（新增 `apps/daemon/src/routes-s2-control.ts` `<= 210 LOC`，由 `routes-s2.ts` 注册，零修改 `routes.ts`）**：
  - 扩展 `deps.activeS2RunAborts` 条目持有 `{ spaceId, botId, ownerActorId, controller, steerQueue }`（`ownerActorId` 统一存并比对规范 `deriveActorId(auth)`，与 `routes-runtime.ts:142` 对齐，Shared Space 下严格隔离成员各自回合，向后兼容 `abortS2RunsForTarget`）。
  - 新增认证受控端点（均强制 `resolveAuthorizedSpaceId`、`deriveActorId(auth) === entry.ownerActorId` 归属匹配防跨主体注入、Shared Space 策略、`PreSendSecretScanner` 0 回显拦截、`409`/`410` 归档/遗忘守卫）：
    - `POST /api/spaces/:id/s2/runs/:runId/steer`（`{ message, mode? }` → `202 { queued: true, queueDepth }`；`404 RunNotActive`；`429 QueueFull`）；
    - `POST /api/spaces/:id/s2/runs/:runId/follow-up`（`{ message }` → `202 { queued: true, queueDepth }`）；
    - `POST /api/bots/:id/s2/runs/:runId/{steer,follow-up}`（限 `isUnrestrictedHuman`）。
  - `POST /api/runtime/turn` 与 `POST /api/bots/:id/turn` 的 `meta` 帧新增可选 `runId` 字段，供调用方即时寻址。

#### W2.2 靶点 #6：单步瞬态自动重试 + 对话历史级压缩与超窗自动续跑
- **补齐 `packages/ports/src/model/{types,model-port}.ts` 终态元信息透传**：
  - 为 `ModelTurnResult` 附带可选 `terminalAssistantMeta?: { stopReason, errorMessage?, provider, usage }`，并导出类型化 `ModelTurnFailedError`（携带 `pi-ai` `AssistantMessage` 兼容结构与 `retryAfterMs`），解决当前 `model-port.ts:411-455` 丢弃 `ev.error`/`finalMsg` 仅抛纯字符串 `Error` 的缺口。
- **新增 `packages/cognition/src/s2-recovery.ts`（`<= 340 LOC`，纯 Ring-1.5 编排，零 I/O）**：
  1. **单步瞬态自动重试与严格分流优先级**：
     - Rank-7 `s2-adapter-helpers.ts` 将捕获的 `AssistantMessage` 喂给 `@earendil-works/pi-ai` 的 `isRetryableAssistantError`、`isContextOverflow`、`isRecoverableLength`、`retryDelayMs`，并按**严格优先级**分流：
       1. **Fail-closed 致命错误（`0` 重试）**：`BudgetExceededError`、`StaleRunBasis`、`CompartmentShredded`、`PreSendSecretBlocked`、`SecretLeakBlocked`、`AbortError`、月度配额/计费耗尽；
       2. **`isContextOverflow(msg, contextWindow)`**：走 L2 超窗摘要压缩与自动续跑；
       3. **W1.4 优先（`stopReason === "length" && rawCalls.length > 0`）**：严格留在 W1.4 结构化 `TruncatedToolCallOutputLimit` 回填路径，**绝不误触 W2.2 剥离响应与压缩**；
       4. **纯文本无工具可恢复截断（`rawCalls.length === 0 && isRecoverableLength(msg, desiredMaxOutput)`）**：走 L2 压缩与续跑；
       5. **`isRetryableAssistantError(msg)`**：在**当前步骤内**重试——显式映射 `{ baseDelayMs: policy.retry.baseDelayMs, maxAgentDelayMs: policy.retry.maxDelayMs }` 传给 `pi-ai` `retryDelayMs`（规避 `pi-ai` 读 `maxAgentDelayMs` 默认 `60_000ms` 绕过 `maxDelayMs` 的陷阱），叠加 `jitterRatio` 与服务端 `Retry-After` 后再强制 clamp 至 `<= Math.min(policy.retry.maxDelayMs, S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs)`（`30_000ms`）；退避等待可随时被 `rootSignal` 或 `authority_epoch` `< 200ms` 打断，重试前复查 `validateRunBasis` 与剩余 `maxCostUsd`，经 `s2_status` SSE 实时推送重试进度；成功后重置当前步重试计数，**完整保留前 `1..k-1` 步全部成果**！
  2. **对话历史级上下文压缩 + 超窗自动续跑（Conversation Compaction & Overflow Recovery）**：
     - **L1（常规零 LLM 观察遮蔽）**：沿用 `S2ChunkFolder`（参数来自 `policy.folding`）在 chunk 边界将旧 `toolResult` 折为不可变 `ToolResultVault` 短桩。
     - **L2（历史级结构化摘要压缩）**：在主动阈值（`estimatedTokens > contextWindow - reserveTokens`）或被动超窗/纯文本可恢复截断时触发；
     - **安全切点算法**：从最新消息回溯保留 `keepRecentTokens`，**绝不在 `toolResult` 中间切断**（若落在 `toolResult` 则前移至配对的 `assistant(toolCalls)` 之前，保证转录本 100% 合法）；
     - **外置摘要模板、缓存隔离与费用记账**：从锁定后的 `assetSnapshot.prompts.compaction` 读取结构化摘要提示词（Goal / Constraints / Progress / Decisions / Next Steps / Critical Context），调用 `ModelPort` 前先检查剩余 `turnCapUsd`（`maxSpendUsdPerTurn`）并将摘要真实费用计入本轮总费用（以 `cacheRetention: "none"` 单独生成不污染主缓存），再由 Harness 确定性附加 `<read-files>`、`<modified-files>`、`<touched-notes>`、`<vault-refs>` 清单；若预算不足或摘要调用失败，自动降级为**确定性零 LLM 裁剪检查点**（保留原始目标 + 全部文件/笔记/Vault 清单 + 最近 N 条消息）；
     - **超窗自动续跑 + 防自诱活锁监控（`S2CompactionLivelockGuard`，源自 `arXiv:2612.29384`）**：被动超窗时摘除失败响应 → 执行 L1+L2 压缩 → 单轮最多自动 `continue` 续跑 `policy.compaction.maxOverflowRecoveryPerRun`（默认 `1`，硬顶盖 `2`）次；监测到连续 `>= policy.compaction.livelockRepeatThreshold`（默认 `2`）次“压缩后立刻重读被驱逐同一目标且无新写入”即刻熔断并诚实汇报，杜绝 token 烧毁活锁。

#### W2 文件清单与验收门禁
- **新增文件**：`packages/cognition/src/s2-steering.ts`（~160 LOC）、`packages/cognition/src/s2-recovery.ts`（~330 LOC）、`apps/daemon/src/routes-s2-control.ts`（~200 LOC）、`tests/s2-v2-wave2.test.ts`（~420 LOC）。
- **修改文件**：`packages/contracts/src/{v04-waveC,v05-s2}.ts`、`packages/cognition/src/{s2-kernel,s2-folding,index}.ts`、`packages/ports/src/model/{types,model-port}.ts`、`packages/ports/src/executor/{s2-adapter,s2-adapter-helpers,types}.ts`、`apps/daemon/src/{types,executor-turn-bridge,runtime-single-turn-fallback,routes-s2,routes-runtime,routes-bot-turn}.ts`（**`routes.ts` 保持 0 修改**）。
- **W2 必过测试**：
  1. 运行中第 2 步注入 Steering 无需 Abort 即在第 3 步转向；跨主体/Shared Space 跨成员 `403`、含密钥 `400`、`authority_epoch` 翻转 `< 200ms` 熔断；Follow-Up 无缝续接且受总燃料保护；
  2. 第 5 步遭遇 `503` 与 `ECONNRESET` 自动原地退避重试恢复（退避严格 clamp `<= policy.retry.maxDelayMs <= 30_000ms`，SSE 推送 `s2_status: retry`），前 4 步零重跑零丢失；配额耗尽/`BudgetExceededError` 严格 `0` 重试；
  3. 注入 `context_length_exceeded` 摘除失败响应 → 消费外置 `compaction.md` 摘要（费用计入 `turnCapUsd`）并保留 `<read-files>`/`<vault-refs>`（不拆断 `toolCall`/`toolResult`）→ 自动续跑 1 次成功；`stopReason === "length"` 带半残 toolCall 仍走 W1.4 不被误压缩；二次超窗及“重读→压缩”活锁准确熔断。

---

### Wave S2-W3：插件化 Loop 钩子 + Space MCP 并入 `S2` + 加密轨迹持久化与审批原地续跑

#### W3.1 靶点 #8：统一 `S2Middleware` / `S2ToolRegistry` + Space 外部 MCP 并入 `S2`
- **新增 `packages/cognition/src/s2-middleware.ts`（`<= 260 LOC`，纯 Ring-1.5 抽象）**：
  - 定义 **`S2ToolRegistry`** 与 **`S2ExecutableTool`**（将 `S2ToolDescriptor.name` 放宽为 `string`、保留 `S2BuiltinToolName` 枚举，内置 9+1 工具与任意插件工具走完全同一注册与派发契约，**彻底替换 `s2-kernel.ts:312-339` 硬编码 `switch`**；并更新 `s2-kernel.ts:425` `passthroughNonS2ToolCalls` 判定为 `!toolRegistry.has(c.name)`，避免已注册的 `mcp__*` 工具在第 0 步被误判非 S2 穿透退出！）；
  - 定义可组合中间件 **`S2Middleware`**：`prepareNextTurn` / `prepareRequest` / `beforeToolCall` / `afterToolCall` / `finishTurn`；
  - 导出统一单调用执行管线 **`runS2ToolCall(call, opts)`**，保证嵌套或插件调用同样经过 Schema 校验、Ring-1 `invoke` 权限/时钟/燃料守卫、`beforeToolCall` 与 `afterToolCall`。
- **新增 `apps/daemon/src/s2-mcp-plugin.ts`（`<= 260 LOC`，Rank-8 装配）**：
  - 发现当前 Space 已连接（`deps.mcpManager.getConnectionInfo(c.id, space.id).connected`）且 `lifecycleState === "active"`、`allowedSpaceIds.includes(space.id)` 的外部 MCP 连接器；
  - **严格命名空间防碰撞与 `<= 64` 字符合规**：生成严格满足 `/^[a-zA-Z0-9_-]{1,64}$/`（匹配 `S2ToolCallTraceSchema` 与 OpenAI/Anthropic/Gemini API 限制）的暴露名——常规为 `mcp__<sanitizedConn>__<sanitizedTool>`，当总长 `> 64` 或清洗产生碰撞时截断至 `<= 55` 字符并附确定性 `_${sha256Hex(`${connectorId}\0${rawToolName}`).slice(0, 8)}`，通过双射表映射回 `(connectorId, rawToolName)`，严禁冒充或覆写内置 `S2` 工具名；
  - **保缓存按需延迟展开**：超出 `policy.routing.deferMcpToolThreshold`（默认 `6`）或 `deferMcpSchemaTokenCeiling`（默认 `1200t`）的 MCP 工具自动落入 `authorizedTools` 延迟池，通过 `activate_tools` 按需展开；
  - **零绕过 Ring-0/1 安全闭环与脏故障转移标记**：
    - Bot Home（`spaceId === null`）不挂载任何 Space MCP 工具；Shared Space 严格仅挂载该 Shared Space 显式绑定的连接器；
    - 每次写/外发类调用前先触发 `onBeforeMutatingEffect(effectId)`（确保 `executor-failover-runner.ts:413` 绝不在外部 MCP 生效后触发故障转移），再委托 `deps.mcpManager.invokeTool(...)`，完整执行 `classifyMcpToolCall`、`capCeiling.allowExternalEgress`、`OutboundSecretBlocked`、`authority_epoch` 吊销；
    - 当 `invokeTool` 返回 `{ staged: true, effectId, summary }`（写操作或第三方待确认工具，Ring-0 效果处于 `Prepared` 态）时，调用 `deps.kernel.suspendFiber(fiberId, 1, S2_MCP_PROGRAM_HASH)` 并持久化 `S2SuspendedFiberState`（`kind: "mcp_effect"`, 含 `effectId`, `connectorId`, `toolName`）与续跑快照，使 `S2` 干净暂停等待人类**待确认**；
    - 只读结果全部过 `redactText` + `S2ChunkFolder`（`ToolResultVault`）。

#### W3.2 靶点 #7：加密持久化 `S2` 多步轨迹 + `ToolResultVault` 跨轮延续 + 人类审批后原地续跑（True Resume）
- **新增契约（`packages/contracts/src/v05-s2.ts` 纯增量扩展）**：
  - 扩展 `S2SuspendedFiberStateSchema`：`kind` 增量支持 `"batch_coedit" | "confirmation" | "mcp_effect"`，新增可选 `effectId`, `connectorId`, `toolName`, `pendingToolCallId`, `conversationId`, `turnId`, `hasResumeSnapshot`；
  - 新增 `S2PersistedTurnTrajectorySchema`、`S2PersistedVaultSnapshotSchema`（单会话最多 `128` 条 / `<= 4 MiB` FIFO 淘汰；**每条 `VaultEntry` 标记 `producerBotId?: string | null` 与 `producerCompartmentId`**）与 `S2ResumeSnapshotSchema`（记录 `fiberId`, `runId`, `turnId`, `conversationId`, `ownership`, `authorityEpoch`, `mandateFingerprint`, `promptBundleHash`, `policyHash`, `provider`, `modelId`, `thinkingEffort`, `maxToolSteps`, `priorStepsExecuted`, `remainingBudgetUsd`, `systemSections`, `mountedToolNames`, `history`, `pendingToolCall`, `vaultEntries`）。
  - 同步将 `packages/cognition/src/tool-compaction.ts:83` `buildCompactStub` 中的工具名提示参数化并默认为 `recall_evidence`（替换旧 `recallToolResult`），避免真实大模型幻觉错误工具名。
- **杜绝悬空兄弟 `toolCalls` 触发 HTTP 400（`s2-kernel.ts` 历史配对不变量）**：
  - 当同一步 `assistant` 产出多个并发/串行工具调用 `[call_1, call_2]` 且 `call_1` 触发 `suspendedFiberId !== null`（或被 Steering 截断跳过剩余调用）时，对所有未执行的后续兄弟 `call_2..n` 自动补写结构化 `toolResult`（`{ ok: false, skipped: true, reason: "SkippedDueToSuspension" | "SkippedDueToSteering" }`），保证持久化轨迹与 `S2ResumeSnapshot.history` 100% 满足 `toolCall ↔ toolResult` 严格一一配对，绝不触发 Anthropic/OpenAI/Gemini `400` 拒收。
- **新增 `apps/daemon/src/s2-trajectory-store.ts`（`<= 280 LOC`）**：
  - 全量经 Space/Bot KEK 加密存入 `dataDir/artifacts/<cmp>/sessions/`：`s2_trace_<turnId>.enc.json`、**`s2_vault_${sha256Hex(conversationId).slice(0, 32)}.enc.json`**（固定 41 字符纯 ASCII，严格满足 `assertSafeArtifactSegment` 正则与 `<= 128` 上限，兼容任意 UTF-8 / 超长 `conversationId`）、`s2_resume_<fiberId>.enc.json`；
  - **跨轮轨迹与证据无缝延续**：加载同会话最近 `<= 4` 轮轨迹摘要/工具结果（受 `<= 8,000t` 封顶，剔除已遗忘 Bot 产生的轨迹）并水合 `ToolResultVault`，使多轮追问可直接 `recall_evidence(resultId)` 回读上轮原文；
  - **0 字节彻底遗忘与多主体精准清理全覆盖**：
    - 将 `purgeBotOwnedSpaceS2Artifacts` 从 `s2-saga-backend.ts` 迁入本模块（`s2-saga-backend.ts` 保留 1 行 re-export，净减 ~30 LOC），扩展清理前缀为 `["batch_", "s2_fiber_", "s2_trace_", "s2_resume_"]`，并对共享会话 `s2_vault_*.enc.json` 按条目 `producerBotId` 剔除被遗忘 Bot 产出的记录并重写（若为空则直接 `secureDeleteFile`）；
    - 扩展 `apps/daemon/src/store-settings.ts` 中 `deleteSpaceConversationInDb` 与 `deleteBotConversationInDb` 返回被删 `deletedTurnIds`，供 `DELETE /api/spaces/:id/conversations/:convId`（`routes-conversations.ts:127-152`）及 Bot 删会话接口同步 `secureDeleteFile` 清除对应会话的全部 `s2_trace_<turnId>`、`s2_vault_<hash>` 与挂起 `s2_resume_*`；
    - Space **彻底遗忘**（`compartment-shred.ts`）与 `scrub-accident`（`secret-scrub-artifacts.ts`）自动覆盖全量 `sessions/*.enc.json`。
- **新增 `apps/daemon/src/s2-resume-runner.ts`（`<= 270 LOC`）—— 审批后原地续跑（True Resume）**：
  - 扩展 `POST /api/spaces/:id/s2/fibers/:fiberId/resume`（`apps/daemon/src/routes-s2.ts:22-27,211-266`）增量可选字段 `continueRun?: boolean`（默认 `false` 保持 100% 向后兼容）与 `stream?: boolean`；
  - 严格分派、权限收紧与防重放流程：
    1. 在 `withSpaceBatchMutex` 内执行既有一次性唤醒恢复：`batch_coedit`/`confirmation` 走 `resumeSuspendedBatchCoEdit`；`mcp_effect` 强制校验 `isUnrestrictedHuman(auth)`（与 `routes-security.ts:276` 对齐）+ `claimAndValidateWake` + `validateOriginatingActor` + `validateRunBasis` + `mandateFingerprint`，批准时若 Ring-0 效果为 `Prepared` 态则先调 `deps.kernel.authorizeEffect(effectId, HUMAN_PORT_ID)` 再调 `deps.mcpManager.dispatchStagedTool`（拒绝时调 `kernel.cancelEffect`）；
    2. 若唤醒本身遭拒（`wake_rejected`：无效 token / 过期 `authority_epoch` / 错主体 / 已消费），直接返回 `409` 且**零续跑**；
    3. 仅当 `continueRun === true` 且唤醒成功（含人类批准 `approved: true` 或人类显式拒绝 `approved: false` 回填 `{ ok: false, rejectedByHuman: true }` 使助手礼貌收尾）且存在有效 `s2_resume_<fiberId>.enc.json` 时：复核 `authorityEpoch`、`mandateFingerprint`、实时能力上限 `resolveLiveCapCeiling`；**在重入循环前先原子清除一次性 `s2_resume_<fiberId>.enc.json`（杜绝并发或二次重放）**；保留原 `systemSections` 锁缓存，但**将 `authorizedTools` / `mountedToolNames` 与实时 `resolveLiveCapCeiling` 求交集**（若挂起期间权限收紧则发增量 `SystemMessage { toolsRemoved }`），将总步数收紧为 `Math.min(snapshot.maxToolSteps, livePolicy.loop.maxToolSteps)` 并扣减 `priorStepsExecuted` 与剩余预算上限；将真实审批/执行/拒绝结果回填至 `pendingToolCallId` 对应的 `toolResult`，原地续跑 `runS2ExecutionLoop` 完成剩余步骤并保存最终轨迹与回合（发出既有 `"s2.fiber_resumed"` 事件附增量 `continuationCompleted: true`）；若续跑中发生模型失败，已落盘批改/MCP 效果保持诚实已提交状态，返回 `{ ...resumeOutcome, continuationError }`。

#### W3 文件清单与验收门禁
- **新增文件**：`packages/cognition/src/s2-middleware.ts`（~250 LOC）、`apps/daemon/src/s2-mcp-plugin.ts`（~260 LOC）、`apps/daemon/src/s2-trajectory-store.ts`（~270 LOC）、`apps/daemon/src/s2-resume-runner.ts`（~260 LOC）、`tests/s2-v2-wave3.test.ts`（~450 LOC）。
- **修改文件**：`packages/contracts/src/v05-s2.ts`、`packages/cognition/src/{s2-aci,s2-kernel,s2-folding,tool-compaction,index}.ts`、`packages/ports/src/executor/s2-adapter.ts`、`apps/daemon/src/{s2-tool-backend,s2-saga-backend,store-settings,routes-s2,routes-runtime,routes-bot-turn,routes-conversations}.ts`。
- **W3 必过测试**：
  1. `S2Middleware` 全钩子（`beforeToolCall` 阻断、`afterToolCall` 重写、`prepareNextTurn`、`runS2ToolCall` 权检）；
  2. Space MCP 只读工具直跑（不被 `passthroughNonS2ToolCalls` 误跳、长 UUID 工具名 `<= 64` 字符零碰撞）、写/第三方 MCP 工具触发 `onBeforeMutatingEffect` + 2PC `suspendFiber`、审批时 `Prepared -> Authorized -> Dispatched` 全闭环、非人类 `403`、Bot 禁 `allowExternalEgress` 被 `CapCeilingDenied` 拦截、Shared Space 隔离；
  3. 审批后原地续跑（True Resume）：含多兄弟 `toolCalls` 挂起补齐配对 `toolResult`（零 HTTP 400）→ `approved: true, continueRun: true` 自动落盘并续跑 `verify_recipe`；`approved: false, continueRun: true` 礼貌收尾；挂起期权限收紧后 `toolsRemoved` 生效；二次重放或 `authority_epoch` 翻转严格 `409`；
  4. 含非 ASCII/超长 `conversationId` 的 Vault 加密持久化 + 跨轮 `recall_evidence`（短桩提示正确）+ Space/Bot **彻底遗忘**（含多说话人共享会话仅清被遗忘 Bot 条目）及删会话后 `0` 字节残留验证。

---

### Wave S2-W4：三大重度工具升级 + 离线 23 项抗摔打与 `--live` 真实 LLM 基准

#### W4.1 靶点 #9：三大核心实用工具升级（全部超时/限额消费热更新 Policy）

1. **`sandbox_compute`：在 `--unshare-all` `bwrap` 中安全只读挂载 Space 目录 + 流式脱敏输出**
   - 扩展 `packages/sandbox/src/bwrap-args.ts` & `packages/sandbox/src/index.ts`：
     - 增量支持 `roBindMounts?: ReadonlyArray<{ hostPath: string; sandboxPath: string }>`（挂载于 `/workspace/mounts/0..N`，注入 `SILAN_MOUNT_DIR=/workspace/mounts/0` 与 `SILAN_MOUNT_DIRS` 环境变量）与 `onStdoutChunk`/`onStderrChunk`；由 Rank-8 `apps/daemon/src/s2-tool-backend.ts` 在透传至 W1 `onProgress` 前用 `@silan/ports` 导出的 **`createStreamingChunkRedactor(deps.redactor, { scrubUnregisteredPatterns: true })`**（并在子进程退出、`tool_end` 前调用 `.flush()`）包裹防跨块切分密钥泄漏（严守 `packages/sandbox` 与 `packages/ports` 同 Rank-7 绝不互导）。
     - **多层纵深隔离与 Fail-Closed 敏感遮蔽（零降级）**：
       1. 仍强制 `--unshare-all`（含 `--unshare-net` 零网络）、`--new-session`、`--die-with-parent`、`--cap-drop ALL`、`--tmpfs /home`；
       2. 每个挂载路径同时通过 `PlainFolderPort.getMountedFolders()`（`PathGuard`）与 `assertWorkspaceNotSensitive` + `assertSafeCliBindEntry` 校验；
       3. 严禁写入挂盘（仅 `--ro-bind`，仅 `--tmpfs /tmp` 可写临时中间结果）；
       4. **Fail-Closed 深度敏感遮蔽**：启动前扫描挂盘（深度上限 `<= 12`、目录上限 `<= 4,000`，绝不跟随目录符号链）：
          - 发现重型依赖目录（`node_modules`、`.venv`、`__pycache__`）时直接叠加 `--tmpfs` 遮蔽且**不再递归进入**（避免耗尽目录预算）；
          - 发现 `.git` 时先用 `lstatSync` 判别类型：目录叠加 `--tmpfs <sandboxPath>/.../.git`，常规文件（如 git worktree / submodule `.git` 文件）或符号链叠加 `--ro-bind /dev/null <sandboxPath>/.../.git`（彻底避免 `bwrap` 报 `ENOTDIR`）；
          - 发现 `.env` / `.env.*`（排除 `.env.example`/`.env.sample`/`.env.template`）及其符号链一律叠加 `--ro-bind /dev/null`；
          - **严禁 Fail-Open**：若超过深度/目录扫描预算，直接抛出 `SandboxMountMaskOverflow` 拒绝挂载（绝不放行未遮蔽目录）；指向宿主 `~/.ssh`/`~/.silan-data` 的符号链因最小根命名空间不存在自动 `ENOENT`；
       5. 保留 `stdin`（`<= 256 KiB`），默认超时消费 `policy.tools.sandboxDefaultTimeoutMs`（硬顶盖 `30_000ms`），输出仍经 `redactText` 与 `64 KiB` 管道上限。
   - `S2SandboxComputeArgsSchema` 增量新增 `mountWorkspaceReadOnly?: boolean`（默认值读自 `policy.tools.sandboxMountReadOnlyDefault` 即 `true`）。

2. **`files_patch_batch`：精准局部替换与行区间 Patch（保留整文件写 + 统一 Diff + 2PC 一键撤回）**
   - 扩展 `packages/contracts/src/v05-s2.ts:71-79` `S2BatchFilePatchSchema`（`superRefine` 校验三选一，100% 向后兼容 `routes-s2.ts` `StageS2BatchBodySchema`）：
     1. `newContent: string`（既有整文件创建/覆写模式）；
     2. `edits: Array<{ oldText: string (1..256 KiB); newText: string (0..256 KiB) }>`（`1..32` 条精准局部替换）；
     3. `lineEdits: Array<{ startLine: int >= 1; endLine: int >= startLine; newText: string }>`（`1..32` 条 1-based 闭区间行替换）。
   - 新增 **`packages/cognition/src/s2-file-patch.ts`（`<= 230 LOC`，纯函数）**：
     - `edits` 先精确匹配，失败则退化至“行尾空白 + 智能引号/破折号/不间断空格归一化”匹配并按行回映原文件，完整保留未改动行字节与原 CRLF/LF 换行符；强制唯一性（`PatchTargetNotFound` / `PatchTargetAmbiguous`）、非重叠（`PatchEditsOverlap`）、非空改动（`PatchNoChange`）；
     - `lineEdits` 校验行界与非重叠，逆序应用并保持原行尾风格；新建文件（`expectedPreState.existed === false`）禁止局部 patch；
     - **严格重排 `s2-coedit-saga.ts` 与 `s2-saga-backend.ts` preflight 顺序**：① 先调 `backend.preflightFile(patch)` 读取现有 `currentContent`（修复 `s2-saga-backend.ts:299-302` 不再在解析前读取 `patch.newContent` 导致 `undefined` `TypeError`）；② 调 `s2-file-patch.ts` 计算确定性 `resolvedNewContent`（强制字节上限 `<= 4 MiB`，并计算真实局部 `bytesChanged` 保障大文件小改动仍符合 TrustCell 资格）；③ 对完整 `resolvedNewContent` 执行 `backend.inspectOutboundLeak(...)`（阻断局部拼接密钥绕过）；④ 写入 `BatchCoEditFileRecord.newContent = resolvedNewContent`，随后走统一 `createTwoFilesPatch`、manifest 摘要签名、Ring-0 2PC 与一键撤回！

3. **`doc_search`：高速有界正则 / Glob / 上下文 / 忽略目录检索（`rg` 与 Node 100% 语义等价）**
   - 扩展 `S2DocSearchArgsSchema`（向后兼容既有 `{ query, sources, limit }`）：新增 `mode ("literal"|"regex", default "literal")`、`ignoreCase (default true)`、`subdir?`、`glob?`、`contextLines (0..5, default 0)`、`excludeDirs?`（默认忽略 `.git`, `node_modules`, `dist`, `.silan-*`, `.venv`, `__pycache__`），默认/上限消费 `policy.tools.docSearch*`。
   - 新增 **`apps/daemon/src/s2-doc-search.ts`（`<= 270 LOC`）**：
     - **Pre-Spawn `PathGuard` 强前置**：在 `spawn("rg", ...)` **之前**先对每个挂载目录与 `subdir` 调用 `PathGuard.resolveAndValidate(target, { allowMountRoot: true })`，并将规范绝对路径传给 `rg`（杜绝 `subdir: "../../etc"` 越界扫描及多挂盘 Space 下 `AmbiguousRelativePath`）；
     - **主引擎（与纯 Node 回退 100% 语义一致）**：`rg` 可用时以无 shell `spawn("rg", ["--no-config", "--no-ignore-vcs", "--no-ignore-parent", "--json", "--line-number", "--color=never", "--no-follow", "--max-filesize", "2M", ...(mode === "literal" ? ["--fixed-strings"] : []), ...excludeGlobs, "--", pattern, ...canonicalTargets])` 运行（`--fixed-strings` 保字面语义、`--no-ignore-vcs --no-ignore-parent` 避免静默隐藏 `.gitignore` 中的 `.log`/`.csv` 文件或受父目录 `.gitignore` 干扰、`--` 防 flag 注入、白名单纯净 env 零密钥、硬超时消费 `policy.tools.docSearchTimeoutMs` + `AbortSignal`、达到 `limit` 立即终止子进程、通过 `onProgress` 推送实时进度）；
     - **逐命中 `PathGuard` 安全复核**：每条命中文件路径必经 `PathGuard.resolveAndValidate` 核验非符号链、非硬链（`nlink === 1`）、非敏感段，行文本截断 `300` 字符并过 `redactText`；
     - **纯 Node 确定性回退**：无 `rg` 时递归有界遍历（`<= 5,000` 项、单文件 `<= 2 MiB`、跳过 NUL 二进制与忽略目录），`path.matchesGlob` 过滤 `glob`，正则经 `regex-guard.ts` 防 ReDoS 校验与预算执行。

#### W4.2 靶点 #10：离线 23 项抗摔打基准 + `--live` 真实大模型基准
- 拆分升级 `evals/v0.5-s2-benchmark/{run.ts, resilience-suite.ts, live-runner.ts}`（单文件均 `<= 480 LOC`）：
  1. **离线确定性 CI 门禁（`23` 项：`W1..W5` + `S1..S5` + `D1..D5` + `R1..R8`，4 外部 CLI 全部 `501` 封禁）**：
     - `R1`：`stopReason === "length"` 截断工具防御与自愈；
     - `R2`：运行中第 2 步软插话 Steering + 结束后 Follow-Up；
     - `R3`：第 5 步 `503` + 断流自动单步重试（前 4 步零丢失）；
     - `R4`：上下文超窗自动摘要续跑 + 防压缩自诱活锁熔断；
     - `R5`：2 文件+动态笔记批改审批后 `continueRun: true` 原地续跑并自动通过 `verify_recipe`；
     - `R6`：**10MB CSV 大账单**通过 `sandbox_compute` `--ro-bind` 在真实 `--unshare-all` `bwrap` 零网络精确复算（并验证写挂盘 `EROFS`、读 `.git/config`/`.env`/`~/.ssh` 全拒绝）；
     - `R7`：大文件（`> 300` 行）局部 `edits`/`lineEdits` Patch + 统一 Diff + 2PC 一键撤回 + 跨轮 `recall_evidence`；
     - `R8`：Prompt 与 Policy 运行时安全热更新验证（热更新生效 + 坏配置自动回滚 + 运行中 Run 锁定初始 `promptBundleHash` 不破缓存）。
  2. **`--live` 真实大模型实战基准（`node evals/v0.5-s2-benchmark/run.ts --live --provider <p> --model <m> [--max-cost-usd 2]`）**：
     - 零 Mock 剧场：调用真实 `ModelPort` 与配置凭据（0 密钥回显），由真实 LLM 自主完成写作者/小店主/开发者端到端多步任务（含短句、10MB CSV 挂盘复算、大稿局部 patch、多文件修 bug + `verify_recipe`）；
     - 诚实输出 Markdown 指标：总通过率、分领域通过率、算术确定性、真实 Prompt Cache 命中率、`promptBundleHash`、耗时与真实 USD 费用；无 live API key 时显式非零退出并说明原因，绝不降级假绿。

#### W4 文件清单与验收门禁
- **新增文件**：`packages/cognition/src/s2-file-patch.ts`（~230 LOC）、`apps/daemon/src/s2-doc-search.ts`（~260 LOC）、`evals/v0.5-s2-benchmark/resilience-suite.ts`（~340 LOC）、`evals/v0.5-s2-benchmark/live-runner.ts`（~260 LOC）、`tests/s2-v2-wave4.test.ts`（~420 LOC）。
- **修改文件**：`packages/contracts/src/v05-s2.ts`、`packages/cognition/src/{s2-aci,s2-coedit-saga,s2-coedit-types,index}.ts`、`packages/sandbox/src/{bwrap-args,index}.ts`、`apps/daemon/src/{s2-tool-backend,s2-saga-backend}.ts`、`evals/v0.5-s2-benchmark/run.ts`。
- **W4 必过测试**：
  1. 真实 `bwrap --unshare-all` 只读分析 10MB CSV + 写挂盘 `EROFS` + 嵌套目录 `.git` / worktree 常规文件 `.git` / `.env` / 含 `node_modules` 的工作区遮蔽 + 超扫描预算 `SandboxMountMaskOverflow` fail-closed + 跨块流式输出 `createStreamingChunkRedactor` 0 密钥泄漏 + 零外网；
  2. `files_patch_batch` 局部 `edits` / `lineEdits` 全边界（`newContent === undefined` 正常解析、智能引号、CRLF 保持、歧义/重叠拒绝、拼接密钥拦截、局部 `bytesChanged` 与 2PC 一键撤回）；
  3. `doc_search` pre-spawn `PathGuard` 拦截越界 `subdir` + 多挂盘规范路径 + `rg`（含 `--fixed-strings`/`--no-ignore-vcs`）与纯 Node 回退路径语义 100% 一致 + 防 flag 注入 + 符号链/硬链拦截 + ReDoS 防护；
  4. `node evals/v0.5-s2-benchmark/run.ts` 23/23 全绿；`--live` 无 key 诚实失败、有 key 输出真实实战报告。

---

## 4. 全人类用户视角检查矩阵（Universal Human-First Gate）

| 用户画像 | 典型日常任务 | 触发的 `S2` v2 升级点 | 中立性校验 |
| :--- | :--- | :--- | :--- |
| **写作者 / 研究者** | “把第三章开头改克制一点，顺便把刚才查的档案第 67 条引文插进大纲” | #11 外置润色模板无重启热调、#2 短句不误裁、#1 Space 写作规范段、#9 智能引号友好局部 patch、#7 跨轮 `recall_evidence`、#3 中途软插话 | Prompt 与外置资产零代码术语；`space_instructions` 接受任意普通 `.md` 或 Space 自定义说明。 |
| **小店主 / 运营者** | “核对下这 10MB POS 流水和银行对账单，算清差额并更新台账，确认后再发汇总” | #9 10MB CSV `--ro-bind` 沙箱复算、#5 实时进度流、#7 审批后原地续跑、#8 外部记账/日历 MCP（写操作强制**待确认**）、#11 热调工具超时策略 | `sandbox_compute` 面向表格/账单/统计；零强迫配置 git 或 CLI。 |
| **软件开发者** | “全仓搜 `ERR-9081` 相关调用，局部修 2 个文件并跑 `verify_recipe` 单测” | #9 `doc_search` `rg`+glob+忽略 `node_modules`、#4 超长截断防御、#6 第 5 步 `503` 重试与超窗防活锁压缩、#7 审批后自动续跑验收、#11 `promptBundleHash` 绑定 `--live` 迭代 | 专业测试命令保存在 Space `verificationRecipes`，绝不硬编码入内核或契约。 |

---

## 5. 风险登记与缓解对策

| 风险项 | 严重度 | 具体缓解措施 |
| :--- | :---: | :--- |
| **热更新 Prompt/Policy 击穿进行中会话 Prompt Cache 或引入坏配置** | 高 | Run-Scoped 不可变快照锁（`promptBundleHash`/`policyHash` 运行中锁定）；加载期强制 `assertStaticPrefixCacheSafe` + `PreSendSecretScanner` + `S2_HARD_KERNEL_CEILINGS` 校验；校验失败 100% 原子回退上一有效快照。 |
| **热文件超过 `600 LOC` 触发 `BOUNDARY-1` 失败** | 高 | 按 §1.3 严格模块化拆出独立小文件，每波跑 `npm run test:boundary` 硬门禁。 |
| **历史压缩触发“自诱活锁”（`arXiv:2612.29384`）** | 高 | 摘要强制保留 `<read-files>`/`<modified-files>`/`<touched-notes>`/`<vault-refs>`；单轮超窗续跑受硬顶盖限制；内置 `S2CompactionLivelockGuard` 熔断重复读+压缩循环。 |
| **`sandbox_compute` `--ro-bind` 泄露挂载目录内 `.git`/`.env` 或 fail-open** | 高 | 逐路径过 `PathGuard` + `assertSafeCliBindEntry`；`lstatSync` 区分目录 `.git`（`--tmpfs`）与常规文件/worktree `.git`（`--ro-bind /dev/null`）；重型目录 `node_modules`/`.venv` 直接 `--tmpfs` 不递归；超扫描上限 fail-closed 抛 `SandboxMountMaskOverflow`；流式输出走 `createStreamingChunkRedactor`；保持 `--unshare-all` 零网络。 |
| **True Resume 审批续跑导致权限逃逸或重放** | 高 | 复用 `kernel.claimAndValidateWake` + `validateOriginatingActor` + `authority_epoch` + `mandateFingerprint`；重入前先清除一次性 `s2_resume_<fiberId>.enc.json`；重算实时 `resolveLiveCapCeiling` 并扣减剩余步数与预算上限。 |
| **新增持久化轨迹/Vault 破坏 0 字节彻底遗忘** | 高 | 全量经 Space/Bot KEK 加密存入 `artifacts/<cmp>/sessions/s2_*.enc.json`，纳入 `purgeBotOwnedSpaceS2Artifacts`、删会话路由、`compartment-shred.ts` 与 `secret-scrub-artifacts.ts` 0 字节回归验证。 |

---

## 6. 可选前端契约增量清单（本专班严格 0 修改 `apps/web/**`）

以下全为**纯增量、向后兼容**契约，供后续前端专班在不破坏现有 UI 的前提下按需接入：

1. **SSE 事件帧（`POST /api/runtime/turn` 与 `POST /api/bots/:id/turn`，`stream: true`）**：
   - `meta` 帧增量字段：`runId: string`、`promptBundleHash?: string`、`policyHash?: string`；
   - 新增实时事件帧：
     - `event: tool_start` `{ callId, toolName, stepIndex }`
     - `event: tool_update` `{ callId, toolName, stream: "stdout" | "stderr" | "progress", delta }`
     - `event: tool_end` `{ callId, toolName, status: "ok" | "error" | "blocked" | "suspended", durationMs, outputSha256 }`
     - `event: s2_status` `{ kind: "retry" | "compaction" | "steering" | "followup", detail, attempt?, maxAttempts? }`
2. **新增 REST 控制、热更新与续跑契约**：
   - `GET /api/settings/s2-assets`、`POST /api/settings/s2-assets/reload`、`PUT /api/settings/s2-policy`（限人类查看/热调软策略与 Prompt 资产版本指纹）；
   - `POST /api/spaces/:id/s2/runs/:runId/steer`、`POST /api/spaces/:id/s2/runs/:runId/follow-up`（及 `/api/bots/:id/s2/runs/:runId/{steer,follow-up}`）；
   - `POST /api/spaces/:id/s2/fibers/:fiberId/resume` 请求体增量可选 `{ continueRun?: boolean, stream?: boolean }`，响应体增量可选 `continuation?: { turnId, replyText, s2Trace, batchIds, suspendedFiberId }`。
3. **延后至前端集成阶段的 WS `DaemonEventType` 增量（本后端分支严格 0 修改 `packages/contracts/src/runtime.ts`）**：
   - 因 `apps/web/tests/perf-and-bugs.test.ts` 与 `DAEMON_EVENT_TYPES.length` 锁步校验，本后端分支不改动 `DAEMON_EVENT_TYPES`（实时状态走 SSE `s2_status`/`tool_*` 帧，审批续跑复用既有 `s2.fiber_resumed` 附 `continuationCompleted: true`，热重载状态走 `GET/POST/PUT /api/settings/s2-*` 与 Ring-0 审计记录）；
   - 后续前端专班接入时可与 `apps/web/src/lib/{wsQueryPatcher,wsInvalidationMap}.ts` 及 `apps/web/tests/perf-and-bugs.test.ts` 同步新增：`s2.assets_reloaded`、`s2.assets_reload_failed`、`s2.run_steered`、`s2.compacted`、`s2.fiber_continuation_completed`。
4. **Space 能力配置增量（`packages/contracts/src/space-capabilities.ts`）**：
   - `SpaceCapabilities.customInstructions?: string`、`SpaceCapabilities.instructionFiles?: string[]`、`SpaceCapabilities.harnessPolicyOverride?: S2SoftHarnessPolicyOverride`。

---

## 7. 每波交付纪律与停靠检查点

- **当前停靠点（Phase 1 完成点）**：
  1. 产出 [`docs/research/s2-harness-v2-research.md`](../research/s2-harness-v2-research.md) 与本方案 `docs/plans/s2-harness-v2-plan.md`（完整覆盖 11 大靶点含 Prompt/Policy 外置化与安全热更新）；
  2. 机械预检全绿（`node --test tests/brand-boundary.test.ts` + `npm run test:boundary`）；
  3. 派发独立跨模型 Plan Review（`antigravity / gemini-4-carbon`, `thought_level: high`）拿到 `VERDICT: APPROVE`（`0` Blocking）；
  4. **严格停在开写前**，向 Lev 呈现清晰摘要并回报总主控线程，待 Lev 确认后再依次按 **W1 → W2 → W3 → W4** 推进（每波独立提交、独立跑门禁、独立 1–2 轮跨模型 Red-Team 审查收口）。
