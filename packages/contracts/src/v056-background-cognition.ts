import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { UsageOriginSchema } from "./runtime.ts";
import { S2TaintStateSchema } from "./v05-s2.ts";

// ============================================================================
// Silan G1 Freeze (D3③ / B-04): Pure Rank-2 Background Cognition Inference Port,
// User-Owned Budget Policy & Hard-Locked Controlled Harness Security Spec
// (Zero implementation, zero Node dependencies)
// ============================================================================

export const BACKGROUND_COGNITION_ROUTE_MODES = [
  "direct_model",
  "controlled_harness",
  "deterministic_only",
] as const;
export const BackgroundCognitionRouteModeSchema = z.enum(BACKGROUND_COGNITION_ROUTE_MODES);
export type BackgroundCognitionRouteMode = z.infer<typeof BackgroundCognitionRouteModeSchema>;

export const BACKGROUND_COGNITION_TASK_KINDS = [
  "idle_consolidation",
  "memcell_distill",
  "wiki_compile",
  "margin_notes",
  "utility_pruning",
] as const;
export const BackgroundCognitionTaskKindSchema = z.enum(BACKGROUND_COGNITION_TASK_KINDS);
export type BackgroundCognitionTaskKind = z.infer<typeof BackgroundCognitionTaskKindSchema>;

export const BACKGROUND_COGNITION_PROMPT_STATES = [
  "unprompted",
  "awaiting_first_enable",
  "confirmed_active",
  "awaiting_threshold_decision",
  "paused_by_user",
] as const;
export const BackgroundCognitionPromptStateSchema = z.enum(BACKGROUND_COGNITION_PROMPT_STATES);
export type BackgroundCognitionPromptState = z.infer<typeof BackgroundCognitionPromptStateSchema>;

export const BACKGROUND_COGNITION_BILLING_SOURCES = [
  "metered_api",
  "subscription_harness",
  "local_model",
  "none",
] as const;
export const BackgroundCognitionBillingSourceSchema = z.enum(BACKGROUND_COGNITION_BILLING_SOURCES);
export type BackgroundCognitionBillingSource = z.infer<typeof BackgroundCognitionBillingSourceSchema>;

/**
 * User-sovereign background cognition budget policy (`D3③`):
 * - No hardcoded static percentage cap blocking subscription or local runtimes.
 * - Supports user-chosen daily/monthly reminder thresholds, on-demand execution,
 *   one-click pause, and lightweight inquiry on first enablement or threshold reach.
 */
export const BackgroundCognitionBudgetPolicySchema = z
  .object({
    enabled: z.boolean().default(false),
    paused: z.boolean().default(false),
    runSchedule: z.enum(["idle_auto", "on_demand_only"]).default("on_demand_only"),
    routeMode: BackgroundCognitionRouteModeSchema.default("deterministic_only"),
    dailyReminderLimitUsd: z.number().finite().positive().max(10_000).nullable().default(null),
    monthlyReminderLimitUsd: z.number().finite().positive().max(100_000).nullable().default(null),
    exemptMeteredRatioCapForSubscriptionOrLocal: z.boolean().default(true),
    billingSource: BackgroundCognitionBillingSourceSchema.default("none"),
    promptState: BackgroundCognitionPromptStateSchema.default("awaiting_first_enable"),
    lastThresholdInquiryAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    allowSilentOverThresholdSpend: z.literal(false).default(false),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.dailyReminderLimitUsd !== null &&
      v.monthlyReminderLimitUsd !== null &&
      v.monthlyReminderLimitUsd < v.dailyReminderLimitUsd
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["monthlyReminderLimitUsd"],
        message: "monthlyReminderLimitUsd must be >= dailyReminderLimitUsd",
      });
    }
    if (v.paused && v.promptState === "confirmed_active") {
      ctx.addIssue({
        code: "custom",
        path: ["promptState"],
        message: "paused policy cannot simultaneously claim promptState 'confirmed_active'",
      });
    }
  });
export type BackgroundCognitionBudgetPolicy = z.infer<typeof BackgroundCognitionBudgetPolicySchema>;

export const CONTROLLED_BACKGROUND_HARNESS_KINDS = ["codex", "claude", "pi", "acp"] as const;
export const ControlledBackgroundHarnessKindSchema = z.enum(CONTROLLED_BACKGROUND_HARNESS_KINDS);
export type ControlledBackgroundHarnessKind = z.infer<typeof ControlledBackgroundHarnessKindSchema>;

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

const SafeEgressOriginSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((raw) => {
    try {
      const parsed = new URL(raw);
      return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin === raw;
    } catch {
      return false;
    }
  }, "allowedEgressOrigins entries must be canonical http(s) origins (scheme://host[:port])");

const ManagedAuthProfileDirSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((p) => !CONTROL_CHAR_RX.test(p), "authProfileDir must not contain control characters")
  .refine((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p), "authProfileDir must be an absolute path")
  .refine((p) => !/(?:^|[\\/])\.\.?(?:$|[\\/])/.test(p), "authProfileDir must not contain '.' or '..' segments")
  .refine(
    (p) => !/(?:^|[\\/])\.(?:claude|codex)(?:$|[\\/])/i.test(p),
    "Managed authProfileDir must never point to host ~/.claude or ~/.codex",
  );

/**
 * Six hard-locked security guardrails for routing background cognition through a controlled harness:
 * 1. `requireHardIsolation: true` (fail-closed `HardSandboxUnavailable` if OS sandbox unavailable)
 * 2. Zero host mounts (`mountedFolders: []`), zero tools (`allowedTools: []`), ephemeral `0700` scratch cwd
 * 3. No file writes, no browser, no general external egress; model API origins allowlisted explicitly
 * 4. Managed `0700` `authProfileDir` only (never host `~/.claude` or `~/.codex`)
 * 5. Pre-inference `OutboundLeakFirewall` + compartment/taint filtering (`rejectExternalUntrustedInputs: true`)
 * 6. Dual-layer outbound redaction on all harness streams and terminal responses
 */
export const BackgroundCognitionHarnessSecuritySpecSchema = z
  .object({
    harness: ControlledBackgroundHarnessKindSchema,
    requireHardIsolation: z.literal(true),
    mountedFolders: z.tuple([]),
    allowedTools: z.tuple([]),
    allowFileWrite: z.literal(false),
    allowBrowser: z.literal(false),
    allowExternalEgress: z.literal(false),
    allowedEgressOrigins: z.array(SafeEgressOriginSchema).max(8).default([]),
    scratchCwdMode: z.literal("ephemeral_0700").default("ephemeral_0700"),
    authProfileDir: ManagedAuthProfileDirSchema.nullable().default(null),
    authProfileMountTarget: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((p) => !CONTROL_CHAR_RX.test(p), "authProfileMountTarget must not contain control characters")
      .refine((p) => p.startsWith("/home/sandbox/") && p !== "/home/sandbox/", "authProfileMountTarget must reside strictly under /home/sandbox/")
      .refine((p) => !/(?:^|[\\/])\.\.?(?:$|[\\/])/.test(p) && !p.includes("\\"), "authProfileMountTarget must not contain traversal segments")
      .optional(),
    authProfileDirMode: z.literal("0700").default("0700"),
    enforceOutboundLeakFirewall: z.literal(true).default(true),
    enforceDualLayerRedaction: z.literal(true).default(true),
    rejectExternalUntrustedInputs: z.literal(true).default(true),
  })
  .strict();
export type BackgroundCognitionHarnessSecuritySpec = z.infer<typeof BackgroundCognitionHarnessSecuritySpecSchema>;

export const BackgroundCognitionInferenceRequestSchema = z
  .object({
    requestId: IdSchema,
    taskKind: BackgroundCognitionTaskKindSchema,
    spaceId: SpaceIdSchema.nullable(),
    compartmentId: CompartmentIdSchema,
    sourceCompartmentIds: z.array(CompartmentIdSchema).min(1).max(64),
    routeMode: BackgroundCognitionRouteModeSchema,
    budgetPolicy: BackgroundCognitionBudgetPolicySchema,
    harnessSecurity: BackgroundCognitionHarnessSecuritySpecSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
    systemPrompt: z.string().trim().min(1).max(32_000),
    inputText: z.string().trim().min(1).max(256_000),
    taintState: S2TaintStateSchema,
    maxOutputTokens: z.number().int().min(64).max(1_000_000).optional(),
    timeoutMs: z.number().int().min(1_000).max(300_000).default(60_000),
    requestedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.routeMode === "controlled_harness" && v.harnessSecurity === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["harnessSecurity"],
        message: "controlled_harness routeMode requires an explicit BackgroundCognitionHarnessSecuritySpec",
      });
    }
    if (v.taintState.integrity === "external_untrusted" && v.routeMode !== "deterministic_only") {
      ctx.addIssue({
        code: "custom",
        path: ["taintState", "integrity"],
        message: "external_untrusted inputs must not be fed into background model or harness inference",
      });
    }
  });
export type BackgroundCognitionInferenceRequest = z.infer<typeof BackgroundCognitionInferenceRequestSchema>;

export const BackgroundCognitionUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().finite().nonnegative(),
    usageOrigin: UsageOriginSchema,
  })
  .strict();
export type BackgroundCognitionUsage = z.infer<typeof BackgroundCognitionUsageSchema>;

export const BackgroundCognitionInferenceStatusSchema = z.enum([
  "completed",
  "skipped_budget_inquiry",
  "skipped_paused",
  "blocked_security",
  "aborted",
  "fallback_deterministic",
]);
export type BackgroundCognitionInferenceStatus = z.infer<typeof BackgroundCognitionInferenceStatusSchema>;

export const BackgroundCognitionInferenceResultSchema = z
  .object({
    requestId: IdSchema,
    routeModeUsed: BackgroundCognitionRouteModeSchema,
    status: BackgroundCognitionInferenceStatusSchema,
    outputText: z.string().max(128_000).optional(),
    structuredCandidates: z.array(z.record(z.string(), z.unknown())).max(128).default([]),
    providerUsed: z.string().trim().min(1).max(64).optional(),
    modelUsed: z.string().trim().min(1).max(160).optional(),
    harnessUsed: ControlledBackgroundHarnessKindSchema.optional(),
    usage: BackgroundCognitionUsageSchema.optional(),
    redacted: z.boolean().default(true),
    reason: z.string().trim().min(1).max(500).optional(),
    completedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.routeModeUsed === "controlled_harness" && v.status === "completed" && v.redacted === false) {
      ctx.addIssue({
        code: "custom",
        path: ["redacted"],
        message: "Completed controlled_harness inference results must pass dual-layer redaction (redacted: true)",
      });
    }
  });
export type BackgroundCognitionInferenceResult = z.infer<typeof BackgroundCognitionInferenceResultSchema>;

/** Pure rank-2 cross-lane inference port implemented in `packages/ports` (rank 7) and wired in `apps/daemon` (rank 8). */
export interface BackgroundCognitionInferencePort {
  readonly mode: BackgroundCognitionRouteMode;
  infer(
    request: BackgroundCognitionInferenceRequest,
    opts?: {
      readonly signal?: AbortSignal;
      readonly isManualOnDemand?: boolean;
      readonly preferredModel?: { readonly provider: string; readonly modelId: string };
      readonly excludeModels?: ReadonlyArray<{ readonly provider: string; readonly modelId: string }>;
    },
  ): Promise<BackgroundCognitionInferenceResult>;
}
