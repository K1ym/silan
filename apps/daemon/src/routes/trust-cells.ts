import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { S2_COEDIT_ACTION_CLASS } from "../../../../packages/cognition/src/index.ts";
import {
  UpdateTrustCellEnvelopeInputSchema,
  type CapabilityCell,
} from "../../../../packages/contracts/src/index.ts";
import { canonicalizeBestEffort, isPathWithin } from "../../../../packages/ports/src/fs/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  computeSpaceMandateFingerprint,
  isTrustCellShredded,
  presentPlainChineseTrustCell,
} from "../services/trust-cells.ts";
import type {
  CognitionRuntimeDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

type TrustCellRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<CognitionRuntimeDeps, "trustCellStore"> &
  Partial<Pick<S2Deps, "activeS2RunAborts">>;

function safeCanonicalizeAbsoluteScope(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || (!path.isAbsolute(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed))) {
    return null;
  }
  try {
    return canonicalizeBestEffort(trimmed);
  } catch {
    return null;
  }
}

function doesRunMountScopeMatchTarget(
  activeMountRoots: ReadonlySet<string> | undefined,
  targetScope: string,
): { shouldAbort: boolean; conservative: boolean } {
  // Fail-closed: active same-space runs that have not reported any mount roots must be conservatively aborted.
  if (!activeMountRoots || activeMountRoots.size === 0) {
    return { shouldAbort: true, conservative: true };
  }
  const canonicalTarget = safeCanonicalizeAbsoluteScope(targetScope);
  if (!canonicalTarget) {
    return { shouldAbort: true, conservative: true };
  }
  for (const rawRoot of activeMountRoots) {
    const canonicalRoot = safeCanonicalizeAbsoluteScope(rawRoot);
    if (!canonicalRoot) {
      return { shouldAbort: true, conservative: true };
    }
    if (
      canonicalRoot === canonicalTarget ||
      isPathWithin(canonicalTarget, canonicalRoot) ||
      isPathWithin(canonicalRoot, canonicalTarget)
    ) {
      return { shouldAbort: true, conservative: false };
    }
  }
  return { shouldAbort: false, conservative: false };
}

export interface TrustCellRunAbortReport {
  readonly abortedRunCount: number;
  readonly conservativeAbortCount: number;
  readonly skippedOtherDirCount: number;
}

/**
 * Precisely aborts active `s2.files_patch_batch` runs matching `(spaceId, actorScope, targetScope)`
 * via `ActiveS2RunAbort.activeMountRoots`:
 * - Matches exact, ancestor, or descendant canonical directory scopes (including symlinks).
 * - Fail-closed: conservatively aborts matching same-space runs with missing/empty `activeMountRoots`.
 * - Preserves concurrent runs explicitly scoped to unrelated directories.
 */
export function abortS2RunsForTrustCell(
  aborts: S2Deps["activeS2RunAborts"] | undefined,
  cell: Pick<CapabilityCell, "spaceId" | "botId" | "actorScope" | "actionClass" | "targetScope">,
  reason: "TrustCellFrozen" | "TrustCellRevoked",
): TrustCellRunAbortReport {
  const report = { abortedRunCount: 0, conservativeAbortCount: 0, skippedOtherDirCount: 0 };
  if (!aborts || cell.actionClass !== S2_COEDIT_ACTION_CLASS) return report;

  for (const entry of aborts.values()) {
    if (entry.spaceId !== cell.spaceId) continue;

    let actorMatches = false;
    if (cell.botId !== null) {
      actorMatches = entry.botId === cell.botId;
    } else if (cell.actorScope === "silan:brain") {
      actorMatches = entry.botId === null && !entry.ownerActorId?.startsWith("agent:");
    } else if (cell.actorScope.startsWith("agent:")) {
      actorMatches = entry.botId === null && entry.ownerActorId === cell.actorScope;
    }
    if (!actorMatches) continue;

    const scopeMatch = doesRunMountScopeMatchTarget(entry.activeMountRoots, cell.targetScope);
    if (!scopeMatch.shouldAbort) {
      report.skippedOtherDirCount += 1;
      continue;
    }

    entry.steerQueue?.close();
    if (!entry.controller.signal.aborted) {
      if (entry.abortReason === undefined) {
        entry.abortReason = "authority_revoked";
      }
      entry.controller.abort(new Error(reason));
      report.abortedRunCount += 1;
      if (scopeMatch.conservative) {
        report.conservativeAbortCount += 1;
      }
    }
  }
  return report;
}

const FreezeBodySchema = z.object({ unfreeze: z.boolean().default(false) }).strict();
const RevokeBodySchema = z.object({ reason: z.string().trim().min(1).max(500).default("已由你手动吊销") }).strict();

export function registerTrustCellRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: TrustCellRouteDeps): void {
  app.get("/api/spaces/:id/trust-cells", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const cells = deps.trustCellStore
      .listCells(space.id)
      .filter((cell) => !cell.botCompartmentId || !isCompartmentShreddedAnywhere(deps, cell.botCompartmentId))
      .map(presentPlainChineseTrustCell);
    return c.json({ cells });
  });

  app.get("/api/trust-cells/:cellId", (c) => {
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    return c.json({ cell: presentPlainChineseTrustCell(cell) });
  });

  app.get("/api/trust-cells/:cellId/events", (c) => {
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    const rawLimit = Number(c.req.query("limit") ?? "100");
    return c.json({ events: deps.trustCellStore.listCellEvents(cell.id, Number.isFinite(rawLimit) ? rawLimit : 100) });
  });

  app.post("/api/trust-cells/:cellId/freeze", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: freezing trust cell requires human authority" }, 403);
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    const body = await c.req.text();
    const parsed = body.trim()
      ? await parseJsonBody(new Request(c.req.url, { method: "POST", body }), FreezeBodySchema)
      : { ok: true as const, data: { unfreeze: false } };
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const updated = deps.trustCellStore.freezeCell(cell.id, deps.kernel.getAuthorityEpoch(), parsed.data.unfreeze);
    if (updated && !parsed.data.unfreeze) {
      abortS2RunsForTrustCell(deps.activeS2RunAborts, updated, "TrustCellFrozen");
    }
    return c.json({ cell: updated ? presentPlainChineseTrustCell(updated) : null });
  });

  app.post("/api/trust-cells/:cellId/revoke", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: revoking trust cell requires human authority" }, 403);
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    const body = await c.req.text();
    const parsed = body.trim() ? await parseJsonBody(new Request(c.req.url, { method: "POST", body }), RevokeBodySchema) : { ok: true as const, data: { reason: "已由你手动吊销" } };
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const epoch = deps.kernel.getAuthorityEpoch();
    const updated = deps.trustCellStore.revokeCell(cell.id, epoch, parsed.data.reason);
    if (updated) {
      abortS2RunsForTrustCell(deps.activeS2RunAborts, updated, "TrustCellRevoked");
      deps.store.emitEvent({
        type: "trust_cell.revoked",
        spaceId: cell.spaceId,
        entityId: cell.id,
        authorityEpoch: epoch,
        payload: { cellId: cell.id, reason: updated.revokedReason ?? parsed.data.reason, eventKind: "human_reject", requiredConfirmations: updated.requiredConfirmations },
      });
    }
    return c.json({ cell: updated ? presentPlainChineseTrustCell(updated) : null });
  });

  app.post("/api/trust-cells/:cellId/reset", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: resetting trust cell requires human authority" }, 403);
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    const fp = computeSpaceMandateFingerprint(deps.store, cell.spaceId);
    const updated = deps.trustCellStore.resetCell(cell.id, deps.kernel.getAuthorityEpoch(), fp);
    return c.json({ cell: updated ? presentPlainChineseTrustCell(updated) : null });
  });

  app.patch("/api/trust-cells/:cellId/envelope", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: updating trust cell envelope requires human authority" }, 403);
    }
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    const parsed = await parseJsonBody(c.req.raw, UpdateTrustCellEnvelopeInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const result = deps.trustCellStore.updateEnvelope(cell.id, parsed.data, { maxFilesCeiling: 10 });
    if (!result) return c.json({ error: "TrustCellNotFound" }, 404);
    return c.json({ cell: presentPlainChineseTrustCell(result.cell), widened: result.widened });
  });
}
