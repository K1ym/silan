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
3. **Sandbox & Referee (`packages/sandbox`)** — Linux `bwrap --unshare-all` (`--unshare-net`, `--tmpfs /home`, minimal allowlist `--ro-bind`) zero-ambient-authority async runner with `AbortSignal`, whitelist env, `node_modules` fingerprinting, and `HarnessClosureHash` referee verification.
4. **Ring-1.5 (`packages/{contracts,secrets,memory,notes,cognition}`)** — Silan cognitive core (`SituationFrame`, `LivingSynthesis`, `TensionCard`, `Deliberation`, `Commitment`, `S2` self-hosted execution loop, Playbook V2), 5-scope disclosure memory (`global`/`space`/`conversation`/`bot`/`botInSpace`) with `archive`/`wake` formalized forgetting, zero-plaintext credential vault & Aho-Corasick outbound leak firewall, and canonical block notes.
5. **Ring-2 (`packages/ports`)** — Thin verified adapters (`@earendil-works/pi-ai` multi-model gateway, plain-folder 2PC undo, 4-CLI lossless handoff & `--unshare-all` confinement, Playwright managed browser, Email/CalDAV/MCP connectors, `silan-ime` M5 ES256 DPoP, multi-machine nodes & E2EE standby relay).
6. **Externalized S2 Assets (`config/s2/`)** — Hot-reloadable Markdown prompts and JSON soft harness policies with 5-layer zero-migration overrides and fail-closed kernel ceilings (`v0.5.1`).
7. **Host & Clients (`apps/{daemon,cli,web,desktop}`)** — Single-authoritative daemon (Hono HTTP + SSE + monotonic WS + `/mcp/memory`), headless CLI, responsive React 19 Agent OS web UI (`v0.4–v0.5` shipped; new major visual surfaces remain prototype-first gated), and planned thin desktop shell (`v0.6`).

## Quick Verification

Requires Node.js >= 24 (tested on Node 26 with native TypeScript execution and built-in `node:sqlite`).

```bash
npm test
```

## Documentation

- [AGENTS.md](./AGENTS.md) — Fixed one-page operating rules & automated CI gates.
- [docs/DEV_WORKFLOW.md](./docs/DEV_WORKFLOW.md) — Roles, tiered verification gates, and Lev's Frontend Prototype-First mandate.
- [docs/brand/BRAND_GUIDELINES.md](./docs/brand/BRAND_GUIDELINES.md) — Brand identity, visual tokens, canonical product terminology, and calm copy discipline.
- [docs/design/DESIGN_PRINCIPLES.md](./docs/design/DESIGN_PRINCIPLES.md) — Conditional progressive disclosure, visual rhythm, and interaction design principles.
- [docs/architecture/FEATURE_MAP.md](./docs/architecture/FEATURE_MAP.md) — Canonical 9-domain / 63-feature map (`F-01`–`F-09`) with milestones, priorities, status, and anti-feature list.
- [docs/architecture/PRODUCT_CAPABILITIES.md](./docs/architecture/PRODUCT_CAPABILITIES.md) — 8 product pillars & daily user journeys.
- [docs/architecture/ROADMAP.md](./docs/architecture/ROADMAP.md) — Unified 4-track product + engineering roadmap (`v0.1.1 → v0.5.5 → v0.6 → v1.0 + S3`).
- [docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md](./docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md) — Settled architectural contract for First-Class Bots, Workstreams, Disclosure Memory, Formalized Forgetting, and Kernel-Backed Clean-Room Isolated Runs (`v0.3.1-backend` → `v0.4`, shipped).
- [docs/architecture/TECH_STACK.md](./docs/architecture/TECH_STACK.md) — Verified dependencies, package DAG, Ring-0/1.5 contract, and `silan-ime` M5 pairing.
- [docs/architecture/KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) — Ring-0 / Ring-1 formal contract & closing axioms.
- [docs/architecture/KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) — Explicit physical & mathematical boundaries.
- [docs/plans/](./docs/plans/) — Milestone execution plans (`v0.1.1` → `v0.5` & `s2-harness-v2`) · [docs/research/](./docs/research/) — Frontier paper & clean-adoption OSS research archive.
