# Silan `S2` Harness v2 前沿论文、开源标杆与逐行体检调研报告

> **调研基线日期**：2026-12-21（工作分支 `feat/s2-harness-v2`，基于 `origin/main` `1572ebd`；含 Lev 补充核心架构目标 #11：Prompt 与 Loop 策略外置化 + 安全热更新；与 [`docs/architecture/TECH_STACK.md`](../../architecture/TECH_STACK.md) 和 [`docs/research/v0.5-research.md`](v0.5-research.md) 同步）。
> **方法论（`docs/DEV_WORKFLOW.md` §2 Step 2）**：严格区分 **Track 1（2024–2026 前沿学术论文与实证机制）** 与 **Track 2（开源标杆源码拆解 × 许可证合规路径：`Adopt` 宽松许可库 vs `Study & Clean-Room Migrate` 洁净室架构借鉴）**。
> **冻结层红线（0 改动已核验）**：`packages/kernel/src/**`（Ring-0）、`packages/vm/src/**`（Ring-1）、根 `AGENTS.md`、`apps/web/**`、`docs/design/**`。
> **核心定位**：保留 Silan 在 Ring-0/1 上的降维安全优势（能力单调收紧、燃料守恒、规则翻转 `< 200ms` 熔断、2PC 原子多文件+动态笔记共改与一键撤回、真 `bwrap --unshare-all` 沙箱、零开发者中心主义），把 `S2` Harness 从 `v0.5` v1 闭环升级为对标 **Pi / Claude Code / Codex** 实战水准、且 **Prompt 与运行策略完全数据化可安全热更新** 的通用个人 Agent OS 生产级执行引擎。

---

## 1. 执行摘要与核心发现

1. **零新增强制 npm 依赖（`0` 依赖膨胀）**：
   - 仓内已安装的 **`@earendil-works/pi-ai@1.10.0`（MIT）** 已经原生内置了本次升级所需的 3 组关键工业级基础设施（此前 `S2` v1 未充分启用）：
     1. **增量转录本与分段 System Prompt 协议**（`pi-ai/dist/utils/transcript.js:23-217`, `types.d.ts:379-395`）：`SystemMessage { sections, toolsAdded, toolsRemoved }`、`normalizeContext`、`getCurrentSystemMessage`、`getCurrentTools`、`getToolStateChanges`、`resolveTranscript`、`resolveTranscriptTools`，自动按底层模型能力决定保留对话中系统增量（保 KV/Prompt Cache 前缀）或折叠回头部；
     2. **跨 18+ 厂商的上下文超窗与截断判定**（`pi-ai/dist/utils/overflow.d.ts:59-70`）：`isContextOverflow(msg, contextWindow)` 与 `isRecoverableLength(msg, desiredMaxOutput)`，覆盖 Anthropic / OpenAI / Gemini / xAI / Groq / Mistral / OpenRouter / Together / DeepSeek / Qwen / z.ai / Xiaomi MiMo 等显式报错、静默超窗与零输出截断；
     3. **精细化瞬态重试分类器**（`pi-ai/dist/utils/retry.js:4-274`）：`isRetryableAssistantError` 与 `retryDelayMs`，在 60+ 真实断流/5xx/429/HTTP2/WebSocket 瞬态模式上放行重试，同时对月度配额、计费耗尽等不可重试 429 严格 fail-fast。
   - 仓内已安装的 **`diff@9.0.0`（BSD-3-Clause）**、**`@modelcontextprotocol/sdk@1.32.3`（MIT）**、**`zod@4.6.7`（MIT）**、Node `v26.15.1` 原生 `path.matchesGlob` + `AbortSignal.any` + `node:sqlite` + `fs.watch` + `JSON.parse`，以及宿主机已验证的 `bwrap 0.11.1` 与 `rg 15.1.0`（加纯 Node 回退），**100% 覆盖全部 11 大靶点（含外置 Prompt/Policy 安全热更新），无需引入任何新 npm 包**。
2. **`S2` 必须继续独立编译在 Ring-1 `packages/vm` 之上（绝不黑盒包裹 `pi-coding-agent`）**：
   - `pi-agent-core` / `pi-coding-agent`（MIT）是绝佳的白盒工程参考源（已逐行精读 `agent-loop.js`、`system-prompt.js`、`agent-session.js`、`resource-loader.js`、`settings-manager.js`、`compaction/*`、`tools/{edit-diff,grep}.js`）；
   - 但 `pi-coding-agent` 面向纯软件开发终端（默认依赖 `bash`/`.gitignore`/`cwd`），且其 `AgentSession` 循环位于 Silan Ring-1 VM 之外，无法原生强制 `handleTighten`、`loopBounded` 燃料守恒、`parReduce` 并发只读归约、`< 200ms` `authority_epoch` 熔断、Space KEK 加密存证与 Ring-0 2PC 共改。因此 **`S2` 保持 Ring-1.5 纯编排核（`packages/cognition/src/s2-*.ts`，零 I/O 导入）+ Ring-2 适配器直接采用 `pi-ai` MIT 原语 + Rank-8 原子热加载资产层** 的分层边界。
3. **文件体量红线预警（`BOUNDARY-1` `<= 600 LOC`）**：
   - 现有 `S2` 与守护进程核心文件已全部逼近 `600 LOC` 上限：`apps/daemon/src/routes.ts`（`599` 行）、`apps/daemon/src/index.ts`（`597` 行）、`packages/ports/src/model/model-port.ts`（`593` 行）、`apps/daemon/src/s2-saga-backend.ts`（`592` 行）、`apps/daemon/src/routes-runtime.ts`（`583` 行）、`packages/cognition/src/s2-kernel.ts`（`566` 行）、`apps/daemon/src/s2-tool-backend.ts`（`533` 行）、`packages/ports/src/executor/s2-adapter.ts`（`526` 行）。
   - **结论**：v2 升级**严禁**向上述热文件硬塞代码（`routes.ts` 保持 0 新增行，新增路由通过 `routes-s2.ts` 委托注册；`index.ts` 抽离停机与资产加载辅助；`s2-saga-backend.ts` 抽离 `purgeBotOwnedSpaceS2Artifacts`），必须按职责拆出高内聚模块（`s2-prompt.ts`、`s2-policy.ts`、`s2-asset-loader.ts`、`s2-middleware.ts`、`s2-recovery.ts`、`s2-steering.ts`、`s2-file-patch.ts`、`s2-trajectory-store.ts`、`s2-mcp-plugin.ts`、`s2-doc-search.ts`、`s2-resume-runner.ts`、`model-transcript.ts` 等），同步压低热文件水位。
4. **前沿论文与生产实践双警示**：
   - **压缩自诱活锁（Self-Induced Livelock，`arXiv:2612.29384`）**：当上下文压缩反复驱逐模型工作集所需文件时，模型陷入“读→压→丢→重读”死循环（实测烧掉 `1.32 亿` 输入 token）。Silan v2 通过 `ToolResultVault` 无损外部化指针 + 摘要保留 `<read-files>`/`<modified-files>`/`<vault-refs>` + `S2CompactionLivelockGuard` 熔断器彻底防御。
   - **热更新与 Prompt Cache 冲突（Anthropic Prompt Caching + Pi/OpenCode Reload 对比）**：若热更新中途修改进行中多步 Loop 的系统提示或工具声明，将瞬间击穿整轮 KV 缓存；若配置/模板加载期无原子快照与回滚，半写文件或误粘密钥/时间戳将直接导致服务异常或缓存雪崩。Silan v2 实行 **Run-Scoped 不可变快照锁（`promptBundleHash` + `policyHash`）+ 加载期缓存安全与密钥双门禁 + 校验失败自动回退上一有效快照 + 软策略/硬安全顶盖严格分权**。

---

## 2. Silan `S2` v1 逐行 X 光体检（11 大升级靶点代码锚点）

下表逐项给出当前 `feat/s2-harness-v2` 基线（`1572ebd`）的精确代码锚点、实证缺口与根因：

| # | 升级靶点 | 现状精确锚点（`file:line`） | 实证缺陷与生产影响 |
| :-: | :--- | :--- | :--- |
| **1** | **可组合、保缓存分段 System Prompt** | `apps/daemon/src/runtime-tools.ts:36-42`（历史 `1572ebd:apps/daemon/src/runtime-tools.ts#L36-L42`）<br>`apps/daemon/src/routes-runtime.ts:469,489`（历史 `1572ebd:apps/daemon/src/routes-runtime.ts#L469`）<br>`apps/daemon/src/routes-bot-turn.ts:336,364`（历史 `1572ebd:apps/daemon/src/routes-bot-turn.ts#L336`）<br>[`packages/ports/src/model/stream-helpers.ts:91-181`](../../../packages/ports/src/model/stream-helpers.ts#L91-L181) | `STATIC_SILAN_SYSTEM_PREFIX` 仅硬编码 3 句静态英文；不随实际挂载工具动态拼装 `toolSnippets` / `toolGuidelines`、不承载 Space 自定义指令/上下文文档、不声明模型身份（Pi 实测 Qwen 等模型缺少身份声明时推理质量明显下降），且 `buildPiContext` 只支持平坦 `systemPrompt`，无法通过 `SystemMessage.sections` 增量 patch 保住 Prompt Cache 前缀。 |
| **2** | **`lightweight` 正则误裁写/算工具** | [`packages/ports/src/model/turn-routing.ts:54-77`](../../../packages/ports/src/model/turn-routing.ts#L54-L77)<br>`apps/daemon/src/executor-turn-bridge.ts:183-193,360-361`（历史 `1572ebd:apps/daemon/src/executor-turn-bridge.ts#L183-L193`）<br>[`packages/cognition/src/s2-kernel.ts:223-229`](../../../packages/cognition/src/s2-kernel.ts#L223-L229) | `classifyTurnWeight` 第 72–75 行把所有 `length <= 40 && wordCount <= 8` 且未命中 `HEAVY_INTENT_RX` 的短句判为 `lightweight`（如 `"把昨天账单改一下"`、`"算下128乘37"`、`"把标题改成春天"`、`"update my notes"`）；随后 `executor-turn-bridge.ts:361` 将 `toolSelection.tools` 传作 `allowedTools`，导致 `runS2ExecutionLoop` **整轮永久剔除**写/算/验收/确认及外部 MCP 工具，且循环内无法按需展开。 |
| **3** | **双层循环：软插话（Steering）+ 追问（Follow-Up）** | `packages/cognition/src/s2-kernel.ts:400-535`（历史 `1572ebd:packages/cognition/src/s2-kernel.ts#L400-L535`）<br>[`apps/daemon/src/types.ts:260-264`](../../../apps/daemon/src/types.ts#L260-L264)<br>`apps/daemon/src/executor-turn-bridge.ts:302-306`（历史 `1572ebd:apps/daemon/src/executor-turn-bridge.ts#L302-L306`） | 当前仅单层 `loopBounded`，`deps.activeS2RunAborts` 仅持 `AbortController`。用户发现方向跑偏只能硬 `Abort` 重头来过，无法中途无损纠偏，也无法在运行中排队下一条跟进追问。 |
| **4** | **`stopReason === "length"` 截断工具参数防御** | [`packages/cognition/src/s2-kernel.ts:421-427`](../../../packages/cognition/src/s2-kernel.ts#L421-L427)<br>[`packages/ports/src/executor/s2-adapter.ts:384-396`](../../../packages/ports/src/executor/s2-adapter.ts#L384-L396)<br>[`packages/ports/src/model/model-port.ts:397-409`](../../../packages/ports/src/model/model-port.ts#L397-L409) | `s2-kernel.ts:422-426` 未拦截 `stopReason === "length"`，输出超长被 `partial-json` 补全的半残 `toolCalls` 会直接被执行；且 `s2-adapter.ts:391` 在流式阶段（尚未获知最终 `stopReason` 前）即过早发出 `tool_start`。 |
| **5** | **真实时工具生命周期与进度流** | [`packages/ports/src/executor/s2-adapter.ts:384-396,443-458`](../../../packages/ports/src/executor/s2-adapter.ts#L443-L458)<br>[`packages/contracts/src/v04-waveC.ts:298-328`](../../../packages/contracts/src/v04-waveC.ts#L298-L328)<br>`apps/daemon/src/runtime-single-turn-fallback.ts:290-352`（历史 `1572ebd:apps/daemon/src/runtime-single-turn-fallback.ts#L290-L352`） | `s2-adapter.ts:450-456` 直到整轮 `runS2ExecutionLoop` 结束后才一次性批量补发 `tool_end`；`ExecutorEventSchema` 缺少 `tool_update`（沙箱 stdout / 检索进度），SSE 管线也未实时推送 `tool_start`/`tool_update`/`tool_end`。 |
| **6** | **单步瞬态自动重试 + 上下文超窗自动摘要续跑** | [`packages/ports/src/executor/s2-adapter.ts:423-432`](../../../packages/ports/src/executor/s2-adapter.ts#L423-L432)<br>[`packages/cognition/src/s2-folding.ts:52-157`](../../../packages/cognition/src/s2-folding.ts#L52-L157)<br>[`packages/ports/src/model/error-mapping.ts:205-253`](../../../packages/ports/src/model/error-mapping.ts#L205-L253) | 任何一步模型调用遇到 `429/503/529/断流` 都直接抛异常终止整轮（白扔前 `1..k-1` 步成果）；`S2ChunkFolder` 仅折叠工具输出，对长对话历史级 `context_overflow` 无自动结构化摘要压缩与续跑能力。 |
| **7** | **持久化 `S2` 多步轨迹 + 人类审批后原地续跑（True Resume）** | `apps/daemon/src/routes-s2.ts:211-266`（历史 `1572ebd:apps/daemon/src/routes-s2.ts#L211-L266`）<br>[`packages/cognition/src/s2-coedit-recovery.ts:10-185`](../../../packages/cognition/src/s2-coedit-recovery.ts#L10-L185)<br>`apps/daemon/src/routes-runtime.ts:336-349,437-441`（历史 `1572ebd:apps/daemon/src/routes-runtime.ts#L437-L441`） | `chat_turns` 仅存纯文本问答，跨轮丢失 `toolCalls`/`toolResults` 与 `ToolResultVault` 证据引用（`recall_evidence` 跨轮失效）；审批 `/s2/fibers/:fiberId/resume` 仅落盘批改或返回 `confirmed`，不会把审批结果回填给 `S2` 原地续跑后续步骤。 |
| **8** | **统一插件化 Loop 钩子 + Space 外部 MCP 并入 `S2`** | [`packages/cognition/src/s2-kernel.ts:312-339`](../../../packages/cognition/src/s2-kernel.ts#L312-L339)<br>`apps/daemon/src/s2-tool-backend.ts:78-440`（历史 `1572ebd:apps/daemon/src/s2-tool-backend.ts#L78-L440`）<br>[`packages/ports/src/mcp/index.ts:195-270`](../../../packages/ports/src/mcp/index.ts#L195-L270) | `s2-kernel.ts:312-339` 硬编码 `switch (desc.name)` 派发 9 个固定工具，缺乏 `prepareNextTurn`/`beforeToolCall`/`afterToolCall`/`finishTurn`/`runToolCall` 中间件；Space 已连接的外部 MCP 连接器无法参与 `S2` 多步循环。 |
| **9** | **重度实用工具升级（沙箱只读挂盘 / 精准局部 Patch / 高速检索）** | `apps/daemon/src/s2-tool-backend.ts:192-281`（历史 `1572ebd:apps/daemon/src/s2-tool-backend.ts#L192-L281`）<br>[`packages/sandbox/src/bwrap-args.ts:115-162`](../../../packages/sandbox/src/bwrap-args.ts#L115-L162)<br>[`packages/contracts/src/v05-s2.ts:71-79`](../../../packages/contracts/src/v05-s2.ts#L71-L79)<br>[`packages/cognition/src/s2-coedit-saga.ts:68-106`](../../../packages/cognition/src/s2-coedit-saga.ts#L68-L106) | ① `sandbox_compute` 仅靠 `<= 256 KiB` `stdin` 传数，无法分析 10MB CSV/账单/日志；② `files_patch_batch` 仅支持整文件 `newContent` 全量重写；③ `doc_search` 仅扫首层前 200 文件（跳过 `> 256 KiB`、不忽略 `node_modules`/`.git`、纯 `includes` 无正则/glob/上下文）。 |
| **10** | **真实 LLM 实战基准与抗摔打验证** | `evals/v0.5-s2-benchmark/run.ts:135-554`（历史 `1572ebd:evals/v0.5-s2-benchmark/run.ts#L135-L554`） | 当前 100% 依赖脚本化 `fauxProvider`，缺乏 `--live` 真实大模型端到端跑分及截断恢复、Steering、第 5 步 `503` 重试、超窗续跑、审批续跑、10MB CSV 挂盘等抗摔打专项测试。 |
| **11** | **Prompt 与 Loop 策略彻底从代码解耦 + 安全热更新（Hot-Reload）** | `apps/daemon/src/runtime-tools.ts:36-40`（历史 `1572ebd:apps/daemon/src/runtime-tools.ts#L36-L40`）<br>[`packages/cognition/src/s2-kernel.ts:19-20`](../../../packages/cognition/src/s2-kernel.ts#L19-L20)<br>[`packages/cognition/src/s2-folding.ts:8-10`](../../../packages/cognition/src/s2-folding.ts#L8-L10)<br>[`packages/cognition/src/s2-aci.ts:44,76,93,125-288`](../../../packages/cognition/src/s2-aci.ts#L125-L288)<br>[`packages/ports/src/model/turn-routing.ts:3`](../../../packages/ports/src/model/turn-routing.ts#L3)<br>`apps/daemon/src/isolated-runner.ts:123`（历史 `1572ebd:apps/daemon/src/isolated-runner.ts#L123`）<br>`apps/daemon/src/routes-sovereignty.ts:422`（历史 `1572ebd:apps/daemon/src/routes-sovereignty.ts#L422`）<br>`apps/daemon/src/runtime-single-turn-fallback.ts:73`（历史 `1572ebd:apps/daemon/src/runtime-single-turn-fallback.ts#L73`） | 静态系统提示、全部工具描述/指南、洁净室/改写/单轮续跑模板，以及 `maxToolSteps=12/24`、`K=4/6000/2400`、`LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET=1500`、读窗/沙箱超时等魔术数字散落在 `.ts` 源码常量中；调优一句 Prompt 或一个阈值都必须改源码并重启 daemon，且缺乏版本指纹审计、原子热切、自动回滚与“软策略 vs 硬安全顶盖”分权边界。 |

---

## 3. Track 1 — 前沿 SOTA 学术论文与工程实证机制（2024–2026）

在沿用 [`v0.5-research.md`](v0.5-research.md) §2.1 基石论文（SWE-agent `arXiv:2405.15793`、CodeAct `arXiv:2402.01030`、Agentless `arXiv:2407.01489`、SWE-Search `arXiv:2410.20285`、The Complexity Trap `arXiv:2508.21433`、Context-Folding `arXiv:2510.11967`、ReFold `arXiv:2610.07863`）基础上，补充 2025–2026 年针对 **Agent Harness 韧性、Prompt Cache 稳定、防压缩活锁与外置策略治理** 的核心前沿成果：

| 论文 / 工程文献 | 验证来源 / ID | 核心机制与消融结论 | Silan `S2` v2 精准映射 |
| :--- | :--- | :--- | :--- |
| **Self-Induced Livelock in LLM Agent Harnesses** *(Xu et al., 2026)* | `arXiv:2612.29384` | 证明当固定提示 + 摘要 + 工作集 + 缓冲超过压缩阈值（$p + S^* + w_j + g > \theta$）时，自动有损压缩会反复驱逐模型仍需查阅的文件，即使用确定性脚本代替 LLM 也会陷入“读→压→丢→重读”无限活锁（实测烧毁 1.32 亿输入 token）；需引入工作集追踪与重复状态熔断监控器。 | `S2ConversationCompactor` 强制保留 `<read-files>` / `<modified-files>` / `<touched-notes>` / `<vault-refs>` 工作集元数据，单轮上限可配且硬顶盖 `<= 2`（默认 `1`），并内置 `S2CompactionLivelockGuard`。 |
| **PACT: Harness-Side, Cache-Friendly Context Management** *(2026)* | OpenReview 2026 | 在 Harness 侧以零 Agent 回合开销将大体积工具输出原样外置归档并留下不可变短桩（immutable stub），在 BrowseComp-Plus / LOCA-bench 上节省 `>= 50%` 未命中缓存的输入 token 且准确率不降反升。 | 深化现有 `S2ChunkFolder` + `ToolResultVault`：将 `ToolResultVault` 加密持久化到 `artifacts/<cmp>/sessions/s2_vault_<sha256_32>.enc.json`（按条目记录 `producerBotId` 支持多主体隔离遗忘），并将短桩提示统一为 `recall_evidence`。 |
| **The Complexity Trap** *(NeurIPS 2025 DL4C)* & **ReFold** *(Oct 2026)* | `arXiv:2508.21433`<br>`arXiv:2610.07863` | 观察遮蔽（Observation Masking）在常规步内成本减半且不掩盖错误信号；仅在跨 chunk 边界或逼近窗口上限时执行可逆折叠/结构化摘要，避免每步改写历史破坏 KV Cache。 | **双层协同策略**：常规多步由 `S2ChunkFolder` 按可配置 `chunkSteps`（默认 `4`）做零 LLM 观察遮蔽；仅当逼近 `contextWindow - reserveTokens` 或触发 `isContextOverflow`/`isRecoverableLength` 时触发历史级结构化摘要压缩。 |
| **Anthropic Engineering: Effective Context Engineering & Tool Search** *(2025–2026)* | Anthropic Engineering Blog | ① 严格“静态优先”栈（System Prompt → Base Tools → Project Context → Append-only History），严禁在前缀注入时间戳或热改进行中会话的系统提示；② `defer_loading` / Tool Search 把长尾工具（如大量 MCP 工具）延迟按需激活；③ 摘要压缩独立请求不污染主缓存。 | ① 分段 `buildS2SystemPromptSections` + `diffSystemPromptSections` + **Run-Scoped 快照锁（`promptBundleHash`）**；② `activate_tools` 按需展开延迟/MCP 工具并通过 `SystemMessage { toolsAdded }` 增量声明；③ 摘要请求统一 `cacheRetention: "none"`。 |
| **OpenAI Codex Harness: `apply_patch` & Deny-by-Default Sandbox** *(2025–2026)* | OpenAI Engineering / `openai/codex` (Apache-2.0) | 局部结构化 patch 显著降低大文件改写的语法错误与 token 浪费；Linux 下坚持 `bwrap` 默认拒绝网络与最小挂载，失败即拒绝执行，提权通过结构化审批工具调用。 | `files_patch_batch` 增量支持精确替换 `edits[]` 与行区间 `lineEdits[]`；`sandbox_compute` 在 `--unshare-all` `bwrap` 中以 `--ro-bind` 暴露 Space 挂载目录并屏蔽 `.git`/`.env`/宿主敏感根。 |

---

## 4. Track 2 — 开源标杆源码深度拆解与热更新机制对比

### 4.1 仓内 `Pi`（`@earendil-works/pi-agent-core` & `pi-coding-agent`, MIT）实证源码对标

已逐行精读仓内安装的 `Pi` 1.10.0 源码，提炼出 8 项可直接迁移或通过 `pi-ai` 采用的工业级实践：

1. **分段可 Diff System Prompt（`pi-coding-agent/dist/core/system-prompt.js:73-158`）**：具名有序段 + `diffSystemPromptSections(previous, current)` 增量 patch，避免整段重写击穿缓存。Silan 适配为领域中性段（`preamble` / `tools` / `rules` / `model` / `workspace` / `space_instructions`，将用户可编辑的 Space 指令置于系统前缀之后以保系统级前缀缓存且不误杀自然钟点文本），且系统段文本来源于外置热加载 Prompt 资产包。
2. **增量工具声明（`pi-agent-core/dist/agent-loop.js:224-260` + `pi-ai/dist/utils/transcript.js:126-217`）**：`declareToolChanges` 计算 `{ toolsAdded, toolsRemoved }` 附着到系统消息，`pi-ai` 按厂商能力自动保缓存或平滑折叠。
3. **双层循环 Steering + Follow-Up（`pi-agent-core/dist/agent-loop.js:84-213`）**：内层每步工具后拉取 Steering，外层模型自然收尾前拉取 Follow-Up，支持 `"all"` / `"one-at-a-time"` 排空模式。Silan 将双层循环严格包裹在 Ring-1 `loopBounded` 燃料上限与 `validateRunBasis` 守卫之内。
4. **`stopReason === "length"` 截断工具调用防御（`pi-agent-core/dist/agent-loop.js:164-177,348-368`）**：截断时拒绝执行所有 `toolCalls` 并逐一结构化报错回填，引导模型拆批重发。
5. **实时工具流与钩子管线（`pi-agent-core/dist/agent-loop.js:372-639`）**：`tool_execution_start` → 参数校验 → `beforeToolCall` → `execute(..., signal, onUpdate)` → `afterToolCall` → `tool_execution_end`，并提供 `acceptingUpdates` 防迟到回调与统一 `runToolCall` 管线。
6. **瞬态自动重试 + 超窗自动摘要压缩（`agent-session.js:2547-2805,3254-3289` + `compaction.js:296-728`）**：基于 `pi-ai` `isContextOverflow` / `isRecoverableLength` / `isRetryableAssistantError` / `retryDelayMs` 严格分流；`findCutPoint` 绝不在 `toolResult` 中间切断；摘要附 `<read-files>` / `<modified-files>`。
7. **防破坏局部编辑（`tools/edit-diff.js:9-300`）**：先精确匹配，失败则在行尾空白/智能引号/破折号归一化空间匹配后按行回映原文件，完整保留未改动行字节与原 CRLF/LF 换行符，强制唯一性与非重叠。
8. **外置资源与分层设置热重载（`resource-loader.js:580-730` + `settings-manager.js:19-160`）**：
   - `Pi` 通过 `ResourceLoader` 将提示模板外置到 `~/.pi/agent/prompts/` 与 `.pi/prompts/`，通过 `SettingsManager` 做全局→项目深合并（`deepMergeObjects`）并支持 `/reload` 显式重载与诊断错误收集（`promptDiagnostics` / `settingsErrors`）；
   - **局限**：`Pi` 的 `settings.json` 允许未校验写入（注释第 81 行 `Settings files are not validated`）、项目级配置需额外 trust 门控，且 `Pi` 在 `/reload` 时可能中途改变当前会话的 prompt 影响缓存。

### 4.2 开源标杆 Prompt / Config 热更新机制横向对比（Pi vs. Claude Code vs. OpenCode vs. Silan v2）

| 维度 | Pi (`pi-coding-agent`, MIT) | Claude Code (工程参考，非开源采用) | OpenCode (`anomalyco/opencode`, MIT) | **Silan `S2` v2 目标架构** |
| :--- | :--- | :--- | :--- | :--- |
| **外置资产格式** | Markdown + frontmatter + `settings.json` | `CLAUDE.md` + Markdown commands + `settings.json` | Markdown + YAML frontmatter + `opencode.jsonc` | **纯 JSON + 纯 Markdown**（0 新增 YAML/JSONC 解析依赖，Node 原生 `JSON.parse` + `zod` v4 严格校验） |
| **分层优先级** | 内置 → 用户全局 → 项目目录 → 扩展 | 托管策略 → 用户 → 项目 `CLAUDE.md` | 系统策略 → 项目 → 用户全局 → 包默认 | **仓内默认资产 (`config/s2/`) → `<dataDir>` 运行时覆盖层 → Space / 协作者 / 流程软策略覆写** |
| **热更新触发** | 显式 `/reload` | 会话启动 / 指令重载 | 文件监听 `fs.watch` 自动热重载 | **双通道**：监听目录级（防 Linux `inotify` 原子 `rename` 丢 inode）去抖 `fs.watch`（150ms）+ 显式人类受控 API `POST /api/settings/s2-assets/reload` & `PUT /api/settings/s2-policy`（全经进程内异步互斥锁串行化） |
| **竞态与坏配置防护** | 记录 diagnostics，未严格 Schema 阻断 | 启动/命令级校验 | 策略文件解析失败回退 | **不可变快照原子切换 + 校验失败 100% 自动回退上一有效快照 + `openSync(O_RDONLY \| O_NOFOLLOW)` 与 `fstatSync(fd)` 零 TOCTOU 反符号链/硬链与文件大小上限** |
| **Prompt Cache 保护** | 重载后下步可能变化 | 静态前缀不可变，靠消息追加 | 监听刷新配置 | **Run-Scoped 快照锁**：进行中多步 Loop 锁定开跑时的 `promptBundleHash`/`policyHash`，仅对新回合生效；加载期强制 `assertStaticPrefixCacheSafe` + `PreSendSecretScanner` |
| **安全边界隔离** | 项目 trust 门控 | 托管权限策略覆盖用户配置 | `opencode.jsonc` 二元拒绝策略优先于“始终允许” | **软策略 vs 硬安全顶盖严格分权**：软策略绝不能放宽 Ring-0 fuel、费用上限、`authority_epoch` 熔断、2PC 审批、泄漏防火墙、沙箱隔离或绝对步数顶盖；越界配置直接拒载 |

### 4.3 Build vs. Adopt 许可证合规矩阵

| 能力域 | 选型 / 标杆参考 | 已核验版本 & 许可证 | 决策 | 边界与合规说明 |
| :--- | :--- | :--- | :---: | :--- |
| **增量转录本、超窗判定、瞬态重试分类** | `@earendil-works/pi-ai` *(已安装)* | `1.10.0` · **MIT** | **Adopt** | 仅在 Rank-7 `packages/ports/src/model/` 调用，绝不泄露到 Ring-1.5 `packages/cognition`。 |
| **Unified Diff 生成** | `diff` (`kpdecker/jsdiff`) *(已安装)* | `^9.0.0` · **BSD-3-Clause** | **Adopt** | 复用在 `s2-coedit-saga.ts`，全文件与局部 patch 统一 Diff 预览。 |
| **Glob 路径过滤 & 热更新监听** | Node.js 原生 `path.matchesGlob` + `fs.watch` + `JSON.parse` | Node `v26.15.1` 内置 | **Adopt** | 零新依赖，避免引入第三方 YAML/glob/watcher 包膨胀。 |
| **高速有界文件检索** | Host `rg` (`ripgrep 15.1.0`, MIT/Unlicense) + 纯 Node 流式回退 | 已实测 `/usr/bin/rg` | **Adopt + Fallback** | 无 shell `spawn` + 逐命中 `PathGuard` 复核；缺失 `rg` 时无缝回退至 `PathGuard` + `regex-guard.ts`。 |
| **外部 MCP 客户端协议** | `@modelcontextprotocol/sdk` *(已安装)* + 现有 `McpConnectorManager` | `1.32.3` · **MIT** | **Adopt** | 100% 复用既有 `(connectorId, spaceId)` 隔离、SSRF 拦截、`classifyMcpToolCall` 与 Ring-0 2PC。 |
| **`S2` 编排核、中间件、Steering、压缩器、局部 Patch、加密轨迹、Prompt/Policy 热加载资产管理器** | 洁净室设计（参考 `pi-agent-core` MIT、`openai/codex` Apache-2.0、`anomalyco/opencode` MIT、`cline/cline` Apache-2.0、`aaif-goose/goose` Apache-2.0；洁净室架构参考 `Claude Code`） | Clean-room over frozen Ring-0/1 | **Build（批准豁免）** | 保持 `packages/cognition/src/s2-*.ts` 纯净零 I/O，在 frozen Ring-1 VM 与 Space KEK 闭环内强制安全不变量；资产文件 I/O 严格收口在 Rank-8 `apps/daemon/src/s2-asset-loader.ts`。 |
| **显式排除项** | `@anthropic-ai/claude-agent-sdk`（商业条款、`BOUNDARY-2` 禁止）、黑盒包裹 `pi-coding-agent`、非宽松协议依赖（GPL/AGPL/MPL-2.0） | 禁止安装 / 禁止拷贝源码 | **Reject** | 严守 `TECH_STACK.md` §3.2 与 `tests/boundary.test.ts`。 |

---

## 5. 全人类用户视角审查（Universal Human-First Validation）

本次 11 大升级以 **写作者 / 小店主 / 开发者** 3 类真实个人用户共同验证，严禁在 OS 核心原语、外置默认 Prompt 资产包或软策略 Schema 中硬编码开发者中心词汇：

1. **长篇写作者 / 研究者**：外置 `system-preamble.md` 与 `space_instructions` 领域中性，写作者可在 Space 放一份写作体例说明并在不重启服务下热更新润色风格模板；短句修改不再误裁工具；5 万字长稿支持智能引号友好的局部 patch + 一键撤回；中途可软插话调整语气；跨轮 `recall_evidence` 无损回读档案原文。
2. **小店主 / 运营者**：10MB POS 流水与银行对账单直接 `--ro-bind` 只读挂盘在 `bwrap` 零网络复算；短句 `"算下上月毛利"` 拥有完整算/写能力；审批薪资或采购**待确认**卡片后 `S2` 自动原地续跑完成汇总与**动态笔记**更新；外部记账/日历 MCP 工具原生入循环且写操作强制 2PC；店主或顾问可在不重启下微调工具步数/超时软策略。
3. **软件开发者**：`doc_search` 毫秒级正则/glob 扫描（默认忽略 `.git`/`node_modules`/`dist`）+ `PathGuard` 防逃逸；超长参数截断自动报错自愈；第 5 步 `503` 自动单步重试不丢前 4 步；超窗自动摘要保留已读/已改文件清单且防活锁；外置 Prompt 包 + `promptBundleHash` 指纹使提示词工程与 `--live` 基准迭代完全脱离发版周期。

---

## 6. 关键设计结论（直接输入 `s2-harness-v2-plan.md`）

1. **4 小波均衡切片（覆盖全部 11 大靶点，每波估算 `2,000–2,700 LOC`，单波独立闭环与 1–2 轮审查收口）**：
   - **Wave S2-W1**：**外置 Prompt 资产包 + 结构化 Harness Policy + 原子安全热更新引擎（靶点 #11 核心）** + 可组合分段保缓存 System Prompt（靶点 #1）+ 修复 `lightweight` 误裁与循环内 `activate_tools`（靶点 #2）+ `stopReason === "length"` 截断防御（靶点 #4）+ 真实时 `tool_start`/`tool_update`/`tool_end` 流（靶点 #5）；
   - **Wave S2-W2**：双层循环 Steering + Follow-Up 与受控注入 API（靶点 #3）+ 单步瞬态自动重试 + 对话历史级压缩（消费外置 `compaction*.md` 与 `policy.compaction`）+ 超窗自动续跑与防自诱活锁（靶点 #6）；
   - **Wave S2-W3**：统一 `S2Middleware`/`S2ToolRegistry` 插件化管线 + Space 外部 MCP 工具并入 `S2`（靶点 #8）+ 加密持久化 `S2` 多步轨迹 / `ToolResultVault` / 审批后原地续跑（True Resume，锁定原 `promptBundleHash`/`policyHash`）与 0 字节**彻底遗忘**闭环（靶点 #7）；
   - **Wave S2-W4**：三大重度工具实战升级（`sandbox_compute` `--ro-bind` 挂盘 + 流式输出、`files_patch_batch` 精准局部 patch、`doc_search` `rg --json` + 纯 Node 回退，全部超时/上限参数消费热更新 Policy，靶点 #9）+ 离线 23 项抗摔打回归（含热更新原子回滚与 Run-Scoped 快照锁验证）+ `--live` 真实大模型基准（靶点 #10）。
2. **严格向后兼容与零前端改动**：
   - 保留 `STATIC_SILAN_SYSTEM_PREFIX` 导出与纯问候/多句寒暄（含 `"ok, thanks!"`）`lightweight` `< 1500t` 红线（保障 `eval:v02` 与 `tests/v02-model-port.test.ts` 回归全绿）；
   - 本后端专班 **0 修改 `apps/web/**`** 且 **0 改动 `packages/contracts/src/runtime.ts` 的 `DAEMON_EVENT_TYPES`**（保障 `apps/web/tests/perf-and-bugs.test.ts` 锁步测试 100% 绿），新增专用 WS 事件类型沉淀在方案 §6.3 交由前端集成阶段一并同步。
