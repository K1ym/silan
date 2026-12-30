import crypto from "node:crypto";
import path from "node:path";
import {
  buildS2SystemPromptSections,
  computeWorkspaceGrantProposalDigest, computeWorkspaceGrantRevokeProposalDigest,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  validateWorkspaceGrantTerm, type ComposedDeliveredUserMessage, type S2HistoryMessage,
  type S2PromptWorkspaceSummary, type SituationFileChange,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS,
  WorkspaceGrantDecisionSchema, WorkspaceGrantMountRootSchema, WorkspaceGrantOwnerActorIdSchema,
  WorkspaceGrantProposalSchema, WorkspaceGrantRevokeProposalSchema,
  WorkspaceGrantScopeCandidateSchema, WorkspaceGrantTermSchema,
  type ApprovalTimeHorizon, type BatchCoEditManifest,
  type S2ResumeSnapshot, type S2SuspendedFiberState, type Space,
  type WorkspaceGrantDecision, type WorkspaceGrantProposal, type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantScopeCandidate, type WorkspaceGrantTerm, type WorkspaceGrantTermOverridePreset,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireText } from "../../../../packages/ports/src/executor/index.ts";
import {
  scrubSecretPatterns, type OutboundLeakFirewall, type OutputRedactor, type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import { buildStructured409Body } from "../stores/cursor-monotonic.ts";
import { captureRunBasis } from "../runtime/basis.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { hasActivePostTurnSemanticJudge, schedulePostTurnMemoryDistill } from "../services/memory-wiki.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { createS2FolderPort } from "./saga-backend.ts";
import type { RuntimeS2RunConfig } from "./space-instructions.ts";
import {
  deleteS2ResumeSnapshot, encodeMountedFileFingerprintVersion, loadS2ResumeMountedFilesBaseline,
  loadS2ResumeSnapshot, prepareMountedFileComparisonFromBaseline, scanSpaceMountedFilesBaseline,
} from "./trajectory-store.ts";

export {
  buildPyramidSummary,
  buildResumeResponseEnrichment,
  buildTwoLineReceipt,
  type BuildPyramidSummaryInput,
  type BuildTwoLineReceiptInput,
} from "./receipt-builder.ts";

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
      content: DEFAULT_S2_PROMPT_FRAGMENTS.resumeContinuation.approvalNoteMessage.replace("{{noteText}}", safeText),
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
  readonly situationFileChanges?: readonly SituationFileChange[];
}

export function scrubResumeTextWithFirewall(params: {
  readonly text: string;
  readonly authorizedRedactor?: OutputRedactor;
  readonly outboundRedactor?: OutputRedactor;
  readonly scanner?: PreSendSecretScanner;
  readonly firewall?: OutboundLeakFirewall | null;
}): string {
  if (!params.text) return "";
  const step1 = redactOutboundWireText(params.text, params.authorizedRedactor, params.outboundRedactor);
  const step2 = params.scanner ? scrubSecretPatterns(step1, params.scanner) : step1;
  if (!step2) return "";
  const guard = inspectExecutorOutputPayload({ firewall: params.firewall, scanner: params.scanner, texts: [step2] });
  return guard.action === "allow" ? step2 : guard.scrubbedText;
}

const ORDERED_CORE_SYSTEM_SECTIONS = ["preamble", "tools", "rules", "model"] as const;

export interface ResolvedResumeSpaceRulesUpdate {
  readonly changed: boolean;
  readonly spaceInstructions: string | undefined;
  readonly workspaceSummary: S2ResumeSnapshot["workspaceSummary"] | S2PromptWorkspaceSummary | undefined;
  readonly staticSystemSections: Readonly<Record<string, string>> | undefined;
  readonly effectiveS2RunConfig: RuntimeS2RunConfig;
  readonly trailingMessage: S2HistoryMessage | null;
  cleanHistorySystemSections(history: readonly S2HistoryMessage[]): S2HistoryMessage[];
}

export function resolveResumeSpaceRulesUpdate(params: {
  readonly snapshot: S2ResumeSnapshot;
  readonly s2RunConfig: RuntimeS2RunConfig;
  readonly isRevokeContinuation: boolean;
  readonly scrub: (text: string) => string;
  readonly nowMs: number;
}): ResolvedResumeSpaceRulesUpdate {
  const { snapshot, s2RunConfig, isRevokeContinuation, scrub, nowMs } = params;
  const liveSpaceInstructions = s2RunConfig.spaceInstructions ? scrub(s2RunConfig.spaceInstructions).trim() || undefined : undefined;
  const liveWorkspaceSummary: S2PromptWorkspaceSummary | undefined = s2RunConfig.workspaceSummary
    ? {
        ...(s2RunConfig.workspaceSummary.spaceName !== undefined ? { spaceName: scrub(s2RunConfig.workspaceSummary.spaceName) } : {}),
        ...(s2RunConfig.workspaceSummary.mountedFolderCount !== undefined ? { mountedFolderCount: s2RunConfig.workspaceSummary.mountedFolderCount } : {}),
        ...(s2RunConfig.workspaceSummary.capabilitiesSummary !== undefined ? { capabilitiesSummary: [...s2RunConfig.workspaceSummary.capabilitiesSummary] } : {}),
      }
    : undefined;
  const liveWorkspaceSection =
    buildS2SystemPromptSections({ promptBundle: s2RunConfig.promptBundle, mountedTools: [], workspaceSummary: liveWorkspaceSummary }).workspace ?? "";
  const prevSpaceInstructions = (snapshot.spaceInstructions ?? snapshot.staticSystemSections?.space_instructions)?.trim() || undefined;
  const spaceInstructionsChanged = prevSpaceInstructions !== liveSpaceInstructions;
  const workspaceSummaryChanged =
    snapshot.workspaceSummary !== undefined
      ? (snapshot.workspaceSummary.spaceName ?? "") !== (liveWorkspaceSummary?.spaceName ?? "") ||
        (snapshot.workspaceSummary.mountedFolderCount ?? 0) !== (liveWorkspaceSummary?.mountedFolderCount ?? 0) ||
        JSON.stringify(snapshot.workspaceSummary.capabilitiesSummary ?? []) !== JSON.stringify(liveWorkspaceSummary?.capabilitiesSummary ?? [])
      : snapshot.staticSystemSections?.workspace !== undefined
        ? snapshot.staticSystemSections.workspace !== liveWorkspaceSection
        : false;
  const changed = spaceInstructionsChanged || workspaceSummaryChanged;
  if (!changed) {
    return {
      changed: false,
      spaceInstructions: snapshot.spaceInstructions,
      workspaceSummary: snapshot.workspaceSummary,
      staticSystemSections: isRevokeContinuation ? undefined : snapshot.staticSystemSections,
      effectiveS2RunConfig: s2RunConfig,
      trailingMessage: null,
      cleanHistorySystemSections: (history) => [...history],
    };
  }
  let staticSystemSections: Readonly<Record<string, string>> | undefined;
  if (!isRevokeContinuation && snapshot.staticSystemSections) {
    const nextSec: Record<string, string> = {};
    for (const k of ORDERED_CORE_SYSTEM_SECTIONS) {
      if (snapshot.staticSystemSections[k]) nextSec[k] = snapshot.staticSystemSections[k]!;
    }
    const wsVal = workspaceSummaryChanged ? liveWorkspaceSection : (snapshot.staticSystemSections.workspace ?? "");
    if (wsVal) nextSec.workspace = wsVal;
    if (liveSpaceInstructions) nextSec.space_instructions = liveSpaceInstructions;
    for (const [k, v] of Object.entries(snapshot.staticSystemSections)) {
      if (!(k in nextSec) && k !== "workspace" && k !== "space_instructions" && v) nextSec[k] = v;
    }
    staticSystemSections = nextSec;
  }
  const updateParts = [
    "[Paused-Period Rule & Workspace Updates]",
    "While paused awaiting confirmation, active Space rules or workspace settings changed. Follow ONLY the updated rules below; modified or removed pre-pause Space rules are no longer in effect:",
  ];
  if (workspaceSummaryChanged && liveWorkspaceSection) updateParts.push(liveWorkspaceSection);
  if (spaceInstructionsChanged) {
    updateParts.push(
      liveSpaceInstructions ??
        "Active Space instructions: (cleared during pause — prior Space description, customInstructions, and instruction files are no longer active).",
    );
  }
  const safeUpdateText = scrub(updateParts.join("\n\n")).trim();
  const { spaceInstructions: _dropInstr, workspaceSummary: _dropWs, ...baseRunCfg } = s2RunConfig;
  return {
    changed: true,
    spaceInstructions: liveSpaceInstructions,
    workspaceSummary: liveWorkspaceSummary,
    staticSystemSections,
    effectiveS2RunConfig: {
      ...baseRunCfg,
      ...(liveSpaceInstructions ? { spaceInstructions: liveSpaceInstructions } : {}),
      ...(liveWorkspaceSummary ? { workspaceSummary: liveWorkspaceSummary } : {}),
    },
    trailingMessage: safeUpdateText ? { role: "user", content: safeUpdateText, timestampMs: nowMs, isCurrentTurn: true } : null,
    cleanHistorySystemSections(history) {
      return history.map((m) => {
        if (m.role !== "system" || !m.sections) return m;
        if (!(spaceInstructionsChanged && "space_instructions" in m.sections) && !(workspaceSummaryChanged && "workspace" in m.sections)) {
          return m;
        }
        const nextSections = { ...m.sections };
        if (spaceInstructionsChanged) delete nextSections.space_instructions;
        if (workspaceSummaryChanged) delete nextSections.workspace;
        const { sections: _old, ...rest } = m;
        return Object.keys(nextSections).length > 0 ? { ...rest, sections: nextSections } : rest;
      });
    },
  };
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
      const targetId = safe(base.noteId) || base.noteId;
      const label = safe(cur?.title || base.title || base.noteId) || targetId;
      if (!cur) {
        changes.push({ kind: "note", targetId, label, change: "deleted", beforeVersion: `v${base.preSuspendRevision}`, afterVersion: "deleted" });
      } else if (cur.revision > base.preSuspendRevision) {
        changes.push({
          kind: "note", targetId, label, change: "modified",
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
      const targetId = safe(base.path) || "redacted-path";
      const label = safe(base.label || base.path) || targetId;
      const beforeHash = base.preSuspendSha256 ? base.preSuspendSha256.slice(0, 8) : "absent";
      const afterHash = cur.sha256 ? cur.sha256.slice(0, 8) : "absent";
      const ts = cur.updatedAtMs !== undefined ? { updatedAtMs: cur.updatedAtMs } : {};
      if (base.preSuspendExisted && !cur.existed) {
        changes.push({ kind: "file", targetId, label, change: "deleted", beforeVersion: beforeHash, afterVersion: "deleted", ...ts });
      } else if (!base.preSuspendExisted && cur.existed) {
        changes.push({ kind: "file", targetId, label, change: "created", beforeVersion: "absent", afterVersion: afterHash, ...ts });
      } else if (base.preSuspendExisted && cur.existed && cur.sha256 !== base.preSuspendSha256) {
        changes.push({ kind: "file", targetId, label, change: "modified", beforeVersion: beforeHash, afterVersion: afterHash, ...ts });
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

/** Appends rule/workspace update, approval note, and/or manual-edit delta strictly at the TAIL of `history`. */
export function appendResumeDeltaContextToHistory(params: {
  readonly history: readonly S2HistoryMessage[];
  readonly staticSystemPrefix: string;
  readonly rulesUpdateMessage?: S2HistoryMessage | null;
  readonly approvalNote?: PreparedApprovalNote | null;
  readonly manualEditDelta?: ManualEditDeltaHintResult | null;
  readonly nowMs?: number;
}): {
  readonly history: S2HistoryMessage[];
  readonly staticSystemPrefix: string;
  readonly approvalNoteApplied: boolean;
  readonly manualEditDeltaApplied: boolean;
  readonly rulesUpdateApplied: boolean;
} {
  const parts: string[] = [];
  const rulesUpdateApplied = Boolean(params.rulesUpdateMessage?.content);
  const approvalNoteApplied = Boolean(params.approvalNote?.approvalNoteApplied && params.approvalNote.trailingContextMessage);
  const manualEditDeltaApplied = Boolean(params.manualEditDelta?.hasChanges && params.manualEditDelta.trailingMessage);
  if (rulesUpdateApplied) parts.push(params.rulesUpdateMessage!.content);
  if (approvalNoteApplied) parts.push(params.approvalNote!.trailingContextMessage!.content);
  if (manualEditDeltaApplied) parts.push(params.manualEditDelta!.trailingMessage!.content);
  const nextHistory = [...params.history];
  if (parts.length > 0) {
    nextHistory.push({ role: "user", content: parts.join("\n\n"), timestampMs: params.nowMs ?? Date.now(), isCurrentTurn: true });
  }
  return { history: nextHistory, staticSystemPrefix: params.staticSystemPrefix, approvalNoteApplied, manualEditDeltaApplied, rulesUpdateApplied };
}

// --- 4. C-3 In-Place Term Override Server Verification Helper ---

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
    const matchesCandidate = parsedCand.success && decision.proposalDigestSha256 === parsedCand.data.scopeDigestSha256;
    if (!matchesCandidate) {
      return decision.overrideTerm === undefined
        ? failDecision("GrantProposalMissing", "GrantProposalMissing: no server-derived workspace grant proposal")
        : failDecision("GrantProposalDigestMismatch", "GrantProposalDigestMismatch: digest does not match entrustmentScopeCandidate");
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

export interface DerivedFiberInPlaceMeta {
  readonly entrustmentScopeCandidate: WorkspaceGrantScopeCandidate | null;
  readonly allowInPlaceTermOverride: boolean;
  readonly allowedTermOverridePresets?: readonly WorkspaceGrantTermOverridePreset[];
}

/**
 * Single authoritative derivation of C-3 in-place term override & `once_this_turn` promotion metadata
 * shared by `GET /api/spaces/:id/s2/fibers/:fiberId` and `POST /api/spaces/:id/s2/fibers/:fiberId/resume` (`R1-M3`).
 * Strictly fail-closed on `irreversible_immediate`, `mcp_effect`, C3 revoke, bot-owned fibers, and non-`explicit_default_b` mode.
 */
export function deriveFiberEntrustmentScopeCandidate(params: {
  readonly fiber: S2SuspendedFiberState;
  readonly manifest?: BatchCoEditManifest;
  readonly space: Space;
  readonly authorizationMode?: RouteSafeDaemonDeps["authorizationMode"];
  readonly ownerGrantEligible: boolean;
  readonly actorId: string;
}): DerivedFiberInPlaceMeta {
  const { fiber, manifest, space, authorizationMode, ownerGrantEligible, actorId } = params;
  if (
    fiber.kind === "mcp_effect" ||
    fiber.approvalHorizon?.kind === "irreversible_immediate" ||
    fiber.grantRevokeProposal != null
  ) {
    return { entrustmentScopeCandidate: null, allowInPlaceTermOverride: false };
  }
  const hasGrantProposal = (manifest?.grantProposal ?? fiber.grantProposal) != null;
  if (hasGrantProposal) {
    return {
      entrustmentScopeCandidate: null,
      allowInPlaceTermOverride: authorizationMode === "explicit_default_b" && ownerGrantEligible,
      ...(authorizationMode === "explicit_default_b" && ownerGrantEligible
        ? { allowedTermOverridePresets: [...WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS] }
        : {}),
    };
  }
  if (
    authorizationMode !== "explicit_default_b" ||
    !ownerGrantEligible ||
    space.spaceKind !== "personal" ||
    fiber.kind !== "batch_coedit" ||
    fiber.ownership.ownerBotId != null ||
    fiber.explicitOnceEligible !== true ||
    (fiber.approvalHorizon != null && fiber.approvalHorizon.kind !== "once_this_turn")
  ) {
    return { entrustmentScopeCandidate: null, allowInPlaceTermOverride: false };
  }
  const mountParsed = WorkspaceGrantMountRootSchema.safeParse(fiber.targetMountRoot ?? "");
  const ownerParsed = WorkspaceGrantOwnerActorIdSchema.safeParse(actorId);
  if (!mountParsed.success || !ownerParsed.success) {
    return { entrustmentScopeCandidate: null, allowInPlaceTermOverride: false };
  }
  const canonicalMountRoot = mountParsed.data;
  const ownerActorId = ownerParsed.data;
  const scopeDigestSha256 = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        version: 1,
        mode: "scope_candidate",
        spaceId: fiber.spaceId,
        ownerActorId,
        actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
        actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
        effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
        canonicalMountRoot,
        authorityEpoch: fiber.authorityEpoch,
        mandateFingerprint: fiber.mandateFingerprint,
      }),
    )
    .digest("hex");
  const candidate = WorkspaceGrantScopeCandidateSchema.parse({
    spaceId: fiber.spaceId,
    ownerActorId,
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    canonicalMountRoot,
    authorityEpoch: fiber.authorityEpoch,
    mandateFingerprint: fiber.mandateFingerprint,
    scopeDigestSha256,
  });
  return {
    entrustmentScopeCandidate: candidate,
    allowInPlaceTermOverride: true,
    allowedTermOverridePresets: [...WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS],
  };
}

export function validateInPlaceGrantPreResume(params: {
  readonly fiber: S2SuspendedFiberState;
  readonly manifest?: BatchCoEditManifest;
  readonly space: Space;
  readonly actorId: string;
  readonly approved: boolean;
  readonly grantDecision: WorkspaceGrantDecision | undefined;
  readonly authorizationMode?: RouteSafeDaemonDeps["authorizationMode"];
  readonly ownerGrantEligible: boolean;
  readonly nowMs: number;
}):
  | { readonly ok: true; readonly resolved: Extract<ResolvedInPlaceGrantDecision, { readonly ok: true }> }
  | { readonly ok: false; readonly httpStatus: 400 | 403 | 409; readonly body: Record<string, unknown> } {
  const { fiber, manifest, space, actorId, approved, grantDecision, authorizationMode, ownerGrantEligible, nowMs } = params;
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
  const inPlaceMeta = deriveFiberEntrustmentScopeCandidate({
    fiber,
    manifest,
    space,
    authorizationMode,
    ownerGrantEligible,
    actorId,
  });
  const resolved = resolveInPlaceGrantDecision({
    decision: grantDecision,
    nowMs,
    fiberKind: fiber.kind,
    approvalHorizon: fiber.approvalHorizon ?? null,
    grantProposal: manifest?.grantProposal ?? fiber.grantProposal ?? null,
    grantRevokeProposal: fiber.grantRevokeProposal ?? null,
    entrustmentScopeCandidate: inPlaceMeta.entrustmentScopeCandidate,
    allowInPlaceTermOverride: inPlaceMeta.allowInPlaceTermOverride,
    allowedTermOverridePresets: inPlaceMeta.allowedTermOverridePresets,
  });
  if (!resolved.ok) {
    if (resolved.code === "GrantOverrideTermExpired") {
      return { ok: false, httpStatus: 409, body: { error: `GrantProposalExpired: ${resolved.message}`, code: resolved.code } };
    }
    const status = resolved.code === "GrantProposalDigestMismatch" ? 409 : 400;
    return { ok: false, httpStatus: status, body: { error: resolved.message, code: resolved.code } };
  }
  if (resolved.action !== "none" && (authorizationMode !== "explicit_default_b" || !ownerGrantEligible)) {
    return {
      ok: false,
      httpStatus: 403,
      body: { error: "SovereignGateDenied: resolving a workspace grant requires verified owner authority in explicit_default_b mode" },
    };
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
  readonly baseUserPrompt?: string;
  readonly deliveredQueuedMessages?: readonly ComposedDeliveredUserMessage[];
  readonly hadAnyMidTurnIntervention?: boolean;
  readonly trustedTargetRefs?: readonly string[];
  readonly timeZone?: string;
}): void {
  const { deps, auth, space, snapshot, assistantReply, isBot } = params;
  if (!assistantReply.trim() || isBot || !auth.ok || !auth.isHuman) return;
  try {
    const delivered = params.deliveredQueuedMessages ?? [];
    // Fail-safe in default offline mode (no semantic judge): if ANY `/steer` or `/follow-up`
    // intervention occurred across Phase A or resumed continuations, NEVER heuristically distill
    // the uncorrected pre-intervention prompt.
    if (
      params.hadAnyMidTurnIntervention === true &&
      !hasActivePostTurnSemanticJudge(deps) &&
      delivered.length === 0
    ) {
      return;
    }
    const turn = deps.store.getChatTurnById(space.id, snapshot.turnId);
    const rawFirstUser = snapshot.history.find((m) => m.role === "user" && m.isCurrentTurn !== false)?.content
      ?? snapshot.history.find((m) => m.role === "user")?.content
      ?? "";
    const strippedFirstUser =
      snapshot.dynamicContext && rawFirstUser.startsWith(`${snapshot.dynamicContext}\n\n`)
        ? rawFirstUser.slice(snapshot.dynamicContext.length + 2)
        : rawFirstUser;
    const userPrompt = (params.baseUserPrompt ?? turn?.userPrompt ?? strippedFirstUser).trim();
    if (!userPrompt && delivered.length === 0) return;
    const runBasis = captureRunBasis(deps, space);
    schedulePostTurnMemoryDistill(deps, {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId: snapshot.conversationId,
      turnId: snapshot.turnId,
      userPrompt,
      ...(delivered.length > 0 ? { deliveredQueuedMessages: delivered } : {}),
      assistantReply,
      auth,
      speakerKind: "silan",
      ...(snapshot.provider && snapshot.modelId
        ? { turnProvider: snapshot.provider, turnModelId: snapshot.modelId }
        : {}),
      ...(params.trustedTargetRefs ? { trustedTargetRefs: params.trustedTargetRefs } : {}),
      ...(params.timeZone ? { timeZone: params.timeZone } : {}),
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
  readonly resumeStatus?: string;
  readonly phase1CommittedNoteIds?: ReadonlySet<string>;
  readonly redact?: (text: string) => string;
  readonly nowMs: number;
}): ManualEditDeltaHintResult {
  const { deps, space, fiber, snapshot, approved, phase1CommittedNoteIds, redact, nowMs } = params;
  const noteBaselines: ManualEditNoteBaseline[] = [];
  const seenNoteIds = new Set<string>();
  const manifest = fiber.batchId
    ? (() => {
        try {
          const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `batch_${fiber.batchId}`);
          const parsed = BatchCoEditManifestSchema.safeParse(raw);
          return parsed.success ? parsed.data : undefined;
        } catch { return undefined; }
      })()
    : undefined;

  // Exclude the exact file versions legitimately written by Phase 1 of this approved batch itself.
  const phase1CommittedShaByPath = new Map<string, string>();
  if (approved && manifest && (manifest.status === "committed" || params.resumeStatus === "committed")) {
    for (const f of manifest.files) {
      if (f.commitState !== "confirmed") continue;
      const eff = deps.kernel.getEffect(f.preassignedEffectId);
      const postHash =
        typeof eff?.post_hash === "string" && /^[0-9a-f]{64}$/.test(eff.post_hash)
          ? eff.post_hash
          : crypto.createHash("sha256").update(f.newContent, "utf8").digest("hex");
      phase1CommittedShaByPath.set(f.canonicalPath, postHash);
      if (f.path && path.isAbsolute(f.path)) phase1CommittedShaByPath.set(path.resolve(f.path), postHash);
    }
  }
  if (!approved && manifest) {
    for (const n of manifest.notes) {
      seenNoteIds.add(n.noteId);
      noteBaselines.push({ noteId: n.noteId, title: n.title, preSuspendRevision: n.baseRevision });
    }
  }

  const preSuspendBaseline = loadS2ResumeMountedFilesBaseline({
    dataDir: deps.dataDir, kernel: deps.kernel, snapshot,
    expectedSpaceId: space.id, expectedCompartmentId: space.compartmentId,
  });
  const liveScan = space.mountedFolders.length > 0
    ? scanSpaceMountedFilesBaseline({ dataDir: deps.dataDir, secretsDir: deps.kekManager.secretsDir, mountedFolders: space.mountedFolders })
    : undefined;
  const { fileBaselines, liveByPath } = prepareMountedFileComparisonFromBaseline({
    preSuspendBaseline, liveScan, phase1CommittedShaByPath,
    rejectedManifestFiles: !approved && manifest ? manifest.files : undefined,
    snapshotCreatedAtMs: snapshot.createdAtMs,
  });

  try {
    for (const note of deps.noteStore.listNotes({ spaceId: space.id })) {
      if (seenNoteIds.has(note.id) || note.updatedAtMs <= snapshot.createdAtMs) continue;
      const hasUserBlockEdit = note.blocks.some((b) => b.author === "user" && b.attribution.updatedAtMs > snapshot.createdAtMs);
      if (phase1CommittedNoteIds?.has(note.id) && !hasUserBlockEdit) continue;
      seenNoteIds.add(note.id);
      noteBaselines.push({ noteId: note.id, title: note.title, preSuspendRevision: Math.max(0, note.revision - 1) });
    }
  } catch { /* best-effort note delta scan */ }

  let folderPort: ReturnType<typeof createS2FolderPort> | null = null;
  const getFolderPort = () => {
    if (folderPort !== null || space.mountedFolders.length === 0) return folderPort;
    try { folderPort = createS2FolderPort(deps, space); } catch { folderPort = null; }
    return folderPort;
  };

  const hint = buildManualEditDeltaHint({
    notes: noteBaselines,
    files: fileBaselines,
    getCurrentNote: (noteId) => {
      try {
        const cur = deps.noteStore.getNote(noteId);
        return cur && cur.spaceId === space.id ? { title: cur.title, revision: cur.revision, updatedAtMs: cur.updatedAtMs } : null;
      } catch { return null; }
    },
    getCurrentFile: fileBaselines.length > 0 && space.mountedFolders.length > 0
      ? (filePath) => {
          const hit = liveByPath.get(filePath);
          if (hit) return { existed: true, sha256: encodeMountedFileFingerprintVersion(hit), updatedAtMs: hit.mtimeMs };
          if (liveScan) {
            const inLiveMount = liveScan.mountedRoots.some((r) => filePath.startsWith(r.endsWith(path.sep) ? r : `${r}${path.sep}`));
            if (!inLiveMount) return null;
            if (!liveScan.truncated) return { existed: false, sha256: null, updatedAtMs: nowMs };
          }
          const port = getFolderPort();
          if (!port) return null;
          try {
            const read = port.readFile(filePath);
            return { existed: true, sha256: read.sha256, updatedAtMs: nowMs };
          } catch (err) {
            const msg = err instanceof Error ? err.message : "";
            const code = (err as NodeJS.ErrnoException | null)?.code;
            return msg.includes("FileNotFound") || code === "ENOENT" ? { existed: false, sha256: null, updatedAtMs: nowMs } : null;
          }
        }
      : undefined,
    redact,
    nowMs,
  });

  const safeText = (t: string) => (redact ? redact(t) : t).trim();
  const situationFileChanges: SituationFileChange[] = hint.changes
    .filter((c) => c.kind === "file")
    .map((c) => ({
      path: safeText(c.label) || "edited-file",
      kind: c.change === "created" ? ("added" as const) : c.change === "deleted" ? ("deleted" as const) : ("modified" as const),
      atMs: Math.max(nowMs, (c.updatedAtMs ?? nowMs) + 1),
    }));
  return situationFileChanges.length > 0 ? { ...hint, situationFileChanges } : hint;
}

/**
 * Scrubs an S2 `/resume` continuation reply through `inspectExecutorOutputPayload` (blocking/redacting
 * high-risk secrets and entropy findings before `chat_turns`, memory distillation, or HTTP response) (`B-7`).
 */
export function scrubResumeContinuationReply(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly scanner?: import("../../../../packages/secrets/src/index.ts").PreSendSecretScanner;
  readonly replyText: string;
}): string {
  if (!params.replyText) return params.replyText;
  const fw = resolveSensitiveWriteFirewall(params.deps, params.auth, params.space);
  const guard = inspectExecutorOutputPayload({
    firewall: fw,
    scanner: params.scanner,
    texts: [params.replyText],
  });
  if (guard.action === "allow") return params.replyText;
  try {
    params.deps.store.emitEvent({
      type: "secret.scan_blocked",
      spaceId: params.space.id,
      authorityEpoch: params.deps.kernel.getAuthorityEpoch(),
      payload: {
        source: "executor_output",
        harness: "s2_resume",
        findingCount: guard.findings.length,
        kinds: guard.findings.map((f) => f.kind),
      },
    });
  } catch { /* best-effort audit */ }
  return guard.scrubbedText;
}
