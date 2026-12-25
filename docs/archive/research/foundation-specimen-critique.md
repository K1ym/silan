# Silan 设计基础规范页（Foundation Specimen）一比一设计评审

> **已归档（2026-12-25）**：本评审针对已归档的早期样张 [foundation-specimen-rejected.html](../design/prototypes/foundation-specimen-rejected.html)。文中关于暖纸底色与 2px 钴蓝边注线的早期建议已被阶段 `1a` 弃用；暗色单调性、半透叠加、字重封堵与排版细节已吸收至现行规范，详见 [设计系统](../../design/DESIGN_SYSTEM.md)、[颜色规范](../../design/foundations/color.md) 与 [字体规范](../../design/foundations/typography.md)。

> **评审对象**：[`docs/design/prototypes/foundation-specimen.html`](../design/prototypes/foundation-specimen-rejected.html)（含亮/暗 × 暖纸/素瓷四模式与底部三栏组合切片）  
> **对标基准**：Claude（`claude.com` 实测 + 对话界面公开资料）、Linear（`linear.app` 首页/内嵌 App UI/Changelog 实测）、Apple（macOS HIG 官方文档与官网实测）、Radix Colors（`radix-ui.com/colors` 实测），辅以 ChatGPT、Raycast、Things、Notion 对比。  
> **依据标注说明**：`[实测]` = 本机无头 Chromium 直接渲染测量 DOM / CSS 变量 / OKLCH / WCAG 与截图标尺；`[官方文档]` = Apple HIG / Radix / Lucide 官方公开文档与规范；`[经验推断]` = 基于成熟产品公开拆解与长期使用经验，受限于登录墙/反爬未在本机直接测得实时 DOM。

---

## ① 一句话总判断

**理念与克制方向站对了 80%，但像素级工艺、色彩数学与微材质只做到 55 分——放在 Claude 和 Linear 旁边会「一眼输」，核心输在暗色语义 Token 碰撞致交互态失效、中性色阶单调性断裂、16px 图标实际细至 1.0px、焦点蓝框与扁平控件的「前端组件库感」、三栏挤压失衡，以及去 Logo 后缺乏 Silan 独有的「人机共写工作现场」视觉签名。**

---

## ② 按严重程度排序的 Top 10 缺陷

### 1. [P0] 暗色语义 Token 碰撞致交互态「消失」，且 12 档中性色在 4 套主题中全部单调性断裂

- **问题**：
  1. **暗色 `--bg-surface` 与 `--bg-subtle` 均映射到 `--neutral-3`（`#21201C`）**，触发 4 处显性故障：① 暗色次要按钮 `.btn-secondary` 默认态与悬停态背景**完全同色（`ΔL = 0.000`）**；② 暗色空置对话输入区中禁用发送按钮（`--bg-subtle`）**彻底隐没进输入区背景（`--bg-surface`）**，只剩悬空暗灰箭头；③ 暗色用户气泡与浮起面板同色，层级粘连；④ 暗色浮层菜单（`#282622`）悬停项背景**反向变暗**到 `#21201C`。
  2. **四套主题 `--neutral-6` 全部反转阶梯**：亮暖纸 4→5→6 档 OKLCH 明度 `L = 0.910 → 0.877 → 0.913`（`#E5E2DA` 比 4/5 档都亮）；亮素瓷 `L = 0.918 → 0.888 → 0.927`；暗暖纸 `L = 0.278 → 0.315 → 0.273`（`#292723` 在 12 色色带中间砸出明显暗坑）；暗素瓷 `L = 0.277 → 0.317 → 0.273`。
  3. **暗色实心按钮悬停反馈过弱**：`--accent-solid`（`#3A6DBF`, `L=0.541`）→ hover（`#4074C6`, `L=0.564`）仅 `ΔL = +0.023`（不及亮色 `-0.054` 的一半）；危险按钮仅 `+0.022`，暗色矩阵中默认与悬停肉眼难辨。
- **对标做法**：
  - Radix Colors `sand` 实测 1–12 档严格单调（`#fdfdfc → #f9f9f8 → #f1f0ef → #e9e8e6 → #e2e1de → #dad9d6 → #cfceca`），并配套独立 Alpha 色阶（`--sand-a3: #20100010`、`--sand-a6: #19130029`）保证跨背景层叠加时方向永不反转。
  - Linear 实测以半透叠加做交互态与边框（`--color-border-translucent: #0000000d`、暗色选中项 `rgba(255,255,255,0.05)`）；Claude 实测 21 档灰阶（`#ffffff → #141413`）严格单调，窗框与细线用 `#1414130f`（6% 透明）。
- **建议数值**：
  - 修复 12 档单调色阶（亮暖纸 `4:#EAE7DF / 5:#E2DED5 / 6:#DAD5CB / 7:#CBC6BC`；暗暖纸 `4:#272623 / 5:#2F2E2A / 6:#373531 / 7:#45433E`）。
  - 为边框和轻悬停引入独立 Alpha 语义 Token：亮色 `--border-hairline: rgba(29,28,25,0.07)`、`--bg-subtle: rgba(29,28,25,0.045)`、`--bg-subtle-hover: rgba(29,28,25,0.08)`；暗色 `--bg-surface: #21201D`、`--border-hairline: rgba(255,252,245,0.07)`、`--bg-subtle: rgba(255,252,245,0.055)`、`--bg-subtle-hover: rgba(255,252,245,0.095)`，彻底解绑 `--bg-surface` 与 `--bg-subtle`。
  - 暗色实心按钮悬停增幅提到 `ΔL ≈ +0.045`：`--accent-solid-hover: #4A7FD1`、`--status-danger-solid-hover: #D64E45`。
- **依据类型**：`[实测]`（Silan DOM/OKLCH 计算 + Radix Colors / Linear / Claude 实测）。

---

### 2. [P0] 组合切片三栏比例挤压、左头像侵占 34px 阅读列且去框微标变形

- **问题**：
  1. 在 1280px 视口（切片外框实测 `1056px`）下，左栏 `260px` + 右面板 `380px` 后，主对话栏仅剩 **`415px`**；减去两侧 `32px` 内边距，正文总宽仅 **`351px`**（用户气泡 `294.8px` 折成 4 行方块，助手正文被头像挤至 **`317px`**），核心对话区沦为夹缝窄条。
  2. 助手消息左侧固定挂 `22px` 头像 + `12px` 间距，白白切走整列 `34px` 阅读宽度；而底部的「思考中」药丸紧贴左缘 `0px`，思考结束切正文时文字突兀右跳 `34px`。
  3. 剥离圆角方框（squircle）的 `#silan-mark-mono` 剪影在 `16–18px` 尺寸下失去 Ring-0 Canon C-B 的边界裁切语义，视觉上退化为**一团不规则蓝块/碎石**，严重拉低整体精致度。
  4. 默认隐藏的 `.msg-meta-bar`（`min-height: 24px` + `gap: 6px`）叠加容器 `gap: 24px`，在消息之间留下 **`54px`** 的空洞断层。
- **对标做法**：
  - Claude 与 ChatGPT 对话界面均**不在正文左侧设置常驻头像栏**，让回复占满阅读列宽；三栏工作态（侧栏 + 对话 + Artifacts/Canvas）下默认收缩或折叠左侧栏，确保中栏有效阅读宽 ≥ `460–540px`。
  - Linear 实测工作区侧栏更紧致（`220–240px`），主工作面保持宽阔呼吸感。
- **建议数值**：
  - 移除 `.msg-assistant-row` 左侧 `34px` 头像列，正文与输入区左缘对齐（`0px` 缩进）；品牌标保留完整 `rx="22%"` 微缩方框仅出现在应用顶栏或消息收尾小落款，严禁在 16–20px 裸放残缺双瓣剪影。
  - 三栏并开时默认侧栏宽度收至 `232px`（并提供一键收折为 `0px`/`52px` 轨道），中栏水平内边距收至 `24px`，让 1056px 框架下中栏有效正文宽提升至 `≥ 400px`（1280px 真全屏下达到 `≥ 560px`）。
  - `.comp-thread-inner` 改为 `gap: 16px`，`.msg-meta-bar` 改为 `height: 20px; margin-top: 2px;`（或悬停浮现不撑开额外空行），把轮次间真实视觉间隔控在 `22–28px`。
- **依据类型**：`[实测]`（Silan 切片 DOM 标尺与截图）+ `[经验推断]`（Claude / ChatGPT 三栏对话布局）。

---

### 3. [P0] 图标 1.5px 线宽未做光学补偿：16px 图标实际细至 1.0px，发虚且对齐失衡

- **问题**：
  1. 规范写明「Lucide 1.5px 线宽匹配中文系统字重」，但 24×24 `viewBox` 直接设 `stroke-width: 1.5` 且未启用 `vector-effect="non-scaling-stroke"`，导致缩放到 `16px` 时实际渲染线宽仅 **`1.0px`**（`20px` 时为 `1.25px`）。在 `14px/500` 按钮文字和 `13px` 列表文字旁，`folder`、`file-text`、`panel-right`、`plus` 明显纤弱发虚。
  2. 缺少微图标尺寸：`.msg-meta-action` 中 `12px` 文字（「复制」）旁硬放 `16px` 图标（图标/字号比 `1.33×`），显大显笨。
  3. 图标+文字按钮左右对称 `12px` 内边距未扣减图标 24px 网格自带的内留白：实测 `+ 新建空间` SVG 盒左距 `13px`（含 1px 边）+ `+` 路径左侧内部留白 `3.3px` = **视觉左空 `16.3px`**，右距仅 `13px`，整体视觉偏右。
- **对标做法**：
  - Apple SF Symbols（官方文档）依据字号与字重（Regular/Medium/Semibold）匹配光学笔画粗细，13–14pt 控件旁实际线宽约 `1.35–1.5px`。
  - Lucide 官方在 24×24 网格默认 `stroke-width="2"`，正是为了让 `16px` 缩放后落在 `1.33px` 合理墨量区间；Linear / Raycast 在带前置图标的按钮上普遍将左内边距收紧 `2–3px`。
- **建议数值**：
  - 按目标尺寸分档补偿 viewBox 线宽：`14px` 图标 `stroke-width: 2.05`（实绘 `1.2px`）、`16px` 图标 `stroke-width: 1.9`（实绘 `1.27px`）、`20px` 图标 `stroke-width: 1.7`（实绘 `1.42px`）；或统一用 `vector-effect="non-scaling-stroke"` 设真实 `1.35px`（16px）与 `1.5px`（20px）。
  - 新增 `14px`（`.icon-14`）专用于 `12px` 元数据按钮与行内辅助提示。
  - 带前置图标的 `btn-md` 改为 `padding-left: 10px; padding-right: 14px;`（`btn-sm` `padding-left: 8px; padding-right: 11px;`），并视字体基线给图标加 `0.5px` 视觉微调。
- **依据类型**：`[实测]`（Silan SVG 计算与高清截图）+ `[官方文档]`（Apple SF Symbols / Lucide 规范）+ `[经验推断]`（Linear / Raycast 光学内边距）。

---

### 4. [P1] 控件材质扁平塑料感 + 对话输入区聚焦蓝框刺眼 + 焦点环零偏移

- **问题**：
  1. **对话输入区焦点态过重**：`.composer:focus-within` 给整块对话输入区套上 `1px solid #2B5DA8` + `3px` 蓝晕。在聊天产品中，输入区常驻聚焦，大蓝框让阅读画布充满后台表单压迫感；而默认空置态又完全零阴影，单靠 `#D3CFC6` 实线框显得扁平单薄。
  2. **按钮缺乏物理微材质且比例偏局促**：主/次按钮零微阴影、零顶部高光；`btn-md` 高 `34px` 却维持与 `btn-sm`（`28px`）相同的 `padding: 0 12px`，左右偏紧显矮胖；亮色 `.btn-secondary:hover` 直接跳到重米灰 `#ECEAE3`（`ΔL = -0.063`），像按下态而非悬停。
  3. **焦点环无间距偏移**：`0 0 0 3px rgba(43,93,168,0.18)` 紧贴实心钴蓝/朱红按钮边缘，在 `btn-primary` 和 `btn-danger` 上对比极弱、近乎不可见。
- **对标做法**：
  - Linear 实测暗色次要按钮带多层微材质（`inset 0 0 0 1px rgba(255,255,255,0.03), inset 0 1px 0 rgba(255,255,255,0.04)` + 柔和底影），且明确定义 `--focus-ring-offset: 2px` 让焦点环与实体分离。
  - Claude 实测常规阴影极克制（`--shadow-sm: 0 2px 8px #0000000a`），按钮高 `36px` 配 `padding: 8px 16px`；对话输入区靠柔和底影 + 半透细边托起，聚焦仅轻加深边框与阴影，**不加彩色大外框**。
  - Raycast 实测按钮以 `1px` 内暗底线 + 微外晕做出硬件按键触感；Apple macOS HIG（官方文档）要求次要按键配极轻底影与 `2px` 外偏键盘焦点环。
- **建议数值**：
  - **对话输入区**：默认 `border: 1px solid rgba(29,28,25,0.12)` + `box-shadow: 0 2px 10px rgba(29,28,25,0.04), 0 1px 2px rgba(29,28,25,0.03)`（暗色 `border: 1px solid rgba(255,252,245,0.10)` + `inset 0 1px 0 rgba(255,252,245,0.04)`）；鼠标聚焦仅加深边至 `rgba(29,28,25,0.24)` + 影 `0 4px 16px rgba(29,28,25,0.06)`，**去掉常驻蓝框**；发送键尺寸升至 `32×32`。
  - **按钮比例与材质**：`sm: h28 / px10`，`md: h34 / px15`（或 `h32 / px14`），`lg: h40 / px20`；Primary 补 `box-shadow: inset 0 1px 0 rgba(255,255,255,0.18), 0 1px 2px rgba(29,28,25,0.12)`；亮色 Secondary 补 `0 1px 2px rgba(29,28,25,0.04)` 且 hover 改为 `#F7F6F2`（`ΔL ≈ -0.015`），Active 才用 `#ECEAE3`。
  - **焦点环**：统一改为 `:focus-visible { outline: 2px solid var(--accent-solid); outline-offset: 2px; box-shadow: none; }`。
- **依据类型**：`[实测]`（Linear / Claude / Raycast 实测 + Silan 截图）+ `[官方文档]`（Apple HIG）+ `[经验推断]`（Claude / ChatGPT 输入区聚焦反馈）。

---

### 5. [P1] 同心圆角（Concentric Radii）多处违背几何公式，「严格 3 档」自相矛盾

- **问题**：
  - 规范宣称「嵌套容器满足视觉同心收敛」，但实测几乎所有主要嵌套都违背 `R_outer = R_inner + Padding`：① `.composer` 外 `12px`、内边距 `12px 16px`（角距还不对称）、内发送键 `6px`（同心需外 `16–18px` 或内 `0px`）；② `.elevation-floating` 外 `16px`、内边距高达 `16px`（浮层菜单内距偏胖近 3 倍）、内菜单项 `6px`（同心需外 `12px` 配 `6px` 边距）；③ `.sidebar-specimen-shell` 外 `12px`、内距 `12px`、项 `6px`；④ DOM 实测页面已实际使用了 `3px`、`4px`（分段按钮）、`50%`，证明硬卡 `6/12/16` 三值无法自洽支撑小控件同心嵌套。
- **对标做法**：
  - Apple HIG（官方文档）严格执行 `Inner = max(0, Outer - Inset)`，SwiftUI 原生提供 `ConcentricRectangle`；macOS 弹出菜单内边距 `4–6px`、内项 `6px`、外框 `10–12px`。
  - Linear 实测提供 `4 / 6 / 8 / 12 / 16 / 24 / 9999px` 连续同心梯度；Claude / ChatGPT 输入区采用 `16–24px` 柔和外圆角配均等角距与 `8px` 或 `9999px` 发送键。
- **建议数值**：
  - 保留 `6 / 12 / 16` 作为对外心智主阶，补入派生内微圆角 `4px`（供 `6px` 容器内 `2px` 边距嵌套）与 `9999px`（圆点/圆形发送键）。
  - 对话输入区外圆角改 **`16px`（`--radius-lg`）**，底栏角距改均等 **`10px`**（`padding: 12px 10px 10px 14px`），右下角 `32×32` 发送键用 **`6px`**（`16 - 10 = 6px` 严格同心）或 `9999px` 圆形。
  - 浮层菜单与侧栏壳统一改为 `padding: 6px` + 外圆角 `12px` + 菜单项 `6px`（`12 - 6 = 6px` 严格同心）。
- **依据类型**：`[实测]`（Silan DOM 测量 + Linear 实测变量）+ `[官方文档]`（Apple HIG Concentric Geometry）。

---

### 6. [P1] 排印 4 处隐性失真：`strong` 泄漏 700、Windows 缺 Segoe UI、面板 H2 与正文同号、对话行高 1.75 偏散

- **问题**：
  1. **字重破戒**：全站未约束 `strong, b`，实测对话与成果清单里的加粗文本均以浏览器默认 **`700`** 渲染，直接违反「严格 3 档字重 400/500/600」，且在 Noto Sans CJK / 苹方下显得油黑结块。
  2. **Windows 拉丁字形劣化**：`--font-sans` 漏写 `"Segoe UI"`（也缺 `BlinkMacSystemFont`），Windows 上所有英文与数字直接落入 `"Microsoft YaHei"` 的粗糙拉丁字形；等宽栈缺 `"JetBrains Mono" / "Menlo" / "Cascadia Mono"`，Linux 掉进宽胖的 `DejaVu Sans Mono`，导致色卡 `--accent-solid-active`（`147px > 144px`）溢出粘连邻列。
  3. **成果面板层级倒挂**：`.panel-doc-h2` 为 `14px / 600`，与下方正文（`14px`）完全同号，甚至比列表项内 `<strong>09:30</strong>`（`14px / 700`）更细，小节标题完全失去统领感；且列表里的时间数字漏加 `tabular-nums`。
  4. **行高与汉字字距偏差**：对话正文 `16px / 28px`（`1.75×`）在 3–4 行短用户气泡中过于松散，叠加 `padding: 12px 16px` 后上下光学留白（~18px）大于左右（16px）；大标题中文用 `-0.025em`（`-0.7px`）偏挤，汉字方框显黏。
- **对标做法**：
  - Apple HIG macOS（官方文档）：Body `13pt/18pt`（`1.38×`），Title 3 `15pt`、Title 2 `17pt`、Title 1 `22pt`、Large Title `26pt`，标题与正文层级阶差鲜明。
  - Claude 实测 `claude.com` 正文 `15px / 22.5px`（`1.50×`），输入区 `15px / 21px`（`1.40×`）；Linear 实测字体栈必含 `BlinkMacSystemFont, "Segoe UI"` 与 `"Menlo"`，字重微调至 `400 / 510 / 590 / 680`。
- **建议数值**：
  - 字体栈升级为 `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`；等宽改为 `ui-monospace, "SF Mono", "JetBrains Mono", "Menlo", "Cascadia Mono", "Consolas", monospace`。
  - 增加全局规则 `strong, b { font-weight: var(--weight-semibold); }`，成果时间点改 `font-weight: 500; font-variant-numeric: tabular-nums;`。
  - 成果面板 `.panel-doc-h2` 升至 **`16px / 24px / 600`**（拉开与 `14px` 正文的清晰阶差）。
  - 对话正文与用户气泡收束为 **`15px / 24px`（`1.60×`）** 或 **`16px / 26px`（`1.625×`）**，用户气泡 `padding: 10px 14px`；中文标题字距放宽至 `-0.015em`（`28px`）与 `-0.01em`（`20px`）。
- **依据类型**：`[实测]`（Silan DOM 计算 + Claude / Linear 实测）+ `[官方文档]`（Apple HIG）。

---

### 7. [P1] 暗色暖纸色度过高偏卡其泥感、素瓷白层差 1.03:1 失效、占位文字过黑

- **问题**：
  1. **暗暖纸浑浊偏棕**：OKLCH 实测 Silan 暗暖纸 3–11 档色度膨胀至 **`C = 0.0076 – 0.0172`** 且色相偏移至 `80.7°–86.5°`（棕黄），其中面板底色 `#21201C`（`C=0.0076`）是 Claude 暗底 `#262624`（`C=0.0036`）的 **2.1 倍**，暗色次级文字 `#A49E93`（`C=0.0172`）呈明显卡其灰黄感。
  2. **素瓷白「明度分层」形同虚设**：实测亮素瓷 `--bg-canvas`（`#FCFCFB`, `L=0.991`）与 `--bg-surface`（`#FFFFFF`, `L=1.000`）对比度仅 **`1.03:1`（`ΔL=0.009`）**，肉眼完全无法区分主画布与右侧成果面；亮暖纸也仅 `1.05:1`，逼得页面给几乎所有卡片补回 `1px` 实线，自破「少分割线」原则。
  3. **文字三阶间距挤压**：亮暖纸 `--text-secondary`（`6.13:1`）与 `--text-placeholder`（`4.85:1`）仅差 `ΔL=0.067`，空置输入区提示语黑重如正文；而 `--text-disabled` 仍有 `3.39:1` 偏显眼。
- **对标做法**：
  - Claude 实测暗部色阶（`#30302e → #141413`）主动把色度压回 **`C = 0.0020 – 0.0036`**，干净通透无泥感；亮色三级字对比度拉开为 **`17.5:1 → 6.26:1 → 3.47:1`**（CDS 为 `18.68 → 7.53 → 3.41`）。
  - Linear 实测暗底 `#0f1011` 近零色度，亮色四级字阶梯为 `14.34 → 10.27 → 5.03 → 3.68`。
- **建议数值**：
  - 暗暖纸 1–8 档 OKLCH 色度严格压至 **`C = 0.003 – 0.005`**、色相稳在 `92°–96°`（例：Layer 0 `#141412`、Layer 1 `#1B1B19`、Layer 2 `#242320`、次级文字 `#A09E98` `C≈0.006`）。
  - 亮色拉大三层明度步幅至 `ΔL ≥ 0.022`：暖纸 Layer 0 `#F1EEE8` / Layer 1 `#F8F7F3` / Layer 2 `#FFFFFF`（对画布 `1.08:1`）；素瓷 Layer 0 `#F0F0EE` / Layer 1 `#F7F7F6` / Layer 2 `#FFFFFF`（`1.07:1`）。
  - 重排文字阶梯：Primary `~16:1`（`#1D1C19`）、Secondary `~6.3:1`（`#5E5B54`）、Placeholder `~3.5:1`（`#89857D`）、Disabled `~2.3:1`（`#ACA89F`）。
- **依据类型**：`[实测]`（Silan / Claude / Linear / Radix OKLCH 与 WCAG 对比度实测）。

---

### 8. [P2] 三栏页眉细线断头、双侧分割策略冲突、多轴错位与组件前后不一

- **问题**：
  1. 组合切片中右侧 `.panel-header` 有 `1px` 底线，而相邻的中栏和左侧栏顶栏无底线，形成一条「悬空断头横线」。
  2. 左侧栏与中栏无竖线，右侧面板与中栏却有贯通全高的 `1px` 实线 `.comp-resizer`，左右分栏语法不统一。
  3. 垂直对齐轴线漂移：右侧面板页眉左内边距 `20px`（图标 20px、标题 44px），正文左内边距 `24px`，错位 `4px`；中栏页眉 `24px` vs 消息区 `32px` vs 正文 `66px`；6.4 节列表项全带文件夹图标且「待确认」同时配文字+圆点，到 07 节组合切片却删去所有图标与提示文字，规范自打架。
- **对标做法**：
  - Linear 实测工作区保持统一通栏基线与严格列轴对齐；Apple macOS 现代三栏应用（如 Notes/Mail）顶栏默认无割裂底线（仅内容滚动过顶栏时渐变浮现 `0.5–1px` 细线）。
- **建议数值**：
  - 三栏 `48px` 顶栏统一**默认无底线**，滚动后（`scrollTop > 0`）按列独立显出 `1px rgba(29,28,25,0.06)` 滚动细线。
  - `.panel-header` 改为 `padding: 0 16px 0 24px`（与正文 `24px` 精确共轴）；`.comp-main-head` 与内容区统一对齐到同一主轴。
  - `.comp-resizer` 默认改为极轻 `rgba(29,28,25,0.06)`（或完全透明仅留明度阶差），悬停/拖拽时显示 `2px` 抓手；规范 6.4 节与 07 节统一列表项图标规范。
- **依据类型**：`[实测]`（Silan 切片 DOM 测量与截图 + Linear 实测）+ `[经验推断]`（macOS 原生三栏布局）。

---

### 9. [P2] 「思考中」微光退化为蓝灰边框药丸，动效触发回流且按压反馈偏黏

- **问题**：
  1. 唯一允许的光感特例 `.thinking-chip` 实际渲染成一个 `34px` 高的**蓝灰实底边框药丸**，其 `backdrop-filter: blur(8px)` 作用在纯色底上毫无玻璃折射效果，反而显旧显重（类似 2023 年状态徽章），且无框蓝块图标突兀。
  2. `.slow-drawer-panel` 与 `.comp-panel` 对 `width` 和 `padding` 做 `250ms` 过渡，拖拽或收展时每帧触发浏览器 Layout 重排；按钮 `:active` `scale(0.985)` 沿用 `150ms` 略显拖沓。
- **对标做法**：
  - Claude 与 ChatGPT 思考态均**无外框、无底色药丸**，直接落于阅读画布，由缓慢呼吸的品牌微标/纯文字柔和扫光承载（零视觉噪点，零布局跳变）。
  - Linear 实测为不同物理节奏区分多条曲线（`--ease-out-cubic` / `--ease-out-quart` / `--ease-out-expo`）；Apple HIG 强调按压反馈瞬时利落（`80–100ms`）与合成层动画优先。
- **建议数值**：
  - **彻底移除 `.thinking-chip` 的底色、边框与无效 `backdrop-filter`**，改为无框落画布形态：左置极轻呼吸微标（`14–16px`）+ `13px/14px` 文字慢速柔和扫光（周期 `2.4s`，峰值色柔和提亮而非高饱和蓝闪），左缘严格对齐正文 `0px`。
  - 按钮 `:active` `transform` 单独收快至 **`80–100ms`**；面板收展改用 CSS Grid `grid-template-columns` 或 `transform` 合成过渡避免 `width/padding` 逐帧抖动。
- **依据类型**：`[实测]`（Silan CSS/截图 + Linear 曲线变量）+ `[官方文档]`（Apple HIG）+ `[经验推断]`（Claude / ChatGPT 思考态）。

---

### 10. [P2] 冷钴蓝与暖纸色温打架且过度铺陈，状态胶囊呈后台红绿灯感

- **问题**：
  1. 暖米纸（`H≈90°`）与高纯度冷钴蓝（`#2B5DA8`, `H=258.5°`, `C=0.132`）及其冷冰蓝浅底（`#EEF4FC`/`#DCE9FA`）色温反差硬朗，偏企业后台味；规范页又在非交互装饰位大量铺陈钴蓝（章节序号 `01 · 当下优先`、所有 Token 名、间距条、全部主要按钮、思考药丸），稀释了单一强调色的重量感。
  2. 状态胶囊同时使用「有色底 + 1px 有色框 + 6px 实心圆点 + 有色文字」四重强调，形似通用后台管理标签。
- **对标做法**：
  - Claude 实测常规主按钮用**中性深墨 `#141413`**（`--theme-button-primary-bg: var(--color-gray-950)`），把招牌陶土橙 `#D97757` 死守在 Logo、发送键与核心交互焦点上；Linear 实测暗色主按钮用 `#E5E5E6` 中性高对比白，Notion 实测主按钮纯黑 `#000`——大厂皆靠「中性主按键 + 品牌色极度克制」塑造高级感。
- **建议数值**：
  - 常规主按钮（如「保存更改」「打开草案」）改用**深墨黑中性按钮**（亮 `#1D1C19` 白字 / 暗 `#ECE9E2` 黑字），将 Silan 钴蓝**严格收敛于「发送、托付/授权、共写联动」等 Silan 核心智能动作**；同时把浅底蓝微调去冷（如 `--accent-subtle: #F0F3F8`、`--accent-border: #C5D4EB`），弱化装饰性编号/Token 名上的钴蓝使用。
  - 状态微标去掉 1px 有色边框，降为「半透微底（8% alpha）+ 6px 圆点 + 克制深色文字」或直接「6px 圆点 + 中性文字」。
- **依据类型**：`[实测]`（Claude / Linear / Notion 实测按钮策略 + Silan OKLCH 分析）。

---

## ③ 分维度一比一对比表（覆盖全部 9 个维度）

| 维度 | 对标产品怎么做（具体数值） | 我们怎么做（Silan 实测） | 核心差距 | 建议改成什么（具体数值） | 依据类型 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. 字体**<br>字阶/字重/行高/字距/混排/数字/层级 | **Apple macOS**：Body `13/18pt` (`1.38×`)、Title3 `15`、Title2 `17`、Title1 `22`、Large `26pt`；SF Pro Text/Display 自动切换。<br>**Linear**：`Inter Variable` + `"Segoe UI"`、`400/510/590/680`、`Berkeley Mono/Menlo`。<br>**Claude**：`anthropicSerif` + `anthropicSans` 正文 `15/22.5px` (`1.5×`)、输入 `15/21px` (`1.4×`)。<br>**ChatGPT**：正文 `15–16px`、行高 `1.5–1.6`。 | 6 档 `12/13/14/16/20/28`；宣称 3 字重 `400/500/600` 但 `strong` 实测泄漏 **`700`**；`--font-sans` 缺 `"Segoe UI"` 与 `BlinkMacSystemFont`；等宽落回 `DejaVu Sans Mono`；对话 `16/28px` (`1.75×`)；面板 H2 `14/22/600` 与正文同号；标题字距 `-0.025em`；面板时间漏用 `tabular-nums`。 | ① 700 破戒显黑重；② Windows 英文掉入微软雅黑；③ 成果面板 H2 竟细于 700 时间项，层级倒挂；④ 1.75 行高使短气泡虚浮；⑤ 12/13/14 下段过密、16→20→28 缺中档；⑥ 汉字 `-0.025em` 略挤；⑦ `--accent-solid-active` 溢出 (`147>144px`)。 | ① 栈补 `BlinkMacSystemFont, "Segoe UI"` 与 `"JetBrains Mono", "Menlo", "Cascadia Mono"`；② `strong,b { font-weight: 600 }`；③ 对话改 `15/24px` (`1.60×`) 或 `16/26px` (`1.625×`)；④ 面板 H2 提至 `16/24/600`，时间 `500 + tabular-nums`；⑤ 中文大标题字距放宽至 `-0.015em / -0.01em`。 | 实测（Silan/Linear/Claude）<br>官方文档（Apple HIG）<br>经验推断（ChatGPT） |
| **2. 颜色**<br>色温/阶梯/三级字/强调色/状态色/暗色 | **Radix Sand**：1–12 档严格单调 + Alpha 阶 `--sand-a1..a12`。<br>**Claude**：21 档暖灰，暗部色度压至 `C=0.0020–0.0036`；主按钮 `#141413`，陶土橙 `#D97757` 仅点睛；亮色字对比 `17.5 / 6.26 / 3.47`。<br>**Linear**：暗底 `#0f1011` 近零色度，半透边 `#0000000d`，四级字 `14.3 / 10.3 / 5.0 / 3.7`。<br>**Apple**：动态透明 Label 阶梯。 | 四套主题 `--neutral-6` 全部单调反转；暗色 `--bg-surface == --bg-subtle == #21201C`；暗暖纸色度高达 `C=0.0076–0.0172`（偏棕黄）；暗色主/危悬停仅 `ΔL=+0.023`；亮素瓷层差 `1.03:1`；占位字 `4.85:1` 紧逼次字 `6.13:1`；冷钴蓝全站滥用；状态胶囊厚边四重强调。 | ① 暗色次要悬停与禁用发送键直接失效；② 12 色色带视觉塌陷；③ 暗暖纸比 Claude 浑浊 2–3 倍；④ 亮素瓷明度分层肉眼不可见；⑤ 占位字太黑、禁用字太显；⑥ 冷蓝撞暖纸且缺乏稀缺感；⑦ 状态胶囊像后台红绿灯。 | ① 修复 6 档单调性并引入 Alpha 边/悬停 Token；② 暗色解绑 `--bg-surface (#21201D)` 与 `--bg-subtle (rgba(255,252,245,0.055))`；③ 暗暖纸 1–8 档色度压至 `C≤0.005`（`H=92–96°`）；④ 亮色层差扩至 `ΔL≥0.022`；⑤ 占位 `~3.5:1`、禁用 `~2.3:1`；⑥ 常规主按钮改深墨色、钴蓝留给核心托付；⑦ 状态胶囊去有色外框。 | 实测（Silan/Radix/Claude/Linear）<br>官方文档（Apple HIG） |
| **3. 间距与对齐**<br>节奏/栅格/留白有意性 | **Linear**：4px 严密栅格，列内元素严格共垂直轴，紧凑呼吸感。<br>**Claude**：流体标题距 `clamp()`，正文宽 `60ch–70ch`，留白服务阅读专注。<br>**Apple**：4/8pt 网格，严格基线与边缘对齐。 | 4px 间距体系完整；但 `.msg-meta-bar` 隐藏态仍占 `30px`，叠 `24px` 形成 **`54px`** 死区；面板头左 `20px` vs 正文 `24px` 错位 `4px`；中栏头 `24px` / 列表 `32px` / 正文 `66px` 三轴漂移；输入区角距 `12px` vs `16px` 不等；切片中栏仅 `351px` 极窄。 | 规范页的留白显得「有意为之」，但一进组合切片就因三栏挤压和 `54px` 隐藏空槽变得松散与局促并存；局部 4px 轴线错位破坏了 Linear 式的精密秩序。 | ① 三栏并开侧栏缩至 `232px`、中栏 `px 24px`；② 消除隐藏元数据空占，真实轮次间距 `22–28px`；③ 面板页眉改 `padding: 0 16px 0 24px` 对齐正文；④ 去掉 34px 头像缩进统一中栏左轴；⑤ 输入区底角收齐均等 `10px`。 | 实测（Silan/Linear/Claude）<br>官方文档（Apple HIG） |
| **4. 圆角与层次**<br>同心圆角/阴影/分割线 | **Apple HIG**：`Inner = max(0, Outer - Inset)` 同心几何；浮层菜单内距 `4–6px`。<br>**Linear**：`4/6/8/12/16/24/9999px` 连续同心；`0.5px` 细环 + 半透边；暗色顶高光 `inset 0 1px 0 rgba(255,255,255,0.04)`。<br>**Claude**：`--border-xs: .5px`、`--shadow-sm: 0 2px 8px #0000000a`。 | 宣称 3 档 `6/12/16` 且同心，实测泄漏 `3px/4px/50%`；输入区 `12px/pad 12-16/内 6px`、浮层 `16px/pad 16/内 6px` 均不同心；亮色层差弱迫使卡片套满实线框；切片右页眉有底线、中左无底线，左无竖线右有实线。 | 同心数学几乎全面失守；浮层菜单 `16px` 内边距肥大；硬实线边框替代半透边造成割裂感；暗色浮起层仅 Layer 3 有顶高光，常规按钮/输入区零微材质。 | ① 补内部微圆角 `4px` 与 `9999px`；② 输入区外 `16px` 配 `10px` 角距 + `6px`（或 `9999px`）发送键；③ 浮层菜单改 `12px` 外 + `6px` 内距 + `6px` 项；④ 顶栏统一默认无底线（滚动再现）；⑤ 全站细线改半透 Alpha（`6–8%`）。 | 实测（Silan/Linear/Claude）<br>官方文档（Apple HIG） |
| **5. 图标**<br>光学大小/线宽/对齐 | **Apple SF Symbols**：随字重/字号自动调整光学线宽与基线。<br>**Lucide 官方**：24px 网格默认 `2px` 线宽，16px 下实绘 `1.33px`。<br>**Linear / Raycast**：16px 图标实绘 `1.4–1.5px`，带图标按钮左侧光学减 `2–3px` 内边距。 | 24px `viewBox` 设 `stroke-width: 1.5`，未用非缩放线宽：16px 实际 **`1.0px`**、20px **`1.25px`**；仅 `16/20px` 两档，12px 文字旁强塞 16px 图标；按钮左右对称 `12px` 内边距，未补图标内空隙。 | 16px 图标线细墨弱、对比度体感打折；元数据小按钮图标偏大；带图标按钮内容肉眼偏右约 `3px`。 | ① 按尺寸光学补偿：`14px→2.05`、`16px→1.9`、`20px→1.7`（或 `non-scaling-stroke` `1.35/1.5px`）；② 新增 `14px` 档配 `12px` 文字；③ 图标按钮 `padding-left` 比右侧少 `3–4px` 并视基线下移 `0.5px`。 | 实测（Silan）<br>官方文档（Apple / Lucide）<br>经验推断（Linear / Raycast） |
| **6. 组件细节**<br>按钮/输入/消息/列表/面板 | **Claude**：中性黑主按钮、柔影无蓝框输入区、无左头像长文消息、极简文档侧窗。<br>**Linear**：`26–28px` 精致侧栏行 + `5%` 白透选中、微浮雕按键、2px 外偏焦点环。<br>**ChatGPT**：`24–28px` 圆润输入区 + `32px` 圆形发送键、无助手头像。<br>**Apple**：物理按键微影、`28–30px` 侧栏、展开箭头规范。 | 按钮偏胖扁平、亮次要 hover 过灰、暗次要 hover 零变化、焦点环无偏移；输入区焦态大蓝框、暗禁用发送键消失、发送键仅 `28px` 小方格；消息左占 `34px` 裸标变形且轮距 `54px`；列表项 `34px` 选态厚灰砖且 6.4/07 节不一致；面板 `<details>` 无展开图标。 | 每个组件都停在「正确但生硬」的工程样板级：缺少微影/微高光/透明叠加/光学比例的最后 10% 打磨，而大厂质感正全在这 10% 里。 | ① 按钮补微影与顶高光、`md` `px` 扩至 `14–16px`、亮次要 hover 提轻至 `#F7F6F2`、焦点环 `offset: 2px`；② 输入区柔影去蓝框、`32px` 发送键；③ 消息去左头像；④ 列表行高收至 `30–32px`、选中改半透（亮 `7%` 黑/暗 `6%` 白）；⑤ 面板折叠项补 `14px` 旋转 chevron。 | 实测（Silan/Linear/Claude/Raycast）<br>官方文档（Apple HIG）<br>经验推断（ChatGPT） |
| **7. 动效与思考微光**<br>时长/曲线/微光分寸 | **Linear**：多条缓出曲线（cubic/quart/expo），优先合成层动画。<br>**Apple HIG**：瞬时按压 `80–100ms`，自然收尾，严格尊重减弱动效。<br>**Claude / ChatGPT**：思考态无框落画布，品牌微标轻呼吸 + 克制文字扫光。 | `150ms / 250ms` + 单一 `cubic-bezier(0.22,1,0.36,1)`；双轨支持 `prefers-reduced-motion`（好评）；但思考态做成 `34px` 蓝灰边框药丸 + 无效 `blur(8px)`；面板过渡 `width/padding` 触发回流；按压 `150ms` 偏慢。 | 「思考中」作为全站唯一光感特例，反而成为最不高级的组件——像陈旧徽章而非轻盈智能；布局属性过渡在高频屏下易微抖。 | ① 剥离思考药丸底色/边框/blur，改为无框落画布微标呼吸 + `2.4s` 柔和文字扫光，左缘对齐正文 `0px`；② 按钮按下提速至 `80–100ms`；③ 面板收展改 Grid/Transform 过渡。 | 实测（Silan/Linear）<br>官方文档（Apple HIG）<br>经验推断（Claude / ChatGPT） |
| **8. 组合切片整体气质**<br>与大厂并排是否一眼输 | **Linear**（实测内嵌 UI）：深黑 `#0f1011` + 通透白透选态 + 0.5px 微亮环 + 精密密度，一眼「精密仪器」。<br>**Claude**（实测品牌与公开界面）：暖纸 `#FAF9F5` + 墨黑主按钮 + 衬线人文标题 + 宽敞无框对话，一眼「温润书房」。 | 1056px 下中栏挤成 `351px`、蓝色变形头像、断头右页眉线、硬实线空输入区、`54px` 轮距空洞；暗色偏卡其泥感、发送键隐身、选态厚灰砖。 | **并排对比会一眼输**。亮色像「干净的开源 AI 前端模板」，暗色像「未调净色偏的工程暗黑皮肤」，尚未达到原生桌面级或一线 AI 旗舰的完成度。 | 先打通 Top 1–7 项结构与材质修复（中栏占比、无头像全宽正文、柔影无蓝框输入区、半透边与选态、1.3px 实绘图标、干净低色度暗炭色），整体气质可立刻跳升一个大台阶。 | 实测（Silan vs Linear 实测 UI / Claude 实测风格） |
| **9. 品牌辨识度**<br>隐去 Logo 后是否有专属特征 | **Claude**：暖纸 + 衬线标题 + 陶土橙星标，去 Logo 仍一眼认出。<br>**Linear**：深邃冷黑 + 510 精微字重 + 0.5px 月光细边，去 Logo 仍一眼认出。<br>**Things**：清透浅蓝灰底 + 精雕圆角白纸卡片，去 Logo 仍一眼认出。 | 暖纸借自 Claude、灰选态借自 Linear、右气泡借自 ChatGPT、三栏加文档面板即通用 AI 范式；钴蓝又被铺成常见企业蓝按钮。 | **隐去左上角 Logo 后就是「又一个好看的 AI 聊天工具」**，完全看不出 Silan「人机共享同一份成果、系统诚实事实 × 智能体有主见有分寸」的独特灵魂。 | 见第 ⑤ 节 3 项克制建议：用「共写纸页与钴蓝边注线」、「系统事实 vs 她的判断两行诚实语法 + 几何抽象呼吸微标」、「墨黑常规 × 钴蓝专属托付承诺」建立不喧哗的专属签名。 | 实测（Silan/Claude/Linear/Things）<br>官方文档（`PRODUCT_DIRECTION.md` / `BRAND_GUIDELINES.md`） |

---

## ④ 已经达到或接近大厂水准的地方（务必保留）

1. **三条信息密度铁律（接近 Claude / Things 水准）**：默认只展示当下要做的事、状态仅在需介入时浮现（常态零绿点/零未读角标噪音）、元数据默认隐藏在悬停或折叠区——这套克制骨架本身已是高水准产品品味，千万不要因为修视觉细节而反手堆控件。
2. **「微暖纸色（Warm Paper）」亮色画布主色温（已对齐 Claude 基准）**：`#FAF9F6`（OKLCH `L=0.982, C=0.0041`）与实测 Claude 纸面 `#faf9f5`（`L=0.982, C=0.0054`）高度一致，搭配 `#1D1C19` 暖墨黑主字（`16.18:1`），长时间阅读极其舒适，可作为默认基调固化。
3. **纯语义 Token 工程底座与减弱动效双轨支持（扎实可靠）**：亮/暗双套独立手工调色（非粗糙反相）、零外部依赖、同时响应系统 `@media (prefers-reduced-motion: reduce)` 与页面交互模拟开关、正文/次字与实色按钮均具备明确 WCAG AA 意识，工程纪律很好。
4. **领域中立的真实日常语料与成年人克制文案（优于多数工具型产品）**：使用「周末安吉短途行」「妈妈的体检复查」「客厅灯光改造」检验排版与密度，不向开发者场景过拟合；系统用语冷静、诚实、无营销感叹号，完整守住了品牌文案底线。
5. **时间/尺寸启用 `tabular-nums` 与 4px 基础间距格**：数字防抖动和 4px 栅格意识正确，只需补全成果正文里的时间戳覆盖并理齐局部对齐轴即可。

---

## ⑤ 建立品牌辨识度的 3 个克制建议

在绝不破坏「通用个人用户、克制安静、零过度装饰」前提下，让 Silan 隐去 Logo 也能被一眼认出：

1. **把「共同工作现场」做成视觉主语法：纸面主位 + 2px 钴蓝共写边注（Margin Note）**
   - 现有切片把右侧成果面板做成「附属于聊天的灰色预览抽屉」，落入了 Claude Artifacts / ChatGPT Canvas 的既有心智。Silan 的核心产品原则是**人和她共同操作同一份成果**。
   - **克制做法**：让右侧成果纸页在视觉上呈现一张更温润安静的「主稿纸」（顶边极淡 `2px` 钴蓝短书签标记表示共写连接中）；当 Silan 刚替你整理或建议改动某一段时，在该段左页边浮现一条克制的 **`2px` 钴蓝边注竖线**（静谧不闪、类似精装书批注），用户一眼便知「哪段是我写的、哪段是她刚补的/待我核对的」。这是纯聊天工具不会有、却最直抵 Silan 本质的视觉符号。
2. **用「两行诚实语法 + 双弧呼吸微标」具象化「同一个名字，两份责任」**
   - 丢弃无框变形的单色 Logo 剪影和笨重思考药丸。将 Ring-0 Canon C-B 两片相叠花瓣提炼为一个极简几何动作：**两道微透明钴蓝细弧在画布上轻缓呼吸叠加**（仅 `14–16px`、无边框无底色），专门代表「Silan 正在思考/核对」。
   - 在任务完成或中断的回执时刻，用极克制的排版语法把**系统记录事实**（`12px` 沉稳中性色、`tabular-nums`、如「已更新草案第 2 节 · 10:17」）与**Silan 的理解与建议**（`15px` 正常人文正文、如「我看到了你改的周日返程时间，已同步调松午饭时段」）自然区隔，中间只以一枚 `12px` 钴蓝短横或轻细线衔接。既守住诚实边界，又形成极高辨识度。
3. **确立「暖纸 × 深墨 × 一滴清澄钴蓝」的色彩稀缺签名**
   - 放弃把钴蓝涂满所有「保存/确认」按钮的常规 SaaS 用法。让常规操作退回**温润深墨黑**（亮 `#1D1C19` / 暗 `#ECE9E2`），把源自勿忘我 Logo 的钴蓝（微收浅底冷感以融于暖纸）**绝对专属地留给「发送、托付授权、共写联动、当前焦点」**。
   - 视觉心理会迅速建立条件反射：暖纸墨字是安静思考的常态，那一小点带陶瓷般微高光（`inset 0 1px 0 rgba(255,255,255,0.22)`）的清澄钴蓝，就是「我把这件事托付给 Silan，或她正在与我协作」的专属信号。

---

## ⑥ 对比截图路径

### 已有参考截图（`/tmp/silan-foundation/`）
- `/tmp/silan-foundation/foundation-light-full.png`（亮暖纸整页）
- `/tmp/silan-foundation/foundation-dark-full.png`（暗暖纸整页）
- `/tmp/silan-foundation/composition-light.png`（亮暖纸组合切片）
- `/tmp/silan-foundation/composition-dark.png`（暗暖纸组合切片）

### 本次新增高清分节与四模式实测截图（`/tmp/silan-critique/`）
- **Silan 亮·暖纸分节**：
  - `/tmp/silan-critique/silan-light-paper-hero.png`
  - `/tmp/silan-critique/silan-light-paper-typography.png`
  - `/tmp/silan-critique/silan-light-paper-colors.png`
  - `/tmp/silan-critique/silan-light-paper-space.png`
  - `/tmp/silan-critique/silan-light-paper-icons.png`
  - `/tmp/silan-critique/silan-light-paper-motion.png`
  - `/tmp/silan-critique/silan-light-paper-comp-btn.png`
  - `/tmp/silan-critique/silan-light-paper-comp-input.png`
  - `/tmp/silan-critique/silan-light-paper-comp-msg.png`
  - `/tmp/silan-critique/silan-light-paper-comp-list.png`
  - `/tmp/silan-critique/silan-light-paper-comp-panel.png`
  - `/tmp/silan-critique/silan-light-paper-composition.png`
- **Silan 暗·暖纸分节**：
  - `/tmp/silan-critique/silan-dark-paper-colors.png`
  - `/tmp/silan-critique/silan-dark-paper-space.png`
  - `/tmp/silan-critique/silan-dark-paper-motion.png`
  - `/tmp/silan-critique/silan-dark-paper-comp-btn.png`
  - `/tmp/silan-critique/silan-dark-paper-comp-input.png`
  - `/tmp/silan-critique/silan-dark-paper-comp-msg.png`
  - `/tmp/silan-critique/silan-dark-paper-comp-list.png`
  - `/tmp/silan-critique/silan-dark-paper-comp-panel.png`
  - `/tmp/silan-critique/silan-dark-paper-composition.png`
- **Silan 素瓷白（亮/暗）对照**：
  - `/tmp/silan-critique/silan-light-porcelain-colors.png`
  - `/tmp/silan-critique/silan-light-porcelain-composition.png`
  - `/tmp/silan-critique/silan-dark-porcelain-composition.png`
- **公开对标页面实测截图**：
  - `/tmp/silan-critique/ref-linear-home.png`（Linear 首页）
  - `/tmp/silan-critique/ref-linear-ui-detail.png`（Linear 首页实时内嵌工作区 DOM）
  - `/tmp/silan-critique/ref-linear-changelog.png`（Linear Changelog）
  - `/tmp/silan-critique/ref-anthropic-claude.png`（`claude.com/product/overview` 首屏与实测色阶/按钮）
  - `/tmp/silan-critique/ref-claude-overview-scroll.png`（`claude.com/product/overview` 次屏）
  - `/tmp/silan-critique/ref-radix-colors.png`（Radix Colors 实测 12 档色带）
  - `/tmp/silan-critique/ref-apple-hig-typo.png`（Apple HIG Typography）
  - `/tmp/silan-critique/ref-apple-hig-color.png`（Apple HIG Color）
  - `/tmp/silan-critique/ref-raycast.png`（Raycast 官网与按钮材质）
  - `/tmp/silan-critique/ref-things.png`（Things 官网）
  - `/tmp/silan-critique/ref-notion.png`（Notion 官网）
- **实测原始数据 JSON**：`/tmp/silan-critique/silan-metrics.json`、`/tmp/silan-critique/benchmark-metrics.json`、`/tmp/silan-critique/deep-metrics.json`。

---

## ⑦ 未能实测的部分

1. **`claude.ai` 登录态对话主界面**：访问 `https://claude.ai/` 触发 Cloudflare 安全验证（`Just a moment...`），按规范立即停止且不绕过。已通过公开可访问的 `https://claude.com/product/overview` 实测提取 Anthropic 完整的 21 档暖灰 Token、陶土橙、阴影、边框与输入区字号/行高；具体登录后对话消息流、Artifacts 抽屉实时交互像素与思考态动画标注为「未实测（Cloudflare/登录墙拦截）」，相关对比依据公开拆解与经验推断。
2. **`chatgpt.com` 与 `openai.com/chatgpt/overview/`**：两者访问均触发 Cloudflare 安全验证（`Just a moment...`），按规范立即停止且不绕过，未保存截图。ChatGPT 相关数值均源自公开设计拆解与经验推断，标注为「未实测（Cloudflare 拦截）」。
3. **macOS 原生渲染环境（苹方 PingFang SC / SF Pro 光学尺寸 / AppKit 材质与 120Hz ProMotion 实机体感）**：本机为 Linux 环境，中文字体实际回退至 `Noto Sans CJK SC`，无法直接实测 macOS 上 `PingFang SC` 400/500/600 字重差异、`-apple-system` 在 20px 以上自动切 SF Pro Display、Retina 子像素抗锯齿及原生 `NSVisualEffectView` 材质效果；建议在下一轮修订后于 macOS 实机（Safari + Chrome）补做一次视觉终审。
4. **Arc / Dia 浏览器原生客户端界面**：桌面原生应用无对应公开 Web 界面，本次未纳入 DOM 实测。
