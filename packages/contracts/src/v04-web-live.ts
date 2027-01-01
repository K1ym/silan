import { z } from "zod";
import { MemoryLayerSchema } from "./cognition.ts";
import {
  IdSchema,
  ModelErrorCategorySchema,
  NonNegativeEpochMsSchema,
  SafeNameSchema,
  ThinkingEffortSchema,
} from "./common.ts";

export const GatewayApiFormatSchema = z.enum([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
]);
export type GatewayApiFormat = z.infer<typeof GatewayApiFormatSchema>;

// ============================================================================
// v0.4 Web-Live Contracts (Batch W2: Model Gateways, Runtime Settings, Memory Update)
// ============================================================================

export const GatewayModelPricingModeSchema = z.enum(["known", "free", "unknown"]);
export type GatewayModelPricingMode = z.infer<typeof GatewayModelPricingModeSchema>;

export const GatewayModelCostTierSchema = z
  .object({
    inputTokensAbove: z.number().int().min(1_000).max(10_000_000),
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    cacheRead: z.number().finite().nonnegative().default(0),
    cacheWrite: z.number().finite().nonnegative().default(0),
  })
  .strict();
export type GatewayModelCostTier = z.infer<typeof GatewayModelCostTierSchema>;

export const GatewayModelCostSchema = z
  .object({
    input: z.number().finite().nonnegative().default(0),
    output: z.number().finite().nonnegative().default(0),
    cacheRead: z.number().finite().nonnegative().default(0),
    cacheWrite: z.number().finite().nonnegative().default(0),
    tiers: z.array(GatewayModelCostTierSchema).max(8).optional(),
  })
  .strict();
export type GatewayModelCost = z.infer<typeof GatewayModelCostSchema>;

function hasPositiveGatewayCost(cost: GatewayModelCost | undefined): boolean {
  if (!cost) return false;
  if (cost.input > 0 || cost.output > 0 || cost.cacheRead > 0 || cost.cacheWrite > 0) return true;
  return Boolean(
    cost.tiers?.some((t) => t.input > 0 || t.output > 0 || t.cacheRead > 0 || t.cacheWrite > 0),
  );
}

export const GatewayModelEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(160).optional(),
    contextWindow: z.number().int().min(1_000).max(10_000_000).default(128_000),
    workingContextWindow: z.number().int().min(1_000).max(10_000_000).optional(),
    maxTokens: z.number().int().min(16).max(200_000).optional(),
    reasoning: z.boolean().default(false),
    thinkingEfforts: z.array(ThinkingEffortSchema).max(7).optional(),
    cost: GatewayModelCostSchema.default({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    pricingMode: GatewayModelPricingModeSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.workingContextWindow !== undefined && v.workingContextWindow > v.contextWindow) {
      ctx.addIssue({
        code: "custom",
        path: ["workingContextWindow"],
        message: `workingContextWindow (${v.workingContextWindow}) must be <= contextWindow (${v.contextWindow})`,
      });
    }
    if ((v.pricingMode === "free" || v.pricingMode === "unknown") && hasPositiveGatewayCost(v.cost)) {
      ctx.addIssue({
        code: "custom",
        path: ["pricingMode"],
        message: `pricingMode '${v.pricingMode}' cannot be combined with non-zero cost rates`,
      });
    }
  });
export type GatewayModelEntry = z.infer<typeof GatewayModelEntrySchema>;

export const ModelMetadataOverrideSchema = z
  .object({
    contextWindow: z.number().int().min(1_000).max(10_000_000).optional(),
    workingContextWindow: z.number().int().min(1_000).max(10_000_000).optional(),
    maxTokens: z.number().int().min(16).max(200_000).optional(),
    cost: GatewayModelCostSchema.optional(),
    pricingMode: GatewayModelPricingModeSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.contextWindow !== undefined &&
      v.workingContextWindow !== undefined &&
      v.workingContextWindow > v.contextWindow
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["workingContextWindow"],
        message: `workingContextWindow (${v.workingContextWindow}) must be <= contextWindow (${v.contextWindow})`,
      });
    }
    if ((v.pricingMode === "free" || v.pricingMode === "unknown") && hasPositiveGatewayCost(v.cost)) {
      ctx.addIssue({
        code: "custom",
        path: ["pricingMode"],
        message: `pricingMode '${v.pricingMode}' cannot be combined with non-zero cost rates`,
      });
    }
  });
export type ModelMetadataOverride = z.infer<typeof ModelMetadataOverrideSchema>;

const MODEL_OVERRIDE_KEY_RX = /^[a-z0-9][a-z0-9._-]{0,63}\/[^\u0000-\u001f\u007f]{1,128}$/;

export const ModelGatewayConfigSchema = z
  .object({
    id: IdSchema,
    providerId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "providerId must match ^[a-z0-9][a-z0-9._-]{0,63}$"),
    label: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().min(1).max(2048),
    apiFormat: GatewayApiFormatSchema.default("openai-completions"),
    secretName: SafeNameSchema.nullable().default(null),
    models: z.array(GatewayModelEntrySchema).min(1).max(64),
    enabled: z.boolean().default(true),
  })
  .strict();
export type ModelGatewayConfig = z.infer<typeof ModelGatewayConfigSchema>;

export const RuntimeModelSettingsSchema = z
  .object({
    defaultProvider: z.string().trim().min(1).max(64).nullable().default(null),
    defaultModelId: z.string().trim().min(1).max(128).nullable().default(null),
    defaultThinkingEffort: ThinkingEffortSchema.default("off"),
    shareGlobalChatMemoryWithSpaces: z.boolean().optional(),
    customGateways: z.array(ModelGatewayConfigSchema).max(16).default([]),
    modelOverrides: z
      .record(
        z.string().regex(MODEL_OVERRIDE_KEY_RX, "modelOverrides keys must use exact 'provider/modelId' format"),
        ModelMetadataOverrideSchema,
      )
      .refine((m) => Object.keys(m).length <= 128, "modelOverrides exceeds maximum 128 entries")
      .optional(),
  })
  .strict();
export type RuntimeModelSettings = z.infer<typeof RuntimeModelSettingsSchema>;

/** Zero-plaintext metadata summary of configured custom gateways for /api/onboarding/probe. */
export const CustomGatewayProbeSummarySchema = z
  .object({
    id: IdSchema,
    providerId: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().min(1).max(2048),
    apiFormat: GatewayApiFormatSchema.optional(),
    secretName: SafeNameSchema.nullable(),
    configured: z.boolean(),
    enabled: z.boolean(),
    modelIds: z.array(z.string().trim().min(1).max(128)).max(64),
    reachable: z.boolean().optional(),
    latencyMs: z.number().int().nonnegative().optional(),
    errorCategory: ModelErrorCategorySchema.optional(),
    plainMessage: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type CustomGatewayProbeSummary = z.infer<typeof CustomGatewayProbeSummarySchema>;

export const FetchGatewayModelsInputSchema = z
  .object({
    baseUrl: z.string().trim().min(1).max(2048),
    apiFormat: GatewayApiFormatSchema.default("openai-completions"),
    apiKey: z.string().trim().min(1).max(1024).optional(),
    secretName: SafeNameSchema.optional(),
    providerId: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type FetchGatewayModelsInput = z.infer<typeof FetchGatewayModelsInputSchema>;

export const FetchedGatewayModelEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(160).optional(),
    contextWindow: z.number().int().min(1_000).max(10_000_000).optional(),
    workingContextWindow: z.number().int().min(1_000).max(10_000_000).optional(),
    maxTokens: z.number().int().min(16).max(200_000).optional(),
    reasoning: z.boolean().optional(),
    thinkingEfforts: z.array(ThinkingEffortSchema).max(7).optional(),
    cost: GatewayModelCostSchema.optional(),
    pricingMode: GatewayModelPricingModeSchema.optional(),
  })
  .strict();
export type FetchedGatewayModelEntry = z.infer<typeof FetchedGatewayModelEntrySchema>;

export const FetchGatewayModelsResultSchema = z
  .object({
    models: z.array(FetchedGatewayModelEntrySchema).max(2048),
    fetchedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type FetchGatewayModelsResult = z.infer<typeof FetchGatewayModelsResultSchema>;

export const UpdateMemoryInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(16_000).optional(),
    layer: MemoryLayerSchema.optional(),
    evidenceQuote: z.string().trim().min(1).max(1500).optional(),
    sourceRef: z.string().trim().min(1).max(512).nullable().optional(),
    confidence: z.number().min(0).max(1).optional(),
    pinned: z.boolean().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    validFromMs: NonNegativeEpochMsSchema.optional(),
    validToMs: NonNegativeEpochMsSchema.nullable().optional(),
    expiresAtMs: NonNegativeEpochMsSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.title !== undefined ||
      v.content !== undefined ||
      v.layer !== undefined ||
      v.evidenceQuote !== undefined ||
      v.sourceRef !== undefined ||
      v.confidence !== undefined ||
      v.pinned !== undefined ||
      v.tags !== undefined ||
      v.validFromMs !== undefined ||
      v.validToMs !== undefined ||
      v.expiresAtMs !== undefined,
    "At least one field must be provided for memory update",
  );
export type UpdateMemoryInput = z.infer<typeof UpdateMemoryInputSchema>;
