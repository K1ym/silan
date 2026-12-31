# Silan Design System · 七层架构与 Gate v2 工程契约

[视觉与交互规范（DESIGN.md）](../../DESIGN.md) · [产品宪章（PRODUCT.md）](../../PRODUCT.md) · [产品方向](../PRODUCT_DIRECTION.md) · [品牌规范](../brand/BRAND_GUIDELINES.md) · [用户旅程](../product/JOURNEYS.md) · [研发与验收](../DEV_WORKFLOW.md) · [架构取舍](../architecture/ARCHITECTURE.md)

> **单一职责说明**：
> - **视觉材质、色彩、字阶、光学阴影、Apple HIG 控制层磨砂规则与 G1–G5 四视口交互契约** 唯一维护在根目录 [`DESIGN.md`](../../DESIGN.md)。
> - **产品信息架构、核心三对象与反后台膨胀（Anti-Bloat）铁律** 唯一维护在根目录 [`PRODUCT.md`](../../PRODUCT.md)。
> - **本文档** 仅定义前端七层逻辑架构边界、机器真源 [`docs/design/ui-manifest.json`](ui-manifest.json) 与 Gate v2 静态工程门禁。历史草案与离线 HTML 样张已从工作树彻底清除。

---

## 1. 单一机器真源：`docs/design/ui-manifest.json`（`schemaVersion: 2`）

[`docs/design/ui-manifest.json`](ui-manifest.json) 是设计系统机器可校验契约的**唯一真源**，由 [`scripts/generate-ui-manifest.ts`](../../scripts/generate-ui-manifest.ts) 基于 `oxc-parser` 与 `postcss` AST 确定性生成并经 `--check` 校验零手工漂移：

- `schemaVersion: 2`：清单版本。
- `generator`：`"scripts/generate-ui-manifest.ts"`。
- `layers`：七个逻辑层（`foundation` → `brand` / `primitives` → `components` → `ai` → `patterns` → `application`）允许直接依赖矩阵。
- `primitivesAdapterPackages` / 允许的 MIT/Apache-2.0 组件底座：底层无头原语与成熟开源组件统一封装在 `packages/ui` 内（`@base-ui/react`、`Tiptap v3`、`@xyflow/react` 封装于 `InfiniteCanvas` 端口、`boopface`、`konsta`、`Streamdown/Shiki`、`react-day-picker`、`@tanstack/react-table`、`lucide-react`、按需 `motion`），严禁 `@radix-ui/*` 与 `Vercel AI Elements`。
- `cssPolicy`：CSS AST 与 JSX `className`/内联样式卫生策略——`packages/ui/src/foundation/tokens.css` 为色彩、阴影与语义玻璃滤镜唯一真源；业务组件禁止硬编码裸色值、裸 `backdrop-filter: blur(40px)`、`filter: blur(...)`、`100vh/dvh/svh/lvh` 及越界字重（`100/200/300/800/900`）。
- `assets`：6 个冻结的 Ring-0 Canon C-B 独立静态 Logo 资产（[silan-logo-cobalt.svg](../../packages/ui/logo/silan-logo-cobalt.svg)、[silan-logo-quarter-glass.svg](../../packages/ui/logo/silan-logo-quarter-glass.svg)、[silan-logo-mono.svg](../../packages/ui/logo/silan-logo-mono.svg)、[favicon.svg](../../apps/web/public/favicon.svg)、[favicon.ico](../../apps/web/public/favicon.ico)、[apple-touch-icon.png](../../apps/web/public/apple-touch-icon.png)）。
- `tokens` & `components`：从 `tokens.css` 与 `packages/ui/src/{brand,components,ai,patterns}/index.ts` 自动提取的真实 CSS 自定义属性与公开运行时导出（含零 I/O 确定性示例校验）。

---

## 2. 七层职责边界与前后端铁律

| 逻辑层 | 落点 | 职责边界 | 严禁越界 |
| :--- | :--- | :--- | :--- |
| `foundation` | `packages/ui/src/foundation/` | 语义 Token（`tokens.css`）与 Tailwind v4 主题映射（`tailwind-theme.css`）、字体声明、VSync 与无障碍降级规则 | 依赖上层组件、混入业务概念或在 `tailwind-theme.css` 硬写裸色值 |
| `brand` | `packages/ui/src/brand/` | 冻结的 Canon C-B 四分之一勿忘我徽标组件 `SilanLogo` | 引入应用状态、业务 I/O 或改变 Ring-0 几何裁剪 |
| `primitives` | `packages/ui/src/primitives/` | 底层无障碍焦点、浮层定位、ARIA 与动效薄端口 | 渗入业务词表或网络/存储访问 |
| `components` | `packages/ui/src/components/` | 领域中立通用组件（按钮、卡片、编辑器、表单、检查器、命令面板、模型密钥卡、移动端拇指坞等） | 持有全局 Store、调用 `fetch`/`WebSocket`/`localStorage` 或决定业务流转 |
| `ai` | `packages/ui/src/ai/` | 智能体原生交互组件（对话流、静默工具轨迹、内嵌确认条、两行诚实回执、无红绿代码条纹共写合并条、渐进确认队列、浮动提问胶囊） | 自行裁决授权资格、隐式升级长期权限或伪造已完成态 |
| `patterns` | `packages/ui/src/patterns/` | 跨组件组合模式（共写冲突面板、四分控制边界、离页回执与跨设备接续） | 直接读写应用路由/Store 或发起后台请求 |
| `application` | `apps/web/src/` | 生产 Web 客户端壳层：Daemon HTTP/WS/SSE 传输、`@silan/contracts` 适配、`ThreadStateLedger` 9 规则对账与页面组合 | 将业务 I/O 下沉进 `packages/ui`、绕过公开出口直连 `primitives` 或手工维护漂移契约 |

**零 I/O 确定性示例校验**：`packages/ui/src/{brand,components,ai,patterns}/**/*.examples.tsx` 为每个导出组件提供零 I/O 确定性样例并受 Gate v2 静态守卫；独立双语营销官网位于 `apps/website/`（独立依赖与构建，不在 `apps/web` Gate v2 白名单内）。

---

## 3. AI 必查步骤与自动化验证命令

修改任何前端、组件或设计资产前必须依次执行：

1. 阅读 [`DESIGN.md`](../../DESIGN.md)、[`PRODUCT.md`](../../PRODUCT.md) 与 [`docs/design/ui-manifest.json`](ui-manifest.json)，优先复用已导出原语。
2. 新增或更新 `packages/ui` 公开导出或 `tokens.css` 后，运行 `node scripts/generate-ui-manifest.ts` 同步清单。
3. 执行全套静态门禁、单测、构建与四视口（`1440×900`、`820×1180`、`700×1120`、`390×844`）验证：

```bash
# 文档链接、品牌术语与架构四环边界门禁
node --test tests/documentation.test.ts tests/brand-boundary.test.ts
npm run test:boundary

# 设计系统清单零漂移与 Gate v2 AST/CSS 门禁
node scripts/generate-ui-manifest.ts --check
node --test tests/design-system.test.ts

# 共享契约浏览器安全检查与前端包验证
npm run typecheck:contracts-browser
npm --prefix packages/ui run typecheck && npm --prefix packages/ui test
npm --prefix apps/web run typecheck && npm --prefix apps/web test && npm --prefix apps/web run build
npm --prefix apps/website run typecheck
```
