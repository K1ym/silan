# Alma vs Silan 代码级架构审计复核与借鉴分析

> **调研基线**：
> 1. 审阅输入：独立架构审计报告 *Alma vs Silan: Code-Level Architecture Audit*（对比 `yetone/alma`、`yetone/alma-relay` 与 `K1ym/Silan`，报告统计基线对应 Silan 已发布基线 `fd0f6d0`）；
> 2. Silan 侧全量源码核实：针对审计报告中每一项涉及 Silan 的断言，在当前本地工作树（`HEAD = fd0f6d0` + 独立演进中的后端增量）逐文件逐行复核，涉及 `packages/{ports,cognition,memory,sandbox,secrets,kernel}`、`apps/daemon/src`、`tests/` 及 [NOW.md](../product/NOW.md)；
> 3. 本文仅作事实核查、事故规律提炼与可逆建议供 Lev 决定，**不修改任何源码、Schema、路线图或冻结层**。
>
> **未核实边界声明**：本工作区**未独立克隆或直接读取** `yetone/alma` 与 `yetone/alma-relay` 仓库源码；文中关于 Alma / `alma-relay` 内部文件（如 `threadStateLedger.ts`、`memory-sleep-helpers.ts:182`、503 份 `postmortem/` 与 4,622 个测试文件）的描述均转引自上述输入审计报告，未在本地复验其上游实现；而 **Silan 侧全部现状、代码行号与修正结论均已在本机源码 100% 实证核实**。

---

## 结论置顶

### 一段话结论

**输入审计报告对两大阵营的宏观定性准确——Silan 在内核安全、2PC 事务、`bwrap` 沙箱、防泄漏防火墙、CAS 并发防覆写与五作用域形式化记忆上构筑了显著护城河，而 Alma 在多端状态对账、跨执行器实操坑位与 503 份生产事故沉淀（postmortem）上经验更厚；但该报告对 Silan 现状存在三处关键过时或漏检**：① 报告列为 P0 的 `pi-adapter.ts`/`codex-adapter.ts` 未接入 `req.history` 问题在当前本地工作树**已完成有限送达修复**（B1 定向 23 项通过），真正残留的缺口是 Brain 轮次无 `botCompartmentId` 导致无法持久化原生会话；② 报告忽略了 Silan 已具备的 `s2-compaction.ts` XML 硬清单/零 LLM 兜底/防活锁守卫；③ 报告遗漏了 Silan 已实现的 X25519 + Ed25519 + XChaCha20-Poly1305 端到端加密信封（[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)），因此远端中继**绝不应**降级改用 `alma-relay` 的 P-256 密码套，只需借其零落盘出站 WSS 拓扑与 PM-266 `replaced` 接管态。对正处于**新前端零代码重开窗口期**的 Silan 而言，最具时效性的最高价值借鉴是：**在新前端写下第一行客户端状态管理代码前，立刻定死类 PM-011 的单一客户端状态对账契约**。

### 最重要的 5 条启发

1. **趁新前端尚未写一行客户端代码，先立「单一客户端状态对账契约（PM-011）」**：Alma 的 PM-011 踩出了所有多端 Agent 产品必撞的暗礁——过期 SWR 缓存覆写流式进行中回合；解法是桌面/iOS/Android 共用一份带单调时间戳栅栏与墓碑的 9 规则 `threadStateLedger.ts`。Silan 后端已有无竞态单调游标 `WsHub`（[ws-hub.ts#L39-L43](../../apps/daemon/src/runtime/ws-hub.ts#L39-L43)），且工作树旧前端已退役、设计系统刚定稿阶段 `1a`（[NOW.md#L7](../product/NOW.md#L7)），**此刻是零重构成本建立前后端单一对账契约的黄金窗口**。
2. **PM-024 实证为 Silan Memory 2.0「阶段 1 零依赖纯 TS `Int8` 向量表」背书，同时敲响中文聚类塌缩警钟**：Alma 在 `sqlite-vec` 动态扩展上踩齐了 `.dylib` 解包损坏、`macos/aarch64` 包名错误、macOS entitlements 缺失与维度变更重建表 Bug（PM-024），完全验证了 Silan 阶段 1 坚持纯 SQLite BLOB + `Int8` 量化的明智选择（[embeddings.ts#L62-L84](../../packages/memory/src/embeddings.ts#L62-L84)、[memory-v2-personal-wiki-research.md#L109-L114](memory-v2-personal-wiki-research.md#L109-L114)）。更关键的是，Alma `memory-sleep-helpers.ts:182` 披露了一个实战陷阱：使用 `multilingual-e5-small` 时**任意两条中文记忆余弦相似度全部 `> 0.7`**，导致整个记忆库在睡眠期塌缩成一个巨型簇（靠 `splitCluster` 才救回）——Silan 做中文混合检索与个人 Wiki 主题聚类前必须提前布防。
3. **B1 跨执行器接续已跨过“零历史”阶段，下一步应攻克「无 `botCompartmentId` 会话落盘 + 跨执行器 `active-work` 持久化（PM-357）」**：本地源码核实 `req.history` 已在 Pi 双路径与 Codex 适配器接通，但原生会话持久化仍强绑定 `req.botCompartmentId`（[pi-adapter.ts#L156-L186](../../packages/ports/src/executor/pi-adapter.ts#L156-L186)、[codex-adapter.ts#L216-L235](../../packages/ports/src/executor/codex-adapter.ts#L216-L235)），且跨 S2 / Pi / Codex 切换时缺少脱离消息数组的持久化 `active-work` 任务态与硬标识符回填。
4. **远端访问（B3 / 轻待命中继）实行「拓扑借壳、加密守己」**：保留 Silan 更强的 `X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305` + AAD 绑定 `fencingToken/authorityEpoch/seqNo` 信封与 DPoP + Ring-0 `CapToken` 授权（[e2ee-envelope.ts#L71-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L71-L120)、[pairing.ts#L40-L60](../../packages/ports/src/ime/pairing.ts#L40-L60)），只借鉴 `alma-relay` 的零落盘出站 WSS 穿透架构与 **PM-266 `replaced` 显式接管态**（防止双桌面复用同一配对码引发每秒互踢与手机读库分裂）。
5. **用极轻量的「事故回归门禁」落实 `AGENTS.md` 的「用机制代替口号」**：Silan 当前后端/CLI 测试文件数为 `77` 个，远少于 Alma 的 `4,622` 个与 503 份事故库。Silan 不应为了凑数字而堆砌冗余文档，但对每一个“真实复现过的高危回归”（如 A1 批改误报、B1 切换丢上下文、PM-363 类子进程 `argv` 改写），建立“1 个复现回归测试 + 简短根因索引”的机制化门禁，能把同类故障永久挡在门外。

---

## 1. 审计报告逐项事实核查（`fd0f6d0` 审计结论 vs 当前本地工作树实证）

输入审计报告基于已发布的 `origin/main`（`fd0f6d0`）静态快照撰写，部分结论与当前工作树（含尚未发布的后端进展与旧前端退役）存在差异，也存在若干漏检的已有能力。逐项核查如下：

| 审计条目 | 输入报告断言 | Silan 本地工作树源码实证 | 核查裁决与真实残留缺口 |
| :--- | :--- | :--- | :--- |
| **1. `pi-adapter` / `codex-adapter` 跨执行器历史送达** | 报告列为 P0：`req.history` 计数为 `0`，切换执行器即丢历史 | **已修复（本地未发布增量）**：`pi-adapter.ts` 沙箱与进程内双路径（[pi-adapter.ts#L209](../../packages/ports/src/executor/pi-adapter.ts#L209)、[pi-adapter.ts#L378](../../packages/ports/src/executor/pi-adapter.ts#L378)）及 `codex-adapter.ts`（[codex-adapter.ts#L320](../../packages/ports/src/executor/codex-adapter.ts#L320)）均已调用 [formatExternalExecutorHistory](../../packages/ports/src/executor/s2-adapter-helpers.ts#L284)；B1 定向 23 项通过（[NOW.md#L71](../product/NOW.md#L71)） | **过时（反映 `fd0f6d0` 旧态 `TC-H`）**。<br>**真实残留缺口**：① 原生会话读写仍强依赖 `req.botCompartmentId`（[pi-adapter.ts#L156](../../packages/ports/src/executor/pi-adapter.ts#L156)、[pi-adapter.ts#L353](../../packages/ports/src/executor/pi-adapter.ts#L353)、[codex-adapter.ts#L216-L217](../../packages/ports/src/executor/codex-adapter.ts#L216-L217)），导致主智能体 Brain 轮次无法落盘原生会话；② 真模型跨执行器连续性尚未端到端验收。 |
| **2. 压缩期任务态存活（PM-357 对比）** | 报告称“未在适配器中核实到持久化的 active-work 块” | **部分漏检**：S2 引擎已有结构化 XML 清单（`<read-files>` / `<modified-files>` / `<touched-notes>` / `<vault-refs>`）、零 LLM 原始目标/最新指令兜底摘要与防活锁守卫（[s2-compaction.ts#L164-L299](../../packages/cognition/src/s2-compaction.ts#L164-L299)），以及空间级 `LivingSynthesis`（[synthesis.ts#L19-L26](../../packages/cognition/src/synthesis.ts#L19-L26)） | **部分准确**。<br>**真实残留缺口**：S2 的 XML 清单仅留在 S2 消息流检查点内，尚未下沉为跨 `S2 ↔ Pi ↔ Codex` 共享的独立持久化 `active-work` / `todos` 状态块与硬标识符回填机制。 |
| **3. 远端中继与 E2EE 加密** | 报告仅提及 `ime/pairing.ts`（DPoP + `CapToken`），建议照搬 `alma-relay` 的 `P-256 ECDH + AES-256-GCM` | **重要漏检**：Silan 已在 `packages/ports/src/nodes/` 实现更强的端到端信封——`X25519 + Ed25519 + HKDF-SHA256 + XChaCha20-Poly1305`，AAD 强绑定 `sender/recipient/leaseId/fencingToken/authorityEpoch/seqNo/expiresAtMs`，并配 `E2eeReplayGuard` 防重放/乱序（[e2ee-envelope.ts#L4-L120](../../packages/ports/src/nodes/e2ee-envelope.ts#L4-L120)）；`ime/pairing.ts` 另提供 1h 访问 / 30d 滚动续期 + DPoP + Ring-0 衰减 `CapToken`（[pairing.ts#L40-L60](../../packages/ports/src/ime/pairing.ts#L40-L60)） | **不可照搬其密码套**。<br>**真实残留缺口**：缺 `alma-relay` 式零落盘出站 WSS NAT 穿透中继、合盖待机信箱（[NOW.md#L83](../product/NOW.md#L83)）、以及多桌面冲突接管态（PM-266）。 |
| **4. 外部执行器工作目录 `forceScratchCwd: true`** | 报告将其列为与 Alma `pane cwd` 对比的差异项 | 源码确认为真（[pi-adapter.ts#L205](../../packages/ports/src/executor/pi-adapter.ts#L205)、[pi-adapter.ts#L372](../../packages/ports/src/executor/pi-adapter.ts#L372)、[codex-adapter.ts#L212](../../packages/ports/src/executor/codex-adapter.ts#L212)），但仅在无 `worktreeDir` 或无写权限时强制落入隔离 scratch 目录 | **非缺陷，是有意安全设计**：防止未授权外部执行器直接修改宿主工作目录；需要代码写盘时通过受控 `worktreeDir` + `allowFileWrite` 进入。 |
| **5. 测试文件规模** | 报告统计 Silan 为 `100` 个测试文件（vs Alma `4,622` 个） | 当前本地工作树实测 `*.test.ts` / `*.spec.ts` 共 **`77`** 个（差异源于旧前端已从工作树退役，`fd0f6d0` 含旧 Web 测试） | **基线差异已澄清**：后端核心安全/契约测试密度高，但多端客户端集成与回归用例基数确实偏薄。 |
| **6. Silan 核心安全与形式化记忆护城河** | 报告高度认可 Silan 的 `bwrap`、`OutboundLeakFirewall`、Ring-0 2PC、`PreStateMismatch` CAS 与 5 作用域记忆 | **100% 核实准确**：[sandbox/index.ts#L35-L38](../../packages/sandbox/src/index.ts#L35-L38)、[leak-firewall.ts#L66-L90](../../packages/secrets/src/leak-firewall.ts#L66-L90)、[s2-coedit-recovery.ts#L365-L395](../../packages/cognition/src/s2-coedit-recovery.ts#L365-L395)、五作用域最小披露与 0 字节彻底遗忘均在工作树完整生效 | **实证确认**：这些是 Silan 相对 Alma（`bunSandbox.ts` 默认开网、仅 `user_id + is_incognito`、软删归档）不可放弃的核心壁垒。 |

---

## 2. Alma 五大高价值生产事故（Postmortems）与对 Silan 的防雷映射

Alma 从 503 份事故复盘中提炼出的 5 个代表性案例，几乎全命中了 Silan 即将步入的**新前端重建、Memory 2.0 语义聚类、B1 外部执行器接续与 B3 多端远程中继**四大战区：

### 2.1 PM-011：客户端状态对账与流式回合覆写（最高时效性）

- **Alma 踩坑**：客户端使用 SWR/本地缓存异步拉取线程快照，过期快照返回时把正在流式生成的当前回合直接冲掉。
- **Alma 解法**：抽象出跨桌面、iOS、Android 共用的 9 规则纯逻辑对账模块 `threadStateLedger.ts`，用单调递增 `requestedAt` 栅栏和墓碑（tombstone）决定合并胜负。
- **对 Silan 的直接映射**：
  - Silan 后端 `WsHub` 已经实现了无竞态单调游标追赶（[ws-hub.ts#L39-L43](../../apps/daemon/src/runtime/ws-hub.ts#L39-L43)），且 A1/A2/A3 历史断点里恰恰包含“批准后刷新/断连状态错乱、旧暂停态回魂”（[NOW.md#L44-L55](../product/NOW.md#L44-L55)）。
  - 当前 Silan 旧前端已清空、新前端零行代码，应把**客户端状态对账器**做成纯 TypeScript 零框架依赖模块（放在 `packages/contracts` 或新前端共享纯逻辑层），在接第一条 WebSocket/HTTP 数据前就用纯单测锁定全部竞态规则（含 HTTP 快照落后于 WS 游标、断线重连乱序、审批提交与撤回并发、停止后迟到终态事件丢弃）。

### 2.2 PM-024 与中文 Embedding 塌缩：Memory 2.0 的两枚提前排雷针

- **事故 A（PM-024，`sqlite-vec` 跨平台打包与重建坑）**：Alma 遭遇 `.dylib` 解包损坏、错误的 `macos/aarch64` 包名、缺失 macOS entitlements、以及更换嵌入模型维度时虚表重建 Bug。
  - **对 Silan 的印证**：这从生产实战层面为 Silan [memory-v2-personal-wiki-research.md#L109-L114](memory-v2-personal-wiki-research.md#L109-L114) 的关键决定背书——**阶段 1 坚守 `node:sqlite` 普通 BLOB 表 + 纯 TS `Int8` 量化点积（0 新增原生依赖、同事务 `PRAGMA secure_delete` 物理清零），暂不引入 `sqlite-vec`**；且 Silan `memory_embeddings` 主键已按 `(entity_kind, entity_id, model_id)` 设计并记录真实 `dims`（[embeddings.ts#L64-L78](../../packages/memory/src/embeddings.ts#L64-L78)），天然规避换模型维度冲突。
- **事故 B（中文 Embedding 余弦相似度塌缩，`memory-sleep-helpers.ts:182`）**：
  - 审计报告指出常见误传（以为 Alma 生产检索阈值是 `0.7` / `max 10`，实际 `retrieve.go` 默认 `maxRetrievedMemories: 5, similarityThreshold: 0.1`，`0.75` 是睡眠合并阈值）；
  - 更致命的实战发现是：在 `multilingual-e5-small` 下，**任意两条中文记忆的余弦相似度全部高于 `0.7`**，各向异性导致睡眠聚类把整座中文记忆库合并成单一巨簇，最终靠强制 `splitCluster` 上限切分才兜底。
  - **对 Silan 的警示**：Silan 核心用户群包含大量中文笔记与记忆。Memory 2.0 与个人 Wiki 编译器（[personal-wiki-compiler.ts](../../packages/cognition/src/personal-wiki-compiler.ts)）若基于向量相似度做簇合并或冲突检测，**绝不可写死静态绝对余弦阈值（如 `0.75`）**，必须同时加上：① 按模型分位校准或中心化（mean-centering / z-score）相似度；② 最大簇规模硬上限与强制分裂守卫；③ 词法（CJK Trigram FTS5）+ 显式实体/反链共现双验，防止无关联中文笔记被错误融合。

### 2.3 PM-266：远程中继双机抢占战（B3 / 轻待命中继前置防线）

- **Alma 踩坑**：两台桌面设备复用同一配对码接入 `alma-relay` 时，互发 `4000` 踢下线并每秒重连，导致手机端读请求在两份本地 SQLite 间反复横跳、数据视图分裂。
- **Alma 解法**：在中继协议中引入显式终态 `replaced`——被新连接接管的旧连接收到 `replaced` 后停止自动重连，直至用户显式干预。
- **对 Silan 的直接映射**：Silan 正在规划 B3 两台真机验收与轻待命中继（合盖收消息、挂提醒与唤醒接手，[NOW.md#L82-L83](../product/NOW.md#L82-L83)）。在定义中继会话协议时，必须把 **显式 `replaced` 接管态 + 单调递增 `fencingToken` / `authorityEpoch`（Silan [e2ee-envelope.ts#L71-L78](../../packages/ports/src/nodes/e2ee-envelope.ts#L71-L78) 已内建）** 绑定在一起：旧桌面被接管即停止盲目重连，中继只做零落盘密文路由（只存 Token SHA-256 哈希与在线会话表）。

### 2.4 PM-357：压缩丢失内存态任务清单（与 Bunny 外置状态账本高度汇合）

- **Alma 踩坑**：进行中任务的待办列表仅存于内存/消息流，触发上下文压缩后模型立刻失忆、漏做或重复步骤。
- **Alma 解法**：持久化 `active-work.md` + `todos.json` + 确定性硬标识符回填（文件路径、分支、票号、命令结果哈希不经 LLM 转述）。
- **对 Silan 的直接映射**：与我们在 [MiniMax Bunny 调研](minimax-bunny-attention-harness-analysis.md) 中看到的“工作状态账本”完全指向同一个根解——**任何跨多步、跨压缩、跨执行器（`S2 ↔ Pi ↔ Codex`）必须存活的事实与未决项，不得只寄居在聊天消息数组里**。对 Silan 而言，应以受舱室隔离约束的结构化投影（复用 `LivingSynthesis` + 正在进行任务工作块）承载，在每次压缩与每次跨执行器切换时由代码确定性注入。

### 2.5 PM-363：外部 CLI 进程自我改写 `argv` 导致会话嗅探误判

- **Alma 踩坑**：`pi` 进程启动后会重写自身进程名，把 `--session` 参数从 `argv` 抹掉，导致依赖轮询进程参数的监控逻辑反复抖动为 `no_agent_session`、历史消失。
- **对 Silan 的直接映射**：Silan 的 `pi-adapter.ts` 通过受控子进程（`pi-worker-entry.ts`）或进程内 `SessionManager` 通信，并用加密舱室快照落盘，架构上比外部进程嗅探更干净；但一旦推进 B1 的 `Codex / Claude / Pi / ACP` 多执行器长生命周期托管，必须以 **Daemon 侧显式持有的 `runId / sessionId` 状态机** 为唯一真源，绝不通过解析外部子进程 `ps/argv` 猜测会话状态。

---

## 3. 对 Silan 的分级建议（严格遵守四环分层）

> 全部建议严格遵守 [AGENTS.md](../../AGENTS.md) 四环单向依赖与 `kernel-v0.1.1` 冻结边界，不向 Ring-0 引入任何业务名词。

### 3.1 可立即采纳（高 ROI、低成本）

1. **新前端建栈前置项 — 共享纯逻辑客户端状态对账器（Ring-2，对应 PM-011）**：在新前端进入实现期前，与 `WsHub` 游标协议对齐，先写出零 UI 框架依赖的纯 TS 对账器与竞态单测套（单调事件游标栅栏、过期 HTTP 快照拒绝覆写、墓碑、中断/审批终态幂等）。
2. **Memory 2.0 聚类防塌缩门禁（Ring-1.5，对应中文 Embedding 坑）**：在 `packages/memory` / `personal-wiki-compiler.ts` 进入中文语义聚类前，补充中文高各向异性测试夹具（模拟全对相似度 `> 0.7` 的嵌入输出），强制要求簇规模上限 + 相对分位/词法双验，避免整库合并。
3. **坚持不引入 `sqlite-vec` 为默认依赖（Ring-1.5，对应 PM-024）**：保持现有 `memory_embeddings` 纯 SQLite BLOB + `Int8` 量化路线，继续用 `VectorIndexPort` 隔离未来超 2 万条时的可选加速路径。

### 3.2 值得推进的最小实验（MVP）

| 编号 | 最小实验 | 涉及层级 | 最小验证方式 | 成功判据 |
| :--- | :--- | :---: | :--- | :--- |
| **MVP-A1** | **跨执行器持久化 `active-work` 快照 + Brain 原生会话存储解耦** | Ring-1.5 / Ring-2 (`packages/ports/src/executor`) | ① 在 `S2 ↔ Pi ↔ Codex` 交接入口注入确定性硬标识符与未决项短块（路径/修订号/本期例外/下一步）；② 为 Brain 轮次在受控 Space 舱室内提供显式会话槽位（不再因缺 `botCompartmentId` 跳过落盘），且遵守彻底遗忘联动清理 | B1 跨执行器连续性用例（`S2 → Pi → Codex → Pi` 与 `Codex → Codex`）在压缩与切换后硬标识符零丢失，且舱室销毁后 0 字节残留 |
| **MVP-A2** | **轻待命中继协议草案（零落盘 WSS + Silan E2EE + `replaced` 态）** | Ring-2 (`packages/ports/src/nodes`) | 复用 `e2ee-envelope.ts`（X25519/XChaCha20）与 `ime/pairing.ts`（DPoP/`CapToken`），在双机模拟单测中验证：中继零落盘、同配对码新主机上线触发旧主机进入 `replaced` 终态停止重连、旧主机迟到消息被 `fencingToken` 拒绝 | 双机接管零重连风暴、零状态脑裂、中继内存/磁盘零明文 |
| **MVP-A3** | **极简回归事故索引门禁** | 工程治理 (`tests/` + `docs/`) | 不建 500 份大目录，仅约定：每修复一类高危状态/安全/连续性回归，在 `tests/` 中固化命名回归用例并在研发契约中留 1 行索引（“现象 → 根因 → 对应回归测试文件”） | 每次 CI 确定性阻断已修过的同类回归，零文档维护膨胀 |

### 3.3 不建议照搬的部分

1. **绝不放弃 Silan 现有 E2EE 密码原语去换 `alma-relay` 的 P-256 套件**：Silan 现有 `X25519 + Ed25519 + XChaCha20-Poly1305` 与 `fencingToken/authorityEpoch` AAD 绑定在密码工程与权限集成上均优于独立 P-256 通道。
2. **绝不采用 Alma 的轻隔离策略（`bunSandbox.ts` 默认开网）或取消 `forceScratchCwd`**：个人 OS 的长期信任依赖可验证的安全边界，Silan 的 `bwrap`、`OutboundLeakFirewall`、Ring-0 2PC 与 0 字节彻底遗忘是不可妥协的护城河。
3. **绝不跟进 Go + MyGo WASM 跨语言重写或 `herdr` 终端窗格劫持路线**：Silan 的 TypeScript 四环架构与“共同工作现场（笔记/画布/个人工具）”定位天然一体，引入跨语言桌面与终端窗格耦合只会显著拉高全栈维护成本、偏离非开发者普通用户定位（[AGENTS.md](../../AGENTS.md)）。
4. **绝不直接安装 `sqlite-vec` 作为跨平台默认必选原生包**：PM-024 已给出充分的跨平台打包反例，保持纯 TS 零依赖基线即可覆盖绝大多数个人用户数年的活跃记忆规模。

---

## 4. 待 Lev 决定的问题

1. **客户端对账契约前置**：在设计系统阶段 `1b–5` 过渡到新前端工程初始化时，是否把“纯 TS 客户端状态对账器（对标 PM-011）+ `WsHub` 游标竞态单测”列为新前端首条必过门禁？
2. **B1 原生会话落盘范围**：针对 `pi-adapter.ts` / `codex-adapter.ts` 当前仅在 `botCompartmentId` 存在时保存原生会话的限制，是否允许主智能体 Brain 轮次在当前 Space 舱室内按同一彻底遗忘边界持久化外部执行器会话？
3. **B3 远程中继路线**：轻待命中继（合盖收消息、手机唤醒家机）是否定调为“零落盘出站 WSS 拓扑 + 显式 `replaced` 接管态 + 复用 Silan 现有 X25519/XChaCha20 E2EE 与 DPoP/`CapToken`”？
