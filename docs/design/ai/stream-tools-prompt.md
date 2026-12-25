# Silan 智能体组件规范 · 对话流、思考工具与指令栏（Stream, Tools & Prompt）

[智能体组件总纲](README.md) · [诚实回执、审批卡、实时态与原件接管](receipts-approval-live.md) · [基础组件总纲](../components/README.md) · [操作与输入](../components/actions-inputs.md) · [浮层、导航与列表](../components/overlays-navigation.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（组 1–3）**：`MessageTurn` & `AgentProse` · `ThinkingChain` & `ToolProgress` · `PromptBar`。  
> 严格对标 **2026-12 Codex / ChatGPT 桌面端（`21/23/24`）+ 2026 成熟开源 AI 组件库（`prompt-kit` / Vercel `ai-elements` / `assistant-ui`）+ Craft 3.7.4 Quick Entry + Claude Cowork / Linear Orbit / Dia**，100% 消费阶段 `1a + 1b` 已锁定 Token 与阶段 2 组件原语，**纯呈现 + 回调、零业务状态与 I/O**。

---

## 1. `MessageTurn` & `AgentProse`（用户消息与 Silan 流式正文）

### 1.1 定位与四区对标
承接中间对话流的人机回合主体，严格对标 **2026-12 Codex / ChatGPT 桌面端（`21`/`24`）** 与 **Dia（`s3-dia-2026-a`）**：
- **用户消息**：轻柔右对齐的极淡霁蓝气泡（已锁定 `color.md` 决策 `#1 = B`：亮 `#D7EBF8` `14.78:1` / 暗 `#1D3446` `11.60:1`，零描边、无头像）；
- **Silan 回复**：彻底无框无头像直落主画布，严守 `0px` 左侧阅读轴（与思考链、工具时间轴、审批卡、Prompt Bar 精确共轴），以均质沉静的 `15px / 24px (1.60×)` 排版承托中文长文阅读，**绝不用彩色竖线或色块标注「哪段是 Silan 写的」**。

### 1.2 解剖、垂直节奏与 Compound Parts 契约
```
                                ┌─────────────────────────────────────┐
                                │ 帮我对比这 4 家厨房橱柜报价，顺便核 │ ← UserBubble (≤72% / ≤480px)
                                │ 对一下上周定好的完工日期和预算差额。│   #D7EBF8 / #1D3446, R16, 0px border
                                └─────────────────────────────────────┘
                                           ↕ 24px (--gap-turn-inner)
[ThinkingChain / ToolProgress 无框节点轴心时间轴 · 0px 左阅读轴，无头像]
↕ 12–14px
已核对完 4 家橱柜报价，总价区间在 ¥18,400–¥22,900…… [记忆引用 · 5 月 12 日笔记]
↕ 18px
四家橱柜报价核对（同号 15px / 600，绝不用 20px 粗体搜索大头）
↕ 6px
[克制发丝线 Markdown 表格（文本兜底） / 等宽核价口径块 / 零模糊流式落纸尾句]
↕ 12–14px
[复制]  [打开原件]  [来源 3]   ← 悬停零占位微操作条
↕ 32px (--gap-turn-outer，多轮回合主停顿)
```

- **Compound Parts 与核心 Props（纯呈现，零 WS/SSE 订阅）**：
  - `MessageTurn.Root`：`role: "user" | "assistant"`、`turnId: string`、`timestampLabel?: string`、`streaming?: boolean`；
  - `MessageTurn.UserBubble`：`children`、`attachmentsSlot?: ReactNode`、`maxWidth?: number`（默认 `480px` 且 `≤ 72%`）；
  - `MessageTurn.AssistantBody`：`thinkingSlot?: ReactNode`、`proseSlot: ReactNode`、`receiptSlot?: ReactNode`、`actionsSlot?: ReactNode`；
  - `AgentProse.Root`：`streaming?: boolean`、`reducedMotion?: boolean`、`children`（列宽上限 `--stream-max-width: 680px`，约 36–42 汉字）；
  - `AgentProse.Citation`：`label: string`（如 `记忆引用 · 5 月 12 日笔记`）、`sourceTitle: string`、`evidenceQuote: string`、`scopeLabel?: string`、`onOpenSource?: () => void`、`onForgetCitation?: () => void`（点击展开 Level 3 纯实底 `Popover`，零毛玻璃）；
  - `AgentProse.Table`：克制 Markdown 数据表兜底包装（窄屏局部横向平滑滚动，绝不撑破整页）；
  - `AgentProse.CodeBlock`：`caption?: string`、`code: string`、`languageLabel?: string`、`onCopy: (code: string) => void`（`0ms` 已复制微反馈）。

### 1.3 精确视觉、零模糊流式与 Intelligence UI 升级边界

| 部位 | 字体与色彩 Token | 几何与间距 | 严禁越界与演进边界 |
| :--- | :--- | :--- | :--- |
| **用户消息气泡** | `15px / 24px / 400`，`--color-text-primary`，底色 `--color-bg-user-bubble`（亮 `#D7EBF8` / 暗 `#1D3446`） | 右对齐，`max-width: min(72%, 480px)`，内距 `10px 14px`，圆角 `--radius-xl (16px)`，零描边 | 严禁加用户头像、严禁高饱和实心蓝气泡白字、严禁套描边或投影 |
| **Silan 正文与分段** | `15px / 24px / 400`，`--color-text-primary`；`strong, b` 强制 **`600`**；对话内小节标同号 **`15px / 24px / 600`**（上距 `18px` 下距 `6px`） | 段落间距 `12px`，列表项距 `6px`，列宽上限 `680px`，中文全角标点 + `line-break: strict` | 严禁在常规回复顶部硬塞 `20px+` 粗体大头；严禁左侧留 `34px` 头像列；严禁正文蓝竖线/色块标归属 |
| **行内记忆引用** | `12.5px / 18px / 500`，`--color-accent-text` + `--color-accent-soft` 轻底 + `13px` `bookmark` 细线图标 | 圆角 `--radius-xs (4px)`，水平内距 `5px`；点击锚定展开 Level 3 溯源 `Popover` | 严禁暴露底层检索分数、向量维度或索引技术术语 |
| **核对表格与 Intelligence UI 边界** | 表头 `12px / 500` `--color-text-tertiary` on `--color-bg-subtle`；数据行 `13px / 20px` + 数值列右对齐 **`tabular-nums`** | 表格仅用水平 `--hairline` 发丝分隔（零重竖框、零斑马彩条），窄屏局部横向平滑滚动 | **Intelligence UI 演进边界**：洁净发丝线 Markdown 表格保留作为纯文本对话的轻量兜底呈现；结构化对比表、多维核对矩阵与可调口径比价在后续产品形态中归属 **Intelligence UI（生成式/交互式动态界面，如 `SurfaceSpec`）** 范畴，将在视觉与交互上作专项升级，不长期停留在静态 Markdown 表格 |
| **公式 / 代码块** | `12.5–13px / 19–20px` `--font-mono`，`--color-bg-subtle` + `0.5px` 发丝环 | 圆角 `--radius-md (8px)` + 顶栏静默复制钮（`0ms` 已复制反馈） | 严禁在普通个人场景硬套重型深色终端框 |
| **零模糊流式落纸** | 正在生成的末句保持清晰锐利主字色，可选附唯一 **`6px` `--color-accent-solid` 轻呼吸点**（`2200ms` 纯透明，Reduce Motion 下静止） | 按上层 `rAF` 真实时间平顺落字；仅在滚动条距底 `≤ 24px` 时自动贴底，用户上滚即刻释放 | **严禁 `filter: blur()` 糊字渐清**、严禁闪烁方块终端光标、严禁逐字上弹跳动、严禁抢滚 |
| **悬停微操作条** | `12px` `--color-text-tertiary`（悬停升 `--color-text-primary` + `--color-fill-hover`），`14px @ 1.35px` 图标 | 行高 `26px`，与正文间距 `12–14px`；非激活态不得撑出 `30px` 空白断层 | 仅留高频实用项（复制、打开原件、来源），绝不堆叠点赞/踩等噪点按钮 |

### 1.4 无障碍与语义红线
- 每个回合容器使用语义结构并附清晰不可见角色前缀（`你：` / `Silan：`）供读屏器准确区分发言方；
- 流式输出区采用节流后的 `aria-live="polite"`，流结束后播报一次完成摘要；复制按钮执行后 `0ms` 切换 `已复制` 与细勾 `✓`。

---

## 2. `ThinkingChain` & `ToolProgress`（思考链与工具执行过程）

### 2.1 定位、开源 AI 组件参考融合与零转译表原则
承接智能体的连续思考流与离散工具执行步骤，融合 **2026-12 Codex 桌面端（`21`）的无框静谧** 与 **2026 成熟开源 AI 组件库（`prompt-kit` + Vercel `ai-elements` + `assistant-ui`，详见 `/tmp/silan-refs-s3/INDEX.md` §5）** 的最佳实践：

1. **零硬编码转译表原则（直接呈现模型自然语言步骤）**：现代模型本身能够直接输出清晰自然的步骤说明与思考摘要，**组件层与前端适配层严禁再额外叠加一层硬编码的「底层工具名→人话转译表」**；组件直接渲染模型/运行态给出的自然语言步骤标题与简短描述，仅把原始调用输入、返回摘要或错误细节折入按需展开的 `查看详情`。
2. **吸收三家 2026 开源 AI 库的精华设计语言**：
   - **`prompt-kit`（`ChainOfThought`）**：**节点轴心竖导轨**（`16px` 固定左侧图标/源图标节点正下方居中延伸 `0.5px` 极细连接竖线，末步 `data-last="true"` 自动收尾）+ **悬停图标切箭头（`swapIconOnHover`）**（常态安静展示语义/源图标，悬停平滑切为 `14px ⌄` 暗示可点开该步明细，避免每行右侧堆满杂乱箭头）；
   - **Vercel `ai-elements`（`Reasoning` + `ChainOfThought`）**：**双轨支持**——连续思考文本块（`Reasoning`，流式自动展开、落定按 `#A1` 折起）与离散结构化步骤时间轴（`ChainOfThought`，支持 `complete / active / pending / error` 四档清晰灰度阶差）+ **步骤下嵌套轻源芯片**（`SearchResults / SourceChips`，直接挂在该步骤下方的 `R6` 轻量文件/外部来源徽标）；
   - **`assistant-ui`（`ToolGroup` + `ToolFallback`）**：**连续步骤自动归组**（单回合内交替出现的思考与工具动作收敛在同一条无框时间轴内，绝不堆叠多个独立边框手风琴卡）+ **按步折叠的结构化参数/结果区**（展开仅距所属步骤 `3px`）。
3. **严守 Silan 视觉红线（明确舍弃开源库的开发腔与噪点）**：
   - 严禁给每条工具调用套独立圆角边框盒；
   - 严禁引入 Tailwind 绑定、`Loader2` 旋转圆环、彩色红绿灯药丸徽标（`bg-green-100` 等）或刺眼扫光 `Shimmer`。

### 2.2 升级后解剖与 Compound Parts 契约
```
[●/✓] 已完成 4 步核对 · 1 项未能查验 · 用时 14 秒 ⌄       ← 顶行折叠头 (13px/18px tertiary, 零框)
  ●  读取客厅与厨房最新预算并核对工期约定  0.4s            ← 节点列 16px (悬停可展步骤时图标轻切 ⌄)
  │    [📄 客厅预算表 · 第 4 版]  [📅 6 月施工排期]        ← 嵌套轻源芯片 (14px 文件/服务轻标, R6)
  │
 [📄] 对比 4 份橱柜报价附件的板材防潮层与交期  6.2s         ← 前置 16×16px PDF 轻标 (sourceIcon)
  │    ┌────────────────────────────────────────────────┐  ← 点击该步展开详情: margin-top 3px (R6)
  │    │ 范围：4 份本地报价单附件（第 2 页）· 只读核对   │     bg-subtle, 0.5px hairline, secondary
  │    │ 结果：提取 4 家延米价、防潮层加价与预计工期     │
  │    └────────────────────────────────────────────────┘
  │
 [M] 查阅 Gmail 中松木工坊关于安装费的往来邮件              ← 前置 16×16px Gmail 官方/缓存轻标
  │    ! 网络暂时断开，未能读取最新回复，已停用自动重试     ← 诚实失败态 (14px danger icon, 零红框)
  │
  ●  正在整理最终对比结论与待决定事项……          [■ 停止]  ← 末步无下延竖线 (data-last="true") + 0ms 停止
```

- **Compound Parts 与核心 Props（纯呈现，直接承接模型直出步骤与 `C-2` 状态）**：
  - `ThinkingChain.Root`：`mode?: "timeline" | "reasoning"`、`status: "thinking" | "working" | "done" | "partial" | "error"`、`summaryLabel: string`、`elapsedLabel?: string`、`open / defaultOpen / onOpenChange`（默认策略见总纲 `#A1`：顺利完成自动收起，含失败/部分完成/阻塞则默认保持展开）；
  - `ThinkingChain.Trigger`：无框折叠头（`<button aria-expanded>`），`13px / 18px` `--color-text-tertiary` + `tabular-nums` 耗时 + `14px` 箭头（`160ms --ease-standard`，Reduce Motion `0ms`）；
  - `ThinkingChain.Timeline`：基于 CSS Grid `grid-template-rows: 0fr ↔ 1fr`（`160ms`）的无回流折叠容器，内部按步垂直排布（步间 `8px`），每个非末步由 `16px` 节点列正下方居中延伸 `0.5px` `--color-border-hairline` 连接竖线；
  - `ThinkingChain.ReasoningTrace`：用于连续思考原文流（`13px / 20px` `--color-text-secondary`，左侧极淡 `0.5px` 竖线，零背景盒，最大高度局部柔和滚动）；
  - `ToolProgress.Step`：`status: "active" | "complete" | "pending" | "error" | "blocked" | "suspended"`、`title: string`（模型直出自然语句）、`description?: string`、`durationLabel?: string`、`sourceIcon?: AiSourceIconSpec`（可选 `16×16px` 数据驱动源图标，悬停支持 `swapIconOnHover` 切为 `14px ⌄`；缺失或加载失败时静默隐去 `null` 并回归该步标准状态符号/圆点）、`sourceChips?: Array<{ id; label; sourceIcon?; onClick? }>`（芯片无源图标时仅显示纯文字，自然左齐、无空槽）、`detail?: { inputSummary?: string; outputSummary?: string; errorSummary?: string }`、`isLast?: boolean`；
  - `ToolProgress.StopAction`：`onStop: () => void`、`stopping?: boolean`（触发即 **`0ms`** 切入 `正在停止…` 锁态）。

### 2.3 步骤状态灰度分层与源图标佩戴规则

| 步骤状态 | `16px` 节点列呈现（支持 `sourceIcon` 优先） | 文字色阶与微细节 | 展开详情 (`margin-top: 3px`) |
| :--- | :--- | :--- | :--- |
| **`active`（进行中）** | 唯一 `6px` `--color-accent-solid` 轻呼吸圆点（Reduce Motion 静止） | `--color-text-primary` (`500`)，同行右侧挂轻量 `■ 停止` 胶囊（`0ms` 响应） | 可实时预览当前输入摘要 |
| **`complete`（已完成）** | 若传入真实 `sourceIcon` 且加载成功则呈 `16×16px` 轻量源图标，**缺失或加载失败时静默隐去源图标、直接呈 `14px` `--color-success-text` 细勾 `✓`**（不做通用细线/灰地球回退占位）；悬停且含详情时柔和切 `14px ⌄` | `--color-text-secondary` + 耗时 `--color-text-tertiary` `tabular-nums` + 可选下挂 `sourceChips` | 点击该步平滑展开：`R6`、`--color-bg-subtle`、`0.5px` 发丝环、`11.5px / 17px`、`--color-text-secondary`（暗态 `6.68:1` AA+） |
| **`pending`（排队中）** | `5px` 空心细环（`--color-text-tertiary`） | `--color-text-tertiary` | — |
| **`error`（失败 / 断连）** | `14px` `alert-circle`（`--color-danger-text`）；若带外部服务源图标，于步骤正文前紧跟警示符 | 失败结论 `--color-danger-text` (`500`) + 后续客观说明 `--color-text-secondary`，**绝不整行刷红底**；触发 `#A1` 默认展开保持可见 | 展示客观错误原因与「未自动重试」事实 |
| **`blocked` / `suspended`** | `6px` `--color-warning-solid` 静止点或 `14px` `alert-triangle` | `--color-warning-text` + 清晰跳转至下方 `ApprovalCard` | 展示暂停原因与范围说明 |

---

## 3. `PromptBar`（输入与托付指令栏）

### 3.1 定位与四区对标
承接用户输入想法、挂载附件/笔记上下文、轻选当前空间与工作方式、以及 `0ms` 发出/停止指令的核心锚点。融合 **2026-12 Codex 桌面端 Prompt Bar（`23`、`s3-codex-dec2026-slash-panel`）**、**Craft 3.7.4 Quick Entry（`craft-update-3-7-4-3`）** 与 **Dia Composer（`s3-dia-2026-c`）**：纯白/暗浮层 `R20` 同心圆角输入卡 + 上沿无缝咬合[**等宽一体 `LiveActivityBar` 及展开任务面板**](receipts-approval-live.md#3-liveactivitybar--展开任务面板等宽一体实时微条与任务面板) + 底栏全部轻选择采用 `inline-ghost` 纯字触发器。

### 3.2 解剖、同心几何与 Compound Parts 契约
```
╭──────────────────────────────────────────────────────────────────────────╮ ← 外圆角 R20 (--radius-2xl)
│ [[PDF] 厨房报价单.pdf 942 KB ×]   [[笔记] 客厅预算表 第 4 版 ×]          │ ← Attachments 轻预览条 (14px 文件轻标, R6)
│                                                                          │
│ 对比完四家橱柜后，顺便按 28 ㎡ 复核地板预算并预留拆旧费|                  │ ← Input (15px/22px, 自动增高 ≤8 行)
│                                                                          │
│  (+)   [📁 客厅装修 ⌄]  [🎛 标准整理 ⌄]          [自动路由 ⌄]  (🎤) (■)  │ ← 底角均等 10px 同心距 + 32×32 圆钮
╰──────────────────────────────────────────────────────────────────────────╯
```

- **Compound Parts 与核心 Props（纯受控/非受控呈现，零草稿存储与网络请求）**：
  - `PromptBar.Root`：`phase: "idle" | "ready" | "streaming" | "stopping" | "disabled"`、`dockedTop?: boolean`（上方无缝咬合等宽一体 `LiveActivityBar` / 展开面板时维持干净重叠接缝）、`value / defaultValue / onValueChange`、`onSubmit: (payload) => void`、`onStop: () => void`；
  - `PromptBar.Attachments`：`items: Array<{ id; kind: "file" | "note" | "image" | "link"; label; metaLabel?; sourceIcon?: AiSourceIconSpec }>`、`onRemove: (id: string) => void`（支持 `14×14px` 文件/源轻图标，移除后焦点平稳归还相邻芯片或输入框）；
  - `PromptBar.Input`：`placeholder`、`maxRows?: number`（默认 `8` 行）、`submitKey?: "enter" | "mod-enter"`（中英文输入法 `isComposing` 强保护）；
  - `PromptBar.Toolbar`：`leadingSlot`（`+` `IconButton` + 空间/模式 `Select` `inline-ghost`）、`trailingSlot`（模型路由 `inline-ghost` + 语音 `IconButton` + `PromptBar.SubmitOrStopButton`）；
  - `PromptBar.SubmitOrStopButton`：按 `phase` 自动切换三态圆形 `32×32px` 按钮（移动粗指针热区自动扩展至 `≥ 44×44px`）。

### 3.3 精确几何、双轨聚焦与发送/停止双态

| 维度 | 精确规格与 Token | 设计意图与底线 |
| :--- | :--- | :--- |
| **外框与同心圆角** | 背景 `--color-bg-elevated`（亮 `#FFFFFF` / 暗 `#26282D`），圆角 **`--radius-2xl (20px)`**，内距 **`12px 14px 10px 14px`**；常态 `--shadow-md`（暗态必带 `0.5px` `--color-border-specular` 顶高光） | 与对话阅读列严格共宽居中（`max-width: 680px`）；底右均等 `10px` 边距嵌套 `32×32px` 圆钮，内外弧心近重合 |
| **双轨输入聚焦** | 指针点击聚焦切 `--shadow-md-focus`（边框加深至 `--color-border-strong` + 柔和微影扩展，**严禁彩色大外框或发光流光环**）；键盘 `:focus-visible` 于内部按钮呈 `2px solid var(--color-accent-solid); outline-offset: 2px;` | 严格对齐 `color.md` §5 与 `shape-elevation.md` §4 |
| **附件 / 上下文预览条** | 芯片高 `26px`，圆角 `--radius-sm (6px)`，底色 `--color-bg-subtle` + `0.5px` 发丝环，`12px / 17px`，支持前置 **`14×14px` 数据驱动轻量源图标**（缺失或加载失败直接静默隐去、文字自然左齐、零占位空槽）+ 加粗文件名 + 次级灰大小/版本号（`tabular-nums`）+ `×` 移除键 | 无附件时彻底不占位（`0px` 高度）；超多附件自动换行且最多展示 2 行后可滚 |
| **底栏轻选器** | 复用阶段 2 `Select` `triggerVariant="inline-ghost"`（常态零底零框，展开同心 `R12 − 6 = R6` 浮层）；左侧 `2` 项内（空间 / 方式），右侧 `1` 项（模型路由） | 继承 Craft 3.7.4 轻盈呼吸，避免底栏变成重型 IDE 状态条 |
| **发送 / 停止双态圆钮** | **空输入（`idle`）**：`32×32px` 圆钮，`--color-bg-subtle` + `--color-text-disabled` + 发丝环，`disabled`；<br>**就绪发送（`ready`）**：`--color-control-primary-bg`（亮 `#141619` / 暗 `#E8EBF0`）配反色 `17px` 上箭头 `↑`；<br>**运行停止（`streaming`）**：高对比圆钮配 `16px` 圆角实心方块 `■`，点击 **`0ms`** 切入 `stopping` 锁态 | 常规发送保持中性高对比墨黑/珠白，将唯一霁青蓝留给确认卡焦点（`#2 = B`）；`streaming` 时点击停止立时响应 |
| **移动端与安全区** | `< 600px` 水平贴边距 `16px`，底部附加 `env(safe-area-inset-bottom)`；输入正文升至 **`16px`** 防 iOS 缩放；底栏按钮热区补足至 **`≥ 44×44px`**，轻选器在 `< 600px` 转底抽屉（`#C4 = A`） | 零横向溢出、严禁 `100vh/dvh` |

### 3.4 键盘快捷键与中文输入法保护
- **提交与换行**：支持默认 `Enter` 发送 / `Shift+Enter` 换行，或 `⌘↵ / Ctrl+↵` 发送，提示标签随当前配置同步；
- **IME 组合态保护（硬红线）**：`event.isComposing || event.keyCode === 229` 期间按 `Enter` 仅确认拼音候选词，**绝对禁止触发提交**；
- **运行态 `Esc` 急停与逐层退出**：存在展开的选单或 `/` 指令面板时，首次 `Esc` 关闭浮层并归还焦点至输入框；无浮层且 `phase === "streaming"` 时按 `Esc` 触发 `0ms` 停止回调。

### 3.5 Do / Don't 自检
- **Do**：保持思考时间轴无框落纸、由模型直出自然语句并按需在 `sourceIcon` 位佩戴轻量源图标；附件芯片克制清晰、删除后归还焦点。
- **Don't**：严禁维护硬编码「底层工具名→人话转译表」；严禁给每条工具调用套边框盒子或旋转圈；严禁在 `PromptBar` 四周加霓虹流光或假毛玻璃。
