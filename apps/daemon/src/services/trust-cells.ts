import crypto from "node:crypto";
import path from "node:path";
import { evaluateTrustCell, translateTrustReasonToPlainChinese } from "../../../../packages/cognition/src/index.ts";
import type { CapabilityCell, Space, TrustCellEnvelope, WorkspaceGrant } from "../../../../packages/contracts/src/index.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import type {
  CognitionRuntimeDeps,
  DaemonAuthContext,
  PendingTrustEffectMeta,
  RouteMemoryWikiDeps,
  RouteSafeDaemonStore,
  RouteStorageCoreDeps,
} from "../types.ts";

type TrustCellCoreDeps = Pick<RouteStorageCoreDeps, "store"> & Pick<CognitionRuntimeDeps, "trustCellStore">;
type TrustCellKernelDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> & Pick<CognitionRuntimeDeps, "trustCellStore">;
type TrustCellCancelDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<CognitionRuntimeDeps, "trustCellStore" | "pendingTrustEffectMeta">;
type TrustCellActorDeps = Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">;
type TrustCellGateDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<CognitionRuntimeDeps, "trustCellStore">;

export function computeSpaceMandateFingerprint(store: RouteSafeDaemonStore, spaceId: string): string {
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
  deps: TrustCellCoreDeps,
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
  deps: TrustCellKernelDeps,
  spaceId: string,
  targetPath: string,
): CapabilityCell[] {
  const epoch = deps.kernel.getAuthorityEpoch();
  const revoked = deps.trustCellStore.recordOverturn({
    spaceId,
    targetPath,
    eventKind: "human_undo",
    authorityEpoch: epoch,
    reason: "你撤回了自动执行的改动，已暂停自动放行",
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
  deps: TrustCellCancelDeps,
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
      reason: "你取消了待确认的改动，已暂停自动放行",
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
  const eff = deps.kernel.getEffect(effectId);
  if (eff?.sink_id === "local_fs" && typeof eff.target_path === "string") {
    for (const sp of deps.store.listSpaces({ includeArchived: false })) {
      const revoked = deps.trustCellStore.recordOverturn({
        spaceId: sp.id,
        targetPath: eff.target_path,
        eventKind: "human_reject",
        authorityEpoch: epoch,
        reason: "你取消了待确认的文件改动，已暂停自动放行",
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
  deps: TrustCellActorDeps;
  auth: DaemonAuthContext;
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

export function isTrustCellShredded(
  deps: TrustCellActorDeps,
  cell: Pick<CapabilityCell, "spaceId" | "botCompartmentId">,
): boolean {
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
  deps: TrustCellGateDeps;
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

export function presentPlainChineseTrustCell(cell: CapabilityCell): CapabilityCell {
  const cleanRevokedReason = translateTrustReasonToPlainChinese(cell.revokedReason);
  let plainReason: string;
  if (cell.state === "amortized") {
    plainReason = `已自动放行（单次最多 ${cell.envelope.maxFilesPerAction} 个文件、${cell.envelope.maxBytesChanged} B，超出将转为单次确认）`;
  } else if (cell.state === "frozen_by_user") {
    plainReason = cleanRevokedReason ?? "已由你手动冻结，相关改动将逐次征求确认";
  } else if (cell.state === "revoked") {
    plainReason = cleanRevokedReason ?? "常规自动放行已暂停，后续改动将逐次征求确认";
  } else {
    plainReason = `学习观察中（已累计确认 ${cell.consecutiveConfirmations}/${cell.requiredConfirmations} 次，超出单次 ${cell.envelope.maxFilesPerAction} 文件限额的批量改动仅做单次确认）`;
  }
  return {
    ...cell,
    revokedReason: cleanRevokedReason,
    plainReason,
  };
}

export function presentPlainChineseWorkspaceGrant(grant: WorkspaceGrant): WorkspaceGrant {
  if (grant.status === "revoked") {
    const cleanRevoked = translateTrustReasonToPlainChinese(grant.revokedReason) ?? "持续托付已撤销";
    return {
      ...grant,
      revokedReason: cleanRevoked,
      plainReason: cleanRevoked,
    };
  }
  if (grant.status === "expired") {
    return {
      ...grant,
      plainReason: "授权有效期限已到，后续改动将恢复单次确认",
    };
  }
  return {
    ...grant,
    plainReason:
      grant.term.kind === "until_revoked"
        ? "持续托付生效中，目录内常规文件改动将自动执行（随时可撤销）"
        : "限时持续托付生效中，有效期内目录常规文件改动将自动执行",
  };
}
