# Silan 智能体原生组件规范 · 总纲与共享契约映射（`ai` Layer）

[设计系统](../DESIGN_SYSTEM.md) · [对话流、思考工具与指令栏](stream-tools-prompt.md) · [诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md) · [基础组件总纲](../components/README.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md) · [用户旅程](../../product/JOURNEYS.md)

> **核心结论（置顶 · 阶段 3 智能体原生组件 `ai` 层规范 · 2026-12-25 Lev 已锁定 `#A1–#A4 = A / A / A / A`）**
> 1. **100% 承接 7 项已锁定基础与阶段 2 核心组件（`#C1–#C4 = A/A/A/A`）**：全套 `ai` 组件直接复用 `Button`、`IconButton`、`Select`（`inline-ghost`）、`Popover`、`Badge`（`plain` 纯文字语义眉标）、`StatusDot`、`ListRow`、`Dialog/AlertDialog` 与 Craft 轻盈工作室五法则，绝不另起一套色板、字阶或边线语法。
> 2. **严格遵守 Ring-2 `ai` 层纯呈现红线**：全部 7 组组件只负责声明式呈现、局部瞬态交互（展开、悬停、浮层定位、滚动贴底）与事件回调——**严禁自行推导 `WorkspaceGrant` 权限资格、推断永久期限、发起 `/resume` 或 `/stop` I/O、伪造「已完成」或假装已重读用户手改草稿**；**绝不额外堆叠硬编码的「工具名→人话转译表」**，由模型直接输出自然清晰的步骤说明。
> 3. **100% 投影后端已冻结共享契约（零第二套漂移字段）**：精确对接 `C-1`（[`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts)）、`C-2`（[`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts)）与 `C-3`（[`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts)）；**日常卡片全面隐藏模型运行花费与额度数字**（费用账本归属设置/治理中心，不打扰日常协作，仅在卡 4 不可逆付款/采购单保留用户真实业务交易金额）。
> 4. **开源 AI 思考链升级 + 等宽一体实时展开容器 + 零写死静默源图标插槽**：吸收 2026 成熟开源 AI 组件库（`prompt-kit`、Vercel `ai-elements`、`assistant-ui`）的节点轴心时间轴与悬停图标切箭头语言；**`LiveActivityBar` 与展开任务面板采用与 `PromptBar` 100% 等宽一体的原地无缝展开构造**（废止分离的 `400px` 窄浮卡，并预留未来展开/停靠至右侧成果区扩展口）；全链路提供完全数据驱动的 **`16×16px` 轻量源图标插槽**（零写死服务表、缺失或加载失败直接静默隐去 `null`，不做通用细线/破图回退占位）。
> 5. **当前工程与门禁诚实边界**：本阶段产出仅包含 `docs/design/ai/` 下 3 份规范文档与纯 `ai` 组件交互样张 [`ai-components.html`](../prototypes/ai-components.html)（**严禁**提前拼装三栏整页界面原型），不修改 `packages/`、`apps/` 或 `package.json`，不安装新增依赖。对话内结构化对比表保留洁净 Markdown 发丝线表作为文本兜底，并在规范中明确其后续归属 **Intelligence UI**（如 `SurfaceSpec`）专项升级。

---

## 1. 覆盖范围与 2026 参考校准基线

### 1.1 阶段 3 核心 `ai` 层组件清单（7 组）

| 分册文档 | 组件组 | 对标锚点 | 冻结契约依赖 | 详规锚点 |
| :--- | :--- | :--- | :--- | :--- |
| **[对话流、思考工具与指令栏](stream-tools-prompt.md)** | **`MessageTurn` & `AgentProse`** | 2026-12 Codex / ChatGPT（`21/24`）+ Dia（`a`） | `C-1` 流态、`C-2` `ConversationTurnItem` / `ChatTurnCitation`；结构化对比表后续升级归属 **Intelligence UI** | [MessageTurn & AgentProse](stream-tools-prompt.md#1-messageturn--agentprose用户消息与-silan-流式正文) |
| **[对话流、思考工具与指令栏](stream-tools-prompt.md)** | **`ThinkingChain` & `ToolProgress`** | 2026-12 Codex（`21`）+ **`prompt-kit` / Vercel `ai-elements` / `assistant-ui`** + Claude Cowork + Linear Orbit | `C-2` `DetachedAttemptToolSummary`（模型直出自然步骤说明，**零硬编码转译表**） | [ThinkingChain & ToolProgress](stream-tools-prompt.md#2-thinkingchain--toolprogress思考链与工具执行过程) |
| **[对话流、思考工具与指令栏](stream-tools-prompt.md)** | **`PromptBar`** | 2026-12 Codex（`23`）+ Craft 3.7.4 Quick Entry + Dia | `C-1` `ThreadLedgerPhase` + 阶段 2 `IconButton` / `Select` + 附件轻源图标 | [PromptBar](stream-tools-prompt.md#3-promptbar输入与托付指令栏) |
| **[诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md)** | **`HonestReceipt` & `PyramidReport`** | 2026-12 Codex + Manus 2.0 Data Agent | `C-2` `TwoLineReceiptSchema`、`PyramidSummarySchema`、`DetachedRunStatusView`（隐藏模型运行花费） | [HonestReceipt & PyramidReport](receipts-approval-live.md#1-honestreceipt--pyramidreport两行诚实回执与三层金字塔离页汇报) |
| **[诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md)** | **`ApprovalCard`** | 2026-12 Codex 审批卡（`22/23`）+ 终版 `voice-copy.md` §4A | `C-3` `ApprovalConfirmationCardMetaSchema`、`ApprovalTimeHorizonSchema`、`WorkspaceGrantTermOverridePresetSchema` | [ApprovalCard](receipts-approval-live.md#2-approvalcard四级权限与外发确认卡) |
| **[诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md)** | **`LiveActivityBar` & 展开任务面板（等宽一体）** | 2026-09~11 Manus 2.0（`28/29`）升级为**等宽一体原地无缝展开容器** | `C-1` / `C-2` 运行态与步进事实（与 `PromptBar` 100% 同宽咬合，零分离窄浮卡） | [LiveActivityBar & 展开任务面板](receipts-approval-live.md#3-liveactivitybar--展开任务面板等宽一体实时微条与任务面板) |
| **[诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md)** | **`ArtifactRefCard` & `TakeoverBanner`** | 2026-12 Craft 3.7.4（去暖壁纸、冷润纯白/暗抬升） | `C-1` `409 revision_conflict`、`C-2` `PyramidSummaryArtifactRef` / `interrupted` | [ArtifactRefCard & TakeoverBanner](receipts-approval-live.md#4-artifactrefcard--takeoverbanner轻质原件引用卡与诚实人工接管条) |

### 1.2 参考采集与局部校准结论（含 2026 开源 AI 组件库专项增补）

本套规范基于 `/tmp/silan-refs/`（30 张四区基线）、`/tmp/silan-refs-s2/2026-craft/`（Craft 3.7.4）、`/tmp/silan-refs-s3/INDEX.md`（15 张 2026 H2–Q4 产品实拍 + **第 5 节新增 2026 开源 AI 组件库 `prompt-kit` / Vercel `ai-elements` / `assistant-ui` / `lobe-ui` 实机截屏与一手源码拆解**），经 4 张 `@2x` 局部 1:1 复刻与 Lev 审阅修订后锁定以下核心视觉与结构原则：

1. **对话流阅读轴、零模糊流式与 Intelligence UI 分界**：用户消息极淡霁蓝 `--color-bg-user-bubble`（`#D7EBF8` / `#1D3446`，零边无头像）；Silan 正文与思考链严守 `0px` 左阅读轴（无头像、无蓝竖线归属块、`strong` 锁 `600`）；纯文本 Markdown 对比表仅作平静兜底，结构化交互对比矩阵归属后续 **Intelligence UI（`SurfaceSpec`）** 专项升级。
2. **融合 2026 开源 AI 语言的无框 `ThinkingChain` & `ToolProgress`**：彻底废止硬编码转译表，直接呈现模型输出的自然步骤说明；吸收 `prompt-kit` 的**节点轴心 `0.5px` 竖连接导轨 + 悬停图标切箭头（`swapIconOnHover`）**、Vercel `ai-elements` 的**双轨思考流/步骤时间轴 + 嵌套轻源芯片**、以及 `assistant-ui` 的**连续步骤归组 + `margin-top: 3px` 可展参数/结果详情**——同时严守 Silan 零外框盒、零 Tailwind 绑定、零旋转圈与零红绿灯胶囊红线。
3. **等宽一体 `LiveActivityBar` + 原地无缝展开任务面板**：取消分离的 `400px` 窄浮卡；收起态为贴合 `PromptBar` 顶沿的 `100%` 同宽单行唇条（可见高 `40px`），展开时**由同一个连续外壳原地向上无缝长高**（顶沿标题栏 + 实时任务预览与步骤时间轴 + 底栏操作全部收束在同一与 `PromptBar` 100% 同宽咬合的纯实底容器中，暗态叠 `0.5px` `--color-border-specular` 顶高光，零假毛玻璃、零割裂漂浮感）。
4. **零写死、无回退占位的轻量源图标插槽（`16×16px`）**：贯穿 `ToolProgress`、`HonestReceipt`、`ArtifactRefCard`、`PromptBar` 附件条与涉及外部服务的 `ApprovalCard`，完全由数据驱动（连接器/MCP 元数据或本地 Daemon 按需轻缓存，纯 Props 传入，**零硬编码服务表**）；有真实源图标时展示，**缺失或加载失败直接静默隐去（`null`），文字自然顺齐，不做通用细线/灰地球/破图回退占位**。
5. **四级零红绿灯审批卡 + 日常卡片全面去模型运行费用**：彻底隐藏所有日常交互卡片里的模型运行花费与额度提示（如花费金额与单次上限）；卡 1–3 支持顶行 `inline-ghost` 6 档同心（`R12 − 6 = R6`）原位改期 `0ms` 联动；卡 4 不可逆外发锁定禁改期、禁默认回车，保留真实业务采购/付款金额（`C-3` 防误触必填项）。

---

## 2. 七层 `ai` 边界、冻结契约映射与源图标工程契约

### 2.1 冻结共享契约映射（`C-1 / C-2 / C-3`）

遵循 [DESIGN_SYSTEM.md §2](../DESIGN_SYSTEM.md#2-七层逻辑架构与前后端协作边界)，`packages/ui/src/ai/` 只能向上暴露纯展示组件与事件回调，**严禁直连 daemon HTTP/WS/SSE、持有全局 Store 或推导权限真相**；由 `application` 层完成协议适配：

| 冻结后端契约真源 | 关键冻结字段 / 枚举 | `application` 适配映射至 `ai` 组件 | `ai` 组件严格禁止越界行为 |
| :--- | :--- | :--- | :--- |
| **`C-1`** [`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts) | `ThreadLedgerPhase`、`ThreadLedgerFiberDecisionState` (`pending / in_flight / settled / stale / rejected`)、`ApiConflictErrorCode` (`already_settled / stale_run_basis / revision_conflict`)、`410 compartment_shredded` | 驱动 `MessageTurn` 流态、`PromptBar` 发送/停止态、`ApprovalCard` 决定锁态与失效提示、`TakeoverBanner` 并发冲突提示 | 严禁自行维护单调游标、忽略 `stale/already_settled` 允许二次提交、在 `stopping` 后渲染迟到流片段 |
| **`C-2`** [`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts) | `DetachedPublicRunStatus`、`DetachedRunEffectState` (`outcome_unknown` 等)、`replayForbidden`、`stopReason` (`daemon_restart` 等)、`DetachedAttemptToolSummary`、`TwoLineReceiptSchema`、`PyramidSummarySchema` | 驱动 `ToolProgress` 步骤时间轴、`HonestReceipt` 四态两行与禁重放锁、`PyramidReport` 三层结构与 `ArtifactRefCard`、`LiveActivityBar` 实时步进（注：`knownCostUsd` / `costState` 仅入设置/治理账本，**不投影到日常卡片**） | 严禁把 `partial / rejected / outcome_unknown / interrupted` 压成单行「已完成」；严禁对 `replayForbidden: true` 开放重放；严禁给 `PyramidReport` 强加 450 字上限；严禁重启后自动续跑；严禁在日常卡片透出模型运行费用 |
| **`C-3`** [`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts) | `ApprovalConfirmationCardMetaSchema`、`ApprovalTimeHorizonSchema`、`WorkspaceGrantTermOverridePresetSchema`（6 档）、`WorkspaceGrantDecisionSchema`、`recipientOrTarget / amountDisplay / recurrence / taintedByExternalInput` | 驱动 `ApprovalCard` 四级顶行纯字语义、6 档原位改期选项、`overrideTerm` 回调、左置 `仅本次` 保底钮及卡 4 不可逆交易金额展示（注：`budgetCapDisplay` 归属设置/治理视图，日常确认卡默认隐藏） | 严禁自行推导 `WorkspaceGrant` 资格、隐式升格为 `until_revoked`、为卡 4 开放改期下拉或默认回车、直接发起 `/resume` |

### 2.2 源与文件类型轻量图标插槽契约（零写死 · 缺失静默隐去）

为让个人用户一眼辨识正在读写的文件类型或调用的外部服务（如 Gmail、日历、PDF、表格、本地笔记），全套 `ai` 组件统一支持完全数据驱动的可选轻量源图标插槽：

```ts
/* 规范概念接口（纯 Props 契约：零写死服务表、组件层零网络 I/O、无回退占位） */
export interface AiSourceIconSpec {
  readonly kind: "provider" | "file_type";
  readonly label: string;              // 语义名称（如 "Gmail"、"PDF 文档"、"电子表格"、"动态笔记"）
  readonly iconNode?: ReactNode;       // 由上层连接器/MCP 元数据或本地缓存提供的轻量图形节点
  readonly cachedAssetUrl?: string;    // 由上层连接器或本地 Daemon 在接入/读取时按需轻缓存的图标地址
}
```

- **完全数据驱动、零写死服务表**：`packages/ui/src/ai/` 组件层严禁内置任何硬编码的外部服务图标映射表（不写死 Gmail / Notion / Slack 等列表），亦严禁在组件内发起网络拉取；真实源图标统一由连接器/MCP 元数据或本地 Daemon 按需轻缓存后通过纯 Props 传入；
- **缺失或加载失败直接静默隐去（`null`，零回退占位）**：有真实源图标时展示于克制的 **`16×16px`**（嵌套微芯片内 **`14×14px`**）光学槽位（严禁放大或外加彩底圆框）；当 `sourceIcon` 缺失、未缓存或图片 `onError` 加载失败时，**直接静默返回 `null` 隐去图标位，相邻文字自然顺齐、零多余空白缩进，绝不做通用细线、灰地球或破图占位**（日常云端 LLM 场景默认在线；未来集成 Ollama 等离线本地模型时再另行评估离线图标策略）；
- **五大统一挂载位点**：① `ToolProgress` 步骤节点与来源微芯片（节点无源图标时直接回归标准步骤状态符号/圆点）；② `HonestReceipt` 涉及外部服务或本地文件的回执行；③ `ArtifactRefCard` 缩略槽与类型眉标；④ `PromptBar` 附件/上下文芯片；⑤ 涉及外部服务的 `ApprovalCard`（如经外部邮箱服务外发确认卡）。

### 2.3 阶段 2 基础组件复用矩阵

| 阶段 2 已锁定组件（`components`） | 在阶段 3 `ai` 层中的精确复用位点 |
| :--- | :--- |
| **`Button`**（`primary / accent / secondary / ghost / outline-pill`） | `ApprovalCard` 胶囊底栏、`LiveActivityBar` 展开面板底栏、`TakeoverBanner` 恢复动作、`HonestReceipt` 后续操作 |
| **`IconButton`**（`sm 28 / md 32`，`circle` 形态） | `PromptBar` 左 `+`、语音与 `32×32px` 圆形发送/停止钮、展开面板收起钮、`MessageTurn.Actions` 微操作 |
| **`Select`（`triggerVariant="inline-ghost"`）** | `ApprovalCard` 卡 1–3 顶行原位 6 档改期触发器 + 同心 `R12 − 6 = R6` 选单、`PromptBar` 空间/模式/路由轻选器 |
| **`Popover`**（Level 3 纯实底，零毛玻璃） | `AgentProse.Citation` 记忆引用溯源浮层、`PromptBar` 斜杠 `/` 轻指令浮层 |
| **`Badge`（`variant="plain"` / `outline`）** | `ApprovalCard` 顶行纯文字语义眉标、`ArtifactRefCard` 极克制元数据标 |
| **`StatusDot`**（`6×6px` 圆点 / `14px` 细勾与警示符） | 五态实时运行文案（`LiveActivityBar` 与展开面板、`ThinkingChain` / `ToolProgress`、`MessageTurn` 流式态） |
| **`ListRow`**（`surface="card"` 基因与单行省略） | `ArtifactRefCard` `compact` 嵌入式文档行 |

---

## 3. 跨组件硬不变量（动效、无费用打扰、无障碍与响应适配）

1. **五态实时语义零漂移（`voice-copy.md` §2.2）**：统一使用 `thinking`（思考中 · `6px` 霁青蓝呼吸点）、`working`（处理中 · `6px` 霁青蓝呼吸点 + 具体步骤）、`waiting`（等待确认 · `--color-warning-solid` 静止点）、`done`（已完成 · `--color-success-text` 细勾，仅全量落盘无遗留时可用）、`error`（未完成 · `--color-danger-text` 细线警示符 + 两行诚实说明）。
2. **日常卡片零模型运行费用打扰**：`ApprovalCard`、`LiveActivityBar` 与展开任务面板、`PyramidReport` 等所有日常协作卡片**一律隐藏模型运行费用与单次额度上限**（费用账本独立收于设置/治理中心）；仅 `ApprovalCard` 卡 4 不可逆付款/采购单保留用户自身业务交易金额（`amountDisplay` + `recurrence`）。
3. **`0ms` 即时响应白名单（`motion.md` §2.2）**：`PromptBar` 打字/拼音选词、所有停止按钮（`Stop`）切入 `stopping` 锁态、`ApprovalCard` 点击决定防双击锁死、以及卡 1–3 原位改期后顶行语义色/截止日/主确认动词同步刷新，全部 **`0ms`** 落定。
4. **高刷物理（`60–240 Hz`）与零模糊流式**：按 `rAF` 真实 `dt`（钳位 `≤ 50ms`）驱动流式落纸与实时计时；禁止 `filter: blur()` 糊字、禁止旋转圈与彩底药丸；智能贴底阈值 `≤ 24px`，用户主动上滚立即释放。
5. **`prefers-reduced-motion: reduce` 完整降级**：`6px` 霁青蓝呼吸点冻结为静止实心点；`ThinkingChain` 与等宽一体实时面板展开取消位移/缩放，降为 `0ms` / `80ms` 纯透明切换；流式文本直接整块干净追加。
6. **W3C APG 无障碍与三端响应（`1280 / 728 / 390`）**：严禁 `100vh/dvh/svh/lvh` 与横向溢出；浮层 `Esc` 关闭后 100% 归还焦点；移动端粗指针按钮热区 `≥ 44×44px`、输入字号 `16px`、`ApprovalCard` 6 档改期选单降级底抽屉（`#C4 = A`）、等宽一体实时面板保持 `100%` 宽紧凑展开或底抽屉。

---

## 4. 已锁定决策记录（2026-12-25 Lev 已锁定 · `#A1–#A4 = A / A / A / A`）

以下 **4 项 `ai` 层设计分岔** 已由 Lev 正式锁定为全部采用 **选项 A**（离线交互样张 [`ai-components.html`](../prototypes/ai-components.html) 默认锁定 A 并保留历史 B 档对照参考），同时锁定「源图标零写死、缺失/失败静默隐去（零回退占位）」策略：

| 编号 | `ai` 层关键决策项 | 已锁定结论（2026-12-25 Lev 已锁定） | 已退役 / 不采用备选 |
| :--- | :--- | :--- | :--- |
| **`#A1`** | **`ThinkingChain` 完成后的默认折叠策略** | **选项 A（已锁定）**：顺利完成自动安静收起为单行耗时折叠（对齐 Codex `21` / `ai-elements`），但凡存在失败、部分完成或被拦截步骤则默认保持展开 | ~~选项 B · 完成后仍默认展开紧凑时间轴步骤~~（已退役，不采用） |
| **`#A2`** | **`ApprovalCard` 卡 4（`irreversible_immediate` 外发/付款）主确认钮色阶** | **选项 A（已锁定）**：沿用唯一单焦点霁青蓝（`#1D689E` / `#226DA3`，对齐 `color.md` `#2 = B`），靠顶行静默红纯字 `立即发出 · 无法撤回` + 强展示收件方/业务金额/频次 + 禁改期 + 禁默认回车区分风险；实心红严守销毁弹窗（如「彻底遗忘」） | ~~选项 B · 实心危险红 `--color-danger-solid`~~（已退役，不采用） |
| **`#A3`** | **等宽一体 `LiveActivityBar` 完成后在 `PromptBar` 顶沿的退场策略** | **选项 A（已锁定）**：运行/待确认常驻（点击原地向上展开等宽任务面板），完成后切静默绿勾 `✓ 打开原件` 并保留至用户发送下一条指令或手动关闭才收起（对齐 Manus `29`） | ~~选项 B · 完成后 6 秒自动静默收起~~（已退役，不采用） |
| **`#A4`** | **`ArtifactRefCard` 在对话回执与离页汇报中的默认形态** | **选项 A（已锁定）**：回执与 `PyramidReport` 内默认采用 Craft 3.7.4 `compact` 单行轻卡（高约 `46px`），独立成果或离线可运行工具展示采用 `preview` 双行摘要卡 | ~~选项 B · 全部原件引用统一采用 `preview` 摘要卡~~（已退役，不采用） |
| **源图标** | **外部服务与文件类型轻量源图标策略** | **零写死 + 无回退占位（已锁定）**：由连接器/MCP 元数据或本地 Daemon 按需轻缓存后通过纯 Props 传入；有真实源图标时展示，缺失或加载失败直接静默隐去（`null`），文字自然顺齐，不做通用细线/灰地球/破图回退占位（未来集成 Ollama 等离线本地模型时另行评估） | ~~离线统一细线回退占位~~（已退役，不采用） |
