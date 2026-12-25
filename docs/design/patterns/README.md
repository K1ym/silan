# Silan 跨组件交互模式规范 · 总纲与共享契约映射（`patterns` Layer）

[设计系统](../DESIGN_SYSTEM.md) · [共写交接与托付控制](coauthor-delegation.md) · [离页接续与跨设备中继](detached-cross-device.md) · [智能体组件总纲](../ai/README.md) · [基础组件总纲](../components/README.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md) · [用户旅程](../../product/JOURNEYS.md)

> **核心结论（置顶 · 阶段 4 跨组件交互模式 `patterns` 层规范 · 2026-12-25 Lev 已锁定 `#P1–#P4 = A / A / A / A`，全部备选 B 标明退役/历史对照，不采用）**
> 1. **100% 承接已锁定基础、阶段 2 与阶段 3 全套基线**：完整继承 7 项设计基础（`B/B/A`、`A/A/A/A`、`#5–#7 = A/A/A`）、12 组基础组件（`#C1–#C4 = A/A/A/A`）与 7 组智能体组件（`#A1–#A4 = A/A/A/A`）——包含 **数据驱动源图标零写死、缺失/失败静默隐去（`null`，零回退占位）**、**零硬编码工具转译表**、**日常卡片全面隐藏模型运行费用与额度数字**、以及 **等宽一体 `LiveActivityBar` 展开面板并预留未来停靠右侧边栏轻接口**。
> 2. **严格遵守 Ring-2 `patterns` 层纯组合红线**：全部 4 组模式仅通过 Slots、纯 Props 与显式回调编排下层 `components` / `ai` 交互协作——**严禁读取应用路由/Store、订阅 WS/SSE、发起 `/resume` / `/stop` / 撤权 I/O、持久化草稿或自行推导授权资格**；所有系统事实由上层 `application` 按 `packages/contracts` 投影后注入。
> 3. **100% 投影后端冻结契约（零第二套漂移字段）**：完整对接 `C-1`（[`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts)）、`C-2`（[`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts)）、`C-3`（[`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts)）、`C-4`（[`v03-cognition.ts`](../../../packages/contracts/src/v03-cognition.ts) `NoteBlockConflictDiffSchema` 与 [`v055-surface.ts`](../../../packages/contracts/src/v055-surface.ts) `SurfaceSpecV1`）及 `C-5`（[`v056-draft-placeholders.ts`](../../../packages/contracts/src/v056-draft-placeholders.ts) 轻待命中继控制草案）。
> 4. **严格聚焦跨组件模式、严禁提前拼装完整三栏主窗口**：整页三栏主窗口装配属于**阶段 5**；本阶段仅产出 `docs/design/patterns/` 下 3 份规范文档与纯 `patterns` 交互模式离线样张 [`patterns-core.html`](../prototypes/patterns-core.html)（以局部模式实验室承载 4 大模式的亮暗双态、多端响应与 `#P1–#P4` 实时对比）。
> 5. **当前工程与门禁诚实边界**：主干 `d3d8214` 已在 `packages/ui` 与 `apps/ui-docs` 落地 `foundation` / `primitives` / `components` / `ai`（`FE-W1`），而 `patterns` 层已完成**规范定稿与离线交互样张锁定（2026-12-25 Lev 已锁定 `#P1–#P4 = A / A / A / A`）**——本阶段不修改 `packages/`、`apps/`、`package*.json` 或既有阶段 1–3 规范，不安装新依赖，待进入后续代码落盘阶段再并入 `packages/ui/src/patterns/` 并经 Gate v2 登记。

---

## 1. 覆盖范围与 2026 参考校准基线

### 1.1 阶段 4 四大核心跨组件交互模式清单

| 分册文档 | 交互模式组 | 组合核心部件 | 对标锚点（2026） | 对应旅程与冻结契约 | 详规锚点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **[共写交接与托付控制](coauthor-delegation.md)** | **模式 1 · 回执直达原件与共写笔记交接** | `ReceiptToArtifactBridge` · `NoteCoAuthorHeader` · `ThreeWayConflictPanel` | **Craft 3.7.4** 冷润文档面（去暖壁纸）+ **Linear Dec/Aug/Nov 2026** Documents & Before/After Diff + **Notion 2026** Suggested Edits | `J1` / `J2` / `J3` · `C-1` `409 revision_conflict`、`C-2` `TwoLineReceipt`、`C-4` `note.updated` / `SurfaceSpecV1` | [模式 1 · 回执直达原件与共写笔记交接](coauthor-delegation.md#1-模式-1--回执直达原件与共写笔记交接) |
| **[共写交接与托付控制](coauthor-delegation.md)** | **模式 2 · 托付生命周期与四分控制联动** | `DelegationControlPattern`（一次→持续单焦点演进 · `C3RevokeConfirmationCard` · `FourControlsBoundaryBar` · `IrreversibleForgetDialog`） | **Codex 2026-12** 审批卡（`22/23`）+ **Notion 2026** Access + **Apple HIG** Privacy & Alerts | `J2` / `J3` / `J4` · `C-3` `v055-workspace-grants.ts`、`C-1` `410 compartment_shredded` | [模式 2 · 托付生命周期与四分控制联动](coauthor-delegation.md#2-模式-2--托付生命周期与四分控制联动) |
| **[离页接续与跨设备中继](detached-cross-device.md)** | **模式 3 · 离页继续、多入口单一决定与右侧接续预留** | `DetachedContinuationPattern`（`ObserverDetachedBanner` · `MultiEntryDecisionSyncGroup` · `DockableLiveActivityShell` · `AwayReturnPyramidBridge`） | **Manus 2.0**（`28/29/30`）+ **Raycast v2.18** Agents 多入口同步 + **Linear Oct 2026** Expand-to-Pane + **Codex** 轻重连提示 | `J1` / `J2` · `C-1` `R4 / R5 / R6`、`C-2` `DetachedRunStatusView` & Outbox `immediate_approval` | [模式 3 · 离页继续多入口单一决定与右侧接续预留](detached-cross-device.md#1-模式-3--离页继续多入口单一决定与右侧接续预留) |
| **[离页接续与跨设备中继](detached-cross-device.md)** | **模式 4 · 跨设备接续、轻待命中继与单设备撤权** | `CrossDeviceRelayPattern`（`RemoteExecutionAttributionBar` · `StandbyOfflineQueueCard` · `RelayTakeoverNoticeCard` · `AuthorizedDeviceListPanel`） | **Apple macOS Tahoe 26 Handoff** + **macOS 27 / iOS 27 Account Devices** + **Tailscale** 移除撤权心智（彻底去运维黑话） | `J4` · `C-5` `v056-draft-placeholders.ts`（`RelaySessionControlDraft` / `STANDBY_*`） | [模式 4 · 跨设备接续轻待命中继与单设备撤权](detached-cross-device.md#2-模式-4--跨设备接续轻待命中继与单设备撤权) |

### 1.2 参考采集与 4 张 `@2x` 局部 1:1 校准结论

本套规范基于 `/tmp/silan-refs-s4/INDEX.md`（11 张经目视核验的 2026 一手实拍 + 12 份 Apple HIG 官方 JSON，并完整复用 `/tmp/silan-refs/`、`/tmp/silan-refs-s2/2026-craft/` 与 `/tmp/silan-refs-s3/`），经 4 张 `@2x` 局部校准图（`/tmp/silan-replicas-s4/replica-01..04`）实渲染与总主控目视复核后锁定以下核心模式原则：

1. **纯净共写纸面 + 真实层级差（模式 1）**：动态笔记本体稳坐 `--color-bg-canvas`（`#FFFFFF` / `#17181B`），**正文段落零蓝竖线、零底色块标归属**；内嵌可运行 `SurfaceSpec` 块顺理抬升一级至 `--color-bg-elevated`（亮态 `--shadow-sm`、暗态 `#26282D` + `0.5px` `--color-border-specular` 顶高光），自然建立 Craft 3.7.4 级纸面与内嵌模块层次，保存正文时相邻模块零降级。
2. **唯一霁青蓝单焦点审批 + 四分控制风险分层（模式 2）**：任意当前激活单焦点的 `ApprovalCard`（含一次托付、有限期与无固定期）主确认按钮均严守已锁定 `color.md` `#2 = B` 与 `#A2 = A` 的**唯一品牌色霁青蓝（`#1D689E` / `#226DA3`）**；对话内自然语言 C3 撤权卡按 `#P2 = A` 采用中性高对比主钮 + 琥珀纯字眉标，与真正不可逆的 0 字节「彻底遗忘」危险红 `AlertDialog`（初始焦点强制锁定「取消」）拉开清晰阶差。
3. **等宽一体实时面板 + 预留右侧停靠轻接口（模式 3）**：延续阶段 3 已锁定的 `100%` 等宽一体 `LiveActivityBar` + `PromptBar` 无缝咬合构造（实测宽度差 `0px`、保留节点轴心竖导轨、隐藏运行费用），在展开顶栏右置克制中性 `停靠右侧` 轻触发位，仅通过受控 `dockMode / onDockModeChange` 轻接口为阶段 5 主窗口右侧边栏停靠预留承接口，本阶段绝不拼装完整三栏窗口。
4. **普通个人用户跨设备语言零运维黑话（模式 4）**：借鉴 Apple macOS 27 / iOS 27 Account Devices 与 Tahoe 26 Handoff，全线使用「正在『家用电脑』上处理」「家用电脑当前已合盖或离线 · 尚未开始执行」「另一台电脑已接管连接 · 本机已停止自动重连」「移除授权」等日常中文，彻底屏蔽 IP、端口、隧道、WSS 与租约代号等运维词表。

---

## 2. 七层 `patterns` 边界、冻结契约映射与下层复用矩阵

### 2.1 冻结共享契约映射（`C-1` – `C-5`）

遵循 [DESIGN_SYSTEM.md §2](../DESIGN_SYSTEM.md#2-七层逻辑架构与前后端协作边界)，未来 `packages/ui/src/patterns/` 只接收 `application` 层完成协议适配与纯 TS 状态对账（`ThreadStateLedger`）后的只读视图模型与显式动作回调：

| 冻结契约真源 | 关键冻结字段 / 错误码 | `application` 投影至 `patterns` | `patterns` 层严格禁止越界行为 |
| :--- | :--- | :--- | :--- |
| **`C-1`** [`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts) | `ThreadLedgerPhase`、`ThreadLedgerFiberDecisionState`、`observerConnected`、`ApiConflictErrorCode`（`already_settled / wake_rejected / stale_run_basis / revision_conflict`）、`410 compartment_shredded` | 驱动 `ObserverDetachedBanner`、`MultiEntryDecisionSyncGroup` 全入口 `0ms` 锁态与 `409` 收敛、`ThreeWayConflictPanel` 冲突项、`IrreversibleForgetDialog` 遗忘后清理态 | 严禁自行维护单调游标、在断连时调用 `onStop`、忽略 `already_settled/stale` 放行二次提交、或绕过 `410` 墓碑保留旧内容 |
| **`C-2`** [`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts) | `TwoLineReceiptSchema`、`PyramidSummarySchema`、`DetachedRunStatusView`、`OutboxDeliveryDisposition`（含 `immediate_approval` `coalesceWindowMs: 0`） | 驱动 `ReceiptToArtifactBridge`、`DockableLiveActivityShell` 步进与范围说明、`AwayReturnPyramidBridge`（注：`knownCostUsd` / `costState` **不投影到日常协作模式**） | 严禁在日常协作模式透出模型运行费用、给金字塔汇报硬加 450 字上限、把未完成/中断压成「已完成」、或在 `replayForbidden: true` 时开放重放 |
| **`C-3`** [`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts) | `ApprovalConfirmationCardMeta`、`WorkspaceGrantProposal`、`WorkspaceGrantRevokeProposal`、`WorkspaceGrantDecision`、`WorkspaceGrantRevokeOutcome` | 驱动 `DelegationControlPattern` 单焦点一次/持续托付演进与 `C3RevokeConfirmationCard`（注：`budgetCapDisplay` **不投影到日常托付卡**） | 严禁前端推导授权资格、把重复单次点击隐式升级为长期授权、或直接发起 `/resume` / `/grants` 请求 |
| **`C-4`** [`v03-cognition.ts`](../../../packages/contracts/src/v03-cognition.ts) · [`v055-surface.ts`](../../../packages/contracts/src/v055-surface.ts) | `NoteBlockConflictDiffSchema`、`S2TouchedNoteRef`、`note.updated` 单调 `revision`、`SurfaceSpecV1` 完整态 | 驱动 `NoteCoAuthorHeader` 版本与手改未重读态、相邻 `surface` 块保护标识、`ThreeWayConflictPanel` 逐段双版本内容 | 严禁凭本地草稿假装模型已重读最新版、严禁在普通文本保存时降级相邻 `surface` 块、严禁提示「刷新页面重试」覆盖人工段落 |
| **`C-5`** [`v056-draft-placeholders.ts`](../../../packages/contracts/src/v056-draft-placeholders.ts) | `RelaySessionControlDraft`（`role` / `state: "active" \| "replaced"`）、`StandbyE2eeMsgTypeDraft`（`STANDBY_MESSAGE / STANDBY_STOP / STANDBY_ACK`） | 驱动 `RemoteExecutionAttributionBar`、`StandbyOfflineQueueCard`、`RelayTakeoverNoticeCard`、`AuthorizedDeviceListPanel` | 严禁在电脑合盖暂存期伪装已在执行、严禁在 `replaced` 态私自发起自动重连循环、严禁向普通用户暴露 `fencingToken / authorityEpoch / WSS` 等底层字段 |

### 2.2 下层 `components` + `ai` 组件组合复用矩阵

| 模式组 | 复用的阶段 2 基础组件（`components`） | 复用的阶段 3 智能体组件（`ai`） |
| :--- | :--- | :--- |
| **模式 1 · 共写交接与冲突** | `Tabs`（`plain` 纯文字顶页签）、`Button`、`IconButton`、`Badge`（`plain` / `outline`）、`Menu`（顶栏溢出 `···`） | `HonestReceipt`、`ArtifactRefCard`（`compact`）、`TakeoverBanner`（`manual_edit_unread` / `revision_conflict`） |
| **模式 2 · 托付与四分控制** | `Button`、`Badge`（`plain` / `outline`）、`AlertDialog`（不可逆彻底遗忘安全焦点框） | `ApprovalCard`（单焦点霁青蓝 + 6 档同心原位改期）、`MessageTurn.UserBubble`（极淡霁蓝自然语言撤权句） |
| **模式 3 · 离页与多入口同步** | `ListRow`（侧栏同步任务行）、`StatusDot`、`Button`、`IconButton`、`Badge`（`plain` / `outline`） | `ApprovalCard`（`0ms` 锁态与 `409` 收敛）、`LiveActivityBar`（等宽一体展开）、`PromptBar`、`PyramidReport`、`ArtifactRefCard` |
| **模式 4 · 跨设备与单机撤权** | `ListRow`（Apple macOS 27 分组设备行与内缩发丝线）、`StatusDot`、`Button`（含 `danger-ghost`）、`Badge`（`plain` / `outline`）、`AlertDialog`（单设备移除轻确认） | 复用五态实时语义语言与零费用原则（不直接嵌套对话流组件） |

---

## 3. 跨模式硬不变量（所有 4 大模式零豁免）

1. **源图标零写死、无回退静默隐去（继承阶段 3 锁定基线）**：跨模式所有涉及文档、文件或外部服务的可选 `sourceIcon?: AiSourceIconSpec` 严格遵循 [`ai/README.md` §2.2](../ai/README.md#22-源与文件类型轻量图标插槽契约零写死--缺失静默隐去)——仅渲染上层传入的真实缓存图标（`16×16px` / 微芯片 `14×14px`）；**缺失或加载失败直接静默返回 `null`，相邻文字自然顺齐，不做通用细线/灰地球/破图占位**。注：界面自身结构与语义符号（如编辑铅笔 `pencil`、对比 `git-compare`、设备形态 `laptop / monitor / smartphone`、撤权盾 `shield-off`、状态勾 `check`）属于 UI 系统图标（`iconography.md` `16px @ 1.50px`），不与外部源图标混淆。
2. **日常协作零模型运行费用打扰**：四组模式的全部日常协作卡片（含「停止任务」回执、一次/持续托付卡、等宽一体实时面板、离页金字塔汇报、跨设备执行归属条）**一律隐藏模型运行花费与单次额度数字**；费用账本归属设置/治理中心。用户自身业务金额（如花材核价 `¥240.00 / ¥375.00`、不可逆采购单 `¥1,480.00`）属于业务内容本体，如实呈现。
3. **绝对视觉红线**：零暖米/暖黄壁纸、零 `backdrop-filter: blur()` 与 `filter: blur()` 假毛玻璃、零正文蓝色竖线或底块归属标注、零四重彩底红绿灯胶囊、零大号旋转圈、零 `100vh/dvh/svh/lvh`、暗态 Level 1–3 浮起面全部叠加 `0.5px` `--color-border-specular` 顶高光。
4. **`0ms` 即时响应与 `prefers-reduced-motion: reduce`**：停止任务、多入口审批点击锁死（`in_flight`）、Craft `plain` 页签内容切换、撤权与撤回触发反馈全部 **`0ms`** 落定；开启减弱动态效果时，全部位移动画、缩放与 `6px` 呼吸点循环立即降级为静止实心点或 `≤ 80–100ms` 纯透明切换。
5. **三端响应与 W3C APG 无障碍（`1280 / 728 / 390`）**：全视口零横向溢出；双栏冲突对照在 `< 600px` 自动切上下堆叠；粗指针触控热区 `≥ 44×44px`；`AlertDialog` 打开锁背景 `inert` + 焦点陷阱、危险框初始焦点强制落「取消」且禁默认回车、关闭后 100% 归还焦点至触发源；所有状态变化经节流 `aria-live="polite"`（高危/断连按需）静音可读。

---

## 4. 已锁定决策记录（2026-12-25 Lev 已锁定 · `#P1–#P4 = A / A / A / A`）

以下 **4 项 `patterns` 层关键设计分岔** 已于 2026-12-25 由 Lev 正式锁定为全部采用 **选项 A**，全部备选方案 B 已标明**退役 / 历史对照，不采用**；离线交互样张 [`patterns-core.html`](../prototypes/patterns-core.html) 默认锁定 A 并保留历史 B 档对照参考：

| 编号 | `patterns` 层关键决策项 | 已锁定结论（2026-12-25 Lev 已锁定） | 已退役 / 历史对照备选（不采用） | 影响范围 |
| :--- | :--- | :--- | :--- | :--- |
| **`#P1`** | **409 同块并发冲突（`ThreeWayConflictPanel`）的呈现位置与形态** | **选项 A（已锁定）· 原位内嵌双栏对照条**：直接在冲突段落原位展开「你刚手改的段落」vs「Silan 提议版本」双栏卡片（`< 600px` 自动上下堆叠），保留上下文与相邻 `surface` 块可见性，一键「保留我的版本 / 采纳此版本 / 手动合并两版文字」 | ~~选项 B · 点击顶栏「逐段对照」弹出独立大对照抽屉/模态框集中处理~~（已退役 / 历史对照，不采用） | 模式 1 并发冲突解决体验 |
| **`#P2`** | **自然语言 C3 撤权确认卡（`C3RevokeConfirmationCard`）主按钮的色彩层级** | **选项 A（已锁定）· 中性高对比主钮（`primary` 墨黑/珠白）+ 琥珀纯字眉标**：撤权本身可逆（随时可重新托付），将实心危险红（`--color-danger-solid`）严守于真正不可逆的「彻底遗忘」0 字节销毁弹窗，四分控制风险色阶分明 | ~~选项 B · 将「立即收回权限」主钮升格为危险红实底 `--color-danger-solid`~~（已退役 / 历史对照，不采用） | 模式 2 C3 撤权卡与四分控制风险分层 |
| **`#P3`** | **等宽一体 `LiveActivityBar` 展开面板未来停靠右侧（`docked_right`）的触发策略** | **选项 A（已锁定）· 显式点击 `停靠右侧` 切换（默认 `inline_expanded` 原地等宽展开）**：顶栏右置极轻中性 `停靠右侧` 图标按钮（仅宽屏桌面可用），仅在用户主动点击时回调迁移至阶段 5 右侧边栏，绝不自动抢占正在右侧手改的原笔记 | ~~选项 B · 长任务超阈值（`> 15s` 或步数 `≥ 4`）自动抢占停靠右侧边栏~~（已退役 / 历史对照，不采用） | 模式 3 `DockableLiveActivityShell` 与阶段 5 衔接 |
| **`#P4`** | **双桌面 `replaced` 提示形态与单设备「移除授权」防误触强度** | **选项 A（已锁定）· `replaced` 非阻塞诚实条（允许离线继续读笔记）+ 单设备移除单步轻确认（焦点锁取消）**：旧机收到 `replaced` 后停止自动重连并支持「保持只读查看」或「切换回本机接管」；已连设备点「移除授权」经单步轻确认即秒级吊销并展示诚实回执 | ~~选项 B · `replaced` 升格为全屏阻塞弹窗，或设备移除零二次确认点击即刻吊销~~（已退役 / 历史对照，不采用） | 模式 4 跨设备接管与单设备撤权手感 |
