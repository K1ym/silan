import {
  computeWorkspaceGrantProposalDigest, computeWorkspaceGrantRevokeProposalDigest,
  validateWorkspaceGrantTerm, type S2HistoryMessage,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema, PyramidSummarySchema, S2TouchedNoteRefSchema, TwoLineReceiptSchema,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WorkspaceGrantDecisionSchema, WorkspaceGrantProposalSchema, WorkspaceGrantRevokeProposalSchema,
  WorkspaceGrantScopeCandidateSchema, WorkspaceGrantTermSchema,
  type ApprovalTimeHorizon, type BatchCoEditManifest, type DetachedPublicRunStatus, type DetachedRunEffectState,
  type ObservedBatchEffect, type ObservedNoteEffect, type PyramidSummary,
  type PyramidSummaryArtifactRef, type PyramidSummaryPendingDecision, type S2ExecutionTrace,
  type S2ResumeSnapshot, type S2SuspendedFiberState, type S2TouchedNoteRef, type Space,
  type TwoLineReceipt, type TwoLineReceiptPendingSuspension,
  type WorkspaceGrantDecision, type WorkspaceGrantProposal, type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantScopeCandidate, type WorkspaceGrantTerm, type WorkspaceGrantTermOverridePreset,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { buildStructured409Body } from "../stores/cursor-monotonic.ts";
import { captureRunBasis } from "../runtime/basis.ts";
import { schedulePostTurnMemoryDistill } from "../services/memory-wiki.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { createS2FolderPort } from "./saga-backend.ts";
import { deleteS2ResumeSnapshot, loadS2ResumeSnapshot } from "./trajectory-store.ts";

// --- 1. Deferred Resume Snapshot Consumption Coordinator ---

export type DeferredSnapshotCleanupOutcome =
  | { readonly kind: "terminal"; readonly reason: string }
  | { readonly kind: "new_suspension"; readonly newSuspendedFiberId: string }
  | { readonly kind: "preserve"; readonly reason: string };

export interface DeferredResumeSnapshotHandle {
  readonly fiberId: string;
  readonly compartmentId: string;
  readonly snapshot: S2ResumeSnapshot;
  isCleaned(): boolean;
  commitCleanup(outcome: DeferredSnapshotCleanupOutcome): boolean;
}

export interface OpenDeferredResumeSnapshotParams {
  readonly dataDir: string;
  readonly kernel: Microkernel;
  readonly compartmentId: string;
  readonly fiberId: string;
  readonly loadSnapshot?: typeof loadS2ResumeSnapshot;
  readonly deleteSnapshot?: typeof deleteS2ResumeSnapshot;
}

/** Loads a resume snapshot WITHOUT deleting it; deletes ONLY after terminal settlement or a genuinely new pause point. */
export function openDeferredResumeSnapshot(params: OpenDeferredResumeSnapshotParams): DeferredResumeSnapshotHandle | null {
  const loader = params.loadSnapshot ?? loadS2ResumeSnapshot;
  const deleter = params.deleteSnapshot ?? deleteS2ResumeSnapshot;
  const snapshot = loader({ dataDir: params.dataDir, kernel: params.kernel, compartmentId: params.compartmentId, fiberId: params.fiberId });
  if (!snapshot) return null;

  let cleaned = false;
  return {
    fiberId: params.fiberId,
    compartmentId: params.compartmentId,
    snapshot,
    isCleaned: () => cleaned,
    commitCleanup(outcome: DeferredSnapshotCleanupOutcome): boolean {
      if (cleaned || outcome.kind === "preserve") return false;
      if (outcome.kind === "new_suspension") {
        const nextId = outcome.newSuspendedFiberId.trim();
        if (!nextId || nextId === params.fiberId) return false;
      }
      const deleted = deleter({ dataDir: params.dataDir, compartmentId: params.compartmentId, fiberId: params.fiberId });
      cleaned = true;
      return deleted;
    },
  };
}

/** Scoped helper: opens snapshot without eager deletion; uncaught throws automatically preserve the snapshot. */
export async function withDeferredResumeSnapshot<T>(
  params: OpenDeferredResumeSnapshotParams,
  fn: (handle: DeferredResumeSnapshotHandle) => Promise<{ readonly value: T; readonly cleanup: DeferredSnapshotCleanupOutcome }>,
): Promise<{ readonly found: false } | { readonly found: true; readonly value: T; readonly snapshotCleaned: boolean }> {
  const handle = openDeferredResumeSnapshot(params);
  if (!handle) return { found: false };
  const { value, cleanup } = await fn(handle);
  return { found: true, value, snapshotCleaned: handle.commitCleanup(cleanup) };
}

// --- 2. Approval Note Extraction & Trailing Context Injection ---

const CONTROL_CHAR_EXCEPT_NL_RX = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export interface PreparedApprovalNote {
  readonly noteText: string | null;
  readonly approvalNoteApplied: boolean;
  readonly trailingContextMessage: S2HistoryMessage | null;
}

export function prepareApprovalNoteForContinuation(params: {
  readonly approved: boolean;
  readonly continueRun: boolean;
  readonly reason?: string | null;
  readonly redact?: (text: string) => string;
  readonly nowMs?: number;
}): PreparedApprovalNote {
  if (!params.approved || typeof params.reason !== "string") {
    return { noteText: null, approvalNoteApplied: false, trailingContextMessage: null };
  }
  const scrubbed = params.reason.replace(CONTROL_CHAR_EXCEPT_NL_RX, "").trim().slice(0, 500);
  const safeText = (params.redact ? params.redact(scrubbed) : scrubbed).trim().slice(0, 500);
  if (safeText.length === 0) return { noteText: null, approvalNoteApplied: false, trailingContextMessage: null };
  if (!params.continueRun) return { noteText: safeText, approvalNoteApplied: false, trailingContextMessage: null };
  return {
    noteText: safeText,
    approvalNoteApplied: true,
    trailingContextMessage: {
      role: "user",
      content: `[批准附言]\n用户在确认本次操作时补充说明：${safeText}\n请在继续完成后续步骤时严格遵照该说明。`,
      timestampMs: params.nowMs ?? Date.now(),
      isCurrentTurn: true,
    },
  };
}

// --- 3. Pause-Window Manual-Edit Delta Hint Builder (Strict Trailing Append) ---

export interface ManualEditNoteBaseline { readonly noteId: string; readonly title?: string; readonly preSuspendRevision: number; }
export interface ManualEditFileBaseline { readonly path: string; readonly label?: string; readonly preSuspendExisted: boolean; readonly preSuspendSha256: string | null; }
export interface ManualEditCurrentNote { readonly title: string; readonly revision: number; readonly updatedAtMs?: number; readonly lastAuthor?: string; }
export interface ManualEditCurrentFile { readonly existed: boolean; readonly sha256: string | null; readonly updatedAtMs?: number; }
export interface ManualEditDeltaEntry {
  readonly kind: "note" | "file";
  readonly targetId: string;
  readonly label: string;
  readonly change: "modified" | "created" | "deleted";
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly updatedAtMs?: number;
}
export interface ManualEditDeltaHintResult {
  readonly hasChanges: boolean;
  readonly changes: ManualEditDeltaEntry[];
  readonly promptText: string;
  readonly trailingMessage: S2HistoryMessage | null;
}

export function buildManualEditDeltaHint(params: {
  readonly notes?: readonly ManualEditNoteBaseline[];
  readonly files?: readonly ManualEditFileBaseline[];
  readonly getCurrentNote?: (noteId: string) => ManualEditCurrentNote | null;
  readonly getCurrentFile?: (filePath: string) => ManualEditCurrentFile | null;
  readonly redact?: (text: string) => string;
  readonly nowMs?: number;
}): ManualEditDeltaHintResult {
  const safe = (text: string): string => (params.redact ? params.redact(text) : text).trim();
  const changes: ManualEditDeltaEntry[] = [];
  const seenNotes = new Set<string>();
  const seenFiles = new Set<string>();

  if (params.notes && params.getCurrentNote) {
    for (const base of params.notes) {
      if (!base.noteId || seenNotes.has(base.noteId)) continue;
      seenNotes.add(base.noteId);
      const cur = params.getCurrentNote(base.noteId);
      const label = safe(cur?.title || base.title || base.noteId) || base.noteId;
      if (!cur) {
        changes.push({ kind: "note", targetId: base.noteId, label, change: "deleted", beforeVersion: `v${base.preSuspendRevision}`, afterVersion: "deleted" });
      } else if (cur.revision > base.preSuspendRevision) {
        changes.push({
          kind: "note", targetId: base.noteId, label, change: "modified",
          beforeVersion: `v${base.preSuspendRevision}`, afterVersion: `v${cur.revision}`,
          ...(cur.updatedAtMs !== undefined ? { updatedAtMs: cur.updatedAtMs } : {}),
        });
      }
    }
  }

  if (params.files && params.getCurrentFile) {
    for (const base of params.files) {
      if (!base.path || seenFiles.has(base.path)) continue;
      seenFiles.add(base.path);
      const cur = params.getCurrentFile(base.path);
      if (!cur) continue;
      const label = safe(base.label || base.path) || base.path;
      const beforeHash = base.preSuspendSha256 ? base.preSuspendSha256.slice(0, 8) : "absent";
      const afterHash = cur.sha256 ? cur.sha256.slice(0, 8) : "absent";
      const ts = cur.updatedAtMs !== undefined ? { updatedAtMs: cur.updatedAtMs } : {};
      if (base.preSuspendExisted && !cur.existed) {
        changes.push({ kind: "file", targetId: base.path, label, change: "deleted", beforeVersion: beforeHash, afterVersion: "deleted", ...ts });
      } else if (!base.preSuspendExisted && cur.existed) {
        changes.push({ kind: "file", targetId: base.path, label, change: "created", beforeVersion: "absent", afterVersion: afterHash, ...ts });
      } else if (base.preSuspendExisted && cur.existed && cur.sha256 !== base.preSuspendSha256) {
        changes.push({ kind: "file", targetId: base.path, label, change: "modified", beforeVersion: beforeHash, afterVersion: afterHash, ...ts });
      }
    }
  }

  if (changes.length === 0) return { hasChanges: false, changes: [], promptText: "", trailingMessage: null };
  const promptText = [
    "[暂停期间人工修改增量]",
    "在等待确认期间，以下原件版本已发生变化；请先重新读取最新版本再继续，切勿沿用暂停前旧内容：",
    ...changes.map((c) => {
      const noun = c.kind === "note" ? "笔记" : "文件";
      if (c.change === "deleted") return `- ${noun}「${c.label}」(${c.targetId})：暂停前 ${c.beforeVersion}，当前已移除`;
      if (c.change === "created") return `- ${noun}「${c.label}」(${c.targetId})：暂停期间新建（${c.afterVersion}）`;
      return `- ${noun}「${c.label}」(${c.targetId})：${c.beforeVersion} -> ${c.afterVersion}`;
    }),
  ].join("\n");
  return {
    hasChanges: true,
    changes,
    promptText,
    trailingMessage: { role: "user", content: promptText, timestampMs: params.nowMs ?? Date.now(), isCurrentTurn: true },
  };
}

/** Appends approval note and/or manual-edit delta strictly at the TAIL of `history`, preserving `staticSystemPrefix` verbatim. */
export function appendResumeDeltaContextToHistory(params: {
  readonly history: readonly S2HistoryMessage[];
  readonly staticSystemPrefix: string;
  readonly approvalNote?: PreparedApprovalNote | null;
  readonly manualEditDelta?: ManualEditDeltaHintResult | null;
  readonly nowMs?: number;
}): { readonly history: S2HistoryMessage[]; readonly staticSystemPrefix: string; readonly approvalNoteApplied: boolean; readonly manualEditDeltaApplied: boolean } {
  const parts: string[] = [];
  const approvalNoteApplied = Boolean(params.approvalNote?.approvalNoteApplied && params.approvalNote.trailingContextMessage);
  const manualEditDeltaApplied = Boolean(params.manualEditDelta?.hasChanges && params.manualEditDelta.trailingMessage);
  if (approvalNoteApplied) parts.push(params.approvalNote!.trailingContextMessage!.content);
  if (manualEditDeltaApplied) parts.push(params.manualEditDelta!.trailingMessage!.content);
  const nextHistory = [...params.history];
  if (parts.length > 0) {
    nextHistory.push({ role: "user", content: parts.join("\n\n"), timestampMs: params.nowMs ?? Date.now(), isCurrentTurn: true });
  }
  return { history: nextHistory, staticSystemPrefix: params.staticSystemPrefix, approvalNoteApplied, manualEditDeltaApplied };
}

// --- 4. Honest Two-Line Receipt & Complexity-Scaled Three-Layer Pyramid Summary ---

export interface BuildTwoLineReceiptInput {
  readonly runStatus?: DetachedPublicRunStatus;
  readonly resumeStatus?: "committed" | "suspended" | "rolled_back" | "compensation_incomplete" | "rejected" | "confirmed" | "dispatched" | "wake_rejected";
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
  const filesCount = (input.batches ?? []).filter((b) => b.status === "committed").reduce((sum, b) => sum + b.filesCount, 0);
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
  const isUnknown = unknownCount > 0 || input.effectState === "outcome_unknown" || input.runStatus === "failed_dirty";
  const committed = summarizeCommittedArtifacts(input);
  const pendingSuspension = input.pendingSuspension ?? null;

  let actionLine: string;
  let remainingLine: string;
  if (pendingSuspension) {
    actionLine = committed ? `已保存：更新 ${committed}；后续变更已暂存，尚未写入。` : `已暂存待确认操作：${pendingSuspension.summary}，尚未落盘执行。`;
    remainingLine = `等待确认：请决定是否继续「${pendingSuspension.summary}」。`;
  } else if (isUnknown) {
    const refHint = unknownCount > 0 ? `（${unknownCount} 项结果尚未确认）` : "";
    actionLine = committed
      ? `已中断：此前已更新 ${committed}，但后续操作结果未知${refHint}，已停用自动重试。`
      : `操作中途断开：存在结果未知的外部变更${refHint}，已停用自动重试。`;
    remainingLine = "未完成：请先核对原件与目标实际状态，再决定是否重新发起。";
  } else if (input.resumeStatus === "compensation_incomplete" || input.effectState === "compensation_incomplete") {
    actionLine = "部分回滚未完成：本次批量修改未能全部恢复原状，已停用自动重试。";
    remainingLine = "未完成：请核对受影响原件状态后再决定下一步处理。";
  } else if (input.resumeStatus === "rolled_back" || input.effectState === "rolled_back") {
    actionLine = "本次批量修改已回滚，未保留该批次更改。";
    remainingLine = "剩余步骤已停止，未自动续跑。";
  } else if (input.resumeStatus === "rejected") {
    actionLine = committed ? `已保留此前已更新的 ${committed}；按你的决定，未执行本次待确认修改。` : "按你的决定，未执行本次待确认修改。";
    remainingLine = input.continuationCompleted === true ? "已按拒绝结果收尾，本次未执行该项变更。" : "未执行剩余步骤，内容保留在原状。";
  } else if (input.runStatus === "interrupted") {
    const isRestart = input.stopReason === "daemon_restart";
    actionLine = committed
      ? `已中断${isRestart ? "（应用重启）" : ""}：此前已保存 ${committed}。`
      : `已中断${isRestart ? "（应用重启）" : ""}：任务停在中断处，未确认完成。`;
    remainingLine = isRestart ? "未完成：应用重启后已停在中断处，不会自动续跑。" : "未完成：剩余步骤已暂停，请确认当前状态后再决定是否继续。";
  } else if (input.runStatus === "stopped") {
    actionLine = committed ? `已按你的要求停止继续处理，此前已保存的 ${committed} 仍保留。` : "已按你的要求停止当前任务，未继续后续步骤。";
    remainingLine = "未完成：剩余步骤已中止，不会自动重试。";
  } else if (input.runStatus === "revoked") {
    actionLine = committed ? `权限已收回并中止继续处理，此前已保存的 ${committed} 保持不变。` : "权限已收回，当前任务已立即中止。";
    remainingLine = "未完成：后续步骤已停止，如需继续请重新确认权限。";
  } else if (input.runStatus === "failed_clean") {
    actionLine = committed ? `处理未完成：此前已保存 ${committed}，但后续步骤失败。` : "处理未完成：本次任务在写入前失败，原件未受损。";
    remainingLine = input.continuationError ? `未完成：${input.continuationError}` : "未完成：剩余步骤未执行，请查看详情后再决定下一步。";
  } else if (input.continuationCompleted === false || input.continuationError) {
    actionLine = committed ? `已保存：更新 ${committed}。` : "本次确认动作已落盘。";
    remainingLine = input.continuationError ? `但后续续跑未完成（${input.continuationError}），未自动重试。` : "剩余续跑步骤未完成，请核对后决定是否继续。";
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

  return TwoLineReceiptSchema.parse({ actionLine: clampText(actionLine, 1_000), remainingLine: clampText(remainingLine, 1_000), pendingSuspension });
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

/** Builds a complexity-scaled three-layer pyramid summary with ZERO artificial 450-char truncation. */
export function buildPyramidSummary(input: BuildPyramidSummaryInput): PyramidSummary {
  const rawHeadline =
    (typeof input.headline === "string" && input.headline.trim().length > 0 ? input.headline.trim() : null) ??
    (typeof input.replyText === "string" && input.replyText.trim().length > 0 ? input.replyText.trim() : null) ??
    input.twoLineReceipt?.actionLine ??
    "后台整理已更新当前状态。";

  const artifactRefs: PyramidSummaryArtifactRef[] = [];
  const seenRefs = new Set<string>();
  const pushRef = (ref: PyramidSummaryArtifactRef) => {
    const key = `${ref.kind}:${ref.id}`;
    if (artifactRefs.length >= 32 || seenRefs.has(key)) return;
    seenRefs.add(key);
    artifactRefs.push({ kind: ref.kind, id: clampText(ref.id, 512), label: clampText(ref.label || ref.id, 240), ...(ref.revision !== undefined ? { revision: ref.revision } : {}) });
  };

  for (const n of input.touchedNotes ?? []) pushRef({ kind: "note", id: n.noteId, label: n.title || n.noteId, ...(n.revision !== undefined ? { revision: n.revision } : {}) });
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

// --- 5. C-3 In-Place Term Override Server Verification Helper ---

export interface ResolveInPlaceGrantDecisionInput {
  readonly decision: WorkspaceGrantDecision | undefined;
  readonly nowMs: number;
  readonly fiberKind: "batch_coedit" | "confirmation" | "mcp_effect";
  readonly approvalHorizon?: ApprovalTimeHorizon | null;
  readonly grantProposal?: WorkspaceGrantProposal | null;
  readonly grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
  readonly entrustmentScopeCandidate?: WorkspaceGrantScopeCandidate | null;
  readonly allowInPlaceTermOverride?: boolean;
  readonly allowedTermOverridePresets?: readonly WorkspaceGrantTermOverridePreset[];
}

export type InPlaceGrantDecisionFailureCode =
  | "InvalidClock" | "GrantDecisionInvalid" | "GrantIrreversibleOverrideForbidden"
  | "GrantRevokeDecisionRequired" | "GrantDecisionModeMismatch" | "GrantRevokeProposalMissing"
  | "GrantProposalMissing" | "GrantProposalDigestMismatch" | "GrantOverrideTermInvalid"
  | "GrantOverrideTermExpired" | "GrantOverrideForbidden" | "GrantPresetNotAllowed";

export type ResolvedInPlaceGrantDecision =
  | { readonly ok: true; readonly action: "none"; readonly createStandingGrant: false }
  | { readonly ok: true; readonly action: "once_only"; readonly createStandingGrant: false; readonly matchedDigestSha256: string }
  | {
      readonly ok: true;
      readonly action: "entrust";
      readonly createStandingGrant: true;
      readonly effectiveTerm: WorkspaceGrantTerm;
      readonly overridden: boolean;
      readonly matchedDigestSha256: string;
      readonly sourceKind: "grant_proposal" | "scope_candidate";
      readonly effectiveProposal: WorkspaceGrantProposal;
    }
  | { readonly ok: true; readonly action: "revoke"; readonly createStandingGrant: false; readonly matchedDigestSha256: string }
  | { readonly ok: false; readonly code: InPlaceGrantDecisionFailureCode; readonly message: string };

const failDecision = (code: InPlaceGrantDecisionFailureCode, message: string): ResolvedInPlaceGrantDecision => ({ ok: false, code, message });

function verifyServerProposal(raw: WorkspaceGrantProposal, digest: string): WorkspaceGrantProposal | null {
  const parsed = WorkspaceGrantProposalSchema.safeParse(raw);
  if (!parsed.success) return null;
  const p = parsed.data;
  const expected = computeWorkspaceGrantProposalDigest({
    spaceId: p.spaceId, ownerActorId: p.ownerActorId, actorScope: p.actorScope, actionClass: p.actionClass,
    effectClass: p.effectClass, canonicalMountRoot: p.canonicalMountRoot, authorityEpoch: p.authorityEpoch,
    mandateFingerprint: p.mandateFingerprint, term: p.term,
  });
  return expected === p.proposalDigestSha256 && digest === p.proposalDigestSha256 ? p : null;
}

function validateServerClockTerm(
  term: unknown,
  nowMs: number,
): { readonly ok: true; readonly term: WorkspaceGrantTerm } | { readonly ok: false; readonly code: "GrantOverrideTermInvalid" | "GrantOverrideTermExpired"; readonly message: string } {
  const parsed = WorkspaceGrantTermSchema.safeParse(term);
  if (!parsed.success) return { ok: false, code: "GrantOverrideTermInvalid", message: "GrantOverrideTermInvalid: invalid WorkspaceGrantTerm" };
  if (parsed.data.kind === "finite") {
    if (parsed.data.expiresAtMs > WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS) {
      return { ok: false, code: "GrantOverrideTermInvalid", message: "GrantOverrideTermInvalid: finite expiresAtMs exceeds WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS" };
    }
    if (parsed.data.expiresAtMs <= nowMs) {
      return { ok: false, code: "GrantOverrideTermExpired", message: "GrantOverrideTermExpired: finite overrideTerm.expiresAtMs must exceed server nowMs" };
    }
  }
  const check = validateWorkspaceGrantTerm({ term: parsed.data, grantedAtMs: nowMs }, nowMs);
  if (!check.ok) {
    return { ok: false, code: check.reason === "grant_expired" ? "GrantOverrideTermExpired" : "GrantOverrideTermInvalid", message: `GrantOverrideTermInvalid: ${check.reason}` };
  }
  return { ok: true, term: parsed.data };
}

/** Fail-closed server verifier for C-3 in-place confirmation card term overrides & explicit `once` downgrades. */
export function resolveInPlaceGrantDecision(input: ResolveInPlaceGrantDecisionInput): ResolvedInPlaceGrantDecision {
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) {
    return failDecision("InvalidClock", "InvalidClock: server nowMs must be a non-negative safe integer");
  }

  if (input.grantRevokeProposal != null) {
    if (input.decision === undefined) {
      return failDecision("GrantRevokeDecisionRequired", "GrantRevokeDecisionRequired: confirming grant revocation requires mode 'revoke'");
    }
    const parsedDec = WorkspaceGrantDecisionSchema.safeParse(input.decision);
    if (!parsedDec.success) return failDecision("GrantDecisionInvalid", `GrantDecisionInvalid: ${parsedDec.error.issues[0]?.message ?? "invalid"}`);
    if (parsedDec.data.mode !== "revoke") {
      return failDecision("GrantDecisionModeMismatch", `GrantDecisionModeMismatch: C3 revoke fiber forbids mode '${parsedDec.data.mode}'`);
    }
    const parsedRev = WorkspaceGrantRevokeProposalSchema.safeParse(input.grantRevokeProposal);
    if (!parsedRev.success) return failDecision("GrantProposalDigestMismatch", "GrantProposalInvalid: stored revoke proposal invalid");
    const rev = parsedRev.data;
    const expected = computeWorkspaceGrantRevokeProposalDigest({
      spaceId: rev.spaceId, ownerActorId: rev.ownerActorId, actorScope: rev.actorScope, actionClass: rev.actionClass,
      effectClass: rev.effectClass, grantId: rev.grantId, expectedGrantVersion: rev.expectedGrantVersion,
      canonicalMountRoot: rev.canonicalMountRoot, term: rev.term, authorityEpoch: rev.authorityEpoch,
      mandateFingerprint: rev.mandateFingerprint,
    });
    if (expected !== rev.proposalDigestSha256 || parsedDec.data.proposalDigestSha256 !== rev.proposalDigestSha256) {
      return failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: digest does not match server revoke proposal");
    }
    return { ok: true, action: "revoke", createStandingGrant: false, matchedDigestSha256: rev.proposalDigestSha256 };
  }

  if (input.decision === undefined) return { ok: true, action: "none", createStandingGrant: false };
  if (input.approvalHorizon?.kind === "irreversible_immediate" || input.fiberKind === "mcp_effect") {
    return failDecision("GrantIrreversibleOverrideForbidden", "GrantIrreversibleOverrideForbidden: irreversible_immediate/mcp_effect forbids grantDecision or term overrides");
  }

  const parsedDec = WorkspaceGrantDecisionSchema.safeParse(input.decision);
  if (!parsedDec.success) return failDecision("GrantDecisionInvalid", `GrantDecisionInvalid: ${parsedDec.error.issues[0]?.message ?? "invalid"}`);
  const decision = parsedDec.data;
  if (decision.mode === "revoke") {
    return failDecision("GrantRevokeProposalMissing", "GrantRevokeProposalMissing: confirmation fiber has no revocation proposal");
  }

  if (decision.mode === "once") {
    if (input.allowedTermOverridePresets && !input.allowedTermOverridePresets.includes("once_this_turn")) {
      return failDecision("GrantPresetNotAllowed", "GrantPresetNotAllowed: 'once_this_turn' is not allowed on this card");
    }
    if (input.grantProposal != null) {
      const verified = verifyServerProposal(input.grantProposal, decision.proposalDigestSha256);
      return verified
        ? { ok: true, action: "once_only", createStandingGrant: false, matchedDigestSha256: verified.proposalDigestSha256 }
        : failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: once digest does not match server grantProposal");
    }
    if (input.entrustmentScopeCandidate != null) {
      const parsedCand = WorkspaceGrantScopeCandidateSchema.safeParse(input.entrustmentScopeCandidate);
      return parsedCand.success && decision.proposalDigestSha256 === parsedCand.data.scopeDigestSha256
        ? { ok: true, action: "once_only", createStandingGrant: false, matchedDigestSha256: parsedCand.data.scopeDigestSha256 }
        : failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: once digest does not match entrustmentScopeCandidate");
    }
    return failDecision("GrantProposalMissing", "GrantProposalMissing: no server-derived grantProposal or entrustmentScopeCandidate");
  }

  if (decision.overrideTerm !== undefined && input.allowInPlaceTermOverride === false) {
    return failDecision("GrantOverrideForbidden", "GrantOverrideForbidden: in-place term override is disabled on this card");
  }
  if (decision.selectedPreset && input.allowedTermOverridePresets && !input.allowedTermOverridePresets.includes(decision.selectedPreset)) {
    return failDecision("GrantPresetNotAllowed", `GrantPresetNotAllowed: preset '${decision.selectedPreset}' is not permitted`);
  }

  if (input.grantProposal != null) {
    const proposal = verifyServerProposal(input.grantProposal, decision.proposalDigestSha256);
    if (!proposal) return failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: digest does not match server grantProposal");
    const termRes = validateServerClockTerm(decision.overrideTerm ?? proposal.term, input.nowMs);
    if (!termRes.ok) return termRes;
    const { approvalHorizon: _dropHorizon, ...proposalBase } = proposal;
    return {
      ok: true,
      action: "entrust",
      createStandingGrant: true,
      effectiveTerm: termRes.term,
      overridden: decision.overrideTerm !== undefined,
      matchedDigestSha256: proposal.proposalDigestSha256,
      sourceKind: "grant_proposal",
      effectiveProposal: WorkspaceGrantProposalSchema.parse({ ...proposalBase, term: termRes.term }),
    };
  }

  if (input.entrustmentScopeCandidate != null) {
    const parsedCand = WorkspaceGrantScopeCandidateSchema.safeParse(input.entrustmentScopeCandidate);
    if (!parsedCand.success || decision.proposalDigestSha256 !== parsedCand.data.scopeDigestSha256) {
      return failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: digest does not match entrustmentScopeCandidate");
    }
    if (decision.overrideTerm === undefined) {
      return failDecision("GrantOverrideTermInvalid", "GrantOverrideTermInvalid: promoting a once scope candidate requires an explicit overrideTerm");
    }
    const termRes = validateServerClockTerm(decision.overrideTerm, input.nowMs);
    if (!termRes.ok) return termRes;
    const c = parsedCand.data;
    return {
      ok: true,
      action: "entrust",
      createStandingGrant: true,
      effectiveTerm: termRes.term,
      overridden: true,
      matchedDigestSha256: c.scopeDigestSha256,
      sourceKind: "scope_candidate",
      effectiveProposal: WorkspaceGrantProposalSchema.parse({
        spaceId: c.spaceId, ownerActorId: c.ownerActorId, actorScope: c.actorScope, actionClass: c.actionClass,
        effectClass: c.effectClass, canonicalMountRoot: c.canonicalMountRoot, authorityEpoch: c.authorityEpoch,
        mandateFingerprint: c.mandateFingerprint, term: termRes.term, proposalDigestSha256: c.scopeDigestSha256,
      }),
    };
  }

  return failDecision("GrantProposalMissing", "GrantProposalMissing: no server-derived workspace grant proposal");
}

// --- 6. Resume Runner Cohesive Glue Helpers (keeps `resume-runner.ts` strictly < 1,000 LOC) ---

export function buildResume409Response(params: {
  readonly code: "wake_rejected" | "already_settled";
  readonly fiberId: string;
  readonly wakeState?: string;
  readonly reason?: string;
  readonly error?: string;
  readonly currentStatus?: string;
  readonly snapshotCursor?: number;
}): { readonly httpStatus: 409; readonly body: Record<string, unknown> } {
  const body = buildStructured409Body({
    code: params.code,
    status: params.code === "wake_rejected" ? "wake_rejected" : "already_settled",
    fiberId: params.fiberId,
    ...(params.wakeState !== undefined ? { wakeState: params.wakeState } : {}),
    ...(params.reason !== undefined ? { reason: params.reason } : {}),
    ...(params.code !== "wake_rejected" && params.error !== undefined ? { error: params.error } : {}),
    ...(params.currentStatus !== undefined ? { currentStatus: params.currentStatus } : {}),
    ...(params.snapshotCursor !== undefined ? { snapshotCursor: params.snapshotCursor } : {}),
  });
  return { httpStatus: 409, body: body as unknown as Record<string, unknown> };
}

export function validateInPlaceGrantPreResume(params: {
  readonly fiber: S2SuspendedFiberState;
  readonly manifest?: BatchCoEditManifest;
  readonly approved: boolean;
  readonly grantDecision: WorkspaceGrantDecision | undefined;
  readonly authorizationMode?: RouteSafeDaemonDeps["authorizationMode"];
  readonly ownerGrantEligible: boolean;
  readonly nowMs: number;
}):
  | { readonly ok: true; readonly resolved: Extract<ResolvedInPlaceGrantDecision, { readonly ok: true }> }
  | { readonly ok: false; readonly httpStatus: 400 | 403 | 409; readonly body: Record<string, unknown> } {
  const { fiber, manifest, approved, grantDecision, authorizationMode, ownerGrantEligible, nowMs } = params;
  if (!approved || (grantDecision === undefined && fiber.grantRevokeProposal == null)) {
    return { ok: true, resolved: { ok: true, action: "none", createStandingGrant: false } };
  }
  if (
    grantDecision !== undefined &&
    fiber.approvalHorizon?.kind !== "irreversible_immediate" &&
    fiber.kind !== "mcp_effect" &&
    (authorizationMode !== "explicit_default_b" || !ownerGrantEligible)
  ) {
    return {
      ok: false,
      httpStatus: 403,
      body: { error: "SovereignGateDenied: resolving a workspace grant requires verified owner authority in explicit_default_b mode" },
    };
  }
  const resolved = resolveInPlaceGrantDecision({
    decision: grantDecision,
    nowMs,
    fiberKind: fiber.kind,
    approvalHorizon: fiber.approvalHorizon ?? null,
    grantProposal: manifest?.grantProposal ?? fiber.grantProposal ?? null,
    grantRevokeProposal: fiber.grantRevokeProposal ?? null,
  });
  if (!resolved.ok) {
    if (resolved.code === "GrantOverrideTermExpired") {
      return {
        ok: false,
        httpStatus: 409,
        body: { error: `GrantProposalExpired: ${resolved.message}`, code: resolved.code },
      };
    }
    if (resolved.code === "GrantProposalDigestMismatch") {
      return { ok: false, httpStatus: 409, body: { error: resolved.message, code: resolved.code } };
    }
    return { ok: false, httpStatus: 400, body: { error: resolved.message, code: resolved.code } };
  }
  if (resolved.action !== "none") {
    if (authorizationMode !== "explicit_default_b" || !ownerGrantEligible) {
      return {
        ok: false,
        httpStatus: 403,
        body: { error: "SovereignGateDenied: resolving a workspace grant requires verified owner authority in explicit_default_b mode" },
      };
    }
  }
  return { ok: true, resolved };
}

export function triggerResumePostTurnDistill(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly snapshot: S2ResumeSnapshot;
  readonly assistantReply: string;
  readonly isBot: boolean;
}): void {
  const { deps, auth, space, snapshot, assistantReply, isBot } = params;
  if (!assistantReply.trim()) return;
  try {
    const turn = deps.store.getChatTurnById(space.id, snapshot.turnId);
    const firstUserMsg = snapshot.history.find((m) => m.role === "user")?.content ?? "";
    const userPrompt = (turn?.userPrompt || firstUserMsg).trim();
    if (!userPrompt) return;
    const runBasis = captureRunBasis(deps, space);
    schedulePostTurnMemoryDistill(deps, {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId: snapshot.conversationId,
      turnId: snapshot.turnId,
      userPrompt,
      assistantReply,
      auth,
      speakerKind: isBot ? "bot" : "silan",
      runBasis,
    });
  } catch { /* best-effort post-resume distill */ }
}

export function collectResumeManualEditDelta(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly fiber: S2SuspendedFiberState;
  readonly snapshot: S2ResumeSnapshot;
  readonly approved: boolean;
  readonly phase1CommittedNoteIds?: ReadonlySet<string>;
  readonly redact?: (text: string) => string;
  readonly nowMs: number;
}): ManualEditDeltaHintResult {
  const { deps, space, fiber, snapshot, approved, phase1CommittedNoteIds, redact, nowMs } = params;
  const noteBaselines: ManualEditNoteBaseline[] = [];
  const seenNoteIds = new Set<string>();
  const fileBaselines: ManualEditFileBaseline[] = [];
  const manifest = fiber.batchId
    ? (() => {
        try {
          const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `batch_${fiber.batchId}`);
          const parsed = BatchCoEditManifestSchema.safeParse(raw);
          return parsed.success ? parsed.data : undefined;
        } catch {
          return undefined;
        }
      })()
    : undefined;

  if (!approved && manifest) {
    for (const n of manifest.notes) {
      seenNoteIds.add(n.noteId);
      noteBaselines.push({ noteId: n.noteId, title: n.title, preSuspendRevision: n.baseRevision });
    }
    for (const f of manifest.files) {
      fileBaselines.push({
        path: f.path,
        preSuspendExisted: f.expectedPreState.existed,
        preSuspendSha256: f.expectedPreState.sha256,
      });
    }
  }

  try {
    for (const note of deps.noteStore.listNotes({ spaceId: space.id })) {
      if (seenNoteIds.has(note.id)) continue;
      if (note.updatedAtMs <= snapshot.createdAtMs) continue;
      const hasUserBlockEdit = note.blocks.some((b) => b.author === "user" && b.attribution.updatedAtMs > snapshot.createdAtMs);
      if (phase1CommittedNoteIds?.has(note.id) && !hasUserBlockEdit) continue;
      seenNoteIds.add(note.id);
      noteBaselines.push({
        noteId: note.id,
        title: note.title,
        preSuspendRevision: Math.max(0, note.revision - 1),
      });
    }
  } catch { /* best-effort note delta scan */ }

  let folderPort: ReturnType<typeof createS2FolderPort> | null = null;
  if (fileBaselines.length > 0 && space.mountedFolders.length > 0) {
    try { folderPort = createS2FolderPort(deps, space); } catch { folderPort = null; }
  }

  return buildManualEditDeltaHint({
    notes: noteBaselines,
    files: fileBaselines,
    getCurrentNote: (noteId) => {
      try {
        const cur = deps.noteStore.getNote(noteId);
        if (!cur || cur.spaceId !== space.id) return null;
        return { title: cur.title, revision: cur.revision, updatedAtMs: cur.updatedAtMs };
      } catch {
        return null;
      }
    },
    getCurrentFile: folderPort
      ? (filePath) => {
          try {
            const read = folderPort!.readFile(filePath);
            return { existed: true, sha256: read.sha256 };
          } catch (err) {
            const msg = err instanceof Error ? err.message : "";
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (msg.includes("FileNotFound") || code === "ENOENT") return { existed: false, sha256: null };
            return null;
          }
        }
      : undefined,
    redact,
    nowMs,
  });
}

export function buildResumeResponseEnrichment(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly resumeOutcome: Record<string, unknown>;
  readonly approvalNoteApplied: boolean;
  readonly continuationRequested: boolean;
  readonly continuationCompleted?: boolean;
  readonly continuationError?: string | null;
  readonly replyText?: string | null;
  readonly s2Trace?: S2ExecutionTrace;
  readonly batchIds?: readonly string[];
  readonly suspendedFiberId?: string | null;
  readonly redactor?: OutputRedactor;
}): {
  readonly touchedNotes: S2TouchedNoteRef[];
  readonly approvalNoteApplied: boolean;
  readonly twoLineReceipt: TwoLineReceipt;
  readonly pyramidSummary: PyramidSummary;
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
  const addBatch = (m: BatchCoEditManifest) => {
    if (seenBatches.has(m.batchId)) return;
    seenBatches.add(m.batchId);
    batches.push({ batchId: m.batchId, status: m.status, summary: m.summary, filesCount: m.files.length, notesCount: m.notes.length });
    if (m.status === "committed") {
      for (const n of m.notes) recordNote(n.noteId, "batch_coedit");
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
    if (tc.noteId && tc.status === "ok") recordNote(tc.noteId, "note_patch_blocks", tc.noteRevision);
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
  const resumeStatus = (
    statusStr === "committed" || statusStr === "suspended" || statusStr === "rolled_back" ||
    statusStr === "compensation_incomplete" || statusStr === "rejected" || statusStr === "confirmed" ||
    statusStr === "dispatched" || statusStr === "wake_rejected"
      ? statusStr
      : undefined
  );
  const twoLineReceipt = buildTwoLineReceipt({
    resumeStatus,
    replayForbidden: resumeOutcome.replayForbidden === true,
    batches,
    touchedNotes,
    continuationRequested: params.continuationRequested,
    continuationCompleted: params.continuationCompleted,
    continuationError: params.continuationError,
    pendingSuspension,
  });
  const pyramidSummary = buildPyramidSummary({
    replyText: params.replyText ?? null,
    twoLineReceipt,
    touchedNotes,
    batches,
    suspendedFiberId: params.suspendedFiberId ?? null,
    pendingSuspension,
  });
  const snapshotCursor = deps.store.getLatestCursor();
  return redactOutboundWireUnknown(
    {
      touchedNotes,
      approvalNoteApplied: params.approvalNoteApplied,
      twoLineReceipt,
      pyramidSummary,
      snapshotCursor,
    },
    params.redactor ?? deps.getRedactorForSpace(space.id),
    deps.redactor,
  ) as {
    readonly touchedNotes: S2TouchedNoteRef[];
    readonly approvalNoteApplied: boolean;
    readonly twoLineReceipt: TwoLineReceipt;
    readonly pyramidSummary: PyramidSummary;
    readonly snapshotCursor: number;
  };
}
