import { z } from "zod";
import { Sha256HexSchema } from "./common.ts";

/**
 * Immutable hard kernel ceilings for the S2 execution harness.
 * Hot-reloaded soft policies and Space/Bot/Playbook overrides can NEVER exceed these limits
 * or bypass Ring-0/1 fuel, spend caps, 2PC approval, leak firewall, or sandbox isolation.
 */
export const S2_HARD_KERNEL_CEILINGS = Object.freeze({
  absoluteMaxToolSteps: 48,
  absoluteMaxFollowUpTurns: 8,
  absoluteMaxVmFuel: 1024,
  absoluteMaxConsecutiveLengthTruncations: 4,
  absoluteMaxRetries: 5,
  absoluteMaxRetryDelayMs: 30_000,
  absoluteMaxOverflowRecoveryPerRun: 2,
  absoluteMaxDocReadLines: 400,
  absoluteMaxDocSearchLimit: 100,
  absoluteMaxDocSearchTimeoutMs: 15_000,
  absoluteMaxSandboxTimeoutMs: 30_000,
  absoluteMaxSandboxStdinBytes: 256 * 1024,
  absoluteMaxCoEditTargets: 10,
  absoluteMaxPromptFileBytes: 64 * 1024,
  absoluteMaxPromptBundleBytes: 256 * 1024,
  absoluteMaxPolicyFileBytes: 32 * 1024,
} as const);

export const S2QueueDrainModeSchema = z.enum(["all", "one-at-a-time"]);
export type S2QueueDrainMode = z.infer<typeof S2QueueDrainModeSchema>;

const S2SoftLoopFields = {
  maxToolSteps: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps),
  maxFollowUpTurns: z.number().int().min(0).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxFollowUpTurns),
  maxConsecutiveLengthTruncations: z
    .number()
    .int()
    .min(1)
    .max(S2_HARD_KERNEL_CEILINGS.absoluteMaxConsecutiveLengthTruncations),
  steeringMode: S2QueueDrainModeSchema,
  followUpMode: S2QueueDrainModeSchema,
};

const S2SoftFoldingFields = {
  chunkSteps: z.number().int().min(1).max(16),
  softInlineTokenCeiling: z.number().int().min(512).max(64_000),
  targetTokens: z.number().int().min(256).max(32_000),
};

const S2SoftRetryFields = {
  enabled: z.boolean(),
  maxRetries: z.number().int().min(0).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries),
  baseDelayMs: z.number().int().min(100).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs),
  maxDelayMs: z.number().int().min(100).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs),
  jitterRatio: z.number().finite().min(0).max(0.5),
};

const S2SoftCompactionFields = {
  enabled: z.boolean(),
  reserveTokensRatio: z.number().finite().min(0.05).max(0.5),
  reserveTokensCap: z.number().int().min(1024).max(65_536),
  keepRecentTokensRatio: z.number().finite().min(0.05).max(0.5),
  keepRecentTokensCap: z.number().int().min(1024).max(65_536),
  maxOverflowRecoveryPerRun: z
    .number()
    .int()
    .min(0)
    .max(S2_HARD_KERNEL_CEILINGS.absoluteMaxOverflowRecoveryPerRun),
  livelockRepeatThreshold: z.number().int().min(1).max(6),
  softCompactionRatio: z.number().finite().min(0.4).max(0.95),
  hysteresisTargetRatio: z.number().finite().min(0.15).max(0.55),
  externalConstraintsMaxTokens: z.number().int().min(128).max(1000),
};

const S2SoftRoutingFields = {
  lightweightToolBudgetTokens: z.number().int().min(200).max(4000),
  deferMcpToolThreshold: z.number().int().min(0).max(64),
  deferMcpSchemaTokenCeiling: z.number().int().min(200).max(16_000),
};

const S2SoftToolsFields = {
  docReadDefaultLines: z.number().int().min(10).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines),
  docReadMaxLines: z.number().int().min(10).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines),
  docSearchDefaultLimit: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit),
  docSearchMaxLimit: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit),
  docSearchTimeoutMs: z.number().int().min(500).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchTimeoutMs),
  sandboxDefaultTimeoutMs: z.number().int().min(200).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs),
  sandboxMountReadOnlyDefault: z.boolean(),
};

export const S2SoftLoopPolicySchema = z
  .object({
    maxToolSteps: S2SoftLoopFields.maxToolSteps.default(12),
    maxFollowUpTurns: S2SoftLoopFields.maxFollowUpTurns.default(4),
    maxConsecutiveLengthTruncations: S2SoftLoopFields.maxConsecutiveLengthTruncations.default(2),
    steeringMode: S2SoftLoopFields.steeringMode.default("all"),
    followUpMode: S2SoftLoopFields.followUpMode.default("all"),
  })
  .strict();

export const S2SoftFoldingPolicySchema = z
  .object({
    chunkSteps: S2SoftFoldingFields.chunkSteps.default(4),
    softInlineTokenCeiling: S2SoftFoldingFields.softInlineTokenCeiling.default(6000),
    targetTokens: S2SoftFoldingFields.targetTokens.default(2400),
  })
  .strict();

export const S2SoftRetryPolicySchema = z
  .object({
    enabled: S2SoftRetryFields.enabled.default(true),
    maxRetries: S2SoftRetryFields.maxRetries.default(3),
    baseDelayMs: S2SoftRetryFields.baseDelayMs.default(1000),
    maxDelayMs: S2SoftRetryFields.maxDelayMs.default(15_000),
    jitterRatio: S2SoftRetryFields.jitterRatio.default(0.15),
  })
  .strict();

export const S2SoftCompactionPolicySchema = z
  .object({
    enabled: S2SoftCompactionFields.enabled.default(true),
    reserveTokensRatio: S2SoftCompactionFields.reserveTokensRatio.default(0.2),
    reserveTokensCap: S2SoftCompactionFields.reserveTokensCap.default(16_384),
    keepRecentTokensRatio: S2SoftCompactionFields.keepRecentTokensRatio.default(0.25),
    keepRecentTokensCap: S2SoftCompactionFields.keepRecentTokensCap.default(20_000),
    maxOverflowRecoveryPerRun: S2SoftCompactionFields.maxOverflowRecoveryPerRun.default(1),
    livelockRepeatThreshold: S2SoftCompactionFields.livelockRepeatThreshold.default(2),
    softCompactionRatio: S2SoftCompactionFields.softCompactionRatio.optional(),
    hysteresisTargetRatio: S2SoftCompactionFields.hysteresisTargetRatio.optional(),
    externalConstraintsMaxTokens: S2SoftCompactionFields.externalConstraintsMaxTokens.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.softCompactionRatio !== undefined &&
      val.hysteresisTargetRatio !== undefined &&
      val.hysteresisTargetRatio >= val.softCompactionRatio
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["hysteresisTargetRatio"],
        message: `hysteresisTargetRatio (${val.hysteresisTargetRatio}) must be < softCompactionRatio (${val.softCompactionRatio})`,
      });
    }
  });

export const S2SoftRoutingPolicySchema = z
  .object({
    lightweightToolBudgetTokens: S2SoftRoutingFields.lightweightToolBudgetTokens.default(1500),
    deferMcpToolThreshold: S2SoftRoutingFields.deferMcpToolThreshold.default(6),
    deferMcpSchemaTokenCeiling: S2SoftRoutingFields.deferMcpSchemaTokenCeiling.default(1200),
  })
  .strict();

export const S2SoftToolsPolicySchema = z
  .object({
    docReadDefaultLines: S2SoftToolsFields.docReadDefaultLines.default(120),
    docReadMaxLines: S2SoftToolsFields.docReadMaxLines.default(200),
    docSearchDefaultLimit: S2SoftToolsFields.docSearchDefaultLimit.default(20),
    docSearchMaxLimit: S2SoftToolsFields.docSearchMaxLimit.default(100),
    docSearchTimeoutMs: S2SoftToolsFields.docSearchTimeoutMs.default(5000),
    sandboxDefaultTimeoutMs: S2SoftToolsFields.sandboxDefaultTimeoutMs.default(8000),
    sandboxMountReadOnlyDefault: S2SoftToolsFields.sandboxMountReadOnlyDefault.default(true),
  })
  .strict();

export const S2SoftHarnessPolicyOverrideSchema = z
  .object({
    loop: z.object(S2SoftLoopFields).partial().strict().optional(),
    folding: z.object(S2SoftFoldingFields).partial().strict().optional(),
    retry: z.object(S2SoftRetryFields).partial().strict().optional(),
    compaction: z.object(S2SoftCompactionFields).partial().strict().optional(),
    routing: z.object(S2SoftRoutingFields).partial().strict().optional(),
    tools: z.object(S2SoftToolsFields).partial().strict().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.folding) {
      const target = val.folding.targetTokens ?? 2400;
      const ceiling = val.folding.softInlineTokenCeiling ?? 6000;
      if (target > ceiling) {
        ctx.addIssue({
          code: "custom",
          path: ["folding", "targetTokens"],
          message: `folding.targetTokens (${target}) must be <= folding.softInlineTokenCeiling (${ceiling})`,
        });
      }
    }
    if (val.retry) {
      const base = val.retry.baseDelayMs ?? 1000;
      const max = val.retry.maxDelayMs ?? 15_000;
      if (base > max) {
        ctx.addIssue({
          code: "custom",
          path: ["retry", "baseDelayMs"],
          message: `retry.baseDelayMs (${base}) must be <= retry.maxDelayMs (${max})`,
        });
      }
    }
    if (
      val.compaction?.softCompactionRatio !== undefined &&
      val.compaction?.hysteresisTargetRatio !== undefined &&
      val.compaction.hysteresisTargetRatio >= val.compaction.softCompactionRatio
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["compaction", "hysteresisTargetRatio"],
        message: `compaction.hysteresisTargetRatio (${val.compaction.hysteresisTargetRatio}) must be < compaction.softCompactionRatio (${val.compaction.softCompactionRatio})`,
      });
    }
    if (val.tools) {
      const defLines = val.tools.docReadDefaultLines ?? 120;
      const maxLines = val.tools.docReadMaxLines ?? 200;
      if (defLines > maxLines) {
        ctx.addIssue({
          code: "custom",
          path: ["tools", "docReadDefaultLines"],
          message: `tools.docReadDefaultLines (${defLines}) must be <= tools.docReadMaxLines (${maxLines})`,
        });
      }
      const defLim = val.tools.docSearchDefaultLimit ?? 20;
      const maxLim = val.tools.docSearchMaxLimit ?? 100;
      if (defLim > maxLim) {
        ctx.addIssue({
          code: "custom",
          path: ["tools", "docSearchDefaultLimit"],
          message: `tools.docSearchDefaultLimit (${defLim}) must be <= tools.docSearchMaxLimit (${maxLim})`,
        });
      }
    }
  });
export type S2SoftHarnessPolicyOverride = z.infer<typeof S2SoftHarnessPolicyOverrideSchema>;

const ScopedOverrideMapSchema = z
  .record(z.string().trim().min(1).max(128), S2SoftHarnessPolicyOverrideSchema)
  .refine((m) => Object.keys(m).length <= 128, "scopedOverrides map exceeds maximum 128 entries");

export const S2ScopedPolicyOverridesSchema = z
  .object({
    bySpaceId: ScopedOverrideMapSchema.optional(),
    byBotId: ScopedOverrideMapSchema.optional(),
    byPlaybookId: ScopedOverrideMapSchema.optional(),
  })
  .strict();
export type S2ScopedPolicyOverrides = z.infer<typeof S2ScopedPolicyOverridesSchema>;

export const S2SoftHarnessPolicySchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    loop: S2SoftLoopPolicySchema.default(() => S2SoftLoopPolicySchema.parse({})),
    folding: S2SoftFoldingPolicySchema.default(() => S2SoftFoldingPolicySchema.parse({})),
    retry: S2SoftRetryPolicySchema.default(() => S2SoftRetryPolicySchema.parse({})),
    compaction: S2SoftCompactionPolicySchema.default(() => S2SoftCompactionPolicySchema.parse({})),
    routing: S2SoftRoutingPolicySchema.default(() => S2SoftRoutingPolicySchema.parse({})),
    tools: S2SoftToolsPolicySchema.default(() => S2SoftToolsPolicySchema.parse({})),
    scopedOverrides: S2ScopedPolicyOverridesSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.folding.targetTokens > val.folding.softInlineTokenCeiling) {
      ctx.addIssue({
        code: "custom",
        path: ["folding", "targetTokens"],
        message: "folding.targetTokens must be <= folding.softInlineTokenCeiling",
      });
    }
    if (val.retry.baseDelayMs > val.retry.maxDelayMs) {
      ctx.addIssue({
        code: "custom",
        path: ["retry", "baseDelayMs"],
        message: "retry.baseDelayMs must be <= retry.maxDelayMs",
      });
    }
    if (val.tools.docReadDefaultLines > val.tools.docReadMaxLines) {
      ctx.addIssue({
        code: "custom",
        path: ["tools", "docReadDefaultLines"],
        message: "tools.docReadDefaultLines must be <= tools.docReadMaxLines",
      });
    }
    if (val.tools.docSearchDefaultLimit > val.tools.docSearchMaxLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["tools", "docSearchDefaultLimit"],
        message: "tools.docSearchDefaultLimit must be <= tools.docSearchMaxLimit",
      });
    }
  });
export type S2SoftHarnessPolicy = z.infer<typeof S2SoftHarnessPolicySchema>;

export const S2ToolPromptEntrySchema = z
  .object({
    snippet: z.string().trim().min(1).max(1000),
    guidelines: z.array(z.string().trim().min(1).max(1000)).max(16).default([]),
    description: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();
export type S2ToolPromptEntry = z.infer<typeof S2ToolPromptEntrySchema>;

export const S2CompactionPromptsSchema = z
  .object({
    systemPrompt: z.string().trim().min(1).max(8000),
    initialPrompt: z.string().trim().min(1).max(8000),
    updatePrompt: z.string().trim().min(1).max(8000),
  })
  .strict();
export type S2CompactionPrompts = z.infer<typeof S2CompactionPromptsSchema>;

export const S2_PROMPT_CORE_DEFAULT_FILES = Object.freeze({
  systemPreambleFile: "system-preamble.md",
  toolsFile: "tools.json",
  compactionSystemFile: "compaction-system.md",
  compactionFile: "compaction.md",
  compactionUpdateFile: "compaction-update.md",
} as const);

/**
 * Single canonical registry of optional S2 prompt template slots, their default
 * relative asset paths under `config/s2/prompts/`, max lengths, and static-prefix cache-safety flags.
 * Shared across contract schemas, the daemon asset loader, and the offline default-snapshot generator.
 */
export const S2_PROMPT_TEMPLATE_SLOTS = Object.freeze({
  cleanroomReview: Object.freeze({
    defaultFile: "templates/cleanroom-review.md",
    maxChars: 8000,
    cacheSafePrefix: true,
  }),
  collaborationFraming: Object.freeze({
    defaultFile: "templates/collaboration-framing.md",
    maxChars: 8000,
    cacheSafePrefix: false,
  }),
  reflectionGuidance: Object.freeze({
    defaultFile: "templates/reflection-guidance.md",
    maxChars: 8000,
    cacheSafePrefix: false,
  }),
  rewriteAssist: Object.freeze({
    defaultFile: "templates/rewrite-assist.md",
    maxChars: 8000,
    cacheSafePrefix: false,
  }),
  noToolContinuation: Object.freeze({
    defaultFile: "templates/no-tool-continuation.md",
    maxChars: 4000,
    cacheSafePrefix: false,
  }),
  memoryJudge: Object.freeze({
    defaultFile: "templates/memory-judge.md",
    maxChars: 16_000,
    cacheSafePrefix: false,
  }),
} as const);

export type S2PromptTemplateSlotKey = keyof typeof S2_PROMPT_TEMPLATE_SLOTS;

export const S2_PROMPT_TEMPLATE_SLOT_KEYS: readonly S2PromptTemplateSlotKey[] = Object.freeze(
  Object.keys(S2_PROMPT_TEMPLATE_SLOTS) as S2PromptTemplateSlotKey[],
);

const RelativeAssetPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((p) => !p.startsWith("/") && !p.includes("\\") && !p.includes("..") && !p.includes("\u0000"), {
    message: "Asset path must be a safe relative path without '..' or backslashes",
  });

const S2PromptTemplatesShape = Object.fromEntries(
  S2_PROMPT_TEMPLATE_SLOT_KEYS.map((key) => [
    key,
    z.string().trim().min(1).max(S2_PROMPT_TEMPLATE_SLOTS[key].maxChars).optional(),
  ]),
) as {
  [K in S2PromptTemplateSlotKey]: z.ZodOptional<z.ZodString>;
};

export const S2PromptTemplatesSchema = z.object(S2PromptTemplatesShape).strict();
export type S2PromptTemplates = z.infer<typeof S2PromptTemplatesSchema>;

export const S2PromptBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    systemPreamble: z.string().trim().min(1).max(16_000),
    toolPrompts: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), S2ToolPromptEntrySchema),
    compaction: S2CompactionPromptsSchema,
    templates: S2PromptTemplatesSchema.default({}),
  })
  .strict();
export type S2PromptBundle = z.infer<typeof S2PromptBundleSchema>;

const S2PromptManifestTemplatesShape = Object.fromEntries(
  S2_PROMPT_TEMPLATE_SLOT_KEYS.map((key) => [key, RelativeAssetPathSchema.optional()]),
) as {
  [K in S2PromptTemplateSlotKey]: z.ZodOptional<typeof RelativeAssetPathSchema>;
};

export const S2PromptManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    systemPreambleFile: RelativeAssetPathSchema.default(S2_PROMPT_CORE_DEFAULT_FILES.systemPreambleFile),
    toolsFile: RelativeAssetPathSchema.default(S2_PROMPT_CORE_DEFAULT_FILES.toolsFile),
    compactionSystemFile: RelativeAssetPathSchema.default(S2_PROMPT_CORE_DEFAULT_FILES.compactionSystemFile),
    compactionFile: RelativeAssetPathSchema.default(S2_PROMPT_CORE_DEFAULT_FILES.compactionFile),
    compactionUpdateFile: RelativeAssetPathSchema.default(S2_PROMPT_CORE_DEFAULT_FILES.compactionUpdateFile),
    templates: z.object(S2PromptManifestTemplatesShape).strict().default({}),
  })
  .strict();
export type S2PromptManifest = z.infer<typeof S2PromptManifestSchema>;

export const S2AssetSnapshotMetaSchema = z
  .object({
    versionSeq: z.number().int().min(1),
    promptBundleHash: Sha256HexSchema,
    policyHash: Sha256HexSchema,
    loadedAtMs: z.number().int().nonnegative(),
    slotSources: z.record(z.string().min(1).max(64), z.enum(["default", "override", "fallback"])),
    lastReloadError: z.string().max(1000).nullable().default(null),
  })
  .strict();
export type S2AssetSnapshotMeta = z.infer<typeof S2AssetSnapshotMetaSchema>;
