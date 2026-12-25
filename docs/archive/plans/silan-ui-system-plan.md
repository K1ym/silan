# Silan UI 组件库与交互文档站架构实施方案（`@silan/ui` + `apps/ui-docs`）

> **3-Line Brief**
> - **目标（Goal）**：对标 `https://ui.lobehub.com/`（`@lobehub/ui`）的单一真源组件体系，同时升级为 **Silan 全站 100% 组件覆盖的「可视化 UI 质感打磨与外部开源组件试验场（Visual Craft & External Component Lab）」**——100% 守住 Silan 品牌灵魂（95% 纯中性瓷白 `#FFFFFF` / 曜石黑 `#0E0E0F` + 唯一品牌色勿忘我钴蓝 `#2F5FA8`、`Outfit` + `IBM Plex Mono`、`@base-ui/react` + Tailwind v4 + `motion` + Phosphor CSR），分 3 波（`Wave U1 → U2 → U3`）落地零后端依赖的纯 Ring-2 组件库 `packages/ui`（`@silan/ui`）、`apps/web` 无损接线消费，以及覆盖 **Tier 1 基础原语 + Tier 2 AI/Agent OS 原语 + Tier 3 全站 91 个产品复合模块** 的轻量实时交互文档与质感实验室 `apps/ui-docs`。
> - **明确非目标（Non-Goals）**：
>   1. **Phase 1 严守调研与设计停靠边界**：本阶段仅产出本架构方案与高保真离线交互原型 [silan-ui-showcase.html](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/silan-ui-showcase.html)，**零改动**任何 `apps/**`、`packages/**`、`package*.json`、`tests/**`、`AGENTS.md`、现网 `:4731` / `~/.silan-data` / 主仓 `apps/web/dist`，且不合入 `main`、不 `git push`。
>   2. **绝不照搬暗黑赛博视觉或引入重型文档/样式栈**：不引入 `antd`、`antd-style`、`@emotion/*`、`lucide-react`、`dumi`、`storybook`、`vaul` 等外部框架或非许可依赖；不手搓底层弹层/无障碍/Diff/代码高亮/JSX 解析轮子；外部试装开源组件统一隔离在 `apps/ui-docs/src/experiments/` 试验区，仅在 Lev 肉眼实看对比确认后才沉入 `packages/ui` 生效全站。
>   3. **不越权进入 Ring-0/1/1.5 业务与状态层**：`@silan/ui` 严格保持浏览器纯净与状态无关，严禁引入 Node 内置模块、`packages/kernel..ports`、`@tanstack/react-query`、`zustand` 或任何 `apps/web/src/api/*` 耦合；Tier 3 复合模块的演示 Fixture 严格隔离在 `apps/ui-docs/src/fixtures/`，绝不污染 `apps/web/src` 生产代码；不提前在 Wave U1–U3 中开发独立桌面端壳（`apps/desktop` 归属 `v0.6`）。
> - **绿灯判据（轻量直出 · 零红蓝队评审开销）**：
>   - **评审节奏（Lev 2026-12-21 指令）**：UI 组件库与交互文档站**不跑多轮红蓝队 / 跨模型代码审查**；每次交付仅需通过硬工程门禁与干净渲染自查，省下 token 直接交给 Lev 肉眼实看实调。
>   - **Phase 1（当前）**：`node --test tests/brand-boundary.test.ts tests/boundary.test.ts` 5/5 全绿；`node scripts/verify-prototype.mjs docs/design/prototypes/silan-ui-showcase.html`（静态 0 `vh` / 0 CDN / 0 禁词 + Headless Chromium `1280×800 / 728×780 / 390×844 × light/dark` 6 矩阵 + 移动端抽屉命中全绿）；本地洁净提交并通过 `html_render` 直接呈现给 Lev 试玩确认。
>   - **Wave U1–U2（获批后先实施包抽提与 `apps/web` 接线）**：干净检出顺序安装（`npm ci && npm --prefix packages/ui ci && npm --prefix apps/web ci`）后，`npm --prefix packages/ui run typecheck && npm --prefix packages/ui test && npm --prefix apps/web run typecheck && npm --prefix apps/web test && npm --prefix apps/web run build && npm run test:boundary && node --test tests/brand-boundary.test.ts` 全绿；隔离 `127.0.0.1:0` 真 daemon 下自查 `apps/web` `1280 / 728 / 390 × light/dark` 零报错、零溢出、跨包 Tailwind 工具类生效、`390px` 四类触控热区实测通过。
>   - **Wave U3（新增 `apps/ui-docs` 全站三层组件与 Craft Lab 后全量门禁）**：在 U1–U2 门禁基础上追加 `npm --prefix apps/ui-docs ci && npm --prefix apps/ui-docs run typecheck && npm --prefix apps/ui-docs run build` 与 `apps/ui-docs` 6 矩阵干净渲染自查；全仓每源文件 `<= 600 LOC`，直接启动本地预览交给 Lev 肉眼调校。

---

## 1. 对标调研：`ui.lobehub.com`（`@lobehub/ui`）架构拆解与边界定调

基于 2026-12-21 对 `https://ui.lobehub.com/` 与 `lobehub/lobe-ui` 的线上核验，`@lobehub/ui` 已从早期重度耦合 `antd` + `antd-style` 演进至现代轻量化架构（v4 → v6）：

### 1.1 `@lobehub/ui` 最值得借鉴的 5 项骨架能力
1. **底座收敛至 Base UI + React 19 + 原生 CSS Variables**：最新版本完全剥离 Ant Design，转而以无样式高可访问性底座（Base UI）配合原生 CSS 自定义属性（`--lobe-*`）与 `data-theme` 属性实现零闪烁明暗与主题切换——这与 Silan 仓内已锁定的 `@base-ui/react@^1.10.0` + `foundation.css` 主控旋钮高度同构。
2. **多入口子路径按需拆分（Modular Entry Points）**：除核心入口外，按场景提供 `@lobehub/ui/chat`、`@lobehub/ui/mobile`、`@lobehub/ui/dashboard` 等子入口，避免普通页面承担重型代码高亮/Diff/流式引擎成本。
3. **AI-Native 原语一等公民地位**：将传统通用库缺席的 AI 交互高频原语沉淀为标准组件——如 `ActionIcon / ActionIconGroup`（带 Tooltip 与尺寸预设的紧凑图标按钮）、`Block`（Flex 容器）、`DraggablePanel`（边缘可拖放/折叠面板）、`ScrollShadow`（溢出边缘渐变提示）、`Markdown`（配合 `streamdown` 渲染流式正文与代码）、`CodeDiff`、`ElapsedTime`、`AnimatedNumber`、`Citation`、`FollowUp`、`AgentAvatar`、`Descriptions`、`Empty`、`GlideHighlight`。
4. **“活文档 + 游乐场”体验（`ui.lobehub.com`）**：清晰官网首页（Hero + Features 网格 + 精选预览）→ 左侧分类目录（General / Data Display / Layout / Feedback / Navigation / Input）→ 全局检索 → 每个组件页统一四件套：**实时可交互 Demo 舞台 + 实时 Props 控件调节面板 + 一键复制 TSX 代码 Tab + TypeScript API 属性表**，且支持全局明/暗与 Token 实时切换。
5. **真消费闭环（Single Source of Truth）**：主应用直接消费同一组件包，文档站渲染的正是生产代码同一份组件源码，彻底杜绝“文档好看、产品两套代码”的漂移。

### 1.2 学其骨架 vs 守住 Silan 灵魂（不可妥协红线）

| 维度 | `ui.lobehub.com` 做法 | Silan UI（`@silan/ui`）坚持的做法 | 依据 |
| :--- | :--- | :--- | :--- |
| **视觉气质与用色** | 偏科技暗黑/霓虹渐变、高对比发光玻璃、多主色可换 | **95% 纯中性黑白灰**（瓷白 `#FFFFFF` / 侧栏 `#FBFBFB`；曜石黑 `#0E0E0F` / 侧栏 `#121214`）+ **唯一品牌色勿忘我钴蓝 `#2F5FA8`**（深色 `#76B4FA`）+ 克制矿物语义色（琥珀 `#C8963E` / `#745002`、苔绿 `#437746`、砖红 `#AB4235`） | [BRAND_GUIDELINES.md:58-73](../brand/BRAND_GUIDELINES-fd0f6d0-visual.md#L61-L76) |
| **品牌锚点与图腾** | 3D 体积感 `AgentAvatar` / Emoji / AI 图标 | **Canon C-B 四分之一液态玻璃勿忘我**专属 Silan 主脑（四态自然动效：`wind` / `dew` / `bloom` / `water`）；协作者一律采用 **哑光瓷石图腾 `AgentTotem`**（`8×8×6×3 = 1,152` 组合，无嘴微光眼，禁星形/多边形/机器人） | [BRAND_GUIDELINES.md:14-39,126-165](../../brand/BRAND_GUIDELINES.md#L14-L39) |
| **样式与 Token 引擎** | `createStaticStyles` / `cssVar`（CSS-in-JS） | **零运行时 CSS-in-JS**：Tailwind v4 `@theme inline` + `tokens.css` **Master Dials 主控旋钮**（`--radius-scale`、`--border-hairline`、`--glass-blur-scale`、`--motion-scale`、`--weight-*`、`--icon-stroke`）+ `materials.css` 单一 `.mat-*` 材质层 | foundation.css:30-187（历史 `65443c2:apps/web/src/styles/foundation.css#L30-L187`）, [ui-invariants.test.ts:106-138](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/ui-invariants.test.ts#L106-L138) |
| **图标体系** | `lucide-react` 全量封装 | **90% `@phosphor-icons/react` 逐图标 CSR 导出**（默认 `regular` 1.5px、激活 `duotone` 钴蓝）+ **10% Silan 18 枚核心领域图标 `SilanUiIcon`**；严禁 `lucide-react` 与全量 barrel 导入 | [BRAND_GUIDELINES.md:169-186](../brand/BRAND_GUIDELINES-fd0f6d0-visual.md#L172-L189), [ui-invariants.test.ts:91-92,156-161](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/ui-invariants.test.ts#L91-L92) |
| **文档站技术栈** | Dumi（`dumi-theme-lobehub`）+ Umi 构建链 | **轻量 Vite 8 + React 19 + Tailwind v4 原生应用 `apps/ui-docs`**（复用仓内已装 `cmdk` + `shiki` + `motion` + `@silan/ui`，零额外构建链负担，毫秒级 HMR） | [DEV_WORKFLOW.md:20-31](../../DEV_WORKFLOW.md#L20-L31) |
| **产品文案与人群定位** | 面向 AI/AIGC 开发者与聊天应用 | **全人类中立、零开发者中心主义**；严守 [BRAND_GUIDELINES.md §5](../brand/BRAND_GUIDELINES-fd0f6d0-visual.md#L97-L126) 规范术语与 [tests/brand-boundary.test.ts](../../../tests/brand-boundary.test.ts) 零禁词门禁 | `AGENTS.md`, [DESIGN_PRINCIPLES.md:4-63](../design/DESIGN_PRINCIPLES.md#L4-L63) |

---

## 2. Silan 仓内现有 UI 资产精确盘点与耦合诊断（Real `file:line` Anchors）

已逐行实读全部 `apps/web/src/ui/**`（**27 文件，2,838 逻辑行** / 2,837 换行符，因 `S2BatchConfirmCard.tsx` 末尾无换行）、`apps/web/src/styles/**`（**9 文件，1,988 LOC**）、`apps/web/src/components/stream/**`（**7 文件，932 LOC**）及关联特征组件与测试门禁（全仓已有 **101 个** `apps/web/src` 文件消费 `@/ui/*`，**21 份**前端测试文件）。

### 2.1 现有 27 个 UI 原语抽提就绪度清单

| 分类 | 文件与精确行号 | 行数 | 底层依赖 | 抽提波次与就绪度 | 精确耦合点与解耦方案 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **基础控件** | [Button.tsx:1-39](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Button.tsx) | 39 | `cva`, `cn` | **U1 直提**（U2-B 增补 `loading`/图标槽） | 仅依赖 `cn`；U1-B 同步核查 390px 触控最小尺寸 |
| **基础控件** | [IconButton.tsx:1-34](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/IconButton.tsx) | 34 | `cn` | **U1 直提**（U2-B 组合 `ActionIcon`） | U2-B 基于 `IconButton` + `Tooltip` 提供 `ActionIcon` / `ActionIconGroup` |
| **基础控件** | [Badge.tsx:1-34](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Badge.tsx) | 34 | `cn` | **U1 直提** | 纯展示原语，5 语义色调（`neutral/accent/green/amber/red`）+ `pill/mono` |
| **基础控件** | [Input.tsx:1-35](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Input.tsx) | 35 | `cn` | **U1 直提**（U2-B 增补清除/前后槽） | 4 表面色（`page/field/surface/canvas`）+ 3 尺寸 |
| **基础控件** | [Switch.tsx:1-38](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Switch.tsx) | 38 | `cn` | **U1 直提**（U2-B 可选接 Base UI Switch） | 保留 `role="switch"`、`aria-checked` 与触感滑块 |
| **基础控件** | [SegmentedControl.tsx:1-63](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SegmentedControl.tsx) | 63 | `motion`, `motionPresets`, `useSilanReducedMotion` | **U1 随 Provider 同提** | 依赖 `motionPresets` 与 `useSilanReducedMotion`（均迁入 `@silan/ui`） |
| **基础控件** | [SelectField.tsx:1-116](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SelectField.tsx) | 116 | `@base-ui/react/select`, `icons` | **U1 直提** | SSR 安全且已处理空串哨兵 `EMPTY_SENTINEL` |
| **基础控件** | [Tooltip.tsx:1-52](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Tooltip.tsx) | 52 | `@base-ui/react/tooltip` | **U1 直提** | 支持 `render={children}` 零 DOM 破坏；支持外层共享 `TooltipProvider` |
| **基础控件** | [GlideMenu.tsx:1-61](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/GlideMenu.tsx) | 61 | `motion`, `motionPresets`, `useSilanReducedMotion` | **U1 随 Provider 同提** | 对标 Lobe UI `GlideHighlight`，纯 GPU `translateY` 滑动高亮层 |
| **浮层** | [OverlayModal.tsx:1-67](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/OverlayModal.tsx) | 67 | `@base-ui/react/dialog` | **U1 直提** | 全站唯一 modal `fixed inset-0` 宿主；支持嵌套 Esc 与焦点回弹 |
| **浮层** | [OverlaySheet.tsx:1-60](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/OverlaySheet.tsx) | 60 | `@base-ui/react/drawer` | **U1 直提** | 全站唯一 side-drawer 宿主（`z-50` 弹层严格高于 `z-40` 遮罩） |
| **动效上下文** | [SilanMotionProvider.tsx:1-53](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanMotionProvider.tsx) | 53 | `motion/react` | **U1 需解耦（2 行）** | `:3-4` 导入 `@/hooks/storeDefaults` 与 `@/stores/useUiStore`（`PerfMode = "balanced" \| "smooth"`，见 [useUiStore.ts:9](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/stores/useUiStore.ts#L9)）。迁入 `@silan/ui` 后改为纯 Prop `perfMode?: "balanced" \| "smooth"` + `reducedMotion?: boolean \| "auto"`，**完整保留 `:19-42` 的 media-query、DOM `MutationObserver`、`storage` 与 `silan-motion-pref-changed` 事件同步**；`apps/web` 留 10 行薄壳桥接 `useUiStore` |
| **品牌与图标** | [SilanLogo.tsx:1-192](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanLogo.tsx) | 192 | React `useId` | **U1 直提** | 严格数学 Canon C-B 几何（0 `<feGaussianBlur>`）；3 形态 × 5 状态 |
| **品牌与图标** | [AgentTotem.tsx:1-218](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/AgentTotem.tsx) | 218 | React `useId`, `cn` | **U1 直提** | 1,152 瓷石图腾确定性哈希 + 自由组装；同步导出 `TOTEM_SHAPES/GLAZES/EYES/GAZES` 元数据 |
| **品牌与图标** | [SilanUiIcon.tsx:1-273](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanUiIcon.tsx) | 273 | `cn` | **U1 直提** | 18 枚核心领域图标（`24×24` / `1.5px` + 钴蓝 Duotone） |
| **品牌与图标** | [icons.ts:1-111](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/icons.ts) | 111 | `@phosphor-icons/react/dist/csr/*` | **U1 直提** | 104 枚精选 CSR 单图标导出（防 Vite 解析全量 barrel） |
| **品牌与空态** | [EmptyStateIllustration.tsx:1-170](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/EmptyStateIllustration.tsx) | 170 | `cn` | **U1 直提** | 5 枚自适应空态微插画（`welcome / no-results / approval-gate / forgotten / offline-relay`） |
| **数据展示** | [QrCodeSvg.tsx:1-80](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/QrCodeSvg.tsx) | 80 | `uqr`, `cn` | **U1 直提** | 纯 React SVG 离线配对二维码（0 `innerHTML`、0 网络请求）；保留 `buildQrSvgPath` 导出 |
| **AI 原语** | [LoadingState.tsx:1-42](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/LoadingState.tsx) | 42 | `motion`, `useSilanReducedMotion` | **U1 直提** | 默认不触发嵌套 `role="status"` |
| **AI 原语** | [ThinkingState.tsx:1-73](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ThinkingState.tsx) | 73 | `motion`, `icons`, `motionPresets` | **U1 直提**（U2 接线 `ElapsedTime`） | 1px 左侧细线去卡片化思考折叠器；正文开始即自动收折 |
| **AI 原语** | [ApprovalCard.tsx:1-132](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ApprovalCard.tsx) | 132 | `Badge`, `Button`, `icons` | **U1 需解耦（2 行）** | `:3-4` 依赖 `DaemonEffectSummary` 与 `effectCopy`。在 `@silan/ui/ai` 改为纯域中立接口 `ApprovalItem`（`id/statusLabel/statusTone/actionable/inProgress/title/subtitle/target/detail`）；`apps/web/src/ui/ai/ApprovalCard.tsx` 保留向后兼容薄适配层调用 `effectCopy` |
| **AI 原语** | [ExecutorFailoverNotice.tsx:1-75](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ExecutorFailoverNotice.tsx) | 75 | `Badge`, `IconButton`, `icons` | **U1 需解耦（2 行）** | `:2-3` 依赖 `s2TimelineSummary` 与 `domain`。`@silan/ui/ai` 提供纯 `ChannelFailoverNotice`；`apps/web` 保留 `ExecutorFailoverNotice` 与 `describeFailoverReason` 导出 |
| **AI 原语** | [ToolChips.tsx:1-142](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ToolChips.tsx) | 142 | `motion`, `icons` | **U1 需解耦 + 安全保契约** | `:5,7` 依赖 `redactAllSecrets`（[promptHelpers.ts:78](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/promptHelpers.ts#L78) 返回 `{ cleaned, redactedCount }`）与 `AgentToolCall`，受 [wave-f1-streaming-motion.test.ts:677-717](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f1-streaming-motion.test.ts#L677-L717) 保护。**严格安全边界**：`@silan/ui/ai` 的纯 `ToolChips` 接收**已预脱敏的 `ToolCallDisplayItem[]`**（或可选完整 `SecretRedactor = (raw: string) => { cleaned: string; redactedCount: number }`，当 `redactedCount > 0` 且叶路径为裸后缀/短文件名时 fail-closed 省略路径）；`apps/web/src/ui/ai/ToolChips.tsx` 保留全部领域工具中文映射、4 轮脱敏循环与 `formatToolLabel / formatToolDetail / resolveToolDisplayName` 公开导出，同时覆盖历史提交态与流式态 |
| **AI 原语** | [S2LiveStepList.tsx:1-188](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2LiveStepList.tsx) | 188 | `Badge`, `icons`, `useSilanReducedMotion` | **U1 需解耦（4 行）** | `:3-10` 依赖 `s2TimelineSummary`、`redactAllSecrets`、`v055Contracts`。U1 抽提纯 `ExecutionStepList`（内建纯时长格式化；接收已脱敏或经 `SecretRedactor` 脱敏的步骤与通知），U2 统一复用独立 `ElapsedTime` 原语；`apps/web` 保留 `S2LiveStepList` 与 `formatRuntimeNoticeLabel` 适配导出 |
| **AI 原语** | [S2ExecutionTimeline.tsx:1-220](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx) | 220 | `@base-ui/react/collapsible` | **U1 拆“纯视图 / 连接层”** | `:3,5-10` 依赖 `@tanstack/react-query`、`resumeS2Fiber`、`queryKeys`。纯展示、Collapsible、rAF 合批与卸载清理（`cancelAnimationFrame`）、插话 UI 回调迁入 `@silan/ui/ai` 的 `ExecutionTimeline`；`apps/web/src/ui/ai/S2ExecutionTimeline.tsx` 瘦身为 `<= 110 LOC` Connected Adapter 负责 `resumeS2Fiber`、`extractS2WakeRejected`、Query 缓存失效及 `describeTimelineResumeOutcome` 导出 |
| **AI 原语** | [S2BatchConfirmCard.tsx:1-236](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx) | 236 | `Badge`, `Button`, `icons` | **U1 拆“纯视图 / 连接层”** | `:2,4-9` 依赖 `useQueryClient`、`useS2BatchQuery`、`resumeS2Fiber`、`undoS2Batch`；`:215-236` 额外导出被 [ConversationStream.tsx:12,84](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/ConversationStream.tsx#L12) 消费的 `S2TurnAttachment`。纯展示卡片迁入 `@silan/ui/ai` 的 `BatchConfirmCard`；`apps/web/src/ui/ai/S2BatchConfirmCard.tsx` 保留 Connected Adapter、`describeBatchResumeOutcome` 及 `S2TurnAttachment` 导出 |
| **AI 原语** | [StreamingText.tsx:1-34](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/StreamingText.tsx) | 34 | `usePacedText`, `StreamingMarkdown` | **U1 保留为流式桥接 → U2-D 迁入 `@silan/ui/prose`** | `:2-3` 依赖 [StreamingMarkdown.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/stream/StreamingMarkdown.tsx) 与 [streamPacing.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/streamPacing.ts)。U1 先将纯 `streamPacing.ts`（86 LOC）迁入 `@silan/ui`，`apps/web/src/ui/ai/StreamingText.tsx` 暂留薄桥接；U2-D 随 `StreamingMarkdown` 与 `CodeBlock` 一并迁入 `@silan/ui/prose` |

> **波次数量诚实口径**：现有 `apps/web/src/ui/**` 共 **27** 个文件；**Wave U1 迁移 26 个文件至 `packages/ui`**，第 27 个文件 `StreamingText.tsx` 在 U1 保留为 `apps/web` 薄桥接，待 **Wave U2-D** 连同 `StreamingMarkdown`、`CodeBlock`、`CodeDiff` 一并完成 `@silan/ui/prose` 迁移，形成完整 27/27 闭环。

### 2.2 样式表精确分层归属与 5 项可升格功能组件

1. **样式表精确归属映射（共 9 份，1,988 LOC）**：
   - **迁入 `packages/ui/src/styles/`（单一视觉真源，供 `apps/web` 与 `apps/ui-docs` 共享）**：
     - `tokens.css`：自托管字栈声明（含 Outfit `font-weight: 100 900`）、全部 9 项 CSS 变量 Master Dials（`--radius-scale` 至 `--icon-stroke`）、亮/暗瓷面色板、语义阴影、字阶与圆角 `@theme inline`（来源：foundation.css:7-401（历史 `65443c2:apps/web/src/styles/foundation.css#L7-L401`））。
     - `base.css`：基础排版、`.theme-switching` 零闪切规则（foundation.css:423-428（历史 `65443c2:apps/web/src/styles/foundation.css#L423-L428`））、全局焦点环、`IBM Plex Mono` 400 字重锁定、`prefers-reduced-motion` + `data-reduced-motion` 覆盖与共享关键帧（来源：foundation.css:403-473,563-597（历史 `65443c2:apps/web/src/styles/foundation.css#L403-L473`） + [phase2-chrome.css:8-43](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/styles/phase2-chrome.css#L8-L43)）。
     - `materials.css`：完整迁入 materials.css:1-210（历史 `65443c2:apps/web/src/styles/materials.css`）（全部 11 个 `.mat-*`、`.duration-*`、`.anim-*`）。
     - `components.css`：抽离共享跨应用原语样式——`.silan-resize-sep`、`.silan-tucked-tray`、`.silan-cmdk`、`.silan-range`、`.silan-toast-item`（来源：phase2-chrome.css:76-151,176-196（历史 `65443c2:apps/web/src/styles/phase2-chrome.css#L76-L151`））以及纸边边注 `.silan-edge-margins / .silan-edge-margin-chip`（来源：prose-editor-craft.css:176-201（历史 `65443c2:apps/web/src/styles/prose-editor-craft.css#L176-L201`），在 `:201` 闭合花括号处截断，绝不切入 `:202-209` 的 Tiptap 规则）。
     - `prose.css`：流式正文 `.silan-prose`、2×15px 呼吸光标 `.silan-stream-caret`、Shiki `.silan-code-block` 与 CodeMirror 宿主 `.silan-cm-host`（来源：prose-editor.css:1-71,142-145（历史 `65443c2:apps/web/src/styles/prose-editor.css#L1-L71`） + phase2-chrome.css:45-75（历史 `65443c2:apps/web/src/styles/phase2-chrome.css#L45-L75`））。
     - `silan-motion.css`（283 LOC（历史 `65443c2:apps/web/src/styles/silan-motion.css`））、`silan-agent-motion.css`（77 LOC（历史 `65443c2:apps/web/src/styles/silan-agent-motion.css`））、`silan-ui-icons.css`（38 LOC（历史 `65443c2:apps/web/src/styles/silan-ui-icons.css`））。
   - **保留在 `apps/web/src/styles/`（应用专属样式）**：
     - `foundation.css`（**严格保持为 `apps/web` 唯一 Tailwind v4 入口**，所有 `@import` 严格位于 `@source` 之前）：
       ```css
       @import "tailwindcss";
       @import "shadow-plugin/unprefixed";
       @import "@silan/ui/styles/tokens.css";

       @source "../../../../packages/ui/src/**/*.{ts,tsx}";
       @source "../../node_modules/streamdown/dist/*.js";
       ```
       下方显式保留 foundation.css:475-562（历史 `65443c2:apps/web/src/styles/foundation.css#L475-L562`） 全部 `apps/web` 专属规则：输入框焦点豁免（`.composer-textarea:focus-visible` / `.palette-input:focus-visible` / `.sidebar-search-input:focus-visible`，`:475-479`）、自适应输入高度（`@supports (field-sizing: content) { .composer-textarea ... }`，`:481-486`）、`.cv-section`（`:489-492`）、`.composer-dock` / `.turn-actions-wrap` / `.material-fan` / `::view-transition-group(composer)`（`:495-561`）。
     - `phase2-chrome.css`（保留 `@import "streamdown/styles.css";` 与 `.settings-dialog-shell` / `.silan-selection-bar` / `.silan-auto-receipt` 等应用 chrome）、`prose-editor.css`（Tiptap 块作者与拖拽护栏）、`prose-editor-craft.css`（Tiptap 表格、浮栏与 `:202-209` `.ProseMirror [data-has-margin-note="true"]` 段落锚点高亮）、`today-calendar.css`（`Today` 日历专属）。
   - **双端样式导入唯一归属（由 Lead Phase 3 独占维护）**：
     - `apps/web/src/main.tsx:4-12`：导入 `@/styles/foundation.css` + `@silan/ui/styles/{base,materials,components,prose,silan-motion,silan-agent-motion,silan-ui-icons}.css` + `apps/web` 剩余 4 份应用样式；
     - `apps/ui-docs/src/styles/docs.css`（仅作为 `apps/ui-docs` 唯一 Tailwind v4 入口，含 `@import "tailwindcss";`、`@import "shadow-plugin/unprefixed";`、`@import "streamdown/styles.css";`、`@import "@silan/ui/styles/tokens.css";`、`@source "../../../../packages/ui/src/**/*.{ts,tsx}";`、`@source "../../node_modules/streamdown/dist/*.js";` 及文档站专属布局类），由 `apps/ui-docs/src/main.tsx` 统一导入 `./styles/docs.css` 与全部 7 份 `@silan/ui/styles/{base,materials,components,prose,silan-motion,silan-agent-motion,silan-ui-icons}.css`（单一所有权，杜绝重复导入）。
2. **5 项在 Wave U2 升格为 `@silan/ui` 原语的现有功能资产**：
   - **记忆引用芯片**：StreamingMarkdown.tsx:22-42（历史 `65443c2:apps/web/src/components/stream/StreamingMarkdown.tsx#L22-L42`） 的 `MemoryCitationChip` + [citationTokens.ts:1-15](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/citationTokens.ts) → 升格为 `@silan/ui/ai` 的 `MemoryCitation`（含 Base UI `Popover` 溯源卡片）。
   - **纸边边注**：NoteEdgeMargins.tsx:89-183（历史 `65443c2:apps/web/src/features/notes/NoteEdgeMargins.tsx#L89-L183`） → 抽离通用展示与弹层原语 `MarginNote`。
   - **双向跟进原语**：TodayFollowupsSection.tsx:52-174（历史 `65443c2:apps/web/src/features/today/TodayFollowupsSection.tsx#L52-L174`） → 抽离 `FollowUpPill`（推荐追问胶囊）与 `FollowUpList`（「我来跟进 / 对方跟进」双列轻清单原语）。
   - **只读代码与差异视图**：[ShikiCodeBlock.tsx:1-95](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/stream/ShikiCodeBlock.tsx) + [LazyCodeDiffSurface.tsx:1-122](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/LazyCodeDiffSurface.tsx) → 升格为 `@silan/ui/prose` 的 `CodeBlock`（可插拔高亮器）与懒加载 `CodeDiff`（`@codemirror/merge` 双栏 + 紧凑 unified diff）。
   - **贴合状态托盘**：[TuckedTray.tsx:51-71,158-248](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/TuckedTray.tsx#L51-L71) → 抽离纯视图与优先级裁决原语 `TuckedTray`。

### 2.3 Lead 独占：源码级测试与门禁迁移矩阵（零弱化、零静默失守）

> 仓内多份测试直接读取 `apps/web/src/**` 源码做正/负向正则断言。简单的 re-export 包装文件会导致**正向断言失败**，更危险的是会让**负向断言（如禁 `innerHTML`、禁 `<feGaussianBlur>`、禁静态 `@codemirror/`）对迁出代码静默失效**。因此，Wave U1/U2 的 Lead Phase 3 必须严格按下表同步迁移全部受影响测试，让每一条断言精准锚定真实实现文件：

| 既有测试文件与精确行号 | 既有源码/行为断言 | Wave U1 / U2 精确迁移方案（Lead Phase 3 独占） |
| :--- | :--- | :--- |
| [apps/web/tests/ui-invariants.test.ts:56-201](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/ui-invariants.test.ts#L56-L201) | 零 Mock/本地优先卫生扫描（`:56-85`）、`foundation.css` Outfit `100 900` + 9 项变量旋钮 + `.theme-switching`（`:105-120`）、`materials.css` 11 个 `.mat-*`、`silan-ui-icons.css`、以及白名单 `allowRgba/allowStrokeWidth/allowFixedEdge`（`:147-149`）与全量禁用规则 | 升级为**双根扫描**（`packages/ui/src` + `apps/web/src`，含 `:56-85` 零 `Fixtures`/禁词/`vh` 生产卫生扫描）：Outfit `100 900` 与 9 项 CSS 变量旋钮指向 `packages/ui/src/styles/tokens.css`，**`.theme-switching` 明确指向 `packages/ui/src/styles/base.css`**，`rgba(...)/#dcdce4` 禁令同时扫 `tokens.css` + `base.css` + `foundation.css`；`.mat-*` 指向 `packages/ui/src/styles/materials.css`；`silan-ui-icons.css` 指向 `packages/ui/src/styles/silan-ui-icons.css`；3 项白名单重锚至 `packages/ui/src/brand/{SilanLogo,AgentTotem,SilanUiIcon}.tsx` 与 `packages/ui/src/primitives/{OverlayModal,OverlaySheet}.tsx`，`apps/web/src` 内对应白名单清零 |
| [apps/web/tests/wave-f3-r2-contract-fixes.test.ts:123-124](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f3-r2-contract-fixes.test.ts#L123-L124) | 断言 `phase2-chrome.css` 含 `.silan-toast-item { ... pointer-events: none; }` | 迁指 `packages/ui/src/styles/components.css`，确保被动 Toast 绝不阻断点击的契约在抽提后持续守护 |
| [apps/web/tests/v055-craft-controls.test.ts:66-77,130-131](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/v055-craft-controls.test.ts#L66-L77) | 扫描零原生 `<select>`（`:66-77`）与 `EmptyStateIllustration.tsx` 零 `strokeWidth={`（`:130-131`） | 原生 `<select>` 禁令扩展为双根扫描（`apps/web/src` + `packages/ui/src`）；`EmptyStateIllustration.tsx` 的 `strokeWidth={` 断言迁指 `packages/ui/src/brand/EmptyStateIllustration.tsx` |
| [apps/web/tests/wave-f3-settings-devices.test.ts:81-82,270](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f3-settings-devices.test.ts#L81-L82) | 断言 `ui/QrCodeSvg.tsx` 禁 `dangerouslySetInnerHTML \| .innerHTML \| renderSVG` 且 `<= 85 LOC` | 将 `renderSVG` / `innerHTML` 禁令与 `<= 85 LOC` 上限同步锚定真实实现 `packages/ui/src/primitives/QrCodeSvg.tsx`（薄包装文件 `apps/web/src/ui/QrCodeSvg.tsx` 保持 `<= 10 LOC`） |
| [apps/web/tests/perf-and-bugs.test.ts:436-455,1153-1159,1314-1319](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/perf-and-bugs.test.ts#L436-L455) | 检查 `StreamingMarkdown`/`LazyCodeDiffSurface` 零 `行代码`（`:436-439`）、`foundation.css` 无 `.cv-mem-group`、`SilanLogo` 无 `<feGaussianBlur>`、`silan-agent-motion.css` 无 idle 闪烁、`materials.css` 含 `smooth`/`contain`、`OverlayModal/Sheet` 字面导入 `@base-ui/react/{dialog,drawer}`、`CommandPalette` 导入 `cmdk` 与 `shouldFilter={false}` / `value={item.id}` / `value={activeValue}`（`:1314-1319`） | 样式与基础原语断言迁指 `packages/ui/src/{styles,brand,primitives}/*` 真源；U2-D 迁出后将零 `行代码` 断言同时覆盖 `packages/ui/src/prose/{StreamingMarkdown,CodeDiff}.tsx` 与 `apps/web` 薄适配层；U2-A 抽离 `CommandDialog` 后，将 `cmdk` / `shouldFilter={false}` / 受控 `activeValue` / 不可变 `item.id` 断言清晰拆分覆盖 `packages/ui/src/primitives/CommandDialog.tsx` 与 `apps/web/src/components/CommandPalette.tsx`（后者继续守护 `serverResult.matchedQuery === q` 与 `serverMatchedIds.has(r.id)`） |
| [apps/web/tests/wave-f3-execution-playbooks.test.ts:232-246](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f3-execution-playbooks.test.ts#L232-L246) | 断言 `components/TuckedTray.tsx` 含 `break-words whitespace-normal`、`查看全文` 及 `<= 310 LOC` | U2-C 抽离纯 `TuckedTray` 后，同步断言真实实现 `packages/ui/src/ai/TuckedTray.tsx` 满足 `break-words whitespace-normal`、`查看全文` 与 `<= 260 LOC`，并保留 `apps/web/src/components/TuckedTray.tsx` 适配层 `<= 120 LOC` |
| [apps/web/tests/wave-e4-stage2-s2-cli.test.ts:189-196,301-303,321-345](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-e4-stage2-s2-cli.test.ts#L189-L196) | 检查 `S2ExecutionTimeline` / `S2BatchConfirmCard` / `ExecutorFailoverNotice` 的 Collapsible、rAF 清理、`useSilanReducedMotion`、批卡重置、`extractS2WakeRejected`，以及 `:321-345` 严格 raw/trimmed LOC 上限、零 `innerHTML`、零静态 `@codemirror/`、零 `Robot`/`Sparkle` 禁标 | 明确拆分并双端守护：**展示层不变式 + 原始/去尾 LOC 上限（`ExecutionTimeline <= 240`、`BatchConfirmCard <= 240`、`ChannelFailoverNotice <= 110`）+ 零 `innerHTML` / 静态 `@codemirror/` / `Robot\|Sparkle` 禁令**锚定 `packages/ui/src/ai/{ExecutionTimeline,BatchConfirmCard,ChannelFailoverNotice}.tsx`；**业务连接层不变式**（`extractS2WakeRejected`、Query 失效、`S2TurnAttachment` 及适配层 LOC 上限）继续断言 `apps/web/src/ui/ai/{S2ExecutionTimeline,S2BatchConfirmCard,ExecutorFailoverNotice}.tsx` |
| [apps/web/tests/wave-f1-streaming-motion.test.ts:402-445,661-662,677-717](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f1-streaming-motion.test.ts#L402-L445) | 校验实现级 LOC 棘轮（`:402-432`）、`@source ... streamdown`、`@import "streamdown/styles.css"`、`GlideMenu` 无 `glide-indicator`、`LoadingState` 无默认 `role="status"`（`:661-662`）、以及 `ToolChips` 脱敏与中文标签契约（`:677-717`） | 全部迁出实现的 LOC 上限逐条迁指 `packages/ui/src` 真源（`lib/motionPresets.ts <= 80`、`primitives/SilanMotionProvider.tsx <= 60`、`lib/streamPacing.ts <= 100`、`ai/ThinkingState.tsx <= 95`、`ai/ToolChips.tsx <= 145`、`ai/LoadingState.tsx <= 65`；U2-D 新增 `prose/StreamingText.tsx <= 150`、`prose/CodeBlock.tsx <= 110`、`prose/StreamingMarkdown.tsx <= 150`；样式侧 `apps/web/src/styles/foundation.css <= 160`、`prose-editor.css <= 120` 与 `packages/ui/src/styles/{tokens.css <= 420, base.css <= 160, prose.css <= 120}`）；`GlideMenu` 断言与 `LoadingState` 无默认 `role="status"` 断言（`:661-662`）迁指 `packages/ui/src/{primitives/GlideMenu,ai/LoadingState}.tsx`；`ToolChips` 单测继续守护 `apps/web/src/ui/ai/ToolChips.tsx` 并在 `packages/ui/tests/ai-primitives.test.ts` 新增纯组件 `SecretRedactor` 契约单测 |
| [apps/web/tests/phase2b-editor-stream.test.ts:579-618](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/phase2b-editor-stream.test.ts#L579-L618) & [redteam-r1-regressions.test.ts:336-348](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/redteam-r1-regressions.test.ts#L336-L348) | 校验 `apps/web/src` 零 `innerHTML` / `dangerouslySetInnerHTML`、严格懒加载 `@codemirror/`、及 `LazyCodeDiffSurface.tsx <= 180 LOC`（`:613`）等流/Diff 文件 LOC 上限 | 同步在 `packages/ui/tests/` 与 `phase2b-editor-stream.test.ts` 中对 `packages/ui/src/**` 执行同等零 `innerHTML` / `dangerouslySetInnerHTML` 全量扫描；仅 `packages/ui/src/prose/CodeDiff.tsx` 与 `apps/web/src/features/space/LazyCodeDiffSurface.tsx` 允许懒引用 `@codemirror/*`；U2-D 迁出后显式将 `<= 180 LOC` 上限同步锚定真实实现 `packages/ui/src/prose/CodeDiff.tsx`（`apps/web` 薄适配层 `LazyCodeDiffSurface.tsx` 保持 `<= 80 LOC`） |
| [apps/web/tests/wave-f1-bugs-editor.test.ts:335-337,638-640](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/wave-f1-bugs-editor.test.ts#L335-L337) | 校验 `TuckedTray` 本地暂缓 `snoozeLocal` 与 `finally { setBusy(false) }` 清理（`:335-337`），以及已授权态诚实文案（禁止 `已获授权并进入执行流程，正在等待回执`、必须含 `等待系统派发执行`，`:638-640`） | U2-C 抽离后按职责明确拆分锚定：**业务连接层**（`apps/web/src/components/TuckedTray.tsx`）继续持有并断言 `snoozeLocal` 与 `finally { setBusy(false) }`；**纯展示原语**（`packages/ui/src/ai/TuckedTray.tsx`）承接已授权态诚实派发文案并迁移 `:638-640` 断言至 `packages/ui/src/ai/TuckedTray.tsx`（适配层亦同步保留负向禁词检查） |
| [apps/web/tests/v055-notes-craft.test.ts:225-227](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/v055-notes-craft.test.ts#L225-L227) | 校验 `prose-editor-craft.css` 的 `.tableWrapper` 390px 横滚且禁 `@import "tailwindcss`、`rgba(`、`backdrop-blur`、`cubic-bezier(` | `.tableWrapper` 横滚继续留在 `apps/web/src/styles/prose-editor-craft.css`；`:227` 的四项 CSS 禁令同步扩展覆盖已迁出边注样式所在的 `packages/ui/src/styles/components.css`（确保抽提样式不退化） |
| Direct UI & Lib import tests：`v055-craft-controls.test.ts`、`v055-s2-stream.test.ts`、`wave-e4-stage2-s2-cli.test.ts`、`wave-e4-stage2-shared-spaces.test.ts:59`、`wave-f1-streaming-motion.test.ts`、`wave-f3-settings-devices.test.ts` | 相对路径导入 `../src/ui/*.tsx`、`../src/ui/ai/*.tsx` 及 `../src/lib/{cn,motionPresets,copyText,streamPacing,citationTokens}.ts` | Lead Phase 3 在 `apps/web/src/ui/**` 与 `apps/web/src/lib/{cn,motionPresets,copyText,streamPacing,citationTokens}.ts` 均保留薄兼容桥接导出，配合共享 `apps/web/tests/register-tsx-hook.ts`（见 §4.3）使全部 21 份既有测试无需改写导入即全绿运行 |

---

## 3. 能力差距与收敛矩阵（现有资产 vs Lobe UI 标杆 vs Silan 独有原语）

| 分类 | 组件名（`@silan/ui`） | Lobe UI 对标 | Silan 现有资产 | 归属子包 | 波次 | 定位与核心差异化 |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| **基础 General** | `Button` | `Button` | [Button.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Button.tsx) | `@silan/ui` | U1 / U2-B | 6px 建筑圆角、`cva` 5 变体；U2-B 增补 `loading` 状态、图标槽与 390px 触控尺寸校验 |
| **基础 General** | `ActionIcon` / `ActionIconGroup` | `ActionIcon` / `ActionIconGroup` | [IconButton.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/IconButton.tsx) + [Tooltip.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Tooltip.tsx) | `@silan/ui` | U1 / U2-B | U1 抽提 `IconButton`；U2-B 推出 `ActionIcon`（内建 `tooltip`、`loading`、`active`、`variant`）与紧凑工具栏组 `ActionIconGroup` |
| **基础 General** | `CopyButton` | `CopyButton` | 散落于 ShikiCodeBlock.tsx:40-74（历史 `65443c2:apps/web/src/components/stream/ShikiCodeBlock.tsx#L40-L74`） / [TurnChrome.tsx:54-64](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/stream/TurnChrome.tsx#L54-L64) | `@silan/ui` | U2-B | 复用 LAN 安全 [copyText.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/copyText.ts)，定宽无抖动「复制 → 已复制」反馈 |
| **基础 General** | `Badge` / `Kbd` | `Badge` / `Tag` | [Badge.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Badge.tsx) | `@silan/ui` | U1 / U2-B | 4px 小徽标与 `IBM Plex Mono 400` 键帽 `Kbd`（`shadow-keycap`） |
| **基础 General** | `Input` / `TextArea` | `Input` / `Input.TextArea` | [Input.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Input.tsx) | `@silan/ui` | U1 / U2-B | U2-B 补齐 `clearable`、`prefix/suffix` 槽位与自适应高度 `TextArea` |
| **基础 General** | `SelectField` / `Switch` / `SegmentedControl` | `Select` / `Switch` / `SegmentedSelect` | [SelectField.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SelectField.tsx) / [Switch.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Switch.tsx) / [SegmentedControl.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SegmentedControl.tsx) | `@silan/ui` | U1 | `@base-ui/react` + `motion` `layoutId` 瓷面胶囊滑块，直提零重写 |
| **基础 General** | `GlideMenu` | `GlideHighlight` | [GlideMenu.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/GlideMenu.tsx) | `@silan/ui` | U1 | 纯 GPU `translateY` 滑动高亮层，零布局抖动 |
| **基础 General** | `SilanMotionProvider` | `MotionProvider` | [SilanMotionProvider.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanMotionProvider.tsx) | `@silan/ui/motion` | U1 | 解耦 `useUiStore`，统一 `perfMode: "balanced" \| "smooth"` + OS `prefers-reduced-motion` |
| **布局 Layout** | `Block` / `Surface` | `Block` / `Surface` | `.mat-card*` / `.mat-sheet`（仅 CSS 类） | `@silan/ui` | U2-A | 封装 `porcelain / subtle / inset / dashed / glass` 5 档无嵌套材质容器 |
| **布局 Layout** | `ScrollShadow` | `ScrollShadow` / `MaskShadow` | 缺失（仅有单向 `.mask-fade-r`） | `@silan/ui` | U2-A | 基于滚动边缘侦测 + CSS `mask-image` 的上下/左右溢出柔隐提示（`<= 95 LOC`） |
| **布局 Layout** | `DraggablePanel` | `DraggablePanel` | `SpaceWorkspace` 直接调 `react-resizable-panels` | `@silan/ui` | U2-A | 封装 `react-resizable-panels` + `.silan-resize-sep` + 可折叠边缘与键盘调节 |
| **布局 Layout** | `OverlayModal` / `OverlaySheet` / `Tooltip` | `Modal` / `Drawer` / `Tooltip` | [OverlayModal.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/OverlayModal.tsx) / [OverlaySheet.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/OverlaySheet.tsx) / [Tooltip.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/Tooltip.tsx) | `@silan/ui` | U1 | `@base-ui/react` 唯一浮层宿主，嵌套 Esc 与 390px 触控安全 |
| **布局 Layout** | `Divider` / `Section` / `Tabs` / `Accordion` | `Divider` / `Section` / `Tabs` / `Accordion` | 散落手写样式 | `@silan/ui` | U2-A | `Tabs` / `Accordion` 基于 `@base-ui/react/{tabs,accordion}`，零手搓无障碍状态机 |
| **布局 Layout** | `CommandDialog`（纯框架） | `Cmd+K` 全局检索 | [CommandPalette.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/CommandPalette.tsx) | `@silan/ui` | U2-A | 抽离纯 `CommandDialog`（`OverlayModal` + `cmdk` + `EmptyStateIllustration`），同时服务 `apps/web` 与 `apps/ui-docs` |
| **数据展示 Data Display** | `Descriptions` | `Descriptions` | 缺失（多处手写键值网格） | `@silan/ui` | U2-B | 扁平 CSS Grid 键值审计台（零嵌套卡片） |
| **数据展示 Data Display** | `AnimatedNumber` | `AnimatedNumber` | 缺失 | `@silan/ui` | U2-B | 基于 `motion` `useSpring` + `tabular-nums` 平滑数字跳变，尊重 `reducedMotion` |
| **数据展示 Data Display** | `ElapsedTime` | `ElapsedTime` | 散落于 [S2LiveStepList.tsx:55-66](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2LiveStepList.tsx#L55-L66) | `@silan/ui` | U2-B | 独立 `IBM Plex Mono 400` + `tabular-nums` 实时耗时计（仅运行态 tick，低动效降频至 1Hz）；U2 Phase 3 接线至 `ThinkingState` 与 `ExecutionStepList` |
| **数据展示 Data Display** | `Empty` | `Empty` | [EmptyStateIllustration.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/EmptyStateIllustration.tsx) | `@silan/ui` | U1 / U2-B | 组合 5 枚品牌微插画 + 标题 + 轻说明 + 可选主行动按钮 |
| **数据展示 Data Display** | `QrCodeSvg` | `QRCode` | [QrCodeSvg.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/QrCodeSvg.tsx) | `@silan/ui` | U1 | 基于 `uqr` 离线矢量二维码，零外部请求 |
| **AI 与代理系统** | `StreamingMarkdown` / `StreamingText` | `Markdown` | [StreamingMarkdown.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/stream/StreamingMarkdown.tsx) + [StreamingText.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/StreamingText.tsx) | `@silan/ui/prose` | U2-D | `streamdown` + `@streamdown/cjk` + VSync `usePacedText` + 2×15px 钴蓝呼吸光标 + 外链图片安全防护 |
| **AI 与代理系统** | `CodeBlock` / `CodeDiff` | `Highlighter` / `CodeDiff` | [ShikiCodeBlock.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/stream/ShikiCodeBlock.tsx) + [LazyCodeDiffSurface.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/space/LazyCodeDiffSurface.tsx) | `@silan/ui/prose` | U2-D | Shiki JS 正则引擎零 WASM 高亮 + 懒加载 `@codemirror/merge` 双栏 Diff + 紧凑 unified diff |
| **AI 与代理系统** | `ThinkingState` / `LoadingState` | `Thinking` / `LoadingDots` | [ThinkingState.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ThinkingState.tsx) / [LoadingState.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/LoadingState.tsx) | `@silan/ui/ai` | U1 / U2 | **Silan 特色**：1px 细竖线去卡片化思考边栏（正文开始即自动收折），U2 挂载 `ElapsedTime` |
| **AI 与代理系统** | `ToolChips` | 无直接等价物 | [ToolChips.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ToolChips.tsx) | `@silan/ui/ai` | U1 | 自动折叠 `>3` 条同类只读工具为分组胶囊，支持预脱敏输入或完整 `SecretRedactor` |
| **AI 与代理系统** | `ExecutionTimeline` / `ExecutionStepList` | `Steps`（仅静态） | [S2ExecutionTimeline.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2ExecutionTimeline.tsx) / [S2LiveStepList.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2LiveStepList.tsx) | `@silan/ui/ai` | U1 | **Silan 独有王牌**：默认 1 行收折 + rAF 流式合批 + 运行中暂停/插话（Steering）+ 沙箱输出折叠 |
| **AI 与代理系统** | `ApprovalCard` / `BatchConfirmCard` | **Lobe UI 缺席** | [ApprovalCard.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ApprovalCard.tsx) / [S2BatchConfirmCard.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/S2BatchConfirmCard.tsx) | `@silan/ui/ai` | U1 | **Silan 独有王牌**：不可逆动作主权边界（「暂缓 / 取消 / 确认执行」、已授权进行态区分、多文件批量共改确认与一键撤回） |
| **AI 与代理系统** | `MemoryCitation` | `Citation` | StreamingMarkdown.tsx:22-42（历史 `65443c2:apps/web/src/components/stream/StreamingMarkdown.tsx#L22-L42`） | `@silan/ui/ai` | U2-C | **Silan 独有王牌**：句内记忆引用芯片 + Base UI 溯源浮卡（作用域、原文证据、跳转/暂停/彻底遗忘入口） |
| **AI 与代理系统** | `MarginNote` | **Lobe UI 缺席** | [NoteEdgeMargins.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/notes/NoteEdgeMargins.tsx) | `@silan/ui/ai` | U2-C | **Silan 独有王牌**：文档纸边微标 + 锚定段落高亮 + 采纳为新段落 / 暂不需要（忽略 2 次自动归档） |
| **AI 与代理系统** | `FollowUpPill` / `FollowUpList` | `FollowUp`（仅追问胶囊） | [TodayFollowupsSection.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/features/today/TodayFollowupsSection.tsx) | `@silan/ui/ai` | U2-C | **Silan 独有扩展**：既覆盖对话尾部建议追问胶囊，又提供 Silan 标志性「我来跟进 / 对方跟进」中性双向承诺轻清单 |
| **AI 与代理系统** | `TuckedTray` / `ChannelFailoverNotice` | **Lobe UI 缺席** | [TuckedTray.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/TuckedTray.tsx) / [ExecutorFailoverNotice.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/ai/ExecutorFailoverNotice.tsx) | `@silan/ui/ai` | U1 / U2-C | **Silan 独有王牌**：输入框上方五级优先级单槽贴合托盘（P0 待确认 > P1 协作者隔离 > P1.5 活跃计划 > P2 运行中线程 > P3 选区引用，见 [TuckedTray.tsx:47-71](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/components/TuckedTray.tsx#L47-L71)）+ 通道无损切换平静回执 |
| **品牌与图腾** | `SilanLogo` | `Brand` / `Logo` | [SilanLogo.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanLogo.tsx) | `@silan/ui/brand` | U1 | 严格 Canon C-B 几何 + `idle / wind / thinking / working / done` 五态自然液态玻璃动效 |
| **品牌与图腾** | `AgentTotem` | `AgentAvatar` | [AgentTotem.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/AgentTotem.tsx) | `@silan/ui/brand` | U1 | **Silan 独有王牌**：`8 造型 × 8 釉色 × 6 眼态 × 3 视线 = 1,152` 哑光瓷石图腾与可交互 Studio 装配器 |
| **品牌与图腾** | `SilanUiIcon` / `icons` | `Icon` | [SilanUiIcon.tsx](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/SilanUiIcon.tsx) / [icons.ts](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/ui/icons.ts) | `@silan/ui/icons` | U1 | 18 枚核心领域图标 + 104 枚精选 Phosphor CSR 图标，统一 1.5px 描边与钴蓝 Duotone 激活态 |

### 3.2 全站 100% 组件三层全量覆盖目录（117 `.tsx` + `icons.ts` = 118 文件，一个不落）

逐文件实盘 `apps/web/src/{ui,components,features}/**/*.tsx`（共 **117 个 `.tsx` 组件 + 1 个 `icons.ts` = 118 份 UI 资产，23,360 LOC**），按三层结构 100% 挂入 `apps/ui-docs`，确保 Silan 的每一个真实页面组件都能独立看到、点到、调到：

- **Tier 1 · 基础、布局、数据展示与品牌原语（`@silan/ui` Core / Brand / Icons）**：现有 18 份 `apps/web/src/ui/*.{ts,tsx}`（含 `Button`、`IconButton`、`Badge`、`Input`、`Switch`、`SegmentedControl`、`SelectField`、`Tooltip`、`GlideMenu`、`OverlayModal`、`OverlaySheet`、`SilanMotionProvider`、`SilanLogo`、`AgentTotem`、`SilanUiIcon`、`icons.ts`、`EmptyStateIllustration`、`QrCodeSvg`）+ Wave U2 补齐的 14 项通用/布局/数据原语（`ActionIcon`/`ActionIconGroup`、`CopyButton`、`Kbd`、`TextArea`、`Block`、`ScrollShadow`、`DraggablePanel`、`Divider`、`Section`、`Tabs`、`Accordion`、`CommandDialog`、`Descriptions`、`AnimatedNumber`、`ElapsedTime`、`Empty`）。
- **Tier 2 · AI 与个人 Agent OS 原语（`@silan/ui/ai` & `@silan/ui/prose`）**：现有 9 份 `apps/web/src/ui/ai/*.tsx`（`ApprovalCard`、`ThinkingState`、`LoadingState`、`ToolChips`、`S2ExecutionTimeline`、`S2LiveStepList`、`S2BatchConfirmCard`、`ExecutorFailoverNotice`、`StreamingText`）+ Wave U2 升格的 `MemoryCitation`、`MarginNote`、`FollowUpPill`、`FollowUpList`、`TuckedTray`、`StreamingMarkdown`、`CodeBlock`、`CodeDiff`。
- **Tier 3 · 全站真实产品复合模块（App Composites & Surfaces — 全部 91 份 `apps/web/src/{components,features}/**/*.tsx`，受控 Fixture 驱动）**：

| Tier 3 产品模块分组 | 文件数 | 100% 覆盖文件清单（`apps/web/src/` 下全部 `.tsx`） | 文档站挂载策略（零复制、Fixture 严格隔离） |
| :--- | :---: | :--- | :--- |
| **1. 主壳、导航与全局浮层** | 9 | `components/{Sidebar,AppTopbar,WorkspaceStage,HeroStage,CommandPalette,AllSpacesModal,AppOverlays,AuthGateScreen,AutoRuleReceiptToast}.tsx` | 通过 `apps/ui-docs/src/fixtures/` 注入纯前端状态与回调（绝不向 `apps/web/src` 写入任何 Fixture），支持 1280/390 双视口试玩 |
| **2. 对话输入底座与凭据保护** | 8 | `components/{PromptBar,ComposerChin,PromptMenus,AttachedChipRow,ThinkingEffortPopover,TuckedTray,PasteSecretCard,ConversationStream}.tsx` | 独立预览输入底座、附件胶囊、思考强度浮层、凭据粘贴拦截卡与贴合托盘五级优先级切换 |
| **3. 流式回复表面** | 7 | `components/stream/{StreamingTurnRow,AgentTurnBody,StreamingMarkdown,ShikiCodeBlock,TurnChrome,SelectionActions,EmptyReplyNotice}.tsx` | 含真实流式打字机回放开关、引用芯片点击、选区操作条与空回复提示 |
| **4. 空间工作台（Workbench 面板）** | 11 | `components/workbench/{ContextSurface,DocumentSurface,FilePreviewStage,NoteArtifactStage,ExecutionSurface,S2WorkbenchSection,PlanStepsPanel,VerificationRecipesPanel,ManagedBrowserPanel,CleanRoomPanel,CollaborationPanel}.tsx` | 以受控空间/计划/验证/协作 Fixture 挂载每个工作台子页，支持独立微调卡片密度与分割线 |
| **5. 动态笔记编辑器与边注** | 6 | `features/notes/{DynamicNoteEditor,NoteBubbleMenu,NoteSlashMenu,NoteBlockMenu,NoteEdgeMargins,NoteMarginAndConflict}.tsx` | 完整演示多行标题、选中浮栏、`/` 斜杠菜单、块菜单、纸边边注采纳/2 次忽略归档与冲突卡 |
| **6. Today 与待确认焦点** | 7 | `features/today/{TodayWorkspace,TodayAttentionSection,TodayFollowupsSection,TodayCalendarPanel,TodayDailyNoteCard,TodayLayoutDrawer}.tsx` + `features/now/NowWorkspace.tsx` | 演示今日待确认焦点、日程面板、日迹卡、双向跟进（「我来跟进 / 对方跟进」）与布局抽屉 |
| **7. 空间主视图与共享空间** | 14 | `features/space/{SpaceWorkspace,SpaceHomeView,SpaceNoteView,FolderWorkbench,LazyCodeDiffSurface,SpaceWorktreeFallbackControl}.tsx` + `features/shared/{SharedSpaceConflictCard,SharedSpaceCreateJoinModal,SharedSpaceForgetModal,SharedSpaceHeaderChrome,SharedSpaceMembersDrawer,SharedSpaceModeBModal,SharedSpaceWorkspaceChrome,SidebarSpacesList}.tsx` | 演示空间首页、双栏可拖拽工作台、懒加载代码差异、共享空间成员抽屉/冲突解决/彻底遗忘边界 |
| **8. 知识记忆、协作者与流程** | 10 | `features/knowledge/{KnowledgeWorkspace,MemoryGovernancePane,MemoryRowItem}.tsx` + `features/bots/BotStudioWorkspace.tsx` + `features/playbooks/{PlaybooksWorkspace,PlaybookV2Runner,PlaybookV2ReflectCard,PlaybookV2CrystallizeModal,PlaybookV2TrendSparkline,PlaybookV1DeepReadCard}.tsx` | 演示白盒记忆治理行、1,152 协作者图腾工坊、流程执行器与趋势折线卡 |
| **9. 设置、隐私、模型与连接** | 19 | `features/settings/{SettingsModal,AppearanceFluencySection,ModelRoutingSection,ModelOnboardingPanel,S2HarnessPolicyPanel,ConnectionsDevicesSection,ConnectionAddModal,PrivacyConsoleSection,PrivacyModals,PrivacyVaultAndBudgetBlock,TrustCellsPanel,TrustCellEnvelopeControl,EmergencyScrubModal,McpMemorySection,McpMemoryProposalsPanel,McpMemoryClientModal,McpMemoryAuditVirtualList,BackupDownloadSection,ShortcutsSection}.tsx` | 覆盖设置弹窗全部 6 个页签及信任单元封套、模型路由、设备配对、MCP 记忆审计与紧急清理边界 |

> **Tier 3 零漂移接入原则**：Wave U3 在 `apps/ui-docs` 通过隔离的 Fixture 适配层与受控 Provider（`QueryClientProvider` 内存缓存 + 拦截写操作 toast 回显，**零真实后端请求**）直接挂载或对齐渲染 `apps/web` 复合模块；同时保持 `packages/ui` 本身 100% 零 `apps/web` 依赖与 `BOUNDARY-3` 纯净（`apps/ui-docs` 对 Tier 3 的展示通过独立 `apps/ui-docs/src/composites/` 沙箱层与 `BOUNDARY-3` 显式白名单或 U3 渐进抽提接口衔接，绝不污染 `packages/ui` 开源纯净度）。

### 3.3 战略升级：可视化 UI 质感打磨与外部开源组件试验场（Visual Craft & External Component Lab）

`apps/ui-docs` 不只是静态 API 手册，更是 Lev 持续打磨 Silan 视觉手感、低风险试装外部优秀开源组件的**实时质感实验室**，内建三大核心利器：

1. **A/B 质感对比台（Craft Compare Lab）**：
   - 每个组件页顶部一键切换 **`单独预览` / `A/B 质感对比` / `全状态矩阵`** 三种视图；
   - 在 **A/B 质感对比** 下，同屏并排呈现 **「A · 当前 Silan 生产版」** 与 **「B · 候选精修版 / 外部开源组件试装版」**（例如：`AgentTotem` vs MIT `open-bot-avatar` 活态头像、`ThinkingState` vs `affectUI` 柔和光晕计时条、`Block` vs Lobe UI 悬浮阴影容器、`ApprovalCard` vs 紧凑内联确认条、`Button` 6px 建筑圆角 vs 8px 柔润候选版）；
   - 支持同屏同步切换明/暗极性与 `1280px / 390px` 视口宽度，点击「标记 B 版晋升」生成结构化变更清单；所有外部候选组件统一隔离在 `apps/ui-docs/src/experiments/` 试验区（只读安装、独立审计许可 MIT/Apache-2.0），确认满意后再沉入 `packages/ui`（`@silan/ui`）一次性生效全站！
2. **可视化 Token 调音台（Live Token & Craft Tuner + CSS Diff 导出）**：
   - 顶栏常驻调音入口，随时呼出不遮挡舞台的浮层调音抽屉，支持实时滑动调节 **7 组核心质感旋钮**：① 圆角比例 `--radius-scale`（`0.5×–1.5×`）、② 边框对比度 `--line`（轻柔 / 标准 / 锐利）、③ 表面灰阶层次（纯净 / 标准 / 层次）、④ 勿忘我钴蓝明度 `--accent`（深钴 / 标准 `#2F5FA8` / 清亮）、⑤ 字重与行高（轻盈 / 标准 / 沉稳）、⑥ 阴影层质感（扁平 / 瓷面 / 微浮雕）、⑦ 界面密度（紧凑 / 标准 / 舒展），叠加液态玻璃模糊与减弱动效开关；
   - 全部调节即时作用于当前页及全站组件预览，并实时计算 **CSS Token Diff**（仅列出与默认值存在差异的变量行），支持一键复制 Diff 直接落入 `packages/ui/src/styles/tokens.css` 生效全站。
3. **全状态矩阵一览墙（State Matrix Wall）**：
   - 每个组件页一键平铺 **8 联态全状态矩阵**：`Default（默认）` / `Hover（悬停）` / `Focus（键盘焦点环）` / `Disabled（禁用）` / `Loading（处理中）` / `Error（异常/阻断）` / `长中文高密度截断` / `390px 窄屏实测`，无需反复手动拨动开关即可一眼发现对齐、换行、对比度与焦环瑕疵。

---

## 4. Monorepo 架构决策、依赖解析契约与边界登记方案

### 4.1 架构选型对比

| 方案 | 目录结构 | 优点 | 缺点与风险 | 结论 |
| :--- | :--- | :--- | :--- | :---: |
| **方案 A（推荐）**：独立 `packages/ui` + 轻量 `apps/ui-docs` | `packages/ui` (`@silan/ui`) + `apps/ui-docs` (Vite 8) + `apps/web` 直接消费 | 单一真源；零后端依赖，未来可直接独立开源发布；`apps/ui-docs` 毫秒级热更新、0 重型文档工具链依赖；与现有 Vite 8 + Tailwind v4 + React 19 100% 同构 | 需在 Wave U1 Pre-Lock 落地完整依赖/TSX Loader/`LAYER_RANK` 契约 | **采纳** |
| **方案 B**：保留在 `apps/web/src/ui` + Storybook 8 | 不拆包，仅在 `apps/web` 内加 Storybook | 无需跨包链接 | 无法给未来 `apps/desktop` / 插件 / 开源社区直接消费；Storybook 依赖沉重且官网叙事弱 | 否决 |
| **方案 C**：独立 `packages/ui` + Dumi / Fumadocs | 对标 Lobe UI 历史 Dumi 栈 | 现成文档主题 | Dumi 绑定 Umi/Webpack 且对 Tailwind v4 + React 19 兼容摩擦大；Fumadocs 强依赖 Next.js 偏离 Silan Vite 8 轻量栈 | 否决 |

### 4.2 目标包结构与子路径导出设计

```text
silan/
├─ packages/
│  └─ ui/                          # @silan/ui [Ring-2 Standalone UI Kit, Rank 8]
│     ├─ package.json              # 显式 dependencies / peerDependencies / devDependencies + "exports"
│     ├─ package-lock.json         # 独立锁文件（供 packages/ui 独立 typecheck 与测试）
│     ├─ tsconfig.json             # moduleResolution:"bundler", allowImportingTsExtensions:true, jsx:"react-jsx", noEmit:true
│     ├─ src/
│     │  ├─ index.ts               # 基础、布局、数据展示原语导出
│     │  ├─ ai.ts                  # AI & Agent OS 专属纯视图原语导出
│     │  ├─ brand.ts               # SilanLogo, AgentTotem, EmptyStateIllustration, Totem 元数据
│     │  ├─ icons.ts               # SilanUiIcon (18) + Curated Phosphor CSR 图标导出
│     │  ├─ prose.ts               # 按需重型子包（U2-D）：StreamingMarkdown, StreamingText, CodeBlock, CodeDiff
│     │  ├─ motion.ts              # SilanMotionProvider, useSilanReducedMotion, motionPresets
│     │  ├─ lib/                   # types.ts, cn.ts, motionPresets.ts, copyText.ts, streamPacing.ts, citationTokens.ts, diffLines.ts
│     │  ├─ primitives/            # Button, IconButton, ActionIcon, Badge, Input, Switch, SegmentedControl, SelectField, ...
│     │  ├─ ai/                    # ApprovalCard, BatchConfirmCard, ExecutionTimeline, ExecutionStepList, ThinkingState, ...
│     │  ├─ brand/                 # SilanLogo, AgentTotem, SilanUiIcon, EmptyStateIllustration
│     │  ├─ prose/                 # StreamingMarkdown, StreamingText, CodeBlock, CodeDiff (lazy @codemirror/merge)
│     │  └─ styles/                # tokens.css, base.css, materials.css, components.css, prose.css,
│     │                            # silan-motion.css, silan-agent-motion.css, silan-ui-icons.css
│     └─ tests/                    # register-tsx-hook.ts + SSR、无障碍、token 与脱敏契约单测
├─ apps/
│  ├─ web/                         # @silan/web [Rank 9] 消费 @silan/ui + 薄 Connected Adapters
│  │  └─ tests/register-tsx-hook.ts # 共享 TSX 转译 + packages/ui peer 单实例解析钩子
│  └─ ui-docs/                     # @silan/ui-docs [Rank 9] 交互式官网 + 组件游乐场（Vite 8 + React 19）
│     ├─ package.json / package-lock.json / tsconfig.json / vite.config.ts / index.html
│     └─ src/
│        ├─ main.tsx               # 导入 ./styles/docs.css + 7 份 @silan/ui/styles/{base,materials,components,prose,silan-motion,silan-agent-motion,silan-ui-icons}.css
│        ├─ styles/docs.css        # 唯一 Tailwind v4 入口（@import tailwindcss / shadow-plugin / streamdown/styles.css / @silan/ui/styles/tokens.css + 双 @source）
│        ├─ fixtures/              # Tier 3 全站复合模块受控演示 Fixture（严格隔离，绝不进入 apps/web/src）
│        ├─ experiments/           # 外部开源组件试装与 A/B 候选隔离区（如 open-bot-avatar / affectUI / 视觉精修候选）
│        ├─ registry/              # Tier 1/2/3 全站 118 组件目录、Props Schema、状态矩阵与 A/B 对比注册
│        ├─ pages/                 # HomePage.tsx, ComponentPage.tsx
│        └─ components/            # DocsShell, DocsSidebar, DocsSearchModal, PlaygroundFrame, CraftCompareStage, StateMatrixWall, PropsControlsPanel, CodePreviewTabs, ApiPropsTable, TokenCraftTuner
```

### 4.3 依赖归属、TSX 测试加载器与双端单实例解析契约（精确无盲区）

1. **显式三层依赖清单（零模糊通配符，独立锁文件）**：
   - `packages/ui/package.json`：
     - **`dependencies`**（纯无状态工具，无 React Context 身份风险）：`clsx@^2.1.1`、`tailwind-merge@^3.3.0`、`class-variance-authority@^0.7.1`（Apache-2.0）、`uqr@0.1.3`。
     - **`peerDependencies`**（React/Context 单例宿主与重型可选库，全部写明具体包名）：
       - 必需 peers：`react@^19.1.0`、`react-dom@^19.1.0`、`@base-ui/react@^1.10.0`、`motion@15.0.3`、`@phosphor-icons/react@^2.1.10`、`cmdk@^1.1.1`、`react-resizable-panels@^4.27.5`、`sonner@^2.0.8`。
       - 可选 peers（在 `peerDependenciesMeta` 标 `"optional": true`，仅消费 `@silan/ui/prose` 时需要）：`streamdown@^2.8.3`、`@streamdown/cjk@^1.0.7`、`shiki@^4.6.1`、`@shikijs/stream@^4.6.1`、`@codemirror/state@^6.7.6`、`@codemirror/view@^6.44.3`、`@codemirror/merge@^6.13.0`。
     - **`devDependencies`**（供 `packages/ui` 独立 `typecheck` 与隔离单测）：`typescript@^5.8.3`、`@types/node@^22.15.0`、`@types/react@^19.1.6`、`@types/react-dom@^19.1.5` 及上述全部 peers 的开发锁定版本（落于 `packages/ui/package-lock.json`）。
   - **独立锁文件与干净检出安装顺序**：
     - 保持根 `package.json` + `package-lock.json`（后端 Node 24）零侵入，各自维护 `packages/ui/package-lock.json`、`apps/web/package-lock.json`、`apps/ui-docs/package-lock.json`；
     - `apps/web/package.json` 与 `apps/ui-docs/package.json` 通过 `"@silan/ui": "file:../../packages/ui"` 链接；
     - 分波干净检出标准安装命令：
       - **Wave U1 / U2**：`npm ci && npm --prefix packages/ui ci && npm --prefix apps/web ci`；
       - **Wave U3（创建 `apps/ui-docs` 后）**：`npm ci && npm --prefix packages/ui ci && npm --prefix apps/web ci && npm --prefix apps/ui-docs ci`。
2. **TypeScript 配置与 Node 24 `.tsx` 单测加载器（解决 Node 24 不能原生执行 `.tsx` 及真实路径 peer 解析）**：
   - 根 [tsconfig.json:14](../../../tsconfig.json#L14) 增加 `"exclude": ["packages/ui/**"]`（隔离后端 `NodeNext` 配置）。
   - `packages/ui/tsconfig.json` 与 `apps/ui-docs/tsconfig.json` 严格对齐 [apps/web/tsconfig.json:2-17](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tsconfig.json#L2-L17)：`target: "ES2023"`、`lib: ["ES2023", "DOM", "DOM.Iterable"]`、`module: "ESNext"`、`moduleResolution: "bundler"`、`allowImportingTsExtensions: true`、`jsx: "react-jsx"`、`strict: true`、`noEmit: true`、`verbatimModuleSyntax: true`。
   - **Node 24 单测 TSX 转译 + 单一 React 实例解析**：Node 24 原生仅剥离 `.ts`、不执行 `.tsx`（报 `ERR_UNKNOWN_FILE_EXTENSION`），且 `file:` 符号链接的真路径 `packages/ui/src/*` 在 Node 原生解析时会向上查找 `packages/ui/node_modules` 而绕过兄弟目录 `apps/web/node_modules`。因此：
     - **Vite 构建与开发态**（`apps/web/vite.config.ts` 与 `apps/ui-docs/vite.config.ts`）：显式配置 `resolve: { dedupe: ["react", "react-dom", "motion", "@base-ui/react"] }`，确保打包产物内全链路严格单一 React / Motion / Base UI 实例；
     - **Node SSR 单测态**：复用仓内已验证的 `module.registerHooks` + `ts.transpileModule` 模式（见 [v055-craft-controls.test.ts:15-43](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/tests/v055-craft-controls.test.ts#L15-L43)），抽离为共享入口：
       - `packages/ui/tests/register-tsx-hook.ts`（在 `npm --prefix packages/ui test` 通过 `--import ./tests/register-tsx-hook.ts` 预载，负责 `.tsx` 转译）；
       - `apps/web/tests/register-tsx-hook.ts`（在 `apps/web` 单测预载，除转译 `.tsx` 与解析 `@/*` 外，当 `context.parentURL` 位于 `packages/ui/src/` 时，将全部 `peerDependencies` 裸包名与子路径重锚至 `apps/web/package.json` 解析，从而在 Node SSR 测试中同样 100% 保证单一 React / Base UI / Motion 实例，不产生跨 `node_modules` 双 React Context 异常）。
   - **分波干净检出验收硬条件**：
     - **Wave U1 / U2 收口门禁**：在干净依赖安装环境下实际跑通 `packages/ui` `typecheck` + SSR 单测、`apps/web` 全量 21+ 份单测 + `build` 及根边界测试（此时不依赖尚未创建的 `apps/ui-docs`）；
     - **Wave U3 收口门禁**：在创建 `apps/ui-docs` 后追加 `npm --prefix apps/ui-docs ci && npm --prefix apps/ui-docs run typecheck && npm --prefix apps/ui-docs run build` 及双端全量验收才可宣告全线通过。

### 4.4 `tests/boundary.test.ts` 与 `tests/brand-boundary.test.ts` 精确增量登记（含裸包 DAG 防旁路）

- **`LAYER_RANK` 登记**（[tests/boundary.test.ts:39-53](../../../tests/boundary.test.ts#L39-L53)）：
  - 新增 `"packages/ui": 8`、`"apps/ui-docs": 9`。
- **修复 `extractModuleSpecifiers` 副作用导入漏提取缺陷 + 补齐裸包 DAG 防旁路（关键安全加固）**：
  - 现有 [tests/boundary.test.ts:26-37](../../../tests/boundary.test.ts#L26-L37) 的 `staticRx` 正则中 `(?:[\s\S]*?\s+from\s+)?` 会跨行吞并一条副作用导入（如 `import "@silan/ui/ai";` 或 `import "fs";`）及其后紧跟的命名导入，导致仅提取出后者而静默漏报前者。Wave U1 Pre-Lock 必须将 `extractModuleSpecifiers` 拆分为互不吞并的两组匹配器：
    1. 副作用导入匹配器：`/(?:^|[;\n])\s*import\s+["']([^"']+)["']/gm`（仅匹配单语句副作用导入，绝不跨句向后吞并 `from`）；
    2. 具名/默认/再导出 `from` 匹配器：仅匹配不含分号或新 `import/export` 关键字边界的语句内 `from ["']([^"']+)["']`，叠加既有动态 `import()/require()` 匹配器。
  - 当前 [tests/boundary.test.ts:172-198](../../../tests/boundary.test.ts#L172-L198) 仅对相对导入（`spec.startsWith(".")`）执行 `LAYER_RANK` 校验，裸包名（如 `apps/daemon` 写 `import ... from "@silan/ui/ai"`）会落入 `:200-223` 而绕过 DAG 检查。Wave U1 Pre-Lock 必须在 `BOUNDARY-3` 增加 **Workspace 裸包名 → Layer 映射表**（`"@silan/ui"` 及 `"@silan/ui/"` 前缀 → `"packages/ui"`），在合并相对与裸包 DAG 校验时**完整保留既有 `targetLayer !== sourceLayer` 同层豁免**，并对跨层导入统一执行 `targetRank >= sourceRank` 拦截——确保 `apps/daemon`（Rank 8）与任何低层包通过相对、裸包或副作用导入消费 `@silan/ui` 均立即失败！
- **浏览器纯净与独立包禁令**：
  - 使用 `node:module` 的 `builtinModules` 同时拦截带 `node:` 前缀与**不带前缀的 Node 内置模块**（如 `"fs"`、`"path"`、`"node:fs"`），覆盖 `packages/ui`、`apps/web`、`apps/ui-docs`；
  - `packages/ui` 严禁导入任何其他内部 `packages/*` 或 `apps/*`，且严禁导入 `@tanstack/react-query`、`zustand`、`hono`、`ws`；
  - `apps/ui-docs` 严禁导入任何后端或内核包（`packages/kernel..sandbox`、`apps/daemon`、`apps/cli`），核心文档层仅消费 `packages/ui`，Tier 3 复合展示沙箱层（`apps/ui-docs/src/composites/`）可通过显式只读白名单挂载 `apps/web/src/{components,features}` 纯浏览器视图组件（严格保证 `packages/ui` 本身 100% 零 `apps/*` 依赖与独立开源纯净度）；
  - `BOUNDARY-2`（[tests/boundary.test.ts:127-152](../../../tests/boundary.test.ts#L127-L152)）扩展扫描根、`packages/ui`、`apps/web`、`apps/ui-docs` 四份 `package.json` 的 **`dependencies` + `devDependencies` + `peerDependencies` + `optionalDependencies`**；
  - `BOUNDARY-5`（[tests/brand-boundary.test.ts:52-57](../../../tests/brand-boundary.test.ts#L52-L57)）扩展扫描 `packages/ui/src` 与 `apps/ui-docs/src`；
  - **端到端负向与同层放行边界夹具**：抽离纯函数 `checkBoundaryForSource(absPath, src)`，在 `tests/boundary.test.ts` 中覆盖完整 **提取（`extractModuleSpecifiers`）→ 判定** 全链路：
    1. `apps/daemon/src/index.ts` 含副作用导入紧接普通导入（`import "@silan/ui/ai";\nimport { x } from "./ok.ts";`）→ **明确拒绝**；
    2. `packages/ui/src/index.ts` 含无前缀内置模块紧接普通导入（`import "fs";\nimport { x } from "./lib/cn.ts";`）→ **明确拒绝**；
    3. `packages/ui/src/index.ts` 跨包相对导入 `../../contracts/src/index.ts`（精确上溯两层至 `packages/contracts`）→ **明确拒绝**；
    4. `packages/ui/src/index.ts` 同层相对导入 `./lib/cn.ts` → **明确放行**（验证同层豁免未误伤）；
    5. `packages/ui/package.json` 的 `peerDependencies` 含黑名单包（如 `"vaul"`）→ **明确拒绝**。

---

## 5. Build vs. Adopt 矩阵（反手搓门禁 · `DEV_WORKFLOW.md` §2 Step 3）

> 所有非平凡前端基础设施优先复用 `apps/web/package.json` 已验证的 MIT / Apache-2.0 依赖，**Wave U1–U3 目标零新增第三方重型依赖**。

| 技术关注点 | 决策 | 选型与许可 | 架构落点 | 理由与豁免说明 |
| :--- | :---: | :--- | :--- | :--- |
| 弹窗 / 抽屉 / 下拉 / Tooltip / 菜单 / 折叠 / 标签页 / 手风琴 / 开关 | **Adopt** | `@base-ui/react@^1.10.0`（MIT，已装） | `packages/ui/src/primitives/*` | React 19 原生无障碍焦点陷阱、键盘导航与组合式 `render` 协议 |
| 变体与 Tailwind v4 类合并 | **Adopt** | `class-variance-authority@^0.7.1`（**Apache-2.0**）+ `clsx`（MIT）+ `tailwind-merge@^3.3.0`（MIT） | `packages/ui/src/lib/cn.ts` | 保留 Silan 自定义语义类组（`text-micro..display-lg`、`rounded-badge..composer`、`shadow-*`） |
| 弹簧微动效 / 滑动高亮 / 动态计数 | **Adopt** | `motion@15.0.3`（MIT，已装） | `SilanMotionProvider`, `GlideMenu`, `SegmentedControl`, `AnimatedNumber` | 统一遵循 `prefers-reduced-motion` 与 `data-perf-mode="smooth"`；`AnimatedNumber` 基于 `useSpring` 零新增依赖 |
| 通用图标库 + 品牌核心领域图标 | **Adopt + Brand** | `@phosphor-icons/react@^2.1.10`（MIT，CSR 单文件导入）+ 18 枚 `SilanUiIcon` | `packages/ui/src/icons.ts`, `brand/SilanUiIcon.tsx` | 严格禁止 `lucide-react` 与 barrel 导入 |
| 流式 Markdown 与 CJK 排版 | **Adopt** | `streamdown@^2.8.3` + `@streamdown/cjk@^1.0.7`（Apache-2.0，已装） | `packages/ui/src/prose/StreamingMarkdown.tsx` | 消除流式 Markdown 闪烁与中日韩加粗粘连 |
| 代码高亮（文档站与对话流复用） | **Adopt** | `shiki@^4.6.1` + `@shikijs/stream@^4.6.1`（MIT，已装） | `packages/ui/src/prose/CodeBlock.tsx` + `apps/ui-docs` | JS 正则引擎零 WASM 膨胀；支持传入自定义 Worker 高亮器适配器 |
| 代码对照差异视图 | **Adopt** | `@codemirror/merge@^6.13.0` + `@codemirror/state@^6.7.6` + `@codemirror/view@^6.44.3`（MIT，已装） | `packages/ui/src/prose/CodeDiff.tsx`（按需懒加载） | 非代码场景 0 KB 成本，代码场景提供真实专业并排 Diff |
| 可拖拽调宽 / 折叠边缘面板 | **Adopt** | `react-resizable-panels@^4.27.5`（MIT，已装） | `packages/ui/src/primitives/DraggablePanel.tsx` | 杜绝手写拖拽指针状态机与窗口边界越界 Bug |
| `Cmd+K` 全局命令与文档检索 | **Adopt** | `cmdk@^1.1.1`（MIT，已装） | `packages/ui/src/primitives/CommandDialog.tsx` + `apps/ui-docs` | `apps/web` 与 `apps/ui-docs` 共享同一套瓷面检索弹层 |
| 轻量提示与离线二维码 | **Adopt** | `sonner@^2.0.8` + `uqr@0.1.3`（MIT，已装） | `packages/ui/src/primitives/QrCodeSvg.tsx`, `Toast` | 零手搓 Reed-Solomon 编码与 Toast 队列 |
| 交互文档与游乐场框架 + 代码预览 | **Thin Vite App + Typed Templates** | `vite@^8.4.4` + `react@^19.1.0` + `@tailwindcss/vite@^4.3.5` + `shiki`（MIT，已装） | `apps/ui-docs/` | 零引入 Dumi/Storybook/Nextra；Playground 代码输出严格由**类型化 Story 模板函数 `(props) => string`** 生成并经 `shiki` 高亮，**绝不自研 JSX AST 解析器或通用序列化器** |
| 轻量展示胶水原语与既有微小工具 | **Exemption (`<= 100 LOC`)** | 纯 React / TS 胶水 | `packages/ui/src/{lib,primitives,ai}/*` | 明确登记在 `DEV_WORKFLOW.md` §2 Step 3 豁免内：`streamPacing.ts`（既有 86 LOC VSync 钩子）、`diffLines.ts`（抽提自 [s2TimelineSummary.ts:85-93](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/s2TimelineSummary.ts#L85-L93) 的 9 LOC 展示分类器）、`ScrollShadow`（`<= 90 LOC`）、`ElapsedTime`（`<= 70 LOC`）、`Descriptions`（`<= 75 LOC`）、`FollowUpPill`（`<= 75 LOC`）、`MemoryCitation`（`<= 90 LOC`）、`MarginNote`（`<= 95 LOC`） |

---

## 6. 全人类多画像校验（Universal Human-First Gate）

| 真实用户画像 | 典型使用场景 | `@silan/ui` + `apps/ui-docs` 交付价值 | 反开发者中心主义校验 |
| :--- | :--- | :--- | :--- |
| **1. 写作者 / 学者 / 研究者** | 在动态笔记中处理 AI 给出的 `MarginNote` 边注，点击句内 `MemoryCitation` 核查历史笔记或书摘来源，切换「浅色瓷白 / 减弱动效 / 减弱透明」以长时间专注阅读 | `MarginNote` 纸边轻锚点零侵入正文；`MemoryCitation` 一键溯源；文档站支持实时验证阅读字阶、行高与低动效表现 | 文档站默认示例采用读书摘录、花艺筹备、沙龙复盘等生活与知识场景，不堆砌终端日志与编程黑话 |
| **2. 独立店主 / 自由职业经营者** | 在 390px 手机上审核外发邮件或日程改动的 `ApprovalCard`（暂缓 / 取消 / 确认执行），在 `Today` 勾选「我来跟进 / 对方跟进」客户与供应商跟进项，为协作者挑选哑光瓷石图腾 | `U1-B / U2-B` 在原语 DOM 上显式输出结构化标记并落实 `max-sm`（`390px`）触控热区：`Button` 输出 `data-silan-control="button"` + `data-size={size ?? "sm"}`（`sm/md` 均 `max-sm:min-h-10`，将原 `sm` 的 `max-sm:h-9` 升级至 `>= 40px`）；`IconButton` / `ActionIcon` 输出 `data-silan-control="icon-button"` + `data-size={size}`（`sm/md` 均 `max-sm:min-h-10 max-sm:min-w-10`，宽高均 `>= 40px`；行内 `xs` 微操作明确保留上下文密度）；`SelectField` 在 `Select.Trigger` 上输出 `data-silan-control="select-trigger"`（避免泛用 `[role="combobox"]` 误匹配 PromptBar.tsx:258（历史 `65443c2:apps/web/src/components/PromptBar.tsx#L258`） 输入框）；移动端抽屉导航项输出 `data-silan-control="drawer-nav-item"`（`min-h-10`）。由 Lead Phase 3 在 U1（`apps/web`）与 U3（`apps/ui-docs`）用 headless Chromium `390×844` 验收脚本按**四类独立选择器逐类检查**（检查抽屉导航前先真实点击展开移动抽屉）：① 主按钮 `[data-silan-control="button"][data-size="sm"], [data-silan-control="button"][data-size="md"]`（`count > 0` 且每项 `height >= 40`）；② 主图标按钮 `[data-silan-control="icon-button"][data-size="sm"], [data-silan-control="icon-button"][data-size="md"]`（`count > 0` 且每项 `width >= 40 && height >= 40`）；③ 选择器触发器 `[data-silan-control="select-trigger"]`（在含选择器的设置/筛选/工作台视图中 `count > 0` 且每项 `height >= 40`）；④ 展开后抽屉导航 `[data-silan-control="drawer-nav-item"]`（`count > 0` 且每项 `height >= 40`）。**任一必选类别 `count === 0` 立即 fail-closed 报错**，且零横向溢出 | 核心组件 Props（`ApprovalItem`、`FollowUpItem`、`ExecutionStep`）严格域中立，不含任何封闭职业枚举或硬编码构建命令 |
| **3. 前端工程师 / 插件作者 / 开源贡献者** | 在 `apps/ui-docs` 用 `Cmd+K` 瞬搜组件，实时拨动 Props 控件与 `--radius-scale` / `--glass-blur-scale` 主控旋钮，复制 TSX 代码并查阅 TypeScript API 表，按需引入 `@silan/ui/prose` 的 `CodeDiff` | 单一真源组件即所见即所得；重型代码/Diff 子包独立拆分（`@silan/ui/prose`），不污染非代码场景包体 | 开发者专属组件（`CodeDiff`）收在独立子入口并按需浮出，首页叙事面向「个人 Agent OS 的全部使用者与构建者」 |

---

## 7. 分波实施路线与「甜点并行」零重叠文件矩阵（`DEV_WORKFLOW.md` §2 Step 4）

- **停靠与轻量化交付原则**：以下 3 个波次均须在 **Lev 试玩原型 [silan-ui-showcase.html](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/silan-ui-showcase.html) 并确认方向** 后依次发车；每波遵循「Lead Pre-Lock → 4 条零交集并行泳道 → Lead Phase 3 Hub 收口 → `tsc --noEmit` + `vite build` + `BOUNDARY-1..5` + 干净渲染自查」，**不跑额外红蓝队 / 跨模型代码审查**，完成后直接交给 Lev 肉眼实看实调。

### 7.1 Wave U1：Token 真源抽提 + `@silan/ui` 脚手架 + 现有 26/27 原语无损迁移 + `apps/web` 接线

- **波次目标**：建立 `packages/ui`（`@silan/ui`），无损抽提现有 27 个 UI 原语中的 **26** 个（`StreamingText.tsx` 暂留 `apps/web` 薄桥接，随 U2-D 迁入 `@silan/ui/prose`）与共享样式真源，`apps/web` 全量切换为真实消费 `@silan/ui` 且 21 份既有单测（含迁移后的源码断言）全绿、视觉 0 回归。
- **Lead Pre-Lock（并行发车前提交一次）**：
  - 新建 `packages/ui/{package.json,package-lock.json,tsconfig.json}` 与 `packages/ui/tests/register-tsx-hook.ts`；
  - 更新根 [tsconfig.json](../../../tsconfig.json)（加 `"exclude": ["packages/ui/**"]`）、[tests/boundary.test.ts](../../../tests/boundary.test.ts)（`LAYER_RANK` + 裸包 DAG 映射 + `builtinModules` + `BOUNDARY-2` 扩展 + 负向夹具）、[tests/brand-boundary.test.ts](../../../tests/brand-boundary.test.ts)（`BOUNDARY-5` 扩展）；
  - 更新 `apps/web/{package.json,package-lock.json,vite.config.ts,tsconfig.json}` 与 `apps/web/tests/register-tsx-hook.ts`；
  - 冻结 `packages/ui/src/lib/types.ts`（`Tone`、`PerfMode = "balanced" | "smooth"`、`SecretRedactor`、`ApprovalItem`、`ExecutionStepItem`、`ToolCallDisplayItem`、`BatchConfirmItem`、`FailoverNoticeItem`）。
- **4 条严格零重叠并行泳道（`U1-A ∩ U1-B ∩ U1-C ∩ U1-D = ∅`）**：

| 泳道 | 独占文件白名单 | 关键交付与硬约束 |
| :--- | :--- | :--- |
| **`U1-A` 样式真源与动效内核** | `packages/ui/src/styles/{tokens,base,materials,components,prose,silan-motion,silan-agent-motion,silan-ui-icons}.css`<br>`packages/ui/src/lib/{cn,motionPresets,copyText,streamPacing,citationTokens,diffLines}.ts`<br>`packages/ui/src/primitives/SilanMotionProvider.tsx`<br>`packages/ui/tests/tokens-motion.test.ts` | 完整保留 9 项变量旋钮（`tokens.css`）、`.theme-switching`（`base.css`）与 11 个 `.mat-*`（`materials.css`）；`SilanMotionProvider` 统一 `"balanced" \| "smooth"` 并完整保留 `SilanMotionProvider.tsx:19-42` 四路监听；每文件 `<= 450 LOC` |
| **`U1-B` 通用与浮层原语** | `packages/ui/src/primitives/{Button,IconButton,Badge,Input,Switch,SegmentedControl,SelectField,Tooltip,GlideMenu,OverlayModal,OverlaySheet,QrCodeSvg}.tsx`<br>`packages/ui/tests/primitives.test.ts` | 抽提全部 12 枚通用与浮层原语（含 `buildQrSvgPath`）；在 `Button`/`IconButton`/`SelectField` 输出 `data-silan-control` + `data-size` 标记并补齐 `390px` 触控热区（`sm/md` `Button`/`SelectField` `max-sm:min-h-10`、`sm/md` `IconButton` `max-sm:min-h-10 max-sm:min-w-10`），SSR 安全，零 `apps/web` 导入 |
| **`U1-C` 品牌、图标与图腾** | `packages/ui/src/brand/{SilanLogo,AgentTotem,SilanUiIcon,EmptyStateIllustration}.tsx`<br>`packages/ui/src/icons.ts`<br>`packages/ui/tests/brand-assets.test.ts` | 严守 Canon C-B 几何（0 `<feGaussianBlur>`）、导出 `TOTEM_SHAPES/GLAZES/EYES/GAZES`、18 枚核心图标 + 104 枚精选 Phosphor CSR |
| **`U1-D` AI 原语纯化抽提** | `packages/ui/src/ai/{LoadingState,ThinkingState,ApprovalCard,ChannelFailoverNotice,ToolChips,ExecutionStepList,ExecutionTimeline,BatchConfirmCard}.tsx`<br>`packages/ui/tests/ai-primitives.test.ts` | 彻底剥离 `@tanstack/react-query`、`s2Api`、`effectCopy`、`promptHelpers` 硬依赖；完整落实 `SecretRedactor` 脱敏契约与 rAF 清理；`ExecutionStepList` 使用纯时长格式化（U2 再组合 `ElapsedTime`） |

- **Lead Phase 3 Hub 收口**：
  - 编写 `packages/ui/src/{index,ai,brand,motion}.ts` 出口；
  - 将 `apps/web/src/ui/**` 全部 26 个文件与 `apps/web/src/lib/{cn,motionPresets,copyText,streamPacing,citationTokens}.ts` 5 个工具模块收口为指向 `@silan/ui` 的薄 re-export 或 Connected Adapter（显式保留 `S2TurnAttachment`、`describeTimelineResumeOutcome`、`describeBatchResumeOutcome`、`formatToolLabel`、`formatToolDetail`、`resolveToolDisplayName`、`formatRuntimeNoticeLabel`、`describeFailoverReason`、`buildQrSvgPath` 等全部既有公开导出；`StreamingText.tsx` 改从 `@silan/ui` 导入 `usePacedText` 暂留薄桥接）；
  - 更新 `apps/web/src/styles/{foundation,phase2-chrome,prose-editor,prose-editor-craft}.css` 与 `apps/web/src/main.tsx:4-12`（使用 `../../../../packages/ui/src/**/*.{ts,tsx}`，保留 `foundation.css:475-562` 与 `prose-editor-craft.css:202-209` 应用规则并移除已迁出的重复本地样式）；
  - 按 §2.3 迁移矩阵同步升级全部受影响测试，验证干净安装 + 全量测试 + 真 daemon 下 `getComputedStyle` 跨包 Tailwind 生效 + `390px` 触控热区实测。

### 7.2 Wave U2：补齐 Lobe UI 标杆高价值原语 + 标准化 Silan 独有原语 + `@silan/ui/prose`

- **波次目标**：补齐 `ui.lobehub.com` 高价值能力，升格 Silan 独有原语（`MemoryCitation` / `MarginNote` / `FollowUp` / `TuckedTray`），并将 `StreamingText`、`StreamingMarkdown`、`CodeBlock`、`CodeDiff` 收口至按需懒加载的 `@silan/ui/prose`。
- **Lead Pre-Lock（U2 并行前提交一次）**：在 `packages/ui/src/lib/types.ts` 冻结 U2 跨泳道新增类型（`SurfaceVariant`、`DescriptionItem`、`MemoryCitationProps`、`MarginNoteItem`、`FollowUpItem`、`TuckedTrayItem`、`CodeHighlighter`、`CodeDiffProps`），确保并行泳道零类型冲突。
- **4 条严格零重叠并行泳道（`U2-A ∩ U2-B ∩ U2-C ∩ U2-D = ∅`）**：

| 泳道 | 独占文件白名单 | 关键交付与硬约束 |
| :--- | :--- | :--- |
| **`U2-A` 布局与溢出原语** | `packages/ui/src/primitives/{Block,ScrollShadow,DraggablePanel,Divider,Section,Tabs,Accordion,CommandDialog}.tsx`<br>`packages/ui/tests/layout-primitives.test.ts` | `DraggablePanel` 封装 `react-resizable-panels`；`Tabs`/`Accordion` 封装 `@base-ui/react`；`CommandDialog` 封装 `OverlayModal`+`cmdk`；`ScrollShadow <= 90 LOC` |
| **`U2-B` 数据展示与增强控件** | `packages/ui/src/primitives/{Button,Input,ActionIcon,ActionIconGroup,CopyButton,Kbd,TextArea,Descriptions,AnimatedNumber,ElapsedTime,Empty}.tsx`<br>`packages/ui/tests/data-display.test.ts` | 增补 `Button` `loading`/图标槽与 `Input` `clearable/prefix/suffix`；`ActionIcon` 组合 `IconButton`+`Tooltip`；`AnimatedNumber` 基于 `motion` `useSpring`；`ElapsedTime` 仅运行态 tick + `tabular-nums` + 390px 热区单测 |
| **`U2-C` Silan 独有 AI 原语** | `packages/ui/src/ai/{MemoryCitation,MarginNote,FollowUpPill,FollowUpList,TuckedTray}.tsx`<br>`packages/ui/tests/silan-ai-signatures.test.ts` | 基于 Base UI `Popover` 与纯 Props 回调，零业务 API 耦合；严守「我来跟进 / 对方跟进」与零占位披露规范 |
| **`U2-D` Prose & Code 子包** | `packages/ui/src/prose/{StreamingMarkdown,StreamingText,CodeBlock,CodeDiff}.tsx`<br>`packages/ui/src/prose.ts`<br>`packages/ui/tests/prose.test.ts` | `CodeBlock` 支持可插拔 `CodeHighlighter`（同步回退 + Worker 注入）；`CodeDiff` 支持紧凑 unified diff 与按需懒加载 `@codemirror/merge` 双栏视图；完成第 27 个 UI 原语 `StreamingText` 迁移 |

- **Lead Phase 3 Hub 收口**：更新 `packages/ui/src/{index,ai}.ts` 导出；在 `packages/ui/src/ai/{ThinkingState,ExecutionStepList}.tsx` 组合接线 `ElapsedTime`；在 `apps/web` 按最小改动将 `StreamingText`、`StreamingMarkdown`、`ShikiCodeBlock`、`LazyCodeDiffSurface`、`NoteEdgeMargins`、`TodayFollowupsSection`、`CommandPalette`、`TuckedTray` 接入 `@silan/ui`（同步维护 §2.3 测试迁移矩阵，零破坏既有 LOC 棘轮）。

### 7.3 Wave U3：打造全站 100% 组件覆盖的文档站与质感实验室 `apps/ui-docs`

- **波次目标**：交付对标 `ui.lobehub.com`、100% 呈现 Silan 瓷白/曜石勿忘我美学，且升级为 **Visual Craft & External Component Lab** 的生产级文档与试验场 `apps/ui-docs`——覆盖 Tier 1 + Tier 2 + Tier 3 全站 118 组件，内置 **A/B 质感对比台、可视化 Token 调音台（带 CSS Diff 导出）、全状态矩阵一览墙**。
- **Lead Pre-Lock**：初始化 `apps/ui-docs/{package.json,package-lock.json,tsconfig.json,vite.config.ts,index.html}`（链接 `"@silan/ui": "file:../../packages/ui"`、配置 `resolve.dedupe`、复制自托管 `outfit-latin.woff2` 与 `ibm-plex-mono-latin.woff2` 至 `apps/ui-docs/public/fonts/`），建立 `apps/ui-docs/src/fixtures/`（Tier 3 受控内存演示数据）与 `apps/ui-docs/src/experiments/`（外部组件试验沙箱规范），并冻结 `apps/ui-docs/src/registry/types.ts`（`DocComponentSpec`、`TierLevel`、`ControlFieldSpec`、`PropDocRow`、`CompareCandidateSpec`、`StateMatrixSpec`、`renderCodeTemplate: (props) => string`）。
- **4 条严格零重叠并行泳道（`U3-A ∩ U3-B ∩ U3-C ∩ U3-D = ∅`）**：

| 泳道 | 独占文件白名单 | 关键交付与硬约束 |
| :--- | :--- | :--- |
| **`U3-A` 文档站骨架、搜索与 Token 调音台** | `apps/ui-docs/src/components/{DocsShell,DocsTopbar,DocsSidebar,DocsSearchModal,TokenCraftTuner}.tsx`<br>`apps/ui-docs/src/styles/docs.css` | 左侧 Tier 1 / Tier 2 / Tier 3 三层目录、`Cmd+K`（复用 `@silan/ui` `CommandDialog`）、**Live Token & Craft Tuner**（7 组质感旋钮 + 实时 CSS Token Diff 导出）；`docs.css` 作为唯一 Tailwind v4 入口声明 `@import "tailwindcss";`、`@import "shadow-plugin/unprefixed";`、`@import "streamdown/styles.css";`、`@import "@silan/ui/styles/tokens.css";`、`@source "../../../../packages/ui/src/**/*.{ts,tsx}";` 与 `@source "../../node_modules/streamdown/dist/*.js";`（其余 7 份 `@silan/ui/styles/*.css` 统一由 Lead Phase 3 在 `apps/ui-docs/src/main.tsx` 导入） |
| **`U3-B` 官网首页叙事、Bento 墙与全站覆盖总览** | `apps/ui-docs/src/pages/HomePage.tsx`<br>`apps/ui-docs/src/components/{HomeHero,HomeBentoGrid,HomeCoverageMatrix,HomeInstallBar}.tsx` | 展示 Canon C-B `SilanLogo` 五态交互、设计哲学与 Craft Lab 定位、活态组件 Bento 墙及全站 118 组件三层覆盖总览 |
| **`U3-C` 交互游乐场、A/B 对比台与全状态矩阵** | `apps/ui-docs/src/components/{PlaygroundFrame,CraftCompareStage,StateMatrixWall,PropsControlsPanel,CodePreviewTabs,ApiPropsTable}.tsx`<br>`apps/ui-docs/src/pages/ComponentPage.tsx` | 三模式切换（`单独预览 / A/B 质感对比 / 全状态矩阵`）、实时双向 Props 控件、类型化 `renderCodeTemplate(props)` + `shiki` 高亮 + `CopyButton`、8 联全状态矩阵、以及外部试验组件并排对比与 1280/390 视口切换 |
| **`U3-D` 全站三层组件与外部试验 Story 注册** | `apps/ui-docs/src/registry/{tier1Stories,tier2AiStories,tier3CompositeStories,compareExperiments}.tsx`<br>`apps/ui-docs/src/fixtures/compositeFixtures.ts` | 覆盖 Tier 1 基础/布局/数据/品牌、Tier 2 AI/Prose 原语、Tier 3 全部 9 大产品复合模块（91 组件受控 Fixture 挂载）与首批外部组件对比样本（`open-bot-avatar` / `affectUI` 风格思考态 / 紧凑确认条），全部人类中立真实文案 |

- **Lead Phase 3 Hub 收口**：接线 `apps/ui-docs/src/{App.tsx,main.tsx,registry/index.ts}`（`main.tsx` 导入 `./styles/docs.css` + 7 份 `@silan/ui/styles/{base,materials,components,prose,silan-motion,silan-agent-motion,silan-ui-icons}.css`）；执行 `tsc --noEmit` + `vite build` + `BOUNDARY-1..5` + 6 矩阵干净渲染自查，完成后直接交付 Lev 启动本地预览调校质感。

---

## 8. 技术风险、缓解措施与验收门禁清单

### 8.1 关键技术风险与前置防线

| 风险 | 触发原因 | 缓解与验证手段 |
| :--- | :--- | :--- |
| **Tailwind v4 跨包路径误写或漏扫** | `apps/*/src/styles/*.css` 位于第 4 层目录，路径少一级 `../` 即指向错误目录 | 统一锁定 `@source "../../../../packages/ui/src/**/*.{ts,tsx}";`（且位于全部 `@import` 之后），并在双端构建后用 headless Chromium `getComputedStyle` 校验仅在 `packages/ui/src` 中出现的工具类确实生成生效 |
| **Node 24 无法原生执行 `.tsx` 与符号链接双 React 实例** | Node 24 仅剥离 `.ts`；`file:` 符号链接真路径从 `packages/ui` 向上解析会绕过 `apps/web/node_modules` | 统一预载 `register-tsx-hook.ts`（`ts.transpileModule` + 将 `packages/ui/src` 发出的 peers 解析重锚至宿主 `apps/web/node_modules`）；Vite 端配置 `resolve.dedupe`；干净检出顺序安装后验证全套 SSR 与构建 |
| **源码正则测试对迁出实现静默失效** | 仅留 re-export 会令正向断言报错、负向安全断言（如禁 `innerHTML`）漏扫真源 | 按 §2.3 迁移矩阵由 Lead Phase 3 逐条重锚至 `packages/ui/src` 与 `apps/web/src` 真实实现，零弱化任何断言 |
| **裸包名绕过 `LAYER_RANK` DAG** | `tests/boundary.test.ts:172` 原逻辑仅对相对路径查 rank | `BOUNDARY-3` 增加 `@silan/ui` 裸包→`packages/ui` 映射与 `builtinModules` 检查，并配负向测试夹具证明 `apps/daemon → "@silan/ui/ai"` 必然失败 |
| **工具参数脱敏语义退化** | 简单字符串替换会丢失 `redactedCount` 导致裸后缀 `.txt` 泄露 | `apps/web` 保留多轮 `redactAllSecrets` 预脱敏适配器，`@silan/ui/ai` 暴露完整 `SecretRedactor` 契约并 fail-closed，覆盖提交态与流式态 |
| **Shiki Worker 跨应用打包路径失效** | `apps/web/src/workers/shikiClient.ts` 绑定宿主 Vite Worker 上下文 | `@silan/ui/prose` 的 `CodeBlock` 接受可选 `CodeHighlighter` 注入（内置同步 JS-regex Shiki 回退），`apps/web` 继续注入既有 Worker 客户端 |

### 8.2 Phase 1 停靠与交付清单（当前阶段）

1. [x] 深度调研 `https://ui.lobehub.com/`（`@lobehub/ui` 最新架构、信息架构、组件分类、Playground 体验与 Token 引擎）
2. [x] 全量逐文件盘点 Silan 全站 100% UI 资产（117 `.tsx` + `icons.ts` = 118 份组件 / 23,360 LOC + 9 份样式表 / 1,988 LOC + 全量架构/品牌/源码门禁），补齐 Tier 1 / Tier 2 / Tier 3 三层全覆盖目录与 Visual Craft & External Component Lab 设计
3. [x] 输出本架构与分波实施方案 `docs/plans/silan-ui-system-plan.md`（并已拿到跨模型 Plan Review `APPROVE` 0 Blocking，后续依 Lev 指令免去额外红蓝队开销）
4. [x] 产出高保真离线交互视觉原型 `docs/design/prototypes/silan-ui-showcase.html`（含三层全站目录、15 组可玩组件、A/B 质感对比台、可视化 Token 调音台 + CSS Diff 导出、全状态矩阵一览墙，并通过 `verify-prototype.mjs` 静态 + 6 矩阵 + 移动端抽屉命中校验）
5. [x] 跑通 `node --test tests/brand-boundary.test.ts tests/boundary.test.ts` 5/5 全绿
6. [x] 洁净本地提交至 `feat/silan-ui-kit`，通过 `html_render` 直接向 Lev 展示试玩并向总主控回报，待 Lev 确认方向后按 Wave U1 → U2 → U3 轻量直出开工。
