# Silan Clean-Room Tech Stack & Architecture Contracts

> **2026-12-29** · See the [backend priorities](ROADMAP.md#backend-priorities) and [current evidence](../product/NOW.md). Earlier component trials document the tested version only. The repository manifests and lockfiles determine active dependencies.

---

## 1. Monorepo Package Layout & Strict One-Way DAG

All source files under `packages/*/src/**/*.ts(x)` and `apps/*/src/**/*.ts(x)` obey the `1,000 LOC` cohesion self-audit threshold (`COHESIVE_FILE_ALLOWLIST` for justified single-concept deep modules) and strict one-way import DAG (`tests/boundary.test.ts`).

```text
silan/
├─ packages/
│  ├─ kernel/      [Ring-0]   Frozen (v0.1 → v0.1.1). V/A/R/E/P microkernel. Zero npm deps, zero business terms.
│  ├─ vm/          [Ring-1]   Frozen. 7+1 closed combinators + non-blocking taps. Depends ONLY on kernel.
│  ├─ sandbox/     [Ring-2s]  Hardened async Linux bwrap (`--unshare-all`, `--tmpfs /home`, allowlist `--ro-bind`, `AbortSignal`), env whitelist, harness closure hashing.
│  ├─ contracts/   [Shared]   Browser-safe `@silan/contracts` (`tsconfig.contracts-browser.json` + `BOUNDARY-3`): Zod v4 schemas (Space, Bot, Mandate, Deliberation, Memory, Playbook V2, Shared Space, S2 Policy, IME-M5, G1 C-1..C-5, 122 WS events).
│  ├─ secrets/     [Ring-1.5] Persistent local 0600 KEK unlocker, CredentialVault, RAM RuntimeCredentialLease, Aho-Corasick leak firewall, streaming prefix-sensitive OutputRedactor.
│  ├─ memory/      [Ring-1.5] Rebuildable 5-scope disclosure memory projection, CJK trigram FTS5, L0/L1/L2 budgeter, archive/wake forgetting, access log, shred subscriber (`v0.5.5`: Memory 2.0 + Personal Wiki).
│  ├─ notes/       [Ring-1.5] Canonical block-note store (base_revision lock, block authorship, Markdown export; zero UI deps; `v0.5.5`: Personal Wiki + Infinite Canvas & Surface block integration).
│  ├─ cognition/   [Ring-1.5] SituationFrame, LivingSynthesis, TensionCard, Deliberation, Commitment, PlanSteps, Trust Amortization, S2 self-hosted loop, Playbook V2.
│  ├─ ports/       [Ring-2]   Thin ExecutorPorts: pi-ai model gateway, model catalog & EmbeddingPort, plain-folder 2PC + encrypted pre-image, 4-CLI lossless handoff, MCP, Email/CalDAV, IME-M5, Nodes & E2EE Relay (managed browser transition depends on desktop control).
│  └─ ui/          [Active FE-W1b/c/d] 7-layer `@silan/ui` (Gate v2: 232 CSS tokens, 50 real exports across all 6 layers `foundation`/`primitives`/`brand`/`components`/`ai`/`patterns` + 3 Logos, Vitest 65/65 PASS; React 19 + CSS Variables/Modules/`@layer` + `@base-ui/react` + `lucide-react` + `motion`).
├─ config/
│  ├─ s2/          [Assets]   Externalized hot-reload Markdown prompts & JSON soft harness policies (`v0.5.1`).
│  └─ models/      [Assets]   Builtin 35-model `chat / embedding / rerank / asr` capability & pricing catalog (`v0.5.5`).
├─ apps/
│  ├─ daemon/      [Host]     Single-authoritative daemon (Hono HTTP + SSE + monotonic WS + `/mcp/memory` + restart reconciliation + narrow-scope pairing/IME-M5 + Node dispatch + S2 asset loader + `rg` doc search).
│  ├─ cli/         [Entry 1]  Headless terminal client & cross-window relay CLI (`brief` / `get` / `decide` / `remember`); optional interactive TUI (`silan tui`) recorded as candidate terminal entry.
│  ├─ web/         [Complete FE-W1..W3b @ ef6eecf] `@silan/web` React 19 + Vite 8 + Vitest full Web client (main workbench, Today/widgets, Wiki/Memory 2.0, `D3③`, Shared Spaces, C1 evolution, lazy `@xyflow/react@13.1.0` MIT canvas [`0 KB` non-canvas], B3 relay/nodes, multimodal upload, email preview, payment 2PC, rollback, Mobile PWA) consuming `@silan/ui` (50 components / 232 tokens) & browser-safe `@silan/contracts` (`80/80` PASS: `46+24+2+4+4` + `test:e2e:g2` PASS; `.silan/dist-next/` `282.51 kB` `index` + `246.44 kB` lazy `xyflow-canvas-vendor` + `manifest.webmanifest`, `0 chunk warnings`, deployed `fd0f6d0` `apps/web/dist/` untouched).
│  ├─ ui-docs/     [Active FE-W1b/c/d] Vite 8 + React 19 lightweight Studio (port `4175`, `0 chunk warnings`, zero business wiring / zero daemon I/O) showcasing all 50 `@silan/ui` exports (`brand`/`components`/`ai`/`patterns`) per `docs/design/DESIGN_SYSTEM.md`.
│  └─ desktop/     [planned]  Evaluating `Tauri v2` (Rust high-performance thin shell reusing `apps/web`) as preferred alternative over Electron in v0.6 (GPUI only as candidate ultra-fast global launcher bar, no full GPUI UI rewrite); on-demand cross-app control in v0.7.
└─ evals/          [Verify]   Equal-budget blind evals (vs raw CLI + STATE.md) + continuity/secret/erasure/lightweight regressions.
```

**Strict Dependency Order (enforced by CI boundary test)**:
`kernel` → `vm` → `contracts` → `secrets` → `memory` → `notes` → `cognition` → `ports` → `apps/daemon` → `apps/{cli,web,desktop}`.
- `packages/cognition` and `packages/memory` never import `node:fs`, `node:http`, or `node:child_process` directly.
- `apps/web` never touches SQLite or local executors directly; all calls flow through browser-safe `@silan/contracts` (enforced by `tsconfig.contracts-browser.json` + `BOUNDARY-3` zero Node globals) to `apps/daemon`.

---

## 2. Ring-0 Truth vs. Ring-1.5 Projection Integration Contract

To prevent Ring-0 cryptographic erasure from conflicting with fast Ring-1.5 relational/FTS5 queries:

1. **Ring-0 owns Truth, Authority, Budgets, Effects & Erasure**:
   - Truth anchors, V-chain commitments, `authority_epoch`, resource reservations, 2PC effect state, and `compartment_id` / `dek_id` lifecycle live exclusively in `packages/kernel` (zero business terms).
2. **Ring-1.5 owns Rebuildable Business Projections**:
   - `memory_entries`, `memory_fts`, `memory_note_index`, `memory_access_log`, `living_synthesis`, `tension_cards`, `situation_frame`, and `commitments` live in Ring-1.5 tables, tagged with their governing `compartment_id`.
   - When Ring-0 executes `shredCompartment` / `tombstone`, Ring-1.5 handles the deterministic hook in the **same atomic transaction**: hard-deleting matching projection rows, running `INSERT INTO memory_fts(memory_fts) VALUES('optimize')`, and selectively invalidating affected conversation checkpoints.

---

## 3. Verified External Dependencies & Replacement Boundaries

| Concern | Selected Package & License | Rationale | Replacement Boundary |
| :--- | :--- | :--- | :--- |
| Schema & Validation | `zod` (v4, MIT) + `@silan/contracts` (`tsconfig.contracts-browser.json` + `BOUNDARY-3`, `DAEMON_EVENT_TYPES = 122`) | Unified runtime validation, browser-safe RPC contracts, G1 C-1..C-5 schemas, and LLM tool schemas | Zero Effect-TS framework lock-in; zero Node globals in `packages/contracts/src/**` |
| Daemon HTTP + Realtime | `hono` + `ws` (MIT) | Thin, fast, zero-magic transport for web, mobile, IME, and Nodes | Routes stay thin adapters over `packages/*` |
| Multi-Provider LLM (`S1/S2`) | `@earendil-works/pi-ai` (MIT) | Unified streaming, thinking effort, prompt-cache accounting, cost telemetry across providers | Wrapped in `ModelPort`. See [Pi components and S2 evaluation](#33-pi-components-and-s2-evaluation) for the dependency boundary |
| Local Storage & Search | Node.js built-in `node:sqlite` + FTS5 (`sqlite-vec` MIT/Apache optional later) | Zero native C++ build fragility; clean WAL/VACUUM/secure_delete control | Phase 1 uses FTS5 + decay + structural predicates; reserve `memory_embeddings` table without bundling ONNX |
| Heavy Executors, Legacy Managed Browser & MCP (`v0.4` Wave C) | `@openai/codex-sdk` (Apache-2.0), `@earendil-works/pi-coding-agent` (MIT), `@agentclientprotocol/sdk` (Apache-2.0), `@playwright/mcp` (`createConnection` + `InMemoryTransport`, Apache-2.0) + `playwright-core` (Apache-2.0), `@modelcontextprotocol/sdk` (`OAuthClientProvider`, `StreamableHTTPClientTransport`, MIT), `modelcontextprotocol/registry` `server.json` (MIT) | Official permissive SDKs behind streaming `ExecutorPort` and 1-click OAuth MCP connectors; `@anthropic-ai/claude-agent-sdk` is strictly prohibited (`BOUNDARY-2`)—bridge `claude` CLI via isolated zero-SDK subprocess flags | External CLIs are optional heavy tools beside `S2`; Keep `@playwright/mcp` / `playwright-core` for current managed browsing. Reassess headless fallback and visual QA when the [desktop control milestone](ROADMAP.md#direction-review) has a verified replacement. |
| Email, Calendar & OAuth Connectors (`v0.4` Second-Half) | `imapflow@2.12.2` (MIT) + `mailparser@3.15.4` (MIT) + `nodemailer@10.6.7` (MIT-0); `tsdav@2.5.0` (MIT) + `node-ical@0.27.7` (Apache-2.0) + `rrule@2.8.1` (BSD-3-Clause) + `ical-generator@11.1.4` (MIT) + `oauth4webapi@3.8.9` (MIT, 0-dep) | Spec-complete `CONDSTORE`/`UIDVALIDITY`/`IDLE` (DNS-pinned raw TCP sockets), CalDAV `sync-token` (RFC 6578), offline `.ics` parsing + bounded recurrence rules (`<= 500`/event, no `FREQ=SECONDLY`), and zero-dep WebCrypto PKCE (`S256`) OAuth without heavy cloud SDK bloat, deprecated `arctic`, or MPL-2.0 `ical.js` | Outbound sends & calendar writes stay strictly gated behind Ring-0 2PC (`Needs Confirmation / 待确认`, `Export` cap) + Outbound Leak Firewall |
| Outbound Leak Firewall (`packages/secrets`, `v0.4` Second-Half) | `modern-ahocorasick@3.2.0` (MIT, 0-dep) + curated Gitleaks (MIT) rule patterns + Shannon entropy + multi-encoding normalization views | Linear-time `O(N + hits)` pre-filtering over ~40 Gitleaks anchors + active Vault secret variants (replacing `O(N * M)` scans) with zero online egress (excludes AGPL-3.0 `TruffleHog`) | Wrapped in `packages/secrets/src/leak-firewall.ts` + `OutputRedactor`; paired with RAM-only `RuntimeCredentialLease` |
| Node Relay & E2EE Crypto (`v0.4` Second-Half) | Node.js built-in `node:crypto` + `@noble/curves` (MIT) + `@noble/ciphers` (MIT) | Audited pure-JS X25519/Ed25519/AEAD primitives for cross-device standby relay & E2EE envelopes without native C++ build fragility | Wrapped behind Ring-2 transport ports; never weakens Ring-0 KEK isolation |
| Sandbox Hardening (`packages/sandbox`, Shipped `v0.4` 2H / `v0.5`) | `@anthropic-ai/sandbox-runtime` (verified **Apache-2.0**, reference architecture) + Linux `bwrap` / Landlock | Shipped async `spawn` + `AbortSignal`, `--unshare-all`, `--tmpfs /home`, minimal allowlist `--ro-bind`, and Unix-socket egress/MCP proxy (`v0.5` Wave E2), sealing host `~/.silan-data` & `~/.ssh` | Keeps `packages/sandbox` thin, non-blocking, and zero ambient host-home exposure |
| Frontend Editor, Streaming Markdown & Code (`fd0f6d0` historical, retired) | `react` 19 + `vite` 8 + `tailwindcss` 4 + `@tiptap/core` v3 (`@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-drag-handle-react`, `@tiptap/suggestion`, MIT) + `streamdown` (`@streamdown/code`, `@streamdown/cjk`, Apache-2.0) + `shiki` (`createJavaScriptRegexEngine` + Web Worker + `@shikijs/stream`, MIT) + lazy `@codemirror/state` / `@codemirror/view` (MIT) | Historical `fd0f6d0` frontend selection (no longer constrains new frontend); canonical note data stays in `packages/notes` (`NoteBlock[]` + `baseRevision`) | Canonical note data stays in `packages/notes`; new frontend & editor selection TBD |
| Frontend State & Server Cache (`fd0f6d0` historical, retired) | `@tanstack/react-query` v5 (MIT) + `zustand` v5 (MIT) | Historical `fd0f6d0` selection (retired from working tree) | [Web contract drift and refresh gaps](ARCHITECTURE.md#3-六条关键链路源码深审) remain acceptance constraints for any future client |
| Frontend UI Primitives, Styling, Icons, Lazy Canvas, Full Web Client, Studio & Plan A Re-tooling (`main @ 3639d55` + active branch `feat/fe-v2-coss-studio`) | **On `main @ 3639d55` (`FE-W1..W3b @ ef6eecf`)**: `react` 19 + native CSS Variables/Modules/`@layer` + `@base-ui/react` (`^1.10.0`, MIT) + `lucide-react` (`^1.96.0`, ISC) + `motion` (`^15.0.3`, MIT) + lazy `@xyflow/react` (`^13.1.0`, MIT, `apps/web` only) + Vite 8 + Vitest + `oxc-parser` & `postcss` Gate v2. **Active Plan A Re-tooling (isolated branch `feat/fe-v2-coss-studio`, NOT yet merged to `main`)**: `Tailwind CSS v4` + `coss ui` + `shadcn Base` + `Dice UI` (native Base UI) + `Tiptap v3` + `prompt-kit` + `Streamdown/Shiki` + `SmoothUI / Motion Primitives` (MIT/Apache-2.0, zero `@radix-ui/*`, explicitly excluding `Vercel AI Elements`) | On `main @ 3639d55`: `packages/ui` `65/65`, `apps/web` `80/80` + `test:e2e:g2` PASS (`.silan/dist-next/` `282.51 kB` `index` + `246.44 kB` lazy `xyflow-canvas-vendor` [`0 KB` non-canvas]), `apps/ui-docs` `0 chunk warnings`, root `540/540` PASS (`BE-W4` CI `#51904012312` green). After Lev's hands-on review found pure CSS Modules below flagship bar, Plan A re-tooling (deeply referencing Craft 3.x real-device UX) passed R2 review for Step 0 + Step 1 on `feat/fe-v2-coss-studio` and is in Step 1 v2.1 polish pending Lev approval before Step 2 main workbench | On `main`: enforced by Gate v2 (`docs/design/ui-manifest.json` `schemaVersion: 2`, `tests/design-system.test.ts`, Ring-0/1 zero external deps). Plan A relaxes CSS Modules restrictions on its branch via Step 0 while preserving zero `@radix-ui/*`, no `Vercel AI Elements`, and zero business I/O in `packages/ui`; merged only after Lev sign-off |
| Frontend Realtime & SSE (`fd0f6d0` historical, retired) | `partysocket` (MIT) + `eventsource-parser` (MIT) | Historical `fd0f6d0` selection (retired from working tree) | Backend monotonic cursor catch-up protocol (`WsHub`) remains active |
| `v0.5` Core Backend (`S2`, 4-CLI Handoff, External Memory MCP, Playbook V2, Shared Spaces, `rrule` Worker) | **0 new mandatory deps** — reuses installed `@earendil-works/pi-ai` (MIT), `@modelcontextprotocol/sdk@1.32.3` (`McpServer` + `WebStandardStreamableHTTPServerTransport` + `StdioServerTransport`, MIT), `@openai/codex-sdk` (Apache-2.0), `@earendil-works/pi-coding-agent` (MIT, optional `pi` harness only), `@agentclientprotocol/sdk@2.15.0` (Apache-2.0), `diff` (BSD-3), `@noble/{curves,ciphers}` (MIT), Node built-in `node:worker_threads` (`eval: true` isolation for `rrule`) | Zero dependency bloat; `S2` composes cleanly on `ModelPort` + frozen Ring-1 `packages/vm` (never wrapping `pi-coding-agent`'s opaque loop); Memory MCP binds natively to Hono `c.req.raw`; Shared Spaces reuse Wave D2 `E2eeEnvelopeV1` + blind `StandbyRelay` | Zero Ring-0/1 edits; `S2` pure loop in `packages/cognition` (Rank 6), tool backends wired in `apps/daemon` (Rank 8) preserving `BOUNDARY-3` |
| Frontend Offline Pairing QR (`fd0f6d0` historical) & On-Demand Motion (`AAAAA` locked) | `motion@^15.0.3` (MIT, active on-demand behind `packages/ui/src/primitives`); `uqr@0.1.3` (MIT, historical `fd0f6d0` pairing QR, retired) | 85% motion stays native CSS Transitions/WAAPI while `motion` is re-approved on-demand behind `primitives` in `FE-W1b/c/d`; pairing QR re-enters Build vs. Adopt in `FE-W2/W3` | Isolated behind `packages/ui/src/primitives` (`primitivesAdapterPackages` Gate v2 allowlist) per [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md) |
| `v0.5.5` Craft, `Today`, Personal Wiki, Infinite Canvas & `SurfaceSpec` (Lev Approved 2026-12-21; `FE-W3b @ ef6eecf` Lazy Canvas Adopted) | **Lazy `@xyflow/react@^13.1.0` (MIT) newly approved & landed in `apps/web` `FE-W3b @ ef6eecf`** (separate `xyflow-canvas-vendor` `246.44 kB` chunk, `0 KB` on non-canvas initial load); remaining `fd0f6d0` historical UI locks retired (`@tiptap/extension-table`, `@daypicker/react` + `date-fns`, `zundo`, `@dagrejs/dagre`, `@tanstack/react-table`, `@visx/xychart`, `@atlaskit/pragmatic-drag-and-drop`). **Backend candidates (install per wave, still valid)**: `remark-parse` + `remark-wiki-link` (MIT) + `yaml` (ISC), `sqlite-vec@0.1.9` (`MIT OR Apache-2.0`, Phase 2 `>20k`), `jsep@1.6.0` (MIT, `3.5 KB` zero-`eval` AST, candidate only) | `jsep` was a candidate only. The current [formula parser](../../packages/contracts/src/v055-surface-formula.ts) is local and bounds tokens, depth and length. `Today` Daily Note & `"surface"` block live inside `packages/notes` (`note_space_mounts` multi-space zero-copy mount, Obsidian JSON Canvas 1.0 `.canvas` interop, [deletion limits](KERNEL_LIMITS.md)) | Every library wrapped behind thin Silan ports (`SilanCanvasPort`, `VectorIndexPort`, `SurfaceCatalog`); strictly excludes `tldraw`, `BlockSuite`, `elkjs`, `Yjs`, `expr-eval`, `filtrex`, `mathjs`, `react-grid-layout` |
| Desktop Thin Shell & Next-Gen Skydive-Class Computer Use (`v0.6` shell evaluating `Tauri v2`; `v0.7` cross-app control) | Evaluating **`Tauri v2`** (Apache-2.0/MIT, Rust high-performance thin shell reusing `apps/web` over local HTTP/WS) as preferred high-performance alternative over heavyweight Electron (no full GPUI UI rewrite; GPUI kept only as future ultra-fast global launcher bar candidate; optional interactive `silan tui` recorded) + Ring-2 `DesktopUsePort` evaluating permissive native backends (**`DeskDive`** Apache-2.0 single Rust binary `<6ms` capture / stdio MCP or **`@trycua/cua-driver`** MIT) + model-neutral **`LiveScreenPort`** (ring-buffer capture, click-through Cobalt `Guide` overlay, physical mouse/double-`Esc` takeover, anti-spoof Confirm, System-1 `Decide` fast router interface) | Reuses the exact `apps/web` frontend with lower memory/binary footprint than Electron (Electron retained as fallback if OS WebView/IME friction blocks `v0.6` daily use); replaces slow DOM-only Playwright loops with real cross-app OS Accessibility (`AX`/`UIA`) + visual grounding + realtime video/audio streaming | Zero hand-rolled OS capture/input drivers; `@playwright/mcp` demoted to optional headless-VPS fallback & dev-only visual QA; all irreversible desktop actions remain bound to Ring-0 **待确认** physical confirmation |

### 3.1 Commodity Adoption Defaults (Outside Ring-0/1)

> **Policy (Approved by Lev, 2026-12-19)**: Ring-0 (`packages/kernel`) and Ring-1 (`packages/vm`) remain strictly zero-dependency. New code in Ring-1.5 / Ring-2 / CLI MUST adopt these defaults (or an equivalent permissive-licensed library approved in the Plan's **Build vs. Adopt** table). Existing pre-policy modules (`clipper/html-extract.ts`, `clipper/ssrf-guard.ts`, `ime/dpop.ts`, `notes/markdown.ts`, `cognition/regex-guard.ts`, `cli/argv.ts`) are migrated only in dedicated tasks—never via drive-by rewrites.

| Commodity Concern | Default Package & License | Notes |
| :--- | :--- | :--- |
| JWT / JWS / DPoP (`RFC 7515/9449`) | `jose` (MIT, zero-dep) | Avoid hand-rolled base64url/JWS parsers and signature plumbing |
| HTML Extraction & HTML→Markdown | `@mozilla/readability` (Apache-2.0) + `linkedom` (ISC) + `turndown` (MIT) | Avoid hand-rolled entity decoders and tag scanners |
| Markdown Parsing / AST | `marked` or `remark-parse` (MIT) | Prefer real AST/lexer over line-by-line regex parsers |
| IP / CIDR Classification & Safe HTTP / Proxy | `ipaddr.js` (MIT) + `undici` custom `Dispatcher` (MIT) (+ shared `local-pinning-proxy.ts` for Chromium) | Avoid custom IPv4/IPv6 bitmask tables, redirect loops, and DNS-rebinding TOCTOU across both `streamable_http` MCP and Managed Browser |
| CLI Argument Parsing | Node.js built-in `node:util` `parseArgs` (or `citty` / `commander`, MIT) | Avoid manually maintained flag sets |
| Safe User Pattern Matching | Exact/prefix/FTS5 predicates first; `redos-detector` (MIT) or `re2` (BSD) if user regex is required | Avoid hand-rolled static ReDoS analyzers |
| OAuth 2.0 / PKCE & Email / CalDAV Protocols | `oauth4webapi@3.8.9` (MIT, 0-dep), `imapflow@2.12.2` / `mailparser@3.15.4` (MIT), `nodemailer@10.6.7` (MIT-0), `tsdav@2.5.0` (MIT), `node-ical@0.27.7` (Apache-2.0), `rrule@2.8.1` (BSD-3-Clause), `ical-generator@11.1.4` (MIT) | Standard `v0.4` second-half connector stack (`oauth4webapi` replaces deprecated `arctic`); zero hand-rolled MIME/IMAP/iCalendar/OAuth parsers |
| Multi-Pattern Linear Secret Scanning (`packages/secrets`) | `modern-ahocorasick@3.2.0` (MIT, 0-dep) | Single-pass `O(N + hits)` Aho-Corasick pre-filter for Outbound Leak Firewall & Vault redaction |
| E2EE Primitives (`v0.4` Second-Half Relay) | Node.js built-in `node:crypto` + `@noble/curves` (MIT) + `@noble/ciphers` (MIT) | Audited pure-JS cryptography where built-in WebCrypto/Node APIs need portable curve/cipher helpers |

### 3.2 Explicitly Excluded Packages & License Red Lines

> The following packages/projects are **explicitly excluded** from `package.json` and core source code (verified via online license & maintenance audit, 2026-12-19):

| Excluded Package / Project | Reason / Verified License Risk | Approved Silan Replacement |
| :--- | :--- | :--- |
| **`@anthropic-ai/claude-agent-sdk` / `Vercel AI Elements` / `@radix-ui/*`** | Commercial-locked terms (`claude-agent-sdk`, `BOUNDARY-2`); Plan A frontend explicitly rejects `Vercel AI Elements` and `@radix-ui/*` (native Base UI only) | Compliant zero-SDK `claude` CLI subprocess bridge (`ClaudeCliExecutorAdapter`, strict isolation flags); Plan A native Base UI stack (`coss ui` + `shadcn Base` + `Dice UI` + `prompt-kit` + `Streamdown/Shiki`) |
| **`BlockNote`** | **MPL-2.0** (file-level copyleft avoided in core) | New frontend editor selection TBD per [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md) (`fd0f6d0` historical: `@tiptap/core` v3, retired) |
| **`ical.js`** | **MPL-2.0** (file-level copyleft avoided in core; mechanized in `BOUNDARY-2`/`BOUNDARY-3`) | `node-ical@0.27.7` (Apache-2.0, offline `parseICS` only) + `rrule@2.8.1` (BSD-3-Clause) + `ical-generator@11.1.4` (MIT) |
| **`arctic`** | **Deprecated (Jul 2026)** (official maintenance end-of-life; mechanized in `BOUNDARY-2`/`BOUNDARY-3`) | `oauth4webapi@3.8.9` (MIT, 0-dep WebCrypto OAuth 2.0/2.1 PKCE by `panva`) |
| **`Cherry Studio`** | **AGPL-3.0** (strong network copyleft; UX reference only, zero code copy) | Clean-room `apps/web` + `@earendil-works/pi-ai` (MIT) |
| **`Skyvern`** | **AGPL-3.0** (strong network copyleft) | In-process `@playwright/mcp` + `playwright-core` (Apache-2.0) + `InMemoryTransport` (MIT) |
| **`TruffleHog`** | **AGPL-3.0** (and online secret verification violates zero-egress invariant; mechanized in `BOUNDARY-2`/`BOUNDARY-3`) | `modern-ahocorasick@3.2.0` (MIT, 0-dep) + local Gitleaks (MIT) rule patterns + Shannon entropy + multi-encoding views in `packages/secrets` |
| **`Open WebUI`** | Commercial rebranding / non-permissive license clauses (UX reference only, zero code copy) | Clean-room `apps/web` + `apps/daemon` |
| **`Anytype`** | **ASAL 1.0** (non-OSI source-available; IA reference only, zero code copy) | Clean-room Space/View projection over `packages/notes` & `packages/memory` |
| **`vaul`** | **Unmaintained** (deprecated drawer library, React 19 friction) | `@base-ui/react` behind `packages/ui/src/primitives` (locked `AAAAA`, landed in `FE-W1` per [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md)) |
| **`basic-memory` / `Windmill` / `Zed` / `Restate` / `n8n` / `Dify`** | **AGPL-3.0 / GPL-3.0 / BSL-1.1 / SUL / Modified-Apache** (`v0.5` clean-room study ONLY — zero install, zero code copy) | Clean-room Silan `McpServer` (`silan://` resources), `AcpExecutorAdapter` (`fs/*` mediation), and `PlaybookDefinitionV2` over `PlanStore` |
| **`ts-mls` / `@assistant-ui/react`** | **Evaluated & Rejected (`v0.5`)** — unaudited MLS overkill for 3–5 users; duplicates faster `useStreamStore` pipeline | Host-mediated pairwise `E2eeEnvelopeV1` re-keying; streaming UI selection TBD per [DESIGN_SYSTEM.md](../design/DESIGN_SYSTEM.md) (`fd0f6d0` historical: `useStreamStore` + `streamdown`, retired) |
| **`tldraw` / `BlockSuite` / `elkjs` / `Yjs` / `expr-eval` / `filtrex` / `mathjs` / `react-grid-layout`** | **Evaluated & Excluded (`v0.5.5` Research)** — `tldraw` non-OSI commercial watermark; `BlockSuite` `MPL-2.0`; `elkjs` `EPL-2.0/GPL-3.0` + `2MB+`; `Yjs` tombstone resurrection conflicts with 0-byte Forget; `expr-eval` CVE-2025-12735/13204 RCE; `filtrex` `new Function()` CSP break; `mathjs` bloat + CVE-2026-41139; `react-grid-layout` 2D dashboard bloat | Backend: Obsidian JSON Canvas 1.0 + SQLite node rebasing and local bounded formula parser (`jsep@1.6.0` candidate only, `MemberExpression` banned). Frontend: approved lazy-loaded `@xyflow/react@^13.1.0` (MIT, `apps/web` `FE-W3b @ ef6eecf`, `0 KB` non-canvas initial load) + native CSS / on-demand `motion` behind `primitives` |

<a id="rust-evaluation"></a>

### Runtime evaluation for S2

S2 currently runs in TypeScript on Node. P2 compares a measured workload with a Rust implementation behind the same boundary. A full rewrite has no approval. Compare identical inputs and outputs, startup, steady-state latency, memory use where observable, and the cost of moving data across processes. Separate local work from model and network time. Require a demonstrated end-to-end benefit, compatible cancellation and recovery, and a way back before proposing migration. Desktop shell selection is independent of this decision.

### 3.3 Pi components and S2 evaluation

**2026-12-22** · Local execution and recovery trials support evaluating an S2 extension first. Before A2, verify effect reconciliation, revocation, selective deletion and exit costs. Keep earlier fork lessons in scope (Silan owns truth, grants, effects, and 0-byte Forget; external components stay behind thin replaceable ports).

| Component | Status from [manifest](../../package.json), [lockfile](../../package-lock.json) and source | Responsibility |
| --- | --- | --- |
| `@earendil-works/pi-ai` | Direct dependency (MIT) | [ModelPort](../../packages/ports/src/model/model-port.ts) uses it for model access and streaming. [S2](../../packages/ports/src/executor/s2-adapter.ts#L66) runs its own loop over this port and the frozen VM. |
| `@earendil-works/pi-coding-agent` | Direct dependency (MIT) | The optional [Pi executor](../../packages/ports/src/executor/pi-adapter.ts#L116) runs its own [worker](../../packages/ports/src/executor/pi-worker-entry.ts#L16). |
| `pi-agent-core`, `pi-tui`, `pi-mcp`, `pi-codemode`, `pi-schema`, `pi-telemetry` | Transitive dependencies | Direct integration needs a separate evaluation. |
| `@earendil-works/pi-durable` | Experimental 1.11.0 (MIT), isolated trial only | Background scheduling and wake-up. Replay still needs effect reconciliation. Selective deletion remains unproven. |
| `@earendil-works/pi-env` | 1.11.0 (MIT), isolated local trial only | Managed terminals require explicit revocation and cleanup. Remote execution on another device remains untested (`F-06.06`). |

Silan owns user data, task state, permission decisions, revocation, Forget and the user experience. Keep replaceable execution components behind thin ports. Compare identical inputs, model, permissions, budget and interruptions. Record whether each run produces the correct files and the final explanation after the human correction. Include an unassisted default run.

| Evaluation Dimension | Required Evidence & Pass Bar |
| --- | --- |
| Interruptions | Count forced human pauses, re-prompts, and decision clarity on the default path. |
| Duplicate effects | Verify replay, duplicate confirmation, and crash recovery keep committed writes, external dispatches, and spend charges idempotent and block blind retry on unknown outcomes. |
| Human handoff and takeover | Separate applied edits from unfinished follow-up work, preserve manual edits on undo, and keep artifact inspection, explicit stop, and direct completion working. |
| Exit and removal | Removing the candidate must keep produced artifacts readable, preserve revocation, 0-byte Forget, and undo, and allow returning to `S2` with one authorization source of truth. |
| Long-term maintenance cost | Measure adapter surface, upstream maintenance, security and redaction upkeep, and total code and test ownership over time. |

Keep the existing path if the gain is unproven or removing the component breaks these checks. Record the trade-off and rollback path in the relevant plan before dependency review. Preserve the Ring-0/1 freeze and established contracts.

---

## 4. `silan-ime` M5 New Pairing Contract (Decoupled from Legacy T3)

`K1ym/silan-ime` (Android M1–M4 complete) pairs directly with the clean-room `apps/daemon` over narrow-scope hardware-bound auth:
- **Preserved unchanged on IME side**: 3 narrow scopes (`ime:assist`, `ime:memory:write`, `ime:voice:transcribe`), 4 semantic SSE tasks on `POST /api/ime/assist` (`rewrite | complete | ask_silan | voice_polish` returning `delta / done(citations) / error`), `GET /api/ime/health`, `POST/DELETE /api/ime/events`, `POST /api/ime/disconnect`, hardware-bound AndroidKeyStore ES256 P-256 DPoP signing, and QR URL shape (`<origin>/pair#token=<oneTimeToken>`).
- **Clean-room Daemon implementation**: `apps/daemon` issues one-time pairing tokens backed by Ring-0 attenuated `CapToken` (strictly scoped to `ime:*`, zero filesystem/shell/full-memory rights) with instant revocation via `authority_epoch` / session revoke and optional compartment shred. Transport starts with LAN + Tailscale, then adds optional account-free standby relay.
