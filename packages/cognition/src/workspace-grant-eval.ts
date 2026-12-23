import crypto from "node:crypto";
import { S2_MAX_COEDIT_TARGETS } from "../../contracts/src/index.ts";
import {
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WorkspaceGrantMountRootSchema,
  WorkspaceGrantOwnerActorIdSchema,
  WorkspaceGrantRequestedTermSchema,
  WorkspaceGrantTermSchema,
  type WorkspaceGrant,
  type WorkspaceGrantDurationKind,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRef,
  type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantTerm,
} from "../../contracts/src/v055-workspace-grants.ts";

/** Hard ceiling for short-lived execution CapTokens (10 min); `until_revoked` MUST NEVER mint permanent Caps. */
export const WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS = 10 * 60_000;

export function isVerifiedOwnerHumanActorId(actorId: unknown): actorId is string {
  return typeof actorId === "string" && WorkspaceGrantOwnerActorIdSchema.safeParse(actorId).success;
}

export type WorkspaceGrantTermFailureReason =
  | "invalid_clock"
  | "clock_rollback"
  | "invalid_grant_term"
  | "grant_expired";

export type ResolveWorkspaceGrantTermResult =
  | { readonly ok: true; readonly term: WorkspaceGrantTerm }
  | { readonly ok: false; readonly reason: "invalid_clock" | "invalid_grant_term" };

/**
 * Resolves explicit standing grant duration into `WorkspaceGrantTerm`:
 * - Explicit finite deadline (`explicitFiniteExpiresAtMs`) always takes precedence over `until_revoked`.
 * - Missing/undefined/null/`0`/negative/sentinel inputs fail closed and never coerce to `until_revoked`.
 */
export function resolveWorkspaceGrantTerm(input: {
  readonly requestedTerm: unknown;
  readonly explicitFiniteExpiresAtMs?: number | null;
  readonly nowMs: number;
}): ResolveWorkspaceGrantTermResult {
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) {
    return { ok: false, reason: "invalid_clock" };
  }
  if (input.explicitFiniteExpiresAtMs !== undefined && input.explicitFiniteExpiresAtMs !== null) {
    const parsedFinite = WorkspaceGrantTermSchema.safeParse({
      kind: "finite",
      expiresAtMs: input.explicitFiniteExpiresAtMs,
    });
    if (!parsedFinite.success || parsedFinite.data.kind !== "finite" || parsedFinite.data.expiresAtMs <= input.nowMs) {
      return { ok: false, reason: "invalid_grant_term" };
    }
    return { ok: true, term: parsedFinite.data };
  }

  const parsedReq = WorkspaceGrantRequestedTermSchema.safeParse(input.requestedTerm);
  if (!parsedReq.success) {
    return { ok: false, reason: "invalid_grant_term" };
  }
  if (parsedReq.data.kind === "until_revoked") {
    return { ok: true, term: { kind: "until_revoked" } };
  }
  const expiresAtMs = input.nowMs + parsedReq.data.durationMs;
  if (
    !Number.isSafeInteger(expiresAtMs) ||
    expiresAtMs <= input.nowMs ||
    expiresAtMs > WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS
  ) {
    return { ok: false, reason: "invalid_grant_term" };
  }
  return { ok: true, term: { kind: "finite", expiresAtMs } };
}

export type WorkspaceGrantTermValidationResult =
  | { readonly ok: true; readonly term: { readonly kind: "until_revoked" }; readonly remainingMs: null }
  | { readonly ok: true; readonly term: { readonly kind: "finite"; readonly expiresAtMs: number }; readonly remainingMs: number }
  | { readonly ok: false; readonly reason: WorkspaceGrantTermFailureReason };

/** Pure fail-closed validation of `grant.term` against `nowMs` (rejects missing/corrupt terms, rollback, and expiry). */
export function validateWorkspaceGrantTerm(
  grant: Pick<WorkspaceGrant, "term" | "grantedAtMs">,
  nowMs: number,
): WorkspaceGrantTermValidationResult {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    return { ok: false, reason: "invalid_clock" };
  }
  if (typeof grant.grantedAtMs !== "number" || !Number.isSafeInteger(grant.grantedAtMs) || grant.grantedAtMs < 0) {
    return { ok: false, reason: "invalid_grant_term" };
  }
  if (nowMs < grant.grantedAtMs) {
    return { ok: false, reason: "clock_rollback" };
  }
  const parsed = WorkspaceGrantTermSchema.safeParse(grant.term);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_grant_term" };
  }
  if (parsed.data.kind === "until_revoked") {
    return { ok: true, term: parsed.data, remainingMs: null };
  }
  if (parsed.data.expiresAtMs <= grant.grantedAtMs) {
    return { ok: false, reason: "invalid_grant_term" };
  }
  const remainingMs = parsed.data.expiresAtMs - nowMs;
  if (remainingMs <= 0) {
    return { ok: false, reason: "grant_expired" };
  }
  return { ok: true, term: parsed.data, remainingMs };
}

export type ComputeShortLivedBatchCapTtlResult =
  | {
      readonly ok: true;
      readonly ttlMs: number;
      readonly strictMaxTtlMs: number;
      readonly maxExpiresAtMs: number | null;
      readonly durationKind: WorkspaceGrantDurationKind;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "grant_revoked"
        | "grant_expired"
        | "grant_not_active"
        | WorkspaceGrantTermFailureReason
        | "cap_expired"
        | "invalid_cap_ceiling";
    };

/**
 * Computes strictly short-lived batch write Cap bounds (`strictMaxTtlMs` / `maxExpiresAtMs` for `mintSpaceS2Cap`).
 * `until_revoked` remains capped at `<= 10 min` (never permanent); `finite` attenuates to `expiresAtMs`.
 */
export function computeShortLivedBatchCapTtlMs(input: {
  readonly grant: Pick<WorkspaceGrant, "status" | "term" | "grantedAtMs">;
  readonly nowMs: number;
  readonly baseCapRemainingMs: number;
  readonly maxCapTtlMs?: number;
}): ComputeShortLivedBatchCapTtlResult {
  if (input.grant.status === "revoked") return { ok: false, reason: "grant_revoked" };
  if (input.grant.status === "expired") return { ok: false, reason: "grant_expired" };
  if (input.grant.status !== "active") return { ok: false, reason: "grant_not_active" };

  const valid = validateWorkspaceGrantTerm(input.grant, input.nowMs);
  if (!valid.ok) return { ok: false, reason: valid.reason };

  if (typeof input.baseCapRemainingMs !== "number" || !Number.isFinite(input.baseCapRemainingMs)) {
    return { ok: false, reason: "cap_expired" };
  }
  const baseRemaining = Math.floor(input.baseCapRemainingMs);
  if (baseRemaining <= 0) return { ok: false, reason: "cap_expired" };

  let ceiling = WORKSPACE_GRANT_MAX_SHORT_LIVED_CAP_TTL_MS;
  if (input.maxCapTtlMs !== undefined) {
    if (typeof input.maxCapTtlMs !== "number" || !Number.isFinite(input.maxCapTtlMs) || Math.floor(input.maxCapTtlMs) < 1) {
      return { ok: false, reason: "invalid_cap_ceiling" };
    }
    ceiling = Math.min(ceiling, Math.floor(input.maxCapTtlMs));
  }

  if (valid.term.kind === "until_revoked" || valid.remainingMs === null) {
    const ttlMs = Math.max(1, Math.min(baseRemaining, ceiling));
    return { ok: true, ttlMs, strictMaxTtlMs: ttlMs, maxExpiresAtMs: null, durationKind: "until_revoked" };
  }
  const ttlMs = Math.max(1, Math.min(baseRemaining, ceiling, valid.remainingMs));
  return {
    ok: true,
    ttlMs,
    strictMaxTtlMs: ttlMs,
    maxExpiresAtMs: valid.term.expiresAtMs,
    durationKind: "finite",
  };
}

export type WorkspaceGrantProposalDigestInput = Omit<WorkspaceGrantProposal, "proposalDigestSha256">;

/** Deterministic SHA-256 digest binding server-derived proposal scope, term, epoch, and mandate fingerprint. */
export function computeWorkspaceGrantProposalDigest(proposal: WorkspaceGrantProposalDigestInput): string {
  const canonical = {
    version: 1,
    spaceId: proposal.spaceId,
    ownerActorId: proposal.ownerActorId,
    actorScope: proposal.actorScope,
    actionClass: proposal.actionClass,
    effectClass: proposal.effectClass,
    canonicalMountRoot: proposal.canonicalMountRoot,
    durationKind: proposal.term.kind,
    expiresAtMs: proposal.term.kind === "finite" ? proposal.term.expiresAtMs : null,
    authorityEpoch: proposal.authorityEpoch,
    mandateFingerprint: proposal.mandateFingerprint,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export type WorkspaceGrantRevokeProposalDigestInput = Omit<WorkspaceGrantRevokeProposal, "proposalDigestSha256">;

/** Deterministic SHA-256 digest binding server-derived C3 revoke proposal scope, grantId, version, term, epoch, and mandate. */
export function computeWorkspaceGrantRevokeProposalDigest(
  proposal: WorkspaceGrantRevokeProposalDigestInput,
): string {
  const canonical = {
    version: 1,
    mode: "revoke",
    spaceId: proposal.spaceId,
    ownerActorId: proposal.ownerActorId,
    actorScope: proposal.actorScope,
    actionClass: proposal.actionClass,
    effectClass: proposal.effectClass,
    grantId: proposal.grantId,
    expectedGrantVersion: proposal.expectedGrantVersion,
    canonicalMountRoot: proposal.canonicalMountRoot,
    durationKind: proposal.term.kind,
    expiresAtMs: proposal.term.kind === "finite" ? proposal.term.expiresAtMs : null,
    authorityEpoch: proposal.authorityEpoch,
    mandateFingerprint: proposal.mandateFingerprint,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export type WorkspaceGrantGrantCheckFailureReason =
  | "grant_store_disabled"
  | "grant_not_found"
  | "invalid_grant_record"
  | "grant_id_mismatch"
  | "grant_revoked"
  | "grant_expired"
  | "grant_not_active"
  | "grant_version_mismatch"
  | "grant_space_mismatch"
  | "grant_owner_mismatch"
  | "grant_actor_mismatch"
  | "grant_action_mismatch"
  | "grant_directory_mismatch"
  | "authority_epoch_changed"
  | "mandate_fingerprint_changed"
  | "clock_trapped"
  | WorkspaceGrantTermFailureReason;

export type WorkspaceGrantDenyReason =
  | "authorization_mode_disabled"
  | "compartment_shredded"
  | "space_not_personal"
  | "space_not_active"
  | "caller_not_unrestricted_human"
  | "caller_identity_invalid"
  | "actor_not_main_agent"
  | "ineligible_action_class"
  | "ineligible_effect_class"
  | "budget_exhausted"
  | "ineligible_batch"
  | "force_ask"
  | "mixed_or_note_batch"
  | "empty_file_batch"
  | "targets_limit_exceeded"
  | "oversize_batch"
  | "not_single_canonical_directory"
  | "no_active_grant"
  | WorkspaceGrantGrantCheckFailureReason;

type CheckedActiveGrant =
  | {
      readonly ok: true;
      readonly grantId: string;
      readonly grantVersion: number;
      readonly term: WorkspaceGrantTerm;
      readonly remainingMs: number | null;
    }
  | { readonly ok: false; readonly reason: WorkspaceGrantGrantCheckFailureReason };

/** Single shared grant binding, status, version, authority, and term validator (zero cross-function duplication). */
function checkActiveGrantBindings(params: {
  readonly grant: WorkspaceGrant | null | undefined;
  readonly expectedRef?: WorkspaceGrantRef;
  readonly expectedSpaceId: string;
  readonly expectedCompartmentId?: string;
  readonly expectedOwnerActorId?: string;
  readonly expectedCanonicalMountRoot?: string;
  readonly currentAuthorityEpoch?: number;
  readonly currentMandateFingerprint?: string;
  readonly clockTrapped?: boolean;
  readonly nowMs: number;
}): CheckedActiveGrant {
  if (params.clockTrapped === true) return { ok: false, reason: "clock_trapped" };
  const { grant, expectedRef } = params;
  if (!grant) return { ok: false, reason: "grant_not_found" };
  if (typeof grant.id !== "string" || grant.id.trim().length === 0 || !Number.isInteger(grant.grantVersion) || grant.grantVersion < 1) {
    return { ok: false, reason: "invalid_grant_record" };
  }
  if (expectedRef && grant.id !== expectedRef.grantId) return { ok: false, reason: "grant_id_mismatch" };
  if (grant.status === "revoked") return { ok: false, reason: "grant_revoked" };
  if (grant.status === "expired") return { ok: false, reason: "grant_expired" };
  if (grant.status !== "active") return { ok: false, reason: "grant_not_active" };
  if (expectedRef && (!Number.isInteger(expectedRef.grantVersion) || grant.grantVersion !== expectedRef.grantVersion)) {
    return { ok: false, reason: "grant_version_mismatch" };
  }
  if (grant.spaceId !== params.expectedSpaceId || (params.expectedCompartmentId !== undefined && grant.compartmentId !== params.expectedCompartmentId)) {
    return { ok: false, reason: "grant_space_mismatch" };
  }
  if (!isVerifiedOwnerHumanActorId(grant.ownerActorId) || (params.expectedOwnerActorId !== undefined && grant.ownerActorId !== params.expectedOwnerActorId)) {
    return { ok: false, reason: "grant_owner_mismatch" };
  }
  if (grant.actorScope !== WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE) return { ok: false, reason: "grant_actor_mismatch" };
  if (grant.actionClass !== WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS || grant.effectClass !== WORKSPACE_GRANT_EFFECT_CLASS) {
    return { ok: false, reason: "grant_action_mismatch" };
  }
  if (params.expectedCanonicalMountRoot !== undefined && grant.canonicalMountRoot !== params.expectedCanonicalMountRoot) {
    return { ok: false, reason: "grant_directory_mismatch" };
  }
  if (params.currentAuthorityEpoch !== undefined && grant.authorityEpoch !== params.currentAuthorityEpoch) {
    return { ok: false, reason: "authority_epoch_changed" };
  }
  if (params.currentMandateFingerprint !== undefined && grant.mandateFingerprint !== params.currentMandateFingerprint) {
    return { ok: false, reason: "mandate_fingerprint_changed" };
  }

  const valid = validateWorkspaceGrantTerm(grant, params.nowMs);
  if (!valid.ok) return { ok: false, reason: valid.reason };
  return {
    ok: true,
    grantId: grant.id,
    grantVersion: grant.grantVersion,
    term: valid.term,
    remainingMs: valid.remainingMs,
  };
}

export interface EvaluateWorkspaceGrantInput {
  readonly authorizationMode: string;
  readonly isUnrestrictedHuman: boolean;
  readonly callerActorId: string;
  readonly batchActorId: string;
  readonly actorScope: string;
  readonly botId: string | null;
  readonly botCompartmentId?: string | null;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly spaceKind: string;
  readonly spaceStatus: string;
  readonly spaceLifecycleState: string;
  readonly spaceArchivedAtMs: number | null;
  readonly compartmentShredded?: boolean;
  readonly clockTrapped?: boolean;
  readonly actionClass: string;
  readonly effectClass: string;
  readonly filesCount: number;
  readonly notesCount: number;
  readonly mountRootCount: number;
  /** Single canonical mount root pre-resolved by daemon PathGuard; exact string match only (zero path IO). */
  readonly canonicalMountRoot: string | null;
  readonly maxTargets?: number;
  readonly hasOversize: boolean;
  readonly forceAsk?: boolean;
  readonly ineligibleReason?: string;
  readonly budgetExhausted?: boolean;
  readonly currentAuthorityEpoch: number;
  readonly currentMandateFingerprint: string;
  readonly nowMs: number;
  readonly grant: WorkspaceGrant | null;
}

export type WorkspaceGrantEvaluation =
  | {
      readonly decision: "AUTO_EXECUTE";
      readonly eligible: true;
      readonly reason: "active_grant_until_revoked" | "active_grant_within_term";
      readonly grantId: string;
      readonly grantVersion: number;
      readonly term: WorkspaceGrantTerm;
      readonly remainingMs: number | null;
    }
  | {
      readonly decision: "ASK";
      readonly eligible: boolean;
      readonly reason: WorkspaceGrantDenyReason;
      readonly detail?: string;
      readonly grantId?: string;
    };

/**
 * Pure A3-1 S2 evaluator (zero FS/IO, zero ports imports).
 * Auto-executes ONLY for `explicit_default_b` + active personal Space + verified unrestricted owner human +
 * main agent `silan:brain` + single-directory pure-file reversible batch within ceilings + valid active grant.
 */
export function evaluateWorkspaceGrant(input: EvaluateWorkspaceGrantInput): WorkspaceGrantEvaluation {
  if (input.authorizationMode !== "explicit_default_b") return { decision: "ASK", eligible: false, reason: "authorization_mode_disabled" };
  if (input.compartmentShredded === true) return { decision: "ASK", eligible: false, reason: "compartment_shredded" };
  if (input.clockTrapped === true) return { decision: "ASK", eligible: false, reason: "clock_trapped" };
  if (input.spaceKind !== "personal") return { decision: "ASK", eligible: false, reason: "space_not_personal" };
  if (input.spaceStatus !== "active" || input.spaceLifecycleState !== "active" || input.spaceArchivedAtMs !== null) {
    return { decision: "ASK", eligible: false, reason: "space_not_active" };
  }
  if (!input.isUnrestrictedHuman) return { decision: "ASK", eligible: false, reason: "caller_not_unrestricted_human" };
  if (!isVerifiedOwnerHumanActorId(input.callerActorId) || input.batchActorId !== input.callerActorId) {
    return { decision: "ASK", eligible: false, reason: "caller_identity_invalid" };
  }
  if (input.botId !== null || (input.botCompartmentId !== undefined && input.botCompartmentId !== null) || input.actorScope !== WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE) {
    return { decision: "ASK", eligible: false, reason: "actor_not_main_agent" };
  }
  if (input.actionClass !== WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS) return { decision: "ASK", eligible: false, reason: "ineligible_action_class" };
  if (input.effectClass !== WORKSPACE_GRANT_EFFECT_CLASS) return { decision: "ASK", eligible: false, reason: "ineligible_effect_class" };
  if (input.budgetExhausted === true) return { decision: "ASK", eligible: false, reason: "budget_exhausted" };
  if (input.ineligibleReason) return { decision: "ASK", eligible: false, reason: "ineligible_batch", detail: input.ineligibleReason };
  if (input.forceAsk === true) return { decision: "ASK", eligible: false, reason: "force_ask" };
  if (!Number.isInteger(input.notesCount) || input.notesCount !== 0) return { decision: "ASK", eligible: false, reason: "mixed_or_note_batch" };
  if (!Number.isInteger(input.filesCount) || input.filesCount < 1) return { decision: "ASK", eligible: false, reason: "empty_file_batch" };
  const maxTargets = Math.min(S2_MAX_COEDIT_TARGETS, Math.max(1, Math.floor(input.maxTargets ?? S2_MAX_COEDIT_TARGETS)));
  if (input.filesCount > maxTargets) return { decision: "ASK", eligible: false, reason: "targets_limit_exceeded" };
  if (input.hasOversize) return { decision: "ASK", eligible: false, reason: "oversize_batch" };
  if (
    input.mountRootCount !== 1 ||
    typeof input.canonicalMountRoot !== "string" ||
    !WorkspaceGrantMountRootSchema.safeParse(input.canonicalMountRoot).success
  ) {
    return { decision: "ASK", eligible: false, reason: "not_single_canonical_directory" };
  }
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) return { decision: "ASK", eligible: false, reason: "invalid_clock" };
  if (!input.grant) return { decision: "ASK", eligible: true, reason: "no_active_grant" };

  const checked = checkActiveGrantBindings({
    grant: input.grant,
    expectedSpaceId: input.spaceId,
    expectedCompartmentId: input.compartmentId,
    expectedOwnerActorId: input.callerActorId,
    expectedCanonicalMountRoot: input.canonicalMountRoot,
    currentAuthorityEpoch: input.currentAuthorityEpoch,
    currentMandateFingerprint: input.currentMandateFingerprint,
    clockTrapped: input.clockTrapped,
    nowMs: input.nowMs,
  });
  if (!checked.ok) {
    return { decision: "ASK", eligible: true, reason: checked.reason, grantId: input.grant.id };
  }
  return {
    decision: "AUTO_EXECUTE",
    eligible: true,
    reason: checked.term.kind === "until_revoked" ? "active_grant_until_revoked" : "active_grant_within_term",
    grantId: checked.grantId,
    grantVersion: checked.grantVersion,
    term: checked.term,
    remainingMs: checked.remainingMs,
  };
}

export interface EvaluateLiveWorkspaceGrantRefInput {
  readonly grant: WorkspaceGrant | null | undefined;
  readonly expectedRef: WorkspaceGrantRef;
  readonly expectedSpaceId: string;
  readonly expectedCompartmentId?: string;
  readonly expectedOwnerActorId?: string;
  readonly expectedCanonicalMountRoot?: string;
  readonly currentAuthorityEpoch?: number;
  readonly currentMandateFingerprint?: string;
  readonly clockTrapped?: boolean;
  readonly nowMs: number;
}

export type WorkspaceGrantLiveCheckResult = CheckedActiveGrant;

/** Pure per-file / per-step live `(grantId, grantVersion)` and `term` verification. */
export function evaluateLiveWorkspaceGrantRef(input: EvaluateLiveWorkspaceGrantRefInput): WorkspaceGrantLiveCheckResult {
  return checkActiveGrantBindings(input);
}
