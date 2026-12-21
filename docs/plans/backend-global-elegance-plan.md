# Backend Global Elegance Governance Plan (`apps/daemon/src/`)

> Scope: Pure structural refactoring of `apps/daemon/src/` with **zero behavioral changes**, guarded by the full regression suite (`327+` tests + `eval:v02` + `v0.5-s2-benchmark`) and an independent cross-model Red-Team review.
>
> **Hard Non-Goals / Forbidden Zones (Zero-Collision Isolation)**:
> - Never modify: `packages/kernel/src/**`, `packages/vm/src/**`, `AGENTS.md`, `packages/contracts/**`, `apps/web/**`, `packages/ui/**`, `apps/ui-docs/**`, `package.json`, `package-lock.json`, `apps/web/package*.json`, `docs/design/**`.
> - Never touch: live `:4731`, `/home/ubuntu/.silan-data`, main repo `apps/web/dist`.
> - Never merge into `main` or `git push`; commit cleanly on local branch `refactor/daemon-global-elegance`.

---

## Target 1: 113 Flat Files → 7 Domain Subdirectories + Minimal Root

### Root (`apps/daemon/src/`, 5 files)
| New Path | Source File(s) | Responsibility |
| --- | --- | --- |
| `index.ts` | `index.ts` | `createDaemon` entry point & public re-exports |
| `types.ts` | `types.ts` | Public daemon contracts + sliced `DaemonDeps` / `RouteSafeDaemonDeps` |
| `bootstrap-stores.ts` | `bootstrap-stores.ts` | Store/port/redactor/shared-space/WS bootstrap wiring |
| `lock.ts` | `lock.ts` | Single-instance `daemon.lock` process guard |
| `http-bridge.ts` | `http-bridge.ts` | Node HTTP ↔ Hono Fetch adapter & origin/loopback perimeter |

### `routes/` (HTTP/WS routes & thin request/auth helpers — **0 raw SQL, 0 `node:sqlite`, 0 `.getDatabase()`**)
| New Path | Source File(s) | Notes |
| --- | --- | --- |
| `routes/index.ts` | `routes.ts` (router shell + middleware) | Central `createDaemonRouter`, `/health`, `/api/*` auth + redaction middleware, sub-router mounting |
| `routes/core.ts` | `routes.ts` (Spaces, Mandates, Deliberations, Spend, Events) | Global memory check moved to `stores/cognition-queries.ts` |
| `routes/helpers.ts` | `route-helpers.ts` (HTTP/auth helpers only) | Ring-0 SQLite queries moved to `stores/ring0-inspect.ts` |
| `routes/auth.ts` | `routes-auth.ts` | Session auth, CSRF guard, WS ticket |
| `routes/backup.ts` | `routes-backup.ts` | Backup export, open-export, IME device revoke |
| `routes/bots.ts` | `routes-bots.ts` | Bots CRUD, Space↔Bot mount, archive/wake (SQL moved to `stores/cognition-queries.ts`) |
| `routes/bot-turn.ts` | `routes-bot-turn.ts` | Direct 1v1 Bot turn |
| `routes/browser.ts` | `routes-browser.ts` | Managed browser routes |
| `routes/cognition.ts` | `routes-cognition.ts` + `routes-cognition-v03.ts` (minus playbooks & SQL) | Situation, Living Synthesis, Tensions, Preference Samples, Reflection, Icebreaker (eliminates `-v03` split) |
| `routes/collaborations.ts` | `routes-collaborations.ts` | Multi-bot collaboration routes |
| `routes/connectors.ts` | `routes-connectors.ts` | Email/Calendar connector routes |
| `routes/conversations.ts` | `routes-conversations.ts` | Space & Bot conversation/turn history routes |
| `routes/daily.ts` | `routes-daily.ts` | Daily commitments, margin notes, deliberation search |
| `routes/effects.ts` | `routes-effects.ts` (HTTP route only) | SQL & Ring-0 projection moved to `stores/effects.ts` |
| `routes/files.ts` | `routes-files.ts` | Mounted folder read/write/undo routes |
| `routes/ime.ts` | `routes-ime.ts` | IME OAuth DPoP & assist routes |
| `routes/isolated.ts` | `routes-isolated.ts` | Clean-room isolated run routes |
| `routes/lineage.ts` | `routes-lineage.ts` (HTTP routes only) | Ring-0+Cognition tx/provenance logic moved to `services/lineage.ts` |
| `routes/mcp.ts` | `routes-mcp.ts` | Space MCP connector routes |
| `routes/mcp-memory.ts` | `routes-mcp-memory.ts` | Public OAuth/StreamableHTTP MCP memory & admin routes |
| `routes/memory.ts` | `routes-memory.ts` + `routes-memory-crud.ts` | Cohesive Memory CRUD, search, window, suppression, checkpoints (preserving static-before-`:id` order) |
| `routes/memory-consolidation.ts` | `routes-memory-consolidation.ts` | Idle consolidation, conflicts, Memory V2 mount |
| `routes/model-catalog.ts` | `routes-model-catalog.ts` | Builtin model catalog & embedding detection |
| `routes/nodes.ts` | `routes-nodes.ts` | Execution nodes & relay routes |
| `routes/notes.ts` | `routes-notes.ts` | Space notes CRUD & Today/Wiki mount |
| `routes/plans.ts` | `routes-plans.ts` (HTTP routes only) | `cancelPreDispatchEffects` / `pausePlansOnAuthorityFlip` moved to `services/plans.ts` |
| `routes/playbooks.ts` | `routes-playbooks.ts` + `playbook-route-helpers.ts` + built-in playbooks from `routes-cognition-v03.ts` | Unified Playbook V1 & V2 routes + source bundle helpers |
| `routes/recipes.ts` | `routes-recipes.ts` | Space recipe routes |
| `routes/runtime.ts` | `routes-runtime.ts` | Runtime turn (JSON & SSE) |
| `routes/s2.ts` | `routes-s2.ts` + `routes-s2-assets.ts` + `routes-s2-control.ts` | Unified S2 batches, fiber resume, assets hot-reload, steer/follow-up |
| `routes/security.ts` | `routes-security.ts` | Vault secrets, holds, compartment shred, secret scrub |
| `routes/settings.ts` | `routes-settings.ts` | Runtime model & gateway settings |
| `routes/shared-spaces.ts` | `routes-shared-spaces.ts` | Mode A Shared Space lifecycle, sync, host promotion & honest Forget routes |
| `routes/shared-space-mode-b.ts` | `shared-space-mode-b.ts` | Mode B private draft, excerpt export & conflict card routes (all Hono routes strictly inside `routes/`) |
| `routes/sovereignty.ts` | `routes-sovereignty.ts` | Web clipper, audio memo, export sovereignty routes |
| `routes/static-web.ts` | `static-web.ts` | Built SPA static asset serving |
| `routes/today.ts` | `routes-today.ts` | Today calendar, daily note, multi-space note mounts |
| `routes/trust-cells.ts` | `routes-trust-cells.ts` (HTTP routes only) | Trust-cell gate/overturn orchestration moved to `services/trust-cells.ts` |
| `routes/wiki.ts` | `routes-wiki.ts` | Personal Wiki & Memory V2 (`distill`, `hybrid-search`) routes |
| `routes/workspace-bootstrap.ts` | `routes-workspace-bootstrap.ts` | Single-round-trip workspace bootstrap & space snapshot |
| `routes/workstreams-drift.ts` | `routes-workstreams-drift.ts` | Contract drift scan & alert ack routes |

### `stores/` (SQLite schemas, queries, persistence, shred-purge, Ring-0 read-only inspection)
| New Path | Source File(s) | Notes |
| --- | --- | --- |
| `stores/daemon-store.ts` | `store.ts` + commitments & chat-turn ops from `store-ext.ts` | Encapsulates `daemon.sqlite` (also exposes conversation/settings/effect/exclusion queries so routes never call `getDatabase()`) |
| `stores/shred-purge.ts` | Purge, tombstone, pending-shred & citation scrub from `store-ext.ts` | Replaces meaningless `-ext` split with cohesive erasure store |
| `stores/mappers.ts` | `store-mappers.ts` | Core DDL & row mappers |
| `stores/ledger.ts` | `store-ledger.ts` | Spend ledger & budget queries |
| `stores/settings.ts` | `store-settings.ts` | Runtime model settings & conversation pagination/deletion |
| `stores/bots.ts` | `store-bots.ts` + `store-bots-schema.ts` | Merged Bot & SpaceBot store (adds `listAllSpaceBotMounts()`) |
| `stores/collaborations.ts` | `store-collaborations.ts` + `store-collaborations-schema.ts` | Merged Collaboration store |
| `stores/connectors.ts` | `store-connectors.ts` | Email/Calendar connector store |
| `stores/contracts.ts` | `store-contracts.ts` | Workstream contract digest & drift alert store |
| `stores/isolated.ts` | `store-isolated.ts` | Clean-room sealed runs store (adds `listAllIsolatedCompartmentIds()`) |
| `stores/mcp.ts` | `store-mcp.ts` | MCP connector store |
| `stores/mcp-memory.ts` | `store-mcp-memory.ts` | MCP memory OAuth clients & tokens store |
| `stores/attempts.ts` | `store-attempts.ts` | Executor failover attempts store |
| `stores/nodes.ts` | `store-nodes.ts` | Execution nodes & leases store |
| `stores/shared-spaces.ts` | `store-shared-spaces.ts` + `store-shared-disclosure.ts` | Merged Mode A/B Shared Space store |
| `stores/preference-samples.ts` | Preference sample DDL & CRUD from `routes-cognition-v03.ts` | Dedicated store for `preference_sample_sets` |
| `stores/cognition-queries.ts` | New cohesive query store over `cognition.sqlite` | Eliminates all raw SQL & `.getDatabase()` from routes (`hasUnscopedGlobalMemoryInCompartment`, `listMarginNoteIdsInCompartments`, lineage/memory/wiki/preference queries) |
| `stores/ring0-inspect.ts` | Ring-0 read-only SQLite queries from `route-helpers.ts` & `routes-effects.ts` | Read-only `kernel.sqlite` inspection (`inspectRing0*`, `listRing0EffectRows`) |
| `stores/effects.ts` | Effect owner & visible projection from `routes-effects.ts` | `resolveRing0EffectOwnerSpace`, `listVisibleRing0Effects` |

### `services/` (Genuine multi-store, cross-space, 2PC, cascading & streaming orchestration only)
- `services/compartment-shred.ts` (from `compartment-shred.ts`)
- `services/shred-bot-records.ts` (from `shred-bot-records.ts`)
- `services/memory-wiki.ts` (from `memory-wiki-wiring.ts` + `filterVisibleMarginNotes` from `routes-wiki.ts`)
- `services/lineage.ts` (Ring-0 + Cognition provenance tx/upsert/link/bind orchestration from `routes-lineage.ts`)
- `services/lineage-closure.ts` (from `lineage-closure.ts`)
- `services/lineage-expansion.ts` (from `lineage-expansion.ts`)
- `services/workspace-snapshot.ts` (from `workspace-snapshot.ts`)
- `services/workstream-contracts.ts` (from `workstream-contracts.ts`)
- `services/shared-space-hub.ts` (from `shared-space-hub.ts`)
- `services/shared-space-ingest.ts` (from `shared-space-ingest.ts`)
- `services/trust-cells.ts` (trust cell auto-gate, mandate fingerprint, flip/undo/cancel overturns from `routes-trust-cells.ts`)
- `services/plans.ts` (`cancelPreDispatchEffects`, `pausePlansOnAuthorityFlip` from `routes-plans.ts`)
- `services/folder-snapshot.ts` (from `folder-snapshot.ts` + read-only mounted folder scan from `routes-cognition-v03.ts`)

### `s2/` (9 files)
- `s2/asset-loader.ts`, `s2/doc-search.ts`, `s2/mcp-plugin.ts`, `s2/resume-runner.ts`, `s2/saga-backend.ts`, `s2/space-instructions.ts`, `s2/tool-backend.ts`, `s2/trajectory-store.ts`, `s2/turn-persistence.ts`

### `runtime/` (16 files)
- `runtime/attachments.ts`, `runtime/basis.ts`, `runtime/bot-turn.ts`, `runtime/single-turn-fallback.ts`, `runtime/tools.ts`
- `runtime/executor-failover-runner.ts`, `runtime/executor-isolation-launcher.ts`, `runtime/executor-turn-bridge.ts`
- `runtime/collaboration-baseline.ts`, `runtime/collaboration-bootstrap.ts`, `runtime/collaboration-evidence.ts`, `runtime/collaboration-runner.ts`
- `runtime/isolated-cascade.ts`, `runtime/isolated-reveal.ts`, `runtime/isolated-runner.ts`
- `runtime/ws-hub.ts`

### `security/` (4 files)
- `security/auth.ts`, `security/session-auth.ts`, `security/shared-space-policy.ts`, `security/secret-scrub.ts` (merged `secret-scrub.ts` + `secret-scrub-artifacts.ts`)

### `connectors/` (5 files)
- `connectors/bootstrap.ts` (from `wavec2-bootstrap.ts`), `connectors/dispatch.ts` (from `connector-dispatch.ts`), `connectors/mcp-memory-oauth.ts`, `connectors/mcp-memory-tools.ts`, `connectors/node-hub.ts`

---

## Target 2: Zero Raw SQL in Routes + `BOUNDARY-ROUTE-NO-SQL` Gate
- Sink all 22 raw SQL calls across the 8 route files + 5 in `route-helpers.ts` into `stores/` (`stores/cognition-queries.ts`, `stores/preference-samples.ts`, `stores/ring0-inspect.ts`, `stores/effects.ts`, `stores/daemon-store.ts`, `stores/bots.ts`, `stores/isolated.ts`).
- Add `BOUNDARY-ROUTE-NO-SQL` at the tail of `tests/boundary.test.ts` scanning `apps/daemon/src/routes/**/*.ts` and asserting **0** `.prepare(`, **0** `.exec(`, **0** `node:sqlite` / `DatabaseSync`, **0** `.getDatabase(`, and **0** raw-DB deps slice imports (`DaemonRouterDeps` / `DaemonDeps` / `StorageCoreDeps` / `MemoryWikiDeps` / `NotesDeps`) outside `routes/index.ts`.

## Target 3: Eliminate Artificial `-ext` / `-v03` / `-schema` Splits
- All 600-LOC forced splits merged naturally under `1,000 LOC` (`BOUNDARY-1` clean with 0 allowlist entries needed).

## Target 4: Narrow `DaemonDeps` Slices & Route-Safe Store Views
- Partition `DaemonDeps` into 8 domain slices in `apps/daemon/src/types.ts`:
  - `StorageCoreDeps` (`RouteStorageCoreDeps` with `RouteSafeDaemonStore = Omit<DaemonStore, "getDatabase">`)
  - `AuthSecurityDeps`
  - `SpaceConversationDeps`
  - `MemoryWikiDeps` (`RouteMemoryWikiDeps` with `RouteSafeMemoryStore = Omit<MemoryProjectionStore, "getDatabase">`)
  - `NotesDeps` (`RouteNotesDeps` with `RouteSafeNoteStore = Omit<NoteStore, "getDatabase">`)
  - `CognitionRuntimeDeps`
  - `S2Deps`
  - `ConnectorsDeps`
- Compose `export interface DaemonDeps extends ...` and alias `export type DaemonRouterDeps = DaemonDeps` for 100% compatibility.
- Narrow every route registration function under `apps/daemon/src/routes/` to its minimal route-safe slice so raw `DatabaseSync` handles cannot leak into routes at compile time.

---

## Execution Waves
1. **Wave 1**: Create `stores/` (merged stores + new `cognition-queries.ts`, `preference-samples.ts`, `ring0-inspect.ts`, `effects.ts`), `security/`, `connectors/`, `s2/`, `runtime/`, `services/`, and `routes/` (merged fragments, SQL sunk out of routes, updated external test/eval imports), verify `npx tsc --noEmit` + `npm run test:boundary` + targeted tests.
2. **Wave 2**: Slice `DaemonDeps` in `types.ts`, narrow all route registration signatures to route-safe slices, eliminate remaining `.getDatabase()` calls in routes, add `BOUNDARY-ROUTE-NO-SQL` in `tests/boundary.test.ts`, strengthen `tests/v04-web-live-w3.test.ts` recursive walk, verify `npx tsc --noEmit` + `npm run test:boundary`.
3. **Wave 3**: Full verification suite (`tsc`, `test:boundary`, `brand-boundary`, `npm test` 327/327, `apps/web` 149/149, `eval:v02` 10/10, `v0.5-s2-benchmark` 23/23), independent cross-model Red-Team review (`APPROVE`, 0 Blocking), clean local commit on `refactor/daemon-global-elegance`.
