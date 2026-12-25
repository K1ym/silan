# Silan 智能体组件规范 · 诚实回执、审批卡、实时态与原件接管（Receipts, Approval & Live）

[智能体组件总纲](README.md) · [对话流、思考工具与指令栏](stream-tools-prompt.md) · [基础组件总纲](../components/README.md) · [操作与输入](../components/actions-inputs.md) · [浮层、导航与列表](../components/overlays-navigation.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（组 4–7）**：`HonestReceipt` & `PyramidReport` · `ApprovalCard` · **`LiveActivityBar` & 等宽一体展开任务面板** · `ArtifactRefCard` & `TakeoverBanner`。  
> 严格对接后端冻结契约 `C-1`（[`v056-reconcile.ts`](../../../packages/contracts/src/v056-reconcile.ts)）、`C-2`（[`v056-detached-outbox.ts`](../../../packages/contracts/src/v056-detached-outbox.ts)）、`C-3`（[`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts)）与终版 [`voice-copy.md`](../foundations/voice-copy.md)，**纯呈现 + 回调、零权限推导与 I/O、日常卡片全面隐藏模型运行费用与额度数字**。

---

## 1. `HonestReceipt` & `PyramidReport`（两行诚实回执与三层金字塔离页汇报）

### 1.1 定位与硬工程语义（严格对接 `C-2`）
智能体后台执行、局部失败、用户拒绝某步、中途断连或进程重启后，界面**绝不允许为了显得「顺利」而把未完成、中断或未知结果收折为单一「已完成」**。本组拆为两个互补纯展示组件：
- **`HonestReceipt`（两行诚实回执）**：严格投影 `C-2` `TwoLineReceiptSchema` 与 `DetachedRunStatusView`，在结构上永久分开「第 1 行 · 已落盘动作」与「第 2 行 · 剩余任务 / 未执行 / 结果未知 / 中断原因」，并在涉及本地笔记或外部服务（如 Gmail 发件箱）时支持前置 `16×16px` 轻量源图标；
- **`PyramidReport`（三层金字塔离页汇报）**：严格投影 `C-2` `PyramidSummarySchema`，用于切页或离开后返回查看后台完成任务——**不设 450 字机械字数上限**，详略随任务复杂度自然伸缩，**仅展示耗时等客观节奏信息，不展示模型运行花费**。

### 1.2 `HonestReceipt` 解剖、四态矩阵与 `OutcomeUnknown` 禁重放铁律
```
╭──────────────────────────────────────────────────────────────────────────╮ ← R12, bg-subtle, 0.5px hairline
│ ✓ [📄] 本地草稿「退换货说明」已保存。 [打开原件]         outcome_unknown │ ← Row 1: 已确认落盘事实 + 可选源轻标
│ ──────────────────────────────────────────────────────────────────────── │ ← 0.5px --color-border-hairline
│ ⚠ [M] Gmail 邮件发送在中途断开，结果尚未确认。已停用自动重试，请先查看发 │ ← Row 2: 未知结果/剩余事实 + 源轻标
│        件箱再决定。                                                      │
│        [🔒 重放已禁用]   [查看发件箱]   [人工接手]                       │ ← replayForbidden=true 强锁禁重放
╰──────────────────────────────────────────────────────────────────────────╯
```

- **核心 Props（纯呈现，零续跑/重放网络调用）**：
  - `receiptKind: "partial" | "rejected" | "outcome_unknown" | "interrupted"`；
  - `committedLine: string`（对应 `TwoLineReceipt.actionLine`）、`committedSourceIcon?: AiSourceIconSpec`；
  - `remainingLine: string`（对应 `TwoLineReceipt.remainingLine`）、`remainingSourceIcon?: AiSourceIconSpec`；
  - `replayForbidden: boolean`（对应 `DetachedRunStatusView.replayForbidden`）；
  - `artifactAction?: { label: string; onOpen: () => void }`；
  - `recoveryActions?: Array<{ id: string; label: string; variant?: "secondary" | "ghost" | "primary"; disabled?: boolean; disabledReason?: string; onSelect: () => void }>`；
  - `pendingSuspensionSlot?: ReactNode`。

| 四类诚实状态（`C-2`） | 第 1 行（已发生事实） | 第 2 行（未完成 / 未知事实） | 动作栏硬约束 |
| :--- | :--- | :--- | :--- |
| **`partial`（部分成功 + 后续失败）** | `✓` `--color-success-text` + 可选笔记轻标 + 已落盘笔记/文件 + `打开原件` | `!` `--color-danger-text` + 失败环节与「未自动重试」说明 | 允许显式点击「继续核对 / 仅重跑剩余步骤」（绝不冒充已全量完成） |
| **`rejected`（用户拒绝某项外发）** | `✓` `--color-success-text` + 可选表格/笔记轻标 + 已整理保存的本地成果 + `打开原件` | `—` `--color-text-tertiary` + 可选 Gmail 轻标 +「按你的决定，未发送，内容保留在草稿中」 | 无恐慌报错色，冷静确认草稿安全保留 |
| **`outcome_unknown`（断连结果未知）** | `✓` `--color-success-text` + 本地已确认保存项 + `打开原件` | `⚠` `--color-warning-text` + 可选外部服务轻标（如 Gmail）+「中途断开，结果尚未确认。已停用自动重试，请先查看发件箱再决定」 | **当 `replayForbidden === true` 时组件层强锁禁用态**：渲染 `aria-disabled="true"` 的 `🔒 重放已禁用`（`--color-bg-subtle` + `--color-text-tertiary` + `--color-border-strong`，暗态 AA 清晰可读且绝不触发重放），并行提供 `查看发件箱` / `人工接手` |
| **`interrupted`（重启中断）** | `✓` `--color-success-text` + 已保存阶段成果 + `打开原件` | `!` `--color-warning-text` +「应用刚重新启动，剩余步骤已停在中断处，未自动续跑」 | 仅由用户显式点击 `从断点继续` 或 `人工接手` 触发回调，绝不自动静默续跑 |

### 1.3 `PyramidReport` 解剖与无费用/无字数硬上限规范
```
╭──────────────────────────────────────────────────────────────────────────╮ ← Level 1, R16, bg-elevated
│ 离页完成汇报                                                  耗时 2m 14s │ ← 12px tertiary, tabular-nums (零花费数字)
│ 已核对完 4 家橱柜报价，总价区间在 ¥18,400–¥22,900……                      │ ← Layer 1: 结论句 (15px/24px)
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ [📄] 厨房报价对比 · 动态笔记 · 第 4 版 · 2 分钟前更新     打开原件 › │ │ ← Layer 1: 嵌入 ArtifactRefCard
│ └──────────────────────────────────────────────────────────────────────┘ │
│ • 板材差异：只有「松木工坊」默认含防潮层…… 报价单附件 p.2                 │ ← Layer 2: 关键依据 (带出处)
│ • 工期提醒：你上周定下 6 月 15 日前完工 记忆引用 · 5 月 12 日笔记……      │
│ • 未计入项：四份报价均未包含旧橱柜拆除费，建议按 ¥600 预留。              │
│ ──────────────────────────────────────────────────────────────────────── │
│ 待决定项（1）                                                            │ ← Layer 3: 可选唯一待决项
│ 给两家候选门店的补充询问邮件已放进草稿箱，尚未发送……                      │   (无待决项时整块静默省略)
╰──────────────────────────────────────────────────────────────────────────╯
```

- **核心 Props（直接映射 `C-2` `PyramidSummarySchema`）**：
  - `eyebrowMeta?: { label?: string; elapsedLabel?: string }`（仅呈现耗时等客观节奏，**隐藏模型运行花费**，强制 `tabular-nums`）；
  - `headline: string`（第 1 层结论句，`15px / 24px` `--color-text-primary`，**不设 450 字机械截断**）；
  - `artifactRefsSlot?: ReactNode`（第 1 层原件直达位，默认组合 `ArtifactRefCard variant="compact"`，见总纲 `#A4`）；
  - `evidenceBullets: Array<{ id: string; lead?: string; text: string; citationSlot?: ReactNode }>`（第 2 层关键依据，`13.5px / 21px`，可按任务复杂度自然增减）；
  - `pendingDecision?: { prompt: string; urgency: "immediate_approval" | "when_convenient"; actionSlot?: ReactNode } | null`（第 3 层唯一待决定项；无待决项时零渲染）。

---

## 2. `ApprovalCard`（四级权限与外发确认卡）

### 2.1 定位、四区对标与绝对视觉红线
严格对标 **2026-12 Codex 审批卡与 Prompt Bar（`22`/`23`）**、终版 [`voice-copy.md` §4A](../foundations/voice-copy.md#场景-④一次托付持续托付与四分控制确认文案) 与后端冻结契约 **`C-3`**（[`v055-workspace-grants.ts`](../../../packages/contracts/src/v055-workspace-grants.ts)）：
- **彻底清零彩底横条与红绿灯胶囊**：整卡维持 95%+ 冷润矿物中性面（`--color-bg-elevated` + `--radius-xl 16px` + `--shadow-md` + 暗态 `0.5px` `--color-border-specular` 顶高光，内距 `16px 18px`）；
- **唯一霁青蓝单焦点主确认钮（已锁定 `color.md` `#2 = B` 与 `#A2 = A`）**：全卡仅右下角主确认胶囊使用 `--color-accent-solid`（亮 `#1D689E` / 暗 `#226DA3`），实心危险红严守破坏性销毁弹窗（如「彻底遗忘」）；
- **隐藏模型运行额度数字、保留真实业务金额**：卡 2 / 卡 3 副文**不展示**「单次上限 ¥5.00」等模型运行额度限制（额度治理归属设置/隐私与权限）；卡 4 不可逆采购/付款卡**必须保留**用户这笔真实外部交易的收件方、业务金额与是否续费（`涉及 ¥1,480.00（单次采购，无续费）`）；
- **外部服务轻量源图标（零写死 · 缺失静默隐去）**：当确认卡涉及外部服务（如卡 4 经外部邮箱或日历执行），若数据层提供真实 `sourceIcon` 则在收件/出处行前置 **`16×16px` 轻量源图标**，缺失或加载失败时直接静默隐去（`null`），文字自然顺齐，零彩底外框与回退占位。

### 2.2 四级时效与卡内 6 档原位改期联动矩阵（严格对接 `C-3`）

| 级别与 `ApprovalTimeHorizon.kind` | 顶行纯字眉标（`13px / 500`，零底零框） | 卡内原位改期（`allowInPlaceTermOverride`） | 副文与强制展示字段（零模型运行额度文案） | 底栏动作与同步动词 |
| :--- | :--- | :--- | :--- | :--- |
| **卡 1 · 一次托付**<br>`once_this_turn` | `[circle-dot 15px]` **`仅限本次 ⌄`**<br>`--color-text-secondary` | 若后端传入 `allowInPlaceTermOverride: true` 与 `entrustmentScopeCandidate`，允许点开微调；**默认严禁预选长期权限** | `完成后自动失效，不开启目录权限。查看详情` | 无左保底钮 · 右 `取消 [Esc]` · **`同意本次 [↵]`** |
| **卡 2 · 有限期持续托付**<br>`finite` | `[calendar 15px]` **`7 天内有效 · 至 1 月 1 日到期 ⌄`**<br>`--color-accent-text` `tabular-nums`<br>*(改写后旁注静灰 `已调整`)* | **支持 6 档原位改期**：点击展开同心 **`R12 − 6px = R6`** Level 3 纯实底选单（零毛玻璃），覆盖 `WorkspaceGrantTermOverridePresetSchema` 全部 6 档 | `至 YYYY-MM-DD 自动恢复询问，仅限此目录整理，可随时撤销。查看详情` | 左 `仅本次`（改回「仅限本次」时 `0ms` 自动收起）· 右 `取消` · **`授权 7 天`**（随选档 `0ms` 变 `授权至今日结束 / 授权 30 天 / 授权至 M 月 D 日`） |
| **卡 3 · 无固定期限持续托付**<br>`until_revoked` | `[repeat 15px]` **`持续有效 · 直到你撤销 ⌄`**<br>`--color-warning-text` | **支持原位收紧**：用户可直接点开改短为 `30 天内` / `7 天内` / `今天内` / `仅限本次` | `无自动到期日，不含对外发送或付款，可随时在「隐私与权限」撤销。查看详情` | 左 `仅本次` · 右 `取消` · **`持续授权`**（收紧后动词与顶行纯字色 `0ms` 同步切换） |
| **卡 4 · 不可逆外部动作**<br>`irreversible_immediate` | `[alert-circle 15px]` **`立即发出 · 无法撤回`**<br>`--color-danger-text`（**无 `⌄`**） | **严禁改期**（`C-3` 强制 `allowInPlaceTermOverride: false`） | 必须清晰呈现外部服务轻标（如 `[Gmail 16px]`）、`recipientOrTarget`（收件方）、**真实业务交易金额 `amountDisplay`**（`¥1,480.00`）、`recurrence`（单次采购，无续费）与 `taintedByExternalInput`（外部网页引用）+ 中性下划线 `查看邮件正文` | 右 `保留草稿 [Esc]` · **`立即发送`**（**禁默认回车 `[↵]`**，防误触不可逆外发） |

#### 6 档同心原位改期选单精确规范（`WorkspaceGrantTermOverridePresetSchema`）
- 容器复用阶段 2 `Select.Content`：Level 3 纯实底 `--color-bg-elevated` + `--shadow-lg`（暗态含 `0.5px` 顶高光、零毛玻璃），外圆角 `--radius-lg (12px)`、四边内距 `6px`、选项圆角 `--radius-sm (6px)`（`12 − 6 = 6px` 精确同心），宽 `264px`；`< 600px` 移动端自动降级为底抽屉（`#C4 = A`）；
- 严格按短到长排列，`until_revoked` 以 `--hairline` 细线独立分隔于末位并轻染 `--color-warning-text`：`仅限本次` → `今天内` → `7 天内` → `30 天内` → `自定义到期日…` → 分隔线 → `持续有效，直到你撤销`。

### 2.3 Props / Slots 契约与决定态生命周期（对接 `C-1` `R4`）
- **核心 Props（纯呈现，绝不推导授权或调 `/resume`）**：
  - `fiberId: string`、`decisionState: "pending" | "in_flight" | "settled" | "stale" | "rejected"`；
  - `horizon: ApprovalTimeHorizon`、`allowInPlaceTermOverride: boolean`、`allowedTermOverridePresets?: WorkspaceGrantTermOverridePreset[]`、`proposedPreset?: WorkspaceGrantTermOverridePreset`、`selectedPreset?: WorkspaceGrantTermOverridePreset`、`customExpiresAtMs?: number`、`isTermEdited?: boolean`；
  - `sourceIcon?: AiSourceIconSpec`（可选外部服务轻标，如 Gmail / 日历）、`question: string`、`boundarySummary: string`、`detailsLabel?: string`、`detailsSlot?: ReactNode`；
  - 回调：`onTermOverrideChange?: (preset, customExpiresAtMs?) => void`、`onApprove: () => void`、`onApproveOnceFallback?: () => void`、`onReject: () => void`。
- **5 档决定生命周期**：`pending` → 点击 `0ms` 锁死进入 `in_flight`（保持焦点不丢焦）→ `settled` / `stale`（`409 already_settled / stale_run_basis` 冷静说明无需重复操作）/ `rejected`。

---

## 3. `LiveActivityBar` & 展开任务面板（等宽一体实时微条与任务面板）

### 3.1 定位与「等宽一体」核心构造原则
继承 **2026-09~11 Manus 2.0（`28`/`29`）** 的底托顶唇交互心智，并按产品终审要求**彻底取消分离的窄幅独立浮卡**，升级为**与下方 `PromptBar` 100% 等宽、由同一连续容器原地向上无缝长高展开的一体化构造**：
- **宽度 100% 一致**：无论收起态还是展开态，容器外宽与下方 `PromptBar` 严格同为 **`100%`（桌面阅读列内 `max-width: 680px`）**，杜绝左边窄一截的独立小浮卡割裂感；
- **单一连续容器原地展开**：收起时是紧贴 `PromptBar` 顶沿的 `40px` 单行实时微条；点击后**不是在空中另起第二个盒子，而是由同一个顶部圆角外壳原地向上无缝展开**，内部承接标题行、实时成果预览、步骤时间轴与五态底部操作栏，底缘仍紧密咬合 `PromptBar` 顶弧，收展浑然一体；
- **零模型运行费用**：底部左栏仅陈述当前工作范围（如 `仅限「客厅装修」空间 · 后台持续推进`），**严禁出现模型运行花费数字**。

### 3.2 收起态 vs 原地无缝展开态解剖
```
① 收起态（单行唇条 · 与 PromptBar 100% 同宽，可见高 40px）
╭──────────────────────────────────────────────────────────────────────────╮ ← 顶圆角 R20 (20px 20px 0 0)
│ [44×30 缩略]  ● 处理中 · 整理「客厅装修」3 份报价单            00:18  ⌃  │   bg-subtle, 0.5px hairline
├══════════════════════════════════════════════════════════════════════════┤ ← 无缝咬合 PromptBar R20 顶弧
│ 继续告诉 Silan 下一步安排……                                         (↑)  │ ← 同宽 100% PromptBar
╰──────────────────────────────────────────────────────────────────────────╯

② 原地无缝展开态（同一个连续容器向上长高，仍与 PromptBar 100% 同宽，零割裂缝隙！）
╭──────────────────────────────────────────────────────────────────────────╮ ← 同一连续外壳 (R20 顶角)
│ ● 正在整理「客厅装修」报价单                                   00:18  ⌄  │   Level 3 纯实底 bg-elevated
│ ──────────────────────────────────────────────────────────────────────── │   暗态 0.5px specular 顶高光
│ ┌──────────────────────────────────────────────────────────────────────┐ │   零 backdrop-filter 假毛玻璃
│ │ [📄] 厨房报价对比 · 动态笔记                                实时更新 │ │ ← 实时成果微预览 (R8, bg-subtle)
│ │ 松木工坊（含防潮层）¥18,400   ·   简筑木作（加防潮层）¥19,600        │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│  [📄] 读取「客厅预算表」当前版本                                         │ ← 节点轴心时间轴 (复用源轻标)
│   │                                                                      │
│   ●   按你刚改的 28 ㎡ 重算地板与橱柜总价                                │
│   │                                                                      │
│   ○   补充水电增项与拆旧费用提醒                                         │
│ ──────────────────────────────────────────────────────────────────────── │
│ 仅限「客厅装修」空间 · 切页不中断               [暂停] [接管] [直达原件] │ ← 零运行费用 + 五态联动操作栏
├══════════════════════════════════════════════════════════════════════════┤ ← 底缘紧密咬合 PromptBar R20 顶弧
│ 继续告诉 Silan 下一步安排……                                         (↑)  │ ← 同宽 100% PromptBar
╰──────────────────────────────────────────────────────────────────────────╯
```

### 3.3 精确几何、层次、动效与五态联动
- **一体外壳几何与层次**：
  - 宽度：`width: 100%`（严格跟随外层对话/指令锚点 `max-width: 680px`）；
  - 接缝咬合：底缘向下延展 `14px`（`margin-bottom: -14px; padding-bottom: 14px;`）稳压在 `PromptBar`（`z-index: 2`, `border-radius: 20px`）顶弧后方，无论收起还是展开均保持零缝隙咬合；
  - 材质跃迁：收起态采用轻静 `--color-bg-subtle` + 上/左右 `0.5px` 发丝边；展开态平滑切入 Level 3 纯实底 `--color-bg-elevated`（亮 `#FFFFFF` / 暗 `#26282D`）+ `--shadow-lg` + **暗态顶部 `0.5px` `--color-border-specular` 物理微高光**，**全面禁用 `backdrop-filter: blur()`**；
  - 展开动效：内部面板体采用 CSS Grid `grid-template-rows: 0fr ↔ 1fr`（`200ms --ease-out` 入 / `150ms --ease-in` 出）+ 内部内容 `opacity 0→1` 原地向上平滑长高，可随时中断；**Reduce Motion 降级为 `0ms` / `80ms` 纯透明切换**；
  - 移动端 `< 600px`：保持 `100%` 等宽原地紧凑展开（内部步骤区设柔性滚动限高且严禁 `vh/dvh`），触控热区 `≥ 44×44px`，`Esc` 或点击顶行收起键立即折叠并 100% 归还焦点至触发头。
- **五态顶部与底部操作栏严格语义联动**（终态退出策略见总纲 `#A3`）：

| 运行状态 (`status`) | 顶行微标与摘要 | 展开态底部操作栏（严格语义联动，零无效按钮） |
| :--- | :--- | :--- |
| **`thinking` / `working`** | `6px` 霁青蓝轻呼吸点（Reduce Motion 静止）+ 当前步骤 + `00:18` | `暂停`（`0ms` 急停）· `接管` · **`直达原件`** |
| **`waiting`** | `6px` `--color-warning-solid` 静止点 + `等待确认 · 目录修改范围` | `暂停` · **`前往确认卡`**（滚动聚焦当前 `ApprovalCard`） |
| **`done`** | `14px` `--color-success-text` 细勾 `✓` + `3 份报价单已整理完成` | **隐藏 `暂停`** · 保留 `接管编辑` · **`直达原件`**（收起态右置 `打开原件 ›` + 静默 `×`） |
| **`error`** | `14px` `--color-danger-text` 细线警示符 + `未完成 · 2 份已保存，1 项中断` | `人工接手` · **`查看两行回执`** |

- **Compound Parts 与核心 Props（纯呈现，零轮询）**：
  - `LiveActivityBar.Root`：`status`、`expanded / defaultExpanded / onExpandedChange`、`stepLabel: string`、`elapsedLabel?: string`、`scopeLabel?: string`（如 `仅限「客厅装修」空间 · 切页不中断`，**无运行花费字段**）、`thumbnailSlot?: ReactNode`、`quickAction?`、`onDismiss?`；
  - `LiveActivityBar.Panel`（一体展开内容槽，取代旧分离 `AgentPopupCard`）：`title: string`、`previewSlot?: ReactNode`、`steps: Array<{ id; label; state: "done" | "active" | "queued" | "error"; sourceIcon?: AiSourceIconSpec }>`、`onStop?`、`onTakeover?`、`onOpenArtifact?`、`onJumpApproval?`、`onViewReceipt?`。

> **未来扩展预留（本期阶段 3 / `FE-W1` 不实现，仅记录接口留白）**：等宽一体任务面板在展开态下，后续可支持进一步**「展开 / 停靠至右侧边栏（成果区）」**（如由顶栏附加停靠触发位转入右侧宽面持续对照），本期保持原地等宽一体展开结构，具体交互设计归入后续路线图按需推进。

---

## 4. `ArtifactRefCard` & `TakeoverBanner`（轻质原件引用卡与诚实人工接管条）

### 4.1 `ArtifactRefCard`（Craft 3.7.4 冷润轻质原件引用卡 + 零写死源图标）
对标 **2026-12 Craft 3.7.4（`25–26`、`craft-update-3-7-4-2`）** 的内嵌轻盈卡片秩序，彻底剥离暖米营销壁纸，锁定冷润纯白（`#FFFFFF`）/ 暗抬升（`#26282D`），承接 `C-2` 全部 5 类成果（`note / file / batch / canvas / surface`），并支持按数据层传入的 `sourceIcon` 前置 **`16×16px` 轻量源图标**（缺失或加载失败时直接静默隐去 `null`，不留破图或灰占位，标题与眉标自然顺齐）：

```
① compact（回执与金字塔汇报默认 · 高约 46px，R8）
┌────────────────────────────────────────────────────────────────────────┐
│ [28×28 含 16px 笔记/PDF/表格轻标]  厨房报价对比            打开原件 › │
│                                    动态笔记 · 第 4 版 · 2 分钟前更新  │
└────────────────────────────────────────────────────────────────────────┘

② preview（独立成果与离线可运行工具 · Level 1，R12，pad 13px 15px）
┌────────────────────────────────────────────────────────────────────────┐
│ [⊞ 16px 表格轻标] 可运行成果 · 核价工具              离线可用 · 第 6 版 │
│ 花材进货核价表                                                         │
│ 已加入「运费 15 元」计算项，保留 2 份历史报价（¥240 / ¥375）与手改备注。 │
│ 上次更新 · 今天 14:20                                      打开原件 › │
└────────────────────────────────────────────────────────────────────────┘
```

- **核心 Props（纯呈现 + 打开回调，零路由耦合）**：
  - `variant: "compact" | "preview"`（已锁定 `#A4 = A`）；
  - `kind: "note" | "file" | "batch" | "canvas" | "surface"`、`sourceIcon?: AiSourceIconSpec`（可选数据驱动源图标；缺失或加载失败静默隐去 `null`，文字与布局自然顺齐，零占位空洞）；
  - `title: string`、`metaLabel: string`（含版本号与相对时间，强制 `tabular-nums`）、`excerpt?: string`、`offlineAvailable?: boolean`、`thumbnailSlot?: ReactNode`、`openLabel?: string`（默认 `打开原件`）、`onOpen: () => void`。

### 4.2 `TakeoverBanner`（手改未重读 / 并发冲突 / 重启断点诚实接管条）
直接守住 [JOURNEYS.md](../../product/JOURNEYS.md) `J1` / `J2` 两条生命线——**「人手改后未重读前绝不假装智能体已读到最新版」** 与 **「并发手改冲突与重启中断绝不静默覆盖或静默续跑」**：

- **三种严格模式与 Props**：`mode: "manual_edit_unread" | "revision_conflict" | "interrupted_restart"`、`title: string`、`description: string`、`primaryAction`、`secondaryAction?`；
- **三态精确视觉与文案契约**（均用 `--color-bg-subtle` + `R12` + `0.5px` 发丝环，零恐慌彩条）：

| 模式 (`mode`) | 左侧图标（`15px`） | 诚实文案模板 | 右侧动作按钮 | 硬红线 |
| :--- | :--- | :--- | :--- | :--- |
| **`manual_edit_unread`** | `pencil`（`--color-text-tertiary`） | **主行**：你刚手动保存了「杭州两日行」（第 5 版）<br>**副行**：Silan 尚未重读最新版本，不会覆盖你的手改段落。 | `先自己写`（`ghost sm`）· **`按最新版继续`**（`primary sm`） | 仅在用户主动委托且后端真实返回新修订读回结果后才可移除；**绝不凭本地草稿假称已重读** |
| **`revision_conflict`**（`409`） | `git-compare`（`--color-warning-text`） | **主行**：这份笔记刚才有新的修改，已为你保留两个版本<br>**副行**：未自动覆盖你的手改内容，请逐段选择保留哪一版。 | **`逐段对照`**（`secondary sm`） | 严禁提示「刷新页面重试」冲掉用户手改 |
| **`interrupted_restart`** | `alert-circle`（`--color-warning-text`） | **主行**：应用重启后任务已停在断点，未自动续跑<br>**副行**：此前已保存的 2 处修改完好保留。 | `查看已存进度`（`ghost sm`）· **`从断点继续`**（`primary sm`） | 严禁在重启恢复时自动派发续跑请求 |

### 4.3 Do / Don't 终检清单
- **Do**：`LiveActivityBar` 与展开任务面板保持 100% 同宽一体咬合 `PromptBar`；有真实 `sourceIcon` 时克制呈现 `16×16px` 轻标，缺失或失败直接静默隐去保证文字自然齐平；仅在卡 4 保留真实业务交易金额。
- **Don't**：严禁在组件内写死外部服务图标映射表或对缺失源图标渲染通用细线/灰地球/破图占位；严禁在任何日常交互卡片出现模型运行费用或单次额度数字；严禁将实时展开面板做成与 `PromptBar` 割裂的窄浮卡；严禁为 `OutcomeUnknown` 开放重放；严禁使用 `backdrop-filter: blur()` 或彩底红绿灯胶囊。
