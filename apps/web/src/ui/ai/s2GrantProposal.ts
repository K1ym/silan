/**
 * Pure fail-closed A3-1 S1/S3 eligibility, proposal validation, and honest copy helpers (zero DOM/IO).
 * Mirrors `packages/contracts/src/v055-workspace-grants.ts`:
 * - Never infers standing grants from model prose, missing fields, `undefined`/`0`/sentinel numbers, or legacy records.
 * - Requires explicit server `explicitOnceEligible === true` on batches (zero client heuristic promotion).
 */

import type { SpendSummaryResponse } from "@/api/silanTypes";
import type { ListWorkspaceGrantsResponse, WorkspaceGrant } from "@/api/workspaceGrantsApi";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  S2_MAX_COEDIT_TARGETS,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  type BatchCoEditManifest,
  type S2FiberReadSummary,
  type WorkspaceGrantOutcome,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeOutcome,
  type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantTerm,
} from "@/lib/v05Contracts";

const SHA256_HEX_RX = /^[a-f0-9]{64}$/i;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

export function normalizeFolderPath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/");
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
}

export function isSingleCanonicalMountRoot(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const p = raw.trim();
  if (!p || p.length > 4096 || CONTROL_CHAR_RX.test(p)) return false;
  if (/^(?:multi_mount|notes|space):/i.test(p) || p.includes("*")) return false;
  if (!p.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(p)) return false;
  if (/(?:^|[\\/])\.\.?(?:$|[\\/])/.test(p) || /(?:\/\/|\\\\)/.test(p)) return false;
  if (/(?:^|[\\/])\.git(?:$|[\\/])/i.test(p)) return false;
  if (p !== "/" && !/^[A-Za-z]:[\\/]$/.test(p) && (p.endsWith("/") || p.endsWith("\\"))) return false;
  return true;
}

export function isCanonicalPathWithinRoot(canonicalPath: string, root: string): boolean {
  const normFile = normalizeFolderPath(canonicalPath);
  const normRoot = normalizeFolderPath(root);
  if (!normFile || !normRoot || normFile === normRoot) return false;
  if (/(?:^|\/)\.\.(?:\/|$)/.test(normFile)) return false;
  const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
  return normFile.startsWith(prefix);
}

export function isVerifiedHumanActorId(actorId: unknown): actorId is string {
  if (typeof actorId !== "string") return false;
  const trimmed = actorId.trim();
  if (!trimmed.startsWith("human:")) return false;
  const principal = trimmed.slice("human:".length).trim().toLowerCase();
  return principal.length > 0 && principal !== "anonymous" && principal !== "unknown";
}

export function isOwnerSessionAndPersonalSpaceValid(params: {
  spaceId: string;
  actorId?: string | null;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
}): boolean {
  const { spaceId, actorId, bootstrap, spaceSnapshot } = params;
  const session = bootstrap?.session;
  if (session) {
    const principal = session.principal.trim();
    const low = principal.toLowerCase();
    if (!session.authenticated || !session.isHuman || session.spaceId !== null) return false;
    if (!principal || low === "anonymous" || low === "unknown") return false;
    if (actorId && actorId.trim() !== `human:${principal}`) return false;
  }

  const cachedSpace =
    (spaceSnapshot?.space?.id === spaceId ? spaceSnapshot.space : null) ??
    (bootstrap?.activeSpaceSnapshot?.space?.id === spaceId ? bootstrap.activeSpaceSnapshot.space : null) ??
    bootstrap?.spaces?.find((s) => s.id === spaceId) ??
    null;
  if (cachedSpace) {
    if (cachedSpace.spaceKind === "shared") return false;
    if (cachedSpace.lifecycleState !== "active" || cachedSpace.status !== "active" || cachedSpace.archivedAtMs !== null) {
      return false;
    }
  }
  return true;
}

export type GrantTermCheckResult =
  | { status: "valid"; term: WorkspaceGrantTerm }
  | { status: "expired"; term: { kind: "finite"; expiresAtMs: number } }
  | { status: "invalid" };

/** Fail-closed discriminated check: never coerces missing/`undefined`/`0`/sentinel integers to `until_revoked`. */
export function validateWorkspaceGrantTerm(raw: unknown, nowMs: number = Date.now()): GrantTermCheckResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" };
  const rec = raw as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (rec.kind === "until_revoked") {
    return keys.length === 1 ? { status: "valid", term: { kind: "until_revoked" } } : { status: "invalid" };
  }
  if (rec.kind === "finite") {
    if (keys.length !== 2 || !("expiresAtMs" in rec)) return { status: "invalid" };
    const exp = rec.expiresAtMs;
    if (typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= 0 || exp > WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS) {
      return { status: "invalid" };
    }
    const term = { kind: "finite" as const, expiresAtMs: exp };
    return exp > nowMs ? { status: "valid", term } : { status: "expired", term };
  }
  return { status: "invalid" };
}

export type GrantProposalCheckResult =
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "expired"; proposal: WorkspaceGrantProposal }
  | { status: "valid"; proposal: WorkspaceGrantProposal };

export function validateWorkspaceGrantProposal(
  raw: unknown,
  expected: {
    spaceId: string;
    ownerActorId?: string;
    canonicalMountRoot?: string;
    authorityEpoch: number;
    mandateFingerprint: string;
    bootstrap?: WorkspaceBootstrapResponse | null;
    spaceSnapshot?: SpaceSnapshotResponse | null;
  },
  nowMs: number = Date.now(),
): GrantProposalCheckResult {
  if (raw === undefined || raw === null) return { status: "absent" };
  if (typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" };
  const p = raw as Record<string, unknown>;
  if (p.spaceId !== expected.spaceId) return { status: "invalid" };
  if (p.actorScope !== "silan:brain") return { status: "invalid" };
  if (p.actionClass !== "s2.files_patch_batch") return { status: "invalid" };
  if (p.effectClass !== "reversible") return { status: "invalid" };
  if (!isVerifiedHumanActorId(p.ownerActorId)) return { status: "invalid" };
  if (expected.ownerActorId && p.ownerActorId.trim() !== expected.ownerActorId.trim()) return { status: "invalid" };
  if (typeof p.canonicalMountRoot !== "string" || !isSingleCanonicalMountRoot(p.canonicalMountRoot)) {
    return { status: "invalid" };
  }
  if (expected.canonicalMountRoot && p.canonicalMountRoot !== expected.canonicalMountRoot) return { status: "invalid" };
  if (typeof p.authorityEpoch !== "number" || !Number.isInteger(p.authorityEpoch) || p.authorityEpoch !== expected.authorityEpoch) {
    return { status: "invalid" };
  }
  if (typeof p.mandateFingerprint !== "string" || !SHA256_HEX_RX.test(p.mandateFingerprint) || p.mandateFingerprint !== expected.mandateFingerprint) {
    return { status: "invalid" };
  }
  if (typeof p.proposalDigestSha256 !== "string" || !SHA256_HEX_RX.test(p.proposalDigestSha256)) {
    return { status: "invalid" };
  }
  if (
    !isOwnerSessionAndPersonalSpaceValid({
      spaceId: expected.spaceId,
      actorId: p.ownerActorId,
      bootstrap: expected.bootstrap,
      spaceSnapshot: expected.spaceSnapshot,
    })
  ) {
    return { status: "invalid" };
  }
  const termCheck = validateWorkspaceGrantTerm(p.term, nowMs);
  if (termCheck.status === "invalid") return { status: "invalid" };

  const proposal: WorkspaceGrantProposal = {
    spaceId: p.spaceId,
    ownerActorId: p.ownerActorId,
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    canonicalMountRoot: p.canonicalMountRoot,
    authorityEpoch: p.authorityEpoch,
    mandateFingerprint: p.mandateFingerprint,
    term: termCheck.term,
    proposalDigestSha256: p.proposalDigestSha256,
  };
  return termCheck.status === "expired" ? { status: "expired", proposal } : { status: "valid", proposal };
}

export interface OnceInlineBatchEligibilityInput {
  conversationInline: boolean;
  spaceId: string;
  manifest: BatchCoEditManifest | null | undefined;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
}

/**
 * Pure A3-1 S1/S3 eligibility gate for the in-conversation one-shot / C1 confirmation card:
 * strictly requires server-emitted `authorizationMode === "explicit_default_b"` AND `explicitOnceEligible === true`
 * (never auto-promotes when server eligibility is absent or `false`).
 */
export function isEligibleOnceInlineBatch({
  conversationInline,
  spaceId,
  manifest,
  bootstrap,
  spaceSnapshot,
}: OnceInlineBatchEligibilityInput): boolean {
  if (!conversationInline || !manifest || !spaceId) return false;
  if (manifest.authorizationMode !== "explicit_default_b") return false;
  if (manifest.explicitOnceEligible !== true) return false;
  if (manifest.spaceId !== spaceId || manifest.ownership.ownerSpaceId !== spaceId) return false;
  if (!manifest.ownership.runId?.trim()) return false;
  if (manifest.status === "staged" && !manifest.fiberId) return false;
  if (manifest.actorScope !== "silan:brain" || manifest.noteAuthor !== "silan") return false;
  if (manifest.botId !== null || manifest.botCompartmentId !== null || manifest.ownership.ownerBotId !== null) return false;
  if (!isVerifiedHumanActorId(manifest.actorId)) return false;
  if (manifest.notes.length > 0) return false;
  if (manifest.files.length < 1 || manifest.files.length > S2_MAX_COEDIT_TARGETS) return false;
  if (!isSingleCanonicalMountRoot(manifest.targetScope)) return false;
  if (!manifest.files.every((f) => isCanonicalPathWithinRoot(f.canonicalPath, manifest.targetScope))) return false;
  return isOwnerSessionAndPersonalSpaceValid({ spaceId, actorId: manifest.actorId, bootstrap, spaceSnapshot });
}

export function evaluateC2GrantFiber(params: {
  conversationInline: boolean;
  spaceId: string;
  fiberId: string;
  fiber: S2FiberReadSummary | null | undefined;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  nowMs?: number;
}): { proposal: WorkspaceGrantProposal; proposalStatus: "valid" | "expired" } | null {
  const { conversationInline, spaceId, fiberId, fiber, bootstrap, spaceSnapshot, nowMs = Date.now() } = params;
  if (!conversationInline || !fiber || !spaceId || !fiberId) return null;
  if (fiber.fiberId !== fiberId || fiber.spaceId !== spaceId) return null;
  if (fiber.kind !== "confirmation" || fiber.batchId !== null) return null;
  // Strictly mutually exclusive with C3 revoke proposals.
  if (fiber.grantRevokeProposal != null) return null;
  if (fiber.explicitOnceEligible !== true) return null;
  if (fiber.ownership) {
    if (fiber.ownership.ownerSpaceId !== spaceId) return null;
    if (fiber.ownership.ownerBotId !== null || !fiber.ownership.runId?.trim()) return null;
  }

  const check = validateWorkspaceGrantProposal(
    fiber.grantProposal,
    {
      spaceId,
      canonicalMountRoot: fiber.targetMountRoot ?? undefined,
      authorityEpoch: fiber.authorityEpoch,
      mandateFingerprint: fiber.mandateFingerprint,
      bootstrap,
      spaceSnapshot,
    },
    nowMs,
  );
  if (check.status !== "valid" && check.status !== "expired") return null;
  return { proposal: check.proposal, proposalStatus: check.status };
}

export type GrantRevokeProposalCheckResult =
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "expired"; proposal: WorkspaceGrantRevokeProposal }
  | { status: "valid"; proposal: WorkspaceGrantRevokeProposal };

export function validateWorkspaceGrantRevokeProposal(
  raw: unknown,
  expected: {
    spaceId: string;
    canonicalMountRoot?: string;
    authorityEpoch: number;
    mandateFingerprint: string;
    bootstrap?: WorkspaceBootstrapResponse | null;
    spaceSnapshot?: SpaceSnapshotResponse | null;
  },
  nowMs: number = Date.now(),
): GrantRevokeProposalCheckResult {
  if (raw === undefined || raw === null) return { status: "absent" };
  if (typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" };
  const p = raw as Record<string, unknown>;
  if (p.spaceId !== expected.spaceId) return { status: "invalid" };
  if (p.actorScope !== "silan:brain") return { status: "invalid" };
  if (p.actionClass !== "s2.files_patch_batch") return { status: "invalid" };
  if (p.effectClass !== "reversible") return { status: "invalid" };
  if (!isVerifiedHumanActorId(p.ownerActorId)) return { status: "invalid" };
  if (typeof p.grantId !== "string" || !p.grantId.trim()) return { status: "invalid" };
  if (typeof p.expectedGrantVersion !== "number" || !Number.isInteger(p.expectedGrantVersion) || p.expectedGrantVersion < 1) {
    return { status: "invalid" };
  }
  if (typeof p.canonicalMountRoot !== "string" || !isSingleCanonicalMountRoot(p.canonicalMountRoot)) {
    return { status: "invalid" };
  }
  if (expected.canonicalMountRoot && normalizeFolderPath(p.canonicalMountRoot) !== normalizeFolderPath(expected.canonicalMountRoot)) {
    return { status: "invalid" };
  }
  if (typeof p.authorityEpoch !== "number" || !Number.isInteger(p.authorityEpoch) || p.authorityEpoch !== expected.authorityEpoch) {
    return { status: "invalid" };
  }
  if (typeof p.mandateFingerprint !== "string" || !SHA256_HEX_RX.test(p.mandateFingerprint) || p.mandateFingerprint !== expected.mandateFingerprint) {
    return { status: "invalid" };
  }
  if (typeof p.proposalDigestSha256 !== "string" || !SHA256_HEX_RX.test(p.proposalDigestSha256)) {
    return { status: "invalid" };
  }
  if (
    !isOwnerSessionAndPersonalSpaceValid({
      spaceId: expected.spaceId,
      actorId: p.ownerActorId,
      bootstrap: expected.bootstrap,
      spaceSnapshot: expected.spaceSnapshot,
    })
  ) {
    return { status: "invalid" };
  }
  const termCheck = validateWorkspaceGrantTerm(p.term, nowMs);
  if (termCheck.status === "invalid") return { status: "invalid" };

  const proposal: WorkspaceGrantRevokeProposal = {
    spaceId: p.spaceId,
    ownerActorId: p.ownerActorId,
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    grantId: p.grantId.trim(),
    expectedGrantVersion: p.expectedGrantVersion,
    canonicalMountRoot: p.canonicalMountRoot,
    term: termCheck.term,
    authorityEpoch: p.authorityEpoch,
    mandateFingerprint: p.mandateFingerprint,
    proposalDigestSha256: p.proposalDigestSha256,
  };
  return termCheck.status === "expired" ? { status: "expired", proposal } : { status: "valid", proposal };
}

/** Fail-closed C3 confirmation fiber evaluator (mutually exclusive with C2 grantProposal & ordinary confirmation). */
export function evaluateC3GrantRevokeFiber(params: {
  conversationInline: boolean;
  spaceId: string;
  fiberId: string;
  fiber: S2FiberReadSummary | null | undefined;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  nowMs?: number;
}): { proposal: WorkspaceGrantRevokeProposal; proposalStatus: "valid" | "expired" } | null {
  const { conversationInline, spaceId, fiberId, fiber, bootstrap, spaceSnapshot, nowMs = Date.now() } = params;
  if (!conversationInline || !fiber || !spaceId || !fiberId) return null;
  if (fiber.fiberId !== fiberId || fiber.spaceId !== spaceId) return null;
  if (fiber.kind !== "confirmation" || fiber.batchId !== null) return null;
  if (fiber.grantProposal != null) return null;
  if (fiber.explicitOnceEligible === false) return null;
  if (fiber.ownership) {
    if (fiber.ownership.ownerSpaceId !== spaceId) return null;
    if (fiber.ownership.ownerBotId !== null || !fiber.ownership.runId?.trim()) return null;
  }

  const check = validateWorkspaceGrantRevokeProposal(
    fiber.grantRevokeProposal,
    {
      spaceId,
      canonicalMountRoot: fiber.targetMountRoot ?? undefined,
      authorityEpoch: fiber.authorityEpoch,
      mandateFingerprint: fiber.mandateFingerprint,
      bootstrap,
      spaceSnapshot,
    },
    nowMs,
  );
  if (check.status !== "valid" && check.status !== "expired") return null;
  return { proposal: check.proposal, proposalStatus: check.status };
}

export function describeGrantRevokeOutcomeCopy(params: {
  requestedRevokeDecision?: boolean;
  grantRevokeOutcome?: WorkspaceGrantRevokeOutcome | null;
}): { tone: "green" | "amber" | "red" | "neutral"; text: string } | null {
  const { requestedRevokeDecision, grantRevokeOutcome } = params;
  if (grantRevokeOutcome?.status === "revoked") {
    const extraParts: string[] = [];
    if (grantRevokeOutcome.abortedRunCount && grantRevokeOutcome.abortedRunCount > 0) {
      extraParts.push(`已中止 ${grantRevokeOutcome.abortedRunCount} 个在跑任务`);
    }
    if (grantRevokeOutcome.staledFiberIds && grantRevokeOutcome.staledFiberIds.length > 0) {
      extraParts.push(`已关闭 ${grantRevokeOutcome.staledFiberIds.length} 个关联待确认项`);
    }
    const extra = extraParts.length > 0 ? `；${extraParts.join("，")}` : "";
    return {
      tone: "green",
      text: `已收回该目录后续持续托付${extra}。已保存的本地文件完好保留，未删除也未自动撤回；之后改动前会重新请你确认。`,
    };
  }
  if (grantRevokeOutcome?.status === "already_revoked") {
    return {
      tone: "neutral",
      text: "该目录持续托付此前已收回，后续改动均须重新请你确认（已保存的本地文件保留）。",
    };
  }
  if (grantRevokeOutcome?.status === "failed") {
    const reason = redactAllSecrets(grantRevokeOutcome.reason).cleaned;
    return {
      tone: "red",
      text: `收回目录持续托付未生效（${reason}），原权限状态可能未变更，系统不会自动重试。`,
    };
  }
  if (requestedRevokeDecision) {
    return {
      tone: "amber",
      text: "服务端未返回撤权生效结果，请核对当前目录授权状态，勿重复提交。",
    };
  }
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDeadline(expiresAtMs: number): string {
  const d = new Date(expiresAtMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatGrantTermShort(term: WorkspaceGrantTerm): string {
  return term.kind === "until_revoked" ? "持续有效，直到你撤销" : `限时有效至 ${formatDeadline(term.expiresAtMs)}`;
}

export function formatGrantTermDetail(term: WorkspaceGrantTerm): string {
  return term.kind === "until_revoked"
    ? "持续有效，直到你撤销（仍受短期执行凭证、预算与实时撤权约束）"
    : `限时有效至 ${formatDeadline(term.expiresAtMs)}（到期自动暂停并重新确认，随时可撤权）`;
}

export function formatExecutorAndBudgetCopy(spend?: SpendSummaryResponse | null): string {
  const budget = spend?.budget;
  if (
    budget &&
    typeof budget.perTaskLimitUsd === "number" &&
    Number.isFinite(budget.perTaskLimitUsd) &&
    typeof budget.dailyLimitUsd === "number" &&
    Number.isFinite(budget.dailyLimitUsd)
  ) {
    return `仅限 Silan 主智能体（不含其他协作者）；沿用当前运行预算上限（单次 $${budget.perTaskLimitUsd} / 日上限 $${budget.dailyLimitUsd}，耗尽即停）`;
  }
  return "仅限 Silan 主智能体（不含其他协作者）；沿用当前运行预算上限（耗尽即停）";
}

export function describeGrantOutcomeCopy(params: {
  kind: "c1" | "c2";
  requestedGrantDecision?: boolean;
  grantOutcome?: WorkspaceGrantOutcome | null;
}): { tone: "green" | "amber" | "red"; text: string } | null {
  const { kind, requestedGrantDecision, grantOutcome } = params;
  if (grantOutcome?.status === "created") {
    const termLabel = formatGrantTermShort(grantOutcome.term);
    return {
      tone: "green",
      text:
        kind === "c1"
          ? `本轮改动已应用，并已开启该目录持续托付（${termLabel}）。`
          : `已开启该目录持续托付（${termLabel}），后续范围内常规修改将直接推进。`,
    };
  }
  if (grantOutcome?.status === "failed") {
    const reason = redactAllSecrets(grantOutcome.reason).cleaned;
    return {
      tone: "red",
      text:
        kind === "c1"
          ? `本轮改动已应用，但持续托付未生效（${reason}）。本次仅按单次处理，系统不会自动重试。`
          : `持续托付未生效（${reason}），原目录保持仅可读，系统不会自动重试。`,
    };
  }
  if (requestedGrantDecision) {
    return {
      tone: "amber",
      text:
        kind === "c1"
          ? "本轮改动已应用，但服务端未确认持续托付是否生效，请核对当前授权状态，勿重复提交。"
          : "服务端未返回持续托付生效结果，请核对当前授权状态，勿重复提交。",
    };
  }
  return null;
}

export const GRANT_HARD_BOUNDARY_COPY =
  "跨目录或笔记修改、对外发信与不可逆承诺、付款或提高预算仍须你本人确认";

/** Pure check: does a staged batch carry a server-verified standing grant proposal (C1)? */
export function hasValidBatchGrantProposal(params: {
  spaceId: string;
  manifest: BatchCoEditManifest | null | undefined;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  nowMs?: number;
}): boolean {
  const { spaceId, manifest, bootstrap, spaceSnapshot, nowMs = Date.now() } = params;
  if (!manifest || manifest.status !== "staged" || !manifest.grantProposal) return false;
  if (!isEligibleOnceInlineBatch({ conversationInline: true, spaceId, manifest, bootstrap, spaceSnapshot })) return false;
  const check = validateWorkspaceGrantProposal(
    manifest.grantProposal,
    {
      spaceId: manifest.spaceId,
      ownerActorId: manifest.actorId,
      canonicalMountRoot: manifest.targetScope,
      authorityEpoch: manifest.authorityEpoch,
      mandateFingerprint: manifest.mandateFingerprint,
      bootstrap,
      spaceSnapshot,
    },
    nowMs,
  );
  return check.status === "valid" || check.status === "expired";
}

export function describeBatchCardStatus(
  status: string | null | undefined,
  fallback: { label: string; tone: "accent" | "amber" | "green" | "red" | "neutral" },
): { label: string; tone: "accent" | "amber" | "green" | "red" | "neutral" } {
  if (status === "undone") return { label: "已撤回", tone: "neutral" };
  if (status === "undo_partial_conflict") return { label: "撤回部分冲突", tone: "amber" };
  return fallback;
}

export function resolveBatchGrantLookup(params: {
  useOnceInline: boolean;
  manifest: BatchCoEditManifest | null | undefined;
  settledStatus: BatchCoEditManifest["status"] | null | undefined;
  inSessionCreatedGrantId?: string | null;
  hasInSessionDecision: boolean;
  expectedFiberId?: string | null;
  disabled: boolean;
}): {
  targetGrantId: string | null;
  sourceFiberId: string | null;
  sourceBatchId: string | null;
  proposalDigestSha256: string | null;
  canonicalMountRoot: string | null;
  enabled: boolean;
} {
  const { useOnceInline, manifest, settledStatus, inSessionCreatedGrantId, hasInSessionDecision, expectedFiberId, disabled } = params;
  const targetGrantId = inSessionCreatedGrantId?.trim() || manifest?.grantId?.trim() || null;
  const isExecutedSettled =
    settledStatus === "committed" || settledStatus === "undone" || settledStatus === "undo_partial_conflict";
  // After reload (`!hasInSessionDecision`), a C1 batch with `grantProposal` has `manifest.grantId == null`;
  // verify against `/grants` strictly by exact source fiber/batch ID (never widens pure Path B batches).
  const needsProvenance = Boolean(
    !targetGrantId &&
      !hasInSessionDecision &&
      isExecutedSettled &&
      manifest?.grantProposal &&
      (manifest.batchId?.trim() || manifest.fiberId?.trim() || expectedFiberId?.trim()),
  );
  const rawDigest = manifest?.grantProposal?.proposalDigestSha256;
  return {
    targetGrantId,
    sourceFiberId: needsProvenance ? (manifest?.fiberId ?? expectedFiberId ?? null) : null,
    sourceBatchId: needsProvenance ? (manifest?.batchId ?? null) : null,
    proposalDigestSha256: needsProvenance && typeof rawDigest === "string" ? rawDigest : null,
    canonicalMountRoot: manifest?.targetScope ?? null,
    enabled: Boolean(useOnceInline && manifest && isExecutedSettled && (targetGrantId || needsProvenance) && !disabled),
  };
}

export type ResolvedCardGrantState =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "active"; grant: WorkspaceGrant }
  | { kind: "revoked"; grant: WorkspaceGrant }
  | { kind: "expired"; grant: WorkspaceGrant }
  | { kind: "gone" };

/**
 * Pure fail-closed resolution of a card's standing directory grant against live `GET /api/spaces/:id/grants`.
 * Verifies space, explicit_default_b mode, owner human identity, personal active space, mounted folders,
 * exact grant/source-fiber/source-batch provenance (never path-only), explicit term validity, and live revoked/expired state.
 */
export function resolveActiveGrantForCard(params: {
  spaceId: string;
  targetGrantId?: string | null;
  sourceFiberId?: string | null;
  sourceBatchId?: string | null;
  proposalDigestSha256?: string | null;
  canonicalMountRoot?: string | null;
  grantsResponse?: ListWorkspaceGrantsResponse | null;
  grantsLoading?: boolean;
  grantsError?: unknown;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  nowMs?: number;
}): ResolvedCardGrantState {
  const {
    spaceId,
    targetGrantId,
    sourceFiberId,
    sourceBatchId,
    proposalDigestSha256,
    canonicalMountRoot,
    grantsResponse,
    grantsLoading = false,
    grantsError = null,
    bootstrap,
    spaceSnapshot,
    nowMs = Date.now(),
  } = params;
  const cleanGrantId = targetGrantId?.trim() || null;
  const cleanFiberId = sourceFiberId?.trim() || null;
  const cleanBatchId = sourceBatchId?.trim() || null;
  const cleanDigest = proposalDigestSha256?.trim().toLowerCase() || null;
  if (!spaceId || (!cleanGrantId && !cleanFiberId && !cleanBatchId)) return { kind: "none" };

  if (!isOwnerSessionAndPersonalSpaceValid({ spaceId, bootstrap, spaceSnapshot })) {
    return { kind: "unavailable" };
  }
  if (grantsError) return { kind: "unavailable" };
  if (!grantsResponse) return grantsLoading ? { kind: "loading" } : { kind: "unavailable" };
  if (grantsResponse.spaceId !== spaceId || grantsResponse.authorizationMode !== "explicit_default_b") {
    return { kind: "unavailable" };
  }

  const normalizedRoot = canonicalMountRoot ? normalizeFolderPath(canonicalMountRoot) : null;
  let matched: WorkspaceGrant | null = null;
  if (cleanGrantId) {
    matched = grantsResponse.grants.find((g) => g.id === cleanGrantId) ?? null;
  } else {
    const candidates = grantsResponse.grants.filter((g) => {
      if (normalizedRoot && normalizeFolderPath(g.canonicalMountRoot) !== normalizedRoot) return false;
      if (cleanDigest && g.proposalDigestSha256 && g.proposalDigestSha256.toLowerCase() !== cleanDigest) return false;
      const gBatch = g.sourceBatchId?.trim() || null;
      const gFiber = g.sourceFiberId?.trim() || null;
      const batchMatch = Boolean(cleanBatchId && gBatch && gBatch === cleanBatchId);
      const fiberMatch = Boolean(cleanFiberId && gFiber && gFiber === cleanFiberId);
      if (!batchMatch && !fiberMatch) return false;
      if (cleanBatchId && gBatch && gBatch !== cleanBatchId) return false;
      if (cleanFiberId && gFiber && gFiber !== cleanFiberId) return false;
      return true;
    });
    if (candidates.length > 1) return { kind: "unavailable" };
    matched = candidates[0] ?? null;
    if (!matched) {
      // If a same-directory grant lacks source provenance IDs, fail closed to `unavailable` (never guess by path).
      const hasUnlinkedSameRoot = grantsResponse.grants.some(
        (g) => (!normalizedRoot || normalizeFolderPath(g.canonicalMountRoot) === normalizedRoot) && !g.sourceBatchId?.trim() && !g.sourceFiberId?.trim(),
      );
      if (hasUnlinkedSameRoot) return { kind: "unavailable" };
    }
  }

  if (!matched) return { kind: "gone" };
  if (matched.spaceId !== spaceId || matched.actorScope !== "silan:brain" || matched.actionClass !== "s2.files_patch_batch") {
    return { kind: "unavailable" };
  }
  if (normalizedRoot && normalizeFolderPath(matched.canonicalMountRoot) !== normalizedRoot) {
    return { kind: "unavailable" };
  }
  if (!isOwnerSessionAndPersonalSpaceValid({ spaceId, actorId: matched.ownerActorId, bootstrap, spaceSnapshot })) {
    return { kind: "unavailable" };
  }
  if (matched.status === "revoked") return { kind: "revoked", grant: matched };

  const termCheck = validateWorkspaceGrantTerm(matched.term, nowMs);
  if (termCheck.status === "invalid") return { kind: "unavailable" };
  if (matched.status === "expired" || termCheck.status === "expired") {
    return { kind: "expired", grant: matched };
  }

  // If space snapshot / bootstrap shows zero mounted folders, never expose an active grant button.
  const cachedSpace =
    (spaceSnapshot?.space?.id === spaceId ? spaceSnapshot.space : null) ??
    (bootstrap?.activeSpaceSnapshot?.space?.id === spaceId ? bootstrap.activeSpaceSnapshot.space : null) ??
    bootstrap?.spaces?.find((s) => s.id === spaceId) ??
    null;
  if (cachedSpace && cachedSpace.mountedFolders.length === 0) {
    return { kind: "unavailable" };
  }

  return { kind: "active", grant: matched };
}
