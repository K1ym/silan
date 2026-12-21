# Silan

Silan is a clean-room, local-first personal Agent OS built on a closed 5-mechanism microkernel (`V / A / R / E / P`) and a closed `7+1` orchestration calculus.

## Architecture Layers

1. **Ring-0 (`packages/kernel`)** — Closed microkernel with zero business vocabulary:
   - `V` Versioned Evidence DAG, AES-256-GCM envelope encryption, salted commitment chain, DEK-grouped Hold-vs-Shred, FTS5/WAL purge, ternary dependency closure (`lfp` + actual causal closure).
   - `A` Principals, compartments, monotonic full-descriptor capability attenuation, dual-clock HWM rollback defense, RAM KEK physical zeroing.
   - `R` Conserved multi-dimensional reservations (`Spent + Reserved <= Limit`, `Reserved >= Exposure`), source-bound disclosure meter, `fencing_token`.
   - `E` Mediated 2PC effect gate (POSIX file CAS + `fsync(tmp+dir)` + `fs_uuid` + `.silan-conflict-*`; non-idempotent external sink ABA guard + `OutcomeUnknown`; ballast `ENOSPC` self-rescue).
   - `P` Uniform `TransducerPort` ABI, port-derived effect ceilings, preemptive Control Ring vs bounded Telemetry Ring coalescer, `<30ms` synchronous hot bypass.
2. **Ring-1 (`packages/vm`)** — Closed `7+1` orchestration combinators (`pure`, `invoke`, `seq`, `branch`, `parReduce`, `awaitWake`, `loopBounded`, `handleTighten`) + non-blocking `runShadowTap` + projected `lowView`.
3. **Sandbox & Referee (`packages/sandbox`)** — Linux `bwrap --unshare-all` (`--unshare-net`, `--tmpfs /home`, allowlist `--ro-bind` workspace mounts with fail-closed deep sensitive masking for `.git`/`.env`/`node_modules`/hardlinks/40-hop symlinks) zero-ambient-authority async runner with `AbortSignal`, whitelist env, `node_modules` fingerprinting, and `HarnessClosureHash` referee verification.
4. **Ring-1.5 (`packages/{contracts,secrets,memory,notes,cognition}`)** — Silan cognitive core (`SituationFrame`, `LivingSynthesis`, `TensionCard`, `Deliberation`, `Commitment`, `S2` Harness v2 self-hosted execution loop with middleware/True Resume/local file patching, Playbook V2, `MemCell` distiller & sleep-time Personal Wiki compiler), 5-scope disclosure memory (`global`/`space`/`conversation`/`bot`/`botInSpace`) with `512d Int8` hybrid vector+FTS5 recall, `archive`/`wake` formalized forgetting & 0-byte `Vec2Text` vector Forget, zero-plaintext credential vault & Aho-Corasick outbound leak firewall, and canonical block notes with multi-space zero-copy mounts (`note_space_mounts`), `Today` daily notes, `"surface"` blocks, and `[[wikilinks]]`.
5. **Ring-2 (`packages/ports`, plus in-flight `packages/ui`)** — Thin verified adapters (`@earendil-works/pi-ai` multi-model gateway, 35-model builtin catalog & gateway Embedding auto-detect, plain-folder 2PC undo, 4-CLI lossless handoff & `--unshare-all` confinement, Email/CalDAV/MCP connectors, `silan-ime` M5 ES256 DPoP, multi-machine nodes & E2EE standby relay; legacy `@playwright/mcp` scheduled for `v0.6` demotion in favor of Electron `WebContentsView` CDP + Skydive-class `DesktopUsePort` / `LiveScreenPort`); plus pure Props-only `@silan/ui` (`packages/ui`, zero app state/IO, in progress).
6. **Externalized Assets (`config/{s2,models}/`)** — Hot-reloadable Markdown prompts & JSON soft harness policies (`config/s2/`, 5-layer zero-migration overrides + fail-closed kernel ceilings) and builtin `chat / embedding / rerank / asr` model capability/pricing catalog (`config/models/model-catalog.json`).
7. **Host & Clients (`apps/{daemon,cli,web,ui-docs,desktop}`)** — Single-authoritative daemon (Hono HTTP + SSE + monotonic WS + `/mcp/memory` + `rg` doc search), headless CLI, responsive React 19 Agent OS web UI (`v0.4–v0.5` + `v0.5.5-W1` `Today` V1 & craft polish shipped), living 3-Tab Design & UX Studio (`apps/ui-docs`, in progress), and planned `v0.6` Electron desktop thin shell with Skydive-class real-time screen/voice collaboration.

## Quick Verification

Requires Node.js >= 24 (tested on Node 26 with native TypeScript execution and built-in `node:sqlite`).

```bash
npx tsc --noEmit
npm run test:boundary && node --test tests/brand-boundary.test.ts
npm test
npm --prefix apps/web test
node evals/v0.5-s2-benchmark/run.ts
```

## Documentation

- [AGENTS.md](./AGENTS.md) — Fixed one-page operating rules, strict 4-ring closure, and **Global Elegance over Local Suboptimization**.
- [docs/DEV_WORKFLOW.md](./docs/DEV_WORKFLOW.md) — Global Elegance standard (Deep Modules, VSync 60–240Hz, `1,000 LOC` cohesion self-audit), sweet-spot parallelism, and tiered verification gates.
- [docs/brand/BRAND_GUIDELINES.md](./docs/brand/BRAND_GUIDELINES.md) — Brand identity, visual tokens, canonical product terminology, and calm copy discipline.
- [docs/design/DESIGN_PRINCIPLES.md](./docs/design/DESIGN_PRINCIPLES.md) — Conditional progressive disclosure, visual rhythm, and interaction design principles.
- [docs/architecture/FEATURE_MAP.md](./docs/architecture/FEATURE_MAP.md) — Canonical 9-domain / 63-feature map (`F-01`–`F-09`) with milestones, priorities, status, and anti-feature list.
- [docs/architecture/PRODUCT_CAPABILITIES.md](./docs/architecture/PRODUCT_CAPABILITIES.md) — 8 product pillars & daily user journeys.
- [docs/architecture/ROADMAP.md](./docs/architecture/ROADMAP.md) — Unified 4-track product + engineering roadmap (`v0.1.1 → v0.5.5 → v0.6 → v1.0 + S3`).
- [docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md](./docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md) — Settled architectural contract for First-Class Bots, Workstreams, Disclosure Memory, Formalized Forgetting, and Kernel-Backed Clean-Room Isolated Runs (`v0.3.1-backend` → `v0.4`, shipped).
- [docs/architecture/TECH_STACK.md](./docs/architecture/TECH_STACK.md) — Verified dependencies, package DAG, Ring-0/1.5 contract, and `silan-ime` M5 pairing.
- [docs/architecture/KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) — Ring-0 / Ring-1 formal contract & closing axioms.
- [docs/architecture/KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) — Explicit physical & mathematical boundaries.
- [docs/plans/](./docs/plans/) — Milestone execution plans (`v0.1.1` → `v0.5.5` & `s2-harness-v2`) · [docs/research/](./docs/research/) — Frontier paper & clean-adoption OSS research archive.
