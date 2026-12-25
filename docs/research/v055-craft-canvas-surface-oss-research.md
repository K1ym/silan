# Silan `v0.5.5` 前端手感打磨、`Today` 主窗口、无边画布与动态 UI 开源选型调研报告

> **2026-12-25 状态注记**：本报告中的前端 UI 库选型（`@tiptap/*`、`@base-ui/react`、`@daypicker/react`、`@xyflow/react`、`zundo` 等）已随 `fd0f6d0` 旧前端退役，不再约束新前端；未来进入组件阶段须按 [设计系统](../design/DESIGN_SYSTEM.md) 重新执行 Build vs. Adopt 选型与独立评审。后端无边画布开放格式（Obsidian JSON Canvas 1.0 + SQLite 节点变基）、`SurfaceSpec` 声明式协议、本地公式边界与开源许可证红线继续有效。

> **调研基准日期**：2026-12-21（基于 `origin/main` `0a0bf36`：`v0.5` 全栈 + `S2-W1` 已合入基线；纯技术/开源选型调研，`0` 实现代码修改、`0` `package*.json` 修改、`0` HTML 原型、`0` 现网触碰）。
> **同步产品决策（Lev 2026-12-21）**：
> 1. 铁律：**先打磨好手感，再增强功能**；无边笔记（前后端）与前端组件均严禁盲目手搓，优先采纳宽松许可（`MIT` / `Apache-2.0` / `BSD` / `ISC`）成熟方案并纳入 Silan 统一治理边界（设计系统 Token、零外发信标、Ring-0 权限与 0 字节**彻底遗忘**）。
> 2. 新增 **`Today` 主窗口**（替代当前低频空载的被动式「此刻」收件箱）：内置轻日历（未连外部日历时支持日/周/月切换回溯历史 `Today` 日迹与未来跟进，已连 CalDAV `F-03.06` 时叠加真实日程时间线）、条件浮出关注区、双向跟进（**我来跟进 / 对方跟进**）、零摩擦「今日随手记 / Daily Note」，并支持**用户自定义小组件**（与 `SurfaceSpec` / 无边笔记高度同构：内置模块开关排序 + 对话生成的任意 `SurfaceSpec` 卡片一键「钉到 Today」）。
> 3. 双向承诺正式规范措辞定名为 **「我来跟进 / 对方跟进」**（Wave 1 同步清理前端旧文案）。
> **冻结与红线**：`packages/kernel/src/**`（Ring-0）、`packages/vm/src/**`（Ring-1）、根 `AGENTS.md` 保持 `0` 改动；严守 [`docs/architecture/TECH_STACK.md`](../architecture/TECH_STACK.md) §3.2 许可证红线与 [`docs/brand/BRAND_GUIDELINES.md`](../brand/BRAND_GUIDELINES.md) §5 术语纪律（**动态笔记 / 待确认 / 记忆引用 / 隐私与权限 / 协作者 / 流程 / 彻底遗忘 / 边注 / 模型路由 / 我来跟进 / 对方跟进**；运行态 **思考中 / 处理中 / 等待确认 / 已完成 / 未完成**）。

---

## 1. 执行摘要与全局 Build vs. Adopt 对比矩阵

### 1.1 核心调研结论（5 条定锤发现）

1. **Wave 1「先打磨好手感 + `Today` V1」以极小宽松依赖增量换取最大体感跃升**：
   - 实地核验 `apps/web/package-lock.json` 发现：`@tiptap/extension-bubble-menu@3.35.3`、`@tiptap/extension-link@3.35.3`、`@tiptap/extension-underline@3.35.3`、`@tiptap/extension-drag-handle-react@3.35.3`、`@floating-ui/dom@1.8.1` 以及 `@base-ui/react@1.10.0` 全套无样式原语（`Popover` / `Menu` / `Tooltip` / `Select` / `Tabs` / `Slider` / `NumberField` / `RadioGroup` / `Checkbox` / `PreviewCard` / `Drawer`）**均已安装却尚未充分启用**。
   - Wave 1 仅需引入 **2 个核心 MIT 轻包**（`@tiptap/extension-table@^3.35.3` 终结 `<pre>` 原始表格痛点 + `@daypicker/react@^10`〔原 `react-day-picker`，内置 `date-fns` v4，绝不手搓月历与闰年日期网格〕）以及可选 1 个极轻排序原语（`@atlaskit/pragmatic-drag-and-drop` Apache-2.0 或 `@dnd-kit/react@0.5.0` MIT，Phase A 亦可先零依赖复用已装 `motion` `Reorder` 完成内置模块开关与排序），即可完成全站手感、`Today` V1 与 `S2` 实时接线的脱胎换骨式打磨。
2. **无边画布后端坚持「开放标准 + 确定性存储」，拒绝闭源格式与违背彻底遗忘语义的 CRDT**：
   - 采纳 **Obsidian JSON Canvas 1.0（MIT，`.canvas`）** 作为无边画布开放导入/导出与持久投影标准，Silan 富卡片语义挂载在规范允许的 `silan` 扩展命名空间中，确保导出 `.canvas` 文件可被 Obsidian 及社区工具无损打开。
   - 经深度核验：`Yjs` 墓碑日志在离线对端重连时存在**历史数据复活风险**，与 Silan Ring-0 0 字节**彻底遗忘**冲突；`Loro`（Rust WASM）浅快照虽可截断历史，但截断后旧对端仍需整份快照重建，且与 `v0.5` 已批准的 3–5 人共享空间架构（Host 权威 `baseRevision` + `E2eeEnvelopeV1` 增量同步，零字符级 CRDT）重叠。推荐采用 **SQLite `canvases/canvas_nodes/canvas_edges/canvas_fts` 节点级操作变基 + 客户端 `zundo@5.1.0`（MIT，`491 B` gzip）60fps 撤销栈**，单人丝滑 60fps、3–5 人并发拖不同卡片零冲突自动合并、彻底遗忘原子清零至 `0` 字节。
3. **前端无边画布引擎重新实证定锤：`@xyflow/react` v13（MIT，按需懒加载隔离）是唯一同时满足「原生 React 活态卡片嵌入 + 宽松许可 + React 19 兼容」的成熟底座**：
   - 在 `v0.5` 中拒绝 `@xyflow/react` 是针对 **流程（Playbook V2）表单场景**（避免强迫非开发者连线）；而在本轮 **统一无边画布（无边笔记 / 证据板 / 跨空间并排对照 / 未来编排画布）** 场景中，核心诉求是在画布节点内直接挂载可编辑 Tiptap 动态笔记与交互式 `SurfaceSpec` 卡片——纯 Canvas2D 方案（`@excalidraw/excalidraw` `~756 KB` gzip、`react-konva` `~70 KB` gzip、`cytoscape` `~92 KB` gzip）均无法原生承载富 DOM 卡片，而 `tldraw`（非 OSI 商业水印协议）与 `BlockSuite/AFFiNE`（`MPL-2.0`）均触碰许可证红线。
   - `@xyflow/react` v13（2026-11 发布）原生兼容 **React 19 + Zustand v5**，通过 `React.lazy` 隔离在独立 `canvas-vendor` chunk 中，**非画布页面承担 `0 KB` 首屏与运行时成本**；自动排版选用 **`@dagrejs/dagre` v3.1.5（MIT，`~16–22 KB` gzip）** + 可选 **`d3-hierarchy`（ISC，`~6–8 KB` gzip）**，**严禁 `elkjs`（实证为 `EPL-2.0 / GPL-3.0` 弱传染许可且包体 `2 MB+`）**。
4. **动态 UI（`SurfaceSpec`）走 Google A2UI 式「零样式声明式原语目录」路线，并规避 3 个高危安全坑**：
   - 协议参考 **Google A2UI（Apache-2.0）** 的白名单声明式 JSON 目录思想 + **AG-UI（MIT）** 的增量状态同步语义，暂不引入重型 iframe 沙箱（MCP Apps `ui://` 留作未来三方插件可选扩展）。
   - **安全实证排雷**：`expr-eval` 存在 CVSS 9.8 原型链污染 RCE 漏洞（**CVE-2025-12735 / CVE-2025-13204**）；`mathjs` 包体庞大且有解析器 RCE 历史（**CVE-2026-41139**）；`filtrex` 底层调用 `new Function()` 破坏严格 CSP（需 `'unsafe-eval'`）。因此 `ParameterTuner` 实时公式引擎必须选用 **`jsep@1.6.0`（MIT，`3.5 KB` gzip，0 依赖，纯 AST 解析）+ `<= 80 LOC` 严格白名单数值求值器**，零 `eval`、零属性访问、100% 免疫原型污染与严格 CSP 兼容。
5. **非侵入承接 `S2 Harness v2` 与「一处声明、四处复用」的 `Today` 同构小组件体系**：
   - `S2` 的 `tool_start`/`tool_update`/`tool_end`/`s2_status` SSE 帧及运行中软插话（Steering）直接复用现有 `useStreamStore`、`S2ExecutionTimeline` 与 `PromptBar`（运行中键入即无缝切换为「插话纠偏 ⏎」，零新增弹窗）；热更新策略面板默认收折于设置「模型」页高级区。
   - `Today` 主窗口不另造第四套割裂的小组件框架：Phase A（Wave 1）提供内置日/周/月日历（`@daypicker/react` v10 + `date-fns` v4，已连 CalDAV 时叠加真实时间线）与可开关/拖拽排序的内置模块；Phase B（Wave 2）与 `SurfaceSpec` 融为一体，对话中生成的任意声明式卡片（图表/表格/清单/对比/试算器）支持一键「钉到 Today」并绑定受控本地数据源刷新，实现“用户一句话给自己定制今日小组件”，100% 吃透 Silan 单一视觉 Token、零模型执行 JS、零仪表盘失控。

---

### 1.2 全局开源选型、许可证、React 19 兼容性与包体实测对比矩阵

> **包体口径说明**：下表体积均经 2026-12-21 联网核验（Bundlephobia / 官方发布说明 / 实测估算，min+gzip）；标记「按需懒加载」的包通过 Vite 动态 `import()` 隔离至独立异步 chunk，**首页/对话/笔记常规路径增量成本为 `0 KB`**。

| 领域 | 候选项目 / 包 | 核实版本 | 核实许可证 (SPDX) | React 19 兼容 | 实际 Gzip 体积 | 维护活跃度 | 选型裁定 | 治理边界与关键备注 |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **编辑器表格 (A)** | `@tiptap/extension-table` (含 `TableKit` + `prosemirror-tables`) | `3.35.x` | **MIT** | 原生兼容 | `~10–15 KB`（含 `prosemirror-tables`） | 极高（官方核心） | **Adopt (W1)** | 替换 `noteBlockAdapter.ts:61` 原始 `<pre>` 表格；双向无损 GFM 管线表编解码 |
| **编辑器浮栏/拖拽 (A)** | `@tiptap/extension-bubble-menu` + `@tiptap/extension-drag-handle-react` + `StarterKit` (`Link`/`Underline`) | `3.35.3`（已安装） | **MIT** | 原生兼容 | **`0 KB` 新增** | 极高 | **已装待解锁 (W1)** | 已在 `apps/web/package-lock.json`；解锁 `BubbleMenu`、`onNodeChange` 块菜单与 `Link.openOnClick: false` |
| **智能排版 (A)** | `@tiptap/extension-typography` | `3.35.x` | **MIT** | 原生兼容 | `~2 KB` | 极高 | **Optional Adopt (W1)** | 智能破折号、箭头、分数与引号排版，兼容中文 IME |
| **无障碍原语 (A/C)** | `@base-ui/react` (`Popover`/`Menu`/`Tooltip`/`Select`/`Tabs`/`Slider`/`NumberField`/`RadioGroup`/`PreviewCard`/`Drawer`) | `1.10.0`（已安装） | **MIT** | 原生兼容 | **`0 KB` 新增** | 极高（MUI/Radix/FloatingUI 核心团队） | **已装全量启用 (W1)** | 替换全站 4 处手写弹层、3 处原生 `<select>` 与原生 `title` 提示；`Drawer` 启用起止态过渡 |
| **Agent 状态原语参考 (A/D)** | `affectUI` (`flohoeller/affectui`) | 2026 活跃 | **MIT（免费核心 40–75 项）** / Pro 商业闭源 | 兼容 React 19 | 单文件复制（0 依赖） | 活跃（~1.5k–1.7k stars） | **仅借鉴 MIT 模式 (W1)** | 仅吸收其 MIT 核心交互模式（实时工具计时条、紧凑轨迹瀑布、克制状态胶囊）融入 Silan `ui/ai/*`；**禁装 Pro，禁用其散装内联样式** |
| **Today 内置日历与日期 (A)** | **`@daypicker/react`** *(原 `react-day-picker`)* + **`date-fns`** v4 | `10.x` / `4.x` | **MIT** / **MIT** | **原生 React 19** | `~19 KB`（月历网格，内置 `date-fns`；按需函数 `0.3–0.8 KB`/个） | 极高 | **Adopt (W1 · Today 懒加载或主用)** | 零手搓月历/闰年/键盘导航/本地化；同时支撑日/周/月回溯历史日迹、查看未来跟进与叠加 CalDAV 日程；排除重型 `FullCalendar`（商业/GPL 插件）与 `react-big-calendar` |
| **日期工具备选 (A)** | `@internationalized/date` / `dayjs` | 活跃 | **Apache-2.0** / **MIT** | 无关 | `~2.8–8 KB` / `~2–5 KB` | 极高 / 稳定 | **不重复引入** | 因 `@daypicker/react` v10 已内置 `date-fns` v4，统一复用 `date-fns`（纯 ESM tree-shake）避免双日期库冗余 |
| **Today 模块排序/布局 (A/C)** | **`@atlaskit/pragmatic-drag-and-drop`** *(推荐跨区)* 或 **`@dnd-kit/react`** *(推荐)* | 活跃 / `0.5.0` | **Apache-2.0** / **MIT** | **原生 React 19** | `~0.2–4 KB`（按需子包） / `~14 KB` | 极高（Atlassian 维护） / 活跃（替代旧 `@dnd-kit/core`） | **Adopt (W1/W2)** | 克制单栏或双区受控排序（零像素乱拖变形）；旧 `@dnd-kit/core@6.3.1` 缺 React 19 peerDep 不推荐；Phase A 抽屉内纯 1D 列表排序亦可零成本复用已装 `motion` `Reorder` |
| **2D 自由缩放仪表盘网格 (A/C)** | `react-grid-layout` | 活跃 | **MIT** | 兼容 | `~28.1 KB` | 稳定 | **Reject（防仪表盘失控）** | 自由 2D 缩放极易把 `Today` 拖成高噪音 Grafana 仪表盘，违背 `DESIGN_PRINCIPLES.md` 瓷白单焦点与 `390px` 响应克制 |
| **画布开放格式 (B)** | **Obsidian JSON Canvas 1.0** (`obsidianmd/jsoncanvas`) | `1.0` 规范 | **MIT** | 规范无关 | `0 KB`（纯 JSON + Zod 契约） | 开放标准稳定 | **Adopt 标准 (W2)** | `.canvas` 原生互操作；Silan 富卡片元数据放入容错 `silan` 扩展字段 |
| **画布撤销/状态 (B)** | `zundo` (Zustand v5 Temporal Middleware) | `5.1.0` | **MIT** | 原生兼容 | **`0.49 KB`**（491 B） | 活跃 | **Adopt (W2 Lazy)** | 复接已装 `zustand@5.1.0`，支持拖拽 `pause/resume` 合并单步 60fps `⌘Z/⌘⇧Z` |
| **同步/CRDT (B)** | `yjs` (`+ lib0`) | `13.6.33` | **MIT** | 兼容 | `~15–20 KB`（纯 JS） | 极高 | **Reject（墓碑复活风险）** | 离线端历史状态向量重连可复活已删明文，违背 Ring-0 0 字节**彻底遗忘** |
| **同步/CRDT (B)** | `loro-crdt` | `1.21.1` | **MIT** | 需 WASM 配置 | `~25–35 KB`（JS+WASM） | 活跃 | **暂不引入（远期逃生口）** | 浅快照截断历史后旧对端仍需整份重建；3–5 人共享空间沿用 SQLite `baseRevision` 节点级变基更轻量干净 |
| **同步/CRDT (B)** | `@automerge/automerge` | `3.5.0` | **MIT** | 需 WASM 配置 | `~60–90+ KB`（JS+WASM） | 活跃 | **Reject** | 包体偏重且默认保留全历史，与 0 字节彻底遗忘存在摩擦 |
| **前端画布引擎 (B)** | **`@xyflow/react`** (React Flow) | `13.x`（2026-11 发布） | **MIT** *(注：隐藏角标商业政策见 §7.1)* | **原生兼容 React 19 + Zustand v5** | `~50–88 KB`（**懒加载：非画布页 `0 KB`**） | 极高 | **Adopt (W2 Lazy)** | **唯一原生支持 DOM/React 活态卡片（内嵌 Tiptap 与 `SurfaceSpec`）+ 视口虚拟化 + `.nodrag/.nowheel` + MIT 的成熟引擎** |
| **前端画布引擎 (B)** | `@excalidraw/excalidraw` | 活跃 | **MIT** | 近期版本需注意 peerDeps | **`~756 KB`** + 外部字体资产 | 极高 | **Reject（非活态卡片模型）** | 纯 Canvas2D 手绘白板，无法原生挂载 Tiptap/`SurfaceSpec`；默认拉取外部 CDN 字体需显式封堵；仅可作远期手绘插件 |
| **前端画布引擎 (B)** | `tldraw` | 活跃 | **非 OSI 商业源码可用 (`tldraw SDK License`)** | 兼容 | 重型 | 极高 | **🚫 严禁安装（红线）** | 生产环境需商业授权 Key 或强制展示 `"Made with tldraw"` 水印；列为 `BOUNDARY-2` 禁装候选，仅作选框/缩放手感研究 |
| **前端画布引擎 (B)** | `BlockSuite / AFFiNE` (`@blocksuite/*`) | 活跃 | **`MPL-2.0`** | 强耦合 Lit/Yjs | 极重 | 活跃 | **🚫 严禁安装（红线）** | 触碰 `TECH_STACK.md` §3.2 `MPL-2.0` 红线且强绑定 Yjs；仅借鉴 Page ↔ Edgeless 切换心智 |
| **前端画布引擎 (B)** | `react-konva` + `konva` | v19 兼容 | **MIT** | 兼容 React 19 | `~70 KB`（`14 + 56 KB`） | 稳定 | **Reject** | Canvas2D 场景图，无法原生承载富文本/CJK 折行/表单/Tiptap 卡片 |
| **前端画布引擎 (B)** | `cytoscape` | 活跃 | **MIT** | 需薄封装 | `~92 KB`（0 依赖） | 稳定 | **Reject** | 偏静态图谱分析可视化，不适合富交互无边笔记卡片 |
| **自动排版库 (B)** | **`@dagrejs/dagre`** | `3.1.5` | **MIT** | 无关（纯 TS/ESM） | `~16–22 KB`（懒加载） | 活跃（替代停维旧 `dagre`） | **Adopt (W2 Lazy)** | 证据链、层级流、未来编排画布一键自动整理 |
| **自动排版库 (B)** | `d3-hierarchy` | 活跃 | **ISC** | 无关 | `~6–8 KB`（懒加载） | 稳定 | **Optional Adopt (W2 Lazy)** | 思维导图 / 放射状树形一键排版 |
| **自动排版库 (B)** | `elkjs` | 活跃 | **`EPL-2.0 / GPL-3.0-or-later`** | 无关 | **`2–8 MB` min** | 稳定 | **🚫 严禁安装（红线）** | 弱传染 Copyleft（同类 MPL-2.0）+ 兆字节级 GWT 包体，必须排除 |
| **动态 UI 协议 (C)** | **Google A2UI** / **AG-UI** / **MCP Apps** | 2025–2026 | **Apache-2.0** / **MIT** / 开放规范 | 协议层 | `0 KB`（规范裁剪内化） | 极高 | **Study & Clean-Room Align** | 采纳 A2UI 声明式安全组件目录 + AG-UI 状态增量思想构建 Silan `SurfaceSpecV1`；MCP Apps `ui://` iframe 留作远期可选沙箱 |
| **结构化表格 (C)** | **`@tanstack/react-table`** | `8.x` | **MIT** | 原生兼容（Headless） | `~14.6 KB`（懒加载） | 极高 | **Adopt (W2 Lazy)** | 驱动 `StructuredTable` 与大型 `ComparisonMatrix`，无缝对接已装 `@tanstack/react-virtual` |
| **图表引擎 (C)** | **`@visx/xychart` v4** *(推荐)* vs **`recharts` v3** *(备选)* | `v4.x` / `v3.x` | **MIT** / **MIT** | 均原生兼容 React 19 | `~35–45 KB` vs `~97–120 KB`（均懒加载） | 活跃 / 极高 | **Adopt 1 选 1 (W2 Lazy)** | 均渲染原生 SVG、完美吃透 `--accent`/`--ink` CSS 变量；微型趋势线沿用现有 `<= 60 LOC` 内联 SVG；详见 §7.2 取舍 |
| **图表引擎 (C)** | `uPlot` / `Apache ECharts` | 活跃 | **MIT** / **Apache-2.0** | 需社区包装 | `~23–35 KB` / `~135–175 KB` | 稳定 / 极高 | **Reject** | `uPlot` 偏 10 万点时序 Canvas 难以匹配 Silan 瓷白样式；`ECharts` 即使 tree-shake 仍过重 |
| **差异对照 (C)** | `diff` (`jsdiff`) + `@codemirror/merge` | `9.0.0` / `6.13.0`（均已安装） | **BSD-3-Clause** / **MIT** | 原生兼容 | **`0 KB` 新增** | 极高 | **已装复用 (W2)** | 通用散文/合同/笔记 Diff 复用 `diff`（行/词级渲染）；代码 Diff 按需复用已装懒加载 `LazyCodeDiffSurface`；排除 `react-diff-viewer-continued`（React 19 包装摩擦）与 `diff2html`（包体冗余） |
| **安全公式求值 (C)** | **`jsep`** + Silan 白名单 AST 求值器 | `1.6.0` | **MIT** | 无关（0 依赖） | **`~3.5 KB`** | 稳定 | **Adopt (W2 Lazy)** | 纯 AST 解释执行、零 `eval`/`new Function`、禁 `MemberExpression`，100% 过严格 CSP 与安全审计 |
| **公式求值排除项 (C)** | `expr-eval` / `filtrex` / `mathjs` | 见正文 | MIT / MIT / Apache-2.0 | 无关 | 小 / 小 / 极大 | 见正文 | **🚫 拒绝安装** | `expr-eval` 有 **CVE-2025-12735/13204 (CVSS 9.8 RCE)**；`filtrex` 用 `new Function()` 破严格 CSP；`mathjs` 过重且有 **CVE-2026-41139** 历史 |

---

## 2. 主题 A · 「先打磨好手感」：`apps/web` 实地摩擦诊断、成熟组件升级与 `Today` 主窗口架构

### 2.1 `apps/web` 实地交互摩擦清单（全锚点 `file:line`）

通过逐文件审阅 `apps/web/src/{features/notes,components/stream,components/workbench,stores,styles,ui/ai,features/now,features/space}`，识别出 **10 类高体感摩擦点**（按投入产出比排序）：

| # | 所属区域 | 实证源码锚点 | 当前真实交互摩擦 | Wave 1 成熟升级方案 |
| :-: | :--- | :--- | :--- | :--- |
| **A1** | **动态笔记 · 表格编辑** | `apps/web/src/features/notes/noteBlockAdapter.ts:61-65,76,93`<br>`apps/web/src/styles/prose-editor.css:128-137` | 表格退化为 `<pre class="silan-table-block">` 原始纯文本块，用户必须手工敲 `\| a \| b \|` 管道符才能改表，非开发者体感极差。 | 安装 **`@tiptap/extension-table@^3.35.3`**（MIT，`TableKit` 一体化含 Row/Cell/Header），在 `noteBlockAdapter.ts` 中实现 GFM 表格 ↔ Tiptap `table` 节点双向无损转换，配行列轻浮菜单与 390px 横向平滑滚动容器。 |
| **A2** | **动态笔记 · 斜杠菜单与选区浮栏** | `apps/web/src/features/notes/NoteSlashMenu.tsx:15-58,166-167`<br>`apps/web/src/features/notes/DynamicNoteEditor.tsx:65-76`<br>`apps/web/src/features/notes/noteMarkdownCodec.ts:86` | ① `/` 菜单仅有 6 项（缺 H1/H3、无序/有序列表、表格），且使用原始 `rect.bottom + 6` 定位，**在视口底部直接裁切出屏**，鼠标悬停不同步高亮；② 选区无格式化浮栏；③ `StarterKit` v3 默认开启 `Link(openOnClick: true)`，编辑中点链接会意外跳新标签页；④ `Underline` 标记未被 `jsonToHtml` 序列化。 | ① `/` 菜单直接复用已装 `@floating-ui/dom`（`flip() + shift() + offset(6)`），补齐 H1/H2/H3、无序/有序列表、表格与 `onMouseEnter` 联动；② 启用已装 **`@tiptap/extension-bubble-menu`**（`BubbleMenu`），提供加粗/斜体/代码/删除线/链接 + **「引用追问 / 润色此段 / 记为记忆」**；③ 配置 `StarterKit.configure({ link: { openOnClick: false, autolink: true } })`，补齐 `underline` 往返编解码与 Markdown 粘贴自动结构化。 |
| **A3** | **动态笔记 · 块拖拽与移动端操作** | `apps/web/src/features/notes/DynamicNoteEditor.tsx:302-319,349`<br>`apps/web/src/styles/prose-editor.css:77-93,138-149` | ① `DragHandle` 仅支持裸拖拽，点击无块操作菜单（转类型/复制/删除/上移下移/发给 Silan）；② 390px 触屏无 hover 态且缺 `touch-action: none`，难以抓握拖拽；③ 标题 `<input type="text">` 无法折行长中文标题，按 `Enter` 不自动跳入正文首段；④ 字数统计 `note.wordCount` 保存前滞后不更新；⑤ 人类块徽章 `top: -16px` 易与上方标题重叠。 | ① 启用 `@tiptap/extension-drag-handle-react` v3 的 **`onNodeChange({ node, editor, pos })`**，点击把手呼出 `@base-ui/react/menu` 块操作浮层；② 触屏（`@media (pointer: coarse)`）在当前聚焦块侧展示轻操作按钮并加 `touch-action: none`；③ 标题改用自适应多行 `<textarea>`（`field-sizing: content`）+ `Enter` 聚焦编辑器 `pos: 0`；④ 实时计算字数；⑤ 人类块受保护徽章改为静默左侧细线 + 块菜单内诚实标示。 |
| **A4** | **动态笔记 · 纸边边注体验** | `apps/web/src/features/notes/NoteMarginAndConflict.tsx:50-119` | 边注未贴近对应 `blockId` 纸边展示，全部折叠在顶栏一枚琥珀按钮里（违背 `DESIGN_PRINCIPLES.md` §3「文档纸边 1 枚极细微标」），且弹层为手写监听而非 `@base-ui/react/popover`。 | 桌面宽屏（`>= 1024px`）按 `data-block-id` 对应行高在右侧纸边渲染极细微标，悬停/点击弹出 `@base-ui/react/popover` 原位采纳/暂缓（采纳后给新段落 1.2s 钴蓝柔和淡出高亮）；窄屏保留顶栏汇总徽章并迁移至 `@base-ui/react/popover`。 |
| **A5** | **全站手写弹层、原生 `<select>` 与工具提示** | `apps/web/src/components/stream/TurnChrome.tsx:52-66`<br>`apps/web/src/components/ThinkingEffortPopover.tsx:36-67`<br>`apps/web/src/components/PromptMenus.tsx:34-71`<br>`apps/web/src/features/knowledge/KnowledgeWorkspace.tsx:201,321`<br>`apps/web/src/features/bots/BotStudioWorkspace.tsx:391`<br>`apps/web/src/components/Sidebar.tsx:55` | 4 处手写 `pointerdown/keydown` 弹层无碰撞翻转与统一焦管；3 处原生 `<select>` 在深色黑曜石模式与 Linux/Windows 浏览器呈现刺眼系统白底；窄轨图标依赖延迟原生 `title` 提示。 | 零新增依赖：全量收口至已装 **`@base-ui/react@1.10.0`** 的 `Menu`、`Popover`、`Select` 与 `Tooltip`（通过 `Tooltip.Provider` 实现首悬停 280ms、同组切换 `0ms` 瞬切手感）。 |
| **A6** | **抽屉、工作台与动效一致性** | `apps/web/src/ui/OverlaySheet.tsx:36-57`<br>`apps/web/src/features/space/SpaceWorkspace.tsx:66-90`<br>`apps/web/src/features/settings/SettingsModal.tsx:83`<br>`apps/web/src/styles/materials.css:199-205` | ① 移动端 `OverlaySheet` 关闭时直接卸载闪烁、无平滑退场动画；② 桌面端右侧工作台展开/收起硬切无呼吸感；③ `SettingsModal.tsx:83` 直调 `prefersReducedMotion()` 未订阅 `useSilanReducedMotion()`，切至 `data-perf-mode="smooth"` 时不响应；④ 5 枚品牌定制空态微插画（`docs/brand/svg/empty/*.svg`）未接入真实空态。 | ① 给 `@base-ui/react` `Drawer.Popup`/`Backdrop` 绑定原生 `data-[starting-style]` / `data-[ending-style]` GPU 过渡，支持跟手滑动关闭；② 桌面工作台用 `motion` / CSS transform 柔和滑入；③ 全站统一改用 `useSilanReducedMotion()`；④ 接入 `silan-empty-{welcome,no-results,approval-gate,forgotten,offline-relay}.svg`。 |
| **A7** | **对话流 · 思考态、工具条与选区联动** | `apps/web/src/ui/ai/ThinkingState.tsx:59`<br>`apps/web/src/components/stream/StreamingTurnRow.tsx:96,128-135`<br>`apps/web/src/components/stream/SelectionActions.tsx:23-27,97-101` | ① `ThinkingState` 流式思考时超过 `128px` 不自动贴底跟随最新推理尾行，缺少流式轻呼吸提示与思考耗时；② `SelectionActions` 仅识别 `[data-agent-prose="true"]`，不支持在动态笔记与未来画布卡片中双向唤起，且 `390px` 触屏 `placement: "top"` 易与 iOS/Android 系统选字菜单撞车；③ 流式工具条无实时子进度与耗时。 | ① `ThinkingState` 活跃思考期智能跟随底部（用户手动上滚即让权）+ 折叠态显示简洁耗时（如 `思考过程 · 4.2s`）；② 抽象统一 `SelectionActions` 适配层，支持流/笔记/画布三态，触屏端自动将 `placement` 切至 `bottom` 避让系统选字条；③ 工具芯片与 `S2ExecutionTimeline` 接入实时计时与 `S2` SSE 事件（详见 §5）。 |
| **A8** | **键盘导航与效率闭环** | `apps/web/src/hooks/useViewportAndShortcuts.ts:113-159` | 仅支持 `⌘K`、`⌘,`、`⌘⇧\` 与 `/` 聚焦输入框；缺少一线桌面级快捷键（主视图直达、流式生成中 `Esc` 优雅中断、笔记内快捷键、快捷键速查）。 | 增补无冲突全局快捷键：`⌘1..5`（首页 / Today / 知识 / 协作者 / 流程）、`⌘⇧N` 新建当前空间动态笔记、`Esc` 分层关闭（浮层 > 选区 > 停止生成二次确认 > 收起右侧工作台）、`⌘/` 打开设置快捷键页。 |
| **A9** | **`390px` 移动端触控与虚拟键盘** | `apps/web/src/components/stream/TurnChrome.tsx:121,140,152`<br>`apps/web/src/features/space/FolderWorkbench.tsx:149`<br>`apps/web/src/components/ConversationStream.tsx:233` | 多处高频动作按钮在触屏下仅 `h-7`（28px），易误触；移动端左右留白 `px-6`（48px）略挤占阅读宽度；软键盘弹起时需防 `composer-dock` 遮挡末行。 | 统一通过 Tailwind `pointer-coarse:h-9`（36px）与 `px-4 sm:px-6` 优化 390px 触控热区与阅读栏宽；在 `index.html` viewport 元数据启用 `interactive-widget=resizes-content` 并配合现有 `env(safe-area-inset-bottom)` 安全区。 |
| **A10** | **品牌与双向跟进文案一致性** | `apps/web/src/features/now/NowWorkspace.tsx:276,302`<br>`apps/web/src/features/space/FolderWorkbench.tsx:213`<br>`apps/web/src/components/CommandPalette.tsx:134` | 遗留 4 处 `owed_by_me` / `owed_to_me` 旧版方向文案，尚未对齐 Lev 2026-12-21 正式定名的 **「我来跟进 / 对方跟进」**；且「此刻」空载率高。 | Wave 1 统一替换为 **「我来跟进 / 对方跟进」**，并将「此刻」平滑升级为 **`Today` 主窗口**（详见 §2.3）。 |

### 2.2 `affectUI`（MIT）与微交互成熟参考实证评估

- **项目核验**：`flohoeller/affectui`（`affectui.com`，~1.5k–1.7k GitHub stars，React 19 兼容）是面向 AI Agent 与 Human-in-the-Loop 场景的极简组件体系，采用**单文件 `.tsx` + 零外部框架依赖**模式，公开仓提供 **40–75+ 项免费 MIT 许可核心原语**（Agent 树、工具调用实时状态卡、轨迹瀑布、审批收口条、交接指示等），Pro 版为商业付费闭源。
- **与 Silan 现有栈的融合裁定（`Selective Cherry-Pick of MIT Patterns`）**：
  - **为什么不整包引入**：① 其单文件组件使用自包含内联样式，会绕过 Silan 单一真源 CSS 控制系统（`foundation.css` / `materials.css` 的 `--radius-scale`、`--motion-scale`、纯白/黑曜石主题与 `#2F5FA8` 钴蓝约束）；② Silan 已有高质量的 `ThinkingState`、`ToolChips`、`S2ExecutionTimeline`、`ApprovalCard`、`TuckedTray`，整包引入会造成双套状态原语重复与视觉漂移；③ 严禁混入任何 Pro 非 MIT 源码。
  - **精选借鉴的 4 项高价值 MIT 微交互原语**（以 `<= 80 LOC` 原生写回 `apps/web/src/ui/ai/*`）：
    1. **实时耗时刻度（Live Elapsed Counter）**：运行中工具条与 `S2` 折叠顶行右侧以 `IBM Plex Mono 400 tabular-nums` 轻声跳动经过秒数（如 `1.8s`），完成后锁定最终 `durationMs`，在 `data-perf-mode="smooth"` 或 `prefers-reduced-motion` 下静默仅显示终值；
    2. **紧凑步骤耗时微条（Trace Waterfall Micro-Bar）**：在 `S2ExecutionTimeline` 展开的每步右侧增加 32px 极细比例条（纯中性 `--line-strong` 底 + `--accent` 活跃段），一眼看清哪一步最耗时而零仪表盘噪音；
    3. **状态跃迁微收口（Settled Receipt Collapse）**：审批通过、重试恢复、插话生效后，卡片先给 `260ms` 苔绿/钴蓝轻脉冲回执，随即平滑收折为 1 行安静记录（对齐 `DESIGN_PRINCIPLES.md` §1.4「完成即退场」）；
    4. **工具并发分组紧凑卡**：`S2` `parReduce` 同批并发只读步（如同时读 4 份资料）在时间线内呈现为紧凑分组子项，减少纵向刷屏。

### 2.3 新增 `Today` 主窗口架构设计：内置日历/时间线 + 与 `SurfaceSpec` 同构的可定制小组件（Lev 2026-12-21 决策）

#### 为什么现有「此刻」留存率偏低？
审阅 [`NowWorkspace.tsx:105-162`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/now/NowWorkspace.tsx#L105-L162) 可见：当前「此刻」是纯粹的**被动告警收件箱**——只有在存在未审批外部效果、前提翻案、记忆冲突或未完承诺时才有内容；对于日常独处思考、写作或刚打开 Silan 的用户，80% 的早晨点进来只会看到一张空卡片（「此刻清净…」），缺少每天打开的“日常第一站”抓手。

#### 开源/产品标杆调研对比（Reflect / Capacities / Tana）
- **Reflect Notes**：以「每日笔记（Daily Note）」为唯一零摩擦入口，打开即写、自动挂载日历日程，极度克制高速，但缺少跨空间行动闭环与可定制动态卡片。
- **Capacities**：将 Today 设为每日工作台，结合轻日历（日/周/月与「已回顾」日期点标）、日程时间线与块编辑随手记，视觉平静度高。
- **Tana**：日节点 + 动态查询能力极强，但大纲与 Supertag 心智过重，违背 Silan「零极客门槛」的普通人原则。

#### 1. `Today` 内置日历与时间线成熟组件选型（Clean Adoption，绝不手搓日期网格）

| 候选方案 | 核实许可 & 版本 | React 19 兼容 | Gzip 体积 | 能力覆盖与 Silan 适配度 | 裁定 |
| :--- | :---: | :---: | :---: | :--- | :---: |
| **`@daypicker/react`** *(原 `react-day-picker`)* + 内置 **`date-fns` v4** | **MIT** (`v10.x` / `v4.x`) | **原生支持** | `~19 KB`（月历网格 + tree-shaken `date-fns` 约 `2–4 KB`） | **最佳匹配**：零样式/完全可控的月历网格，自动处理闰年、周一/周日起始、`zh-CN` 本地化与 WAI-ARIA 方向键导航；支持自定义日期徽点（有随手记日迹 / 有到期跟进 / 有外部日程）；同时复用内置 `date-fns` 纯函数（`startOfWeek` / `eachDayOfInterval` / `isSameDay`）优雅驱动 **日 / 周 / 月三态切换**。 | **✅ Adopt (Wave 1)** |
| `@internationalized/date` | **Apache-2.0** | 无关 | `~2.8–8 KB` | 13 套全球历法强项，但 Silan 已有 `@base-ui/react`（非 React Aria 体系），且 `@daypicker/react` v10 已自带 `date-fns` v4，无需重复引入第二套日期库。 | 不重复引入 |
| `dayjs` | **MIT** | 无关 | `~2–5 KB` | 插件式链式 API，但引入 `@daypicker/react` 后再装 `dayjs` 造成双日期库冗余。 | 不重复引入 |
| `FullCalendar` / `react-big-calendar` | 商业/GPL 插件 / MIT | 较重/旧模式摩擦 | `60–150+ KB` | 重型多栏日程网格（Outlook/Google Calendar 风格），极易把 `Today` 变成高噪音日程表；且 `FullCalendar` 高级视图涉及商业协议。 | **❌ Reject** |

- **双态日历与时间线交互设计（严守条件披露）**：
  1. **未连外部日历时**：顶部日期头轻点或副栏展开 **轻日历控件（`@daypicker/react` v10）**，支持极简 **`日 | 周 | 月`** 切换（`@base-ui/react/tabs`）：
     - **日视图**：聚焦所选日期的「今日随手记」+ 当日到期的 **我来跟进 / 对方跟进**；
     - **周视图**：7 天紧凑横向日条（`date-fns` 计算），每日下方仅用极细 3px 圆点诚实标记（灰点=有随手记日迹，钴蓝点=有到期跟进，空日=零标记），点任意日期秒切历史回溯或未来规划；
     - **月视图**：`@daypicker/react` 月历网格（100% 吃透 `foundation.css` 变量），一眼浏览整月日迹与未来到期跟进分布。
  2. **已连 CalDAV / 外部日历连接器（`F-03.06`）时**：自动读取既有 `listConnectorAccounts` + `listConnectorItems`（[`connectorsNodesApi.ts:50-87`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/connectorsNodesApi.ts#L50-L87)），在所选日期下**无缝叠加当日真实日程时间线**（克制细线列表，如 `09:30–10:15 供应商对账 · [记入随手记]`），未连接时 `0px` 占位不推销空框。

#### 2. `Today` 可定制模块化布局与小组件选型（绝不另造第四套框架）

**核心架构统一**：`Today` 绝不自建割裂的插件/小组件体系，而是直接复用 Silan 的**两类原生统一原语**：
1. **内置模块原语（Built-in Modules）**：`日历与时间线`、`今日随手记`、`我来跟进 / 对方跟进`、`活跃空间`、`Wiki / 记忆回顾`——每项可开关、可拖拽调整顺序、可切「标准 / 紧凑」两档宽度（遵循单栏居中或受控双区布局，**禁止任意像素缩放破坏呼吸留白**）；
2. **钉选声明式 `SurfaceSpec` 卡片（Pinned Surface Widgets）**：对话中生成的任意零样式声明式 **`SurfaceSpecV1`** 卡片（`DataSeriesChart` / `StructuredTable` / `ChecklistPlan` / `ComparisonMatrix` / `ParameterTuner` / `DecisionChoice`），支持一键 **「钉到 Today」**，绑定受控的本地声明式数据源（`SurfaceDataBinding`：关联某个 Space、Playbook 最近运行结果、记忆查询或跟进台账，支持打开时/手动/按小时刷新）——真正实现 **“用户一句话给自己定制今日小组件”**，同时保证 **100% 吃透 Silan 单一视觉 Token、零模型执行 JS、零视觉失控、0 字节彻底遗忘**！

##### 模块排序 / 轻量网格布局成熟 MIT / Apache-2.0 库实证对比

| 候选库 | 核实许可 & 版本 | React 19 兼容 | Gzip 体积 | 1D 列表 / 双区模块排序能力 | 非对称多栏 Bento 局限与评判 | 选型裁定 |
| :--- | :---: | :---: | :---: | :---: | :--- | :---: |
| **`motion` `Reorder`** | **MIT** (`15.0.3` **已安装**) | **原生兼容** | **`0 KB` 新增** | 单列 1D 列表弹簧手感极佳 | 强假设扁平 1D DOM 数组，跨双栏/非对称 Bento 卡片会跳动错位；**非常适合 Phase A「自定义今日模块」设置抽屉内开关 + 纵向排序！** | **✅ Phase A 零依赖启用** |
| **`@atlaskit/pragmatic-drag-and-drop`** | **Apache-2.0** (Atlassian) | **原生兼容**（框架无关） | **`~0.2 KB` 核心**（含 adapter/hitbox 共 `~3–5 KB`） | 基于原生 HTML5 DnD，极轻支持**主栏 ↔ 副栏跨区拖拽**与精确落点指示线，零 VDOM 重排抖动 | 无内置弹簧重排动画（可叠加轻量 FLIP / CSS 过渡）；极度契合 Silan 极简低包体哲学 | **✅ 推荐首选（Phase A/B 原位拖拽）** |
| **`@dnd-kit/react`** *(新一代架构)* | **MIT** (`0.5.0`) | **原生 React 19**（基于 Signals） | `~14 KB` | 声明式 React Hooks + 键盘无障碍拖拽极佳；支持单栏与等宽 2 列网格 | 取代已停滞、缺 React 19 peerDep 的旧 `@dnd-kit/core@6.3.1`；但 `0.5.0` 仍在 1.0 前演进，且非对称 Bento 仍需受控列区 | **⚡ 备选推荐（若看重原生键盘无障碍拖拽）** |
| `react-grid-layout` | **MIT** | 兼容 | `~28.1 KB` | 完整 2D 拖拽 + 像素/栅格自由缩放打包引擎 | **产品体验红线风险**：自由 2D 缩放极易诱发用户把 `Today` 拼成凌乱的监控仪表盘，且在 `728px` / `390px` 折行难保瓷白克制排版 | **❌ Reject（保持克制受控双区）** |

#### 3. `Today` 受治理信息架构与两期演进路径

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  12月21日 · 周一     [日 | 周 | 月]         [沉淀今日 ▾]  [自定义布局 ⚙] │  ← 每日轻脉络（单行诚实线索：仅存在时浮出）
│  · 1 项待确认 · 3 场日程 · 2 项我来跟进                                  │
├───────────────────────────────────────────────────┬─────────────────────┤
│ [条件浮出关注区 · 无事 0px 彻底隐身]               │ [受控副栏 · 无启用项 │
│ ┌───────────────────────────────────────────────┐ │  或空载时自动收隐]   │
│ │ ● 待确认  发送周报邮件给供应商 · 查看全文 [确认] │ │                     │
│ └───────────────────────────────────────────────┘ │  轻日历（日/周/月）  │
│                                                   │  (@daypicker/react) │
│  今日随手记（Daily Note · Tiptap v3 无框纸面）      │  ────────────────── │
│  ───────────────────────────────────────────────  │  今日时间线          │
│  打开即落光标，支持 / 区块、表格、待办勾选、@空间   │  (仅已连 CalDAV 浮出)│
│  引用与选区追问；历史日期自动切换对应日迹只读/补记。 │  09:30 供应商对账    │
│                                                   │  ────────────────── │
│  [Phase B · 已钉选的 SurfaceSpec 小组件区]         │  我来跟进 | 对方跟进 │
│  ┌─────────────────────┐ ┌─────────────────────┐ │  □ 核对 Q4 发票差额 │
│  │ 本月毛利试算 (Tuner) │ │ 近7日跟进趋势(Chart) │ │  □ 等物流反馈单号   │
│  └─────────────────────┘ └─────────────────────┘ │  [+ 活跃空间/Wiki回]│
├───────────────────────────────────────────────────┴─────────────────────┤
│  [TuckedTray (P0..P3 唯一槽位)]                                          │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │ 围绕今日随手记、日程或跟进发问，或说“帮我做一个每日复盘小组件”… [↑] │  │  ← 底部直连 PromptBar
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

- **清晰分期落地建议**：
  - **Phase A · `Today` V1（纳入 Wave 1「先打磨好手感」）**：
    - 交付：**轻日历（`@daypicker/react` v10 + `date-fns` v4，日/周/月回溯历史日迹与未来跟进）** + **条件 CalDAV 当日时间线** + **条件浮出关注区（无事 `0px`）** + **零摩擦 Tiptap v3「今日随手记」** + **「我来跟进 / 对方跟进」** + **内置模块开关与排序**（`日历与时间线` / `今日随手记` / `我来跟进与对方跟进` / `活跃空间` / `Wiki 回顾`，布局偏好持久化于用户本地设置/轻量偏好表；Phase A 抽屉内排序先用 `0 KB` `motion` `Reorder`，若需画布区直接拖换位则引入 `~4 KB` `@atlaskit/pragmatic-drag-and-drop`）+ **底部 `PromptBar` 与日终受控沉淀**。
  - **Phase B · `Today` V2（纳入 Wave 2 随 `SurfaceSpec` 同步解锁）**：
    - 交付：任意 `SurfaceSpecV1` 卡片（图表/表格/清单/对比/试算器）支持一键 **「钉到 Today」**；新增受控 **`SurfaceDataBinding`** 契约（绑定 Space 指标 / 跟进台账 / Playbook 最近运行摘要 / 记忆回顾查询，支持 `on_open` / `manual` / `interval` 刷新），全部在本地 Daemon 权限边界内求值，**零任意模型代码执行**，并纳入空间/全局 **彻底遗忘** 原子清理。
- **四条克制防失控守则（严格对齐 `DESIGN_PRINCIPLES.md`）**：
  1. 默认首屏仅启用「今日随手记 + 条件关注区 + 条件日历/跟进」，**无事时仍保持 `<= 2` 组视觉主角、0 个空框**；
  2. `Today` 钉选小组件硬性软上限提示（默认推荐 `<= 4` 张活跃卡，超额自动折叠至「更多小组件」抽屉，防止屏满发闷）；
  3. 仅提供 `1 栏宽（标准）` / `半宽（双列等宽）` 两种规整卡片形态，严禁任意像素自由拉伸导致排版碎裂，且在 `390px` 移动端自动优雅堆叠为单列流；
  4. 彻底清零全站旧承诺方向文案（[`NowWorkspace.tsx:276,302`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/now/NowWorkspace.tsx#L276)、[`FolderWorkbench.tsx:213`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/FolderWorkbench.tsx#L213)、[`CommandPalette.tsx:134`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/CommandPalette.tsx#L134)），统一规范为 **「我来跟进 / 对方跟进」**。

---

## 3. 主题 B · 无边笔记 / 统一无边画布成熟开源选型与受治理架构

### 3.1 后端格式与存储：Obsidian JSON Canvas 1.0（MIT）开放标准

> 原则：**绝不自造封闭私有画布格式**。Silan 的每一张无边画布，都必须是开放、可读、可导出的个人永久知识资产。

1. **标准核验（`jsoncanvas.org` / `obsidianmd/jsoncanvas`，MIT，Spec 1.0）**：
   - 顶层仅含 `{ "nodes": [...], "edges": [...] }` 两个数组，数组顺序即 z-index 层级，刻意不含 viewport 缩放/平移瞬态，数据极其纯净。
   - **4 种标准节点**：`text`（Markdown 文本）、`file`（文件路径 + 可选 `subpath` 章节锚点）、`link`（外部 URL）、`group`（空间几何分组框，隐式按坐标包含子节点）；通用字段 `{ id, type, x, y, width, height, color? }`。
   - **标准连线**：`{ id, fromNode, toNode, fromSide?, toSide?, fromEnd?, toEnd?, color?, label? }`。
   - **原生前向扩展性**：Spec 1.0 明文规定解析器应优雅忽略未知自定义字段，允许应用携带私有增强元数据而不破坏通用互操作。

2. **Silan 受治理扩展映射（100% 合法 JSON Canvas 1.0）**：

| Silan 画布卡片类型 | 标准 JSON Canvas 1.0 字段（Obsidian 零损可读） | Silan 扩展命名空间 `silan`（应用内活态渲染） |
| :--- | :--- | :--- |
| **自由笔记卡** | `type: "text"`, `text: "<Markdown>"` | `silan: { kind: "card", author, actorId, sourceRef? }` |
| **内嵌动态笔记卡** | `type: "file"`, `file: "notes/<slug>.md"`, `subpath?: "#<section>"` | `silan: { kind: "dynamic_note", spaceId, noteId, sectionId?, viewMode: "preview" \| "edit" }` |
| **动态 UI 活态卡 (`SurfaceSpec`)** | `type: "text"`, `text: "<fallbackMarkdown 纯净降级稿>"` | `silan: { kind: "surface", surfaceId, spec: SurfaceSpecV1 }` |
| **挂载本地文件卡** | `type: "file"`, `file: "<mountRelativePath>"` | `silan: { kind: "mounted_file", spaceId, path }` |
| **记忆引用 / 裁决卡** | `type: "text"`, `text: "> 摘要与依据..."` | `silan: { kind: "memory" \| "deliberation", entityId, spaceId }` |
| **外部链接卡** | `type: "link"`, `url: "https://..."` | `silan: { kind: "link", title?, zeroPrefetch: true }` |
| **视觉分组 / 证据域** | `type: "group"`, `label: "分组名"`, `color?: "1".."6"` | `silan: { kind: "group", collapsed?: boolean }` |

3. **SQLite 关系存储与 Ring-0 彻底遗忘闭环（`packages/notes/src/canvas-*.ts`，Rank 5，不触碰 593 行热文件 `store.ts`）**：
   - 新增 4 张表（全部带 `space_id`、`compartment_id`，严格遵守 `PRAGMA secure_delete = ON; foreign_keys = ON`）：
     - `canvases`：`id, space_id, compartment_id, title, kind ('freeform' | 'evidence' | 'compare' | 'orchestration'), revision, tags_json, created_at_ms, updated_at_ms`
     - `canvas_nodes`：`id, canvas_id, space_id, compartment_id, type, x, y, width, height, z_index, color, text_content, payload_json, ref_note_id, ref_entity_kind, ref_entity_id, author, actor_id, node_revision, updated_at_ms`
     - `canvas_edges`：`id, canvas_id, space_id, compartment_id, from_node, to_node, from_side, to_side, from_end, to_end, color, label, author, actor_id, updated_at_ms`
     - `canvas_fts`：`fts5(canvas_id UNINDEXED, node_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED, title, label, content, tokenize='trigram')`
   - **双向引用联动（动态笔记 / 个人 Wiki ↔ 无边画布）**：通过 `idx_canvas_nodes_ref(ref_note_id)` 索引，在动态笔记与知识中枢可 `O(log N)` 反查「出现在 3 张无边画布中」；当动态笔记内容更新时，画布内嵌卡片通过 React Query `spaceSnapshot` 缓存自动保持最新单一真源；当被引用笔记或整个空间执行 **彻底遗忘** 时，同事务硬删 `canvas_fts/canvas_edges/canvas_nodes/canvases` + `INSERT INTO canvas_fts(canvas_fts) VALUES('optimize')` + `runStrictWalTruncateAndVacuum`（复用 [`packages/notes/src/search.ts:195-233`](../../packages/notes/src/search.ts#L195-L233) 严格零字节门禁），被遗忘单篇笔记在其它空间画布中的失效外链则置为干净占位提示，绝不泄漏原内容。

---

### 3.2 协作、撤销与本地状态引擎对比（CRDT vs. SQLite 乐观锁变基）

| 评估维度 | `Yjs` (`13.6.33`, MIT) | `Loro` (`1.21.1`, MIT) | `Automerge` (`3.5.0`, MIT) | **推荐：SQLite `baseRevision` 节点级操作变基 + `zundo@5.1.0` (MIT)** |
| :--- | :--- | :--- | :--- | :--- |
| **运行时与包体** | 纯 JS，`~15–20 KB` gzip | Rust WASM，`~25–35 KB` gzip（需 Vite WASM/TLA 配置） | Rust WASM，`~60–90+ KB` gzip | 后端 `0` 新依赖；前端仅 **`491 B` gzip**（`zundo` 挂接已装 `zustand@5.1.0`） |
| **单人 60fps 拖拽与撤销** | 优秀（需额外桥接 `UndoManager`） | 优秀（原生 `UndoManager`） | 中等（大文档序列化开销较高） | **极致 60fps**：拖拽态纯内存操作 React Flow Zustand Store，`onNodeDragStart/Stop` 触发 `zundo.pause()/resume()` 合并为单步撤销，停手 400ms 防抖批量提交 `CanvasOp[]` |
| **3–5 人共享空间并发** | 字符/属性级自动合并 | 字符/移动树自动合并 | JSON 级自动合并 | **节点级确定性自动变基**：A 拖动卡片 1、B 修改卡片 2 并发提交同一 `baseRevision` 时，Host 校验 `touchedNodeIds` 不相交即无冲突自动合入；仅当两人同改同一 `nodeId` 时返回温柔双栏冲突卡，完全契合 `v0.5` Decision #6（非 Google Docs 字符级同编） |
| **Ring-0 0 字节彻底遗忘** | **高风险**：墓碑留存历史，离线对端重连携带旧 State Vector 可**复活已遗忘内容** | **中等摩擦**：浅快照可截断历史，但截断后所有旧对端同步失效，仍需 Host 强制全量重发快照 | **高风险**：默认保留完整因果历史，销毁需重写全文档并断链 | **100% 原子契合**：无任何隐藏操作日志/墓碑幽灵；SQLite `DELETE + FTS5 optimize + WAL TRUNCATE + VACUUM` + 既有 `SPACE_TOMBSTONE` 一步到位 `0` 字节 |
| **人类创作保护 (`HumanBlockProtectedError`)** | 难以在二进制 CRDT 更新层区分人类 vs 代理块所有权 | 需额外构建权限代理层 | 需额外构建权限代理层 | **原生复用 `packages/notes` 模型**：每张卡片带 `author ('user' \| 'silan' \| 'persona')`，代理不得静默覆写或删除人类手建卡片，必须走 2PC **待确认** |
| **与动态笔记双源一致性** | 易产生“笔记用 SQLite 块锁、画布用 Yjs 二进制 Blob”的双套真理分裂 | 同左（双套真理与备份分裂） | 同左 | **单一真源**：画布卡片与动态笔记同属 `packages/notes` SQLite + FTS5 事务，支持 `S2` 跨“文件 + 动态笔记 + 无边画布”原子共改与一键撤回 |

> **远期演进逃生口**：通过薄边界接口 `CanvasSyncPort` 隔离同步实现；若 `v1.x` 确需支持多人实时同屏高频共绘光标，可在单个画布维度按需挂载 `loro-crdt` 浅快照模式，无需改动 JSON Canvas 1.0 持久化格式或 Ring-0。

---

### 3.3 前端无边画布引擎全景实证对比

| 引擎 | 核实版本 & 许可 | React 19 兼容 | Gzip 体积 | 原生挂载 React/Tiptap/`SurfaceSpec` 活态卡片 | 零外网信标与 Token 定制 | 选型裁定 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`@xyflow/react`** (React Flow) | **`v13.x` · MIT**（2026-11 发布） | **原生 React 19 + Zustand v5** | `~50–88 KB`（**懒加载隔离：非画布页 `0 KB`**） | **原生满分**：每个 Node 即标准 React 组件，直接挂载 `DynamicNoteEditor` 与 `SurfaceRenderer`，内置 `.nodrag` / `.nowheel` / `.nopan` 事件隔离 | **优秀**：零遥测外发请求；全量 `--xy-*` CSS 变量可 100% 吃透 `foundation.css`；`proOptions={{ hideAttribution: true }}` 商业政策边界见 §7.1 | **✅ 推荐采纳（Wave 2 懒加载）** |
| **`@excalidraw/excalidraw`** | 活跃 · **MIT** | 需注意新版/peerDeps | **`~756 KB`** + 外部字体资产 | **不支持**：纯 Canvas2D 绘图，无法在卡片内嵌活态 Tiptap 编辑器或表单滑块 | **需额外封堵**：默认向 CDN 拉取手写字体（需自托管 `EXCALIDRAW_ASSET_PATH`），且手绘草图风偏离 Silan 瓷白建筑美学 | **❌ 拒绝作为主画布**（仅可作远期可选手绘白板插件） |
| **`tldraw`** | 活跃 · **非 OSI `tldraw SDK License`** | 兼容 | 重型 | 支持自定义 Shape，但受协议限制 | **硬伤**：生产环境无商业 Key 强制显示水印，且非 OSI 开源协议 | **🚫 红线禁装**（仅借鉴其框选交互、缩放阻尼与浮动属性条设计） |
| **`BlockSuite / AFFiNE`** | 活跃 · **`MPL-2.0`** | 强耦合 Web Components / Lit / Yjs | 极重 | 强绑定自家文档模型，难以薄接入 `packages/notes` | 触碰 `TECH_STACK.md` §3.2 `MPL-2.0` 文件级传染红线 | **🚫 红线禁装**（仅借鉴 Page ↔ Edgeless 视图无缝切换心智） |
| **`react-konva` + `konva`** | `v19` · **MIT** | 兼容 React 19 | `~70 KB`（`14 + 56 KB`） | **不支持**：Canvas2D 节点，富文本编辑、CJK 自动折行、无障碍屏幕阅读器均需痛苦叠加 DOM Portal 同步 | 可定制，但手搓连线物理、吸附、缩放控制与 DOM 叠层等于重造半个画布框架 | **❌ 拒绝** |
| **`cytoscape`** | 活跃 · **MIT** | 需薄封装 | `~92 KB`（0 依赖） | **不支持**：面向网络拓扑/生物信息大图分析的 Canvas 引擎 | 样式语言偏图论 DSL，不适合个人笔记/卡片写作手感 | **❌ 拒绝** |
| **自动排版：`@dagrejs/dagre` + `d3-hierarchy`** | `3.1.5` (**MIT**) + 活跃 (**ISC**) | 无关（纯 ESM） | `~16–22 KB` + `~6–8 KB`（均懒加载） | 配合 `@xyflow/react` 计算 `nodes[].position` 后平滑过渡 | 零外网、零 DOM 侵入 | **✅ 推荐采纳（Wave 2 懒加载）** |
| **自动排版：`elkjs`** | 活跃 · **`EPL-2.0 / GPL-3.0`** | 无关 | **`2–8 MB` min** | 需塞入 Web Worker 防卡顿 | 弱传染协议 + 兆字节包体 | **🚫 红线禁装** |

> **关键说明（为何在 `v0.5` 拒绝 `@xyflow/react`，而在 `v0.5.5` 推荐按需引入）**：
> `v0.5`（[`docs/research/v0.5-research.md:191`](../archive/research/v0.5-research.md#L191)）拒绝的是在 **流程（Playbook V2）表单页** 强塞节点连线图（增加普通人门槛并拖累核心包）；而在 `v0.5.5` 的 **无边画布** 场景中，平移/缩放/吸附/贝塞尔连线/视口虚拟化正是核心物理需求，且通过 `React.lazy` 严格隔离后，**不使用无边画布的用户与所有核心页面仍保持 `0 KB` 额外下载成本**。

---

### 3.4 受 Silan 治理的画布封装架构（`SilanCanvasPort`）

1. **包体硬隔离（`0 KB` 常规路径负担）**：
   - 统一经 `const LazyInfiniteCanvas = lazy(() => import("@/features/canvas/LazyInfiniteCanvas"))` 按需挂载（与已验证的 [`FolderWorkbench.tsx:4`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/FolderWorkbench.tsx#L4) `LazyCodeDiffSurface` 同模式）；在 `apps/web/vite.config.ts` 中配置 `manualChunks` 将 `@xyflow/react`、`zundo`、`@dagrejs/dagre`、`d3-hierarchy` 归入 `canvas-vendor` 异步块，并在构建检查中校验主入口 chunk 增量为 `0 KB`。
2. **100% 吃透 `foundation.css` / `materials.css` 视觉体系**：
   - 不引入默认 React Flow 主题样式表 `style.css` 的重蓝阴影，改用精简 `base.css` + Silan 专属 `canvas-surface.css` 覆写全部变量：
     - 画布底色：`var(--page)`（浅色纯白 `#FFFFFF` / 深色黑曜石 `#0E0E0F`）；
     - 点阵背景：`<Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--line-strong)" />`；
     - 卡片容器：复用 `.mat-card` + `rounded-card` + `1px` `--line`；选中态切换 `border-line-accent` + `0 0 0 2px var(--ring-accent)`（勿忘我钴蓝 `#2F5FA8` / 深色 `#76B4FA`）；
     - 三次贝塞尔连线：默认 `stroke: var(--line-strong)`（1.5px），悬停/选中平滑切换 `var(--accent)`，标签采用 `.mat-glass-chrome` 微胶囊；
     - 浮动工具胶囊与缩放归位控件：统一使用 `.mat-glass-chrome` + `@phosphor-icons/react`（1.5px `regular` / 选中 `duotone` 钴蓝）。
3. **四场景统一复用（严格兑现 [`DESIGN_PRINCIPLES.md:53`](../archive/design/DESIGN_PRINCIPLES.md#L56)）**：
   - 通过单一 `<SilanInfiniteCanvas mode="space" | "evidence" | "compare" | "orchestration" nodeTypes={...} />` 复用同一套平移/缩放/吸附/连线/撤销/导出底座：
     - **`space`（空间无边笔记）**：支持自由 Markdown 卡片、内嵌动态笔记卡片（双击原地进入编辑模式，自动加 `.nodrag .nowheel` 防拖拽抢焦点）、本地文件卡、`SurfaceSpec` 活态卡片与空间分组框；
     - **`evidence`（证据板 / 导图）**：一键将某次深度对话的记忆引用、裁决、前提翻案铺开为可视证据图，支持 `d3-hierarchy` / `@dagrejs/dagre` 一键排版；
     - **`compare`（跨空间并排对照）**：从「知识」中枢勾选 2–4 篇跨空间笔记，一键平铺进无边画布对照阅读，并可直接连线写批注或框选多卡发起追问；
     - **`orchestration`（未来协作者/后台代理编排画布）**：`BotStudioWorkspace` 顶栏切换 `编排画布` 时复用同一画布引擎，仅替换受控的触发-条件-动作 `nodeTypes`。
4. **安全、零信标与 390px 优雅降级**：
   - 严禁外部链接卡片自动发起 favicon/OpenGraph 抓图请求（防止暴露用户内网 IP 或阅读隐私）；
   - 卡片内任何文本写入同样经客户端 `redactAllSecrets` + Daemon `PreSendSecretScanner` 凭据拦截；
   - **`390px` 移动端适配**：提供单指拖拽平移 + 双指捏合缩放 + 底部紧凑浮动动作条，并在顶栏提供一键切换 **「大纲列表视图」**，让手机用户可像阅读线性笔记一样浏览/编辑每张卡片，绝不强迫在 390px 屏幕上手工拉线。

---

## 4. 主题 C · 动态 UI（`SurfaceSpec`）与「对话 ↔ 动态笔记 ↔ 无边画布」生成即资产闭环

### 4.1 协议实证对照与取舍（Google A2UI vs. AG-UI vs. MCP Apps）

| 协议 / 规范 | 核实许可证 | 核心架构范式 | 对 Silan `SurfaceSpec` 的借鉴与取舍 |
| :--- | :---: | :--- | :--- |
| **Google A2UI** (`a2ui.org`) | **Apache-2.0** | **声明式安全组件目录**：Agent 只输出轻量 JSON 蓝图（绝不下发任意可执行 HTML/JS），宿主映射为受信任原生设计系统组件。 | **✅ 核心路线采纳**：完美契合 Silan「零任意代码执行、100% 瓷白/黑曜石视觉统一、Ring-0 出站脱敏可检、纯净 Markdown 无损降级」四大硬需求。 |
| **AG-UI** (`ag-ui-protocol`) | **MIT** | **流式事件与共享状态传输层**：规范前端 ↔ Agent 之间的状态快照/补丁、工具调用流与人类审批回传。 | **⚡ 轻量借鉴不整装**：Silan 已有更轻且深度绑定 Ring-0 鉴权与 `authority_epoch` 的 Hono SSE + `WsHub` + `useStreamStore` 管线；仅借鉴其「双向状态补丁（用户改滑块/勾选清单 → 增量回写 `SurfaceState` 供下轮模型读取）」语义。 |
| **MCP Apps** (`ui://` 规范) | 开放规范 | **沙箱 `iframe` Web 应用**：MCP Server 通过 `ui://` 资源向宿主注入完整 HTML/CSS/JS 交互微应用。 | **⏸ 延后至远期三方插件扩展**：iframe 内嵌难以 100% 跟随 Silan 单一 CSS 拨盘、无法无损导出纯净 Markdown 且在画布多卡挂载时内存开销高；`v0.5.5` 坚持 100% 原生声明式 `SurfaceSpec`，未来仅对明确需要自定义交互页面的三方 MCP 工具提供受限沙箱 iframe。 |

### 4.2 八大 `SurfaceSpec` 原语底层成熟组件选型（100% 宽松许可 + 安全审计）

| `SurfaceSpec` 原语 | 核心适用场景（全人类视角） | 底层成熟组件 & 许可 | 新增 Gzip 体积 | 纯净 Markdown 降级导出格式 |
| :--- | :--- | :--- | :---: | :--- |
| **`DecisionChoice`** | 方案拍定前的结构化权衡（写作者选结构、店主选供应商、PM 定优先级），支持一键「存为空间裁决（含翻案前提）」 | `@base-ui/react` (`RadioGroup` / `Checkbox` / `Collapsible`) · **MIT** | **`0 KB`**（已装） | 标题 + 选项列表（已选标 `[x]`）+ 利弊要点 + 翻案前提 |
| **`ComparisonMatrix`** | 跨文档/多方案/多商品/多合同条款维度对比 | **`@tanstack/react-table` v8** · **MIT**（`<= 4×6` 小表零开销直出网格） | `~14.6 KB`（懒加载，与下项共享） | 标准 GFM Markdown 表格 |
| **`ChecklistPlan`** | 可勾选轻量行动清单、采买/发布/旅行核对单，支持一键转为「我来跟进 / 对方跟进」 | `@base-ui/react/checkbox` + `motion` · **MIT** | **`0 KB`**（已装） | 标准 `- [ ]` / `- [x]` 任务清单 |
| **`DiffPreview`** | 稿件润色前后对照、报价单/合同条款修订对照、代码补丁对照 | **`diff@9.0.0`**（BSD-3，已装）渲染通用行/词级高亮对照；仅 `contentType: "code"` 时懒加载已装 **`@codemirror/merge@6.13.0`**（MIT） | **`0 KB`**（已装） | 标准 Unified Diff 代码块或前后对照引用块 |
| **`StructuredTable`** | 账单明细、订单表、调研文献表、参数清单（排序、筛选、列汇总、CSV/MD 导出） | **`@tanstack/react-table` v8**（MIT）+ 已装 **`@tanstack/react-virtual`**（超 100 行自动虚拟滚动） | 共用上项（`~14.6 KB` 懒加载） | 标准 GFM Markdown 表格 + 摘要统计行 |
| **`DataSeriesChart`** | 营收/毛利趋势、月度开支分布、调研指标对比、多轮实验走势 | 推荐懒加载 **`@visx/xychart` v4**（MIT，`~35–45 KB` gzip）或备选懒加载 **`recharts` v3**（MIT，`~97–120 KB` gzip）；微型趋势线复用现有 `<= 60 LOC` 纯内联 `<svg>` | `~35–45 KB`（或 `~97–120 KB`，**懒加载隔离**） | 数据摘要句 + 标准 GFM 数值源表（确保无图形环境完整可读） |
| **`ParameterTuner`** | 毛利试算、预算/房贷灵敏度推演、定价模拟、排期工时测算（拖动滑块实时重算关联结果） | UI：已装 **`@base-ui/react` (`Slider` + `NumberField`)**（`0 KB`）；<br>求值：**`jsep@1.6.0`（MIT，`3.5 KB` gzip，0 依赖）+ Silan `<= 80 LOC` 纯白名单数值 AST 求值器** | **`~3.5 KB`**（懒加载） | 当前锁定参数表 + 计算公式说明 + 当前试算结果 |
| **`ArtifactLinkCard`** | 引用空间内动态笔记、无边画布、本地挂载文件或历史裁决的紧凑可预览锚点 | `@base-ui/react/preview-card`（MIT，已装）+ `SilanUiIcon` | **`0 KB`**（已装） | 标准 Markdown 链接 / 引用摘要 |

#### 安全审计红线：`ParameterTuner` 为何严禁 `expr-eval` / `filtrex` / `mathjs`？
1. **`expr-eval`（已核实高危 CVE）**：存在 **CVE-2025-12735** 与 **CVE-2025-13204**（CVSS **9.8 严重**）——因未严格封堵 `MEMBER` 访问与上下文对象原型链，不可信表达式可通过 `__proto__` / `constructor` 升级为任意代码执行（RCE）；即使部分 fork 已修补，作为给 LLM 生成表达式直接求值的入口，绝不应暴露任意成员访问面。
2. **`filtrex`（CSP 冲突）**：内部调用 `new Function()` 动态编译 JS 字符串，在严格安全策略（无 `'unsafe-eval'` 的 CSP，及未来桌面壳严格沙箱）下会被浏览器直接拦截。
3. **`mathjs`（包体过重 + 解析面过大）**：完整包体数百 KB，且存在解析器 RCE 历史（**CVE-2026-41139**，v15.2.0 修复），包含矩阵/符号代数等个人参数沙盘无需的巨大攻击面。
4. **Silan 推荐方案（`jsep@1.6.0` + 严格白名单递归解释器）**：
   - `jsep` 仅做词法与语法解析产出纯 JSON AST，**零 `eval`、零 `new Function`、零依赖**；
   - 求值器显式白名单节点类型：`Literal`（仅有限数值）、`Identifier`（仅从 `Object.create(null)` 变量表 via `Object.hasOwn` 取值）、`UnaryExpression`（`+`/`-`）、`BinaryExpression`（`+`/`-`/`*`/`/`/`%`/`**`/比较）、`ConditionalExpression`（`? :`）、`CallExpression`（仅允许 `min/max/round/floor/ceil/abs/pow/sqrt/clamp/if` 10 个纯数学函数）；
   - **硬拒一切 `MemberExpression`（`a.b` / `a[b]`）、`ThisExpression`、`Compound`、超深 AST（`depth > 16`）与超节点数（`nodes > 128`）**；除以零与 `NaN`/`Infinity` 优雅显示「—」，彻底免疫一切注入与 DoS。

---

### 4.3 「一处声明、四处复用」生成即资产闭环架构（对话 ↔ 动态笔记 ↔ 无边画布 ↔ `Today` 钉选小组件）

```mermaid
flowchart LR
  LLM["Silan / S2 输出<br/>SurfaceSpecV1 JSON"] -->|"Ring-0 脱敏 + Zod 严格校验"| Stream["1. 对话流状态保活<br/>turn.surfaces[]"]
  Stream -->|"用户交互调参/勾选<br/>PATCH /api/surfaces/:id/state"| Stream
  Stream -->|"沉淀 ▾ → 插入动态笔记"| Note["2. 动态笔记 NoteBlock<br/>(kind: 'surface' + Tiptap NodeView)"]
  Stream -->|"沉淀 ▾ → 贴成无边画布卡"| Canvas["3. 无边画布活态卡<br/>(JSON Canvas 1.0 text + silan.spec)"]
  Stream -->|"沉淀 ▾ → 钉到 Today"| Today["4. Today 定制小组件<br/>(SurfaceDataBinding 受控刷新)"]
  Note <-->|"ref_note_id 双向同步"| Canvas
  Note -->|"导出纯净 Markdown"| MD["通用 .md 永久可读"]
  Canvas -->|"导出 .canvas"| JC["Obsidian JSON Canvas 1.0"]
  Stream -.->|"追问此卡片 (携带最新状态)"| Ask["5. 选中/卡片反向追问<br/>TuckedTray P3 → PromptBar"]
  Note -.->|"追问此卡片"| Ask
  Canvas -.->|"框选/追问卡片"| Ask
  Today -.->|"围绕小组件追问"| Ask
```

1. **统一契约（`packages/contracts/src/v055-surface.ts`，Rank 2，领域中性）**：
   - `SurfaceSpecV1Schema` 严格 `.strict()` 校验：`{ version: 1, surfaceId, kind, title, summary?, payload, state?, dataBinding?, fallbackMarkdown, provenance: { spaceId?, turnId?, sourceRef?, createdAtMs } }`；单卡片 JSON 上限 `<= 128 KiB`，所有字符串出站必过 `OutputRedactor` + `PreSendSecretScanner`。
   - **受控声明式数据源绑定（`dataBinding?: SurfaceDataBinding`）**：仅供钉选至 `Today`（或动态笔记/画布的活态视图）按需刷新，支持枚举来源 `{ source: "space_commitments" | "space_notes" | "playbook_runs" | "calendar_today" | "memory_review", spaceId?, playbookId?, refreshMode: "manual" | "on_open" | "hourly" }`，由 Daemon 本地查询并映射为 `SurfaceSpec.payload`——**全程零模型生成/执行任意 JavaScript**，且受 Ring-0 隔舱权限严格约束。
2. **一处声明、四处复用（单一 `<SurfaceRenderer spec state mode="stream" | "note-block" | "canvas-card" | "today-widget" onStateChange onAskFollowUp />`）**：
   - **处 1 · 对话流状态保活**：挂在 `CommittedTurnRow`（限宽 `560px` 左齐，不破编辑稿视觉语法）；用户的交互态（勾选的清单、选中的决策项、拖动后的滑块值、表格排序筛选）经防抖写入 `PATCH /api/spaces/:id/surfaces/:surfaceId/state`（加密落盘或存于 `surfaces` 表绑定 `compartment_id`），刷新/切空间后状态完整保留。
   - **处 2 · 动态笔记内嵌活态块与纯净导出**：在 `packages/notes` 中增量支持 `kind: "surface"` 块（或零迁移备选方案见 §7.3），编辑器内通过 Tiptap 自定义 `ReactNodeViewRenderer` 活态渲染 `<SurfaceRenderer mode="note-block" />`（同样遵守 `HumanBlockProtectedError`——用户亲手改过的参数/勾选块，代理不得静默覆写）；调用 `exportMarkdown()` 时自动输出 **`fallbackMarkdown` 纯净标准 Markdown**，零厂商锁定，且 `note_fts` 索引 `title + summary + fallbackMarkdown` 保障全文可搜。
   - **处 3 · 无边画布可拖拽活态卡片**：拖入或沉淀至无边画布时生成合法 JSON Canvas 1.0 `text` 节点（`text: fallbackMarkdown`，`silan: { kind: "surface", surfaceId, spec }`），卡片主体包在 `.nodrag .nowheel` 容器内可直接在画布上拖滑块/勾选/排序，点击标题栏拖动卡片或拉出贝塞尔连线指向证据笔记。
   - **处 4 · `Today` 一键钉选定制小组件（Phase B）**：对话中用户说一句“帮我做个本周毛利试算器”或“汇总下所有待对方跟进的事项对比表”，生成后点 **`钉到 Today`** 即落入 `Today` 模块区，以 `<SurfaceRenderer mode="today-widget" />` 紧凑呈现、支持拖拽排序与一键解钉；关联空间执行 **彻底遗忘** 时，对应钉选小组件同事务原子清除，绝不残留幽灵卡片。
   - **闭环第 5 拍 · 携带实时状态的反向追问**：四处场景任意卡片右上角均配极简 `追问` 图标，点击后将 `{ surfaceId, title, currentStateDiff, summary }` 置入 `TuckedTray` P3 槽位——Silan 下一轮看到的不是旧的初始文本，而是**用户刚刚调整后的最新滑块值 / 勾选结果 / 决策选择**，形成真正的协作推演闭环。

---

## 5. 主题 D · 与 `S2 Harness v2` 前端接线衔接（最小无侵入方案）

对照 [`docs/plans/s2-harness-v2-plan.md`](../archive/plans/s2-harness-v2-plan.md) §6 及已合入 `0a0bf36` 的 `S2-W1` 真实后端路由（`apps/daemon/src/runtime-single-turn-fallback.ts:320-352`（历史 `0a0bf36:apps/daemon/src/runtime-single-turn-fallback.ts#L320-L352`）、`apps/daemon/src/routes-s2-assets.ts:18-94`（历史 `0a0bf36:apps/daemon/src/routes-s2-assets.ts#L18-L94`）），在 Wave 1「先打磨手感」阶段即可用 **4 处极薄、零视觉噪音的增量接线** 顺滑承接 `S2-W1..W3` 全能力：

1. **SSE 传输与流式缓冲薄扩展（纯数据层，零 DOM 改动）**：
   - [`apps/web/src/api/sseStream.ts:10-58`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/api/sseStream.ts#L10-L58)：`DaemonSseEvent` 增量识别 `tool_start`、`tool_update`、`tool_end`、`s2_status` 四种新事件帧（向后 100% 兼容既有 `tool_call`）；
   - [`apps/web/src/hooks/daemonTurnDispatch.ts:144-166`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/daemonTurnDispatch.ts#L144-L166)：从 `meta` 帧捕获 `runId`、`promptBundleHash`、`policyHash`，并将 `tool_start/update/end`、`s2_status` 同步推进 `useStreamStore`；
   - [`apps/web/src/stores/useStreamStore.ts:9-36`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/stores/useStreamStore.ts#L9-L36)：`StreamingTurnState` 增补 `runId`、`s2Status`；`StreamingToolCall` 增补 `stepIndex`、`durationMs`、`startedAtMs` 与 `rAF` 合并的有界实时输出尾窗（`liveOutputTail <= 4 KiB`），确保高频 `sandbox_compute` / `doc_search` 进度流 `0` 掉帧且 `0` 无关组件重渲。
2. **`S2ExecutionTimeline` 丝滑升级（保持 1 行默认收折克制形态）**：
   - `apps/web/src/ui/ai/S2ExecutionTimeline.tsx:113-179`（历史 `0a0bf36:apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L113-L179`）：
     - 折叠态 1 行摘要在流式运行中平滑展示当前活跃步骤 + `IBM Plex Mono 400` 实时耗时（如 `沙箱确定性复算 · 1.9s`），`activate_tools` 静默归类为「按需展开授权工具」，不污染主摘要；
     - 收到 `s2_status` 时在标题行下方仅浮出 1 行极轻中性/琥珀提示条（`retry`：「通道暂忙，正在第 1/3 次原步重试，已保留前序成果」；`compaction`：「已自动摘要早期轨迹，保留文件与笔记清单」；`steering`：「已收到插话指示，将在下一步生效」；`followup`：「正在衔接后续追问」），状态结束自动消隐；
     - 展开态每步展示真实 `durationMs` + 极细耗时比例条，点开「实时输出」可流式查看已脱敏的 `tool_update` 尾窗。
3. **运行中软插话（Steering）与审批原地续跑（True Resume）无侵入融入 `PromptBar`**：
   - **现状痛点**：`PromptBar.tsx:292-298`（历史 `0a0bf36:apps/web/src/components/PromptBar.tsx#L292-L298`） 与 [`useThreadStream.ts:83`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/hooks/useThreadStream.ts#L83) 在 `busy === true` 时锁定发送，用户纠偏只能按 `Stop` 硬中断重来。
   - **无侵入升级**：当 `activeStream.runId` 存在且正在运行 `S2` 时，**保持 `PromptBar` 输入框可自由打字**：
     - 输入框为空时：右侧保持现有 `Stop` 按钮（`0` 视觉变化）；
     - 用户键入纠偏指令时：按钮区优雅浮出主动作 **`插话纠偏 ⏎`**（调用 `POST /api/spaces/:id/s2/runs/:runId/steer` 或 `/api/bots/:id/s2/runs/:runId/steer`）+ 轻副动作 **`结束后追问`**（`follow-up`），同时保留 `Stop` 按钮；排队成功后在 `TuckedTray` 闪现安静计数回执（`已排入 1 条纠偏指示`），绝不抢占主屏。
   - **审批后原地续跑（`S2-W3`）**：[`S2BatchConfirmCard.tsx:78`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx#L78) 与 [`S2ExecutionTimeline.tsx:98`](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx#L98) 调用 `resumeS2Fiber` 时，当挂起项存在续跑快照（`hasResumeSnapshot`）默认传 `{ approved, continueRun: true }`，用户点击「批准并执行」后自动衔接执行 `verify_recipe` 并回填终态回复。
4. **Prompt / Policy 热更新高级治理入口（默认折叠，零日常噪音）**：
   - 在 `SettingsModal` → **`模型`** 标签页底部新增默认收折的 `@base-ui/react/collapsible` 区域 **`「执行策略与提示资产（高级）」`**（仅当 `GET /api/settings/s2-assets` 返回 `200` 时渲染，兼容旧宿主自动隐藏）：
     - 展示当前 `versionSeq`、`promptBundleHash` / `policyHash` 短指纹（`IBM Plex Mono 400`）与 `lastReloadError`（校验失败自动回滚上一有效快照的诚实提示）；
     - 提供「立即重载资产」按钮（`POST /api/settings/s2-assets/reload`）与受 `S2_HARD_KERNEL_CEILINGS` 硬边界钳位的常用软策略调节控件（如 `maxToolSteps` `1..48`、`retry.maxRetries` `0..5`、`steeringMode` `all / one-at-a-time`，走 `PUT /api/settings/s2-policy`）；
     - 后续后端与前端同步合入 `s2-harness-v2-plan.md` §6.3 的 5 个 WS 事件（`s2.assets_reloaded` / `s2.assets_reload_failed` / `s2.run_steered` / `s2.compacted` / `s2.fiber_continuation_completed`）时，在单次 PR 内同步更新 `packages/contracts/src/runtime.ts`、`wsQueryPatcher.ts`、`wsInvalidationMap.ts` 与 `apps/web/tests/perf-and-bugs.test.ts` 锁步校验。

---

## 6. 分波推荐落地路线图（Wave 1 先打磨手感 → Wave 2 无边笔记与动态 UI 融合）

严格遵循 [`docs/DEV_WORKFLOW.md`](../DEV_WORKFLOW.md) 纪律：**单依赖所有者先在 `main` 锁版本并过 `BOUNDARY-2` → 视觉层走高保真交互原型评审（`1280 / 728 / 390 × light / dark`）经 Lev 拍定后解锁 → 纯数据/契约/API 层并行推进 → 每波过独立跨模型 Red-Team + 黑盒 QA 双签收**。

### 6.1 Wave 1（`v0.5.5-W1`）：先打磨好手感 + `Today` V1（Phase A）+ `S2` 实时接线

- **新增依赖预算**：仅 **2 个核心 MIT 包** `@tiptap/extension-table@^3.35.3`（`~10–15 KB` gzip）+ `@daypicker/react@^10`（内置 `date-fns` v4，`~19 KB` gzip，可随 `Today` 视图懒加载），可选 `@tiptap/extension-typography@^3.35.3`（`~2 KB`）与 `@atlaskit/pragmatic-drag-and-drop`（Apache-2.0，`~3–5 KB`，若 Phase A 先在自定义布局抽屉用已装 `motion` `Reorder` 则为 `0 KB`）。
- **四条高内聚交付子线**：
  1. **W1-A 动态笔记桌面级写作手感**：Tiptap v3 `TableKit` 真实表格编辑与 GFM 往返 + `BubbleMenu` 选区格式/追问浮栏 + `DragHandle` `onNodeChange` 块菜单（含触屏适配）+ `@floating-ui/dom` 防裁切 `/` 菜单 + 纸边 `blockId` 锚定边注 + 折行标题与实时字数。
  2. **W1-B 全站控件统一与 390px 精修**：迁移 4 处手写弹层、3 处原生 `<select>` 与工具提示至已装 `@base-ui/react@1.10.0`；`OverlaySheet` 起止态退场过渡 + `SettingsModal` 响应式减动效修复 + 接入 5 枚品牌空态微插画 + 桌面快捷键补齐 + 390px 触控热区/软键盘安全区 + 全站旧承诺文案清理为 **「我来跟进 / 对方跟进」**。
  3. **W1-C `Today` V1 主窗口（Phase A）**：将被动「此刻」升格为 `Today` 日常主窗口——内置 `@daypicker/react` v10 + `date-fns` v4 轻日历（日/周/月切换回溯历史日迹与未来到期跟进，已连 CalDAV 时无缝叠加真实日程时间线）+ 0 占位条件关注区 + 零摩擦 Tiptap v3「今日随手记」+「我来跟进 / 对方跟进」+ 内置模块（日历/随手记/跟进/活跃空间/Wiki 回顾）开关与拖拽排序 + 底部直连 `PromptBar` 与日终受控沉淀；后端补薄路由 `GET/POST /api/today/note` 与布局偏好存储。
  4. **W1-D `S2 Harness v2` 无侵入接线**：`sseStream.ts` / `useStreamStore.ts` 接入 `tool_start/update/end`、`s2_status`、`runId`；`S2ExecutionTimeline` 实时耗时与状态微条；`PromptBar` 运行中无缝「插话纠偏 ⏎」与审批 `continueRun: true`；`SettingsModal` 高级折叠热更新策略区。
- **Wave 1 退出门禁**：所有页面在 `1280/728/390 × light/dark` 零溢出零裁切、Tiptap 表格/IME/撤回/并发冲突全通、`Today` 日/周/月回溯与内置模块开关排序丝滑且空载日 0 废框、`S2` 实时流与热调端到端验证通过、`npm run test:boundary` 与 `tests/brand-boundary.test.ts` 全绿。

### 6.2 Wave 2（`v0.5.5-W2`）：无边笔记画布、动态 UI（`SurfaceSpec`）与 `Today` V2（Phase B）融合闭环

- **新增依赖预算（全部严格懒加载隔离，`0 KB` 核心首屏负担）**：
  - 画布异步块（`canvas-vendor`）：`@xyflow/react@^13`（MIT）、`zundo@^5.1.0`（MIT，`491 B`）、`@dagrejs/dagre@^3.1.5`（MIT）、可选 `d3-hierarchy`（ISC）；
  - 动态 UI 异步块（`surface-vendor`）：`@tanstack/react-table@^8`（MIT）、`jsep@^1.6.0`（MIT，`3.5 KB`）、图表引擎 1 选 1（`@visx/xychart` v4 MIT 或 `recharts` v3 MIT）；
  - `Today` V2 原位跨区拖拽排序（若 Phase A 未引入）：`@atlaskit/pragmatic-drag-and-drop`（Apache-2.0，`~3–5 KB`）或 `@dnd-kit/react@0.5.0`（MIT，`~14 KB`）。
- **三条高内聚交付子线**：
  1. **W2-A 后端开放画布存储与 `SurfaceSpecV1` 契约**：`packages/contracts` 新增 `v055-canvas.ts`（JSON Canvas 1.0 + `silan` 扩展）与 `v055-surface.ts`（8 大声明式原语 + `SurfaceDataBinding`）；`packages/notes/src/canvas-*.ts` 实现 SQLite 存储、节点级并发自动变基、`canvas_fts` 检索、`ref_note_id` 双向联动、`.canvas` 无损导入导出与 0 字节**彻底遗忘**。
  2. **W2-B 受 Silan 治理的无边画布前端**：`LazyInfiniteCanvas`（100% `foundation.css` Token、零外部信标、60fps `zundo` 撤销、自动排版、390px 列表大纲视图），复用于空间无边画布、证据板/导图与「知识」跨空间双选一键平铺对照（并预留 `BotStudioWorkspace` 编排画布插槽）。
  3. **W2-C `SurfaceSpec` 八大原语、`Today` V2（Phase B）与四处复用闭环**：实现 8 原语与零 `eval` `jsep` 安全求值沙盘，打通「对话流状态保活 → 动态笔记 `NodeView` + 纯净 Markdown 导出 → 无边画布可拖拽活态卡片 → 一键『钉到 Today』定制小组件（受控本地数据绑定刷新）→ 携带实时状态反向追问」完整闭环。
- **Wave 2 退出门禁**：非画布/非图表路径主 bundle 增量 `0 KB`；导出的 `.canvas` 通过 JSON Canvas 1.0 校验并在外部解析器可读；`jsep` 沙盘与 `Today` 小组件数据绑定通过原型链污染/零 JS 执行/严格 CSP 红队测试；Space 彻底遗忘后画布、`SurfaceSpec` 与 `Today` 钉选卡残留 `0` 字节；独立双签收全绿。

### 6.3 全人类用户视角检查矩阵（Universal Human-First Gate）

| 用户画像 | Wave 1（手感 + `Today`）核心收益 | Wave 2（无边画布 + `SurfaceSpec`）核心收益 | 中立性校验 |
| :--- | :--- | :--- | :--- |
| **写作者 / 研究者** | 动态笔记支持可视化表格、选中即润色/引用、纸边边注不遮正文；早晨打开 `Today` 直接落笔随手记，日终一键沉淀入书稿空间。 | 把 15 条史料/书摘与跨空间笔记平铺在证据板画布上连线梳理脉络；用 `DiffPreview` 对照两版章节改稿，导出 `.md` / `.canvas` 永久可读。 | 全程零代码术语、零 git/CLI 强迫；Markdown 与 `.canvas` 开放互操作。 |
| **小店主 / 运营者** | `Today` 聚合当日供应商日程与「我来跟进 / 对方跟进」清账单；`S2` 复算大账单时实时看见进度，中途可软插话补充“剔除退货单”。 | 用 `ParameterTuner` 拖动客单价/毛利率/折扣滑块实时试算利润，`StructuredTable` 筛选对账明细，`DataSeriesChart` 看月度趋势，一键贴进经营复盘画布。 | `jsep` 安全沙盘面向普通数字推演；表格与图表零公式编程门槛。 |
| **产品经理 / 设计师 / 家庭组织者** | 390px 手机端单手随手记、丝滑滑动抽屉与大触控热区；`DecisionChoice` 整理装修/排期/采购方案。 | 用 `ComparisonMatrix` 横评方案、`ChecklistPlan` 推进执行清单，并将关联卡片摆上空间无边画布共享给 3–5 人家庭/小团队协同。 | 3–5 人共享空间沿用温和冲突卡与明晰隐私边界，零企业级复杂权限负担。 |
| **软件开发者** | 快捷键直达、`S2` 实时流式输出与失败自动重试、高级折叠区热调 Loop Policy 而不污染通用设置。 | 代码空间按需懒加载 `@codemirror/merge` Diff 视图与架构梳理画布；非代码空间 0 存在感。 | 专业代码 Diff 与策略热调均严格条件按需浮出。 |

---

## 7. Lev 已确认的关键技术取舍与后端统一抽象原则（2026-12-21 定案）

以下 **3 项关键技术取舍** 及 **1 项后端统一抽象原则** 已由 Lev 于 2026-12-21 正式确认（全部按推荐方案 **选项 A** 落地），可直接作为 Wave 1 交互原型与实施方案编制的锁定输入：

### 取舍 1 · `@xyflow/react` 隐藏角标的品牌与商业赞助策略 — **已选定：选项 A**
- **客观核验事实**：`@xyflow/react` 为纯 **MIT 许可**，客户端零遥测信标；法律上可自由设置 `proOptions={{ hideAttribution: true }}`。但维护团队的公开社区倡议为「个人/开源项目可自由隐藏；商业盈利产品隐藏角标请订阅 React Flow Pro」。
- **✅ 已定案（选项 A）**：采纳 `@xyflow/react` v13（MIT）并封装在 `SilanCanvasPort` 后，当前个人自用/开源阶段开启 `hideAttribution: true` 保持瓷白纯净界面，同时写入治理记录——未来 Silan 商业化发布时正式采购 React Flow Pro 赞助支持开源生态。
- **未选方案（选项 B）**：在商业化前于无边画布右下角保留极低存在感灰调角标（如 `opacity-35`）。

### 取舍 2 · `SurfaceSpec` 图表原语（`DataSeriesChart`）懒加载引擎 — **已选定：选项 A（`@visx/xychart` v4）**
- **✅ 已定案（选项 A · 轻盈与瓷白美学优先）**：选用 **`@visx/xychart` v4**（MIT，原生 React 19，`~35–45 KB` gzip 懒加载；后续若需饼图/环图再按需增补极轻的 `@visx/shape`）。体量不到 Recharts 一半，原生 SVG 极易以 Silan CSS 变量精准控制 1px 细线与勿忘我钴蓝，在对话流、动态笔记、无边画布缩放节点与 `Today` 紧凑小组件中尺寸稳定，配合 `ParameterTuner` 滑块实时重算 `60fps` 零抽搐（微型趋势线继续用现有 `<= 60 LOC` 内联 SVG）。
- **未选方案（选项 B）**：`recharts` v3（MIT，原生 React 19，`~97–120 KB` gzip 懒加载）。因 `SurfaceSpecV1` 契约与前端渲染引擎解耦，未来若需补充复杂雷达/树图仍可无损替换或扩展渲染器。

### 取舍 3 · `Today` 模块排序自由度 & 持久化结构 — **已选定：3A 选项 A + 3B 选项 A**
- **3A · `Today` 自定义小组件布局自由度与排序引擎 — ✅ 已定案（选项 A · 瓷白克制双区栈）**：
  - 仅开放「标准全宽 / 半宽等宽」两档规整形态 + 开关与跨区拖拽排序（Phase A 抽屉内用已装 `motion` `Reorder` 零增量，Phase B 原位拖拽用 **`@atlaskit/pragmatic-drag-and-drop`** Apache-2.0 `~3–5 KB` 或 `@dnd-kit/react@0.5.0` MIT），天然保住 `1280/728/390` 呼吸留白，不引入 `react-grid-layout` 2D 自由像素缩放。
- **3B · `Today`「今日随手记」与 `SurfaceSpec` 在 `packages/notes` 中的存储形态 — ✅ 已定案（选项 A · 一等持久化）**：
  - `Today` 随手记作为一等 `NoteDocument`（归属保留的个人日脉隔舱 `cmp_daily` + `daily:YYYY-MM-DD` 标签，支持日/周/月回溯、FTS5 搜索、Markdown 导出与 0 字节**彻底遗忘**）；`SurfaceSpec` 在 `NOTE_BLOCK_KINDS` 中增量新增 `"surface"` 块（导出纯净 Markdown，应用内活态 `NodeView`）。

### 7.4 后端统一抽象原则（Lev 2026-12-21 确认：**「外层主权抽象统一，内层拓扑分治」**）

针对后端将动态笔记、`Today` 随手记/主窗口、无边画布与 `SurfaceSpec` 纳入**同一抽象体**的复用路线，确认采用以下边界清晰的分层实现，严防“宽表大泥球”与数据双写：

1. **外层统一受治理认知工作面信封（写一次，全形态自动继承）**：
   - 收口于 `packages/notes`（Ring-1.5 认知域；Ring-0 仍保持零业务名词，严格通过闭合测试），共享统一主权与生命周期：`id`、`kind`、`(spaceId, compartmentId)` 归属与单事务 0 字节**彻底遗忘**、通用子项级 `baseRevision` 乐观锁变基 + 人类写保护、统一 FTS5 `trigram` 全文检索、统一 `provenance` / 跨对象引用与 `TuckedTray` 反向追问。
2. **内层按真实物理拓扑分治（各持最简洁无损数据结构，经统一 `id` 互指组合）**：
   - **1D 线性文档（动态笔记 + `Today` 今日随手记）**：直接复用 `notes` + `note_blocks` + `note_sections`（仅增量支持 `kind: "surface"` 与 `daily:YYYY-MM-DD` 日期标记，零重复建表，保住 GFM Markdown 无损往返）；
   - **2D 空间图（无边画布）**：同域下用独立干净的 `canvas_nodes` + `canvas_edges` 承载坐标、分组与有向连线，1:1 无损映射 **Obsidian JSON Canvas 1.0（`.canvas`）**，通过 `ref_id` 直指任意笔记或 `SurfaceSpec` 实现改一处双端同步；
   - **轻聚合视口（`Today` 主窗口）**：不复制也不拥有待确认、日程、我来跟进/对方跟进或随手记的业务真相源，仅持久化极轻的「内置模块开关/排序 + 钉选 `surfaceId` 引用列表」，全部数据按需引用各自唯一真相源，彻底消除状态漂移。
