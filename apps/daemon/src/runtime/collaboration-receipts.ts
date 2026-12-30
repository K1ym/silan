import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  CollaborationRunStatusSchema,
  mapCollaborationDisplayStatus,
  UNBOUNDED_BOT_TURN_SPEND_USD,
  type CollaborationDisplayStatus,
  type CollaborationRunStatus,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  assertArtifactsDirIntegrity,
  assertSafeArtifactSegment,
} from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireText } from "../../../../packages/ports/src/executor/index.ts";
import { secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import {
  inspectExecutorOutputPayload,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { isCompartmentShreddedAnywhere, type RunBasisSnapshot } from "./basis.ts";
import { SUBTASK_ADMISSION_HARD_CEILINGS } from "./collaboration-admission.ts";
import { isIndependentSubtaskParticipant } from "./collaboration-baseline.ts";
import { getCallerSpaceScanner, scrubSecretPatterns } from "./tools.ts";

export const SUBTASK_QUEUE_ARTIFACT_PREFIX = "subtask_queue_";
export const SUBTASK_RECEIPT_ARTIFACT_PREFIX = "subtask_receipt_";
export const SUBTASK_RECEIPT_TRUST_BOUNDARY = "untrusted_subtask_output_not_user_instruction" as const;

export const TERMINAL_SUBTASK_RECEIPT_STATUSES: ReadonlySet<CollaborationRunStatus> = new Set([
  "converged",
  "stalled_no_new_evidence",
  "budget_exhausted",
  "revoked_by_epoch",
  "cancelled",
  "failed",
]);

const QueuedTargetRefSchema = z
  .object({ kind: z.enum(["note", "file"]), ref: z.string().trim().min(1).max(1024) })
  .strict();

const SaturationReasonSchema = z.enum([
  "provider_rate_limited",
  "queue_full",
  "in_flight_budget_reserved",
  "host_cpu_pressure",
  "host_memory_pressure",
  "kernel_compute_saturated",
  "kernel_attention_saturated",
  "external_executor_saturated",
  "space_fair_share_saturated",
  "space_capacity_saturated",
  "host_capacity_saturated",
]);

export const QueuedSubtaskRecordSchema = z
  .object({
    version: z.literal(1),
    runId: z.string().trim().min(1).max(128),
    spaceId: z.string().trim().min(1).max(128),
    compartmentId: z.string().trim().min(1).max(128),
    actorId: z.string().trim().min(1).max(128),
    botId: z.string().trim().min(1).max(128).nullable(),
    harness: z.string().trim().min(1).max(64),
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128),
    briefText: z.string().min(1).max(4000),
    scopeHint: z.string().max(1000),
    allowWorkspaceRead: z.boolean(),
    targetRefs: z.array(QueuedTargetRefSchema).max(16).optional(),
    allowedReadTools: z.array(z.string().min(1).max(64)).max(16),
    allowedMcpReadTools: z.array(z.string().min(1).max(64)).max(16),
    userWordsOmissionNotice: z.string().max(1000).optional(),
    /** True ONLY when caller attached RAM-only verbatim user words; raw prompt text is NEVER persisted on disk. */
    verbatimUserWordsRequired: z.boolean().default(false),
    allowQueue: z.boolean().default(true),
    parentRunId: z.string().trim().min(1).max(128),
    parentTurnId: z.string().trim().min(1).max(128),
    parentConversationId: z.string().trim().min(1).max(128),
    taskId: z.string().trim().min(1).max(128).optional(),
    parentDelegationDepth: z.number().int().min(0).max(4),
    requestedMaxCostUsd: z.number().finite().min(0.0001).max(UNBOUNDED_BOT_TURN_SPEND_USD),
    effectiveCapMaxCostUsd: z.number().finite().min(0.0001).max(UNBOUNDED_BOT_TURN_SPEND_USD),
    isExternalExecutor: z.boolean(),
    queuedAtMs: z.number().int().min(0),
    notBeforeMs: z.number().int().min(0),
    queueReason: SaturationReasonSchema,
    rateLimitRequeueCount: z.number().int().min(0).max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxRateLimitRequeues),
  })
  .strict();

export type QueuedSubtaskRecord = z.infer<typeof QueuedSubtaskRecordSchema>;

export const AsyncSubtaskCompletionReceiptSchema = z
  .object({
    version: z.literal(1),
    runId: z.string().trim().min(1).max(128),
    spaceId: z.string().trim().min(1).max(128),
    compartmentId: z.string().trim().min(1).max(128),
    actorId: z.string().trim().min(1).max(128),
    parentRunId: z.string().trim().min(1).max(128).nullable(),
    parentTurnId: z.string().trim().min(1).max(128).nullable(),
    parentConversationId: z.string().trim().min(1).max(128).nullable(),
    taskId: z.string().trim().min(1).max(128).nullable(),
    executor: z.string().trim().min(1).max(64),
    provider: z.string().trim().min(1).max(64).nullable(),
    modelId: z.string().trim().min(1).max(128).nullable(),
    botId: z.string().trim().min(1).max(128).nullable(),
    status: CollaborationRunStatusSchema,
    displayStatus: z.enum(["思考中", "处理中", "等待确认", "已完成", "未完成"]),
    terminalReason: z.string().max(300).nullable(),
    rateLimited: z.boolean(),
    retryAfterMs: z.number().int().min(0).nullable(),
    spentUsd: z.number().finite().min(0),
    evidenceAccepted: z.boolean().nullable(),
    evidenceCount: z.number().int().min(0),
    summaryExcerpt: z.string().max(500).nullable(),
    traceRef: z.string().max(256).nullable(),
    trustBoundary: z.literal(SUBTASK_RECEIPT_TRUST_BOUNDARY),
    completedAtMs: z.number().int().min(0),
    consumedAtMs: z.number().int().min(0).nullable(),
    consumedByActorId: z.string().trim().min(1).max(128).nullable(),
  })
  .strict();

export type AsyncSubtaskCompletionReceipt = z.infer<typeof AsyncSubtaskCompletionReceiptSchema>;

export interface ParsedSubtaskOriginBasis extends RunBasisSnapshot {
  subtaskOrigin?: {
    parentRunId?: string;
    parentTurnId?: string;
    parentConversationId?: string;
    taskId?: string;
    ownerActorId?: string;
  };
}

export function buildRedactForSpace(deps: RouteSafeDaemonDeps, space: Space): (s: string) => string {
  const spaceRed = deps.getRedactorForSpace(space.id);
  return (text: string) => scrubSecretPatterns(redactOutboundWireText(text, spaceRed, deps.redactor));
}

export function authForOwnerActor(actorId: string, spaceId: string): DaemonAuthContext {
  const principal = actorId.startsWith("human:") ? actorId.slice("human:".length) : actorId;
  return { ok: true, principal: principal || "local", isHuman: true, spaceId };
}

export function parseOriginBasis(runBasisJson: string): ParsedSubtaskOriginBasis | null {
  try {
    const parsed = JSON.parse(runBasisJson) as ParsedSubtaskOriginBasis;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const queueArtifactId = (runId: string) => `${SUBTASK_QUEUE_ARTIFACT_PREFIX}${runId}`;
const receiptArtifactId = (runId: string) => `${SUBTASK_RECEIPT_ARTIFACT_PREFIX}${runId}`;

function secureDeleteHandoffArtifact(deps: RouteSafeDaemonDeps, compartmentId: string, artifactId: string): boolean {
  try {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    assertSafeArtifactSegment(artifactId, "ArtifactId");
    assertArtifactsDirIntegrity(deps.dataDir, compartmentId);
    const filePath = path.join(deps.envelopeStore.artifactsRoot, compartmentId, "handoffs", `${artifactId}.enc.json`);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
    if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1) {
      if (process.platform !== "win32" && (st.mode & 0o777) !== 0o600) fs.chmodSync(filePath, 0o600);
      secureDeleteFile(filePath);
      return true;
    }
    if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function saveSubtaskQueueArtifact(deps: RouteSafeDaemonDeps, record: QueuedSubtaskRecord): void {
  const valid = QueuedSubtaskRecordSchema.parse(record);
  deps.envelopeStore.saveCompartmentArtifact(
    valid.compartmentId,
    "handoffs",
    queueArtifactId(valid.runId),
    valid,
    deps.nowMs(),
  );
}

export function loadSubtaskQueueArtifact(
  deps: RouteSafeDaemonDeps,
  compartmentId: string,
  runId: string,
): QueuedSubtaskRecord | null {
  try {
    const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "handoffs", queueArtifactId(runId));
    if (!raw) return null;
    const parsed = QueuedSubtaskRecordSchema.safeParse(raw);
    if (!parsed.success || parsed.data.runId !== runId || parsed.data.compartmentId !== compartmentId) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function deleteSubtaskQueueArtifact(deps: RouteSafeDaemonDeps, compartmentId: string, runId: string): boolean {
  return secureDeleteHandoffArtifact(deps, compartmentId, queueArtifactId(runId));
}

/**
 * Persists a reversible, KEK-encrypted durable completion receipt inside the Space compartment
 * (automatically crypto-shredded on Space Forget; zero public schema changes).
 */
export function recordAsyncSubtaskCompletionReceipt(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly runId: string;
  readonly terminalReason?: string | null;
  readonly rateLimited?: boolean;
  readonly retryAfterMs?: number | null;
}): AsyncSubtaskCompletionReceipt | null {
  const { deps, space, runId } = params;
  if (isCompartmentShreddedAnywhere(deps, space.compartmentId)) return null;
  const bundle = deps.store.collaborations.getRun(runId);
  if (!bundle || bundle.run.spaceId !== space.id || bundle.run.compartmentId !== space.compartmentId) return null;
  if (!TERMINAL_SUBTASK_RECEIPT_STATUSES.has(bundle.run.status)) return null;

  const existing = loadAsyncSubtaskCompletionReceipt(deps, space, runId);
  const basis = parseOriginBasis(bundle.runBasisJson);
  const participant = bundle.participants[0];
  const latestRound = bundle.rounds.length > 0 ? bundle.rounds[bundle.rounds.length - 1]! : null;
  const redact = buildRedactForSpace(deps, space);
  const isIndependent = participant
    ? isIndependentSubtaskParticipant({
        recipeTag: bundle.run.recipeTag,
        spaceCompartmentId: bundle.run.compartmentId,
        participant,
        runBasisJson: bundle.runBasisJson,
      })
    : true;

  let summaryExcerpt: string | null = null;
  if (latestRound && bundle.run.status !== "revoked_by_epoch" && bundle.run.status !== "cancelled") {
    const ownerAuth = authForOwnerActor(bundle.run.initiatorActor, space.id);
    const fw = resolveSensitiveWriteFirewall(deps, ownerAuth, space);
    const scanner = getCallerSpaceScanner(deps, ownerAuth, space);
    const redacted = redact(latestRound.summary);
    const guarded = inspectExecutorOutputPayload({ firewall: fw, scanner, texts: [redacted] });
    const safe = guarded.action !== "allow" ? guarded.scrubbedText : redacted;
    summaryExcerpt = safe.length > 500 ? `${safe.slice(0, 497)}...` : safe;
  }

  const cleanReason =
    params.terminalReason !== undefined
      ? params.terminalReason
        ? redact(params.terminalReason).slice(0, 300)
        : null
      : (existing?.terminalReason ?? null);
  const receipt: AsyncSubtaskCompletionReceipt = AsyncSubtaskCompletionReceiptSchema.parse({
    version: 1,
    runId: bundle.run.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    actorId: bundle.run.initiatorActor,
    parentRunId: basis?.subtaskOrigin?.parentRunId ?? existing?.parentRunId ?? null,
    parentTurnId: basis?.subtaskOrigin?.parentTurnId ?? existing?.parentTurnId ?? null,
    parentConversationId: basis?.subtaskOrigin?.parentConversationId ?? existing?.parentConversationId ?? null,
    taskId: basis?.subtaskOrigin?.taskId ?? existing?.taskId ?? null,
    executor: participant?.harness ?? "s2",
    provider: participant?.provider ?? null,
    modelId: participant?.modelId ?? null,
    botId: isIndependent ? null : (participant?.botId ?? null),
    status: bundle.run.status,
    displayStatus: mapCollaborationDisplayStatus(bundle.run.status) as CollaborationDisplayStatus,
    terminalReason: cleanReason,
    rateLimited: params.rateLimited ?? existing?.rateLimited ?? false,
    retryAfterMs: params.retryAfterMs !== undefined ? params.retryAfterMs : (existing?.retryAfterMs ?? null),
    spentUsd: bundle.run.spentUsd,
    evidenceAccepted: latestRound ? latestRound.evidenceAccepted : null,
    evidenceCount: bundle.seenDigests.size,
    summaryExcerpt,
    traceRef: latestRound ? `collaboration:${bundle.run.id}:round:${latestRound.roundIndex}` : null,
    trustBoundary: SUBTASK_RECEIPT_TRUST_BOUNDARY,
    completedAtMs: bundle.run.completedAtMs ?? existing?.completedAtMs ?? deps.nowMs(),
    consumedAtMs: existing?.consumedAtMs ?? null,
    consumedByActorId: existing?.consumedByActorId ?? null,
  });

  try {
    deps.envelopeStore.saveCompartmentArtifact(
      space.compartmentId,
      "handoffs",
      receiptArtifactId(runId),
      receipt,
      deps.nowMs(),
    );
    return receipt;
  } catch {
    return null;
  }
}

export function loadAsyncSubtaskCompletionReceipt(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
): AsyncSubtaskCompletionReceipt | null {
  if (isCompartmentShreddedAnywhere(deps, space.compartmentId)) return null;
  try {
    const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
      space.compartmentId,
      "handoffs",
      receiptArtifactId(runId),
    );
    if (!raw) return null;
    const parsed = AsyncSubtaskCompletionReceiptSchema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.runId !== runId ||
      parsed.data.spaceId !== space.id ||
      parsed.data.compartmentId !== space.compartmentId
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

/** Marks a durable completion receipt as consumed by its owner (idempotent; preserves first `consumedAtMs`). */
export function consumeAsyncSubtaskCompletionReceipt(
  deps: RouteSafeDaemonDeps,
  space: Space,
  actorId: string,
  runId: string,
): AsyncSubtaskCompletionReceipt | null {
  const existing = loadAsyncSubtaskCompletionReceipt(deps, space, runId);
  if (!existing || existing.actorId !== actorId) return null;
  if (existing.consumedAtMs !== null) return existing;
  const updated: AsyncSubtaskCompletionReceipt = {
    ...existing,
    consumedAtMs: deps.nowMs(),
    consumedByActorId: actorId,
  };
  try {
    deps.envelopeStore.saveCompartmentArtifact(
      space.compartmentId,
      "handoffs",
      receiptArtifactId(runId),
      updated,
      deps.nowMs(),
    );
    return updated;
  } catch {
    return existing;
  }
}

/** Lists durable completion receipts strictly scoped to one Space & owner actor (zero cross-space exposure). */
export function listAsyncSubtaskCompletionReceipts(
  deps: RouteSafeDaemonDeps,
  space: Space,
  actorId: string,
  opts?: { readonly unconsumedOnly?: boolean; readonly limit?: number },
): AsyncSubtaskCompletionReceipt[] {
  if (isCompartmentShreddedAnywhere(deps, space.compartmentId)) return [];
  const limit = Math.max(1, Math.min(50, Math.floor(opts?.limit ?? 20)));
  const ids = deps.envelopeStore.listCompartmentArtifactIds(
    space.compartmentId,
    "handoffs",
    SUBTASK_RECEIPT_ARTIFACT_PREFIX,
  );
  const receipts: AsyncSubtaskCompletionReceipt[] = [];
  for (const artId of ids) {
    const runId = artId.slice(SUBTASK_RECEIPT_ARTIFACT_PREFIX.length);
    const rec = loadAsyncSubtaskCompletionReceipt(deps, space, runId);
    if (!rec || rec.actorId !== actorId) continue;
    if (opts?.unconsumedOnly && rec.consumedAtMs !== null) continue;
    receipts.push(rec);
  }
  receipts.sort((a, b) => b.completedAtMs - a.completedAtMs || a.runId.localeCompare(b.runId));
  return receipts.slice(0, limit);
}
