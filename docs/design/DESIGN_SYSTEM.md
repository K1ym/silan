# Silan Design System · 架构、分层与 AI 工程约束

[产品方向](../PRODUCT_DIRECTION.md) · [品牌规范](../brand/BRAND_GUIDELINES.md) · [用户旅程](../product/JOURNEYS.md) · [研发与验收](../DEV_WORKFLOW.md) · [架构取舍](../architecture/ARCHITECTURE.md)

> **当前阶段：代码门禁 v2 已就绪 + 设计基础阶段 `1a + 1b` 全部 7 项已定稿锁定（2026-12-25），工作树仍维持 6 Logo / `components: []` 零组件现实**
>
> - **机器门禁与架构底座（v2 已就绪）**：七层逻辑架构、本规范文档、AI 工程约束、单一清单生成器与校验器（`scripts/generate-ui-manifest.ts` + `docs/design/ui-manifest.json` `schemaVersion: 2` + `tests/design-system.test.ts`，由根 `npm test` 自动执行）。采用纯 MIT 开发依赖 `oxc-parser`（TS/TSX 真实导出 + 确定性示例 + 七层静态导入图 + JSX 内联样式校验）与 `postcss`（CSS AST 防硬编码漂移校验），零 TypeScript 7 不稳定内部 API 耦合。
> - **当前代码与资产真实状态**：工作树内前端根目录仍仅存在 **6 个独立静态 Logo 文件**，**零运行时 UI 入口、零公共组件（`components: []`）、零 CSS Token 代码（`tokens: []`）、零前端运行时 UI 依赖**。后端、内核、权限与已部署 `fd0f6d0` 均不变。
> - **设计基础已全部定稿锁定（阶段 `1a + 1b` 全部 7 项，2026-12-25 Lev 锁定）**：阶段 `1a` [颜色规范](foundations/color.md)与[字体规范](foundations/typography.md)锁定 **B / B / A**（纯白画布 + 冷润矿物灰、用户消息极淡霁蓝 `#D7EBF8` / `#1D3446`、审批主确认单焦点霁青蓝 `#1D689E` / `#226DA3`，纯色板字阶样张见 [foundations-type-color.html](prototypes/foundations-type-color.html)）；阶段 `1b` 前三项[间距与布局栅格](foundations/spacing-layout.md)、[形状、圆角与层次](foundations/shape-elevation.md)、[图标体系](foundations/iconography.md)及纯基础标尺样张 [foundations-layout-shape-icons.html](prototypes/foundations-layout-shape-icons.html) 锁定 **A / A / A / A**（`240/1fr(max 680)/400px`、同心圆角 `4–20px`、`16px @ 1.50px`、未来图标库方向 Lucide 暂不装依赖）；最后两项[动效规范](foundations/motion.md)与[文案与语气](foundations/voice-copy.md)及样张 [foundations-motion-copy.html](prototypes/foundations-motion-copy.html) 锁定 **`#5–#7 = A / A / A`**（85% 原生 CSS/WAAPI + 按需 `motion` 薄端口暂不装依赖、沉静直达默认零寒暄、取消离页汇报 450 字机械上限、强化审批卡四级时间/有效期区分）。门禁 v2 已就绪（仅根 `devDependencies`，0 运行时 UI 依赖、0 组件），下一步进入**阶段 2 · 基础组件（按已锁定的 Build vs. Adopt 技术栈推进组件规范与实现）**。
> - **决定权归属**：视觉方向、体验品质、不可逆契约与发布决定权由 **Lev** 保留。

---

## 1. 单一机器真源：区分「未来路径约定」与「当前可导入事实」

[`docs/design/ui-manifest.json`](ui-manifest.json) 是设计系统机器可校验契约的**唯一真源**，由 [`scripts/generate-ui-manifest.ts`](../../scripts/generate-ui-manifest.ts) 确定性生成并经 `--check` 校验零手工漂移，包含八个顶层字段：

- `schemaVersion: 2`：清单版本。
- `generator`：清单生成与校验脚本路径（`"scripts/generate-ui-manifest.ts"`）。
- `layers`：七个英文逻辑层名到「允许直接依赖层」数组的映射。**精确的层间允许依赖矩阵只维护在 `docs/design/ui-manifest.json`，本文档不重复抄写第二份真源。**
- `primitivesAdapterPackages`：仅允许在 `packages/ui/src/primitives/**` 薄端口内导入的底层无头/图标/动效适配包白名单（含 `"@base-ui/react"`），严禁 `application`、Studio 或其他共享 UI 层直接裸导。
- `cssPolicy`：CSS AST 防硬编码漂移策略（`foundation/tokens.css` 真源白名单、禁硬编码颜色、禁硬编码圆角、禁 `backdrop-filter: blur(...)` 与 `filter: blur(...)`、禁 `vh/dvh/svh/lvh`、禁越界 `font-weight` `100/200/300/800/900`）。
- `assets`：仓库内真实存在的静态品牌资产路径数组（当前固定为 6 个独立 Logo 文件）。
- `tokens`：从 `packages/ui/src/foundation/tokens.css` 自动提取的合法 CSS 自定义属性白名单（当前工作树无前端源码，为 `[]`）。
- `components`：当前真实可导入的公共组件列表（含层属、真实源码入口、公开出口、Props/Slots 与确定性示例索引；**当前工作树仍为 0 组件，保持空数组 `[]`**，禁止手工伪造）。

| 类别 | 当前工作树真实状态（门禁 v2 就绪 · 仍零组件） | 未来路径约定（**当前不存在运行时入口，禁止导入**） |
| :--- | :--- | :--- |
| **静态品牌资产** | 已存在且独立可用：[silan-logo-cobalt.svg](../../packages/ui/logo/silan-logo-cobalt.svg) · [silan-logo-quarter-glass.svg](../../packages/ui/logo/silan-logo-quarter-glass.svg) · [silan-logo-mono.svg](../../packages/ui/logo/silan-logo-mono.svg) · [favicon.svg](../../apps/web/public/favicon.svg) · [favicon.ico](../../apps/web/public/favicon.ico) · [apple-touch-icon.png](../../apps/web/public/apple-touch-icon.png) | 继续保持零依赖独立静态资产，遵守 [品牌规范](../brand/BRAND_GUIDELINES.md) §2 Ring-0 Canon C-B 几何不变量 |
| **共享 UI 六层** | **不存在实现，零组件**（空目录不算实现） | 未来统一落在单包多出口 `packages/ui/src/<foundation\|brand\|primitives\|components\|ai\|patterns>/` |
| **应用消费者层** | **不存在前端实现**（已部署 `fd0f6d0` 保持不动） | 未来落在 `apps/web/src/`（应用逻辑不下沉进 `packages/ui`） |
| **旁路文档工作台（Studio）** | **不存在实现** | 未来落在 `apps/ui-docs/src/`；仅作旁路文档消费者展示各层公开契约与确定性示例，**零应用业务接线、零真实 daemon I/O** |

---

## 2. 七层逻辑架构与前后端协作边界

前六层未来共用单一共享包 `packages/ui`（多公开出口），严格单向向下依赖（具体允许边以 `docs/design/ui-manifest.json` 的 `layers` 为准），**允许局部瞬态交互状态**（如悬停、展开、焦点、滚动贴底），**严禁应用全局状态、业务决策、授权真相或业务 I/O**。

| 逻辑层 | 职责边界 | 严禁越界 |
| :--- | :--- | :--- |
| `foundation` | 语义 Token 契约（界面角色、状态语义、间距/圆角/层级尺度、60–240 Hz VSync 与 `prefers-reduced-motion` 动效规则、无障碍对比度与文案/术语约定）；门禁 v2 已就绪（仅根 `devDependencies`，0 运行时 UI 依赖、0 组件），规范层已全部定稿锁定阶段 `1a + 1b` 7 项基础（[颜色](foundations/color.md)/[字体](foundations/typography.md)/[间距](foundations/spacing-layout.md)/[形状](foundations/shape-elevation.md)/[图标](foundations/iconography.md)/[动效](foundations/motion.md)/[文案](foundations/voice-copy.md)） | 依赖上层组件、硬编码业务概念或耦合特定后端字段 |
| `brand` | 冻结的 Ring-0 Canon C-B 勿忘我 Logo 静态资产与未来品牌标识包装，严守 [品牌规范](../brand/BRAND_GUIDELINES.md) §2 & §5 | 引入应用状态、业务 I/O 或偏离规范术语 |
| `primitives` | 领域中立的底层无障碍交互原语（焦点陷阱与归还、键盘导航、浮层定位、ARIA 语义、Slot 组合接口），作为成熟无头原语的薄端口 | 渗入 Silan 业务词表、固定视觉皮肤或网络/存储访问 |
| `components` | 领域中立的可复用通用组件（输入、卡片、列表、抽屉、差异对比、状态微标等），消费语义 Token 与插槽 | 直接持有应用 Store、发起请求或决定业务流转 |
| `ai` | 智能体原生交互组件（思考/工具进展、两行诚实回执、一次与持续托付确认卡、中断/未知结果警示、人工接管提示），纯 Props + 回调插槽 | 自行判定授权资格、推断永久期限、发起 `/resume` 或伪造已完成态 |
| `patterns` | 跨组件组合模式（如共写笔记顶栏与人工块/冲突提示组合、回执直达原件布局、空间成果与旁侧对照工作面），纯组合 Props | 读取应用路由/Store、直接订阅 WS/SSE 或执行持久化 |
| `application` | 消费者壳层（未来 `apps/web` 与桌面薄壳），负责路由、daemon HTTP/WS/SSE 传输、`packages/contracts` 类型适配、缓存与状态编排；**仅消费共享 UI 公开出口，禁止直连低层 `primitives`**（缺口先封装进 `components` / `ai` / `patterns` 再导出；一次性页面直接组合这些公开层，不另造透传壳） | 将业务状态/I/O 下沉进 `packages/ui`，或在 UI 层手工维护漂移的第二套后端契约 |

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

**Build vs. Adopt（门禁 v2 升级）**：

| 需求 | 决策 | 依据与边界 |
| :--- | :--- | :--- |
| 清单校验、文件扫描与测试运行 | **Adopt**：现有 Node.js ≥ 24 内置 `node:test`、`node:fs`、`JSON` | 零运行时依赖，复用根 `npm test` |
| TS/TSX AST 导出与七层静态导入解析 | **Adopt（仅根 `devDependencies`）**：`oxc-parser`（MIT） | 零 TypeScript 7 不稳定内部 API 依赖；一次解析同时校验真实公开导出、确定性示例 I/O、七层静态导入图与 JSX 内联样式 |
| CSS AST 防硬编码漂移与 Token 提取 | **Adopt（仅根 `devDependencies`）**：`postcss`（MIT） | 纯 MIT CSS AST 解析，精准拦截硬编码颜色、圆角、`backdrop-filter: blur(...)`、`vh/dvh/svh/lvh` 与越界字重 |
| Silan 七层契约、清单生成器与 Gate v2 规则 | **Build**：`scripts/generate-ui-manifest.ts` + `docs/design/ui-manifest.json`（v2）+ `tests/design-system.test.ts` | 属 Silan 专属架构不变量，复用现有 `tests/boundary.test.ts`（`BOUNDARY-UI`）与 `tests/brand-boundary.test.ts`（`BOUNDARY-5` / `BOUNDARY-FRONTEND-RESET`），不重复造门禁 |
| 前端运行时 UI 原语、样式工程与 Studio 代码 | **门禁 v2 阶段仍保持 0 组件、0 运行时 UI 依赖** | 本分支仅完成门禁 v1 → v2 前置升级；`packages/ui`、`apps/web`、`apps/ui-docs` 仍保持仅 6 个独立 Logo 与 `components: []`，待进入阶段 2 组件建设后再按经 Lev 锁定的技术栈落盘 |

---

## 5. AI 必查步骤、登记/扩展流程与禁止项

### AI 必查步骤（涉及任何前端、界面或设计资产前必须按序执行）

1. **先查清单**：读取 `docs/design/ui-manifest.json`，核对 `assets`、`components` 与 `layers` 允许依赖。
2. **核对真实导出与示例**：确认目标能力是否已有真实导出与验证示例（**当前工作树 `components` 仍为 `[]` 且无运行时 UI 源码，不可导入任何尚未落盘的共享 UI 组件**）。
3. **优先复用**：存在已登记能力时直接复用并遵守 `layers` 单向依赖；`application` 禁止绕过 `components` 直连 `primitives` 或裸导 `primitivesAdapterPackages`（如 `@base-ui/react`），由 Gate v2 静态硬禁止，无例外。
4. **缺口先提契约**：确有缺口时，先提出契约（归属层、职责、Props/Slots、无障碍与失败态、对应用户旅程验收），**不直接发明未导出 API**。
5. **通过生成器同步清单并过 Gate v2**：未来向 `packages/ui`、`apps/web` 或 `apps/ui-docs` 落盘组件时，必须通过 `node scripts/generate-ui-manifest.ts` 同步 `docs/design/ui-manifest.json`，并确保 `node scripts/generate-ui-manifest.ts --check` 与 `node --test tests/design-system.test.ts` 全绿；同时仍须按 [研发与验收](../DEV_WORKFLOW.md) 完成组件规范、高保真原型评审与 Lev 批准。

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
| **机器门禁（真实执行 · Gate v2）** | 清单结构（`schemaVersion: 2`）与零手工漂移锁、6 个真实 Logo 资产存在与字节完整性、当前仓库 `components: []` / 零组件现实、`oxc-parser` 真实公开导出与确定性示例（零 daemon/网络/存储 I/O）双向校验、七层单向静态导入图（含禁 `application → primitives`/`@base-ui/react`、禁 `packages/ui` 逆向/`node:*`/I/O、禁 Studio 业务状态/I/O）、`postcss` CSS AST 与 JSX 内联样式防硬编码漂移（颜色/圆角/`backdrop-filter: blur`/`vh`/`font-weight`/幽灵 Token）、目录/扩展名/软链白名单与品牌术语卫生 | `node scripts/generate-ui-manifest.ts --check` 与 `node --test tests/design-system.test.ts`（含真实 `/tmp/` 正反例全套夹具，已由根 `npm test` 及 CI `verify` job 自动执行） |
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

# 设计系统清单零漂移与 Gate v2 门禁（已由根 npm test 与 CI 自动执行）
node scripts/generate-ui-manifest.ts --check
node --test tests/design-system.test.ts

# 后端与门禁脚本类型检查（不含尚未创建的运行时前端）
npx tsc --noEmit
```

> **诚实边界**：Gate v2 的 `oxc-parser`（TS/TSX 静态导入与导出/示例）与 `postcss`（CSS AST 防漂移）引擎均已在真实 `/tmp/` 正反例夹具上实测通过；但当前仓库工作树仍保持 **6 Logo / `components: []` 零组件状态**，尚无前端构建工程与浏览器组件渲染测试——上述缺口在进入阶段 2 组件落地前**不得报绿**。

### 下一步（按建设节奏推进）

1. **第一批独立复核**：已完成（2026-12-24，零阻塞）。
2. **门禁升级（v1 → v2）**：已完成（`scripts/generate-ui-manifest.ts` + `docs/design/ui-manifest.json` `schemaVersion: 2` + `tests/design-system.test.ts` 正反例全套验证；工作树继续保持 6 Logo / `components: []`）。
3. **按第 8 节节奏逐级建设**，不跳级直接设计主窗口或业务页面。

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
| 2 · 基础组件 | 按依赖顺序逐个建设（按钮、输入、选择、菜单、对话框、列表、标签页……），每个含结构、尺寸、全部状态、无障碍与用法；同步推进开源原语/组件库 Build vs. Adopt 选型与门禁 v1 → v2 前置升级 | 组件规范 + 样张 + Build vs. Adopt 选型 + 门禁 v1 → v2 | **下一待启动阶段**（门禁 v2 已就绪，仅根 `devDependencies`，0 运行时 UI 依赖、0 组件，`components: []`） |
| 3 · 智能体组件 | 消息、输入区、思考中、工具进展、确认、成果引用等 | 同上 | 未开始 |
| 4 · 交互模式 | 人机交接、成果审阅与手改、托付与撤回、跨设备接续等 | 模式规范 + 样张 | 未开始 |
| 5 · 页面 | 主窗口与各工作面，由前面各层组合而成 | 页面原型 → 生产实现 | 未开始 |

规范在阶段 1–4 以文档与离线样张形式存在。语义 Token 与组件进入 `packages/ui` 代码前，必须先完成门禁升级与 Build vs. Adopt 选型。
