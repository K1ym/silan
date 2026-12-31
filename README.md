<div align="center">
  <a href="https://silan.io">
    <img src="./docs/brand/readme-hero-21x9.jpg" width="100%" alt="Silan — The Agentic OS" />
  </a>

  <br /><br />

  <p>
    <img src="./packages/ui/logo/silan-logo-quarter-glass.svg" width="22" height="22" alt="Silan" align="absmiddle" />
    &nbsp;<strong>The Agentic OS · Reach everything meant for you.</strong><br />
    <em>People and agents share one desk. The system governs boundaries; she brings judgement within them.</em>
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> &nbsp;|&nbsp;
    <a href="https://silan.io/en/">Website</a> ·
    <a href="https://app.silan.io">Web App</a> ·
    <a href="https://www.npmjs.com/package/@eremion/silan">npm</a> ·
    <a href="./docs/product/NOW.md">Live Status</a> ·
    <a href="./docs/architecture/ROADMAP.md#direction-review">Roadmap</a>
  </p>

  <p>
    <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/K1ym/silan/actions/workflows/release.yml"><img src="https://img.shields.io/badge/Release-%40eremion%2Fsilan_v2_ready-2F5FA8.svg?style=flat-square" alt="Release @eremion/silan" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-111113.svg?style=flat-square" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
    <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
    <a href="./docs/product/NOW.md"><img src="https://img.shields.io/badge/Verified-762%20Root%20%7C%2091%20Web%20%7C%2031%20UI-376139.svg?style=flat-square" alt="Verified Tests" /></a>
  </p>
</div>

<br />

> **Silan keeps the understanding, experiences, and work with you that are worth continuing.**
> *Her memory carries the past, her judgement answers the present, her actions take part in the future.*

Chat windows forget by tomorrow. Separate tools split your work from your agents. Unbounded automation breaks trust — while endless confirmation popups kill flow.

**Silan** is an open-source, **local-first Agentic OS** built for real long-term human use — not demo theater. Writers, researchers, founders, designers, shop owners, PMs, and engineers all work on the same desk alongside a native agent whose memory, judgement, and execution compound safely over months.

---

## Why Silan — Not Another Chat Wrapper or IDE Fork

| What Breaks Today | How Silan Solves It |
| :--- | :--- |
| **Chat forgets & tools drift apart** | **One Shared Desk**: Dynamic Notes (human-block protection, full revision timeline & diff/restore), Infinite Canvas with live cross-canvas block transclusion, declarative `SurfaceSpec` tools, and `Today` — edit any line directly and Silan follows without overwriting your work. |
| **Opaque "AI memory" that never truly forgets** | **5-Scope White-Box Memory + True Cryptographic Forgetting**: Scoped disclosure (`global / space / conversation / bot / botInSpace`), `512d Int8` hybrid vector + CJK FTS5 recall, 3-tier progressive index, Personal Wiki compilation (`≤ 5%` daily budget), SEAMS self-evolution (`P0–P4`), and **Ring-0 KEK destruction** on Forget. |
| **Either blind autonomy or approval fatigue** | **Calm Autonomy Behind Hard Boundaries**: Routine reversible edits flow quietly with honest receipts and conflict-safe 1-click undo; real spend, external sending, and irreversible actions stop cleanly at a single **Ring-0 2PC confirmation slip**. Zero-plaintext secret vault + Aho-Corasick leak firewall + Linux `bwrap --unshare-all`. |
| **Cloud lock-in & mandatory logins** | **Local-First, Optional Remote (`Silan Connect`)**: Works 100% offline on your own machine (`~/.silan-data`) with open Markdown/JSON export and zero mandatory cloud account. When you want cross-device remote access, opt in to **Silan Connect** (Clerk + Cloudflare Tunnel via `relay.silan.io`). |
| **Single-vendor model & executor lock-in** | **Neutral Model Routing + Replaceable Executors**: Bring OpenAI, Anthropic, Google Gemini, DeepSeek, OpenRouter, or any local OpenAI-compatible gateway (`@earendil-works/pi-ai`). Run the built-in governed **`S2` Core** or orchestrate **Codex / Claude Code / Pi / Antigravity ACP** inside isolated sandboxes. |

---

## Inside the Experience

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./apps/website/public/art/couture/collab.jpg" width="100%" alt="One Shared Desk — Dynamic Notes, Canvas & Calm Boundaries" />
      <h3>One Shared Desk, Honest Boundaries</h3>
      <p>
        Mount any local folder, co-author <strong>Dynamic Notes</strong> with full revision history, map ideas on an <strong>Infinite Canvas</strong> with live block write-through, and pin custom <code>SurfaceSpec</code> mini-tools to <strong>Today</strong>.
      </p>
      <p>
        Silan prepares drafts and checks numbers locally, then pauses at one crisp confirmation slip before sending mail, charging money, or touching external systems.
      </p>
    </td>
    <td width="50%" valign="top">
      <img src="./apps/website/public/art/couture/memory.jpg" width="100%" alt="Compounding White-Box Memory & True Forgetting" />
      <h3>Memory That Compounds — and Forgets Cleanly</h3>
      <p>
        Every answer cites its exact memory lineage. During idle time, Silan distills semantic <code>MemCell</code>s, compiles your <strong>Personal Wiki</strong>, and leaves quiet <strong>Margin Notes</strong> without touching your final draft.
      </p>
      <p>
        When a chapter closes, <strong>Forget</strong> destroys the Ring-0 compartment key and purges plaintext traces across SQLite, WAL, FTS5, and trajectories (<a href="./docs/architecture/KERNEL_LIMITS.md">physical limits</a>).
      </p>
    </td>
  </tr>
</table>

---

## Quick Start

Requires **Node.js ≥ 24** (native TypeScript stripping + built-in `node:sqlite`).

### Option A · Install the CLI Launcher (`@eremion/silan`)

> The clean-room 4-ring architecture takes over the existing `@eremion/silan` npm package starting at **`v2.0.0-alpha.1`** on the `next` channel (leaving legacy `1.3.1` untouched on `latest` until `v2.0.0` GA). See [docs/RELEASE.md](./docs/RELEASE.md#3-eremionsilan-npm-接管分发与-v06-跨平台发布).

```bash
# Install v2 pre-release launcher (once v2.0.0-alpha.1 is published via release.yml)
npm install -g @eremion/silan@next

# Start single-authority local daemon + bundled web workspace
silan daemon start --data-dir ~/.silan-data

# Optional: probe Cloudflare Relay + Clerk + cloudflared connectivity for remote access
silan cloud probe
```

### Option B · Run & Verify from Source

```bash
# 1. Install workspace, UI, Web, and Website dependencies
npm ci
npm --prefix packages/ui ci && npm --prefix apps/web ci && npm --prefix apps/website ci

# 2. Build the production workspace UI -> apps/web/dist/
npm --prefix apps/web run build

# 3. Start local daemon serving the built web workspace (default http://127.0.0.1:4731)
node apps/cli/src/bin.ts daemon start --data-dir ~/.silan-data --web-dist ./apps/web/dist
```

<details>
<summary><strong>Run Full Verification & Packaging Gates (762 Root + 31 UI + 91 Web + Gate v2 + Eval)</strong></summary>

```bash
npx tsc --noEmit
npm run typecheck:contracts-browser
node scripts/generate-ui-manifest.ts --check
npm run test:boundary
npm test
npm run eval:v02
npm --prefix packages/ui run typecheck && npm --prefix packages/ui test
npm --prefix apps/web run typecheck && npm --prefix apps/web test && npm --prefix apps/web run build
npm --prefix apps/website run build

# Build reproducible @eremion/silan v2 tarball + SHA256SUMS locally
node scripts/build-npm-release.mjs --version 2.0.0-alpha.1 --skip-web-build
```

</details>

---

## 4-Ring Microkernel Architecture

Silan enforces a strict one-way dependency DAG verified automatically in CI (`BOUNDARY-1..5`, `BOUNDARY-UI`, `BOUNDARY-ROUTE-NO-SQL`, `tsconfig.contracts-browser.json`, and Design System Gate v2):

```mermaid
flowchart TD
    R2["Ring-2 · Thin Ports & Clients<br/>apps/daemon · apps/cli · packages/ports (pi-ai / 4-CLI / MCP / Silan Connect) · packages/ui (177 tokens / 37 components) · apps/web (React 19, 105+ routes) · apps/website · distribution/npm (@eremion/silan)"]
    R15["Ring-1.5 · Cognition & Knowledge<br/>packages/cognition (S2 Harness, SEAMS RSI P0–P4, Playbooks, Wiki, Semantic Distillation) · packages/memory · packages/notes · packages/secrets · packages/contracts"]
    R1["Ring-1 · Closed Orchestration (Zero External Deps)<br/>packages/vm (7+1 Combinators, Non-Blocking Shadow Taps, LowView)"]
    R0["Ring-0 · Sovereign Microkernel (Zero Deps, Zero Business Nouns)<br/>packages/kernel (V Evidence DAG & Crypto Erasure · A Authority & IFC · R Conserved Budgets · E 2PC Effects · P TransducerPort ABI)"]

    R2 --> R15
    R15 --> R1
    R1 --> R0
```

- **Closure Test**: If enforcing safety ever forces Ring-0 to learn a business noun, we fix the abstraction — never hack the kernel.
- **Global Elegance over Local Suboptimization**: Deep modules, zero pass-through boilerplate, native `60–240Hz` VSync pacing, and zero raw SQL in HTTP route handlers.

<details>
<summary><strong>Repository Layout</strong></summary>

```text
silan/
├── packages/
│   ├── kernel/         # Ring-0: V/A/R/E/P microkernel (zero external deps, zero business nouns)
│   ├── vm/             # Ring-1: closed 7+1 orchestration calculus (zero external deps)
│   ├── sandbox/        # Linux bwrap --unshare-all isolated runner & fail-closed mount masking
│   ├── contracts/      # Browser-safe @silan/contracts (Zod v4, 128 WS events, SEAMS, Cloud Connect)
│   ├── secrets/        # Zero-plaintext credential vault & Aho-Corasick outbound leak firewall
│   ├── memory/         # 5-scope disclosure memory, 512d Int8 hybrid recall, 3-tier index & erasure
│   ├── notes/          # Dynamic Notes, revision timeline, cross-canvas transclusion, Today & Wiki
│   ├── cognition/      # S2 Harness v2, MemCell semantic distiller, Personal Wiki, Playbooks, SEAMS P0–P4
│   ├── ports/          # pi-ai routing, 4-CLI handoff, Email/CalDAV/MCP, ASR, Nodes/Relay, Silan Connect
│   └── ui/             # 7-layer pure Props-Only @silan/ui (177 tokens, 37 components, 6 logos, Gate v2)
├── apps/
│   ├── daemon/         # Single-authority local daemon (HTTP + WS + SSE + static SPA hosting)
│   ├── cli/            # Headless CLI (silan space/chat/note/cloud/daemon/tui)
│   ├── web/            # React 19 + Vite 8 workspace app (lossless code-split build -> apps/web/dist/)
│   └── website/        # Bilingual marketing website (silan.io / silan.io/en)
├── distribution/
│   └── npm/            # Zero-dep @eremion/silan npm launcher (SHA-256 verified runtime bootstrap)
├── config/             # Hot-reloadable S2 Markdown prompts, soft harness policies & model catalog
├── evals/              # Deterministic cognitive & S2 harness resilience benchmarks
├── tests/              # 145 test suites: kernel, security, fuzz, boundary, Gate v2, Cloud Connect & release
└── docs/               # Product direction, architecture specs, brand & design system contracts
```

</details>

---

## Current Baseline & Road to `v0.6`

We separate **mechanically verified facts** from **daily-use milestones** — check [NOW.md](./docs/product/NOW.md) and [JOURNEYS.md](./docs/product/JOURNEYS.md) for the full audit trail:

- **Delivered & Verified (`v0.5.9` Unified Main)**:
  - **762/762** root tests (145 suites) + **`eval:v02`** blind stop-loss gate + **31/31** `@silan/ui` + **91/91** `@silan/web` + **`@silan/website`** bilingual build + **Gate v2** (`177` tokens / `37` components / `6` logos).
  - Full-stack **Memory & SEAMS P0–P4**, **Note Revision Timeline**, **Cross-Canvas Live Block Transclusion**, **Persisted Sovereign Execution Policy**, **Optional Ring-2 Silan Connect** (`relay.silan.io` + `clerk.silan.io` + `cloudflared` + `WelcomeView` cloud credential exchange), lossless code-split web bundle, and **`@eremion/silan` v2** npm release pipeline.
- **Next for `v0.6` Daily Use** ([Roadmap](./docs/architecture/ROADMAP.md#direction-review)):
  - `Tauri v2` desktop thin shell (`F-09.01`), browser clipper (`F-03.05`), multi-platform installers & auto-rollback (`F-09.03`), Android `silan-ime` M5 live pairing (`F-04.02`–`F-04.04`), `app.silan.io` cutover, and 14-day real-model daily use (`F-09.04`).

---

## Documentation

| Area | Key Documents |
| :--- | :--- |
| **Product & Direction** | [Product Direction](./docs/PRODUCT_DIRECTION.md) · [Current Status (NOW)](./docs/product/NOW.md) · [User Journeys](./docs/product/JOURNEYS.md) · [PRODUCT.md](./PRODUCT.md) |
| **Architecture & Safety** | [AGENTS.md](./AGENTS.md) · [ARCHITECTURE.md](./docs/architecture/ARCHITECTURE.md) · [KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) · [KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) · [SECURITY.md](./SECURITY.md) |
| **Design & Engineering** | [DESIGN.md](./DESIGN.md) · [DESIGN_SYSTEM.md](./docs/design/DESIGN_SYSTEM.md) · [BRAND_GUIDELINES.md](./docs/brand/BRAND_GUIDELINES.md) · [TECH_STACK.md](./docs/architecture/TECH_STACK.md) · [DEV_WORKFLOW.md](./docs/DEV_WORKFLOW.md) |
| **Roadmap & Releases** | [ROADMAP.md](./docs/architecture/ROADMAP.md) · [FEATURE_MAP.md](./docs/architecture/FEATURE_MAP.md) · [MEMORY_RSI_PLAN.md](./docs/architecture/MEMORY_RSI_PLAN.md) · [RELEASE.md](./docs/RELEASE.md) |

---

<div align="center">
  <img src="./apps/website/public/art/couture/closing.jpg" width="100%" alt="Silan, as I will call you for now." />
  <br /><br />
  <p><em>"Silan, as I will call you for now."</em></p>
</div>

## License & Trademark

- **Source Code**: Licensed under the [**Apache License, Version 2.0**](./LICENSE).
- **Trademarks & Brand Assets**: Per Section 6 of the Apache License 2.0 and [**NOTICE**](./NOTICE), the **Silan / 思兰** name, tagline, and **Quarter Forget-Me-Not in Liquid Glass** (Canon C-B) visual identity remain reserved trademarks of the author (`Lev Nyo / K1ym`). Forks and derivative distributions are welcome under Apache-2.0 with a distinct name and distinct branding.
