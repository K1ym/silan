# Silan Master Roadmap (Product + Engineering Unified)

> **Current work · 2026-12-22**　`v0.5.5-W3-FE` starts with one handoff prototype. Read the [order of work](#direction-review) and the [brief for the next control thread](../plans/agentic-os.md). The full W3 feature list is a backlog.
>
> [Product direction](../PRODUCT_DIRECTION.md) defines the long-term goal. [Product capabilities](./PRODUCT_CAPABILITIES.md) describe what people should be able to do. This roadmap sets the order. The [feature map](./FEATURE_MAP.md) records what has actually been verified.
> [Brand and terminology](../brand/BRAND_GUIDELINES.md) and [design principles](../design/DESIGN_PRINCIPLES.md) guide prototypes.
> **Engineering Companion**: [`TECH_STACK.md`](./TECH_STACK.md) (verified stack, package DAG, Ring-0/1.5 boundary) · [`WORKSTREAMS_AND_MEMORY_EVOLUTION.md`](./WORKSTREAMS_AND_MEMORY_EVOLUTION.md) (first-class bots, workstreams, disclosure memory & kernel-backed clean-room isolated runs).
> [Execution plans](../plans/) · [Research](../research/)

---

## 0. Non-Negotiable Ground Rules

1. **Shared work in an Agentic OS.** People can act directly, delegate to Silan and take over the same work. The system keeps the authoritative state, permission boundaries and record of effects. The native agent uses context and judgement to advance the work. Preserve local-first operation and explicit control of consequential actions.
2. **Frontend Prototype-First Gate (Lev Mandate, 2026-12-17)**:
   - Do **NOT** fall back to a generic "chat column + folder tree" layout.
   - Keep the restrained, clean, high-whitespace visual ethos, but redesign the **Agentic OS interaction paradigm, information hierarchy, and visual craft** from first principles.
   - **Zero React UI code may be written in `apps/web/` until high-fidelity interactive prototypes (desktop `1280px` + mobile `390px`, light & dark, realistic high-density content) are reviewed and explicitly approved by Lev.**
3. **Strict Four-Ring Closure**: Ring-0 (`packages/kernel`) stays permanently free of business vocabulary and frozen after `kernel-v0.1.1` unless an upper-layer concrete failing repro demands an L2 change.
4. **Falsification-Gated Progression**: Every milestone bets on 1–2 falsifiable hypotheses. If the exit bar ("Falsification Gate") fails, fix or cut the offending module in place—never roll broken assumptions forward.
5. **Explicit Deferrals & Clean-Adoption Discipline**:
   - Local small decision models (`S3`) are **data-gated, not calendar-gated**: formally kicked off as a long-term track in **`v1.0`** starting with opt-in local data collection, frozen replay sets, and `ShadowTap` evaluation—zero live routing cutover until real `Deliberation` + user correction logs prove gains over cloud baseline.
   - Outside Ring-0/1, **never hand-roll commodities** (including Infinite Canvas engines/formats, rich-text extensions, tables/charts, vector search, or UI primitives): adopt mature permissive-licensed OSS components under Silan governance (`DESIGN_PRINCIPLES.md`, Ring-0 security & 0-byte Forget).
   - No brittle WeChat bot reverse-engineering; mobile/all-app capture uses **`silan-ime` M5** (narrow-scope hardware-bound pairing) + browser/email/calendar connectors.
   - No premature multi-master P2P CRDT; use single-authoritative host + monotonic projection cursors + optional lightweight standby relay.

---

## 1. Four Parallel Evolution Tracks

These tracks group engineering work across releases. The [current order of work](#direction-review) determines dispatch. The A, B and C cards in the plan each draw on several tracks.

| Track | Scope | Active Milestones |
| :--- | :--- | :--- |
| **Track A · Interaction Paradigm, Visual Craft & Unified Workspace** | Calm design baseline (`Track A-0` shipped in `v0.4–v0.5`) + independent visual exploration track; `v0.5.5` shared-work handoff, feel-first craft polish, mature OSS Infinite Canvas × Dynamic Notes × Declarative `SurfaceSpec` reusable tools; `v0.6` daily-driver UI & full bilingual polish. | `Track A-0` → `v0.4` → `v0.5` → **`v0.5.5`** → `v0.6` |
| **Track B · Brain, Memory, Personal Wiki & Multimodal** | Frozen Ring-0 (`v0.1.1`); `SituationFrame` + `Living Synthesis` + `TensionCard` + `Deliberation`; 5-scope disclosure memory & formalized forgetting; multimodal intake, global search & trust amortization (`v0.2–v0.4`); `v0.5.5` Memory 2.0 × Living Personal Wiki × lossless history & cross-session continuity. | `v0.1.1` → `v0.2–v0.4` → **`v0.5.5`** → `v0.6` → `v1.0 (S3)` |
| **Track C · Omni-Entry, Packaging & Data Sovereignty** | 60-second onboarding; local folder 2PC + undo; `silan-ime` M5 server pairing (`v0.3`) & Android real-device closure (`v0.6`); Privacy & Access console; Email/Calendar/MCP connectors & encrypted standby relay (`v0.4`); `apps/desktop` thin shell, multi-platform auto-update packaging & browser clipper extension (`v0.6`). | `v0.2` → `v0.3` → `v0.4` → **`v0.6`** |
| **Track D · Governed Execution, Replaceable Executors, Proactivity & Federation** | Neutral model routing & First-Class Bots (`v0.4`); governed `S2` execution core, 4-CLI lossless handoff (`Codex / Claude Code / Pi / ACP`), Memory MCP, Playbooks V2 & 3–5 Person Shared Spaces (`v0.5`); `S2` Harness v2 (`v0.5.1`); decoupled background runs, low-friction/explicit autonomous authorization & remote execution closure (`v0.5.5–v0.6`); proactive triggers & desktop control (`v0.7`); Cross-User Personal Silan Federation (`v1.0`). | `v0.4` → `v0.5` → `v0.5.1` → **`v0.5.5–v0.6`** → `v0.7` → `v1.0` |

---

## 2. Milestone Schedule (`v0.1` → `v1.0` + Data-Gated `S3`)

### `v0.1` (Completed & Tagged `kernel-v0.1`) — Closed Microkernel Baseline
- **Delivered**: Modular Ring-0 (`packages/kernel`: V/A/R/E/P, zero npm deps, zero business terms), Ring-1 (`packages/vm`: 7+1 combinators), `bwrap` sandbox referee (`packages/sandbox`), Day-1 boundary gates (`<= 600` LOC, one-way imports), 34/34 adversarial/fault/physical/100k-property/SQLite-fuzz tests green.

### `v0.1.1` (Completed & Tagged `kernel-v0.1.1` — Ring-0 Frozen) — Seal Kernel Seams `K-01..K-04`
- **Delivered** (`de7d5ce`, see [`../plans/v0.1.1-plan.md`](../plans/v0.1.1-plan.md)):
  - `K-01` (C1): Snapshot + verify `sha256Hex(payload) === row.post_hash` with `O_CREAT|O_EXCL|O_NOFOLLOW` temp staging and symlink-safe hash verification.
  - `K-02` (C2): Schema `v2` persisting `exec_expires_boot_ms`/`exec_boot_epoch`/`exec_expires_wall_ms` + fail-closed lease check on file & external dispatch.
  - `K-03` (C3): `authorizeEffect` guarded strictly to `state = 'Prepared'` inside `BEGIN IMMEDIATE`.
  - `K-04` (C3b): `reconcileExternalEffect` & `dispatchExternalEffect` atomic state CAS + spend conservation + `RevokedPostDispatch` race preservation.
- **Verified Gate (L2)**: `38/38` `npm test` green (`T1–T16`, `BOUNDARY-1..3`, `FUZZ-1..4`, `P1–P5`, `B01–B10` × 10k) + independent cross-model Red-Team Acceptance (`GPT-6.3 Astra` + `Claude Opus 5.5` Final **`APPROVE`**, 0 blocking, 4/4 mutation checks caught). **Ring-0 is now frozen.**

### Track A-0 (Completed & Approved) — Agent OS Interaction Paradigm & Prototype Approval
- **Delivered**: Calm monochrome design system (`docs/brand/BRAND_GUIDELINES.md`), interaction principles (`docs/design/DESIGN_PRINCIPLES.md`), and Lev-approved interactive HTML prototypes (`1280px` / `728px` / `390px`, light & dark) unlocking `apps/web` implementation in `v0.4`. The Prototype-First gate remains permanently active for every major new visual surface.

### `v0.2` (Completed & Tagged `v0.2.0` — `6ce69aa`) — Cognitive Engine Ignition, Runtime & Blind-Eval Proof
- **Core Bet**: Prove Silan's cognitive engine demonstrably beats raw native CLI + manually maintained `STATE.md` under equal token/model budgets.
- **Delivered** (`6ce69aa`, Waves 1–4, see [`../plans/v0.2-plan.md`](../plans/v0.2-plan.md)):
  - **Contracts & Security (`packages/contracts`, `packages/secrets`)**: Canonical Zod v4 contracts (`Space`, `Mandate`, `Deliberation`, `Memory`, `LivingSynthesis`, 30-predicate `TensionCard`, `1536B` `SituationFrame`, `Commitment`, `Spend`, `DaemonEvent`, `IME-M5`); persistent `0700/0600` atomic `KekManager` surviving daemon restarts with RAM zeroing; space-isolated zero-plaintext `CredentialVault`; multi-encoding `OutputRedactor` + `PreSendSecretScanner` (0 accidental echo).
  - **Neutral Multi-Model Gateway & Plain-Folder 2PC (`packages/ports`)**: Thin `@earendil-works/pi-ai` `ModelPort` with context window resolution, 2-tier lazy tool mounting (`<1500t` lightweight turn, timestamp-free prompt cache prefix), multimodal intake (images/PDF/CSV), conservative spend reservation & daily/per-task caps; `PlainFolderPort` with `realpath` whitelist, symlink/hardlink/secrets blocking, `0700/0600` AES-256-GCM pre-image snapshots, Ring-0 2PC writes, and conflict-safe 1-click undo (`.silan-conflict-undo-*`).
  - **Unified Memory & Core Brain Trio (`packages/memory`, `packages/cognition`)**: 5-scope SQLite/FTS5 projection (`L0/L1/L2` dynamic budgeter, `memory_access_log`, NFKC/zero-width `memory_suppressions`, coupled compartment purge); zero-LLM `SituationFrame` (`<=1536B`), 6-section line-hash guarded `Living Synthesis` (auth-derived `humanStated`), 30-predicate de-nouned `TensionCard` with cross-space anchor redaction, 3-beat runtime + `ToolResultVault` compaction + `Mandate`/`Deliberation` flip advancing Ring-0 `authority_epoch` (`RevokedPreDispatch`).
  - **Authoritative Daemon, Headless CLI & Unified Shred (`apps/daemon`, `apps/cli`)**: Loopback-first Hono + `ws` daemon with strict startup order (`Ring-0 → KEK → validateChain → reconcileFileEffects → bind`), monotonic `daemon_events` cursor + WS replay, unified atomic compartment shred wiping Ring-0/Memory/FTS5/Synthesis/Tensions/Daemon/Preimages/Space-Secrets to `0` plaintext bytes (honestly disclosing frozen Ring-0 `effects` path audit ledger), and complete headless CLI (`apps/cli`).
- **Verified Gate (`v0.2.0`)**:
  - `npx tsc --noEmit`: **0 errors** across the entire workspace; `npm test`: **93/93 PASS** (Ring-0/Ring-1/`apps/web` untouched);
  - `npm run eval:v02` (`deterministic_local`): **10/10 deterministic hard bars PASS** (0 post-restart restatements, 100% `RevokedPreDispatch`, 12/12 zero-overlap cross-domain recall with 0/12 hard-negative FP, 10/10 constraint & negation retention, 32ms / 215t lightweight turn, 0 post-shred plaintext bytes, 0 secret echoes, conflict-safe undo). **Honesty disclosure**: Live Cloud Blind Judge is `SKIPPED_NO_API_KEY` until provider API keys are configured (`npm run eval:v02 -- --live`);
  - **Independent Black-Box QA** (`Claude Opus 5.5`, 8/8 real daemon + CLI child-process journeys): **`VERDICT: QA PASS`**;
  - **Independent Full-Version Red-Team** (`Claude Opus 5.5`, 3 rounds closing `B1–B6` + `R2-B1..B4`): Final **`VERDICT: APPROVE`** (0 blocking).
- **Explicit Non-Goals Preserved**: Zero React UI in `apps/web/` (locked for Track A-0); zero frozen Ring-0/Ring-1 edits.

### `v0.3` (Backend Completed & Tagged `v0.3.0-backend` — `f1a03a8`; Web UI Shipped in `v0.4`) — Unified Memory, Onboarding & `silan-ime` M5 Server Pairing
- **Core Bet**: Deliver a clean, refined personal Agent OS that a real human opens every morning and stays on for 5+ consecutive days.
- **Backend & CLI Delivered (`v0.3.0-backend`, `f1a03a8`, Tracks B1–B3, see [`../plans/v0.3-backend-plan.md`](../plans/v0.3-backend-plan.md))**:
  - **Dynamic Notes & Unified Memory (`packages/notes`, `packages/memory`)**: Canonical SQLite block-note store (`base_revision` optimistic lock + `409` diff, server-derived `user | silan | persona` authorship, human-block protection, deterministic bidirectional Markdown import/export, long-note section catalog zero-truncation); cost-capped Idle Consolidation (`maxCostUsd` / daily cap, batch undo preventing tombstone resurrection, conflicts strictly routed to `memory_conflict_candidates`).
  - **Daily Cognition & Global Search (`packages/cognition`)**: Minute-1 messy-folder `icebreaker`, single-dimension preference comparison samples (optional preference calibration with startup-bound `WeakSet` auth recorder), quiet Margin Notes (local collision before spend, `<=5%` idle cap, 2-ignore auto-archive, source-compartment shred; **UI requires deep calm-interaction design in Track A-0**), bidirectional 4-posture `Commitment` ledger with material-change surfacing gate, periodic `reflection` digest, first built-in `deep-read-recalc-v1` Playbook, and cross-entity FTS5 global `Cmd+K` search with space isolation & cross-space redaction.
  - **`silan-ime` M5 Server Pairing, DPoP & Inbox (`packages/ports/src/ime`, `apps/daemon`)**: Narrow-scope (`ime:*` ceiling) QR pairing `<origin>/pair#token=...`, public `POST /oauth/token` with RFC 9449 ES256 P-256 DPoP (IEEE P1363 64B + `jti`/`ath` replay protection + 30-day rolling renewal + Ring-0 attenuated `CapToken`), dedicated `/api/ime/*` DPoP middleware strictly isolated from admin/file/secret routes, 4-task SSE `/api/ime/assist` (30ms/20ms bounded memory lookup + `AbortSignal` + streaming secret redaction), Tier-B inbox with server-side password/OTP/banking hard-block & bilingual commitment extraction, and instant epoch revocation.
  - **Data Sovereignty, Clipper, Audio, Probe & Hardening (`packages/ports`, `apps/daemon`, `apps/cli`)**: `VACUUM INTO` + `scrypt`/`AES-256-GCM` encrypted backup/restore (default excluding `master.key`/`secrets/`) + lossless open Markdown+JSON exporter, SSRF-safe linear-time HTML web clipper, pluggable ASR audio memo port (honest `asr_unconfigured`), zero-plaintext onboarding provider probe, plain-language error/offline degradation mapping, `/api/quick-summon`, `/api/privacy/audit` + instant device revoke, unified atomic compartment shred across all stores (`0` plaintext bytes verified) + `v0.2` R3 hardening (`R3-NB-1..3`), and full headless CLI subcommands (`probe`, `pair`, `note`, `search`, `commit`, `reflect`, `icebreak`, `playbook`, `clip`, `backup`, `open-export`, `audit`, `revoke-device`).
- **Verified Backend Gate (`v0.3.0-backend`)**:
  - `npx tsc --noEmit`: **0 errors**; `npm test`: **139/139 PASS** (all 133 source files `<= 600 LOC`, max 595 LOC; Ring-0/Ring-1/`AGENTS.md`/`apps/web` untouched); `npm run eval:v02`: **10/10 deterministic bars PASS** (`Live Cloud Blind Judge` remains `SKIPPED_NO_API_KEY`);
  - **Independent Black-Box QA R2** (`Claude Opus 5.5` via `acpRegistry_devin`, 9 real-process Daemon + CLI + ES256 DPoP scenarios): **287/287 assertions PASS** -> **`VERDICT: QA PASS`**;
  - **Independent Full-Version Red-Team R4** (`Claude Opus 5.5` via `acpRegistry_devin`, 4 adversarial rounds): **0 Blocking findings** -> **`VERDICT: APPROVE`**.
- **Carry-Over Closure Tracked Explicitly**:
  - **Approved `apps/web` UI** (`F-01.03`, `F-04.05`, and all `v0.2–v0.3` UI surfaces): **Completed & shipped in `v0.4.0`–`v0.5`**;
  - **`K1ym/silan-ime` Android Client M5 Real-Device Integration** & browser web clipper extension: scheduled in **`v0.6`**;
  - **Live Cloud Model Blind Judging (`eval:v02 -- --live`) & 14-Day Daily-Driver Gate**: scheduled across **`v0.5.5`–`v0.6`** once live API keys & desktop shell are bundled.
- **Explicit Non-Goals Preserved**: No engineering code-review workbench; no multi-machine execution Nodes; no cross-person federation; zero `apps/web/` React code pre-sign-off.

### `v0.3.1-backend` (Completed & Tagged `v0.3.1-backend` — `0bb8b18`) — Increment 1 Hardening & Cross-Window Relay
- **Core Bet**: Fix the 7 live-reproduced `v0.3` memory/concurrency/erasure defects (zero new DB tables, zero Ring-0/1 edits) and immediately cut manual cross-window copy-paste by `>= 50%` across concurrent dev windows.
- **Delivered** (`0bb8b18`, see [`WORKSTREAMS_AND_MEMORY_EVOLUTION.md`](./WORKSTREAMS_AND_MEMORY_EVOLUTION.md) §3 Increment 1):
  - **Chinese & Mixed CJK/Latin FTS5 + Perf + Sentinel Fix (`packages/memory`, `packages/notes`, `packages/cognition`)**: upgraded all 4 FTS5 virtual tables to `trigram` with 2-char CJK fallback and NUL sanitization; replaced `O(N*M)` suppression reload with precompiled bounded progressive scan; fixed `"global"` Space sentinel collision (`cmp_global` exclusive protection + `cmp_space_global` derivation + `409` guard).
  - **Overturn, Shred, History & Concurrency Hardening (`packages/cognition`, `packages/memory`, `apps/daemon`)**: fixed recent-12-turn reverse ordering + per-window `conversationId`; non-truncatable `SituationFrame` `flipWarning` slot; SQL CAS overturn + pre-commit `409 StaleRunBasis` guard; pre-Ring-0 `pending_shred` intent + 0-byte shred across global titles/FTS + late checkpoint/post-shred write `410` block; human-sovereign `POST /api/deliberations` gate + split human/bot reflection queues + bounded resume budget + `regex-guard.ts` blocking ReDoS & V8 Irregexp compile bombs; froze `bot`/`botInSpace` writes (`400 LegacyScopeFrozen`) while keeping legacy schema read-compatible.
  - **Deterministic Cross-Window Relay CLI (`apps/cli`)**: `silan brief <space> [--since <c>] [--cursor-file <p>] [--save-cursor]`, `silan get <deliberation|memory|note|commitment|mandate> <id> [--section <s>]`, `silan decide`, `silan remember`, executable `pullHints`, `0600` symlink-safe cursor persistence; daemon `/health` bumped to `"0.3.1-backend"`.
- **Verified Gate (`v0.3.1-backend`)**:
  - `npx tsc --noEmit`: **0 errors**; `npm test`: **151/151 PASS** (`BOUNDARY-1..3` green, max single source file `597 <= 600 LOC`, zero new SQLite business tables, frozen Ring-0/Ring-1/`AGENTS.md`/`apps/web` **0 changes**);
  - **30-query frozen CJK/mixed Recall@10**: **30/30 (100.0%)** (bar `>= 80%`); **10,000-row + 10-suppression `assembleL1` median**: **6.94ms** (bar `< 50ms`);
  - `npm run eval:v02` (`deterministic_local`): **10/10 PASS** (Live Cloud Blind Judge honestly `SKIPPED_NO_API_KEY`);
  - **Independent Black-Box QA R14** (`gemini-4-neon` xhigh): **`VERDICT: QA PASS`**; **Independent Red-Team Final Review R14** (`gemini-4-neon` xhigh): **`VERDICT: APPROVE`** (0 blocking).
- **Remaining Validation**: 5-day real multi-window dogfood (`>= 50%` manual copy-paste reduction) before crossing the `v0.4` Inc-2 schema fork (`workstream_bindings`).

### `v0.4` (Completed & Tagged `v0.4.0`) — First-Class Bots, Disclosure Memory, Clean-Room Isolation, Connectors, Multi-Machine Nodes & Full Live Web UI
- **Core Bet**: Elevate Bots into first-class citizens governed by an All-Knowing Silan Brain with clean archive/wake memory hygiene, kernel-backed clean-room isolated runs, external-grounded heterogeneous multi-bot collaboration, real-world connectors, multi-machine execution, and the full responsive React 19 `apps/web` Agent OS UI.
- **Delivered (`v0.4.0-waveA-backend` → `v0.4.0-waveB-backend` → Wave C → Second Half → `v0.4.0-web-live` → `v0.4.0`)**:
  - **Wave A**: First-class `bots` (`cmp_bot_*`), `space_bots`, `workstream_bindings`, unfrozen `bot`/`botInSpace` disclosure governance, and non-destructive `archive`/`wake` formalized forgetting.
  - **Wave B**: Deterministic `contract.changed` drift (`verifyHint`), `EntityRef` lineage + bitemporal queries, and timeless OS primitive **Kernel-Backed Clean-Room Isolated Run (`F-05.07`, `sealed_runs` / `cmp_isolated_*`)** verified by byte-identical non-interference.
  - **Wave C**: External-grounded heterogeneous `collaboration_runs`, thin `ExecutorPort`, Managed Browser (`@playwright/mcp`), and 1-click OAuth MCP connectors.
  - **Second Half**: `plan_steps` assumption-tree replanning, `capability_cells` trust amortization, Email/Calendar connectors (`imapflow` / `tsdav` / `oauth4webapi`), Space-configurable verification & clean-room review recipes (`F-06.04`), Multi-Machine Nodes & E2EE Standby Relay, tightened async `bwrap --unshare-all` referee (`--tmpfs /home`, allowlist `--ro-bind`), and complete `CredentialVault` + Aho-Corasick Outbound Leak Firewall.
  - **Approved `apps/web` UI (Phase 1 & Phase 2)**: Full React 19 + Vite 8 + Tailwind 4 + TanStack Query + Zustand + Tiptap v3 + Streamdown + Base UI workspace delivering all `v0.2–v0.4` user surfaces.

### `v0.5` (Completed & Deployed Live — `6a4eb6c`) — `S2` Self-Hosted Loop, Full 4-CLI Relay, Memory MCP, Playbook V2 & 3–5 Person Shared Spaces
- **Core Bet**: Break dependency on external CLIs for 80% of daily work AND beat existing AI toolchains on high-frequency, high-difficulty repeatable workflows for individuals and small teams.
- **Delivered (Backend Waves E0–E3 + E4QA Hotfix `09af433` + Frontend Wave E4 `6a4eb6c`, `0` Ring-0/1 edits, `0` new backend npm deps)**:
  - **Wave E0**: `v0.4` security parking-lot remediation (`rrule` worker isolation, orphaned scrub, `C1-H1..H6`), live P0/P1 streaming redaction / `quick-summon` SSE / single-turn guard fixes (`E0-S1..S3`), and Model Settings upgrade (`E0-M1..M3`: upstream model fetch, `apiFormat` selector, default thinking effort, keyless local gateway probe).
  - **Wave E1 (`F-06.01`)**: `S2` Self-Hosted Lightweight Execution Kernel (9-tool domain-neutral ACI, reversible chunk-boundary context folding, all-or-nothing batch co-edit 2PC Saga + 1-click undo, TrustCell envelope) passing `15/15` offline 3-domain benchmark (`100%` real `bwrap` shop-owner arithmetic determinism, all 4 external CLIs verified 501-blocked).
  - **Wave E2 (`F-05.03`, `F-06.05`, `F-06.07`)**: Full 4-CLI lossless handoff (`codex` / zero-SDK `claude` / confined `pi` / `acp` `antigravity`) under `--unshare-all` confinement + External Audited Memory MCP Server (`/mcp/memory` with scoped `slnmcp_*` tokens & proposal approval).
  - **Wave E3 (`F-07.02`, `F-07.03`)**: Adaptive Repeatable Playbook Engine V2 (structured inputs, 4 acceptance contracts, mid-run adaptation, reflection proposals) & 3–5 Person E2EE Shared Spaces (host-mediated pairwise `E2eeEnvelopeV1`, single-user zero-noise invariant, strict personal-memory isolation, 4-state honest Forget).
  - **Wave E4 (`apps/web`)**: Full 5-pillar `v0.5` frontend UI closure (`126/126` web tests, `99/99` WS events aligned, `282/282` root tests at release), dual-signed via independent cross-model Red-Team (`APPROVE`) and live headless Chromium Black-Box QA (`QA PASS`), deployed live to `:4731`.

### `v0.5.1` (Completed & Pushed — `b569b03`) — `S2` Harness v2 Dedicated Upgrade
- **Core Bet**: Upgrade Silan's self-hosted `S2` execution loop to production-grade harness resilience and full Prompt/Policy externalization without breaking prompt caching or adding external npm dependencies (see [`../plans/s2-harness-v2-plan.md`](../plans/s2-harness-v2-plan.md)).
- **Delivered (All 4 Waves W1–W4, All 11 Targets `#1–#11`, Dual-Signed, `326/326` root tests + `149/149` web tests + `23/23` resilience benchmark PASS)**:
  - **W1 (`0a0bf36`)**: Externalized `config/s2/` Markdown prompts & JSON soft harness policies with 5-layer zero-migration overrides and fail-closed hot-reload, sectioned KV-safe system prompt, `lightweight` routing fix + in-loop `activate_tools`, `stopReason === "length"` truncated-tool guard, and true live `tool_start`/`tool_update`/`tool_end` SSE streaming with redaction.
  - **W2 (`ef0b0a3`)**: Dual-loop in-run Steering & Follow-Up + single-step transient auto-retry (preserving prior `1..k-1` steps) + conversation compaction & anti-livelock overflow recovery + zero-oracle outbound redaction.
  - **W3 (`512f408`)**: Pluggable `S2Middleware`/`S2ToolRegistry` + Space external MCP unification into `S2` (2PC `mcp_effect`) + KEK-encrypted multi-turn trajectory/`ToolResultVault` persistence & post-approval True Resume.
  - **W4 (`b569b03`)**: `sandbox_compute` safe `--ro-bind` workspace mounts with Fail-Closed deep sensitive masking (`mount-mask.ts`), `files_patch_batch` local `edits`/`lineEdits` with incremental leak firewall, `doc_search` `rg --json` + semantically equivalent Node fallback, 23-case offline resilience CI gate (`23/23` PASS), and fail-closed `--live` real-LLM benchmark runner.

### `v0.5.5` (In progress) — Shared work and handoff in W3-FE

W1–W2.5, W3-BE, the UI Studio (`5df19aa`) and daemon governance (`89eac7c`) are merged. The next product test is whether someone can entrust work to Silan, edit a result themselves and have Silan continue from that edit.

- **Delivered / Active**:
  - **Pre-Task Research (Completed & Approved)**: [`memory-v2-personal-wiki-research.md`](../research/memory-v2-personal-wiki-research.md) and [`v055-craft-canvas-surface-oss-research.md`](../research/v055-craft-canvas-surface-oss-research.md).
  - **Stage 1 (`v0.5.5-W1`, Completed & Deployed Live `ee4643c`)**: `Today` V1 main window (`@daypicker/react` + Daily Note), Tiptap real tables / bubble menu / block menu / slash menu / paper-edge margin notes, 23/23 Base UI selects, 5 brand empty-state micro-illustrations, unified「我来跟进 / 对方跟进」copy, and `S2` live SSE/steering/policy UI (`149/149` web tests).
  - **Stage 2 (`v0.5.5-W2`, Completed & Deployed Live `4e0ff1a`)**: `512d Int8` `memory_embeddings` 4-way RRF hybrid recall & 0-byte `Vec2Text` Forget, `note_space_mounts` multi-space zero-copy note mounts, `Today` backend calendar/daily index, `"surface"` note block, 35-model builtin catalog + gateway Embedding auto-detect, `MemCell` distiller, auto sleep-time Personal Wiki compiler (`<= 5%` daily budget, 0 touch to `author: 'user'`), and `M2-W2` non-blocking post-turn auto-distill hook.
  - **Frontend Unwelding & Living Design/UX Studio (`@silan/ui` + `apps/ui-docs`, Waves U1–U6 Completed `4218522` → `5df19aa`)**: Unwelded 102 pure Props-only components into `packages/ui` (`@silan/ui`, zero Zustand/Query/API/backend imports, `BOUNDARY-UI` active; low-frequency modals composed cleanly from `@silan/ui`; native VSync `60–240Hz` + modern 11–44px type scale + 20px frosted glass & optical craft `AmbientBackdrop` / `SpotlightCard` / `ShowcaseHero` + clean-room Product Motion discipline), aligned `apps/ui-docs` to Lobe UI's **11-category functional taxonomy + Design Tokens Board** (`41` interactive story groups, 8-state Matrix, 7-knob Token Tuner, borderless LobeHub-grade Showcase Hero), upgraded the **Reasoning & `ChainOfThought`** stream (`streamdown` + `use-stick-to-bottom` + `@base-ui/react/collapsible`), and kept Tab 2 (5 Deterministic UX Journeys + Director Bar) & Tab 3 (External MIT OSS A/B Adopt Lab).
  - **Backend Global-Elegance Governance (Completed & Merged `89eac7c`, `9f7e942`)**: Pure structural refactor (`329/329` root tests + `149/149` web tests + `7/7` boundary gates green, zero Ring-0/1 edits) reorganizing `apps/daemon/src/` from 113 flat files into 5 root files + 7 domain subdirectories (`routes/`, `stores/`, `services/`, `s2/`, `runtime/`, `security/`, `connectors/`), zeroing all 22 route SQL calls with mechanical gate `BOUNDARY-ROUTE-NO-SQL`, eliminating `-ext`/`-v03` forced splits, and slicing `DaemonDeps` with compile-time route-safe store narrowing.
  - **Memory Lossless Backstop & Bitter Lesson Ablation (`v0.5.5-W2.5`, Completed & Merged — Red-Team R3 `APPROVE` `a1643fe`)**: Establishes the explicit **3-Layer Memory Hierarchy** (*Immutable Raw Turns & Encrypted S2 Traces = Lossless Ground Truth* + *`MemCell`/Vectors = Rebuildable Low-Latency Hot Cache & Proactive-Interference Guard* + *Personal Wiki = Human-Coeditable White-Box View*) guided by the **Deterministic Structural Edge Principle** (corroborated by Google `SpannerCG`'s ~96% deterministic compiler/syntax edges vs <4% synthesized—favor explicit `[[wikilinks]]`, `note_space_mounts`, `source_ref`, and calendar/follow-up links over noisy LLM triplet extraction): shipped Ring-0 compartment-filtered read-only `"history"` search (`doc_search` / `doc_read_window(targetKind: "history_turn")` + `turns_fts` + decrypted space-scoped S2 traces/vaults, zero-oracle post-redaction matching, compartment/bot/conversation-scoped superseded-lineage governance, 0-byte Forget across shred/delete/scrub, `340/340` root tests PASS) and offline honest Bitter Lesson 3-way ablation benchmark (`evals/v0.5.5-history-ablation/run.ts`: Mode C **100%** across Recall@5, Buried-Detail, Semantic Recall & Stale/Forgotten Safety at `6.62ms` median). *(Strictly bounded Absence Triggers queued cleanly alongside W3.)*
  - **Stage 3 Backend (`v0.5.5-W3-BE`, Completed & Merged — Red-Team R2 `APPROVE` `853f38a`)**: Shipped Obsidian JSON Canvas 1.0 (`.canvas`) storage engine in `packages/notes` (`canvases` / `canvas_nodes` / `canvas_edges` / `canvas_op_log` / `canvas_fts`, sub-item optimistic-lock auto-rebase + `409 RevisionConflict` + `403 HumanBlockProtected`, lossless `.canvas` import/export, 0-byte physical forgetting across compartment shred, single canvas delete & post-send secret scrub), complete declarative **`SurfaceSpecV1`** contracts (8 primitives + zero-`eval` recursive-descent formula AST validator/evaluator + clean GFM Markdown export & FTS5 indexing), and thin zero-SQL HTTP routes (`/api/spaces/:id/canvases/**` + `POST /api/surfaces/validate`, `347/347` root tests + `7/7` boundary gates PASS, 0 new npm deps, 0 new `DAEMON_EVENT_TYPES`).
  - **Stage 3 Frontend (`v0.5.5-W3-FE`)** begins with the prototype below. Existing research and approvals for individual components remain in place.

#### Direction review

**2026-12-22 · 先验证同一份工作能交出去、接回来、再交给她。** 首轮启动 [A1-1（复现、原型与契约锁定）与 P0-PoC（S2 vs Pi Durable / Pi Env 限时选型）](../plans/agentic-os.md#今天能派什么)。从编辑核对冬季刊两篇稿件开始，审批是工作中的一次决定。用同一篇动态笔记检验双方交接，用两份挂载文件检验批改和撤回，分别记录结果。

| 顺序 | 交付判断 | 到这一步再决定什么 |
| --- | --- | --- |
| **现在 · 共同工作现场（A1-1 → A1-2）** | `A1-1` 完成双入口复现、可交互交接原型与契约锁定；原型批准后 `A1-2` 交付最小交接闭环：回执区分已落盘改动与剩余任务、动态笔记补发 `note.updated` 与直达原件入口、保护 `surface` 块不被保存降级 | 先由 Lev 评审原型与三档授权策略（含空间/专用设备级充分授权）。纯数据/契约/单测可按双轨规则先行，视觉 UI 严守原型签字门禁 |
| **并行前置 · 执行与续跑选型（P0-PoC）** | 在 A2 锁定恢复与后台生命周期契约之前，用相同任务、模型、预算和断线/重启故障对照「扩展 S2」与「接入 `pi-durable` / `pi-env`」 | 决定 A2/A3 后台续跑与远程设备执行采用扩展 S2 还是经薄端口引入 Pi 单项组件，避免先自研再返工 |
| **接着 · 独立办事（A2 → 授权简化 → 离页续跑）** | `A2` 验证重进对话找回有效暂停点；随后落地经 Lev 确认的授权简化（日常可恢复直跑 + 显式开启空间/专用设备级充分授权 + 真实花钱/扩权强制确认）与离页后台续跑 | 恢复查询、三档授权生命周期与后台执行分别决策。以真实完成率、重复打断与重复副作用为依据，保留未授权对照与不可信输入隔离 |
| **随后 · 长期理解（B）** | `B` 用新对话、不同措辞和模型验证原因、例外、纠正及可核对的动作状态 | 按第一处缺失的证据选择记忆、检索或交互改动。能搜到旧对话只说明来源可查 |
| **再验证 · 个性化工具（C）** | `C` 由人再次打开报价工具，断开模型仍能计算。采用新规则后两份报价和人工改价仍在 | 可编辑成果足够时沿用。只有重复使用的真实需求才推动通用应用能力 |

**并行范围**　`P0-PoC` 与 `A1-1` 并行并在 A2 前收口；`B`、`C` 现阶段只补只读证据；视觉探索单独评审作品质量与品牌辨识度（探索期允许在原型中挑战当前中性色比例与版面规则，经实机验证后再回写规范）。上述探索均不自动启动全量改造。

**W3-FE 候选范围**　Memory 2.0、Personal Wiki、多空间挂载、Canvas、SurfaceSpec、Today V2 和缺席提醒保留在本阶段候选清单。每次只从中选择能解决上表实际阻碍的部分。[技术栈](./TECH_STACK.md)记录组件选择。原有内核、权限默认值与后续版本边界保持不变。

**推进依据**　主控在[执行页](../plans/agentic-os.md)记录同一任务、产物和未测范围。实际结果写回[功能地图](./FEATURE_MAP.md)，排期变化在此记录。下文的版本目标不构成本轮派工。

### `v0.6` (Planned — Daily-Driver Agentic OS Release) — Shared Work Closure, Continuity, Remote Execution, Desktop Shell & 14-Day Daily-Driver Gate
- **Core Bet**: Become Lev's daily Agentic OS across desktop, mobile access, and real delegated work—proving that people can entrust work to Silan, walk away, take over directly, and pick up across sessions and devices without regressing to raw CLIs.
- **Planned capabilities**
  - **Shared Work, Autonomy & Understanding Closure (`A / B / C` Production Graduation)**:
    - Graduate verified `v0.5.5` handoff, simplified three-tier authorization (including explicit workspace/dedicated-machine autonomy with hard spend & scope-expansion gates), decoupled background runs (close tab / switch device without losing work), cross-session understanding (reasons, exceptions, corrections, verified effect state), and reusable personalized tools (`Canvas` / `SurfaceSpec` / `Personal Wiki` / `Today` V2 wired by real user journeys).
  - **Real Local & Remote Device Execution (`F-06.06` Closure)**: Upgrade remote execution beyond the default summary worker so tasks produce verifiable artifacts on authorized remote machines with clean disconnect recovery and instant revocation (evaluating `@earendil-works/pi-env` vs. extending `node-worker` behind a replaceable Ring-2 port).
  - `F-09.01` `apps/desktop` thin native shell (`<= 300 LOC`, default Electron loading `apps/web` + managed local daemon + global summon/voice hotkey completing `F-03.04` + system tray).
  - `F-09.03` Multi-platform packaging (macOS / Windows / Linux installers + self-hosted VPS Docker) & data-safe auto-update (pre-migration snapshot + health-probe lossless rollback).
  - `F-09.04` Full-surface bilingual (`zh/en`) & calm neutral copy polish, accessibility & offline resilience pass.
  - **Peripheral Entry Closure**: `K1ym/silan-ime` Android M5 real-device QR pairing & assist verification (`F-04.02–04.04`) + browser web clipper extension (`F-03.05`).
- **Falsification Gate**: 14 consecutive days as primary daily driver across everyday notes, folders, delegated background tasks, remote/mobile continuity, and `silan-ime` without regressing to raw CLIs or losing trust over spend/control.

### `v0.7` (Planned) — Proactivity, Next-Gen Skydive-Class Computer Use & Extensible Recipes
- **Core Bet**: Extend a proven daily-driver Agentic OS with disciplined proactivity, native cross-app desktop/screen collaboration, and portable pluggable workflows—without bloating the core before daily retention is earned.
- **Planned capabilities**
  - **Next-Gen Computer Use (`F-06.02` Evolution — Retiring `@playwright/mcp` as Primary Desktop Hand)**:
    - **Embedded Zero-Install Browser**: Electron built-in `WebContentsView` + `webContents.debugger` (CDP) with isolated per-Space `persist:` sessions, live watch & 1-click human takeover inside Silan (`@playwright/mcp` demoted to optional headless-VPS fallback and dev-only automated visual QA);
    - **Cross-OS Native Desktop Control (`DesktopUsePort`, Ring-2)**: Clean adoption of permissive native OS backends (evaluating Apache-2.0 `DeskDive` Rust single-binary `<6ms` capture / stdio MCP and MIT `@trycua/cua-driver` spawned from Electron main for clean OS permission attribution) combining **OS Accessibility Tree (`AX`/`UIA`) + Visual Grounding (`Motor`)**;
    - **On-Demand Skydive-Class Real-Time Screen/Voice & Visual QA (`LiveScreenPort`)**: Strictly **on-demand invocation** (explicit user task, `Guide` visual help, or **automated frontend/cross-app visual & interactive QA testing**—NEVER 24/7 ambient screen surveillance; sensitive password/banking windows auto-masked), continuous ring-buffer capture + change gate during active sessions, model-neutral realtime video/audio streaming (OpenAI Realtime / Gemini Live / Qwen-Omni / local models), click-through Cobalt **`Guide`（只读看屏标注）** overlay default, hardware-verified physical mouse/keyboard takeover + double-`Esc` instant kill-switch, anti-spoof physical-click Ring-0 **待确认** confirmation gate, and a pluggable **System-1 `Decide` fast-router interface** (paving the direct path into `v1.0` local `S3` small decision models).
  - **Proactive Initiative, Triggers & Portability**: Conversational triggers (schedules + secret-isolated local webhook + app events integrated into `Today` calendar), prerequisite-change surfacing, 1-file portable `.md` + YAML Space/Team recipe import/share (zero keys/memory, connections off & routines paused by default), Chief-of-Staff self-configuration, and real-time voice call/read-aloud.
  - **Optional Self-Hosting / Developer Bootstrap Space Recipe (Pluggable Port, Zero Core Pollution)**: Enables Silan to safely self-iterate concurrently via an on-demand Space recipe combining a pluggable Git Worktree isolation port, **optional SCIP / Code-Graph MCP plugins** (e.g., `SpannerCG` for team monorepos or a lightweight zero-Docker local SQLite+SCIP MCP for personal repos connected via `S2` Space MCP registry), long-running async sub-agent completion wakeups, candidate-instance blue-green verification + snapshot rollback (reusing `F-09.03` data-safe auto-update), and browser visual self-check—strictly human-confirmed at Ring-0 **待确认** and never hardcoded into universal OS primitives.
- **Falsification Gate**: Real cross-app desktop handoff & proactive trigger journeys complete cleanly with 0 unapproved irreversible actions and instant physical takeover.

### `v1.0` (Planned) — Cross-User Silan Federation & `S3` Long-Term Kickoff
- **Core Bet**: Two independent humans' Silan instances reliably coordinate work without surrendering privacy or execution sovereignty, while laying the data-gated foundation for local small decision models (`S3`).
- **Planned capabilities**
  - **Cross-User Federation (`F-07.04`–`F-07.06`)**: Sovereign bidirectional **`Commitment` Protocol** (propose / acknowledge / accept / fulfill / release / dispute unifying outgoing commitments and incoming follow-ups), inbound airlock (`peer_asserted` untrusted input never directly triggering local actions), and outbound minimum-disclosure gate with Ring-0 privacy budget accounting.
  - **`S3` Local Small Decision Models Long-Term Kickoff (`F-09.05`, Data-Gated)**: Begins long-term preparation—opt-in local anonymized `Deliberation` & human-correction trajectory collection, frozen replay evaluation sets, and Ring-1 `ShadowTap` shadow-scoring plumbing for signal triage, tension extraction, analogy pre-filtering, and lightweight verification (**facts never enter weights**; live switchover strictly gated on beating cloud baseline on frozen replay sets).
- **Falsification Gate**: `>= 3` real cross-user handoffs between two separate Silan installations; 100% block rate on peer privilege escalation; 0 leakage of private space context; reproducible `S3` shadow-replay data pipeline with zero privacy leakage.

---

## 3. Parking Lot (Out of Scope Until Triggered)
- Multi-master real-time P2P CRDT sync across offline devices
- WASM third-party policy plugin VM
- True hardware power-loss `dm-flakey` VM harness
- Public agent marketplace / social feed
- WeChat bot protocol scraping
