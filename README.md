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
| **Long-Term Memory and Forgetting** | 5-scope disclosure memory (`global / space / conversation / bot / botInSpace`), `512d Int8` hybrid vector + CJK FTS5 recall, lossless history search, post-turn `MemCell` distillation, and sleep-time **Personal Wiki** compilation (`≤ 5%` daily budget, quiet **Margin Notes**). **Forget** destroys compartment keys. Kernel tests verify removal of plaintext samples from SQLite, WAL and FTS5. [Cross-space derivatives](docs/product/NOW.md) still need verification. [Physical limits](docs/architecture/KERNEL_LIMITS.md) apply to backups, exports and swap. |
| **Calm Autonomy, Clear Boundaries & Zero-Plaintext Secrets** | Built so you can delegate freely and take back control anytime: moving routine reversible edits toward low-friction execution with honest receipts and conflict-safe 1-click undo, while guarding consequential boundaries (real spend, scope expansion, irreversible external actions) behind Ring-0 `2PC` **Needs Confirmation**, zero-plaintext secret vaulting, Aho-Corasick leak firewall, and `bwrap --unshare-all` sandboxing. |
| **Governed `S2` Core & Replaceable Execution Ecosystem** | Built-in `S2` governed core (hot-reloadable prompts/policies bounded by immutable kernel ceilings, KEK-encrypted trajectory & True Resume, MCP tool registry) paired with `@earendil-works/pi-ai` and replaceable heavy executors (**Codex / Claude Code / Pi / Antigravity ACP**) under `--unshare-all` confinement — avoiding monolithic upstream forks. |
| **7-Layer Design System & Frontend Re-tooling (`main @ 3639d55` + Plan A Active on `feat/fe-v2-coss-studio`)** | On `origin/main @ 3639d55`, **5 backend waves (`G1 + BE-W1..W4 @ 3639d55`, CI `#51904012312` green, `540/540` root `npm test`, 5 waves with zero Ring-0/1 edits, `Carbon (High)` 1-pass `APPROVE` 0/0/0) and the Web baseline `FE-W1..W3b @ ef6eecf` (`packages/ui` `65/65`, `apps/web` `80/80` + `test:e2e:g2` PASS, lazy `@xyflow/react@13.1.0` MIT canvas, `apps/ui-docs` `0 chunk warnings`) are merged**. **Active (not yet merged to `main`)**: (1) **Backend `BE-W5`** (`B1` 5-executor handoff with `Claude CLI` + `ACP`, `F-06.04` remote compute gate & 1-click merge, `F-01.05` S2 native PDF/Excel folder tools, `F-03.02` out-of-the-box `AsrProvider`, and `v0.7` backend head-start); (2) **Frontend Plan A Re-tooling on `feat/fe-v2-coss-studio`** (approved by Lev after hands-on review of pure CSS Modules: `Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` native Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`, no `Vercel AI Elements`, zero `@radix-ui/*`, Craft 3.x UX reference; Step 0 + Step 1 passed R2 review, Step 1 v2.1 polish active pending Lev sign-off before Step 2). `v0.6` desktop shell evaluates `Tauri v2` over Electron (+ optional `silan tui`); deployed staging `fd0f6d0` (`:4731`, `apps/web/dist/`, `/home/ubuntu/.silan-data`) & production defaults stay untouched. |
| **Mechanized 4-Ring Closure & CI** | Strict one-way DAG verified by automated architectural gates (`BOUNDARY-1..5`, `BOUNDARY-UI`, `BOUNDARY-ROUTE-NO-SQL`, `tsconfig.contracts-browser.json`, and Design System Gate v2): zero business nouns in Ring-0, zero external npm deps in Ring-0/1, zero raw SQL in HTTP routes, and automated CI `verify-frontend` across `packages/ui`, `apps/web`, and `apps/ui-docs` plus zero-cloud-secret [staging deploy](scripts/deploy-staging.sh). |

---

## 4-Ring Architecture

```mermaid
flowchart TD
    R2["Ring-2 · Thin Ports & Clients<br/>apps/daemon (7 domain dirs) · apps/cli · packages/ports · packages/ui (232 tokens / 50 components, 6/6 layers) · apps/web (React 19 Main Workbench + ThreadStateLedger) · apps/ui-docs (Vite 8 Studio)"]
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
│   ├── contracts/      # Browser-safe @silan/contracts (Zod v4, 122 WS events, tsconfig.contracts-browser.json)
│   ├── secrets/        # Zero-plaintext credential vault & Aho-Corasick outbound leak firewall
│   ├── memory/         # 5-scope disclosure memory, 512d Int8 hybrid recall and scoped deletion
│   ├── notes/          # Dynamic Notes, multi-space zero-copy mounts, Today daily notes & Wiki blocks
│   ├── cognition/      # S2 Harness v2, MemCell distiller, sleep-time Personal Wiki compiler, Playbooks
│   └── ports/          # Multi-model pi-ai gateway, 4-CLI handoff, Email/CalDAV/MCP, silan-ime M5
├── apps/
│   ├── daemon/         # Single-authoritative local daemon (routes/ stores/ services/ s2/ runtime/ security/ connectors/)
│   └── cli/            # Headless CLI client
│                       # (+ Backend 5 waves BE-W4 @ 3639d55 [540/540] & Web baseline FE-W1..W3b @ ef6eecf merged: packages/ui [65/65], apps/web [80/80 + test:e2e:g2, .silan/dist-next/ 282.51 kB + lazy xyflow, apps/web/dist/ untouched], apps/ui-docs [0 warnings]; BE-W5 & Plan A feat/fe-v2-coss-studio active)
├── config/
│   ├── s2/             # Hot-reloadable Markdown prompts & JSON soft harness policies
│   └── models/         # Built-in chat / embedding / rerank / ASR capability & pricing catalog
├── evals/              # Deterministic cognitive & S2 harness resilience benchmarks
├── tests/              # Backend, kernel, security, fuzz, boundary & Design System Gate v2 test suites
└── docs/               # Product direction, architecture specs, brand, design system & historical archive
```

---

## Quick Start & Verification

Requires **Node.js ≥ 24** (verified in CI on Node 24 and locally on Node 26 with native TypeScript execution and built-in `node:sqlite`). CI runs both `verify` (backend 5 waves `BE-W1..W4`, kernel, offline prototypes, Gate v2 — `540/540` root tests, CI `#51904012312` green) and `verify-frontend` (`packages/ui` `65/65`, `apps/web` `80/80`〔`46+24+2+4+4`〕+ `test:e2e:g2` PASS building to `.silan/dist-next/` at `282.51 kB` `index` + `246.44 kB` lazy `xyflow-canvas-vendor` + `manifest.webmanifest`, `0 warnings`, `apps/ui-docs`; `BE-W5`, Plan A `feat/fe-v2-coss-studio`, single cloud LLM smoke test, real-device tests, `Tauri v2` desktop shell evaluation & Lev cutover separate, deployed `fd0f6d0` `apps/web/dist/` untouched):

```bash
# 1. Install dependencies
npm install

# 2. Backend typecheck & architectural boundary gates
npx tsc --noEmit
npm run test:boundary

# 3. Backend & kernel test suite
npm test

# 4. Offline deterministic S2 Harness resilience benchmark (23/23)
node evals/v0.5-s2-benchmark/run.ts
```

---

## Roadmap Snapshot
Check [current capabilities and limits](docs/product/NOW.md) against [user journeys](docs/product/JOURNEYS.md). The [roadmap](docs/architecture/ROADMAP.md#direction-review) starts with handing back the same work. High autonomy after explicit delegation is the goal; production grants and revocation still need verification, and deployed `fd0f6d0` remains unchanged while legacy working-tree frontend assets are retired.

Legacy HTML prototypes (historical snapshot at [`fd0f6d0`](https://github.com/K1ym/silan/blob/fd0f6d0/docs/design/prototypes/agentic-os-handoff.html)) are retired and do not constrain future visuals. At `origin/main @ 3639d55`, **5 backend waves (`G1 + BE-W1..W4 @ 3639d55`, CI `#51904012312` green, `540/540` PASS, 5 waves with zero Ring-0/1 edits, `Carbon (High)` 1-pass `APPROVE` 0/0/0) and the Web baseline `FE-W1..W3b @ ef6eecf` (`packages/ui` `65/65`, `apps/web` `80/80` + `test:e2e:g2` PASS, `.silan/dist-next/` `282.51 kB` + lazy `246.44 kB` `@xyflow/react@13.1.0`, `apps/ui-docs` `0 chunk warnings`) are merged** (see [Design System](docs/design/DESIGN_SYSTEM.md) and [Evolution Plan](docs/plans/silan-evolution-plan.md)). **Active parallel tracks (not yet merged to `main`)**: **Backend `BE-W5`** (`B1` 5-executor handoff with `Claude CLI` + `ACP`, `F-06.04` remote compute gate, `F-01.05` S2 native PDF/Excel, `F-03.02` out-of-the-box `AsrProvider`, `v0.7` backend head-start) and **Frontend Plan A Re-tooling on `feat/fe-v2-coss-studio`** (`Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` native Base UI + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives`, no `Vercel AI Elements`, zero `@radix-ui/*`, Craft 3.x reference; Step 1 v2.1 polish active pending Lev sign-off before Step 2). `v0.6` desktop shell evaluates `Tauri v2` (Rust thin shell reusing `apps/web`) over Electron (GPUI only as future launcher bar candidate; optional `silan tui`); production defaults (`legacy_trust_cell` / `enableDetachedRuns=false`) and deployed staging `fd0f6d0` (`:4731`, `apps/web/dist/`, `/home/ubuntu/.silan-data`) stay untouched.

---

## Documentation

- [**Product direction**](./docs/PRODUCT_DIRECTION.md) (中文) — What should stay with you as your devices, models and tools change?
- [**AGENTS.md**](./AGENTS.md) — Timeless one-page architecture invariants & Global Elegance rules.
- [**SECURITY.md**](./SECURITY.md) — Vulnerability disclosure policy and security boundary scope.
- [**docs/DEV_WORKFLOW.md**](./docs/DEV_WORKFLOW.md) — Deep modules, VSync `60–240Hz` discipline, and verification gates.
- [**docs/brand/BRAND_GUIDELINES.md**](./docs/brand/BRAND_GUIDELINES.md) — Frozen Ring-0 Logo geometry (Canon C-B Quarter Forget-Me-Not) and canonical terminology; legacy UI tokens/assets retired (`fd0f6d0` historical).
- [**docs/design/DESIGN_SYSTEM.md**](./docs/design/DESIGN_SYSTEM.md) — 7-layer UI architecture, AI constraints, Gate v2 (`main` baseline `FE-W1..W3b @ ef6eecf`, `65/65`, `80/80`); Plan A component re-tooling active on isolated branch `feat/fe-v2-coss-studio` (not yet merged to `main`).
- [**docs/architecture/ROADMAP.md**](./docs/architecture/ROADMAP.md) · [**FEATURE_MAP.md**](./docs/architecture/FEATURE_MAP.md) · [**ARCHITECTURE.md**](./docs/architecture/ARCHITECTURE.md)
- [**docs/architecture/KERNEL_SPEC.md**](./docs/architecture/KERNEL_SPEC.md) · [**KERNEL_LIMITS.md**](./docs/architecture/KERNEL_LIMITS.md) · [**TECH_STACK.md**](./docs/architecture/TECH_STACK.md)
- [Evolution plan](docs/plans/silan-evolution-plan.md) · [2026-12 benchmarks synthesis](docs/research/agentic-os-benchmarks-synthesis-2026-12.md) · [Release & Staging](docs/RELEASE.md) · [Active plans](docs/plans/) · [Research](docs/research/) · [Historical index](docs/archive/README.md)

---

## License & Trademark

- **Source Code**: Licensed under the [**Apache License, Version 2.0**](./LICENSE).
- **Trademarks & Brand Assets**: As stated in Section 6 of the Apache License 2.0 and our [**NOTICE**](./NOTICE) file, the **Silan / 思兰** name, tagline, and **Quarter Forget-Me-Not in Liquid Glass** (Canon C-B) visual identity remain reserved trademarks of the author (`Lev Nyo / K1ym`). Forks and derivative distributions are welcome under Apache-2.0 with a distinct name and distinct branding.
