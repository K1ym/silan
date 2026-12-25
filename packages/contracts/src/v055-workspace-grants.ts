import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

/**
 * A3-1 single-directory standing grant constants.
 * No production default duration is hardcoded; callers must pass explicit `WorkspaceGrantTerm`
 * (`{ kind: "until_revoked" }` or `{ kind: "finite", expiresAtMs }`).
 */
export const WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE = "silan:brain" as const;
export const WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS = "s2.files_patch_batch" as const;
export const WORKSPACE_GRANT_EFFECT_CLASS = "reversible" as const;
export const WORKSPACE_GRANT_DURATION_KINDS = ["until_revoked", "finite"] as const;
export const WORKSPACE_GRANT_STATUSES = ["active", "revoked", "expired"] as const;
export const WORKSPACE_GRANT_EVENT_TYPES = ["workspace_grant.created", "workspace_grant.revoked"] as const;

/** Upper bound (`9999-12-31T23:59:59.999Z`) rejecting sentinel huge integers such as `Number.MAX_SAFE_INTEGER`. */
export const WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS = 253_402_300_799_999;

export const WorkspaceGrantDurationKindSchema = z.enum(WORKSPACE_GRANT_DURATION_KINDS);
export type WorkspaceGrantDurationKind = z.infer<typeof WorkspaceGrantDurationKindSchema>;

export const WorkspaceGrantStatusSchema = z.enum(WORKSPACE_GRANT_STATUSES);
export type WorkspaceGrantStatus = z.infer<typeof WorkspaceGrantStatusSchema>;

/** Verified, non-anonymous human owner actor id (`human:<principal>`). */
export const WorkspaceGrantOwnerActorIdSchema = IdSchema.refine(
  (v) =>
    v.startsWith("human:") &&
    v.length > "human:".length &&
    v !== "human:anonymous" &&
    v !== "human:unknown" &&
    v.slice("human:".length).trim().length > 0,
  "ownerActorId must be a verified non-anonymous human actor id ('human:<principal>')",
);
export type WorkspaceGrantOwnerActorId = z.infer<typeof WorkspaceGrantOwnerActorIdSchema>;

/** Pure string contract for a single canonical mounted directory root (zero path IO; resolved by daemon PathGuard). */
export const WorkspaceGrantMountRootSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((p) => !CONTROL_CHAR_RX.test(p), "Canonical mount root must not contain control characters")
  .refine((p) => !p.includes("*"), "Canonical mount root must not contain wildcard '*'")
  .refine((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p), "Canonical mount root must be an absolute path")
  .refine((p) => !/(?:^|[\\/])\.\.?(?:$|[\\/])/.test(p), "Canonical mount root must not contain '.' or '..' segments")
  .refine((p) => !/(?:\/\/|\\\\)/.test(p), "Canonical mount root must not contain duplicate path separators")
  .refine((p) => !/(?:^|[\\/])\.git(?:$|[\\/])/i.test(p), "Canonical mount root must not reference '.git'")
  .refine(
    (p) => p === "/" || /^[A-Za-z]:[\\/]$/.test(p) || (!p.endsWith("/") && !p.endsWith("\\")),
    "Canonical mount root must not have a trailing separator",
  );
export type WorkspaceGrantMountRoot = z.infer<typeof WorkspaceGrantMountRootSchema>;

const FinitePositiveEpochMsSchema = NonNegativeEpochMsSchema.refine(
  (v) => v > 0 && v <= WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  `expiresAtMs must be a positive epoch timestamp <= ${WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS}`,
);

/**
 * Authoritative discriminated grant term:
 * - `{ kind: "until_revoked" }`: standing grant valid until revoked, unmounted, or shredded.
 * - `{ kind: "finite", expiresAtMs }`: finite grant valid strictly while `nowMs < expiresAtMs`.
 * Missing fields, `undefined`, `0`, negatives, or sentinel huge integers never coerce to `until_revoked`.
 */
export const WorkspaceGrantTermSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("until_revoked") }).strict(),
  z.object({ kind: z.literal("finite"), expiresAtMs: FinitePositiveEpochMsSchema }).strict(),
]);
export type WorkspaceGrantTerm = z.infer<typeof WorkspaceGrantTermSchema>;

/** Untrusted tool-input duration hint for C1/C2 proposals (missing/invalid fails closed; finite takes precedence). */
export const WorkspaceGrantRequestedTermSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("until_revoked") }).strict(),
  z
    .object({
      kind: z.literal("finite"),
      durationMs: NonNegativeEpochMsSchema.refine(
        (v) => v > 0 && v <= WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
        `durationMs must be a positive integer <= ${WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS}`,
      ),
    })
    .strict(),
]);
export type WorkspaceGrantRequestedTerm = z.infer<typeof WorkspaceGrantRequestedTermSchema>;

export const WorkspaceGrantRefSchema = z
  .object({
    grantId: IdSchema,
    grantVersion: z.number().int().min(1),
  })
  .strict();
export type WorkspaceGrantRef = z.infer<typeof WorkspaceGrantRefSchema>;

/**
 * Four-tier approval time horizon & reversibility semantics (`C-3`, aligned with
 * `docs/design/foundations/voice-copy.md`) for rendering effective-horizon bars and
 * explicit duration action controls without altering existing `WorkspaceGrantTermSchema`.
 */
export const APPROVAL_HORIZON_TIERS = [
  "once_this_turn",
  "finite",
  "until_revoked",
  "irreversible_immediate",
] as const;
export const ApprovalHorizonTierSchema = z.enum(APPROVAL_HORIZON_TIERS);
export type ApprovalHorizonTier = z.infer<typeof ApprovalHorizonTierSchema>;

export const IRREVERSIBLE_IMMEDIATE_ACTION_KINDS = [
  "external_send",
  "payment",
  "subscription",
  "budget_increase",
  "public_publish",
  "irreversible_other",
] as const;
export const IrreversibleImmediateActionKindSchema = z.enum(IRREVERSIBLE_IMMEDIATE_ACTION_KINDS);
export type IrreversibleImmediateActionKind = z.infer<typeof IrreversibleImmediateActionKindSchema>;

const ApprovalTimeHorizonOnceSchema = z
  .object({
    kind: z.literal("once_this_turn"),
    scopeLabel: z.string().trim().min(1).max(300).optional(),
    targetCount: z.number().int().positive().max(10_000).optional(),
    promotesToStandingGrant: z.literal(false).default(false),
  })
  .strict();

const ApprovalTimeHorizonFiniteSchema = z
  .object({
    kind: z.literal("finite"),
    expiresAtMs: FinitePositiveEpochMsSchema,
    durationMs: NonNegativeEpochMsSchema.refine(
      (v) => v > 0 && v <= WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
      `durationMs must be a positive integer <= ${WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS}`,
    ).optional(),
    budgetCapDisplay: z.string().trim().min(1).max(160).optional(),
    revocable: z.literal(true).default(true),
  })
  .strict();

const ApprovalTimeHorizonUntilRevokedSchema = z
  .object({
    kind: z.literal("until_revoked"),
    budgetCapDisplay: z.string().trim().min(1).max(160).optional(),
    excludesExternalAndPayment: z.literal(true).default(true),
    revocable: z.literal(true).default(true),
  })
  .strict();

const ApprovalTimeHorizonIrreversibleSchema = z
  .object({
    kind: z.literal("irreversible_immediate"),
    actionKind: IrreversibleImmediateActionKindSchema,
    recipientOrTarget: z.string().trim().min(1).max(300).optional(),
    amountDisplay: z.string().trim().min(1).max(160).optional(),
    recurrence: z.enum(["one_time", "recurring", "none"]).optional(),
    taintedByExternalInput: z.boolean().optional(),
  })
  .strict();

export const ApprovalTimeHorizonSchema = z.discriminatedUnion("kind", [
  ApprovalTimeHorizonOnceSchema,
  ApprovalTimeHorizonFiniteSchema,
  ApprovalTimeHorizonUntilRevokedSchema,
  ApprovalTimeHorizonIrreversibleSchema,
]);
export type ApprovalTimeHorizon = z.infer<typeof ApprovalTimeHorizonSchema>;

const GrantScopeFields = {
  spaceId: SpaceIdSchema,
  ownerActorId: WorkspaceGrantOwnerActorIdSchema,
  actorScope: z.literal(WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE),
  actionClass: z.literal(WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS),
  effectClass: z.literal(WORKSPACE_GRANT_EFFECT_CLASS),
  canonicalMountRoot: WorkspaceGrantMountRootSchema,
  authorityEpoch: z.number().int().min(1),
  mandateFingerprint: Sha256HexSchema,
};

export const WorkspaceGrantSchema = z
  .object({
    id: IdSchema,
    compartmentId: CompartmentIdSchema,
    ...GrantScopeFields,
    status: WorkspaceGrantStatusSchema,
    term: WorkspaceGrantTermSchema,
    grantVersion: z.number().int().min(1),
    sourceFiberId: IdSchema.nullable(),
    sourceBatchId: IdSchema.nullable(),
    proposalDigestSha256: Sha256HexSchema.nullable(),
    grantedAtMs: NonNegativeEpochMsSchema,
    revokedAtMs: NonNegativeEpochMsSchema.nullable(),
    revokedReason: z.string().trim().min(1).max(500).nullable(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({ code: "custom", path: ["updatedAtMs"], message: "updatedAtMs must be >= createdAtMs" });
    }
    if (val.term.kind === "until_revoked" && val.status === "expired") {
      ctx.addIssue({ code: "custom", path: ["status"], message: "until_revoked grant cannot have status 'expired'" });
    }
    if (val.term.kind === "finite" && val.term.expiresAtMs <= val.grantedAtMs) {
      ctx.addIssue({ code: "custom", path: ["term", "expiresAtMs"], message: "finite expiresAtMs must be > grantedAtMs" });
    }
    const isRevoked = val.status === "revoked";
    if (isRevoked !== (val.revokedAtMs !== null) || isRevoked !== (val.revokedReason !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["revokedAtMs"],
        message: "revokedAtMs and revokedReason must be set iff status === 'revoked'",
      });
    }
  });
export type WorkspaceGrant = z.infer<typeof WorkspaceGrantSchema>;

export const CreateWorkspaceGrantInputSchema = z
  .object({
    compartmentId: CompartmentIdSchema,
    ...GrantScopeFields,
    term: WorkspaceGrantTermSchema,
    sourceFiberId: IdSchema.nullable().optional(),
    sourceBatchId: IdSchema.nullable().optional(),
    proposalDigestSha256: Sha256HexSchema.nullable().optional(),
  })
  .strict();
export type CreateWorkspaceGrantInput = z.infer<typeof CreateWorkspaceGrantInputSchema>;

export const RevokeWorkspaceGrantInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type RevokeWorkspaceGrantInput = z.infer<typeof RevokeWorkspaceGrantInputSchema>;

/** Server-derived read-only standing grant proposal attached to a suspended C1/C2 confirmation card. */
export const WorkspaceGrantProposalSchema = z
  .object({
    ...GrantScopeFields,
    term: WorkspaceGrantTermSchema,
    approvalHorizon: ApprovalTimeHorizonSchema.optional(),
    proposalDigestSha256: Sha256HexSchema,
  })
  .strict();
export type WorkspaceGrantProposal = z.infer<typeof WorkspaceGrantProposalSchema>;

/** Unified read-only confirmation card metadata exposing four-tier `approvalHorizon` to clients. */
export const ApprovalConfirmationCardMetaSchema = z
  .object({
    fiberId: IdSchema,
    kind: z.enum(["batch_coedit", "confirmation", "mcp_effect"]),
    summary: z.string().trim().min(1).max(1000),
    approvalHorizon: ApprovalTimeHorizonSchema,
    targetMountRoot: WorkspaceGrantMountRootSchema.nullable().optional(),
    batchId: IdSchema.nullable().optional(),
    grantProposal: WorkspaceGrantProposalSchema.nullable().optional(),
  })
  .strict();
export type ApprovalConfirmationCardMeta = z.infer<typeof ApprovalConfirmationCardMetaSchema>;

/** Server-derived read-only standing grant revocation proposal attached to a suspended C3 confirmation card. */
export const WorkspaceGrantRevokeProposalSchema = z
  .object({
    ...GrantScopeFields,
    grantId: IdSchema,
    expectedGrantVersion: z.number().int().min(1),
    term: WorkspaceGrantTermSchema,
    proposalDigestSha256: Sha256HexSchema,
  })
  .strict();
export type WorkspaceGrantRevokeProposal = z.infer<typeof WorkspaceGrantRevokeProposalSchema>;

/** Explicit human confirmation decision bound to a server-derived entrustment or revocation proposal digest. */
export const WorkspaceGrantDecisionSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("entrust"),
      proposalDigestSha256: Sha256HexSchema,
    })
    .strict(),
  z
    .object({
      mode: z.literal("revoke"),
      proposalDigestSha256: Sha256HexSchema,
    })
    .strict(),
]);
export type WorkspaceGrantDecision = z.infer<typeof WorkspaceGrantDecisionSchema>;

/** Explicit optional `/resume` grant-creation outcome separating batch commit from standing grant persistence. */
export const WorkspaceGrantOutcomeSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("created"),
      grantId: IdSchema,
      grantVersion: z.number().int().min(1),
      term: WorkspaceGrantTermSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
]);
export type WorkspaceGrantOutcome = z.infer<typeof WorkspaceGrantOutcomeSchema>;

/** Explicit optional `/resume` grant-revocation outcome separating fiber settlement from three-step grant revocation. */
export const WorkspaceGrantRevokeOutcomeSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("revoked"),
      grantId: IdSchema,
      grantVersion: z.number().int().min(1),
      canonicalMountRoot: WorkspaceGrantMountRootSchema,
      abortedRunCount: z.number().int().nonnegative().optional(),
      staledFiberIds: z.array(IdSchema).optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("already_revoked"),
      grantId: IdSchema,
      grantVersion: z.number().int().min(1),
      canonicalMountRoot: WorkspaceGrantMountRootSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
]);
export type WorkspaceGrantRevokeOutcome = z.infer<typeof WorkspaceGrantRevokeOutcomeSchema>;

export interface WorkspaceGrantCreatedEventPayload extends Record<string, unknown> {
  readonly grantId: string;
  readonly spaceId: string;
  readonly ownerActorId: string;
  readonly actorScope: typeof WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE;
  readonly actionClass: typeof WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS;
  readonly canonicalMountRoot: string;
  readonly grantVersion: number;
  readonly term: WorkspaceGrantTerm;
  readonly sourceFiberId: string | null;
  readonly sourceBatchId: string | null;
}

export interface WorkspaceGrantRevokedEventPayload extends Record<string, unknown> {
  readonly grantId: string;
  readonly spaceId: string;
  readonly ownerActorId: string;
  readonly actorScope: typeof WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE;
  readonly actionClass: typeof WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS;
  readonly canonicalMountRoot: string;
  readonly grantVersion: number;
  readonly previousGrantVersion: number;
  readonly revokedAtMs: number;
  readonly reason: string;
  readonly revokedTrustCellIds?: string[];
}

export const WorkspaceGrantListResponseSchema = z
  .object({
    spaceId: SpaceIdSchema,
    authorizationMode: z.enum(["legacy_trust_cell", "explicit_default_b"]),
    grants: z.array(WorkspaceGrantSchema),
    snapshotCursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();
export type WorkspaceGrantListResponse = z.infer<typeof WorkspaceGrantListResponseSchema>;

/** Reusable `daemon_events` draft compatible with `DaemonStore.emitEvent(...)`. */
export type WorkspaceGrantEventDraft =
  | {
      readonly type: "workspace_grant.created";
      readonly spaceId: string;
      readonly entityId: string;
      readonly authorityEpoch: number;
      readonly payload: WorkspaceGrantCreatedEventPayload;
    }
  | {
      readonly type: "workspace_grant.revoked";
      readonly spaceId: string;
      readonly entityId: string;
      readonly authorityEpoch: number;
      readonly payload: WorkspaceGrantRevokedEventPayload;
    };
