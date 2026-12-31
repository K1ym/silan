# Silan v0.6 Track C — 同空间多上下文隔离与跨产物 Derive 溯源契约规范

> **状态**：设计契约与高保真原型待 Lev 签字（遵循 [FEATURE_MAP.md](FEATURE_MAP.md) Anti-Feature #7：未经高保真原型签字前不改动生产前端代码）。
>
> **配套高保真交互原型**：[v06-multi-context-derive.html](../design/prototypes/v06-multi-context-derive.html)
>
> **上位依据**：[PRODUCT_DIRECTION.md](../PRODUCT_DIRECTION.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [WORKSTREAMS_AND_MEMORY_EVOLUTION.md](WORKSTREAMS_AND_MEMORY_EVOLUTION.md) · [DESIGN.md](../../DESIGN.md) · [BRAND_GUIDELINES.md](../brand/BRAND_GUIDELINES.md)

---

## 0. 架构红线、四环落位与闭合检验

### 0.1 Ring-0 / Ring-1 零改动承诺

本规范全部能力严格落在 **Ring-1.5** 与 **Ring-2**，对冻结的 `packages/kernel/**`（Ring-0 `v0.1.1`）与 `packages/vm/**`（Ring-1）**零行修改**：

| 层级 | 模块落位（规划，本阶段仅定契约） | 职责边界 |
| :--- | :--- | :--- |
| **Ring-0（冻结 · 0 改动）** | `packages/kernel` | 仅提供不透明分区 `compartment_id`、全局/授权代际 `authority_epoch`、衰减令牌 `CapToken`、保全/遗忘态 `HoldShredState` 与三值闭包 `evaluateTernaryClosure`；**绝不学习任何线程作用域、派生模板或行业名词**。 |
| **Ring-1（冻结 · 0 改动）** | `packages/vm` | 继续承担步数燃料、时钟与能力守卫，零业务语义。 |
| **Ring-1.5（契约与认知）** | `packages/contracts`、`packages/memory`、`packages/notes`、`packages/cognition` | 定义领域中立的 `ThreadContextScope`、`ArtifactBinding`、`ThreadPromotionRecord`、`DeriveEdge`、`ProvenanceSnapshot`、`DeriveDriftReport`；扩展上下文预算裁剪、确定性三方漂移比对与 `derived_artifact_support_edges` 溯源闭包。 |
| **Ring-2（路由、配方与界面）** | `apps/daemon/src/routes/*`、`apps/daemon/src/services/*`、`packages/ui`、`apps/web` | 零原生 SQL 的 REST/SSE 路由、空间配方编排（`portable-space-recipes.ts`）、可插拔导出/渲染端口（`packages/ports`）、`ShredParticipantRegistry` 跨区遗忘清理，以及符合 `DESIGN.md` 的工作台交互。 |

### 0.2 闭合检验（Closure Test）与通用人类原语原则

1. **闭合检验**：安全隔离、撤权阻断、人工编辑保护与彻底遗忘级联均通过既有 Ring-0 原语（`compartment_id` + `authority_epoch` + `attenuateCap`）与 Ring-1.5 服务端归属校验完成，**无需让 Ring-0 感知“主线程/子线程/分镜/互动叙事/报价器”**。
2. **零开发者中心主义**：核心枚举（`ThreadContextScope`、`ArtifactKind`、`DeriveTransformMode`、`DeriveSyncPolicy`、`DeriveConflictResolution`）保持彻底领域中立。写作者的叙事分支与互动模板、创作者的公众号与视频分镜流、编辑/店主的比价工具演化，**一律作为 `SpaceRecipe` + 可插拔 `Port` + `SurfaceSpec` 模板表达**，永不写死进核心枚举或通用界面框架。
3. **不静默覆盖人工编辑**：沿用并扩展 [v0.5.9 笔记修订与写穿契约](../../packages/contracts/src/v059-notes-canvas-policy.ts) 和 [v0.5.6 个人软件三层分离契约](../../packages/contracts/src/v056-personal-software.ts)，任何跨产物派生或上游变更同步都必须尊重 `author: "user"` 段落/节点与 `humanOverrideLayer`。

---

## 第一部分：同空间多上下文隔离（空间主线程 vs. 产物专注子线程）

### 1.1 解决的真实断点

在现有实现（[conversations.ts](../../apps/daemon/src/routes/conversations.ts) 与 [runtime.ts](../../apps/daemon/src/routes/runtime.ts)）中，同一 Space 可以并存多条 `conversationId`，但每一轮对话在组装上下文时都拉取**同一套全空间视图**（完整 `SituationFrame`、空间级 L0/L1 记忆、空间工作记忆增量与跨空间张力联想）。这导致两类高频日用摩擦：

1. **主线被局部推敲淹没**：用户在某篇动态笔记里反复打磨三段措辞、或在画布里试排六个分镜方案，产生 30 轮试错对话；回到空间主线推进全局事项时，这些未定案的细枝末节要么混入空间摘要、要么逼迫用户重述当前大局。
2. **局部精修被空间杂音稀释**：用户打开一份特定成果（一篇草稿、一张画布、一个可运行模板）只想围绕其中两个段落做精细改写，却被塞入无关文件变更、其他待办承诺与跨空间联想，浪费上下文窗口并诱发“顺手乱改其他文档”的越界行为。

### 1.2 核心数据模型与绑定语义

所有空间内对话显式归属两种作用域之一（存量未绑定记录在读取期向后兼容地视为 `space_main`，零破坏性迁移）：

- **`space_main`（空间主线程）**：面向整个 Space 的目标、全局决策（`Mandate` / `Deliberation`）、双向承诺（`Commitment`）、跨产物协调与已确认里程碑。一个 Space 拥有一条活跃主线（可按需归档旧主线并开启新主线，历史主线只读可回看）。
- **`artifact_focus`（产物专注子线程）**：严格绑定到当前 Space 内的一份具名成果（`ArtifactBinding`），聚焦该成果的内容打磨、结构推演或派生准备。默认**每份成果维护一条可续接的活跃专注子线程**，用户也可在同一成果上显式另开一条命名推敲分支。

#### 核心绑定结构（领域中立）

| 字段 | 类型 | 语义说明 |
| :--- | :--- | :--- |
| `scope` | `"space_main" \| "artifact_focus"` | 线程上下文作用域 |
| `artifactBinding` | `ArtifactBinding \| null` | `space_main` 必为 `null`；`artifact_focus` 必填 |
| `artifactBinding.artifactKind` | `"note" \| "canvas" \| "surface_spec" \| "mounted_file"` | 复用 Silan 既有四类一等成果 |
| `artifactBinding.artifactId` | `Id` | Note ID、Canvas ID、`canvasId:nodeId` 或稳定 `mountId`（严禁把 [space-contents.ts](../../packages/contracts/src/space-contents.ts) 的一次性 `snapshotRef` 持久化为授权锚点） |
| `artifactBinding.subAnchor` | `{ blockIds?, nodeIds?, sectionId?, relativePath? }` | 可选的段落/节点/相对路径聚焦锚点 |
| `lifecycleState` | `"active" \| "parked" \| "archived"` | `parked` 为合上成果后的静默停泊态（再打开即无损续接）；`archived` 退出活跃检索 |
| `lastPulledSpaceCursor` | `number` | 该子线程最近一次显式拉入空间主线决定时的单调游标 |
| `lastPromotedAtMs` | `number \| null` | 最近一次将关键决定同步回空间主线的时间戳 |

存储落位：在 `daemon.sqlite` 新增只读/事务受控表 `conversation_context_bindings`（主键 `(space_id, conversation_id)`，带 `compartment_id` 索引以便彻底遗忘级联），与现有 `chat_turns` 及 `active_work` 保持 1:1 关联。

### 1.3 严格上下文隔离矩阵与 Token 预算配额

Ring-1.5 在 `runtime.ts` 第 4 步（确定性上下文组装）中，严格按 `ThreadContextScope` 执行两套不同的上下文投影与 `turn-context-budget.ts` 预算分配：

| 上下文切片 | `space_main`（空间主线） | `artifact_focus`（产物专注子线程） |
| :--- | :--- | :--- |
| **绑定成果正文 / 结构** | 仅目录摘要（标题、修订号、近期变化行），不整篇塞入全部草稿 | **一等主体（占动态窗 45%）**：加载绑定成果最新正文/画布节点/三层应用状态及 `subAnchor` 高亮片段 |
| **空间决策与约束** | 完整 `SituationFrame`、`LivingSynthesis`、有效 `Mandate` / `Deliberation` / `Commitment` | **精简只读决策锚点（≤ 10%）**：仅注入影响该成果的生效 `Mandate` 约束与已显式拉入（`Pulled`）的 `Deliberation` 摘要 |
| **本线程历史对话** | 仅 `space_main` 自身轮次（占 55% 预算） | 仅本 `artifact_focus` 子线程自身轮次（占 35% 预算），**不拉入主线闲聊，也不拉入兄弟子线程** |
| **跨产物派生血缘头** | 汇总空间内存在上游漂移的产物计数 | 精确加载绑定成果的直接上游来源（`DeriveEdge` 入口、源修订号与漂移状态）与直接下游清单 |
| **空间工作记忆增量 (`space-activity`)** | 接入 [space-activity-handoff.ts](../../apps/daemon/src/services/space-activity-handoff.ts) 增量：含各成果真实落盘事实与**已显式同步的决定**，**排除未同步的子线程推敲对话** | 不自动灌入无关成果事件；仅当主线新决策推进游标超过 `lastPulledSpaceCursor` 时，在界面作用域胶囊上温和提示可拉入 |
| **跨空间张力联想 (`TensionCard`)** | 默认按现有策略开启 | **默认关闭**（避免精修打断思路；用户可在单轮显式开启） |
| **后台记忆提炼写入作用域** | 遵循既有 `post-turn-distill.ts` 流程 | **硬锁 `scope: "conversation"`**：子线程试探性讨论绝不静默写入空间级 `LivingSynthesis`、空间 `Deliberation` 或个人长期记忆 |
| **默认写工具收窄** | 空间已授权范围 | **默认收窄至绑定成果本身**（及用户显式触发的 `Derive` 目标）；试图修改空间内其他成果必须走显式范围确认卡（`ApprovalSlip`） |

### 1.4 显式跨边界流转：双向同步与可逆溯源

隔离不是孤岛。子线程与主线之间只允许通过**两条显式、白盒、可撤回**的走廊交换信息：

#### A. 提炼并同步回空间主线（Distill / Promote to Space）

1. **触发方式**：用户在产物专注子线程中点击「同步关键决定回空间主线」，或勾选 1..N 条对话轮次发起提炼；当子线程促成实质性成果定稿时，Silan 可在回复末提供一条克制的单行建议（绝不自动落盘）。
2. **先预览、可编辑**：系统生成一份结构化的 `PromotionDraft`（包含 1–5 条平实结论、归类 `decision | finding | artifact_milestone | constraint`、关联的 `boundArtifactRef` 与确切修订号 `boundArtifactRevision`）。用户可删改任意一句后再确认。
3. **落盘与溯源**：确认后写入 `thread_promotions` 表、发出 `conversation.decision_promoted` 事件，并在**空间主线时间线**插入一张安静的「来自子线程的决定卡片」（带可点击出处标签，如 `来自《第三章大纲》专注对话 · 修订 5`）。若用户勾选“沉淀为空间判断”，则按 [domain.ts](../../packages/contracts/src/domain.ts) 创建正规 `Deliberation`（附证据引文）并在 `derived_artifact_support_edges` 登记来源边。
4. **一键可撤回**：主线卡片提供「撤回此条同步」。撤回后将其移出主线活跃上下文并复用 `memory-retraction-cascade.ts` 级联收回派生记忆，**原专注子线程记录与已保存成果正文毫发无损**。

#### B. 拉入空间新决定（Pull Space Decisions）

1. **温和感知**：当空间主线新增/翻转了 `Mandate` 或 `Deliberation`，导致空间决策游标超过某子线程的 `lastPulledSpaceCursor` 时，该子线程顶部的「上下文范围胶囊」显示安静圆点提示（`空间主线有 N 项新决定可拉入`）。
2. **不破坏前缀缓存与思考连贯性**：系统**不在用户打字中途静默塞入新提示词**。用户点击「拉入参考」后，后端原子拉取增量决定摘要，在子线程插入一条只读系统参考卡并推进 `lastPulledSpaceCursor`。
3. **安全例外（防旧权误写）**：若空间发生的是**硬约束翻转**（`mandate.flipped` / `authority_epoch` 推进）且子线程正准备执行写操作，执行门禁在落盘前强制提示并要求重新确认，绝不以过期前提继续写入。

### 1.5 与 Silan 既有原语及安全/治理不变量的耦合

1. **空间工作记忆（`space-activity`）**：沿用“事实与讨论分离”原则（[ARCHITECTURE.md §1.5](ARCHITECTURE.md#15-主对话共享能力与空间工作记忆)）。子线程中保存笔记/画布产生的 `note.updated`、`canvas.updated` 属于客观事实，正常记录于 `space-activity`；子线程内未定案的对话轮次绝不注入主线程 `prepareSpaceActivityHandoff` 摘要，直到显式 Promote。
2. **五作用域白盒记忆披露（`packages/memory`）**：严格保持 `global / space / conversation / bot / botInSpace` 五域体系，不发明第六套存储。当用户在 `artifact_focus` 子线程中 `@` 召唤具名协作者（Bot）时，其可见范围取**交集衰减**：`EffectiveScope = BotDisclosureGrant ∩ ArtifactFocusScope`，所有跨舱读取照常记入 `memory_access_log`。**跨线程零泄漏不变量**：子线程 A（绑定笔记 X）与子线程 B（绑定画布 Y）彼此的 `conversation` 域历史与私有记忆严格不可见。
3. **`S2` 压缩与断连续跑（`s2/trajectory-store.ts`、`s2/resume-runner.ts`）**：`RunBasisSnapshot` 与 `S2ResumeSnapshot` 扩展 `threadScope`、`artifactBinding` 及 `boundArtifactRevision`。长对话触发 L2 压缩或暂停恢复时，S2 自动锚定当前绑定成果的最新版本；若暂停期间用户亲手编辑了该成果，续跑仅追加紧凑的“暂停期间人工改稿增量”，**严禁覆写用户新改动**。
4. **Ring-0 遗忘（Forget / Shred）与撤权（Revoke）级联**：
   - **删除单条专注子线程**：仅清理该 `conversationId` 对应的对话轮次、S2 轨迹、`conversation_context_bindings` 行及 `conversation` 域记忆，**保留绑定成果本体**；已同步到主线的决定保留可审计摘要或按用户选项一并撤回。
   - **空间彻底遗忘（Forget）**：在 [shred-participants.ts](../../apps/daemon/src/services/shred-participants.ts) 的 `ShredParticipantRegistry` 注册 `thread-context-bindings`（`phase: "pre_store_purge"`）与 `thread-promotions` 清理参与者。销毁分区 KEK 时同步物理清除全部绑定记录、跨区引用、FTS5 索引与 WAL 残留（零改动 Ring-0）。
   - **撤权（Revoke）**：当 `WorkspaceGrant` 撤权、空间归档或 `authority_epoch` 推进时，`abortS2RunsForTarget` 同步中止该 Space 下**空间主线及全部产物专注子线程**的在跑任务，并令未确认的 `ApprovalSlip` 与过期的 Promote/Derive 草案失效。

### 1.6 REST / SSE / Contract 契约增量（仅设计规范，暂不改代码）

规划新增浏览器安全契约文件 `packages/contracts/src/v06-multi-context-derive.ts`（通过 `tsconfig.contracts-browser.json` 门禁，仅依赖 `zod`）：

```ts
// 规划契约预览（packages/contracts/src/v06-multi-context-derive.ts）
export type ThreadContextScope = "space_main" | "artifact_focus";
export type ArtifactKind = "note" | "canvas" | "surface_spec" | "mounted_file";
export type ThreadLifecycleState = "active" | "parked" | "archived";

export interface ArtifactSubAnchor {
  readonly blockIds?: readonly string[];      // Note block IDs
  readonly nodeIds?: readonly string[];       // Canvas node IDs
  readonly sectionId?: string;                // Note section ID
  readonly relativePath?: string;             // Mounted file safe relative path
}

export interface ArtifactBinding {
  readonly artifactKind: ArtifactKind;
  readonly artifactId: string;                // Stable ID (never ephemeral snapshotRef)
  readonly subAnchor?: ArtifactSubAnchor;
  readonly boundRevisionAtCreate?: number;
}

export interface ThreadContextBinding {
  readonly spaceId: string;
  readonly conversationId: string;
  readonly compartmentId: string;
  readonly scope: ThreadContextScope;
  readonly artifactBinding: ArtifactBinding | null;
  readonly lifecycleState: ThreadLifecycleState;
  readonly title?: string;
  readonly lastPulledSpaceCursor: number;
  readonly lastPromotedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface ContextVisibilitySummary {
  readonly scope: ThreadContextScope;
  readonly includedItems: readonly {
    readonly kind: "artifact" | "space_decisions" | "space_activity" | "derive_lineage" | "thread_history";
    readonly label: string;
    readonly detail?: string;
    readonly estimatedTokens: number;
  }[];
  readonly isolatedItems: readonly {
    readonly label: string;
    readonly reason: string;
  }[];
  readonly pendingSpaceDecisionCount: number;
  readonly latestSpaceCursor: number;
}

export interface ThreadPromotionRecord {
  readonly id: string;
  readonly spaceId: string;
  readonly sourceConversationId: string;
  readonly targetMainConversationId: string;
  readonly boundArtifact: ArtifactBinding | null;
  readonly boundArtifactRevision: number | null;
  readonly kind: "decision" | "finding" | "artifact_milestone" | "constraint";
  readonly title: string;
  readonly summaryBullets: readonly string[];
  readonly sourceTurnIds: readonly string[];
  readonly linkedDeliberationId: string | null;
  readonly linkedMemoryEntryIds: readonly string[];
  readonly status: "active" | "retracted";
  readonly actorId: string;                  // Server-derived strictly from auth context
  readonly createdAtMs: number;
  readonly retractedAtMs: number | null;
}
```

#### 规划 HTTP 路由与 SSE 事件（Ring-2 零原生 SQL）

| 方法与路径 | 说明 | 安全与归属不变量 |
| :--- | :--- | :--- |
| `POST /api/spaces/:spaceId/conversations` | 创建或定位指定 `scope` 与 `artifactBinding` 的对话（`findOrCreateByArtifact` 支持复开停泊子线程） | 校验空间访问权与非隔离/未遗忘态；绑定 `mounted_file` 时强制校验挂载白名单 |
| `GET /api/spaces/:spaceId/conversations` | 扩展现有列表返回每个会话的 `contextBinding`、`pendingSpaceDecisionCount` 与 `lifecycleState` | 向后兼容，旧客户端忽略扩展字段 |
| `GET /api/spaces/:spaceId/conversations/:convId/context-preview` | 返回白盒 `ContextVisibilitySummary`（驱动界面「上下文范围胶囊」） | 严格经过共享空间脱敏与五域披露过滤，不回吐越权标题 |
| `POST /api/runtime/turn` | 在现有请求体（[basis.ts](../../apps/daemon/src/runtime/basis.ts)）增加可选 `threadScope` 与 `artifactBinding`（若会话已绑定则以服务端绑定为准，防客户端伪造越权） | 服务端从 `conversation_context_bindings` 权威校验，拒绝将已绑定子线程篡改为 `space_main` |
| `POST /api/spaces/:spaceId/conversations/:convId/promote/preview` | 生成可编辑的 `PromotionDraft` 预览（0 写盘） | 仅限人类或受托范围内协作者触发 |
| `POST /api/spaces/:spaceId/conversations/:convId/promote` | 确认将关键决定同步至空间主线，落库 `ThreadPromotionRecord` | `actorId` 严格由服务端 `deriveVerifiedRouteActor(auth)` 生成，禁客户端伪造；写前过 `SensitiveWriteFirewall` |
| `POST /api/spaces/:spaceId/promotions/:promotionId/retract` | 一键撤回已同步决定并级联收回派生记忆 | 仅人类权威可撤回；不触碰原专注子线程 |
| `POST /api/spaces/:spaceId/conversations/:convId/pull-space-decisions` | 将主线自 `lastPulledSpaceCursor` 之后的新决定以只读锚点拉入子线程 | 原子推进 `lastPulledSpaceCursor` 并记录 `pulledDecisionIds` |

新增 Daemon SSE 事件（接入现有 `/api/events` 单调游标与 `WsHub`）：
- `conversation.scope_bound`
- `conversation.decision_promoted`
- `conversation.decision_retracted`
- `conversation.space_decisions_pulled`

---

## 第二部分：跨产物 `Derive` 与双向溯源流转

### 2.1 `Derive` 原语定位：与 `v0.5.9` 实时段落写穿的正交分工

Silan 已在 `v0.5.9` 交付跨画布实时段落引用写穿（[v059-notes-canvas-policy.ts](../../packages/contracts/src/v059-notes-canvas-policy.ts) 的 `refNoteId + refBlockId`）。二者解决完全不同、彼此互补的问题：

| 维度 | 实时引用写穿（`v0.5.9` Transclusion） | 跨产物派生（`v0.6` Derive） |
| :--- | :--- | :--- |
| **关系基数** | `1:1` 镜像同一段正文（双向实时同步） | `1..N → 1` 结构化转换（可从多篇笔记/文件/画布综合派生一份新成果） |
| **产物独立性** | 画布卡片只是源段落的窗口 | 目标成果是**独立一等 Artifact**（拥有独立修订史、结构、手改层与生命周期） |
| **形态转换** | 文本块 ↔ 画布块（同构） | 自由跨形态：动态笔记 → 无限画布、调研资料 → 长文笔记、画布/笔记 → `SurfaceSpec` 可运行模板、或经 Space Recipe 输出配方结构 |
| **上游改动时** | 实时镜像刷新 | **绝不静默覆盖下游手改**；确定性计算漂移并给出温和的「源稿已更新」选择性三方同步 |

### 2.2 领域中立的数据模型（`DeriveEdge` 与 `ProvenanceSnapshot`）

复用并扩展 Ring-1.5 既有溯源底座（[derived-artifact-provenance.ts](../../packages/cognition/src/derived-artifact-provenance.ts) 与 [v04-waveB-lineage.ts](../../packages/contracts/src/v04-waveB-lineage.ts)），新增两张零明文泄漏、完全领域中立的溯源表（落位于 `cognition.sqlite`）：

1. **`artifact_derive_edges`（跨产物派生边）**：
   - 记录 `targetRef`（`artifactKind + artifactId`，如派生出的 Canvas、Note 或 Canvas 内 `SurfaceSpec` 节点）与 `1..16` 个 `sources: DeriveSourceAnchor[]`（每个锚点锁定 `artifactKind`、`artifactId`、`spaceId`、`compartmentId`、`sourceRevision`、可选 `sourceBlockIds` / `sourceNodeIds`、`contentDigestSha256`）。
   - 记录 `transformMode`（纯领域中立枚举）：
     - `"extract_structure"`（提炼结构/大纲）
     - `"synthesize"`（多源综合成稿）
     - `"spatialize_canvas"`（空间化拆解至无限画布）
     - `"instantiate_surface"`（实例化为可运行 `SurfaceSpec` 个人工具/模板）
     - `"apply_recipe_template"`（按 Space Recipe 模板规则派生）
     - `"port_export_prep"`（生成面向外部可插拔端口的交付草稿）
   - 记录可选 `recipeId` / `playbookSlug`、同步姿态 `syncPolicy: "manual_review" | "notify_on_drift" | "detached"`、当前状态 `status: "synced" | "source_drifted" | "source_missing" | "detached" | "shredded_source"`，以及服务端派生的 `createdBy` 与 `lastSyncedAtMs`。
2. **`derive_region_mappings`（区域级基准快照 `ProvenanceSnapshot`）**：
   - 记录下游每一个由派生生成的局部单元（`targetRegionId`：Note `blockId`、Canvas `nodeId`、或 `SurfaceSpec` `ruleId`/`inputId`）对应哪些上游 `sourceAnchor`、派生当刻的 `baselineSourceHash` 与 `baselineTargetHash`。
   - **关键工程价值**：因为落盘了“上次同步当刻的基准哈希”，判断上游是否改动、下游是否被人类手改、以及二者是否发生三方冲突，**100% 为纯本地 O(K) 确定性哈希比对（0 LLM 调用、离线可用）**！

### 2.3 人工编辑保护与上游漂移（Upstream Drift）三方同步机制

#### 核心护栏：绝不静默覆盖人类手改

```
上游源稿变更 (note.updated / canvas.updated / file.external_modified)
    │
    ▼ [Ring-1.5 确定性漂移投影器 · 0 LLM 消耗]
比对 derive_region_mappings 中记录的 baselineSourceHash vs 上游最新内容哈希
    │
    ├─ 无实质变更 → 保持 status = "synced"（静默，0 打扰）
    │
    └─ 命中 N 处锚点变更 → 标记 edge.status = "source_drifted"，并发出 derive.source_drifted
         │
         ▼ [检查每个受影响的下游单元 targetRegionId]
         ├─ 下游当前哈希 == baselineTargetHash（用户尚未手改此块）
         │    → 标记 conflictKind = "clean_fast_forward"（可一键采纳上游更新）
         │
         └─ 下游当前哈希 != baselineTargetHash（用户已亲手改过此块 / humanOverrideLayer 已锁定）
              → 标记 conflictKind = "human_edit_conflict"（硬保护，必须由人逐项裁决）
```

#### 下游审阅时的四种明晰操作（全部可撤回）

当用户打开存在漂移的下游产物时，页顶出现克制的单行提示条：**「源稿已更新（N 处变动）· 已保留你的手改」**。点击「查看差异」展开区域级三方对比抽屉，用户对每个受影响区域可独立选择：

1. **`accept_upstream`（采纳上游更新）**：适用于下游未手改区域，应用新内容并推进 `baselineSourceHash` / `baselineTargetHash`，同时为目标产物写入一条可撤回的修订快照（`sourceKind: "derive_sync"`）。
2. **`keep_downstream_human`（保留我的手改）**：保持下游人工文案或锁定参数不变，仅记录 `acknowledged_divergence` 并推进上游水位线，消除过期提示。
3. **`merge_proposal`（融合两版生成建议稿）**：由 Silan 仅读取**该单个冲突区域**的基线、上游新稿与用户手改，生成带高亮 Diff 的融合建议供人工审阅，点击「确认应用」前绝不落盘。
4. **`replace_with_upstream`（以源稿覆盖此块）**：仅在用户对单块显式二次确认后执行，自动落盘改前快照支持一键撤销。
5. **解除关联（`detach`）**：随时可将任意派生关系转为 `status: "detached"`，下游彻底成为独立产物，不再接收上游漂移提示（保留一条可选的静默历史注脚，或在遗忘时彻底清除）。

#### 与 `SurfaceSpec` 三层分离演化的原生对齐

当 `Derive` 的目标是一个可运行个人工具 / 交互模板（`SurfaceSpecV1`）时，完全复用 [v056-personal-software.ts](../../packages/contracts/src/v056-personal-software.ts) 的三层分离架构：
- **规则层（`ruleLayer`）**：上游源稿变动只生成 `previewRuleEvolutionProposal` 建议（保持 `privilegeDelta: "none"`、`grantedNewCapabilities: []`，绝不因源稿更新扩大任何权限！）。
- **人工覆写层（`humanOverrideLayer`）**：用户亲手锁定的参数/文案（`lockedByHuman: true`）受绝对保护，同步规则层时零覆盖。
- **历史记录层（`historicalRecordsLayer`）**：已保存的过往测算记录或试玩存档保持 `immutable: true`，永久留存当时的 `ruleVersionUsed` 与结果。

#### 双向溯源与安全/遗忘边界

- **双向跳转**：上游源稿在已派生段落页边呈现克制的「已派生 N 份产物」徽章；下游产物页眉与卡片呈现「来自《源稿名》第 X 节」芯片，均可一键跳转至对应源稿修订或下游画布节点。
- **跨分区遗忘（Forget）保护**：在 `ShredParticipantRegistry` 注册 `artifact-derive-provenance` 参与者。当源分区被彻底遗忘时：
  - 同分区内的派生边与基准快照随分区 KEK 一并物理清除；
  - 若存在跨分区派生的存活下游产物，先清理 `derive_region_mappings` 中的源摘要与跨区引文，将边置为 `shredded_source` 并剥离源标题（避免侧信道泄漏），再通过 Ring-0 `evaluateTernaryClosure` 阻断受遗忘祖先污染的内容外发。
- **共享空间与防泄密门禁**：Mode A 共享空间内仅允许派生同分区受权来源；所有派生提交与同步均过 `SensitiveWriteFirewall` / `OutboundLeakFirewall`，阻断凭据误贴与越界泄密。

### 2.4 通用空间配方与可插拔端口验证（三条非开发者真实旅程）

下表验证三条截然不同的个人创作者/经营者旅程**如何 100% 复用同一套领域中立契约**，无需在内核或核心枚举中硬编码任何职业名词：

| 旅程场景 | 端到端产物链（全部为通用核心对象） | 所用中立 `transformMode` & 配方/端口 | 上游变动时的非破坏性保护验证 |
| :--- | :--- | :--- | :--- |
| **1. 写作者 / 独立叙事创作者**<br>（笔记 → 画布 → 互动游戏模板） | 动态笔记《雨港·第三章大纲》<br>→ 无限画布《第三章剧情分支图》<br>→ 画布内 `SurfaceSpec` 节点《第三章可玩叙事模板》 | • 笔记→画布：`spatialize_canvas` + Space Recipe `narrative-branching-studio`<br>• 画布→可玩模板：`instantiate_surface` + `SurfaceSpec` 分支状态模板<br>• 导出至外部引擎（如 Ink / Twine / Godot JSON）：Ring-2 可插拔导出 `Port` + 确认卡 | 作者回笔记修改“林深交出铜钥匙的动机”（`rev 4 → 5`）；画布分支节点显示「源稿已更新」，**完好保留作者在分支节点里亲手润色的对白**，支持仅融合动机注记 |
| **2. 内容创作者**<br>（调研 → 公众号长文 → 视频分镜画布） | 挂载参考 PDF + 动态笔记《调研素材摘录》<br>→ 动态笔记《公众号长文：本地优先工具回归》<br>→ 无限画布《60 秒短视频分镜与口播脚本》 + `SurfaceSpec` 语速时长校准卡 | • 多源→长文：`synthesize` + Space Recipe `editorial-longform-draft`<br>• 长文→分镜画布：`spatialize_canvas` + Space Recipe `video-storyboard-pipeline`<br>• 外发/渲染（提词器 Markdown、SRT/EDL 导出或合规发布连接器）：Ring-2 可插拔 `Port` + `ApprovalSlip`（遵守 Anti-Feature #2，绝不碰微信逆向协议） | 创作者改写公众号开篇钩子与引用数据；分镜画布的第 1 镜、第 3 镜温和提示漂移，**第 2 镜人工手写的空镜机位与节奏备注毫发无损** |
| **3. 独立编辑 / 研究者 / 小店店主**<br>（对比笔记 → 可复用报价/评估 `SurfaceSpec`） | 挂载供应商 PDF + 动态笔记《冬季刊印厂与纸张对比》<br>→ `SurfaceSpec` 可运行应用《印厂报价与利润测算器》 | • 对比笔记→工具：`instantiate_surface` + Space Recipe `structured-pricing-evaluator`（复用 [v057-space-recipe.ts](../../packages/contracts/src/v057-space-recipe.ts) 白名单导入导出，零主机路径、零密钥、触发器默认关闭） | 印厂通知哑光纸单价上调，编辑更新笔记底价；报价器仅提出 `ruleLayer v1 → v2` 演进预览，**老客户手工锁定折扣（`humanOverrideLayer`）与过往三期历史报价（`historicalRecordsLayer`）零篡改** |

### 2.5 `Derive` 契约与 REST / SSE 接口增量（仅设计规范）

```ts
// 规划契约预览（packages/contracts/src/v06-multi-context-derive.ts）
export type DeriveTransformMode =
  | "extract_structure"
  | "synthesize"
  | "spatialize_canvas"
  | "instantiate_surface"
  | "apply_recipe_template"
  | "port_export_prep";

export type DeriveSyncPolicy = "manual_review" | "notify_on_drift" | "detached";
export type DeriveEdgeStatus =
  | "synced"
  | "source_drifted"
  | "source_missing"
  | "detached"
  | "shredded_source";

export interface DeriveSourceAnchor {
  readonly artifactKind: ArtifactKind;
  readonly artifactId: string;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly sourceRevision: number;
  readonly sourceBlockIds?: readonly string[];
  readonly sourceNodeIds?: readonly string[];
  readonly relativePath?: string;
  readonly contentDigestSha256: string;
}

export interface DeriveEdge {
  readonly id: string;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly targetRef: ArtifactBinding;
  readonly targetInitialRevision: number;
  readonly sources: readonly DeriveSourceAnchor[]; // 1..16
  readonly recipeId: string | null;
  readonly playbookSlug: string | null;
  readonly transformMode: DeriveTransformMode;
  readonly syncPolicy: DeriveSyncPolicy;
  readonly status: DeriveEdgeStatus;
  readonly createdByAuthor: "user" | "silan" | "persona";
  readonly createdByActorId: string;
  readonly createdAtMs: number;
  readonly lastSyncedAtMs: number;
}

export interface DeriveRegionDriftItem {
  readonly mappingId: string;
  readonly targetRegionId: string;
  readonly targetLabel: string;
  readonly sourceArtifactId: string;
  readonly sourceAnchorId: string;
  readonly conflictKind: "clean_fast_forward" | "human_edit_conflict" | "source_removed";
  readonly baselineText: string;
  readonly upstreamNewText: string | null;
  readonly downstreamCurrentText: string;
  readonly downstreamAuthor: "user" | "silan" | "persona";
}

export interface DeriveDriftReport {
  readonly edgeId: string;
  readonly status: DeriveEdgeStatus;
  readonly changedRegionCount: number;
  readonly humanConflictCount: number;
  readonly regions: readonly DeriveRegionDriftItem[];
  readonly evaluatedAtMs: number;
}
```

#### 规划 HTTP 路由与 SSE 事件（Ring-2 零原生 SQL）

| 方法与路径 | 说明 | 护栏 |
| :--- | :--- | :--- |
| `POST /api/spaces/:spaceId/derive` | 从 `1..N` 个源锚点创建派生目标（支持 `dryRun: true` 预览结构与 `recipeId`）；同步写入 `artifact_derive_edges` 与 `derive_region_mappings` | 校验所有源在同授权边界内；过 `SensitiveWriteFirewall`；不赋予目标任何额外系统权限 |
| `GET /api/spaces/:spaceId/derive-edges` | 按 `sourceArtifactId` / `targetArtifactId` / `status` 双向查询派生图谱与漂移计数 | 过滤已遗忘/无权分区，共享空间强制同舱 |
| `GET /api/spaces/:spaceId/derive-edges/:edgeId/drift` | 返回确定性区域级三方差异 `DeriveDriftReport`（0 LLM 调用） | 复用 `NoteRevisionDiff` 与哈希比对，离线可用 |
| `POST /api/spaces/:spaceId/derive-edges/:edgeId/sync` | 按区域提交选择性同步决议（`accept_upstream` / `keep_downstream_human` / `merge_proposal` / `replace_with_upstream`），附目标 `baseRevision` 乐观锁 | 遇并发改动返回冲突并保留双方原文；`human_block_protected` 硬拦静默覆盖；应用前落盘可撤回快照 |
| `POST /api/spaces/:spaceId/derive-edges/:edgeId/detach` | 解除派生绑定，将下游转为独立产物 | 仅人类权威；保留可选只读来源注脚 |

`SpaceRecipePackage`（[v057-space-recipe.ts](../../packages/contracts/src/v057-space-recipe.ts)）兼容扩展：新增可选白名单字段 `derivePresets?: DeriveRecipePreset[]`（仅包含领域中立的源/目标形态模板、结构映射指引与初始 `SurfaceSpec` 模板引用，**零主机路径、零密钥、零自动外发**，继续过 `OutboundLeakFirewall`）。

新增 Daemon SSE 事件：
- `derive.created`
- `derive.source_drifted`
- `derive.synced`
- `derive.detached`

---

## 第三部分：待 Lev 签字确认清单（2 分钟决策）

请在审阅高保真交互原型 [v06-multi-context-derive.html](../design/prototypes/v06-multi-context-derive.html) 后，就以下 5 项产品边界做最终拍定（确认后即进入 Ring-1.5 契约与 Ring-2 生产实现）：

| # | 决策项 | 可选方案 | 推荐默认 |
| :--- | :--- | :--- | :--- |
| **D1** | **合上成果时，产物专注子线程的默认生命周期** | A. 自动停泊（`parked`），下次打开同一成果直接无损续接（并提供一键「另开专注对话」）<br>B. 合上即归档，下次打开永远从空白子线程开始<br>C. 停泊 7 天无活动后自动转入归档 | **选 A**（兼顾多日续写连续性与零打扰） |
| **D2** | **空间主线产生新决定时，产物专注子线程的感知姿态** | A. 仅在作用域胶囊亮起温和圆点，由用户手动点击「拉入参考」（仅硬约束翻转/撤权时在写前拦阻）<br>B. 下一轮对话自动静默注入子线程提示词 | **选 A**（保护聚焦心流与 KV 前缀缓存命中，同时守住安全底线） |
| **D3** | **触发「派生新产物」时的默认来源选择交互** | A. 单源快径（直接针对当前成果或已选段落弹出派生面板），面板内提供「+ 联合其他资料」按需加选多源<br>B. 每次必须先经过多源挑选向导 | **选 A**（80% 单源场景 1 步直达，20% 多源综合零阻碍） |
| **D4** | **上游源稿发生变动（Drift）时的提醒强度** | A. 仅在空间成果树显示极浅圆点 + 打开下游产物时页顶显示单行温和提示条<br>B. 每次源稿保存都推送桌面 Toast 或在空间主线发消息提醒 | **选 A**（符合 Silan“写稿时保持安静，交付审阅时呈现关键差异”的分寸） |
| **D5** | **专注子线程结论回到空间主线的确认机制** | A. 永远由用户显式确认才同步；仅在子线程促成实质定稿时，Silan 在文末给一条克制的单行建议按钮<br>B. 纯手动，Silan 永不提醒<br>C. 后台空闲巡航自动总结进空间主线 | **选 A**（既不漏掉关键决定，也严守“未确认推敲不污染主线”红线） |
