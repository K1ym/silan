<h1 align="center">Silan</h1>

<p align="center">
  <strong>Agentic OS · Memory · Judgement · Action</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2F5FA8.svg?style=flat-square" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
  <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
  <a href="./docs/architecture/ROADMAP.md"><img src="https://img.shields.io/badge/Stage-v0.5.9_Unified-376139.svg?style=flat-square" alt="Stage: v0.5.9 Unified" /></a>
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
| **Long-Term Memory and Forgetting** | 5-scope disclosure memory (`global / space / conversation / bot / botInSpace`), `512d Int8` hybrid vector + CJK FTS5 recall, lossless history search, post-turn `MemCell` distillation, and sleep-time **Personal Wiki** compilation (`≤ 5%` daily budget, quiet **Margin Notes**). **Forget** destroys compartment keys. Kernel tests verify removal of plaintext samples from SQLite, WAL and FTS5. [Cross-space derivatives](docs/product/NOW.md) still need verification. [Physical limits](docs/architecture/KERNEL_LIMITS.md) apply to backups, exports and swap. |
| **Calm Autonomy, Clear Boundaries & Zero-Plaintext Secrets** | Built so you can delegate freely and take back control anytime: moving routine reversible edits toward low-friction execution with honest receipts and conflict-safe 1-click undo, while guarding consequential boundaries (real spend, scope expansion, irreversible external actions) behind Ring-0 `2PC` **Needs Confirmation**, zero-plaintext secret vaulting, Aho-Corasick leak firewall, and `bwrap --unshare-all` sandboxing. |
| **Governed `S2` Core & Replaceable Execution Ecosystem** | Built-in `S2` governed core (hot-reloadable prompts/policies bounded by immutable kernel ceilings, KEK-encrypted trajectory & True Resume, MCP tool registry) paired with `@earendil-works/pi-ai` and replaceable heavy executors (**Codex / Claude Code / Pi / Antigravity ACP**) under `--unshare-all` confinement — avoiding monolithic upstream forks. |
| **Full-Stack Unified Workspace & Design System (`v0.5.9`)** | On `main` (`cb5bbb60`), backend **Memory & SEAMS P0–P4** (`v0.5.8`), **Note Revisions Timeline, Cross-Canvas Live Block Transclusion & Persisted Sovereign Execution Policy** (`v0.5.9`), the Route A **`@silan/ui`** (`37` components / `177` tokens / `6` logos, `31/31` Vitest, Tailwind CSS v4 + `@base-ui/react` + Tiptap v3 + `@xyflow/react` + `boopface` + `Streamdown/Shiki`), **`@silan/web`** (Wave 0–5 wired to **105 real backend routes + WS/SSE**, `88/88` Vitest, builds to `.silan/dist-next/`), and bilingual **`apps/website`** (`silan.io` / `silan.io/en`) are unified with **zero Ring-0/1 edits** (`760/760` root `npm test`). `v0.6` focuses on the desktop thin shell (`Tauri v2`), browser clipper, Android IME M5 pairing, and 14-day daily use; staging `:4731` (`apps/web/dist/`, `/home/ubuntu/.silan-data`) & safe cold-start defaults (`legacy_trust_cell`, `enableDetachedRuns=false`) stay untouched until cutover sign-off. |
| **Mechanized 4-Ring Closure & CI** | Strict one-way DAG verified by automated architectural gates (`BOUNDARY-1..5`, `BOUNDARY-UI`, `BOUNDARY-ROUTE-NO-SQL`, `tsconfig.contracts-browser.json`, and Design System Gate v2): zero business nouns in Ring-0, zero external npm deps in Ring-0/1, zero raw SQL in HTTP routes, automated CI `verify-frontend` (`packages/ui`, `apps/web`), plus zero-cloud-secret [staging deploy](scripts/deploy-staging.sh). |

---

## 4-Ring Architecture

```mermaid
flowchart TD
    R2["Ring-2 · Thin Ports & Clients<br/>apps/daemon (7 domain dirs) · apps/cli · packages/ports · packages/ui (177 tokens / 37 components / 6 logos) · apps/web (React 19 Main Workspace, 105 routes) · apps/website (silan.io)"]
    R15["Ring-1.5 · Cognition & Knowledge<br/>packages/cognition (S2 Harness, SEAMS RSI P0–P4, Playbooks, Wiki, Distillation) · packages/memory · packages/notes · packages/secrets · packages/contracts"]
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
│   ├── contracts/      # Browser-safe @silan/contracts (Zod v4, 128 WS events, v0.5.8 SEAMS & v0.5.9 notes/canvas/policy)
│   ├── secrets/        # Zero-plaintext credential vault & Aho-Corasick outbound leak firewall
│   ├── memory/         # 5-scope disclosure memory, 512d Int8 hybrid recall, 3-tier progressive index & scoped deletion
│   ├── notes/          # Dynamic Notes, revision timeline, cross-canvas block transclusion, Today & Wiki blocks
│   ├── cognition/      # S2 Harness v2, MemCell semantic distiller, Personal Wiki compiler, Playbooks, SEAMS RSI P0–P4
│   ├── ports/          # Multi-model pi-ai gateway, 4-CLI handoff, Email/CalDAV/MCP, ASR, Nodes/Relay, silan-ime M5
│   └── ui/             # 7-layer pure Props-Only @silan/ui (177 tokens, 37 components, 6 logos, Gate v2)
├── apps/
│   ├── daemon/         # Single-authoritative local daemon (routes/ stores/ services/ s2/ runtime/ security/ connectors/)
│   ├── cli/            # Headless CLI client & interactive silan tui
│   ├── web/            # React 19 + Vite 8 workspace app wired to 105 backend routes (builds to .silan/dist-next/)
│   └── website/        # Bilingual marketing website (silan.io / silan.io/en)
├── config/
│   ├── s2/             # Hot-reloadable Markdown prompts & JSON soft harness policies
│   └── models/         # Built-in chat / embedding / rerank / ASR capability & pricing catalog
├── evals/              # Deterministic cognitive & S2 harness resilience benchmarks
├── tests/              # Backend, kernel, security, fuzz, boundary & Design System Gate v2 test suites
└── docs/               # Product direction, architecture specs, brand & design system contracts
```

---

## Quick Start & Verification

Requires **Node.js ≥ 24** (verified in CI on Node 24 and locally on Node 26 with native TypeScript execution and built-in `node:sqlite`). On `main` (`cb5bbb60`), root verification passes **`760/760`** tests across 143 suites (kernel, backend, SEAMS P0–P4, `v0.5.9` notes/canvas/policy, architecture boundaries, Gate v2), **`@silan/ui`** passes **`31/31`**, **`@silan/web`** passes **`88/88`** (11 test files, Vite build to `.silan/dist-next/`), and **`@silan/website`** typechecks cleanly (`0 errors`). Staging `:4731` (`apps/web/dist/`) and cold-start policy defaults remain untouched pending cutover sign-off:

```bash
# 1. Install dependencies (root + UI/Web subpackages)
npm install
npm --prefix packages/ui ci && npm --prefix apps/web ci

# 2. Typecheck, browser-safe contracts & architectural/design-system gates
npx tsc --noEmit
npm run typecheck:contracts-browser
node scripts/generate-ui-manifest.ts --check
npm run test:boundary

# 3. Full backend/kernel & frontend test suites
npm test
npm --prefix packages/ui test
npm --prefix apps/web test && npm --prefix apps/web run build

# 4. Offline deterministic S2 Harness resilience benchmark (23/23)
node evals/v0.5-s2-benchmark/run.ts
```

---

## Roadmap Snapshot
Check [current capabilities and limits](docs/product/NOW.md) against [user journeys](docs/product/JOURNEYS.md). The [roadmap](docs/architecture/ROADMAP.md#direction-review) tracks the transition from the unified `v0.5.9` full-stack baseline (`main @ cb5bbb60`) into **`v0.6` Daily Use**.

Backend **P0–P4 Memory & SEAMS Self-Evolution** ([MEMORY_RSI_PLAN.md](docs/architecture/MEMORY_RSI_PLAN.md), live-verified across 3 model families) and **`v0.5.9`** (Note Revisions Timeline, Cross-Canvas Live Block Transclusion, Persisted Sovereign Execution Policy hot toggle + O(1) `/api/health`) are unified on `main` alongside the Route A **`@silan/ui` + `@silan/web`** workspace (`Wave 0–5` + UX/UI overhaul under [DESIGN.md](./DESIGN.md), [PRODUCT.md](./PRODUCT.md), and [Design System](docs/design/DESIGN_SYSTEM.md)) and **`apps/website`**. Next milestones for `v0.6`: `Tauri v2` desktop thin shell (`F-09.01`), browser clipper (`F-03.05`), multi-platform packaging & auto-rollback (`F-09.03`), `silan-ime` Android M5 device pairing, staging `:4731` cutover, and 14-day real daily use (`F-09.04`).

---

## Documentation

- [**Product direction**](./docs/PRODUCT_DIRECTION.md) (中文) — What should stay with you as your devices, models and tools change?
- [**AGENTS.md**](./AGENTS.md) — Timeless one-page architecture invariants & Global Elegance rules.
- [**SECURITY.md**](./SECURITY.md) — Vulnerability disclosure policy and security boundary scope.
- [**docs/DEV_WORKFLOW.md**](./docs/DEV_WORKFLOW.md) — Deep modules, VSync `60–240Hz` discipline, and verification gates.
- [**docs/brand/BRAND_GUIDELINES.md**](./docs/brand/BRAND_GUIDELINES.md) — Frozen Ring-0 Logo geometry (Canon C-B Quarter Forget-Me-Not) and canonical terminology.
- [**DESIGN.md**](./DESIGN.md) · [**PRODUCT.md**](./PRODUCT.md) · [**docs/design/DESIGN_SYSTEM.md**](./docs/design/DESIGN_SYSTEM.md) — Route A art direction, anti-bloat product scope, 7-layer UI architecture, and Gate v2.
- [**docs/architecture/ROADMAP.md**](./docs/architecture/ROADMAP.md) · [**FEATURE_MAP.md**](./docs/architecture/FEATURE_MAP.md) · [**ARCHITECTURE.md**](./docs/architecture/ARCHITECTURE.md)
- [**docs/architecture/KERNEL_SPEC.md**](./docs/architecture/KERNEL_SPEC.md) · [**KERNEL_LIMITS.md**](./docs/architecture/KERNEL_LIMITS.md) · [**TECH_STACK.md**](./docs/architecture/TECH_STACK.md) · [**Release & Staging**](./docs/RELEASE.md)

---

## License & Trademark

- **Source Code**: Licensed under the [**Apache License, Version 2.0**](./LICENSE).
- **Trademarks & Brand Assets**: As stated in Section 6 of the Apache License 2.0 and our [**NOTICE**](./NOTICE) file, the **Silan / 思兰** name, tagline, and **Quarter Forget-Me-Not in Liquid Glass** (Canon C-B) visual identity remain reserved trademarks of the author (`Lev Nyo / K1ym`). Forks and derivative distributions are welcome under Apache-2.0 with a distinct name and distinct branding.
