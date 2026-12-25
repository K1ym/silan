# Silan 新前端开源技术栈、组件原语、Studio 与门禁 v2 选型调研（Build vs. Adopt · 2026-12）

> **状态：2026-12-25 Lev 已锁定（`F-D1..F-D5 = A / A / A / A / A`，未采纳备选已退役；暂未安装依赖、未修改源码）**
> - **工作树基线**：仓库根 [package.json](../../package.json)（`Node >= 24.0.0`，实测运行环境 `Node v26.15.1` / `npm 11.19.1`、`typescript@^7.0.2`、`zod@^4.6.7`、`hono@^5.0.3`）、[DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md)（七层代码门禁 Logo-only v1，`components: []`）、已由 Lev 全部定稿锁定的阶段 `1a + 1b` 7 项设计基础（[颜色](../design/foundations/color.md)/[字体](../design/foundations/typography.md) B/B/A，[间距与布局](../design/foundations/spacing-layout.md)/[形状与层次](../design/foundations/shape-elevation.md)/[图标](../design/foundations/iconography.md) A/A/A/A，[动效](../design/foundations/motion.md)/[文案与语气](../design/foundations/voice-copy.md) `#5–#7 = A/A/A`）及 [silan-evolution-plan.md](../plans/silan-evolution-plan.md)（`C-1..C-5` 与 `FE-W0..W3`）。
> - **零历史包袱原则**：本报告不默认延续已退役 `fd0f6d0` 的任何前端包选型；所有候选库均于 **2026-12-25** 一手核验 npm 官方注册表（真实最新版本号、SPDX 许可证、传递依赖、React 19 `peerDependencies`、最近维护日期）与 `deno.bundlejs.com`（esbuild 实测 min+gzip 体积，剔除 `react`/`react-dom` peerDeps），并在文中如实标注每次核验中发现的真实陷阱与历史认知偏差。
> - **零副作用声明与锁定结论**：Lev 已于 **2026-12-25** 正式批准全部 5 项推荐方案（**`F-D1..F-D5 = A / A / A / A / A`**，详见 §10）；当前工作树**仍未安装任何新依赖、未修改 `package.json` / `package-lock.json` / `TECH_STACK.md` / `DESIGN_SYSTEM.md` 或任何源码**，后续按 `FE-W0`（阶段 2–4 规范 + 门禁 v1→v2）→ `FE-W1`（纯 TS `ThreadStateLedger` + `packages/ui` + `apps/ui-docs` Studio）顺序分步落地。

活契约与前置锚点：[AGENTS.md](../../AGENTS.md) · [DEV_WORKFLOW.md](../DEV_WORKFLOW.md) · [TECH_STACK.md](../architecture/TECH_STACK.md) · [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md) · [BRAND_GUIDELINES.md](../brand/BRAND_GUIDELINES.md) · [silan-evolution-plan.md](../plans/silan-evolution-plan.md) · [ui-manifest.json](../design/ui-manifest.json) · [tests/design-system.test.ts](../../tests/design-system.test.ts) · [tests/boundary.test.ts](../../tests/boundary.test.ts)

---

## 0. 执行摘要：6 条一手实证反常识发现与核心推荐

本次脱胎重做的一手核验揭示了 **6 条足以改变选型结论的关键实证发现**（若照搬 `fd0f6d0` 旧栈将直接踩坑）：

1. **`streamdown@2.8.4` 实测重达 `199 kB` gzip（`/core` 仍达 `149 kB`），且强绑 `tailwind-merge` 与默认 `blurIn` 动效**：对比之下，直接组合 `remend@1.5.3`（Apache-2.0，0 依赖，`11.1 kB`）+ `react-markdown@10.1.0`（MIT，`37.3 kB`）+ `remark-gfm@4.0.1` + `remark-cjk-friendly@2.3.6`（MIT）+ `~60 LOC` 块级 `React.memo` 切分，总包体仅 **`~55–62 kB` gzip**，零 Tailwind 依赖、零 `rehype-raw`/`parse5` XSS 攻击面，并天然避开违背 [motion.md](../design/foundations/motion.md) 的 `filter: blur()` 糊字入场。
2. **`@base-ui/react@1.10.0`（MIT）原生补齐 `Drawer`、`Toast`、`Autocomplete`/`Combobox`、`CSPProvider` 共 44 组原语，可直接淘汰 3 个陈旧或冗余社区包**：一手核验确认 `cmdk@1.1.1` 自 `2025-08-27` 后停滞且强依赖旧版 `@radix-ui/react-dialog@^1.1.6`（会导致同页面出现两套 Portal 与焦点陷阱）；用 Base UI `Dialog + Autocomplete`、`Drawer` 与 `Toast` 统一收口，既根除停维 `vaul` 与陈旧 `cmdk`，又减少 `sonner`（`9.85 kB`）的二套叠层冲突。
3. **`react-resizable-panels@4.28.1`（MIT）实测已膨胀至 `58 kB` gzip**：且其百分比面板模型与 [spacing-layout.md §3](../design/foundations/spacing-layout.md#3-工作区尺寸约束比例守恒与顶栏基线) 锁定的像素护底守恒（`240 / min 520 / 400px`、拖宽右栏自动收折左栏防中栏跌破 `520px`）天然拧巴；改用 `<= 95 LOC` 符合 WAI-ARIA `role="separator"` 的指针捕获薄原语（`< 1.5 kB` gzip），严格落在 [DEV_WORKFLOW.md §2.3](../DEV_WORKFLOW.md#3--契约计划和原型) 百行衔接上限内。
4. **`@lexical/react@0.54.0` 在 `dependencies` 硬声明 `@lexical/yjs` 并在 `peerDependencies` 声明 `yjs >= 13.5.37`**：直接触碰 Silan `BOUNDARY-2` 禁止 `Yjs` 红线（墓碑复活违背 Ring-0 0 字节彻底遗忘）；而 **Tiptap v3 (`3.35.3`, MIT)** 仅引入纯 MIT 扩展（零 Yjs、零付费 Pro），底层直通 `prosemirror-view@1.45.0` 的 CJK 输入法合成与 Schema 原子节点能力，可用独立原子节点 `silanSurface` 从根上杜绝 `fd0f6d0` `noteBlockAdapter` 降级相邻 `surface` 块的历史缺陷。
5. **构建期 `lightningcss@1.33.0` 为 `MPL-2.0`**：经实查，`vite@8.4.6`（MIT）与 `@tailwindcss/node@4.3.5`（MIT）均在构建期传递依赖 `lightningcss@1.33.0`（`MPL-2.0`）。它仅在本地/CI 打包期压缩 CSS，**0 字节进入浏览器运行时与 Silan 核心源码**；但为保持门禁层与样式层极致纯净，Silan 的 Design System Gate v2 CSS 校验采用纯 **MIT `postcss@8.5.35`**（Vite 8 已内置依赖），且全栈优先采用 **原生 CSS Variables + CSS Modules**（不新增 `@tailwindcss/node` 依赖）。
6. **仓库现有 `typescript@7.0.2` 仅在根出口暴露 `version.cjs`，AST 接口全部位于 `./unstable/*`**：实查 [package.json](../../package.json#L51) 与 `node_modules/typescript/package.json` 证实，`ts-morph@29.1.0` 会背离 TS 7 原生架构，`es-module-lexer@3.0.6` 无法原生解析 `.tsx` 与 `import type`，而 **Storybook `11.1.0`** 的 React docgen 硬性要求 **`typescript >= 7.1`**。因此 **Gate v2 推荐采纳 `oxc-parser@0.164.0`（MIT, Rust N-API）+ `postcss@8.5.35`（MIT）**，零 TS 内部 API 耦合，并与 **轻量 Vite 8 定制 Studio** 共用同一套 `ui-manifest.json` 自动生成流水线。

---

## 1. 维度一：Web 核心框架、构建工具与样式方案

### 1.1 Web 框架与构建工具（2026-12 一手核验）

| 候选方案 | 2026-12 实查版本 | SPDX 许可 | React/生态兼容 | 实测 min+gzip | 维护活跃度 | 选型判断 |
| :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| **`react` + `react-dom`** | `19.3.1` | **MIT** | 行业事实标准（Base UI / Tiptap v3 / TanStack / xyflow / DayPicker 全原生） | `3.46 + 69.0 kB` | 极高（`2026-12-22`） | **Adopt（首选）** |
| **`vite` + `@vitejs/plugin-react`** | `8.4.6` / `6.4.0` | **MIT** *(注 1)* | 原生 **Rolldown `1.6.0` + Oxc** 统一打包/转换，支持 React Compiler | 构建期 `0 KB` 运行时 | 极高（`2026-12-24`） | **Adopt（首选）** |
| `solid-js` | `2.0.6` | MIT | 缺 Base UI、DayPicker、xyflow v13、Tiptap React NodeView 生态 | `~8 kB` | 活跃（`2026-12`） | 暂不采用（迫使大量自造组件） |
| `svelte` | `5.63.0` | MIT | 同上，且跨层组件生态与 Silan 既有 TS/TSX 门禁衔接额外增加编译器面 | `~10–15 kB` | 极高（`2026-12`） | 暂不采用 |
| `preact` | `11.3.0` | MIT | `preact/compat` 在 React 19 并发特性、Base UI 1.10、Tiptap v3 存在细微兼容风险 | `~4.5 kB` | 活跃 | 暂不采用 |

> **注 1（`lightningcss` 许可证透明披露）**：实查 `vite@8.4.6` 的 `dependencies` 为 `postcss@^8.5.35`（MIT）、`rolldown@~1.6.0`（MIT）、`picomatch`（MIT）、`tinyglobby`（MIT）及 **`lightningcss@^1.33.0`（`MPL-2.0`）**（默认 `build.cssMinify: 'lightningcss'`）。`lightningcss` 仅作为 dev/build 阶段 CLI 压缩工具，不链接进 Silan 源码也不进入任何浏览器或 Electron 分发产物，与 [TECH_STACK.md §3.2](../architecture/TECH_STACK.md#32-explicitly-excluded-packages--license-red-lines) 禁止的运行时/核心 `MPL-2.0` 包（`BlockNote`、`BlockSuite`、`ical.js`）性质不同；若治理上要求连 devDependency 也避免使用其压缩器，可在 `vite.config.ts` 显式配置 `build.cssMinify: 'esbuild'` 或走 `postcss` 管线。

**选择 React `19.3.1` + Vite `8.4.6` 的核心工程理由**：
- **零自造商品基础设施**：Silan 未来 12 个月需覆盖无头无障碍原语、富文本动态笔记、轻日历、按需无边画布、`SurfaceSpecV1` 表格/图表与 Electron 薄壳（`v0.6`）。只有 React 19 能让上述全部宽松许可头部库以薄端口直接接入；选 Solid/Svelte 虽省 ~55 kB 基础包体，却会被迫手搓数千行无障碍弹层、日历与画布卡片宿主，直接违背 [AGENTS.md](../../AGENTS.md) 的全局优雅原则。
- **React 19 原生契合七层设计系统**：`ref` 作为普通 prop 传递（彻底消除 `packages/ui` 中繁琐的 `forwardRef` 样板），原生 `useSyncExternalStore` 零开销订阅纯 TS `ThreadStateLedger`，且兼容 Vite 8 + `@vitejs/plugin-react@6.4.0` 的 Oxc 极速冷启与可选 React Compiler。

### 1.2 样式层选型：如何用机器守住 7 项已锁定设计基础与 AI 零乱写？

Silan 阶段 `1a + 1b` 已锁定极高精度的视觉物理规则，样式方案必须原生且低摩擦地承载以下 **6 项硬需求**：
1. **严格七层单向依赖**：`foundation` 唯一拥有原始色值/圆角/字阶定义，上层只能消费语义变量；
2. **拦截 AI 硬编码漂移**：机器确定性拦截 AI 随手写 `#333`、`rounded-[14px]`、`backdrop-filter: blur()`、`100dvh`、`font-weight: 700`（正文内）；
3. **Retina `@2x` 真物理 `0.5px` 发丝边**：`@media (min-resolution: 2dppx) { --hairline: 0.5px }` 配合多层 `inset 0 0 0 var(--hairline) ...` 阴影（[shape-elevation.md §3.2](../design/foundations/shape-elevation.md#32-精确阴影发丝边与微高光-css-token)）；
4. **Apple 同心圆角公式**：`R_inner = max(0, R_outer - padding)`（[shape-elevation.md §2.2](../design/foundations/shape-elevation.md#22-同心圆角必守公式与标准嵌套配方)）；
5. **亮/暗双态 + Display P3 渐进微调 + `prefers-reduced-motion` 双轨兜底**：`[data-theme="dark"]` 顶部 `0.5px` `--color-border-specular` 微高光、`@media (color-gamut: p3)` 仅微调 `--color-accent-solid`（[color.md §4.3](../design/foundations/color.md#43-品牌强调色与功能语义色-token克制且全线过-wcag-aa)）；
6. **原生承载 Base UI 状态属性过渡**：`&[data-starting-style]` / `&[data-ending-style]` / `&[data-popup-open]`，落实 [motion.md](../design/foundations/motion.md) 85% 零依赖 CSS 动效。

| 评估维度 | **方案 A：原生 CSS Variables + CSS Modules + `@layer`** *(默认推荐)* | **方案 B：Tailwind CSS v4 (`4.3.5` + `@tailwindcss/vite`)** *(锁 `@theme` 备选)* | **Vanilla Extract (`1.21.3`)** | **Panda CSS (`2.8.0`)** |
| :--- | :--- | :--- | :--- | :--- |
| **2026-12 版本与许可** | Vite 8 内置（**MIT**，零新增依赖） | `4.3.5` **MIT**（`@tailwindcss/node` 依赖 `lightningcss` **MPL-2.0**） | `1.21.3` **MIT**（+11 依赖与 Vite 插件） | `2.8.0` **MIT**（+5 编译器包） |
| **浏览器运行时体积** | **`0 KB` JS**（纯静态 CSS） | **`0 KB` JS**（若用 `tailwind-merge` 另加 `~7 kB`） | `0 KB` JS（动态 recipe 极小） | `0 KB` JS |
| **承接 `@2x 0.5px` 发丝边、暗态顶高光、P3 与同心圆角** | **原生 100% 直写标准 CSS**，与 7 份已锁定基础规范 1:1 对应，可读性最高 | 复杂复合阴影、`[data-theme="dark"]` 顶高光与 `data-starting-style` 仍需落回 CSS 变量或超长 utility 串 | 支持，但把 CSS 语法包成 TS 对象，写嵌套伪类与 `@media (min-resolution: 2dppx)` 较啰嗦 | 支持，需维护独立 `panda.config.ts` 映射表 |
| **七层单向依赖与跨包可移植性** | **极优**：`@layer foundation, primitives, components, ai, patterns, app;` 明确层叠优先级；`packages/ui` 不强绑宿主构建扫描器 | `apps/web` 与 `apps/ui-docs` 须显式声明 `@source` 扫描 `packages/ui`；默认内置色板/圆角须靠 `@theme { --color-*: initial; --radius-*: initial; --shadow-*: initial; }` 手动清空 | 强耦合 `@vanilla-extract/vite-plugin`（`.css.ts` 构建期执行），与纯 Node 测试运行器衔接摩擦高 | 生成 `styled-system/` 代码产物，增加 monorepo 同步与 AI 读码负担 |
| **防 AI 硬编码漂移的机器门禁精度** | **最高（100% AST 确定性）**：所有样式集中在 `*.css`/`*.module.css`，用 **MIT `postcss@8.5.35`** 一次 AST 遍历即可 100% 精准拦截非 `foundation` 文件中的原始颜色/圆角/`backdrop-filter: blur`/`vh`/`font-weight` | **需双轨门禁**：即使 `@theme` 清空默认色板，AI 仍习惯写任意方括号 `bg-[#f5f6f7]`、`rounded-[14px]`、`backdrop-blur-md`，必须同时对 TSX `className` 串和 CSS 文件做双套扫描 | TS 类型层面约束较强，但对 `calc()` / 原始字符串仍需静态检查 | TS 类型约束较强，但任意值逃生口仍需 lint |
| **退出 / 替换代价** | **最低**（纯 W3C 标准 CSS，10 年不过时） | 中（重写全部 JSX `className`） | 高（`.css.ts` 专用 DSL） | 高（Panda 专用 `css()`/`styled-system`） |

**维度一裁定**：
- **默认推荐（方案 A）**：全栈采用 **原生 CSS Custom Properties（`packages/ui/src/foundation/tokens.css`）+ CSS Modules（`*.module.css`）+ 标准 CSS `@layer` 声明**。零新增样式编译器、零运行时 JS、与 7 份基础规范 CSS 代码块 1:1 零翻译落盘，且 Gate v2 仅需一个纯 MIT `postcss` AST 检查器即可锁死全部视觉红线。
- **可选折中（方案 B，见文末决策点 1）**：若团队/AI 偏好在 `apps/web`（`application` 布局壳层）用原子类加速 Flex/Grid 排布，可保持 **`packages/ui` 六层 100% 纯 CSS Variables + CSS Modules**（确保设计系统纯净独立），仅在 `apps/web` 启用锁死默认色板与圆角的 **Tailwind CSS v4（`--color-*: initial; --radius-*: initial; --shadow-*: initial; --blur-*: initial;`）** 并配合 Gate v2 禁止任意方括号 `[...]` 与 `backdrop-blur*`。

---

## 2. 维度二：无头无障碍交互原语（`primitives` 层）

`packages/ui/src/primitives` 承担焦点陷阱与归还、WAI-ARIA 语义、键盘 Roving Tabindex、浮层碰撞翻转、滚动锁定与 Slot 组合，**绝不渗入 Silan 业务词表或固定皮肤**（[DESIGN_SYSTEM.md §2](../design/DESIGN_SYSTEM.md#2-七层逻辑架构与前后端协作边界)）。

### 2.1 四大无头无障碍原语库一手核验（2026-12）

| 评估维度 | **`@base-ui/react`** *(默认推荐)* | **`radix-ui`** *(统一包)* | **`react-aria-components`** | **`@ark-ui/react`** |
| :--- | :--- | :--- | :--- | :--- |
| **2026-12 版本与日期** | **`1.10.0`**（`2026-12-18`） | `1.9.1`（`2026-12-24`） | `1.23.0`（`2026-12-02`） | `5.40.3`（`2026-12-10`） |
| **SPDX 许可** | **MIT** | **MIT** | **Apache-2.0** | **MIT** |
| **React 19 兼容** | 原生（`^17 \|\| ^18 \|\| ^19`） | 原生（`^19.0`） | 原生（`^19.0`） | 原生（`>=18.0.0`） |
| **直接依赖数** | **仅 5 个**（含 `@floating-ui/react-dom`） | 55 个 `@radix-ui/*` 子包 | 8 个（含 `react-aria@3.54`、`react-stately@3.52`、`@internationalized/*`） | 69 个 `@zag-js/*` 状态机包 |
| **实测单原语 min+gzip** *(去 React)* | `Dialog` `24.8 kB` · `Toast` `27.0 kB` · `Drawer` `39.5 kB` · `Popover` `42.6 kB` · `Combobox` `55.5 kB` *(共享 utils + Floating UI，全套 8–10 个实际合并约 `65–85 kB`)* | 单 `Dialog`/`Popover` 约 `16–28 kB`（按子包组合，`radix-ui` 统一出口依赖树摇） | `52 kB+` 基础核心（多组件合并较重） | `Dialog` `22.2 kB`（按组件共享 `@zag-js/core`） |
| **组件完整性（直击 Silan 缺口）** | **44 组全覆盖**：`Dialog`、`AlertDialog`、**`Drawer`**（手势滑关+吸附点，替代 `vaul`）、**`Toast`**（队列+滑动关）、**`Autocomplete` & `Combobox`**（替代 `cmdk`）、`Popover`、`Menu`、`ContextMenu`、`Select`、`Tabs`、`Tooltip`、`PreviewCard`、`Slider`、`NumberField`、`Collapsible`、`ScrollArea`、`Field/Form`、`CSPProvider` | 缺 **`Drawer`**、缺 **`Combobox`/`Autocomplete`**、缺 **`NumberField`**；被迫再拼 `cmdk` / `sonner` / 自写抽屉，导致多套 Portal 与焦点管理割裂 | 无障碍与国际化行业标杆（含 `DatePicker`/`Calendar`、`Table`），但缺移动端手势滑关 **`Drawer`** | 极全（含 `Drawer`、`Combobox`、`DatePicker`、`Splitter`、`Toast`），跨 React/Vue/Solid |
| **组合模式（消除 20-prop 壳）** | **`render` prop**（`render={<Button />}` 或函数 `(props, state) => ...`），避开 `React.cloneElement` 陷阱，天然契合 React 19 `ref` | `asChild`（基于 `Slot` / `cloneElement`，在复杂 Ref 合并和嵌套组件时偶发脆弱） | Render props + Context Provider 组合（API 偏重，样板代码多） | `asChild` + Zag 状态机 Context |
| **与 [motion.md](../design/foundations/motion.md) 85% 原生 CSS 动效协同** | **极优**：原生暴露 `data-starting-style` / `data-ending-style` / `data-open`，退场动画结束前自动保活 DOM 节点，**零 JS 动画依赖即可实现可中断平滑退场** | 一般（关闭即卸载或需手动保活 `forceMount` + 监听 `animationend`） | 良好（`data-entering` / `data-exiting`） | 良好（`@zag-js/presence` 驱动 `data-state`） |
| **维护背景与长期风险** | MUI + 原 Radix 创始人 + Floating UI 核心团队全职主力投入，迭代最快 | WorkOS 收购后维持稳定维护，但新原语演进明显放缓 | Adobe 长期维护（极稳），但 `usePress` 拦截标准 DOM `onClick` 在接入 Tiptap/React Flow 时有微妙事件摩擦 | Chakra 团队维护活跃，但 69 个 Zag 状态机包对纯 React 项目属额外抽象层 |

### 2.2 替换边界与薄端口纪律

- **裁定**：**Adopt `@base-ui/react@1.10.0`（MIT）** 作为 `packages/ui/src/primitives` 唯一底层无头无障碍原语库。
- **零穿透隔离红线**（由 Gate v2 机械执行）：
  - `apps/web` 与 `apps/ui-docs` **严禁直接 `import` `@base-ui/react/*` 或 `packages/ui/src/primitives/*`**；
  - 所有上层消费经由 `packages/ui/src/{components,ai,patterns}` 公开导出与插槽（Slots）完成；
  - **替换代价可控**：若未来需要迁移至 `react-aria-components` 或 `radix-ui`，改动严格局限在 `packages/ui/src/primitives/*` 薄端口层，`components` / `ai` / `patterns` / `application` 业务代码零重写。

---

## 3. 维度三：动态笔记富文本编辑器（`NoteBlock[]` + `baseRevision` + 人工块保护 + `surface` 保真）

后端真源已锁定在 [packages/contracts/src/v03-cognition.ts#L21-L66](../../packages/contracts/src/v03-cognition.ts#L21-L66) 与 [packages/notes/src/edits.ts#L32-L160](../../packages/notes/src/edits.ts#L32-L160)：
- 8 种规范块类型：`heading | paragraph | list | code | quote | table | divider | surface`；
- 乐观并发锁：`baseRevision`（冲突抛 `RevisionConflictError` + `NoteBlockConflictDiff[]`，见 [packages/notes/src/types.ts#L83-L104](../../packages/notes/src/types.ts#L83-L104)）；
- 人工块硬保护：`author === "user"` 块禁止非 `"user"` 静默改删（`HumanBlockProtectedError`，见 [packages/notes/src/edits.ts#L145-L160](../../packages/notes/src/edits.ts#L145-L160)）；
- 严禁许可证红线：`BlockNote`（`MPL-2.0`）、`BlockSuite`（`MPL-2.0`）与 `Yjs`（墓碑复活违背 0 字节彻底遗忘）。

### 3.1 四大宽松许可编辑器底座一手核验（2026-12）

| 评估维度 | **Tiptap v3** *(默认推荐)* | **ProseMirror 直用** | **Lexical (`@lexical/react`)** | **Plate (`platejs`)** |
| :--- | :--- | :--- | :--- | :--- |
| **2026-12 版本与许可** | `@tiptap/{core,react,starter-kit,extension-table,extension-drag-handle-react,extension-bubble-menu,suggestion}` 统一 **`3.35.3`**（**MIT**，仅用核心开源包） | `prosemirror-state@1.4.4`、`prosemirror-view@1.45.0`（**MIT**，`2026-12-22`） | `lexical@0.54.0` + `@lexical/react@0.54.0`（**MIT**，`2026-12-25`） | `platejs@53.6.4`（**MIT**，基于 Slate，`2026-12-25`） |
| **React 19 兼容** | 原生（`^19.0.0`，v3 重写 React NodeView 与静态渲染） | 框架无关（需自写 React 桥接） | 原生（`>=18.x`） | 原生（`>=18.0.0`，含 `react-compiler-runtime`） |
| **实测 min+gzip 体积** *(按需懒加载)* | `StarterKit`（含 Core+PM）**`122 kB`** + `Table` 增量 `~12–15 kB` + `BubbleMenu` 增量 `~5 kB` + `DragHandle` 增量 `~10 kB`（整套 `~150 kB` 懒加载，纯对话页 `0 KB`） | `state + view` `57.5 kB`（加上 `tables` / `keymap` / `history` / `commands` / `inputrules` / 自写菜单后约 `95–115 kB`） | `lexical` 核心 `80.9 kB`（加表格/列表/链接/历史/React 插件约 `130+ kB`） | 核心 `116 kB`（不含扩展插件与 UI 套件） |
| **CJK 输入法（拼音/日文 IME）与选区稳定性** | **最高**（直通 `prosemirror-view@1.45.0` 十余年打磨的 `compositionstart/end` 处理） | **最高**（同内核） | 良好，但历史版本仍有边缘 IME 选区/回退波动 | 偏弱（Slate 核心长期存在 Android/Safari CJK 组合输入痛点） |
| **结构性风险与维护成本** | **低**：纯开源核心 MIT，可随时下钻原生 ProseMirror `Plugin`；注意**绝不引入**其付费 Pro / Hocuspocus / Yjs 协作扩展 | **高自研成本**：须自行手写 `800–1,500 LOC` React NodeView、斜杠菜单、选区浮栏与拖拽把手，违背不重复造商品设施原则 | **两大硬伤**：① 仍处 `0.x` 高频破坏性变更；② **`@lexical/react@0.54.0` 硬依赖 `@lexical/yjs` 并声明 `peerDependencies.yjs >= 13.5.37`**，与 Silan `BOUNDARY-2` 禁 `Yjs` 红线直接摩擦 | **两大硬伤**：① 深度绑定 Tailwind + Radix + shadcn 生态与 Silan Base UI + CSS Modules 架构相左；② `v53` 高频大版本升级税重 |

### 3.2 结构化根治 `fd0f6d0` 两大历史顽疾（Schema 级保证，非补丁堆叠）

1. **用 ProseMirror 独立原子节点 `silanSurface` 永久杜绝「相邻段落保存降级 `surface` 块」**：
   - **历史教训复盘**：`fd0f6d0` 旧版 `noteBlockAdapter.ts` 曾缺 `surface` 分支；即便后续补丁 `noteSurfaceGuard.ts` 也只是把 `surface` 塞进普通 `type: "paragraph"` 节点再挂 `attrs: { blockKind: "surface", editable: false }` 配合 `filterTransaction` 拦截。这种做法本质上仍是“在可编辑段落里借壳”，任何回车拆分、退格合并、全选粘贴或序列化边缘分支都有把 `surface` 降级为普通 `paragraph` 的结构隐患。
   - **新前端结构性根解**：在 Tiptap v3 中注册一等公民自定义节点 **`SilanSurfaceNode = Node.create({ name: 'silanSurface', group: 'block', atom: true, selectable: true, draggable: true, isolating: true })`**（**零文本内容槽 `content: ''`**）：
     - 节点属性原样锁死 `{ blockId, rawContent, contentHash, author, actorId, revision, sourceRef }`，以不可变不透明载荷（Opaque Payload）往返序列化，**永远不经过 Markdown/Turndown 编解码**；
     - 通过 `ReactNodeViewRenderer` 在节点内直接挂载 Silan 声明式 `SurfaceSpecV1` 渲染器（如报价试算器、对比表、清单卡），并标明 `contentEditable={false}`；
     - ProseMirror Schema 引擎从数学上保证了相邻段落的键入、回车、合并、格式化**绝对不可能**破坏或降级 `silanSurface` 节点；叠加轻量 `filterTransaction` 防御纵深，禁止普通编辑事务静默改动或删除 `silanSurface`（仅显式点击卡片「移除」或触发受控 `SurfaceSpec` 演进动作才允许生成对应 op）。
2. **用独立纯 TS 三方并发规划器（`noteReconciler.ts`）杜绝并发冲突误删与手改覆盖**：
   - **稳定 `blockId` 与静默归属**：所有顶层块（`heading` / `paragraph` / `list` / `codeBlock` / `blockquote` / `table` / `horizontalRule` / `silanSurface`）携带 `blockId`、`author`、`contentHash`（`keepOnSplit: false`，回车拆出的新段自动获新 `blk_*` 与 `author: "user"`，绝不污染原段归属）。严格遵守 [color.md §5](../design/foundations/color.md#5-用法规范与严禁场景) **不在正文画彩色竖线或色块标注归属**，归属信息收于拖拽把手菜单内按需查看。
   - **零 DOM 纯 TS 三方合并**：将 `(baseBlocks, localBlocks)` diff 与 `409 revision_conflict` 后的三方规划 `(baseBlocks, serverBlocks, localBlocks)` 抽离为**零 Tiptap/零 React 依赖的纯 TS 模块**（`node --test` 100% 确定性覆测）：
     - 仅当本地修改块集与服务端变更块集**严格不相交**且 `baseBlocks` 完整时，自动将本地无冲突 `NoteEditOp[]` 变基重放至新 `serverRevision`（**绝不误删服务端新增段落**）；
     - 凡遇**同块并发修改**、`human_protected` 冲突或基线缺失，**立即停止自动重放**，在编辑器顶部展示 [voice-copy.md §3](../design/foundations/voice-copy.md#3-零开发者黑话底层动作人话转译表) 规定的冷静冲突条，完整保留用户手改与服务端版本供逐段抉择；
     - 订阅 `WsHub` 的 `note.updated`（[note-events.ts#L45-L66](../../apps/daemon/src/s2/note-events.ts#L45-L66)）：编辑器无本地脏改时原位刷新并保留光标；有未保存手改时立即经三方规划器无损合并，绝不冲掉正在打字的中文输入法草稿。

---

## 4. 维度四：流式 Markdown 与代码高亮

核心约束来自 [motion.md §4.1–§4.2](../design/foundations/motion.md#4-ai-运行态静谧动效纪律anti-slop-红线) 与 [typography.md §6.2](../design/foundations/typography.md#62-中英混排与标点纪律)：**零 `filter: blur()` 糊字入场、零闪烁跳动、`60–240 Hz` `rAF` 真实时间平顺落纸、中文标点紧贴加粗 `**「中文」**` 不炸裂、代码块高亮绝不阻塞主线程**。

### 4.1 流式 Markdown 候选对比（2026-12 一手实测）

| 评估维度 | **方案 A：`remend` + `react-markdown` + `remark-gfm` + `remark-cjk-friendly`** *(默认推荐)* | **方案 B：`streamdown/core` + `@streamdown/cjk` + `@streamdown/code`** *(一体备选)* | **方案 C：`remend` + `marked` + 自写 React 渲染器** |
| :--- | :--- | :--- | :--- |
| **2026-12 版本与许可** | `remend@1.5.3`（**Apache-2.0**）+ `react-markdown@10.1.0`（**MIT**）+ `remark-gfm@4.0.1`（**MIT**）+ `remark-cjk-friendly@2.3.6` + `remark-cjk-friendly-gfm-strikethrough@2.3.5`（**MIT**） | `streamdown@2.8.4`（**Apache-2.0**）+ `@streamdown/cjk@1.0.8`（**Apache-2.0**）+ `@streamdown/code@2.0.2`（**Apache-2.0**） | `remend@1.5.3`（**Apache-2.0**）+ `marked@18.4.4`（**MIT**，0 依赖） |
| **实测 min+gzip 体积** *(不含 Shiki)* | **`~55–62 kB`**（`remend` `11.1` + `react-markdown` `37.3` + 扩展约 `10–14 kB`） | **`149 kB`**（`/core`）；默认全量入口高达 **`199 kB`**（因内置 `rehype-raw` + `parse5`） | **`~32 kB`**（`11.1 + 21.2 kB`） |
| **未闭合流式语法防闪烁** | **极优**：复用 Vercel 官方抽离的 0 依赖 `remend@1.5.3` 实时补全未闭合 `**` / `` ` `` / `[link](` / 代码围栏，配 `~60 LOC` 块级 `React.memo` 冻结已完成段落 | **极优**：内建 `remend@1.5.3` + 块级切分 + `rehype-harden` 安全链接加固 | 良好，但须自写整套 Token → React 节点映射（易超百行并漏安全链接校验） |
| **中文 CJK 混排与标点** | **极优**：直用 `remark-cjk-friendly@2.3.6` 根治 CommonMark `**「中文，」**` 标点边界失效跳动 | **极优**：`@streamdown/cjk@1.0.8` 底层即封装 `remark-cjk-friendly` | **短板**：`marked` 缺原生 `remark-cjk-friendly` 生态，中文紧贴加粗边界易破 |
| **样式耦合与 [motion.md](../design/foundations/motion.md) 合规** | **100% 纯净**：零 Tailwind、`tailwind-merge` 依赖，通过 `components` 映射直吃 Silan CSS Tokens（`strong { font-weight: 600 }`、`15px/24px`、`text-autospace: normal`），**零 `blurIn` 隐患** | 依赖 `tailwind-merge@3.7.1`，默认内置 Tailwind class 与 **`animated={{ animation: "blurIn" }}`**（若采纳必须硬关 `animated={false}` 并经 `components` 或 `[data-streamdown]` 覆写样式） | 100% 纯净，但安全 HTML 过滤与表格/任务列表渲染需自补 |
| **安全默认（防 XSS）** | **高**：默认不渲染原始 HTML（零 `rehype-raw` / `parse5`），仅放行白名单 `http:`/`https:`/`mailto:` 链接 | 用 `/core` 入口可去掉 `rehype-raw`，另内置 `rehype-harden` | 须严格避免 `dangerouslySetInnerHTML` |

### 4.2 代码高亮与按需代码差异（`0 KB` 首屏 + Web Worker 不掉帧）

- **代码高亮（按需懒加载）**：**`@shikijs/core@4.8.2` + `@shikijs/engine-javascript@4.8.2` + `@shikijs/stream@4.8.2`（全 `MIT`，核心 `65.3 kB` + `0.93 kB` gzip，仅在对话或笔记实际出现代码块时异步加载，日常纯文用户 `0 KB` 首屏成本）**。
  - **关键技术选型**：必须采用 **`createJavaScriptRegexEngine()`** 替代默认 Oniguruma WASM 引擎——省去 `~650 KB` `.wasm` 文件且不触碰严格 CSP 的 `wasm-unsafe-eval`；高亮计算全部移入独立 **Web Worker**，通过 `@shikijs/stream` 增量吐出已着色行，杜绝 `120–240 Hz` 流式滚动掉帧与白闪回退；主题采用 Shiki CSS Variables 映射至 Silan `[data-theme="dark"]` 语义色阶，零违和感。
- **差异对照（按需懒加载）**：普通笔记/文案/合同对比直接复用根仓已装 **`diff@9.0.0`**（`BSD-3-Clause`）渲染干净词/行级 Diff；仅在代码空间查看源码补丁时懒加载 **`@codemirror/state@6.7.6` + `@codemirror/view@6.44.5` + `@codemirror/merge@6.13.0`**（`MIT`，非代码用户 `0 KB`）。
- **流式落纸节奏（`rAF` 真实时间驱动）**：在 `packages/ui/src/ai/StreamingText` 薄端口内用 `requestAnimationFrame`（`dt` 钳位 `<= 50ms`）按自然帧节拍合并高频 SSE token（避免单帧内 10 次 React 重渲染），`prefers-reduced-motion: reduce` 下直接整块干净追加，**绝不加 `filter: blur()` 或逐字弹跳动画**。

---

## 5. 维度五：服务端缓存、纯 TS 状态对账器（`ThreadStateLedger`）与零双份 `packages/contracts`

### 5.1 架构反转：纯 TS `ThreadStateLedger` 独占对账真相，框架状态层退居薄适配壳

吸取 Alma PM-011 生产事故（[alma-vs-silan-architecture-audit-analysis.md §2.1](alma-vs-silan-architecture-audit-analysis.md#21-pm-011客户端状态对账与流式回合覆写最高时效性)）与 `fd0f6d0` 多源竞态教训，新前端彻底打破“组件 `useState` + `react-query` 直接覆盖缓存 + 散装 WS 监听器”的旧模式，按三层解耦：

```text
Daemon (HTTP 快照 snapshotCursor + SSE POST流 + WsHub 单调 cursor)
   │
   ▼  [Thin Transport: typed fetch + eventsource-parser + WsClient/partysocket]
   │  (强制校验 @silan/contracts 契约；切页/卸载只退订，绝不发 /stop)
   ▼
┌────────────────────────────────────────────────────────────────────┐
│  ThreadStateLedger (零框架纯 TS · apps/web/src/ledger/ · FE-W1 首门禁) │
│  独占 9 规则确定性状态机：                                            │
│  ① 单调 cursor/snapshotCursor/requestedAt 栅栏                        │
│  ② snapshotCursor < localAppliedCursor 的过期 HTTP/SWR 快照拒绝覆写流态 │
│  ③ 410 compartment_shredded / compartment.shredded 墓碑物理清缓存防回魂 │
│  ④ 同一 suspendedFiberId 跨入口单次提交锁                             │
│  ⑤ 结构化 409 (already_settled / wake_rejected / revision_conflict…)分流│
│  ⑥ 离页/断连仅标记 detached，零误杀 /stop                             │
│  ⑦ 主动 /stop 后建立终态栅栏，丢弃迟到流片段                           │
│  ⑧ 离页 Outbox 60s 合批幂等合并 + immediate_approval 0 延迟直通       │
│  ⑨ daemon_restart interrupted 与 replayForbidden: true 硬锁禁重放     │
└────────────────────────────────────────────────────────────────────┘
   │  getState() / subscribe() (React 19 useSyncExternalStore 零胶水直连)
   ▼
Thin React Shell:
  - @tanstack/react-query@5.108.9 (仅管读多写少资源：Spaces/Notes/Today/Wiki/Grants；
    任何对话/运行快照拉取必须先经 ledger.reconcileSnapshot() 过滤!)
  - zustand@5.1.1 (386 B gzip，仅管纯瞬态界面态：侧栏宽/折叠、右栏页签、命令面板开关)
```

| 关注点 | 候选对比（2026-12 实查） | 实测 min+gzip | 许可 | 裁定与职责边界 |
| :--- | :--- | :---: | :---: | :--- |
| **核心对账状态机** | **Build：`ThreadStateLedger`**（纯 TS，0 依赖，`apps/web/src/ledger/`） | `~2–4 kB` | 自有 | **Build（`FE-W1` 首条必过门禁）**：无浏览器即可经 `node --test` 跑 100% 确定性竞态单测，未来桌面/移动端可直接复用。 |
| **服务端只读资源缓存** | **`@tanstack/react-query@5.108.9`** vs 手写 `fetch` 缓存 | **`14.0 kB`** | **MIT** | **Adopt（薄壳）**：处理 Spaces / Notes / Wiki / Today / Grants 的请求去重、错误重试、缓存失效与乐观回滚；**硬规矩：严禁绕过 `ThreadStateLedger` 直接把 HTTP 线程快照覆盖到流式状态**。 |
| **局部瞬态 UI 状态** | **`zustand@5.1.1`** (`386 B`) vs `jotai@3.1.1` (`3.54 kB`) vs 纯 React Context + `useSyncExternalStore` | **`386 B`** | **MIT** | **Adopt `zustand@5.1.1`**（体积几乎为零，且 `FE-W3` 懒加载 `@xyflow/react@13.1.0` 内部即依赖 `zustand@^5`，天然零双份状态库；纯 `ThreadStateLedger` 直接由 React 19 `useSyncExternalStore` 订阅，不强制经由 Zustand）。 |
| **POST-SSE 流解析** | **`eventsource-parser@4.1.3`**（0 依赖） | **`1.82 kB`** | **MIT** | **Adopt**：浏览器原生 `EventSource` 不支持 `POST` Body 与自定义 Header，该包为标准 WHATWG SSE 状态机，零手写分帧。 |
| **WS 单调游标追赶** | **`partysocket@1.3.0`**（`4.07 kB`）vs 薄原生 `WebSocket` 封装（`~90 LOC`） | `4.07 kB` / `<1.5 kB` | **MIT** | **Adopt `partysocket@1.3.0`**（动态 `url: () => ...?afterCursor=${ledger.cursor}` 自动退避重连，收到 `C-5` 中继 `replaced` 终态时显式调 `ws.close()` 永久停连；或按需以 90 LOC 原生 `WebSocket` 替代，退出成本极低）。 |

### 5.2 `packages/contracts` 在浏览器构建中的「零双份镜像」消费方案

实查本地源码 [packages/contracts/src/v05-s2.ts#L440-L450](../../packages/contracts/src/v05-s2.ts#L440-L450) 与 [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)：
- 当前唯一阻碍浏览器构建的 Node 残留即 `v05-s2.ts#L448` 的 `Buffer.byteLength(s, "utf8")`；其余 27 个契约文件仅依赖 `zod`（[tests/boundary.test.ts#L250-L254](../../tests/boundary.test.ts#L250-L254) 已机械锁定）。
- **零双份落地闭环（G1 前置冻结，对接 [silan-evolution-plan.md §3.1](../plans/silan-evolution-plan.md#31-零手工双份契约前后端完全并行的机制保障)）**：
  1. 将 `v05-s2.ts#L448` 替换为标准 Web/ES `TextEncoder`（`S2_CONTRACT_UTF8_ENCODER.encode(s).byteLength`）；
  2. 新增 `packages/contracts/package.json`（`"name": "@silan/contracts"`, `"type": "module"`, `"sideEffects": false`），**同时暴露根出口与按域细粒度子出口**（`./runtime`、`./notes`、`./surface`、`./canvas`、`./grants`、`./s2`、`./today`），确保 Vite 8 / Rolldown 仅打包前端真实引用的 Schema；
  3. 新增 `tsconfig.contracts-browser.json`（`"types": []`, `"lib": ["ES2024"]`, 禁止 Node 全局类型）接入 `tsc --noEmit` 门禁，并在 `BOUNDARY-3` 拦截 `packages/contracts/src/**` 出现非字面量 `Buffer` / `process` / `global` / `require`；
  4. **浏览器包体治理（针对 `zod@4.6.7` 完整包 `93.4 kB` gzip）**：
     - 界面与视图层一律使用 **`import type { ... } from "@silan/contracts/*"`**（TS 编译期完全剥离，**`0 KB` 运行时体积**）；
     - 仅在真正需要运行时反序列化防线的边界（`SurfaceSpecV1Schema`、`CanvasDocumentSchema`、`ThreadStateLedger` 关键入站帧与 `409`/`410` 错误体）按子出口引入运行时 Schema，依赖 Vite 8 Rolldown 树摇与懒加载分包隔离。

---

## 6. 维度六：高频交互与 `FE-W3` 按需懒加载能力包（全量核验 + 非目标页 `0 KB` 首屏）

所有 `FE-W3` 能力（`Today` 日历、无边画布、`SurfaceSpecV1` 图表/大表格、列表拖拽排序、离线二维码）均通过 Vite 8 动态 `import()` 拆入独立异步 chunk，**主对话与动态笔记首屏增量成本严格为 `0 KB`**。同时与阶段 `1b` 已锁定的 **`lucide-react@1.96.0`**（`ISC`，0 依赖，经 `packages/ui/src/primitives/Icon` 自动注入 `absoluteStrokeWidth`）及按需 **`motion@15.0.3`**（`MIT`，优先用 `motion/react-mini` `3.42 kB` WAAPI 或懒加载 `LazyMotion + domAnimation` 承担 15% 手势/共享指示条/退场动效）无缝协同。

| 能力场景 | 2026-12 候选对比（版本 · 许可 · 实测 min+gzip） | 裁定与分包策略 | 关键依据与替换边界 |
| :--- | :--- | :--- | :--- |
| **命令面板 / 快捷搜索（`⌘K`）** | **`@base-ui/react@1.10.0` `Dialog + Autocomplete`**（MIT，**`0 KB` 增量**）<br>vs `cmdk@1.1.1`（MIT，`~4.9 kB` 自身 + 强拽 `@radix-ui/react-dialog@^1.1.6`，自 `2025-08-27` 未更新）<br>vs `kbar@1.1.0`（MIT，拽入 `fuse.js` + `@radix-ui/react-portal` + `@tanstack/react-virtual`） | **Build 薄组合（`~90 LOC`）于 Base UI**（`FE-W2`） | 彻底避免引入停滞的 `cmdk` 及第二套 Radix Dialog 焦点陷阱；搜索过滤直接复用 Base UI `Autocomplete` + daemon FTS5 / 轻量本地匹配。 |
| **桌面可拖拽三栏分栏** | **薄指针原语 `SplitPaneHandle`（`<= 95 LOC`, `< 1.5 kB`）**<br>vs `react-resizable-panels@4.28.1`（MIT，**实测 `58.0 kB` gzip**） | **Build 薄原语（`<= 95 LOC`）**（`FE-W2`） | `react-resizable-panels` v4 体积暴增至 `58 kB` 且以百分比主导；Silan 三栏有严格像素守恒红线（`200–280 / min 520 / 320–560px` + 自动收折左栏），95 行无障碍 `role="separator"` + `setPointerCapture` + `rAF` 更精准且零膨胀。 |
| **虚拟列表（长对话 / 记忆 / 笔记）** | **`virtua@0.56.1`**（MIT，0 依赖，**`11.1 kB`**, `2026-12-18`）<br>vs `@tanstack/react-virtual@3.15.4`（MIT，`13.8 kB`, `2026-12-18`）<br>vs `react-virtuoso@4.18.27`（MIT，0 依赖，`21.8 kB`） | **Adopt `virtua@0.56.1`**（对话/信息流）；按需可选 `@tanstack/react-virtual` 供大表虚拟行（`FE-W2/W3`） | 对话消息高度高度动态（展开思考链、代码块、审批卡）且需上滚拉历史不跳屏，`virtua` 零依赖内置自动测量与反向锚定，比 TanStack Virtual 省去大量手写偏移修正代码；包裹在 `primitives/VirtualList` 后随时可换。 |
| **对话智能贴底滚动** | **`use-stick-to-bottom@1.1.6`**（MIT，0 依赖，**`2.65 kB`**，React 19 兼容） | **Adopt**（`FE-W2`） | 精准配合 [motion.md §4.1](../design/foundations/motion.md#41-六种基础原子动效标准配方) `≤ 24px` 贴底阈值与用户上滚立即让权，零抢滚。 |
| **轻量系统通知（Toast）** | **`@base-ui/react@1.10.0/toast`**（MIT，**`0 KB` 增量**，共享浮层体系）<br>vs `sonner@2.0.8`（MIT，`9.85 kB`，自带 CSS） | **Adopt Base UI `Toast`**（`FE-W1`） | 统一 `z-toast: 70`、`data-starting-style` 退场动画与 `aria-live` 语义，消除外部皮肤覆盖成本。 |
| **`Today` 轻日历与日期（`FE-W3` 懒加载）** | **`@daypicker/react@10.0.3`**（MIT，封装 `react-day-picker@10.0.3` + `date-fns@4.4.0`，**`21.2 kB`**，`2026-12-13`）<br>*(排除商业/GPL `FullCalendar`)* | **Adopt（懒加载 `today` chunk，`0 KB` 首屏）** | 零手写闰年/周序/键盘网格/本地化，与 `date-fns@4.4.0`（按需函数树摇）统一全站日期处理，避免引入两套日期库。 |
| **无边画布与自动排版（`FE-W3` 懒加载）** | **`@xyflow/react@13.1.0`**（MIT，React 19 + Zustand 5 原生，**`92.4 kB`**，`2026-12-10`）+ **`@dagrejs/dagre@3.1.5`**（MIT，**`17.4 kB`**）+ 可选 **`d3-hierarchy@3.1.3`**（ISC，**`5.79 kB`**）+ **`zundo@2.3.0`** *(实查真版本为 `2.3.0` 而非旧文档笔误的 `5.1.0`)*（MIT，**`691 B`**，兼容 `zustand@^5`） | **Adopt（懒加载 `canvas` chunk，`0 KB` 首屏）** | 唯一同时满足「原生 React DOM 活态卡片内嵌（Tiptap + `SurfaceSpecV1`）+ 视口裁剪 + MIT 许可 + Obsidian JSON Canvas 1.0 `.canvas` 互操作」的底座。**明确排除** `tldraw`（非 OSI 商业水印）、`BlockSuite`（`MPL-2.0`）、`elkjs`（`EPL-2.0/GPL-3.0` + 2MB+）、`Yjs`（违背 0 字节彻底遗忘）。*(注：`@xyflow/react` 法律属纯 MIT，项目政策倡议商业隐藏右下角署名时购买 Pro 支持，见决策点 5)*。 |
| **`SurfaceSpecV1` 结构化表格（`FE-W3` 懒加载）** | **`@tanstack/react-table@9.3.8`**（MIT，`2026-12-25`，v9 模块化树摇：基础排序/过滤仅 **`10.3 kB`**，全量 `37.2 kB`，原生兼容 React Compiler） | **Adopt（懒加载 `surface-table` chunk，`0 KB` 首屏）** | 相比 v8 减重且内存降幅显著，纯无头逻辑直吃 Silan CSS 表格 Token 与 `tabular-nums`。 |
| **`SurfaceSpecV1` 声明式图表（`FE-W3` 懒加载）** | **模块化 `@visx/{shape,scale,axis,grid,tooltip}@4.0.0`**（MIT，**`41.3 kB`**，**零 `@react-spring/web` 依赖**）<br>vs `@visx/xychart@4.0.0`（MIT，`76.3 kB`，依赖 `@react-spring/web`）<br>vs `recharts@3.11.3`（MIT，**`196 kB`**，竟传递依赖 `@reduxjs/toolkit + react-redux + immer`）<br>vs `uplot@1.6.32`（MIT，`23.2 kB`，Canvas2D 难吃 CSS 变量）<br>vs `echarts@6.1.0`（Apache-2.0，`58 MB` unpacked / `~140+ kB` 树摇） | **Adopt 模块化 `@visx/{shape,scale,axis,tooltip}@4.0.0`（懒加载 `surface-chart` chunk，`0 KB` 首屏）** | 原生 SVG 矢量渲染，100% 消费 Silan `--color-accent-solid`、`--color-border-hairline`、`tabular-nums` 与亮/暗切换，零 Redux/React-Spring 冗余；微型趋势线沿用 `<= 60 LOC` 纯内联 SVG。 |
| **列表/模块拖拽排序（`FE-W3` 懒加载）** | **`@atlaskit/pragmatic-drag-and-drop@4.0.2`**（**Apache-2.0**，`2026-12-20`，原生 HTML5 DnD + hitbox，按适配器仅 `~3–5 kB`）<br>vs `@dnd-kit/react@0.5.4`（MIT，`35.4 kB`，仍处 `0.x`）<br>*(严禁 `react-grid-layout` 2D 仪表盘膨胀)* | **Adopt `@atlaskit/pragmatic-drag-and-drop@4.0.2`（懒加载）** | 稳定 `v4`、极轻、框架无关、键盘友好；简单 1D 抽屉列表排序亦可在已加载 `motion` 时零增量复用 `Reorder`。 |
| **离线配对二维码（`silan-ime` M5 / 设备配对）** | **`uqr@0.1.3`**（MIT，0 依赖，**`4.48 kB`**）<br>vs `lean-qr@2.7.4`（MIT，0 依赖，`3.66 kB`）<br>*(避开 `qrcode@1.5.4` 拽入 `pngjs`/`yargs`)* | **Adopt `uqr@0.1.3`（懒加载设置弹窗，`0 KB` 首屏）** | 纯内存生成 SVG 矩阵，零外发、零 Canvas 依赖，完美适配 `<origin>/pair#token=...`。 |
| **已锁定图标与按需动效协同** | **`lucide-react@1.96.0`**（**ISC**，0 依赖，`~0.3–0.5 kB`/枚）+ **`motion@15.0.3`**（**MIT**，`motion/react-mini` **`3.42 kB`** WAAPI；按需 `LazyMotion + domAnimation` `~18 kB`） | **已于阶段 `1b` 定稿方向，待 `FE-W1` 经薄端口安装** | 严格封装在 `packages/ui/src/primitives/{Icon,Motion}`：图标锁死 5 档光学线宽补偿；85% 动效用原生 CSS/WAAPI，15% 复杂手势/共享滑块/退场按需经 `motion` 薄端口接入。 |

---

## 7. 维度七：设计系统工作台（`apps/ui-docs` Studio）与 AI 可消费组件清单

[DESIGN_SYSTEM.md §1 & §4](../design/DESIGN_SYSTEM.md#1-单一机器真源区分未来路径约定与当前可导入事实) 规定：`apps/ui-docs` 仅作旁路文档消费者，展示七层公开契约与确定性示例，**严守零应用业务接线、零真实 daemon I/O**；同时吸收 Lobe UI（`llms.txt` / Agent 友好目录）、Adobe Spectrum（Design Data 结构化清单）、Fluent UI（Slots 解剖）与 Storybook 11（组件清单驱动发现）的先进经验，避免 AI 口头编造未导出 API。

### 7.1 四种 Studio 方案横向评估（2026-12 一手核验）

| 评估维度 | **方案 A：轻量 Vite 8 定制 Studio + `oxc-parser` 清单生成器** *(默认推荐)* | **方案 B：Storybook `11.1.0` (`@storybook/react-vite`)** *(备选)* | **Ladle (`@ladle/react@5.1.1`)** *(排除)* | **Histoire (`1.0.0-beta.7`)** *(排除)* |
| :--- | :--- | :--- | :--- | :--- |
| **2026-12 版本与许可** | 复用已装 `vite@8.4.6` + `react@19.3.1` + `oxc-parser@0.164.0`（全 **MIT**，~450–600 LOC） | `storybook@11.1.0` + `@storybook/react-vite@11.1.0`（**MIT**，`2026-12-22`） | `5.1.1`（MIT，**`2025-11-04` 停更**） | `1.0.0-beta.7`（MIT，仍为 beta） |
| **Vite 8 & TypeScript 7.0.2 兼容性** | **100% 原生兼容**：不依赖 TS 内部 AST，无需升级根仓 `typescript@7.0.2` | 支持 Vite 8，但 **React docgen 硬要求 `typescript >= 7.1`**（与当前 `7.0.2` 冲突，须升至 `7.1.2` 或双装 TS 6+7） | **不兼容 Vite 8**（硬绑 `vite@^6.0.5` 与 `@vitejs/plugin-react@^4.3.4` + Babel 7 共 38 依赖） | 偏向 Vue/Svelte，拽入 49 个重依赖（`rollup`/`esbuild`/`jsdom`/`shiki@3`/`markdown-it`） |
| **总维护成本与依赖膨胀** | **极低**：0 新增框架依赖、构建快如主应用、CI 维护面最小 | **中高**：核心 `15.9 MB` unpacked + addons + 双层 manager/preview iframe 配置税 | 停维风险高 | 非 React 主力生态，测试维护成本高 |
| **亮暗 × `1280/728/390` + Reduce Motion + `@2x` 实时切** | **一等原生**：顶栏一键同屏对比亮暗与三档视口宽度（真独立 iframe 隔离媒体查询）、切换 `data-motion="reduced"` 与 `0.5px` 发丝边放大镜，天然兼容 [verify-prototype.mjs](../../scripts/verify-prototype.mjs) | 需组合 viewport / backgrounds / themes 多插件；三宽同屏矩阵不如定制壳直观 | 仅基础单窗切换 | 仅基础预览 |
| **从真实代码自动生成 AI 可消费 `ui-manifest.json`** | **完美同源**：`scripts/generate-ui-manifest.ts` 用 `oxc-parser` 扫描 `packages/ui/src/<layer>/index.ts` 与 `*.examples.tsx`，直接吐出带 **层属、公开导出、Props/Slots 类型摘要、确定性示例索引** 的 `docs/design/ui-manifest.json`（v2），CI 校验 0 漂移 | **原生优秀**：v11 默认开启 `componentsManifest: true` 输出 `manifests/components.json` 并配 `@storybook/addon-mcp`，但仍需桥接同步至 Silan `docs/design/ui-manifest.json` 七层契约 | 仅有极简 `meta.json` 路由索引，无 Props/Slots 清单 | 无标准 React AI 清单 |
| **零 daemon I/O 边界保障** | 极其清晰：`apps/ui-docs` 仅消费 `@silan/ui/*` 与只读合约 Fixtures，由 `BOUNDARY-3` + `DESIGN-SYSTEM-V2` 100% 锁死 | 同上需在 `.storybook` 及 stories 上额外加导入门禁 | 同左 | 同左 |

### 7.2 推荐 Studio 架构：一份代码真源同时驱动「人看的工作台」与「AI 读的清单」

- **目录与文件约定（`FE-W1` 落地）**：
  - `packages/ui/src/<layer>/<Component>/<Component>.tsx` + `<Component>.module.css` + `<Component>.examples.tsx`（声明确定性只读示例：`Default` / `Dark` / `Disabled` / `Error` / `LongCJK` 等，仅消费静态常量或 `@silan/contracts` 只读 Fixtures）；
  - `scripts/generate-ui-manifest.ts`（`oxc-parser` + `postcss`）自动产出 `docs/design/ui-manifest.json`（v2）；
  - `apps/ui-docs/src/`（约 500 LOC 薄壳）直接导入 `docs/design/ui-manifest.json` 与 `import.meta.glob('../../packages/ui/src/**/*.examples.tsx')`，自动按 `foundation → brand → primitives → components → ai → patterns` 渲染侧栏导航、Props/Slots 文档表、Token 查表与 `1280/728/390 × 亮暗 × Reduce Motion` 实时检验台——**零手写第二份路由表、零业务 Store、零网络请求**。
- **退出与升级弹性**：因所有示例均为标准 ESM 命名导出函数组件（与 CSF 规范高度同构），若未来组件数突破 100+ 且确需 Storybook 11 的 Chromatic / MCP / Vitest 交互回放生态，可机械包装为 `.stories.tsx` 平滑迁入，零前期锁死。

---

## 8. 维度八：Design System 门禁 v1 → v2 升级技术设计（兼容 TS 7 & Node ≥ 24）

### 8.1 仓库现状与技术约束核实

1. **现有 `tests/design-system.test.ts`（v1 Logo-only）**：已校验 `schemaVersion: 1`、七层 `layers` DAG（含拦截 `application → primitives`）、6 枚独立 Logo 完整性、`components: []` 防伪造、品牌禁词及前端三根目录 fail-closed 禁写（[tests/design-system.test.ts#L44-L57](../../tests/design-system.test.ts#L44-L57)）。
2. **现有 `tests/boundary.test.ts`**：采用正则 `extractModuleSpecifiers`（[tests/boundary.test.ts#L38-L56](../../tests/boundary.test.ts#L38-L56)），能抓基础 `import`/`export from`，但在多行注解、导出列表提取、JSX 内联样式检查与 `packages/ui` 内部七层细分上需要真正语法解析器升级。
3. **TypeScript `7.0.2` 硬现实**：实查 `node_modules/typescript/package.json` 证实，原生 Go 编译器 `typescript@7.0.2` 的默认出口 `"."` 仅返回版本号字符串，AST 与程序接口均位于 `./unstable/*`；严禁让核心 CI 门禁依赖 TS 7 不稳定内部 API。

### 8.2 静态解析器 Build vs. Adopt 评估（2026-12 一手核验）

| 候选工具 | 2026-12 版本与许可 | 依赖数 / 速度 | 原生支持 `.ts`/`.tsx` + `import type` + Export + JSX AST | 裁定与理由 |
| :--- | :---: | :---: | :---: | :--- |
| **`oxc-parser`** *(TS/TSX/ESM)* | **`0.164.0`**（**MIT**，`2026-12-22`） | 1 依赖（`@oxc-project/types`），Rust N-API **< 1ms/文件** | **100% 原生**：直接产出 `module.{staticImports, staticExports, dynamicImports}`（区分 `isType`）+ 完整 TS-ESTree `program` AST | **Adopt（首选）**：与 Vite 8 / Rolldown 同源，零 TS 7 内部 API 耦合，一次解析同时完成「导出校验 + 七层导入图 + Props/Slots 清单生成 + JSX 内联禁写检查」。 |
| **`postcss`** *(CSS AST)* | **`8.5.35`**（**MIT**，`2026-12-11`） | 3 极轻依赖（`25.4 kB`），**Vite 8 已内置依赖** | 原生无损解析标准 CSS / CSS Modules 全部 `Declaration` / `AtRule` / `Rule` | **Adopt（首选，零新增依赖）**：比 `css-tree@3.2.1`（`51.9 kB`）更轻且生态已随 Vite 8 就绪；严禁在门禁代码直接引入 `MPL-2.0` 的 `lightningcss`。 |
| `es-module-lexer` | `3.0.6`（MIT） | 0 依赖（`25.7 kB`） | **不支持** `.tsx` JSX 与 TS `import type` / `export interface`（Node `stripTypeScriptTypes` 亦不剥离 JSX） | **淘汰**：需额外叠一层转译器且无法读 JSX/Props AST。 |
| `ts-morph` | `29.1.0`（MIT） | 重型 OO 包装 + 内嵌旧式 TS 编译器 | 支持传统 TS 5/6，与 TS 7 原生 Go 架构割裂（IPC/双编译器税重） | **淘汰**：重包且违背零不稳定 TS API 原则。 |
| `dependency-cruiser` | `18.9.1`（MIT） | 18 依赖（`acorn` + `enhanced-resolve` + webpack 插件），纯 JS 较慢 | 仅管模块依赖图，无法校验 `ui-manifest.json` 导出/Props/示例与 CSS Token 红线 | **淘汰**：引入重引擎却只能覆写 1/5 需求，不如 `oxc-parser` + `postcss` 统一轻量闭环。 |

### 8.3 Gate v2 五大确定性校验支柱与 `ui-manifest.json` v2 契约

在 `FE-W0` 末期（落盘 `packages/ui` / `apps/web` / `apps/ui-docs` 首个非 Logo 文件**之前**），将 [docs/design/ui-manifest.json](../design/ui-manifest.json) 与 [tests/design-system.test.ts](../../tests/design-system.test.ts) 升级为 **v2**，全部运行在现有 `node --test` 与 `.github/workflows/ci.yml` 中：

1. **支柱 ① · `ui-manifest.json` v2 机器契约与零漂移锁**：
   - `schemaVersion: 2`，保留全部 v1 字段与 6 枚 Logo 字节/无依赖校验，新增：
     - `tokens`: 自动提取自 `packages/ui/src/foundation/*.css` 的全量合法 `--*` 自定义属性白名单；
     - `components`: 每个条目记录 `{ id, name, layer, entry, barrel, exportName, props: [{ name, type, required }], slots: string[], examples: [{ name, file, exportName }] }`。
   - CI 执行 `generateUiManifest(ROOT)` 并与仓内 `docs/design/ui-manifest.json` 深度比对——**任何手改清单或改完组件忘更新清单立即红灯**。
2. **支柱 ② · 真实公开导出双向校验（零伪造、零潜行组件）**：
   - 使用 `oxc-parser` `parseSync(file, src, { astType: 'ts' }).module.staticExports`：
     - **正向防伪造**：清单中登记的每个组件必须在 `packages/ui/src/<layer>/index.ts` 与 `packages/ui/package.json` `exports` 中存在真实非 type-only 公开导出，目标源码文件存在且非软链；
     - **反向防潜行**：`packages/ui/src/{components,ai,patterns}/index.ts` 中公开导出的每个 React 组件（大写驼峰非 type-only 导出）必须在 `ui-manifest.json` 登记并具备确定性示例。
3. **支柱 ③ · 确定性示例与零业务 I/O 校验**：
   - 每个组件至少关联 1 个 `*.examples.tsx` 文件，校验其真实导出了登记的示例名；
   - 扫描全部 `*.examples.tsx` 与 `apps/ui-docs/src/**`：经 `oxc-parser` 拦截任何 `fetch` / `WebSocket` / `EventSource` / `apps/web` / `apps/daemon` / `node:*` / `zustand` / `@tanstack/react-query` 导入或调用（仅允许 `@silan/ui/*` 与只读合约 Fixtures）。
4. **支柱 ④ · 七层单向静态导入图（封堵所有旁路与逃逸）**：
   - 解析全量 `packages/ui/src/**`、`apps/web/src/**`、`apps/ui-docs/src/**` 的 `staticImports`、`dynamicImports`、`export ... from` 与 `require()`，结合相对路径、`@silan/ui/<layer>` 子出口与 `tsconfig` 别名映射至 7 个逻辑层：
     - 严格执行 `manifest.layers` 允许依赖矩阵，阻断逆向依赖、循环依赖、平级互依（`brand ↔ primitives`）；
     - **硬锁 `application → primitives` 旁路**：不仅拦截 `apps/web` 导入 `@silan/ui/primitives` 或相对路径指向 `primitives/`，更在 `apps/web/src/**` **直接拦截底层无头库裸导入**（`@base-ui/react`、`lucide-react`、`motion` 等必须统一经 `@silan/ui/{components,ai,patterns}` 薄端口出口消费！）；
     - 延续并强化 `BOUNDARY-UI`：`packages/ui/src/**` 严禁 `zustand`、`@tanstack/react-query`、`apps/web/src/ledger`、`hono`、`ws`、`node:*` 及后端环包导入（`foundation`–`patterns` 保持 100% 纯 Props + 局部瞬态 UI）。
5. **支柱 ⑤ · 视觉与动效红线静态 AST 门禁（防 AI 幻觉破坏设计基础）**：
   - **CSS 门禁（`postcss@8.5.35` AST 遍历除 `packages/ui/src/foundation/tokens*.css` 外所有 `.css`/`.module.css`）**：
     - 禁止硬编码色值（`#hex`、`rgb()`/`rgba()`、`hsl()`/`oklch()` 非 Token 声明，仅豁免 `transparent` / `currentColor` / `inherit`）；
     - 禁止未登记圆角像素值（`border-radius` 仅允许 `0`、`var(--radius-*)` 或同心 `calc(var(--radius-*) - var(--space-*))`）；
     - 禁止假毛玻璃（任何含 `blur(` 的 `backdrop-filter` / `-webkit-backdrop-filter`，对齐 [color.md §2.3](../design/foundations/color.md#23-apple-的-liquid-glass-真正是什么我们现在具备条件吗)）；
     - 禁止流式糊字动效（`filter: blur(`，对齐 [motion.md §4.2](../design/foundations/motion.md#42-明确禁止的ai-炫技动效dont)）；
     - 禁止视口高度单位（`vh` / `dvh` / `svh` / `lvh`，对齐 [spacing-layout.md §4.1](../design/foundations/spacing-layout.md#41-视口高度与安全区工程红线)）；
     - 禁止违规字重（`100` / `200` / `300` / `800` / `900`，对齐 [typography.md §4](../design/foundations/typography.md#4-字重体系weight-discipline)）；
     - 禁止引用未在 `foundation/tokens*.css` 声明的幽灵 CSS 变量（校验所有 `var(--*)` 命中白名单）。
   - **TSX 门禁（`oxc-parser` JSX AST 遍历）**：
     - 拦截内联 `style={{ ... }}` 中的硬编码色值、`borderRadius` 魔数与 `backdropFilter: "blur(...)"`（仅放行动态布局几何如 `transform` / `--panel-width` 等自定义变量注入）；
     - 若启用可选 Tailwind v4，同步拦截 JSX `className` 中的任意值方括号 `[...]` 与 `backdrop-blur*`；
   - **品牌卫生全覆盖**：延续 [scripts/brand-terms.ts](../../scripts/brand-terms.ts) 对 `ui-manifest.json` 及全部前端源码/样式的零禁词扫描，并为上述全部 5 条支柱编写成套负例单测（沿用 v1 `assertFixtureFails` 模式，确保任何绕过 100% 确定性失败）。

---

## 9. 新前端 Build vs. Adopt 完整总表（2026-12 一手核验）

> **体积口径**：所有 `gzip` 体积除注明外，均为 2026-12-25 通过 `deno.bundlejs.com`（esbuild 打包压缩，剔除 `react`/`react-dom` peerDeps）实测；标明**按需懒加载**的包独立拆 chunk，主对话首屏增量成本严格为 **`0 KB`**。

### 9.1 推荐采纳与自研薄模块总表

| 维度 / 能力 | 决策 | 推荐方案 / 包名 | 2026-12 实查版本 | SPDX 许可 | 实测 min+gzip | 落层与替换边界 | 引入波次 |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- | :---: |
| **UI 框架与构建** | **Adopt** | `react` + `react-dom` + `vite` + `@vitejs/plugin-react` | `19.3.1` / `8.4.6` / `6.4.0` | **MIT** *(Vite 构建期含 `lightningcss` MPL-2.0)* | `3.46 + 69.0 kB`（构建期 `0 KB`） | `packages/ui` + `apps/{web,ui-docs}` | `FE-W1` |
| **样式方案** | **Adopt 标准** | 原生 CSS Variables + CSS Modules + `@layer` | Vite 8 原生 | **MIT（零新增包）** | **`0 KB` JS** | `packages/ui/src/foundation/tokens.css` 为唯一值真源；可无痛切换 | `FE-W1` |
| **无头无障碍原语** | **Adopt** | `@base-ui/react`（44 组原语含 `Drawer`/`Toast`/`Autocomplete`/`Dialog`） | `1.10.0` | **MIT** | 按需 `25–55 kB`/单件（常用 8–10 件共享合并 `~65–85 kB`） | **严格隔离在 `packages/ui/src/primitives/*`**；`application` 禁直连 | `FE-W1` |
| **图标体系（阶段 1b 已定方向）** | **Adopt + 薄补齐** | `lucide-react` + `~15–20` 枚高频实心 + `<= 12` 专属符号 | `1.96.0` | **ISC**（0 依赖） | `~0.3–0.5 kB`/枚（按需树摇） | 裹于 `packages/ui/src/primitives/Icon`，强制 5 档光学线宽补偿 | `FE-W1` |
| **动效体系（阶段 1b 已定方向）** | **原生 85% + 按需 Adopt 15%** | 原生 CSS Transitions / WAAPI + 按需 `motion`（优先 `motion/react-mini`） | `15.0.3` | **MIT** | `0 KB`（85%）/ `3.42 kB`（mini）或 `~18 kB`（LazyMotion） | 裹于 `packages/ui/src/primitives/Motion`，随时退回原生 WAAPI | `FE-W1` |
| **客户端状态对账器** | **Build（专属不变量）** | 零框架纯 TS `ThreadStateLedger`（9 规则 + 游标栅栏 + 409/410） | — | 自有 | `~2–4 kB` | `apps/web/src/ledger/`（零 React/DOM 依赖，`FE-W1` 首条代码门禁） | `FE-W1` |
| **服务端缓存与薄 UI 态** | **Adopt（薄壳）** | `@tanstack/react-query` + `zustand` | `5.108.9` / `5.1.1` | **MIT** / **MIT** | `14.0 kB` + `0.39 kB` | `apps/web/src/state/`；`react-query` 严禁绕过对账器覆写流态 | `FE-W1` |
| **流式 SSE / WS 传输** | **Adopt** | `eventsource-parser` + `partysocket` *(或 90 LOC 原生 WS)* | `4.1.3` / `1.3.0` | **MIT** / **MIT** | `1.82 kB` + `4.07 kB` | `apps/web/src/transport/`；封装游标追赶与 `replaced` 停连 | `FE-W1` |
| **共享契约（零双份）** | **Adopt 既有** | `@silan/contracts`（`zod@4.6.7` 浏览器安全出口 + 分域子出口） | `4.6.7` | **MIT** | `import type` **`0 KB`**；边界运行时校验按需树摇 | `packages/contracts`（G1 清零 `Buffer.byteLength` 并过浏览器 `tsc`） | `G1 / FE-W1` |
| **设计系统 Studio** | **Build（薄壳）** | 轻量 Vite 8 定制 Studio（~500 LOC，消费生成清单 + `*.examples.tsx`） | — | 自有 | 独立旁路应用（不入主包） | `apps/ui-docs/`；严守零 daemon I/O、零业务 Store | `FE-W1` |
| **Gate v2 静态门禁** | **Adopt 解析器 + Build 规则** | `oxc-parser` + `postcss`（Vite 8 已有）+ `tests/design-system.test.ts` v2 | `0.164.0` / `8.5.35` | **MIT** / **MIT** | 仅 dev/test（`0 KB` 运行时） | 零 TS 7 不稳定内部 API；同时生成并校验 `ui-manifest.json` v2 | `FE-W0` |
| **流式 Markdown** | **Adopt 轻组合** | `remend` + `react-markdown` + `remark-gfm` + `remark-cjk-friendly`（+ `gfm-strikethrough`） | `1.5.3` / `10.1.0` / `4.0.1` / `2.3.6` | **Apache-2.0** / **MIT** | **`~55–62 kB`**（比 `streamdown/core` 省 `~90 kB`） | `packages/ui/src/ai/MarkdownProse`；零 `blurIn`、零 Tailwind 依赖 | `FE-W2` |
| **代码高亮（懒加载）** | **Adopt（Worker 懒加载）** | `@shikijs/core` + `@shikijs/engine-javascript` + `@shikijs/stream` | `4.8.2` | **MIT** | `66.2 kB` + 按需语法（**纯文首屏 `0 KB`**） | Web Worker 异步执行，零 Oniguruma WASM、零 CSP 放宽 | `FE-W2` |
| **动态笔记编辑器（懒加载）** | **Adopt + Schema 隔离** | `@tiptap/{core,react,starter-kit,extension-table,extension-drag-handle-react,extension-bubble-menu,suggestion}`（纯 MIT 核心）+ 纯 TS 三方冲突规划器 | `3.35.3` | **MIT** | `~150 kB` 全套（**纯对话首屏 `0 KB`**） | 独立原子节点 `silanSurface` 根治降级；零 Yjs、零付费扩展 | `FE-W2` |
| **长流虚拟化 & 贴底 & 命令面板 & 三栏分隔** | **Adopt + 薄原语** | `virtua` + `use-stick-to-bottom` + Base UI `CommandPalette`（~90 LOC）+ `SplitPaneHandle`（<=95 LOC） | `0.56.1` / `1.1.6` | **MIT** / **MIT** | `11.1 kB` + `2.65 kB` + `<2 kB` | `packages/ui/src/primitives/*`；省去 `cmdk`（旧 Radix）与 `58 kB` `react-resizable-panels` | `FE-W2` |
| **`Today` 轻日历（懒加载）** | **Adopt（懒加载）** | `@daypicker/react`（内置 `react-day-picker` + `date-fns@4.4.0`） | `10.0.3` / `4.4.0` | **MIT** / **MIT** | `21.2 kB`（**非 Today 页 `0 KB`**） | 懒加载 `today` chunk；全站日期工具统一复用 `date-fns` | `FE-W3` |
| **无边画布（懒加载）** | **Adopt（懒加载）** | `@xyflow/react` + `@dagrejs/dagre` + `zundo`（+ 可选 `d3-hierarchy`） | `13.1.0` / `3.1.5` / `2.3.0` / `3.1.3` | **MIT** / **ISC** | `92.4 + 17.4 + 0.69 kB`（**非画布页 `0 KB`**） | 裹于 `SilanCanvasPort`，持久化严格对齐 Obsidian JSON Canvas 1.0 `.canvas` | `FE-W3` |
| **`SurfaceSpecV1` 表格与图表（懒加载）** | **Adopt（懒加载）** | `@tanstack/react-table` v9 + 模块化 `@visx/{shape,scale,axis,grid,tooltip}` | `9.3.8` / `4.0.0` | **MIT** / **MIT** | `10.3 kB` + `41.3 kB`（**常规首屏 `0 KB`**） | 裹于 `SurfaceCatalog`；纯 SVG 吃透 Silan Token，避开 `196 kB` `recharts` | `FE-W3` |
| **列表排序 & 离线二维码 & 代码 Diff（懒加载）** | **Adopt（懒加载）** | `@atlaskit/pragmatic-drag-and-drop` + `uqr` + 按需 `@codemirror/{state,view,merge}` | `4.0.2` / `0.1.3` / `6.x` | **Apache-2.0** / **MIT** | `~4 kB` + `4.48 kB`（**首屏 `0 KB`**） | 各自按功能路由动态导入，随时独立拔除 | `FE-W3` |

### 9.2 明确排除项汇总（含许可证与架构红线）

| 排除对象 | 排除类型 | 实证依据（2026-12 核验） |
| :--- | :---: | :--- |
| **`BlockNote` / `BlockSuite` / `ical.js` / `elkjs`** | 🚫 许可红线 | `MPL-2.0` / `EPL-2.0` / `GPL-3.0`（且 `elkjs` 重 `2MB+`），严禁进入运行时与核心依赖（[TECH_STACK.md §3.2](../architecture/TECH_STACK.md#32-explicitly-excluded-packages--license-red-lines)）。 |
| **`tldraw` / `Remix Icon` / `GSAP` / `Apple SF Symbols` / `FullCalendar` 商业插件** | 🚫 非 OSI / 商业受限 | `tldraw` 非 OSI 商业水印协议；`Remix Icon` 于 2026-01 改为非 OSI 自定义协议；`GSAP` 与 `SF Symbols` 专有许可。 |
| **`Yjs` / `@lexical/react`（默认拽入 `yjs` peerDep）** | 🚫 架构不变量冲突 | `Yjs` 墓碑历史在离线重连时可复活已删明文，与 Silan Ring-0 0 字节**彻底遗忘**根本冲突。 |
| **`expr-eval` / `filtrex` / `mathjs` / `react-grid-layout` / `@assistant-ui/react`** | 🚫 安全/产品定位排除 | `expr-eval` RCE CVE、`filtrex` `new Function()` 破严格 CSP、`mathjs` 膨胀与 CVE、`react-grid-layout` 诱发高噪音 2D 仪表盘、`@assistant-ui/react` 重复且弱化 `ThreadStateLedger` 控制权。 |
| **`vaul` / `cmdk@1.1.1` / `@ladle/react@5.1.1` / `histoire`** | 🚫 停维或工具链脱节 | `vaul` 已停维；`cmdk` 自 `2025-08` 停更并硬拽旧 Radix Dialog；`Ladle` 停滞并锁死 Vite 6；`Histoire` 偏向 Vue/Svelte 且仍为 beta 含 49 重依赖。 |
| **`ts-morph` / `es-module-lexer` / `dependency-cruiser`（用于 Gate v2）** | 🚫 工具链错配 | `ts-morph` 背离 TS 7 原生架构；`es-module-lexer` 不原生支持 TSX 与 TS 类型语法；`dependency-cruiser` 重且无法校验导出/Props/CSS Token。 |
| **`recharts@3` / `echarts@6`（作为 `SurfaceSpec` 默认图表）** | 🚫 体积与传递膨胀 | `recharts@3.11.3` 实测 `196 kB` gzip 且传递捆绑 Redux Toolkit + Immer；`echarts@6.1.0` 即使树摇仍过重且 Canvas 难与 Silan CSS 变量精细联动。 |

---

## 10. 已锁定决策记录（2026-12-25 Lev 已锁定 · `F-D1..F-D5 = A / A / A / A / A`）

Lev 已于 **2026-12-25** 正式批准以下全部 5 项前端技术栈与组件原语推荐方案（**`F-D1..F-D5 = A / A / A / A / A`**）；未采纳的备选方案均已标明退役，不再进入实施范围：

| 编号 | 决策主题 | 已锁定方案（2026-12-25 Lev 锁定 · 选项 A） | 退役 / 不采用备选（选项 B） | 影响范围与可逆性 |
| :---: | :--- | :--- | :--- | :--- |
| **F-D1** | **样式工程方案** | **已锁定（A）· 全栈原生 CSS Variables + CSS Modules + `@layer` + MIT `postcss` AST 门禁**（零额外样式编译器，100% 精准承接 `@2x 0.5px` 发丝边与 Base UI 状态过渡，单靠 MIT `postcss` AST 锁死 AI 硬编码） | ~~`packages/ui` 纯 CSS Modules + `apps/web` 启用锁死 `@theme`（`--*: initial`）的 Tailwind CSS v4~~（已退役，不采用） | 贯穿 `FE-W1..W3`，已于 `FE-W0` 锁定 |
| **F-D2** | **流式 Markdown 与代码高亮** | **已锁定（A）· `remend@1.5.3` + `react-markdown@10.1.0` + `remark-gfm` + `remark-cjk-friendly` + 60 行块级 `React.memo` + 按需 Web Worker `@shikijs/core + @shikijs/engine-javascript + @shikijs/stream`**（`~55–62 kB` gzip，零 Tailwind 耦合，零 `blurIn` 隐患，零 `rehype-raw`） | ~~`streamdown@2.8.4/core` + `@streamdown/cjk` + `@streamdown/code`~~（已退役，不采用） | 局部封装于 `packages/ui/src/ai/MarkdownProse`，可逆成本低 |
| **F-D3** | **设计系统工作台与 Gate v2** | **已锁定（A）· Vite 8 轻量定制 Studio（~500 LOC）+ `oxc-parser` 自动生成 `ui-manifest.json` v2 与 Gate v2**（兼容现有 `typescript@7.0.2`，原生支持亮暗 × `1280/728/390` 同屏矩阵与 0 daemon I/O） | ~~Storybook `11.1.0`（`@storybook/react-vite` + `componentsManifest` + `@storybook/addon-mcp` + `addon-a11y`，须升 TS `7.1.2+`）~~（已退役，不采用） | `FE-W0` 门禁升级与 `FE-W1` Studio 落地；示例同构保留远期迁移弹性 |
| **F-D4** | **无头原语、高频微组件与动态笔记编辑器** | **已锁定（A）· `@base-ui/react@1.10.0` 一体收口**（`Dialog+Autocomplete` 代 `cmdk`、`Drawer` 代 `vaul`、`Toast` 代 `sonner`）+ **`<= 95` 行 WAI-ARIA 像素守恒 `SplitPaneHandle`** + **`virtua@0.56.1`** + **`use-stick-to-bottom@1.1.6`** + **纯 MIT Tiptap v3 (`3.35.3`, 独立原子节点 `silanSurface`)** | ~~`react-resizable-panels@4.28.1`（`58 kB`）+ `sonner@2.0.8` + `@tanstack/react-virtual@3.15.4`~~（已退役，不采用） | 均裹于 `packages/ui/src/primitives` 与薄编辑器端口，局部可逆 |
| **F-D5** | **构建期 `lightningcss`（MPL-2.0）与 `FE-W3` 图表/画布治理** | **已锁定（A）**：① 放行 Vite 8 **构建期 devDependency** `lightningcss@1.33.0`（0 字节入交付产物，Gate v2 仍坚持纯 MIT `postcss@8.5.35`）；② 图表用模块化 **`@visx/{shape,scale,axis,tooltip}@4.0.0`**（`41.3 kB` 懒加载、零 `react-spring`）；③ 画布用懒加载 **`@xyflow/react@13.1.0`**（MIT `92.4 kB`，**保留署名**） | ~~Vite 强制切 `build.cssMinify: 'esbuild'`；图表改用 `@visx/xychart@4.0.0`（含 `@react-spring/web`）或 `recharts@3.11.3`（`196 kB`）~~（已退役，不采用） | 构建配置与 `FE-W3` 懒加载 chunk，均可逆 |

---

## 11. 诚实未测边界与下一步交接

- **本报告已实证核验**：仓库现有 `typescript@7.0.2` 出口结构、`packages/contracts` 唯一 Node 残留位置、全部 50+ 候选包 2026-12 npm 官方版本/许可证/传递依赖/React 19 peerDeps 及 `deno.bundlejs.com` 实测 min+gzip 体积。
- **尚未实测（留待 `FE-W0` / `FE-W1` 落地验证）**：
  1. `oxc-parser@0.164.0` 与 `postcss@8.5.35` 在真实 `tests/design-system.test.ts` v2 夹具上的端到端执行耗时与正反用例覆测（待 `FE-W0` 门禁升级批次安装 devDependencies 后实测）；
  2. Tiptap v3 独立原子节点 `silanSurface` 在 macOS Safari / Chrome + 拼音输入法下的真实相邻编辑、选区拖动与三方冲突回放压测；
  3. `virtua@0.56.1` 在长对话流含展开思考链与 Shiki Web Worker 异步代码块时的 `120–240 Hz` 实机帧率与贴底稳定性测试。
- **下一步动作**：`F-D1..F-D5 = A / A / A / A / A` 已锁定，下一步由主控按已批准口径同步更新 [TECH_STACK.md](../architecture/TECH_STACK.md) 与 [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md)，先在 `FE-W0` 完成门禁 v1 → v2 升级与阶段 `2–4` 组件/模式规范样张，再于 `FE-W1` 落地零框架纯 TS `ThreadStateLedger`、`packages/ui` 与 `apps/ui-docs` Studio。
