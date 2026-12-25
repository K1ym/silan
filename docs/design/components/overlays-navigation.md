# Silan 组件规范 · 浮层、导航与列表（Overlays, Navigation & Lists）

[组件总纲](README.md) · [操作与输入](actions-inputs.md) · [设计系统](../DESIGN_SYSTEM.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md)

> **本册范围（7 组核心基础组件）**：`Select` · `Menu` & `ContextMenu` · `Popover` · `Dialog` & `AlertDialog` · `Tabs` · `Badge` & `StatusDot` · `ListRow`。  
> 全部浮层严格遵守 **Level 3 纯实底 + `@2x 0.5px` 发丝边 + 暗态 `0.5px` 顶高光 + 全面禁用 `backdrop-filter: blur()` 假玻璃** 与 [组件总纲](README.md) 焦点/无障碍铁律。

---

## 1. `Select`（选择器）

### 1.1 定位与四区对标
用于从**有限、已知的互斥选项集合（通常 3–15 项）**中单选一项，并在触发器上持续回显当前已选值（对齐 Apple HIG Pop-up Buttons、Codex `23` Model Picker、**Craft 3.7.4 Quick Entry `Today ⌄` / `Inbox ⌄`**、**Linear 2026-12 `Orbit ⌄`**、**Claude Cowork 2026 `Pricing Comparison ⌄`** 与 Manus `30` Provider Picker）。若选项需要执行命令而非选值，请用 [`Menu`](#2-menu--contextmenu下拉菜单与右键上下文菜单)；若仅 2–5 项需频繁一键直切，优先用 [`SegmentedControl`](actions-inputs.md#3-segmentedcontrol分段控制器)。

### 1.2 解剖、双触发器变体与严格同心圆角
```
① field 表单触发器 (h: 32px, radius: 8px)      ② inline-ghost 行内极轻幽灵触发器 (零框零底)
┌──────────────────────────────────┐            [日历 14px] 7 天内有效 · 至 1 月 1 日 ⌄
│  每周提醒 · 周一上午         ⇅   │             ↑ 常态纯字无边，悬停轻现 --color-fill-hover
└──────────────────────────────────┘
        ↕ 6px (--space-1-5)
Content (Level 3, radius: 12px, padding: 6px)
╭──────────────────────────────────╮
│  常用频率              (11px/500) │
│  ┌────────────────────────────┐  │ ← Item radius: 6px (12 - 6 = 6px ✅)
│  │ 每周提醒 · 周一上午      ✓ │  │   active fill: --color-fill-active
│  └────────────────────────────┘  │
│    每月 1 日提醒                  │
│  ──────────────────────────────  │ ← hairline separator
│    暂不开启提醒        (disabled) │
╰──────────────────────────────────╯
```
- **Compound Parts**：`Select.Root` + `Select.Trigger`（`triggerVariant: "field" | "inline-ghost"`、`tone?: "neutral" | "accent" | "warning"`，含可选前置 `14–15px` 细线图标、`Select.Value` + 尾随 `14px` 指示符）+ `Select.Portal` + `Select.Content` + `Select.Group` / `Select.GroupLabel` + `Select.Item`（含副说明 Slot 与右置 `14px` 细勾 `✓`）+ `Select.Separator`。
- **双触发器变体精确规范**：
  1. **`triggerVariant="field"`（默认 · 表单与独立设置）**：与 `Input` / `Button` 100% 同步 **`sm 28px / md 32px / lg 40px`**（移动 `44px`），带 `--color-border-strong` 边界与尾随 `14px` `chevrons-up-down`，遵守双轨聚焦纪律；
  2. **`triggerVariant="inline-ghost"`（高频 · 行内极轻幽灵触发器，对标 Craft 3.7.4 / Linear 2026 / Claude Cowork & `voice-copy.md` §4）**：
     - **常态零背景、零边框、零阴影**：仅呈现 `[可选 14–15px 细线图标] + [13px / 500 简洁文案] + [14px 轻柔向下箭头 ⌄]`（图标距文字 `6px`，文字距 `⌄` `4px`）；
     - **悬停与展开态**：高 `26–28px`（可设负水平外边距 `-6px` 与 `padding: 0 6px` 保持首字与其他行左缘严格共轴！），圆角 `--radius-sm (6px)`，悬停 `0ms` 浮现极轻 `--color-fill-hover`，展开态（`data-state="open"`）切 `--color-fill-active` 且 `⌄` 平滑旋转 `180°`（`160ms --ease-standard`，Reduce Motion 下 `0ms` 切换）；
     - **纯字语义着色支持**：可按语境继承 `tone="neutral"`（`--color-text-secondary`）、`tone="accent"`（`--color-accent-text`，如有限期 `7 天内有效 · 至 1 月 1 日 ⌄`）或 `tone="warning"`（`--color-warning-text`，如 `持续有效 · 直到你撤销 ⌄`），直接承接阶段 3 审批卡顶行原位改选期限与 Craft/Codex 行内轻选择（展开同一严格同心 `R12 − 6 = R6` 纯实底浮层，零假毛玻璃）。
- **浮层面板几何**：
  - 材质：**Level 3 纯实底 `--color-bg-elevated`**（亮 `#FFFFFF` / 暗 `#26282D`）+ `--shadow-lg`（含 `@2x 0.5px` 发丝边 + 暗态 `0.5px` `--color-border-specular` 顶高光，**零毛玻璃**）；`z-index: var(--z-popover)` (`50`)；
  - **严格同心圆角**：外容器 **`--radius-lg (12px)`**、四边均匀内距 **`--pad-menu (6px)`** → 内部选项行 **`--radius-sm (6px)`**（`12 − 6 = 6px` 精确同心）；
  - 宽度与防溢出：最小宽 `max(triggerWidth, 180px)`、最大宽 `320px`，高度超过视口可用空间（距视口四边恒留 `≥ 12px` 安全距）时自动上下翻转并在列表内平滑滚动（绝不使用 `vh/dvh`）。
- **内部条目规范**：
  - `GroupLabel`：`11px / 500` `--color-text-tertiary`，高 `24px`，水平内距 `8px`；
  - `Item`：单行高 `30–32px`（移动 `44px`），水平内距 `8px`，主标 `13px / 18px` `--color-text-primary`，可选次级说明 `12px / 17px` `--color-text-tertiary`（如 Codex `23` 两行选项）；
  - 选中标识：右侧固定 `20px` 槽位放 `14px @ 1.35px` 细勾 `✓`（`--color-text-primary` 或单焦点 `--color-accent-text`），当前选中行在列表内保留轻量 `--color-fill-active` 中性高亮，指针悬停/键盘高亮行即时切 `--color-fill-hover`（`0ms` 入 / `120ms` 出）。

### 1.3 键盘导航、Typeahead 与动效
- **键盘（W3C APG Listbox）**：触发器上按 `Enter / Space / ArrowDown / ArrowUp` 展开并将高亮落在当前已选项；列表内 `ArrowUp / ArrowDown` 跳过禁用项移动、`Home / End` 跳首尾、**连续键入首字母/中文拼音首字触发 Typeahead 跳转（`500ms` 缓冲窗口后清空）**、`Enter / Space` 选定关闭并归还焦点、`Esc` 或点击外部取消并归还焦点；触发器关闭态下直接键入字符亦可快速预览切换。
- **动效**：展开 **`180ms --ease-out`**（`opacity: 0→1` + `transform: translateY(4px) scale(0.97) → none`，`transform-origin` 锚向触发器），收起 **`120ms --ease-in`**；Reduce Motion 降级为 `80ms` 纯 `opacity`（零位移缩放）。
- **移动端适配**：`< 600px` 自动降级为底抽屉列表（已锁定 `#C4 = A`，短浮层锚定备选已退役），单行 `44px` 易点选。

---

## 2. `Menu` & `ContextMenu`（下拉菜单与右键上下文菜单）

### 2.1 定位与四区对标
- **`Menu`**：由按钮或 `IconButton` 触发的上下文命令集合（对齐 Apple HIG Pull-Down Buttons、Radix `DropdownMenu` 与 Base UI `Menu`）；少于 3 个命令优先直接展示按钮，不强行塞入菜单隐藏。
- **`ContextMenu`**：在列表行、卡片或画布对象上通过右键 / `Shift+F10` / 触控长按唤出的快捷命令清单（对齐 Apple HIG Context Menus：**不把唯一入口藏进右键菜单**，全部命令在工具栏或行尾 `···` 菜单中同样可达）。

### 2.2 几何、分区与项构成
- **容器材质与同心圆角**：与 `Select.Content` 同源——Level 3 纯实底 `--color-bg-elevated` + `--shadow-lg` + 暗态 `0.5px` 顶高光，**严格同心 `R12 − 6px = R6`**，`min-width: 184px` / `max-width: 280px`（`--popover-width-sm`），`z-index: 50`。
- **菜单项解剖（高 `30–32px` 桌面 / `44px` 移动，内距 `0 8px`）**：
  ```
  ┌────────────────────────────────────────────┐
  │ [16px icon]  重命名标题               ⌘R   │
  │ [16px icon]  创建副本                 ⌘D   │
  │ [16px icon]  移至其他空间              ›   │ ──▶ 嵌套子菜单（最多 1 层）
  │ ────────────────────────────────────────── │
  │ [16px icon]  彻底遗忘此条目                │ ← 危险项末位隔离（--color-danger-text）
  └────────────────────────────────────────────┘
  ```
  - **图标对齐纪律（Apple HIG Menus）**：同组菜单项仅在图标能清晰表意时使用 `16px @ 1.50px` 线性图标；若同组内多数无精准图标则整组省略图标，保持左缘绝对垂直对齐；
  - **右对齐快捷键帽**：`11px / 15px` `--font-mono` `--color-text-tertiary` `tabular-nums`，距文案至少 `16px` 留白；遵循 Apple HIG，**仅普通下拉 `Menu` 显示快捷键，`ContextMenu` 默认省略冗余快捷键**；
  - **分区细线**：使用 `height: var(--hairline); background: var(--color-border-hairline); margin: 4px 6px;`；全菜单不超过 **3 个分组**；
  - **选项扩展变体**：支持 `Menu.CheckboxItem`（左置 `14px` 细勾）与 `Menu.RadioGroup / RadioItem`（左置 `6px` 实心圆点）用于排序/筛选切换。
- **危险项末位隔离铁律**：删除、移除、收回权限、彻底遗忘等破坏性菜单项**必须放在菜单最底部独立分区**（上方加细线隔离），常态文字与图标取 `--color-danger-text`，悬停/高亮底色取 `--color-danger-soft`（严禁整行涂刺眼大红实底）；触发不可逆项后不直接静默销毁，须唤起 [`AlertDialog`](#4-dialog--alertdialog模态对话框与警示确认框) 确认。
- **嵌套子菜单防抖避让**：最多 **1 层**子菜单（`Menu.Sub`），父项右置 `14px` `chevron-right`；指针向子菜单斜向移动时启用 **安全三角区（Safe Polygon）+ `120ms` 悬停宽限**，防止经过相邻父项时误关子菜单；右侧空间不足时自动向左翻转展开。

### 2.3 键盘与 ARIA
- `role="menu"`、`role="menuitem" | "menuitemcheckbox" | "menuitemradio"`、`aria-haspopup="menu"`、`aria-expanded`；
- `ArrowDown / ArrowUp` 循环移动、`ArrowRight` 展开子菜单并聚焦首项、`ArrowLeft` 关闭子菜单回到父项、`Enter / Space` 执行命令并关闭、`Typeahead` 快速定位、`Esc` 逐层关闭并归还焦点。
- **动效**：与 `Select` 一致（入 `180ms --ease-out`，出 `120ms --ease-in`，Reduce Motion `80ms` 纯透明；高亮项悬停入 `0ms`）。

---

## 3. `Popover`（弹出卡片）

### 3.1 定位与四区对标
锚定在触发控件旁的非模态信息或轻交互卡片（直接对标 **Manus 2.0 `30-manus20-sep2026-popup-cards.webp`**、**Craft 3.6.0/3.7.3 弹出面板与浮动微操作栏** 与 Apple HIG Popovers），适用于承载来源/记忆引用详情、轻量筛选面板、日期/参数微调（支持 `inline-ghost` 纯字触发器如 `1. Aug 2026 ›` / `今天 ⌄`）与快捷分享卡片。

### 3.2 材质、层次与绝对红线
- **纯实底 Level 3 层次**：背景严格使用 `--color-bg-elevated`（亮 `#FFFFFF` / 暗 `#26282D`）+ `--shadow-lg`（含 `@2x 0.5px` 发丝边 + 暗态 `0.5px` `--color-border-specular` 顶高光），**严禁使用 `backdrop-filter: blur(...)` 假毛玻璃**；
- **尺寸与 Craft 级呼吸留白**：
  - 浮动微操作胶囊（`size="bar"`，对标 Craft 3.7.3 浮动编辑小条）：高度 `36px`，圆角 `--radius-lg (12px)` 或 `--radius-full`，内距 `4px`，内部放置 `IconButton sm (28px)` 与高 `14px` 竖向 `--hairline` 分隔；
  - 紧凑型（`size="sm"`）：宽 `240–280px`，圆角 `--radius-lg (12px)`，内距 `14px 16px`；
  - 标准详情卡（`size="md"`，默认，对齐 Manus `30` & Craft `3.6.0`）：宽 `320–420px`（`--popover-width-md`），圆角 **`--radius-xl (16px)`**，内距 **`16px 18px`**（选项/内容块间留白 `10–12px`，标题 `14px/600`、说明 `12–13px/18–20px` `--color-text-secondary`，确保内容舒展不紧绷）；
  - 触发器同步支持 `Button` / `IconButton` 与 **`inline-ghost` 行内纯字触发器**（`纯字 + 14px ⌄`）；与触发器间距 `6px`（全面无小三角箭头，已锁定 `#C3 = A`，信息箭头备选已退役），距视口四边恒留 `≥ 12px` 碰撞安全距，8 方位自动翻转避让。
- **不级联红线（Apple HIG Popovers）**：同一视口内至多同时存在 **1 个** 独立 `Popover`；打开新的 `Popover` 时前一个自动平稳收起；绝不在 `Popover` 内再嵌套第二层独立大浮层卡。

### 3.3 交互、焦点归还与动效
- **Compound Parts**：`Popover.Root` + `Popover.Trigger` + `Popover.Portal` + `Popover.Content` + `Popover.Header` / `Popover.Title` / `Popover.Description` / `Popover.Close`。
- **焦点与退出**：
  - 鼠标或键盘触发打开后，若卡内含可交互控件则将初始焦点移入首交互件（或容器本身 `tabindex="-1"`）；非模态允许点外部关闭；
  - 按 `Esc` 或点击 `Popover.Close`（`IconButton sm` `aria-label="关闭卡片"`）立即关闭，并**100% 归还焦点至 `Popover.Trigger`**。
- **动效**：锚点微幅展开 **`180ms --ease-out`**（`opacity: 0→1` + `transform: translateY(4px) scale(0.97) → none`，`transform-origin` 随 `data-side` 动态贴合触发器侧），关闭 **`120ms --ease-in`**；Reduce Motion 降级为 `80ms` 纯 `opacity`（关闭 `0ms` 或 `60ms`）。

---

## 4. `Dialog` & `AlertDialog`（模态对话框与警示确认框）

### 4.1 定位与分工（对齐 Apple HIG Alerts & Sheets / Radix `31`）
- **`Dialog`**：需要用户短暂专注完成的受控编辑或创建任务（如「重命名空间」「编辑日程提醒」「导出设置」）。允许点暗幕、点右上 `×` 或按 `Esc` 关闭。
- **`AlertDialog`**：用于**高影响或不可逆危险动作的最终确认**（如「彻底遗忘此空间」「移除本地关联目录」「放弃未保存修改」）。遵循 Apple HIG Alerts：**常见可撤销操作严禁滥用弹窗打断；高危确认禁用点击暗幕误关**，迫使用户清晰阅读后果并主动点击具名动词按钮或按 `Esc` 取消。

### 4.2 材质、层叠与内部排版解剖
```
Backdrop Scrim: z-index 59, rgba(20,22,25,0.28) light / rgba(0,0,0,0.56) dark (NO blur)
        ╭─────────────────────────────────────────────────╮  Card: z-index 60
        │  ⚠ 立即生效 · 无法撤回  (13px/500 纯字无底眉标)  │  ← 零红底胶囊/彩条
        │  彻底遗忘「家庭体检记录」？                  (×)│  17px / 600 (AlertDialog 省 ×)
        │                                                 │  gap 8px
        │  将物理清理此空间内的全部笔记、对话与本地快照，  │  14px / 22px secondary
        │  无法找回。如果只是暂时不想看到，可选择「归档」。│
        │                                                 │  gap 20px
        │  [改为归档]                [取消*]  [彻底遗忘]  │  * 危险框默认焦点落「取消」
        ╰─────────────────────────────────────────────────╯
```
- **精确层级与防遮挡契约（`shape-elevation.md` §3.3）**：
  - 暗幕（`Backdrop`）：固定 **`z-index: 59`**，`--color-scrim`（亮 `rgba(20, 22, 25, 0.28)` / 暗 `rgba(0, 0, 0, 0.56)`，**严禁全屏 `backdrop-filter: blur()`**）；
  - 卡片本体（`Content`）：固定 **`z-index: 60`**（`--z-modal`），**纯实底 `--color-bg-elevated`**（亮 `#FFFFFF` / 暗 `#26282D`）+ `--shadow-lg` + **暗态顶部 `0.5px` `--color-border-specular` 物理微高光**，圆角 `--radius-xl (16px)`；
  - 宽度与安全高度：`AlertDialog` 宽 `400–440px`，`Dialog` 宽 `440–560px`（均受 `width: min(calc(100% - 32px), var(--dialog-max-w))` 约束），内部超长内容区域用 `max-height: calc(100% - 64px)` + Flex 内部滚动（**严禁使用 `vh / dvh`**）；
  - 内边距：`20px 24px`（`< 600px` 移动端 `20px`），标题 `--type-title-sm (17px / 24px / 600)`，说明 `--type-body-sm (14px / 22px)` `--color-text-secondary`，底部动作区上距 `20px`、按钮间距 `8px`（移动端窄屏按钮自动纵向堆叠或等分防截断）。

### 4.3 焦点陷阱与不可逆危险动作安全铁律
1. **Focus Trap & 背景 `inert`**：打开期间 `Tab / Shift+Tab` 严格在框内循环，背景页面标记 `inert`（阻断鼠标、键盘与读屏器穿透）并锁定滚动。
2. **危险不可逆默认焦点红线（强制零豁免）**：
   - 在破坏性 `AlertDialog`（包含 `variant="danger"` 确认钮）打开瞬间，**初始焦点严禁落到红色危险按钮上**——强制落在最安全的「取消」按钮或安全替代动作（如「改为归档」）；
   - **严禁默认绑定全局 `Enter` 键直接触发不可逆危险动作**，仅当用户显式 `Tab` 移入并聚焦红色按钮后按 `Enter / Space` 才生效；
   - 常规非破坏性 `Dialog`（如新建/重命名表单）打开时自动聚焦首个输入框，方便直接输入并回车提交。
3. **ARIA 与焦点归还**：`Dialog` 用 `role="dialog" aria-modal="true"`，`AlertDialog` 用 `role="alertdialog" aria-modal="true"`，均必须正确绑定 `aria-labelledby`（标题）与 `aria-describedby`（后果说明）；关闭后 **100% 归还焦点至打开它的触发器**。
4. **动效**：暗幕 `opacity 0→1`，卡片入 **`200–240ms --ease-out`**（`opacity: 0→1` + `transform: translateY(6px) scale(0.985) → none`），出 **`140–180ms --ease-in`**；Reduce Motion 降级为 `100ms` 纯 `opacity`（零位移缩放）。

---

## 5. `Tabs`（页签导航）

### 5.1 两种官方变体（严格对应四区气质）

为兼顾右侧 Craft 风格文档检视区的极致呼吸感与常规面板/弹窗的结构区分，官方提供两套克制变体（均严禁给页签栏加炫彩渐变或厚重卡片框）：

| 变体 (`variant`) | 视觉构造与对标 | 选态与未选态 Token | 典型落位场景 |
| :--- | :--- | :--- | :--- |
| **① `plain`（Craft 纯文字无底页签）** | **零背景、零外框、零下划线**（直接对标 **Craft 3.7.4 `25-craft-dec2026-right-sidebar-cards.jpg`** 右侧栏 `Insert / Format / Style / Info`）；项间距 `16–20px`，垂直热区 `32px`（移动 `44px`） | 未选 `--color-text-tertiary` (`400`)，悬停升 `--color-text-secondary`；选中 **`--color-text-primary` (`600`)**；通过隐藏 `600` 伪元素占位（`::after { content: attr(data-label); font-weight: 600; height: 0; visibility: hidden; }`）彻底消除切换时左右抖动 `1–2px` | 右侧成果/动态笔记检视顶栏、极简内容分区页眉 |
| **② `underline`（下划线页签）** *(附轻胶囊子型 `pill`)* | **`underline`**（对标 Radix `25`）：整栏底衬 `1× --hairline` `--color-border-hairline`，当前项底部叠 **`2px` 指示线**（常规 `--color-text-primary`，单焦点视图可用 `--color-accent-solid`）；<br>**`pill`**（对标 Linear `08`）：激活项浮现 `--color-fill-active` 轻中性胶囊（`--radius-full` 或 `6px`） | 未选 `--color-text-secondary` (`400`)，悬停升 `--color-text-primary`；选中 `--color-text-primary` (`500/600`)；可选右侧附轻量 `tabular-nums` 数量数字（`12px` `--color-text-tertiary`） | 设置面板分组、详情抽屉多维视图、独立管理列表筛选 |

### 5.2 `0ms` 内容区切换与指示线平滑过渡
- **内容区 `0ms` 强制即时切换（`motion.md` §2.2 白名单 #3）**：选定页签后，`Tabs.Content` 立即 `0ms` 切换可见面板，**绝不做淡出白屏再淡入**；
- **指示线微过渡**：仅 `underline` 的 `2px` 指示条或 `pill` 的轻胶囊底块允许使用 GPU 合成 `transform: translateX(...) scaleX(...)` 在 **`160ms --ease-standard`**（零过冲）平滑滑移；**Reduce Motion 下指示条直接 `0ms` 切换**；
- **窄屏溢出**：页签横向超宽时在 `Tabs.List` 内部允许无滚动条平滑横向滑动并保留右侧轻量渐隐提示，严禁折行成杂乱两排或撑出页面横向溢出。

### 5.3 键盘与 ARIA（W3C APG Tabs）
- `role="tablist"`、`role="tab"`（`aria-selected`、`aria-controls`）、`role="tabpanel"`（`aria-labelledby`、`tabindex="0"` 当面板内无可聚焦元素时）；
- 单一 Tab 停留点（Roving Tabindex），`ArrowLeft / ArrowRight` 循环游走，`Home / End` 跳首尾；默认自动激活（切换焦点即切内容），含异步重型视图时可显式设 `activationMode="manual"`（方向键移动、按 `Enter / Space` 确认切换）。

---

## 6. `Badge` & `StatusDot`（微标与状态点）

### 6.1 绝对视觉红线（极致克制 · 彻底去红绿灯与彩底条）
严格继承 `color.md` §5、`shape-elevation.md` §4 与 `voice-copy.md` §4 最新收敛：**严禁「有色底 + 有色边框 + 圆点 + 有色字」四重后台红绿灯样式，亦严禁在确认卡、审批顶行与警示框内铺设彩色横条或高饱和彩色胶囊！** 状态与时效语义优先用**纯文字 + 细线图标或 `6px` 圆点**平静表达。

### 6.2 四种官方克制形态（按克制优先级排序）

| 组件与变体 | 精确几何与样式 | 适用场景 |
| :--- | :--- | :--- |
| **① `Badge variant="plain"`（确认卡与顶行首选 · 纯文字语义微标）** | **零底色、零边框**：`12–13px / 500` 语义文字 + 左置 `14–15px` 同色细线图标（间距 `6px`）；需要原位改选时无缝衔接 `Select` `inline-ghost`（右置 `14px ⌄`） | **四级决策时效顶行眉标**（`仅限本次 ⌄` / `7 天内有效 · 至 1 月 1 日到期 ⌄` / `持续有效 · 直到你撤销 ⌄` / `立即发出 · 无法撤回`）、`AlertDialog` 不可逆警示眉标 |
| **② `StatusDot`（运行态首选 · 无框状态点 + 语义文字）** | 独立 **`6×6px`**（`--radius-full`）圆点 + `6px` 间距 + `12px / 500` 文字（无底、无框）；完成态用 `14px` 细勾 `✓`（`--color-success-text`），未完成态用 `14px` 细线警示符（`--color-danger-text`） | 五态实时运行文案（`思考中 / 处理中 / 等待确认 / 已完成 / 未完成`）、在线/休眠连接状态、列表行轻量状态列 |
| **③ `Badge variant="soft"`（无边框极轻柔底 · 谨慎克制使用）** | **零边框**，仅用 `--color-*-soft` 极轻底 + `--color-*-text` 字；`sm` 高 `20px`（`11px/500`, `padding: 0 7px`）、`md` 高 `22px`（`12px/500`, `padding: 0 8px`）；圆角 `--radius-full` 或 `--radius-xs (4px)` | 清单/列表行内嵌极淡来源标签（如 Craft 3.7.4 的中性 `Tasks` / `Inbox` 或紧迫截止柔红日期标），**严禁用于确认卡整行横幅或高饱和刷屏** |
| **④ `Badge variant="outline"`（无填充极细中性边，对齐 Manus `30`）** | 透明底 + `inset 0 0 0 var(--hairline) var(--color-border-hairline)` + `--color-text-tertiary`（`11px/500`，高 `20px`，`padding: 0 7px`，`--radius-full`） | 辅助元信息标识（如「只读」「草稿」「本地」「测试版」） |

### 6.3 完整语义映射（含五态运行与四级纯字时效眉标）

严格承接 `voice-copy.md` §2.2 & §4：

| 语义角色 (`tone`) | `Badge variant="plain"` 纯字眉标（确认卡首选，零底零框） | `StatusDot` 表现 | `Badge variant="soft"` 轻标签（仅列表/分类慎用，全线过 AA） |
| :--- | :--- | :--- | :--- |
| **`neutral`** | `[单次图标] 仅限本次 ⌄`（`--color-text-secondary`） | `neutral-7` 静止点 + `--color-text-secondary` | `--color-bg-subtle` / `--color-text-secondary`（如 Craft `Tasks` 来源标、中性计数） |
| **`accent`** | `[日历图标] 7 天内有效 · 至 1 月 1 日到期 ⌄`（`--color-accent-text`） | `--color-accent-solid` `6px` 圆点（**仅 `thinking`/`working` 允许 `2200ms` 纯透明轻呼吸**） | `--color-accent-soft` / `--color-accent-text`（`≥ 6.42:1`，仅选中筛选轻标） |
| **`success`** | `[细勾] 已完成`（`--color-success-text`） | `--color-success-text` `14px` 细勾 `✓`（静默出现，零弹跳） | `--color-success-soft` / `--color-success-text`（`≥ 6.13:1`，仅全量落盘终态） |
| **`warning`** | `[循环图标] 持续有效 · 直到你撤销 ⌄`（`--color-warning-text`） | `--color-warning-solid` 静止圆点 + `--color-warning-text` | `--color-warning-soft` / `--color-warning-text`（`≥ 5.90:1`，限额/截止轻提醒） |
| **`danger`** | `[警示图标] 立即发出 · 无法撤回`（`--color-danger-text`，无下拉） | `--color-danger-text` `14px` 细线警示符 | `--color-danger-soft` / `--color-danger-text`（`≥ 5.56:1`，紧迫过期日期轻标） |

- **无障碍**：`StatusDot` 在无伴随可见文字时必须提供 `aria-label` 或 `sr-only` 语义文本；`Badge` 中所有数字强制 `font-variant-numeric: tabular-nums lining-nums;`。

---

## 7. `ListRow`（列表与导航行）

### 7.1 定位与四区对标
融合 **Apple 原生 Files / Notes（`06`/`08`/`09`）**、**Craft 3.6.5/3.7.4 轻盈清单与嵌入式文档行**、**Dia 左侧边栏（`01`）**、**Linear 2026-12** 与 **Raycast v2.18（`2026-12-18`）** 的精密单/双行列表组件——统一服务左侧导航条目、成果/文件清单、待跟进事项行、设置行与搜索结果行。

### 7.2 四槽位解剖与密度档位
```
┌──────────────────────────────────────────────────────────────────────┐
│ [leading]  主标题文本（单行超长平滑省略…）            [meta 5 分钟前] │ ← 常态
│   16px     副标题摘要说明（可选，单行省略…）          [actions ··· ] │ ← 悬停原位叠换
└──────────────────────────────────────────────────────────────────────┘
```
- **Compound Parts**：`ListRow.Root`（`density: "compact" | "comfortable"`、`selected?: boolean`、`interactive?: boolean`、`asChild`）+ `ListRow.Leading` + `ListRow.Content`（`ListRow.Title` + `ListRow.Subtitle`）+ `ListRow.Meta` + `ListRow.Actions`。
- **双密度精确尺寸**：
  - **`compact`（紧凑单行，侧栏导航与高密度清单默认）**：高度 **`32px`**（移动粗指针自动 `44px`），内距 `0 10px`，圆角 `--radius-sm (6px)`，`leading` 与文字距 `8px`，主标题 **`--type-ui (13px / 18px)`**（常态 `400` / 选中 `500`）；
  - **`comfortable`（标准双行，笔记/文件/跟进列表）**：最小高度 **`48–52px`**（上下内距 `7–8px`、水平 `10–12px`），圆角 `--radius-md (8px)`（独立卡片列表）或 `--radius-sm (6px)`（分组容器内）；主标题 `13px / 18px / 500`（高阅读列表可升 `14px / 20px / 500`）、主副行距 `2px`、副标题 `12px / 17px / 400` `--color-text-secondary`；`leading` 支持 `16px @ 1.50px` 图标或 `24–28px` 圆角缩略图槽（`--radius-xs 4px` / `--radius-sm 6px`）。

### 7.3 截断防溢出、元数据对齐与「悬停操作零挤动」纪律
1. **单行安全截断**：`ListRow.Content` 强制 `flex: 1; min-width: 0;`，主标与副标均设 `overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`（长文件名可按 Apple HIG Lists & Tables 采用中间省略工具函数保留首尾辨识度）；`ListRow.Meta` 设 `flex-shrink: 0;` 永不被挤压折行。
2. **`tabular-nums` 右对齐元数据**：所有相对时间（`5 分钟前`、`今天 14:20`）、文件大小（`942 KB`）、条目数（`12`）与金额（`¥1,480.00`）统一 `--type-caption (12px)` `--color-text-tertiary` + **`font-variant-numeric: tabular-nums lining-nums;`**，纵向扫视列对齐如尺。
3. **悬停操作不占位挤动（严禁导致文字截断长度跳动）**：
   - **默认模式 · 原位叠换（Swap-in-place）**：常态右侧仅显示 `ListRow.Meta`；当 `:hover` 或 `:focus-within` 激活该行（或内部菜单打开 `data-menu-open="true"`）时，`ListRow.Meta` 置 `opacity: 0; pointer-events: none;`，同坐标绝对叠放的 `ListRow.Actions`（`1–2` 枚 `IconButton sm`）`0ms` 清晰浮现——**标题可用宽度全程 `0px` 变化，零抖动**；
   - **长标题无 Meta 模式 · 右侧渐变浮层**：无 `Meta` 的紧凑导航行，操作钮以绝对定位悬浮于右端并配 `16px` 同底色水平渐变遮罩；
   - **触控设备兜底（`@media (hover: none)`）**：不依赖不可达的悬停态，始终在右侧保留轻量的 `···` 溢出触发按钮（`IconButton` 透明热区 `44×44px`）。

### 7.4 状态、中性激活胶囊与键盘无障碍
- **中性激活胶囊（继承 `color.md` §2.1 & §4.2，融合 Craft 3.6.5 + Raycast v2.18）**：
  - 悬停：`0ms` 切 `--color-fill-hover`（移开 `120ms` 轻淡出），前缀图标与主标提亮至 `--color-text-primary`；
  - 选中激活（`selected` / `aria-current="page"`）：切极淡冷中性胶囊 **`--color-fill-active`**（亮态轻盈柔和，避免暗沉发灰；暗态叠加极细 `inset 0 var(--hairline) 0 0 var(--color-border-specular)` 顶微高光，对标 Raycast v2.18 选态）+ 主标升 `500` `--color-text-primary` + 前缀图标按需切实心（对齐 Apple `06` / Codex `18`）；**严禁用大面积高饱和蓝实底条刷满整行**；
  - 嵌入式轻文档行卡片（对标 Craft 3.7.4 Rich Tasks）：当 `ListRow` 承载独立内嵌文档引用时，可配 `surface="card"`（纯白/暗抬升底 + `--hairline` 极细边框 + `--radius-md 8px` + 左置 `28×28px` 圆角缩略图槽 + 右置静灰 `tabular-nums` 日期），保持轻盈卡片感而不显笨重；
  - 分隔策略：紧凑侧栏导航行之间**无横分割线**（靠 `2px` 垂直步进与面差）；双行文件/数据列表行之间可选极淡内缩发丝线（与文字左缘对齐，左侧不压图标，对齐 Apple `06` / Craft `3.7.0`）。
- **语义与键盘**：导航型行使用原生 `<a>` / `<button>` 并标 `aria-current="page"`；选项列表使用 `role="listbox"` / `role="option"` + `aria-selected`；操作按钮位于行内时遵循可访问平级结构（避免 `<button>` 嵌套 `<button>` 违反 HTML 规范，使用相对定位覆盖整行点击面 + `z-index: 1` 置顶行尾动作按钮）。
