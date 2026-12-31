import { z } from "zod";
import rawS2ToolCatalog from "../../../config/s2/tool-catalog.json" with { type: "json" };
import type { CapToken, Right } from "../../kernel/src/index.ts";
import {
  IdSchema, S2BotCreateArgsSchema, S2CanvasCreateArgsSchema, S2DocSearchArgsSchema,
  S2FileExpectedPreStateSchema, S2FilesPatchBatchInputSchema, S2NoteCreateArgsSchema,
  S2NoteEditOpSchema, S2SandboxComputeArgsSchema, S2ToolNameSchema, S2_HARD_KERNEL_CEILINGS,
  S2_MAX_COEDIT_TARGETS, S2_TOOL_NAMES, WorkspaceGrantRequestedTermSchema,
  type S2BotCreateArgs, type S2CanvasCreateArgs, type S2DocSearchArgs, type S2FilesPatchBatchInput,
  type S2NoteCreateArgs, type S2NoteEditOp, type S2SandboxComputeArgs,
  type S2SoftHarnessPolicy, type S2ToolName, type WorkspaceGrantProposal, type WorkspaceGrantRevokeProposal,
} from "../../contracts/src/index.ts";

export {
  S2BotCreateArgsSchema, S2CanvasCreateArgsSchema, S2DocSearchArgsSchema,
  S2NoteCreateArgsSchema, S2SandboxComputeArgsSchema,
  type S2BotCreateArgs, type S2CanvasCreateArgs, type S2DocSearchArgs,
  type S2NoteCreateArgs, type S2SandboxComputeArgs,
};

export type S2ToolEffectClass = "pure_read" | "reversible" | "irreversible";
export type S2BuiltinToolName = S2ToolName;

export const S2_DELEGATION_TOOL_NAMES = ["subtask_start", "subtask_status", "subtask_result", "subtask_cancel"] as const;
export const S2DelegationToolNameSchema = z.enum(S2_DELEGATION_TOOL_NAMES);
export type S2DelegationToolName = z.infer<typeof S2DelegationToolNameSchema>;

export const S2_NODE_TOOL_NAMES = ["node_catalog", "node_dispatch", "node_adopt_proposal"] as const;
export const S2NodeToolNameSchema = z.enum(S2_NODE_TOOL_NAMES);
export type S2NodeToolName = z.infer<typeof S2NodeToolNameSchema>;

export interface S2ToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly effectClass: S2ToolEffectClass;
  readonly requiredRight: Right;
  readonly tier: "core" | "heavy" | "extended";
  readonly priority: number;
  readonly requiresFileWrite?: boolean;
  readonly requiresSpace?: boolean;
  readonly source?: "builtin" | "mcp" | "plugin";
  readonly connectorId?: string;
  readonly rawToolName?: string;
}

export const S2DocCatalogArgsSchema = z
  .object({
    subdir: z.string().trim().max(1024).optional(),
    maxEntries: z.number().int().min(1).max(500).default(120),
    includeNotes: z.boolean().default(true),
    includeConnectors: z.boolean().default(true),
    includeGrants: z.boolean().optional(),
    includeActivity: z.boolean().optional(),
    activityAfterCursor: z.number().int().nonnegative().optional(),
    activityLimit: z.number().int().min(1).max(25).optional(),
    includeAnnotations: z.boolean().optional(),
    includeMemoryIndex: z.boolean().optional(),
  })
  .strict();
export type S2DocCatalogArgs = z.infer<typeof S2DocCatalogArgsSchema>;

export const S2DocReadWindowArgsSchema = z
  .object({
    targetKind: z.enum(["file", "note", "history_turn", "memory"]),
    path: z.string().trim().min(1).max(2048).optional(),
    noteId: IdSchema.optional(),
    sectionId: z.string().trim().min(1).max(256).optional(),
    sheet: z.string().trim().min(1).max(128).optional(),
    turnId: IdSchema.optional(),
    memoryId: IdSchema.optional(),
    conversationId: IdSchema.optional(),
    includeTraces: z.boolean().optional(),
    startLine: z.number().int().min(1).max(1_000_000).default(1),
    maxLines: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines).default(120),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.targetKind === "file" && !v.path) {
      ctx.addIssue({ code: "custom", message: "path is required when targetKind is 'file'" });
    }
    if (v.targetKind === "note" && !v.noteId) {
      ctx.addIssue({ code: "custom", message: "noteId is required when targetKind is 'note'" });
    }
    if (v.targetKind === "history_turn" && !v.turnId) {
      ctx.addIssue({ code: "custom", message: "turnId is required when targetKind is 'history_turn'" });
    }
    if (v.targetKind === "memory" && !v.memoryId) {
      ctx.addIssue({ code: "custom", message: "memoryId is required when targetKind is 'memory'" });
    }
  });
export type S2DocReadWindowArgs = z.infer<typeof S2DocReadWindowArgsSchema>;

export const S2ActivateToolsArgsSchema = z
  .object({
    toolNames: z.array(z.string().trim().min(1).max(64)).min(1).max(32),
  })
  .strict();
export type S2ActivateToolsArgs = z.infer<typeof S2ActivateToolsArgsSchema>;

export const S2RecallEvidenceArgsSchema = z
  .object({
    resultId: IdSchema,
    unit: z.enum(["chars", "lines"]).default("chars"),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(64_000).default(2000),
  })
  .strict();
export type S2RecallEvidenceArgs = z.infer<typeof S2RecallEvidenceArgsSchema>;

export const S2NotePatchBlocksArgsSchema = z
  .object({
    noteId: IdSchema,
    baseRevision: z.number().int().min(1),
    operations: z.array(S2NoteEditOpSchema).min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type S2NotePatchBlocksArgs = z.infer<typeof S2NotePatchBlocksArgsSchema>;

export const S2SpreadsheetCellValueSchema = z.union([z.string().max(32_000), z.number().finite(), z.boolean(), z.null()]);
export type S2SpreadsheetCellValue = z.infer<typeof S2SpreadsheetCellValueSchema>;

export const S2SpreadsheetSheetInputSchema = z
  .object({ name: z.string().trim().min(1).max(64), rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).max(10_000) })
  .strict();
export type S2SpreadsheetSheetInput = z.infer<typeof S2SpreadsheetSheetInputSchema>;

const S2SpreadsheetCellRefSchema = z.string().trim().regex(/^[A-Za-z]{1,4}[1-9]\d{0,5}$/, "Expected A1-style cell reference (e.g. 'B2')");

export const S2SpreadsheetEditOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("set_cells"),
    sheet: z.string().trim().min(1).max(64).optional(),
    cells: z.array(z.object({ cell: S2SpreadsheetCellRefSchema, value: S2SpreadsheetCellValueSchema }).strict()).min(1).max(500),
  }).strict(),
  z.object({
    op: z.literal("append_rows"),
    sheet: z.string().trim().min(1).max(64).optional(),
    rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).min(1).max(2000),
  }).strict(),
  z.object({
    op: z.literal("replace_row"),
    sheet: z.string().trim().min(1).max(64).optional(),
    rowIndex: z.number().int().min(1).max(50_000),
    values: z.array(S2SpreadsheetCellValueSchema).max(256),
  }).strict(),
  z.object({
    op: z.literal("upsert_sheet"),
    sheet: z.string().trim().min(1).max(64),
    rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).max(10_000),
  }).strict(),
  z.object({ op: z.literal("delete_sheet"), sheet: z.string().trim().min(1).max(64) }).strict(),
]);
export type S2SpreadsheetEditOp = z.infer<typeof S2SpreadsheetEditOpSchema>;

export const S2SpreadsheetWriteArgsSchema = z
  .object({
    path: z.string().trim().min(1).max(2048),
    summary: z.string().trim().min(1).max(500),
    sheets: z.array(S2SpreadsheetSheetInputSchema).min(1).max(32).optional(),
    operations: z.array(S2SpreadsheetEditOpSchema).min(1).max(64).optional(),
    expectedPreState: S2FileExpectedPreStateSchema.optional(),
    createParents: z.boolean().default(true),
    proposeDirectoryGrant: z.boolean().optional(),
    requestedTerm: WorkspaceGrantRequestedTermSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const modeCount = [v.sheets !== undefined, v.operations !== undefined].filter(Boolean).length;
    if (modeCount !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "Provide exactly one of 'sheets' (create/replace workbook) or 'operations' (structured revision)",
      });
    }
    if (!v.path.toLowerCase().endsWith(".xlsx")) {
      ctx.addIssue({
        code: "custom",
        path: ["path"],
        message: "spreadsheet_write target path must end with '.xlsx'",
      });
    }
  });
export type S2SpreadsheetWriteArgs = z.infer<typeof S2SpreadsheetWriteArgsSchema>;

export const S2VerifyRecipeArgsSchema = z
  .object({
    recipeId: z.string().trim().min(1).max(128).optional(),
    recipeName: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type S2VerifyRecipeArgs = z.infer<typeof S2VerifyRecipeArgsSchema>;

export const S2RequestConfirmationArgsSchema = z
  .object({
    summary: z.string().trim().min(1).max(1000),
    details: z.string().max(4000).optional(),
    proposeDirectoryGrant: z.boolean().optional(),
    proposeDirectoryRevoke: z.boolean().optional(),
    requestedTerm: WorkspaceGrantRequestedTermSchema.optional(),
    entrustmentTargetPath: z.string().trim().min(1).max(2048).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.proposeDirectoryGrant === true && v.proposeDirectoryRevoke === true) {
      ctx.addIssue({
        code: "custom",
        path: ["proposeDirectoryRevoke"],
        message: "proposeDirectoryGrant and proposeDirectoryRevoke cannot both be true",
      });
    }
    if (v.proposeDirectoryRevoke === true && v.requestedTerm !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["requestedTerm"],
        message: "requestedTerm cannot be provided when proposeDirectoryRevoke is true",
      });
    }
  });
export type S2RequestConfirmationArgs = z.infer<typeof S2RequestConfirmationArgsSchema>;

export interface S2ToolDescriptorModeOptions {
  readonly enableExplicitDirectoryGrants?: boolean;
}

const S2_BUILTIN_TOOL_SCHEMAS: Readonly<Record<S2BuiltinToolName, z.ZodTypeAny>> = Object.freeze({
  doc_catalog: S2DocCatalogArgsSchema,
  doc_read_window: S2DocReadWindowArgsSchema,
  doc_search: S2DocSearchArgsSchema,
  recall_evidence: S2RecallEvidenceArgsSchema,
  activate_tools: S2ActivateToolsArgsSchema,
  sandbox_compute: S2SandboxComputeArgsSchema,
  note_create: S2NoteCreateArgsSchema,
  note_patch_blocks: S2NotePatchBlocksArgsSchema,
  canvas_create: S2CanvasCreateArgsSchema,
  bot_create: S2BotCreateArgsSchema,
  files_patch_batch: S2FilesPatchBatchInputSchema,
  spreadsheet_write: S2SpreadsheetWriteArgsSchema,
  verify_recipe: S2VerifyRecipeArgsSchema,
  request_confirmation: S2RequestConfirmationArgsSchema,
});

interface S2ToolSecurityBinding {
  readonly effectClass: S2ToolEffectClass;
  readonly requiredRight: Right;
  readonly requiresFileWrite?: boolean;
  readonly requiresSpace?: boolean;
  readonly modeGatedProperties?: readonly string[];
}

/** Sole trusted code-owned security, effect, permission, and mode-visibility bindings (never loaded from JSON). */
const S2_TOOL_SECURITY_BINDINGS: Readonly<Record<S2BuiltinToolName, S2ToolSecurityBinding>> = Object.freeze({
  doc_catalog: { effectClass: "pure_read", requiredRight: "ReadPlain", modeGatedProperties: ["includeGrants"] },
  doc_read_window: { effectClass: "pure_read", requiredRight: "ReadPlain" },
  doc_search: { effectClass: "pure_read", requiredRight: "ReadPlain" },
  recall_evidence: { effectClass: "pure_read", requiredRight: "ReadPlain" },
  activate_tools: { effectClass: "pure_read", requiredRight: "ReadPlain" },
  sandbox_compute: { effectClass: "pure_read", requiredRight: "ReadPlain" },
  note_create: { effectClass: "reversible", requiredRight: "Commit", requiresSpace: true },
  note_patch_blocks: { effectClass: "reversible", requiredRight: "Commit", requiresSpace: true },
  canvas_create: { effectClass: "reversible", requiredRight: "Commit", requiresSpace: true },
  bot_create: { effectClass: "reversible", requiredRight: "Commit", requiresSpace: true },
  files_patch_batch: {
    effectClass: "reversible",
    requiredRight: "Commit",
    requiresFileWrite: true,
    requiresSpace: true,
    modeGatedProperties: ["proposeDirectoryGrant", "requestedTerm"],
  },
  spreadsheet_write: {
    effectClass: "reversible",
    requiredRight: "Commit",
    requiresFileWrite: true,
    requiresSpace: true,
    modeGatedProperties: ["proposeDirectoryGrant", "requestedTerm"],
  },
  verify_recipe: { effectClass: "pure_read", requiredRight: "ReadPlain", requiresSpace: true },
  request_confirmation: {
    effectClass: "irreversible",
    requiredRight: "Propose",
    requiresSpace: true,
    modeGatedProperties: ["proposeDirectoryGrant", "proposeDirectoryRevoke", "requestedTerm", "entrustmentTargetPath"],
  },
});

interface S2ExtensionToolSecurityBinding {
  readonly effectClass: S2ToolEffectClass;
  readonly requiredRight: Right;
  readonly requiresSpace: true;
  readonly requiresFileWrite?: boolean;
  readonly source: "builtin" | "plugin";
  readonly allowedCatalogTiers: readonly ("heavy" | "extended")[];
}

/** Sole trusted code-owned security, taint-source, and deferred-tier bindings for async delegation tools. */
const S2_DELEGATION_TOOL_SECURITY_BINDINGS: Readonly<Record<S2DelegationToolName, S2ExtensionToolSecurityBinding>> =
  Object.freeze({
    subtask_start: { effectClass: "reversible", requiredRight: "Propose", requiresSpace: true, source: "builtin", allowedCatalogTiers: ["heavy"] },
    subtask_status: { effectClass: "pure_read", requiredRight: "ReadPlain", requiresSpace: true, source: "builtin", allowedCatalogTiers: ["heavy"] },
    subtask_result: {
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      requiresSpace: true,
      // Marks child output as `external_untrusted` in Ring-1.5 taint lattice; config can NEVER override.
      source: "plugin",
      allowedCatalogTiers: ["heavy"],
    },
    subtask_cancel: { effectClass: "reversible", requiredRight: "Propose", requiresSpace: true, source: "builtin", allowedCatalogTiers: ["heavy"] },
  });

/** Sole trusted code-owned security, taint-source, and deferred-tier bindings for cross-node tools (`J4.1` / `J5.3`). */
const S2_NODE_TOOL_SECURITY_BINDINGS: Readonly<Record<S2NodeToolName, S2ExtensionToolSecurityBinding>> =
  Object.freeze({
    node_catalog: { effectClass: "pure_read", requiredRight: "ReadPlain", requiresSpace: true, source: "builtin", allowedCatalogTiers: ["extended", "heavy"] },
    node_dispatch: { effectClass: "reversible", requiredRight: "ReadPlain", requiresSpace: true, source: "plugin", allowedCatalogTiers: ["extended", "heavy"] },
    node_adopt_proposal: {
      effectClass: "reversible",
      requiredRight: "Commit",
      requiresFileWrite: true,
      requiresSpace: true,
      source: "builtin",
      allowedCatalogTiers: ["extended", "heavy"],
    },
  });

const ALL_EXPLICIT_GRANT_PROPERTIES: ReadonlySet<string> = new Set([
  "includeGrants",
  "proposeDirectoryGrant",
  "proposeDirectoryRevoke",
  "requestedTerm",
  "entrustmentTargetPath",
]);

const S2_CATALOG_TEMPLATE_VARS: Readonly<Record<string, string>> = Object.freeze({
  absoluteMaxDocReadLines: String(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines),
  absoluteMaxDocSearchLimit: String(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit),
  absoluteMaxSandboxTimeoutMs: String(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs),
  maxCoeditTargets: String(S2_MAX_COEDIT_TARGETS),
});

type JsonSchemaObject = Record<string, unknown>;

function isJsonSchemaObject(value: unknown): value is JsonSchemaObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const S2ToolCatalogEntrySchema = z
  .object({
    tier: z.enum(["core", "heavy", "extended"]),
    priority: z.number().int().min(0).max(1000),
    description: z.string().trim().min(1).max(2000),
    explicitGrantDescription: z.string().trim().min(1).max(2000).optional(),
    fieldDescriptions: z
      .record(z.string().regex(/^[a-zA-Z0-9_.]+$/), z.string().trim().min(1).max(500))
      .optional(),
    parameters: z
      .record(z.string(), z.unknown())
      .refine(
        (v) => v.type === "object" && isJsonSchemaObject(v.properties),
        "Static parameters must be a JSON Schema object with properties",
      )
      .optional(),
  })
  .strict();
export type S2ToolCatalogEntry = z.infer<typeof S2ToolCatalogEntrySchema>;

export const S2ToolCatalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    tools: z.record(S2ToolNameSchema, S2ToolCatalogEntrySchema),
    delegationTools: z.record(S2DelegationToolNameSchema, S2ToolCatalogEntrySchema),
    nodeTools: z.record(S2NodeToolNameSchema, S2ToolCatalogEntrySchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    for (const name of S2_TOOL_NAMES) {
      if (!(name in val.tools)) {
        ctx.addIssue({ code: "custom", path: ["tools", name], message: `Missing required builtin tool catalog entry '${name}'` });
      }
    }
    for (const name of S2_DELEGATION_TOOL_NAMES) {
      if (!(name in val.delegationTools)) {
        ctx.addIssue({ code: "custom", path: ["delegationTools", name], message: `Missing required delegation tool catalog entry '${name}'` });
      }
    }
    for (const name of S2_NODE_TOOL_NAMES) {
      if (!(name in val.nodeTools)) {
        ctx.addIssue({ code: "custom", path: ["nodeTools", name], message: `Missing required node tool catalog entry '${name}'` });
      }
    }
  });
export type S2ToolCatalog = z.infer<typeof S2ToolCatalogSchema>;

function isSimplePrimitiveSchema(node: unknown): node is JsonSchemaObject & { type: string } {
  return isJsonSchemaObject(node) && typeof node.type === "string" && node.type !== "object" && node.type !== "array";
}

function collapsePrimitiveAnyOf(variants: readonly unknown[]): JsonSchemaObject | null {
  if (variants.length === 0) return null;
  if (variants.every((v) => isSimplePrimitiveSchema(v) && Object.keys(v).length === 1)) {
    return { type: variants.map((v) => (v as { type: string }).type) };
  }
  if (variants.length === 2) {
    const nonNull = variants.find(
      (v): v is JsonSchemaObject & { type: string } => isSimplePrimitiveSchema(v) && v.type !== "null",
    );
    const nullBranch = variants.find((v) => isJsonSchemaObject(v) && Object.keys(v).length === 1 && v.type === "null");
    if (nonNull && nullBranch) {
      return { ...nonNull, type: [nonNull.type, "null"] };
    }
  }
  return null;
}

function mergeVariantPropertySchema(a: unknown, b: unknown): unknown {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (
    isJsonSchemaObject(a) &&
    isJsonSchemaObject(b) &&
    a.type === "array" &&
    b.type === "array" &&
    JSON.stringify(a.items) === JSON.stringify(b.items)
  ) {
    const merged: JsonSchemaObject = { type: "array", items: a.items };
    if (typeof a.minItems === "number" && typeof b.minItems === "number") {
      merged.minItems = Math.min(a.minItems, b.minItems);
    }
    if (typeof a.maxItems === "number" && typeof b.maxItems === "number") {
      merged.maxItems = Math.max(a.maxItems, b.maxItems);
    }
    return merged;
  }
  if (
    isJsonSchemaObject(a) &&
    isJsonSchemaObject(b) &&
    a.type === b.type &&
    (a.type === "integer" || a.type === "number")
  ) {
    const merged: JsonSchemaObject = { type: a.type };
    if (typeof a.minimum === "number" && typeof b.minimum === "number") {
      merged.minimum = Math.min(a.minimum, b.minimum);
    }
    if (typeof a.maximum === "number" && typeof b.maximum === "number") {
      merged.maximum = Math.max(a.maximum, b.maximum);
    }
    return merged;
  }
  return { anyOf: [a, b] };
}

function compactDiscriminatedObjectUnion(variants: readonly unknown[]): JsonSchemaObject {
  if (
    variants.length === 0 ||
    !variants.every((v) => isJsonSchemaObject(v) && v.type === "object" && isJsonSchemaObject(v.properties))
  ) {
    return { anyOf: [...variants] };
  }
  const typedVariants = variants as Array<JsonSchemaObject & { properties: JsonSchemaObject }>;
  const candidateKeys = Object.keys(typedVariants[0]!.properties);
  const discKey = candidateKeys.find((key) =>
    typedVariants.every((v) => {
      const prop = v.properties[key];
      return isJsonSchemaObject(prop) && Array.isArray(prop.enum) && prop.enum.length === 1 && typeof prop.enum[0] === "string";
    }),
  );
  if (!discKey) return { anyOf: [...variants] };

  const discValues: string[] = [];
  const variantSpecs: string[] = [];
  const mergedProps: JsonSchemaObject = {};

  for (const variant of typedVariants) {
    const tag = ((variant.properties[discKey] as JsonSchemaObject).enum as string[])[0]!;
    discValues.push(tag);
    const reqKeys = Array.isArray(variant.required)
      ? variant.required.filter((k): k is string => typeof k === "string" && k !== discKey)
      : [];
    const reqSet = new Set(reqKeys);
    const optKeys = Object.keys(variant.properties).filter((k) => k !== discKey && !reqSet.has(k));
    const reqText = reqKeys.join(",");
    const optText = optKeys.length > 0 ? (reqText ? `; opt:${optKeys.join(",")}` : `opt:${optKeys.join(",")}`) : "";
    variantSpecs.push(`${tag}(${reqText}${optText})`);

    for (const [propName, propSchema] of Object.entries(variant.properties)) {
      if (propName === discKey) continue;
      mergedProps[propName] =
        propName in mergedProps ? mergeVariantPropertySchema(mergedProps[propName], propSchema) : propSchema;
    }
  }

  return {
    type: "object",
    description: `By ${discKey}: ${variantSpecs.join(" | ")}`,
    properties: { [discKey]: { type: "string", enum: discValues }, ...mergedProps },
    required: [discKey],
    additionalProperties: false,
  };
}

function compactProjectedJsonSchema(
  node: unknown,
  omitRootProps: ReadonlySet<string> | null,
  isRoot: boolean,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => compactProjectedJsonSchema(item, null, false));
  }
  if (!isJsonSchemaObject(node)) return node;

  const out: JsonSchemaObject = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$schema" || key === "default" || key === "minLength" || key === "maxLength") continue;
    if (key === "maximum" && value === Number.MAX_SAFE_INTEGER) continue;
    if (key === "minimum" && value === Number.MIN_SAFE_INTEGER) continue;
    if (key === "oneOf" && Array.isArray(value)) {
      const mapped = compactProjectedJsonSchema(value, null, false) as unknown[];
      return compactDiscriminatedObjectUnion(mapped);
    }
    if (key === "anyOf" && Array.isArray(value)) {
      const mapped = compactProjectedJsonSchema(value, null, false) as unknown[];
      const collapsed = collapsePrimitiveAnyOf(mapped);
      if (collapsed) return collapsed;
      out.anyOf = mapped;
      continue;
    }
    if (key === "const") {
      out.enum = [value];
      continue;
    }
    if (key === "properties" && isJsonSchemaObject(value)) {
      const props: JsonSchemaObject = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        if (isRoot && omitRootProps?.has(propName)) continue;
        props[propName] = compactProjectedJsonSchema(propSchema, null, false);
      }
      out.properties = props;
      continue;
    }
    if (key === "required" && Array.isArray(value)) {
      const filtered = isRoot && omitRootProps ? value.filter((r) => typeof r === "string" && !omitRootProps.has(r)) : value;
      if (filtered.length > 0) out.required = filtered;
      continue;
    }
    out[key] = compactProjectedJsonSchema(value, null, false);
  }
  return out;
}

function requireSchemaNode(root: JsonSchemaObject, path: readonly string[], label: string): JsonSchemaObject {
  let cursor: unknown = root;
  for (const segment of path) {
    if (!isJsonSchemaObject(cursor) || !(segment in cursor)) {
      throw new Error(`S2AciSchemaProjectionError: missing node '${path.join(".")}' in ${label}`);
    }
    cursor = cursor[segment];
  }
  if (!isJsonSchemaObject(cursor)) {
    throw new Error(`S2AciSchemaProjectionError: node '${path.join(".")}' is not an object in ${label}`);
  }
  return cursor;
}

function renderCatalogText(template: string, label: string): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
    if (!Object.hasOwn(S2_CATALOG_TEMPLATE_VARS, key)) {
      throw new Error(`S2AciCatalogError: unknown template placeholder '{{${key}}}' in ${label}`);
    }
    return S2_CATALOG_TEMPLATE_VARS[key]!;
  });
}

function getZodInputRootPropertyNames(toolName: S2BuiltinToolName): ReadonlySet<string> {
  const raw = z.toJSONSchema(S2_BUILTIN_TOOL_SCHEMAS[toolName], {
    target: "draft-7",
    io: "input",
    unrepresentable: "any",
    reused: "inline",
  }) as { properties?: Record<string, unknown> };
  return new Set(Object.keys(raw.properties ?? {}));
}

function buildOmitSetForMode(binding: S2ToolSecurityBinding, enableExplicitDirectoryGrants: boolean): ReadonlySet<string> | null {
  if (enableExplicitDirectoryGrants) return null;
  const omitted = new Set<string>(ALL_EXPLICIT_GRANT_PROPERTIES);
  for (const key of binding.modeGatedProperties ?? []) omitted.add(key);
  return omitted;
}

function applyProjectedZodRefinements(toolName: S2BuiltinToolName, root: JsonSchemaObject): void {
  const props = root.properties;
  if (isJsonSchemaObject(props) && "requestedTerm" in props) {
    const durationProp = requireSchemaNode(root, ["properties", "requestedTerm", "properties", "durationMs"], toolName);
    durationProp.minimum = 1;
  }
  if (toolName === "files_patch_batch") {
    requireSchemaNode(
      root,
      ["properties", "files", "items", "properties", "edits", "items", "properties", "oldText"],
      toolName,
    ).minLength = 1;
  }
}

function resolveToolParameters(
  toolName: S2BuiltinToolName,
  entry: S2ToolCatalogEntry,
  binding: S2ToolSecurityBinding,
  enableExplicitDirectoryGrants: boolean,
): Record<string, unknown> {
  const omitSet = buildOmitSetForMode(binding, enableExplicitDirectoryGrants);
  let root: JsonSchemaObject;

  if (entry.parameters !== undefined) {
    const cloned = structuredClone(entry.parameters) as JsonSchemaObject;
    const rawProps = cloned.properties;
    if (!isJsonSchemaObject(rawProps)) {
      throw new Error(`S2AciCatalogError: static parameters for '${toolName}' must define properties`);
    }
    const zodRootKeys = getZodInputRootPropertyNames(toolName);
    const filteredProps: JsonSchemaObject = {};
    for (const [propName, propSchema] of Object.entries(rawProps)) {
      if (!zodRootKeys.has(propName)) {
        throw new Error(`S2AciCatalogError: static parameter '${propName}' on '${toolName}' is not in trusted Zod schema`);
      }
      if (omitSet?.has(propName)) continue;
      filteredProps[propName] = propSchema;
    }
    cloned.properties = filteredProps;
    if (Array.isArray(cloned.required)) {
      const filteredReq = cloned.required.filter((r): r is string => typeof r === "string" && !omitSet?.has(r));
      if (filteredReq.length > 0) cloned.required = filteredReq;
      else delete cloned.required;
    }
    root = cloned;
  } else {
    const raw = z.toJSONSchema(S2_BUILTIN_TOOL_SCHEMAS[toolName], {
      target: "draft-7",
      io: "input",
      unrepresentable: "any",
      reused: "inline",
    });
    const compacted = compactProjectedJsonSchema(raw, omitSet, true);
    if (!isJsonSchemaObject(compacted)) {
      throw new Error(`S2AciSchemaProjectionError: root schema for ${toolName} is not an object`);
    }
    applyProjectedZodRefinements(toolName, compacted);
    root = compacted;
  }

  if (entry.fieldDescriptions) {
    for (const [dotPath, rawHint] of Object.entries(entry.fieldDescriptions)) {
      const segments = dotPath.split(".");
      if (omitSet && segments[0] === "properties" && segments[1] && omitSet.has(segments[1])) {
        continue;
      }
      const target = requireSchemaNode(root, segments, `${toolName}.${dotPath}`);
      target.description = renderCatalogText(rawHint, `${toolName}.fieldDescriptions.${dotPath}`);
    }
  }
  return root;
}

/**
 * Compiles validated external `tool-catalog.json` metadata with sole code-owned security,
 * permission, effectClass, mode-visibility, and Zod validation bindings (config can NEVER escalate privileges).
 */
export function buildS2ToolDescriptorsFromCatalog(
  rawCatalog: unknown,
  opts?: S2ToolDescriptorModeOptions,
): readonly S2ToolDescriptor[] {
  const catalog = S2ToolCatalogSchema.parse(rawCatalog);
  const enableExplicitDirectoryGrants = opts?.enableExplicitDirectoryGrants === true;

  return Object.freeze<S2ToolDescriptor[]>(
    S2_TOOL_NAMES.map((name) => {
      const entry = catalog.tools[name]!;
      const binding = S2_TOOL_SECURITY_BINDINGS[name];
      if (entry.tier !== "core" && entry.tier !== "heavy" && entry.tier !== "extended") {
        throw new Error(`S2AciCatalogSecurityError: builtin tool '${name}' tier must be 'core', 'heavy', or 'extended' (got '${entry.tier}')`);
      }
      if (binding.effectClass !== "pure_read" && entry.tier !== "heavy" && entry.tier !== "extended") {
        throw new Error(
          `S2AciCatalogSecurityError: non-pure_read tool '${name}' (${binding.effectClass}) cannot be promoted to tier '${entry.tier}'`,
        );
      }
      if (name === "activate_tools" && entry.tier !== "core") {
        throw new Error("S2AciCatalogSecurityError: 'activate_tools' must remain tier 'core'");
      }
      const rawDesc =
        enableExplicitDirectoryGrants && entry.explicitGrantDescription
          ? entry.explicitGrantDescription
          : entry.description;
      return {
        name,
        description: renderCatalogText(rawDesc, `${name}.description`),
        parameters: resolveToolParameters(name, entry, binding, enableExplicitDirectoryGrants),
        effectClass: binding.effectClass,
        requiredRight: binding.requiredRight,
        tier: entry.tier,
        priority: entry.priority,
        ...(binding.requiresFileWrite !== undefined ? { requiresFileWrite: binding.requiresFileWrite } : {}),
        ...(binding.requiresSpace !== undefined ? { requiresSpace: binding.requiresSpace } : {}),
      };
    }),
  );
}

const VALIDATED_S2_TOOL_CATALOG: S2ToolCatalog = S2ToolCatalogSchema.parse(rawS2ToolCatalog);
const REGISTERED_EXTENSION_DESCRIPTORS = new Map<string, S2ToolDescriptor>();

function compileExtensionToolDescriptors<TName extends string>(params: {
  sectionLabel: string;
  toolNames: readonly TName[];
  entries: Readonly<Record<TName, S2ToolCatalogEntry | undefined>>;
  bindings: Readonly<Record<TName, S2ExtensionToolSecurityBinding>>;
  schemas: Readonly<Record<TName, z.ZodTypeAny>>;
  registerGlobal?: boolean;
}): Readonly<Record<TName, S2ToolDescriptor>> {
  const out = {} as Record<TName, S2ToolDescriptor>;
  for (const name of params.toolNames) {
    const entry = params.entries[name]!;
    const binding = params.bindings[name];
    if (!(binding.allowedCatalogTiers as readonly string[]).includes(entry.tier)) {
      throw new Error(
        `S2AciCatalogSecurityError: ${params.sectionLabel} tool '${name}' must remain tier ${binding.allowedCatalogTiers.join("|")} (got '${entry.tier}')`,
      );
    }
    if (entry.parameters !== undefined) {
      throw new Error(
        `S2AciCatalogSecurityError: ${params.sectionLabel} tool '${name}' must project parameters strictly from trusted Zod schema`,
      );
    }
    const raw = z.toJSONSchema(params.schemas[name], { target: "draft-7", io: "input", unrepresentable: "any", reused: "inline" });
    const compacted = compactProjectedJsonSchema(raw, null, true);
    if (!isJsonSchemaObject(compacted)) {
      throw new Error(`S2AciSchemaProjectionError: root schema for ${name} is not an object`);
    }
    if (entry.fieldDescriptions) {
      for (const [dotPath, rawHint] of Object.entries(entry.fieldDescriptions)) {
        const target = requireSchemaNode(compacted, dotPath.split("."), `${name}.${dotPath}`);
        target.description = renderCatalogText(rawHint, `${name}.fieldDescriptions.${dotPath}`);
      }
    }
    const desc = Object.freeze<S2ToolDescriptor>({
      name,
      description: renderCatalogText(entry.description, `${params.sectionLabel}.${name}.description`),
      parameters: compacted,
      effectClass: binding.effectClass,
      requiredRight: binding.requiredRight,
      tier: "heavy",
      priority: entry.priority,
      ...(binding.requiresFileWrite !== undefined ? { requiresFileWrite: binding.requiresFileWrite } : {}),
      requiresSpace: binding.requiresSpace,
      source: binding.source,
    });
    out[name] = desc;
    if (params.registerGlobal) REGISTERED_EXTENSION_DESCRIPTORS.set(name, desc);
  }
  return Object.freeze(out);
}

/**
 * Compiles validated `delegationTools` entries from `config/s2/tool-catalog.json` with sole code-owned
 * security, taint-source, deferred-tier (`heavy`), and Zod parameter schemas.
 */
export function buildS2DelegationToolDescriptorsFromCatalog(
  rawCatalog: unknown,
  schemas: Readonly<Record<S2DelegationToolName, z.ZodTypeAny>>,
): Readonly<Record<S2DelegationToolName, S2ToolDescriptor>> {
  const catalog = S2ToolCatalogSchema.parse(rawCatalog);
  return compileExtensionToolDescriptors({
    sectionLabel: "delegation",
    toolNames: S2_DELEGATION_TOOL_NAMES,
    entries: catalog.delegationTools,
    bindings: S2_DELEGATION_TOOL_SECURITY_BINDINGS,
    schemas,
  });
}

export function buildS2DelegationToolDescriptors(
  schemas: Readonly<Record<S2DelegationToolName, z.ZodTypeAny>>,
): Readonly<Record<S2DelegationToolName, S2ToolDescriptor>> {
  return compileExtensionToolDescriptors({
    sectionLabel: "delegation",
    toolNames: S2_DELEGATION_TOOL_NAMES,
    entries: VALIDATED_S2_TOOL_CATALOG.delegationTools,
    bindings: S2_DELEGATION_TOOL_SECURITY_BINDINGS,
    schemas,
    registerGlobal: true,
  });
}

/**
 * Compiles validated `nodeTools` entries from `config/s2/tool-catalog.json` with sole code-owned
 * security, taint-source, deferred-tier (`extended` -> `heavy`), and Zod parameter schemas.
 */
export function buildS2NodeToolDescriptorsFromCatalog(
  rawCatalog: unknown,
  schemas: Readonly<Record<S2NodeToolName, z.ZodTypeAny>>,
): Readonly<Record<S2NodeToolName, S2ToolDescriptor>> {
  const catalog = S2ToolCatalogSchema.parse(rawCatalog);
  return compileExtensionToolDescriptors({
    sectionLabel: "node",
    toolNames: S2_NODE_TOOL_NAMES,
    entries: catalog.nodeTools,
    bindings: S2_NODE_TOOL_SECURITY_BINDINGS,
    schemas,
  });
}

export function buildS2NodeToolDescriptors(
  schemas: Readonly<Record<S2NodeToolName, z.ZodTypeAny>>,
): Readonly<Record<S2NodeToolName, S2ToolDescriptor>> {
  return compileExtensionToolDescriptors({
    sectionLabel: "node",
    toolNames: S2_NODE_TOOL_NAMES,
    entries: VALIDATED_S2_TOOL_CATALOG.nodeTools,
    bindings: S2_NODE_TOOL_SECURITY_BINDINGS,
    schemas,
    registerGlobal: true,
  });
}

const S2_TOOL_DESCRIPTORS_NEUTRAL: readonly S2ToolDescriptor[] = buildS2ToolDescriptorsFromCatalog(
  VALIDATED_S2_TOOL_CATALOG,
  { enableExplicitDirectoryGrants: false },
);
const S2_TOOL_DESCRIPTORS_EXPLICIT_GRANTS: readonly S2ToolDescriptor[] = buildS2ToolDescriptorsFromCatalog(
  VALIDATED_S2_TOOL_CATALOG,
  { enableExplicitDirectoryGrants: true },
);

/** Mode-neutral default builtin S2 tool descriptors (explicit directory grant/revoke parameters pruned). */
export const S2_TOOL_DESCRIPTORS: readonly S2ToolDescriptor[] = S2_TOOL_DESCRIPTORS_NEUTRAL;

const S2_TOOL_BY_NAME_NEUTRAL = new Map<string, S2ToolDescriptor>(
  S2_TOOL_DESCRIPTORS_NEUTRAL.map((d) => [d.name, d]),
);
const S2_TOOL_BY_NAME_EXPLICIT_GRANTS = new Map<string, S2ToolDescriptor>(
  S2_TOOL_DESCRIPTORS_EXPLICIT_GRANTS.map((d) => [d.name, d]),
);

export function getS2ToolDescriptors(opts?: S2ToolDescriptorModeOptions): readonly S2ToolDescriptor[] {
  return opts?.enableExplicitDirectoryGrants === true
    ? S2_TOOL_DESCRIPTORS_EXPLICIT_GRANTS
    : S2_TOOL_DESCRIPTORS_NEUTRAL;
}

export function getS2ToolDescriptor(name: string, opts?: S2ToolDescriptorModeOptions): S2ToolDescriptor | undefined {
  const builtin = opts?.enableExplicitDirectoryGrants === true
    ? S2_TOOL_BY_NAME_EXPLICIT_GRANTS.get(name)
    : S2_TOOL_BY_NAME_NEUTRAL.get(name);
  return builtin ?? REGISTERED_EXTENSION_DESCRIPTORS.get(name);
}

export function filterS2ToolsForCapabilities(params: {
  spaceId: string | null;
  allowFileWrite: boolean;
  allowedRights: readonly Right[];
  allowedToolNames?: readonly string[];
  includeActivateTools?: boolean;
  enableExplicitDirectoryGrants?: boolean;
}): S2ToolDescriptor[] {
  const rightSet = new Set<Right>(params.allowedRights);
  const nameFilter = params.allowedToolNames ? new Set(params.allowedToolNames) : null;
  const descriptors = getS2ToolDescriptors({
    enableExplicitDirectoryGrants: params.enableExplicitDirectoryGrants === true,
  });
  return descriptors.filter((tool) => {
    if (
      tool.name === "activate_tools" &&
      !params.includeActivateTools &&
      !(nameFilter && nameFilter.has("activate_tools"))
    ) {
      return false;
    }
    if (tool.requiresSpace && params.spaceId === null) return false;
    if (tool.requiresFileWrite && !params.allowFileWrite) return false;
    if (!rightSet.has(tool.requiredRight)) return false;
    if (nameFilter && !nameFilter.has(tool.name)) return false;
    return true;
  });
}

export function validateS2ToolArgs(
  toolName: S2BuiltinToolName,
  rawArgs: unknown,
  policyTools?: S2SoftHarnessPolicy["tools"],
):
  | { ok: true; data: unknown }
  | { ok: false; error: string } {
  const obj = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? { ...(rawArgs as Record<string, unknown>) } : {};
  if (policyTools) {
    if (toolName === "doc_read_window" && obj.maxLines === undefined) obj.maxLines = policyTools.docReadDefaultLines;
    if (toolName === "doc_search" && obj.limit === undefined) obj.limit = policyTools.docSearchDefaultLimit;
    if (toolName === "sandbox_compute" && obj.timeoutMs === undefined) obj.timeoutMs = policyTools.sandboxDefaultTimeoutMs;
    if (toolName === "sandbox_compute" && obj.mountWorkspaceReadOnly === undefined) {
      obj.mountWorkspaceReadOnly = policyTools.sandboxMountReadOnlyDefault;
    }
  }
  const parsed = S2_BUILTIN_TOOL_SCHEMAS[toolName].safeParse(obj);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid arguments for ${toolName}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
    };
  }
  if (policyTools) {
    const data = parsed.data as Record<string, unknown>;
    if (toolName === "doc_read_window" && typeof data.maxLines === "number") {
      data.maxLines = Math.min(data.maxLines, policyTools.docReadMaxLines);
    }
    if (toolName === "doc_search" && typeof data.limit === "number") {
      data.limit = Math.min(data.limit, policyTools.docSearchMaxLimit);
    }
    if (toolName === "sandbox_compute" && typeof data.timeoutMs === "number") {
      data.timeoutMs = Math.min(data.timeoutMs, S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs);
    }
  }
  return { ok: true, data: parsed.data };
}

export interface S2ToolProgressUpdate {
  readonly stream: "stdout" | "stderr" | "progress";
  readonly delta: string;
}

export interface S2ToolInvocationContext {
  readonly signal: AbortSignal;
  readonly stepIndex: number;
  readonly callId: string;
  readonly cap: CapToken;
  readonly policyTools?: S2SoftHarnessPolicy["tools"];
  readonly onProgress?: (update: S2ToolProgressUpdate) => void;
}

export interface S2BatchToolResult {
  readonly status: "committed" | "suspended" | "rolled_back" | "compensation_incomplete";
  readonly batchId: string;
  readonly fiberId?: string | null;
  readonly summary: string;
  readonly unifiedDiffs?: Array<{ target: string; diff: string }>;
  readonly explicitOnceEligible?: boolean;
  readonly grantId?: string | null;
  readonly grantVersion?: number | null;
  readonly grantProposal?: WorkspaceGrantProposal | null;
  readonly error?: string;
}

export type S2ConfirmationToolResult =
  | {
      readonly suspended: true;
      readonly fiberId: string;
      readonly summary: string;
      readonly grantProposal?: WorkspaceGrantProposal;
      readonly grantRevokeProposal?: WorkspaceGrantRevokeProposal;
    }
  | {
      readonly suspended: false;
      readonly fiberId: null;
      readonly summary: string;
      readonly needsClarification: true;
      readonly reason: string;
      readonly availableMountRoots?: readonly string[];
    };

export interface S2BridgeableLeakFirewall {
  inspect(text: string): { action: "allow" | "redact" | "block"; findings: unknown[]; scrubbedText: string };
}

/** Abstract Rank-6 tool backend injected by Rank-8 daemon (`apps/daemon/src/s2-tool-backend.ts`). */
export interface S2ToolBackend {
  readonly enableExplicitDirectoryGrants?: boolean;
  readonly extraTools?: readonly unknown[];
  readonly leakFirewall?: S2BridgeableLeakFirewall;
  docCatalog(args: S2DocCatalogArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  docReadWindow(args: S2DocReadWindowArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  docSearch(args: S2DocSearchArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  sandboxCompute(args: S2SandboxComputeArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  noteCreate?(args: S2NoteCreateArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  notePatchBlocks(
    args: S2NotePatchBlocksArgs & { operations: S2NoteEditOp[] },
    ctx: S2ToolInvocationContext,
  ): Promise<unknown>;
  canvasCreate?(args: S2CanvasCreateArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  botCreate?(args: S2BotCreateArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  filesPatchBatch(args: S2FilesPatchBatchInput, ctx: S2ToolInvocationContext): Promise<S2BatchToolResult>;
  spreadsheetWrite?(args: S2SpreadsheetWriteArgs, ctx: S2ToolInvocationContext): Promise<S2BatchToolResult>;
  verifyRecipe(args: S2VerifyRecipeArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  requestConfirmation(
    args: S2RequestConfirmationArgs,
    ctx: S2ToolInvocationContext,
  ): Promise<S2ConfirmationToolResult>;
}
