import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { IdSchema, NodeDispatchTaskBodySchema, type Space } from "../../../../packages/contracts/src/index.ts";
import type { CompartmentEnvelopeStore } from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import {
  AdoptNodeLeaseBodySchema,
  adoptStagedNodeLeaseResult,
  executeGovernedSpaceNodeDispatch,
  waitForDispatchedNodeLeaseResult,
} from "../services/node-staged-adoption.ts";
import { isPlainObject, SPACE_INPUT_PAYLOAD_KEY } from "../services/node-staged-inputs.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { withSpaceBatchMutex } from "./saga-backend.ts";

export const S2NodeProposalRecordSchema = z
  .object({
    version: z.literal(1),
    fiberId: z.string().min(1).max(128),
    spaceId: z.string().min(1).max(128),
    compartmentId: z.string().min(1).max(128),
    proposalKind: z.enum(["node_dispatch", "node_adopt_proposal"]),
    status: z.enum(["pending", "dispatched", "executed", "rejected", "failed", "outcome_unknown"]),
    summary: z.string().min(1).max(1000),
    createdAtMs: z.number().int().nonnegative(),
    updatedAtMs: z.number().int().nonnegative(),
    dispatchSpec: z
      .object({
        request: NodeDispatchTaskBodySchema,
        waitForResult: z.boolean(),
        waitTimeoutMs: z.number().int().min(200).max(25_000),
        autoAdopt: z.boolean(),
      })
      .strict()
      .optional(),
    adoptSpec: z
      .object({
        leaseId: IdSchema,
        body: AdoptNodeLeaseBodySchema,
        targetRelativePath: z.string().min(1).max(4096),
        writeBackMode: z.enum(["replace_source", "create_derived_artifact"]),
        sourceSha256: z.string().min(1).max(128),
        proposedSha256: z.string().min(1).max(128),
        proposedBytes: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    settledOutcome: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type S2NodeProposalRecord = z.infer<typeof S2NodeProposalRecordSchema>;

function getNodeProposalArtifactId(fiberId: string): string {
  return `s2_node_proposal_${fiberId}`;
}

export function hasNodeProposalFiber(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  fiberId: string,
): boolean {
  const filePath = path.join(envelopeStore.artifactsRoot, compartmentId, "nodes", `${getNodeProposalArtifactId(fiberId)}.enc.json`);
  return fs.existsSync(filePath);
}

export function loadNodeProposalRecord(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  fiberId: string,
): S2NodeProposalRecord | null {
  if (!hasNodeProposalFiber(envelopeStore, compartmentId, fiberId)) return null;
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "nodes", getNodeProposalArtifactId(fiberId));
    const parsed = S2NodeProposalRecordSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveNodeProposalRecord(envelopeStore: CompartmentEnvelopeStore, rec: S2NodeProposalRecord): void {
  const valid = S2NodeProposalRecordSchema.parse(rec);
  envelopeStore.saveCompartmentArtifact(valid.compartmentId, "nodes", getNodeProposalArtifactId(valid.fiberId), valid, valid.updatedAtMs);
}

export function loadNodeProposalPublicSummary(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  fiberId: string,
): Record<string, unknown> | null {
  const rec = loadNodeProposalRecord(envelopeStore, compartmentId, fiberId);
  if (!rec) return null;
  return {
    proposalKind: rec.proposalKind,
    status: rec.status,
    summary: rec.summary,
    ...(rec.dispatchSpec
      ? {
          nodeId: rec.dispatchSpec.request.nodeId,
          taskKind: rec.dispatchSpec.request.taskKind,
          hasSpaceInput: SPACE_INPUT_PAYLOAD_KEY in rec.dispatchSpec.request.payload,
          autoAdopt: rec.dispatchSpec.autoAdopt,
        }
      : {}),
    ...(rec.adoptSpec
      ? {
          leaseId: rec.adoptSpec.leaseId,
          targetRelativePath: rec.adoptSpec.targetRelativePath,
          writeBackMode: rec.adoptSpec.writeBackMode,
          proposedSha256: rec.adoptSpec.proposedSha256,
          proposedBytes: rec.adoptSpec.proposedBytes,
        }
      : {}),
  };
}

export type SettledNodeActionState =
  | "executed"
  | "in_flight"
  | "timed_out"
  | "revoked"
  | "failed"
  | "outcome_unknown";

function isAdoptionBodyOutcomeUnknown(status: number, body: Record<string, unknown>): boolean {
  const nested = isPlainObject(body.adoption) ? body.adoption : null;
  return (
    status === 502 ||
    body.error === "AdoptionOutcomeUnknown" ||
    body.effectState === "OutcomeUnknown" ||
    nested?.status === "outcome_unknown"
  );
}

export async function settleApprovedNodeProposalAction(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  fiberId: string;
}): Promise<{
  ok: boolean;
  actionState: SettledNodeActionState;
  dispatched: boolean;
  proposalKind: "node_dispatch" | "node_adopt_proposal";
  outcome: Record<string, unknown>;
}> {
  const { deps, auth, space, fiberId } = params;
  const rec = loadNodeProposalRecord(deps.envelopeStore, space.compartmentId, fiberId);
  if (!rec) {
    return {
      ok: false,
      actionState: "failed",
      dispatched: false,
      proposalKind: "node_dispatch",
      outcome: { ok: false, dispatched: false, error: "NodeProposalNotFound" },
    };
  }
  if (
    rec.settledOutcome &&
    (rec.status === "executed" || rec.status === "dispatched" || rec.status === "failed" || rec.status === "outcome_unknown")
  ) {
    const savedState =
      typeof rec.settledOutcome.actionState === "string"
        ? (rec.settledOutcome.actionState as SettledNodeActionState)
        : rec.status === "dispatched"
          ? "in_flight"
          : (rec.status as SettledNodeActionState);
    return {
      ok: rec.status === "executed" || rec.status === "dispatched",
      actionState: savedState,
      dispatched: Boolean(rec.settledOutcome.dispatched || rec.settledOutcome.lease || rec.status === "outcome_unknown"),
      proposalKind: rec.proposalKind,
      outcome: rec.settledOutcome,
    };
  }
  const spaceRed = deps.getRedactorForSpace(space.id);
  const scrubUnknown = (v: unknown) => redactOutboundWireUnknown(v, spaceRed, deps.redactor) as Record<string, unknown>;

  if (rec.proposalKind === "node_dispatch" && rec.dispatchSpec) {
    const disp = await executeGovernedSpaceNodeDispatch({
      deps,
      auth,
      space,
      request: rec.dispatchSpec.request,
    });
    if (!disp.ok) {
      const failedOut = scrubUnknown({
        ok: false,
        proposalKind: "node_dispatch",
        dispatched: false,
        actionState: "failed",
        httpStatus: disp.status,
        ...disp.body,
      });
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "failed", settledOutcome: failedOut, updatedAtMs: deps.nowMs() });
      return { ok: false, actionState: "failed", dispatched: false, proposalKind: "node_dispatch", outcome: failedOut };
    }

    if (!rec.dispatchSpec.waitForResult && !rec.dispatchSpec.autoAdopt) {
      const initLeaseStatus = String((disp.body.lease as { status?: string } | undefined)?.status ?? "leased");
      const inFlightOut = scrubUnknown({
        ok: true,
        proposalKind: "node_dispatch",
        dispatched: true,
        completed: false,
        inFlight: true,
        actionState: "in_flight",
        leaseStatus: initLeaseStatus,
        ...disp.body,
      });
      saveNodeProposalRecord(deps.envelopeStore, {
        ...rec,
        status: "dispatched",
        settledOutcome: inFlightOut,
        updatedAtMs: deps.nowMs(),
      });
      return { ok: true, actionState: "in_flight", dispatched: true, proposalKind: "node_dispatch", outcome: inFlightOut };
    }

    const waited = await waitForDispatchedNodeLeaseResult({
      deps,
      space,
      leaseId: disp.leaseId,
      waitMs: rec.dispatchSpec.waitTimeoutMs,
    });
    if (!waited.settled) {
      const timeoutOut = scrubUnknown({
        ok: false,
        proposalKind: "node_dispatch",
        dispatched: true,
        completed: false,
        inFlight: true,
        timedOut: true,
        doNotRedispatch: true,
        actionState: "timed_out",
        error: "NodeWaitTimeout",
        message: `Lease '${disp.leaseId}' did not settle within ${rec.dispatchSpec.waitTimeoutMs}ms (status='${waited.status}'); do NOT re-dispatch`,
        leaseStatus: waited.status,
        ...disp.body,
      });
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "failed", settledOutcome: timeoutOut, updatedAtMs: deps.nowMs() });
      return { ok: false, actionState: "timed_out", dispatched: true, proposalKind: "node_dispatch", outcome: timeoutOut };
    }

    const resObj = isPlainObject(waited.result) ? waited.result : null;
    const computeSucceeded = waited.status === "completed" && (!resObj || resObj.ok !== false);
    if (!computeSucceeded) {
      const isRevoked = waited.status === "fenced_revoked";
      const actionState: SettledNodeActionState = isRevoked ? "revoked" : "failed";
      const computeErr =
        typeof resObj?.error === "string" && resObj.error.trim().length > 0
          ? resObj.error.trim()
          : isRevoked
            ? "NodeLeaseFencedRevoked"
            : `NodeTaskFailed_${waited.status}`;
      const failedComputeOut = scrubUnknown({
        ok: false,
        proposalKind: "node_dispatch",
        dispatched: true,
        completed: false,
        computeSucceeded: false,
        doNotRedispatch: true,
        actionState,
        error: computeErr,
        leaseStatus: waited.status,
        ...disp.body,
        ...(waited.result !== undefined ? { result: waited.result } : {}),
        ...(rec.dispatchSpec.autoAdopt
          ? { adoption: { ok: false, skipped: true, error: "AutoAdoptSkippedComputeFailed", leaseStatus: waited.status } }
          : {}),
      });
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "failed", settledOutcome: failedComputeOut, updatedAtMs: deps.nowMs() });
      return { ok: false, actionState, dispatched: true, proposalKind: "node_dispatch", outcome: failedComputeOut };
    }

    if (!rec.dispatchSpec.autoAdopt) {
      const execOut = scrubUnknown({
        ok: true,
        proposalKind: "node_dispatch",
        dispatched: true,
        completed: true,
        computeSucceeded: true,
        actionState: "executed",
        leaseStatus: "completed",
        ...disp.body,
        ...(waited.result !== undefined ? { result: waited.result } : {}),
      });
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "executed", settledOutcome: execOut, updatedAtMs: deps.nowMs() });
      return { ok: true, actionState: "executed", dispatched: true, proposalKind: "node_dispatch", outcome: execOut };
    }

    const rawSpaceInput = rec.dispatchSpec.request.payload[SPACE_INPUT_PAYLOAD_KEY];
    const reqStorageTimeoutMs =
      isPlainObject(rawSpaceInput) && typeof rawSpaceInput.storageTimeoutMs === "number"
        ? rawSpaceInput.storageTimeoutMs
        : undefined;
    const adopted = await adoptStagedNodeLeaseResult({
      deps,
      auth,
      spaceId: space.id,
      leaseId: disp.leaseId,
      body: reqStorageTimeoutMs !== undefined ? { storageTimeoutMs: reqStorageTimeoutMs } : {},
    });
    if (adopted.ok) {
      const autoOkOut = scrubUnknown({
        ok: true,
        proposalKind: "node_dispatch",
        dispatched: true,
        completed: true,
        computeSucceeded: true,
        actionState: "executed",
        leaseStatus: "completed",
        ...disp.body,
        ...(waited.result !== undefined ? { result: waited.result } : {}),
        adoption: adopted.body,
      });
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "executed", settledOutcome: autoOkOut, updatedAtMs: deps.nowMs() });
      return { ok: true, actionState: "executed", dispatched: true, proposalKind: "node_dispatch", outcome: autoOkOut };
    }

    const unknownAdopt = isAdoptionBodyOutcomeUnknown(adopted.status, adopted.body);
    const adoptErr = unknownAdopt
      ? "AdoptionOutcomeUnknown"
      : String(adopted.body.message ?? adopted.body.error ?? "AutoAdoptFailed");
    const autoFailOut = scrubUnknown({
      ok: false,
      proposalKind: "node_dispatch",
      dispatched: true,
      completed: false,
      computeSucceeded: true,
      doNotRedispatch: true,
      actionState: unknownAdopt ? "outcome_unknown" : "failed",
      httpStatus: adopted.status,
      error: adoptErr,
      ...(unknownAdopt ? { effectState: "OutcomeUnknown" } : {}),
      leaseStatus: "completed",
      ...disp.body,
      ...(waited.result !== undefined ? { result: waited.result } : {}),
      adoption: adopted.body,
    });
    saveNodeProposalRecord(deps.envelopeStore, {
      ...rec,
      status: unknownAdopt ? "outcome_unknown" : "failed",
      settledOutcome: autoFailOut,
      updatedAtMs: deps.nowMs(),
    });
    return {
      ok: false,
      actionState: unknownAdopt ? "outcome_unknown" : "failed",
      dispatched: true,
      proposalKind: "node_dispatch",
      outcome: autoFailOut,
    };
  }

  if (rec.proposalKind === "node_adopt_proposal" && rec.adoptSpec) {
    const adopted = await adoptStagedNodeLeaseResult({
      deps,
      auth,
      spaceId: space.id,
      leaseId: rec.adoptSpec.leaseId,
      body: rec.adoptSpec.body,
    });
    const unknownAdopt = !adopted.ok && isAdoptionBodyOutcomeUnknown(adopted.status, adopted.body);
    const adoptDispatched =
      adopted.ok || unknownAdopt || Boolean(adopted.body.effectId) || Boolean(adopted.body.writeLeaseId);
    const adoptOut = scrubUnknown({
      ok: adopted.ok,
      proposalKind: "node_adopt_proposal",
      dispatched: adoptDispatched,
      actionState: adopted.ok ? "executed" : unknownAdopt ? "outcome_unknown" : "failed",
      httpStatus: adopted.status,
      leaseId: rec.adoptSpec.leaseId,
      ...adopted.body,
      ...(unknownAdopt ? { error: "AdoptionOutcomeUnknown", effectState: "OutcomeUnknown" } : {}),
    });
    saveNodeProposalRecord(deps.envelopeStore, {
      ...rec,
      status: adopted.ok ? "executed" : unknownAdopt ? "outcome_unknown" : "failed",
      settledOutcome: adoptOut,
      updatedAtMs: deps.nowMs(),
    });
    return {
      ok: adopted.ok,
      actionState: adopted.ok ? "executed" : unknownAdopt ? "outcome_unknown" : "failed",
      dispatched: adoptDispatched,
      proposalKind: "node_adopt_proposal",
      outcome: adoptOut,
    };
  }

  return {
    ok: false,
    actionState: "failed",
    dispatched: false,
    proposalKind: rec.proposalKind,
    outcome: { ok: false, dispatched: false, error: "MalformedNodeProposal" },
  };
}

export async function settleNodeProposalInResumePhase1(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  fiberId: string;
  approved: boolean;
  baseOutcome: Record<string, unknown>;
  activeRedactor: OutputRedactor;
}): Promise<{
  isNodeProposal: boolean;
  outcome: Record<string, unknown>;
  haltContinuationReason?: string;
}> {
  const { deps, auth, space, fiberId, approved, baseOutcome, activeRedactor } = params;
  if (!hasNodeProposalFiber(deps.envelopeStore, space.compartmentId, fiberId)) {
    return { isNodeProposal: false, outcome: baseOutcome };
  }
  const rec = loadNodeProposalRecord(deps.envelopeStore, space.compartmentId, fiberId);
  if (!approved) {
    if (rec && rec.status !== "rejected") {
      saveNodeProposalRecord(deps.envelopeStore, { ...rec, status: "rejected", updatedAtMs: deps.nowMs() });
    }
    return {
      isNodeProposal: true,
      outcome: redactOutboundWireUnknown(
        {
          ...baseOutcome,
          status: "rejected",
          approvalStatus: "rejected",
          actionStatus: "not_executed",
          actionDispatched: false,
          actionExecuted: false,
          proposalKind: rec?.proposalKind ?? null,
        },
        activeRedactor,
        deps.redactor,
      ) as Record<string, unknown>,
    };
  }

  const settledNode = await withSpaceBatchMutex(space.id, () =>
    settleApprovedNodeProposalAction({ deps, auth, space, fiberId }),
  );
  const isOutcomeUnknown =
    settledNode.actionState === "outcome_unknown" ||
    settledNode.outcome.error === "AdoptionOutcomeUnknown" ||
    settledNode.outcome.effectState === "OutcomeUnknown";
  const actionDispatched = settledNode.dispatched || isOutcomeUnknown;

  if (settledNode.ok) {
    const isInFlight = settledNode.actionState === "in_flight";
    return {
      isNodeProposal: true,
      outcome: redactOutboundWireUnknown(
        {
          ...baseOutcome,
          status: isInFlight ? "dispatched" : "confirmed",
          approvalStatus: "approved",
          actionStatus: isInFlight ? "in_flight" : "executed",
          actionDispatched: true,
          actionExecuted: !isInFlight,
          replayForbidden: true,
          proposalKind: settledNode.proposalKind,
          nodeOutcome: settledNode.outcome,
        },
        activeRedactor,
        deps.redactor,
      ) as Record<string, unknown>,
    };
  }

  const rawErr = settledNode.outcome.message ?? settledNode.outcome.error;
  const errStr = typeof rawErr === "string" && rawErr.trim().length > 0 ? rawErr.trim() : "NodeProposalActionFailed";
  const safeErr = redactOutboundWireText(errStr, activeRedactor, deps.redactor).slice(0, 1000);
  return {
    isNodeProposal: true,
    ...(isOutcomeUnknown
      ? { haltContinuationReason: "AdoptionOutcomeUnknown: node write-back outcome is unknown; continuation halted without replay" }
      : {}),
    outcome: redactOutboundWireUnknown(
      {
        ...baseOutcome,
        status: "action_failed",
        approvalStatus: "approved",
        actionStatus: isOutcomeUnknown ? "outcome_unknown" : settledNode.actionState,
        actionDispatched,
        actionExecuted: false,
        actionError: safeErr,
        ...(isOutcomeUnknown ? { effectState: "OutcomeUnknown" } : {}),
        ...(actionDispatched || isOutcomeUnknown ? { replayForbidden: true } : {}),
        proposalKind: settledNode.proposalKind,
        nodeOutcome: settledNode.outcome,
      },
      activeRedactor,
      deps.redactor,
    ) as Record<string, unknown>,
  };
}
