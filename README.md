<div align="center">
  <a href="https://silan.io">
    <img src="./docs/brand/readme-hero-21x9.jpg" width="100%" alt="Silan（思岚）— The Agentic OS" />
  </a>

  <br /><br />

  <p>
    <img src="./packages/ui/logo/silan-logo-quarter-glass.svg" width="22" height="22" alt="Silan" align="absmiddle" />
    &nbsp;<strong>Silan（思岚）· The Agentic OS · Reach everything meant for you.</strong><br />
    <em>People and agents share one desk. The system governs boundaries; she brings judgement within them.</em>
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> &nbsp;|&nbsp;
    <a href="https://silan.io/en/">Website</a> ·
    <a href="https://app.silan.io">Web App</a> ·
    <a href="https://github.com/K1ym/silan/releases">Releases (`v2.0.0-alpha`)</a> ·
    <a href="./docs/product/NOW.md">Live Status</a> ·
    <a href="./docs/architecture/ROADMAP.md#direction-review">Roadmap</a>
  </p>

  <p>
    <a href="https://github.com/K1ym/silan/actions/workflows/ci.yml"><img src="https://github.com/K1ym/silan/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://github.com/K1ym/silan/releases"><img src="https://img.shields.io/badge/Release-v2.0.0--alpha-164CE0.svg?style=flat-square" alt="Release v2.0.0-alpha" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-111113.svg?style=flat-square" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-111113.svg?style=flat-square" alt="Node.js >= 24" />
    <img src="https://img.shields.io/badge/Architecture-4--Ring_Microkernel-111113.svg?style=flat-square" alt="4-Ring Microkernel" />
  </p>
</div>

<br />

> **Silan keeps the understanding, experiences, and work with you that are worth continuing.**
> *Her memory carries the past, her judgement answers the present, her actions take part in the future.*

Chat windows forget by tomorrow. Separate tools split your work from your agents. Unbounded automation breaks trust — while endless confirmation popups kill flow.

**Silan（思岚）** is an open-source, **local-first Agentic OS** built for real long-term human use — not demo theater. Writers, researchers, founders, designers, shop owners, PMs, and engineers all work on the same desk alongside a native agent whose memory, judgement, and execution compound safely over months.

---

## Why Silan — Not Another Chat Wrapper or IDE Fork

| What Breaks Today | How Silan Solves It |
| :--- | :--- |
| **Chat forgets & tools drift apart** | **One Shared Desk**: Dynamic Notes (human-block protection, full revision timeline & diff/restore), Infinite Canvas with live cross-canvas block transclusion, declarative `SurfaceSpec` tools, and `Today` — edit any line directly and Silan follows without overwriting your work. |
| **Opaque "AI memory" that never truly forgets** | **5-Scope White-Box Memory + True Cryptographic Forgetting**: Scoped disclosure (`global / space / conversation / bot / botInSpace`), `512d Int8` hybrid vector + CJK FTS5 recall, 3-tier progressive index, Personal Wiki compilation (`≤ 5%` daily budget), SEAMS self-evolution (`P0–P4`), and **Ring-0 KEK destruction** on Forget. |
| **Either blind autonomy or approval fatigue** | **Calm Autonomy Behind Hard Boundaries**: Routine reversible edits flow quietly with honest receipts and conflict-safe 1-click undo; real spend, external sending, and irreversible actions stop cleanly at a single **Ring-0 2PC confirmation slip**. Zero-plaintext secret vault + Aho-Corasick leak firewall + Linux `bwrap --unshare-all`. |
| **Cloud lock-in & mandatory logins** | **Local-First, Optional Remote (`Silan Connect`)**: Works 100% offline on your own machine (`~/.silan-data`) with open Markdown/JSON export and zero mandatory cloud account. When you want cross-device remote access, opt in to **Silan Connect** (Clerk + Cloudflare Tunnel via `relay.silan.io`). |
| **Single-vendor model & executor lock-in** | **Neutral Model Routing + Optional Local CLI Harness Scanning**: Bring OpenAI, Anthropic, Google Gemini, DeepSeek, OpenRouter, or any local OpenAI-compatible gateway (`@earendil-works/pi-ai`). Run the built-in governed **`S2` Core**, or let Silan automatically detect optional local CLI harnesses (`codex`, `claude`, `pi`, `agy acp`) installed on your machine — zero bundled proprietary agent SDKs. |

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

## Quick Start (`v2.0.0-alpha`)

### Option A · Windows 10 / 11 (x64) Desktop Installer

Download the latest **`Silan_2.0.0-alpha.*_x64-setup.exe`** pre-release desktop installer from [**GitHub Releases**](https://github.com/K1ym/silan/releases):

- Ships the native **Tauri v2** Windows desktop shell (`apps/desktop`) with an embedded, SHA-256 verified **Node.js 24 LTS** runtime and local single-authority daemon — no separate Node.js installation required.
- Verify installer integrity against `DESKTOP-SHA256SUMS.txt` attached to each GitHub Release.

### Option B · macOS, Linux & Run Directly from Source (`Node.js ≥ 24`)

macOS and Linux desktop installers are upcoming; today, macOS, Linux, and source users run directly from source with **Node.js 24+** (native TypeScript stripping + built-in `node:sqlite`):

```bash
# 1. Clone and install dependencies
git clone https://github.com/K1ym/silan.git
cd silan
npm install
npm --prefix packages/ui install && npm --prefix apps/web install

# 2. Run in live development mode (`npm run dev` / isolated worktree preview)
npm run dev:worktree
# (or run Vite dev server directly inside apps/web: `npm --prefix apps/web run dev`)

# 3. Or build & start the local production daemon (`npm start` workflow on http://127.0.0.1:4731)
npm --prefix apps/web run build
node apps/cli/src/bin.ts daemon start --data-dir ~/.silan-data --web-dist ./apps/web/dist
```

<details>
<summary><strong>Run Full Verification & Packaging Gates</strong></summary>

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
```

</details>

---

## 4-Ring Microkernel Architecture

Silan enforces a strict one-way dependency DAG verified automatically in CI (`BOUNDARY-1..5`, `BOUNDARY-UI`, `BOUNDARY-ROUTE-NO-SQL`, `tsconfig.contracts-browser.json`, and Design System Gate v2):

```mermaid
flowchart TD
    R2["Ring-2 · Thin Ports & Clients<br/>apps/desktop (Tauri v2) · apps/daemon · apps/cli · packages/ports (pi-ai / Optional Local CLI Scanning / MCP / Silan Connect) · packages/ui (224 tokens / 42 components) · apps/web (React 19) · apps/website"]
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
│   ├── ports/          # pi-ai routing, optional local CLI harness scanning, Email/CalDAV/MCP, ASR, Silan Connect
│   └── ui/             # 7-layer pure Props-Only @silan/ui (224 tokens, 42 components, 6 logos, Gate v2)
├── apps/
│   ├── desktop/        # Tauri v2 native desktop thin shell (Windows x64 alpha installer + embedded Node 24)
│   ├── daemon/         # Single-authority local daemon (HTTP + WS + SSE + static SPA hosting)
│   ├── cli/            # Headless CLI (silan space/chat/note/cloud/daemon/tui)
│   ├── web/            # React 19 + Vite 8 workspace app (lossless code-split build -> apps/web/dist/)
│   └── website/        # Bilingual marketing & download website (silan.io / silan.io/en)
├── distribution/
│   └── npm/            # Zero-dep @eremion/silan launcher staging & SHA-256 verification scripts
├── config/             # Hot-reloadable S2 Markdown prompts, soft harness policies & model catalog
├── evals/              # Deterministic cognitive & S2 harness resilience benchmarks
├── tests/              # Kernel, security, fuzz, boundary, Gate v2, desktop packaging & Cloud Connect suites
└── docs/               # Product direction, architecture specs, brand & design system contracts
```

</details>

---

## Current Baseline (`v2.0.0-alpha`) & Road Ahead

We separate **mechanically verified facts** from **daily-use milestones** — check [NOW.md](./docs/product/NOW.md) and [JOURNEYS.md](./docs/product/JOURNEYS.md) for the full audit trail:

- **Delivered & Verified (`v2.0.0-alpha` Unified Main)**:
  - Unified SemVer **`v2.0.0-alpha`** across workspace packages, **Tauri v2 Windows x64 Desktop** (`apps/desktop`, zero bundled `@openai/codex-sdk`, automatic optional local CLI harness scanning), **`@silan/ui` Gate v2** (`224` tokens / `42` components / `6` logos), **`@silan/web`**, and bilingual **`@silan/website`**.
  - Full-stack **Memory & SEAMS P0–P4**, **Note Revision Timeline**, **Cross-Canvas Live Block Transclusion**, **Persisted Sovereign Execution Policy**, **Optional Ring-2 Silan Connect** (`relay.silan.io` + `clerk.silan.io` + `cloudflared`), and lossless code-split web bundle.
- **Next Daily-Use Milestones** ([Roadmap](./docs/architecture/ROADMAP.md#direction-review)):
  - Signed macOS & Linux desktop installers (`F-09.03`), browser clipper (`F-03.05`), Android `silan-ime` M5 live pairing (`F-04.02`–`F-04.04`), and 14-day real-model daily use (`F-09.04`).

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
- **Trademarks & Brand Assets**: Per Section 6 of the Apache License 2.0 and [**NOTICE**](./NOTICE), the **Silan / 思岚** name, tagline, and **Quarter Forget-Me-Not in Liquid Glass** (Canon C-B) visual identity remain reserved trademarks of the author (`Lev Nyo / K1ym`). Forks and derivative distributions are welcome under Apache-2.0 with a distinct name and distinct branding.
