import type { Space } from "../../../packages/contracts/src/index.ts";
import {
  getExternalMemoryProposal,
  getMemoryEntryRawInDb,
  type MemoryAccessContext,
} from "../../../packages/memory/src/index.ts";
import type { DaemonAuthContext, DaemonRouterDeps } from "./types.ts";

/** Unforgeable NUL-prefixed sentinel instructing outer `/api/*` middleware to skip re-redaction on already per-space-redacted payloads (`RT-E3-R4-B2`, `RT-E3-R6-NB1` / `QA-E3-R6-B2`). `IdSchema` and `NON_CANONICAL_PATH_RX` forbid NUL bytes so no user Space ID can collide. */
export const PRE_REDACTED_SENTINEL_SPACE_ID = "\0silan:pre_redacted";

/** Redacts a JSON-serializable payload strictly under its owning space's redaction scope (Shared Space uses `getRedactorForSpace`, personal uses `getRedactorForAuth`). */
export function redactBySpaceScope<T>(
  deps: Pick<DaemonRouterDeps, "store" | "getRedactorForAuth" | "getRedactorForSpace">,
  auth: DaemonAuthContext,
  item: T,
  spaceId: string | null | undefined,
): T {
  const redactor =
    spaceId && getSharedSpaceStrictCompartment(deps, spaceId) !== null
      ? deps.getRedactorForSpace(spaceId)
      : deps.getRedactorForAuth(auth);
  if (redactor.size() === 0) return item;
  return JSON.parse(redactor.redactText(JSON.stringify(item))) as T;
}

/** Redacts many-to-many `allowedSpaceIds` entities (MCP connectors, Nodes, MCP Memory clients): if exclusively attached to Shared Space(s), applies each attached Shared Space's redactor sequentially (zero personal/global Vault oracle); otherwise applies Personal/Global Vault redactor (`RT-E3-R6-B1` / `QA-E3-R6-B1`). */
export function redactByAllowedSpaceIds<T>(
  deps: Pick<DaemonRouterDeps, "store" | "getRedactorForAuth" | "getRedactorForSpace">,
  auth: DaemonAuthContext,
  item: T,
  allowedSpaceIds: readonly string[],
): T {
  if (
    allowedSpaceIds.length > 0 &&
    allowedSpaceIds.every((sid) => getSharedSpaceStrictCompartment(deps, sid) !== null)
  ) {
    let cur = item;
    for (const sid of allowedSpaceIds) cur = redactBySpaceScope(deps, auth, cur, sid);
    return cur;
  }
  return redactBySpaceScope(deps, auth, item, null);
}

/** Redacts mixed-space `GET /api/spend` records per owning `spaceId` (`RT-E3-R6-NB2`). */
export function redactSpendSummary<T extends { records: ReadonlyArray<{ spaceId?: string | null }> }>(
  deps: Pick<DaemonRouterDeps, "store" | "getRedactorForAuth" | "getRedactorForSpace">,
  auth: DaemonAuthContext,
  summary: T,
): T {
  return { ...summary, records: summary.records.map((r) => redactBySpaceScope(deps, auth, r, r.spaceId)) };
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const MEMORY_STATIC_SEGMENTS = new Set([
  "window", "search", "hybrid-search", "distill", "suppress", "suppressions", "access-log", "checkpoints", "consolidate", "conflicts",
]);

/** Explicit allowlist of GET endpoints whose entire response is strictly filtered by `?spaceId=` (`RT-E3-R5-B1`). */
const QUERY_SPACE_SCOPED_GET_PATHS = new Set([
  "/api/search",
  "/api/reflection",
  "/api/memory",
  "/api/memory/window",
  "/api/memory/conflicts",
  "/api/mcp-memory/proposals",
  "/api/commitments",
  "/api/commitments/surfacing",
  "/api/margin-notes",
  "/api/wiki/pages",
  "/api/wiki/lint",
  "/api/mandates",
  "/api/deliberations",
  "/api/spend",
  "/api/effects",
  "/api/connectors/accounts",
  "/api/isolated-runs",
]);

/** Returns true iff `space` is classified as a 3–5 person Shared Space via persisted `spaceKind`. */
export function isSharedSpace(space: Pick<Space, "spaceKind"> | null | undefined): boolean {
  return space?.spaceKind === "shared";
}

/** Returns strict Mode A compartment ID if `spaceId` resolves to a Shared Space, otherwise `null`. */
export function getSharedSpaceStrictCompartment(
  deps: Pick<DaemonRouterDeps, "store">,
  spaceId: string | null | undefined,
): string | null {
  if (!spaceId) return null;
  const sp = deps.store.getSpace(spaceId);
  return sp?.spaceKind === "shared" ? sp.compartmentId : null;
}

/**
 * Detects whether an HTTP `/api/*` request targets a Shared Space (for scope-isolated response redaction, `QA-E3-R2-B2` + `RT-E3-R3-B2` + `RT-E3-R5-B1`).
 * Entity/space-routed paths ALWAYS return immediately without falling through to `?spaceId=`, and `?spaceId=`
 * is ONLY consulted on the explicit `QUERY_SPACE_SCOPED_GET_PATHS` allowlist for `GET` requests.
 */
export function detectSharedSpaceIdFromRequest(
  deps: Pick<DaemonRouterDeps, "store" | "noteStore" | "memoryStore" | "planStore" | "commitmentStore" | "trustCellStore">,
  method: string,
  pathname: string,
  querySpaceId?: string,
): string | undefined {
  const parts = pathname.split("/").filter(Boolean);
  const check = (sid: string | null | undefined): string | undefined =>
    sid && getSharedSpaceStrictCompartment(deps, sid) !== null ? sid : undefined;

  if (parts[0] === "api" && parts[1] === "spaces" && parts[2]) {
    return check(safeDecodeSegment(parts[2]));
  }
  if (parts[0] === "api" && parts[1] === "shared-spaces") {
    if (!parts[2] || parts[2] === "join-peer") return PRE_REDACTED_SENTINEL_SPACE_ID;
    if (parts[3] === "mode-b" || parts[3] === "publish-excerpt") return undefined;
    return check(safeDecodeSegment(parts[2]));
  }
  if (parts[0] === "api" && parts[2]) {
    const id = safeDecodeSegment(parts[2]);
    if (parts[1] === "notes") return check(deps.noteStore.getNote(id)?.spaceId);
    if (parts[1] === "memory") {
      const memDb = deps.memoryStore.getDatabase();
      if (id === "checkpoints" && parts[3]) return check(deps.memoryStore.getCheckpoint(safeDecodeSegment(parts[3]))?.spaceId);
      if (id === "suppressions" && parts[3]) {
        const row = memDb.prepare(`SELECT space_id FROM memory_suppressions WHERE id = ?`).get(safeDecodeSegment(parts[3])) as { space_id: string | null } | undefined;
        return check(row?.space_id);
      }
      if (id === "consolidate" && parts[3]) {
        const row = memDb.prepare(`SELECT compartment_id FROM memory_consolidation_batches WHERE batch_id = ?`).get(safeDecodeSegment(parts[3])) as { compartment_id: string | null } | undefined;
        return check(row?.compartment_id ? deps.store.getSpaceByCompartment(row.compartment_id)?.id : undefined);
      }
      if (id === "conflicts" && parts[3]) {
        const row = memDb.prepare(`SELECT space_id, compartment_id FROM memory_conflict_candidates WHERE id = ?`).get(safeDecodeSegment(parts[3])) as { space_id: string | null; compartment_id: string } | undefined;
        return check(row?.space_id ?? (row?.compartment_id ? deps.store.getSpaceByCompartment(row.compartment_id)?.id : undefined));
      }
      if (!MEMORY_STATIC_SEGMENTS.has(id)) return check(getMemoryEntryRawInDb(memDb, id)?.spaceId);
    } else if (parts[1] === "lineage" && parts[2] === "memory" && parts[3]) {
      return check(getMemoryEntryRawInDb(deps.memoryStore.getDatabase(), safeDecodeSegment(parts[3]))?.spaceId);
    } else if (parts[1] === "plans") {
      return check(deps.planStore.getPlanRunBundle(id)?.run.spaceId);
    } else if (parts[1] === "commitments" && id !== "surfacing") {
      return check(deps.commitmentStore.getCommitment(id)?.spaceId);
    } else if (parts[1] === "margin-notes") {
      const row = deps.memoryStore.getDatabase().prepare(`SELECT space_id FROM margin_notes WHERE id = ?`).get(id) as { space_id: string } | undefined;
      return check(row?.space_id);
    } else if (parts[1] === "mandates") {
      return check(deps.store.getMandate(id)?.spaceId);
    } else if (parts[1] === "deliberations") {
      return check(deps.store.getDeliberation(id)?.spaceId);
    } else if (parts[1] === "collaborations") {
      return check(deps.store.collaborations.getRun(id)?.run.spaceId);
    } else if (parts[1] === "trust-cells") {
      return check(deps.trustCellStore.getCell(id)?.spaceId);
    } else if (parts[1] === "compartments" && id !== "pending-shred") {
      return check(deps.store.getSpaceByCompartment(id)?.id);
    } else if (parts[1] === "mcp-memory" && parts[2] === "proposals" && parts[3]) {
      return check(getExternalMemoryProposal(deps.memoryStore.getDatabase(), safeDecodeSegment(parts[3]))?.spaceId);
    }
  }
  if (method.toUpperCase() === "GET" && QUERY_SPACE_SCOPED_GET_PATHS.has(pathname)) {
    return check(querySpaceId);
  }
  return undefined;
}

/** Marks the Hono context when a JSON-body route targets a Shared Space so global `/api/*` response redaction never leaks personal Vault secret oracles (`QA-E3-R2-B2`). */
export function markSharedSpaceResponse(
  c: { set: (k: "sharedSpaceId", v: string) => void },
  deps: Pick<DaemonRouterDeps, "store">,
  spaceId: string | null | undefined,
): void {
  if (spaceId && getSharedSpaceStrictCompartment(deps, spaceId) !== null) c.set("sharedSpaceId", spaceId);
}

/** Returns all Shared Space compartment IDs (active & archived) for exclusion from ambient personal fan-out. */
export function listSharedSpaceCompartmentIds(deps: Pick<DaemonRouterDeps, "store">): string[] {
  return deps.store
    .listSpaces({ includeArchived: true })
    .filter((s) => s.spaceKind === "shared")
    .map((s) => s.compartmentId);
}

/** Returns all Shared Space IDs (active & archived) for exclusion from unscoped personal views. */
export function listSharedSpaceIds(deps: Pick<DaemonRouterDeps, "store">): Set<string> {
  return new Set(
    deps.store
      .listSpaces({ includeArchived: true })
      .filter((s) => s.spaceKind === "shared")
      .map((s) => s.id),
  );
}

/** Blocks non-`space` memory/suppression writes targeting a Shared Space (`R4-01` + `RT-E3-B3` + `QA-E3-B4`). */
export function getSharedSpaceNonSpaceWriteError(
  deps: Pick<DaemonRouterDeps, "store">,
  spaceId: string | null | undefined,
  scope: string,
): string | null {
  if (getSharedSpaceStrictCompartment(deps, spaceId) === null) return null;
  if (scope === "space") return null;
  if (scope === "global") return "SharedSpaceGlobalWriteBlocked: scope 'global' cannot target a Shared Space";
  if (scope === "bot" || scope === "botInSpace") {
    return "SharedSpacePersonalBotBlocked: personal Bot memory scopes cannot target a Shared Space";
  }
  return `SharedSpaceScopeBlocked: scope '${scope}' cannot target a Shared Space (only 'space' is permitted)`;
}

/** Blocks `scope: "global"` writes targeting a Shared Space (`403 SharedSpaceGlobalWriteBlocked`, `R4-01`). */
export function isSharedSpaceGlobalWriteBlocked(
  deps: Pick<DaemonRouterDeps, "store">,
  spaceId: string | null | undefined,
  scope: string,
): boolean {
  return scope === "global" && getSharedSpaceStrictCompartment(deps, spaceId) !== null;
}

/**
 * Centralized Mode A Shared Space policy enforcement across every daemon route (`R4-01`).
 * Strips cross-space, global, Bot, and explicit disclosure grants on Shared Spaces and excludes
 * Shared Space compartments from ambient personal queries.
 */
export function enforceSharedSpacePolicy(
  deps: Pick<DaemonRouterDeps, "store">,
  ctx: MemoryAccessContext,
): MemoryAccessContext {
  const strictCmp =
    ctx.strictCompartmentId?.trim() ||
    getSharedSpaceStrictCompartment(deps, ctx.spaceId) ||
    (!ctx.spaceId && ctx.targetSpaceIds?.length === 1
      ? getSharedSpaceStrictCompartment(deps, ctx.targetSpaceIds[0])
      : null);

  if (strictCmp) {
    const resolvedSpaceId = ctx.spaceId ?? (ctx.targetSpaceIds?.length === 1 ? ctx.targetSpaceIds[0] : null);
    return {
      ...ctx,
      spaceId: resolvedSpaceId,
      strictCompartmentId: strictCmp,
      allowCrossSpace: false,
      targetSpaceIds: undefined,
      callerMode: undefined,
      botId: null,
      includeAllBots: false,
      grantedMemoryIds: undefined,
      grantedCompartmentIds: undefined,
    };
  }

  const sharedCmps = listSharedSpaceCompartmentIds(deps);
  if (sharedCmps.length === 0) return ctx;
  const sharedSet = new Set(sharedCmps);
  const excluded = new Set<string>(ctx.excludedCompartmentIds ?? []);
  for (const c of sharedCmps) excluded.add(c);
  const filteredTargets = ctx.targetSpaceIds?.filter((sid) => getSharedSpaceStrictCompartment(deps, sid) === null);
  const filteredGrants = ctx.grantedCompartmentIds?.filter((c) => !sharedSet.has(c));

  return {
    ...ctx,
    allowCrossSpace: ctx.targetSpaceIds && filteredTargets?.length === 0 ? false : ctx.allowCrossSpace,
    targetSpaceIds: filteredTargets && filteredTargets.length > 0 ? filteredTargets : undefined,
    excludedCompartmentIds: [...excluded],
    grantedCompartmentIds: filteredGrants && filteredGrants.length > 0 ? filteredGrants : undefined,
  };
}
