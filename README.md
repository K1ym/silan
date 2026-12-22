<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/readme-banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/brand/readme-banner-light.svg" />
    <img src="./docs/brand/readme-banner-light.svg" alt="Silan — Agentic OS · Memory · Judgement · Action" width="100%" />
  </picture>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2F5FA8.svg?style=flat-square" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
  <img src="https://img.shields.io/badge/UI-React_19_%2B_Base_UI-2F5FA8.svg?style=flat-square" alt="React 19 + Base UI" />
  <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
  <a href="./docs/architecture/ROADMAP.md"><img src="https://img.shields.io/badge/Stage-v0.5.5_Active-376139.svg?style=flat-square" alt="Stage: v0.5.5 Active" /></a>
</p>

---

> **Silan keeps the understanding, experiences, and work with you that are worth continuing.**
> *Her memory carries the past, her judgement answers the present, her actions take part in the future.*

Chat windows forget. Separate tools split your work from your agents. Unbounded automation breaks trust — while constant approval dialogs kill flow.

**Silan** is an open-source **Agentic OS** where humans and agents share one working environment — paired with an architecturally decoupled native agent whose memory, judgement, and actions compound over time. Built for **real long-term retention, never demo theater**, and open to every personal user (writers, researchers, founders, designers, PMs, learners, and developers alike).

---

## Why Silan

| Pillar | What Silan Focuses On |
| :--- | :--- |
| **Shared Working Environment & Hand-Off** | *"I do it in Silan"* and *"I ask Silan to do it"* happen on the same work: multi-space zero-copy **Dynamic Notes** (human-block protection, optimistic locking), **Today** main window, Infinite Canvas & declarative `SurfaceSpec` foundations, first-class isolated **Agents**, and repeatable **Playbooks**. |
| **Long-Term White-Box Memory & True 0-Byte Forget** | 5-scope disclosure memory (`global / space / conversation / bot / botInSpace`), `512d Int8` hybrid vector + CJK FTS5 recall, lossless history search, post-turn `MemCell` distillation, and sleep-time **Personal Wiki** compilation (`≤ 5%` daily budget, quiet **Margin Notes**). Clicking **Forget** destroys Ring-0 keys and purges **0 residual bytes** across SQLite, WAL, SHM, and vector embeddings. |
| **Calm Autonomy, Clear Boundaries & Zero-Plaintext Secrets** | Built so you can delegate freely and take back control anytime: moving routine reversible edits toward low-friction execution with honest receipts and conflict-safe 1-click undo, while guarding consequential boundaries (real spend, scope expansion, irreversible external actions) behind Ring-0 `2PC` **Needs Confirmation**, zero-plaintext secret vaulting, Aho-Corasick leak firewall, and `bwrap --unshare-all` sandboxing. |
| **Governed `S2` Core & Replaceable Execution Ecosystem** | Built-in `S2` governed core (hot-reloadable prompts/policies bounded by immutable kernel ceilings, KEK-encrypted trajectory & True Resume, MCP tool registry) paired with `@earendil-works/pi-ai` and replaceable heavy executors (**Codex / Claude Code / Pi / Antigravity ACP**) under `--unshare-all` confinement — avoiding monolithic upstream forks. |
| **Pure `@silan/ui` & Living Design Studio** | Mature React 19 headless primitives (`@base-ui/react`, `streamdown`, `motion`, `@tiptap`, `@daypicker/react`) skinned strictly through one CSS token control panel (`packages/ui`), paired with an interactive 3-Tab **Design & UX Studio** (`apps/ui-docs`) for deterministic end-to-end UX tuning. |
| **Mechanized 4-Ring Closure** | Strict one-way DAG verified by **7 automated architectural boundary gates** (`BOUNDARY-1..5`, `BOUNDARY-UI`, `BOUNDARY-ROUTE-NO-SQL`): zero business nouns in Ring-0, zero external npm dependencies in Ring-0/1, zero raw SQL in HTTP routes, and zero app state/IO in `@silan/ui`. |

---

## 4-Ring Architecture

```mermaid
flowchart TD
    R2["Ring-2 · Thin Ports & Clients<br/>apps/web · apps/ui-docs · apps/cli · apps/daemon (7 domain dirs) · packages/ui · packages/ports"]
    R15["Ring-1.5 · Cognition & Knowledge<br/>packages/cognition (S2 Harness, Playbooks, Wiki, Distillation) · packages/memory · packages/notes · packages/secrets · packages/contracts"]
    R1["Ring-1 · Closed Orchestration (Zero Deps)<br/>packages/vm (7+1 Combinators, Non-Blocking Shadow Taps, LowView)"]
    R0["Ring-0 · Sovereign Microkernel (Zero Deps, Zero Business Nouns)<br/>packages/kernel (V Evidence DAG & Crypto Erasure · A Authority & IFC · R Conserved Budgets · E 2PC Effects · P TransducerPort ABI)"]

    R2 --> R15
    R15 --> R1
    R1 --> R0
```

- **Closure Test**: If enforcing safety ever forces Ring-0 to learn a business noun, we fix the abstraction — never hack the kernel.
- **Global Elegance over Local Suboptimization**: Deep modules, zero pass-through boilerplate, native display VSync (`60–240Hz`), and zero raw SQL in HTTP route handlers.

---

## Repository Layout

```text
silan/
├── packages/
│   ├── kernel/         # Ring-0: V/A/R/E/P microkernel (zero external deps, zero business nouns)
│   ├── vm/             # Ring-1: closed 7+1 orchestration calculus (zero external deps)
│   ├── sandbox/        # Linux bwrap --unshare-all isolated runner & fail-closed mount masking
│   ├── contracts/      # Domain-neutral Zod contracts & immutable S2 kernel ceilings
│   ├── secrets/        # Zero-plaintext credential vault & Aho-Corasick outbound leak firewall
│   ├── memory/         # 5-scope disclosure memory, 512d Int8 hybrid recall & 0-byte Forget
│   ├── notes/          # Dynamic Notes, multi-space zero-copy mounts, Today daily notes & Wiki blocks
│   ├── cognition/      # S2 Harness v2, MemCell distiller, sleep-time Personal Wiki compiler, Playbooks
│   ├── ports/          # Multi-model pi-ai gateway, 4-CLI handoff, Email/CalDAV/MCP, silan-ime M5
│   └── ui/             # Pure Props-only @silan/ui design system (Base UI + single CSS token panel)
├── apps/
│   ├── daemon/         # Single-authoritative local daemon (routes/ stores/ services/ s2/ runtime/ security/ connectors/)
│   ├── web/            # Responsive React 19 Agentic OS client
│   ├── ui-docs/        # Living 3-Tab Silan Design & UX Studio
│   └── cli/            # Headless CLI client
├── config/
│   ├── s2/             # Hot-reloadable Markdown prompts & JSON soft harness policies
│   └── models/         # Built-in chat / embedding / rerank / ASR capability & pricing catalog
├── evals/              # Deterministic cognitive & S2 harness resilience benchmarks
├── tests/              # 352 integration/security/fuzz/boundary tests (+ 149 web tests)
└── docs/               # Architecture specs, brand guidelines, design charter & frontier research
```

---

## Quick Start & Verification

Requires **Node.js ≥ 24** (verified in CI on Node 24 and locally on Node 26 with native TypeScript execution and built-in `node:sqlite`).

```bash
# 1. Install dependencies
npm install

# 2. Typecheck & all 7 architectural/brand boundary gates
npx tsc --noEmit
npm run test:boundary && node --test tests/brand-boundary.test.ts

# 3. Full backend, kernel, UI & web test suites
npm test
npm --prefix packages/ui test
npm --prefix apps/web test

# 4. Offline deterministic S2 Harness resilience benchmark (23/23)
node evals/v0.5-s2-benchmark/run.ts
```

Run the interactive **Silan Design & UX Studio** locally (zero backend required):

```bash
npm --prefix apps/ui-docs run dev
```

---

## Roadmap Snapshot

- **`v0.1 – v0.4` (Shipped)**: Ring-0/1 formal microkernel, 5-scope memory & cryptographic Forget, zero-plaintext credential vault, Dynamic Notes, First-Class Bots, and React 19 Web OS.
- **`v0.5 – v0.5.1` (Shipped Foundations)**: Connectors & protocols (Email / CalDAV / MCP / multi-machine node pairing / `silan-ime` M5 server), 4-CLI lossless handoff & `bwrap` confinement, and **S2 Harness v2** backend foundation (11/11 targets, externalized hot-reloadable prompts/policies, 23/23 offline resilience benchmark; end-to-end journey verification tracked honestly in [`FEATURE_MAP.md`](./docs/architecture/FEATURE_MAP.md)).
- **`v0.5.5` (Active — `v0.5.5-rc.1`)**: **Today** V1, **Memory 2.0 + Personal Wiki + Multi-Space Mounts**, lossless S2 `history` search (`W2.5`), **`@silan/ui` + Design & UX Studio + Reasoning stream**, **Backend 7-Domain Governance**, and **Infinite Canvas (`.canvas`) + `SurfaceSpecV1` backend** (`W3-BE`) merged; next per [`ROADMAP.md#direction-review`](./docs/architecture/ROADMAP.md#direction-review): `W3-FE` starts from the shared-work handoff prototype & minimal handoff closure (`A1-1 → A1-2`), wiring Canvas/SurfaceSpec/Wiki/Today V2 in order of verified user journeys.
- **`v0.6` (Planned — Daily-Driver Agentic OS)**: Production graduation of shared handoff, simplified three-tier authorization (with hard spend & scope gates), decoupled background runs, cross-session understanding, reusable personalized tools, real local/remote device execution, thin Electron desktop shell (`≤ 300 LOC`), multi-platform packaging, bilingual polish, `silan-ime` Android real-device closure, and 14-day daily-driver gate.
- **`v0.7` (Planned — Proactivity & Next-Gen Computer Use)**: Proactive triggers & portable recipes, Electron `WebContentsView` CDP + on-demand **Skydive-class Computer Use** (read-only Cobalt `Guide` overlay, physical takeover + double-`Esc`, visual QA mode), and optional pluggable self-hosting recipes.
- **`v1.0` (Planned — Federation & `S3` Kickoff)**: Cross-user Silan Federation (sovereign Commitment Protocol + inbound airlock + minimum disclosure) and data-gated local small decision model (`S3`) foundation.

---

## Documentation

- [**Product direction**](./docs/PRODUCT_DIRECTION.md) (中文) — What should stay with you as your devices, models and tools change?
- [**AGENTS.md**](./AGENTS.md) — Timeless one-page architecture invariants & Global Elegance rules.
- [**SECURITY.md**](./SECURITY.md) — Vulnerability disclosure policy and security boundary scope.
- [**docs/DEV_WORKFLOW.md**](./docs/DEV_WORKFLOW.md) — Deep modules, VSync `60–240Hz` discipline, and verification gates.
- [**docs/brand/BRAND_GUIDELINES.md**](./docs/brand/BRAND_GUIDELINES.md) — Visual anchor (Canon C-B Quarter Forget-Me-Not), tokens, and calm copy discipline.
- [**docs/design/DESIGN_PRINCIPLES.md**](./docs/design/DESIGN_PRINCIPLES.md) — Design Charter v2.0 (conditional progressive disclosure, adopt-headless tokens, frosted craft, Reasoning stream).
- [**docs/architecture/ROADMAP.md**](./docs/architecture/ROADMAP.md) · [**FEATURE_MAP.md**](./docs/architecture/FEATURE_MAP.md) · [**PRODUCT_CAPABILITIES.md**](./docs/architecture/PRODUCT_CAPABILITIES.md)
- [**docs/architecture/KERNEL_SPEC.md**](./docs/architecture/KERNEL_SPEC.md) · [**KERNEL_LIMITS.md**](./docs/architecture/KERNEL_LIMITS.md) · [**TECH_STACK.md**](./docs/architecture/TECH_STACK.md)
- [**docs/plans/**](./docs/plans/) · [**docs/research/**](./docs/research/) — Execution plans & frontier research archive.

---

## License & Trademark

- **Source Code**: Licensed under the [**Apache License, Version 2.0**](./LICENSE).
- **Trademarks & Brand Assets**: As stated in Section 6 of the Apache License 2.0 and our [**NOTICE**](./NOTICE) file, the **Silan / 思兰** name, tagline, and **Quarter Forget-Me-Not in Liquid Glass** (Canon C-B) visual identity remain reserved trademarks of the author (`Lev Nyo / K1ym`). Forks and derivative distributions are welcome under Apache-2.0 with a distinct name and distinct branding.
