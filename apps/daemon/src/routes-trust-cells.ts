import crypto from "node:crypto";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { evaluateTrustCell } from "../../../packages/cognition/src/index.ts";
import {
  UpdateTrustCellEnvelopeInputSchema,
  type CapabilityCell,
  type Space,
  type TrustCellEnvelope,
} from "../../../packages/contracts/src/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";
import type { DaemonStore } from "./store.ts";
import type { DaemonRouterDeps, DaemonVariables, PendingTrustEffectMeta } from "./types.ts";

const FreezeBodySchema = z.object({ unfreeze: z.boolean().default(false) }).strict();
const RevokeBodySchema = z.object({ reason: z.string().trim().min(1).max(500).default("Revoked by user") }).strict();

export function computeSpaceMandateFingerprint(store: DaemonStore, spaceId: string): string {
  const mandates = store
    .listMandates(spaceId)
    .map((m) => `${m.id}:${m.status}:${m.authorityEpoch}:${m.statement}`)
    .sort();
  const deliberations = store
    .listDeliberations(spaceId)
    .map((d) => `${d.id}:${d.status}:${d.authorityEpoch}:${d.chosenOption}`)
    .sort();
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ mandates, deliberations }))
    .digest("hex");
}

export function revokeTrustCellsOnFlip(
  deps: Pick<DaemonRouterDeps, "store" | "trustCellStore">,
  spaceId: string,
  authorityEpoch: number,
  reason: string,
): CapabilityCell[] {
  const revoked = deps.trustCellStore.revokeSpaceCellsOnFlip(spaceId, authorityEpoch, "mandate_flip_revoked", reason);
  for (const cell of revoked) {
    deps.store.emitEvent({
      type: "trust_cell.revoked",
      spaceId,
      entityId: cell.id,
      authorityEpoch,
      payload: { cellId: cell.id, reason, eventKind: "mandate_flip_revoked" },
    });
  }
  return revoked;
}

export function recordFileUndoTrustOverturn(
  deps: Pick<DaemonRouterDeps, "kernel" | "store" | "trustCellStore">,
  spaceId: string,
  targetPath: string,
): CapabilityCell[] {
  const epoch = deps.kernel.getAuthorityEpoch();
  const revoked = deps.trustCellStore.recordOverturn({
    spaceId,
    targetPath,
    eventKind: "human_undo",
    authorityEpoch: epoch,
    reason: "Human undid amortized file action",
  });
  for (const cell of revoked) {
    deps.store.emitEvent({
      type: "trust_cell.revoked",
      spaceId,
      entityId: cell.id,
      authorityEpoch: epoch,
      payload: { cellId: cell.id, reason: cell.revokedReason, eventKind: "human_undo", requiredConfirmations: cell.requiredConfirmations },
    });
  }
  return revoked;
}

export function recordEffectCancelTrustOverturn(
  deps: Pick<DaemonRouterDeps, "kernel" | "store" | "trustCellStore" | "pendingTrustEffectMeta">,
  effectId: string,
): CapabilityCell[] {
  const meta = deps.pendingTrustEffectMeta.get(effectId);
  deps.pendingTrustEffectMeta.delete(effectId);
  const epoch = deps.kernel.getAuthorityEpoch();
  if (meta) {
    const cell = deps.trustCellStore.findCell({
      spaceId: meta.spaceId,
      actorScope: meta.actorScope,
      actionClass: meta.actionClass,
      targetScope: meta.targetScope,
    });
    const revoked = deps.trustCellStore.recordOverturn({
      spaceId: meta.spaceId,
      cellId: cell?.id,
      targetPath: meta.targetScope,
      eventKind: "human_reject",
      authorityEpoch: epoch,
      reason: "Human cancelled staged effect",
    });
    for (const c of revoked) {
      deps.store.emitEvent({
        type: "trust_cell.revoked",
        spaceId: meta.spaceId,
        entityId: c.id,
        authorityEpoch: epoch,
        payload: { cellId: c.id, reason: c.revokedReason, eventKind: "human_reject", requiredConfirmations: c.requiredConfirmations },
      });
    }
    return revoked;
  }
  // Fallback: match local_fs target_path against active space mounts
  const eff = deps.kernel.getEffect(effectId);
  if (eff?.sink_id === "local_fs" && typeof eff.target_path === "string") {
    for (const sp of deps.store.listSpaces({ includeArchived: false })) {
      const revoked = deps.trustCellStore.recordOverturn({
        spaceId: sp.id,
        targetPath: eff.target_path,
        eventKind: "human_reject",
        authorityEpoch: epoch,
        reason: "Human cancelled staged file effect",
      });
      for (const c of revoked) {
        deps.store.emitEvent({
          type: "trust_cell.revoked",
          spaceId: sp.id,
          entityId: c.id,
          authorityEpoch: epoch,
          payload: { cellId: c.id, reason: c.revokedReason, eventKind: "human_reject", requiredConfirmations: c.requiredConfirmations },
        });
      }
      if (revoked.length > 0) return revoked;
    }
  }
  return [];
}

export type ResolveTrustActorResult =
  | { ok: true; actorScope: string; botId: string | null; botCompartmentId: string | null }
  | { ok: false; status: 403 | 404 | 410; error: string };

/**
 * Server-verified actor resolution for file write trust gating (`D1-B2`, `D1-NB1`):
 * rejects non-human spoofing of `actorScope`/`trustEnvelope`/`requiredConfirmations`/`botId`
 * and validates Bot existence, active Space mount, and non-shredded status.
 */
export function resolveFileWriteTrustActor(params: {
  deps: DaemonRouterDeps;
  auth: DaemonVariables["auth"];
  spaceId: string;
  actorScope?: string;
  botId?: string;
  trustEnvelope?: Partial<TrustCellEnvelope>;
  requiredConfirmations?: number;
}): ResolveTrustActorResult {
  const { deps, auth, spaceId } = params;
  if (!auth.isHuman) {
    if (
      params.actorScope !== undefined ||
      params.trustEnvelope !== undefined ||
      params.requiredConfirmations !== undefined
    ) {
      return {
        ok: false,
        status: 403,
        error: "SovereignGateDenied: non-human callers cannot specify actorScope, trustEnvelope, or requiredConfirmations",
      };
    }
    const verifiedPrincipal = auth.principal?.trim() || "unknown";
    if (params.botId !== undefined && verifiedPrincipal !== `bot:${params.botId}` && verifiedPrincipal !== params.botId) {
      return {
        ok: false,
        status: 403,
        error: "SovereignGateDenied: non-human principal cannot impersonate another botId",
      };
    }
    const resolvedBotId = params.botId ?? (verifiedPrincipal.startsWith("bot:") ? verifiedPrincipal.slice(4) : null);
    if (resolvedBotId) {
      const bot = deps.store.bots.getBot(resolvedBotId);
      if (!bot) return { ok: false, status: 404, error: `BotNotFound: '${resolvedBotId}'` };
      if (isBotCompartmentShredded(deps, bot)) return { ok: false, status: 410, error: "CompartmentShredded" };
      const mount = deps.store.bots.listSpaceBots(spaceId).find((sb) => sb.botId === bot.id);
      if (!mount || bot.lifecycleState === "archived" || mount.status === "muted") {
        return { ok: false, status: 403, error: `BotNotMountedInSpace: bot '${bot.id}' is not active in space '${spaceId}'` };
      }
      return { ok: true, actorScope: `bot:${bot.id}`, botId: bot.id, botCompartmentId: bot.compartmentId };
    }
    return { ok: true, actorScope: `agent:${verifiedPrincipal}`, botId: null, botCompartmentId: null };
  }

  if (params.botId) {
    const bot = deps.store.bots.getBot(params.botId);
    if (!bot) return { ok: false, status: 404, error: `BotNotFound: '${params.botId}'` };
    if (isBotCompartmentShredded(deps, bot)) return { ok: false, status: 410, error: "CompartmentShredded" };
    const mount = deps.store.bots.listSpaceBots(spaceId).find((sb) => sb.botId === bot.id);
    if (!mount || bot.lifecycleState === "archived" || mount.status === "muted") {
      return { ok: false, status: 403, error: `BotNotMountedInSpace: bot '${bot.id}' is not active in space '${spaceId}'` };
    }
    return {
      ok: true,
      actorScope: params.actorScope ?? `bot:${bot.id}`,
      botId: bot.id,
      botCompartmentId: bot.compartmentId,
    };
  }

  const scopeStr = params.actorScope ?? "human:local";
  if (scopeStr.startsWith("bot:")) {
    const inferredBot = deps.store.bots.getBot(scopeStr.slice(4));
    if (inferredBot) {
      if (isBotCompartmentShredded(deps, inferredBot)) return { ok: false, status: 410, error: "CompartmentShredded" };
      return { ok: true, actorScope: scopeStr, botId: inferredBot.id, botCompartmentId: inferredBot.compartmentId };
    }
  }
  return { ok: true, actorScope: scopeStr, botId: null, botCompartmentId: null };
}

function isTrustCellShredded(deps: DaemonRouterDeps, cell: Pick<CapabilityCell, "spaceId" | "botCompartmentId">): boolean {
  const space = deps.store.getSpace(cell.spaceId);
  if (!space || isSpaceCompartmentShredded(deps, space)) return true;
  if (cell.botCompartmentId && isCompartmentShreddedAnywhere(deps, cell.botCompartmentId)) return true;
  return false;
}

export interface FileWriteTrustGateResult {
  readonly decision: "AUTO_EXECUTE" | "ASK";
  readonly eligible: boolean;
  readonly reason: string;
  readonly detail?: string;
  readonly targetScope: string;
  readonly actionClass: string;
  readonly actorScope: string;
  readonly cell: CapabilityCell | null;
  readonly pendingMeta: PendingTrustEffectMeta;
}

export function evaluateFileWriteTrustGate(params: {
  deps: DaemonRouterDeps;
  space: Space;
  actorScope: string;
  botId?: string | null;
  botCompartmentId?: string | null;
  declaredClass: "reversible" | "irreversible" | "compensatable";
  canonicalTargetPath: string;
  bytesChanged: number;
  envelope?: Partial<TrustCellEnvelope>;
  requiredConfirmations?: number;
}): FileWriteTrustGateResult {
  const { deps, space, actorScope, declaredClass } = params;
  const actionClass = "plain_folder.reversible_write";
  const targetScope = path.dirname(params.canonicalTargetPath);
  const epoch = deps.kernel.getAuthorityEpoch();
  const fingerprint = computeSpaceMandateFingerprint(deps.store, space.id);
  const metrics = { bytesChanged: params.bytesChanged, filesCount: 1, costUsd: 0, opsInWindow: 1 };
  const pendingMeta: PendingTrustEffectMeta = {
    spaceId: space.id,
    compartmentId: space.compartmentId,
    actorScope,
    botId: params.botId ?? null,
    botCompartmentId: params.botCompartmentId ?? null,
    actionClass,
    targetScope,
    bytesChanged: params.bytesChanged,
    filesCount: 1,
    envelope: params.envelope,
    requiredConfirmations: params.requiredConfirmations,
  };

  if (declaredClass !== "reversible") {
    return {
      decision: "ASK",
      eligible: false,
      reason: "ineligible_effect_class",
      targetScope,
      actionClass,
      actorScope,
      cell: null,
      pendingMeta,
    };
  }

  const existing = deps.trustCellStore.findCell({ spaceId: space.id, actorScope, actionClass, targetScope }) ?? null;
  if (
    (params.botCompartmentId && isCompartmentShreddedAnywhere(deps, params.botCompartmentId)) ||
    (existing?.botCompartmentId && isCompartmentShreddedAnywhere(deps, existing.botCompartmentId))
  ) {
    throw new Error("CompartmentShredded: trust cell bot compartment was crypto-shredded");
  }
  const ev = evaluateTrustCell({
    effectClass: declaredClass,
    cell: existing,
    currentAuthorityEpoch: epoch,
    currentMandateFingerprint: fingerprint,
    metrics,
    nowMs: deps.nowMs(),
  });

  let updatedCell = existing;
  if (ev.transition && existing) {
    updatedCell =
      deps.trustCellStore.applyTransition(existing.id, ev.transition, { ...metrics, opsInWindow: ev.rollingOpsInWindow ?? 1 }, epoch) ??
      existing;
    if (ev.transition.nextState === "revoked") {
      deps.store.emitEvent({
        type: "trust_cell.revoked",
        spaceId: space.id,
        entityId: updatedCell.id,
        authorityEpoch: epoch,
        payload: {
          cellId: updatedCell.id,
          reason: ev.detail ?? ev.reason,
          eventKind: ev.transition.eventKind,
          requiredConfirmations: updatedCell.requiredConfirmations,
        },
      });
    }
  }

  return {
    decision: ev.decision,
    eligible: ev.eligible,
    reason: ev.reason,
    detail: ev.detail,
    targetScope,
    actionClass,
    actorScope,
    cell: updatedCell,
    pendingMeta,
  };
}

export function registerTrustCellRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: DaemonRouterDeps): void {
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
