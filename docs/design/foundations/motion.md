# Silan 基础规范 · 动效（Motion）

[设计系统](../DESIGN_SYSTEM.md) · [颜色规范](color.md) · [字体规范](typography.md) · [间距与布局](spacing-layout.md) · [形状与层次](shape-elevation.md) · [图标体系](iconography.md) · [文案与语气](voice-copy.md) · [产品方向](../../PRODUCT_DIRECTION.md) · [品牌规范](../../brand/BRAND_GUIDELINES.md)

> **核心结论（置顶 · 2026-12-25 Lev 已锁定决策 #5 = A / #6 = A；仅文档与离线样张，零依赖、零运行时代码）**
> 1. **动效气质：平静、利落、物理可信、随时可中断**。动效只服务三件事——交代空间来去、确认状态切换、安静传达正在推进；不承担这三项职责的动画一律删掉，拒绝营销页表演感与一切炫技式「AI 魔法特效」。
> 2. **四档时长阶梯 + 强制 `0ms` 即时响应白名单**：微反馈 **`100ms`**（`80–120ms`）、展开/下拉/浮层 **`160ms`**（`150–200ms`，退场快于入场 `120ms`）、面板/抽屉/弹出卡 **`240ms`**（`220–280ms`，退场 `180ms`）、全站交互上限 **`≤ 360ms`**；同时硬性锁定 **`0ms` 白名单**——打字与光标、页签内容切换、侧栏悬停高亮入场、键盘焦点跳转，以及**紧急停止 / 撤权 / 撤回**指令反馈必须零延迟响应。
> 3. **高刷物理纪律（`60–240 Hz`）与合成器属性白名单**：严守 [研发与验收 §0](../../DEV_WORKFLOW.md#0-global-architectural-elegance-standard-lev-mandate-2026-12-21)，所有脚本驱动动效必须基于 `requestAnimationFrame` 真实时间差（`dt` 钳位 `≤ 50ms`）或解析弹簧方程计算，**严禁按帧计数硬编码步进**；仅允许动画 GPU 合成属性（`transform`、`opacity` 等），严禁动画 `width / height / top / left / margin / padding` 触发回流抖动。
> 4. **AI 运行态静谧纪律与强制 `prefers-reduced-motion: reduce` 降级**：严禁大号旋转圆环、跳动三点波浪、霓虹流光边框、呼吸彩球与 `filter: blur()` 糊字入场；运行态仅保留 **1 枚 `6px` 霁青蓝圆点（`--color-accent-solid`）极轻纯透明度呼吸** 与克制清晰的流式文字落纸。开启减弱动态效果时，全部位移动画、缩放与连续呼吸立即降级为静止状态或 `≤ 100ms` 纯透明度切换，关键状态通过清晰文字与图标始终可读。
> 5. **已锁定未来动效实现选型边界（决策 #6 = A · 仅文档锁定方向，暂不安装依赖）**：约 **85%** 常规动效以**零依赖原生 CSS Transitions + `linear()` + Web Animations API** 完成；仅在阶段 `2–4` 需要手势跟手抽屉、跨布局平滑共享指示条或复杂卸载退场时，经 `packages/ui/src/primitives` 薄端口按需评估引入 **`motion`（MIT，`v15.0.3`）**；明确排除非宽松许可的 GSAP 与装饰型 Lottie（备选「100% 纯原生零动效库」已退役）。

---

## 1. 参考拆解与跨系统横向对照

基于 `/tmp/silan-refs/` 四区实拍（`01–30`）与 `/tmp/silan-refs-1b-mc/` 一手采集（`2026-12-25`：Apple HIG Motion `2025-09-09` & Accessibility / SwiftUI Springs、Linear 2026 线上实测 CSS、Fluent 2 `@fluentui/tokens`、IBM Carbon W3C 2025.10 Token 与 Material 3 规范）：

### 1.1 成熟设计系统动效规律对照

| 参考体系 | 一手实测核心参数 | 值得吸收的设计本质 | Silan 的克制取舍 |
| :--- | :--- | :--- | :--- |
| **Apple HIG Motion & SwiftUI Springs** | `.smooth(duration: 0.5, extraBounce: 0)` / `.snappy`（微弹）/ `.bouncy`；HIG 强调「简短精确」「高频操作不加动效」「允许随时取消」「Reduce Motion 以淡入淡出替代 X/Y/Z 位移」 | 动效是连续物理空间的延伸，不是阻断人手的过场动画；必须完全可中断 | 吸收临界阻尼平滑收尾、高频操作零干扰与 Reduce Motion 交叉淡化铁律；**禁用 `.bouncy` 玩乐式大回弹** |
| **Linear 2026（线上 CSS 实测）** | `--speed-highlightFadeIn: 0s`、`--speed-highlightFadeOut: 150ms`、`--speed-quickTransition: 100ms`、`--speed-regularTransition: 250ms`、`--ease-out-quart: cubic-bezier(.165,.84,.44,1)` | **极速入场、温和退尾**：指针滑过列表项 `0ms` 即刻亮起，移开 `120–150ms` 轻柔消散，手感像原生桌面一样跟手 | 全盘吸收「高亮入场 `0ms` + 离场 `120ms`」与 `100–240ms` 紧凑节奏 |
| **Material 3** | `short: 50–200ms`、`medium: 250–400ms`；`standard (0.2, 0, 0, 1)`、`standard-decelerate (0, 0, 0, 1)`、`standard-accelerate (0.3, 0, 1, 1)` | 入场（减速）与退场（加速）曲线职责分离，退出比进入更果断 | 吸收 `cubic-bezier(0.2, 0, 0, 1)` 作为屏内状态切换标准曲线；舍弃 `400–1000ms` 慢速长过场 |
| **Fluent 2（`@fluentui/tokens`）** | `50 / 100 / 150 / 200 / 250 / 300 / 400 / 500ms`；`curveDecelerateMax (0.1,0.9,0.2,1)`、`curveAccelerateMid (1,0,1,1)` | 极快启动加速度（头 20% 时间走完大部分路程），消除桌面端「发粘」感 | 吸收强初速减速曲线，将默认桌面交互压在 `≤ 240ms` |
| **IBM Carbon（W3C 2025.10）** | `fast-01: 70ms`、`fast-02: 110ms`、`moderate-01: 150ms`、`moderate-02: 240ms`；区分 Productive 与 Expressive 两套节奏 | 日常工具坚持 **Productive 生产力节奏**，把 Expressive 留给营销展示 | Silan 属于长期日用的个人工作桌面，全站锁在 **Productive 区间**，零营销慢镜头 |

### 1.2 四区动效分工（延续阶段 `1a` / `1b` 严格四区边界）

| 界面区域 | 动效气质锚点 | 核心动作与节奏 | 严禁越界项 |
| :--- | :--- | :--- | :--- |
| **左侧边栏（Apple / Dia / Arc）** | 零延迟跟手、静默退后 | 列表悬停亮起 **`0ms`**、离开 **`120ms`**；侧栏收折/展开 **`240ms`** 减速滑移（窄屏抽屉入 `240ms` / 出 `180ms`） | 严禁每个导航项悬停放大弹跳或加彩色流光 |
| **中间对话流（Codex / ChatGPT）** | 文本稳重、过程可折可展 | 无框思考链与审批卡 `Details` 展开 **`160ms`**（Grid 行高过渡 + `14px` 箭头平滑旋转 `90°`）；审批/确认卡出现 **`200ms`**（纯透明 + 极轻 `6px` 上浮落位）；发送/停止键按压 **`100ms`** | 严禁每段回复整块滑入回弹；严禁审批卡抖动或闪烁催促 |
| **右侧成果区（Craft 3.7.4）** | 纸面安静、切换利落 | 顶部纯文字页签内容切换 **`0ms`**（底部/选态过渡 `120ms`）；子卡片悬停微抬阴影/背景 **`120ms`**；右侧成果面板展开/收起 **`240ms`** | 严禁写作编辑时出现任何周边干扰动效或花哨翻转卡片 |
| **弹出卡片 & 实时状态（Manus）** | 锚定弹出、单点呼吸 | 弹出卡片从触发点微缩展开 **`180ms`**（`scale(0.97) translateY(4px) → 1`），关闭 **`120ms`** 迅速收走；底托实时唇条仅保留 **`6px` 霁青蓝单点呼吸（`2200ms`）**，完成时 **`160ms`** 静默淡换绿勾 `✓` | 严禁级联弹出多层卡片；严禁用毛玻璃模糊动画或霓虹加载条 |

---

## 2. 时长阶梯、强制 `0ms` 白名单与缓动曲线 Token

### 2.1 时长 Token 体系（Duration Scale）

所有交互严格遵循**「退场快于入场（约 70%–75%）」**与**「短距短时、长距微增，上限不超 360ms」**两条铁律：

| 语义 Token | 精确取值 | 区间定位 | 典型适用场景 | 退场配对 |
| :--- | :--- | :--- | :--- | :--- |
| **`--duration-instant`** | **`0ms`** | **强制即时（零过渡）** | 见 2.2 节强制 `0ms` 白名单（打字、紧急停止/撤权、页签内容、列表悬停入场、键盘焦点） | `0ms` |
| **`--duration-micro`** | **`100ms`** | 瞬态微反馈（`80–120ms`） | 按钮按压回弹（`scale(0.98)`）、悬停离场淡出（`120ms`）、开关/复选框状态翻转、图标灰度提亮、Tooltip 显隐 | `80–100ms` |
| **`--duration-fast`** | **`160ms`** | 控件展开与轻量浮层（`150–200ms`） | 思考链/工具明细折叠展开、`14px` 展开箭头旋转、下拉菜单与模型选择器入场（`160–180ms`）、状态微标切换、轻量 Toast 出现 | **`120ms`** |
| **`--duration-base`** | **`240ms`** | 面板、抽屉与核心卡片（`220–280ms`） | 左右侧栏收展、Manus 弹出详情卡（`200–220ms`）、审批确认卡浮现（`200ms`）、模态确认对话框入场、平板/移动端滑入抽屉（`240–260ms`） | **`180ms`** |
| **`--duration-slow`** | **`320ms`** | 大位移结构过渡上限（`≤ 360ms`） | 移动端全高底抽屉（Bottom Sheet）长距离滑入、大视口跨区视图显式切换（高频界面禁用） | **`220ms`** |
| **`--duration-pulse`** | **`2200ms`** | 唯一允许的静默环境循环 | 仅限 `6px` `--color-accent-solid` 运行态微点纯透明度轻呼吸（`prefers-reduced-motion: reduce` 下立即冻结为静止） | 终态 `160ms` 淡出 |

### 2.2 强制 `0ms` 即时响应白名单（绝不允许加延迟或缓动）

参考 Apple HIG「高频操作不加动效」与 Linear `--speed-highlightFadeIn: 0s`，以下 **6 类动作必须 `0ms` 立即落定**：

1. **输入与文本编辑**：打字上屏、拼音/输入法候选确认、光标移动、文本选区高亮、撤销/重做单步文字回退。
2. **高频悬停入场**：侧栏列表项、下拉菜单项、文件行指针移入时的 `--color-fill-hover` 底色切换（移出可留 `100–120ms` 轻淡出，避免快速扫过列表时画面拖影）。
3. **主内容页签切换**：右侧成果区页签、搜索筛选切换后的正文替换——人已经做出选择，内容直接呈现，不做无谓淡出再淡入的白屏空档。
4. **键盘焦点移动（`:focus-visible`）**：按 `Tab` 或方向键在按钮、列表与审批动作间跳转时，`2px` 霁青蓝焦点环即时跟随。
5. **安全与止损控制（停止 / 撤权 / 撤回）**：点击**停止（Stop）**、**撤权（Revoke）**、**撤回（Undo）**或**拒绝确认**瞬间，按钮状态与禁重放锁定必须 `0ms` 立即生效，绝不让用户等 `250ms` 动画播完才确认指令已送达。
6. **审批决定防双击锁死**：点击「同意本次」或「拒绝」后 `0ms` 进入已提交锁定态，杜绝动画期间二次误触。

### 2.3 缓动曲线与轻物理弹簧 Token（Easing & Spring Curves）

**严禁使用浏览器默认的 `ease` 或 `ease-in-out` 作为弹出/收起曲线**（起手偏肉、响应发迟）。全站统一以下 5 条语义曲线：

| 语义 Token | CSS 精确定义 | 物理特征与适用场景 |
| :--- | :--- | :--- |
| **`--ease-out`**（主力入场） | `cubic-bezier(0.16, 1, 0.3, 1)` | **极快起步 + 顺滑减速落位**：下拉菜单、Manus 弹出卡、审批卡、抽屉滑入、Toast 入场。首 20% 时长即过半程，零延迟感。 |
| **`--ease-in`**（果断退场） | `cubic-bezier(0.4, 0, 1, 1)` | **干净加速离场**：关闭浮层、收起抽屉、消失提示。迅速让出视线，不拖泥带水。 |
| **`--ease-standard`**（屏内变态） | `cubic-bezier(0.2, 0, 0, 1)` | **屏内起止标准曲线**：思考链展开/收起、箭头旋转、侧栏宽度切换、分段控制器底块滑移、开关翻转。 |
| **`--ease-spring-subtle`**（已锁定平滑回位 · #5 = A） | **已锁定默认（临界平滑，零过冲）**：`cubic-bezier(0.22, 1, 0.36, 1)`<br>*历史对照备选（已退役 · 微弹过冲 `< 1.8%`）*：`linear(0, 0.014, 0.055 2.4%, 0.214 5.5%, 0.67 13.7%, 0.875 19.6%, 0.967 24.4%, 1.007 29.2%, 1.016 33.8%, 1.011 41.2%, 1.002 54.4%, 1)` | 对应临界阻尼平滑参数：`duration ≈ 240ms`、阻尼比 `ζ = 1.0`（零过冲落位）。用于分段滑块与弹出卡稳重收敛，贴合 Codex / Linear 精密手感。 |
| **`--ease-linear`** | `linear` | **仅限**确定型进度条匀速推进与透明渐变线性映射，绝不用于位移或卡片出现。 |

```css
/* ── Silan Stage 1b 动效核心 CSS 变量契约 ── */
:root {
  --duration-instant: 0ms;
  --duration-micro: 100ms;
  --duration-fast: 160ms;
  --duration-base: 240ms;
  --duration-slow: 320ms;
  --duration-exit-fast: 120ms;
  --duration-exit-base: 180ms;
  --duration-pulse: 2200ms;

  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-in: cubic-bezier(0.4, 0, 1, 1);
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
  --ease-spring-subtle: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-linear: linear;
}
```

### 2.4 可中断性铁律（Always Interruptible）

- **状态切换优先用 CSS Transition / WAAPI 或物理弹簧状态机，而非锁死首尾的 `@keyframes`**：当用户打开下拉菜单或抽屉到一半立即点关闭，元素必须从当前实际位置/透明度平滑折返，**绝不闪回起点再播退出动画**。
- **动画期间永不阻断输入**：弹出或展开过程不锁定鼠标点击与键盘快捷键（如 `Esc` 立即关闭/停止）。

---

## 3. 高刷新率物理纪律（`60–240 Hz`）与 GPU 合成性能

遵循 [DEV_WORKFLOW.md §0](../../DEV_WORKFLOW.md#0-global-architectural-elegance-standard-lev-mandate-2026-12-21)「运动按 `requestAnimationFrame` 和真实时间计算并覆盖 `60–240 Hz`」：

### 3.1 真实时间驱动（禁止帧计数硬编码）

1. **所有 JS 驱动动效（弹簧物理、拖拽惯性、流式文字落纸、实时计时指示）必须以 `requestAnimationFrame` 回调传入的高精度时间戳计算真实耗时 `dt`**：
   ```ts
   // 正确：真实时间驱动 + 后台切页 dt 钳位，60 / 120 / 144 / 240 Hz 轨迹数学一致
   const dt = Math.min(Math.max((now - prevTime) / 1000, 0), 0.05);
   ```
2. **严禁帧步进写法**（如每帧 `pos += 4` 或 `value += (target - value) * 0.15` 未做时间指数校正）：在 `240 Hz` 显示器上速度会失真为 `60 Hz` 的 4 倍，而在掉帧设备上会拖慢发粘。
   - 若使用指数平滑阻尼（如跟手拖拽/滚动），必须写为帧率无关公式：`alpha = 1 - Math.exp(-lambda * dt)`。
   - 若使用弹簧物理，采用**解析闭合解**或**固定子步长 `h ≤ 1/240s` 的半隐式欧拉积分**，确保任意刷新率与 VRR（ProMotion 自适应刷新）下位置误差 `< 0.5px`。
3. **后台标签页静止节能**：`document.visibilityState === "hidden"` 或动效收敛至精度阈值（`|x - target| < 0.01 && |v| < 0.01`）时必须立即停止 `rAF` 循环，**空闲静默态保持 0 次 `rAF` 唤醒**。

### 3.2 GPU 合成器属性白名单与展开收起模式

| 分类 | 允许 / 禁止属性 | 工程原因与正确替代写法 |
| :--- | :--- | :--- |
| **✅ 优先动画（纯合成器线程）** | `transform`（`translate3d`, `scale`, `rotate`）、`opacity` | 不触发 Layout 与 Paint，即使主线程正在流式渲染长文档也能稳跑 `120–240 Hz` |
| **✅ 轻量局部可控（非高频大面积）** | `color`、`background-color`、`border-color`、`stroke`（单控件 `100–120ms`） | 仅作用于小按钮/列表项微状态，不带动周围文档重排 |
| **✅ 思考链 / 详情展开无回流抖动方案** | CSS Grid `grid-template-rows: 0fr → 1fr`（子容器 `overflow: hidden`）配合内部 `opacity` + `translateY(-4px → 0)` | 无需每帧读取 `scrollHeight` 强制同步回流，代码简洁且天然可中断 |
| **❌ 严格禁止动画（Layout Thrashing）** | `width`、`height`、`top`、`left`、`right`、`bottom`、`margin`、`padding`、`font-size`、`line-height`、`border-width` | 每帧触发布局重算，在长对话流与 `240 Hz` 屏必掉帧 |
| **❌ 严格禁止动画（重绘杀手与视觉违禁）** | `filter: blur(...)`、`backdrop-filter`、大面积 `box-shadow` 连续呼吸循环 | 破坏 Silan 零假玻璃与清晰字形红线，且在集成显卡/移动端能耗极高 |

> **`will-change` 使用铁律**：严禁在静态列表或大面积卡片上常驻 `will-change: transform, opacity`（会暴增显存占用并引起非 Retina 屏文字栅格化发虚）。标准 CSS Transition / WAAPI 在启动瞬间会自动提层、结束后自动销毁，仅对用户正在拖拽的手势容器临时声明并在 `pointerup` 后移除。

---

## 4. AI 运行态静谧动效纪律（Anti-Slop 红线）

Silan 是陪伴人长时间思考与写作的桌面，AI 正在工作时应当像**安静翻阅资料的搭档**，而不是舞台灯箱。

### 4.1 六种基础原子动效标准配方

| 原子动效 | 触发与目标 | 精确物理配方 | 关键视觉守则 |
| :--- | :--- | :--- | :--- |
| **1. 瞬态微反馈** | 按钮按压 / 列表离开 / 开关 | 按下 `transform: scale(0.98)`（`80ms --ease-out`）；列表悬停入 `0ms` / 出 `120ms` | 绝不放大凸起（禁止 `scale(1.04)` 浮夸悬停） |
| **2. 展开 / 收起（Disclosure）** | 思考链折叠、审批卡 `Details` | `grid-template-rows: 0fr ↔ 1fr`（`160ms --ease-standard`）+ 内部内容 `opacity 0→1` & `translateY(-4px→0)` + `14px` 箭头旋转 `0°→90°` | 折叠态完全无框无底色，展开后仍严守共轴对齐 |
| **3. 弹出卡 / 下拉菜单（Popover）** | 模型选择器、Manus 浮层卡 | 入：`180ms --ease-out`，`opacity: 0→1` + `transform: translateY(4px) scale(0.97) → none`（按锚点设 `transform-origin`）；出：`120ms --ease-in` | 微幅位移仅 `4px`、缩放仅 `3%`，绝不从屏幕外飞入 |
| **4. 侧栏 / 抽屉（Drawer）** | 移动端导航抽屉、右侧成果面板 | 入：`240ms --ease-out`，`transform: translateX(-100% → 0)` + 暗幕 `opacity: 0→1`；出：`180ms --ease-in` | 抽屉固定 `z: 40`、暗幕 `z: 39`；收起后彻底 `visibility: hidden` / `inert` |
| **5. 审批卡 / 模态提示浮现** | 托付确认卡、不可逆警告框 | 入：`200ms --ease-out`，`opacity: 0→1` + `transform: translateY(6px) scale(0.985) → none`；出：`140ms --ease-in` | 零红色晃动、零发光边框；出现后焦点规范落入，**不抢走正在打字的输入焦**（非模态内联审批卡） |
| **6. 运行态单点呼吸 & 流式落纸** | Manus 底托唇条 / 对话运行行 | **单点呼吸**：唯一 `6×6px` `--color-accent-solid` 实心圆点，`opacity: 0.35 ↔ 1.0`（`2200ms ease-in-out infinite`，零缩放、零外发光）；<br>**流式落纸**：按 `rAF` 真实时间平顺吐字（无 `blur`、无跳跃），若用户主动上滚阅读则立即释放贴底跟随，绝不强行抢滚 | 终态以 `160ms` 纯透明切换为静默绿勾 `✓` / 琥珀点 / 语义红图标，零庆祝特效 |

### 4.2 明确禁止的「AI 炫技动效」（Don't）

- **严禁**大号旋转圆环（Spinner）、跳动三点波浪、往复扫描流光条或整个对话块大面积骨架屏扫光。
- **严禁**围绕 Prompt Bar、审批卡或头像绘制旋转渐变边框、霓虹发光外晕或呼吸彩色玻璃球。
- **严禁**在流式文字上叠加 `filter: blur()` 模糊变清晰特效、逐字向上弹跳或闪烁方块终端光标。
- **严禁**在任务完成时播放撒花、缩放弹跳、整卡闪绿等游戏化庆祝动画。
- **严禁**在用户向上翻阅历史对话或手改原稿时强行自动滚回底部（智能贴底仅在用户本就位于底缘阈值 `≤ 24px` 时生效）。

---

## 5. 强制 `prefers-reduced-motion: reduce` 完整降级矩阵

无障碍不是把整个网站变成冷硬跳闪，而是遵循 Apple HIG Accessibility：**消除所有空间位移、缩放、旋转与连续循环，以干净的即时切换或极短（`≤ 100ms`）纯透明度过渡替代，并确保每个运行状态在不靠动效时也 100% 清晰可读。**

| 动效类别 | 标准模式（`no-preference`） | 减弱动态效果模式（`prefers-reduced-motion: reduce`） | 状态冗余保障（零信息丢失） |
| :--- | :--- | :--- | :--- |
| **按钮按压与微悬停** | 按下 `scale(0.98)` `80ms`；悬停离场 `120ms` | 取消 `scale` 缩放；仅保留即时 `0ms` 背景色/文字色阶变化 | 清晰面差与边框对比 |
| **思考链 / 详情展开收起** | Grid 行高 `160ms` + 位移 + 箭头旋转 `90°` | **即时 `0ms` 展开/收起**，箭头直接切换展开方向（无旋转动画） | `aria-expanded` + 清晰折叠文案 |
| **弹出卡 / 下拉菜单** | `180ms` 位移 `4px` + 缩放 `0.97→1` + 透明 | **取消位移与缩放**，降级为 `80ms` 纯 `opacity: 0 → 1` 淡现（退出 `0ms` 或 `60ms`） | `0.5px` 发丝边 + Level 3 阴影边界 |
| **侧栏 / 移动抽屉 / 模态框** | `240ms` 侧向滑入 + 暗幕淡现 | **取消滑移**，降级为 `100ms` 纯 `opacity` 淡现/淡出 | 清晰暗幕与焦点陷阱 |
| **运行态 `6px` 霁青蓝圆点** | `2200ms` 纯透明度轻呼吸（`0.35 ↔ 1.0`） | **完全停止呼吸循环**，锁定静止实心 `opacity: 1` 的 `6px` 霁青蓝圆点 | 始终伴随文字标签（`思考中` / `处理中`）与 `tabular-nums` 真实耗时 |
| **流式文字输出** | `rAF` 真实时间平顺分块落纸 | 直接整块干净追加（取消一切逐块淡入或过渡），保持清晰可读与低跳动 | `aria-live="polite"` 合理节流播报 |
| **确定型进度条** | `transform: scaleX(...)` `160ms` 线性平滑推进 | 即时按离散百分比更新宽度/比例，无流光或过渡 | 明确展示文字百分比或步骤数（如 `第 2 / 4 份`） |
| **强制 `0ms` 安全动作** | `0ms`（停止 / 撤权 / 撤回 / 打字 / 焦点） | 保持 **`0ms`** | 不变 |

```css
/* 全局系统级偏好与显式手动开关双轨兜底（供未来 packages/ui foundation 层落地） */
@media (prefers-reduced-motion: reduce) {
  :root:not([data-motion="full"]) {
    --duration-micro: 0ms;
    --duration-fast: 80ms;
    --duration-base: 100ms;
    --duration-slow: 100ms;
    --duration-exit-fast: 0ms;
    --duration-exit-base: 80ms;
    --duration-pulse: 0ms;
  }
}

[data-motion="reduced"] {
  --duration-micro: 0ms;
  --duration-fast: 80ms;
  --duration-base: 100ms;
  --duration-slow: 100ms;
  --duration-exit-fast: 0ms;
  --duration-exit-base: 80ms;
  --duration-pulse: 0ms;
}
```

---

## 6. Build vs. Adopt：未来动效实现选型评估（仅文档，不安装依赖）

> **工程红线声明**：本节仅作阶段 `1b` 纯文档技术评估，**不修改 `package.json`、不安装任何 npm 依赖、不向 `packages/ui` 写入代码**；实际工程选型待阶段 `2` 门禁从 v1 升级至 v2 并经 Lev 批准后生效。

| 实现层级 | 方案与实查许可（2026-12-25） | 覆盖比例与定位 | 优点与退出边界 |
| :--- | :--- | :--- | :--- |
| **主力默认（零依赖）** | **原生 CSS Transitions + CSS `linear()` + Grid 展开 + Web Animations API（WAAPI）** | **~85% 全站动效**：悬停、按压、展开收起、弹出卡显隐、抽屉滑移、6px 单点呼吸、焦点状态 | **0 KB 包体**；直接运行在浏览器合成器线程，高负载下稳跑 `120–240 Hz`；天然响应 `prefers-reduced-motion`；零外部供应链风险 |
| **按需补充（薄端口）** | **`motion`**（`motiondivision/motion` `v15.0.3` · 37.3k ★ · **MIT**，已查 `LICENSE.md` 原文） | **~15% 复杂交互**：移动端跟手拖拽抽屉（速度投射阻尼）、分段控制跨元素共享高亮滑块、复杂组件卸载退场编排 | 成熟稳定、支持原生 WAAPI 硬件加速与可中断弹簧；强制包裹在 `packages/ui/src/primitives` 薄端口后，**严禁**滥用于静态文本或每条消息节点；退出时仅换薄端口即可回退原生 WAAPI |
| **明确排除** | **GSAP**（非 OSI 专有许可）、**Lottie / Rive**（装饰性插画动画引擎）、**手写百行以上通用动画引擎** | 0% | 违反 Silan 宽松许可红线或背离克制生产力气质，且禁止自造通用动画框架 |

---

## 7. 样张验证与诚实边界

- **配套纯基础样张**：[`docs/design/prototypes/foundations-motion-copy.html`](../prototypes/foundations-motion-copy.html)（**动效实验室板块**：提供可点击试播的时长标尺、4 条曲线竞速对比轨、6 种原子动效实操沙盒、`0.25x` 慢放检查、一键 `prefers-reduced-motion` 开关、已锁定决策 `#5 = A` 极净平滑基线（保留原 B 档历史对照切换）以及实时 `rAF` FPS / 帧耗时读数；**不含任何三栏整页界面原型**）。
- **诚实环境边界**：当前无头 Linux Chromium 在 CI 中以固定软件时钟运行（约 60 Hz），可严格校验 `0ms` 白名单、真实时间 `dt` 算法、零布局抖动属性约束与 `prefers-reduced-motion` 降级逻辑；但 **120 Hz ProMotion（macOS / iPadOS）与 240 Hz 高刷外接屏**上的实机顺滑度、以及真实触控板跟手阻尼，需在阶段 `2–5` 真机目视与实操复核。

---

## 8. 决策记录（2026-12-25 Lev 已锁定 #5 = A / #6 = A）

| 编号 | 决策项 | 已锁定结论 | 精确落位与已退役备选 |
| :--- | :--- | :--- | :--- |
| **#5** | **整体动效手感与流式落纸倾向** | **选项 A · 极净平滑（已锁定）** | 弹出卡、抽屉与切换统一采用无过冲平滑减速（`--ease-out` / `--ease-standard` / `--ease-spring-subtle: cubic-bezier(0.22, 1, 0.36, 1)`），流式文字平顺落纸无模糊无残影；备选 B（微润轻弹 `.snappy` `< 1.8%`）已退役 |
| **#6** | **未来工程动效技术栈边界（暂不安装依赖）** | **选项 A · 原生 CSS / WAAPI 主力（85%）+ 按需薄端口 `motion`（MIT，15%）（已锁定）** | 常规动效零依赖，仅对手势拖拽抽屉、共享指示条与退场编排经 `packages/ui/src/primitives` 薄端口按需评估引入 `motion`（MIT，v15.0.3）；备选 B（100% 纯原生零动效库）已退役 |
