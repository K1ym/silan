import type { Hono } from "hono";
import { z } from "zod";
import { UpdateTrustCellEnvelopeInputSchema } from "../../../../packages/contracts/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { computeSpaceMandateFingerprint, isTrustCellShredded } from "../services/trust-cells.ts";
import type { CognitionRuntimeDeps, DaemonVariables, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

type TrustCellRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<CognitionRuntimeDeps, "trustCellStore">;

const FreezeBodySchema = z.object({ unfreeze: z.boolean().default(false) }).strict();
const RevokeBodySchema = z.object({ reason: z.string().trim().min(1).max(500).default("Revoked by user") }).strict();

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
      .filter((cell) => !cell.botCompartmentId || !isCompartmentShreddedAnywhere(deps, cell.botCompartmentId));
    return c.json({ cells });
  });

  app.get("/api/trust-cells/:cellId", (c) => {
    const cell = deps.trustCellStore.getCell(c.req.param("cellId"));
    if (!cell) return c.json({ error: "TrustCellNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), cell.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isTrustCellShredded(deps, cell)) return c.json({ error: "CompartmentShredded" }, 410);
    return c.json({ cell });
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
    return c.json({ cell: updated });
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
    const parsed = body.trim() ? await parseJsonBody(new Request(c.req.url, { method: "POST", body }), RevokeBodySchema) : { ok: true as const, data: { reason: "Revoked by user" } };
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const epoch = deps.kernel.getAuthorityEpoch();
    const updated = deps.trustCellStore.revokeCell(cell.id, epoch, parsed.data.reason);
    if (updated) {
      deps.store.emitEvent({
        type: "trust_cell.revoked",
        spaceId: cell.spaceId,
        entityId: cell.id,
        authorityEpoch: epoch,
        payload: { cellId: cell.id, reason: parsed.data.reason, eventKind: "human_reject", requiredConfirmations: updated.requiredConfirmations },
      });
    }
    return c.json({ cell: updated });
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
    return c.json({ cell: updated });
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
    return c.json({ cell: result.cell, widened: result.widened });
  });
}
