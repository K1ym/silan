import { z } from "zod";
import type { CapToken, Right } from "../../kernel/src/index.ts";
import {
  IdSchema,
  S2DocSearchArgsSchema,
  S2FileExpectedPreStateSchema,
  S2FilesPatchBatchInputSchema,
  S2NoteEditOpSchema,
  S2SandboxComputeArgsSchema,
  S2_HARD_KERNEL_CEILINGS,
  S2_MAX_COEDIT_TARGETS,
  WorkspaceGrantRequestedTermSchema,
  type S2DocSearchArgs,
  type S2FilesPatchBatchInput,
  type S2NoteEditOp,
  type S2SandboxComputeArgs,
  type S2SoftHarnessPolicy,
  type S2ToolName,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeProposal,
} from "../../contracts/src/index.ts";

export {
  S2DocSearchArgsSchema,
  S2SandboxComputeArgsSchema,
  type S2DocSearchArgs,
  type S2SandboxComputeArgs,
};

export type S2ToolEffectClass = "pure_read" | "reversible" | "irreversible";
export type S2BuiltinToolName = S2ToolName | "spreadsheet_write";

export interface S2ToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly effectClass: S2ToolEffectClass;
  readonly requiredRight: Right;
  readonly tier: "core" | "heavy";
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
  })
  .strict();
export type S2DocCatalogArgs = z.infer<typeof S2DocCatalogArgsSchema>;

export const S2DocReadWindowArgsSchema = z
  .object({
    targetKind: z.enum(["file", "note", "history_turn"]),
    path: z.string().trim().min(1).max(2048).optional(),
    noteId: IdSchema.optional(),
    sectionId: z.string().trim().min(1).max(256).optional(),
    sheet: z.string().trim().min(1).max(128).optional(),
    turnId: IdSchema.optional(),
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

export const S2SpreadsheetCellValueSchema = z.union([
  z.string().max(32_000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type S2SpreadsheetCellValue = z.infer<typeof S2SpreadsheetCellValueSchema>;

export const S2SpreadsheetSheetInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).max(10_000),
  })
  .strict();
export type S2SpreadsheetSheetInput = z.infer<typeof S2SpreadsheetSheetInputSchema>;

const S2SpreadsheetCellRefSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{1,4}[1-9]\d{0,5}$/, "Expected A1-style cell reference (e.g. 'B2')");

export const S2SpreadsheetEditOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("set_cells"),
      sheet: z.string().trim().min(1).max(64).optional(),
      cells: z
        .array(z.object({ cell: S2SpreadsheetCellRefSchema, value: S2SpreadsheetCellValueSchema }).strict())
        .min(1)
        .max(500),
    })
    .strict(),
  z
    .object({
      op: z.literal("append_rows"),
      sheet: z.string().trim().min(1).max(64).optional(),
      rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).min(1).max(2000),
    })
    .strict(),
  z
    .object({
      op: z.literal("replace_row"),
      sheet: z.string().trim().min(1).max(64).optional(),
      rowIndex: z.number().int().min(1).max(50_000),
      values: z.array(S2SpreadsheetCellValueSchema).max(256),
    })
    .strict(),
  z
    .object({
      op: z.literal("upsert_sheet"),
      sheet: z.string().trim().min(1).max(64),
      rows: z.array(z.array(S2SpreadsheetCellValueSchema).max(256)).max(10_000),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete_sheet"),
      sheet: z.string().trim().min(1).max(64),
    })
    .strict(),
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

const REQUESTED_TERM_JSON_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["until_revoked", "finite"] },
    durationMs: { type: "integer", minimum: 1 },
  },
  required: ["kind"],
} as const;

function buildS2ToolDescriptors(enableExplicitDirectoryGrants: boolean): readonly S2ToolDescriptor[] {
  return Object.freeze<S2ToolDescriptor[]>([
    {
      name: "doc_catalog",
      description: enableExplicitDirectoryGrants
        ? "List bounded workspace files, Dynamic Note outlines, connector summaries, and (when includeGrants=true) active standing directory grants in the active Space."
        : "List bounded workspace files, Dynamic Note outlines, and connector summaries in the active Space.",
      parameters: {
        type: "object",
        properties: {
          subdir: { type: "string" },
          maxEntries: { type: "integer", minimum: 1, maximum: 500 },
          includeNotes: { type: "boolean" },
          includeConnectors: { type: "boolean" },
          ...(enableExplicitDirectoryGrants ? { includeGrants: { type: "boolean" } } : {}),
        },
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 100,
    },
    {
      name: "doc_read_window",
      description: `Read a bounded line window (<= ${S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines} lines) of a mounted file (natively parses .pdf text and .xlsx tables with metadata, returning sha256 + existed), a Dynamic Note section (returns baseRevision), or a lossless conversation history turn (targetKind='history_turn' with turnId and optional paired S2 trace excerpts).`,
      parameters: {
        type: "object",
        properties: {
          targetKind: { type: "string", enum: ["file", "note", "history_turn"] },
          path: { type: "string" },
          noteId: { type: "string" },
          sectionId: { type: "string" },
          sheet: { type: "string" },
          turnId: { type: "string" },
          conversationId: { type: "string" },
          includeTraces: { type: "boolean" },
          startLine: { type: "integer", minimum: 1 },
          maxLines: { type: "integer", minimum: 1, maximum: S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines },
        },
        required: ["targetKind"],
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 95,
    },
    {
      name: "doc_search",
      description:
        "Search across mounted files, Dynamic Notes FTS5, Space memory projections, and (opt-in sources: ['history']) read-only lossless conversation history & encrypted S2 tool traces without spawning a host shell. Include 'history' in sources to locate exact error codes, buried tool outputs, or verbatim quotes from earlier sessions not captured in distilled memory.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          sources: { type: "array", items: { type: "string", enum: ["files", "notes", "memory", "history"] } },
          limit: { type: "integer", minimum: 1, maximum: S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit },
          mode: { type: "string", enum: ["literal", "regex"] },
          ignoreCase: { type: "boolean" },
          subdir: { type: "string" },
          glob: { type: "string" },
          contextLines: { type: "integer", minimum: 0, maximum: 5 },
          excludeDirs: { type: "array", items: { type: "string" } },
          sinceIso: { type: "string" },
          untilIso: { type: "string" },
          conversationId: { type: "string" },
          includeTraces: { type: "boolean" },
          excludeSuperseded: { type: "boolean" },
        },
        required: ["query"],
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 90,
    },
    {
      name: "recall_evidence",
      description: "Paginated lossless read-back of a previously compacted tool output by resultId.",
      parameters: {
        type: "object",
        properties: {
          resultId: { type: "string" },
          unit: { type: "string", enum: ["chars", "lines"] },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 64000 },
        },
        required: ["resultId"],
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 85,
    },
    {
      name: "activate_tools",
      description: "Activate additional authorized Space or workspace tools on demand when needed for the current task.",
      parameters: {
        type: "object",
        properties: {
          toolNames: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 32 },
        },
        required: ["toolNames"],
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 110,
    },
    {
      name: "sandbox_compute",
      description: "Run an isolated zero-network Node or Python script with optional read-only Space folder mounts (/workspace/mounts/0..N) for deterministic math, tables, CSV, or validation.",
      parameters: {
        type: "object",
        properties: {
          language: { type: "string", enum: ["node", "python"] },
          code: { type: "string" },
          stdin: { type: "string" },
          timeoutMs: { type: "integer", minimum: 100, maximum: S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs },
          mountWorkspaceReadOnly: { type: "boolean" },
        },
        required: ["code"],
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "heavy",
      priority: 80,
    },
    {
      name: "note_patch_blocks",
      description: "Apply structured block edits to a Dynamic Note with strict baseRevision and human-block protection.",
      parameters: {
        type: "object",
        properties: {
          noteId: { type: "string" },
          baseRevision: { type: "integer", minimum: 1 },
          operations: { type: "array" },
          title: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["noteId", "baseRevision", "operations"],
      },
      effectClass: "reversible",
      requiredRight: "Commit",
      tier: "heavy",
      priority: 75,
      requiresSpace: true,
    },
    {
      name: "files_patch_batch",
      description: enableExplicitDirectoryGrants
        ? `Apply an atomic all-or-nothing co-edit across up to ${S2_MAX_COEDIT_TARGETS} mounted files (full newContent, local text edits, or 1-based lineEdits) and Dynamic Notes with expectedPreState, unified diff preview, and 1-click undo. Leave proposeDirectoryGrant omitted for one-off edits; pass proposeDirectoryGrant=true with explicit requestedTerm only when the user explicitly requests ongoing directory authority.`
        : `Apply an atomic all-or-nothing co-edit across up to ${S2_MAX_COEDIT_TARGETS} mounted files (full newContent, local text edits, or 1-based lineEdits) and Dynamic Notes with expectedPreState, unified diff preview, and 1-click undo.`,
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
          files: { type: "array", maxItems: S2_MAX_COEDIT_TARGETS },
          notes: { type: "array", maxItems: S2_MAX_COEDIT_TARGETS },
          ...(enableExplicitDirectoryGrants
            ? {
                proposeDirectoryGrant: { type: "boolean" },
                requestedTerm: REQUESTED_TERM_JSON_SCHEMA,
              }
            : {}),
        },
        required: ["summary"],
      },
      effectClass: "reversible",
      requiredRight: "Commit",
      tier: "heavy",
      priority: 70,
      requiresFileWrite: true,
      requiresSpace: true,
    },
    {
      name: "spreadsheet_write",
      description:
        "Create or revise a mounted .xlsx workbook using structured sheets or cell/row operations, protected by folder whitelist, leak firewall, encrypted binary preimage, and 1-click undo.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          summary: { type: "string" },
          sheets: { type: "array" },
          operations: { type: "array" },
          expectedPreState: { type: "object" },
          createParents: { type: "boolean" },
          ...(enableExplicitDirectoryGrants
            ? {
                proposeDirectoryGrant: { type: "boolean" },
                requestedTerm: REQUESTED_TERM_JSON_SCHEMA,
              }
            : {}),
        },
        required: ["path", "summary"],
      },
      effectClass: "reversible",
      requiredRight: "Commit",
      tier: "heavy",
      priority: 68,
      requiresFileWrite: true,
      requiresSpace: true,
    },
    {
      name: "verify_recipe",
      description: "Execute a configured Space verification recipe in the isolated sandbox and return deterministic pass/fail + harness hash.",
      parameters: {
        type: "object",
        properties: {
          recipeId: { type: "string" },
          recipeName: { type: "string" },
        },
      },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "heavy",
      priority: 65,
      requiresSpace: true,
    },
    {
      name: "request_confirmation",
      description: enableExplicitDirectoryGrants
        ? "Pause execution cleanly and emit a human confirmation card before an irreversible or high-impact step, an explicit standing directory entrustment proposal (proposeDirectoryGrant=true with explicit requestedTerm), or an explicit directory grant revocation proposal (proposeDirectoryRevoke=true, optional entrustmentTargetPath)."
        : "Pause execution cleanly and emit a human confirmation card before an irreversible or high-impact step.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
          details: { type: "string" },
          ...(enableExplicitDirectoryGrants
            ? {
                proposeDirectoryGrant: { type: "boolean" },
                proposeDirectoryRevoke: { type: "boolean" },
                requestedTerm: REQUESTED_TERM_JSON_SCHEMA,
                entrustmentTargetPath: { type: "string" },
              }
            : {}),
        },
        required: ["summary"],
      },
      effectClass: "irreversible",
      requiredRight: "Propose",
      tier: "heavy",
      priority: 60,
      requiresSpace: true,
    },
  ]);
}

const S2_TOOL_DESCRIPTORS_NEUTRAL: readonly S2ToolDescriptor[] = buildS2ToolDescriptors(false);
const S2_TOOL_DESCRIPTORS_EXPLICIT_GRANTS: readonly S2ToolDescriptor[] = buildS2ToolDescriptors(true);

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
  return opts?.enableExplicitDirectoryGrants === true
    ? S2_TOOL_BY_NAME_EXPLICIT_GRANTS.get(name)
    : S2_TOOL_BY_NAME_NEUTRAL.get(name);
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
  const parsers: Record<S2BuiltinToolName, z.ZodTypeAny> = {
    doc_catalog: S2DocCatalogArgsSchema,
    doc_read_window: S2DocReadWindowArgsSchema,
    doc_search: S2DocSearchArgsSchema,
    recall_evidence: S2RecallEvidenceArgsSchema,
    activate_tools: S2ActivateToolsArgsSchema,
    sandbox_compute: S2SandboxComputeArgsSchema,
    note_patch_blocks: S2NotePatchBlocksArgsSchema,
    files_patch_batch: S2FilesPatchBatchInputSchema,
    spreadsheet_write: S2SpreadsheetWriteArgsSchema,
    verify_recipe: S2VerifyRecipeArgsSchema,
    request_confirmation: S2RequestConfirmationArgsSchema,
  };
  const parsed = parsers[toolName].safeParse(obj);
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

/** Abstract Rank-6 tool backend injected by Rank-8 daemon (`apps/daemon/src/s2-tool-backend.ts`). */
export interface S2ToolBackend {
  docCatalog(args: S2DocCatalogArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  docReadWindow(args: S2DocReadWindowArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  docSearch(args: S2DocSearchArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  sandboxCompute(args: S2SandboxComputeArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  notePatchBlocks(
    args: S2NotePatchBlocksArgs & { operations: S2NoteEditOp[] },
    ctx: S2ToolInvocationContext,
  ): Promise<unknown>;
  filesPatchBatch(args: S2FilesPatchBatchInput, ctx: S2ToolInvocationContext): Promise<S2BatchToolResult>;
  spreadsheetWrite?(args: S2SpreadsheetWriteArgs, ctx: S2ToolInvocationContext): Promise<S2BatchToolResult>;
  verifyRecipe(args: S2VerifyRecipeArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  requestConfirmation(
    args: S2RequestConfirmationArgs,
    ctx: S2ToolInvocationContext,
  ): Promise<S2ConfirmationToolResult>;
}
