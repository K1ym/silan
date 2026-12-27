# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Personal users across disciplines — writers, researchers, learners, shop owners, planners, parents, designers, and developers — who carry multi-day, multi-session work across desktop, tablet, foldable screens, and phones. They want one calm, local-first place where they and their native agent share the same ongoing work without learning an enterprise admin platform or managing developer pipelines.

## Product Purpose

Silan is an Agentic OS and the name of its native agent ("Silan，暂且这么叫你"). People and Silan work directly on the same living workpieces: you draft or open an artifact, hand part of it to Silan, step away, return to inspect what actually changed, edit any line yourself, and ask her to continue without repeating context or losing your hand edits.

Success is measured by one concrete test from [docs/PRODUCT_DIRECTION.md](docs/PRODUCT_DIRECTION.md):

> Today, what piece of work did I want to hand to Silan, yet had to take back myself — and at which exact step did it break?

## Positioning

Unlike chat-first AI wrappers (where outputs die inside scrolling message logs) and unlike enterprise SaaS suites (which bolt a chat sidebar onto nested admin forms), Silan puts the **shared work surface** at the center:

1. **Three core objects only**: **Space（空间）** (isolated boundary, materials, and grant scope), **Agent（智能体）** (native Silan plus named collaborators with visible limits), and **Artifact（成果）** (co-editable dynamic notes, mounted files, canvases, playbooks, and runnable personal tools).
2. **Default B scoped autonomy**: After explicit delegation, everyday work inside scope proceeds without modal nag loops; irreversible external commitments, payments, scope expansion, and tainted outbound actions pause calmly in-flow for human confirmation.
3. **System truth vs. agent voice**: The Ring-0 kernel holds truth, versions, grants, budget, and four distinct controls (**停止 Stop / 撤权 Revoke / 撤回 Undo / 彻底遗忘 Forget**). Silan explains why a decision matters and proposes next steps; she never silently expands authority or reports an interrupted/unknown step as completed.

## Operating Context

- **Local-first, multi-device**: Runs locally against the Silan daemon, works offline for reading and editing saved artifacts, and delegates across authorized devices when needed.
- **Minimal Information Architecture (anti-bloat law)**:
  - Primary navigation exposes **only daily high-frequency work surfaces** (Space & Co-Creation, Documents / Artifacts, Today / Follow-ups).
  - Never flatten backend endpoints (374+ daemon routes) into stacked engineering forms or nested card dashboards.
  - Pre-mature `v0.7` / `v1.0` experimental modules (e.g., preference A/B samplers, cross-domain structural analogy labs, graph edge counters) remain **hidden by default** until they pass real daily-use validation.
  - **Single quiet Settings entry**: Model provider & real API Key setup is reachable on the first screen of Settings with zero engineering jargon.
- **Cold-start parity**: Every surface must work cleanly on a real neutral cold start (no `?preview=1` fixture crutch, no empty dead-end walls).

## Capabilities and Constraints

- **Architecture**: Strict 4-ring layering (`Ring-0 Kernel` -> `Ring-1 Orchestration` -> `Ring-1.5 Cognition` -> `Ring-2 Ports & Clients`). Kernel and VM remain zero-dependency and domain-neutral.
- **Frozen Ring-0 Brand Geometry**: Canon C-B quarter forget-me-not mark in `packages/ui/logo/` (`1024×1024`, squircle `22%`, corner anchor `(896,896)`, top-left quadrant crop only — never expose the full 5-petal flower).
- **Canonical Terminology (`docs/brand/BRAND_GUIDELINES.md §5`)**:
  - Use `动态笔记`, `待确认`, `记忆引用`, `隐私与权限`, `协作者 / 代理`, `流程`, `彻底遗忘`, `边注`, `模型路由`, `我来跟进 / 对方跟进`.
  - Status labels: `思考中`, `处理中`, `等待确认`, `已完成`, `未完成`.
  - Zero engineering leaks in user UI (`S2`, `Memory 2.0`, `409`, `入链/出链`, `常青沉淀`, `2 选 1 小样`, `演练`, `模块完好`).
- **Four-Viewport Acceptance Mandate**: Every production surface is verified at `1440×900` (desktop), `820×1180` (tablet), **`700×1120` (foldable gap band, matching `1250×2000` physical foldable viewports)**, and `390×844` (mobile).

## Brand Commitments

- **Personality**: 有理解力、有主见、有分寸（Perceptive, Principled, Measured）.
- **Voice split**: System chrome, receipts, and permission slips are calm, factual, and adult. Silan speaks in `我 / 你` (`I / you`), cites sources, honors human edits, and stays quiet while the user writes.
- **What Silan explicitly refuses to be**:
  - Not a developer control panel or backend route explorer.
  - Not a collage of Claude chat + Craft card + Linear settings pasted inside a cold Tailwind Zinc/shadcn admin shell.
  - Not a marketing SaaS dashboard with metric cards, eyebrow kickers, subtitle manuals, or decorative badges.

## Evidence on Hand

- Product constitution and journeys: [docs/PRODUCT_DIRECTION.md](docs/PRODUCT_DIRECTION.md), [docs/product/JOURNEYS.md](docs/product/JOURNEYS.md), [docs/product/NOW.md](docs/product/NOW.md).
- Brand & terminology canon: [docs/brand/BRAND_GUIDELINES.md](docs/brand/BRAND_GUIDELINES.md).
- Design system architecture and Gate v2 contract: [docs/design/DESIGN_SYSTEM.md](docs/design/DESIGN_SYSTEM.md), [docs/design/ui-manifest.json](docs/design/ui-manifest.json).
- Frozen static logos: [packages/ui/logo/silan-logo-cobalt.svg](packages/ui/logo/silan-logo-cobalt.svg), [packages/ui/logo/silan-logo-quarter-glass.svg](packages/ui/logo/silan-logo-quarter-glass.svg), [packages/ui/logo/silan-logo-mono.svg](packages/ui/logo/silan-logo-mono.svg).
- No fabricated user testimonials, usage metrics, or cloud benchmarks exist; never invent them in UI copy.

## Product Principles

1. **Shared work surface first.** Conversation grows naturally into editable artifacts and recedes when the person is writing or reading.
2. **Direct manipulation with honest handoff.** Every artifact can be opened, edited, saved, and exported offline without digging through chat history.
3. **Calm, proportionate governance.** Scoped work runs smoothly; irreversible boundaries pause with concrete facts (who, scope, duration, effect) and instant undo/revoke clarity.
4. **Universal human clarity.** Domain-neutral primitives built for everyday thinking and making — zero developer chauvinism.
5. **Originality over template collage.** Silan must look and feel like one authored place, never an assembly of generic UI kit boxes.

## Accessibility & Inclusion

- WCAG 2.1 AA contrast across light and dark modes (verified computationally, never guessed).
- Full keyboard navigation, visible focus states, and `prefers-reduced-motion` support.
- Readable typography at every viewport (`>= 14px` body, zero clipped controls or horizontal overflow at `700×1120` and `390×844`).
- All receipts, confirmations, and interrupt states stay fully legible with sound muted.
