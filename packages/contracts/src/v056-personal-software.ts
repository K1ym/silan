import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import {
  FormulaIdentifierSchema,
  isForbiddenSurfaceIdentifier,
  validateSafeSurfaceFormula,
} from "./v055-surface-formula.ts";
import {
  ParameterTunerDerivedSchema,
  ParameterTunerInputSchema,
  SurfaceDataBindingSchema,
  SurfaceDataBindingSourceSchema,
  SurfaceSpecV1Schema,
} from "./v055-surface.ts";

// ============================================================================
// Silan v0.5.6 BE-W3-B: C1 Personal Software Evolution Contracts (100% Browser-Safe)
// Three-Layer Separation (Rule x Human Overrides x Immutable Historical Records),
// Zero-Privilege-Escalation Rule Evolution, Today Pinned Widgets & Honest Share Withdrawal.
// ============================================================================

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

const SafeParamKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !CONTROL_CHAR_RX.test(v), "Parameter key must not contain control characters")
  .refine((v) => !isForbiddenSurfaceIdentifier(v), "Forbidden identifier");

export const PersonalSoftwareScalarSchema = z.union([
  z.number().finite(),
  z
    .string()
    .max(500)
    .refine((v) => !CONTROL_CHAR_RX.test(v), "Scalar string must not contain control characters"),
  z.boolean(),
  z.null(),
]);
export type PersonalSoftwareScalar = z.infer<typeof PersonalSoftwareScalarSchema>;

function strictSafeRecord<K extends z.ZodType<string>, V extends z.ZodTypeAny>(keySchema: K, valueSchema: V) {
  return z
    .unknown()
    .superRefine((val, ctx) => {
      if (!val || typeof val !== "object" || Array.isArray(val)) return;
      for (const key of Object.keys(val as Record<string, unknown>)) {
        if (isForbiddenSurfaceIdentifier(key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `Forbidden identifier '${key}' in record keys`,
          });
        }
      }
    })
    .pipe(z.record(keySchema, valueSchema));
}

export const PersonalSoftwareParamMapSchema = strictSafeRecord(
  SafeParamKeySchema,
  PersonalSoftwareScalarSchema,
).refine((rec) => Object.keys(rec).length <= 64, "Parameter map exceeds max 64 entries");
export type PersonalSoftwareParamMap = z.infer<typeof PersonalSoftwareParamMapSchema>;

export const PersonalSoftwareDerivedOutputMapSchema = strictSafeRecord(
  FormulaIdentifierSchema,
  z.number().finite().nullable(),
).refine((rec) => Object.keys(rec).length <= 32, "Derived outputs exceed max 32 entries");
export type PersonalSoftwareDerivedOutputMap = z.infer<typeof PersonalSoftwareDerivedOutputMapSchema>;

// --- 1. Three-Layer Separation Contract ---

export const PersonalSoftwareRuleLayerSchema = z
  .object({
    ruleVersion: z.number().int().min(1).default(1),
    extraInputs: z.array(ParameterTunerInputSchema).max(24).default([]),
    derivedFormulas: z.array(ParameterTunerDerivedSchema).max(24),
    privilegeDelta: z.literal("none").default("none"),
    grantedNewCapabilities: z.tuple([]).default([]),
    updatedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const inputIds = new Set<string>();
    val.extraInputs.forEach((inp, idx) => {
      if (inputIds.has(inp.id)) {
        ctx.addIssue({ code: "custom", path: ["extraInputs", idx, "id"], message: `Duplicate input id '${inp.id}'` });
      }
      inputIds.add(inp.id);
    });
    const derivedIds = new Set<string>();
    val.derivedFormulas.forEach((der, idx) => {
      if (derivedIds.has(der.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["derivedFormulas", idx, "id"],
          message: `Duplicate derived id '${der.id}'`,
        });
      }
      derivedIds.add(der.id);
      const check = validateSafeSurfaceFormula(der.formula);
      if (!check.ok) {
        ctx.addIssue({
          code: "custom",
          path: ["derivedFormulas", idx, "formula"],
          message: `Unsafe or invalid formula: ${check.error}`,
        });
      }
    });
  });
export type PersonalSoftwareRuleLayer = z.infer<typeof PersonalSoftwareRuleLayerSchema>;

export const PersonalSoftwareHumanOverrideLayerSchema = z
  .object({
    manualOverrides: PersonalSoftwareParamMapSchema.default({}),
    lockedByHuman: z.literal(true).default(true),
    lockedByActorId: IdSchema.optional(),
    lockedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type PersonalSoftwareHumanOverrideLayer = z.infer<typeof PersonalSoftwareHumanOverrideLayerSchema>;

export const PersonalSoftwareHistoricalRecordSchema = z
  .object({
    recordId: IdSchema,
    label: z.string().trim().min(1).max(200),
    ruleVersionUsed: z.number().int().min(1),
    inputsSnapshot: PersonalSoftwareParamMapSchema,
    derivedOutputs: PersonalSoftwareDerivedOutputMapSchema,
    manualOverridesSnapshot: PersonalSoftwareParamMapSchema.optional(),
    immutable: z.literal(true).default(true),
    note: z.string().trim().min(1).max(500).optional(),
    savedByActorId: IdSchema.optional(),
    savedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PersonalSoftwareHistoricalRecord = z.infer<typeof PersonalSoftwareHistoricalRecordSchema>;

export const PersonalSoftwareHistoricalRecordsLayerSchema = z
  .object({
    records: z.array(PersonalSoftwareHistoricalRecordSchema).max(500).default([]),
  })
  .strict();
export type PersonalSoftwareHistoricalRecordsLayer = z.infer<typeof PersonalSoftwareHistoricalRecordsLayerSchema>;

export const PersonalSoftwareArtifactLayersSchema = z
  .object({
    version: z.literal(1).default(1),
    artifactId: IdSchema,
    spaceId: SpaceIdSchema,
    canvasId: IdSchema.optional(),
    nodeId: IdSchema.optional(),
    ruleLayer: PersonalSoftwareRuleLayerSchema,
    humanOverrideLayer: PersonalSoftwareHumanOverrideLayerSchema,
    historicalRecordsLayer: PersonalSoftwareHistoricalRecordsLayerSchema,
  })
  .strict();
export type PersonalSoftwareArtifactLayers = z.infer<typeof PersonalSoftwareArtifactLayersSchema>;

export const SavePersonalAppRecordBodySchema = z
  .object({
    recordId: IdSchema.optional(),
    label: z.string().trim().min(1).max(200),
    inputOverrides: PersonalSoftwareParamMapSchema.optional(),
    lockManualOverrides: z.boolean().optional(),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type SavePersonalAppRecordBody = z.infer<typeof SavePersonalAppRecordBodySchema>;

// --- 2. Zero-Privilege-Escalation Rule Evolution Contracts ---

export const SurfaceRuleEvolutionProposalSchema = z
  .object({
    proposalId: IdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().min(1).max(500),
    addInputs: z.array(ParameterTunerInputSchema).max(12).default([]),
    updateDerived: z.array(ParameterTunerDerivedSchema).min(1).max(24),
    privilegeDelta: z.literal("none").default("none"),
    grantedNewCapabilities: z.tuple([]).default([]),
    requestsDirectoryAccess: z.literal(false).default(false),
    requestsExternalEgress: z.literal(false).default(false),
    requestsScriptExecution: z.literal(false).default(false),
  })
  .strict()
  .superRefine((val, ctx) => {
    const inputIds = new Set<string>();
    val.addInputs.forEach((inp, idx) => {
      if (inputIds.has(inp.id)) {
        ctx.addIssue({ code: "custom", path: ["addInputs", idx, "id"], message: `Duplicate input id '${inp.id}'` });
      }
      inputIds.add(inp.id);
    });
    const derivedIds = new Set<string>();
    val.updateDerived.forEach((der, idx) => {
      if (derivedIds.has(der.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["updateDerived", idx, "id"],
          message: `Duplicate derived id '${der.id}'`,
        });
      }
      derivedIds.add(der.id);
      const check = validateSafeSurfaceFormula(der.formula);
      if (!check.ok) {
        ctx.addIssue({
          code: "custom",
          path: ["updateDerived", idx, "formula"],
          message: `Unsafe or invalid formula: ${check.error}`,
        });
      }
    });
  });
export type SurfaceRuleEvolutionProposal = z.infer<typeof SurfaceRuleEvolutionProposalSchema>;

export const PreviewSurfaceRuleEvolutionBodySchema = z
  .object({
    proposal: SurfaceRuleEvolutionProposalSchema,
    activeInputValues: PersonalSoftwareParamMapSchema.optional(),
  })
  .strict();
export type PreviewSurfaceRuleEvolutionBody = z.infer<typeof PreviewSurfaceRuleEvolutionBodySchema>;

export const SurfaceRuleEvolutionPreviewSchema = z
  .object({
    proposalId: IdSchema,
    canvasId: IdSchema,
    nodeId: IdSchema,
    currentRuleVersion: z.number().int().min(1),
    proposedRuleVersion: z.number().int().min(2),
    privilegeDelta: z.literal("none"),
    grantedNewCapabilities: z.tuple([]),
    preservedHumanOverrides: PersonalSoftwareParamMapSchema,
    untouchedHistoricalRecordIds: z.array(IdSchema),
    activeBeforeOutputs: PersonalSoftwareDerivedOutputMapSchema,
    activeAfterOutputs: PersonalSoftwareDerivedOutputMapSchema,
    previewSpec: SurfaceSpecV1Schema,
    previewMarkdown: z.string().min(1),
    persistedToDisk: z.literal(false),
  })
  .strict();
export type SurfaceRuleEvolutionPreview = z.infer<typeof SurfaceRuleEvolutionPreviewSchema>;

export const ResolveSurfaceRuleEvolutionBodySchema = z
  .object({
    decision: z.enum(["adopt", "reject"]),
    proposal: SurfaceRuleEvolutionProposalSchema,
    applyToActiveRecord: z.boolean().default(true),
    activeRecordLabel: z.string().trim().min(1).max(200).optional(),
    activeInputValues: PersonalSoftwareParamMapSchema.optional(),
    baseRevision: z.number().int().min(1).optional(),
  })
  .strict();
export type ResolveSurfaceRuleEvolutionBody = z.infer<typeof ResolveSurfaceRuleEvolutionBodySchema>;

export const ResolveSurfaceRuleEvolutionResultSchema = z
  .object({
    decision: z.enum(["adopt", "reject"]),
    applied: z.boolean(),
    ruleVersion: z.number().int().min(1),
    privilegeDelta: z.literal("none"),
    grantedNewCapabilities: z.tuple([]),
    preservedHumanOverrides: PersonalSoftwareParamMapSchema,
    untouchedHistoricalRecordCount: z.number().int().nonnegative(),
    activeOutputs: PersonalSoftwareDerivedOutputMapSchema,
    updatedSpec: SurfaceSpecV1Schema,
    canvasRevision: z.number().int().min(1),
    savedActiveRecord: PersonalSoftwareHistoricalRecordSchema.nullable().default(null),
  })
  .strict();
export type ResolveSurfaceRuleEvolutionResult = z.infer<typeof ResolveSurfaceRuleEvolutionResultSchema>;

// --- 3. Read-Only Local Surface Data Binding Evaluation ---

export const EvaluateSurfaceBindingBodySchema = z
  .object({
    binding: SurfaceDataBindingSchema,
  })
  .strict();
export type EvaluateSurfaceBindingBody = z.infer<typeof EvaluateSurfaceBindingBodySchema>;

const SafeBindingRowValueSchema = z.union([
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(128)).max(32),
]);

export const EvaluateSurfaceBindingResultSchema = z
  .object({
    source: SurfaceDataBindingSourceSchema,
    spaceId: SpaceIdSchema,
    readOnly: z.literal(true),
    allowArbitraryJsExpression: z.literal(false),
    totalMatched: z.number().int().nonnegative(),
    returnedCount: z.number().int().nonnegative(),
    items: z.array(strictSafeRecord(SafeParamKeySchema, SafeBindingRowValueSchema)).max(100),
    evaluatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type EvaluateSurfaceBindingResult = z.infer<typeof EvaluateSurfaceBindingResultSchema>;

// --- 4. Today Pinned Read-Only Widgets (Anti-Dashboardization Soft Cap = 4) ---

export const RECOMMENDED_MAX_TODAY_WIDGETS = 4 as const;

export const TodayPinnedWidgetSchema = z
  .object({
    id: IdSchema,
    title: z.string().trim().min(1).max(200),
    position: z.number().int().nonnegative(),
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    sourceCompartmentId: CompartmentIdSchema,
    canvasId: IdSchema.nullable().default(null),
    noteId: IdSchema.nullable().default(null),
    nodeId: IdSchema.nullable().default(null),
    surfaceSpec: SurfaceSpecV1Schema,
    binding: SurfaceDataBindingSchema.nullable().default(null),
    pinnedByActorId: IdSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type TodayPinnedWidget = z.infer<typeof TodayPinnedWidgetSchema>;

export const PinTodayWidgetBodySchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    position: z.number().int().nonnegative().max(1000).optional(),
    spaceId: SpaceIdSchema,
    canvasId: IdSchema.optional(),
    noteId: IdSchema.optional(),
    nodeId: IdSchema.optional(),
    surfaceSpec: SurfaceSpecV1Schema,
    binding: SurfaceDataBindingSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.surfaceSpec.binding?.spaceId !== undefined && val.surfaceSpec.binding.spaceId !== val.spaceId) {
      ctx.addIssue({
        code: "custom",
        path: ["surfaceSpec", "binding", "spaceId"],
        message: "Widget surfaceSpec.binding.spaceId must match widget spaceId",
      });
    }
    if (val.binding?.spaceId !== undefined && val.binding.spaceId !== val.spaceId) {
      ctx.addIssue({
        code: "custom",
        path: ["binding", "spaceId"],
        message: "Widget binding.spaceId must match widget spaceId",
      });
    }
  });
export type PinTodayWidgetBody = z.infer<typeof PinTodayWidgetBodySchema>;

export const UpdateTodayWidgetBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    position: z.number().int().nonnegative().max(1000).optional(),
    surfaceSpec: SurfaceSpecV1Schema.optional(),
    binding: SurfaceDataBindingSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (v) => v.title !== undefined || v.position !== undefined || v.surfaceSpec !== undefined || v.binding !== undefined,
    "Update requires at least one of title, position, surfaceSpec, or binding",
  );
export type UpdateTodayWidgetBody = z.infer<typeof UpdateTodayWidgetBodySchema>;

export const TodayWidgetListResponseSchema = z
  .object({
    widgets: z.array(TodayPinnedWidgetSchema),
    recommendedMaxWidgets: z.literal(RECOMMENDED_MAX_TODAY_WIDGETS),
    exceedsRecommendedCap: z.boolean(),
    softCapHint: z.string().trim().min(1).max(400).nullable(),
  })
  .strict();
export type TodayWidgetListResponse = z.infer<typeof TodayWidgetListResponseSchema>;

// --- 5. Scoped Shared Space Honest Share Withdrawal Receipt ---

export const WithdrawSharedSpaceBodySchema = z
  .object({
    targetPubId: z.string().trim().min(8).max(128).optional(),
    withdrawWholeSpace: z.boolean().optional(),
    reason: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
export type WithdrawSharedSpaceBody = z.infer<typeof WithdrawSharedSpaceBodySchema>;

export const SharedSpaceWithdrawalReceiptSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    shareWithdrawn: z.literal(true),
    wholeSpaceWithdrawn: z.boolean(),
    newKeyEpoch: z.number().int().min(2),
    revokedMemberPubIds: z.array(z.string().trim().min(1).max(128)),
    incrementalSyncBlocked: z.literal(true),
    revokedMemberOrShareAtMs: NonNegativeEpochMsSchema,
    previouslyDisclosedCannotBeRecalled: z.literal(true),
    honestBoundaryNote: z.string().trim().min(1).max(1000),
  })
  .strict();
export type SharedSpaceWithdrawalReceipt = z.infer<typeof SharedSpaceWithdrawalReceiptSchema>;
