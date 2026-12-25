# Silan Design System · 架构、分层与 AI 工程约束

[产品方向](../PRODUCT_DIRECTION.md) · [品牌规范](../brand/BRAND_GUIDELINES.md) · [用户旅程](../product/JOURNEYS.md) · [研发与验收](../DEV_WORKFLOW.md) · [架构取舍](../architecture/ARCHITECTURE.md)

> **当前阶段：设计 5/5 全阶段 + 后端 4/4 全波（`G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432`，CI `#51795043456` 绿，`532/532` PASS，Ring-0/1 零行改动）+ Web 核心前端 100%（`FE-W1a/b/c/d + FE-W2a/b + FE-W3a + FE-W3b @ ef6eecf`，R2 独立对抗终审 `APPROVE` 0/0/0）已全部实装合入 `origin/main @ ef6eecf`（2026-12-25，全仓合并 worktree 已清零），待单次真云模型冒烟与 Lev 切流决策及可选 `v0.6` 桌面薄壳 `FE-W3c`**
>
> - **机器门禁 v2 与架构底座（已运行于真实代码）**：七层逻辑架构、本规范文档、AI 工程约束、单一清单生成器与校验器（`scripts/generate-ui-manifest.ts` + `docs/design/ui-manifest.json` `schemaVersion: 2` + `tests/design-system.test.ts`，由根 `npm test` 自动执行）。采用纯 MIT 开发依赖 `oxc-parser`（TS/TSX 真实导出 + 确定性示例 + 七层静态导入图 + JSX 内联样式校验）与 `postcss`（CSS AST 防硬编码漂移校验），零 TypeScript 7 不稳定内部 API 耦合。
> - **当前代码与资产真实状态（`ef6eecf` · 设计 5/5 + 后端 4/4 + Web 核心前端 100% 全绿合入）**：机器清单登记 **`assets = 6`**（6 个独立静态 Logo）、**`tokens = 232`**（`packages/ui/src/foundation/tokens.css`，含 `399eae5` 1:1 精修与 `FE-W1d` `--color-warning-border`）、**`components = 50`**（`brand` 1 + `components` 22 + `ai` 12 + `patterns` 15，全 6 层共享 UI 齐装满员，`./patterns` 公开出口已落地）；在 `FE-W2`（`69e4d73`）与 `FE-W3a`（`f5be7fd`）基础上，**`FE-W3b @ ef6eecf`（R2 独立对抗终审 `APPROVE` 0/0/0）** 已完成 `BE-W3` 全量前端收官——C1 个人软件三层分离演进 + Today 持久化钉选小组件、懒加载 `@xyflow/react@13.1.0`（MIT）无边画布与 JSON Canvas 1.0 `.canvas` 导入导出、B3 跨设备待命接力与节点掌控、多模态附件解析上传、邮件草稿发前预览/脱敏/取消、付款 2PC 本人确认与 402 限额诚实提示、原子升级前快照回退、Mobile PWA `manifest.webmanifest` 与 2-vCPU CI 异步门户加固；`apps/web` **`80/80` PASS**（`46/46` 对账传输 + `24/24` React UI + `2/2` + `4/4` `w3a` + `4/4` `w3b` 隔离 Daemon 集成）+ **`test:e2e:g2` PASS**，隔离构建输出 `.silan/dist-next/`（首屏 `index` **`282.51 kB`**、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、非画布首屏 `0 KB` 画布代码、`manifest.webmanifest` 自动生成、**`0 chunk warnings`**）；`packages/ui`（**`65/65`**）、`apps/ui-docs` Studio（**`0 chunk warnings`**）与根目录 `npm test`（**`532/532`** + 三套评测基准 PASS `NFR=0`，Ring-0/1 零行改动）全部绿灯并接入 CI `verify-frontend`。真云模型单次冒烟（待配 LLM Key）、macOS Retina/120Hz、B3 双真机跨网、实邮/真实支付通道、Android `silan-ime` M5 真机配对、14 天日用与 Lev 切流决策前，冻结内核、线上 staging `:4731`、`apps/web/dist/`（`fd0f6d0`）与生产默认开关继续原样保留。
> - **设计规范与技术栈进展（5/5 全阶段 + 前端选型 `AAAAA` 全部定稿锁定）**：阶段 `1a` [颜色规范](foundations/color.md)/[字体规范](foundations/typography.md)（**B / B / A**，`399eae5` 与 `FE-W1d` 已同步）与阶段 `1b` [间距与布局栅格](foundations/spacing-layout.md)/[形状、圆角与层次](foundations/shape-elevation.md)/[图标体系](foundations/iconography.md)（**A / A / A / A**）+[动效规范](foundations/motion.md)/[文案与语气](foundations/voice-copy.md)（**`#5–#7 = A / A / A`**）全部定稿；前端 Build vs. Adopt 选型锁定 **`AAAAA`**（React 19 + 原生 CSS Variables/CSS Modules/`@layer` + `@base-ui/react` + `lucide-react` + 按需 `motion` + Vite 8 Studio）；阶段 2 [基础组件](components/README.md)（12 组，**`#C1–#C4 = AAAA`**）、阶段 3 [智能体原生组件](ai/README.md)（7 组，**`#A1–#A4 = AAAA`**）、阶段 4 [跨组件交互模式](patterns/README.md)（**`#P1–#P4 = A / A / A / A`**，[patterns-core.html](prototypes/patterns-core.html)）与**阶段 5 首个完整主窗口与 Meta Muse 双端同构融合**（**`#S1–#S4 = A / A / A / A`**，见 [页面总纲](pages/README.md)、[主窗口三栏与底栏实况联动](pages/main-workbench.md)、[上下文浮窗与右侧多内容工作台](pages/right-workbench-context.md) 与离线高保真交互原型 [main-workbench.html](prototypes/main-workbench.html)）已 **5/5 全阶段定稿锁定**。
> - **决定权归属**：视觉方向、体验品质、不可逆契约与发布决定权由 **Lev** 保留。

---

## 1. 单一机器真源：区分「未来路径约定」与「当前可导入事实」

[`docs/design/ui-manifest.json`](ui-manifest.json) 是设计系统机器可校验契约的**唯一真源**，由 [`scripts/generate-ui-manifest.ts`](../../scripts/generate-ui-manifest.ts) 确定性生成并经 `--check` 校验零手工漂移，包含八个顶层字段：

- `schemaVersion: 2`：清单版本。
- `generator`：清单生成与校验脚本路径（`"scripts/generate-ui-manifest.ts"`）。
- `layers`：七个英文逻辑层名到「允许直接依赖层」数组的映射。**精确的层间允许依赖矩阵只维护在 `docs/design/ui-manifest.json`，本文档不重复抄写第二份真源。**
- `primitivesAdapterPackages`：仅允许在 `packages/ui/src/primitives/**` 薄端口内导入的底层无头/图标/动效适配包白名单（`"@base-ui/react"`、`"lucide-react"`、`"motion"`），严禁 `application`、Studio 或其他共享 UI 层直接裸导。
- `cssPolicy`：CSS AST 防硬编码漂移策略（`foundation/tokens.css` 真源白名单、禁硬编码颜色、禁硬编码圆角、禁 `backdrop-filter: blur(...)` 与 `filter: blur(...)`、禁 `vh/dvh/svh/lvh`、禁越界 `font-weight` `100/200/300/800/900`）。
- `assets`：仓库内真实存在的静态品牌资产路径数组（当前固定为 **6 个独立 Logo 文件**）。
- `tokens`：从 `packages/ui/src/foundation/tokens.css` 自动提取的合法 CSS 自定义属性白名单（当前已落地 **`232` 个真实 Token**）。
- `components`：当前真实可导入的公共组件列表（含层属、真实源码入口、公开出口、Props/Slots 与确定性示例索引；当前已落地 **`50` 个真实导出组件**：`brand: SilanLogo`（1）+ 阶段 2 基础组件（22）+ 阶段 3 `ai` 智能体原生组件（12）+ 阶段 4 `patterns` 交互模式（15），禁止手工伪造）。

| 类别 | 当前工作树真实状态（Gate v2 运行态 · `ef6eecf` · 设计 5/5 + 后端 4/4 + Web 核心前端 100% 全绿） | 路径约定与演进边界 |
| :--- | :--- | :--- |
| **静态品牌资产** | 已存在且独立可用（`assets = 6`）：[silan-logo-cobalt.svg](../../packages/ui/logo/silan-logo-cobalt.svg) · [silan-logo-quarter-glass.svg](../../packages/ui/logo/silan-logo-quarter-glass.svg) · [silan-logo-mono.svg](../../packages/ui/logo/silan-logo-mono.svg) · [favicon.svg](../../apps/web/public/favicon.svg) · [favicon.ico](../../apps/web/public/favicon.ico) · [apple-touch-icon.png](../../apps/web/public/apple-touch-icon.png) | 继续保持零依赖独立静态资产，同时由 `packages/ui/src/brand/` 导出纯呈现组件 `SilanLogo`，遵守 [品牌规范](../brand/BRAND_GUIDELINES.md) §2 Ring-0 Canon C-B 几何不变量 |
| **共享 UI 六层** | **`FE-W1b/c/d` 已真实落地全部 6 层**：`foundation`（232 Tokens，含 `399eae5` 精修与 `--color-warning-border`）、`brand`（1 组件）、`primitives`（3 适配包薄端口）、`components`（22 导出组件）、`ai`（12 智能体原生导出组件）、`patterns`（15 跨组件交互模式导出），共 50 个真实导出，Vitest **`65/65 PASS`** | 统一落在单包多出口 `packages/ui/src/<foundation\|brand\|primitives\|components\|ai\|patterns>/`（全部公开出口已落地：`.`、`./foundation`、`./foundation/tokens.css`、`./brand`、`./components`、`./ai`、`./patterns`） |
| **应用消费者层** | **`FE-W2` + `FE-W3a` + `FE-W3b @ ef6eecf`（R2 独立对抗终审 `APPROVE` 0/0/0）Web 核心前端 100% 合入**：`apps/web` 全量消费 `@silan/ui`（50 组件 / 232 Tokens）与已批懒加载 `@xyflow/react@13.1.0`（MIT，非画布首屏 `0 KB`），贯通主工作台、Today/钉选小组件、Wiki & 记忆 2.0、`D3③` 预算治理、共享空间、C1 三层演进与无边画布、B3 跨设备待命接力、多模态上传、邮件草稿预览、付款 2PC、升级回退与 Mobile PWA（**`80/80` PASS**：`46/46 + 24/24 + 2/2 + 4/4 + 4/4` + `test:e2e:g2` PASS，隔离构建 `.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立分包、`0 chunk warnings`，不覆盖 `apps/web/dist/`） | 落在 `apps/web/src/`（应用逻辑与对账状态不下沉进 `packages/ui`，仅消费 `@silan/ui` 公开出口，严禁直连 `primitives`；下一可选波次为 `v0.6` Electron `<= 300 LOC` 桌面薄壳 `FE-W3c`） |
| **旁路文档工作台（Studio）** | **`FE-W1b/c/d` 已真实落地**：`apps/ui-docs`（Vite 8 + React 19，端口 `4175`，**0 chunk warnings**）展示 `brand`、`components`、`ai` 与 `patterns` 全部 50 个已导出组件、亮暗态与确定性交互实验室，**零应用业务接线、零真实 daemon I/O** | 落在 `apps/ui-docs/src/`；仅作旁路文档消费者，随后续增量组件演进同步维护 |

---

## 2. 七层逻辑架构与前后端协作边界

前六层未来共用单一共享包 `packages/ui`（多公开出口），严格单向向下依赖（具体允许边以 `docs/design/ui-manifest.json` 的 `layers` 为准），**允许局部瞬态交互状态**（如悬停、展开、焦点、滚动贴底），**严禁应用全局状态、业务决策、授权真相或业务 I/O**。

| 逻辑层 | 职责边界 | 严禁越界 |
| :--- | :--- | :--- |
| `foundation` | 语义 Token 契约（界面角色、状态语义、间距/圆角/层级尺度、60–240 Hz VSync 与 `prefers-reduced-motion` 动效规则、无障碍对比度与文案/术语约定）；阶段 `1a + 1b` 7 项基础规范全部定稿，**已在 `packages/ui/src/foundation/tokens.css` 真实落地 `232` 个 Token（含 `399eae5` 1:1 精修与 `FE-W1d` `--color-warning-border`）** | 依赖上层组件、硬编码业务概念或耦合特定后端字段 |
| `brand` | 冻结的 Ring-0 Canon C-B 勿忘我 Logo 静态资产与品牌标识组件（**已在 `packages/ui/src/brand/` 真实落地 `SilanLogo`**），严守 [品牌规范](../brand/BRAND_GUIDELINES.md) §2 & §5 | 引入应用状态、业务 I/O 或偏离规范术语 |
| `primitives` | 领域中立的底层无障碍交互原语（焦点陷阱与归还、键盘导航、浮层定位、ARIA 语义、Slot 组合接口），**已在 `packages/ui/src/primitives/` 真实落地 `@base-ui/react`、`lucide-react` 与按需 `motion` 薄端口** | 渗入 Silan 业务词表、固定视觉皮肤或网络/存储访问 |
| `components` | 领域中立的可复用通用组件（输入、卡片、列表、抽屉、浮层、页签、状态微标等），消费语义 Token 与插槽；阶段 2 规范已定稿（`AAAA`），**已在 `packages/ui/src/components/` 真实落地 22 个公开导出组件** | 直接持有应用 Store、发起请求或决定业务流转 |
| `ai` | 智能体原生交互组件（开源节点时间轴思考/工具进展〔模型直出步骤、去 14 条硬转译表〕、两行诚实回执与不设字数上限金字塔汇报、四级时间/有效期确认卡〔隐藏日常模型运行费用〕、等宽一体 `LiveActivityBar`、零写死静默源图标插槽、人工接管提示），纯 Props + 回调插槽；**阶段 3 规范已定稿（`AAAA`），`FE-W1c` 已在 `packages/ui/src/ai/` 真实落地 12 个公开导出组件并完成 `399eae5` 1:1 质感精修** | 自行判定授权资格、推断永久期限、发起 `/resume` 或伪造已完成态 |
| `patterns` | 跨组件组合模式（如共写笔记顶栏与人工块/冲突提示组合、回执直达原件布局、四级托付与 C3 撤权/四分控制、离页停靠与跨设备接续），纯组合 Props；**阶段 4 规范与样张已定稿锁定（`#P1–#P4 = AAAA`，见 [patterns/README.md](patterns/README.md)），`FE-W1d` 已在 `packages/ui/src/patterns/` 真实落地 15 个公开导出组件并接入 Studio 交互实验室** | 读取应用路由/Store、直接订阅 WS/SSE 或执行持久化 |
| `application` | 消费者壳层（`apps/web` 与未来桌面薄壳），负责路由、daemon HTTP/WS/SSE 传输、`@silan/contracts` 浏览器安全契约适配、纯 TS 状态对账与状态编排（**Web 核心前端 `FE-W2 + FE-W3a + FE-W3b @ ef6eecf` 100% 合入，R2 `APPROVE` 0/0/0：`80/80` PASS〔`46+24+2+4+4`〕+ `test:e2e:g2` PASS，`.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、`0 chunk warnings`；待单次真云模型冒烟与 Lev 切流及可选 `FE-W3c` 桌面薄壳**）；**仅消费共享 UI 公开出口，禁止直连低层 `primitives`**（缺口先封装进 `components` / `ai` / `patterns` 再导出；一次性页面直接组合这些公开层，不另造透传壳） | 将业务状态/I/O 下沉进 `packages/ui`，或在 UI 层手工维护漂移的第二套后端契约 |

**前后端协作铁律**：前后端只通过后端接口与 `packages/contracts` **共享系统事实**；由 `application` 层完成协议适配、事件同步与动作派发；共享 UI 六层（`foundation`–`patterns`）**只管呈现与局部交互，不管业务 I/O、不持有权限真相、不做业务决策**。

---

## 3. 用真实案例校验七层边界

以下用 Silan 核心旅程（[J1–J4](../product/JOURNEYS.md)）说明七层协作与不可妥协的工程语义：

1. **可替换性（组件库、视觉皮肤与后端执行器）**
   - 底层无障碍交互细节隔离在 `primitives`，语义视觉角色隔离在 `foundation`；未来更换无头原语、富文本编辑器或经 Lev 批准切换视觉主题时，无需重写 `ai`、`patterns` 与 `application` 的业务流程。同样，后端在 `S2` / `Pi` / `Codex` 间切换执行器时，只要 `application` 将统一事实映射为相同 Props，通用 UI 零改动。
2. **一次与持续授权（编辑冬季刊 `J2` / 店主报价单 `J3`）**
   - 后端依据真实 `WorkspaceGrant` 判断本次是未托付的单次改稿，还是明确表达后的持续目录托付（显式 `until_revoked` 或优先的有限期 `finite`，绝不因缺字段或历史点击隐式升级）。`application` 拉取后端提案并提交 `/resume`；`ai` 确认卡只如实渲染 Props 传入的主体、目录范围、显式期限说明、预算/撤权提示与操作回调——**卡片本身不计算授权资格，也不得在单次确认中诱导长期授权**。
3. **人工接管与手改后重读（编辑改「周五打样」为「周一打样」`J2` / Lev 修订决策稿 `J1`）**
   - 对话回执（`ai`）只暴露「打开原件」回调插槽；`application` 路由至同一份原笔记并在 `patterns` 中呈现编辑与冲突态；用户手改保存经 `application` 带 `baseRevision` 提交后端，保护人工段落与相邻 `surface` 块；重新委托后，`application` 依后端 `note.updated` 与真实模型读回结果更新界面，**通用 UI 绝不凭本地草稿假装智能体已重读新版本**。
4. **未知结果与诚实回执（派发断连 `OutcomeUnknown` / 部分回滚 / `continueRun: false` / 重启 `interrupted`）**
   - 后端分别给出「已发生动作」「剩余任务」「`replayForbidden` / `unknownEffectIds`」等事实；`application` 禁止把它们压缩成单一布尔成功态；`ai` 回执组件按两行如实分开呈现「已落盘动作」与「后续任务/未知结果」，在结果未知时禁用盲目重放按钮，并保留撤回与人工接手入口，**绝不把未续跑、失败、再暂停或未知结果收折为「已完成」**。
5. **可访问性与语义 Token（键盘、动效与静音可读）**
   - 确认卡、接管按钮与冲突处置的键盘可达、焦点归还与 ARIA 通知归 `primitives`；组件状态色与表面层级只引用 `foundation` 语义 Token（如待确认提醒、已验证终态、未完成中断），不写死具体色值，从而在保留未来视觉探索自由的同时，确保明暗对比、宿主 `60–240Hz` `requestAnimationFrame`、`prefers-reduced-motion` 降级与**完全静音下决定和回执清晰可读**。

---

## 4. 先例依据与 Build vs. Adopt（第一批）

**先例借鉴（仅吸收架构思想，零源码复制、零提前绑定厂商库）**：

| 先例 | 吸收的架构思想 | Silan 的落地边界 |
| :--- | :--- | :--- |
| **LobeHub** | 单包多出口（`packages/ui`）+ 业务状态与编排留在 `apps/web` | 保持深模块与低总维护成本，避免多包发版样板与业务下沉 |
| **React Spectrum** | 独立的无障碍交互原语层（`primitives`） | 把焦点、键盘与 ARIA 行为从业务组件与视觉皮肤中彻底分离 |
| **Fluent UI** | 插槽化组合（Slots） | 替代 20-prop 透传壳，让 `components` / `ai` / `patterns` 可清晰扩展 |
| **Carbon** | 语义 Token 体系（`foundation`） | 以语义意图解耦具体视觉方案，为 Lev 后续视觉探索留白 |
| **Storybook** | 清单驱动发现与示例驱动文档 | 未来 Studio 与 API 文档由真实导出与可运行示例产生，杜绝口头造 API |

**Build vs. Adopt（Gate v2 + 前端技术栈 `AAAAA` 已锁定并落地 `FE-W1`）**：

| 需求 | 决策 | 依据与边界 |
| :--- | :--- | :--- |
| 清单校验、文件扫描与测试运行 | **Adopt**：现有 Node.js ≥ 24 内置 `node:test`、`node:fs`、`JSON` + `vitest`（`packages/ui`） | 复用根 `npm test` 与 CI `verify-frontend` |
| TS/TSX AST 导出与七层静态导入解析 | **Adopt（仅根 `devDependencies`）**：`oxc-parser`（MIT） | 零 TypeScript 7 不稳定内部 API 依赖；一次解析同时校验真实公开导出、确定性示例 I/O、七层静态导入图与 JSX 内联样式 |
| CSS AST 防硬编码漂移与 Token 提取 | **Adopt（仅根 `devDependencies`）**：`postcss`（MIT） | 纯 MIT CSS AST 解析，精准拦截硬编码颜色、圆角、`backdrop-filter: blur(...)`、`vh/dvh/svh/lvh` 与越界字重 |
| Silan 七层契约、清单生成器与 Gate v2 规则 | **Build**：`scripts/generate-ui-manifest.ts` + `docs/design/ui-manifest.json`（v2）+ `tests/design-system.test.ts` | 属 Silan 专属架构不变量，复用现有 `tests/boundary.test.ts`（`BOUNDARY-UI`）与 `tests/brand-boundary.test.ts`（`BOUNDARY-5` / `BOUNDARY-FRONTEND-RESET`），不重复造门禁 |
| 前端运行时 UI 原语、样式工程、懒加载画布与 Studio（Web 核心前端 `FE-W1`–`FE-W3b @ ef6eecf` 100% 合入 · 锁定 `AAAAA`） | **Adopt（经 `primitives` 薄端口与按需懒加载分包）**：React 19 + 原生 CSS Variables / CSS Modules / `@layer` + `@base-ui/react`（MIT）+ `lucide-react`（ISC）+ 按需 `motion`（MIT）+ 懒加载 `@xyflow/react@13.1.0`（MIT，仅 `apps/web` 按需分包）+ Vite 8 轻量 `apps/ui-docs` Studio + `apps/web` React 19 / Vite 8 / Vitest 全功能 Web 客户端 | 零 Tailwind 绑定、零 Storybook 重量级构建链；`packages/ui` 全 6 层 232 Tokens / 50 真实组件（`65/65 PASS`），`apps/web` 合入 `FE-W2 + FE-W3a + FE-W3b @ ef6eecf`（**`80/80` PASS**：`46+24+2+4+4` + `test:e2e:g2` PASS，构建输出 `.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、非画布首屏 `0 KB`、`manifest.webmanifest` 生成、`0 chunk warnings`，不覆盖 `apps/web/dist/`），`apps/ui-docs` Studio `0 chunk warnings`，根目录 `532/532` PASS |

---

## 5. AI 必查步骤、登记/扩展流程与禁止项

### AI 必查步骤（涉及任何前端、界面或设计资产前必须按序执行）

1. **先查清单**：读取 `docs/design/ui-manifest.json`（`schemaVersion: 2`），核对 `assets`（6）、`tokens`（232）、`components`（50）、`layers` 允许依赖、`primitivesAdapterPackages` 与 `cssPolicy`。
2. **核对真实导出与示例**：确认目标能力是否已在 `@silan/ui` 公开出口与 `apps/ui-docs` Studio 具备真实导出和确定性示例（`foundation`/`brand`/`primitives`/`components`/`ai`/`patterns` 全 6 层 50 个公开导出均已落地，不可导入清单外尚未落盘的导出）。
3. **优先复用**：存在已登记能力时直接复用并遵守 `layers` 单向依赖；`application` 禁止绕过 `components` 直连 `primitives` 或裸导 `primitivesAdapterPackages`（`@base-ui/react`、`lucide-react`、`motion`），由 Gate v2 静态硬禁止，无例外。
4. **缺口先提契约**：确有缺口时，先提出契约（归属层、职责、Props/Slots、无障碍与失败态、对应用户旅程验收），**不直接发明未导出 API**。
5. **通过生成器同步清单并过 Gate v2**：向 `packages/ui`、`apps/web` 或 `apps/ui-docs` 新增或修改公开导出/Token 后，必须运行 `node scripts/generate-ui-manifest.ts` 同步 `docs/design/ui-manifest.json`，并确保 `node scripts/generate-ui-manifest.ts --check`、`node --test tests/design-system.test.ts` 及三端前端包验证全绿；跨阶段进入新层前仍须按 [研发与验收](../DEV_WORKFLOW.md) 完成对应规范、高保真原型评审与 Lev 批准。

### 如何登记复用与扩展（v2+ 组件建设阶段）

- **真实导出驱动登记**：组件必须先在对应层具备真实非 type-only 公开导出（`packages/ui/src/<layer>/index.ts`）与零 I/O 确定性示例（同层或 Studio `*.examples.tsx`），再由 `scripts/generate-ui-manifest.ts` 自动生成 `docs/design/ui-manifest.json`，禁止手写脱离代码的清单项。
- **不向核心写死行业流程**：保持 `foundation`–`patterns` 领域中立，写作者、店主、开发者等专业流程通过空间配方与模板组合呈现（遵循 [AGENTS.md](../../AGENTS.md)）。

### 明确禁止项

- 禁止在清单或代码中伪造不存在的组件名、导出路径、type-only 假导出或运行时入口。
- 禁止照抄已退役的 `fd0f6d0` 旧前端组件、CSS Token、色板、旧原型或旧 `@silan/ui` 分类规范。
- 禁止向 `packages/ui`、`apps/web`、`apps/ui-docs` 混入未授权目录、未授权扩展名（仅允许 `.ts`/`.tsx`/`.css` 与白名单包根文件、已登记 Logo）或软链。
- 禁止在 `packages/ui` 六层内引入应用 Store、daemon 客户端、权限裁决、`node:*` 内置模块、网络/存储 I/O（`fetch`/`WebSocket`/`EventSource`/`localStorage` 等）或反向/跨层依赖；禁止 `application` 绕过 `components` 直连 `primitives` 或裸导 `@base-ui/react`；禁止在 Studio（`apps/ui-docs`）或确定性示例接入真实业务状态或 daemon/网络 I/O。
- 禁止在非 `foundation/tokens.css` 样式中硬编码颜色值、圆角像素（除 `0`/`50%`/`9999px`）、`backdrop-filter: blur(...)`、`filter: blur(...)`、`vh/dvh/svh/lvh` 或越界字重（`100/200/300/800/900`）。
- 禁止将未运行的构建或尚未存在的组件渲染测试报告为通过。

---

## 6. 机器门禁与人工评审分界

文档只描述**真实可执行**的自动化检查，明确区分机器守住的底线与必须由人裁决的品质：

| 类别 | 检查项 | 真实执行方式 / 责任人 |
| :--- | :--- | :--- |
| **机器门禁（真实执行 · Gate v2 运行于 `FE-W1` + `FE-W2` + `FE-W3a` + `FE-W3b` 真实代码）** | 清单结构（`schemaVersion: 2`）与零手工漂移锁、6 个真实 Logo 资产字节完整性、真实 `tokens = 232` 与 `components = 50` 核验、`oxc-parser` 真实公开导出与确定性示例（零 daemon/网络/存储 I/O）双向校验、七层单向静态导入图（含禁 `application → primitives`、禁跨层裸导 `@base-ui/react`/`lucide-react`/`motion`、禁 `packages/ui` 逆向/`node:*`/I/O、禁 Studio 业务状态/I/O）、`postcss` CSS AST 与 JSX 内联样式防硬编码漂移（颜色/圆角/`backdrop-filter: blur`/`vh`/`font-weight`/幽灵 Token）、目录/扩展名/软链白名单与品牌术语卫生 | `node scripts/generate-ui-manifest.ts --check` 与 `node --test tests/design-system.test.ts`（已由根 `npm test` 及 CI `verify` job 自动执行）；前端三端（`packages/ui`、`apps/web`、`apps/ui-docs`）typecheck/test/build 由 CI `verify-frontend` 自动执行 |
| **机器门禁（复用既有）** | 文档入口与本地链接/锚点、`FEATURE_MAP.md` 完整性 | `node --test tests/documentation.test.ts` |
| **机器门禁（复用既有）** | 活跃文档/SVG 品牌禁词（`BOUNDARY-5`）、6 个保留 Logo 独立零依赖完整与退役前端资产边界（`BOUNDARY-FRONTEND-RESET`） | `node --test tests/brand-boundary.test.ts` |
| **机器门禁（复用既有）** | 四环单向依赖与未来 `packages/ui/src` 纯 UI 零应用状态/I/O（`BOUNDARY-1..4`、`BOUNDARY-UI`、`BOUNDARY-ROUTE-NO-SQL`） | `npm run test:boundary`（即 [tests/boundary.test.ts](../../tests/boundary.test.ts)） |
| **人工与独立评审（机器不可替代）** | 视觉审美、排版材质、信息密度、品牌辨识度与明暗/多宽（`1280/728/390`）实机观感 | 独立视觉评审 + **Lev 最终批准**（生产视觉前必经原型评审） |
| **人工与独立评审（机器不可替代）** | 真实任务交接流畅度（回执→原笔记→手改→重读、一次与持续托付清晰度、失败与未知结果接管）、不可逆契约与发布决策 | 独立交互/黑盒 QA 复核 + **Lev 决策** |

---

## 7. 验证方式与下一步

### 当前可执行验证命令（仓库根目录）

```bash
# 文档与品牌/退役资产门禁
node --test tests/documentation.test.ts tests/brand-boundary.test.ts

# 架构四环与 BOUNDARY-UI 门禁
npm run test:boundary

# 设计系统清单零漂移与 Gate v2 门禁（已运行于真实 FE-W1 代码，由根 npm test 与 CI 自动执行）
node scripts/generate-ui-manifest.ts --check
node --test tests/design-system.test.ts

# 后端、门禁脚本与浏览器安全共享契约类型检查
npx tsc --noEmit
npm run typecheck:contracts-browser

# 前端三端包独立验证（CI verify-frontend 同步自动执行）
npm --prefix packages/ui run typecheck && npm --prefix packages/ui test
npm --prefix apps/web run typecheck && npm --prefix apps/web test && npm --prefix apps/web run build
npm --prefix apps/ui-docs run typecheck && npm --prefix apps/ui-docs run build
```

> **诚实边界**：截至 `origin/main @ ef6eecf`，**设计 5/5 全阶段 + 后端全四波（`G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432`，CI `#51795043456` 绿，Ring-0/1 零行改动）+ Web 核心前端 100%（`FE-W1a/b/c/d + FE-W2a/b + FE-W3a + FE-W3b @ ef6eecf`，R2 独立对抗终审 `APPROVE` 0/0/0）已全部实装合入**：Gate v2（`oxc-parser` + `postcss` AST）正式覆盖全 7 层真实代码——`packages/ui` 全 6 层（`assets = 6`、`tokens = 232`、`components = 50`，Vitest **`65/65 PASS`**）、`apps/web` 全功能 Web 客户端（**`80/80 PASS`**：`46/46 + 24/24 + 2/2 + 4/4 + 4/4` + `test:e2e:g2` PASS，`vite build` 隔离输出 `.silan/dist-next/` 首屏 `index` **`282.51 kB`**、`xyflow-canvas-vendor` `246.44 kB` 独立懒加载、非画布首屏 `0 KB`、`manifest.webmanifest` 自动生成、**`0 chunk warnings`**）、`apps/ui-docs` Studio（**`0 chunk warnings`**）及根目录 `npm test`（**`532/532`** + 三套评测基准 PASS `NFR=0`）全绿；但 **单次真实云端模型冒烟（待配 LLM Key）**、macOS Retina/120Hz、B3 双真机跨网中继、真实邮件/付款通道、Android `silan-ime` M5 真机配对、14 天日常自用与 Lev 切流决策尚未执行，既有线上 staging `:4731`、`apps/web/dist/`（`fd0f6d0`）、`/home/ubuntu/.silan-data` 与生产默认开关（`legacy_trust_cell` / `enableDetachedRuns=false`）原样保留——真模型/真机日用与线上正式切流**不得报绿**。

### 下一步（按建设节奏推进）

1. **单次真实云端模型冒烟与 Lev 正式切流决策**：配置 LLM Key 在隔离环境完成 1 次真实云端模型全链路冒烟，结合真实体验复核由 Lev 决定何时将 `.silan/dist-next/` 正式切流至线上 staging/生产（`apps/web/dist/`、`:4731`）及是否启用默认策略切换（`legacy_trust_cell` / `enableDetachedRuns=false`）。
2. **可选下一波 `FE-W3c` · `v0.6` Electron 超薄桌面壳**：落地 `<= 300 LOC` Electron 桌面薄壳（复用同一 Web 构建 + 托管本地 Daemon + 系统托盘与全局呼出）。
3. **跨设备与真机实测闭环（`v0.6` 14 天日用出口）**：在 macOS Retina/120Hz、B3 双物理真机跨网中继、真实邮件/付款通道与 Android `silan-ime` M5 真机配对上完成端到端实测，并进入连续 14 天日常自用。

---

## 8. 建设节奏（2026-12-24 确立，2026-12-25 校准）

参照成熟设计系统（Material、Fluent、Carbon、Primer、Apple HIG）的生长顺序：**先基础，再组件，再模式，最后页面**。

**方法（Lev，2026-12-24/25）**：不靠一次生成拉高质感，也**不在基础阶段提前做整页界面原型**。每一步先由主导设计师从有品位的成熟产品收集真实最新截图，前端专家一比一复刻、校准渲染，再融合其设计元素并适度提升，形成 Silan 自己的取值。每一步产出一份规范文档和仅验证当前层的离线样张，由 Lev 确认后再进入下一步；上一步未确认，下一步不开工。

**四区定向对标与红线（Lev，2026-12-25，适用于后续阶段 `1b–5`）**：
- **左侧边栏**：沿用 Apple 原生 / Dia / Arc 方向（不套用 Codex 工业灰）。
- **中间对话流**（正文、工具调用、思考链、审批卡、Prompt Bar）：对标最新版 Codex / ChatGPT。
- **右侧边栏 / 成果区**：对标最新版 Craft（取卡片层次、页签与留白，不引入暖米营销壁纸）。
- **弹出卡片与「正在干什么」实时状态**：对标最新版 Manus。
- **视觉红线**：弃用泛黄暖纸与复古大地色；禁用普通 CSS `backdrop-filter: blur()` 冒充 Apple Liquid Glass；不在正文用彩色竖线或色块标注归属；95% 以上保持冷润矿物中性色，单品牌色霁青蓝严守少量单焦点。

| 阶段 | 步骤 | 产出 | 状态 |
| :--- | :--- | :--- | :--- |
| 0 · 基础总览 | 9 项基础决定与前期视觉探索 | [对标评审（已归档）](../archive/research/foundation-specimen-critique.md)、[旧视觉方向调研（已归档）](../archive/research/visual-direction-references.md)；早期样张与两版颜色探索已[归档](../archive/README.md) | 已归档，由阶段 `1a` 接替 |
| 1a · 颜色与字体 | 只确定颜色、字体及其渲染质感（已移除过早的三栏界面原型） | [颜色规范](foundations/color.md)、[字体规范](foundations/typography.md) + 纯色板字阶样张 [foundations-type-color.html](prototypes/foundations-type-color.html) | **已锁定核心决策（Lev：B / B / A）** |
| 1b · 其余基础（已定稿） | ③ 间距与布局栅格、④ 形状与层次、⑤ 图标、⑥ 动效、⑦ 文案与语气 | [间距与布局栅格](foundations/spacing-layout.md)、[形状、圆角与层次](foundations/shape-elevation.md)、[图标体系](foundations/iconography.md) + [foundations-layout-shape-icons.html](prototypes/foundations-layout-shape-icons.html)；[动效规范](foundations/motion.md)、[文案与语气](foundations/voice-copy.md) + [foundations-motion-copy.html](prototypes/foundations-motion-copy.html) | **已全部定稿锁定（Lev：前三项 A/A/A/A，后两项 `#5–#7 = A/A/A`：取消离页汇报 450 字机械上限、强化审批卡四级时间/有效期区分；未来 Lucide 与按需 `motion` 暂不装依赖）** |
| 2 · 基础组件 | 12 组领域中立基础组件规范与样张 + 前端技术栈 Build vs. Adopt 选型（`AAAAA`）+ Gate v2 升级 + `FE-W1b` 代码落地 | [基础组件总纲](components/README.md)、[操作与输入](components/actions-inputs.md)、[浮层、导航与列表](components/overlays-navigation.md) + [components-core.html](prototypes/components-core.html)；代码已落地 `packages/ui`（`brand` 1 + `components` 22，基础期 23 导出）与 `apps/ui-docs` Vite 8 Studio | **已定稿锁定并落地 `FE-W1b`（Lev：组件 `#C1–#C4 = AAAA`，技术栈 `F-D1..F-D5 = AAAAA`，Gate v2 运行态）** |
| 3 · 智能体组件 | 对话流、开源节点时间轴思考/工具进展（模型直出步骤去 14 条硬转译表）、双层指令栏、两行诚实回执与不设上限金字塔汇报、四级时间/有效期确认卡（隐藏日常模型运行费用）、等宽一体 `LiveActivityBar`（预留右侧栏停靠口）、零写死静默源图标插槽与人工接管条 | [智能体组件总纲](ai/README.md)、[对话流、思考工具与指令栏](ai/stream-tools-prompt.md)、[诚实回执、审批卡、实时态与原件接管](ai/receipts-approval-live.md) + [ai-components.html](prototypes/ai-components.html)；代码已落地 `packages/ui/src/ai/`（12 个导出 + `399eae5` 1:1 大厂 P0–P2 精修，合计 `231` Tokens / `35` 组件）与 Studio 全量展示 | **已定稿锁定并落地 `FE-W1c`（Lev：`#A1–#A4 = AAAA`，`d56f724` 全量合入且 Gate G1 正式收官）** |
| 4 · 交互模式 | 人机交接、原件审阅与手改冲突、四级托付与撤回联动、跨设备接续等 | [交互模式总纲](patterns/README.md)、[共写接管与四级托付](patterns/coauthor-delegation.md)、[离页回执与跨设备接续](patterns/detached-cross-device.md) + [patterns-core.html](prototypes/patterns-core.html)；代码已落地 `packages/ui/src/patterns/`（15 个导出、`./patterns` 出口与 `--color-warning-border`，全 6 层合计 `232` Tokens / `50` 组件，`65/65 PASS`）与 Studio 交互实验室 | **已定稿锁定并落地 `FE-W1d`（Lev：`#P1–#P4 = A / A / A / A`，`e110c51` 全量合入，`FE-W1` 四轨全部收官）** |
| 5 · 页面 | 首个完整主窗口与 Meta Muse 双端同构融合（左 Apple/Dia + `48px` 极细 5-Tab 轨 / `216px` 列表 / 移动 5-Tab 同构 + 中 Codex 双密度与单行胶囊底栏 + Manus 底栏停靠右侧 + 右 Craft 3.7.4 五类多内容工作台） | [页面总纲](pages/README.md)、[主窗口三栏与底栏实况联动](pages/main-workbench.md)、[上下文浮窗与右侧多内容工作台](pages/right-workbench-context.md) + [main-workbench.html](prototypes/main-workbench.html)；Web 核心前端 **`FE-W2` + `FE-W3a` + `FE-W3b @ ef6eecf`**（R2 `APPROVE` 0/0/0，覆盖 C1 演化/Today 钉选、懒加载 `@xyflow/react@13.1.0` 无边画布、B3 跨设备待命接力、多模态上传、邮件草稿预览、付款 2PC、升级回退与 Mobile PWA）已 100% 合入 `apps/web`（**`80/80` PASS** + `test:e2e:g2` PASS，`.silan/dist-next/` 首屏 `282.51 kB`、`xyflow-canvas-vendor` `246.44 kB` 独立分包、`0 chunk warnings`） | **设计 5/5 + Web 核心前端 100% 全绿合入（`ef6eecf`，R2 `APPROVE` 0/0/0）；待单次真云模型冒烟、真机实测与 Lev 切流及可选 `FE-W3c` 桌面薄壳** |

**设计 5/5 全阶段 + 后端全四波（`G1 + BE-W1 + BE-W2 + BE-W3 @ 2185432`，CI `#51795043456` 绿，`532/532` PASS，Ring-0/1 零行改动）+ Web 核心前端 100%（`FE-W1a/b/c/d + FE-W2a/b + FE-W3a + FE-W3b @ ef6eecf`，R2 独立对抗终审 `APPROVE` 0/0/0）均已全绿合入 `origin/main`**（`packages/ui` `65/65`、`apps/web` `80/80`〔`46+24+2+4+4`〕+ `test:e2e:g2` PASS + `.silan/dist-next/` 首屏 `282.51 kB` / `xyflow-canvas-vendor` `246.44 kB` 独立懒加载 / `0 chunk warnings`、Studio `0 chunk warnings`、根目录 `npm test` `532/532` 全绿、合并 worktree 全清零）；待单次真云模型冒烟与 Lev 正式切流决策及可选 `v0.6` Electron `<= 300 LOC` 桌面薄壳 `FE-W3c`（线上 staging `apps/web/dist/`、`:4731`、`/home/ubuntu/.silan-data` 与生产默认开关原样保留）。
