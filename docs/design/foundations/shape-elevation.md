# Silan 基础规范 · 形状、圆角与层次（Shape, Radius & Elevation）

[设计系统](../DESIGN_SYSTEM.md) · [颜色规范](color.md) · [字体规范](typography.md) · [间距与布局](spacing-layout.md) · [图标体系](iconography.md) · [产品方向](../../PRODUCT_DIRECTION.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md)

> **核心结论（置顶 · 2026-12-25 Lev 已锁定 A / A / A / A）**
> 1. **6 档同心圆角阶梯 + 气泡与胶囊特例**：锁定 `4 / 6 / 8 / 12 / 16 / 20px` + `9999px`（含 `0px`，并经 `399eae5` 补入 `--radius-bubble: 18px` 专供对话气泡），彻底取代旧规范自相矛盾的「硬卡 3 档」，使每层嵌套严格服从 **Apple 同心圆角定律 `R_inner = max(0, R_outer - padding)`**（如浮层菜单 `12 − 6 = 6px`、Prompt Bar `20 − 10 = 10px`、分段控件 `8 − 2 = 6px`、大浮层卡 `16 − 4 = 12px` / 内部卡片 `20 − 8 = 12px`）。
> 2. **4 级层次模型（Level 0–3），亮暗物理同构**：拒绝扁平线框堆砌与重黑泥影，按「**表面明度差（阶段 `1a` OKLCH 阶梯） + 物理发丝边（`@2x` 真 `0.5px`） + 多层柔和环境影 + 暗态 `0.5px` 顶高光**」四维协同建立深度——亮色靠极柔环境微影与发丝边，暗色靠洁净明度跃迁（`#111214 → #17181B → #1E2024 → #26282D`）与 `0.5px` 顶部物理微高光。
> 3. **物理发丝边铁律与零假玻璃红线**：所有结构分隔与卡片轮廓默认使用 `rgba` 半透发丝边（`--color-border-hairline`），在 2x Retina 屏以 `inset 0 0 0 0.5px` 实现真物理 `0.5px` 锐边；**全面禁用普通 CSS `backdrop-filter: blur()` 冒充 Apple Liquid Glass**，内容层与弹出卡全部保持纯净实底。
> 4. **严格四区形态分工**：左侧栏（Apple/Dia/Arc 中性微胶囊）、中间对话流（Codex 无框思考链 + `16px` 三段审批卡配胶囊动作钮 + `20px` 双层 Prompt Bar）、右侧成果区（Craft `12px` 洁白内嵌子卡片 + 极柔投影 + `8px` 任务微容器）、弹出与实时状态（Manus `16px` 洁净浮层卡 + 同顶圆角底托唇条）。
> 5. **范围与真源同步**：本规范配套纯基础离线样张 [`foundations-layout-shape-icons.html`](../prototypes/foundations-layout-shape-icons.html)；现全部圆角、物理发丝线与亮/暗阴影 Token 已于 `FE-W1b` / `FE-W1c`（含 `399eae5` 1:1 精修与双高光防叠暴晒收口）落地至单一机器真源 [`packages/ui/src/foundation/tokens.css`](../../../packages/ui/src/foundation/tokens.css) 并由 Gate v2（`postcss` AST）强校验。

---

## 1. 参考拆解与物理层次来源

基于 `/tmp/silan-refs/`（`01–30`）与 `/tmp/silan-refs-1b/` 新增 Apple HIG Popovers / Toolbars / Split Views、Radix Themes 官方 `radius.css` / `shadow.css`、Linear 2026 实测暗态 UI（`08-linear-2026-ui-dark.png`）与 Fluent 2 `borderRadius.ts` 拆解：

| 拆解维度 | 2026 真实样本实测证据 | 高级感来源的本质 | Silan 落地法则 |
| :--- | :--- | :--- | :--- |
| **同心圆角定律** | Apple HIG `05/06-apple-hig-popover`（外 `~24px` − 内距 `~10px` = 内卡 `~14px`）；Codex `23` Model Picker（外 `~14–16px` − 内距 `6px` = 选中项 `~8–10px`）；Craft `25` `RICH BLOCKS`（外 `~20px` − 内距 `~10–12px` = 瓷砖 `~10px`）；Radix `09-radix-themes-radius` | 内外两道弧线共享同一圆心时，转角处留白宽度处处相等，消除「外尖内圆」或「外圆内方」的廉价拼贴感 | 强制执行 **`R_inner = max(0, R_outer - padding)`**；用 6 档精密阶梯（`4 / 6 / 8 / 12 / 16 / 20px`）+ `9999px` 保证全站嵌套严丝合缝 |
| **多层合成柔和环境影** | Radix Themes `shadow.css`（每级由「`0 0 0 1px` 细环 + 紧贴接触影 + 大半径低不透明扩散影」构成）；Linear `08`（`--shadow-tiny/low/medium/high`）；Manus `30` Flex 弹出卡；Craft `25` 内嵌卡片 | 单层硬阴影发灰显脏；由 **极轻接触影（短距小模糊）+ 柔和漫反射影（长距低透明）** 双层合成，卡片才像自然悬浮在采光室内 | 4 级阴影全部采用「发丝环 + 接触影 + 环境漫射影」复合写法；亮色阴影色锚定中性冷墨 `rgba(20, 22, 25, α)`，暗色提浓并叠加 `0.5px` 顶高光 |
| **暗态 `0.5px` 顶部物理微高光** | Linear 2026 实拍 `08-linear-2026-ui-dark.png`（浮起窗口与按钮顶缘微亮切线）；Codex `22`（2026-12-19 暗色审批卡外轮廓与内抬升）；Apple HIG Dark Mode | 暗色画布上阴影吸收率高、层次易塌陷；顶缘一条 `0.5px` 镜面切边模拟顶光反射，瞬间给出精密硬件质感且毫无毛玻璃脏感（`399eae5` 将暗态 `--color-border-specular` 由初版 `0.08` 收敛至 `rgba(255, 255, 255, 0.045)`，严防嵌套/相邻面双高光叠暴晒） | 暗态 Level 1–3 卡片、审批卡、Prompt Bar 与实心按钮顶部统一叠单源微高光（卡片/浮层用 `var(--color-border-specular)` `0.045`，实心按钮/分段滑块用 `0.05`；一体 Dock 拆分外投影与内高光环） |
| **四区典型圆角实测** | Codex `22` 审批卡外圆角实测 **`15–16px`** + 内部 `30px` 高 **`9999px`** 胶囊动作钮；Codex `23` Prompt Bar 外 **`20px`** + `32px` 圆形发送钮；Craft `25` 子卡片 **`12px`**；Manus `28` 缩略预览卡 **`6px`**、底托唇条复用 Prompt Bar 顶圆角 **`20px`**、弹出卡 **`16px`** | 不同层级与容器面积匹配不同曲率：小标签利落、卡片温润、输入锚点友善亲和、确认动作胶囊一目了然 | 严格按容器角色分配圆角档位，不做全站一刀切同圆角，亦不随意发明临时像素值 |

---

## 2. 圆角体系（Border Radius Scale）与同心嵌套契约

### 2.1 完整圆角 Token 表

| 语义 Token | 精确数值 | 容器面积 / 角色 | 四区典型落点 |
| :--- | :--- | :--- | :--- |
| `--radius-none` | `0px` | 全宽通栏面、分割线 | 主画布外框、贴边分割线 |
| `--radius-xs` | `4px` | 极小嵌套元素（高 `≤ 22px`） | 快捷键帽（`Esc`、`⌘K`）、微标签、`6px` 容器内 `2px` 边距嵌套元素 |
| `--radius-sm` | `6px` | 紧凑控件与菜单行（高 `24–32px`） | 侧栏激活项胶囊、下拉菜单选中行、分段控制内钮、Manus `44×30px` 微缩预览卡、小按钮（`sm`） |
| `--radius-md` | `8px` | 标准控件与轻量分组容器 | 常规按钮（`md`）、单行输入框、分段控件外轨（`8 − 2 = 6px`）、Craft 任务微容器、右侧小瓷砖 |
| `--radius-lg` | `12px` | 内嵌卡片与紧凑浮层（中容器） | **Craft 内嵌子页卡片**、下拉菜单/选择器外框（`12 − 6 = 6px`）、通用分组卡片、列表摘要卡 |
| `--radius-xl` | `16px` | 核心决策与大浮层卡片 | **Codex 审批 / 确认卡片**、**Manus 弹出详情卡**、独立弹窗/模态卡片 |
| `--radius-bubble` | `18px` | 对话用户消息气泡（`399eae5` 新增） | 对话流用户消息气泡（`MessageTurn.UserBubble`，在 `16px` 卡片与 `20px` Prompt Bar 间取得圆润均衡） |
| `--radius-2xl` | `20px` | 旗舰输入与交互锚点 | **底部双层 Prompt Bar 主输入卡**及同宽贴合的 **Manus 实时状态顶唇**（仅顶角 `20px 20px 0 0`） |
| `--radius-full` | `9999px` | 圆形与完全胶囊控件 | **审批卡胶囊动作钮**（对齐 Codex `22`）、圆形发送/停止钮（`32×32px`）、状态微点（`6×6px`）、无填充细边状态小标（对齐 Manus `30` `Beta`） |

> **连续曲率（Squircle）渐进增强策略**：
> - Silan 冻结 Ring-0 Logo 本身遵循 `rx = 22%` 连续圆角几何（见 [品牌规范 §2](../../brand/BRAND_GUIDELINES.md#2-brand-architecture-ring-0-invariants--ring-2-variants)）；
> - 跨平台 Web 界面以标准 CSS `border-radius` 为确定性基线；针对支持 CSS Borders & Box Decorations Level 4 `corner-shape: squircle`（或未来引擎稳定支持）的环境，仅可在 `@supports (corner-shape: squircle)` 下对 `--radius-lg` 及以上卡片做渐进增强，**严禁**用 SVG clip-path 覆盖全站按钮导致抗锯齿发毛或焦点环裁切。

### 2.2 同心圆角必守公式与标准嵌套配方

$$\text{R}_{\text{inner}} = \max(0,\; \text{R}_{\text{outer}} - \text{padding})$$

| 嵌套组合场景 | 外容器圆角 (`R_outer`) | 均等角距 (`padding`) | 内容器圆角 (`R_inner`) | 几何校验 |
| :--- | :--- | :--- | :--- | :--- |
| 分段切换控件（Segmented Control） | `8px` (`--radius-md`) | `2px` (`--space-0-5`) | `6px` (`--radius-sm`) | `8 − 2 = 6px` ✅ 严格同心 |
| 下拉菜单 / 模型选择器（Popover Menu） | `12px` (`--radius-lg`) | `6px` (`--space-1-5`) | `6px` (`--radius-sm`) | `12 − 6 = 6px` ✅ 严格同心 |
| 左侧边栏壳体与激活导航项 | `16px`（悬浮窗壳）或通栏 `0px` | `8px` (`--space-2`) | `8px` / `6px` | `16 − 8 = 8px` ✅ 同心收敛 |
| Craft 浮层面板与内部卡片网格 | `20px` (`--radius-2xl`) | `12px` (`--space-3`) | `8px` (`--radius-md`) | `20 − 12 = 8px` ✅ 严格同心 |
| Codex 审批卡与内嵌详情块 / 胶囊按钮 | `16px` (`--radius-xl`) | `16px` / `18px` | 内部详情框 `6px`；动作钮 `9999px` | 矩形内框收紧，动作钮以 `9999px` 圆形收束避免与 `16px` 角碰撞 ✅ |
| 底部 Prompt Bar 与右下发送圆钮 / 内嵌标签 | `20px` (`--radius-2xl`) | 底角均等 `10px` (`--space-2-5`) | 内嵌矩形件 `10px`（近似 `8px`）；发送钮 `9999px` | 底右等距 `10px`、`32px` 圆钮圆心与外角圆心近重合 ✅ |
| 按钮内快捷键帽（如 `拒绝 [Esc]`） | 按钮 `9999px`（高 `30px`） | 内端距 `4px` | 键帽 `9999px`（高 `20px`）或 `4px` | 胶囊嵌套胶囊，四周留白均等 ✅ |

---

## 3. 层次体系（Elevation）、物理发丝边与阴影 Token

### 3.1 四级层次模型（Level 0–3）

Silan 严格控制在 **4 级可见高度**（绝不造 10 级杂乱阴影）。每一级均同时定义 **表面角色（接续 `color.md`）+ 边框策略 + 亮/暗阴影 + 暗态顶高光**：

| 层级 | Token 前缀 | 表面背景（`color.md`） | 亮色物理表现 | 暗色物理表现 | 适用对象与 `z-index` 层 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Level 0 · 基准落纸面** | `--elevation-0` | `--color-bg-app` / `--color-bg-canvas` / `--color-bg-subtle` | 零阴影；靠明度差（`#EFF2F5` / `#FFFFFF` / `#F7F8FA`）分区；必要处仅用 `--hairline` 半透分隔 | 零阴影；靠明度差（`#111214` / `#17181B` / `#1E2024`）分区，零厚边框 | 侧栏底座、对话主画布、无框思考与工具行、Craft 任务微容器（`z: 0`） |
| **Level 1 · 轻抬内容卡** | `--elevation-1` | `--color-bg-elevated`（`#FFFFFF` / `#26282D`） | `--hairline` 发丝边 + 极柔贴纸影（`--shadow-sm`），纸面感洁净克制 | 明度抬升至 `#26282D` + `--hairline` + **顶缘 `0.5px` 微高光** + 轻底影 | **Craft 内嵌子页卡片**、常规次要按钮常态、独立摘要卡片、分组卡片（`z: 1`） |
| **Level 2 · 核心交互与决策面** | `--elevation-2` | `--color-bg-elevated`（`#FFFFFF` / `#26282D`） | `--hairline` 发丝边 + 柔和悬浮影（`--shadow-md`），聚焦态边加深至 `--color-border-strong`、影微扩 | `#26282D` + `--hairline` + **顶缘 `0.5px` 微高光** + 中等收拢影 | **Codex 审批 / 确认卡片**、**双层 Prompt Bar**、**Manus 实时状态底托**、悬停放大态卡片（`z: 10–20`） |
| **Level 3 · 独立浮层与弹出卡** | `--elevation-3` | `--color-bg-elevated`（`#FFFFFF` / `#26282D`） | `--hairline` 发丝边 + 宽幅漫射环境影（`--shadow-lg`），**严禁加普通 CSS 毛玻璃** | `#26282D` + `--hairline` + **顶缘 `0.5px` 微高光** + 深邃环境影 | **Manus 弹出卡片**、下拉菜单、命令面板、模态确认对话框、移动端抽屉（`z: 40–60`） |

### 3.2 精确阴影、发丝边与微高光 CSS Token（已对齐 `packages/ui/src/foundation/tokens.css` `399eae5` 精修真源）

> **暗态双高光防叠暴晒收口纪律（`FE-W1c` `399eae5` 1:1 精修）**：
> 1. **统一收束单源顶高光强度**：暗态 `--color-border-specular` 由初版 `0.08` 压细至 **`rgba(255, 255, 255, 0.045)`**（悬停强态 `--color-border-specular-strong` 由 `0.10` 收至 **`0.07`**），`--shadow-md-focus` 与 `--shadow-lg` 移除各自硬编码的 `0.12` / `0.10` 顶白边，全部收敛到单一 `var(--color-border-specular)`；实心按钮 `--shadow-button-solid` 与分段滑块 `--shadow-seg-thumb` / `--shadow-seg-floating-thumb` 顶高光同步压细至 **`rgba(255, 255, 255, 0.05)`**。
> 2. **防嵌套/贴合双高光叠暴晒**：等宽一体 `LiveActivityBar` + `PromptBar` 将**外投影**（`--shadow-dock-drop-md/focus/lg`）与**内发丝高光环**（`--shadow-dock-ring/focus/expanded`）彻底拆分，保证整个咬合外壳只在最外层呈现一次顶高光与发丝边，杜绝子面板与主输入卡在贴合边叠出刺眼双白线；暗态次要控件 `--shadow-control-secondary` / `--shadow-control-secondary-hover` 仅保留纯发丝环（零顶高光）；暗态 `--shadow-input*` 全部从 `1px` 升级为物理 `--hairline`（常态 `inset 0 0 0 var(--hairline) rgba(242, 243, 246, 0.09)`），消除粗白边感。

```css
/* ── Retina 物理发丝线基元（1x 屏 1px；2x+ 屏真物理 0.5px，零亚像素抖动） ── */
:root {
  --hairline: 1px;
  --shadow-none: none;

  /* Level 1：Craft 内嵌子卡片 / 次要按钮微抬（发丝环 + 极淡接触影） */
  --shadow-sm:
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 2px rgba(20, 22, 25, 0.04),
    0 2px 6px rgba(20, 22, 25, 0.025);

  /* Level 2：Codex 审批卡 / Prompt Bar / 悬浮输入锚点 */
  --shadow-md:
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 2px rgba(20, 22, 25, 0.045),
    0 4px 16px -2px rgba(20, 22, 25, 0.065);

  /* Level 2 聚焦增强：Prompt Bar 鼠标聚焦（边深影柔，零大蓝框） */
  --shadow-md-focus:
    inset 0 0 0 var(--hairline) var(--color-border-strong),
    0 2px 4px rgba(20, 22, 25, 0.05),
    0 6px 20px -2px rgba(20, 22, 25, 0.085);

  /* Level 3：Manus 弹出卡片 / 下拉菜单 / 模态对话框 */
  --shadow-lg:
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 2px 6px rgba(20, 22, 25, 0.055),
    0 12px 32px -4px rgba(20, 22, 25, 0.11);

  /* 实心按钮物理微浮雕（399eae5 柔化高光与接触影） */
  --shadow-button-solid:
    inset 0 var(--hairline) 0 0 rgba(255, 255, 255, 0.10),
    0 1px 2px rgba(20, 22, 25, 0.10);

  /* 次要按钮、卡片悬停、一体 Dock（拆分外投影与内环）、分段滑块与输入框 */
  --shadow-control-secondary: var(--shadow-sm);
  --shadow-control-secondary-hover: var(--shadow-secondary-hover);
  --shadow-card-hover:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-strong),
    0 2px 8px rgba(20, 22, 25, 0.05);
  --shadow-dock-drop-md:
    0 1px 2px rgba(20, 22, 25, 0.045),
    0 4px 16px -2px rgba(20, 22, 25, 0.065);
  --shadow-dock-drop-focus:
    0 2px 4px rgba(20, 22, 25, 0.05),
    0 6px 20px -2px rgba(20, 22, 25, 0.085);
  --shadow-dock-drop-lg:
    0 2px 6px rgba(20, 22, 25, 0.055),
    0 12px 32px -4px rgba(20, 22, 25, 0.11);
  --shadow-dock-ring: inset 0 0 0 var(--hairline) var(--color-border-hairline);
  --shadow-dock-ring-focus: inset 0 0 0 var(--hairline) var(--color-border-strong);
  --shadow-dock-ring-expanded: inset 0 0 0 var(--hairline) var(--color-border-hairline);
  --shadow-seg-thumb: var(--shadow-sm);
  --shadow-seg-floating: var(--shadow-sm);
  --shadow-seg-floating-thumb: none;
  --shadow-input:
    inset 0 0 0 1px var(--color-border-strong),
    0 1px 2px rgba(20, 22, 25, 0.03);

  /* 键盘焦点环（严格外偏 2px，不贴死实心按钮边缘） */
  --focus-ring-width: 2px;
  --focus-ring-offset: 2px;
}

@media (min-resolution: 2dppx) {
  :root { --hairline: 0.5px; }
}

[data-theme="dark"] {
  /* 暗态统一收束至单源 0.5px 顶高光 --color-border-specular (0.045)，防双高光叠暴晒 */
  --shadow-sm:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 3px rgba(0, 0, 0, 0.26);

  --shadow-md:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 2px rgba(0, 0, 0, 0.28),
    0 8px 24px -4px rgba(0, 0, 0, 0.38);

  --shadow-md-focus:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-strong),
    0 2px 6px rgba(0, 0, 0, 0.32),
    0 10px 28px -4px rgba(0, 0, 0, 0.46);

  --shadow-lg:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 4px 10px rgba(0, 0, 0, 0.34),
    0 18px 44px -6px rgba(0, 0, 0, 0.54);

  --shadow-button-solid:
    inset 0 var(--hairline) 0 0 rgba(255, 255, 255, 0.05),
    0 1px 2px rgba(0, 0, 0, 0.22);

  /* 次要按钮纯发丝环（零顶高光防双叠）、卡片悬停、等宽一体 Dock 拆分外影与内环 */
  --shadow-control-secondary: inset 0 0 0 var(--hairline) var(--color-control-secondary-border);
  --shadow-control-secondary-hover: inset 0 0 0 var(--hairline) var(--color-border-strong);
  --shadow-card-hover:
    inset 0 var(--hairline) 0 0 var(--color-border-specular-strong),
    inset 0 0 0 var(--hairline) var(--color-border-strong),
    0 2px 8px rgba(0, 0, 0, 0.34);
  --shadow-dock-drop-md:
    0 1px 2px rgba(0, 0, 0, 0.28),
    0 8px 24px -4px rgba(0, 0, 0, 0.38);
  --shadow-dock-drop-focus:
    0 2px 6px rgba(0, 0, 0, 0.32),
    0 10px 28px -4px rgba(0, 0, 0, 0.46);
  --shadow-dock-drop-lg:
    0 4px 10px rgba(0, 0, 0, 0.34),
    0 18px 44px -6px rgba(0, 0, 0, 0.54);
  --shadow-dock-ring:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline);
  --shadow-dock-ring-focus:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-strong);
  --shadow-dock-ring-expanded:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline);

  /* 分段滑块与暗态物理发丝线输入框 */
  --shadow-seg-thumb:
    inset 0 var(--hairline) 0 0 rgba(255, 255, 255, 0.05),
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 3px rgba(0, 0, 0, 0.30);
  --shadow-seg-floating:
    inset 0 var(--hairline) 0 0 var(--color-border-specular),
    inset 0 0 0 var(--hairline) var(--color-border-hairline),
    0 1px 3px rgba(0, 0, 0, 0.26);
  --shadow-seg-floating-thumb: inset 0 var(--hairline) 0 0 rgba(255, 255, 255, 0.05);
  --shadow-input: inset 0 0 0 var(--hairline) rgba(242, 243, 246, 0.09);
  --shadow-input-hover: inset 0 0 0 var(--hairline) var(--color-control-border-hover);
  --shadow-input-focus:
    inset 0 0 0 var(--hairline) var(--color-control-border-focus),
    0 0 0 3px var(--color-focus-glow);
}
```

### 3.3 堆叠层级（`z-index` Scale，严禁任意写 `9999`）

| Token | 数值 | 职责 |
| :--- | :--- | :--- |
| `--z-base` | `0` | 常规文档流与工作画布 |
| `--z-sticky` | `20` | 吸顶页眉、浮动 Prompt Bar 锚点、实时状态唇条 |
| `--z-drawer` | `40` | 移动端/平板端滑入侧栏与暗幕（暗幕固定 `z: 39`、抽屉 `z: 40`，彻底杜绝暗幕遮挡抽屉点击的历史 bug） |
| `--z-popover` | `50` | 下拉菜单、Manus 弹出卡片、上下文浮层（遵循 Apple HIG：同屏绝不级联多层 Popover） |
| `--z-modal` | `60` | 模态确认对话框与聚焦遮罩 |
| `--z-toast` | `70` | 系统级轻量状态通知 |

---

## 4. 边框、分割线与焦点环规则（Do / Don't）

### 正确用法（Do）
1. **面差优先、发丝线退后**：侧栏 `#EFF2F5` 与主画布 `#FFFFFF` 已具备清晰明度差，分界处仅保留极轻 `--hairline`（可拖拽调整宽度的分隔条默认静默，悬停才微显 `2px` 抓手）。
2. **滚动浮现顶栏底线**：三栏顶栏在内容未滚动（`scrollTop === 0`）时保持零底线通透，滚动后按列独立显出 `inset 0 calc(-1 * var(--hairline)) 0 0 var(--color-border-hairline)`，绝不出现半截断头横线。
3. **双轨输入与键盘焦点**：Prompt Bar 与输入框鼠标聚焦时采用 `--shadow-md-focus`（边框加深至 `--color-border-strong` + 柔和微影扩展），**不套刺眼大蓝框**；键盘导航（`:focus-visible`）统一使用 `outline: 2px solid var(--color-accent-solid); outline-offset: 2px;`。
4. **物理发丝边用 `inset box-shadow` 而非 `border: 0.5px`**：避免跨浏览器 `border: 0.5px` 向下取整为 `0px` 消失或向上膨胀回 `1px`，同时不改变盒子尺寸模型。

### 严禁场景（Don't）
- **严禁**在任何卡片、弹出层、顶栏或状态胶囊上使用 `backdrop-filter: blur(...)` 冒充 Apple Liquid Glass。
- **严禁**在文档或笔记正文中使用任何彩色竖线或有色底块标示内容归属。
- **严禁**违背同心公式把 `6px` 按钮塞进 `16px` 内边距的 `12px` 卡片里，或在同一浮层里混用未登记的杂乱圆角（如 `3px` / `5px` / `10px` / `14px` 随意混搭）。
- **严禁**在亮色模式使用重黑厚阴影（`alpha > 0.14`）或在暗色模式使用无高光纯平死灰块导致层级粘连。
- **严禁**在状态微标上叠加「有色底 + 有色边框 + 圆点 + 阴影」多重装饰；对齐 Manus `30`，微标仅用极轻无填细边（`--radius-full` + `--color-border-hairline`）或无框 `soft` 浅底。

---

## 5. 样张验证与诚实边界

- **配套纯基础样张**：[`docs/design/prototypes/foundations-layout-shape-icons.html`](../prototypes/foundations-layout-shape-icons.html)（含 6 档圆角梯度、同心嵌套几何拆解与正误对比、4 级阴影与发丝边样本、暗态 `0.5px` 顶高光局部对照、焦点环对比，**不含整页三栏界面原型**）。
- **诚实环境边界**：当前 Linux 无头 Chromium 可通过 `deviceScaleFactor: 2` 精确验证 `0.5px` 物理发丝线、同心几何与亮/暗四级阴影；但 Apple CoreAnimation 原生 G2 连续曲率（Squircle）与 macOS Retina P3 广色域下的暗态高光微妙观感，需在后续 Mac 实机目视复核。

---

## 6. 已锁定决策记录（2026-12-25 Lev 已锁定 · 决策 #2 = A）

| 编号 | 决策项 | 锁定结论（2026-12-25 Lev 已锁定） | 退役 / 不采用备选 |
| :--- | :--- | :--- | :--- |
| **#2** | **全站圆角整体气质倾向** | **选项 A · 精密柔润平衡（已锁定）**：`4 / 6 / 8 / 12 / 16 / 20px` + `9999px`（内嵌卡片 `12px`、审批/弹出卡 `16px`、Prompt Bar `20px`，严格同心圆角） | ~~选项 B · macOS Tahoe 26 丰盈大圆角（`6 / 8 / 12 / 16 / 20 / 24px` + `9999px`）~~（已退役，不采用） |
