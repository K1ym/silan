import type { Hono } from "hono";
import {
  RevokeWorkspaceGrantInputSchema,
  WorkspaceGrantStatusSchema,
} from "../../../../packages/contracts/src/index.ts";
import { redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  presentPlainChineseTrustCell,
  presentPlainChineseWorkspaceGrant,
} from "../services/trust-cells.ts";
import { revokeWorkspaceGrantThreeStep, type WorkspaceGrantServiceDeps } from "../services/workspace-grants.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type { AuthSecurityDeps, DaemonVariables, RouteMemoryWikiDeps, S2Deps } from "../types.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

type WorkspaceGrantRouteDeps = WorkspaceGrantServiceDeps &
  Pick<AuthSecurityDeps, "redactor" | "getRedactorForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<S2Deps, "authorizationMode">;

function isVerifiedOwnerCaller(auth: DaemonVariables["auth"]): boolean {
  if (!isUnrestrictedHuman(auth)) return false;
  const actorId = deriveActorId(auth);
  return actorId !== "human:unknown" && actorId !== "human:anonymous";
}

/**
 * Registers minimal A3-1 standing directory grant query & revocation routes:
 * - `GET /api/spaces/:id/grants`
 * - `POST /api/spaces/:id/grants/:grantId/revoke`
 * Standing grant creation happens exclusively inside the conversation confirmation flow (`POST /s2/fibers/:fiberId/resume`).
 */
export function registerWorkspaceGrantRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: WorkspaceGrantRouteDeps,
): void {
  app.get("/api/spaces/:id/grants", (c) => {
    const spaceId = c.req.param("id");
    const auth = c.get("auth");
    if (!isVerifiedOwnerCaller(auth)) {
      return c.json(
        { error: "SovereignGateDenied: reading workspace grants requires verified unrestricted human authority" },
        403,
      );
    }
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }

    const rawStatus = c.req.query("status");
    const parsedStatus = rawStatus ? WorkspaceGrantStatusSchema.safeParse(rawStatus) : null;
    if (parsedStatus && !parsedStatus.success) {
      return c.json({ error: "ValidationError: status must be 'active', 'revoked', or 'expired'" }, 400);
    }
    const activeOnly = c.req.query("activeOnly") === "1" || c.req.query("activeOnly") === "true";
    const grants = (
      deps.workspaceGrantStore?.listGrants(space.id, {
        ...(parsedStatus?.success ? { status: parsedStatus.data } : {}),
        ...(activeOnly ? { activeOnly: true } : {}),
      }) ?? []
    ).map(presentPlainChineseWorkspaceGrant);
    const spaceRed = deps.getRedactorForSpace(space.id);
    return c.json(
      redactOutboundWireUnknown(
        {
          spaceId: space.id,
          authorizationMode: deps.authorizationMode ?? "legacy_trust_cell",
          grants,
          snapshotCursor: deps.store.getLatestCursor(),
        },
        spaceRed,
        deps.redactor,
      ),
    );
  });

  app.get("/api/spaces/:id/authority", (c) => {
    const spaceId = c.req.param("id");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const cells = deps.trustCellStore
      .listCells(space.id)
      .filter((cell) => !cell.botCompartmentId || !isCompartmentShreddedAnywhere(deps, cell.botCompartmentId))
      .map(presentPlainChineseTrustCell);
    const grants =
      isVerifiedOwnerCaller(auth) && deps.workspaceGrantStore?.hasSchema()
        ? deps.workspaceGrantStore.listGrants(space.id).map(presentPlainChineseWorkspaceGrant)
        : [];
    const spaceRed = deps.getRedactorForSpace(space.id);
    return c.json(
      redactOutboundWireUnknown(
        {
          spaceId: space.id,
          authorizationMode: deps.authorizationMode ?? "legacy_trust_cell",
          cells,
          grants,
          snapshotCursor: deps.store.getLatestCursor(),
        },
        spaceRed,
        deps.redactor,
      ),
    );
  });

  app.post("/api/spaces/:id/grants/:grantId/revoke", async (c) => {
    const spaceId = c.req.param("id");
    const grantId = c.req.param("grantId");
    const auth = c.get("auth");
    if (!isVerifiedOwnerCaller(auth)) {
      return c.json(
        { error: "SovereignGateDenied: revoking workspace grant requires verified unrestricted human authority" },
        403,
      );
    }
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }

    const rawText = await c.req.text();
    const parsed = rawText.trim()
      ? await parseJsonBody(new Request(c.req.url, { method: "POST", body: rawText }), RevokeWorkspaceGrantInputSchema)
      : { ok: true as const, data: {} };
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const outcome = await revokeWorkspaceGrantThreeStep({
      deps,
      space,
      grantId,
      reason: parsed.data.reason,
    });
    if (!outcome) return c.json({ error: "WorkspaceGrantNotFound" }, 404);

    const spaceRed = deps.getRedactorForSpace(space.id);
    return c.json(
      redactOutboundWireUnknown(
        {
          ...outcome,
          grant: presentPlainChineseWorkspaceGrant(outcome.grant),
        },
        spaceRed,
        deps.redactor,
      ),
    );
  });
}
