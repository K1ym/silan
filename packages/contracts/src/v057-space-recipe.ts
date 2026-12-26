import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import {
  ReviewRecipeSchema,
  VerificationRecipeSchema,
  WorktreeIsolationStrategySchema,
} from "./space-capabilities.ts";
import {
  PlaybookAcceptancePredicateSchema,
  PlaybookInputSlotSchema,
  PlaybookStepV2Schema,
} from "./v05-playbook.ts";
import { SurfaceSpecV1Schema } from "./v055-surface.ts";

// ============================================================================
// Silan v0.7 BE-W5-C: Browser-Safe Portable Space Recipes & Proactive Triggers
// (100% browser-safe, zero Node globals/dependencies, domain-neutral)
// ============================================================================

const UTF8_ENCODER = new TextEncoder();
export const MAX_SPACE_RECIPE_PACKAGE_BYTES = 512 * 1024;
const SAFE_TOP_LEVEL_INSTRUCTION_FILE_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:md|txt)$/i;

const PortableInstructionFileNameSchema = z
  .string().trim().min(1).max(128)
  .refine(
    (s) => SAFE_TOP_LEVEL_INSTRUCTION_FILE_RX.test(s) && !s.includes(".."),
    "instructionFiles entry must be a top-level non-dotfile .md or .txt filename",
  );

// --- 1. Proactive Trigger Engine Contracts (Default OFF per Space) ---

export const PROACTIVE_TRIGGER_EVENT_KINDS = ["email_reply", "calendar_change", "routine_tick"] as const;
export const ProactiveTriggerEventKindSchema = z.enum(PROACTIVE_TRIGGER_EVENT_KINDS);
export type ProactiveTriggerEventKind = z.infer<typeof ProactiveTriggerEventKindSchema>;

export const PROACTIVE_TRIGGER_ACTION_KINDS = ["margin_note", "email_reply_draft", "skipped", "blocked"] as const;
export const ProactiveTriggerActionKindSchema = z.enum(PROACTIVE_TRIGGER_ACTION_KINDS);
export type ProactiveTriggerActionKind = z.infer<typeof ProactiveTriggerActionKindSchema>;

export const PROACTIVE_TRIGGER_RUN_STATUSES = [
  "completed",
  "skipped_disabled",
  "skipped_foreground_active",
  "skipped_budget",
  "skipped_no_match",
  "blocked_leak_firewall",
  "aborted",
] as const;
export const ProactiveTriggerRunStatusSchema = z.enum(PROACTIVE_TRIGGER_RUN_STATUSES);
export type ProactiveTriggerRunStatus = z.infer<typeof ProactiveTriggerRunStatusSchema>;

export const ProactiveTriggerConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    emailReplyEnabled: z.boolean().default(false),
    calendarChangeEnabled: z.boolean().default(false),
    routineIntervalMs: z.number().int().min(60_000).max(7 * 86_400_000).default(30 * 60_000),
    allowDraftReplies: z.boolean().default(false),
    allowMarginNotes: z.boolean().default(true),
    maxActionsPerTick: z.number().int().min(1).max(10).default(3),
    updatedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type ProactiveTriggerConfig = z.infer<typeof ProactiveTriggerConfigSchema>;

export const UpdateProactiveTriggerConfigBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    emailReplyEnabled: z.boolean().optional(),
    calendarChangeEnabled: z.boolean().optional(),
    routineIntervalMs: z.number().int().min(60_000).max(7 * 86_400_000).optional(),
    allowDraftReplies: z.boolean().optional(),
    allowMarginNotes: z.boolean().optional(),
    maxActionsPerTick: z.number().int().min(1).max(10).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "At least one proactive trigger setting must be specified");
export type UpdateProactiveTriggerConfigBody = z.infer<typeof UpdateProactiveTriggerConfigBodySchema>;

export const ProactiveEmailReplyEventSchema = z
  .object({
    kind: z.literal("email_reply"),
    eventId: IdSchema.optional(),
    accountId: IdSchema.optional(),
    mailbox: z.string().trim().min(1).max(128).optional(),
    uid: z.number().int().nonnegative().optional(),
    messageId: z.string().trim().min(1).max(512).optional(),
    from: z.string().trim().min(1).max(320),
    to: z.array(z.string().trim().min(1).max(320)).max(32).default([]),
    subject: z.string().max(998),
    textBody: z.string().max(64_000),
    occurredAtMs: NonNegativeEpochMsSchema.optional(),
    replyToAddress: z.string().trim().min(1).max(320).optional(),
    suggestedReplyText: z.string().max(32_000).optional(),
    preferredAction: z.enum(["auto", "margin_note", "email_reply_draft"]).default("auto"),
    estimatedCostUsd: z.number().finite().nonnegative().max(10).optional(),
  })
  .strict();
export type ProactiveEmailReplyEvent = z.infer<typeof ProactiveEmailReplyEventSchema>;
export type ProactiveEmailReplyEventInput = z.input<typeof ProactiveEmailReplyEventSchema>;

export const ProactiveCalendarChangeEventSchema = z
  .object({
    kind: z.literal("calendar_change"),
    eventId: IdSchema.optional(),
    accountId: IdSchema.optional(),
    calendarUrl: z.string().trim().min(1).max(1024).optional(),
    remoteUid: z.string().trim().min(1).max(512),
    remoteEtag: z.string().max(512).nullable().optional(),
    summary: z.string().trim().min(1).max(512),
    description: z.string().max(32_000).default(""),
    location: z.string().max(512).default(""),
    startMs: NonNegativeEpochMsSchema,
    endMs: NonNegativeEpochMsSchema,
    changeKind: z.enum(["created", "updated", "conflict", "cancelled"]).default("updated"),
    conflictingEventSummary: z.string().trim().min(1).max(512).optional(),
    organizerEmail: z.string().trim().min(1).max(320).optional(),
    suggestedReplyText: z.string().max(32_000).optional(),
    preferredAction: z.enum(["auto", "margin_note", "email_reply_draft"]).default("auto"),
    estimatedCostUsd: z.number().finite().nonnegative().max(10).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.endMs < v.startMs) ctx.addIssue({ code: "custom", path: ["endMs"], message: "endMs must be >= startMs" });
  });
export type ProactiveCalendarChangeEvent = z.infer<typeof ProactiveCalendarChangeEventSchema>;
export type ProactiveCalendarChangeEventInput = z.input<typeof ProactiveCalendarChangeEventSchema>;

export const ProactiveRoutineTickEventSchema = z
  .object({
    kind: z.literal("routine_tick"),
    eventId: IdSchema.optional(),
    noteId: IdSchema.optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    force: z.boolean().optional(),
    estimatedCostUsd: z.number().finite().nonnegative().max(10).optional(),
  })
  .strict();
export type ProactiveRoutineTickEvent = z.infer<typeof ProactiveRoutineTickEventSchema>;

export const ProactiveTriggerEventSchema = z.discriminatedUnion("kind", [
  ProactiveEmailReplyEventSchema,
  ProactiveCalendarChangeEventSchema,
  ProactiveRoutineTickEventSchema,
]);
export type ProactiveTriggerEvent = z.infer<typeof ProactiveTriggerEventSchema>;

export const ProactiveTriggerRunRecordSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    triggerKind: ProactiveTriggerEventKindSchema,
    actionKind: ProactiveTriggerActionKindSchema,
    status: ProactiveTriggerRunStatusSchema,
    summary: z.string().trim().min(1).max(600),
    marginNoteId: IdSchema.nullable().default(null),
    draftId: IdSchema.nullable().default(null),
    effectId: IdSchema.nullable().default(null),
    effectState: z.string().trim().min(1).max(64).nullable().default(null),
    spentCostUsd: z.number().finite().nonnegative().default(0),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ProactiveTriggerRunRecord = z.infer<typeof ProactiveTriggerRunRecordSchema>;

// --- 2. Portable Space Recipe Package Contracts (Whitelist-Only, Zero Secrets/Paths) ---

export const SpaceRecipeGuidanceSchema = z
  .object({
    purpose: z.string().max(2000).optional(),
    customInstructions: z.string().max(16_000).optional(),
    instructionFiles: z.array(PortableInstructionFileNameSchema).max(8).default([]),
    starterChecklist: z.array(z.string().trim().min(1).max(300)).max(24).default([]),
  })
  .strict();
export type SpaceRecipeGuidance = z.infer<typeof SpaceRecipeGuidanceSchema>;

export const PortableWorktreeIsolationTemplateSchema = z
  .object({
    enabled: z.boolean().default(false),
    allowNativeCliWorktreeWrite: z.literal(false).default(false),
    strategy: WorktreeIsolationStrategySchema.default("copy_on_write"),
    requireCleanDiffBeforeMerge: z.literal(true).default(true),
    requireOutboundLeakFirewall: z.literal(true).default(true),
  })
  .strict();
export type PortableWorktreeIsolationTemplate = z.infer<typeof PortableWorktreeIsolationTemplateSchema>;

export const PortableSpaceCapabilitiesTemplateSchema = z
  .object({
    verificationRecipes: z.array(VerificationRecipeSchema).max(32).default([]),
    reviewRecipes: z.array(ReviewRecipeSchema).max(32).default([]),
    worktreeIsolation: PortableWorktreeIsolationTemplateSchema.optional(),
    customInstructions: z.string().max(16_000).optional(),
    instructionFiles: z.array(PortableInstructionFileNameSchema).max(8).optional(),
  })
  .strict();
export type PortableSpaceCapabilitiesTemplate = z.infer<typeof PortableSpaceCapabilitiesTemplateSchema>;

export const PortablePlaybookStepTemplateSchema = PlaybookStepV2Schema.extend({
  botId: z.literal(null).default(null),
  harnessPolicyOverride: z.undefined().optional(),
}).strict();
export type PortablePlaybookStepTemplate = z.infer<typeof PortablePlaybookStepTemplateSchema>;

export const PortablePlaybookV2TemplateSchema = z
  .object({
    slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(1200),
    status: z.enum(["draft", "published"]).default("published"),
    inputs: z.array(PlaybookInputSlotSchema).max(24).default([]),
    steps: z.array(PortablePlaybookStepTemplateSchema).min(1).max(32),
    acceptancePredicates: z.array(PlaybookAcceptancePredicateSchema).min(1).max(32),
    replanHints: z.array(z.string().trim().min(1).max(400)).max(24).default([]),
  })
  .strict();
export type PortablePlaybookV2Template = z.infer<typeof PortablePlaybookV2TemplateSchema>;

export const PortableSurfaceTemplateSchema = z
  .object({
    templateId: IdSchema,
    canvasTitle: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(500).optional(),
    spec: SurfaceSpecV1Schema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.spec.provenance !== undefined) {
      ctx.addIssue({ code: "custom", path: ["spec", "provenance"], message: "Portable SurfaceSpec template must omit provenance" });
    }
    if (val.spec.binding?.spaceId !== undefined || val.spec.binding?.noteId !== undefined) {
      ctx.addIssue({ code: "custom", path: ["spec", "binding"], message: "Portable SurfaceSpec binding must omit spaceId and noteId" });
    }
  });
export type PortableSurfaceTemplate = z.infer<typeof PortableSurfaceTemplateSchema>;

/** Forced fail-safe defaults: every imported Space starts with proactive triggers and external connectors OFF. */
export const SpaceRecipeProactiveDefaultsSchema = z
  .object({
    enabled: z.literal(false).default(false),
    emailReplyEnabled: z.literal(false).default(false),
    calendarChangeEnabled: z.literal(false).default(false),
    allowDraftReplies: z.literal(false).default(false),
    allowMarginNotes: z.boolean().default(true),
    routineIntervalMs: z.number().int().min(60_000).max(7 * 86_400_000).default(30 * 60_000),
    externalConnectorsEnabled: z.literal(false).default(false),
    mountedFoldersCount: z.literal(0).default(0),
  })
  .strict();
export type SpaceRecipeProactiveDefaults = z.infer<typeof SpaceRecipeProactiveDefaultsSchema>;

/** Whitelist-only portable Space Recipe package (zero secrets, Vault refs, host paths, credentials, or memories). */
export const SpaceRecipePackageSchema = z
  .object({
    schemaVersion: z.literal(1),
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).default(""),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    guidance: SpaceRecipeGuidanceSchema.default({ instructionFiles: [], starterChecklist: [] }),
    capabilities: PortableSpaceCapabilitiesTemplateSchema.default({ verificationRecipes: [], reviewRecipes: [] }),
    playbooks: z.array(PortablePlaybookV2TemplateSchema).max(32).default([]),
    surfaceTemplates: z.array(PortableSurfaceTemplateSchema).max(32).default([]),
    proactiveDefaults: SpaceRecipeProactiveDefaultsSchema.default({
      enabled: false,
      emailReplyEnabled: false,
      calendarChangeEnabled: false,
      allowDraftReplies: false,
      allowMarginNotes: true,
      routineIntervalMs: 30 * 60_000,
      externalConnectorsEnabled: false,
      mountedFoldersCount: 0,
    }),
    exportedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (UTF8_ENCODER.encode(JSON.stringify(val)).length > MAX_SPACE_RECIPE_PACKAGE_BYTES) {
      ctx.addIssue({ code: "custom", message: `SpaceRecipePackage exceeds max size (${MAX_SPACE_RECIPE_PACKAGE_BYTES} UTF-8 bytes)` });
    }
  });
export type SpaceRecipePackage = z.infer<typeof SpaceRecipePackageSchema>;

export const ImportSpaceRecipeBodySchema = z
  .object({
    recipe: SpaceRecipePackageSchema,
    spaceId: SpaceIdSchema.optional(),
    spaceName: z.string().trim().min(1).max(160).optional(),
    targetSpaceId: SpaceIdSchema.optional(),
  })
  .strict();
export type ImportSpaceRecipeBody = z.infer<typeof ImportSpaceRecipeBodySchema>;
