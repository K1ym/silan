# Silan 组件规范 · 操作与输入（Actions & Inputs）

[组件总纲](README.md) · [浮层、导航与列表](overlays-navigation.md) · [设计系统](../DESIGN_SYSTEM.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（5 组核心基础组件）**：`Button` · `IconButton` · `SegmentedControl` · `Input` & `Textarea` · `Switch` & `Checkbox`。  
> 全部组件均严格继承阶段 `1a + 1b` 已锁定 Token 与 [组件总纲](README.md) 通用 8 状态 / 尺寸 / 无障碍契约，**100% 领域中立、零业务状态与 I/O**。

---

## 1. `Button`（按钮）

### 1.1 定位与四区对标
承载用户显式触发的即时或提交动作。承接 `color.md` **95 / 4 / 1 铁律与已锁定决策 #2 = B**：日常主操作（保存、新建、打开原件、提交表单）保持高对比**中性墨黑 / 珠白**（对齐 Arc `15` / Codex `20`）；唯一品牌色**霁青蓝**严守于同一视口内 `≤ 1–2` 处关键确认焦点（`variant="accent"`）。

### 1.2 解剖与 Slots 契约
```
┌──────────────────────────────────────────────────────────┐
│ [leading 16px]  Label（2–6 字动词优先）  [shortcut Kbd] │
└──────────────────────────────────────────────────────────┘
```
- **核心 Props**：`variant: "primary" | "accent" | "secondary" | "ghost" | "danger" | "danger-ghost"`、`size: "sm" | "md" | "lg"`（默认 `"md"`）、`shape: "default" | "pill"`（默认 `"default"`，审批卡等场景按需 `"pill"`，已锁定 `#C2 = A`）、`loading?: boolean`、`loadingLabel?: string`、`disabled?: boolean`、`type?: "button" | "submit" | "reset"`（默认 `"button"` 防止表单误提交）。
- **Slots**：`leading`（前置图标）、`children`（标签正文）、`trailing`（后置指示图标如展开 `chevron-down`）、`shortcut`（内嵌快捷键帽 `<Kbd>`）。

### 1.3 变体矩阵与精确 Token 映射

| 变体 (`variant`) | 常态背景 / 边框 / 投影 | 前景字色 | 悬停 (`Hover`) | 按压 (`Active`) | 典型适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`primary`**（默认主钮） | `--color-control-primary-bg`（亮 `#141619` / 暗 `#E8EBF0`）+ `--shadow-button-solid` | `--color-control-primary-fg`（亮 `#FFFFFF` / 暗 `#111214`） | `--color-control-primary-hover`（亮 `#272A30` / 暗 `#FFFFFF`） | `scale(0.98)` + 亮 `#0D0F12` / 暗 `#D5DAE2` | 保存笔记、新建空间、打开原件、确认常规设置 |
| **`accent`**（单焦点确认） | `--color-accent-solid`（亮 `#1D689E` / 暗 `#226DA3`）+ `--shadow-button-solid` | `--color-accent-on-solid` (`#FFFFFF`) | `--color-accent-solid-hover`（亮 `#165583` / 暗 `#2B7BB4`） | `--color-accent-solid-active`（亮 `#11466D` / 暗 `#1B5B8A`）+ `scale(0.98)` | **同视口限 1–2 处**：同意本次修改、授权 7 天、关键提交确认 |
| **`secondary`**（次要微抬） | `--color-bg-elevated`（亮 `#FFFFFF` / 暗 `#26282D`）+ `--shadow-sm`（含 `@2x 0.5px` 发丝边 + 暗态顶高光） | `--color-text-primary` | 亮 `--color-bg-subtle` + `--color-border-strong`；暗 `#2E3138` + `--color-border-strong` | 亮 `--color-fill-active`；暗 `#23252A` + `scale(0.98)` | 取消、保留草稿、导出副本、筛选触发钮 |
| **`ghost`**（轻量内联） | 透明无边 | `--color-text-secondary` | `--color-fill-hover` + 文字升 `--color-text-primary` | `--color-fill-active` + `scale(0.98)` | 工具栏次级动作、表格/卡片页脚轻操作、折叠区入口 |
| **`danger`**（不可逆实底） | `--color-danger-solid`（亮 `#C9353B` / 暗 `#C2383E`）+ `--shadow-button-solid` | `#FFFFFF`（`≥ 5.18:1` AA） | 亮 `#AD282E` / 暗 `#D0454B`（`≥ 4.54:1`） | 亮 `#962026` / 暗 `#B12F35` + `scale(0.98)` | **仅限弹窗内最终不可逆确认**（彻底遗忘、删除目录、收回权限） |
| **`danger-ghost`**（轻量危险入口） | 透明无边 | `--color-danger-text` | `--color-danger-soft` | 亮 `rgba(201,53,59,0.14)` / 暗 `rgba(244,126,130,0.16)` | 列表或卡片中的次级危险触发入口（避免常态满屏刺红块） |

### 1.4 尺寸、前置图标光学内边距与快捷键帽几何

严格继承 `iconography.md` §3.1 与 `spacing-layout.md` §5（`24×24` 图标左侧自带安全空白，必须收紧左侧内距抵消视觉右偏）：

| 档位 | 高度 | 圆角 (`default` / `pill`) | 字号 / 字重 | 纯文字内距 | **带前置图标光学内距** | 带后置图标光学内距 | 图标与字距 | 图标规格 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`sm`** | `28px` | `6px` / `9999px` | `12px / 500` | `0 11px` | **`0 11px 0 8px`** | `0 8px 0 11px` | `6px` | `14px @ 1.35px` |
| **`md`** | **`32px`** *(移动 `44px`)* | `8px` / `9999px` | `13px / 500` | `0 14px` | **`0 14px 0 11px`** | `0 11px 0 14px` | `6px` | `16px @ 1.50px` |
| **`lg`** | `40px` *(移动 `44px`)* | `8px` / `9999px` | `14px / 500` | `0 18px` | **`0 18px 0 14px`** | `0 14px 0 18px` | `8px` | `18px @ 1.55px` |

- **内嵌快捷键帽（`<Kbd>` Slot，对齐 Codex `22`）**：
  - 字体 `11px / 15px` `--font-mono` `tabular-nums`，高 `18px`（`sm`）/ `20px`（`md/lg`），水平内距 `5px`，距左侧文案 `6px`；
  - 圆角随按钮形态同心嵌套：矩形按钮内用 `--radius-xs (4px)`，胶囊按钮（`pill`）内用 `--radius-full (9999px)` 且右端净距 `4px`；
  - 色彩自适应：`secondary / ghost` 上用 `rgba(20,22,25,0.06)`（暗 `rgba(242,243,246,0.10)`）配 `--color-text-tertiary`；`primary / accent / danger` 实底上自动切半透反色底（亮实底 `rgba(255,255,255,0.18)`、暗珠白 `rgba(17,18,20,0.12)`）确保清晰可读。

### 1.5 加载态防宽跳动与 `0ms` 防双击锁死
1. **即时锁死（`0ms` 白名单 #6）**：触发提交/确认瞬间 `0ms` 设置 `data-loading="true"`、`aria-busy="true"` 与 `aria-disabled="true"`，在脚本层拦截一切二次点击与连按回车，同时**保留原生焦点不转移**（严禁把按钮改成 `disabled` 导致焦点突然丢失回 `<body>`）。
2. **零宽跳动渲染**：按钮内层标签容器切为 `visibility: hidden`（精确保留原宽高），绝对居中叠放 Silan 静谧加载指示——**1 枚 `6px` 同前景色呼吸圆点**（`2200ms` 纯透明 `0.35 ↔ 1.0`，严禁大号旋转圆环或跳动三点波浪，遵循 `motion.md` §4.2）；若业务传入语义更清晰的 `loadingLabel`（如「保存中……」），须配合容器 `min-width` 锁住原宽度并同步渲染静止或轻呼吸微点。
3. **Reduce Motion 降级**：加载微点立即冻结为静止 `opacity: 1` 实心点，按压取消 `scale(0.98)` 缩放。

### 1.6 键盘、无障碍与文案规范（Do / Don't）
- **键盘**：支持 `Enter` / `Space` 激活；`:focus-visible` 呈现 `2px solid var(--color-accent-solid); outline-offset: 2px;`。
- **文案（继承 `voice-copy.md` §4）**：动词优先、中文 `2–6` 字、英文 Sentence case `1–3` 词，末尾零句号。
- **Do**：同组并排按钮高度完全一致；常规保存用 `primary` 中性墨黑，真正需要决策的审批确认才用 `accent` 霁青蓝。
- **Don't**：严禁在普通工具栏堆叠 3 个以上 `accent` 蓝色按钮；严禁使用「确定 / 好的 / OK」等无上下文动词；严禁加载态把按钮缩成小圆点引起整行按钮位移。

---

## 2. `IconButton`（纯图标按钮）

### 2.1 定位与四区对标
用于工具栏、面板顶栏、列表行尾与输入区附着控件的高频紧凑动作（对齐 Apple HIG Toolbar / Square Buttons、Codex `23` Prompt Bar 控件与 Craft `25` 顶栏按钮）。

### 2.2 解剖与尺寸矩阵
- **核心 Props**：`aria-label: string`（**类型层必填**）、`variant: "ghost" | "secondary" | "primary" | "accent" | "danger-ghost"`（默认 `"ghost"`）、`size: "sm" | "md" | "lg"`（默认 `"md"`）、`shape: "default" | "circle"`（默认 `"default"`，Prompt Bar 发送/停止钮用 `"circle"`）、`pressed?: boolean`（用于双态切换型图标钮，绑定 `aria-pressed`）、`tooltip?: string`、`shortcut?: string`。

| 档位 | 桌面可视正方形尺寸 | 移动端触控热区 | 圆角 (`default` / `circle`) | 图标尺寸与实绘线宽 | 典型用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`sm`** | **`28×28px`** | `≥ 44×44px`（透明伪元素） | `6px` / `9999px` | `14px @ 1.35px` 或 `16px @ 1.50px` | 列表行悬停操作（`···`、置顶）、卡片右上微操作、输入框尾随清除钮 |
| **`md`（默认）** | **`32×32px`** | `≥ 44×44px`（透明伪元素） | `8px` / `9999px` | `16px @ 1.50px` 或 `18px @ 1.55px` | 顶栏导航与收折侧栏、工具栏常规按钮、圆形发送/停止钮 |
| **`lg`** | **`36×36px`** | `≥ 44×44px`（透明伪元素） | `8px` / `9999px` | `18px @ 1.55px` 或 `20px @ 1.65px` | 独立大卡片顶操作、媒体/预览主控制按钮 |

### 2.3 状态、Tooltip 延迟契约与无障碍铁律
1. **强制无障碍名称**：严禁渲染无 `aria-label`（或无 `aria-labelledby`）的 `IconButton`；图标 `<svg>` 必须标记 `aria-hidden="true"`。
2. **双态切换反馈（Toggle IconButton）**：收藏、置顶、静音、收折等有持久开关状态的按钮，激活时按 `iconography.md` §3.2 切换为**实心图标（Solid）** + `--color-fill-active` 轻中性底 + `aria-pressed="true"`（绝不靠单一颜色变化区分）。
3. **Tooltip 延迟与 Warmup 契约**：
   - **首次悬停延迟 `450ms`** 淡现（`100ms --ease-out`，距按钮 `6px`，纯实底高对比小卡：亮态墨黑 `#141619` 配白字或纯白 Level 3 发丝边卡统一全站——Silan 统一采用**反色紧凑 Tooltip**：亮态 `#141619` 白字 / 暗态 `#E8EBF0` 墨字，含 `11px` mono 快捷键帽，与交互型 `Popover` 清晰区隔）；
   - **Warmup 连续豁免**：指针从一个已显示 Tooltip 的工具栏 `IconButton` 滑至相邻 `IconButton` 时，**`0ms` 即时切换**新提示；离开整个按钮组 `300ms` 后重置为 `450ms` 延迟；
   - **键盘与退出**：`:focus-visible` 后 `150ms` 内显示提示；按 `Esc` 或点击按钮瞬间 `0ms` 立即消失，绝不遮挡展开后的下拉菜单；
   - **触控设备**：`@media (hover: none)` 下不弹出粘滞 Tooltip，依赖清晰图标语义与相邻标签/上下文菜单。

---

## 3. `SegmentedControl`（分段控制器）

### 3.1 定位与四区对标
用于在 **2–5 个互斥视图、密度、主题或筛选条件** 之间快速切换。融合 **Craft 3.7.4（`2026-12-14` `Inbox / Today / Upcoming / All` 悬浮轻胶囊）**、**Apple HIG Segmented Controls** 与 **Radix Themes**，提供两种清晰语境变体：
- **`variant="recessed"`（紧凑凹槽轨）**：用于表单内部、卡片属性栏与紧凑工具栏，严格遵循 `R8 − 2px = R6` 精密同心；
- **`variant="floating"`（Craft 风格悬浮轻胶囊，独立视图切换已锁定首选 · `#C2 = A`）**：用于主工作面右上或列表顶部视图切换——纯白/暗抬升胶囊外框配 `@2x 0.5px` 发丝边与极淡柔和激活胶囊，彻底消除笨重灰盒感，呈现 Craft 级的轻盈呼吸。

若用于切换互不相干的独立内容面板请用 [`Tabs`](overlays-navigation.md#5-tabs页签导航)；若选项超过 5 个请用 [`Select`](overlays-navigation.md#1-select选择器)。

### 3.2 严格同心几何与 Slots 解剖
```
① recessed (表单/紧凑工具栏): Outer R8 (--radius-md), pad 2px -> Inner Thumb R6 (8 - 2 = 6px ✅)
┌─────────────────────────────────────────────────────────┐
│ ┌───────────────┐                                       │
│ │   全部事项    │     本周安排          已完成          │
│ └───────────────┘                                       │
└─────────────────────────────────────────────────────────┘

② floating (Craft 3.7.4 轻胶囊视图切换): Outer R9999 + 0.5px hairline, pad 3px -> Inner Pill R9999 ✅
╭─────────────────────────────────────────────────────────╮
│   收件箱   ╭──────────╮      即将到来        全部       │
│            │   今天   │                                 │
│            ╰──────────╯                                 │
╰─────────────────────────────────────────────────────────╯
```
- **Compound Parts**：`SegmentedControl.Root`（`variant: "recessed" | "floating"`、`value / defaultValue / onValueChange / size / fullWidth / aria-label`）+ `SegmentedControl.Item`（`value / disabled / children`）。
- **尺寸规格**：
  - `sm`：外轨高 **`28px`**（`recessed` 内距 `2px` / 内项 `24px`；`floating` 内距 `3px` / 内项 `22px`），`12px / 500`，水平内距 `10–11px`，纯图标项宽 `28px`；
  - `md`（默认）：外轨高 **`32px`**（`recessed` 内距 `2px` / 内项 `28px`；`floating` 内距 `3px` / 内项 `26px`），`13px / 500`，水平内距 `12–14px`，纯图标项宽 `32px`；
  - 移动端粗指针：外轨自动增高至 `36–40px` 且通过垂直透明伪元素确保触控热区 `≥ 44px`。
- **表面与层级**：
  - **`recessed` 变体**：外轨用亮态 `--color-bg-app`（`#EFF2F5`）/ 暗态 `--color-bg-subtle`（`#1E2024`）+ 极轻 `--hairline` 轮廓；激活滑块用亮态 `--color-bg-elevated`（`#FFFFFF`）/ 暗态 `#31343A`（`neutral-4`，与 `#1E2024` 保持 `+0.081L` 阶差）+ `--shadow-sm`（暗态含 `0.5px` `--color-border-specular` 顶高光）；
  - **`floating` 变体（Craft 3.7.4 轻盈感）**：外轨用亮态 `--color-bg-elevated`（`#FFFFFF`）/ 暗态 `--color-bg-subtle`（`#1E2024`）+ `--shadow-sm`（极柔微影 + `@2x 0.5px` 发丝边 + 暗态顶高光）；激活胶囊用**极柔和中性面**（亮态 `--color-bg-app` `#EFF2F5` 或 `--color-fill-active` / 暗态 `#31343A` + `0.5px` 顶微高光），不套重黑阴影；
  - 文字：未选中 `--color-text-secondary`（悬停升 `--color-text-primary`，`0ms` 入 / `120ms` 出），选中 `--color-text-primary`（`500`）。

### 3.3 动效、键盘与用法纪律
- **滑块平顺滑移 + 内容 `0ms` 即时切换**：
  - 激活滑块仅动画 `transform: translate3d(x, 0, 0) scaleX(...)`（GPU 合成器属性），时长 `--duration-fast (160ms)`，曲线 `--ease-spring-subtle`（临界阻尼 `0%` 过冲，已锁定决策 `#5 = A`）；
  - 受其控制的**关联视图/数据内容必须 `0ms` 即时刷新**（`motion.md` §2.2 白名单 #3）；
  - **Reduce Motion 降级**：滑块取消位移动画，直接 `0ms` 切换激活态。
- **键盘与 ARIA**：`role="radiogroup"` + `role="radio"`（`aria-checked="true|false"`），单一 Tab 停留点（Roving Tabindex），`ArrowLeft / ArrowRight` 循环切换并立即更新选中值（RTL 自动反转），`Home / End` 跳首尾；`:focus-visible` 焦点环精准套在当前聚焦项上（不遮挡相邻字）。
- **Do / Don't**：全组建议等宽（`grid-auto-columns: 1fr`）保持重心平衡；**严禁**在同一 `SegmentedControl` 内混排「纯图标项 + 纯文字项」；**严禁**在表达选中态的组内塞入一次性命令按钮（如「导出」）。

---

## 4. `Input` & `Textarea`（单行输入与多行文本域）

### 4.1 定位与四区对标
承接所有通用单行检索、表单命名、数值录入与多行笔记/说明输入（对齐 Apple HIG Text Fields、Craft `25` 侧栏搜索框与 `color.md` 双轨聚焦纪律；注：底部双层 AI Prompt Bar 属于阶段 3 `ai` 专属组件，不与通用 `Input` 耦合）。

### 4.2 解剖与 Slots 契约
```
Field.Label（13px / 500，可选「选填」轻注）
┌──────────────────────────────────────────────────────────┐
│ [leading 16px]  输入内容或占位提示…     [trailing 清除/键帽] │
└──────────────────────────────────────────────────────────┘
Field.Helper / Field.Error（12px）            Field.Counter（12/120）
```
- **Compound Parts**：`Field.Root`（透传关联 `id`、`invalid`、`disabled`、`required`）+ `Field.Label` + `Input.Root`（`size`、`variant: "outline" | "subtle"`）+ `Input.Leading` / `Input.Control` / `Input.Trailing` + `Field.Helper` / `Field.Error` + `Field.Counter`。
- **尺寸矩阵**：
  - `sm`（`28px`）：侧栏筛选、表格内联过滤，圆角 `--radius-sm (6px)`，`13px / 18px`，左右内距 `8px`，前缀图标 `14px @ 1.35px`；
  - `md`（默认 **`32px`**，移动端自动 `44px`）：标准表单与弹窗输入，圆角 `--radius-md (8px)`，`14px / 22px`（移动端 `16px` 防缩放），左右内距 `10px`，前缀图标 `16px @ 1.50px`；
  - `lg`（`40px`，移动端 `44px`）：独立搜索条、主表单输入，圆角 `--radius-md (8px)`，`15px / 24px`，左右内距 `12px`，前缀图标 `18px @ 1.55px`；
  - **`Textarea`**：默认 `min-height: 84px`（3 行 `14px/22px` 正文），内距 `8px 10px`（`md`）/ `10px 12px`（`lg`），支持 `autoResize`（上限 `maxRows` 如 8 行后切内部滚动，绝不无限拉破布局）或 `resize: vertical`（禁止水平拖拽破坏栅格）。

### 4.3 双轨聚焦与 8 状态精确视觉

| 状态 | 背景与边框 Token（亮 / 暗） | 阴影与外环 | 视觉意图与对比度验证 |
| :--- | :--- | :--- | :--- |
| **Default（`outline`）** | 背景 `--color-bg-canvas`（亮 `#FFFFFF` / 暗 `#111214` 微沉输入槽或 `#17181B`）；边框 `--color-border-strong`（`rgba(20,22,25,0.16)` / `rgba(242,243,246,0.16)`） | 极轻内接触 `0 1px 2px rgba(20,22,25,0.03)`（暗态零浑浊） | 干净边界，高对比偏好 `@media (prefers-contrast: more)` 自动升至 `neutral-7`（`≥ 3.16:1`） |
| **Default（`subtle`，搜索栏）** | 背景 `--color-bg-subtle`（亮 `#F7F8FA` / 暗 `#1E2024`）；边框 `--color-border-hairline` | 无 | 对齐 Craft `25` 侧栏安静搜索槽，聚焦后自动浮现清晰边界 |
| **Hover** | 边框升至 `neutral-6`（亮 `#B0B5BE` / 暗 `#5A5E68`）或 `neutral-7` | 同常态 | `100ms --ease-out`，明确提示可输入 |
| **Pointer Focus（鼠标聚焦）** | 边框加深至 **`neutral-8`（亮 `#6E737D` `4.76:1`）/ `neutral-7`（暗 `#767B86` `4.18:1`）** | 柔和中性微晕 `0 0 0 3px rgba(20,22,25,0.06)`（暗 `rgba(242,243,246,0.08)`），**严禁套刺眼大蓝框** | 严格遵守 `color.md` §5 & `shape-elevation.md` §4 双轨输入纪律 |
| **Keyboard `:focus-visible`** | 同上边框加深 | **`outline: 2px solid var(--color-accent-solid); outline-offset: 2px;`** | `0ms` 即时跟随，清晰可辨 |
| **Error (`data-invalid`)** | 边框 `--color-danger-solid`（亮 `#C9353B` `5.18:1` / 暗 `#C2383E`）；聚焦微晕 `0 0 0 3px rgba(201,53,59,0.12)` | 错误提示用 `--color-danger-text` + `14px` 细线警示符，零抖动 | 通过 `aria-invalid="true"` + `aria-describedby` 与错误句强绑定 |
| **ReadOnly** | 背景 `--color-bg-subtle`，边框 `--color-border-hairline`，文字保持 `--color-text-primary` | 允许鼠标选中与 `⌘C` 复制 | 明确区别于不可复制的 `disabled` |
| **Disabled** | 背景 `--color-bg-subtle`，边框 `--color-border-hairline`，文字与图标 `--color-text-disabled` | `cursor: not-allowed` | 清晰退后，无虚假可编辑暗示 |

### 4.4 细节规则、字数统计与无障碍
- **占位符绝不替代 `Field.Label`**：输入文字后占位符即消失，凡多字段表单必须保留可见 `Field.Label`（搜索框若省略可见标签，必须设 `aria-label` 与前导搜索图标）。
- **尾随插槽纪律**：清除按钮仅在有内容且非禁用/只读时出现（`IconButton sm` `aria-label="清空输入"`），清空后焦点**立即回归输入框**；搜索快捷键帽（如 `⌘K`）在聚焦或输入文字后平滑淡出让位给清除按钮。
- **字数计数（`Field.Counter`）**：强制 `12px` `--color-text-tertiary` + **`tabular-nums lining-nums`**；接近上限（`≥ 90%`）升为 `--color-warning-text`，超出上限切 `--color-danger-text` 并由 `Field.Error` 给出具体人话说明（如「名称最多 40 个字，请精简后再保存」），不靠 `maxlength` 静默吞字让人疑惑。
- **实时打字 `0ms` 白名单**：文字上屏、拼音选词、光标移动与选区高亮必须 **`0ms` 零延迟**。

---

## 5. `Switch` & `Checkbox`（开关与复选框）

### 5.1 语义分工（对齐 Apple HIG Toggles）
- **`Switch`（开关）**：用于**立即生效的二元功能开关**（无需额外点「保存」），如「开启深色外观」「减弱动态效果」「完成后提醒我」。
- **`Checkbox`（复选框）**：用于**待提交的表单多选、可勾选清单与父子层级选择**（天然支持 `indeterminate` 半选态），如批量勾选需要归档的笔记、勾选筛选分类。

### 5.2 `Switch` 几何、WCAG `≥ 3:1` 对比与动效
```
Off:  ╭──────────╮   On:  ╭──────────╮
      │(●)       │        │       (●)│
      ╰──────────╯        ╰──────────╯
     36 × 20px, thumb 16px, inset 2px (R = 9999px)
```
- **尺寸**：
  - `sm`：轨道 `32×18px`、滑圆 `14×14px`、内边距 `2px`、位移 `14px`；
  - `md`（默认）：轨道 **`36×20px`**、滑圆 **`16×16px`**、内边距 `2px`、位移 `16px`；
  - 移动端粗指针：视觉轨道保持优雅比例，透明伪元素热区扩展至 **`44×44px`**（若伴随整行设置项，整行皆可点击）。
- **颜色与实测 WCAG 2.1 SC 1.4.11（`≥ 3:1` 非文本对比度）**：
  - **关闭态（`unchecked`）**：轨道浅底 `neutral-3`（亮 `#E6E9EE` / 暗 `#26282D`）+ **`1px` 独立控件边 `neutral-7`**（亮 `#8C919B` 对白 **`3.16:1`** ✅ / 暗 `#767B86` 对画布 **`4.18:1`**、对抬升卡 **`3.47:1`** ✅）+ 纯白滑圆（亮 `#FFFFFF` 配微影 / 暗 `#F2F3F6`）；既避免亮态死灰沉重，又 100% 通过 WCAG 3:1 独立边界检测；
  - **开启态（`checked`）**：轨道切唯一品牌色 **霁青蓝 `--color-accent-solid`**（亮 `#1D689E` `5.96:1` / 暗 `#226DA3` `3.20:1` 对画布，在暗抬升卡 `#26282D` 上加 `0.5px` `--color-accent-border` 微衬保持锐利）+ 纯白滑圆 `#FFFFFF`；悬停切 `--color-accent-solid-hover`；
  - **禁用态**：关闭禁用轨道 `--color-bg-subtle` + `--color-border-hairline` + 滑圆 `neutral-6`；开启禁用轨道亮 `#9BBCD4` / 暗 `#1D3B52`，明显降对比且不可交互。
- **动效与 Reduce Motion**：滑圆位移 `transform: translateX(16px)` 时长 **`100ms --ease-standard`**（零过冲），按压时滑圆可微做 `0` 拉伸或保持稳重平移；**Reduce Motion 下滑圆位移降为 `0ms` 即时落位**，轨道色 `0ms` 切换，以左右位置 + 颜色 + `aria-checked` 三重冗余表达状态。
- **键盘与 ARIA**：`role="switch"` + `aria-checked="true|false"`，支持 `Space` / `Enter` 切换，`:focus-visible` 外偏 `2px` 霁青蓝焦点环。

### 5.3 `Checkbox` 几何、三态（含 `indeterminate`）与层级对齐
```
Unchecked: ┌───┐   Checked: ┏━━━┓   Indeterminate: ┏━━━┓
           │   │            ┃ ✓ ┃                  ┃ — ┃
           └───┘            ┗━━━┛                  ┗━━━┛
          16 × 16px, radius 4px (--radius-xs), border ≥ 3:1
```
- **尺寸**：
  - `md`（默认）：视觉框 **`16×16px`**，圆角 `--radius-xs (4px)`，配 `13px / 18px` 或 `14px / 22px` 标签，框与文字间距 `8px`（`--space-2`）；
  - `lg`：视觉框 `18×18px`，圆角 `4px`，配 `15px / 24px` 正文清单；待办清单场景可选 `shape="circle"`（`9999px`）；
  - 移动端透明点击热区自动扩至 `≥ 44×44px`。
- **三态与 WCAG `≥ 3:1` 控件边**：
  - **未选态（`unchecked`）**：透明或 `--color-bg-canvas` 底 + **`1.5px` 独立描边 `neutral-7`**（亮 `#8C919B` **`3.16:1`** ✅ / 暗 `#767B86` **`4.18:1`** 对画布、**`3.47:1`** 对抬升卡 ✅）；悬停描边加深至 `neutral-9`（亮 `#525760` / 暗 `#C5C9D1`）+ 微底 `--color-fill-hover`；
  - **选中态（`checked`）**：实底 `--color-accent-solid`（纯中性清单可选 `tone="neutral"` 用 `--color-control-primary-bg`），内绘高对比白勾 `✓`（`stroke-width: 2px`, `round` 端帽）；
  - **半选态（`indeterminate`）**：与选中态同色实底，内绘居中水平短横 `—`（宽 `8px`、粗 `2px`、`round` 端帽），ARIA 严格绑定 `aria-checked="mixed"`（原生 `<input type="checkbox">` 同步设置 `el.indeterminate = true`）；
  - **错误态（`data-invalid`）**：描边切 `--color-danger-solid`（亮 `#C9353B` / 暗 `#C2383E`），下方或组底由 `Field.Error` 给出具体说明。
- **多行文本基线对齐与父子缩进（对齐 Apple HIG `17-hig-toggles-checkbox-alignment`）**：
  - 当标签文字超过一行时，复选框绝不垂直居中浮在两行缝隙里——必须与**首行文字视觉中轴对齐**（如 `14px / 22px` 首行高 `22px` 配 `16px` 框时设 `margin-top: 3px`）；
  - 父子层级选择组（`CheckboxGroup`）：子项统一左缩进 **`24px`**（`16px` 框 + `8px` 间距，与父项文字左缘精确共轴），部分子项勾选时父项自动切 `indeterminate`，点击父项全选，再点全取消。
- **键盘与动效**：仅 `Space` 切换（遵循 W3C APG，避免表单中按 `Enter` 意外同时勾选项与提交表单）；勾号呈现 `100ms --ease-out`（Reduce Motion 下 `0ms` 即时切换）。
