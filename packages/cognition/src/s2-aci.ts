import { z } from "zod";
import type { CapToken, Right } from "../../kernel/src/index.ts";
import {
  IdSchema,
  S2FilesPatchBatchInputSchema,
  S2NoteEditOpSchema,
  S2_HARD_KERNEL_CEILINGS,
  S2_MAX_COEDIT_TARGETS,
  type S2FilesPatchBatchInput,
  type S2NoteEditOp,
  type S2SoftHarnessPolicy,
  type S2ToolName,
} from "../../contracts/src/index.ts";

export type S2ToolEffectClass = "pure_read" | "reversible" | "irreversible";
export type S2BuiltinToolName = S2ToolName;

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
  })
  .strict();
export type S2DocCatalogArgs = z.infer<typeof S2DocCatalogArgsSchema>;

export const S2DocReadWindowArgsSchema = z
  .object({
    targetKind: z.enum(["file", "note"]),
    path: z.string().trim().min(1).max(2048).optional(),
    noteId: IdSchema.optional(),
    sectionId: z.string().trim().min(1).max(256).optional(),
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
  });
export type S2DocReadWindowArgs = z.infer<typeof S2DocReadWindowArgsSchema>;

export const S2DocSearchArgsSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    sources: z.array(z.enum(["files", "notes", "memory"])).min(1).max(3).default(["files", "notes", "memory"]),
    limit: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit).default(15),
  })
  .strict();
export type S2DocSearchArgs = z.infer<typeof S2DocSearchArgsSchema>;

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

const S2_SANDBOX_STDIN_MAX_UTF8_BYTES = 256 * 1024;
const UTF8_ENCODER = new TextEncoder();

export const S2SandboxComputeArgsSchema = z
  .object({
    language: z
      .enum(["node", "python", "python3"])
      .default("node")
      .transform((v): "node" | "python" => (v === "python3" ? "python" : v)),
    code: z.string().min(1).max(64_000),
    stdin: z
      .string()
      .refine(
        (v) => UTF8_ENCODER.encode(v).byteLength <= S2_SANDBOX_STDIN_MAX_UTF8_BYTES,
        `stdin exceeds maximum ${S2_SANDBOX_STDIN_MAX_UTF8_BYTES} UTF-8 bytes`,
      )
      .optional(),
    timeoutMs: z.number().int().min(100).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs).default(8_000),
  })
  .strict();
export type S2SandboxComputeArgs = z.infer<typeof S2SandboxComputeArgsSchema>;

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
  })
  .strict();
export type S2RequestConfirmationArgs = z.infer<typeof S2RequestConfirmationArgsSchema>;

export const S2_TOOL_DESCRIPTORS: readonly S2ToolDescriptor[] = [
  {
    name: "doc_catalog",
    description: "List bounded workspace files, Dynamic Note outlines, and connector summaries in the active Space.",
    parameters: {
      type: "object",
      properties: {
        subdir: { type: "string" },
        maxEntries: { type: "integer", minimum: 1, maximum: 500 },
        includeNotes: { type: "boolean" },
        includeConnectors: { type: "boolean" },
      },
    },
    effectClass: "pure_read",
    requiredRight: "ReadPlain",
    tier: "core",
    priority: 100,
  },
  {
    name: "doc_read_window",
    description: `Read a bounded line window (<= ${S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines} lines) of a mounted file (returns sha256 + existed) or a Dynamic Note section (returns baseRevision).`,
    parameters: {
      type: "object",
      properties: {
        targetKind: { type: "string", enum: ["file", "note"] },
        path: { type: "string" },
        noteId: { type: "string" },
        sectionId: { type: "string" },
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
    description: "Search across mounted files, Dynamic Notes FTS5, and Space memory projections without spawning a host shell.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        sources: { type: "array", items: { type: "string", enum: ["files", "notes", "memory"] } },
        limit: { type: "integer", minimum: 1, maximum: S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit },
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
    description: "Run an isolated zero-network Node or Python computation script for deterministic math, tables, CSV, or validation.",
    parameters: {
      type: "object",
      properties: {
        language: { type: "string", enum: ["node", "python"] },
        code: { type: "string" },
        stdin: { type: "string" },
        timeoutMs: { type: "integer", minimum: 100, maximum: S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs },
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
    description: `Apply an atomic all-or-nothing co-edit across up to ${S2_MAX_COEDIT_TARGETS} mounted files and Dynamic Notes with expectedPreState, unified diff preview, and 1-click undo.`,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        files: { type: "array", maxItems: S2_MAX_COEDIT_TARGETS },
        notes: { type: "array", maxItems: S2_MAX_COEDIT_TARGETS },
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
    description: "Pause execution cleanly and emit a human confirmation card before an irreversible or high-impact step.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        details: { type: "string" },
      },
      required: ["summary"],
    },
    effectClass: "irreversible",
    requiredRight: "Propose",
    tier: "heavy",
    priority: 60,
    requiresSpace: true,
  },
] as const;

const S2_TOOL_BY_NAME = new Map<string, S2ToolDescriptor>(
  S2_TOOL_DESCRIPTORS.map((d) => [d.name, d]),
);

export function getS2ToolDescriptor(name: string): S2ToolDescriptor | undefined {
  return S2_TOOL_BY_NAME.get(name);
}

export function filterS2ToolsForCapabilities(params: {
  spaceId: string | null;
  allowFileWrite: boolean;
  allowedRights: readonly Right[];
  allowedToolNames?: readonly string[];
  includeActivateTools?: boolean;
}): S2ToolDescriptor[] {
  const rightSet = new Set<Right>(params.allowedRights);
  const nameFilter = params.allowedToolNames ? new Set(params.allowedToolNames) : null;
  return S2_TOOL_DESCRIPTORS.filter((tool) => {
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
  toolName: S2ToolName,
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
  }
  const parsers: Record<S2ToolName, z.ZodTypeAny> = {
    doc_catalog: S2DocCatalogArgsSchema,
    doc_read_window: S2DocReadWindowArgsSchema,
    doc_search: S2DocSearchArgsSchema,
    recall_evidence: S2RecallEvidenceArgsSchema,
    activate_tools: S2ActivateToolsArgsSchema,
    sandbox_compute: S2SandboxComputeArgsSchema,
    note_patch_blocks: S2NotePatchBlocksArgsSchema,
    files_patch_batch: S2FilesPatchBatchInputSchema,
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
  readonly onProgress?: (update: S2ToolProgressUpdate) => void;
}

export interface S2BatchToolResult {
  readonly status: "committed" | "suspended" | "rolled_back" | "compensation_incomplete";
  readonly batchId: string;
  readonly fiberId?: string | null;
  readonly summary: string;
  readonly unifiedDiffs?: Array<{ target: string; diff: string }>;
  readonly error?: string;
}

export interface S2ConfirmationToolResult {
  readonly suspended: true;
  readonly fiberId: string;
  readonly summary: string;
}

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
  verifyRecipe(args: S2VerifyRecipeArgs, ctx: S2ToolInvocationContext): Promise<unknown>;
  requestConfirmation(
    args: S2RequestConfirmationArgs,
    ctx: S2ToolInvocationContext,
  ): Promise<S2ConfirmationToolResult>;
}
