import { z } from "zod";
import { IdSchema } from "./common.ts";
import { EXPLICIT_TURN_SPEND_CAP_MAX_USD, EXPLICIT_TURN_SPEND_CAP_MIN_USD } from "./v04-bots.ts";
import { IsolatedRecipeTagSchema, IsolationMaskConfigSchema } from "./v04-waveB-isolated.ts";
import { S2SoftHarnessPolicyOverrideSchema } from "./v05-s2-policy.ts";

export const VerificationRecipeKindSchema = z.enum([
  "checklist",
  "sandbox_command",
  "artifact_schema",
  "external_gate",
]);
export type VerificationRecipeKind = z.infer<typeof VerificationRecipeKindSchema>;

const CommandArgTokenSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => !s.includes("\u0000"), "commandArgv token must not contain NUL bytes");

export const VerificationRecipeSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(160),
    description: z.string().max(1000).optional(),
    kind: VerificationRecipeKindSchema,
    commandArgv: z.array(CommandArgTokenSchema).min(1).max(32).optional(),
    assertions: z.array(z.string().trim().min(1).max(500)).max(32).optional(),
    requireHardSandbox: z.literal(true).default(true),
    timeoutMs: z.number().int().min(100).max(300_000).default(30_000),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === "sandbox_command" && (!val.commandArgv || val.commandArgv.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["commandArgv"],
        message: "sandbox_command verification recipe requires a non-empty commandArgv array",
      });
    }
  });
export type VerificationRecipe = z.infer<typeof VerificationRecipeSchema>;

export const ReviewRecipeSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(160),
    recipeTag: IsolatedRecipeTagSchema,
    instructionTemplate: z.string().trim().min(1).max(4000),
    mask: IsolationMaskConfigSchema.default({
      maskPaths: true,
      maskIdentityHeaders: true,
      stripPatterns: [],
      sealBeforeReveal: true,
    }),
    requiredBeforePublish: z.boolean().default(false),
  })
  .strict();
export type ReviewRecipe = z.infer<typeof ReviewRecipeSchema>;

export const RemoteComputeGateSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(160),
    nodeId: IdSchema,
    maxEffectClass: z.enum(["pure_read", "reversible"]).default("reversible"),
    maxCostUsdPerRun: z
      .number()
      .finite()
      .min(EXPLICIT_TURN_SPEND_CAP_MIN_USD)
      .max(EXPLICIT_TURN_SPEND_CAP_MAX_USD)
      .nullable()
      .default(null),
    requireOutboundLeakFirewall: z.boolean().default(true),
  })
  .strict();
export type RemoteComputeGate = z.infer<typeof RemoteComputeGateSchema>;

export const WorktreeIsolationStrategySchema = z.enum(["copy_on_write", "vcs_worktree", "temp_snapshot"]);
export type WorktreeIsolationStrategy = z.infer<typeof WorktreeIsolationStrategySchema>;

export const WorktreeIsolationConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    allowNativeCliWorktreeWrite: z.boolean().default(false),
    strategy: WorktreeIsolationStrategySchema.default("copy_on_write"),
    requireCleanDiffBeforeMerge: z.boolean().default(true),
    requireOutboundLeakFirewall: z.boolean().default(true),
  })
  .strict();
export type WorktreeIsolationConfig = z.infer<typeof WorktreeIsolationConfigSchema>;

const SAFE_TOP_LEVEL_INSTRUCTION_FILE_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:md|txt)$/i;

const SpaceInstructionFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (s) => SAFE_TOP_LEVEL_INSTRUCTION_FILE_RX.test(s) && !s.includes(".."),
    "instructionFiles entry must be a top-level non-dotfile .md or .txt filename (no paths or dotfiles)",
  );

export const SpaceCapabilitiesSchema = z
  .object({
    verificationRecipes: z.array(VerificationRecipeSchema).max(32).default([]),
    reviewRecipes: z.array(ReviewRecipeSchema).max(32).default([]),
    remoteComputeGates: z.array(RemoteComputeGateSchema).max(16).default([]),
    worktreeIsolation: WorktreeIsolationConfigSchema.optional(),
    allowedFallbackProviders: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
    customInstructions: z.string().max(16_000).optional(),
    instructionFiles: z.array(SpaceInstructionFileNameSchema).max(8).optional(),
    harnessPolicyOverride: S2SoftHarnessPolicyOverrideSchema.optional(),
  })
  .strict();
export type SpaceCapabilities = z.infer<typeof SpaceCapabilitiesSchema>;

export const DEFAULT_LEGACY_CODE_WORKTREE: WorktreeIsolationConfig = {
  enabled: true,
  allowNativeCliWorktreeWrite: false,
  strategy: "vcs_worktree",
  requireCleanDiffBeforeMerge: true,
  requireOutboundLeakFirewall: true,
};

/**
 * Bidirectional derivation between legacy `isCodeSpace` and composable `capabilities.worktreeIsolation`.
 */
export function resolveSpaceCodeAndCapabilities(input: {
  isCodeSpace?: boolean;
  capabilities?: SpaceCapabilities;
}): { isCodeSpace: boolean; capabilities: SpaceCapabilities | undefined } {
  if (input.capabilities !== undefined) {
    const parsedCaps = SpaceCapabilitiesSchema.parse(input.capabilities);
    const derivedIsCode =
      input.isCodeSpace !== undefined
        ? input.isCodeSpace
        : parsedCaps.worktreeIsolation?.enabled === true;
    return { isCodeSpace: derivedIsCode, capabilities: parsedCaps };
  }
  if (input.isCodeSpace === true) {
    return {
      isCodeSpace: true,
      capabilities: SpaceCapabilitiesSchema.parse({
        worktreeIsolation: DEFAULT_LEGACY_CODE_WORKTREE,
      }),
    };
  }
  return { isCodeSpace: false, capabilities: undefined };
}
