# Silan 组件规范 · 总纲与工程契约（Core Components）

[设计系统](../DESIGN_SYSTEM.md) · [操作与输入](actions-inputs.md) · [浮层、导航与列表](overlays-navigation.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md)

> **核心结论（置顶 · 2026-12-25 Lev 已锁定阶段 2 第一批核心基础组件 `#C1–#C4 = A / A / A / A`）**
> 1. **100% 严格继承 7 项已锁定设计基础，绝不另起炉灶**：全套基础组件直接消费阶段 `1a + 1b` 已锁定 Token（纯白画布 `#FFFFFF` / 暗 `#17181B`、冷润矿物灰、常规主钮墨黑/珠白、单焦点霁青蓝 `#1D689E` / `#226DA3`、`400/500/600` 字重与 `13px` UI 壳、`4px` 主格 + `2/6/10px` 微步、严格同心圆角与 4 级纯实底层次、`16px @ 1.50px` 光学线宽图标、极净平滑动效与 `0ms` 白名单、沉静直达日常中文文案）。
> 2. **严守七层架构 `components` 边界**：本批 12 组组件全部属于领域中立的通用基础层——**纯 Props + Slots 组合、仅含局部瞬态交互状态，严禁引入应用 Store、daemon HTTP/WS/SSE I/O、授权资格裁决或硬编码行业流程**。
> 3. **三档统一桌面高度 + 移动端自动 `≥ 44×44px` 触控热区**：全套交互控件统一收敛至 **`sm 28px / md 32px（默认）/ lg 40px`**，确保按钮、输入框、选择器与分段控件并排时像素精确齐平；在 `@media (pointer: coarse)` 下自动扩张可视高度或透明命中热区至 `≥ 44×44px`。
> 4. **八态统一矩阵 + W3C APG 无障碍铁律**：每个组件均完整定义 `Default / Hover / Active / Focus-visible / Selected / Disabled / Loading / Error` 8 态、双轨聚焦（指针微影零蓝框 vs 键盘 `2px` 霁青蓝外偏环）、WCAG 2.1 `≥ 3:1` 独立控件边、焦点陷阱与归还，以及「不可逆危险动作默认焦点绝不落红钮、禁默认回车」红线。
> 5. **当前工程与门禁诚实边界**：仓库仍处于代码门禁 v1（Logo-only，`docs/design/ui-manifest.json` 保持 `components: []`，零新增依赖）。本批产出仅包含 3 份规范文档与纯基础组件离线交互样张 [`components-core.html`](../prototypes/components-core.html)（**严禁**在阶段 2 提前拼装三栏或整页聊天工作台原型）；在向 `packages/ui` 写入首个组件源码前，必须先完成开源无头原语 Build vs. Adopt 选型、门禁 v1 → v2 升级并经 Lev 批准。

---

## 1. 覆盖范围与参考拆解基线

### 1.1 第一批核心基础组件清单（12 组）

全部 12 组组件严格按「领域中立、面向所有个人用户」原则拆分至两份详规文档：

| 分册文档 | 组件组 | 角色定位与典型承接（严禁绑定单一行业） | 规范锚点 |
| :--- | :--- | :--- | :--- |
| **[操作与输入](actions-inputs.md)** | `Button` | 常规主钮（中性墨黑/珠白）、单焦点主确认（霁青蓝）、次要微抬、幽灵内联、危险确认 | [Button](actions-inputs.md#1-button按钮) |
| **[操作与输入](actions-inputs.md)** | `IconButton` | `28 / 32 / 36px` 纯图标触发器，强制 `aria-label` 与 Warmup Tooltip 延迟契约 | [IconButton](actions-inputs.md#2-iconbutton纯图标按钮) |
| **[操作与输入](actions-inputs.md)** | `SegmentedControl` | 互斥视图/模式快速切换（严格同心 `R8 − 2 = R6`、`0ms` 内容切换） | [SegmentedControl](actions-inputs.md#3-segmentedcontrol分段控制器) |
| **[操作与输入](actions-inputs.md)** | `Input` & `Textarea` | 单行/多行文本输入，双轨聚焦、前/后缀插槽、字数统计与人类可读错误说明 | [Input & Textarea](actions-inputs.md#4-input--textarea单行输入与多行文本域) |
| **[操作与输入](actions-inputs.md)** | `Switch` & `Checkbox` | 即时二元开关 vs 表单多选/清单与 `indeterminate` 半选，WCAG `≥ 3:1` 控件边 | [Switch & Checkbox](actions-inputs.md#5-switch--checkbox开关与复选框) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Select` | 互斥选项下拉选择器（严格同心 `R12 − 6 = R6`、分组、细勾、Typeahead） | [Select](overlays-navigation.md#1-select选择器) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Menu` & `ContextMenu` | 下拉命令菜单与右键上下文菜单（分区细线、右对齐 `11px` mono 快捷键、危险项末位隔离、单层子菜单避让） | [Menu & ContextMenu](overlays-navigation.md#2-menu--contextmenu下拉菜单与右键上下文菜单) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Popover` | Level 3 纯实底锚定弹出卡（`0.5px` 发丝边 + 暗态顶高光、零假毛玻璃、`180ms` 微幅展开） | [Popover](overlays-navigation.md#3-popover弹出卡片) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Dialog` & `AlertDialog` | 模态表单框与不可逆警示确认框（暗幕 `z:59` / 卡 `z:60`、焦点陷阱、危险默认焦点禁落红钮） | [Dialog & AlertDialog](overlays-navigation.md#4-dialog--alertdialog模态对话框与警示确认框) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Tabs` | 双官方变体：Craft 纯文字无底页签 + 下划线/轻胶囊页签（`0ms` 内容切换、平滑指示线） | [Tabs](overlays-navigation.md#5-tabs页签导航) |
| **[浮层、导航与列表](overlays-navigation.md)** | `Badge` & `StatusDot` | 克制状态点与无框柔底/细边微标（严禁四重红绿灯，完整承接四级决策时效角标） | [Badge & StatusDot](overlays-navigation.md#6-badge--statusdot微标与状态点) |
| **[浮层、导航与列表](overlays-navigation.md)** | `ListRow` | Apple / Dia 精密 `13px/18px` 导航与列表行（双行截断、`tabular-nums` 元数据、悬停零挤动、中性激活胶囊） | [ListRow](overlays-navigation.md#7-listrow列表与导航行) |

### 1.2 参考拆解与局部 1:1 复刻校准基线

本批规范基于既有 `/tmp/silan-refs/`（30 张四区实拍）、`/tmp/silan-refs-1b/`、`/tmp/silan-refs-1b-mc/` 以及阶段 2 增补的 `/tmp/silan-refs-s2/`（**2026-07 至 2026-12 最新 Craft 3.5–3.7.4 实机控件**、**Linear 2026-12 UI Refresh**、**Raycast v2.16–2.18（2026-11/12）**、**Anthropic Claude Cowork（2026-09~12）**、**Notion 3.8（2026-12）**、**Vercel Geist（2026）**、Apple HIG 9 类控件官方规范及 Radix / Base UI 展开态），按「先局部 1:1 像素复刻校准，再产出纯组件交互样张」流程推进：

1. **按钮、分段控件与同心浮层菜单校准**（对标 Codex `22` / `23` + Vercel Geist + Radix）：验证 `@2x 0.5px` 发丝边、同心圆角（`8 − 2 = 6` 与 `12 − 6 = 6`）、前置图标 `11px / 14px` 光学补偿与胶囊内嵌键帽几何。
2. **Level 3 纯实底弹出卡与暗态顶高光校准**（对标 Manus `30` + Linear 2026-12 + Raycast v2.18 + Radix Dark）：验证零 `backdrop-filter: blur()` 下的亮/暗面差（`#17181B → #26282D`）、顶部真 `0.5px` `--color-border-specular` 微高光与 `AlertDialog` 纯字警示眉标及安全焦点初始态。
3. **Craft 纯文字页签与 Apple/Dia 精密 `ListRow` 校准**（对标 Craft 3.7.4/3.6.5 + Apple Files `06` + Linear 2026-12 + Raycast v2.18）：验证纯文字页签字重切换零横跳、双行截断、`tabular-nums` 右对齐、暗态激活行 `0.5px` 顶高光与悬停动作原位叠换零挤动。
4. **Craft 轻盈手工艺质感与行内幽灵触发器专项校准**（对标 Craft 3.7.4 Rich Tasks & Quick Entry + Linear `Orbit ⌄` + Claude Cowork 2026）：验证 **悬浮轻胶囊 `SegmentedControl`（`floating`）**、**`inline-ghost` 纯字触发器（`纯字 + 14px ⌄`）**、彻底去红绿灯胶囊的**纯文字语义微标**以及松弛呼吸的留白比例。

### 1.3 Craft 轻盈工作室质感法则（杜绝「后台组件库味」）

为使 Silan 基础组件兼具 Codex / Linear / Raycast 的精密秩序与 **Craft 3.7.4 级的松弛优雅与手工艺呼吸感**（同时 100% 严守 Silan 冷润矿物中性 + 霁青蓝体系，**绝不引入暖米壁纸或普通毛玻璃**），全套组件贯彻以下 5 条可量化质感纪律：

1. **边线退后、行内幽灵触发优先**：非表单录入场景的轻选择（如筛选维度、空间归属、权限期限微调）默认采用 **`inline-ghost`（纯字 + `14px ⌄`）**，常态零边框零底色，悬停才浮现极淡 `--color-fill-hover`，保持画面通透不切碎。
2. **悬浮轻胶囊取代笨重凹槽**：除紧凑工具栏的 `recessed` 分段外，视图切换优先提供 Craft 风格 **`floating` 悬浮轻胶囊**（纯白/暗抬升胶囊 + `@2x 0.5px` 发丝环 + 柔和中性激活胶囊），大幅减轻视觉体量。
3. **充裕的光学呼吸留白**：浮层卡片（`Popover` / `Dialog`）内距 `16–20px` 起步、内容块留白 `10–12px`、双行 `ListRow` `50–52px` 配合文字左缘对齐的内缩发丝线，避免控件内容紧贴容器边缘。
4. **极致克制的纯文字语义微标（彻底去红绿灯）**：状态、时效与风险提示（尤其是确认卡顶行与 `AlertDialog` 眉标）**优先使用 `12–13px / 500` 纯文字 + `14px` 细线图标或 `6px` 圆点（零底色、零边框）**；无框 `soft` 柔底微标仅克制用于独立列表标签与轻元数据，严禁满屏彩色药丸与彩底横条。
5. **静默微面差与柔和触感**：暗态浮层与激活行以 `0.5px` `--color-border-specular` 顶微高光建立轻盈硬件感（对标 Craft 3.6.5 Dark + Raycast v2.18）；高频次要动作藏于悬停原位叠换或轻浮动微操作栏，常态工作面安静如纸。

---

## 2. 组件层通用解剖与工程契约（Slots-First Composition）

遵循 [DESIGN_SYSTEM.md §4](../DESIGN_SYSTEM.md#4-先例依据与-build-vs-adopt第一批) 与 [AGENTS.md](../../../AGENTS.md)「Global Elegance / Deep Modules」原则，所有 `components` 层组件共享以下 5 条架构契约：

### 2.1 复合插槽组合（杜绝 20-prop 透传壳）

- **单部件精简组件**（`Button`、`IconButton`、`Switch`、`Checkbox`、`Badge`、`StatusDot`）：使用清晰扁平的少量 Props（`variant`、`size`、`shape`、`disabled`、`loading`），并暴露具名插槽（如 `leading` / `trailing` / `shortcut` / `children`），绝不为图标颜色、图标尺寸、右侧角标文本各拆 10 个透传字段。
- **多区域结构与浮层组件**（`Field`、`SegmentedControl`、`Select`、`Menu`、`ContextMenu`、`Popover`、`Dialog`、`AlertDialog`、`Tabs`、`ListRow`）：统一采用 **Compound Parts + Slots** 模式（吸收 Radix Primitives / Base UI / Fluent UI 架构思想），例如：
  ```tsx
  /* 规范契约示例（文档层概念接口，当前 v1 无运行时代码） */
  <Menu.Root>
    <Menu.Trigger asChild>
      <IconButton aria-label="更多操作" variant="ghost"><Icon name="more-horizontal" /></IconButton>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content align="end" sideOffset={6}>
        <Menu.Item leading={<Icon name="copy" />} shortcut="⌘D">创建副本</Menu.Item>
        <Menu.Separator />
        <Menu.Item tone="danger" leading={<Icon name="trash-2" />}>移除此条目</Menu.Item>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
  ```
- **薄端口可替换性**：所有聚焦管理、键盘 Roving Tabindex、浮层碰撞翻转、焦点陷阱与 ARIA 联动，在未来工程化阶段均封装在 `packages/ui/src/primitives` 薄端口之后；`components` 层只绑定 `foundation` 语义 Token 与标准 `data-*` 状态钩子，替换底层无头原语库时上层 `ai` / `patterns` / `application` 零改动。

### 2.2 统一状态钩子与受控/非受控契约

| 契约维度 | 统一标准 | 工程意图 |
| :--- | :--- | :--- |
| **受控 / 非受控双轨** | 选值类统一 `value / defaultValue / onValueChange`；开关类统一 `checked / defaultChecked / onCheckedChange`；浮层类统一 `open / defaultOpen / onOpenChange` | 消除 `isOpen` / `visible` / `onChange(e)` 混搭漂移 |
| **CSS 状态数据属性** | `data-state="open\|closed\|active\|inactive\|checked\|unchecked\|indeterminate"`、`data-disabled`、`data-loading`、`data-invalid`、`data-highlighted`、`data-side="top\|right\|bottom\|left"`、`data-align="start\|center\|end"` | 样式规则纯声明式响应，不依赖特定第三方库内部类名 |
| **原生属性透传与 Ref** | 全部组件支持 `ref` 转发、`className` 追加（严禁内部覆盖关键无障碍属性）与原生 `aria-*` / `data-*` 透传 | 便于 `application` 层挂接表单校验、焦点定位与端到端测试 |
| **零业务逻辑与零副作用** | 绝不内置网络请求、路由跳转、全局 Toast 派发或授权资格推导；所有外部动作通过显式事件回调交由上层编排 | 严守 Ring-2 纯 UI 与 `BOUNDARY-UI` 架构红线 |

---

## 3. 统一控件尺寸阶梯与跨端触控热区

### 3.1 三档桌面基准尺寸矩阵（`sm / md / lg`）

为保证任意工具栏、表单行与筛选条中 `Button`、`IconButton`、`Input`、`Select`、`SegmentedControl` 同行精确齐平，锁定统一 3 档基准高度（均严格落在 `spacing-layout.md` 的 `4px` 网格上）：

| 档位 | 桌面基准高度 | 适用控件 | 圆角 Token | 字阶 Token | 图标尺寸与实绘线宽（`iconography.md`） | 典型落位场景 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`sm`** | **`28px`** | `Button`、`IconButton`、`Input`、`Select`、`SegmentedControl` | `--radius-sm` (`6px`) 或 `9999px` | `--type-caption` (`12px/17px`) 或 `--type-ui` (`13px/18px`) | `--icon-xs` (`14px @ 1.35px`) / `--icon-sm` (`16px @ 1.50px`) | 紧凑工具栏、列表行内联操作、卡片底行微操作、侧栏筛选 |
| **`md`（默认）** | **`32px`** *（已锁定 `#C1 = A`）* | 全套控件默认主力档位；单行 `ListRow` 亦为 `32px` | `--radius-md` (`8px`) 或 `9999px`（`ListRow` / 菜单项用 `--radius-sm 6px`） | `--type-ui` (`13px/18px`)；输入框用 `--type-body-sm` (`14px/22px`) | `--icon-sm` (`16px @ 1.50px`) | 常规操作按钮、表单输入与选择、侧栏导航、审批/弹窗操作栏 |
| **`lg`** | **`40px`** | `Button`、`Input`、`Select`（`IconButton lg` 取 `36px`） | `--radius-md` (`8px`) 或 `9999px` | `--type-body-sm` (`14px/22px`) / `--type-body` (`15px/24px`) | `--icon-md` (`18px @ 1.55px`) / `--icon-lg` (`20px @ 1.65px`) | 宽幅表单主力输入、独立弹窗/引导页主操作、移动触控基准 |

### 3.2 移动端与粗指针自动 `≥ 44×44px` 触控热区契约

遵循 Apple HIG 与 WCAG 2.2 Target Size（`spacing-layout.md` §3 `--hit-target-min`），在 `@media (pointer: coarse)` 与 `< 600px` 移动端下双轨兜底：

1. **体量型控件直接抬升可视高度**：`Button`（主/次操作）、`Input`、`Select.Trigger`、`ListRow`（单行/双行）在粗指针下最小高度自动升至 **`44px`**；同时 `Input` / `Textarea` 字号不低于 `15px`（移动端建议 `16px`），彻底消除 iOS Safari 聚焦自动缩放画面。
2. **紧凑型小控件透明扩展命中区**：`IconButton`（`28/32/36px`）、`Checkbox`（`16×16px`）、`Switch`（`36×20px`）、紧凑 `Tabs` 保持克制视觉体量，通过 `position: relative` + `::after` 透明伪元素扩展命中面积至 **`≥ 44×44px`**，并要求相邻独立可点击目标的中心距 `≥ 44px`（杜绝互相重叠抢点）。

---

## 4. 统一 8 状态视觉与行为矩阵

全套基础组件必须按同一逻辑表达以下 8 种状态，严禁不同组件各自发明一套反馈语言：

| # | 状态名 | 触发条件与数据属性 | 亮/暗视觉策略（100% 消费 `color.md` & `shape-elevation.md`） | 动效与 Reduce Motion（`motion.md`） |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Default** | 常态静止 | 严格按角色分面：常规主钮 `--color-control-primary-bg`、单焦点确认 `--color-accent-solid`、次要/浮层 `--color-bg-elevated` + `--shadow-sm/lg`（暗态必带 `0.5px` `--color-border-specular`）、幽灵/列表透明无框 | 静止，`0` 次后台 `rAF` 唤醒 |
| **2** | **Hover** | 指针悬停（仅 `@media (hover: hover)` 生效，防移动端点击粘滞） | 列表/菜单/幽灵项切 `--color-fill-hover` + 文字图标升 `--color-text-primary`；主钮切 `--color-control-primary-hover`；霁青蓝切 `--color-accent-solid-hover`；次要钮边框微深 | 列表/菜单/幽灵项入场 **`0ms`**、离场 `120ms`；按钮背景 `100ms --ease-out` |
| **3** | **Active (Pressed)** | 鼠标按下或键盘 `Space`/`Enter` 激活瞬间 | 幽灵/列表切 `--color-fill-active`；霁青蓝切 `--color-accent-solid-active`；按钮轻压 `transform: scale(0.98)`（严禁悬停放大 `scale(1.04)`） | `80ms --ease-out`；**Reduce Motion 下取消 `scale` 缩放**，仅保留 `0ms` 色阶变化 |
| **4** | **Focus-visible** | 键盘 `Tab` / 方向键落入（`:focus-visible`） | **双轨纪律**：鼠标点击输入区仅加深边框与柔和中性微影（零大蓝框）；键盘聚焦全站统一 **`outline: 2px solid var(--color-accent-solid); outline-offset: 2px;`**（*注：暗态 `#26282D` 浮层卡上 `--color-accent-solid` 对比度为 `2.66:1`，可辅以 `1px` `--color-accent-border` 微衬确保暗浮层焦点清晰*） | **`0ms` 即时跟随**（强制 `0ms` 白名单 #4） |
| **5** | **Selected / Checked** | `data-state="checked\|active"` / `aria-selected="true"` / `aria-pressed="true"` | 列表/导航/菜单选中用**极淡冷中性胶囊 `--color-fill-active`**（禁饱和蓝条刷满整行）；开关与复选框激活态用 `--color-accent-solid` + 清晰白勾/滑圆位移；页签用纯墨黑 `600` 或 `2px` 指示线 | 关联内容切换 **`0ms`**；控件内部微态（滑块/开关/指示线）`100–160ms --ease-standard`（Reduce Motion 下 `0ms`） |
| **6** | **Disabled** | `disabled` 或 `aria-disabled="true"` | 明确降对比至 `--color-text-disabled`（背景降为 `--color-bg-subtle` 或中性弱化态），**严禁无脑整块 `opacity: 0.3` 导致暗态发灰粘连**；指针 `cursor: not-allowed`，无悬停与按压反应。若需告知「为何不可用」，使用 `aria-disabled="true"` 保持键盘可达并配 Tooltip 说明 | `0ms`，静止 |
| **7** | **Loading** | `data-loading` + `aria-busy="true"` | **零宽跳动 + `0ms` 防双击锁死**：点击瞬间 `0ms` 阻断重复触发且**保持当前 DOM 焦点不丢焦**；原内容设 `visibility: hidden` 锁住按钮精确宽度，居中叠放静谧 **`6px` 呼吸微点**（或可选 `loadingLabel` + `min-width` 锁宽），**严禁使用花哨大号旋转圈** | 呼吸点 `2200ms` 纯透明循环（`0.35 ↔ 1.0`）；**Reduce Motion 下冻结为静止实心点** + 清晰状态文本 |
| **8** | **Error (Invalid)** | `data-invalid` + `aria-invalid="true"` | 表单边界切换 `--color-danger-solid`（聚焦保持清晰红边），下方通过 `aria-describedby` 关联 `--color-danger-text` + `14px` 细线警示符 + 具体修正指引；**严禁整框左右抖动动画** | 状态提示 `100ms` 温和呈现（Reduce Motion `0ms`） |

---

## 5. 键盘导航、焦点管理与 ARIA 通用铁律

所有交互行为严格对齐 **W3C ARIA Authoring Practices Guide (APG)** 与 Apple HIG Accessibility：

1. **复合组件 Roving Tabindex**：`SegmentedControl`、`Tabs`、`Menu`、`Select` 作为单一 Tab 停留点（当前项 `tabindex="0"`，其余 `tabindex="-1"`）；`Tab / Shift+Tab` 进出整组，`Arrow` 键组内游走，`Home / End` 跳转首尾。
2. **浮层栈与焦点闭环**：
   - `Menu` / `Select` / `Popover` / `Dialog` / `AlertDialog` 全部支持 **`Esc` 逐层关闭**（打开子菜单时第一次 `Esc` 只关子菜单，第二次关主菜单）；
   - 所有浮层关闭后必须**100% 归还焦点至触发元素**（若触发元素已被移除，则显式归还至最近合理祖先容器，杜绝焦点掉回 `<body>`）；
   - 同屏严禁级联堆叠两个独立 `Popover`（打开新 `Popover` 自动关闭旧 `Popover`）。
3. **模态框焦点陷阱与危险防误触**：
   - `Dialog` / `AlertDialog` 打开时锁定背景 `inert` 与滚动，焦点严格在框内循环（Focus Trap）；
   - **危险不可逆 `AlertDialog` 打开时，初始焦点绝不落红色危险按钮，且禁止默认回车（`Enter`）直接执行危险操作**；初始焦点默认落在「取消」或安全替代项（如「改为归档」）。
4. **多通道冗余与读屏纯净**：
   - 颜色绝不是表达状态的唯一通道，必须同时具备清晰标签、图标字形或位置结构；
   - 与文字并排的装饰性图标必标 `aria-hidden="true"`；纯图标按钮必有可读 `aria-label`；
   - 错误说明关联 `aria-describedby`，动态提交/加载状态按需通过 `aria-live="polite"` 轻声播报。

---

## 6. AI 消费约定与阶段 2 工程边界

遵循 [DESIGN_SYSTEM.md §5](../DESIGN_SYSTEM.md#5-ai-必查步骤登记扩展流程与禁止项)：

1. **当前 v1 阶段（文档与离线样张期）**：`docs/design/ui-manifest.json` 保持 `components: []`；**严禁**任何代理提前向 `packages/ui`、`apps/web` 或 `apps/ui-docs` 写入源码、样式或依赖。
2. **离线纯组件交互样张验证**：本批 12 组组件的全部可交互状态、亮/暗主题、Reduce Motion 切换与 `1280 / 728 / 390` 响应验证，统一落在 [`docs/design/prototypes/components-core.html`](../prototypes/components-core.html)。该样张**只做纯组件状态矩阵实验室，严禁拼装三栏工作台或业务页面**。
3. **未来进入 v2 组件代码实现前**：
   - 先完成无头原语库 Build vs. Adopt 选型（对比 Radix Primitives / Base UI / React Aria 许可与维护状态）并由 Lev 批准；
   - 将 `tests/design-system.test.ts` 从 Logo-only v1 升级为校验真实公开导出、确定性示例与七层单向依赖的 v2 门禁；
   - 每落地一个组件即按本规范的 Props / Slots / `data-*` / ARIA / 单测矩阵验收后，再登记入 `docs/design/ui-manifest.json`。

---

## 7. 已锁定决策记录（2026-12-25 Lev 已锁定 `#C1–#C4 = A / A / A / A`）

以下 **4 项组件级关键决策** 已由 Lev 正式定稿锁定（`A / A / A / A`），对应备选方案已退役、不采用；离线交互样张 [`components-core.html`](../prototypes/components-core.html) 保留默认锁定值与对照切换供留档复核：

| 编号 | 组件级决策项 | 锁定结论（2026-12-25 Lev 已锁定） | 退役 / 不采用备选 | 影响范围 |
| :--- | :--- | :--- | :--- | :--- |
| **#C1** | **标准中号（`md`）控件高度基准** | **选项 A · `32px` 精密网格基准（已锁定）**：`sm 28 / md 32 / lg 40px`，严格落于 `4px` 网格，与 `spacing-layout.md` 锁定的 `32px` 导航行高、发送圆钮与桌面 `--hit-target-min` 100% 齐平 | ~~选项 B · `34px` 中文微舒展基准（`sm 28 / md 34 / lg 40px`）~~（已退役，不采用） | `Button`、`Input`、`Select`、`SegmentedControl` 同行高度基线 |
| **#C2** | **`Button` 与 `SegmentedControl` 默认轮廓气质** | **选项 A · 精密方圆（`6–8px`）+ 语境轻胶囊混搭（已锁定）**：表单/工具栏按钮保持利落 `6–8px` 圆角（审批卡与独立发送钮按需 `shape="pill"`）；独立视图切换 `SegmentedControl` 采用 Craft 3.7.4 风格 **`floating` 悬浮轻胶囊**，紧致表单内采用 `recessed`（`R8 − 2 = R6`） | ~~选项 B · 全站主/次按钮与分段控件统一全胶囊（`9999px`）~~（已退役，不采用） | 按钮家族与分段控件整体视觉气质 |
| **#C3** | **`Popover` / `Menu` / `Select` 是否带小三角箭头** | **选项 A · 全面无箭头纯净卡片（已锁定）**：所有浮层距触发器固定 `6px`，以干净 `0.5px` 发丝边 + Level 3 阴影 + 锚点方向展开表达归属（对齐 Codex `23`、Manus `30`、Linear `08`） | ~~选项 B · 仅信息说明型 `Popover` 可选保留 `8px` 发丝边小箭头~~（已退役，不采用） | `Popover`、`Menu`、`Select` 默认视觉与定位几何 |
| **#C4** | **移动端（`< 600px`）浮层组件降级策略** | **选项 A · `Select` / `Menu` / `Popover` 在移动端自动降级为底抽屉（Bottom Sheet，已锁定）**：单手拇指热区更舒适、彻底杜绝窄屏左右裁切，严格对齐 Apple HIG 与 `spacing-layout.md` §4 | ~~选项 B · 短选项浮层（`≤ 5` 项）维持锚定弹出，仅长列表与表单 `Popover` 转底抽屉~~（已退役，不采用） | `< 600px` 移动端浮层交互手感 |
