import {
  BatchCoEditManifestSchema,
  PyramidSummarySchema,
  S2TouchedNoteRefSchema,
  TwoLineReceiptSchema,
  type BatchCoEditManifest,
  type DetachedPublicRunStatus,
  type DetachedRunEffectState,
  type ObservedBatchEffect,
  type ObservedNoteEffect,
  type PyramidSummary,
  type PyramidSummaryArtifactRef,
  type PyramidSummaryPendingDecision,
  type S2ExecutionTrace,
  type S2SuspendedFiberState,
  type S2TouchedNoteRef,
  type Space,
  type TwoLineReceipt,
  type TwoLineReceiptPendingSuspension,
} from "../../../../packages/contracts/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { McpPortError } from "../../../../packages/ports/src/mcp/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import type { DetachedAttemptStatus, DetachedAttemptStopReason } from "../stores/attempts.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

export interface BuildTwoLineReceiptInput {
  readonly runStatus?: DetachedPublicRunStatus;
  readonly resumeStatus?:
    | "committed"
    | "suspended"
    | "rolled_back"
    | "compensation_incomplete"
    | "rejected"
    | "confirmed"
    | "dispatched"
    | "action_failed"
    | "wake_rejected";
  readonly actionStatus?:
    | "executed"
    | "in_flight"
    | "timed_out"
    | "revoked"
    | "failed"
    | "not_executed"
    | "outcome_unknown";
  readonly actionDispatched?: boolean;
  readonly actionExecuted?: boolean;
  readonly actionError?: string | null;
  readonly stopReason?: string | null;
  readonly effectState?: DetachedRunEffectState;
  readonly replayForbidden?: boolean;
  readonly unknownEffectIds?: readonly string[];
  readonly batches?: readonly Pick<ObservedBatchEffect, "batchId" | "status" | "summary" | "filesCount" | "notesCount">[];
  readonly touchedNotes?: readonly S2TouchedNoteRef[];
  readonly notes?: readonly Pick<ObservedNoteEffect, "noteId" | "title" | "revision">[];
  readonly continuationRequested?: boolean;
  readonly continuationCompleted?: boolean;
  readonly continuationError?: string | null;
  readonly pendingSuspension?: TwoLineReceiptPendingSuspension | null;
}

const clampText = (text: string, maxLen: number): string => {
  const trimmed = text.trim();
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
};

function summarizeCommittedArtifacts(input: BuildTwoLineReceiptInput): string {
  const filesCount = (input.batches ?? [])
    .filter((b) => b.status === "committed")
    .reduce((sum, b) => sum + b.filesCount, 0);
  const noteTitles = new Map<string, string>();
  for (const n of input.touchedNotes ?? []) noteTitles.set(n.noteId, n.title ? `「${n.title}」` : n.noteId);
  for (const n of input.notes ?? []) if (!noteTitles.has(n.noteId)) noteTitles.set(n.noteId, n.title ? `「${n.title}」` : n.noteId);
  const parts: string[] = [];
  if (filesCount > 0) parts.push(`${filesCount} 份文件`);
  if (noteTitles.size > 0) {
    const names = [...noteTitles.values()].slice(0, 3).join("、");
    parts.push(noteTitles.size > 3 ? `${names}等 ${noteTitles.size} 份笔记` : `${names}（${noteTitles.size} 份笔记）`);
  }
  return parts.join("与");
}

/** Builds an honest two-line receipt: `pendingSuspension` takes priority; rejections/failures/restarts/unknown never collapse to completed. */
export function buildTwoLineReceipt(input: BuildTwoLineReceiptInput): TwoLineReceipt {
  const unknownCount = input.unknownEffectIds?.length ?? 0;
  const isUnknown = unknownCount > 0 || input.effectState === "outcome_unknown";
  const isCompensationIncomplete =
    input.resumeStatus === "compensation_incomplete" || input.effectState === "compensation_incomplete";
  const committed = summarizeCommittedArtifacts(input);
  const pendingSuspension = input.pendingSuspension ?? null;

  let actionLine: string;
  let remainingLine: string;
  if (pendingSuspension) {
    if (input.resumeStatus === "action_failed") {
      const errHint = input.actionError ? `（${input.actionError}）` : "";
      const wasDispatched = input.actionDispatched === true || input.actionExecuted === true;
      actionLine = wasDispatched
        ? `已批准前次请求并派发至节点，但该节点操作未完成生效${errHint}；后续已暂存新提案。`
        : `已批准前次请求，但该节点操作未实际执行${errHint}；后续已暂存新提案。`;
    } else if (input.resumeStatus === "dispatched") {
      actionLine = "已批准并派发至计算节点（任务仍在途）；后续已暂存新提案。";
    } else {
      actionLine = committed
        ? `已保存：更新 ${committed}；后续变更已暂存，尚未写入。`
        : `已暂存待确认操作：${pendingSuspension.summary}，尚未落盘执行。`;
    }
    remainingLine = `等待确认：请决定是否继续「${pendingSuspension.summary}」。`;
  } else if (isUnknown) {
    const refHint = unknownCount > 0 ? `（${unknownCount} 项结果尚未确认）` : "";
    actionLine = committed
      ? `已中断：此前已更新 ${committed}，但后续操作结果未知${refHint}，已停用自动重试。`
      : `操作中途断开：存在结果未知的外部变更${refHint}，已停用自动重试。`;
    remainingLine = "未完成：请先核对原件与目标实际状态，再决定是否重新发起。";
  } else if (isCompensationIncomplete) {
    actionLine = committed
      ? `部分回滚未完成：此前已保留 ${committed}，但本次批量修改未能全部恢复原状，已停用自动重试。`
      : "部分回滚未完成：本次批量修改未能全部恢复原状，已停用自动重试。";
    remainingLine = "未完成：请核对受影响原件状态后再决定下一步处理。";
  } else if (input.runStatus === "failed_dirty") {
    actionLine = committed
      ? `已中断：此前已更新 ${committed}，但后续操作结果未知，已停用自动重试。`
      : "操作中途断开：存在结果未知的外部变更，已停用自动重试。";
    remainingLine = "未完成：请先核对原件与目标实际状态，再决定是否重新发起。";
  } else if (input.resumeStatus === "rolled_back" || input.effectState === "rolled_back") {
    actionLine = committed
      ? `已保留此前已更新的 ${committed}；本次批量修改已回滚，未保留该批次更改。`
      : "本次批量修改已回滚，未保留该批次更改。";
    remainingLine = "剩余步骤已停止，未自动续跑。";
  } else if (input.resumeStatus === "action_failed") {
    const errHint = input.actionError ? `（${input.actionError}）` : "";
    const wasDispatched = input.actionDispatched === true || input.actionExecuted === true;
    const dispatchedVerb =
      input.actionStatus === "timed_out"
        ? `已批准并派发至计算节点，但等待节点结果超时${errHint}，已禁止重复派发`
        : input.actionStatus === "revoked"
          ? `已批准并派发至计算节点，但节点租约在执行中被撤销中止${errHint}`
          : `已批准并派发至计算节点，但节点操作未成功生效${errHint}`;
    if (input.continuationRequested === false) {
      actionLine = wasDispatched
        ? `${dispatchedVerb}。`
        : `已批准，但目标操作在执行前校验未通过，未实际执行${errHint}。`;
      remainingLine =
        input.actionStatus === "timed_out"
          ? "未完成：节点租约仍在途或结果未确认，请先查询节点租约状态，勿重复派发。"
          : "未完成：原件保持当前状态，请核对原件或参数后重新发起。";
    } else if (input.continuationCompleted === false || input.continuationError) {
      actionLine = wasDispatched ? `${dispatchedVerb}。` : `已批准，但目标操作未实际执行${errHint}。`;
      remainingLine = input.continuationError
        ? `未完成：目标操作未生效，且后续续跑未完成（${input.continuationError}）。`
        : "未完成：目标操作未生效，且后续续跑未完成。";
    } else {
      actionLine = wasDispatched
        ? `${dispatchedVerb}；已完成后续说明回复。`
        : `已批准，但目标操作因校验未通过未实际执行${errHint}；已完成后续说明回复。`;
      remainingLine =
        input.actionStatus === "timed_out"
          ? "未完成：节点任务仍在途，请先核对租约结果，切勿重复派发。"
          : "未完成：本次待确认操作未生效，如需继续请核对原件或修正参数后重新发起。";
    }
  } else if (input.resumeStatus === "dispatched") {
    if (input.continuationCompleted === false || Boolean(input.continuationError) || input.runStatus === "failed_clean") {
      actionLine = "已批准并派发至计算节点（任务仍在途），但后续续跑步骤未启动或失败。";
      remainingLine = input.continuationError
        ? `未完成：节点任务仍在途，且后续续跑未完成（${input.continuationError}），勿重复派发。`
        : "未完成：节点任务仍在途，且后续续跑未完成，请先核对节点租约状态，勿重复派发。";
    } else {
      actionLine = "已批准并派发至计算节点，节点任务仍在途执行，尚未返回最终结果。";
      remainingLine = "未完成：等待计算节点返回结果，请通过节点租约核对进展，勿重复派发。";
    }
  } else if (input.resumeStatus === "rejected") {
    actionLine = committed ? `已保留此前已更新的 ${committed}；按你的决定，未执行本次待确认修改。` : "按你的决定，未执行本次待确认修改。";
    remainingLine = input.continuationCompleted === true ? "已按拒绝结果收尾，本次未执行该项变更。" : "未执行剩余步骤，内容保留在原状。";
  } else if (input.runStatus === "interrupted") {
    const isRestart = input.stopReason === "daemon_restart";
    actionLine = committed
      ? `已中断${isRestart ? "（应用重启）" : ""}：此前已保存 ${committed}。`
      : `已中断${isRestart ? "（应用重启）" : ""}：任务停在中断处，未确认完成。`;
    remainingLine = isRestart
      ? "未完成：应用重启后已停在中断处，不会自动续跑。"
      : "未完成：剩余步骤已暂停，请确认当前状态后再决定是否继续。";
  } else if (input.runStatus === "stopped") {
    actionLine = committed
      ? `已按你的要求停止继续处理，此前已保存的 ${committed} 仍保留。`
      : "已按你的要求停止当前任务，未继续后续步骤。";
    remainingLine = "未完成：剩余步骤已中止，不会自动重试。";
  } else if (input.runStatus === "revoked") {
    actionLine = committed
      ? `权限已收回并中止继续处理，此前已保存的 ${committed} 保持不变。`
      : "权限已收回，当前任务已立即中止。";
    remainingLine = "未完成：后续步骤已停止，如需继续请重新确认权限。";
  } else if (input.runStatus === "failed_clean") {
    const phase1DidExecute =
      Boolean(committed) ||
      input.actionExecuted === true ||
      input.actionDispatched === true ||
      input.resumeStatus === "committed" ||
      input.replayForbidden === true;
    actionLine = committed
      ? `处理未完成：此前已保存 ${committed}，但后续步骤失败。`
      : phase1DidExecute
        ? "已批准并执行本次确认操作，但后续续跑步骤未启动或失败。"
        : "处理未完成：本次任务在写入前失败，原件未受损。";
    remainingLine = input.continuationError ? `未完成：${input.continuationError}` : "未完成：剩余步骤未执行，请查看详情后再决定下一步。";
  } else if (input.continuationCompleted === false || input.continuationError) {
    actionLine = committed ? `已保存：更新 ${committed}。` : "本次确认动作已落盘。";
    remainingLine = input.continuationError
      ? `但后续续跑未完成（${input.continuationError}），未自动重试。`
      : "剩余续跑步骤未完成，请核对后决定是否继续。";
  } else if (input.resumeStatus === "committed" && input.continuationRequested === false) {
    actionLine = committed ? `已落盘：更新 ${committed}。` : "已落盘：本次确认的修改已保存。";
    remainingLine = "未继续执行后续对话步骤（仅提交本次确认内容）。";
  } else if (input.runStatus === "running") {
    actionLine = committed ? `处理中：已保存 ${committed}，其余步骤仍在进行。` : "处理中：后台任务正在执行，切页不会中断。";
    remainingLine = "剩余步骤尚未完成，完成后会保留在原件与回执中。";
  } else {
    actionLine = committed ? `已落盘：更新 ${committed}。` : "已完成当前整理，未产生额外写入。";
    remainingLine = "剩余任务：无未完成步骤，可直接打开原件核对。";
  }

  return TwoLineReceiptSchema.parse({
    actionLine: clampText(actionLine, 1_000),
    remainingLine: clampText(remainingLine, 1_000),
    pendingSuspension,
  });
}

export interface BuildPyramidSummaryInput {
  readonly headline?: string | null;
  readonly replyText?: string | null;
  readonly runStatus?: DetachedPublicRunStatus;
  readonly twoLineReceipt?: TwoLineReceipt;
  readonly touchedNotes?: readonly S2TouchedNoteRef[];
  readonly notes?: readonly Pick<ObservedNoteEffect, "noteId" | "title" | "revision">[];
  readonly batches?: readonly Pick<ObservedBatchEffect, "batchId" | "status" | "summary">[];
  readonly extraArtifactRefs?: readonly PyramidSummaryArtifactRef[];
  readonly evidenceBullets?: readonly string[];
  readonly pendingDecision?: PyramidSummaryPendingDecision | null;
  readonly suspendedFiberId?: string | null;
  readonly pendingSuspension?: TwoLineReceiptPendingSuspension | null;
}

/**
 * Builds a complexity-scaled three-layer pyramid summary with ZERO artificial 450-char truncation.
 * Non-completed `runStatus` states always headline `twoLineReceipt.actionLine` so suspended/failed/stopped
 * runs never misreport an earlier committed turn reply as the current headline (`R1-m2`).
 */
export function buildPyramidSummary(input: BuildPyramidSummaryInput): PyramidSummary {
  const isNonCompleted = input.runStatus !== undefined && input.runStatus !== "completed";
  const explicitHeadline = typeof input.headline === "string" && input.headline.trim().length > 0 ? input.headline.trim() : null;
  const replyHeadline = typeof input.replyText === "string" && input.replyText.trim().length > 0 ? input.replyText.trim() : null;
  const rawHeadline = isNonCompleted
    ? explicitHeadline ?? input.twoLineReceipt?.actionLine ?? replyHeadline ?? "后台整理已更新当前状态。"
    : explicitHeadline ?? replyHeadline ?? input.twoLineReceipt?.actionLine ?? "后台整理已更新当前状态。";

  const artifactRefs: PyramidSummaryArtifactRef[] = [];
  const seenRefs = new Set<string>();
  const pushRef = (ref: PyramidSummaryArtifactRef) => {
    const key = `${ref.kind}:${ref.id}`;
    if (artifactRefs.length >= 32 || seenRefs.has(key)) return;
    seenRefs.add(key);
    artifactRefs.push({
      kind: ref.kind,
      id: clampText(ref.id, 512),
      label: clampText(ref.label || ref.id, 240),
      ...(ref.revision !== undefined ? { revision: ref.revision } : {}),
    });
  };

  for (const n of input.touchedNotes ?? []) {
    pushRef({ kind: "note", id: n.noteId, label: n.title || n.noteId, ...(n.revision !== undefined ? { revision: n.revision } : {}) });
  }
  for (const n of input.notes ?? []) pushRef({ kind: "note", id: n.noteId, label: n.title || n.noteId, revision: n.revision });
  for (const b of input.batches ?? []) {
    if (b.status === "committed" || b.status === "undone" || b.status === "undo_partial_conflict") {
      pushRef({ kind: "batch", id: b.batchId, label: b.summary || b.batchId });
    }
  }
  for (const extra of input.extraArtifactRefs ?? []) pushRef(extra);

  const evidenceBullets: string[] = [];
  for (const b of input.evidenceBullets ?? []) {
    const t = b.trim();
    if (t.length > 0 && evidenceBullets.length < 12) evidenceBullets.push(clampText(t, 2_000));
  }
  if (evidenceBullets.length === 0 && input.twoLineReceipt) {
    evidenceBullets.push(clampText(input.twoLineReceipt.actionLine, 2_000));
    if (input.twoLineReceipt.remainingLine !== input.twoLineReceipt.actionLine) {
      evidenceBullets.push(clampText(input.twoLineReceipt.remainingLine, 2_000));
    }
  }

  let pendingDecision: PyramidSummaryPendingDecision | null = input.pendingDecision ?? null;
  if (pendingDecision === null && input.pendingSuspension) {
    pendingDecision = {
      fiberId: input.pendingSuspension.fiberId,
      prompt: clampText(input.pendingSuspension.summary, 2_000),
      urgency: "immediate_approval",
      ...(input.pendingSuspension.approvalHorizon ? { approvalHorizon: input.pendingSuspension.approvalHorizon } : {}),
    };
  } else if (pendingDecision === null && input.suspendedFiberId) {
    pendingDecision = { fiberId: input.suspendedFiberId, prompt: "有一项待确认操作等待你的决定。", urgency: "immediate_approval" };
  }

  return PyramidSummarySchema.parse({ headline: clampText(rawHeadline, 2_000), artifactRefs, evidenceBullets, pendingDecision });
}

/**
 * Builds the frozen `S2ResumeResponseSchema`-compliant enrichment fields for `/resume`.
 * Strictly omits `pyramidSummary` (which belongs on `DetachedRunStatusView` / `OutboxDeliveryItem`, not `S2ResumeResponseSchema`).
 */
export function buildResumeResponseEnrichment(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly resumeOutcome: Record<string, unknown>;
  readonly approvalNoteApplied: boolean;
  readonly continuationRequested: boolean;
  readonly continuationCompleted?: boolean;
  readonly continuationError?: string | null;
  readonly s2Trace?: S2ExecutionTrace;
  readonly batchIds?: readonly string[];
  readonly suspendedFiberId?: string | null;
  readonly redactor?: OutputRedactor;
}): {
  readonly touchedNotes: S2TouchedNoteRef[];
  readonly approvalNoteApplied: boolean;
  readonly twoLineReceipt: TwoLineReceipt;
  readonly snapshotCursor: number;
} {
  const { deps, space, resumeOutcome } = params;
  const touchedMap = new Map<string, S2TouchedNoteRef>();
  const recordNote = (noteId: string, source: S2TouchedNoteRef["source"], revisionHint?: number) => {
    try {
      const n = deps.noteStore.getNote(noteId);
      if (!n || n.spaceId !== space.id) return;
      touchedMap.set(n.id, S2TouchedNoteRefSchema.parse({ noteId: n.id, title: n.title, revision: revisionHint ?? n.revision, source }));
    } catch { /* ignore */ }
  };

  const batches: Array<Pick<ObservedBatchEffect, "batchId" | "status" | "summary" | "filesCount" | "notesCount">> = [];
  const seenBatches = new Set<string>();
  const unknownEffectIds = new Set<string>();
  const addBatch = (m: BatchCoEditManifest) => {
    if (seenBatches.has(m.batchId)) return;
    seenBatches.add(m.batchId);
    batches.push({ batchId: m.batchId, status: m.status, summary: m.summary, filesCount: m.files.length, notesCount: m.notes.length });
    for (const id of m.ambiguousEffectIds) unknownEffectIds.add(id);
    if (m.status === "committed" && m.ambiguousEffectIds.length === 0 && m.priorNoteSnapshots.length > 0) {
      const snapByNoteId = new Map(m.priorNoteSnapshots.map((s) => [s.noteId, s]));
      for (const n of m.notes) {
        const snap = snapByNoteId.get(n.noteId);
        if (snap) recordNote(n.noteId, "batch_coedit", snap.newRevision);
      }
    }
  };
  const parsedManifest = BatchCoEditManifestSchema.safeParse(resumeOutcome.manifest);
  if (parsedManifest.success) addBatch(parsedManifest.data);
  for (const bid of params.batchIds ?? []) {
    if (seenBatches.has(bid)) continue;
    try {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `batch_${bid}`);
      const p = BatchCoEditManifestSchema.safeParse(raw);
      if (p.success) addBatch(p.data);
    } catch { /* ignore */ }
  }
  for (const tc of params.s2Trace?.toolCalls ?? []) {
    if (tc.noteId && tc.status === "ok") {
      recordNote(tc.noteId, tc.toolName === "note_create" ? "note_create" : "note_patch_blocks", tc.noteRevision);
    }
  }

  let pendingSuspension: TwoLineReceiptPendingSuspension | null = null;
  if (params.suspendedFiberId) {
    try {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${params.suspendedFiberId}`);
      if (raw && typeof raw === "object") {
        const f = raw as Partial<S2SuspendedFiberState>;
        if (f.kind && typeof f.summary === "string") {
          pendingSuspension = {
            fiberId: params.suspendedFiberId,
            kind: f.kind,
            summary: f.summary,
            batchId: f.batchId ?? null,
            ...(f.approvalHorizon ? { approvalHorizon: f.approvalHorizon } : {}),
          };
        }
      }
    } catch { /* ignore */ }
  }

  const touchedNotes = [...touchedMap.values()].slice(0, 64);
  const statusStr = typeof resumeOutcome.status === "string" ? resumeOutcome.status : undefined;
  const resumeStatus =
    statusStr === "committed" ||
    statusStr === "suspended" ||
    statusStr === "rolled_back" ||
    statusStr === "compensation_incomplete" ||
    statusStr === "rejected" ||
    statusStr === "confirmed" ||
    statusStr === "dispatched" ||
    statusStr === "action_failed" ||
    statusStr === "wake_rejected"
      ? statusStr
      : undefined;
  const actionStatus =
    typeof resumeOutcome.actionStatus === "string"
      ? (resumeOutcome.actionStatus as BuildTwoLineReceiptInput["actionStatus"])
      : undefined;
  const actionDispatched = typeof resumeOutcome.actionDispatched === "boolean" ? resumeOutcome.actionDispatched : undefined;
  const actionExecuted = typeof resumeOutcome.actionExecuted === "boolean" ? resumeOutcome.actionExecuted : undefined;
  const actionError = typeof resumeOutcome.actionError === "string" ? resumeOutcome.actionError : undefined;
  const unknownList = [...unknownEffectIds];
  const twoLineReceipt = buildTwoLineReceipt({
    resumeStatus,
    ...(actionStatus !== undefined ? { actionStatus } : {}),
    ...(actionDispatched !== undefined ? { actionDispatched } : {}),
    ...(actionExecuted !== undefined ? { actionExecuted } : {}),
    ...(actionError !== undefined ? { actionError } : {}),
    ...(unknownList.length > 0 ? { effectState: "outcome_unknown" as const, unknownEffectIds: unknownList } : {}),
    replayForbidden: resumeOutcome.replayForbidden === true,
    batches,
    touchedNotes,
    continuationRequested: params.continuationRequested,
    continuationCompleted: params.continuationCompleted,
    continuationError: params.continuationError,
    pendingSuspension,
  });
  const snapshotCursor = deps.store.getLatestCursor();
  return redactOutboundWireUnknown(
    {
      touchedNotes,
      approvalNoteApplied: params.approvalNoteApplied,
      twoLineReceipt,
      snapshotCursor,
    },
    params.redactor ?? deps.getRedactorForSpace(space.id),
    deps.redactor,
  ) as {
    readonly touchedNotes: S2TouchedNoteRef[];
    readonly approvalNoteApplied: boolean;
    readonly twoLineReceipt: TwoLineReceipt;
    readonly snapshotCursor: number;
  };
}

export function mapDetachedTerminalRunStatus(
  status: DetachedAttemptStatus,
  stopReason: DetachedAttemptStopReason | null,
  suspendedFiberId: string | null = null,
): Exclude<DetachedPublicRunStatus, "running"> {
  if (status === "completed") return suspendedFiberId !== null ? "suspended" : "completed";
  if (status === "interrupted") return "interrupted";
  if (status === "failed_dirty") return "failed_dirty";
  if (status === "failed_clean" || status === "failed_over") return "failed_clean";
  if (stopReason === "user_stop") return "stopped";
  if (stopReason === "authority_revoked" || stopReason === "authority_flipped") return "revoked";
  return "interrupted";
}

export function mapS2ResumeError(
  err: unknown,
  authRed?: OutputRedactor,
  outRed?: OutputRedactor,
): { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown> } {
  if (err instanceof McpPortError) {
    const httpStatus = (err.status === 403 || err.status === 404 || err.status === 409 ? err.status : 400) as 400 | 403 | 404 | 409;
    return { httpStatus, body: { error: err.code, message: redactOutboundWireText(err.message, authRed, outRed) } };
  }
  const msg = redactOutboundWireText(err instanceof Error ? err.message : String(err), authRed, outRed);
  const httpStatus = msg.includes("CompartmentShredded") ? 410
    : msg.includes("SecretLeakBlocked") ? 422
    : msg.includes("NotFound") ? 404
    : /(CapCeilingDenied|SovereignGateDenied|PathOutsideMount|PathTraversal|SymlinkEscape|HumanBlockProtected)/.test(msg) ? 403
    : /(PreStateMismatch|NoteRevisionConflict|RevisionConflict|FiberAlreadySettled|BatchManifestNotStaged|BatchNotUndoable|StaleRunBasis|SpaceArchived|GrantProposalDigestMismatch|GrantProposalExpired|GrantProposalScopeMismatch|GrantMountRootNotMounted|GrantSupersededByReentrust|ActiveGrantAlreadyExists|DuplicateSourceFiberConflict)/.test(msg) ? 409
    : 400;
  return { httpStatus, body: { error: msg } };
}
