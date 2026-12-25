# Silan 页面与工作台规范 · 总纲与装配契约（`pages` / `application` Layer）

[设计系统](../DESIGN_SYSTEM.md) · [主窗口三栏与底栏实况联动](main-workbench.md) · [上下文浮窗与右侧多内容工作台](right-workbench-context.md) · [交互模式总纲](../patterns/README.md) · [智能体组件总纲](../ai/README.md) · [基础组件总纲](../components/README.md) · [颜色](../foundations/color.md) · [字体](../foundations/typography.md) · [间距与布局](../foundations/spacing-layout.md) · [形状与层次](../foundations/shape-elevation.md) · [图标](../foundations/iconography.md) · [动效](../foundations/motion.md) · [文案与语气](../foundations/voice-copy.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md) · [用户旅程](../../product/JOURNEYS.md)

> **核心结论（置顶 · 2026-12-25 Lev 已锁定 `#S1–#S4 = A / A / A / A` + Meta Muse 轻盈双端同构融合 · 面向 `FE-W2` 生产装配蓝图）**
> 1. **100% 继承阶段 1–4 全部已锁定视觉、动效、组件与模式基线**：严格对齐 Gate G1 收官后的单一机器真源 [`packages/ui/src/foundation/tokens.css`](../../../packages/ui/src/foundation/tokens.css)（`87db37b`：`231` Tokens、`assets = 6`、`components = 35` 真实导出，`399eae5` 1:1 质感精修），承接阶段 `1a–1b`（`B/B/A`、`A/A/A/A`、`#5–#7 = A/A/A`）、阶段 2（`#C1–#C4 = A/A/A/A`）、阶段 3（`#A1–#A4 = A/A/A/A`）与阶段 4（`#P1–#P4 = A/A/A/A`）全部锁定量。
> 2. **融合 Meta Muse（Windows 11 桌面 + iOS 移动）4 项轻盈同构精华，100% 守住 Silan 核心护城河**：
>    - **底栏 `PromptBar` 极致减法**：桌面与移动静息输入条统一收简为单行极轻胶囊（`+   继续告诉 Silan……   🎙 / 发送`），彻底移除底栏常驻三连下拉（空间 / 模式 / 路由），将附件与低频切换收入 `+` Level 3 纯实底轻浮层（零模糊、零小三角），同时保持与上方 `LiveActivityBar` 的单一连续 `R20` 外壳（零双尖耳）；
>    - **左侧双层轻导航 & 移动端 `390px` 100% 同构**：桌面最左设 **`48px` 极细垂直图标轨**（对话 / 动态回执 / 灵感记忆 / 待办托付 / 空间与协作者 5 枚主导航 + 底部新建与设置），右侧配可折叠 **`216px` 轻列表栏**（胶囊搜索 + 置顶「主对话〔总管收件箱〕」+ 轻「已连通道」+ 「支线与空间〔Sidechats & Spaces〕」，支持独立上下文与共享个人记忆）；移动端 `390px` 底部采用 **单行胶囊输入条 + 悬浮 5 枚胶囊 Tab 导航**，与桌面 `48px` 图标轨 **100% 一一对应**、热区 `≥ 44×44px`；
>    - **对话区「双密度自然呼吸」**：轻问轻答采用 Muse / iMessage 级短平快极净对话流，零多余重卡片；深度任务无缝衔接节点导轨 `ThinkingChain`、两行 `HonestReceipt`、唯一霁青蓝单焦点 6 档原位改期 `ApprovalCard` 与 Manus 2.0 底栏停靠右侧实况；
>    - **官方源图标与 Silan 护城河零妥协**：Context Window 浮窗、已连通道与任务执行记录支持真实 `16px` 官方源图标（严守零写死、缺失/失败静默返回 `null` 零空框）；100% 守住 **中栏顶右仅 2 枚轻控件** + **Craft 3.7.4 右侧 5 类冷润多内容工作台（含 `@container (max-width: 460px)` 窄宽 409 冲突自动单列堆叠）** + **Manus 底栏停靠右侧** + **本地优先与四分控制（拒绝 Muse 式全局大开关权限妥协、零模糊、零暖壁纸、零日常模型运行费用、95/4/1 单焦点霁青蓝）**。
> 3. **严格遵守七层 `application` 装配红线**：本套规范定义未来 `FE-W2`（`apps/web/src/`）的整页装配蓝图——页面壳层直接消费 `@silan/ui`（`foundation` / `brand` / `components` / `ai` / `patterns`）公开出口与 `FE-W1a` 纯 TS 9 规则 [`ThreadStateLedger`](../../../apps/web/src/state/index.ts)，**严禁直连 `primitives` 或裸导 `@base-ui/react` / `lucide-react` / `motion`，严禁将路由、WS/SSE、权限真相或持久化下沉进 `packages/ui`**。
> 4. **完整离线高保真交互原型与三端验证闭环**：配套首个完整主窗口离线交互原型 [`docs/design/prototypes/main-workbench.html`](../prototypes/main-workbench.html)（默认生效已锁定的 `#S1–#S4 = AAAA` + Muse 轻盈双端同构，保留历史 B 档对照），通过 `scripts/verify-prototype.mjs`（`1280×800 / 728×780 / 390×844` × 亮/暗 6 矩阵零报错、零横向溢出、移动端抽屉点击命中校验）。
> 5. **当前工程与门禁诚实边界**：阶段 5 本轮交付仅包含 `docs/design/pages/` 下 3 份定稿规范文档与离线高保真交互原型 `docs/design/prototypes/main-workbench.html`，**不修改** `packages/`、`apps/`、`package*.json` 或已部署的 `apps/web/dist`，**不安装**新增依赖；后续按路线图转入 `FE-W2` 生产 Web 实装。

---

## 1. 阶段 5 覆盖范围与 2026 四区 + Meta Muse 融合校准基线

### 1.1 分册文档与主窗口四区职责总览

| 分册文档 | 覆盖区域 | 唯一指定参考谱系（2026 H2–Q4 + Meta Muse） | 对应旅程与详规锚点 |
| :--- | :--- | :--- | :--- |
| **[主窗口三栏与底栏实况联动](main-workbench.md)** | **左侧双层轻导航 + 中栏双密度对话中心 + 单行极简 `PromptBar` 与 Manus 三态停靠 + 移动 100% 同构** | Apple / Dia / Arc + **Meta Muse Win11 / iOS**（左 `48px` 轨 + `216px` 列表 & 移动底 5-Tab 胶囊、单行 `+ ... 🎙` 输入条、轻问轻答呼吸）· Codex / ChatGPT 2026-12 & T3 Code（中 `680px` 与双控顶栏）· Manus 2.0（底栏三态停靠） | `J1`–`J4` · [三栏空间守恒与 48px 共齐顶栏基线](main-workbench.md#1-三栏空间守恒与-48px-共齐顶栏基线) · [左侧双层轻导航](main-workbench.md#2-区-1--左侧双层轻导航48px-图标轨--216px-轻列表栏) · [底栏减法与 Manus 三态流转](main-workbench.md#4-底部指令中心极致减法与-manus-20-三态无缝流转) |
| **[上下文浮窗与右侧多内容工作台](right-workbench-context.md)** | **中栏顶栏 Context Window 浮窗（含官方源图标）+ Craft 3.7.4 右侧 5 类一等公民工作台（含 `@container` 窄宽自适）** | Codex / T3 Code 2026-12（右上角圆环与上下文拆解）· **Meta Muse**（官方源图标任务记录）· Craft 3.7.4（纯文字 `plain` 页签与冷润纸面）· Manus 2.0（人类可读实况电脑视图） | `J1`–`J4` · [Context Window 协作与上下文浮窗](right-workbench-context.md#1-context-window-协作与上下文浮窗codex--t3-code--muse-源标对标) · [右侧多内容工作台](right-workbench-context.md#2-craft-374-风格右侧多内容工作台5-类一等公民容器) |
| **[高保真离线主窗口交互原型](../prototypes/main-workbench.html)** | **首个完整主窗口可交互体验验证页** | 默认锁定 `#S1–#S4 = AAAA` + Muse 双端同构、亮/暗双态、减弱动效、源标静默、`1280 / 728 / 390` 全宽验证 | 离线直开与 `verify-prototype.mjs` 自动化门禁 |

### 1.2 参考采集、Meta Muse 取舍边界与 `@2x` 校准基线

本套规范基于 `/tmp/silan-refs-s5/INDEX.md`（复用阶段 1–4 全部四区实拍 + 13 张 2026 H2–Q4 T3 Code / Codex / Manus 2.0 一手实拍）、4 张 Phase A `@2x` 校准图（`/tmp/silan-replicas-s5/replica-01..04.png`），并融合 **Meta Muse Windows 11 桌面亮/暗态、折叠屏双栏、极简权限引导及 Lev 提供的 iOS 移动端实机截屏**（`/tmp/silan-refs-muse/*`），明确划定吸收项与护城河拒绝项：

| 对比维度 | 从 Meta Muse 精准吸收的 4 项精华 | Silan 明确拒绝与守住的核心护城河 |
| :--- | :--- | :--- |
| **底部输入区** | 静息单行极轻胶囊（`+   继续告诉 Silan……   🎙`），零底栏三连下拉负担，低频控件收入 `+` 浮层 | 保留与 `LiveActivityBar` 连续 `R20` 一体外壳（零双尖耳）及 Manus 2.0 原地展开 → 一键停靠右侧实况视图 |
| **双端导航架构** | 桌面最左 `48px` 极细 5-Tab 图标轨 + 可折叠 `216px` 列表（置顶「主对话」+ 支线与空间 + 轻已连通道）与移动 `390px` 底部 5-Tab 悬浮胶囊 100% 同构 | 严守冷润矿物中性 `#EFF2F5` / `#111214` + 零 `backdrop-filter: blur()` 假液态玻璃；支线与空间天然承载 Silan 隔离权限边界与个人记忆共享 |
| **对话双密度与源标** | 轻问轻答采用短平快清爽对话气泡；任务记录与已连服务采用克制 `16px` 真实官方源图标一眼可辨 | 拒绝拟人吉祥物头像与聊天贴纸；深度任务保持 `0px` 左轴无框思考链、两行诚实回执与唯一霁青蓝 6 档改期确认卡；源图标零写死、缺失静默返回 `null` |
| **权限与工作台深度** | 一眼看清正在连接的服务与任务记录 | **绝不妥协为 Muse 式全局「允许使用电脑 / 允许访问文件」一刀切开关**；死守本地优先、按目录显式有限期/直到撤销托付、四分控制（停止/撤权/撤回/彻底遗忘）与 Craft 3.7.4 右侧 5 类冷润工作台 |

---

## 2. 七层 `application` 装配契约与真源同步矩阵

### 2.1 `87db37b` 真源 Token 精准同步表（严禁引用旧版漂移色值）

所有页面样式必须 100% 消费 [`packages/ui/src/foundation/tokens.css`](../../../packages/ui/src/foundation/tokens.css)（`231` Tokens，`399eae5` 精修版），严禁硬编码颜色、圆角或回退至早期初版色值：

| 语义角色 Token | 亮色真源值 | 暗色真源值 | 主窗口精确落位与收口说明 |
| :--- | :--- | :--- | :--- |
| `--color-bg-app` | `#EFF2F5` | `#111214` | 最左 `48px` 极细图标轨与可折叠 `216px` 轻列表栏底面 |
| `--color-bg-canvas` | `#FFFFFF` | `#17181B` | 中栏双密度对话画布、右侧 Craft 3.7.4 冷润工作面底面（**零暖壁纸**） |
| `--color-bg-subtle` | `#F7F8FA` | `#1E2024` | 收起态 `LiveActivityBar` 唇条、轻问轻答极淡短回复胶囊（按需）、回执卡、权限内框、亮态浏览器提示条 |
| `--color-bg-user-bubble` | **`#E6F2FC`**（`15.94:1` AAA） | **`#1B2E3D`**（`12.58:1` AAA） | 用户消息气泡（配 `--radius-bubble: 18px`，零描边；`399eae5` 精修真源） |
| `--color-bg-elevated` | `#FFFFFF` | `#26282D` | Level 1–3 浮起面：`ApprovalCard`、单行胶囊 `PromptBar`、`+` 轻浮层、Context Window 浮窗、移动底部 5-Tab 悬浮胶囊、内嵌 `SurfaceSpec`、**暗态浏览器外部网页提示条** |
| `--color-bg-input` / `--color-bg-embedded-card` | `#FFFFFF` / `#F7F8FA` | `#191B1F` / `#1E2024` | 列表胶囊搜索框底面与内嵌微卡片底（配 `--color-border-embedded-card`：亮 `0.055` / 暗 `0.05`） |
| `--color-border-hairline` / `--color-border-strong` | `rgba(20, 22, 25, 0.08)` / `0.16` | **`rgba(242, 243, 246, 0.055)`** / **`0.11`** | 全站 `@2x` 真 `0.5px` 物理发丝线（`399eae5` 柔化暗态白线，消除暗底发灰感） |
| `--color-border-specular` / `-strong` | `rgba(255, 255, 255, 0.70)` / `0.85` | **`rgba(255, 255, 255, 0.045)`** / **`0.07`** | 暗态 Level 1–3 单源 `0.5px` 顶高光（配合 `--shadow-dock-drop-*` / `--shadow-dock-ring*` 防双高光暴晒） |
| `--color-accent-solid` / `--color-accent-text` | `#1D689E` / `#175B8C` | `#226DA3` / `#6BB5EB` | **严格 95 / 4 / 1 单焦点**：仅用于当前激活确认卡主钮、运行态 `6px` 圆点、原件直达链接与键盘焦点环 |
| `--color-warning-solid` / `--color-warning-text` | `#A66000` / `#8C5000` | `#D8982E` / `#F0B454` | 待确认点、高占比上下文警戒（`≥ 80%`）、C3 撤权眉标与「收回权限」轻字、浏览器外部网页柔和琥珀图标/字 |

### 2.2 七层依赖与 `FE-W1a` / `@silan/ui` 生产装配边界（面向 `FE-W2`）

遵循 [`docs/design/ui-manifest.json`](../ui-manifest.json) 的 `layers.application` 允许依赖矩阵（`["foundation", "brand", "components", "ai", "patterns"]`）：

| 装配职责 | 归属模块（`FE-W2` 生产实现） | 严禁越界行为 |
| :--- | :--- | :--- |
| **路由、5-Tab 视图切换、主对话/支线分流与窗口布局持久态** | `apps/web/src/workbench/`（消费 `useSyncExternalStore` 订阅本地视图状态） | 严禁把侧栏/页签全局布局状态或路由塞进 `packages/ui` |
| **对话流、审批锁态、409 冲突、断连观察与离线回执真相** | `apps/web/src/state/`（`FE-W1a` 已落地的 9 规则纯 TS `ThreadStateLedger` + `@silan/contracts` `C-1..C-5`） | 严禁在页面或 UI 组件内维护第二套漂移状态机，严禁断连触发 `/stop`，严禁 `OutcomeUnknown` 放行重放 |
| **品牌标识与通用控件呈现** | `@silan/ui/brand`（`SilanLogo`）、`@silan/ui/components`（22 个已导出基础组件） | **严禁 `application` 绕过公开出口直连 `packages/ui/src/primitives` 或裸导 `@base-ui/react` / `lucide-react` / `motion`**（Gate v2 静态硬禁止） |
| **智能体流与实时底栏呈现** | `@silan/ui/ai`（12 个已导出智能体组件：`MessageTurn`、`AgentProse`、`ThinkingChain`、`ToolProgress`、`PromptBar`、`HonestReceipt`、`PyramidReport`、`ApprovalCard`、`LiveActivityBar`、`ArtifactRefCard`、`TakeoverBanner`、`AiSourceIcon`） | 严禁在日常卡片/浮窗投影 `knownCostUsd` / `budgetCapDisplay`，严禁写死外部服务图标映射表或给缺失源图标画回退占位 |
| **跨组件协作模式呈现** | `@silan/ui/patterns`（随 `FE-W1d` 落地：共写交接与 409 原位双栏对照、托付生命周期与 C3 撤权/四分控制、离页多入口同步与停靠壳、跨设备接续与已授权设备清单） | 严禁把模式内回调替换成内部隐式网络请求；一切持久化与 `/resume` 均由 `application` 显式派发 |

---

## 3. 全窗口跨区硬不变量（零豁免检查项）

1. **95 / 4 / 1 单焦点霁青蓝铁律**：主窗口全屏任一瞬间，霁青蓝实底（`--color-accent-solid`）仅限当前唯一核心决策焦点（如当前激活的 `ApprovalCard` 主确认胶囊）；Context Window 浮窗内的「收回权限」用中性或柔和琥珀纯字（绝不染霁青蓝），右侧工作台底栏的「查看历史」用次级中性文字（`--color-text-secondary`），左栏常规导航激活项保持中性胶囊（`--color-fill-active`），杜绝满屏蓝按钮与蓝链接互相抢戏。
2. **绝对视觉红线**：零暖米/暖黄壁纸、零 `backdrop-filter: blur()` 与 `filter: blur()` 假毛玻璃（含移动端悬浮胶囊与底部 5-Tab，全用纯实底 + `0.5px` 发丝边 + 暗态单源顶高光）、零小三角弹窗、零正文蓝色竖线归属标示、零四重彩底红绿灯胶囊、零大号旋转圈、零 `100vh/dvh/svh/lvh` 视口硬高单位。
3. **日常零模型运行费用打扰**：左栏线程行、中栏对话流、Context Window 浮窗、底部 `LiveActivityBar` 与右侧工作台 5 类页签**一律不展示模型运行花费或单次运行额度数字**（费用账本独立收于「设置 → 用量与治理」）；仅业务本体金额（如花材核价 `¥240.00 / ¥375.00`、卡 4 不可逆采购单 `¥1,480.00`）如实呈现。
4. **源图标零写死、缺失静默隐去（`null`）**：贯穿已连通道、对话步骤节点、回执卡片、Context Window 浮窗任务/服务行与右侧「文件」页签，真实缓存源图标克制渲染于 `16×16px`（微芯片 `14×14px`）；缺失或加载失败直接静默隐去，相邻文字自然左齐、零灰地球/通用细线占位。
5. **通用个人用户零开发者偏见**：全窗口空间命名、主对话与支线分流、上下文浮窗文案、设备与授权提示、右侧实况电脑视图均以所有个人用户一眼读懂的日常中文表达，绝不硬编码开发工具枚举，绝不默认将普通用户扔进黑框终端。
6. **`0ms` 即时响应、容器查询护底与三端响应（`1280 / 728 / 390`）**：停止任务、撤权锁死、多入口审批同步、Craft `plain` 页签切换与键盘焦点转移均 **`0ms`** 响应；右侧工作台启用 `@container (max-width: 460px)` 保护 `340px` 窄拖宽下的 `409` 冲突自动单列堆叠；开启 `prefers-reduced-motion: reduce` 时关闭所有位移/缩放与 `6px` 呼吸循环；三端零横向溢出、移动端触控热区 `≥ 44×44px` 且输入字号 `16px`。

---

## 4. 已锁定决策记录（2026-12-25 Lev 已锁定 `#S1–#S4 = A / A / A / A` + Meta Muse 融合）

以下 **4 项页面与工作台级关键设计分岔** 已由 **Lev 于 2026-12-25 正式定稿锁定为全部采用选项 A（`A / A / A / A`）**，并同步锁定融合 **Meta Muse 4 项轻盈双端同构升级**；备选 B 全部退役（离线原型 [`main-workbench.html`](../prototypes/main-workbench.html) 默认锁定 `AAAA` + Muse 融合态，并保留历史 B 档对照开关供留档复核）：

| 编号 | 页面 / 工作台级决策项 | 已锁定结论（2026-12-25 Lev 已锁定） | 已退役 / 不采用备选 | 影响范围 |
| :--- | :--- | :--- | :--- | :--- |
| **`#S1`** | **右侧工作台在进入普通/新对话时的默认初态** | **选项 A · 静息默认收起，按需平滑展开（已锁定）**：新对话或日常轻问答时默认收起，让 `680px` 中栏左右充裕呼吸；点击顶栏 `PanelRight`、回执「打开原件」或底栏「停靠右侧」时以 `240ms --ease-out` 展开，并在当前会话内记住用户手动开启态 | ~~选项 B · 桌面宽屏（`≥ 1280px`）默认常开三栏~~（已退役，不采用） | 主窗口默认视觉宁静度与留白节奏 |
| **`#S2`** | **右侧工作台 5 类一等公民内容的顶栏页签模型** | **选项 A · 自由多页签动态并存 + MRU 关闭回退（已锁定）**：Craft `plain` 页签条直接排列当前打开的具体实例（如 `核价单` / `比价矩阵` / `青禾花艺` / `实况`），前置 `13px` 轻类型标、`+` 按需新增任意类型、溢出收进下拉列表，关闭当前页签优先回到上次查看项（MRU） | ~~选项 B · 固定 5 类频道槽（笔记 / 成果 / 文件 / 浏览器 / 实况）~~（已退役，不采用） | 右侧多内容工作台切换效率与同类多开 |
| **`#S3`** | **中栏顶栏右上角 Context Window 触发钮静息形态** | **选项 A · 极简 `16px` 单色进度圆环（已锁定）**：常态零文字噪点、仅呈 `16×16px` 细环（悬停 Tooltip 读出精确百分比）；当上下文达到警戒阈值（`≥ 80%`）时自动温和转琥珀并浮现轻数字（如 `84%`），提示整理延续 | ~~选项 B · 常驻「`15px` 圆环 + `38%` 轻数字」~~（已退役，不采用） | 中栏顶栏极简度与高占比提醒 |
| **`#S4`** | **右侧「实况电脑 / 终端」视图的默认呈现层级** | **选项 A · 人类可读「步骤实况 + 可视化画面」为主，`原始终端` 按需切换/底部默认折叠（已锁定）**：普通用户停靠后直见清晰画面、自然语言步骤与 `接管控制 / 暂停 / 放回底栏`；专业用户按需切 `原始终端` 或展开底部只读日志流 | ~~选项 B · 上下双分屏同时默认展示可视化实况与原始终端日志~~（已退役，不采用） | 全个人用户可读性与零开发者偏见 |
| **Muse 融合** | **桌面与移动端轻盈感同构升级（选项 1）** | **已锁定 4 项精华融合**：① 底栏单行极轻胶囊 `PromptBar`（`+ ... 🎙`，去三连下拉入 `+` 浮层）；② 桌面 `48px` 极细 5-Tab 图标轨 + 可折叠 `216px` 列表（主对话 + 支线与空间 + 轻已连通道）与移动 `390px` 底部 5-Tab 悬浮胶囊 100% 同构；③ 对话区轻问轻答 vs 深度任务双密度呼吸；④ 官方源图标（零写死静默隐去）+ 完整守住 Silan 本地优先、四分控制与 Craft/Manus 工作台护城河 | ~~全盘照搬 Muse 界面 / 引入全局一刀切权限开关或假毛玻璃~~（已退役，不采用） | 桌面 + 移动全端第一眼轻盈感与长期深度共存 |
