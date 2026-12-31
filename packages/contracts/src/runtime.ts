import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SafeNameSchema, SpaceIdSchema, TurnWeightSchema } from "./common.ts";

export const UsageOriginSchema = z.enum(["reported", "estimated", "unavailable"]);
export type UsageOrigin = z.infer<typeof UsageOriginSchema>;

export const SpendRecordSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    taskId: IdSchema.optional(),
    runId: IdSchema.optional(),
    turnId: IdSchema.optional(),
    usageOrigin: UsageOriginSchema.optional(),
    pricingStatus: z.enum(["known", "unknown"]).optional(),
    provider: z.string().trim().min(1).max(64),
    model: z.string().trim().min(1).max(128),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative().default(0),
    cacheWriteTokens: z.number().int().nonnegative().default(0),
    costUsd: z.number().finite().nonnegative(),
    cachedRatio: z.number().finite().min(0).max(1).default(0),
    turnWeight: TurnWeightSchema.default("heavyweight"),
    recordedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SpendRecord = z.infer<typeof SpendRecordSchema>;

/** Positive reference ceiling retained on legacy numeric `dailyLimitUsd` when hard daily spend cap is disabled. */
export const DEFAULT_REFERENCE_DAILY_BUDGET_USD = 100;
/** Finite unbounded USD headroom sentinel reported on `remainingDailyUsd` when no hard daily cap is active. */
export const UNBOUNDED_SPEND_BUDGET_USD = 1_000_000;

export interface SpendBudgetConfig {
  enabled?: boolean;
  dailyLimitUsd: number;
  perTaskLimitUsd: number;
  allowUnpricedUsage?: boolean;
  dailyCapUsd?: number | null;
  perTaskCapUsd?: number | null;
}

const RawSpendBudgetConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    dailyLimitUsd: z.number().finite().positive().nullable().optional(),
    perTaskLimitUsd: z.number().finite().nonnegative().nullable().optional(),
    allowUnpricedUsage: z.boolean().optional(),
    dailyCapUsd: z.number().finite().positive().nullable().optional(),
    perTaskCapUsd: z.number().finite().positive().nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    // Reject explicit `perTaskLimitUsd: 0` on raw caller input; `0` is only valid when paired with `perTaskCapUsd: null` on idempotent re-parse.
    if (val.perTaskLimitUsd === 0 && val.perTaskCapUsd !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["perTaskLimitUsd"],
        message: "perTaskLimitUsd must be a positive finite number or null",
      });
    }
    const enabled = val.enabled ?? true;
    const hasDaily =
      val.dailyCapUsd !== undefined
        ? val.dailyCapUsd !== null
        : typeof val.dailyLimitUsd === "number" && val.dailyLimitUsd > 0;
    const hasPerTask =
      val.perTaskCapUsd !== undefined
        ? val.perTaskCapUsd !== null
        : typeof val.perTaskLimitUsd === "number" && val.perTaskLimitUsd > 0;
    if (enabled && !hasDaily && !hasPerTask) {
      ctx.addIssue({
        code: "custom",
        path: ["dailyLimitUsd"],
        message: "Provide a positive dailyLimitUsd and/or perTaskLimitUsd when budget is enabled, or set enabled: false",
      });
    }
  });

export const SpendBudgetConfigSchema = RawSpendBudgetConfigSchema.transform((val) => {
  const enabled = val.enabled ?? true;
  const resolvedDailyCap =
    val.dailyCapUsd !== undefined
      ? val.dailyCapUsd
      : typeof val.dailyLimitUsd === "number" && val.dailyLimitUsd > 0
        ? val.dailyLimitUsd
        : null;
  const resolvedPerTaskCap =
    val.perTaskCapUsd !== undefined
      ? val.perTaskCapUsd
      : typeof val.perTaskLimitUsd === "number" && val.perTaskLimitUsd > 0
        ? val.perTaskLimitUsd
        : null;
  const dailyCapUsd = enabled ? resolvedDailyCap : null;
  const perTaskCapUsd = enabled ? resolvedPerTaskCap : null;
  return {
    enabled,
    dailyLimitUsd: resolvedDailyCap ?? val.dailyLimitUsd ?? DEFAULT_REFERENCE_DAILY_BUDGET_USD,
    perTaskLimitUsd: resolvedPerTaskCap ?? 0,
    allowUnpricedUsage: val.allowUnpricedUsage ?? false,
    dailyCapUsd,
    perTaskCapUsd,
  };
});
export type SpendBudgetConfigInput = z.input<typeof SpendBudgetConfigSchema>;
export type ParsedSpendBudgetConfig = z.output<typeof SpendBudgetConfigSchema>;

export const SecretKindSchema = z.enum([
  "api_key",
  "token",
  "password",
  "private_key",
  "external_ref",
  "generic",
]);
export type SecretKind = z.infer<typeof SecretKindSchema>;

/** Strictly zero-plaintext credential metadata contract. */
export const SecretMetadataSchema = z
  .object({
    id: IdSchema,
    name: SafeNameSchema,
    spaceId: SpaceIdSchema.nullable(),
    kind: SecretKindSchema,
    externalRef: z.string().trim().min(1).max(512).nullable().default(null),
    version: z.number().int().min(1),
    revoked: z.boolean(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    rotatedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type SecretMetadata = z.infer<typeof SecretMetadataSchema>;

export const StoreSecretInputSchema = z
  .object({
    name: SafeNameSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    kind: SecretKindSchema.default("generic"),
    value: z.string().min(1).max(65_536).optional(),
    externalRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.value && !val.externalRef) {
      ctx.addIssue({
        code: "custom",
        message: "Either 'value' or 'externalRef' must be provided",
      });
    }
  });
export type StoreSecretInput = z.infer<typeof StoreSecretInputSchema>;

export const RotateSecretInputSchema = z
  .object({
    callerSpaceId: SpaceIdSchema.nullable().default(null),
    value: z.string().min(1).max(65_536).optional(),
    externalRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.value && !val.externalRef) {
      ctx.addIssue({
        code: "custom",
        message: "Either 'value' or 'externalRef' must be provided for rotation",
      });
    }
  });
export type RotateSecretInput = z.infer<typeof RotateSecretInputSchema>;

export const DAEMON_EVENT_TYPES = [
  "daemon.started",
  "space.created",
  "space.updated",
  "space.deleted",
  "space.upgraded_to_shared",
  "mandate.created",
  "mandate.flipped",
  "deliberation.created",
  "deliberation.flipped",
  "commitment.created",
  "commitment.updated",
  "memory.upserted",
  "memory.suppressed",
  "synthesis.created",
  "synthesis.revised",
  "tension.extracted",
  "runtime.turn",
  "runtime.reflected",
  "secret.stored",
  "secret.rotated",
  "secret.revoked",
  "secret.scan_blocked",
  "spend.recorded",
  "effect.prepared",
  "effect.authorized",
  "effect.dispatched",
  "effect.cancelled",
  "effect.reconciled",
  "compartment.shredded",
  "hold.placed",
  "hold.released",
  "note.created",
  "note.updated",
  "canvas.created",
  "canvas.updated",
  "canvas.deleted",
  "surface.record_saved",
  "surface.rules_resolved",
  "memory.consolidated",
  "memory.consolidation_undone",
  "margin_note.created",
  "margin_note.updated",
  "preference.recorded",
  "playbook.executed",
  "ime.paired",
  "ime.device_revoked",
  "ime.event_ingested",
  "clip.created",
  "backup.exported",
  "backup.restored",
  "backup.open_exported",
  "bot.created",
  "bot.updated",
  "bot.archived",
  "bot.woken",
  "space.archived",
  "space.woken",
  "space_bot.attached",
  "space_bot.updated",
  "space_bot.detached",
  "workstream.bound",
  "workstream.archived",
  "workstream.acked",
  "contract.changed",
  "memory.archived",
  "memory.woken",
  "provenance.linked",
  "isolated_run.created",
  "isolated_run.executed",
  "isolated_run.revealed",
  "isolated_run.shredded",
  "settings.model_updated",
  "memory.deleted",
  "memory.suppression_deleted",
  "note.deleted",
  "conversation.deleted",
  "collaboration.created",
  "collaboration.queued",
  "collaboration.running",
  "collaboration.step_progress",
  "collaboration.round_completed",
  "collaboration.evidence_rejected",
  "collaboration.paused_recoverable",
  "collaboration.resumed",
  "collaboration.stalled",
  "collaboration.failed",
  "collaboration.completed",
  "collaboration.revoked",
  "collaboration.cancelled",
  "plan.created",
  "plan.step_verified",
  "plan.assumption_falsified",
  "plan.replanned",
  "plan.paused_epoch_flip",
  "plan.deliberation_flip_candidate",
  "trust_cell.auto_executed",
  "trust_cell.revoked",
  "workspace_grant.created",
  "workspace_grant.revoked",
  "secret.accident_scrubbed",
  "connector.synced",
  "connector.draft_staged",
  "connector.dispatched",
  "node.paired",
  "node.lease_dispatched",
  "node.lease_revoked",
  "node.revoked",
  "s2.fiber_suspended",
  "s2.fiber_resumed",
  "s2.run_started",
  "s2.run_updated",
  "s2.run_settled",
  "outbox.item_enqueued",
  "outbox.batch_delivered",
  "batch_coedit.committed",
  "batch_coedit.rolled_back",
  "batch_coedit.undone",
  "executor.failover",
  "mcp_memory.client_created",
  "mcp_memory.client_revoked",
  "mcp_memory.proposal_created",
  "mcp_memory.proposal_resolved",
  "playbook.v2_created",
  "playbook.v2_run_completed",
  "playbook.proposal_created",
  "playbook.version_published",
  "shared_space.created",
  "shared_space.member_updated",
  "shared_space.key_rotated",
  "shared_space.excerpt_published",
  "shared_space.tombstoned",
  "shared_space.host_promoted",
  "system.locked",
] as const;

export const DaemonEventTypeSchema = z.enum(DAEMON_EVENT_TYPES);
export type DaemonEventType = z.infer<typeof DaemonEventTypeSchema>;

export const DaemonEventSchema = z
  .object({
    cursor: z.number().int().min(1),
    type: DaemonEventTypeSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    entityId: IdSchema.optional(),
    authorityEpoch: z.number().int().min(1),
    timestampMs: NonNegativeEpochMsSchema,
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type DaemonEvent = z.infer<typeof DaemonEventSchema>;

export const DaemonEventBatchSchema = z
  .object({
    cursor: z.number().int().nonnegative(),
    events: z.array(DaemonEventSchema),
    hasMore: z.boolean(),
  })
  .strict();
export type DaemonEventBatch = z.infer<typeof DaemonEventBatchSchema>;
