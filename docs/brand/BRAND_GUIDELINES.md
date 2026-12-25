# Silan Brand Guidelines

> **Silan，暂且这么叫你。** — _Silan, as I will call you for now._

> **现行范围（2026-12-24，Lev 指示）**：前端从零重来，品牌规范只保留两项仍然有效的约束：**Logo 几何**（§2）与**产品用语和文案**（§5）。旧的配色、字体、材质、动效、图标、音效、空状态插画与 Logo 视觉叙事已[归档](../archive/brand/BRAND_GUIDELINES-fd0f6d0-visual.md)，不再约束新设计。新视觉由[设计系统](../design/DESIGN_SYSTEM.md)按语义 Token 重新确定，决定权在 Lev。
>
> 保留的 6 个独立 Logo 文件：[silan-logo-cobalt.svg](../../packages/ui/logo/silan-logo-cobalt.svg) · [silan-logo-quarter-glass.svg](../../packages/ui/logo/silan-logo-quarter-glass.svg) · [silan-logo-mono.svg](../../packages/ui/logo/silan-logo-mono.svg) · [favicon.svg](../../apps/web/public/favicon.svg) · [favicon.ico](../../apps/web/public/favicon.ico) · [apple-touch-icon.png](../../apps/web/public/apple-touch-icon.png)

---

## 2. Brand Architecture: Ring-0 Invariants × Ring-2 Variants

Logo 几何是唯一冻结的视觉约束（Ring-0）；颜色、明暗、尺寸细节与材质属于可变层（Ring-2），由新设计系统重新确定，前提是几何不变形。

### Ring-0 Brand Invariants (NEVER Change)

Icons, favicons, lockups, tray marks and motion follow **Canon C-B (Exact Twin-Circle Cordate)**. Standalone Logo assets are retained; the legacy React wrapper ([`SilanLogo.tsx`, `fd0f6d0` retired](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/SilanLogo.tsx)) has been retired from the working tree.

| Parameter | Exact Invariant | Notes |
| --- | --- | --- |
| Master Canvas | `1024 × 1024`, squircle `rx = 225.28` (`22%`) | Apple/desktop squircle harmony |
| Corner Anchor | `(896, 896)` = exact `7/8` (`87.5%`) | Fixed `12.5%` bottom-right margin |
| Petal Span | `576` = exact `9/16` (`56.25%`) | Exact breathing balance |
| Flower Eye Cutout | `r_eye = 1 / φ³ = 0.236068` (`135.98px`) | Golden ratio cube |
| Symmetry Step | `-72°` (`360° / 5`) | Exact 5-fold rotation around `(896, 896)` |
| Twin-Circle Crown | `r_L = 0.295`, centers `±0.205`, `y_L = 0.705`, saddle `r_S = 0.200` | Pure tangent circles + straight origin tangents; zero hand-drawn splines |
| Overlap Topology | Vertical petal (`0°`) always rests delicately over side petal (`-72°`) | Constant shared optical overlap lens |
| Strict Crop Rule | Top-left quadrant (`x ≤ 896, y ≤ 896`) only | **Never expose the full 5-petal flower** |

---

## 5. Product Terminology, Voice & Copy Discipline

- **One name, two responsibilities.** In the [product direction](../PRODUCT_DIRECTION.md), Silan names the system that keeps the record of work and the native agent who works with you. The system reports what happened. She explains why it matters and suggests what to do next. Deployment choices belong in settings.
- **Voice and persona.** “Silan，暂且这么叫你。” The initial voice uses 她 / she. Leave room for people to shape how Silan speaks with them. Aim for **有理解力、有主见、有分寸**. Give the writer space, challenge a shaky assumption and speak up when a deadline changes.
- **System UI copy**. Interface chrome, labels, receipts, permissions, and status copy stay calm, adult, factual, and dependable, matching modern macOS / Notion / Linear restraint. Avoid translation-ese ("活笔记"), theatrical jargon ("剧本"), workplace slang ("拍板"), overly colloquial filler ("做完了 / 没做成"), fake urgency, and gamified praise. Keep recorded system facts distinct from agent suggestions and unshipped capabilities.
- **Silan's voice.** Use 我 / 你 (`I` / `you`). Cite sources, acknowledge corrections and distinguish a suggestion from an action. Never invent a shared history, a completed action or a physical sensation. Be honest about being an AI. A change of persona confers no additional permissions.

For a partially completed task, a system receipt might read “两篇稿件已更新，核对说明尚未完成。” Silan may add “我看到了你改的打样日期，核对时会用周一。” Use the second sentence only after she has read the saved change.

### Canonical Product Terminology

| Legacy / Avoid | Canonical 中文 | Canonical English | Notes |
| --- | --- | --- | --- |
| ~~活笔记 / 活对象~~ | **动态笔记** | Dynamic Note | Co-editable notes evolving continuously with context |
| ~~待拍板~~ | **待确认** | Needs Confirmation | Calm pause before irreversible actions |
| ~~实名溯源~~ | **记忆引用** | Memory Citation | Transparent per-turn memory attribution |
| ~~隐私掌控~~ | **隐私与权限** | Privacy & Access | Clear visibility & instant revoke without heavy tone |
| ~~分身委派~~ | **协作者 / 代理** | Agents | Lightweight delegated specialists (`F-05.04`) |
| ~~剧本~~ | **流程** | Playbook | Repeatable multi-step workflows (avoid theatrical wording) |
| ~~擦除~~ | **彻底遗忘** | Forget | Ring-0 cryptographic erasure |
| ~~旁注提醒~~ | **边注** | Margin Note | Quiet, non-intrusive edge annotations |
| ~~多 AI 中继~~ | **模型路由** | Model Routing | Neutral provider & model orchestration |
| ~~被欠着 / 我欠别人 / 别人欠我~~ | **我来跟进 / 对方跟进** | My Follow-ups / Awaiting Others | Neutral, calm bidirectional commitment labels (zero debt or legal tone) |

### Live Execution Status Copy

| State | 中文 | English |
| --- | --- | --- |
| `thinking` | 思考中 | Thinking |
| `working` | 处理中 | Running |
| `waiting` | 等待确认 | Waiting |
| `done` | 已完成 | Done |
| `error` | 未完成 | Interrupted |
