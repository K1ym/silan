# AGENTS.md

> Silan is an Agentic OS and the name of its native agent. People and agents share the same work. The system governs state, permissions and effects. The agent brings understanding and judgement within those limits.
> Keep local-first operation and optimize for long-term human use. Start with [product direction](docs/PRODUCT_DIRECTION.md) and the [current priorities and plan](docs/architecture/ROADMAP.md#direction-review).

## Architecture Invariants
- **Strict 4-ring layering**:
  - Ring-0 (Kernel): zero business vocabulary; owns truth/storage, erasure, authority/IFC, resource conservation, and mediated effects.
  - Ring-1 (Orchestration): closed combinators and non-blocking taps; depends only on Ring-0.
  - Ring-1.5 (Cognition): memory semantics, mandates, deliberations, attention; never bypasses Ring-0 to touch external I/O directly.
  - Ring-2 (Ports & Clients): thin, replaceable adapters and UIs.
- **Closure test**: If enforcing safety forces Ring-0 to learn a business noun, fix the abstraction—never hack the kernel.
- **Global Elegance over Local Suboptimization**: Optimize for system-wide simplicity, end-to-end UX coherence, and low total cost of change—never dogmatic local purity. Build deep modules: UI primitives & core surfaces (`packages/ui`) carry zero app state/IO while one-off views compose them cleanly (no 20-prop pass-through shells); domain engines (`packages/*`) carry zero HTTP/FS/UI coupling; thin shells (`apps/web`, `apps/daemon` routes) wire state/transport with zero raw SQL in routes and natural domain cohesion (no flat dumps or artificial `-ext`/`-v03` line-packing splits).

## Behavioral Rules (Anti-Drift)
- **Read before editing; contract before implementation.** Never invent APIs or assume file state.
- **Minimal blast radius.** Change only what the task requires; no speculative abstractions, no drive-by refactors.
- **Reversible vs. irreversible decisions.** Decide reversible local details autonomously; stop and confirm before irreversible contract, schema, data, or architecture forks.
- **No fake green or silent degradation.** Never mock away the core invariant under test, skip failing tests, weaken verification harnesses, or report unverified/degraded paths as guaranteed. State what cannot be tested plainly.
- **Scope & kernel stop-loss.** Out-of-scope ideas go to the roadmap parking lot. Post-freeze kernel changes require a concrete failing repro from upper layers.
- **Clean adoption, never hand-roll commodities.** Ring-0/1 stay zero-dep; outside Ring-0/1, default to mature, permissive-licensed libraries behind thin ports instead of hand-rolling parsers, protocols, crypto, state sync, or UI primitives, and never wholesale-copy legacy code.
- **Universal human-first primitives, zero developer chauvinism.** Silan is for all personal users (writers, learners, shop owners, marketers, designers, parents, PMs, developers); keep OS primitives, schemas, and default UX domain-neutral and open-ended—profession/tool workflows live in Space recipes, guided templates, and pluggable ports, never hardcoded into core enums or universal UI.

## Meta-Rule (Preventing Rule Rot)
- **Mechanize over prose.** If a mistake is repeatable, add a test/lint/type gate instead of appending another line here.
- **Keep this file timeless and under one page.** Put toolchain quirks, active SDK lists, and stage-specific details in nearest subdir `AGENTS.md` or `docs/`, and read `package.json`, subdir `AGENTS.md`, `docs/DEV_WORKFLOW.md`, and `docs/architecture/` on demand.
